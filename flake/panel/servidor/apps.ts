// Control de cualquier app (docs/control-de-apps-spec.md). Lo del panel que no es una herramienta suelta:
// - `app`: los controles de la ventana por la accesibilidad (escalón 3), con nexos-app (Python, AT-SPI);
// - escribir en la ventana que estaba antes de la isla ("escribe esto", sección 6) y los atajos con comprobación;
// - abrir un archivo con su app al final, una sola vez, y ofrecer instalar la app que falta con una sola pregunta (4.1).
import { existsSync, statSync, readFileSync } from "node:fs";
import { join, basename, extname } from "node:path";
import { homedir } from "node:os";
import { correr, esperar, normalizar, cortar } from "./util.ts";
import { HECHO, NO_SE_PUDO, ventanas as listaVentanas } from "./control.ts";
import { asegurarFocoAjeno } from "./foco.ts";
import type { Contexto, ResultadoHerramienta } from "./herramientas.ts";
import { entradaDeArchivo, pesoTexto, carpetaXdg } from "./capacidades.ts";
import { anotarManejada } from "./control-verificado.ts";
import { REGLAS, reglasDe, motivoVentana, motivoArchivo, frenoEscribir, ventanaConFoco, idsVentanas, cerrarLoQueNoSeAbre, rechazo, terminalesDelInventario } from "./manos.ts";
import type { Quien } from "./manos.ts";

const NEXOS_APP = process.env.NEXOS_APP_BIN ?? "/run/current-system/sw/bin/nexos-app";

/** Los emuladores de terminal del inventario (manos.ts). */
export function terminales(): string[] {
  try {
    const d = JSON.parse(readFileSync(join(homedir(), ".local/share/nexos/inventario.json"), "utf8")) as { apps?: Array<{ id: string; exec: string; categorias: string }> };
    return terminalesDelInventario(d.apps ?? []);
  } catch { return []; }
}

/** Las reglas de las manos (manos.ts) para nexos-app, que vuelve a mirar la ventana justo antes de escribir o accionar.
 *  Para la persona (una orden suya, directa en la isla), sin las de las terminales: nunca queda vacía (nexos-app, con la
 *  lista vacía, frena igual las terminales). */
export function reglasParaNexosApp(quien: Quien = "agente"): string {
  const t = quien === "agente" ? terminales() : [];
  return JSON.stringify([...reglasDe(quien).map((r) => ({ clase: r.clase.source, titulo: r.titulo?.source ?? null, motivo: r.motivo, escribir: r.escribir, clic: r.clic })),
    ...(t.length ? [{ clase: `(^|\\.)(${t.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(\\.|$)`, titulo: null, motivo: REGLAS[REGLAS.length - 1].motivo, escribir: true, clic: true }] : [])]);
}

function env(quien: Quien = "agente"): NodeJS.ProcessEnv {
  return { ...process.env, DISPLAY: process.env.DISPLAY ?? ":0", XAUTHORITY: process.env.XAUTHORITY ?? join(homedir(), ".Xauthority"), NEXOS_MANOS: reglasParaNexosApp(quien) };
}

export type RespuestaApp = { ok: boolean; texto: string; riesgo?: string; nombre?: string; sin_accion?: boolean; centro?: [number, number];
  sin_accesibilidad?: boolean; contrasena?: boolean; sin_comprobar?: boolean; cantidad?: number; menus?: string[] };

/** ¿La pantalla está bloqueada (salvapantallas activo)? Ahí el teclado y el mouse van al cuadro de desbloqueo, nunca a la
 *  app: no se escribe, no se aprietan teclas ni se acciona nada (equipo de prueba, 10-dic). Por D-Bus, sin depender del
 *  idioma de la sesión. Si no se puede saber, se sigue como siempre. */
export async function pantallaBloqueada(): Promise<boolean> {
  const r = await correr("dbus-send", ["--session", "--print-reply", "--dest=org.xfce.ScreenSaver", "/org/xfce/ScreenSaver", "org.xfce.ScreenSaver.GetActive"],
    { timeoutMs: 3000, env: env() });
  return r.codigo === 0 && /boolean true/.test(r.salida);
}

