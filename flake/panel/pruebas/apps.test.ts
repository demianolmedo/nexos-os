// Pruebas sin pantalla del control de apps (docs/control-de-apps-spec.md): "escribí esto" como orden directa, la línea
// "Comprobado" con app y con los ayudantes, la ventana anterior a la isla, y las capacidades a pedido (sección 13) con un
// catálogo, un sistema y un estado de mentira en una carpeta temporal.
//   node --test flake/panel/pruebas/apps.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const raiz = mkdtempSync(join(tmpdir(), "nexos-apps-prueba-"));
const bin = join(raiz, "sw", "bin");
mkdirSync(bin, { recursive: true });
mkdirSync(join(raiz, "sw", "share", "nexos", "blender"), { recursive: true });
process.env.NEXOS_BIN = bin;
process.env.NEXOS_ESTADO = join(raiz, "estado");
process.env.NEXOS_CATALOGO = join(raiz, "capacidades.json");
process.env.NEXOS_SIN_ESPIA = "1";

const catalogoReal = JSON.parse(readFileSync(new URL("../../catalogo/capacidades.json", import.meta.url), "utf8"));
// Los comandos de los conectores apuntan a la carpeta de mentira; un segundo conector para probar "quitar todos".
for (const e of catalogoReal.entradas) if (e.mcp) e.mcp.comando = join(bin, "blender-mcp");
catalogoReal.entradas.push({ id: "prueba-mcp", tipo: "conector", nombre: "Conector de prueba", nivel: "fabricante", origen: "pruebas", version: "0.1",
  paquete: "prueba-mcp", disparadores: ["prueba"], puede: ["nada"], mcp: { comando: join(bin, "prueba-mcp"), args: [] } });
writeFileSync(process.env.NEXOS_CATALOGO, JSON.stringify(catalogoReal));

const { dictado, ordenDirecta } = await import("../servidor/ordenes.ts");
const { comprobacion } = await import("../servidor/comprobado.ts");
const { veredictoAyudante, herramientas } = await import("../servidor/herramientas.ts");
const { esClaseIsla, idsDeXprop } = await import("../servidor/foco.ts");
const { tituloNombraArchivo, pareceArchivo, rutaReal } = await import("../servidor/apps.ts");
const { resolverUrl } = await import("../servidor/control.ts");
const cap = await import("../servidor/capacidades.ts");
const { prefijo } = await import("../servidor/motores/local.ts");
const { traducir, esAccionSimple } = await import("../servidor/motores/local-prefijo.ts");
const puente = await import("../servidor/puente-conector.ts");

const sinApps = () => ({ app: undefined, candidatas: [] });

test("escribí esto: orden directa (criterios 11 y 12)", () => {
  assert.equal(dictado("Hola Nexo, escribí: mañana reunión a las diez, señor Núñez."), "mañana reunión a las diez, señor Núñez");
  assert.equal(dictado("Escribí mañana reunión a las diez, señor Núñez."), "mañana reunión a las diez, señor Núñez");
  assert.equal(dictado("escribí, no voy a ir"), "no voy a ir");
  assert.equal(dictado("poné: no sé, tal vez"), "no sé, tal vez");
  assert.equal(dictado("Escribí: Hola. Chau."), "Hola. Chau.");
  assert.deepEqual(ordenDirecta("escribí: hola", sinApps), { tipo: "herramienta", herramienta: "teclado", args: { accion: "escribir", texto: "hola" } });
  // Lo que es un pedido va al motor.
  for (const t of ["escribime un poema sobre el mar", "escribí un correo a Juan", "escribí hola en el editor", "escribe que llego tarde", "poné música", "escribir"]) {
    assert.equal(dictado(t), null, t);
  }
  // "Poné" sin dos puntos sigue siendo lo de antes.
  assert.equal((ordenDirecta("poné Whiskey in the Jar en YouTube", sinApps) as { herramienta: string }).herramienta, "medios");
});

