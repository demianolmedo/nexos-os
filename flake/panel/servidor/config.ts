// Configuración y rutas del panel. Lee /etc/nexos/config.json (lo escribe panel.nix).
import { readFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

type ConfigSistema = {
  usuario: string;
  flake: string;
  host: string;
  modeloLocal: string;
  ollama: string;
  hilosLocal: number;
  microfono: string;
  microfonoDispositivo: string;
  microfonoEntrada: string;
  puerto: number;
  whisperModelo: string;
  /** nexos.pruebas.claveVentanaEnArchivo: solo el equipo de prueba (prueba.ts). */
  pruebaClaveVentana?: boolean;
  /** Llaves que firman (allowed_signers de ssh; nexos.flakeFirmantes) y el ssh-keygen que las comprueba. */
  firmantes?: string;
  sshKeygen?: string;
  /** Servidores de la empresa que dejó preparados la organización (nexos.servidores; la clave nunca va acá). */
  servidores?: Array<{ nombre: string; tipo: "ollama" | "openai"; url: string; modelo: string }>;
};

function leerConfig(): ConfigSistema {
  const defecto: ConfigSistema = {
    usuario: process.env.USER ?? "usuario",
    flake: join(homedir(), "nexos/flake"),
    host: "nexos-vbox",
    modeloLocal: "qwen3.5:4b",
    ollama: "http://127.0.0.1:11434",
    hilosLocal: 3,
    microfono: "navegador",
    microfonoDispositivo: "plughw:0,0",
    microfonoEntrada: "",
    puerto: 8765,
    whisperModelo: "ggml-small-q5_1.bin",
  };
  try {
    return { ...defecto, ...JSON.parse(readFileSync(process.env.NEXOS_CONFIG ?? "/etc/nexos/config.json", "utf8")) };
  } catch {
    return defecto;
  }
}

export const sistema = leerConfig();
const HOME = homedir();
const RUNTIME = process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid?.() ?? 1000}`;

export const rutas = {
  home: HOME,
  codigo: dirname(dirname(fileURLToPath(import.meta.url))),
  ui: join(dirname(dirname(fileURLToPath(import.meta.url))), "ui"),
  estado: process.env.NEXOS_ESTADO ?? join(HOME, ".local/state/nexos"),
  datos: join(HOME, ".local/share/nexos"),
  runtime: join(RUNTIME, "nexos"),
  get token() { return join(this.runtime, "token"); },
  get audit() { return process.env.NEXOS_AUDIT ?? join(this.estado, "audit"); },
  get agente() { return join(this.datos, "agente"); },
  get inventarioMd() { return join(this.datos, "inventario.md"); },
  get inventarioJson() { return join(this.datos, "inventario.json"); },
  get whisper() { return join(this.datos, "whisper", sistema.whisperModelo); },
  get capturas() { return join(HOME, "Pictures", "Capturas"); },
  get ventanaPerfil() { return join(this.datos, "ventana"); },
  get ajustes() { return join(this.estado, "ajustes.json"); },
  instrucciones: process.env.NEXOS_INSTRUCCIONES ?? "/etc/nexos/AGENTS.md",
};

export const PUERTO = Number(process.env.NEXOS_PUERTO ?? sistema.puerto);
// Ollama del motor Local: se configura en el flake (nexos.ollamaUrl -> /etc/nexos/config.json), no en el código.
export const OLLAMA = (process.env.OLLAMA_URL ?? sistema.ollama).replace(/\/+$/, "");
/** Si Ollama corre en esta máquina, se le limitan los hilos para que el escritorio siga fluido. */
export const OLLAMA_EN_ESTA_MAQUINA = /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(OLLAMA);

export function asegurarDirs(): void {
  for (const d of [rutas.estado, rutas.audit, rutas.datos, rutas.runtime, rutas.agente]) {
    mkdirSync(d, { recursive: true, mode: 0o700 });
  }
}
