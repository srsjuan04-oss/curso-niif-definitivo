// Correos transaccionales con Resend (dominio retotributario.co).
import { darAcceso, marcarCorreo, ventaMeta } from "./_supabase.js";
import { eventoMeta } from "./_meta.js";

export const AREA = "https://plataforma.retotributario.co/miembros/";
const FROM = "Reto Tributario <cursos@retotributario.co>";
const WHATSAPP = "https://wa.me/573181779802";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export async function enviarCorreo({ to, subject, html, text }) {
  const KEY = process.env.RESEND_API_KEY;
  if (!KEY) throw new Error("RESEND_API_KEY no configurada");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: FROM, to: [to], subject, html, text }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Resend: ${j.message || r.status}`);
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

// Tras un pago aprobado: crea la cuenta (si no existe) y envía UN solo correo por venta.
export async function notificarCompra(referencia) {
  const a = await darAcceso(referencia);
  if (!a?.ok) return a;
  if (!(await marcarCorreo(referencia, true))) return a; // ya se notificó
  // Evento Purchase por servidor (event_id = referencia; el Pixel de la página de gracias usa el mismo).
  try {
    const v = await ventaMeta(referencia);
    if (v) await eventoMeta({ nombre: "Purchase", eventId: referencia, valor: v.total, ip: v.ip, nav: v.meta || {}, comprador: v, items: v.items || [], pagina: v.pagina_slug || "" });
  } catch (e) { console.error("[meta] purchase", e.message); }
  const productos = (a.items || []).map((i) => i.nombre).join(" + ");
  if (a.evento) {
    // Evento presencial: entradas al comprador y a cada asistente con otro email (solo sus entradas).
    try {
      const v = await ventaMeta(referencia);
      const lista = v?.asistentes || [];
      await enviarCorreo({ to: a.email, ...correoEvento({ nombre: a.nombre, evento: v?.evento || {}, producto: productos, asistentes: lista, referencia }) });
      const otros = [...new Set(lista.map((x) => x.email).filter((e) => e && e !== a.email))];
      for (const e of otros) {
        const suyas = lista.filter((x) => x.email === e);
        await enviarCorreo({ to: e, ...correoEvento({ nombre: suyas[0].nombre, evento: v?.evento || {}, producto: productos, asistentes: suyas, referencia }) }).catch((err) => console.error("[correo] asistente", err.message));
      }
    } catch (e) {
      await marcarCorreo(referencia, false).catch(() => {});
      console.error("[correo] evento", referencia, e.message);
    }
    return a;
  }
  const c = a.password
    ? correoBienvenida({ nombre: a.nombre, email: a.email, password: a.password, productos })
    : correoCompraAgregada({ nombre: a.nombre, email: a.email, productos });
  try {
    await enviarCorreo({ to: a.email, ...c });
  } catch (e) {
    await marcarCorreo(referencia, false).catch(() => {});
    console.error("[correo] compra", referencia, e.message);
  }
  return a;
}
