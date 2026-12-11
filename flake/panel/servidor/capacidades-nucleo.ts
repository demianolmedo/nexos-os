// Las capacidades de la isla, para el núcleo (docs/ecosistema-isla-agentes-spec.md, sección 4c, fase C1; formato v1:
// <raíz del núcleo>/panel/capacidades.json). El panel lo escribe con su inventario (capacidades-inventario.ts: el catálogo
// con sus niveles, los conectores, las skills y lo configurado por fuera) y el núcleo solo lo lee: la sección
// Capacidades de la app Agentes lo muestra junto a las herramientas de fábrica. Nunca van direcciones, rutas,
// comandos, variables, claves ni tokens.
import { readFileSync } from "node:fs";
import { PROHIBIDO, textoSeguro, escribirEnPanel, mantenerArchivoDelPanel } from "./conexiones-nucleo.ts";
import type { ResultadoEscritura } from "./conexiones-nucleo.ts";
import type { Item } from "./capacidades-inventario.ts";

export type Capacidad = {
  id: string; tipo: "skill" | "conector" | "app" | "motor"; nombre: string;
  /** Solo en los motores a pedido (motores-a-pedido.ts): qué motor es. */
  motor?: "claude" | "codex";
  /** "sistema": viene instalada en el sistema (Firefox, el editor de texto); "nexos" queda para lo que hace NexOS. */
  nivel: "nexos" | "fabricante" | "revisado" | "sin_revisar" | "persona" | "otro_programa" | "sistema";
  de?: string; puede: string[]; estado: "disponible" | "prendida" | "apagada" | "con_problemas";
  version?: string; version_nueva?: string; peso_mb?: number; fija: boolean; para: "todos"; ultimo_uso?: string;
  /** De qué programa es: la skill, el conector y la app de Blender llevan "blender" (la app Agentes los agrupa). */
  programa?: string;
  /** Solo en las apps: si el control de apps (accesibilidad) la manejó de verdad ("comprobado"). Sin prueba: "sin_probar"
   *  (se puede abrir y manejar por la pantalla). "no_anda" lo prevé el formato; el panel todavía no lo afirma. */
  control_pantalla?: "comprobado" | "sin_probar" | "no_anda";
  /** "control_apps": la capacidad que abre y maneja las apps por la pantalla (una sola: el conector de la PC). */
  rol?: "control_apps";
  /** I1: quién la instaló. "nexos": el panel, con la tarjeta (con aprobo y desde); "sistema": viene con NexOS o con el
   *  sistema; "por_fuera": la puso la persona por fuera (una skill en ~/.agents/skills, lo de un motor). */
  instalada_por?: "nexos" | "por_fuera" | "sistema"; aprobo?: string; desde?: string;
  /** I1: en las skills, sha256 de la carpeta completa (rutas relativas ordenadas y su contenido). */
  huella?: string;
  /** C3: lo que baja y lo que ocupa en disco, medido (el catálogo, o el dry-run de un paquete sin revisar). La tarjeta
   *  muestra el peso solo si todas las partes lo traen. */
  descarga_mb?: number; disco_mb?: number;
  /** C3: se puede quitar desde NexOS: lo instaló NexOS (también un paquete de skills del catálogo) o es una skill propia
   *  de la persona. Va solo cuando es true. Las carpetas de un paquete de skills nunca: se van con su paquete. */
  se_quita?: true;
  /** Las herramientas de un conector instalado con su permiso: "importante" (de fábrica: pregunta solo las marcadas
   *  importantes), "siempre" o "apagada" (no se ofrece a ningún motor). Lo cambia una orden "permiso". */
  herramientas?: Array<{ nombre: string; que: string; importante: boolean; nivel: "importante" | "siempre" | "apagada" }>;
};
export type ArchivoCapacidades = { version: 1; catalogo_fecha?: string; capacidades: Capacidad[]; esperando_ok: string[] };

export const MAX_CAPACIDADES = 500;
export const MAX_BYTES_CAPACIDADES = 512 * 1024;
const ID = /^[a-z0-9][a-z0-9._-]{0,60}$/;

const ESTADOS: Record<Item["estado"], Capacidad["estado"]> = {
  prendido: "prendida", apagado: "apagada", con_problemas: "con_problemas", disponible: "disponible",
  // Una app instalada, los dos conectores de NexOS y lo configurado en el programa de un motor: están en uso.
  instalada: "prendida", sistema: "prendida", solo_ver: "prendida",
};

