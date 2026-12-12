// El prefijo del motor Local: instrucciones y herramientas, iguales para el precalentado, para todos los pedidos y para
// todos los agentes del equipo (docs/local-rapido-y-veraz-spec.md, 2.1 y 2.4).
//
// Por qué tiene que ser idéntico: qwen3.5 es un modelo híbrido (capas recurrentes). Ollama solo puede volver a un punto de
// control guardado cerca del final de la entrada anterior; si la entrada nueva difiere antes de ese punto, aunque sea en
// una palabra, se procesa todo de nuevo (~20 fichas por segundo en la laptop). Medido en el banco de la Mac con el mismo
// modelo (qwen3.5:4b Q4_K_M) y el código anterior a 22dc25e: el precalentado mandaba 11 herramientas y el pedido 15;
// compartían exactamente 894 fichas (hasta el final de pedir_confirmacion) y el pedido se reprocesaba entero.
//
// Por eso acá no entra nada que varíe entre pedidos: ni la lista del equipo, ni el índice de skills, ni quién es el agente
// (eso va en el mensaje). Y por eso las herramientas del Local son pocas y agrupadas: cada herramienta suma ~40 fichas de
// estructura además de su texto, y cada 100 fichas son ~5 s cada vez que algo obliga a reprocesar.
import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import { leerInventario } from "../herramientas.ts";
import { normalizar } from "../util.ts";
import { resolverUrl } from "../control.ts";
import { quePasoDirecto, limpiar } from "../ordenes.ts";

const S = { type: "string" };
const N = { type: "integer" };
const B = { type: "boolean" };
const lista = (...v: string[]) => ({ type: "string", enum: v });
const f = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: "function", function: { name, description, parameters: { type: "object", properties, required } } });

/** Las herramientas que ve el Local (12). Las demás motores usan las completas del MCP "nexos". Medido en el banco (qwen3.5,
 *  plantilla con XML por herramienta y por parámetro): cada herramienta cuesta ~20 fichas de estructura más su texto, y
 *  cada parámetro ~12. Por eso volumen va dentro de medios, ventanas y teclado son "pantalla", decirle_a y crear_agente
 *  son "equipo", y que_hay no tiene parámetros. Lo que sale del equipo o no
 *  tiene vuelta lo pregunta el sistema solo (frenos de comando y del navegador): el Local no necesita pedir_confirmacion. */
export const HERRAMIENTAS_LOCAL = [
  f("comando", "Corre un comando de bash y devuelve la salida.", { cmd: S }, ["cmd"]),
  f("apps", "Abre una app o un archivo, o instala, quita o busca un paquete.", { accion: lista("abrir", "instalar", "quitar", "buscar"), nombre: S }, ["accion", "nombre"]),
  f("abrir_url", "Abre un sitio o dirección; si es otro texto, lo busca.", { url: S }, ["url"]),
  f("medios", "Lo que suena. poner: busca en YouTube y reproduce. volumen: 0 a 100 o silencio.", { accion: lista("estado", "reproducir", "pausar", "siguiente", "anterior", "poner", "volumen"), texto: S }, ["accion"]),
  f("que_hay", "Ventanas, pestañas, lo que suena, disco, memoria y lo que pasó.", {}),
  // leer, clic y menu: los controles de la ventana como texto (herramienta app, control de apps 5.3). Los conectores, en
  // cambio, van por comando (nexos-conector): sumarlos como herramienta eran 93 fichas (13.6).
  f("pantalla", "Escribe (enviar: con Enter) o aprieta teclas; enfoca o cierra una ventana; leer, clic y menu usan sus controles.", { accion: lista("escribir", "enviar", "teclas", "enfocar", "cerrar", "leer", "clic", "menu"), texto: S }, ["accion", "texto"]),
  f("navegador", "Páginas: leer da elementos numerados; clic o escribir con n o texto.", { accion: lista("pestañas", "leer", "clic", "escribir", "cerrar"), n: N, texto: S }, ["accion"]),
  f("leer_skill", "Lee una skill guardada; sin nombre, la lista.", { nombre: S }),
  f("memoria", "Busca lo anotado o anota un dato nuevo.", { accion: lista("buscar", "anotar"), texto: S }, ["accion", "texto"]),
  f("equipo", "Otros agentes: decir le escribe a agente; crear arma uno con texto de función; sin agente, la lista.", { accion: lista("decir", "crear"), agente: S, texto: S, respuesta_a: S }, ["accion"]),
];

