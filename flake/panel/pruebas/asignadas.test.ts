// Pruebas sin pantalla de las capacidades por agente (spec del ecosistema, sección 4c, fases C2 y C4): el panel lee
// compartido/capacidades-asignadas.json en cada turno y cada motor recibe solo lo del agente (skills, conectores, apps).
// Con una casa, un catálogo y un núcleo de mentira.
//   node --test flake/panel/pruebas/asignadas.test.ts
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, chmodSync, readdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const raiz = mkdtempSync(join(tmpdir(), "nexos-asignadas-"));
const casa = join(raiz, "casa");
const bin = join(raiz, "sw", "bin");
const sistemaSkills = join(raiz, "sw", "share", "nexos", "skills");
const nucleo = join(raiz, "nucleo");
// "documentos" y "otra" son de NexOS (enlaces a la imagen); "mi-receta" la dejó la persona por fuera (I1: no la usa nadie
// mientras el núcleo no la nombre).
for (const d of [bin, join(sistemaSkills, "documentos"), join(sistemaSkills, "otra"), join(casa, ".agents", "skills", "mi-receta"), join(raiz, "rt", "nexos"), join(nucleo, "compartido")]) mkdirSync(d, { recursive: true });
process.env.HOME = casa;
process.env.NEXOS_BIN = bin;
process.env.NEXOS_ESTADO = join(raiz, "estado");
process.env.NEXOS_CATALOGO = join(raiz, "capacidades.json");
process.env.XDG_RUNTIME_DIR = join(raiz, "rt");
process.env.ECO_RAIZ = nucleo;
process.env.PATH = `${bin}:${process.env.PATH}`;
writeFileSync(join(raiz, "rt", "nexos", "token"), "clave");
writeFileSync(join(nucleo, "config.json"), "{}");
writeFileSync(join(sistemaSkills, "documentos", "SKILL.md"), "---\nname: documentos\ndescription: Crea documentos.\n---\nUsa nexos-documento.\n");
symlinkSync(join(sistemaSkills, "documentos"), join(casa, ".agents", "skills", "documentos"));
writeFileSync(join(casa, ".agents", "skills", "mi-receta", "SKILL.md"), "---\nname: mi-receta\ndescription: Una receta propia.\n---\nTexto.\n");
writeFileSync(join(sistemaSkills, "otra", "SKILL.md"), "---\nname: otra\ndescription: Otra receta.\n---\nTexto.\n");
symlinkSync(join(sistemaSkills, "otra"), join(casa, ".agents", "skills", "otra"));
const cat = JSON.parse(readFileSync(new URL("../../catalogo/capacidades.json", import.meta.url), "utf8"));
for (const e of cat.entradas) if (e.mcp) e.mcp.comando = join(bin, "blender-mcp");
writeFileSync(process.env.NEXOS_CATALOGO, JSON.stringify(cat));
// Blender (la app) y su conector, instalados.
for (const b of ["blender", "blender-mcp"]) { writeFileSync(join(bin, b), "#!/bin/sh\n"); chmodSync(join(bin, b), 0o755); }

