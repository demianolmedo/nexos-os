// Órdenes de C3: lo que hace cada acción con el sí de la isla ya verificado (capacidades-ordenes.ts decide SI corre; esto,
// QUÉ hace). Instalar usa el camino de siempre (el programa entero en una generación, o cada entrada del catálogo), y la
// "tarjeta" que ese camino pide la contesta la orden: sí solo si todo lo que se iba a instalar está en la orden. Quitar,
// solo lo que instaló NexOS y de ese programa, en una sola generación. Actualizar, la versión nueva de un conector
// instalado, solo si es la misma que vio la persona. Prender, apagar, el permiso de una herramienta y quitar una skill
// propia (a skills-quitadas), sin generación.
import type { Orden, Resultado, Etapa } from "./capacidades-ordenes.ts";
import { NO_COINCIDE, errorCorto } from "./capacidades-ordenes.ts";
import type { Contexto, ResultadoHerramienta } from "./herramientas.ts";
import type { Item } from "./capacidades-inventario.ts";
import type { Fuentes, PaqueteSinRevisar } from "./capacidades-nucleo.ts";
import { resolverIds } from "./capacidades-nucleo.ts";
import { esMotor, motorDe } from "./motores-a-pedido.ts";

export type DepsOrden = {
  items: () => Item[];
  fuentes: () => Fuentes;
  /** accionConector de capacidades.ts con el instalador del panel (instaladorCon del mismo ctx). */
  conector: (a: { accion: string; nombre: string }, ctx: Contexto) => Promise<ResultadoHerramienta>;
  /** Quitar varias entradas del catálogo y paquetes sueltos en una sola generación (capacidades.quitarEntradas). */
  quitarVarias: (idsCatalogo: string[], paquetes: string[], ctx: Contexto) => Promise<ResultadoHerramienta>;
  /** El paquete instalado (apps.json) de un id "paquete-…" (lo instalado con instalar_app fuera del catálogo). */
  paqueteInstalado: (id: string) => string | undefined;
  /** Instalar un paquete sin revisar (nexos-apply instalar <paquete>). */
  instalarPaquete: (paquete: string, ctx: Contexto) => Promise<ResultadoHerramienta>;
  /** Prender o apagar una skill (sin generación). */
  skill: (idItem: string, acc: "prender" | "apagar") => Promise<{ ok: boolean; texto: string }>;
  /** Quitar una skill propia de la persona: a ~/.agents/skills-quitadas (sin generación). */
  quitarSkill: (idItem: string) => Promise<{ ok: boolean; texto: string }>;
  /** El permiso de una herramienta de un conector instalado (por su id del catálogo). */
  permiso: (idCatalogo: string, herramienta: string, nivel: "importante" | "siempre" | "apagada") => Promise<{ ok: boolean; texto: string }>;
  /** El paquete sin revisar que se anotó antes de pedir la solicitud (por su id "paquete-…"). */
  sinRevisar: (id: string) => PaqueteSinRevisar | undefined;
  /** Lo instalado con la orden lo aprobó el dueño en la isla. */
  marcarAprobo: (idsCatalogo: string[]) => void;
  /** Motores a pedido: apps.json (lo que puso NexOS) y si el programa del motor ya está en el sistema. */
  apps: () => string[];
  motorEnSistema: (binario: string) => boolean;
  /** Instalar el paquete de un motor (nexos-apply instalar unstable.codex): su propia generación. */
  instalarMotor: (paquete: string, ctx: Contexto) => Promise<ResultadoHerramienta>;
};

/** El id del catálogo de una entrada del inventario ("app:gimp", "conector:blender-mcp", "disponible:skills-firefox"). */
const delCatalogoDe = (it: Item): string | null => /^(app|conector|disponible):/.test(it.id) ? it.id.replace(/^(app|conector|disponible):/, "") : null;
const motivo = (r: ResultadoHerramienta) => errorCorto(r.texto.split("\n")[0].replace(/^(HECHO|NO SE PUDO):?\s*/, "")) || "no se pudo";

