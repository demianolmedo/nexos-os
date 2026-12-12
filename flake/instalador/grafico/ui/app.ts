// Instalador gráfico de NexOS (auditoría del 9-dic, C3): cuatro preguntas (idioma y país, tu nombre, contraseña y
// disco), con red o sin ella: sin red se instala con lo que trae la ISO, sin preguntar. La página habla con el servicio del instalador en 127.0.0.1 (servicio.py).
// TypeScript: el paquete le borra los tipos al construir.

type Idioma = { id: string; texto: string; locale: string; teclado: string; zona: string };
type Teclado = { id: string; texto: string };
type Disco = { path: string; huella: string; modelo: string; tamañoTexto: string; extraible: boolean; particiones: number; sistemas: string[]; windows: boolean; libreTexto: string; puedeLibre: boolean };
type Estado = { idiomas: Idioma[]; teclados: Teclado[]; discos: Disco[]; internet: boolean; uefi: boolean; simulado: boolean; minLibreGB: number; ficha: string; avisoMemoria?: string };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const esc = (t: unknown) => String(t ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c] as string));

const estado = {
  datos: null as Estado | null,
  paso: "idioma",
  disco: "" as string,
  modo: "" as "" | "todo" | "libre",
};

const ORDEN = ["idioma", "nombre", "clave", "disco"];
const NUMERO: Record<string, string> = { idioma: "Paso 1 de 4", nombre: "Paso 2 de 4", clave: "Paso 3 de 4", disco: "Paso 4 de 4", avance: "Instalando", listo: "Terminado" };

// La ficha de esta sesión del servicio: llega en /api/estado y va en cada POST (otra página no la puede leer).
let ficha = "";

