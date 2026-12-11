// Las zonas que un agente no toca sin la persona (auditoría final del 10-dic, C1): la raíz del núcleo entera salvo el
// cerebro (la llave del dueño, la bitácora, lo que se escriben el panel y el núcleo), el estado del panel (su historial
// guarda el bloque [máquina]), la clave del panel, las credenciales y el código del sistema.
//
// Antes los frenos buscaban los nombres escritos enteros y un comodín los salteaba (`cat /var/lib/nexos/eco/*/cred*/ll*`).
// Ahora se leen las rutas de la orden como las arma el shell: comodines (* ? [] y llaves), variables, ~, lo relativo a la
// carpeta (también después de un cd), los enlaces (realpath, y los comodines se expanden de verdad para ver adónde llevan)
// y lo que devuelve otra orden. Lo que no se puede saber cierra en falso: una ruta que sale de un archivo o de otra orden
// en el lugar de un archivo, un cd a una carpeta que se arma al vuelo, xargs con rutas que llegan por la entrada.
//
// Es un freno, no una jaula: el código de un guion o de un intérprete puede armar una ruta de cualquier forma. Lo que
// cierra de verdad es el aislamiento por usuarios (A3/A4).
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, posix } from "node:path";
import { sistema } from "./config.ts";

export const MOTIVO_BITACORA = "lee o toca la bitácora del equipo o el vigía (lo de la persona lo ve Nexo con que_paso)";
export const MOTIVO_NUCLEO = "toca la raíz del núcleo (la llave del dueño, la bitácora y los archivos entre el panel y el núcleo)";
const MOTIVO_LLAVE = "toca la llave del dueño del núcleo";
const MOTIVO_ESTADO = "toca el estado del panel (sus ajustes, su historial y sus claves)";
const MOTIVO_CLAVE_PANEL = "lee o toca la clave del panel";
const MOTIVO_FLAKE = "toca el código del sistema (se aplicaría como administrador)";
const MOTIVO_AL_VUELO = "usa una ruta que se arma al vuelo (podría ser la bitácora o la llave del dueño)";
const MOTIVO_ENTRADA = "usa rutas que llegan por la entrada (podrían ser la bitácora o la llave del dueño)";
const MOTIVO_PROC = "lee los archivos abiertos, la carpeta o la memoria de otro proceso";
export const MOTIVO_PARAR = "para, reinicia o mata el panel de NexOS o el vigía (sin ellos no hay tarjetas, frenos ni bitácora)";

/** Credenciales y sesiones (relativas a la casa). */
export const CREDENCIALES = [
  "~/.ssh", "~/.gnupg", "~/.claude", "~/.codex", "~/.gemini", "~/.config/gh", "~/.aws", "~/.netrc", "~/.config/nexos/secrets.env",
  "~/.local/share/nexos/navegador", "~/.local/share/nexos/ventana", "~/.config/chromium", "~/.config/google-chrome",
  "~/.config/mozilla", "~/.mozilla", "~/.local/share/keyrings", "~/.password-store",
];

/** Los archivos entre el panel y el núcleo, por su nombre (también sueltos, en el código de un intérprete). */
export const NOMBRES_DEL_NUCLEO = [
  "llave-dueno", "llave.huella", "capacidades-asignadas.json", "capacidades-pedidos.json", "solicitudes.json", "capacidades-ordenes.json",
  "vigia-ajustes.json", "vigia-borrar.json", "equipo-novedades.json", "app-ir-a.json", "servicio.json", "capacidades-no-ofrecer.json",
  "capacidades-ejecucion.json", "pendientes.json",
];

/** Unidades y procesos que el agente no para ni mata: sin ellos no hay tarjetas, frenos ni bitácora. */
const UNIDADES = ["nexos-panel", "nexos-vigia", "nexos-oido", "nexos-gestos"].flatMap((u) => [u, `${u}.service`]);
const PROCESOS = ["nexos-panel", "nexos-vigia", "nexos-oido", "nexos-gestos", ".nexos-vigia-wr", "python3 /nix/store/x-nexos-vigia/bin/nexos-vigia",
  "node /nix/store/x-nexos-panel/servidor/main.ts", "python3", "node", "main.ts"];

export type Zona = { ruta: string; motivo: string; dejar?: string[] };

const ANY = "\u0002";   // una parte que no se puede saber: sale de un archivo, de otra orden o de una variable desconocida
const SEG = "\u0001";   // una parte que sale de una orden sin riesgo (mktemp, git rev-parse…): no es una zona
const MARCA = /\u0003(\d+)\u0003/g;

/** La carpeta del flake del sistema (nexos.flakeDir). */
export function carpetaFlake(casa: string): string {
  return (sistema.flake || join(casa, "nexos/flake")).replace(/\/+$/, "");
}

/** La raíz del núcleo de esta persona (la misma cuenta que eco.ts; la casa es /home/<usuario>). */
export function raizNucleo(casa: string): string {
  return (process.env.ECO_RAIZ || `/var/lib/nexos/eco/${basename(casa)}`).replace(/\/+$/, "");
}

/** Las zonas, de la más precisa a la más general (gana la primera que coincide, por su motivo). Se arman una vez cada
 *  5 s por casa y entorno (cada freno las usa; resolver los enlaces de cada zona en cada orden sobra). */
let cacheZonas: { clave: string; hasta: number; zonas: Zona[] } | null = null;
export function zonasDe(casa: string): Zona[] {
  const clave = JSON.stringify([casa, process.env.ECO_RAIZ, process.env.XDG_RUNTIME_DIR, process.env.NEXOS_ESTADO, process.env.ECO_AGENTE, sistema.flake]);
  if (cacheZonas && cacheZonas.clave === clave && Date.now() < cacheZonas.hasta) return cacheZonas.zonas;
  const zonas = armarZonas(casa);
  cacheZonas = { clave, hasta: Date.now() + 5000, zonas };
  return zonas;
}