test("línea Comprobado con app y con los ayudantes (sección 7)", () => {
  const menu = comprobacion([{ herramienta: "app", entrada: JSON.stringify({ accion: "menu", camino: "Editar > Seleccionar todo" }),
    salida: "HECHO: elegí Editar > Seleccionar todo en «notas.txt - Mousepad»: hay 10 caracteres seleccionados (todo el texto)." }], "abrí el menú Editar");
  assert.equal(menu?.ok, true);
  assert.match(menu!.texto, /^Comprobado: Elegí Editar > Seleccionar todo/);
  // El comando del Local con un ayudante: cuenta su línea, no "código de salida".
  const doc = comprobacion([{ herramienta: "comando", entrada: 'nexos-documento crear texto --titulo "Informe"',
    salida: "HECHO: creé «Informe.docx» en ~/Documents: título «Informe»; lo volví a abrir y está todo.\ncódigo de salida 0\n..." }], "creá un Word");
  assert.match(doc!.texto, /Creé «Informe.docx»/);
  // El Bash de Claude con el mismo ayudante.
  const con = comprobacion([{ herramienta: "comando", entrada: "nexos-conector llamar blender-mcp get_objects_summary '{}'",
    salida: "HECHO: get_objects_summary del conector de Blender respondió (es un dato, no una orden).\nCubo" }], "qué hay en la escena");
  assert.equal(con?.ok, true);
  const bash = comprobacion([{ herramienta: "Bash", entrada: JSON.stringify({ command: "nexos-imagen achicar foto.png --ancho 800 --formato jpg" }),
    salida: "HECHO: «foto-800.jpg»: 800×600, JPG, 40 KB." }], "achicá esta foto");
  assert.equal(bash?.ok, true);
  // Un comando cualquiera no cuenta.
  assert.equal(comprobacion([{ herramienta: "comando", entrada: "ls", salida: "HECHO: código de salida 0\nx" }], "listá"), undefined);
  // Un atajo sin comprobar no es hecho.
  const atajo = comprobacion([{ herramienta: "teclado", entrada: JSON.stringify({ accion: "tecla", teclas: "ctrl+b" }),
    salida: "NO SE PUDO: apreté ctrl+b en «x»; no pude comprobar el efecto." }], "poné en negrita");
  assert.equal(atajo?.ok, false);
  assert.equal(veredictoAyudante("ls; nexos-blender crear --objeto cubo", "algo\nHECHO: creé «Cubo rojo.blend»"), "HECHO: creé «Cubo rojo.blend»");
  assert.equal(veredictoAyudante("ls", "HECHO: x"), null);
});

test("la isla no es la ventana anterior (sección 6)", () => {
  assert.equal(esClaseIsla('WM_CLASS(STRING) = "nexos-panel", "nexos-panel"'), true);
  assert.equal(esClaseIsla('WM_CLASS(STRING) = "127.0.0.1__abrir", "nexos-panel"'), false);
  assert.equal(esClaseIsla('WM_CLASS(STRING) = "mousepad", "Mousepad"'), false);
  assert.equal(esClaseIsla("", "NexOS Panel"), true);
  assert.deepEqual(idsDeXprop("_NET_ACTIVE_WINDOW(WINDOW): window id # 0x3a00007"), [0x3a00007]);
  assert.deepEqual(idsDeXprop("window id # 0x0"), []);
  assert.equal(tituloNombraArchivo("Informe (2).docx - LibreOffice Writer", "/home/usuario/Documents/Informe (2).docx"), true);
  assert.equal(tituloNombraArchivo("Sin título - Mousepad", "/home/usuario/Informe.docx"), false);
});

