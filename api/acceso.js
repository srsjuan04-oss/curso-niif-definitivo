// Vercel Function — /api/acceso?id=<id de transacción Wompi>
// Usada por la página de gracias: si el pago está APROBADO, entrega los datos de acceso al área de miembros.
// La contraseña temporal se entrega UNA sola vez; después solo se indica que ya tiene cuenta.
import { actualizarVenta, mostrarCredencial } from "./_supabase.js";
import { notificarCompra } from "./_correo.js";

const apiBase = (pub) => (pub.startsWith("pub_test_") ? "https://sandbox.wompi.co/v1" : "https://production.wompi.co/v1");

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const id = String(req.query.id || "").replace(/[^0-9A-Za-z\-_]/g, "");
  const PUB = process.env.WOMPI_PUBLIC_KEY;
  if (!id || !PUB) return res.status(400).json({ ok: false });

  // El estado se consulta directamente a Wompi desde el servidor (no se confía en el navegador).
  const r = await fetch(`${apiBase(PUB)}/transactions/${id}`);
  if (!r.ok) return res.status(404).json({ ok: false });
  const tx = (await r.json()).data;
  if (!tx || tx.status !== "APPROVED") return res.status(200).json({ ok: false, estado: tx?.status });
  if (Date.now() - new Date(tx.created_at).getTime() > 7 * 86400000) return res.status(200).json({ ok: false, vencido: true });

  try {
    await actualizarVenta(tx.reference, { wompi_id: tx.id, estado: tx.status, metodo: tx.payment_method_type });
    await notificarCompra(tx.reference).catch((e) => console.error("[acceso] correo", e.message));
    const c = await mostrarCredencial(tx.reference);
    return res.status(200).json(c);
  } catch (e) {
    console.error("[acceso]", e.message);
    return res.status(502).json({ ok: false });
  }
}
