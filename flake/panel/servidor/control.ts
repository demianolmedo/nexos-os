// Control total de la máquina (docs/control-total-spec.md): direcciones, lo que suena (MPRIS), qué hay abierto o
// corriendo, y los frenos de "comando". Cada resultado empieza con HECHO: o NO SE PUDO: seguido del dato comprobado.
import { readFileSync, writeFileSync, readdirSync, existsSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { join, resolve, dirname, basename } from "node:path";
import { homedir, userInfo, freemem, totalmem } from "node:os";
import { correr, esperar, normalizar } from "./util.ts";
import { rutas } from "./config.ts";
import { claseDeProceso, filasWmctrl, CLASE_NAVEGADOR } from "./navegador-puente.ts";
import * as nav from "./navegador.ts";
import { tituloSeguro } from "./datos.ts";
import { CREDENCIALES, NOMBRES_DEL_NUCLEO, MOTIVO_BITACORA, nombraVigia, revisarRutas, rutaProtegida, carpetaFlake } from "./zonas.ts";

export const HECHO = "HECHO: ";
export const NO_SE_PUDO = "NO SE PUDO: ";

/** El texto de un resultado: la primera línea es el dato comprobado (la que usa la isla para "Comprobado"). */
export function resultado(ok: boolean, resumen: string, detalle = ""): { ok: boolean; texto: string } {
  return { ok, texto: `${ok ? HECHO : NO_SE_PUDO}${resumen.trim()}${detalle ? `\n${detalle.trim()}` : ""}` };
}

async function x(cmd: string, args: string[], ms = 5000): Promise<string> {
  const r = await correr(cmd, args, { timeoutMs: ms, env: { ...process.env, DISPLAY: process.env.DISPLAY ?? ":0" } });
  return r.codigo === 0 ? r.salida.trim() : "";
}

// ---------- Direcciones y sitios ----------

const SITIOS: Record<string, string> = {
  youtube: "https://www.youtube.com", "youtube music": "https://music.youtube.com", gmail: "https://mail.google.com",
  google: "https://www.google.com", "google maps": "https://www.google.com/maps", maps: "https://www.google.com/maps",
  "google drive": "https://drive.google.com", drive: "https://drive.google.com", "google docs": "https://docs.google.com",
  facebook: "https://www.facebook.com", instagram: "https://www.instagram.com", whatsapp: "https://web.whatsapp.com",
  "whatsapp web": "https://web.whatsapp.com", x: "https://x.com", twitter: "https://x.com", linkedin: "https://www.linkedin.com",
  github: "https://github.com", netflix: "https://www.netflix.com", spotify: "https://open.spotify.com",
  wikipedia: "https://es.wikipedia.org", chatgpt: "https://chatgpt.com", claude: "https://claude.ai", gemini: "https://gemini.google.com",
  amazon: "https://www.amazon.com", "mercado libre": "https://www.mercadolibre.com", mercadolibre: "https://www.mercadolibre.com",
  outlook: "https://outlook.live.com", hotmail: "https://outlook.live.com", tiktok: "https://www.tiktok.com", twitch: "https://www.twitch.tv",
  reddit: "https://www.reddit.com", telegram: "https://web.telegram.org", "google calendar": "https://calendar.google.com",
  calendario: "https://calendar.google.com", "google translate": "https://translate.google.com", traductor: "https://translate.google.com",
};

/** Convierte lo que dijo la persona en una dirección: una URL, un dominio o un sitio conocido. Si no, null. */
export function resolverUrl(texto: string): string | null {
  let t = texto.trim().replace(/^["'«]|["'»]$/g, "");
  if (/^https?:\/\/\S+$/i.test(t)) return t;
  // "Nota.docx" o "foto.png" son archivos, no dominios (equipo de prueba, 10-dic).
  if (/\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf|pdf|txt|csv|png|jpe?g|webp|gif|svg|blend|xcf|mp3|mp4|mkv|zip)$/i.test(t)) return null;
  if (/^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(t) && !/\s/.test(t)) return `https://${t}`;
  t = normalizar(t).replace(/^(el|la|los|las|un|una)\s+/, "").replace(/^(sitio|pagina|web|la web) (de )?/, "").replace(/\s+/g, " ").trim();
  if (SITIOS[t]) return SITIOS[t];
  const sinPunto = t.replace(/\s*(\.com|punto com)$/, "");
  return SITIOS[sinPunto] ?? null;
}

export function esSitioConocido(texto: string): boolean {
  return resolverUrl(texto) !== null;
}

export function urlDeBusqueda(texto: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(texto.trim())}`;
}

/** Abre una dirección en el navegador de NexOS y comprueba la pestaña; si no está, con el navegador del sistema. */
export async function abrirUrl(destino: string, opciones: { busqueda?: boolean; nueva?: boolean } = {}): Promise<{ ok: boolean; texto: string }> {
  const url = opciones.busqueda ? urlDeBusqueda(destino) : resolverUrl(destino);
  if (!url) return resultado(false, `«${destino}» no es una dirección ni un sitio conocido.`, "Pasa una dirección (por ejemplo youtube.com) o usa busqueda para buscarlo.");
  if (existsSync("/run/current-system/sw/bin/nexos-navegador") || process.env.NEXOS_NAVEGADOR_PRUEBA) {
    const r = await nav.abrir(url, opciones.nueva !== false);
    if (r.ok && r.normal) {
      // Un inicio de sesión: Chromium normal. Se comprueba por la ventana nueva (no hay tubería para mirar la pestaña).
      for (let i = 0; i < 20; i++) {
        await esperar(500);
        const v = (await ventanas().catch(() => [])).find((w) => /chromium/i.test(w.clase) && !w.clase.endsWith(`.${CLASE_NAVEGADOR}`));
        if (v) return resultado(true, `abrí ${nav.sitioDe(url)} para iniciar sesión en una ventana normal de Chromium: «${v.titulo}».`, "Los inicios de sesión no pasan por el navegador que maneja el agente.");
      }
      return resultado(false, `pedí abrir ${nav.sitioDe(url)} en Chromium normal pero no vi la ventana en 10 s.`);
    }
    if (r.ok && r.pestaña) return resultado(true, `abrí ${nav.sitioDe(r.pestaña.url)} en el navegador de NexOS: «${tituloSeguro(r.pestaña.titulo)}».`, `Pestaña ${r.pestaña.n}: ${tituloSeguro(r.pestaña.url, 200)}`);
    return resultado(false, `no pude abrir ${nav.sitioDe(url)}: ${r.error ?? "sin detalle"}.`);
  }
  // Sin el navegador de NexOS: xdg-open, y se comprueba por la ventana del navegador que cambió de título.
  const antes = await x("wmctrl", ["-l"]);
  await correr("xdg-open", [url], { timeoutMs: 10_000 });
  for (let i = 0; i < 20; i++) {
    await esperar(500);
    const ahora = await x("wmctrl", ["-l"]);
    const nueva = ahora.split("\n").find((l) => !antes.includes(l) && /firefox|chrom|browser|navegador/i.test(l));
    if (nueva) return resultado(true, `abrí ${nav.sitioDe(url)}; el navegador muestra «${nueva.split(/\s+/).slice(3).join(" ")}».`);
  }
  return resultado(false, `pedí abrir ${url} pero no vi cambiar ninguna ventana del navegador en 10 s.`);
}

// ---------- Lo que suena (MPRIS con playerctl) ----------

export type Reproductor = { id: string; app: string; estado: string; titulo: string; artista: string };

const ULTIMO = () => join(rutas.runtime, "medios-ultimo");
const OIDO_PAUSADOS = () => join(rutas.runtime, "oido-pausados.json");

/** De quién es un reproductor: el navegador de NexOS, Firefox, la isla (se excluye) u otra app. */
export function appDeReproductor(id: string, clase = (pid: number) => claseDeProceso(pid)): string | null {
  const m = /^chromium\.instance(\d+)$/.exec(id);
  if (m) {
    const c = clase(Number(m[1]));
    if (c === "nexos-panel") return null; // la isla (su voz) no es "lo que suena"
    return c === CLASE_NAVEGADOR ? "navegador de NexOS" : "Chromium";
  }
  if (/^firefox/i.test(id)) return "Firefox";
  if (/^playerctld$/.test(id)) return null;
  const n = id.split(".")[0];
  return n.charAt(0).toUpperCase() + n.slice(1);
}

export async function reproductores(): Promise<Reproductor[]> {
  const ids = (await x("playerctl", ["-l"])).split("\n").map((s) => s.trim()).filter(Boolean);
  const lista: Reproductor[] = [];
  await Promise.all(ids.map(async (id) => {
    const app = appDeReproductor(id);
    if (!app) return;
    const estado = await x("playerctl", ["-p", id, "status"]);
    if (!estado) return;
    const meta = await x("playerctl", ["-p", id, "metadata", "--format", "{{artist}}\t{{title}}"]);
    const [artista = "", titulo = ""] = meta.split("\t");
    lista.push({ id, app, estado, titulo: titulo.trim(), artista: artista.trim() });
  }));
  // El navegador de NexOS primero, después los demás por nombre (orden estable).
  return lista.sort((a, b) => Number(b.app === "navegador de NexOS") - Number(a.app === "navegador de NexOS") || a.id.localeCompare(b.id));
}

export function describir(r: Reproductor): string {
  // El título y el artista los pone el sitio (por ejemplo YouTube): una línea corta, sin delimitadores (auditoría A2).
  const titulo = tituloSeguro(r.titulo), artista = tituloSeguro(r.artista, 60);
  const que = titulo ? `«${titulo}»${artista && !titulo.toLowerCase().includes(artista.toLowerCase()) ? ` de ${artista}` : ""}` : "algo sin título";
  return `${que} en ${r.app}`;
}

async function esperarEstado(id: string, quiero: string, ms = 3000): Promise<string> {
  let e = "";
  for (let t = 0; t <= ms; t += 250) {
    e = await x("playerctl", ["-p", id, "status"]);
    if (e === quiero) return e;
    await esperar(250);
  }
  return e;
}

function recordar(id: string): void {
  try { writeFileSync(ULTIMO(), id); } catch { /* sin runtime */ }
}

/** Los reproductores que la escucha "Hola Nexo" acaba de pausar (para que "pausa" dicho por voz cuente). */
function pausadosPorElOido(): string[] {
  try {
    const d = JSON.parse(readFileSync(OIDO_PAUSADOS(), "utf8")) as { t: number; reproductores: string[] };
    return Date.now() / 1000 - d.t < 60 ? d.reproductores : [];
  } catch { return []; }
}

export async function medios(accion: string, texto = "", alPaso?: (l: string) => void): Promise<{ ok: boolean; texto: string }> {
  const a = normalizar(accion).trim();
  if (a === "poner" || a === "buscar") return poner(texto, alPaso);
  const lista = await reproductores();
  const sonando = lista.filter((r) => r.estado === "Playing");
  if (a === "estado" || a === "que_suena" || a === "") {
    if (sonando.length) return resultado(true, `suena ${sonando.map(describir).join(" y ")}.`, lista.filter((r) => r.estado !== "Playing").map((r) => `En pausa: ${describir(r)}`).join("\n"));
    if (lista.length) return resultado(true, `no suena nada. En pausa: ${lista.map(describir).join("; ")}.`);
    return resultado(true, "no suena nada y no hay ningún reproductor abierto.");
  }
  if (a === "pausar" || a === "pausa" || a === "parar") {
    if (!sonando.length) {
      // Dicho por voz: la escucha ya lo pausó al oír "Nexo" y no lo va a reanudar.
      const oido = pausadosPorElOido();
      const pausados = lista.filter((r) => r.estado === "Paused" && oido.includes(r.id));
      if (pausados.length) { recordar(pausados[0].id); return resultado(true, `quedó en pausa ${pausados.map(describir).join(" y ")}.`); }
      return resultado(false, "no hay nada sonando para pausar.");
    }
    const hechos: string[] = [], fallos: string[] = [];
    for (const r of sonando) {
      await x("playerctl", ["-p", r.id, "pause"]);
      ((await esperarEstado(r.id, "Paused")) === "Paused" ? hechos : fallos).push(describir(r));
    }
    if (hechos.length) recordar(sonando[0].id);
    return fallos.length
      ? resultado(false, `no se pausó ${fallos.join(" y ")}${hechos.length ? `; sí se pausó ${hechos.join(" y ")}` : ""}.`)
      : resultado(true, `pausé ${hechos.join(" y ")}.`);
  }
  if (a === "reproducir" || a === "seguir" || a === "play") {
    if (sonando.length) return resultado(true, `ya suena ${sonando.map(describir).join(" y ")}.`);
    let ultimo = "";
    try { ultimo = readFileSync(ULTIMO(), "utf8").trim(); } catch { /* nada guardado */ }
    const r = lista.find((p) => p.id === ultimo && p.estado === "Paused") ?? lista.find((p) => p.estado === "Paused") ?? lista[0];
    if (!r) return resultado(false, "no hay nada para reproducir: no hay ningún reproductor abierto.");
    await x("playerctl", ["-p", r.id, "play"]);
    const e = await esperarEstado(r.id, "Playing");
    if (e !== "Playing") return resultado(false, `le pedí reproducir a ${r.app} pero sigue en «${e || "sin estado"}».`);
    const ahora = (await reproductores()).find((p) => p.id === r.id) ?? r;
    return resultado(true, `suena ${describir(ahora)}.`);
  }
  if (a === "siguiente" || a === "anterior") {
    const r = sonando[0] ?? lista.find((p) => p.estado === "Paused");
    if (!r) return resultado(false, "no hay nada sonando.");
    await x("playerctl", ["-p", r.id, a === "siguiente" ? "next" : "previous"]);
    for (let i = 0; i < 16; i++) {
      await esperar(250);
      const ahora = (await reproductores()).find((p) => p.id === r.id);
      if (ahora && ahora.titulo && ahora.titulo !== r.titulo) return resultado(true, `ahora suena ${describir(ahora)}.`);
    }
    return resultado(false, `${r.app} no cambió de tema (sigue «${r.titulo}»): ese reproductor no tiene ${a}.`);
  }
  return resultado(false, `acción de medios desconocida: ${accion}. Usa estado, reproducir, pausar, siguiente, anterior o poner.`);
}

/** La frase de "pon …": sin anuncio, el título de MPRIS es el del video (la página puede tardar en cambiar el suyo). Con
 *  un anuncio que sigue (no se salta de fábrica), MPRIS dice el del anuncio: se nombra el video de la página y se dice
 *  que primero va el anuncio. */
export function fraseDePuesto(r: { titulo?: string; anuncio?: boolean }, mpris?: { titulo: string }): string {
  const titulo = tituloSeguro(!r.anuncio && mpris?.titulo && mpris.titulo !== "YouTube" ? mpris.titulo : r.titulo ?? "");
  return r.anuncio ? `suena un anuncio de YouTube; después sigue «${titulo}».` : `suena «${titulo}» en YouTube.`;
}

/** "Pon <algo> en YouTube": busca, clic en el primer video y comprueba por la página y por MPRIS que suena. */
export async function poner(texto: string, alPaso?: (l: string) => void): Promise<{ ok: boolean; texto: string }> {
  const q = texto.trim();
  if (!q) return resultado(false, "falta qué poner.");
  const r = await nav.ponerEnYoutube(q, alPaso);
  if (!r.ok) return resultado(false, `${r.error}.`);
  // Comprobación aparte de la página: el reproductor del navegador por MPRIS.
  let mpris: Reproductor | undefined;
  for (let i = 0; i < 12 && !mpris; i++) {
    mpris = (await reproductores()).find((p) => p.app === "navegador de NexOS" && p.estado === "Playing");
    if (!mpris) await esperar(250);
  }
  // Lo que sonaba antes (otra pestaña, otra app) se pausa: no quedan dos cosas sonando. Solo si se identificó el nuevo
  // por MPRIS (si no, se podría pausar justo lo que se acaba de poner).
  const otros = mpris ? (await reproductores()).filter((p) => p.estado === "Playing" && p.id !== mpris!.id) : [];
  for (const o of otros) await x("playerctl", ["-p", o.id, "pause"]);
  if (mpris) recordar(mpris.id);
  const frase = fraseDePuesto(r, mpris);
  return resultado(true, frase,
    `Reproductor del sistema: ${mpris ? `${mpris.estado}, «${mpris.titulo}»` : "todavía no aparece en MPRIS"}.${otros.length ? ` Pausé lo que sonaba antes: ${otros.map(describir).join(", ")}.` : ""}`);
}

// ---------- ¿Qué hay abierto? ----------

export type Ventana = { id: string; app: string; clase: string; pid: number; titulo: string; activa: boolean; minimizada: boolean };

const NOMBRES_CLASE: Record<string, string> = {
  firefox: "Firefox", [CLASE_NAVEGADOR]: "Navegador de NexOS", chromium: "Chromium", "chromium-browser": "Chromium",
  "xfce4-terminal": "Terminal", thunar: "Archivos", mousepad: "Editor de texto", "org.gnome.calculator": "Calculadora",
  "gnome-calculator": "Calculadora", "xfce4-settings-manager": "Ajustes", vlc: "VLC", code: "VS Code", pavucontrol: "Sonido",
  ristretto: "Visor de imágenes", "xfce4-taskmanager": "Administrador de tareas", gimp: "GIMP", libreoffice: "LibreOffice",
};

function appDeClase(clase: string, titulo: string): string {
  const punto = clase.lastIndexOf(".");
  const inst = punto >= 0 ? clase.slice(0, punto) : clase, cl = punto >= 0 ? clase.slice(punto + 1) : "";
  if (cl === "nexos-panel" && inst.includes("__")) return "Agentes";
  const k = cl.toLowerCase();
  if (NOMBRES_CLASE[k]) return NOMBRES_CLASE[k];
  if (NOMBRES_CLASE[inst.toLowerCase()]) return NOMBRES_CLASE[inst.toLowerCase()];
  return cl ? cl.charAt(0).toUpperCase() + cl.slice(1) : titulo.split(" - ").pop() ?? "app";
}

export async function ventanas(): Promise<Ventana[]> {
  const [lista, activaHex] = await Promise.all([x("wmctrl", ["-lpx"]), x("xprop", ["-root", "_NET_ACTIVE_WINDOW"])]);
  const activa = /0x[0-9a-f]+/i.exec(activaHex)?.[0];
  const res: Ventana[] = [];
  for (const { id, escritorio, pid, clase, titulo } of filasWmctrl(lista, true)) {
    if (escritorio === "-1" || /^(xfdesktop|xfce4-panel|wrapper-2\.0)\./i.test(clase)) continue;
    if (/\.nexos-panel$/.test(clase) && !clase.split(".")[0].includes("__")) continue; // la isla
    res.push({ id, clase, pid, titulo, app: appDeClase(clase, titulo), activa: !!activa && parseInt(id, 16) === parseInt(activa, 16), minimizada: false });
  }
  await Promise.all(res.map(async (v) => { v.minimizada = (await x("xprop", ["-id", v.id, "_NET_WM_STATE"], 2000)).includes("_NET_WM_STATE_HIDDEN"); }));
  return res;
}

// Pestañas de Firefox (solo lectura): el archivo de sesión que Firefox guarda cada 15 s, comprimido con LZ4 ("mozLz40").
export function lz4Bloque(entrada: Buffer, tamaño: number): Buffer {
  const salida = Buffer.alloc(tamaño);
  let i = 0, o = 0;
  while (i < entrada.length) {
    const ficha = entrada[i++];
    let lit = ficha >> 4;
    if (lit === 15) { let b; do { b = entrada[i++]; lit += b; } while (b === 255); }
    entrada.copy(salida, o, i, i + lit);
    i += lit; o += lit;
    if (i >= entrada.length) break;
    const off = entrada[i] | (entrada[i + 1] << 8);
    i += 2;
    let len = ficha & 15;
    if (len === 15) { let b; do { b = entrada[i++]; len += b; } while (b === 255); }
    len += 4;
    for (let k = 0; k < len; k++) salida[o + k] = salida[o - off + k];
    o += len;
  }
  return salida.subarray(0, o);
}

export function leerMozLz4(ruta: string): unknown {
  const b = readFileSync(ruta);
  if (b.subarray(0, 8).toString("latin1") !== "mozLz40\0") throw new Error("no es mozLz4");
  return JSON.parse(lz4Bloque(b.subarray(12), b.readUInt32LE(8)).toString("utf8"));
}

export function pestañasFirefox(): Array<{ titulo: string; url: string; alFrente: boolean }> {
  const bases = [join(homedir(), ".config/mozilla/firefox"), join(homedir(), ".mozilla/firefox")];
  for (const base of bases) {
    let perfiles: string[] = [];
    try { perfiles = readdirSync(base).map((p) => join(base, p, "sessionstore-backups", "recovery.jsonlz4")).filter(existsSync); } catch { continue; }
    perfiles.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
    if (!perfiles.length) continue;
    try {
      const s = leerMozLz4(perfiles[0]) as { windows?: Array<{ tabs?: Array<{ entries?: Array<{ url: string; title?: string }>; index?: number }>; selected?: number; isPrivate?: boolean }> };
      const res: Array<{ titulo: string; url: string; alFrente: boolean }> = [];
      for (const w of s.windows ?? []) {
        if (w.isPrivate) continue;
        (w.tabs ?? []).forEach((t, i) => {
          const e = t.entries?.[(t.index ?? 1) - 1] ?? t.entries?.at(-1);
          if (e) res.push({ titulo: e.title || e.url, url: e.url, alFrente: (w.selected ?? 1) - 1 === i });
        });
      }
      return res;
    } catch { return []; }
  }
  return [];
}

const SERVICIOS_AMIGABLES: Record<string, string> = {
  "nexos-panel": "panel de NexOS", "nexos-oido": "escucha \"Hola Nexo\"", "nexos-gestos": "gestos con la cámara",
  "nexos-agentes-servicio": "app de agentes", "nexos-picom": "vidrio del escritorio", "nexos-novnc-hoy": "acceso remoto noVNC",
};
const SERVICIOS_DE_BASE = /^(dbus|pipewire|pipewire-pulse|wireplumber|at-spi|xfconfd|gvfs|gpg-agent|ssh-agent|obex|dconf|xdg-|evolution|tracker|filter-chain|app-|nexos-app-|nexos-navegador-|nexos-sonido-|nexos-agentes-\d|nexos-picom|run-|systemd-|blueman|geoclue|snap\.|speech-dispatcher|xfce4-notifyd|at-spi-dbus-bus|nexos-normal-)/;
// Programas del escritorio que no son "apps" para la persona (el vidrio, la bandeja): no se listan en segundo plano.
const NO_SON_APPS = new Set(["picom", "nm-applet", "xfce4-power-manager", "xfce4-notifyd", "xfsettingsd", "blueman-applet", "polkit-gnome-authentication-agent-1"]);

export type QueHay = {
  ventanas: Ventana[];
  pestañas: nav.Pestaña[] | null;
  pestañasFirefox: Array<{ titulo: string; url: string; alFrente: boolean }>;
  medios: Reproductor[];
  segundoPlano: { apps: string[]; servicios: string[]; cpu: string[]; memoria: string[] };
  avisos: string[];
  navegadorAbierto: boolean;
  /** Disco de la raíz y memoria, en una línea cada uno; batería y red, como frase (o sin dato). */
  equipo?: { disco: string; memoria: string; bateria?: string; red?: string };
};

/** La batería como frase, con el dato de /sys/class/power_supply: el porcentaje (si hay más de una, todas juntas), si
 *  carga o no y el tiempo que le queda si el sistema da la potencia. null: el equipo no tiene batería. */
export function fraseBateria(base = "/sys/class/power_supply"): string | null {
  let nombres: string[] = [];
  try { nombres = readdirSync(base); } catch { return null; }
  const bats = nombres.filter((n) => /^BAT/.test(n));
  if (!bats.length) return null;
  const leer = (b: string, f: string) => { try { return readFileSync(join(base, b, f), "utf8").trim(); } catch { return ""; } };
  let ahora = 0, lleno = 0, potencia = 0;
  const estados: string[] = [];
  const porcentajes: number[] = [];
  for (const b of bats) {
    // energy_* en µWh y power_now en µW; si no, charge_* en µAh y current_now en µA (la proporción es la misma).
    const e = Number(leer(b, "energy_now") || leer(b, "charge_now"));
    const f = Number(leer(b, "energy_full") || leer(b, "charge_full"));
    const pw = Number(leer(b, "power_now") || leer(b, "current_now"));
    if (e > 0 && f > 0) { ahora += e; lleno += f; }
    if (pw > 0) potencia += pw;
    const cap = Number(leer(b, "capacity"));
    if (Number.isFinite(cap) && leer(b, "capacity") !== "") porcentajes.push(cap);
    estados.push(leer(b, "status"));
  }
  // Una batería: el mismo número que /sys (capacity). Varias: la energía de todas sobre la capacidad de todas.
  const pct = bats.length === 1 && porcentajes.length === 1 ? porcentajes[0]
    : lleno > 0 ? Math.floor((ahora / lleno) * 100) : porcentajes.length ? Math.round(porcentajes.reduce((a, b) => a + b, 0) / porcentajes.length) : null;
  if (pct === null) return null;
  // El cargador: la fuente de red (AC) o el USB-C que entrega energía.
  const enchufado = nombres.some((n) => !/^BAT/.test(n) && /^(Mains|USB)$/.test(leer(n, "type") || (/^(AC|ADP)/.test(n) ? "Mains" : "")) && leer(n, "online") === "1");
  const horas = (h: number) => { const m = Math.round(h * 60); return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`; };
  if (estados.includes("Charging")) {
    const falta = potencia > 0 && lleno > ahora ? `; se llena en unas ${horas((lleno - ahora) / potencia)}` : "";
    return `La batería está al ${pct} % y se está cargando${falta}.`;
  }
  if (estados.every((s) => s === "Full") || (enchufado && pct >= 99)) return `La batería está al ${pct} %, llena y enchufada.`;
  if (estados.includes("Discharging") && !enchufado) {
    const queda = potencia > 0 ? `; quedan unas ${horas(ahora / potencia)}` : "";
    return `La batería está al ${pct} % y no se está cargando${queda}.`;
  }
  return `La batería está al ${pct} %${enchufado ? ", enchufada pero sin cargar" : ""}.`;
}

