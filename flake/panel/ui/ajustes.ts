// Ajustes de NexOS (docs/ecosistema-isla-agentes-spec.md, sección 4b, criterios 20 a 28): una ventana propia, como
// Capacidades, con Voz y audio, Gestos y Apariencia. Lo del momento queda en la isla ("Más": tres interruptores); los
// dispositivos de sonido son del sistema y acá solo se muestran, con "Cambiar". Cada valor es uno solo: lo que cambia en
// la isla llega acá por los eventos del panel en menos de 1 s, y al revés.

type Atajo = { tipo: "ventanas" | "escritorio" | "app" | "sitio" | "nada"; valor?: string; nombre?: string };
type AjustesGestos = {
  ventanas: boolean; musica: boolean; volumen: boolean; cerrar: boolean; sensibilidad: "estricta" | "normal" | "permisiva"; puno: number; leyenda: boolean;
  mover: boolean; desplazar: boolean; atajos: boolean; atajo1: Atajo; atajo3: Atajo; atajo4: Atajo; minivisor: "auto" | "fijo" | "nunca";
};
type EstadoGestos = { preferencia: "apagados" | "automatico" | "siempre"; camara: boolean; pausa: string; activo: boolean; ajustes?: AjustesGestos };
type Datos = {
  escucha: { preferencia: string; estado: string }; sensibilidad: string; eco: { activa: boolean; texto: string }; microfono: string;
  hablar: string; revisarVoz: boolean; saltarAnuncios: boolean; volumenVoz: number; voz: { nombre: string; lista: boolean };
  sonido: { entrada: string; salida: string }; gestos: EstadoGestos; vidrio: { preferencia: string; nivel: string }; dock: string; pruebaDisponible?: boolean;
  /** null: no se pudo leer xfconf (sin sesión de XFCE). */
  bloqueo: { activo: boolean; minutos: number } | null;
  agentes: { estado: "corriendo" | "reposo" | "sin_crear" };
  modelos: { ocupa: number; tope: number; texto: string } | null;
};

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (t: unknown) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const SECCIONES = ["voz", "gestos", "apariencia", "sistema"] as const;
// La frase de "Oír": sin la palabra de la escucha, para que no se dispare con su propia voz.
const FRASE_VOZ = "Así suena mi voz. Si la oís bien, quedó lista.";

const v = { token: "", lectura: "", d: null as Datos | null, seccion: "voz" as (typeof SECCIONES)[number], probando: false, reiniciando: false };
let appsInstaladas: { id: string; nombre: string }[] = [];
let audio: HTMLAudioElement | null = null;

// ---------- La clave: un código de un solo uso que el panel puso en la dirección (como la isla y Capacidades) ----------

async function clave(): Promise<boolean> {
  const u = new URL(location.href);
  const codigo = u.searchParams.get("codigo");
  if (codigo) {
    u.searchParams.delete("codigo");
    history.replaceState(null, "", u.pathname + (u.search || ""));
    const r = await fetch("/api/nexos-ajustes/canje", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ codigo }) });
    const d = await r.json().catch(() => ({})) as { ventana?: string; lectura?: string };
    if (d.ventana && d.lectura) {
      v.token = d.ventana; v.lectura = d.lectura;
      try { sessionStorage.setItem("nexos-ajustes", JSON.stringify(d)); } catch { /* sin almacenamiento */ }
      return true;
    }
  }
  try { const g = JSON.parse(sessionStorage.getItem("nexos-ajustes") ?? "{}"); v.token = g.ventana ?? ""; v.lectura = g.lectura ?? ""; } catch { v.token = ""; }
  return !!v.token;
}

