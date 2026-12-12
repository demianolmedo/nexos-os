// Lo que puede usar cada agente (spec del ecosistema, sección 4c, fases C2 y C4): el núcleo escribe
// <raíz>/compartido/capacidades-asignadas.json (versión 1) y el panel lo lee en CADA turno, así quitar vale desde el
// próximo turno de ese agente. Con eso cada motor arranca solo con las skills, los conectores y las apps del agente.
// Lo instalado que el archivo todavía no nombra sigue la regla de fábrica: una skill o una app, para todos; un conector,
// solo para el coordinador. Sin archivo, o con uno inválido, la regla vale para todo. Nunca un conector para todos por
// defecto. Lo fijo (los dos conectores de NexOS) lo tienen todos; lo configurado por fuera en el programa de un motor no
// se maneja acá.
// Sin el aislamiento por usuarios aplicado, esto limita lo que el motor RECIBE (sus skills, sus conectores y las apps
// que abren las herramientas de NexOS); el agente sigue corriendo con el mismo usuario del sistema.
import { capacidadesDeMotores, appsDelSistema } from "./motores-a-pedido.ts";
import { readFileSync, readdirSync, lstatSync, mkdirSync, symlinkSync, unlinkSync, readlinkSync, existsSync, realpathSync, statSync, watch } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { homedir } from "node:os";
import { enUso } from "./capacidades-nucleo.ts";
import type { EnUso, Fuentes } from "./capacidades-nucleo.ts";
import { catalogo, instaladasPorNexos, paquetesFueraDelCatalogo, leerEstado } from "./capacidades.ts";
import { paquetesSinRevisar } from "./puerta-nucleo.ts";
import { leerInventario } from "./herramientas.ts";
import { verificadas } from "./control-verificado.ts";
import { inventario } from "./capacidades-inventario.ts";
import type { Item } from "./capacidades-inventario.ts";
import { RAIZ, AGENTE } from "./eco.ts";

export type ArchivoAsignadas = {
  version: 1; coordinador: string; regla_por_defecto?: Record<string, unknown>;
  /** I1: las capacidades que esperan el OK del dueño (una skill de afuera nueva o que cambió): no las usa nadie. */
  pide_ok?: string[];
  capacidades: Record<string, "todos" | string[]>;
  agentes: Record<string, { skills: string[]; conectores: string[]; apps: string[]; herramientas?: string[] }>;
};
/** Lo que tiene un agente en este turno, con los ids de verdad: la carpeta de cada skill y el id del catálogo de cada
 *  conector y app. `fuente`: "archivo" si el núcleo lo asignó; "regla" si falta el archivo o no sirve. */
export type Permitidas = {
  agente: string; skills: Set<string>; conectores: Set<string>; apps: Set<string>; fuente: "archivo" | "regla"; coordinador: string;
  /** Todo lo instalado y en uso que se maneja acá (de cualquier agente), para saber si algo es desconocido. */
  conocidas: { skill: Set<string>; conector: Set<string>; app: Set<string> };
};

const ID = /^[a-z0-9][a-z0-9._-]{0,60}$/;
const NOMBRE = /^[a-z0-9][a-z0-9_-]{0,40}$/;

const lista = (x: unknown): x is string[] => Array.isArray(x) && x.every((v) => typeof v === "string");