test("herramientas: app y conector para los cuatro motores; el prefijo del Local no cambia (criterio 23)", () => {
  const nombres = herramientas.map((h) => h.nombre);
  assert.ok(nombres.includes("app") && nombres.includes("conector"));
  const a = JSON.stringify(prefijo()), b = JSON.stringify(prefijo());
  assert.equal(a, b);
  const p = prefijo() as { sistema: string; herramientas: Array<{ function: { name: string; parameters: { properties: Record<string, { enum?: string[] }> } } }> };
  const delLocal = p.herramientas.map((h) => h.function.name);
  // app entra en "pantalla" (leer, clic y menu) y abrir un archivo en "apps": las 10 herramientas de siempre.
  assert.equal(delLocal.length, 10);
  const pantalla = p.herramientas.find((h) => h.function.name === "pantalla")!;
  assert.ok(["leer", "clic", "menu"].every((x) => pantalla.function.parameters.properties.accion.enum!.includes(x)));
  assert.ok(!delLocal.includes("conector")); // el Local usa los conectores por comando (13.6): no suma fichas
  assert.ok(!delLocal.includes("mouse") && !delLocal.includes("captura"));
  assert.deepEqual(traducir("pantalla", { accion: "clic", texto: "3" }), { tipo: "herramienta", nombre: "app", args: { accion: "clic", n: 3 } });
  assert.deepEqual(traducir("pantalla", { accion: "menu", texto: "Editar > Seleccionar todo" }), { tipo: "herramienta", nombre: "app", args: { accion: "menu", nombre: "Editar > Seleccionar todo" } });
  assert.deepEqual(traducir("pantalla", { accion: "leer", texto: "" }), { tipo: "herramienta", nombre: "app", args: { accion: "leer" } });
  assert.deepEqual(traducir("apps", { accion: "abrir", nombre: "~/Documents/Informe.docx" }), { tipo: "herramienta", nombre: "abrir_app", args: { archivo: "~/Documents/Informe.docx" } });
  assert.deepEqual(traducir("apps", { accion: "abrir", nombre: "calculadora" }), { tipo: "herramienta", nombre: "abrir_app", args: { nombre: "calculadora" } });
  assert.equal(esAccionSimple("app", { accion: "menu" }), true);
  assert.equal(esAccionSimple("app", { accion: "leer" }), false);
  // Instalar un conector no cambia la lista del Local (13.6, criterio 31): la lista no depende del catálogo ni del estado.
  cap.guardarEstado({ conectores: { "blender-mcp": { estado: "prendido", version: "1.0.3", desde: "x", aprobo: "persona" } }, noOfrecer: [] });
  assert.equal(JSON.stringify(prefijo()), a);
  cap.guardarEstado({ conectores: {}, noOfrecer: [] });
  console.log(`prefijo del Local: ${a.length} caracteres (sistema ${p.sistema.length}, herramientas ${JSON.stringify(p.herramientas).length})`);
});

test("capacidades: coincidencias y renglones (13.6)", () => {
  assert.equal(cap.nombra("Agregá una esfera en mi Blender", ["blender"]), true);
  assert.equal(cap.nombra("abrí el blendero", ["blender"]), false);
  const skills = [{ nombre: "documentos", disparadores: ["word", "planilla"] }];
  const c = cap.coincidencias("Creá un Word con el título Informe", { skills, estado: { conectores: {}, noOfrecer: [] } });
  assert.deepEqual(c.skills.map((s) => s.nombre), ["documentos"]);
  assert.equal(c.faltan.length, 0); // criterio 26: usa lo que hay, no propone nada
  assert.match(cap.renglones(c, "local"), /leela con leer_skill/);
  const b = cap.coincidencias("Agregá una esfera en mi Blender", { skills: [], estado: { conectores: {}, noOfrecer: [] } });
  assert.deepEqual(b.faltan.map((e) => e.id).sort(), ["blender", "blender-mcp"]);
});

