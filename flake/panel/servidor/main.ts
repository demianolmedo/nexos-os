// Servidor del panel de NexOS: 127.0.0.1:8765, token por arranque, sin dependencias de npm.
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync, writeFileSync, existsSync, symlinkSync, unlinkSync, lstatSync, readlinkSync, statSync, mkdirSync, renameSync } from "node:fs";
import { join, basename, resolve } from "node:path";
import { spawn } from "node:child_process";
import { userInfo } from "node:os";
import { correr } from "./util.ts";
import { stripTypeScriptTypes } from "node:module";
import { rutas, PUERTO, asegurarDirs, sistema, OLLAMA, OLLAMA_EN_ESTA_MAQUINA } from "./config.ts";
import { emitir, suscribirSse, oir, hayVentanaConectada, cortarSse } from "./eventos.ts";
import type { Evento } from "./eventos.ts";
import {
  motores, ajustes, guardarAjustes, encolar, parar, estadoGeneral, recientes, detallePaso,
  responderConfirmacion, pedirConfirmacion, pedidoActualId, deshacerPedido, nuevaConversacion, vigilarCola, frenoDelPedido, cerrarConfirmaciones,
  agentesEsperandoOk, capacidadesEsperandoOk, catalogo, agenteActual, decisionInstalar, anotarDecisionInstalar, vincularSolicitud
} from "./pedidos.ts";
import { buscarPorId, registrarEvento, podar } from "./registro.ts";
import { transcribir, hablar, PROMPT_OIDO, vozDeNexos } from "./voz.ts";
import { iniciar as iniciarMic, terminar as terminarMic, grabando, modoMicrofono, ajustarEntrada, pasarAAutomatico, calentar } from "./microfono.ts";
import { ALIAS_MODO, abrir, alternar, modo, modoDeLaVentana, achicar, alCambiar, configurarSesion, cerrarVentana, esperarEscritorio, TITULO, usarCodigos } from "./ventana.ts";
import type { ModoVentana } from "./ventana.ts";
import { regenerarInventario, entornoX, seguirTrabajo, herramientas, vaPorElPanel, niegaSudo, NO_POR_LA_TERMINAL } from "./herramientas.ts";
import { precalentar, descargarAlCambiarDeMotor, mantenerCaliente, precalentarAhora } from "./motores/local.ts";
import { pendientes as sugerenciasPendientes, ofrecer, responder as responderSugerencia, apertura, vigilar } from "./sugerencias.ts";
import { iniciarGestos, estadoGestos, pedirGestos, cerrarGestos } from "./gestos.ts";
import { mcpEco, INSTRUCCION_ECO, crearDesdeBorrador, avisarSolicitud, RAIZ, AGENTE, pedirCambioDeCapacidades, estadoSolicitud, deTurnos, nombreVisible, estadoServicio, reiniciarServicio } from "./eco.ts";
import * as ollamaTope from "./ollama-tope.ts";
import { mantenerSocket, vigilarSolicitudes, tomarSiVerificado, configurarSesiones } from "./aprobaciones.ts";
import type { PreguntaSesion } from "./aprobaciones.ts";
import { anotarEstadoMotor, appsDelSistema } from "./motores-a-pedido.ts";
import { crearSesiones } from "./sesiones-motor.ts";
import type { MotorSesion, RespuestaSesion } from "./sesiones-motor.ts";
import { listaCambios, oirCambios, cambioDeOrden, cancelarCambio } from "./cambios-sistema.ts";
import { olvidarEstado as olvidarClaude } from "./motores/claude.ts";
import { olvidarEstado as olvidarCodex } from "./motores/codex.ts";
import { Ejecuciones, vigilarOrdenes, retomar } from "./capacidades-ordenes.ts";
import { ejecutarOrden } from "./ejecutar-ordenes.ts";
import type { DepsOrden } from "./ejecutar-ordenes.ts";
import { activarPuerta, paqueteSinRevisar, leerNoOfrecer } from "./puerta-nucleo.ts";
import { mantenerConexiones } from "./conexiones-nucleo.ts";
import { mantenerCapacidades, fechaDelCatalogo, resolverIds, idDePaquete, armarCapacidades } from "./capacidades-nucleo.ts";
import { tarjetaDe } from "./tarjeta-solicitud.ts";
import { modeloPara, nombreModelo } from "./modelos.ts";
import { ordenDirecta } from "./ordenes.ts";
import { crearAcceso, permitido, galletaPara, galletaDeLectura } from "./acceso.ts";
import { MOTIVO_ENTRADA, abrirUrl } from "./control.ts";
import { crearModoPrueba, AVISO_PRUEBA } from "./prueba.ts";
import type { Tipo } from "./acceso.ts";
import { archivoTokenMotor } from "./jaula.ts";
import { TOPE_PREGUNTA_GANCHO_MS } from "./freno.ts";
import { Habla, GuardianToma, decidirOrden } from "./oido.ts";
import {
  iniciarModelos, datosSelector, elegirModelo, listaViejaVista, previaBajar, empezarBajar, cancelarBajar, borrarModelo,
  probarServidor, guardarServidor, borrarServidor, tarjetaVista, verLicencia, modeloLocal, lugar as lugarDelMotor,
} from "./selector.ts";
import { escribirAlMotor } from "./maquina.ts";

// Claves por arranque (acceso.ts): la interna va al archivo para los programas de NexOS; la de la ventana solo la tiene la
// isla (por un código de un solo uso) y es la única que contesta tarjetas y cambia ajustes (revisión 1, 1.1).
const acceso = crearAcceso();
/** Los nombres de botón que puede pedir un programa por /api/interno/confirmar (auditoría final, B1). */
const BOTONES = { si: ["Permitir", "Instalar", "Prender", "Actualizar", "Quitar", "Apagar"], no: ["No", "Ahora no", "Dejarlo", "Dejarlo apagado"], nunca: ["No ofrecer más"] };
const TOKEN = acceso.claves.interno;
usarCodigos(() => acceso.nuevoCodigo());
// Solo el equipo de prueba: un banco pide la clave de la ventana en un archivo (prueba.ts). La isla lo dice mientras está.
const modoPrueba = crearModoPrueba({
  prendido: sistema.pruebaClaveVentana === true,
  carpeta: join(rutas.runtime, "prueba"),
  clave: () => acceso.claves.ventana,
  avisar: (activo) => emitir({ tipo: "modo_prueba", activo, texto: AVISO_PRUEBA }),
  // Se arma desde la isla o con un pedido firmado por una llave de los firmantes (revisión 3, 2.1).
  firmantes: sistema.firmantes ?? "/etc/nexos/firmantes",
  sshKeygen: sistema.sshKeygen ?? "ssh-keygen",
  host: sistema.host,
});

// Un canje fallido del código de la isla es alarma (revisión 2, punto 4): alguien pudo leer el código (va en la línea de
// comandos de la isla) y canjearlo antes. Se cambian las claves de la ventana y de lectura, se cortan los flujos abiertos,
// las tarjetas pendientes se cierran como "no", se avisa en pantalla y la isla se reabre con un código nuevo.
const TEXTO_REANUDAR = "Para volver a escuchar \"Hola Nexo\", toca el micrófono de la isla.";
const esperarMs = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
const TEXTO_ALARMA = "Alarma: alguien intentó usar la clave de la isla. NexOS cambió la clave y cerró las preguntas pendientes como \"no\".";
let alarma: { texto: string; cuando: number } | null = null;
let ultimaReapertura = 0;
async function alarmaDeCanje(): Promise<void> {
  acceso.rotar();
  modoPrueba.renovar();
  cortarSse();
  const cerradas = cerrarConfirmaciones();
  alarma = { texto: TEXTO_ALARMA, cuando: Date.now() };
  console.error(`[acceso] canje fallido: claves cambiadas, ${cerradas} tarjeta(s) cerradas como "no"`);
  void correr("notify-send", ["-u", "critical", "-a", "NexOS", "NexOS: alarma de acceso", TEXTO_ALARMA], { timeoutMs: 5_000, env: entornoX() }).catch(() => {});
  // Una por vez cada 10 s: muchos canjes falsos seguidos no dejan la isla abriéndose y cerrándose.
  if (Date.now() - ultimaReapertura < 10_000) return;
  ultimaReapertura = Date.now();
  await abrir(TOKEN, true).catch(() => {});
}
const alarmaVigente = () => (alarma && Date.now() - alarma.cuando < 10 * 60_000 ? alarma.texto : undefined);
import { avisosDeSkills, accionConector, quitarEntradas, marcarAprobo, anotar, paquetesFueraDelCatalogo, ponerPermiso } from "./capacidades.ts";
import { inventario, skillDeOrden, quitarSkillPropia } from "./capacidades-inventario.ts";
import * as ajustesNexos from "./ajustes-nexos.ts";
import { permitidasDelTurno, skillsDelTurno, fuentesCapacidades, vigilarRefrescar, vigilarSkillsDeLaPersona } from "./asignadas.ts";
import { prepararModeloDeFabrica, preparacion } from "./modelo-de-fabrica.ts";
import { instaladorCon, pararTrabajo } from "./herramientas.ts";
import type { Contexto } from "./herramientas.ts";
const ORIGENES = new Set([`http://127.0.0.1:${PUERTO}`, `http://localhost:${PUERTO}`]);
const HOSTS = new Set([`127.0.0.1:${PUERTO}`, `localhost:${PUERTO}`]);

// ---------- Preparación del directorio de trabajo de los agentes ----------

function enlazar(destino: string, enlace: string): void {
  try {
    if (lstatSync(enlace).isSymbolicLink() && readlinkSync(enlace) === destino) return;
    unlinkSync(enlace);
  } catch { /* no existía */ }
  symlinkSync(destino, enlace);
}

function prepararAgente(): void {
  // Una sola fuente de instrucciones, con los nombres que lee cada CLI.
  for (const n of ["CLAUDE.md", "AGENTS.md"]) enlazar(rutas.instrucciones, join(rutas.agente, n));
  enlazar(rutas.inventarioMd, join(rutas.agente, "inventario.md"));
  // Skills (criterio 9 y capacidades por agente, C2 y C4): Codex las busca en <workspace>/.agents/skills y Claude en
  // <workspace>/.claude/skills. Antes eran un enlace a la carpeta común (con todas); ahora cada turno las arma con las del
  // agente (asignadas.ts). Al arrancar quedan las del coordinador.
  const delCoordinador = permitidasDelTurno();
  try { skillsDelTurno(rutas.agente, delCoordinador); } catch (e) { console.error(`skills del turno: ${String(e)}`); }
  // Memoria común: el MCP "eco" que escribió `generar` en la raíz de eco (si ya está armada; ver eco.ts). El archivo MCP lo
  // arma cada turno con los servidores de su agente, por el puente de la jaula (motores/claude.ts).
  const eco = mcpEco();
  // Los frenos de Claude ya no van en esta carpeta (el agente la puede escribir): son ajuste administrado del sistema,
  // /etc/claude-code/managed-settings.json (revisión 1, 1.2). Un archivo viejo de acá se borra.
  try { unlinkSync(join(rutas.agente, "claude-ajustes.json")); } catch { /* no estaba */ }
  writeFileSync(join(rutas.agente, "panel.md"),
    "Estás corriendo dentro del panel de NexOS: el usuario ve cada paso en vivo y tiene Deshacer. " +
    "Usa las herramientas del servidor MCP nexos cuando correspondan: abrir_url (sitios y links, nunca teclado), medios (qué suena, pausar, reproducir, siguiente, poner algo en YouTube), " +
    "que_hay (ventanas, pestañas, lo que suena, lo de segundo plano, y el disco, la memoria, la batería y la conexión a internet), navegador (las páginas por dentro: leer y clic), abrir_app (también un archivo, al final), app (los controles de cualquier ventana como texto), conector (capacidades a pedido), instalar_app, quitar_app, volumen, fondo, gestos y escucha (apagar o pausar la cámara o el micrófono; prenderlos lo confirma la persona en la isla), ventanas, mouse, teclado, captura y pedir_confirmacion. " +
    "Para manejar una app, la escalera de las instrucciones: primero por archivo (nexos-documento, nexos-imagen, nexos-blender), después app, después atajos, al final captura y mouse. " +
    "La pantalla corre como la persona, fuera de tu jaula: no escribe ni hace clic en una terminal, el diálogo de ejecutar ni lo que crea atajos o lanzadores; tus comandos van en tu propia terminal. " +
    "Solo dices que algo está hecho si la herramienta devolvió HECHO; si devolvió NO SE PUDO, dices qué falló y pruebas otra vía. Nunca digas que algo está abierto o sonando sin comprobarlo con que_hay o medios. " +
    "Responde en español latino neutro, de «tú» (sin voseo ni «usted»), en una o dos frases, sin emojis.\n" + (eco ? INSTRUCCION_ECO + "\n" : ""));
}

