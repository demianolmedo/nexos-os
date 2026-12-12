// "Ajustes de NexOS" (docs/ecosistema-isla-agentes-spec.md, sección 4b, criterios 20 a 28): lo que se configura una vez
// sale de "Más" de la isla a una ventana propia; en "Más" quedan tres interruptores. Acá lo que no depende del servidor
// HTTP, aparte para probarlo solo (pruebas/ajustes.test.ts): el último valor prendido de cada interruptor, la
// sensibilidad de la escucha, los dispositivos de sonido del sistema, el estado de la cancelación de eco, la prueba del
// micrófono y "prender" el micrófono o la cámara con la tarjeta de la persona.
import { readFileSync, writeFileSync, mkdirSync, existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { correr } from "./util.ts";
import { rutas } from "./config.ts";

// ---------- Los tres interruptores de "Más" ----------

/** Escucha "Hola Nexo", responder hablando y gestos: en "Más" son un interruptor; en Ajustes, sus tres valores. */
export type Interruptor = "escucha" | "gestos" | "hablar";
export const APAGADO: Record<Interruptor, string> = { escucha: "apagada", gestos: "apagados", hablar: "nunca" };
const DE_FABRICA: Record<Interruptor, string> = { escucha: "automatica", gestos: "automatico", hablar: "si_hable" };
const PRENDIDOS: Record<Interruptor, string[]> = { escucha: ["automatica", "siempre"], gestos: ["automatico", "siempre"], hablar: ["si_hable", "siempre"] };
/** Lo que manda el interruptor de "Más" al prender: el servidor lo cambia por el último valor prendido. */
export const AL_PRENDER: Record<Interruptor, string> = { escucha: "prendida", gestos: "prendidos", hablar: "prendido" };

const archivoUltimos = () => join(rutas.home, ".config", "nexos", "ultimos.json");

function leerUltimos(): Record<string, string> {
  try { return JSON.parse(readFileSync(archivoUltimos(), "utf8")) as Record<string, string>; } catch { return {}; }
}

/** Cada vez que un interruptor queda en un valor prendido, se anota: apagarlo y prenderlo en "Más" vuelve a ese valor
 *  (si la persona eligió "Siempre" en Ajustes, el interruptor no lo pisa con "Automática"). */
export function recordarPrendido(que: Interruptor, valor: string): void {
  if (!PRENDIDOS[que].includes(valor)) return;
  const u = leerUltimos();
  if (u[que] === valor) return;
  u[que] = valor;
  try {
    mkdirSync(join(rutas.home, ".config", "nexos"), { recursive: true });
    writeFileSync(archivoUltimos(), JSON.stringify(u) + "\n");
  } catch { /* sin carpeta: vuelve el de fábrica */ }
}

/** El valor que toma un interruptor al prenderlo: el último prendido, o el de fábrica. */
export function valorAlPrender(que: Interruptor): string {
  const v = leerUltimos()[que];
  return PRENDIDOS[que].includes(v) ? v : DE_FABRICA[que];
}

/** "prendida" (o "prendidos", "prendido") se cambia por el último valor prendido; lo demás queda igual. */
export function resolverPrendido(que: Interruptor, valor: string): string {
  return valor === AL_PRENDER[que] ? valorAlPrender(que) : valor;
}

// ---------- Sensibilidad de la escucha (la lee nexos-oido: ~/.config/nexos/oido-sensibilidad) ----------

export const SENSIBILIDADES = ["baja", "normal", "alta"] as const;
const archivoSensibilidad = () => join(rutas.home, ".config", "nexos", "oido-sensibilidad");

export function leerSensibilidad(): string {
  try {
    const v = readFileSync(archivoSensibilidad(), "utf8").trim();
    return (SENSIBILIDADES as readonly string[]).includes(v) ? v : "normal";
  } catch { return "normal"; }
}

export function guardarSensibilidad(v: string): boolean {
  if (!(SENSIBILIDADES as readonly string[]).includes(v)) return false;
  mkdirSync(join(rutas.home, ".config", "nexos"), { recursive: true });
  writeFileSync(archivoSensibilidad(), v + "\n");
  return true;
}

// ---------- Sonido del sistema: NexOS usa lo que esté elegido ahí ----------

/** El nombre del micrófono y de la salida por defecto (wpctl inspect). Se pide cada vez: si la persona cambia el
 *  micrófono en el sonido del sistema, Ajustes muestra el nuevo en la próxima lectura, sin reiniciar nada. */
export async function dispositivos(): Promise<{ entrada: string; salida: string }> {
  const nombre = async (nodo: string) => {
    const r = await correr("wpctl", ["inspect", nodo], { timeoutMs: 3000 });
    if (r.codigo !== 0) return "";
    const m = /node\.description = "([^"]*)"/.exec(r.salida) ?? /node\.nick = "([^"]*)"/.exec(r.salida) ?? /node\.name = "([^"]*)"/.exec(r.salida);
    return (m?.[1] ?? "").slice(0, 80);
  };
  const [entrada, salida] = await Promise.all([nombre("@DEFAULT_AUDIO_SOURCE@"), nombre("@DEFAULT_AUDIO_SINK@")]);
  return { entrada: entrada || "Ninguno", salida: salida || "Ninguna" };
}

