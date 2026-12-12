// El lado del panel en la prueba del aislamiento de los conectores en una VM (checks.conectores-vm, conectores-vm.nix). Con
// el módulo de verdad (capacidades.ts) arma lo que arma el puente de un conector (puente-conector.ts): la clave interna en su
// archivo, el entorno del panel, la red local y el comando aislado de dos entradas del catálogo. Afuera deja un socket
// abstracto, un "Blender" en 127.0.0.1:9876 y un servidor en la red del equipo. Corre el conector de prueba afuera y adentro, y
// el conector de Blender de verdad (initialize y tools/list) adentro.
//   node conectores-vm-driver.ts <agente.py> <ip de afuera>   (en la VM, como la persona)
// Sirve también con el código de antes (sin entornoConector ni abrirRedLocal): así se ve que la prueba falla sin el arreglo.
import net from "node:net";
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const cap = await import("../servidor/capacidades.ts") as Record<string, unknown> & typeof import("../servidor/capacidades.ts");
type Entrada = import("../servidor/capacidades.ts").Entrada;
const entorno = (cap.entornoConector as ((b: NodeJS.ProcessEnv, p: Record<string, string>) => Record<string, string>) | undefined)
  ?? ((b: NodeJS.ProcessEnv, p: Record<string, string>) => ({ ...b, ...p }) as Record<string, string>);   // el puente de antes
const abrir = (cap.abrirRedLocal as ((e: Entrada, base: string) => Promise<{ dir: string; cerrar: () => void } | null>) | undefined)
  ?? (async () => null);

const [agente, ip] = [process.argv[2], process.argv[3]];
const runtime = process.env.XDG_RUNTIME_DIR!;
mkdirSync(join(runtime, "nexos", "conectores"), { recursive: true, mode: 0o700 });
writeFileSync(join(runtime, "nexos", "token"), "CLAVE-INTERNA-DE-PRUEBA\n", { mode: 0o600 });
// Lo que el panel tiene en su entorno y un conector no tiene que ver.
process.env.DBUS_SESSION_BUS_ADDRESS = `unix:path=${runtime}/bus`;
process.env.NEXOS_TOKEN_PRUEBA = "CLAVE-INTERNA-DE-PRUEBA";

const servir = (f: (s: net.Socket) => void, ...donde: unknown[]) => new Promise<net.Server>((ok) => {
  const s = net.createServer((c) => { c.on("error", () => {}); f(c); });
  (s.listen as (...a: unknown[]) => void)(...donde, () => ok(s));
});
const abstracto = await servir((c) => c.end(), "\0nexos-prueba-afuera");
const blender = await servir((c) => c.end("BLENDER-OK"), 9876, "127.0.0.1");
const red = await servir((c) => c.end("RED-OK"), 8080, "0.0.0.0");

function correr(cmd: string, args: string[], env: NodeJS.ProcessEnv, entrada = ""): Promise<string> {
  return new Promise((ok) => {
    const h = spawn(cmd, args, { env, cwd: homedir(), stdio: ["pipe", "pipe", "pipe"] });
    let salida = "", err = "";
    h.stdout.on("data", (d) => { salida += d; });
    h.stderr.on("data", (d) => { err += d; });
    h.on("close", (c) => { if (c) process.stderr.write(`${cmd} terminó con ${c}: ${err.slice(-800)}\n`); ok(salida); });
    h.stdin.end(entrada);
  });
}
const ultimo = (t: string) => JSON.parse(t.trim().split("\n").pop() || "{}");

const resultado: Record<string, unknown> = {};
for (const id of ["blender-mcp", "firefox-mcp"]) {
  const real = cap.porId(id)!;
  const e = { ...real, mcp: { ...real.mcp!, comando: "python3", args: [agente, "adentro", String(process.pid), ip] } } as Entrada;
  const afuera = await correr("python3", [agente, "afuera", String(process.pid), ip], { ...process.env, ...real.mcp!.env });
  const rl = await abrir(e, join(runtime, "nexos", "conectores"));
  const c = cap.comandoAislado(e, homedir(), "/run/current-system/sw/bin/bwrap", { redLocal: rl?.dir } as never);
  const adentro = await correr(c.command, c.args, entorno(process.env, c.env));
  rl?.cerrar();
  resultado[id] = { afuera: ultimo(afuera), adentro: ultimo(adentro) };
}

// El conector de Blender de verdad, con su aislamiento: arranca y lista sus herramientas.
const bl = cap.porId("blender-mcp")!;
const rl = await abrir(bl, join(runtime, "nexos", "conectores"));
const c = cap.comandoAislado(bl, homedir(), "/run/current-system/sw/bin/bwrap", { redLocal: rl?.dir } as never);
const pedidos = [
  { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "prueba", version: "1" } } },
  { jsonrpc: "2.0", method: "notifications/initialized" },
  { jsonrpc: "2.0", id: 2, method: "tools/list" },
];
const h = spawn(c.command, c.args, { env: entorno(process.env, c.env), stdio: ["pipe", "pipe", "pipe"] });
let salida = "";
const herramientas = await new Promise<string[]>((ok) => {
  const reloj = setTimeout(() => { h.kill(); ok([]); }, 60_000);
  h.stdout.on("data", (d) => {
    salida += d;
    for (const l of salida.split("\n")) {
      try { const m = JSON.parse(l); if (m.id === 2) { clearTimeout(reloj); ok((m.result?.tools ?? []).map((t: { name: string }) => t.name)); } } catch { /* línea a medias */ }
    }
  });
  h.stderr.on("data", (d) => process.stderr.write(d));
  for (const p of pedidos) h.stdin.write(JSON.stringify(p) + "\n");
});
h.kill();
rl?.cerrar();
resultado["blender-mcp-real"] = { herramientas };
abstracto.close(); blender.close(); red.close();
console.log(JSON.stringify(resultado));
process.exit(0);
