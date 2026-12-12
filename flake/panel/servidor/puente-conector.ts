// nexos-conector <id>: el puente entre un motor (o el panel, para el Local) y un conector del catálogo
// (docs/control-de-apps-spec.md, 13.4, 13.8 y 14). Los cuatro motores lanzan esto en vez del conector:
//   - arranca el conector aislado (bubblewrap, 13.8), con su versión fija;
//   - tools/list: solo las herramientas aprobadas (misma huella que la del catálogo de la versión instalada). Una nueva o
//     con la descripción cambiada no se ofrece hasta que la persona la aprueba (criterio 38) y queda como pendiente;
//   - tools/call: el permiso por herramienta (preguntar siempre o solo lo importante; 14.3), y un aviso que frena cada
//     uso si el conector se marcó como dañino. Lo aplica este código, no el modelo;
//   - anota el último uso, guarda la salida de error del conector y deja su número de proceso para "Detener ahora".
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync, appendFileSync, mkdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline";
import { porId, leerEstado, comandoAislado, entornoConector, abrirRedLocal, estaInstalada, carpetaConectores, pendientesDe } from "./capacidades.ts";
import { homedir } from "node:os";
import type { Entrada, Pendiente } from "./capacidades.ts";
import { rutas, PUERTO } from "./config.ts";

export function huellaHerramienta(nombre: string, descripcion: string | undefined): string {
  return createHash("sha256").update(`${nombre}\n${descripcion ?? ""}`).digest("hex").slice(0, 16);
}

type Herr = { name: string; description?: string };

/** Qué herramientas del conector se ofrecen: las aprobadas con la misma huella. El resto queda pendiente. */
export function filtrarHerramientas(tools: Herr[], aprobadas: Record<string, string>): { ofrecer: Herr[]; pendientes: Pendiente[] } {
  const ofrecer: Herr[] = [];
  const pendientes: Pendiente[] = [];
  for (const t of tools) {
    const h = huellaHerramienta(t.name, t.description);
    if (aprobadas[t.name] === h) ofrecer.push(t);
    else pendientes.push({ nombre: t.name, que: (t.description ?? "").trim().split("\n")[0].slice(0, 200), motivo: aprobadas[t.name] ? "cambiada" : "nueva", huella: h });
  }
  return { ofrecer, pendientes };
}

/** ¿Hay que preguntar antes de esta llamada? Devuelve el texto de la tarjeta, o null. */
export function hayQuePreguntar(e: Entrada, herramienta: string, nivel: "siempre" | "importante" | "apagada" | undefined, danino: string | undefined): { accion: string; detalle: string } | null {
  const h = (e.herramientas ?? []).find((x) => x.nombre === herramienta);
  const que = h?.que ?? herramienta;
  if (danino) return { accion: `${e.nombre}: usar ${herramienta}`, detalle: `AVISO: este conector se marcó como dañino (${danino}). Va a ${que}. ¿Lo uso igual, solo esta vez?` };
  if ((nivel ?? "importante") === "siempre" || h?.importante) return { accion: `${e.nombre}: ${herramienta}`, detalle: `El agente quiere ${que}.` };
  return null;
}

async function confirmarEnPanel(accion: string, detalle: string): Promise<boolean> {
  try {
    const token = readFileSync(rutas.token, "utf8").trim();
    const r = await fetch(`http://127.0.0.1:${PUERTO}/api/interno/confirmar`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Nexos-Token": token },
      body: JSON.stringify({ accion, detalle }), signal: AbortSignal.timeout(11 * 60_000),
    });
    return ((await r.json()) as { permitido?: boolean }).permitido === true;
  } catch { return false; } // si no se puede preguntar, no se hace
}

