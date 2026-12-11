// Modo de prueba de los bancos (revisión 2 de la auditoría; revisión 3: se arma firmado). Con
// nexos.pruebas.claveVentanaEnArchivo prendida (solo el equipo de prueba; un check del flake falla si está prendida en la
// base pública o en la ISO), la clave de la ventana queda en un archivo 600 para que un banco conteste tarjetas y cambie
// ajustes como la persona. Lo arma:
//   - la persona desde la isla:      POST /api/prueba/armar            (clave de la ventana)
//   - un pedido firmado desde la Mac: POST /api/interno/prueba/clave    {firma} (clave interna + firma)
// La firma es de ssh (ssh-keygen -Y sign, espacio "nexos-prueba") con una llave de /etc/nexos/firmantes, la misma
// lista de nexos.flakeFirmantes que usa `nexos-apply traer`; la llave privada vive en la Mac, no en el equipo. Sin firma
// válida, ningún programa del equipo lo puede prender (revisión 3, 2.1). La arma publicar/prueba-firmada.py.
//
//   POST /api/interno/prueba/terminar  (clave interna) lo borra en el acto (apagar es lo que protege)
//
// Vence a los 30 minutos (o antes, si la firma vence antes). Mientras existe, la isla dice "Modo de prueba".
// La carpeta cae dentro de lo que el freno de comandos ya trata como la clave del panel (control.ts).
import { mkdirSync, writeFileSync, rmSync, existsSync, chmodSync, mkdtempSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";

export const TOPE_PRUEBA_MS = 30 * 60_000;
export const AVISO_PRUEBA = "Modo de prueba: la clave de la ventana está en un archivo";
export const ESPACIO_FIRMA = "nexos-prueba";
/** Una firma no puede pedir más que esto hacia adelante (aunque la llave sea de confianza): 35 minutos. */
const TOPE_FIRMA_S = 35 * 60;

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const deB64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

/** Lo firmado: qué, para qué equipo y hasta cuándo. Se firma el texto en base64url tal cual (sin ambigüedad). */
export function cargaDeFirma(host: string, venceS: number): string {
  return b64url(JSON.stringify({ v: 1, que: "modo-prueba", host, vence: venceS }));
}

function correrConEntrada(cmd: string, args: string[], entrada: string, topeMs = 10_000): Promise<{ codigo: number; salida: string }> {
  return new Promise((ok) => {
    let salida = "";
    let h;
    try { h = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] }); } catch (e) { ok({ codigo: -1, salida: String(e) }); return; }
    const reloj = setTimeout(() => h.kill("SIGKILL"), topeMs);
    h.stdout.on("data", (d) => { salida += d; });
    h.stderr.on("data", (d) => { salida += d; });
    h.on("error", (e) => { clearTimeout(reloj); ok({ codigo: -1, salida: String(e) }); });
    h.on("close", (c) => { clearTimeout(reloj); ok({ codigo: c ?? -1, salida }); });
    h.stdin.end(entrada);
  });
}

