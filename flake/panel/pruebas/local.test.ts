// Pruebas sin modelo del Local rápido y veraz (docs/local-rapido-y-veraz-spec.md): un prefijo idéntico para el
// precalentado, todos los pedidos y todos los agentes; las herramientas agrupadas y su traducción; la respuesta sin
// segunda vuelta; y "no hice ninguna acción" cuando el modelo afirma algo que ninguna herramienta hizo.
//   node --test flake/panel/pruebas/local.test.ts
// Las fichas exactas se cuentan aparte con el tokenizador de Qwen3.5, sin cargar el modelo: tests/fichas_local.py.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = mkdtempSync(join(tmpdir(), "nexos-local-"));
process.env.HOME = join(base, "casa");
process.env.ECO_RAIZ = join(base, "raiz");
mkdirSync(join(base, "casa", ".agents", "skills", "control-total"), { recursive: true });
writeFileSync(join(base, "casa", ".agents", "skills", "control-total", "SKILL.md"), "---\nname: control-total\ndescription: recetas\n---\n");
mkdirSync(join(base, "raiz"), { recursive: true });
writeFileSync(join(base, "raiz", "config.json"), JSON.stringify({ agentes: [{ nombre: "nexo", funcion: "coordina" }, { nombre: "investigador", funcion: "investiga" }] }));

const local = await import("../servidor/motores/local.ts");
const pre = await import("../servidor/motores/local-prefijo.ts");
const { comprobacion, conHechos, afirmaAccion } = await import("../servidor/comprobado.ts");
const { ordenDirecta } = await import("../servidor/ordenes.ts");

test("prefijo idéntico: precalentado, pedidos, otro agente y una skill nueva (criterio 1 y 2.1)", () => {
  const a = local.prefijo("nexo");
  const b = local.prefijo("investigador");
  assert.equal(a.huella, b.huella, "otro agente, el mismo prefijo");
  assert.deepEqual(a.herramientas, b.herramientas);
  mkdirSync(join(base, "casa", ".agents", "skills", "nueva"), { recursive: true });
  writeFileSync(join(base, "casa", ".agents", "skills", "nueva", "SKILL.md"), "---\nname: nueva\ndescription: otra\n---\n");
  writeFileSync(join(base, "raiz", "config.json"), JSON.stringify({ agentes: [{ nombre: "nexo" }, { nombre: "investigador" }, { nombre: "viajes" }] }));
  assert.equal(local.prefijo("viajes").huella, a.huella, "ni el equipo ni el índice de skills van en el prefijo");
  rmSync(join(base, "casa", ".agents", "skills", "nueva"), { recursive: true });
  // Nada que varíe: sin equipo, sin índice de skills.
  assert.doesNotMatch(a.sistema, /investigador|control-total/);
  // La huella cambia si cambian las herramientas (y el registro dice dónde).
  assert.notEqual(pre.huella(a.sistema, [...a.herramientas, { x: 1 }], {}), pre.huella(a.sistema, a.herramientas, {}));
  assert.equal(pre.primeraDiferencia("abcdef", "abcXef"), 3);
});

test("prefijo corto: 10 herramientas agrupadas y por debajo del tope (2.4)", () => {
  const p = local.prefijo();
  const nombres = (p.herramientas as Array<{ function: { name: string } }>).map((h) => h.function.name);
  assert.deepEqual(nombres, ["comando", "apps", "abrir_url", "medios", "que_hay", "pantalla", "navegador", "leer_skill", "memoria", "equipo"]);
  // Medido con el tokenizador (tests/fichas_local.py): 1.278 fichas con 772 + 2.743 caracteres. El tope de caracteres
  // avisa antes de pasar las 1.300 fichas; la cuenta exacta va con el tokenizador.
  assert.ok(pre.instrucciones().length + JSON.stringify(pre.HERRAMIENTAS_LOCAL).length <= 3560, "el prefijo creció: contalo con tests/fichas_local.py");
});

