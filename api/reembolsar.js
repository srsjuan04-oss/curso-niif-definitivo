// Vercel Function — /api/reembolsar (solo administradores)
// POST { venta_id, monto, motivo, quitar_acceso, manual }
//   Authorization: Bearer <sesión del admin en Supabase>
// - Automático: pide el reembolso a Wompi (POST /v1/refunds) con la llave privada; total o parcial.
// - manual=true: solo registra que el dinero se devolvió por fuera (transferencia, panel de Wompi…).
// La base verifica que la sesión sea de un admin y bloquea la venta para evitar reembolsos dobles.
import { rpc } from "./_supabase.js";
import { leerCuerpo } from "./_meta.js";

const apiBase = (pub) => (pub.startsWith("pub_test_") ? "https://sandbox.wompi.co/v1" : "https://production.wompi.co/v1");

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const b = leerCuerpo(req);
  if (!token || !b) return res.status(400).json({ ok: false, error: "Solicitud inválida." });
  const id = String(b.venta_id || "");
  const monto = Math.round(Number(b.monto));
  const motivo = String(b.motivo || "Solicitud del cliente").slice(0, 200);
  const quitar = b.quitar_acceso !== false;

  let v;
  try {
    v = await rpc("admin_iniciar_reembolso", { p_id: id, p_monto: monto }, token);
  } catch (e) {
    const m = String(e.message || "").replace(/^Supabase [^:]+:\s*/, "");
    return res.status(/autorizado/i.test(m) ? 403 : 422).json({ ok: false, error: m || "No se pudo iniciar el reembolso." });
  }

  const registrar = (r) => rpc("admin_registrar_reembolso", { p_id: id, p_r: r, p_quitar_acceso: quitar }, token);

  if (b.manual) {
    await registrar({ estado: "MANUAL", monto, motivo });
    console.log("[reembolso] manual", JSON.stringify({ referencia: v.referencia, monto, por: v.email }));
    return res.status(200).json({ ok: true, estado: "MANUAL" });
  }

  const PUB = process.env.WOMPI_PUBLIC_KEY, PRV = process.env.WOMPI_PRIVATE_KEY;
  let r, j;
  try {
    r = await fetch(`${apiBase(PUB || "")}/refunds`, {
      method: "POST",
      headers: { Authorization: `Bearer ${PRV}`, "Content-Type": "application/json" },
      body: JSON.stringify({ transaction_id: v.wompi_id, amount_in_cents: monto * 100, reason: motivo, reference: v.referencia }),
    });
    j = await r.json().catch(() => ({}));
  } catch (e) {
    j = { error: { reason: "No hubo respuesta de Wompi: " + e.message } };
  }
  const d = j?.data;
  console.log("[reembolso] wompi", JSON.stringify({ referencia: v.referencia, monto, http: r?.status, data: d, error: j?.error, por: v.email }));

  if (r?.ok && d && ["APPROVED", "PENDING"].includes(d.status)) {
    await registrar({ estado: d.status, monto, motivo, wompi_refund_id: d.id, mensaje: d.status_message || null });
    return res.status(200).json({ ok: true, estado: d.status });
  }
  const e = j?.error || {};
  const error = d?.status
    ? `Wompi respondió ${d.status}${d.status_message ? ": " + d.status_message : ""}`
    : e.messages ? Object.values(e.messages).flat().join(" ") : e.reason || `Wompi no aceptó el reembolso (HTTP ${r?.status || "sin respuesta"}).`;
  await registrar({ estado: d?.status || "ERROR", monto, motivo, error }).catch(() => {});
  return res.status(502).json({ ok: false, error });
}
