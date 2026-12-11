// Pruebas sin pantalla de lo que hace cada orden de C3 con el sí de la isla ya verificado: instalar un programa entero (y
// nada que no esté en la orden), un paquete sin revisar, quitar solo lo que instaló NexOS y de ese programa, y prender o
// apagar sin generación. El catálogo, el instalador y nexos-apply son de mentira.
//   node --test flake/panel/pruebas/ejecutar-ordenes.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";

const { ejecutarOrden } = await import("../servidor/ejecutar-ordenes.ts");
const { NO_COINCIDE } = await import("../servidor/capacidades-ordenes.ts");
type Item = import("../servidor/capacidades-inventario.ts").Item;
type Contexto = import("../servidor/herramientas.ts").Contexto;

const item = (id: string, tipo: Item["tipo"], estado: Item["estado"], extra: Partial<Item> = {}): Item => ({
  id, nombre: id.split(":").pop()!, tipo, que: "", nivel: "nexos", origen: "", permisos: [], version: "1", estado,
  instalado: estado !== "disponible", ...extra,
});
const catalogo = [
  { id: "blender", tipo: "app", programa: "blender", paquete: "unstable.blender" },
  { id: "blender-mcp", tipo: "conector", requiere: "blender", programa: "blender", paquete: "nexos-blender-mcp-1-0-3" },
  { id: "gimp", tipo: "app", programa: "gimp", paquete: "gimp" },
];
const H = "c".repeat(64);
const orden = (accion: string, capacidades: string[], programa?: string) => ({ id: "s-0000000000e1", accion, capacidades, huella: H, aprobada: new Date().toISOString(), ...(programa ? { programa } : {}) }) as never;

function deps(items: Item[], o: { instaladas?: { conectores: Record<string, object>; apps: Record<string, object> }; conector?: (a: { accion: string; nombre: string }, ctx: Contexto) => Promise<{ ok: boolean; texto: string; generacion?: number }> } = {}) {
  const llamadas: string[] = [];
  const aprobadas: string[][] = [];
  const d = {
    items: () => items,
    fuentes: () => ({ catalogo, instaladas: o.instaladas ?? { conectores: {}, apps: {} } }),
    conector: o.conector ?? (async (a: { accion: string; nombre: string }) => { llamadas.push(`conector ${a.accion} ${a.nombre}`); return { ok: true, texto: "HECHO: listo." }; }),
    quitarVarias: async (ids: string[], sueltos: string[], ctx: Contexto) => { llamadas.push(`quitar ${[...ids, ...sueltos].join(" ")} (${ctx.trabajo?.()})`); return { ok: true, texto: "HECHO: quité.", generacion: 99 }; },
    paqueteInstalado: (id: string) => id === "paquete-inkscape" ? "inkscape" : undefined,
    instalarPaquete: async (p: string) => { llamadas.push(`paquete ${p}`); return { ok: true, texto: "HECHO", generacion: 98 }; },
    skill: async (id: string, acc: string) => { llamadas.push(`skill ${acc} ${id}`); return { ok: true, texto: "Listo." }; },
    quitarSkill: async (id: string) => { llamadas.push(`quitar skill ${id}`); return { ok: true, texto: "Listo." }; },
    permiso: async (id: string, herramienta: string, nivel: string) => { llamadas.push(`permiso ${id} ${herramienta} ${nivel}`); return { ok: true, texto: "HECHO" }; },
    sinRevisar: (id: string) => id === "paquete-inkscape" ? { id, paquete: "inkscape", nombre: "Inkscape", version: "1.4", descarga_mb: 90, disco_mb: 300 } : undefined,
    marcarAprobo: (ids: string[]) => { aprobadas.push(ids); },
  };
  return { d, llamadas, aprobadas };
}
const h = () => { const pasos: string[] = []; return { pasos, h: { empezo: () => pasos.push("empezo"), progreso: (p: { etapa?: string; avance?: number }) => pasos.push(`${p.etapa}${p.avance !== undefined ? ` ${p.avance}` : ""}`) } }; };

