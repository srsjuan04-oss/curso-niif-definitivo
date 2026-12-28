// Correos transaccionales con Resend (dominio retotributario.co).
import { darAcceso, ventaMeta } from "./_supabase.js";
import { ENTREGA, compraComunidad, sinComunidad } from "./_comunidad.js";

export const AREA = "https://plataforma.retotributario.co/miembros/";
const FROM = "Reto Tributario <cursos@retotributario.co>";
const WHATSAPP = "https://wa.me/573181779802";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// clave: identifica el mensaje para que Resend no lo envíe dos veces (24 h).
export async function enviarCorreo({ to, subject, html, text, clave }) {
  const KEY = process.env.RESEND_API_KEY;
  if (!KEY) throw new Error("RESEND_API_KEY no configurada");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json", ...(clave ? { "Idempotency-Key": clave } : {}) },
    body: JSON.stringify({ from: FROM, to: [to], subject, html, text }),
    signal: AbortSignal.timeout(15_000),
  });
  const j = await r.json().catch(() => ({}));
  if (clave && j.name === "invalid_idempotent_request") return null; // ese mensaje ya había salido
  if (!r.ok) {
    const e = new Error(`Resend: ${j.message || r.status}`);
    // Límite alcanzado: por cuota del plan se espera una hora; por velocidad, lo que indique Resend.
    if (r.status === 429) e.esperar = /quota/.test(j.name || "") ? 3600 : Math.min(60, Math.ceil(Number(r.headers.get("retry-after")) || 1));
    throw e;
  }
  return j.id;
}

// Plantilla base: encabezado negro con la marca, tarjeta blanca y botón amarillo.
export function plantilla({ titulo, cuerpo, boton, enlace }) {
  return `<!DOCTYPE html><html lang="es"><body style="margin:0;background:#F5F5F2;font-family:Arial,Helvetica,sans-serif;color:#0A0A0A">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F5F5F2;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">
<tr><td style="background:#0A0A0A;border-radius:12px 12px 0 0;padding:18px 24px;font-size:20px;font-weight:900;letter-spacing:1px;color:#fff;text-transform:uppercase">Reto <span style="color:#FFD100">Tributario</span></td></tr>
<tr><td style="background:#fff;border-radius:0 0 12px 12px;padding:28px 24px;font-size:15px;line-height:1.6">
<h1 style="margin:0 0 14px;font-size:22px">${titulo}</h1>${cuerpo}
${boton ? `<p style="margin:26px 0 8px"><a href="${enlace}" style="display:inline-block;background:#FFD100;color:#0A0A0A;text-decoration:none;font-weight:bold;padding:13px 22px;border-radius:8px">${boton}</a></p>` : ""}
<p style="margin:26px 0 0;font-size:13px;color:#6B6B6B">¿Dudas? Escríbenos por <a href="${WHATSAPP}" style="color:#0A0A0A">WhatsApp</a>.</p>
</td></tr>
<tr><td style="padding:14px;text-align:center;font-size:12px;color:#9A9A94">RETO TRIBUTARIO SAS · Colombia</td></tr>
</table></td></tr></table></body></html>`;
}

const caja = (filas) => `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#0A0A0A;border-radius:10px;margin:16px 0"><tr><td style="padding:16px 18px;color:#fff;font-size:14px;line-height:1.9">${filas}</td></tr></table>`;

export function correoBienvenida({ nombre, email, password, productos }) {
  const n = esc((nombre || "").split(" ")[0]);
  return {
    subject: "Tus datos de acceso a Reto Tributario",
    html: plantilla({
      titulo: `¡Bienvenido${n ? ", " + n : ""}!`,
      cuerpo: `<p>Tu pago fue aprobado. Ya tienes acceso a: <b>${esc(productos)}</b>.</p>
<p>Estos son tus datos para entrar al área de miembros:</p>
${caja(`<span style="color:#aaa">Usuario:</span> <b>${esc(email)}</b><br><span style="color:#aaa">Contraseña temporal:</span> <b style="font-family:Courier,monospace;color:#FFD100;font-size:16px">${esc(password)}</b>`)}
<p style="font-size:14px">Al entrar por primera vez te pediremos crear tu propia contraseña.</p>`,
      boton: "Entrar a mis cursos", enlace: AREA,
    }),
    text: `Tu pago fue aprobado. Acceso: ${productos}\nUsuario: ${email}\nContraseña temporal: ${password}\nEntra en ${AREA} (te pediremos cambiarla).`,
  };
}

