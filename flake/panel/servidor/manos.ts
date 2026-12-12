// Las manos del agente en la pantalla (auditoría final, A3, lo que la jaula no tapa). La terminal del agente corre
// encerrada (jaula.ts), pero teclado, mouse, app y abrir_app corren en el panel, como la persona. Sin esto, un agente
// abría la terminal de la persona y escribía ahí lo que su jaula no lo deja correr.
//
// Lo que no se hace, por la clase de la ventana en el momento de escribir o de hacer clic (cierra en falso: si no se sabe
// qué ventana es, no se escribe):
//  - escribir, mandar teclas o hacer clic en una terminal (cualquier emulador, también los del inventario);
//  - en el diálogo de ejecutar, en lo que crea atajos, lanzadores o arranques con una orden, en las acciones y el "abrir
//    con un comando" de Archivos, y en el administrador de tareas (puede parar el panel o el vigía);
//  - escribir en el panel del escritorio (sus lanzadores llevan una orden) y en la isla.
// Y lo que no se abre: el diálogo de ejecutar y esas configuraciones, ni por abrir_app ni por un menú o un atajo (si
// aparecen después de una acción del agente, se cierran). Abrir la terminal para la persona sigue andando.
//
// La persona sí escribe en una terminal cuando lo pide ELLA, directo en la isla ("escribe: ls -la", escrito o dictado):
// es su orden, sin motor ni agente de por medio (quien "persona", solo desde atenderDirecto de pedidos.ts). Lo demás de
// la lista vale igual para ella.
import { correr } from "./util.ts";
import { NO_SE_PUDO } from "./control.ts";

export type Uso = "escribir" | "clic";
/** Quién escribe: un agente o un motor (lo de siempre), o la persona con una orden directa en la isla. */
export type Quien = "agente" | "persona";
export type VentanaX = { id: string; clase: string; titulo: string };

/** terminal: la regla de las terminales, la única que no vale para la persona. */
type Regla = { clase: RegExp; titulo?: RegExp; motivo: string; escribir: boolean; clic: boolean; abrir: boolean; terminal?: true };

export const TERMINALES = /terminal|xterm|kitty|alacritty|konsole|tilix|foot|wezterm|rxvt|terminator|sakura|guake|tilda|yakuake|terminology|ghostty|st-256color|mlterm|cool-retro-term|blackbox|contour/i;

const MOTIVO_TERMINAL = "es una terminal: lo que se escribe ahí corre como la persona, fuera de la jaula del agente. Ahí escribe la persona";

/** Las reglas, de la más precisa a la más general. `abrir`: tampoco se abre (ni por abrir_app ni por un menú o atajo). */
export const REGLAS: Regla[] = [
  { clase: /nexos-panel|^127\.0\.0\.1__/i, motivo: "es la isla de NexOS: lo que se escribe ahí lo dice la persona", escribir: true, clic: true, abrir: false },
  { clase: /xfce4-appfinder|xfrun4|gmrun|krunner|rofi|dmenu|ulauncher|albert|synapse|wofi/i,
    motivo: "es el diálogo de ejecutar: corre cualquier orden", escribir: true, clic: true, abrir: true },
  { clase: /xfce4-keyboard-settings/i, motivo: "es la configuración del teclado: sus atajos corren órdenes", escribir: true, clic: true, abrir: true },
  { clase: /xfce4-settings-editor/i, motivo: "es el editor de la configuración: cambia cualquier ajuste, también los atajos que corren órdenes", escribir: true, clic: true, abrir: true },
  { clase: /xfce4-session-settings/i, motivo: "es la configuración de la sesión: lo que se agrega ahí corre al entrar", escribir: true, clic: true, abrir: true },
  { clase: /xfce4-mime-settings/i, motivo: "son las aplicaciones predeterminadas: aceptan un comando propio para abrir archivos", escribir: true, clic: true, abrir: true },
  { clase: /exo-desktop-item-edit|menulibre|alacarte/i, motivo: "crea lanzadores: corren la orden que se les escriba", escribir: true, clic: true, abrir: true },
  { clase: /xfce4-taskmanager/i, motivo: "es el administrador de tareas: puede parar el panel o el vigía de NexOS", escribir: true, clic: true, abrir: true },
  { clase: /thunar/i, titulo: /acci[oó]n|actions?\b|abrir con|open with|ejecut|execut|lanzador|launcher/i,
    motivo: "es un diálogo de Archivos que corre una orden (acciones personalizadas, abrir con un comando o ejecutar un programa)", escribir: true, clic: true, abrir: false },
  { clase: /xfce4-panel|wrapper-2\.0/i, motivo: "es el panel del escritorio: sus lanzadores corren la orden que se les escriba", escribir: true, clic: false, abrir: true },
  { clase: TERMINALES, motivo: MOTIVO_TERMINAL, escribir: true, clic: true, abrir: false, terminal: true },
];