// ---------- Seguridad ----------



function rechazoDeOrigen(req: IncomingMessage): string | null {
  if (!HOSTS.has(String(req.headers.host ?? ""))) return "host no permitido";
  const origen = req.headers.origin;
  if (origen && !ORIGENES.has(origen)) return "origen no permitido";
  const sitio = req.headers["sec-fetch-site"];
  if (sitio && sitio !== "same-origin" && sitio !== "none") return "pedido de otro sitio";
  return null;
}

// ---------- Respuestas ----------

/** La clave de lectura viaja en una cookie (auditoría B2: nunca en la dirección). HttpOnly (la página no la lee), solo
 *  para /api/ y SameSite=Strict. */
function ponerGalleta(res: ServerResponse, lectura: string): void {
  res.setHeader("Set-Cookie", galletaPara(lectura));
}

function json(res: ServerResponse, codigo: number, datos: unknown): void {
  const cuerpo = JSON.stringify(datos);
  res.writeHead(codigo, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(cuerpo);
}

function leerCuerpo(req: IncomingMessage, max = 1_000_000): Promise<Buffer> {
  return new Promise((resolver, rechazar) => {
    const partes: Buffer[] = [];
    let total = 0;
    req.on("data", (d: Buffer) => {
      total += d.length;
      if (total > max) { rechazar(new Error("cuerpo demasiado grande")); req.destroy(); return; }
      partes.push(d);
    });
    req.on("end", () => resolver(Buffer.concat(partes)));
    req.on("error", rechazar);
  });
}

async function leerJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const b = await leerCuerpo(req);
  if (!b.length) return {};
  return JSON.parse(b.toString("utf8"));
}

// ---------- Archivos de la interfaz ----------

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
let appJs: { mtime: number; js: string } | null = null;

const jsDe = new Map<string, { mtime: number; js: string }>();

function servirUi(res: ServerResponse, nombre: string): void {
  const tipos: Record<string, string> = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml" };
  if (nombre === "ajustes.js") {
    // La ventana Ajustes de NexOS (spec del ecosistema, 4b), en TypeScript como la isla.
    const fuente = join(rutas.ui, nombre.replace(/\.js$/, ".ts"));
    const m = statSync(fuente).mtimeMs;
    let c = jsDe.get(nombre);
    if (!c || c.mtime !== m) { c = { mtime: m, js: stripTypeScriptTypes(readFileSync(fuente, "utf8"), { mode: "strip" }) }; jsDe.set(nombre, c); }
    res.writeHead(200, { "Content-Type": tipos[".js"], "Cache-Control": "no-cache" });
    res.end(c.js);
    return;
  }
  if (nombre === "app.js") {
    // La interfaz está escrita en TypeScript: Node le borra los tipos al servirla (sin paso de build).
    const fuente = join(rutas.ui, "app.ts");
    const m = statSync(fuente).mtimeMs;
    if (!appJs || appJs.mtime !== m) appJs = { mtime: m, js: stripTypeScriptTypes(readFileSync(fuente, "utf8"), { mode: "strip" }) };
    res.writeHead(200, { "Content-Type": tipos[".js"], "Cache-Control": "no-cache" });
    res.end(appJs.js);
    return;
  }
  const ruta = join(rutas.ui, basename(nombre));
  if (!existsSync(ruta)) { res.writeHead(404); res.end(); return; }
  const ext = ruta.slice(ruta.lastIndexOf("."));
  const cabeceras: Record<string, string> = { "Content-Type": tipos[ext] ?? "application/octet-stream", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" };
  if (ext === ".html") { cabeceras["Content-Security-Policy"] = CSP; cabeceras["Referrer-Policy"] = "no-referrer"; }
  res.writeHead(200, cabeceras);
  res.end(readFileSync(ruta));
}

// ---------- Micrófono por el servidor (ALSA) ----------

async function cerrarMic(descartar: boolean, motivo: string) {
  if (!grabando()) return { error: "no se estaba grabando" };
  if (!descartar) emitir({ tipo: "microfono", estado: "transcribiendo" });
  const r = await terminarMic(descartar);
  emitir({ tipo: "microfono", estado: "fin", motivo, descartado: descartar, ...r });
  return r;
}

// ---------- API ----------

async function motoresEstado() {
  const lista = await Promise.all(Object.values(motores).map((m) => m.estado().catch((e) => ({ id: m.id, nombre: m.nombre, instalado: false, sesion: false, estado: "error", detalle: String(e) }))));
  // La versión y si arranca, para la entrada "motor-…" de capacidades.json (motores-a-pedido.ts).
  let cambio = false;
  for (const m of lista) if ((m.id === "claude" || m.id === "codex") && anotarEstadoMotor(m.id, m as { instalado: boolean; version?: string; estado?: string })) cambio = true;
  // La primera vez (al arrancar) y cuando cambia la versión: capacidades.json la trae sin esperar los 5 minutos.
  if (cambio) emitir({ tipo: "capacidades" });
  return { motores: lista, elegido: ajustes.motor };
}

const FINALES = new Set(["hecho", "error", "parado"]);

/** POST /api/ask: encola y responde con el flujo SSE de eventos normalizados de ese pedido hasta que termina. */
function flujoDePedido(res: ServerResponse, texto: string, motor?: string, sinDirecto = false, deAfuera = false): void {
  res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache", Connection: "keep-alive" });
  let id = "";
  const pendientes: Evento[] = [];
  const escribir = (tipo: string, datos: unknown) => res.write(`event: ${tipo}\ndata: ${JSON.stringify(datos)}\n\n`);
  const alEvento = (e: Evento) => {
    if (!id) { pendientes.push(e); return; }
    if (e.tipo === "motor" && e.pedido === id) {
      const ev = e.evento as { tipo: string };
      escribir(ev.tipo, ev);
    } else if (e.tipo === "confirmacion" && e.pedido === id) {
      escribir("confirmacion", e);
    } else if (e.tipo === "pedido") {
      const p = e.pedido as { id: string; estado: string; respuesta?: string; error?: string; motor: string; punto?: string; inicio?: number; fin?: number; comprobado?: unknown; directo?: boolean };
      if (p.id !== id) return;
      if (p.estado === "pensando" && !inicioEnviado) { inicioEnviado = true; escribir("inicio", { id, motor: p.motor, punto: p.punto ?? null }); }
      if (FINALES.has(p.estado)) {
        escribir("fin", { id, estado: p.estado, motor: p.motor, directo: !!p.directo, respuesta: p.respuesta ?? null, comprobado: p.comprobado ?? null, error: p.error ?? null, segundos: p.fin && p.inicio ? (p.fin - p.inicio) / 1000 : null, punto: p.punto ?? null });
        dejar();
        res.end();
      }
    }
  };
  let inicioEnviado = false;
  const latido = setInterval(() => res.write(": latido\n\n"), 20_000);
  const oyente = oir(alEvento);
  const dejar = () => { clearInterval(latido); oyente(); };
  res.on("close", dejar);
  const p = encolar(texto, motor, false, undefined, sinDirecto, deAfuera);
  id = p.id;
  escribir("pedido", { id, motor: p.motor, texto: p.texto });
  for (const e of pendientes.splice(0)) alEvento(e);
}

// ---------- Iniciar sesión en un motor sin terminal (M3) ----------
// El inicio de sesión oficial corre en el panel, en una seudoterminal y afuera de la jaula (sesiones-motor.ts). Lo pide el
// núcleo por el socket (sesion_iniciar, solo con el sí de la isla a su solicitud "sesion") o la persona desde la isla con
// el botón "Iniciar sesión" (la clave de la ventana). Las conexiones del panel son una por motor: "claude" y "codex".
const sesiones = crearSesiones({
  entorno: () => { const x = entornoX(); return { DISPLAY: x.DISPLAY ?? ":0", XAUTHORITY: x.XAUTHORITY ?? "" }; },
  alTerminar: (conexion, motor, estado) => {
    olvidarClaude(); olvidarCodex();
    // conexiones.json con el estado nuevo (lista o sin sesión) y la isla al día.
    emitir({ tipo: "sesiones", conexion, motor, estado });
  },
});

function motorDeConexion(conexion: string): MotorSesion | null {
  return conexion === "claude" || conexion === "codex" ? conexion : null;
}

async function iniciarSesionMotor(conexion: string, motorPedido?: string): Promise<RespuestaSesion> {
  const motor = motorDeConexion(conexion);
  if (!motor || (motorPedido && motorPedido !== motor)) return { estado: "fallo", pide_codigo: false, error: "esa conexión no es de un motor de este equipo" };
  // Sin preguntarle al motor (tarda): el núcleo espera la respuesta del socket 5 segundos.
  if (!existsSync(join(process.env.NEXOS_BIN ?? "/run/current-system/sw/bin", motor))) return { estado: "fallo", pide_codigo: false, error: `${motores[motor].nombre} no está instalado: se instala desde la app Agentes` };
  sesiones.iniciar(conexion, motor);
  // Hasta 3 segundos para que el motor muestre el enlace (Claude abre además el navegador por su cuenta).
  for (let i = 0; i < 12; i++) {
    const r = sesiones.estado(conexion);
    if (!r || r.estado !== "esperando_navegador" || r.enlace) break;
    await new Promise((ok) => setTimeout(ok, 250));
  }
  registrarEvento(`Iniciar sesión en ${motores[motor].nombre}`, "Se abrió el inicio de sesión oficial, sin terminal.");
  return sesiones.estado(conexion) ?? { estado: "fallo", pide_codigo: false, error: "no arrancó el inicio de sesión" };
}

const sinSesion = (): RespuestaSesion => ({ estado: "fallo", pide_codigo: false, error: "no hay un inicio de sesión abierto en esa conexión" });

/** Las preguntas de sesión del núcleo (aprobaciones.ts ya comprobó el sí de la isla en sesion_iniciar). */
async function preguntaDeSesion(q: PreguntaSesion): Promise<RespuestaSesion> {
  if (q.pregunta === "sesion_iniciar") return iniciarSesionMotor(q.conexion, String(q.datos?.motor ?? ""));
  if (q.pregunta === "sesion_estado") return sesiones.estado(q.conexion) ?? sinSesion();
  if (q.pregunta === "sesion_codigo") return sesiones.codigo(q.conexion, q.codigo ?? "") ?? sinSesion();
  return sesiones.cancelar(q.conexion) ?? sinSesion();
}

/** Una ventana propia del panel (Ajustes de NexOS) en el Chromium de la isla. Solo la abre la persona: desde "Más" o
 *  desde el menú de apps; nada la abre sola. Si ya está, se trae al frente. Capacidades, el equipo y el historial
 *  completo viven en la app Agentes (decisión del 10-dic): la isla la abre en esa sección. */
async function abrirVentanaPropia(nombre: "ajustes", consulta: Record<string, string>, tam: string): Promise<void> {
  const clase = new RegExp(`__${nombre}`);
  const ya = (await correr("wmctrl", ["-lx"], { timeoutMs: 5000, env: entornoX() })).salida.split("\n").find((l) => clase.test(l.split(/\s+/)[2] ?? ""));
  if (ya) { await correr("wmctrl", ["-i", "-a", ya.split(/\s+/)[0]], { timeoutMs: 5000, env: entornoX() }); return; }
  // Un código de un solo uso, como la isla (acceso.ts): la ventana lo cambia por la clave de la ventana, que no va a disco.
  const q = new URLSearchParams({ codigo: acceso.nuevoCodigo(), ...consulta });
  // En el Chromium de la isla (mismo perfil, ~30 MB en vez de un navegador aparte), como la ventana Agentes.
  const h = spawn("systemd-run", ["--user", "--scope", "--collect", "--quiet", "--unit", `nexos-${nombre}-${Date.now()}`, "chromium",
    `--app=http://127.0.0.1:${PUERTO}/${nombre}?${q.toString()}`, `--user-data-dir=${rutas.ventanaPerfil}`, "--class=nexos-panel"], { env: entornoX(), stdio: "ignore", detached: true });
  h.unref();
  // La primera vez Chromium la abre del tamaño de la isla: se agranda y se centra.
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 150));
    const l = (await correr("wmctrl", ["-lxG"], { timeoutMs: 5000, env: entornoX() })).salida.split("\n").find((x) => clase.test(x.split(/\s+/)[6] ?? ""));
    if (l) {
      const c = l.split(/\s+/);
      if (Number(c[4]) < 600) await correr("wmctrl", ["-i", "-r", c[0], "-e", tam], { timeoutMs: 5000, env: entornoX() });
      await correr("wmctrl", ["-i", "-a", c[0]], { timeoutMs: 5000, env: entornoX() });
      return;
    }
  }
}