async function api<T>(ruta: string, cuerpo?: unknown): Promise<T> {
  const r = await fetch(ruta, { method: cuerpo === undefined ? "GET" : "POST", headers: { "X-Nexos-Token": v.token, ...(cuerpo !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo) });
  if (r.status === 401) throw new Error("La ventana perdió su clave (el panel se reinició). Cerrala y abrí Ajustes de NexOS de nuevo.");
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((d as { error?: string; texto?: string }).error ?? (d as { texto?: string }).texto ?? `HTTP ${r.status}`);
  return d as T;
}

function avisar(texto: string, ms = 4000): void {
  const t = $("tostada");
  t.textContent = texto;
  t.hidden = false;
  clearTimeout(Number(t.dataset.reloj));
  t.dataset.reloj = String(window.setTimeout(() => { t.hidden = true; }, ms));
}

/** Una línea de error arriba, con "Reintentar" cuando sirve volver a pedir los datos. */
function error(texto: string, reintentar = true): void {
  $("error-texto").textContent = texto;
  $("reintentar").hidden = !reintentar;
  $("error").hidden = !texto;
  if (texto) $("cargando").hidden = true;
  // Sin datos todavía, los controles no se pueden tocar: mostrarían valores que no son.
  if (!v.d) document.body.dataset.estado = texto ? "error" : "cargando";
  bloquear();
}

/** Las secciones quedan inertes (ni mouse ni teclado) hasta que llegan los datos. */
function bloquear(): void {
  document.querySelectorAll<HTMLElement>(".seccion").forEach((s) => { s.inert = !v.d; });
}

// ---------- Secciones (la elegida va en la dirección) ----------

function elegirSeccion(s: string, enfocar = false): void {
  v.seccion = (SECCIONES as readonly string[]).includes(s) ? s as typeof v.seccion : "voz";
  for (const x of SECCIONES) {
    const tab = $(`tab-${x}`);
    tab.setAttribute("aria-selected", String(x === v.seccion));
    tab.tabIndex = x === v.seccion ? 0 : -1;
    $(`sec-${x}`).hidden = x !== v.seccion;
  }
  if (enfocar) $(`tab-${v.seccion}`).focus();
  // La sección entra con un fundido corto (sin movimiento con "reducir movimiento").
  const sec = $(`sec-${v.seccion}`);
  sec.classList.remove("entra");
  void sec.offsetWidth;
  sec.classList.add("entra");
  const u = new URL(location.href);
  u.searchParams.set("seccion", v.seccion);
  history.replaceState(null, "", u.pathname + u.search);
  if (v.seccion === "gestos" && !appsInstaladas.length) void cargarApps();
}

// ---------- Pintar ----------

const ESTADO_OIDO: Record<string, string> = {
  escuchando: "esperando la frase", sin_eco: "esperando la frase, sin cancelación de eco", grabando: "grabando un pedido", transcribiendo: "transcribiendo",
  pausa: "en pausa", bateria: "en pausa con batería", bloqueada: "en pausa con la pantalla bloqueada", silenciado: "micrófono silenciado",
  error: "no encuentro el micrófono", arrancando: "arrancando", apagada: "apagada",
};
const PAUSA_GESTOS: Record<string, string> = {
  usuario: "en pausa", bateria: "en pausa con batería", bloqueo: "en pausa: pantalla bloqueada", tapa: "en pausa: tapa cerrada", otra_app: "en pausa: otra app usa la cámara", error: "sin cámara",
};
const NIVEL_VIDRIO: Record<string, string> = { pleno: "pleno", suave: "casi sólido", apagado: "sólido" };
const TIPOS_ATAJO: [Atajo["tipo"], string][] = [
  ["ventanas", "Mostrar todas las ventanas"], ["escritorio", "Mostrar el escritorio"], ["app", "Abrir una app"], ["sitio", "Abrir un sitio"], ["nada", "Nada"],
];

function marcarGrupo(atributo: string, valor: string): void {
  document.querySelectorAll<HTMLButtonElement>(`[data-${atributo}]`).forEach((b) => b.setAttribute("aria-checked", String(b.getAttribute(`data-${atributo}`) === valor)));
}

/** Grupos de opciones con el patrón de radio de ARIA: una sola parada de Tab (la marcada) y las flechas cambian. */
function rovingRadios(): void {
  document.querySelectorAll<HTMLElement>('[role="radiogroup"]').forEach((g) => {
    const radios = [...g.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    const marcado = radios.find((r) => r.getAttribute("aria-checked") === "true") ?? radios[0];
    radios.forEach((r) => { r.tabIndex = r === marcado ? 0 : -1; });
  });
}

function pintarEscucha(): void {
  const e = v.d!.escucha;
  marcarGrupo("escucha", e.preferencia);
  // Apagada no repite lo que ya dice la opción elegida: el estado se ve solo con la escucha prendida.
  $("escucha-estado").textContent = e.preferencia === "apagada" ? "" : `Ahora: ${ESTADO_OIDO[e.estado] ?? e.estado}`;
  $("eco-texto").textContent = v.d!.eco.texto;
  $("eco-marca").textContent = v.d!.eco.activa ? "Activa" : "No activa";
  $("eco-marca").dataset.activa = String(v.d!.eco.activa);
}

function pintarGestos(): void {
  const g = v.d!.gestos;
  marcarGrupo("gestos", g.preferencia);
  $("gestos-estado").textContent = g.preferencia === "apagados" ? "" : g.camara ? "Ahora: la cámara mira. Super+Mayús+G pausa" : `Ahora: ${PAUSA_GESTOS[g.pausa] ?? (g.activo ? "arrancando" : "en pausa")}`;
  const a = g.ajustes;
  if (!a) return;
  document.querySelectorAll<HTMLButtonElement>("[data-ajuste]").forEach((b) => b.setAttribute("aria-checked", String(a[b.dataset.ajuste as keyof AjustesGestos] === true)));
  marcarGrupo("g-sensibilidad", a.sensibilidad);
  document.querySelectorAll<HTMLButtonElement>("[data-puno]").forEach((b) => b.setAttribute("aria-checked", String(Number(b.dataset.puno) === a.puno)));
  marcarGrupo("minivisor", a.minivisor ?? "auto");
  $("atajos").setAttribute("aria-disabled", String(!a.atajos));
  document.querySelectorAll<HTMLSelectElement>("[data-atajo-tipo]").forEach((sel) => {
    const n = sel.dataset.atajoTipo!;
    const at = (n === "1" ? a.atajo1 : n === "3" ? a.atajo3 : a.atajo4) ?? { tipo: "nada" };
    if (!sel.options.length) sel.innerHTML = TIPOS_ATAJO.map(([k, t]) => `<option value="${k}">${esc(t)}</option>`).join("");
    if (document.activeElement !== sel) sel.value = at.tipo;
    sel.disabled = !a.atajos;
    const campo = document.querySelector<HTMLInputElement>(`[data-atajo-valor="${n}"]`)!;
    if (document.activeElement === campo) return;
    campo.hidden = at.tipo !== "app" && at.tipo !== "sitio";
    campo.disabled = !a.atajos;
    campo.placeholder = at.tipo === "app" ? "Buscá la app" : "youtube.com";
    campo.setAttribute("list", at.tipo === "app" ? "apps-instaladas" : "");
    campo.setAttribute("aria-label", at.tipo === "app" ? `App para ${sel.labels?.[0]?.textContent ?? "el atajo"}` : `Sitio para ${sel.labels?.[0]?.textContent ?? "el atajo"}`);
    campo.value = at.tipo === "app" ? (at.nombre ?? at.valor ?? "") : at.tipo === "sitio" ? (at.valor ?? "") : "";
  });
}

function pintarVoz(): void {
  const d = v.d!;
  marcarGrupo("hablar", d.hablar);
  $("aj-revisar").setAttribute("aria-checked", String(d.revisarVoz));
  $("aj-anuncios").setAttribute("aria-checked", String(d.saltarAnuncios));
  $("voz-nombre").textContent = d.voz.lista ? d.voz.nombre : `${d.voz.nombre}: todavía se está bajando.`;
  $<HTMLButtonElement>("oir-voz").disabled = !d.voz.lista;
  const r = $<HTMLInputElement>("volumen-voz");
  if (document.activeElement !== r) r.value = String(d.volumenVoz);
  $("volumen-voz-n").textContent = `${r.value} %`;
  marcarGrupo("sensibilidad", d.sensibilidad);
}

function pintarSonido(): void {
  const sinMic = v.d!.sonido.entrada === "Ninguno";
  $("entrada-nombre").textContent = sinMic ? "No hay ninguno conectado. Conectá uno o elegilo con Cambiar." : v.d!.sonido.entrada;
  $("fila-entrada").dataset.aviso = String(sinMic);
  $("salida-nombre").textContent = v.d!.sonido.salida === "Ninguna" ? "No hay ninguna conectada." : v.d!.sonido.salida;
}

function pintarApariencia(): void {
  const d = v.d!;
  marcarGrupo("vidrio", d.vidrio.preferencia);
  $("vidrio-estado").textContent = `Ahora: ${NIVEL_VIDRIO[d.vidrio.nivel] ?? d.vidrio.nivel}`;
  marcarGrupo("dock", d.dock);
  $("prueba-fila").hidden = d.pruebaDisponible !== true;
  const b = d.bloqueo;
  const sw = $<HTMLButtonElement>("aj-bloqueo");
  const min = $<HTMLSelectElement>("bloqueo-minutos");
  sw.setAttribute("aria-checked", String(b?.activo === true));
  sw.disabled = !b;
  if (b && document.activeElement !== min) {
    // Unos minutos que no están en la lista (puestos en Configuración > Salvapantallas) se muestran igual.
    if (![...min.options].some((o) => Number(o.value) === b.minutos)) min.add(new Option(`${b.minutos} minutos`, String(b.minutos)));
    min.value = String(b.minutos);
  }
  min.disabled = !b?.activo;
  $("bloqueo-texto").textContent = !b ? "No se pudo leer el bloqueo de este escritorio."
    : b.activo ? `La pantalla se apaga y se bloquea ${b.minutos === 60 ? "a la hora" : b.minutos === 1 ? "al minuto" : `a los ${b.minutos} minutos`} sin uso y al suspender; se abre con tu contraseña.`
      : "No pide la contraseña al volver ni al suspender.";
}

const ESTADO_AGENTES: Record<string, string> = {
  corriendo: "Ahora: corriendo.", reposo: "Ahora: en reposo; arranca solo cuando hace falta.", sin_crear: "Todavía no está armado en este equipo: se arma solo al iniciar la sesión.",
};

function pintarSistema(): void {
  const d = v.d!;
  if (!v.reiniciando && !$("agentes-texto").dataset.resultado) $("agentes-texto").textContent = `${ESTADO_AGENTES[d.agentes?.estado] ?? ""} Si la isla o un agente dicen que el sistema de agentes no responde, reinicialo acá. Lo que se está instalando sigue.`;
  $<HTMLButtonElement>("reiniciar-agentes").disabled = v.reiniciando || d.agentes?.estado === "sin_crear";
  $("modelos-texto").textContent = d.modelos ? d.modelos.texto : "Sin datos de los modelos (Ollama no contestó o está en otra máquina).";
}

function pintar(): void {
  if (!v.d) return;
  pintarEscucha(); pintarVoz(); pintarSonido(); pintarGestos(); pintarApariencia(); pintarSistema();
  rovingRadios();
}

/** Pide los datos. `limpiar`: saca el error de arriba (al abrir y con "Reintentar"); al releer solo (cada 3 s o por un
 *  evento) el error de un cambio que no se pudo hacer queda a la vista. */
async function cargar(limpiar = true): Promise<void> {
  try {
    v.d = await api<Datos>("/api/nexos-ajustes");
    if (limpiar) error("");
    $("cargando").hidden = true;
    document.body.dataset.estado = "listo";
    bloquear();
    pintar();
  } catch (e) { error((e as Error).message); }
}

// ---------- Cambiar (cada control llama a la misma ruta que la isla) ----------

async function cambiar<T>(ruta: string, cuerpo: Record<string, unknown>, alListo?: (r: T) => void): Promise<void> {
  try { const r = await api<T>(ruta, cuerpo); alListo?.(r); error(""); } catch (e) { error(`No se pudo cambiar: ${(e as Error).message}`); void cargar(false); }
  pintar();
}

async function cargarApps(): Promise<void> {
  try {
    const r = await api<{ apps?: { id: string; nombre: string }[] }>("/api/gestos", { accion: "apps" });
    appsInstaladas = r.apps ?? [];
    $("apps-instaladas").innerHTML = appsInstaladas.map((x) => `<option value="${esc(x.nombre)}"></option>`).join("");
  } catch { /* sin lista: se puede escribir el nombre igual */ }
}

function ajusteGestos(cambio: Partial<AjustesGestos> | null): void {
  const g = v.d!.gestos;
  if (g.ajustes && cambio) v.d!.gestos = { ...g, ajustes: { ...g.ajustes, ...cambio } };
  pintar();
  void cambiar<EstadoGestos>("/api/gestos", cambio ? { accion: "ajustes", ajustes: cambio } : { accion: "ajustes", fabrica: true }, (r) => { v.d!.gestos = { ...v.d!.gestos, ...r }; });
}

function cambiarAtajo(n: string): void {
  const sel = document.querySelector<HTMLSelectElement>(`[data-atajo-tipo="${n}"]`)!;
  const campo = document.querySelector<HTMLInputElement>(`[data-atajo-valor="${n}"]`)!;
  const tipo = sel.value as Atajo["tipo"];
  let at: Atajo = { tipo };
  const texto = campo.value.trim();
  if (tipo === "app") {
    const app = appsInstaladas.find((x) => x.nombre.toLowerCase() === texto.toLowerCase() || x.id === texto);
    if (!app) { campo.hidden = false; campo.focus(); return; }  // elegir de la lista
    at = { tipo, valor: app.id, nombre: app.nombre };
  } else if (tipo === "sitio") {
    if (!texto) { campo.hidden = false; campo.focus(); return; }
    at = { tipo, valor: texto };
  }
  ajusteGestos({ [`atajo${n}`]: at } as Partial<AjustesGestos>);
}

async function probarMicrofono(): Promise<void> {
  if (v.probando) return;
  v.probando = true;
  const b = $<HTMLButtonElement>("probar-mic");
  const t = $("prueba-texto");
  b.disabled = true;
  b.textContent = "Escuchando…";
  b.setAttribute("aria-busy", "true");
  delete t.dataset.resultado;
  let quedan = 10;
  t.textContent = `Escuchando ${quedan} s: decí «Hola Nexo, ¿qué hora es?».`;
  const reloj = window.setInterval(() => { quedan = Math.max(0, quedan - 1); t.textContent = quedan ? `Escuchando ${quedan} s: decí «Hola Nexo, ¿qué hora es?».` : "Revisando…"; }, 1000);
  try {
    const r = await api<{ ok: boolean; oyo: boolean; texto: string }>("/api/nexos-ajustes/probar", { segundos: 10 });
    t.textContent = r.texto;
    t.dataset.resultado = r.oyo ? "oyo" : "no";
  } catch (e) {
    t.textContent = (e as Error).message;
    t.dataset.resultado = "no";
  } finally {
    clearInterval(reloj);
    b.disabled = false;
    b.textContent = "Probar de nuevo";
    b.removeAttribute("aria-busy");
    v.probando = false;
  }
}

async function reiniciarAgentes(): Promise<void> {
  if (v.reiniciando) return;
  v.reiniciando = true;
  const b = $<HTMLButtonElement>("reiniciar-agentes");
  const t = $("agentes-texto");
  delete t.dataset.resultado;
  b.disabled = true;
  b.textContent = "Reiniciando…";
  b.setAttribute("aria-busy", "true");
  t.textContent = "Reiniciando el sistema de agentes…";
  try {
    const r = await api<{ ok: boolean; texto: string }>("/api/nexos-ajustes/reiniciar-agentes", {});
    t.textContent = r.texto;
    t.dataset.resultado = r.ok ? "ok" : "no";
  } catch (e) {
    t.textContent = (e as Error).message;
    t.dataset.resultado = "no";
  } finally {
    v.reiniciando = false;
    b.textContent = "Reiniciar";
    b.removeAttribute("aria-busy");
    if (v.d) pintar();
    // El resultado queda a la vista un rato; después vuelve el estado de siempre.
    window.setTimeout(() => { delete t.dataset.resultado; if (v.d && !v.reiniciando) pintar(); }, 20_000);
  }
}

function avisarHablando(sonando: boolean): void {
  // Como la isla: mientras suena la voz de NexOS, la escucha sabe que es la suya (spec de la voz, 3.2).
  void fetch("/api/hablando", { method: "POST", headers: { "X-Nexos-Token": v.token, "Content-Type": "application/json" }, body: JSON.stringify({ hablando: sonando }) }).catch(() => {});
}

async function oirVoz(): Promise<void> {
  const b = $<HTMLButtonElement>("oir-voz");
  if (audio) { audio.pause(); audio = null; avisarHablando(false); b.textContent = "Oír"; return; }
  b.disabled = true;
  try {
    const r = await fetch("/api/hablar", { method: "POST", headers: { "X-Nexos-Token": v.token, "Content-Type": "application/json" }, body: JSON.stringify({ texto: FRASE_VOZ }) });
    if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
    const url = URL.createObjectURL(await r.blob());
    const a = new Audio(url);
    a.volume = Math.max(0, Math.min(1, Number($<HTMLInputElement>("volumen-voz").value) / 100));
    audio = a;
    const fin = () => { URL.revokeObjectURL(url); if (audio === a) { audio = null; avisarHablando(false); b.textContent = "Oír"; } };
    a.onplaying = () => avisarHablando(true);
    a.onended = fin;
    a.onerror = fin;
    b.textContent = "Parar";
    await a.play();
  } catch (e) {
    avisar(`No se pudo oír la voz: ${(e as Error).message}`, 6000);
    b.textContent = "Oír";
  } finally {
    b.disabled = false;
  }
}

// ---------- Eventos del panel: un solo valor en la isla y acá ----------

function conectar(): void {
  // La clave de lectura va en la cookie que puso el canje (auditoría B2), no en la dirección.
  const es = new EventSource("/api/eventos");
  const datos = <T>(ev: Event) => JSON.parse((ev as MessageEvent).data) as T;
  const con = (f: (d: Datos) => void) => () => { if (v.d) { f(v.d); pintar(); } };
  es.addEventListener("oido", (ev) => con((d) => {
    d.escucha = datos<{ preferencia: string; estado: string }>(ev);
    // La cancelación de eco sigue a la escucha: se vuelve a pedir el texto de su estado.
    void cargar(false);
  })());
  es.addEventListener("ajustes", (ev) => con((d) => {
    const a = datos<{ ajustes: { hablar: string; revisarVoz: boolean; saltarAnuncios?: boolean; volumenVoz?: number } }>(ev).ajustes;
    d.hablar = a.hablar; d.revisarVoz = a.revisarVoz; d.saltarAnuncios = a.saltarAnuncios === true; d.volumenVoz = a.volumenVoz ?? 100;
  })());
  es.addEventListener("gestos_estado", (ev) => con((d) => { d.gestos = { ...d.gestos, ...datos<EstadoGestos>(ev) }; })());
  es.addEventListener("vidrio", (ev) => con((d) => { const x = datos<{ preferencia: string; nivel: string }>(ev); d.vidrio = { preferencia: x.preferencia, nivel: x.nivel }; })());
  es.addEventListener("dock", (ev) => con((d) => { d.dock = datos<{ lado: string }>(ev).lado; })());
  es.addEventListener("ajustes_nexos", (ev) => con((d) => {
    const x = datos<{ sensibilidad?: string; bloqueo?: Datos["bloqueo"]; agentes?: Datos["agentes"] }>(ev);
    if (x.sensibilidad) d.sensibilidad = x.sensibilidad;
    if (x.bloqueo !== undefined) d.bloqueo = x.bloqueo;
    if (x.agentes) d.agentes = x.agentes;
  })());
  es.addEventListener("hola", () => void cargar(false));
}

// ---------- Enlazar ----------

function enlazar(): void {
  document.querySelector(".secciones")!.addEventListener("click", (ev) => {
    const b = (ev.target as HTMLElement).closest<HTMLButtonElement>("[data-seccion]");
    if (b) elegirSeccion(b.dataset.seccion!);
  });
  document.querySelector(".secciones")!.addEventListener("keydown", (ev) => {
    const k = (ev as KeyboardEvent).key;
    if (!["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(k)) return;
    ev.preventDefault();
    const i = SECCIONES.indexOf(v.seccion);
    const j = k === "Home" ? 0 : k === "End" ? SECCIONES.length - 1 : (i + (k === "ArrowDown" || k === "ArrowRight" ? 1 : -1) + SECCIONES.length) % SECCIONES.length;
    elegirSeccion(SECCIONES[j], true);
  });
  // Las flechas dentro de un grupo de opciones cambian de opción (como la isla).
  document.addEventListener("keydown", (ev) => {
    const r = (ev.target as HTMLElement).closest<HTMLButtonElement>('[role="radio"]');
    if (!r || !["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"].includes(ev.key)) return;
    const radios = [...(r.closest('[role="radiogroup"]')?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
    const i = radios.indexOf(r);
    const j = ev.key === "Home" ? 0 : ev.key === "End" ? radios.length - 1 : (i + (ev.key === "ArrowRight" || ev.key === "ArrowDown" ? 1 : -1) + radios.length) % radios.length;
    ev.preventDefault();
    radios[j].focus();
    radios[j].click();
  });

  document.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    if (!v.d) return;
    const b = t.closest<HTMLElement>("[data-escucha],[data-sensibilidad],[data-hablar],[data-gestos],[data-g-sensibilidad],[data-puno],[data-minivisor],[data-vidrio],[data-dock],[data-ajuste],[data-sonido]");
    if (!b) return;
    const d = b.dataset;
    if (d.escucha) { v.d.escucha = { preferencia: d.escucha, estado: d.escucha === "apagada" ? "apagada" : "arrancando" }; pintar(); void cambiar<{ preferencia: string; estado: string }>("/api/escucha", { preferencia: d.escucha }, (r) => { if (r.preferencia) v.d!.escucha = r; }); }
    else if (d.sensibilidad) { v.d.sensibilidad = d.sensibilidad; pintar(); void cambiar("/api/nexos-ajustes/sensibilidad", { valor: d.sensibilidad }); }
    else if (d.hablar) { v.d.hablar = d.hablar; pintar(); void cambiar("/api/ajustes", { hablar: d.hablar }); }
    else if (d.gestos) { v.d.gestos = { ...v.d.gestos, preferencia: d.gestos as EstadoGestos["preferencia"] }; pintar(); void cambiar<EstadoGestos>("/api/gestos", { accion: "preferencia", valor: d.gestos }, (r) => { v.d!.gestos = { ...v.d!.gestos, ...r }; }); }
    else if (d.gSensibilidad) ajusteGestos({ sensibilidad: d.gSensibilidad as AjustesGestos["sensibilidad"] });
    else if (d.puno) ajusteGestos({ puno: Number(d.puno) });
    else if (d.minivisor) ajusteGestos({ minivisor: d.minivisor as AjustesGestos["minivisor"] });
    else if (d.ajuste) ajusteGestos({ [d.ajuste]: b.getAttribute("aria-checked") !== "true" } as Partial<AjustesGestos>);
    else if (d.vidrio) { v.d.vidrio = { ...v.d.vidrio, preferencia: d.vidrio }; pintar(); void cambiar<{ preferencia: string; nivel: string }>("/api/vidrio", { preferencia: d.vidrio }, (r) => { v.d!.vidrio = r; }); }
    else if (d.dock) { v.d.dock = d.dock; pintar(); void cambiar<{ lado: string }>("/api/dock", { lado: d.dock }, (r) => { v.d!.dock = r.lado; }); }
    else if (d.sonido) void api("/api/sonido", { que: d.sonido }).then(() => avisar("Se abrió el sonido del sistema. Lo que elijas ahí lo usa NexOS al instante.")).catch((e) => avisar(`No se pudo abrir: ${(e as Error).message}`));
  });

  $("aj-revisar").addEventListener("click", () => { v.d!.revisarVoz = !v.d!.revisarVoz; pintar(); void cambiar("/api/ajustes", { revisarVoz: v.d!.revisarVoz }); });
  $("aj-anuncios").addEventListener("click", () => { v.d!.saltarAnuncios = !v.d!.saltarAnuncios; pintar(); void cambiar("/api/ajustes", { saltarAnuncios: v.d!.saltarAnuncios }); });
  const vol = $<HTMLInputElement>("volumen-voz");
  vol.addEventListener("input", () => { $("volumen-voz-n").textContent = `${vol.value} %`; if (audio) audio.volume = Number(vol.value) / 100; });
  vol.addEventListener("change", () => { v.d!.volumenVoz = Number(vol.value); void cambiar("/api/ajustes", { volumenVoz: Number(vol.value) }); });
  $("probar-mic").addEventListener("click", () => void probarMicrofono());
  const guardarBloqueo = (activo: boolean, minutos: number) => {
    v.d!.bloqueo = { activo, minutos };
    pintar();
    void cambiar<{ bloqueo?: Datos["bloqueo"] }>("/api/nexos-ajustes/bloqueo", { activo, minutos }, (r) => { if (r.bloqueo !== undefined) v.d!.bloqueo = r.bloqueo; });
  };
  $("aj-bloqueo").addEventListener("click", () => { const b = v.d?.bloqueo; if (b) guardarBloqueo(!b.activo, b.minutos); });
  $("bloqueo-minutos").addEventListener("change", () => { const b = v.d?.bloqueo; if (b) guardarBloqueo(b.activo, Number($<HTMLSelectElement>("bloqueo-minutos").value)); });
  $("reiniciar-agentes").addEventListener("click", () => void reiniciarAgentes());
  $("oir-voz").addEventListener("click", () => void oirVoz());
  $("abrir-guia").addEventListener("click", () => void api("/api/gestos", { accion: "guia_mostrar" }).catch((e) => avisar(`No se pudo abrir la guía: ${(e as Error).message}`)));
  $("gestos-fabrica").addEventListener("click", () => ajusteGestos(null));
  document.querySelectorAll<HTMLSelectElement>("[data-atajo-tipo]").forEach((sel) => sel.addEventListener("change", () => {
    const n = sel.dataset.atajoTipo!;
    const campo = document.querySelector<HTMLInputElement>(`[data-atajo-valor="${n}"]`)!;
    // App o sitio: primero el campo; se guarda al elegir la app o escribir la dirección.
    if (sel.value === "app" || sel.value === "sitio") { campo.value = ""; campo.hidden = false; campo.placeholder = sel.value === "app" ? "Buscá la app" : "youtube.com"; campo.setAttribute("list", sel.value === "app" ? "apps-instaladas" : ""); campo.focus(); return; }
    cambiarAtajo(n);
  }));
  document.querySelectorAll<HTMLInputElement>("[data-atajo-valor]").forEach((i) => i.addEventListener("change", () => cambiarAtajo(i.dataset.atajoValor!)));
  $("reintentar").addEventListener("click", () => { $("error").hidden = true; if (!v.d) { $("cargando").hidden = false; document.body.dataset.estado = "cargando"; } void cargar(); });
  $("armar-prueba").addEventListener("click", async () => {
    const r = await api<{ ok: boolean; error?: string }>("/api/prueba/armar", {}).catch((e) => ({ ok: false, error: String((e as Error).message) }));
    avisar(r.ok ? "Modo de prueba armado por 30 minutos." : `No se armó: ${r.error ?? "error"}`, 6000);
  });
  // El micrófono y la salida pueden cambiar en el sonido del sistema: con la ventana a la vista se vuelven a leer.
  window.setInterval(() => { if (document.visibilityState === "visible" && v.d && !v.probando) void cargar(false); }, 3000);
  window.addEventListener("focus", () => void cargar(false));
}

// ---------- Arranque ----------

enlazar();
bloquear();
elegirSeccion(new URLSearchParams(location.search).get("seccion") ?? "voz");
void clave().then((ok) => {
  if (!ok) { error("Abrí Ajustes de NexOS desde la isla (Más) o desde el menú de apps.", false); return; }
  conectar();
  void cargar();
});