/** Un texto para el núcleo. Lo que va entre paréntesis y trae una dirección o una ruta se saca ("Blender Lab, el
 *  proyecto de Blender (projects.blender.org/…)" queda "Blender Lab, el proyecto de Blender"); si igual queda algo
 *  prohibido, el texto no va. */
export function textoLimpio(t: unknown, max: number): string | undefined {
  let sin = String(t ?? "").replace(/\s*\([^()]*\)/g, (m) => (PROHIBIDO.test(m) ? "" : m)).replace(/\s+/g, " ").trim().replace(/[;,:]+$/, "");
  // Largo: primero en la última coma (queda una frase entera, sin "…"; la app le suma el punto); si no hay, en un
  // espacio con "…" al final. Nunca en medio de una palabra.
  const coma = sin.length > max ? sin.slice(0, max).lastIndexOf(", ") : -1;
  if (coma > max / 2) sin = sin.slice(0, coma);
  else if (sin.length > max) {
    const corte = sin.slice(0, max - 1);
    // Si lo que sigue al corte es un espacio o un signo, el corte ya cae entre palabras.
    const espacio = /[\s.,;:]/.test(sin.charAt(max - 1)) ? corte.length : corte.lastIndexOf(" ");
    sin = (espacio > max / 2 ? corte.slice(0, espacio) : corte).replace(/[\s.,;:]+$/, "") + "…";
  }
  return textoSeguro(sin, max);
}

/** El id de la entrada: el del catálogo o el nombre de la carpeta de la skill, con la forma que acepta el núcleo. */
function idDe(it: Item): string | null {
  return idSeguro(it.id.startsWith("afuera:") ? it.id.slice("afuera:".length).replace(":", "-") : it.id.replace(/^(skill|conector|app|disponible|sistema):/, ""));
}

/** Un id con la forma que acepta el núcleo ("org.gnome.Calculator" queda "org.gnome.calculator"), o null. */
function idSeguro(crudo: string): string | null {
  if (ID.test(crudo)) return crudo;
  const limpio = crudo.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 61);
  return ID.test(limpio) ? limpio : null;
}

const mayuscula = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** El archivo con el inventario de capacidades: una entrada por id (lo instalado gana sobre "disponible"), "para"
 *  siempre "todos" en la v1, y las que tienen una tarjeta de instalar abierta. */
/** Lo que hace falta además del inventario: las apps instaladas del sistema (el inventario de .desktop) y del
 *  catálogo de qué programa es cada conector y qué programa abre cada app. */
export type Fuentes = {
  apps?: AppSistema[]; catalogo?: Array<{ id: string; tipo: string; binario?: string; requiere?: string; programa?: string; carpetas?: string[]; skills_nexos?: string[]; paquete?: string; descarga_mb?: number; disco_mb?: number; herramientas?: Array<{ nombre: string; que: string; importante?: boolean }> }>;
  /** El permiso por herramienta de cada conector (estado de capacidades.ts; sin valor, "importante"). */
  permisos?: Record<string, Record<string, string>>;
  /** C3, d): paquetes de NixOS fuera del catálogo que pidió instalar un agente o la persona (instalar_app), medidos con un
   *  dry-run. Van como "disponible", nivel "sin_revisar", ANTES de pedir la solicitud: el núcleo solo acepta lo que ve. */
  sinRevisar?: PaqueteSinRevisar[];
  /** C3: los paquetes que instaló NexOS fuera del catálogo (apps.json): van como "paquete-…", instalada_por "nexos",
   *  para poder quitarlos por el núcleo. */
  paquetesNexos?: string[];
  /** Las apps que el control de apps manejó de verdad, por id del inventario (control-verificado.ts). */
  verificadas?: Record<string, { fecha: string }>;
  /** I1: lo que instaló el panel con la tarjeta (los conectores de su estado; las apps de apps.json), con quién y cuándo. */
  instaladas?: { conectores: Record<string, { aprobo?: string; desde?: string }>; apps: Record<string, { aprobo?: string; desde?: string }>; skills?: Record<string, { aprobo?: string; desde?: string }> };
  /** I1: la huella de la carpeta de una skill (por su nombre de carpeta). */
  huellaSkill?: (carpeta: string) => string | undefined;
  /** Los motores a pedido (motores-a-pedido.ts): Claude Code y Codex, tipo "motor". */
  motores?: Capacidad[];
};

