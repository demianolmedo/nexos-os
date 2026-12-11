// Los dos transportes del bucle de herramientas para el servidor de una empresa (docs/elegir-modelo-spec.md, 4.6):
// Ollama (/api/chat) y los compatibles con OpenAI (/v1/chat/completions con herramientas, sin tool_choice: Ollama no lo
// acepta por esa vía). El bucle es el mismo del Local (motores/local.ts); acá solo se habla con el servidor.
import { pedir, leerTodo, explicarError } from "../conexion.ts";
import type { Falla } from "../conexion.ts";
import { limpiar } from "../claves.ts";
import { esRechazoDeModelo } from "../modelos.ts";

export type Llamada = { function: { name: string; arguments: Record<string, unknown> } };
export type MensajeChat = { role: string; content: string; tool_calls?: Llamada[]; tool_name?: string };
export type Conexion = { tipo: "ollama" | "openai"; url: string; modelo: string; clave?: string; ca?: string };
export type Parte = { texto?: string; llamadas?: Llamada[]; error?: string; causa?: "modelo" | "sin_sesion" | "otro" };

/** La ruta de un servicio: para los compatibles con OpenAI, la dirección puede venir con o sin /v1. */
export function ruta(cx: Pick<Conexion, "tipo" | "url">, servicio: "chat" | "modelos"): URL {
  const base = cx.url.replace(/\/+$/, "");
  if (cx.tipo === "ollama") return new URL(`${base}${servicio === "chat" ? "/api/chat" : "/api/tags"}`);
  const v1 = /\/v1$/.test(base) ? base : `${base}/v1`;
  return new URL(`${v1}${servicio === "chat" ? "/chat/completions" : "/models"}`);
}

function cabeceras(cx: Conexion): Record<string, string> {
  return cx.clave ? { Authorization: `Bearer ${cx.clave}` } : {};
}

/** La charla en el formato de OpenAI: las llamadas llevan id y argumentos en texto, y cada resultado dice a qué
 *  llamada responde (en orden, como las devuelve el bucle). */
export function aOpenAI(mensajes: MensajeChat[]): unknown[] {
  const res: unknown[] = [];
  let pendientes: string[] = [];
  let n = 0;
  for (const m of mensajes) {
    if (m.role === "assistant" && m.tool_calls?.length) {
      pendientes = m.tool_calls.map(() => `llamada_${++n}`);
      res.push({ role: "assistant", content: m.content || null, tool_calls: m.tool_calls.map((t, i) => ({ id: pendientes[i], type: "function", function: { name: t.function.name, arguments: JSON.stringify(t.function.arguments ?? {}) } })) });
    } else if (m.role === "tool") {
      res.push({ role: "tool", tool_call_id: pendientes.shift() ?? `llamada_${++n}`, content: m.content });
    } else {
      res.push({ role: m.role, content: m.content });
    }
  }
  return res;
}

function causaDe(estado: number, texto: string): Parte["causa"] {
  if (estado === 401 || estado === 403) return "sin_sesion";
  if (esRechazoDeModelo(texto) || (estado === 404 && /model/i.test(texto))) return "modelo";
  return "otro";
}

function mensajeError(cuerpo: string): string {
  try {
    const j = JSON.parse(cuerpo) as { error?: string | { message?: string } };
    if (typeof j.error === "string") return j.error;
    if (j.error?.message) return j.error.message;
  } catch { /* no es JSON */ }
  return cuerpo;
}

async function* lineas(res: AsyncIterable<Buffer | string>): AsyncGenerator<string> {
  let resto = "";
  for await (const parte of res) {
    resto += parte.toString();
    const ls = resto.split("\n");
    resto = ls.pop() ?? "";
    for (const l of ls) if (l.trim()) yield l.trim();
  }
  if (resto.trim()) yield resto.trim();
}