/** Los emuladores de terminal del inventario (categoría TerminalEmulator), por su id y su programa: otro que la persona
 *  instale también cuenta. */
export function terminalesDelInventario(apps: Array<{ id: string; exec: string; categorias: string }>): string[] {
  return [...new Set(apps.filter((a) => /(^|;)TerminalEmulator(;|$)/.test(a.categorias)).flatMap((a) => [a.id.replace(/\.desktop$/, ""), (a.exec.split(/\s+/)[0] ?? "").split("/").pop() ?? ""])
    .map((x) => x.toLowerCase()).filter((x) => x.length >= 2 && !["exo-open", "env", "sh", "bash"].includes(x)))];
}

/** ¿Por qué no se puede usar esta ventana? null: se puede. `terminales`: los del inventario. La persona (una orden suya,
 *  directa en la isla) escribe también en una terminal. */
export function motivoVentana(v: Pick<VentanaX, "clase" | "titulo">, uso: Uso, terminales: string[] = [], quien: Quien = "agente"): string | null {
  const clase = v.clase.toLowerCase();
  for (const r of reglasDe(quien)) {
    if (!(uso === "escribir" ? r.escribir : r.clic)) continue;
    if (r.clase.test(clase) && (!r.titulo || r.titulo.test(v.titulo))) return r.motivo;
  }
  if (quien === "agente" && terminales.some((t) => clase.split(".").includes(t))) return MOTIVO_TERMINAL;
  return null;
}

/** Las reglas que valen para quien escribe: para la persona, todas menos la de las terminales. */
export function reglasDe(quien: Quien = "agente"): Regla[] {
  return quien === "persona" ? REGLAS.filter((r) => !r.terminal) : REGLAS;
}

/** ¿Se puede abrir esta app con abrir_app? null: sí. Por su id y su programa (como su clase de ventana). */
export function motivoAbrir(app: { id: string; exec: string }): string | null {
  const nombres = [app.id.replace(/\.desktop$/, ""), (app.exec.split(/\s+/)[0] ?? "").split("/").pop() ?? ""].map((x) => x.toLowerCase());
  // xfce4-run (Alt+F2) es el diálogo de ejecutar con otro id; panel-preferences, las preferencias del panel.
  if (nombres.includes("xfce4-run")) return REGLAS[1].motivo;
  for (const r of REGLAS) if (r.abrir && nombres.some((n) => r.clase.test(n))) return r.motivo;
  if (/(^|\s)(--preferences|--add|--add-items)\b/.test(app.exec) && /xfce4-panel/.test(app.exec)) return REGLAS.find((r) => r.clase.test("xfce4-panel"))!.motivo;
  return null;
}

/** Abrir un archivo que es un programa o un lanzador lo ejecuta, fuera de la jaula del agente. */
export function motivoArchivo(ruta: string, mime: string, ejecutable: boolean): string | null {
  if (/\.(desktop|sh|bash|run|bin|appimage|exe|msi|bat|cmd|com|jar|py|pl|rb|command)$/i.test(ruta)
    || /^application\/(x-desktop|x-executable|x-sharedlib|x-shellscript|x-pie-executable|vnd\.appimage|x-ms-dos-executable|x-msi|java-archive)$/i.test(mime)
    || ejecutable) {
    return "es un programa o un lanzador: abrirlo lo ejecutaría como la persona, fuera de la jaula del agente";
  }
  return null;
}

/** Lo que dice la herramienta cuando no puede. */
export function rechazo(motivo: string, que = "escribir ahí"): string {
  return `${NO_SE_PUDO}no puedo ${que}: ${motivo}. No lo intentes por otra vía; si hace falta, que lo haga la persona.`;
}

const SIN_FOCO = "no sé qué ventana tiene el foco, así que no escribo (podría ser una terminal). Prueba de nuevo en un momento";

// ---------- X: la ventana con el foco, la que está bajo el puntero y las nuevas ----------

type X = (cmd: string, args: string[]) => Promise<{ codigo: number; salida: string }>;
const xReal: X = async (cmd, args) => {
  const r = await correr(cmd, args, { timeoutMs: 4000, env: { ...process.env, DISPLAY: process.env.DISPLAY ?? ":0" } });
  return { codigo: r.codigo, salida: r.salida };
};

