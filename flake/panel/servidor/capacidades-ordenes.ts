// C3 completa (10-dic): instalar, quitar, prender y apagar desde Agentes o desde la isla terminan en una solicitud del
// núcleo. Con el sí de la isla verificado por el socket, el núcleo escribe la ORDEN en compartido/capacidades-ordenes.json
// y el panel la ejecuta: una vez por id, solo si él mismo le dijo "si" por el socket a esa solicitud con esa huella (y, si
// la tarjeta trajo los datos, solo si la orden pide eso mismo). El AVANCE va a panel/capacidades-ejecucion.json, que el
// núcleo lee cada 2 s. Una generación por vez (cola-sistema.ts): lo que espera queda "en_cola".
import { readFileSync, lstatSync, watch } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { escribirEnPanel } from "./conexiones-nucleo.ts";
import { esMotor } from "./motores-a-pedido.ts";

export type Accion = "instalar" | "quitar" | "prender" | "apagar" | "actualizar" | "permiso";
/** versiones: solo en actualizar, la versión nueva de cada capacidad (la que vio la persona en la tarjeta). herramienta y
 *  nivel: solo en permiso (un conector). */
export type Orden = { id: string; accion: Accion; capacidades: string[]; programa?: string; versiones?: Record<string, string>; herramienta?: string; nivel?: "importante" | "siempre" | "apagada"; huella: string; aprobada: string };
export type Estado = "en_cola" | "instalando" | "quitando" | "lista" | "fallo";
export type Etapa = "bajando" | "armando" | "aplicando";
export type Ejecucion = { id: string; estado: Estado; etapa?: Etapa; avance?: number; error?: string; terminada?: string; generacion?: number };
export type Resultado = { ok: boolean; error?: string; generacion?: number };

const ACCIONES = new Set<Accion>(["instalar", "quitar", "prender", "apagar", "actualizar", "permiso"]);
const HERRAMIENTA = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,59}$/;
const NIVELES = new Set(["importante", "siempre", "apagada"]);
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+~-]{0,39}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const ID_CAP = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,119}$/;
const HUELLA = /^[0-9a-f]{64}$/;
const MAX_ORDENES = 50;
const MAX_BYTES_ORDENES = 256 * 1024;
const MAX_BYTES_EJECUCION = 64 * 1024;
/** Una orden más vieja que esto que el panel no tiene anotada no se toca ni se contesta: es de antes de un reinicio y el
 *  núcleo ya la dio por "no_empezo" a los 60 s. */
export const ORDEN_VIEJA_MS = 10 * 60_000;

// Los dos textos que el núcleo muestra tal cual (formato de 51, 10-dic).
export const NO_TIENE_EL_SI = "el panel se reinició antes de empezar; hay que pedirlo de nuevo";
export const NO_COINCIDE = "la orden no coincide con lo que se confirmó";
/** A1 de la auditoría final: antes de ejecutar, el panel le pregunta al núcleo si esa solicitud está en curso. */
export const NO_EN_CURSO = "el sistema de agentes no tiene esa solicitud en curso; no se hizo nada";
export const NUCLEO_CALLADO = "el sistema de agentes no contestó si la pidió; no se hizo nada";
/** Un motor a pedido lo pide solo la persona (formato de 51: el núcleo exige pide "dueño"; acá, otra vez). */
export const MOTOR_SOLO_DUENO = "un motor lo pide solo la persona, no un agente; no se hizo nada";
const EN_CURSO = new Set(["en_curso", "aplicando"]);

