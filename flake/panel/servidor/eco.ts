// Memoria común con el núcleo eco (docs/ecosistema-memoria-comun-spec.md, secciones 3.2, 3.3 y 4).
// El panel es el único que lanza los motores; el núcleo es el único dueño de la memoria. Acá el panel:
//  - antes de cada pedido arma el contexto: el relevo si cambió el motor (`eco relevo armar`) y los punteros del cerebro
//    (`eco buscar --pista`), con topes de tiempo: si no llegan, el pedido sale igual;
//  - después de cada pedido anota el turno (`eco relevo turno`), sea cual sea el motor;
//  - le da a cada motor el servidor MCP "eco" que escribió `generar` (perfiles/nexo.mcp.json).
import { spawn } from "node:child_process";
import { correr } from "./util.ts";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, unlinkSync, openSync, fstatSync, readSync, closeSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { bloque as bloqueMaquina } from "./maquina.ts";
import { REINICIAR_EN } from "./puerta-nucleo.ts";
export { REINICIAR_EN };

export const RAIZ = process.env.ECO_RAIZ ?? `/var/lib/nexos/eco/${userInfo().username}`;
// Agentes "a pedido" (núcleo, pedido 6): sin proceso vivo por agente; el panel marca cada turno. Lo heredan los motores y
// el servidor MCP "eco" que lanzan.
process.env.ECO_SESIONES ??= "apedido";
export const AGENTE = "nexo";
const ECO = process.env.NEXOS_ECO_BIN ?? "/run/current-system/sw/bin/eco";
// Recordatorio automático: la spec pide 150 ms; arrancar Python ya se lleva ~80 ms en el equipo de prueba. Tope a medir.
const TOPE_PISTA_MS = Number(process.env.NEXOS_TOPE_PISTA_MS ?? 400);
const TOPE_RELEVO_MS = 2_000;

export function ecoListo(): boolean {
  return existsSync(join(RAIZ, "config.json")) && existsSync(ECO);
}

