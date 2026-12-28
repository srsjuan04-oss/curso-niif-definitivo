// Vercel Function — /api/webhooks (solo administradores)
// POST { accion, ... }  Authorization: Bearer <sesión del admin en Supabase>
//   probar   { webhook_id, evento } → envía un aviso de prueba y devuelve la respuesta del receptor
//   reenviar { envio_id }           → vuelve a enviar un aviso real
// La base verifica en cada función que la sesión sea de un administrador.
import { rpc } from "./_supabase.js";
import { leerCuerpo } from "./_meta.js";
import { enviarWebhook } from "./_webhooks.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const sesion = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const b = leerCuerpo(req);
  if (!sesion || !b || !["probar", "reenviar"].includes(b.accion)) return res.status(400).json({ ok: false, error: "Solicitud inválida." });

  let envio;
  try {
    envio = b.accion === "probar"
      ? await rpc("admin_webhook_probar", { p_webhook: b.webhook_id, p_evento: b.evento }, sesion)
      : await rpc("admin_webhook_reenviar", { p_envio: b.envio_id }, sesion);
  } catch (e) {
    const m = String(e.message || "").replace(/^Supabase [^:]+:\s*/, "");
    return res.status(/autorizado|JWT|permission/i.test(m) ? 403 : 422).json({ ok: false, error: m || "No se pudo preparar el envío." });
  }
  try {
    const r = await enviarWebhook(envio);
    return res.status(200).json({ ...r, payload: envio.payload });
  } catch (e) {
    console.error("[webhooks]", e.message);
    return res.status(502).json({ ok: false, error: "No se pudo guardar el resultado del envío. Revisa el historial." });
  }
}