export const BLOQUEADA = `${NO_SE_PUDO}la pantalla está bloqueada: lo que escriba o toque iría al cuadro de desbloqueo. Que la persona la desbloquee y lo pido de nuevo.`;

export function hayNexosApp(): boolean {
  return existsSync(NEXOS_APP);
}

/** Corre nexos-app y entrega su JSON (siempre un objeto con ok y texto). */
export async function nexosApp(args: string[], ctx?: Pick<Contexto, "señal">, timeoutMs = 45_000, quien: Quien = "agente"): Promise<RespuestaApp> {
  const r = await correr(NEXOS_APP, args, { timeoutMs, señal: ctx?.señal, env: env(quien) });
  const linea = r.salida.trim().split("\n").filter(Boolean).pop() ?? "";
  try {
    const d = JSON.parse(linea) as RespuestaApp;
    if (typeof d.texto === "string") return d;
  } catch { /* salida no JSON */ }
  return { ok: false, texto: `${NO_SE_PUDO}nexos-app no respondió bien (código ${r.codigo}${r.cortado ? ", cortado por tiempo" : ""}): ${cortar((r.error || r.salida).trim(), 300)}` };
}

export type Protecciones = {
  /** La persona movió el mouse mientras el agente manejaba la pantalla: pregunta si sigue (herramientas.ts). */
  pausa: (ctx: Contexto) => Promise<ResultadoHerramienta | null>;
  /** ¿Hay una tarjeta de permiso esperando a la persona? Mientras tanto no se acciona nada (frenos, revisión 3, 3.2). */
  pendiente: () => Promise<boolean>;
  recordar: (ctx: Contexto) => Promise<void>;
  despertar: (ctx: Contexto) => Promise<void>;
};

const txt = (v: unknown) => (v === undefined || v === null ? "" : String(v));