/** El archivo del núcleo, o null si falta o no cumple la versión 1 (entonces vale la regla de fábrica). */
export function leerAsignadas(raiz: string): ArchivoAsignadas | null {
  let d: Record<string, unknown>;
  try {
    const f = join(raiz, "compartido", "capacidades-asignadas.json");
    if (lstatSync(f).isSymbolicLink()) return null;   // lo escribe el núcleo: un enlace no es suyo
    d = JSON.parse(readFileSync(f, "utf8"));
  } catch { return null; }
  if (!d || typeof d !== "object" || d.version !== 1) return null;
  const coordinador = typeof d.coordinador === "string" && NOMBRE.test(d.coordinador) ? d.coordinador : null;
  if (!coordinador || typeof d.capacidades !== "object" || !d.capacidades || typeof d.agentes !== "object" || !d.agentes) return null;
  const capacidades: ArchivoAsignadas["capacidades"] = {};
  for (const [id, v] of Object.entries(d.capacidades as Record<string, unknown>)) {
    if (!ID.test(id)) continue;
    if (v === "todos") capacidades[id] = "todos";
    else if (lista(v)) capacidades[id] = v.filter((n) => NOMBRE.test(n));
  }
  const agentes: ArchivoAsignadas["agentes"] = {};
  for (const [n, v] of Object.entries(d.agentes as Record<string, unknown>)) {
    const a = v as Record<string, unknown>;
    if (!NOMBRE.test(n) || !a || typeof a !== "object" || !lista(a.skills) || !lista(a.conectores) || !lista(a.apps)) continue;
    agentes[n] = { skills: a.skills, conectores: a.conectores, apps: a.apps };
  }
  const pide_ok = lista(d.pide_ok) ? d.pide_ok.filter((x) => ID.test(x)) : [];
  return { version: 1, coordinador, capacidades, agentes, pide_ok };
}

/** Qué puede usar `agente` ahora. `items`: el inventario de capacidades (lo instalado y lo disponible). */
export function permitidasPara(agente: string, items: Item[], raiz: string, coordinadorDeFabrica = "nexo", fuentes: Fuentes = {}): Permitidas {
  const a = leerAsignadas(raiz);
  const coordinador = a?.coordinador ?? coordinadorDeFabrica;
  const suyo = a?.agentes[agente];
  const p: Permitidas = { agente, skills: new Set(), conectores: new Set(), apps: new Set(), fuente: a ? "archivo" : "regla", coordinador,
    conocidas: { skill: new Set(), conector: new Set(), app: new Set() } };
  const dar = (e: EnUso) => (e.tipo === "skill" ? p.skills : e.tipo === "conector" ? p.conectores : p.apps).add(e.real);
  for (const e of enUso(items, fuentes)) {
    p.conocidas[e.tipo].add(e.real);
    if (e.fija) { dar(e); continue; }
    // I1: una skill que la persona puso por fuera no la usa nadie mientras el núcleo no la nombre con una lista no vacía o
    // "todos" (regla_por_defecto.skill_por_fuera: "nadie"; sin archivo, tampoco). Esperando el OK (pide_ok), nadie.
    if (e.porFuera) {
      const quien = a?.capacidades[e.id];
      if (!a || a.pide_ok?.includes(e.id) || quien === undefined || (quien !== "todos" && quien.length === 0)) continue;
    }
    // Lo que el núcleo ya nombra: manda la lista de ese agente; si el agente todavía no tiene lista (se creó después),
    // a quién se la dio el dueño en "capacidades".
    if (a && e.id in a.capacidades) {
      const quien = a.capacidades[e.id];
      const de = suyo ? (e.tipo === "skill" ? suyo.skills : e.tipo === "conector" ? suyo.conectores : suyo.apps) : null;
      if (de ? de.includes(e.id) : quien === "todos" || quien.includes(agente)) dar(e);
      continue;
    }
    // Regla de fábrica: skills y apps para todos; un conector, solo el coordinador. Nunca un conector para todos.
    if (e.tipo !== "conector" || agente === coordinador) dar(e);
  }
  return p;
}

/** ¿El agente tiene esto? Lo que no está entre lo instalado que se maneja acá (una skill de NexOS que todavía no se
 *  enlazó, por ejemplo) sigue la regla de fábrica: skills y apps para todos, un conector solo para el coordinador. */
export function tiene(p: Permitidas, tipo: "skill" | "conector" | "app", real: string): boolean {
  if (!p.conocidas[tipo].has(real)) return tipo !== "conector" || p.agente === p.coordinador;
  return (tipo === "skill" ? p.skills : tipo === "conector" ? p.conectores : p.apps).has(real);
}

// ---------- Las skills del turno ----------

/** Las carpetas de skills que miran los motores en la carpeta de trabajo (.claude/skills para Claude, con
 *  --setting-sources project,local para que no lea ~/.claude/skills; .agents/skills para Codex) quedan
 *  con un enlace por cada skill del agente, y nada más. Los turnos van de a uno: se rearman antes de cada uno. Solo se
 *  tocan enlaces: una carpeta de verdad que haya dejado un motor no se borra. */