/** Las carpetas de la persona en una línea corta (fijas en cada equipo: si cambian, cambia la huella y se precalienta). */
function carpetas(): string {
  const c = leerInventario().carpetas ?? {};
  const casa = `/home/${userInfo().username}`;
  const corto = (p?: string) => (p ? p.replace(casa, "~") : "");
  const partes = [["Escritorio", c.DESKTOP], ["Descargas", c.DOWNLOAD], ["Documentos", c.DOCUMENTS]].filter(([, v]) => v).map(([k, v]) => `${k} ${corto(v)}`);
  return partes.length ? partes.join(", ") : "~/Escritorio, ~/Descargas, ~/Documentos";
}

/** Las instrucciones del Local: fijas y cortas. Lo que no se toca (credenciales, sesiones, puntos de restauración) no hace
 *  falta decirlo acá: los frenos de "comando" lo preguntan (control.ts, frenoComando). */
export function instrucciones(): string {
  return `Eres el agente de NexOS (NixOS con XFCE): haces lo que pide la persona con las herramientas y contestas en castellano, en una o dos frases, sin emojis.
- La herramienta más específica; comando solo si no hay otra. Usuario ${userInfo().username}; carpetas: ${carpetas()}.
- Instalar o quitar: solo apps; nunca pacman, apt, nix-env ni sudo.
- Lo que sale del equipo o no tiene vuelta lo pregunta el sistema; si la persona dice que no, no insistas.
- Charla o preguntas generales: sin herramientas. memoria: buscar lo que te dijo, anotar si pide recordar. leer_skill si no sabes cómo. Lo previo a "Pedido:" es del sistema.
- Dices que algo está hecho solo si la herramienta devolvió HECHO; si devolvió NO SE PUDO, dices qué falló.`;
}

/** Huella del prefijo (instrucciones, herramientas y opciones del modelo): si cambia entre el precalentado y un pedido,
 *  ese pedido va a reprocesar todo. */
export function huella(sistema: string, herramientas: unknown, opciones: Record<string, unknown>): string {
  const { num_predict: _n, ...fijas } = opciones;
  return createHash("sha256").update(JSON.stringify([sistema, herramientas, fijas])).digest("hex").slice(0, 16);
}

/** Dónde difieren dos textos (para el registro: la posición del primer carácter distinto). */
export function primeraDiferencia(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : n;
}

export type Traduccion =
  | { tipo: "herramienta"; nombre: string; args: Record<string, unknown> }
  | { tipo: "eco"; nombre: "buscar_en_el_cerebro" | "anotar" | "decirle_a"; args: Record<string, unknown> }
  | { tipo: "skill"; nombre: string }
  | { tipo: "crear_agente"; args: Record<string, unknown> }
  | { tipo: "desconocida"; nombre: string };

const txt = (v: unknown) => (v === undefined || v === null ? "" : String(v));

/** De la herramienta agrupada del Local a la herramienta real (la misma implementación que usan los otros motores). */
/** ¿Hay una app instalada con ese nombre? (para no mandar al navegador una app que también es un sitio, como Spotify). */
function esAppInstalada(n: string): boolean {
  const q = normalizar(n);
  return !!q && leerInventario().apps.some((x) => [x.nombre, x.nombre_es, x.generico, x.id].some((v) => v && normalizar(v) === q));
}

/** "sube el volumen 10" es relativo; "al 30 %", "al máximo" o "en 50" no (banco del Local del 10-dic: lo dejaba en 10 %). */
export function volumenRelativo(pedido: string): 1 | -1 | 0 {
  const t = normalizar(pedido);
  if (!/volumen|sonido|fuerte|bajito/.test(t) || /\b(al?|en)\s+\d{1,3}\b|maxim|minim|\bpor ?ciento\b.*\bal\b/.test(t)) return 0;
  if (/\b(sub\w*|aument\w*|mas fuerte|mas alto|subile)\b/.test(t)) return 1;
  if (/\b(baj\w*|dismin\w*|mas bajo|mas bajito|bajale)\b/.test(t)) return -1;
  return 0;
}

