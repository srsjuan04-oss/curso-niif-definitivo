// Vercel Function — /api/recuperar
// POST {email}            → envía un enlace para crear nueva contraseña (vence en 1 h, un solo uso).
// POST {token, password}  → aplica la nueva contraseña.
import crypto from "node:crypto";
import { crearRecuperacion, usarRecuperacion } from "./_supabase.js";
import { enviarCorreo, correoRecuperar, AREA } from "./_correo.js";

const hash = (t) => crypto.createHash("sha256").update(t).digest("hex");

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};

  if (b.token) {
    const token = String(b.token).replace(/[^0-9a-f]/g, "");
    const password = String(b.password || "");
    if (token.length !== 64 || password.length < 8) return res.status(422).json({ ok: false, error: "Datos inválidos." });
    try {
      const ok = await usarRecuperacion(hash(token), password);
      return ok ? res.status(200).json({ ok: true }) : res.status(410).json({ ok: false, error: "El enlace venció o ya fue usado. Pide uno nuevo." });
    } catch (e) {
      console.error("[recuperar] usar", e.message);
      return res.status(502).json({ ok: false, error: "No pudimos cambiar la contraseña. Intenta de nuevo." });
    }
  }

  const email = String(b.email || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(422).json({ ok: false, error: "Escribe un email válido." });
  try {
    const token = crypto.randomBytes(32).toString("hex");
    const r = await crearRecuperacion(email, hash(token));
    if (r?.ok) await enviarCorreo({ to: r.email, ...correoRecuperar({ nombre: r.nombre, enlace: `${AREA}#restablecer/${token}` }) });
  } catch (e) {
    console.error("[recuperar] crear", e.message);
  }
  // Misma respuesta exista o no la cuenta (no revela qué emails están registrados).
  return res.status(200).json({ ok: true });
}
