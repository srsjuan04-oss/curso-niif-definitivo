// Vercel Function — /api/wompi-firma
// Valida datos del comprador, calcula el total EN EL SERVIDOR y firma la transacción
// con el secreto de integridad de Wompi (variable de entorno, nunca llega al navegador).
import crypto from "node:crypto";

const PRODUCTOS = {
  master_rst: { nombre: "Master Régimen Simple de Tributación 2026", precio: 347000 },
  comunidad: { nombre: "Comunidad del Reto Tributario", precio: 1297000 },
};
const TIPOS_DOC = ["CC", "CE", "NIT", "PP", "TI"];

export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const PUBLIC_KEY = process.env.WOMPI_PUBLIC_KEY;
  const INTEGRITY = process.env.WOMPI_INTEGRITY_SECRET;
  if (!PUBLIC_KEY || !INTEGRITY) return res.status(500).json({ error: "Pagos no configurados" });

  const b = typeof req.body === "string" ? JSON.parse(req.body || "{}") : req.body || {};
  const email = String(b.email || "").trim();
  const nombre = String(b.nombre || "").trim();
  const documento = String(b.documento || "").replace(/[^0-9A-Za-z]/g, "");
  const tipoDoc = TIPOS_DOC.includes(b.tipoDoc) ? b.tipoDoc : "CC";
  const telefono = String(b.telefono || "").replace(/\D/g, "");

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || nombre.length < 3 || documento.length < 5 || telefono.length < 7) {
    return res.status(422).json({ error: "Revisa los datos del formulario." });
  }

  const items = ["master_rst"];
  if (b.comunidad) items.push("comunidad");
  const total = items.reduce((s, k) => s + PRODUCTOS[k].precio, 0);
  const amountInCents = total * 100;
  const currency = "COP";
  const reference = `RST-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
  const signature = crypto.createHash("sha256").update(`${reference}${amountInCents}${currency}${INTEGRITY}`).digest("hex");

  console.log("[pagorst] orden", JSON.stringify({ reference, items, total, email, nombre, tipoDoc, documento, telefono }));

  const host = req.headers["x-forwarded-host"] || req.headers.host || "www.retotributario.co";
  return res.status(200).json({
    reference, amountInCents, currency, signature,
    publicKey: PUBLIC_KEY,
    redirectUrl: `https://${host}/pagorst/gracias`,
  });
}