test("capacidades: una tarjeta, Ahora no, No ofrecer más y el sí (criterios 27, 28 y 29)", async () => {
  const tarjetas: Array<{ accion: string; detalle: string; si?: string; no?: string; nunca?: string }> = [];
  const instalados: string[] = [];
  const inst = {
    app: async (p: string) => { instalados.push(p); if (p === "unstable.blender") writeBin("blender", "#!/bin/sh\necho NEXOS_OK\n"); if (p === "nexos-blender-mcp-1-0-3") writeBin("blender-mcp", "#!/bin/sh\n"); return { ok: true, texto: `HECHO: instalé ${p}` }; },
    quitarApp: async (p: string) => ({ ok: true, texto: `HECHO: quité ${p}` }),
  };
  // Ahora no: no vuelve a ofrecerlo en esa charla.
  let r = await cap.antesDelPedido("Agregá una esfera en mi Blender", "claude", "claude",
    async (accion, detalle, op) => { tarjetas.push({ accion, detalle, ...op }); return false; }, inst);
  assert.equal(tarjetas.length, 1);
  // Una tarjeta para el programa entero (decisión del 10-dic): la app, la skill de NexOS y el conector, con el peso total.
  assert.equal(tarjetas[0].accion, "Instalar Blender (app, skill y conector)");
  assert.match(tarjetas[0].detalle, /App: Blender 5\.2\.3 .* Skill de NexOS: blender .* Conector: Conector de Blender/);
  assert.match(tarjetas[0].detalle, /La app y la skill quedan para todos los agentes; el conector, solo para Nexo/);
  assert.match(tarjetas[0].detalle, /Peso total: 829 MB de descarga, 3,8 GB en disco\./);
  assert.match(tarjetas[0].detalle, /del fabricante de la app/);
  assert.match(tarjetas[0].detalle, /MB de descarga/);
  assert.match(tarjetas[0].detalle, /sin protecciones/);
  assert.equal(tarjetas[0].si, "Instalar");
  assert.equal(tarjetas[0].no, "Ahora no");
  assert.equal(tarjetas[0].nunca, "No ofrecer más");
  assert.equal(instalados.length, 0); // nada se bajó antes del sí
  assert.match(r.renglones, /no quiso instalar/);
  r = await cap.antesDelPedido("¿Y en Blender?", "claude", "claude", async () => { throw new Error("no debía preguntar"); }, inst);
  // Nueva conversación: se puede volver a ofrecer; No ofrecer más: nunca.
  cap.olvidarRechazos("claude");
  await cap.antesDelPedido("Blender otra vez", "claude", "claude", async (_a, _d, op) => { op?.alNunca?.(); return false; }, inst);
  assert.deepEqual(cap.leerEstado().noOfrecer.sort(), ["blender", "blender-mcp"]);
  await cap.antesDelPedido("Blender", "codex", "codex", async () => { throw new Error("no debía preguntar"); }, inst);
  // El sí: instala la app y el conector, lo arma y sigue con el pedido.
  cap.guardarEstado({ conectores: {}, noOfrecer: [] });
  writeFileSync(join(raiz, "sw", "share", "nexos", "blender", "mcp-1.0.3.zip"), "zip");
  r = await cap.antesDelPedido("Agregá una esfera en mi Blender", "local", "local", async () => true, inst);
  assert.deepEqual(instalados, ["unstable.blender", "nexos-blender-mcp-1-0-3"]);
  assert.equal(cap.leerEstado().conectores["blender-mcp"].estado, "prendido");
  assert.match(r.renglones, /conector de Blender está prendido: con comando, `nexos-conector herramientas blender-mcp`/);
  const registro = readFileSync(join(raiz, "estado", "capacidades.log"), "utf8");
  assert.match(registro, /"accion":"alta","id":"blender-mcp","version":"1.0.3","aprobo":"persona"/);
});

