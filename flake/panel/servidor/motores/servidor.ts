// Motor "Servidor de mi empresa" (docs/elegir-modelo-spec.md, 4.6): el bucle de herramientas del Local contra el
// servidor de una empresa (Ollama o compatible con OpenAI). Las herramientas corren en ESTE equipo; al servidor va lo
// mismo que a un motor de la nube (sección 7). Nunca entra en el cambio automático de motor.
import type { Motor, EstadoMotor, Ejecucion } from "./tipos.ts";
import { local } from "./local.ts";
import { listarModelos } from "./transporte.ts";
import type { Claves } from "../claves.ts";

export type Servidor = {
  /** srv-<nombre>: también es el id del motor. */
  id: string;
  nombre: string;
  tipo: "ollama" | "openai";
  url: string;
  modelo: string;
  /** Si tiene clave guardada (la clave nunca está acá). */
  clave: boolean;
  /** El certificado propio de la empresa (PEM), si hace falta. Es público: no es un secreto. */
  ca?: string;
  /** La tarjeta de "lo que sale del equipo" ya se mostró (una vez, sección 7). */
  tarjetaVista?: boolean;
  /** Lo dejó preparado la organización en el flake (nexos.servidores). */
  preparado?: boolean;
};

export function idServidor(nombre: string): string {
  const s = nombre.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30);
  return `srv-${s || "empresa"}`;
}

export function hostDe(url: string): string {
  try { return new URL(url).host; } catch { return url; }
}

export function motorServidor(s: Servidor, claves: Claves): Motor {
  let cache: { t: number; e: EstadoMotor } | null = null;
  const clave = async (): Promise<string | undefined> => (s.clave ? claves.leer(s.id) : undefined);
  const m: Motor = {
    id: s.id,
    nombre: s.nombre,
    host: hostDe(s.url),

    async estado() {
      if (cache && Date.now() - cache.t < 20_000) return cache.e;
      const base = { id: s.id, nombre: s.nombre, version: s.tipo === "ollama" ? "Ollama" : "compatible con OpenAI" };
      let k: string | undefined;
      try { k = await clave(); } catch {
        const e: EstadoMotor = { ...base, instalado: true, sesion: false, estado: "sin_sesion", detalle: "No se pudo leer la clave guardada: escribila de nuevo en el servidor." };
        cache = { t: Date.now(), e };
        return e;
      }
      const l = await listarModelos({ tipo: s.tipo, url: s.url, clave: k, ca: s.ca }, 5000);
      const e: EstadoMotor = l.ok
        ? { ...base, instalado: true, sesion: true, estado: "listo", detalle: `Listo: ${s.modelo} en ${hostDe(s.url)}.` }
        : l.falla === "clave"
          ? { ...base, instalado: true, sesion: false, estado: "sin_sesion", detalle: l.texto }
          : { ...base, instalado: false, sesion: false, estado: "no_responde", detalle: l.texto };
      cache = { t: Date.now(), e };
      return e;
    },

    async ejecutar(ej: Ejecucion) {
      let k: string | undefined;
      try { k = await clave(); } catch (e) {
        ej.emitir({ tipo: "error", mensaje: `No se pudo leer la clave del servidor: ${String((e as Error).message)}`, causa: "sin_sesion" });
        return;
      }
      await local.ejecutar({ ...ej, conexion: { tipo: s.tipo, url: s.url, modelo: ej.modelo || s.modelo, clave: k, ca: s.ca } });
      cache = null;
    },
  };
  return m;
}
