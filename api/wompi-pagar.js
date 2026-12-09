// Vercel Function — /api/wompi-pagar
// GET  → configuración pública (llave pública + API) para tokenizar en el navegador.
// POST → valida comprador, calcula total en el servidor, firma y crea la transacción en Wompi.
// Los datos de la tarjeta NUNCA pasan por aquí: llegan solo como token de Wompi.
import crypto from "node:crypto";
import { paginaPublica, crearVenta, actualizarVenta, intentosTarjeta } from "./_supabase.js";
import { eventoMeta, datosNavegador, ipDe, leerCuerpo } from "./_meta.js";

const MAX_INTENTOS_TARJETA = 5; // pagos con tarjeta no aprobados por IP / email / documento en 24 h

// Los productos y precios vienen de la plataforma (Supabase), según la página de pago (slug).
const TIPOS_DOC = ["CC", "CE", "NIT", "PP", "TI"];

// Cupones de descuento: CÓDIGO -> % de descuento sobre el producto principal (no aplica a los adicionales).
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

  const b = leerCuerpo(req);
  if (!b) return res.status(400).json({ error: "Solicitud inválida." });
  res.setHeader("Cache-Control", "no-store");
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
        payment_description: "Reto Tributario",
      };
      break;
    }
    case "BANCOLOMBIA_TRANSFER":
      payment_method = { type: "BANCOLOMBIA_TRANSFER", user_type: "PERSON", payment_description: "Reto Tributario" };
      break;
    default:
      return res.status(422).json({ error: "Selecciona un medio de pago." });
  }

  // Límite anti "card testing": máximo 5 intentos con tarjeta no aprobados en 24 h.
  const ip = ipDe(req);
  if (payment_method.type === "CARD") {
    let n = 0;
    try { n = await intentosTarjeta(ip, email, documento); } catch (e) { console.error("[pagar] intentos", e.message); }
    if (n >= MAX_INTENTOS_TARJETA) {
      console.warn("[pagar] límite de intentos con tarjeta", JSON.stringify({ ip, email, documento, n }));
      return res.status(429).json({ error: "Superaste el número de intentos con tarjeta. Intenta más tarde, usa otro medio de pago (PSE, Nequi o Bancolombia) o escríbenos por WhatsApp." });
    }
  }

  const slug = String(b.pagina || "master-rst").toLowerCase();
  let pagina;
  try { pagina = await paginaPublica(slug); } catch (e) { console.error("[pagar] pagina", e.message); }
  if (!pagina) return res.status(404).json({ error: "Esta página de pago no está disponible." });
  const items = [{ id: pagina.producto.id, nombre: pagina.producto.nombre, precio: pagina.producto.precio }];
  // Adicionales: solo los configurados en esta página; el precio sale de la plataforma, nunca del navegador.
  const ofrecidos = pagina.bumps || (pagina.bump ? [pagina.bump] : []);
  const pedidos = new Set(Array.isArray(b.adicionales) ? b.adicionales.map(String) : (b.comunidad && ofrecidos[0] ? [ofrecidos[0].id] : []));
  for (const x of ofrecidos) if (pedidos.has(x.id)) items.push({ id: x.id, nombre: x.nombre, precio: x.precio, bump: true });
  const cup = cupon(b.cupon);
  const descuento = cup ? Math.round((pagina.producto.precio * cup.pct) / 100) : 0;
  const total = items.reduce((s, it) => s + it.precio, 0) - descuento;
  const amount_in_cents = total * 100;
  const currency = "COP";
  // La referencia empieza con la dirección de la página de pago (ej. PRUEBA-…, MASTER-RST-…) para identificar el producto.
  const reference = `${slug.toUpperCase().replace(/[^A-Z0-9-]/g, "").slice(0, 40) || "RST"}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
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

  const nav = datosNavegador(req, b.px || {});
  const icId = String(b.px?.event_id || reference).slice(0, 80);
  // Evento InitiateCheckout por servidor (se deduplica con el del Pixel usando el mismo event_id).
  const ic = eventoMeta({ nombre: "InitiateCheckout", eventId: icId, valor: total, ip, nav, comprador: { email, telefono, nombre, documento }, items });

  // Registrar la venta antes de cobrar, para que ningún pago quede sin su registro.
  try {
    await crearVenta({
      referencia: reference, estado: "PENDING", metodo: pm.type, cuotas: payment_method.installments || null,
      total, cupon: cup ? cup.codigo : "", items, pagina_slug: slug,
      email, nombre, tipo_doc: tipoDoc, documento, telefono,
      ip, meta: { ...nav, ic_event_id: icId },
    });
  } catch (e) {
    console.error("[pagar] no se pudo registrar la venta", e.message);
    return res.status(503).json({ error: "No pudimos iniciar el pago. Intenta de nuevo en un momento." });
  }

  const r = await fetch(`${API}/transactions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${PRV}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const j = await r.json().catch(() => ({}));

  console.log("[pagorst] orden", JSON.stringify({
    reference, pagina: slug, items: items.map((i) => i.nombre), cupon: cup && cup.codigo, total, email, nombre, tipoDoc, documento, telefono, metodo: pm.type,
    wompi: r.ok ? { id: j.data?.id, status: j.data?.status } : j.error,
  }));

  try {
    await actualizarVenta(reference, r.ok ? { wompi_id: j.data.id, estado: j.data.status } : { estado: "ERROR" });
  } catch (e) { console.error("[pagar] actualizar venta", e.message); }

  await ic;
  if (!r.ok) {
    const msgs = j.error?.messages ? Object.values(j.error.messages).flat().join(" ") : j.error?.reason || "No se pudo crear el pago.";
    return res.status(400).json({ error: String(msgs), registrada: true });
  }
  return res.status(200).json({ id: j.data.id, status: j.data.status, reference });
}
