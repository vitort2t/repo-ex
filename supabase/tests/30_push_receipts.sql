-- Leitura de faturas no telemóvel e subscrições push.
\set ON_ERROR_STOP 1
\pset tuples_only on
\pset format unaligned
create or replace function pg_temp.login(p_email text) returns void language plpgsql as $$
declare v text; begin reset role; select id::text into v from auth.users where email = p_email; perform set_config('request.jwt.claim.sub', v, false); set role authenticated; end $$;
create or replace function pg_temp.expect_error(p_sql text, p_msg text) returns void language plpgsql as $$
begin begin execute p_sql; exception when others then
  if position(p_msg in sqlerrm) = 0 then raise exception 'Esperado "%" mas recebi "%"', p_msg, sqlerrm; end if; return; end;
  raise exception 'Esperado erro "%" mas teve sucesso: %', p_msg, p_sql; end $$;
create or replace function pg_temp.check(p_cond boolean, p_label text) returns void language plpgsql as $$
begin if not coalesce(p_cond, false) then raise exception 'FALHOU: %', p_label; end if; raise notice 'ok — %', p_label; end $$;
grant execute on all functions in schema pg_temp to authenticated;
create temp table x as select h.id as hid, (select id from public.households where name = 'Casa da Eve') as eve_hid from public.households h where h.name = 'A Nossa Casa';
grant select on x to authenticated;

select pg_temp.login('ana@example.com');
create temp table rr as select gen_random_uuid() as id; grant select on rr to authenticated;
insert into public.receipts(id, household_id, file_path, file_sha256, mime_type, uploaded_by, status)
values ((select id from rr), (select hid from x), (select hid from x) || '/r9.jpg', 'local-1', 'image/jpeg', auth.uid(), 'uploaded');

select public.save_receipt_parse((select id from rr), jsonb_build_object(
  'store_name','Continente','store_tax_id','502011475','document_number','JJ4K3M-999','purchase_date','2026-11-23','total_paid',13.83,
  'items', jsonb_build_array(
    jsonb_build_object('raw_text','LEITE MIMOSA M/G 1L','name','LEITE MIMOSA M/G 1L','quantity',2,'unit','un','unit_price',0.99,'line_total',1.98,
                       'product_match_id',(select id from public.products where name = 'Leite meio-gordo'),'match_confidence',0.9),
    jsonb_build_object('raw_text','X','name','X','quantity',1,'line_total',11.85,'product_match_id',gen_random_uuid()))));
select pg_temp.check((select status from public.receipts where id = (select id from rr)) = 'parsed', 'leitura do telemóvel guardada (fatura por confirmar)');
select pg_temp.check((select count(*) from public.receipt_items where receipt_id = (select id from rr)) = 2, 'linhas guardadas');
select pg_temp.check((select product_id from public.receipt_items where receipt_id = (select id from rr) and line_no = 2) is null, 'produto inexistente/de outra casa é ignorado');
select pg_temp.check((select total_paid from public.receipts where id = (select id from rr)) = 13.83, 'total da fatura guardado');

select public.confirm_purchase((select hid from x), gen_random_uuid(),
  '{"store_name":"Continente Bom Dia Gaia","purchased_at":"2026-11-23","total_paid":13.83,"items":[]}'::jsonb, (select id from rr));
select pg_temp.check((select store_name from public.store_nifs where household_id = (select hid from x) and nif = '502011475') = 'Continente Bom Dia Gaia', 'NIF → loja aprendido ao confirmar');
select pg_temp.expect_error(format('select public.save_receipt_parse(%L, %L::jsonb)', (select id from rr), '{"items":[]}'), 'RECEIPT_ALREADY_CONFIRMED');

-- Push
select public.save_push_subscription((select hid from x), 'https://push.example/ana-1', 'key', 'auth', 'iPhone');
select public.save_push_subscription((select hid from x), 'https://push.example/ana-1', 'key2', 'auth2', 'iPhone');
select pg_temp.check((select count(*) from public.push_subscriptions where endpoint = 'https://push.example/ana-1') = 1, 'subscrição push sem duplicados');
select pg_temp.expect_error(format('select public.save_push_subscription(%L, %L, %L, %L)', (select hid from x), 'http://inseguro', 'k', 'a'), 'INVALID_SUBSCRIPTION');
insert into public.monthly_budgets(household_id, month, amount) values ((select hid from x), '2026-12-01', 1)
  on conflict (household_id, month) do update set amount = 1;
select pg_temp.check(true, 'notificações continuam a funcionar sem push configurado');
select pg_temp.expect_error('select public.dispatch_push()', 'permission denied');

select pg_temp.login('eve@example.com');
select pg_temp.check((select count(*) from public.push_subscriptions) = 0, 'outra pessoa não vê as subscrições');
select pg_temp.check((select count(*) from public.store_nifs where household_id = (select hid from x)) = 0, 'outra casa não vê as lojas');
select pg_temp.expect_error(format('select public.save_receipt_parse(%L, %L::jsonb)', (select id from rr), '{"items":[]}'), 'FORBIDDEN');
select pg_temp.expect_error(format('select public.save_push_subscription(%L, %L, %L, %L)', (select hid from x), 'https://push.example/eve', 'k', 'a'), 'FORBIDDEN');
-- Envio push: simular o pg_net e confirmar que cada notificação nova é enviada com o segredo
reset role;
create schema if not exists net;
create table if not exists net.calls (url text, body jsonb, headers jsonb);
create or replace function net.http_post(url text, body jsonb default '{}', params jsonb default '{}', headers jsonb default '{}', timeout_milliseconds integer default 5000)
returns bigint language sql as $$ insert into net.calls values (url, body, headers) returning 1::bigint $$;
insert into private.app_config values ('push_function_url', 'https://x.supabase.co/functions/v1/send-push'), ('push_secret', 's3gr3d0');
insert into public.notifications(household_id, kind, title) values ((select hid from x), 'low_stock', 'Teste push');
select pg_temp.check((select count(*) from net.calls where body->>'notification_id' = (select id::text from public.notifications where title = 'Teste push')
                      and headers->>'x-push-secret' = 's3gr3d0' and url like '%/send-push') = 1, 'notificação nova dispara o envio push');
select 'TESTES PUSH/FATURAS: TODOS PASSARAM';
