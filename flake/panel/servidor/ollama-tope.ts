// El tope de los modelos del Local en el disco. Ollama guarda lo que se baja desde el selector y no borra nada solo: con un
// par de modelos de prueba, un disco chico se llena. Cuando lo instalado pasa el tope, se borran (por la API de Ollama,
// DELETE /api/delete, sin tocar archivos como root) los que no se usan hace más de una semana, empezando por el que hace
// más que no se usa, hasta quedar bajo el tope. Nunca se borra el modelo de fábrica, el elegido para el Local, uno que
// está cargado, ni un modelo de embeddings (lo usa el buscador del núcleo, que no pasa por el panel). Lo borrado queda en
// el historial del panel. (La memoria que ocupa Ollama mientras corre tiene su propio tope: flake/ollama-tope.nix.)
import { readFileSync, writeFileSync, mkdirSync, renameSync, statfsSync } from "node:fs";
import { join } from "node:path";
import { rutas } from "./config.ts";

const GIB = 1024 ** 3;
const DIA = 86_400_000;
/** Lo que no se usó en este tiempo puede borrarse si se pasa el tope. */
export const SIN_USO_MS = 7 * DIA;

export type Modelo = { id: string; peso: number; modificado?: string; embeddings: boolean };
export type Borrado = { id: string; peso: number; ultimoUso: string };

const archivoUso = () => join(rutas.estado, "modelos-uso.json");
const sinLatest = (m: string) => m.trim().replace(/:latest$/, "");

export function leerUso(): Record<string, string> {
  try {
    const d = JSON.parse(readFileSync(archivoUso(), "utf8")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(d).filter(([k, v]) => typeof v === "string" && !Number.isNaN(Date.parse(v)) && k.length <= 200)) as Record<string, string>;
  } catch { return {}; }
}

let ultimaEscritura = new Map<string, number>();
/** El Local usó este modelo (se anota como mucho una vez por minuto por modelo). */
export function anotarUso(modelo: string, ahora = Date.now()): void {
  const id = sinLatest(modelo);
  if (!id || id.length > 200 || ahora - (ultimaEscritura.get(id) ?? 0) < 60_000) return;
  ultimaEscritura.set(id, ahora);
  const u = leerUso();
  u[id] = new Date(ahora).toISOString();
  try {
    mkdirSync(rutas.estado, { recursive: true });
    const tmp = `${archivoUso()}.tmp-${process.pid}`;
    writeFileSync(tmp, JSON.stringify(u) + "\n");
    renameSync(tmp, archivoUso());
  } catch { /* sin estado: el próximo uso lo intenta de nuevo */ }
}
/** Para las pruebas. */
export function olvidarEscrituras(): void { ultimaEscritura = new Map(); }

/** El tope: la cuarta parte del disco donde vive Ollama, entre 6 y 30 GiB. */
export function topeDelDisco(totalDisco: number): number {
  return Math.min(30 * GIB, Math.max(6 * GIB, Math.floor(totalDisco / 4)));
}

export function totalDelDisco(ruta = "/var/lib"): number {
  try { const s = statfsSync(ruta); return s.blocks * s.bsize; } catch { return 0; }
}

/** Qué borrar para quedar bajo el tope (sin borrar nada todavía). */
export function planLimpieza(o: { modelos: Modelo[]; protegidos: string[]; uso: Record<string, string>; tope: number; ahora: number; sinUsoMs?: number }): { total: number; borrar: Borrado[]; queda: number } {
  const total = o.modelos.reduce((a, m) => a + Math.max(0, m.peso), 0);
  const protegidos = new Set(o.protegidos.map(sinLatest).filter(Boolean));
  const ultimo = (m: Modelo) => {
    const t = [o.uso[sinLatest(m.id)], m.modificado].map((x) => (x ? Date.parse(x) : NaN)).filter(Number.isFinite);
    return t.length ? Math.max(...t) : 0;
  };
  const candidatos = o.modelos
    .filter((m) => !protegidos.has(sinLatest(m.id)) && !m.embeddings && o.ahora - ultimo(m) >= (o.sinUsoMs ?? SIN_USO_MS))
    .sort((a, b) => ultimo(a) - ultimo(b) || b.peso - a.peso);
  const borrar: Borrado[] = [];
  let queda = total;
  for (const m of candidatos) {
    if (queda <= o.tope) break;
    borrar.push({ id: m.id, peso: m.peso, ultimoUso: ultimo(m) ? new Date(ultimo(m)).toISOString() : "" });
    queda -= m.peso;
  }
  return { total, borrar, queda };
}

