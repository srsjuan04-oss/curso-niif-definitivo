// Vercel Function privada — la ejecuta Vercel Schedules cada minuto (ver "schedules" en vercel.json).
// No tiene dirección pública. Envía los webhooks pendientes y sus reintentos.
import { vaciarWebhooks } from "./_webhooks.js";

export async function POST() {
  const r = await vaciarWebhooks();
  if (r.enviados || r.fallidos) console.log("[webhooks]", JSON.stringify(r));
  return Response.json(r);
}
