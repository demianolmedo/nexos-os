// Interfaz del panel de NexOS v2 (docs/panel-v2-ux-spec.md). TypeScript: el servidor le borra los tipos al servirla.
// Una ventana, cinco modos: burbuja, aviso, barra, respuesta y guía. La ventana cambia de tamaño al instante
// (lo hace el servidor con wmctrl); acá solo se anima el contenido, con opacity y transform.

type Paso = { id: string; clase: string; titulo: string; herramienta: string; entrada: string; salida: string; estado: "en_curso" | "hecho" | "fallo"; inicio: number; fin?: number; captura?: string; progreso?: string };
type Pedido = { id: string; texto: string; motor: string; estado: string; creado: number; inicio?: number; fin?: number; pasos: Paso[]; respuesta?: string; parcial?: string; error?: string; causa?: string; punto?: string; deshecho?: boolean; pasoActual?: string; aviso?: string; porVoz?: boolean; comprobado?: { ok: boolean; texto: string; arriba: boolean }; directo?: boolean; modeloNombre?: string; modeloReal?: string; lugar?: string; lugarTexto?: string };
type EstadoMotor = { id: string; nombre: string; instalado: boolean; sesion: boolean; estado: string; detalle: string; version?: string; login?: string };
type Confirmacion = { id: string; pedido: string; accion: string; detalle: string; si?: string; no?: string; nunca?: string };
type Modo = "reposo" | "actividad" | "caja" | "respuesta" | "guia";
type Hablar = "siempre" | "si_hable" | "nunca";
type Atajo = { tipo: "ventanas" | "escritorio" | "app" | "sitio" | "nada"; valor?: string; nombre?: string };
type AjustesGestos = {
  ventanas: boolean; musica: boolean; volumen: boolean; cerrar: boolean; sensibilidad: "estricta" | "normal" | "permisiva"; puno: number; leyenda: boolean;
  // v2 (spec de gestos 13.5 y 13.6)
  mover: boolean; desplazar: boolean; atajos: boolean; atajo1: Atajo; atajo3: Atajo; atajo4: Atajo; minivisor: "auto" | "fijo" | "nunca";
};
type EstadoGestos = { preferencia: "apagados" | "automatico" | "siempre"; camara: boolean; pausa: string; activo: boolean; ajustes?: AjustesGestos; guia?: boolean; primera?: boolean };

const params = new URLSearchParams(location.search);
// Claves de la isla (acceso.ts en el servidor): la de la ventana solo vive en esta página, en memoria (contesta tarjetas
// y cambia ajustes); la de lectura va en una cookie HttpOnly que pone el canje (eventos, capturas, exportar; nunca en la dirección). Se piden con el código de un solo
// uso que trae la dirección.
let TOKEN = "";
let LECTURA = "";
async function obtenerClaves(): Promise<boolean> {
  const codigo = params.get("c");
  // El código sale de la dirección ANTES de canjearlo: una recarga de la página no lo vuelve a mandar (y no dispara la
  // alarma de canje). Sin código (la página se recargó), se pide reabrir la isla con uno nuevo, sin alarma (revisión 3).
  history.replaceState(null, "", location.pathname);
  if (!codigo) { void fetch("/api/ventana/reabrir", { method: "POST" }).catch(() => {}); return false; }
  try {
    const r = await fetch("/api/ventana/clave", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ codigo }) });
    if (!r.ok) return false;
    const d = await r.json() as { ventana?: string; lectura?: string };
    TOKEN = d.ventana ?? "";
    LECTURA = d.lectura ?? "";
    return !!TOKEN;
  } catch { return false; }
}
type CambioSistema = { id: string; que: string; estado: "esperando" | "corriendo"; etapa?: "bajando" | "armando" | "aplicando"; avance?: number };
type SesionMotor = { estado: "esperando_navegador" | "esperando_codigo" | "lista" | "fallo" | "cancelada"; enlace?: string; codigo_usuario?: string; pide_codigo: boolean; error?: string };
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const estado = {
  pedidos: new Map<string, Pedido>(),
  /** El modelo de fábrica bajándose solo (instalación nueva); null si está o no hace falta. */
  modeloFabrica: null as { estado: string; completado: number; total: number } | null,
  /** M4: los cambios del sistema en curso (lo que se instala o se quita), con "Cancelar el cambio". */
  cambios: [] as CambioSistema[],
  actual: "" as string, // pedido que muestra "respuesta"
  motores: [] as EstadoMotor[],
  motor: "local",
  revisarVoz: false,
  saltarAnuncios: false,
  hablar: "si_hable" as Hablar,
  microfono: "navegador" as "navegador" | "servidor",
  grabando: false,
  automatico: false,
  transcribiendo: false,
  hablando: false,
  confirmaciones: [] as Confirmacion[],
  saludo: "",
  enviando: 0,
  vidrio: { preferencia: "automatico", nivel: "apagado", aceleracion: true },
  escucha: { preferencia: "apagada", estado: "apagada" },
  sugerencias: [] as { ajuste: string; texto: string }[],
  sugerenciaVisible: "",
  bienvenida: false,
  gestos: { preferencia: "apagados", camara: false, pausa: "", activo: false } as EstadoGestos,
  cuentaGestos: 0,
  cuentaTexto: "",
  leyendaGestos: [] as { familia: string; texto: string }[],
  leyendaTexto: "",
  desconectado: "",
  leidos: new Set<string>(),
  avisoTemporal: "",
  relojAviso: 0,
  ultimaRevisionMotores: 0,
};

// ---------- Utilidades ----------

function esc(t: unknown): string {
  return String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));
}

function dur(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1).replace(".", ",")} s`;
  const m = Math.floor(s / 60);
  return `${m} min ${Math.round(s - m * 60)} s`;
}

function fechaCorta(t: number): string {
  const d = new Date(t);
  const hh = d.toLocaleTimeString("es", { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? hh : `${d.toLocaleDateString("es", { day: "2-digit", month: "2-digit" })} ${hh}`;
}

async function api<T = unknown>(ruta: string, cuerpo?: unknown): Promise<T> {
  const r = await fetch(ruta, {
    method: cuerpo === undefined ? "GET" : "POST",
    headers: { "X-Nexos-Token": TOKEN, ...(cuerpo !== undefined && !(cuerpo instanceof Blob) ? { "Content-Type": "application/json" } : {}) },
    body: cuerpo === undefined ? undefined : cuerpo instanceof Blob ? cuerpo : JSON.stringify(cuerpo),
  });
  if (r.status === 401) { estado.desconectado = "El panel se reinició: toca la burbuja o Super+Espacio."; pintarEstado(); throw new Error("token"); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string; texto?: string }).error ?? (d as { texto?: string }).texto ?? `HTTP ${r.status}`);
  return d as T;
}

/** Mensaje corto: en "respuesta" como tostada; en la barra, en la línea de estado; en la burbuja, como aviso. */
/** "Modo de prueba: la clave de la ventana está en un archivo", fijo mientras un banco la tiene (prueba.ts). */
function pintarModoPrueba(texto?: string): void {
  const p = document.getElementById("aviso-prueba");
  document.body.dataset.prueba = texto ? "si" : "no";
  if (!p) return;
  p.textContent = texto ?? "";
  p.hidden = !texto;
  $("burbuja").title = texto ?? "";
}

function avisar(texto: string, ms = 4500): void {
  const m = modoActual();
  if (m === "respuesta") {
    const t = $("tostada");
    t.textContent = texto;
    t.hidden = false;
    clearTimeout(estado.relojAviso);
    estado.relojAviso = window.setTimeout(() => { t.hidden = true; }, ms);
    return;
  }
  estado.avisoTemporal = texto;
  pintarEstado();
  if (m === "reposo") ponerModo("actividad");
  clearTimeout(estado.relojAviso);
  estado.relojAviso = window.setTimeout(() => {
    estado.avisoTemporal = "";
    pintarEstado();
    if (modoActual() === "actividad" && !pedidoActivo() && !estado.hablando) ponerModo("reposo");
  }, ms);
}

// ---------- Íconos (SVG en línea, sin emojis) ----------

const ICONOS: Record<string, string> = {
  comando: '<path d="M4 6l5 5-5 5M11 17h8"/>',
  archivo: '<path d="M7 3h7l5 5v13H7z"/><path d="M14 3v5h5"/>',
  app: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 9h18"/>',
  pantalla: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  busqueda: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-4.5-4.5"/>',
  sistema: '<path d="M4 10v4h4l5 4V6L8 10z"/><path d="M17 9a4 4 0 010 6"/>',
  pregunta: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9.5a2.5 2.5 0 114 2c-1 .7-1.5 1.2-1.5 2.5M12 17h.01"/>',
  otro: '<circle cx="12" cy="12" r="3"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3"/>',
  cerrar: '<path d="M6 6l12 12M18 6L6 18"/>',
  mas: '<circle cx="5" cy="12" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="19" cy="12" r="1.4"/>',
  volver: '<path d="M15 6l-6 6 6 6"/>',
  sale: '<path d="M14 5h5v5M19 5l-8 8M17 14v4a1 1 0 01-1 1H6a1 1 0 01-1-1V8a1 1 0 011-1h4"/>',
  camara: '<rect x="3" y="7" width="12" height="10" rx="2"/><path d="M15 10.5l5-3v9l-5-3z"/>',
  // Fuera de este equipo: la nube de un proveedor o el servidor de la empresa (elegir modelo, sección 7).
  nube: '<path d="M7 18a4 4 0 01-.6-7.95A5.5 5.5 0 0117 8.5a4.5 4.5 0 01.5 9H7z"/>',
  edificio: '<path d="M5 21V5a1 1 0 011-1h8a1 1 0 011 1v16M15 10h3a1 1 0 011 1v10M3 21h18M8 8h3M8 12h3M8 16h3"/>',
  // Familias de gestos (leyenda de la isla): una sola tinta, a 14 px.
  palma: '<path d="M8 13V6.5a1.5 1.5 0 013 0V12M11 11.5V4.5a1.5 1.5 0 013 0V12M14 12V6a1.5 1.5 0 013 0v7.5c0 4-2.5 6.5-6 6.5-2.6 0-4.1-1.3-5.6-3.6L3.6 14a1.5 1.5 0 012.5-1.6L8 15"/>',
  dos: '<path d="M9 13L7.4 4.7a1.5 1.5 0 012.9-.6L12 11M12 11l1.7-6.9a1.5 1.5 0 012.9.7L15 12.5"/><path d="M8.5 13.5c-.8 1-1 2.4-.4 3.8C8.9 19.1 10.6 20 12.6 20c3 0 4.9-2.1 4.9-5.2V13a1.6 1.6 0 00-3.1-.5"/>',
  pulgar: '<path d="M7 11v9H4v-9zM7 11l3.6-6.4a1.7 1.7 0 013.1 1.2L13 10h5.2a2 2 0 012 2.3l-1.1 6A2 2 0 0117.1 20H7"/>',
  puno: '<path d="M6 10.5a2 2 0 012-2h9a2 2 0 012 2V15a5 5 0 01-5 5h-3a5 5 0 01-5-5z"/><path d="M9.5 8.5V12M12.5 8.5V12M15.5 8.5V12M6 12.5h4.5"/>',
  marca: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  // v2: la pinza (pulgar e índice que se tocan) y contar dedos.
  pinza: '<path d="M9 12.5V7a1.5 1.5 0 013 0v4"/><circle cx="9.6" cy="12.6" r="2.2"/><path d="M14 11V5.5a1.5 1.5 0 013 0V13c0 4-2.4 7-6 7-2.4 0-4-1.2-5.2-3.2"/>',
  contar: '<path d="M7 12V5.5a1.5 1.5 0 013 0V11M10 11V4.5a1.5 1.5 0 013 0V11M13 11V5.5a1.5 1.5 0 013 0V13c0 4-2.4 7-6 7-2.6 0-4.3-1.5-5.4-3.8"/>',
  camaraPausa: '<path d="M15 10.5l5-3v9l-5-3z"/><path d="M15 13.5V9a2 2 0 00-2-2H8.5M5 7a2 2 0 00-2 2v6a2 2 0 002 2h8a2 2 0 001.4-.6"/><path d="M3 3l18 18"/>',
};
function icono(n: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONOS[n] ?? ICONOS.otro}</svg>`;
}

// ---------- Modos de la ventana ----------

function modoActual(): Modo {
  return (document.body.dataset.modo as Modo) || "reposo";
}

/** Cambia el modo en la página y le pide al servidor el tamaño de la ventana. enfocar: solo por acción del usuario. */
function ponerModo(m: Modo, opciones: { enfocar?: boolean; desdeServidor?: boolean } = {}): void {
  const antes = modoActual();
  document.body.dataset.modo = m;
  // Salir de la guía la cierra: el visor deja de pedir cuadros y los videos se detienen (spec de gestos 12.7).
  if (antes === "guia" && m !== "guia") cerrarGuia();
  if (antes !== m) {
    const sec = m === "respuesta" ? $("respuesta") : m === "guia" ? $("guia") : m === "caja" ? $("barra") : $("fila-aviso");
    sec.classList.remove("entra");
    void sec.offsetWidth;
    sec.classList.add("entra");
  }
  if (m === "respuesta") requestAnimationFrame(() => ajustarAlto(true));
  if (!opciones.desdeServidor && (antes !== m || opciones.enfocar)) {
    void api("/api/ventana", { modo: m, enfocar: opciones.enfocar === true, alto: m === "respuesta" ? altoDeseado() : undefined, ancho: m === "actividad" && estado.leyendaTexto ? 560 : undefined }).catch(() => {});
  }
  if (m === "caja" || m === "respuesta") document.body.dataset.novedad = "0";
  pintarEstado();
}

/** Abrir desde la burbuja o el aviso (clic del usuario): toma el foco. */
function abrirBarra(): void {
  pararVoz();
  const destino: Modo = estado.actual && estado.pedidos.has(estado.actual) && (pedidoActivo() || document.body.dataset.novedad === "1") ? "respuesta" : "caja";
  mostrarContenido("tarjeta");
  ponerModo(destino, { enfocar: true });
  requestAnimationFrame(() => $<HTMLTextAreaElement>("caja").focus());
}

let ultimoAlto = 0;
function altoDeseado(): number {
  const r = $("respuesta");
  const contenido = r.firstElementChild ? (document.querySelector(`[data-c="${document.body.dataset.contenido}"]`) as HTMLElement | null) : null;
  // Con un pedido de permiso abierto, la ventana tiene que dejar ver la tarjeta entera (con la caja chica el pedido
  // quedaba recortado hasta que la persona la agrandaba).
  const modal = $("modal");
  const caja = modal.hidden ? null : (modal.querySelector(".modal-caja") as HTMLElement | null);
  // v3: la caja (86 px) queda arriba y la tarjeta crece hacia abajo, hasta 460 px.
  const h = Math.max((contenido?.scrollHeight ?? 120) + 16 + 86, caja ? caja.scrollHeight + 32 + 86 : 0);
  return Math.max(150, Math.min(460, Math.ceil(h)));
}

let relojAlto = 0;
function ajustarAlto(ya = false): void {
  if (modoActual() !== "respuesta") return;
  clearTimeout(relojAlto);
  relojAlto = window.setTimeout(() => {
    const h = altoDeseado();
    if (Math.abs(h - ultimoAlto) < 12) return;
    ultimoAlto = h;
    void api("/api/ventana", { modo: "respuesta", alto: h }).catch(() => {});
  }, ya ? 0 : 160);
}

function mostrarContenido(c: "tarjeta" | "motor" | "mas" | "historial"): void {
  document.body.dataset.contenido = c;
  const el = document.querySelector(`[data-c="${c}"]`) as HTMLElement | null;
  if (el) { el.classList.remove("entra"); void el.offsetWidth; el.classList.add("entra"); }
  ajustarAlto(true);
}

/** Panel en línea (motor, "Más" o el historial): se abre dentro de la misma ventana, encima de la barra. */
function abrirEnLinea(c: "motor" | "mas" | "historial"): void {
  if (modoActual() === "respuesta" && document.body.dataset.contenido === c) { cerrarEnLinea(); return; }
  if (c === "motor") { pintarListaMotores(); void cargarMotores(); }
  if (c === "historial") void cargarHistorial();
  mostrarContenido(c);
  if (modoActual() !== "respuesta") ponerModo("respuesta");
}

function cerrarEnLinea(): void {
  mostrarContenido("tarjeta");
  if (!estado.actual) ponerModo("caja");
}

// ---------- Estado del agente (texto y color, nunca solo color) ----------

function pedidoActivo(): Pedido | undefined {
  return [...estado.pedidos.values()].find((p) => ["preparando", "pensando", "ejecutando", "esperando"].includes(p.estado));
}

