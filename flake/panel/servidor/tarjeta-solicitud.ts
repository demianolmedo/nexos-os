// La tarjeta de una solicitud del núcleo la escribe el panel (auditoría final, A1). El título y el detalle que vienen en
// compartido/solicitudes.json no se muestran nunca: ese archivo lo puede escribir cualquier proceso de la persona, y la
// tarjeta tiene que decir lo que de verdad se va a hacer. Todas las solicitudes traen `datos` (lo que firma la huella;
// núcleo a119913): el panel comprueba que la huella salga de esos datos y arma el texto con ellos y con su inventario
// (los nombres, el tipo, el peso). La orden después tiene que pedir lo mismo que esos datos (capacidades-ordenes.ts).
import { huellaDe } from "./capacidades-ordenes.ts";
import type { Capacidad } from "./capacidades-nucleo.ts";

export type SolicitudLeida = { id: string; tipo: string; huella: string; datos?: Record<string, unknown> };
export type Nombres = {
  /** La capacidad por su id, del inventario del panel (no del archivo). */
  capacidad: (id: string) => Capacidad | undefined;
  /** El nombre para mostrar de un agente del equipo ("nexo" -> "Nexo"). */
  agente: (id: string) => string;
  /** M4: el cambio del sistema en curso de una orden ("Instalar Codex"), o undefined si ya no corre. */
  cambio?: (orden: string) => string | undefined;
};
export type Tarjeta = { titulo: string; detalle: string[]; noOfrecer: boolean };

/** Desde el núcleo a119913 todas las solicitudes traen `datos` (A1): sin datos o con otra huella, no hay tarjeta. */

