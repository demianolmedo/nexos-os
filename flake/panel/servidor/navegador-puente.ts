// nexos-navegador: el navegador de NexOS (Chromium con su propio perfil), manejable por CDP sin ningún puerto abierto
// (docs/control-total-spec.md, sección 3).
//
//   nexos-navegador [dirección...]   abre el navegador (o una pestaña nueva en el que ya está abierto) y lo trae al frente
//   nexos-navegador --puente [...]   (interno) lanza Chromium y queda como su puente hasta que se cierra
//
// Por qué un puente y no el panel: con --remote-debugging-pipe, Chromium se cierra cuando se cierra la tubería (probado en
// la laptop, 9-dic). Si la tubería la tuviera el panel, cada reinicio del panel (una actualización, una falla) cerraría el
// navegador de la persona con todas sus pestañas. El puente vive en su propio scope de systemd, junto a Chromium, y
// muere con él. Los clientes (el panel, el MCP de los motores) le hablan por un socket de Unix 0600 dentro de
// $XDG_RUNTIME_DIR/nexos (0700): ningún otro usuario del equipo lo alcanza y no hay puerto TCP (criterio 12).
// El protocolo con los clientes es el mismo CDP por la tubería: JSON terminado en un byte nulo.
import { spawn } from "node:child_process";
import { createServer, createConnection } from "node:net";
import type { Socket } from "node:net";
import { existsSync, mkdirSync, unlinkSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir, hostname } from "node:os";