/** C3, d): un paquete de NixOS fuera del catálogo, con su id del archivo ("paquete-" + el nombre). */
export type PaqueteSinRevisar = { id: string; paquete: string; nombre: string; version: string; descarga_mb: number; disco_mb: number };

/** El id de un paquete sin revisar (formato de 51): "paquete-" + el nombre en minúsculas, lo que no sea a-z, 0-9, punto,
 *  guion o guion bajo cambiado por "-"; null si no cumple ^[a-z0-9][a-z0-9._-]{0,60}$ (no se ofrece). */
export function idDePaquete(nombre: string): string | null {
  const id = `paquete-${String(nombre).toLowerCase().replace(/[^a-z0-9._-]/g, "-")}`;
  return /^[a-z0-9][a-z0-9._-]{0,60}$/.test(id) ? id : null;
}

/** I1: quién la instaló. */
export function instaladaPor(it: Item, f: Fuentes = {}): Capacidad["instalada_por"] | undefined {
  // Un paquete de skills del catálogo ya instalado (las Skills de Firefox): lo instaló NexOS si está en su registro.
  if (it.id.startsWith("disponible:") && it.tipo === "skill" && it.estado === "instalada") {
    if (!f.instaladas) return undefined;
    return it.id.slice("disponible:".length) in (f.instaladas.skills ?? {}) ? "nexos" : "sistema";
  }
  if (it.id.startsWith("disponible:") || (ESTADOS[it.estado] ?? "disponible") === "disponible") return undefined;
  if (it.id.startsWith("sistema:") || it.estado === "sistema") return "sistema";
  if (it.id.startsWith("afuera:")) return "por_fuera";
  // Las skills enlazadas desde el sistema: las de NexOS vienen con él; las de un paquete del catálogo (las de Firefox, las
  // de Obsidian) las instaló NexOS con su tarjeta. Las demás las dejó la persona por fuera.
  if (it.tipo === "skill") return it.sistema ? (it.nivel === "nexos" ? "sistema" : "nexos") : it.nivel === "nexos" ? "sistema" : "por_fuera";
  const id = it.id.replace(/^(app|conector):/, "");
  const reg = it.tipo === "conector" ? f.instaladas?.conectores : f.instaladas?.apps;
  if (!f.instaladas) return undefined;   // sin el registro no se afirma nada
  return reg && id in reg ? "nexos" : "por_fuera";
}
export type AppSistema = { id: string; nombre: string; nombre_es?: string; generico?: string; comentario?: string; exec: string; categorias?: string };

/** Categorías de una app que usa una persona (freedesktop): con una de estas, una entrada de "Settings" igual entra (el
 *  control de volumen es AudioVideo y Settings). */
const PRINCIPALES = new Set(["AudioVideo", "Audio", "Video", "Development", "Education", "Game", "Graphics", "Network", "Office", "Science", "Utility"]);
/** Utilidades de la sesión del escritorio, que no son apps de la persona: cerrar sesión, el compositor, el lanzador de
 *  programas y "Acerca de". */
const DE_LA_SESION = new Set(["xfce4-session-logout", "picom", "xfce4-appfinder", "xfce4-about"]);

/** ¿Es una app que usa una persona? Las que se ven en el menú de aplicaciones (el inventario ya deja afuera NoDisplay y
 *  Hidden), menos los paneles de ajustes (categoría Settings sin otra principal), las utilidades de la sesión y los
 *  accesos de Xfce a "la app preferida" (exo-open: el navegador, los archivos y la terminal ya están con su app). Ante
 *  la duda, entra (decisión del 10-dic: mejor que falte una utilidad que una app). */
export function esAppDePersona(a: AppSistema): boolean {
  const cats = String(a.categorias ?? "").split(";").map((c) => c.trim()).filter(Boolean);
  if ((cats.includes("Settings") || cats.includes("DesktopSettings")) && !cats.some((c) => PRINCIPALES.has(c))) return false;
  const bin = binarioDe(a.exec ?? "");
  if (DE_LA_SESION.has(a.id) || DE_LA_SESION.has(bin)) return false;
  if (bin === "exo-open") return false;
  return true;
}

/** Las apps del sistema, el nivel "sistema", "programa", control_pantalla y rol van al archivo cuando el núcleo los acepta
 *  (núcleo 952eaa1, nucleo-capacidades-programas; el 42fbe4f descartaba toda entrada con un campo que no conocía). */