function textoEstado(): { clave: string; texto: string } {
  const activo = pedidoActivo();
  if (estado.desconectado) return { clave: "error", texto: estado.desconectado };
  if (estado.grabando) return { clave: "escuchando", texto: estado.automatico ? "Escuchando: habla (corta solo al callar)" : "Escuchando: habla" };
  if (estado.transcribiendo) return { clave: "transcribiendo", texto: "Transcribiendo" };
  // "Hola Nexo": mientras nexos-oido graba el pedido y mientras whisper confirma que se dijo "nexo".
  if (estado.escucha.estado === "grabando") return { clave: "escuchando", texto: "Te escucho" };
  if (estado.escucha.estado === "transcribiendo") return { clave: "transcribiendo", texto: "Transcribiendo" };
  if (activo?.estado === "esperando" || estado.confirmaciones.length) return { clave: "esperando", texto: "Esperando tu respuesta" };
  // Pasados 10 s, la línea suma el tiempo (spec v3, 10d: a los 10 s se pierde la atención si no hay progreso a la vista).
  const seg = activo?.inicio ? Math.floor((Date.now() - activo.inicio) / 1000) : 0;
  const tiempo = seg >= 10 ? ` · ${seg} s` : "";
  if (activo?.estado === "ejecutando") return { clave: "ejecutando", texto: `Ejecutando: ${activo.pasoActual ?? "..."}${tiempo}` };
  if (activo) return { clave: "pensando", texto: `Pensando${tiempo}` };
  // Al apretar Enter, "Pensando" aparece ya, sin esperar la respuesta del servidor (objetivo: menos de 100 ms).
  if (estado.enviando && Date.now() - estado.enviando < 10_000) return { clave: "pensando", texto: "Pensando" };
  if (sel.preparando) return { clave: "pensando", texto: preparandoTexto() };
  if (estado.modeloFabrica) return { clave: "listo", texto: modeloFabricaTexto(estado.modeloFabrica) };
  if (estado.cambios.length) return { clave: "ejecutando", texto: cambioTexto(estado.cambios[0]) };
  if (estado.hablando) return { clave: "hablando", texto: "Hablando" };
  if (estado.avisoTemporal) return { clave: "listo", texto: estado.avisoTemporal };
  return { clave: "listo", texto: "Listo" };
}

function pintarEstado(): void {
  const { clave, texto } = textoEstado();
  document.body.dataset.estado = clave;
  const activo = pedidoActivo();
  // Sin nada en curso, la franja muestra el saludo del inicio de sesión (hasta el primer pedido) o queda vacía.
  $("estado-linea").textContent = texto === "Listo" ? estado.saludo : texto;
  $("aviso-texto").textContent = texto;
  $("burbuja").setAttribute("aria-label", `NexOS: ${texto}. Abrir`);
  $("marca-barra").setAttribute("aria-label", `NexOS: ${texto}`);
  pintarCuentaGestos(texto);
  pintarLeyendaGestos(texto);
  $("aviso-parar").hidden = !activo || !!estado.sugerenciaVisible;
  $("aviso-callar").hidden = !estado.hablando || !!estado.sugerenciaVisible;
  // M4: un cambio del sistema en curso se puede cancelar (con la tarjeta del panel).
  $("aviso-cancelar-cambio").hidden = !estado.cambios.length || !!estado.sugerenciaVisible;
  $("aviso-si").hidden = $("aviso-no").hidden = !estado.sugerenciaVisible;
  const mic = $("btn-mic");
  mic.classList.toggle("grabando", estado.grabando);
  mic.setAttribute("aria-pressed", String(estado.grabando));
}

// ---------- Tarjeta del pedido actual ----------

const NOMBRES_ESTADO: Record<string, string> = { en_cola: "en cola", preparando: "preparando", pensando: "pensando", ejecutando: "ejecutando", esperando: "esperando", hecho: "hecho", error: "error", parado: "parado" };

function nombreMotor(id: string): string {
  return estado.motores.find((m) => m.id === id)?.nombre ?? id.charAt(0).toUpperCase() + id.slice(1);
}

/** Quién respondió: "Claude · Sonnet" (elegir modelo, criterio 2); queda en el historial. */
function quienRespondio(p: Pick<Pedido, "motor" | "modeloNombre" | "directo">): string {
  if (p.directo) return "Directo, sin motor";
  return p.modeloNombre ? `${nombreMotor(p.motor)} · ${p.modeloNombre}` : nombreMotor(p.motor);
}

function detalleQuien(p: Pick<Pedido, "lugarTexto" | "modeloReal">): string {
  return [p.lugarTexto, p.modeloReal ? `Modelo informado: ${p.modeloReal}` : ""].filter(Boolean).join(". ");
}

function htmlPaso(p: Pedido, s: Paso): string {
  const t = s.fin ? dur(s.fin - s.inicio) : "";
  return `<li><button type="button" class="paso" data-estado="${s.estado}" data-pedido="${esc(p.id)}" data-paso="${esc(s.id)}" aria-label="${esc(s.titulo)}: ${s.estado === "hecho" ? "hecho" : s.estado === "fallo" ? "falló" : "en curso"}. Ver detalle">
    ${icono(s.clase)}<span class="titulo">${esc(s.titulo)}${s.progreso ? `<span class="progreso">${esc(s.progreso)}</span>` : ""}</span><span class="est">${esc(t)}</span></button></li>`;
}

function htmlTarjeta(p: Pedido): string {
  const terminado = ["hecho", "error", "parado"].includes(p.estado);
  const total = p.fin && p.inicio ? dur(p.fin - p.inicio) : p.inicio ? dur(Date.now() - p.inicio) : "";
  const respuesta = p.respuesta ?? (terminado ? "" : p.parcial ?? "");
  return `<article class="tarjeta">
    <p class="pedido">${esc(p.texto)}</p>
    ${p.aviso ? `<p class="aviso-pedido">${esc(p.aviso)}</p>` : ""}
    ${p.pasos.length ? `<ol class="pasos">${p.pasos.map((s) => htmlPaso(p, s)).join("")}</ol>` : ""}
    ${p.comprobado?.arriba ? htmlComprobado(p.comprobado) : ""}
    ${respuesta ? `<div class="respuesta-texto${p.respuesta ? "" : " parcial"}" ${p.respuesta ? 'aria-live="polite"' : ""}>${esc(respuesta.trim())}</div>` : ""}
    ${p.comprobado && !p.comprobado.arriba ? htmlComprobado(p.comprobado) : ""}
    ${p.estado === "error" && p.error ? `<div class="error-pedido"><span>${esc(p.error.split("\n")[0])}</span>${p.causa === "sin_sesion" ? `<button type="button" class="boton chico" data-login="${esc(p.motor)}">Iniciar sesión</button>` : p.causa === "modelo" ? `<button type="button" class="boton chico primario" data-predeterminado="${esc(p.motor)}">Volver a Predeterminado</button>` : `<button type="button" class="boton chico" data-reintentar="${esc(p.id)}">Reintentar</button>`}</div>` : ""}
    <div class="pie">
      <span title="${esc(detalleQuien(p))}">${esc(quienRespondio(p))}</span>
      ${total ? `<span aria-hidden="true">·</span><span>${esc(total)}</span>` : ""}
      <span class="etiqueta ${p.deshecho ? "deshecho" : esc(p.estado)}">${p.deshecho ? "deshecho" : esc(NOMBRES_ESTADO[p.estado] ?? p.estado)}</span>
      ${!terminado ? `<button type="button" class="boton chico peligro" data-parar="1">Parar</button>` : ""}
      ${terminado && p.punto && !p.deshecho ? `<button type="button" class="boton chico" data-deshacer="${esc(p.id)}">Deshacer</button>` : ""}
    </div></article>`;
}

/** La línea que arma el panel con lo comprobado por las herramientas: debajo de la respuesta, o arriba y en rojo si falló. */
function htmlComprobado(c: { ok: boolean; texto: string }): string {
  return `<p class="comprobado${c.ok ? "" : " fallo"}" ${c.ok ? "" : 'role="status"'}>${esc(c.texto)}</p>`;
}

function pintarActual(): void {
  const p = estado.pedidos.get(estado.actual);
  // Con la bienvenida abierta (primer inicio) no se muestra el último pedido viejo debajo.
  $("tarjeta-actual").innerHTML = p && !estado.bienvenida ? htmlTarjeta(p) : "";
  if ($("cajon").dataset.pedido === estado.actual && $("cajon").dataset.paso) void abrirPaso(estado.actual, $("cajon").dataset.paso!, false);
  ajustarAlto();
}

function actualizar(p: Pedido): void {
  estado.enviando = 0;
  const previo = estado.pedidos.get(p.id);
  if (previo && !p.parcial && previo.parcial && !["hecho", "error", "parado"].includes(p.estado)) p.parcial = previo.parcial;
  estado.pedidos.set(p.id, { ...p, pasos: p.pasos ?? [] });
  if (!estado.actual || p.creado >= (estado.pedidos.get(estado.actual)?.creado ?? 0)) estado.actual = p.id;
  if (p.id === estado.actual) pintarActual();
  pintarEstado();
  if (pedidoActivo()) relojEnVivo();
  const termino = previo && !["hecho", "error", "parado"].includes(previo.estado) && ["hecho", "error", "parado"].includes(p.estado);
  if (termino) alTerminar(p);
}

/** Al terminar: respuesta hablada si corresponde y, si la ventana está achicada o sin foco, el resultado en el aviso 6 s. */
function alTerminar(p: Pedido): void {
  if (p.estado === "hecho" && p.respuesta && !estado.leidos.has(p.id)) {
    // Si algo no se pudo, la voz lo dice primero, aunque el modelo haya contestado otra cosa (control total, sección 5).
    const dicho = p.comprobado && !p.comprobado.ok ? `${p.comprobado.texto} ${p.respuesta}` : p.respuesta;
    if (estado.hablar === "siempre" || (estado.hablar === "si_hable" && p.porVoz)) void hablar(p.id, dicho);
  }
  const m = modoActual();
  if (m === "reposo" || m === "actividad" || !document.hasFocus()) {
    const linea = p.estado === "hecho" ? (p.comprobado && !p.comprobado.ok ? p.comprobado.texto : (p.respuesta ?? "Listo").split("\n")[0]) : p.estado === "error" ? `Error: ${(p.error ?? "").split("\n")[0]}` : "Parado.";
    document.body.dataset.novedad = "1";
    if (m !== "reposo" && m !== "actividad") ponerModo("actividad");
    avisar(linea, 6000);
  }
}

let relojActivo = 0;
function relojEnVivo(): void {
  if (relojActivo) return;
  let tics = 0;
  const tic = () => {
    const p = pedidoActivo();
    if (!p) { relojActivo = 0; return; }
    if (p.id === estado.actual && modoActual() === "respuesta") pintarActual();
    pintarEstado();
    // Cada 5 s, mientras haya algo "en curso": si se perdió un evento, la isla no queda trabada en "Pensando".
    if (++tics % 5 === 0) void reconciliar();
    relojActivo = window.setTimeout(tic, 1000);
  };
  relojActivo = window.setTimeout(tic, 1000);
}

/** Pregunta al servidor qué sigue vivo y corrige los pedidos que la página cree en curso pero ya terminaron
 *  (prueba en el equipo de prueba, 9-dic: tras un permiso cerrado con el pedido ya terminado quedaba "Pensando"). */
async function reconciliar(): Promise<void> {
  try {
    const e = await api<{ actual: Pedido | null; cola: Pedido[]; recientes: Pedido[] }>("/api/estado");
    const vivos = new Set([e.actual?.id, ...e.cola.map((p) => p.id)].filter(Boolean) as string[]);
    for (const r of e.recientes) {
      const p = estado.pedidos.get(r.id);
      if (p && !vivos.has(r.id) && p.estado !== r.estado) actualizar(r);
    }
    for (const p of [...estado.pedidos.values()]) {
      if (["preparando", "pensando", "ejecutando", "esperando"].includes(p.estado) && !vivos.has(p.id) && !e.recientes.some((r) => r.id === p.id)) {
        actualizar({ ...p, estado: "parado" });
      }
    }
  } catch { /* sin conexión: se reintenta en el próximo ciclo */ }
}

// ---------- Cajón lateral: detalle de un paso o de un pedido ----------

async function abrirPaso(pedidoId: string, pasoId: string, enfocar = true): Promise<void> {
  const cajon = $("cajon");
  cajon.dataset.pedido = pedidoId;
  cajon.dataset.paso = pasoId;
  let s = estado.pedidos.get(pedidoId)?.pasos.find((x) => x.id === pasoId);
  try { s = await api<Paso>(`/api/paso?pedido=${encodeURIComponent(pedidoId)}&paso=${encodeURIComponent(pasoId)}`); } catch { /* uso lo que hay */ }
  if (!s) return;
  if (modoActual() !== "respuesta") ponerModo("respuesta");
  $("cajon-titulo").textContent = s.titulo;
  const captura = s.captura ? s.captura.split("/").pop() : "";
  $("cajon-cuerpo").innerHTML = `
    <p class="meta">${esc(s.herramienta)} · ${s.estado === "hecho" ? "hecho" : s.estado === "fallo" ? "falló" : "en curso"}${s.fin ? " · " + esc(dur(s.fin - s.inicio)) : ""}</p>
    <h3>Comando o entrada exacta</h3><pre>${esc(s.entrada || "(sin entrada)")}</pre>
    <h3>Salida completa</h3><pre>${esc(s.salida || (s.estado === "en_curso" ? "En curso..." : "(sin salida)"))}</pre>
    ${captura ? `<h3>Captura</h3><img alt="Captura de pantalla de este paso" src="/api/captura?archivo=${encodeURIComponent(captura)}">` : ""}`;
  cajon.hidden = false;
  if (enfocar) $("cajon-cerrar").focus();
}

function cerrarCajon(): void {
  const cajon = $("cajon");
  cajon.hidden = true;
  delete cajon.dataset.pedido;
  delete cajon.dataset.paso;
}

// ---------- Confirmaciones y Deshacer ----------

let modalResolver: ((si: boolean) => void) | null = null;

/** enfocar: true solo si lo pidió el usuario (Deshacer). Un pedido del agente muestra la tarjeta sin quitarle el
 *  teclado a otra app: un Enter escrito en otra ventana no llega acá (y el botón con foco es "Cancelar"). */
// "No ofrecer más" (tercer botón de la tarjeta de capacidades, control de apps 13.2): se marca al cerrar con él.
let modalNunca = false;
function preguntar(titulo: string, texto: string, si: string, no = "Cancelar", opciones: { enfocar?: boolean; nunca?: string } = {}): Promise<boolean> {
  const enfocar = opciones.enfocar !== false;
  modalNunca = false;
  $("modal-titulo").textContent = titulo;
  $("modal-texto").textContent = texto;
  $("modal-si").textContent = si;
  $("modal-no").textContent = no;
  $("modal-nunca").textContent = opciones.nunca ?? "";
  $("modal-nunca").hidden = !opciones.nunca;
  $("modal").hidden = false;
  if (modoActual() !== "respuesta") ponerModo("respuesta", { enfocar });
  requestAnimationFrame(() => ajustarAlto(true));
  if (enfocar || document.hasFocus()) $("modal-no").focus();
  return new Promise((r) => { modalResolver = r; });
}

function cerrarModal(si: boolean): void {
  $("modal").hidden = true;
  requestAnimationFrame(() => ajustarAlto(true));
  const r = modalResolver;
  modalResolver = null;
  r?.(si);
}

async function mostrarConfirmacion(c: Confirmacion & { pantallaCompleta?: boolean }): Promise<void> {
  if (!estado.confirmaciones.some((x) => x.id === c.id)) estado.confirmaciones.push(c);
  pintarEstado();
  // A pantalla completa la isla no se ve: si la respuesta hablada está activa, lo dice una vez (criterio 33).
  const p = estado.pedidos.get(c.pedido);
  if (c.pantallaCompleta && !estado.leidos.has(`permiso-${c.id}`) && (estado.hablar === "siempre" || (estado.hablar === "si_hable" && p?.porVoz))) {
    void hablar(`permiso-${c.id}`, "Necesito tu permiso para seguir. Te dejé la pregunta en el panel.");
  }
  // Con botones propios (por ejemplo Instalar / Ahora no), el título es la acción tal cual.
  const titulo = c.si ? c.accion : `El agente pregunta: ${c.accion}`;
  const si = await preguntar(titulo, c.detalle || "¿Lo permites?", c.si ?? "Permitir", c.no ?? "Cancelar", { enfocar: false, nunca: c.nunca });
  const nunca = !si && modalNunca;
  estado.confirmaciones = estado.confirmaciones.filter((x) => x.id !== c.id);
  pintarEstado();
  await api("/api/confirmar", { id: c.id, respuesta: si ? "permitir" : nunca ? "nunca" : "cancelar" }).catch(() => {});
}

async function deshacer(id: string): Promise<void> {
  try {
    const r = await api<{ ok: boolean; texto: string }>("/api/deshacer", { id });
    if (!(await preguntar("Deshacer este pedido", r.texto, "Deshacer"))) return;
    avisar("Deshaciendo...", 60_000);
    const f = await api<{ ok: boolean; texto: string }>("/api/deshacer", { id, confirmar: true });
    avisar(f.texto, 7000);
    if (document.body.dataset.contenido === "historial") void cargarHistorial();
  } catch (e) {
    avisar(`No se pudo deshacer: ${(e as Error).message}`, 7000);
  }
}

// ---------- Enviar pedidos ----------

async function enviar(texto: string, porVoz = false): Promise<void> {
  const t = texto.trim();
  if (!t) return;
  estado.saludo = "";
  estado.enviando = Date.now();
  pintarEstado();
  cerrarBienvenida();
  pararVoz();
  $<HTMLTextAreaElement>("caja").value = "";
  crecerCaja();
  try {
    const r = await api<{ id: string; motor: string; estado: string }>("/api/pedido", { texto: t, motor: estado.motor, voz: porVoz });
    estado.actual = r.id;
    if (!estado.pedidos.has(r.id)) actualizar({ id: r.id, texto: t, motor: r.motor, estado: r.estado, creado: Date.now(), pasos: [], porVoz });
    mostrarContenido("tarjeta");
    if (modoActual() !== "respuesta") ponerModo("respuesta");
    pintarActual();
  } catch (e) {
    avisar(`No se pudo enviar: ${(e as Error).message}`);
    $<HTMLTextAreaElement>("caja").value = t;
  }
}

