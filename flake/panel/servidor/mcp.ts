// Servidor MCP "nexos" por stdio (JSON-RPC 2.0, un mensaje por línea), escrito a mano: initialize, tools/list, tools/call.
// Lo reciben los CLI de los motores (Claude, Codex). Las herramientas son las mismas que usa el motor Local.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { herramientas, vaPorElPanel } from "./herramientas.ts";
import type { Contexto, OpcionesConfirmar, ResultadoHerramienta } from "./herramientas.ts";
import { rutas, PUERTO } from "./config.ts";
import { esCoordinador } from "./maquina.ts";

const disponibles = herramientas.filter((h) => !h.soloLocal);
// El CLI de Claude (nixpkgs) exporta LD_LIBRARY_PATH con una alsa-lib de otra glibc: lo que este MCP lance (apps, el
// navegador) se caería al arrancar. Se quita al empezar (laptop, 9-dic: el navegador no abría con el motor Claude).
delete process.env.LD_LIBRARY_PATH;
delete process.env.LD_PRELOAD;

function enviar(m: unknown): void {
  process.stdout.write(JSON.stringify(m) + "\n");
}

async function confirmarEnPanel(accion: string, detalle: string, opciones: OpcionesConfirmar = {}): Promise<boolean> {
  try {
    const token = readFileSync(rutas.token, "utf8").trim();
    const r = await fetch(`http://127.0.0.1:${PUERTO}/api/interno/confirmar`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Nexos-Token": token },
      body: JSON.stringify({ accion, detalle, si: opciones.si, no: opciones.no, nunca: opciones.nunca }),
      signal: AbortSignal.timeout(11 * 60_000),
    });
    const d = await r.json() as { permitido?: boolean; nunca?: boolean; vencida?: string | boolean };
    if (d.nunca) opciones.alNunca?.();
    if (d.vencida) opciones.alVencer?.(d.vencida === "otro_pedido" ? "otro_pedido" : "tiempo");
    return d.permitido === true;
  } catch (e) {
    process.stderr.write(`nexos-mcp: no se pudo preguntar en el panel: ${String(e)}\n`);
    return false; // Si no se puede preguntar, no se hace.
  }
}

async function achicarPanel(): Promise<void> {
  try {
    const token = readFileSync(rutas.token, "utf8").trim();
    await fetch(`http://127.0.0.1:${PUERTO}/api/interno/achicar`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Nexos-Token": token }, body: "{}", signal: AbortSignal.timeout(5000),
    });
  } catch { /* el panel no responde: se sigue igual */ }
}

const ctx: Contexto = { confirmar: confirmarEnPanel, imagenAlModelo: true, antesDePantalla: achicarPanel };

export const PANEL_NO_RESPONDE = "NO SE PUDO: el panel de NexOS no responde, así que no se puede pedir la confirmación; no se instaló ni se quitó nada. Decíselo a la persona; no lo intentes por otra vía.";
/** M6 de la auditoría final: si el panel se cae o se reinicia con el pedido ya adentro, la instalación puede seguir (el
 *  panel la retoma al volver). No se le dice al agente que no se instaló nada. */
export const NO_SE_SABE = "NO SE SABE si terminó: el panel de NexOS se reinició o dejó de responder con el cambio ya pedido, y el cambio puede seguir solo. Decíle a la persona que lo mire en Capacidades, en la app Agentes; no lo pidas de nuevo ni lo intentes por otra vía.";

/** C3, una sola puerta: lo que cambia lo instalado corre en el panel, donde está la puerta del núcleo (vaPorElPanel). Si el
 *  panel no responde, no se corre acá: NO SE PUDO. Si se corta con el pedido adentro, NO SE SABE. */
export async function enElPanel(nombre: string, args: Record<string, unknown>, puerto = PUERTO): Promise<ResultadoHerramienta> {
  let token: string;
  try { token = readFileSync(rutas.token, "utf8").trim(); } catch { return { ok: false, texto: PANEL_NO_RESPONDE }; }
  let r: Response;
  try {
    r = await fetch(`http://127.0.0.1:${puerto}/api/interno/herramienta`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Nexos-Token": token },
      body: JSON.stringify({ nombre, args }), signal: AbortSignal.timeout(40 * 60_000),
    });
  } catch (e) {
    // Sin conexión (el panel no estaba): no se pidió nada. Cortada después (se reinició a mitad) o vencida: no se sabe.
    const codigo = String((e as { cause?: { code?: string } })?.cause?.code ?? "");
    return { ok: false, texto: /^(ECONNREFUSED|ENOENT|EADDRNOTAVAIL)$/.test(codigo) ? PANEL_NO_RESPONDE : NO_SE_SABE };
  }
  let texto: string;
  try { texto = (await r.text()).trim(); } catch { return { ok: false, texto: NO_SE_SABE }; }
  if (r.status >= 500) return { ok: false, texto: NO_SE_SABE };
  if (!r.ok) return { ok: false, texto: `NO SE PUDO: el panel de NexOS no la aceptó (${r.status}); no se cambió nada.` };
  try { return JSON.parse(texto) as ResultadoHerramienta; } catch { return { ok: false, texto: NO_SE_SABE }; }
}