// ---------- El Local, con un Ollama de mentira ----------
let guion: Array<Record<string, unknown>> = [];
const ollama = createServer((req, res) => {
  let t = "";
  req.on("data", (d) => { t += d; });
  req.on("end", () => {
    if (req.url === "/api/chat") {
      const m = guion.shift() ?? { role: "assistant", content: "fin" };
      res.writeHead(200, { "Content-Type": "application/x-ndjson" }).end(JSON.stringify({ message: m, done: false }) + "\n" + JSON.stringify({ done: true }) + "\n");
      return;
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ version: "0", models: [] }));
  });
});
await new Promise<void>((ok) => ollama.listen(0, "127.0.0.1", ok));
process.env.OLLAMA_URL = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`;
after(() => ollama.close());

// El inventario de .desktop: Blender (viene del catálogo) y Firefox (del sistema).
mkdirSync(join(casa, ".local", "share", "nexos"), { recursive: true });
writeFileSync(join(casa, ".local", "share", "nexos", "inventario.json"), JSON.stringify({ carpetas: {}, equipo: {}, apps: [
  { id: "blender", nombre: "Blender", nombre_es: "", generico: "Modelado 3D", comentario: "", claves: "", exec: "blender %f", categorias: "Graphics;3DGraphics;" },
  { id: "firefox", nombre: "Firefox", nombre_es: "", generico: "Web Browser", comentario: "", claves: "", exec: "firefox --name firefox %U", categorias: "Network;WebBrowser" },
] }));
const cap = await import("../servidor/capacidades.ts");
const inv = await import("../servidor/capacidades-inventario.ts");
const asig = await import("../servidor/asignadas.ts");
cap.guardarEstado({ conectores: { "blender-mcp": { estado: "prendido", version: "1.0.3", desde: "2026-12-10", aprobo: "persona", paquete: "nexos-blender-mcp-1-0-3" } }, noOfrecer: [] });

const asignadas = join(nucleo, "compartido", "capacidades-asignadas.json");
/** El archivo del núcleo, con ids del archivo del panel (la skill "blender" no está; el conector va como "blender-mcp"). */
function escribirAsignadas(programadorTieneElConector: boolean, extra: Record<string, unknown> = {}) {
  const conector = programadorTieneElConector ? ["programador"] : [];
  writeFileSync(asignadas, JSON.stringify({
    version: 1, generado: "2026-12-10T12:00:00Z", coordinador: "nexo",
    regla_por_defecto: { skill: "todos", app: "todos", conector: "coordinador", fija: "todos" },
    capacidades: { documentos: "todos", "mi-receta": ["nexo"], "blender-mcp": conector, blender: "todos", firefox: ["nexo"] },
    agentes: {
      nexo: { skills: ["documentos", "mi-receta"], conectores: [], apps: ["blender", "firefox"], herramientas: [] },
      programador: { skills: ["documentos"], conectores: conector.length ? ["blender-mcp"] : [], apps: ["blender"], herramientas: [] },
      investigador: { skills: ["documentos"], conectores: [], apps: [], herramientas: [] },
    },
    ...extra,
  }));
}
const para = (agente: string) => asig.permitidasPara(agente, inv.inventario(), nucleo);
const ordenado = (s: Set<string>) => [...s].sort();
/** Los dos conectores de NexOS (nexos y eco) son fijos: los tienen todos. */
const sinFijos = (s: Set<string>) => ordenado(s).filter((x) => x !== "nexos" && x !== "eco");

test("sin archivo (o con uno inválido): skills y apps para todos, el conector solo para el coordinador", () => {
  rmSync(asignadas, { force: true });
  for (const archivo of [null, "{roto", JSON.stringify({ version: 2, coordinador: "nexo", capacidades: {}, agentes: {} })]) {
    if (archivo) writeFileSync(asignadas, archivo);
    const inv = para("investigador");
    assert.equal(inv.fuente, "regla");
    assert.deepEqual(ordenado(inv.skills), ["documentos", "otra"], "la skill de afuera (mi-receta) no va a nadie sin archivo");
    assert.deepEqual(ordenado(inv.conectores), ["eco", "nexos"], "un conector no va para todos por defecto (solo los fijos de NexOS)");
    assert.deepEqual(ordenado(inv.apps), ["blender"]);
    assert.deepEqual(sinFijos(para("nexo").conectores), ["blender-mcp"], "el coordinador sí");
  }
  // Un enlace en lugar del archivo (no es del núcleo): tampoco se lee.
  rmSync(asignadas, { force: true });
  writeFileSync(join(raiz, "ajeno.json"), JSON.stringify({ version: 1, coordinador: "investigador", capacidades: {}, agentes: {} }));
  symlinkSync(join(raiz, "ajeno.json"), asignadas);
  assert.equal(para("investigador").fuente, "regla");
  assert.deepEqual(sinFijos(para("investigador").conectores), []);
  rmSync(asignadas, { force: true });
});

test("con el archivo: cada agente recibe solo lo suyo; lo que el núcleo no nombra sigue la regla; nunca un conector para todos", () => {
  escribirAsignadas(true, { regla_por_defecto: { skill: "todos", app: "todos", conector: "todos", fija: "todos" } });
  const prog = para("programador");
  assert.equal(prog.fuente, "archivo");
  assert.deepEqual(sinFijos(prog.conectores), ["blender-mcp"]);
  // "otra" no está en el archivo (se instaló después): una skill de NexOS, para todos.
  assert.deepEqual(ordenado(prog.skills), ["documentos", "otra"]);
  const inv = para("investigador");
  assert.deepEqual(sinFijos(inv.conectores), []);
  assert.deepEqual(ordenado(inv.skills), ["documentos", "otra"]);
  assert.deepEqual(ordenado(inv.apps), [], "la app que el núcleo no le dio");
  assert.deepEqual(ordenado(para("nexo").skills), ["documentos", "mi-receta", "otra"]);
  // Un agente que el archivo todavía no tiene en "agentes": lo que el núcleo nombra, según a quién se lo dio el dueño en
  // "capacidades"; lo demás, la regla.
  const nuevo = para("viajes");
  assert.deepEqual(sinFijos(nuevo.conectores), []);
  assert.deepEqual(ordenado(nuevo.skills), ["documentos", "otra"], "mi-receta es solo de nexo");
  assert.deepEqual(ordenado(nuevo.apps), ["blender"], "la app es para todos");
  // tiene(): lo desconocido (una skill de NexOS que todavía no se enlazó) sigue la regla.
  assert.equal(asig.tiene(inv, "skill", "control-total"), true);
  assert.equal(asig.tiene(inv, "conector", "otro-conector"), false);
  assert.equal(asig.tiene(para("nexo"), "conector", "otro-conector"), true);
  assert.equal(asig.tiene(inv, "skill", "mi-receta"), false);
});

test("I1: una skill de afuera solo con una lista no vacía o «todos»; vacía, sin nombrar o esperando el OK, nadie", () => {
  const con = (quien: unknown, extra: Record<string, unknown> = {}) => {
    escribirAsignadas(true, { capacidades: { documentos: "todos", "mi-receta": quien, "blender-mcp": ["programador"], blender: "todos" }, ...extra });
    return ["nexo", "programador", "investigador"].filter((a) => para(a).skills.has("mi-receta"));
  };
  assert.deepEqual(con(["nexo"]), ["nexo"]);
  assert.deepEqual(con("todos"), ["nexo"], "con «todos», según la lista de cada agente (solo nexo la tiene en la suya)");
  assert.deepEqual(con([]), [], "lista vacía: nadie");
  assert.deepEqual(con(["nexo"], { pide_ok: ["mi-receta"] }), [], "esperando el OK del dueño: nadie");
  escribirAsignadas(true, { capacidades: { documentos: "todos", "blender-mcp": ["programador"], blender: "todos" } });
  assert.equal(para("nexo").skills.has("mi-receta"), false, "sin nombrar: nadie");
});

test("Claude: el turno recibe solo su MCP y sus skills (sin ~/.claude/skills); quitar vale desde el próximo turno", async () => {
  const { argsDelAgente, entornoDelAgente, servidoresDelTurno } = await import("../servidor/motores/claude.ts");
  const { rutas } = await import("../servidor/config.ts");
  escribirAsignadas(true);
  const SOCKET = "/run/user/1000/nexos/jaula/mcp.sock";
  const turno = (agente: string) => {
    const args = argsDelAgente(agente, asig.permitidasDelTurno(agente), SOCKET);
    // El archivo que lee Claude en la jaula: cada servidor por el puente, con su nombre; los de verdad corren afuera.
    const archivo = JSON.parse(readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8")).mcpServers as Record<string, { command: string; args: string[] }>;
    const mcp = servidoresDelTurno(agente, asig.permitidasDelTurno(agente)) as Record<string, { env?: Record<string, string> }>;
    assert.deepEqual(Object.keys(archivo).sort(), Object.keys(mcp).sort());
    for (const [n, s] of Object.entries(archivo)) assert.ok(s.command.endsWith("/nexos-mcp-puente") && s.args[0] === SOCKET && s.args[1] === n, n);
    return { args, mcp, claude: readdirSync(join(rutas.agente, ".claude", "skills")).sort(), agentes: readdirSync(join(rutas.agente, ".agents", "skills")).sort() };
  };
  let t = turno("programador");
  assert.deepEqual(t.args.slice(t.args.indexOf("--setting-sources"), t.args.indexOf("--setting-sources") + 2), ["--setting-sources", "project,local"]);
  assert.ok("blender-mcp" in t.mcp, "el programador tiene el conector");
  assert.equal(t.mcp.nexos.env?.NEXOS_AGENTE, "programador", "el servidor de NexOS sabe de quién es el turno");
  assert.deepEqual(t.claude, ["documentos", "otra"]);
  assert.deepEqual(t.agentes, ["documentos", "otra"]);
  t = turno("investigador");
  assert.equal("blender-mcp" in t.mcp, false, "el investigador no");
  assert.deepEqual(t.claude, ["documentos", "otra"]);
  // Los conectores de la cuenta de claude.ai (los trae Claude solo): como todo conector sin asignar, solo el coordinador.
  assert.deepEqual(entornoDelAgente(asig.permitidasDelTurno("investigador")), { ENABLE_CLAUDEAI_MCP_SERVERS: "false" });
  assert.deepEqual(entornoDelAgente(asig.permitidasDelTurno("nexo")), {});
  t = turno("nexo");
  assert.deepEqual(t.claude, ["documentos", "mi-receta", "otra"]);
  assert.equal("blender-mcp" in t.mcp, false, "el núcleo no se lo dio a nexo");
  // El dueño se lo quita al programador: el turno siguiente ya no lo tiene.
  escribirAsignadas(false);
  t = turno("programador");
  assert.equal("blender-mcp" in t.mcp, false);
  // Sin archivo: el conector, solo para el coordinador.
  rmSync(asignadas);
  assert.equal("blender-mcp" in turno("programador").mcp, false);
  assert.ok("blender-mcp" in turno("nexo").mcp);
  // La carpeta de skills de antes (un enlace a la común, con todas) pasa a ser la del turno; una carpeta de verdad no se borra.
  mkdirSync(join(rutas.agente, ".claude", "skills", "hecha-por-un-motor"), { recursive: true });
  turno("investigador");
  assert.ok(existsSync(join(rutas.agente, ".claude", "skills", "hecha-por-un-motor")));
  rmSync(join(rutas.agente, ".claude", "skills", "hecha-por-un-motor"), { recursive: true });
});

test("Codex: sus conectores, y las skills que no son del agente apagadas para el turno", async () => {
  const { skillsCodex } = await import("../servidor/motores/codex.ts");
  escribirAsignadas(true);
  const inv = asig.permitidasDelTurno("investigador");
  const a = skillsCodex(inv);
  assert.deepEqual(a, ["-c", 'skills.config=[{ name = "mi-receta", enabled = false }]']);
  const { servidoresCodex } = await import("../servidor/motores/codex.ts");
  assert.equal("blender-mcp" in servidoresCodex("investigador", inv), false);
  assert.ok(cap.argsMcpCodex(servidoresCodex("programador", asig.permitidasDelTurno("programador"))).join(" ").includes("mcp_servers.blender-mcp.command"));
  assert.equal(servidoresCodex("programador", asig.permitidasDelTurno("programador")).nexos.env.NEXOS_AGENTE, "programador");
});

test("las herramientas de NexOS: un conector o una app que no le dieron al agente no se usa", async () => {
  escribirAsignadas(true);
  const { herramientas } = await import("../servidor/herramientas.ts");
  const conector = herramientas.find((h) => h.nombre === "conector")!;
  const ctx = (agente: string) => ({ agente, confirmar: async () => false, imagenAlModelo: false });
  const r = await conector.ejecutar({ accion: "herramientas", nombre: "blender-mcp" }, ctx("investigador"));
  assert.deepEqual([r.ok, r.texto], [false, 'NO SE PUDO: investigador no tiene el conector «blender-mcp». Se lo da la persona en Agentes > Capacidades ("Dar a…").']);
  const r2 = await conector.ejecutar({ accion: "herramientas", nombre: "blender-mcp" }, ctx("programador"));
  assert.doesNotMatch(r2.texto, /no tiene el conector/, "al programador no lo frena la asignación");
  // El conector de mentira termina enseguida: el panel sigue en pie y lo dice (antes, EPIPE lo tiraba abajo).
  for (let i = 0; i < 5; i++) assert.equal((await conector.ejecutar({ accion: "herramientas", nombre: "blender-mcp" }, ctx("programador"))).ok, false);
  // abrir_app: la app del catálogo se compara por su id del catálogo; la del sistema, por su id del inventario. Lo que no
  // le dieron al agente no se abre (y no llega a lanzarse nada).
  const abrir = herramientas.find((h) => h.nombre === "abrir_app")!;
  const rb = await abrir.ejecutar({ nombre: "blender" }, ctx("investigador"));
  assert.deepEqual([rb.ok, rb.texto], [false, 'NO SE PUDO: investigador no tiene la app Blender. Se lo da la persona en Agentes > Capacidades ("Dar a…").']);
  const rf = await abrir.ejecutar({ nombre: "firefox" }, ctx("investigador"));
  assert.deepEqual([rf.ok, rf.texto], [false, 'NO SE PUDO: investigador no tiene la app Firefox. Se lo da la persona en Agentes > Capacidades ("Dar a…").']);
  assert.equal(asig.tiene(asig.permitidasDelTurno("investigador"), "app", "blender"), false);
  assert.equal(asig.tiene(asig.permitidasDelTurno("programador"), "app", "blender"), true);
  // El agente llega a las herramientas por el turno: el Local y las órdenes directas lo ponen en el contexto; el servidor
  // MCP lo toma del entorno (Claude) o del pedido en curso (Codex).
  assert.match(readFileSync(new URL("../servidor/motores/local.ts", import.meta.url), "utf8"), /agente: agente \?\? AGENTE,\n\s+imagenAlModelo: false,/);
  assert.match(readFileSync(new URL("../servidor/pedidos.ts", import.meta.url), "utf8"), /antesDePantalla: achicar, agente: p\.agente \?\? AGENTE,/);
  assert.match(readFileSync(new URL("../servidor/mcp.ts", import.meta.url), "utf8"), /if \(process\.env\.NEXOS_AGENTE\) return process\.env\.NEXOS_AGENTE;[\s\S]{0,300}\/api\/interno\/agente/);
});

test("el Local: una skill que no le dieron al agente no se lee, y el índice muestra solo las suyas", async () => {
  escribirAsignadas(true);
  const { local } = await import("../servidor/motores/local.ts");
  const correr = async (agente: string, nombre: string) => {
    const eventos: Array<Record<string, unknown>> = [];
    guion = [{ role: "assistant", content: "", tool_calls: [{ function: { name: "leer_skill", arguments: { nombre } } }] }, { role: "assistant", content: "listo" }];
    await local.ejecutar({ texto: `usa la skill ${nombre}`, pedido: `usa la skill ${nombre}`, agente, emitir: (e: unknown) => eventos.push(e as Record<string, unknown>), señal: new AbortController().signal, confirmar: async () => false } as never);
    return String(eventos.find((e) => e.tipo === "paso_fin")?.salida ?? "");
  };
  const negada = await correr("investigador", "mi-receta");
  assert.match(negada, /^NO SE PUDO: investigador no tiene la skill «mi-receta»/);
  assert.match(negada, /Las tuyas:\n- documentos: Crea documentos\.\n- otra: Otra receta\./);
  assert.doesNotMatch(negada, /Una receta propia/);
  assert.match(await correr("nexo", "mi-receta"), /^---\nname: mi-receta/, "nexo sí la tiene");
});

test("I1: una skill puesta a mano, o cambiada, avisa enseguida", async () => {
  const carpeta = join(raiz, "vigilada", "skills");
  mkdirSync(carpeta, { recursive: true });
  let avisos = 0;
  const esperar = async (n: number) => { for (let i = 0; i < 60 && avisos < n; i++) await new Promise((r) => setTimeout(r, 100)); return avisos >= n; };
  const v = asig.vigilarSkillsDeLaPersona(() => { avisos++; }, carpeta, 100);
  try {
    await new Promise((r) => setTimeout(r, 200));
    mkdirSync(join(carpeta, "a-mano"));
    writeFileSync(join(carpeta, "a-mano", "SKILL.md"), "---\nname: a-mano\ndescription: x\n---\n");
    assert.ok(await esperar(1), "la skill nueva avisa");
    const antes = avisos;
    await new Promise((r) => setTimeout(r, 300));
    writeFileSync(join(carpeta, "a-mano", "SKILL.md"), "---\nname: a-mano\ndescription: cambiada\n---\n");
    assert.ok(await esperar(antes + 1), "el cambio de una skill que ya estaba también avisa");
  } finally { v.parar(); }
});