/** Un turno de charla, con lo que va llegando: texto y, al final, las llamadas a herramientas completas. */
export async function* chatear(cx: Conexion, o: { mensajes: MensajeChat[]; herramientas?: unknown[]; señal: AbortSignal }): AsyncGenerator<Parte> {
  const cuerpo = cx.tipo === "ollama"
    ? { model: cx.modelo, stream: true, think: false, tools: o.herramientas, options: { num_ctx: 8192, temperature: 0 }, messages: o.mensajes }
    : { model: cx.modelo, stream: true, temperature: 0, ...(o.herramientas?.length ? { tools: o.herramientas } : {}), messages: aOpenAI(o.mensajes) };
  let res;
  try {
    res = await pedir(ruta(cx, "chat"), { metodo: "POST", cabeceras: cabeceras(cx), cuerpo: JSON.stringify(cuerpo), ca: cx.ca, señal: o.señal, tiempoMs: 300_000 });
  } catch (e) {
    if (o.señal.aborted) return;
    yield { error: `Servidor: ${limpiar(explicarError(e).texto, cx.clave)}`, causa: "otro" };
    return;
  }
  if (res.estado < 200 || res.estado >= 300) {
    const t = limpiar(mensajeError(await leerTodo(res.cuerpo, 20_000)), cx.clave);
    yield { error: `El servidor respondió ${res.estado}: ${t}`, causa: causaDe(res.estado, t) };
    return;
  }
  if (cx.tipo === "ollama") {
    for await (const l of lineas(res.cuerpo)) {
      let p: { error?: string; message?: { content?: string; tool_calls?: Llamada[] } };
      try { p = JSON.parse(l); } catch { continue; }
      if (p.error) { const t = limpiar(p.error, cx.clave); yield { error: `Servidor: ${t}`, causa: causaDe(0, t) }; return; }
      if (p.message?.content) yield { texto: p.message.content };
      if (p.message?.tool_calls?.length) yield { llamadas: p.message.tool_calls };
    }
    return;
  }
  // OpenAI: eventos "data: {...}" hasta "data: [DONE]"; las llamadas llegan en pedazos, por índice.
  const llamadas = new Map<number, { name: string; args: string }>();
  for await (const l of lineas(res.cuerpo)) {
    if (!l.startsWith("data:")) continue;
    const d = l.slice(5).trim();
    if (d === "[DONE]") break;
    let p: { error?: { message?: string }; choices?: Array<{ delta?: { content?: string | null; tool_calls?: Array<{ index?: number; function?: { name?: string; arguments?: string } }> } }> };
    try { p = JSON.parse(d); } catch { continue; }
    if (p.error) { const t = limpiar(p.error.message ?? "error", cx.clave); yield { error: `Servidor: ${t}`, causa: causaDe(0, t) }; return; }
    const delta = p.choices?.[0]?.delta;
    if (delta?.content) yield { texto: delta.content };
    for (const t of delta?.tool_calls ?? []) {
      const i = t.index ?? 0;
      const ll = llamadas.get(i) ?? { name: "", args: "" };
      if (t.function?.name) ll.name += t.function.name;
      if (t.function?.arguments) ll.args += t.function.arguments;
      llamadas.set(i, ll);
    }
  }
  if (llamadas.size) {
    yield {
      llamadas: [...llamadas.entries()].sort((a, b) => a[0] - b[0]).map(([, ll]) => {
        let args: Record<string, unknown> = {};
        try { args = ll.args ? JSON.parse(ll.args) : {}; } catch { args = {}; }
        return { function: { name: ll.name, arguments: args } };
      }),
    };
  }
}

/** Los modelos que da el servidor (/api/tags en Ollama, /v1/models en los compatibles). */
export async function listarModelos(cx: Omit<Conexion, "modelo">, tiempoMs = 10_000): Promise<{ ok: true; modelos: string[] } | { ok: false; falla: Falla; texto: string }> {
  let res;
  try {
    res = await pedir(ruta(cx, "modelos"), { cabeceras: cabeceras({ ...cx, modelo: "" }), ca: cx.ca, tiempoMs });
  } catch (e) {
    const x = explicarError(e);
    return { ok: false, falla: x.falla, texto: limpiar(x.texto, cx.clave) };
  }
  const cuerpo = await leerTodo(res.cuerpo, 2_000_000);
  if (res.estado === 401 || res.estado === 403) return { ok: false, falla: "clave", texto: cx.clave ? "El servidor rechazó la clave." : "El servidor pide una clave." };
  if (res.estado < 200 || res.estado >= 300) return { ok: false, falla: "otro", texto: `El servidor respondió ${res.estado}: ${limpiar(mensajeError(cuerpo), cx.clave).slice(0, 160)}` };
  try {
    const j = JSON.parse(cuerpo) as { models?: Array<{ name?: string }>; data?: Array<{ id?: string }> };
    const modelos = cx.tipo === "ollama" ? (j.models ?? []).map((m) => String(m.name ?? "")) : (j.data ?? []).map((m) => String(m.id ?? ""));
    return { ok: true, modelos: modelos.filter(Boolean).map((m) => m.replace(/:latest$/, "")).sort() };
  } catch {
    return { ok: false, falla: "otro", texto: cx.tipo === "ollama" ? "Eso no parece un Ollama (la lista de modelos no es la de Ollama)." : "Eso no parece un servidor compatible con OpenAI (/v1/models no respondió como se espera)." };
  }
}

/** "Probar" antes de guardar: conecta, lista modelos y hace un pedido mínimo. Dice en una línea qué falló. */
export async function probar(cx: Conexion): Promise<{ ok: boolean; modelos: string[]; falla?: Falla; texto: string }> {
  const l = await listarModelos(cx);
  if (!l.ok) return { ok: false, modelos: [], falla: l.falla, texto: l.texto };
  if (!cx.modelo) return { ok: true, modelos: l.modelos, texto: `Conecta. ${l.modelos.length ? `Tiene ${l.modelos.length} modelo${l.modelos.length === 1 ? "" : "s"}: elegí uno.` : "No dio la lista de modelos: escribí el nombre."}` };
  let texto = "";
  let error: Parte | null = null;
  const control = new AbortController();
  const reloj = setTimeout(() => control.abort(), 120_000);
  try {
    for await (const p of chatear(cx, { mensajes: [{ role: "user", content: "Respondé solo: ok" }], señal: control.signal })) {
      if (p.error) { error = p; break; }
      if (p.texto) texto += p.texto;
      if (texto.length > 40) { control.abort(); break; }
    }
  } finally { clearTimeout(reloj); }
  if (error) {
    const falla: Falla = error.causa === "modelo" ? "modelo" : error.causa === "sin_sesion" ? "clave" : "otro";
    return { ok: false, modelos: l.modelos, falla, texto: falla === "modelo" ? `El servidor no tiene el modelo «${cx.modelo}».` : falla === "clave" ? "El servidor rechazó la clave." : error.error ?? "falló" };
  }
  if (!texto.trim() && !control.signal.aborted) return { ok: false, modelos: l.modelos, falla: "modelo", texto: `El modelo «${cx.modelo}» no contestó.` };
  return { ok: true, modelos: l.modelos, texto: `Conecta y «${cx.modelo}» contesta.` };
}
