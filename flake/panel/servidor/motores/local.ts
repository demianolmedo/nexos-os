// Motor Local: bucle de herramientas propio contra Ollama (/api/chat con tools y stream).
// Modelo qwen3.5:4b, num_ctx 8192, modo pensar apagado, tope de 12 pasos por pedido (spec).
import { totalmem } from "node:os";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { OLLAMA, OLLAMA_EN_ESTA_MAQUINA, sistema, rutas } from "../config.ts";
import { herramientas, clasePaso, tituloPaso } from "../herramientas.ts";
import type { Contexto } from "../herramientas.ts";
import { cortar, normalizar } from "../util.ts";
import { esRechazoDeModelo } from "../modelos.ts";
import type { Motor, EstadoMotor, Ejecucion } from "./tipos.ts";
import { ClienteEco, ecoListo, AGENTE, agentes } from "../eco.ts";
import { preparacion, porcentaje } from "../modelo-de-fabrica.ts";
import { permitidasDelTurno, tiene, noLoTiene } from "../asignadas.ts";
import type { Permitidas } from "../asignadas.ts";
import { HERRAMIENTAS_LOCAL, instrucciones, huella, primeraDiferencia, traducir, esAccionSimple, fraseDeResultado, datoDelEquipo, loQuePaso } from "./local-prefijo.ts";
import { respuestaDeQuePaso } from "../ordenes.ts";
import { chatear } from "./transporte.ts";
import { pedidoDeInstalar, skillConSuPrograma, skillsDeProgramas } from "../capacidades.ts";
import type { Parte } from "./transporte.ts";

const TOPE_PASOS = 12;
/** Pedido de instalar que el modelo contestó sin intentarlo (ver deInstalar en ejecutar). */
const EMPUJON_INSTALAR = "[NexOS] Es un pedido de instalar y todavía no hiciste nada. Ahora: apps con accion instalar y el nombre del paquete (si no lo sabés, accion buscar). La herramienta le pregunta a la persona. Si no se puede, decí en una frase por qué. No describas un plan.";
const NO_INSTALE = "No instalé nada: no llegué a saber qué programa instalar. Decime su nombre, por ejemplo «instalá gimp».";
// Tope de largo de cada respuesta del modelo (spec del Local rápido, 2.5): un poema de 132 fichas tardó 30 s. Alcanza para
// un llamado a herramienta con un comando o una nota de varias líneas.
const TOPE_RESPUESTA = 256;
// El modelo queda cargado mientras el motor elegido sea el Local: si Ollama lo descarga, se pierde también el prefijo ya
// procesado (instrucciones y herramientas) y el próximo pedido vuelve a tardar más de un minuto. Al elegir otro motor se
// descarga (descargar()). En el equipo de prueba son 3,4 GB de RAM.
const QUEDA = -1;
// Opciones del modelo (spec: num_ctx 8192). Hilos acotados (nexos.hilosLocal) para que el escritorio siga fluido:
// en esta máquina deja núcleos libres; en la VM, el Ollama del Windows comparte la CPU con la propia VM.
// num_batch 64: Ollama solo corta un pedido entre lotes del procesado del prompt. Con el lote de fábrica (512) y 23 fichas
// por segundo, "Parar" tardaba 31 s en liberar la CPU (registro de Ollama en el equipo de prueba, 9-dic); con 64, un lote dura ~3 s.
function opciones(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { num_ctx: 8192, num_batch: 64, temperature: 0, ...(sistema.hilosLocal > 0 ? { num_thread: sistema.hilosLocal } : {}), ...extra };
}
type Mensaje = { role: string; content: string; tool_calls?: Array<{ function: { name: string; arguments: Record<string, unknown> } }>; tool_name?: string };
const conversaciones = new Map<string, Mensaje[]>();

// El modelo elegido en la isla (elegir-modelo, 4.4); de fábrica, el del flake (nexos.modeloLocal).
let modeloElegido: string | null = null;
export function usarModelo(m: string): void { modeloElegido = m || null; }
function modelo(): string {
  return process.env.NEXOS_MODELO_LOCAL ?? modeloElegido ?? sistema.modeloLocal;
}
// Modelos que Ollama rechazó con herramientas ("Solo conversa"): se les habla sin herramientas.
const soloConversa = new Set<string>();

/** El prefijo (instrucciones y herramientas): uno solo, igual para el precalentado, todos los pedidos y todos los agentes
 *  (motores/local-prefijo.ts; spec del Local rápido, 2.1). Medido con el tokenizador de Qwen3.5 y su plantilla: 2.615
 *  fichas antes, ~1.300 ahora. En la plantilla de Qwen3.5 las herramientas van ANTES que las instrucciones: cualquier cosa
 *  que varíe en ellas (el equipo, el índice de skills) obligaba a reprocesar todo lo que sigue. */
function prompt(): string {
  return instrucciones();
}
function herramientasLocal(): unknown[] {
  return HERRAMIENTAS_LOCAL;
}

/** "Preguntale al investigador cuánta RAM…": va directo por la cola, sin pasar por el modelo (con el Local eran minutos). */
function directoA2a(texto: string, yo: string): { agente: string; mensaje: string } | null {
  const nombres = agentes().map((a) => a.nombre).filter((n) => n && n !== yo);
  if (!nombres.length) return null;
  const t = texto.trim().replace(/^(hola |oye )?(nexo,? )?(por favor,? )?/i, "");
  const m = new RegExp(`^(preguntale|preguntále|pregúntale|decile|decíle|dile|pedile|pedíle|pídele|consultale|consultále|avisale|avisále)\\s+(al|a)\\s+(agente\\s+)?(${nombres.join("|")})\\b[,:]?\\s+(.{3,})$`, "i").exec(t);
  if (!m) return null;
  let resto = m[5].trim().replace(/^que\s+/i, "");
  resto = resto.charAt(0).toUpperCase() + resto.slice(1);
  if (/^pregunt/i.test(normalizar(m[1]))) resto = `${resto.startsWith("¿") ? "" : "¿"}${resto.replace(/[.?]$/, "")}?`;
  return { agente: m[4].toLowerCase(), mensaje: resto.slice(0, 1000) };
}

