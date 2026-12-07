// Vercel Function — /api/pagina?slug=master-rst
// Devuelve la configuración pública de una página de pago (producto, bump, imágenes).
// Se cachea en la CDN de Vercel: con miles de visitantes simultáneos, casi todos reciben la copia en caché.
import { paginaPublica } from "./_supabase.js";

export default async function handler(req, res) {
  const slug = String(req.query.slug || "").toLowerCase();
  if (!/^[a-z0-9-]{1,60}$/.test(slug)) return res.status(400).json({ error: "slug inválido" });
  try {
    const p = await paginaPublica(slug);
    if (!p) {
      res.setHeader("Cache-Control", "public, s-maxage=30");
      return res.status(404).json({ error: "Página no encontrada" });
    }
    res.setHeader("Cache-Control", "public, max-age=0, s-maxage=60, stale-while-revalidate=600");
    return res.status(200).json(p);
  } catch (e) {
    console.error("[pagina]", e.message);
    return res.status(502).json({ error: "No disponible" });
  }
}
