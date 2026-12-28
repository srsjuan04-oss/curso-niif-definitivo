// Tareas posteriores a una compra aprobada (correo de acceso y borrador en Alegra), con cola en Supabase.
// La base reparte los turnos para no superar los límites de Resend y Alegra; api/cola.js procesa lo pendiente cada minuto.
import { darAcceso, encolarTareas, tomarTarea, cerrarTarea, ventaMeta } from "./_supabase.js";
import { enviarCompra } from "./_correo.js";
import { facturarAlegra } from "./_alegra.js";
import { eventoMeta } from "./_meta.js";

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

const HACER = {
  correo: (ref) => enviarCompra(ref),
  alegra: async (ref) => {
    const f = await facturarAlegra(ref);
    if (f.omitida) console.log("[alegra] omitida", ref, f.omitida);
    if (f.error) throw Object.assign(new Error(f.error), { esperar: f.esperar });
  },
};

async function ejecutar(tipo, tarea) {
  let ok = true, error = null, esperar = null;
  try { await HACER[tipo](tarea.referencia); }
  catch (e) { ok = false; error = String(e.message); esperar = e.esperar ?? null; }
  const estado = await cerrarTarea(tarea.id, { ok, error, esperar });
  if (!ok) console.error(`[cola] ${tipo} ${estado}`, tarea.referencia, error);
  return ok;
}

// Pago aprobado: crea la cuenta, deja las tareas en la cola y, si hay turno libre, las hace de una vez.
// Lanza un error solo si no se pudo dar acceso o encolar (para que Wompi reintente el evento).
export async function procesarCompra(referencia, tipos = ["correo", "alegra"]) {
  const a = await darAcceso(referencia);
  if (!a?.ok) return a;
  if (await encolarTareas(referencia)) {
    // Evento Purchase por servidor (event_id = referencia; el Pixel de la página de gracias usa el mismo).
    try {
      const v = await ventaMeta(referencia);
      if (v) await eventoMeta({ nombre: "Purchase", eventId: referencia, valor: v.total, ip: v.ip, nav: v.meta || {}, comprador: v, items: v.items || [], pagina: v.pagina_slug || "" });
    } catch (e) { console.error("[meta] purchase", e.message); }
  }
  for (const tipo of tipos) {
    try {
      const t = await tomarTarea(tipo, referencia);
      if (t?.tarea) await ejecutar(tipo, t.tarea);
    } catch (e) { console.error("[cola] queda pendiente", tipo, referencia, e.message); }
  }
  return a;
}

// Procesa lo pendiente de un tipo hasta vaciar la cola o llegar a la hora límite.
async function atender(tipo, limite) {
  let hechas = 0;
  while (Date.now() < limite) {
    let t;
    try { t = await tomarTarea(tipo); } catch (e) { console.error("[cola] tomar", tipo, e.message); await dormir(1000); continue; }
    if (!t || t.vacia) break;
    if (t.esperar_ms) {
      if (Date.now() + t.esperar_ms >= limite) break;
      await dormir(t.esperar_ms + Math.random() * 40);
      continue;
    }
    try { if (await ejecutar(tipo, t.tarea)) hechas++; }
    catch (e) { console.error("[cola] cerrar", tipo, t.tarea.referencia, e.message); } // vence la reserva y se retoma
  }
  return hechas;
}

export async function vaciarCola(ms = 50_000) {
  const limite = Date.now() + ms;
  const [c1, c2, c3, alegra] = await Promise.all([atender("correo", limite), atender("correo", limite), atender("correo", limite), atender("alegra", limite)]);
  return { correos: c1 + c2 + c3, facturas: alegra };
}