/** La ventana de la app Agentes ya abierta (clase 127.0.0.1__abrir en el Chromium de la isla): al frente, y la sección
 *  pedida en <raíz>/panel/app-ir-a.json (el núcleo acepta /nexo, /nexo/<pestaña>, /conversaciones,
 *  /conversaciones/<agente>-<n>, /capacidades y /equipo, de hace menos de un minuto). compartido/ es del núcleo: el
 *  panel no escribe ahí. false si no está abierta. */
async function traerAgentes(ruta: string): Promise<boolean> {
  const l = await correr("wmctrl", ["-lx"], { timeoutMs: 5000, env: entornoX() });
  const id = l.salida.split("\n").map((x) => x.split(/\s+/)).find((c) => c.length > 2 && c[2].includes("__abrir"))?.[0];
  if (!id) return false;
  const panel = join(RAIZ, "panel");
  if (existsSync(panel)) {
    try {
      writeFileSync(join(panel, "app-ir-a.json.tmp"), JSON.stringify({ version: 1, ruta, pedido: new Date().toISOString() }) + "\n", { mode: 0o640 });
      renameSync(join(panel, "app-ir-a.json.tmp"), join(panel, "app-ir-a.json"));
    } catch { /* sin raíz: queda solo al frente */ }
  }
  await correr("wmctrl", ["-i", "-a", id], { timeoutMs: 5000, env: entornoX() });
  return true;
}

// ---------- La ventana Ajustes de NexOS (docs/ecosistema-isla-agentes-spec.md, sección 4b) ----------

async function datosAjustesNexos() {
  const e = escucha();
  return {
    escucha: e, sensibilidad: ajustesNexos.leerSensibilidad(), eco: ajustesNexos.estadoEco(e), microfono: modoMicrofono(),
    hablar: ajustes.hablar, revisarVoz: ajustes.revisarVoz, saltarAnuncios: ajustes.saltarAnuncios, volumenVoz: ajustes.volumenVoz ?? 100,
    voz: vozDeNexos(), sonido: await ajustesNexos.dispositivos(),
    gestos: estadoGestos(), vidrio: vidrio(), dock: dockLado(), pruebaDisponible: modoPrueba.disponible || undefined,
    bloqueo: await ajustesNexos.leerBloqueo(), agentes: { estado: estadoServicio() }, modelos: await resumenModelosLocales(),
  };
}

// ---------- El tope de los modelos del Local en el disco (ollama-tope.ts) ----------

const topeModelos = () => ollamaTope.topeDelDisco(ollamaTope.totalDelDisco("/var/lib"));
let resumenModelos: { t: number; r: Awaited<ReturnType<typeof ollamaTope.resumenModelos>> } | null = null;
/** Para Ajustes (se relee cada 3 s): lo que ocupan los modelos, guardado 30 s. Con un Ollama de otra máquina, nada. */
async function resumenModelosLocales() {
  if (!OLLAMA_EN_ESTA_MAQUINA) return null;
  if (!resumenModelos || Date.now() - resumenModelos.t > 30_000) resumenModelos = { t: Date.now(), r: await ollamaTope.resumenModelos(OLLAMA, topeModelos()) };
  return resumenModelos.r;
}
/** Una pasada de la limpieza: nunca el de fábrica, el elegido, uno cargado ni el del buscador del núcleo. */
async function limpiarModelosLocales(): Promise<void> {
  if (!OLLAMA_EN_ESTA_MAQUINA) return;
  const r = await ollamaTope.limpiarModelos({
    ollama: OLLAMA, tope: topeModelos(),
    protegidos: () => [sistema.modeloLocal, modeloLocal(), ollamaTope.modeloDelBuscador(RAIZ) ?? ""],
    anotar: (b, liberado) => registrarEvento(`Limpieza de modelos locales: se borró ${b.id}`,
      `Los modelos del Local pasaban el tope del disco y ${b.id} no se usaba${b.ultimoUso ? ` desde el ${b.ultimoUso.slice(0, 10)}` : ""}: se liberaron ${liberado}. Se puede volver a bajar desde el selector de modelos.`),
  }).catch(() => null);
  if (r?.borrados.length) { resumenModelos = null; emitir({ tipo: "modelos" }); }
  for (const e of r?.errores ?? []) if (e !== "Ollama no contestó") console.error(`limpieza de modelos: ${e}`);
}

async function apiAjustesNexos(req: IncomingMessage, res: ServerResponse, u: URL): Promise<void> {
  const ruta = u.pathname;
  if ((req.method ?? "GET") === "GET") {
    if (ruta === "/api/nexos-ajustes") { json(res, 200, await datosAjustesNexos()); return; }
    json(res, 404, { error: "no existe" });
    return;
  }
  const cuerpo = await leerJson(req);
  if (ruta === "/api/nexos-ajustes/abrir") {
    const seccion = ["voz", "gestos", "apariencia", "sistema"].includes(String(cuerpo.seccion)) ? String(cuerpo.seccion) : "voz";
    await abrirVentanaPropia("ajustes", { seccion }, "0,300,90,980,760");
    json(res, 200, { ok: true });
    return;
  }
  if (ruta === "/api/nexos-ajustes/sensibilidad") {
    if (!ajustesNexos.guardarSensibilidad(String(cuerpo.valor ?? ""))) { json(res, 400, { error: "valor: baja, normal o alta" }); return; }
    // nexos-oido la lee al abrir el micrófono: si está escuchando, se reabre para que rija ya.
    if (escucha().preferencia !== "apagada") await correr("systemctl", ["--user", "try-restart", "nexos-oido.service"], { timeoutMs: 10_000 });
    emitir({ tipo: "ajustes_nexos", sensibilidad: ajustesNexos.leerSensibilidad() });
    json(res, 200, { sensibilidad: ajustesNexos.leerSensibilidad() });
    return;
  }
  if (ruta === "/api/nexos-ajustes/probar") {
    // Abre el micrófono unos segundos: solo con la clave de la ventana (lo aprieta la persona en Ajustes).
    const e = escucha();
    const r = await ajustesNexos.probarMicrofono({ segundos: Number(cuerpo.segundos) || 10, escuchaActiva: e.preferencia !== "apagada" && !["pausa", "apagada"].includes(e.estado) });
    registrarEvento("Prueba del micrófono en Ajustes de NexOS", r.texto);
    json(res, r.ok ? 200 : 409, r);
    return;
  }
  if (ruta === "/api/nexos-ajustes/bloqueo") {
    // Apariencia: bloquear la pantalla y a los cuántos minutos (xfconf de la persona: manda sobre lo de fábrica).
    const r = await ajustesNexos.guardarBloqueo({ activo: cuerpo.activo, minutos: cuerpo.minutos });
    if (r.ok) emitir({ tipo: "ajustes_nexos", bloqueo: r.bloqueo });
    json(res, r.ok ? 200 : 400, r);
    return;
  }
  if (ruta === "/api/nexos-ajustes/reiniciar-agentes") {
    // Sistema: el servicio del núcleo, cuando "el sistema de agentes no responde".
    const r = await reiniciarServicio();
    registrarEvento("Reiniciar el sistema de agentes (Ajustes de NexOS)", r.texto);
    emitir({ tipo: "ajustes_nexos", agentes: { estado: estadoServicio() } });
    json(res, r.ok ? 200 : 409, r);
    return;
  }
  json(res, 404, { error: "no existe" });
}

/** Ajuste "Escucha" (spec v3, sección 10b): Apagada (de fábrica), Automática (solo enchufada) o Siempre. "prendida" (el
 *  interruptor de "Más") vuelve al último valor prendido. */
async function cambiarEscucha(preferencia: string): Promise<{ preferencia: string; estado: string } | null> {
  const pref = ajustesNexos.resolverPrendido("escucha", preferencia);
  if (!["apagada", "automatica", "siempre"].includes(pref)) return null;
  // Al apagar, se anota el valor que tenía: prenderla desde «Más» vuelve a él (también lo elegido antes de esta versión).
  ajustesNexos.recordarPrendido("escucha", escucha().preferencia);
  mkdirSync(join(rutas.home, ".config", "nexos"), { recursive: true });
  writeFileSync(join(rutas.home, ".config", "nexos", "escucha"), pref + "\n");
  ajustesNexos.recordarPrendido("escucha", pref);
  if (pref === "apagada") {
    await correr("systemctl", ["--user", "stop", "nexos-oido.service"], { timeoutMs: 10_000 });
    oidoEstado = "";
  } else {
    if (!oidoEstado) oidoEstado = "arrancando";
    await correr("systemctl", ["--user", "start", "nexos-oido.service"], { timeoutMs: 10_000 });
  }
  emitir({ tipo: "oido", ...escucha() });
  return escucha();
}

/** Gestos: "prendidos" (el interruptor de "Más" y "Nexo, prende la cámara") vuelve al último valor prendido. */
function cambiarGestos(cuerpo: Record<string, unknown>) {
  const c = cuerpo.accion === "preferencia" ? { ...cuerpo, valor: ajustesNexos.resolverPrendido("gestos", String(cuerpo.valor ?? "")) } : cuerpo;
  if (c.accion === "preferencia") ajustesNexos.recordarPrendido("gestos", estadoGestos().preferencia);
  const r = pedirGestos(c);
  if (r.ok && c.accion === "preferencia") ajustesNexos.recordarPrendido("gestos", String(c.valor));
  return r;
}

/** "Nexo, prende la escucha" o "la cámara" (criterio 27): una tarjeta en la isla; solo con el botón de la persona. */
async function prenderDesdePedido(que: "escucha" | "camara") {
  return ajustesNexos.prenderConPermiso(que, {
    pedido: pedidoActualId(),
    confirmar: (pid, accion, detalle, op) => pedirConfirmacion(pid, accion, detalle, op),
    aplicar: async () => {
      if (que === "escucha") {
        if (escucha().preferencia === "apagada") await cambiarEscucha("prendida");
        try { unlinkSync(join(rutas.estado, "oido-pausa")); } catch { /* no estaba en pausa */ }
        return "Escucha prendida: di «Hola Nexo» cuando quieras.";
      }
      const g = estadoGestos();
      if (g.preferencia === "apagados") cambiarGestos({ accion: "preferencia", valor: "prendidos" });
      else if (!g.camara) pedirGestos({ accion: "seguir" });
      return "Gestos prendidos: la cámara mira tu mano.";
    },
  });
}