/** La herramienta `app` (spec 5.3): leer, clic, escribir, menu y elegir sobre la ventana activa o la que se nombre. */
export async function accionApp(a: Record<string, unknown>, ctx: Contexto, p: Protecciones): Promise<ResultadoHerramienta> {
  if (!hayNexosApp()) return { ok: false, texto: `${NO_SE_PUDO}este sistema no tiene nexos-app (la lectura de controles llega con la actualización de NexOS).` };
  const accion = normalizar(txt(a.accion)).trim() || "leer";
  const ventana = txt(a.ventana).trim();
  const n = a.n === undefined || a.n === null || a.n === "" ? 0 : Math.round(Number(a.n)) || 0;
  const nombre = txt(a.nombre ?? a.texto).trim();
  // Leer anda con la pantalla bloqueada; accionar no (el foco es del cuadro de desbloqueo). Antes de tocar el foco.
  if (accion !== "leer" && (await pantallaBloqueada())) return { ok: false, texto: BLOQUEADA };
  // Sin ventana nombrada, se trabaja sobre la app de la persona: si la isla tiene el foco, vuelve a la anterior.
  if (!ventana) {
    const f = await asegurarFocoAjeno();
    if (!f.id) return { ok: false, texto: `${NO_SE_PUDO}no hay ninguna ventana de app abierta (fuera de la isla).` };
  }
  const base = ventana ? ["--ventana", ventana] : [];
  const sel = n ? ["--n", String(n)] : nombre ? ["--nombre", nombre] : [];
  if (accion === "leer") {
    const filtro = txt(a.buscar ?? a.nombre).trim();
    const r = await nexosApp(["leer", ...base, ...(filtro ? ["--buscar", filtro] : []), ...(a.todo === true ? ["--todo"] : [])], ctx);
    return { ok: r.ok, texto: cortar(r.texto, 7000) };
  }
  if (!["clic", "escribir", "menu", "elegir"].includes(accion)) return { ok: false, texto: `${NO_SE_PUDO}acción desconocida: ${txt(a.accion)}. Usa leer, clic, escribir, menu o elegir.` };
  if (accion !== "menu" && !sel.length) return { ok: false, texto: `${NO_SE_PUDO}falta n (el número según leer) o nombre (el del control).` };
  if (await p.pendiente()) return { ok: false, texto: `${NO_SE_PUDO}la persona tiene una pregunta por contestar en la isla. Espera su respuesta; no acciones controles mientras tanto.` };
  // Las manos (manos.ts): ni la terminal, ni el diálogo de ejecutar, ni lo que crea atajos o lanzadores con una orden.
  const prohibida = await ventanaProhibida(ventana, accion === "escribir" ? "escribir" : "clic");
  if (prohibida) return { ok: false, texto: prohibida };
  const antesIds = await idsVentanas();
  await ctx.antesDePantalla?.().catch(() => {});
  const args = accion === "clic" ? ["clic", ...base, ...sel]
    : accion === "escribir" ? ["escribir", ...base, ...sel, "--valor", txt(a.valor)]
    : accion === "menu" ? ["menu", ...base, "--camino", txt(a.camino ?? a.nombre ?? a.texto)]
    : ["elegir", ...base, ...sel, "--opcion", txt(a.opcion ?? a.valor)];
  let r = await nexosApp(args, ctx);
  // Botones de borrar, enviar, pagar o publicar: el permiso lo pide el panel, no el modelo (spec 9, criterio 21).
  if (!r.ok && r.riesgo) {
    const quien = r.nombre ?? nombre;
    const permitido = await ctx.confirmar(`${accion === "menu" ? "Elegir" : "Accionar"} «${quien}»`, `En ${ventana || "la ventana activa"}: es ${r.riesgo}.`);
    if (!permitido) return { ok: false, texto: `${NO_SE_PUDO}la persona no permitió accionar «${quien}» (${r.riesgo}). No lo intentes por otra vía.` };
    r = await nexosApp([...args, "--permitido"], ctx);
  }
  // Un control sin acción: un clic con el mouse en su centro, con la protección de siempre (sección 5.3).
  if (!r.ok && r.sin_accion && r.centro) {
    const pausa = await p.pausa(ctx);
    if (pausa) return pausa;
    await p.despertar(ctx);
    const antes = await listaVentanas().catch(() => []);
    await correr("xdotool", ["mousemove", String(r.centro[0]), String(r.centro[1]), "click", "1"], { timeoutMs: 5000, env: env() });
    await p.recordar(ctx);
    await esperar(600);
    const despues = await listaVentanas().catch(() => []);
    const activaAntes = antes.find((v) => v.activa), activaDespues = despues.find((v) => v.activa);
    const cambio = despues.length !== antes.length ? `cambió la cantidad de ventanas (${antes.length} → ${despues.length})`
      : activaAntes?.titulo !== activaDespues?.titulo ? `ahora está al frente «${activaDespues?.titulo ?? "?"}»` : "";
    return cambio
      ? { ok: true, texto: `${HECHO}hice clic con el mouse en «${r.nombre}» (no tenía acción): ${cambio}.` }
      : { ok: false, texto: `${NO_SE_PUDO}hice clic con el mouse en «${r.nombre}» (no tenía acción) y no vi cambios en las ventanas. Lee de nuevo para ver.` };
  }
  const cerrado = await cerrarLoQueNoSeAbre(antesIds);
  if (cerrado) return { ok: false, texto: cerrado };
  // Manejada por la accesibilidad y comprobado el cambio: queda anotada como verificada en este equipo (Capacidades).
  if (r.ok) anotarManejada((await ventanaConFoco())?.clase ?? "");
  return { ok: r.ok, texto: r.texto };
}

/** La ventana sobre la que va a actuar `app`: la nombrada (todas las que coinciden) o la que tiene el foco. Un texto de
 *  rechazo si alguna no se puede usar o si no se sabe cuál es. */