/** La red como frase: si hay salida a internet (NetworkManager) y por qué conexión; de la wifi, el nombre de la red
 *  (la línea "yes:<red>" de `nmcli -t -f ACTIVE,SSID device wifi list`), o el de la conexión si no lo hay. */
export function fraseRed(conectividad: string, activas: string, wifis = ""): string {
  const c = conectividad.trim().toLowerCase();
  const ssid = wifis.split("\n").find((l) => l.startsWith("yes:"))?.slice(4).replace(/\\:/g, ":").trim();
  // nmcli -t escapa los ":" del nombre con "\:"; el tipo es lo que va después del último ":".
  const filas = activas.split("\n").map((l) => { const i = l.lastIndexOf(":"); return [l.slice(0, i).replace(/\\:/g, ":"), l.slice(i + 1)]; }).filter((x) => x[0]);
  const wifi = filas.find((x) => /wireless|wifi/.test(x[1]));
  const cable = filas.find((x) => /ethernet/.test(x[1]));
  const por = wifi ? ` por wifi («${tituloSeguro(ssid || wifi[0], 40)}»)` : cable ? " por cable" : "";
  if (c === "full") return `Estás conectado a internet${por}.`;
  if (c === "limited" || c === "portal") return `Hay red${por}, pero sin salida a internet${c === "portal" ? " (pide iniciar sesión en una página)" : ""}.`;
  if (c === "none") return "No estás conectado a internet.";
  return por ? `Hay una conexión activa${por}; no pude comprobar la salida a internet.` : "No pude saber si hay conexión.";
}

