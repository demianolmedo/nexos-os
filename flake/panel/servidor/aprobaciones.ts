// C3: verificación por retorno (revisión de seguridad del 10-dic; núcleo capacidades-i1). En NexOS el núcleo no ejecuta
// un cambio del dueño (aprobar un plan, dar o quitar capacidades, aceptar una skill de afuera, deshacer) con solo su
// llave: deja la solicitud en <raíz>/compartido/solicitudes.json, la isla la muestra como tarjeta y la persona contesta
// con el botón (la clave de la ventana). El panel guarda en MEMORIA la solicitud, la huella de lo que aprobó, el sí o el
// no y la hora, y avisa al núcleo (POST /v1/solicitudes/{id}/aviso, que no aprueba nada). El núcleo pregunta por el
// socket $XDG_RUNTIME_DIR/nexos/aprobaciones.sock (carpeta 0700, socket 0600) y comprueba con SO_PEERCRED que del otro
// lado está el proceso principal de nexos-panel.service. El sí vale una vez, por 2 minutos y para esa huella exacta.
// Nada de esto se escribe a disco.
import net from "node:net";
import { readFileSync, lstatSync, unlinkSync, chmodSync, mkdirSync, watch, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import type { Tarjeta } from "./tarjeta-solicitud.ts";
import { huellaDe } from "./capacidades-ordenes.ts";
import type { RespuestaSesion } from "./sesiones-motor.ts";

export const VIGENCIA_SI_MS = 2 * 60_000;
const MAX_PREGUNTA = 4096;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const HUELLA = /^[0-9a-f]{64}$/;
const NONCE = /^[0-9a-f]{32}$/;

/** noOfrecer: la persona tocó "No ofrecer más" (un "no" que además le dice al núcleo que no lo vuelva a proponer). */
type Respuesta = { huella: string; si: boolean; noOfrecer?: boolean; cuando: number; usado: boolean; datos?: Record<string, unknown> };
const respuestas = new Map<string, Respuesta>();
/** Órdenes de C3: el sí que el panel ya le confirmó al núcleo por el socket, con los datos que mostró la tarjeta. Una
 *  orden del núcleo (compartido/capacidades-ordenes.json) se ejecuta solo si está acá (defensa en profundidad). */
const verificadas = new Map<string, { huella: string; cuando: number; datos?: Record<string, unknown> }>();
export const VIGENCIA_ORDEN_MS = VIGENCIA_SI_MS;   // el emparejamiento con la orden: la misma ventana del núcleo (2 min)

/** Lo que contestó la persona en la isla, con la clave de la ventana (solo lo llama el camino de la tarjeta): true (sí),
 *  false (no) o "no_ofrecer" ("No ofrecer más": un no, y que no se vuelva a proponer). */
export function anotarRespuesta(solicitud: string, huella: string, respuesta: boolean | "no_ofrecer", ahora = Date.now(), datos?: Record<string, unknown>): void {
  if (!ID.test(solicitud) || !HUELLA.test(huella)) return;
  respuestas.set(solicitud, { huella, si: respuesta === true, ...(respuesta === "no_ofrecer" ? { noOfrecer: true } : {}), cuando: ahora, usado: false, ...(datos ? { datos } : {}) });
  // Solo lo reciente: lo viejo no sirve para nada (el sí vence a los 2 minutos).
  for (const [k, v] of respuestas) if (ahora - v.cuando > 30 * 60_000) respuestas.delete(k);
  for (const [k, v] of verificadas) if (ahora - v.cuando > VIGENCIA_ORDEN_MS) verificadas.delete(k);
}

/** Para ejecutar una orden: el sí que este panel le dio al núcleo por el socket para esa solicitud y esa huella, con los
 *  datos que mostró. Se usa una sola vez y tiene que llegar en 2 minutos (después, la orden ya emparejada espera en la cola lo que haga falta). undefined: no hay (el panel se reinició, otra huella,
 *  ya se usó o nunca se dijo que sí). */
export function tomarSiVerificado(solicitud: string, huella: string, ahora = Date.now()): { datos?: Record<string, unknown> } | undefined {
  const v = verificadas.get(solicitud);
  if (!v || v.huella !== huella || ahora - v.cuando > VIGENCIA_ORDEN_MS) return undefined;
  verificadas.delete(solicitud);
  return v.datos ? { datos: v.datos } : {};
}

/** La respuesta a "¿la isla aprobó la solicitud X con la huella H?": "si" una sola vez, por 2 minutos y con esa huella.
 *  "no_ofrecer" es un "no" con el pedido de no volver a proponerlo (formato de 51). */
export function contestar(p: { solicitud: string; huella: string }, ahora = Date.now()): { respuesta: "si" | "no" | "no_ofrecer" | "no_se"; cuando?: string } {
  const r = respuestas.get(p.solicitud);
  if (!r || r.huella !== p.huella) return { respuesta: "no_se" };
  const cuando = new Date(r.cuando).toISOString();
  if (!r.si) return { respuesta: r.noOfrecer ? "no_ofrecer" : "no", cuando };
  if (r.usado || ahora - r.cuando > VIGENCIA_SI_MS) return { respuesta: "no_se", cuando };
  r.usado = true;
  verificadas.set(p.solicitud, { huella: r.huella, cuando: ahora, ...(r.datos ? { datos: r.datos } : {}) });
  return { respuesta: "si", cuando };
}

// ---------- Iniciar sesión en un motor sin terminal (M3; formato de 51) ----------
// El núcleo pregunta por este mismo socket: sesion_iniciar (solo con el sí verificado de la isla a una solicitud "sesion"
// con esa conexión), sesion_estado, sesion_codigo y sesion_cancelar. El panel contesta el estado; nunca el token.
const CONEXION = /^[a-z0-9][a-z0-9-]{0,30}$/;
const PREGUNTAS_SESION = new Set(["sesion_iniciar", "sesion_estado", "sesion_codigo", "sesion_cancelar"]);
export type PreguntaSesion = { pregunta: "sesion_iniciar" | "sesion_estado" | "sesion_codigo" | "sesion_cancelar"; conexion: string; solicitud?: string; codigo?: string; datos?: Record<string, unknown> };
let manejarSesion: ((q: PreguntaSesion) => RespuestaSesion | Promise<RespuestaSesion>) | null = null;
/** Lo que hace cada pregunta de sesión (main.ts, con sesiones-motor.ts). */
export function configurarSesiones(f: ((q: PreguntaSesion) => RespuestaSesion | Promise<RespuestaSesion>) | null): void { manejarSesion = f; }

/** El sí verificado de una solicitud "sesion" de esa conexión: los datos tienen que dar la huella de "sesion" (no sirve el
 *  sí de otro tipo de solicitud) y nombrar esa conexión. Se usa una sola vez, en los mismos 2 minutos que una orden. */
export function tomarSiDeSesion(solicitud: string, conexion: string, ahora = Date.now()): Record<string, unknown> | undefined {
  const v = verificadas.get(solicitud);
  if (!v || !v.datos || ahora - v.cuando > VIGENCIA_ORDEN_MS) return undefined;
  if (huellaDe("sesion", v.datos) !== v.huella || String(v.datos.conexion ?? "") !== conexion) return undefined;
  verificadas.delete(solicitud);
  return v.datos;
}

/** Una pregunta de sesión del núcleo y su respuesta (o null si no es válida). */
export async function responderSesion(linea: string): Promise<Record<string, unknown> | null> {
  let q: Record<string, unknown>;
  try { q = JSON.parse(linea); } catch { return null; }
  if (!q || q.version !== 1 || !PREGUNTAS_SESION.has(String(q.pregunta))) return null;
  const conexion = String(q.conexion ?? ""), nonce = String(q.nonce ?? "");
  if (!CONEXION.test(conexion) || !NONCE.test(nonce)) return null;
  const pregunta = String(q.pregunta) as PreguntaSesion["pregunta"];
  const base = { version: 1, nonce, conexion };
  const p: PreguntaSesion = { pregunta, conexion };
  if (pregunta === "sesion_iniciar") {
    const solicitud = String(q.solicitud ?? "");
    if (!ID.test(solicitud)) return null;
    const datos = tomarSiDeSesion(solicitud, conexion);
    if (!datos) return { ...base, estado: "fallo", pide_codigo: false, error: "la isla no aprobó iniciar sesión en esta conexión (o ya se usó el sí)" };
    p.solicitud = solicitud;
    p.datos = datos;
  }
  if (pregunta === "sesion_codigo") {
    if (typeof q.codigo !== "string" || !q.codigo.length || q.codigo.length > 512) return null;
    p.codigo = q.codigo;
  }
  if (!manejarSesion) return { ...base, estado: "fallo", pide_codigo: false, error: "el panel no inicia sesiones" };
  const r = await manejarSesion(p);
  return { ...base, ...r };
}

/** Una pregunta del núcleo (una línea JSON de hasta 4 KB) y su respuesta, o null si no es una pregunta válida. */
export function responderLinea(linea: string, ahora = Date.now()): Record<string, unknown> | null {
  let q: Record<string, unknown>;
  try { q = JSON.parse(linea); } catch { return null; }
  if (!q || q.version !== 1 || q.pregunta !== "aprobo") return null;
  const solicitud = String(q.solicitud ?? ""), huella = String(q.huella ?? ""), nonce = String(q.nonce ?? "");
  if (!ID.test(solicitud) || !HUELLA.test(huella) || !NONCE.test(nonce)) return null;
  const r = contestar({ solicitud, huella }, ahora);
  return { version: 1, solicitud, huella, nonce, respuesta: r.respuesta, cuando: r.cuando ?? new Date(ahora).toISOString() };
}

/** Mantiene el socket: si alguien lo borra o lo reemplaza, el panel vuelve a crear el suyo (cada 5 s). Un socket ajeno
 *  con el mismo nombre no sirve igual: el núcleo exige que del otro lado esté el proceso principal del panel. */
export function mantenerSocket(ruta: string, avisar: (t: string) => void = () => {}): { parar: () => void } {
  let srv = abrirSocket(ruta, avisar);
  let ino = (() => { try { return lstatSync(ruta).ino; } catch { return 0; } })();
  const reloj = setInterval(() => {
    let actual = 0;
    try { actual = lstatSync(ruta).ino; } catch { /* no está */ }
    if (srv && actual && actual === ino) return;
    srv?.close();
    srv = abrirSocket(ruta, avisar);
    setTimeout(() => { try { ino = lstatSync(ruta).ino; } catch { ino = 0; } }, 200).unref?.();
  }, 5000);
  reloj.unref?.();
  setTimeout(() => { try { ino = lstatSync(ruta).ino; } catch { ino = 0; } }, 200).unref?.();
  return { parar: () => { clearInterval(reloj); srv?.close(); try { unlinkSync(ruta); } catch { /* ya no estaba */ } } };
}

/** El socket del panel. Lo crea en la carpeta de ejecución del panel (0700), con modo 600; un socket viejo con ese nombre
 *  (que haya dejado el panel o cualquier otro proceso de la persona) se reemplaza; algo que no es un socket no se toca. */
export function abrirSocket(ruta: string, avisar: (t: string) => void = () => {}): net.Server | null {
  try {
    mkdirSync(dirname(ruta), { recursive: true, mode: 0o700 });
    chmodSync(dirname(ruta), 0o700);
    if (existsSync(ruta)) {
      const st = lstatSync(ruta);
      if (!st.isSocket()) { avisar(`aprobaciones: ${ruta} existe y no es un socket; no lo toco`); return null; }
      unlinkSync(ruta);
    }
  } catch (e) { avisar(`aprobaciones: ${String((e as Error).message ?? e)}`); return null; }
  const srv = net.createServer((c) => {
    let datos = "";
    let leida = false;
    const corte = setTimeout(() => c.destroy(), 2000);
    c.setEncoding("utf8");
    c.on("data", (d: string) => {
      if (leida) return;   // una pregunta por conexión
      datos += d;
      if (datos.length > MAX_PREGUNTA) { clearTimeout(corte); c.destroy(); return; }
      const fin = datos.indexOf("\n");
      if (fin < 0) return;
      clearTimeout(corte);
      const linea = datos.slice(0, fin);
      leida = true;
      const r = responderLinea(linea);
      if (r || !/"sesion_/.test(linea)) { c.end(r ? JSON.stringify(r) + "\n" : ""); return; }
      // Las de sesión pueden esperar unos segundos a que el motor muestre el enlace.
      const tope = setTimeout(() => c.destroy(), 20_000);
      void responderSesion(linea).catch(() => null).then((x) => { clearTimeout(tope); c.end(x ? JSON.stringify(x) + "\n" : ""); });
    });
    c.on("error", () => { clearTimeout(corte); });
    c.on("close", () => clearTimeout(corte));
  });
  srv.on("error", (e) => avisar(`aprobaciones: ${String(e.message ?? e)}`));
  // Sin la máscara del proceso de por medio: el socket nace y queda en 600.
  const mascara = process.umask(0o177);
  try { srv.listen(ruta, () => { try { chmodSync(ruta, 0o600); } catch { /* lo cierra el error */ } }); } finally { process.umask(mascara); }
  return srv;
}

// ---------- Las solicitudes del núcleo ----------

/** Lo que se lee de una solicitud. El título, el detalle y el "pide" del archivo no se leen: la tarjeta la escribe el panel
 *  con los datos (auditoría final, A1; tarjeta-solicitud.ts). */
export type Solicitud = { id: string; tipo: string; huella: string; creada: string; vence: string; datos?: Record<string, unknown> };
// vigia y vigia_borrar (núcleo 25c103f): prender o apagar lo que anota el vigía y "Borrar lo anotado", desde la app; el
// núcleo escribe compartido/vigia-*.json recién con el sí de la isla verificado por el socket. actualizar: la versión
// nueva de un conector, por la misma puerta que instalar. permiso: el nivel de una herramienta de un conector.
// aprobacion y tarea (núcleo a119913, A4): darle un permiso a un agente y dejar una tarea corriendo, también con la isla.
// sesion (M3): iniciar sesión en un motor sin terminal, con el sí de la isla (después el núcleo pregunta sesion_iniciar).
// cancelar (M4): cancelar un cambio del sistema trabado, desde la app.
const TIPOS = new Set(["plan", "asignar", "aceptar", "deshacer", "instalar", "quitar", "prender", "apagar", "actualizar", "permiso", "vigia", "vigia_borrar", "aprobacion", "tarea", "sesion", "cancelar"]);
const MAX_DATOS = 16 * 1024;

/** Las solicitudes que esperan (las vencidas no), de compartido/solicitudes.json, que escribe el núcleo. */
export function leerSolicitudes(raiz: string, ahora = Date.now()): Solicitud[] {
  const f = join(raiz, "compartido", "solicitudes.json");
  let d: { version?: unknown; solicitudes?: unknown };
  try {
    const st = lstatSync(f);
    if (st.isSymbolicLink() || st.size > 256 * 1024) return [];
    d = JSON.parse(readFileSync(f, "utf8"));
  } catch { return []; }
  if (!d || d.version !== 1 || !Array.isArray(d.solicitudes)) return [];
  const res: Solicitud[] = [];
  for (const s of d.solicitudes.slice(0, 50) as Array<Record<string, unknown>>) {
    if (!s || typeof s !== "object") continue;
    const id = String(s.id ?? ""), huella = String(s.huella ?? ""), tipo = String(s.tipo ?? "");
    const vence = String(s.vence ?? "");
    if (!ID.test(id) || !HUELLA.test(huella) || !TIPOS.has(tipo) || Number.isNaN(Date.parse(vence)) || Date.parse(vence) <= ahora) continue;
    // Órdenes de C3: lo que entra en la huella, para comparar después la orden con lo que se confirmó.
    const datos = s.datos && typeof s.datos === "object" && !Array.isArray(s.datos) && JSON.stringify(s.datos).length <= MAX_DATOS ? s.datos as Record<string, unknown> : undefined;
    res.push({ id, tipo, huella, vence, creada: String(s.creada ?? ""), ...(datos ? { datos } : {}) });
  }
  return res;
}

/** Vigila compartido/solicitudes.json (inotify sobre la carpeta, porque el núcleo lo reemplaza entero; y un repaso cada
 *  5 s por si se pierde un aviso). Cada solicitud nueva abre su tarjeta (de a una); la que desaparece cierra la suya. La
 *  que no tiene tarjeta (los datos no dan la huella o no tienen la forma de su tipo) no se muestra. */
export function vigilarSolicitudes(d: {
  raiz: string;
  /** El texto de la tarjeta, escrito por el panel con los datos; null: no se muestra. */
  tarjeta: (s: Solicitud) => Tarjeta | null;
  /** Antes de abrir la tarjeta, el núcleo (GET /v1/solicitudes/{id}): tiene que existir, estar "esperando" y tener la
   *  misma huella (formato de 51). Así el texto queda atado al núcleo y no solo al archivo. null: el núcleo no contestó
   *  (se vuelve a probar en el próximo repaso). Sin esta función (pruebas sin núcleo), no se pregunta. */
  delNucleo?: (id: string) => Promise<{ estado: string; huella?: string } | null>;
  /** Abre la tarjeta y resuelve con el sí (true), el no (false) o "No ofrecer más"; `cancelar` la cierra sin respuesta. */
  mostrar: (s: Solicitud, t: Tarjeta, cancelar: AbortSignal) => Promise<boolean | "no_ofrecer">;
  /** Después de una respuesta de la persona: avisar al núcleo (POST /v1/solicitudes/{id}/aviso). */
  avisarNucleo: (s: Solicitud) => Promise<void>;
  avisar?: (t: string) => void;
}): { revisar: () => void; parar: () => void } {
  const abiertas = new Map<string, AbortController>();
  const vistas = new Set<string>();   // id + huella: una tarjeta por solicitud
  const preguntando = new Set<string>();   // esperando la respuesta del núcleo antes de abrirla
  let cola: Promise<void> = Promise.resolve();
  const revisar = () => {
    const hay = leerSolicitudes(d.raiz);
    const ids = new Set(hay.map((s) => s.id));
    // La que ya no está (se resolvió, venció o se descartó): su tarjeta se va sola.
    for (const [id, ctrl] of abiertas) if (!ids.has(id)) { ctrl.abort(); abiertas.delete(id); }
    for (const s of hay) {
      const k = `${s.id}|${s.huella}`;
      if (vistas.has(k) || preguntando.has(k)) continue;
      const t = d.tarjeta(s);
      if (!t) { vistas.add(k); d.avisar?.(`solicitud ${s.id} (${s.tipo}) sin tarjeta: sus datos no dan la huella o no tienen la forma de su tipo`); continue; }
      const ctrl = new AbortController();
      preguntando.add(k);
      abiertas.set(s.id, ctrl);
      cola = cola.then(async () => {
        if (d.delNucleo && !ctrl.signal.aborted) {
          const n = await d.delNucleo(s.id).catch(() => null);
          if (!n || n.estado !== "esperando" || n.huella !== s.huella) {
            preguntando.delete(k);
            if (abiertas.get(s.id) === ctrl) abiertas.delete(s.id);
            if (!n) return;   // el núcleo no contestó: el próximo repaso vuelve a probar
            vistas.add(k);
            d.avisar?.(`solicitud ${s.id} sin tarjeta: el núcleo la tiene "${n.estado}"${n.huella && n.huella !== s.huella ? " con otra huella" : ""}`);
            return;
          }
        }
        preguntando.delete(k);
        vistas.add(k);
        if (ctrl.signal.aborted) return;
        const si = await d.mostrar(s, t, ctrl.signal).catch(() => false as const);
        abiertas.delete(s.id);
        if (ctrl.signal.aborted) return;   // se cerró sola: no hubo respuesta
        anotarRespuesta(s.id, s.huella, si, Date.now(), s.datos);
        await d.avisarNucleo(s).catch((e) => d.avisar?.(`aviso de la solicitud ${s.id}: ${String((e as Error)?.message ?? e)}`));
      });
    }
  };
  let observador: ReturnType<typeof watch> | null = null;
  const carpeta = join(d.raiz, "compartido");
  const mirar = () => {
    if (observador) return;
    try { observador = watch(carpeta, (_e, nombre) => { if (!nombre || String(nombre).startsWith("solicitudes")) revisar(); }); observador.on("error", () => { observador = null; }); } catch { observador = null; }
  };
  mirar();
  const reloj = setInterval(() => { mirar(); revisar(); }, 5000);
  reloj.unref?.();
  revisar();
  return { revisar, parar: () => { clearInterval(reloj); observador?.close(); for (const c of abiertas.values()) c.abort(); } };
}
