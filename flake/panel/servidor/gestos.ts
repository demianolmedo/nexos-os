// Control por gestos con la cámara (docs/gestos-camara-spec.md). nexos-gestos solo reconoce y cuenta qué vio; el panel
// ejecuta la acción con las herramientas que ya tiene (ventanas, volumen, MPRIS), la muestra en la isla y la registra.
// v2 (sección 13): mover la ventana con la pinza, desplazar con dos dedos, atajos por cantidad de dedos y el mini visor
// (nexos-gestos-visor, una ventana de Xlib abajo a la derecha). Las familias nuevas nacen apagadas.
// Apagado de fábrica: sin proceso ni cámara. Prendido, el motor corre como unidad transitoria de usuario, sin red
// (RestrictAddressFamilies=AF_UNIX y PrivateNetwork: IPAddressDeny no se aplica en unidades de usuario, probado en la
// equipo de prueba el 9-dic-2026), sin poder escribir en disco y con prioridad baja. Habla con el panel por stdin y stdout.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { rutas } from "./config.ts";
import { emitir } from "./eventos.ts";
import { entornoX, leerInventario } from "./herramientas.ts";
import { correr } from "./util.ts";
import { TITULO, lugarMiniVisor } from "./ventana.ts";

export type PreferenciaGestos = "apagados" | "automatico" | "siempre";
type Ev = { tipo: string; [k: string]: unknown };

const DIR_CONFIG = process.env.NEXOS_DIR_CONFIG ?? join(rutas.home, ".config", "nexos");
const ARCHIVO_PREF = join(DIR_CONFIG, "gestos");
const DIR_REGISTRO = join(rutas.estado, "gestos");
// Para probar sin rebuild (otro binario) y sin desenchufar (un archivo con 1 o 0 en lugar del cargador).
const BINARIO = process.env.NEXOS_GESTOS_BIN ?? "/run/current-system/sw/bin/nexos-gestos";
const BINARIO_VISOR = process.env.NEXOS_GESTOS_VISOR_BIN ?? "/run/current-system/sw/bin/nexos-gestos-visor";
const CORRIENTE_PRUEBA = process.env.NEXOS_GESTOS_CORRIENTE ?? "";
// Ventanas que un gesto nunca toca: la isla, el escritorio, las barras y el mini visor.
const CLASES_PROTEGIDAS = /(^|\.)(xfdesktop|xfce4-panel|plank|nexos-panel|nexos-gestos-visor)(\.|$)/i;

let preferencia: PreferenciaGestos = leerPreferencia();
let hijo: ChildProcess | null = null;
let parando = false;
let camara = false;
let motivoMotor = "";          // otra_app, ocupada, error (lo cuenta el motor)
let pausaUsuario = false;      // clic en el ícono, Super+Mayús+G
let pausaSistema = "";         // bateria, bloqueo o tapa (lo decide el panel)
let bloqueada = false;
let vigilancia: NodeJS.Timeout | null = null;
let monitorBloqueo: ChildProcess | null = null;
let reinicios: number[] = [];
let ultimoReproductor = "";
let cierre: { id: number; titulo: string } | null = null;
let abrirEscuchando: () => Promise<unknown> = async () => {};
let abrirGuiaEnLaIsla: (gesto?: string) => Promise<unknown> = async () => {};

// ---------- Ajustes (spec 12.4) y guía (12.2) ----------

/** Qué hace un atajo de contar dedos (spec 13.5). */
export type Atajo = { tipo: "ventanas" | "escritorio" | "app" | "sitio" | "nada"; valor?: string; nombre?: string };
export type AjustesGestos = {
  ventanas: boolean; musica: boolean; volumen: boolean; cerrar: boolean;
  sensibilidad: "estricta" | "normal" | "permisiva"; puno: 1 | 1.5 | 2.5; leyenda: boolean;
  // v2: familias nuevas, apagadas de fábrica (pasan a prendidas solo tras las pruebas de falsos, criterios 45 y 46).
  mover: boolean; desplazar: boolean; atajos: boolean;
  atajo1: Atajo; atajo3: Atajo; atajo4: Atajo;
  minivisor: "auto" | "fijo" | "nunca";
};
const FABRICA: AjustesGestos = {
  ventanas: true, musica: true, volumen: true, cerrar: true, sensibilidad: "normal", puno: 1.5, leyenda: true,
  mover: false, desplazar: false, atajos: false,
  atajo1: { tipo: "ventanas" }, atajo3: { tipo: "sitio", valor: "https://www.youtube.com", nombre: "YouTube" }, atajo4: { tipo: "nada" },
  minivisor: "auto",
};
const CUENTAS = [1, 3, 4] as const;
const ARCHIVO_AJUSTES = join(DIR_CONFIG, "gestos-ajustes.json");
const PRIMERA_VISTA = join(rutas.estado, "gestos-primera-vista");
let ajustes: AjustesGestos = leerAjustes();
let guiaAbierta = false;
let primeraPendiente = false;
// Qué familia prende o apaga cada gesto (la leyenda y los ajustes van por familia, no gesto por gesto).
const FAMILIA: Record<string, keyof AjustesGestos> = {
  ventana_siguiente: "ventanas", ventana_anterior: "ventanas", abrir_nexos: "ventanas", minimizar: "ventanas",
  cerrar_ventana: "cerrar", play_pausa: "musica", pista_siguiente: "musica", pista_anterior: "musica",
  volumen_sube: "volumen", volumen_baja: "volumen",
  desplazar_arriba: "desplazar", desplazar_abajo: "desplazar", atajo_1: "atajos", atajo_3: "atajos", atajo_4: "atajos",
};

function leerAjustes(): AjustesGestos {
  try {
    const a = JSON.parse(readFileSync(ARCHIVO_AJUSTES, "utf8")) as Partial<AjustesGestos>;
    return normalizarAjustes({ ...FABRICA, ...a });
  } catch {
    return { ...FABRICA };
  }
}