async function api(req: IncomingMessage, res: ServerResponse, u: URL, tipo: Tipo): Promise<void> {
  const ruta = u.pathname;
  const metodo = req.method ?? "GET";

  // Lo que cambia algo (sensibilidad, probar el micrófono) pide la clave de la ventana: acceso.ts lo revisa antes de llegar.
  if (ruta === "/api/nexos-ajustes" || ruta.startsWith("/api/nexos-ajustes/")) { await apiAjustesNexos(req, res, u); return; }
  if (metodo === "GET" && ruta === "/api/interno/agente") { json(res, 200, { agente: agenteActual() }); return; }
  if (metodo === "GET" && ruta === "/api/eventos") { suscribirSse(res); emitir({ tipo: "hola" }); return; }
  if (metodo === "GET" && ruta === "/api/estado") { json(res, 200, { ...estadoGeneral(), recientes: recientes(20), titulo: TITULO, microfono: modoMicrofono(), modo: modoDeLaVentana(), saludo, vidrio: vidrio(), escucha: escucha(), dock: dockLado(), sugerencias: sugerenciasPendientes(), bienvenida: bienvenidaPendiente(), gestos: estadoGestos(), prueba: modoPrueba.activo() ? AVISO_PRUEBA : undefined, pruebaDisponible: modoPrueba.disponible || undefined, alarma: alarmaVigente(), grabando: grabando(), modeloFabrica: preparacion() ?? undefined, cambios: listaCambios() }); return; }
  if (metodo === "GET" && (ruta === "/api/motores" || ruta === "/api/motors")) { json(res, 200, await motoresEstado()); return; }
  // Elegir el modelo dentro de cada motor (docs/elegir-modelo-spec.md): lo que muestra el selector.
  if (metodo === "GET" && ruta === "/api/modelos") { json(res, 200, await datosSelector()); return; }
  if (metodo === "GET" && ruta === "/api/historial") {
    // Las últimas conversaciones, para la isla (decisión del 10-dic: 5 en la isla y "Ver todo" abre la
    // app en #/conversaciones). Cada una con el id con que la app la abre y, si ya terminó, el estado que anotó el núcleo
    // (el mismo que muestra la app: "Ahora no", "Pidió permiso"…); sin eso, la isla abre la lista y muestra el del panel.
    // El historial completo, con buscador, filtros y exportar, vive en la app.
    const filas = recientes(Math.min(10, Math.max(1, Number(u.searchParams.get("tam") ?? 5) || 5)));
    const turnos = deTurnos(filas.map((p) => ({ id: p.id, agente: p.agente ?? AGENTE })));
    json(res, 200, { items: filas.map((p) => {
      const terminado = ["hecho", "error", "parado"].includes(p.estado);
      const t = turnos.get(p.id);
      return {
        id: p.id, texto: p.texto, estado: p.estado, creado: p.creado, motor: p.motor, modeloNombre: p.modeloNombre, lugar: p.lugar,
        directo: p.directo, deshecho: p.deshecho, deshacer: terminado && !!p.punto && !p.deshecho,
        agente: p.agente ?? AGENTE, conversacion: t?.conversacion, ...(terminado && t ? { estadoTurno: t.estado } : {}),
      };
    }) });
    return;
  }
  if (metodo === "GET" && ruta === "/api/pedido") {
    const id = u.searchParams.get("id") ?? "";
    const p = recientes(50).find((x) => x.id === id) ?? buscarPorId(id);
    if (!p) { json(res, 404, { error: "no existe ese pedido" }); return; }
    json(res, 200, p);
    return;
  }
  if (metodo === "GET" && ruta === "/api/paso") {
    const s = detallePaso(u.searchParams.get("pedido") ?? "", u.searchParams.get("paso") ?? "");
    if (!s) { json(res, 404, { error: "no existe ese paso" }); return; }
    json(res, 200, s);
    return;
  }
  if (metodo === "GET" && ruta === "/api/captura") {
    const nombre = basename(u.searchParams.get("archivo") ?? "");
    const ruta2 = resolve(rutas.capturas, nombre);
    if (!/^captura-[\w-]+\.(png|jpg)$/.test(nombre) || !existsSync(ruta2)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "Content-Type": nombre.endsWith(".png") ? "image/png" : "image/jpeg", "Cache-Control": "private, max-age=3600" });
    res.end(readFileSync(ruta2));
    return;
  }
  if (metodo !== "POST") { json(res, 404, { error: "no existe" }); return; }

  if (ruta === "/api/microfono") {
    const c = await leerJson(req);
    if (c.accion === "inicio") {
      if (c.accion === "inicio" && modoMicrofono() === "navegador") { await ajustarEntrada(); json(res, 200, { ok: true, navegador: true }); return; }
      const r = await iniciarMic({
        automatico: c.automatico === true,
        emitir,
        alCortar: (motivo) => { void cerrarMic(motivo === "sin_voz", motivo); },
      });
      if (r.ok) emitir({ tipo: "microfono", estado: "escuchando", automatico: c.automatico === true });
      json(res, r.ok ? 200 : 409, r);
      return;
    }
    if (c.accion === "automatico") {
      json(res, 200, { ok: pasarAAutomatico((motivo) => { void cerrarMic(motivo === "sin_voz", motivo); }) });
      return;
    }
    json(res, 200, await cerrarMic(c.descartar === true, "manual"));
    return;
  }
  if (ruta === "/api/interno/oido") { await deOido(req, res); return; }
  if (ruta === "/api/audio" || ruta === "/api/voice") {
    const audio = await leerCuerpo(req, 25_000_000);
    try { json(res, 200, await transcribir(audio)); } catch (e) { json(res, 422, { error: String((e as Error).message ?? e) }); }
    return;
  }

  const cuerpo = await leerJson(req);
  // Lo que solo hace la persona desde la isla: con la clave interna (la del archivo) no se puede (acceso.ts).
  const permiso = permitido(tipo, metodo, ruta, cuerpo);
  if (!permiso.ok) { json(res, permiso.codigo, { error: permiso.error }); return; }
  if (ruta === "/api/hablar") {
    try {
      const wav = await hablar(String(cuerpo.texto ?? ""));
      // Lo que se va a leer, para reconocer su eco si "Hola Nexo" llega mientras suena (spec de la voz, 3.3). Cuándo
      // suena lo avisa la ventana (/api/hablando); la duración solo sirve de tope si la ventana no avisa el final.
      const porSegundo = wav.length > 44 ? wav.readUInt32LE(28) : 0;
      habla.preparar(String(cuerpo.texto ?? ""), porSegundo > 0 ? ((wav.length - 44) / porSegundo) * 1000 : 0);
      res.writeHead(200, { "Content-Type": "audio/wav", "Cache-Control": "no-store" });
      res.end(wav);
    } catch (e) { json(res, 422, { error: String((e as Error).message ?? e) }); }
    return;
  }
  switch (ruta) {
    case "/api/hablando": {
      // La ventana avisa cuando la voz de NexOS empieza a sonar y cuando termina, se corta o se pausa.
      const sonando = cuerpo.hablando === true;
      if (!sonando && vozRetenida && detectadoEn) {
        console.log(`oido: voz de NexOS cortada a ${Date.now() - detectadoEn} ms de la detección`);
        detectadoEn = 0;
      }
      habla.cambiar(sonando);
      json(res, 200, { ok: true });
      return;
    }
    case "/api/interno/decir": {
      // Que la isla diga un texto con su voz (pruebas de la voz, criterios 8 a 11).
      const texto = String(cuerpo.texto ?? "").slice(0, 1200).trim();
      if (!texto) { json(res, 400, { error: "falta el texto" }); return; }
      emitir({ tipo: "decir", texto });
      json(res, 200, { ok: true });
      return;
    }
    case "/api/vidrio": {
      // Ajuste "Vidrio" (spec v3, sección 10b): Automático, Siempre o Nunca; nexos-vidrio aplica el nivel sin reiniciar la sesión.
      const pref = String(cuerpo.preferencia ?? "");
      if (!["automatico", "siempre", "nunca"].includes(pref)) { json(res, 400, { error: "preferencia: automatico, siempre o nunca" }); return; }
      mkdirSync(join(rutas.home, ".config", "nexos"), { recursive: true });
      writeFileSync(join(rutas.home, ".config", "nexos", "vidrio"), pref + "\n");
      await correr("nexos-vidrio", [], { timeoutMs: 20_000, env: entornoX() });
      // La isla (bienvenida) y Ajustes de NexOS muestran el mismo valor.
      emitir({ tipo: "vidrio", ...vidrio() });
      json(res, 200, vidrio());
      return;
    }
    case "/api/escucha": {
      // Apagada, Automática, Siempre, o "prendida" (el interruptor de "Más": el último valor prendido).
      const r = await cambiarEscucha(String(cuerpo.preferencia ?? ""));
      if (!r) { json(res, 400, { error: "preferencia: apagada, automatica, siempre o prendida" }); return; }
      json(res, 200, r);
      return;
    }
    case "/api/interno/encender": {
      // "Nexo, prende la escucha" o "la cámara", desde un pedido (herramientas escucha y gestos, y órdenes directas):
      // pregunta en la isla y solo prende con el botón de la persona (criterio 27).
      const que = cuerpo.que === "camara" ? "camara" : cuerpo.que === "escucha" ? "escucha" : null;
      if (!que) { json(res, 400, { error: "que: escucha o camara" }); return; }
      const r = await prenderDesdePedido(que);
      json(res, r.ok ? 200 : 409, r);
      return;
    }
    case "/api/equipo/borrador": {
      // Borrador de un agente (núcleo, pedido 8): Crear sin abrir la app, o Ajustar en la app.
      const propuesta = String(cuerpo.propuesta ?? "");
      try { json(res, 200, { texto: await crearDesdeBorrador(propuesta) }); } catch (e) { json(res, 409, { error: String((e as Error).message ?? e) }); }
      return;
    }
    case "/api/agentes": {
      // La app de agentes (sección 10g): la abre nexos-agentes en su propio scope (sobrevive a un reinicio del panel), en
      // la sección pedida (el pase la deja en /#<ruta>). Si ya está abierta, se la trae al frente y se deja la sección en
      // <raíz>/panel/app-ir-a.json: el servicio del núcleo lo mira cada 2 s y la app navega sola (el panel no maneja el
      // Chromium de esa ventana).
      // Una conversación del historial de la isla: "<agente>-<n>", el id con que la app la abre
      // (#/conversaciones/<agente>-<n>; la misma forma sirve para el pase y para app-ir-a.json).
      const conversacion = typeof cuerpo.conversacion === "string" && /^[a-z0-9][a-z0-9-]{0,24}-\d{1,9}$/.test(cuerpo.conversacion) ? cuerpo.conversacion : "";
      const ruta = String(cuerpo.ruta ?? "/equipo").replace(/[^\w/-]/g, "") + (conversacion ? `/${conversacion}` : "");
      if (await traerAgentes(ruta)) { json(res, 200, { ok: true, abierta: true }); return; }
      const h = spawn("systemd-run", ["--user", "--scope", "--collect", "--quiet", "--unit", `nexos-agentes-${Date.now()}`,
        "/run/current-system/sw/bin/nexos-agentes", "--ruta", ruta], { env: entornoX(), stdio: "ignore", detached: true });
      h.unref();
      json(res, 200, { ok: true });
      return;
    }
    case "/api/interno/aviso": {
      // Mantenimiento de la memoria (nexos-eco-mantener) y los avisos graves del vigía (conciencia de la máquina, 2.4): una
      // línea en la isla, una vez por problema. "ver": la sección de la app Agentes que abre el botón Ver (#/nexo/equipo).
      const texto = String(cuerpo.texto ?? "").slice(0, 200);
      const ver = typeof cuerpo.ver === "string" && /^\/[a-z0-9][a-z0-9/_-]{0,80}$/.test(cuerpo.ver) ? cuerpo.ver : undefined;
      // Con la clave interna lo puede mandar cualquier programa que la tenga: la isla lo marca "de otro programa"
      // (auditoría final, B2), así un texto inventado no pasa por un aviso de NexOS.
      if (texto) emitir({ tipo: "aviso_sistema", texto, deOtroPrograma: true, ...(ver ? { ver } : {}) });
      json(res, 200, { ok: true });
      return;
    }
    case "/api/sugerencia": {
      // Respuesta a "El vidrio está frenando el equipo. ¿Lo bajo?" (o la escucha): una vez por ajuste (criterio 23).
      const ajuste = String(cuerpo.ajuste ?? "");
      if (ajuste !== "vidrio" && ajuste !== "escucha") { json(res, 400, { error: "ajuste: vidrio o escucha" }); return; }
      const texto = await responderSugerencia(ajuste, cuerpo.respuesta === "si", entornoX());
      emitir({ tipo: "sugerencia_cerrada", ajuste });
      emitir({ tipo: "oido", ...escucha() });
      json(res, 200, { texto, vidrio: vidrio(), escucha: escucha() });
      return;
    }
    case "/api/interno/sugerencia-prueba": {
      // Para el control del criterio 23: fuerza el umbral. Devuelve si se ofreció (no se ofrece dos veces).
      const ajuste = String(cuerpo.ajuste ?? "");
      if (ajuste !== "vidrio" && ajuste !== "escucha") { json(res, 400, { error: "ajuste: vidrio o escucha" }); return; }
      json(res, 200, { ofrecida: ofrecer(ajuste) });
      return;
    }
    case "/api/dock": {
      // Ajuste "Dock" (spec v3, criterio 14): abajo (de fábrica) o a la izquierda, en vivo y sin reiniciar la sesión.
      const lado = String(cuerpo.lado ?? "");
      if (!["abajo", "izquierda"].includes(lado)) { json(res, 400, { error: "lado: abajo o izquierda" }); return; }
      const r = await correr("nexos-escritorio", ["--dock", lado], { timeoutMs: 15_000, env: entornoX() });
      if (r.codigo === 0) emitir({ tipo: "dock", lado: dockLado() });
      json(res, r.codigo === 0 ? 200 : 500, r.codigo === 0 ? { lado: dockLado() } : { error: (r.error || r.salida).trim().slice(-200) });
      return;
    }
    case "/api/escucha/pausa": {
      // Clic en el micrófono de la isla o Super+Mayús+M: pausa hasta que la persona la saque (nexos-oido cierra el micrófono).
      const f = join(rutas.estado, "oido-pausa");
      const pausar = typeof cuerpo.pausa === "boolean" ? cuerpo.pausa : !existsSync(f);
      // Sacar la pausa es prender el micrófono: con la clave interna (el atajo Super+Mayús+M, o un agente) no se puede.
      // La isla viene al frente y lo dice; el botón del micrófono está ahí mismo (revisión 3).
      if (!pausar && tipo !== "ventana") {
        await alternar(TOKEN, true).catch(() => {});
        emitir({ tipo: "aviso_sistema", texto: TEXTO_REANUDAR });
        json(res, 403, { error: TEXTO_REANUDAR, ...escucha(), pausa: true });
        return;
      }
      if (pausar) writeFileSync(f, new Date().toISOString() + "\n");
      else { try { unlinkSync(f); } catch { /* ya no estaba */ } }
      json(res, 200, { ...escucha(), pausa: pausar });
      return;
    }
    case "/api/bienvenida": {
      writeFileSync(join(rutas.estado, "bienvenida-vista"), new Date().toISOString() + "\n");
      json(res, 200, { ok: true });
      return;
    }
    case "/api/ask": {
      saludo = "";
      if (bienvenidaPendiente()) writeFileSync(join(rutas.estado, "bienvenida-vista"), new Date().toISOString() + "\n");
      const texto = String(cuerpo.texto ?? cuerpo.text ?? "").trim();
      if (!texto) { json(res, 400, { error: "falta el texto" }); return; }
      // Un pedido que no viene de la isla (otro programa con la clave interna) no lleva el origen de la persona.
      flujoDePedido(res, texto, cuerpo.motor ? String(cuerpo.motor) : undefined, cuerpo.directo === false, tipo !== "ventana");
      return;
    }
    case "/api/pedido": {
      const texto = String(cuerpo.texto ?? "").trim();
      if (!texto) { json(res, 400, { error: "falta el texto" }); return; }
      const p = encolar(texto, cuerpo.motor ? String(cuerpo.motor) : undefined, cuerpo.voz === true, undefined, false, tipo !== "ventana");
      json(res, 200, { id: p.id, motor: p.motor, estado: p.estado });
      return;
    }
    case "/api/parar": case "/api/stop": json(res, 200, parar()); return;
    case "/api/deshacer": case "/api/undo": {
      const r = await deshacerPedido(cuerpo.id ? String(cuerpo.id) : undefined, cuerpo.confirmar === true || ruta === "/api/undo" && cuerpo.confirmar !== false);
      json(res, r.ok ? 200 : 409, r);
      return;
    }
    case "/api/confirmar": {
      const ok = responderConfirmacion(String(cuerpo.id ?? ""), cuerpo.respuesta === "permitir" || cuerpo.permitir === true, cuerpo.respuesta === "nunca");
      json(res, ok ? 200 : 404, { ok });
      return;
    }
    case "/api/interno/pendiente": {
      // Para el MCP: mientras la persona tiene una tarjeta por contestar, el mouse y el teclado del agente esperan.
      json(res, 200, { pendiente: estadoGeneral().confirmaciones.length > 0 });
      return;
    }
    case "/api/interno/freno": {
      // Lo llama nexos-freno (el gancho de Claude y Codex) cuando la herramienta puede necesitar permiso: decide con el
      // contexto del pedido (si leyó páginas) y, si hace falta, pregunta en la isla.
      const pid = pedidoActualId();
      if (!pid) { json(res, 409, { permitido: false, error: "no hay pedido en curso" }); return; }
      const entrada = (cuerpo.entrada && typeof cuerpo.entrada === "object" ? cuerpo.entrada : {}) as Record<string, unknown>;
      // El gancho manda la carpeta de trabajo (para leer un guion con ruta relativa) y su motivo, que vale de piso: el
      // panel suma contexto (si el pedido leyó páginas) pero nunca deja pasar lo que el gancho frenó.
      const motivo = frenoDelPedido(String(cuerpo.herramienta ?? ""), entrada, typeof cuerpo.cwd === "string" ? cuerpo.cwd : undefined)
        ?? (typeof cuerpo.motivo === "string" && cuerpo.motivo ? cuerpo.motivo.slice(0, 200) : null);
      if (!motivo) { json(res, 200, { permitido: true, motivo: null }); return; }
      // Con la puerta única, sudo y los ayudantes de administrador no van por la tarjeta vieja (auditoría final, M2).
      const orden = Array.isArray(entrada.command) ? (entrada.command as unknown[]).map(String).join(" ") : String(entrada.command ?? entrada.cmd ?? entrada.CommandLine ?? entrada.commandLine ?? "");
      if (orden && niegaSudo(orden, motivo)) { json(res, 200, { permitido: false, negado: true, motivo: NO_POR_LA_TERMINAL }); return; }
      // Algo que maneja el mouse, el teclado o las ventanas, con una tarjeta ya esperando a la persona: podría apretar
      // "Permitir" en ella. No se pregunta otra vez: no corre (revisión 3, 3.2).
      if (motivo.includes(MOTIVO_ENTRADA) && estadoGeneral().confirmaciones.length > 0) {
        json(res, 200, { permitido: false, motivo: `${motivo}, con una pregunta esperando en la isla` });
        return;
      }
      const que = String(entrada.command ?? entrada.cmd ?? entrada.file_path ?? entrada.path ?? entrada.titulo ?? JSON.stringify(entrada)).slice(0, 400);
      // Tope corto (revisión 1, 1.3): la tarjeta se cierra sola como "no" antes de que venza el gancho del motor, que si
      // vence deja correr la herramienta.
      const ok = await pedirConfirmacion(pid, `${String(cuerpo.motor ?? "Un motor")}: algo que ${motivo}`, que, TOPE_PREGUNTA_GANCHO_MS);
      json(res, 200, { permitido: ok, motivo });
      return;
    }
    case "/api/interno/prueba/clave": { const r = await modoPrueba.pedir(String(cuerpo.firma ?? "")); json(res, r.ok ? 200 : 403, r); return; }
    case "/api/prueba/armar": json(res, 200, modoPrueba.armarDesdeLaVentana()); return;
    case "/api/interno/prueba/terminar": json(res, 200, modoPrueba.terminar()); return;
    case "/api/interno/precalentar": {
      // Para las pruebas que le hablan a Ollama directo (tests/tool_calling.py): al terminar, el Local vuelve a su prefijo.
      void precalentarAhora();
      json(res, 200, { ok: true });
      return;
    }
    case "/api/interno/conector": {
      // nexos-conector <orden> (el Local por comando): la herramienta conector con las tarjetas del pedido en curso.
      const pid = pedidoActualId();
      const ctx: Contexto = {
        imagenAlModelo: false,
        confirmar: (accion, detalle, op) => (pid ? pedirConfirmacion(pid, accion, detalle, op) : Promise.resolve(false)),
      };
      const r = await accionConector({ accion: cuerpo.accion, nombre: cuerpo.nombre, herramienta: cuerpo.herramienta, datos: cuerpo.datos }, ctx, instaladorCon(ctx));
      json(res, 200, r);
      return;
    }
    case "/api/interno/herramienta": {
      // C3, una sola puerta: lo que cambia lo instalado, pedido por el MCP de Claude o Codex (otro proceso),
      // corre acá, donde está la puerta del núcleo, con las tarjetas del pedido en curso. La respuesta tarda lo que tarde la
      // persona en contestar y la instalación: la cabecera va enseguida y un espacio cada 30 s (el fetch del MCP corta a
      // los 5 minutos sin datos).
      const nombre = String(cuerpo.nombre ?? "");
      const args = cuerpo.args && typeof cuerpo.args === "object" && !Array.isArray(cuerpo.args) ? cuerpo.args as Record<string, unknown> : {};
      const h = herramientas.find((x) => x.nombre === nombre);
      if (!h || !vaPorElPanel(nombre, args)) { json(res, 400, { error: "solo las herramientas que cambian lo instalado" }); return; }
      const pid = pedidoActualId();
      const ctx: Contexto = {
        imagenAlModelo: false, agente: agenteActual(), antesDePantalla: achicar,
        confirmar: (accion, detalle, op) => (pid ? pedirConfirmacion(pid, accion, detalle, op) : Promise.resolve(false)),
      };
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      const latido = setInterval(() => res.write(" "), 30_000);
      try {
        const r = await h.ejecutar(args, ctx);
        res.end(JSON.stringify({ ok: r.ok, texto: r.texto, ...(r.generacion !== undefined ? { generacion: r.generacion } : {}) }));
      } catch (e) {
        res.end(JSON.stringify({ ok: false, texto: `NO SE PUDO: ${String((e as Error)?.message ?? e).slice(0, 300)}` }));
      } finally { clearInterval(latido); }
      return;
    }
    case "/api/interno/confirmar": {
      // Lo llama el servidor MCP cuando un CLI usa pedir_confirmacion (o el mouse detecta al usuario).
      const pid = pedidoActualId();
      if (!pid) { json(res, 409, { permitido: false, error: "no hay pedido en curso" }); return; }
      let nunca = false;
      // Botones fijos (auditoría final, B1): solo los nombres que usan las herramientas; otro texto queda en "Permitir" y
      // "No". Y lo que se conteste acá no cuenta para instalar: instalar y quitar van por la puerta del núcleo, en el panel
      // (/api/interno/herramienta), así que un "no" plantado desde afuera no corta las instalaciones del pedido.
      const boton = (k: "si" | "no" | "nunca") => (typeof cuerpo[k] === "string" && BOTONES[k].includes(String(cuerpo[k])) ? String(cuerpo[k]) : undefined);
      let vencida: "tiempo" | "otro_pedido" | false = false;
      const permitido = await pedirConfirmacion(pid, String(cuerpo.accion ?? ""), String(cuerpo.detalle ?? ""),
        { si: boton("si"), no: boton("no"), nunca: boton("nunca"), alNunca: () => { nunca = true; }, alVencer: (m) => { vencida = m ?? "tiempo"; } });
      json(res, 200, { permitido, nunca, vencida });
      return;
    }
    case "/api/motor": {
      try {
        const a = guardarAjustes({ motor: String(cuerpo.motor ?? "") });
        // Con 16 GB o más, el Local no se descarga al elegir otro motor: volver no cuesta un reproceso (spec del Local, 2.3).
        if (a.motor === "local") void precalentar(); else void descargarAlCambiarDeMotor();
        json(res, 200, a);
      } catch (e) { json(res, 400, { error: String((e as Error).message) }); }
      return;
    }
    // Elegir el modelo (spec de elegir modelo): el de un motor, los del Local (bajar y borrar) y el servidor de la empresa.
    // La clave del servidor llega solo en /api/servidor/guardar o /probar y no se devuelve ni se anota nunca.
    case "/api/modelo": json(res, 200, await elegirModelo(String(cuerpo.motor ?? ""), String(cuerpo.modelo ?? ""), cuerpo.confirmado === true)); return;
    case "/api/modelos/vista": listaViejaVista(); json(res, 200, { ok: true }); return;
    case "/api/local/previa": json(res, 200, await previaBajar(String(cuerpo.modelo ?? ""))); return;
    case "/api/local/bajar": json(res, 200, await empezarBajar(String(cuerpo.modelo ?? ""), cuerpo.forzar === true)); return;
    case "/api/local/cancelar": json(res, 200, cancelarBajar()); return;
    case "/api/local/borrar": json(res, 200, await borrarModelo(String(cuerpo.modelo ?? ""))); return;
    case "/api/local/licencia": json(res, 200, await verLicencia(String(cuerpo.modelo ?? ""))); return;
    case "/api/servidor/probar": json(res, 200, await probarServidor(cuerpo as Record<string, string>)); return;
    case "/api/servidor/guardar": json(res, 200, await guardarServidor(cuerpo as Record<string, string>)); return;
    case "/api/servidor/borrar": json(res, 200, borrarServidor(String(cuerpo.id ?? ""))); return;
    case "/api/servidor/tarjeta": tarjetaVista(String(cuerpo.id ?? "")); json(res, 200, { ok: true }); return;
    case "/api/ajustes": {
      const cambios: { revisarVoz?: boolean; hablar?: "siempre" | "si_hable" | "nunca"; saltarAnuncios?: boolean; volumenVoz?: number } = {};
      if (typeof cuerpo.revisarVoz === "boolean") cambios.revisarVoz = cuerpo.revisarVoz;
      if (typeof cuerpo.saltarAnuncios === "boolean") cambios.saltarAnuncios = cuerpo.saltarAnuncios;
      // "prendido" (el interruptor de "Más"): el último valor prendido.
      const hablar = ajustesNexos.resolverPrendido("hablar", String(cuerpo.hablar ?? ""));
      if (hablar === "siempre" || hablar === "si_hable" || hablar === "nunca") {
        ajustesNexos.recordarPrendido("hablar", ajustes.hablar);
        cambios.hablar = hablar;
        ajustesNexos.recordarPrendido("hablar", hablar);
      }
      // El volumen de la voz de NexOS, sobre el del equipo (Ajustes de NexOS).
      if (typeof cuerpo.volumenVoz === "number" && Number.isFinite(cuerpo.volumenVoz)) cambios.volumenVoz = Math.max(0, Math.min(100, Math.round(cuerpo.volumenVoz)));
      json(res, 200, guardarAjustes(cambios));
      return;
    }
    case "/api/conversacion/nueva": nuevaConversacion(cuerpo.motor ? String(cuerpo.motor) : undefined); json(res, 200, { ok: true }); return;
    // M3: el inicio de sesión desde la isla (la persona tocó "Iniciar sesión"), sin terminal.
    case "/api/sesion": {
      const conexion = String(cuerpo.motor ?? cuerpo.conexion ?? "");
      const accion = String(cuerpo.accion ?? "estado");
      if (accion === "iniciar") { json(res, 200, await iniciarSesionMotor(conexion)); return; }
      if (accion === "codigo") { json(res, 200, sesiones.codigo(conexion, String(cuerpo.codigo ?? "")) ?? sinSesion()); return; }
      if (accion === "cancelar") { json(res, 200, sesiones.cancelar(conexion) ?? sinSesion()); return; }
      if (accion === "abrir") {
        // El enlace del inicio de sesión, en el navegador (navegador-puente lo abre en el normal, no en el que maneja el agente).
        const r = sesiones.estado(conexion);
        if (!r?.enlace) { json(res, 409, { error: "todavía no hay un enlace" }); return; }
        await abrirUrl(r.enlace);
        json(res, 200, r);
        return;
      }
      json(res, 200, sesiones.estado(conexion) ?? sinSesion());
      return;
    }
    // M4: cancelar un cambio del sistema trabado, desde la isla: con la tarjeta del panel.
    case "/api/sistema/cancelar": {
      const c = listaCambios().find((x) => x.id === String(cuerpo.id ?? "")) ?? listaCambios()[0];
      if (!c) { json(res, 409, { ok: false, texto: "No hay ningún cambio del sistema en curso." }); return; }
      const si = await pedirConfirmacion(`cancelar-${c.id}`, `Cancelar: ${c.que}`, "El sistema queda como estaba antes de este cambio.\nLo que ya se bajó no se usa.",
        { si: "Cancelar el cambio", no: "Seguir", topeMs: 2 * 60_000 });
      if (!si) { json(res, 200, { ok: false, texto: "Sigue el cambio." }); return; }
      const r = await cancelarCambio({ id: c.id }, pararTrabajo);
      registrarEvento(`Cancelar: ${c.que}`, r.texto);
      json(res, r.ok ? 200 : 409, r);
      return;
    }
    case "/api/ventana": {
      const accion = String(cuerpo.accion ?? cuerpo.modo ?? "");
      const m = (ALIAS_MODO[accion] ?? accion) as ModoVentana;
      if (["reposo", "actividad", "caja", "respuesta", "guia"].includes(m)) {
        await modo(m, { alto: typeof cuerpo.alto === "number" ? cuerpo.alto : undefined, enfocar: cuerpo.enfocar === true, ancho: typeof cuerpo.ancho === "number" ? cuerpo.ancho : undefined });
        json(res, 200, { ok: true, modo: m });
        return;
      }
      if (accion === "traer" || accion === "escuchar") {
        const t0 = Date.now();
        // Una isla que perdió su clave (se recargó la página) no se reconecta sola: se reabre con un código nuevo.
        if (!hayVentanaConectada()) await abrir(TOKEN, true).catch(() => {});
        const r = await alternar(TOKEN, accion === "escuchar");
        if (accion === "escuchar" && tipo !== "ventana") {
          // Con la clave interna (el atajo Super+Mayús+Espacio) el micrófono se abre solo con la isla a la vista y
          // conectada, que muestra el punto rojo mientras escucha; es una toma sola que se corta sola (2 s de silencio,
          // 6 s sin voz o 30 s) y queda en el historial (revisión 3).
          for (let i = 0; i < 30 && !hayVentanaConectada(); i++) await esperarMs(100);
          if (!hayVentanaConectada()) { json(res, 409, { ...r, error: "la isla no está a la vista: no se abre el micrófono" }); return; }
          registrarEvento("Micrófono abierto con el atajo de teclado", "Una toma sola, que se corta sola. Lo pidió un programa con la clave interna (el atajo Super+Mayús+Espacio).");
        }
        if (r.modo !== "reposo") apertura(Date.now() - t0);
        if (r.modo !== "reposo") emitir({ tipo: accion === "escuchar" ? "escuchar" : "foco" });
        if (accion === "escuchar" && modoMicrofono() === "servidor" && !grabando()) {
          const m = await iniciarMic({ automatico: true, emitir, alCortar: (motivo) => { void cerrarMic(motivo === "sin_voz", motivo); } });
          if (m.ok) emitir({ tipo: "microfono", estado: "escuchando", automatico: true });
        }
        json(res, 200, r);
        return;
      }
      json(res, 400, { error: "accion: reposo, actividad, caja, respuesta, guia, traer o escuchar" });
      return;
    }
    case "/api/gestos": json(res, 200, cambiarGestos(cuerpo)); return;
    case "/api/interno/achicar": await achicar(); json(res, 200, { ok: true, modo: modoDeLaVentana() }); return;
    case "/api/sonido": {
      // "No encuentro un micrófono" y "Cambiar" de Ajustes de NexOS: abre el sonido del sistema (pavucontrol) en su propio
      // scope, en la pestaña de la entrada o de la salida. NexOS usa lo que se elija ahí.
      const h = spawn("systemd-run", ["--user", "--scope", "--collect", "--quiet", "--unit", `nexos-sonido-${Date.now()}`, "/run/current-system/sw/bin/pavucontrol", `--tab=${ajustesNexos.pestanaSonido(cuerpo.que)}`], { env: entornoX(), stdio: "ignore", detached: true });
      h.unref();
      json(res, 200, { ok: true });
      return;
    }
  }
  json(res, 404, { error: "no existe" });
}