// Skills en un solo lugar (~/.agents/skills, criterio 9). El índice ya no va en el prefijo (cambia cuando se suma una
// skill): leer_skill sin nombre lo devuelve.
function carpetaSkills(): string { return join(rutas.home, ".agents", "skills"); }
/** El índice de skills, solo con las del agente del turno (C4). */
function indiceSkills(p?: Permitidas): string {
  try {
    return readdirSync(carpetaSkills()).sort().filter((n) => !p || tiene(p, "skill", n)).slice(0, 30).map((n) => {
      const f = join(carpetaSkills(), n, "SKILL.md");
      if (!existsSync(f)) return "";
      const t = readFileSync(f, "utf8");
      const desc = (/^description:\s*"?(.+?)"?\s*$/m.exec(t)?.[1] ?? "").split(/(?<=[.:;])\s/)[0].slice(0, 120);
      return `- ${(/^name:\s*(.+)$/m.exec(t)?.[1] ?? n).trim()}: ${desc}`;
    }).filter(Boolean).join("\n");
  } catch { return ""; }
}

// Lo trivial sin modelo (la hora, el volumen, abrir una app o un sitio, pausar, qué hay abierto) lo resuelve el panel
// antes de llegar a cualquier motor: ordenes.ts (spec de control total, sección 6).

async function* lineasNdjson(cuerpo: ReadableStream<Uint8Array>): AsyncGenerator<Record<string, unknown>> {
  const lector = cuerpo.getReader();
  const dec = new TextDecoder();
  let resto = "";
  for (;;) {
    const { value, done } = await lector.read();
    if (done) break;
    resto += dec.decode(value, { stream: true });
    const lineas = resto.split("\n");
    resto = lineas.pop() ?? "";
    for (const l of lineas) if (l.trim()) yield JSON.parse(l);
  }
  if (resto.trim()) yield JSON.parse(resto);
}

/** El pedido de siempre al Ollama del Local (/api/chat con herramientas y stream). */
async function* chatLocal(mod: string, mensajes: Mensaje[], herr: unknown[] | undefined, señal: AbortSignal): AsyncGenerator<Parte> {
  const res = await fetch(`${OLLAMA}/api/chat`, {
    method: "POST",
    signal: señal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: mod, stream: true, think: false, keep_alive: QUEDA, tools: herr, options: opciones({ num_predict: TOPE_RESPUESTA }), messages: mensajes }),
  });
  if (!res.ok || !res.body) {
    const t = cortar(await res.text(), 500);
    yield { error: `Ollama respondió ${res.status}: ${t}`, causa: res.status === 404 || esRechazoDeModelo(t) ? "modelo" : "otro" };
    return;
  }
  for await (const parte of lineasNdjson(res.body)) {
    if (parte.error) { yield { error: `Ollama: ${String(parte.error)}`, causa: esRechazoDeModelo(String(parte.error)) ? "modelo" : "otro" }; return; }
    const m = parte.message as Mensaje | undefined;
    if (m?.content) yield { texto: m.content };
    if (m?.tool_calls?.length) yield { llamadas: m.tool_calls };
    if (parte.done) anotarVelocidad(mod, parte);
  }
}