async function principal(id: string): Promise<number> {
  const e = porId(id);
  const est = leerEstado();
  if (!e || e.tipo !== "conector" || !e.mcp || !estaInstalada(e) || est.conectores[id]?.estado !== "prendido") {
    process.stderr.write(`nexos-conector: ${id} no está instalado y prendido\n`);
    return 1;
  }
  const dir = carpetaConectores();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = join(dir, `${id}.log`);
  try { if (statSync(log).size > 200_000) writeFileSync(log, readFileSync(log).subarray(-100_000)); } catch { /* sin log */ }
  const runtime = join(rutas.runtime, "conectores");
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  const marca = join(runtime, `${id}.${process.pid}`);
  writeFileSync(marca, String(process.pid));
  // Red "local": los puertos declarados llegan por un socket de esta carpeta (afuera), y nada más de la red.
  const red = await abrirRedLocal(e, runtime);
  const c = comandoAislado(e, homedir(), undefined, { redLocal: red?.dir });
  // El entorno del panel no pasa: solo lo básico y lo que declara el catálogo (sin buses, pantalla ni claves).
  const hijo = spawn(c.command, c.args, { env: entornoConector(process.env, c.env), stdio: ["pipe", "pipe", "pipe"] });
  hijo.stderr!.on("data", (d: Buffer) => { try { appendFileSync(log, d); } catch { /* sin disco */ } });
  const aprobadas = est.aprobadas?.[id]?.huellas ?? Object.fromEntries((e.herramientas ?? []).map((h) => [h.nombre, h.huella ?? ""]));
  const listas = new Set<number | string>();
  const aMotor = (m: unknown) => process.stdout.write(JSON.stringify(m) + "\n");
  const fin = (codigo: number) => { try { unlinkSync(marca); } catch { /* ya no está */ } red?.cerrar(); process.exit(codigo); };
  hijo.on("exit", (c2) => fin(c2 ?? 0));
  process.on("SIGTERM", () => { hijo.kill("SIGTERM"); setTimeout(() => fin(0), 1500).unref(); });

  createInterface({ input: hijo.stdout! }).on("line", (l) => {
    let m: { id?: number | string; result?: { tools?: Herr[] } };
    try { m = JSON.parse(l); } catch { process.stdout.write(l + "\n"); return; }
    if (m.id !== undefined && listas.has(m.id) && m.result?.tools) {
      listas.delete(m.id);
      const { ofrecer, pendientes } = filtrarHerramientas(m.result.tools, aprobadas);
      // Las que la persona apagó no se ofrecen a ningún motor (se lee ahora: la orden "permiso" pudo llegar después).
      const suyos = leerEstado().permisos?.[id] ?? {};
      m.result.tools = ofrecer.filter((t) => suyos[t.name] !== "apagada");
      try { writeFileSync(pendientesDe(id), JSON.stringify(pendientes)); } catch { /* sin disco */ }
    }
    aMotor(m);
  });
  createInterface({ input: process.stdin }).on("line", async (l) => {
    let m: { id?: number | string; method?: string; params?: { name?: string } };
    try { m = JSON.parse(l); } catch { hijo.stdin!.write(l + "\n"); return; }
    if (m.method === "tools/list" && m.id !== undefined) listas.add(m.id);
    if (m.method === "tools/call") {
      const herramienta = String(m.params?.name ?? "");
      try { writeFileSync(join(dir, `${id}.uso`), new Date().toISOString()); } catch { /* sin disco */ }
      const e2 = leerEstado();
      if (!(herramienta in aprobadas) || aprobadas[herramienta] === undefined) {
        aMotor({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `NO SE PUDO: ${herramienta} no está aprobada para este conector.` }], isError: true } });
        return;
      }
      if (e2.permisos?.[id]?.[herramienta] === "apagada") {
        aMotor({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `NO SE PUDO: la persona apagó ${herramienta} de ${e.nombre} para todos los agentes. No lo intentes por otra vía; si hace falta, decile que la puede volver a prender en Capacidades de la app Agentes.` }], isError: true } });
        return;
      }
      const pregunta = hayQuePreguntar(e, herramienta, e2.permisos?.[id]?.[herramienta], e2.conectores[id]?.danino ?? e.danino);
      if (pregunta && !(await confirmarEnPanel(pregunta.accion, pregunta.detalle))) {
        aMotor({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: `NO SE PUDO: la persona no permitió ${herramienta}. No lo intentes por otra vía.` }], isError: true } });
        return;
      }
    }
    hijo.stdin!.write(JSON.stringify(m) + "\n");
  }).on("close", () => { hijo.stdin!.end(); setTimeout(() => { hijo.kill("SIGTERM"); fin(0); }, 2000).unref(); });
  return new Promise(() => { /* vive mientras el motor lo use */ });
}

const ORDENES = new Set(["listar", "herramientas", "llamar", "instalar", "prender", "apagar", "quitar"]);

/** nexos-conector <orden> ...: lo mismo que la herramienta `conector`, para el motor Local por `comando` (13.6: sus
 *  herramientas no cambian al instalar un conector). Pasa por el panel, con el pedido en curso: las mismas tarjetas. */
async function orden(args: string[]): Promise<number> {
  const [accion, nombre = "", herramienta = "", datos = ""] = args;
  let texto: string;
  try {
    const token = readFileSync(rutas.token, "utf8").trim();
    const r = await fetch(`http://127.0.0.1:${PUERTO}/api/interno/conector`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Nexos-Token": token },
      body: JSON.stringify({ accion, nombre, herramienta, datos }), signal: AbortSignal.timeout(30 * 60_000),
    });
    texto = ((await r.json()) as { texto?: string }).texto ?? "NO SE PUDO: el panel no respondió.";
  } catch (e) { texto = `NO SE PUDO: el panel no respondió (${String((e as Error).message ?? e)}).`; }
  process.stdout.write(texto + "\n");
  return texto.startsWith("HECHO") ? 0 : 1;
}

if (process.argv[1] && /puente-conector\.ts$/.test(process.argv[1])) {
  const primero = process.argv[2] ?? "";
  if (!primero) { process.stderr.write("uso: nexos-conector <id> | nexos-conector listar | herramientas <id> | llamar <id> <herramienta> '<datos JSON>' | instalar|prender|apagar|quitar <id>\n"); process.exit(2); }
  if (ORDENES.has(primero)) void orden([primero, ...process.argv.slice(3)]).then((c) => process.exit(c));
  else void principal(primero).then((c) => process.exit(c));
}
