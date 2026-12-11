// El selector de motor y modelo de la isla (docs/elegir-modelo-spec.md): lo que muestra (GET /api/modelos) y lo que
// cambia (elegir un modelo, bajar o borrar uno del Local, y los servidores de la empresa). main.ts solo lo enruta.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { motores, ajustes, guardarAjustes, catalogo, nuevaConversacion } from "./pedidos.ts";
import {
  PREDETERMINADO, opcionesDe, pideConfirmar, lugarDe, nombreModelo, etiqueta, fechaLegible, catalogoViejo,
  instalados, cargados, bajar, borrar, pesoEnRegistro, pesoLegible, entraEnMemoria, memoriaDisponible, discoLibre,
  parsearNombre, mismoModelo,
} from "./modelos.ts";
import type { Opcion, Instalado, Lugar } from "./modelos.ts";
import { Claves } from "./claves.ts";
import { motorServidor, idServidor, hostDe } from "./motores/servidor.ts";
import type { Servidor } from "./motores/servidor.ts";
import { probar, listarModelos } from "./motores/transporte.ts";
import { revisarConDns } from "./conexion.ts";
import { usarModelo, descargar, precalentar } from "./motores/local.ts";
import { emitir } from "./eventos.ts";
import { OLLAMA, OLLAMA_EN_ESTA_MAQUINA, sistema, rutas } from "./config.ts";
import { abrirUrl } from "./control.ts";

export const claves = new Claves(join(rutas.estado, "claves"));
const NUBE = ["claude", "codex"];

/** Al arrancar: los servidores que dejó preparados la organización, los motores de cada servidor y el modelo local. */
export function iniciarModelos(): void {
  let cambio = false;
  for (const p of sistema.servidores ?? []) {
    const id = idServidor(p.nombre);
    if (ajustes.servidores.some((s) => s.id === id)) continue;
    ajustes.servidores.push({ id, nombre: p.nombre, tipo: p.tipo, url: p.url, modelo: p.modelo, clave: false, preparado: true });
    cambio = true;
  }
  if (cambio) guardarAjustes({ servidores: ajustes.servidores });
  for (const s of ajustes.servidores) motores[s.id] = motorServidor(s, claves);
  if (!motores[ajustes.motor]) guardarAjustes({ motor: "local" });
  usarModelo(ajustes.modelos.local ?? "");
}

export function modeloLocal(): string {
  return ajustes.modelos.local || sistema.modeloLocal;
}

