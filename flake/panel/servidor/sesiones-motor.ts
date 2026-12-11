// Iniciar sesión en un motor sin terminal (M3 de la auditoría del 9-dic; formato de la sesión 51 del núcleo, 10-dic). El
// panel corre el inicio de sesión OFICIAL del motor en segundo plano, en una seudoterminal (nexos-pty), afuera de la jaula
// (el panel sabe dónde vive cada cuenta): `claude auth login` y el código de dispositivo de Codex. Lee el enlace, el código
// para mostrar (Codex) y si pide pegar un código (Claude), y le escribe a la seudoterminal el que pega la persona. Nunca
// devuelve el token, nunca abre una terminal y el código pegado no se guarda en ningún archivo ni en el registro. Una
// sesión abierta vence a los 10 minutos; cancelar cierra la seudoterminal.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { join } from "node:path";
import { homedir } from "node:os";
import { errorCorto } from "./capacidades-ordenes.ts";

export type EstadoSesion = "esperando_navegador" | "esperando_codigo" | "lista" | "fallo" | "cancelada";
export type RespuestaSesion = { estado: EstadoSesion; enlace?: string; codigo_usuario?: string; pide_codigo: boolean; error?: string };
export type MotorSesion = "claude" | "codex";

export const VENCE_MS = 10 * 60_000;
/** Lo terminado se recuerda un rato para que el núcleo o la isla lean cómo terminó. */
const RECORDAR_MS = 10 * 60_000;
const MAX_SALIDA = 64 * 1024;
export const MAX_CODIGO = 512;

const BIN = () => process.env.NEXOS_BIN ?? "/run/current-system/sw/bin";

/** El inicio de sesión oficial de cada motor. Codex con el código de dispositivo (sin servidor local ni navegador del
 *  equipo: la persona abre el enlace y escribe el código). */
export function comandoDe(motor: MotorSesion): string[] {
  return motor === "claude" ? [join(BIN(), "claude"), "auth", "login"] : [join(BIN(), "codex"), "login", "--device-auth"];
}

/** Los enlaces que se aceptan de cada motor: https y del fabricante. Otro enlace en la salida no se muestra. */
const HOSTS: Record<MotorSesion, RegExp> = {
  claude: /^(claude\.ai|claude\.com|([a-z0-9-]+\.)*anthropic\.com|([a-z0-9-]+\.)*claude\.com)$/,
  codex: /^(([a-z0-9-]+\.)*openai\.com|chatgpt\.com)$/,
};

/** La salida de la seudoterminal sin los códigos de la terminal (colores, cursor, hipervínculos OSC 8). */
export function sinEscapes(t: string): string {
  return t
    .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-Z\\-_]/g, "")
    .replace(/\r\n?/g, "\n");
}

