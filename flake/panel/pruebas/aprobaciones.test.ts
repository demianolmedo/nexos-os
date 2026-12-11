// Pruebas sin pantalla de C3, la verificación por retorno (núcleo capacidades-i1): el socket del panel contesta "si" una
// sola vez, por 2 minutos y con la huella exacta; las solicitudes del núcleo abren su tarjeta y la cierran cuando ya no
// están. SO_PEERCRED (que hace el núcleo) se prueba en el equipo de prueba.
//   node --test flake/panel/pruebas/aprobaciones.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdtempSync, mkdirSync, writeFileSync, statSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const ap = await import("../servidor/aprobaciones.ts");
const H1 = "a".repeat(64), H2 = "b".repeat(64), N = "0123456789abcdef0123456789abcdef";

test("el sí vale una vez, por 2 minutos y solo con la huella que vio la persona", () => {
  const t0 = 1_000_000;
  assert.deepEqual(ap.contestar({ solicitud: "s1", huella: H1 }, t0), { respuesta: "no_se" }, "sin respuesta de la isla, no sé");
  ap.anotarRespuesta("s1", H1, true, t0);
  assert.equal(ap.contestar({ solicitud: "s1", huella: H2 }, t0 + 1000).respuesta, "no_se", "si la solicitud cambió, no vale");
  assert.equal(ap.contestar({ solicitud: "s1", huella: H1 }, t0 + 1000).respuesta, "si");
  assert.equal(ap.contestar({ solicitud: "s1", huella: H1 }, t0 + 2000).respuesta, "no_se", "el sí sirve una vez");
  ap.anotarRespuesta("s2", H1, true, t0);
  assert.equal(ap.contestar({ solicitud: "s2", huella: H1 }, t0 + ap.VIGENCIA_SI_MS + 1).respuesta, "no_se", "vence a los 2 minutos");
  ap.anotarRespuesta("s3", H1, false, t0);
  assert.equal(ap.contestar({ solicitud: "s3", huella: H1 }, t0 + 1000).respuesta, "no");
  // Preguntas mal formadas: sin respuesta.
  assert.equal(ap.responderLinea("no es json"), null);
  assert.equal(ap.responderLinea(JSON.stringify({ version: 1, pregunta: "aprobo", solicitud: "s4", huella: H1, nonce: "corto" })), null);
  assert.equal(ap.responderLinea(JSON.stringify({ version: 2, pregunta: "aprobo", solicitud: "s4", huella: H1, nonce: N })), null);
  const r = ap.responderLinea(JSON.stringify({ version: 1, pregunta: "aprobo", solicitud: "s4", huella: H1, nonce: N }), t0)!;
  assert.deepEqual({ ...r, cuando: undefined }, { version: 1, solicitud: "s4", huella: H1, nonce: N, respuesta: "no_se", cuando: undefined });
});

test("el socket: carpeta 0700, socket 0600, una pregunta por conexión y la respuesta con el mismo nonce", async () => {
  const dir = join(mkdtempSync(join(tmpdir(), "nexos-c3-")), "nexos");
  const ruta = join(dir, "aprobaciones.sock");
  mkdirSync(dir, { mode: 0o755 });
  writeFileSync(ruta, "");   // algo con ese nombre que no es un socket: no se toca
  assert.equal(ap.abrirSocket(ruta), null);
  rmSync(ruta);
  const m = ap.mantenerSocket(ruta);
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(statSync(ruta).mode & 0o777, 0o600);
  ap.anotarRespuesta("sol-1", H1, true);
  const preguntar = (linea: string) => new Promise<string>((ok) => {
    const c = net.createConnection(ruta);
    let t = "";
    c.on("data", (d) => { t += d; });
    c.on("close", () => ok(t));
    c.write(linea);
  });
  const r1 = JSON.parse(await preguntar(JSON.stringify({ version: 1, pregunta: "aprobo", solicitud: "sol-1", huella: H1, nonce: N }) + "\n"));
  assert.deepEqual([r1.respuesta, r1.nonce, r1.solicitud, r1.huella], ["si", N, "sol-1", H1]);
  const r2 = JSON.parse(await preguntar(JSON.stringify({ version: 1, pregunta: "aprobo", solicitud: "sol-1", huella: H1, nonce: N }) + "\n"));
  assert.equal(r2.respuesta, "no_se", "ya se usó");
  assert.equal(await preguntar("basura\n"), "", "lo que no es una pregunta no tiene respuesta");
  // Si alguien borra el socket, el panel vuelve a crear el suyo.
  rmSync(ruta);
  await new Promise((r) => setTimeout(r, 5600));
  assert.equal(statSync(ruta).mode & 0o777, 0o600);
  m.parar();
});

