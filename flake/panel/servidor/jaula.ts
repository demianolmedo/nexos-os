// La jaula de los motores (auditoría final, A3; decisión del 10-dic, antes de compartir la imagen): Claude, Codex y la terminal del
// Local corren dentro de bubblewrap. Es la misma persona del sistema, pero el agente no ve lo que no necesita. Así lo
// hacen Claude Code, Codex y Gemini con sus propias terminales.
//
// Los frenos (zonas.ts) leen el texto de la orden y no ven lo que arma un intérprete, ni una ruta que se lee de un
// archivo. La jaula sí cierra eso, porque adentro esas cosas no existen:
//  - no se ven la llave del dueño (credenciales/), la bitácora (panel/maquina, cerebro/sistema/maquina), el registro del
//    núcleo (registro/, con las solicitudes), las conversaciones, las sesiones de las cuentas del núcleo, su configuración
//    ni su respaldo; tampoco el socket de aprobaciones, la clave interna del panel ni los buses (D-Bus de la sesión y del
//    sistema, systemd de la persona). Los sockets abstractos (X11, ICE) los corta Landlock (nexos-candado);
//  - compartido/ y panel/ son de solo lectura, y lo mismo el resto del sistema. Se escribe solo en el cerebro, en las
//    carpetas de la persona, en la sesión del motor y en /tmp, que es propio de cada jaula;
//  - la casa adentro está vacía. Se monta la sesión del motor (~/.claude o ~/.codex), las carpetas de la persona (todo lo
//    que no empieza con punto) y, de solo lectura, lo que el motor lee (skills, inventario, user-dirs, git). Los archivos
//    que se ejecutan solos afuera (.bashrc, autostart, unidades de systemd, ganchos de Claude, MCP de ~/.claude.json, la
//    configuración de Codex) no se pueden escribir desde adentro;
//  - sudo y los ayudantes de administrador no funcionan adentro (no_new_privs). Instalar va por la herramienta, que corre
//    en el panel y pasa por la puerta del núcleo con su tarjeta;
//  - otros procesos no se ven (PID propio): el agente no puede matar al panel ni al vigía.
//
// Lo que el motor necesita del sistema y no puede ir adentro corre AFUERA, en el panel: las herramientas de NexOS (MCP
// "nexos"), la memoria común (MCP "eco") y los conectores. El motor los alcanza por un solo socket por turno, el puente
// MCP (puente-mcp.ts), que abre solo los servidores de ese turno.
import { existsSync, lstatSync, readdirSync, readlinkSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { homedir, userInfo } from "node:os";
import { rutas } from "./config.ts";

/** La raíz del núcleo de esta persona (la misma cuenta que eco.ts; sin importarlo: eco.ts y maquina.ts se importan entre sí). */
const RAIZ = () => process.env.ECO_RAIZ ?? `/var/lib/nexos/eco/${userInfo().username}`;

export type MotorJaula = "claude" | "codex" | "local";
type Tipo = "dir" | "archivo" | "enlace" | "otro" | null;

/** Lo que la jaula le pregunta al disco (en las pruebas, un disco de mentira). */
export type Mundo = {
  casa: string;
  raiz: string;
  /** $XDG_RUNTIME_DIR de la persona (/run/user/<uid>). */
  runtime: string;
  tipo: (p: string) => Tipo;
  enlace: (p: string) => string;
  listar: (d: string) => string[];
};

export function mundoReal(casa = homedir(), raiz = RAIZ()): Mundo {
  return {
    casa,
    raiz: raiz.replace(/\/+$/, ""),
    runtime: (process.env.XDG_RUNTIME_DIR || `/run/user/${process.getuid?.() ?? 1000}`).replace(/\/+$/, ""),
    tipo(p) {
      try {
        const s = lstatSync(p);
        return s.isSymbolicLink() ? "enlace" : s.isDirectory() ? "dir" : s.isFile() ? "archivo" : "otro";
      } catch { return null; }
    },
    enlace: (p) => readlinkSync(p),
    listar(d) { try { return readdirSync(d); } catch { return []; } },
  };
}

/** Lo que la raíz del núcleo deja ver adentro (todo lo demás no existe en la jaula). El cerebro, para escribir; lo demás,
 *  de solo lectura: las instrucciones de cada agente, sus memorias (claude/projects), lo que el núcleo comparte con el
 *  panel (compartido/) y lo que el panel escribe para el núcleo (panel/). */
const RAIZ_VISIBLE = ["agentes", "claude", "compartido", "panel"];
/** Dentro de lo visible, lo que tampoco se ve: la bitácora y el diario de la máquina (solo Nexo, por que_paso). */
const RAIZ_OCULTA_ADENTRO = ["panel/maquina", "cerebro/sistema/maquina"];

/** De ~/.claude, lo que se ejecuta solo afuera si se escribe (ganchos, complementos): de solo lectura. */
const CLAUDE_FIJO = ["settings.json", "settings.local.json", "plugins", "hooks", "commands", "agents", "output-styles"];
/** De la casa, lo que el motor lee y no escribe. */
const CASA_LECTURA = [".agents", ".config/user-dirs.dirs", ".config/user-dirs.locale", ".gitconfig", ".config/git", ".local/state/nix",
  ".local/share/nexos/inventario.md", ".local/share/nexos/inventario.json"];

export type PedidoJaula = {
  motor: MotorJaula;
  /** La carpeta de trabajo del motor (de solo lectura: las instrucciones, los MCP y las skills del turno las escribe el
   *  panel; un agente que las cambia se metería en el turno de otro). Sin ella (el Local), la casa. */
  cwd?: string;
  /** El archivo con la clave de los motores (la ven adentro como $XDG_RUNTIME_DIR/nexos/token). */
  tokenMotor: string;
  /** La carpeta del turno, afuera y en memoria: el socket del puente MCP y la copia de ~/.claude.json. */
  turno?: string;
  /** El ayudante que prende Landlock adentro antes de lanzar el motor (sockets abstractos y señales). */
  candado?: string;
};

/** Dónde ve el motor el puente MCP adentro. */
export function socketAdentro(m: Pick<Mundo, "runtime">): string {
  return join(m.runtime, "nexos", "jaula", "mcp.sock");
}

/** Los argumentos de bwrap, hasta el "--" incluido. El orden importa: lo que va después se monta encima. */
export function argsJaula(p: PedidoJaula, m: Mundo = mundoReal()): string[] {
  const a: string[] = [
    // La jaula muere con el panel; usuario, IPC, PID y nombre propios. Sin un usuario anidado adentro (otra jaula no sirve
    // para salir, pero tampoco hace falta). La red se comparte: los motores de la nube la necesitan.
    "--die-with-parent", "--unshare-user", "--disable-userns", "--unshare-ipc", "--unshare-pid", "--unshare-uts",
    // Todo el sistema de solo lectura, /dev mínimo (sin cámara, micrófono, teclado ni GPU) y /proc de esta jaula.
    "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
  ];
  // El bus del sistema: con él la sesión activa apaga el equipo, cambia la red o monta discos (polkit). El motor no lo usa.
  if (m.tipo("/run/dbus") === "dir") a.push("--tmpfs", "/run/dbus");
  // $XDG_RUNTIME_DIR vacío: sin el bus de la sesión, systemd de la persona, el sonido, el socket de aprobaciones, la clave
  // interna del panel ni el puente del navegador. Solo la clave de los motores (que sirve para el gancho de frenos y los
  // conectores, nada más: acceso.ts) y el puente MCP del turno.
  a.push("--perms", "0700", "--tmpfs", m.runtime, "--perms", "0700", "--dir", join(m.runtime, "nexos"),
    "--ro-bind", p.tokenMotor, join(m.runtime, "nexos", "token"));
  if (p.turno) a.push("--ro-bind", p.turno, join(m.runtime, "nexos", "jaula"));

  // La casa vacía y, encima, lo que se ve.
  const casa = m.casa;
  a.push("--perms", "0700", "--tmpfs", casa);
  // Las carpetas de la persona: lo que no empieza con punto. Un enlace se rehace como enlace (no se sigue: ~/Cerebro lleva a
  // la raíz, que tiene sus propias reglas abajo).
  for (const n of m.listar(casa).sort()) {
    if (n.startsWith(".")) continue;
    const r = join(casa, n);
    const t = m.tipo(r);
    if (t === "enlace") a.push("--symlink", m.enlace(r), r);
    else if (t === "dir" || t === "archivo") a.push("--bind", r, r);
  }
  for (const rel of CASA_LECTURA) {
    const r = join(casa, rel);
    if (m.tipo(r) === "dir" || m.tipo(r) === "archivo") a.push("--ro-bind", r, r);
  }
  // ~/.nix-profile (lo que la persona instaló con nix profile, en el PATH del panel).
  const perfil = join(casa, ".nix-profile");
  if (m.tipo(perfil) === "enlace") a.push("--symlink", m.enlace(perfil), perfil);
  // La carpeta de trabajo del motor, de solo lectura (dentro de la casa y nunca la casa entera).
  const cwd = p.cwd && p.cwd.startsWith(casa + "/") && m.tipo(p.cwd) === "dir" ? p.cwd : null;
  if (cwd) a.push("--ro-bind", cwd, cwd);

  if (p.motor === "claude") {
    // La sesión y el historial (--resume) se escriben; los ganchos y complementos, no.
    const dir = join(casa, ".claude");
    if (m.tipo(dir) === "dir") {
      a.push("--bind", dir, dir);
      for (const n of CLAUDE_FIJO) {
        const r = join(dir, n);
        const t = m.tipo(r);
        if (t === "dir" || t === "archivo") a.push("--ro-bind", r, r);
      }
    }
    // ~/.claude.json lleva los MCP de la persona (se lanzan solos afuera): adentro, una copia en la memoria del turno.
    if (p.turno && m.tipo(join(p.turno, "claude.json")) === "archivo") a.push("--bind", join(p.turno, "claude.json"), join(casa, ".claude.json"));
  } else if (p.motor === "codex") {
    const dir = join(casa, ".codex");
    if (m.tipo(dir) === "dir") {
      a.push("--bind", dir, dir);
      // config.toml (MCP, notify, ganchos de la persona) de solo lectura (si falta, el panel deja uno vacío antes:
      // asegurarConfigCodex).
      const conf = join(dir, "config.toml");
      if (m.tipo(conf) === "archivo") a.push("--ro-bind", conf, conf);
    }
  }

  // La raíz del núcleo: adentro está vacía y se ve solo lo que el motor usa.
  const raiz = m.raiz;
  if (m.tipo(raiz) === "dir") {
    a.push("--tmpfs", raiz);
    const cerebro = join(raiz, "cerebro");
    if (m.tipo(cerebro) === "dir") a.push("--bind", cerebro, cerebro);
    for (const n of RAIZ_VISIBLE) {
      const r = join(raiz, n);
      if (m.tipo(r) === "dir") a.push("--ro-bind", r, r);
    }
    for (const rel of RAIZ_OCULTA_ADENTRO) {
      const r = join(raiz, rel);
      if (m.tipo(r) === "dir") a.push("--tmpfs", r, "--remount-ro", r);
    }
    a.push("--remount-ro", raiz);
  }

  a.push("--chdir", cwd ?? casa, "--");
  if (p.candado) a.push(p.candado);
  return a;
}

/** El entorno adentro: sin las direcciones de los buses, la pantalla ni los agentes de llaves (no están, y así ningún
 *  programa las intenta). NEXOS_JAULA avisa que corre encerrado. */
export function entornoJaula(base: NodeJS.ProcessEnv, m: Pick<Mundo, "runtime">): NodeJS.ProcessEnv {
  const e: NodeJS.ProcessEnv = { ...base, XDG_RUNTIME_DIR: m.runtime, NEXOS_JAULA: "1" };
  for (const k of ["DBUS_SESSION_BUS_ADDRESS", "DBUS_SYSTEM_BUS_ADDRESS", "DISPLAY", "XAUTHORITY", "WAYLAND_DISPLAY", "SSH_AUTH_SOCK",
    "GPG_AGENT_INFO", "GNOME_KEYRING_CONTROL", "SESSION_MANAGER", "PULSE_SERVER", "PIPEWIRE_REMOTE", "XDG_SESSION_COOKIE"]) delete e[k];
  return e;
}

const BIN = () => process.env.NEXOS_BIN ?? "/run/current-system/sw/bin";

export const SIN_BWRAP = "NO SE PUDO: falta bubblewrap, la jaula de los motores. Sin ella el motor no corre (se arregla volviendo a una generación anterior en Deshacer).";

/** El comando del motor dentro de la jaula, que viene prendida de fábrica y no se apaga. Sin bwrap: null (no corre). */
export function enJaula(cmd: string, args: string[], p: PedidoJaula, env: NodeJS.ProcessEnv, m: Mundo = mundoReal()):
  { cmd: string; args: string[]; env: NodeJS.ProcessEnv } | null {
  const bwrap = join(BIN(), "bwrap");
  if (!existsSync(bwrap)) return null;
  const candado = join(BIN(), "nexos-candado");
  return { cmd: bwrap, args: [...argsJaula({ ...p, candado: existsSync(candado) ? candado : undefined }, m), cmd, ...args], env: entornoJaula(env, m) };
}

/** La clave de los motores (acceso.ts), en su archivo: es lo único de $XDG_RUNTIME_DIR/nexos que ve la jaula. */
export function archivoTokenMotor(): string {
  return join(rutas.runtime, "token-motor");
}

/** La copia de ~/.claude.json para el turno (en la memoria, se borra con el turno). Si no hay uno, un objeto vacío. */
export function copiaClaudeJson(casa = homedir()): string {
  try {
    const t = readFileSync(join(casa, ".claude.json"), "utf8");
    return statSync(join(casa, ".claude.json")).isFile() ? t : "{}";
  } catch { return "{}"; }
}

/** La configuración de Codex de la persona (~/.codex/config.toml: MCP, notify, ganchos) va de solo lectura en la jaula. Si
 *  no hay archivo, se deja uno vacío y escribible afuera (un TOML vacío no cambia nada): si no, el agente lo podría crear
 *  adentro. (Que lo cree bubblewrap como punto de montaje lo dejaría vacío pero de solo lectura para la persona.) */
export function asegurarConfigCodex(casa = homedir()): void {
  const dir = join(casa, ".codex");
  try {
    if (statSync(dir).isDirectory() && !existsSync(join(dir, "config.toml"))) writeFileSync(join(dir, "config.toml"), "", { flag: "wx", mode: 0o644 });
  } catch { /* sin ~/.codex: Codex no tiene sesión y no corre */ }
}

/** Los ganchos de la persona (~/.claude/settings.json) van de solo lectura en la jaula. Si no hay archivo, se deja uno vacío:
 *  si no, el agente lo podría crear adentro y sus ganchos correrían afuera la próxima vez que la persona use Claude. */
export function asegurarAjustesClaude(casa = homedir()): void {
  const dir = join(casa, ".claude");
  try {
    if (statSync(dir).isDirectory() && !existsSync(join(dir, "settings.json"))) writeFileSync(join(dir, "settings.json"), "{}\n", { flag: "wx" });
  } catch { /* sin ~/.claude: Claude no tiene sesión y no corre */ }
}