/** Comprueba un pedido firmado: "<carga>.<firma>". Devuelve hasta cuándo vale (ms) o el motivo del rechazo. */
export async function verificarFirma(token: string, o: { firmantes: string; sshKeygen: string; host: string; ahora?: () => number }): Promise<{ ok: true; venceMs: number } | { ok: false; error: string }> {
  const ahora = (o.ahora ?? Date.now)();
  const [carga, firma, ...resto] = String(token ?? "").trim().split(".");
  if (!carga || !firma || resto.length) return { ok: false, error: "falta el pedido firmado desde la Mac (publicar/prueba-firmada.py)" };
  if (!existsSync(o.firmantes)) return { ok: false, error: `no hay firmantes en este equipo (${o.firmantes}, nexos.flakeFirmantes)` };
  let datos: { v?: number; que?: string; host?: string; vence?: number };
  try { datos = JSON.parse(deB64url(carga).toString("utf8")); } catch { return { ok: false, error: "el pedido firmado no se puede leer" }; }
  const dir = mkdtempSync(join(tmpdir(), "nexos-firma-"));
  try {
    const archivo = join(dir, "firma");
    writeFileSync(archivo, deB64url(firma), { mode: 0o600 });
    const r = await correrConEntrada(o.sshKeygen, ["-Y", "verify", "-f", o.firmantes, "-I", "nexos", "-n", ESPACIO_FIRMA, "-s", archivo], carga);
    if (r.codigo !== 0) return { ok: false, error: "la firma no es de una llave de los firmantes" };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  // Recién con la firma buena se mira lo firmado.
  if (datos.v !== 1 || datos.que !== "modo-prueba") return { ok: false, error: "el pedido firmado no es para el modo de prueba" };
  if (datos.host !== o.host) return { ok: false, error: `el pedido firmado es para otro equipo (${String(datos.host)})` };
  const vence = Number(datos.vence) * 1000;
  if (!Number.isFinite(vence) || vence <= ahora) return { ok: false, error: "el pedido firmado ya venció" };
  if (vence - ahora > TOPE_FIRMA_S * 1000) return { ok: false, error: "el pedido firmado pide más de 35 minutos" };
  return { ok: true, venceMs: vence };
}

export function crearModoPrueba(o: {
  prendido: boolean; carpeta: string; clave: () => string; avisar: (activo: boolean) => void; topeMs?: number;
  firmantes?: string; sshKeygen?: string; host?: string; ahora?: () => number;
}) {
  const archivo = join(o.carpeta, "clave-ventana");
  const tope = o.topeMs ?? TOPE_PRUEBA_MS;
  const ahora = o.ahora ?? Date.now;
  let reloj: ReturnType<typeof setTimeout> | null = null;
  let vence = 0;
  const escribir = () => {
    mkdirSync(o.carpeta, { recursive: true, mode: 0o700 });
    chmodSync(o.carpeta, 0o700);
    writeFileSync(archivo, o.clave() + "\n", { mode: 0o600 });
    chmodSync(archivo, 0o600);
  };
  const terminar = (): { ok: boolean } => {
    if (reloj) clearTimeout(reloj);
    reloj = null;
    vence = 0;
    const habia = existsSync(archivo);
    rmSync(archivo, { force: true });
    if (habia) o.avisar(false);
    return { ok: true };
  };
  const armar = (hasta: number) => {
    escribir();
    if (reloj) clearTimeout(reloj);
    vence = hasta;
    reloj = setTimeout(terminar, Math.max(0, hasta - ahora()));
    reloj.unref?.();
    o.avisar(true);
    return { ok: true, archivo, vence };
  };
  // Uno que quedó de un arranque anterior tiene una clave vieja: se borra al empezar.
  rmSync(archivo, { force: true });
  return {
    archivo,
    disponible: o.prendido,
    activo: (): boolean => vence > 0 && existsSync(archivo),
    /** La persona lo arma desde la isla (la ruta ya exige la clave de la ventana). */
    armarDesdeLaVentana(): { ok: boolean; archivo?: string; vence?: number; error?: string } {
      if (!o.prendido) return { ok: false, error: "el modo de prueba está apagado (nexos.pruebas.claveVentanaEnArchivo)" };
      return armar(ahora() + tope);
    },
    /** Un banco lo arma con un pedido firmado desde la Mac. Sin firma válida, no. */
    async pedir(firma: string): Promise<{ ok: boolean; archivo?: string; vence?: number; error?: string }> {
      if (!o.prendido) return { ok: false, error: "el modo de prueba está apagado (nexos.pruebas.claveVentanaEnArchivo)" };
      const v = await verificarFirma(firma, { firmantes: o.firmantes ?? "/etc/nexos/firmantes", sshKeygen: o.sshKeygen ?? "ssh-keygen", host: o.host ?? "", ahora });
      if (!v.ok) return { ok: false, error: v.error };
      return armar(Math.min(v.venceMs, ahora() + tope));
    },
    terminar,
    /** Después de una alarma la clave de la ventana cambió: si el archivo estaba, se reescribe con la nueva. */
    renovar(): void { if (vence > 0 && existsSync(archivo)) escribir(); },
  };
}
