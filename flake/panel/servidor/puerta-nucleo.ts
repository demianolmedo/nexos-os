// C3 completa: una sola puerta, un solo registro. Lo que un agente o la persona piden desde la isla (instalar, quitar,
// prender o apagar) va a la MISMA ruta que la app Agentes: el núcleo deja la solicitud, la isla muestra su tarjeta (solo
// con el botón), el núcleo verifica el sí por el socket y escribe la orden, y el panel la ejecuta (capacidades-ordenes.ts).
// La herramienta espera el final y le contesta al agente como siempre (HECHO o NO SE PUDO). Sin el núcleo no hay vuelta a
// la tarjeta vieja: NO SE PUDO, con un motivo en palabras simples.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Contexto, ResultadoHerramienta } from "./herramientas.ts";
import type { Ejecucion } from "./capacidades-ordenes.ts";
import type { PedidoCapacidades } from "./eco.ts";
import type { PaqueteSinRevisar } from "./capacidades-nucleo.ts";

export type DepsPuerta = {
  pedir: (p: PedidoCapacidades) => Promise<{ ok: true; solicitud: string } | { ok: false; motivo: string; noResponde?: true }>;
  estado: (id: string) => Promise<{ estado: string; motivo?: string } | null>;
  ejecucion: (id: string) => Ejecucion | undefined;
  /** Reescribe capacidades.json ya (el núcleo solo acepta lo que ve en ese archivo). */
  escribirCapacidades: () => Promise<unknown>;
  /** Lo dicho en este pedido sobre instalar (pedidos.ts): un no corta sin otra tarjeta. */
  decision: (claves: string[]) => "si" | "no" | undefined;
  anotarDecision: (claves: string[], si: boolean) => void;
  /** El id de capacidades.json de cada id del catálogo (null si no aparece). */
  idsDelArchivo: (idsCatalogo: string[]) => Array<string | null>;
  /** Lo que la persona marcó "No ofrecer más" en una tarjeta del núcleo (compartido/capacidades-no-ofrecer.json). */
  noOfrecer?: () => string[];
  esperaMs?: number;
  topeMs?: number;
};

/** Dónde se reinicia el núcleo, para los mensajes de "no responde" (eco.ts lo usa también; vive acá, en un módulo sin
 *  dependencias, porque eco.ts y maquina.ts se importan entre sí y eco.ts no puede ser el primero en cargarse). */
export const REINICIAR_EN = "Ajustes de NexOS, en la sección Sistema, con «Reiniciar el sistema de agentes»";

let deps: DepsPuerta | null = null;
const sinRevisar = new Map<string, PaqueteSinRevisar>();

/** main.ts la activa al arrancar: desde ahí, las herramientas de la isla piden por el núcleo. */
export function activarPuerta(d: DepsPuerta | null): void { deps = d; }
export function puertaActiva(): boolean { return deps !== null; }

/** "No ofrecer más" en una tarjeta del núcleo (formato de 51): el núcleo deja los ids de capacidades.json en
 *  compartido/capacidades-no-ofrecer.json, {"version":1,"ids":[...]}. Sin archivo, un enlace o uno raro: ninguno. */
export function leerNoOfrecer(raiz: string): string[] {
  const f = join(raiz, "compartido", "capacidades-no-ofrecer.json");
  try {
    const st = lstatSync(f);
    if (st.isSymbolicLink() || st.size > 64 * 1024) return [];
    const d = JSON.parse(readFileSync(f, "utf8")) as { version?: unknown; ids?: unknown };
    if (d?.version !== 1 || !Array.isArray(d.ids)) return [];
    return d.ids.filter((x): x is string => typeof x === "string" && /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,119}$/.test(x)).slice(0, 500);
  } catch { return []; }
}

/** ¿La persona dijo "No ofrecer más" a esta capacidad del catálogo en una tarjeta del núcleo? Nexo no la propone antes
 *  del pedido (antesDelPedido); si la persona la nombra para instalarla, sí. */
export function vetadaPorElNucleo(idCatalogo: string): boolean {
  const lista = deps?.noOfrecer?.() ?? [];
  if (!lista.length) return false;
  const delArchivo = deps!.idsDelArchivo([idCatalogo])[0];
  return lista.includes(idCatalogo) || (!!delArchivo && lista.includes(delArchivo));
}

/** d): un paquete fuera del catálogo, medido, anotado antes de pedirlo (va a capacidades.json como "disponible"). */
export function anotarSinRevisar(p: PaqueteSinRevisar): void {
  sinRevisar.set(p.id, p);
  if (sinRevisar.size > 20) sinRevisar.delete(sinRevisar.keys().next().value!);
}
export function paqueteSinRevisar(id: string): PaqueteSinRevisar | undefined { return sinRevisar.get(id); }
export function paquetesSinRevisar(): PaqueteSinRevisar[] { return [...sinRevisar.values()]; }

const NO = "NO SE PUDO: ";
const verbo: Record<PedidoCapacidades["accion"], string> = { instalar: "instaló", quitar: "quitó", prender: "prendió", apagar: "apagó", actualizar: "actualizó" };
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lo mismo con ids del catálogo (los pasa a los ids de capacidades.json). `delDueno`: lo nombró la persona en su
 *  pedido para instalarlo (no es una propuesta de Nexo): va como "dueño", sin «No ofrecer más» y aunque antes lo haya
 *  marcado así (formato de 51). */
