// Vercel Function — /p/<slug> (rewrite en vercel.json)
// Entrega pagorst/index.html con el título, la descripción y la imagen del producto ya puestos,
// porque WhatsApp, Facebook, etc. leen el HTML sin ejecutar JavaScript.
// El resto de la página se sigue cargando en el navegador desde /api/pagina.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { paginaPublica } from "./_supabase.js";

const SITIO = "https://www.retotributario.co";
const ESPERA_MS = 2000; // si la plataforma tarda más, la página sale con un título genérico

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const esperar = (promesa, ms) => {
  let t;
  const limite = new Promise((_, no) => { t = setTimeout(() => no(new Error("tiempo agotado")), ms); });
  return Promise.race([promesa, limite]).finally(() => clearTimeout(t));
};

function etiquetas({ titulo, descripcion, imagen, url }) {
  const og = [["og:type", "website"], ["og:site_name", "Reto Tributario"], ["og:locale", "es_CO"], ["og:title", titulo], ["og:description", descripcion]];
  if (url) og.push(["og:url", url]);
  if (/^https:\/\//.test(imagen || "")) og.push(["og:image", imagen]);
  return [
    `<title>${esc(titulo)}</title>`,
    `<meta name="description" content="${esc(descripcion)}">`,
    ...og.map(([p, v]) => `<meta property="${p}" content="${esc(v)}">`),
  ].join("\n");
}

export default async function handler(req, res) {
  const slug = String(req.query.slug || "").toLowerCase();
  let html;
  try {
    html = await readFile(join(process.cwd(), "pagorst", "index.html"), "utf8");
  } catch (e) {
    // Sin plantilla no se pierde la venta: la versión estática acepta ?pagina=<slug>.
    console.error("[pagar] plantilla", e.message);
    const q = new URLSearchParams(String(req.url).split("?")[1] || "");
    q.delete("slug");
    q.set("pagina", slug);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Location", `/pagorst?${q}`);
    return res.status(302).end();
  }

  let estado = 200;
  let cache = "public, max-age=0, s-maxage=60, stale-while-revalidate=600";
  let datos = { titulo: "Reto Tributario · Pago seguro", descripcion: "Completa tu compra de forma segura en Reto Tributario." };
  try {
    const p = /^[a-z0-9-]{1,60}$/.test(slug) ? await esperar(paginaPublica(slug), ESPERA_MS) : null;
    if (p) {
      const nombre = p.producto.nombre;
      datos = {
        titulo: nombre,
        descripcion: `Compra ${nombre} de forma segura en Reto Tributario.`,
        imagen: p.imagenes?.banner || p.producto.imagen,
        url: `${SITIO}/p/${slug}`,
      };
    } else {
      estado = 404;
      cache = "public, max-age=0, s-maxage=30";
      datos = { titulo: "Página no disponible · Reto Tributario", descripcion: "Revisa el enlace o escríbenos por WhatsApp." };
    }
  } catch (e) {
    console.error("[pagar]", e.message);
    cache = "no-store";
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", cache);
  return res.status(estado).send(html.replace(/<title>[^<]*<\/title>/, () => etiquetas(datos)));
}
