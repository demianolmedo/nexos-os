// Puntos de restauración y Deshacer (spec, sección 5). El trabajo de root lo hace nexos-snapshot vía sudo.
import { correr } from "./util.ts";
import { enCola } from "./cola-sistema.ts";

const AYUDANTE = "/run/current-system/sw/bin/nexos-snapshot";

function resultado(salida: string): Record<string, unknown> | null {
  const l = salida.split("\n").reverse().find((x) => x.startsWith("RESULTADO "));
  if (!l) return null;
  try { return JSON.parse(l.slice("RESULTADO ".length)); } catch { return null; }
}

export async function crearPunto(id: string): Promise<{ ok: boolean; error?: string; generacion?: number }> {
  const r = await correr("sudo", ["-n", AYUDANTE, "crear", id], { timeoutMs: 60_000 });
  const d = resultado(r.salida);
  if (!d) return { ok: false, error: (r.error || r.salida || `nexos-snapshot terminó con ${r.codigo}`).trim().slice(0, 500) };
  return { ok: Boolean(d.ok), error: d.error as string | undefined, generacion: d.generacion as number | undefined };
}

export type ResumenDeshacer = {
  ok: boolean;
  simulado: boolean;
  punto: string;
  error?: string;
  sistema: null | { generacion: number; apps_antes: string[]; apps_ahora: string[]; ok?: boolean };
  archivos: { borrar: number; recuperar: number; restaurar: number; ejemplos_borrar: string[]; ejemplos_recuperar: string[]; ejemplos_restaurar: string[] };
};

export async function deshacer(punto: string, simular: boolean, alLinea?: (l: string) => void): Promise<ResumenDeshacer> {
  const args = ["-n", AYUDANTE, "restaurar", punto];
  if (simular) args.push("--simular");
  // Deshacer de verdad cambia el sistema (nexos-apply volver): por la cola, como instalar y quitar. Simular no.
  const correrlo = () => correr("sudo", args, { timeoutMs: 30 * 60_000, alLinea });
  const r = simular ? await correrlo() : await enCola("deshacer", correrlo);
  const d = resultado(r.salida) as ResumenDeshacer | null;
  if (!d) {
    return {
      ok: false, simulado: simular, punto, sistema: null,
      error: (r.error || r.salida || `nexos-snapshot terminó con ${r.codigo}`).trim().slice(-800),
      archivos: { borrar: 0, recuperar: 0, restaurar: 0, ejemplos_borrar: [], ejemplos_recuperar: [], ejemplos_restaurar: [] },
    };
  }
  return d;
}

/** Texto corto para la confirmación de un clic. */
export function describir(r: ResumenDeshacer): string {
  if (!r.ok) return `No se puede deshacer: ${r.error ?? "error desconocido"}`;
  const partes: string[] = [];
  const quitar = (p: string) => (p.startsWith("eco/") ? p.replace(/^eco\/[^/]+\//, "memoria: ") : p.replace(/^[^/]+\//, "~/"));
  if (r.sistema) {
    const quitadas = r.sistema.apps_ahora.filter((a) => !r.sistema!.apps_antes.includes(a));
    const vuelven = r.sistema.apps_antes.filter((a) => !r.sistema!.apps_ahora.includes(a));
    if (quitadas.length) partes.push(`Se desinstala: ${quitadas.join(", ")}.`);
    if (vuelven.length) partes.push(`Se vuelve a instalar: ${vuelven.join(", ")}.`);
  }
  const a = r.archivos;
  if (a.borrar) partes.push(`Se borran ${a.borrar} archivo(s) nuevo(s): ${a.ejemplos_borrar.slice(0, 5).map(quitar).join(", ")}${a.borrar > 5 ? "..." : ""}.`);
  if (a.recuperar) partes.push(`Vuelven ${a.recuperar} archivo(s) borrado(s): ${a.ejemplos_recuperar.slice(0, 5).map(quitar).join(", ")}${a.recuperar > 5 ? "..." : ""}.`);
  if (a.restaurar) partes.push(`Se restauran ${a.restaurar} archivo(s) cambiado(s): ${a.ejemplos_restaurar.slice(0, 5).map(quitar).join(", ")}${a.restaurar > 5 ? "..." : ""}.`);
  return partes.length ? partes.join(" ") : "No hay cambios para revertir: el sistema y los archivos están como antes de ese pedido.";
}