// ---------- Servidor ----------

const servidor = createServer(async (req, res) => {
  try {
    const u = new URL(req.url ?? "/", `http://127.0.0.1:${PUERTO}`);
    const motivo = rechazoDeOrigen(req);
    if (motivo) { json(res, 403, { error: motivo }); return; }
    if (u.pathname === "/api/ventana/clave" && req.method === "POST") {
      // La isla canjea su código de un solo uso por la clave de la ventana y la de lectura.
      const c = await leerJson(req);
      const codigo = String(c.codigo ?? "");
      const vencido = acceso.vencido(codigo);
      const r = acceso.canjear(codigo);
      if (!r) {
        json(res, 403, { error: "código gastado o vencido: NexOS reabre la isla con uno nuevo" });
        // Gastado o desconocido: alguien lo usó antes o lo está adivinando. Vencido sin usar: solo se reabre la isla.
        if (codigo && !vencido) await alarmaDeCanje();
        else if (vencido) await abrir(TOKEN, true).catch(() => {});
        return;
      }
      ponerGalleta(res, r.lectura);
      json(res, 200, r);
      return;
    }
    if (u.pathname === "/api/ventana/reabrir" && req.method === "POST") {
      // Una isla que se recargó ya no tiene código ni claves: pide que la reabran con un código nuevo. No es alarma. Sin
      // clave (no la tiene), así que solo si no hay otra isla conectada y como mucho una vez cada 10 s.
      if (!hayVentanaConectada() && Date.now() - ultimaReapertura >= 10_000) {
        ultimaReapertura = Date.now();
        void abrir(TOKEN, true).catch(() => {});
        json(res, 202, { ok: true });
      } else json(res, 429, { ok: false });
      return;
    }
    if (u.pathname === "/api/nexos-ajustes/canje" && req.method === "POST") {
      // La ventana Ajustes de NexOS cambia su código de un solo uso por la clave de la ventana y la de lectura (la misma
      // regla que la isla: un código gastado es alarma; uno vencido, no). No reabre la isla.
      const codigo = String((await leerJson(req)).codigo ?? "");
      const vencido = acceso.vencido(codigo);
      const r = acceso.canjear(codigo);
      if (!r) {
        json(res, 403, { error: "código gastado o vencido: abre Ajustes de NexOS de nuevo desde la isla" });
        if (codigo && !vencido) await alarmaDeCanje();
        return;
      }
      ponerGalleta(res, r.lectura);
      json(res, 200, r);
      return;
    }
    if (u.pathname.startsWith("/api/")) {
      const tipo = acceso.tipo(req.headers["x-nexos-token"] as string | undefined, galletaDeLectura(req.headers.cookie));
      // Antes de leer el cuerpo: la clave, la de lectura solo lee y lo que pide la ventana siempre. Lo que depende del
      // cuerpo (apagar la escucha, pausar los gestos, "confirmado") lo revisa api() después de leerlo.
      const p = permitido(tipo, req.method ?? "GET", u.pathname, null);
      if (!p.ok) { json(res, p.codigo, { error: p.error }); return; }
      await api(req, res, u, tipo!);
      return;
    }
    if (req.method !== "GET") { res.writeHead(405); res.end(); return; }
    if (u.pathname === "/" || u.pathname === "/index.html") { servirUi(res, "index.html"); return; }
    if (["/app.js", "/estilo.css", "/icono.svg", "/ajustes.js", "/ajustes.css"].includes(u.pathname)) { servirUi(res, u.pathname.slice(1)); return; }
    if (u.pathname === "/ajustes") { servirUi(res, "ajustes.html"); return; }
    // Animaciones e imágenes fijas de la guía de gestos (spec de gestos 12.3): solo se piden con la guía abierta.
    const animacion = /^\/gestos\/([a-z_]+)\.(webm|webp)$/.exec(u.pathname);
    if (animacion) {
      const ruta = join(rutas.ui, "gestos", `${animacion[1]}.${animacion[2]}`);
      if (!existsSync(ruta)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { "Content-Type": animacion[2] === "webm" ? "video/webm" : "image/webp", "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" });
      res.end(readFileSync(ruta));
      return;
    }
    res.writeHead(404); res.end();
  } catch (e) {
    if (!res.headersSent) json(res, 500, { error: String((e as Error)?.message ?? e) });
    else res.end();
  }
});