test("instalar un programa entero: el camino de siempre, una generación, y la tarjeta de ese camino la contesta la orden", async () => {
  const trabajos: string[] = [];
  const items = [item("disponible:blender", "app", "disponible"), item("disponible:blender-mcp", "conector", "disponible")];
  const { d, aprobadas } = deps(items, {
    conector: async (a, ctx) => {
      assert.deepEqual(a, { accion: "instalar", nombre: "blender" });
      if (!(await ctx.confirmar("Instalar Blender", "...", { si: "Instalar", no: "Ahora no", instalar: ["blender", "blender-mcp"] }))) return { ok: false, texto: "NO SE PUDO: no." };
      trabajos.push(ctx.trabajo!());
      ctx.alEmpezarSistema?.();
      ctx.alAvance?.({ etapa: "bajando", avance: 50 });
      return { ok: true, texto: "HECHO: instalé Blender.", generacion: 98 };
    },
  });
  const x = h();
  assert.deepEqual(await ejecutarOrden(orden("instalar", ["blender", "blender-mcp"], "blender"), x.h, d), { ok: true, generacion: 98 });
  assert.deepEqual(trabajos, ["s-0000000000e1"], "el trabajo de nexos-apply lleva el id de la orden");
  assert.deepEqual(x.pasos, ["empezo", "bajando 50"]);
  assert.deepEqual(aprobadas, [["blender", "blender-mcp"]], "lo instalado lo aprobó el dueño en la isla");
});

test("instalar: si el camino quiere instalar algo que no está en la orden, no instala nada", async () => {
  const items = [item("disponible:blender", "app", "disponible"), item("disponible:blender-mcp", "conector", "disponible")];
  let instalo = false;
  const { d } = deps(items, {
    conector: async (_a, ctx) => {
      if (!(await ctx.confirmar("Instalar Blender", "...", { si: "Instalar", no: "Ahora no", instalar: ["blender", "blender-mcp", "gimp"] }))) return { ok: false, texto: "NO SE PUDO: no." };
      instalo = true;
      return { ok: true, texto: "HECHO" };
    },
  });
  assert.deepEqual(await ejecutarOrden(orden("instalar", ["blender", "blender-mcp"], "blender"), h().h, d), { ok: false, error: NO_COINCIDE });
  assert.equal(instalo, false);
});

test("instalar un paquete sin revisar: el que se anotó antes de pedir; si no está anotado, fallo", async () => {
  const { d, llamadas } = deps([]);
  assert.deepEqual(await ejecutarOrden(orden("instalar", ["paquete-inkscape"]), h().h, d), { ok: true, generacion: 98 });
  assert.deepEqual(llamadas, ["paquete inkscape"]);
  const r = await ejecutarOrden(orden("instalar", ["paquete-krita"]), h().h, d);
  assert.equal(r.ok, false);
  assert.match(r.error!, /hay que pedirlo de nuevo/);
});

test("quitar: solo lo que instaló NexOS y de ese programa, todo junto", async () => {
  const items = [item("app:blender", "app", "instalada"), item("conector:blender-mcp", "conector", "prendido"), item("app:gimp", "app", "instalada")];
  const instaladas = { conectores: { "blender-mcp": {} }, apps: { blender: {} } };
  const { d, llamadas } = deps(items, { instaladas });
  assert.deepEqual(await ejecutarOrden(orden("quitar", ["blender", "blender-mcp"], "blender"), h().h, d), { ok: true, generacion: 99 });
  assert.deepEqual(llamadas, ["quitar blender blender-mcp (s-0000000000e1)"], "una sola generación");
  const otro = await ejecutarOrden(orden("quitar", ["gimp"]), h().h, d);
  assert.deepEqual([otro.ok, /no la instaló NexOS/.test(otro.error!)], [false, true], "GIMP no lo instaló NexOS");
  const deOtro = await ejecutarOrden(orden("quitar", ["blender", "blender-mcp"], "gimp"), h().h, d);
  assert.deepEqual([deOtro.ok, /no es de gimp/.test(deOtro.error!)], [false, true]);
  assert.equal(llamadas.length, 1, "lo que falla antes no quita nada");
  // Un paquete instalado fuera del catálogo va en la misma generación.
  assert.deepEqual(await ejecutarOrden(orden("quitar", ["paquete-inkscape"]), h().h, d), { ok: true, generacion: 99 });
  assert.equal(llamadas[1], "quitar inkscape (s-0000000000e1)");
});

