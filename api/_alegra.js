// Integración con Alegra: crea un BORRADOR de factura de venta cuando un pago queda aprobado.
// Credenciales (correo + token de Alegra) guardadas en Supabase, esquema privado; nunca llegan al navegador.
// API: https://api.alegra.com/api/v1 · Autenticación Basic base64("correo:token").
import crypto from "node:crypto";
import { rpc } from "./_supabase.js";

const API = "https://api.alegra.com/api/v1";
const SECRET = () => process.env.SUPABASE_API_SECRET;

export const configAlegra = () => rpc("srv_alegra", { p_secret: SECRET() });
const reclamar = (referencia) => rpc("srv_factura_reclamar", { p_secret: SECRET(), p_referencia: referencia });
const guardarFactura = (referencia, factura) => rpc("srv_factura_guardar", { p_secret: SECRET(), p_referencia: referencia, p_factura: factura });

// Llamada a la API de Alegra con las credenciales dadas.
export async function alegra(cred, ruta, { method = "GET", body, headers = {} } = {}) {
  const auth = Buffer.from(`${cred.email}:${cred.token}`).toString("base64");
  const r = await fetch(API + ruta, {
    method,
    headers: { Authorization: `Basic ${auth}`, Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const txt = await r.text();
  let j = null;
  try { j = txt ? JSON.parse(txt) : null; } catch { j = { message: txt.slice(0, 300) }; }
  if (!r.ok) {
    const m = j?.message || j?.error?.message || (Array.isArray(j) ? j.map((e) => e.message).join(" ") : "") || `HTTP ${r.status}`;
    const err = new Error(r.status === 401 ? "Alegra rechazó el correo o el token (401)." : `Alegra: ${m}`);
    err.status = r.status;
    if (r.status === 429) err.esperar = Math.min(120, Math.max(1, Math.ceil(Number(r.headers.get("x-rate-limit-reset")) || 60)));
    throw err;
  }
  return j;
}

// En búsquedas opcionales se tolera un 4xx, pero no un límite o una caída: seguir crearía clientes o ítems repetidos.
const siFalla = (valor) => (e) => { if (e.status >= 400 && e.status < 500 && e.status !== 429) return valor; throw e; };

// Dígito de verificación DIAN para NIT.
export function dvNit(nit) {
  const pesos = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];
  const d = String(nit).replace(/\D/g, "").split("").reverse();
  const s = d.reduce((a, n, i) => a + Number(n) * pesos[i], 0) % 11;
  return s > 1 ? 11 - s : s;
}

// "Juan Pablo Giraldo Pérez" → nombres y apellidos.
function partirNombre(full) {
  const p = String(full || "").trim().split(/\s+/).filter(Boolean);
  if (p.length <= 1) return { firstName: p[0] || "Cliente", lastName: "." };
  if (p.length === 2) return { firstName: p[0], lastName: p[1] };
  if (p.length === 3) return { firstName: p[0], lastName: p[1], secondLastName: p[2] };
  return { firstName: p[0], secondName: p.slice(1, p.length - 2).join(" "), lastName: p[p.length - 2], secondLastName: p[p.length - 1] };
}

const TIPOS = { CC: "CC", CE: "CE", NIT: "NIT", PP: "PP", TI: "TI" };

// Busca el cliente por documento; si no existe, lo crea.
async function clienteAlegra(cred, v) {
  const cfg = cred.config || {};
  let numero = String(v.documento || "").replace(/\D/g, "") || String(v.documento || "");
  const tipo = TIPOS[v.tipo_doc] || "CC";
  let dv = null;
  if (tipo === "NIT") {
    // Si escribieron el NIT con el dígito de verificación pegado (10 dígitos), se separa.
    if (numero.length === 10 && dvNit(numero.slice(0, 9)) === Number(numero[9])) numero = numero.slice(0, 9);
    dv = String(dvNit(numero));
  }

  const encontrados = await alegra(cred, `/contacts?identification=${encodeURIComponent(numero)}&limit=30`).catch(siFalla([]));
  const ya = (Array.isArray(encontrados) ? encontrados : []).find((c) => {
    const n = String(c.identificationObject?.number ?? c.identification ?? "").replace(/\D/g, "");
    return n === numero;
  });
  if (ya) return { id: ya.id, nuevo: false };

  const nombre = String(v.nombre || "").trim() || "Cliente";
  const telefono = String(v.telefono || "").replace(/\D/g, "");
  let cuerpo;
  if (cred.pais === "colombia") {
    const direccion = {
      address: cfg.direccion || "No informada",
      ...(cfg.ciudad ? { city: cfg.ciudad } : {}),
      ...(cfg.departamento ? { department: cfg.departamento } : {}),
      country: "Colombia",
    };
    cuerpo = tipo === "NIT"
      ? { name: nombre, kindOfPerson: "LEGAL_ENTITY", regime: cfg.regimen_empresa || "COMMON_REGIME", identificationObject: { type: "NIT", number: numero, dv } }
      : { name: nombre, nameObject: partirNombre(nombre), kindOfPerson: "PERSON_ENTITY", regime: cfg.regimen_persona || "SIMPLIFIED_REGIME", identificationObject: { type: tipo, number: numero } };
    Object.assign(cuerpo, { email: v.email, ...(telefono ? { phonePrimary: telefono } : {}), address: direccion, type: ["client"] });
  } else {
    cuerpo = { name: nombre, identification: numero, email: v.email, ...(telefono ? { phonePrimary: telefono } : {}), type: ["client"] };
  }

  try {
    const c = await alegra(cred, "/contacts", { method: "POST", body: cuerpo });
    return { id: c.id, nuevo: true };
  } catch (e) {
    // Algunas cuentas esperan el nombre de persona natural como objeto en "name".
    if (cred.pais === "colombia" && cuerpo.nameObject && e.status === 400) {
      const { nameObject, ...resto } = cuerpo;
      const c = await alegra(cred, "/contacts", { method: "POST", body: { ...resto, name: nameObject } });
      return { id: c.id, nuevo: true };
    }
    throw e;
  }
}

const redondear = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const mapear = (producto, item) => rpc("srv_alegra_mapear", { p_secret: SECRET(), p_producto: String(producto), p_item: String(item) });
const normNombre = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim();

// Ítem de Alegra para un producto de la plataforma. Orden: asociación guardada → ítem con el mismo nombre → ítem nuevo (servicio).
// Lo que encuentra o crea queda asociado para las siguientes ventas.
async function itemPara(cred, it, unitario) {
  const mapa = cred.config?.items || {};
  if (mapa[it.id]) return String(mapa[it.id]);
  const nombre = String(it.nombre || "Producto").slice(0, 150);

  const lista = await alegra(cred, `/items?name=${encodeURIComponent(nombre)}&limit=30`).catch(siFalla([]));
  const ya = (Array.isArray(lista) ? lista : []).find((x) => normNombre(x.name) === normNombre(nombre) && x.status !== "inactive");
  let id = ya?.id;

  if (!id) {
    const impId = cred.config?.impuesto || null;
    let pct = 0;
    if (impId) {
      const imp = await alegra(cred, `/taxes/${encodeURIComponent(impId)}`).catch(siFalla(null));
      pct = parseFloat(imp?.percentage) || 0;
    }
    const cuerpo = {
      name: nombre, type: "service",
      price: redondear(unitario / (1 + pct / 100), 2),
      reference: ("RT-" + String(it.id).replace(/-/g, "").slice(0, 12)).toUpperCase(),
      description: "Creado automáticamente por plataforma.retotributario.co",
      ...(impId ? { tax: [{ id: String(impId) }] } : {}),
    };
    let nuevo;
    try { nuevo = await alegra(cred, "/items", { method: "POST", body: cuerpo }); }
    catch (e) {
      if (e.status !== 400) throw e;
      const { type, reference, ...sinTipo } = cuerpo; // algunas cuentas no aceptan "type" o la referencia
      nuevo = await alegra(cred, "/items", { method: "POST", body: sinTipo });
    }
    id = nuevo.id;
    console.log("[alegra] ítem creado", JSON.stringify({ producto: it.nombre, id }));
  }
  await mapear(it.id, id).catch((e) => console.error("[alegra] mapear", e.message));
  mapa[it.id] = String(id);
  return String(id);
}
// Fecha en Colombia (yyyy-mm-dd).
const hoyCO = (d = new Date()) => new Date(new Date(d).getTime() - 5 * 3600_000).toISOString().slice(0, 10);

// Construye las líneas de la factura: el precio que se envía es la base sin impuestos del ítem de Alegra,
// para que el total del borrador coincida con lo que pagó el cliente.
async function lineas(cred, v) {
  const items = v.items || [];
  const bruto = items.reduce((s, i) => s + (+i.precio || 0), 0);
  const descuento = Math.max(0, bruto - (+v.total || 0));
  const out = [];
  for (const [k, it] of items.entries()) {
    const cantidad = Math.max(1, +it.cantidad || 1);
    const unitario = (+it.precio || 0) / cantidad;
    const idAlegra = await itemPara(cred, it, unitario);
    const item = await alegra(cred, `/items/${encodeURIComponent(idAlegra)}`);
    const impuestos = (item.tax || []).filter((t) => t && t.id != null);
    const pct = impuestos.reduce((s, t) => s + (parseFloat(t.percentage) || 0), 0);
    const linea = { id: idAlegra, price: redondear(unitario / (1 + pct / 100), 4), quantity: cantidad, description: it.nombre };
    if (impuestos.length) linea.tax = impuestos.map((t) => ({ id: t.id }));
    if (k === 0 && descuento > 0 && it.precio > 0) linea.discount = redondear((descuento / it.precio) * 100, 4);
    out.push(linea);
  }
  return out;
}

// Idempotency-Key estable por venta (UUID v4 derivado de la referencia).
function claveIdempotencia(ref) {
  const h = crypto.createHash("sha256").update("alegra:" + ref).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const METODO = { CARD: "Tarjeta", NEQUI: "Nequi", PSE: "PSE", BANCOLOMBIA_TRANSFER: "Transferencia Bancolombia" };

// Notas de la factura (campo "anotation" de Alegra): salen en el PDF que recibe el cliente. Máximo 500 caracteres.
const NOTA_FACTURA = "En virtud de la Licencia de Funcionamiento otorgada mediante la Resolución No. 006056 de 2026, expedida por la Secretaría de Educación Municipal de Pereira, se reconoce a Reto Tributario S.A.S., identificada con NIT 901.672.090-4, como Institución de Educación para el Trabajo y el Desarrollo Humano.";

// Crea el borrador para una venta aprobada. manual=true: lo pide un admin (ignora el filtro de páginas).
export async function facturarAlegra(referencia, { manual = false } = {}) {
  const cred = await configAlegra();
  if (!cred?.token || !cred.email) return { ok: false, omitida: "Alegra no está conectado." };
  if (!manual && !cred.activo) return { ok: false, omitida: "La integración está desactivada." };

  const v = await reclamar(referencia);
  if (!v) return { ok: false, omitida: "La venta no está aprobada o ya tiene borrador." };

  const paginas = cred.config?.paginas || [];
  if (!manual && paginas.length && !paginas.includes(v.pagina_slug)) {
    await guardarFactura(referencia, null);
    return { ok: false, omitida: `La página ${v.pagina_slug} no está incluida en la facturación automática.` };
  }

  try {
    const cliente = await clienteAlegra(cred, v);
    const fecha = hoyCO(v.actualizado || v.creado);
    const cfg = cred.config || {};
    const cuerpo = {
      date: fecha, dueDate: fecha,
      client: { id: cliente.id },
      items: await lineas(cred, v),
      status: "draft",
      paymentForm: "CASH",
      ...(cfg.metodo_pago ? { paymentMethod: cfg.metodo_pago } : {}),
      ...(cfg.numeracion ? { numberTemplate: { id: String(cfg.numeracion) } } : {}),
      anotation: NOTA_FACTURA,
      observations: `Pago por ${METODO[v.metodo] || v.metodo || "Wompi"} · Wompi ${v.wompi_id || ""} · Ref. ${v.referencia}`.slice(0, 500),
    };
    const f = await alegra(cred, "/invoices", { method: "POST", body: cuerpo, headers: { "Idempotency-Key": claveIdempotencia(referencia) } });
    const factura = {
      estado: "borrador", id: String(f.id), numero: f.numberTemplate?.fullNumber || f.numberTemplate?.number || null,
      total: f.total ?? null, cliente: String(cliente.id), cliente_nuevo: cliente.nuevo, fecha: new Date().toISOString(), manual,
    };
    await guardarFactura(referencia, factura);
    console.log("[alegra] borrador", JSON.stringify({ referencia, id: factura.id, total: factura.total, pagado: v.total }));
    return { ok: true, factura };
  } catch (e) {
    const factura = { estado: "error", error: String(e.message).slice(0, 400), fecha: new Date().toISOString() };
    await guardarFactura(referencia, factura).catch(() => {});
    console.error("[alegra] error", referencia, e.message);
    return { ok: false, error: factura.error, esperar: e.esperar };
  }
}
