// Pruebas sin pantalla de las órdenes de C3 (instalar, quitar, prender y apagar con el sí de la isla): la cola del sistema
// (una generación por vez), la lectura de compartido/capacidades-ordenes.json, el sí que el panel dio por el socket como
// condición para ejecutar, una sola vez por id aunque el panel se reinicie, y el avance para el núcleo.
//   node --test flake/panel/pruebas/capacidades-ordenes.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const cola = await import("../servidor/cola-sistema.ts");
const ord = await import("../servidor/capacidades-ordenes.ts");
const ap = await import("../servidor/aprobaciones.ts");

const H1 = "a".repeat(64), H2 = "b".repeat(64);
/** Los datos de una solicitud como los arma el núcleo (formato de 51) y su huella. */
const datosDe = (accion: string, capacidades: string[], programa: string | null = null, versiones: Record<string, string | null> = {}) =>
  ({ accion, capacidades: [...capacidades].sort(), programa, versiones: Object.fromEntries(capacidades.map((c) => [c, versiones[c] ?? null])), para: null, pide: "dueño" });
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
const esperar = async (cond: () => boolean, tope = 3000) => { const t0 = Date.now(); while (Date.now() - t0 < tope) { if (cond()) return true; await dormir(20); } return false; };

function raizNueva(): string {
  const r = mkdtempSync(join(tmpdir(), "nexos-ordenes-"));
  mkdirSync(join(r, "compartido"));
  writeFileSync(join(r, "config.json"), "{}");
  return r;
}
const ordenes = (raiz: string, lista: unknown[]) => writeFileSync(join(raiz, "compartido", "capacidades-ordenes.json"), JSON.stringify({ version: 1, ordenes: lista }));
const ejecucion = (raiz: string) => JSON.parse(readFileSync(join(raiz, "panel", "capacidades-ejecucion.json"), "utf8")) as { version: number; ejecuciones: Array<Record<string, unknown>> };

test("cola del sistema: de a uno y en orden; con el candado de otro espera sin empezar; cancelado antes de empezar, sale", async () => {
  let candadoAjeno = true;
  cola.configurarCola({ ocupado: async () => candadoAjeno, esperaMs: 20 });
  const hechos: string[] = [];
  const empezados: string[] = [];
  const trabajo = (id: string, ms: number) => cola.enCola(id, async () => { hechos.push(`${id}:inicio`); await dormir(ms); hechos.push(`${id}:fin`); return id; }, { alEmpezar: () => empezados.push(id) });
  const a = trabajo("a", 60), b = trabajo("b", 10);
  const ctrl = new AbortController();
  const c = cola.enCola("c", async () => "c", { señal: ctrl.signal });
  await dormir(80);
  assert.deepEqual(empezados, [], "con el candado tomado por otro nexos-apply, nada arranca");
  assert.equal(cola.estadoCola().enCurso, "a");
  assert.deepEqual(cola.estadoCola().esperando, ["b", "c"]);
  ctrl.abort();
  await assert.rejects(c, cola.Cancelado);
  candadoAjeno = false;
  assert.deepEqual(await Promise.all([a, b]), ["a", "b"]);
  assert.deepEqual(hechos, ["a:inicio", "a:fin", "b:inicio", "b:fin"], "una generación por vez");
  assert.equal(cola.colaOcupada(), false);
  // Una falla no traba la cola.
  await assert.rejects(cola.enCola("mal", async () => { throw new Error("falló"); }), /falló/);
  assert.equal(await cola.enCola("despues", async () => 1), 1);
  cola.configurarCola({ ocupado: async () => false, esperaMs: 3000 });
});

