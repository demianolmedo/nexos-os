// Registro de pedidos: un JSONL por día en ~/.local/state/nexos/audit/ (fuente del historial). Con tope (auditoría final,
// M5): 90 días y 50 MB, y se leen solo los últimos 30 días. Sin el bloque [máquina] (A2): lo que pasa en el equipo lo
// guarda Nexo en su memoria, no un archivo más que "Borrar lo anotado" no alcanza.
import { appendFileSync, readdirSync, readFileSync, mkdirSync, statSync, unlinkSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { rutas } from "./config.ts";
import type { Pedido } from "./pedidos.ts";

function archivoDelDia(fecha = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return join(rutas.audit, `${fecha.getFullYear()}-${p(fecha.getMonth() + 1)}-${p(fecha.getDate())}.jsonl`);
}

/** Resumen guardado: sin la salida completa de cada paso (queda cortada). */
function paraGuardar(p: Pedido) {
  return {
    id: p.id, texto: p.texto, motor: p.motor, estado: p.estado, creado: p.creado, inicio: p.inicio, fin: p.fin,
    respuesta: p.respuesta, error: p.error, causa: p.causa, punto: p.punto, sesion: p.sesion, deshecho: p.deshecho,
    comprobado: p.comprobado, directo: p.directo, agente: p.agente,
    modelo: p.modelo, modeloNombre: p.modeloNombre, modeloReal: p.modeloReal, lugar: p.lugar, lugarTexto: p.lugarTexto,
    pasos: p.pasos.map((s) => ({ ...s, salida: s.salida.length > 8000 ? s.salida.slice(0, 8000) + "\n[...]" : s.salida, progreso: undefined })),
  };
}

export function registrar(p: Pedido): void {
  mkdirSync(rutas.audit, { recursive: true });
  appendFileSync(archivoDelDia(new Date(p.creado)), JSON.stringify(paraGuardar(p)) + "\n");
}

type Fila = ReturnType<typeof paraGuardar>;

/** Algo que no es un pedido pero queda en el historial: el micrófono abierto por un atajo de teclado (con la clave
 *  interna, que también podría usar un agente: revisión 3). */
export function registrarEvento(texto: string, respuesta: string, ahora = Date.now()): string {
  const id = `evento-${ahora}-${Math.random().toString(36).slice(2, 7)}`;
  mkdirSync(rutas.audit, { recursive: true });
  appendFileSync(archivoDelDia(new Date(ahora)), JSON.stringify({ id, texto, motor: "nexos", estado: "hecho", creado: ahora, inicio: ahora, fin: ahora, respuesta, directo: true, pasos: [] }) + "\n");
  return id;
}

export const DIAS_GUARDADOS = 90;
export const TOPE_BYTES = 50 * 1024 * 1024;
const DIAS_LEIDOS = 30;
const DIA_MS = 86_400_000;
const ARCHIVO = /^(\d{4})-(\d{2})-(\d{2})\.jsonl$/;
const fechaDe = (f: string) => { const m = ARCHIVO.exec(f); return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).getTime() : NaN; };

/** Los archivos del historial, del más viejo al más nuevo. */
function archivos(): string[] {
  try { return readdirSync(rutas.audit).filter((f) => ARCHIVO.test(f)).sort(); } catch { return []; }
}

/** Borra lo de más de 90 días y, si pasa de 50 MB, lo más viejo hasta quedar abajo (el día de hoy no). Saca el bloque
 *  [máquina] que hayan dejado versiones anteriores. Al arrancar y una vez por día. */
export function podar(ahora = Date.now(), tope = TOPE_BYTES): { borrados: string[]; limpiados: string[] } {
  const borrados: string[] = [], limpiados: string[] = [];
  const hoy = archivoDelDia(new Date(ahora)).split("/").pop()!;
  let lista = archivos();
  for (const f of lista) {
    if (f !== hoy && ahora - fechaDe(f) > DIAS_GUARDADOS * DIA_MS) { try { unlinkSync(join(rutas.audit, f)); borrados.push(f); } catch { /* ya no estaba */ } }
  }
  lista = lista.filter((f) => !borrados.includes(f));
  const tam = (f: string) => { try { return statSync(join(rutas.audit, f)).size; } catch { return 0; } };
  let total = lista.reduce((a, f) => a + tam(f), 0);
  for (const f of lista) {
    if (total <= tope || f === hoy) break;
    total -= tam(f);
    try { unlinkSync(join(rutas.audit, f)); borrados.push(f); } catch { /* ya no estaba */ }
  }
  for (const f of lista.filter((x) => !borrados.includes(x))) {
    const ruta = join(rutas.audit, f);
    let texto: string;
    try { texto = readFileSync(ruta, "utf8"); } catch { continue; }
    if (!texto.includes('"maquina"')) continue;
    const lineas = texto.split("\n").map((l) => {
      if (!l.includes('"maquina"')) return l;
      try { const o = JSON.parse(l) as Record<string, unknown>; delete o.maquina; return JSON.stringify(o); } catch { return l; }
    });
    try { writeFileSync(`${ruta}.tmp`, lineas.join("\n"), { mode: 0o600 }); renameSync(`${ruta}.tmp`, ruta); limpiados.push(f); } catch { /* queda como estaba */ }
  }
  cache = null;
  return { borrados, limpiados };
}

let cache: { firma: string; filas: Fila[] } | null = null;

function leer(lista: string[]): Map<string, Fila> {
  const mapa = new Map<string, Fila>();
  for (const f of lista) {
    let c: string;
    try { c = readFileSync(join(rutas.audit, f), "utf8"); } catch { continue; }
    for (const l of c.split("\n")) {
      if (!l.trim()) continue;
      try { const x = JSON.parse(l) as Fila; mapa.set(x.id, x); } catch { /* línea rota */ }
    }
  }
  return mapa;
}

/** Los pedidos de los últimos 30 días (la última línea de cada id manda). Se cachea por la firma de los archivos. */
export function todos(ahora = Date.now()): Fila[] {
  const lista = archivos().filter((f) => ahora - fechaDe(f) <= DIAS_LEIDOS * DIA_MS);
  const firma = lista.map((f) => { try { return `${f}:${statSync(join(rutas.audit, f)).size}`; } catch { return f; } }).join(",");
  if (cache?.firma === firma) return cache.filas;
  const filas = [...leer(lista).values()];
  cache = { firma, filas };
  return filas;
}

/** Un pedido por su id: primero en lo reciente y, si no está, en lo guardado más viejo. */
export function buscarPorId(id: string): Fila | undefined {
  return todos().find((f) => f.id === id) ?? leer(archivos()).get(id);
}

export function recientes(n: number): Fila[] {
  return [...todos()].sort((a, b) => b.creado - a.creado).slice(0, n);
}