function crecerCaja(): void {
  const c = $<HTMLTextAreaElement>("caja");
  c.style.height = "auto";
  c.style.height = `${Math.min(64, Math.max(32, c.scrollHeight))}px`;
}

// ---------- Motores y modelos (etiqueta en la barra: un clic abre el selector; docs/elegir-modelo-spec.md) ----------

const ETIQUETA_ESTADO: Record<string, string> = { listo: "listo", sin_sesion: "sin sesión iniciada", sin_cupo: "sin cupo", no_instalado: "no instalado", etapa2: "todavía no", sin_modelo: "falta el modelo", bajando_modelo: "preparando el modelo", no_responde: "no responde", error: "error" };
const ORDEN_MOTORES = ["claude", "codex", "local"];

type Lugar = { tipo: string; texto: string; fuera: boolean };
type OpcionModelo = { id: string; lee: string; nombre?: string; gasta?: boolean; nota?: string; peso?: number; pesoTexto?: string; soloConversa?: boolean; enUso?: boolean; confirmado?: boolean; licencia?: { texto: string; url: string }; sinMedir?: boolean; entra?: boolean };
type MotorModelos = { motor: string; lugar: Lugar; elegido: string; etiqueta: string; opciones: OpcionModelo[]; otro: boolean };
type ServidorUI = { id: string; nombre: string; tipo: "ollama" | "openai"; url: string; host: string; modelo: string; clave: boolean; ca: boolean; tarjetaVista: boolean; preparado: boolean };
type DatosModelos = {
  fecha: string; fechaTexto: string; vieja: boolean; motores: MotorModelos[]; servidores: ServidorUI[];
  local: { recomendados: OpcionModelo[]; memoria: number; memoriaTexto: string; discoLibre: number; descarga: { modelo: string; completado: number; total: number } | null };
};
type Previa = { ok: boolean; modelo?: string; pesoTexto?: string; libreTexto?: string; entra?: boolean; cabe?: boolean; texto?: string; error?: string; licencia?: { texto: string; url: string } };
type FormServidor = { id?: string; nombre: string; tipo: "ollama" | "openai"; url: string; modelo: string; clave: string; ca: string; tieneClave: boolean; borrarClave: boolean; modelos: string[]; resultado: string; ok: boolean; aviso: string };

const sel = {
  datos: null as DatosModelos | null,
  abierto: "" as string,                // el motor desplegado (de fábrica, el elegido)
  previa: null as Previa | null,        // "Bajar otro": lo que se muestra antes de confirmar
  form: null as FormServidor | null,    // agregar o editar un servidor de la empresa
  preparando: null as { nombre: string; hasta: number } | null,
  bajarAbierto: false,
  avisadaVieja: false,
};

function datosMotor(id: string): MotorModelos | undefined {
  return sel.datos?.motores.find((m) => m.motor === id);
}

/** "Claude · Sonnet" (o solo el motor con "Predeterminado"). */
function etiquetaMotor(id: string): string {
  return datosMotor(id)?.etiqueta ?? estado.motores.find((x) => x.id === id)?.nombre ?? nombreMotor(id);
}

function pintarChip(): void {
  const m = estado.motores.find((x) => x.id === estado.motor);
  const d = datosMotor(estado.motor);
  const texto = etiquetaMotor(estado.motor);
  const fuera = d?.lugar.fuera ?? estado.motor !== "local";
  $("motor-nombre").textContent = texto;
  $("motor-fuera").innerHTML = fuera ? icono(d?.lugar.tipo === "empresa" ? "edificio" : "nube") : "";
  $("motor-fuera").hidden = !fuera;
  $("motor-chip").dataset.estado = m?.estado ?? "listo";
  $("motor-chip").dataset.fuera = String(fuera);
  const lugar = d?.lugar.texto ?? "";
  // Nombre completo, lugar y estado en el título y para el lector de pantalla: la etiqueta puede quedar recortada.
  const largo = `Motor: ${texto}. ${lugar}${lugar ? ". " : ""}${m ? `Estado: ${ETIQUETA_ESTADO[m.estado] ?? m.estado}. ` : ""}Un clic para cambiar`;
  $("motor-chip").title = largo;
  $("motor-chip").setAttribute("aria-label", largo);
}

/** Una opción de modelo: lo que se lee, el nombre técnico chico al lado, y su aviso; el lector anuncia todo junto con
 *  el lugar (criterio 23). */
function htmlOpcion(m: MotorModelos, o: OpcionModelo, elegido: boolean): string {
  const avisos = [o.soloConversa ? "Solo conversa: no puede manejar la PC" : "", o.gasta && !o.confirmado ? (o.nota ?? "Puede gastar créditos aparte de tu plan") : o.gasta ? o.nota ?? "" : "", o.enUso ? "En uso" : ""].filter(Boolean);
  const tecnico = o.id && o.nombre && o.nombre !== o.lee ? o.nombre : "";
  const etiquetaLector = [o.lee, tecnico, o.pesoTexto, m.lugar.texto, ...avisos].filter(Boolean).join(". ");
  const borrar = m.motor === "local" && !o.enUso && !elegido
    ? `<button type="button" class="boton chico fantasma" data-borrar-modelo="${esc(o.id)}" aria-label="Borrar ${esc(o.nombre ?? o.id)}${o.pesoTexto ? ` (${esc(o.pesoTexto)})` : ""}">Borrar</button>` : "";
  return `<li class="opcion-fila"><button type="button" class="opcion" role="radio" aria-checked="${elegido}" data-modelo-motor="${esc(m.motor)}" data-modelo="${esc(o.id)}"${o.gasta && !o.confirmado ? ' data-gasta="1"' : ""} aria-label="${esc(etiquetaLector)}">
      <span class="lee">${esc(o.lee)}</span>${tecnico ? `<span class="tecnico">${esc(tecnico)}</span>` : ""}${o.pesoTexto ? `<span class="tecnico">${esc(o.pesoTexto)}</span>` : ""}
      ${avisos.length ? `<span class="aviso-opcion">${esc(avisos.join(" · "))}</span>` : ""}
    </button>${borrar}</li>`;
}

function htmlBajar(d: DatosModelos): string {
  const desc = d.local.descarga;
  if (desc) {
    const pct = desc.total ? Math.floor((desc.completado / desc.total) * 100) : 0;
    return `<div class="bajar" aria-live="polite"><p>Bajando ${esc(desc.modelo)}: ${pct} %${desc.total ? ` (${esc(pesoTexto(desc.completado))} de ${esc(pesoTexto(desc.total))})` : ""}</p>
      <progress max="100" value="${pct}" aria-label="Avance de la descarga">${pct} %</progress>
      <button type="button" class="boton chico" data-cancelar-bajar="1">Cancelar</button></div>`;
  }
  const p = sel.previa;
  const previa = p ? (p.ok
    ? `<div class="previa" role="status"><p>${esc(p.modelo)}: ${esc(p.texto ?? "")}</p>${p.licencia ? `<p class="aviso-opcion">${esc(p.licencia.texto)} <button type="button" class="boton chico fantasma" data-licencia="${esc(p.modelo)}">Ver la licencia</button></p>` : ""}
        <div class="fila-botones">${p.cabe === false ? "" : `<button type="button" class="boton chico ${p.entra ? "primario" : "peligro"}" data-bajar="${esc(p.modelo)}" data-forzar="${p.entra ? "" : "1"}">${p.entra ? `Bajar (${esc(p.pesoTexto || "peso desconocido")})` : "Bajar igual"}</button>`}
        <button type="button" class="boton chico fantasma" data-cerrar-previa="1">Cancelar</button></div></div>`
    : `<p class="error-linea" role="alert">${esc(p.error ?? "")}</p>`) : "";
  const recomendados = d.local.recomendados.map((r) => `<li class="opcion-fila"><span class="opcion estatica"><span class="lee">${esc(r.lee)}</span><span class="tecnico">${esc(r.nombre ?? r.id)}</span>${r.pesoTexto ? `<span class="tecnico">${esc(r.pesoTexto)}</span>` : ""}
      ${r.entra === false ? '<span class="aviso-opcion fuerte">No entra en la memoria de este equipo</span>' : ""}${[r.sinMedir ? "Todavía sin medir en NexOS" : "", r.licencia ? r.licencia.texto : ""].filter(Boolean).map((t) => `<span class="aviso-opcion">${esc(t)}</span>`).join("")}</span>
      <button type="button" class="boton chico" data-previa="${esc(r.id)}" aria-label="Bajar ${esc(r.nombre ?? r.id)}${r.pesoTexto ? `, ${esc(r.pesoTexto)}` : ""}">Bajar</button></li>`).join("");
  return `<details class="bajar" data-bajar-detalle${p || sel.bajarAbierto ? " open" : ""}><summary>Bajar otro modelo</summary>
    ${recomendados ? `<ul class="opciones">${recomendados}</ul>` : ""}
    <form class="fila-campo" data-form-previa="1"><label for="otro-local" class="solo-lector">Nombre en la biblioteca de Ollama</label>
      <input id="otro-local" type="text" placeholder="Otro de la biblioteca de Ollama (ej. qwen3.5:2b-q4_K_M)" autocomplete="off" spellcheck="false">
      <button type="submit" class="boton chico">Ver</button></form>
    ${previa}
    <p class="nota">Libre en el disco: ${esc(pesoTexto(d.local.discoLibre))}. Memoria disponible para un modelo: ${esc(d.local.memoriaTexto || "sin dato")}.</p></details>`;
}

function htmlOtro(m: MotorModelos): string {
  if (!m.otro || m.motor.startsWith("srv-")) return "";
  return `<form class="fila-campo" data-form-otro="${esc(m.motor)}"><label for="otro-${esc(m.motor)}" class="solo-lector">Otro modelo de ${esc(nombreMotor(m.motor))}</label>
    <input id="otro-${esc(m.motor)}" type="text" placeholder="Otro… (un modelo que la lista no trae)" autocomplete="off" spellcheck="false">
    <button type="submit" class="boton chico">Usar</button></form>`;
}

function htmlServidorAcciones(m: MotorModelos): string {
  const s = sel.datos?.servidores.find((x) => x.id === m.motor);
  if (!s) return "";
  return `<div class="fila-botones"><button type="button" class="boton chico" data-editar-servidor="${esc(s.id)}">Editar</button>
    <button type="button" class="boton chico fantasma" data-quitar-servidor="${esc(s.id)}">Quitar</button></div>`;
}

function htmlFormServidor(f: FormServidor): string {
  const modelos = f.modelos.length
    ? `<select id="srv-modelo-lista" aria-label="Modelo del servidor">${f.modelos.map((x) => `<option value="${esc(x)}"${x === f.modelo ? " selected" : ""}>${esc(x)}</option>`).join("")}</select>` : "";
  return `<form class="form-servidor" data-form-servidor="1" aria-labelledby="srv-titulo">
    <h3 id="srv-titulo">${f.id ? "Editar el servidor" : "Servidor de mi empresa"}</h3>
    <label>Nombre <input id="srv-nombre" type="text" value="${esc(f.nombre)}" placeholder="Servidor de la oficina" maxlength="40" required></label>
    <div class="segmentado" role="radiogroup" aria-label="Tipo de servidor">
      <button type="button" role="radio" data-srv-tipo="ollama" aria-checked="${f.tipo === "ollama"}">Ollama</button>
      <button type="button" role="radio" data-srv-tipo="openai" aria-checked="${f.tipo === "openai"}">Compatible con OpenAI</button>
    </div>
    <label>Dirección <input id="srv-url" type="url" value="${esc(f.url)}" placeholder="https://ia.empresa.com" autocomplete="off" spellcheck="false" required></label>
    ${f.tieneClave && !f.borrarClave
      ? `<p class="clave-guardada">Clave guardada <button type="button" class="boton chico fantasma" data-reemplazar-clave="1">Reemplazar</button> <button type="button" class="boton chico fantasma" data-borrar-clave="1">Borrar</button></p>`
      : `<label>Clave, si hace falta <input id="srv-clave" type="password" value="" autocomplete="new-password" spellcheck="false"></label>`}
    <details${f.ca ? " open" : ""}><summary>Certificado propio de la empresa</summary>
      <label class="solo-lector" for="srv-ca">Certificado (PEM)</label><textarea id="srv-ca" rows="3" placeholder="-----BEGIN CERTIFICATE-----" spellcheck="false">${esc(f.ca)}</textarea></details>
    <label>Modelo ${modelos}<input id="srv-modelo" type="text" value="${esc(f.modelo)}" placeholder="${f.modelos.length ? "o escríbelo" : "Toca Probar para ver la lista, o escríbelo"}" autocomplete="off" spellcheck="false"></label>
    ${f.resultado ? `<p class="${f.ok ? "ok-linea" : "error-linea"}" role="status">${esc(f.resultado)}</p>` : ""}
    ${f.aviso ? `<p class="aviso-opcion" role="note">${esc(f.aviso)}</p>` : ""}
    <div class="fila-botones"><button type="button" class="boton chico" data-probar-servidor="1">Probar</button>
      <button type="submit" class="boton chico primario">Guardar</button>
      <button type="button" class="boton chico fantasma" data-cancelar-servidor="1">Cancelar</button></div>
  </form>`;
}

function pesoTexto(b: number): string {
  if (!b || b <= 0) return "";
  return b >= 1e9 ? `${(b / 1e9).toFixed(1).replace(".", ",")} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`;
}

