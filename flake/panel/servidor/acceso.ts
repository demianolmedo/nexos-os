// Quién puede hacer qué en la API del panel (revisión 1 de la auditoría, 1.1).
//
// Hay cuatro claves por arranque:
//  - la INTERNA va al archivo $XDG_RUNTIME_DIR/nexos/token (0600) y la usan los programas de NexOS: el MCP de los
//    motores, el gancho de frenos, la escucha "Hola Nexo", los atajos de teclado. Cualquier programa de la persona la puede
//    leer, también un agente: por eso NO sirve para contestar una tarjeta de permiso ni para cambiar ajustes;
//  - la de la VENTANA la tiene solo la isla. No va a disco ni a la línea de comandos: la isla la pide una vez con un código
//    de un solo uso que va en su dirección (que sí se ve en la lista de procesos, pero ya gastado);
//  - la de LECTURA solo sirve para leer (eventos, capturas, exportar). Viaja en una cookie HttpOnly que el panel pone al
//    canjear el código (auditoría B2: antes iba en la dirección, ?t=, y quedaba en el historial y en los registros);
//  - la de los MOTORES (la jaula, A3) es lo único que ve un motor encerrado: va a $XDG_RUNTIME_DIR/nexos/token-motor y la
//    jaula la monta donde los programas buscan la interna. Sirve solo para el gancho de frenos y los conectores del Local:
//    ni avisos ni voz en la isla, ni abrir la ventana, ni hacerse pasar por la escucha "Hola Nexo".
//
// Con el agente corriendo como la misma persona esto sube la vara pero no cierra: lo que cierra es que el agente principal
// corra con otro usuario (hallazgo A4).
import { randomBytes, timingSafeEqual } from "node:crypto";

export type Tipo = "interno" | "ventana" | "lectura" | "motor";

/** Lo que alcanza con la clave de los motores: el gancho de frenos (nexos-freno) y los conectores que el Local pide por su
 *  terminal (nexos-conector <orden>). Las herramientas, la memoria y los conectores de Claude y Codex corren afuera, con la
 *  interna (puente-mcp.ts). */
export const SOLO_MOTOR = ["/api/interno/freno", "/api/interno/conector"];

/** La cookie de la clave de lectura (auditoría B2). HttpOnly, solo para /api/, SameSite=Strict. */
export const GALLETA = "nexos_lectura";
export function galletaPara(lectura: string): string {
  return `${GALLETA}=${lectura}; HttpOnly; SameSite=Strict; Path=/api/`;
}
export function galletaDeLectura(cabecera: string | undefined): string | null {
  return new RegExp(`(?:^|;\\s*)${GALLETA}=([0-9a-f]{16,128})(?:;|$)`).exec(String(cabecera ?? ""))?.[1] ?? null;
}

export function crearAcceso(ahora = () => Date.now()) {
  const claves: Record<Tipo, string> = {
    interno: randomBytes(24).toString("hex"),
    ventana: randomBytes(24).toString("hex"),
    lectura: randomBytes(24).toString("hex"),
    motor: randomBytes(24).toString("hex"),
  };
  const codigos = new Map<string, number>(); // código de un uso -> vencimiento

  const igual = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

  return {
    claves,
    /** Un código para abrir la isla: vale una vez y por 2 minutos. */
    nuevoCodigo(): string {
      const c = randomBytes(16).toString("hex");
      codigos.set(c, ahora() + 120_000);
      return c;
    },
    /** Un código que existió y venció sin usarse (la isla tardó en cargar, el equipo se suspendió): no es un robo. */
    vencido(codigo: string): boolean {
      const vence = codigos.get(codigo);
      return vence !== undefined && vence < ahora();
    },
    /** La isla cambia su código por la clave de la ventana y la de lectura. Un código gastado o vencido no da nada. */
    canjear(codigo: string): { ventana: string; lectura: string } | null {
      const vence = codigos.get(codigo);
      if (vence === undefined) return null;
      codigos.delete(codigo);
      if (vence < ahora()) return null;
      return { ventana: claves.ventana, lectura: claves.lectura };
    },
    /** Un canje fallido es alarma (revisión 2, punto 4): alguien pudo leer el código antes que la isla. Claves nuevas de
     *  ventana y de lectura, y ningún código pendiente vale más. La interna no cambia: la usan los programas de NexOS. */
    rotar(): void {
      claves.ventana = randomBytes(24).toString("hex");
      claves.lectura = randomBytes(24).toString("hex");
      codigos.clear();
    },
    /** De qué tipo es la clave que llegó: en la cabecera, cualquiera; en la cookie, solo la de lectura. Ninguna clave vale
     *  en la dirección (auditoría B2). */
    tipo(cabecera: string | undefined, galleta: string | null): Tipo | null {
      for (const [t, v] of Object.entries(claves) as Array<[Tipo, string]>) if (cabecera && igual(cabecera, v)) return t;
      if (!cabecera && galleta && igual(galleta, claves.lectura)) return "lectura";
      return null;
    },
  };
}