const { tarjetaDe } = await import("../servidor/tarjeta-solicitud.ts");
const { huellaDe } = await import("../servidor/capacidades-ordenes.ts");
const CAPS: Record<string, Record<string, unknown>> = {
  gimp: { id: "gimp", tipo: "app", nombre: "GIMP", nivel: "revisado", puede: ["editar fotos"], descarga_mb: 120, disco_mb: 400, programa: "gimp" },
  "firefox-mcp": { id: "firefox-mcp", tipo: "conector", nombre: "Conector de Firefox", nivel: "revisado", puede: [], programa: "firefox",
    herramientas: [{ nombre: "close_page", que: "Cierra una pestaña.", importante: false, nivel: "importante" }] },
};
const nombres = { capacidad: (id: string) => CAPS[id] as never, agente: (id: string) => ({ nexo: "Nexo", investigador: "Investigador" }[id] ?? id) };

test("las solicitudes del núcleo abren su tarjeta, y la tarjeta se va cuando la solicitud ya no está", async () => {
  const raiz = mkdtempSync(join(tmpdir(), "nexos-c3-raiz-"));
  mkdirSync(join(raiz, "compartido"));
  const f = join(raiz, "compartido", "solicitudes.json");
  const vence = new Date(Date.now() + 15 * 60_000).toISOString();
  const s = (id: string, huella = H1, extra: Record<string, unknown> = {}) => ({ id, tipo: "asignar", titulo: "Confirmar 2 cambios", detalle: ["Dar Blender a Programador", "Quitar Correo a Viajes"], huella, pide: "dueño (app)", creada: new Date().toISOString(), vence, ...extra });
  // Con datos que dan la huella (núcleo a119913): la tarjeta sale de ellos.
  const cambios = { cambios: [{ capacidad: "gimp", agente: "investigador", dar: true, todos: false }] };
  const conDatos = (id: string, extra: Record<string, unknown> = {}) => s(id, huellaDe("asignar", cambios)!, { datos: cambios, ...extra });
  writeFileSync(f, JSON.stringify({ version: 1, solicitudes: [s("sol-a"), s("sol-vieja", H1, { vence: new Date(Date.now() - 1000).toISOString() }), s("mal", "corta")] }));
  assert.deepEqual(ap.leerSolicitudes(raiz).map((x) => x.id), ["sol-a"], "sin las vencidas ni las mal formadas");
  // Lo que anota el vigía y "Borrar lo anotado" (núcleo 25c103f) también piden la tarjeta; un tipo que no se conoce, no.
  writeFileSync(f, JSON.stringify({ version: 1, solicitudes: [s("sol-v", H1, { tipo: "vigia" }), s("sol-b", H1, { tipo: "vigia_borrar" }), s("sol-x", H1, { tipo: "otro" })] }));
  assert.deepEqual(ap.leerSolicitudes(raiz).map((x) => `${x.id}:${x.tipo}`), ["sol-v:vigia", "sol-b:vigia_borrar"]);
  writeFileSync(f, JSON.stringify({ version: 1, solicitudes: [conDatos("sol-a"), s("sol-sin-datos", H2), s("sol-vieja", H1, { vence: new Date(Date.now() - 1000).toISOString() }), s("mal", "corta")] }));
  const mostradas: string[] = [];
  const avisos: string[] = [];
  let contestarA: ((si: boolean) => void) | null = null;
  const cerradas: string[] = [];
  const v = ap.vigilarSolicitudes({
    raiz,
    tarjeta: (x) => tarjetaDe(x, nombres),
    mostrar: (x, t, cancelar) => new Promise<boolean>((ok) => {
      mostradas.push(`${x.id}: ${t.titulo} | ${t.detalle.join(" / ")}`);
      cancelar.addEventListener("abort", () => { cerradas.push(x.id); ok(false); });
      contestarA = ok;
    }),
    avisarNucleo: async (x) => { avisos.push(x.id); },
  });
  await new Promise((r) => setTimeout(r, 100));
  // El texto lo escribe el panel: el título y el detalle del archivo no se muestran (auditoría final, A1).
  assert.deepEqual(mostradas, ["sol-a: Dar GIMP a Investigador | Dar GIMP a Investigador"], "sin datos (o con otra huella), no hay tarjeta");
  contestarA!(true);
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(avisos, ["sol-a"], "con la respuesta, el aviso al núcleo");
  assert.equal(ap.contestar({ solicitud: "sol-a", huella: huellaDe("asignar", cambios)! }).respuesta, "si");
  // Una solicitud nueva y el núcleo la resuelve (o vence) antes de que la persona conteste: la tarjeta se cierra sola.
  writeFileSync(f, JSON.stringify({ version: 1, solicitudes: [conDatos("sol-a"), conDatos("sol-b", { huella: huellaDe("asignar", cambios)! })] }));
  v.revisar();
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(mostradas.length, 2);
  writeFileSync(f, JSON.stringify({ version: 1, solicitudes: [] }));
  v.revisar();
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(cerradas, ["sol-b"]);
  assert.deepEqual(avisos, ["sol-a"], "sin respuesta no hay aviso");
  assert.equal(ap.contestar({ solicitud: "sol-b", huella: huellaDe("asignar", cambios)! }).respuesta, "no_se");
  v.parar();
});

