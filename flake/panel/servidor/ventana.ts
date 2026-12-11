// Ventana del panel: chromium --app sin marco, siempre encima y en todos los escritorios. v3: la isla arriba al centro,
// dentro de la franja de la barra de arriba, que crece hacia abajo (docs/panel-v3-isla-dock-spec.md, secciones 3 y 5).
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, writeFileSync, mkdirSync, readFileSync, readdirSync, chmodSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { correr, esperar } from "./util.ts";
import { rutas, PUERTO } from "./config.ts";
import { entornoX } from "./herramientas.ts";
import { hayVentanaConectada } from "./eventos.ts";
import { vigilarFoco } from "./foco.ts";

export const TITULO = "NexOS Panel";
const CLASE = "nexos-panel";
const MARGEN = 16;

/** Estados de la isla (spec v3, sección 3). La ventana cambia de tamaño al instante; lo que se anima es el contenido. */
export type ModoVentana = "reposo" | "actividad" | "caja" | "respuesta" | "guia";
/** Nombres de v2 que todavía pueden llegar (atajos viejos, nexos-panel-toggle). */
export const ALIAS_MODO: Record<string, ModoVentana> = { burbuja: "reposo", pildora: "reposo", aviso: "actividad", barra: "caja", panel: "respuesta" };
const ANCHOS: Record<ModoVentana, number> = { reposo: 132, actividad: 380, caja: 560, respuesta: 560, guia: 560 };
// La leyenda de los gestos ensancha la isla en actividad (hasta 560 px) mientras está a la vista (gestos, 12.6).
let anchoActividad = ANCHOS.actividad;
const ALTO_CAJA = 86;

let hijo: ChildProcess | null = null;
let modoActual: ModoVentana = "reposo";
let altoRespuesta = 420;
let cerrando = false;
let reaperturas: number[] = [];
let tokenActual = "";
// La isla se abre con un código de un solo uso (acceso.ts), no con una clave: la dirección se ve en la lista de procesos.
let codigoNuevo: () => string = () => "";
export function usarCodigos(f: () => string): void { codigoNuevo = f; }
let alCambiarModo: (m: ModoVentana) => void = () => {};

export function alCambiar(f: (m: ModoVentana) => void): void {
  alCambiarModo = f;
}

/** La burbuja está siempre: si Chromium termina (se cerró la ventana o se cayó), se vuelve a abrir. Con tope anti-bucle. */
function vigilar(proceso: ChildProcess): void {
  proceso.on("exit", () => {
    if (proceso !== hijo) return;
    hijo = null;
    idEnMemoria = null;
    if (cerrando || !tokenActual) return;
    const ahora = Date.now();
    reaperturas = reaperturas.filter((t) => ahora - t < 120_000);
    if (reaperturas.length >= 5) { console.log("ventana: se cerró 5 veces en 2 min; no la reabro sola (Super+Espacio la trae)"); return; }
    reaperturas.push(ahora);
    modoActual = "reposo";
    setTimeout(() => { abrir(tokenActual).then((r) => console.log(`ventana: reabierta (${r.detalle})`)).catch(() => {}); }, 1500);
  });
}

/** Al arrancar la sesión, el panel puede levantar antes que el gestor de ventanas: se espera a xfwm4 y a la barra. */
export async function esperarEscritorio(): Promise<boolean> {
  for (let i = 0; i < 180; i++) {
    const m = await x("wmctrl", ["-m"]);
    if (m.codigo === 0 && /Name:\s*\S/.test(m.salida)) {
      const l = await x("wmctrl", ["-l"]);
      if (/xfce4-panel/.test(l.salida)) return true;
    }
    await esperar(500);
  }
  return false;
}

async function x(cmd: string, args: string[]) {
  return correr(cmd, args, { timeoutMs: 10_000, env: entornoX() });
}

