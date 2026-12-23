// Vercel Function — /api/wompi-pagar
// GET  → configuración pública (llave pública + API) para tokenizar en el navegador.
// POST → valida comprador, calcula total en el servidor, firma y crea la transacción en Wompi.
// Los datos de la tarjeta NUNCA pasan por aquí: llegan solo como token de Wompi.
import crypto from "node:crypto";
import { paginaPublica, crearVenta, actualizarVenta, intentosTarjeta, productosComprados } from "./_supabase.js";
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
    res.setHeader("Cache-Control", "public, max-age=300, s-maxage=3600, stale-while-revalidate=86400");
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

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || nombre.split(/\s+/).length < 2 || documento.length < 5 || telefono.length < 7 || telefono.length > 12) {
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
  try { pagina = await paginaPublica(slug); if (pagina?.tipo === "evento") pagina = await paginaPublica(slug, { fresca: true }); } catch (e) { console.error("[pagar] pagina", e.message); }
  if (!pagina) return res.status(404).json({ error: "Esta página de pago no está disponible." });
  // Eventos presenciales: varias entradas por compra, con los datos de cada asistente y control de cupos.
  const esEvento = pagina.tipo === "evento";
  let cantidad = 1, asistentes = null;
  if (esEvento) {
    const ev = pagina.evento || {};
    const max = Math.min(20, Math.max(1, parseInt(ev.max_por_compra, 10) || 10));
    cantidad = parseInt(b.cantidad, 10);
    if (!(cantidad >= 1 && cantidad <= max)) return res.status(422).json({ error: `Puedes comprar entre 1 y ${max} entradas por compra.` });
    if (ev.disponibles != null && cantidad > ev.disponibles) {
      return res.status(409).json({ error: ev.disponibles > 0 ? `Solo quedan ${ev.disponibles} cupos disponibles.` : "Lo sentimos, los cupos para este evento están agotados." });
    }
    const lista = Array.isArray(b.asistentes) ? b.asistentes.slice(0, cantidad) : [];
    if (lista.length !== cantidad) return res.status(422).json({ error: "Completa los datos de cada asistente." });
    asistentes = [];
    for (const [i, a] of lista.entries()) {
      const an = String(a?.nombre || "").trim().slice(0, 120), ad = String(a?.documento || "").replace(/[^0-9A-Za-z]/g, "").slice(0, 20), ae = String(a?.email || "").trim().toLowerCase().slice(0, 150);
      if (an.split(/\s+/).length < 2 || ad.length < 5 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(ae)) return res.status(422).json({ error: `Revisa los datos del asistente ${i + 1} (nombre completo, documento y email).` });
      asistentes.push({ nombre: an, documento: ad, email: ae, codigo: "EV-" + crypto.randomBytes(5).toString("hex").toUpperCase().slice(0, 8) });
    }
  }
  const { codigo, precio_id } = pagina.producto; // precio_id: precio adicional que cobra esta página (si no usa el principal)
  const items = [{ id: pagina.producto.id, ...(codigo ? { codigo } : {}), nombre: pagina.producto.nombre, precio: pagina.producto.precio * cantidad, ...(precio_id ? { precio_id } : {}), ...(esEvento ? { cantidad } : {}) }];
  // Adicionales: solo los configurados en esta página; el precio sale de la plataforma, nunca del navegador.
  const ofrecidos = pagina.bumps || (pagina.bump ? [pagina.bump] : []);
  const pedidos = new Set(Array.isArray(b.adicionales) ? b.adicionales.map(String) : (b.comunidad && ofrecidos[0] ? [ofrecidos[0].id] : []));
  for (const x of ofrecidos) if (pedidos.has(x.id)) items.push({ id: x.id, ...(x.codigo ? { codigo: x.codigo } : {}), nombre: x.nombre, precio: x.precio, bump: true });
  // Evita comprar dos veces el mismo curso con el mismo email (los eventos sí permiten comprar más entradas).
  if (!esEvento) {
    let ya = [];
    try { ya = await productosComprados(email, items.map((i) => i.id)); } catch (e) { console.error("[pagar] duplicado", e.message); }
    if (ya.length) {
      const nombres = items.filter((i) => ya.includes(i.id)).map((i) => i.nombre);
      const principal = ya.includes(pagina.producto.id);
      return res.status(409).json({
        codigo: "YA_COMPRADO", noRegistrar: true,
        error: principal
          ? `Ya compraste "${pagina.producto.nombre}" con el correo ${email}. Ingresa a tus cursos en plataforma.retotributario.co con ese correo; si olvidaste la contraseña, usa "¿Olvidaste tu contraseña?".`
          : `Ya tienes ${nombres.map((n) => `"${n}"`).join(" y ")} con el correo ${email}. Quítalo de la compra para continuar.`,
      });
    }
  }
  const cup = cupon(b.cupon);
  const descuento = cup ? Math.round((pagina.producto.precio * cantidad * cup.pct) / 100) : 0;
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
  const ic = eventoMeta({ nombre: "InitiateCheckout", eventId: icId, valor: total, ip, nav, comprador: { email, telefono, nombre, documento }, items, pagina: slug });

  // Registrar la venta antes de cobrar, para que ningún pago quede sin su registro.
  try {
    await crearVenta({
      referencia: reference, estado: "PENDING", metodo: pm.type, cuotas: payment_method.installments || null,
      total, cupon: cup ? cup.codigo : "", items, pagina_slug: slug,
      email, nombre, tipo_doc: tipoDoc, documento, telefono,
      ip, meta: { ...nav, ic_event_id: icId },
      vendedor: String(b.vendedor || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 40) || null,
      cantidad, asistentes,
    });
  } catch (e) {
    const ag = String(e.message || "").match(/CUPOS_AGOTADOS:(\d+)/);
    if (ag) return res.status(409).json({ error: +ag[1] > 0 ? `Solo quedan ${ag[1]} cupos disponibles.` : "Lo sentimos, los cupos para este evento se agotaron.", disponibles: +ag[1] });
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
    reference, pagina: slug, items: items.map((i) => i.nombre), cantidad, vendedor: b.vendedor || null, cupon: cup && cup.codigo, total, email, nombre, tipoDoc, documento, telefono, metodo: pm.type,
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