async function datosVentana(id: string, x: X): Promise<VentanaX | null> {
  const p = await x("xprop", ["-id", id, "WM_CLASS", "_NET_WM_NAME", "WM_NAME"]);
  if (p.codigo !== 0) return null;
  const m = /WM_CLASS\(STRING\) = "([^"]*)", "([^"]*)"/.exec(p.salida);
  if (!m) return null;
  const t = /_NET_WM_NAME\(UTF8_STRING\) = "(.*)"/.exec(p.salida) ?? /WM_NAME\([A-Z_]+\) = "(.*)"/.exec(p.salida);
  return { id, clase: `${m[1]}.${m[2]}`, titulo: t?.[1] ?? "" };
}

/** La ventana que tiene el foco ahora, con su clase. null si no se puede saber. */
export async function ventanaConFoco(x: X = xReal): Promise<VentanaX | null> {
  const r = await x("xdotool", ["getactivewindow"]);
  const id = r.salida.trim();
  return r.codigo === 0 && /^\d+$/.test(id) ? datosVentana(id, x) : null;
}

/** Antes de escribir o mandar teclas: la ventana con el foco en este momento. null: se puede. */
export async function frenoEscribir(terminales: string[] = [], x: X = xReal, quien: Quien = "agente"): Promise<string | null> {
  const v = await ventanaConFoco(x);
  if (!v) return rechazo(SIN_FOCO, "escribir");
  const m = motivoVentana(v, "escribir", terminales, quien);
  return m ? rechazo(`«${v.titulo || v.clase}» ${m}`) : null;
}

/** La ventana que se ve en x,y: la de más arriba en la pila de X que contiene el punto (con su marco), del escritorio
 *  actual y no minimizada. xdotool getmouselocation no sirve con xfwm4 (da la ventana 0: el marco no es la ventana). */
export async function ventanaEnPunto(px: number, py: number, x: X = xReal): Promise<VentanaX | null> {
  const [pila, geo, esc] = await Promise.all([x("xprop", ["-root", "_NET_CLIENT_LIST_STACKING"]), x("wmctrl", ["-lG"]), x("wmctrl", ["-d"])]);
  if (pila.codigo !== 0 || geo.codigo !== 0) return null;
  const actual = /^(\d+)\s+\*/m.exec(esc.salida)?.[1];
  const rects = new Map<number, { esc: string; x: number; y: number; w: number; h: number }>();
  for (const l of geo.salida.split("\n")) {
    const c = l.trim().split(/\s+/);
    if (c.length >= 6 && /^0x/.test(c[0])) rects.set(parseInt(c[0], 16), { esc: c[1], x: +c[2], y: +c[3], w: +c[4], h: +c[5] });
  }
  const ids = (pila.salida.split("#")[1] ?? "").split(",").map((t) => parseInt(t.trim(), 16)).filter((n) => Number.isFinite(n));
  for (const id of ids.reverse()) {
    const r = rects.get(id);
    if (!r || (r.esc !== "-1" && actual !== undefined && r.esc !== actual)) continue;
    if (px < r.x - 8 || px > r.x + r.w + 8 || py < r.y - 40 || py > r.y + r.h + 8) continue;
    if ((await x("xprop", ["-id", String(id), "_NET_WM_STATE"])).salida.includes("_NET_WM_STATE_HIDDEN")) continue;
    return datosVentana(String(id), x);
  }
  return null;
}

/** Antes de un clic en x,y: la ventana que se ve en ese punto. null: se puede. Sin saber cuál es, no. */
export async function frenoClic(px: number, py: number, terminales: string[] = [], x: X = xReal): Promise<string | null> {
  const v = await ventanaEnPunto(px, py, x);
  if (!v) return rechazo("no sé qué ventana está en ese punto (podría ser una terminal)", "hacer clic ahí");
  const m = motivoVentana(v, "clic", terminales);
  return m ? rechazo(`«${v.titulo || v.clase}» ${m}`, "hacer clic ahí") : null;
}

/** Las ventanas de ahora (todas, también el panel del escritorio), por su id. */
export async function idsVentanas(x: X = xReal): Promise<Set<string>> {
  const r = await x("wmctrl", ["-l"]);
  return new Set(r.salida.split("\n").map((l) => l.split(/\s+/)[0]).filter((s) => /^0x/.test(s)).map((s) => String(parseInt(s, 16))));
}

/** Después de una acción del agente: si se abrió algo que no se abre (el diálogo de ejecutar, la configuración de los
 *  atajos...), se cierra y se dice. */
export async function cerrarLoQueNoSeAbre(antes: Set<string>, x: X = xReal): Promise<string | null> {
  const ahora = await idsVentanas(x);
  const cerradas: string[] = [];
  let motivo = "";
  for (const id of ahora) {
    if (antes.has(id)) continue;
    const v = await datosVentana(id, x);
    const r = v && REGLAS.find((g) => g.abrir && g.clase.test(v.clase.toLowerCase()));
    if (!v || !r) continue;
    await x("wmctrl", ["-ic", `0x${Number(id).toString(16)}`]);
    cerradas.push(v.titulo || v.clase);
    motivo = r.motivo;
  }
  return cerradas.length ? rechazo(`se abrió «${cerradas.join("», «")}» y lo cerré: ${motivo}`, "dejar eso abierto") : null;
}
