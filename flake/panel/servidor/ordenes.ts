// Órdenes directas: lo común se resuelve sin pasar por ningún motor, en menos de un segundo y sin gastar cupo
// (docs/control-total-spec.md, sección 6). Solo frases cortas y claras: sin negaciones, sin "y" ni comas. Ante cualquier
// duda, null y sigue el motor. La isla lo muestra como un pedido normal, con sus pasos y su línea de "Comprobado".
import { normalizar } from "./util.ts";
import { buscarApp } from "./herramientas.ts";
import { resolverUrl } from "./control.ts";

export type Orden =
  | { tipo: "respuesta"; texto: string }
  | { tipo: "herramienta"; herramienta: string; args: Record<string, unknown>; relativo?: number; frase?: "que_hay" | "que_paso" }
  | { tipo: "no_instalada"; nombre: string };

/** El pedido sin saludo, signos ni "por favor", en minúsculas y sin tildes. */
export function limpiar(texto: string): string {
  return normalizar(texto).replace(/[¿?¡!,;:"«»]+/g, " ").replace(/\.(?!\w)|(?<!\w)\./g, " ").replace(/\s+/g, " ").trim()
    .replace(/^(hola |oye |che )?(nexo |nexos )?(por favor )?/, "").replace(/ por favor$/, "").trim();
}

const PAUSA = /^(pausa|pausar|pausa(lo|la)|pone pausa|pon pausa|pone(lo|la) en pausa|para (la musica|el video|la cancion|el tema|eso)|deten(e)? (la musica|el video)|stop)$/;
const SEGUIR = /^(segui|sigue|seguir|continua|continuar|reanuda|reanudar|reproduci|reproduce|reproducir|play|dale play|pone play|despausa|quita la pausa|saca la pausa)$/;
const SIGUIENTE = /^((la |el )?(siguiente|proxima|proximo)( cancion| tema| video)?|pasa a la siguiente|pasa al siguiente|otra cancion|cambia de (cancion|tema))$/;
const ANTERIOR = /^((la |el )?anterior( cancion| tema| video)?|volve a la anterior|vuelve a la anterior|volve al anterior|vuelve al anterior)$/;
const QUE_SUENA = /^(que (esta sonando|suena|cancion es( esta)?|tema es( este)?|es esto que suena|estoy escuchando)|que se esta reproduciendo)$/;
const QUE_HAY = /^(que (tengo|hay|esta) abierto|que tengo abierto ahora|que ventanas (tengo|hay)( abiertas)?|que (programas|apps|aplicaciones) (tengo|hay) abiert[oa]s|que hay en (la )?pantalla)$/;
const PESTAÑAS = /^(que pestanas (tengo|hay)( abiertas)?|cuantas pestanas (tengo|hay)( abiertas)?)$/;
// Disco y memoria: el dato real, sin modelo (banco del 10-dic: por el modelo tardaba 83 s y una vez lo inventó).
const DISCO = /^((cuanto|que) (disco|espacio)( libre)? (me )?(queda|quedan|hay|tengo)( libre)?( en el disco)?|cuanto (espacio|lugar) (libre )?(me )?(queda|hay|tengo)( en el disco)?|cuanto disco libre (hay|tengo|me queda)|espacio (libre )?en (el )?disco)$/;
// Batería y conexión (pedido del 10-dic para la demo: por el modelo fallaba la mitad de las veces).
const BATERIA = /^((cuanta|que) (bateria|carga)( me)? (tengo|queda|hay|le queda)( de bateria)?|cuanta bateria|como (esta|anda|va) la bateria|(nivel|porcentaje|estado) de (la )?bateria|(la )?bateria|(se )?esta cargando( la bateria)?|esta enchufad[oa]|estoy enchufad[oa]|cuanto (me )?dura la bateria|cuanto le queda a la bateria)$/;
const RED = /^(estoy conectad[oa]( a internet| a la red| a (el )?wifi)?|tengo (internet|conexion|wifi|red)|hay (internet|conexion|red)|(a )?que (red|wifi) estoy( conectad[oa])?|que wifi (tengo|estoy usando|uso)|como esta (la conexion|internet|el wifi)|anda (internet|el wifi))$/;
// La escucha "Hola Nexo" y la cámara de los gestos (spec del ecosistema, criterio 27): apagar o pausar es directo;
// prender lo confirma la persona con una tarjeta (lo hace la herramienta).
const ESCUCHA = "(la )?escucha( de)?( hola nexo)?";
const ESCUCHA_APAGAR = new RegExp(`^((apaga|apagar|apagame|desactiva|desactivar|corta|cortar) ${ESCUCHA}|deja de escuchar(me)?)$`);
const ESCUCHA_PAUSAR = new RegExp(`^(pausa|pausar|pausame|pone en pausa) ${ESCUCHA}$`);
const ESCUCHA_PRENDER = new RegExp(`^((prende|prender|prendeme|activa|activar|encende|encender|reanuda|reanudar) ${ESCUCHA}|volve a escuchar(me)?)$`);
const CAMARA = "(la camara( de (los )?gestos)?|los gestos)";
const CAMARA_APAGAR = new RegExp(`^(apaga|apagar|apagame|desactiva|desactivar) ${CAMARA}$`);
const CAMARA_PAUSAR = new RegExp(`^(pausa|pausar|pausame|pone en pausa) ${CAMARA}$`);
const CAMARA_PRENDER = new RegExp(`^(prende|prender|prendeme|activa|activar|encende|encender) ${CAMARA}$`);
const MEMORIA = /^(cuanta (memoria|ram)( libre)? (me )?(queda|hay|tengo)( libre)?|cuanta memoria libre (hay|tengo|me queda)|memoria libre)$/;
const FONDO = /^(que (esta corriendo|hay|corre|se esta ejecutando|tengo corriendo)( en segundo plano| de fondo)?|que hay en segundo plano|que corre de fondo|que procesos (hay|tengo|estan corriendo))$/;

// Lo que pasó en el equipo (conciencia de la máquina, criterios 13 y 14): con datos de la bitácora, sin modelo y sin
// suponer. "¿Qué pasó en la máquina (ayer | en la última hora)?" y "¿Por qué se cerró X?".
const MAQUINA = "(la maquina|el equipo|la compu|la computadora|la laptop|la notebook|la pc|el sistema|mi (compu|computadora|laptop|notebook|pc|equipo|maquina))";
const CUANDO = "(hoy|ayer|en el dia|esta (manana|tarde|noche)|desde (ayer|esta manana)|en (la|esta) ultima hora|en (las|los) ultim[oa]s (\\d+) (horas?|minutos?|dias?))";
const QUE_PASO = new RegExp(`^(que (paso|ha pasado|hubo|sucedio|ocurrio)|que cosas (pasaron|hubo)|(contame|decime|dime|cuentame) que paso)(?: ${CUANDO})? (en|con) ${MAQUINA}(?: ${CUANDO})?$`);
// Sin nombrar la máquina, con el cuándo ("¿qué pasó hoy?", "¿qué pasó en la última hora?") o sola ("¿qué pasó?",
// "¿qué pasó recién?": la última hora). "¿Qué hubo?" solo no: en varios países es un saludo.
const QUE_PASO_CUANDO = new RegExp(`^(que (paso|ha pasado|hubo|sucedio|ocurrio)|que cosas (pasaron|hubo)|(contame|decime|dime|cuentame) que paso) ${CUANDO}$`);
const QUE_PASO_SOLO = /^((contame|decime|dime|cuentame) )?que (paso|ha pasado|sucedio|ocurrio)( recien| hace un rato| ahora)?$/;
const POR_QUE = /^por que (se (cerro|colgo|cayo|murio|rompio|trabo|tildo|crasheo|cierra|cuelga|cae)|fallo|falla)( sol[oa])? (el |la |los |las |mi )?(.{2,40}?)( de nuevo| otra vez| recien| hoy| ayer)?$/;
const NO_ES_APP = /^(pantalla|sesion|laptop|compu|computadora|maquina|equipo|pc|notebook|internet|wifi|red|conexion|luz|ventana)$/;

/** El rango de "¿qué pasó …?" en palabras de que_paso. */
function rangoDe(c: string | undefined): Record<string, string> {
  if (!c) return {};
  if (c === "ayer") return { desde: "ayer" };
  if (c === "desde ayer") return { desde: "ayer", hasta: "ahora" };
  if (/ultima hora/.test(c)) return { desde: "1h" };
  const m = /(\d+) (horas?|minutos?|dias?)/.exec(c);
  if (m) return { desde: `${m[1]}${m[2][0] === "h" ? "h" : m[2][0] === "m" ? "m" : "d"}` };
  return { desde: "hoy" };
}

export function quePasoDirecto(t: string): Orden | null {
  const m = QUE_PASO.exec(t) ?? QUE_PASO_CUANDO.exec(t);
  if (m) {
    const cuando = [...m].slice(1).find((x) => x && new RegExp(`^${CUANDO}$`).test(x));
    return { tipo: "herramienta", herramienta: "que_paso", args: rangoDe(cuando), frase: "que_paso" };
  }
  if (QUE_PASO_SOLO.test(t)) return { tipo: "herramienta", herramienta: "que_paso", args: { desde: "1h" }, frase: "que_paso" };
  const p = POR_QUE.exec(t);
  if (p && !NO_ES_APP.test(p[5].trim())) return { tipo: "herramienta", herramienta: "que_paso", args: { por_que: p[5].trim() }, frase: "que_paso" };
  return null;
}

/** La respuesta a "¿qué pasó?" con lo que devolvió que_paso: lo anotado, entero (horas, señal, memoria y lo que pasó
 *  alrededor: criterios 13 y 14), con la cabecera corta para la persona ("Esto pasó en el equipo entre … y ahora:"); el
 *  detalle de las fuentes es para Nexo. La usan la orden directa (pedidos.ts) y el Local (motores/local.ts). */
export function respuestaDeQuePaso(texto: string): string {
  return texto.replace(/^(HECHO|NO SE PUDO):\s*/, (_m, x) => (x === "HECHO" ? "" : "No se pudo: "))
    .replace(/^lo que pasó en el equipo (entre .*?) \(\d+ eventos?:[^\n]*\)\.$/m, "Esto pasó en el equipo $1:");
}

/** "Escribí: …", "escribe …", "poné: …" (docs/control-de-apps-spec.md, sección 6): el texto tal cual, para la ventana
 *  que estaba activa antes de la isla, sin pasar por el modelo. Con dos puntos (o coma) después del verbo siempre es
 *  dictado; sin ellos, solo si lo que sigue no es un pedido ("escribí un correo a…", "escribí hola en el editor").
 *  "Poné" solo con dos puntos: sin ellos es música, volumen u otra orden. */
export function dictado(texto: string): string | null {
  const sinSaludo = texto.trim().replace(/^[\s¿¡]*((hola|oye|che)[\s,]+)?(nexos?\b)?[\s,:]*/i, "");
  const m = /^(escribime|escr[ií]beme|escribir|escrib[ií]|escribe|tipear|tipe[aá]|pon[eé]|pon)(?=[\s:,])\s*([:,])?\s*([\s\S]+)$/i.exec(sinSaludo);
  if (!m) return null;
  const verbo = normalizar(m[1]);
  const separador = !!m[2];
  let resto = m[3].trim();
  if (!resto) return null;
  if (/^pon/.test(verbo) && m[2] !== ":") return null;
  if (!separador) {
    const r = normalizar(resto);
    if (/^(un|una|unos|unas|el|la|los|las|mi|tu|su)\s+(correo|mail|e-?mail|mensaje|carta|documento|word|texto|resumen|informe|poema|cuento|archivo|nota|planilla|excel|lista|post|publicacion|tweet|respuesta|parrafo|codigo|programa|script|guion)\b/.test(r)) return null;
    if (/^(a|al|en|que|lo que|esto|eso|sobre|acerca|algo|como)\b/.test(r)) return null;
    if (/\s(en|al|a la)\s+(el |la )?(word|documento|archivo|correo|mail|chat|whatsapp|editor|terminal|bloc de notas|buscador|navegador)\s*\.?$/.test(r)) return null;
  }
  // El punto final que agrega la transcripción se saca si es una sola frase.
  if (/\.$/.test(resto) && !/\.\s/.test(resto.slice(0, -1)) && !/\.\.$/.test(resto)) resto = resto.slice(0, -1).trimEnd();
  return resto.length && resto.length <= 4000 ? resto : null;
}

/** Decide si el pedido es una orden directa. `apps` permite probarlo sin el inventario de la máquina. */
export function ordenDirecta(texto: string, buscar = buscarApp): Orden | null {
  // Dictado primero: el texto puede tener comas, "no" o "y" (no es un pedido compuesto).
  const d = dictado(texto);
  if (d !== null) return { tipo: "herramienta", herramienta: "teclado", args: { accion: "escribir", texto: d } };
  const t = limpiar(texto);
  if (!t || t.length > 90) return null;
  if (/(^| )(no|nunca|ni|tampoco)( |$)/.test(t)) return null; // negaciones: al motor
  // Pedidos compuestos (una coma o un "y" después del saludo): al motor.
  const sinSaludo = normalizar(texto).replace(/^[\s¿¡]*((hola|oye|che)[\s,]+)?(nexos?)?[\s,:]*/, "");
  if (/[,;]| y | despues | luego | pero /.test(` ${sinSaludo} `)) return null;
  const ahora = new Date();
  // "Qué ahora es": así lo escribió la transcripción de voz (registro del panel, spec del Local rápido, 2.5).
  if (/^((decime|dime|me decis|me dices) )?(que hora es|que horas son|que hora tenes|que hora tienes|que ahora es)$|^(decime|dime) la hora$|^(la )?hora$/.test(t)) {
    return { tipo: "respuesta", texto: `Son las ${new Intl.DateTimeFormat("es", { hour: "2-digit", minute: "2-digit", hour12: false }).format(ahora)}.` };
  }
  if (/^(que (dia|fecha) es( hoy)?|que dia estamos|decime la fecha|dime la fecha|la fecha|fecha de hoy)$/.test(t)) {
    return { tipo: "respuesta", texto: `Hoy es ${new Intl.DateTimeFormat("es", { weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(ahora)}.` };
  }
  // Volumen: subir o bajar con un número es relativo; "poné/dejá el volumen en 30" o "volumen 30" lo fija.
  let m = /^(subi|sube|subir|subime|subile|aumenta)( el| un poco el)? (volumen|sonido)( un poco)?( (\d{1,3})( ?%| por ciento)?)?$/.exec(t);
  if (m) return { tipo: "herramienta", herramienta: "volumen", args: {}, relativo: m[6] ? Number(m[6]) : 10 };
  m = /^(baja|bajar|bajame|bajale)( el| un poco el)? (volumen|sonido)( un poco)?( (\d{1,3})( ?%| por ciento)?)?$/.exec(t);
  if (m) return { tipo: "herramienta", herramienta: "volumen", args: {}, relativo: -(m[6] ? Number(m[6]) : 10) };
  if (/^(silencia|silenciar|mutea|mutear|quita el sonido|saca el sonido|silencio)$/.test(t)) return { tipo: "herramienta", herramienta: "volumen", args: { silencio: true } };
  if (/^(quita el silencio|saca el silencio|activa el sonido|desmutea)$/.test(t)) return { tipo: "herramienta", herramienta: "volumen", args: { silencio: false } };
  m = /^((pone|pon|deja|ponele) (el )?(volumen|sonido) (al|a|en)|volumen( al| a| en)?) (\d{1,3})( ?%| por ciento)?$/.exec(t);
  if (m) return { tipo: "herramienta", herramienta: "volumen", args: { nivel: Number(m[7]) } };
  // La escucha y la cámara.
  if (ESCUCHA_APAGAR.test(t)) return { tipo: "herramienta", herramienta: "escucha", args: { accion: "apagar" } };
  if (ESCUCHA_PAUSAR.test(t)) return { tipo: "herramienta", herramienta: "escucha", args: { accion: "pausar" } };
  if (ESCUCHA_PRENDER.test(t)) return { tipo: "herramienta", herramienta: "escucha", args: { accion: "prender" } };
  if (CAMARA_APAGAR.test(t)) return { tipo: "herramienta", herramienta: "gestos", args: { accion: "apagar" } };
  if (CAMARA_PAUSAR.test(t)) return { tipo: "herramienta", herramienta: "gestos", args: { accion: "pausar" } };
  if (CAMARA_PRENDER.test(t)) return { tipo: "herramienta", herramienta: "gestos", args: { accion: "prender" } };
  // Lo que suena.
  if (PAUSA.test(t)) return { tipo: "herramienta", herramienta: "medios", args: { accion: "pausar" } };
  if (SEGUIR.test(t)) return { tipo: "herramienta", herramienta: "medios", args: { accion: "reproducir" } };
  if (SIGUIENTE.test(t)) return { tipo: "herramienta", herramienta: "medios", args: { accion: "siguiente" } };
  if (ANTERIOR.test(t)) return { tipo: "herramienta", herramienta: "medios", args: { accion: "anterior" } };
  if (QUE_SUENA.test(t)) return { tipo: "herramienta", herramienta: "medios", args: { accion: "estado" } };
  m = /^(pone|pon|poneme|ponme|reproduci|reproduce|reproducime|pasa|pasame|toca|busca y (pone|reproduci))( el tema| la cancion| el video| la musica)? (.{2,70}?) (en|de) youtube$/.exec(t);
  if (m) return { tipo: "herramienta", herramienta: "medios", args: { accion: "poner", texto: textoOriginal(texto, m[4]) } };
  // Qué pasó en el equipo y por qué se cerró algo (bitácora del vigía).
  const qp = quePasoDirecto(t);
  if (qp) return qp;
  // Qué hay abierto o corriendo.
  if (QUE_HAY.test(t)) return { tipo: "herramienta", herramienta: "que_hay", args: {}, frase: "que_hay" };
  if (PESTAÑAS.test(t)) return { tipo: "herramienta", herramienta: "que_hay", args: { solo: "pestañas" }, frase: "que_hay" };
  if (FONDO.test(t)) return { tipo: "herramienta", herramienta: "que_hay", args: { solo: "segundo_plano" }, frase: "que_hay" };
  if (DISCO.test(t)) return { tipo: "herramienta", herramienta: "que_hay", args: { solo: "disco" }, frase: "que_hay" };
  if (MEMORIA.test(t)) return { tipo: "herramienta", herramienta: "que_hay", args: { solo: "memoria" }, frase: "que_hay" };
  if (BATERIA.test(t)) return { tipo: "herramienta", herramienta: "que_hay", args: { solo: "bateria" }, frase: "que_hay" };
  if (RED.test(t)) return { tipo: "herramienta", herramienta: "que_hay", args: { solo: "red" }, frase: "que_hay" };
  // Cerrar pestañas de un sitio.
  m = /^(cerra|cierra|cerrame) (las |la )?pestanas? de (.{2,40})$/.exec(t);
  if (m) return { tipo: "herramienta", herramienta: "navegador", args: { accion: "cerrar", texto: m[3] } };
  // Buscar en internet.
  m = /^(busca|buscame|googlea) (.{2,70}) en (google|internet|la web)$/.exec(t);
  if (m) return { tipo: "herramienta", herramienta: "abrir_url", args: { url: textoOriginal(texto, m[2]), busqueda: true } };
  // Abrir: un sitio o dirección, una app instalada, o "no está instalada".
  m = /^(abri|abre|abrir|abrime|abreme|entra a|entra en|anda a|ir a|ve a) (el |la |los |las |un |una )?(.{2,60}?)( en el navegador)?$/.exec(t);
  if (m) {
    const nombre = m[3].trim();
    const original = textoOriginal(texto, nombre);
    if (m[4] || resolverUrl(original)) {
      const url = resolverUrl(original);
      if (url) return { tipo: "herramienta", herramienta: "abrir_url", args: { url: original } };
      if (m[4]) return { tipo: "herramienta", herramienta: "abrir_url", args: { url: original, busqueda: true } };
    }
    const { app, candidatas } = buscar(nombre);
    if (app && fuerte(nombre, app)) return { tipo: "herramienta", herramienta: "abrir_app", args: { nombre } };
    // Una o dos palabras, sin app ni sitio que coincida: no está instalada (se ofrece buscarla).
    if (!app && !candidatas.length && nombre.split(" ").length <= 2) return { tipo: "no_instalada", nombre: original };
  }
  return null;
}

/** La coincidencia con la app es clara: el nombre pedido está en su id o en su nombre (no solo en la descripción). */
function fuerte(pedido: string, app: { id: string; nombre: string; nombre_es?: string; exec?: string }): boolean {
  const q = normalizar(pedido).replace(/^(el|la|los|las|un|una)\s+/, "");
  const campos = [app.id, app.nombre, app.nombre_es ?? "", (app.exec ?? "").split(" ")[0].split("/").pop() ?? ""].map(normalizar);
  return campos.some((c) => c && (c === q || c.includes(q) || (q.length >= 4 && q.split(" ").every((w) => c.includes(w)))));
}

/** El tramo del pedido original (con mayúsculas y tildes) que corresponde a un pedazo limpio. */
function textoOriginal(original: string, limpio: string): string {
  const o = original.replace(/[¿?¡!"«»]+/g, " ").replace(/\s+/g, " ").trim();
  const n = normalizar(o);
  const i = n.indexOf(limpio);
  return i >= 0 ? o.slice(i, i + limpio.length).replace(/^[\s,.:;]+|[\s,.:;]+$/g, "") : limpio;
}
