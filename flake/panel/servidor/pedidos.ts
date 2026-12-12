// Cola de pedidos, ejecución con el motor elegido, confirmaciones y Deshacer.
import { readFileSync, writeFileSync, watch, existsSync } from "node:fs";
import { join } from "node:path";
import { rutas } from "./config.ts";
import { idPedido } from "./util.ts";
import { emitir } from "./eventos.ts";
import { registrar, recientes as recientesRegistro, buscarPorId } from "./registro.ts";
import { crearPunto, deshacer, describir } from "./restauracion.ts";
import type { ResumenDeshacer } from "./restauracion.ts";
import { regenerarInventario, herramientas, clasePaso, tituloPaso, instaladorCon, entradaDePaquete } from "./herramientas.ts";
import type { Contexto, OpcionesConfirmar } from "./herramientas.ts";
import { antesDelPedido, olvidarRechazos, anotarUsos, topeInstalarMs, pedidoDeInstalar, pedidoDeQuitar, respuestaDeInstalar, pareceNombreDePaquete, entradasDeObjetivo, estaInstalada, appsDeNexos } from "./capacidades.ts";
import type { Instalador } from "./capacidades.ts";
import { puertaActiva, pedirConIds } from "./puerta-nucleo.ts";
import { ordenDirecta, limpiar, respuestaDeQuePaso } from "./ordenes.ts";
import type { Orden } from "./ordenes.ts";
import { comprobacion, conHechos, corregirFinal } from "./comprobado.ts";
import { turnoParaMemoria, respuestaParaOtroAgente, leyoPaginas, escribeMemoria } from "./datos.ts";
import { decidirFreno } from "./control.ts";
import type { Comprobado } from "./comprobado.ts";
import { queHay, queHayATexto, queHayAFrase } from "./control.ts";
import { achicar, otraVentanaActiva, modo, pantallaCompleta } from "./ventana.ts";
import type { ClasePaso } from "./herramientas.ts";
import { claude } from "./motores/claude.ts";
import { codex } from "./motores/codex.ts";
import { local } from "./motores/local.ts";
import type { Motor, EventoMotor } from "./motores/tipos.ts";
import { contexto, anotarTurno, INSTRUCCION_ECO, ecoListo, colaDe, marcarEntregado, agentes, marcarOcupado, turno, reindexar, ClienteEco, RAIZ, AGENTE, maquinaDada } from "./eco.ts";
import { confirmarMarca } from "./maquina.ts";
import type { MensajeCola, CanalTurno, EstadoTurno } from "./eco.ts";
import { leerCatalogo, modeloPara, nombreModelo, lugarDe } from "./modelos.ts";
import type { Catalogo } from "./modelos.ts";
import type { Servidor } from "./motores/servidor.ts";
import { sistema, OLLAMA, OLLAMA_EN_ESTA_MAQUINA } from "./config.ts";

export const motores: Record<string, Motor> = { claude, codex, local };

export type Paso = {
  id: string; clase: ClasePaso; titulo: string; herramienta: string; entrada: string;
  salida: string; estado: "en_curso" | "hecho" | "fallo"; inicio: number; fin?: number; captura?: string; progreso?: string;
};

export type Pedido = {
  id: string; texto: string; motor: string;
  estado: "en_cola" | "preparando" | "pensando" | "ejecutando" | "esperando" | "hecho" | "error" | "parado";
  creado: number; inicio?: number; fin?: number; pasos: Paso[];
  respuesta?: string; parcial?: string; error?: string; causa?: string;
  punto?: string; sesion?: string; deshecho?: boolean; pasoActual?: string; aviso?: string; porVoz?: boolean;
  /** a2a: el agente que lo atiende (nexo si no se dice), quién le escribió y el mensaje de la cola que lo originó. */
  agente?: string; de?: string; idMensaje?: number; instruccion?: string; esRespuesta?: boolean;
  /** La línea que arma el panel con los resultados comprobados de las herramientas (control total, sección 5). */
  comprobado?: Comprobado;
  /** Resuelto por una orden directa, sin motor (sección 6). sinDirecto: la prueba fuerza el paso por el motor. */
  directo?: boolean; sinDirecto?: boolean;
  /** Quién respondió (elegir-modelo, criterio 20): el modelo que se pasó ("" = predeterminado), cómo se lee, el que
   *  informó el programa y dónde se procesó. */
  modelo?: string; modeloNombre?: string; modeloReal?: string; lugar?: string; lugarTexto?: string;
  /** Llegó con la clave interna (otro programa), no desde la isla: no lleva el origen de la persona (acceso.ts). */
  deAfuera?: boolean;
  /** El bloque [máquina] que recibió el motor con el pedido (conciencia de la máquina, criterio 12): queda en el historial. */
  maquina?: string;
};

type Ajustes = {
  motor: string; revisarVoz: boolean; hablar: "siempre" | "si_hable" | "nunca"; abrirAlIniciar: boolean;
  /** El modelo elegido en cada motor (elegir-modelo, regla 6.2). Sin entrada: el predeterminado (el Local, el del flake). */
  modelos: Record<string, string>;
  /** Lo que gasta y la persona ya confirmó una vez ("claude:fable"). */
  confirmados: string[];
  /** Servidores de la empresa (sin la clave: va cifrada aparte, claves.ts). */
  servidores: Servidor[];
  /** La fecha de la lista de modelos que ya se avisó vieja (criterio 21: una vez). */
  listaViejaAvisada?: string;
  /** Cuánto tardó en prepararse cada modelo local la última vez (ms), para decir "unos N segundos". */
  preparados?: Record<string, number>;
  /** "pon … en YouTube" aprieta "Omitir" apenas YouTube lo deja. Apagado de fábrica: los anuncios pasan
   *  (decisión del 9-dic sobre el hallazgo M4 de la auditoría; puede ir contra las condiciones del sitio). */
  saltarAnuncios: boolean;
  /** El volumen de la voz de NexOS, de 0 a 100, sobre el del equipo (Ajustes de NexOS). Sin valor: 100. */
  volumenVoz?: number;
};

function leerAjustes(): Ajustes {
  // Responder hablando: por defecto, solo si el pedido fue por voz (spec v2, sección 5).
  // Al iniciar sesión, la isla arranca abierta con el cursor en la caja (spec v3, sección 10c).
  const defecto: Ajustes = { motor: "local", revisarVoz: false, hablar: "si_hable", abrirAlIniciar: true, modelos: {}, confirmados: [], servidores: [], saltarAnuncios: false };
  try {
    const a = { ...defecto, ...JSON.parse(readFileSync(rutas.ajustes, "utf8")) };
    if (typeof a.hablar === "boolean") a.hablar = a.hablar ? "siempre" : "si_hable";
    return a;
  } catch { return defecto; }
}

export const ajustes: Ajustes = leerAjustes();

/** La lista de modelos de NexOS (/etc/nexos/modelos.json, sección 5). */
export let catalogo: Catalogo = leerCatalogo();
export function recargarCatalogo(): Catalogo { catalogo = leerCatalogo(); return catalogo; }

