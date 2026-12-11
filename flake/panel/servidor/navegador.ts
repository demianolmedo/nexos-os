// El navegador de NexOS por CDP, a través del puente (navegador-puente.ts): pestañas, abrir, enfocar, cerrar, leer,
// clic, escribir, atrás y recargar. Lo usan el panel (motor Local y órdenes directas) y el MCP "nexos" (Claude y
// Codex). docs/control-total-spec.md, secciones 3, 5 y 8.
import { createConnection } from "node:net";
import type { Socket } from "node:net";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { lector, filasWmctrl, entornoLimpio, esInicioDeSesion, abrirNormal, SOCKET_NAVEGADOR, CLASE_NAVEGADOR } from "./navegador-puente.ts";
import { correr, esperar, normalizar } from "./util.ts";

type Mensaje = Record<string, unknown> & { id?: number; result?: Record<string, unknown>; error?: { message?: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };

class Conexion {
  private s: Socket;
  private n = 0;
  private pendientes = new Map<number, { resolver: (m: Mensaje) => void; reloj: ReturnType<typeof setTimeout> }>();
  cerrada = false;
  sesiones = new Map<string, string>(); // targetId -> sessionId

  constructor(s: Socket) {
    this.s = s;
    s.on("data", lector((m) => this.recibir(m as Mensaje)));
    const fin = () => {
      this.cerrada = true;
      for (const [, p] of this.pendientes) { clearTimeout(p.reloj); p.resolver({ error: { message: "el navegador se cerró" } }); }
      this.pendientes.clear();
    };
    s.on("close", fin);
    s.on("error", fin);
  }

  private recibir(m: Mensaje): void {
    if (typeof m.id === "number") {
      const p = this.pendientes.get(m.id);
      if (p) { clearTimeout(p.reloj); this.pendientes.delete(m.id); p.resolver(m); }
      return;
    }
    if (m.method === "Target.detachedFromTarget") {
      const sid = String(m.params?.sessionId ?? "");
      for (const [t, s] of this.sesiones) if (s === sid) this.sesiones.delete(t);
    }
  }

  /** Un comando CDP. Devuelve el resultado o lanza con el mensaje de error de Chromium. */
  enviar(method: string, params: Record<string, unknown> = {}, sessionId?: string, ms = 10_000): Promise<Record<string, unknown>> {
    if (this.cerrada) return Promise.reject(new Error("el navegador se cerró"));
    return new Promise((resolver, rechazar) => {
      const id = ++this.n;
      const reloj = setTimeout(() => { this.pendientes.delete(id); rechazar(new Error(`${method}: sin respuesta en ${ms} ms`)); }, ms);
      this.pendientes.set(id, { reloj, resolver: (m) => (m.error ? rechazar(new Error(m.error.message ?? "error de CDP")) : resolver(m.result ?? {})) });
      this.s.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
  }

  cerrar(): void { this.s.end(); }
}

let conexion: Conexion | null = null;
const PESTAÑA_PONER = () => join(dirname(SOCKET_NAVEGADOR), "pestana-poner");

function abrirSocket(ms = 1500): Promise<Socket | null> {
  return new Promise((resolver) => {
    if (!existsSync(SOCKET_NAVEGADOR)) { resolver(null); return; }
    const s = createConnection(SOCKET_NAVEGADOR);
    const reloj = setTimeout(() => { s.destroy(); resolver(null); }, ms);
    s.once("connect", () => { clearTimeout(reloj); resolver(s); });
    s.once("error", () => { clearTimeout(reloj); resolver(null); });
  });
}

/** La conexión con el navegador de NexOS, si está abierto. */
export async function conectar(): Promise<Conexion | null> {
  if (conexion && !conexion.cerrada) return conexion;
  const s = await abrirSocket();
  conexion = s ? new Conexion(s) : null;
  return conexion;
}

/** Abre el navegador de NexOS si no está (con esas direcciones) y espera a poder manejarlo. */
export async function asegurar(urls: string[] = []): Promise<{ c: Conexion | null; lanzado: boolean }> {
  const ya = await conectar();
  if (ya) return { c: ya, lanzado: false };
  const h = spawn("nexos-navegador", urls, { detached: true, stdio: "ignore", env: entornoLimpio() });
  h.on("error", () => {});
  h.unref();
  for (let i = 0; i < 80; i++) {
    await esperar(250);
    const c = await conectar();
    if (c) return { c, lanzado: true };
  }
  return { c: null, lanzado: true };
}

export async function estaAbierto(): Promise<boolean> {
  return !!(await conectar());
}

// ---------- Pestañas ----------

export type Pestaña = { n: number; id: string; titulo: string; url: string; sitio: string; alFrente: boolean; suena: boolean };

let contextoPorDefecto: string | null = null;

/** Las pestañas normales del navegador (sin las ventanas privadas ni las páginas internas de extensiones). */
export async function pestañas(c: Conexion, conSonido = true): Promise<Pestaña[]> {
  if (!contextoPorDefecto) {
    try { contextoPorDefecto = String((await c.enviar("Target.getBrowserContexts")).defaultBrowserContextId ?? "") || null; } catch { /* versión vieja */ }
  }
  const r = await c.enviar("Target.getTargets");
  const infos = (r.targetInfos as Array<{ targetId: string; type: string; title: string; url: string; browserContextId?: string }>) ?? [];
  const pags = infos.filter((t) => t.type === "page" && !/^(devtools|chrome-extension|chrome-untrusted):/.test(t.url)
    && (!contextoPorDefecto || t.browserContextId === contextoPorDefecto));
  const titulo = await tituloVentanaActiva();
  const lista: Pestaña[] = pags.map((t, i) => ({ n: i + 1, id: t.targetId, titulo: t.title || t.url, url: t.url, sitio: sitioDe(t.url), alFrente: false, suena: false }));
  // Al frente: la pestaña visible (document.visibilityState). Sin detalle (en los bucles de espera), la que da el título a
  // la ventana del navegador ("<título> - Chromium").
  if (conSonido) {
    const visibles: Pestaña[] = [];
    await Promise.all(lista.slice(0, 20).map(async (p) => {
      const v = await evaluar(c, p.id, "({ s: [...document.querySelectorAll('video,audio')].some(m => !m.paused && !m.muted && m.currentTime > 0), v: document.visibilityState === 'visible' })", 1200).catch(() => null) as { s: boolean; v: boolean } | null;
      p.suena = !!v?.s;
      if (v?.v) visibles.push(p);
    }));
    const frente = visibles.find((p) => titulo && titulo.startsWith(p.titulo)) ?? visibles[0];
    if (frente) frente.alFrente = true;
  } else {
    const frente = lista.find((p) => titulo && titulo.startsWith(p.titulo));
    if (frente) frente.alFrente = true;
  }
  return lista;
}

async function tituloVentanaActiva(): Promise<string> {
  const r = await correr("wmctrl", ["-lx"], { timeoutMs: 3000 });
  const f = filasWmctrl(r.salida, false).find((x) => x.clase.endsWith(`.${CLASE_NAVEGADOR}`));
  return f ? f.titulo.replace(/ - Chromium$/, "") : "";
}

export function sitioDe(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url.slice(0, 40); }
}

async function sesion(c: Conexion, targetId: string): Promise<string> {
  const ya = c.sesiones.get(targetId);
  if (ya) return ya;
  const r = await c.enviar("Target.attachToTarget", { targetId, flatten: true });
  const sid = String(r.sessionId);
  c.sesiones.set(targetId, sid);
  return sid;
}

/** Evalúa una expresión en la pestaña y devuelve su valor (por valor, JSON). */
export async function evaluar(c: Conexion, targetId: string, expresion: string, ms = 5000, gesto = false): Promise<unknown> {
  const sid = await sesion(c, targetId);
  const r = await c.enviar("Runtime.evaluate", { expression: expresion, returnByValue: true, awaitPromise: true, userGesture: gesto }, sid, ms);
  const ex = r.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
  if (ex) throw new Error(ex.exception?.description?.split("\n")[0] ?? ex.text ?? "error en la página");
  return (r.result as { value?: unknown } | undefined)?.value;
}

/** Trae la pestaña y la ventana del navegador al frente. */
export async function alFrente(c: Conexion, targetId: string): Promise<void> {
  await c.enviar("Target.activateTarget", { targetId }).catch(() => {});
  await correr("wmctrl", ["-x", "-a", CLASE_NAVEGADOR], { timeoutMs: 3000 });
}

/** Abre una dirección (pestaña nueva, la actual o la pestaña `en`) y espera a que cargue. Con `rapido`, vuelve apenas la
 *  pestaña está en el sitio pedido, sin esperar el fin de la carga (quien llama sigue mirando la página). */
export async function abrir(url: string, nueva = true, opciones: { en?: string; rapido?: boolean } = {}): Promise<{ ok: boolean; pestaña?: Pestaña; error?: string; normal?: boolean }> {
  if (esInicioDeSesion(url)) { abrirNormal([url]); return { ok: true, normal: true }; }
  const { c, lanzado } = await asegurar(nueva && !opciones.en ? [url] : []);
  if (!c) return { ok: false, error: "el navegador de NexOS no abrió en 20 s" };
  let id = "";
  let previa = ""; // al navegar una pestaña que ya existe: su dirección anterior (hasta que cambie, no cargó lo nuevo)
  if (opciones.en) {
    id = opciones.en;
    previa = (await pestañas(c, false)).find((p) => p.id === id)?.url ?? "";
    await c.enviar("Page.navigate", { url }, await sesion(c, id));
  }
  if (lanzado && nueva) {
    // Lo abrió el propio arranque: es la pestaña con esa dirección.
    for (let i = 0; i < 40 && !id; i++) {
      id = (await pestañas(c, false)).find((p) => mismoSitio(p.url, url))?.id ?? "";
      if (!id) await esperar(250);
    }
  }
  if (!id) {
    if (nueva) id = String((await c.enviar("Target.createTarget", { url })).targetId ?? "");
    else {
      const actual = (await pestañas(c, false)).find((p) => p.alFrente) ?? (await pestañas(c, false))[0];
      if (!actual) id = String((await c.enviar("Target.createTarget", { url })).targetId ?? "");
      else { id = actual.id; previa = actual.url; await c.enviar("Page.navigate", { url }, await sesion(c, id)); }
    }
  }
  if (!id) return { ok: false, error: "Chromium no creó la pestaña" };
  await alFrente(c, id);
  // Espera la carga: dirección del sitio pedido y documento listo (tope 15 s).
  for (let i = 0; i < 60; i++) {
    const p = (await pestañas(c, false)).find((x) => x.id === id);
    if (!p) return { ok: false, error: "la pestaña se cerró" };
    if (previa && p.url === previa && p.url !== url) { await esperar(150); continue; }
    if (opciones.rapido && mismoSitio(p.url, url)) return { ok: true, pestaña: p };
    const listo = await evaluar(c, id, "document.readyState", 2000).catch(() => "");
    if (mismoSitio(p.url, url) && (listo === "complete" || (listo === "interactive" && i > 8)) && p.titulo && p.titulo !== p.url) {
      return { ok: true, pestaña: (await pestañas(c, false)).find((x) => x.id === id) ?? p };
    }
    await esperar(250);
  }
  const p = (await pestañas(c, false)).find((x) => x.id === id);
  return p && mismoSitio(p.url, url) ? { ok: true, pestaña: p } : { ok: false, pestaña: p, error: p ? `la pestaña quedó en ${p.url}` : "la pestaña no cargó" };
}

/** ¿La dirección cargada es del sitio pedido? (youtube.com == www.youtube.com == m.youtube.com) */
export function mismoSitio(cargada: string, pedida: string): boolean {
  const a = sitioDe(cargada).replace(/^(m|mobile)\./, ""), b = sitioDe(pedida).replace(/^(m|mobile)\./, "");
  if (!a || !b) return false;
  return a === b || a.endsWith("." + b) || b.endsWith("." + a);
}

// ---------- Leer la página: el esquema numerado (la vista del modelo que no ve) ----------

// Marca hasta 40 elementos con data-nexos-n (primero los que están a la vista) y devuelve título, encabezados y elementos.
// Los campos de contraseña se nombran pero su valor nunca sale de la página.
const LEER_JS = `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none' && r.bottom > -200 && r.top < innerHeight * 3; };
  const nombre = (e) => (e.getAttribute('aria-label') || e.getAttribute('title') || (e.innerText || '').trim() || e.getAttribute('alt') || e.getAttribute('placeholder') || e.getAttribute('name') || (e.type === 'submit' ? e.value : '') || '').replace(/\\s+/g, ' ').trim().slice(0, 90);
  const tipo = (e) => { const t = e.tagName.toLowerCase(); const r = e.getAttribute('role');
    if (t === 'a' || r === 'link') return 'enlace';
    if (t === 'input' && e.type === 'password') return 'contraseña';
    if (t === 'input' && ['checkbox','radio'].includes(e.type)) return 'casilla';
    if (t === 'input' && ['submit','button'].includes(e.type)) return 'botón';
    if (t === 'input' || t === 'textarea' || e.isContentEditable || r === 'textbox' || r === 'searchbox' || r === 'combobox') return 'campo';
    if (t === 'select') return 'lista';
    return 'botón'; };
  document.querySelectorAll('[data-nexos-n]').forEach((e) => e.removeAttribute('data-nexos-n'));
  const todos = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=textbox],[role=searchbox],[role=combobox],[contenteditable=true]')]
    .filter(vis).filter((e) => nombre(e) || ['campo','contraseña'].includes(tipo(e)));
  const enVista = (e) => { const r = e.getBoundingClientRect(); return r.top < innerHeight && r.bottom > 0; };
  const orden = [...todos.filter(enVista), ...todos.filter((e) => !enVista(e))];
  const vistos = new Set(); const elementos = [];
  for (const e of orden) {
    const n = nombre(e); const t = tipo(e); const clave = t + '|' + n + '|' + (e.getAttribute('href') || '');
    if (n && vistos.has(clave)) continue; vistos.add(clave);
    e.setAttribute('data-nexos-n', String(elementos.length + 1));
    elementos.push({ n: elementos.length + 1, tipo: t, nombre: n || '(sin nombre)' });
    if (elementos.length >= 40) break;
  }
  const encabezados = [...document.querySelectorAll('h1,h2')].filter(vis).map((h) => (h.innerText || '').trim().replace(/\\s+/g, ' ').slice(0, 80)).filter(Boolean).slice(0, 6);
  return { titulo: document.title, url: location.href, encabezados, elementos };
})()`;

export type Esquema = { titulo: string; url: string; encabezados: string[]; elementos: Array<{ n: number; tipo: string; nombre: string }> };

export async function leer(c: Conexion, targetId: string): Promise<Esquema> {
  return await evaluar(c, targetId, LEER_JS, 8000) as Esquema;
}

export function esquemaATexto(e: Esquema): string {
  const l = [`«${e.titulo}» (${sitioDe(e.url)})`];
  if (e.encabezados.length) l.push(`Encabezados: ${e.encabezados.join(" | ")}`);
  l.push(...e.elementos.map((x) => `${x.n}. [${x.tipo}] ${x.nombre}`));
  return l.join("\n");
}

// ---------- Clic y escribir: eventos de entrada de verdad (cuentan como gesto de la persona) ----------

/** Busca el elemento por número (de la última lectura) o por nombre; lo centra en pantalla y devuelve su centro. */
function ubicarJs(n: number | null, texto: string): string {
  return `(() => {
    const norm = (s) => (s || '').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/\\s+/g, ' ').trim();
    const nombre = (e) => (e.getAttribute('aria-label') || e.getAttribute('title') || (e.innerText || '').trim() || e.getAttribute('alt') || e.getAttribute('placeholder') || e.getAttribute('name') || e.value || '').replace(/\\s+/g, ' ').trim().slice(0, 120);
    let e = ${n ? `document.querySelector('[data-nexos-n="${n}"]')` : "null"};
    const q = norm(${JSON.stringify(texto)});
    if (!e && q) {
      const cand = [...document.querySelectorAll('a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=textbox],[role=searchbox],[role=combobox],[contenteditable=true]')]
        .filter((x) => { const r = x.getBoundingClientRect(); return r.width > 2 && r.height > 2; });
      e = cand.find((x) => norm(nombre(x)) === q) || cand.find((x) => norm(nombre(x)).startsWith(q)) || cand.find((x) => norm(nombre(x)).includes(q));
    }
    if (!e) return null;
    e.scrollIntoView({ block: 'center', inline: 'center' });
    const r = e.getBoundingClientRect();
    const form = e.form || e.closest('form');
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, nombre: nombre(e), tipo: e.tagName.toLowerCase(), clase: e.type || e.getAttribute('role') || '',
      contraseña: e.type === 'password', formConContraseña: !!(form && form.querySelector('input[type=password]')) };
  })()`;
}

export type Ubicado = { x: number; y: number; nombre: string; tipo: string; clase: string; contraseña: boolean; formConContraseña: boolean };

export async function ubicar(c: Conexion, targetId: string, n: number | null, texto: string): Promise<Ubicado | null> {
  return await evaluar(c, targetId, ubicarJs(n, texto), 5000) as Ubicado | null;
}

export async function clicEn(c: Conexion, targetId: string, x: number, y: number): Promise<void> {
  const sid = await sesion(c, targetId);
  const base = { x, y, button: "left", clickCount: 1 };
  await c.enviar("Input.dispatchMouseEvent", { type: "mouseMoved", x, y }, sid);
  await c.enviar("Input.dispatchMouseEvent", { type: "mousePressed", ...base }, sid);
  await c.enviar("Input.dispatchMouseEvent", { type: "mouseReleased", ...base }, sid);
}

export async function escribirTexto(c: Conexion, targetId: string, texto: string, enter: boolean): Promise<void> {
  const sid = await sesion(c, targetId);
  if (texto) await c.enviar("Input.insertText", { text: texto }, sid);
  if (enter) {
    const k = { key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
    await c.enviar("Input.dispatchKeyEvent", { type: "keyDown", text: "\r", ...k }, sid);
    await c.enviar("Input.dispatchKeyEvent", { type: "keyUp", ...k }, sid);
  }
}

/** Lo que se compara antes y después de un clic: dirección, título y si algo suena. */
export async function foto(c: Conexion, targetId: string): Promise<{ url: string; titulo: string; suena: boolean }> {
  const v = await evaluar(c, targetId, "({ url: location.href, titulo: document.title, suena: [...document.querySelectorAll('video,audio')].some(m => !m.paused && m.currentTime > 0) })", 3000).catch(() => null);
  return (v as { url: string; titulo: string; suena: boolean } | null) ?? { url: "", titulo: "", suena: false };
}

/** Acciones que salen de la máquina o las decide la persona (sección 8): piden confirmación antes del clic. */
export function clicRiesgoso(nombre: string): string | null {
  const t = normalizar(nombre);
  if (/\b(pagar|pago|comprar|compra|finalizar (la )?compra|realizar pedido|confirmar pedido|checkout|pay|buy|place order|suscribir(me|se)?|subscribe)\b/.test(t)) return "pagar o comprar";
  if (/\b(publicar|post|tweet|twittear|compartir|share)\b/.test(t)) return "publicar";
  if (/\b(enviar|send|mandar)\b/.test(t)) return "enviar un mensaje o un formulario";
  if (/\b(iniciar sesion|ingresar|entrar con|log ?in|sign ?in|acceder|continuar con google|continue with)\b/.test(t)) return "iniciar sesión";
  if (/\b(permitir|allow|aceptar permisos)\b/.test(t)) return "dar un permiso al sitio";
  if (/\b(eliminar cuenta|borrar cuenta|delete account)\b/.test(t)) return "borrar una cuenta";
  return null;
}

// ---------- YouTube: buscar y reproducir (la receta de la sección 7 en una sola acción) ----------

const PRIMER_VIDEO_JS = `(() => {
  const ads = 'ytd-ad-slot-renderer,ytd-promoted-video-renderer,ytd-in-feed-ad-layout-renderer,ytd-promoted-sparkles-web-renderer,ytd-reel-shelf-renderer,ytd-shelf-renderer,ytm-shorts-lockup-view-model';
  const bueno = (a) => !a.closest(ads) && /^\\/watch\\?v=/.test(a.getAttribute('href') || '') && (() => { const r = a.getBoundingClientRect(); return r.width > 20 && r.height > 8; })();
  // Primero el título del resultado (no la miniatura, que dice la duración): a#video-title o un enlace con title.
  const a = [...document.querySelectorAll('ytd-search ytd-video-renderer a#video-title')].find(bueno)
    || [...document.querySelectorAll('ytd-search a#video-title, ytd-search a[href^="/watch?v="][title], ytd-search h3 a[href^="/watch?v="]')].find(bueno)
    || [...document.querySelectorAll('ytd-search a[href^="/watch?v="]')].find(bueno);
  if (!a) return null;
  a.scrollIntoView({ block: 'center' });
  const r = a.getBoundingClientRect();
  return { x: r.left + Math.min(r.width / 2, 200), y: r.top + r.height / 2, titulo: (a.getAttribute('title') || a.getAttribute('aria-label') || a.textContent || '').trim().replace(/\\s+/g, ' '), href: a.getAttribute('href') };
})()`;

const SALTAR_JS = `(() => { const b = [...document.querySelectorAll('.ytp-skip-ad-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button, button[id^="skip-button"], .ytp-ad-skip-button-container button')]
  .find((e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 4 && r.height > 4 && s.visibility !== 'hidden' && s.display !== 'none' && s.opacity !== '0'; });
  if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`;

const ESTADO_VIDEO_JS = `(() => { const v = document.querySelector('video'); const ad = !!document.querySelector('.ad-showing, .ytp-ad-player-overlay');
  return { ruta: location.pathname + location.search, titulo: document.title.replace(/^\\(\\d+\\)\\s*/, '').replace(/ - YouTube$/, ''), hay: !!v, suena: !!v && !v.paused && v.currentTime > 0, anuncio: ad,
    titulo2: (document.querySelector('ytd-watch-metadata h1, h1.ytd-watch-metadata, #title h1')?.innerText || '').trim() }; })()`;

export type Puesto = { ok: boolean; titulo?: string; anuncio?: boolean; error?: string; pestaña?: string };

/** Busca en YouTube, hace clic en el primer video (no anuncios ni shorts) y comprueba que suena. */
/** El ajuste "Saltar los anuncios de YouTube" (ajustes.json del panel; apagado si no está). */
function leerSaltarAnuncios(): boolean {
  try {
    return (JSON.parse(readFileSync(join(process.env.NEXOS_ESTADO ?? join(homedir(), ".local/state/nexos"), "ajustes.json"), "utf8")) as { saltarAnuncios?: boolean }).saltarAnuncios === true;
  } catch { return false; }
}

export async function ponerEnYoutube(texto: string, alPaso?: (l: string) => void, opciones: { saltarAnuncios?: boolean } = {}): Promise<Puesto> {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(texto)}`;
  // Se reusa una pestaña de YouTube que no tenga un video (la portada o una búsqueda): no se acumulan pestañas.
  const c0 = await conectar();
  // También la pestaña del "poné" anterior (se guarda su id): poner otra canción no acumula pestañas.
  let anterior = "";
  try { anterior = readFileSync(PESTAÑA_PONER(), "utf8").trim(); } catch { /* primera vez */ }
  const lista0 = c0 ? await pestañas(c0, false) : [];
  const libre = lista0.find((p) => p.id === anterior) ?? lista0.find((p) => mismoSitio(p.url, url) && /^https:\/\/(www\.)?youtube\.com\/(results.*)?(\?.*)?$/.test(p.url));
  const a = await abrir(url, true, { en: libre?.id, rapido: true });
  if (!a.ok || !a.pestaña) return { ok: false, error: `no pude abrir YouTube: ${a.error ?? "sin pestaña"}` };
  const c = (await conectar())!;
  const id = a.pestaña.id;
  try { writeFileSync(PESTAÑA_PONER(), id); } catch { /* sin runtime: se abre una nueva la próxima vez */ }
  alPaso?.("YouTube abierto: busco el primer video");
  // Tipos con nombre: con "as typeof v", TypeScript tomaba el tipo ya estrechado a null y daba "never" (solo tipos).
  type Video = { x: number; y: number; titulo: string; href: string };
  type EstadoVideo = { ruta: string; titulo: string; hay: boolean; suena: boolean; anuncio: boolean; titulo2: string };
  let v: Video | null = null;
  for (let i = 0; i < 40 && !v; i++) {
    v = await evaluar(c, id, PRIMER_VIDEO_JS, 3000).catch(() => null) as Video | null;
    if (!v) await esperar(300);
  }
  if (!v) {
    const f = await foto(c, id);
    return { ok: false, error: /consent\./.test(f.url) ? "YouTube pide aceptar las cookies antes de mostrar resultados" : "no encontré ningún video en los resultados", pestaña: id };
  }
  await esperar(250); // que termine el desplazamiento
  const v2 = await evaluar(c, id, PRIMER_VIDEO_JS, 3000).catch(() => null) as Video | null;
  const punto = v2 ?? v;
  alPaso?.(`Clic en «${punto.titulo}»`);
  await clicEn(c, id, punto.x, punto.y);
  // Hasta 15 s: la página del video y el video sonando (con un anuncio antes, el anuncio cuenta como sonando).
  let ultimo: EstadoVideo | null = null;
  for (let i = 0; i < 50; i++) {
    await esperar(300);
    ultimo = await evaluar(c, id, ESTADO_VIDEO_JS, 3000).catch(() => null) as EstadoVideo | null;
    if (ultimo?.ruta.startsWith("/watch") && ultimo.suena) break;
    // A los 6 s en la página del video sin sonido (la reproducción automática bloqueada): un clic en el reproductor.
    if (i === 20 && ultimo?.ruta.startsWith("/watch") && ultimo.hay && !ultimo.suena) {
      const r = await evaluar(c, id, "(() => { const v = document.querySelector('video'); const b = v.getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()", 2000).catch(() => null) as { x: number; y: number } | null;
      if (r) await clicEn(c, id, r.x, r.y);
    }
  }
  if (!ultimo?.ruta.startsWith("/watch")) return { ok: false, error: `hice clic en «${punto.titulo}» pero no se abrió el video`, pestaña: id };
  if (!ultimo.suena) return { ok: false, error: `abrí «${ultimo.titulo2 || punto.titulo}» pero el video no arrancó`, pestaña: id };
  // Un anuncio antes del video. De fábrica pasa: NexOS no lo toca y espera hasta 15 s a que termine; si sigue, lo dice
  // ("suena un anuncio y después sigue tu video"). Con el ajuste "Saltar los anuncios" prendido, aprieta "Omitir" apenas
  // YouTube lo muestra (nunca toca el video) y espera hasta 30 s. Decisión del 9-dic (auditoría M4): lo que no puede
  // pasar es que deje de sonar; un anuncio en el medio, sí.
  if (ultimo.anuncio) {
    const saltarlos = opciones.saltarAnuncios ?? leerSaltarAnuncios();
    alPaso?.(saltarlos ? "Anuncio de YouTube: lo salto apenas aparezca «Omitir»" : "Anuncio de YouTube: espero a que termine");
    const tope = saltarlos ? 100 : 50;
    for (let i = 0; i < tope && ultimo?.anuncio; i++) {
      await esperar(300);
      if (saltarlos) {
        const boton = await evaluar(c, id, SALTAR_JS, 2000).catch(() => null) as { x: number; y: number } | null;
        if (boton) { await clicEn(c, id, boton.x, boton.y); await esperar(600); }
      }
      ultimo = (await evaluar(c, id, ESTADO_VIDEO_JS, 3000).catch(() => null) as EstadoVideo | null) ?? ultimo;
    }
  }
  // Lo que suena en otras pestañas del navegador se pausa (Chromium publica un solo reproductor MPRIS para todas).
  for (const p of (await pestañas(c, true)).filter((x) => x.suena && x.id !== id)) {
    await evaluar(c, p.id, "document.querySelectorAll('video,audio').forEach((m) => m.pause())", 2000).catch(() => {});
  }
  // YouTube cambia el título de la página un momento después de arrancar: se espera hasta 2 s el título del video.
  for (let i = 0; i < 8 && !ultimo.titulo2 && (!ultimo.titulo || ultimo.titulo === "YouTube"); i++) {
    await esperar(250);
    ultimo = (await evaluar(c, id, ESTADO_VIDEO_JS, 3000).catch(() => null) as EstadoVideo | null) ?? ultimo;
  }
  const titulo = ultimo.titulo2 || (ultimo.titulo && ultimo.titulo !== "YouTube" ? ultimo.titulo : "") || punto.titulo;
  return { ok: true, titulo, anuncio: ultimo.anuncio, pestaña: id };
}