function eco(args: string[], entrada: string, topeMs: number, agente: string | null = AGENTE): Promise<{ codigo: number; salida: string }> {
  return new Promise((ok) => {
    let salida = "";
    let listo = false;
    const fin = (codigo: number) => { if (!listo) { listo = true; ok({ codigo, salida }); } };
    const env: Record<string, string | undefined> = { ...process.env, ECO_RAIZ: RAIZ, ECO_SIN_NOTIFICACIONES: "1", PYTHONDONTWRITEBYTECODE: "1" };
    if (agente) env.ECO_AGENTE = agente; else delete env.ECO_AGENTE; // las órdenes de la cola son del lanzador, no de un agente
    const h = spawn(ECO, args, {
      env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    const reloj = setTimeout(() => { h.kill("SIGKILL"); fin(124); }, topeMs);
    h.stdout.on("data", (d: Buffer) => { salida += d.toString(); });
    h.on("error", () => { clearTimeout(reloj); fin(127); });
    h.on("close", (c) => { clearTimeout(reloj); fin(c ?? 1); });
    h.stdin.end(entrada);
  });
}

/** El bloque [máquina] del último contexto armado para cada agente (lo guarda el historial del pedido: criterio 12). */
export const maquinaDada = new Map<string, string>();

/** Lo que va delante del pedido: el relevo (si el motor cambió), los punteros del cerebro y, solo para el coordinador, el
 *  bloque [máquina] con lo que pasó en el equipo desde su último turno (conciencia de la máquina, 2.3). "" si no hay
 *  nada o no llegó. */
export async function contexto(motor: string, pedido: string, agente = AGENTE): Promise<string> {
  // El bloque son lecturas de archivos chicos (sin proceso): no suma al tope de tiempo de los otros dos.
  const maquina = bloqueMaquina(agente, motor);
  maquinaDada.set(agente, maquina);
  if (!ecoListo()) return maquina;
  const [relevo, pista] = await Promise.all([
    eco(["relevo", "armar", agente, motor], "", TOPE_RELEVO_MS, agente),
    eco(["buscar", "--pista"], JSON.stringify({ prompt: pedido }), TOPE_PISTA_MS, agente),
  ]);
  const partes = [relevo, pista].filter((r) => r.codigo === 0 && r.salida.trim()).map((r) => r.salida.trim());
  // El modelo local procesa cada ficha a ~20 por segundo en el equipo de prueba: le van 2 punteros cortos en vez de 4 largos.
  // El renglón [equipo] que el núcleo pone primero en la pista del coordinador queda siempre.
  if (motor === "local" && pista.codigo === 0 && pista.salida.trim()) {
    const [cabeza, ...lineas] = pista.salida.trim().split("\n");
    const equipo = lineas.filter((l) => l.startsWith("[equipo]"));
    const punteros = lineas.filter((l) => !l.startsWith("[equipo]")).slice(0, 2);
    partes[partes.length - 1] = [cabeza, ...equipo, ...punteros].map((l) => (l.length > 160 ? l.slice(0, 159) + "…" : l)).join("\n");
  }
  if (maquina) partes.push(maquina);
  return partes.join("\n\n");
}

export type CanalTurno = "isla" | "telegram" | "app" | "agente" | "voz" | "terminal";
export type EstadoTurno = "hecho" | "fallo" | "pide_permiso" | "ahora_no" | "cancelado";
/** Un pedido para el hilo del agente en el núcleo (formato de `eco relevo turno`, rama conversaciones del núcleo): respuesta
 *  vacía si no terminó "hecho"; si el mismo pedido cambia de estado, otra línea con el mismo id. Un núcleo viejo ignora
 *  los campos nuevos. */
/** maquina: el turno se contestó con la bitácora (núcleo a119913, A2): va a la fuente "maquina", no al buscador común. */
export type Turno = { pedido: string; respuesta: string; pasos?: string[]; canal?: CanalTurno; estado?: EstadoTurno; id?: string; error?: string; inicio?: number; maquina?: true };

/** Cada pedido queda en el hilo del agente (registro/turnos y, si terminó "hecho", conversaciones): una sola verdad para el
 *  historial de la app. No demora nada. Si el núcleo no lo anota (ocupado o caído), un segundo intento a los 3 s; si
 *  tampoco, queda dicho en el registro del panel (conciencia de la máquina, 1.5.4). */
export function anotarTurno(motor: string, t: Turno, agente = AGENTE): void {
  if (!ecoListo() || !t.pedido.trim()) return;
  const datos = JSON.stringify({ ...t, pasos: (t.pasos ?? []).slice(0, 20) });
  void eco(["relevo", "turno", agente, motor], datos, 15_000, agente).then(async (r) => {
    if (r.codigo === 0) return;
    await new Promise((ok) => setTimeout(ok, 3000));
    const r2 = await eco(["relevo", "turno", agente, motor], datos, 30_000, agente);
    if (r2.codigo !== 0) console.error(`memoria común: el turno de ${agente} no se pudo anotar (eco relevo turno: ${r.codigo} y ${r2.codigo})`);
  });
}

/** Cada pedido como lo anotó el núcleo en registro/turnos/<agente>.jsonl (anotarTurno): el id con que la app Agentes abre
 *  la conversación (#/conversaciones/<id>: "<agente>-<n del primer turno>", como lo arma comun/historial.py) y su estado
 *  (el de la última línea con ese id: hecho, fallo, pide_permiso, ahora_no o cancelado), el mismo que muestra la app.
 *  Lee solo la cola de cada archivo: las últimas conversaciones están al final. Un pedido que el núcleo no anotó (o sin
 *  núcleo) no está en el resultado: la isla abre la lista y muestra el estado del panel. */
export function deTurnos(pedidos: Array<{ id: string; agente: string }>, cola = 512 * 1024): Map<string, { conversacion: string; estado: string }> {
  const res = new Map<string, { conversacion: string; estado: string }>();
  const porAgente = new Map<string, Set<string>>();
  for (const p of pedidos) {
    if (!/^[a-z0-9][a-z0-9-]{0,24}$/.test(p.agente)) continue;
    if (!porAgente.has(p.agente)) porAgente.set(p.agente, new Set());
    porAgente.get(p.agente)!.add(p.id);
  }
  for (const [agente, ids] of porAgente) {
    let texto = "";
    let cortado = false;
    try {
      const fd = openSync(join(RAIZ, "registro", "turnos", `${agente}.jsonl`), "r");
      try {
        const tam = fstatSync(fd).size, n = Math.min(tam, cola);
        const b = Buffer.alloc(n);
        readSync(fd, b, 0, n, tam - n);
        texto = b.toString("utf8");
        cortado = n < tam;
      } finally { closeSync(fd); }
    } catch { continue; }
    const lineas = texto.split("\n");
    if (cortado) lineas.shift();   // la primera puede estar cortada a la mitad
    for (const l of lineas) {
      if (!l.includes('"id"')) continue;
      try {
        const d = JSON.parse(l) as { n?: unknown; id?: unknown; estado?: unknown };
        if (typeof d.n !== "number" || typeof d.id !== "string" || !ids.has(d.id)) continue;
        const estado = typeof d.estado === "string" ? d.estado : "hecho";
        const ya = res.get(d.id);
        res.set(d.id, { conversacion: ya?.conversacion ?? `${agente}-${d.n}`, estado });
      } catch { /* línea rota */ }
    }
  }
  return res;
}

// ---------- Cola entre agentes (a2a, criterio 10; núcleo con "entrega": "cola", pedido 9) ----------

export type MensajeCola = { id: number; de: string; para: string; mensaje: string; texto?: string; respuesta_a?: string | number | null; desde: number };

/** Los mensajes pendientes de un agente, en orden de llegada (`eco decir --cola`, orden del lanzador). */
export async function colaDe(agente: string): Promise<MensajeCola[]> {
  const r = await eco(["decir", "--cola", agente, "--json"], "", 10_000, null);
  if (r.codigo !== 0) return [];
  try { return JSON.parse(r.salida) as MensajeCola[]; } catch { return []; }
}

export async function marcarEntregado(agente: string, id: number): Promise<boolean> {
  return (await eco(["decir", "--entregado", agente, String(id)], "", 10_000, null)).codigo === 0;
}

/** Los agentes del equipo con su función (de config.json de la raíz). */
export function agentes(): Array<{ nombre: string; funcion: string; rol: string }> {
  try { return (JSON.parse(readFileSync(join(RAIZ, "config.json"), "utf8")).agentes ?? []) as Array<{ nombre: string; funcion: string; rol: string }>; } catch { return []; }
}

/** El nombre para mostrar de un agente ("nexo" -> "Nexo"): el de su identidad en config.json, o el id con mayúscula. */
export function nombreVisible(id: string): string {
  const a = (agentes() as unknown as Array<Record<string, unknown>>).find((x) => x?.nombre === id);
  const v = (a?.identidad as { nombre_visible?: unknown } | undefined)?.nombre_visible;
  return typeof v === "string" && v.trim() ? v.trim().replace(/[\u0000-\u001f]/g, " ").slice(0, 40) : id.charAt(0).toUpperCase() + id.slice(1);
}

/** Turno de un agente a pedido (eco turno empezar|terminar): el mapa del equipo lo muestra "trabajando" y, si el panel
 *  muere a mitad, el núcleo lo suelta solo por el pid o a los 60 minutos. Devuelve false si el agente está en pausa. */
export async function turno(accion: "empezar" | "terminar", agente: string, dueno?: { canal: "isla" | "voz"; id: string; pedido: string }): Promise<boolean> {
  if (!ecoListo()) return true;
  // Pedido del dueño (núcleo, pedido 7): el código marca el origen; con él, el coordinador crea, edita o duplica agentes
  // directo y las ampliaciones de permisos van con aviso y Deshacer. Sin origen (un mensaje de otro agente), borrador.
  const origen = dueno ? ["--dueno", dueno.canal, "--id", dueno.id, "--pedido", dueno.pedido.replace(/\s+/g, " ").slice(0, 80)] : [];
  const args = accion === "empezar" ? ["turno", "empezar", agente, "--pid", String(process.pid), ...origen] : ["turno", "terminar", agente];
  return (await eco(args, "", 10_000, null)).codigo === 0;
}

/** Después de cada pedido: el índice por palabras al día (eco buscar --indexar; sin embeddings si la búsqueda por
 *  significado está apagada). Probado en la laptop: lo que un pedido anotaba no aparecía en buscar_en_el_cerebro del
 *  pedido siguiente hasta reindexar (el MCP busca sobre el índice que hay). */
export function reindexar(): void {
  if (!ecoListo()) return;
  void eco(["buscar", "--indexar", "--tanda", "1"], "", 120_000, null);
}

// ---------- API del núcleo con la sesión del dueño (núcleo, pedido 8): "Crear" un borrador desde la isla ----------
// El servicio corre a pedido (nexos-agentes-servicio) y se apaga solo. La llave del dueño vive en credenciales/ (700); el
// núcleo guarda solo su huella. Un pedido sin Origin y con la llave entra (API.md, sección 1).

// Sin bloquear al panel (auditoría final, B6): arrancar el servicio o guardar la huella de la llave puede tardar segundos.
async function llaveDueno(): Promise<string> {
  const ruta = join(RAIZ, "credenciales", "llave-dueno");
  if (existsSync(ruta)) return readFileSync(ruta, "utf8").trim();
  const llave = randomBytes(36).toString("base64url");
  const r = await correr(ECO, ["servicio", "iniciar", "--llave-stdin"], { entrada: llave, env: { ...process.env, ECO_RAIZ: RAIZ, ECO_AGENTE: "" }, timeoutMs: 30_000 });
  if (r.codigo !== 0) throw new Error("no se pudo guardar la huella de la llave del dueño");
  writeFileSync(ruta, llave + "\n", { mode: 0o600, flag: "wx" });
  return llave;
}

/** La unidad del servicio del núcleo (eco.nix): la arranca quien lo necesita y se apaga sola a los 5 min sin uso. */
export const UNIDAD_SERVICIO = "nexos-agentes-servicio.service";

/** El servicio que corre ahora (servicio.json con un pid vivo), o null. */
function servicioVivo(): { pid: number; puerto: number } | null {
  try {
    const d = JSON.parse(readFileSync(join(RAIZ, "servicio.json"), "utf8"));
    const pid = Number(d.pid), puerto = Number(d.puerto);
    if (!Number.isInteger(pid) || pid <= 0 || !puerto) return null;
    process.kill(pid, 0);
    return { pid, puerto };
  } catch { return null; }
}

async function puertoServicio(): Promise<number> {
  let p = servicioVivo()?.puerto ?? 0;
  if (p) return p;
  await correr("systemctl", ["--user", "start", UNIDAD_SERVICIO], { timeoutMs: 15_000 });
  for (let i = 0; i < 100 && !p; i++) { await new Promise((ok) => setTimeout(ok, 100)); p = servicioVivo()?.puerto ?? 0; }
  if (!p) throw new Error(`el sistema de agentes no arrancó; se reinicia en ${REINICIAR_EN}`);
  return p;
}

// ---------- Reiniciar el sistema de agentes (Ajustes de NexOS, sección Sistema) ----------


/** Cómo está el servicio para Ajustes: corriendo, en reposo (arranca solo cuando hace falta) o sin armar todavía. */
export function estadoServicio(): "corriendo" | "reposo" | "sin_crear" {
  if (!existsSync(join(RAIZ, "config.json"))) return "sin_crear";
  return servicioVivo() ? "corriendo" : "reposo";
}

export type DepsReinicio = {
  armado: () => boolean;
  vivo: () => { pid: number } | null;
  systemctl: (args: string[]) => Promise<{ codigo: number; salida: string; error: string }>;
  /** ¿Contesta? (GET /v1/estado con la llave del dueño). */
  contesta: () => Promise<void>;
  esperaMs: number;
  vueltas: number;
};

/** Reinicia el servicio del núcleo y espera a que vuelva y conteste. Lo que hace un pedido en curso del panel (una
 *  instalación) sigue: corre en el panel y en nexos-apply, no en el núcleo. */
export async function reiniciarServicio(o: Partial<DepsReinicio> = {}): Promise<{ ok: boolean; texto: string }> {
  const d: DepsReinicio = {
    armado: () => existsSync(join(RAIZ, "config.json")), vivo: servicioVivo,
    systemctl: async (args) => { const r = await correr("systemctl", args, { timeoutMs: 30_000 }); return { codigo: r.codigo, salida: r.salida, error: r.error }; },
    contesta: async () => { await api("GET", "/v1/estado"); }, esperaMs: 100, vueltas: 150, ...o,
  };
  if (!d.armado()) return { ok: false, texto: "El sistema de agentes todavía no está armado en este equipo: se arma solo al iniciar la sesión." };
  const antes = d.vivo()?.pid ?? 0;
  const r = await d.systemctl(["--user", "restart", UNIDAD_SERVICIO]);
  if (r.codigo !== 0) return { ok: false, texto: `No se pudo reiniciar: ${(r.error || r.salida).replace(/\s+/g, " ").trim().slice(0, 160) || `systemctl terminó con ${r.codigo}`}.` };
  let ahora = d.vivo();
  for (let i = 0; i < d.vueltas && (!ahora || ahora.pid === antes); i++) { await new Promise((ok) => setTimeout(ok, d.esperaMs)); ahora = d.vivo(); }
  if (!ahora || ahora.pid === antes) return { ok: false, texto: "Se pidió el reinicio pero el sistema de agentes no volvió a arrancar. Prueba de nuevo en un minuto." };
  try { await d.contesta(); } catch (e) { return { ok: false, texto: `Volvió a arrancar pero todavía no contesta (${String((e as Error)?.message ?? e).slice(0, 120)}). Prueba de nuevo en un minuto.` }; }
  return { ok: true, texto: "Listo: el sistema de agentes se reinició y contesta." };
}

async function api(metodo: string, ruta: string, cuerpo?: unknown): Promise<Record<string, unknown>> {
  const llave = await llaveDueno();
  const puerto = await puertoServicio();
  const r = await fetch(`http://127.0.0.1:${puerto}${ruta}`, {
    method: metodo, headers: { Authorization: `Bearer ${llave}`, "Content-Type": "application/json" },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo), signal: AbortSignal.timeout(120_000),
  });
  const d = (await r.json().catch(() => ({}))) as Record<string, unknown>;
  if (!r.ok) throw new Error(String(d.error ?? `HTTP ${r.status}`));
  return d;
}

/** C3: con la respuesta de la isla a una solicitud, se le avisa al núcleo (no aprueba nada: el núcleo pregunta por el
 *  socket del panel y solo con el sí ejecuta). */
export async function avisarSolicitud(id: string): Promise<void> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(id)) throw new Error("solicitud inválida");
  await api("POST", `/v1/solicitudes/${encodeURIComponent(id)}/aviso`, {});
}