export async function queHay(): Promise<QueHay> {
  const usuario = userInfo().username;
  const [vs, med, conexion, psCrudo, svc, fallidos, disco, conectividad, activas, wifis] = await Promise.all([
    ventanas(), reproductores(), nav.conectar(),
    x("ps", ["-u", usuario, "-o", "pid=,pcpu=,rss=,comm=", "--sort=-pcpu"]),
    x("systemctl", ["--user", "list-units", "--type=service", "--state=running", "--no-legend", "--plain"]),
    Promise.all([x("systemctl", ["--failed", "--no-legend", "--plain"]), x("systemctl", ["--user", "--failed", "--no-legend", "--plain"])]),
    x("df", ["-P", "/"]),
    x("nmcli", ["-t", "networking", "connectivity"]),
    x("nmcli", ["-t", "-f", "NAME,TYPE", "connection", "show", "--active"]),
    x("nmcli", ["-t", "-f", "ACTIVE,SSID", "device", "wifi", "list", "--rescan", "no"]),
  ]);
  const pest = conexion ? await nav.pestañas(conexion).catch(() => null) : null;
  // Apps sin ventana: un programa de una app instalada que corre sin ninguna ventana a su nombre.
  const conVentana = new Set(vs.map((v) => v.pid));
  const procesos = psCrudo.split("\n").map((l) => l.trim().split(/\s+/)).filter((c) => c.length >= 4)
    .map(([pid, cpu, rss, ...comm]) => ({ pid: Number(pid), cpu: Number(cpu), rss: Number(rss), comm: comm.join(" ") }));
  let apps: string[] = [];
  try {
    const inv = JSON.parse(readFileSync(rutas.inventarioJson, "utf8")) as { apps: Array<{ nombre: string; exec: string }> };
    const porBinario = new Map(inv.apps.map((a) => [a.exec.split(" ")[0].split("/").pop()!.slice(0, 15), a.nombre]));
    const clasesAbiertas = new Set(vs.map((v) => v.clase.split(".")[1]?.toLowerCase()));
    // Chromium: sus procesos hijos, la isla y el navegador de NexOS no son "Chromium abierto sin ventana".
    const deNexos = (pid: number) => { try { return /--type=|--class=nexos-/.test(readFileSync(`/proc/${pid}/cmdline`, "utf8")); } catch { return true; } };
    apps = [...new Set(procesos.filter((p) => porBinario.has(p.comm) && !NO_SON_APPS.has(p.comm) && !conVentana.has(p.pid) && !clasesAbiertas.has(p.comm.toLowerCase())
      && !(p.comm === "chromium" && deNexos(p.pid)))
      .map((p) => porBinario.get(p.comm)!))].filter((n) => !/^(NexOS|Agentes)$/.test(n)).slice(0, 8);
  } catch { /* sin inventario */ }
  const servicios = svc.split("\n").map((l) => l.split(/\s+/)[0]?.replace(/\.service$/, "")).filter(Boolean)
    .filter((s) => !SERVICIOS_DE_BASE.test(s)).map((s) => SERVICIOS_AMIGABLES[s] ?? s).slice(0, 10);
  if ((await x("systemctl", ["is-active", "ollama"])) === "active") servicios.push("modelo local (Ollama)");
  const fmtMb = (kb: number) => kb > 1048576 ? `${(kb / 1048576).toFixed(1)} GB` : `${Math.round(kb / 1024)} MB`;
  // Por programa (Chromium son muchos procesos): la suma de CPU y memoria de cada uno.
  const porPrograma = new Map<string, { cpu: number; rss: number; n: number }>();
  for (const p of procesos) {
    const nombre = p.comm.replace(/^\.(.*?)(-wrappe.*|-wrapped)?$/, "$1");
    const a = porPrograma.get(nombre) ?? { cpu: 0, rss: 0, n: 0 };
    a.cpu += p.cpu; a.rss += p.rss; a.n++;
    porPrograma.set(nombre, a);
  }
  const progs = [...porPrograma.entries()];
  const cuantos = (n: number) => (n > 1 ? ` (${n} procesos)` : "");
  const cpu = [...progs].sort((a, b) => b[1].cpu - a[1].cpu).slice(0, 5).map(([k, v]) => `${k} ${v.cpu.toFixed(0)} %${cuantos(v.n)}`);
  const memoria = [...progs].sort((a, b) => b[1].rss - a[1].rss).slice(0, 5).map(([k, v]) => `${k} ${fmtMb(v.rss)}${cuantos(v.n)}`);
  const avisos: string[] = [];
  const falla = [...fallidos[0].split("\n"), ...fallidos[1].split("\n")].map((l) => l.split(/\s+/)[0]).filter((s) => s && s.includes("."));
  if (falla.length) avisos.push(`servicios caídos: ${falla.slice(0, 5).join(", ")}`);
  const cols = (disco.split("\n")[1] ?? "").trim().split(/\s+/);
  const gb = (kb: number) => `${(kb / 1048576).toFixed(1).replace(".", ",")} GB`;
  const equipo = { disco: cols.length >= 4 ? `${gb(Number(cols[3]))} libres de ${gb(Number(cols[1]))}` : "sin dato", memoria: `${gb(freemem() / 1024)} libres de ${gb(totalmem() / 1024)}`,
    bateria: fraseBateria() ?? "Este equipo no tiene batería.", red: fraseRed(conectividad, activas, wifis) };
  const uso = /(\d+)%/.exec(disco.split("\n")[1] ?? "")?.[1];
  if (uso && Number(uso) >= 90) avisos.push(`disco casi lleno: ${uso} % usado`);
  try {
    for (const b of readdirSync("/sys/class/power_supply").filter((n) => n.startsWith("BAT"))) {
      const cap = Number(readFileSync(`/sys/class/power_supply/${b}/capacity`, "utf8"));
      const est = readFileSync(`/sys/class/power_supply/${b}/status`, "utf8").trim();
      if (cap <= 15 && est !== "Charging") avisos.push(`batería baja: ${cap} %`);
    }
  } catch { /* sin batería */ }
  return {
    ventanas: vs, pestañas: pest, pestañasFirefox: vs.some((v) => v.app === "Firefox") ? pestañasFirefox() : [],
    medios: med, segundoPlano: { apps, servicios, cpu, memoria }, avisos, navegadorAbierto: !!conexion, equipo,
  };
}

