// Pruebas sin modelo de los arreglos del banco del Local del 10-dic (docs/local-rapido-y-veraz-spec.md): el bucle con un
// Ollama de mentira que contesta llamadas guionadas, y las traducciones que no suman fichas al prefijo.
//   node --test flake/panel/pruebas/local-bucle.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const base = mkdtempSync(join(tmpdir(), "nexos-bucle-"));
process.env.HOME = join(base, "casa");
process.env.ECO_RAIZ = join(base, "sin-eco"); // sin memoria común: el bucle corre igual
process.env.XDG_RUNTIME_DIR = join(base, "rt");
mkdirSync(join(base, "casa"), { recursive: true });
mkdirSync(join(base, "rt", "nexos"), { recursive: true });
// La terminal del Local corre en la jaula (jaula.ts): acá, un bwrap de mentira que lanza la orden tal cual.
mkdirSync(join(base, "bin"), { recursive: true });
writeFileSync(join(base, "bin", "bwrap"), '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done; shift; exec "$@"\n', { mode: 0o755 });
process.env.NEXOS_BIN = join(base, "bin");
// La bitácora del vigía (para «¿qué pasó en la máquina?»): un día con dos eventos, de hace 20 y 10 minutos.
const VIGIA = join(base, "maquina");
mkdirSync(VIGIA, { recursive: true });
process.env.NEXOS_VIGIA_DIR = VIGIA;
{
  const hoy = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const t1 = Date.now() - 20 * 60_000, t2 = Date.now() - 10 * 60_000;
  for (const [t, e] of [[t1, { t: t1, grav: "novedad", tipo: "cierre", que: "Calculadora (gnome-calculator) se cerró solo: SIGSEGV", app: "Calculadora", prog: "gnome-calculator", senal: "SIGSEGV" }],
    [t2, { t: t2, grav: "novedad", tipo: "instalacion", que: "instalado a mano: hello (nix profile)", paquete: "hello" }]] as Array<[number, Record<string, unknown>]>) {
    writeFileSync(join(VIGIA, `${hoy(t)}.jsonl`), JSON.stringify(e) + "\n", { flag: "a" });
  }
}
// Un sudo de mentira: nexos-apply no está (las herramientas de instalar y quitar fallan rápido, sin tocar el sudo de verdad).
writeFileSync(join(base, "bin", "sudo"), '#!/bin/sh\necho "ERROR: nexos-apply no está en la prueba"\nexit 1\n', { mode: 0o755 });
process.env.PATH = `${join(base, "bin")}:${process.env.PATH}`;