export const local: Motor = {
  id: "local",
  nombre: "Local",

  async estado() {
    const base = { id: "local", nombre: "Local" };
    try {
      const v = await fetch(`${OLLAMA}/api/version`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json()) as { version?: string };
      const t = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json()) as { models?: Array<{ name: string }> };
      const hay = (t.models ?? []).some((m) => m.name === modelo() || m.name === `${modelo()}:latest`);
      // Mientras se precalienta, el motor no dice "listo": dice cuánto falta (spec del Local rápido, 2.3 y criterio 2).
      if (hay && preparando()) {
        const seg = segundosEstimados();
        return { ...base, instalado: true, sesion: true, estado: "preparando", version: `Ollama ${v.version ?? "?"}`, detalle: `Preparando el modelo local${seg ? `, unos ${seg} s` : ""}.` } as EstadoMotor;
      }
      if (hay) return { ...base, instalado: true, sesion: true, estado: "listo", version: `Ollama ${v.version ?? "?"}`, detalle: OLLAMA_EN_ESTA_MAQUINA ? `Listo: ${modelo()} en este equipo, sin internet.` : `Listo: ${modelo()} en ${OLLAMA.replace(/^https?:\/\//, "")}.` } as EstadoMotor;
      // Instalación nueva: el modelo se está bajando solo (modelo-de-fabrica.ts), o no entra en este equipo.
      const p = preparacion();
      if (p && p.estado !== "no_entra") {
        const pct = porcentaje(p);
        return { ...base, instalado: true, sesion: false, estado: "bajando_modelo", avance: pct, version: `Ollama ${v.version ?? "?"}`,
          detalle: p.estado === "bajando" ? `Preparando el modelo local… ${pct} %` : `Preparando el modelo local (${pct} %): espera la conexión a internet para seguir.` } as EstadoMotor;
      }
      return { ...base, instalado: true, sesion: false, estado: "sin_modelo", version: `Ollama ${v.version ?? "?"}`,
        detalle: p?.texto ?? (OLLAMA_EN_ESTA_MAQUINA ? `Falta el modelo ${modelo()}: se baja solo al iniciar la sesión.` : `Falta el modelo ${modelo()} en ${OLLAMA.replace(/^https?:\/\//, "")}: se baja en esa máquina.`) } as EstadoMotor;
    } catch {
      return { ...base, instalado: false, sesion: false, estado: "no_instalado", detalle: `Ollama no responde en ${OLLAMA}.` };
    }
  },

  async ejecutar({ texto, pedido, agente, respuestaDe, de, sesion, emitir, señal, confirmar, antesDePantalla, modelo: modeloPedido, conexion }: Ejecucion) {
    // Con `conexion`, el mismo bucle habla con el servidor de una empresa (elegir-modelo, 4.6); sin ella, con el Ollama
    // del Local, como siempre.
    const mod = conexion ? conexion.modelo : (modeloPedido || modelo());
    const idSesion = sesion && conversaciones.has(sesion) ? sesion : `local-${Date.now()}`;
    if (idSesion !== sesion) emitir({ tipo: "sesion", id: idSesion });
    let historia = conversaciones.get(idSesion) ?? [];
    if (!conexion) ultimaSesion = idSesion;
    // Presupuesto de contexto (num_ctx 8192 con unas 2.200 fichas de sistema y herramientas): si la charla
    // pasa de ~16.000 caracteres se empieza de cero. Recortar de a poco cambiaría el prefijo y obligaría
    // a reprocesar todo igual, que en esta VM tarda minutos.
    if (JSON.stringify(historia).length > 16_000) historia = [];
    historia.push({ role: "user", content: texto });

    let pasoActual = "";
    // Lo del agente de este turno (capacidades por agente, C2 y C4): sus skills, sus conectores y sus apps.
    const permitidas = permitidasDelTurno(agente);
    const ctx: Contexto = {
      señal,
      confirmar,
      antesDePantalla,
      agente: agente ?? AGENTE,
      imagenAlModelo: false,
      progreso: (linea) => { if (pasoActual) emitir({ tipo: "paso_progreso", id: pasoActual, linea }); },
    };

    // Probado en la laptop: con la respuesta del investigador ("8 núcleos"), el Local volvió a revisar el equipo y contestó
    // que no podía confirmarlo (2 min 47 s). La respuesta de otro agente se cuenta tal cual y queda en la charla.
    if (respuestaDe) {
      const respuesta = `${respuestaDe.agente} contestó: ${cortar(respuestaDe.texto, 1500)}`;
      historia.push({ role: "assistant", content: respuesta });
      conversaciones.set(idSesion, historia);
      emitir({ tipo: "final", texto: respuesta });
      return;
    }
    let n = 0;
    let leyo = false; // ¿leyó páginas en este pedido? (auditoría A2)
    // Banco del 10-dic: el investigador en el Local mandó 6 veces el mismo decirle_a a nexo. Una llamada idéntica no se
    // repite en el mismo pedido, y al agente que preguntó no se le escribe aparte: la respuesta le llega sola.
    const hechas = new Map<string, string>();
    let repetidas = 0;
    // En un pedido de otro agente no viaja `pedido` (solo el texto, con el contexto delante): `de` lo dice, y si falta,
    // la cabecera "X → Y:" al principio o después de "Pedido:" (banco del 10-dic, criterio 5).
    const preguntante = (de ?? /(?:^|Pedido:\s*)([\w-]+)\s*→\s*[\w-]+:/m.exec(pedido ?? texto)?.[1])?.toLowerCase() ?? null;
    const charla = esCharla(pedido ?? (texto.split(/\nPedido:\s*/).pop() ?? texto));
    const datoEquipo = datoDelEquipo(pedido ?? (texto.split(/\nPedido:\s*/).pop() ?? texto));
    // "¿Qué pasó en la máquina?" (laptop, 10-dic: con el motor, el Local buscó en la memoria y contestó otra cosa): la
    // bitácora del vigía es la respuesta, sin el modelo. Solo el coordinador la ve (si no lo es, sigue el modelo), y solo
    // en un pedido de la persona: la pregunta de otro agente no se contesta con lo que hace ella.
    const quePaso = !preguntante || preguntante === "dueno" ? loQuePaso(pedido ?? (texto.split(/\nPedido:\s*/).pop() ?? texto)) : null;
    // Un pedido de instalar termina en instalar_app (su tarjeta) o en un "no se puede" con su porqué, nunca en un plan
    // (banco del 10-dic, system-59: leyó la skill imagenes y contestó "Primero leeré..., luego intentaré instalar GIMP"
    // sin hacer nada). Si contesta sin intentarlo, se le pide una vez que lo haga; si vuelve a contestar sin intentarlo,
    // el final es un "no instalé" claro.
    // Solo un pedido que es nada más instalar (revisión de Fable a e3ad3a2): en "instalá GIMP y abrilo" la tarjeta del
    // catálogo ya instaló antes del motor y el Local sigue con lo demás. Tampoco si el panel ya resolvió la tarjeta
    // (sus renglones lo dicen) ni, más abajo, si el pedido ya tuvo un paso con HECHO o buscó el paquete.
    const pideInstalar = pedidoDeInstalar(pedido ?? (texto.split(/\nPedido:\s*/).pop() ?? texto));
    const deInstalar = !!pideInstalar && !pideInstalar.compuesto
      && !/\[capacidad\] (ya quedó instalado|Nadie contestó la pregunta para instalar|La pregunta para instalar|La persona no quiso instalar)/.test(texto);
    let instalarResuelto = false;
    let empujonInstalar = false;
    // Memoria común: un `eco mcp` por pedido (termina con el pedido).
    const memoria = ecoListo() ? new ClienteEco(agente) : null;
    if (memoria && !(await memoria.abrir())) memoria.cerrar();
    const a2a = memoria ? directoA2a(pedido ?? texto, agente ?? AGENTE) : null;
    if (memoria && a2a) {
      const id = `l${++n}`;
      emitir({ tipo: "paso_inicio", id, herramienta: "decirle_a", clase: clasePaso("decirle_a"), titulo: `Escribirle a ${a2a.agente}`, entrada: JSON.stringify(a2a, null, 2) });
      const r = await memoria.llamar("decirle_a", a2a);
      const fallo = !r.ok || /"error"/.test(r.texto);
      emitir({ tipo: "paso_fin", id, ok: !fallo, salida: cortar(r.texto, 3000) });
      if (!fallo) {
        const respuesta = `Le escribí a ${a2a.agente}: "${cortar(a2a.mensaje, 160)}". Cuando conteste, te cuento.`;
        historia.push({ role: "assistant", content: respuesta });
        conversaciones.set(idSesion, historia);
        memoria.cerrar();
        emitir({ tipo: "final", texto: respuesta });
        return;
      }
      // Si la cola lo rechazó, sigue el modelo con el pedido entero.
    }
    if (quePaso && quePaso.tipo === "herramienta") {
      const h = herramientas.find((x) => x.nombre === "que_paso");
      const r = h ? await h.ejecutar(quePaso.args, ctx) : null;
      if (r?.ok) {
        const id = `l${++n}`;
        emitir({ tipo: "paso_inicio", id, herramienta: "que_paso", clase: clasePaso("que_paso"), titulo: tituloPaso("que_paso", quePaso.args), entrada: JSON.stringify(quePaso.args, null, 2) });
        emitir({ tipo: "paso_fin", id, ok: true, salida: cortar(r.texto, 3000) });
        const fin = respuestaDeQuePaso(r.texto);
        historia.push({ role: "assistant", content: cortar(fin, 3000) });
        conversaciones.set(idSesion, historia);
        memoria?.cerrar();
        emitir({ tipo: "final", texto: fin });
        return;
      }
    }
    // Si el precalentado está en curso, el pedido lo espera y aprovecha su caché (sin lanzar otro: spec, 2.3 y criterio 9).
    if (!conexion && precalentandoAhora) {
      emitir({ tipo: "aviso", texto: `Preparando el modelo local${segundosEstimados() ? `, unos ${segundosEstimados()} s` : ""}.` });
      await precalentandoAhora.catch(() => {});
    }
    if (!conexion) revisarHuella(mod);
    try {
      for (let vuelta = 0; vuelta <= TOPE_PASOS; vuelta++) {
        // En la última vuelta, sin herramientas (para que conteste): cambia la lista, pero es el final del pedido.
        const herr = vuelta < TOPE_PASOS && !soloConversa.has(mod) ? herramientasLocal() : undefined;
        const mensajes = [{ role: "system", content: prompt() }, ...historia];
        const flujo = conexion ? chatear(conexion, { mensajes, herramientas: herr, señal }) : chatLocal(mod, mensajes, herr, señal);
        let contenido = "";
        const llamadas: NonNullable<Mensaje["tool_calls"]> = [];
        let error: Parte | null = null;
        for await (const parte of flujo) {
          if (parte.error) { error = parte; break; }
          if (parte.texto) { contenido += parte.texto; emitir({ tipo: "texto", texto: parte.texto }); }
          if (parte.llamadas?.length) llamadas.push(...parte.llamadas);
        }
        if (error) {
          // Un modelo que no declara herramientas ("Solo conversa"): se le vuelve a hablar sin ellas.
          if (herr && /does not support tools/i.test(error.error ?? "")) { soloConversa.add(mod); vuelta--; continue; }
          emitir({ tipo: "error", mensaje: error.error ?? "error", causa: error.causa });
          return;
        }
        historia.push({ role: "assistant", content: contenido, ...(llamadas.length ? { tool_calls: llamadas } : {}) });
        if (!llamadas.length && deInstalar && !instalarResuelto) {
          // Una pregunta a la persona ("¿GIMP o Krita?") no es un plan: se respeta. Después del empujón, tampoco se
          // pierde un "no se puede" con su porqué; lo demás (un plan o un "listo" sin haberlo hecho) se reemplaza.
          const pregunta = /\?\s*$/.test(contenido.trim());
          const noSePuede = /^(no (se )?(puedo|puede|hay|existe|es (un )?(programa|paquete))|no lo (puedo|encontr))/i.test(contenido.trim());
          if (!pregunta && !empujonInstalar && vuelta < TOPE_PASOS - 1) {
            empujonInstalar = true;
            historia.push({ role: "user", content: EMPUJON_INSTALAR });
            continue;
          }
          if (!pregunta && !noSePuede) {
            const fin = NO_INSTALE;
            historia.push({ role: "assistant", content: fin });
            conversaciones.set(idSesion, historia);
            emitir({ tipo: "final", texto: fin });
            return;
          }
        }
        if (!llamadas.length) {
          conversaciones.set(idSesion, historia);
          emitir({ tipo: "final", texto: contenido.trim() || "Listo." });
          return;
        }
        // Charla o saber general (banco del 10-dic, criterio 3): si en la primera vuelta el modelo pide solo leer una skill,
        // no se corre; se le devuelve que conteste directo. La búsqueda en la memoria sí pasa (es barata, y "¿qué te conté
        // ayer?" o "¿quién soy?" la necesitan: revisión de Fable, punto 2). El disco y la memoria del equipo siguen yendo
        // directo al dato (memoriaParaDato, más abajo).
        if (vuelta === 0 && charla && llamadas.length > 0 && llamadas.every((ll) => (ll.function?.name ?? "") === "leer_skill")) {
          for (const ll of llamadas) historia.push({ role: "tool", tool_name: ll.function?.name ?? "", content: "No hace falta para esto: es charla o una pregunta general. Contestá directo, en una o dos frases. Un dato del equipo o del momento nunca se inventa: se pide a su herramienta." });
          continue;
        }
        let unicaAccion: string | null = null; // la frase de la única herramienta de acción del pedido (2.5)
        for (const ll of llamadas) {
          const nombre = ll.function?.name ?? "";
          const args = (typeof ll.function?.arguments === "string" ? JSON.parse(ll.function.arguments as unknown as string) : ll.function?.arguments) ?? {};
          const id = `l${++n}`;
          pasoActual = id;
          const t = traducir(nombre, args, pedido ?? texto);
          let salida = "";
          let real = nombre;
          let argsReal: Record<string, unknown> = args;
          const firma = `${nombre}:${JSON.stringify(args)}`;
          const previa = hechas.get(firma);
          const alQuePregunto = t.tipo === "eco" && t.nombre === "decirle_a" && !!preguntante && String(t.args.agente ?? "").toLowerCase() === preguntante;
          // Lo que le quería escribir al que preguntó ES la respuesta: se termina con eso (le llega solo, sin otra vuelta).
          const mensajeAlQuePregunto = alQuePregunto ? String(t.args.mensaje ?? "").trim() : "";
          if (mensajeAlQuePregunto) {
            emitir({ tipo: "paso_inicio", id, herramienta: nombre, clase: clasePaso(nombre), titulo: `Respuesta para ${preguntante}`, entrada: JSON.stringify(args, null, 2) });
            emitir({ tipo: "paso_fin", id, ok: true, salida: `HECHO: la respuesta le llega a ${preguntante}.` });
            pasoActual = "";
            historia.push({ role: "tool", tool_name: nombre, content: `HECHO: la respuesta le llega a ${preguntante}.` });
            historia.push({ role: "assistant", content: mensajeAlQuePregunto });
            conversaciones.set(idSesion, historia);
            emitir({ tipo: "final", texto: mensajeAlQuePregunto });
            return;
          }
          // Un dato del equipo no está en la memoria (banco del 10-dic: la búsqueda devolvía conversaciones y el modelo
          // quería abrirlas); y un registro de la memoria no es un archivo para abrir.
          const memoriaParaDato = (!!datoEquipo || !!quePaso) && t.tipo === "eco" && t.nombre === "buscar_en_el_cerebro";
          const abreRegistro = t.tipo === "herramienta" && t.nombre === "abrir_app" && /(^|\/)(conversaciones|registro|cerebro|agentes)\//.test(String(t.args.archivo ?? ""));
          if (memoriaParaDato || abreRegistro) {
            salida = memoriaParaDato
              ? `NO HACE FALTA: ${datoEquipo ? `el ${datoEquipo} del equipo` : "lo que pasó en el equipo"} no está en la memoria. Usá que_hay (te da el dato real).`
              : "NO SE PUDO: eso es un registro de la memoria de los agentes, no un archivo para abrir.";
            emitir({ tipo: "paso_inicio", id, herramienta: nombre, clase: clasePaso(nombre), titulo: memoriaParaDato ? "La memoria no sabe eso" : "No es un archivo para abrir", entrada: JSON.stringify(args, null, 2) });
            emitir({ tipo: "paso_fin", id, ok: false, salida });
            pasoActual = "";
            historia.push({ role: "tool", tool_name: nombre, content: salida });
            continue;
          }
          if (previa !== undefined || alQuePregunto) {
            salida = alQuePregunto
              ? `NO HACE FALTA: tu respuesta le llega sola a ${preguntante} cuando termines. Contestá en el mensaje, sin herramientas.`
              : `YA LO HICISTE en este pedido: ${cortar(previa!, 400)}\nNo lo repitas: contestá con eso, sin herramientas.`;
            repetidas++;
            emitir({ tipo: "paso_inicio", id, herramienta: nombre, clase: clasePaso(nombre), titulo: alQuePregunto ? `No hace falta escribirle a ${preguntante}` : "Ya hecho en este pedido", entrada: JSON.stringify(args, null, 2) });
            emitir({ tipo: "paso_fin", id, ok: true, salida });
            pasoActual = "";
            historia.push({ role: "tool", tool_name: nombre, content: salida });
            // La segunda vez, se termina con lo que ya dijo la herramienta (sin otra vuelta por el modelo).
            if (repetidas >= 2) {
              const fin = previa !== undefined ? fraseDeResultado(previa) : "Listo.";
              historia.push({ role: "assistant", content: fin });
              conversaciones.set(idSesion, historia);
              emitir({ tipo: "final", texto: fin });
              return;
            }
            continue;
          }
          // Un pedido que leyó páginas no escribe en la memoria común ni en otro agente sin la persona (auditoría A2).
          const escribe = t.tipo === "crear_agente" ? "crear_agente" : t.tipo === "eco" && (t.nombre === "anotar" || (t.nombre === "decirle_a" && !!t.args.agente)) ? t.nombre : "";
          if (leyo && memoria && escribe) {
            const a = t.tipo === "eco" || t.tipo === "crear_agente" ? t.args : args;
            const que = escribe === "anotar" ? `anotar «${String(a.titulo ?? "")}»` : escribe === "decirle_a" ? `escribirle a ${String(a.agente ?? "")}` : `crear el agente ${String(a.nombre ?? "")}`;
            if (!(await ctx.confirmar("Escribir en la memoria común después de leer páginas", `Este pedido leyó una página web. ¿Lo dejo ${que}?`))) {
              salida = "NO SE PUDO: la persona no permitió escribir en la memoria común después de leer páginas web.";
              emitir({ tipo: "paso_inicio", id, herramienta: escribe, clase: clasePaso(escribe), titulo: `Pregunta: ${que}`, entrada: JSON.stringify(a, null, 2) });
              emitir({ tipo: "paso_fin", id, ok: false, salida });
              pasoActual = "";
              historia.push({ role: "tool", tool_name: nombre, content: salida });
              continue;
            }
          }
          if (t.tipo === "skill") {
            // Las de NexOS también desde la imagen: hasta que nexos-eco-iniciar las enlaza (al iniciar sesión), no están en
            // ~/.agents/skills (equipo de prueba, 10-dic: el Local no encontró "documentos" y fue por otro camino).
            const propia = join(carpetaSkills(), t.nombre, "SKILL.md");
            const f = existsSync(propia) ? propia : join("/run/current-system/sw/share/nexos/skills", t.nombre, "SKILL.md");
            const hay = !!t.nombre && existsSync(f);
            // Una skill que no le dieron a este agente no se lee (C4): se dice cuáles tiene.
            const suya = !t.nombre || tiene(permitidas, "skill", t.nombre);
            // La skill de un programa sin su app instalada no se lee (decisión del 10-dic): se instala con el programa.
            const sinApp = hay && !existsSync(propia) && !skillConSuPrograma(t.nombre);
            salida = !suya ? `${noLoTiene(permitidas, `la skill «${t.nombre}»`)}\nLas tuyas:\n${indiceSkills(permitidas) || "(ninguna)"}`
              : sinApp ? `NO SE PUDO: la skill "${t.nombre}" es de ${skillsDeProgramas().get(t.nombre)?.nombre ?? "un programa"}, que no está instalado. Se instala con el programa entero (su tarjeta).`
              : hay ? cortar(readFileSync(f, "utf8"), 6000) : `${t.nombre ? `No hay una skill "${t.nombre}". ` : ""}Las skills guardadas:\n${indiceSkills(permitidas) || "(ninguna)"}`;
            emitir({ tipo: "paso_inicio", id, herramienta: "leer_skill", clase: clasePaso("leer_skill"), titulo: t.nombre ? `Leer la skill ${t.nombre}` : "Mirar las skills", entrada: t.nombre });
            emitir({ tipo: "paso_fin", id, ok: true, salida: cortar(salida, 3000) });
          } else if (t.tipo === "crear_agente") {
            real = "crear_agente";
            const ag = String(t.args.nombre ?? "").toLowerCase().normalize("NFD").replace(/[^a-z0-9-]/g, "").slice(0, 25);
            emitir({ tipo: "paso_inicio", id, herramienta: real, clase: clasePaso(real), titulo: `Crear el agente ${ag}`, entrada: JSON.stringify(t.args, null, 2) });
            // La herramienta la ven todos (prefijo único), pero solo el coordinador crea agentes.
            if ((agente ?? AGENTE) !== AGENTE) salida = "NO SE PUDO: solo el coordinador (nexo) crea agentes. Pedíselo con equipo (decir).";
            else if (!memoria) salida = "NO SE PUDO: la memoria común todavía no está lista.";
            else {
              const r = await memoria.llamar("crear_agente", { ficha: { nombre: ag, rol: { tipo: "area", funcion: String(t.args.funcion ?? "").slice(0, 200) } } });
              const fallo = !r.ok || /"error"/.test(r.texto);
              // Probado en la laptop: ante un error, el modelo chico igual dijo "lo creé". El resultado se lo dice sin vueltas.
              // Sin el origen de la persona el núcleo deja un borrador ("estado": "borrador"): decir "creé" sería falso
              // (banco del 10-dic, "Creé el agente xy").
              const borrador = /"estado"\s*:\s*"borrador"/.test(r.texto);
              salida = fallo ? `NO SE PUDO: el agente ${ag} NO se creó. ${cortar(r.texto, 600)}`
                : borrador ? `HECHO: dejé un borrador del agente ${ag}; lo crea la persona con un toque en la isla.`
                : `HECHO: creé el agente ${ag}.\n${cortar(r.texto, 1500)}`;
            }
            emitir({ tipo: "paso_fin", id, ok: salida.startsWith("HECHO"), salida: cortar(salida, 3000) });
          } else if (t.tipo === "eco") {
            real = t.nombre;
            argsReal = t.args;
            const titulo = real === "anotar" ? `Anotar: ${String(argsReal.titulo ?? "")}` : real === "decirle_a" ? (argsReal.agente ? `Escribirle a ${String(argsReal.agente)}` : "Mirar el equipo") : `Recordar: ${String(argsReal.consulta ?? "")}`;
            emitir({ tipo: "paso_inicio", id, herramienta: real, clase: clasePaso(real), titulo, entrada: JSON.stringify(argsReal, null, 2) });
            const nombres = agentes().map((x) => x.nombre);
            if (real === "decirle_a" && (!argsReal.agente || !nombres.includes(String(argsReal.agente).toLowerCase()))) {
              // Sin agente (o uno que no existe): la lista del equipo, que ya no va en el prefijo (2.1).
              const lista = agentes().filter((x) => x.nombre !== (agente ?? AGENTE)).map((x) => `- ${x.nombre}${x.funcion ? `: ${x.funcion.split(/[.;]/)[0].slice(0, 80)}` : ""}`).join("\n");
              salida = `${argsReal.agente ? `No hay ningún agente "${String(argsReal.agente)}". ` : ""}El equipo:\n${lista || "(solo vos)"}`;
              emitir({ tipo: "paso_fin", id, ok: !argsReal.agente, salida });
            } else if (!memoria) {
              salida = "NO SE PUDO: la memoria común todavía no está lista.";
              emitir({ tipo: "paso_fin", id, ok: false, salida });
            } else {
              const r = await memoria.llamar(real, argsReal);
              const fallo = !r.ok || /"error"/.test(r.texto);
              salida = real === "anotar" ? (fallo ? `NO SE PUDO: no se anotó. ${cortar(r.texto, 600)}` : `HECHO: anoté «${String(argsReal.titulo ?? "")}» en la memoria común.`)
                : real === "decirle_a" ? (fallo ? `NO SE PUDO: no le llegó a ${String(argsReal.agente)}. ${cortar(r.texto, 600)}` : `HECHO: le escribí a ${String(argsReal.agente)}; cuando conteste, te cuento.`)
                : cortar(r.texto, 3000);
              emitir({ tipo: "paso_fin", id, ok: !fallo, salida: real === "buscar_en_el_cerebro" ? salida : `${salida}\n${cortar(r.texto, 1500)}` });
            }
          } else {
            real = t.tipo === "herramienta" ? t.nombre : nombre;
            argsReal = t.tipo === "herramienta" ? t.args : args;
            const h = herramientas.find((x) => x.nombre === real);
            emitir({ tipo: "paso_inicio", id, herramienta: real, clase: clasePaso(real), titulo: tituloPaso(real, argsReal), entrada: real === "comando" ? String(argsReal.cmd ?? argsReal.command ?? "") : JSON.stringify(argsReal, null, 2) });
            if (!h) {
              salida = `NO SE PUDO: no existe la herramienta "${nombre}". Las que hay: ${HERRAMIENTAS_LOCAL.map((x) => x.function.name).join(", ")}.`;
              emitir({ tipo: "paso_fin", id, ok: false, salida });
            } else {
              const r = await h.ejecutar(argsReal, ctx);
              salida = r.texto;
              emitir({ tipo: "paso_fin", id, ok: r.ok, salida, captura: r.captura });
              // Lo que cierra un pedido de instalar: instalar_app (con su tarjeta o su "no se puede"), el conector, una
              // búsqueda (con resultados puede preguntar "¿cuál?"; sin ellos, decir que no hay) o cualquier paso con HECHO.
              if (real === "instalar_app" || real === "buscar_paquete" || (real === "conector" && String(argsReal.accion ?? "") === "instalar")) instalarResuelto = true;
              if (real === "navegador" && ["leer", "clic", "escribir"].includes(String(argsReal.accion ?? "").toLowerCase())) leyo = true;
            }
          }
          pasoActual = "";
          if (señal.aborted) return;
          historia.push({ role: "tool", tool_name: nombre, content: cortar(salida, 3000) });
          hechas.set(firma, salida);
          if (/^HECHO/.test(salida)) instalarResuelto = true; // ya hizo algo: su final no se reemplaza
          // El dato del equipo (que_hay del disco o la memoria) es la respuesta aunque llegue en una vuelta posterior.
          if ((vuelta === 0 || (datoEquipo && real === "que_hay")) && llamadas.length === 1 && esAccionSimple(real, argsReal) && /^(HECHO|NO SE PUDO):/.test(salida)) unicaAccion = fraseDeResultado(salida);
          // Lo que pasó en el equipo: la bitácora entera es la respuesta (no solo su primera línea), sin otra vuelta.
          if (real === "que_paso" && llamadas.length === 1 && /^HECHO:/.test(salida)) unicaAccion = respuestaDeQuePaso(salida);
        }
        // Una sola acción con su resultado comprobado: la respuesta es la frase de la herramienta, sin otra vuelta.
        if (unicaAccion) {
          historia.push({ role: "assistant", content: unicaAccion });
          conversaciones.set(idSesion, historia);
          emitir({ tipo: "final", texto: unicaAccion });
          return;
        }
      }
      conversaciones.set(idSesion, historia);
      emitir({ tipo: "final", texto: `Paré a los ${TOPE_PASOS} pasos sin terminar. Revisá los pasos y pedímelo de otra forma.` });
    } catch (e) {
      if (señal.aborted) return;
      emitir({ tipo: "error", mensaje: `Motor Local: ${String((e as Error)?.message ?? e)}` });
    } finally {
      memoria?.cerrar();
    }
  },
};

