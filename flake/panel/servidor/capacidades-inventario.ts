// El inventario de capacidades de la isla: lo instalado y lo disponible (skills, conectores y apps), del que sale
// panel/capacidades.json para la sección Capacidades de la app Agentes (capacidades-nucleo.ts). Se ve y se cambia en la
// app (decisión del 10-dic): instalar, quitar, prender y apagar llegan como órdenes del núcleo con el sí
// de la isla (capacidades-ordenes.ts); acá queda prender, apagar y quitar una skill con ese sí ya dado.
import { readFileSync, readdirSync, existsSync, lstatSync, statSync, renameSync, mkdirSync, unlinkSync, symlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { homedir } from "node:os";
import { cortar } from "./util.ts";
import * as cap from "./capacidades.ts";
import type { Entrada } from "./capacidades.ts";

export type Item = {
  id: string; nombre: string; tipo: "skill" | "conector" | "app"; que: string;
  /** origen: el nivel de confianza en palabras ("del fabricante"); fuente: de quién es exactamente. */
  nivel: "nexos" | "fabricante" | "revisado" | "sin_revisar" | "persona" | "afuera"; origen: string; fuente?: string;
  permisos: string[]; version: string; versionNueva?: string;
  estado: "prendido" | "apagado" | "con_problemas" | "instalada" | "sistema" | "solo_ver" | "disponible";
  instalado: boolean; ultimoUso?: string; pesoMb?: number;
  /** Una skill enlazada desde el sistema (de NexOS o de un paquete del catálogo): se apaga sacando el enlace. */
  sistema?: boolean;
};

const CARPETA_SKILLS = () => join(homedir(), ".agents", "skills");
const SKILLS_APAGADAS = () => join(homedir(), ".agents", "skills-apagadas");

const nivelTexto: Record<Item["nivel"], string> = {
  nexos: "de NexOS", fabricante: "del fabricante", revisado: "revisado por NexOS", sin_revisar: "sin revisar", persona: "tuya", afuera: "de otro programa",
};

/** Lo que una skill puede hacer, en palabras, por lo que trae su texto (14.3 y 13.8: programas, direcciones, ocultar). */
export function permisosDeSkill(texto: string): string[] {
  const p = ["le da instrucciones al agente"];
  if (/```|\bnexos-[a-z]+\b|\bcomando\b|python3? |bash /.test(texto)) p.push("usa comandos");
  if (/https?:\/\//.test(texto)) p.push("nombra direcciones de internet");
  // Verbos de ocultar dirigidos al agente ("ocultá", "no le digas"), no el adjetivo ("carpetas ocultas").
  if (/(\bocult(á|a|e|ar|ale|álo|alo|aselo)(?![a-záéíóúñ])|no le (digas|menciones|cuentes|muestres)|sin que (se entere|lo sepa|lo note)|don'?t tell|do not (tell|mention)|without telling)/i.test(texto)) p.push("ATENCIÓN: le pide al agente ocultar algo");
  return p;
}

function frontmatter(texto: string): Record<string, string> {
  const cab = /^---\n([\s\S]*?)\n---/.exec(texto)?.[1] ?? "";
  return Object.fromEntries(cab.split("\n").map((l) => /^([a-z_]+):\s*(.*)$/.exec(l)).filter(Boolean).map((m) => [m![1], m![2].replace(/^"|"$/g, "")]));
}

type SkillVista = { nombre: string; carpeta: string; texto: string; origen: "nexos" | "persona"; apagada: boolean };

function skillsDeLaPersona(): SkillVista[] {
  const res: SkillVista[] = [];
  for (const [base, apagada] of [[CARPETA_SKILLS(), false], [SKILLS_APAGADAS(), true]] as const) {
    let nombres: string[] = [];
    try { nombres = readdirSync(base).sort(); } catch { continue; }
    for (const n of nombres) {
      const carpeta = join(base, n);
      try {
        const texto = readFileSync(join(carpeta, "SKILL.md"), "utf8");
        const enlace = lstatSync(carpeta).isSymbolicLink();
        res.push({ nombre: n, carpeta, texto, origen: enlace ? "nexos" : "persona", apagada });
      } catch { /* sin SKILL.md */ }
    }
  }
  // Las de NexOS apagadas no tienen carpeta: figuran en el estado (nexos-eco-iniciar no las enlaza).
  for (const n of leerApagadas()) {
    if (res.some((s) => s.nombre === n)) continue;
    const f = join(dirname(binDir()), "share", "nexos", "skills", n, "SKILL.md");
    try { res.push({ nombre: n, carpeta: dirname(f), texto: readFileSync(f, "utf8"), origen: "nexos", apagada: true }); } catch { /* ya no existe */ }
  }
  return res;
}

function binDir(): string { return process.env.NEXOS_BIN ?? "/run/current-system/sw/bin"; }

/** El renglón de una skill de un programa que todavía no está: va como "Puede tener" y se instala con el programa. */
function skillParaInstalar(nombre: string, texto: string, app: Entrada, ce?: Entrada): Item {
  const f = frontmatter(texto);
  return {
    id: `skill:${nombre}`, nombre: f.name ?? nombre, tipo: "skill", que: cortar((f.description ?? "").split(/(?<=[.;])\s/)[0], 160),
    nivel: ce ? ce.nivel : "nexos", origen: ce ? `${nivelTexto[ce.nivel]} (${ce.nombre})` : "de NexOS", fuente: `se prende con ${app.nombre}`,
    permisos: permisosDeSkill(texto), version: ce?.version ?? f.version ?? "", estado: "disponible", instalado: false, sistema: true,
  };
}

/** Las skills de NexOS que la persona apagó (las lee nexos-eco-iniciar para no volver a enlazarlas). */
function leerApagadas(): string[] {
  return (cap.leerEstado() as cap.Estado & { skillsApagadas?: string[] }).skillsApagadas ?? [];
}

function pesoDeCarpeta(c: string): number {
  try { return Math.max(1, Math.round(statSync(join(c, "SKILL.md")).size / 1024)) / 1024; } catch { return 0; }
}

export function inventario(): Item[] {
  const est = cap.leerEstado();
  const usos = cap.leerUsos();
  const res: Item[] = [];
  let cat: Entrada[] = [];
  try {
    cat = JSON.parse(readFileSync(process.env.NEXOS_CATALOGO ?? "/etc/nexos/capacidades.json", "utf8")).entradas ?? [];
  } catch { /* sin catálogo: lo instalado igual */ }
  // Las carpetas que deja cada skill del catálogo (las de Firefox, las de Obsidian): llevan su nivel y su origen.
  const deCatalogo = new Map<string, Entrada>();
  for (const e of cat) if (e.tipo === "skill") for (const c of e.carpetas ?? []) deCatalogo.set(c, e);
  // La skill de un programa sin su app instalada no está prendida: va en "Puede tener" y se instala con el programa
  // entero (decisión del 10-dic: la skill blender salía prendida y para todos sin Blender).
  const deProgramas = cap.skillsDeProgramas(cat);
  const vistas = new Set<string>();
  // Skills (las dos carpetas: las de NexOS enlazadas y las de la persona).
  for (const s of skillsDeLaPersona()) {
    const f = frontmatter(s.texto);
    const uso = usos[`skill:${f.name ?? s.nombre}`] ?? usos[`skill:${s.nombre}`];
    const ce = s.origen === "nexos" ? deCatalogo.get(s.nombre) : undefined;
    vistas.add(s.nombre);
    if (s.origen === "nexos" && !cap.skillConSuPrograma(s.nombre, deProgramas)) {
      res.push(skillParaInstalar(s.nombre, s.texto, deProgramas.get(s.nombre)!, ce));
      continue;
    }
    res.push({
      id: `skill:${s.nombre}`, nombre: f.name ?? s.nombre, tipo: "skill", que: cortar((f.description ?? "").split(/(?<=[.;])\s/)[0], 160),
      nivel: ce ? ce.nivel : s.origen, origen: ce ? `${nivelTexto[ce.nivel]} (${ce.nombre})` : s.origen === "nexos" ? "de NexOS" : f.origen === "catalogo" ? "del catálogo" : "tuya",
      ...(ce ? { fuente: ce.origen } : {}), ...(s.origen === "nexos" ? { sistema: true } : {}),
      permisos: permisosDeSkill(s.texto), version: ce?.version ?? f.version ?? "", estado: s.apagada ? "apagado" : "prendido", instalado: true,
      ultimoUso: uso, pesoMb: pesoDeCarpeta(s.carpeta),
    });
  }
  // Las skills de NexOS de un programa que todavía no está (no se enlazaron): también en "Puede tener".
  for (const [n, app] of deProgramas) {
    if (vistas.has(n) || deCatalogo.has(n) || cap.estaInstalada(app)) continue;
    let texto = "";
    try { texto = readFileSync(join(dirname(binDir()), "share", "nexos", "skills", n, "SKILL.md"), "utf8"); } catch { continue; }
    res.push(skillParaInstalar(n, texto, app));
  }
  // Los dos conectores propios de NexOS: siempre prendidos (sin ellos no hay agente).
  for (const [id, nombre, que] of [["nexos", "Conector de la PC", "las herramientas de NexOS: apps, ventanas, archivos, navegador"], ["eco", "Conector de la memoria", "la memoria común y el equipo de agentes"]]) {
    res.push({ id: `conector:${id}`, nombre, tipo: "conector", que, nivel: "nexos", origen: "de NexOS", permisos: ["maneja el equipo con los frenos de NexOS"],
      version: "", estado: "sistema", instalado: true });
  }
  const delPanel = new Set(cap.appsDeNexos());
  // Las del catálogo. Las partes de un programa sin su app (el conector y las skills de Firefox) quedan como disponibles:
  // "Puede tener", y se instalan con el programa entero.
  for (const e of cat) {
    const instalada = cap.estaInstalada(e) && cap.programaInstalado(e);
    const st = est.conectores[e.id];
    const nueva = e.tipo === "conector" && st && st.version !== e.version ? e.version : undefined;
    const uso = usos[`conector:${e.id}`];
    const base = {
      nombre: e.nombre, tipo: e.tipo as Item["tipo"], que: cortar((e.puede ?? [])[0] ?? "", 160), nivel: e.nivel as Item["nivel"], origen: nivelTexto[e.nivel as Item["nivel"]] ?? e.nivel, fuente: e.origen,
      permisos: e.puede ?? [], ultimoUso: uso,
    };
    // Una skill del catálogo instalada no lleva renglón propio: sus carpetas ya figuran como skills (arriba); se quita
    // desde su renglón del catálogo.
    if (instalada && (e.tipo === "app" || st) && e.tipo !== "skill") {
      res.push({ ...base, id: `${e.tipo}:${e.id}`, version: st?.version ?? e.version, versionNueva: nueva,
        estado: e.tipo === "app" ? "instalada" : st?.estado ?? "prendido", instalado: true, pesoMb: e.disco_mb,
        // Una app que no instaló NexOS (viene en el sistema o se instaló por fuera) no se quita desde NexOS (spec 4d).
        ...(e.tipo === "app" && !(e.paquete && delPanel.has(e.paquete)) ? { fuente: `${e.origen}; no la instaló NexOS: se quita desde donde vino` } : {}) });
    }
    const lista = instalada && (e.tipo !== "conector" || !!st);
    res.push({ ...base, id: `disponible:${e.id}`, version: e.version, estado: lista ? "instalada" : "disponible", instalado: lista, pesoMb: e.descarga_mb });
  }
  // Lo configurado por fuera: solo para verlo.
  for (const x of cap.deAfuera()) {
    res.push({ id: `afuera:${x.programa}:${x.nombre}`, nombre: x.nombre, tipo: "conector", que: `agregado a mano en ${x.programa}`, nivel: "afuera",
      origen: `de tu ${x.programa}`, permisos: ["lo que le dio la persona en ese programa"], version: "", estado: "solo_ver", instalado: true });
  }
  // El orden de esta lista no se toca: de él salen los ids del archivo del núcleo (la skill blender conserva "blender"; la
  // app, "blender-app").
  return res;
}

export type Respuesta = { ok: boolean; texto: string };

/** Órdenes de C3: quitar una skill propia de la persona (carpeta suya, no el enlace de NexOS ni la de un paquete). No se
 *  borra: va a ~/.agents/skills-quitadas/<nombre>-<fecha> (con -2, -3… si ya hay una ese día). */
export function quitarSkillPropia(idItem: string, ahora = new Date()): Respuesta {
  const it = inventario().find((x) => x.id === idItem);
  if (!it || it.tipo !== "skill" || !it.instalado) return { ok: false, texto: "Esa skill ya no está." };
  if (it.sistema || it.nivel !== "persona") return { ok: false, texto: `${it.nombre} no es tuya: se quita con su programa.` };
  const nombre = idItem.slice("skill:".length);
  const origen = existsSync(join(CARPETA_SKILLS(), nombre)) ? join(CARPETA_SKILLS(), nombre) : join(SKILLS_APAGADAS(), nombre);
  const base = join(homedir(), ".agents", "skills-quitadas", `${nombre}-${ahora.toISOString().slice(0, 10)}`);
  let destino = base;
  for (let i = 2; existsSync(destino); i++) destino = `${base}-${i}`;
  mkdirSync(dirname(destino), { recursive: true });
  renameSync(origen, destino);
  cap.anotar("baja", nombre, { tipo: "skill", aprobo: "dueño (isla)", guardada_en: destino });
  return { ok: true, texto: `${it.nombre}: quitada (guardada en ${destino.replace(homedir(), "~")}).` };
}

/** Órdenes de C3: prender o apagar una skill con el sí de la isla ya dado (sin otra pregunta). La de NexOS (o la de un
 *  paquete del catálogo) se apaga sacando el enlace y queda anotada, así nexos-skills no la vuelve a enlazar; la de la
 *  persona se guarda en skills-apagadas. */
export function skillDeOrden(idItem: string, acc: "prender" | "apagar"): Respuesta {
  const it = inventario().find((x) => x.id === idItem);
  if (!it || it.tipo !== "skill" || it.id.startsWith("disponible:")) return { ok: false, texto: "Esa skill ya no está." };
  const nombre = idItem.split(":").slice(1).join(":");
  const est = cap.leerEstado() as cap.Estado & { skillsApagadas?: string[] };
  const apagadas = new Set(est.skillsApagadas ?? []);
  const enCarpeta = join(CARPETA_SKILLS(), nombre);
  const guardada = join(SKILLS_APAGADAS(), nombre);
  if (it.nivel === "nexos" || it.sistema) {
    if (acc === "apagar") {
      apagadas.add(nombre);
      try { if (lstatSync(enCarpeta).isSymbolicLink()) unlinkSync(enCarpeta); } catch { /* no estaba */ }
    } else {
      apagadas.delete(nombre);
      try { if (!existsSync(enCarpeta)) symlinkSync(join(dirname(binDir()), "share", "nexos", "skills", nombre), enCarpeta); } catch { /* sin permiso */ }
    }
  } else if (acc === "apagar") { mkdirSync(SKILLS_APAGADAS(), { recursive: true }); renameSync(enCarpeta, guardada); }
  else renameSync(guardada, enCarpeta);
  est.skillsApagadas = [...apagadas];
  cap.guardarEstado(est);
  cap.anotar(acc === "apagar" ? "apagado" : "prendido", nombre, { tipo: "skill", aprobo: "persona" });
  return { ok: true, texto: `${it.nombre}: ${acc === "apagar" ? "apagada" : "prendida"}.` };
}
