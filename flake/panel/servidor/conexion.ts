// Conexión con el servidor de una empresa (docs/elegir-modelo-spec.md, 4.6 "Conexión"): https siempre hacia una
// dirección pública; http solo hacia este equipo o una red privada, con aviso; el certificado se verifica siempre (se
// puede sumar el certificado propio de la empresa, nunca ignorarlo). Cliente HTTP propio (node:http y node:https)
// porque fetch no acepta un certificado extra por pedido.
import { request as pedirHttp } from "node:http";
import { request as pedirHttps } from "node:https";
import { lookup as buscarDns } from "node:dns";
import { isIP } from "node:net";
import * as tls from "node:tls";
import type { IncomingMessage } from "node:http";
import type { LookupFunction } from "node:net";

export type Red = "equipo" | "privada" | "publica";

/** A qué red pertenece una dirección IP. */
export function redDe(ip: string): Red {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 127) return "equipo";
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)) return "privada";
    if (a === 100 && b >= 64 && b <= 127) return "privada";   // espacio compartido (CGNAT, redes privadas virtuales)
    return "publica";
  }
  if (v === 6) {
    const x = ip.toLowerCase();
    if (x === "::1") return "equipo";
    const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x);
    if (m) return redDe(m[1]);
    if (/^f[cd][0-9a-f]{2}:/.test(x) || /^fe[89ab][0-9a-f]:/.test(x)) return "privada";
    return "publica";
  }
  return "publica";
}

export type Revision = { ok: true; url: URL; cifrada: boolean; aviso?: string; red?: Red } | { ok: false; error: string };

export const AVISO_SIN_CIFRAR = "Sin cifrar: cualquiera en esa red puede leerlo.";

/** Revisa una dirección escrita por la persona. Con un nombre (no una IP) y http, la red se confirma resolviéndolo
 *  (revisarConDns) y otra vez en cada conexión. */
export function revisarDireccion(texto: string): Revision {
  let url: URL;
  try { url = new URL(texto.trim()); } catch { return { ok: false, error: "La dirección no es válida. Escríbela completa, por ejemplo https://ia.empresa.com" }; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, error: "La dirección tiene que empezar con https:// (o http:// dentro de la red local)." };
  if (url.username || url.password) return { ok: false, error: "La dirección no puede llevar usuario ni clave: la clave va en su campo." };
  if (url.search || url.hash) return { ok: false, error: "La dirección no puede llevar parámetros (?…) ni #." };
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const nombreLocal = host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".lan") || host.endsWith(".internal") || host.endsWith(".home.arpa");
  const red: Red | undefined = isIP(host) ? redDe(host) : host === "localhost" ? "equipo" : undefined;
  if (url.protocol === "https:") return { ok: true, url, cifrada: true, red };
  if (red === "publica") return { ok: false, error: "Hacia una dirección pública solo con https: con http cualquiera en el camino puede leer lo que pidas y la clave." };
  if (!red && !nombreLocal) {
    // Un nombre cualquiera con http: se acepta solo si resuelve a la red local (revisarConDns).
    return { ok: true, url, cifrada: false, aviso: AVISO_SIN_CIFRAR };
  }
  return { ok: true, url, cifrada: false, aviso: red === "equipo" ? undefined : AVISO_SIN_CIFRAR, red };
}

type Resolver = (host: string) => Promise<string[]>;
const resolverDns: Resolver = (host) => new Promise((ok, mal) => buscarDns(host, { all: true }, (e, dirs) => (e ? mal(e) : ok(dirs.map((d) => d.address)))));

/** Igual que revisarDireccion, y con http resuelve el nombre: todas sus direcciones tienen que ser de este equipo o de
 *  una red privada. */
export async function revisarConDns(texto: string, resolver: Resolver = resolverDns): Promise<Revision> {
  const r = revisarDireccion(texto);
  if (!r.ok || r.cifrada || r.red) return r;
  let dirs: string[];
  try { dirs = await resolver(r.url.hostname); } catch { return { ok: false, error: `No encuentro ${r.url.hostname} en la red.` }; }
  const redes = dirs.map(redDe);
  if (!dirs.length || redes.includes("publica")) return { ok: false, error: "Esa dirección es pública: hacia afuera de la red local solo con https." };
  return { ...r, red: redes.every((x) => x === "equipo") ? "equipo" : "privada", aviso: redes.every((x) => x === "equipo") ? undefined : AVISO_SIN_CIFRAR };
}

