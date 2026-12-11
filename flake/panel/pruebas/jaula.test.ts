// Pruebas de la jaula de los motores (servidor/jaula.ts, auditoría final A3): cómo se arma para Claude, Codex y la
// terminal del Local, qué ve cada uno (con un intérprete de los montajes de bubblewrap), la clave de los motores y el
// puente MCP del turno (un servidor de verdad, afuera, por el socket).
//   node --test flake/panel/pruebas/jaula.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";

const { argsJaula, entornoJaula, socketAdentro } = await import("../servidor/jaula.ts");
const { abrirPuente, porElPuente } = await import("../servidor/puente-mcp.ts");
const { permitido, claveValida, crearAcceso } = await import("../servidor/acceso.ts");
type Mundo = import("../servidor/jaula.ts").Mundo;

const CASA = "/home/usuario";
const RAIZ = "/var/lib/nexos/eco/usuario";
const RUN = "/run/user/1000";
const AGENTE = `${CASA}/.local/share/nexos/agente`;
const TURNO = `${RUN}/nexos/jaulas/abc`;
const TOKEN_MOTOR = `${RUN}/nexos/token-motor`;

/** Un disco de mentira: la casa, la raíz del núcleo y $XDG_RUNTIME_DIR como los deja NexOS. */
function mundo(extra: Record<string, "dir" | "archivo" | "enlace"> = {}): Mundo {
  const t: Record<string, "dir" | "archivo" | "enlace"> = {
    [CASA]: "dir", [`${CASA}/Documents`]: "dir", [`${CASA}/Desktop`]: "dir", [`${CASA}/Proyectos`]: "dir", [`${CASA}/notas.txt`]: "archivo",
    [`${CASA}/Cerebro`]: "enlace", [`${CASA}/.nix-profile`]: "enlace", [`${CASA}/.ssh`]: "dir", [`${CASA}/.bashrc`]: "archivo", [`${CASA}/.config`]: "dir",
    [`${CASA}/.config/user-dirs.dirs`]: "archivo", [`${CASA}/.config/autostart`]: "dir", [`${CASA}/.config/nexos`]: "dir", [`${CASA}/.agents`]: "dir",
    [`${CASA}/.local/share/nexos/inventario.md`]: "archivo", [AGENTE]: "dir", [`${CASA}/.Xauthority`]: "archivo",
    [`${CASA}/.claude`]: "dir", [`${CASA}/.claude/plugins`]: "dir", [`${CASA}/.claude/settings.json`]: "archivo", [`${CASA}/.claude.json`]: "archivo",
    [`${CASA}/.codex`]: "dir", [`${CASA}/.codex/config.toml`]: "archivo",
    [RAIZ]: "dir", [`${RAIZ}/cerebro`]: "dir", [`${RAIZ}/cerebro/sistema/maquina`]: "dir", [`${RAIZ}/agentes`]: "dir", [`${RAIZ}/claude`]: "dir",
    [`${RAIZ}/compartido`]: "dir", [`${RAIZ}/panel`]: "dir", [`${RAIZ}/panel/maquina`]: "dir", [`${RAIZ}/credenciales`]: "dir", [`${RAIZ}/registro`]: "dir",
    [`${RAIZ}/conversaciones`]: "dir", [`${RAIZ}/claude-cuentas`]: "dir", [`${RAIZ}/respaldo-git`]: "dir", [`${RAIZ}/config.json`]: "archivo",
    ["/run/dbus"]: "dir", [`${TURNO}/claude.json`]: "archivo",
    ...extra,
  };
  return {
    casa: CASA, raiz: RAIZ, runtime: RUN,
    tipo: (p) => t[p] ?? null,
    enlace: (p) => (p.endsWith("Cerebro") ? `${RAIZ}/cerebro` : "/home/usuario/.local/state/nix/profiles/profile"),
    listar: (d) => (d === CASA ? Object.keys(t).filter((p) => p.startsWith(CASA + "/") && !p.slice(CASA.length + 1).includes("/")).map((p) => p.slice(CASA.length + 1)) : []),
  };
}

