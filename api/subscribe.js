// Vercel Serverless Function — /api/subscribe
// Recibe { email, firstName, formName } y lo envía a ActiveCampaign.
// La API key vive en variables de entorno (AC_KEY) y NUNCA llega al navegador.

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, message: "Method not allowed" });
  }

  // Parse body (Vercel auto-parses JSON cuando Content-Type lo indica)
  const body = typeof req.body === "string" ? JSON.parse(req.body) : (req.body || {});
  const { email, firstName, formName } = body;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ ok: false, message: "Email inválido" });
  }

  const AC_URL = process.env.AC_URL;        // ej: https://retotributario71164.api-us1.com
  const AC_KEY = process.env.AC_KEY;        // tu API key (nueva, no la anulada)
  const AC_LIST_ID = process.env.AC_LIST_ID; // opcional, ej: "1"

  if (!AC_URL || !AC_KEY) {
    return res.status(500).json({ ok: false, message: "Servidor no configurado" });
  }

  const params = new URLSearchParams();
  params.append("api_action", "contact_sync");
  params.append("api_key", AC_KEY);
  params.append("api_output", "json");
  params.append("email", email);
  if (firstName) params.append("first_name", firstName);
  params.append("tags", `renta-persona-natural-2025,${formName || "form"}`);
  if (AC_LIST_ID) {
    params.append(`p[${AC_LIST_ID}]`, AC_LIST_ID);
    params.append(`status[${AC_LIST_ID}]`, "1");
  }

  try {
    const r = await fetch(`${AC_URL}/admin/api.php`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: params.toString(),
    });
    const data = await r.json();

    if (data.result_code === 1 || data.result_code === "1") {
      return res.status(200).json({ ok: true });
    }
    return res.status(400).json({
      ok: false,
      message: data.result_message || "ActiveCampaign rechazó el registro",
    });
  } catch (err) {
    return res.status(500).json({ ok: false, message: "Error de conexión con ActiveCampaign" });
  }
}
