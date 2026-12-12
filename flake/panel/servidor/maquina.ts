// La conciencia de la máquina del lado del panel (docs/conciencia-de-la-maquina-spec.md, 2.3 y 2.5). El vigía
// (scripts/nexos-vigia.py) anota en <raíz del núcleo>/panel/maquina (un solo lugar: el núcleo la lee y la muestra en la app
// Agentes, donde están también el interruptor y "Borrar lo anotado"); acá se lee para:
//  - el bloque [máquina] delante del pedido, SOLO para el coordinador (Nexo), con una marca por agente para no repetir lo
//    ya dado. Los otros agentes reciben como mucho un renglón [estado del equipo] con lo que los afecta (disco lleno, sin
//    internet), nunca lo que hace la persona;
//  - la herramienta que_paso (y su variante por_que), que también lee el historial de la isla y el registro del equipo;
// El renglón [equipo] (lo que terminaron o esperan los otros agentes) lo da el núcleo en la pista del coordinador
// (`eco buscar --pista`, núcleo a119913): el panel no arma el suyo, que salía dos veces.
// Todo es lectura de archivos locales: sin modelo y sin red. La isla no muestra la bitácora: solo los avisos graves.
import { readFileSync, readdirSync, writeFileSync, renameSync, mkdirSync, statSync, lstatSync, openSync, readSync, closeSync, existsSync, unlinkSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import { rutas } from "./config.ts";
import { RAIZ, AGENTE } from "./eco.ts";
import { normalizar } from "./util.ts";
import { todos as historial } from "./registro.ts";

export const DIR = process.env.NEXOS_VIGIA_DIR ?? (existsSync(RAIZ) ? join(RAIZ, "panel", "maquina") : join(rutas.estado, "maquina"));
/** Lo que ya se le dio a cada agente (del panel, no de la bitácora). */
const MARCAS = join(rutas.estado, "vigia-marcas.json");
const DIA_MS = 86_400_000;
const NOMBRE = /^[a-z0-9][a-z0-9_-]{0,40}$/;

export type Evento = {
  t: number; w?: number; tipo: string; que: string; grav: "info" | "novedad" | "aviso"; n?: number; hasta?: number;
  app?: string; prog?: string; unidad?: string; senal?: string; lineas?: string[]; mem_libre_mb?: number; ventana?: boolean;
  origen?: string; segundos?: number; carpeta?: string; cantidad?: number; resultado?: string; de?: string; pid?: number;
};
export type Pendiente = { clave: string; tipo: string; que: string; grav: string; primera: number; ultima: number; veces: number };

// ---------- Leer ----------

const dos = (n: number) => String(n).padStart(2, "0");
function diaDe(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
}
function hora(t: number, segundos = false): string {
  const d = new Date(t);
  return `${dos(d.getHours())}:${dos(d.getMinutes())}${segundos ? `:${dos(d.getSeconds())}` : ""}`;
}
const MESES = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
function fechaCorta(t: number): string {
  const d = new Date(t);
  return `${d.getDate()}-${MESES[d.getMonth()]}`;
}
/** "hoy 15:20", "ayer 18:10" o "8-dic 09:40". */
function cuando(t: number, ahora = Date.now()): string {
  const hoy = diaDe(ahora);
  if (diaDe(t) === hoy) return hora(t);
  if (diaDe(t) === diaDe(ahora - DIA_MS)) return `ayer ${hora(t)}`;
  return `${fechaCorta(t)} ${hora(t)}`;
}
function hace(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 60) return `hace ${Math.max(1, m)} min`;
  const h = Math.round(m / 60);
  return h < 48 ? `hace ${h} h` : `hace ${Math.round(h / 24)} días`;
}

function lineas(texto: string): Evento[] {
  const res: Evento[] = [];
  for (const l of texto.split("\n")) {
    if (!l.trim()) continue;
    try {
      const e = JSON.parse(l) as Evento;
      if (typeof e?.t === "number" && typeof e.tipo === "string" && typeof e.que === "string") res.push(e);
    } catch { /* una línea cortada a mitad de escritura */ }
  }
  return res;
}