async function ventanaProhibida(ventana: string, uso: "escribir" | "clic"): Promise<string | null> {
  const t = terminales();
  if (!ventana) return frenoEscribirO(uso, t);
  const q = normalizar(ventana);
  const lista = await listaVentanas().catch(() => null);
  if (!lista) return rechazo("no pude ver qué ventanas hay (podría ser una terminal)", "accionar esa ventana");
  for (const v of lista.filter((w) => normalizar(w.titulo).includes(q) || normalizar(w.app).includes(q) || w.clase.toLowerCase().includes(q))) {
    const m = motivoVentana(v, uso, t);
    if (m) return rechazo(`«${v.titulo || v.app}» ${m}`, uso === "escribir" ? "escribir ahí" : "accionar esa ventana");
  }
  return null;
}

async function frenoEscribirO(uso: "escribir" | "clic", t: string[]): Promise<string | null> {
  if (uso === "escribir") return frenoEscribir(t);
  const v = await ventanaConFoco();
  if (!v) return rechazo("no sé qué ventana tiene el foco (podría ser una terminal)", "accionar esa ventana");
  const m = motivoVentana(v, "clic", t);
  return m ? rechazo(`«${v.titulo || v.clase}» ${m}`, "accionar esa ventana") : null;
}

/** "Escribe esto" y teclado escribir: en la ventana que estaba antes de la isla, nunca en una contraseña, con tildes. */
export async function escribirEnVentana(texto: string, ctx: Contexto, opciones: { enter?: boolean } = {}): Promise<ResultadoHerramienta> {
  if (!texto) return { ok: false, texto: `${NO_SE_PUDO}falta el texto.` };
  if (await pantallaBloqueada()) return { ok: false, texto: BLOQUEADA };
  const f = await asegurarFocoAjeno();
  if (!f.id) return { ok: false, texto: `${NO_SE_PUDO}no hay ninguna ventana donde escribir (fuera de la isla). Abre la app y pídemelo de nuevo.` };
  // Las manos (manos.ts): nunca en una terminal, el diálogo de ejecutar ni lo que corre órdenes. nexos-app lo vuelve a
  // mirar justo antes de escribir (la ventana pudo cambiar en el medio). La terminal, sí, si lo pidió la persona directo en
  // la isla (ctx.ordenDeLaPersona: solo lo pone atenderDirecto); lo que llega de un motor o de un agente, nunca.
  const quien: Quien = ctx.ordenDeLaPersona === true ? "persona" : "agente";
  const frenado = await frenoEscribir(terminales(), undefined, quien);
  if (frenado) return { ok: false, texto: frenado };
  const antesIds = await idsVentanas();
  await ctx.antesDePantalla?.().catch(() => {});
  if (hayNexosApp()) {
    const r = await nexosApp(["tipear", "--valor", texto, ...(opciones.enter ? ["--enter"] : [])], ctx, 60_000, quien);
    const cerrado = opciones.enter ? await cerrarLoQueNoSeAbre(antesIds) : null;
    return cerrado ? { ok: false, texto: cerrado } : { ok: r.ok, texto: r.texto };
  }
  // Sin nexos-app (sistema anterior): tecla por tecla, como siempre.
  const r = await correr("xdotool", ["type", "--delay", "20", "--clearmodifiers", "--", texto], { timeoutMs: 120_000, env: env(), señal: ctx.señal });
  if (r.codigo === 0 && opciones.enter) await correr("xdotool", ["key", "--clearmodifiers", "Return"], { timeoutMs: 5000, env: env() });
  return r.codigo === 0
    ? { ok: true, texto: `${HECHO}escribí «${cortar(texto, 80)}» en «${f.titulo}»${opciones.enter ? " y apreté Enter" : ""}.` }
    : { ok: false, texto: `${NO_SE_PUDO}xdotool falló en «${f.titulo}»: ${(r.error || r.salida).trim()}` };
}

