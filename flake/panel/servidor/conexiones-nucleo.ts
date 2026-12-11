// Las conexiones que conoce la isla, para el núcleo (docs/ecosistema-isla-agentes-spec.md, fase 2; formato v1 del
// núcleo: <raíz del núcleo>/panel/conexiones.json). El panel lo escribe y el núcleo solo lo lee: con eso la app Agentes
// muestra las conexiones (solo lectura), el estado real del equipo y quién espera tu OK. Nunca van direcciones, claves,
// tokens ni rutas.
import { writeFileSync, renameSync, mkdirSync, lstatSync, chmodSync, readFileSync, existsSync, unlinkSync, utimesSync } from "node:fs";
import { join } from "node:path";

export type MotorDeConexion = "claude" | "codex" | "local" | "servidor";
export type EstadoConexion = "lista" | "preparando" | "sin-sesion" | "sin-cupo" | "detenida" | "error";
/** avance: 0-100, solo con "preparando" (el modelo local se baja en el primer arranque; núcleo 952eaa1). */
export type Conexion = { id: string; motor: MotorDeConexion; origen: "equipo" | "incluida" | "servidor"; etiqueta?: string; modelo?: string; estado: EstadoConexion; avance?: number };
export type ArchivoConexiones = { version: 1; elegida?: string; conexiones: Conexion[]; esperando_ok: string[] };
/** Lo que el panel sabe de cada motor (GET /api/motores). */
export type EstadoDeMotor = { id: string; nombre: string; instalado?: boolean; estado: string; avance?: number };

export const MAX_CONEXIONES = 20;
export const MAX_BYTES = 64 * 1024;
const ID = /^[a-z0-9][a-z0-9-]{0,30}$/;
// Lo que el núcleo descarta en los textos: direcciones, cuentas, rutas y caracteres de control.
export const PROHIBIDO = /:\/\/|@|\/|\\|[\u0000-\u001f\u007f]/;

/** Los estados de los motores del panel, en las palabras del núcleo. Solo "lista" cuenta como que anda. */
const ESTADOS: Record<string, EstadoConexion> = {
  listo: "lista", preparando: "lista", sin_sesion: "sin-sesion", sin_cupo: "sin-cupo", no_responde: "detenida", sin_modelo: "detenida", error: "error",
  // Bajando el modelo de fábrica (instalación nueva): "preparando", con el avance (núcleo 952eaa1).
  bajando_modelo: "preparando",
};

/** Un texto para etiqueta o modelo: recortado, y nada si trae algo que el núcleo descartaría (así no se pierde la
 *  conexión entera por un nombre de modelo con "/"). */
export function textoSeguro(t: unknown, max: number): string | undefined {
  const s = String(t ?? "").trim();
  if (!s || PROHIBIDO.test(s)) return undefined;
  return s.slice(0, max);
}

/** El id de la conexión: el del motor ("claude", "local") o el del servidor ("srv-oficina"), con la forma que acepta el
 *  núcleo. Si dos quedan iguales al recortar, el segundo lleva un número. */
function idDe(motor: string, usados: Set<string>): string | null {
  let base = motor.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+/, "").slice(0, 31).replace(/-+$/, "");
  if (!ID.test(base)) return null;
  let id = base;
  for (let n = 2; usados.has(id); n++) id = `${base.slice(0, 31 - String(n).length - 1)}-${n}`;
  usados.add(id);
  return id;
}

/** El archivo, armado con lo que sabe el panel: los motores (sin los CLI que no están instalados), el elegido, el modelo
 *  de cada uno y los agentes con una tarjeta de permiso abierta. */