/** Los eventos de la bitácora entre dos momentos (por la hora del evento), en orden. */
export function leerEventos(desde: number, hasta = Date.now(), dir = DIR): Evento[] {
  let nombres: string[] = [];
  try { nombres = readdirSync(dir); } catch { return []; }
  const d0 = diaDe(desde), d1 = diaDe(hasta);
  const res: Evento[] = [];
  for (const n of nombres.sort()) {
    const m = /^(\d{4}-\d{2}-\d{2})\.jsonl(\.gz)?$/.exec(n);
    if (!m || m[1] < d0 || m[1] > d1) continue;
    try {
      const crudo = readFileSync(join(dir, n));
      res.push(...lineas((m[2] ? gunzipSync(crudo) : crudo).toString("utf8")));
    } catch { /* archivo que se está comprimiendo o rotando */ }
  }
  return res.filter((e) => e.t >= desde && e.t <= hasta).sort((a, b) => a.t - b.t);
}

/** Lo escrito después de un momento (por cuándo se escribió: un repaso puede traer eventos con hora vieja). */
function escritosDesde(desde: number, ahora: number, dir = DIR): Evento[] {
  return leerEventos(desde - DIA_MS, ahora, dir).filter((e) => (e.w ?? e.t) > desde);
}

export function pendientes(dir = DIR): Pendiente[] {
  try {
    const d = JSON.parse(readFileSync(join(dir, "pendientes.json"), "utf8")) as { abiertos?: Record<string, Pendiente> };
    return Object.values(d.abiertos ?? {}).filter((p) => p && typeof p.que === "string")
      .sort((a, b) => (a.grav === "aviso" ? 0 : 1) - (b.grav === "aviso" ? 0 : 1) || a.primera - b.primera);
  } catch { return []; }
}

// ---------- Ajustes (los escribe el núcleo desde la app) ----------

/** Un archivo del núcleo en compartido/ (versión 1, sin enlaces, chico) o null. */
function leerCompartido(nombre: string): Record<string, unknown> | null {
  try {
    const f = join(RAIZ, "compartido", nombre);
    const st = lstatSync(f);
    if (st.isSymbolicLink() || !st.isFile() || st.size > 256 * 1024) return null;
    const d = JSON.parse(readFileSync(f, "utf8"));
    return d && typeof d === "object" && d.version === 1 ? d : null;
  } catch { return null; }
}

/** compartido/vigia-ajustes.json: sin archivo (de fábrica) o con uno que no sirve, prendido. */
export function activo(): boolean { return leerCompartido("vigia-ajustes.json")?.activo !== false; }
/** compartido/vigia-ajustes.json, "nombres_archivos": sin el campo (de fábrica), con nombres (auditoría final, M1). */
export function nombresArchivos(): boolean { return leerCompartido("vigia-ajustes.json")?.nombres_archivos !== false; }

/** Lo que le llega al motor del coordinador con el bloque [máquina] (auditoría final, M1): el texto que muestra la app
 *  en "Este equipo". `lugar`: dónde se procesa ese motor (selector, lugarDe). */
export function textoAlMotor(lugar: { texto: string; fuera: boolean }, nombres: boolean): string {
  if (!lugar.fuera) return "Nexo usa un motor de este equipo: lo que anota del equipo no sale de acá.";
  const que = `las apps que abres, lo que se instala, los errores, la red y los aparatos${nombres ? ", y los nombres de los archivos nuevos" : "; de los archivos nuevos, la carpeta, el tipo y el tamaño, sin el nombre"}`;
  return `Con cada pedido a Nexo, un resumen de lo que pasó en el equipo (${que}) sale del equipo: ${lugar.texto.charAt(0).toLowerCase()}${lugar.texto.slice(1)}. La bitácora completa queda en este equipo.`;
}

let alMotorEscrito = "";
/** panel/maquina/al-motor.json para el núcleo ({version, motor, nube, nombres_archivos, texto}, formato de 51). Solo
 *  escribe si cambió. */