export const PROGRAMAS_EN_EL_NUCLEO = true;
/** El id del conector que maneja las apps por la pantalla (abrir_app y la herramienta app viven en el MCP de NexOS). */
const CONTROL_APPS = "nexos";

export function armarCapacidades(items: Item[], o: { catalogoFecha?: string; esperandoInstalar: string[]; porPrograma?: boolean } & Fuentes): ArchivoCapacidades {
  const porPrograma = o.porPrograma ?? PROGRAMAS_EN_EL_NUCLEO;
  const f: Fuentes = porPrograma ? o : { catalogo: o.catalogo };
  const { lista, delCatalogo, vistos } = conIds(items, f);
  const pesos = new Map((o.catalogo ?? []).map((e) => [e.id, e]));
  const capacidades = lista.map(({ id, it, programa }) => {
    const c = capacidadDe(id, it, porPrograma ? programa : undefined, porPrograma && it.tipo === "app" ? verificadaDe(it, o) : undefined);
    if (!porPrograma) return c;
    const por = instaladaPor(it, o);
    if (por) c.instalada_por = por;
    if (por === "nexos") {
      const reg = (it.tipo === "conector" ? o.instaladas?.conectores : it.tipo === "skill" ? o.instaladas?.skills : o.instaladas?.apps)?.[it.id.replace(/^(app|conector|disponible):/, "")];
      const aprobo = textoLimpio(reg?.aprobo, 60);
      if (aprobo) c.aprobo = aprobo;
      const desde = reg?.desde && !Number.isNaN(Date.parse(reg.desde)) ? new Date(reg.desde).toISOString() : undefined;
      if (desde) c.desde = desde;
    }
    if (it.tipo === "skill" && o.huellaSkill) { const h = o.huellaSkill(it.id.replace(/^skill:/, "")); if (h && /^[0-9a-f]{64}$/.test(h)) c.huella = h; }
    // C3: el peso medido del catálogo y si se puede quitar desde NexOS.
    const e = /^(app|conector|disponible):/.test(it.id) ? pesos.get(it.id.replace(/^(app|conector|disponible):/, "")) : undefined;
    if (e && mbValido(e.descarga_mb) && mbValido(e.disco_mb)) { c.descarga_mb = e.descarga_mb!; c.disco_mb = e.disco_mb!; }
    // Solo cuando se puede (sin el campo, no se quita desde NexOS): lo instaló NexOS y no es fija, o es una skill propia
    // de la persona (se guarda en skills-quitadas). Las carpetas de un paquete de skills, no: se van con su paquete.
    const carpetaDePaquete = it.tipo === "skill" && it.id.startsWith("skill:") && !!it.sistema;
    if (!c.fija && ((por === "nexos" && !carpetaDePaquete) || (por === "por_fuera" && it.tipo === "skill" && it.id.startsWith("skill:")))) c.se_quita = true;
    // El permiso por herramienta de un conector instalado (del catálogo y de su estado).
    if (it.tipo === "conector" && it.id.startsWith("conector:") && e?.herramientas?.length) {
      const suyos = o.permisos?.[it.id.slice("conector:".length)] ?? {};
      const herr = e.herramientas.slice(0, 30).flatMap((h) => {
        const nombre = textoLimpio(h.nombre, 60);
        if (!nombre) return [];
        const nivel = suyos[h.nombre] === "siempre" || suyos[h.nombre] === "apagada" ? suyos[h.nombre] as "siempre" | "apagada" : "importante" as const;
        return [{ nombre, que: textoLimpio(h.que, 160) ?? "", importante: h.importante === true, nivel }];
      });
      if (herr.length) c.herramientas = herr;
    }
    return c;
  });
  // C3: lo instalado por NexOS fuera del catálogo, para poder quitarlo.
  if (porPrograma) for (const paquete of o.paquetesNexos ?? []) {
    const id = idDePaquete(paquete);
    if (!id || vistos.has(id) || capacidades.some((c) => c.id === id)) continue;
    capacidades.push({ id, tipo: "app", nombre: textoLimpio(paquete, 60) ?? id, nivel: "sin_revisar", de: "NixOS", puede: ["Programa de NixOS que NexOS no revisó"], estado: "prendida", fija: false, para: "todos", instalada_por: "nexos", se_quita: true });
  }
  // C3, d): los paquetes sin revisar que se van a pedir (después de lo demás; un id repetido no entra).
  if (porPrograma) for (const p of o.sinRevisar ?? []) {
    if (!idDePaquete(p.paquete) || p.id !== idDePaquete(p.paquete) || vistos.has(p.id) || capacidades.some((c) => c.id === p.id)) continue;
    const c: Capacidad = { id: p.id, tipo: "app", nombre: textoLimpio(p.nombre, 60) ?? p.id, nivel: "sin_revisar", de: "NixOS", puede: ["Programa de NixOS que NexOS no revisó"], estado: "disponible", fija: false, para: "todos" };
    const v = textoLimpio(p.version, 30);
    if (v) c.version = v;
    if (mbValido(p.descarga_mb) && mbValido(p.disco_mb)) { c.descarga_mb = p.descarga_mb; c.disco_mb = p.disco_mb; }
    capacidades.push(c);
  }
  if (porPrograma) { const c = capacidades.find((x) => x.id === CONTROL_APPS && x.tipo === "conector"); if (c) c.rol = "control_apps"; }
  // Los motores a pedido van primero: con los topes, lo que se deja afuera son las apps del sistema del final.
  if (porPrograma && o.motores?.length) capacidades.unshift(...o.motores.filter((m) => m.tipo === "motor" && !capacidades.some((c) => c.id === m.id)));
  const esperando = o.esperandoInstalar.map((x) => x.toLowerCase()).map((x) => delCatalogo.get(x) ?? (vistos.has(x) ? x : "")).filter(Boolean);
  const a: ArchivoCapacidades = { version: 1, capacidades, esperando_ok: [...new Set(esperando)] };
  if (o.catalogoFecha && /^\d{4}-\d{2}-\d{2}$/.test(o.catalogoFecha)) a.catalogo_fecha = o.catalogoFecha;
  // Los topes: si no entra todo, lo primero que se deja afuera son las apps del sistema (las últimas), nunca lo del
  // inventario.
  const bytes = () => Buffer.byteLength(JSON.stringify(a, null, 1) + "\n");
  while ((a.capacidades.length > MAX_CAPACIDADES || bytes() > MAX_BYTES_CAPACIDADES) && sistemaAl(a, lista)) a.capacidades.pop();
  return a;
}

