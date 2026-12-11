// Contrato del adaptador de motor (spec, sección 2): misma forma para los cuatro.
import type { ClasePaso } from "../herramientas.ts";
import type { Conexion } from "./transporte.ts";

export type EventoMotor =
  | { tipo: "sesion"; id: string }
  | { tipo: "paso_inicio"; id: string; herramienta: string; entrada: string; titulo: string; clase: ClasePaso }
  | { tipo: "paso_progreso"; id: string; linea: string }
  | { tipo: "paso_fin"; id: string; salida: string; ok: boolean; captura?: string }
  | { tipo: "texto"; texto: string }
  | { tipo: "aviso"; texto: string }
  | { tipo: "final"; texto: string }
  /** El modelo que el programa dice estar usando (Claude lo informa al empezar). */
  | { tipo: "modelo"; id: string }
  /** causa "modelo": el programa rechazó el modelo elegido (elegir-modelo, regla 6.3). */
  | { tipo: "error"; mensaje: string; causa?: "sin_sesion" | "sin_cupo" | "no_instalado" | "modelo" | "otro" };

export type EstadoMotor = {
  id: string;
  nombre: string;
  instalado: boolean;
  sesion: boolean;
  /** listo | sin_sesion | sin_cupo | no_instalado | etapa2 */
  estado: string;
  version?: string;
  detalle: string;
  /** Tiene inicio de sesión desde NexOS (sin terminal: sesiones-motor.ts). */
  login?: boolean;
  /** 0-100 mientras se baja el modelo de fábrica del Local (estado "bajando_modelo"). */
  avance?: number;
};

export type Ejecucion = {
  /** Lo que recibe el motor: el pedido, con el relevo y los punteros del cerebro delante si los hay (eco.ts). */
  texto: string;
  /** El id del pedido: los CLI lo reciben en NEXOS_PEDIDO y el gancho de frenos (nexos-freno) solo actúa con él. */
  idPedido?: string;
  /** El pedido tal como lo escribió o dijo la persona (para lo que se resuelve sin modelo). */
  pedido?: string;
  /** El agente del equipo que lo atiende (identidad del MCP "eco"): nexo, o el destinatario de un mensaje a2a. */
  agente?: string;
  /** La respuesta de otro agente a un mensaje de este (a2a): el Local la cuenta tal cual, sin pasar por el modelo. */
  respuestaDe?: { agente: string; texto: string };
  /** En un pedido de otro agente (a2a): quién lo mandó. Su respuesta le llega sola al terminar. */
  de?: string;
  sesion?: string;
  /** El modelo elegido para este motor ("" o nada: el predeterminado, no se le pasa ninguno). */
  modelo?: string;
  /** Solo para el servidor de una empresa: con quién habla el bucle de herramientas del Local. */
  conexion?: Conexion;
  emitir: (e: EventoMotor) => void;
  señal: AbortSignal;
  confirmar: (accion: string, detalle: string, opciones?: { si?: string; no?: string; nunca?: string; alNunca?: () => void; instalar?: string[]; soloNo?: boolean; alVencer?: (motivo?: "tiempo" | "otro_pedido") => void }) => Promise<boolean>;
  /** Antes de mouse, teclado o captura: la ventana del panel se achica (no tapa ni sale en la captura). */
  antesDePantalla?: () => Promise<void>;
};

export interface Motor {
  id: string;
  nombre: string;
  /** El servidor de una empresa: su dirección, para la línea de lugar ("Se procesa en el servidor de tu empresa"). */
  host?: string;
  estado(): Promise<EstadoMotor>;
  ejecutar(e: Ejecucion): Promise<void>;
}
