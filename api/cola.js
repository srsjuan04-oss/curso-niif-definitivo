// Vercel Function privada — la ejecuta Vercel Schedules cada minuto (ver "schedules" en vercel.json).
// No tiene dirección pública. Envía los correos y crea los borradores de Alegra que quedaron en cola.
import { vaciarCola } from "./_cola.js";

export async function POST() {
  const r = await vaciarCola();
  if (r.correos || r.facturas) console.log("[cola]", JSON.stringify(r));
  return Response.json(r);
}
