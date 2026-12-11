// Pruebas sin pantalla del archivo de capacidades para el núcleo (spec del ecosistema, sección 4c, fase C1, criterio
// 28b): con una casa, un sistema y un catálogo de mentira, lo que escribe el panel cumple el formato v1, no lleva
// direcciones, rutas ni claves (los textos del catálogo con barra se limpian), se escribe atómico con 0640 y respeta
// los topes; "esperando_ok" sigue a las tarjetas de instalar.
//   node --test flake/panel/pruebas/capacidades-nucleo.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, chmodSync, statSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const raiz = mkdtempSync(join(tmpdir(), "nexos-cap-nucleo-"));
const casa = join(raiz, "casa");
const bin = join(raiz, "sw", "bin");
const sistemaSkills = join(raiz, "sw", "share", "nexos", "skills");
for (const d of [bin, join(sistemaSkills, "documentos"), join(casa, ".agents", "skills", "mi-receta"), join(raiz, "rt", "nexos")]) mkdirSync(d, { recursive: true });
process.env.HOME = casa;
process.env.NEXOS_BIN = bin;
process.env.NEXOS_ESTADO = join(raiz, "estado");
process.env.NEXOS_CATALOGO = join(raiz, "capacidades.json");
process.env.XDG_RUNTIME_DIR = join(raiz, "rt");
process.env.ECO_RAIZ = join(raiz, "nucleo");
writeFileSync(join(sistemaSkills, "documentos", "SKILL.md"), "---\nname: documentos\ndescription: Crea y edita textos, planillas y presentaciones. Más texto.\nversion: 1.2\norigen: nexos\n---\nUsá `nexos-documento`.\n");
symlinkSync(join(sistemaSkills, "documentos"), join(casa, ".agents", "skills", "documentos"));
// Una skill de la persona con una dirección y una ruta en la descripción: esos textos no pueden ir al núcleo.
writeFileSync(join(casa, ".agents", "skills", "mi-receta", "SKILL.md"), "---\nname: mi-receta\ndescription: Guarda notas en /srv/notas y las sube a https://ejemplo.org avisando a @equipo.\n---\nMirá https://ejemplo.org\n");
writeFileSync(join(casa, ".claude.json"), JSON.stringify({ mcpServers: { "mi-servidor": { command: "/usr/bin/algo", env: { CLAVE: "secreta" } } } }));
const cat = JSON.parse(readFileSync(new URL("../../catalogo/capacidades.json", import.meta.url), "utf8"));
for (const e of cat.entradas) if (e.mcp) e.mcp.comando = join(bin, "blender-mcp");
writeFileSync(process.env.NEXOS_CATALOGO, JSON.stringify(cat));
for (const b of ["blender", "blender-mcp", "soffice"]) { writeFileSync(join(bin, b), "#!/bin/sh\n"); chmodSync(join(bin, b), 0o755); }

const cap = await import("../servidor/capacidades.ts");
const inv = await import("../servidor/capacidades-inventario.ts");
const cn = await import("../servidor/capacidades-nucleo.ts");
cap.guardarEstado({ conectores: { "blender-mcp": { estado: "prendido", version: "1.0.2", desde: "2026-12-01", aprobo: "persona", paquete: "nexos-blender-mcp-1-0-2" } }, noOfrecer: [] });

/** Las reglas del núcleo 952eaa1 (nucleo-capacidades-programas): lo opcional nuevo, bien formado; "sistema" solo en apps;
 *  control_pantalla solo en apps; rol "control_apps" solo en una skill o un conector. */