/** Un atajo válido o el de fábrica: apps por su id de escritorio y sitios solo http o https. */
function normalizarAtajo(v: unknown, defecto: Atajo): Atajo {
  if (!v || typeof v !== "object") return { ...defecto };
  const a = v as Record<string, unknown>;
  const tipo = String(a.tipo ?? "");
  const nombre = typeof a.nombre === "string" ? a.nombre.slice(0, 40) : undefined;
  if (tipo === "ventanas" || tipo === "escritorio" || tipo === "nada") return { tipo };
  if (tipo === "app" && typeof a.valor === "string" && /^[A-Za-z0-9._-]{1,120}$/.test(a.valor)) return { tipo, valor: a.valor, ...(nombre ? { nombre } : {}) };
  if (tipo === "sitio" && typeof a.valor === "string" && a.valor.length <= 2000) {
    try {
      const u = new URL(/^[a-z]+:\/\//i.test(a.valor) ? a.valor : `https://${a.valor}`);
      if (u.protocol === "https:" || u.protocol === "http:") return { tipo, valor: u.toString(), nombre: nombre || u.hostname.replace(/^www\./, "") };
    } catch { /* dirección inválida: el de fábrica */ }
  }
  return { ...defecto };
}

function normalizarAjustes(a: Record<string, unknown>): AjustesGestos {
  const b = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const sens = ["estricta", "normal", "permisiva"].includes(String(a.sensibilidad)) ? a.sensibilidad as AjustesGestos["sensibilidad"] : FABRICA.sensibilidad;
  const puno = [1, 1.5, 2.5].includes(Number(a.puno)) ? Number(a.puno) as AjustesGestos["puno"] : FABRICA.puno;
  const mini = ["auto", "fijo", "nunca"].includes(String(a.minivisor)) ? a.minivisor as AjustesGestos["minivisor"] : FABRICA.minivisor;
  return {
    ventanas: b(a.ventanas, true), musica: b(a.musica, true), volumen: b(a.volumen, true), cerrar: b(a.cerrar, true),
    sensibilidad: sens, puno, leyenda: b(a.leyenda, true),
    mover: b(a.mover, false), desplazar: b(a.desplazar, false), atajos: b(a.atajos, false),
    atajo1: normalizarAtajo(a.atajo1, FABRICA.atajo1), atajo3: normalizarAtajo(a.atajo3, FABRICA.atajo3), atajo4: normalizarAtajo(a.atajo4, FABRICA.atajo4),
    minivisor: mini,
  };
}

function atajoDe(n: number): Atajo {
  return n === 1 ? ajustes.atajo1 : n === 3 ? ajustes.atajo3 : ajustes.atajo4;
}

/** Cuentas de dedos con atajo: solo si la familia está prendida y la fila no dice "nada". */
function cuentasActivas(): number[] {
  return ajustes.atajos ? CUENTAS.filter((n) => atajoDe(n).tipo !== "nada") : [];
}

/** Manda al motor lo que rige en él (sensibilidad y tiempo del puño); las familias las filtra el panel. */
function enviarAlMotor(linea: string): void {
  // Nunca a un motor que se está yendo: escribir después de cerrar su entrada tiraría el panel entero.
  const e = hijo?.stdin;
  if (!e || parando || e.writableEnded || e.destroyed) return;
  try { e.write(linea + "\n"); } catch { /* el motor se fue: al volver recibe todo de nuevo */ }
}

function sincronizarMotor(): void {
  enviarAlMotor(`ajustes ${JSON.stringify({ sensibilidad: ajustes.sensibilidad, puno: ajustes.puno, mover: ajustes.mover, desplazar: ajustes.desplazar, atajos: cuentasActivas() })}`);
  enviarAlMotor(`visor ${guiaAbierta ? 1 : 0}`);
  enviarAlMotor(`practica ${guiaAbierta ? 1 : 0}`);
  enviarAlMotor(`mini ${ajustes.minivisor === "nunca" ? 0 : ajustes.minivisor}`);
  if (ajustes.minivisor === "nunca") pararVisor(); else visorDecir({ fijo: ajustes.minivisor === "fijo" });
}

/** Leyenda al armar (12.6): solo las familias prendidas. */
function leyenda(): { familia: string; texto: string }[] {
  const l: { familia: string; texto: string }[] = [];
  // El ícono dice la forma de la mano; el texto, qué hace (así entra en la isla de 560 px).
  if (ajustes.ventanas) l.push({ familia: "palma", texto: "ventanas" });
  if (ajustes.musica || ajustes.desplazar) l.push({ familia: "dos", texto: ajustes.musica && ajustes.desplazar ? "música y desplazar" : ajustes.musica ? "música" : "desplazar" });
  if (ajustes.volumen) l.push({ familia: "pulgar", texto: "volumen" });
  if (ajustes.cerrar) l.push({ familia: "puno", texto: "cerrar" });
  if (ajustes.mover) l.push({ familia: "pinza", texto: "mover" });
  if (cuentasActivas().length) l.push({ familia: "contar", texto: "atajos" });
  return l;
}

function leerPreferencia(): PreferenciaGestos {
  try {
    const v = readFileSync(ARCHIVO_PREF, "utf8").trim();
    if (v === "automatico" || v === "siempre") return v;
  } catch { /* sin archivo: apagados */ }
  return "apagados";
}

export function estadoGestos(): { preferencia: PreferenciaGestos; camara: boolean; pausa: string; activo: boolean; ajustes: AjustesGestos; guia: boolean; primera: boolean } {
  const pausa = preferencia === "apagados" ? "" : pausaUsuario ? "usuario" : pausaSistema || (camara ? "" : motivoMotor);
  return { preferencia, camara, pausa, activo: hijo !== null, ajustes, guia: guiaAbierta, primera: primeraPendiente };
}

function avisarEstado(): void {
  emitir({ tipo: "gestos_estado", ...estadoGestos() });
}

function linea(texto: string, extra: Record<string, unknown> = {}): void {
  emitir({ tipo: "gestos", linea: texto, ms: 1800, ...extra });
}

const ACCION: Record<string, string> = {
  ventana_siguiente: "wmctrl -ia (siguiente)", ventana_anterior: "wmctrl -ia (anterior)", abrir_nexos: "NexOS escuchando",
  minimizar: "xdotool windowminimize", cerrar_ventana: "wmctrl -ic", play_pausa: "playerctl play-pause",
  pista_siguiente: "playerctl next", pista_anterior: "playerctl previous", volumen_sube: "wpctl 5%+", volumen_baja: "wpctl 5%-",
  desplazar_arriba: "xdotool click 4", desplazar_abajo: "xdotool click 5", mover: "xdotool windowmove + wmctrl -e",
  atajo_1: "atajo 1", atajo_3: "atajo 3", atajo_4: "atajo 4",
};

function registrar(gesto: string, accion: string, resultado: string, ms?: number): void {
  // Qué gesto, qué acción y cuándo (y cuánto tardó desde el cuadro de la cámara). Nunca una imagen.
  try {
    mkdirSync(DIR_REGISTRO, { recursive: true });
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    appendFileSync(join(DIR_REGISTRO, `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}.jsonl`),
      JSON.stringify({ hora: d.toISOString(), gesto, accion, resultado, ...(ms === undefined ? {} : { ms }) }) + "\n");
  } catch { /* el registro no frena la acción */ }
}

// ---------- Ciclo de vida del motor ----------

function debeMirar(): boolean {
  // Con la guía abierta la cámara mira aunque los gestos estén apagados o en pausa: lo pidió la persona.
  return guiaAbierta || (preferencia !== "apagados" && !pausaUsuario && !pausaSistema);
}

function arrancar(): void {
  if (hijo) return;
  parando = false;
  const args = [
    "--user", "--pipe", "--quiet", "--collect", "--unit=nexos-gestos",
    "-p", "RestrictAddressFamilies=AF_UNIX", "-p", "PrivateNetwork=yes", "-p", "NoNewPrivileges=yes",
    // Sin disco: el sistema y el home de solo lectura; /tmp, /var/tmp y /dev/shm privados, se borran al parar.
    "-p", "ProtectSystem=strict", "-p", "ProtectHome=read-only", "-p", "PrivateTmp=yes", "-p", "TemporaryFileSystem=/dev/shm",
    "-p", "Nice=10", "-p", "CPUWeight=20", "-p", "IOSchedulingClass=idle", "-p", "MemoryMax=400M",
    BINARIO,
  ];
  // NEXOS_GESTOS_SIN_UNIDAD=1: sin systemd-run, para probar el panel en una máquina sin systemd (pruebas, nunca en NexOS).
  const h = process.env.NEXOS_GESTOS_SIN_UNIDAD === "1"
    ? spawn(BINARIO, [], { stdio: ["pipe", "pipe", "pipe"], env: process.env })
    : spawn("systemd-run", args, { stdio: ["pipe", "pipe", "pipe"], env: process.env });
  hijo = h;
  // Un tubo roto (el motor murió) no puede tirar el panel: el cierre ya lo maneja "close".
  h.stdin?.on("error", () => {});
  sincronizarMotor();
  let resto = "";
  let errores = "";
  h.stdout?.on("data", (d: Buffer) => {
    resto += d.toString();
    const lineas = resto.split("\n");
    resto = lineas.pop() ?? "";
    for (const l of lineas) {
      if (!l.trim()) continue;
      try { void manejar(JSON.parse(l) as Ev); } catch { /* línea que no es JSON */ }
    }
  });
  h.stderr?.on("data", (d: Buffer) => { errores = (errores + d.toString()).slice(-4000); });
  h.on("error", (e) => { errores += String(e); });
  h.on("close", (codigo) => {
    if (hijo === h) hijo = null;
    camara = false;
    const aPedido = parando;
    parando = false;
    if (aPedido && debeMirar()) {
      // Se apagó y se volvió a prender antes de que el motor terminara de salir: arranca de nuevo.
      arrancar();
    } else if (!aPedido && debeMirar()) {
      const ahora = Date.now();
      reinicios = reinicios.filter((t) => ahora - t < 60_000);
      if (codigo !== 0) console.log(`gestos: el motor salió (${codigo}): ${errores.trim().split("\n").slice(-3).join(" | ")}`);
      if (/already (exists|loaded)|ya existe/i.test(errores)) void correr("systemctl", ["--user", "stop", "nexos-gestos.service"], { timeoutMs: 5_000 });
      if (reinicios.length < 3) {
        reinicios.push(ahora);
        setTimeout(() => { if (debeMirar()) arrancar(); }, 2_000).unref();
      } else {
        motivoMotor = "error";
        linea("Gestos en pausa: el motor falló tres veces");
      }
    }
    avisarEstado();
  });
  avisarEstado();
}

function parar(): void {
  pararVisor();
  if (arrastre) void terminarArrastre("perdida");
  const h = hijo;
  if (!h) return;
  parando = true;
  try { h.stdin?.write("salir\n"); h.stdin?.end(); } catch { /* ya se fue */ }
  // Si en 2 s no salió, se lo para por systemd (suelta la cámara aunque esté trabado).
  setTimeout(() => {
    if (hijo === h) void correr("systemctl", ["--user", "stop", "nexos-gestos.service"], { timeoutMs: 5_000 });
  }, 2_000).unref();
}

/** Prende, pausa o apaga según la preferencia y las pausas. Pausado = proceso fuera y cámara suelta. */
function aplicar(): void {
  if (debeMirar()) arrancar(); else parar();
  if (preferencia === "apagados" && !guiaAbierta) pararVigilancia(); else vigilar();
  avisarEstado();
}

// ---------- Batería, tapa y pantalla bloqueada ----------

function archivoCorriente(): string | null {
  if (CORRIENTE_PRUEBA) return CORRIENTE_PRUEBA;
  try {
    for (const n of readdirSync("/sys/class/power_supply")) {
      const base = join("/sys/class/power_supply", n);
      if (readFileSync(join(base, "type"), "utf8").trim() === "Mains" && existsSync(join(base, "online"))) return join(base, "online");
    }
  } catch { /* sin fuente de energía: un equipo de escritorio */ }
  return null;
}

function archivoTapa(): string | null {
  try {
    for (const n of readdirSync("/proc/acpi/button/lid")) return join("/proc/acpi/button/lid", n, "state");
  } catch { /* sin tapa */ }
  return null;
}

function revisarSistema(): void {
  let motivo = "";
  const ac = archivoCorriente();
  const tapa = archivoTapa();
  try { if (tapa && readFileSync(tapa, "utf8").includes("closed")) motivo = "tapa"; } catch { /* sin dato */ }
  if (!motivo && bloqueada) motivo = "bloqueo";
  if (!motivo && preferencia === "automatico" && ac) {
    try { if (readFileSync(ac, "utf8").trim() === "0") motivo = "bateria"; } catch { /* sin dato */ }
  }
  if (motivo !== pausaSistema) {
    pausaSistema = motivo;
    aplicar();
  }
}

function vigilar(): void {
  if (!vigilancia) {
    // Leer dos archivos por segundo cuesta casi nada; la cámara se suelta en menos de 2 s (criterio 12).
    vigilancia = setInterval(revisarSistema, 1_000);
    vigilancia.unref();
  }
  if (!monitorBloqueo) {
    // Bloqueo de pantalla sin sondear: la señal ActiveChanged del protector de pantalla en el bus de la sesión.
    const m = spawn("dbus-monitor", ["--session",
      "type='signal',interface='org.xfce.ScreenSaver',member='ActiveChanged'",
      "type='signal',interface='org.freedesktop.ScreenSaver',member='ActiveChanged'"], { stdio: ["ignore", "pipe", "ignore"], env: entornoX() });
    monitorBloqueo = m;
    let esperando = false;
    let resto = "";
    m.stdout?.on("data", (d: Buffer) => {
      resto += d.toString();
      const lineas = resto.split("\n");
      resto = lineas.pop() ?? "";
      for (const l of lineas) {
        if (/member=ActiveChanged/.test(l)) { esperando = true; continue; }
        const b = /^\s*boolean (true|false)/.exec(l);
        if (esperando && b) { esperando = false; bloqueada = b[1] === "true"; revisarSistema(); }
      }
    });
    m.on("close", () => { if (monitorBloqueo === m) monitorBloqueo = null; });
    m.on("error", () => { /* sin dbus-monitor: queda la tapa y la batería */ });
  }
}

function pararVigilancia(): void {
  if (vigilancia) { clearInterval(vigilancia); vigilancia = null; }
  if (monitorBloqueo) { try { monitorBloqueo.kill(); } catch { /* ya se fue */ } monitorBloqueo = null; }
  pausaSistema = "";
  bloqueada = false;
}

// ---------- Ventanas ----------

async function x(cmd: string, args: string[], timeoutMs = 5_000): Promise<string> {
  const r = await correr(cmd, args, { timeoutMs, env: entornoX() });
  return r.codigo === 0 ? r.salida.trim() : "";
}

type Ventana = { id: number; titulo: string };

/** Ventanas normales del escritorio actual, en el orden en que se abrieron (el del dock). */
async function ventanas(): Promise<Ventana[]> {
  const [escritorio, lista] = await Promise.all([x("xdotool", ["get_desktop"]), x("wmctrl", ["-lx"])]);
  const out: Ventana[] = [];
  for (const l of lista.split("\n")) {
    const p = l.trim().split(/\s+/);
    if (p.length < 4 || p[1] === "-1" || (escritorio && p[1] !== escritorio) || CLASES_PROTEGIDAS.test(p[2])) continue;
    const titulo = p.slice(4).join(" ");
    if (titulo === TITULO) continue;
    out.push({ id: parseInt(p[0], 16), titulo });
  }
  return out;
}

async function ventanaActiva(): Promise<Ventana | null> {
  const id = Number(await x("xdotool", ["getactivewindow"]));
  if (!id) return null;
  return (await ventanas()).find((v) => v.id === id) ?? null;
}

function corto(t: string, n = 34): string {
  return t.length > n ? t.slice(0, n - 1).trimEnd() + "…" : t;
}

async function cambiarVentana(sentido: 1 | -1): Promise<string> {
  const [lista, activaId] = await Promise.all([ventanas(), x("xdotool", ["getactivewindow"]).then(Number)]);
  if (!lista.length) return "No hay ventanas abiertas";
  const i = lista.findIndex((v) => v.id === activaId);
  const destino = i < 0 ? lista[0] : lista[(i + sentido + lista.length) % lista.length];
  await x("wmctrl", ["-ia", "0x" + destino.id.toString(16)]);
  return `${sentido > 0 ? "Ventana siguiente" : "Ventana anterior"}: ${corto(destino.titulo)}`;
}

// ---------- Música y video (MPRIS) ----------

async function reproductores(): Promise<{ nombre: string; estado: string }[]> {
  const nombres = (await x("playerctl", ["-l"])).split("\n").map((s) => s.trim()).filter(Boolean);
  const out: { nombre: string; estado: string }[] = [];
  for (const n of nombres) out.push({ nombre: n, estado: await x("playerctl", ["-p", n, "status"]) });
  return out;
}

/** Al que está sonando; si ninguno, al último que sonó; si no, al primero en pausa. */
async function elegirReproductor(): Promise<string | null> {
  const l = await reproductores();
  const sonando = l.find((r) => r.estado === "Playing");
  if (sonando) { ultimoReproductor = sonando.nombre; return sonando.nombre; }
  if (ultimoReproductor && l.some((r) => r.nombre === ultimoReproductor)) return ultimoReproductor;
  return l.find((r) => r.estado === "Paused")?.nombre ?? null;
}

async function medios(orden: "play-pause" | "next" | "previous"): Promise<string> {
  const p = await elegirReproductor();
  if (!p) return "No hay nada reproduciendo";
  await x("playerctl", ["-p", p, orden]);
  if (orden !== "play-pause") return orden === "next" ? "Siguiente" : "Anterior";
  await new Promise((r) => setTimeout(r, 150));
  return (await x("playerctl", ["-p", p, "status"])) === "Playing" ? "Reproduciendo" : "En pausa";
}

async function volumen(cambio: "5%+" | "5%-"): Promise<string> {
  await x("wpctl", ["set-volume", "-l", "1.0", "@DEFAULT_AUDIO_SINK@", cambio]);
  const v = /([\d.]+)/.exec(await x("wpctl", ["get-volume", "@DEFAULT_AUDIO_SINK@"]));
  return v ? `Volumen ${Math.round(Number(v[1]) * 100)} %` : "Volumen";
}

// ---------- v2: mover la ventana con la pinza (spec 13.4) ----------

type Rect = { x: number; y: number; w: number; h: number };
// Posiciones del marco (lo que mueven xdotool windowmove y wmctrl -e con la gravedad de siempre); w y h, del contenido.
type Marco = { l: number; r: number; t: number; b: number };
type Arrastre = {
  id: number; titulo: string; x0: number; y0: number; w: number; h: number; x: number; y: number; marco: Marco;
  // vx, vy: adonde llevaría la mano sin el tope de la pantalla. Empujar contra un borde cuenta para el ajuste.
  vx: number; vy: number;
  area: Rect; px: number; borde: "" | "izquierda" | "derecha" | "arriba";
};
// 25 cm de mano cruzan la pantalla: la mano mide unos 10 cm de la muñeca a la base del medio, así que 2,5 "tamaños de
// mano" son el ancho del área útil [estimado en la spec; se confirma con el criterio 47].
const TAMANOS_POR_PANTALLA = 2.5;
const FRANJA = 0.08;  // 8 % a cada lado y arriba: soltar ahí ajusta a media pantalla o maximiza
let arrastre: Arrastre | null = null;
let arrastreListo: Promise<void> | null = null;
let movimiento: { x: number; y: number } | null = null;
let moviendo: Promise<void> | null = null;
let deshacer: { id: number; titulo: string; g: Rect; maximizada: boolean; hasta: number } | null = null;
let ultimoBorde = "";

async function areaUtil(): Promise<Rect> {
  const r = /=\s*(-?\d+),\s*(-?\d+),\s*(\d+),\s*(\d+)/.exec(await x("xprop", ["-root", "_NET_WORKAREA"]));
  if (r && +r[3] > 0 && +r[4] > 0) return { x: +r[1], y: +r[2], w: +r[3], h: +r[4] };
  const [w, h] = (await x("xdotool", ["getdisplaygeometry"])).split(/\s+/).map(Number);
  return { x: 0, y: 0, w: w || 1280, h: h || 800 };
}

/** Posición y tamaño del contenido de la ventana (sin el marco), con xwininfo. xdotool getwindowgeometry y wmctrl -lG
 *  no sirven para esto: con xfwm4 suman dos veces el borde y la barra de título (medido el 9-dic-2026). */
async function geometriaDe(id: number): Promise<Rect | null> {
  const s = await x("xwininfo", ["-id", String(id)]);
  const v = (k: string) => Number((new RegExp(`${k}:\\s*(-?\\d+)`).exec(s) ?? [])[1]);
  const g = { x: v("Absolute upper-left X"), y: v("Absolute upper-left Y"), w: v("Width"), h: v("Height") };
  return [g.x, g.y, g.w, g.h].every(Number.isFinite) ? g : null;
}

/** Bordes y barra de título que le pone xfwm4 (_NET_FRAME_EXTENTS: izquierda, derecha, arriba, abajo). */
async function marcoDe(id: number): Promise<Marco> {
  const n = ((await x("xprop", ["-id", String(id), "_NET_FRAME_EXTENTS"])).split("=")[1] ?? "").split(",").map((v) => Number(v.trim()));
  return n.length === 4 && n.every(Number.isFinite) ? { l: n[0], r: n[1], t: n[2], b: n[3] } : { l: 0, r: 0, t: 0, b: 0 };
}

async function estadoVentana(id: number): Promise<string> {
  return x("xprop", ["-id", String(id), "_NET_WM_STATE"]);
}

function bordeDe(a: Arrastre): Arrastre["borde"] {
  // Por el centro de la ventana, sin el tope: una ventana alta no puede llevar su centro al 8 % de arriba sin sacar la
  // barra de título de la pantalla, pero la mano sí sigue subiendo (como empujar el puntero contra el borde).
  const cx = a.vx + a.marco.l + a.w / 2, cy = a.vy + a.marco.t + a.h / 2;
  const izq = (cx - a.area.x) / a.area.w, der = (a.area.x + a.area.w - cx) / a.area.w, arr = (cy - a.area.y) / a.area.h;
  const cerca = [["izquierda", izq], ["derecha", der], ["arriba", arr]].filter(([, d]) => (d as number) < FRANJA) as [Arrastre["borde"], number][];
  if (!cerca.length) return "";
  return cerca.sort((p, q) => p[1] - q[1])[0][0];
}

const AVISO_BORDE: Record<string, string> = {
  izquierda: "Suelta para media pantalla izquierda", derecha: "Suelta para media pantalla derecha", arriba: "Suelta para maximizar",
};

/** Mueve la ventana a lo último pedido. Un solo xdotool a la vez: si llegan pedidos mientras tanto, vale el último. */
function moverA(px: number, py: number): void {
  movimiento = { x: px, y: py };
  if (!moviendo) moviendo = (async () => {
    while (movimiento && arrastre) {
      const m = movimiento;
      movimiento = null;
      await x("xdotool", ["windowmove", String(arrastre.id), String(m.x), String(m.y)]);
    }
    moviendo = null;
  })();
}

async function empezarArrastre(): Promise<void> {
  deshacer = null;
  const id = Number(await x("xdotool", ["getactivewindow"]));
  const v = id ? (await ventanas()).find((w) => w.id === id) : undefined;
  // La isla, el dock, la barra, el escritorio y el mini visor no están en ventanas(): nunca se mueven.
  if (!v) { linea("Esta ventana no se mueve"); return; }
  const estado = await estadoVentana(v.id);
  if (estado.includes("_NET_WM_STATE_FULLSCREEN")) { linea("Una ventana a pantalla completa no se mueve"); return; }
  const maximizada = estado.includes("_NET_WM_STATE_MAXIMIZED_VERT") && estado.includes("_NET_WM_STATE_MAXIMIZED_HORZ");
  const antes = await geometriaDe(v.id);
  if (!antes) return;
  if (maximizada) {
    // Una ventana maximizada se restaura al agarrarla (spec 13.3).
    await x("wmctrl", ["-ir", "0x" + v.id.toString(16), "-b", "remove,maximized_vert,maximized_horz"]);
    await new Promise((r) => setTimeout(r, 120));
  }
  const g = (maximizada ? await geometriaDe(v.id) : antes) ?? antes;
  const [area, marco] = await Promise.all([areaUtil(), marcoDe(v.id)]);
  // xdotool getwindowgeometry da el contenido; mover y fijar van por el marco: se resta el borde y la barra de título.
  const fx = g.x - marco.l, fy = g.y - marco.t;
  arrastre = { id: v.id, titulo: v.titulo, x0: fx, y0: fy, w: g.w, h: g.h, x: fx, y: fy, vx: fx, vy: fy, marco, area, px: area.w / TAMANOS_POR_PANTALLA, borde: "" };
  deshacer = { id: v.id, titulo: v.titulo, g: { x: antes.x - marco.l, y: antes.y - marco.t, w: antes.w, h: antes.h }, maximizada, hasta: 0 };
  ultimoBorde = "";
  linea(`Moviendo ${corto(v.titulo, 28)}`, { tono: true, ms: 1500 });
}

/** De lo que se movió la mano (en tamaños de mano) a la posición de la ventana: el centro nunca sale del área útil. */
function ubicar(a: Arrastre, dx: number, dy: number): void {
  const x0 = Math.round(a.x0 + dx * a.px), y0 = Math.round(a.y0 + dy * a.px);
  const w = a.w + a.marco.l + a.marco.r, h = a.h + a.marco.t + a.marco.b;
  a.vx = x0;
  a.vy = y0;
  // El centro no sale del área útil, y la barra de título nunca queda por encima del borde de arriba.
  a.x = Math.min(Math.max(x0, a.area.x - Math.round(w / 2)), a.area.x + a.area.w - Math.round(w / 2));
  a.y = Math.min(Math.max(y0, a.area.y), a.area.y + a.area.h - Math.round(h / 2));
}

async function seguirArrastre(dx: number, dy: number): Promise<void> {
  await arrastreListo;
  const a = arrastre;
  if (!a) return;
  ubicar(a, dx, dy);
  moverA(a.x, a.y);
  const b = bordeDe(a);
  if (b !== a.borde) {
    a.borde = b;
    // Aviso antes de soltar: la isla lo dice y el mini visor marca el borde (sin contorno sobre el escritorio).
    if (b) linea(AVISO_BORDE[b], { ms: 1500 }); else if (ultimoBorde) linea(`Moviendo ${corto(a.titulo, 28)}`, { ms: 1200 });
    ultimoBorde = b;
  }
}

async function terminarArrastre(motivo: string, dx?: number, dy?: number): Promise<void> {
  await arrastreListo;
  const a = arrastre;
  if (!a) return;
  if (motivo !== "perdida" && dx !== undefined && dy !== undefined) { ubicar(a, dx, dy); moverA(a.x, a.y); }
  await moviendo;
  arrastre = null;
  const hex = "0x" + a.id.toString(16);
  let resultado: string;
  if (motivo === "perdida") {
    // La cámara perdió la mano: la ventana queda donde está, sin ajuste a los bordes, y se ofrece volver 5 s.
    if (deshacer) deshacer.hasta = Date.now() + 5_000;
    resultado = "Perdí la mano: la ventana quedó ahí";
    linea(resultado, { ms: 5_000, boton: { texto: "Volver a su lugar", accion: "volver" } });
  } else {
    const b = bordeDe(a);
    if (b === "arriba") {
      await x("wmctrl", ["-ir", hex, "-b", "add,maximized_vert,maximized_horz"]);
      resultado = `Maximizada: ${corto(a.titulo)}`;
    } else if (b) {
      // Media pantalla: el marco ocupa la mitad del área útil (wmctrl -e fija el contenido; se descuenta el marco).
      const mitad = Math.floor(a.area.w / 2);
      const gx = b === "izquierda" ? a.area.x : a.area.x + a.area.w - mitad;
      const m = a.marco;
      await x("wmctrl", ["-ir", hex, "-e", `0,${gx},${a.area.y},${mitad - m.l - m.r},${a.area.h - m.t - m.b}`]);
      resultado = `Media pantalla ${b}: ${corto(a.titulo)}`;
    } else {
      resultado = `Movida: ${corto(a.titulo)}`;
    }
    linea(resultado);
  }
  registrar("mover", ACCION.mover, resultado);
}

/** "Volver a su lugar" (5 s después de perder la mano): la ventana vuelve a donde estaba al agarrarla. */
async function volverASuLugar(): Promise<{ ok: boolean; error?: string }> {
  const d = deshacer;
  if (!d || Date.now() > d.hasta) return { ok: false, error: "ya no hay nada que volver" };
  deshacer = null;
  const hex = "0x" + d.id.toString(16);
  await x("wmctrl", ["-ir", hex, "-e", `0,${d.g.x},${d.g.y},${d.g.w},${d.g.h}`]);
  if (d.maximizada) await x("wmctrl", ["-ir", hex, "-b", "add,maximized_vert,maximized_horz"]);
  linea(`De vuelta: ${corto(d.titulo)}`);
  registrar("volver", "wmctrl -e", "ok");
  return { ok: true };
}

// ---------- v2: desplazar y atajos ----------

/** La rueda sobre la ventana activa: si el puntero no está encima, va un instante a su centro y vuelve. */
async function desplazar(abajo: boolean, muescas: number): Promise<string> {
  const v = await ventanaActiva();
  if (!v) return "No hay ventana para desplazar";
  const boton = abajo ? "5" : "4";
  const n = String(Math.max(1, Math.min(10, Math.round(muescas))));
  const [g, p] = await Promise.all([geometriaDe(v.id), x("xdotool", ["getmouselocation", "--shell"])]);
  const px = Number((/^X=(-?\d+)/m.exec(p) ?? [])[1]), py = Number((/^Y=(-?\d+)/m.exec(p) ?? [])[1]);
  const encima = g && px >= g.x && px < g.x + g.w && py >= g.y && py < g.y + g.h;
  if (encima || !g || !Number.isFinite(px) || !Number.isFinite(py)) await x("xdotool", ["click", "--repeat", n, "--delay", "12", boton]);
  // "mousemove restore" no vuelve después de un "mousemove --window" (probado con xdotool 3.2016): se vuelve a mano.
  else await x("xdotool", ["mousemove", "--window", String(v.id), String(Math.round(g.w / 2)), String(Math.round(g.h / 2)),
    "click", "--repeat", n, "--delay", "12", boton, "mousemove", String(px), String(py)]);
  return abajo ? "Desplazando hacia abajo" : "Desplazando hacia arriba";
}

function nombreAtajo(a: Atajo): string {
  switch (a.tipo) {
    case "ventanas": return "todas las ventanas";
    case "escritorio": return "el escritorio";
    case "app": return a.nombre || leerInventario().apps.find((p) => p.id === a.valor)?.nombre || a.valor || "la app";
    case "sitio": return a.nombre || a.valor || "el sitio";
  }
  return "";
}

/** Lanza un programa en su propio scope de systemd: sigue abierto aunque el panel se reinicie (como abrir_app). */
async function lanzar(args: string[]): Promise<boolean> {
  const unidad = `nexos-atajo-${Date.now()}`;
  const r = await correr("systemd-run", ["--user", "--scope", "--collect", "--quiet", "--unit", unidad, ...args], { timeoutMs: 8_000, env: entornoX() });
  return r.codigo === 0;
}

async function ejecutarAtajo(n: number): Promise<string> {
  const a = atajoDe(n);
  switch (a.tipo) {
    case "ventanas":
      // La lista de todas las ventanas de XFCE, en el lugar del puntero; no suma ningún programa.
      await x("xfdesktop", ["--windowlist"]);
      return "Todas las ventanas";
    case "escritorio": {
      const ahora = /=\s*1/.test(await x("xprop", ["-root", "_NET_SHOWING_DESKTOP"]));
      await x("wmctrl", ["-k", ahora ? "off" : "on"]);
      return ahora ? "Ventanas de vuelta" : "Escritorio";
    }
    case "app": return (await lanzar(["gtk-launch", a.valor ?? ""])) ? `Abriendo ${nombreAtajo(a)}` : `No se pudo abrir ${nombreAtajo(a)}`;
    case "sitio": return (await lanzar(["xdg-open", a.valor ?? ""])) ? `Abriendo ${nombreAtajo(a)}` : `No se pudo abrir ${nombreAtajo(a)}`;
  }
  return "";
}

// ---------- v2: el mini visor (spec 13.6) ----------

let visor: ChildProcess | null = null;
let visorVisible = false;
const NOMBRE_POSE: Record<string, string> = {
  abierta: "Palma", puno: "Puño", dos_dedos: "Dos dedos", pulgar_arriba: "Pulgar arriba", pulgar_abajo: "Pulgar abajo",
  pinza: "Pinza", un_dedo: "Un dedo", tres_dedos: "Tres dedos", cuatro_dedos: "Cuatro dedos",
};

function visorDecir(m: Record<string, unknown>): void {
  const e = visor?.stdin;
  if (!e || e.writableEnded || e.destroyed) return;
  try { e.write(JSON.stringify(m) + "\n"); } catch { /* el visor se fue: se relanza con el próximo cuadro */ }
}

async function asegurarVisor(): Promise<void> {
  if (visor || ajustes.minivisor === "nunca") return;
  // Fuera del encierro del motor: necesita la pantalla. Recibe solo lo que el motor ya achicó (80 x 60 y los puntos).
  const h = spawn(BINARIO_VISOR, [], { stdio: ["pipe", "pipe", "ignore"], env: entornoX() });
  visor = h;
  h.stdin?.on("error", () => {});
  h.on("error", () => { if (visor === h) visor = null; });
  h.on("close", () => { if (visor === h) { visor = null; visorVisible = false; } });
  let resto = "";
  h.stdout?.on("data", (d: Buffer) => {
    resto += d.toString();
    const l = resto.split("\n");
    resto = l.pop() ?? "";
    for (const t of l) { try { const m = JSON.parse(t) as { visible?: boolean }; if (typeof m.visible === "boolean") visorVisible = m.visible; } catch { /* nada */ } }
  });
  const lugar = await lugarMiniVisor(200, 150).catch(() => null);
  if (lugar) visorDecir({ lugar: [lugar.x, lugar.y] });
  visorDecir({ fijo: ajustes.minivisor === "fijo" });
}

function pararVisor(): void {
  const h = visor;
  visor = null;
  visorVisible = false;
  if (!h) return;
  try { h.stdin?.write(JSON.stringify({ salir: true }) + "\n"); h.stdin?.end(); } catch { /* ya se fue */ }
  setTimeout(() => { try { h.kill(); } catch { /* ya se fue */ } }, 1_000).unref();
}

async function alMiniVisor(ev: Ev): Promise<void> {
  if (guiaAbierta || ajustes.minivisor === "nunca") return;
  if (ev.fin === true) { visorDecir({ fin: true }); return; }
  await asegurarVisor();
  if (ev.sin_mano === true) { visorDecir({ sin_mano: true }); return; }
  const pose = String(ev.pose ?? "");
  const texto = arrastre ? "Moviendo" : NOMBRE_POSE[pose] ?? "";
  visorDecir({ img: ev.img, ancho: ev.ancho, alto: ev.alto, puntos: ev.puntos, texto, armado: ev.armado === true, borde: arrastre?.borde ?? "" });
}

// ---------- Eventos del motor ----------

async function ejecutar(gesto: string, extra?: Ev): Promise<string> {
  switch (gesto) {
    case "ventana_siguiente": return cambiarVentana(1);
    case "ventana_anterior": return cambiarVentana(-1);
    case "abrir_nexos": await abrirEscuchando(); return "NexOS escuchando";
    case "minimizar": {
      const v = await ventanaActiva();
      if (!v) return "No hay ventana para minimizar";
      await x("xdotool", ["windowminimize", String(v.id)]);
      return `Minimizada: ${corto(v.titulo)}`;
    }
    case "cerrar_ventana": {
      const v = cierre;
      cierre = null;
      if (!v) return "No hay ventana para cerrar";
      // Cierre normal: si hay cambios sin guardar, la app pregunta como siempre.
      await x("wmctrl", ["-ic", "0x" + v.id.toString(16)]);
      return `Cerrando ${corto(v.titulo)}`;
    }
    case "play_pausa": return medios("play-pause");
    case "pista_siguiente": return medios("next");
    case "pista_anterior": return medios("previous");
    case "volumen_sube": return volumen("5%+");
    case "volumen_baja": return volumen("5%-");
    case "desplazar_arriba": return desplazar(false, Number(extra?.muescas ?? 5));
    case "desplazar_abajo": return desplazar(true, Number(extra?.muescas ?? 5));
    case "atajo_1": return ejecutarAtajo(1);
    case "atajo_3": return ejecutarAtajo(3);
    case "atajo_4": return ejecutarAtajo(4);
  }
  return "";
}

async function manejar(ev: Ev): Promise<void> {
  switch (ev.tipo) {
    case "camara": {
      camara = ev.abierta === true;
      const motivo = String(ev.motivo ?? "");
      motivoMotor = camara ? "" : motivo === "otra_app" || motivo === "ocupada" ? "otra_app" : motivo === "error" ? "error" : motivoMotor;
      if (!camara && motivoMotor === "otra_app") linea("Otra app usa la cámara: gestos en pausa");
      avisarEstado();
      return;
    }
    case "armado":
      if (guiaAbierta) { emitir({ tipo: "gestos_practica", que: "armado" }); return; }
      linea("Gestos listos", { tono: true, ...(ajustes.leyenda ? { leyenda: leyenda(), ms: 4_000 } : {}) });
      return;
    case "desarmado": if (guiaAbierta) emitir({ tipo: "gestos_practica", que: "desarmado" }); return;
    case "casi": if (guiaAbierta) emitir({ tipo: "gestos_practica", que: "casi", motivo: String(ev.motivo ?? ""), gesto: String(ev.gesto ?? "") }); return;
    case "visor": {
      if (!guiaAbierta) { enviarAlMotor("visor 0"); return; }
      const { tipo: _t, ...resto } = ev;
      emitir({ tipo: "gestos_visor", ...resto });
      return;
    }
    case "visor_pausa": if (guiaAbierta) emitir({ tipo: "gestos_practica", que: "visor_pausa" }); return;
    case "luz": if (ev.baja === true) linea("Poca luz: los gestos pueden fallar", { ms: 4_000 }); return;
    case "cerrar": {
      const fase = String(ev.fase ?? "");
      // Práctica: la cuenta va a la ventana de mentira de la guía; no se mira ninguna ventana real.
      if (guiaAbierta) { emitir({ tipo: "gestos_practica", que: "cerrar", fase, resta: Number(ev.resta ?? 0) }); return; }
      if (!ajustes.cerrar) return;
      if (fase === "inicio") {
        const v = await ventanaActiva();
        cierre = v;
        if (!v) { linea("No hay ventana para cerrar"); return; }
      }
      if (fase === "cancelado") { cierre = null; linea("Cierre cancelado"); return; }
      if (cierre) linea(`Cerrando ${corto(cierre.titulo, 28)}…`, { cuenta: Math.max(1, Math.ceil(Number(ev.resta ?? 1) - 1e-6)), ms: 2_500 });
      return;
    }
    case "arrastre": {
      const fase = String(ev.fase ?? "");
      if (guiaAbierta) { emitir({ tipo: "gestos_practica", que: "arrastre", fase, motivo: String(ev.motivo ?? ""), dx: Number(ev.dx ?? 0), dy: Number(ev.dy ?? 0) }); return; }
      if (fase === "inicio") {
        if (!ajustes.mover) return;
        arrastreListo = empezarArrastre();
        await arrastreListo;
        return;
      }
      if (fase === "mueve") { await seguirArrastre(Number(ev.dx ?? 0), Number(ev.dy ?? 0)); return; }
      if (fase === "fin") { await terminarArrastre(String(ev.motivo ?? "soltar"), Number(ev.dx ?? 0), Number(ev.dy ?? 0)); return; }
      return;
    }
    case "atajo": {
      const fase = String(ev.fase ?? "");
      const n = Number(ev.dedos ?? 0);
      if (guiaAbierta) { emitir({ tipo: "gestos_practica", que: "atajo", fase, dedos: n }); return; }
      if (!cuentasActivas().includes(n)) return;
      // Antes de abrir, la isla dice qué va a abrir; bajar la mano cancela.
      if (fase === "inicio") linea(`${n === 1 ? "Un dedo" : n === 3 ? "Tres dedos" : "Cuatro dedos"}: ${nombreAtajo(atajoDe(n))}…`, { ms: 900 });
      else if (fase === "cancelado") linea("Atajo cancelado", { ms: 1200 });
      return;
    }
    case "mini": await alMiniVisor(ev); return;
    case "gesto": {
      const gesto = String(ev.gesto ?? "");
      if (guiaAbierta) { emitir({ tipo: "gestos_practica", que: "gesto", gesto }); return; }
      const familia = FAMILIA[gesto];
      if (familia && ajustes[familia] === false) return;
      if (/^atajo_/.test(gesto) && !cuentasActivas().includes(Number(gesto.slice(6)))) return;
      const resultado = await ejecutar(gesto, ev).catch((e) => `No se pudo: ${String((e as Error).message ?? e)}`);
      // El desplazamiento sostenido no repite la línea en la isla a cada muesca.
      if (resultado && ev.sostenido !== true) linea(resultado);
      // Del cuadro que completó el gesto a la acción hecha: el motor y el panel usan el mismo reloj (CLOCK_MONOTONIC).
      const ms = Number(process.hrtime.bigint() / 1_000_000n) - Math.round(Number(ev.t) * 1000);
      registrar(gesto, ACCION[gesto] ?? gesto, resultado, Number.isFinite(ms) && ms >= 0 && ms < 10_000 ? ms : undefined);
      return;
    }
    case "error": console.log(`gestos: ${String(ev.detalle ?? "")}`); return;
  }
}

// ---------- API del panel ----------

export function iniciarGestos(opciones: { abrirEscuchando: () => Promise<unknown>; abrirGuia?: (gesto?: string) => Promise<unknown> }): void {
  abrirEscuchando = opciones.abrirEscuchando;
  if (opciones.abrirGuia) abrirGuiaEnLaIsla = opciones.abrirGuia;
  if (preferencia !== "apagados") revisarSistema();
  aplicar();
}

export function cerrarGestos(): void {
  pararVigilancia();
  parar();
}

/** Solo para las pruebas (flake/panel/pruebas/gestos-v2.test.ts): el motor de mentira manda eventos por acá. */
export const paraPruebas = {
  evento: (ev: Ev) => manejar(ev),
  volver: () => volverASuLugar(),
  arrastrando: () => arrastre !== null,
  visorVisible: () => visorVisible,
  ajustar: (a: Record<string, unknown>) => pedirGestos({ accion: "ajustes", ajustes: a }),
  releerAjustes: () => { ajustes = leerAjustes(); return ajustes; },
};

/** POST /api/gestos: { accion: "preferencia", valor } o { accion: "pausa" } (alterna; ícono, atajo y voz). */
export function pedirGestos(cuerpo: Record<string, unknown>): { ok: boolean; error?: string; apps?: { id: string; nombre: string }[] } & ReturnType<typeof estadoGestos> {
  const accion = String(cuerpo.accion ?? "");
  if (accion === "apps") {
    // Para elegir la app de un atajo en "Ajustar": las del inventario (nexos-inventario), por nombre.
    const apps = leerInventario().apps.map((a) => ({ id: a.id, nombre: a.nombre })).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
    return { ok: true, apps, ...estadoGestos() };
  }
  if (accion === "ajustes") {
    const nuevos = cuerpo.fabrica === true ? { ...FABRICA } : normalizarAjustes({ ...ajustes, ...(cuerpo.ajustes as Record<string, unknown> ?? {}) });
    ajustes = nuevos;
    mkdirSync(DIR_CONFIG, { recursive: true });
    writeFileSync(ARCHIVO_AJUSTES, JSON.stringify(ajustes, null, 1) + "\n");
    sincronizarMotor();  // rige al instante, sin reiniciar el motor
    avisarEstado();
    return { ok: true, ...estadoGestos() };
  }
  if (accion === "guia") {
    guiaAbierta = cuerpo.abierta === true;
    aplicar();
    sincronizarMotor();
    avisarEstado();
    return { ok: true, ...estadoGestos() };
  }
  if (accion === "guia_mostrar") {
    // Con "gesto", la guía abre con ese gesto elegido (su animación y su texto): lo usa el banco de gestos para que la
    // persona vea en pantalla lo que se le pide.
    const gesto = typeof cuerpo.gesto === "string" && /^[a-z_]{1,20}$/.test(cuerpo.gesto) ? cuerpo.gesto : undefined;
    void abrirGuiaEnLaIsla(gesto);
    return { ok: true, ...estadoGestos() };
  }
  if (accion === "volver") {
    void volverASuLugar();
    return { ok: true, ...estadoGestos() };
  }
  if (accion === "primera_vista") {
    primeraPendiente = false;
    try { writeFileSync(PRIMERA_VISTA, new Date().toISOString() + "\n"); } catch { /* sin estado: se vuelve a ofrecer */ }
    avisarEstado();
    return { ok: true, ...estadoGestos() };
  }
  if (accion === "preferencia") {
    const v = String(cuerpo.valor ?? "");
    if (v !== "apagados" && v !== "automatico" && v !== "siempre") return { ok: false, error: "valor: apagados, automatico o siempre", ...estadoGestos() };
    // La primera vez que se prenden: la tarjeta "Tres gestos para empezar" (12.5), una sola vez.
    if (preferencia === "apagados" && v !== "apagados" && !existsSync(PRIMERA_VISTA)) {
      primeraPendiente = true;
      emitir({ tipo: "gestos_primera" });
    }
    preferencia = v;
    mkdirSync(DIR_CONFIG, { recursive: true });
    writeFileSync(ARCHIVO_PREF, v + "\n");
    pausaUsuario = false;
    motivoMotor = "";
    reinicios = [];
    if (v !== "apagados") revisarSistema();
    aplicar();
    return { ok: true, ...estadoGestos() };
  }
  if (accion === "pausa" || accion === "seguir" || accion === "pausar") {
    if (preferencia === "apagados") return { ok: false, error: "los gestos están apagados", ...estadoGestos() };
    pausaUsuario = accion === "pausa" ? !pausaUsuario : accion === "pausar";
    reinicios = [];
    motivoMotor = "";
    aplicar();
    linea(pausaUsuario ? "Gestos en pausa: la cámara se soltó" : "Gestos de nuevo");
    return { ok: true, ...estadoGestos() };
  }
  return { ok: false, error: "accion: preferencia o pausa", ...estadoGestos() };
}
