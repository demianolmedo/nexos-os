// Voz local: audio de la ventana -> ffmpeg (WAV mono 16 kHz) -> whisper.cpp en castellano.
import { writeFileSync, existsSync, mkdtempSync, rmSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { correr } from "./util.ts";
import { rutas } from "./config.ts";

let binario: string | null = null;

async function whisperBin(): Promise<string> {
  if (binario) return binario;
  for (const b of ["whisper-cli", "whisper-cpp"]) {
    const r = await correr("sh", ["-c", `command -v ${b}`], { timeoutMs: 5000 });
    if (r.codigo === 0) { binario = r.salida.trim(); return binario; }
  }
  throw new Error("No está whisper.cpp (whisper-cli) en el sistema.");
}

/** Carpeta para el audio mientras se transcribe: en $XDG_RUNTIME_DIR (memoria, tmpfs), nunca en el disco. */
function carpetaTemporal(): string {
  const r = process.env.XDG_RUNTIME_DIR;
  return r && existsSync(join(r, "nexos")) ? join(r, "nexos") : tmpdir();
}

const PROMPT_PEDIDOS = "Pedidos a la computadora, con voseo: abrí, cerrá, bajá, subí, instalá, desinstalá, buscá, creá, borrá, mostrame, el volumen, el gestor de archivos, la terminal.";
/** Para "Hola Nexo" (nexos-oido): el nombre va en el vocabulario. Sin él, whisper small escribe "Nick, so" o "next up"
 *  (prueba en el equipo de prueba, 9-dic); "anexo", "texto" y "sexo" siguen saliendo bien, así que la confirmación no se ablanda. */
export const PROMPT_OIDO = "Nexo, NexOS, abrí, cerrá, bajá, subí, buscá, mostrame, el volumen, el navegador, la terminal, el gestor de archivos.";

export async function transcribir(audio: Buffer, prompt = PROMPT_PEDIDOS): Promise<{ texto: string; segundos: number }> {
  if (!existsSync(rutas.whisper)) throw new Error("El modelo de voz todavía se está bajando (servicio nexos-modelos). Probá en un rato.");
  if (audio.length < 1000) throw new Error("El audio llegó vacío.");
  const dir = mkdtempSync(join(carpetaTemporal(), "voz-"));
  const t0 = Date.now();
  try {
    const entrada = join(dir, "entrada");
    const wav = join(dir, "voz.wav");
    writeFileSync(entrada, audio);
    const f = await correr("ffmpeg", ["-y", "-loglevel", "error", "-i", entrada, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav], { timeoutMs: 60_000 });
    if (f.codigo !== 0) throw new Error(`ffmpeg no pudo leer el audio: ${f.error.trim().slice(0, 300)}`);
    // El prompt orienta a whisper hacia pedidos en castellano rioplatense (voseo: "abrí", "bajá"), que si no confunde.
    // El codificador de whisper procesa 30 s fijos aunque se hayan dicho 3: con --audio-ctx a la medida del audio (50 por
    // segundo, más margen) un pedido de 4 s pasa de 7,6 s a ~2 s en el equipo de prueba, con el mismo texto (prueba del 9-dic).
    const segundos = Math.max(0, (statSync(wav).size - 44) / 32_000);
    const ctx = Math.min(1500, Math.ceil(((segundos + 1.5) * 50) / 32) * 32);
    const w = await correr(await whisperBin(), ["-m", rutas.whisper, "-f", wav, "-l", "es", "-nt", "-np", "-t", "4",
      "-ac", String(ctx), "--prompt", prompt], { timeoutMs: 180_000 });
    if (w.codigo !== 0) throw new Error(`whisper.cpp falló: ${(w.error || w.salida).trim().slice(-300)}`);
    const texto = w.salida.split("\n").map((l) => l.trim()).filter((l) => l && !/^\[.*\]$/.test(l)).join(" ").replace(/\s+/g, " ").trim();
    return { texto, segundos: (Date.now() - t0) / 1000 };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** La voz de NexOS: hoy hay una sola (nexos-modelos baja es_MX-ald-medium). Ajustes de NexOS la muestra con "Oír". */
export function vozDeNexos(): { nombre: string; lista: boolean } {
  return { nombre: "Castellano de México (voz «ald»)", lista: existsSync(join(rutas.datos, "voz", "es_MX-ald-medium.onnx")) };
}

/** Respuesta hablada (opcional): Piper con la voz es_MX-ald-medium. Devuelve un WAV. */
export async function hablar(texto: string): Promise<Buffer> {
  const voz = join(rutas.datos, "voz", "es_MX-ald-medium.onnx");
  if (!existsSync(voz)) throw new Error("La voz todavía se está bajando (servicio nexos-modelos).");
  const limpio = texto.replace(/[`*_#>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 1200);
  if (!limpio) throw new Error("No hay texto para leer.");
  const dir = mkdtempSync(join(carpetaTemporal(), "habla-"));
  try {
    const wav = join(dir, "respuesta.wav");
    const r = await correr("piper", ["-m", voz, "-f", wav], { entrada: limpio, timeoutMs: 120_000 });
    if (r.codigo !== 0 || !existsSync(wav)) throw new Error(`piper falló: ${(r.error || r.salida).trim().slice(-300)}`);
    return readFileSync(wav);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
