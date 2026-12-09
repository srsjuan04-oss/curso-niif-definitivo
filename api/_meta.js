// Meta Conversions API (servidor). Complementa el Pixel del navegador; se deduplica con el mismo event_id.
// Variables en Vercel: META_PIXEL_ID, META_CAPI_TOKEN y, solo para pruebas, META_TEST_EVENT_CODE.
import crypto from "node:crypto";

const h = (v) => (v ? crypto.createHash("sha256").update(String(v).trim().toLowerCase()).digest("hex") : undefined);
const tel = (t) => { const d = String(t || "").replace(/\D/g, ""); return d ? (d.length === 10 ? "57" + d : d) : ""; };

export function datosNavegador(req, b = {}) {
  const cookies = Object.fromEntries(String(req.headers.cookie || "").split(";").map((c) => c.trim().split("=")).filter((x) => x[0]).map(([k, ...v]) => [k, v.join("=")]));
  return {
    ua: String(req.headers["user-agent"] || "").slice(0, 400),
    fbp: String(b.fbp || cookies._fbp || "").slice(0, 200) || undefined,
    fbc: String(b.fbc || cookies._fbc || "").slice(0, 300) || undefined,
    url: String(b.url || req.headers.referer || "").slice(0, 500) || undefined,
  };
}

export async function eventoMeta({ nombre, eventId, valor, ip, nav = {}, comprador = {}, items = [], pagina = "" }) {
  const PIXEL = process.env.META_PIXEL_ID, TOKEN = process.env.META_CAPI_TOKEN;
  if (!PIXEL || !TOKEN) return;
  const partes = String(comprador.nombre || "").trim().split(/\s+/);
  const user_data = {
    em: h(comprador.email), ph: h(tel(comprador.telefono)), fn: h(partes[0]), ln: h(partes.slice(1).join(" ")),
    external_id: h(comprador.documento), country: h("co"),
    client_ip_address: ip || undefined, client_user_agent: nav.ua || undefined, fbp: nav.fbp, fbc: nav.fbc,
  };
  const body = {
    data: [{
      event_name: nombre, event_time: Math.floor(Date.now() / 1000), event_id: eventId, action_source: "website",
      event_source_url: nav.url, user_data,
      // content_category = página de pago (slug) y content_name = producto principal: permiten crear
      // conversiones personalizadas por producto en el Administrador de eventos de Meta.
      custom_data: {
        currency: "COP", value: valor, content_type: "product",
        content_ids: items.map((i) => i.id), content_name: items[0]?.nombre || undefined,
        content_category: pagina || undefined, num_items: items.length,
        contents: items.map((i) => ({ id: i.id, quantity: i.cantidad || 1, item_price: i.precio })),
      },
    }],
  };
  if (process.env.META_TEST_EVENT_CODE) body.test_event_code = process.env.META_TEST_EVENT_CODE;
  try {
    const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 4000);
    const r = await fetch(`https://graph.facebook.com/v21.0/${PIXEL}/events?access_token=${encodeURIComponent(TOKEN)}`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctl.signal,
    });
    clearTimeout(t);
    if (!r.ok) console.error("[meta]", nombre, r.status, (await r.text()).slice(0, 300));
  } catch (e) { console.error("[meta]", nombre, e.message); }
}

export const ipDe = (req) => String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || null;
export function leerCuerpo(req) {
  if (req.body && typeof req.body === "object") return req.body;
  try { return JSON.parse(req.body || "{}"); } catch { return null; }
}