/** ¿Esta línea de `wmctrl -lx` es la isla? Su WM_CLASS es "127.0.0.1", "nexos-panel" (wmctrl la muestra como
 *  "127.0.0.1.nexos-panel": la instancia sale de la dirección de la app). No son la isla:
 *  - las ventanas de la app de agentes, que abre en este mismo Chromium ("127.0.0.1__abrir.nexos-panel");
 *  - la ventana líder de GDK del mismo Chromium ("chromium.nexos-panel", título "chromium"): 10x10, vacía y nunca se
 *    muestra. B del 11-dic: el panel la mapeaba buscando por clase cuando Chromium tardaba más de 10 s (el primer
 *    inicio), xfwm4 la tomaba y el panel le sacaba el marco a ella; la isla de verdad quedaba con marco, en el dock y sin
 *    acomodar. Visto en la ISO 19853cc ("ventana: abierta (0x02c00001)") y reproducido en el equipo de prueba. */
export function esLaIsla(claseWmctrl: string, titulo: string): boolean {
  const punto = claseWmctrl.lastIndexOf(".");
  const instancia = (punto >= 0 ? claseWmctrl.slice(0, punto) : claseWmctrl).toLowerCase();
  const clase = (punto >= 0 ? claseWmctrl.slice(punto + 1) : "").toLowerCase();
  if (instancia.includes("__")) return false;
  if (clase === CLASE && instancia === "127.0.0.1") return true;
  // Por el título, por si otra versión de Chromium arma la instancia distinto (el líder de GDK se llama "chromium").
  return titulo === TITULO && instancia !== "chromium";
}

/** Id de la ventana: se busca con wmctrl y queda en memoria (abrir la isla tiene tope de 200 ms; spec v3, 10d).
 *  Se olvida cuando Chromium termina o si una búsqueda no la encuentra. */
let idEnMemoria: string | null = null;
export async function idVentana(fresco = false): Promise<string | null> {
  if (idEnMemoria && !fresco) return idEnMemoria;
  const r = await x("wmctrl", ["-lx"]);
  for (const l of r.salida.split("\n")) {
    const c = l.split(/\s+/);
    if (c.length < 4) continue;
    if (esLaIsla(c[2], c.slice(4).join(" "))) return (idEnMemoria = c[0]);
  }
  return (idEnMemoria = null);
}

type Rect = { x: number; y: number; w: number; h: number };

/** Área útil (_NET_WORKAREA) y las barras de XFCE que no reservan espacio (el dock de abajo). */
async function areaUtil(): Promise<{ area: Rect; barras: Rect[] }> {
  const r = await x("xprop", ["-root", "_NET_WORKAREA"]);
  const n = (r.salida.split("=")[1] ?? "").split(",").map((v) => Number(v.trim())).filter((v) => Number.isFinite(v));
  let area: Rect = n.length >= 4 ? { x: n[0], y: n[1], w: n[2], h: n[3] } : { x: 0, y: 0, w: 1280, h: 800 };
  if (!area.w || !area.h) {
    const g = await x("xdotool", ["getdisplaygeometry"]);
    const [w, h] = g.salida.trim().split(/\s+/).map(Number);
    area = { x: 0, y: 0, w: w || 1280, h: h || 800 };
  }
  const barras: Rect[] = [];
  for (const l of (await x("wmctrl", ["-lG"])).salida.split("\n")) {
    const c = l.trim().split(/\s+/);
    if (c.length >= 8 && c.slice(7).join(" ") === "xfce4-panel") barras.push({ x: +c[2], y: +c[3], w: +c[4], h: +c[5] });
  }
  return { area, barras };
}

/** Dónde va el mini visor de los gestos (spec de gestos 13.6): a 16 px del borde derecho y por encima del dock, que es
 *  una barra que no reserva espacio en la mitad de abajo de la pantalla. */
export async function lugarMiniVisor(w: number, h: number): Promise<{ x: number; y: number }> {
  const { area, barras } = await areaUtil();
  const x0 = area.x + area.w - w - 16;
  let abajo = area.y + area.h;
  for (const b of barras) {
    if (b.y > area.y + area.h / 2 && b.x < x0 + w && x0 < b.x + b.w) abajo = Math.min(abajo, b.y);
  }
  return { x: x0, y: abajo - h - 16 };
}

const cruzan = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Nivel del vidrio que dejó nexos-vidrio (pleno, suave o apagado). Sin archivo: apagado (isla como pestaña). */
function conVidrio(): boolean {
  try { return readFileSync(join(rutas.estado, "vidrio-nivel"), "utf8").trim() !== "apagado"; } catch { return false; }
}

