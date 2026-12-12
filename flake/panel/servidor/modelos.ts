// Elegir el modelo dentro de cada motor (docs/elegir-modelo-spec.md): la lista de cada motor, cómo se lee, dónde se
// procesa y, en el Local, los modelos instalados, bajar uno y borrarlo. Lo que no depende del servidor HTTP, para
// poder probarlo solo (pruebas/modelos.test.ts).
import { readFileSync, existsSync, statfsSync } from "node:fs";
import { join } from "node:path";

export type Licencia = { texto: string; url: string };
export type Opcion = {
  /** Lo que se le pasa al programa ("" = Predeterminado: no se le pasa nada). */
  id: string;
  /** Cómo lo lee la persona: "Para el día a día". */
  lee: string;
  /** El nombre técnico, chico al lado: "Sonnet". */
  nombre?: string;
  /** Puede gastar aparte del plan: confirmación la primera vez y nunca en el respaldo automático. */
  gasta?: boolean;
  nota?: string;
  peso?: number;
  licencia?: Licencia;
  sinMedir?: boolean;
};
export type MotorCatalogo = { proveedor?: string; fuente?: string; listar?: boolean; opciones?: Opcion[]; recomendados?: Opcion[] };
export type Catalogo = { fecha: string; motores: Record<string, MotorCatalogo> };

export const PREDETERMINADO: Opcion = { id: "", lee: "Predeterminado: el que tu cuenta usa normalmente" };
const DIA = 86_400_000;

/** /etc/nexos/modelos.json (lo arma el flake); en desarrollo, el del repo, al lado del código. */
export function leerCatalogo(ruta?: string): Catalogo {
  const candidatos = [ruta, process.env.NEXOS_MODELOS, "/etc/nexos/modelos.json", join(import.meta.dirname ?? ".", "..", "modelos.json")];
  for (const r of candidatos) {
    if (!r || !existsSync(r)) continue;
    try {
      const c = JSON.parse(readFileSync(r, "utf8")) as Catalogo;
      if (c && typeof c.fecha === "string" && c.motores) return c;
    } catch { /* archivo roto: el siguiente */ }
  }
  return { fecha: "", motores: {} };
}

/** "9-dic-2026", como el resto de la isla. */
export function fechaLegible(fecha: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha);
  if (!m) return fecha;
  const meses = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];
  return `${Number(m[3])}-${meses[Number(m[2]) - 1]}-${m[1]}`;
}

/** Más de 90 días: la isla lo dice una vez (criterio 21). */
export function catalogoViejo(c: Catalogo, ahora = Date.now()): boolean {
  const t = Date.parse(`${c.fecha}T00:00:00`);
  return Number.isFinite(t) && ahora - t > 90 * DIA;
}

export type Lugar = { tipo: "equipo" | "nube" | "empresa" | "otro_equipo"; texto: string; fuera: boolean };

/** La línea fija de lugar de cada motor (sección 3) y si lo que se pide sale de este equipo (sección 7). */
export function lugarDe(motor: string, o: { proveedor?: string; host?: string; ollamaLocal?: boolean; ollamaHost?: string } = {}): Lugar {
  if (o.host) return { tipo: "empresa", texto: `Se procesa en el servidor de tu empresa (${o.host})`, fuera: true };
  if (motor === "local") {
    return o.ollamaLocal === false
      ? { tipo: "otro_equipo", texto: `Se procesa en otro equipo (${o.ollamaHost ?? "Ollama"})`, fuera: true }
      : { tipo: "equipo", texto: "Se procesa en este equipo", fuera: false };
  }
  const proveedor = o.proveedor ?? { claude: "Anthropic", codex: "OpenAI" }[motor] ?? "el proveedor";
  return { tipo: "nube", texto: `Se procesa en la nube de ${proveedor}`, fuera: true };
}

/** El nombre corto de un modelo para la etiqueta y el pie de la respuesta: "Sonnet", "qwen3.5 4b". "" si es el
 *  predeterminado. */
export function nombreModelo(motor: string, id: string, c?: Catalogo): string {
  if (!id) return "";
  const m = c?.motores[motor];
  const o = [...(m?.opciones ?? []), ...(m?.recomendados ?? [])].find((x) => x.id === id);
  if (o?.nombre) return o.nombre;
  return id.replace(/:latest$/, "").replace(/:/, " ");
}

/** "Claude · Sonnet"; con el predeterminado, solo el motor. */
export function etiqueta(motor: string, modelo: string): string {
  return modelo ? `${motor} · ${modelo}` : motor;
}