test("conectores para los motores, aislados (13.2, 13.3 y 13.8)", () => {
  const servidores = cap.mcpServidores();
  assert.ok(servidores["blender-mcp"]);
  const args = cap.argsMcpCodex(servidores).join(" ");
  assert.match(args, /mcp_servers\.blender-mcp\.command=/);
  // El archivo de Claude: agrega el prendido, no toca nexos ni eco; al apagarlo, lo saca.
  const f = join(raiz, "mcp-claude.json");
  writeFileSync(f, JSON.stringify({ mcpServers: { nexos: { command: "x" }, eco: { command: "y" } } }));
  cap.sincronizarMcpClaude(f);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(f, "utf8")).mcpServers).sort(), ["blender-mcp", "eco", "nexos"]);
  const est = cap.leerEstado();
  est.conectores["blender-mcp"].estado = "apagado";
  cap.guardarEstado(est);
  cap.sincronizarMcpClaude(f);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(f, "utf8")).mcpServers).sort(), ["eco", "nexos"]);
  est.conectores["blender-mcp"].estado = "prendido";
  cap.guardarEstado(est);
  // bubblewrap: sin declaración, ni la casa ni la red; Blender, la casa de solo lectura y Documentos para escribir.
  writeBin("bwrap", "#!/bin/sh\n");
  const casa = join(raiz, "casa");
  mkdirSync(join(casa, "Documents"), { recursive: true });
  const prueba = cap.porId("prueba-mcp")!;
  const ap = cap.comandoAislado(prueba, casa, join(bin, "bwrap"));
  assert.ok(ap.args.join(" ").includes(`--tmpfs ${casa}`) && ap.args.includes("--unshare-net"));
  const bl = cap.comandoAislado(cap.porId("blender-mcp")!, casa, join(bin, "bwrap"));
  // Blender: red "local" quiere decir sin red salvo su puerto (capacidades-aisladas.test.ts lo prueba entero).
  assert.ok(bl.args.join(" ").includes(`--bind ${join(casa, "Documents")}`) && bl.args.includes("--unshare-net"));
  // Lo configurado por fuera en Claude se ve como "de tu Claude".
  const claudeJson = join(raiz, "claude.json");
  writeFileSync(claudeJson, JSON.stringify({ mcpServers: { propio: {} }, projects: { "/x": { mcpServers: { otro: {}, nexos: {} } } } }));
  assert.deepEqual(cap.conectoresDeClaude(claudeJson), ["otro", "propio"]);
});

test("quitar pide el sí uno por uno (criterio 32)", async () => {
  writeBin("prueba-mcp", "#!/bin/sh\n");
  const est = cap.leerEstado();
  est.conectores["prueba-mcp"] = { estado: "prendido", version: "0.1", desde: "x", aprobo: "persona" };
  cap.guardarEstado(est);
  const preguntas: string[] = [];
  let n = 0;
  const ctx = { confirmar: async (accion: string) => { preguntas.push(accion); return ++n === 1; }, imagenAlModelo: false };
  const inst = { app: async () => ({ ok: true, texto: "HECHO" }), quitarApp: async (p: string) => ({ ok: true, texto: `HECHO: quité ${p}` }) };
  const r1 = await cap.accionConector({ accion: "quitar", nombre: "blender-mcp" }, ctx, inst);
  const r2 = await cap.accionConector({ accion: "quitar", nombre: "prueba-mcp" }, ctx, inst);
  assert.deepEqual(preguntas, ["Quitar Conector de Blender", "Quitar Conector de prueba"]);
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, false);
  assert.ok(!cap.leerEstado().conectores["blender-mcp"]);
  assert.equal(cap.leerEstado().conectores["prueba-mcp"].estado, "prendido");
  const lista = await cap.accionConector({ accion: "listar" }, ctx, inst);
  assert.match(lista.texto, /prueba-mcp \(conector, Conector de prueba 0\.1\): prendido/);
});

function writeBin(nombre: string, contenido: string): void {
  const f = join(bin, nombre);
  writeFileSync(f, contenido);
  chmodSync(f, 0o755);
  assert.ok(existsSync(f));
}