/** Monitor principal (xrandr --listmonitors, el marcado con *); si no, la pantalla entera. */
/** Monitor principal, en memoria 30 s (xrandr cuesta unas decenas de ms y abrir la isla tiene tope de 200 ms). */
let pantallaEnMemoria: { r: Rect; t: number } | null = null;
async function pantalla(): Promise<Rect> {
  if (pantallaEnMemoria && Date.now() - pantallaEnMemoria.t < 30_000) return pantallaEnMemoria.r;
  const r0 = await pantallaReal();
  pantallaEnMemoria = { r: r0, t: Date.now() };
  return r0;
}
async function pantallaReal(): Promise<Rect> {
  const r = await x("xrandr", ["--listmonitors"]);
  const m = r.salida.split("\n").find((l) => l.includes("*")) ?? r.salida.split("\n")[1] ?? "";
  const g = /(\d+)\/\d+x(\d+)\/\d+\+(\d+)\+(\d+)/.exec(m);
  if (g) return { x: +g[3], y: +g[4], w: +g[1], h: +g[2] };
  const d = await x("xdotool", ["getdisplaygeometry"]);
  const [w, h] = d.salida.trim().split(/\s+/).map(Number);
  return { x: 0, y: 0, w: w || 1280, h: h || 800 };
}

/** La isla: centrada arriba, dentro de la franja de 32 px. Con vidrio, cápsula a 3 px del borde (26 px de alto en
 *  reposo y actividad); sin vidrio, pestaña pegada al borde (32 px). Abierta, crece hacia abajo y la caja no se mueve. */
export async function geometria(m: ModoVentana): Promise<Rect> {
  const p = await pantalla();
  const vidrio = conVidrio();
  const w = Math.min(m === "actividad" ? anchoActividad : ANCHOS[m], p.w - 2 * MARGEN);
  const franja = vidrio ? 26 : 32;
  const alto = m === "reposo" || m === "actividad" ? franja
    : m === "caja" ? ALTO_CAJA
    : m === "respuesta" ? altoRespuesta
    : Math.min(640, p.h - 120);
  return { x: p.x + Math.round((p.w - w) / 2), y: p.y + (vidrio ? 3 : 0), w, h: alto };
}

async function acomodar(id: string, m: ModoVentana): Promise<boolean> {
  const g = await geometria(m);
  const r = await x("wmctrl", ["-i", "-r", id, "-e", `0,${g.x},${g.y},${g.w},${g.h}`]);
  // Chromium vuelve a pedir marco (_MOTIF_WM_HINTS) cuando cambia el tema GTK, y xfwm4 se lo pone: se mira con xprop
  // después de acomodar, sin esperar, y solo si tiene marco se vuelve a sacar (prueba en el equipo de prueba, 9-dic).
  void x("xprop", ["-id", id, "_NET_FRAME_EXTENTS"]).then((marco) => { if (/=.*[1-9]/.test(marco.salida)) void x("nexos-sin-marco", [id]); });
  return r.codigo === 0;
}

/** Sin marco de xfwm4, siempre encima, en todos los escritorios y fuera de la lista de ventanas. */
async function prepararVentana(id: string): Promise<void> {
  await x("nexos-sin-marco", [id]);
  // wmctrl cambia como máximo dos propiedades por llamada. Primero fuera de la lista de ventanas y después "siempre
  // encima", y al final un cambio más: Docklike 0.5.0 evalúa SKIP_TASKLIST con el estado anterior al cambio
  // (GroupWindow::updateState lee mState antes de releerlo), así que necesita un cambio de estado posterior para sacar
  // la ventana del dock (prueba en el equipo de prueba, 9-dic: aparecía un segundo NexOS en el dock).
  await x("wmctrl", ["-i", "-r", id, "-b", "add,skip_taskbar,skip_pager"]);
  await x("wmctrl", ["-i", "-r", id, "-b", "add,above,sticky"]);
  await x("wmctrl", ["-i", "-r", id, "-b", "remove,above"]);
  await x("wmctrl", ["-i", "-r", id, "-b", "add,above"]);
}

/** B1 de la auditoría del 9-dic: el micrófono sin preguntar vale solo en el perfil de la isla y solo para el panel
 *  (antes era una política de Chromium para todos los perfiles: el navegador que maneja un agente, o cualquier programa que
 *  tomara el puerto con el panel caído, también lo tenía). Se escribe en las preferencias del perfil, con la isla cerrada:
 *  el permiso del sitio "micrófono: permitir" para http://127.0.0.1:<puerto>. Lo demás de las preferencias no se toca. */