/** Las órdenes válidas de compartido/capacidades-ordenes.json (las inválidas se saltean). */
export function leerOrdenes(raiz: string): Orden[] {
  const f = join(raiz, "compartido", "capacidades-ordenes.json");
  let d: { version?: unknown; ordenes?: unknown };
  try {
    const st = lstatSync(f);
    if (st.isSymbolicLink() || st.size > MAX_BYTES_ORDENES) return [];
    d = JSON.parse(readFileSync(f, "utf8"));
  } catch { return []; }
  if (!d || d.version !== 1 || !Array.isArray(d.ordenes)) return [];
  const res: Orden[] = [];
  for (const o of d.ordenes.slice(-MAX_ORDENES) as Array<Record<string, unknown>>) {
    if (!o || typeof o !== "object") continue;
    const id = String(o.id ?? ""), accion = String(o.accion ?? "") as Accion, huella = String(o.huella ?? ""), aprobada = String(o.aprobada ?? "");
    const capacidades = Array.isArray(o.capacidades) ? o.capacidades.map(String) : [];
    const programa = o.programa == null ? undefined : String(o.programa);
    if (!ID.test(id) || !ACCIONES.has(accion) || !HUELLA.test(huella) || Number.isNaN(Date.parse(aprobada))) continue;
    if (!capacidades.length || capacidades.length > 50 || !capacidades.every((c) => ID_CAP.test(c)) || new Set(capacidades).size !== capacidades.length) continue;
    if (programa !== undefined && !ID_CAP.test(programa)) continue;
    // Actualizar trae la versión nueva de cada capacidad, y solo de esas.
    let versiones: Record<string, string> | undefined;
    if (accion === "actualizar") {
      const v = o.versiones;
      if (!v || typeof v !== "object" || Array.isArray(v)) continue;
      const pares = Object.entries(v as Record<string, unknown>);
      if (pares.length !== capacidades.length || !pares.every(([k, x]) => capacidades.includes(k) && typeof x === "string" && VERSION.test(x))) continue;
      versiones = Object.fromEntries(pares) as Record<string, string>;
    }
    // Permiso: un solo conector, una herramienta y su nivel.
    let permiso: { herramienta: string; nivel: Orden["nivel"] } | undefined;
    if (accion === "permiso") {
      const herramienta = String(o.herramienta ?? ""), nivel = String(o.nivel ?? "");
      if (capacidades.length !== 1 || !HERRAMIENTA.test(herramienta) || !NIVELES.has(nivel)) continue;
      permiso = { herramienta, nivel: nivel as Orden["nivel"] };
    }
    res.push({ id, accion, capacidades, huella, aprobada, ...(programa !== undefined ? { programa } : {}), ...(versiones ? { versiones } : {}), ...(permiso ?? {}) });
  }
  return res;
}

/** El JSON canónico de la huella (formato de 51): claves ordenadas en todos los niveles, sin espacios, sin escapar lo que
 *  no es ASCII; solo texto, listas, objetos, null, booleanos y enteros (un decimal no tiene forma canónica: error). Sale
 *  igual que json.dumps(x, sort_keys=True, separators=(",", ":"), ensure_ascii=False) de Python, también con \b y \f. */
export function canon(x: unknown): string {
  if (x === null || typeof x === "boolean") return JSON.stringify(x);
  if (typeof x === "string") {
    if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(x)) throw new Error("texto con un sustituto suelto");
    return JSON.stringify(x);
  }
  if (typeof x === "number") { if (!Number.isSafeInteger(x)) throw new Error("solo enteros"); return String(x); }
  if (Array.isArray(x)) return `[${x.map(canon).join(",")}]`;
  if (typeof x === "object") {
    const o = x as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${canon(k)}:${canon(o[k])}`).join(",")}}`;
  }
  throw new Error(`tipo sin forma canónica: ${typeof x}`);
}

/** La huella de una solicitud: sha256 en hex de canon({tipo, datos}). null si los datos no tienen forma canónica. */
export function huellaDe(tipo: string, datos: Record<string, unknown>): string | null {
  try { return createHash("sha256").update(canon({ tipo, datos }), "utf8").digest("hex"); } catch { return null; }
}

/** ¿Pide la orden lo mismo que mostró la tarjeta? Los datos de la tarjeta tienen que dar la huella de la orden, y la orden
 *  tiene que pedir esa acción, esas capacidades y ese programa. Sin datos (instalar, quitar, prender y apagar los traen
 *  siempre), no. */
export function coincide(o: Orden, datos?: Record<string, unknown>): boolean {
  if (!datos) return false;
  if (huellaDe(o.accion, datos) !== o.huella) return false;
  if (String(datos.accion ?? "") !== o.accion) return false;
  const caps = Array.isArray(datos.capacidades) ? datos.capacidades.map(String).sort() : null;
  if (!caps || caps.join("\n") !== [...o.capacidades].sort().join("\n")) return false;
  if (o.accion === "permiso" && (String(datos.herramienta ?? "") !== o.herramienta || String(datos.nivel ?? "") !== o.nivel)) return false;
  if (o.accion === "actualizar") {
    // Las versiones de la orden son las de la tarjeta (la huella las cubre).
    const v = datos.versiones && typeof datos.versiones === "object" && !Array.isArray(datos.versiones) ? datos.versiones as Record<string, unknown> : null;
    if (!v || !o.versiones || o.capacidades.some((c) => String(v[c] ?? "") !== o.versiones![c])) return false;
  }
  return (datos.programa == null ? undefined : String(datos.programa)) === o.programa;
}