/** Libera la RAM de un modelo: el anterior al cambiar de modelo (queda cargado uno solo: elegir-modelo, criterio 12). */
export async function descargar(m = modelo()): Promise<void> {
  try { await fetch(`${OLLAMA}/api/generate`, { method: "POST", body: JSON.stringify({ model: m, keep_alive: 0 }), signal: AbortSignal.timeout(10_000) }); } catch { /* no estaba */ }
}

/** Al elegir otro MOTOR: en equipos de 16 GB o más el Local queda cargado (3,4 GB) y volver no cuesta un reproceso completo
 *  (spec del Local rápido, 2.3; decidido por la persona). Con menos memoria se descarga como antes. */
export function conservarAlCambiarDeMotor(): boolean {
  return totalmem() >= 15.5 * 1024 ** 3;
}
export async function descargarAlCambiarDeMotor(): Promise<void> {
  if (!conservarAlCambiarDeMotor()) await descargar();
}

// ---------- Precalentado: procesa el prefijo una vez para que los pedidos solo agreguen lo suyo (spec, 2.3) ----------

let precalentandoAhora: Promise<void> | null = null;
// Por modelo (elegir-modelo, 4.4): la huella del prefijo que quedó procesado, su texto (para decir dónde difiere), la
// velocidad de entrada medida y el tamaño del prefijo en fichas.
const calientes = new Map<string, { huella: string; texto: string; fichasPorSegundo: number; fichas: number }>();