/** Dónde estaba el foco dentro del selector, para devolverlo después de repintar (teclado, criterio 23). */
function claveFoco(): string | null {
  const el = document.activeElement as HTMLElement | null;
  if (!el || !$("contenido-motor").contains(el)) return null;
  const css = (v: string) => v.replace(/["\\]/g, "\\$&");
  if (el.dataset.modeloMotor !== undefined) return `[data-modelo-motor="${css(el.dataset.modeloMotor)}"][data-modelo="${css(el.dataset.modelo ?? "")}"]`;
  if (el.dataset.motor) return `[data-motor="${css(el.dataset.motor)}"]`;
  if (el.id) return `#${CSS.escape(el.id)}`;
  return null;
}

function pintarListaMotores(): void {
  const foco = claveFoco();
  const lista = [...estado.motores].sort((a, b) => (ORDEN_MOTORES.indexOf(a.id) + 1 || 99) - (ORDEN_MOTORES.indexOf(b.id) + 1 || 99) || a.nombre.localeCompare(b.nombre));
  const abierto = sel.abierto || estado.motor;
  const d = sel.datos;
  $("lista-motores").innerHTML = lista.map((e) => {
    const m = datosMotor(e.id);
    const elegido = e.id === estado.motor;
    const desplegado = e.id === abierto;
    const lugar = m?.lugar.texto ?? "";
    const estadoTexto = e.estado === "listo" ? "" : (ETIQUETA_ESTADO[e.estado] ?? e.estado);
    const modelos = desplegado && m
      ? `<div class="modelos" id="modelos-${esc(e.id)}">
          <ul class="opciones" role="radiogroup" aria-label="Modelo de ${esc(e.nombre)}">${m.opciones.map((o) => htmlOpcion(m, o, o.id === m.elegido)).join("") || '<li class="nota">No hay modelos instalados.</li>'}</ul>
          ${htmlOtro(m)}${e.id === "local" && d ? htmlBajar(d) : ""}${htmlServidorAcciones(m)}
          ${e.estado !== "listo" && e.detalle ? `<p class="nota">${esc(e.detalle)}</p>` : ""}
        </div>` : "";
    return `<li class="motor-renglon" data-elegido="${elegido}">
      <button type="button" class="item" data-motor="${esc(e.id)}" aria-expanded="${desplegado}" aria-current="${elegido ? "true" : "false"}" ${desplegado ? `aria-controls="modelos-${esc(e.id)}"` : ""}
        aria-label="${esc(`${etiquetaMotor(e.id)}${elegido ? ", el que responde" : ""}. ${lugar}${estadoTexto ? `. ${estadoTexto}` : ""}`)}">
        <span><span class="nombre">${esc(etiquetaMotor(e.id))}</span><span class="detalle">${esc(lugar)}${estadoTexto ? ` · ${esc(estadoTexto)}` : ""}</span></span>
        ${m?.lugar.fuera ? `<span class="marca-fuera" aria-hidden="true">${icono(m.lugar.tipo === "empresa" ? "edificio" : "nube")}</span>` : ""}
      </button>
      ${e.estado === "sin_sesion" && e.login ? `<button type="button" class="boton chico primario" data-login="${esc(e.id)}">Iniciar sesión en ${esc(e.nombre)}</button>` : ""}
      ${modelos}
    </li>`;
  }).join("") || '<li class="nota">Revisando motores...</li>';
  $("motor-pie").innerHTML = `${sel.form ? htmlFormServidor(sel.form) : `<button type="button" class="boton chico" data-agregar-servidor="1">Agregar el servidor de mi empresa</button>`}
    ${d?.fechaTexto ? `<p class="nota">Lista de modelos del ${esc(d.fechaTexto)}.</p>` : ""}`;
  // La clave escrita no va al HTML: se le devuelve al campo como valor después de repintar (no se pierde al Probar).
  const campoClave = document.getElementById("srv-clave") as HTMLInputElement | null;
  if (campoClave && sel.form?.clave) campoClave.value = sel.form.clave;
  rovingRadios();
  if (foco) (document.querySelector(foco) as HTMLElement | null)?.focus();
  ajustarAlto();
}

async function cargarModelos(): Promise<void> {
  try {
    sel.datos = await api<DatosModelos>("/api/modelos");
    pintarChip();
    if (document.body.dataset.contenido === "motor") pintarListaMotores();
    // Lista de más de 90 días: la isla lo dice una vez (criterio 21).
    if (sel.datos.vieja && !sel.avisadaVieja) {
      sel.avisadaVieja = true;
      avisar(`La lista de modelos es del ${sel.datos.fechaTexto}: puede haber nombres nuevos. Se actualiza con NexOS.`, 9000);
      void api("/api/modelos/vista", {}).catch(() => {});
    }
  } catch { /* Ollama o el panel todavía no responden: se reintenta al abrir el selector */ }
}

async function cargarMotores(): Promise<void> {
  try {
    estado.ultimaRevisionMotores = Date.now();
    const r = await api<{ motores: EstadoMotor[]; elegido: string }>("/api/motores");
    estado.motores = r.motores;
    estado.motor = r.elegido;
    pintarChip();
    if (document.body.dataset.contenido === "motor") pintarListaMotores();
  } catch { /* se reintenta al volver a la ventana */ }
  void cargarModelos();
}

/** La tarjeta de "lo que sale del equipo", una sola vez por servidor (sección 7). */
async function tarjetaServidor(id: string, texto?: string): Promise<boolean> {
  const s = sel.datos?.servidores.find((x) => x.id === id);
  if (s?.tarjetaVista) return true;
  const t = texto ?? `Lo que pidas y lo que NexOS lea para responder viaja a ${s?.host ?? "ese servidor"}. Lo administra quien maneja ese servidor.`;
  const si = await preguntar("Antes de usar este servidor", t, "Entendido", "Cancelar");
  if (si) { await api("/api/servidor/tarjeta", { id }).catch(() => {}); if (s) s.tarjetaVista = true; }
  return si;
}

async function elegirMotor(id: string): Promise<void> {
  if (id === estado.motor) { sel.abierto = sel.abierto === id ? "" : id; pintarListaMotores(); return; }
  if (id.startsWith("srv-") && !(await tarjetaServidor(id))) return;
  try { await api("/api/motor", { motor: id }); estado.motor = id; } catch (e) { avisar((e as Error).message); return; }
  sel.abierto = id;
  pintarChip();
  pintarListaMotores();
}

async function elegirModelo(motor: string, modelo: string, confirmado = false): Promise<void> {
  try {
    const r = await api<{ ok: boolean; confirmar?: string; texto?: string; error?: string }>("/api/modelo", { motor, modelo, confirmado });
    if (r.confirmar) {
      // Lo que gasta, la primera vez (regla 6.4). Con "No" queda el modelo anterior (criterio 3).
      if (await preguntar("Este modelo puede gastar", r.confirmar, "Elegirlo", "No")) await elegirModelo(motor, modelo, true);
      else pintarListaMotores();
      return;
    }
    if (!r.ok) { avisar(r.error ?? "No se pudo elegir ese modelo."); return; }
    if (r.texto) avisar(r.texto, 5000);
  } catch (e) { avisar((e as Error).message); return; }
  if (motor !== estado.motor) {
    try { await api("/api/motor", { motor }); estado.motor = motor; } catch { /* el modelo quedó guardado igual */ }
  }
  await cargarModelos();
  pintarListaMotores();
}

async function verPrevia(modelo: string): Promise<void> {
  try { sel.previa = await api<Previa>("/api/local/previa", { modelo }); } catch (e) { sel.previa = { ok: false, error: (e as Error).message }; }
  pintarListaMotores();
}

async function bajarModelo(modelo: string, forzar: boolean): Promise<void> {
  // Sin espacio en la memoria: una segunda confirmación (criterio 11).
  if (forzar && !(await preguntar("No entra en la memoria", `${modelo} no entra en la memoria de este equipo: puede no arrancar o dejarlo muy lento. ¿Lo bajas igual?`, "Bajar igual", "No"))) return;
  try {
    const r = await api<{ ok: boolean; error?: string; texto?: string }>("/api/local/bajar", { modelo, forzar });
    if (!r.ok) { avisar(r.error ?? "No se pudo bajar."); return; }
    sel.previa = null;
    if (sel.datos) sel.datos.local.descarga = { modelo, completado: 0, total: 0 };
    pintarListaMotores();
  } catch (e) { avisar((e as Error).message); }
}

async function borrarModelo(modelo: string): Promise<void> {
  if (!(await preguntar("Borrar el modelo", `Se borra ${modelo} de este equipo. Lo puedes volver a bajar después.`, "Borrar", "Cancelar"))) return;
  try {
    const r = await api<{ ok: boolean; error?: string; texto?: string }>("/api/local/borrar", { modelo });
    avisar(r.ok ? r.texto ?? "Borrado." : r.error ?? "No se pudo borrar.");
  } catch (e) { avisar((e as Error).message); }
  await cargarModelos();
}

function leerFormServidor(): FormServidor {
  const f = sel.form!;
  const v = (id: string) => (document.getElementById(id) as HTMLInputElement | null)?.value ?? "";
  f.nombre = v("srv-nombre").trim();
  f.url = v("srv-url").trim();
  f.modelo = v("srv-modelo").trim() || v("srv-modelo-lista").trim();
  f.clave = v("srv-clave");
  f.ca = v("srv-ca").trim();
  return f;
}

function cuerpoServidor(f: FormServidor) {
  // La clave solo viaja al panel local si se escribió; nunca vuelve en las respuestas.
  return { id: f.id, nombre: f.nombre, tipo: f.tipo, url: f.url, modelo: f.modelo, ca: f.ca || undefined, clave: f.clave || undefined, borrarClave: f.borrarClave || undefined };
}

async function probarServidor(): Promise<void> {
  const f = leerFormServidor();
  f.resultado = "Probando…";
  f.ok = true;
  pintarListaMotores();
  try {
    const r = await api<{ ok: boolean; modelos: string[]; texto: string; aviso?: string }>("/api/servidor/probar", cuerpoServidor(f));
    f.ok = r.ok;
    f.resultado = r.texto;
    f.aviso = r.aviso ?? "";
    if (r.modelos?.length) { f.modelos = r.modelos; if (!f.modelo) f.modelo = r.modelos[0]; }
  } catch (e) { f.ok = false; f.resultado = (e as Error).message; }
  pintarListaMotores();
}

async function guardarServidor(): Promise<void> {
  const f = leerFormServidor();
  try {
    const r = await api<{ ok: boolean; id?: string; error?: string; tarjeta?: string; aviso?: string }>("/api/servidor/guardar", cuerpoServidor(f));
    if (!r.ok) { f.ok = false; f.resultado = r.error ?? "No se pudo guardar."; pintarListaMotores(); return; }
    f.clave = "";
    sel.form = null;
    await cargarMotores();
    // Al agregarlo, la tarjeta de lo que sale del equipo (una vez).
    if (r.tarjeta && r.id) await tarjetaServidor(r.id, r.tarjeta);
    if (r.aviso) avisar(r.aviso, 6000);
    sel.abierto = r.id ?? "";
    pintarListaMotores();
  } catch (e) { f.ok = false; f.resultado = (e as Error).message; pintarListaMotores(); }
}

async function quitarServidor(id: string): Promise<void> {
  const s = sel.datos?.servidores.find((x) => x.id === id);
  if (!(await preguntar("Quitar el servidor", `Se quita ${s?.nombre ?? id} y se borra su clave guardada.`, "Quitar", "Cancelar"))) return;
  await api("/api/servidor/borrar", { id }).catch((e) => avisar((e as Error).message));
  await cargarMotores();
}

function editarServidor(id?: string): void {
  const s = id ? sel.datos?.servidores.find((x) => x.id === id) : undefined;
  sel.form = { id: s?.id, nombre: s?.nombre ?? "", tipo: s?.tipo ?? "ollama", url: s?.url ?? "", modelo: s?.modelo ?? "", clave: "", ca: "", tieneClave: s?.clave ?? false, borrarClave: false, modelos: [], resultado: "", ok: true, aviso: "" };
  pintarListaMotores();
  (document.getElementById("srv-nombre") as HTMLInputElement | null)?.focus();
}

/** Clics y envíos del selector (delegados en el contenedor del motor). */
function enSelector(ev: Event): boolean {
  const t = ev.target as HTMLElement;
  const f = t.closest<HTMLFormElement>("form");
  if (ev.type === "submit" && f) {
    ev.preventDefault();
    if (f.dataset.formOtro) { const v = (f.querySelector("input") as HTMLInputElement).value.trim(); if (v) void elegirModelo(f.dataset.formOtro, v); }
    else if (f.dataset.formPrevia) { const v = (f.querySelector("input") as HTMLInputElement).value.trim(); if (v) void verPrevia(v); }
    else if (f.dataset.formServidor) void guardarServidor();
    return true;
  }
  if (ev.type !== "click") return false;
  const o = t.closest<HTMLElement>("[data-modelo-motor]");
  if (o) { void elegirModelo(o.dataset.modeloMotor!, o.dataset.modelo ?? ""); return true; }
  const b = t.closest<HTMLElement>("[data-previa]");
  if (b) { void verPrevia(b.dataset.previa!); return true; }
  const baj = t.closest<HTMLElement>("[data-bajar]");
  if (baj) { void bajarModelo(baj.dataset.bajar!, baj.dataset.forzar === "1"); return true; }
  if (t.closest("[data-cancelar-bajar]")) { void api("/api/local/cancelar", {}); return true; }
  if (t.closest("[data-cerrar-previa]")) { sel.previa = null; pintarListaMotores(); return true; }
  const lic = t.closest<HTMLElement>("[data-licencia]");
  if (lic) { void api("/api/local/licencia", { modelo: lic.dataset.licencia }).catch((e) => avisar((e as Error).message)); return true; }
  const br = t.closest<HTMLElement>("[data-borrar-modelo]");
  if (br) { void borrarModelo(br.dataset.borrarModelo!); return true; }
  if (t.closest("[data-agregar-servidor]")) { editarServidor(); return true; }
  const ed = t.closest<HTMLElement>("[data-editar-servidor]");
  if (ed) { editarServidor(ed.dataset.editarServidor); return true; }
  const q = t.closest<HTMLElement>("[data-quitar-servidor]");
  if (q) { void quitarServidor(q.dataset.quitarServidor!); return true; }
  if (sel.form) {
    const tipo = t.closest<HTMLElement>("[data-srv-tipo]");
    if (tipo) { leerFormServidor(); sel.form.tipo = tipo.dataset.srvTipo as "ollama" | "openai"; sel.form.modelos = []; pintarListaMotores(); return true; }
    if (t.closest("[data-probar-servidor]")) { void probarServidor(); return true; }
    if (t.closest("[data-cancelar-servidor]")) { sel.form = null; pintarListaMotores(); return true; }
    if (t.closest("[data-reemplazar-clave]")) { leerFormServidor(); sel.form.tieneClave = false; pintarListaMotores(); (document.getElementById("srv-clave") as HTMLInputElement | null)?.focus(); return true; }
    if (t.closest("[data-borrar-clave]")) { leerFormServidor(); sel.form.borrarClave = true; sel.form.tieneClave = false; pintarListaMotores(); return true; }
  }
  return false;
}

/** El modelo de fábrica bajándose (instalación nueva): con el porcentaje, y si espera la red, lo dice. */
function modeloFabricaTexto(m: { estado: string; completado: number; total: number }): string {
  const pct = m.total > 0 ? Math.min(99, Math.floor((m.completado / m.total) * 100)) : 0;
  return m.estado === "esperando_red" ? `Preparando el modelo local (${pct} %): espera internet` : `Preparando el modelo local… ${pct} %`;
}

/** Al elegir otro modelo local: "Preparando el modelo, unos N segundos" en la franja, con la cuenta (criterio 12). */
function preparandoTexto(): string {
  const p = sel.preparando;
  if (!p) return "";
  const resta = Math.max(0, Math.round((p.hasta - Date.now()) / 1000));
  return resta > 0 ? `Preparando ${p.nombre}: faltan unos ${resta} s` : `Preparando ${p.nombre}: ya casi`;
}

/** "Instalar Codex: bajando 45 %": la línea de un cambio del sistema en curso. */
function cambioTexto(c: CambioSistema): string {
  if (c.estado === "esperando") return `${c.que}: en espera`;
  const etapa = c.etapa === "bajando" ? `bajando${typeof c.avance === "number" ? ` ${c.avance} %` : ""}` : c.etapa === "aplicando" ? "aplicando" : "armando";
  return `${c.que}: ${etapa}`;
}

async function cancelarCambio(): Promise<void> {
  const c = estado.cambios[0];
  if (!c) return;
  try {
    const r = await api<{ ok: boolean; texto: string }>("/api/sistema/cancelar", { id: c.id });
    avisar(r.texto, 6000);
  } catch (e) { avisar(`No se pudo cancelar: ${(e as Error).message}`, 6000); }
}

// ---------- Iniciar sesión en un motor (M3): sin terminal ----------
// El panel corre el inicio de sesión oficial; la isla muestra el enlace, el código para escribir (Codex) o la caja para
// pegar el que da la página (Claude), y sigue el estado hasta que termina.
let sesionAbierta: { motor: string; reloj: number } | null = null;

async function iniciarSesion(motor: string): Promise<void> {
  try {
    const r = await api<SesionMotor>("/api/sesion", { accion: "iniciar", motor });
    if (sesionAbierta) clearTimeout(sesionAbierta.reloj);
    sesionAbierta = { motor, reloj: 0 };
    pintarSesion(motor, r);
  } catch (e) { avisar(`No se pudo iniciar sesión: ${(e as Error).message}`); }
}

function cerrarSesionUI(): void {
  if (sesionAbierta) clearTimeout(sesionAbierta.reloj);
  sesionAbierta = null;
  $("tostada").hidden = true;
}

function pintarSesion(motor: string, r: SesionMotor): void {
  const nombre = nombreMotor(motor);
  if (r.estado === "lista") { cerrarSesionUI(); avisar(`Listo: ${nombre} tiene la sesión iniciada.`, 6000); void cargarMotores(); return; }
  if (r.estado === "fallo" || r.estado === "cancelada") {
    cerrarSesionUI();
    avisar(r.estado === "cancelada" ? "Se canceló el inicio de sesión." : `No se pudo iniciar sesión en ${nombre}: ${r.error ?? "sin detalle"}`, 8000);
    return;
  }
  ponerModo("respuesta");
  clearTimeout(estado.relojAviso);
  const t = $("tostada");
  const texto = r.codigo_usuario ? `Abre la página de ${nombre} y escribe este código:`
    : r.pide_codigo ? `Inicia sesión en la página de ${nombre}. Si te muestra un código, pégalo acá:`
      : `Iniciando sesión en ${nombre}…`;
  const enCaja = document.activeElement?.id === "sesion-codigo" ? ($("sesion-codigo") as HTMLInputElement).value : "";
  t.innerHTML = `<div class="sesion-motor" role="group" aria-label="Iniciar sesión en ${esc(nombre)}">
      <p>${esc(texto)}${r.codigo_usuario ? ` <strong class="codigo-sesion">${esc(r.codigo_usuario)}</strong>` : ""}</p>
      ${r.pide_codigo ? `<form class="fila-campo" data-sesion-form="${esc(motor)}"><label for="sesion-codigo" class="solo-lector">Código de la página</label>
        <input id="sesion-codigo" type="text" autocomplete="off" spellcheck="false" maxlength="512" placeholder="Código">
        <button type="submit" class="boton chico primario">Listo</button></form>` : ""}
      <div class="fila-botones">${r.enlace ? `<button type="button" class="boton chico" data-sesion-abrir="${esc(motor)}">Abrir la página</button>` : ""}
        <button type="button" class="boton chico fantasma" data-sesion-cancelar="${esc(motor)}">Cancelar</button></div>
    </div>`;
  t.hidden = false;
  if (enCaja) { const i = $("sesion-codigo") as HTMLInputElement | null; if (i) { i.value = enCaja; i.focus(); } }
  if (sesionAbierta?.motor === motor) {
    clearTimeout(sesionAbierta.reloj);
    sesionAbierta.reloj = window.setTimeout(() => void api<SesionMotor>("/api/sesion", { accion: "estado", motor }).then((x) => { if (sesionAbierta?.motor === motor) pintarSesion(motor, x); }).catch(() => {}), 2000);
  }
}

/** Los botones del inicio de sesión (en la tostada). true si era uno de ellos. */
function enSesion(ev: Event): boolean {
  const t = ev.target as HTMLElement;
  const f = t.closest<HTMLFormElement>("[data-sesion-form]");
  if (ev.type === "submit" && f) {
    ev.preventDefault();
    const motor = f.dataset.sesionForm!;
    const codigo = ($("sesion-codigo") as HTMLInputElement).value.trim();
    if (!codigo) return true;
    ($("sesion-codigo") as HTMLInputElement).value = "";
    void api<SesionMotor>("/api/sesion", { accion: "codigo", motor, codigo }).then((r) => { if (r.error) avisar(r.error, 5000); pintarSesion(motor, r); }).catch((e) => avisar((e as Error).message));
    return true;
  }
  if (ev.type !== "click") return false;
  const a = t.closest<HTMLElement>("[data-sesion-abrir]");
  if (a) { void api("/api/sesion", { accion: "abrir", motor: a.dataset.sesionAbrir }).catch((e) => avisar((e as Error).message)); return true; }
  const c = t.closest<HTMLElement>("[data-sesion-cancelar]");
  if (c) { const motor = c.dataset.sesionCancelar!; void api<SesionMotor>("/api/sesion", { accion: "cancelar", motor }).then((r) => pintarSesion(motor, r)).catch(() => cerrarSesionUI()); return true; }
  return false;
}

// ---------- Voz: mantener apretado o clic corto (corta solo tras 2 s de silencio) ----------

let pulsadoDesde = 0;
let grabador: MediaRecorder | null = null;
let trozos: Blob[] = [];
let flujo: MediaStream | null = null;
let ctxAudio: AudioContext | null = null;
let vadReloj = 0;

async function microfonoAbajo(): Promise<void> {
  pararVoz();
  if (estado.grabando) { await terminarGrabacion(false); return; } // segundo clic: corta y envía
  pulsadoDesde = Date.now();
  if (estado.microfono === "servidor") {
    try {
      await api("/api/microfono", { accion: "inicio", automatico: false });
      estado.grabando = true; estado.automatico = false;
    } catch (e) { avisar(`No se pudo grabar: ${(e as Error).message}`); }
  } else {
    await grabarNavegador();
  }
  pintarEstado();
}

async function microfonoArriba(): Promise<void> {
  if (!estado.grabando || !pulsadoDesde) return;
  const sostenido = Date.now() - pulsadoDesde >= 300;
  pulsadoDesde = 0;
  if (sostenido) { await terminarGrabacion(false); return; }
  // Clic corto: sigue escuchando y corta solo.
  estado.automatico = true;
  if (estado.microfono === "servidor") await api("/api/microfono", { accion: "automatico" }).catch(() => {});
  pintarEstado();
}

async function terminarGrabacion(descartar: boolean): Promise<void> {
  if (!estado.grabando) return;
  if (estado.microfono === "servidor") {
    estado.grabando = false;
    estado.transcribiendo = !descartar;
    pintarEstado();
    await api("/api/microfono", { accion: "fin", descartar }).catch(() => {});
    return; // el resultado llega por el evento "microfono"
  }
  pararNavegador(descartar);
}

/** Resultado de la transcripción (servidor o ventana). */
function textoDictado(texto: string, error?: string): void {
  estado.transcribiendo = false;
  estado.grabando = false;
  pintarEstado();
  if (error) { avisar(error, 6000); return; }
  if (!texto) { avisar("No se escuchó nada. Mantén apretado el micrófono mientras hablas."); return; }
  const caja = $<HTMLTextAreaElement>("caja");
  if (estado.revisarVoz) { caja.value = texto; crecerCaja(); if (modoActual() === "reposo" || modoActual() === "actividad") ponerModo("caja", { enfocar: true }); caja.focus(); return; }
  void enviar(texto, true);
}

async function grabarNavegador(): Promise<void> {
  await api("/api/microfono", { accion: "inicio" }).catch(() => {}); // fija la entrada de la placa si hace falta
  try {
    flujo = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, noiseSuppression: true, echoCancellation: true } });
  } catch (e) {
    const n = (e as DOMException).name;
    avisarSinMicrofono(n === "NotFoundError" ? "No encuentro un micrófono." : `No hay micrófono disponible (${n}).`);
    return;
  }
  trozos = [];
  grabador = new MediaRecorder(flujo, MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? { mimeType: "audio/webm;codecs=opus" } : undefined);
  grabador.ondataavailable = (ev) => { if (ev.data.size) trozos.push(ev.data); };
  grabador.onstop = () => void enviarAudioNavegador();
  grabador.start(250);
  estado.grabando = true;
  estado.automatico = false;
  // Corte por silencio para el clic corto: 2 s callado después de hablar, o 6 s sin voz.
  ctxAudio = new AudioContext();
  const an = ctxAudio.createAnalyser();
  an.fftSize = 1024;
  ctxAudio.createMediaStreamSource(flujo).connect(an);
  const datos = new Float32Array(an.fftSize);
  const t0 = Date.now();
  let ultimaVoz = 0;
  let huboVoz = false;
  vadReloj = window.setInterval(() => {
    an.getFloatTimeDomainData(datos);
    let s = 0;
    for (const v of datos) s += v * v;
    const rms = Math.sqrt(s / datos.length);
    if (rms > 0.02) { huboVoz = true; ultimaVoz = Date.now(); }
    const t = Date.now() - t0;
    if (estado.automatico && ((huboVoz && Date.now() - ultimaVoz > 2000) || (!huboVoz && t > 6000) || t > 30_000)) pararNavegador(!huboVoz);
  }, 120);
}