test("las órdenes: solo las válidas; un enlace no se lee", () => {
  const raiz = raizNueva();
  try {
    const bien = { id: "s-15c2041394de", accion: "instalar", capacidades: ["blender", "blender-mcp"], programa: "blender", huella: H1, aprobada: new Date().toISOString() };
    ordenes(raiz, [bien,
      { ...bien, id: "../x" }, { ...bien, accion: "borrar" }, { ...bien, huella: "corta" }, { ...bien, capacidades: [] },
      { ...bien, capacidades: ["a b"] }, { ...bien, capacidades: ["x", "x"] }, { ...bien, aprobada: "ayer" }, { ...bien, programa: "a/b" }, null]);
    assert.deepEqual(ord.leerOrdenes(raiz).map((o) => o.id), ["s-15c2041394de"]);
    const f = join(raiz, "compartido", "capacidades-ordenes.json");
    writeFileSync(join(raiz, "otro.json"), readFileSync(f));
    rmSync(f);
    symlinkSync(join(raiz, "otro.json"), f);
    assert.deepEqual(ord.leerOrdenes(raiz), []);
    // Lo que mostró la tarjeta contra lo que pide la orden: los datos tienen que dar la huella y pedir lo mismo.
    const datos = datosDe("instalar", ["blender", "blender-mcp"], "blender", { blender: "5.2", "blender-mcp": "1.0.3" });
    const o = { ...bien, huella: ord.huellaDe("instalar", datos)! } as never;
    assert.equal(ord.coincide(o, datos), true);
    assert.equal(ord.coincide(o, { ...datos, versiones: { blender: "5.3", "blender-mcp": "1.0.3" } }), false, "otra versión: otra huella");
    assert.equal(ord.coincide({ ...(o as object), capacidades: ["blender"] } as never, datos), false, "una parte menos en la orden");
    assert.equal(ord.coincide({ ...(o as object), programa: undefined } as never, datos), false, "sin el programa");
    assert.equal(ord.coincide({ ...(o as object), accion: "quitar" } as never, datos), false);
    assert.equal(ord.coincide(o, undefined), false, "sin datos en la tarjeta, no corre");
  } finally { rmSync(raiz, { recursive: true, force: true }); }
});

test("actualizar (núcleo 25c103f): la orden trae la versión nueva de cada capacidad, y tiene que ser la de la tarjeta", () => {
  const raiz = raizNueva();
  try {
    const bien = { id: "s-15c2041394df", accion: "actualizar", capacidades: ["blender-mcp"], versiones: { "blender-mcp": "1.0.3" }, huella: H1, aprobada: new Date().toISOString() };
    ordenes(raiz, [bien, { ...bien, id: "s-000000000a01", versiones: undefined }, { ...bien, id: "s-000000000a02", versiones: { "blender-mcp": "1.0.3", otro: "2" } },
      { ...bien, id: "s-000000000a03", versiones: { otro: "1.0.3" } }, { ...bien, id: "s-000000000a04", versiones: { "blender-mcp": "1 0" } }]);
    assert.deepEqual(ord.leerOrdenes(raiz).map((o) => [o.id, o.versiones]), [["s-15c2041394df", { "blender-mcp": "1.0.3" }]]);
    // Los datos de la solicitud de 51: accion, capacidades, programa, versiones, desde, para (null) y pide.
    const datos = { accion: "actualizar", capacidades: ["blender-mcp"], programa: null, versiones: { "blender-mcp": "1.0.3" }, desde: { "blender-mcp": "1.0.2" }, para: null, pide: "dueño (app)" };
    const o = { ...bien, huella: ord.huellaDe("actualizar", datos)! } as never;
    assert.equal(ord.coincide(o, datos), true);
    assert.equal(ord.coincide({ ...(o as object), versiones: { "blender-mcp": "1.0.4" } } as never, datos), false, "la orden pide otra versión que la de la tarjeta");
    assert.equal(ord.coincide(o, { ...datos, versiones: { "blender-mcp": "1.0.4" } }), false, "otra versión: otra huella");
  } finally { rmSync(raiz, { recursive: true, force: true }); }
});

test("permiso (núcleo 5830446): un conector, la herramienta y el nivel; tienen que ser los de la tarjeta", () => {
  const raiz = raizNueva();
  try {
    const bien = { id: "s-0000000000b1", accion: "permiso", capacidades: ["blender-mcp"], programa: null, herramienta: "execute_blender_code", nivel: "apagada", huella: H1, aprobada: new Date().toISOString() };
    ordenes(raiz, [bien, { ...bien, id: "s-0000000000b2", nivel: "nunca" }, { ...bien, id: "s-0000000000b3", herramienta: "a b" }, { ...bien, id: "s-0000000000b4", capacidades: ["a", "b"] }]);
    assert.deepEqual(ord.leerOrdenes(raiz).map((o) => [o.id, o.herramienta, o.nivel]), [["s-0000000000b1", "execute_blender_code", "apagada"]]);
    const datos = { accion: "permiso", capacidades: ["blender-mcp"], herramienta: "execute_blender_code", nivel: "apagada", desde: "importante", pide: "dueño" };
    const o = { ...ord.leerOrdenes(raiz)[0], huella: ord.huellaDe("permiso", datos)! } as never;
    assert.equal(ord.coincide(o, datos), true);
    assert.equal(ord.coincide({ ...(o as object), nivel: "siempre" } as never, datos), false, "otro nivel que el de la tarjeta");
    assert.equal(ord.coincide({ ...(o as object), herramienta: "get_objects_summary" } as never, datos), false, "otra herramienta");
  } finally { rmSync(raiz, { recursive: true, force: true }); }
});