export function correoCompraAgregada({ nombre, email, productos }) {
  const n = esc((nombre || "").split(" ")[0]);
  return {
    subject: "Tu nueva compra ya está en tu cuenta",
    html: plantilla({
      titulo: `¡Gracias por tu compra${n ? ", " + n : ""}!`,
      cuerpo: `<p>Tu pago fue aprobado y agregamos <b>${esc(productos)}</b> a tu cuenta <b>${esc(email)}</b>.</p>
<p>Ingresa con la contraseña que ya tienes. Si la olvidaste, usa la opción <b>"¿Olvidaste tu contraseña?"</b> en la página de ingreso.</p>`,
      boton: "Ir a mis cursos", enlace: AREA,
    }),
    text: `Tu pago fue aprobado y agregamos ${productos} a tu cuenta ${email}. Entra en ${AREA}`,
  };
}

export function correoNuevaClave({ nombre, email, password }) {
  const n = esc((nombre || "").split(" ")[0]);
  return {
    subject: "Tu nueva contraseña temporal",
    html: plantilla({
      titulo: `Hola${n ? ", " + n : ""}`,
      cuerpo: `<p>Te asignamos una nueva contraseña temporal para el área de miembros:</p>
${caja(`<span style="color:#aaa">Usuario:</span> <b>${esc(email)}</b><br><span style="color:#aaa">Contraseña temporal:</span> <b style="font-family:Courier,monospace;color:#FFD100;font-size:16px">${esc(password)}</b>`)}
<p style="font-size:14px">Al entrar te pediremos crear tu propia contraseña. Si no pediste este cambio, escríbenos.</p>`,
      boton: "Entrar a mis cursos", enlace: AREA,
    }),
    text: `Nueva contraseña temporal. Usuario: ${email} · Contraseña: ${password} · ${AREA}`,
  };
}

export function correoRecuperar({ nombre, enlace }) {
  const n = esc((nombre || "").split(" ")[0]);
  return {
    subject: "Restablece tu contraseña",
    html: plantilla({
      titulo: `Hola${n ? ", " + n : ""}`,
      cuerpo: `<p>Recibimos una solicitud para restablecer tu contraseña del área de miembros.</p>
<p style="font-size:14px">El enlace sirve una sola vez y vence en 1 hora. Si no fuiste tú, ignora este correo: tu contraseña no cambia.</p>`,
      boton: "Crear nueva contraseña", enlace,
    }),
    text: `Restablece tu contraseña (vence en 1 hora): ${enlace}`,
  };
}

// Compra de la Comunidad: el acceso llega por Hotmart, así que no lleva datos del área de miembros.
export function correoComunidad({ nombre }) {
  const n = esc((nombre || "").split(" ")[0]);
  return {
    subject: "¡Ya haces parte de la Comunidad del Reto Tributario!",
    html: plantilla({
      titulo: "¡Tu pago fue aprobado!",
      cuerpo: `<p>${n ? `Hola, ${n}. ` : ""}Ya haces parte de la <b>Comunidad del Reto Tributario</b>.</p>
<p style="background:#FFF8D6;border-radius:10px;padding:14px 16px"><b>${ENTREGA}</b></p>`,
    }),
    text: `¡Tu pago fue aprobado! Ya haces parte de la Comunidad del Reto Tributario. ${ENTREGA}`,
  };
}

// Si compró la Comunidad junto con otros productos, el correo normal lleva además este aviso.
function conAvisoComunidad(c) {
  const aviso = `Tu acceso a la Comunidad del Reto Tributario es aparte. ${ENTREGA}`;
  return { ...c, html: c.html.replace("</h1>", `</h1><p style="background:#FFF8D6;border-radius:10px;padding:14px 16px"><b>${aviso}</b></p>`), text: `${c.text}\n\n${aviso}` };
}