/** Un atajo de teclado con la comprobación de la spec (sección 7). */
export async function teclaEnVentana(teclas: string, ctx: Contexto): Promise<ResultadoHerramienta | null> {
  if (!hayNexosApp()) return null;
  if (await pantallaBloqueada()) return { ok: false, texto: BLOQUEADA };
  const f = await asegurarFocoAjeno();
  if (!f.id) return { ok: false, texto: `${NO_SE_PUDO}no hay ninguna ventana de app al frente (fuera de la isla).` };
  // Ninguna tecla a una terminal ni a lo que corre órdenes (manos.ts); si el atajo abre el diálogo de ejecutar o la
  // configuración de los atajos, se cierra.
  const frenado = await frenoEscribir(terminales());
  if (frenado) return { ok: false, texto: frenado };
  const antesIds = await idsVentanas();
  await ctx.antesDePantalla?.().catch(() => {});
  const r = await nexosApp(["tecla", "--teclas", teclas], ctx);
  const cerrado = await cerrarLoQueNoSeAbre(antesIds);
  return cerrado ? { ok: false, texto: cerrado } : { ok: r.ok, texto: r.texto };
}

// ---------- Abrir un archivo con su app, al final (spec 4.1 y 7) ----------

/** La ruta del archivo. Un nombre suelto ("Nota.docx") se busca en las carpetas de la persona: Documentos, Descargas,
 *  Escritorio, Imágenes y la casa (equipo de prueba, 10-dic: el Local pidió abrir "Nota.docx" sin ruta). */