/** Qué pestaña del sonido del sistema (pavucontrol) abre "Cambiar": 4 = entrada, 3 = salida. */
export function pestanaSonido(que: unknown): string {
  return que === "salida" ? "3" : "4";
}

// ---------- La cancelación de eco: sin interruptor, solo su estado (criterio 26) ----------

/** Si la cancelación de eco está activa y, si no, por qué. Va atada a la escucha (oido.nix: nexos-oido-eco existe solo
 *  mientras corre nexos-oido) y nexos-oido dice "sin_eco" cuando no la pudo usar. */
export function estadoEco(escucha: { preferencia: string; estado: string }): { activa: boolean; texto: string } {
  if (escucha.preferencia === "apagada") return { activa: false, texto: "No está activa porque la escucha está apagada. Se prende sola con la escucha." };
  switch (escucha.estado) {
    case "escuchando": case "grabando": case "transcribiendo":
      return { activa: true, texto: "Activa. Se maneja sola: ayuda a oírte con música en este equipo." };
    case "sin_eco":
      return { activa: false, texto: "No está activa: no pudo arrancar y la escucha usa el micrófono directo. Lo vuelve a intentar sola." };
    case "pausa": case "bateria": case "bloqueada": case "silenciado":
      return { activa: false, texto: "En pausa, junto con la escucha." };
    case "error":
      return { activa: false, texto: "No está activa: no hay micrófono." };
    default:
      return { activa: false, texto: "Arranca con la escucha." };
  }
}

// ---------- "Probar el micrófono" (criterio 24): dice si oyó la frase, sin guardar audio ----------

let probando = false;

/** Corre el detector de verdad (`nexos-oido --probar-mic`, que no manda nada al panel ni escribe audio: el audio vive en
 *  memoria) durante `segundos` y dice si oyó "Hola Nexo". Si la escucha está prendida, la pausa mientras dura, para
 *  que la frase de prueba no se tome como un pedido, y la deja como estaba. */
export async function probarMicrofono(o: { segundos?: number; escuchaActiva: boolean; esperaPausaMs?: number }): Promise<{ ok: boolean; oyo: boolean; texto: string }> {
  if (probando) return { ok: false, oyo: false, texto: "Ya hay una prueba en curso." };
  probando = true;
  const segundos = Math.min(20, Math.max(3, Math.round(o.segundos ?? 10)));
  const pausa = join(rutas.estado, "oido-pausa");
  const pauso = o.escuchaActiva && !existsSync(pausa);
  try {
    if (pauso) {
      mkdirSync(rutas.estado, { recursive: true });
      writeFileSync(pausa, `${new Date().toISOString()} prueba del micrófono\n`);
      // nexos-oido mira la pausa cada medio segundo y suelta el micrófono.
      await new Promise((r) => setTimeout(r, o.esperaPausaMs ?? 800));
    }
    const r = await correr("nexos-oido", ["--probar-mic", String(segundos)], { timeoutMs: (segundos + 15) * 1000 });
    const m = /detecciones:\s*(\d+)/.exec(r.salida);
    if (r.codigo !== 0 || !m) return { ok: false, oyo: false, texto: "No se pudo abrir el micrófono para la prueba." };
    const oyo = Number(m[1]) > 0;
    return { ok: true, oyo, texto: oyo ? "Te oí: la frase llegó bien." : "No oí la frase. Prueba más cerca del equipo o sube la sensibilidad." };
  } finally {
    if (pauso) { try { unlinkSync(pausa); } catch { /* ya no estaba */ } }
    probando = false;
  }
}

// ---------- "Nexo, prende la cámara" (criterio 27): apagar lo pide cualquiera; prender lo confirma la persona ----------

export const TARJETAS_PRENDER = {
  escucha: { accion: "Prender la escucha «Hola Nexo»", detalle: "Un pedido quiere prender el micrófono para oír «Hola Nexo». La frase y tu voz se procesan en este equipo." },
  camara: { accion: "Prender la cámara para los gestos", detalle: "Un pedido quiere prender la cámara para los gestos. Mira solo tu mano; ninguna imagen se guarda ni sale del equipo." },
} as const;

/** Prender la escucha o la cámara desde un pedido (herramienta o orden directa): una tarjeta con el botón "Prender" en
 *  la isla. Solo con el sí de la persona se aplica. Sin un pedido en curso no hay a quién preguntarle: no se prende. */
export async function prenderConPermiso(que: "escucha" | "camara", d: {
  pedido: string | null;
  confirmar: (pedido: string, accion: string, detalle: string, op: { si: string; no: string }) => Promise<boolean>;
  aplicar: () => Promise<string>;
}): Promise<{ ok: boolean; permitido: boolean; texto: string }> {
  const t = TARJETAS_PRENDER[que];
  if (!d.pedido) return { ok: false, permitido: false, texto: `No hay un pedido en curso: ${que === "camara" ? "la cámara" : "la escucha"} la prende la persona desde la isla, en Más.` };
  const si = await d.confirmar(d.pedido, t.accion, t.detalle, { si: "Prender", no: "Ahora no" });
  if (!si) return { ok: true, permitido: false, texto: `No se prendió: ${que === "camara" ? "la cámara" : "la escucha"} sigue como estaba.` };
  return { ok: true, permitido: true, texto: await d.aplicar() };
}