async function api<T>(ruta: string, cuerpo?: unknown): Promise<T> {
  const r = await fetch(ruta, cuerpo === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json", "X-Nexos-Ficha": ficha }, body: JSON.stringify(cuerpo) });
  const d = await r.json();
  if (ruta === "/api/estado" && d.ficha) ficha = d.ficha;
  return d as T;
}

function mostrar(paso: string): void {
  estado.paso = paso;
  document.querySelectorAll<HTMLElement>(".paso").forEach((s) => { s.hidden = s.id !== `p-${paso}`; });
  $("pasos-texto").textContent = NUMERO[paso] ?? "";
  errores([]);
  // El foco va al primer campo del paso (se recorre todo con el teclado).
  const primero = $(`p-${paso}`).querySelector<HTMLElement>("select, input, button.opcion, button.primario");
  primero?.focus();
}

function errores(lista: string[]): void {
  $("errores").hidden = !lista.length;
  $("errores").textContent = lista.join(" ");
}

function siguiente(): void {
  const e = validarPaso(estado.paso);
  if (e.length) { errores(e); return; }
  let i = ORDEN.indexOf(estado.paso) + 1;
  if (ORDEN[i] === "disco") pintarDiscos();
  mostrar(ORDEN[i]);
}

function atras(): void {
  let i = ORDEN.indexOf(estado.paso) - 1;
  mostrar(ORDEN[Math.max(0, i)]);
}

function validarPaso(paso: string): string[] {
  if (paso === "nombre" && !$<HTMLInputElement>("nombre").value.trim()) return ["Escribe tu nombre."];
  if (paso === "clave") {
    const c = $<HTMLInputElement>("clave").value;
    if (c.length < 6) return ["La contraseña tiene que tener al menos 6 caracteres."];
    if (c !== $<HTMLInputElement>("clave2").value) return ["Las dos contraseñas no son iguales."];
  }
  return [];
}

// ---------- 1. Idioma y país ----------

function pintarIdiomas(d: Estado): void {
  $("idioma").innerHTML = d.idiomas.map((i) => `<option value="${esc(i.id)}"${i.id === "es-MX" ? " selected" : ""}>${esc(i.texto)}</option>`).join("");
  $("teclado").innerHTML = d.teclados.map((t) => `<option value="${esc(t.id)}">${esc(t.texto)}</option>`).join("");
  tecladoDelIdioma();
}

/** El teclado sigue al país elegido (latinoamericano, de España o de EE. UU.); se puede cambiar. */
function tecladoDelIdioma(): void {
  const i = estado.datos?.idiomas.find((x) => x.id === $<HTMLSelectElement>("idioma").value);
  if (i) $<HTMLSelectElement>("teclado").value = i.teclado;
}

// ---------- 2. Nombre ----------

let relojUsuario = 0;
function usuarioEnVivo(): void {
  clearTimeout(relojUsuario);
  relojUsuario = window.setTimeout(async () => {
    const n = $<HTMLInputElement>("nombre").value.trim();
    $("usuario-texto").textContent = n ? `Tu cuenta va a ser «${(await api<{ usuario: string }>("/api/usuario", { nombre: n })).usuario}».` : "";
  }, 250);
}

// ---------- 4. Disco ----------

function pintarDiscos(): void {
  const d = estado.datos;
  if (!d) return;
  const opciones: string[] = [];
  for (const x of d.discos) {
    const tiene = x.particiones ? `Tiene ${x.windows ? "Windows" : x.sistemas.length ? x.sistemas.join(", ") : "datos"}` : "Vacío";
    if (x.puedeLibre) {
      opciones.push(`<li><button type="button" class="opcion" role="radio" data-disco="${esc(x.path)}" data-modo="libre" aria-checked="${estado.disco === x.path && estado.modo === "libre"}">
        <span class="titulo">Al lado de ${x.windows ? "Windows" : "lo que ya hay"}, en el espacio libre (${esc(x.libreTexto)})</span>
        <span class="detalle">${esc(x.modelo)}, ${esc(x.tamañoTexto)}. No se borra nada: al prender, eliges qué sistema arranca.</span></button></li>`);
    }
    opciones.push(`<li><button type="button" class="opcion" role="radio" data-disco="${esc(x.path)}" data-modo="todo" aria-checked="${estado.disco === x.path && estado.modo === "todo"}">
      <span class="titulo">Todo el disco: ${esc(x.modelo)} (${esc(x.tamañoTexto)})</span>
      <span class="detalle">${esc(tiene)}${x.extraible ? " · es un disco externo" : ""}.</span>
      ${x.particiones ? '<span class="aviso">Se borra todo lo que tiene.</span>' : ""}</button></li>`);
  }
  $("discos").innerHTML = opciones.join("") || `<li class="suave">No encuentro un disco de ${32} GB o más donde instalar.</li>`;
  pintarConfirmar();
}

function pintarConfirmar(): void {
  const x = estado.datos?.discos.find((y) => y.path === estado.disco);
  const borra = estado.modo === "todo" && !!x;
  $("confirmar-borrar").hidden = !borra;
  if (x) $("confirmar-texto").textContent = `Entiendo que se borra todo lo que hay en ${x.modelo} (${x.tamañoTexto}).`;
  if (!borra) $<HTMLInputElement>("confirmo").checked = false;
}

function elegirOpcion(b: HTMLElement): void {
  const grupo = b.closest('[role="radiogroup"]');
  grupo?.querySelectorAll('[role="radio"]').forEach((r) => r.setAttribute("aria-checked", String(r === b)));
  if (b.dataset.disco) {
    estado.disco = b.dataset.disco;
    estado.modo = b.dataset.modo as "todo" | "libre";
    pintarConfirmar();
  }
}

// ---------- Instalar ----------

async function instalar(): Promise<void> {
  const x = estado.datos?.discos.find((y) => y.path === estado.disco);
  if (!x) { errores(["Elige dónde va NexOS."]); return; }
  const cuerpo = {
    idioma: $<HTMLSelectElement>("idioma").value, teclado: $<HTMLSelectElement>("teclado").value,
    nombre: $<HTMLInputElement>("nombre").value.trim(), clave: $<HTMLInputElement>("clave").value, clave2: $<HTMLInputElement>("clave2").value,
    // La confirmación de borrar lleva la huella del disco que se mostró: el servicio la compara con el disco que hay.
    disco: x.path, huella: x.huella, modo: estado.modo, confirmoBorrar: $<HTMLInputElement>("confirmo").checked ? x.huella : "",
  };
  const r = await api<{ ok: boolean; errores: string[] }>("/api/instalar", cuerpo);
  if (!r.ok) {
    if (r.errores.some((e) => e.startsWith("El disco cambió"))) {
      // Se vuelve a leer la lista y hay que elegir y confirmar de nuevo.
      estado.datos = await api<Estado>("/api/estado");
      estado.disco = "";
      estado.modo = "";
      pintarDiscos();
    }
    errores(r.errores);
    return;
  }
  // La contraseña ya no queda en la página.
  $<HTMLInputElement>("clave").value = "";
  $<HTMLInputElement>("clave2").value = "";
  mostrar("avance");
  void seguirAvance();
}

async function seguirAvance(): Promise<void> {
  for (;;) {
    const a = await api<{ fase: string; porcentaje: number; linea: string; error: string; listo: boolean; aviso?: string; nota?: string }>("/api/avance");
    $("fase").textContent = a.fase;
    $("nota").hidden = !a.nota;
    $("nota").textContent = a.nota ?? "";
    // Si hace rato que no pasa nada (se baja algo grande o se cortó la red), se dice en vez de quedar quieto sin más.
    $("aviso-quieto").hidden = !a.aviso;
    $("aviso-quieto").textContent = a.aviso ?? "";
    $<HTMLProgressElement>("barra").value = a.porcentaje;
    $("barra").textContent = `${a.porcentaje} %`;
    $("linea").textContent = a.linea;
    if (a.error) {
      $("error").hidden = false;
      $("error").textContent = `No se pudo terminar: ${a.error}`;
      $("acciones-error").hidden = false;
      return;
    }
    if (a.listo) { mostrar("listo"); return; }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

// ---------- Arranque ----------

async function iniciar(): Promise<void> {
  estado.datos = await api<Estado>("/api/estado");
  pintarIdiomas(estado.datos);
  if (estado.datos.simulado) document.title += " (simulación)";
  // Con menos de 4 GB de memoria se avisa en la primera pantalla (se puede seguir igual).
  if (estado.datos.avisoMemoria) { $("aviso-memoria").hidden = false; $("aviso-memoria").textContent = estado.datos.avisoMemoria; }
  $("idioma").addEventListener("change", tecladoDelIdioma);
  $("nombre").addEventListener("input", usuarioEnVivo);
  $("instalar").addEventListener("click", () => void instalar());
  $("reiniciar").addEventListener("click", () => void api("/api/reiniciar", {}));
  document.addEventListener("click", (ev) => {
    const t = ev.target as HTMLElement;
    const ir = t.closest<HTMLElement>("[data-ir]");
    if (ir) {
      if (ir.dataset.ir === "siguiente") siguiente();
      else if (ir.dataset.ir === "atras") atras();
      else if (ir.dataset.ir === "disco") { void api<Estado>("/api/estado").then((d) => { estado.datos = d; pintarDiscos(); mostrar("disco"); }); }
      return;
    }
    const op = t.closest<HTMLElement>(".opcion");
    if (op) elegirOpcion(op);
  });
  // Enter en un campo sigue al próximo paso; las flechas recorren las opciones.
  document.addEventListener("keydown", (ev) => {
    const t = ev.target as HTMLElement;
    if (ev.key === "Enter" && t.tagName === "INPUT" && (t as HTMLInputElement).type !== "checkbox") {
      ev.preventDefault();
      siguiente();
    }
    if (["ArrowDown", "ArrowUp"].includes(ev.key) && t.classList.contains("opcion")) {
      const todas = [...(t.closest('[role="radiogroup"]')?.querySelectorAll<HTMLElement>(".opcion") ?? [])];
      const j = (todas.indexOf(t) + (ev.key === "ArrowDown" ? 1 : -1) + todas.length) % todas.length;
      ev.preventDefault();
      todas[j].focus();
      elegirOpcion(todas[j]);
    }
  });
  mostrar("idioma");
}

void iniciar();