alCambiar((m) => emitir({ tipo: "ventana", modo: m }));

/** Gesto "palma hacia arriba": NexOS abierto y escuchando, como Super+Mayús+Espacio. */
async function abrirEscuchando(): Promise<void> {
  const r = await alternar(TOKEN, true);
  if (r.modo !== "reposo") emitir({ tipo: "escuchar" });
  if (modoMicrofono() === "servidor" && !grabando()) {
    const m = await iniciarMic({ automatico: true, emitir, alCortar: (motivo) => { void cerrarMic(motivo === "sin_voz", motivo); } });
    if (m.ok) emitir({ tipo: "microfono", estado: "escuchando", automatico: true });
  }
}

/** Vidrio: preferencia del usuario y nivel aplicado (los escribe nexos-vidrio). */
function vidrio(): { preferencia: string; nivel: string; aceleracion: boolean } {
  const leer = (f: string, d: string) => { try { return readFileSync(f, "utf8").trim() || d; } catch { return d; } };
  return {
    preferencia: leer(join(rutas.home, ".config", "nexos", "vidrio"), "automatico"),
    nivel: leer(join(rutas.estado, "vidrio-nivel"), "apagado"),
    aceleracion: leer(join(rutas.estado, "aceleracion"), "si") === "si",
  };
}