/** De qué agente es la herramienta (C4): Claude lo pasa en el entorno; Codex, por el pedido en curso. */
async function agenteDelTurno(): Promise<string | undefined> {
  if (process.env.NEXOS_AGENTE) return process.env.NEXOS_AGENTE;
  try {
    const token = readFileSync(rutas.token, "utf8").trim();
    const r = await fetch(`http://127.0.0.1:${PUERTO}/api/interno/agente`, { headers: { "X-Nexos-Token": token }, signal: AbortSignal.timeout(5000) });
    return String(((await r.json()) as { agente?: string }).agente ?? "") || undefined;
  } catch { return undefined; }
}

async function atender(m: { id?: number | string; method?: string; params?: Record<string, unknown> }): Promise<void> {
  const { id, method, params } = m;
  const responder = (result: unknown) => { if (id !== undefined) enviar({ jsonrpc: "2.0", id, result }); };
  const fallar = (code: number, message: string) => { if (id !== undefined) enviar({ jsonrpc: "2.0", id, error: { code, message } }); };
  switch (method) {
    case "initialize":
      responder({
        protocolVersion: typeof params?.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "nexos", version: "1.0.0" },
        instructions: "Herramientas de NexOS: abrir sitios (abrir_url), lo que suena (medios), qué hay abierto (que_hay), el navegador por dentro (navegador), instalar y quitar apps (NixOS, reversible), abrir apps y archivos (abrir_app), los controles de cualquier ventana como texto (app), capacidades y conectores (conector), inventario, volumen, gestos y escucha «Hola Nexo» (apagar o pausar; prender lo confirma la persona), ventanas, mouse, teclado, captura de pantalla y pedir confirmación al usuario. Cada resultado empieza con HECHO: o NO SE PUDO: y el dato comprobado: solo decí que algo está hecho si dio HECHO.",
      });
      return;
    case "ping":
      responder({});
      return;
    case "tools/list": {
      // que_paso (lo que hace la persona en el equipo) es solo del coordinador: a los demás ni se les lista (criterio 19).
      // Sin saber de quién es el turno, tampoco.
      const agente = await agenteDelTurno();
      const deEste = disponibles.filter((h) => !h.soloCoordinador || esCoordinador(agente));
      responder({ tools: deEste.map((h) => ({ name: h.nombre, description: h.descripcion, inputSchema: h.parametros })) });
      return;
    }
    case "tools/call": {
      const nombre = String(params?.name ?? "");
      const agente = await agenteDelTurno();
      const h = disponibles.find((x) => x.nombre === nombre && (!x.soloCoordinador || esCoordinador(agente)));
      if (!h) { fallar(-32602, `herramienta desconocida: ${nombre}`); return; }
      try {
        const args = (params?.arguments ?? {}) as Record<string, unknown>;
        const r = vaPorElPanel(h.nombre, args) ? await enElPanel(h.nombre, args) : await h.ejecutar(args, { ...ctx, agente });
        const content: unknown[] = [{ type: "text", text: r.texto }];
        if (r.imagen) content.push({ type: "image", data: r.imagen.base64, mimeType: r.imagen.mime });
        responder({ content, isError: !r.ok });
      } catch (e) {
        responder({ content: [{ type: "text", text: `Error: ${String((e as Error)?.message ?? e)}` }], isError: true });
      }
      return;
    }
    default:
      if (method?.startsWith("notifications/")) return;
      fallar(-32601, `método no soportado: ${method}`);
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (l) => {
  const s = l.trim();
  if (!s) return;
  let m: unknown;
  try { m = JSON.parse(s); } catch { enviar({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "JSON inválido" } }); return; }
  for (const x of Array.isArray(m) ? m : [m]) void atender(x as { id?: number; method?: string; params?: Record<string, unknown> });
});
rl.on("close", () => process.exit(0));
