// El modelo del motor Local en una instalación nueva: no viene en la imagen (pesa 3,3 GB), así que en el primer inicio de
// sesión el panel lo baja solo, sin un solo comando, con el avance a la vista ("Preparando el modelo local… N %" en la
// isla; en Cuentas, la conexión del Local no dice "Lista" hasta que termina). Si no hay red, reintenta (de 30 s a 15 min;
// Ollama retoma lo ya bajado). Si el equipo no da la memoria o el disco, avisa en vez de bajarlo.
// Umbrales (medidos en el equipo de prueba el 10-dic con qwen3.5:4b, el de fábrica): pesa 3,3 GB en disco y ocupa 3,2 GB
// cargado (ollama ps, contexto 8192).
//   - memoria: un equipo de 8 GB o más (cargado deja unos 4,8 GB para el escritorio, la isla y el navegador). El
//     firmware y el kernel se reservan unos cientos de MB, así que en un equipo de 8 GB MemTotal da menos de 8 GiB: el
//     corte es 7 GiB, que deja afuera a los de 6 GB o menos;
//   - disco: después de bajarlo tienen que quedar 5 GB libres (actualizaciones del sistema y apps).
// Solo si Ollama corre en este equipo: un Ollama de otra máquina baja sus modelos allá.
import { readFileSync } from "node:fs";
import { OLLAMA, OLLAMA_EN_ESTA_MAQUINA } from "./config.ts";
import { instalados, pesoEnRegistro, bajar, discoLibre, pesoLegible, mismoModelo } from "./modelos.ts";
import type { Avance, Instalado } from "./modelos.ts";

const GIB = 1024 ** 3;
export const RAM_MINIMA = 7 * GIB;
export const LIBRE_DESPUES = 5e9;

export type Preparacion = { estado: "bajando" | "esperando_red" | "no_entra"; modelo: string; completado: number; total: number; texto?: string };
let actual: Preparacion | null = null;

/** Lo que pasa ahora con el modelo de fábrica (null: está, o no hace falta). Lo leen el motor Local y la isla. */
export function preparacion(): Preparacion | null {
  return actual;
}

export function porcentaje(p: Pick<Preparacion, "completado" | "total">): number {
  return p.total > 0 ? Math.min(99, Math.floor((p.completado / p.total) * 100)) : 0;
}

/** ¿Se baja? Con la memoria total del equipo, el disco libre y el peso del modelo. */
export function decidir(ramTotal: number, libre: number, peso: number): { bajar: boolean; texto?: string } {
  if (ramTotal > 0 && ramTotal < RAM_MINIMA) {
    return { bajar: false, texto: `El modelo local necesita un equipo de 8 GB de memoria y este tiene ${Math.max(1, Math.round(ramTotal / GIB))} GB: no lo bajé. Puedes usar Claude, Codex o el servidor de tu empresa.` };
  }
  const falta = peso + LIBRE_DESPUES;
  if (libre > 0 && libre < falta) {
    return { bajar: false, texto: `El modelo local pesa ${pesoLegible(peso)} y en el disco quedan ${pesoLegible(libre)}: hacen falta ${pesoLegible(falta)} libres para bajarlo sin llenar el disco. No lo bajé.` };
  }
  return { bajar: true };
}

export function memoriaTotal(meminfo: string): number {
  const m = /^MemTotal:\s+(\d+) kB/m.exec(meminfo);
  return m ? Number(m[1]) * 1024 : 0;
}

type Dependencias = {
  modelo: () => string;
  emitir: (e: Record<string, unknown>) => void;
  /** El peso del catálogo de modelos, si el registro de Ollama no contesta. */
  pesoCatalogo?: (modelo: string) => number | undefined;
  enEsteEquipo?: boolean;
  ollama?: string;
  dormir?: (ms: number) => Promise<void>;
  lista?: () => Promise<Instalado[] | null>;
  pesoDe?: (modelo: string) => Promise<number | null>;
  ram?: () => number;
  libre?: () => number;
  bajarFn?: (modelo: string, alAvance: (a: Avance) => void) => Promise<{ ok: boolean; error?: string }>;
  /** Para las pruebas: cuántas vueltas como mucho. */
  vueltas?: number;
};