/** Las ejecuciones (las últimas 50), en memoria y en panel/capacidades-ejecucion.json. Se leen al arrancar: una orden ya
 *  anotada no se vuelve a ejecutar, aunque el panel se haya reiniciado. */
export class Ejecuciones {
  private lista: Ejecucion[] = [];
  private ultimaEscritura = 0;
  private pendiente: ReturnType<typeof setTimeout> | null = null;
  private raiz: string;
  private avisar: (t: string) => void;
  constructor(raiz: string, avisar: (t: string) => void = () => {}) {
    this.raiz = raiz;
    this.avisar = avisar;
    try {
      const f = join(raiz, "panel", "capacidades-ejecucion.json");
      if (!lstatSync(f).isSymbolicLink()) {
        const d = JSON.parse(readFileSync(f, "utf8"));
        if (d?.version === 1 && Array.isArray(d.ejecuciones)) this.lista = d.ejecuciones.filter((e: Ejecucion) => e && ID.test(String(e.id))).slice(-MAX_ORDENES);
      }
    } catch { /* no había */ }
  }
  tiene(id: string): boolean { return this.lista.some((e) => e.id === id); }
  ver(id: string): Ejecucion | undefined { return this.lista.find((e) => e.id === id); }
  todas(): Ejecucion[] { return this.lista.map((e) => ({ ...e })); }
  /** Pone o actualiza la de ese id. */
  poner(e: Ejecucion): void {
    const i = this.lista.findIndex((x) => x.id === e.id);
    const limpio: Ejecucion = { id: e.id, estado: e.estado };
    if (e.etapa) limpio.etapa = e.etapa;
    if (typeof e.avance === "number" && Number.isFinite(e.avance)) limpio.avance = Math.max(0, Math.min(100, Math.round(e.avance)));
    if (e.error) limpio.error = errorCorto(e.error);
    if (e.terminada) limpio.terminada = e.terminada;
    if (typeof e.generacion === "number" && Number.isInteger(e.generacion)) limpio.generacion = e.generacion;
    const cambioDeEstado = i < 0 || this.lista[i].estado !== limpio.estado;
    if (i >= 0) this.lista[i] = limpio; else this.lista.push(limpio);
    this.lista = this.lista.slice(-MAX_ORDENES);
    // Un cambio de estado se escribe enseguida; la etapa y el avance, como mucho dos veces por segundo.
    if (cambioDeEstado || Date.now() - this.ultimaEscritura > 500) this.escribir();
    else if (!this.pendiente) { this.pendiente = setTimeout(() => { this.pendiente = null; this.escribir(); }, 500); this.pendiente.unref?.(); }
  }
  escribir(): void {
    if (this.pendiente) { clearTimeout(this.pendiente); this.pendiente = null; }
    this.ultimaEscritura = Date.now();
    try {
      const r = escribirEnPanel(this.raiz, "capacidades-ejecucion.json", JSON.stringify({ version: 1, ejecuciones: this.lista }, null, 1) + "\n", MAX_BYTES_EJECUCION);
      if (r === "enlace" || r === "grande") this.avisar(`capacidades-ejecucion.json: no se escribió (${r})`);
    } catch (e) { this.avisar(`capacidades-ejecucion.json: ${String((e as Error)?.message ?? e)}`); }
  }
}

/** Un error para el núcleo: corto, en una línea, sin rutas ni direcciones. */
export function errorCorto(t: string): string {
  return String(t).replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "(dirección)")
    .replace(/\S*@\S+/g, "(dirección)")
    .replace(/(^|\s)(~|\.{0,2})?\/\S+/g, "$1(ruta)")
    .replace(/\s+/g, " ").trim().slice(0, 200);
}

/** El avance que da nexos-apply en su salida: líneas AVANCE {"etapa", "avance"?}. nexos-apply lo saca de nix (internal-
 *  json): el avance es por bytes reales y solo mientras baja; si nixos-rebuild no deja pasar ese formato, va solo la etapa. */