export function rutaReal(ruta: string, casa = homedir()): string {
  const r = ruta.trim().replace(/^["'«]|["'»]$/g, "");
  if (r.startsWith("~/")) return join(casa, r.slice(2));
  if (r.startsWith("/") || r.includes("/")) return r;
  for (const d of ["DOCUMENTS", "DOWNLOAD", "DESKTOP", "PICTURES"]) {
    const c = carpetaXdg(d, casa);
    if (c && existsSync(join(c, r))) return join(c, r);
  }
  return existsSync(join(casa, r)) ? join(casa, r) : r;
}

/** "Nota.docx", "foto.png": un nombre con extensión de archivo, no una app ni un sitio. */
export const pareceArchivo = (t: string) => /\.(docx?|xlsx?|pptx?|odt|ods|odp|rtf|pdf|txt|md|csv|png|jpe?g|webp|gif|svg|blend|xcf|mp3|mp4|mkv|zip)$/i.test(t.trim());

/** Busca el .desktop por su id en las carpetas de apps del sistema y de la persona. */
function existeDesktop(id: string): boolean {
  const dirs = [...(process.env.XDG_DATA_DIRS ?? "/run/current-system/sw/share").split(":"), join(homedir(), ".local/share"), "/run/current-system/sw/share",
    `/etc/profiles/per-user/${process.env.USER ?? ""}/share`];
  return dirs.some((d) => d && existsSync(join(d, "applications", id)));
}

/** El título de una ventana nombra el archivo (sin extensión, sin tildes, sin mayúsculas). */
export function tituloNombraArchivo(titulo: string, archivo: string): boolean {
  const base = normalizar(basename(archivo, extname(archivo))).trim();
  return !!base && normalizar(titulo).includes(base);
}

export async function abrirArchivo(ruta0: string, ctx: Contexto, instalar: (paquete: string) => Promise<ResultadoHerramienta>): Promise<ResultadoHerramienta> {
  const ruta = rutaReal(ruta0);
  if (!ruta || !existsSync(ruta)) return { ok: false, texto: `${NO_SE_PUDO}no existe el archivo ${ruta0}.` };
  if (statSync(ruta).isDirectory()) {
    // Una carpeta: el gestor de archivos.
    const antes = new Set((await listaVentanas().catch(() => [])).map((v) => v.id));
    await correr("systemd-run", ["--user", "--scope", "--collect", "--quiet", "--unit", `nexos-carpeta-${Date.now()}`, "xdg-open", ruta], { timeoutMs: 10_000, env: env() });
    for (let i = 0; i < 20; i++) {
      await esperar(500);
      const v = (await listaVentanas().catch(() => [])).find((w) => !antes.has(w.id) || tituloNombraArchivo(w.titulo, ruta + ".x"));
      if (v) return { ok: true, texto: `${HECHO}abrí la carpeta ${basename(ruta)}: ventana «${v.titulo}».` };
    }
    return { ok: false, texto: `${NO_SE_PUDO}pedí abrir la carpeta ${ruta} pero no vi la ventana en 10 s.` };
  }
  const nombre = basename(ruta);
  const mime = (await correr("xdg-mime", ["query", "filetype", ruta], { timeoutMs: 5000, env: env() })).salida.trim();
  // Un programa o un lanzador (.desktop) se ejecutaría como la persona, fuera de la jaula del agente (manos.ts).
  const programa = motivoArchivo(ruta, mime, (statSync(ruta).mode & 0o111) !== 0);
  if (programa) return { ok: false, texto: rechazo(`«${nombre}» ${programa}`, "abrir ese archivo") };
  let app = mime ? (await correr("xdg-mime", ["query", "default", mime], { timeoutMs: 5000, env: env() })).salida.trim().split(";")[0] : "";
  if (app && !existeDesktop(app)) app = "";
  // La app que hace falta y no está (suite de oficina, Blender, GIMP): una sola pregunta, con el peso (criterio 10).
  const falta = entradaDeArchivo(ruta);
  if (falta && !falta.instalada && falta.paquete) {
    const si = await ctx.confirmar(`Instalar ${falta.nombre}`,
      `Para ver «${nombre}» hace falta ${falta.nombre} (${pesoTexto(falta)}). ¿La instalo y lo abro? El archivo ya está guardado.`,
      { si: "Instalar", no: "Ahora no", instalar: [falta.id] });
    if (!si) return { ok: true, texto: `${HECHO}el archivo quedó en ${ruta}; no lo abrí: para verlo hace falta ${falta.nombre} (${pesoTexto(falta)}) y la persona dijo que ahora no.` };
    ctx.progreso?.(`Instalando ${falta.nombre}...`);
    const r = await instalar(falta.paquete);
    // Con el paquete instalado, el lanzador lo elige xdg-open (la asociación de la app nueva).
    if (!r.ok) return { ok: false, texto: `${NO_SE_PUDO}no se pudo instalar ${falta.nombre}: ${r.texto.split("\n")[0].replace(/^(HECHO|NO SE PUDO):\s*/, "")}` };
    app = "";
  }
  const antes = await listaVentanas().catch(() => []);
  const idsAntes = new Set(antes.map((v) => v.id));
  const lanzador = app ? ["/run/current-system/sw/bin/gtk-launch", app, ruta] : ["xdg-open", ruta];
  const r = await correr("systemd-run", ["--user", "--scope", "--collect", "--quiet", "--unit", `nexos-archivo-${Date.now()}`, ...lanzador], { timeoutMs: 15_000, env: env() });
  if (r.codigo !== 0) return { ok: false, texto: `${NO_SE_PUDO}no se pudo abrir «${nombre}»: ${(r.error || r.salida).trim()}` };
  // La primera vez, la suite de oficina o Blender tardan: hasta 45 s.
  for (let i = 0; i < 90; i++) {
    await esperar(500);
    const ahora = await listaVentanas().catch(() => []);
    const v = ahora.find((w) => tituloNombraArchivo(w.titulo, ruta) && (!idsAntes.has(w.id) || !antes.find((y) => y.id === w.id && y.titulo === w.titulo)));
    if (v) return { ok: true, texto: `${HECHO}abrí «${nombre}» en ${v.app}: ventana «${v.titulo}».` };
  }
  return { ok: false, texto: `${NO_SE_PUDO}pedí abrir «${nombre}»${app ? ` con ${app.replace(/\.desktop$/, "")}` : ""} pero en 45 s no apareció ninguna ventana que lo nombre.` };
}

/** ¿Este binario es una app de Electron? (su envoltorio de nix llama a electron). Para lanzarla con accesibilidad. */
export function esElectron(binario: string): boolean {
  try {
    const p = binario.startsWith("/") ? binario : (process.env.PATH ?? "").split(":").map((d) => join(d, binario)).find((f) => existsSync(f));
    if (!p) return false;
    const cabeza = readFileSync(p).subarray(0, 8192).toString("latin1");
    return /electron/i.test(cabeza);
  } catch { return false; }
}