export function permitirMicrofonoEnLaIsla(perfil: string, puerto = PUERTO): void {
  const dir = join(perfil, "Default");
  const f = join(dir, "Preferences");
  let p: Record<string, any> = {};
  try { p = JSON.parse(readFileSync(f, "utf8")); } catch { /* perfil nuevo o preferencias rotas: se empieza de cero */ }
  if (!p || typeof p !== "object" || Array.isArray(p)) p = {};
  const perfilP = (p.profile ??= {});
  const ajustes = (perfilP.content_settings ??= {});
  const excepciones = (ajustes.exceptions ??= {});
  const mic = (excepciones.media_stream_mic ??= {});
  const clave = `http://127.0.0.1:${puerto},*`;
  if (mic[clave]?.setting === 1) return;
  mic[clave] = { last_modified: String(Date.now() * 1000), setting: 1 };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(f, JSON.stringify(p), { mode: 0o600 });
}

/** Una apertura en curso (Chromium tarda en mostrar la ventana): Super+Espacio o un pedido de reabrir en ese rato la
 *  esperan en vez de lanzar otro Chromium, que con el mismo perfil le pasaría el pedido al primero y abriría dos islas.
 *  La ventana que llega trae su código nuevo. */
let abriendo: Promise<{ ok: boolean; detalle: string }> | null = null;
/** Cuánto se espera la ventana de Chromium. En el primer inicio de una máquina lenta tarda (11 s en la VM de la ISO). */
let esperaVentanaMs = 120_000;
export const paraPruebas = { esperaVentana(ms: number) { esperaVentanaMs = ms; } };

export function abrir(token: string, reemplazar = false): Promise<{ ok: boolean; detalle: string }> {
  if (abriendo) return abriendo;
  const p = abrirYa(token, reemplazar);
  abriendo = p;
  void p.finally(() => { if (abriendo === p) abriendo = null; }).catch(() => {});
  return p;
}

