// Utilidades de servidor para hablar con Supabase (proyecto reto-plataforma).
// Usa la llave pública + funciones protegidas con SUPABASE_API_SECRET; las tablas están cerradas por RLS.
const URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const SECRET = process.env.SUPABASE_API_SECRET;

export async function rpc(fn, args, token) {
  if (!URL || !KEY) throw new Error("Supabase no configurado");
  const r = await fetch(`${URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: KEY, Authorization: `Bearer ${token || KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const txt = await r.text();
  const data = txt ? JSON.parse(txt) : null;
  if (!r.ok) throw new Error(`Supabase ${fn}: ${data?.message || r.status}`);
  return data;
}

// Configuración pública de una página de pago, con caché en memoria (60 s) por instancia.
const cache = new Map();
export async function paginaPublica(slug, { fresca = false } = {}) {
  const hit = cache.get(slug);
  if (!fresca && hit && Date.now() - hit.t < 60_000) return hit.v;
  const v = await rpc("pagina_publica", { p_slug: slug });
  cache.set(slug, { t: Date.now(), v });
  return v;
}

export const crearVenta = (venta) => rpc("srv_crear_venta", { p_secret: SECRET, p_venta: venta });
// monto (centavos): si el pago llega APROBADO con un monto distinto al total registrado, la venta queda en REVISAR y no da acceso.
export const actualizarVenta = (referencia, { wompi_id = null, estado = null, metodo = null, monto = null } = {}) =>
  rpc("srv_actualizar_venta", { p_secret: SECRET, p_referencia: referencia, p_wompi_id: wompi_id, p_estado: estado, p_metodo: metodo, p_monto: monto });
export const intentosTarjeta = (ip, email, documento) => rpc("srv_intentos_tarjeta", { p_secret: SECRET, p_ip: ip, p_email: email, p_documento: documento });
export const ventaMeta = (referencia) => rpc("srv_venta_meta", { p_secret: SECRET, p_referencia: referencia });

// Crea la cuenta del alumno si la venta está aprobada y aún no existe (idempotente).
export const darAcceso = (referencia) => rpc("srv_dar_acceso", { p_secret: SECRET, p_referencia: referencia });
// Devuelve la contraseña temporal una sola vez (o indica que ya tenía cuenta).
export const mostrarCredencial = (referencia) => rpc("srv_mostrar_credencial", { p_secret: SECRET, p_referencia: referencia });
// Cola de tareas posteriores a la compra (correo y Alegra).
export const encolarTareas = (referencia) => rpc("srv_tareas_encolar", { p_secret: SECRET, p_referencia: referencia });
export const tomarTarea = (tipo, referencia = null) => rpc("srv_tareas_tomar", { p_secret: SECRET, p_tipo: tipo, p_referencia: referencia });
export const cerrarTarea = (id, { ok, error = null, esperar = null }) =>
  rpc("srv_tareas_cerrar", { p_secret: SECRET, p_id: id, p_ok: ok, p_error: error, p_esperar: esperar });
export const crearRecuperacion = (email, tokenHash) => rpc("srv_crear_recuperacion", { p_secret: SECRET, p_email: email, p_token_hash: tokenHash });
export const usarRecuperacion = (tokenHash, password) => rpc("srv_usar_recuperacion", { p_secret: SECRET, p_token_hash: tokenHash, p_password: password });

export const productosComprados = (email, ids) => rpc("srv_productos_comprados", { p_secret: SECRET, p_email: email, p_productos: ids });
