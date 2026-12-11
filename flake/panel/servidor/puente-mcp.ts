// El puente MCP de la jaula (jaula.ts): los servidores MCP del turno corren AFUERA, en el panel, y el motor encerrado los
// alcanza por un solo socket.
//
// Las herramientas de NexOS (nexos-mcp) manejan la pantalla, las apps, D-Bus y la puerta del núcleo; la memoria común
// (eco mcp) escribe en la raíz del núcleo como ese agente, con su política; los conectores tienen su propio aislamiento
// (capacidades.ts, comandoAislado). Nada de eso puede ir dentro de la jaula sin abrirle al agente lo que la jaula le cierra.
// Por eso el motor recibe, en vez de cada servidor, `nexos-mcp-puente <socket> <nombre>`, que pide ese servidor por el
// socket del turno; el panel lanza el de verdad (el mismo comando de siempre) y pasa los bytes. Solo abre los servidores de
// ese turno, con el entorno que puso el panel (ECO_AGENTE, NEXOS_AGENTE): el agente no elige ni el comando ni quién es.
//
// La carpeta del turno vive en $XDG_RUNTIME_DIR/nexos/jaulas/<id> (memoria, 0700) y se borra al terminar el turno, con
// los servidores que hayan quedado.
import net from "node:net";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { ServidorMcp } from "./capacidades.ts";

export type Puente = { dir: string; socket: string; cerrar(): void };

const MAX_PEDIDO = 512;
const TOPE_PEDIDO_MS = 5000;

const BIN = () => process.env.NEXOS_BIN ?? "/run/current-system/sw/bin";

/** Lo que recibe el motor encerrado: cada servidor por el puente (el socket como lo ve adentro). */
export function porElPuente(servidores: Record<string, ServidorMcp>, socketAdentro: string, puente = join(BIN(), "nexos-mcp-puente")): Record<string, ServidorMcp> {
  return Object.fromEntries(Object.keys(servidores).map((n) => [n, { command: puente, args: [socketAdentro, n], env: {} }]));
}

function parar(h: ChildProcess): void {
  if (!h.pid || h.exitCode !== null) return;
  try { process.kill(-h.pid, "SIGTERM"); } catch { try { h.kill("SIGTERM"); } catch { /* ya no estaba */ } }
  setTimeout(() => { try { process.kill(-h.pid!, 0); process.kill(-h.pid!, "SIGKILL"); } catch { /* terminó */ } }, 3000).unref();
}

/** Abre el puente del turno. `archivos`: lo que va en la carpeta del turno además del socket (la copia de ~/.claude.json,
 *  un archivo vacío), 0600. `env`: la base del entorno de los servidores (cada uno suma el suyo). */
export async function abrirPuente(servidores: Record<string, ServidorMcp>, o: { base: string; env?: NodeJS.ProcessEnv; archivos?: Record<string, string>; registro?: (t: string) => void }): Promise<Puente> {
  const dir = join(o.base, "jaulas", randomBytes(8).toString("hex"));
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  for (const [n, t] of Object.entries(o.archivos ?? {})) writeFileSync(join(dir, n), t, { mode: 0o600 });
  const socket = join(dir, "mcp.sock");
  const hijos = new Set<ChildProcess>();
  const conexiones = new Set<net.Socket>();
  const registro = o.registro ?? ((t: string) => console.error(t));

  const servidor = net.createServer((con) => {
    conexiones.add(con);
    let pedido = Buffer.alloc(0);
    let hijo: ChildProcess | null = null;
    const reloj = setTimeout(() => con.destroy(), TOPE_PEDIDO_MS);
    const alDato = (d: Buffer) => {
      pedido = Buffer.concat([pedido, d]);
      const fin = pedido.indexOf(10);
      if (fin < 0) { if (pedido.length > MAX_PEDIDO) con.destroy(); return; }
      con.off("data", alDato);
      clearTimeout(reloj);
      let nombre = "";
      try { nombre = String((JSON.parse(pedido.subarray(0, fin).toString("utf8")) as { servidor?: unknown }).servidor ?? ""); } catch { /* inválido */ }
      const s = Object.hasOwn(servidores, nombre) ? servidores[nombre] : undefined;
      if (!s) { registro(`puente MCP: pidieron «${nombre.slice(0, 40)}», que no es de este turno`); con.destroy(); return; }
      const h = spawn(s.command, s.args, { env: { ...process.env, ...o.env, ...s.env }, stdio: ["pipe", "pipe", "pipe"], detached: true });
      hijo = h;
      hijos.add(h);
      const resto = pedido.subarray(fin + 1);
      if (resto.length) h.stdin!.write(resto);
      con.pipe(h.stdin!);
      h.stdout!.pipe(con);
      // Lo que el servidor dice por su salida de error queda en el registro del panel (corto).
      let err = "";
      h.stderr!.on("data", (b: Buffer) => { if (err.length < 4000) err += b.toString(); });
      h.stdin!.on("error", () => { /* el servidor ya terminó */ });
      h.on("error", (e) => { registro(`puente MCP: no se pudo lanzar ${nombre}: ${String(e)}`); con.destroy(); });
      h.on("close", (c) => {
        hijos.delete(h);
        if (c && err.trim()) registro(`puente MCP: ${nombre} terminó con ${c}: ${err.trim().slice(-600)}`);
        con.end();
      });
    };
    con.on("data", alDato);
    con.on("error", () => { /* el motor cortó */ });
    con.on("close", () => {
      clearTimeout(reloj);
      conexiones.delete(con);
      if (hijo) parar(hijo);
    });
  });
  await new Promise<void>((ok, mal) => { servidor.once("error", mal); servidor.listen(socket, () => { servidor.off("error", mal); ok(); }); });
  chmodSync(socket, 0o600);
  let cerrado = false;
  return {
    dir,
    socket,
    cerrar() {
      if (cerrado) return;
      cerrado = true;
      servidor.close();
      for (const c of conexiones) c.destroy();
      for (const h of hijos) parar(h);
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* ya no estaba */ }
    },
  };
}