function anotarVelocidad(mod: string, fin: Record<string, unknown>): void {
  const n = Number(fin.prompt_eval_count ?? 0), d = Number(fin.prompt_eval_duration ?? 0) / 1e9;
  if (n > 200 && d > 0) { // solo medidas con varias fichas: las chicas exageran la velocidad
    const c = calientes.get(mod) ?? { huella: "", texto: "", fichasPorSegundo: 0, fichas: 0 };
    c.fichasPorSegundo = n / d;
    calientes.set(mod, c);
  }
}

/** Segundos que faltan para que el Local esté listo (0 si no se sabe). */
export function segundosEstimados(m = modelo()): number {
  const c = calientes.get(m);
  return c?.fichasPorSegundo && c.fichas ? Math.round(c.fichas / c.fichasPorSegundo) : 0;
}

export function preparando(): boolean {
  return !!precalentandoAhora;
}

function textoPrefijo(): string {
  return JSON.stringify([prompt(), herramientasLocal()]);
}

/** Antes de cada pedido: si el prefijo cambió desde el precalentado, se anota en el registro dónde (criterio 1 y 2.1). */
function revisarHuella(mod: string): void {
  const c = calientes.get(mod);
  if (!c?.huella) return;
  const ahora = huella(prompt(), herramientasLocal(), opciones());
  if (ahora === c.huella) return;
  const actual = textoPrefijo();
  const i = primeraDiferencia(c.texto, actual);
  console.log(`local: el prefijo de ${mod} cambió desde el precalentado (carácter ${i}: «${c.texto.slice(Math.max(0, i - 40), i + 40)}» → «${actual.slice(Math.max(0, i - 40), i + 40)}»); este pedido reprocesa todo`);
  c.huella = ahora;
  c.texto = actual;
}