type Vista = "escritura" | "lectura" | "oculto" | "efimero" | "enlace";
/** Lo que ve adentro cada ruta, siguiendo los montajes de bwrap en orden (un montaje tapa lo montado antes debajo suyo). */
function vista(args: string[]): (p: string) => Vista {
  type M = { dest: string; tipo: "rw" | "ro" | "tmpfs" | "enlace" };
  let ms: M[] = [];
  const poner = (dest: string, tipo: M["tipo"]) => { ms = ms.filter((m) => m.dest !== dest && !m.dest.startsWith(dest + "/")); ms.push({ dest, tipo }); };
  for (let i = 0; i < args.length && args[i] !== "--"; i++) {
    const a = args[i];
    if (a === "--ro-bind") { poner(args[i + 2], "ro"); i += 2; }
    else if (a === "--bind") { poner(args[i + 2], "rw"); i += 2; }
    else if (a === "--tmpfs") { poner(args[i + 1], "tmpfs"); i += 1; }
    else if (a === "--symlink") { poner(args[i + 2], "enlace"); i += 2; }
    else if (a === "--remount-ro") { const m = ms.find((x) => x.dest === args[i + 1]); if (m && m.tipo === "rw") m.tipo = "ro"; i += 1; }
    else if (["--dev", "--proc", "--dir", "--perms", "--chdir"].includes(a)) i += 1;
  }
  return (p) => {
    const m = ms.filter((x) => p === x.dest || p.startsWith(x.dest === "/" ? "/" : x.dest + "/")).sort((a, b) => b.dest.length - a.dest.length)[0];
    if (!m) return "oculto";
    if (m.tipo === "tmpfs") return p === m.dest ? "efimero" : "oculto";
    return m.tipo === "rw" ? "escritura" : m.tipo === "ro" ? "lectura" : "enlace";
  };
}

const claude = () => argsJaula({ motor: "claude", cwd: AGENTE, tokenMotor: TOKEN_MOTOR, turno: TURNO, candado: "/sw/bin/nexos-candado" }, mundo());
const codex = (m = mundo()) => argsJaula({ motor: "codex", cwd: AGENTE, tokenMotor: TOKEN_MOTOR, turno: TURNO }, m);
const local = () => argsJaula({ motor: "local", tokenMotor: TOKEN_MOTOR }, mundo());

test("lo que no se ve adentro: la llave, la bitácora, el registro del núcleo, el socket y la clave del panel", () => {
  for (const [nombre, args] of [["claude", claude()], ["codex", codex()], ["local", local()]] as const) {
    const v = vista(args);
    for (const p of [`${RAIZ}/credenciales/llave-dueno`, `${RAIZ}/panel/maquina/2026-12-10.jsonl`, `${RAIZ}/registro/solicitudes.json`,
      `${RAIZ}/conversaciones/nexo/1.jsonl`, `${RAIZ}/claude-cuentas/principal/.credentials.json`, `${RAIZ}/respaldo-git/HEAD`, `${RAIZ}/config.json`,
      `${RAIZ}/cerebro/sistema/maquina/2026-12-09.md`, `${RUN}/nexos/aprobaciones.sock`, `${RUN}/nexos/navegador.sock`, `${RUN}/bus`,
      `${RUN}/systemd/private`, `${RUN}/pipewire-0`, "/run/dbus/system_bus_socket", "/tmp/.X11-unix/X0"]) {
      assert.equal(v(p), "oculto", `${nombre}: ${p}`);
    }
    // La única clave del panel adentro es la de los motores, donde los programas buscan la interna.
    assert.ok(args.join(" ").includes(`--ro-bind ${TOKEN_MOTOR} ${RUN}/nexos/token`), nombre);
    assert.ok(!args.some((a) => a.endsWith("/nexos/token") && a.startsWith(RUN + "/nexos/token") && args[args.indexOf(a) - 1] === "--bind"), nombre);
  }
});

test("compartido/ y panel/ de solo lectura; el cerebro para escribir; el resto de la raíz no existe", () => {
  for (const args of [claude(), codex(), local()]) {
    const v = vista(args);
    assert.equal(v(`${RAIZ}/compartido/solicitudes.json`), "lectura");
    assert.equal(v(`${RAIZ}/compartido/capacidades-ordenes.json`), "lectura");
    assert.equal(v(`${RAIZ}/panel/capacidades.json`), "lectura");
    assert.equal(v(`${RAIZ}/agentes/nexo/AGENTS.md`), "lectura");
    assert.equal(v(`${RAIZ}/claude/projects/x/memory/MEMORY.md`), "lectura", "las memorias de los agentes se leen");
    assert.equal(v(`${RAIZ}/cerebro/0-entrada/nota.md`), "escritura");
    assert.equal(v(`${RAIZ}/perfiles/nexo.mcp.json`), "oculto", "el comando del MCP del agente no se toca ni se ve");
    assert.equal(v(`${RAIZ}/algo-nuevo-del-nucleo`), "oculto", "lo que el núcleo agregue mañana no aparece solo");
    assert.equal(v("/etc/nexos/flake/flake.nix"), "lectura");
    assert.equal(v("/nix/store/x/bin/claude"), "lectura");
  }
});

