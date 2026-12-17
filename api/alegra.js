// Vercel Function — /api/alegra (solo administradores)
// POST { accion, ... }  Authorization: Bearer <sesión del admin en Supabase>
//   conectar  { email, token, pais } → valida las credenciales con GET /company y las guarda (el token no vuelve al navegador)
//   probar                         → vuelve a consultar la empresa con las credenciales guardadas
//   catalogo                       → ítems, numeraciones e impuestos de Alegra
//   facturar  { referencia }       → crea (o reintenta) el borrador de factura de una venta aprobada
import { rpc } from "./_supabase.js";
import { leerCuerpo } from "./_meta.js";
import { alegra, configAlegra, facturarAlegra } from "./_alegra.js";

const PAISES = ["colombia", "mexico", "peru", "argentina", "chile", "costa rica", "republica dominicana", "panama", "espana"];
const norm = (s) => String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ ok: false });
  const sesion = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const b = leerCuerpo(req);
  if (!sesion || !b) return res.status(400).json({ ok: false, error: "Solicitud inválida." });

  // La base verifica que la sesión sea de un administrador.
  let estado;
  try { estado = await rpc("admin_alegra_estado", {}, sesion); }
  catch { return res.status(403).json({ ok: false, error: "No autorizado." }); }

  try {
    if (b.accion === "conectar") {
      const email = String(b.email || "").trim().toLowerCase();
      const token = String(b.token || "").trim();
      const pais = norm(b.pais) || "colombia";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || token.length < 8) return res.status(422).json({ ok: false, error: "Escribe el correo de tu usuario de Alegra y el token de la API." });
      if (!PAISES.includes(pais)) return res.status(422).json({ ok: false, error: "País no válido." });
      const emp = await alegra({ email, token }, "/company");
      const version = norm(emp?.applicationVersion);
      if (version && version !== pais) {
        return res.status(422).json({ ok: false, error: `Esa cuenta de Alegra es de ${emp.applicationVersion}, no de ${b.pais}. Elige el país correcto.` });
      }
      const empresa = { nombre: emp?.name || null, nit: emp?.identificationObject?.number || emp?.identification || null, version: emp?.applicationVersion || null };
      // Quién conectó (la sesión ya fue validada como admin por la base).
      let quien = null;
      try { quien = JSON.parse(Buffer.from(sesion.split(".")[1], "base64url").toString()).email || null; } catch {}
      await rpc("srv_alegra_guardar", { p_secret: process.env.SUPABASE_API_SECRET, p_email: email, p_token: token, p_pais: pais, p_empresa: empresa, p_por: quien });
      return res.status(200).json({ ok: true, empresa });
    }

    const cred = await configAlegra();
    if (!cred?.token) return res.status(409).json({ ok: false, error: "Primero conecta tu cuenta de Alegra." });

    if (b.accion === "probar") {
      const emp = await alegra(cred, "/company");
      return res.status(200).json({ ok: true, empresa: { nombre: emp?.name, version: emp?.applicationVersion } });
    }

    if (b.accion === "catalogo") {
      const items = [];
      for (let start = 0; start < 600; start += 30) {
        const p = await alegra(cred, `/items?start=${start}&limit=30&status=active`);
        if (!Array.isArray(p) || !p.length) break;
        items.push(...p.map((i) => ({
          id: String(i.id), nombre: i.name, referencia: i.reference?.reference || i.reference || null,
          precio: Array.isArray(i.price) ? i.price[0]?.price : i.price,
          impuesto: (i.tax || []).map((t) => `${t.name || "Imp."} ${t.percentage ?? ""}%`).join(", ") || "Sin impuesto",
        })));
        if (p.length < 30) break;
      }
      let numeraciones = [];
      try {
        const n = await alegra(cred, "/number-templates");
        numeraciones = (Array.isArray(n) ? n : []).filter((x) => !x.documentType || x.documentType === "invoice")
          .filter((x) => x.status !== "inactive")
          .map((x) => ({ id: String(x.id), nombre: x.name || x.prefix || `Numeración ${x.id}`, prefijo: x.prefix || "", electronica: !!x.isElectronic }));
      } catch (e) { console.error("[alegra] numeraciones", e.message); }
      let impuestos = [];
      try {
        const t = await alegra(cred, "/taxes?limit=30");
        impuestos = (Array.isArray(t) ? t : []).filter((x) => x.status !== "inactive")
          .map((x) => ({ id: String(x.id), nombre: `${x.name || x.type || "Impuesto"} ${x.percentage ?? ""}%`.trim() }));
      } catch (e) { console.error("[alegra] impuestos", e.message); }
      return res.status(200).json({ ok: true, items, numeraciones, impuestos });
    }

    if (b.accion === "facturar") {
      const ref = String(b.referencia || "").slice(0, 120);
      if (!ref) return res.status(422).json({ ok: false, error: "Falta la referencia de la venta." });
      const r = await facturarAlegra(ref, { manual: true });
      return res.status(r.ok ? 200 : 422).json(r.ok ? r : { ok: false, error: r.error || r.omitida });
    }

    return res.status(400).json({ ok: false, error: "Acción no válida." });
  } catch (e) {
    console.error("[alegra]", b.accion, e.message);
    return res.status(e.status === 401 ? 422 : 502).json({ ok: false, error: e.message });
  }
}