/** Carga el modelo y procesa el prefijo. Si ya hay uno en curso, devuelve ese (no se lanzan dos: criterio 9). */
/** La charla activa del Local (la última sesión usada), si entra en el presupuesto (el bucle la empieza de cero al pasar
 *  de ~16.000 caracteres: precalentarla sería en vano). */
let ultimaSesion: string | null = null;
export function historiaParaPrecalentar(): Mensaje[] {
  const h = ultimaSesion ? conversaciones.get(ultimaSesion) ?? [] : [];
  return JSON.stringify(h).length > 16_000 ? [] : h;
}

/** ¿Charla o saber general? Una pregunta o un saludo sin pedir una acción ni algo que la persona dijo antes. */
export function esCharla(pedido: string): boolean {
  const t = normalizar(pedido);
  if (!t) return false;
  const pregunta = /[?¿]/.test(pedido) || /^(que|quien|cual|cuando|donde|por que|como|explica|explicame|contame|decime|dime|hola|gracias|buen[oa]s|chiste)\b/.test(t) || /\bchiste\b/.test(t);
  const accion = /\b(abr|cerr|instal|desinstal|quit|pon[eé]?|pausa|sub|baj|busc|anot|record|guard|mand|envi|escrib|cre[aá]|borr|copi|mov|descarg|imprim|apag|prend|reinici|configur|cambi|activ|desactiv|mostr|list|ejecut|corr|tecle|clic|hac[eé]|pregunt|avis|decile|llam)\w*/.test(t);
  const memoria = /\b(te dije|me dijiste|acord|record|anot|mi|mis|mio|mia|guardaste|sabes de mi)\b/.test(t);
  // Un dato del equipo o del momento no es charla: sin herramienta, el modelo lo inventa (system-58: "¿cuánto disco me
  // queda?" contestó "120 GB de 256" con 13 de 32 reales).
  const dato = /\b(disco|espacio|almacenamiento|memoria|ram|bateria|cargando|enchufad|wifi|red|ip|conectad|conexion|internet|senal|volumen|suena|sonando|abiert[oa]s?|ventana|pestan|hora|fecha|dia|hoy|clima|temperatura|procesador|cpu|nucleo|servicio|app|aplicacion|programa|archivo|carpeta|descarga|escritorio|equipo|sistema|pantalla|impresora|bluetooth|usb|nixos|version|actualiz|instalad|cuant[oa]s?)\w*/.test(t);
  return pregunta && !accion && !memoria && !dato;
}