export class AvanceNix {
  etapa?: Etapa;
  avance?: number;
  /** true si la línea era de avance (y cambió algo). */
  linea(l: string): boolean {
    const m = /^AVANCE (\{.*\})\s*$/.exec(l.trim());
    if (!m) return false;
    let d: { etapa?: unknown; avance?: unknown };
    try { d = JSON.parse(m[1]); } catch { return false; }
    const etapa = d.etapa === "bajando" || d.etapa === "armando" || d.etapa === "aplicando" ? d.etapa : undefined;
    if (!etapa) return false;
    const avance = etapa === "bajando" && typeof d.avance === "number" && Number.isFinite(d.avance) ? Math.max(0, Math.min(100, Math.round(d.avance))) : undefined;
    const cambio = etapa !== this.etapa || avance !== this.avance;
    this.etapa = etapa;
    this.avance = avance;
    return cambio;
  }
}

/** Vigila las órdenes (inotify sobre compartido/ y un repaso cada 5 s) y ejecuta cada una una sola vez. */
export function vigilarOrdenes(d: {
  raiz: string;
  ejecuciones: Ejecuciones;
  /** El sí que este panel le dio al núcleo por el socket (aprobaciones.tomarSiVerificado). */
  siVerificado: (id: string, huella: string) => { datos?: Record<string, unknown> } | undefined;
  /** El estado de la solicitud en el núcleo (GET /v1/solicitudes/{id}); null si no contestó. Sin esta función (pruebas
   *  sin núcleo), no se pregunta. Se ejecuta solo con "en_curso" (o "aplicando": el núcleo la marca así justo antes de
   *  escribir la orden), y con la huella de la orden. Un proceso que escribió la orden por su cuenta no tiene esa solicitud
   *  del núcleo en curso. */
  estadoNucleo?: (id: string) => Promise<{ estado: string; huella?: string } | null>;
  /** Hace el trabajo; `progreso` avisa la etapa y el avance. Instalar y quitar los pone en la cola del sistema quien lo
   *  implementa; `empezo` se llama cuando de verdad arranca (sale de "en_cola"). */
  ejecutar: (o: Orden, h: { empezo: () => void; progreso: (p: { etapa?: Etapa; avance?: number }) => void }) => Promise<Resultado>;
  avisar?: (t: string) => void;
  ahora?: () => number;
  /** Al terminar cada orden, ANTES de anotar "lista" o "fallo": el panel reescribe capacidades.json (si el núcleo leyera
   *  "lista" con el archivo viejo, después vería lo nuevo como "apareció por fuera"; pedido de 51). */
  alTerminar?: (o: Orden, r: Resultado) => Promise<unknown> | void;
}): { revisar: () => void; parar: () => void } {
  const ahora = d.ahora ?? Date.now;
  const enMarcha = new Set<string>();
  const revisar = () => {
    for (const o of leerOrdenes(d.raiz)) {
      if (enMarcha.has(o.id) || d.ejecuciones.tiene(o.id)) continue;
      if (ahora() - Date.parse(o.aprobada) > ORDEN_VIEJA_MS) continue;
      const si = d.siVerificado(o.id, o.huella);
      const fin = new Date(ahora()).toISOString();
      if (!si) { d.ejecuciones.poner({ id: o.id, estado: "fallo", error: NO_TIENE_EL_SI, terminada: fin }); continue; }
      if (!coincide(o, si.datos)) { d.ejecuciones.poner({ id: o.id, estado: "fallo", error: NO_COINCIDE, terminada: fin }); continue; }
      if (o.capacidades.some(esMotor) && si.datos?.pide !== "dueño") { d.ejecuciones.poner({ id: o.id, estado: "fallo", error: MOTOR_SOLO_DUENO, terminada: fin }); continue; }
      enMarcha.add(o.id);
      d.ejecuciones.poner({ id: o.id, estado: "en_cola" });
      void correr(o);
    }
  };
  const correr = async (o: Orden) => {
    if (d.estadoNucleo) {
      const e = await d.estadoNucleo(o.id).catch(() => null);
      // Y con la misma huella que la orden (formato de 51): la solicitud del núcleo es la que pide eso.
      if (!e || !EN_CURSO.has(e.estado) || e.huella !== o.huella) {
        d.ejecuciones.poner({ id: o.id, estado: "fallo", error: e ? NO_EN_CURSO : NUCLEO_CALLADO, terminada: new Date(ahora()).toISOString() });
        enMarcha.delete(o.id);
        return;
      }
    }
    const corriendo: Estado = o.accion === "quitar" ? "quitando" : "instalando";
    let estado: Estado = "en_cola";
    let etapa: Etapa = "armando";
    await d.ejecutar(o, {
      // Instalando y quitando llevan siempre su etapa: arrancan "armando" (nix evalúa y arma la configuración) hasta que
      // nexos-apply diga otra. Prender y apagar no tienen un estado de trabajo propio: pasan de "en_cola" a "lista".
      empezo: () => { if (o.accion === "instalar" || o.accion === "quitar" || o.accion === "actualizar") { estado = corriendo; d.ejecuciones.poner({ id: o.id, estado, etapa }); } },
      progreso: (p) => {
        if (estado === "en_cola") return;
        if (p.etapa) etapa = p.etapa;
        d.ejecuciones.poner({ id: o.id, estado, etapa, ...(etapa === "bajando" && p.avance !== undefined ? { avance: p.avance } : {}) });
      },
    }).catch((e): Resultado => ({ ok: false, error: String((e as Error)?.message ?? e) }))
      .then(async (r) => {
        try { await d.alTerminar?.(o, r); } catch { /* que no trabe las órdenes */ }
        d.ejecuciones.poner({ id: o.id, estado: r.ok ? "lista" : "fallo", terminada: new Date(ahora()).toISOString(), ...(r.ok ? {} : { error: r.error || "no se pudo" }), ...(r.ok && r.generacion !== undefined ? { generacion: r.generacion } : {}) });
        enMarcha.delete(o.id);
      });
  };
  let observador: ReturnType<typeof watch> | null = null;
  const mirar = () => {
    if (observador) return;
    try { observador = watch(join(d.raiz, "compartido"), (_e, n) => { if (!n || String(n).startsWith("capacidades-ordenes")) revisar(); }); observador.on("error", () => { observador = null; }); } catch { observador = null; }
  };
  mirar();
  revisar();
  const reloj = setInterval(() => { mirar(); revisar(); }, 5000);
  reloj.unref?.();
  return { revisar, parar: () => { clearInterval(reloj); observador?.close(); observador = null; } };
}