/** ¿El pedido pregunta por un dato del equipo? "disco", "memoria", "bateria", "red" o "". Lo que la persona dijo antes
 *  ("¿te acuerdas de la batería que te dije?") no es un dato del equipo: va a la memoria. */
export function datoDelEquipo(pedido: string): "disco" | "memoria" | "bateria" | "red" | "" {
  const t = normalizar(pedido);
  const recuerdo = /\b(te dije|te conte|me dijiste|acord|record|anot|guard)\w*/.test(t);
  if (!recuerdo && /\b(bateria|cargando|enchufad[oa])\b/.test(t)) return "bateria";
  // "¿Estoy conectado a internet?" sí; "conéctate al wifi de casa" o "busca en internet X" no son una pregunta por el dato.
  if (!recuerdo && (/\b(internet|wifi|conexion)\b/.test(t) || /\bestoy conectad[oa]\b/.test(t))
    && !/\b(busc|googl|averigu|abr|precio|noticia|desconect|activ|apag|prend|cambi|olvid)\w*/.test(t) && !/\bconecta(te|r|lo|me)?\b/.test(t)) return "red";
  // "¿Te acuerdas qué disco te dije que me gustaba?" es la memoria o música, no el disco del equipo (revisión de Fable).
  if (/\b(disco|espacio libre|almacenamiento)\b/.test(t) && !/\b(archivo|carpeta|copi|mov|borr)\w*/.test(t) && !/\b(te dije|anot|record|acord|comun|musica|cancion|album|banda|escuch)\w*/.test(t)) return "disco";
  if (/\b(memoria|ram)\b/.test(t) && /\b(libre|queda|hay|tengo|cuanta|usada|uso)\b/.test(t) && !/\b(te dije|anot|record|acord|comun)\w*/.test(t)) return "memoria";
  return "";
}

/** ¿El pedido pregunta por lo que pasó en el equipo (errores, cierres, lo de hoy)? La orden directa (quePasoDirecto) más
 *  las formas sueltas ("¿hubo algún error hoy en la compu?"). Lo que la persona contó antes no: eso es la memoria. */
export function loQuePaso(pedido: string): ReturnType<typeof quePasoDirecto> | null {
  const t = limpiar(pedido);
  const directa = quePasoDirecto(t);
  if (directa) return directa;
  if (/\b(te dije|te conte|me dijiste|acord|record|anot|guard)\w*/.test(t)) return null;
  if (/\b(que|por que) (paso|ha pasado|hubo|sucedio|ocurrio|se (cerro|colgo|cayo|trabo|tildo))\b|\bhubo (algun|algo|errores?|problemas?)\b/.test(t)
    && /\b(maquina|equipo|compu|computadora|laptop|notebook|pc|sistema|hoy|ayer|recien|ultima hora)\b/.test(t)) return { tipo: "herramienta", herramienta: "que_paso", args: {}, frase: "que_paso" };
  return null;
}