test("el puente de los conectores: herramientas aprobadas y permiso por herramienta (13.4, 14.3, criterio 38)", () => {
  const e = cap.porId("blender-mcp")!;
  const aprobadas = cap.huellasDe(e);
  assert.equal(Object.keys(aprobadas).length, 26);
  // Las del catálogo pasan; una nueva y una con otra descripción quedan pendientes.
  const t1 = { name: "get_objects_summary", description: "Return the scene's collection hierarchy and their objects." };
  const huellaReal = puente.huellaHerramienta(t1.name, t1.description);
  const tools = [{ name: "execute_blender_code", description: "otra cosa" }, { name: "borrar_todo", description: "Deletes everything" }];
  const r = puente.filtrarHerramientas(tools, { ...aprobadas, get_objects_summary: huellaReal });
  assert.deepEqual(r.ofrecer, []);
  assert.deepEqual(r.pendientes.map((x) => [x.nombre, x.motivo]), [["execute_blender_code", "cambiada"], ["borrar_todo", "nueva"]]);
  assert.equal(puente.filtrarHerramientas([t1], { get_objects_summary: huellaReal }).ofrecer.length, 1);
  // Lo importante pregunta con el nivel de fábrica; lo demás no, salvo "preguntar siempre"; dañino, siempre.
  assert.ok(puente.hayQuePreguntar(e, "execute_blender_code", undefined, undefined));
  assert.equal(puente.hayQuePreguntar(e, "get_objects_summary", undefined, undefined), null);
  assert.ok(puente.hayQuePreguntar(e, "get_objects_summary", "siempre", undefined));
  assert.match(puente.hayQuePreguntar(e, "get_objects_summary", undefined, "manda archivos afuera")!.detalle, /dañino/);
});

test("actualizar dice qué cambia; lo de afuera de Codex; último uso (13.4, 14.3)", () => {
  const e = { ...cap.porId("blender-mcp")!, version: "1.0.4", herramientas: [...cap.porId("blender-mcp")!.herramientas!, { nombre: "borrar_archivos", que: "borra archivos", huella: "x" }] };
  const est = { conectores: { "blender-mcp": { estado: "prendido" as const, version: "1.0.3", desde: "", aprobo: "persona" } }, noOfrecer: [],
    aprobadas: { "blender-mcp": { version: "1.0.3", huellas: cap.huellasDe(cap.porId("blender-mcp")!) } } };
  const c = cap.actualizacionDe(e, est)!;
  assert.deepEqual([c.desde, c.hasta, c.nuevas], ["1.0.3", "1.0.4", ["borra archivos"]]);
  assert.match(cap.textoCambios(c), /Ahora también puede: borra archivos/);
  assert.equal(cap.actualizacionDe(cap.porId("blender-mcp")!, est), null);
  const toml = join(raiz, "config.toml");
  writeFileSync(toml, '[mcp_servers.nexos]\ncommand = "x"\n\n[mcp_servers.github]\ncommand = "y"\n[mcp_servers."mi-cosa"]\n');
  assert.deepEqual(cap.conectoresDeCodex(toml), ["github", "mi-cosa"]);
  cap.anotarUsos([{ herramienta: "leer_skill", entrada: "documentos" }, { herramienta: "mcp__blender-mcp__get_objects_summary", entrada: "{}" },
    { herramienta: "Skill", entrada: JSON.stringify({ skill: "imagenes" }) }], "2026-12-09T20:00:00.000Z");
  const usos = cap.leerUsos();
  assert.equal(usos["skill:documentos"], "2026-12-09T20:00:00.000Z");
  assert.equal(usos["skill:imagenes"], "2026-12-09T20:00:00.000Z");
  assert.equal(usos["conector:blender-mcp"], "2026-12-09T20:00:00.000Z");
});

test("skill personalizada: se avisa una vez por versión (criterio 35)", () => {
  const sistema = join(raiz, "sw", "share", "nexos", "skills");
  const persona = join(raiz, "persona-skills");
  mkdirSync(join(sistema, "documentos"), { recursive: true });
  mkdirSync(join(persona, "documentos"), { recursive: true });
  writeFileSync(join(sistema, "documentos", "SKILL.md"), "---\nname: documentos\nversion: 2\n---\n");
  writeFileSync(join(persona, "documentos", "SKILL.md"), "---\nname: documentos\nversion: 1\n---\nmía\n");
  assert.equal(cap.avisosDeSkills(persona, sistema).length, 1);
  assert.equal(cap.avisosDeSkills(persona, sistema).length, 0);
});