/** El modelo y el lugar con que corre un pedido en su motor. En el respaldo automático, nunca uno que gasta. */
function fijarModelo(p: Pedido, respaldo = false): void {
  // Un servidor de la empresa guarda su modelo en su ficha (ajustes.servidores), no en ajustes.modelos (criterio 20).
  const srv = ajustes.servidores.find((s) => s.id === p.motor);
  p.modelo = srv ? srv.modelo : modeloPara(p.motor, ajustes.modelos, catalogo, respaldo, sistema.modeloLocal);
  p.modeloNombre = (srv ? srv.modelo : nombreModelo(p.motor, p.modelo, catalogo)) || undefined;
  p.modeloReal = undefined;
  const l = lugarDe(p.motor, { host: motores[p.motor]?.host, proveedor: catalogo.motores[p.motor]?.proveedor, ollamaLocal: OLLAMA_EN_ESTA_MAQUINA, ollamaHost: OLLAMA.replace(/^https?:\/\//, "") });
  p.lugar = l.tipo;
  p.lugarTexto = l.texto;
}

export function guardarAjustes(cambios: Partial<Ajustes>): Ajustes {
  if (cambios.motor && !motores[cambios.motor]) throw new Error(`motor desconocido: ${cambios.motor}`);
  Object.assign(ajustes, cambios);
  writeFileSync(rutas.ajustes, JSON.stringify(ajustes, null, 2));
  emitir({ tipo: "ajustes", ajustes });
  return ajustes;
}

const cola: Pedido[] = [];
let actual: Pedido | null = null;
let control: AbortController | null = null;
const enMemoria: Pedido[] = []; // últimos 20 con salida completa
const sesiones: Record<string, string | undefined> = {};

type Confirmacion = { id: string; pedido: string; accion: string; detalle: string; resolver: (ok: boolean) => void;
  /** Botones propios de la tarjeta (control de apps, 13.2: Instalar, Ahora no, No ofrecer más). */
  si?: string; no?: string; nunca?: string; alNunca?: () => void;
  /** Es una tarjeta de instalar: se cierra sola (sin instalar) si vence o si la persona sigue con otro pedido. */
  instalar?: boolean; alVencer?: (motivo?: "tiempo" | "otro_pedido") => void;
  /** Salió durante el turno de un motor (instalar_app de Claude, Codex o el Local): el sí es solo con el botón. */
  deMotor?: boolean;
  /** Su pedido lo mandó otro programa (deAfuera) u otro agente: el sí dicho o escrito no la contesta. */
  ajeno?: boolean;
  /** Lo que instala (ids del catálogo o paquetes): "esperando_ok" del archivo de capacidades del núcleo. */
  instalarIds?: string[] };
const confirmaciones = new Map<string, Confirmacion>();
/** Por pedido, para su historial en el núcleo: si pidió permiso (esa línea ya se anotó) y si la persona dijo que no. */
const permisos = new Map<string, { pidio: boolean; no: boolean }>();

/** C3: la tarjeta de una solicitud del núcleo (pedidoId "solicitud-<id>") es del pedido que la pidió, si la pidió uno. */
const pedidoDeSolicitud = new Map<string, string>();
export function vincularSolicitud(solicitud: string): void {
  if (!actual) return;
  pedidoDeSolicitud.set(`solicitud-${solicitud}`, actual.id);
  if (pedidoDeSolicitud.size > 50) pedidoDeSolicitud.delete(pedidoDeSolicitud.keys().next().value!);
}
const delPedido = (id: string) => pedidoDeSolicitud.get(id) ?? id;

/** Por dónde llegó el pedido (historial del núcleo): escrito en la isla, hablado, un mensaje de la persona desde la app,
 *  uno de otro agente (la cola a2a) u otro programa con la clave interna. */
function canalDe(p: Pedido): CanalTurno {
  if (p.idMensaje !== undefined) return p.de === "dueno" ? "app" : "agente";
  if (p.porVoz) return "voz";
  if (p.deAfuera) return "terminal";
  return "isla";
}

/** TODO pedido queda en registro/turnos/<agente>.jsonl del núcleo: directos y con motor, los que fallan, los que piden
 *  permiso y los que reciben "Ahora no", con su canal y su estado (otra línea con el mismo id si el estado cambia). Un
 *  pedido directo va con motor "directo". */
/** ¿El pedido se contestó con la bitácora (que_paso o por_que, también por el MCP de un motor)? El núcleo guarda ese turno
 *  en la fuente "maquina" (coordinador y auditor), fuera del buscador común, y "Borrar lo anotado" lo quita (auditoría
 *  final, A2; núcleo a119913). */
export function usoLaBitacora(p: Pick<Pedido, "pasos">): boolean {
  return p.pasos.some((s) => /(^|__)(que_paso|por_que)$/.test(s.herramienta));
}

function anotarPedido(p: Pedido, estado: EstadoTurno, respuesta = ""): void {
  anotarTurno(p.directo ? "directo" : p.motor, {
    pedido: p.texto, respuesta: estado === "hecho" ? respuesta : "", pasos: p.pasos.map((s) => s.titulo), canal: canalDe(p), estado, id: p.id,
    ...(usoLaBitacora(p) ? { maquina: true } : {}),
    ...(estado === "fallo" && (p.error || p.causa) ? { error: String(p.error ?? p.causa).slice(0, 300) } : {}),
    ...(p.inicio ? { inicio: p.inicio / 1000 } : {}),
  }, p.agente ?? AGENTE);
}

/** El estado con que termina un pedido en su historial (y se olvida lo de sus tarjetas). */
function estadoFinal(p: Pedido): EstadoTurno {
  const e = permisos.get(p.id);
  permisos.delete(p.id);
  if (p.estado === "parado") return "cancelado";
  if (p.estado !== "hecho") return "fallo";
  return e?.no ? "ahora_no" : "hecho";
}

/** La línea de memoria de un pedido terminado: con los hechos, y sin lo que dijo una página (auditoría A2). */
function respuestaParaMemoria(p: Pedido): string {
  if (p.estado !== "hecho" || !p.respuesta) return "";
  p.comprobado = comprobacion(p.pasos, p.texto, p.respuesta);
  return turnoParaMemoria(conHechos(p.respuesta, p.comprobado), p.pasos, p.comprobado);
}
/** Turnos de motor en curso. Mientras corre uno, un agente puede hacer sonar "Nexo, sí" (Claude corre herramientas en
 *  paralelo): sus tarjetas de instalar se contestan solo con el botón (revisión del 10-dic). */
let motoresCorriendo = 0;
/** Lo contestado a "Instalar ..." en cada pedido (una tarjeta por pedido; ver pedirConfirmacion). Los últimos 20 pedidos. */
const decisionesInstalar = new Map<string, { si: Set<string>; no: boolean }>();

/** Versión liviana para la ventana: salidas cortadas (el detalle completo se pide aparte). */
export function ligero(p: Pedido) {
  return {
    ...p,
    pasos: p.pasos.map((s) => ({ ...s, salida: s.salida.length > 3000 ? s.salida.slice(0, 3000) + "\n[...]" : s.salida, entrada: s.entrada.length > 3000 ? s.entrada.slice(0, 3000) + "\n[...]" : s.entrada })),
  };
}

function publicar(p: Pedido): void {
  emitir({ tipo: "pedido", pedido: ligero(p) });
}

export function estadoGeneral() {
  return {
    actual: actual ? ligero(actual) : null,
    cola: cola.map(ligero),
    confirmaciones: [...confirmaciones.values()].map(({ resolver: _r, alNunca: _n, alVencer: _v, deMotor: _m, ajeno: _a, instalarIds: _i, ...c }) => c),
    ajustes,
    sesiones,
  };
}

/** Los últimos n pedidos (memoria primero, completados con el registro). */
export function recientes(n = 20) {
  const vistos = new Set<string>();
  const res: unknown[] = [];
  const todos = [...(actual ? [actual] : []), ...cola, ...enMemoria];
  for (const p of todos) { if (!vistos.has(p.id)) { vistos.add(p.id); res.push(ligero(p)); } }
  // Un pedido del registro que quedó "en curso" (el panel se reinició a mitad) ya no corre: se informa como parado.
  // Sin esto la isla arrancaba en "Pensando" (prueba en el equipo de prueba, 9-dic).
  const enCurso = ["en_cola", "preparando", "pensando", "ejecutando", "esperando"];
  for (const f of recientesRegistro(n)) {
    if (vistos.has(f.id)) continue;
    vistos.add(f.id);
    res.push(enCurso.includes(f.estado) ? { ...f, estado: "parado", causa: f.causa ?? "interrumpido: el panel se reinició" } : f);
  }
  return (res as Pedido[]).sort((a, b) => b.creado - a.creado).slice(0, n);
}

export function detallePaso(pedidoId: string, pasoId: string): Paso | undefined {
  const p = [actual, ...cola, ...enMemoria].find((x) => x?.id === pedidoId) ?? (buscarPorId(pedidoId) as Pedido | undefined);
  return p?.pasos.find((s) => s.id === pasoId);
}

export function encolar(texto: string, motor?: string, porVoz = false, a2a?: { agente: string; de: string; idMensaje: number; instruccion: string; esRespuesta?: boolean }, sinDirecto = false, deAfuera = false): Pedido {
  const m = motor && motores[motor] ? motor : ajustes.motor;
  const p: Pedido = { id: idPedido(), texto: texto.trim(), motor: m, estado: "en_cola", creado: Date.now(), pasos: [], porVoz, ...(a2a ?? {}), ...(sinDirecto ? { sinDirecto } : {}), ...(deAfuera ? { deAfuera } : {}) };
  if (!a2a && !deAfuera) {
    // "Sí, instálalo", "dale", "no" o "ahora no" (por voz o escrito en la isla) con UNA tarjeta abierta contestan esa
    // tarjeta: no son un pedido nuevo (revisión de Fable a e3ad3a2, punto 4). El pedido que esperaba sigue.
    const contestada = actual ? contestarTarjetaPorTexto(texto) : null;
    if (actual && contestada === "boton") {
      // Un sí dicho o escrito no instala lo que pidió un agente: la tarjeta sigue abierta y se contesta con el botón.
      const aviso = "Para instalar, toca «Instalar» en la tarjeta: lo pidió un agente u otro programa, y ahí un sí dicho o escrito no alcanza.";
      if (!actual.aviso?.includes(aviso)) actual.aviso = actual.aviso ? `${actual.aviso} ${aviso}` : aviso;
      publicar(actual);
      return actual;
    }
    if (actual && contestada) return actual;
    // La persona siguió con otra cosa: la tarjeta de instalar que esperaba se cierra sin instalar y la cola sigue
    // (banco del 10-dic: una tarjeta sin contestar frenó todos los pedidos 10 minutos).
    cerrarTarjetasDeInstalar();
  }
  // Lo que pide la persona va antes que los mensajes entre agentes que esperan.
  const i = a2a ? -1 : cola.findIndex((x) => x.idMensaje !== undefined);
  if (i >= 0) cola.splice(i, 0, p); else cola.push(p);
  publicar(p);
  void procesar();
  return p;
}

export function nuevaConversacion(motor?: string): void {
  if (motor) delete sesiones[motor];
  else for (const k of Object.keys(sesiones)) delete sesiones[k];
  olvidarRechazos(motor);
  emitir({ tipo: "sesiones", sesiones });
}

async function procesar(): Promise<void> {
  if (actual || !cola.length) return;
  const p = cola.shift()!;
  actual = p;
  control = new AbortController();
  const señal = control.signal;
  p.inicio = Date.now();
  p.estado = "preparando";
  publicar(p);

  // Cada agente tiene su propia sesión nativa por motor (la de nexo conserva la clave de siempre: el motor).
  const clave = () => (p.agente && p.agente !== AGENTE ? `${p.agente}:${p.motor}` : p.motor);
  let claveSesion = clave();
  const alEvento = (e: EventoMotor) => {
      emitir({ tipo: "motor", pedido: p.id, evento: e });
      switch (e.tipo) {
        case "sesion":
          sesiones[claveSesion] = e.id;
          p.sesion = e.id;
          break;
        case "paso_inicio":
          // Antes de usar la pantalla o abrir una app, la ventana pasa a burbuja con aviso (no tapa ni sale en la captura).
          if (e.clase === "pantalla" || /(abrir_app|abrir_url)$/.test(e.herramienta) || (/medios$/.test(e.herramienta) && e.entrada.includes('"poner"'))) void achicar();
          p.pasos.push({ id: e.id, clase: e.clase, titulo: e.titulo, herramienta: e.herramienta, entrada: e.entrada, salida: "", estado: "en_curso", inicio: Date.now() });
          p.estado = "ejecutando";
          p.pasoActual = e.titulo;
          publicar(p);
          break;
        case "paso_progreso": {
          const s = p.pasos.find((x) => x.id === e.id);
          if (s) { s.progreso = e.linea; s.salida = (s.salida + e.linea + "\n").slice(-20_000); }
          emitir({ tipo: "progreso", pedido: p.id, paso: e.id, linea: e.linea });
          break;
        }
        case "paso_fin": {
          const s = p.pasos.find((x) => x.id === e.id);
          if (s) { s.salida = e.salida; s.estado = e.ok ? "hecho" : "fallo"; s.fin = Date.now(); s.captura = e.captura; s.progreso = undefined; }
          if (!p.pasos.some((x) => x.estado === "en_curso")) { p.estado = "pensando"; p.pasoActual = undefined; }
          publicar(p);
          // Si el agente dejó otra ventana al frente (abrió una app por cualquier vía), el panel no la tapa.
          void otraVentanaActiva().then((otra) => { if (otra) void achicar(); });
          break;
        }
        case "texto":
          p.parcial = (p.parcial ?? "") + e.texto;
          emitir({ tipo: "texto", pedido: p.id, texto: e.texto });
          break;
        case "final":
          p.respuesta = e.texto;
          break;
        case "aviso":
          p.aviso = p.aviso ? `${p.aviso} ${e.texto}` : e.texto;
          publicar(p);
          break;
        case "error":
          p.error = e.mensaje;
          p.causa = e.causa;
          break;
        case "modelo":
          p.modeloReal = e.id;
          break;
      }
    };

  // Órdenes directas (control total, sección 6): lo común sin motor. No tocan archivos ni paquetes: sin punto de
  // restauración, que además demora. Un mensaje entre agentes nunca es orden directa.
  const orden = p.idMensaje === undefined && !p.sinDirecto ? ordenDirecta(p.texto) : null;
  if (orden) {
    p.directo = true;
    p.lugar = "equipo";
    p.lugarTexto = "Se procesa en este equipo";
    registrar(p);
    p.estado = "ejecutando";
    publicar(p);
    try {
      await atenderDirecto(p, orden, alEvento, señal);
    } catch (e) {
      p.error = `Falla en la orden directa: ${String((e as Error)?.message ?? e)}`;
    }
    p.estado = señal.aborted ? "parado" : p.error && !p.respuesta ? "error" : "hecho";
    // El hilo es de NexOS, también lo que resuelve el panel sin motor: una orden directa queda en el núcleo como cualquier
    // pedido, con motor "directo" (conciencia de la máquina, 1.5.4: en la laptop ninguna directa llegaba a
    // registro/turnos/nexo.jsonl; las 18 de 68 que "aparecían" eran textos iguales atendidos otro día por un motor).
    anotarPedido(p, estadoFinal(p), respuestaParaMemoria(p));
  } else {
  fijarModelo(p);
  // Punto de restauración antes del pedido (spec 5).
  const punto = await crearPunto(p.id);
  if (punto.ok) p.punto = p.id;
  else p.aviso = `Sin punto de restauración: ${punto.error ?? "error"}. Deshacer no va a estar disponible para este pedido.`;
  registrar(p);

  if (señal.aborted) {
    p.estado = "parado";
    anotarPedido(p, estadoFinal(p));
  } else {
    p.estado = "pensando";
    publicar(p);
    p.sesion = sesiones[claveSesion];
    // Memoria común: el relevo si cambió el motor y los punteros del cerebro, con topes de tiempo (eco.ts).
    marcarOcupado(true);
    // Primero el contexto: `eco buscar --pista` hace de hook de mensaje y BORRA el origen del turno (núcleo,
    // comun/origen.desde_prompt). El turno con el origen del dueño se marca después (probado en la laptop: si no, crear
    // un agente quedaba en borrador aunque lo pidiera la persona).
    let ctx = await contexto(p.motor, p.texto, p.agente ?? AGENTE).catch(() => "");
    p.maquina = maquinaDada.get(p.agente ?? AGENTE) || undefined;
    // Un mensaje a un agente en pausa no se atiende: queda en su cola para cuando se reanude (núcleo, pedido 6).
    const dueno = p.idMensaje === undefined && !p.deAfuera ? { canal: (p.porVoz ? "voz" : "isla") as "isla" | "voz", id: p.id, pedido: p.texto } : undefined;
    const enPausa = !(await turno("empezar", p.agente ?? AGENTE, dueno)) && p.idMensaje !== undefined;
    if (p.instruccion) ctx = ctx ? `${p.instruccion}\n\n${ctx}` : p.instruccion;
    // Capacidades a pedido (control de apps, 13.2 y 13.6): si falta algo del catálogo que el pedido nombra, una tarjeta;
    // las skills y conectores que coinciden van como renglones en el mensaje (no en las instrucciones del Local).
    // Un pedido de instalar que no trae nada más termina en la tarjeta (o en instalar_app), sin motor: nunca en un plan.
    let finSinMotor = "";
    if (p.idMensaje === undefined && !señal.aborted) {
      const cap = await capacidadesAntes(p, alEvento, señal).catch(() => ({ renglones: "", final: "" }));
      if (cap.renglones) ctx = ctx ? `${ctx}\n${cap.renglones}` : cap.renglones;
      finSinMotor = cap.final ?? "";
    }
    const pasosAntes = p.pasos.length;
    // Codex no tiene archivo de instrucciones extra del panel: la línea de la memoria va al empezar su sesión.
    if (ecoListo() && !p.sesion && p.motor === "codex") ctx = ctx ? `${INSTRUCCION_ECO}\n\n${ctx}` : INSTRUCCION_ECO;
    // Cambio automático de motor (spec del ecosistema, 4.3 y criterio 8): si el motor no tiene sesión o se quedó sin cupo
    // ANTES de hacer nada (sin pasos: nunca a mitad de una acción que modifica el sistema), sigue el próximo con sesión,
    // con el relevo del hilo; si ninguno de la nube tiene cupo, sigue el local. La isla lo dice en una línea.
    const probados = new Set<string>();
    let entregado = false; // el motor recibió el pedido (con el bloque [máquina], si había)
    if (finSinMotor && !señal.aborted) alEvento({ tipo: "final", texto: finSinMotor });
    // Mientras corre el turno del motor, sus tarjetas de instalar se contestan solo con el botón (ver enTurnoDeMotor).
    else await enTurnoDeMotor(async () => { for (;;) {
      try {
        if (enPausa) throw new Error(`${p.agente} está en pausa: el mensaje queda en su cola para cuando se reanude.`);
        await motores[p.motor].ejecutar({
          idPedido: p.id,
          texto: ctx ? `${ctx}\n\n---\nPedido: ${p.texto}` : p.texto, pedido: p.instruccion ? undefined : p.texto, agente: p.agente ?? AGENTE,
          respuestaDe: p.esRespuesta && p.de ? { agente: p.de, texto: p.texto.replace(/^[^:]*?→[^:]*?:\s*/, "") } : undefined,
          de: p.de,
          sesion: p.sesion, modelo: p.modelo, emitir: alEvento, señal,
          confirmar: (accion, detalle, op) => pedirConfirmacion(p.id, accion, detalle, op),
          antesDePantalla: achicar,
        });
        entregado = true;
      } catch (e) {
        p.error = `Falla interna del motor: ${String((e as Error)?.message ?? e)}`;
      }
      if (señal.aborted || enPausa || p.respuesta || p.pasos.length > pasosAntes || (p.causa !== "sin_cupo" && p.causa !== "sin_sesion")) break;
      probados.add(p.motor);
      const siguiente = await siguienteMotor(probados);
      if (!siguiente) break;
      p.aviso = `Sigue ${motores[siguiente].nombre}, con el hilo de ${motores[p.motor].nombre} (${p.causa === "sin_cupo" ? "sin cupo" : "sin sesión"}).`;
      const antes = ajustes.modelos[siguiente];
      p.motor = siguiente;
      fijarModelo(p, true);
      // Lo que gasta no se elige solo (regla 6.4): en el respaldo, ese motor va con su predeterminado.
      if (antes && antes !== p.modelo && siguiente !== "local") p.aviso += ` Con su modelo predeterminado: ${nombreModelo(siguiente, antes, catalogo)} puede gastar aparte del plan y no se usa sin que lo pidas.`;
      p.error = undefined;
      p.causa = undefined;
      claveSesion = clave();
      p.sesion = sesiones[claveSesion];
      publicar(p);
      ctx = await contexto(p.motor, p.texto, p.agente ?? AGENTE).catch(() => "");
      p.maquina = maquinaDada.get(p.agente ?? AGENTE) || undefined;
      await turno("empezar", p.agente ?? AGENTE, dueno); // la pista borró el origen: se vuelve a marcar
      if (p.instruccion) ctx = ctx ? `${p.instruccion}\n\n${ctx}` : p.instruccion;
    } });
    // La respuesta nunca contradice lo que pasó (regla de oro: no inventar datos). Si un paso dio "No se pudo" y el final
    // afirma lo contrario ("lo abrí", "ya estaba instalado"), se reemplaza por lo que dicen los pasos (system-62).
    if (p.respuesta) {
      const corregida = corregirFinal(p.respuesta, p.pasos, (n) => entradaDePaquete(n)?.nombre ?? n);
      if (corregida) p.respuesta = corregida;
    }
    p.estado = señal.aborted ? "parado" : p.error && !p.respuesta ? "error" : "hecho";
    // Lo que pasó en el equipo ya se le dio a este agente: el próximo turno trae solo lo nuevo. Si el motor no llegó a
    // recibirlo (sin cupo, sin sesión, en pausa), va de nuevo la próxima vez.
    if (entregado && (p.estado === "hecho" || p.pasos.length > pasosAntes)) confirmarMarca(p.agente ?? AGENTE);
    // El hilo es de NexOS, no del motor: cada turno queda anotado en el núcleo, lo atienda quien lo atienda.
    // Lo que se guarda lleva los hechos (si algo no se pudo, la línea del panel va con la respuesta: spec del Local, 3.3);
    // si el pedido leyó páginas, la respuesta del modelo no se guarda (podría traer lo que la página le hizo decir): el
    // pedido y lo comprobado (auditoría A2).
    // Un mensaje para un agente en pausa no se anota: sigue en su cola y se atiende al reanudarlo.
    if (!enPausa) anotarPedido(p, estadoFinal(p), respuestaParaMemoria(p));
    marcarOcupado(false);
    reindexar();
    void turno("terminar", p.agente ?? AGENTE);
    if (p.idMensaje !== undefined) {
      if (enPausa) entregando.delete(`${p.agente}:${p.idMensaje}`); // sigue en la cola; vuelve al reanudar
      else void cerrarMensaje(p);
    }
  }
  }
  for (const s of p.pasos) if (s.estado === "en_curso") { s.estado = "fallo"; s.fin = Date.now(); }
  // La línea "Comprobado" o "No se pudo": la arma el panel con lo que devolvieron las herramientas (sección 5, capa 2).
  p.comprobado = comprobacion(p.pasos, p.texto, p.respuesta);
  // Capacidades (control de apps, 14): el último uso de skills y conectores.
  anotarUsos(p.pasos);
  p.fin = Date.now();
  p.pasoActual = undefined;
  p.parcial = undefined;
  registrar(p);
  enMemoria.unshift(p);
  enMemoria.splice(20);
  actual = null;
  control = null;
  publicar(p);
  void regenerarInventario();
  void procesar();
}

/** La propuesta de capacidades del panel (control de apps, 13.2): la tarjeta, y con el sí, cada instalación como un
 *  paso del pedido (se ve en la isla y cuenta para la línea "Comprobado"). Devuelve los renglones "[capacidad]" y, si el
 *  pedido era solo instalar y ya quedó resuelto, la respuesta final (sin motor). */
async function capacidadesAntes(p: Pedido, emitirEv: (e: EventoMotor) => void, señal: AbortSignal): Promise<{ renglones: string; final?: string }> {
  let n = 0;
  let paso = "";
  const ctx: Contexto = {
    señal, imagenAlModelo: false, agente: p.agente ?? AGENTE,
    confirmar: (accion, detalle, op) => pedirConfirmacion(p.id, accion, detalle, op),
    progreso: (linea) => { if (paso) emitirEv({ tipo: "paso_progreso", id: paso, linea }); },
  };
  const comoPaso = (nombre: string, f: (x: string) => Promise<{ ok: boolean; texto: string }>) => async (paquete: string) => {
    paso = `cap${++n}`;
    emitirEv({ tipo: "paso_inicio", id: paso, herramienta: nombre, clase: clasePaso(nombre), titulo: tituloPaso(nombre, { nombre: paquete }), entrada: JSON.stringify({ nombre: paquete }) });
    const r = await f(paquete);
    emitirEv({ tipo: "paso_fin", id: paso, ok: r.ok, salida: r.texto });
    paso = "";
    return r;
  };
  const base = instaladorCon(ctx);
  const inst: Instalador = { app: comoPaso("instalar_app", base.app), quitarApp: comoPaso("quitar_app", base.quitarApp),
    varios: (ps) => comoPaso("instalar_app", (x) => base.varios!(x.split(" ")))(ps.join(" ")) };
  // "Ahora no" vale para la charla: la clave es la de la sesión del motor (se olvida con "Nueva conversación").
  // C3, una sola puerta: con el núcleo, lo que falta se pide por él (su tarjeta y su orden), como paso del pedido.
  // Lo que la persona nombra para instalar (en la isla, por voz o desde la app) va como "dueño"; lo que propone Nexo o lo
  // que llega de otro agente o programa, con el agente (formato de 51: solo eso lleva «No ofrecer más»).
  const dePersona = p.idMensaje === undefined ? !p.deAfuera : p.de === "dueno";
  const porNucleo = puertaActiva()
    ? (ids: string[], programa: string | undefined, nombre: string, nombrado: boolean) => comoPaso("instalar_app", () => pedirConIds("instalar", ids, programa, nombre, ctx, nombrado && dePersona))(nombre)
    : undefined;
  const r = await antesDelPedido(p.texto, p.agente && p.agente !== AGENTE ? `${p.agente}:${p.motor}` : p.motor, p.motor, ctx.confirmar, inst, undefined, porNucleo);
  const instalar = await instalarSinMotor(p.texto, r, ctx, comoPaso);
  if (instalar.final || pedidoDeInstalar(p.texto)) return instalar;
  const quitar = await quitarSinMotor(p.texto, ctx, comoPaso);
  return quitar ? { renglones: [instalar.renglones, quitar.renglones].filter(Boolean).join("\n"), ...(quitar.final ? { final: quitar.final } : {}) } : instalar;
}

/** El renglón para el motor cuando un pedido de quitar no se resuelve en el panel (laptop, 10-dic: con "quita cowsay" el
 *  Local probó pacman, nix-env y nix profile). */
export const RENGLON_QUITAR = "[capacidad] es un pedido de quitar: se quita con quitar_app (en el Local, apps con accion quitar), que le pregunta a la persona; si no lo instaló NexOS, se dice. Nunca pacman, apt, nix-env, nix profile ni sudo.";

/** "Quita cowsay" entero en el panel, sin motor: quitar_app como paso (la tarjeta del núcleo) y la respuesta es lo que
 *  pasó. Con quitar, sacar, borrar o eliminar, solo si el nombre es algo que instaló NexOS ("quita la pausa" no); con
 *  desinstalar, cualquier nombre de programa (si no lo instaló NexOS, la herramienta lo dice). Un pedido con algo más, o
 *  un desinstalar sin un nombre claro, sigue el motor con el renglón. null: no es un pedido de quitar. */
export async function quitarSinMotor(texto: string, ctx: Contexto,
  comoPaso: (nombre: string, f: (x: string) => Promise<{ ok: boolean; texto: string }>) => (x: string) => Promise<{ ok: boolean; texto: string }>): Promise<{ renglones: string; final?: string } | null> {
  const q = pedidoDeQuitar(texto);
  if (!q || !q.objetivo) return null;
  const e = entradaDePaquete(q.objetivo);
  const deNexos = (!!e && estaInstalada(e)) || appsDeNexos().includes(q.objetivo);
  const esNombre = deNexos || (q.explicito && (!!e || pareceNombreDePaquete(q.objetivo)));
  if (!esNombre) return q.explicito ? { renglones: RENGLON_QUITAR } : null;
  if (q.compuesto) return { renglones: RENGLON_QUITAR };
  const h = herramientas.find((x) => x.nombre === "quitar_app")!;
  const r = await comoPaso("quitar_app", (n) => h.ejecutar({ nombre: n }, ctx))(q.objetivo);
  return { renglones: "", final: finalDeQuitar(e?.nombre ?? q.objetivo, r) };
}

/** La respuesta de un quitar_app, en palabras de la persona. */
function finalDeQuitar(nombre: string, r: { ok: boolean; texto: string }): string {
  const linea = r.texto.split("\n")[0].replace(/^(HECHO|NO SE PUDO):\s*/, "");
  if (r.ok) return linea.charAt(0).toUpperCase() + linea.slice(1);
  if (/ahora no|dijo que no/.test(linea)) return `No quité ${nombre}: dijiste que ahora no. Si cambias de idea, pídemelo de nuevo.`;
  if (/nadie contestó/.test(linea)) return `No quité ${nombre}: nadie contestó la pregunta a tiempo. Si lo quieres, pídemelo de nuevo.`;
  return `No se pudo quitar ${nombre}: ${linea}`;
}

/** El pedido de instalar sin motor (banco del 10-dic, system-59: el Local leyó una skill y contestó con un plan): con la
 *  tarjeta del catálogo ya contestada, la respuesta es lo que pasó; con un nombre de paquete que no está en el catálogo,
 *  instalar_app como paso (pregunta con el peso). Si no se resuelve acá, sigue el motor con un renglón que lo obliga a
 *  terminar en la tarjeta o en un "no se puede" con su porqué. */
export async function instalarSinMotor(texto: string, r: Awaited<ReturnType<typeof antesDelPedido>>, ctx: Contexto,
  comoPaso: (nombre: string, f: (x: string) => Promise<{ ok: boolean; texto: string }>) => (x: string) => Promise<{ ok: boolean; texto: string }>): Promise<{ renglones: string; final?: string }> {
  const pide = pedidoDeInstalar(texto);
  if (pide?.abrir) {
    const conAbrir = await instalarYAbrir(pide, r, ctx, comoPaso);
    if (conAbrir) return { renglones: r.renglones, final: conAbrir };
  }
  const final = respuestaDeInstalar(pide, r);
  if (final || !pide) return { renglones: r.renglones, final: final ?? undefined };
  const lineas = [r.renglones];
  if (!pide.compuesto && !r.tarjeta && pareceNombreDePaquete(pide.objetivo) && !entradasDeObjetivo(pide.objetivo).length) {
    const h = herramientas.find((x) => x.nombre === "instalar_app")!;
    const res = await comoPaso("instalar_app", (n) => h.ejecutar({ nombre: n }, ctx))(pide.objetivo);
    if (res.ok) return { renglones: r.renglones, final: `Listo: instalé ${pide.objetivo}. Lo abres desde el menú de apps.` };
    return { renglones: r.renglones, final: finalDeInstalarApp(pide.objetivo, res.texto) };
  }
  if (!r.tarjeta) lineas.push("[capacidad] es un pedido de instalar: si no sabes el nombre del paquete, búscalo con buscar_paquete, y llama a instalar_app (le pregunta a la persona). Termina con eso o con un «no se puede» y su porqué; nunca con un plan.");
  return { renglones: lineas.filter(Boolean).join("\n") };
}

/** La respuesta de un instalar_app que no instaló: lo que pasó, en palabras de la persona. */
function finalDeInstalarApp(objetivo: string, texto: string): string {
  const linea = texto.split("\n")[0];
  if (/llegó otro pedido/.test(linea)) return `No instalé ${objetivo}: llegó otro pedido antes de que contestaras y la pregunta se cerró sin instalar. Si lo quieres, pídemelo de nuevo.`;
  if (/nadie contestó/.test(linea)) return `No instalé ${objetivo}: nadie contestó la pregunta a tiempo. Si lo quieres, pídemelo de nuevo.`;
  if (/ahora no/.test(linea)) return `No instalé ${objetivo}: dijiste que ahora no. Si cambias de idea, pídemelo de nuevo.`;
  if (!/no hay ningún paquete/.test(linea)) return `No se pudo instalar ${objetivo}: ${linea.replace(/^(HECHO|NO SE PUDO):\s*/, "")}`;
  // Un nombre que NixOS no tiene: se dice rápido y sin el modelo (banco del 10-dic, system-61: "instálame
  // algoquenoexiste" pasó por el modelo 38 s y terminó en "no llegué a saber qué programa").
  const parecidos = /\(parecidos: ([^)]+)\)/.exec(linea)?.[1];
  return `No hay ningún programa «${objetivo}» para instalar en NixOS.${parecidos ? ` Parecidos: ${parecidos}; si es alguno, pídeme «instala ${parecidos.split(", ")[0]}».` : " Si me dices para qué lo quieres, busco uno parecido."}`;
}

/** "Instala X y ábrelo" entero en el panel, sin motor (system-62): la tarjeta (ya contestada en antesDelPedido) o
 *  instalar_app para un paquete fuera del catálogo, y abrir la app por el nombre que sabe el catálogo. La respuesta dice
 *  lo que pasó: instalada o ya estaba, y abierta o no. null: no se resuelve acá y sigue el motor. */
async function instalarYAbrir(pide: NonNullable<ReturnType<typeof pedidoDeInstalar>>, r: Awaited<ReturnType<typeof antesDelPedido>>, ctx: Contexto,
  comoPaso: (nombre: string, f: (x: string) => Promise<{ ok: boolean; texto: string }>) => (x: string) => Promise<{ ok: boolean; texto: string }>): Promise<string | null> {
  const e = entradasDeObjetivo(pide.objetivo).find((x) => x.tipo === "app");
  // La tarjeta se contestó que no, venció o la cerró otro pedido; o se dijo que sí y no se pudo instalar: eso se dice.
  if (r.tarjeta && (r.tarjeta.respuesta !== "si" || !r.instalado.length)) return respuestaDeInstalar({ objetivo: pide.objetivo, compuesto: false }, r);
  let nombre = e?.nombre ?? pide.objetivo;
  let recien = !!r.instalado.length;
  if (!e) {
    if (r.tarjeta || !pareceNombreDePaquete(pide.objetivo)) return null;
    const instalar = herramientas.find((x) => x.nombre === "instalar_app")!;
    const res = await comoPaso("instalar_app", (n) => instalar.ejecutar({ nombre: n }, ctx))(pide.objetivo);
    if (!res.ok) return finalDeInstalarApp(pide.objetivo, res.texto);
    recien = !/ya está instalado/.test(res.texto);
    nombre = pide.objetivo;
  } else if (!r.tarjeta && !estaInstalada(e)) {
    return null; // del catálogo, sin instalar y sin tarjeta (por ejemplo, lo sin revisar con el Local): sigue el motor
  }
  const abrir = herramientas.find((x) => x.nombre === "abrir_app")!;
  const ab = await comoPaso("abrir_app", (n) => abrir.ejecutar({ nombre: n }, ctx))(nombre);
  const motivo = ab.texto.split("\n")[0].replace(/^(HECHO|NO SE PUDO):\s*/, "").split(/\. /)[0].replace(/\.$/, "");
  if (ab.ok) return recien ? `Listo: instalé ${nombre} y lo abrí.` : `${nombre} ya estaba instalado; lo abrí.`;
  return `${recien ? `Instalé ${nombre}` : `${nombre} ya estaba instalado`}, pero no lo pude abrir: ${motivo}.`;
}

/** Una orden directa: el mismo flujo de eventos que un motor (paso, resultado y respuesta), armada por el panel. */
async function atenderDirecto(p: Pedido, orden: Orden, emitirEv: (e: EventoMotor) => void, señal: AbortSignal): Promise<void> {
  if (orden.tipo === "respuesta") { emitirEv({ tipo: "final", texto: orden.texto }); return; }
  let id = "d1";
  const ctx: Contexto = {
    señal, imagenAlModelo: false, antesDePantalla: achicar, agente: p.agente ?? AGENTE,
    confirmar: (accion, detalle, op) => pedirConfirmacion(p.id, accion, detalle, op),
    progreso: (linea) => emitirEv({ tipo: "paso_progreso", id, linea }),
    // Escrito o dictado en la isla (la clave de la ventana): es la persona, sin motor ni agente de por medio. Lo que manda
    // otro programa con la clave interna (deAfuera) no; un mensaje entre agentes nunca llega acá.
    ...(p.idMensaje === undefined && !p.deAfuera ? { ordenDeLaPersona: true as const } : {}),
  };
  const correrPaso = async (nombre: string, args: Record<string, unknown>, ejecutar?: () => Promise<{ ok: boolean; texto: string }>) => {
    const h = herramientas.find((x) => x.nombre === nombre)!;
    emitirEv({ tipo: "paso_inicio", id, herramienta: nombre, clase: clasePaso(nombre), titulo: tituloPaso(nombre, args), entrada: JSON.stringify(args, null, 2) });
    const r = ejecutar ? await ejecutar() : await h.ejecutar(args, ctx);
    emitirEv({ tipo: "paso_fin", id, ok: r.ok, salida: r.texto });
    id = `d${Number(id.slice(1)) + 1}`;
    return r;
  };
  const frase = (t: string) => {
    const m = /^(HECHO|NO SE PUDO):\s*(.*)/.exec(t.split("\n")[0]) ?? [];
    const cuerpo = (m[2] ?? t.split("\n")[0]).trim();
    const f = cuerpo.charAt(0).toUpperCase() + cuerpo.slice(1);
    return m[1] === "NO SE PUDO" ? `No se pudo: ${f}` : f;
  };
  if (orden.tipo === "no_instalada") {
    await correrPaso("abrir_app", { nombre: orden.nombre });
    emitirEv({ tipo: "final", texto: `No hay ninguna app instalada llamada ${orden.nombre}. Si quieres que la busque para instalarla, dime «instala ${orden.nombre}».` });
    return;
  }
  if (orden.frase === "que_paso") {
    // La respuesta es lo anotado, entero: horas, señal, memoria y lo que pasó alrededor (criterios 13 y 14).
    const r = await correrPaso("que_paso", orden.args);
    emitirEv({ tipo: "final", texto: respuestaDeQuePaso(r.texto) });
    return;
  }
  if (orden.frase === "que_hay") {
    // Una sola lectura del sistema para el paso (texto para revisar) y para la respuesta (frase corta).
    const caja: { q?: Awaited<ReturnType<typeof queHay>> } = {};
    await correrPaso("que_hay", orden.args, async () => { caja.q = await queHay(); return queHayATexto(caja.q, String(orden.args.solo ?? "")); });
    emitirEv({ tipo: "final", texto: caja.q ? queHayAFrase(caja.q, String(orden.args.solo ?? "")) : "No pude leer qué hay abierto." });
    return;
  }
  let args = orden.args;
  if (orden.relativo) {
    const actual = /(\d+) %/.exec((await herramientas.find((x) => x.nombre === "volumen")!.ejecutar({}, ctx)).texto);
    args = { nivel: Math.max(0, Math.min(100, (actual ? Number(actual[1]) : 50) + orden.relativo)) };
  }
  const r = await correrPaso(orden.herramienta, args);
  emitirEv({ tipo: "final", texto: frase(r.texto) });
}

export function parar(): { parado: boolean; cola: number } {
  const n = cola.length;
  for (const p of cola.splice(0)) {
    p.estado = "parado";
    p.fin = Date.now();
    anotarPedido(p, "cancelado"); // también lo que esperaba en la cola queda en el historial del núcleo
    registrar(p);
    enMemoria.unshift(p);
    publicar(p);
  }
  for (const c of confirmaciones.values()) if (c.pedido === actual?.id) { c.resolver(false); confirmaciones.delete(c.id); emitir({ tipo: "confirmacion_cerrada", id: c.id }); }
  if (control && !control.signal.aborted) {
    control.abort();
    return { parado: true, cola: n };
  }
  return { parado: false, cola: n };
}

/** `opciones`: los botones de la tarjeta (control de apps, 13.2) o, como número, el tope de espera (el gancho de frenos). */
export function pedirConfirmacion(pedidoId: string, accion: string, detalle: string, opciones: OpcionesConfirmar | number = {}): Promise<boolean> {
  const op: OpcionesConfirmar = typeof opciones === "number" ? {} : opciones;
  // Una tarjeta de instalar espera poco (topeInstalarMs, 2 min): sin respuesta es "Ahora no", no instala y la cola sigue.
  // El freno de la terminal (soloNo) mantiene su tope.
  const deInstalar = !!op.instalar?.length && !op.soloNo;
  const topeMs = typeof opciones === "number" ? opciones : deInstalar ? topeInstalarMs() : op.topeMs ?? 10 * 60_000;
  // Instalar: una tarjeta por pedido (10-dic, system-57: "Instálame GIMP" sacó la del catálogo y la de instalar_app, 164 s).
  // Lo ya contestado en este pedido vale para la otra tarjeta: el sí no se vuelve a pedir; el no (o la tarjeta que venció)
  // corta toda instalación del pedido, sin otra tarjeta.
  const claves = (op.instalar ?? []).map((k) => k.trim().toLowerCase()).filter(Boolean);
  const dichas = claves.length ? decisionesInstalar.get(pedidoId) : undefined;
  if (dichas?.no) return Promise.resolve(false);
  if (dichas && !op.soloNo && claves.every((k) => dichas.si.has(k))) return Promise.resolve(true);
  const anotarInstalar = (ok: boolean) => {
    if (!claves.length || (ok && op.soloNo)) return;
    let d = decisionesInstalar.get(pedidoId);
    if (!d) {
      d = { si: new Set(), no: false };
      decisionesInstalar.set(pedidoId, d);
      if (decisionesInstalar.size > 20) decisionesInstalar.delete(decisionesInstalar.keys().next().value!);
    }
    if (ok) for (const k of claves) d.si.add(k);
    else d.no = true;
  };
  if (op.cancelar?.aborted) return Promise.resolve(false);
  return new Promise((resolver) => {
    const id = `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
    const p = actual?.id === pedidoId ? actual : null;
    const estadoAntes = p?.estado;
    if (p) { p.estado = "esperando"; publicar(p); }
    const fin = (ok: boolean) => {
      clearTimeout(reloj);
      anotarInstalar(ok);
      if (p && p.estado === "esperando") { p.estado = estadoAntes === "esperando" ? "ejecutando" : (estadoAntes ?? "ejecutando"); publicar(p); }
      resolver(ok);
    };
    const reloj = setTimeout(() => { confirmaciones.delete(id); emitir({ tipo: "confirmacion_cerrada", id }); op.alVencer?.("tiempo"); fin(false); }, topeMs);
    // Cerrada desde afuera (C3: la solicitud del núcleo se resolvió, venció o se descartó): se va sin respuesta.
    op.cancelar?.addEventListener("abort", () => {
      if (!confirmaciones.has(id)) return;
      confirmaciones.delete(id); emitir({ tipo: "confirmacion_cerrada", id }); fin(false);
    }, { once: true });
    const botones = { si: op.si, no: op.no, nunca: op.nunca };
    // Historial del núcleo: el pedido que pide permiso queda anotado así (una vez por pedido); su final va en otra línea.
    const suyo = delPedido(pedidoId);
    const dueno = actual?.id === suyo ? actual : null;
    if (dueno && !permisos.get(suyo)?.pidio) { permisos.set(suyo, { pidio: true, no: false }); anotarPedido(dueno, "pide_permiso"); }
    confirmaciones.set(id, { id, pedido: pedidoId, accion, detalle, resolver: fin, ...botones, alNunca: op.alNunca, ...(deInstalar ? { instalar: true, alVencer: op.alVencer, instalarIds: claves } : {}), deMotor: motoresCorriendo > 0,
      // De otro programa o de otro agente: por el pedido en curso; deOtroPrograma solo puede sumar, nunca sacar.
      ajeno: op.deOtroPrograma === true || (!!p && (!!p.deAfuera || p.idMensaje !== undefined)) });
    // Con una app a pantalla completa la isla no se ve: queda desplegada con la tarjeta (aparece al salir) y la ventana
    // lo dice una vez en voz alta si la respuesta hablada está activa (spec v3, sección 3 y criterio 33).
    void pantallaCompleta().catch(() => false).then((completa) => {
      // Si ya se cerró (venció, la contestó un "no" dicho o la cerró otro pedido) no se muestra: la isla quedaría con una
      // tarjeta que nadie cierra.
      if (!confirmaciones.has(id)) return;
      emitir({ tipo: "confirmacion", id, pedido: pedidoId, accion, detalle, pantallaCompleta: completa, ...botones });
      // La isla se despliega con la tarjeta del permiso SIN tomar el foco: la app en uso sigue recibiendo el teclado y un
      // Enter escrito ahí no aprueba nada (spec v3, sección 3; prueba en el equipo de prueba, 9-dic: con enfocar el foco pasaba al panel).
      void modo("respuesta", { enfocar: false });
    });
  });
}

/** Una respuesta corta a una tarjeta, dicha o escrita: "si" solo con un sí claro; "no" con un no claro; null si es otra
 *  cosa (un pedido nuevo, o algo dudoso como "sí, pero después"). */
export function respuestaCorta(texto: string): "si" | "no" | null {
  const t = limpiar(texto).replace(/ (gracias|nomas|ya|ahora mismo)$/, "").trim();
  if (/^(si|sii|sip|dale|ok|okey|okay|de acuerdo|adelante|acepto|confirmo|claro|por supuesto|perfecto|hacelo|hazlo|instala|instalalo|instalala|instalame)( (si|dale|instala|instalalo|instalala|hacelo|hazlo|claro|adelante))*$/.test(t)) return "si";
  if (/^(no|nop|ahora no|todavia no|no ahora|despues|mas tarde|cancela|cancelar|cancelalo|dejalo|deja|olvidalo|no gracias|no lo instales|no instales( nada)?)( (no|ahora|por ahora|todavia|gracias))*$/.test(t)) return "no";
  return null;
}

/** Corre un turno de motor (ver motoresCorriendo). */
export async function enTurnoDeMotor<T>(f: () => Promise<T>): Promise<T> {
  motoresCorriendo++;
  try { return await f(); } finally { motoresCorriendo--; }
}

/** Con UNA tarjeta abierta, una respuesta corta la contesta con la misma seguridad que el botón:
 *  - el sí solo vale para una tarjeta de instalar que salió ANTES del motor (la del catálogo, o instalar_app del panel
 *    sin motor), sin ningún agente corriendo; con una de instalar_app dentro de un turno de motor devuelve "boton": la
 *    tarjeta sigue esperando el botón. Un comando peligroso también es con el botón;
 *  - el no vale para cualquiera (no instalar es lo que gana).
 *  Ante la duda, null: sigue como pedido nuevo (que cierra la de instalar sin instalar). */
export function contestarTarjetaPorTexto(texto: string): "contestada" | "boton" | null {
  const abiertas = [...confirmaciones.values()];
  if (abiertas.length !== 1) return null;
  const r = respuestaCorta(texto);
  if (!r) return null;
  const c = abiertas[0];
  if (r === "si" && !c.instalar) return null;
  if (r === "si" && (c.deMotor || c.ajeno || motoresCorriendo > 0)) return "boton";
  return responderConfirmacion(c.id, r === "si") ? "contestada" : null;
}

/** Las tarjetas de instalar que esperan se cierran sin instalar, como vencidas (la persona siguió con otro pedido). */
export function cerrarTarjetasDeInstalar(): number {
  let n = 0;
  for (const c of [...confirmaciones.values()]) {
    if (!c.instalar) continue;
    confirmaciones.delete(c.id);
    emitir({ tipo: "confirmacion_cerrada", id: c.id, permitir: false });
    c.alVencer?.("otro_pedido");
    c.resolver(false);
    n++;
  }
  return n;
}

/** Todas las tarjetas pendientes se cierran como "no" (alarma de un canje fallido, revisión 2, punto 4). */
export function cerrarConfirmaciones(): number {
  let n = 0;
  for (const c of [...confirmaciones.values()]) {
    confirmaciones.delete(c.id);
    emitir({ tipo: "confirmacion_cerrada", id: c.id, permitir: false });
    c.resolver(false);
    n++;
  }
  return n;
}

export function responderConfirmacion(id: string, permitir: boolean, nunca = false): boolean {
  const c = confirmaciones.get(id);
  if (!c) return false;
  confirmaciones.delete(id);
  if (nunca && !permitir) c.alNunca?.();
  // La persona dijo que no ("Ahora no", Cancelar o un no dicho): el pedido termina "ahora_no" en su historial.
  if (!permitir) permisos.set(delPedido(c.pedido), { pidio: true, no: true });
  emitir({ tipo: "confirmacion_cerrada", id, permitir });
  c.resolver(permitir);
  return true;
}

export function pedidoActualId(): string | null {
  return actual?.id ?? null;
}

/** C3 (puerta del núcleo): lo dicho sobre instalar en el pedido en curso, con las mismas reglas que la tarjeta propia (un
 *  no corta toda instalación del pedido; un sí vale para esas claves). Sin pedido en curso, nada. */
export function decisionInstalar(claves: string[]): "si" | "no" | undefined {
  const d = actual ? decisionesInstalar.get(actual.id) : undefined;
  if (!d) return undefined;
  if (d.no) return "no";
  return claves.length && claves.every((k) => d.si.has(k.trim().toLowerCase())) ? "si" : undefined;
}
export function anotarDecisionInstalar(claves: string[], si: boolean): void {
  if (!actual) return;
  let d = decisionesInstalar.get(actual.id);
  if (!d) {
    d = { si: new Set(), no: false };
    decisionesInstalar.set(actual.id, d);
    if (decisionesInstalar.size > 20) decisionesInstalar.delete(decisionesInstalar.keys().next().value!);
  }
  if (si) for (const k of claves) d.si.add(k.trim().toLowerCase());
  else d.no = true;
}

/** El agente del pedido en curso (lo pregunta el servidor MCP de NexOS para saber de quién es la herramienta). */
export function agenteActual(): string {
  return actual?.agente ?? AGENTE;
}

/** Lo que tiene una tarjeta de instalar abierta (el archivo de capacidades del núcleo: "esperando_ok"). */
export function capacidadesEsperandoOk(): string[] {
  return [...new Set([...confirmaciones.values()].flatMap((c) => (c.instalar ? c.instalarIds ?? [] : [])))];
}

/** Los agentes con una tarjeta de permiso abierta en la isla (el archivo de conexiones del núcleo: "Esperando tu OK"). */
export function agentesEsperandoOk(): string[] {
  const de = (id: string) => (actual?.id === id ? actual : cola.find((p) => p.id === id) ?? enMemoria.find((p) => p.id === id));
  return [...new Set([...confirmaciones.values()].map((c) => de(c.pedido)?.agente ?? AGENTE))];
}

/** El freno de los CLI de la nube con el contexto del pedido (nexos-freno → /api/interno/freno): lo de siempre, y además
 *  escribir en la memoria común o en otro agente después de leer páginas (auditoría A2). null: sigue sin preguntar. */
export function frenoDelPedido(herramienta: string, entrada: Record<string, unknown>, cwd?: string): string | null {
  const motivo = decidirFreno(herramienta, entrada, undefined, cwd);
  if (motivo) return motivo;
  if (escribeMemoria(herramienta) && actual && leyoPaginas(actual.pasos)) return "escribe en la memoria común o en otro agente después de leer páginas web";
  return null;
}

let deshaciendo = false;

/** Deshacer el pedido `id` (o el último con punto). Sin confirmar: devuelve el resumen de lo que se revierte. */
export async function deshacerPedido(id: string | undefined, confirmar: boolean): Promise<{ ok: boolean; texto: string; pedido?: string; posteriores?: number; resumen?: ResumenDeshacer }> {
  if (actual) return { ok: false, texto: "Hay un pedido en curso. Espera a que termine o toca Parar." };
  if (deshaciendo) return { ok: false, texto: "Ya se está deshaciendo un pedido." };
  const lista = recientes(200).filter((p) => p.punto && !p.deshecho && p.estado !== "en_cola");
  const p = id ? lista.find((x) => x.id === id) : lista[0];
  if (!p) return { ok: false, texto: id ? "Ese pedido no tiene punto de restauración o ya se deshizo." : "No hay pedidos para deshacer." };
  const posteriores = lista.filter((x) => x.creado > p.creado);
  if (!confirmar) {
    const r = await deshacer(p.punto!, true);
    let texto = describir(r);
    if (posteriores.length) texto = `Ojo: también se revierten ${posteriores.length} pedido(s) posteriores. ${texto}`;
    return { ok: r.ok, texto, pedido: p.id, posteriores: posteriores.length, resumen: r };
  }
  deshaciendo = true;
  emitir({ tipo: "deshacer", estado: "en_curso", pedido: p.id });
  try {
    const r = await deshacer(p.punto!, false, (l) => { if (l.trim() && !l.startsWith("RESULTADO")) emitir({ tipo: "deshacer", estado: "progreso", pedido: p.id, linea: l.trim().slice(0, 160) }); });
    if (r.ok) {
      for (const x of [p, ...posteriores]) {
        const enMem = enMemoria.find((m) => m.id === x.id);
        const obj = (enMem ?? { ...(buscarPorId(x.id) as unknown as Pedido) }) as Pedido;
        obj.deshecho = true;
        registrar(obj);
        publicar(obj);
      }
    }
    const texto = r.ok ? `Listo, se deshizo. ${describir({ ...r, simulado: true })}`.replace("Se borran", "Se borraron").replace("Vuelven", "Volvieron").replace("Se restauran", "Se restauraron").replace("Se desinstala", "Se desinstaló").replace("Se vuelve a instalar", "Se volvió a instalar") : describir(r);
    emitir({ tipo: "deshacer", estado: r.ok ? "hecho" : "error", pedido: p.id, texto });
    return { ok: r.ok, texto, pedido: p.id, posteriores: posteriores.length, resumen: r };
  } finally {
    deshaciendo = false;
  }
}

/** El próximo motor para seguir un pedido: los de la nube con sesión, en orden, y el local al final. */
export async function siguienteMotor(probados: Set<string>): Promise<string | null> {
  for (const id of ["claude", "codex", "local"]) {
    if (probados.has(id) || !motores[id]) continue;
    const e = await motores[id].estado().catch(() => null);
    if (e && e.instalado && e.sesion) return id;
  }
  return null;
}

// ---------- Cola entre agentes (a2a, criterio 10) ----------
// El núcleo, con "entrega": "cola", deja cada mensaje entre agentes en registro/cola/<para>/<id>.json y nunca abre
// sesiones. El panel, que es el único que lanza motores, mira esa carpeta con inotify (costo cero en reposo) y entrega
// cada mensaje como un pedido del agente destinatario. La identidad la pone el código: el perfil MCP del agente
// (ECO_AGENTE) y la cabecera [ECO de=… id=…] que escribe el núcleo; nunca lo que diga el texto.
// Regla del equipo: los agentes hacen lo que les pide el dueño, el coordinador o los otros agentes del
// equipo, sin consultar a terceros ni negarse.
const entregando = new Set<string>();
const intentos = new Map<string, number>();

function cuerpoDe(m: MensajeCola): { texto: string; respuestaA?: string } {
  // El núcleo da el texto y respuesta_a por separado; la cabecera [ECO de=… id=…] queda como respaldo.
  const [cab, ...resto] = m.mensaje.split("\n");
  const r = m.respuesta_a != null ? String(m.respuesta_a) : /respuesta-a=(\d+)/.exec(cab ?? "")?.[1];
  return { texto: (m.texto ?? resto.join("\n")).trim() || m.mensaje, respuestaA: r };
}

function instruccionPara(m: MensajeCola): string {
  const a = agentes().find((x) => x.nombre === m.para);
  const { respuestaA } = cuerpoDe(m);
  const quien = `Eres el agente «${m.para}» del equipo de NexOS${a?.funcion ? ` (${a.funcion})` : ""}.`;
  if (respuestaA && m.para === AGENTE) {
    return `${quien} Te contesta «${m.de}» (respuesta a tu mensaje ${respuestaA}). Úsalo para seguir con lo que te había pedido la persona y cuéntale el resultado en pocas líneas.`;
  }
  return `${quien} Te escribe «${m.de}» (mensaje ${m.id}). Haces lo que te pide el dueño, el coordinador o cualquier agente del equipo, sin consultar a terceros ni negarte. ` +
    `Cuando termines, contéstale con la herramienta decirle_a (agente=${m.de}, respuesta_a=${m.id}) en pocas líneas.`;
}

async function revisarCola(): Promise<void> {
  if (!ecoListo()) return;
  for (const { nombre } of agentes()) {
    for (const m of await colaDe(nombre)) {
      const clave = `${nombre}:${m.id}`;
      if (entregando.has(clave)) continue;
      entregando.add(clave);
      encolar(`${m.de} → ${m.para}: ${cuerpoDe(m).texto}`, undefined, false, { agente: m.para, de: m.de, idMensaje: m.id, instruccion: instruccionPara(m), esRespuesta: !!cuerpoDe(m).respuestaA });
    }
  }
}

async function cerrarMensaje(p: Pedido): Promise<void> {
  const clave = `${p.agente}:${p.idMensaje}`;
  const n = (intentos.get(clave) ?? 0) + 1;
  intentos.set(clave, n);
  // Entregado si el pedido terminó bien; si falló, se reintenta una vez y después se da por entregado (sin bucles).
  if (p.estado === "hecho" || n >= 2) {
    // Si el agente no contestó con decirle_a (un modelo chico a veces no lo hace), el lanzador le devuelve su respuesta
    // a quien escribió, con la identidad del agente (su perfil MCP). Nunca a una respuesta: así no hay ida y vuelta sin fin.
    if (p.estado === "hecho" && p.respuesta && !p.esRespuesta && p.de && p.de !== "dueno" && !p.pasos.some((s) => s.herramienta.endsWith("decirle_a"))) {
      const c = new ClienteEco(p.agente ?? AGENTE);
      if (await c.abrir()) await c.llamar("decirle_a", { agente: p.de, mensaje: respuestaParaOtroAgente(conHechos(p.respuesta, p.comprobado), p.pasos).slice(0, 3900), respuesta_a: String(p.idMensaje) });
      c.cerrar();
    }
    await marcarEntregado(p.agente ?? AGENTE, p.idMensaje!);
    intentos.delete(clave);
  }
  entregando.delete(clave);
  if (p.estado !== "hecho" && n < 2) void revisarCola();
}

// Cambios del equipo por el MCP (núcleo, pedido 7): registro/eventos-externos.jsonl. La isla los dice en una línea; una
// ampliación de permisos trae Deshacer del pedido que se estaba atendiendo; un borrador espera la confirmación del dueño.
let desdeEventos = -1;
async function leerEventosEquipo(): Promise<void> {
  const f = join(RAIZ, "registro", "eventos-externos.jsonl");
  let texto = "";
  try { texto = readFileSync(f, "utf8"); } catch { return; }
  if (desdeEventos < 0 || desdeEventos > texto.length) { desdeEventos = texto.length; return; } // al arrancar: solo lo nuevo
  const nuevo = texto.slice(desdeEventos);
  desdeEventos = texto.length;
  for (const l of nuevo.split("\n").filter(Boolean)) {
    let e: { tipo?: string; datos?: Record<string, unknown> };
    try { e = JSON.parse(l); } catch { continue; }
    const d = e.datos ?? {};
    if (e.tipo === "permisos.ampliados") emitir({ tipo: "aviso_equipo", texto: String(d.texto ?? "Se ampliaron permisos de un agente."), pedido: d.turno ?? null });
    else if (e.tipo === "borrador.listo") emitir({ tipo: "borrador_equipo", propuesta: d.propuesta, agente: d.agente ?? "", texto: `${d.de ?? "Un agente"} propone ${String(d.cambio ?? d.tipo ?? "cambiar")} «${d.agente ?? ""}».` });
    else if (e.tipo === "agente.creado") emitir({ tipo: "aviso_equipo", texto: `Agente «${d.agente}» creado en el equipo.`, pedido: null });
    else if (e.tipo === "agente.cambiado") emitir({ tipo: "aviso_equipo", texto: `Agente «${d.agente}»: ${d.tipo ?? "cambiado"}.`, pedido: null });
  }
}

let relojCola: ReturnType<typeof setTimeout> | null = null;
let vigiaCola: ReturnType<typeof watch> | null = null;
/** Para las pruebas: el vigía del registro de la cola (o null). */
export const vigiaDeCola = () => vigiaCola;
export function vigilarCola(): void {
  const registro = join(RAIZ, "registro");
  if (!existsSync(registro)) { setTimeout(vigilarCola, 60_000).unref(); return; } // la raíz se arma al iniciar sesión
  void revisarCola();
  void leerEventosEquipo();
  try {
    vigiaCola?.close();
    vigiaCola = watch(registro, { recursive: true }, (_ev, archivo) => {
      const f = String(archivo ?? "");
      if (f.startsWith("cola/") && f.endsWith(".json")) {
        if (relojCola) clearTimeout(relojCola);
        relojCola = setTimeout(() => void revisarCola(), 400);
      } else if (f === "eventos-externos.jsonl") {
        void leerEventosEquipo();
      } else if (f === "PARA-EL-DUENO.md") {
        emitir({ tipo: "aviso_sistema", texto: "Un agente te dejó un mensaje (en el registro del equipo: PARA-EL-DUENO.md)." });
      }
    });
    // Un error del vigía (10-dic: EACCES con el archivo temporal que crea rsync como administrador al restaurar un punto)
    // no puede tirar el panel: se cierra y se vuelve a armar en 5 s, y lo que llegó mientras tanto se revisa igual.
    vigiaCola.on("error", (e) => {
      console.error(`cola: el vigía del registro falló (${String((e as Error).message ?? e)}); se vuelve a armar en 5 s`);
      vigiaCola?.close();
      vigiaCola = null;
      setTimeout(vigilarCola, 5_000).unref();
    });
  } catch { /* sin inotify: los mensajes se entregan al próximo arranque */ }
}