/** Al arrancar el panel: si falta el modelo del Local en este equipo, lo baja (o avisa por qué no). */
export async function prepararModeloDeFabrica(d: Dependencias): Promise<void> {
  if (!(d.enEsteEquipo ?? OLLAMA_EN_ESTA_MAQUINA)) return;
  const ollama = d.ollama ?? OLLAMA;
  const dormir = d.dormir ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const lista = d.lista ?? (() => instalados(ollama).catch(() => null));
  const pesoDe = d.pesoDe ?? ((m: string) => pesoEnRegistro(m));
  const ram = d.ram ?? (() => { try { return memoriaTotal(readFileSync("/proc/meminfo", "utf8")); } catch { return 0; } });
  const libre = d.libre ?? (() => discoLibre("/var/lib/ollama/models"));
  const bajarFn = d.bajarFn ?? ((m: string, f: (a: Avance) => void) => bajar(ollama, m, f, new AbortController().signal));
  let espera = 30_000;
  for (let vuelta = 0; vuelta < (d.vueltas ?? Infinity); vuelta++) {
    const hay = await lista();
    // Ollama todavía no arrancó (el panel arranca con la sesión): se espera, sin contar como falta de red.
    if (!hay) { await dormir(10_000); continue; }
    const modelo = d.modelo();
    if (hay.some((x) => mismoModelo(x.id, modelo))) {
      if (actual) { actual = null; d.emitir({ tipo: "descarga", estado: "lista", modelo, fabrica: true }); d.emitir({ tipo: "modelos" }); }
      return;
    }
    const peso = (await pesoDe(modelo).catch(() => null)) ?? d.pesoCatalogo?.(modelo) ?? 0;
    const dec = decidir(ram(), libre(), peso);
    if (!dec.bajar) {
      actual = { estado: "no_entra", modelo, completado: 0, total: peso, texto: dec.texto };
      d.emitir({ tipo: "descarga", estado: "no_entra", modelo, fabrica: true, error: dec.texto });
      d.emitir({ tipo: "modelos" });
      return;
    }
    actual = { estado: "bajando", modelo, completado: actual?.completado ?? 0, total: peso || actual?.total || 0 };
    d.emitir({ tipo: "descarga", estado: "bajando", modelo, fabrica: true, completado: actual.completado, total: actual.total });
    d.emitir({ tipo: "modelos" });
    let ultimo = 0;
    const r = await bajarFn(modelo, (a) => {
      if (!actual) return;
      actual.completado = a.completado;
      actual.total = a.total || actual.total;
      if (Date.now() - ultimo > 1000) {
        ultimo = Date.now();
        d.emitir({ tipo: "descarga", estado: "bajando", modelo, fabrica: true, completado: actual.completado, total: actual.total });
      }
    }).catch((e) => ({ ok: false, error: String((e as Error)?.message ?? e) }));
    if (r.ok) {
      actual = null;
      d.emitir({ tipo: "descarga", estado: "lista", modelo, fabrica: true });
      d.emitir({ tipo: "modelos" });
      return;
    }
    // Sin red (o se cortó): se reintenta, cada vez más espaciado; Ollama retoma desde donde quedó.
    actual = { estado: "esperando_red", modelo, completado: actual?.completado ?? 0, total: actual?.total ?? peso, texto: r.error };
    d.emitir({ tipo: "descarga", estado: "esperando_red", modelo, fabrica: true, completado: actual.completado, total: actual.total, error: r.error });
    await dormir(espera);
    espera = Math.min(espera * 2, 15 * 60_000);
  }
}