// ---------- Bloqueo de pantalla (Apariencia): lo que la persona elige va a xfconf y manda sobre lo de fábrica ----------
// De fábrica (panel.nix, nexos.bloqueoPantalla) son valores por defecto del sistema para xfconf; lo que se escribe acá va al
// canal de la persona, así que gana. El salvapantallas de XFCE bloquea al activarse (lock/saver-activation/delay en 0) y el
// apagado de la pantalla del gestor de energía también lo activa: los dos van con los mismos minutos, si no la pantalla se
// bloquearía antes de lo elegido.

export type Bloqueo = { activo: boolean; minutos: number };
/** Los minutos que se ofrecen (el servidor acepta de 1 a 120). */
export const MINUTOS_BLOQUEO = [1, 2, 5, 10, 15, 30, 60];
type CorrerX = (cmd: string, args: string[]) => Promise<{ codigo: number; salida: string; error?: string }>;
const xfconf: CorrerX = (cmd, args) => correr(cmd, args, { timeoutMs: 5000 });
const SALVA = "xfce4-screensaver";
const ENERGIA = "xfce4-power-manager";

let bloqueoLeido: { t: number; b: Bloqueo | null } | null = null;

/** Lo que hay de verdad en xfconf (no lo de fábrica): prendido si el salvapantallas y el bloqueo lo están. null si no se
 *  pudo leer (sin sesión de XFCE). Se guarda 5 s: Ajustes relee cada 3 s. */
export async function leerBloqueo(c: CorrerX = xfconf, ahora = Date.now()): Promise<Bloqueo | null> {
  if (c === xfconf && bloqueoLeido && ahora - bloqueoLeido.t < 5000) return bloqueoLeido.b;
  const prop = async (canal: string, p: string) => { const r = await c("xfconf-query", ["-c", canal, "-p", p]); return r.codigo === 0 ? r.salida.trim() : null; };
  const [lock, saver, demora] = await Promise.all([prop(SALVA, "/lock/enabled"), prop(SALVA, "/saver/enabled"), prop(SALVA, "/saver/idle-activation/delay")]);
  const n = Number(demora);
  const b = lock === null && saver === null ? null : { activo: lock === "true" && saver !== "false", minutos: Number.isInteger(n) && n >= 1 && n <= 120 ? n : 10 };
  if (c === xfconf) bloqueoLeido = { t: ahora, b };
  return b;
}

/** Escribe el bloqueo elegido. Prendido: salvapantallas y bloqueo a los N minutos, la pantalla se apaga a los mismos N
 *  (enchufada y con batería) y al suspender pide la contraseña. Apagado: ni salvapantallas ni bloqueo, tampoco al suspender
 *  (el apagado de la pantalla queda como estaba). Devuelve lo que quedó leído de nuevo. */
export async function guardarBloqueo(pedido: { activo?: unknown; minutos?: unknown }, c: CorrerX = xfconf): Promise<{ ok: boolean; error?: string; bloqueo?: Bloqueo | null }> {
  if (typeof pedido.activo !== "boolean") return { ok: false, error: "activo: true o false" };
  const minutos = Number(pedido.minutos);
  if (!Number.isInteger(minutos) || minutos < 1 || minutos > 120) return { ok: false, error: "minutos: un entero de 1 a 120" };
  const b = String(pedido.activo);
  const cambios: Array<[string, string, "bool" | "int", string]> = [
    [SALVA, "/saver/idle-activation/delay", "int", String(minutos)],
    [SALVA, "/saver/enabled", "bool", b],
    [SALVA, "/lock/enabled", "bool", b],
    [ENERGIA, "/xfce4-power-manager/lock-screen-suspend-hibernate", "bool", b],
    ...(pedido.activo ? [
      [ENERGIA, "/xfce4-power-manager/dpms-enabled", "bool", "true"],
      [ENERGIA, "/xfce4-power-manager/blank-on-ac", "int", String(minutos)],
      [ENERGIA, "/xfce4-power-manager/blank-on-battery", "int", String(minutos)],
    ] as Array<[string, string, "bool" | "int", string]> : []),
  ];
  for (const [canal, p, tipo, valor] of cambios) {
    // -n crea la propiedad en el canal de la persona si solo existía la de fábrica (/etc/xdg); si ya estaba, la cambia.
    const r = await c("xfconf-query", ["-c", canal, "-p", p, "-n", "-t", tipo, "-s", valor]);
    if (r.codigo !== 0) { bloqueoLeido = null; return { ok: false, error: `no se pudo guardar (${(r.error || r.salida || "xfconf").trim().slice(0, 120)})` }; }
  }
  bloqueoLeido = null;
  return { ok: true, bloqueo: await leerBloqueo(c) };
}