const ID_CAP = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,119}$/;
const NOMBRE = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const HERRAMIENTA = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,59}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+~-]{0,39}$/;
const TIPO: Record<string, string> = { skill: "skill", conector: "conector", app: "app", motor: "motor" };
const ID_CONEXION = /^[a-z0-9][a-z0-9-]{0,30}$/;
const ID_ORDEN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
const MOTOR_SESION: Record<string, { nombre: string; de: string }> = { claude: { nombre: "Claude", de: "Anthropic" }, codex: { nombre: "Codex", de: "OpenAI" } };
const NIVEL: Record<string, string> = {
  nexos: "de NexOS", fabricante: "del fabricante", revisado: "revisado", sin_revisar: "sin revisar", persona: "tuya",
  otro_programa: "de otro programa", sistema: "del sistema",
};
const PERMISO: Record<string, string> = { importante: "pregunta lo importante", siempre: "pregunta siempre", apagada: "apagada" };
const ACCION: Record<string, string> = { instalar: "Instalar", quitar: "Quitar", prender: "Prender", apagar: "Apagar", actualizar: "Actualizar" };
const limpio = (t: unknown, n: number) => String(t ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const corto = (t: string, n: number) => (t.length > n ? t.slice(0, n - 1) + "…" : t);
const lista = (xs: string[]) => (xs.length <= 1 ? xs.join("") : xs.length <= 3 ? `${xs.slice(0, -1).join(", ")} y ${xs.at(-1)}` : `${xs.slice(0, 2).join(", ")} y ${xs.length - 2} más`);

/** La tarjeta de la solicitud, o null si no se muestra (datos que faltan, que no dan la huella o que no tienen la forma
 *  de su tipo). */
export function tarjetaDe(s: SolicitudLeida, n: Nombres): Tarjeta | null {
  const d = s.datos;
  if (!d || huellaDe(s.tipo, d) !== s.huella) return null;
  const sin = (titulo: string, detalle: string[]): Tarjeta => ({ titulo: corto(titulo, 120), detalle: detalle.filter(Boolean).slice(0, 20), noOfrecer: false });
  const agente = (x: unknown) => (typeof x === "string" && NOMBRE.test(x) ? n.agente(x) : null);
  const nombreCap = (id: unknown) => (typeof id === "string" && ID_CAP.test(id) ? corto(n.capacidad(id)?.nombre || id, 60) : null);
  if (s.tipo === "plan") {
    // El texto del cambio va en los datos (la huella lo cubre), no en el título del archivo.
    if (typeof d.plan !== "string" || !Array.isArray(d.texto)) return null;
    return sin("Aprobar el cambio del equipo de agentes", d.texto.slice(0, 20).map((x) => limpio(x, 200)));
  }
  if (s.tipo === "deshacer") {
    if (typeof d.todo !== "boolean") return null;
    return sin(d.todo ? "Deshacer todo el último cambio" : "Deshacer el último paso",
      ["El equipo de agentes vuelve a como estaba antes", d.forzar === true ? "Aunque la configuración cambió después" : ""]);
  }
  if (s.tipo === "asignar") {
    const cambios = Array.isArray(d.cambios) ? d.cambios as Array<Record<string, unknown>> : [];
    if (!cambios.length || cambios.length > 50) return null;
    const lineas: string[] = [];
    for (const c of cambios) {
      const cap = nombreCap(c?.capacidad);
      if (!cap) return null;
      if (c.todos === true) { lineas.push(`${cap}: para todos`); continue; }
      const ag = agente(c.agente);
      if (!ag || typeof c.dar !== "boolean") return null;
      lineas.push(`${c.dar ? "Dar" : "Quitar"} ${cap} a ${ag}`);
    }
    return sin(lineas.length > 1 ? `Confirmar ${lineas.length} cambios` : lineas[0], lineas);
  }
  if (s.tipo === "aceptar") {
    const cap = nombreCap(d.capacidad);
    if (!cap) return null;
    return sin(`Aceptar la skill ${cap}`, [`${cap}: no vino de NexOS; desde su próximo turno la usan todos`]);
  }
  if (s.tipo === "aprobacion") {
    // A4: darle un permiso a un agente, una vez o siempre.
    const ag = agente(d.agente), quiere = limpio(d.quiere, 120);
    if (!ag || !quiere || (d.decision !== "una-vez" && d.decision !== "siempre")) return null;
    return sin(`${ag}: ${d.decision === "siempre" ? "siempre" : "una vez"}, ${quiere}`, [`${ag} quiere: ${quiere}`, d.decision === "siempre" ? "Desde ahora lo puede hacer sin preguntar" : "Solo esta vez"]);
  }
  if (s.tipo === "tarea") {
    // A4: una tarea programada deja a un agente trabajando solo.
    if (d.accion === "crear") {
      const ag = agente(d.agente), texto = limpio(d.texto, 180), cron = limpio(d.cron, 60);
      if (!ag || !texto || !cron) return null;
      return sin(`Tarea para ${ag}: ${texto.slice(0, 80)}`, [`Cuándo: ${cron}`, `Qué: ${texto}`, typeof d.hasta === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d.hasta) ? `Hasta: ${d.hasta}` : ""]);
    }
    const tarea = limpio(d.tarea, 80);
    if (!tarea) return null;
    if (d.accion === "reanudar") return sin(`Reanudar la tarea ${tarea}`, ["Vuelve a correr sola"]);
    const ag = agente(d.agente);
    return d.accion === "reasignar" && ag ? sin(`Reasignar la tarea ${tarea}`, [`Pasa a ${ag}`]) : null;
  }
  if (s.tipo === "vigia") {
    // Uno por vez: prender o apagar lo que anota el vigía, o los nombres de los archivos (M1).
    if (typeof d.nombres_archivos === "boolean") {
      return d.nombres_archivos
        ? sin("Nexo anota los nombres de tus archivos", ["Los nombres de lo que bajas y guardas quedan en la bitácora y le llegan a Nexo (también a su motor, si es de la nube)"])
        : sin("Nexo deja de anotar los nombres de tus archivos", ["De los archivos nuevos queda la carpeta, el tipo y el tamaño, sin el nombre"]);
    }
    if (typeof d.activo !== "boolean") return null;
    return d.activo
      ? { titulo: "Nexo mira el equipo", detalle: ["Anota qué apps usas, qué se instala, los errores, la red, los USB y las descargas, en este equipo", "La bitácora no sale del equipo"], noOfrecer: false }
      : { titulo: "Nexo deja de mirar el equipo", detalle: ["Deja de anotar lo que pasa en el equipo", "Lo que ya anotó queda hasta que lo borres"], noOfrecer: false };
  }
  if (s.tipo === "sesion") {
    // M3: iniciar sesión en un motor sin terminal. El panel corre el inicio de sesión oficial afuera de la jaula; la
    // persona lo termina en la página del fabricante. El código que pega no se guarda.
    const m = MOTOR_SESION[String(d.motor ?? "")], conexion = String(d.conexion ?? "");
    if (!m || !ID_CONEXION.test(conexion)) return null;
    return { titulo: `Iniciar sesión en ${m.nombre}: ${conexion}`, detalle: [`Se abre el inicio de sesión de ${m.de} en el navegador`, "NexOS no ve tu contraseña y no guarda el código"], noOfrecer: false };
  }
  if (s.tipo === "cancelar") {
    // M4: cancelar un cambio del sistema trabado. Lo que estaba instalado sigue igual; lo que se bajaba se descarta.
    const orden = String(d.orden ?? "");
    const que = ID_ORDEN.test(orden) ? n.cambio?.(orden) : undefined;
    if (!que) return null;
    return { titulo: corto(`Cancelar: ${que}`, 120), detalle: ["El sistema queda como estaba antes de este cambio", "Lo que ya se bajó no se usa"], noOfrecer: false };
  }
  if (s.tipo === "vigia_borrar") {
    const que = String(d.borrar ?? "");
    if (que !== "todo" && !/^\d{4}-\d{2}-\d{2}$/.test(que)) return null;
    return { titulo: que === "todo" ? "Borrar lo que Nexo anotó del equipo" : `Borrar lo anotado el ${que}`, detalle: ["No se puede deshacer", "Nexo deja de recordarlo"], noOfrecer: false };
  }
  if (!ACCION[s.tipo] && s.tipo !== "permiso") return null;
  const ids = Array.isArray(d.capacidades) ? d.capacidades.map(String) : [];
  if (!ids.length || ids.length > 50 || !ids.every((x) => ID_CAP.test(x)) || String(d.accion ?? "") !== s.tipo) return null;
  const caps = ids.map((id) => ({ id, c: n.capacidad(id) }));
  const nombre = (x: { id: string; c?: Capacidad }) => corto(x.c?.nombre || x.id, 60);
  const pide = typeof d.pide === "string" && (d.pide === "dueño" || NOMBRE.test(d.pide)) ? d.pide : "";
  if (s.tipo === "permiso") {
    const herramienta = String(d.herramienta ?? ""), nivel = String(d.nivel ?? "");
    if (ids.length !== 1 || !HERRAMIENTA.test(herramienta) || !PERMISO[nivel]) return null;
    const que = (caps[0].c?.herramientas?.find((h) => h.nombre === herramienta)?.que ?? "").replace(/\.$/, "");
    const detalle = nivel === "apagada" ? ["Ningún agente va a poder usarla" + (que ? `: ${que.charAt(0).toLowerCase()}${que.slice(1)}` : ""), "La puedes volver a prender cuando quieras"]
      : nivel === "siempre" ? ["Cada vez que un agente la quiera usar, te pregunta antes", ...(que ? [`Sirve para: ${que}`] : [])]
        : ["Pregunta antes solo si es algo importante, como viene de fábrica", ...(que ? [`Sirve para: ${que}`] : [])];
    return { titulo: corto(`${nombre(caps[0])}: «${herramienta}» ${PERMISO[nivel]}`, 120), detalle, noOfrecer: false };
  }
  const programa = d.programa == null ? undefined : String(d.programa);
  if (programa !== undefined && !ID_CAP.test(programa)) return null;
  // El nombre del programa: el de su app, si está entre lo pedido; si no, lo pedido.
  const app = programa ? caps.find((x) => x.c?.tipo === "app" && x.c.programa === programa) ?? caps.find((x) => x.c?.programa === programa) : undefined;
  const queSe = app && caps.length > 1 ? `${nombre(app)} (${caps.length} partes)` : lista(caps.map(nombre));
  if (s.tipo === "actualizar") {
    const v = d.versiones && typeof d.versiones === "object" && !Array.isArray(d.versiones) ? d.versiones as Record<string, unknown> : null;
    const desde = d.desde && typeof d.desde === "object" && !Array.isArray(d.desde) ? d.desde as Record<string, unknown> : {};
    if (!v || !ids.every((id) => typeof v[id] === "string" && VERSION.test(String(v[id])))) return null;
    const deA = (id: string) => `de ${typeof desde[id] === "string" && VERSION.test(String(desde[id])) ? desde[id] : "la actual"} a ${v[id]}`;
    return {
      titulo: corto(caps.length === 1 ? `Actualizar ${nombre(caps[0])}: ${deA(ids[0])}` : `Actualizar ${queSe}`, 120),
      detalle: caps.map((x) => `${nombre(x)}: ${deA(x.id)}`), noOfrecer: false,
    };
  }
  const detalle: string[] = [];
  // Un motor a pedido lo pide solo la persona (el núcleo lo exige): sin "dueño", no hay tarjeta.
  const motores = caps.filter((x) => x.c?.tipo === "motor");
  if (motores.length && pide !== "dueño") return null;
  if (s.tipo === "instalar") {
    for (const x of caps) detalle.push(`${nombre(x)} (${TIPO[x.c?.tipo ?? ""] ?? "capacidad"}, ${NIVEL[x.c?.nivel ?? ""] ?? "sin revisar"})` + (x.c?.puede?.[0] ? `: ${corto(x.c.puede[0], 100)}` : ""));
    if (caps.every((x) => typeof x.c?.descarga_mb === "number" && typeof x.c?.disco_mb === "number")) {
      detalle.push(`Pesa ${Math.round(caps.reduce((a, x) => a + x.c!.descarga_mb!, 0))} MB para bajar y ${Math.round(caps.reduce((a, x) => a + x.c!.disco_mb!, 0))} MB en el disco`);
    }
    if (pide && pide !== "dueño") detalle.push(`Lo pide ${n.agente(pide)}`);
    if (motores.length) {
      // Un motor no se reparte entre agentes: se usa al elegirlo; después se inicia sesión con la cuenta del fabricante.
      for (const x of motores) detalle.push(`Después inicias sesión en ${nombre(x)} con tu cuenta de ${x.c?.de ?? "su fabricante"}`);
      return { titulo: corto(`${ACCION[s.tipo]} ${queSe}`, 120), detalle: detalle.slice(0, 20), noOfrecer: false };
    }
    const para = d.para;
    const conector = caps.some((x) => x.c?.tipo === "conector");
    const usan = para === "todos" ? "todos los agentes"
      : Array.isArray(para) && para.length && para.every((p) => typeof p === "string" && NOMBRE.test(p)) ? lista(para.map((p) => n.agente(String(p))))
        : conector ? (caps.every((x) => x.c?.tipo === "conector") ? "solo Nexo (los conectores)" : "la app y la skill, todos; el conector, solo Nexo") : "todos los agentes";
    detalle.push(`Lo van a usar: ${usan}`);
  } else {
    for (const x of caps) detalle.push(nombre(x) + (s.tipo === "quitar" && x.c?.tipo === "skill" && x.c.instalada_por === "por_fuera" ? ": queda guardada por si la quieres de vuelta" : ""));
    if (pide && pide !== "dueño") detalle.push(`Lo pide ${n.agente(pide)}`);
  }
  // "No ofrecer más" (formato de 51): solo en instalar, cuando no lo pidió el dueño (una propuesta de Nexo o de un agente).
  return { titulo: corto(`${ACCION[s.tipo]} ${queSe}`, 120), detalle: detalle.slice(0, 20), noOfrecer: s.tipo === "instalar" && pide !== "dueño" };
}
