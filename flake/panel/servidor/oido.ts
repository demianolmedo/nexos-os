// "Hola Nexo" en el panel (docs/voz-eco-interrupcion-spec.md, partes B y C): lo que no depende del servidor HTTP,
// aparte para poder probarlo solo (pruebas/oido.test.ts).
import { writeFileSync, unlinkSync } from "node:fs";

/** Para comparar textos: minúsculas, sin tildes ni signos, un espacio entre palabras. */
export function normalizar(t: string): string {
  return t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Doble confirmación, como en el puente de la TV: si whisper no oyó "nexo", fue un disparo en falso de Vosk y se
 *  devuelve null (el audio se descarta sin registro). Si lo oyó, devuelve lo dicho después; "" si solo se dijo la frase. */
export function ordenDeNexo(t: string): string | null {
  const m = t.match(/(^|[^\p{L}])(nexo|neso|nekso|nexso|nexus)(?![\p{L}])[\s,.:;!¡?¿-]*/iu);
  if (!m) return null;
  const desde = (m.index ?? 0) + m[0].length;
  const resto = t.slice(desde).replace(/^[\s,.:;!¡?¿-]+/, "").replace(/[\s.]+$/, "").trim();
  if (!resto && (m.index ?? 0) > 20) return null; // "nexo" al final de una frase ajena y nada más: no es para Nexo
  return resto;
}

/** ¿Lo que whisper oyó en la toma es la voz de NexOS? (spec de la voz, 3.3). Sí si está contenido en lo que se estaba
 *  leyendo, comparando sin tildes ni signos; o si el 80 % de sus palabras aparece en ese texto en el mismo orden
 *  (whisper no transcribe palabra por palabra igual: números, muletillas). */
export function esEco(oido: string, hablado: string): boolean {
  const a = normalizar(oido);
  const b = normalizar(hablado);
  if (!a || !b) return false;
  if (` ${b} `.includes(` ${a} `)) return true;
  const pa = a.split(" ");
  if (pa.length < 3) return false;
  const pb = b.split(" ");
  // Subsecuencia común más larga, por palabras.
  let fila = new Array<number>(pb.length + 1).fill(0);
  for (const w of pa) {
    const nueva = new Array<number>(pb.length + 1).fill(0);
    for (let j = 1; j <= pb.length; j++) nueva[j] = w === pb[j - 1] ? fila[j - 1] + 1 : Math.max(fila[j], nueva[j - 1]);
    fila = nueva;
  }
  return fila[pb.length] / pa.length >= 0.8;
}

const PARAR = new Set(["para", "parar", "pare", "cancela", "cancelar", "cancele", "detenete", "detente", "detene", "deten",
  "basta", "stop", "alto", "frena", "frenar"]);
const RELLENO_PARAR = new Set(["ya", "eso", "esto", "todo", "por", "favor", "porfa", "nexo", "ahi", "ahora", "el", "la", "lo",
  "pedido", "que", "estas", "haciendo", "de", "una", "vez"]);

/** "Pará", "cancelá eso", "basta por favor": una orden de parar y nada más (spec de la voz, 3.4). "Pará la música" no. */
export function esOrdenDeParar(pedido: string): boolean {
  const p = normalizar(pedido).split(" ").filter(Boolean);
  return p.length > 0 && PARAR.has(p[0]) && p.slice(1).every((w) => RELLENO_PARAR.has(w));
}

export type Decision =
  | { tipo: "eco" }          // era la voz de NexOS: se descarta y la voz sigue
  | { tipo: "descartado" }   // whisper no oyó "nexo": disparo en falso, lo que sonaba sigue
  | { tipo: "parar" }        // "Hola Nexo, pará" con un pedido en curso: igual que el botón Parar
  | { tipo: "callar" }       // "Hola Nexo, pará" mientras NexOS hablaba, sin pedido: solo se calla la voz (ya cortada)
  | { tipo: "ocupado" }      // con un pedido en curso, cualquier otra orden: tono de ocupado y no se encola nada
  | { tipo: "pedido"; texto: string }
  | { tipo: "caja" };        // solo "Hola Nexo": la caja se abre escuchando

/** Qué hacer con lo que whisper oyó en la toma. `hablado`: lo que NexOS estaba diciendo al oír la frase (o null). */
export function decidirOrden(texto: string, o: { hablado: string | null; pedidoEnCurso: boolean }): Decision {
  if (o.hablado && esEco(texto, o.hablado)) return { tipo: "eco" };
  const pedido = ordenDeNexo(texto);
  if (pedido === null) return { tipo: "descartado" };
  if (pedido && esOrdenDeParar(pedido)) {
    if (o.pedidoEnCurso) return { tipo: "parar" };
    if (o.hablado) return { tipo: "callar" };
    // Sin pedido y con NexOS callado, "pará eso" o "stop" son para lo que suena: van como cualquier pedido (medios).
  }
  if (o.pedidoEnCurso) return { tipo: "ocupado" };
  return pedido ? { tipo: "pedido", texto: pedido } : { tipo: "caja" };
}

/** La voz de NexOS, según la ventana (spec de la voz, 3.2): suena desde que la ventana avisa que empezó hasta que avisa
 *  que terminó, se cortó o se pausó; ya no se calcula por la duración del WAV desde que se sintetiza. Mientras suena,
 *  existe el archivo `archivo` ($XDG_RUNTIME_DIR/nexos/hablando), que nexos-oido mira sin cancelación de eco.
 *  Por si la ventana nunca avisa el final (se cerró), vence sola a la duración del audio más 5 s. */
export class Habla {
  private texto = "";
  private duracionMs = 0;
  private sonando = false;
  private termino = 0;
  private vence = 0;
  private reloj: () => number;
  private archivo: string | null;

  constructor(archivo: string | null, reloj: () => number = Date.now) {
    this.archivo = archivo;
    this.reloj = reloj;
    this.borrar();   // si el panel se reinició mientras hablaba, el archivo quedó
  }

  /** /api/hablar: el texto que se va a leer y cuánto dura su audio. */
  preparar(texto: string, duracionMs: number): void {
    this.texto = texto;
    this.duracionMs = Math.max(0, duracionMs);
  }

  /** /api/hablando: la ventana avisa que la voz empezó (o volvió) o que paró. */
  cambiar(sonando: boolean): void {
    const ahora = this.reloj();
    if (sonando) {
      this.sonando = true;
      this.vence = ahora + this.duracionMs + 5000;
      if (this.archivo) { try { writeFileSync(this.archivo, String(ahora) + "\n"); } catch { /* sin runtime */ } }
      return;
    }
    if (this.sonando) this.termino = ahora;
    this.sonando = false;
    this.borrar();
  }

  activa(): boolean {
    if (this.sonando && this.reloj() > this.vence) this.cambiar(false);
    return this.sonando;
  }

  /** Lo que sonaba al oír "Hola Nexo", o lo que terminó hace menos de `ms` (la frase puede llegar con la cola de la
   *  voz): para descartar el eco. null si NexOS estaba callado. */
  reciente(ms = 2000): string | null {
    if (this.activa()) return this.texto;
    return this.termino && this.reloj() - this.termino <= ms ? this.texto : null;
  }

  private borrar(): void {
    if (!this.archivo) return;
    try { unlinkSync(this.archivo); } catch { /* no estaba */ }
  }
}

/** El panel no confía (spec de la voz, 4.2): si llegó "grabando" y en 20 s no llegó ni la orden ni la cancelación (por
 *  ejemplo, nexos-oido murió con kill -9), la isla vuelve sola a reposo. */
export class GuardianToma {
  private t: ReturnType<typeof setTimeout> | null = null;

  abrir(alVencer: () => void, ms = 20_000): void {
    this.cerrar();
    this.t = setTimeout(() => { this.t = null; alVencer(); }, ms);
    this.t.unref?.();
  }

  cerrar(): void {
    if (this.t) clearTimeout(this.t);
    this.t = null;
  }

  abierta(): boolean {
    return this.t !== null;
  }
}