export async function ejecutarOrden(o: Orden, h: { empezo: () => void; progreso: (p: { etapa?: Etapa; avance?: number }) => void }, d: DepsOrden): Promise<Resultado> {
  const { porId, delCatalogo } = resolverIds(d.items(), d.fuentes());
  const permitidas = new Set(o.capacidades);
  let fuera = false;
  const cubiertas = new Set<string>();   // lo que ya instaló un llamado anterior de esta orden
  let paso = 0;
  let generacion: number | undefined;
  const ctx: Contexto = {
    imagenAlModelo: false,
    // Cada nexos-apply de la orden lleva su id de trabajo (el de la orden, y -2, -3… si hace falta más de uno).
    trabajo: () => (++paso === 1 ? o.id : `${o.id}-${paso}`),
    // M4: el cambio de esta orden se puede cancelar desde la app (solicitud "cancelar" con el id de la orden).
    orden: o.id,
    alEmpezarSistema: h.empezo,
    alAvance: (a) => h.progreso(a),
    // La tarjeta ya se contestó en la isla. El camino de instalar pide confirmar con la lista exacta de lo que va a
    // instalar: sí solo si cada cosa está en la orden.
    confirmar: async (_accion, _detalle, op) => {
      if (o.accion !== "instalar") return true;
      const crudos = (op?.instalar ?? []).map((c) => String(c).toLowerCase());
      const ids = crudos.map((x) => delCatalogo.get(x) ?? x);
      const ok = ids.length > 0 && ids.every((x) => permitidas.has(x));
      if (!ok) fuera = true;
      else for (const c of crudos) cubiertas.add(c);
      return ok;
    },
  };
  const anotarGen = (r: ResultadoHerramienta) => { if (r.generacion !== undefined) generacion = r.generacion; };
  const fallo = (error: string): Resultado => ({ ok: false, error });
  const listo = (): Resultado => ({ ok: true, ...(generacion !== undefined ? { generacion } : {}) });

  if (o.accion === "instalar") {
    // Los motores a pedido: el paquete del motor por nexos-apply (lo que ya está, no se vuelve a instalar).
    for (const id of o.capacidades.filter(esMotor)) {
      const m = motorDe(id)!;
      if (d.apps().includes(m.paquete) || d.motorEnSistema(m.binario)) continue;
      const r = await d.instalarMotor(m.paquete, ctx);
      anotarGen(r);
      if (!r.ok) return fallo(motivo(r));
    }
    for (const id of o.capacidades.filter((c) => c.startsWith("paquete-"))) {
      const p = d.sinRevisar(id);
      if (!p) return fallo(`no está anotado el paquete ${id}; hay que pedirlo de nuevo`);
      const r = await d.instalarPaquete(p.paquete, ctx);
      anotarGen(r);
      if (!r.ok) return fallo(motivo(r));
    }
    const delCat = o.capacidades.filter((c) => !c.startsWith("paquete-") && !esMotor(c));
    if (delCat.length) {
      // Un programa entero: el camino de siempre instala lo que le falta, en una sola generación.
      const nombres = o.programa ? [o.programa] : delCat.map((id) => { const e = porId.get(id); return e ? delCatalogoDe(e.it) : null; });
      const sin = nombres.findIndex((n) => !n);
      if (sin >= 0) return fallo(`${delCat[sin]} no se instala desde NexOS`);
      for (const nombre of nombres as string[]) {
        if (cubiertas.has(nombre)) continue;   // vino con lo anterior (las skills de una app)
        const r = await d.conector({ accion: "instalar", nombre }, ctx);
        anotarGen(r);
        if (fuera) return fallo(NO_COINCIDE);
        if (!r.ok) return fallo(motivo(r));
      }
      d.marcarAprobo(delCat.map((id) => { const e = porId.get(id); return e ? delCatalogoDe(e.it) : null; }).filter((x): x is string => !!x));
    }
    return listo();
  }

  if (o.accion === "permiso") {
    const e = porId.get(o.capacidades[0]);
    if (!e || !e.it.id.startsWith("conector:")) return fallo(`${o.capacidades[0]} no es un conector instalado`);
    const r = await d.permiso(e.it.id.slice("conector:".length), o.herramienta!, o.nivel!);
    return r.ok ? listo() : fallo(motivo(r));
  }

  if (o.accion === "quitar") {
    const catalogo: string[] = [];
    const sueltos: string[] = [];
    // Las skills propias de la persona: se guardan en skills-quitadas, sin tocar el sistema.
    const propias = o.capacidades.filter((id) => { const e = porId.get(id); return !!e && e.it.tipo === "skill" && e.it.id.startsWith("skill:") && e.instaladaPor === "por_fuera"; });
    for (const id of propias) {
      const r = await d.quitarSkill(porId.get(id)!.it.id);
      if (!r.ok) return fallo(errorCorto(r.texto) || "no se pudo");
    }
    if (propias.length === o.capacidades.length) return listo();
    for (const id of o.capacidades.filter((x) => !propias.includes(x))) {
      // Un motor a pedido se quita solo si lo puso NexOS (su paquete en apps.json).
      if (esMotor(id)) {
        const m = motorDe(id)!;
        if (!d.apps().includes(m.paquete)) return fallo(`${m.nombre} no lo instaló NexOS: no se quita desde acá`);
        sueltos.push(m.paquete);
        continue;
      }
      if (id.startsWith("paquete-")) {
        const p = d.paqueteInstalado(id);
        if (!p) return fallo(`${id} ya no está instalada`);
        sueltos.push(p);
        continue;
      }
      const e = porId.get(id);
      if (!e) return fallo(`${id} ya no está instalada`);
      if (e.instaladaPor !== "nexos") return fallo(`${e.it.nombre} no la instaló NexOS: no se quita desde acá`);
      if (o.programa && e.programa !== o.programa) return fallo(`${e.it.nombre} no es de ${o.programa}`);
      const c = delCatalogoDe(e.it);
      // Las carpetas de skills de un paquete del catálogo se van con su paquete (que también viene en la orden).
      if (c) catalogo.push(c);
      else if (!(e.it.tipo === "skill" && e.it.sistema)) return fallo(`${e.it.nombre} no se quita desde NexOS`);
    }
    if (!catalogo.length && !sueltos.length) return fallo("no hay nada que quitar");
    const r = await d.quitarVarias(catalogo, sueltos, ctx);
    anotarGen(r);
    return r.ok ? listo() : fallo(motivo(r));
  }

  if (o.accion === "actualizar") {
    // Como instalar la versión nueva (accionConector actualizar: el paquete nuevo, quita el viejo y anota la versión).
    for (const id of o.capacidades) {
      const e = porId.get(id);
      if (!e || !e.it.id.startsWith("conector:")) return fallo(`${id} no es un conector instalado`);
      if (e.it.versionNueva !== o.versiones?.[id]) return fallo(e.it.versionNueva ? NO_COINCIDE : `${e.it.nombre} ya no tiene una versión nueva`);
      const r = await d.conector({ accion: "actualizar", nombre: e.it.id.slice("conector:".length) }, ctx);
      anotarGen(r);
      if (!r.ok) return fallo(motivo(r));
    }
    return listo();
  }

  // Prender y apagar: el conector por su estado; la skill, con su enlace.
  for (const id of o.capacidades) {
    const e = porId.get(id);
    if (!e) return fallo(`${id} no está instalada`);
    const acc = o.accion as "prender" | "apagar";
    if (e.it.id.startsWith("conector:")) {
      const r = await d.conector({ accion: acc, nombre: e.it.id.slice("conector:".length) }, ctx);
      if (!r.ok) return fallo(motivo(r));
    } else if (e.it.tipo === "skill") {
      const r = await d.skill(e.it.id, acc);
      if (!r.ok) return fallo(errorCorto(r.texto) || "no se pudo");
    } else return fallo(`${e.it.nombre} no se ${acc === "prender" ? "prende" : "apaga"}: es una app`);
  }
  return listo();
}
