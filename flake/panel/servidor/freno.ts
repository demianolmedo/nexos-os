// nexos-freno <motor>: el gancho previo a cada herramienta de Claude Code y de Codex (PreToolUse). Los dos CLI le pasan
// por la entrada estándar {tool_name, tool_input}; este programa aplica los mismos frenos que el "comando" del Local
// (control.ts, decidirFreno) y, si hace falta, le pregunta a la persona en la isla. Auditoría del 9-dic, C1.
//
//   salida 0, sin texto: sigue (el CLI corre la herramienta);
//   salida 2 y el motivo por la salida de error: la herramienta no corre y el modelo lee por qué (lo documentan los dos
//   CLI; en Claude vale incluso con --dangerously-skip-permissions).
//
// Actúa en lo que lanza el panel: lo marca NEXOS_PEDIDO y, aunque el agente borre esa variable y lance otro agente, el
// cgroup del panel (nexos-panel.service), que se hereda y no cambia con el entorno (revisión 2, bloqueante 1). Una sesión
// que la persona abre en su terminal no tiene ninguna de las dos marcas y sigue como siempre.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decidirFreno } from "./control.ts";
import { escribeMemoria } from "./datos.ts";

const PUERTO = Number(process.env.NEXOS_PUERTO ?? 8765);
// Topes en escalera (revisión 1, 1.3): la tarjeta se cierra sola como "no" a los 100 s; este programa deja de esperar a
// los 120 s y frena; el motor corta el gancho a los 150 s (lo dicen sus ajustes). Así nunca vence primero el del motor,
// que dejaría correr la herramienta.
export const TOPE_PREGUNTA_GANCHO_MS = 100_000;
const TOPE_ESPERA_MS = 120_000;
export const TOPE_GANCHO_S = 150;
const TOKEN = join(process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}`, "nexos", "token");

function leerEntrada(): Promise<string> {
  return new Promise((ok) => {
    let t = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (d) => { t += d; });
    process.stdin.on("end", () => ok(t));
    process.stdin.on("error", () => ok(t));
  });
}

/** El panel decide con el contexto del pedido (si leyó páginas) y, si hace falta, pregunta en la isla con la misma
 *  tarjeta de permiso que usa el MCP. Sin respuesta o sin panel: no. */
async function preguntar(motor: string, herramienta: string, entrada: Record<string, unknown>, cwd: string | undefined, motivo: string | null): Promise<{ permitido: boolean; error?: string; motivo?: string | null; negado?: boolean }> {
  try {
    const token = readFileSync(TOKEN, "utf8").trim();
    const r = await fetch(`http://127.0.0.1:${PUERTO}/api/interno/freno`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Nexos-Token": token },
      body: JSON.stringify({ motor, herramienta, entrada, cwd, motivo }),
      signal: AbortSignal.timeout(TOPE_ESPERA_MS),
    });
    const d = await r.json() as { permitido?: boolean; error?: string; motivo?: string | null; negado?: boolean };
    return { permitido: d.permitido === true, error: d.error, motivo: d.motivo, negado: d.negado === true };
  } catch (e) {
    return { permitido: false, error: `no se pudo preguntar en el panel: ${String((e as Error).message ?? e)}` };
  }
}

/** Los ajustes ADMINISTRADOS de Claude Code (/etc/claude-code/managed-settings.json, revisión 1, 1.2): el gancho en
 *  todas las herramientas; decide el código. Lo administrado gana sobre los ajustes de proyecto y de usuario, y un
 *  "disableAllHooks" que no sea administrado no lo apaga (code.claude.com/docs/en/hooks). */
export function ajustesClaude(): Record<string, unknown> {
  return {
    hooks: {
      PreToolUse: [{
        matcher: "*",
        hooks: [{ type: "command", command: "/run/current-system/sw/bin/nexos-freno claude", timeout: TOPE_GANCHO_S }],
      }],
    },
  };
}

/** ¿Este proceso corre dentro del panel? El cgroup v2 de /proc/self/cgroup ("0::/user.slice/…/nexos-panel.service"). Para
 *  salir de él hace falta systemd-run, D-Bus o escribir en /sys/fs/cgroup, y eso lo frena control.ts. */
export function enElPanel(cgroup: string): boolean {
  return /\/nexos-panel\.service(\/|$)/m.test(cgroup);
}

function cgroupPropio(): string {
  try { return readFileSync("/proc/self/cgroup", "utf8"); } catch { return ""; }
}

/** Todo error termina en "no corre" (revisión 1, 1.3). `cgroup`: para las pruebas; de fábrica, el de este proceso. */
export async function principal(entradaCruda: string, motor: string, cgroup = cgroupPropio()): Promise<{ codigo: number; error: string }> {
  try {
    return await decidir(entradaCruda, motor, cgroup);
  } catch (e) {
    return { codigo: 2, error: `Frenado por NexOS: el control falló (${String((e as Error).message ?? e)}). No lo intentes por otra vía.` };
  }
}

async function decidir(entradaCruda: string, motor: string, cgroup: string): Promise<{ codigo: number; error: string }> {
  if (!process.env.NEXOS_PEDIDO && !enElPanel(cgroup)) return { codigo: 0, error: "" };
  let e: { tool_name?: string; tool_input?: Record<string, unknown>; cwd?: string } = {};
  try { e = JSON.parse(entradaCruda); } catch { return { codigo: 2, error: "Frenado por NexOS: no se pudo leer qué herramienta es." }; }
  if (!e || typeof e !== "object" || typeof e.tool_name !== "string") return { codigo: 2, error: "Frenado por NexOS: falta el nombre de la herramienta." };
  const herramienta = String(e.tool_name ?? "");
  const entrada = e.tool_input ?? {};
  // Camino rápido: lo común (casi todo) sigue sin hablar con el panel. Pasan por el panel lo que frena la política y
  // las escrituras en la memoria común (si el pedido leyó páginas, piden permiso: auditoría A2).
  const cwd = typeof e.cwd === "string" ? e.cwd : undefined;
  const motivoLocal = decidirFreno(herramienta, entrada, undefined, cwd);
  if (!motivoLocal && !escribeMemoria(herramienta)) return { codigo: 0, error: "" };
  const nombreMotor = motor === "codex" ? "Codex" : "Claude";
  const r = await preguntar(nombreMotor, herramienta, entrada, cwd, motivoLocal);
  if (r.permitido) return { codigo: 0, error: "" };
  const motivo = r.motivo ?? motivoLocal ?? "necesita permiso";
  return {
    codigo: 2,
    // Negado por NexOS sin preguntar (sudo con la puerta única, M2): no lo decidió la persona.
    error: r.negado ? `Frenado por NexOS: ${motivo}`
      : r.error === "no hay pedido en curso"
      ? `Frenado por NexOS (${motivo}): no hay un pedido en curso para preguntarle a la persona. No lo intentes por otra vía.`
      : r.error
        ? `Frenado por NexOS (${motivo}) y ${r.error}. No lo intentes por otra vía.`
        : `La persona no permitió esto (${motivo}). No lo intentes por otra vía; cuéntale qué querías hacer.`,
  };
}

if (process.argv[1] && /freno\.ts$/.test(process.argv[1])) {
  // Cualquier falla del propio programa, también: sale con 2.
  process.on("uncaughtException", (e) => { process.stderr.write(`Frenado por NexOS: ${String(e)}\n`); process.exit(2); });
  const r = await principal(await leerEntrada(), process.argv[2] ?? "claude");
  if (r.error) process.stderr.write(r.error + "\n");
  process.exit(r.codigo);
}