// ---------- C3 completa: instalar, quitar, prender y apagar por el núcleo (una sola puerta, un solo registro) ----------

/** El texto para la persona cuando el núcleo no contesta (dónde reiniciarlo: REINICIAR_EN). */
export const NUCLEO_NO_RESPONDE = "el sistema de agentes no responde";

export type PedidoCapacidades = {
  accion: "instalar" | "quitar" | "prender" | "apagar" | "actualizar"; capacidades: string[]; programa?: string;
  pide: string; motivo?: string;
};

/** Pide el cambio con la misma ruta que la app Agentes (POST /v1/capacidades/solicitudes, con la llave del dueño): el
 *  núcleo deja la solicitud y la isla muestra su tarjeta. Todavía no cambia nada. */
export async function pedirCambioDeCapacidades(p: PedidoCapacidades): Promise<{ ok: true; solicitud: string } | { ok: false; motivo: string; noResponde?: true }> {
  let puerto: number;
  try { puerto = await puertoServicio(); } catch { return { ok: false, motivo: NUCLEO_NO_RESPONDE, noResponde: true }; }
  let r: Response;
  try {
    r = await fetch(`http://127.0.0.1:${puerto}/v1/capacidades/solicitudes`, {
      method: "POST", headers: { Authorization: `Bearer ${await llaveDueno()}`, "Content-Type": "application/json" },
      body: JSON.stringify(p), signal: AbortSignal.timeout(60_000),
    });
  } catch { return { ok: false, motivo: NUCLEO_NO_RESPONDE, noResponde: true }; }
  const d = (await r.json().catch(() => ({}))) as { solicitud?: { id?: unknown }; error?: unknown };
  const id = String(d.solicitud?.id ?? "");
  if (r.status === 202 && /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(id)) return { ok: true, solicitud: id };
  return { ok: false, motivo: String(d.error ?? `el sistema de agentes respondió ${r.status}`).slice(0, 300) };
}