export async function pedirConIds(accion: PedidoCapacidades["accion"], idsCatalogo: string[], programa: string | undefined, que: string, ctx: Contexto, delDueno = false): Promise<ResultadoHerramienta> {
  if (!deps) return { ok: false, texto: `${NO}la puerta del núcleo no está activa.` };
  const ids = deps.idsDelArchivo(idsCatalogo);
  const falta = ids.findIndex((x) => !x);
  if (falta >= 0) return { ok: false, texto: `${NO}${idsCatalogo[falta]} no aparece en Capacidades; probá de nuevo en unos segundos.` };
  return porElNucleo({ accion, capacidades: [...new Set(ids as string[])].sort(), ...(programa ? { programa } : {}) }, que, ctx, delDueno);
}

/** Pide el cambio al núcleo y espera hasta que la persona contesta la tarjeta y el panel lo ejecuta. `que` es el nombre
 *  en palabras ("Blender", "el conector de Blender"). */
export async function porElNucleo(p: Omit<PedidoCapacidades, "pide">, que: string, ctx: Contexto, delDueno = false): Promise<ResultadoHerramienta> {
  const d = deps;
  if (!d) return { ok: false, texto: `${NO}la puerta del núcleo no está activa.` };
  const claves = p.capacidades.map((c) => c.toLowerCase());
  if (p.accion === "instalar" && d.decision(claves) === "no") {
    return { ok: false, respuesta: "no", texto: `${NO}no se instaló ${que}: la persona ya dijo que no en este pedido; en este pedido no se instala nada más. Hacé el pedido sin esa app o decí el límite; no lo instales por otra vía.` };
  }
  // El núcleo acepta solo lo que ve en capacidades.json (actualizar, además, su version_nueva).
  if (p.accion === "instalar" || p.accion === "actualizar") await d.escribirCapacidades().catch(() => {});
  const r = await d.pedir({ ...p, pide: delDueno ? "dueño" : ctx.agente || "nexo" });
  if (!r.ok) {
    return { ok: false, texto: r.noResponde
      ? `${NO}${r.motivo}, así que no se puede pedir la confirmación. Se reinicia en ${REINICIAR_EN}. Decíselo a la persona con esas palabras; no lo intentes por otra vía.`
      : `${NO}${r.motivo}` };
  }
  ctx.progreso?.("Esperando la confirmación en la isla...");
  const espera = d.esperaMs ?? 1000, tope = d.topeMs ?? 17 * 60_000;
  const t0 = Date.now();
  let vuelta = 0, ultimo = "";
  while (Date.now() - t0 < tope) {
    if (ctx.señal?.aborted) return { ok: false, texto: `${NO}el pedido se canceló; la tarjeta queda en la isla hasta que la persona la conteste o venza.` };
    const e = d.ejecucion(r.solicitud);
    if (e?.estado === "lista") {
      if (p.accion === "instalar") d.anotarDecision(claves, true);
      return { ok: true, texto: `HECHO: se ${verbo[p.accion]} ${que}${e.generacion !== undefined ? ` (generación ${e.generacion}, se puede deshacer)` : ""}.`, ...(e.generacion !== undefined ? { generacion: e.generacion } : {}) };
    }
    if (e?.estado === "fallo") return { ok: false, texto: `${NO}${e.error ?? "no se pudo"}.` };
    if (e && (e.estado === "instalando" || e.estado === "quitando")) {
      const t = `${e.estado === "quitando" ? "Quitando" : p.accion === "actualizar" ? "Actualizando" : "Instalando"} ${que}: ${e.etapa ?? "armando"}${e.avance !== undefined ? ` ${e.avance} %` : ""}`;
      if (t !== ultimo) { ultimo = t; ctx.progreso?.(t); }
    } else if (e?.estado === "en_cola" && ultimo !== "cola") { ultimo = "cola"; ctx.progreso?.("Espera a que termine otro cambio del sistema..."); }
    if (!e && vuelta++ % 3 === 0) {
      const s = await d.estado(r.solicitud);
      if (s?.estado === "rechazada") {
        if (p.accion === "instalar") d.anotarDecision(claves, false);
        return { ok: false, respuesta: "no", texto: `${NO}la persona dijo que ahora no: no se ${verbo[p.accion]} ${que}.${p.accion === "instalar" ? " En este pedido no se instala nada más; no lo instales por otra vía." : ""}` };
      }
      if (s?.estado === "vencida") {
        if (p.accion === "instalar") d.anotarDecision(claves, false);
        return { ok: false, respuesta: "vencida", texto: `${NO}nadie contestó la tarjeta a tiempo: no se ${verbo[p.accion]} ${que}.` };
      }
      if (s && ["descartada", "fallo", "no_empezo"].includes(s.estado)) return { ok: false, texto: `${NO}${s.motivo ?? `la solicitud quedó ${s.estado}`}.` };
    }
    await dormir(espera);
  }
  return { ok: false, texto: `${NO}${que} no terminó a tiempo; mirá Capacidades en la app Agentes.` };
}