async function abrirYa(token: string, reemplazar: boolean): Promise<{ ok: boolean; detalle: string }> {
  let ya = await idVentana(true);
  if (ya && reemplazar) {
    // Al arrancar, una ventana que quedó de antes tiene el token viejo: se cierra (o se mata) y se abre una nueva.
    await x("wmctrl", ["-i", "-c", ya]);
    for (let i = 0; i < 60 && ya; i++) {
      await esperar(250);
      ya = await idVentana(true);
      if (ya && i === 40) await x("xdotool", ["windowkill", String(parseInt(ya, 16))]);
    }
  }
  if (ya) return { ok: true, detalle: "ya estaba abierta" };
  mkdirSync(rutas.ventanaPerfil, { recursive: true });
  try { permitirMicrofonoEnLaIsla(rutas.ventanaPerfil); } catch (e) { console.error(`ventana: el permiso del micrófono: ${String((e as Error).message ?? e)}`); }
  modoActual = "reposo";
  const g = await geometria("reposo");
  const args = [
    `--app=http://127.0.0.1:${PUERTO}/?c=${codigoNuevo()}`,
    `--class=${CLASE}`,
    `--user-data-dir=${rutas.ventanaPerfil}`,
    // Sin la barra de "traducir esta página": la app de agentes abre en este mismo Chromium (sección 10g).
    "--disable-features=Translate",
    "--no-first-run", "--no-default-browser-check", "--password-store=basic",
    // Sin sesión de medios (spec de la voz, 3.2): la voz de NexOS no aparece por MPRIS, "Hola Nexo" no la pausa como a
    // un reproductor más y las teclas de medios del teclado no la tocan. Esta lista repite la de arriba (va completa).
    "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,HardwareMediaKeyHandling,MediaSessionService", "--disable-sync",
    // La respuesta hablada suena sin un clic previo (spec v2, sección 5).
    "--autoplay-policy=no-user-gesture-required",
    // Liviana: un solo renderer, sin GPU (la VM no tiene), sin extensiones ni tareas de fondo de Chromium.
    "--renderer-process-limit=1", "--disable-gpu", "--disable-extensions", "--disable-component-update",
    "--disable-background-networking", "--disable-default-apps", "--no-pings", "--disable-breakpad",
    `--window-size=${g.w},${g.h}`,
    `--window-position=${g.x},${g.y}`,
  ];
  tokenActual = token;
  cerrando = false;
  const proceso = spawn("chromium", args, { env: entornoX(), stdio: "ignore", detached: true });
  hijo = proceso;
  proceso.on("error", () => { if (hijo === proceso) hijo = null; });
  proceso.unref();
  vigilar(proceso);
  // Se espera la ventana de la isla y nada más: no se mapea nada desde acá. Antes, a los 10 s sin ventana se mapeaba
  // todo lo que `xdotool search --class` encontraba, y eso incluía la ventana líder de GDK (ver esLaIsla).
  const hasta = Date.now() + esperaVentanaMs;
  while (Date.now() < hasta) {
    await esperar(500);
    if (hijo !== proceso) return { ok: false, detalle: "chromium terminó antes de mostrar la ventana" };
    const id = await idVentana(true);
    if (id) {
      await prepararVentana(id);
      await acomodar(id, modoActual);
      alCambiarModo(modoActual);
      // Si el tema GTK cambia con la isla ya abierta (nexos-escritorio lo cambia en el primer inicio), Chromium vuelve a
      // pedir marco. Se vuelve a acomodar a los 5, 15 y 40 s: acomodar saca el marco si volvió.
      for (const s of [5, 15, 40]) setTimeout(() => { if (hijo === proceso) void acomodar(id, modoActual); }, s * 1000).unref();
      // Desde acá se recuerda la ventana que estaba antes de la isla (control de apps, sección 6).
      vigilarFoco();
      // Si la página no llegó a conectarse (arranque muy lento: Chromium muestra su página de error y no reintenta),
      // se cierra Chromium y la vigilancia la vuelve a abrir.
      setTimeout(() => {
        if (hijo === proceso && !hayVentanaConectada() && proceso.pid) {
          console.log("ventana: la página no se conectó en 25 s; se reabre");
          try { process.kill(-proceso.pid, "SIGTERM"); } catch { /* ya cerrada */ }
        }
      }, 25_000).unref();
      return { ok: true, detalle: `abierta (${id})` };
    }
  }
  return { ok: false, detalle: `chromium no abrió la ventana en ${Math.round(esperaVentanaMs / 1000)} s` };
}

/** Cambia el modo. Nunca toma el foco salvo `enfocar` (Super+Espacio, un clic del usuario o una confirmación). */
export async function modo(m: ModoVentana, opciones: { alto?: number; enfocar?: boolean; ancho?: number } = {}): Promise<void> {
  if (opciones.alto) altoRespuesta = Math.max(ALTO_CAJA + 60, Math.min(460, Math.round(opciones.alto)));
  if (m === "actividad") anchoActividad = Math.max(ANCHOS.actividad, Math.min(560, Math.round(opciones.ancho ?? ANCHOS.actividad)));
  const cambio = m !== modoActual;
  modoActual = m;
  let id = await idVentana();
  if (id && !(await acomodar(id, m))) {
    // La ventana en memoria ya no existe (se reabrió): se busca de nuevo.
    id = await idVentana(true);
    if (id) await acomodar(id, m);
  }
  if (id && opciones.enfocar) {
    await Promise.all([x("wmctrl", ["-i", "-a", id]), x("xdotool", ["windowactivate", String(parseInt(id, 16))])]);
  }
  if (cambio) alCambiarModo(m);
}

export function modoDeLaVentana(): ModoVentana {
  return modoActual;
}

/** Antes de que el agente use la pantalla o al abrir otra app: la isla vuelve a la franja (actividad) y no tapa nada. */
export async function achicar(): Promise<void> {
  if (modoActual === "reposo" || modoActual === "actividad") return;
  await modo("actividad");
}

/** ¿La ventana activa es otra (el agente abrió o enfocó una app)? */
export async function otraVentanaActiva(): Promise<boolean> {
  const [act, id] = await Promise.all([x("xdotool", ["getactivewindow"]), idVentana()]);
  const a = parseInt(act.salida.trim(), 10);
  return Number.isFinite(a) && a > 0 && (!id || a !== parseInt(id, 16));
}