test("el sí que el panel dio por el socket: solo después de contestar 'si', una vez, con su huella y con los datos de la tarjeta", () => {
  const t0 = Date.now();
  ap.anotarRespuesta("s-000000000001", H1, true, t0, { accion: "instalar", capacidades: ["gimp"] });
  assert.equal(ap.tomarSiVerificado("s-000000000001", H1, t0), undefined, "la isla dijo que sí, pero el núcleo todavía no preguntó");
  assert.equal(ap.contestar({ solicitud: "s-000000000001", huella: H1 }, t0 + 1000).respuesta, "si");
  assert.equal(ap.tomarSiVerificado("s-000000000001", H2, t0 + 2000), undefined, "otra huella");
  assert.deepEqual(ap.tomarSiVerificado("s-000000000001", H1, t0 + 2000), { datos: { accion: "instalar", capacidades: ["gimp"] } });
  assert.equal(ap.tomarSiVerificado("s-000000000001", H1, t0 + 3000), undefined, "se usa una sola vez");
  ap.anotarRespuesta("s-000000000002", H1, false, t0);
  ap.contestar({ solicitud: "s-000000000002", huella: H1 }, t0 + 1000);
  assert.equal(ap.tomarSiVerificado("s-000000000002", H1, t0 + 2000), undefined, "un no nunca da una orden");
  ap.anotarRespuesta("s-000000000003", H1, true, t0);
  ap.contestar({ solicitud: "s-000000000003", huella: H1 }, t0 + 1000);
  assert.equal(ap.tomarSiVerificado("s-000000000003", H1, t0 + 1000 + ap.VIGENCIA_ORDEN_MS + 1), undefined, "la orden tiene que llegar en 2 minutos");
});