export function armarConexiones(e: { motores: EstadoDeMotor[]; elegido: string; modeloDe: (id: string) => string; esperandoOk: string[] }): ArchivoConexiones {
  const usados = new Set<string>();
  const porMotor = new Map<string, string>();
  const conexiones: Conexion[] = [];
  for (const m of e.motores) {
    if (conexiones.length >= MAX_CONEXIONES) break;
    const motor: MotorDeConexion | null = m.id === "local" ? "local" : ["claude", "codex"].includes(m.id) ? m.id as MotorDeConexion : m.id.startsWith("srv-") ? "servidor" : null;
    if (!motor) continue;
    // Un CLI que no está instalado no es una conexión de este equipo; el modelo local siempre está (incluido).
    if (motor !== "local" && motor !== "servidor" && (m.instalado === false || m.estado === "no_instalado")) continue;
    const id = idDe(m.id, usados);
    if (!id) continue;
    porMotor.set(m.id, id);
    const c: Conexion = {
      id, motor, origen: motor === "local" ? "incluida" : motor === "servidor" ? "servidor" : "equipo",
      estado: ESTADOS[m.estado] ?? (m.estado === "no_instalado" ? "detenida" : "error"),
    };
    if (c.estado === "preparando" && m.estado === "bajando_modelo" && typeof m.avance === "number" && Number.isFinite(m.avance)) {
      c.avance = Math.max(0, Math.min(100, Math.round(m.avance)));
    }
    const etiqueta = textoSeguro(motor === "local" ? "Modelo local" : m.nombre, 40);
    if (etiqueta) c.etiqueta = etiqueta;
    const modelo = textoSeguro(e.modeloDe(m.id), 80);
    if (modelo) c.modelo = modelo;
    conexiones.push(c);
  }
  const a: ArchivoConexiones = { version: 1, conexiones, esperando_ok: [...new Set(e.esperandoOk.filter((x) => ID.test(x)))] };
  const elegida = porMotor.get(e.elegido);
  if (elegida) a.elegida = elegida;
  return a;
}

export type ResultadoEscritura = "escrito" | "igual" | "tocado" | "sin-nucleo" | "enlace" | "grande";

/** Lo escribe de forma atómica (.tmp y rename), 0640, en <raíz>/panel/ (la crea si falta). No escribe si el núcleo no
 *  está creado, si panel/ es un enlace o si no cambió nada (el núcleo relee cuando cambia la fecha del archivo). */
export function escribirConexiones(raiz: string, a: ArchivoConexiones): ResultadoEscritura {
  return escribirEnPanel(raiz, "conexiones.json", JSON.stringify(a, null, 1) + "\n", MAX_BYTES);
}

/** Un archivo del panel para el núcleo (conexiones.json, capacidades.json), con las mismas reglas. `tocar`: si no cambió,
 *  igual se le pone la hora de ahora (el núcleo da por viejo un archivo de capacidades con más de 15 minutos). */
export function escribirEnPanel(raiz: string, nombre: string, texto: string, maxBytes: number, tocar = false): ResultadoEscritura {
  if (!existsSync(join(raiz, "config.json"))) return "sin-nucleo";
  const dir = join(raiz, "panel");
  try {
    if (lstatSync(dir).isSymbolicLink()) return "enlace";
  } catch { mkdirSync(dir, { mode: 0o750 }); }
  if (Buffer.byteLength(texto) > maxBytes) return "grande";
  const final = join(dir, nombre);
  try {
    if (!lstatSync(final).isSymbolicLink() && readFileSync(final, "utf8") === texto) {
      if (!tocar) return "igual";
      const ahora = new Date();
      utimesSync(final, ahora, ahora);   // no es un enlace (se miró recién): la hora es la del archivo
      return "tocado";
    }
  } catch { /* no estaba */ }
  const tmp = join(dir, `.${nombre}.tmp-${process.pid}`);
  try {
    writeFileSync(tmp, texto, { mode: 0o640 });
    chmodSync(tmp, 0o640);   // la máscara del proceso puede haberle sacado el permiso del grupo del núcleo
    renameSync(tmp, final);  // si el destino fuera un enlace, se reemplaza el enlace, no lo que apunta
  } catch (e) {
    try { unlinkSync(tmp); } catch { /* no quedó */ }
    throw e;
  }
  return "escrito";
}