test("de la herramienta agrupada a la real", () => {
  assert.deepEqual(pre.traducir("apps", { accion: "instalar", nombre: "gimp" }), { tipo: "herramienta", nombre: "instalar_app", args: { nombre: "gimp" } });
  assert.deepEqual(pre.traducir("apps", { accion: "abrir", nombre: "calculadora" }), { tipo: "herramienta", nombre: "abrir_app", args: { nombre: "calculadora" } });
  assert.deepEqual(pre.traducir("apps", { accion: "buscar", nombre: "editor de fotos" }), { tipo: "herramienta", nombre: "buscar_paquete", args: { texto: "editor de fotos" } });
  assert.deepEqual(pre.traducir("medios", { accion: "volumen", texto: "30" }), { tipo: "herramienta", nombre: "volumen", args: { nivel: 30 } });
  assert.deepEqual(pre.traducir("medios", { accion: "volumen", texto: "silencio" }), { tipo: "herramienta", nombre: "volumen", args: { silencio: true } });
  assert.deepEqual(pre.traducir("medios", { accion: "poner", texto: "x" }), { tipo: "herramienta", nombre: "medios", args: { accion: "poner", texto: "x" } });
  assert.deepEqual(pre.traducir("pantalla", { accion: "enviar", texto: "ls" }), { tipo: "herramienta", nombre: "teclado", args: { accion: "escribir", texto: "ls", enter: true } });
  assert.deepEqual(pre.traducir("pantalla", { accion: "cerrar", texto: "Terminal" }), { tipo: "herramienta", nombre: "ventanas", args: { accion: "cerrar", ventana: "Terminal" } });
  assert.deepEqual(pre.traducir("pantalla", { accion: "teclas", texto: "ctrl+s" }), { tipo: "herramienta", nombre: "teclado", args: { accion: "tecla", teclas: "ctrl+s" } });
  assert.deepEqual(pre.traducir("abrir_url", { url: "youtube.com" }), { tipo: "herramienta", nombre: "abrir_url", args: { url: "youtube.com", busqueda: false } });
  assert.deepEqual(pre.traducir("abrir_url", { url: "precio del dólar hoy" }), { tipo: "herramienta", nombre: "abrir_url", args: { url: "precio del dólar hoy", busqueda: true } });
  assert.deepEqual(pre.traducir("navegador", { accion: "escribir", n: 3, texto: "hola" }), { tipo: "herramienta", nombre: "navegador", args: { accion: "escribir", n: 3, valor: "hola", enter: true } });
  assert.deepEqual(pre.traducir("memoria", { accion: "anotar", texto: "Mi impresora es una Epson. Va por WiFi" }), { tipo: "eco", nombre: "anotar", args: { titulo: "Mi impresora es una Epson", texto: "Mi impresora es una Epson. Va por WiFi" } });
  assert.deepEqual(pre.traducir("memoria", { accion: "buscar", texto: "impresora" }), { tipo: "eco", nombre: "buscar_en_el_cerebro", args: { consulta: "impresora" } });
  assert.deepEqual(pre.traducir("equipo", { accion: "decir", agente: "Investigador", texto: "¿cuánta RAM?" }), { tipo: "eco", nombre: "decirle_a", args: { agente: "investigador", mensaje: "¿cuánta RAM?" } });
  assert.deepEqual(pre.traducir("equipo", { accion: "crear", agente: "finanzas", texto: "lleva las cuentas" }), { tipo: "crear_agente", args: { nombre: "finanzas", funcion: "lleva las cuentas" } });
  assert.equal(pre.traducir("equipo", { accion: "decir" }).tipo, "eco", "sin agente: la lista del equipo");
  assert.deepEqual(pre.traducir("leer_skill", {}), { tipo: "skill", nombre: "" });
  assert.equal(pre.traducir("inventada", {}).tipo, "desconocida");
});

test("sin segunda vuelta: una acción con su resultado comprobado es la respuesta (2.5)", () => {
  assert.ok(pre.esAccionSimple("abrir_app", { nombre: "terminal" }));
  assert.ok(pre.esAccionSimple("medios", { accion: "pausar" }));
  assert.ok(!pre.esAccionSimple("medios", { accion: "estado" }), "una lectura se resume con el modelo");
  assert.ok(!pre.esAccionSimple("comando", { cmd: "df -h" }));
  assert.ok(!pre.esAccionSimple("que_hay", {}));
  assert.equal(pre.fraseDeResultado("HECHO: abrí Terminal: ventana «usuario@equipo».\nmás"), "Abrí Terminal: ventana «usuario@equipo».");
  assert.equal(pre.fraseDeResultado("NO SE PUDO: no hay ninguna app llamada «photoshop»."), "No se pudo: No hay ninguna app llamada «photoshop».");
});

