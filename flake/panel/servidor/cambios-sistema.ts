// Los cambios del sistema que pide el panel (nexos-apply instalar y quitar), para verlos y cancelarlos (M4 de la auditoría
// final, 10-dic). Cada uno pasa por la cola de cola-sistema.ts: mientras espera, cancelar lo saca de la cola; mientras
// corre en su unidad (nexos-apply-<trabajo>), cancelar le pide a nexos-apply que pare la unidad, que deja apps.json como
// estaba y el resultado anotado. Lo pide la persona con una tarjeta, desde la isla o desde la app Agentes.
import { randomBytes } from "node:crypto";

export type Cambio = {
  id: string;
  /** Lo que se ve: "Instalar Codex", "Quitar GIMP". */
  que: string;
  /** La orden del núcleo que lo pidió (si vino por la puerta única). */
  orden?: string;
  /** El trabajo de nexos-apply, desde que arranca. */
  trabajo?: string;
  estado: "esperando" | "corriendo";
  desde: number;
  etapa?: "bajando" | "armando" | "aplicando";
  avance?: number;
  ctrl: AbortController;
};
export type CambioVisible = Omit<Cambio, "ctrl">;

const cambios = new Map<string, Cambio>();
const oyentes = new Set<(lista: CambioVisible[]) => void>();
const visible = (c: Cambio): CambioVisible => { const { ctrl: _ctrl, ...v } = c; return { ...v }; };
const avisar = () => { const l = listaCambios(); for (const f of oyentes) { try { f(l); } catch { /* que no trabe */ } } };

/** Un trabajo de nexos-apply nuevo, con el formato que acepta (ID_TRABAJO de nexos-apply). */
export function nuevoTrabajo(): string {
  return `p-${new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14)}-${randomBytes(3).toString("hex")}`;
}

/** Anota un cambio que entra en la cola. La señal que devuelve se corta si la persona lo cancela mientras espera (o si se
 *  corta la del pedido). */
export function registrarCambio(que: string, o: { orden?: string; señal?: AbortSignal } = {}): Cambio {
  const ctrl = new AbortController();
  if (o.señal) { if (o.señal.aborted) ctrl.abort(); else o.señal.addEventListener("abort", () => ctrl.abort(), { once: true }); }
  const c: Cambio = { id: randomBytes(6).toString("hex"), que: que.slice(0, 120), estado: "esperando", desde: Date.now(), ctrl, ...(o.orden ? { orden: o.orden } : {}) };
  cambios.set(c.id, c);
  avisar();
  return c;
}

export function empezoCambio(c: Cambio, trabajo: string): void {
  c.estado = "corriendo";
  c.trabajo = trabajo;
  avisar();
}

export function avanceCambio(c: Cambio, a: { etapa?: Cambio["etapa"]; avance?: number }): void {
  if (a.etapa) c.etapa = a.etapa;
  c.avance = a.etapa === "bajando" && typeof a.avance === "number" ? a.avance : undefined;
  avisar();
}

export function terminoCambio(c: Cambio): void {
  if (cambios.delete(c.id)) avisar();
}

export function listaCambios(): CambioVisible[] {
  return [...cambios.values()].sort((a, b) => a.desde - b.desde).map(visible);
}

export function oirCambios(f: (lista: CambioVisible[]) => void): () => void {
  oyentes.add(f);
  return () => oyentes.delete(f);
}

/** El cambio de una orden del núcleo (su trabajo es el id de la orden, o -2, -3… si tuvo más de un paso). */
export function cambioDeOrden(orden: string): CambioVisible | undefined {
  const c = [...cambios.values()].find((x) => x.orden === orden || x.trabajo === orden || x.trabajo?.startsWith(`${orden}-`));
  return c ? visible(c) : undefined;
}

/** Cancela un cambio (por su id, o el de una orden). El que espera sale de la cola; el que corre, con `pararTrabajo`
 *  (sudo nexos-apply cancelar <trabajo>). */
export async function cancelarCambio(cual: { id?: string; orden?: string }, pararTrabajo: (trabajo: string) => Promise<{ ok: boolean; texto: string }>): Promise<{ ok: boolean; texto: string }> {
  const c = cual.id ? cambios.get(cual.id) : cual.orden ? [...cambios.values()].find((x) => x.orden === cual.orden || x.trabajo === cual.orden || x.trabajo?.startsWith(`${cual.orden}-`)) : undefined;
  if (!c) return { ok: false, texto: "Ese cambio ya terminó." };
  if (c.estado === "esperando") {
    c.ctrl.abort();
    return { ok: true, texto: `Cancelado: ${c.que} (no había empezado).` };
  }
  if (!c.trabajo) return { ok: false, texto: "Ese cambio todavía no tiene trabajo; prueba de nuevo en unos segundos." };
  return pararTrabajo(c.trabajo);
}
