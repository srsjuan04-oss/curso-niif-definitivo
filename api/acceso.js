// Vercel Function — /api/acceso?id=<id de transacción Wompi>
// Usada por la página de gracias: si el pago está APROBADO, entrega los datos de acceso al área de miembros.
// La contraseña temporal se entrega UNA sola vez; después solo se indica que ya tiene cuenta.
import crypto from "node:crypto";
import { actualizarVenta, mostrarCredencial, ventaMeta } from "./_supabase.js";
import { compraComunidad } from "./_comunidad.js";
import { procesarCompra } from "./_cola.js";

const apiBase = (pub) => (pub.startsWith("pub_test_") ? "https://sandbox.wompi.co/v1" : "https://production.wompi.co/v1");

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const id = String(req.query.id || "").replace(/[^0-9A-Za-z\-_]/g, "");
  // La referencia (con parte aleatoria) la conoce solo el navegador que hizo el pago: sin ella no se entregan credenciales.
  const ref = String(req.query.ref || "").replace(/[^0-9A-Za-z\-]/g, "");
  const PUB = process.env.WOMPI_PUBLIC_KEY;
  if (!id || !PUB) return res.status(400).json({ ok: false });

  // El estado se consulta directamente a Wompi desde el servidor (no se confía en el navegador).
  const r = await fetch(`${apiBase(PUB)}/transactions/${id}`);
  if (!r.ok) return res.status(404).json({ ok: false });
  const tx = (await r.json()).data;
  if (!tx) return res.status(404).json({ ok: false });
  if (tx.status !== "APPROVED") {
    // Respaldo del webhook: deja la venta con su estado final (rechazada, error, anulada).
    if (["DECLINED", "ERROR", "VOIDED"].includes(tx.status) && tx.reference) {
      await actualizarVenta(tx.reference, { wompi_id: tx.id, estado: tx.status, metodo: tx.payment_method_type }).catch((e) => console.error("[acceso] sync", e.message));
    }
    return res.status(200).json({ ok: false, estado: tx.status });
  }
  if (Date.now() - new Date(tx.created_at).getTime() > 7 * 86400000) return res.status(200).json({ ok: false, vencido: true });
  const refValida = ref.length > 10 && ref.length === tx.reference.length &&
    crypto.timingSafeEqual(Buffer.from(ref), Buffer.from(tx.reference));

  try {
    await actualizarVenta(tx.reference, { wompi_id: tx.id, estado: tx.status, metodo: tx.payment_method_type, monto: tx.amount_in_cents });
    await procesarCompra(tx.reference, ["correo"]).catch((e) => console.error("[acceso] cola", e.message)); // respaldo del webhook
    const v = await ventaMeta(tx.reference);
    const comunidad = v?.estado === "APPROVED" ? compraComunidad(v.items) : null;
    if (comunidad === "sola") return res.status(200).json({ ok: true, comunidad }); // acceso por Hotmart: sin datos de la plataforma
    if (!refValida) return res.status(200).json({ ok: false, porCorreo: true });
    const c = await mostrarCredencial(tx.reference);
    return res.status(200).json(comunidad ? { ...c, comunidad } : c);
  } catch (e) {
    console.error("[acceso]", e.message);
    return res.status(502).json({ ok: false });
  }
}