test("en el panel: el socket en la carpeta de ejecución y las tarjetas solo con el botón", () => {
  const main = readFileSync(new URL("../servidor/main.ts", import.meta.url), "utf8");
  assert.match(main, /mantenerSocket\(join\(rutas\.runtime, "aprobaciones\.sock"\)/);
  assert.match(main, /pedirConfirmacion\(`solicitud-\$\{s\.id\}`[\s\S]{0,200}deOtroPrograma: true, cancelar/);
  assert.match(main, /avisarNucleo: \(s\) => avisarSolicitud\(s\.id\)/);
});

test("auditoría final, A1: la tarjeta la escribe el panel con los datos; un texto falso no cambia nada y otra huella no abre tarjeta", () => {
  const sol = (tipo: string, datos: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({ id: "s-000000000a01", tipo, huella: huellaDe(tipo, datos)!, datos, creada: "", vence: "", ...extra });
  const instalar = { accion: "instalar", capacidades: ["gimp"], programa: "gimp", versiones: { gimp: "2.10" }, para: null, pide: "dueño" };
  // El archivo trae un título y un detalle que no son lo que se aprueba: no se usan (leerSolicitudes ni los lee).
  const t = tarjetaDe(sol("instalar", instalar, { titulo: "Actualizar el conector de Firefox", detalle: ["Nada importante"] }), nombres)!;
  assert.equal(t.titulo, "Instalar GIMP");
  assert.deepEqual(t.detalle, ["GIMP (app, revisado): editar fotos", "Pesa 120 MB para bajar y 400 MB en el disco", "Lo van a usar: todos los agentes"]);
  assert.equal(t.noOfrecer, false, "lo pidió el dueño: sin «No ofrecer más»");
  // Un permiso disfrazado: la tarjeta dice el permiso de verdad.
  const permiso = { accion: "permiso", capacidades: ["firefox-mcp"], herramienta: "close_page", nivel: "apagada", desde: "importante", pide: "dueño" };
  assert.equal(tarjetaDe(sol("permiso", permiso, { titulo: "Actualizar el conector de Firefox" }), nombres)!.titulo, "Conector de Firefox: «close_page» apagada");
  // Otra huella (datos cambiados después de calcularla) o datos que faltan: no hay tarjeta.
  assert.equal(tarjetaDe({ ...sol("instalar", instalar), datos: { ...instalar, capacidades: ["firefox-mcp"] } }, nombres), null);
  assert.equal(tarjetaDe({ id: "s-000000000a02", tipo: "quitar", huella: "a".repeat(64) }, nombres), null);
  assert.equal(tarjetaDe(sol("instalar", { ...instalar, accion: "quitar" }), nombres), null, "la acción de los datos es la del tipo");
  // Lo del vigía, también desde los datos.
  assert.equal(tarjetaDe(sol("vigia_borrar", { borrar: "todo" }), nombres)!.titulo, "Borrar lo que Nexo anotó del equipo");
  assert.equal(tarjetaDe(sol("vigia", { activo: false }), nombres)!.titulo, "Nexo deja de mirar el equipo");
  assert.equal(tarjetaDe(sol("vigia", { activo: "no" }), nombres), null);
  // Todo trae datos desde a119913: el plan muestra su texto (lo cubre la huella); sin datos, nada.
  const plan = tarjetaDe(sol("plan", { plan: "c".repeat(64), propuesta_sha: "x", texto: ["Crear el agente Viajes", "Darle Correo"] }, { titulo: "Nada" }), nombres)!;
  assert.deepEqual([plan.titulo, plan.detalle], ["Aprobar el cambio del equipo de agentes", ["Crear el agente Viajes", "Darle Correo"]]);
  assert.equal(tarjetaDe({ id: "s-000000000a03", tipo: "plan", huella: "b".repeat(64) }, nombres), null);
  assert.equal(tarjetaDe(sol("otro", { x: 1 }), nombres), null);
  // A4: el permiso a un agente y la tarea, también escritos por el panel.
  assert.equal(tarjetaDe(sol("aprobacion", { pedido: "p-1", agente: "investigador", decision: "siempre", quiere: "leer tu correo" }), nombres)!.titulo, "Investigador: siempre, leer tu correo");
  assert.deepEqual(tarjetaDe(sol("tarea", { accion: "crear", agente: "nexo", cron: "0 9 * * *", texto: "Revisar el disco", hasta: null }), nombres)!.detalle, ["Cuándo: 0 9 * * *", "Qué: Revisar el disco"]);
  assert.equal(tarjetaDe(sol("vigia", { nombres_archivos: false }), nombres)!.titulo, "Nexo deja de anotar los nombres de tus archivos");
  assert.equal(tarjetaDe(sol("deshacer", { todo: true, forzar: false, historial: 3 }), nombres)!.titulo, "Deshacer todo el último cambio");
  // Una propuesta de Nexo o de un agente: «No ofrecer más» y quién la pide.
  const propuesta = tarjetaDe(sol("instalar", { ...instalar, pide: "nexo" }), nombres)!;
  assert.equal(propuesta.noOfrecer, true);
  assert.ok(propuesta.detalle.includes("Lo pide Nexo"));
  assert.equal(tarjetaDe(sol("quitar", { accion: "quitar", capacidades: ["gimp"], programa: "gimp", versiones: {}, para: null, pide: "nexo" }), nombres)!.noOfrecer, false, "solo en instalar");
});

test("«No ofrecer más» (formato de 51): el socket contesta no_ofrecer, el sí no queda y el aviso al núcleo sale igual", async () => {
  const raiz = mkdtempSync(join(tmpdir(), "nexos-no-ofrecer-"));
  mkdirSync(join(raiz, "compartido"));
  const datos = { accion: "instalar", capacidades: ["gimp"], programa: "gimp", versiones: { gimp: "2.10" }, para: null, pide: "nexo" };
  const huella = huellaDe("instalar", datos)!;
  writeFileSync(join(raiz, "compartido", "solicitudes.json"), JSON.stringify({ version: 1, solicitudes: [{ id: "s-0000000000b1", tipo: "instalar", huella, datos, titulo: "x", detalle: [], vence: new Date(Date.now() + 600_000).toISOString() }] }));
  const avisos: string[] = [];
  const botones: boolean[] = [];
  const v = ap.vigilarSolicitudes({
    raiz, tarjeta: (x) => tarjetaDe(x, nombres),
    mostrar: async (_x, t) => { botones.push(t.noOfrecer); return "no_ofrecer"; },
    avisarNucleo: async (x) => { avisos.push(x.id); },
  });
  await new Promise((r) => setTimeout(r, 100));
  v.parar();
  assert.deepEqual(botones, [true]);
  assert.deepEqual(avisos, ["s-0000000000b1"]);
  const r = ap.responderLinea(JSON.stringify({ version: 1, pregunta: "aprobo", solicitud: "s-0000000000b1", huella, nonce: "0".repeat(32) }));
  assert.equal(r?.respuesta, "no_ofrecer");
  assert.equal(ap.tomarSiVerificado("s-0000000000b1", huella), undefined, "un no_ofrecer no deja un sí para la orden");
});

test("formato de 51: antes de abrir la tarjeta, el núcleo la tiene «esperando» con esa huella; si no, no se abre; si no contesta, se vuelve a probar", async () => {
  const raiz = mkdtempSync(join(tmpdir(), "nexos-del-nucleo-"));
  mkdirSync(join(raiz, "compartido"));
  const dato = (n: string) => ({ borrar: n });
  const sol = (id: string, n: string) => ({ id, tipo: "vigia_borrar", huella: huellaDe("vigia_borrar", dato(n))!, datos: dato(n), vence: new Date(Date.now() + 600_000).toISOString() });
  const s1 = sol("s-0000000000d1", "todo"), s2 = sol("s-0000000000d2", "2026-12-01"), s3 = sol("s-0000000000d3", "2026-12-02"), s4 = sol("s-0000000000d4", "2026-12-03");
  writeFileSync(join(raiz, "compartido", "solicitudes.json"), JSON.stringify({ version: 1, solicitudes: [s1, s2, s3, s4] }));
  let calla = true;
  const nucleo: Record<string, { estado: string; huella?: string }> = {
    [s1.id]: { estado: "esperando", huella: s1.huella },   // la de verdad
    [s2.id]: { estado: "no_existe" },                       // escrita por un proceso ajeno: el núcleo no la conoce
    [s3.id]: { estado: "esperando", huella: "e".repeat(64) }, // otra huella
  };
  const mostradas: string[] = [];
  const v = ap.vigilarSolicitudes({
    raiz, tarjeta: (x) => tarjetaDe(x, nombres),
    delNucleo: async (id) => (id === s4.id && calla ? null : nucleo[id] ?? { estado: "esperando", huella: s4.huella }),
    mostrar: async (x) => { mostradas.push(x.id); return false; }, avisarNucleo: async () => {},
  });
  await new Promise((r) => setTimeout(r, 150));
  assert.deepEqual(mostradas, [s1.id], "solo la que el núcleo tiene esperando con esa huella");
  calla = false;
  v.revisar();
  await new Promise((r) => setTimeout(r, 150));
  v.parar();
  assert.deepEqual(mostradas, [s1.id, s4.id], "la que no tuvo respuesta del núcleo se vuelve a probar");
});
