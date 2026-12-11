// Micrófono grabado por el servidor con ALSA (arecord). Se activa con nexos.microfono = "servidor"; si no, la ventana
// graba con MediaRecorder como siempre.
// VirtualBox (probado el 8-dic-2026): el micrófono del Windows entra por la "Line In" del HDA emulado. Si la entrada
// ALSA "Input Source" queda en "Mic" (PipeWire la pone así al elegir el puerto), todo se graba en silencio; con "Line"
// graban bien arecord y pw-record. Por eso, con nexos.microfonoEntrada = "Line", se fija antes de cada grabación.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { sistema } from "./config.ts";
import { transcribir } from "./voz.ts";
import { entornoX } from "./herramientas.ts";

const TASA = 16000;
type Emitir = (e: { tipo: string; [k: string]: unknown }) => void;

let proc: ChildProcess | null = null;
let trozos: Buffer[] = [];
let emitir: Emitir = () => {};
let automatico = false;
let inicio = 0;
let ultimaVoz = 0;
let huboVoz = false;
let piso = 0;
let ultimoNivel = 0;
let errorArecord = "";
let fin: Promise<number> | null = null;
let cortePorSilencio: ((motivo: string) => void) | null = null;

/** Fija la entrada de captura de la placa (VirtualBox: "Line"). Sin configurar, no toca nada. */
export async function ajustarEntrada(): Promise<void> {
  const valor = sistema.microfonoEntrada;
  if (!valor) return;
  await new Promise<void>((ok) => {
    const p = spawn("amixer", ["-q", "-c", "0", "sset", "Input Source,0", valor], { stdio: "ignore" });
    p.on("close", () => ok());
    p.on("error", () => ok());
  });
}

/** VirtualBox crea el stream de captura del Windows recién en la primera apertura (asíncrono) y esa primera vez no
 *  llegan datos: se abre una vez al arrancar la sesión para que la primera grabación del usuario ya funcione. */
export async function calentar(): Promise<void> {
  if (!sistema.microfonoEntrada || proc) return;
  await new Promise<void>((ok) => {
    const p = spawn("arecord", ["-q", "-D", sistema.microfonoDispositivo || "plughw:0,0", "-f", "S16_LE", "-r", String(TASA), "-c", "1", "-d", "2", "-t", "raw"], { stdio: ["ignore", "ignore", "ignore"] });
    p.on("close", () => ok());
    p.on("error", () => ok());
  });
}

export function modoMicrofono(): "servidor" | "navegador" {
  return sistema.microfono === "servidor" ? "servidor" : "navegador";
}

export function grabando(): boolean {
  return proc !== null;
}

function rms(b: Buffer): number {
  let s = 0;
  const n = Math.floor(b.length / 2);
  for (let i = 0; i < n; i++) { const v = b.readInt16LE(i * 2); s += v * v; }
  return n ? Math.sqrt(s / n) : 0;
}

/** Empieza a grabar. automatico: corta solo tras 2 s de silencio después de hablar (o 6 s sin voz), tope 30 s. */
let primerSonido = false;

export async function iniciar(opciones: { automatico: boolean; emitir: Emitir; alCortar?: (motivo: string) => void }): Promise<{ ok: boolean; error?: string }> {
  if (proc) return { ok: false, error: "ya está grabando" };
  await ajustarEntrada();
  primerSonido = false;
  emitir = opciones.emitir;
  automatico = opciones.automatico;
  cortePorSilencio = opciones.alCortar ?? null;
  trozos = [];
  inicio = Date.now();
  ultimaVoz = 0;
  huboVoz = false;
  piso = 0;
  errorArecord = "";
  const dispositivo = sistema.microfonoDispositivo || "plughw:0,0";
  const p = spawn("arecord", ["-q", "-D", dispositivo, "-f", "S16_LE", "-r", String(TASA), "-c", "1", "-t", "raw", "-d", "31"], { env: entornoX(), stdio: ["ignore", "pipe", "pipe"] });
  proc = p;
  fin = new Promise((ok) => p.on("close", (c) => { if (proc === p) proc = null; ok(c ?? 0); }));
  p.stderr?.on("data", (d: Buffer) => { errorArecord += d.toString(); });
  p.on("error", (e) => { errorArecord += String(e); });
  p.stdout?.on("data", (d: Buffer) => {
    trozos.push(d);
    const nivel = rms(d);
    // VirtualBox tarda hasta ~0,8 s en entregar señal: la ventana dice "Hablá" recién cuando llega el primer sonido.
    if (!primerSonido && nivel > 30) { primerSonido = true; emitir({ tipo: "microfono", estado: "sonido" }); }
    const ahora = Date.now();
    const t = ahora - inicio;
    if (t < 400) piso = Math.max(piso, nivel); // ruido de fondo de los primeros 400 ms
    const umbral = Math.max(700, piso * 2.5);
    if (t > 400 && nivel > umbral) { huboVoz = true; ultimaVoz = ahora; }
    if (ahora - ultimoNivel > 100) { ultimoNivel = ahora; emitir({ tipo: "microfono", estado: "nivel", nivel: Math.min(1, nivel / 8000) }); }
    if (automatico && cortePorSilencio) {
      if ((huboVoz && ahora - ultimaVoz > 2000) || (!huboVoz && t > 6000) || t > 30_000) {
        const f = cortePorSilencio;
        cortePorSilencio = null;
        f(huboVoz ? "silencio" : "sin_voz");
      }
    }
  });
  return { ok: true };
}

/** Clic corto en el micrófono: la grabación ya empezada pasa a cortarse sola por silencio. */
export function pasarAAutomatico(alCortar: (motivo: string) => void): boolean {
  if (!proc) return false;
  automatico = true;
  cortePorSilencio = alCortar;
  return true;
}

/** Termina la grabación; si no se descarta, transcribe con whisper.cpp. */
export async function terminar(descartar = false): Promise<{ texto?: string; segundos?: number; error?: string }> {
  const p = proc;
  cortePorSilencio = null;
  if (p) { try { p.kill("SIGINT"); } catch { /* ya terminó */ } }
  const codigo = fin ? await fin : 0;
  proc = null;
  const pcm = Buffer.concat(trozos);
  trozos = [];
  if (descartar) return { texto: "" };
  if (pcm.length < TASA * 2 * 0.3) {
    return { error: errorArecord.trim() ? `No se pudo grabar: ${errorArecord.trim().slice(0, 200)}` : `No se escuchó nada (código ${codigo}).` };
  }
  // Cabecera WAV (PCM 16 bits, mono, 16 kHz) para pasarlo a whisper.cpp.
  const cab = Buffer.alloc(44);
  cab.write("RIFF", 0); cab.writeUInt32LE(36 + pcm.length, 4); cab.write("WAVE", 8);
  cab.write("fmt ", 12); cab.writeUInt32LE(16, 16); cab.writeUInt16LE(1, 20); cab.writeUInt16LE(1, 22);
  cab.writeUInt32LE(TASA, 24); cab.writeUInt32LE(TASA * 2, 28); cab.writeUInt16LE(2, 32); cab.writeUInt16LE(16, 34);
  cab.write("data", 36); cab.writeUInt32LE(pcm.length, 40);
  try {
    return await transcribir(Buffer.concat([cab, pcm]));
  } catch (e) {
    return { error: String((e as Error).message ?? e) };
  }
}