/** Las opciones de un motor de la nube: Predeterminado primero, después las del catálogo. */
export function opcionesDe(motor: string, c: Catalogo, listadas: Opcion[] = []): Opcion[] {
  const m = c.motores[motor];
  const propias = m?.listar ? listadas : (m?.opciones ?? []);
  return [PREDETERMINADO, ...propias];
}

/** ¿Hace falta confirmar este modelo? Lo que gasta, la primera vez (regla 6.4). */
export function pideConfirmar(motor: string, id: string, c: Catalogo, confirmados: string[]): string | null {
  // El Local no tiene "opciones" en la lista (tiene "recomendados") y nunca gasta.
  const o = (c.motores[motor]?.opciones ?? []).find((x) => x.id === id);
  if (!o?.gasta || confirmados.includes(`${motor}:${id}`)) return null;
  return `${o.nombre ?? o.id}: ${o.nota ?? "puede gastar créditos aparte de tu plan"}. ¿Lo eliges igual?`;
}

/** El modelo con el que corre un motor: el guardado; en el respaldo automático, nunca uno que gasta (regla 6.4). */
export function modeloPara(motor: string, guardados: Record<string, string>, c: Catalogo, respaldo = false, defectoLocal = ""): string {
  const id = guardados[motor] ?? (motor === "local" ? defectoLocal : "");
  if (respaldo && (c.motores[motor]?.opciones ?? []).some((o) => o.id === id && o.gasta)) return "";
  return id;
}