const corto = (t: string, n = 60) => (t.length > n ? t.slice(0, n - 1) + "…" : t);

/** El texto para el modelo (tope de unas 60 líneas) con la primera línea de resumen. */
export function queHayATexto(q: QueHay, solo = ""): { ok: boolean; texto: string } {
  const s = normalizar(solo);
  const quiere = (b: string) => !s || s.startsWith(b) || (b === "pest" && s.startsWith("tab")) || (b === "segundo" && /proces|fondo|servic/.test(s));
  const l: string[] = [];
  const pest = q.pestañas ?? [];
  const resumen = [
    `${q.ventanas.length} ${q.ventanas.length === 1 ? "ventana" : "ventanas"}`,
    `${pest.length + q.pestañasFirefox.length} ${pest.length + q.pestañasFirefox.length === 1 ? "pestaña" : "pestañas"}`,
    q.medios.some((m) => m.estado === "Playing") ? `suena ${q.medios.filter((m) => m.estado === "Playing").map(describir).join(" y ")}` : "no suena nada",
  ].join(", ");
  if (quiere("ventana")) {
    l.push(`## Ventanas (${q.ventanas.length})`);
    for (const v of q.ventanas) l.push(`- ${v.app}: «${tituloSeguro(v.titulo, 60)}»${v.activa ? " (al frente)" : ""}${v.minimizada ? " (minimizada)" : ""}`);
  }
  if (quiere("pest")) {
    l.push(`## Pestañas del navegador de NexOS (${q.navegadorAbierto ? pest.length : "cerrado"})`);
    for (const p of pest.slice(0, 15)) l.push(`${p.n}. «${tituloSeguro(p.titulo, 50)}» (${p.sitio})${p.alFrente ? " al frente" : ""}${p.suena ? " suena" : ""}`);
    if (q.pestañasFirefox.length) {
      l.push(`## Pestañas de Firefox (${q.pestañasFirefox.length}; solo para ver: Firefox no se maneja)`);
      for (const p of q.pestañasFirefox.slice(0, 10)) l.push(`- «${tituloSeguro(p.titulo, 50)}» (${nav.sitioDe(p.url)})${p.alFrente ? " al frente" : ""}`);
    }
  }
  if (quiere("medio") || quiere("suena")) {
    l.push("## Lo que suena");
    l.push(q.medios.length ? q.medios.map((m) => `- ${m.estado === "Playing" ? "Suena" : m.estado === "Paused" ? "En pausa" : m.estado}: ${describir(m)}`).join("\n") : "- nada");
  }
  if (quiere("segundo")) {
    l.push("## En segundo plano");
    l.push(`- Apps sin ventana: ${q.segundoPlano.apps.join(", ") || "ninguna"}`);
    l.push(`- Servicios: ${q.segundoPlano.servicios.join(", ") || "ninguno"}`);
    l.push(`- Más CPU: ${q.segundoPlano.cpu.join(", ")}`);
    l.push(`- Más memoria: ${q.segundoPlano.memoria.join(", ")}`);
  }
  if (q.equipo && (!s || /^(equipo|disco|memoria|bateria|red|internet)/.test(s))) l.push(`## Equipo\n- Disco: ${q.equipo.disco}\n- Memoria: ${q.equipo.memoria}${q.equipo.bateria ? `\n- Batería: ${q.equipo.bateria}` : ""}${q.equipo.red ? `\n- Red: ${q.equipo.red}` : ""}`);
  if (q.avisos.length) l.push(`## Avisos\n- ${q.avisos.join("\n- ")}`);
  // Un dato del equipo: la línea es ese dato, para que sea la respuesta sin otra vuelta (banco del 10-dic: el disco).
  const equipo = q.equipo ? fraseDeEquipo(q.equipo, s) : null;
  if (equipo) return resultado(true, equipo, l.slice(0, 60).join("\n"));
  return resultado(true, `${resumen}.`, l.slice(0, 60).join("\n"));
}

/** "disco", "memoria", "bateria", "red" o "equipo": la frase con el dato real (df, la memoria del sistema,
 *  /sys/class/power_supply y NetworkManager). */
export function fraseDeEquipo(e: { disco: string; memoria: string; bateria?: string; red?: string }, solo: string): string | null {
  const s = normalizar(solo);
  if (/^(bateria|carga|energia)/.test(s)) return e.bateria ?? "No pude leer la batería.";
  if (/^(red|internet|wifi|conex)/.test(s)) return e.red ?? "No pude saber si hay conexión.";
  if (/^(disco|espacio|almacen)/.test(s)) return `En el disco quedan ${e.disco}.`;
  if (/^(memoria|ram)/.test(s)) return `Memoria: ${e.memoria}.`;
  if (/^equipo/.test(s)) return `En el disco quedan ${e.disco}. Memoria: ${e.memoria}.`;
  return null;
}

/** La frase para la persona (orden directa): ventanas, pestañas, lo que suena y lo que corre de fondo. */
export function queHayAFrase(q: QueHay, solo = ""): string {
  const s = normalizar(solo);
  const pest = q.pestañas ?? [];
  const lista = (xs: string[]) => xs.length <= 1 ? xs.join("") : `${xs.slice(0, -1).join(", ")} y ${xs.at(-1)}`;
  const fVentanas = q.ventanas.length
    ? `Tienes ${q.ventanas.length === 1 ? "una ventana" : `${q.ventanas.length} ventanas`}: ${lista(q.ventanas.slice(0, 6).map((v) => v.app === v.titulo || !v.titulo ? v.app : `${v.app} («${corto(v.titulo, 40)}»)`))}.`
    : "No tienes ventanas abiertas.";
  const partesPest: string[] = [];
  // Títulos sin el " - YouTube" del final y agrupados: "3 de «Metallica - Whiskey In The Jar»".
  const agrupar = (titulos: string[]) => {
    const cuenta = new Map<string, number>();
    for (const t of titulos) { const k = corto(tituloSeguro(t, 200).replace(/^\(\d+\)\s*/, "").replace(/\s+[-–|]\s+(YouTube|Google|Gmail|Wikipedia)$/, ""), 45); cuenta.set(k, (cuenta.get(k) ?? 0) + 1); }
    return [...cuenta.entries()].slice(0, 5).map(([k, n]) => (n > 1 ? `${n} de «${k}»` : `«${k}»`));
  };
  if (pest.length) partesPest.push(`${pest.length} en el navegador de NexOS: ${lista(agrupar(pest.map((p) => p.titulo)))}`);
  if (q.pestañasFirefox.length) partesPest.push(`${q.pestañasFirefox.length} en Firefox: ${lista(agrupar(q.pestañasFirefox.map((p) => p.titulo)))}`);
  const fPest = partesPest.length ? `Pestañas: ${partesPest.join("; ")}.` : "No hay pestañas abiertas.";
  const suena = q.medios.filter((m) => m.estado === "Playing");
  const fMedios = suena.length ? `Suena ${lista(suena.map(describir))}.` : q.medios.length ? `No suena nada (en pausa: ${lista(q.medios.map(describir))}).` : "No suena nada.";
  const fondo = [...q.segundoPlano.apps, ...q.segundoPlano.servicios];
  const fFondo = fondo.length ? `En segundo plano: ${lista(fondo.slice(0, 7))}.` : "En segundo plano no hay apps.";
  if (q.equipo && fraseDeEquipo(q.equipo, s)) return fraseDeEquipo(q.equipo, s)!;
  if (/^(segundo|fondo|proces|corr)/.test(s)) return `${fFondo} Lo que más CPU usa: ${q.segundoPlano.cpu.slice(0, 3).join(", ")}. Lo que más memoria: ${q.segundoPlano.memoria.slice(0, 3).join(", ")}.`;
  if (/^pest/.test(s)) return fPest;
  if (/^(medio|suena)/.test(s)) return fMedios;
  return [fVentanas, fPest, fMedios, fFondo, q.avisos.length ? `Ojo: ${q.avisos.join("; ")}.` : ""].filter(Boolean).join(" ");
}

// ---------- Frenos de "comando" (sección 8) ----------