export function escribirAlMotor(motor: string, lugar: { texto: string; fuera: boolean }, dir = DIR): void {
  const nombres = nombresArchivos();
  const contenido = JSON.stringify({ version: 1, motor, nube: lugar.fuera, nombres_archivos: nombres, texto: textoAlMotor(lugar, nombres) });
  if (contenido === alMotorEscrito && existsSync(join(dir, "al-motor.json"))) return;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o750 });
    writeFileSync(join(dir, "al-motor.json.tmp"), contenido + "\n", { mode: 0o640 });
    renameSync(join(dir, "al-motor.json.tmp"), join(dir, "al-motor.json"));
    alMotorEscrito = contenido;
  } catch { /* sin la carpeta: la próxima vuelta */ }
}

function archivosDeDias(dir = DIR): string[] {
  try { return readdirSync(dir).filter((n) => /^\d{4}-\d{2}-\d{2}\.jsonl(\.gz)?$/.test(n)).sort(); } catch { return []; }
}

// ---------- Quién es el coordinador ----------

/** El coordinador del equipo (el archivo de capacidades del núcleo, versión 1); sin archivo, el de fábrica. */
export function coordinador(raiz = RAIZ): string {
  try {
    const f = join(raiz, "compartido", "capacidades-asignadas.json");
    if (lstatSync(f).isSymbolicLink()) return AGENTE;
    const d = JSON.parse(readFileSync(f, "utf8")) as { version?: number; coordinador?: string };
    if (d?.version === 1 && typeof d.coordinador === "string" && NOMBRE.test(d.coordinador)) return d.coordinador;
  } catch { /* sin archivo */ }
  return AGENTE;
}

export function esCoordinador(agente: string | undefined): boolean {
  return !!agente && agente === coordinador();
}

// ---------- El bloque de cada turno ----------

type Marca = { t: number; firma: string };
const marcasEnMemoria = new Map<string, Marca>();
const porConfirmar = new Map<string, Marca>();

function leerMarcas(): Record<string, Marca> {
  try { return JSON.parse(readFileSync(MARCAS, "utf8")) as Record<string, Marca>; } catch { return {}; }
}

/** Sin marcas: el próximo turno de cada agente trae lo de las últimas 12 h (las pruebas lo usan para empezar de cero). */
export function olvidarMarcas(): void {
  marcasEnMemoria.clear();
  porConfirmar.clear();
  try { unlinkSync(MARCAS); } catch { /* no había */ }
}

/** Después del turno (el motor recibió el pedido): lo dado no se vuelve a dar. Sin turno, la próxima vez va de nuevo. */
export function confirmarMarca(agente: string): void {
  const m = porConfirmar.get(agente);
  if (!m) return;
  porConfirmar.delete(agente);
  const todas = { ...leerMarcas(), [agente]: m };
  marcasEnMemoria.set(agente, m);
  try {
    mkdirSync(join(MARCAS, ".."), { recursive: true, mode: 0o700 });
    writeFileSync(MARCAS + ".tmp", JSON.stringify(todas), { mode: 0o600 });
    renameSync(MARCAS + ".tmp", MARCAS);
  } catch { /* sin carpeta: la marca queda en memoria */ }
}

const corto = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + "…" : t);

function textoPendiente(p: Pendiente, ahora: number): string {
  return `${p.que} (desde ${cuando(p.primera, ahora)})`;
}

type Item = { t: number; texto: string; prio: number };

/** Lo que entra al bloque de Nexo: novedades y avisos, y algunos resúmenes de lo silencioso. prio: 0 avisos; 1 lo que
 *  cambió el equipo (instalaciones, cierres, servicios, aparatos, disco, batería, lo resuelto); 2 errores sueltos del
 *  registro (más de 2 van juntos en uno, con el último); 3 resúmenes. */
