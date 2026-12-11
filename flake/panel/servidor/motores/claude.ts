// Motor Claude: el ciclo de agente es el del CLI oficial (claude -p). El panel le da MCP e instrucciones.
import { join } from "node:path";
import type { ChildProcess } from "node:child_process";
import { correr, lanzarJsonl, pararGrupo, cortar } from "../util.ts";
import { rutas } from "../config.ts";
import { clasePaso, tituloPaso } from "../herramientas.ts";
import type { Motor, EstadoMotor, Ejecucion } from "./tipos.ts";
import { writeFileSync } from "node:fs";
import { mcpEco } from "../eco.ts";
import { esRechazoDeModelo } from "../modelos.ts";
import { mcpServidores } from "../capacidades.ts";
import { permitidasDelTurno, skillsDelTurno } from "../asignadas.ts";
import type { Permitidas } from "../asignadas.ts";
import { entornoX } from "../herramientas.ts";
import type { ServidorMcp } from "../capacidades.ts";
import { enJaula, socketAdentro, mundoReal, archivoTokenMotor, copiaClaudeJson, asegurarAjustesClaude, SIN_BWRAP } from "../jaula.ts";
import { abrirPuente, porElPuente } from "../puente-mcp.ts";
import type { Puente } from "../puente-mcp.ts";

let cache: { t: number; e: EstadoMotor } | null = null;
/** Después de instalarlo o de iniciar sesión (motores a pedido, M3): el próximo estado se mira de nuevo. */
export function olvidarEstado(): void { cache = null; }