/** ¿La ventana activa está a pantalla completa (un video, una presentación)? Ahí la isla no se ve (spec v3, criterio 33). */
export async function pantallaCompleta(): Promise<boolean> {
  const act = await x("xdotool", ["getactivewindow"]);
  const a = parseInt(act.salida.trim(), 10);
  if (!Number.isFinite(a) || a <= 0) return false;
  const r = await x("xprop", ["-id", String(a), "_NET_WM_STATE"]);
  return r.salida.includes("_NET_WM_STATE_FULLSCREEN");
}

/** Super+Espacio: abre la caja con foco; si ya está abierta y enfocada, la vuelve a reposo. */
export async function alternar(token: string, escuchar = false): Promise<{ ok: boolean; detalle: string; modo: ModoVentana }> {
  let id = await idVentana();
  if (!id) {
    const r = await abrir(token);
    if (!r.ok) return { ...r, modo: modoActual };
    id = await idVentana(true);
  }
  if (!id) return { ok: false, detalle: "no encontré la ventana", modo: modoActual };
  const abierta = modoActual === "caja" || modoActual === "respuesta" || modoActual === "guia";
  if (abierta && !escuchar && !(await otraVentanaActiva())) {
    await modo("reposo");
    return { ok: true, detalle: "a reposo", modo: modoActual };
  }
  await modo(abierta ? modoActual : "caja", { enfocar: true });
  return { ok: true, detalle: "al frente", modo: modoActual };
}

/** Atajo Super+Espacio y lanzador en la barra de XFCE (una sola vez por usuario). */
export async function configurarSesion(): Promise<string[]> {
  const notas: string[] = [];
  // Super+Espacio abre o achica; Super+Mayús+Espacio abre ya escuchando (XFCE solo avisa al apretar, no al soltar);
  // Super+Mayús+M pausa o reanuda la escucha "Hola Nexo" (spec v3, sección 10b); Super+Mayús+G pausa o sigue los gestos
  // con la cámara (docs/gestos-camara-spec.md, sección 5).
  for (const [prop, cmd] of [["/commands/custom/<Super>space", "nexos-panel-toggle"], ["/commands/custom/<Shift><Super>space", "nexos-panel-toggle escuchar"],
    ["/commands/custom/<Shift><Super>m", "nexos-panel-toggle pausa-escucha"], ["/commands/custom/<Shift><Super>g", "nexos-panel-toggle gestos"]]) {
    const actual = await x("xfconf-query", ["-c", "xfce4-keyboard-shortcuts", "-p", prop]);
    if (actual.salida.trim() === cmd) continue;
    const crear = actual.codigo === 0 ? [] : ["-n", "-t", "string"];
    const r = await x("xfconf-query", ["-c", "xfce4-keyboard-shortcuts", "-p", prop, ...crear, "-s", cmd]);
    notas.push(r.codigo === 0 ? `atajo ${prop.split("/").pop()} configurado` : `atajo: ${r.error.trim()}`);
  }
  try { notas.push(...(await iconos())); } catch (e) { notas.push(`íconos: ${String((e as Error).message ?? e)}`); }
  // v3: NexOS ya está primero en el dock (nexos-escritorio). El lanzador viejo en la barra solo se agrega si no hay dock.
  const marca = join(rutas.estado, "lanzador-en-barra");
  if (!existsSync(marca) && !existsSync(join(rutas.estado, "escritorio-version"))) {
    try {
      notas.push(await agregarLanzador());
      writeFileSync(marca, new Date().toISOString());
    } catch (e) {
      notas.push(`lanzador: ${String((e as Error).message ?? e)}`);
    }
  }
  return notas;
}

const ESCRITORIO_SISTEMA = "/run/current-system/sw/share/applications/nexos-panel.desktop";