function dockLado(): string {
  try { return readFileSync(join(rutas.home, ".config", "nexos", "dock"), "utf8").trim() === "izquierda" ? "izquierda" : "abajo"; } catch { return "abajo"; }
}

/** Escucha "Hola Nexo": preferencia (la elige la persona) y lo que informa nexos-oido. */
let oidoEstado = "";
let oidoAbrioIsla = false;
// La voz de NexOS (spec de la voz, parte B): la ventana avisa cuándo suena; el archivo "hablando" lo lee nexos-oido.
const habla = new Habla(join(rutas.runtime, "hablando"));
const guardian = new GuardianToma();
let vozRetenida = false;              // la voz se pausó al oír "Hola Nexo": vuelve si fue falso, si no se descarta
let vozAlOir: string | null = null;   // lo que NexOS decía al oír la frase, para reconocer su eco
let detectadoEn = 0;                  // cuándo detectó nexos-oido (para anotar en cuánto se cortó la voz)

function escucha(): { preferencia: string; estado: string } {
  let pref = "apagada";
  try { pref = readFileSync(join(rutas.home, ".config", "nexos", "escucha"), "utf8").trim() || "apagada"; } catch { /* de fábrica */ }
  if (pref !== "apagada" && !oidoEstado) {
    // Si el panel se reinició, lo último que informó nexos-oido está en $XDG_RUNTIME_DIR/nexos/oido-estado.
    try { oidoEstado = readFileSync(join(process.env.XDG_RUNTIME_DIR ?? "", "nexos", "oido-estado"), "utf8").trim(); } catch { /* todavía no arrancó */ }
  }
  return { preferencia: pref, estado: pref === "apagada" ? "apagada" : (oidoEstado || "arrancando") };
}

function pedidoEnCurso(): boolean {
  const a = estadoGeneral().actual as { estado?: string } | null;
  return a !== null && !FINALES.has(String(a.estado ?? ""));
}

/** Con una grabación manual en curso, "Hola Nexo" no se atiende. Hablar ya no cuenta (la frase corta la voz) y con un
 *  pedido en curso solo vale "para" (spec de la voz, 3.2 y 3.4). */
function oidoOcupado(): boolean {
  return grabando();
}

/** Después de oír la frase, la voz retenida vuelve si fue falso (eco de NexOS o whisper no oyó "nexo") o se descarta.
 *  Nunca se reanuda después de una interrupción de verdad: el texto queda en la isla. */
function soltarVoz(seguir: boolean): void {
  if (!vozRetenida) return;
  vozRetenida = false;
  emitir(seguir ? { tipo: "seguir_voz" } : { tipo: "callar", descartar: true });
}

/** nexos-oido (parte e): su estado, el aviso de que oyó la frase, la toma cancelada y el audio del pedido (WAV en memoria). */
async function deOido(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const tipo = String(req.headers["x-oido"] ?? "");
  const volverAReposo = async () => {
    if (oidoAbrioIsla && modoDeLaVentana() === "actividad") await modo("reposo");
    oidoAbrioIsla = false;
  };
  // Toda toma que no termina bien (cancelada, nexos-oido reiniciado o el guardián): la voz retenida se descarta y la
  // isla vuelve a reposo. Se puede llamar más de una vez.
  const cerrarToma = async () => {
    guardian.cerrar();
    soltarVoz(false);
    vozAlOir = null;
    detectadoEn = 0;
    if (oidoEstado === "grabando") oidoEstado = "escuchando";
    await volverAReposo();
    emitir({ tipo: "oido", ...escucha() });
  };
  if (tipo === "estado") {
    const c = await leerJson(req);
    oidoEstado = String(c.estado ?? "");
    if (oidoEstado !== "grabando" && guardian.abierta()) await cerrarToma();
    else if (oidoEstado !== "grabando") await volverAReposo();
    emitir({ tipo: "oido", ...escucha() });
    json(res, 200, { ok: true });
    return;
  }
  if (tipo === "grabando") {
    await leerCuerpo(req, 1_000);
    if (oidoOcupado()) { json(res, 200, { ignorar: true }); return; }
    detectadoEn = Number(req.headers["x-oido-detectado"] ?? 0) || Date.now();
    // La frase corta la voz de NexOS en el acto (criterio 8): se pausa y queda retenida hasta saber si fue falso.
    vozAlOir = habla.reciente();
    if (habla.activa()) { vozRetenida = true; emitir({ tipo: "callar", descartar: false }); }
    guardian.abrir(() => {
      console.log("oido: llegó «grabando» y en 20 s no llegó ni la orden ni la cancelación; la isla vuelve a reposo");
      void cerrarToma();
    });
    oidoEstado = "grabando";
    emitir({ tipo: "oido", ...escucha() });
    // Se ve que el micrófono graba (punto rojo), sin quitarle el teclado a la app en uso.
    if (modoDeLaVentana() === "reposo") { oidoAbrioIsla = true; await modo("actividad", { enfocar: false }); }
    json(res, 200, { ok: true });
    return;
  }
  if (tipo === "cancelada") {
    const c = await leerJson(req);
    console.log(`oido: toma cancelada: ${String(c.motivo ?? "sin motivo").replace(/[^\w-]/g, "").slice(0, 30)}`);
    await cerrarToma();
    json(res, 200, { ok: true });
    return;
  }
  if (tipo === "orden") {
    const audio = await leerCuerpo(req, 2_000_000);
    guardian.cerrar();
    const hablado = vozAlOir;
    vozAlOir = null;
    detectadoEn = 0;
    const listo = async () => { oidoEstado = "escuchando"; await volverAReposo(); emitir({ tipo: "oido", ...escucha() }); };
    if (oidoOcupado()) { soltarVoz(true); await listo(); json(res, 200, { ignorar: true }); return; }
    oidoEstado = "transcribiendo";
    emitir({ tipo: "oido", ...escucha() });
    let texto = "";
    try { texto = (await transcribir(audio, PROMPT_OIDO)).texto; } catch { soltarVoz(false); await listo(); json(res, 200, { error: "transcripcion" }); return; }
    const d = decidirOrden(texto, { hablado, pedidoEnCurso: pedidoEnCurso() });
    texto = "";
    if (d.tipo === "eco" || d.tipo === "descartado") {
      // Falso: ni eco de la voz propia ni algo sin "nexo" abren un pedido, y lo que sonaba sigue solo.
      if (d.tipo === "eco") console.log("oido: lo oído era la voz de NexOS; se descarta y la voz sigue");
      soltarVoz(true);
      await listo();
      json(res, 200, { descartado: true });
      return;
    }
    soltarVoz(false);
    if (d.tipo === "parar") {
      parar();
      console.log("oido: «para» con un pedido en curso: se detiene como con el botón Parar");
      await listo();
      json(res, 200, { accion: "parar" });
      return;
    }
    if (d.tipo === "callar") { await listo(); json(res, 200, { accion: "callar" }); return; }
    if (d.tipo === "ocupado") {
      emitir({ tipo: "aviso_sistema", texto: "Estoy con otro pedido." });
      await listo();
      json(res, 200, { ocupado: true });
      return;
    }
    oidoAbrioIsla = false;
    oidoEstado = "escuchando";
    emitir({ tipo: "oido", ...escucha() });
    if (d.tipo === "pedido") {
      // La ventana lo trata como un dictado: lo manda, o lo deja en la caja si está "Revisar el texto dictado".
      emitir({ tipo: "microfono", estado: "fin", motivo: "oido", texto: d.texto });
      // "Hola Nexo, pausa" (o "pon otra cosa"): lo que la escucha pausó al oír "Nexo" queda en pausa (control total, 6).
      const o = ordenDirecta(d.texto);
      const reanudar = !(o?.tipo === "herramienta" && o.herramienta === "medios" && (o.args.accion === "pausar" || o.args.accion === "poner"));
      json(res, 200, { accion: "pedido", reanudar });
      return;
    }
    // Solo "Hola Nexo": la caja se abre escuchando, como con Super+Mayús+Espacio.
    await modo("caja", { enfocar: true });
    emitir({ tipo: "escuchar" });
    if (modoMicrofono() === "servidor" && !grabando()) {
      const m = await iniciarMic({ automatico: true, emitir, alCortar: (motivo) => { void cerrarMic(motivo === "sin_voz", motivo); } });
      if (m.ok) emitir({ tipo: "microfono", estado: "escuchando", automatico: true });
    }
    json(res, 200, { accion: "caja" });
    return;
  }
  json(res, 400, { error: "X-Oido: estado, grabando, cancelada u orden" });
}

/** Tarjeta de bienvenida: una sola vez, hasta "Listo" o el primer pedido (spec v3, secciones 10b y 10c). */
function bienvenidaPendiente(): boolean {
  return !existsSync(join(rutas.estado, "bienvenida-vista"));
}

/** Saludo del inicio de sesión: queda hasta el primer pedido (la página puede conectarse después del aviso). */
let saludo = "";

/** ¿Es una sesión nueva? Se compara el número de la sesión gráfica (loginctl, "Display") con el anotado en el
 *  directorio de la sesión; si no hay, el PID de xfce4-session (en NixOS el proceso se llama ".xfce4-session-", por eso
 *  pgrep -f y no -x: prueba en el equipo de prueba, 9-dic). */
async function inicioDeSesion(): Promise<boolean> {
  const uid = String(process.getuid?.() ?? "");
  const l = await correr("loginctl", ["show-user", uid, "-p", "Display", "--value"], { timeoutMs: 5_000 });
  let pid = l.salida.trim() ? `sesion-${l.salida.trim()}` : "";
  if (!pid) {
    const r = await correr("pgrep", ["-o", "-f", "-u", uid, "xfce4-session"], { timeoutMs: 5_000 });
    pid = r.salida.trim().split("\n")[0] ?? "";
  }
  if (!pid) return false;
  const f = join(rutas.runtime, "sesion");
  const antes = existsSync(f) ? readFileSync(f, "utf8").trim() : "";
  writeFileSync(f, pid + "\n");
  return antes !== pid;
}

/** Nombre para el saludo: el de la cuenta (campo GECOS) o el usuario con mayúscula. */
function nombreUsuario(): string {
  const u = userInfo().username;
  try {
    const linea = readFileSync("/etc/passwd", "utf8").split("\n").find((l) => l.startsWith(u + ":"));
    const gecos = (linea?.split(":")[4] ?? "").split(",")[0].trim();
    if (gecos) return gecos.split(" ")[0];
  } catch { /* sin /etc/passwd legible */ }
  return u.charAt(0).toUpperCase() + u.slice(1);
}

asegurarDirs();
// El historial con tope (auditoría final, M5): al arrancar y una vez por día.
podar();
setInterval(() => podar(), 86_400_000).unref();
writeFileSync(rutas.token, TOKEN + "\n", { mode: 0o600 });
// La clave de los motores: la única que ve la jaula (jaula.ts, acceso.ts).
writeFileSync(archivoTokenMotor(), acceso.claves.motor + "\n", { mode: 0o600 });
prepararAgente();
// En el primer inicio de sesión la raíz de eco se arma a la par del panel (nexos-eco-iniciar): se vuelve a preparar después.
setTimeout(prepararAgente, 90_000).unref();
// Una skill de NexOS con versión nueva y copia propia de la persona: se dice una vez en la isla (control de apps, 13.4).
setTimeout(() => { for (const texto of avisosDeSkills()) emitir({ tipo: "aviso_sistema", texto }); }, 60_000).unref();