const RE_CAPTURA = /(\/home\/[^\s"']+\/Capturas\/captura-[\w-]+\.png)/;

function textoResultado(c: unknown): string {
  if (typeof c === "string") return c;
  if (Array.isArray(c)) {
    return c.map((b) => (b && typeof b === "object" && (b as { type?: string }).type === "text" ? String((b as { text?: string }).text ?? "") : (b as { type?: string })?.type === "image" ? "[imagen]" : "")).join("\n");
  }
  return c === undefined ? "" : JSON.stringify(c);
}

function causa(texto: string): "sin_sesion" | "sin_cupo" | "modelo" | "otro" {
  if (esRechazoDeModelo(texto)) return "modelo";
  if (/log ?in|not logged|invalid api key|authentication|oauth|unauthorized|\/login/i.test(texto)) return "sin_sesion";
  if (/usage limit|rate.?limit|limit reached|quota|overloaded|cupo/i.test(texto)) return "sin_cupo";
  return "otro";
}

/** Los servidores MCP del turno (capacidades por agente, fases C2 y C4): nexos (que sabe de qué agente es el turno), el eco
 *  de ese agente y solo los conectores que tiene asignados. Con la jaula, corren afuera (puente-mcp.ts). */
export function servidoresDelTurno(agente: string | undefined, p: Permitidas): Record<string, ServidorMcp> {
  const env = entornoX();
  const eco = mcpEco(agente && agente !== "nexo" ? agente : undefined) ?? mcpEco();
  return {
    nexos: { command: "/run/current-system/sw/bin/nexos-mcp", args: [], env: { DISPLAY: env.DISPLAY ?? ":0", XAUTHORITY: env.XAUTHORITY ?? "", NEXOS_MCP_MOTOR: "claude", NEXOS_AGENTE: p.agente } },
    ...(eco ? { eco } : {}),
    ...mcpServidores(p.conectores),
  };
}

/** El archivo MCP del turno, armado de nuevo cada vez: cada servidor va por el puente de la jaula (`socket`, como lo ve el
 *  motor adentro). */
export function configMcp(agente: string | undefined, p: Permitidas, socket: string): string {
  const d = { mcpServers: porElPuente(servidoresDelTurno(agente, p), socket) };
  const ruta = join(rutas.agente, !agente || agente === "nexo" ? "mcp-claude.json" : `mcp-claude-${agente.replace(/[^a-z0-9-]/g, "")}.json`);
  writeFileSync(ruta, JSON.stringify(d, null, 2));
  return ruta;
}

/** Los argumentos de Claude que dependen del agente: su MCP y que las skills salgan solo de la carpeta de trabajo
 *  (--setting-sources sin "user": ~/.claude/skills tiene todas). La configuración global (~/.claude.json), la sesión
 *  iniciada y los ajustes administrados (los frenos) se leen igual. */
export function argsDelAgente(agente: string | undefined, p: Permitidas, socket: string): string[] {
  skillsDelTurno(rutas.agente, p);
  return ["--mcp-config", configMcp(agente, p, socket), "--setting-sources", "project,local"];
}

/** El entorno del turno que depende del agente. Los conectores de la cuenta de claude.ai (Gmail, Drive...) los trae
 *  Claude por su cuenta, aunque no estén en ningún archivo: NexOS no los asigna, así que siguen la regla de fábrica de un
 *  conector, solo para el coordinador (probado en la laptop el 10-dic: el programador veía Gmail y Claude Docs). */
export function entornoDelAgente(p: Permitidas): Record<string, string> {
  return p.agente === p.coordinador ? {} : { ENABLE_CLAUDEAI_MCP_SERVERS: "false" };
}

export const claude: Motor = {
  id: "claude",
  nombre: "Claude",

  async estado() {
    if (cache && Date.now() - cache.t < 20_000) return cache.e;
    const base = { id: "claude", nombre: "Claude", login: true };
    const v = await correr("claude", ["--version"], { timeoutMs: 20_000 });
    if (v.codigo !== 0) {
      const e: EstadoMotor = { ...base, instalado: false, sesion: false, estado: "no_instalado", detalle: "Claude Code no está instalado: se instala desde la app Agentes, en Conexiones." };
      cache = { t: Date.now(), e };
      return e;
    }
    const version = v.salida.trim().split(" ")[0];
    const s = await correr("claude", ["auth", "status"], { timeoutMs: 20_000 });
    let logueado = false;
    let metodo = "";
    try {
      const j = JSON.parse(s.salida);
      logueado = Boolean(j.loggedIn);
      metodo = String(j.authMethod ?? "");
    } catch { /* salida no JSON */ }
    const e: EstadoMotor = logueado
      ? { ...base, instalado: true, sesion: true, estado: "listo", version, detalle: `Listo (${metodo || "sesión iniciada"}).` }
      : { ...base, instalado: true, sesion: false, estado: "sin_sesion", version, detalle: "Sin sesión iniciada. Tocá Iniciar sesión: se abre el inicio de sesión de Anthropic en el navegador (plan de Claude)." };
    cache = { t: Date.now(), e };
    return e;
  },

  async ejecutar({ texto, sesion, emitir, señal, agente, modelo, idPedido }: Ejecucion) {
    const est = await claude.estado();
    if (!est.instalado) { emitir({ tipo: "error", mensaje: est.detalle, causa: "no_instalado" }); return; }
    if (!est.sesion) { emitir({ tipo: "error", mensaje: "Claude no tiene sesión iniciada. Tocá Iniciar sesión en el selector de motor.", causa: "sin_sesion" }); return; }

    // Modo NO bare, a propósito: la doc oficial (code.claude.com/docs/en/headless.md) avisa que `--bare`
    // "will become the default for -p in a future release" y que bare "doesn't use your subscription login".
    // La 2.1.332 no tiene un flag para forzar el modo no-bare: la versión queda fijada por nix (no actualizar
    // claude-code sin revisar esto), se quita CLAUDE_CODE_SIMPLE del entorno (equivale a --bare) y, si -p falla
    // por autenticación con la sesión iniciada, la UI avisa que dejó de usar la suscripción.
    const permitidas = permitidasDelTurno(agente);
    // La jaula (jaula.ts): los servidores MCP del turno corren afuera y el motor los alcanza por el puente.
    const mundo = mundoReal();
    let puente: Puente;
    try {
      puente = await abrirPuente(servidoresDelTurno(agente, permitidas), {
        base: rutas.runtime, env: { MCP_TOOL_TIMEOUT: "1800000", NEXOS_PEDIDO: idPedido ?? "panel" }, archivos: { "claude.json": copiaClaudeJson() },
      });
    } catch (e) {
      emitir({ tipo: "error", mensaje: `NO SE PUDO: no se abrió el puente de las herramientas (${String((e as Error).message ?? e)}).`, causa: "otro" });
      return;
    }
    const args = [
      "-p", texto,
      "--output-format", "stream-json", "--verbose", "--include-partial-messages",
      // Solo lo del agente (skills, conectores): se relee en cada turno.
      ...argsDelAgente(agente, permitidas, socketAdentro(mundo)),
      "--append-system-prompt-file", join(rutas.agente, "panel.md"),
      // Los frenos de NexOS (auditoría C1, revisión 1.2) no van acá: son ajuste administrado del sistema
      // (/etc/claude-code/managed-settings.json), que el agente no puede escribir ni apagar. Un gancho que frena vale
      // también con --dangerously-skip-permissions (code.claude.com/docs/en/hooks-guide).
      "--dangerously-skip-permissions",
    ];
    if (sesion) args.push("--resume", sesion);
    // El modelo elegido, por su alias ("sonnet", "opus"...): apunta siempre al vigente de esa familia (elegir-modelo, 4.1).
    // Sin elegir ("Predeterminado") no se pasa nada.
    if (modelo) args.push("--model", modelo);

    let final = "";
    let huboError = false;
    const abiertos = new Set<string>();
    const env: NodeJS.ProcessEnv = { ...process.env, MCP_TOOL_TIMEOUT: "1800000", DISABLE_AUTOUPDATER: "1", NEXOS_PEDIDO: idPedido ?? "panel", ...entornoDelAgente(permitidas) };
    delete env.CLAUDE_CODE_SIMPLE;
    delete env.ANTHROPIC_API_KEY; // el panel usa la cuenta con la que la persona inició sesión, nunca una clave de API
    let causaError = "";
    asegurarAjustesClaude();
    const j = enJaula("claude", args, { motor: "claude", cwd: rutas.agente, tokenMotor: archivoTokenMotor(), turno: puente.dir }, env, mundo);
    if (!j) { puente.cerrar(); emitir({ tipo: "error", mensaje: SIN_BWRAP, causa: "otro" }); return; }
    const { hijo, terminado } = lanzarJsonl(j.cmd, j.args, { cwd: rutas.agente, env: j.env }, (o) => {
      const tipo = o.type as string;
      if (tipo === "system" && o.subtype === "init" && typeof o.session_id === "string") {
        emitir({ tipo: "sesion", id: o.session_id });
        if (typeof o.model === "string" && o.model) emitir({ tipo: "modelo", id: o.model });
        if (typeof o.apiKeySource === "string" && o.apiKeySource !== "none") {
          emitir({ tipo: "aviso", texto: `Claude está usando "${o.apiKeySource}" en vez de la suscripción.` });
        }
      } else if (tipo === "stream_event") {
        const ev = o.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
        if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) emitir({ tipo: "texto", texto: ev.delta.text });
      } else if (tipo === "assistant") {
        const msg = o.message as { content?: Array<Record<string, unknown>> } | undefined;
        for (const b of msg?.content ?? []) {
          if (b.type === "tool_use") {
            const id = String(b.id);
            const input = (b.input ?? {}) as Record<string, unknown>;
            const nombre = String(b.name);
            abiertos.add(id);
            emitir({
              tipo: "paso_inicio", id, herramienta: nombre, clase: clasePaso(nombre), titulo: tituloPaso(nombre, input),
              entrada: typeof input.command === "string" ? input.command : JSON.stringify(input, null, 2),
            });
          }
        }
        if (typeof o.error === "string") {
          huboError = true;
          emitir({ tipo: "error", mensaje: `Claude: ${o.error}`, causa: causa(String(o.error)) });
        }
      } else if (tipo === "user") {
        const msg = o.message as { content?: Array<Record<string, unknown>> } | undefined;
        for (const b of Array.isArray(msg?.content) ? msg!.content! : []) {
          if (b.type === "tool_result") {
            const id = String(b.tool_use_id);
            const salida = textoResultado(b.content);
            abiertos.delete(id);
            emitir({ tipo: "paso_fin", id, ok: !b.is_error, salida: cortar(salida, 20_000), captura: RE_CAPTURA.exec(salida)?.[1] });
          }
        }
      } else if (tipo === "result") {
        const r = String(o.result ?? "");
        if (o.is_error) {
          huboError = true;
          causaError = causa(r);
          emitir({ tipo: "error", mensaje: causaError === "sin_sesion" ? `${r} (Con la sesión iniciada, esto indica que claude -p dejó de usar la suscripción: revisar si --bare pasó a ser el modo por defecto.)` : r || `Claude terminó con error (${String(o.subtype)})`, causa: causa(r) });
        } else {
          final = r;
        }
      }
    }, (t) => {
      // Línea que no es JSON: suele ser un aviso del CLI.
      if (/log ?in|api key/i.test(t)) { huboError = true; emitir({ tipo: "error", mensaje: t, causa: "sin_sesion" }); }
    });

    const parar = () => pararGrupo(hijo as ChildProcess);
    señal.addEventListener("abort", parar, { once: true });
    const { codigo, stderr } = await terminado.finally(() => puente.cerrar());
    señal.removeEventListener("abort", parar);
    for (const id of abiertos) emitir({ tipo: "paso_fin", id, ok: false, salida: señal.aborted ? "Parado por el usuario." : "Sin resultado." });
    if (señal.aborted) return;
    if (final) emitir({ tipo: "final", texto: final });
    else if (!huboError) {
      const m = stderr.trim() || `claude terminó con código ${codigo}`;
      emitir({ tipo: "error", mensaje: cortar(m, 1500), causa: causa(m) });
    }
    cache = null;
  },
};