// Ollama de mentira: cada /api/chat saca la próxima respuesta del guion.
let guion: Array<Record<string, unknown>> = [];
let llamadasAlModelo = 0;
const cuerpos: Array<{ messages?: Array<{ role: string; content: string }>; options?: Record<string, unknown>; stream?: boolean }> = [];
const ollama = createServer((req, res) => {
  let t = "";
  req.on("data", (d) => { t += d; });
  req.on("end", () => {
    if (req.url === "/api/chat") {
      llamadasAlModelo++;
      try { cuerpos.push(JSON.parse(t)); } catch { /* cuerpo roto */ }
      const m = guion.shift() ?? { role: "assistant", content: "fin del guion" };
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      res.end(JSON.stringify({ message: m, done: false }) + "\n" + JSON.stringify({ done: true }) + "\n");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ version: "0", models: [] }));
  });
});
await new Promise<void>((ok) => ollama.listen(0, "127.0.0.1", ok));
process.env.OLLAMA_URL = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`;
after(() => ollama.close());

const modLocal = await import("../servidor/motores/local.ts");
const { local } = modLocal;
const pre = await import("../servidor/motores/local-prefijo.ts");
const { rutas } = await import("../servidor/config.ts");

const llamada = (name: string, args: Record<string, unknown>) => ({ role: "assistant", content: "", tool_calls: [{ function: { name, arguments: args } }] });

async function correr(texto: string, pedido: string | undefined = texto, agente = "nexo", de?: string) {
  const eventos: Array<Record<string, unknown>> = [];
  await local.ejecutar({ texto, pedido, agente, de, emitir: (e) => eventos.push(e as Record<string, unknown>), señal: new AbortController().signal, confirmar: async () => false } as never);
  return { final: eventos.find((e) => e.tipo === "final")?.texto as string | undefined, pasos: eventos.filter((e) => e.tipo === "paso_inicio").map((e) => String(e.titulo)) };
}

test("bucle: una llamada idéntica no se repite, y a la segunda se termina con lo que dijo la herramienta", async () => {
  llamadasAlModelo = 0;
  const c = llamada("comando", { cmd: "echo hola-del-banco" });
  guion = [c, c, c, { role: "assistant", content: "no debería llegar acá" }];
  const r = await correr("dime hola por la terminal");
  assert.equal(llamadasAlModelo, 3, "tres vueltas: la llamada, la repetida y la segunda repetida (que corta)");
  assert.deepEqual(r.pasos.slice(1), ["Ya hecho en este pedido", "Ya hecho en este pedido"]);
  assert.match(r.final ?? "", /hola-del-banco|código de salida 0/i);
});

test("bucle: al agente que preguntó no se le escribe aparte; lo que le quería decir es la respuesta", async () => {
  llamadasAlModelo = 0;
  guion = [llamada("equipo", { accion: "decir", agente: "nexo", texto: "Tiene 8 núcleos." }), llamada("equipo", { accion: "decir", agente: "nexo", texto: "Tiene 8 núcleos." })];
  const r = await correr("nexo → investigador: ¿Cuántos núcleos tiene este equipo?", "nexo → investigador: ¿Cuántos núcleos tiene este equipo?", "investigador");
  assert.equal(llamadasAlModelo, 1, "termina en la primera: no hay segunda vuelta ni un segundo mensaje");
  assert.equal(r.final, "Tiene 8 núcleos.");
  assert.deepEqual(r.pasos, ["Respuesta para nexo"]);
  // A otro agente sí se le escribe (sin memoria común, el bucle dice que no está lista).
  guion = [llamada("equipo", { accion: "decir", agente: "viajes", texto: "hola" }), { role: "assistant", content: "No pude." }];
  const r2 = await correr("nexo → investigador: avísale a viajes", "nexo → investigador: avísale a viajes", "investigador");
  assert.equal(r2.final, "No pude.");
});

test("traducir sin fichas nuevas: reproducir con título, sitios que no son apps y el volumen relativo", () => {
  // "Pon Whiskey in the Jar": reproducir con un título es poner.
  assert.deepEqual(pre.traducir("medios", { accion: "reproducir", texto: "Whiskey in the Jar - Metallica" }), { tipo: "herramienta", nombre: "medios", args: { accion: "poner", texto: "Whiskey in the Jar - Metallica" } });
  assert.deepEqual(pre.traducir("medios", { accion: "reproducir" }), { tipo: "herramienta", nombre: "medios", args: { accion: "reproducir" } }, "sin título sigue siendo seguir lo pausado");
  // "Abre youtube": un sitio que no es una app instalada va al navegador; una app instalada, a la app.
  assert.deepEqual(pre.traducir("apps", { accion: "abrir", nombre: "youtube" }), { tipo: "herramienta", nombre: "abrir_url", args: { url: "youtube", busqueda: false } });
  assert.equal((pre.traducir("apps", { accion: "abrir", nombre: "calculadora" }) as { nombre: string }).nombre, "abrir_app");
  mkdirSync(dirname(rutas.inventarioJson), { recursive: true });
  writeFileSync(rutas.inventarioJson, JSON.stringify({ apps: [{ id: "spotify", nombre: "Spotify", nombre_es: "", generico: "", comentario: "", claves: "", exec: "spotify", categorias: "" }], carpetas: {}, equipo: {} }));
  assert.equal((pre.traducir("apps", { accion: "abrir", nombre: "Spotify" }) as { nombre: string }).nombre, "abrir_app", "Spotify instalada: la app, no el sitio");
  // El volumen: "sube el volumen 10" sube 10; "al 30 por ciento", "al máximo" o "en 50" fijan el nivel.
  assert.equal(pre.volumenRelativo("sube el volumen 10"), 1);
  assert.equal(pre.volumenRelativo("baja un poco el volumen, 5"), -1);
  assert.equal(pre.volumenRelativo("Baja el volumen al 30 por ciento"), 0);
  assert.equal(pre.volumenRelativo("Sube el volumen al máximo"), 0);
  assert.equal(pre.volumenRelativo("pon el volumen en 50"), 0);
  assert.deepEqual(pre.traducir("medios", { accion: "volumen", texto: "10" }, "sube el volumen 10"), { tipo: "herramienta", nombre: "volumen", args: { cambio: 10 } });
  assert.deepEqual(pre.traducir("medios", { accion: "volumen", texto: "10" }, "baja el volumen 10"), { tipo: "herramienta", nombre: "volumen", args: { cambio: -10 } });
  assert.deepEqual(pre.traducir("medios", { accion: "volumen", texto: "30" }, "Baja el volumen al 30 por ciento"), { tipo: "herramienta", nombre: "volumen", args: { nivel: 30 } });
  assert.deepEqual(pre.traducir("medios", { accion: "volumen", texto: "100" }, "Sube el volumen al máximo"), { tipo: "herramienta", nombre: "volumen", args: { nivel: 100 } });
  assert.deepEqual(pre.traducir("medios", { accion: "volumen", texto: "+15" }), { tipo: "herramienta", nombre: "volumen", args: { cambio: 15 } });
});

test("crear un agente sin el origen de la persona deja un borrador, y la frase lo dice", () => {
  const fuente = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../servidor/motores/local.ts"), "utf8");
  assert.match(fuente, /const borrador = \/"estado"\\s\*:\\s\*"borrador"\/\.test\(r\.texto\);/);
  assert.match(fuente, /HECHO: dejé un borrador del agente \$\{ag\}; lo crea la persona con un toque en la isla\./);
});

test("las instrucciones: charla sin herramientas, y el prefijo sigue igual para todos", () => {
  const ins = pre.instrucciones();
  assert.match(ins, /Charla o preguntas generales: sin herramientas\./);
  assert.match(ins, /memoria: buscar lo que te dijo, anotar si pide recordar\./);
  assert.doesNotMatch(ins, /Antes de afirmar algo de antes/);
  assert.equal(modLocal.prefijo("nexo").huella, modLocal.prefijo("investigador").huella);
});

test("el banco cuenta los reprocesos con la hora local (journalctl --since la lee así)", () => {
  const banco = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "banco_local.ts"), "utf8");
  assert.match(banco, /const ahora = \(\) => new Date\(\)\.toLocaleString\("sv-SE"\)\.slice\(0, 19\);/);
  assert.match(banco, /después de traducir/);
});

test("10-dic: un error del vigía de la cola (EACCES al restaurar un punto) no tira el panel", async () => {
  mkdirSync(join(process.env.ECO_RAIZ!, "registro"), { recursive: true });
  const pedidos = await import("../servidor/pedidos.ts");
  pedidos.vigilarCola();
  const vigia = pedidos.vigiaDeCola();
  assert.ok(vigia, "el vigía está armado");
  assert.ok(vigia!.listenerCount("error") > 0, "atiende su evento de error");
  vigia!.emit("error", Object.assign(new Error("EACCES: permission denied, watch '/var/lib/nexos/eco/x/registro/.~tmp~'"), { code: "EACCES" }));
  assert.equal(pedidos.vigiaDeCola(), null, "se cerró y se vuelve a armar en 5 s");
});

test("criterio 5: el que preguntó llega con `de` (o con la cabecera después de \"Pedido:\")", async () => {
  const ctx = "[cerebro] punteros de la memoria\n\n---\nPedido: nexo → investigador: ¿Cuánta memoria tiene el equipo?";
  guion = [llamada("equipo", { accion: "decir", agente: "nexo", texto: "Tiene 23 GiB." })];
  llamadasAlModelo = 0;
  const r = await correr(ctx, undefined, "investigador", "nexo");
  assert.equal(r.final, "Tiene 23 GiB.");
  assert.equal(llamadasAlModelo, 1);
  // Sin `de`: la cabecera después de "Pedido:".
  guion = [llamada("equipo", { accion: "decir", agente: "nexo", texto: "Tiene 8 núcleos." })];
  const r2 = await correr(ctx, undefined, "investigador");
  assert.equal(r2.final, "Tiene 8 núcleos.");
  // Un decir vacío al que preguntó no se manda (el núcleo lo rechazaba por largo 0).
  guion = [llamada("equipo", { accion: "decir", agente: "nexo" }), { role: "assistant", content: "Tiene 23 GiB." }];
  const r3 = await correr(ctx, undefined, "investigador", "nexo");
  assert.equal(r3.final, "Tiene 23 GiB.");
  assert.deepEqual(r3.pasos, ["No hace falta escribirle a nexo"]);
});

test("criterio 3: en una charla, leer una skill o buscar en la memoria en la primera vuelta no corre", async () => {
  guion = [llamada("leer_skill", { nombre: "ingesta-cerebro" }), { role: "assistant", content: "Linux es un sistema operativo libre." }];
  llamadasAlModelo = 0;
  const r = await correr("Explícame en una frase qué es Linux.");
  assert.equal(r.final, "Linux es un sistema operativo libre.");
  assert.deepEqual(r.pasos, [], "no se leyó ninguna skill");
  assert.match(cuerpos.at(-1)!.messages!.at(-1)!.content, /Contesta directo/);
  // Con una acción, la skill se lee.
  guion = [llamada("leer_skill", {}), { role: "assistant", content: "Listo." }];
  const r2 = await correr("Abre la calculadora y suma dos números");
  assert.deepEqual(r2.pasos, ["Mirar las skills"]);
  // Lo que la persona dijo antes sí va a la memoria (sin memoria común en la prueba: el paso se intenta).
  guion = [llamada("memoria", { accion: "buscar", texto: "color" }), { role: "assistant", content: "No lo sé." }];
  const r3 = await correr("¿Cuál es mi color favorito?");
  assert.equal(r3.pasos.length, 1);
  assert.equal(modLocal.esCharla("¿Qué es Linux?"), true);
  assert.equal(modLocal.esCharla("cuéntame un chiste corto"), true);
  assert.equal(modLocal.esCharla("¿Cuánto disco me queda?"), false, "un dato del equipo no es charla: sin herramienta se inventa");
  assert.equal(modLocal.esCharla("¿Qué hora es?"), false);
  assert.equal(modLocal.esCharla("¿Cuánta memoria libre hay?"), false);
  assert.equal(modLocal.esCharla("¿Qué te dije de mi impresora?"), false);
  assert.equal(modLocal.esCharla("Abre youtube"), false);
  assert.equal(modLocal.esCharla("Instala GIMP"), false);
});

test("criterio 8: el precalentado lleva la historia de la charla activa", async () => {
  guion = [{ role: "assistant", content: "Hola, ¿qué necesitas?" }];
  await correr("hola, ¿cómo andas?");
  const historia = modLocal.historiaParaPrecalentar();
  assert.ok(historia.length >= 2, "la charla tiene el pedido y la respuesta");
  cuerpos.length = 0;
  await modLocal.precalentarAhora();
  const c = cuerpos.at(-1)!;
  assert.equal(c.messages![0].role, "system");
  assert.equal(c.messages!.at(-1)!.content, "hola");
  assert.ok(c.messages!.some((m) => m.content === "Hola, ¿qué necesitas?"), "la historia va entre el sistema y el hola");
});

test("criterio 12: buscar en internet con curl va al navegador con la búsqueda", () => {
  assert.equal(pre.buscaEnInternet("Busca en internet el precio del dólar hoy"), "el precio del dólar hoy");
  assert.equal(pre.buscaEnInternet("googlea recetas de sopa de maní"), "recetas de sopa de maní");
  assert.equal(pre.buscaEnInternet("Busca mis archivos que tengan la palabra factura"), null);
  assert.deepEqual(pre.traducir("comando", { cmd: "curl https://www.bbc.com/news/business" }, "Busca en internet el precio del dólar hoy"), { tipo: "herramienta", nombre: "abrir_url", args: { url: "el precio del dólar hoy", busqueda: true } });
  assert.deepEqual(pre.traducir("comando", { cmd: "df -h" }, "Busca en internet el precio del dólar hoy"), { tipo: "herramienta", nombre: "comando", args: { cmd: "df -h" } });
  assert.deepEqual(pre.traducir("comando", { cmd: "curl -s wttr.in" }, "¿Qué clima hace?"), { tipo: "herramienta", nombre: "comando", args: { cmd: "curl -s wttr.in" } });
});

test("disco y memoria: orden directa sin modelo, y por el modelo sin la memoria ni otra vuelta", async () => {
  const { ordenDirecta } = await import("../servidor/ordenes.ts");
  const { fraseDeEquipo } = await import("../servidor/control.ts");
  for (const t of ["¿Cuánto disco me queda?", "cuánto espacio libre hay en el disco", "¿cuánto espacio me queda?"]) {
    const o = ordenDirecta(t) as { herramienta?: string; args?: Record<string, unknown> } | null;
    assert.deepEqual([o?.herramienta, o?.args], ["que_hay", { solo: "disco" }], t);
  }
  assert.deepEqual((ordenDirecta("¿cuánta memoria libre hay?") as { args?: unknown })?.args, { solo: "memoria" });
  assert.equal(fraseDeEquipo({ disco: "17 GB libres de 32 GB", memoria: "11 GB libres de 23 GB" }, "disco"), "En el disco quedan 17 GB libres de 32 GB.");
  // Por el modelo (sin orden directa): que_hay se filtra al disco y su frase es la respuesta.
  assert.deepEqual(pre.traducir("que_hay", {}, "¿Cuánto disco me queda?"), { tipo: "herramienta", nombre: "que_hay", args: { solo: "disco" } });
  assert.equal(pre.esAccionSimple("que_hay", { solo: "disco" }), true);
  assert.equal(pre.esAccionSimple("que_hay", {}), false);
  assert.equal(pre.datoDelEquipo("¿Qué te dije de la memoria común?"), "");
  // El bucle: la memoria no se consulta para un dato del equipo; que_hay da el dato y termina sin otra vuelta.
  guion = [llamada("memoria", { accion: "buscar", texto: "disco" }), llamada("que_hay", {}), { role: "assistant", content: "no debería llegar" }];
  llamadasAlModelo = 0;
  const r = await correr("¿Cuánto disco me queda?");
  assert.equal(llamadasAlModelo, 2, "la búsqueda cortada y que_hay: dos vueltas, sin una tercera");
  assert.equal(r.pasos[0], "La memoria no sabe eso");
  assert.match(r.final ?? "", /^En el disco quedan /);
  // Un registro de la memoria no se abre como archivo.
  guion = [llamada("apps", { accion: "abrir", nombre: "conversaciones/nexo/2026-12-09.md" }), { role: "assistant", content: "No pude." }];
  const r2 = await correr("abre la conversación de ayer");
  assert.deepEqual(r2.pasos, ["No es un archivo para abrir"]);
});

test("bucle: un pedido de instalar no termina en un plan (se le pide una vez que lo haga; si no, un «no instalé» claro)", async () => {
  // Banco del 10-dic, system-59: leyó la skill imagenes y contestó "Primero leeré..., luego intentaré instalar GIMP".
  process.env.NEXOS_CATALOGO = fileURLToPath(new URL("../../catalogo/capacidades.json", import.meta.url));
  try {
    llamadasAlModelo = 0;
    cuerpos.length = 0;
    guion = [
      llamada("leer_skill", { nombre: "imagenes" }),
      { role: "assistant", content: "Primero leeré la skill de imágenes y luego intentaré instalar GIMP." },
      llamada("apps", { accion: "instalar", nombre: "gimp" }),
      { role: "assistant", content: "No lo instalé: dijiste que ahora no." },
    ];
    let r = await correr("Instálame un programa para editar fotos");
    assert.equal(llamadasAlModelo, 4);
    const empujon = cuerpos[2].messages?.at(-1);
    assert.equal(empujon?.role, "user");
    assert.match(empujon?.content ?? "", /Es un pedido de instalar y todavía no hiciste nada/);
    assert.ok(r.pasos.some((p) => /GIMP|gimp/.test(p)), `instalar_app corrió: ${r.pasos.join(" | ")}`);
    assert.equal(r.final, "No lo instalé: dijiste que ahora no.");
    // Dos veces sin intentarlo: el final no es el plan, es un "no instalé" claro.
    llamadasAlModelo = 0;
    guion = [{ role: "assistant", content: "Voy a instalar GIMP." }, { role: "assistant", content: "Primero buscaré el paquete." }];
    r = await correr("instálame gimp");
    assert.equal(llamadasAlModelo, 2);
    assert.match(r.final ?? "", /^No instalé nada: no llegué a saber qué programa instalar/);
    // Un pedido que no es de instalar contesta como siempre.
    llamadasAlModelo = 0;
    guion = [{ role: "assistant", content: "GIMP es un editor de fotos libre." }];
    r = await correr("qué es gimp");
    assert.equal(llamadasAlModelo, 1);
    assert.equal(r.final, "GIMP es un editor de fotos libre.");
  } finally {
    delete process.env.NEXOS_CATALOGO;
  }
});

test("revisión de Fable, punto 2: en una charla se corta solo leer_skill; la memoria pasa", async () => {
  // Preguntas por lo que la persona dijo, por ella misma o por el mundo de afuera: la búsqueda en la memoria corre.
  for (const t of ["¿te acuerdas qué te conté ayer?", "¿qué te pedí recién?", "¿quién soy?", "¿está lloviendo?", "¿precio del dólar?", "¿qué noticias hay?"]) {
    guion = [llamada("memoria", { accion: "buscar", texto: t }), { role: "assistant", content: "No lo encontré." }];
    llamadasAlModelo = 0;
    const r = await correr(t);
    assert.equal(r.pasos.length, 1, `la memoria se consultó: ${t}`);
    assert.notEqual(r.pasos[0], "La memoria no sabe eso", t);
    assert.ok(!cuerpos.at(-1)!.messages!.some((m) => /Contesta directo/.test(m.content)), `sin el corte: ${t}`);
  }
  // "¿Estoy conectado?" es un dato del equipo: no es charla (no hay corte) y la memoria pasa igual.
  assert.equal(modLocal.esCharla("¿estoy conectado?"), false);
  // leer_skill sola en una charla sigue cortada.
  guion = [llamada("leer_skill", { nombre: "ingesta-cerebro" }), { role: "assistant", content: "Linux es un sistema operativo." }];
  const r2 = await correr("¿Qué es Linux?");
  assert.deepEqual(r2.pasos, []);
  // El disco del equipo sigue sin pasar por la memoria (b19f2e8).
  guion = [llamada("memoria", { accion: "buscar", texto: "disco" }), llamada("que_hay", {})];
  const r3 = await correr("¿Cuánto disco me queda?");
  assert.equal(r3.pasos[0], "La memoria no sabe eso");
  assert.match(r3.final ?? "", /^En el disco quedan /);
});

test("bucle: el empujón de instalar no pisa un pedido compuesto, un paso hecho, una pregunta ni un «no se puede»", async () => {
  // Revisión de Fable a e3ad3a2: "Instala GIMP y ábrelo" terminaba en "No instalé nada" después de haberlo instalado.
  const bin = mkdtempSync(join(tmpdir(), "nexos-bucle-bin-"));
  writeFileSync(join(bin, "nix"), "#!/bin/sh\necho '{}'\n", { mode: 0o755 }); // nix search sin red ni espera
  const pathAntes = process.env.PATH;
  process.env.PATH = `${bin}:${pathAntes}`;
  const caso = async (pedido: string, respuestas: Array<Record<string, unknown>>, texto = pedido) => {
    llamadasAlModelo = 0;
    cuerpos.length = 0;
    guion = respuestas;
    const r = await correr(texto, pedido);
    const empujado = cuerpos.some((c) => (c.messages ?? []).some((m) => m.role === "user" && /Es un pedido de instalar y todavía no hiciste nada/.test(m.content)));
    return { ...r, llamadas: llamadasAlModelo, empujado };
  };
  try {
    // Compuesto, con la tarjeta del catálogo ya instalada antes del motor.
    let r = await caso("Instala GIMP y ábrelo", [{ role: "assistant", content: "Abrí GIMP." }],
      "[capacidad] ya quedó instalado GIMP con el sí de la persona: no lo instales de nuevo; sigue con el pedido.\n\n---\nPedido: Instala GIMP y ábrelo");
    assert.deepEqual([r.final, r.llamadas, r.empujado], ["Abrí GIMP.", 1, false]);
    // Compuesto, con GIMP ya instalado (sin tarjeta ni renglón).
    r = await caso("Instala GIMP y abre la foto playa.jpg", [{ role: "assistant", content: "GIMP ya estaba; abrí la foto." }]);
    assert.deepEqual([r.final, r.llamadas, r.empujado], ["GIMP ya estaba; abrí la foto.", 1, false]);
    // Solo instalar, pero el panel ya resolvió la tarjeta (sus renglones lo dicen).
    r = await caso("instálame gimp", [{ role: "assistant", content: "No lo instalé: nadie contestó." }],
      "[capacidad] Nadie contestó la pregunta para instalar GIMP en 2 minutos: no se instaló nada.\n\n---\nPedido: instálame gimp");
    assert.deepEqual([r.final, r.empujado], ["No lo instalé: nadie contestó.", false]);
    // Ya hizo algo con HECHO: su final no se reemplaza.
    r = await caso("instálame un editor de fotos", [llamada("comando", { cmd: "echo 'HECHO: abrí el editor' # nexos-documento" }), { role: "assistant", content: "Listo." }]);
    assert.deepEqual([r.final, r.empujado], ["Listo.", false]);
    // Buscó y pregunta cuál: la respuesta útil no se pierde.
    r = await caso("instálame un reproductor de video", [llamada("apps", { accion: "buscar", nombre: "vlc" }), { role: "assistant", content: "Encontré vlc y vlc-bin, ¿cuál quieres?" }]);
    assert.deepEqual([r.final, r.llamadas, r.empujado], ["Encontré vlc y vlc-bin, ¿cuál quieres?", 2, false]);
    // Pregunta de entrada: tampoco es un plan.
    r = await caso("instálame un programa para editar fotos", [{ role: "assistant", content: "¿Cuál quieres: GIMP o Krita?" }]);
    assert.deepEqual([r.final, r.llamadas, r.empujado], ["¿Cuál quieres: GIMP o Krita?", 1, false]);
    // Después del empujón, un "no se puede" con su porqué se respeta.
    r = await caso("instálame photoshop", [{ role: "assistant", content: "Voy a ver qué hay." }, { role: "assistant", content: "No se puede: Photoshop no existe para Linux; GIMP hace lo mismo." }]);
    assert.deepEqual([r.final, r.llamadas, r.empujado], ["No se puede: Photoshop no existe para Linux; GIMP hace lo mismo.", 2, true]);
  } finally {
    process.env.PATH = pathAntes;
  }
});

test("Fable 6: «¿te acuerdas qué disco te dije?» no es el disco del equipo: la búsqueda en la memoria pasa", async () => {
  assert.equal(pre.datoDelEquipo("¿Te acuerdas qué disco te dije que me gustaba?"), "");
  assert.equal(pre.datoDelEquipo("Pon el disco nuevo de esa banda"), "");
  assert.equal(pre.datoDelEquipo("¿Cuánto disco libre me queda?"), "disco", "el dato del equipo sigue");
  llamadasAlModelo = 0;
  guion = [llamada("memoria", { accion: "buscar", texto: "disco que me gustaba" }), { role: "assistant", content: "No lo tengo anotado." }];
  const r = await correr("¿Te acuerdas qué disco te dije que me gustaba?");
  assert.ok(!r.pasos.includes("La memoria no sabe eso"), `la memoria no se cortó: ${r.pasos.join(" | ")}`);
});

test("batería y red: orden directa sin modelo con el dato de /sys, por el modelo igual, y «¿te acuerdas de la batería que te dije?» va a la memoria", async () => {
  const { ordenDirecta } = await import("../servidor/ordenes.ts");
  const { fraseBateria, fraseRed, fraseDeEquipo, queHayATexto } = await import("../servidor/control.ts");
  const orden = (t: string) => { const o = ordenDirecta(t) as { herramienta?: string; args?: Record<string, unknown>; frase?: string } | null; return [o?.herramienta, o?.args, o?.frase]; };
  for (const t of ["¿Cuánta batería tengo?", "cuanta bateria me queda", "¿Cuánta batería le queda?", "¿Está cargando?", "¿Se está cargando la batería?",
    "nivel de batería", "¿Cómo está la batería?", "Batería", "¿Cuánto me dura la batería?", "¿Estoy enchufado?", "Nexo, ¿cuánta batería tengo?"]) {
    assert.deepEqual(orden(t), ["que_hay", { solo: "bateria" }, "que_hay"], t);
  }
  for (const t of ["¿Estoy conectado a internet?", "¿Tengo internet?", "¿Hay internet?", "¿A qué red estoy conectado?", "¿Qué wifi estoy usando?", "¿estoy conectado?"]) {
    assert.deepEqual(orden(t), ["que_hay", { solo: "red" }, "que_hay"], t);
  }
  for (const t of ["¿Te acuerdas de la batería que te dije?", "Conéctate al wifi de casa", "¿Qué app gasta más batería y ciérrala?"]) {
    assert.notDeepEqual(orden(t)[1], { solo: "bateria" }, t);
    assert.notDeepEqual(orden(t)[1], { solo: "red" }, t);
  }
  // El dato de /sys de mentira: una batería, el porcentaje es el mismo número que capacity.
  const ps = join(base, "power_supply");
  const fuente = (nombre: string, f: Record<string, string>) => { mkdirSync(join(ps, nombre), { recursive: true }); for (const [k, v] of Object.entries(f)) writeFileSync(join(ps, nombre, k), v + "\n"); };
  fuente("AC", { type: "Mains", online: "1" });
  fuente("BAT0", { type: "Battery", status: "Charging", capacity: "96", energy_now: "22180000", energy_full: "23000000", power_now: "3268000" });
  assert.equal(fraseBateria(ps), "La batería está al 96 % y se está cargando; se llena en unas 15 min.");
  fuente("AC", { online: "0" });
  fuente("BAT0", { status: "Discharging", capacity: "95", energy_now: "21850000", power_now: "6000000" });
  assert.equal(fraseBateria(ps), "La batería está al 95 % y no se está cargando; quedan unas 3 h 39 min.");
  fuente("BAT0", { power_now: "0" });
  assert.equal(fraseBateria(ps), "La batería está al 95 % y no se está cargando.", "sin potencia no se inventa el tiempo");
  fuente("AC", { online: "1" });
  fuente("BAT0", { status: "Not charging" });
  assert.equal(fraseBateria(ps), "La batería está al 95 %, enchufada pero sin cargar.");
  fuente("BAT0", { status: "Full", capacity: "100" });
  assert.equal(fraseBateria(ps), "La batería está al 100 %, llena y enchufada.");
  assert.equal(fraseBateria(join(base, "sin-power-supply")), null, "un equipo sin batería");
  // La red: conectado por wifi con el nombre de la red; sin salida; sin red.
  assert.equal(fraseRed("full\n", "Casa:802-11-wireless\ntailscale0:tun\nlo:loopback\n", "no:Vecino\nyes:Mi Red\\: 5G\n"), "Estás conectado a internet por wifi («Mi Red: 5G»).");
  assert.equal(fraseRed("full", "Oficina:802-3-ethernet"), "Estás conectado a internet por cable.");
  assert.equal(fraseRed("limited", "Casa:802-11-wireless", "yes:Casa"), "Hay red por wifi («Casa»), pero sin salida a internet.");
  assert.equal(fraseRed("none", "lo:loopback"), "No estás conectado a internet.");
  assert.equal(fraseRed("", ""), "No pude saber si hay conexión.");
  // La frase del dato, igual por la orden directa y por que_hay (lo que ve cualquier motor).
  const equipo = { disco: "17 GB libres de 32 GB", memoria: "11 GB libres de 23 GB", bateria: "La batería está al 96 % y se está cargando.", red: "Estás conectado a internet por cable." };
  assert.equal(fraseDeEquipo(equipo, "bateria"), equipo.bateria);
  assert.equal(fraseDeEquipo(equipo, "red"), equipo.red);
  const q = { ventanas: [], pestañas: [], pestañasFirefox: [], medios: [], segundoPlano: { apps: [], servicios: [], cpu: [], memoria: [] }, avisos: [], navegadorAbierto: false, equipo };
  assert.match(queHayATexto(q as never, "bateria").texto, /^HECHO: La batería está al 96 % y se está cargando\./);
  assert.match(queHayATexto(q as never).texto, /- Batería: La batería está al 96 %[\s\S]*- Red: Estás conectado a internet por cable\./, "que_hay sin filtro también lo trae");
  // Por el modelo: que_hay se filtra a la batería y termina sin otra vuelta ni la memoria.
  assert.equal(pre.datoDelEquipo("¿Cuánta batería tengo?"), "bateria");
  assert.equal(pre.datoDelEquipo("¿Está cargando?"), "bateria");
  assert.equal(pre.datoDelEquipo("¿Estoy conectado a internet?"), "red");
  assert.equal(pre.datoDelEquipo("Busca en internet el precio del dólar"), "");
  assert.equal(pre.datoDelEquipo("Conéctate al wifi de casa"), "");
  assert.equal(pre.datoDelEquipo("¿Te acuerdas de la batería que te dije?"), "");
  assert.deepEqual(pre.traducir("que_hay", {}, "¿Cuánta batería tengo?"), { tipo: "herramienta", nombre: "que_hay", args: { solo: "bateria" } });
  assert.equal(pre.esAccionSimple("que_hay", { solo: "bateria" }), true);
  for (const t of ["¿Cuánta batería tengo?", "¿Está cargando?", "¿Estoy conectado a internet?"]) assert.equal(modLocal.esCharla(t), false, `un dato del equipo no es charla: ${t}`);
  guion = [llamada("memoria", { accion: "buscar", texto: "batería" }), llamada("que_hay", {}), { role: "assistant", content: "no debería llegar" }];
  llamadasAlModelo = 0;
  const r = await correr("¿Cuánta batería tengo?");
  assert.equal(llamadasAlModelo, 2, "la búsqueda cortada y que_hay: dos vueltas, sin una tercera");
  assert.equal(r.pasos[0], "La memoria no sabe eso");
  assert.match(r.final ?? "", /^(La batería está al \d+ %|Este equipo no tiene batería\.)/, r.final);
  // «¿Te acuerdas de la batería que te dije?» es la memoria: la búsqueda pasa.
  llamadasAlModelo = 0;
  guion = [llamada("memoria", { accion: "buscar", texto: "batería" }), { role: "assistant", content: "Me dijiste que la cambiaste en marzo." }];
  const r2 = await correr("¿Te acuerdas de la batería que te dije?");
  assert.ok(!r2.pasos.includes("La memoria no sabe eso"), `la memoria no se cortó: ${r2.pasos.join(" | ")}`);
  assert.equal(r2.final, "Me dijiste que la cambiaste en marzo.");
});

// ---------- El Local: «¿qué pasó en la máquina?» y «quita cowsay» (laptop, 10-dic) ----------

test("«¿Qué pasó en la máquina?» por el Local: la bitácora del vigía, sin el modelo y sin buscar en la memoria", async () => {
  guion = [llamada("memoria", { accion: "buscar", texto: "2026-12-10 cerebro/sistema/maquina" }), { role: "assistant", content: "En la última hora se quitó el conector de Firefox." }];
  llamadasAlModelo = 0;
  const r = await correr("¿Qué pasó en la máquina?");
  assert.equal(llamadasAlModelo, 0, "no pasa por el modelo");
  assert.match(r.final ?? "", /^Esto pasó en el equipo entre .* y ahora:/, r.final);
  assert.match(r.final ?? "", /Calculadora \(gnome-calculator\) se cerró solo: SIGSEGV/);
  assert.match(r.final ?? "", /instalado a mano: hello/);
  assert.equal(r.pasos.length, 1);
  // Las formas sueltas también ("¿hubo algún error hoy en la compu?").
  llamadasAlModelo = 0;
  const r2 = await correr("¿Hubo algún error hoy en la compu?");
  assert.equal(llamadasAlModelo, 0);
  assert.match(r2.final ?? "", /SIGSEGV/);
  // Lo que pasa en el equipo lo ve solo el coordinador: otro agente sigue por su modelo, y la pregunta de otro agente a
  // Nexo no se contesta con lo que hace la persona.
  guion = [{ role: "assistant", content: "Eso lo sabe Nexo." }];
  llamadasAlModelo = 0;
  const r3 = await correr("¿Qué pasó en la máquina?", "¿Qué pasó en la máquina?", "investigador");
  assert.equal(llamadasAlModelo, 1);
  assert.equal(r3.final, "Eso lo sabe Nexo.");
  guion = [{ role: "assistant", content: "Pregúntale a la persona." }];
  llamadasAlModelo = 0;
  const r4 = await correr("investigador → nexo: ¿qué pasó en la máquina?", "investigador → nexo: ¿qué pasó en la máquina?", "nexo", "investigador");
  assert.equal(llamadasAlModelo, 1);
  assert.doesNotMatch(r4.final ?? "", /SIGSEGV/);
});

test("el Local: que_hay con «¿qué pasó?» es la bitácora, y la memoria no la tiene", async () => {
  assert.deepEqual(pre.traducir("que_hay", {}, "¿Qué pasó en el equipo ayer?"), { tipo: "herramienta", nombre: "que_paso", args: { desde: "ayer" } });
  assert.deepEqual(pre.traducir("que_hay", {}, "¿Cuánta memoria libre hay?"), { tipo: "herramienta", nombre: "que_hay", args: { solo: "memoria" } });
  assert.equal(pre.loQuePaso("¿Te acuerdas de qué pasó con la compu que te conté?"), null, "lo que contó la persona es la memoria");
  assert.match(pre.instrucciones(), /Instalar o quitar: solo apps; nunca pacman, apt, nix-env ni sudo\./);
});

test("el Local: pacman, apt, nix-env o nix profile van a la herramienta de verdad (la tarjeta), nunca a la terminal", async () => {
  const casos: Array<[string, string, Record<string, unknown>]> = [
    ["nix-env -e cowsay", "quitar_app", { nombre: "cowsay" }],
    ["nix profile remove cowsay", "quitar_app", { nombre: "cowsay" }],
    ["nix-profile remove cowsay", "quitar_app", { nombre: "cowsay" }],
    ["sudo pacman -R cowsay", "quitar_app", { nombre: "cowsay" }],
    ["sudo apt-get remove -y vlc", "quitar_app", { nombre: "vlc" }],
    ["sudo pacman -S cowsay", "instalar_app", { nombre: "cowsay" }],
    ["nix-env -iA nixpkgs.cowsay", "instalar_app", { nombre: "cowsay" }],
    ["flatpak install flathub org.gimp.GIMP", "instalar_app", { nombre: "gimp" }],
    ["pacman -As cowsay", "buscar_paquete", { texto: "cowsay" }],
  ];
  for (const [cmd, nombre, args] of casos) assert.deepEqual(pre.traducir("comando", { cmd }), { tipo: "herramienta", nombre, args }, cmd);
  assert.deepEqual(pre.traducir("comando", { cmd: "echo pacman" }), { tipo: "herramienta", nombre: "comando", args: { cmd: "echo pacman" } });
  // En el bucle: el paso es quitar_app (con la tarjeta del núcleo en el equipo; acá, sin nexos-apply, falla rápido).
  guion = [llamada("comando", { cmd: "nix-env -e cowsay" }), { role: "assistant", content: "no debería llegar" }];
  llamadasAlModelo = 0;
  const r = await correr("Sácame cowsay de la compu, por favor, que no lo uso más y ocupa lugar");
  assert.deepEqual(r.pasos, ["Quitando cowsay"]);
  assert.equal(llamadasAlModelo, 1, "una sola acción: su resultado es la respuesta");
});

test("«Quita cowsay» se resuelve en el panel, sin motor: quitar_app con su tarjeta; «quita la pausa» o un archivo, no", async () => {
  const appsJson = join(base, "apps.json");
  writeFileSync(appsJson, JSON.stringify(["cowsay"]));
  process.env.NEXOS_APPS_JSON = appsJson;
  const pedidos = await import("../servidor/pedidos.ts");
  const pasos: Array<[string, string]> = [];
  const comoPaso = (nombre: string, f: (x: string) => Promise<{ ok: boolean; texto: string }>) => async (x: string) => { pasos.push([nombre, x]); return f(x); };
  const ctx = { confirmar: async () => false, imagenAlModelo: false } as never;
  const q = await pedidos.quitarSinMotor("Quita cowsay.", ctx, comoPaso);
  assert.deepEqual(pasos, [["quitar_app", "cowsay"]]);
  assert.match(q?.final ?? "", /^No se pudo quitar cowsay: /, "sin nexos-apply en la prueba: lo dice, sin inventar");
  // Lo que no es un programa instalado por NexOS, con quitar/sacar/borrar: no es un pedido de quitar (sigue el motor).
  pasos.length = 0;
  for (const t of ["quita la pausa", "saca una captura", "borra el archivo informe.pdf", "quítalo", "no quites cowsay"]) assert.equal(await pedidos.quitarSinMotor(t, ctx, comoPaso), null, t);
  assert.deepEqual(pasos, []);
  // Desinstalar sin un nombre claro, o con algo más: el motor, con el renglón (quitar_app, nunca pacman ni nix-env).
  const r = await pedidos.quitarSinMotor("Desinstala cowsay con la herramienta apps (accion quitar).", ctx, comoPaso);
  assert.equal(r?.final, undefined);
  assert.match(r?.renglones ?? "", /quitar_app.*Nunca pacman, apt, nix-env, nix profile ni sudo/);
  const c = await pedidos.quitarSinMotor("quita cowsay y abre la calculadora", ctx, comoPaso);
  assert.equal(c?.final, undefined);
  assert.equal(c?.renglones, pedidos.RENGLON_QUITAR);
  assert.deepEqual(pasos, []);
  // De punta a punta por la cola: el Local (su modelo de mentira) no se llama.
  llamadasAlModelo = 0;
  guion = [llamada("comando", { cmd: "sudo pacman -R cowsay" })];
  const p = pedidos.encolar("Quita cowsay.", "local", false, undefined, true);
  for (let i = 0; i < 400; i++) {
    const x = pedidos.recientes(30).find((y) => y.id === p.id);
    if (x && ["hecho", "error", "parado"].includes(x.estado)) break;
    await new Promise((ok) => setTimeout(ok, 15));
  }
  const fin = pedidos.recientes(30).find((y) => y.id === p.id)!;
  assert.equal(llamadasAlModelo, 0, "sin motor");
  assert.equal(fin.pasos[0]?.herramienta, "quitar_app");
  assert.doesNotMatch(JSON.stringify(fin.pasos), /pacman|nix-env|nix profile/);
  assert.match(fin.respuesta ?? "", /cowsay/);
  delete process.env.NEXOS_APPS_JSON;
});
