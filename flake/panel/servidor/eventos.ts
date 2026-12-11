// Bus de eventos para la ventana (SSE en GET /api/eventos) y para los flujos de POST /api/ask.
import type { ServerResponse } from "node:http";

export type Evento = { tipo: string; [k: string]: unknown };
type Oyente = (e: Evento) => void;

const clientes = new Set<ServerResponse>();
const oyentes = new Set<Oyente>();
let secuencia = 0;

export function emitir(e: Evento): void {
  const datos = JSON.stringify({ ...e, seq: ++secuencia });
  for (const c of clientes) c.write(`event: ${e.tipo}\ndata: ${datos}\n\n`);
  for (const o of oyentes) { try { o(e); } catch { /* oyente roto */ } }
}

export function suscribirSse(res: ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(`retry: 2000\n\n`);
  clientes.add(res);
  res.on("close", () => clientes.delete(res));
}

export function oir(o: Oyente): () => void {
  oyentes.add(o);
  return () => oyentes.delete(o);
}

/** Corta todos los flujos abiertos: después de cambiar la clave de lectura, uno abierto con la vieja no sigue oyendo. */
export function cortarSse(): void {
  for (const c of clientes) c.end();
  clientes.clear();
}

export function hayVentanaConectada(): boolean {
  return clientes.size > 0;
}

setInterval(() => {
  for (const c of clientes) c.write(`: latido\n\n`);
}, 20_000).unref();
