// Utilidades de servidor para hablar con Supabase (proyecto reto-plataforma).
// Usa la llave pública + funciones protegidas con SUPABASE_API_SECRET; las tablas están cerradas por RLS.
const URL = process.env.SUPABASE_URL;
const KEY = process.env.SUPABASE_PUBLISHABLE_KEY;
const SECRET = process.env.SUPABASE_API_SECRET;

export async function rpc(fn, args) {
  if (!URL || !KEY) throw new Error("Supabase no configurado");
  const r = await fetch(`${URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const txt = await r.text();
  const data = txt ? JSON.parse(txt) : null;
  if (!r.ok) throw new Error(`Supabase ${fn}: ${data?.message || r.status}`);
  return data;
}

// Configuración pública de una página de pago, con caché en memoria (60 s) por instancia.
const cache = new Map();
export async function paginaPublica(slug) {
  const hit = cache.get(slug);
  if (hit && Date.now() - hit.t < 60_000) return hit.v;
  const v = await rpc("pagina_publica", { p_slug: slug });
  cache.set(slug, { t: Date.now(), v });
  return v;
}

export const crearVenta = (venta) => rpc("srv_crear_venta", { p_secret: SECRET, p_venta: venta });
export const actualizarVenta = (referencia, { wompi_id = null, estado = null, metodo = null } = {}) =>
  rpc("srv_actualizar_venta", { p_secret: SECRET, p_referencia: referencia, p_wompi_id: wompi_id, p_estado: estado, p_metodo: metodo });

// Crea la cuenta del alumno si la venta está aprobada y aún no existe (idempotente).
export const darAcceso = (referencia) => rpc("srv_dar_acceso", { p_secret: SECRET, p_referencia: referencia });
// Devuelve la contraseña temporal una sola vez (o indica que ya tenía cuenta).
export const mostrarCredencial = (referencia) => rpc("srv_mostrar_credencial", { p_secret: SECRET, p_referencia: referencia });
