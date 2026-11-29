-- =====================================================================
-- LAR. — Notificações push e leitura gratuita de faturas no telemóvel
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Leitura de faturas no dispositivo (QR + OCR): gravar o resultado
-- ---------------------------------------------------------------------

-- NIF do vendedor → nome da loja, aprendido a cada fatura confirmada.
create table public.store_nifs (
  household_id uuid not null references public.households(id) on delete cascade,
  nif          text not null check (nif ~ '^\d{9}$'),
  store_name   text not null,
  updated_at   timestamptz not null default now(),
  primary key (household_id, nif)
);
alter table public.store_nifs enable row level security;
revoke all on public.store_nifs from anon, authenticated;
grant select on public.store_nifs to authenticated;
create policy store_nifs_select on public.store_nifs for select to authenticated using (public.is_household_member(household_id));

-- Guarda o resultado de uma leitura feita no telemóvel (mesmo formato da leitura no servidor).
create or replace function public.save_receipt_parse(p_receipt_id uuid, p_parsed jsonb)
returns public.receipts language plpgsql security definer set search_path = public as $$
declare
  v_r public.receipts;
  v_item jsonb;
  v_i int := 0;
  v_pid uuid;
  v_date date;
begin
  select * into v_r from public.receipts where id = p_receipt_id for update;
  if not found then raise exception 'RECEIPT_NOT_FOUND'; end if;
  perform public.assert_member(v_r.household_id);
  if v_r.status in ('confirmed','discarded') then raise exception 'RECEIPT_ALREADY_CONFIRMED'; end if;
  if jsonb_typeof(coalesce(p_parsed->'items', '[]'::jsonb)) <> 'array' then raise exception 'INVALID_ITEMS'; end if;
  if jsonb_array_length(coalesce(p_parsed->'items', '[]'::jsonb)) > 300 then raise exception 'TOO_MANY_ITEMS'; end if;

  begin v_date := nullif(p_parsed->>'purchase_date', '')::date; exception when others then v_date := null; end;

  delete from public.receipt_items where receipt_id = p_receipt_id;
  for v_item in select * from jsonb_array_elements(coalesce(p_parsed->'items', '[]'::jsonb)) loop
    v_i := v_i + 1;
    v_pid := nullif(v_item->>'product_match_id', '')::uuid;
    if v_pid is not null and not exists (select 1 from public.products where id = v_pid and household_id = v_r.household_id) then
      v_pid := null;   -- nunca associar a produtos de outra casa
    end if;
    insert into public.receipt_items(receipt_id, household_id, line_no, raw_text, name, quantity, unit, unit_price, line_total,
                                     discount, is_return, category_hint, product_id, match_confidence)
    values (p_receipt_id, v_r.household_id, v_i, left(v_item->>'raw_text', 200), left(v_item->>'name', 120),
            nullif(v_item->>'quantity', '')::numeric, nullif(v_item->>'unit', ''), nullif(v_item->>'unit_price', '')::numeric,
            nullif(v_item->>'line_total', '')::numeric, nullif(v_item->>'discount', '')::numeric,
            coalesce((v_item->>'is_return')::boolean, false), nullif(v_item->>'category_hint', ''), v_pid,
            least(1, greatest(0, nullif(v_item->>'match_confidence', '')::numeric)));
  end loop;

  update public.receipts
     set status = 'parsed', error = null, parsed = p_parsed,
         store_name = coalesce(nullif(btrim(p_parsed->>'store_name'), ''), store_name),
         document_number = coalesce(nullif(btrim(p_parsed->>'document_number'), ''), document_number),
         purchase_date = coalesce(v_date, purchase_date),
         total_paid = coalesce(nullif(p_parsed->>'total_paid', '')::numeric, total_paid)
   where id = p_receipt_id
  returning * into v_r;
  return v_r;
end $$;

-- Aprender NIF → loja quando uma compra de fatura é confirmada.
create or replace function public.learn_store_nif()
returns trigger language plpgsql security definer set search_path = public as $$
declare v_nif text;
begin
  if new.receipt_id is null or new.status <> 'confirmed' then return new; end if;
  select regexp_replace(coalesce(parsed->>'store_tax_id', ''), '\D', '', 'g') into v_nif from public.receipts where id = new.receipt_id;
  if v_nif ~ '^\d{9}$' then
    insert into public.store_nifs(household_id, nif, store_name) values (new.household_id, v_nif, new.store_name)
    on conflict (household_id, nif) do update set store_name = excluded.store_name, updated_at = now();
  end if;
  return new;
end $$;
create trigger purchases_learn_store_nif after insert on public.purchases for each row execute function public.learn_store_nif();

-- ---------------------------------------------------------------------
-- 2. Notificações push (Web Push, gratuito)
-- ---------------------------------------------------------------------
create table public.push_subscriptions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users(id) on delete cascade,
  household_id uuid not null references public.households(id) on delete cascade,
  endpoint     text not null unique,
  p256dh       text not null,
  auth         text not null,
  user_agent   text,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
create index push_subscriptions_household_idx on public.push_subscriptions(household_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;
grant select, delete on public.push_subscriptions to authenticated;
create policy push_own_select on public.push_subscriptions for select to authenticated using (user_id = auth.uid());
create policy push_own_delete on public.push_subscriptions for delete to authenticated using (user_id = auth.uid());

create or replace function public.save_push_subscription(p_household uuid, p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  perform public.assert_member(p_household);
  if p_endpoint !~ '^https://' or length(p_endpoint) > 1000 or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'INVALID_SUBSCRIPTION';
  end if;
  insert into public.push_subscriptions(user_id, household_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_household, p_endpoint, p_p256dh, p_auth, left(p_user_agent, 200))
  on conflict (endpoint) do update set user_id = auth.uid(), household_id = p_household, p256dh = excluded.p256dh,
                                       auth = excluded.auth, user_agent = excluded.user_agent;
end $$;

-- pg_net (já disponível no Supabase) permite chamar a função de envio a partir da base de dados.
do $$ begin create extension if not exists pg_net; exception when others then raise notice 'pg_net indisponível: push desativado'; end $$;

-- Configuração privada (só o servidor lê): endereço da função de envio e segredo partilhado.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.app_config (key text primary key, value text not null);

-- Cada notificação nova é enviada para os telemóveis da casa (via pg_net, se configurado).
create or replace function public.dispatch_push()
returns trigger language plpgsql security definer set search_path = public, private as $$
declare v_url text; v_secret text;
begin
  select value into v_url from private.app_config where key = 'push_function_url';
  select value into v_secret from private.app_config where key = 'push_secret';
  if v_url is null or v_secret is null or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then
    return new;   -- push não configurado: as notificações continuam a aparecer dentro da app
  end if;
  execute 'select net.http_post(url := $1, body := $2, headers := $3)'
    using v_url, jsonb_build_object('notification_id', new.id),
          jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret);
  return new;
exception when others then
  return new;     -- nunca impedir a criação da notificação
end $$;
create trigger notifications_dispatch_push after insert on public.notifications for each row execute function public.dispatch_push();

grant execute on function public.save_receipt_parse(uuid, jsonb), public.save_push_subscription(uuid, text, text, text, text) to authenticated;
revoke all on function public.learn_store_nif(), public.dispatch_push() from public, anon, authenticated;