/** Dónde se procesa lo que se le pide a un motor (para lo que va al motor del coordinador, M1). */
export function lugar(motor: string): Lugar {
  return lugarDe(motor, { host: motores[motor]?.host, proveedor: catalogo.motores[motor]?.proveedor, ollamaLocal: OLLAMA_EN_ESTA_MAQUINA, ollamaHost: OLLAMA.replace(/^https?:\/\//, "") });
}

// ---------- Lo que muestra el selector ----------

const listasServidor = new Map<string, { t: number; modelos: string[] }>();
async function modelosServidor(s: Servidor): Promise<string[]> {
  const c = listasServidor.get(s.id);
  if (c && Date.now() - c.t < 5 * 60_000) return c.modelos;
  let k: string | undefined;
  try { k = s.clave ? await claves.leer(s.id) : undefined; } catch { k = undefined; }
  const l = await listarModelos({ tipo: s.tipo, url: s.url, clave: k, ca: s.ca }, 4000);
  const modelos = l.ok ? l.modelos : [];
  listasServidor.set(s.id, { t: Date.now(), modelos });
  return modelos;
}

type OpcionUI = Opcion & { pesoTexto?: string; soloConversa?: boolean; enUso?: boolean; confirmado?: boolean };

export async function datosSelector() {
  const c = catalogo;
  const lista: Array<{ motor: string; lugar: Lugar; elegido: string; etiqueta: string; opciones: OpcionUI[]; otro: boolean }> = [];
  const nombre = (id: string) => motores[id]?.nombre ?? id;
  for (const id of NUBE) {
    if (!motores[id]) continue;
    const elegido = ajustes.modelos[id] ?? "";
    const opciones: OpcionUI[] = opcionesDe(id, c).map((o) => ({ ...o, confirmado: o.gasta ? ajustes.confirmados.includes(`${id}:${o.id}`) : undefined }));
    // Un modelo escrito con "Otro…" que la lista no trae sigue a la vista.
    if (elegido && !opciones.some((o) => o.id === elegido)) opciones.push({ id: elegido, lee: "Escrito a mano", nombre: elegido });
    lista.push({ motor: id, lugar: lugar(id), elegido, etiqueta: etiqueta(nombre(id), nombreModelo(id, elegido, c)), opciones, otro: true });
  }
  let inst: Instalado[] = [];
  let ram = 0;
  try {
    inst = await instalados(OLLAMA);
    const enMemoria = (await cargados(OLLAMA)).reduce((a, m) => a + m.memoria, 0);
    ram = memoriaDisponible(readFileSync("/proc/meminfo", "utf8"), enMemoria);
  } catch { /* Ollama no responde: el renglón lo dice */ }
  const enUso = modeloLocal();
  lista.push({
    motor: "local", lugar: lugar("local"), elegido: enUso, etiqueta: etiqueta(nombre("local"), nombreModelo("local", enUso, c)), otro: false,
    opciones: inst.map((m) => ({
      id: m.id, lee: c.motores.local?.recomendados?.find((r) => mismoModelo(r.id, m.id))?.lee ?? "Instalado",
      nombre: nombreModelo("local", m.id, c), peso: m.peso, pesoTexto: pesoLegible(m.peso), soloConversa: !m.herramientas, enUso: mismoModelo(m.id, enUso),
    })),
  });
  for (const s of ajustes.servidores) {
    const modelos = await modelosServidor(s).catch(() => []);
    const opciones: OpcionUI[] = (modelos.length ? modelos : [s.modelo]).map((m) => ({ id: m, lee: m, nombre: m }));
    if (!opciones.some((o) => o.id === s.modelo)) opciones.unshift({ id: s.modelo, lee: s.modelo, nombre: s.modelo });
    lista.push({ motor: s.id, lugar: lugar(s.id), elegido: s.modelo, etiqueta: etiqueta(s.nombre, s.modelo), opciones, otro: true });
  }
  const recomendados = (c.motores.local?.recomendados ?? []).filter((r) => !inst.some((m) => mismoModelo(m.id, r.id))).map((r) => ({
    ...r, pesoTexto: r.peso ? pesoLegible(r.peso) : "", entra: r.peso && ram ? entraEnMemoria(r.peso, ram) : undefined,
  }));
  return {
    fecha: c.fecha, fechaTexto: fechaLegible(c.fecha),
    vieja: catalogoViejo(c) && ajustes.listaViejaAvisada !== c.fecha,
    motores: lista,
    local: { recomendados, memoria: ram, memoriaTexto: pesoLegible(ram), discoLibre: discoLibre("/var/lib/ollama/models"), descarga: descarga ? { modelo: descarga.modelo, completado: descarga.completado, total: descarga.total } : null },
    servidores: ajustes.servidores.map((s) => ({ id: s.id, nombre: s.nombre, tipo: s.tipo, url: s.url, host: hostDe(s.url), modelo: s.modelo, clave: s.clave, ca: Boolean(s.ca), tarjetaVista: Boolean(s.tarjetaVista), preparado: Boolean(s.preparado) })),
  };
}

export function listaViejaVista(): void {
  guardarAjustes({ listaViejaAvisada: catalogo.fecha });
}

// ---------- Elegir un modelo ----------

const MODELO_VALIDO = /^[A-Za-z0-9][\w.:/@-]{0,119}$/;

export async function elegirModelo(motor: string, modelo: string, confirmado = false): Promise<{ ok: boolean; confirmar?: string; texto?: string; error?: string }> {
  if (!motores[motor]) return { ok: false, error: "Ese motor no existe." };
  modelo = modelo.trim();
  if (modelo && !MODELO_VALIDO.test(modelo)) return { ok: false, error: "Ese nombre de modelo no es válido." };
  const s = ajustes.servidores.find((x) => x.id === motor);
  if (s) {
    if (!modelo) return { ok: false, error: "El servidor necesita un modelo." };
    s.modelo = modelo;
    motores[s.id] = motorServidor(s, claves);
    guardarAjustes({ servidores: ajustes.servidores });
    nuevaConversacion(motor);
    emitir({ tipo: "modelos" });
    return { ok: true };
  }
  // "Volver a Predeterminado" en el Local es volver al modelo de fábrica (el del flake).
  if (motor === "local" && !modelo) modelo = sistema.modeloLocal;
  const pide = pideConfirmar(motor, modelo, catalogo, ajustes.confirmados);
  if (pide && !confirmado) return { ok: false, confirmar: pide };
  if (pide) ajustes.confirmados.push(`${motor}:${modelo}`);
  const antes = motor === "local" ? modeloLocal() : (ajustes.modelos[motor] ?? "");
  if (motor === "local") {
    if (!modelo) return { ok: false, error: "Elegí un modelo instalado." };
    const inst = await instalados(OLLAMA).catch(() => []);
    if (!inst.some((m) => mismoModelo(m.id, modelo))) return { ok: false, error: `${modelo} no está instalado: bajalo primero.` };
  }
  guardarAjustes({ modelos: { ...ajustes.modelos, [motor]: modelo }, confirmados: ajustes.confirmados });
  emitir({ tipo: "modelos" });
  if (motor === "local" && !mismoModelo(antes, modelo)) {
    usarModelo(modelo);
    // Cambiar de modelo local empieza una charla nueva (el otro no conoce el prefijo ni la charla) y lo prepara.
    nuevaConversacion("local");
    if (ajustes.motor === "local") void prepararLocal(antes, modelo);
    return { ok: true, texto: `Charla nueva con ${nombreModelo("local", modelo, catalogo)}.` };
  }
  return { ok: true };
}

let preparando = "";
/** Al elegir otro modelo local: el anterior se descarga (queda cargado uno solo) y el nuevo se precalienta, con el
 *  tiempo a la vista ("Preparando el modelo, unos N segundos", criterio 12). */
export async function prepararLocal(antes: string, nuevo: string): Promise<void> {
  preparando = nuevo;
  const segundos = Math.max(5, Math.round((ajustes.preparados?.[nuevo] ?? 90_000) / 1000));
  emitir({ tipo: "modelo_local", estado: "preparando", modelo: nuevo, nombre: nombreModelo("local", nuevo, catalogo), segundos });
  const t0 = Date.now();
  if (antes && !mismoModelo(antes, nuevo)) await descargar(antes);
  // precalentar() vuelve en el acto si ya hay otro precalentamiento andando (por ejemplo el del modelo anterior, que
  // arranca al pasar al motor Local): visto en el equipo de prueba, "listo" al segundo y nada cargado. Se insiste
  // hasta que Ollama muestre el modelo nuevo cargado (como mucho 3 minutos) y el anterior se descarga de nuevo.
  for (let i = 0; i < 90 && preparando === nuevo; i++) {
    await precalentar();
    if ((await cargados(OLLAMA)).some((m) => mismoModelo(m.id, nuevo))) break;
    await new Promise((r) => setTimeout(r, 2000));
  }
  if (antes && !mismoModelo(antes, nuevo) && (await cargados(OLLAMA)).some((m) => mismoModelo(m.id, antes))) await descargar(antes);
  if (preparando !== nuevo) return; // se eligió otro mientras tanto
  const ms = Date.now() - t0;
  guardarAjustes({ preparados: { ...(ajustes.preparados ?? {}), [nuevo]: ms } });
  emitir({ tipo: "modelo_local", estado: "listo", modelo: nuevo, nombre: nombreModelo("local", nuevo, catalogo), segundos: Math.round(ms / 1000) });
  preparando = "";
}

// ---------- Local: bajar y borrar ----------

let descarga: { modelo: string; completado: number; total: number; control: AbortController } | null = null;

/** Antes de bajar: peso, espacio libre y si entra en la memoria (criterios 10 y 11). */
export async function previaBajar(nombre: string) {
  const n = nombre.trim();
  if (!parsearNombre(n)) return { ok: false, error: "Ese no es un nombre de la biblioteca de Ollama (por ejemplo qwen3.5:2b-q4_K_M)." };
  const inst = await instalados(OLLAMA).catch(() => []);
  if (inst.some((m) => mismoModelo(m.id, n))) return { ok: false, error: `${n} ya está instalado.` };
  const recomendado = catalogo.motores.local?.recomendados?.find((r) => mismoModelo(r.id, n));
  const peso = (await pesoEnRegistro(n)) ?? recomendado?.peso ?? 0;
  const enMemoria = (await cargados(OLLAMA)).reduce((a, m) => a + m.memoria, 0);
  let ram = 0;
  try { ram = memoriaDisponible(readFileSync("/proc/meminfo", "utf8"), enMemoria); } catch { /* sin /proc */ }
  const libre = discoLibre("/var/lib/ollama/models");
  const entra = peso && ram ? entraEnMemoria(peso, ram) : true;
  const cabe = !peso || peso < libre;
  const partes = [peso ? `Pesa ${pesoLegible(peso)}` : "No sé cuánto pesa", `quedan ${pesoLegible(libre)} libres en el disco`];
  return {
    ok: true, modelo: n, peso, pesoTexto: pesoLegible(peso), libre, libreTexto: pesoLegible(libre), entra, cabe,
    licencia: recomendado?.licencia,
    texto: `${partes.join(" y ")}. Es una descarga de datos.${entra ? "" : " No entra en la memoria de este equipo: puede no arrancar o dejar el equipo muy lento."}${cabe ? "" : " No hay espacio en el disco."}`,
  };
}

/** Baja un modelo con el avance a la vista; con "no entra en la memoria", solo con la segunda confirmación (forzar). */
export async function empezarBajar(nombre: string, forzar = false): Promise<{ ok: boolean; error?: string; texto?: string }> {
  if (descarga) return { ok: false, error: `Ya se está bajando ${descarga.modelo}.` };
  const p = await previaBajar(nombre);
  if (!p.ok) return { ok: false, error: p.error };
  if (!p.cabe) return { ok: false, error: "No hay espacio en el disco para ese modelo." };
  if (!p.entra && !forzar) return { ok: false, error: "No entra en la memoria de este equipo. Para bajarlo igual, confirmá otra vez." };
  const d = { modelo: p.modelo!, completado: 0, total: p.peso ?? 0, control: new AbortController() };
  descarga = d;
  emitir({ tipo: "descarga", estado: "bajando", modelo: d.modelo, completado: 0, total: d.total });
  let ultimo = 0;
  void bajar(OLLAMA, d.modelo, (a) => {
    d.completado = a.completado;
    d.total = a.total || d.total;
    if (Date.now() - ultimo > 500) { ultimo = Date.now(); emitir({ tipo: "descarga", estado: "bajando", modelo: d.modelo, completado: d.completado, total: d.total }); }
  }, d.control.signal).catch((e) => ({ ok: false, error: String((e as Error)?.message ?? e) })).then((r) => {
    descarga = null;
    const cancelado = d.control.signal.aborted;
    emitir({ tipo: "descarga", estado: cancelado ? "cancelada" : r.ok ? "lista" : "error", modelo: d.modelo, error: cancelado ? undefined : r.error });
    emitir({ tipo: "modelos" });
  });
  return { ok: true, texto: `Bajando ${d.modelo}.` };
}

/** "Ver la licencia" de un modelo de la lista (lfm3): se abre en el navegador de NexOS. Solo direcciones de la lista. */
export async function verLicencia(modelo: string): Promise<{ ok: boolean; error?: string }> {
  const url = catalogo.motores.local?.recomendados?.find((r) => mismoModelo(r.id, modelo))?.licencia?.url;
  if (!url || !/^https:\/\//.test(url)) return { ok: false, error: "Ese modelo no tiene una licencia en la lista." };
  const r = await abrirUrl(url);
  return r.ok ? { ok: true } : { ok: false, error: r.texto };
}

export function cancelarBajar(): { ok: boolean } {
  if (!descarga) return { ok: false };
  descarga.control.abort();
  return { ok: true };
}

/** Borra un modelo instalado, salvo el que está en uso (criterio 13). */
export async function borrarModelo(nombre: string): Promise<{ ok: boolean; error?: string; texto?: string }> {
  if (mismoModelo(nombre, modeloLocal())) return { ok: false, error: "Ese es el modelo en uso: elegí otro antes de borrarlo." };
  const inst = await instalados(OLLAMA).catch(() => []);
  const m = inst.find((x) => mismoModelo(x.id, nombre));
  if (!m) return { ok: false, error: `${nombre} no está instalado.` };
  const r = await borrar(OLLAMA, m.id);
  emitir({ tipo: "modelos" });
  return r.ok ? { ok: true, texto: `Borrado ${m.id}: se liberaron ${pesoLegible(m.peso)}.` } : { ok: false, error: r.error };
}

// ---------- Servidor de mi empresa ----------

type DatosServidor = { id?: string; nombre?: string; tipo?: string; url?: string; modelo?: string; clave?: string; ca?: string; borrarClave?: boolean };

function tipoValido(t: unknown): "ollama" | "openai" | null {
  return t === "ollama" || t === "openai" ? t : null;
}

const PEM = /^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/;

/** "Probar" (criterios 14, 15 y 18): la dirección, el certificado, la clave y el modelo, en ese orden. */
export async function probarServidor(d: DatosServidor) {
  const tipo = tipoValido(d.tipo);
  if (!tipo) return { ok: false, falla: "otro", texto: "Elegí el tipo de servidor." };
  if (d.ca && !PEM.test(d.ca.trim())) return { ok: false, falla: "certificado", texto: "El certificado tiene que estar en formato PEM (-----BEGIN CERTIFICATE-----)." };
  const r = await revisarConDns(String(d.url ?? ""));
  if (!r.ok) return { ok: false, falla: "direccion", texto: r.error };
  const previo = d.id ? ajustes.servidores.find((s) => s.id === d.id) : undefined;
  let clave = d.clave || undefined;
  if (!clave && previo?.clave && !d.borrarClave) {
    try { clave = await claves.leer(previo.id); } catch { /* se prueba sin clave */ }
  }
  const p = await probar({ tipo, url: r.url.toString().replace(/\/+$/, ""), modelo: String(d.modelo ?? "").trim(), clave, ca: d.ca?.trim() || previo?.ca });
  return { ...p, aviso: r.aviso };
}

/** Guarda el servidor: la clave, si viene, va cifrada aparte (claves.ts) y no a los ajustes. */
export async function guardarServidor(d: DatosServidor): Promise<{ ok: boolean; id?: string; error?: string; tarjeta?: string; aviso?: string }> {
  const tipo = tipoValido(d.tipo);
  const nombre = String(d.nombre ?? "").trim().slice(0, 40);
  const modelo = String(d.modelo ?? "").trim();
  if (!nombre) return { ok: false, error: "Ponele un nombre al servidor." };
  if (!tipo) return { ok: false, error: "Elegí el tipo de servidor." };
  if (!modelo || !MODELO_VALIDO.test(modelo)) return { ok: false, error: "Elegí o escribí el modelo." };
  if (d.ca && !PEM.test(d.ca.trim())) return { ok: false, error: "El certificado tiene que estar en formato PEM." };
  const r = await revisarConDns(String(d.url ?? ""));
  if (!r.ok) return { ok: false, error: r.error };
  const previo = d.id ? ajustes.servidores.find((s) => s.id === d.id) : undefined;
  let id = previo?.id ?? idServidor(nombre);
  if (!previo) for (let i = 2; motores[id] || ajustes.servidores.some((s) => s.id === id); i++) id = `${idServidor(nombre)}-${i}`;
  let tieneClave = previo?.clave ?? false;
  try {
    if (d.borrarClave) { claves.borrar(id); tieneClave = false; }
    if (d.clave) { await claves.guardar(id, d.clave); tieneClave = true; }
  } catch (e) {
    return { ok: false, error: `No se pudo guardar la clave de forma segura: ${String((e as Error).message)}` };
  }
  const s: Servidor = { id, nombre, tipo, url: r.url.toString().replace(/\/+$/, ""), modelo, clave: tieneClave, ca: d.ca?.trim() || previo?.ca, tarjetaVista: previo?.tarjetaVista, preparado: previo?.preparado };
  const otros = ajustes.servidores.filter((x) => x.id !== id);
  guardarAjustes({ servidores: [...otros, s] });
  motores[id] = motorServidor(s, claves);
  listasServidor.delete(id);
  emitir({ tipo: "modelos" });
  return {
    ok: true, id, aviso: r.aviso,
    tarjeta: s.tarjetaVista ? undefined : `Lo que pidas y lo que NexOS lea para responder viaja a ${hostDe(s.url)}. Lo administra quien maneja ese servidor.`,
  };
}

/** La tarjeta de "lo que sale del equipo" se muestra una sola vez (criterio 19). */
export function tarjetaVista(id: string): void {
  const s = ajustes.servidores.find((x) => x.id === id);
  if (!s || s.tarjetaVista) return;
  s.tarjetaVista = true;
  guardarAjustes({ servidores: ajustes.servidores });
}

export function borrarServidor(id: string): { ok: boolean; error?: string } {
  const s = ajustes.servidores.find((x) => x.id === id);
  if (!s) return { ok: false, error: "Ese servidor no existe." };
  claves.borrar(id);
  delete motores[id];
  nuevaConversacion(id);
  const cambios: Parameters<typeof guardarAjustes>[0] = { servidores: ajustes.servidores.filter((x) => x.id !== id) };
  if (ajustes.motor === id) cambios.motor = "local";
  guardarAjustes(cambios);
  emitir({ tipo: "modelos" });
  return { ok: true };
}

export { PREDETERMINADO };