let descartarNavegador = false;
function pararNavegador(descartar: boolean): void {
  clearInterval(vadReloj);
  descartarNavegador = descartar;
  estado.grabando = false;
  estado.transcribiendo = !descartar;
  try { grabador?.stop(); } catch { /* ya parado */ }
  flujo?.getTracks().forEach((t) => t.stop());
  void ctxAudio?.close();
  pintarEstado();
}

async function enviarAudioNavegador(): Promise<void> {
  const audio = new Blob(trozos, { type: grabador?.mimeType || "audio/webm" });
  grabador = null;
  if (descartarNavegador) { estado.transcribiendo = false; pintarEstado(); return; }
  if (audio.size < 2000) { textoDictado("", "No se escuchó nada. Mantén apretado el micrófono mientras hablas."); return; }
  try {
    const r = await api<{ texto: string }>("/api/audio", audio);
    textoDictado(r.texto);
  } catch (e) {
    textoDictado("", `No se pudo transcribir: ${(e as Error).message}`);
  }
}

/** Un aviso grave del vigía (disco, un servicio de NexOS caído, falta de memoria, batería): una línea con "Ver", que abre
 *  la app Agentes en la ficha de Nexo, "Lo que sabe del equipo" (conciencia de la máquina, 2.4). La bitácora y sus
 *  ajustes viven en la app, no en la isla. */
function avisarConVer(texto: string, ruta: string): void {
  ponerModo("respuesta");
  const t = $("tostada");
  t.innerHTML = `${esc(texto)} <button type="button" class="boton chico" id="tostada-ver">Ver</button>`;
  t.hidden = false;
  document.getElementById("tostada-ver")?.addEventListener("click", () => { t.hidden = true; void api("/api/agentes", { ruta }); });
  clearTimeout(estado.relojAviso);
  estado.relojAviso = window.setTimeout(() => { t.hidden = true; }, 15_000);
}

function avisarSinMicrofono(texto: string): void {
  ponerModo("respuesta");
  const t = $("tostada");
  t.innerHTML = `${esc(texto)} <button type="button" class="boton chico" id="tostada-sonido">Ajustes de sonido</button>`;
  t.hidden = false;
  document.getElementById("tostada-sonido")?.addEventListener("click", () => void api("/api/sonido", {}));
  clearTimeout(estado.relojAviso);
  estado.relojAviso = window.setTimeout(() => { t.hidden = true; }, 8000);
}

// ---------- Respuesta hablada (Piper) ----------

let audioVoz: HTMLAudioElement | null = null;
// "Hola Nexo" mientras NexOS habla (spec de la voz, 3.2): la voz se pausa en el acto y queda retenida; vuelve si fue
// falso (evento seguir_voz) o se descarta (callar). Al panel se le avisa cuándo suena y cuándo para (/api/hablando).
let vozRetenida = false;
let avisadoHablando: boolean | null = null;

function avisarHablando(sonando: boolean): void {
  if (avisadoHablando === sonando) return;
  avisadoHablando = sonando;
  void fetch("/api/hablando", { method: "POST", headers: { "X-Nexos-Token": TOKEN, "Content-Type": "application/json" }, body: JSON.stringify({ hablando: sonando }) }).catch(() => {});
}

