// Edge Function: send-push
// Chamada pela base de dados (pg_net) sempre que é criada uma notificação.
// Envia-a, por Web Push (gratuito), para os telemóveis da casa que ativaram as notificações.
//
// Segredos necessários (supabase secrets set …):
//   PUSH_SECRET         — o mesmo valor guardado em private.app_config ('push_secret')
//   VAPID_PUBLIC_KEY    — chave pública (também em VITE_VAPID_PUBLIC_KEY no Vercel)
//   VAPID_PRIVATE_KEY   — chave privada (só aqui)
//   VAPID_SUBJECT       — endereço da app, ex.: https://lar.vercel.app
import { createClient } from "@supabase/supabase-js";
import webpush from "web-push";

function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

Deno.serve(async (req) => {
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  if (req.method !== "POST") return json(405, { error: "method" });
  const secret = Deno.env.get("PUSH_SECRET") ?? "";
  if (!secret || !safeEqual(req.headers.get("x-push-secret") ?? "", secret)) return json(401, { error: "unauthorized" });

  const pub = Deno.env.get("VAPID_PUBLIC_KEY"), priv = Deno.env.get("VAPID_PRIVATE_KEY");
  if (!pub || !priv) return json(503, { error: "VAPID não configurado" });
  webpush.setVapidDetails(Deno.env.get("VAPID_SUBJECT") || "https://localhost", pub, priv);

  let id = "";
  try { id = String((await req.json()).notification_id ?? ""); } catch { /* */ }
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json(400, { error: "pedido inválido" });

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
  const { data: n } = await db.from("notifications").select("id, household_id, user_id, kind, title, body, link").eq("id", id).maybeSingle();
  if (!n) return json(404, { error: "notificação inexistente" });

  let q = db.from("push_subscriptions").select("id, endpoint, p256dh, auth").eq("household_id", n.household_id);
  if (n.user_id) q = q.eq("user_id", n.user_id);
  const { data: subs } = await q;
  const payload = JSON.stringify({ title: n.title, body: n.body ?? "", link: n.link ?? "/notificacoes", tag: `${n.kind}-${n.id}` });

  let sent = 0, removed = 0;
  await Promise.all((subs ?? []).map(async (s) => {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 60 * 60 * 24, urgency: "normal" });
      sent++;
      await db.from("push_subscriptions").update({ last_used_at: new Date().toISOString() }).eq("id", s.id);
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) { await db.from("push_subscriptions").delete().eq("id", s.id); removed++; }
      else console.error("push falhou", code, (e as Error).message);
    }
  }));
  return json(200, { sent, removed });
});