/** Ícono de NexOS en el escritorio (una vez; si el usuario lo borra, no se repone) y lanzadores de la barra al día. */
async function iconos(): Promise<string[]> {
  const notas: string[] = [];
  if (!existsSync(ESCRITORIO_SISTEMA)) return notas;
  const contenido = readFileSync(ESCRITORIO_SISTEMA);
  // Lanzadores ya agregados a la barra: copia al día (el ícono cambió de la lupa al de NexOS).
  const panelDir = join(rutas.home, ".config", "xfce4", "panel");
  for (const d of existsSync(panelDir) ? readdirSync(panelDir) : []) {
    const f = join(panelDir, d, "nexos-panel.desktop");
    if (d.startsWith("launcher-") && existsSync(f) && !readFileSync(f).equals(contenido)) {
      writeFileSync(f, contenido);
      notas.push(`lanzador de la barra actualizado (${d})`);
    }
  }
  const marca = join(rutas.estado, "icono-escritorio");
  if (!existsSync(marca)) {
    const dir = (await x("xdg-user-dir", ["DESKTOP"])).salida.trim() || join(rutas.home, "Desktop");
    mkdirSync(dir, { recursive: true });
    const f = join(dir, "nexos.desktop");
    writeFileSync(f, contenido, { mode: 0o755 });
    chmodSync(f, 0o755);
    // XFCE 4.18+ solo ejecuta lanzadores del escritorio marcados como confiables (checksum en los metadatos de gio).
    const suma = createHash("sha256").update(contenido).digest("hex");
    const g = await x("gio", ["set", "-t", "string", f, "metadata::xfce-exe-checksum", suma]);
    writeFileSync(marca, new Date().toISOString());
    notas.push(g.codigo === 0 ? "ícono de NexOS en el escritorio" : `ícono en el escritorio sin marca de confianza: ${g.error.trim()}`);
  }
  return notas;
}

/** Lanzador "NexOS" en la barra de XFCE, por si la ventana se cerró. Se arma con xfconf (sin diálogos). */
async function agregarLanzador(): Promise<string> {
  const escritorio = ESCRITORIO_SISTEMA;
  if (!existsSync(escritorio)) throw new Error("no está nexos-panel.desktop");
  const enteros = (t: string) => t.split("\n").map((l) => l.trim()).filter((l) => /^\d+$/.test(l)).map(Number);
  let panel = "/panels/panel-2/plugin-ids";
  let ids = enteros((await x("xfconf-query", ["-c", "xfce4-panel", "-p", panel])).salida);
  if (!ids.length) { panel = "/panels/panel-1/plugin-ids"; ids = enteros((await x("xfconf-query", ["-c", "xfce4-panel", "-p", panel])).salida); }
  if (!ids.length) throw new Error("no encontré la barra de XFCE");
  const plugins = (await x("xfconf-query", ["-c", "xfce4-panel", "-l", "-v"])).salida.split("\n");
  const usados = plugins.map((l) => /^\/plugins\/plugin-(\d+)\s/.exec(l)?.[1]).filter(Boolean).map(Number);
  const lanzadores = new Set(plugins.map((l) => /^\/plugins\/plugin-(\d+)\s+launcher\s*$/.exec(l)?.[1]).filter(Boolean).map(Number));
  const nuevo = Math.max(0, ...usados, ...ids) + 1;
  const dir = join(rutas.home, ".config", "xfce4", "panel", `launcher-${nuevo}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "nexos-panel.desktop"), readFileSync(escritorio));
  const q = (args: string[]) => x("xfconf-query", ["-c", "xfce4-panel", ...args]);
  await q(["-p", `/plugins/plugin-${nuevo}`, "-n", "-t", "string", "-s", "launcher"]);
  await q(["-p", `/plugins/plugin-${nuevo}/items`, "-n", "-a", "-t", "string", "-s", "nexos-panel.desktop"]);
  // Después del último lanzador de la barra (o al final).
  let pos = ids.length;
  for (let i = ids.length - 1; i >= 0; i--) if (lanzadores.has(ids[i])) { pos = i + 1; break; }
  const nuevos = [...ids.slice(0, pos), nuevo, ...ids.slice(pos)];
  const r = await q(["-p", panel, "-a", ...nuevos.flatMap((n) => ["-t", "int", "-s", String(n)])]);
  if (r.codigo !== 0) throw new Error(`xfconf: ${r.error.trim()}`);
  await x("xfce4-panel", ["-r"]);
  return `lanzador agregado a la barra de XFCE (plugin-${nuevo})`;
}

export function cerrarVentana(): void {
  cerrando = true;
  idEnMemoria = null;
  if (hijo?.pid) { try { process.kill(-hijo.pid, "SIGTERM"); } catch { /* ya cerrada */ } }
}