/** Si el control de apps manejó esta app, la fecha. Una del sistema, por su id del inventario; una del catálogo, por
 *  cualquiera de sus .desktop (el de su ejecutable: LibreOffice tiene varios). Con las fuentes sin datos: null (no se dice
 *  nada); sin prueba: "" (sin probar). */
function verificadaDe(it: Item, f: Fuentes): string | null {
  if (!f.verificadas || !it.instalado) return null;
  const v = f.verificadas;
  if (it.id.startsWith("sistema:")) return v[it.id.slice("sistema:".length)]?.fecha ?? "";
  const e = (f.catalogo ?? []).find((x) => x.tipo === "app" && x.id === it.id.replace(/^(app|disponible):/, ""));
  const bin = e?.binario?.toLowerCase();
  const fechas = (f.apps ?? []).filter((a) => bin && binarioDe(a.exec ?? "") === bin).map((a) => v[a.id]?.fecha).filter((x): x is string => !!x).sort();
  return fechas.pop() ?? "";
}

/** ¿La última entrada es una app del sistema? (las apps del sistema van al final). */
function sistemaAl(a: ArchivoCapacidades, lista: Array<{ id: string; it: Item }>): boolean {
  const ultima = a.capacidades[a.capacidades.length - 1];
  return !!ultima && lista.some((x) => x.id === ultima.id && x.it.id.startsWith("sistema:"));
}

/** Lanzadores genéricos: el programa no es el que abren (exo-open abre el navegador, el correo o la terminal). */
const LANZADORES = new Set(["exo-open", "xdg-open", "gtk-launch", "gio", "env", "sh", "bash", "flatpak", "nix", "steam-run"]);

/** El programa que abre una línea Exec de .desktop: el nombre del ejecutable, sin ruta ni variables de entorno. */
export function binarioDe(exec: string): string {
  const partes = exec.trim().split(/\s+/).filter((p) => !/^[A-Z_][A-Z0-9_]*=/.test(p));
  return (partes[0] ?? "").split("/").pop()!.toLowerCase();
}