/** Lo que dice la salida hasta ahora: el enlace (https, del fabricante), el código para mostrar y si pide pegar uno. */
export function leerSalida(motor: MotorSesion, crudo: string): { enlace?: string; codigo_usuario?: string; pide_codigo: boolean } {
  const t = sinEscapes(crudo);
  let enlace: string | undefined;
  for (const m of t.matchAll(/https:\/\/[^\s"'<>\x00-\x1f]+/g)) {
    const u = m[0].replace(/[.,;)]+$/, "");
    try {
      const url = new URL(u);
      if (url.protocol === "https:" && HOSTS[motor].test(url.hostname) && u.length <= 2048) { enlace = u; break; }
    } catch { /* no es un enlace */ }
  }
  const r: { enlace?: string; codigo_usuario?: string; pide_codigo: boolean } = { pide_codigo: motor === "claude" && /paste code/i.test(t) };
  if (enlace) r.enlace = enlace;
  if (motor === "codex") {
    // "Enter this one-time code" y en el renglón siguiente el código (grupos de letras y números con guion).
    const m = /one-time code[^\n]*\n\s*([A-Z0-9]{4,6}(?:-[A-Z0-9]{4,6})+)\b/i.exec(t) ?? /\b([A-Z0-9]{4,5}-[A-Z0-9]{4,6})\b/.exec(t);
    if (m) r.codigo_usuario = m[1].toUpperCase();
  }
  return r;
}

type Sesion = {
  motor: MotorSesion; estado: EstadoSesion; salida: string; hijo?: ChildProcess; error?: string;
  /** Lo que pegó la persona, solo en memoria y solo mientras corre (para sacarlo de la salida si el motor lo repite). */
  pegado?: string; reloj?: ReturnType<typeof setTimeout>; olvido?: ReturnType<typeof setTimeout>;
};

/** Las sesiones abiertas, una por conexión. `lanzar` (pruebas): otro programa en lugar de nexos-pty y el motor. */
export function crearSesiones(o: {
  lanzar?: (motor: MotorSesion) => ChildProcess;
  /** Al terminar (lista, fallo o cancelada): el panel vuelve a mirar el motor y reescribe conexiones.json. */
  alTerminar?: (conexion: string, motor: MotorSesion, estado: EstadoSesion) => void;
  venceMs?: number;
  /** El entorno del inicio de sesión (la pantalla, para que Claude abra el navegador por su cuenta). */
  entorno?: () => Record<string, string>;
} = {}) {
  const sesiones = new Map<string, Sesion>();
  const lanzar = o.lanzar ?? ((motor: MotorSesion) => spawn(join(BIN(), "nexos-pty"), comandoDe(motor), {
    cwd: homedir(), stdio: ["pipe", "pipe", "pipe"], detached: true,
    env: { PATH: `${BIN()}:/run/wrappers/bin`, HOME: homedir(), LANG: process.env.LANG ?? "C.UTF-8", USER: process.env.USER ?? "", TERM: "xterm-256color", ...(o.entorno?.() ?? {}) },
  }));

  const respuesta = (s: Sesion): RespuestaSesion => {
    const leido = s.estado === "esperando_navegador" || s.estado === "esperando_codigo" ? leerSalida(s.motor, s.salida) : { pide_codigo: false };
    const r: RespuestaSesion = { estado: s.estado, pide_codigo: s.estado === "esperando_codigo" };
    if ("enlace" in leido && leido.enlace) r.enlace = leido.enlace;
    if ("codigo_usuario" in leido && leido.codigo_usuario) r.codigo_usuario = leido.codigo_usuario;
    if (s.error) r.error = s.error;
    return r;
  };

  const terminar = (conexion: string, s: Sesion, estado: EstadoSesion, error?: string) => {
    if (s.estado === "lista" || s.estado === "fallo" || s.estado === "cancelada") return;
    s.estado = estado;
    if (error) s.error = errorCorto(error).slice(0, 160);
    if (s.reloj) clearTimeout(s.reloj);
    s.pegado = undefined;
    const h = s.hijo;
    s.hijo = undefined;
    if (h && h.exitCode === null && h.signalCode === null) {
      try { h.stdin?.end(); } catch { /* ya cerrado */ }
      try { process.kill(-(h.pid ?? 0), "SIGTERM"); } catch { try { h.kill("SIGTERM"); } catch { /* ya salió */ } }
    }
    s.olvido = setTimeout(() => { if (sesiones.get(conexion) === s) sesiones.delete(conexion); }, RECORDAR_MS);
    s.olvido.unref?.();
    try { o.alTerminar?.(conexion, s.motor, estado); } catch { /* que no trabe */ }
  };

  function iniciar(conexion: string, motor: MotorSesion): RespuestaSesion {
    const vieja = sesiones.get(conexion);
    if (vieja) { terminar(conexion, vieja, "cancelada"); if (vieja.olvido) clearTimeout(vieja.olvido); sesiones.delete(conexion); }
    const s: Sesion = { motor, estado: "esperando_navegador", salida: "" };
    sesiones.set(conexion, s);
    let h: ChildProcess;
    try { h = lanzar(motor); } catch (e) { terminar(conexion, s, "fallo", `no arrancó el inicio de sesión: ${String((e as Error).message ?? e)}`); return respuesta(s); }
    s.hijo = h;
    const leer = (d: Buffer) => {
      if (s.hijo !== h) return;
      let t = d.toString("utf8");
      if (s.pegado) t = t.split(s.pegado).join("…");
      s.salida = (s.salida + t).slice(-MAX_SALIDA);
      if (s.estado === "esperando_navegador" && leerSalida(motor, s.salida).pide_codigo) s.estado = "esperando_codigo";
    };
    h.stdout?.on("data", leer);
    h.stderr?.on("data", leer);
    h.on("error", (e) => terminar(conexion, s, "fallo", `no arrancó el inicio de sesión: ${e.message}`));
    h.on("exit", (codigo) => {
      if (s.hijo !== h) return;
      if (codigo === 0) { terminar(conexion, s, "lista"); return; }
      // El último renglón con texto (sin lo pegado): el motor dice por qué no.
      const ultimo = sinEscapes(s.salida).split("\n").map((l) => l.trim()).filter((l) => l && !/^paste code/i.test(l)).pop() ?? "";
      terminar(conexion, s, "fallo", ultimo || `terminó con código ${codigo}`);
    });
    s.reloj = setTimeout(() => terminar(conexion, s, "fallo", "venció: pasaron 10 minutos sin terminar el inicio de sesión"), o.venceMs ?? VENCE_MS);
    s.reloj.unref?.();
    return respuesta(s);
  }

  function estado(conexion: string): RespuestaSesion | null {
    const s = sesiones.get(conexion);
    return s ? respuesta(s) : null;
  }

  /** El código que pegó la persona: a la seudoterminal y nada más. Solo si el motor lo pide. */
  function codigo(conexion: string, texto: string): RespuestaSesion | null {
    const s = sesiones.get(conexion);
    if (!s) return null;
    const c = String(texto ?? "").trim();
    if (s.estado !== "esperando_codigo" || !s.hijo) return { ...respuesta(s), ...(s.estado === "esperando_navegador" ? { error: "este inicio de sesión no pide un código" } : {}) };
    if (!c || c.length > MAX_CODIGO || /[\u0000-\u001f\u007f]/.test(c)) return { ...respuesta(s), error: "el código no tiene la forma de un código" };
    s.pegado = c;
    try { s.hijo.stdin?.write(`${c}\r`); } catch { terminar(conexion, s, "fallo", "el inicio de sesión ya no está abierto"); }
    return respuesta(s);
  }

  function cancelar(conexion: string): RespuestaSesion | null {
    const s = sesiones.get(conexion);
    if (!s) return null;
    terminar(conexion, s, "cancelada");
    return respuesta(s);
  }

  return { iniciar, estado, codigo, cancelar, parar: () => { for (const [c, s] of sesiones) terminar(c, s, "cancelada"); } };
}
export type Sesiones = ReturnType<typeof crearSesiones>;