function entradaValida952(c: Record<string, unknown>): boolean {
  const base = entradaValida({ ...c, programa: undefined, control_pantalla: undefined, rol: undefined, instalada_por: undefined, aprobo: undefined, desde: undefined, huella: undefined, descarga_mb: undefined, disco_mb: undefined, se_quita: undefined, herramientas: undefined, nivel: c.nivel === "sistema" ? "nexos" : c.nivel });
  // Las herramientas de un conector con su permiso (núcleo C3; "apagada" desde 5830446): hasta 30, nombre y qué hace en
  // texto sin rutas, importante booleano y el nivel.
  const txt = (t: unknown, max: number) => typeof t === "string" && t.length <= max && !/:\/\/|@|\/|\\|[\u0000-\u001f\u007f]/.test(t);
  if (c.herramientas !== undefined && !(c.tipo === "conector" && Array.isArray(c.herramientas) && c.herramientas.length <= 30
    && (c.herramientas as Array<Record<string, unknown>>).every((h) => txt(h.nombre, 60) && txt(h.que, 160) && typeof h.importante === "boolean" && ["importante", "siempre", "apagada"].includes(String(h.nivel))))) return false;
  // C3 completa: descarga_mb y disco_mb (números medidos, los dos o ninguno) y se_quita.
  const mb = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0;
  if (!((c.descarga_mb === undefined && c.disco_mb === undefined) || (mb(c.descarga_mb) && mb(c.disco_mb)))) return false;
  if (c.se_quita !== undefined && typeof c.se_quita !== "boolean") return false;
  // I1 (núcleo capacidades-i1): instalada_por; aprobo (hasta 60, sin @ ni / ni direcciones) y desde, solo con "nexos"; huella en las skills.
  const i1 = (c.instalada_por === undefined || ["nexos", "por_fuera", "sistema"].includes(String(c.instalada_por)))
    && (c.aprobo === undefined || (c.instalada_por === "nexos" && typeof c.aprobo === "string" && c.aprobo.length <= 60 && !/:\/\/|@|\//.test(c.aprobo)))
    && (c.desde === undefined || (c.instalada_por === "nexos" && !Number.isNaN(Date.parse(String(c.desde)))))
    && (c.huella === undefined || (c.tipo === "skill" && /^[0-9a-f]{64}$/.test(String(c.huella))));
  if (!i1) return false;
  return base && (c.nivel !== "sistema" || c.tipo === "app")
    && (c.programa === undefined || /^[a-z0-9][a-z0-9._-]{0,60}$/.test(String(c.programa)))
    && (c.control_pantalla === undefined || (c.tipo === "app" && ["comprobado", "sin_probar", "no_anda"].includes(String(c.control_pantalla))))
    && (c.rol === undefined || (c.rol === "control_apps" && c.tipo !== "app"));
}

/** Las reglas con que el núcleo lee cada entrada (formato v1): la que no cumple, el núcleo la descarta. */
function entradaValida(c: Record<string, unknown>): boolean {
  const claves = new Set(["id", "tipo", "nombre", "nivel", "de", "puede", "estado", "version", "version_nueva", "peso_mb", "fija", "para", "ultimo_uso"]);
  const texto = (t: unknown, max: number) => typeof t === "string" && t.length <= max && !/:\/\/|@|\/|\\|[\u0000-\u001f\u007f]/.test(t);
  return Object.keys(c).every((k) => claves.has(k) || c[k] === undefined)
    && /^[a-z0-9][a-z0-9._-]{0,60}$/.test(String(c.id)) && ["skill", "conector", "app"].includes(String(c.tipo)) && texto(c.nombre, 60)
    && ["nexos", "fabricante", "revisado", "sin_revisar", "persona", "otro_programa"].includes(String(c.nivel))
    && (c.de === undefined || texto(c.de, 80)) && Array.isArray(c.puede) && c.puede.length <= 6 && c.puede.every((p) => texto(p, 120))
    && ["disponible", "prendida", "apagada", "con_problemas"].includes(String(c.estado))
    && (c.version === undefined || texto(c.version, 30)) && (c.version_nueva === undefined || texto(c.version_nueva, 30))
    && (c.peso_mb === undefined || (typeof c.peso_mb === "number" && c.peso_mb >= 0)) && typeof c.fija === "boolean" && c.para === "todos"
    && (c.ultimo_uso === undefined || !Number.isNaN(Date.parse(String(c.ultimo_uso))));
}

test("28b: el formato v1, con lo de la ventana Capacidades y sin direcciones, rutas ni claves", () => {
  const a = cn.armarCapacidades(inv.inventario(), { catalogoFecha: cn.fechaDelCatalogo(), esperandoInstalar: [] });
  assert.equal(a.version, 1);
  assert.equal(a.catalogo_fecha, cat.fecha); // la fecha del catálogo, no una fija (sube con cada etapa)
  assert.deepEqual(Object.keys(a).sort(), ["capacidades", "catalogo_fecha", "esperando_ok", "version"]);
  const por = Object.fromEntries(a.capacidades.map((c) => [c.id, c]));
  // Cada entrada pasa las reglas del núcleo; ids únicos; "para" siempre "todos".
  for (const c of a.capacidades) assert.ok(entradaValida952(c as unknown as Record<string, unknown>), JSON.stringify(c));
  assert.equal(new Set(a.capacidades.map((c) => c.id)).size, a.capacidades.length);
  // Ningún texto con dirección, ruta, cuenta ni la clave de un conector de afuera.
  assert.doesNotMatch(JSON.stringify(a), /:\/\/|@|\/srv|\/usr|\\\\|secreta|CLAVE|nexos-blender-mcp/);
  // Las skills: la de NexOS (se apaga, no se quita: no es fija) y la de la persona, sin su descripción con rutas.
  assert.deepEqual(por.documentos, { id: "documentos", tipo: "skill", nombre: "documentos", nivel: "nexos", puede: ["Crea y edita textos, planillas y presentaciones.", "usa comandos"],
    estado: "prendida", fija: false, para: "todos", de: "NexOS", version: "1.2", peso_mb: por.documentos.peso_mb, instalada_por: "sistema" });
  assert.equal(por["mi-receta"].nivel, "persona");
  // I1: la skill que la persona dejó por fuera; los conectores de NexOS vienen con el sistema; el conector y las apps del
  // catálogo, sin el registro de lo que instaló el panel, no afirman quién los instaló.
  assert.deepEqual([por["mi-receta"].instalada_por, por.nexos.instalada_por, por["blender-mcp"].instalada_por, por.gimp.instalada_por], ["por_fuera", "sistema", undefined, undefined]);
  assert.deepEqual(por["mi-receta"].puede, ["nombra direcciones de internet"], "la descripción trae una ruta y una dirección: se omite; el permiso en palabras queda");
  // Los dos conectores de NexOS: fijos.
  assert.deepEqual([por.nexos.fija, por.eco.fija, por.nexos.estado, por.nexos.nivel], [true, true, "prendida", "nexos"]);
  // El conector instalado: con su versión, la nueva del catálogo y "de" sin la dirección que va entre paréntesis.
  assert.deepEqual([por["blender-mcp"].estado, por["blender-mcp"].version, por["blender-mcp"].version_nueva, por["blender-mcp"].de], ["prendida", "1.0.2", "1.0.3", "Blender Lab, el proyecto de Blender"]);
  // Las apps que maneja un agente (las del catálogo): instaladas o disponibles, una sola vez cada una.
  assert.equal(por.blender.estado, "prendida");
  assert.equal(por.libreoffice.estado, "prendida");
  assert.deepEqual([por.gimp.estado, por.gimp.tipo, por.gimp.nivel], ["disponible", "app", "nexos"]);
  assert.equal(a.capacidades.filter((c) => c.id === "blender").length, 1);
  // Lo configurado en el programa de un motor: solo para ver, como "otro_programa".
  assert.deepEqual([por["claude-mi-servidor"].nivel, por["claude-mi-servidor"].tipo], ["otro_programa", "conector"]);
});

test("los textos del catálogo con barra se limpian o se omiten; el id sale del catálogo o de la carpeta", () => {
  assert.equal(cn.textoLimpio("Blender Lab, el proyecto de Blender (projects.blender.org/lab/blender_mcp)", 80), "Blender Lab, el proyecto de Blender");
  assert.equal(cn.textoLimpio("Abre archivos (.blend, .obj)", 80), "Abre archivos (.blend, .obj)", "un paréntesis sin nada prohibido queda");
  assert.equal(cn.textoLimpio("lee y escribe .docx / .xlsx", 120), undefined);
  assert.equal(cn.textoLimpio("ver https://x.org", 120), undefined);
  assert.equal(cn.textoLimpio("con\tsaltos\nde línea", 120), "con saltos de línea", "los espacios raros se reescriben como un espacio");
  assert.equal(cn.textoLimpio("con\u0007control", 120), undefined, "otro carácter de control: se omite");
  assert.equal(cn.textoLimpio("x".repeat(200), 60), "x".repeat(59) + "…", "sin espacios: se corta justo, con «…»");
  assert.equal(cn.textoLimpio("Buscar, mover y copiar archivos y carpetas de la persona con comandos, con las reglas de NexOS", 80),
    "Buscar, mover y copiar archivos y carpetas de la persona con comandos", "largo: en la última coma, sin «…»");
  assert.equal(cn.textoLimpio("Crear y cambiar escenas de Blender por su interfaz de Python sin abrir ninguna ventana del programa", 70),
    "Crear y cambiar escenas de Blender por su interfaz de Python sin…", "sin coma: en un espacio, con «…», no en medio de una palabra");
  assert.equal(cn.textoLimpio("Crear escenas de Blender sin ventana;", 120), "Crear escenas de Blender sin ventana", "sin el «;» suelto del final");
  const it = (id: string, extra: Record<string, unknown> = {}) => ({ id, nombre: "Algo", tipo: "skill", que: "hace algo", nivel: "persona", origen: "tuya", permisos: [], version: "", estado: "prendido", instalado: true, noUsado: false, peso: "", acciones: [], ...extra }) as never;
  const a = cn.armarCapacidades([it("skill:Mi Receta Ñandú"), it("skill:../../etc"), it("skill:ok"), it("disponible:ok", { tipo: "app" }), it("prueba:1")], { esperandoInstalar: ["OK", "no-existe"] });
  assert.deepEqual(a.capacidades.map((c) => c.id), ["mi-receta-nandu", "etc", "ok", "ok-app"], "ids con la forma del núcleo, sin repetir y sin los datos de prueba");
  assert.deepEqual(a.esperando_ok, ["ok-app"], "solo las que están en la lista; la tarjeta de instalar es de la app del catálogo");
  assert.equal("catalogo_fecha" in a, false);
  // Una skill y una app con el mismo nombre (en el equipo de prueba: la skill "blender" y la app Blender): van las dos, y
  // la tarjeta de instalar la app apunta a la app.
  const b = cn.armarCapacidades([it("skill:blender"), it("disponible:blender", { tipo: "app", estado: "disponible" }), it("conector:blender", { tipo: "conector" })], { esperandoInstalar: ["blender"] });
  assert.deepEqual(b.capacidades.map((c) => [c.id, c.tipo]), [["blender", "skill"], ["blender-app", "app"], ["blender-conector", "conector"]]);
  assert.deepEqual(b.esperando_ok, ["blender-conector"], "el último del catálogo con ese id (el conector); nunca la skill");
});

test("se escribe atómico, 0640, solo si cambió, y con más de 500 entradas o 512 KB no se escribe", () => {
  const nucleo = process.env.ECO_RAIZ!;
  const a = cn.armarCapacidades(inv.inventario(), { esperandoInstalar: [] });
  assert.equal(cn.escribirCapacidades(nucleo, a), "sin-nucleo");
  mkdirSync(nucleo, { recursive: true });
  writeFileSync(join(nucleo, "config.json"), "{}");
  assert.equal(cn.escribirCapacidades(nucleo, a), "escrito");
  const f = join(nucleo, "panel", "capacidades.json");
  assert.equal(statSync(f).mode & 0o777, 0o640);
  assert.deepEqual(readdirSync(join(nucleo, "panel")), ["capacidades.json"]);
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")), a);
  assert.equal(cn.escribirCapacidades(nucleo, a), "igual");
  const muchas = { ...a, capacidades: Array.from({ length: 501 }, (_, i) => ({ ...a.capacidades[0], id: `s${i}` })) };
  assert.equal(cn.escribirCapacidades(nucleo, muchas), "grande");
  const pesada = { ...a, capacidades: Array.from({ length: 500 }, (_, i) => ({ ...a.capacidades[0], id: `s${i}`, nombre: "n".repeat(60), de: "d".repeat(80), puede: Array(6).fill("x".repeat(120)) })) };
  assert.equal(cn.escribirCapacidades(nucleo, pesada), "grande");
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")), a, "el archivo anterior queda como estaba");
});

test("se mantiene: un cambio de capacidades o una tarjeta de instalar lo ponen al día en menos de 2 s", async () => {
  const nucleo = process.env.ECO_RAIZ!;
  const { oir, emitir } = await import("../servidor/eventos.ts");
  const pedidos = await import("../servidor/pedidos.ts");
  const avisos: string[] = [];
  const m = cn.mantenerCapacidades({ raiz: nucleo, oir, cadaMs: 3_600_000, avisar: (t) => avisos.push(t),
    leer: () => ({ items: inv.inventario(), esperandoInstalar: pedidos.capacidadesEsperandoOk(), catalogoFecha: cn.fechaDelCatalogo() }) });
  try {
    const f = join(nucleo, "panel", "capacidades.json");
    const leer = () => JSON.parse(readFileSync(f, "utf8")) as { capacidades: Array<{ id: string; estado: string }>; esperando_ok: string[] };
    const esperar = async (cond: () => boolean, tope = 2000) => { const t0 = Date.now(); while (Date.now() - t0 < tope) { try { if (cond()) return Date.now() - t0; } catch { /* todavía no */ } await new Promise((r) => setTimeout(r, 20)); } return -1; };
    assert.ok(await esperar(() => Array.isArray(leer().capacidades)) >= 0, "se escribe al arrancar");
    // Una tarjeta de instalar abierta: "esperando_ok"; al cerrarse, sale.
    const t = pedidos.pedirConfirmacion("p-cap", "Instalar GIMP 3.0.4", "...", { si: "Instalar", no: "Ahora no", instalar: ["gimp"] });
    const abierta = await esperar(() => leer().esperando_ok.includes("gimp"));
    assert.ok(abierta >= 0 && abierta < 2000, `con la tarjeta abierta, en ${abierta} ms`);
    pedidos.cerrarConfirmaciones();
    await t;
    assert.ok((await esperar(() => leer().esperando_ok.length === 0)) >= 0);
    // Una baja (la skill de la persona se quita) avisada con el evento "capacidades".
    const { rmSync } = await import("node:fs");
    rmSync(join(casa, ".agents", "skills", "mi-receta"), { recursive: true });
    emitir({ tipo: "capacidades" });
    const baja = await esperar(() => !leer().capacidades.some((c) => c.id === "mi-receta"));
    assert.ok(baja >= 0 && baja < 2000, `la baja, en ${baja} ms`);
    assert.deepEqual(avisos, []);
  } finally { m.parar(); }
  // El panel lo arranca y avisa cada cambio.
  const main = readFileSync(new URL("../servidor/main.ts", import.meta.url), "utf8");
  assert.match(main, /mantenerCapacidades\(\{\s+raiz: RAIZ, oir,\s+(\/\/[^\n]*\n\s+)*leer: \(\) => \(\{ items: inventario\(\), esperandoInstalar: capacidadesEsperandoOk\(\), catalogoFecha: fechaDelCatalogo\(\), \.\.\.fuentesCapacidades\(\) \}\)/);
  assert.equal([...main.matchAll(/emitir\(\{ tipo: "capacidades" \}\)/g)].length, 4, "después de un refrescar del núcleo, de un cambio en ~/.agents/skills, al terminar una orden de C3 y cuando cambia la versión de un motor");
  assert.match(main, /vigilarSkillsDeLaPersona\(\(\) => emitir\(\{ tipo: "capacidades" \}\)\);/);
  assert.match(readFileSync(new URL("../servidor/capacidades-nucleo.ts", import.meta.url), "utf8"), /cadaMs: d\.cadaMs \?\? 5 \* 60_000/);
});

test("cada 5 minutos, aunque no haya cambios, el archivo queda con la hora de ahora (el núcleo lo da por viejo a los 15)", async () => {
  const nucleo = process.env.ECO_RAIZ!;
  const f = join(nucleo, "panel", "capacidades.json");
  const a = cn.armarCapacidades(inv.inventario(), { esperandoInstalar: [] });
  cn.escribirCapacidades(nucleo, a);
  const { utimesSync } = await import("node:fs");
  // Como si llevara 20 minutos sin cambiar.
  const vieja = new Date(Date.now() - 20 * 60_000);
  utimesSync(f, vieja, vieja);
  const contenido = readFileSync(f, "utf8");
  assert.equal(cn.escribirCapacidades(nucleo, a), "igual", "un evento sin cambios no lo toca");
  assert.ok(Date.now() - statSync(f).mtimeMs > 15 * 60_000);
  assert.equal(cn.escribirCapacidades(nucleo, a, true), "tocado");
  assert.ok(Date.now() - statSync(f).mtimeMs < 5_000, "la hora quedó al día");
  assert.equal(readFileSync(f, "utf8"), contenido, "el contenido es el mismo");
  assert.equal(statSync(f).mode & 0o777, 0o640);
  // El reloj del mantenedor (cada 5 minutos en el panel; acá cada 150 ms) lo toca solo.
  utimesSync(f, vieja, vieja);
  const { oir } = await import("../servidor/eventos.ts");
  const m = cn.mantenerCapacidades({ raiz: nucleo, oir, cadaMs: 150, leer: () => ({ items: inv.inventario(), esperandoInstalar: [] }) });
  try {
    const t0 = Date.now();
    while (Date.now() - t0 < 2000 && Date.now() - statSync(f).mtimeMs > 60_000) await new Promise((r) => setTimeout(r, 25));
    assert.ok(Date.now() - statSync(f).mtimeMs < 60_000, "el reloj le actualizó la hora sin que nada cambiara");
  } finally { m.parar(); }
});

test("las apps instaladas del sistema van como apps, y cada skill, conector y app de un programa dice cuál", () => {
  const apps = [
    { id: "firefox", nombre: "Firefox", nombre_es: "", generico: "Web Browser", comentario: "", exec: "firefox --name firefox %U" },
    { id: "org.xfce.mousepad", nombre: "Mousepad", nombre_es: "Mousepad", generico: "Editor de texto", comentario: "", exec: "mousepad %U" },
    { id: "org.gnome.Calculator", nombre: "Calculator", nombre_es: "Calculadora", generico: "", comentario: "Hace cuentas", exec: "gnome-calculator" },
    { id: "xfce4-file-manager", nombre: "File Manager", nombre_es: "Gestor de archivos", generico: "", comentario: "", exec: "exo-open --launch FileManager %u" },
    { id: "thunar", nombre: "Thunar File Manager", nombre_es: "Administrador de archivos Thunar", generico: "Gestor de archivos", comentario: "", exec: "env GDK_BACKEND=x11 thunar %U" },
    // Blender ya viene del catálogo (con su conector y su skill): no se repite como app del sistema.
    { id: "blender", nombre: "Blender", nombre_es: "", generico: "Modelado 3D", comentario: "", exec: "blender %f" },
    // Textos con rutas o direcciones: no van al núcleo.
    { id: "raro", nombre: "Raro (https://ejemplo.org)", nombre_es: "", generico: "Abre /srv/datos", comentario: "", exec: "/opt/raro/bin/raro" },
  ];
  // La skill "blender" de NexOS (enseña a usar Blender por su interfaz de Python), como en el equipo de prueba.
  const skillBlender = { id: "skill:blender", nombre: "Blender", tipo: "skill", que: "Crear y cambiar escenas de Blender", nivel: "nexos", origen: "de NexOS", permisos: [], version: "", estado: "prendido", instalado: true, noUsado: false, peso: "", acciones: [] } as never;
  const a = cn.armarCapacidades([skillBlender, ...inv.inventario()], { esperandoInstalar: [], apps, catalogo: cap.catalogo(), porPrograma: true });
  const de = (id: string) => a.capacidades.find((c) => c.id === id);
  // Las del sistema: tipo app, en uso, de "Sistema", con el nombre en castellano si lo tiene y el id con la forma del núcleo.
  assert.deepEqual(de("firefox"), { id: "firefox", tipo: "app", nombre: "Firefox", nivel: "sistema", puede: ["Web Browser"], estado: "prendida", fija: false, para: "todos", de: "Sistema", programa: "firefox", instalada_por: "sistema" });
  assert.equal(de("org.gnome.calculator")?.nombre, "Calculadora");
  assert.equal(de("org.xfce.mousepad")?.programa, "mousepad", "el programa es el ejecutable");
  assert.equal(de("xfce4-file-manager"), undefined, "un acceso de Xfce a la app preferida (exo-open) no va: Thunar ya está");
  assert.equal(de("thunar")?.programa, "thunar", "sin las variables de entorno de la línea Exec");
  assert.equal(de("firefox")?.programa, "firefox", "con opciones, pero el ejecutable es la app misma");
  assert.equal(de("raro")?.nombre, "Raro", "lo que va entre paréntesis con una dirección se saca");
  assert.deepEqual(de("raro")?.puede, [], "un texto con una ruta no va");
  assert.equal(a.capacidades.filter((c) => c.tipo === "app" && /blender/.test(c.id)).length, 1, "Blender una sola vez, la del catálogo");
  // Blender: la skill, la app y el conector dicen "blender" (la app Agentes los muestra en un renglón).
  assert.deepEqual(a.capacidades.filter((c) => c.programa === "blender").map((c) => [c.id, c.tipo]).sort(),
    [["blender", "skill"], ["blender-app", "app"], ["blender-mcp", "conector"]]);
  assert.equal(de("documentos")?.programa, undefined, "una skill que no es de un programa no lleva el campo");
  // Lo de la ventana va primero y las apps del sistema al final.
  const primeraDelSistema = a.capacidades.findIndex((c) => c.nivel === "sistema");
  assert.ok(a.capacidades.slice(primeraDelSistema).every((c) => c.nivel === "sistema"));
  assert.equal(cn.binarioDe("FOO=1 /run/current-system/sw/bin/Algo --x"), "algo");
});

test("con muchas apps del sistema se respetan los topes: se dejan afuera las del sistema, nunca lo de la ventana", () => {
  const ventana = cn.armarCapacidades(inv.inventario(), { esperandoInstalar: [], catalogo: cap.catalogo(), porPrograma: true }).capacidades.length;
  const muchas = Array.from({ length: 400 }, (_, i) => ({ id: `app-${i}`, nombre: `App ${i}`, generico: "x".repeat(120), comentario: "", exec: `app${i}` }));
  const a = cn.armarCapacidades(inv.inventario(), { esperandoInstalar: [], apps: muchas, catalogo: cap.catalogo(), porPrograma: true });
  assert.equal(a.capacidades.length, 400 + ventana >= 500 ? 500 : 400 + ventana);
  assert.equal(a.capacidades.filter((c) => c.nivel !== "sistema").length, ventana, "lo de la ventana entra entero");
  const largas = muchas.map((m) => ({ ...m, nombre: `${"Nombre largo ".repeat(4)}${m.id}`.slice(0, 60), generico: `${"Descripción larga ".repeat(6)}`.slice(0, 120) }));
  const b = cn.armarCapacidades(inv.inventario(), { esperandoInstalar: [], apps: largas, catalogo: cap.catalogo(), porPrograma: true });
  assert.ok(Buffer.byteLength(JSON.stringify(b, null, 1) + "\n") <= cn.MAX_BYTES_CAPACIDADES);
  assert.notEqual(cn.escribirCapacidades(join(raiz, "otro-nucleo"), b), "grande");
});

test("control de apps: solo se afirma lo verificado (lo probado por NexOS y lo que este equipo manejó con la herramienta app)", async () => {
  const cv = await import("../servidor/control-verificado.ts");
  const apps = [
    { id: "thunar-bulk-rename", nombre: "Bulk Rename", nombre_es: "Cambio de nombre en masa", generico: "", comentario: "", exec: "thunar --bulk-rename %F" },
    { id: "org.xfce.mousepad", nombre: "Mousepad", nombre_es: "Mousepad", generico: "Editor de texto", comentario: "", exec: "mousepad %U" },
    { id: "thunar", nombre: "Thunar File Manager", nombre_es: "Administrador de archivos Thunar", generico: "Gestor de archivos", comentario: "", exec: "thunar %U" },
    { id: "firefox", nombre: "Firefox", nombre_es: "", generico: "Web Browser", comentario: "", exec: "firefox --name firefox %U" },
    { id: "libreoffice-writer", nombre: "LibreOffice Writer", nombre_es: "", generico: "Procesador de textos", comentario: "", exec: "soffice --writer %U" },
  ];
  // La ventana de una app, por su clase: el id exacto, el final del id y, si no, el ejecutable sin opciones agregadas.
  assert.equal(cv.appDeClase("mousepad.Mousepad", apps)?.id, "org.xfce.mousepad");
  assert.equal(cv.appDeClase("thunar.Thunar", apps)?.id, "thunar", "no «Cambio de nombre en masa», que también es thunar");
  assert.equal(cv.appDeClase("Navigator.firefox", apps)?.id, "firefox");
  assert.equal(cv.appDeClase("algo.Desconocido", apps), undefined);
  // Lo probado por NexOS (Mousepad, 10-dic) vale siempre; lo de este equipo se anota con la fecha y en un archivo.
  assert.deepEqual(cv.verificadas()["org.xfce.mousepad"], { fecha: "2026-12-10", fuente: "nexos" });
  assert.equal(cv.anotarManejada("nexos-panel.Nexos-panel", apps), null, "la isla no cuenta");
  assert.equal(cv.anotarManejada("127.0.0.1__abrir.Chromium", apps), null, "la app Agentes tampoco");
  assert.equal(cv.anotarManejada("thunar.Thunar", apps, new Date("2026-12-11T15:00:00Z")), "thunar");
  assert.deepEqual(cv.verificadas().thunar, { fecha: "2026-12-11", fuente: "este_equipo" });
  assert.equal(cv.anotarManejada("soffice.libreoffice-writer", apps, new Date("2026-12-11T15:00:00Z")), "libreoffice-writer");
  const archivo = JSON.parse(readFileSync(join(process.env.NEXOS_ESTADO!, "control-verificado.json"), "utf8"));
  assert.deepEqual(archivo, { thunar: "2026-12-11", "libreoffice-writer": "2026-12-11" });
  // En el archivo para el núcleo: cada app instalada dice si está verificada o sin probar; lo disponible, nada.
  const a = cn.armarCapacidades(inv.inventario(), { esperandoInstalar: [], apps, catalogo: cap.catalogo(), verificadas: cv.verificadas(), porPrograma: true });
  const de = (id: string) => a.capacidades.find((c) => c.id === id);
  assert.equal(de("org.xfce.mousepad")?.control_pantalla, "comprobado");
  assert.equal(de("thunar")?.control_pantalla, "comprobado");
  assert.equal(de("firefox")?.control_pantalla, "sin_probar");
  assert.deepEqual([de("libreoffice")?.estado, de("libreoffice")?.control_pantalla], ["prendida", "comprobado"], "la app del catálogo, por cualquiera de sus .desktop");
  assert.equal(de("gimp")?.control_pantalla, undefined, "lo disponible (sin instalar) no dice nada");
  assert.equal(de("documentos")?.control_pantalla, undefined, "solo las apps");
  // El conector que maneja las apps por la pantalla (el de la PC, con abrir_app y app), uno solo.
  assert.deepEqual(a.capacidades.filter((c) => c.rol).map((c) => [c.id, c.tipo, c.rol]), [["nexos", "conector", "control_apps"]]);
  // La herramienta app anota la app después de un HECHO (comprobó que algo cambió).
  assert.match(readFileSync(new URL("../servidor/apps.ts", import.meta.url), "utf8"), /if \(r\.ok\) anotarManejada\(\(await ventanaConFoco\(\)\)\?\.clase \?\? ""\);\n\s+return \{ ok: r\.ok, texto: r\.texto \};\n\}/);
});

test("solo las apps que usa una persona: sin los paneles de ajustes, las utilidades de la sesión ni los accesos de Xfce", () => {
  // El inventario real del equipo de prueba (10-dic), con las categorías de cada .desktop.
  const inv: Array<[string, string, string, string]> = [
    ["xfce4-about", "Acerca de Xfce", "xfce4-about", "Utility;X-XFCE;X-Xfce-Toplevel;"],
    ["xfce4-accessibility-settings", "Accesibilidad", "xfce4-accessibility-settings", "XFCE;GTK;Settings;DesktopSettings;X-XFCE-SettingsDialog;"],
    ["nm-connection-editor", "Configuración de red avanzada", "nm-connection-editor", "GNOME;GTK;Settings;X-GNOME-NetworkSettings;"],
    ["nexos-agentes", "Agentes", "nexos-agentes", "System;Utility"],
    ["nexos-ajustes", "Ajustes de NexOS", "nexos-panel-toggle ajustes", "Settings;System"],
    ["xfce4-appfinder", "Buscador de aplicaciones", "xfce4-appfinder", "Utility;X-XFCE;"],
    ["thunar-bulk-rename", "Cambio de nombre en masa", "thunar --bulk-rename %F", "Utility;Core;GTK;Filesystem;"],
    ["org.gnome.Calculator", "Calculadora", "gnome-calculator", "GNOME;GTK;Utility;Calculator;"],
    ["chromium-browser", "Chromium", "chromium %U", "Network;WebBrowser;"],
    ["xfce4-file-manager", "Gestor de archivos", "exo-open --launch FileManager %u", "Utility;X-XFCE;X-Xfce-Toplevel;"],
    ["firefox", "Firefox", "firefox --name firefox %U", "Network;WebBrowser"],
    ["htop", "Htop", "htop", "System;Monitor;ConsoleOnly;"],
    ["xfce4-session-logout", "Cerrar sesión", "xfce4-session-logout", "System;X-XFCE;X-Xfce-Toplevel;"],
    ["xfce4-mail-reader", "Lector de correo", "exo-open --launch MailReader %u", "Network;X-XFCE;X-Xfce-Toplevel;"],
    ["org.xfce.mousepad", "Mousepad", "mousepad %U", "Utility;TextEditor;GTK;"],
    ["nexos-navegador", "Navegador", "nexos-navegador %U", "Network;WebBrowser"],
    ["nexos-panel", "NexOS", "nexos-panel-toggle", "System;Utility"],
    ["nixos-manual", "NixOS Manual", "nixos-help", "System"],
    ["panel-preferences", "Panel", "xfce4-panel --preferences", "XFCE;GTK;Settings;DesktopSettings;X-XFCE-SettingsDialog;"],
    ["org.xfce.Parole", "Reproductor multimedia Parole", "parole %F", "GTK;AudioVideo;Player;Video;"],
    ["picom", "picom", "picom", "Utility;"],
    ["org.xfce.ristretto", "Visor de imágenes Ristretto", "ristretto %U", "GTK;Graphics;Viewer;"],
    ["xfce4-run", "Ejecutar el programa...", "xfce4-appfinder --collapsed", "Utility;X-XFCE;X-Xfce-Toplevel;"],
    ["xfce4-screenshooter", "Captura de pantalla", "xfce4-screenshooter", "GTK;Utility;"],
    ["xfce-settings-manager", "Gestor de configuración", "xfce4-settings-manager", "X-XFCE;Settings;DesktopSettings;"],
    ["xfce4-taskmanager", "Gestor de tareas", "xfce4-taskmanager", "System;Utility;"],
    ["xfce4-terminal-emulator", "Emulador de terminal", "exo-open --launch TerminalEmulator", "Utility;X-XFCE;X-Xfce-Toplevel;"],
    ["thunar", "Administrador de archivos Thunar", "thunar %U", "System;Core;GTK;FileTools;FileManager;"],
    ["thunar-settings", "Preferencias de Thunar", "thunar-settings", "XFCE;GTK;Settings;DesktopSettings;X-XFCE-SettingsDialog;"],
    ["org.pulseaudio.pavucontrol", "Control de volumen", "pavucontrol", "AudioVideo;Audio;Mixer;GTK;Settings;X-XFCE-SettingsDialog;X-XFCE-HardwareSettings;"],
    ["xfce4-web-browser", "Navegador web", "exo-open --launch WebBrowser %u", "Network;X-XFCE;X-Xfce-Toplevel;"],
    ["xfce4-terminal", "Terminal de Xfce", "xfce4-terminal", "GTK;System;TerminalEmulator;"],
    ["xterm", "XTerm", "xterm", "System;TerminalEmulator;"],
  ];
  const apps = inv.map(([id, nombre, exec, categorias]) => ({ id, nombre, nombre_es: nombre, generico: "", comentario: "", exec, categorias }));
  const a = cn.armarCapacidades([], { esperandoInstalar: [], apps, catalogo: cap.catalogo(), porPrograma: true });
  const ids = a.capacidades.map((c) => c.id).sort();
  // Thunar y su "Cambio de nombre en masa" (thunar --bulk-rename) son dos renglones: la variante con opciones va aparte.
  const prog = (id: string) => a.capacidades.find((c) => c.id === id)?.programa;
  assert.deepEqual([prog("thunar"), prog("thunar-bulk-rename")], ["thunar", "thunar-bulk-rename"]);
  assert.deepEqual(ids, ["chromium-browser", "firefox", "htop", "nexos-agentes", "nexos-navegador", "nexos-panel", "nixos-manual", "org.gnome.calculator",
    "org.pulseaudio.pavucontrol", "org.xfce.mousepad", "org.xfce.parole", "org.xfce.ristretto", "thunar", "thunar-bulk-rename", "xfce4-screenshooter",
    "xfce4-taskmanager", "xfce4-terminal", "xterm"]);
  // Lo que hace NexOS es "nexos"; lo que viene instalado en el sistema, "sistema".
  const nivel = (id: string) => a.capacidades.find((c) => c.id === id)?.nivel;
  assert.deepEqual([nivel("nexos-navegador"), nivel("nexos-agentes"), nivel("firefox"), nivel("org.xfce.mousepad")], ["nexos", "nexos", "sistema", "sistema"]);
  assert.equal(a.capacidades.find((c) => c.id === "nexos-navegador")?.de, "NexOS");
});

test("con el formato apagado (porPrograma: false), el archivo sale como lo leía el núcleo 42fbe4f", () => {
  assert.equal(cn.PROGRAMAS_EN_EL_NUCLEO, true, "prendido con el núcleo 952eaa1");
  const apps = [{ id: "firefox", nombre: "Firefox", generico: "Web Browser", comentario: "", exec: "firefox %U", categorias: "Network;WebBrowser" }];
  const skillBlender = { id: "skill:blender", nombre: "Blender", tipo: "skill", que: "Escenas", nivel: "nexos", origen: "de NexOS", permisos: [], version: "", estado: "prendido", instalado: true, noUsado: false, peso: "", acciones: [] } as never;
  const a = cn.armarCapacidades([skillBlender, ...inv.inventario()], { esperandoInstalar: [], apps, catalogo: cap.catalogo(), verificadas: { firefox: { fecha: "2026-12-10" } }, porPrograma: false });
  // Firefox ahora también está en el catálogo (programa con su conector, 10-dic): lo que no va es la app del sistema.
  assert.equal(a.capacidades.some((c) => c.id === "firefox" && (c as { de?: string }).de === "Sistema"), false, "sin las apps del sistema");
  assert.ok(a.capacidades.every((c) => !("programa" in c) && !("control_pantalla" in c) && !("rol" in c) && c.nivel !== "sistema"));
  assert.ok(a.capacidades.every(entradaValida), "cada entrada pasa las reglas del núcleo 42fbe4f");
  // Con el formato prendido (núcleo 952eaa1): cada entrada pasa sus reglas, que suman los opcionales nuevos.
  const b = cn.armarCapacidades([skillBlender, ...inv.inventario()], { esperandoInstalar: [], apps, catalogo: cap.catalogo(), verificadas: { firefox: { fecha: "2026-12-10" } } });
  assert.ok(b.capacidades.some((c) => c.id === "firefox" && c.nivel === "sistema" && c.control_pantalla === "comprobado"));
  assert.ok(b.capacidades.every(entradaValida952), "cada entrada pasa las reglas del núcleo 952eaa1");
});

test("permiso por herramienta y lo que se quita (núcleo 5830446): las herramientas con su nivel, el paquete de skills que instaló NexOS y la skill propia; las carpetas de un paquete, no", () => {
  const instaladas = { conectores: { "blender-mcp": { aprobo: "persona" } }, apps: {}, skills: { "firefox-skills": { aprobo: "dueño (isla)", desde: "2026-12-10T21:40:00Z" } } };
  const permisos = { "blender-mcp": { get_objects_summary: "apagada", execute_blender_code: "siempre" } };
  const a = cn.armarCapacidades(inv.inventario(), { esperandoInstalar: [], catalogo: cap.catalogo(), instaladas, permisos });
  const bl = a.capacidades.find((c) => c.id === "blender-mcp")!;
  const h = Object.fromEntries((bl.herramientas ?? []).map((x) => [x.nombre, x]));
  assert.deepEqual([h.get_objects_summary?.nivel, h.execute_blender_code?.nivel, h.execute_blender_code?.importante], ["apagada", "siempre", true]);
  assert.ok((bl.herramientas ?? []).filter((x) => !(x.nombre in permisos["blender-mcp"])).every((x) => x.nivel === "importante"), "sin valor, la de fábrica");
  assert.ok(entradaValida952(bl as unknown as Record<string, unknown>), JSON.stringify(bl));
  // El paquete de skills que instaló NexOS se quita; sus carpetas se van con él; la skill propia también se quita.
  const it = (extra: Record<string, unknown>) => ({ nombre: "x", tipo: "skill", que: "x", nivel: "fabricante", origen: "del fabricante", permisos: [], version: "", estado: "prendido", instalado: true, ...extra }) as never;
  const b = cn.armarCapacidades([it({ id: "disponible:firefox-skills", estado: "instalada" }), it({ id: "skill:firefox-navigate", sistema: true }), it({ id: "skill:mia-prueba", nivel: "persona" }),
    it({ id: "skill:documentos", sistema: true, nivel: "nexos" })], { esperandoInstalar: [], catalogo: cap.catalogo(), instaladas });
  const por = Object.fromEntries(b.capacidades.map((c) => [c.id, c]));
  assert.deepEqual([por["firefox-skills"].instalada_por, por["firefox-skills"].se_quita, por["firefox-skills"].aprobo], ["nexos", true, "dueño (isla)"]);
  assert.deepEqual([por["firefox-navigate"].instalada_por, por["firefox-navigate"].se_quita], ["nexos", undefined]);
  assert.deepEqual([por["mia-prueba"].instalada_por, por["mia-prueba"].se_quita], ["por_fuera", true]);
  assert.deepEqual([por.documentos.instalada_por, por.documentos.se_quita], ["sistema", undefined]);
  // Sin el registro de NexOS, el paquete de skills viene con el sistema y no se quita.
  const c = cn.armarCapacidades([it({ id: "disponible:firefox-skills", estado: "instalada" })], { esperandoInstalar: [], catalogo: cap.catalogo(), instaladas: { conectores: {}, apps: {} } });
  assert.deepEqual([c.capacidades[0].instalada_por, c.capacidades[0].se_quita], ["sistema", undefined]);
});

test("I1: quién instaló cada cosa (con quién aprobó y desde cuándo) y la huella de cada skill", async () => {
  const asig = await import("../servidor/asignadas.ts");
  // Una skill de la persona (la de antes la borró la prueba de la baja).
  mkdirSync(join(casa, ".agents", "skills", "propia"), { recursive: true });
  writeFileSync(join(casa, ".agents", "skills", "propia", "SKILL.md"), "---\nname: propia\ndescription: Una receta propia.\n---\nTexto.\n");
  const instaladas = { conectores: { "blender-mcp": { aprobo: "persona", desde: "2026-12-01T10:00:00Z" } }, apps: { libreoffice: { aprobo: "per/sona", desde: "2026-12-02T10:00:00Z" } } };
  const a = cn.armarCapacidades(inv.inventario(), { esperandoInstalar: [], catalogo: cap.catalogo(), instaladas,
    huellaSkill: (carpeta: string) => asig.huellaDeCarpeta(join(casa, ".agents", "skills", carpeta)) });
  const por = Object.fromEntries(a.capacidades.map((c) => [c.id, c]));
  assert.deepEqual([por["blender-mcp"].instalada_por, por["blender-mcp"].aprobo, por["blender-mcp"].desde], ["nexos", "persona", "2026-12-01T10:00:00.000Z"]);
  assert.deepEqual([por.libreoffice.instalada_por, por.libreoffice.aprobo], ["nexos", undefined], "un aprobo con / no va (el núcleo descartaría la entrada)");
  assert.equal(por.blender.instalada_por, "por_fuera", "Blender está en el equipo pero no lo instaló el panel");
  assert.equal(por.gimp.instalada_por, undefined, "lo disponible no dice nada");
  assert.match(String(por.documentos.huella), /^[0-9a-f]{64}$/);
  assert.deepEqual([por.propia.instalada_por, /^[0-9a-f]{64}$/.test(String(por.propia.huella))], ["por_fuera", true]);
  assert.equal(por.nexos.huella, undefined, "solo las skills");
  for (const c of a.capacidades) assert.ok(entradaValida952(c as unknown as Record<string, unknown>), JSON.stringify(c));
  // La huella: estable, cambia con el contenido y con un archivo nuevo, y no depende del orden en que se crearon.
  const d1 = mkdtempSync(join(raiz, "h1-")), d2 = mkdtempSync(join(raiz, "h2-"));
  writeFileSync(join(d1, "SKILL.md"), "uno"); mkdirSync(join(d1, "ref")); writeFileSync(join(d1, "ref", "a.md"), "dos");
  mkdirSync(join(d2, "ref")); writeFileSync(join(d2, "ref", "a.md"), "dos"); writeFileSync(join(d2, "SKILL.md"), "uno");
  const h1 = asig.huellaDeCarpeta(d1);
  assert.equal(h1, asig.huellaDeCarpeta(d2));
  writeFileSync(join(d2, "ref", "a.md"), "tres");
  assert.notEqual(h1, asig.huellaDeCarpeta(d2));
  writeFileSync(join(d1, "otro.md"), "");
  assert.notEqual(h1, asig.huellaDeCarpeta(d1));
  assert.equal(asig.huellaDeCarpeta(d1, 3), undefined, "más grande que el tope: sin huella");
  // Una skill de un paquete del catálogo (enlazada desde el sistema, con el nivel del catálogo): la instaló NexOS.
  const skill = (extra: Record<string, unknown>) => ({ id: "skill:navigate", nombre: "navigate", tipo: "skill", que: "x", nivel: "fabricante", origen: "del fabricante", permisos: [], version: "", estado: "prendido", instalado: true, noUsado: false, peso: "", acciones: [], ...extra }) as never;
  assert.equal(cn.instaladaPor(skill({ sistema: true })), "nexos");
  assert.equal(cn.instaladaPor(skill({ sistema: true, nivel: "nexos" })), "sistema");
  assert.equal(cn.instaladaPor(skill({ nivel: "persona" })), "por_fuera");
});