test("vigilar: sin el sí del panel, fallo; con datos distintos, fallo; con el sí, en_cola, instalando, avance y lista, una sola vez aunque el panel se reinicie", async () => {
  const raiz = raizNueva();
  const si = new Map<string, { datos?: Record<string, unknown> }>();
  const llamadas: string[] = [];
  const pasos: Array<Record<string, unknown>> = [];
  let soltar: () => void = () => {};
  const ejecutar = async (o: { id: string }, h: { empezo: () => void; progreso: (p: { etapa?: "bajando" | "armando" | "aplicando"; avance?: number }) => void }) => {
    llamadas.push(o.id);
    await new Promise<void>((r) => { soltar = r; });
    h.empezo();
    pasos.push(ejecucion(raiz).ejecuciones.find((e) => e.id === o.id)!);
    h.progreso({ etapa: "bajando", avance: 40 });
    await dormir(600);
    pasos.push(ejecucion(raiz).ejecuciones.find((e) => e.id === o.id)!);
    h.progreso({ etapa: "aplicando", avance: 70 });
    await dormir(600);
    pasos.push(ejecucion(raiz).ejecuciones.find((e) => e.id === o.id)!);
    return { ok: true, generacion: 97 };
  };
  const tomar = (id: string, huella: string) => { const v = si.get(`${id}|${huella}`); si.delete(`${id}|${huella}`); return v; };
  const ahora = new Date().toISOString();
  const vieja = new Date(Date.now() - ord.ORDEN_VIEJA_MS - 60_000).toISOString();
  const dGimp = datosDe("instalar", ["gimp"], null, { gimp: "3.0.4" }), hGimp = ord.huellaDe("instalar", dGimp)!;
  const dVlc = datosDe("instalar", ["vlc"]), hVlc = ord.huellaDe("instalar", dVlc)!;
  si.set(`s-00000000000a|${hGimp}`, { datos: dGimp });
  si.set(`s-00000000000b|${hVlc}`, { datos: dVlc });
  ordenes(raiz, [
    { id: "s-00000000000a", accion: "instalar", capacidades: ["gimp"], huella: hGimp, aprobada: ahora },
    // La tarjeta dijo VLC (con su huella), pero la orden pide GIMP con esa misma huella.
    { id: "s-00000000000b", accion: "instalar", capacidades: ["gimp"], huella: hVlc, aprobada: ahora },
    { id: "s-00000000000c", accion: "quitar", capacidades: ["vlc"], huella: H1, aprobada: ahora },
    { id: "s-00000000000d", accion: "instalar", capacidades: ["inkscape"], huella: H1, aprobada: vieja },
  ]);
  const ej = new ord.Ejecuciones(raiz);
  const alTerminar: string[] = [];
  const v = ord.vigilarOrdenes({ raiz, ejecuciones: ej, siVerificado: tomar, ejecutar: ejecutar as never, alTerminar: async (o) => { await dormir(50); alTerminar.push(String(ejecucion(raiz).ejecuciones.find((e) => e.id === o.id)?.estado)); } });
  try {
    const de = (id: string) => ejecucion(raiz).ejecuciones.find((e) => e.id === id);
    assert.equal(de("s-00000000000a")?.estado, "en_cola");
    assert.equal(de("s-00000000000b")?.estado, "fallo");
    assert.equal(de("s-00000000000b")?.error, ord.NO_COINCIDE);
    assert.equal(de("s-00000000000c")?.estado, "fallo");
    assert.equal(de("s-00000000000c")?.error, ord.NO_TIENE_EL_SI);
    assert.equal(de("s-00000000000d"), undefined, "una orden vieja de antes de un reinicio no se toca ni se contesta");
    v.revisar();
    assert.deepEqual(llamadas, ["s-00000000000a"], "una vez por id");
    soltar();
    assert.ok(await esperar(() => de("s-00000000000a")?.estado === "lista"));
    const fin = de("s-00000000000a")!;
    assert.equal(fin.generacion, 97);
    assert.ok(typeof fin.terminada === "string");
    assert.equal(fin.etapa, undefined, "lo final va sin etapa");
    assert.deepEqual(alTerminar, ["instalando"], "capacidades.json se reescribe antes de anotar lista");
    assert.deepEqual(pasos, [
      { id: "s-00000000000a", estado: "instalando", etapa: "armando" },
      { id: "s-00000000000a", estado: "instalando", etapa: "bajando", avance: 40 },
      { id: "s-00000000000a", estado: "instalando", etapa: "aplicando" },
    ], "instalando lleva siempre su etapa; el avance, solo bajando");
  } finally { v.parar(); }
  // El panel se reinicia: la orden sigue en el archivo del núcleo, pero ya está anotada y no se repite.
  const ej2 = new ord.Ejecuciones(raiz);
  assert.equal(ej2.tiene("s-00000000000a"), true);
  si.set(`s-00000000000a|${hGimp}`, { datos: dGimp });
  const v2 = ord.vigilarOrdenes({ raiz, ejecuciones: ej2, siVerificado: tomar, ejecutar: ejecutar as never });
  v2.parar();
  assert.deepEqual(llamadas, ["s-00000000000a"]);
  // El avance se anota con el estado de trabajo (y solo después de empezar).
  const ej3 = new ord.Ejecuciones(raizNueva());
  ej3.poner({ id: "x1", estado: "instalando", etapa: "bajando", avance: 140.6, error: "bajando de https://cache.nixos.org/abc en /nix/store/xyz" });
  assert.deepEqual(ej3.ver("x1"), { id: "x1", estado: "instalando", etapa: "bajando", avance: 100, error: "bajando de (dirección) en (ruta)" });
  rmSync(raiz, { recursive: true, force: true });
});

test("el avance que da nexos-apply: AVANCE con la etapa y, solo bajando, el porcentaje por bytes", () => {
  const a = new ord.AvanceNix();
  assert.equal(a.linea("building the system configuration..."), false, "lo demás no es avance");
  assert.equal(a.linea('AVANCE {"etapa": "bajando", "avance": 25}'), true);
  assert.deepEqual([a.etapa, a.avance], ["bajando", 25]);
  assert.equal(a.linea('AVANCE {"etapa": "bajando", "avance": 25}'), false, "sin cambio");
  a.linea('AVANCE {"etapa": "armando", "avance": 80}');
  assert.deepEqual([a.etapa, a.avance], ["armando", undefined], "fuera de bajando, sin número");
  assert.equal(a.linea('AVANCE {"etapa": "otra"}'), false);
  assert.equal(a.linea("AVANCE {roto"), false);
});