/** Las apps del sistema como entradas de la ventana (prefijo "sistema:"), menos las que ya vienen del catálogo instaladas.
 *  Una app del catálogo que la ventana da por no instalada pero el sistema tiene (agregada por fuera, por ejemplo Firefox)
 *  va como app del sistema, y su renglón "disponible" se deja afuera (porFuera): sus partes quedan en "Puede tener". */
function itemsDelSistema(apps: AppSistema[], catalogo: NonNullable<Fuentes["catalogo"]>, items: Item[]): { items: Item[]; porFuera: Set<string> } {
  const instaladasVentana = new Set(items.filter((i) => i.tipo === "app" && i.instalado).map((i) => i.id.replace(/^(app|disponible):/, "").toLowerCase()));
  const catApp = new Map<string, string>();
  for (const e of catalogo.filter((x) => x.tipo === "app")) for (const k of [e.id, e.binario ?? ""].filter(Boolean)) catApp.set(k.toLowerCase(), e.id.toLowerCase());
  const yaEstan = new Set(items.filter((i) => i.tipo === "app" && !i.id.startsWith("disponible:")).map((i) => i.id.replace(/^app:/, "").toLowerCase()));
  const porFuera = new Set<string>();
  const res: Item[] = [];
  for (const a of apps) {
    if (!a?.id || !a.exec || !esAppDePersona(a)) continue;
    const bin = binarioDe(a.exec);
    const delCat = catApp.get(a.id.toLowerCase()) ?? catApp.get(bin);
    if (delCat && instaladasVentana.has(delCat)) continue;
    if (yaEstan.has(a.id.toLowerCase())) continue;
    if (delCat) porFuera.add(delCat);
    res.push({
      // Las de NexOS (la isla, Agentes, el navegador de NexOS) son de NexOS; las demás vienen instaladas en el sistema.
      id: `sistema:${a.id}`, nombre: a.nombre_es || a.nombre, tipo: "app", que: a.generico || a.comentario || "", nivel: "nexos",
      origen: "del sistema", fuente: a.id.startsWith("nexos-") ? "NexOS" : "Sistema", permisos: [], version: "", estado: "instalada", instalado: true,
    });
  }
  return { items: res, porFuera };
}

/** Cada entrada del inventario con el id que lleva en el archivo para el núcleo (el mismo cálculo para
 *  escribirlo y para leer después lo que el núcleo asignó con esos ids). */