/** El estado de una solicitud (esperando, aplicando, en_curso, aplicada, rechazada, descartada, vencida, fallo, no_empezo)
 *  y su huella, o null si no se pudo saber. "no_existe": el núcleo no la tiene (404). */
export async function estadoSolicitud(id: string): Promise<{ estado: string; huella?: string; motivo?: string } | null> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(id)) return null;
  try {
    const d = await api("GET", `/v1/solicitudes/${encodeURIComponent(id)}`);
    return { estado: String(d.estado ?? ""), ...(typeof d.huella === "string" ? { huella: d.huella } : {}), ...(d.motivo ? { motivo: String(d.motivo).slice(0, 300) } : {}) };
  } catch (e) { return /\b404\b|no existe/i.test(String((e as Error)?.message ?? e)) ? { estado: "no_existe" } : null; }
}

/** "Crear" desde la isla: arma el plan de la propuesta, lo aprueba con la llave del dueño y lo aplica. Con la verificación
 *  por retorno (C3), aprobar deja una solicitud: la confirma la persona en su tarjeta y el núcleo la aplica. */
export async function crearDesdeBorrador(propuesta: string): Promise<string> {
  if (!/^pr-[0-9a-f]{12}$/.test(propuesta)) throw new Error("propuesta inválida");
  let plan: { huella?: string; aprobado?: boolean } | undefined;
  try {
    plan = (await api("POST", "/v1/plan", { propuesta })).plan as typeof plan;
  } catch {
    // La propuesta ya pasó a plan (por ejemplo, un aplicar que falló antes): se sigue con el plan vigente.
    plan = (await api("GET", "/v1/plan")) as typeof plan;
  }
  if (!plan?.aprobado) {
    const r = await api("POST", "/v1/plan/aprobar", { huella: String(plan?.huella ?? "") });
    if (r.solicitud) return "Confírmalo en la tarjeta que aparece en la isla.";
  }
  await api("POST", "/v1/plan/aplicar", {});
  return "Listo: aplicado.";
}