export function precalentar(): Promise<void> {
  if (precalentandoAhora) return precalentandoAhora;
  const mod = modelo();
  precalentandoAhora = (async () => {
    try {
      const r = await fetch(`${OLLAMA}/api/chat`, {
        method: "POST",
        body: JSON.stringify({
          model: mod, stream: false, think: false, keep_alive: QUEDA, tools: herramientasLocal(),
          options: opciones({ num_predict: 1 }),
          // Con la historia de la charla activa (banco del 10-dic, criterio 8): el pedido siguiente comparte todo hasta ahí
          // y procesa solo lo nuevo; con solo "hola", procesaba toda la historia (1.753 fichas, 76 s).
          messages: [{ role: "system", content: prompt() }, ...historiaParaPrecalentar(), { role: "user", content: "hola" }],
        }),
      });
      const d = await r.json() as Record<string, unknown>;
      if (!r.ok) return;
      anotarVelocidad(mod, d);
      const c = calientes.get(mod) ?? { huella: "", texto: "", fichasPorSegundo: 0, fichas: 0 };
      if (Number(d.prompt_eval_count ?? 0) > 200) c.fichas = Number(d.prompt_eval_count);
      c.huella = huella(prompt(), herramientasLocal(), opciones());
      c.texto = textoPrefijo();
      calientes.set(mod, c);
    } catch { /* Ollama todavía no está */ } finally {
      precalentandoAhora = null;
    }
  })();
  return precalentandoAhora;
}

