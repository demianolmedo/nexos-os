// La ventana que estaba activa antes de la isla (docs/control-de-apps-spec.md, sección 6): "escribí esto" escrito en la
// caja, y cualquier herramienta que actúa sobre la ventana activa (teclado, app), van a esa ventana y no a la isla.
// `xprop -spy` avisa cada cambio de ventana activa (un solo proceso, sin sondeo); se recuerda la última que no es la
// isla. Si el espía no corre, se usa el apilado de X: la ventana normal de más arriba que no sea la isla.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
import { correr, esperar } from "./util.ts";

const TITULO_ISLA = "NexOS Panel";

function env(): NodeJS.ProcessEnv {
  return { ...process.env, DISPLAY: process.env.DISPLAY ?? ":0", XAUTHORITY: process.env.XAUTHORITY ?? join(homedir(), ".Xauthority") };
}

async function x(cmd: string, args: string[], ms = 4000) {
  return correr(cmd, args, { timeoutMs: ms, env: env() });
}

/** "WM_CLASS(STRING) = "inst", "clase"" y el título: ¿es la isla? Clase nexos-panel sin "__" en la instancia (la app de
 *  agentes abre en ese Chromium con instancia "127.0.0.1__abrir"). Más amplia que esLaIsla de ventana.ts, que además deja
 *  afuera la ventana líder de GDK ("chromium"): acá alcanza con que no sea una ventana de la persona. */
export function esClaseIsla(wmClass: string, titulo = ""): boolean {
  if (titulo === TITULO_ISLA) return true;
  const m = /"([^"]*)",\s*"([^"]*)"/.exec(wmClass);
  if (!m) return false;
  return m[2].toLowerCase().includes("nexos-panel") && !m[1].includes("__");
}

const cacheIsla = new Map<number, boolean>();
export async function esIsla(id: number): Promise<boolean> {
  if (cacheIsla.has(id)) return cacheIsla.get(id)!;
  const [c, t] = await Promise.all([x("xprop", ["-id", String(id), "WM_CLASS"]), x("xdotool", ["getwindowname", String(id)])]);
  const r = esClaseIsla(c.salida, t.salida.trim());
  if (cacheIsla.size > 200) cacheIsla.clear();
  cacheIsla.set(id, r);
  return r;
}

/** Los ids de "window id # 0x1a00007" (salida de xprop -root _NET_ACTIVE_WINDOW o _NET_CLIENT_LIST_STACKING). */
export function idsDeXprop(linea: string): number[] {
  return [...linea.matchAll(/0x[0-9a-f]+/gi)].map((m) => parseInt(m[0], 16)).filter((n) => n > 0);
}

let ultimaAjena: number | null = null;
let espia: ChildProcess | null = null;
let reintentos = 0;

/** Arranca el espía de la ventana activa (idempotente). Lo llama la isla al abrirse. */
export function vigilarFoco(): void {
  if (espia || process.env.NEXOS_SIN_ESPIA) return;
  let p: ChildProcess;
  try {
    p = spawn("xprop", ["-spy", "-root", "_NET_ACTIVE_WINDOW"], { env: env(), stdio: ["ignore", "pipe", "ignore"] });
  } catch { return; }
  espia = p;
  let resto = "";
  p.stdout?.on("data", (d: Buffer) => {
    resto += d.toString();
    const lineas = resto.split("\n");
    resto = lineas.pop() ?? "";
    for (const l of lineas) {
      const id = idsDeXprop(l)[0];
      if (id) void esIsla(id).then((isla) => { if (!isla) ultimaAjena = id; });
    }
  });
  p.on("error", () => { /* sin xprop: queda el apilado */ });
  p.on("exit", () => {
    if (espia === p) espia = null;
    if (++reintentos <= 5) setTimeout(vigilarFoco, 5000 * reintentos).unref();
  });
  p.unref();
}

export async function ventanaActiva(): Promise<number | null> {
  const r = await x("xdotool", ["getactivewindow"]);
  const n = parseInt(r.salida.trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Las ventanas de apps (normales o diálogos), de la de más arriba a la de más abajo, sin la isla. */
async function apiladas(): Promise<number[]> {
  const r = await x("xprop", ["-root", "_NET_CLIENT_LIST_STACKING"]);
  const ids = idsDeXprop(r.salida.split("=")[1] ?? "").reverse();
  const res: number[] = [];
  for (const id of ids) {
    if (res.length >= 3) break;
    if (await esIsla(id)) continue;
    const tipo = await x("xprop", ["-id", String(id), "_NET_WM_WINDOW_TYPE"]);
    if (/DESKTOP|DOCK|SPLASH|NOTIFICATION|TOOLTIP|MENU/.test(tipo.salida)) continue;
    res.push(id);
  }
  return res;
}

/** La ventana a la que vuelve lo que se escribe desde la isla: la última activa que no es la isla, si sigue abierta. */
export async function ventanaAnterior(): Promise<number | null> {
  const lista = await x("xprop", ["-root", "_NET_CLIENT_LIST"]);
  const abiertas = new Set(idsDeXprop(lista.salida.split("=")[1] ?? ""));
  if (ultimaAjena && abiertas.has(ultimaAjena)) return ultimaAjena;
  return (await apiladas())[0] ?? null;
}

export type FocoAjeno = { id: number | null; titulo: string; cambio: boolean };

/** Si la ventana activa es la isla (o no hay ninguna), activa la anterior y comprueba que quedó al frente. */
export async function asegurarFocoAjeno(): Promise<FocoAjeno> {
  const activa = await ventanaActiva();
  if (activa && !(await esIsla(activa))) {
    return { id: activa, titulo: (await x("xdotool", ["getwindowname", String(activa)])).salida.trim(), cambio: false };
  }
  const destino = await ventanaAnterior();
  if (!destino) return { id: null, titulo: "", cambio: false };
  await x("xdotool", ["windowactivate", "--sync", String(destino)], 3000);
  for (let i = 0; i < 10; i++) {
    if ((await ventanaActiva()) === destino) break;
    await esperar(80);
  }
  const ok = (await ventanaActiva()) === destino;
  return { id: ok ? destino : null, titulo: (await x("xdotool", ["getwindowname", String(destino)])).salida.trim(), cambio: ok };
}