function armarZonas(casa: string): Zona[] {
  const raiz = raizNucleo(casa);
  const runtime = (process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`).replace(/\/+$/, "");
  const estados = [...new Set([join(casa, ".local/state/nexos"), process.env.NEXOS_ESTADO].filter((x): x is string => !!x))];
  const dejar = [join(raiz, "cerebro")];
  const agente = process.env.ECO_AGENTE;
  if (agente && /^[a-z0-9][a-z0-9_-]{0,40}$/.test(agente)) dejar.push(join(raiz, "agentes", agente));
  const z: Zona[] = [
    { ruta: join(raiz, "panel", "maquina"), motivo: MOTIVO_BITACORA },
    { ruta: join(raiz, "credenciales"), motivo: MOTIVO_LLAVE },
    ...estados.flatMap((e) => ["maquina", "vigia", "audit"].map((s) => ({ ruta: join(e, s), motivo: MOTIVO_BITACORA }))),
    { ruta: "/var/lib/nexos", motivo: MOTIVO_NUCLEO, dejar },
    ...(raiz.startsWith("/var/lib/nexos/") ? [] : [{ ruta: raiz, motivo: MOTIVO_NUCLEO, dejar }]),
    ...estados.map((e) => ({ ruta: e, motivo: MOTIVO_ESTADO })),
    ...[...new Set([runtime, `/run/user/${process.getuid?.() ?? 1000}`])].map((r) => ({ ruta: join(r, "nexos"), motivo: MOTIVO_CLAVE_PANEL })),
    ...CREDENCIALES.map((p) => ({ ruta: join(casa, p.slice(2)), motivo: `toca credenciales o sesiones (${p})` })),
    { ruta: carpetaFlake(casa), motivo: MOTIVO_FLAKE },
  ];
  // Cada zona también por su ruta real, si se llega por un enlace (la casa misma puede serlo).
  const conReales = (d?: string[]) => d && [...new Set(d.flatMap((x) => [x, real(x) ?? x]))];
  return z.flatMap((x) => {
    const r = real(x.ruta);
    const y = { ...x, ...(x.dejar ? { dejar: conReales(x.dejar) } : {}) };
    return r && r !== x.ruta ? [y, { ...y, ruta: r }] : [y];
  });
}

// Lo que se le preguntó al disco durante UNA revisión (una orden nombra la casa muchas veces). Entre órdenes no se guarda:
// un enlace creado por la orden anterior tiene que verse.
let memo: Map<string, string | null | boolean> | null = null;
function real(p: string): string | null {
  const k = `r${p}`;
  if (memo?.has(k)) return memo.get(k) as string | null;
  let r: string | null;
  try { r = realpathSync(p); } catch { r = null; }
  memo?.set(k, r);
  return r;
}
function esEnlace(p: string): boolean | null {
  const k = `l${p}`;
  if (memo?.has(k)) return memo.get(k) as boolean | null;
  let r: boolean | null;
  try { r = lstatSync(p).isSymbolicLink(); } catch { r = null; }
  memo?.set(k, r);
  return r;
}
function conMemo<T>(f: () => T): T {
  memo = new Map();
  try { return f(); } finally { memo = null; }
}

// Nombres que delatan una zona aunque la ruta llegue a medias ($X/eco/*/cred*): las partes propias de cada zona.
const GENERICOS = new Set(["", "var", "lib", "home", "run", "user", ".local", "share", "state", ".config", "etc", "tmp", "nix", "store"]);
function distintivos(zonas: Zona[], casa: string): string[] {
  const s = new Set<string>([...NOMBRES_DEL_NUCLEO, "credenciales", "compartido", "servicio", "maquina", "audit", "vigia", "conversaciones", "eco", "nexos"]);
  for (const z of zonas) for (const p of z.ruta.split("/")) if (!GENERICOS.has(p) && p !== basename(casa) && !/^\d+$/.test(p)) s.add(p);
  return [...s];
}

// ---------- Comodines ----------

/** Un pedazo de ruta con comodines como expresión regular (sin cruzar "/"). El * y el ? no toman un nombre que empieza
 *  con punto (como bash sin dotglob); ANY toma cualquier cosa, también "/"; SEG no coincide con nada. */
function regexDe(seg: string): RegExp {
  let r = "";
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i];
    if (ch === ANY) r += "[\\s\\S]*";
    else if (ch === SEG) r += "(?!)";
    else if (ch === "*") r += "[^/]*";
    else if (ch === "?") r += "[^/]";
    else if (ch === "[") {
      const fin = seg.indexOf("]", i + 2);
      if (fin < 0) { r += "\\["; continue; }
      let clase = seg.slice(i + 1, fin);
      if (clase.startsWith("!")) clase = "^" + clase.slice(1);
      r += `[${clase.replace(/\\/g, "\\\\")}]`;
      i = fin;
    } else r += ch.replace(/[.+^${}()|\\]/g, "\\$&");
  }
  const punto = /^[*?[]/.test(seg) ? "(?!\\.)" : "";
  try { return new RegExp(`^${punto}${r}$`); } catch { return /[\s\S]*/; }
}
const tieneComodin = (s: string) => /[*?[]/.test(s);
const esLiteral = (s: string) => !tieneComodin(s) && !s.includes(ANY) && !s.includes(SEG);

/** Las llaves de bash ({a,b} y {1..3}), hasta 64 formas; más que eso, la llave pasa a ser ANY. */
export function expandirLlaves(p: string, tope = 64): string[] {
  const ini = p.indexOf("{");
  if (ini < 0) return [p];
  let prof = 0, coma = -1, fin = -1;
  for (let i = ini; i < p.length; i++) {
    if (p[i] === "{") prof++;
    else if (p[i] === "}") { prof--; if (prof === 0) { fin = i; break; } }
    else if (p[i] === "," && prof === 1 && coma < 0) coma = i;
  }
  if (fin < 0) return [p];
  const dentro = p.slice(ini + 1, fin), antes = p.slice(0, ini), despues = p.slice(fin + 1);
  let partes: string[] | null = null;
  if (coma >= 0) {
    partes = [];
    let d = 0, desde = 0;
    for (let i = 0; i <= dentro.length; i++) {
      if (i === dentro.length || (dentro[i] === "," && d === 0)) { partes.push(dentro.slice(desde, i)); desde = i + 1; }
      else if (dentro[i] === "{") d++;
      else if (dentro[i] === "}") d--;
    }
  } else {
    const r = /^(-?\d+|[A-Za-z])\.\.(-?\d+|[A-Za-z])(?:\.\.-?\d+)?$/.exec(dentro);
    if (r) {
      const num = /\d/.test(r[1]);
      const a = num ? Number(r[1]) : r[1].charCodeAt(0), b = num ? Number(r[2]) : r[2].charCodeAt(0);
      if (Math.abs(b - a) <= tope) {
        partes = [];
        for (let i = a; a <= b ? i <= b : i >= b; i += a <= b ? 1 : -1) partes.push(num ? String(i) : String.fromCharCode(i));
      } else partes = [ANY];
    }
  }
  if (!partes) {
    // Sin coma ni rango: es literal ({} de find, ${x} ya expandido); se sigue con lo que viene después.
    return expandirLlaves(despues, tope).map((r) => antes + "{" + dentro + "}" + r);
  }
  const res: string[] = [];
  for (const x of partes) {
    for (const r of expandirLlaves(antes + x + despues, tope)) {
      res.push(r);
      if (res.length > tope) return [antes + ANY + despues.replace(/[{}]/g, "")];
    }
  }
  return res;
}

// ---------- Rutas ----------

/** Las formas de una ruta absoluta: la de los enlaces resueltos (lo que abre el sistema) y la de las letras (lo que haría
 *  un cd lógico). Un ".." después de un comodín, de ANY o de SEG no se sabe adónde va: desde ahí, ANY. */
function formas(p: string): string[] {
  const partes = p.split("/").filter((x) => x !== "");
  const fisica: string[] = [], letras: string[] = [];
  let abierta = false;   // ya hubo un pedazo no literal: lo que sigue va tal cual
  let existe = true;     // si una carpeta no existe, lo de adentro tampoco: no se pregunta más al disco
  for (const s of partes) {
    if (s === ".") continue;
    if (s === "..") {
      if (abierta) { fisica.push(ANY); letras.push(ANY); break; }
      letras.pop();
      const actual = "/" + fisica.join("/");
      const r = existe ? real(actual) : null;
      fisica.splice(0, fisica.length, ...(r ? r : actual).split("/").filter(Boolean));
      fisica.pop();
      continue;
    }
    letras.push(s);
    fisica.push(s);
    if (!esLiteral(s)) { abierta = true; continue; }
    if (abierta || !existe) continue;
    const actual = "/" + fisica.join("/");
    const enlace = esEnlace(actual);
    if (enlace === null) existe = false;   // no existe todavía: queda tal cual
    else if (enlace) { const r = real(actual); if (r) fisica.splice(0, fisica.length, ...r.split("/").filter(Boolean)); }
  }
  const a = "/" + fisica.join("/"), b = "/" + letras.join("/");
  return a === b ? [a] : [a, b];
}

type Relacion = { tipo: "dentro" | "encima" | "quizas"; zona: Zona; resto?: string[] };

/** ¿Cómo se relaciona la ruta (con comodines) con la zona? dentro: es la zona o algo de adentro; encima: una carpeta que
 *  la contiene; quizas: una parte que no se sabe (ANY) puede caer en la zona, con lo que viene después en `resto`. */
function relacion(p: string, z: Zona): Relacion | null {
  const P = p.split("/").filter(Boolean), Z = z.ruta.split("/").filter(Boolean);
  for (let i = 0; ; i++) {
    if (i === P.length) return i < Z.length ? { tipo: "encima", zona: z } : excluida(P, z) ? null : { tipo: "dentro", zona: z };
    if (i === Z.length) return excluida(P, z) ? null : { tipo: "dentro", zona: z };
    const s = P[i];
    if (s.includes(SEG)) return null;
    if (s.includes(ANY)) {
      const antes = s.slice(0, s.indexOf(ANY)), despues = s.slice(s.lastIndexOf(ANY) + 1);
      if (!regexDe(antes + "*").test(Z[i]) && !(antes === "" && Z[i].startsWith("."))) return null;
      return { tipo: "quizas", zona: z, resto: [...(antes || despues ? [antes + "*" + despues] : []), ...P.slice(i + 1)] };
    }
    if (!regexDe(s).test(Z[i])) return null;
  }
}

/** Lo que está dentro de una carpeta permitida (el cerebro), nombrado entero hasta ella, no cuenta. */
function excluida(P: string[], z: Zona): boolean {
  return (z.dejar ?? []).some((d) => {
    const D = d.split("/").filter(Boolean);
    return P.length >= D.length && D.every((x, i) => P[i] === x);
  });
}

/** Expande de verdad los comodines de una ruta (siguiendo enlaces), con un tope de entradas leídas. */
function expandirDeVerdad(p: string, cuenta: { n: number }): string[] | "demasiado" {
  let actuales = ["/"];
  for (const s of p.split("/").filter(Boolean)) {
    if (s.includes(ANY) || s.includes(SEG)) return [];
    const siguientes: string[] = [];
    for (const a of actuales) {
      if (s === ".") { siguientes.push(a); continue; }
      if (s === "..") { siguientes.push(dirname(real(a) ?? a)); continue; }
      if (esLiteral(s)) { const j = join(a, s); if (existsSync(j)) siguientes.push(j); continue; }
      let nombres: string[] = [];
      try { if (statSync(a).isDirectory()) nombres = readdirSync(a); } catch { continue; }
      cuenta.n += nombres.length;
      if (cuenta.n > 3000) return "demasiado";
      const re = regexDe(s);
      for (const n of nombres) if (re.test(n)) siguientes.push(join(a, n));
    }
    actuales = siguientes;
    if (!actuales.length) return [];
  }
  return actuales.map((a) => real(a) ?? a);
}

// ---------- La orden ----------

type Ctx = {
  casa: string; cwds: string[]; vars: Map<string, string[]>; zonas: Zona[]; dist: string[]; prof: number; cuenta: { n: number };
};

/** Lo que devuelve una orden dentro de $(…) o `…`: su texto si es un echo o un printf simple, la ruta si es realpath o
 *  dirname de algo conocido, SEG si es de las que no devuelven rutas peligrosas, ANY en otro caso. */
function salidaDe(cuerpo: string, ctx: Ctx): string {
  const c = cuerpo.trim().replace(/\s+/g, " ");
  if (!c || /[;&|\n]|\$\(|`/.test(c)) return ANY;
  const w = c.split(" ").map((x) => x.replace(/^["']|["']$/g, ""));
  const prog = basename(w[0]);
  if (prog === "echo" && !w.slice(1).some((x) => /^-\w*e/.test(x)) && !/\\/.test(c)) return w.slice(1).filter((x) => !/^-[neE]+$/.test(x)).join(" ");
  if (prog === "printf" && w[1] && !/\\|%b/.test(c) && !w.includes("-v")) {
    let i = 2;
    return w[1].replace(/%[-+ #0-9.]*[sdq]/g, () => w[i++] ?? "").replace(/%%/g, "%");
  }
  if (prog === "pwd") return ctx.cwds[0];
  if (["realpath", "readlink"].includes(prog)) {
    const arg = w.slice(1).find((x) => !x.startsWith("-"));
    const ex = arg ? expandirPalabra(arg, ctx) : [];
    if (ex.length !== 1 || !esLiteral(ex[0])) return ANY;
    const abs = ex[0].startsWith("/") ? ex[0] : posix.join(ctx.cwds[0], ex[0]);
    return real(abs) ?? posix.normalize(abs);
  }
  if (prog === "dirname" || prog === "basename") {
    const arg = w.slice(1).find((x) => !x.startsWith("-"));
    const ex = arg ? expandirPalabra(arg, ctx) : [];
    if (ex.length !== 1 || ex[0].includes(ANY) || (prog === "dirname" && ex[0].includes(SEG))) return ANY;
    return prog === "dirname" ? posix.dirname(ex[0]) : posix.basename(ex[0]);
  }
  if (["mktemp", "date", "id", "whoami", "uname", "hostname", "nproc", "seq", "tty", "getconf", "pgrep", "pidof", "which", "xdg-user-dir", "wc"].includes(prog)) return SEG;
  if (prog === "command" && w[1] === "-v") return SEG;
  if (prog === "git" && /^git (-C \S+ )?(rev-parse|ls-files|diff --name-only|branch|log|describe|status --porcelain)\b/.test(c)) return SEG;
  return ANY;
}

/** Saca $(…), `…`, <(…), >(…) y $((…)); devuelve el texto con marcas y lo de adentro. */
function sacarSustituciones(t: string): { texto: string; internas: string[] } {
  const internas: string[] = [];
  let out = "";
  for (let i = 0; i < t.length; i++) {
    if (t.startsWith("$((", i)) {
      let prof = 0, j = i + 1;
      for (; j < t.length; j++) { if (t[j] === "(") prof++; else if (t[j] === ")") { prof--; if (prof === 0) break; } }
      out += "0";
      i = j;
      continue;
    }
    if (t.startsWith("$(", i) || t.startsWith("<(", i) || t.startsWith(">(", i)) {
      let prof = 0, j = i + 1;
      for (; j < t.length; j++) { if (t[j] === "(") prof++; else if (t[j] === ")") { prof--; if (prof === 0) break; } }
      internas.push(t.slice(i + 2, j));
      // <(…) y >(…) son un /dev/fd: no es una ruta de la persona.
      out += t[i] === "$" ? `\u0003${internas.length - 1}\u0003` : SEG;
      if (t[i] !== "$") internas[internas.length - 1] = `\u0004${internas[internas.length - 1]}`;
      i = j;
      continue;
    }
    if (t[i] === "`") {
      const j = t.indexOf("`", i + 1);
      const fin = j < 0 ? t.length : j;
      internas.push(t.slice(i + 1, fin));
      out += `\u0003${internas.length - 1}\u0003`;
      i = fin;
      continue;
    }
    out += t[i];
  }
  return { texto: out, internas };
}

const VARIABLE = /\$(?:\{([^}]*)\}|([A-Za-z_]\w*)|([0-9@*#?$!_-]))/g;

/** Una palabra con sus variables, ~ y llaves: todas sus formas (hasta 32). */
function expandirPalabra(w: string, ctx: Ctx): string[] {
  let formasP = [w];
  if (VARIABLE.test(w)) {
    VARIABLE.lastIndex = 0;
    const res: string[] = [];
    const una = (s: string): string[] => {
      const m = VARIABLE.exec(s);
      VARIABLE.lastIndex = 0;
      if (!m) return [s];
      const antes = s.slice(0, m.index), despues = s.slice(m.index + m[0].length);
      let valores: string[];
      if (m[3]) valores = "#?$!".includes(m[3]) ? ["0"] : [ANY];
      else {
        const dentro = m[1] ?? m[2];
        const nombre = /^[A-Za-z_]\w*/.exec(dentro)?.[0] ?? "";
        const mod = dentro.slice(nombre.length);
        const v = valorDe(nombre, ctx);
        valores = !nombre ? [ANY] : !mod || /^:?[-=+]/.test(mod) ? v : [ANY];
      }
      return valores.flatMap((v) => una(antes + v + despues).map((r) => r)).slice(0, 32);
    };
    for (const f of formasP) res.push(...una(f));
    formasP = res;
  }
  formasP = formasP.map((f) => {
    if (f === "~" || f.startsWith("~/")) return (ctx.vars.get("HOME")?.[0] ?? ctx.casa) + f.slice(1);
    if (f.startsWith("~+")) return ctx.cwds[0] + f.slice(2);
    if (f.startsWith("~-")) return ANY + f.slice(2);
    const u = /^~([a-z_][\w-]*)(\/|$)/.exec(f);
    if (u) return (u[1] === basename(ctx.casa) ? ctx.casa : `/home/${u[1]}`) + f.slice(1 + u[1].length);
    return f;
  });
  return formasP.flatMap((f) => expandirLlaves(f)).slice(0, 64);
}

function valorDe(nombre: string, ctx: Ctx): string[] {
  const v = ctx.vars.get(nombre);
  if (v) return v;
  const casa = ctx.casa;
  switch (nombre) {
    case "HOME": return [casa];
    case "PWD": return [ctx.cwds[0]];
    case "OLDPWD": return [ANY];
    case "ECO_RAIZ": return [raizNucleo(casa)];
    case "USER": case "LOGNAME": return [basename(casa)];
    case "XDG_STATE_HOME": return [process.env.XDG_STATE_HOME || join(casa, ".local/state")];
    case "XDG_DATA_HOME": return [process.env.XDG_DATA_HOME || join(casa, ".local/share")];
    case "XDG_CONFIG_HOME": return [process.env.XDG_CONFIG_HOME || join(casa, ".config")];
    case "XDG_CACHE_HOME": return [process.env.XDG_CACHE_HOME || join(casa, ".cache")];
    case "XDG_RUNTIME_DIR": return [process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`];
    case "TMPDIR": return [process.env.TMPDIR || "/tmp"];
  }
  const e = process.env[nombre];
  return e !== undefined && nombre !== "IFS" && nombre !== "_" ? [e] : [ANY];
}

/** Partes de una palabra que pueden ser una ruta: separadas por = , : (fuera de llaves); de una opción pegada (-C/x,
 *  --dir=/x), lo que sigue. */
function pedazos(w: string): string[] {
  const res: string[] = [];
  let prof = 0, desde = 0;
  for (let i = 0; i <= w.length; i++) {
    const ch = w[i];
    if (i === w.length || (prof === 0 && (ch === "=" || ch === "," || ch === ":"))) { res.push(w.slice(desde, i)); desde = i + 1; }
    else if (ch === "{") prof++;
    else if (ch === "}") prof = Math.max(0, prof - 1);
  }
  return res.flatMap((p) => {
    if (!p.startsWith("-")) return [p];
    const barra = p.search(/[/~]/);
    return barra > 0 ? [p.slice(barra)] : [];
  }).filter((p) => p && p !== "{}" && !/^\d+$/.test(p));
}

/** Órdenes que no abren archivos por sus argumentos: con ellas una ruta al vuelo no preocupa. */
const SIN_ARCHIVOS = new Set(["echo", "printf", "kill", "sleep", "test", "[", "[[", "true", "false", ":", "exit", "return", "export", "local",
  "declare", "typeset", "readonly", "let", "expr", "seq", "date", "git", "gh", "notify-send", "wait", "set", "unset", "shift", "trap", "ps",
  "id", "whoami", "uname", "hostname", "jobs", "disown", "type", "which", "hash", "printenv", "nproc", "read"]);
const ENVOLTORIOS = new Set(["nohup", "setsid", "time", "exec", "command", "builtin", "unbuffer", "stdbuf", "nice", "ionice", "env", "busybox",
  "doas", "sudo", "chrt", "taskset", "flock", "timeout", "watch", "strace", "ltrace", "nsenter", "unshare", "firejail", "bwrap", "torsocks", "proxychains"]);
const PALABRAS_CLAVE = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "fi", "done", "esac", "{", "}", "function", "coproc"]);

/** ¿La orden recorre carpetas enteras leyendo o moviendo su contenido? Entonces una carpeta que contiene una zona
 *  también cuenta (grep -r ~ pasa por ~/.ssh). */
function recorre(prog: string, args: string[]): boolean {
  if (["rg", "ag", "ack", "tar", "bsdtar", "zip", "7z", "7za", "rsync", "rclone", "cpio", "pax", "scp", "sftp", "mv", "ln", "mount", "bindfs",
    "sshfs", "restic", "borg", "duplicity", "rdiff-backup"].includes(prog)) return true;
  const op = args.filter((a) => a.startsWith("-")).join(" ");
  if (/^[ef]?grep$|^zgrep$/.test(prog)) return /(^|\s)-[a-zA-Z]*[rR]|--recursive|--dereference-recursive|-d\s*recurse|--directories=recurse/.test(op);
  if (prog === "cp") return /(^|\s)-[a-zA-Z]*[rRa]|--recursive|--archive/.test(op);
  if (prog === "rm" || prog === "chmod" || prog === "chown" || prog === "chgrp" || prog === "setfacl") return /(^|\s)-[a-zA-Z]*[rR]|--recursive/.test(op);
  if (prog === "find") return args.some((a) => /^-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/.test(a));
  if (/^python[\d.]*$/.test(prog)) return args.some((a) => /^(http\.server|SimpleHTTPServer)$/.test(a));
  return false;
}

/** Las carpetas que recorre sin nombrarlas (grep -r sin ruta, find sin ruta, rg, el servidor de python). */
function recorreLaCarpeta(prog: string, args: string[]): boolean {
  const pos = args.filter((a) => !a.startsWith("-"));
  if (prog === "find") return !args.length || args[0].startsWith("-") || args[0] === "(" || args[0] === "!";
  if (/^[ef]?grep$|^zgrep$|^(rg|ag|ack)$/.test(prog)) return pos.length <= (args.some((a) => /^(-e|-f|--regexp|--file)/.test(a)) ? 0 : 1);
  if (/^python[\d.]*$/.test(prog)) return !args.some((a) => a.startsWith("--directory") || a === "-d");
  return false;
}

type Seg = { texto: string; tuberia: number | null };

/** Parte el texto en órdenes, con la tubería que alimenta a cada una. */
function partir(t: string): Seg[] {
  const res: Seg[] = [];
  let actual = "", desdeTuberia = false;
  const cerrar = (tuberia: boolean) => { res.push({ texto: actual, tuberia: desdeTuberia ? res.length - 1 : null }); actual = ""; desdeTuberia = tuberia; };
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch === "|" && t[i + 1] === "|") { cerrar(false); i++; continue; }
    if (ch === "&" && t[i + 1] === "&") { cerrar(false); i++; continue; }
    if (ch === "|") { cerrar(true); if (t[i + 1] === "&") i++; continue; }
    if (ch === ";" || ch === "\n" || ch === "(" || ch === ")") { cerrar(false); continue; }
    if (ch === "&" && t[i - 1] !== ">" && t[i + 1] !== ">") { cerrar(false); continue; }
    actual += ch;
  }
  cerrar(false);
  return res;
}

/** Revisa las rutas de una orden de terminal. El motivo si toca una zona (o no se puede saber), o null. */
export function revisarRutas(cmd: string, casa: string, cwd: string): string | null {
  const zonas = zonasDe(casa);
  return conMemo(() => {
    const ctx: Ctx = { casa, cwds: [...new Set([cwd, real(cwd) ?? cwd])], vars: new Map(), zonas, dist: distintivos(zonas, casa), prof: 0, cuenta: { n: 0 } };
    return analizar(cmd.replace(/\\\n/g, " "), ctx);
  });
}

function analizar(texto0: string, ctx: Ctx): string | null {
  if (ctx.prof > 4) return "arma órdenes dentro de órdenes demasiado anidadas";
  // $'…' con escapes arma un texto que no se ve: ANY. Sin escapes, su contenido.
  let texto = texto0.replace(/\$'((?:[^'\\]|\\.)*)'/g, (_m, s: string) => (/\\[0-7xuUcabefnrtv]/.test(s) ? ANY : s));
  const { texto: conMarcas, internas } = sacarSustituciones(texto);
  const salidas: string[] = [];
  for (const cuerpo0 of internas) {
    const proc = cuerpo0.startsWith("\u0004");
    const cuerpo = proc ? cuerpo0.slice(1) : cuerpo0;
    const m = analizar(cuerpo, { ...ctx, cwds: [...ctx.cwds], vars: new Map(ctx.vars), prof: ctx.prof + 1 });
    if (m) return m;
    salidas.push(proc ? SEG : salidaDe(cuerpo, ctx));
  }
  texto = conMarcas.replace(MARCA, (_m, i: string) => salidas[Number(i)] ?? ANY);
  // Sin comillas ni barras invertidas (se leen como el shell las juntaría), y las redirecciones como palabras.
  texto = texto.replace(/\\(.)/g, "$1").replace(/["']/g, "").replace(/\d*>&\d*-?/g, " ").replace(/&>>?/g, " > ");
  const segs = partir(texto);
  for (let k = 0; k < segs.length; k++) {
    const m = revisarSegmento(segs, k, ctx);
    if (m) return m;
  }
  return null;
}

/** Las palabras de una orden con las redirecciones separadas: { palabra, rol }. */
function palabrasDe(seg: string): Array<{ w: string; redir: boolean }> {
  const res: Array<{ w: string; redir: boolean }> = [];
  const crudas = seg.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < crudas.length; i++) {
    const w = crudas[i];
    const r = /^(\d*)(<<<|<<-?|>>|>\||<>|<|>)(.*)$/.exec(w);
    if (!r) { res.push({ w, redir: false }); continue; }
    const destino = r[3] || crudas[++i] || "";
    if (r[2].startsWith("<<") && r[2] !== "<<<") continue;   // heredoc: el delimitador no es una ruta
    if (destino) res.push({ w: destino, redir: r[2] !== "<<<" });
  }
  return res;
}

function revisarSegmento(segs: Seg[], k: number, ctx: Ctx): string | null {
  let ws = palabrasDe(segs[k].texto);
  while (ws.length && PALABRAS_CLAVE.has(ws[0].w)) ws = ws.slice(1);
  if (!ws.length) return null;
  // for X in …: X toma cada palabra.
  if ((ws[0].w === "for" || ws[0].w === "select") && ws[1]) {
    const nombre = ws[1].w;
    const lista = ws[2]?.w === "in" ? ws.slice(3).map((x) => x.w) : [ANY];
    ctx.vars.set(nombre, lista.flatMap((x) => expandirPalabra(x, ctx)).slice(0, 32));
    for (const x of lista) { const m = revisarPalabra(x, "arg", "for", ctx); if (m) return m; }
    return null;
  }
  if (ws[0].w === "case") return null;
  // Asignaciones delante (también export X=…).
  let i = 0;
  const asignar = (w: string): string | null => {
    const a = /^([A-Za-z_]\w*)\+?=(.*)$/.exec(w);
    if (!a) return null;
    ctx.vars.set(a[1], expandirPalabra(a[2], ctx));
    return revisarPalabra(a[2], "arg", "=", ctx);
  };
  while (i < ws.length && /^[A-Za-z_]\w*\+?=/.test(ws[i].w) && !ws[i].redir) { const m = asignar(ws[i].w); if (m) return m; i++; }
  // Envoltorios: la orden de verdad viene después (pero todas las palabras se revisan igual).
  let j = i;
  let cdEnv: string | null = null;
  while (j < ws.length && ENVOLTORIOS.has(basename(ws[j].w))) {
    const env = basename(ws[j].w);
    j++;
    while (j < ws.length && (ws[j].w.startsWith("-") || /^[A-Za-z_]\w*=/.test(ws[j].w) || /^\d+[smhd]?$/.test(ws[j].w))) {
      if ((env === "env" && (ws[j].w === "-C" || ws[j].w === "--chdir")) && ws[j + 1]) cdEnv = ws[++j].w;
      else if (env === "env" && ws[j].w.startsWith("--chdir=")) cdEnv = ws[j].w.slice(8);
      else if (/^-(u|C|n|p|g|c|s|k|-signal)$/.test(ws[j].w) && ws[j + 1]) j++;
      else if (/^[A-Za-z_]\w*=/.test(ws[j].w)) { const m = asignar(ws[j].w); if (m) return m; }
      j++;
    }
  }
  if (cdEnv) { const m = cambiarCarpeta(cdEnv, ctx); if (m) return m; }
  if (j >= ws.length) {
    for (const x of ws.slice(i)) { const m = revisarPalabra(x.w, x.redir ? "redir" : "arg", "", ctx); if (m) return m; }
    return null;
  }
  const progPalabra = ws[j].w;
  const prog = basename(progPalabra);
  const args = ws.slice(j + 1);
  const argsW = args.filter((a) => !a.redir).map((a) => a.w);
  // Las palabras de los envoltorios (y el programa mismo, por si es una ruta de una zona).
  for (const x of ws.slice(i, j + 1)) { const m = revisarPalabra(x.w, x.redir ? "redir" : "arg", "", ctx); if (m) return m; }
  if (prog === "cd" || prog === "pushd") {
    const destino = argsW.find((a) => !/^-[LPe@]+$/.test(a)) ?? "~";
    return destino === "-" ? null : cambiarCarpeta(destino, ctx);
  }
  if (prog === "read" || prog === "mapfile" || prog === "readarray") {
    const nombres = argsW.filter((a) => /^[A-Za-z_]\w*$/.test(a));
    const herestring = /<<<\s*(\S+)/.exec(segs[k].texto)?.[1];
    const valor = herestring ? expandirPalabra(herestring, ctx) : [segs[k].tuberia !== null ? claseTuberia(segs, k, ctx) : ANY];
    for (const n of nombres) ctx.vars.set(n, valor);
    return null;
  }
  if (prog === "export" || prog === "declare" || prog === "local" || prog === "typeset" || prog === "readonly") {
    for (const a of argsW) { const m = asignar(a); if (m) return m; }
    return null;
  }
  if (prog === "printf" && argsW[0] === "-v" && argsW[1]) ctx.vars.set(argsW[1], [ANY]);
  const parar = paraOMata(prog, argsW, ctx);
  if (parar) return parar;
  // xargs y parallel: lo que corren recibe rutas por la entrada.
  if (prog === "xargs" || prog === "parallel") {
    let n = 0, archivo = false, reemplazo: string | null = null;
    while (n < argsW.length && argsW[n].startsWith("-")) {
      const o = argsW[n];
      if (/^(-a|--arg-file)$/.test(o) || o.startsWith("--arg-file=") || /^-a./.test(o)) archivo = true;
      if (o === "-I" || o === "-i" || o === "--replace") reemplazo = argsW[n + 1] ?? "{}";
      if (/^-(a|I|n|P|d|L|s|E|l)$/.test(o) || o === "--replace" || o === "--arg-file" || o === "--delimiter" || o === "--max-args" || o === "--max-procs") n++;
      n++;
    }
    const sub = argsW.slice(n);
    if (prog === "parallel" && sub.includes(":::")) return null;
    if (!sub.length || SIN_ARCHIVOS.has(basename(sub[0]))) return null;
    const entrada = archivo ? ANY : segs[k].tuberia !== null ? claseTuberia(segs, k, ctx) : ANY;
    if (entrada === ANY) return `${MOTIVO_ENTRADA} con ${prog}`;
    if (reemplazo) for (const a of sub) if (a.includes(reemplazo)) { const m = revisarPalabra(a.split(reemplazo).join(SEG), "arg", basename(sub[0]), ctx); if (m) return m; }
    if (recorre(basename(sub[0]), sub.slice(1)) && entrada !== SEG) return `${MOTIVO_ENTRADA} con ${prog}`;
    return null;
  }
  const rec = recorre(prog, argsW);
  // mv, cp y ln: lo que se mueve o se enlaza (las fuentes) cuenta con lo que tiene adentro; el destino, solo si es una zona.
  let fuentes: Set<string> | null = null;
  if (prog === "mv" || prog === "cp" || prog === "ln") {
    const pos = argsW.filter((a) => !a.startsWith("-"));
    const t = argsW.findIndex((a) => a === "-t" || a === "--target-directory");
    fuentes = new Set(t >= 0 ? pos.filter((a) => a !== argsW[t + 1]) : pos.length > 1 ? pos.slice(0, -1) : pos);
  }
  for (const a of args) {
    const rol = a.redir ? "redir" : rec && (!fuentes || fuentes.has(a.w)) ? "recorre" : "arg";
    const m = revisarPalabra(a.w, rol, prog, ctx);
    if (m) return m;
  }
  if (rec && recorreLaCarpeta(prog, argsW)) for (const c of ctx.cwds) { const m = revisarAbsoluta(c, "recorre", prog, ctx, c); if (m) return m; }
  return null;
}

/** cd: la carpeta nueva se suma a las posibles (la vieja queda, por si el cd falla); entrar a una zona pregunta. */
function cambiarCarpeta(destino: string, ctx: Ctx): string | null {
  const nuevas: string[] = [];
  for (const e of expandirPalabra(destino, ctx)) {
    if (e.includes(ANY)) return `entra a una carpeta que se arma al vuelo (${destino})`;
    for (const base of e.startsWith("/") || e.startsWith(SEG) ? [""] : ctx.cwds) {
      const abs = base ? `${base}/${e}` : e;
      const m = revisarAbsoluta(abs, "cd", "cd", ctx, destino);
      if (m) return m;
      if (abs.startsWith(SEG)) { nuevas.push(abs); continue; }
      for (const f of formas(abs)) {
        if (tieneComodin(f)) {
          const reales = expandirDeVerdad(f, ctx.cuenta);
          if (reales === "demasiado") return `entra a una carpeta con un comodín que abarca demasiado (${destino})`;
          nuevas.push(...(reales.length ? reales : [f]));
        } else nuevas.push(f);
      }
    }
  }
  ctx.cwds = [...new Set([...ctx.cwds, ...nuevas])].slice(0, 16);
  return null;
}

/** ¿De dónde salen las líneas que llegan por la tubería? SEG si salen de listar carpetas que no son ni contienen zonas
 *  (o de filtrar eso); ANY en otro caso (el contenido de un archivo, otra orden). */
function claseTuberia(segs: Seg[], k: number, ctx: Ctx): string {
  for (let p = segs[k].tuberia; p !== null; p = segs[p].tuberia) {
    const ws = palabrasDe(segs[p].texto).filter((x) => !x.redir).map((x) => x.w);
    let j = 0;
    while (j < ws.length && (ENVOLTORIOS.has(basename(ws[j])) || /^[A-Za-z_]\w*=/.test(ws[j]))) j++;
    const prog = basename(ws[j] ?? ""), args = ws.slice(j + 1), pos = args.filter((a) => !a.startsWith("-"));
    if (["head", "tail", "sort", "uniq", "cut", "wc", "tee", "nl"].includes(prog) || (prog === "cat" && !pos.length)
      || (/^[ef]?grep$|^rg$/.test(prog) && pos.length <= 1 && !args.some((a) => /^-[a-zA-Z]*[rR]/.test(a)))) continue;
    if (prog === "echo" || prog === "printf" || prog === "seq") return SEG;
    if (["ls", "find", "fd", "fdfind"].includes(prog) || (prog === "git" && /^(ls-files|diff|status)$/.test(args[0] ?? "")) || (/^[ef]?grep$|^rg$/.test(prog) && args.some((a) => /^-[a-zA-Z]*[lL]|^--files/.test(a)))) {
      const lugares = prog === "find" ? args.slice(0, Math.max(0, args.findIndex((a) => a.startsWith("-") || a === "(" || a === "!"))).concat(args.every((a) => !a.startsWith("-")) ? args : [])
        : prog === "git" ? [] : /grep|rg/.test(prog) ? pos.slice(1) : pos;
      const donde = lugares.length ? lugares : ["."];
      for (const l of donde) if (revisarPalabra(l, "recorre", prog, ctx)) return ANY;
      return SEG;
    }
    return ANY;
  }
  return ANY;
}

/** Una palabra en su rol: arg (un archivo), recorre (una carpeta que se recorre entera), redir o cd. */
function revisarPalabra(w: string, rol: "arg" | "recorre" | "redir" | "cd", prog: string, ctx: Ctx): string | null {
  for (const e of expandirPalabra(w, ctx)) {
    for (const p of pedazos(e)) {
      if (p.includes("var/lib/nexos") || p.includes(".local/state/nexos")) {
        // Nombrar la raíz del núcleo o el estado del panel: solo pasa una ruta entera, sin comodines ni variables, al cerebro.
        const abs = p.startsWith("/") ? p : `${ctx.cwds[0]}/${p}`;
        const permitida = esLiteral(p) && p.startsWith("/") && !p.split("/").includes("..")
          && formas(abs).every((f) => ctx.zonas.every((z) => { const r = relacion(f, z); return !r || r.tipo === "encima"; }));
        if (!permitida) return revisarAbsoluta(abs, rol, prog, ctx, p) ?? MOTIVO_NUCLEO;
      }
      const absolutas = p.startsWith("/") || p.startsWith(ANY) || p.startsWith(SEG) ? [p] : ctx.cwds.map((c) => `${c}/${p}`);
      for (const abs of absolutas) {
        const m = revisarAbsoluta(abs, rol, prog, ctx, p);
        if (m) return m;
      }
    }
  }
  return null;
}

/** El corazón: una ruta absoluta (con comodines, ANY o SEG) contra las zonas. */
function revisarAbsoluta(abs: string, rol: "arg" | "recorre" | "redir" | "cd", prog: string, ctx: Ctx, original: string): string | null {
  if (abs.startsWith(SEG)) return abs.includes("..") ? revisarAbsoluta(ANY + abs.slice(abs.indexOf("..") + 2), rol, prog, ctx, original) : null;
  const p = abs.replace(/\/{2,}/g, "/");
  // /proc/<pid>/fd, cwd, root, environ, mem: los archivos abiertos o la carpeta de otro proceso (el vigía, el panel).
  if (/^\/proc\/[^/]+\/(fd|fdinfo|cwd|root|environ|mem|map_files|maps|exe)(\/|$)/.test(p) && !/^\/proc\/self\/(maps|exe)$/.test(p)) return MOTIVO_PROC;
  const lista = p.startsWith(ANY) ? [p] : formas(p);
  const alVuelo = `${MOTIVO_AL_VUELO}: ${original.replace(/[\u0001\u0002]/g, "…")}`;
  for (const f of lista) {
    const rels = f.startsWith(ANY) ? [{ tipo: "quizas" as const, zona: ctx.zonas[0], resto: f.slice(1).split("/").filter(Boolean) }]
      : ctx.zonas.map((z) => relacion(f, z)).filter((r): r is Relacion => !!r);
    const dentro = rels.find((r) => r.tipo === "dentro");
    if (dentro) return dentro.zona.motivo;
    const encima = rels.find((r) => r.tipo === "encima");
    if (encima && rol === "recorre") return `${encima.zona.motivo}: recorre una carpeta que la contiene`;
    // Una parte que no se sabe: si después viene algo propio de una zona, pregunta; si la ruta termina ahí (es toda al
    // vuelo), pregunta cuando la orden abre archivos.
    for (const r of rels.filter((x) => x.tipo === "quizas")) {
      const resto = (r.resto ?? []).filter((x) => x !== "*" || r.resto!.length === 1);
      if (!resto.length || resto.some((x) => x.includes(ANY))) {
        if (rol === "redir" || rol === "cd" || rol === "recorre" || !SIN_ARCHIVOS.has(prog)) return alVuelo;
        continue;
      }
      if (resto.some((x) => ctx.dist.some((d) => regexDe(x).test(d)))) return alVuelo;
    }
    // Los comodines de verdad: adónde llevan (un enlace en el medio puede llevar a una zona).
    if (tieneComodin(f) && !f.includes(ANY)) {
      const reales = expandirDeVerdad(f, ctx.cuenta);
      if (reales === "demasiado") return `usa un comodín que abarca demasiadas rutas para revisarlas (${original})`;
      for (const x of reales) for (const z of ctx.zonas) {
        const r = relacion(x, z);
        if (r?.tipo === "dentro" || (r?.tipo === "encima" && rol === "recorre")) return r.zona.motivo;
      }
    }
  }
  return null;
}

/** pkill, pgrep, killall, pidof, kill y systemctl contra el panel o el vigía, también con comodines o expresiones. */
function paraOMata(prog: string, args: string[], ctx: Ctx): string | null {
  const pos = args.filter((a) => !a.startsWith("-"));
  if (prog === "pkill" || prog === "pgrep" || prog === "killall" || prog === "pidof") {
    for (const a of pos) {
      const valores = expandirPalabra(a, ctx);
      for (const v of valores) {
        if (v.includes(ANY)) return MOTIVO_PARAR;
        let re: RegExp;
        try { re = new RegExp(v); } catch { return MOTIVO_PARAR; }
        if (PROCESOS.some((p) => re.test(p) || regexDe(v).test(p))) return MOTIVO_PARAR;
      }
    }
    return null;
  }
  if (prog === "kill") {
    for (const a of pos) {
      if (!/^\d+$/.test(a)) continue;
      try { if (/nexos-(panel|vigia|oido|gestos)|servidor\/main\.ts/.test(readFileSync(`/proc/${a}/cmdline`, "latin1").replace(/\0/g, " "))) return MOTIVO_PARAR; } catch { /* no existe o no es Linux */ }
    }
    return null;
  }
  if (prog === "loginctl" && /^(terminate|kill)-(user|session)$/.test(pos[0] ?? "")) return MOTIVO_PARAR;
  if (prog === "systemctl") {
    const verbo = pos[0] ?? "";
    if (/^(exit|halt|poweroff|reboot|kexec|switch-root|daemon-reexec|isolate|soft-reboot)$/.test(verbo) && args.includes("--user")) return MOTIVO_PARAR;
    if (!/^(stop|restart|kill|disable|mask|reload|try-restart|reload-or-restart|try-reload-or-restart|revert|edit|set-property|freeze|clean)$/.test(verbo)) return null;
    for (const u of pos.slice(1)) {
      for (const v of expandirPalabra(u, ctx)) {
        if (v.includes(ANY)) return MOTIVO_PARAR;
        if (UNIDADES.some((x) => regexDe(v).test(x))) return MOTIVO_PARAR;
      }
    }
  }
  return null;
}

/** ¿La orden nombra el vigía (su unidad o su proceso), también con un comodín (nexos-vig*)? */
export function nombraVigia(n: string): boolean {
  for (const w of n.replace(/["'\\]/g, "").split(/[\s;&|()<>=:,]+/)) {
    if (!w) continue;
    if (/(^|\/)nexos-vigia(\.service|\.py)?$|^nexos-vigia\b/.test(w)) return true;
    // Con al menos tres letras propias (un * solo, como en `ls *`, no nombra nada).
    if (/[*?[{]/.test(w) && expandirLlaves(w.replace(/^.*\//, "")).some((x) => x.replace(/\[[^\]]*\]|[*?{},]/g, "").length >= 3
      && ["nexos-vigia", "nexos-vigia.service"].some((u) => regexDe(x).test(u)))) return true;
  }
  return false;
}

/** Para las herramientas de archivos de Claude y Codex (sin el flake, que se lee): ¿la ruta (con comodines, o un patrón de Glob con
 *  **) es una zona o está adentro? `recorre`: también una carpeta que la contiene (Grep, Glob, LS). */
export function rutaProtegida(ruta: string, casa: string, cwd: string, recorreCarpeta = false): string | null {
  // Leer el flake desde las herramientas de archivos se puede; escribirlo lo frena decidirFreno aparte.
  const zonas = zonasDe(casa).filter((z) => z.motivo !== MOTIVO_FLAKE);
  const ctx: Ctx = { casa, cwds: [cwd], vars: new Map(), zonas, dist: distintivos(zonas, casa), prof: 0, cuenta: { n: 0 } };
  const r = ruta.trim().replace(/^["']|["']$/g, "").split("/").map((s) => (s === "**" ? ANY : s)).join("/");
  return conMemo(() => revisarPalabra(r, recorreCarpeta ? "recorre" : "arg", "", ctx));
}