test("actualizar: el conector a la versión que vio la persona, con su generación; otra versión o sin versión nueva, fallo", async () => {
  const llamadas: string[] = [];
  const conector = async (a: { accion: string; nombre: string }, ctx: Contexto) => { llamadas.push(`conector ${a.accion} ${a.nombre} ${await ctx.confirmar("Actualizar", "")}`); return { ok: true, texto: "HECHO: actualicé.", generacion: 112 }; };
  const { d } = deps([item("conector:blender-mcp", "conector", "prendido", { version: "1.0.2", versionNueva: "1.0.3" })], { conector });
  const o = (v: Record<string, string>) => ({ ...(orden("actualizar", ["blender-mcp"]) as object), versiones: v }) as never;
  assert.deepEqual(await ejecutarOrden(o({ "blender-mcp": "1.0.3" }), h().h, d), { ok: true, generacion: 112 });
  assert.deepEqual(llamadas, ["conector actualizar blender-mcp true"], "la tarjeta del camino la contesta la orden");
  assert.deepEqual(await ejecutarOrden(o({ "blender-mcp": "1.0.4" }), h().h, d), { ok: false, error: NO_COINCIDE });
  const sinNueva = deps([item("conector:blender-mcp", "conector", "prendido")], { conector }).d;
  assert.match(String((await ejecutarOrden(o({ "blender-mcp": "1.0.3" }), h().h, sinNueva)).error), /ya no tiene una versión nueva/);
  assert.equal(llamadas.length, 1);
});

test("permiso: el nivel de la herramienta del conector, sin generación; quitar una skill propia la guarda aparte, sin tocar el sistema", async () => {
  const items = [item("conector:blender-mcp", "conector", "prendido"), item("skill:mia", "skill", "prendido", { nivel: "persona" }), item("app:gimp", "app", "instalada")];
  const { d, llamadas } = deps(items);
  const permiso = { ...(orden("permiso", ["blender-mcp"]) as object), herramienta: "execute_blender_code", nivel: "apagada" } as never;
  assert.deepEqual(await ejecutarOrden(permiso, h().h, d), { ok: true });
  assert.deepEqual(await ejecutarOrden({ ...(orden("permiso", ["gimp"]) as object), herramienta: "x", nivel: "siempre" } as never, h().h, d), { ok: false, error: "gimp no es un conector instalado" });
  assert.deepEqual(await ejecutarOrden(orden("quitar", ["mia"]), h().h, d), { ok: true });
  assert.deepEqual(llamadas, ["permiso blender-mcp execute_blender_code apagada", "quitar skill skill:mia"], "ni nexos-apply ni generación");
});

test("prender y apagar: el conector por su estado y la skill con su enlace; una app no", async () => {
  const items = [item("conector:blender-mcp", "conector", "apagado"), item("skill:mi-receta", "skill", "prendido", { nivel: "persona" }), item("app:gimp", "app", "instalada")];
  const { d, llamadas } = deps(items);
  assert.deepEqual(await ejecutarOrden(orden("prender", ["blender-mcp"]), h().h, d), { ok: true });
  assert.deepEqual(await ejecutarOrden(orden("apagar", ["mi-receta"]), h().h, d), { ok: true });
  assert.deepEqual(llamadas, ["conector prender blender-mcp", "skill apagar skill:mi-receta"]);
  const app = await ejecutarOrden(orden("apagar", ["gimp"]), h().h, d);
  assert.equal(app.ok, false);
});