/** En cada conexión http, la dirección resuelta se vuelve a mirar (que un nombre no pase a apuntar afuera). */
const lookupPrivado: LookupFunction = (host, opciones, cb) => {
  buscarDns(host, { ...(opciones as object), all: true }, (e, dirs) => {
    if (e) { (cb as (e: Error | null, a?: unknown, f?: number) => void)(e); return; }
    const lista = dirs as Array<{ address: string; family: number }>;
    if (!lista.length || lista.some((d) => redDe(d.address) === "publica")) {
      (cb as (e: Error | null) => void)(Object.assign(new Error("http solo hacia la red local"), { code: "NEXOS_HTTP_PUBLICO" }));
      return;
    }
    if ((opciones as { all?: boolean }).all) (cb as (e: null, a: unknown) => void)(null, lista);
    else (cb as (e: null, a: string, f: number) => void)(null, lista[0].address, lista[0].family);
  });
};

export type Pedido = { metodo?: string; cabeceras?: Record<string, string>; cuerpo?: string; ca?: string; señal?: AbortSignal; tiempoMs?: number };
export type Respuesta = { estado: number; cuerpo: IncomingMessage };

/** Un pedido HTTP con el certificado de la empresa si hace falta. Nunca rejectUnauthorized: false. */
export function pedir(url: URL, p: Pedido = {}): Promise<Respuesta> {
  return new Promise((ok, mal) => {
    const https = url.protocol === "https:";
    if (!https) {
      const r = revisarDireccion(url.toString());
      if (!r.ok) { mal(Object.assign(new Error(r.error), { code: "NEXOS_HTTP_PUBLICO" })); return; }
    }
    const opciones = {
      method: p.metodo ?? "GET",
      // Con el largo del cuerpo: sin él, Node lo manda en trozos (chunked), y hay servidores e intermediarios de empresa
      // que lo leen vacío (visto en el equipo de prueba: "400: EOF").
      headers: { ...(p.cuerpo ? { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(p.cuerpo)) } : {}), ...(p.cabeceras ?? {}) },
      signal: p.señal,
      timeout: p.tiempoMs ?? 60_000,
      ...(https ? { rejectUnauthorized: true } : { lookup: lookupPrivado }),
    };
    // Con un certificado propio, se suma a los de siempre (no los reemplaza).
    if (https && p.ca) (opciones as { ca?: string[] }).ca = [...casDelSistema(), p.ca];
    const req = (https ? pedirHttps : pedirHttp)(url, opciones, (res) => ok({ estado: res.statusCode ?? 0, cuerpo: res }));
    req.on("timeout", () => req.destroy(Object.assign(new Error("el servidor no contestó a tiempo"), { code: "ETIMEDOUT" })));
    req.on("error", mal);
    if (p.cuerpo) req.write(p.cuerpo);
    req.end();
  });
}

function casDelSistema(): string[] {
  const t = tls as unknown as { getCACertificates?: (tipo: string) => string[]; rootCertificates: readonly string[] };
  return t.getCACertificates?.("default") ?? [...t.rootCertificates];
}

export async function leerTodo(res: IncomingMessage, max = 4_000_000): Promise<string> {
  let t = "";
  for await (const parte of res) { t += parte.toString(); if (t.length > max) break; }
  return t;
}

/** Qué falló, en una línea para la persona (botón "Probar"). */
export type Falla = "direccion" | "certificado" | "clave" | "modelo" | "conexion" | "otro";
export function explicarError(e: unknown): { falla: Falla; texto: string } {
  const err = e as { code?: string; message?: string };
  const c = String(err?.code ?? "");
  if (c === "NEXOS_HTTP_PUBLICO") return { falla: "direccion", texto: "Hacia una dirección pública solo con https." };
  if (/CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ERR_TLS|DEPTH_ZERO|HOSTNAME|ALTNAME/i.test(c + " " + (err?.message ?? ""))) {
    return { falla: "certificado", texto: "El certificado del servidor no es de confianza. Si la empresa usa uno propio, agrégalo en «Certificado de la empresa»." };
  }
  if (c === "ENOTFOUND" || c === "EAI_AGAIN") return { falla: "direccion", texto: "No encuentro esa dirección. Revisa el nombre del servidor." };
  if (c === "ECONNREFUSED") return { falla: "direccion", texto: "El servidor no acepta conexiones en esa dirección y puerto." };
  if (c === "ETIMEDOUT" || c === "ECONNRESET" || c === "EHOSTUNREACH" || c === "ENETUNREACH") return { falla: "conexion", texto: "No hay conexión con el servidor (no contesta o no se llega)." };
  return { falla: "otro", texto: `No se pudo conectar: ${String(err?.message ?? e).slice(0, 160)}` };
}
