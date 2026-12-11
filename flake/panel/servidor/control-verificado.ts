// Qué apps maneja de verdad el control de apps (la herramienta `app`, por la accesibilidad del sistema, AT-SPI). En
// Capacidades solo se afirma lo VERIFICADO: una app sin prueba queda como "se puede abrir; manejarla por la pantalla, sin
// probar". Dos fuentes:
//   - las que NexOS probó en su equipo de prueba (la lista de abajo, con la fecha y cómo);
//   - las que este equipo manejó con éxito: cada clic, escritura, menú o elección que la herramienta `app` dio por HECHO
//     (comprueba que algo cambió) anota la app de la ventana activa en ~/.local/state/nexos/control-verificado.json.
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { rutas } from "./config.ts";

/** Probadas por NexOS: id del inventario (.desktop) → fecha y cómo. Solo con una prueba de verdad en el equipo. */
export const PROBADAS_EN_NEXOS: Record<string, { fecha: string; como: string }> = {
  "org.xfce.mousepad": { fecha: "2026-12-10", como: "menú Editar > Seleccionar todo, en el equipo de prueba" },
};

export type Verificada = { fecha: string; fuente: "nexos" | "este_equipo" };
type App = { id: string; exec: string };

const archivo = () => join(rutas.estado, "control-verificado.json");

function leerAnotadas(): Record<string, string> {
  try {
    const d = JSON.parse(readFileSync(archivo(), "utf8")) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(d).filter(([k, v]) => /^[\w.+-]{1,120}$/.test(k) && typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v))) as Record<string, string>;
  } catch { return {}; }
}

/** Las verificadas, por id del inventario: lo probado por NexOS y lo que este equipo manejó (la fecha más nueva manda). */
export function verificadas(): Record<string, Verificada> {
  const res: Record<string, Verificada> = {};
  for (const [id, p] of Object.entries(PROBADAS_EN_NEXOS)) res[id] = { fecha: p.fecha, fuente: "nexos" };
  for (const [id, fecha] of Object.entries(leerAnotadas())) if (!res[id] || fecha > res[id].fecha) res[id] = { fecha, fuente: "este_equipo" };
  return res;
}

/** La app del inventario de una ventana, por su clase (WM_CLASS "mousepad.Mousepad"): el ejecutable o el id. */
export function appDeClase(clase: string, apps: App[]): App | undefined {
  const partes = clase.toLowerCase().split(/[.\s]+/).filter(Boolean);
  if (!partes.length) return undefined;
  const bin = (a: App) => (a.exec.trim().split(/\s+/).find((p) => !/^[A-Z_][A-Z0-9_]*=/.test(p)) ?? "").split("/").pop()!.toLowerCase();
  // Primero el id exacto, después el final del id ("org.xfce.mousepad"), y por último el ejecutable: de las que lo
  // comparten (Thunar y "Cambio de nombre en masa", que es thunar --bulk-rename) gana la que no le agrega opciones.
  const puntaje = (a: App) => {
    const id = a.id.toLowerCase();
    if (partes.includes(id)) return 4;
    if (partes.includes(id.split(".").pop()!)) return 3;
    if (!partes.includes(bin(a))) return 0;
    return /\s--?\w/.test(a.exec.replace(/%\w/g, "")) ? 1 : 2;
  };
  let mejor: App | undefined, max = 0;
  for (const a of apps) { const p = puntaje(a); if (p > max) { mejor = a; max = p; } }
  return mejor;
}

function inventario(): App[] {
  try { return (JSON.parse(readFileSync(rutas.inventarioJson, "utf8")) as { apps?: App[] }).apps ?? []; } catch { return []; }
}

/** Anota que este equipo manejó la app de esa ventana (con la fecha de hoy). Las del panel (la isla) no cuentan. */
export function anotarManejada(clase: string, apps: App[] = inventario(), hoy = new Date()): string | null {
  if (!clase || /nexos-(isla|panel|ventana)|__abrir/i.test(clase)) return null;
  const app = appDeClase(clase, apps);
  if (!app) return null;
  const fecha = hoy.toISOString().slice(0, 10);
  const d = leerAnotadas();
  if (d[app.id] === fecha) return app.id;
  d[app.id] = fecha;
  try {
    mkdirSync(rutas.estado, { recursive: true });
    writeFileSync(archivo() + ".tmp", JSON.stringify(d, null, 1) + "\n");
    renameSync(archivo() + ".tmp", archivo());
  } catch { return null; }
  return app.id;
}