const RUNTIME = join(process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}`, "nexos");
export const SOCKET_NAVEGADOR = join(RUNTIME, "navegador.sock");
export const PERFIL_NAVEGADOR = join(homedir(), ".local/share/nexos/navegador");
export const CLASE_NAVEGADOR = "nexos-navegador";
const ESTE = "/run/current-system/sw/bin/nexos-navegador";

/** El entorno para lanzar Chromium: sin LD_LIBRARY_PATH ni LD_PRELOAD. El CLI de Claude (paquete de nixpkgs) exporta
 *  LD_LIBRARY_PATH con una alsa-lib de otra glibc y Chromium se cae al arrancar ("GLIBC_2.43 not found"; laptop, 9-dic). */
export function entornoLimpio(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const e = { ...env };
  delete e.LD_LIBRARY_PATH;
  delete e.LD_PRELOAD;
  return e;
}

/** Inicios de sesión y OAuth: van a una ventana de Chromium normal (su perfil de siempre, sin tubería de control).
 *  Google no deja entrar desde un navegador manejado por CDP, y el código de un inicio de sesión no tiene por qué pasar
 *  por donde lee el agente (control total, sección 8). */
export function esInicioDeSesion(url: string): boolean {
  let u: URL;
  try { u = new URL(url); } catch { return false; }
  const h = u.hostname.toLowerCase();
  if (/^(accounts\.google\.[a-z.]+|accounts\.youtube\.com|login\.microsoftonline\.com|login\.live\.com|appleid\.apple\.com|auth\.openai\.com)$/.test(h)) return true;
  if (/^(login|auth|sso|signin|accounts|id)\./.test(h)) return true;
  return /(^|\/)(oauth2?|authorize|o\/oauth2|cai\/oauth|login\/oauth|signin|sign-in)(\/|$)/i.test(u.pathname);
}

/** Abre una dirección en Chromium normal (perfil de siempre, sin opciones de control), en su propio scope. */
export function abrirNormal(urls: string[]): void {
  const h = spawn("systemd-run", ["--user", "--scope", "--collect", "--quiet", "--unit", `nexos-normal-${Date.now()}`, "chromium", "--new-window", ...urls],
    { detached: true, stdio: "ignore", env: entornoLimpio() });
  h.on("error", () => spawn("chromium", ["--new-window", ...urls], { detached: true, stdio: "ignore", env: entornoLimpio() }).unref());
  h.unref();
}

/** Separa los mensajes terminados en \0 que llegan por un flujo. */
export function lector(alMensaje: (m: Record<string, unknown>) => void): (d: Buffer) => void {
  let resto = Buffer.alloc(0);
  return (d: Buffer) => {
    resto = resto.length ? Buffer.concat([resto, d]) : d;
    let i: number;
    while ((i = resto.indexOf(0)) >= 0) {
      const crudo = resto.subarray(0, i).toString("utf8");
      resto = resto.subarray(i + 1);
      try { alMensaje(JSON.parse(crudo)); } catch { /* mensaje roto: se descarta */ }
    }
  };
}

function conectar(ms = 1500): Promise<Socket | null> {
  return new Promise((resolver) => {
    if (!existsSync(SOCKET_NAVEGADOR)) { resolver(null); return; }
    const s = createConnection(SOCKET_NAVEGADOR);
    const reloj = setTimeout(() => { s.destroy(); resolver(null); }, ms);
    s.once("connect", () => { clearTimeout(reloj); resolver(s); });
    s.once("error", () => { clearTimeout(reloj); resolver(null); });
  });
}

/** Pide al puente que abra las direcciones (o que traiga la ventana al frente) y espera el "listo". */
function pedirAbrir(s: Socket, urls: string[]): Promise<boolean> {
  return new Promise((resolver) => {
    const reloj = setTimeout(() => { s.destroy(); resolver(false); }, 10_000);
    s.on("data", lector((m) => { if (m.nexos === "listo") { clearTimeout(reloj); s.end(); resolver(true); } }));
    s.write(JSON.stringify({ nexos: "abrir", urls }) + "\0");
  });
}

async function cliente(urls: string[]): Promise<number> {
  const ya = await conectar();
  if (ya) return (await pedirAbrir(ya, urls)) ? 0 : 1;
  // Sin puente: se lanza en su propio scope de systemd (no muere con el dock, el panel ni la terminal que lo llamó).
  const unidad = `nexos-navegador-${Date.now()}`;
  const programa = existsSync(ESTE) ? [ESTE] : [process.execPath, ...process.execArgv, process.argv[1]];
  const h = spawn("systemd-run", ["--user", "--scope", "--collect", "--quiet", "--unit", unidad, ...programa, "--puente", ...urls],
    { detached: true, stdio: "ignore", env: entornoLimpio() });
  h.on("error", () => {
    // Sin systemd de usuario (no debería pasar en NexOS): el puente arranca igual, como hijo suelto.
    spawn(process.execPath, [...process.execArgv, process.argv[1], "--puente", ...urls], { detached: true, stdio: "ignore", env: entornoLimpio() }).unref();
  });
  h.unref();
  for (let i = 0; i < 100; i++) {
    await new Promise((r) => setTimeout(r, 150));
    const s = await conectar(500);
    if (s) { s.end(); return 0; }
  }
  return 1;
}

function puente(urls: string[]): void {
  mkdirSync(RUNTIME, { recursive: true, mode: 0o700 });
  mkdirSync(PERFIL_NAVEGADOR, { recursive: true, mode: 0o700 });
  const args = argumentosChromium(urls);
  const chromium = spawn("chromium", args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], env: entornoLimpio() });
  arrancarPuente(chromium, urls);
}

/** Las opciones con las que se lanza el navegador de NexOS (las revisa la prueba: sin marca de automatización). */
export function argumentosChromium(urls: string[]): string[] {
  return [
    `--user-data-dir=${PERFIL_NAVEGADOR}`,
    `--class=${CLASE_NAVEGADOR}`,
    "--remote-debugging-pipe",
    // Con la tubería, Chromium 148 pone navigator.webdriver en true (probado en la laptop): YouTube corta la reproducción
    // a los ~40 s ("Something went wrong", 403 en los pedazos de video) y Google no deja iniciar sesión. Es el navegador
    // de todos los días de la persona: se navega como ella, sin la marca de automatización.
    "--disable-blink-features=AutomationControlled",
    "--no-first-run", "--no-default-browser-check",
    // Para las pruebas (por ejemplo --mute-audio); en el uso normal está vacío.
    ...(process.env.NEXOS_NAVEGADOR_EXTRA ?? "").split(" ").filter(Boolean),
    ...urls,
  ];
}

function arrancarPuente(chromium: ReturnType<typeof spawn>, urls: string[]): void {
  const aChrome = chromium.stdio[3] as NodeJS.WritableStream;
  const deChrome = chromium.stdio[4] as NodeJS.ReadableStream;

  // Cada cliente tiene sus propios números de mensaje: el puente los traduce a uno global.
  type Cliente = { s: Socket; sesiones: Set<string> };
  const clientes = new Set<Cliente>();
  const pendientes = new Map<number, { c: Cliente | null; id: unknown; resolver?: (m: Record<string, unknown>) => void }>();
  let siguiente = 1;
  const aChromeEnviar = (c: Cliente | null, id: unknown, method: string, params: unknown, sessionId?: string, resolver?: (m: Record<string, unknown>) => void) => {
    const n = siguiente++;
    pendientes.set(n, { c, id, resolver });
    aChrome.write(JSON.stringify({ id: n, method, params: params ?? {}, ...(sessionId ? { sessionId } : {}) }) + "\0");
  };
  const propio = (method: string, params: unknown = {}): Promise<Record<string, unknown>> =>
    new Promise((resolver) => aChromeEnviar(null, null, method, params, undefined, resolver));

  deChrome.on("data", lector((m) => {
    if (typeof m.id === "number") {
      const p = pendientes.get(m.id);
      if (!p) return;
      pendientes.delete(m.id);
      if (p.resolver) { p.resolver(m); return; }
      if (!p.c || p.c.s.destroyed) return;
      const sid = (m.result as { sessionId?: string } | undefined)?.sessionId;
      if (sid) p.c.sesiones.add(sid);
      p.c.s.write(JSON.stringify({ ...m, id: p.id }) + "\0");
      return;
    }
    // Eventos: a todos los clientes (cada uno se queda con los de sus sesiones).
    const linea = JSON.stringify(m) + "\0";
    for (const c of clientes) if (!c.s.destroyed) c.s.write(linea);
  }));

  const levantarVentana = () => {
    spawn("wmctrl", ["-x", "-a", CLASE_NAVEGADOR], { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  };

  const servidor = createServer((s) => {
    const c: Cliente = { s, sesiones: new Set() };
    clientes.add(c);
    s.on("data", lector(async (m) => {
      if (m.nexos === "abrir") {
        const lista = Array.isArray(m.urls) ? (m.urls as unknown[]).map(String).filter(Boolean) : [];
        for (const url of lista) await propio("Target.createTarget", { url });
        levantarVentana();
        s.write(JSON.stringify({ nexos: "listo" }) + "\0");
        return;
      }
      if (typeof m.method === "string") aChromeEnviar(c, m.id, m.method, m.params, typeof m.sessionId === "string" ? m.sessionId : undefined);
    }));
    const soltar = () => {
      if (!clientes.delete(c)) return;
      // Las sesiones que abrió este cliente no quedan colgadas en Chromium.
      for (const sid of c.sesiones) aChromeEnviar(null, null, "Target.detachFromTarget", { sessionId: sid });
      for (const [n, p] of pendientes) if (p.c === c) pendientes.delete(n);
    };
    s.on("close", soltar);
    s.on("error", soltar);
  });

  const limpiar = () => { try { unlinkSync(SOCKET_NAVEGADOR); } catch { /* ya no estaba */ } };
  chromium.on("exit", () => { servidor.close(); limpiar(); process.exit(0); });
  chromium.on("error", () => { limpiar(); process.exit(1); });
  deChrome.on("end", () => { servidor.close(); limpiar(); setTimeout(() => process.exit(0), 3000).unref(); });
  for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(sig, () => { try { chromium.kill("SIGTERM"); } catch { /* ya terminó */ } });

  limpiar();
  const mascara = process.umask(0o077);
  servidor.listen(SOCKET_NAVEGADOR, () => {
    process.umask(mascara);
    if (urls.length) setTimeout(levantarVentana, 1500);
  });
}

async function principal(): Promise<void> {
  const args = process.argv.slice(2);
  if (args[0] === "--puente") { puente(args.slice(1).filter((a) => !a.startsWith("--"))); return; }
  if (args[0] === "--esta-abierto") { process.exit((await conectar()) ? 0 : 1); }
  // Las direcciones que llegan del dock, del menú o de xdg-open (%U). Lo demás (opciones) se ignora. Los inicios de sesión
  // (claude, codex, OAuth, accounts.google.com) van a Chromium normal.
  const todas = args.filter((a) => !a.startsWith("--"));
  const login = todas.filter(esInicioDeSesion);
  const urls = todas.filter((u) => !esInicioDeSesion(u));
  if (login.length) abrirNormal(login);
  if (login.length && !urls.length) { setTimeout(() => process.exit(0), 300); return; }
  process.exit(await cliente(urls));
}

// Solo como programa (el panel importa las constantes de este archivo).
if (process.argv[1] && /navegador-puente\.ts$/.test(process.argv[1])) void principal();

/** Para el panel: lee la clase de la ventana de un proceso de Chromium (sirve para saber de quién es un reproductor). */
export function claseDeProceso(pid: number): string {
  try {
    // Chromium reescribe su título de proceso: los argumentos quedan separados por espacios, no por \0 (laptop, 9-dic).
    return /--class=(\S+)/.exec(readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " "))?.[1] ?? "";
  } catch { return ""; }
}

/** Las filas de `wmctrl -l[p]x`, separadas sin depender de los espacios: la clase de una ventana puede tenerlos (Chromium
 *  con un perfil propio pone "chromium-browser (/ruta/del/perfil)" como nombre). Se corta en el nombre de la máquina. */
export function filasWmctrl(salida: string, conPid: boolean, maquina = hostname()): Array<{ id: string; escritorio: string; pid: number; clase: string; titulo: string }> {
  const filas = [];
  for (const l of salida.split("\n")) {
    const m = (conPid ? /^(0x[0-9a-f]+)\s+(-?\d+)\s+(\d+)\s+(.*)$/i : /^(0x[0-9a-f]+)\s+(-?\d+)\s+()(.*)$/i).exec(l.trim());
    if (!m) continue;
    const resto = m[4];
    const i = resto.search(new RegExp(`\\s${maquina.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`));
    const clase = i >= 0 ? resto.slice(0, i).trim() : resto.split(/\s+/)[0];
    const titulo = i >= 0 ? resto.slice(i + maquina.length + 1).trim() : resto.split(/\s+/).slice(2).join(" ");
    filas.push({ id: m[1], escritorio: m[2], pid: Number(m[3] || 0), clase, titulo });
  }
  return filas;
}
