// Vercel Function — /api/enviar-clave (solo administradores)
// POST {email} con Authorization: Bearer <sesión del admin> → genera contraseña temporal y la envía por correo.
import { rpc } from "./_supabase.js";
import { enviarCorreo, correoNuevaClave } from "./_correo.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const email = String(b.email || "").trim().toLowerCase();
  if (!token || !email) return res.status(400).json({ ok: false, error: "Faltan datos." });
  let password;
  try {
    // La función verifica en la base que la sesión sea de un administrador.
    password = await rpc("admin_restablecer_clave", { p_email: email }, token);
  } catch (e) {
    return res.status(403).json({ ok: false, error: "No autorizado." });
  }
  try {
    await enviarCorreo({ to: email, ...correoNuevaClave({ nombre: b.nombre, email, password }) });
    return res.status(200).json({ ok: true, enviado: true, password });
  } catch (e) {
    console.error("[enviar-clave]", e.message);
    return res.status(200).json({ ok: true, enviado: false, password });
  }
}