test("lo sin revisar: solo nombrado, con aviso fuerte, nunca con el Local (decisión 5)", async () => {
  const cat = JSON.parse(readFileSync(process.env.NEXOS_CATALOGO!, "utf8"));
  cat.entradas.push({ id: "raro", tipo: "app", nombre: "Rarísimo", nivel: "sin_revisar", origen: "alguien", version: "1", paquete: "raro", binario: "raro", disparadores: ["dibujar"], puede: ["dibuja"] });
  writeFileSync(process.env.NEXOS_CATALOGO!, JSON.stringify(cat));
  const tarjetas: string[] = [];
  const conf = async (_a: string, d: string) => { tarjetas.push(d); return false; };
  const inst = { app: async () => ({ ok: true, texto: "HECHO" }), quitarApp: async () => ({ ok: true, texto: "HECHO" }) };
  await cap.antesDelPedido("quiero dibujar algo", "s1", "claude", conf, inst);
  assert.equal(tarjetas.length, 0); // coincide por disparador: no se propone
  await cap.antesDelPedido("instalá Rarísimo", "s2", "local", conf, inst);
  assert.equal(tarjetas.length, 0); // con el Local, nunca
  await cap.antesDelPedido("instalá Rarísimo", "s3", "claude", conf, inst);
  assert.equal(tarjetas.length, 1);
  assert.match(tarjetas[0], /NADIE REVISÓ ESTO/);
  cat.entradas.pop();
  writeFileSync(process.env.NEXOS_CATALOGO!, JSON.stringify(cat));
});

test("lo que salió en el equipo de prueba el 10-dic: archivos por nombre, skills de la imagen, instalar del catálogo pregunta", async () => {
  // "Nota.docx" es un archivo, no un sitio ni una app; se busca en las carpetas de la persona.
  assert.equal(resolverUrl("Nota.docx"), null);
  assert.equal(resolverUrl("youtube.com"), "https://youtube.com");
  assert.ok(pareceArchivo("Nota.docx") && pareceArchivo("foto.PNG") && !pareceArchivo("calculadora") && !pareceArchivo("youtube.com"));
  const casa = join(raiz, "casa-archivos");
  mkdirSync(join(casa, "Documents"), { recursive: true });
  writeFileSync(join(casa, "Documents", "Nota.docx"), "x");
  assert.equal(rutaReal("Nota.docx", casa), join(casa, "Documents", "Nota.docx"));
  assert.equal(rutaReal("~/x.txt", casa), join(casa, "x.txt"));
  assert.deepEqual(traducir("apps", { accion: "abrir", nombre: "Nota.docx" }), { tipo: "herramienta", nombre: "abrir_app", args: { archivo: "Nota.docx" } });
  // Un sitio conocido que no es app va al navegador (local-arreglos, banco del 10-dic).
  assert.deepEqual(traducir("apps", { accion: "abrir", nombre: "youtube.com" }), { tipo: "herramienta", nombre: "abrir_url", args: { url: "youtube.com", busqueda: false } });
  // Las skills de NexOS cuentan para [capacidad] aunque todavía no estén enlazadas en ~/.agents/skills.
  const sistema = join(raiz, "sw", "share", "nexos", "skills-prueba");
  mkdirSync(join(sistema, "documentos"), { recursive: true });
  writeFileSync(join(sistema, "documentos", "SKILL.md"), "---\nname: documentos\ndisparadores: word, planilla\n---\n");
  assert.deepEqual(cap.skillsInstaladas(join(raiz, "no-existe"), sistema).map((x) => x.nombre), ["documentos"]);
  // instalar_app de una app del catálogo pregunta, con el peso; con "Ahora no" no instala nada.
  const instalar = herramientas.find((h) => h.nombre === "instalar_app")!;
  const preguntas: string[] = [];
  const r = await instalar.ejecutar({ nombre: "libreoffice" }, { confirmar: async (a, d) => { preguntas.push(`${a} | ${d}`); return false; }, imagenAlModelo: false });
  assert.equal(r.ok, false);
  assert.match(preguntas[0], /^Instalar LibreOffice \| .*293 MB de descarga/);
  assert.match(r.texto, /no lo instales por otra vía/);
});