/** Vuelve a procesar el prefijo aunque la huella no haya cambiado (después de que otro programa usó el modelo). */
export function precalentarAhora(): Promise<void> {
  calientes.delete(modelo());
  return precalentar();
}

/** ¿Está el modelo cargado en Ollama? Si no (se descargó, se reinició Ollama), el panel vuelve a precalentar. */
export async function cargado(m = modelo()): Promise<boolean> {
  try {
    const d = await fetch(`${OLLAMA}/api/ps`, { signal: AbortSignal.timeout(5000) }).then((r) => r.json()) as { models?: Array<{ name: string; model?: string }> };
    return (d.models ?? []).some((x) => x.name === m || x.model === m || x.name === `${m}:latest`);
  } catch { return false; }
}

/** Precalienta si el modelo no está cargado o si el prefijo cambió (el panel lo llama cada pocos minutos con el Local elegido). */
export async function mantenerCaliente(): Promise<void> {
  if (precalentandoAhora) return;
  const c = calientes.get(modelo());
  if (c?.huella !== huella(prompt(), herramientasLocal(), opciones()) || !(await cargado())) await precalentar();
}

/** Lo que el modelo local procesa en cada pedido antes de la charla (para medirlo; igual para todos los agentes). */
export function prefijo(_agente?: string): { sistema: string; herramientas: unknown[]; huella: string } {
  return { sistema: prompt(), herramientas: herramientasLocal(), huella: huella(prompt(), herramientasLocal(), opciones()) };
}
