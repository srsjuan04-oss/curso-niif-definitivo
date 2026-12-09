// Vercel Function — /api/incidencia
// El checkout avisa aquí cuando un intento de pago falla ANTES de registrarse la venta
// (tarjeta inválida, error de red, límite de intentos…), para que el equipo pueda contactar a la persona.
// Solo se llama después de que la persona aceptó la autorización de datos en el checkout.
import { rpc } from "./_supabase.js";
import { ipDe, leerCuerpo } from "./_meta.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const b = leerCuerpo(req);
  if (!b) return res.status(400).json({ ok: false });
  const email = String(b.email || "").trim().toLowerCase();
  const telefono = String(b.telefono || "").replace(/\D/g, "");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200) return res.status(422).json({ ok: false });
  try {
    await rpc("srv_registrar_incidencia", {
      p_secret: process.env.SUPABASE_API_SECRET,
      p_i: {
        email, telefono: telefono.slice(0, 15),
        nombre: String(b.nombre || "").trim().slice(0, 150),
        documento: String(b.documento || "").replace(/[^0-9A-Za-z]/g, "").slice(0, 30),
        pagina_slug: String(b.pagina || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 60),
        metodo: String(b.metodo || "").replace(/[^A-Z_]/g, "").slice(0, 30),
        motivo: String(b.motivo || "").slice(0, 300),
        total: Number.isFinite(+b.total) ? Math.round(+b.total) : null,
        ip: ipDe(req),
      },
    });
  } catch (e) {
    console.error("[incidencia]", e.message);
  }
  return res.status(200).json({ ok: true });
}