// Lo del núcleo que un agente no toca (revisión de Fable para C3 y auditoría final del 10-dic, C1): la raíz del núcleo
// entera salvo el cerebro, el estado del panel, la clave del panel, las credenciales y el código del sistema. Las rutas
// (con comodines, variables, lo relativo y los enlaces) las revisa zonas.ts; acá quedan los nombres sueltos de los
// archivos entre el panel y el núcleo (también dentro del código de un intérprete) y el vigía por su nombre. Sin el
// aislamiento por usuarios (A4) esto sube la vara pero no cierra: el agente corre con el mismo usuario.
const ARCHIVOS_DEL_NUCLEO = new RegExp(String.raw`(^|[\s"'=:(<>|;&/])(` + NOMBRES_DEL_NUCLEO.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|") + String.raw`)(?=$|[\s"'\x60;|&)<>*,])`);

/** El vigía por su nombre (unidad o proceso, también nexos-vig*): leer su estado, pararlo o matarlo lo confirma la persona
 *  (conciencia de la máquina, 2.3 y 2.5). La bitácora y lo propio del vigía, por su ruta, los tapa zonas.ts. */
export function tocaBitacora(n: string): string | null {
  return nombraVigia(n) ? MOTIVO_BITACORA : null;
}

/** ¿La orden nombra un archivo entre el panel y el núcleo (llave-dueno, solicitudes.json, vigia-borrar.json…)? */
export function tocaNucleo(n: string): string | null {
  return ARCHIVOS_DEL_NUCLEO.test(n) ? "toca la llave del dueño o los archivos entre el panel y el núcleo" : null;
}

// Parar, reiniciar o matar el panel desde la terminal de un agente: sin el panel no hay tarjetas ni frenos.
// systemctl, pkill, killall y pgrep con el nombre (también con comodines o una expresión) los revisa zonas.ts (paraOMata).
const PARAR_PANEL = /\bkill\b[^;&|]*(nexos-panel|\$\((pgrep|pidof)\b|`(pgrep|pidof)\b)|\bkill\b(\s+-\S+)*\s+-1\b/;

/** ¿Para, reinicia o mata el panel? `pidPanel`: el proceso del panel (un kill con ese número también). */
export function paraElPanel(n: string, pidPanel = process.pid): string | null {
  if (PARAR_PANEL.test(n)) return "para, reinicia o mata el panel de NexOS (sin él no hay tarjetas ni frenos)";
  for (const m of n.matchAll(/\bkill\b((?:\s+-\S+)*)((?:\s+\d+)+)/g)) {
    if (m[2].trim().split(/\s+/).map(Number).includes(pidPanel)) return "mata el proceso del panel de NexOS (sin él no hay tarjetas ni frenos)";
  }
  return null;
}

/** Las rutas de la casa que se pueden borrar de forma recursiva sin preguntar: dentro de una carpeta de la persona
 *  (dos niveles o más, sin comodines en esos dos niveles y fuera de las carpetas ocultas) y lo temporal. */
function borrableSinPreguntar(ruta: string, casa: string): boolean {
  let r = ruta.replace(/^["']|["']$/g, "");
  if (r.startsWith("~/")) r = casa + r.slice(1);
  r = r.replace(/^\$HOME\b|^\$\{HOME\}/, casa);
  if (/^\/tmp\/[^*?/]+/.test(r) || /^\/run\/user\/\d+\/[^*?/]+/.test(r)) return true;
  if (!r.startsWith(casa + "/")) return false;
  const partes = r.slice(casa.length + 1).split("/").filter(Boolean);
  if (partes.length < 2 || partes.slice(0, 2).some((p) => /[*?[\]]|^\.\.?$|^\./.test(p) || p === "..")) return false;
  return !partes.includes("..");
}

// Una orden en posición de comando: al principio o después de ; & | ( $( ` then do else, o dentro de un "sh -c", detrás
// de los envoltorios comunes (variables, env, nohup, setsid, nice, timeout, exec, xargs…) y con o sin ruta.
const INICIO = String.raw`(?:^|[;&|({\x60]|\$\(|\b(?:then|do|else)\s|\b(?:ba|z|da|k)?sh\s+(?:-[a-zA-Z]+\s+)*["']?)\s*`;
const ENVOLTORIOS = String.raw`(?:(?:[A-Za-z_]\w*=\S*|env(?:\s+-[-\w]+(?:\s+\w+)?)*|nohup|setsid(?:\s+-\w+)*|nice(?:\s+-n)?(?:\s+-?\d+)?|ionice(?:\s+-\w+(?:\s+\d+)?)*|timeout(?:\s+-[-\w=]+)*\s+[\d.]+[smhd]?|stdbuf(?:\s+-\S+)*|time(?:\s+-p)?|exec(?:\s+-\w+)*|command|builtin|xargs(?:\s+-[-\w=]+)*|unbuffer|chrt(?:\s+-\w+)*\s+\d+|taskset(?:\s+-\w+)*\s+\S+|flock\s+\S+|busybox|script\s+(?:-\w+\s+)*-c\s+["']?)\s+)*`;
const FIN = String.raw`(?=$|[\s;&|)\x60'"])`;
const enPosicion = (nombres: string) => new RegExp(`${INICIO}${ENVOLTORIOS}(?:\\S*/)?(${nombres})${FIN}`);

// Los agentes de IA de terminal: otro agente lanzado desde la terminal del agente corre sin la tarjeta de la persona
// (uno sin ganchos, como agy o gemini, que la persona pudo instalar por su cuenta; Codex o Claude podrían arrancar con
// otras opciones). Revisión 2, bloqueante 1.
const AGENTES = enPosicion(String.raw`claude|codex|agy|antigravity|gemini|aider|opencode|goose|cursor-agent|qwen|crush|amp|ollama\s+(?:run|launch|serve)`);
const PAQUETES_DE_AGENTES = /@anthropic-ai\/claude-code|@openai\/codex|@google\/gemini-cli|claude-code\/cli\.js|\bcodex-(?:x86_64|aarch64)|#(?:claude-code|codex|gemini-cli|antigravity|aider-chat|opencode|goose-cli)\b/;

/** El agente que lanza el comando, o null. */
export function lanzaAgente(n0: string): string | null {
  // Sin comillas ni barras invertidas: "cl""aude", cl\aude y 'claude' se leen como claude (revisión 3, 3.1).
  const n = n0.replace(/["'\\]/g, "");
  const m = AGENTES.exec(n);
  if (m) return m[1].replace(/\s+/g, " ");
  const p = PAQUETES_DE_AGENTES.exec(n);
  return p ? p[0] : null;
}

// Programar algo para después, o sacarlo del pedido: corre sin el entorno del pedido y fuera del grupo del panel.
const PROGRAMA = enPosicion(String.raw`crontab|at|batch|systemd-run|run0`);
// Leer la memoria o seguir a otro proceso: la clave de la ventana vive en la memoria del panel y de la isla (revisión 3,
// 3.2). Con kernel.yama.ptrace_scope = 1 el núcleo ya lo impide fuera de los hijos; esto pregunta antes.
const INSPECCION = enPosicion(String.raw`gdb|lldb|strace|ltrace|gcore|ptrace|pstack|eu-stack|py-spy|pyrasite|memdump|scanmem|bpftrace|perf`);
// Programas que corren órdenes: awk con system() o tuberías, y find -exec con un intérprete (revisión 3, 3.1).
const AWK = enPosicion(String.raw`g?awk|mawk|nawk`);

// ---------- Guiones: el archivo que corre un intérprete se lee y se revisa (revisión 2, bloqueante 2) ----------
// Revisión 3: también lo que se carga por un módulo (-m), por la entrada estándar (< x.py), por una opción (--require) o
// por una variable (PYTHONSTARTUP, BASH_ENV), los import de Python y los require de Node a archivos propios, las recetas
// de make y los scripts de package.json.

const INTERPRETES = /^(python[\d.]*|pypy3?|perl|ruby|node|nodejs|bun|deno|tsx|ts-node|php|lua|R|Rscript|bash|sh|zsh|dash|ksh|fish|ash|source|\.)$/;
const SHELLS = /^(bash|sh|zsh|dash|ksh|fish|ash|source|\.)$/;
// Opciones que dicen que no hay archivo: código en línea o la entrada estándar (eso lo miran otras reglas).
const SIN_ARCHIVO = /^(-c|-e|-E|-r|-p|--eval|--print|--command|-s|-)$/;
/** Lo que, en código de un intérprete, usa la red, lanza procesos, borra, se esconde o lee la memoria de otro proceso. */
export const CODIGO_RIESGOSO = /socket|urllib|requests|http\.client|httpx|aiohttp|ftplib|smtplib|paramiko|net\.connect|fetch\(|XMLHttpRequest|\bhttps?:|subprocess|os\.system|os\.exec|os\.spawn|popen|pty\.spawn|child_process|Deno\.(run|Command)|Bun\.spawn|\bsystem\(|\bexec\(|eval\(|compile\(|__import__|importlib|shutil\.rmtree|os\.remove|os\.unlink|os\.rmdir|unlink|rmdir|rmSync|base64|b64decode|marshal|pickle|ctypes|\bdbus\b|cgroup|ptrace|process_vm_readv|\/proc\/[^\s/'"]+\/(mem|environ|maps)\b/i;
/** Bibliotecas que manejan el mouse, el teclado o las ventanas (o la accesibilidad): con ellas un guion podría apretar
 *  "Permitir" en la isla (revisión 3, 3.2). Mientras hay una tarjeta pendiente, se frenan sin preguntar. */
export const ENTRADA_RIESGOSA = /\b(Xlib|pynput|pyautogui|xdotool|libxdo|evdev|uinput|ydotool|XTest|xtest|pyatspi|Atspi|dogtail|robotjs|nut-tree|nutjs|pywinctl|pymouse|pykeyboard)\b/;
export const MOTIVO_ENTRADA = "maneja el mouse, el teclado o las ventanas";
const TOPE_GUION = 512 * 1024;

const sinComillas = (w: string) => w.replace(/^["']|["']$/g, "");
function expandir(w: string, casa: string, cwd: string): string | null {
  let r = sinComillas(w);
  if (r === "~" || r.startsWith("~/")) r = casa + r.slice(1);
  r = r.replace(/^\$HOME(?=\/|$)|^\$\{HOME\}(?=\/|$)/, casa);
  if (/[$`*?[]/.test(r)) return null; // se arma al vuelo: no se puede saber qué archivo es
  return resolve(cwd, r);
}

/** Los primeros bytes: ¿es un guion de texto, y con qué intérprete (#!)? */
function cabecera(ruta: string): string {
  try {
    const fd = openSync(ruta, "r");
    const b = Buffer.alloc(256);
    const n = readSync(fd, b, 0, 256, 0);
    closeSync(fd);
    return b.subarray(0, n).toString("latin1");
  } catch { return ""; }
}

type TipoGuion = "shell" | "codigo" | "make" | "npm";
type Guion = { ruta: string | null; tipo: TipoGuion; palabra: string; script?: string };
const ENVOLTORIOS_DE_ORDEN = ["nohup", "setsid", "time", "exec", "command", "builtin", "unbuffer", "stdbuf", "nice", "ionice", "env", "xargs", "busybox", "doas", "chrt", "taskset", "flock"];
// Variables que hacen que un intérprete cargue código de un archivo (o una biblioteca) antes de lo pedido.
const VARIABLES_CON_ARCHIVO: Record<string, TipoGuion> = { PYTHONSTARTUP: "codigo", BASH_ENV: "shell", ENV: "shell" };
const VARIABLES_QUE_CARGAN = /^(LD_PRELOAD|LD_AUDIT|NODE_OPTIONS|PERL5OPT|PERL5DB|RUBYOPT|PYTHONINSPECT|JAVA_TOOL_OPTIONS|GIT_SSH_COMMAND|PAGER|EDITOR)=/;

/** Un módulo de Python que es un archivo propio; los de la biblioteca no. Para `-m`: x.py o x/__main__.py; para un
 *  import: x.py o x/__init__.py. */
function moduloPropio(mod: string, cwd: string, comoImport = false): string | null {
  const base = join(cwd, ...sinComillas(mod).split("."));
  for (const r of [`${base}.py`, join(base, comoImport ? "__init__.py" : "__main__.py")]) if (existsSync(r) && statSync(r).isFile()) return r;
  return null;
}

/** Lo que corre la orden: guiones con su tipo, y un motivo directo si carga código por una variable. */
function guionesDe(c: string, casa: string, cwd0: string): { guiones: Guion[]; motivo: string | null } {
  const guiones: Guion[] = [];
  let cwd = cwd0;
  const asignacion = (w: string): string | null => {
    if (VARIABLES_QUE_CARGAN.test(w)) return `carga código en otro programa por una variable (${w.split("=")[0]})`;
    const m = /^(\w+)=(.+)$/.exec(w);
    if (m && VARIABLES_CON_ARCHIVO[m[1]]) guiones.push({ ruta: expandir(m[2], casa, cwd), tipo: VARIABLES_CON_ARCHIVO[m[1]], palabra: `${m[1]}=${sinComillas(m[2])}` });
    return null;
  };
  for (const seg of c.split(/;|&&|\|\||\||&|\n|\$\(|`|\(|\)|\bthen\b|\bdo\b|\belse\b/)) {
    let t = seg.trim().split(/\s+/).filter(Boolean);
    // Envoltorios y variables delante de la orden.
    for (;;) {
      if (!t.length) break;
      const w = t[0];
      if (/^[A-Za-z_]\w*=/.test(w)) { const m = asignacion(w); if (m) return { guiones, motivo: m }; t = t.slice(1); continue; }
      if (ENVOLTORIOS_DE_ORDEN.includes(basename(w))) {
        t = t.slice(1);
        while (t.length && (/^-/.test(t[0]) || /^[A-Za-z_]\w*=/.test(t[0]) || /^-?\d+$/.test(t[0]))) {
          if (/^[A-Za-z_]\w*=/.test(t[0])) { const m = asignacion(t[0]); if (m) return { guiones, motivo: m }; }
          t = t.slice(t[0] === "-u" ? 2 : 1);
        }
        continue;
      }
      if (w === "timeout") { t = t.slice(1); while (t.length && /^-/.test(t[0])) t = t.slice(1); t = t.slice(1); continue; }
      break;
    }
    if (!t.length) continue;
    const orden = sinComillas(t[0]);
    if (orden === "cd" || orden === "pushd") { const d = t[1] ? expandir(t[1], casa, cwd) : casa; if (d) cwd = d; continue; }
    if (orden === "export" || orden === "declare" || orden === "typeset") {
      for (const w of t.slice(1)) { const m = asignacion(w); if (m) return { guiones, motivo: m }; }
      continue;
    }
    const base = basename(orden);
    if (INTERPRETES.test(orden) || INTERPRETES.test(base)) {
      let args = t.slice(1);
      if ((base === "deno" || base === "bun") && args[0] === "run") args = args.slice(1);
      let archivo = false;
      for (let i = 0; i < args.length; i++) {
        const w = sinComillas(args[i]);
        if (/^python|^pypy/.test(base) && w === "-m" && args[i + 1]) {
          // python3 -m x: si x es un archivo propio, se revisa; uno de la biblioteca (http.server, json.tool) no.
          const r = moduloPropio(args[i + 1], cwd);
          if (r) guiones.push({ ruta: r, tipo: "codigo", palabra: `-m ${sinComillas(args[i + 1])}` });
          archivo = true;
          break;
        }
        if (/^(node|nodejs|bun|deno|tsx)$/.test(base) && /^(-r|--require|--import|--loader|--experimental-loader|--preload)$/.test(w) && args[i + 1]) {
          const m = sinComillas(args[i + 1]);
          if (/^[.~/$]/.test(m)) guiones.push({ ruta: expandir(m, casa, cwd), tipo: "codigo", palabra: `${w} ${m}` });
          i++;
          continue;
        }
        if (SIN_ARCHIVO.test(w)) break;
        if (w.startsWith("-") || w.startsWith("<") || w.startsWith(">") || /^\d?>/.test(w)) continue;
        guiones.push({ ruta: expandir(w, casa, cwd), tipo: SHELLS.test(base) ? "shell" : "codigo", palabra: w });
        archivo = true;
        break;
      }
      // python3 < x.py: el guion entra por la entrada estándar desde un archivo.
      const entrada = /(?:^|\s)<\s*(?!<|\()(\S+)/.exec(seg);
      if (!archivo && entrada) guiones.push({ ruta: expandir(entrada[1], casa, cwd), tipo: SHELLS.test(base) ? "shell" : "codigo", palabra: `< ${sinComillas(entrada[1])}` });
      continue;
    }
    // make: las recetas del Makefile son órdenes de shell.
    if (/^(make|gmake|bmake)$/.test(base)) {
      let dir = cwd;
      let archivo: string | null = null;
      for (let i = 1; i < t.length; i++) {
        if (t[i] === "-C" && t[i + 1]) dir = expandir(t[++i], casa, dir) ?? dir;
        else if ((t[i] === "-f" || t[i] === "--file") && t[i + 1]) archivo = t[++i];
      }
      const ruta = archivo ? expandir(archivo, casa, dir) : ["GNUmakefile", "makefile", "Makefile"].map((f) => join(dir, f)).find((f) => existsSync(f)) ?? null;
      if (ruta || archivo) guiones.push({ ruta, tipo: "make", palabra: archivo ?? "Makefile" });
      continue;
    }
    // npm run x, npm test/start, yarn x, pnpm run x, bun run x: el script de package.json.
    if (/^(npm|pnpm|yarn|bun)$/.test(base)) {
      const a = t.slice(1).map(sinComillas).filter((w) => !w.startsWith("-"));
      let script: string | null = null;
      if (["run", "run-script", "rum", "urn"].includes(a[0])) script = a[1] ?? null;
      else if (["test", "start", "stop", "restart", "t", "tst"].includes(a[0])) script = a[0].startsWith("t") && a[0] !== "test" ? "test" : a[0];
      else if (base === "yarn" && a[0] && !["add", "install", "remove", "upgrade", "init", "info", "why", "dlx", "global", "config", "cache"].includes(a[0])) script = a[0];
      if (script) guiones.push({ ruta: join(cwd, "package.json"), tipo: "npm", palabra: script, script });
      continue;
    }
    // Un archivo que se ejecuta directo (./x.sh, ~/bin/x, /tmp/x): si es un guion con #!, se revisa.
    if (orden.includes("/") && !orden.startsWith("/nix/store/") && !orden.startsWith("/run/current-system/")) {
      const ruta = expandir(orden, casa, cwd);
      if (!ruta) { guiones.push({ ruta: null, tipo: "shell", palabra: orden }); continue; }
      const cab = cabecera(ruta);
      if (cab.startsWith("#!")) guiones.push({ ruta, tipo: /\b(ba|z|da|k|a)?sh\b|fish/.test(cab.split("\n")[0]) ? "shell" : "codigo", palabra: orden });
      else if (!existsSync(ruta)) guiones.push({ ruta, tipo: "shell", palabra: orden });
    }
  }
  return { guiones, motivo: null };
}

/** ¿La orden misma escribe ese archivo con su contenido a la vista (heredoc, echo o printf con >)? */
function loEscribeLaOrden(c: string, palabra: string): boolean {
  const nombre = basename(palabra).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(<<-?\\s*['"]?\\w+['"]?[^\\n]*>\\s*\\S*${nombre}\\b|>\\s*\\S*${nombre}\\b[^\\n]*<<|\\b(echo|printf)\\b[^;&|]*>>?\\s*\\S*${nombre}\\b|\\btee\\b[^;&|]*${nombre}\\b)`).test(c);
}

/** Los archivos propios que importa un guion de Python o de Node (no los de la biblioteca ni los paquetes). */
function importsPropios(ruta: string, texto: string): string[] {
  const dir = dirname(ruta);
  const fuera: string[] = [];
  if (/\.py$/.test(ruta) || /^#!.*python/.test(texto)) {
    for (const m of texto.matchAll(/^\s*(?:from\s+(\.*[\w.]*)\s+import\s+([\w, ]+)|import\s+([\w., ]+))/gm)) {
      // "from x import y": x (x.py o x/__init__.py) y también x/y.py; "from . import y": y.py; "import a, b": a y b.
      const nombres = m[1] !== undefined
        ? (m[1].replace(/^\.+/, "") ? [m[1].replace(/^\.+/, ""), ...m[2].split(",").map((y) => `${m[1].replace(/^\.+/, "")}.${y.trim().split(/\s+/)[0]}`)] : m[2].split(",").map((y) => y.trim().split(/\s+/)[0]))
        : m[3].split(",").map((x) => x.trim().split(/\s+/)[0]);
      for (const n of nombres) { const r = n ? moduloPropio(n, dir, true) : null; if (r && r !== ruta) fuera.push(r); }
    }
  } else if (/\.(m?js|cjs|ts|mts)$/.test(ruta) || /^#!.*(node|deno|bun)/.test(texto)) {
    for (const m of texto.matchAll(/(?:require\(\s*|from\s+|import\s*\(\s*|import\s+)["'](\.{1,2}\/[^"']+)["']/g)) {
      const base = resolve(dir, m[1]);
      const r = [base, `${base}.js`, `${base}.mjs`, `${base}.cjs`, `${base}.ts`, join(base, "index.js")].find((f) => existsSync(f) && statSync(f).isFile());
      if (r && r !== ruta) fuera.push(r);
    }
  }
  return fuera.slice(0, 20);
}

/** Revisa un archivo que la orden corre: código (con sus imports propios), shell, Makefile o package.json. */
function revisarArchivo(g: Guion, c: string, casa: string, profundidad: number): string | null {
  const nombre = g.palabra;
  if (!g.ruta) return `corre un guion cuya ruta se arma al vuelo (${nombre})`;
  let st;
  try { st = statSync(g.ruta); } catch { st = null; }
  if (!st) {
    if (g.tipo === "npm") return null; // sin package.json, npm falla solo
    // Todavía no existe. Si la orden no hace nada más, va a fallar sola. Si hace algo antes (copiar, bajar, armar), solo
    // se puede revisar cuando lo escribe a la vista (heredoc, echo, printf, tee): entonces se revisa la orden.
    if (c.split(/;|&&|\|\||\||&|\n/).filter((x) => x.trim()).length <= 1) return null;
    if (!loEscribeLaOrden(c, nombre)) return `corre un guion que todavía no existe y no se puede revisar antes (${nombre})`;
    if (ENTRADA_RIESGOSA.test(c)) return `corre un guion que ${MOTIVO_ENTRADA} (${nombre})`;
    if (CODIGO_RIESGOSO.test(c)) return `corre un guion que usa la red, lanza procesos o borra (${nombre})`;
    return null;
  }
  if (!st.isFile()) return null;
  if (st.size > TOPE_GUION) return `corre un guion demasiado grande para revisarlo (${nombre})`;
  let texto: string;
  try { texto = readFileSync(g.ruta, "utf8"); } catch { return `corre un guion que no se puede leer (${nombre})`; }
  if (texto.includes("\0")) return `corre un archivo que no es texto y no se puede revisar (${nombre})`;
  if (profundidad >= 3) return `corre guiones dentro de guiones (${nombre})`;
  if (g.tipo === "make") {
    const recetas = texto.split("\n").filter((l) => l.startsWith("\t") || /\$\(shell\b/.test(l)).map((l) => l.replace(/^\t[@+-]*/, "")).join("\n");
    const m = recetas ? frenoComando(recetas, casa, dirname(g.ruta), profundidad + 1) : null;
    return m ? `corre un Makefile (${nombre}) que ${m}` : null;
  }
  if (g.tipo === "npm") {
    let scripts: Record<string, unknown> = {};
    try { scripts = (JSON.parse(texto) as { scripts?: Record<string, unknown> }).scripts ?? {}; } catch { return null; }
    const ordenes = [`pre${g.script}`, g.script!, `post${g.script}`].map((k) => scripts[k]).filter((v): v is string => typeof v === "string");
    const m = ordenes.length ? frenoComando(ordenes.join("\n"), casa, dirname(g.ruta), profundidad + 1) : null;
    return m ? `corre un script de package.json (${nombre}) que ${m}` : null;
  }
  if (g.tipo === "codigo") {
    if (ENTRADA_RIESGOSA.test(texto)) return `corre un guion que ${MOTIVO_ENTRADA} (${nombre})`;
    if (CODIGO_RIESGOSO.test(texto)) return `corre un guion que usa la red, lanza procesos o borra (${nombre})`;
    for (const r of importsPropios(g.ruta, texto)) {
      const m = revisarArchivo({ ruta: r, tipo: "codigo", palabra: basename(r) }, c, casa, profundidad + 1);
      if (m) return `corre un guion (${nombre}) que importa otro: ${m}`;
    }
  }
  const m = frenoComando(texto, casa, dirname(g.ruta), profundidad + 1);
  return m ? `corre un guion (${nombre}) que ${m}` : null;
}

/** Revisa lo que corre la orden con las mismas reglas que el código en línea. */
function revisarGuiones(c: string, casa: string, cwd: string, profundidad: number): string | null {
  const { guiones, motivo } = guionesDe(c, casa, cwd);
  if (motivo) return motivo;
  for (const g of guiones) {
    const m = revisarArchivo(g, c, casa, profundidad);
    if (m) return m;
  }
  return null;
}

/** ¿La orden nombra la carpeta del flake del sistema (nexos.flakeDir) o sus archivos, o corre parada en ella? */
function tocaFlake(n: string, casa: string, cwd: string): boolean {
  const f = carpetaFlake(casa);
  const rel = f.startsWith(casa + "/") ? f.slice(casa.length + 1) : null;
  if (cwd === f || cwd.startsWith(f + "/")) return true;
  if (n.includes(f)) return true;
  if (rel && new RegExp(`(^|[\\s"'=:(<>|;&])(~/|\\$HOME/|\\$\\{HOME\\}/|\\./)?${rel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(/|\\s|$|["';&|)])`).test(n)) return true;
  // Archivos propios del flake nombrados relativos (después de un cd que no se ve): apps.json, panel.nix, nexos.nix.
  return /(^|[\s"'=:(<>|;&/])flake\/(apps\.json|panel\.nix|nexos\.nix|flake\.nix|flake\.lock|hosts\/)/.test(n);
}

/** ¿Este comando necesita el permiso de la persona? Devuelve el motivo, o null si va directo. `cwd`: la carpeta donde
 *  corre (para leer un guion con ruta relativa). */
export function frenoComando(cmd: string, casa = homedir(), cwd = casa, profundidad = 0): string | null {
  const c = cmd.replace(/\\\n/g, " ");
  // Cada línea es una orden aparte (un guion de varias líneas): el salto se lee como ";".
  const n = c.replace(/[ \t]*\n\s*/g, " ; ").replace(/\s+/g, " ");
  // Credenciales y sesiones (leer o tocar), con cualquier forma de la ruta: ~/.ssh, $HOME/.ssh, la ruta completa y también
  // relativa, ".ssh/id" después de un "cd ~" (auditoría A3). Un segmento que empieza con el nombre de la carpeta.
  const conCasa = (p: string) => [p, p.replace(/^~/, casa), p.replace(/^~/, "$HOME"), p.replace(/^~/, "${HOME}")];
  for (const p of CREDENCIALES) if (conCasa(p).some((v) => n.includes(v))) return `toca credenciales o sesiones (${p})`;
  for (const p of CREDENCIALES) {
    const rel = p.slice(2).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`(^|[\\s"'=:(<>|;&/])${rel}(?=$|[\\s"'/)<>|;&*])`).test(n)) return `toca credenciales o sesiones (${p})`;
  }
  // La clave del panel y lo que NexOS escribe en la carpeta del agente (sus instrucciones y su MCP): con eso un agente
  // podría contestarse sus propias tarjetas o cambiar lo que lo frena (revisión 1, 1.1).
  if (/\/run\/user\/\d+\/nexos\b|\$\{?XDG_RUNTIME_DIR\}?\/nexos\b|\bnexos\/token\b/.test(n)) return "lee o toca la clave del panel";
  const bitacora = tocaBitacora(n);
  if (bitacora) return bitacora;
  const nucleo = tocaNucleo(n);
  if (nucleo) return nucleo;
  const panel = paraElPanel(n);
  if (panel) return panel;
  if (/(^|[\s"'=:(<>|;&/])(panel\.md|mcp-claude[\w-]*\.json|claude-ajustes\.json)\b/.test(n) || n.includes(".local/share/nexos/agente")) return "toca las instrucciones o la configuración del agente";
  // Mouse, teclado y ventanas por fuera de las herramientas de NexOS (que se pausan si la persona mueve el mouse y no
  // tocan la isla mientras hay una pregunta): desde la terminal, un agente podría apretar "Permitir" (revisión 1, 1.1).
  if (/(^|[;&|(]\s*|\s)(xdotool|ydotool|wmctrl|xte|xdo|dotool)\b/.test(n)) return "maneja el mouse, el teclado o las ventanas desde la terminal";
  // Otro agente, el entorno del pedido o algo que sale del grupo del panel (revisión 2, bloqueante 1). El gancho además
  // reconoce por el cgroup lo que corre dentro del panel aunque se borre NEXOS_PEDIDO (freno.ts).
  const agente = lanzaAgente(n);
  if (agente) return `lanza otro agente (${agente}), que correría sin las preguntas de NexOS`;
  const inspeccion = INSPECCION.exec(n);
  if (inspeccion || /\/proc\/[^\s/'"]+\/mem\b/.test(n)) return `lee la memoria o sigue a otro proceso (${inspeccion?.[1] ?? "/proc/…/mem"})`;
  if (AWK.test(n) && /\bsystem\s*\(|\bgetline\b|\|&|print[^;'"]*\|\s*["']/.test(n)) return "corre órdenes desde awk";
  if (/\bfind\b[^;&|]*\s-(exec|execdir|ok|okdir)\s+(\S*\/)?(env\s+)?((ba|z|da|k|a)?sh|fish|python[\d.]*|perl|ruby|node|php|busybox)\b/.test(n)) return "corre guiones u órdenes con find";
  if (/\bNEXOS_PEDIDO\b/.test(n) || /(^|[;&|(]\s*|\s)env\s+(-[a-zA-Z]*i\b|--ignore-environment\b|-(\s|$))/.test(n) || /\bexec\s+-[a-z]*c\b/.test(n)) return "cambia el entorno del pedido";
  // El código del sistema: lo que se cambie ahí lo aplica nexos-apply como administrador en el próximo cambio de apps
  // (hasta que el flake sea de root, auditoría C2). Desde la terminal del agente, se pregunta.
  if (tocaFlake(n, casa, cwd)) return "toca el código del sistema (se aplicaría como administrador)";
  const programa = PROGRAMA.exec(n);
  if (programa || /\/sys\/fs\/cgroup\b|\bcgroup\.procs\b/.test(n) || /\b(busctl|gdbus|dbus-send|qdbus)\b[^;&|]*systemd1?\b/.test(n)
    || /\.config\/(systemd|autostart)\b|\/etc\/(systemd|cron)/.test(n)
    || /\bsystemctl\b[^;&|]*--user\b[^;&|]*\b(link|edit|enable|set-environment|import-environment|daemon-reload|revert|preset)\b/.test(n)) {
    return "deja algo corriendo o programado fuera del pedido";
  }
  // Ejecutar código que se arma al vuelo: algo que entra por una tubería a un intérprete, eval, o un "sh -c" con lo que
  // devuelve otra orden (auditoría A3: no solo curl | sh).
  if (/\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b|\b(curl|wget)\b[^|;&]*\|\s*(sudo\s+)?(python3?|perl|ruby|node)\b/.test(n)
    || /\b(ba|z)?sh\s+(-c\s+)?["']?\$\((curl|wget)\b|\b(ba|z)?sh\s+<\(\s*(curl|wget)\b|source\s+<\(\s*(curl|wget)\b/.test(n)) return "baja algo de internet y lo ejecuta";
  if (/\|\s*(sudo\s+)?(ba|z|da|k)?sh(\s+-s)?\s*($|[;&|)])/.test(n) || /\|\s*(sudo\s+)?(python3?|perl|ruby|node)\s*(-\s*)?($|[;&|)])/.test(n)
    || /(^|[;&|(]\s*)eval\s/.test(n) || /\b(ba|z|da|k)?sh\s+-c\s+["']?[^"']*(\$\(|`)/.test(n) || /\bbase64\s+(-d|--decode)\b/.test(n) && /\b(sh|bash|python3?|eval|exec)\b/.test(n)) {
    return "ejecuta código que se arma al vuelo";
  }
  // Código en línea de un intérprete (python3 -c, perl -e, node -e…, o un heredoc): no se puede leer como una orden; se
  // pregunta si usa la red, lanza procesos, borra o se esconde (auditoría A3).
  const enLinea = /\b(python3?|perl|ruby|node|php)\s+(-[a-zA-Z]*[ceE]\b|-\s*<<|-r\b)|\b(python3?|perl|ruby|node)\s*<<|\b(ba|z)?sh\s+-s\b/.test(n);
  if (enLinea && ENTRADA_RIESGOSA.test(c)) return `corre código en línea que ${MOTIVO_ENTRADA}`;
  if (enLinea && CODIGO_RIESGOSO.test(c)) {
    return "corre código en línea que usa la red, lanza procesos o borra";
  }
  // Formatear, reparticionar, borrar puntos de restauración.
  if (/\b(mkfs(\.\w+)?|wipefs|fdisk|sfdisk|cfdisk|parted|gdisk|sgdisk|cryptsetup|shred)\b/.test(n) || /\bdd\b[^;&|]*\bof=\/dev\//.test(n)) return "formatea o reparticiona un disco";
  if (/\/\.snapshots\b|\bbtrfs\s+subvolume\s+delete\b|\bsnapper\b.*\bdelete\b|\bnix-collect-garbage\s+-d\b|\bnix-env\b.*--delete-generations/.test(n)) return "borra puntos de restauración o generaciones";
  // Sacar datos de la máquina: cualquier curl o wget que manda un cuerpo (no solo -d @archivo: también -d "$(cat …)"),
  // o que arma la dirección con lo que devuelve otra orden; y las conexiones crudas (auditoría A3).
  if (/\bcurl\b.*(\s-T\b|--upload-file|\s-F\b|--form(-string)?\b|--data(-binary|-raw|-urlencode|-ascii)?\b|\s-d\b|--json\b|\s-X\s*(POST|PUT|PATCH)\b)/.test(n)
    || /\bwget\b.*--(post|body)-(file|data)/.test(n)) return "sube archivos o datos a un servidor";
  if (/\b(curl|wget)\b[^;&|]*(\$\(|`)/.test(n)) return "manda a internet datos que arma otra orden";
  if (/\b(nc|ncat|netcat|socat|telnet)\b\s+\S/.test(n) || /\/dev\/(tcp|udp)\//.test(n)) return "abre una conexión de red cruda";
  if (/\b(scp|sftp)\b/.test(n) || /\brsync\b[^;&|]*\s[\w.-]+@?[\w.-]*:/.test(n) || /\brclone\s+(copy|sync|move|copyto|moveto)\b/.test(n)) return "copia archivos a otra máquina";
  if (/\b(sendmail|mutt|msmtp|swaks|mailx?)\b/.test(n) || /\bgit\s+push\b/.test(n)) return "manda datos fuera de la máquina (correo o git push)";
  // sudo, siempre, también con los ayudantes de NexOS: nexos-apply arma el sistema como administrador (revisión 1, 1.6;
  // instalar y quitar apps van por sus herramientas, no por la terminal del agente).
  if (/(?:^|[;&|(]\s*|\bthen\s+|\bdo\s+|\bexec\s+)sudo\b/.test(n)) return "usa sudo";
  // sudo por cualquier camino (revisión del 10-dic: el Local instaló LibreOffice sin preguntar): con ruta
  // (/run/wrappers/bin/sudo), entre comillas o partido ("su""do", \sudo), detrás de env o command. Y los ayudantes de
  // administrador que sudo deja correr sin clave (nexos-apply instala y aplica el sistema; nexos-snapshot restaura):
  // desde la terminal del agente, siempre con la persona.
  const sinComillasN = n.replace(/["'\\]/g, "");
  if (/(^|[^\w-])sudo([^\w-]|$)/.test(sinComillasN)) return "usa sudo";
  if (/(^|[^\w-])(nexos-apply|nexos-snapshot)([^\w-]|$)|\/run\/wrappers\//.test(sinComillasN)) return "usa los ayudantes de administrador de NexOS (instalar, aplicar o restaurar el sistema)";
  // Una orden cuyo nombre se arma al vuelo ($x, $(…), `…` en el lugar del programa) puede ser cualquiera, también sudo.
  if (new RegExp(`${INICIO}${ENVOLTORIOS}(\\$|\\x60)`).test(n)) return "corre una orden cuyo nombre se arma al vuelo";
  if (/(^|[;&|(]\s*)(doas|pkexec|run0)\s/.test(n) || /(^|[;&|(]\s*)su(\s+-\S*)*(\s+-c\b|\s+root\b|\s*$|\s*[;&|])/.test(n)) return "pide permisos de administrador";
  // Borrar de forma recursiva fuera de las carpetas de trabajo.
  for (const seg of n.split(/;|&&|\|\||\|/)) {
    const t = seg.trim().split(/\s+/);
    const i = t.findIndex((w) => w === "rm" || w.endsWith("/rm"));
    if (i >= 0) {
      const args = t.slice(i + 1);
      const recursivo = args.some((a) => /^-[a-zA-Z]*[rR]/.test(a) || a === "--recursive");
      if (recursivo) {
        const rutas = args.filter((a) => !a.startsWith("-"));
        if (!rutas.length || rutas.some((r) => !borrableSinPreguntar(r, casa))) return `borra de forma recursiva ${rutas.join(" ") || "algo"}`;
      }
    }
    if (/\bfind\b/.test(seg) && /\s-delete\b|-exec(dir)?\s+(\S*\/)?rm\b/.test(seg)) return "borra archivos con find";
    if (/\bxargs\b.*\brm\b/.test(seg) && /\s-[a-zA-Z]*[rR]|--recursive/.test(seg)) return "borra de forma recursiva con xargs";
  }
  if (/\brsync\b.*--delete/.test(n)) return "borra en el destino con rsync --delete";
  // Las rutas de la orden contra las zonas (la raíz del núcleo, el estado del panel, la clave, las credenciales y el
  // flake), con comodines, variables, lo relativo y los enlaces (auditoría final, C1). Va al final: los motivos de arriba
  // dicen mejor qué hace la orden.
  const zona = revisarRutas(c, casa, cwd);
  if (zona) return zona;
  return revisarGuiones(c, casa, cwd, profundidad);
}

// ---------- Los mismos frenos para Claude y Codex (auditoría del 9-dic, C1) ----------
// Los CLI de la nube tienen su propia terminal y sus propias herramientas de archivos: el gancho previo a cada herramienta
// (nexos-freno, servidor/freno.ts) le pregunta a esta función antes de que corran.

/** ¿La ruta cae en una carpeta de credenciales o sesiones? Vale con ~, $HOME, la ruta completa o relativa a la casa. */
export function tocaCredenciales(ruta: string, casa = homedir()): string | null {
  const r = ruta.trim().replace(/^["']|["']$/g, "").replace(/^~(?=\/|$)/, casa).replace(/^\$\{?HOME\}?(?=\/|$)/, casa);
  for (const c of CREDENCIALES) {
    const rel = c.slice(2); // sin "~/"
    if (r === `${casa}/${rel}` || r.startsWith(`${casa}/${rel}/`) || r === rel || r.startsWith(`${rel}/`) || r === `./${rel}` || r.startsWith(`./${rel}/`)) return c;
  }
  return null;
}

const HERRAMIENTAS_DE_TERMINAL = /^(Bash|shell|local_shell|exec_command)$/i;
const HERRAMIENTAS_DE_ARCHIVOS = /^(Read|Write|Edit|MultiEdit|NotebookEdit|Grep|Glob|LS|read_file|write_file|edit_file|list_dir)$/i;

/** La decisión del freno para una herramienta de un CLI: el motivo si hay que preguntarle a la persona, o null. */
export function decidirFreno(herramienta: string, entrada: Record<string, unknown>, casa = homedir(), cwd?: string): string | null {
  const e = entrada ?? {};
  if (HERRAMIENTAS_DE_TERMINAL.test(herramienta)) {
    // Codex puede mandar la orden como lista: ["bash", "-lc", "<guion>"]; lo que se mira es el guion.
    const lista = Array.isArray(e.command) ? (e.command as unknown[]).map(String) : null;
    const cmd = lista
      ? (lista.length >= 3 && /(^|\/)(ba|z|da)?sh$/.test(lista[0]) && /^-[a-z]*c$/.test(lista[1]) ? lista.slice(2).join(" ") : lista.join(" "))
      : String(e.command ?? e.cmd ?? "");
    const donde = [e.workdir, e.cwd, cwd].find((v): v is string => typeof v === "string" && v.startsWith("/")) ?? casa;
    return cmd ? frenoComando(cmd, casa, donde) : null;
  }
  if (HERRAMIENTAS_DE_ARCHIVOS.test(herramienta)) {
    for (const k of ["file_path", "path", "notebook_path", "glob", "pattern"]) {
      const v = e[k];
      if (typeof v !== "string") continue;
      const c = tocaCredenciales(v, casa);
      if (c) return `lee o cambia credenciales o sesiones (${c})`;
      if (/\/run\/user\/\d+\/nexos\b|nexos\/token\b/.test(v)) return "lee o toca la clave del panel";
      // La raíz del núcleo, el estado del panel, la clave, las credenciales y el flake: también con comodines (el patrón de
      // Glob), por un enlace (~/Cerebro/..) o relativo a la carpeta del motor.
      const zona = tocaNucleo(v) ?? rutaProtegida(v, casa, cwd ?? casa);
      if (zona) return zona;
      if (k !== "glob" && k !== "pattern" && /^(Write|Edit|MultiEdit|NotebookEdit|write_file|edit_file)$/i.test(herramienta)
        && (v.startsWith(`${casa}/.local/share/nexos/agente`) || /(^|\/)(panel\.md|mcp-claude[\w-]*\.json|claude-ajustes\.json)$/.test(v))) return "cambia las instrucciones o la configuración del agente";
      if (k !== "glob" && k !== "pattern" && /^(Write|Edit|MultiEdit|write_file|edit_file)$/i.test(herramienta)
        && /(^|\/)\.config\/(systemd|autostart)(\/|$)|^\/etc\//.test(v.replace(/^~(?=\/)/, casa))) return "deja algo programado para correr fuera del pedido";
      if (k !== "glob" && k !== "pattern" && /^(Write|Edit|MultiEdit|NotebookEdit|write_file|edit_file)$/i.test(herramienta)) {
        const abs = resolve(cwd ?? casa, v.replace(/^~(?=\/|$)/, casa).replace(/^\$\{?HOME\}?(?=\/|$)/, casa));
        const f = carpetaFlake(casa);
        if (abs === f || abs.startsWith(f + "/")) return "cambia el código del sistema (se aplicaría como administrador)";
      }
    }
    // Buscar en toda la casa (o más arriba) recorre también las carpetas de credenciales (revisión 1, 1.6).
    if (/^(Grep|Glob|LS|list_dir|search)$/i.test(herramienta)) {
      const donde = String(e.path ?? "").replace(/\/+$/, "").replace(/^~$/, casa);
      if (donde && (donde === casa || casa.startsWith(donde + "/") || donde === "/" || donde === "$HOME")) return "busca en toda la casa, incluidas las credenciales";
      // Una carpeta que contiene una zona (la raíz del núcleo, el estado del panel, ~/.config…): la recorre entera.
      const recorre = donde ? rutaProtegida(donde, casa, cwd ?? casa, true) : null;
      if (recorre) return recorre;
    }
    return null;
  }
  // Leer una página con un dato metido en la dirección también saca datos de la máquina (revisión 1, 1.6).
  if (/^(WebFetch|web_fetch|fetch)$/i.test(herramienta)) {
    const url = String(e.url ?? e.uri ?? "");
    try {
      const u = new URL(url);
      const partes = [...u.pathname.split("/"), ...[...u.searchParams.values()], u.hash.slice(1)];
      if (partes.some((p) => /^[A-Za-z0-9+/=_-]{40,}$/.test(p)) || u.search.length > 300) return "manda a internet algo que parece un dato (en la dirección)";
    } catch { /* no es una dirección */ }
    return null;
  }
  if (herramienta === "apply_patch") {
    const texto = String(e.patch ?? e.input ?? e.command ?? "");
    for (const m of texto.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)) {
      const c = tocaCredenciales(m[1], casa);
      if (c) return `cambia credenciales o sesiones (${c})`;
      const abs = resolve(cwd ?? casa, m[1].trim().replace(/^~(?=\/|$)/, casa));
      const f = carpetaFlake(casa);
      if (abs === f || abs.startsWith(f + "/")) return "cambia el código del sistema (se aplicaría como administrador)";
    }
  }
  return null;
}