function conIds(itemsVentana: Item[], f: Fuentes = {}): { lista: Array<{ id: string; it: Item; programa?: string }>; delCatalogo: Map<string, string>; vistos: Map<string, Item["tipo"]> } {
  const catalogo = f.catalogo ?? [];
  // Las apps del sistema van después de lo de la ventana (en un choque de id gana lo de la ventana, y con los topes se
  // dejan afuera primero).
  const sis = itemsDelSistema(f.apps ?? [], catalogo, itemsVentana);
  const items = [...itemsVentana.filter((it) => !(it.id.startsWith("disponible:") && sis.porFuera.has(it.id.slice("disponible:".length).toLowerCase()))), ...sis.items];
  // El programa: el de la app (su id del catálogo o su ejecutable), el que pide el conector (requiere) y, para una
  // skill, el programa con su mismo nombre.
  const programaDeApp = new Map<string, string>();
  for (const e of catalogo) if (e.tipo === "app") programaDeApp.set(e.id, e.id);
  for (const a of f.apps ?? []) {
    const bin = binarioDe(a.exec ?? "");
    // Una variante del mismo programa con opciones ("thunar --bulk-rename") es su propio renglón: si no, el renglón de
    // Thunar tomaba el nombre de "Cambio de nombre en masa" (visto en el equipo de prueba el 10-dic).
    const variante = /\s-{1,2}[a-z]/i.test(String(a?.exec ?? "").replace(/%\w/g, "")) && bin !== a?.id?.toLowerCase()?.split(".").pop();
    if (a?.id) programaDeApp.set(`sistema:${a.id}`, LANZADORES.has(bin) || !bin || variante ? a.id.toLowerCase() : bin);
  }
  const programas = new Set([...programaDeApp.values()]);
  const requiere = new Map(catalogo.filter((e) => e.tipo === "conector" && e.requiere).map((e) => [e.id, e.requiere!]));
  // El programa que dice el catálogo (campo programa, catálogo del 10-dic) manda; para las carpetas de una skill del
  // catálogo (firefox-browser-automation), el de su paquete.
  const explicito = new Map<string, string>();
  for (const e of catalogo) {
    if (e.tipo === "app") for (const n of e.skills_nexos ?? []) explicito.set(n, e.id);
    if (!e.programa) continue;
    explicito.set(e.id, e.programa);
    if (e.tipo === "skill") for (const c of e.carpetas ?? []) explicito.set(c, e.programa);
  }
  const programaDe = (it: Item): string | undefined => {
    const id = it.id.replace(/^(skill|conector|app|disponible):/, "");
    if (!it.id.startsWith("sistema:") && explicito.has(id)) return idSeguro(explicito.get(id)!) ?? undefined;
    const p = it.tipo === "app" ? programaDeApp.get(it.id.startsWith("sistema:") ? it.id : id)
      : it.tipo === "conector" ? requiere.get(id)
        : programas.has(id.toLowerCase()) ? id.toLowerCase() : undefined;
    return p ? idSeguro(p) ?? undefined : undefined;
  };
  const vistos = new Map<string, Item["tipo"]>();
  // El id del catálogo de cada entrada, para "esperando_ok" (las tarjetas de instalar nombran el id del catálogo).
  const delCatalogo = new Map<string, string>();
  const lista: Array<{ id: string; it: Item; programa?: string }> = [];
  for (const it of items) {
    if (it.id.startsWith("prueba:")) continue;
    // El "disponible" de algo ya instalado repite la entrada instalada. Una skill del catálogo no tiene otro renglón (sus
    // carpetas van como skills): su paquete queda, para poder quitarlo.
    if (it.id.startsWith("disponible:") && it.estado === "instalada" && it.tipo !== "skill") continue;
    let id = idDe(it);
    if (!id) continue;
    // Una skill y una app con el mismo nombre (la skill "blender" enseña a usar la app Blender) van las dos: la segunda
    // lleva su tipo al final. Dos de un mismo tipo con el mismo id, una sola.
    if (vistos.has(id)) {
      if (vistos.get(id) === it.tipo) continue;
      id = `${id.slice(0, 60 - it.tipo.length)}-${it.tipo}`;
      if (vistos.has(id)) continue;
    }
    vistos.set(id, it.tipo);
    if (/^(conector|app|disponible):/.test(it.id)) delCatalogo.set(it.id.replace(/^(conector|app|disponible):/, ""), id);
    const programa = programaDe(it);
    lista.push({ id, it, ...(programa ? { programa } : {}) });
  }
  return { lista, delCatalogo, vistos };
}

function capacidadDe(id: string, it: Item, programa?: string, verificada?: string | null): Capacidad {
  const delSistema = it.id.startsWith("sistema:");
  const nivel: Capacidad["nivel"] = delSistema ? (it.fuente === "NexOS" ? "nexos" : "sistema") : it.nivel === "afuera" ? "otro_programa" : it.nivel;
  const de = nivel === "sistema" ? "Sistema" : nivel === "nexos" ? "NexOS" : nivel === "persona" ? "Tuya" : textoLimpio(it.fuente ?? mayuscula(it.origen), 80);
  // Lo que puede hacer: de una skill, su descripción y lo que trae su texto; de lo demás, lo que dice el catálogo.
  const frases = it.tipo === "skill" ? [it.que, ...it.permisos.slice(1)] : it.permisos.length ? it.permisos : [it.que];
  const puede = [...new Set(frases.map((f) => textoLimpio(f, 120)).filter((f): f is string => !!f))].slice(0, 6);
  const c: Capacidad = {
    id, tipo: it.tipo, nombre: textoLimpio(it.nombre, 60) ?? id, nivel, puede, estado: ESTADOS[it.estado] ?? "disponible",
    fija: it.estado === "sistema", para: "todos",
  };
  if (de) c.de = de;
  const version = textoLimpio(it.version, 30);
  if (version) c.version = version;
  const nueva = textoLimpio(it.versionNueva, 30);
  if (nueva) c.version_nueva = nueva;
  if (typeof it.pesoMb === "number" && Number.isFinite(it.pesoMb) && it.pesoMb >= 0) c.peso_mb = Math.round(it.pesoMb * 100) / 100;
  const uso = it.ultimoUso ? Date.parse(it.ultimoUso) : NaN;
  if (Number.isFinite(uso)) c.ultimo_uso = new Date(uso).toISOString();
  if (programa) c.programa = programa;
  if (typeof verificada === "string") {
    c.control_pantalla = verificada ? "comprobado" : "sin_probar";
  }
  return c;
}