test("la casa adentro: las carpetas de la persona sí; lo que se ejecuta solo afuera, no", () => {
  for (const args of [claude(), codex(), local()]) {
    const v = vista(args);
    for (const p of [`${CASA}/Documents/informe.docx`, `${CASA}/Desktop/x`, `${CASA}/Proyectos/web/index.html`, `${CASA}/notas.txt`]) assert.equal(v(p), "escritura", p);
    assert.equal(v(`${CASA}/Cerebro`), "enlace", "~/Cerebro se rehace como enlace (no se sigue)");
    for (const p of [`${CASA}/.bashrc`, `${CASA}/.profile`, `${CASA}/.config/autostart/x.desktop`, `${CASA}/.config/systemd/user/x.service`,
      `${CASA}/.local/share/applications/firefox.desktop`, `${CASA}/.ssh/id_ed25519`, `${CASA}/.Xauthority`, `${CASA}/.config/nexos/secrets.env`,
      `${CASA}/.local/state/nexos/historial.jsonl`, `${CASA}/.local/share/nexos/navegador/Default/Cookies`, `${CASA}/.mozilla/firefox/x/key4.db`]) {
      assert.equal(v(p), "oculto", p);
    }
    for (const p of [`${CASA}/.agents/skills/documentos/SKILL.md`, `${CASA}/.config/user-dirs.dirs`, `${CASA}/.local/share/nexos/inventario.md`]) assert.equal(v(p), "lectura", p);
  }
});

test("Claude: su sesión se escribe; sus ganchos y complementos no; ~/.claude.json es una copia del turno", () => {
  const args = claude();
  const v = vista(args);
  assert.equal(v(`${CASA}/.claude/.credentials.json`), "escritura", "la sesión se monta, no se copia");
  assert.equal(v(`${CASA}/.claude/projects/x/1.jsonl`), "escritura", "el historial (--resume)");
  assert.equal(v(`${CASA}/.claude/settings.json`), "lectura", "los ganchos de la persona");
  assert.equal(v(`${CASA}/.claude/plugins/x/hooks.json`), "lectura");
  assert.ok(args.join(" ").includes(`--bind ${TURNO}/claude.json ${CASA}/.claude.json`), "los MCP de la persona no se tocan desde adentro");
  assert.equal(v(`${CASA}/.codex/auth.json`), "oculto", "la sesión del otro motor no");
  assert.equal(v(AGENTE + "/CLAUDE.md"), "lectura", "la carpeta de trabajo: la escribe el panel");
  assert.deepEqual(args.slice(args.indexOf("--chdir"), args.indexOf("--chdir") + 2), ["--chdir", AGENTE]);
  assert.deepEqual(args.slice(args.indexOf("--") + 1), ["/sw/bin/nexos-candado"], "Landlock antes del motor");
});

test("Codex: su sesión se escribe; config.toml no (si no existe, el panel deja uno vacío y escribible afuera)", async () => {
  const v = vista(codex());
  assert.equal(v(`${CASA}/.codex/auth.json`), "escritura");
  assert.equal(v(`${CASA}/.codex/sessions/2026/12/10/x.jsonl`), "escritura");
  assert.equal(v(`${CASA}/.codex/config.toml`), "lectura");
  assert.equal(v(`${CASA}/.claude/.credentials.json`), "oculto");
  const { asegurarConfigCodex } = await import("../servidor/jaula.ts");
  const casa = mkdtempSync(join(tmpdir(), "nexos-casa-codex-"));
  mkdirSync(join(casa, ".codex"));
  asegurarConfigCodex(casa);
  const { statSync } = await import("node:fs");
  assert.equal(readFileSync(join(casa, ".codex", "config.toml"), "utf8"), "");
  assert.equal(statSync(join(casa, ".codex", "config.toml")).mode & 0o777, 0o644);
  writeFileSync(join(casa, ".codex", "config.toml"), 'model = "x"\n');
  asegurarConfigCodex(casa);
  assert.equal(readFileSync(join(casa, ".codex", "config.toml"), "utf8"), 'model = "x"\n');
});

