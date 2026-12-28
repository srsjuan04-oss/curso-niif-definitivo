// Envío de webhooks salientes. Cada aviso va firmado para que el receptor compruebe que viene de la plataforma:
//   X-RT-Signature: t=<segundos>,v1=<HMAC-SHA256 hex de "<t>.<cuerpo>" con el secreto del webhook>
import crypto from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { rpc } from "./_supabase.js";

const SECRET = process.env.SUPABASE_API_SECRET;

const privadas = new net.BlockList();
for (const [ip, n] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3]]) privadas.addSubnet(ip, n, "ipv4");
for (const [ip, n] of [["::", 127], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]]) privadas.addSubnet(ip, n, "ipv6");

// Solo direcciones públicas por https: evita que un webhook apunte a servicios internos.
async function verificarUrl(url) {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new Error("La URL debe empezar por https://");
  let ips;
  try { ips = await dns.lookup(u.hostname.replace(/^\[|\]$/g, ""), { all: true }); }
  catch { throw new Error(`No se encontró el dominio ${u.hostname}.`); }
  if (ips.some((x) => privadas.check(x.address, x.family === 6 ? "ipv6" : "ipv4"))) throw new Error("La URL apunta a una red privada.");
}

async function leerInicio(r, max = 500) {
  if (!r.body) return "";
  const dec = new TextDecoder();
  let s = "";
  for await (const parte of r.body) { s += dec.decode(parte, { stream: true }); if (s.length >= max) break; }
  return s.slice(0, max).replaceAll("\u0000", "");
}

// Envía un aviso ya reservado y guarda el resultado.
export async function enviarWebhook(e) {
  const cuerpo = JSON.stringify(e.payload);
  const t = Math.floor(Date.now() / 1000);
  let ok = false, http = null, respuesta = "";
  try {
    await verificarUrl(e.url);
    const r = await fetch(e.url, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "RetoTributario-Webhooks/2.0.0",
        "X-RT-Event": e.evento,
        "X-RT-Delivery": e.id,
        "X-RT-Signature": `t=${t},v1=${crypto.createHmac("sha256", e.secreto).update(`${t}.${cuerpo}`).digest("hex")}`,
      },
      body: cuerpo,
      signal: AbortSignal.timeout(10_000),
    });
    http = r.status;
    ok = r.status >= 200 && r.status < 300;
    respuesta = await leerInicio(r).catch(() => "");
    if (http >= 300 && http < 400) respuesta = "La URL redirige a otra dirección. Usa la dirección final.";
  } catch (err) {
    respuesta = err.name === "TimeoutError" ? "No respondió en 10 segundos." : err.message === "fetch failed" ? "No se pudo conectar con la URL." : err.message;
  }
  const estado = await rpc("srv_webhook_cerrar", { p_secret: SECRET, p_id: e.id, p_ok: ok, p_http: http, p_respuesta: respuesta });
  if (!ok) console.error("[webhooks]", estado, e.evento, e.id, http);
  return { ok, http, respuesta, estado };
}

export async function vaciarWebhooks(ms = 40_000) {
  const limite = Date.now() + ms;
  let enviados = 0, fallidos = 0;
  while (Date.now() < limite) {
    const lote = await rpc("srv_webhooks_tomar", { p_secret: SECRET, p_limite: 20 });
    if (!lote?.length) break;
    // Si no se pudo guardar un resultado, la reserva vence y el aviso se retoma.
    const rs = await Promise.allSettled(lote.map(enviarWebhook));
    for (const r of rs) r.value?.ok ? enviados++ : fallidos++;
  }
  return { enviados, fallidos };
}