// Lo que un modelo chico intenta para instalar o quitar con un gestor de paquetes (laptop, 10-dic: "quita cowsay" probó
// pacman, nix-env y nix profile): va a la herramienta de verdad, que pide la tarjeta. El nombre es lo último que no es
// una opción.
const GESTOR = /^\s*(?:sudo\s+(?:-\S+\s+)*)?(?:pacman|yay|paru|apt(?:-get)?|aptitude|dnf|yum|zypper|apk|emerge|snap|flatpak|brew|nix-env|nix(?:-|\s+)profile|nix-profile)\b(.*)$/;
export function gestorDePaquetes(cmd: string): { accion: "instalar" | "quitar" | "buscar"; nombre: string } | null {
  const m = GESTOR.exec(cmd.split(/&&|;|\|/)[0] ?? "");
  if (!m) return null;
  const resto = m[1].trim();
  const partes = resto.split(/\s+/).filter(Boolean);
  const nombre = [...partes].reverse().find((x) => !x.startsWith("-") && /^[A-Za-z0-9][\w.+-]*$/.test(x) && !/^(install|remove|uninstall|erase|purge|search|query|add|del|info|-S|-R)$/i.test(x))?.replace(/^nixpkgs[#.]/, "") ?? "";
  if (!nombre) return null;
  // Un id de flatpak ("org.gimp.GIMP") nombra el programa en su última parte.
  const programa = /^[a-z][\w-]*\.[\w-]+\.[\w.-]+$/i.test(nombre) ? nombre.split(".").pop()!.toLowerCase() : nombre;
  const quita = /(^|\s)(-R\w*|remove|uninstall|erase|purge|del|-e|--uninstall)(\s|$)/.test(` ${resto} `);
  const busca = /(^|\s)(-Ss|-As|-Q\w*|search|query|info|-qa)(\s|$)/.test(` ${resto} `);
  return { accion: quita ? "quitar" : busca ? "buscar" : "instalar", nombre: programa };
}

/** "Busca en internet X" / "googlea X" / "busca en la web X": lo que hay que buscar, o null. */
export function buscaEnInternet(pedido: string): string | null {
  const t = pedido.trim();
  // Sin \b después del verbo: "buscá" (con voseo) termina en una letra con tilde, que para \w no es letra.
  const m = /(?:^|\s)(?:busc\S*|googl\S*|averigu\S*)\s+(?:en\s+(?:internet|google|la\s+web|l[ií]nea)\s+)?(.*)$/i.exec(t);
  if (!m || !/\b(internet|google|la web|en l[ií]nea|googl)/i.test(t)) return null;
  const q = m[1].replace(/\b(en\s+(?:internet|google|la\s+web|l[ií]nea))\b/i, "").replace(/[.?!¿¡]+$/g, "").trim();
  return q || null;
}

export function traducir(nombre: string, args: Record<string, unknown>, pedido = ""): Traduccion {
  const a = args ?? {};
  switch (nombre) {
    case "apps": {
      const accion = txt(a.accion).toLowerCase();
      const n = txt(a.nombre ?? a.name);
      if (accion === "instalar") return { tipo: "herramienta", nombre: "instalar_app", args: { nombre: n } };
      if (accion === "quitar") return { tipo: "herramienta", nombre: "quitar_app", args: { nombre: n } };
      if (accion === "buscar") return { tipo: "herramienta", nombre: "buscar_paquete", args: { texto: n } };
      // Una ruta es un archivo: se abre con su app, una vez, al final (control de apps, 4.1).
      if (/^[~/]/.test(n.trim()) || /\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf|pdf|txt|md|csv|png|jpe?g|webp|gif|svg|blend|xcf|mp3|mp4|mkv|zip)$/i.test(n.trim())) return { tipo: "herramienta", nombre: "abrir_app", args: { archivo: n.trim() } };
      // "Abre youtube": un sitio conocido que no es una app instalada va al navegador (banco del 10-dic: sin segunda
      // vuelta, el "no es una app" quedaba como respuesta).
      if (n.trim() && !esAppInstalada(n) && resolverUrl(n)) return { tipo: "herramienta", nombre: "abrir_url", args: { url: n.trim(), busqueda: false } };
      return { tipo: "herramienta", nombre: "abrir_app", args: { nombre: n } };
    }
    case "que_hay": {
      // "¿Qué pasó en la máquina?" es la bitácora del vigía (que_paso), no lo de ahora.
      const qp = !txt(a.solo) ? loQuePaso(pedido) : null;
      if (qp && qp.tipo === "herramienta") return { tipo: "herramienta", nombre: "que_paso", args: qp.args };
      // Si el pedido pregunta por el disco o la memoria, se filtra a eso: la respuesta es el dato, sin otra vuelta.
      const solo = txt(a.solo).toLowerCase() || datoDelEquipo(pedido);
      if (solo === "apps" || solo === "servicios") return { tipo: "herramienta", nombre: "inventario", args: { filtro: solo } };
      return { tipo: "herramienta", nombre: "que_hay", args: solo && solo !== "equipo" ? { solo } : {} };
    }
    case "medios": {
      const accion = txt(a.accion).toLowerCase();
      // "reproducir" con un título es poner eso (banco del 10-dic: "Pon Whiskey in the Jar" llegaba como reproducir).
      if (accion === "reproducir" && txt(a.texto).trim()) return { tipo: "herramienta", nombre: "medios", args: { ...a, accion: "poner" } };
      if (accion !== "volumen") return { tipo: "herramienta", nombre: "medios", args: a };
      const t = normalizar(txt(a.texto ?? a.nivel));
      const nivel = /(\d{1,3})/.exec(t)?.[1];
      if (/silenci|mute|sin sonido/.test(t)) return { tipo: "herramienta", nombre: "volumen", args: { silencio: true } };
      if (/con sonido|quita.*silencio|desmute/.test(t)) return { tipo: "herramienta", nombre: "volumen", args: { silencio: false } };
      const signo = /^[+-]/.test(t) ? (t.startsWith("-") ? -1 : 1) : volumenRelativo(pedido);
      if (signo) return { tipo: "herramienta", nombre: "volumen", args: { cambio: signo * Number(nivel ?? 10) } };
      return { tipo: "herramienta", nombre: "volumen", args: nivel ? { nivel: Number(nivel) } : {} };
    }
    case "pantalla": {
      const accion = txt(a.accion).toLowerCase(), t = txt(a.texto);
      if (accion === "enfocar" || accion === "cerrar") return { tipo: "herramienta", nombre: "ventanas", args: { accion, ventana: t } };
      if (accion === "leer") return { tipo: "herramienta", nombre: "app", args: { accion: "leer", ...(t.trim() ? { nombre: t.trim() } : {}) } };
      if (accion === "clic") return { tipo: "herramienta", nombre: "app", args: /^\d+$/.test(t.trim()) ? { accion: "clic", n: Number(t.trim()) } : { accion: "clic", nombre: t.trim() } };
      if (accion === "menu") return { tipo: "herramienta", nombre: "app", args: { accion: "menu", nombre: t.trim() } };
      if (accion === "teclas") return { tipo: "herramienta", nombre: "teclado", args: { accion: "tecla", teclas: t } };
      return { tipo: "herramienta", nombre: "teclado", args: { accion: "escribir", texto: t, enter: accion === "enviar" || a.enter === true } };
    }
    case "abrir_url": {
      // Sin el parámetro busqueda (12 fichas menos): lo que no es una dirección ni un sitio conocido se busca.
      const u = txt(a.url ?? a.texto);
      return { tipo: "herramienta", nombre: "abrir_url", args: { url: u, busqueda: a.busqueda === true || !resolverUrl(u) } };
    }
    case "equipo": {
      const accion = txt(a.accion).toLowerCase();
      if (accion === "crear") return { tipo: "crear_agente", args: { nombre: txt(a.agente ?? a.nombre), funcion: txt(a.texto ?? a.funcion) } };
      return { tipo: "eco", nombre: "decirle_a", args: { agente: txt(a.agente).toLowerCase(), mensaje: txt(a.texto ?? a.mensaje), ...(a.respuesta_a ? { respuesta_a: txt(a.respuesta_a) } : {}) } };
    }
    case "teclado": {
      const teclas = txt(a.teclas);
      return { tipo: "herramienta", nombre: "teclado", args: teclas ? { accion: "tecla", teclas } : { accion: "escribir", texto: txt(a.texto), enter: a.enter === true } };
    }
    case "navegador": {
      const accion = txt(a.accion);
      // Escribir en una página manda con Enter (un buscador, el caso común); un inicio de sesión pide permiso igual.
      if (accion === "escribir" && a.n !== undefined && a.valor === undefined) return { tipo: "herramienta", nombre: "navegador", args: { accion, n: a.n, valor: txt(a.texto), enter: a.enter !== false } };
      return { tipo: "herramienta", nombre: "navegador", args: a };
    }
    case "memoria": {
      const accion = txt(a.accion).toLowerCase();
      const texto = txt(a.texto ?? a.consulta);
      if (accion === "anotar") return { tipo: "eco", nombre: "anotar", args: { titulo: txt(a.titulo) || texto.split(/[.:;\n]/)[0].slice(0, 60), texto } };
      return { tipo: "eco", nombre: "buscar_en_el_cerebro", args: { consulta: texto } };
    }
    case "decirle_a": return { tipo: "eco", nombre: "decirle_a", args: a };
    case "comando": {
      // "Busca en internet …" que el modelo resuelve con curl a una página cualquiera: va al navegador con la búsqueda
      // (banco del 10-dic, criterio 12: "el precio del dólar" bajaba un artículo de la BBC).
      const cmd = txt(a.cmd ?? a.command);
      const q = buscaEnInternet(pedido);
      if (q && /^\s*(curl|wget)\b/.test(cmd)) return { tipo: "herramienta", nombre: "abrir_url", args: { url: q, busqueda: true } };
      // pacman, apt, nix-env, nix profile, sudo…: instalar y quitar van por su herramienta (la tarjeta), buscar también.
      const g = gestorDePaquetes(cmd);
      if (g) return g.accion === "buscar" ? { tipo: "herramienta", nombre: "buscar_paquete", args: { texto: g.nombre } }
        : { tipo: "herramienta", nombre: g.accion === "quitar" ? "quitar_app" : "instalar_app", args: { nombre: g.nombre } };
      return { tipo: "herramienta", nombre: "comando", args: a };
    }
    case "leer_skill": return { tipo: "skill", nombre: txt(a.nombre).replace(/[^\w.-]/g, "") };
    case "crear_agente": return { tipo: "crear_agente", args: a };
    // Los nombres de siempre también valen (un modelo que se acuerda de las herramientas de antes).
    case "volumen": case "ventanas": case "pedir_confirmacion": case "app":
    case "abrir_app": case "instalar_app": case "quitar_app": case "buscar_paquete": case "inventario": case "gestos":
      return { tipo: "herramienta", nombre, args: a };
    case "anotar": case "buscar_en_el_cerebro": return { tipo: "eco", nombre, args: a };
    default: return { tipo: "desconocida", nombre };
  }
}

/** Acciones con efecto: si es la única herramienta del pedido y devolvió HECHO o NO SE PUDO, la respuesta es su frase y
 *  no hay segunda vuelta por el modelo (spec, 2.5 y 3.1): la mitad del tiempo, y es la vuelta donde un modelo chico inventa. */
export function esAccionSimple(nombre: string, args: Record<string, unknown>): boolean {
  const a = txt(args?.accion).toLowerCase();
  switch (nombre) {
    case "abrir_app": case "instalar_app": case "quitar_app": case "abrir_url": case "anotar": case "decirle_a": case "crear_agente": case "teclado": case "gestos":
      return true;
    case "volumen": return args?.nivel !== undefined || args?.silencio !== undefined;
    case "que_hay": return /^(disco|memoria|equipo|bateria|red)/.test(txt(args?.solo).toLowerCase());
    case "app": return ["clic", "menu", "escribir", "elegir"].includes(a);
    case "medios": return a !== "estado" && a !== "";
    case "ventanas": return a === "enfocar" || a === "cerrar";
    case "navegador": return ["clic", "escribir", "cerrar", "enfocar", "atras", "recargar", "abrir"].includes(a);
    default: return false;
  }
}

/** La frase de una herramienta para la persona: sin el prefijo, con mayúscula; si no se pudo, lo dice. */
export function fraseDeResultado(texto: string): string {
  const m = /^(HECHO|NO SE PUDO):\s*(.*)/.exec(texto.split("\n")[0]) ?? [];
  const cuerpo = (m[2] ?? texto.split("\n")[0]).trim();
  const fr = cuerpo.charAt(0).toUpperCase() + cuerpo.slice(1);
  return m[1] === "NO SE PUDO" ? `No se pudo: ${fr}` : fr;
}