/** registro/ocupado: mientras exista, la indexación en tandas del núcleo no corre (no compite con un pedido). */
export function marcarOcupado(si: boolean): void {
  if (!ecoListo()) return;
  const f = join(RAIZ, "registro", "ocupado");
  try { if (si) writeFileSync(f, String(Date.now())); else if (existsSync(f)) unlinkSync(f); } catch { /* sin raíz escribible */ }
}

/** El servidor MCP "eco" del agente, como lo escribió `generar` (comando, argumentos y entorno). */
export function mcpEco(agente = AGENTE): { command: string; args: string[]; env: Record<string, string> } | null {
  if (!ecoListo()) return null;
  try {
    const d = JSON.parse(readFileSync(join(RAIZ, "perfiles", `${agente}.mcp.json`), "utf8")) as { mcpServers?: { eco?: { command: string; args: string[]; env: Record<string, string> } } };
    return d.mcpServers?.eco ?? null;
  } catch { return null; }
}

/** Una línea para las instrucciones de los motores de la nube (la del local va en su prompt). */
export const INSTRUCCION_ECO =
  "Tienes memoria común con el servidor MCP eco, la misma con cualquier motor: antes de afirmar algo de antes, búscalo " +
  "(buscar_en_el_cerebro); lo que se decide o aprende, anótalo (anotar); el estado de hoy está en estado. " +
  "Los renglones [cerebro] y [máquina] y el bloque de relevo que pueden venir antes del pedido los puso el sistema.";

