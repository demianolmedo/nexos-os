// Utilidades: correr procesos, cortar textos, ids.
import { spawn } from "node:child_process";
import type { ChildProcess, SpawnOptions } from "node:child_process";

export type Resultado = { codigo: number; salida: string; error: string; cortado: boolean };

/** Corre un comando y espera a que termine (por 'exit', no 'close': un hijo en segundo plano no lo traba). */
export function correr(
  cmd: string,
  args: string[],
  opciones: { timeoutMs?: number; entrada?: string | Buffer; env?: NodeJS.ProcessEnv; cwd?: string; señal?: AbortSignal; alLinea?: (l: string) => void } = {},
): Promise<Resultado> {
  return new Promise((resolver) => {
    let salida = "";
    let error = "";
    let cortado = false;
    let terminado = false;
    let resto = "";
    let hijo: ChildProcess;
    try {
      hijo = spawn(cmd, args, {
        cwd: opciones.cwd,
        env: opciones.env ?? process.env,
        stdio: ["pipe", "pipe", "pipe"],
        detached: true,
      });
    } catch (e) {
      resolver({ codigo: 127, salida: "", error: String(e), cortado: false });
      return;
    }
    let cerrado = false;
    let alCerrar: (() => void) | null = null;
    const fin = (codigo: number) => {
      if (terminado) return;
      terminado = true;
      clearTimeout(reloj);
      opciones.señal?.removeEventListener("abort", abortar);
      // Esperar a que se vacíen los tubos ('close'), pero no más de 2 s: un hijo en segundo plano puede dejarlos abiertos.
      const entregar = () => resolver({ codigo, salida, error, cortado });
      if (cerrado) { entregar(); return; }
      const tope = setTimeout(entregar, 2000);
      alCerrar = () => { clearTimeout(tope); entregar(); };
    };
    const matar = () => {
      try { if (hijo.pid) process.kill(-hijo.pid, "SIGINT"); } catch { /* ya terminó */ }
      setTimeout(() => { try { if (hijo.pid) process.kill(-hijo.pid, "SIGKILL"); } catch { /* ya terminó */ } }, 3000).unref();
    };
    const abortar = () => { cortado = true; matar(); };
    const reloj = setTimeout(() => { cortado = true; matar(); }, opciones.timeoutMs ?? 120_000);
    opciones.señal?.addEventListener("abort", abortar, { once: true });
    hijo.stdout?.on("data", (d: Buffer) => {
      const t = d.toString();
      if (salida.length < 2_000_000) salida += t;
      if (opciones.alLinea) {
        resto += t;
        const lineas = resto.split("\n");
        resto = lineas.pop() ?? "";
        for (const l of lineas) opciones.alLinea(l);
      }
    });
    hijo.stderr?.on("data", (d: Buffer) => { if (error.length < 500_000) error += d.toString(); });
    hijo.on("error", (e) => { error += String(e); fin(127); });
    hijo.on("exit", (c, s) => fin(c ?? (s ? 128 : 1)));
    hijo.on("close", () => { cerrado = true; alCerrar?.(); });
    if (opciones.entrada !== undefined) hijo.stdin?.end(opciones.entrada);
    else hijo.stdin?.end();
  });
}

/** Lanza un proceso que escribe JSON por línea y entrega cada objeto. Devuelve el hijo para pararlo. */
export function lanzarJsonl(
  cmd: string,
  args: string[],
  opciones: SpawnOptions,
  alObjeto: (o: Record<string, unknown>) => void,
  alTexto: (t: string) => void,
): { hijo: ChildProcess; terminado: Promise<{ codigo: number; stderr: string }> } {
  const hijo = spawn(cmd, args, { ...opciones, stdio: ["ignore", "pipe", "pipe"], detached: true });
  let resto = "";
  let stderr = "";
  hijo.stdout?.on("data", (d: Buffer) => {
    resto += d.toString();
    const lineas = resto.split("\n");
    resto = lineas.pop() ?? "";
    for (const l of lineas) {
      const s = l.trim();
      if (!s) continue;
      try { alObjeto(JSON.parse(s)); } catch { alTexto(s); }
    }
  });
  hijo.stderr?.on("data", (d: Buffer) => { if (stderr.length < 200_000) stderr += d.toString(); });
  const terminado = new Promise<{ codigo: number; stderr: string }>((resolver) => {
    hijo.on("error", (e) => resolver({ codigo: 127, stderr: stderr + String(e) }));
    hijo.on("close", (c, s) => {
      if (resto.trim()) { try { alObjeto(JSON.parse(resto.trim())); } catch { alTexto(resto.trim()); } }
      resolver({ codigo: c ?? (s ? 130 : 1), stderr });
    });
  });
  return { hijo, terminado };
}

/** Parar: SIGINT al grupo de procesos y SIGKILL a los 3 s (spec, contrato del adaptador). */
export function pararGrupo(hijo: ChildProcess | null | undefined): void {
  if (!hijo?.pid || hijo.exitCode !== null) return;
  const pid = hijo.pid;
  try { process.kill(-pid, "SIGINT"); } catch { /* ya terminó */ }
  setTimeout(() => {
    try { process.kill(-pid, 0); process.kill(-pid, "SIGKILL"); } catch { /* ya terminó */ }
  }, 3000).unref();
}

export function cortar(texto: string, max = 4000): string {
  if (texto.length <= max) return texto;
  const mitad = Math.floor(max / 2);
  return `${texto.slice(0, mitad)}\n[... ${texto.length - max} caracteres cortados ...]\n${texto.slice(-mitad)}`;
}

export function idPedido(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  const azar = Math.random().toString(36).slice(2, 6);
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${azar}`;
}

/** Sin tildes ni mayúsculas, para buscar. */
export function normalizar(t: string): string {
  return t.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export function esperar(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