/** Mantiene un archivo del panel para el núcleo: lo escribe al arrancar, ante cada evento que lo afecta (con una espera
 *  corta para juntar ráfagas) y cada tanto. Si dos pedidos se cruzan, se vuelve a escribir al terminar el primero. */
export function mantenerArchivoDelPanel(d: {
  oir: (f: (e: { tipo: string; [k: string]: unknown }) => void) => () => void;
  afecta: (e: { tipo: string; [k: string]: unknown }) => boolean;
  /** periodico: lo pidió el reloj (no un evento); con "tocar", aunque no cambie se le actualiza la hora. */
  escribir: (periodico: boolean) => Promise<string>;
  esperaMs?: number;
  cadaMs: number;
  avisar?: (texto: string) => void;
  nombre: string;
}): { ahora: () => Promise<string>; parar: () => void } {
  let reloj: ReturnType<typeof setTimeout> | null = null;
  let corriendo: Promise<string> | null = null;
  let otraVez = false;
  let ultimoAviso = "";
  const ahora = async (periodico = false): Promise<string> => {
    if (corriendo) { otraVez = true; return corriendo; }
    corriendo = (async () => {
      try {
        const r = await d.escribir(periodico);
        const aviso = r === "grande" ? `${d.nombre}: pasa los topes; no se escribe` : "";
        if (aviso && aviso !== ultimoAviso) d.avisar?.(aviso);
        ultimoAviso = aviso;
        return r;
      } catch (e) {
        const t = `${d.nombre}: no se pudo escribir el archivo para el núcleo: ${String((e as Error).message ?? e)}`;
        if (t !== ultimoAviso) { ultimoAviso = t; d.avisar?.(t); }
        return "error";
      }
    })();
    try { return await corriendo; } finally {
      corriendo = null;
      if (otraVez) { otraVez = false; void ahora(); }
    }
  };
  const pronto = () => { if (reloj) clearTimeout(reloj); reloj = setTimeout(() => { reloj = null; void ahora(); }, d.esperaMs ?? 150); reloj.unref?.(); };
  const dejar = d.oir((e) => { if (d.afecta(e)) pronto(); });
  const periodico = setInterval(() => void ahora(true), d.cadaMs);
  periodico.unref?.();
  void ahora();
  return { ahora: () => ahora(), parar: () => { dejar(); clearInterval(periodico); if (reloj) clearTimeout(reloj); } };
}

/** Lo mantiene al día: al arrancar, ante cada cambio que lo afecta (ajustes, modelos, sesiones, una tarjeta que se abre
 *  o se cierra: "Esperando tu OK" en menos de 2 s) y cada minuto (una sesión que vence o se inicia afuera). */
export function mantenerConexiones(d: {
  raiz: string;
  oir: (f: (e: { tipo: string }) => void) => () => void;
  leer: () => Promise<{ motores: EstadoDeMotor[]; elegido: string; modeloDe: (id: string) => string; esperandoOk: string[] }>;
  esperaMs?: number;
  cadaMs?: number;
  avisar?: (texto: string) => void;
}): { ahora: () => Promise<string>; parar: () => void } {
  // "descarga": el avance del modelo de fábrica (solo se reescribe si cambió el porcentaje).
  const QUE = new Set(["ajustes", "modelos", "sesiones", "confirmacion", "confirmacion_cerrada", "modelo_local", "descarga"]);
  return mantenerArchivoDelPanel({
    nombre: "conexiones", oir: d.oir, esperaMs: d.esperaMs, cadaMs: d.cadaMs ?? 60_000, avisar: d.avisar,
    afecta: (e) => QUE.has(e.tipo),
    escribir: async () => escribirConexiones(d.raiz, armarConexiones(await d.leer())),
  });
}