type Buscar = (url: string, init?: RequestInit) => Promise<Response>;

/** Lo instalado en Ollama (GET /api/tags), con su fecha y si es de embeddings. */
export async function modelosDeOllama(ollama: string, buscar: Buscar = fetch): Promise<Modelo[]> {
  const r = await buscar(`${ollama}/api/tags`, { signal: AbortSignal.timeout(5000) });
  const d = await r.json() as { models?: Array<{ name: string; size?: number; modified_at?: string; capabilities?: string[]; details?: { family?: string } }> };
  return (d.models ?? []).map((m) => ({
    id: sinLatest(m.name), peso: m.size ?? 0, modificado: m.modified_at,
    embeddings: (Array.isArray(m.capabilities) && m.capabilities.includes("embedding")) || /embed/i.test(m.name) || /bert/i.test(m.details?.family ?? ""),
  }));
}

/** Los cargados ahora (GET /api/ps): no se tocan. */
export async function cargadosEnOllama(ollama: string, buscar: Buscar = fetch): Promise<string[]> {
  try {
    const r = await buscar(`${ollama}/api/ps`, { signal: AbortSignal.timeout(5000) });
    const d = await r.json() as { models?: Array<{ name: string }> };
    return (d.models ?? []).map((m) => sinLatest(m.name));
  } catch { return []; }
}

/** El modelo de embeddings que configuró el núcleo (cerebro.semantico.modelo de su config.json), si hay. */
export function modeloDelBuscador(raiz: string): string | undefined {
  try {
    const c = JSON.parse(readFileSync(join(raiz, "config.json"), "utf8")) as { cerebro?: { semantico?: { modelo?: unknown } } };
    const m = c.cerebro?.semantico?.modelo;
    return typeof m === "string" && m.trim() ? sinLatest(m) : undefined;
  } catch { return undefined; }
}

export type DepsLimpieza = {
  ollama: string;
  /** El de fábrica, el elegido para el Local y el del buscador del núcleo. */
  protegidos: () => string[];
  tope: number;
  buscar?: Buscar;
  ahora?: () => number;
  /** Cada modelo borrado (para el historial del panel). */
  anotar: (b: Borrado, liberado: string) => void;
};

/** Una pasada: si lo instalado pasa el tope, borra lo que no se usa (ver arriba). Sin Ollama, no hace nada. */
export async function limpiarModelos(d: DepsLimpieza): Promise<{ total: number; tope: number; borrados: Borrado[]; errores: string[] }> {
  const buscar = d.buscar ?? fetch;
  let modelos: Modelo[];
  try { modelos = await modelosDeOllama(d.ollama, buscar); } catch { return { total: 0, tope: d.tope, borrados: [], errores: ["Ollama no contestó"] }; }
  const cargados = await cargadosEnOllama(d.ollama, buscar);
  const plan = planLimpieza({ modelos, protegidos: [...d.protegidos(), ...cargados], uso: leerUso(), tope: d.tope, ahora: (d.ahora ?? Date.now)() });
  const borrados: Borrado[] = [];
  const errores: string[] = [];
  for (const b of plan.borrar) {
    try {
      const r = await buscar(`${d.ollama}/api/delete`, { method: "DELETE", body: JSON.stringify({ model: b.id }), signal: AbortSignal.timeout(30_000) });
      if (!r.ok) { errores.push(`${b.id}: Ollama respondió ${r.status}`); continue; }
      borrados.push(b);
      d.anotar(b, pesoCorto(b.peso));
    } catch (e) { errores.push(`${b.id}: ${String((e as Error)?.message ?? e).slice(0, 120)}`); }
  }
  return { total: plan.total, tope: d.tope, borrados, errores };
}

export function pesoCorto(bytes: number): string {
  const gb = bytes / 1e9;
  return gb >= 1 ? `${gb.toFixed(1).replace(".", ",")} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

/** Para Ajustes: lo que ocupan los modelos y el tope, en una línea. */
export async function resumenModelos(ollama: string, tope: number, buscar: Buscar = fetch): Promise<{ ocupa: number; tope: number; texto: string } | null> {
  try {
    const m = await modelosDeOllama(ollama, buscar);
    const ocupa = m.reduce((a, x) => a + x.peso, 0);
    return { ocupa, tope, texto: `${m.length === 1 ? "1 modelo" : `${m.length} modelos`}, ${pesoCorto(ocupa)} de ${pesoCorto(tope)}` };
  } catch { return null; }
}
