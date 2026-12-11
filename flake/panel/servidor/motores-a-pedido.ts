// Motores a pedido (10-dic, formato acordado con la sesión 51 del núcleo): Claude Code y Codex no vienen en la base ni se
// bajan al instalar. Van en capacidades.json como tipo "motor" ("motor-claude", "motor-codex") y se bajan cuando la
// persona elige ese motor, por la puerta única de siempre: solicitud del núcleo (pide "dueño": un agente nunca pide un
// motor), tarjeta de la isla, orden y nexos-apply instalar con el paquete del motor (unstable.nix). Quitar, igual.
// Nunca van rutas, comandos ni claves al archivo.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Capacidad } from "./capacidades-nucleo.ts";

export type MotorAPedido = {
  id: "motor-claude" | "motor-codex";
  motor: "claude" | "codex";
  nombre: string;
  de: string;
  /** El paquete que escribe nexos-apply en apps.json (un camino dentro de pkgs: el overlay unstable de flake.nix). */
  paquete: string;
  binario: string;
  /** Medido el 10-dic en el equipo de prueba: Claude Code se baja de su fabricante (no se redistribuye) y Codex de la caché
   *  de NixOS con lo que no trae la base. */
  descarga_mb: number;
  disco_mb: number;
  puede: string;
};

export const MOTORES_A_PEDIDO: MotorAPedido[] = [
  { id: "motor-claude", motor: "claude", nombre: "Claude Code", de: "Anthropic", paquete: "unstable.claude-code", binario: "claude",
    descarga_mb: 384, disco_mb: 492, puede: "Motor de agentes con tu plan de Claude: trabaja en la PC con las herramientas de NexOS" },
  { id: "motor-codex", motor: "codex", nombre: "Codex", de: "OpenAI", paquete: "unstable.codex", binario: "codex",
    descarga_mb: 256, disco_mb: 1040, puede: "Motor de agentes con tu cuenta de ChatGPT: trabaja en la PC con las herramientas de NexOS" },
];

const BIN = () => process.env.NEXOS_BIN ?? "/run/current-system/sw/bin";

export function esMotor(id: string): boolean {
  return MOTORES_A_PEDIDO.some((m) => m.id === id);
}

export function motorDe(id: string): MotorAPedido | undefined {
  return MOTORES_A_PEDIDO.find((m) => m.id === id);
}

/** Los paquetes de los motores: en apps.json no son "paquetes sueltos" (no van como app sin revisar). */
export const PAQUETES_DE_MOTORES = new Set(MOTORES_A_PEDIDO.map((m) => m.paquete));

/** Lo que se sabe de un motor para su entrada: si su programa está en el sistema, si lo puso NexOS (apps.json) y lo que
 *  dijo su estado (la versión, o que no arranca). */
export type EstadoDelMotor = { instalado: boolean; version?: string; anda?: boolean };

/** El estado de cada motor, del último `--version` que miró el panel (motores/claude.ts y codex.ts guardan 20 s). Lo llena
 *  main.ts cada vez que pregunta por los motores; acá solo se lee (capacidades.json se arma sin esperar). */
const ultimo = new Map<string, EstadoDelMotor>();
/** true si cambió algo de lo que va al archivo (la versión, si está o si arranca): capacidades.json se reescribe. */
export function anotarEstadoMotor(motor: string, e: { instalado: boolean; version?: string; estado?: string }): boolean {
  const nuevo: EstadoDelMotor = { instalado: e.instalado, ...(e.version ? { version: e.version } : {}), anda: e.instalado && e.estado !== "error" };
  const antes = ultimo.get(motor);
  ultimo.set(motor, nuevo);
  return !antes || antes.instalado !== nuevo.instalado || antes.version !== nuevo.version || antes.anda !== nuevo.anda;
}

/** Las entradas de capacidades.json de los motores. Instalado por NexOS (su paquete en apps.json): se quita desde NexOS.
 *  En el sistema por otro lado (la base de un equipo viejo, el host de quien lo armó): "sistema", sin quitar. */
export function capacidadesDeMotores(apps: string[], o: { bin?: string; estado?: (motor: string) => EstadoDelMotor | undefined } = {}): Capacidad[] {
  const bin = o.bin ?? BIN();
  const estado = o.estado ?? ((m: string) => ultimo.get(m));
  return MOTORES_A_PEDIDO.map((m) => {
    const enSistema = existsSync(join(bin, m.binario));
    const deNexos = apps.includes(m.paquete);
    const e = estado(m.motor);
    const c: Capacidad = {
      id: m.id, tipo: "motor", motor: m.motor, nombre: m.nombre, de: m.de, nivel: "fabricante", puede: [m.puede],
      estado: !enSistema ? "disponible" : e && e.anda === false ? "con_problemas" : "prendida",
      fija: false, para: "todos", descarga_mb: m.descarga_mb, disco_mb: m.disco_mb,
    };
    const v = e?.version && /^[A-Za-z0-9][A-Za-z0-9._+~-]{0,29}$/.test(e.version) ? e.version : undefined;
    if (enSistema && v) c.version = v;
    if (enSistema) c.instalada_por = deNexos ? "nexos" : "sistema";
    if (enSistema && deNexos) c.se_quita = true;
    return c;
  });
}

/** apps.json del flake del sistema (lo que instaló NexOS), para saber si un motor lo puso NexOS. */
export function appsDelSistema(ruta = process.env.NEXOS_FLAKE_APPS ?? join(flakeDelSistema(), "apps.json")): string[] {
  try { const d = JSON.parse(readFileSync(ruta, "utf8")); return Array.isArray(d) ? d.map(String) : []; } catch { return []; }
}

function flakeDelSistema(): string {
  try { return String(JSON.parse(readFileSync(process.env.NEXOS_CONFIG ?? "/etc/nexos/config.json", "utf8")).flake ?? "/etc/nexos/flake"); } catch { return "/etc/nexos/flake"; }
}
