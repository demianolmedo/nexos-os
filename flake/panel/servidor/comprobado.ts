// La línea "Comprobado" de la isla (docs/control-total-spec.md, sección 5, capa 2): la arma el panel con los resultados
// de las herramientas, no con lo que dice el modelo. Si la última herramienta del pedido dio NO SE PUDO, la línea va
// arriba de la respuesta y en el color de error, y la voz la lee primero.

export type Comprobado = { ok: boolean; texto: string; arriba: boolean };
type PasoMinimo = { herramienta: string; entrada: string; salida: string };

// Las herramientas de NexOS que comprueban su efecto (con o sin el prefijo del MCP: mcp__nexos__medios).
const VERIFICABLES = /(^|__|\.)(abrir_app|abrir_url|medios|navegador|que_hay|volumen|ventanas|teclado|mouse|instalar_app|quitar_app|gestos|app|conector)$/;
// Un comando (de NexOS o el de cada CLI) cuenta solo si llama a un ayudante de NexOS, que escribe su propia línea
// HECHO: o NO SE PUDO: con lo comprobado (spec de control de apps, sección 7).
const COMANDOS = /(^|__|\.)(comando|Bash|command_execution|shell|local_shell|run_command)$/;
const AYUDANTES = /(^|[\s;&|("'])nexos-(documento|imagen|blender|app|conector)\b/;

function deAyudante(p: PasoMinimo): string | null {
  if (!COMANDOS.test(p.herramienta)) return null;
  let cmd = p.entrada;
  try { const e = JSON.parse(p.entrada) as Record<string, unknown>; cmd = String(e.cmd ?? e.command ?? e.CommandLine ?? p.entrada); } catch { /* entrada en texto */ }
  if (!AYUDANTES.test(cmd)) return null;
  return p.salida.split("\n").map((l) => l.trim()).find((l) => /^(HECHO|NO SE PUDO): /.test(l) && !/^HECHO: código de salida/.test(l)) ?? null;
}

/** Lecturas: cuentan solo si no hubo ninguna acción con efecto (por ejemplo, "¿qué está sonando?"). */
function esLectura(p: PasoMinimo): boolean {
  const n = p.herramienta.replace(/^.*(__|\.)/, "");
  if (n === "que_hay") return true;
  let e: Record<string, unknown> = {};
  try { e = JSON.parse(p.entrada); } catch { /* entrada no JSON */ }
  const a = String(e.accion ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  if (n === "navegador") return a === "leer" || a === "pestanas";
  if (n === "ventanas") return a === "listar" || !e.ventana;
  if (n === "medios") return a === "estado" || a === "";
  if (n === "volumen") return e.nivel === undefined && e.silencio === undefined;
  if (n === "app") return a === "leer" || a === "";
  if (n === "conector") return a === "listar" || a === "herramientas" || a === "";
  return false;
}

/** Verbos de acción al empezar el pedido: si el motor contestó sin usar ninguna herramienta, no se pudo comprobar nada. */
export function pareceAccion(pedido: string): boolean {
  const t = pedido.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/^[\s¿¡]*((hola|oye)[\s,]+)?(nexos?)?[\s,:]*/, "").replace(/^(por favor|podes|podrias|puedes|quiero que)\s+/, "");
  return /^(abr|pon|reproduc|paus|segu|cerr|instal|quit|desinstal|sub|baj|apag|prend|mov|borr|elimin|cre|escrib|entr|dale|hac[eé]|cambi|configur|activ|desactiv|mand|envi|busc|toc|pas[aá] |minimiz|maximiz|silenci|mute)/.test(t);
}

/** "Abrí", "cerré", "instalé", "ya está", "listo"…: la respuesta dice que hizo algo. */
export function afirmaAccion(respuesta: string): boolean {
  const t = respuesta.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  return /\b(abri|cerre|instale|desinstale|quite|cree|anote|envie|mande|reproduje|puse|pause|borre|movi|copie|guarde|configure|cambie|subi|baje|active|desactive|prendi|apague|ya esta|listo|hecho)\b/.test(t);
}

function primeraLinea(t: string): string {
  const l = t.split("\n")[0].trim();
  return l.length > 160 ? l.slice(0, 159) + "…" : l;
}

const mayuscula = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const conPunto = (t: string) => (/[.!?…»)]$/.test(t) ? t : t + ".");

export function comprobacion(pasos: PasoMinimo[], pedido: string, respuesta?: string): Comprobado | undefined {
  const hechos: Array<{ ok: boolean; texto: string; lectura: boolean }> = [];
  for (const s of pasos) {
    const ayudante = deAyudante(s);
    if (!ayudante && !VERIFICABLES.test(s.herramienta)) continue;
    const m = /^(HECHO|NO SE PUDO):\s*([\s\S]*)$/.exec((ayudante ?? s.salida).trim());
    if (!m) continue;
    hechos.push({ ok: m[1] === "HECHO", texto: primeraLinea(m[2]), lectura: esLectura(s) });
  }
  if (!hechos.length) {
    if (!pasos.length && respuesta && pareceAccion(pedido)) return { ok: false, arriba: true, texto: "Sin comprobar: no se usó ninguna herramienta para hacerlo." };
    // La respuesta afirma una acción en primera persona y no corrió ninguna herramienta (spec del Local rápido, 3.2). Con
    // pasos de otras herramientas (la terminal de Claude, por ejemplo) sí pudo haberla hecho: no se marca.
    if (!pasos.length && respuesta && afirmaAccion(respuesta)) return { ok: false, arriba: true, texto: "No hice ninguna acción en este pedido." };
    return undefined;
  }
  const ultimo = hechos[hechos.length - 1];
  if (!ultimo.ok) return { ok: false, arriba: true, texto: `No se pudo: ${conPunto(ultimo.texto)}` };
  const efectos = hechos.filter((h) => h.ok && !h.lectura);
  const elegidos = (efectos.length ? efectos : hechos.filter((h) => h.ok)).slice(-2);
  const textos = [...new Set(elegidos.map((h) => conPunto(mayuscula(h.texto))))];
  return { ok: true, arriba: false, texto: `Comprobado: ${textos.join(" ")}` };
}

/** Lo que se dice en voz alta: si hubo un fallo, la línea va primero. */
export function textoHablado(respuesta: string, c?: Comprobado): string {
  if (c && !c.ok) return `${c.texto} ${respuesta}`.trim();
  return respuesta;
}

/** La respuesta con la línea de hechos del panel si algo no se pudo: lo que se guarda en la memoria común o se le
 *  devuelve a otro agente no lleva una afirmación falsa sola (spec del Local rápido, 3.3). */
export function conHechos(respuesta: string, c?: { ok: boolean; texto: string }): string {
  return c && !c.ok ? `${respuesta}\n[${c.texto}]` : respuesta;
}

/** Por qué no se instaló, dicho para la persona (el texto de instalar_app trae además indicaciones para el modelo). */
function motivoDeInstalar(salida: string): string {
  const l = salida.split("\n")[0];
  if (/llegó otro pedido/.test(l)) return "llegó otro pedido antes de que contestaras y la pregunta se cerró sin instalar";
  if (/nadie contestó/.test(l)) return "nadie contestó la pregunta a tiempo";
  if (/ahora no/.test(l)) return "dijiste que ahora no";
  const noHay = /no hay ningún paquete «([^»]+)»/.exec(l);
  if (noHay) return `no hay ningún programa «${noHay[1]}» en NixOS`;
  return l.replace(/^NO SE PUDO:\s*/, "").split(/\. /)[0].replace(/\.$/, "");
}

/** La respuesta del motor no puede contradecir a los pasos (regla de oro: no inventar datos; system-62: con un abrir que
 *  falló y GIMP recién instalado, el final dijo "El sistema ya tenía GIMP instalado… Lo abrí directamente"). Si afirma
 *  que abrió algo y abrir falló (sin ningún abrir que anduviera), o que ya estaba instalado y en el pedido se instaló,
 *  devuelve el final con lo que pasó; si no hay contradicción, null y queda la del motor. Vale para todos los motores. */
export function corregirFinal(respuesta: string, pasos: PasoMinimo[], nombreDe: (paquete: string) => string = (n) => n): string | null {
  const t = ` ${respuesta.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ")} `;
  const nombre = (s: PasoMinimo) => { try { return String((JSON.parse(s.entrada) as Record<string, unknown>).nombre ?? ""); } catch { return ""; } };
  const de = (n: string) => pasos.filter((s) => new RegExp(`(^|__|\\.)${n}$`).test(s.herramienta));
  const ok = (s: PasoMinimo) => /^HECHO/.test(s.salida.trim());
  const instalados = de("instalar_app").filter((s) => ok(s) && !/ya (estaba|esta) instalad/i.test(s.salida.normalize("NFD").replace(/[̀-ͯ]/g, "")));
  const abrir = de("abrir_app");
  const abrioAlgo = abrir.some(ok);
  const fallos = abrir.filter((s) => !ok(s));
  // Afirmaciones (sin un "no" justo antes): "lo abrí", "abrí GIMP", "quedó abierto", "ya estaba instalado".
  const afirma = (re: RegExp) => { for (const m of t.matchAll(re)) if (!/ (no|nunca) (lo |la )?$/.test(t.slice(Math.max(0, m.index! - 9), m.index! + 1))) return true; return false; };
  const dijoAbrio = afirma(/ (lo |la )?(abri|se abrio|quedo abiert[oa]|esta abiert[oa]|lo deje abierto)\b/g);
  // Después del abrir que falló, el agente pudo resolverlo por otra vía: cualquier paso con HECHO (abrir_url, ventanas
  // enfocar...) o un comando (la terminal de Claude). Ahí no se corrige (revisión de Fable a 0a64abe: "abrí Photoshop"
  // con abrir_url que anduvo perdía "Abrí la web de Photoshop").
  const ultimoFallo = fallos.length ? pasos.lastIndexOf(fallos[fallos.length - 1]) : -1;
  const resueltoDespues = ultimoFallo >= 0 && pasos.slice(ultimoFallo + 1).some((s) => COMANDOS.test(s.herramienta) || ok(s));
  const mintioAbrir = dijoAbrio && !abrioAlgo && fallos.length > 0 && !resueltoDespues;
  // "Ya estaba instalado" es falso si lo dice de algo que se instaló en este pedido: la frase lo nombra, o no nombra nada
  // y ningún paso dijo que algo ya estaba (en "instalá GIMP e Inkscape", "Inkscape ya estaba" puede ser verdad).
  const recien = instalados.flatMap((s) => [nombre(s), nombreDe(nombre(s))]).filter(Boolean).map((n) => n.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase());
  const algoYaEstaba = de("instalar_app").some((s) => ok(s) && !instalados.includes(s));
  const yaRe = / (ya (estaba|esta|tenia|tenias|tiene) (\S+ )?(instalad|en el sistema)|el sistema ya tenia|ya lo tenias)/;
  // Por cláusula: en "Inkscape ya estaba instalado, e instalé GIMP" cada parte se mira sola (las dos son verdad).
  const mintioYa = instalados.length > 0 && t.split(/[.!?;,]| y | e | pero /).some((f) => yaRe.test(` ${f} `) && !/ (no|nunca) ya /.test(` ${f} `)
    && (recien.some((n) => f.includes(n)) || (!algoYaEstaba && !/[a-z]{3,}\s+ya (estaba|esta)/.test(f.replace(/(el sistema|el programa|la app|todo)\s+ya/, "ya")) )));
  // "Lo instalé" falso: ningún instalar_app instaló en el pedido y alguno dio NO SE PUDO (revisión de Fable, punto 4).
  const fallosInstalar = de("instalar_app").filter((s) => !ok(s));
  const dijoInstalo = afirma(/ (lo |la |ya (lo |la )?)?(instale|quedo instalad[oa]|ya esta instalad[oa] (ahora|y listo))\b/g);
  const mintioInstalar = dijoInstalo && !instalados.length && !algoYaEstaba && fallosInstalar.length > 0;
  if (!mintioAbrir && !mintioYa && !mintioInstalar) return null;
  const partes: string[] = [];
  const quienes = [...new Set(instalados.map((s) => nombreDe(nombre(s)) || "el programa"))];
  if (quienes.length) partes.push(`Instalé ${quienes.join(" y ")}.`);
  if (mintioInstalar) {
    const f = fallosInstalar[fallosInstalar.length - 1];
    partes.push(`No instalé ${nombreDe(nombre(f)) || "el programa"}: ${motivoDeInstalar(f.salida)}.`);
  }
  if (abrioAlgo) partes.push(...abrir.filter(ok).map((s) => conPunto(mayuscula(primeraLinea(s.salida.replace(/^HECHO:\s*/, ""))))));
  else if (fallos.length) {
    const motivo = primeraLinea(fallos[fallos.length - 1].salida.replace(/^NO SE PUDO:\s*/, "")).split(/\. /)[0].replace(/\.$/, "");
    partes.push(`No lo pude abrir: ${motivo}.`);
  }
  return partes.join(" ");
}