/** Cliente MCP mínimo (stdio, JSON-RPC por líneas) para el motor local, que no habla MCP por sí mismo: un proceso
 *  `eco mcp` por pedido, que termina con el pedido (costo 0 fuera del turno; spec, sección 9). */
export class ClienteEco {
  private hijo: ReturnType<typeof spawn> | null = null;
  private resto = "";
  private n = 0;
  private espera = new Map<number, (r: { result?: { content?: Array<{ text?: string }>; isError?: boolean }; error?: { message?: string } }) => void>();

  private agente: string;
  constructor(agente = AGENTE) { this.agente = agente; }

  async abrir(): Promise<boolean> {
    const m = mcpEco(this.agente);
    if (!m) return false;
    const h = spawn(m.command, m.args, { env: { ...process.env, ...m.env, ECO_SIN_NOTIFICACIONES: "1", PYTHONDONTWRITEBYTECODE: "1" }, stdio: ["pipe", "pipe", "ignore"] });
    this.hijo = h;
    h.stdout!.on("data", (d: Buffer) => {
      this.resto += d.toString();
      const lineas = this.resto.split("\n");
      this.resto = lineas.pop() ?? "";
      for (const l of lineas) {
        try { const r = JSON.parse(l); const f = this.espera.get(r.id); if (f) { this.espera.delete(r.id); f(r); } } catch { /* línea que no es JSON */ }
      }
    });
    h.on("close", () => { for (const f of this.espera.values()) f({ error: { message: "el servidor eco terminó" } }); this.espera.clear(); });
    const ini = await this.pedir("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "nexos-local", version: "1" } }, 10_000);
    if (ini.error) return false;
    h.stdin!.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    return true;
  }

  private pedir(method: string, params: unknown, topeMs: number): Promise<{ result?: { content?: Array<{ text?: string }>; isError?: boolean }; error?: { message?: string } }> {
    return new Promise((ok) => {
      if (!this.hijo) { ok({ error: { message: "sin servidor eco" } }); return; }
      const id = ++this.n;
      const reloj = setTimeout(() => { this.espera.delete(id); ok({ error: { message: "el servidor eco no respondió a tiempo" } }); }, topeMs);
      this.espera.set(id, (r) => { clearTimeout(reloj); ok(r); });
      this.hijo.stdin!.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }

  async llamar(nombre: string, args: Record<string, unknown>): Promise<{ ok: boolean; texto: string }> {
    const r = await this.pedir("tools/call", { name: nombre, arguments: args }, 30_000);
    if (r.error) return { ok: false, texto: r.error.message ?? "error del servidor eco" };
    const texto = (r.result?.content ?? []).map((c) => c.text ?? "").join("\n");
    return { ok: !r.result?.isError, texto };
  }

  cerrar(): void {
    try { this.hijo?.stdin?.end(); this.hijo?.kill(); } catch { /* ya terminó */ }
    this.hijo = null;
  }
}

/** Para el coordinador con el modelo local: crear un agente con lo mínimo (el núcleo arma la ficha completa). Con un
 *  pedido del dueño se crea directo; si no, queda un borrador que el dueño confirma en la isla (pedido 7 del núcleo). */
export const CREAR_AGENTE_LOCAL = { type: "function", function: { name: "crear_agente", description: "Crea un agente nuevo en el equipo: nombre corto en minúsculas (por ejemplo finanzas) y su función en una frase.",
  parameters: { type: "object", properties: { nombre: { type: "string" }, funcion: { type: "string" } }, required: ["nombre", "funcion"] } } };

/** a2a para el Local (criterio 10). Probado en la laptop: sin esta herramienta, "pregúntale al agente investigador…" terminó
 *  en buscar_paquete y "el agente no está instalado". La respuesta vuelve por la cola como un pedido nuevo. */
export const DECIRLE_A_LOCAL = { type: "function", function: { name: "decirle_a", description: "Le escribe a otro agente del equipo. Su respuesta llega sola más tarde: no la esperes.",
  parameters: { type: "object", properties: { agente: { type: "string" }, mensaje: { type: "string" }, respuesta_a: { type: "string" } }, required: ["agente", "mensaje"] } } };

/** Las dos herramientas de memoria que ve el modelo local (pocas a propósito: un modelo de 4B se pierde con muchas). */
export const HERRAMIENTAS_ECO_LOCAL = [
  { type: "function", function: { name: "buscar_en_el_cerebro", description: "Busca en la memoria común (lo anotado antes, con cualquier motor) y en el cerebro.",
    parameters: { type: "object", properties: { consulta: { type: "string" } }, required: ["consulta"] } } },
  { type: "function", function: { name: "anotar", description: "Guarda en la memoria común algo que conviene recordar (un dato, una preferencia, una decisión).",
    parameters: { type: "object", properties: { titulo: { type: "string" }, texto: { type: "string" } }, required: ["titulo", "texto"] } } },
];