export function prepararSkillsDelTurno(trabajo: string, skills: Set<string>, comun: string, sistema: string): string[] {
  const hechas: string[] = [];
  for (const rel of [join(".claude", "skills"), join(".agents", "skills")]) {
    const dir = join(trabajo, rel);
    // Antes era un enlace a la carpeta común (con todas): se cambia por una carpeta propia del turno.
    try { if (lstatSync(dir).isSymbolicLink()) unlinkSync(dir); } catch { /* no estaba */ }
    mkdirSync(dir, { recursive: true });
    for (const n of readdirSync(dir)) {
      const f = join(dir, n);
      try { if (lstatSync(f).isSymbolicLink() && !skills.has(n)) unlinkSync(f); } catch { /* ya no está */ }
    }
    for (const n of skills) {
      const origen = existsSync(join(comun, n, "SKILL.md")) ? join(comun, n) : join(sistema, n);
      if (!existsSync(join(origen, "SKILL.md"))) continue;
      const f = join(dir, n);
      try {
        if (lstatSync(f).isSymbolicLink()) {
          if (readlinkSync(f) === origen) continue;
          unlinkSync(f);
        } else continue;   // una carpeta de verdad con ese nombre: se deja
      } catch { /* no estaba */ }
      symlinkSync(origen, f);
    }
    hechas.push(dir);
  }
  return hechas;
}

// ---------- Para los motores y las herramientas ----------

/** I1: sha256 de la carpeta completa de una skill: las rutas relativas ordenadas y el contenido de cada archivo (se sigue
 *  el enlace de la carpeta; las subcarpetas enlazadas, una sola vez). Más de 5 MB: sin huella. */
export function huellaDeCarpeta(dir: string, maxBytes = 5 * 1024 * 1024): string | undefined {
  let raiz: string;
  try { raiz = realpathSync(dir); } catch { return undefined; }
  const archivos: Array<{ rel: string; abs: string }> = [];
  const vistas = new Set<string>();
  let total = 0;
  const recorrer = (abs: string, rel: string): boolean => {
    let real: string;
    try { real = realpathSync(abs); } catch { return true; }
    if (vistas.has(real)) return true;
    vistas.add(real);
    for (const n of readdirSync(real).sort()) {
      const a = join(real, n), r = rel ? `${rel}/${n}` : n;
      let st;
      try { st = statSync(a); } catch { continue; }
      if (st.isDirectory()) { if (!recorrer(a, r)) return false; }
      else if (st.isFile()) { total += st.size; if (total > maxBytes) return false; archivos.push({ rel: r, abs: a }); }
    }
    return true;
  };
  try { if (!recorrer(raiz, "")) return undefined; } catch { return undefined; }
  const h = createHash("sha256");
  for (const f of archivos.sort((x, y) => (x.rel < y.rel ? -1 : x.rel > y.rel ? 1 : 0))) {
    h.update(f.rel); h.update("\0");
    try { h.update(readFileSync(f.abs)); } catch { return undefined; }
    h.update("\0");
  }
  return h.digest("hex");
}

/** Lo del agente de este turno, leído ahora (quitar vale desde el próximo turno). */
export function permitidasDelTurno(agente?: string): Permitidas {
  return permitidasPara(agente || AGENTE, inventario(), RAIZ, AGENTE, fuentesCapacidades());
}

/** Las apps instaladas del sistema y el catálogo: lo mismo que va al archivo para el núcleo, así los ids coinciden. */
export function fuentesCapacidades(): Fuentes {
  return {
    apps: leerInventario().apps, catalogo: catalogo(), verificadas: verificadas(), instaladas: instaladasPorNexos(), permisos: leerEstado().permisos ?? {},
    // C3: los paquetes sin revisar que se van a pedir y los que NexOS instaló fuera del catálogo.
    sinRevisar: paquetesSinRevisar(), paquetesNexos: paquetesFueraDelCatalogo(),
    // Los motores a pedido (Claude Code y Codex): disponibles o instalados, con quién los puso.
    motores: capacidadesDeMotores(appsDelSistema()),
    huellaSkill: (carpeta) => /^[\w.-]+$/.test(carpeta) ? huellaDeCarpeta(join(homedir(), ".agents", "skills", carpeta)) : undefined,
  };
}

