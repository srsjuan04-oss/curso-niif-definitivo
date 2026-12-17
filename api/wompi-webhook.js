// Vercel Function — /api/wompi-webhook
// URL de eventos para configurar en Wompi: https://www.retotributario.co/api/wompi-webhook
// Verifica la firma del evento con el secreto de eventos y registra el pago en los logs de Vercel.
import crypto from "node:crypto";
import { actualizarVenta } from "./_supabase.js";
import { notificarCompra } from "./_correo.js";
import { facturarAlegra } from "./_alegra.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).send("Method not allowed");
  const SECRET = process.env.WOMPI_EVENTS_SECRET;
  if (!SECRET) return res.status(500).send("not configured");

  let ev;
  try { ev = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {}; } catch { return res.status(400).send("bad request"); }
  const props = ev?.signature?.properties;
  if (!Array.isArray(props) || ev.timestamp == null) return res.status(400).send("bad request");

  const valor = (path) => path.split(".").reduce((o, k) => (o && k in o ? o[k] : ""), ev.data);
  const cadena = props.map((p) => String(valor(p))).join("") + ev.timestamp + SECRET;
  const esperado = crypto.createHash("sha256").update(cadena).digest("hex");
  const recibido = String(ev.signature.checksum || "").toLowerCase();

  if (esperado.length !== recibido.length || !crypto.timingSafeEqual(Buffer.from(esperado), Buffer.from(recibido))) {
    console.warn("[pagorst] webhook con firma inválida");
    return res.status(401).send("invalid signature");
  }

  const tx = ev.data?.transaction || {};
  console.log("[pagorst] pago", JSON.stringify({
    evento: ev.event, referencia: tx.reference, id: tx.id, estado: tx.status,
    valor: tx.amount_in_cents / 100, email: tx.customer_email, medio: tx.payment_method_type,
  }));

  if (tx.reference) {
    try {
      await actualizarVenta(tx.reference, { wompi_id: tx.id, estado: tx.status, metodo: tx.payment_method_type, monto: tx.amount_in_cents ?? null });
      if (tx.status === "APPROVED") await notificarCompra(tx.reference); // cuenta del área de miembros + correo
    } catch (e) {
      console.error("[pagorst] webhook: no se pudo actualizar la venta", e.message);
      return res.status(500).send("retry"); // Wompi reintenta el evento
    }
    // Borrador de factura en Alegra. Un fallo aquí no hace reintentar a Wompi: queda en la venta para reintentarlo desde el panel.
    if (tx.status === "APPROVED") {
      try {
        const f = await facturarAlegra(tx.reference);
        if (f.omitida) console.log("[alegra] omitida", tx.reference, f.omitida);
      } catch (e) { console.error("[alegra] webhook", tx.reference, e.message); }
    }
  }

  return res.status(200).send("ok");
}
