// Motor Codex: el ciclo de agente es el del CLI oficial (codex exec --json). El panel le da MCP e instrucciones (AGENTS.md).
import type { ChildProcess } from "node:child_process";
import { correr, lanzarJsonl, pararGrupo, cortar } from "../util.ts";
import { rutas } from "../config.ts";
import { clasePaso, tituloPaso } from "../herramientas.ts";
import type { Motor, EstadoMotor, Ejecucion } from "./tipos.ts";
import { mcpEco } from "../eco.ts";
import { esRechazoDeModelo } from "../modelos.ts";
import { argsMcpCodex, mcpServidores } from "../capacidades.ts";
import type { ServidorMcp } from "../capacidades.ts";
import { enJaula, socketAdentro, mundoReal, archivoTokenMotor, asegurarConfigCodex, SIN_BWRAP } from "../jaula.ts";
import { abrirPuente, porElPuente } from "../puente-mcp.ts";
import type { Puente } from "../puente-mcp.ts";
import { permitidasDelTurno, skillsDelTurno } from "../asignadas.ts";
import type { Permitidas } from "../asignadas.ts";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

let cache: { t: number; e: EstadoMotor } | null = null;
/** Después de instalarlo o de iniciar sesión (motores a pedido, M3): el próximo estado se mira de nuevo. */
export function olvidarEstado(): void { cache = null; }
const RE_CAPTURA = /(\/home\/[^\s"']+\/Capturas\/captura-[\w-]+\.png)/;

function causa(texto: string): "sin_sesion" | "sin_cupo" | "modelo" | "otro" {
  if (esRechazoDeModelo(texto)) return "modelo";
  if (/not logged|log ?in|unauthorized|401|auth/i.test(texto)) return "sin_sesion";
  if (/usage limit|rate.?limit|quota|429|limit reached/i.test(texto)) return "sin_cupo";
  return "otro";
}

function textoMcp(r: unknown): string {
  if (!r || typeof r !== "object") return r === undefined ? "" : String(r);
  const c = (r as { content?: Array<{ type?: string; text?: string }> }).content;
  if (Array.isArray(c)) return c.map((b) => (b.type === "text" ? b.text ?? "" : `[${b.type}]`)).join("\n");
  return JSON.stringify(r);
}

/** Los servidores del turno que corren afuera con la jaula: nexos, el eco del agente y sus conectores (C4). */
export function servidoresCodex(agente: string | undefined, p: Permitidas): Record<string, ServidorMcp> {
  const eco = mcpEco(agente);
  return {
    nexos: { command: "/run/current-system/sw/bin/nexos-mcp", args: [], env: { NEXOS_MCP_MOTOR: "codex", NEXOS_AGENTE: p.agente } },
    ...(eco ? { eco } : {}),
    ...mcpServidores(p.conectores),
  };
}

/** Las skills del agente (C4): la carpeta de trabajo queda con las suyas, y las de ~/.agents/skills y ~/.codex/skills
 *  (que Codex lee como del usuario y tienen todas) que no son suyas se apagan para este turno con skills.config. */
export function skillsCodex(p: Permitidas): string[] {
  skillsDelTurno(rutas.agente, p);
  const comun = join(rutas.home, ".agents", "skills");
  let todas: string[] = [];
  try { todas = readdirSync(comun); } catch { /* sin skills */ }
  // Codex las apaga por el nombre de la skill (el "name:" de su SKILL.md), que casi siempre es el de la carpeta: van los dos.
  const fuera = [...new Set(todas.filter((n) => !p.skills.has(n)).flatMap((n) => {
    let delTexto = "";
    try { delTexto = /^name:\s*["']?([^"'\n]+?)["']?\s*$/m.exec(readFileSync(join(comun, n, "SKILL.md"), "utf8").slice(0, 2000))?.[1] ?? ""; } catch { /* sin SKILL.md */ }
    return [n, delTexto];
  }))].filter((n) => /^[\w.-]+$/.test(n));
  return fuera.length ? ["-c", `skills.config=[${fuera.map((n) => `{ name = ${JSON.stringify(n)}, enabled = false }`).join(", ")}]`] : [];
}

export const codex: Motor = {
  id: "codex",
  nombre: "Codex",

  async estado() {
    if (cache && Date.now() - cache.t < 20_000) return cache.e;
    const base = { id: "codex", nombre: "Codex", login: true };
    const v = await correr("codex", ["--version"], { timeoutMs: 20_000 });
    if (v.codigo !== 0) {
      const e: EstadoMotor = { ...base, instalado: false, sesion: false, estado: "no_instalado", detalle: "Codex no está instalado: se instala desde la app Agentes, en Conexiones." };
      cache = { t: Date.now(), e };
      return e;
    }
    const version = v.salida.trim().split(/\s+/).pop() ?? "";
    const s = await correr("codex", ["login", "status"], { timeoutMs: 20_000 });
    const texto = (s.salida + s.error).trim();
    const logueado = s.codigo === 0 && !/not logged/i.test(texto);
    const e: EstadoMotor = logueado
      ? { ...base, instalado: true, sesion: true, estado: "listo", version, detalle: `Listo (${texto.split("\n")[0]}).` }
      : { ...base, instalado: true, sesion: false, estado: "sin_sesion", version, detalle: "Sin sesión iniciada. Toca Iniciar sesión: te da un enlace y un código para tu cuenta de ChatGPT." };
    cache = { t: Date.now(), e };
    return e;
  },

  async ejecutar({ texto, sesion, emitir, señal, agente, modelo, idPedido }: Ejecucion) {
    const est = await codex.estado();
    if (!est.instalado) { emitir({ tipo: "error", mensaje: est.detalle, causa: "no_instalado" }); return; }
    if (!est.sesion) { emitir({ tipo: "error", mensaje: "Codex no tiene sesión iniciada. Toca Iniciar sesión en el selector de motor.", causa: "sin_sesion" }); return; }

    const p = permitidasDelTurno(agente);
    // La jaula (jaula.ts): los servidores MCP del turno corren afuera y el motor los alcanza por el puente.
    const mundo = mundoReal();
    const servidores = servidoresCodex(agente, p);
    let puente: Puente;
    try {
      puente = await abrirPuente(servidores, { base: rutas.runtime, env: { NEXOS_PEDIDO: idPedido ?? "panel" } });
    } catch (e) {
      emitir({ tipo: "error", mensaje: `NO SE PUDO: no se abrió el puente de las herramientas (${String((e as Error).message ?? e)}).`, causa: "otro" });
      return;
    }
    const comunes = [
      // Sin --dangerously-bypass-approvals-and-sandbox (auditoría del 9-dic, C1): acceso completo, sin preguntas (exec no
      // puede preguntar), y con lo que Codex frena por su cuenta con approval_policy "never" (las órdenes que marca como
      // peligrosas quedan prohibidas). Los frenos de NexOS van por el gancho administrado de /etc/codex/requirements.toml.
      "--json", "--skip-git-repo-check", "--sandbox", "danger-full-access", "-c", 'approval_policy="never"', "-c", "features.hooks=true",
      // nexos, el eco del agente y sus conectores (control de apps, 13.2; solo los del agente, C4); con la jaula, por el puente.
      ...argsMcpCodex(porElPuente(servidores, socketAdentro(mundo))), "-c", "mcp_servers.nexos.tool_timeout_sec=1800",
      // El modelo elegido (elegir-modelo, 4.2): `codex exec` y `codex exec resume` aceptan -m. Sin elegir, nada.
      ...(modelo ? ["-m", modelo] : []),
      ...skillsCodex(p),
    ];
    const args = sesion ? ["exec", "resume", ...comunes, sesion, texto] : ["exec", ...comunes, "-C", rutas.agente, texto];

    let ultimoMensaje = "";
    let huboError = false;
    const abiertos = new Set<string>();
    asegurarConfigCodex();
    const j = enJaula("codex", args, { motor: "codex", cwd: rutas.agente, tokenMotor: archivoTokenMotor(), turno: puente.dir }, { ...process.env, NEXOS_PEDIDO: idPedido ?? "panel" }, mundo);
    if (!j) { puente.cerrar(); emitir({ tipo: "error", mensaje: SIN_BWRAP, causa: "otro" }); return; }
    const { hijo, terminado } = lanzarJsonl(j.cmd, j.args, { cwd: rutas.agente, env: j.env }, (o) => {
      const tipo = String(o.type ?? "");
      const item = (o.item ?? {}) as Record<string, unknown>;
      const itipo = String(item.type ?? "");
      const id = String(item.id ?? "");
      if (tipo === "thread.started" && typeof o.thread_id === "string") emitir({ tipo: "sesion", id: o.thread_id });
      else if (tipo === "item.started" || (tipo === "item.completed" && !abiertos.has(id) && itipo !== "agent_message" && itipo !== "reasoning")) {
        if (itipo === "command_execution") {
          const cmd = String(item.command ?? "");
          abiertos.add(id);
          emitir({ tipo: "paso_inicio", id, herramienta: "command_execution", clase: "comando", titulo: tituloPaso("command_execution", { command: cmd }), entrada: cmd });
        } else if (itipo === "mcp_tool_call") {
          const nombre = String(item.tool ?? "mcp");
          const argsH = (item.arguments ?? {}) as Record<string, unknown>;
          abiertos.add(id);
          emitir({ tipo: "paso_inicio", id, herramienta: nombre, clase: clasePaso(nombre), titulo: tituloPaso(nombre, argsH), entrada: JSON.stringify(argsH, null, 2) });
        } else if (itipo === "file_change") {
          const cambios = (item.changes ?? []) as Array<{ path?: string; kind?: string }>;
          abiertos.add(id);
          emitir({ tipo: "paso_inicio", id, herramienta: "file_change", clase: "archivo", titulo: cambios.length === 1 ? `Editando ${String(cambios[0].path ?? "").split("/").pop()}` : "Cambiando archivos", entrada: cambios.map((c) => `${c.kind ?? ""} ${c.path ?? ""}`).join("\n") });
        } else if (itipo === "web_search") {
          abiertos.add(id);
          emitir({ tipo: "paso_inicio", id, herramienta: "web_search", clase: "busqueda", titulo: tituloPaso("web_search", { query: item.query }), entrada: String(item.query ?? "") });
        }
      }
      if (tipo === "item.completed") {
        if (itipo === "agent_message") {
          ultimoMensaje = String(item.text ?? "");
          emitir({ tipo: "texto", texto: ultimoMensaje + "\n" });
        } else if (abiertos.has(id)) {
          abiertos.delete(id);
          let salida = "";
          let ok = item.status !== "failed";
          if (itipo === "command_execution") {
            salida = `código de salida ${String(item.exit_code ?? "?")}\n${String(item.aggregated_output ?? "")}`;
            ok = ok && (item.exit_code === undefined || item.exit_code === 0);
          } else if (itipo === "mcp_tool_call") {
            salida = item.error ? `Error: ${JSON.stringify(item.error)}` : textoMcp(item.result);
            ok = ok && !item.error;
          } else salida = JSON.stringify(item, null, 2);
          emitir({ tipo: "paso_fin", id, ok, salida: cortar(salida, 20_000), captura: RE_CAPTURA.exec(salida)?.[1] });
        }
      } else if (tipo === "turn.failed") {
        huboError = true;
        const m = String((o.error as { message?: string } | undefined)?.message ?? "Codex falló");
        emitir({ tipo: "error", mensaje: m, causa: causa(m) });
      } else if (tipo === "error") {
        const m = String(o.message ?? "error de Codex");
        // Codex manda avisos de reconexión como "error"; solo cuenta si no sigue.
        if (!/reconnecting|retrying/i.test(m)) { huboError = true; emitir({ tipo: "error", mensaje: m, causa: causa(m) }); }
      }
    }, () => { /* líneas sueltas */ });

    const parar = () => pararGrupo(hijo as ChildProcess);
    señal.addEventListener("abort", parar, { once: true });
    const { codigo, stderr } = await terminado.finally(() => puente.cerrar());
    señal.removeEventListener("abort", parar);
    for (const id of abiertos) emitir({ tipo: "paso_fin", id, ok: false, salida: señal.aborted ? "Parado por el usuario." : "Sin resultado." });
    if (señal.aborted) return;
    if (!huboError && ultimoMensaje) emitir({ tipo: "final", texto: ultimoMensaje });
    else if (!huboError) {
      const m = stderr.trim() || `codex terminó con código ${codigo}`;
      emitir({ tipo: "error", mensaje: cortar(m, 1500), causa: causa(m) });
    }
    cache = null;
  },
};