const mbValido = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n < 1_000_000;

/** Órdenes de C3: cada id del archivo con su entrada de la ventana, su programa y quién la instaló, y el id del archivo de
 *  cada id del catálogo (para comparar lo que se va a instalar con lo que se confirmó). */
export function resolverIds(items: Item[], f: Fuentes = {}): { porId: Map<string, { it: Item; programa?: string; instaladaPor?: Capacidad["instalada_por"] }>; delCatalogo: Map<string, string> } {
  const { lista, delCatalogo } = conIds(items, f);
  return { porId: new Map(lista.map(({ id, it, programa }) => [id, { it, ...(programa ? { programa } : {}), instaladaPor: instaladaPor(it, f) }])), delCatalogo };
}

/** Lo instalado y en uso, con su id del archivo, su tipo y su id de verdad: la carpeta de la skill o el id del catálogo
 *  del conector o la app. Los dos conectores de NexOS van como fijos; lo configurado por fuera no se maneja acá. */
export type EnUso = { id: string; tipo: Item["tipo"]; real: string; fija: boolean; porFuera?: boolean };
export function enUso(items: Item[], f: Fuentes = {}): EnUso[] {
  return conIds(items, f).lista
    .filter(({ it }) => !it.id.startsWith("afuera:") && ["prendida", "con_problemas"].includes(ESTADOS[it.estado] ?? "disponible"))
    .map(({ id, it }) => ({ id, tipo: it.tipo, real: it.id.replace(/^(skill|conector|app|disponible|sistema):/, ""), fija: it.estado === "sistema",
      ...(it.tipo === "skill" && instaladaPor(it, f) === "por_fuera" ? { porFuera: true } : {}) }));
}

/** La fecha del catálogo de la plataforma (su campo "fecha"). */
export function fechaDelCatalogo(ruta = process.env.NEXOS_CATALOGO ?? "/etc/nexos/capacidades.json"): string | undefined {
  try { return String(JSON.parse(readFileSync(ruta, "utf8")).fecha ?? "") || undefined; } catch { return undefined; }
}

/** Lo escribe con las reglas de conexiones.json: atómico, 0640, solo si cambió. Con más de 300 entradas o 256 KB no se
 *  escribe (lo anota quien lo mantiene). `tocar`: sin cambios, igual le pone la hora de ahora: el núcleo lo da por viejo
 *  ("Sin datos de la isla") si pasan 15 minutos sin que cambie. */
export function escribirCapacidades(raiz: string, a: ArchivoCapacidades, tocar = false): ResultadoEscritura {
  if (a.capacidades.length > MAX_CAPACIDADES) return "grande";
  return escribirEnPanel(raiz, "capacidades.json", JSON.stringify(a, null, 1) + "\n", MAX_BYTES_CAPACIDADES, tocar);
}

/** Lo mantiene al día: al arrancar, con cada alta, baja, prendido, apagado o actualización (los avisa el panel con el
 *  evento "capacidades" o al terminar un pedido), al abrirse o cerrarse una tarjeta de instalar, y cada 5 minutos, este
 *  último aunque no haya cambios (se le actualiza la hora). */
export function mantenerCapacidades(d: {
  raiz: string;
  oir: (f: (e: { tipo: string; [k: string]: unknown }) => void) => () => void;
  leer: () => { items: Item[]; esperandoInstalar: string[]; catalogoFecha?: string } & Fuentes;
  esperaMs?: number;
  cadaMs?: number;
  avisar?: (texto: string) => void;
}): { ahora: () => Promise<string>; parar: () => void } {
  const FINALES = new Set(["hecho", "error", "parado"]);
  return mantenerArchivoDelPanel({
    nombre: "capacidades", oir: d.oir, esperaMs: d.esperaMs, cadaMs: d.cadaMs ?? 5 * 60_000, avisar: d.avisar,
    afecta: (e) => e.tipo === "capacidades" || e.tipo === "confirmacion" || e.tipo === "confirmacion_cerrada"
      || (e.tipo === "pedido" && FINALES.has(String((e.pedido as { estado?: string } | undefined)?.estado))),
    escribir: async (periodico) => { const l = d.leer(); return escribirCapacidades(d.raiz, armarCapacidades(l.items, l), periodico); },
  });
}