function itemsDesde(evs: Evento[], ahora: number): Item[] {
  const items: Item[] = [];
  const vistos = new Set<string>();
  let suspendida = 0, suspensiones = 0, archivos = 0, tArch = 0, tSusp = 0;
  const carpetasArchivos = new Set<string>();
  const errores: Item[] = [];
  for (const e of evs) {
    if (e.tipo === "suspension" && e.segundos) { suspendida += e.segundos; suspensiones++; tSusp = e.t; continue; }
    if (e.tipo === "archivo") { archivos += e.cantidad ?? 1; tArch = e.t; if (e.carpeta) carpetasArchivos.add(e.carpeta.split("/")[0]); continue; }
    if (e.grav === "info" && !(e.tipo === "vigia" && /no se anotó/.test(e.que))) continue;
    if (e.tipo === "vigia" && !/no se anotó/.test(e.que)) continue;
    const clave = `${e.tipo}|${e.que}`;
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    const veces = e.n && e.n > 1 ? ` ×${e.n}` : "";
    const it = { t: e.t, texto: corto(`${e.que}${veces} (${cuando(e.t, ahora)})`, 110), prio: e.grav === "aviso" ? 0 : e.tipo === "error" ? 2 : 1 };
    if (it.prio === 2) errores.push(it); else items.push(it);
  }
  errores.sort((a, b) => b.t - a.t);
  if (errores.length <= 2) items.push(...errores);
  else items.push({ t: errores[0].t, texto: corto(`${errores.length} errores en el registro del sistema; el último: ${errores[0].texto}`, 140), prio: 2 });
  if (suspensiones) items.push({ t: tSusp, texto: `estuvo suspendida ${duracion(suspendida)}${suspensiones > 1 ? ` en ${suspensiones} veces` : ""}`, prio: 3 });
  if (archivos) items.push({ t: tArch, texto: `${archivos === 1 ? "1 archivo nuevo" : `${archivos} archivos nuevos`} en ${[...carpetasArchivos].join(", ") || "tus carpetas"}`, prio: 3 });
  return items;
}

/** Los que entran en el lugar que hay: primero los avisos, después lo más nuevo; se muestran en orden de hora. */
function elegir(items: Item[], lugar: number): { puestos: Item[]; resto: number } {
  const orden = [...items].sort((a, b) => a.prio - b.prio || b.t - a.t);
  const puestos: Item[] = [];
  let usado = 0;
  for (const it of orden) {
    if (usado + it.texto.length + 2 > lugar) continue;
    puestos.push(it);
    usado += it.texto.length + 2;
  }
  puestos.sort((a, b) => (a.prio === 3 ? 1 : 0) - (b.prio === 3 ? 1 : 0) || a.t - b.t);
  return { puestos, resto: items.length - puestos.length };
}

