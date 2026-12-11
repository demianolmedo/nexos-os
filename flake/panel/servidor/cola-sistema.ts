// La cola de lo que cambia el sistema desde el panel (órdenes de C3, 10-dic). nexos-apply (instalar, quitar) y Deshacer
// (nexos-snapshot restaurar, que llama a nexos-apply volver) van de a uno: una generación por vez, y lo que espera se puede
// decir "en cola" de verdad. El candado de nexos-apply queda de último resguardo para lo que viene de fuera del panel
// (traer, una terminal): si lo tiene otro, el trabajo espera acá sin decir que está instalando.
import { correr } from "./util.ts";

const APPLY = "/run/current-system/sw/bin/nexos-apply";

/** true si otro nexos-apply tiene el candado (`nexos-apply ocupado` sale con 3). Un nexos-apply viejo, sin "ocupado",
 *  sale con otro código: cuenta como libre y el candado de siempre hace esperar. */
export async function ocupadoAfuera(): Promise<boolean> {
  return (await correr("sudo", ["-n", APPLY, "ocupado"], { timeoutMs: 15_000 })).codigo === 3;
}

type Trabajo = { id: string; f: () => Promise<unknown>; ok: (v: unknown) => void; mal: (e: unknown) => void; alEmpezar?: () => void; señal?: AbortSignal };

const fila: Trabajo[] = [];
let enCurso: string | null = null;
let ocupado: () => Promise<boolean> = ocupadoAfuera;
let esperaMs = 3000;

/** Para las pruebas: otra forma de saber si el candado está tomado y otra espera entre miradas. */
export function configurarCola(o: { ocupado?: () => Promise<boolean>; esperaMs?: number }): void {
  if (o.ocupado) ocupado = o.ocupado;
  if (o.esperaMs !== undefined) esperaMs = o.esperaMs;
}

export class Cancelado extends Error {
  constructor() { super("se canceló antes de empezar"); }
}

/** Pone un trabajo en la cola. alEmpezar se llama cuando de verdad arranca (después de la espera por el candado de
 *  otro). Con la señal cancelada antes de arrancar, sale de la cola sin correr. */
export function enCola<T>(id: string, f: () => Promise<T>, o: { alEmpezar?: () => void; señal?: AbortSignal } = {}): Promise<T> {
  return new Promise<T>((ok, mal) => {
    if (o.señal?.aborted) { mal(new Cancelado()); return; }
    const t: Trabajo = { id, f, ok: ok as (v: unknown) => void, mal, ...o };
    fila.push(t);
    o.señal?.addEventListener("abort", () => {
      const i = fila.indexOf(t);
      if (i >= 0) { fila.splice(i, 1); mal(new Cancelado()); }
    }, { once: true });
    void seguir();
  });
}

/** Lo que corre y lo que espera, por id. */
export function estadoCola(): { enCurso: string | null; esperando: string[] } {
  return { enCurso, esperando: fila.map((t) => t.id) };
}

/** true si un trabajo nuevo tendría que esperar. */
export function colaOcupada(): boolean {
  return enCurso !== null || fila.length > 0;
}

async function seguir(): Promise<void> {
  if (enCurso !== null) return;
  const t = fila.shift();
  if (!t) return;
  enCurso = t.id;
  try {
    while (await ocupado().catch(() => false)) {
      if (t.señal?.aborted) throw new Cancelado();
      await new Promise((r) => setTimeout(r, esperaMs));
    }
    if (t.señal?.aborted) throw new Cancelado();
    t.alEmpezar?.();
    t.ok(await t.f());
  } catch (e) {
    t.mal(e);
  } finally {
    enCurso = null;
    void seguir();
  }
}