/** Lo que solo hace la persona desde la isla: contestar tarjetas de permiso, cambiar ajustes, el motor o el modelo, lo que
 *  prende la cámara o el micrófono, deshacer, crear agentes desde un borrador, bajar o borrar modelos y los servidores de
 *  la empresa. Vale la ruta y todo lo que cuelga de ella ("/api/servidor/…"), así una ruta nueva nace protegida
 *  (revisión 2, punto 6). La clave interna no alcanza. */
const SOLO_VENTANA = ["/api/confirmar", "/api/ajustes", "/api/motor", "/api/deshacer", "/api/undo", "/api/escucha", "/api/vidrio",
  "/api/dock", "/api/sugerencia", "/api/equipo/borrador", "/api/bienvenida", "/api/modelo", "/api/modelos/vista", "/api/servidor",
  "/api/local", "/api/gestos", "/api/prueba",
  // M3 y M4: iniciar sesión en un motor (con el código que pega la persona) y cancelar un cambio del sistema.
  "/api/sesion", "/api/sistema",
  // Ajustes de NexOS (spec del ecosistema, 4b): la sensibilidad y la prueba del micrófono. Abrir la ventana no la pide.
  "/api/nexos-ajustes"];
/** Lo que cuelga de esas rutas y también puede pedir otro programa de NexOS: pausar la escucha (lo que protege), ver
 *  cuánto pesa un modelo o su licencia, y cancelar una bajada. */
const TAMBIEN_INTERNO = ["/api/escucha/pausa", "/api/local/previa", "/api/local/cancelar", "/api/local/licencia"];

const bajo = (ruta: string, base: string) => ruta === base || ruta.startsWith(base + "/");

/** ¿Hace falta la clave de la ventana? `cuerpo` null: todavía no se leyó (la revisión temprana del servidor); entonces
 *  solo frena lo que pide la ventana siempre, y lo que depende del cuerpo lo revisa api() después de leerlo. */
export function pideVentana(metodo: string, ruta: string, cuerpo: Record<string, unknown> | null = {}): boolean {
  if (metodo === "GET" || ruta.startsWith("/api/interno/")) return false;
  // Poner la pausa de la escucha (lo que protege) lo puede pedir un atajo; sacarla equivale a prender el micrófono y la
  // pide la persona en la isla. El atajo alterna sin decir qué: eso lo resuelve la ruta, que sabe si está en pausa.
  if (ruta === "/api/escucha/pausa") return cuerpo?.pausa === false || cuerpo?.confirmado === true;
  if (TAMBIEN_INTERNO.includes(ruta)) return cuerpo?.confirmado === true;
  if (ruta === "/api/escucha") {
    // Apagar la escucha "Hola Nexo" (lo que protege) también lo puede pedir otro programa; prenderla, no.
    if (!cuerpo) return false;
    return !(cuerpo.preferencia === "apagada" || cuerpo.preferencia === "apagados");
  }
  if (ruta === "/api/gestos") {
    // Pausar, seguir, abrir la guía o apagarlos (lo que protege) puede pedirlo un atajo; prenderlos o ajustarlos, no.
    if (!cuerpo) return false;
    const a = String(cuerpo.accion ?? "");
    if (["pausa", "pausar", "seguir", "guia_mostrar"].includes(a)) return false;
    if (a === "preferencia" && cuerpo.valor === "apagados") return false;
    return true;
  }
  // Abrir Ajustes de NexOS lo hace también el menú de apps (nexos-panel-toggle ajustes, con la clave interna).
  if (ruta === "/api/nexos-ajustes/abrir") return false;
  if (SOLO_VENTANA.some((b) => bajo(ruta, b))) return true;
  // Cualquier pedido con "confirmado: true" (por ejemplo, un modelo que gasta créditos) lo confirma la persona.
  return cuerpo?.confirmado === true;
}

/** La revisión temprana, antes de leer el cuerpo: que la clave sea de este arranque, que la de lectura solo lea y que la
 *  de los motores no pase de lo suyo. */
export function claveValida(tipo: Tipo | null, metodo: string, ruta = ""): { ok: boolean; codigo: number; error?: string } {
  if (!tipo) return { ok: false, codigo: 401, error: "token inválido: el panel se reinició, reabrilo con Super+Espacio" };
  if (tipo === "lectura" && metodo !== "GET") return { ok: false, codigo: 403, error: "esa clave solo sirve para leer" };
  if (tipo === "motor" && (metodo !== "POST" || !SOLO_MOTOR.includes(ruta))) return { ok: false, codigo: 403, error: "la clave de los motores solo sirve para el gancho de frenos y los conectores" };
  return { ok: true, codigo: 200 };
}

/** Solo la de lectura en las direcciones; para escribir hace falta la cabecera. */
export function permitido(tipo: Tipo | null, metodo: string, ruta: string, cuerpo: Record<string, unknown> | null = {}): { ok: boolean; codigo: number; error?: string } {
  const v = claveValida(tipo, metodo, ruta);
  if (!v.ok) return v;
  if (tipo !== "ventana" && pideVentana(metodo, ruta, cuerpo)) return { ok: false, codigo: 403, error: "esto lo contesta o lo cambia la persona en la isla" };
  return { ok: true, codigo: 200 };
}
