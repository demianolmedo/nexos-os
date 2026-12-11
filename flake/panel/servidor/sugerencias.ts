// Si el equipo se pone lento: una sugerencia, una sola vez por ajuste (spec v3, sección 10b, criterio 23).
// Qué se mide: picom por encima de 15 % de un núcleo durante 5 minutos, o tres aperturas seguidas de la isla de más de
// 400 ms (vidrio); nexos-oido por encima de 25 % de un núcleo durante 5 minutos (escucha). Se ofrece una vez: si no se
// contesta, queda como primera línea de "Más"; después de contestar no se vuelve a ofrecer nunca.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { rutas } from "./config.ts";
import { correr } from "./util.ts";
import { emitir } from "./eventos.ts";

type Ajuste = "vidrio" | "escucha";
type Estado = "pendiente" | "si" | "no";
const ARCHIVO = () => join(rutas.estado, "sugerencias.json");
const TEXTOS: Record<Ajuste, string> = {
  vidrio: "El vidrio está frenando el equipo. ¿Lo bajo?",
  escucha: "La escucha de “Hola Nexo” está frenando el equipo. ¿La apago?",
};
const TOPE: Record<Ajuste, number> = { vidrio: 15, escucha: 25 };   // % de un núcleo, promedio de 5 minutos
const MUESTRA_MS = 30_000;
const MUESTRAS = 10;                                                // 10 x 30 s = 5 minutos

function leer(): Partial<Record<Ajuste, Estado>> {
  try { return JSON.parse(readFileSync(ARCHIVO(), "utf8")); } catch { return {}; }
}
function guardar(s: Partial<Record<Ajuste, Estado>>): void {
  writeFileSync(ARCHIVO(), JSON.stringify(s) + "\n");
}

/** Las que esperan respuesta (para la primera línea de "Más"). */
export function pendientes(): { ajuste: Ajuste; texto: string }[] {
  const s = leer();
  return (Object.keys(TEXTOS) as Ajuste[]).filter((a) => s[a] === "pendiente").map((a) => ({ ajuste: a, texto: TEXTOS[a] }));
}

/** Ofrece la sugerencia si nunca se ofreció. Devuelve si la ofreció. */
export function ofrecer(ajuste: Ajuste): boolean {
  const s = leer();
  if (s[ajuste]) return false;   // ya se ofreció (pendiente o contestada): una vez por ajuste, para siempre
  s[ajuste] = "pendiente";
  guardar(s);
  emitir({ tipo: "sugerencia", ajuste, texto: TEXTOS[ajuste] });
  return true;
}

/** La respuesta de la persona. Con "sí" el ajuste baja (vidrio a Nunca, escucha a Apagada) y lo dice en una línea. */
export async function responder(ajuste: Ajuste, si: boolean, entorno: NodeJS.ProcessEnv): Promise<string> {
  const s = leer();
  s[ajuste] = si ? "si" : "no";
  guardar(s);
  if (!si) return "Listo, queda como está.";
  if (ajuste === "vidrio") {
    writeFileSync(join(rutas.home, ".config", "nexos", "vidrio"), "nunca\n");
    await correr("nexos-vidrio", [], { timeoutMs: 20_000, env: entorno });
    return "Listo: vidrio en Nunca. Lo cambiás en Más.";
  }
  writeFileSync(join(rutas.home, ".config", "nexos", "escucha"), "apagada\n");
  await correr("systemctl", ["--user", "stop", "nexos-oido.service"], { timeoutMs: 10_000 });
  return "Listo: escucha apagada. La prendés en Más.";
}

// ---------- Mediciones ----------

const historia: Record<Ajuste, number[]> = { vidrio: [], escucha: [] };
const previo: Record<Ajuste, { pid: string; tics: number; t: number } | null> = { vidrio: null, escucha: null };

async function pidDe(ajuste: Ajuste): Promise<string> {
  if (ajuste === "vidrio") return (await correr("pgrep", ["-o", "-x", "picom"], { timeoutMs: 3_000 })).salida.trim();
  const r = await correr("systemctl", ["--user", "show", "nexos-oido", "-p", "MainPID", "--value"], { timeoutMs: 3_000 });
  const pid = r.salida.trim();
  return pid && pid !== "0" ? pid : "";
}

function tics(pid: string): number {
  const campos = readFileSync(`/proc/${pid}/stat`, "utf8").split(")").pop()!.trim().split(/\s+/);
  return Number(campos[11]) + Number(campos[12]);   // utime + stime
}

async function medir(ajuste: Ajuste): Promise<void> {
  const pid = await pidDe(ajuste);
  if (!pid || !existsSync(`/proc/${pid}`)) { historia[ajuste] = []; previo[ajuste] = null; return; }
  const ahora = { pid, tics: tics(pid), t: Date.now() };
  const p = previo[ajuste];
  previo[ajuste] = ahora;
  if (!p || p.pid !== pid) { historia[ajuste] = []; return; }
  const pct = ((ahora.tics - p.tics) / 100) / ((ahora.t - p.t) / 1000) * 100;   // CLK_TCK = 100 en Linux
  const h = historia[ajuste];
  h.push(pct);
  if (h.length > MUESTRAS) h.shift();
  if (h.length === MUESTRAS && h.reduce((a, b) => a + b, 0) / MUESTRAS > TOPE[ajuste]) ofrecer(ajuste);
}

let lentas = 0;
/** Cada apertura de la isla (Super+Espacio): tres seguidas de más de 400 ms ofrecen bajar el vidrio. */
export function apertura(ms: number): void {
  lentas = ms > 400 ? lentas + 1 : 0;
  if (lentas >= 3) { lentas = 0; ofrecer("vidrio"); }
}

/** Arranca la medición cada 30 s (solo mientras no se haya ofrecido: después no hace falta medir). */
export function vigilar(): void {
  setInterval(() => {
    const s = leer();
    for (const a of ["vidrio", "escucha"] as Ajuste[]) if (!s[a]) void medir(a).catch(() => {});
  }, MUESTRA_MS).unref();
}
