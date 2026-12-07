// Vercel Function — /api/wompi-pagar
// GET  → configuración pública (llave pública + API) para tokenizar en el navegador.
// POST → valida comprador, calcula total en el servidor, firma y crea la transacción en Wompi.
// Los datos de la tarjeta NUNCA pasan por aquí: llegan solo como token de Wompi.
import crypto from "node:crypto";

const PRODUCTOS = {
  master_rst: { nombre: "Master Régimen Simple de Tributación 2026", precio: 347000 },
  comunidad: { nombre: "Comunidad del Reto Tributario", precio: 1297000 },
};
const TIPOS_DOC = ["CC", "CE", "NIT", "PP", "TI"];

// Cupones de descuento: CÓDIGO -> % de descuento sobre el Master RST (no aplica a la Comunidad).
// Ejemplo: { RST10: 10, AMIGO20: 20 }
const CUPONES = {};
const cupon = (c) => {
  const k = String(c || "").trim().toUpperCase();
  return k && CUPONES[k] ? { codigo: k, pct: CUPONES[k] } : null;
};

const apiBase = (pub) => (pub.startsWith("pub_test_") ? "https://sandbox.wompi.co/v1" : "https://production.wompi.co/v1");

export default async function handler(req, res) {
  const PUB = process.env.WOMPI_PUBLIC_KEY;
  const PRV = process.env.WOMPI_PRIVATE_KEY;
  const INTEGRITY = process.env.WOMPI_INTEGRITY_SECRET;
  if (!PUB || !PRV || !INTEGRITY) return res.status(500).json({ error: "Pagos no configurados" });
  const API = apiBase(PUB);

  if (req.method === "GET" && req.query && req.query.cupon !== undefined) {
    const c = cupon(req.query.cupon);
    return c ? res.status(200).json(c) : res.status(404).json({ error: "Cupón no válido" });
  }
  if (req.method === "GET") {
    res.setHeader("Cache-Control", "public, max-age=300");
    return res.status(200).json({ publicKey: PUB, api: API, test: PUB.startsWith("pub_test_") });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const email = String(b.email || "").trim();
  const nombre = String(b.nombre || "").trim();
  const documento = String(b.documento || "").replace(/[^0-9A-Za-z]/g, "");
  const tipoDoc = TIPOS_DOC.includes(b.tipoDoc) ? b.tipoDoc : "CC";
  const telefono = String(b.telefono || "").replace(/\D/g, "");
  const pm = b.metodo || {};

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || nombre.length < 3 || documento.length < 5 || telefono.length < 7) {
    return res.status(422).json({ error: "Revisa tus datos personales." });
  }
  if (!b.acceptance_token || !b.accept_personal_auth) {
    return res.status(422).json({ error: "Debes aceptar los términos y la autorización de datos." });
  }

  let payment_method;
  switch (pm.type) {
    case "CARD": {
      const cuotas = Math.min(36, Math.max(1, parseInt(pm.installments, 10) || 1));
      if (!pm.token) return res.status(422).json({ error: "Faltan los datos de la tarjeta." });
      payment_method = { type: "CARD", token: String(pm.token), installments: cuotas };
      break;
    }
    case "NEQUI": {
      const cel = String(pm.phone_number || "").replace(/\D/g, "");
      if (!/^3\d{9}$/.test(cel)) return res.status(422).json({ error: "Número Nequi inválido (10 dígitos, empieza en 3)." });
      payment_method = { type: "NEQUI", phone_number: cel };
      break;
    }
    case "PSE": {
      if (!pm.financial_institution_code) return res.status(422).json({ error: "Selecciona tu banco." });
      payment_method = {
        type: "PSE",
        user_type: pm.user_type === 1 || pm.user_type === "1" ? 1 : 0,
        user_legal_id_type: tipoDoc,
        user_legal_id: documento,
        financial_institution_code: String(pm.financial_institution_code),
        payment_description: "Master RST 2026",
      };
      break;
    }
    case "BANCOLOMBIA_TRANSFER":
      payment_method = { type: "BANCOLOMBIA_TRANSFER", user_type: "PERSON", payment_description: "Master RST 2026" };
      break;
    default:
      return res.status(422).json({ error: "Selecciona un medio de pago." });
  }

  const items = ["master_rst"];
  if (b.comunidad) items.push("comunidad");
  const cup = cupon(b.cupon);
  const descuento = cup ? Math.round((PRODUCTOS.master_rst.precio * cup.pct) / 100) : 0;
  const total = items.reduce((s, k) => s + PRODUCTOS[k].precio, 0) - descuento;
  const amount_in_cents = total * 100;
  const currency = "COP";
  const reference = `RST-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const signature = crypto.createHash("sha256").update(`${reference}${amount_in_cents}${currency}${INTEGRITY}`).digest("hex");
  const host = req.headers["x-forwarded-host"] || req.headers.host || "www.retotributario.co";

  const payload = {
    acceptance_token: String(b.acceptance_token),
    accept_personal_auth: String(b.accept_personal_auth),
    amount_in_cents, currency, signature, reference,
    customer_email: email,
    redirect_url: `https://${host}/pagorst/gracias`,
    customer_data: { phone_number: telefono, full_name: nombre, legal_id: documento, legal_id_type: tipoDoc },
    payment_method,
  };

  const r = await fetch(`${API}/transactions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${PRV}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = await r.json().catch(() => ({}));

  console.log("[pagorst] orden", JSON.stringify({
    reference, items, cupon: cup && cup.codigo, total, email, nombre, tipoDoc, documento, telefono, metodo: pm.type,
    wompi: r.ok ? { id: j.data?.id, status: j.data?.status } : j.error,
  }));

  if (!r.ok) {
    const msgs = j.error?.messages ? Object.values(j.error.messages).flat().join(" ") : j.error?.reason || "No se pudo crear el pago.";
    return res.status(400).json({ error: String(msgs) });
  }
  return res.status(200).json({ id: j.data.id, status: j.data.status, reference });
}