test("la huella: el caso fijo de 51 y los mismos escapes que Python", () => {
  const datos = { accion: "instalar", capacidades: ["blender"], programa: null, versiones: { blender: "5.2" }, para: null, pide: "dueño" };
  assert.equal(ord.canon({ tipo: "instalar", datos }), '{"datos":{"accion":"instalar","capacidades":["blender"],"para":null,"pide":"dueño","programa":null,"versiones":{"blender":"5.2"}},"tipo":"instalar"}');
  assert.equal(ord.huellaDe("instalar", datos), "ab3046bea7b4e41c3e4d137d69206d87a17150662866817b90172e31ae461158");
  // json.dumps("".join(chr(i) for i in range(32)) + '"\\/\x7f\u2028á', ensure_ascii=False) en Python 3:
  const control = Array.from({ length: 32 }, (_, i) => String.fromCharCode(i)).join("") + '"\\/\x7f\u2028á';
  assert.equal(ord.canon(control), '"\\u0000\\u0001\\u0002\\u0003\\u0004\\u0005\\u0006\\u0007\\b\\t\\n\\u000b\\f\\r\\u000e\\u000f\\u0010\\u0011\\u0012\\u0013\\u0014\\u0015\\u0016\\u0017\\u0018\\u0019\\u001a\\u001b\\u001c\\u001d\\u001e\\u001f\\"\\\\/\x7f\u2028á"');
  assert.equal(ord.canon({ b: [1, true, null], a: { d: "x", c: -3 } }), '{"a":{"c":-3,"d":"x"},"b":[1,true,null]}');
  assert.throws(() => ord.canon({ v: 5.2 }), /enteros/, "un decimal no tiene forma canónica");
  assert.throws(() => ord.canon("\ud800"), /sustituto/);
  assert.equal(ord.huellaDe("instalar", { v: 1.5 }), null);
});

test("auditoría final, A1: antes de ejecutar, el núcleo tiene que tener la solicitud en curso; si no la conoce o no contesta, fallo", async () => {
  const raiz = raizNueva();
  const llamadas: string[] = [];
  const ejecutar = async (o: { id: string }) => { llamadas.push(o.id); return { ok: true, generacion: 5 }; };
  const si = new Map<string, { datos: Record<string, unknown> }>();
  const ids = ["s-0000000000e1", "s-0000000000e2", "s-0000000000e3", "s-0000000000e4", "s-0000000000e5"];
  const d = datosDe("instalar", ["gimp"]), h = ord.huellaDe("instalar", d)!;
  for (const id of ids) si.set(`${id}|${h}`, { datos: d });
  const ahora = new Date().toISOString();
  ordenes(raiz, ids.map((id) => ({ id, accion: "instalar", capacidades: ["gimp"], huella: h, aprobada: ahora })));
  const estados: Record<string, { estado: string; huella?: string } | null> = {
    [ids[0]]: { estado: "en_curso", huella: h }, [ids[1]]: { estado: "aplicando", huella: h }, [ids[2]]: { estado: "esperando", huella: h }, [ids[3]]: null,
    [ids[4]]: { estado: "en_curso", huella: "f".repeat(64) },   // en curso, pero otra solicitud: otra huella
  };
  const preguntadas: string[] = [];
  const v = ord.vigilarOrdenes({
    raiz, ejecuciones: new ord.Ejecuciones(raiz), ejecutar: ejecutar as never,
    siVerificado: (id, huella) => { const x = si.get(`${id}|${huella}`); si.delete(`${id}|${huella}`); return x; },
    estadoNucleo: async (id) => { preguntadas.push(id); return estados[id]; },
  });
  try {
    const de = (id: string) => ejecucion(raiz).ejecuciones.find((e) => e.id === id);
    assert.ok(await esperar(() => ids.every((id) => ["lista", "fallo"].includes(String(de(id)?.estado)))));
    assert.deepEqual(preguntadas.sort(), [...ids].sort());
    assert.deepEqual(llamadas.sort(), [ids[0], ids[1]], "solo lo que el núcleo tiene en curso");
    assert.equal(de(ids[2])?.error, ord.NO_EN_CURSO, "una orden escrita por fuera: el núcleo no la tiene en curso");
    assert.equal(de(ids[3])?.error, ord.NUCLEO_CALLADO);
    assert.equal(de(ids[4])?.error, ord.NO_EN_CURSO, "con otra huella, tampoco");
  } finally { v.parar(); rmSync(raiz, { recursive: true, force: true }); }
});