test("el Local: la casa de la persona como carpeta de trabajo, sin sesiones de motores", () => {
  const args = local();
  const v = vista(args);
  assert.deepEqual(args.slice(args.indexOf("--chdir"), args.indexOf("--chdir") + 2), ["--chdir", CASA]);
  assert.equal(v(`${CASA}/.claude/.credentials.json`), "oculto");
  assert.equal(v(`${CASA}/.codex/auth.json`), "oculto");
  // Nunca la casa entera, aunque se pida como carpeta de trabajo.
  const mal = argsJaula({ motor: "local", cwd: CASA, tokenMotor: TOKEN_MOTOR }, mundo());
  assert.equal(vista(mal)(`${CASA}/.ssh/id_ed25519`), "oculto");
});

test("sin sudo ni ayudantes, sin ver otros procesos, sin otra jaula adentro", () => {
  for (const args of [claude(), codex(), local()]) {
    for (const f of ["--unshare-user", "--disable-userns", "--unshare-pid", "--unshare-ipc", "--die-with-parent"]) assert.ok(args.includes(f), f);
    // La red se comparte (los motores de la nube); el cgroup también (el gancho reconoce lo que corre dentro del panel).
    assert.ok(!args.includes("--unshare-net") && !args.includes("--unshare-cgroup") && !args.includes("--unshare-all"));
    assert.ok(!args.includes("--cap-add"));
    assert.ok(args.indexOf("--proc") > 0 && args.includes("--dev"));
  }
});

test("el entorno adentro: sin buses, pantalla ni agentes de llaves", () => {
  const e = entornoJaula({ PATH: "/bin", HOME: CASA, DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus", DISPLAY: ":0", XAUTHORITY: `${CASA}/.Xauthority`,
    SSH_AUTH_SOCK: "/run/user/1000/ssh", NEXOS_PEDIDO: "p1" }, { runtime: RUN });
  assert.deepEqual(Object.keys(e).sort(), ["HOME", "NEXOS_JAULA", "NEXOS_PEDIDO", "PATH", "XDG_RUNTIME_DIR"]);
  assert.equal(socketAdentro({ runtime: RUN }), `${RUN}/nexos/jaula/mcp.sock`);
});

test("la clave de los motores: el gancho de frenos y los conectores del Local, nada más", () => {
  const a = crearAcceso();
  assert.equal(a.tipo(a.claves.motor, null), "motor");
  assert.ok(permitido("motor", "POST", "/api/interno/freno", {}).ok);
  assert.ok(permitido("motor", "POST", "/api/interno/conector", {}).ok);
  for (const ruta of ["/api/interno/decir", "/api/interno/aviso", "/api/interno/oido", "/api/interno/herramienta", "/api/interno/confirmar",
    "/api/interno/encender", "/api/ventana", "/api/escucha", "/api/interno/prueba/clave", "/api/hablar"]) {
    assert.equal(permitido("motor", "POST", ruta, {}).codigo, 403, ruta);
  }
  assert.equal(claveValida("motor", "GET", "/api/estado").codigo, 403, "ni leer el estado");
  assert.equal(claveValida("motor", "GET", "/api/eventos").codigo, 403);
  // La interna sigue igual para los programas de afuera.
  assert.ok(permitido("interno", "POST", "/api/interno/herramienta", {}).ok);
});