// Los eventos del motor también van al bus (los usa /api/ask).
iniciarModelos();
servidor.listen(PUERTO, "127.0.0.1", async () => {
  vigilar();
  vigilarCola();
  console.log(`panel de NexOS en http://127.0.0.1:${PUERTO} (token en ${rutas.token})`);
  // Gestos con la cámara: apagados de fábrica; si el ajuste está prendido, arranca el motor (docs/gestos-camara-spec.md).
  iniciarGestos({ abrirEscuchando, abrirGuia: async (gesto?: string) => { await modo("guia", { enfocar: true }); emitir({ tipo: "gestos_guia", ...(gesto ? { gesto } : {}) }); } });
  await regenerarInventario();
  if (process.env.NEXOS_SIN_VENTANA !== "1") {
    const listo = await esperarEscritorio();
    if (!listo) console.log("ventana: el escritorio no respondió en 90 s; abro igual");
    const notas = await configurarSesion().catch((e) => [String(e)]);
    if (notas.length) console.log(notas.join("; "));
    const r = await abrir(TOKEN, true).catch((e) => ({ ok: false, detalle: String(e) }));
    console.log(`ventana: ${r.detalle}`);
    // Solo al iniciar sesión (no al reiniciar el panel, ni al volver de suspender): la isla abierta con foco y un saludo.
    if (r.ok && ajustes.abrirAlIniciar && (await inicioDeSesion())) {
      saludo = `Hola, ${nombreUsuario()}. ¿Qué hacemos?`;
      await modo(bienvenidaPendiente() ? "respuesta" : "caja", bienvenidaPendiente() ? { enfocar: true, alto: 330 } : { enfocar: true });
      emitir({ tipo: "saludo", texto: saludo });
    }
  }
  // Entrada de captura (VirtualBox: "Line") al arrancar y otra vez cuando WirePlumber ya terminó de armar la placa
  // (puede volver a ponerla en "Mic"); además se fija antes de cada grabación.
  await ajustarEntrada();
  for (const ms of [20_000, 60_000]) setTimeout(() => void ajustarEntrada().then(() => (ms === 20_000 ? calentar() : undefined)), ms).unref();
  // Con el motor Local elegido, el modelo se carga y procesa el prefijo apenas arranca el panel (antes esperaba 45 s): un
  // pedido que llega en ese rato espera al precalentado y aprovecha su caché, y la isla dice "Preparando el modelo local".
  // Cada 3 minutos se revisa que siga cargado y con el mismo prefijo; si no, se vuelve a precalentar (spec del Local, 2.3).
  if (ajustes.motor === "local") void precalentar();
  setInterval(() => { if (ajustes.motor === "local") void mantenerCaliente(); }, 3 * 60_000).unref();
  // Lo que le llega al motor de Nexo con el bloque [máquina], para la app (auditoría final, M1): al arrancar y cada 30 s
  // (el motor elegido y el interruptor de los nombres de archivos pueden cambiar); se escribe solo si cambió.
  const alMotor = () => escribirAlMotor(ajustes.motor, lugarDelMotor(ajustes.motor));
  alMotor();
  setInterval(alMotor, 30_000).unref();
  // Instalación nueva: si falta el modelo del Local en este equipo, se baja solo (o se avisa por qué no).
  void prepararModeloDeFabrica({ modelo: modeloLocal, emitir: (e) => emitir(e as { tipo: string }),
    pesoCatalogo: (m) => catalogo.motores.local?.recomendados?.find((r) => r.id === m)?.peso });
  // El tope de los modelos del Local en el disco (ollama-tope.ts): cada pedido del Local anota el modelo que usó; la
  // limpieza corre a los 3 minutos de arrancar y cada 6 horas.
  oir((e) => {
    if (e.tipo !== "pedido") return;
    const p = e.pedido as { motor?: string; estado?: string; modelo?: string } | undefined;
    if (p?.motor === "local" && p.estado === "pensando") ollamaTope.anotarUso(p.modelo || modeloLocal());
  });
  setTimeout(() => void limpiarModelosLocales(), 3 * 60_000).unref();
  setInterval(() => void limpiarModelosLocales(), 6 * 3_600_000).unref();
  // Las conexiones que conoce la isla, para el núcleo (spec del ecosistema, fase 2): panel/conexiones.json en su raíz.
  mantenerConexiones({
    raiz: RAIZ, oir,
    leer: async () => ({
      motores: (await motoresEstado()).motores, elegido: ajustes.motor, esperandoOk: agentesEsperandoOk(),
      modeloDe: (id: string) => ajustes.servidores.find((s) => s.id === id)?.modelo ?? nombreModelo(id, modeloPara(id, ajustes.modelos, catalogo, false, sistema.modeloLocal), catalogo),
    }),
    avisar: (t) => console.error(t),
  });
  // Las capacidades de la isla, para la sección Capacidades de Agentes (spec del ecosistema, 4c, fase C1).
  const archivoCapacidades = mantenerCapacidades({
    raiz: RAIZ, oir,
    // Con las apps instaladas del sistema (el inventario de .desktop) y el catálogo, para el programa de cada una.
    leer: () => ({ items: inventario(), esperandoInstalar: capacidadesEsperandoOk(), catalogoFecha: fechaDelCatalogo(), ...fuentesCapacidades() }),
    avisar: (t) => console.error(t),
  });
  // I1: el núcleo pide mirar de nuevo el sistema (al abrir la sección Capacidades): inventario y archivo de capacidades.
  vigilarRefrescar(RAIZ, async () => { await regenerarInventario().catch(() => {}); emitir({ tipo: "capacidades" }); });
  // I1: una skill puesta a mano (o cambiada) en ~/.agents/skills va enseguida al archivo, sin esperar los 5 minutos.
  vigilarSkillsDeLaPersona(() => emitir({ tipo: "capacidades" }));
  // M4: los cambios del sistema en curso (lo que se instala o se quita), para la isla: con "Cancelar".
  oirCambios((lista) => emitir({ tipo: "cambio_sistema", cambios: lista }));
  // C3 completa: las órdenes del núcleo (instalar, quitar, prender, apagar con el sí de la isla verificado) y la puerta
  // única: lo que se pide desde la isla va por la misma ruta que la app Agentes.
  const ejecuciones = new Ejecuciones(RAIZ, (t) => console.error(t));
  // capacidades.json al día ANTES de anotar "lista" (el núcleo compara con ese archivo), y la isla se entera.
  const alTerminarOrden = async () => {
    // Un motor recién instalado o quitado: su estado se mira de nuevo y conexiones.json lo trae (o lo saca).
    olvidarClaude(); olvidarCodex();
    await motoresEstado().catch(() => null);
    await archivoCapacidades.ahora().catch(() => {});
    emitir({ tipo: "capacidades" });
    emitir({ tipo: "sesiones" });
  };
  const depsOrden: DepsOrden = {
    items: inventario, fuentes: fuentesCapacidades,
    conector: (a, ctx) => { const c = { ...ctx, directo: true }; return accionConector(a, c, instaladorCon(c)); },
    quitarVarias: (ids, sueltos, ctx) => quitarEntradas(ids, instaladorCon({ ...ctx, directo: true }), "dueño (isla)", sueltos),
    instalarPaquete: async (p, ctx) => { const r = await instaladorCon({ ...ctx, directo: true }).app(p); const id = idDePaquete(p); if (r.ok && id) anotar("alta", id, { aprobo: "dueño (isla)" }); return r; },
    skill: async (id, acc) => skillDeOrden(id, acc),
    quitarSkill: async (id) => quitarSkillPropia(id),
    permiso: async (id, herramienta, nivel) => ponerPermiso(id, herramienta, nivel),
    sinRevisar: paqueteSinRevisar,
    paqueteInstalado: (id) => paquetesFueraDelCatalogo().find((p) => idDePaquete(p) === id),
    marcarAprobo: (ids) => marcarAprobo(ids, "dueño (isla)"),
    // Motores a pedido: el paquete del motor a apps.json por nexos-apply (su propia generación).
    apps: () => appsDelSistema(),
    motorEnSistema: (binario) => existsSync(join("/run/current-system/sw/bin", binario)),
    instalarMotor: (paquete, ctx) => instaladorCon({ ...ctx, directo: true }).app(paquete),
  };
  void retomar(ejecuciones, (t) => seguirTrabajo(t, { confirmar: async () => false, imagenAlModelo: false }), alTerminarOrden).catch((e) => console.error(`retomar órdenes: ${String(e)}`));
  // Antes de ejecutar, el núcleo tiene que tener esa solicitud en curso (auditoría final, A1).
  vigilarOrdenes({ raiz: RAIZ, ejecuciones, siVerificado: tomarSiVerificado, estadoNucleo: estadoSolicitud, ejecutar: (o, h) => ejecutarOrden(o, h, depsOrden), avisar: (t) => console.error(t), alTerminar: alTerminarOrden });
  activarPuerta({
    // La tarjeta de la solicitud (solicitud-<id>) es del pedido que la pidió: su historial anota el permiso y el "Ahora no".
    pedir: async (x) => { const r = await pedirCambioDeCapacidades(x); if (r.ok) vincularSolicitud(r.solicitud); return r; }, estado: estadoSolicitud, ejecucion: (id) => ejecuciones.ver(id),
    escribirCapacidades: () => archivoCapacidades.ahora(),
    decision: decisionInstalar, anotarDecision: anotarDecisionInstalar,
    idsDelArchivo: (ids) => { const { delCatalogo } = resolverIds(inventario(), fuentesCapacidades()); return ids.map((i) => delCatalogo.get(i.toLowerCase()) ?? null); },
    noOfrecer: () => leerNoOfrecer(RAIZ),
  });
  // C3, verificación por retorno: el socket que le contesta al núcleo si la isla aprobó una solicitud, y las tarjetas de
  // las solicitudes (solo con el botón: la clave de la ventana). Nada va a disco.
  // M3: las preguntas de sesión por el mismo socket (sesion_iniciar solo con el sí de la isla a la solicitud "sesion").
  configurarSesiones(preguntaDeSesion);
  const socketAprobaciones = mantenerSocket(join(rutas.runtime, "aprobaciones.sock"), (t) => console.error(t));
  process.on("exit", () => socketAprobaciones.parar());
  // La tarjeta la escribe el panel con los datos que firma la huella y su inventario, nunca con el texto del archivo
  // (auditoría final, A1). "No ofrecer más" en lo que propone Nexo o un agente (formato de 51).
  vigilarSolicitudes({
    raiz: RAIZ, avisar: (t) => console.error(t),
    // Antes de abrirla, el núcleo tiene que tenerla "esperando" con esa huella (formato de 51).
    delNucleo: estadoSolicitud,
    tarjeta: (s) => {
      const caps = new Map(armarCapacidades(inventario(), { esperandoInstalar: [], ...fuentesCapacidades() }).capacidades.map((c) => [c.id, c]));
      return tarjetaDe(s, { capacidad: (id) => caps.get(id), agente: nombreVisible, cambio: (orden) => cambioDeOrden(orden)?.que });
    },
    mostrar: (s, t, cancelar) => {
      let noOfrecer = false;
      return pedirConfirmacion(`solicitud-${s.id}`, t.titulo, t.detalle.join("\n"),
        { si: "Confirmar", no: "Ahora no", ...(t.noOfrecer ? { nunca: "No ofrecer más", alNunca: () => { noOfrecer = true; } } : {}),
          deOtroPrograma: true, cancelar, topeMs: Math.max(5_000, Math.min(10 * 60_000, Date.parse(s.vence) - Date.now())) })
        .then((si) => {
          // M4: cancelar un cambio trabado lo hace el panel con el sí de la persona (no hace falta una orden).
          if (si && s.tipo === "cancelar") void cancelarCambio({ orden: String(s.datos?.orden ?? "") }, pararTrabajo).then((r) => registrarEvento("Cancelar un cambio del sistema (desde Agentes)", r.texto));
          return si ? true : noOfrecer ? "no_ofrecer" as const : false;
        });
    },
    avisarNucleo: (s) => avisarSolicitud(s.id),
  });
});

process.on("SIGTERM", () => { parar(); sesiones.parar(); cerrarGestos(); cerrarVentana(); servidor.close(); process.exit(0); });