/** El programa rechazó el modelo (no existe, se retiró, el plan no lo incluye): regla 6.3. */
export function esRechazoDeModelo(texto: string): boolean {
  return /\bmodel\b[^.\n]{0,80}\b(not found|not exist|does not exist|doesn'?t exist|invalid|not supported|unsupported|not available|unavailable|unknown|retired|deprecated|no access|not allowed|not permitted)\b/i.test(texto)
    || /\b(unknown|invalid|unsupported) model\b/i.test(texto)
    || /\bmodelo\b[^.\n]{0,60}\b(no existe|no disponible|no válido|no permitido)\b/i.test(texto)
    || /pull model manifest: file does not exist/i.test(texto)
    // Claude Code: "There's an issue with the selected model (x). It may not exist or you may not have access to it."
    || /issue with the selected model|may not exist or you may not have access/i.test(texto)
    || /\b(model_not_found|unsupported_model|invalid_model)\b/i.test(texto);
}

// ---------- Local: instalados, peso, memoria, bajar y borrar ----------

const GB = 1e9;

/** "3,3 GB", "870 MB". */
export function pesoLegible(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "";
  if (bytes >= GB) return `${(bytes / GB).toFixed(1).replace(".", ",")} GB`;
  return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
}

/** Entra si el peso del archivo por 1,2, más 1 GB, es menor que la memoria disponible menos 2 GB (sección 4.4; la
 *  cuenta se ajusta con el criterio 11). */
export function entraEnMemoria(peso: number, disponible: number): boolean {
  return peso * 1.2 + 1 * GB < disponible - 2 * GB;
}

/** Memoria disponible para un modelo nuevo: la libre del sistema más la que ocupa el modelo cargado hoy (se descarga
 *  al cambiar). */
export function memoriaDisponible(meminfo: string, cargados = 0): number {
  const m = /^MemAvailable:\s+(\d+) kB/m.exec(meminfo);
  return (m ? Number(m[1]) * 1024 : 0) + cargados;
}

export function discoLibre(ruta: string): number {
  for (let r = ruta; r && r !== "/"; r = r.replace(/\/[^/]+\/?$/, "") || "/") {
    try { const s = statfsSync(r); return s.bavail * s.bsize; } catch { /* sube un nivel */ }
  }
  try { const s = statfsSync("/"); return s.bavail * s.bsize; } catch { return 0; }
}

/** Nombre de la biblioteca de Ollama: "qwen3.5:2b-q4_K_M", "usuario/modelo:etiqueta". null si no parece uno. */
export function parsearNombre(nombre: string): { espacio: string; modelo: string; etiqueta: string } | null {
  const n = nombre.trim();
  const m = /^(?:([a-z0-9][a-z0-9._-]{0,63})\/)?([a-z0-9][a-z0-9._-]{0,79})(?::([A-Za-z0-9][\w.-]{0,79}))?$/.exec(n);
  if (!m) return null;
  return { espacio: m[1] ?? "library", modelo: m[2], etiqueta: m[3] ?? "latest" };
}

type Buscar = (url: string, init?: RequestInit) => Promise<Response>;

/** El peso de un modelo antes de bajarlo: la suma de las capas de su manifiesto en el registro de Ollama. */
export async function pesoEnRegistro(nombre: string, buscar: Buscar = fetch): Promise<number | null> {
  const p = parsearNombre(nombre);
  if (!p) return null;
  try {
    const r = await buscar(`https://registry.ollama.ai/v2/${p.espacio}/${p.modelo}/manifests/${p.etiqueta}`, {
      headers: { Accept: "application/vnd.docker.distribution.manifest.v2+json" }, signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) return null;
    const m = await r.json() as { config?: { size?: number }; layers?: Array<{ size?: number }> };
    const total = (m.layers ?? []).reduce((a, l) => a + (l.size ?? 0), 0) + (m.config?.size ?? 0);
    return total > 0 ? total : null;
  } catch { return null; }
}

export type Instalado = { id: string; peso: number; herramientas: boolean };

/** `GET /api/tags`: lo instalado, con su peso y si declara herramientas (si no, "Solo conversa"). */
export function parsearTags(t: { models?: Array<{ name: string; size?: number; capabilities?: string[] }> }): Instalado[] {
  return (t.models ?? []).map((m) => ({
    id: m.name.replace(/:latest$/, ""),
    peso: m.size ?? 0,
    // Ollama 0.40 da las capacidades en /api/tags; si no vinieran, no se asume que no puede.
    herramientas: !Array.isArray(m.capabilities) || m.capabilities.includes("tools"),
  })).sort((a, b) => a.id.localeCompare(b.id));
}

export async function instalados(ollama: string, buscar: Buscar = fetch): Promise<Instalado[]> {
  const r = await buscar(`${ollama}/api/tags`, { signal: AbortSignal.timeout(5000) });
  return parsearTags(await r.json() as Parameters<typeof parsearTags>[0]);
}

/** Lo que ocupan en memoria los modelos cargados (`/api/ps`). */
export async function cargados(ollama: string, buscar: Buscar = fetch): Promise<Array<{ id: string; memoria: number }>> {
  try {
    const r = await buscar(`${ollama}/api/ps`, { signal: AbortSignal.timeout(5000) });
    const d = await r.json() as { models?: Array<{ name: string; size?: number }> };
    return (d.models ?? []).map((m) => ({ id: m.name.replace(/:latest$/, ""), memoria: m.size ?? 0 }));
  } catch { return []; }
}

export function mismoModelo(a: string, b: string): boolean {
  return a.replace(/:latest$/, "") === b.replace(/:latest$/, "");
}

export type Avance = { estado: string; completado: number; total: number };

/** Baja un modelo con `/api/pull`, avisando el avance. Cancelar corta la conexión: Ollama no registra el modelo hasta
 *  terminar, así que no queda a medias en la lista. */
export async function bajar(ollama: string, nombre: string, alAvance: (a: Avance) => void, señal: AbortSignal, buscar: Buscar = fetch): Promise<{ ok: boolean; error?: string }> {
  const r = await buscar(`${ollama}/api/pull`, { method: "POST", body: JSON.stringify({ model: nombre, stream: true }), signal: señal });
  if (!r.ok || !r.body) return { ok: false, error: `Ollama respondió ${r.status}` };
  const lector = r.body.getReader();
  const dec = new TextDecoder();
  let resto = "";
  const capas = new Map<string, { total: number; completado: number }>();
  for (;;) {
    const { value, done } = await lector.read();
    if (done) break;
    resto += dec.decode(value, { stream: true });
    const lineas = resto.split("\n");
    resto = lineas.pop() ?? "";
    for (const l of lineas) {
      if (!l.trim()) continue;
      let o: { status?: string; digest?: string; total?: number; completed?: number; error?: string };
      try { o = JSON.parse(l); } catch { continue; }
      if (o.error) return { ok: false, error: o.error };
      if (o.digest && o.total) capas.set(o.digest, { total: o.total, completado: o.completed ?? 0 });
      const total = [...capas.values()].reduce((a, c) => a + c.total, 0);
      const completado = [...capas.values()].reduce((a, c) => a + c.completado, 0);
      alAvance({ estado: o.status ?? "", completado, total });
      if (o.status === "success") return { ok: true };
    }
  }
  return señal.aborted ? { ok: false, error: "cancelado" } : { ok: true };
}

export async function borrar(ollama: string, nombre: string, buscar: Buscar = fetch): Promise<{ ok: boolean; error?: string }> {
  const r = await buscar(`${ollama}/api/delete`, { method: "DELETE", body: JSON.stringify({ model: nombre }), signal: AbortSignal.timeout(30_000) });
  return r.ok ? { ok: true } : { ok: false, error: `Ollama respondió ${r.status}: ${(await r.text()).slice(0, 200)}` };
}