/** Al arrancar el panel: lo que había quedado a mitad. Lo que estaba en cola no empezó (fallo, para pedirlo de nuevo); lo
 *  que estaba instalando o quitando sigue en su unidad (nexos-apply-<id>, y <id>-2, -3… si la orden tenía más de un paso):
 *  se sigue hasta el final y se anota lista o fallo, con la generación. */
export async function retomar(ejecuciones: Ejecuciones, seguir: (trabajo: string) => Promise<{ ok: boolean; texto: string; generacion?: number }>, alTerminar?: (id: string) => Promise<unknown> | void): Promise<void> {
  for (const e of ejecuciones.todas()) {
    if (e.estado === "en_cola") { ejecuciones.poner({ id: e.id, estado: "fallo", error: NO_TIENE_EL_SI, terminada: new Date().toISOString() }); continue; }
    if (e.estado !== "instalando" && e.estado !== "quitando") continue;
    let ultimo: { ok: boolean; texto: string; generacion?: number } | undefined;
    for (let paso = 1; paso <= 6; paso++) {
      const r = await seguir(paso === 1 ? e.id : `${e.id}-${paso}`);
      if (!r.ok && /no hay un trabajo/.test(r.texto)) break;
      ultimo = r;
      if (!r.ok) break;
    }
    try { await alTerminar?.(e.id); } catch { /* que no trabe */ }   // capacidades.json antes de "lista"
    const fin = new Date().toISOString();
    if (!ultimo) ejecuciones.poner({ id: e.id, estado: "fallo", error: NO_TIENE_EL_SI, terminada: fin });
    else if (ultimo.ok) ejecuciones.poner({ id: e.id, estado: "lista", terminada: fin, ...(ultimo.generacion !== undefined ? { generacion: ultimo.generacion } : {}) });
    else ejecuciones.poner({ id: e.id, estado: "fallo", error: errorCorto(ultimo.texto.split("\n")[0].replace(/^(HECHO|NO SE PUDO):?\s*/, "")) || "no se pudo", terminada: fin });
  }
}
