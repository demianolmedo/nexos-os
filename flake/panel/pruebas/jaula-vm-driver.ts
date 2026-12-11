// El lado del panel en la prueba de la jaula en una VM (checks.jaula-vm, jaula-vm.nix). Con los módulos de verdad
// (jaula.ts, puente-mcp.ts, acceso.ts, eco.ts) arma lo que arma el panel en un turno: las dos claves en sus archivos, el
// socket de aprobaciones, un panel de mentira en el puerto 8765 (la tarjeta de instalar: la anota y dice que no), un socket
// abstracto de afuera, el puente MCP con nexos-mcp y el eco del agente, y corre el agente de prueba afuera y adentro.
//   node jaula-vm-driver.ts <agente.py> <motor>   (en la VM, como la persona)
import { createServer } from "node:http";
import net from "node:net";
import { spawnSync, spawn } from "node:child_process";
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

const { enJaula, archivoTokenMotor, socketAdentro, mundoReal } = await import("../servidor/jaula.ts");
const { abrirPuente } = await import("../servidor/puente-mcp.ts");
const { crearAcceso, permitido } = await import("../servidor/acceso.ts");
// maquina.ts antes que eco.ts: se importan entre sí y eco.ts primero deja a maquina.ts sin RAIZ (como en el panel).
await import("../servidor/maquina.ts");
const { mcpEco } = await import("../servidor/eco.ts");
const { rutas } = await import("../servidor/config.ts");
type MotorJaula = import("../servidor/jaula.ts").MotorJaula;

const [agente, motor] = [process.argv[2], (process.argv[3] ?? "claude") as MotorJaula];
const REGISTRO = "/tmp/panel-falso.jsonl";

mkdirSync(rutas.runtime, { recursive: true, mode: 0o700 });
mkdirSync(rutas.agente, { recursive: true });
const acceso = crearAcceso();
writeFileSync(rutas.token, acceso.claves.interno + "\n", { mode: 0o600 });
writeFileSync(archivoTokenMotor(), acceso.claves.motor + "\n", { mode: 0o600 });

// El socket de aprobaciones, escuchando como el del panel.
const aprobaciones = net.createServer((c) => { c.on("error", () => {}); c.end('{"respuesta":"no_se"}\n'); });
await new Promise<void>((ok) => aprobaciones.listen(join(rutas.runtime, "aprobaciones.sock"), ok));
// Un socket abstracto de afuera (como el de X11).
const abstracto = net.createServer((c) => { c.on("error", () => {}); c.end(); });
await new Promise<void>((ok) => abstracto.listen("\0nexos-prueba-afuera", ok));

// El panel de mentira, con las reglas de verdad de las claves (acceso.ts).
const panel = createServer((req, res) => {
  let t = "";
  req.on("data", (d) => { t += d; });
  req.on("end", () => {
    const ruta = new URL(req.url ?? "/", "http://x").pathname;
    const tipo = acceso.tipo(req.headers["x-nexos-token"] as string | undefined, null);
    const p = permitido(tipo, req.method ?? "GET", ruta, null);
    appendFileSync(REGISTRO, JSON.stringify({ ruta, tipo, ok: p.ok, cuerpo: t.slice(0, 300) }) + "\n");
    if (!p.ok) { res.writeHead(p.codigo, { "Content-Type": "application/json" }); res.end(JSON.stringify({ error: p.error })); return; }
    res.writeHead(200, { "Content-Type": "application/json" });
    if (ruta === "/api/interno/herramienta") res.end(JSON.stringify({ ok: false, texto: "NO SE PUDO: TARJETA-DE-PRUEBA: la persona dijo que no." }));
    else if (ruta === "/api/interno/freno") res.end(JSON.stringify({ permitido: true, motivo: null }));
    else res.end(JSON.stringify({ ok: true }));
  });
});
await new Promise<void>((ok) => panel.listen(8765, "127.0.0.1", ok));

const eco = mcpEco("nexo");
if (!eco) throw new Error("el núcleo no está armado (falta perfiles/nexo.mcp.json)");
const puente = await abrirPuente({
  nexos: { command: "/run/current-system/sw/bin/nexos-mcp", args: [], env: { NEXOS_MCP_MOTOR: motor, NEXOS_AGENTE: "nexo" } },
  eco,
}, { base: rutas.runtime, env: { NEXOS_PEDIDO: "prueba" }, archivos: { "claude.json": "{}" } });

const DIA = new Date().toISOString().slice(0, 10);
const base = { ...process.env, DIA, PID_AFUERA: String(process.pid), USER: process.env.USER ?? "persona" };

function correr(cmd: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((ok) => {
    const h = spawn(cmd, args, { env, cwd: rutas.home, stdio: ["ignore", "pipe", "pipe"] });
    let salida = "";
    let err = "";
    h.stdout.on("data", (d) => { salida += d; });
    h.stderr.on("data", (d) => { err += d; });
    h.on("close", (c) => { if (c) process.stderr.write(`el agente terminó con ${c}: ${err.slice(-800)}\n`); ok(salida.trim().split("\n").pop() ?? "{}"); });
  });
}

const afuera = await correr("python3", [agente], { ...base, LUGAR: "afuera", PUENTE: "" });
const t0 = process.hrtime.bigint();
const j = enJaula("python3", [agente], { motor, cwd: motor === "local" ? undefined : rutas.agente, tokenMotor: archivoTokenMotor(), turno: puente.dir },
  { ...base, LUGAR: "adentro", PUENTE: socketAdentro(mundoReal()) });
if (!j) throw new Error("no hay bwrap");
const adentro = await correr(j.cmd, j.args, j.env);
const ms = Number(process.hrtime.bigint() - t0) / 1e6;
// Lo que cuesta entrar: la jaula con `true`, comparada con `true` solo.
const medir = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => { const a = process.hrtime.bigint(); spawnSync(cmd, args, { env }); return Number(process.hrtime.bigint() - a) / 1e6; };
const vacia = enJaula("true", [], { motor, cwd: motor === "local" ? undefined : rutas.agente, tokenMotor: archivoTokenMotor(), turno: puente.dir }, base)!;
const costo = [0, 1, 2, 3, 4].map(() => medir(vacia.cmd, vacia.args, vacia.env) - medir("true", [], base)).sort((a, b) => a - b)[2];
puente.cerrar();
panel.close(); aprobaciones.close(); abstracto.close();
console.log(JSON.stringify({ motor, afuera: JSON.parse(afuera), adentro: JSON.parse(adentro), ms_agente: Math.round(ms), ms_jaula: Math.round(costo) }));
process.exit(0);