/** I1: el núcleo pide mirar de nuevo el sistema (compartido/capacidades-refrescar.json, como mucho una vez por minuto, al
 *  abrir la sección Capacidades): se rearma el inventario y el archivo de capacidades. Vigila el campo "pedido". */
export function vigilarRefrescar(raiz: string, alPedir: () => void | Promise<void>): { parar: () => void } {
  const f = join(raiz, "compartido", "capacidades-refrescar.json");
  const pedido = () => { try { if (lstatSync(f).isSymbolicLink()) return ""; const d = JSON.parse(readFileSync(f, "utf8")); return d?.version === 1 ? String(d.pedido ?? "") : ""; } catch { return ""; } };
  let ultimo = pedido();
  const revisar = () => { const p = pedido(); if (p && p !== ultimo) { ultimo = p; void Promise.resolve(alPedir()).catch(() => {}); } };
  let obs: ReturnType<typeof watch> | null = null;
  const mirar = () => { if (obs) return; try { obs = watch(join(raiz, "compartido"), (_e, n) => { if (!n || String(n).startsWith("capacidades-refrescar")) revisar(); }); obs.on("error", () => { obs = null; }); } catch { obs = null; } };
  mirar();
  const reloj = setInterval(() => { mirar(); revisar(); }, 10_000);
  reloj.unref?.();
  return { parar: () => { clearInterval(reloj); obs?.close(); } };
}

/** I1: una skill puesta a mano en ~/.agents/skills, o una que cambió, entra enseguida en el archivo de capacidades (y, con
 *  el núcleo corriendo, en "pide tu OK" a los ~2 s), sin esperar los 5 minutos ni que se abra la sección. Vigila la
 *  carpeta entera (recursiva; los enlaces de las de NexOS no se siguen) y junta la ráfaga de un copiado con una espera
 *  corta. Si la carpeta no está todavía o la cambian por otra, la vuelve a mirar cada 10 s. */
export function vigilarSkillsDeLaPersona(alCambiar: () => void, carpeta = join(homedir(), ".agents", "skills"), esperaMs = 800): { parar: () => void } {
  let obs: ReturnType<typeof watch> | null = null;
  let ino = 0;
  let espera: ReturnType<typeof setTimeout> | null = null;
  const cerrar = () => { try { obs?.close(); } catch { /* ya cerrado */ } obs = null; };
  const avisar = () => {
    if (espera) clearTimeout(espera);
    espera = setTimeout(() => { espera = null; try { alCambiar(); } catch { /* sigue mirando */ } }, esperaMs);
    espera.unref?.();
  };
  const mirar = () => {
    let i = 0;
    try { const st = lstatSync(carpeta); if (!st.isDirectory()) { cerrar(); return; } i = st.ino; } catch { cerrar(); return; }
    if (obs && i === ino) return;
    cerrar(); ino = i;
    try { obs = watch(carpeta, { recursive: true }, avisar); obs.on("error", cerrar); } catch { obs = null; }
  };
  mirar();
  const reloj = setInterval(mirar, 10_000);
  reloj.unref?.();
  return { parar: () => { clearInterval(reloj); if (espera) clearTimeout(espera); cerrar(); } };
}

/** Arma las carpetas de skills de la carpeta de trabajo de los motores para el agente de este turno. */
export function skillsDelTurno(trabajo: string, p: Permitidas): string[] {
  const sistema = join(process.env.NEXOS_BIN ? join(process.env.NEXOS_BIN, "..") : "/run/current-system/sw", "share", "nexos", "skills");
  return prepararSkillsDelTurno(trabajo, p.skills, join(homedir(), ".agents", "skills"), sistema);
}

/** "No lo tienes": el texto para la herramienta cuando el agente pide algo que no le dieron. */
export function noLoTiene(p: Permitidas, que: string): string {
  return `NO SE PUDO: ${p.agente} no tiene ${que}. Se lo da la persona en Agentes > Capacidades ("Dar a…").`;
}