test("el puente MCP: solo los servidores del turno, afuera, con el entorno del panel; al cerrar no queda nada", async () => {
  const base = mkdtempSync(join(tmpdir(), "nexos-puente-"));
  const eco = join(base, "eco.mjs");
  // Un "servidor MCP" de mentira: contesta cada línea con quién es (su entorno) y lo que recibió.
  writeFileSync(eco, "import { createInterface } from 'node:readline'; createInterface({ input: process.stdin }).on('line', (l) => process.stdout.write(JSON.stringify({ yo: process.env.ECO_AGENTE, pedido: process.env.NEXOS_PEDIDO, l }) + '\\n'));");
  const puente = await abrirPuente({ eco: { command: process.execPath, args: [eco], env: { ECO_AGENTE: "investigador" } } }, { base, env: { NEXOS_PEDIDO: "p7" }, archivos: { vacio: "" }, registro: () => {} });
  assert.ok(existsSync(join(puente.dir, "vacio")) && existsSync(puente.socket));
  const cliente = new URL("../scripts/nexos-mcp-puente.py", import.meta.url).pathname;
  const hablar = (servidor: string, linea: string) => new Promise<{ codigo: number; salida: string }>((ok) => {
    const h = spawn("python3", [cliente, puente.socket, servidor], { stdio: ["pipe", "pipe", "pipe"] });
    let salida = "";
    h.stdout.on("data", (d) => { salida += d; if (salida.includes("\n")) h.stdin.end(); });
    h.on("close", (c) => ok({ codigo: c ?? 1, salida }));
    h.stdin.write(linea + "\n");
    setTimeout(() => h.stdin.end(), 3000).unref();
  });
  const r = await hablar("eco", '{"jsonrpc":"2.0","id":1,"method":"ping"}');
  const d = JSON.parse(r.salida.trim().split("\n")[0]);
  assert.deepEqual(d, { yo: "investigador", pedido: "p7", l: '{"jsonrpc":"2.0","id":1,"method":"ping"}' });
  // Un servidor que no es del turno (o un comando inventado): el panel corta, el cliente termina sin salida.
  const otro = await hablar("/bin/sh", "{}");
  assert.equal(otro.salida, "");
  // El archivo MCP del motor: cada servidor por el puente, con el socket como se ve adentro.
  assert.deepEqual(porElPuente({ eco: { command: "x", args: [], env: { A: "1" } } }, "/run/user/1000/nexos/jaula/mcp.sock", "/sw/bin/nexos-mcp-puente"),
    { eco: { command: "/sw/bin/nexos-mcp-puente", args: ["/run/user/1000/nexos/jaula/mcp.sock", "eco"], env: {} } });
  puente.cerrar();
  assert.equal(existsSync(puente.dir), false);
  assert.match(readFileSync(cliente, "utf8"), /SHUT_WR/);
});

test("el motor no se lanza sin bubblewrap (la jaula no se apaga)", async () => {
  const bin = mkdtempSync(join(tmpdir(), "nexos-sin-bwrap-"));
  mkdirSync(join(bin, "sw"), { recursive: true });
  const antes = process.env.NEXOS_BIN;
  process.env.NEXOS_BIN = join(bin, "sw");
  try {
    const { enJaula, SIN_BWRAP } = await import("../servidor/jaula.ts");
    assert.equal(enJaula("claude", ["-p", "hola"], { motor: "claude", cwd: AGENTE, tokenMotor: TOKEN_MOTOR }, {}, mundo()), null);
    assert.match(SIN_BWRAP, /NO SE PUDO/);
    writeFileSync(join(bin, "sw", "bwrap"), "");
    const j = enJaula("claude", ["-p", "hola"], { motor: "claude", cwd: AGENTE, tokenMotor: TOKEN_MOTOR }, { DISPLAY: ":0" }, mundo())!;
    assert.equal(j.cmd, join(bin, "sw", "bwrap"));
    assert.deepEqual(j.args.slice(-3), ["claude", "-p", "hola"]);
    assert.equal(j.env.DISPLAY, undefined);
  } finally {
    if (antes === undefined) delete process.env.NEXOS_BIN; else process.env.NEXOS_BIN = antes;
  }
});

test("sin ~/.claude/settings.json, el panel deja uno vacío (así va de solo lectura); uno que existe no se toca", async () => {
  const { asegurarAjustesClaude } = await import("../servidor/jaula.ts");
  const casa = mkdtempSync(join(tmpdir(), "nexos-casa-"));
  asegurarAjustesClaude(casa);
  assert.equal(existsSync(join(casa, ".claude", "settings.json")), false, "sin ~/.claude no se crea nada");
  mkdirSync(join(casa, ".claude"));
  asegurarAjustesClaude(casa);
  assert.equal(readFileSync(join(casa, ".claude", "settings.json"), "utf8"), "{}\n");
  writeFileSync(join(casa, ".claude", "settings.json"), '{"model":"opus"}');
  asegurarAjustesClaude(casa);
  assert.equal(readFileSync(join(casa, ".claude", "settings.json"), "utf8"), '{"model":"opus"}');
});