function duracion(s: number): string {
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${dos(Math.round((s % 3600) / 60))}`;
}

/** El bloque que va delante del pedido. "" si no pasó nada nuevo para ese agente (o el vigía está apagado). Nunca tarda:
 *  son lecturas de archivos chicos; si algo falla, "". */
export function bloque(agente: string, motor: string, ahora = Date.now(), dir = DIR): string {
  try {
    if (!activo()) return "";
    const marca = marcasEnMemoria.get(agente) ?? leerMarcas()[agente];
    const abiertos = pendientes(dir);
    if (!esCoordinador(agente)) {
      // Los demás: solo lo que los afecta (sin internet, disco lleno). Nada de lo que hace la persona.
      const afectan = abiertos.filter((p) => p.tipo === "red" || (p.tipo === "disco" && p.grav === "aviso"));
      const firma = afectan.map((p) => p.clave).sort().join(",");
      porConfirmar.set(agente, { t: ahora, firma });
      if (!afectan.length || firma === marca?.firma) return "";
      return `[estado del equipo] ${afectan.map((p) => textoPendiente(p, ahora)).join("; ")}.`;
    }
    const firma = abiertos.map((p) => p.clave).sort().join(",");
    const desde = marca?.t ?? ahora - 12 * 3_600_000;
    porConfirmar.set(agente, { t: ahora, firma });
    const local = motor === "local";
    const topeTotal = local ? 300 : 600, topeLineas = local ? 3 : 6;
    const salida: string[] = [];
    if (abiertos.length && firma !== (marca?.firma ?? "")) {
      salida.push(corto(`[máquina] Ahora: ${abiertos.slice(0, 4).map((p) => textoPendiente(p, ahora)).join("; ")}.`, local ? 160 : 260));
    }
    const items = itemsDesde(escritosDesde(desde, ahora, dir), ahora);
    if (items.length) {
      const cabeza = `[máquina] Desde tu último turno (${marca ? hace(ahora - desde) : "últimas 12 h"}): `;
      const cola = local ? "" : " Detalle: que_paso.";
      const lugar = topeTotal - salida.join("\n").length - cabeza.length - cola.length - 12 * (topeLineas - salida.length - 1) - 16;
      const { puestos, resto } = elegir(items, lugar);
      let linea = cabeza;
      for (const it of puestos) {
        if (linea.length + it.texto.length > 200 && linea !== cabeza && salida.length + 1 < topeLineas) {
          salida.push(linea.replace(/; $/, "."));
          linea = "[máquina] ";
        }
        linea += `${it.texto}; `;
      }
      if (puestos.length) salida.push(linea.replace(/; $/, resto ? `; y ${resto} más.` : ".") + cola);
    }
    return corto(salida.join("\n"), topeTotal);
  } catch { return ""; }
}

// ---------- que_paso ----------

const ETIQUETA: Record<string, string> = {
  servicio: "servicio", cierre: "cierre", error: "error", memoria: "memoria", suspension: "suspensión", tapa: "tapa", usb: "aparato",
  enchufe: "enchufe", bateria: "batería", disco: "disco", red: "red", app: "app", uso: "uso", archivo: "archivo", instalacion: "instalación",
  sistema: "sistema", vigia: "vigía", pedido: "pedido", equipo: "equipo",
};
const TIPOS: Record<string, string[]> = {
  app: ["app", "uso"], apps: ["app", "uso"], aplicaciones: ["app", "uso"], programas: ["app", "uso"], uso: ["uso"],
  archivo: ["archivo"], archivos: ["archivo"], descargas: ["archivo"],
  aparato: ["usb", "enchufe"], aparatos: ["usb", "enchufe"], usb: ["usb"],
  red: ["red"], internet: ["red"], wifi: ["red"],
  error: ["error", "servicio", "cierre", "memoria"], errores: ["error", "servicio", "cierre", "memoria"], fallas: ["error", "servicio", "cierre", "memoria"],
  cierre: ["cierre"], cierres: ["cierre"], servicio: ["servicio"], servicios: ["servicio"], memoria: ["memoria"],
  instalacion: ["instalacion", "sistema"], instalaciones: ["instalacion", "sistema"], sistema: ["sistema", "instalacion"],
  energia: ["suspension", "tapa", "bateria", "enchufe"], bateria: ["bateria", "enchufe"], suspension: ["suspension", "tapa"], disco: ["disco"],
  pedido: ["pedido"], pedidos: ["pedido"], equipo: ["equipo"], agentes: ["equipo", "pedido"],
};

function inicioDelDia(t: number): number { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }

/** "1h", "30 min", "2 días", "hoy", "ayer", "última hora", "2026-12-10", "2026-12-10 14:00", "14:00". */
export function momento(v: unknown, ahora: number, defecto: number): number {
  const s = normalizar(String(v ?? "")).trim();
  if (!s) return defecto;
  if (/^(hoy|esta (manana|tarde|noche))$/.test(s)) return inicioDelDia(ahora);
  if (s === "ayer") return inicioDelDia(ahora) - DIA_MS;
  if (/^(ahora|ya)$/.test(s)) return ahora;
  if (/^(la )?ultima hora$/.test(s)) return ahora - 3_600_000;
  if (/^(la )?ultima semana$|^semana$/.test(s)) return ahora - 7 * DIA_MS;
  const r = /^(?:(?:las? )?ultim[oa]s? )?(\d+)\s*(m|min|minutos?|h|hs|horas?|d|dias?)$/.exec(s);
  if (r) return ahora - Number(r[1]) * (r[2].startsWith("m") ? 60_000 : r[2].startsWith("h") ? 3_600_000 : DIA_MS);
  const hhmm = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (hhmm) { const d = new Date(ahora); d.setHours(Number(hhmm[1]), Number(hhmm[2]), 0, 0); return d.getTime(); }
  const fecha = /^(\d{4})-(\d{2})-(\d{2})(?:[ t](\d{1,2}):(\d{2}))?/.exec(s);
  if (fecha) return new Date(Number(fecha[1]), Number(fecha[2]) - 1, Number(fecha[3]), Number(fecha[4] ?? 0), Number(fecha[5] ?? 0)).getTime();
  const p = Date.parse(String(v));
  return Number.isFinite(p) ? p : defecto;
}

/** Lo que hizo NexOS en ese rato: los pedidos de la isla y las acciones del equipo de agentes (registro del núcleo). */
function deNexos(desde: number, hasta: number): Evento[] {
  const res: Evento[] = [];
  for (const f of historial()) {
    if (f.creado < desde || f.creado > hasta || String(f.id).startsWith("evento-")) continue;
    if (["en_cola", "preparando", "pensando", "ejecutando", "esperando"].includes(f.estado)) continue;   // el que está corriendo (este mismo)
    const ag = (f as { agente?: string }).agente ?? AGENTE;
    res.push({ t: f.creado, tipo: "pedido", que: `a ${ag}: «${corto(f.texto.replace(/\s+/g, " "), 80)}» → ${f.estado}${f.directo ? " (sin motor)" : ""}`, grav: "info" });
  }
  // acciones.jsonl del núcleo: se lee solo la cola del archivo (crece despacio, pero no tiene tope).
  try {
    const ruta = join(RAIZ, "registro", "acciones.jsonl");
    const tam = statSync(ruta).size;
    const leer = Math.min(tam, 256 * 1024);
    const buf = Buffer.alloc(leer);
    const fd = openSync(ruta, "r");
    try { readSync(fd, buf, 0, leer, tam - leer); } finally { closeSync(fd); }
    for (const l of buf.toString("utf8").split("\n")) {
      try {
        const a = JSON.parse(l) as { t?: number; de?: string; resumen?: string };
        const t = Math.round(Number(a.t) * 1000);
        if (t >= desde && t <= hasta && a.resumen) res.push({ t, tipo: "equipo", que: corto(`${a.de ?? "?"}: ${a.resumen}`, 160), grav: "info" });
      } catch { /* línea cortada */ }
    }
  } catch { /* sin núcleo */ }
  return res;
}

function lineaDe(e: Evento, conDia: boolean): string {
  const t = conDia ? `${fechaCorta(e.t)} ${hora(e.t)}` : hora(e.t);
  const veces = e.n && e.n > 1 ? ` ×${e.n}${e.hasta ? ` (hasta ${hora(e.hasta)})` : ""}` : "";
  const extra = e.tipo === "cierre" && e.ventana ? "; tenía ventana" : "";
  return `${t} ${ETIQUETA[e.tipo] ?? e.tipo}: ${e.que}${veces}${extra}${e.origen ? ` [origen: ${e.origen}]` : ""}`;
}

export type ArgsQuePaso = { desde?: unknown; hasta?: unknown; tipo?: unknown; texto?: unknown; por_que?: unknown };

/** La línea de tiempo de lo que pasó (bitácora del vigía, historial de la isla y registro del equipo), o la evidencia de
 *  un cierre con por_que. Siempre con datos: si no hay nada anotado, lo dice. */
export function quePaso(a: ArgsQuePaso, ahora = Date.now(), dir = DIR): { ok: boolean; texto: string } {
  if (a.por_que !== undefined && String(a.por_que).trim()) return porQue(String(a.por_que), ahora, dir);
  const nombreHasta = normalizar(String(a.hasta ?? "")).trim();
  let desde = momento(a.desde, ahora, ahora - DIA_MS);
  let hasta = momento(a.hasta, ahora, normalizar(String(a.desde ?? "")).trim() === "ayer" ? inicioDelDia(ahora) : ahora);
  if (nombreHasta === "ayer") hasta = inicioDelDia(ahora);
  if (hasta < desde) [desde, hasta] = [hasta, desde];
  const tiposPedidos = String(a.tipo ?? "").split(/[,\s]+/).map((x) => normalizar(x)).filter(Boolean);
  const tipos = new Set(tiposPedidos.flatMap((x) => TIPOS[x] ?? [x]));
  const texto = normalizar(String(a.texto ?? "")).trim();
  let evs = [...leerEventos(desde, hasta, dir), ...deNexos(desde, hasta)].filter((e) => e.tipo !== "vigia" || e.grav !== "info" || /no se anotó|descartaron|se cortó|aviso en la isla/.test(e.que));
  if (tipos.size) evs = evs.filter((e) => tipos.has(e.tipo));
  if (texto) evs = evs.filter((e) => normalizar(`${e.que} ${e.app ?? ""} ${e.prog ?? ""} ${e.unidad ?? ""}`).includes(texto));
  evs.sort((x, y) => x.t - y.t);
  const rango = `entre ${cuando(desde, ahora)} y ${diaDe(hasta) === diaDe(ahora) && ahora - hasta < 60_000 ? "ahora" : cuando(hasta, ahora)}`;
  const notas: string[] = [];
  if (!activo()) notas.push("El vigía está apagado (se prende en la app Agentes, ficha de Nexo, «Lo que sabe del equipo»): lo del equipo no se está anotando.");
  if (!archivosDeDias(dir).length) notas.push("Todavía no hay bitácora del equipo.");
  const abiertos = pendientes(dir);
  const ahoraTxt = abiertos.length ? [`Ahora: ${abiertos.map((p) => textoPendiente(p, ahora)).join("; ")}.`] : [];
  if (!evs.length) {
    return { ok: true, texto: [`HECHO: no hay nada anotado ${rango}${tipos.size ? ` del tipo ${tiposPedidos.join(", ")}` : ""}${texto ? ` con «${a.texto}»` : ""}.`, ...notas, ...ahoraTxt].join("\n") };
  }
  const conDia = diaDe(desde) !== diaDe(hasta);
  const TOPE = 60;
  const mostrar = evs.slice(-TOPE);
  const cabeza = `HECHO: lo que pasó en el equipo ${rango} (${evs.length} ${evs.length === 1 ? "evento" : "eventos"}: bitácora del vigía, historial de la isla y registro del equipo; sin títulos de ventanas ni contenido de archivos).`;
  const antes = evs.length > TOPE ? [`(y ${evs.length - TOPE} anteriores: acota con desde, tipo o texto)`] : [];
  return { ok: true, texto: [cabeza, ...antes, ...mostrar.map((e) => lineaDe(e, conDia)), ...notas, ...ahoraTxt].join("\n") };
}

const SENAL: Record<string, string> = {
  SIGSEGV: "violación de segmento: el programa tocó memoria que no era suya; lo habitual es un error del programa, aunque también puede mandarla otro proceso",
  SIGABRT: "el programa se abortó a sí mismo al detectar un error interno",
  SIGKILL: "lo cerraron a la fuerza (otro proceso o el sistema por falta de memoria)",
  SIGBUS: "error de acceso a memoria o a un archivo que desapareció mientras lo usaba",
  SIGILL: "instrucción inválida (programa dañado o hecho para otro procesador)",
  SIGFPE: "error aritmético (por ejemplo, una división por cero)",
  SIGTRAP: "una trampa de depuración o una comprobación interna que falló",
  SIGTERM: "le pidieron que se cerrara",
  SIGQUIT: "le pidieron que se cerrara y dejara un volcado",
  SIGSYS: "llamó al sistema de una forma no permitida",
};

/** Los nombres de una app (Calculadora -> gnome-calculator), por el inventario de NexOS. */
function programasDe(q: string): string[] {
  try {
    const inv = JSON.parse(readFileSync(rutas.inventarioJson, "utf8")) as { apps?: Array<{ id?: string; nombre?: string; nombre_es?: string; generico?: string; exec?: string }> };
    return (inv.apps ?? []).filter((x) => [x.nombre, x.nombre_es, x.generico, x.id].some((v) => v && normalizar(v).includes(q)))
      .map((x) => (x.exec ?? "").split(" ")[0].split("/").pop()?.toLowerCase() ?? "").filter(Boolean);
  } catch { return []; }
}

function porQue(nombre: string, ahora: number, dir: string): { ok: boolean; texto: string } {
  const q = normalizar(nombre).replace(/^(el|la|los|las|un|una)\s+/, "").replace(/\s+(app|programa|aplicacion)$/, "").trim();
  if (!q) return { ok: false, texto: "NO SE PUDO: falta el nombre de la app o del servicio." };
  const progs = new Set(programasDe(q));
  const coincide = (e: Evento) => {
    const campos = [e.app, e.prog, e.unidad, e.tipo === "memoria" || e.tipo === "error" ? e.que : ""].filter(Boolean).map((x) => normalizar(String(x)));
    return campos.some((c) => c.includes(q) || (q.length >= 4 && q.includes(c) && c.length >= 4)) || (!!e.prog && progs.has(e.prog.toLowerCase()));
  };
  let evs: Evento[] = [];
  for (const dias of [7, 30]) {
    evs = leerEventos(ahora - dias * DIA_MS, ahora, dir);
    if (evs.some((e) => ["cierre", "servicio", "memoria", "error"].includes(e.tipo) && coincide(e))) break;
  }
  const candidatos = evs.filter((e) => ["cierre", "servicio", "memoria"].includes(e.tipo) && coincide(e));
  const errores = evs.filter((e) => e.tipo === "error" && coincide(e));
  const e = candidatos[candidatos.length - 1] ?? errores[errores.length - 1];
  const desdeTxt = archivosDeDias(dir)[0]?.slice(0, 10);
  if (!e) {
    return { ok: true, texto: `HECHO: no hay ningún cierre ni falla de «${nombre}» anotado${desdeTxt ? ` desde el ${desdeTxt}` : ""}. Si pasó antes, o con el vigía apagado, no quedó anotado: no lo sé.` +
      (activo() ? "" : "\nEl vigía está apagado (se prende en la app Agentes).") };
  }
  const quien = e.app && e.prog && normalizar(e.app) !== normalizar(e.prog) ? `${e.app} (${e.prog})` : e.app ?? e.prog ?? e.unidad ?? nombre;
  const fecha = `el ${fechaCorta(e.t)} a las ${hora(e.t, true)}`;
  const l: string[] = [];
  if (e.tipo === "cierre") {
    l.push(`HECHO: ${quien} se cerró solo ${fecha}.`);
    if (e.senal) l.push(`- Señal: ${e.senal}${SENAL[e.senal] ? ` (${SENAL[e.senal]})` : ""}.`);
    if (e.ventana !== undefined) l.push(e.ventana ? "- Tenía una ventana abierta." : "- No tenía ventana abierta.");
  } else if (e.tipo === "servicio") {
    l.push(`HECHO: ${e.unidad ?? quien} falló ${fecha}${e.resultado ? ` (resultado: ${e.resultado})` : ""}.`);
  } else if (e.tipo === "memoria") {
    l.push(`HECHO: ${fecha} faltó memoria y el sistema cerró ${e.prog ?? quien} para liberar lugar (${e.que}).`);
  } else {
    l.push(`HECHO: no hay un cierre de «${nombre}» anotado, pero sí un error suyo ${fecha}: ${e.que}${e.n && e.n > 1 ? ` (×${e.n})` : ""}.`);
  }
  if (e.mem_libre_mb !== undefined) l.push(`- Memoria libre en ese momento: ${e.mem_libre_mb.toLocaleString("es")} MB.`);
  if (e.origen) l.push(`- Origen: ${e.origen}.`);
  l.push(e.lineas?.length ? `- Últimas líneas de su registro:\n${e.lineas.map((x) => `    ${x}`).join("\n")}` : "- Su registro no tiene líneas de antes del cierre.");
  // Lo que más pasó en ese minuto (falta de memoria, otro cierre, un USB...): suele ser la pista.
  const cerca = leerEventos(e.t - 60_000, e.t + 60_000, dir).filter((x) => x !== e && !(x.t === e.t && x.que === e.que) && x.tipo !== "uso" && x.tipo !== "vigia");
  const oom = cerca.find((x) => x.tipo === "memoria");
  if (oom && e.tipo !== "memoria") l.push(`- En ese mismo minuto faltó memoria: ${oom.que}. Es la causa más probable.`);
  if (cerca.length) l.push(`- En ese minuto también: ${cerca.slice(0, 5).map((x) => `${hora(x.t, true)} ${x.que}`).join("; ")}.`);
  else l.push("- En ese minuto no pasó nada más anotado.");
  const otras = candidatos.filter((x) => x !== e && x.tipo === e.tipo && ahora - x.t < 7 * DIA_MS).length;
  if (otras) l.push(`- Otras veces en los últimos 7 días: ${otras}.`);
  return { ok: true, texto: l.join("\n") };
}