/** Lee las dos primeras oraciones (unos 300 caracteres), sin comandos, rutas largas ni tablas. */
function textoParaLeer(t: string): string {
  const limpio = t
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`]*`/g, " ")
    .replace(/^\s*\|.*$/gm, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/(?:~|\/)[\w.-]*(?:\/[\w.-]+){2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const oraciones = limpio.match(/[^.!?]+[.!?]+|[^.!?]+$/g) ?? [limpio];
  let salida = "";
  for (const o of oraciones.slice(0, 2)) { if ((salida + o).length > 300) break; salida += o; }
  if (!salida) salida = limpio.slice(0, 300);
  return salida.trim() + (salida.trim().length < limpio.length - 5 ? " El resto está en el panel." : "");
}

async function hablar(id: string, texto: string): Promise<void> {
  estado.leidos.add(id);
  const t = textoParaLeer(texto);
  if (!t) return;
  try {
    const r = await fetch("/api/hablar", { method: "POST", headers: { "X-Nexos-Token": TOKEN, "Content-Type": "application/json" }, body: JSON.stringify({ texto: t }) });
    if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
    const url = URL.createObjectURL(await r.blob());
    pararVoz();
    const a = new Audio(url);
    audioVoz = a;
    a.onplaying = () => { if (audioVoz === a) avisarHablando(true); };
    a.onpause = () => { if (audioVoz === a && !a.ended) avisarHablando(false); };
    a.onended = () => {
      URL.revokeObjectURL(url);
      if (audioVoz !== a) return;
      estado.hablando = false; audioVoz = null; vozRetenida = false; avisarHablando(false); pintarEstado();
    };
    estado.hablando = true;
    pintarEstado();
    await audioVoz.play();
  } catch (e) {
    estado.hablando = false;
    pintarEstado();
    avisar(`No se pudo leer la respuesta: ${(e as Error).message}`);
  }
}

/** Corta la voz y la descarta (no se puede reanudar): el texto de la respuesta queda en la isla. */
function pararVoz(): void {
  if (audioVoz) { audioVoz.pause(); audioVoz = null; }
  vozRetenida = false;
  avisarHablando(false);
  if (estado.hablando) { estado.hablando = false; pintarEstado(); }
}

const NOMBRE_NIVEL: Record<string, string> = { pleno: "pleno", suave: "casi sólido", apagado: "sólido" };
const NOMBRE_PREF: Record<string, string> = { automatico: "automático", siempre: "siempre", nunca: "nunca" };

function pintarVidrio(): void {
  const { preferencia, nivel } = estado.vidrio;
  document.querySelectorAll<HTMLButtonElement>("[data-vidrio]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.vidrio === preferencia)));
  rovingRadios();
  $("bv-vidrio-texto").textContent = preferencia === "automatico"
    ? `Vidrio: automático (ahora ${NOMBRE_NIVEL[nivel] ?? nivel}). ${nivel === "pleno" ? "Tu equipo lo mueve bien." : nivel === "suave" ? "Con batería queda casi sólido." : "Este equipo no tiene aceleración gráfica."}`
    : `Vidrio: ${NOMBRE_PREF[preferencia]}.`;
}

// ---------- Escucha "Hola Nexo" (parte e): ajuste, micrófono de la isla y pausa en un toque ----------

const NOMBRE_ESCUCHA: Record<string, string> = { apagada: "apagada", automatica: "automática", siempre: "siempre" };
/** Lo que cabe al lado del interruptor de "Más". */
const ESTADO_CORTO: Record<string, string> = {
  escuchando: "esperando la frase", sin_eco: "esperando la frase", grabando: "grabando", transcribiendo: "transcribiendo", pausa: "en pausa",
  bateria: "en pausa con batería", bloqueada: "en pausa", silenciado: "micrófono silenciado", error: "sin micrófono", arrancando: "arrancando",
};
const ESTADO_OIDO: Record<string, string> = {
  escuchando: "esperando “Hola Nexo”", sin_eco: "esperando “Hola Nexo” (sin cancelación de eco)", grabando: "grabando tu pedido", transcribiendo: "transcribiendo tu pedido", pausa: "en pausa", bateria: "en pausa con batería",
  bloqueada: "en pausa con la pantalla bloqueada", silenciado: "micrófono silenciado", error: "no encuentro el micrófono",
  arrancando: "arrancando", apagada: "apagada",
};

/** Grupos de opciones (Vidrio, Escucha, Responder hablando) con el patrón de radio de ARIA: una sola parada de Tab
 *  (la opción marcada) y las flechas cambian de opción (spec v3, criterio 15: todo el recorrido sin mouse). */
function rovingRadios(): void {
  document.querySelectorAll<HTMLElement>('[role="radiogroup"]').forEach((g) => {
    const radios = [...g.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const marcado = radios.find((r) => r.getAttribute("aria-checked") === "true") ?? radios[0];
    radios.forEach((r) => { r.tabIndex = r === marcado ? 0 : -1; });
  });
}

function teclasRadios(ev: KeyboardEvent): void {
  const r = (ev.target as HTMLElement).closest<HTMLButtonElement>('[role="radio"]');
  if (!r || !["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"].includes(ev.key)) return;
  const radios = [...(r.closest('[role="radiogroup"]')?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
  const i = radios.indexOf(r);
  const j = ev.key === "Home" ? 0 : ev.key === "End" ? radios.length - 1
    : (i + (ev.key === "ArrowRight" || ev.key === "ArrowDown" ? 1 : -1) + radios.length) % radios.length;
  ev.preventDefault();
  radios[j].focus();
  // Lo que gasta no se elige al pasar con las flechas: pide confirmación con Enter o un clic (regla 6.4).
  if (!radios[j].dataset.gasta) radios[j].click();
}

function pintarEscucha(): void {
  const { preferencia, estado: e } = estado.escucha;
  document.querySelectorAll<HTMLButtonElement>("[data-escucha]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.escucha === preferencia)));
  // "Más": un interruptor (spec del ecosistema, 4b); los tres valores están en Ajustes de NexOS.
  $("mas-escucha").setAttribute("aria-checked", String(preferencia !== "apagada"));
  $("escucha-estado").textContent = preferencia === "apagada" ? "apagada" : ESTADO_CORTO[e] ?? NOMBRE_ESCUCHA[preferencia] ?? preferencia;
  $("bv-escucha-texto").textContent = preferencia === "apagada"
    ? "Escucha con “Hola Nexo”: apagada. Préndela si quieres hablarle sin tocar nada."
    : `Escucha con “Hola Nexo”: ${NOMBRE_ESCUCHA[preferencia]}. ${preferencia === "automatica" ? "Con batería se pausa sola." : "También con batería."}`;
  const b = $<HTMLButtonElement>("oido");
  b.hidden = preferencia === "apagada";
  b.dataset.oido = e;
  const accion = e === "pausa" ? "Reanudar" : e === "escuchando" || e === "sin_eco" || e === "grabando" ? "Pausar" : "";
  const texto = e === "silenciado" ? "Micrófono silenciado" : `Escucha: ${ESTADO_OIDO[e] ?? e}`;
  b.setAttribute("aria-label", accion ? `${texto}. ${accion} (Super+Mayús+M)` : texto);
  b.title = accion ? `${texto}. Clic para ${accion.toLowerCase()}` : texto;
  rovingRadios();
}

async function elegirEscucha(preferencia: string): Promise<void> {
  estado.escucha = { ...estado.escucha, preferencia, estado: preferencia === "apagada" ? "apagada" : "arrancando" };
  pintarEscucha();
  try { estado.escucha = await api<{ preferencia: string; estado: string }>("/api/escucha", { preferencia }); } catch { /* el próximo estado lo corrige */ }
  pintarEscucha();
}

// ---------- Sugerencia de rendimiento (criterio 23): una línea en la franja, 20 s, sin ventana ni foco ----------

let relojSugerencia = 0;
function mostrarSugerencia(s: { ajuste: string; texto: string }): void {
  if (!estado.sugerencias.some((x) => x.ajuste === s.ajuste)) estado.sugerencias.push(s);
  pintarSugerencias();
  // No tapa un pedido en curso ni la caja abierta: en esos casos queda solo como primera línea de Más.
  if (pedidoActivo() || estado.grabando || !["reposo", "actividad"].includes(modoActual())) return;
  estado.sugerenciaVisible = s.ajuste;
  estado.avisoTemporal = s.texto;
  if (modoActual() === "reposo") ponerModo("actividad");
  pintarEstado();
  clearTimeout(estado.relojAviso);
  clearTimeout(relojSugerencia);
  relojSugerencia = window.setTimeout(ocultarSugerencia, 20_000);
}

function ocultarSugerencia(): void {
  clearTimeout(relojSugerencia);
  estado.sugerenciaVisible = "";
  estado.avisoTemporal = "";
  pintarEstado();
  if (modoActual() === "actividad" && !pedidoActivo() && !estado.hablando) ponerModo("reposo");
}

function pintarSugerencias(): void {
  const s = estado.sugerencias[0];
  $("mas-sugerencia").hidden = !s;
  $("mas-sugerencia-texto").textContent = s ? s.texto : "";
  $("mas-sugerencia").dataset.ajuste = s ? s.ajuste : "";
}

async function contestarSugerencia(ajuste: string, si: boolean): Promise<void> {
  if (!ajuste) return;
  ocultarSugerencia();
  estado.sugerencias = estado.sugerencias.filter((x) => x.ajuste !== ajuste);
  pintarSugerencias();
  try {
    const r = await api<{ texto: string; vidrio: { preferencia: string; nivel: string; aceleracion: boolean }; escucha: { preferencia: string; estado: string } }>("/api/sugerencia", { ajuste, respuesta: si ? "si" : "no" });
    estado.vidrio = { ...estado.vidrio, ...r.vidrio };
    estado.escucha = r.escucha;
    pintarVidrio();
    pintarEscucha();
    avisar(r.texto, 6000);
  } catch (e) { avisar(`No se pudo aplicar: ${(e as Error).message}`); }
}

async function pausarEscucha(): Promise<void> {
  try {
    const r = await api<{ preferencia: string; estado: string; pausa: boolean }>("/api/escucha/pausa", {});
    // nexos-oido lo aplica en medio segundo y avisa; mientras tanto se muestra lo pedido.
    estado.escucha = { preferencia: r.preferencia, estado: r.pausa ? "pausa" : "arrancando" };
    pintarEscucha();
  } catch (e) { avisar(`No se pudo pausar la escucha: ${(e as Error).message}`); }
}

async function elegirVidrio(preferencia: string): Promise<void> {
  estado.vidrio = { ...estado.vidrio, preferencia };
  pintarVidrio();
  try { estado.vidrio = { ...estado.vidrio, ...(await api<{ preferencia: string; nivel: string; aceleracion: boolean }>("/api/vidrio", { preferencia })) }; } catch { /* el próximo estado lo corrige */ }
  pintarVidrio();
}

// ---------- Gestos con la cámara (docs/gestos-camara-spec.md) ----------

const PAUSA_GESTOS: Record<string, string> = {
  usuario: "en pausa", bateria: "en pausa con batería", bloqueo: "en pausa: pantalla bloqueada", tapa: "en pausa: tapa cerrada",
  otra_app: "en pausa: otra app usa la cámara", error: "sin cámara",
};

function pintarGestos(): void {
  const g = estado.gestos;
  const prendidos = g.preferencia !== "apagados";
  const pausa = PAUSA_GESTOS[g.pausa] ?? (g.activo ? "arrancando" : "en pausa");
  $("mas-gestos").setAttribute("aria-checked", String(prendidos));
  $("gestos-estado").textContent = !prendidos ? "apagados" : g.camara ? "mirando" : pausa;
  // El ícono no se puede ocultar mientras la cámara mira; en pausa queda tachado para volver con un clic.
  const icono = g.camara ? "mirando" : "pausa";
  const etiqueta = g.camara ? "La cámara mira para los gestos. Clic para pausar" : `Gestos ${pausa}. Clic para seguir`;
  for (const id of ["camara-isla", "camara-barra"]) {
    const b = $(id);
    b.hidden = !prendidos;
    b.dataset.camara = icono;
    b.setAttribute("aria-label", etiqueta);
    b.title = etiqueta;
  }
  document.body.dataset.camara = prendidos ? icono : "no";
}

async function elegirGestos(valor: string): Promise<void> {
  estado.gestos = { ...estado.gestos, preferencia: valor as EstadoGestos["preferencia"] };
  pintarGestos();
  try { estado.gestos = { ...estado.gestos, ...(await api<EstadoGestos>("/api/gestos", { accion: "preferencia", valor })) }; } catch { /* el próximo estado lo corrige */ }
  pintarGestos();
}

let cifraPintada = 0;
function pintarCuentaGestos(texto: string): void {
  const n = estado.cuentaGestos;
  const activa = n > 0 && texto === estado.cuentaTexto;
  if (activa) {
    for (const id of ["aviso-texto", "estado-linea"]) {
      const cifra = document.createElement("span");
      cifra.className = n !== cifraPintada ? "cifra-cuenta cifra-nueva" : "cifra-cuenta";
      cifra.textContent = String(n);
      $(id).append(" ", cifra);
    }
  }
  cifraPintada = activa ? n : 0;
}

/** Tono suave al armar los gestos: dos notas cortas, bajito (WebAudio, sin archivos). */
let audioTono: AudioContext | null = null;
function tonoGestos(): void {
  try {
    audioTono ??= new AudioContext();
    const t = audioTono.currentTime;
    for (const [f, d] of [[660, 0], [880, 0.09]]) {
      const o = audioTono.createOscillator();
      const g = audioTono.createGain();
      o.type = "sine";
      o.frequency.value = f;
      g.gain.setValueAtTime(0, t + d);
      g.gain.linearRampToValueAtTime(0.05, t + d + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.16);
      o.connect(g).connect(audioTono.destination);
      o.start(t + d);
      o.stop(t + d + 0.18);
    }
  } catch { /* sin audio: queda la línea en la isla */ }
}

// ---------- Guía de gestos: visor, práctica y ajustes (spec de gestos, sección 12) ----------

type GestoGuia = { id: string; familia: string; nombre: string; corto: string; que: string; gestos: string[]; mas?: boolean };
const GESTOS_GUIA: GestoGuia[] = [
  { id: "armar", familia: "Palma", nombre: "Palma quieta", corto: "Quieta", que: "Arma los gestos por 4 segundos. Siempre primero.", gestos: [] },
  { id: "barrido", familia: "Palma", nombre: "Barrido a los lados", corto: "A los lados", que: "Ventana siguiente o anterior.", gestos: ["ventana_siguiente", "ventana_anterior"] },
  { id: "arriba", familia: "Palma", nombre: "Barrido hacia arriba", corto: "Arriba", que: "Abre NexOS escuchando.", gestos: ["abrir_nexos"] },
  { id: "abajo", familia: "Palma", nombre: "Barrido hacia abajo", corto: "Abajo", que: "Minimiza la ventana activa.", gestos: ["minimizar"] },
  { id: "dos", familia: "Dos dedos", nombre: "Dos dedos quietos", corto: "Quietos", que: "Pausa o sigue la música o el video.", gestos: ["play_pausa"] },
  { id: "dos_barrido", familia: "Dos dedos", nombre: "Dos dedos a los lados", corto: "A los lados", que: "Pista siguiente o anterior.", gestos: ["pista_siguiente", "pista_anterior"] },
  { id: "pulgar", familia: "Pulgar", nombre: "Pulgar arriba o abajo", corto: "Arriba o abajo", que: "Sube o baja el volumen mientras lo sostienes.", gestos: ["volumen_sube", "volumen_baja"] },
  { id: "puno", familia: "Puño", nombre: "Puño sostenido", corto: "Sostenido", que: "Cierra la ventana activa. Abre la mano para cancelar.", gestos: ["cerrar_ventana"] },
  // "Más gestos" (spec 13.7): después de los siete básicos. Se practican aunque estén apagados en Ajustar.
  { id: "pinza", familia: "Pinza", nombre: "Pinza, como el gesto de OK", corto: "Mover", que: "Pulgar e índice juntos y los otros tres dedos estirados, como el OK. Quieto medio segundo hasta que diga Agarrada, mueve la mano y ábrela para soltar.", gestos: [], mas: true },
  { id: "borde", familia: "Pinza", nombre: "Soltar en un borde", corto: "A un borde", que: "A un lado: media pantalla. Arriba: maximiza.", gestos: [], mas: true },
  { id: "desplazar", familia: "Dos dedos", nombre: "Dos dedos arriba o abajo", corto: "Desplazar", que: "Desplaza la ventana activa. Sostén lejos para seguir.", gestos: ["desplazar_arriba", "desplazar_abajo"], mas: true },
  { id: "contar", familia: "Contar", nombre: "Contar dedos", corto: "1, 3 o 4", que: "Uno, tres o cuatro dedos sostenidos: los atajos de Ajustar.", gestos: ["atajo_1", "atajo_3", "atajo_4"], mas: true },
];
const NOMBRE_GESTO: Record<string, string> = {
  ventana_siguiente: "Ventana siguiente", ventana_anterior: "Ventana anterior", abrir_nexos: "Abrir NexOS", minimizar: "Minimizar",
  cerrar_ventana: "Cerrar la ventana", play_pausa: "Pausa o sigue", pista_siguiente: "Pista siguiente", pista_anterior: "Pista anterior",
  volumen_sube: "Subir el volumen", volumen_baja: "Bajar el volumen",
  desplazar_arriba: "Desplazar hacia arriba", desplazar_abajo: "Desplazar hacia abajo",
  atajo_1: "Atajo de un dedo", atajo_3: "Atajo de tres dedos", atajo_4: "Atajo de cuatro dedos",
};
const CASI: Record<string, string> = {
  sin_armar: "Faltó armar con la palma: muéstrala quieta primero",
  corto: "Muy corto: lleva la mano más lejos",
  lento: "Muy lento: hazlo de un solo movimiento",
  soltaste: "Soltaste antes de tiempo",
};
const AVISO_VISOR: Record<string, string> = { sin_mano: "No veo ninguna mano", acercar: "Acerca la mano", alejar: "Aleja la mano", luz: "Poca luz" };
// Conexiones de los 21 puntos de MediaPipe (muñeca, pulgar, índice, medio, anular, meñique y la palma).
const HUESOS = [[0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12], [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]];

const guia = { elegido: "armar", forzado: "", hechos: new Set<string>(), soloMano: false, ultimo: 0, dibujando: false, relojResultado: 0 };

function movimientoReducido(): boolean {
  return document.body.dataset.sinAnimacion === "true" || matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Orden de la práctica: primero la palma, sola; después un barrido; después el resto, en cualquier orden. */
function habilitado(id: string): boolean {
  if (id === "armar" || id === guia.forzado) return true;
  if (!guia.hechos.has("armar")) return false;
  if (id === "barrido") return true;
  return guia.hechos.has("barrido");
}

function pintarListaGuia(): void {
  const bloque = (lista: GestoGuia[]) => [...new Set(lista.map((g) => g.familia))].map((f) => `<div class="guia-familia"><span class="guia-familia-nombre">${esc(f)}</span>${lista.filter((g) => g.familia === f).map((g) => {
    const hecho = guia.hechos.has(g.id);
    return `<button type="button" class="guia-chip" data-gesto-guia="${g.id}" aria-pressed="${g.id === guia.elegido}" ${habilitado(g.id) ? "" : "disabled"} data-hecho="${hecho}" aria-label="${esc(g.nombre)}${hecho ? ": salió bien" : ""}">${hecho ? `<span class="guia-ok" aria-hidden="true">${icono("marca")}</span>` : ""}${esc(g.corto)}</button>`;
  }).join("")}</div>`).join("");
  // Los gestos nuevos van en un segundo bloque, después de los siete básicos (spec 13.7).
  $("guia-gestos").innerHTML = bloque(GESTOS_GUIA.filter((g) => !g.mas)) + `<div class="guia-mas-titulo">Más gestos</div>` + bloque(GESTOS_GUIA.filter((g) => g.mas));
  const n = GESTOS_GUIA.filter((g) => g.id !== "armar" && !g.mas && guia.hechos.has(g.id)).length;
  $("guia-contador").textContent = `${n} de 7`;
}

/** Muestra un gesto: su animación (o la imagen fija con movimiento reducido), nombre y qué hace. Un solo video a la vez. */
function elegirGestoGuia(id: string): void {
  const g = GESTOS_GUIA.find((x) => x.id === id);
  if (!g || !habilitado(id)) return;
  guia.elegido = id;
  $("guia-nombre").textContent = g.nombre;
  $("guia-que").textContent = g.que;
  const video = $<HTMLVideoElement>("guia-video");
  const img = $<HTMLImageElement>("guia-imagen");
  const quieto = movimientoReducido();
  video.hidden = quieto;
  img.hidden = !quieto;
  if (quieto) { video.pause(); video.removeAttribute("src"); img.src = `/gestos/${id}.webp`; }
  else { video.poster = `/gestos/${id}.webp`; video.src = `/gestos/${id}.webm`; void video.play().catch(() => {}); }
  $("guia-ventana").hidden = id !== "puno";
  $("guia-ventana-cuenta").textContent = "";
  pintarListaGuia();
}

function resultadoGuia(texto: string, ok: boolean): void {
  const r = $("guia-resultado");
  r.innerHTML = ok ? `<span class="guia-ok">${icono("marca")}</span>${esc(texto)}` : esc(texto);
  r.dataset.ok = String(ok);
  r.classList.remove("cifra-nueva");
  void r.offsetWidth;
  r.classList.add("cifra-nueva");
  clearTimeout(guia.relojResultado);
  guia.relojResultado = window.setTimeout(() => { r.textContent = ""; }, 4000);
}

/** Un gesto salió bien en la práctica: se marca y, si era el elegido, pasa al siguiente que falte. */
function marcarGuia(id: string, texto: string): void {
  resultadoGuia(texto, true);
  if (!habilitado(id)) return;
  guia.hechos.add(id);
  // Con un gesto pedido (el banco), la pantalla se queda en ese gesto para todos los intentos.
  if (id === guia.elegido && !guia.forzado) {
    // Primero los siete básicos; los de "Más gestos" recién cuando se elige uno de ellos.
    const siguiente = GESTOS_GUIA.find((g) => !guia.hechos.has(g.id) && habilitado(g.id) && (!g.mas || GESTOS_GUIA.find((x) => x.id === id)?.mas));
    window.setTimeout(() => { if (modoActual() === "guia") elegirGestoGuia(siguiente?.id ?? id); }, 1200);
  }
  pintarListaGuia();
}

/** Abre la guía; con `gesto` (lo pide el banco de gestos), ese gesto queda elegido y habilitado aunque falten los básicos. */
function abrirGuia(gesto?: string): void {
  if (gesto && GESTOS_GUIA.some((g) => g.id === gesto)) { guia.forzado = gesto; guia.elegido = gesto; } else guia.forzado = "";

  pintarListaGuia();
  ponerModo("guia", { enfocar: true });
  elegirGestoGuia(guia.elegido);
  $("visor-pausa").hidden = true;
  void api("/api/gestos", { accion: "guia", abierta: true }).catch(() => {});
}

function cerrarGuia(): void {
  const video = $<HTMLVideoElement>("guia-video");
  video.pause();
  video.removeAttribute("src");
  video.load();
  void api("/api/gestos", { accion: "guia", abierta: false }).catch(() => {});
}

function volverDeGuia(): void {
  ponerModo(estado.actual ? "respuesta" : "caja");
}

/** Un cuadro del visor: la imagen en espejo (o fondo liso con "Solo la mano") y el esqueleto encima. */
async function dibujarVisor(d: { jpg: string; puntos: number[][] | null; aviso: string; armado?: boolean }): Promise<void> {
  if (guia.dibujando || modoActual() !== "guia") return;
  guia.dibujando = true;
  try {
    const lienzo = $<HTMLCanvasElement>("visor-lienzo");
    const ctx = lienzo.getContext("2d");
    if (!ctx) return;
    const W = lienzo.width, H = lienzo.height;
    if (guia.soloMano) {
      ctx.fillStyle = "#0B1320";
      ctx.fillRect(0, 0, W, H);
    } else {
      // Sin fetch: la política de la página (connect-src 'self') no deja pedir URLs data:.
      const bin = atob(d.jpg);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const bmp = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
      ctx.save();
      ctx.translate(W, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(bmp, 0, 0, W, H);
      ctx.restore();
      bmp.close();
    }
    if (d.puntos) {
      const p = d.puntos.map(([x, y]) => [(1 - x) * W, y * H]);
      ctx.lineCap = "round";
      ctx.lineWidth = 3;
      ctx.strokeStyle = d.armado ? "#F97316" : "rgba(247, 243, 236, 0.92)";
      ctx.beginPath();
      for (const [a, b] of HUESOS) { ctx.moveTo(p[a][0], p[a][1]); ctx.lineTo(p[b][0], p[b][1]); }
      ctx.stroke();
      ctx.fillStyle = "#F97316";
      for (const [x, y] of p) { ctx.beginPath(); ctx.arc(x, y, 3.2, 0, Math.PI * 2); ctx.fill(); }
    }
    const aviso = $("visor-aviso");
    aviso.hidden = !d.aviso;
    aviso.textContent = AVISO_VISOR[d.aviso] ?? "";
  } catch { /* un cuadro que no se pudo dibujar: viene otro */ } finally {
    guia.dibujando = false;
  }
}

function practica(d: { que: string; gesto?: string; motivo?: string; fase?: string; resta?: number; dx?: number; dy?: number; dedos?: number }): void {
  if (modoActual() !== "guia") return;
  // v2: en la práctica no se mueve ninguna ventana ni se abre ningún atajo; solo se cuenta si salió.
  if (d.que === "arrastre") {
    if (d.fase === "inicio") { resultadoGuia("Agarrada: mueve la mano y ábrela para soltar", false); return; }
    if (d.fase !== "fin") return;
    if (d.motivo === "perdida") { resultadoGuia("Se perdió la mano: la ventana quedaría donde estaba", false); return; }
    marcarGuia("pinza", d.motivo === "puno" ? "Soltaste con el puño: no cierra nada" : "Soltaste la ventana");
    // Un recorrido largo a un lado o hacia arriba es lo que en el escritorio termina en un borde.
    if (Math.abs(d.dx ?? 0) >= 0.8 || (d.dy ?? 0) <= -0.6) marcarGuia("borde", "Así se manda a un borde");
    return;
  }
  if (d.que === "atajo") {
    if (d.fase === "inicio") resultadoGuia(`Contando ${d.dedos === 1 ? "un dedo" : `${d.dedos} dedos`}: sostén`, false);
    else if (d.fase === "cancelado") resultadoGuia(CASI.soltaste, false);
    return;
  }
  if (d.que === "armado") { marcarGuia("armar", "Gestos listos: ahora el gesto"); return; }
  if (d.que === "visor_pausa") { $("visor-pausa").hidden = false; return; }
  if (d.que === "casi") { resultadoGuia(CASI[d.motivo ?? ""] ?? "No salió", false); return; }
  if (d.que === "cerrar") {
    const cuenta = $("guia-ventana-cuenta");
    if (d.fase === "cancelado") { cuenta.textContent = ""; resultadoGuia(CASI.soltaste, false); return; }
    cuenta.textContent = `Cerrando… ${Math.max(1, Math.ceil((d.resta ?? 1) - 1e-6))}`;
    return;
  }
  if (d.que === "gesto" && d.gesto) {
    const g = GESTOS_GUIA.find((x) => x.gestos.includes(d.gesto!));
    if (d.gesto === "cerrar_ventana") {
      const v = $("guia-ventana");
      v.classList.add("cerrada");
      $("guia-ventana-cuenta").textContent = "";
      window.setTimeout(() => v.classList.remove("cerrada"), 1400);
    }
    if (g) marcarGuia(g.id, NOMBRE_GESTO[d.gesto] ?? g.nombre);
  }
}

/** La primera vez que se prenden los gestos (12.5): la tarjeta, con sus imágenes pedidas recién ahora. */
function mostrarPrimeraVez(): void {
  const t = $("gestos-primera");
  t.querySelectorAll<HTMLImageElement>("img[data-src]").forEach((i) => { if (!i.getAttribute("src")) i.src = i.dataset.src!; });
  t.hidden = false;
  mostrarContenido("tarjeta");
  if (modoActual() !== "respuesta") ponerModo("respuesta");
  ajustarAlto(true);
}

function cerrarPrimeraVez(): void {
  $("gestos-primera").hidden = true;
  void api("/api/gestos", { accion: "primera_vista" }).catch(() => {});
  ajustarAlto(true);
}

/** Leyenda al armar (12.6): "Gestos listos" y las familias prendidas, cada una con su ícono de una tinta. */
function pintarLeyendaGestos(texto: string): void {
  if (!estado.leyendaGestos.length || texto !== estado.leyendaTexto) return;
  const FAMILIA: Record<string, string> = { palma: "Palma", dos: "Dos dedos", pulgar: "Pulgar", puno: "Puño", pinza: "Pinza", contar: "Contar dedos" };
  const html = `Gestos listos${estado.leyendaGestos.map((l) => `<span class="leyenda-item">${icono(l.familia)}<span class="solo-lector">${esc(FAMILIA[l.familia] ?? "")}: </span>${esc(l.texto)}</span>`).join("")}`;
  $("aviso-texto").innerHTML = html;
}

function pintarBienvenida(): void {
  $("bienvenida").hidden = !estado.bienvenida;
  pintarActual();
  ajustarAlto(true);
}

function cerrarBienvenida(): void {
  if (!estado.bienvenida) return;
  estado.bienvenida = false;
  pintarBienvenida();
  void api("/api/bienvenida", {}).catch(() => {});
}

/** "Más": responder hablando es un interruptor; "Siempre", "Solo si hablé" y lo demás están en Ajustes de NexOS. */
function pintarAjustes(): void {
  $("mas-hablar").setAttribute("aria-checked", String(estado.hablar !== "nunca"));
  $("hablar-estado").textContent = estado.hablar === "nunca" ? "nunca" : estado.hablar === "siempre" ? "siempre" : "solo si hablé";
}

/** Abre Ajustes de NexOS (ventana propia) en una sección; la isla se achica. */
function abrirAjustes(seccion: "voz" | "gestos" | "apariencia"): void {
  cerrarEnLinea();
  ponerModo("reposo");
  void api("/api/nexos-ajustes/abrir", { seccion }).catch(() => avisar("No se pudo abrir Ajustes de NexOS."));
}

// ---------- Historial: las últimas 5 (decisión del 10-dic) ----------
// La isla muestra las últimas cinco y "Ver todo" abre la app Agentes en Conversaciones, con buscador, filtros y exportar.
// Tocar una abre esa conversación en la app (#/conversaciones/<agente>-<n>, si el núcleo ya la anotó; si no, la lista).
// Deshacer sigue a un toque.

type FilaHist = { id: string; texto: string; estado: string; creado: number; motor: string; modeloNombre?: string; directo?: boolean; deshecho?: boolean; deshacer?: boolean; conversacion?: string; estadoTurno?: string };
/** El estado que anotó el núcleo (el mismo de la app), en palabras y con la clase de su etiqueta. "hecho" no lleva. */
const ESTADO_TURNO: Record<string, [string, string]> = { fallo: ["error", "falló"], ahora_no: ["parado", "ahora no"], cancelado: ["parado", "cancelado"], pide_permiso: ["esperando", "pidió permiso"] };

async function cargarHistorial(): Promise<void> {
  const lista = $("lista-historial");
  const aviso = $("historial-estado");
  if (!lista.childElementCount) lista.innerHTML = Array.from({ length: 5 }, () => '<li class="esqueleto"><span></span></li>').join("");
  aviso.textContent = "";
  try {
    const r = await api<{ items: FilaHist[] }>("/api/historial?tam=5");
    lista.innerHTML = r.items.map((f) => {
      // El estado va en palabras solo cuando no es "hecho" (texto y color, nunca solo color). Terminado, el que anotó el
      // núcleo (el mismo que muestra la app); en curso o sin anotar, el del panel.
      const [clase, palabra] = f.deshecho ? ["deshecho", "deshecho"]
        : f.estadoTurno ? (ESTADO_TURNO[f.estadoTurno] ?? ["hecho", ""])
        : [f.estado, NOMBRES_ESTADO[f.estado] ?? f.estado];
      const marca = clase === "hecho" ? "" : `<span class="etiqueta ${esc(clase)}">${esc(palabra)}</span>`;
      return `<li><button type="button" class="item conversacion" data-conversacion="${esc(f.conversacion ?? "")}" title="${esc(f.texto)}">`
        + `<span class="texto">${esc(f.texto)}</span>${marca}<span class="cuando">${esc(fechaCorta(f.creado))}</span>`
        + `<span class="solo-lector">, ${esc(quienRespondio(f))}; abre la conversación en la app Agentes</span></button>`
        + `<span class="hueco-deshacer">${f.deshacer ? `<button type="button" class="boton chico fantasma" data-deshacer="${esc(f.id)}">Deshacer</button>` : ""}</span></li>`;
    }).join("");
    // Con algún Deshacer, todos los renglones le guardan el lugar: las horas quedan en una columna.
    lista.classList.toggle("con-deshacer", r.items.some((f) => f.deshacer));
    if (!r.items.length) aviso.textContent = "Todavía no hay conversaciones.";
  } catch (e) {
    lista.innerHTML = "";
    aviso.innerHTML = `No se pudo cargar el historial (${esc((e as Error).message)}). <button type="button" class="enlace" id="historial-reintentar">Reintentar</button>`;
    document.getElementById("historial-reintentar")?.addEventListener("click", () => void cargarHistorial());
  }
  ajustarAlto(true);
}

/** La app Agentes en una sección (#/capacidades, #/conversaciones, el equipo): la abre si está cerrada; si está abierta,
 *  la trae al frente y navega. La isla vuelve a la burbuja. */
function abrirEnAgentes(ruta?: string, conversacion?: string): void {
  cerrarEnLinea();
  ponerModo("reposo");
  void api("/api/agentes", { ...(ruta ? { ruta } : {}), ...(conversacion ? { conversacion } : {}) }).catch(() => avisar("No se pudo abrir la app Agentes."));
}

// ---------- Eventos del servidor (SSE) ----------

function conectar(): void {
  // La clave de lectura va en la cookie que puso el canje (auditoría B2), no en la dirección.
  const es = new EventSource("/api/eventos");
  const datos = <T>(ev: Event) => JSON.parse((ev as MessageEvent).data) as T;
  es.addEventListener("saludo", (ev) => { estado.saludo = datos<{ texto: string }>(ev).texto; pintarEstado(); $<HTMLTextAreaElement>("caja").focus(); });
  es.addEventListener("hola", () => { if (estado.desconectado) { estado.desconectado = ""; void cargarTodo(); } });
  es.addEventListener("pedido", (ev) => actualizar(datos<{ pedido: Pedido }>(ev).pedido));
  es.addEventListener("texto", (ev) => {
    const d = datos<{ pedido: string; texto: string }>(ev);
    const p = estado.pedidos.get(d.pedido);
    if (!p) return;
    p.parcial = (p.parcial ?? "") + d.texto;
    if (d.pedido !== estado.actual) return;
    const el = document.querySelector("#tarjeta-actual .respuesta-texto.parcial");
    if (el) { el.textContent = p.parcial.trim(); ajustarAlto(); } else pintarActual();
  });
  es.addEventListener("progreso", (ev) => {
    const d = datos<{ pedido: string; paso: string; linea: string }>(ev);
    const s = estado.pedidos.get(d.pedido)?.pasos.find((x) => x.id === d.paso);
    if (s) { s.progreso = d.linea; if (d.pedido === estado.actual) pintarActual(); }
  });
  es.addEventListener("confirmacion", (ev) => void mostrarConfirmacion(datos<Confirmacion>(ev)));
  es.addEventListener("confirmacion_cerrada", (ev) => {
    const d = datos<{ id: string }>(ev);
    if (estado.confirmaciones.some((c) => c.id === d.id) && !$("modal").hidden) cerrarModal(false);
    estado.confirmaciones = estado.confirmaciones.filter((c) => c.id !== d.id);
    pintarEstado();
  });
  es.addEventListener("ajustes", (ev) => {
    const a = datos<{ ajustes: { motor: string; revisarVoz: boolean; hablar: Hablar; saltarAnuncios?: boolean } }>(ev).ajustes;
    estado.motor = a.motor;
    estado.revisarVoz = a.revisarVoz;
    estado.saltarAnuncios = a.saltarAnuncios === true;
    estado.hablar = a.hablar;
    pintarChip();
    pintarAjustes();
  });
  // Elegir modelo: la lista cambió (otro modelo, uno nuevo bajado o borrado, un servidor), la descarga y la preparación.
  es.addEventListener("modelos", () => { void cargarMotores(); });
  es.addEventListener("descarga", (ev) => {
    const d = datos<{ estado: string; modelo: string; completado?: number; total?: number; error?: string; fabrica?: boolean }>(ev);
    // El modelo de fábrica que se baja solo en una instalación nueva: la franja dice "Preparando el modelo local… N %".
    if (d.fabrica) {
      estado.modeloFabrica = d.estado === "bajando" || d.estado === "esperando_red" ? { estado: d.estado, completado: d.completado ?? 0, total: d.total ?? 0 } : null;
      if (d.estado === "lista") avisar("Listo: el modelo local quedó preparado.", 6000);
      else if (d.estado === "no_entra" && d.error) avisar(d.error, 12000);
      pintarEstado();
      if (document.body.dataset.contenido === "motor") void cargarMotores();
      return;
    }
    if (sel.datos) sel.datos.local.descarga = d.estado === "bajando" ? { modelo: d.modelo, completado: d.completado ?? 0, total: d.total ?? 0 } : null;
    if (d.estado === "lista") avisar(`Listo: ${d.modelo} quedó instalado.`, 6000);
    else if (d.estado === "cancelada") avisar(`Se canceló la descarga de ${d.modelo}.`, 5000);
    else if (d.estado === "error") avisar(`No se pudo bajar ${d.modelo}: ${d.error ?? "error"}`, 8000);
    if (document.body.dataset.contenido === "motor") pintarListaMotores();
  });
  let relojPreparando = 0;
  es.addEventListener("modelo_local", (ev) => {
    const d = datos<{ estado: string; nombre: string; segundos: number }>(ev);
    clearInterval(relojPreparando);
    if (d.estado === "preparando") {
      sel.preparando = { nombre: d.nombre, hasta: Date.now() + d.segundos * 1000 };
      relojPreparando = window.setInterval(() => pintarEstado(), 1000);
      if (modoActual() === "reposo") ponerModo("actividad");
    } else {
      sel.preparando = null;
      avisar(d.estado === "listo" ? `Listo: ${d.nombre} preparado en ${d.segundos} s.` : `No se pudo preparar ${d.nombre}.`, 5000);
    }
    pintarEstado();
  });
  es.addEventListener("cambio_sistema", (ev) => { estado.cambios = datos<{ cambios: CambioSistema[] }>(ev).cambios ?? []; pintarEstado(); });
  es.addEventListener("deshacer", (ev) => {
    const d = datos<{ estado: string; linea?: string }>(ev);
    if (d.estado === "progreso" && d.linea) avisar(d.linea, 60_000);
  });
  // El servidor cambió el modo (achicó al abrir una app o antes de un paso de pantalla, o Super+Espacio).
  es.addEventListener("ventana", (ev) => {
    const m = datos<{ modo: Modo }>(ev).modo;
    if (m !== modoActual()) ponerModo(m, { desdeServidor: true });
  });
  es.addEventListener("foco", () => { pararVoz(); if (estado.actual && pedidoActivo()) mostrarContenido("tarjeta"); $<HTMLTextAreaElement>("caja").focus(); });
  es.addEventListener("callar", (ev) => {
    if (datos<{ descartar?: boolean }>(ev).descartar) { pararVoz(); return; }
    if (audioVoz && !audioVoz.paused) { audioVoz.pause(); vozRetenida = true; }
  });
  es.addEventListener("seguir_voz", () => {
    if (!vozRetenida || !audioVoz) return;
    vozRetenida = false;
    void audioVoz.play().catch(() => pararVoz());
  });
  es.addEventListener("decir", (ev) => void hablar(`decir-${Date.now()}`, datos<{ texto: string }>(ev).texto));
  es.addEventListener("escuchar", () => {
    pararVoz();
    if (estado.microfono === "servidor") return; // el servidor ya empezó a grabar
    void grabarNavegador().then(() => { estado.automatico = true; pintarEstado(); });
  });
  es.addEventListener("aviso_sistema", (ev) => {
    // De otro programa (con la clave interna: el vigía, el mantenimiento o cualquiera que la tenga): se dice (B2).
    const d = datos<{ texto: string; ver?: string; deOtroPrograma?: boolean }>(ev);
    const texto = d.deOtroPrograma ? `De otro programa: ${d.texto}` : d.texto;
    if (d.ver) avisarConVer(texto, d.ver); else avisar(texto, 10_000);
  });
  es.addEventListener("modo_prueba", (ev) => { const d = datos<{ activo: boolean; texto: string }>(ev); pintarModoPrueba(d.activo ? d.texto : undefined); });
  // Cambios del equipo hechos por un agente (crear, editar, ampliar permisos, borradores): una línea; si se amplió algo
  // dentro de un pedido tuyo, con Deshacer de ese pedido (spec del ecosistema, criterio 11 y pedido 7 del núcleo).
  // Borrador de un agente (sin pedido tuyo): el resumen con Crear (sin abrir la app) y Ajustar (abre la app en el borrador).
  es.addEventListener("borrador_equipo", (ev) => {
    const d = datos<{ propuesta: string; agente: string; texto: string }>(ev);
    if (modoActual() === "reposo" || modoActual() === "actividad") ponerModo("respuesta");
    const t = $("tostada");
    t.innerHTML = `${esc(d.texto)} <button type="button" class="boton chico primario" data-borrador-crear="${esc(d.propuesta)}">Crear</button> ` +
      `<button type="button" class="boton chico" data-borrador-ajustar="${esc(d.agente)}">Ajustar</button>`;
    t.hidden = false;
    clearTimeout(estado.relojAviso);
  });
  document.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    const crear = t.closest<HTMLElement>("[data-borrador-crear]");
    if (crear) {
      $("tostada").hidden = true;
      void api<{ texto: string }>("/api/equipo/borrador", { propuesta: crear.dataset.borradorCrear }).then((r) => avisar(r.texto, 6000)).catch((e) => avisar(`No se pudo crear: ${(e as Error).message}`, 8000));
      return;
    }
    const ajustar = t.closest<HTMLElement>("[data-borrador-ajustar]");
    if (ajustar) { $("tostada").hidden = true; void api("/api/agentes", { ruta: `/equipo/${ajustar.dataset.borradorAjustar}/borrador` }); }
  });
  es.addEventListener("aviso_equipo", (ev) => {
    const d = datos<{ texto: string; pedido?: string | null }>(ev);
    if (!d.pedido) { avisar(d.texto, 12_000); return; }
    if (modoActual() === "reposo" || modoActual() === "actividad") ponerModo("respuesta");
    const t = $("tostada");
    t.innerHTML = `${esc(d.texto)} <button type="button" class="boton chico" data-deshacer="${esc(d.pedido)}">Deshacer</button>`;
    t.hidden = false;
    clearTimeout(estado.relojAviso);
    estado.relojAviso = window.setTimeout(() => { t.hidden = true; }, 30_000);
  });
  es.addEventListener("sugerencia", (ev) => mostrarSugerencia(datos<{ ajuste: string; texto: string }>(ev)));
  es.addEventListener("sugerencia_cerrada", (ev) => {
    const a = datos<{ ajuste: string }>(ev).ajuste;
    estado.sugerencias = estado.sugerencias.filter((x) => x.ajuste !== a);
    if (estado.sugerenciaVisible === a) ocultarSugerencia();
    pintarSugerencias();
  });
  es.addEventListener("oido", (ev) => {
    const d = datos<{ preferencia: string; estado: string }>(ev);
    estado.escucha = { preferencia: d.preferencia, estado: d.estado };
    pintarEscucha();
    pintarEstado();
  });
  es.addEventListener("microfono", (ev) => {
    const d = datos<{ estado: string; nivel?: number; texto?: string; error?: string; descartado?: boolean; automatico?: boolean }>(ev);
    if (d.estado === "escuchando") { estado.grabando = true; estado.automatico = d.automatico === true; pintarEstado(); }
    else if (d.estado === "transcribiendo") { estado.grabando = false; estado.transcribiendo = true; pintarEstado(); }
    else if (d.estado === "fin") { if (d.descartado) { estado.grabando = false; estado.transcribiendo = false; pintarEstado(); } else textoDictado(d.texto ?? "", d.error); }
  });
  es.addEventListener("gestos_estado", (ev) => {
    estado.gestos = { ...estado.gestos, ...datos<EstadoGestos>(ev) };
    pintarGestos();
    // Lo que se prende o apaga en Ajustes de NexOS cambia qué gestos se pueden practicar.
    if (modoActual() === "guia") pintarListaGuia();
  });
  es.addEventListener("vidrio", (ev) => { estado.vidrio = { ...estado.vidrio, ...datos<{ preferencia: string; nivel: string; aceleracion: boolean }>(ev) }; pintarVidrio(); });
  es.addEventListener("gestos_visor", (ev) => void dibujarVisor(datos<{ jpg: string; puntos: number[][] | null; aviso: string; armado?: boolean }>(ev)));
  es.addEventListener("gestos_practica", (ev) => practica(datos<{ que: string; gesto?: string; motivo?: string; fase?: string; resta?: number }>(ev)));
  es.addEventListener("gestos_primera", () => mostrarPrimeraVez());
  es.addEventListener("gestos_guia", (ev) => abrirGuia(datos<{ gesto?: string }>(ev).gesto));
  es.addEventListener("gestos", (ev) => {
    const d = datos<{ linea: string; ms?: number; tono?: boolean; cuenta?: number; leyenda?: { familia: string; texto: string }[]; boton?: { texto: string; accion: string } }>(ev);
    // "Volver a su lugar" (v2): un botón en la isla mientras dura el aviso.
    const volver = $("aviso-volver");
    volver.hidden = d.boton?.accion !== "volver";
    if (d.boton?.accion === "volver") window.setTimeout(() => { volver.hidden = true; }, d.ms ?? 5000);
    estado.cuentaGestos = d.cuenta ?? 0;
    estado.cuentaTexto = d.cuenta ? d.linea : "";
    estado.leyendaGestos = d.leyenda ?? [];
    estado.leyendaTexto = d.leyenda?.length ? d.linea : "";
    // La leyenda ensancha la isla mientras está a la vista; después vuelve a su tamaño.
    if (d.leyenda?.length && modoActual() === "actividad") void api("/api/ventana", { modo: "actividad", ancho: 560 }).catch(() => {});
    if (d.tono) tonoGestos();
    // En respuesta el aviso es una tostada de texto plano: la cifra va dentro del texto.
    avisar(d.cuenta && modoActual() === "respuesta" ? `${d.linea} ${d.cuenta}` : d.linea, d.ms ?? 1800);
  });
  es.onerror = () => { api("/api/estado").catch(() => {}); };
}

async function cargarTodo(): Promise<void> {
  const e = await api<{ recientes: Pedido[]; actual: Pedido | null; confirmaciones: Confirmacion[]; ajustes: { motor: string; revisarVoz: boolean; hablar: Hablar }; microfono: "servidor" | "navegador"; modo: Modo; saludo?: string; vidrio?: { preferencia: string; nivel: string; aceleracion?: boolean }; escucha?: { preferencia: string; estado: string }; dock?: string; sugerencias?: { ajuste: string; texto: string }[]; bienvenida?: boolean; gestos?: EstadoGestos; prueba?: string; pruebaDisponible?: boolean; alarma?: string; grabando?: boolean; modeloFabrica?: { estado: string; completado: number; total: number }; cambios?: CambioSistema[] }>("/api/estado");
  if (e.saludo) estado.saludo = e.saludo;
  pintarModoPrueba(e.prueba);
  if (e.gestos) { estado.gestos = e.gestos; pintarGestos(); if (e.gestos.primera) mostrarPrimeraVez(); }
  if (e.vidrio) { estado.vidrio = { ...estado.vidrio, ...e.vidrio }; pintarVidrio(); }
  if (e.escucha) { estado.escucha = e.escucha; pintarEscucha(); }
  estado.sugerencias = e.sugerencias ?? [];
  pintarSugerencias();
  // Sin aceleración gráfica (render por software, la VM): sin animaciones de contenido (spec v3, criterio 32).
  document.body.dataset.sinAnimacion = String(estado.vidrio.aceleracion === false);
  estado.bienvenida = e.bienvenida === true;
  pintarBienvenida();
  estado.motor = e.ajustes.motor;
  estado.revisarVoz = e.ajustes.revisarVoz;
  estado.saltarAnuncios = (e.ajustes as { saltarAnuncios?: boolean }).saltarAnuncios === true;
  estado.hablar = e.ajustes.hablar;
  estado.microfono = e.microfono;
  // El servidor ya está grabando (un atajo abrió el micrófono antes de que esta isla se conectara): el punto rojo se ve.
  if (e.grabando && e.microfono === "servidor") estado.grabando = true;
  for (const p of e.recientes) estado.pedidos.set(p.id, { ...p, pasos: p.pasos ?? [] });
  if (e.modeloFabrica && e.modeloFabrica.estado !== "no_entra") estado.modeloFabrica = e.modeloFabrica;
  estado.cambios = e.cambios ?? [];
  const ultimo = [...estado.pedidos.values()].sort((a, b) => b.creado - a.creado)[0];
  estado.actual = e.actual?.id ?? ultimo?.id ?? "";
  for (const c of e.confirmaciones) void mostrarConfirmacion(c);
  if (e.modo && e.modo !== modoActual()) ponerModo(e.modo, { desdeServidor: true });
  // Alarma de acceso (un canje fallido del código de la isla): la isla se reabrió con claves nuevas y lo dice un minuto.
  if (e.alarma) { ponerModo("respuesta"); avisar(e.alarma, 60_000); }
  pintarActual();
  pintarEstado();
  pintarAjustes();
  void cargarMotores();
}

// ---------- Teclado y clics ----------

function enlazar(): void {
  $("btn-mic").innerHTML = icono("mic");
  $("btn-mas").innerHTML = icono("mas");
  $("oido").innerHTML = icono("mic").replace("</svg>", '<path class="tachado" d="M4 4l16 16"/></svg>');
  $("cajon-cerrar").innerHTML = icono("cerrar");
  document.querySelectorAll<HTMLElement>("[data-cerrar-linea]").forEach((b) => { b.innerHTML = icono("cerrar"); b.addEventListener("click", cerrarEnLinea); });
  document.querySelectorAll<HTMLElement>(".sale").forEach((s) => { s.innerHTML = icono("sale"); });
  document.querySelectorAll<HTMLElement>(".camara-icono").forEach((s) => { s.innerHTML = icono(s.dataset.icono === "pausa" ? "camaraPausa" : "camara"); });

  $("burbuja").addEventListener("click", abrirBarra);
  $("aviso-texto").addEventListener("click", abrirBarra);
  $("aviso-parar").addEventListener("click", () => void api("/api/parar", {}).then(() => avisar("Parado.")).catch(() => {}));
  $("aviso-callar").addEventListener("click", pararVoz);
  $("aviso-cancelar-cambio").addEventListener("click", () => void cancelarCambio());
  // El código que pega la persona en el inicio de sesión de un motor (formulario de la tostada).
  document.addEventListener("submit", (ev) => { if (enSesion(ev)) return; }, true);
  $("aviso-si").addEventListener("click", () => void contestarSugerencia(estado.sugerenciaVisible, true));
  $("aviso-no").addEventListener("click", () => void contestarSugerencia(estado.sugerenciaVisible, false));
  document.querySelectorAll<HTMLButtonElement>("[data-sugerencia]").forEach((b) => b.addEventListener("click", () =>
    void contestarSugerencia($("mas-sugerencia").dataset.ajuste ?? "", b.dataset.sugerencia === "si")));
  $("marca-barra").addEventListener("click", () => { if (estado.hablando) pararVoz(); else ponerModo("reposo"); });

  const caja = $<HTMLTextAreaElement>("caja");
  caja.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); void enviar(caja.value); }
  });
  caja.addEventListener("input", crecerCaja);
  $("barra").addEventListener("submit", (ev) => { ev.preventDefault(); void enviar(caja.value); });
  $("contenido-motor").addEventListener("submit", (ev) => { enSelector(ev); });
  // "Bajar otro modelo" sigue abierto entre repintadas si la persona lo abrió.
  $("contenido-motor").addEventListener("toggle", (ev) => {
    const d = ev.target as HTMLDetailsElement;
    if (d.dataset?.bajarDetalle !== undefined) { sel.bajarAbierto = d.open; ajustarAlto(); }
  }, true);

  const mic = $("btn-mic");
  mic.addEventListener("pointerdown", (ev) => { ev.preventDefault(); mic.setPointerCapture(ev.pointerId); void microfonoAbajo(); });
  mic.addEventListener("pointerup", () => void microfonoArriba());
  mic.addEventListener("pointercancel", () => void microfonoArriba());
  mic.addEventListener("keydown", (ev) => { if ((ev.key === " " || ev.key === "Enter") && !ev.repeat) { ev.preventDefault(); void microfonoAbajo(); } });
  mic.addEventListener("keyup", (ev) => { if (ev.key === " " || ev.key === "Enter") { ev.preventDefault(); void microfonoArriba(); } });

  $("motor-chip").addEventListener("click", () => abrirEnLinea("motor"));
  $("btn-mas").addEventListener("click", () => abrirEnLinea("mas"));
  $("mas-historial").addEventListener("click", () => abrirEnLinea("historial"));
  // El equipo y Capacidades (instalar, quitar, prender y apagar, con la tarjeta de la isla) viven en la app Agentes.
  $("mas-agentes").addEventListener("click", () => abrirEnAgentes());
  $("mas-capacidades").addEventListener("click", () => abrirEnAgentes("/capacidades"));
  $("mas-nueva").addEventListener("click", () => void api("/api/conversacion/nueva", { motor: estado.motor }).then(() => { cerrarEnLinea(); avisar("Conversación nueva: el motor no recuerda lo anterior."); }));
  // Los tres interruptores de "Más": apagar es directo; prender vuelve al último valor prendido (lo resuelve el panel).
  $("mas-escucha").addEventListener("click", () => void elegirEscucha(estado.escucha.preferencia === "apagada" ? "prendida" : "apagada"));
  $("mas-hablar").addEventListener("click", () => {
    const prender = estado.hablar === "nunca";
    estado.hablar = prender ? "si_hable" : "nunca";
    pintarAjustes();
    void api<{ hablar: Hablar }>("/api/ajustes", { hablar: prender ? "prendido" : "nunca" }).then((a) => { if (a.hablar) estado.hablar = a.hablar; pintarAjustes(); }).catch(() => {});
  });
  $("mas-gestos").addEventListener("click", () => void elegirGestos(estado.gestos.preferencia === "apagados" ? "prendidos" : "apagados"));
  $("mas-ajustes").addEventListener("click", () => abrirAjustes("voz"));
  document.querySelectorAll<HTMLButtonElement>("[data-vidrio]").forEach((b) => b.addEventListener("click", () => void elegirVidrio(b.dataset.vidrio!)));
  document.querySelectorAll<HTMLButtonElement>("[data-escucha]").forEach((b) => b.addEventListener("click", () => void elegirEscucha(b.dataset.escucha!)));
  $("oido").addEventListener("click", () => void pausarEscucha());
  document.addEventListener("keydown", teclasRadios);
  $("guia-volver").innerHTML = `${icono("volver")} Volver`;
  $("guia-volver").addEventListener("click", volverDeGuia);
  $("guia-ajustar").addEventListener("click", () => { volverDeGuia(); abrirAjustes("gestos"); });
  $("guia-gestos").addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-gesto-guia]");
    if (b && !b.disabled) elegirGestoGuia(b.dataset.gestoGuia!);
  });
  $<HTMLInputElement>("visor-solo-mano").addEventListener("change", (ev) => { guia.soloMano = (ev.target as HTMLInputElement).checked; });
  $("visor-pausa").addEventListener("click", () => { $("visor-pausa").hidden = true; void api("/api/gestos", { accion: "guia", abierta: true }).catch(() => {}); });
  $("aviso-volver").addEventListener("click", () => { $("aviso-volver").hidden = true; void api("/api/gestos", { accion: "volver" }).catch(() => {}); });
  $("gp-probar").addEventListener("click", () => { cerrarPrimeraVez(); abrirGuia(); });
  $("gp-ahora-no").addEventListener("click", cerrarPrimeraVez);
  for (const id of ["camara-isla", "camara-barra"]) {
    $(id).addEventListener("click", () => void api<EstadoGestos>("/api/gestos", { accion: "pausa" }).then((g) => { estado.gestos = { ...estado.gestos, ...g }; pintarGestos(); }).catch(() => {}));
  }
  $("bienvenida-listo").addEventListener("click", () => { cerrarBienvenida(); $<HTMLTextAreaElement>("caja").focus(); });
  $("cajon-cerrar").addEventListener("click", cerrarCajon);
  $("modal-si").addEventListener("click", () => cerrarModal(true));
  $("modal-no").addEventListener("click", () => cerrarModal(false));
  $("modal-nunca").addEventListener("click", () => { modalNunca = true; cerrarModal(false); });

  document.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    const paso = t.closest<HTMLElement>(".paso");
    if (paso?.dataset.pedido && paso.dataset.paso) { void abrirPaso(paso.dataset.pedido, paso.dataset.paso); return; }
    const d = t.closest<HTMLElement>("[data-deshacer]");
    if (d) { void deshacer(d.dataset.deshacer!); return; }
    if (t.closest("[data-parar]")) { void api("/api/parar", {}).then(() => avisar("Parado.")); return; }
    const r = t.closest<HTMLElement>("[data-reintentar]");
    if (r) { const p = estado.pedidos.get(r.dataset.reintentar!); if (p) void enviar(p.texto); return; }
    const l = t.closest<HTMLElement>("[data-login]");
    if (l) { void iniciarSesion(l.dataset.login!); return; }
    if (enSesion(ev)) return;
    if (enSelector(ev)) return;
    const pr = t.closest<HTMLElement>("[data-predeterminado]");
    if (pr) { void elegirModelo(pr.dataset.predeterminado!, ""); return; }
    const m = t.closest<HTMLElement>("[data-motor]");
    if (m) { void elegirMotor(m.dataset.motor!); return; }
    const e = t.closest<HTMLElement>("[data-ejemplo]");
    if (e) { void enviar(e.dataset.ejemplo!); return; }
  });

  // Historial: tocar una conversación la abre en la app; "Ver todo", la lista completa.
  $("lista-historial").addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("button.conversacion");
    if (b) abrirEnAgentes("/conversaciones", b.dataset.conversacion || undefined);
  });
  $("historial-todo").addEventListener("click", () => abrirEnAgentes("/conversaciones"));

  // Esc por niveles: cajón, panel en línea (motor, "Más" o el historial), texto, burbuja. Ctrl+H: historial.
  document.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "h") { ev.preventDefault(); abrirEnLinea("historial"); return; }
    if (ev.key !== "Escape") return;
    if (estado.hablando) { pararVoz(); return; }
    if (estado.grabando) { void terminarGrabacion(true); return; }
    if (!$("modal").hidden) { cerrarModal(false); return; }
    if (!$("cajon").hidden) { cerrarCajon(); return; }
    if (modoActual() === "respuesta" && document.body.dataset.contenido !== "tarjeta") { cerrarEnLinea(); return; }
    if (modoActual() === "guia") { volverDeGuia(); return; }
    if (caja.value) { caja.value = ""; crecerCaja(); return; }
    ponerModo("reposo");
  });

  // Se achica sola: al perder el foco sin nada en curso (a los 300 ms), salvo texto sin enviar.
  window.addEventListener("blur", () => {
    window.setTimeout(() => {
      const m = modoActual();
      if (document.hasFocus() || m === "reposo" || m === "actividad") return;
      if (pedidoActivo() || estado.grabando || estado.transcribiendo || !$("modal").hidden || caja.value.trim()) return;
      ponerModo("reposo");
    }, 300);
  });
  // En reposo no se sondea nada: el estado de los motores se revisa al volver a la ventana.
  window.addEventListener("focus", () => { if (Date.now() - estado.ultimaRevisionMotores > 15_000) void cargarMotores(); });
}

// ---------- Arranque ----------

enlazar();
void obtenerClaves().then((ok) => {
  if (!ok) { estado.desconectado = "Abre el panel con Super+Espacio (la isla necesita reabrirse)."; pintarEstado(); return; }
  conectar();
  cargarTodo().catch(() => {});
});