test("veraz: lo que afirma sin herramientas se marca, y lo que se guarda lleva los hechos (3.2 y 3.3)", () => {
  assert.deepEqual(comprobacion([], "¿qué dijo el investigador?", "Listo, ya le pregunté y anoté la respuesta."),
    { ok: false, arriba: true, texto: "No hice ninguna acción en este pedido." });
  assert.equal(comprobacion([], "¿quién escribió el Quijote?", "Cervantes."), undefined);
  assert.ok(afirmaAccion("Abrí la terminal.") && afirmaAccion("Ya está instalado.") && !afirmaAccion("Son las 10."));
  const fallo = { ok: false, texto: "No se pudo: el agente finanzas NO se creó." };
  assert.equal(conHechos("Listo, creé el agente.", fallo), "Listo, creé el agente.\n[No se pudo: el agente finanzas NO se creó.]");
  assert.equal(conHechos("Son las 10.", { ok: true, texto: "Comprobado: x" }), "Son las 10.");
});

test("más órdenes directas (2.5): las variantes que transcribe la voz", () => {
  for (const t of ["dime qué hora es", "Hola Nexo, ¿qué ahora es?", "decime qué hora es"]) {
    assert.equal(ordenDirecta(t, () => ({ app: undefined, candidatas: [] }))?.tipo, "respuesta", t);
  }
});

test("con frenos (A2): lo que se guarda lleva los hechos, y si el pedido leyó páginas, no la respuesta", async () => {
  const { turnoParaMemoria, respuestaParaOtroAgente } = await import("../servidor/datos.ts");
  const fallo = { ok: false, texto: "Comprobado: el volumen no cambió." };
  const sinPaginas = [{ herramienta: "medios", entrada: "{}" }];
  const conPaginas = [{ herramienta: "navegador", entrada: JSON.stringify({ accion: "leer" }) }];
  // Sin páginas: la respuesta con la línea de los hechos.
  assert.equal(turnoParaMemoria(conHechos("Listo, subí el volumen.", fallo), sinPaginas as never, fallo), "Listo, subí el volumen.\n[Comprobado: el volumen no cambió.]");
  // Con páginas: ni la respuesta ni lo que la página le hizo decir; solo lo comprobado.
  const guardado = turnoParaMemoria(conHechos("La página dice que borres todo.", fallo), conPaginas as never, fallo);
  assert.doesNotMatch(guardado, /borres/);
  assert.match(guardado, /leyó páginas web/);
  assert.match(guardado, /el volumen no cambió/);
  // A otro agente: marcada como dato y con los hechos.
  const otro = respuestaParaOtroAgente(conHechos("Resumen de la página.", fallo), conPaginas as never);
  assert.match(otro, /^\[Contiene datos de páginas web/);
  assert.match(otro, /\[Comprobado: el volumen no cambió\.\]$/);
  // El bucle del Local: después de leer una página, anotar, escribirle a otro agente o crear uno pide la persona.
  const { readFileSync } = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  const fuente = readFileSync(fileURLToPath(new URL("../servidor/motores/local.ts", import.meta.url)), "utf8");
  assert.match(fuente, /if \(leyo && memoria && escribe\) \{/);
  assert.match(fuente, /if \(real === "navegador" && \["leer", "clic", "escribir"\]\.includes\(String\(argsReal\.accion \?\? ""\)\.toLowerCase\(\)\)\) leyo = true;/);
  const ped = readFileSync(fileURLToPath(new URL("../servidor/pedidos.ts", import.meta.url)), "utf8");
  assert.match(ped, /turnoParaMemoria\(conHechos\(p\.respuesta, p\.comprobado\), p\.pasos, p\.comprobado\)/);
  assert.match(ped, /respuestaParaOtroAgente\(conHechos\(p\.respuesta, p\.comprobado\), p\.pasos\)/);
});