// Confirmación de evento presencial con las entradas (código por asistente).
export function correoEvento({ nombre, evento = {}, producto, asistentes = [], referencia }) {
  const n = esc((nombre || "").split(" ")[0]);
  const det = [
    evento.fecha && `<b>Fecha:</b> ${esc(evento.fecha)}`, evento.hora && `<b>Hora:</b> ${esc(evento.hora)}`,
    evento.lugar && `<b>Lugar:</b> ${esc(evento.lugar)}`, evento.direccion && `<b>Dirección:</b> ${esc(evento.direccion)}`,
    evento.ciudad && `<b>Ciudad:</b> ${esc(evento.ciudad)}`,
  ].filter(Boolean).join("<br>");
  const entradas = asistentes.map((a, i) => `<tr><td style="padding:10px 12px;border-bottom:1px solid #333;color:#fff;font-size:14px">${i + 1}. ${esc(a.nombre)}<br><span style="color:#aaa;font-size:12px">Doc. ${esc(a.documento)}</span></td>
    <td style="padding:10px 12px;border-bottom:1px solid #333;text-align:right;font-family:Courier,monospace;font-size:17px;color:#FFD100;font-weight:bold">${esc(a.codigo)}</td></tr>`).join("");
  const mapa = evento.direccion ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([evento.direccion, evento.ciudad].filter(Boolean).join(", "))}` : null;
  return {
    subject: `Tus entradas: ${producto}`,
    html: plantilla({
      titulo: `¡Te esperamos${n ? ", " + n : ""}!`,
      cuerpo: `<p>Tu pago fue aprobado. Estas son tus entradas para <b>${esc(producto)}</b>.</p>
${det ? `<p style="background:#F5F5F2;border-radius:10px;padding:14px 16px;line-height:1.8">${det}</p>` : ""}
<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#0A0A0A;border-radius:10px;margin:16px 0">${entradas}</table>
<p style="font-size:14px">Presenta el código de cada asistente y su documento en la entrada. Referencia de compra: <b>${esc(referencia)}</b>.</p>
${evento.info ? `<p style="font-size:14px;white-space:pre-line">${esc(evento.info)}</p>` : ""}`,
      boton: mapa ? "Ver ubicación" : null, enlace: mapa,
    }),
    text: `Tus entradas para ${producto}\n${[evento.fecha, evento.hora, evento.lugar, evento.direccion, evento.ciudad].filter(Boolean).join(" · ")}\n` +
      asistentes.map((a) => `${a.nombre} (${a.documento}): ${a.codigo}`).join("\n") + `\nReferencia: ${referencia}`,
  };
}

// Correo de una compra aprobada. Lanza un error si algo no se envió: la cola lo reintenta.
// Cada mensaje lleva una clave de idempotencia, así un reintento no lo duplica.
export async function enviarCompra(referencia) {
  const a = await darAcceso(referencia);
  if (!a?.ok) return; // ya no está aprobada (por ejemplo, se reembolsó)
  const comunidad = a.evento ? null : compraComunidad(a.items);
  const productos = (comunidad === "mixta" ? sinComunidad(a.items) : a.items || []).map((i) => i.nombre).join(" + ");
  const enviar = (to, c) => enviarCorreo({ to, ...c, clave: `compra/${referencia}/${to}`.slice(0, 256) });
  if (!a.evento) {
    if (comunidad === "sola") return enviar(a.email, correoComunidad({ nombre: a.nombre }));
    const c = a.password
      ? correoBienvenida({ nombre: a.nombre, email: a.email, password: a.password, productos })
      : correoCompraAgregada({ nombre: a.nombre, email: a.email, productos });
    return enviar(a.email, comunidad ? conAvisoComunidad(c) : c);
  }
  // Evento presencial: entradas al comprador y a cada asistente con otro email (solo sus entradas).
  const v = await ventaMeta(referencia);
  const lista = v?.asistentes || [];
  await enviar(a.email, correoEvento({ nombre: a.nombre, evento: v?.evento || {}, producto: productos, asistentes: lista, referencia }));
  for (const e of new Set(lista.map((x) => x.email).filter((x) => x && x !== a.email))) {
    const suyas = lista.filter((x) => x.email === e);
    await enviar(e, correoEvento({ nombre: suyas[0].nombre, evento: v?.evento || {}, producto: productos, asistentes: suyas, referencia }));
  }
}
