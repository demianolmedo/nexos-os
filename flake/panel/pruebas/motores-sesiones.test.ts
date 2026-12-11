// Pruebas sin pantalla de la tanda final (10-dic): los motores a pedido (Claude Code y Codex no vienen en la base: tipo
// "motor" en capacidades.json, tarjeta, orden solo del dueño, nexos-apply con el paquete del motor), el inicio de sesión sin
// terminal (M3: las preguntas de sesión por el socket, la seudoterminal con un motor de mentira, el código que no queda
// guardado) y cancelar un cambio del sistema (M4: la cola y la unidad).
//   node --test flake/panel/pruebas/motores-sesiones.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import net from "node:net";

const AQUI = dirname(fileURLToPath(import.meta.url));
const PANEL = join(AQUI, "..");
const FLAKE = join(PANEL, "..");
const leer = (r: string) => readFileSync(join(FLAKE, r), "utf8");

const { capacidadesDeMotores, MOTORES_A_PEDIDO, esMotor } = await import("../servidor/motores-a-pedido.ts");
const { armarCapacidades } = await import("../servidor/capacidades-nucleo.ts");
const { tarjetaDe } = await import("../servidor/tarjeta-solicitud.ts");
const { ejecutarOrden } = await import("../servidor/ejecutar-ordenes.ts");
const { huellaDe, vigilarOrdenes, Ejecuciones, MOTOR_SOLO_DUENO } = await import("../servidor/capacidades-ordenes.ts");
const ap = await import("../servidor/aprobaciones.ts");
const { crearSesiones, leerSalida, sinEscapes } = await import("../servidor/sesiones-motor.ts");
const cambios = await import("../servidor/cambios-sistema.ts");
type Capacidad = import("../servidor/capacidades-nucleo.ts").Capacidad;

const binCon = (...programas: string[]) => {
  const d = mkdtempSync(join(tmpdir(), "nexos-bin-"));
  for (const p of programas) { writeFileSync(join(d, p), "#!/bin/sh\nexit 0\n"); chmodSync(join(d, p), 0o755); }
  return d;
};

// ---------- 1. Motores a pedido ----------

test("motores: disponibles sin el programa; instalados por NexOS se quitan; los del sistema no", () => {
  const nada = capacidadesDeMotores([], { bin: binCon() });
  assert.deepEqual(nada.map((c) => [c.id, c.tipo, c.motor, c.estado, c.nivel, c.de]), [
    ["motor-claude", "motor", "claude", "disponible", "fabricante", "Anthropic"],
    ["motor-codex", "motor", "codex", "disponible", "fabricante", "OpenAI"],
  ]);
  assert.ok(nada.every((c) => c.descarga_mb! > 0 && c.disco_mb! > 0 && !c.instalada_por && !c.se_quita && !c.version));
  // Codex lo puso NexOS (apps.json); Claude Code está en el sistema por otro lado (el host de su dueño).
  const bin = binCon("claude", "codex");
  const est = (m: string) => (m === "codex" ? { instalado: true, version: "0.172.0", anda: true } : { instalado: true, version: "2.1.332", anda: false });
  const [claude, codex] = capacidadesDeMotores(["unstable.codex", "gimp"], { bin, estado: est });
  assert.equal(codex.estado, "prendida");
  assert.equal(codex.instalada_por, "nexos");
  assert.equal(codex.se_quita, true);
  assert.equal(codex.version, "0.172.0");
  assert.equal(claude.instalada_por, "sistema");
  assert.equal(claude.se_quita, undefined, "lo que no puso NexOS no se quita desde NexOS");
  assert.equal(claude.estado, "con_problemas", "el programa está pero no arranca");
  // Nada de rutas, comandos ni paquetes en el archivo.
  assert.doesNotMatch(JSON.stringify([claude, codex]), /unstable|\/nix|\/run|claude auth|--device/);
});

test("motores: van primero en capacidades.json y sus paquetes no salen como app sin revisar", () => {
  const motores = capacidadesDeMotores([], { bin: binCon() });
  const a = armarCapacidades([], { esperandoInstalar: [], motores, paquetesNexos: [] });
  assert.deepEqual(a.capacidades.slice(0, 2).map((c) => c.id), ["motor-claude", "motor-codex"]);
  const src = readFileSync(join(PANEL, "servidor", "capacidades.ts"), "utf8");
  assert.match(src, /PAQUETES_DE_MOTORES/, "paquetesFueraDelCatalogo deja afuera los paquetes de los motores");
  assert.deepEqual(MOTORES_A_PEDIDO.map((m) => m.paquete), ["unstable.claude-code", "unstable.codex"]);
});

const caps = new Map<string, Capacidad>(capacidadesDeMotores([], { bin: binCon() }).map((c) => [c.id, c]));
const nombres = { capacidad: (id: string) => caps.get(id), agente: (x: string) => x.charAt(0).toUpperCase() + x.slice(1) };
const solicitud = (tipo: string, datos: Record<string, unknown>) => ({ id: "s-motor", tipo, datos, huella: huellaDe(tipo, datos)! });

test("motores: la tarjeta de instalar un motor la pide solo el dueño, con el peso y el inicio de sesión", () => {
  const t = tarjetaDe(solicitud("instalar", { accion: "instalar", capacidades: ["motor-codex"], pide: "dueño" }), nombres)!;
  assert.equal(t.titulo, "Instalar Codex");
  assert.match(t.detalle.join("\n"), /Codex \(motor, del fabricante\)/);
  assert.match(t.detalle.join("\n"), /Pesa 256 MB para bajar y 1040 MB en el disco/);
  assert.match(t.detalle.join("\n"), /Después iniciás sesión en Codex con tu cuenta de OpenAI/);
  assert.equal(t.noOfrecer, false);
  // Un agente no pide un motor: sin tarjeta.
  assert.equal(tarjetaDe(solicitud("instalar", { accion: "instalar", capacidades: ["motor-claude"], pide: "nexo" }), nombres), null);
  assert.equal(tarjetaDe(solicitud("instalar", { accion: "instalar", capacidades: ["motor-claude"] }), nombres), null);
});

test("motores: la orden instala el paquete del motor (o no hace nada si ya está) y quita solo lo que puso NexOS", async () => {
  const llamadas: string[] = [];
  const deps = (apps: string[], enSistema: string[] = []) => ({
    items: () => [], fuentes: () => ({}), apps: () => apps, motorEnSistema: (b: string) => enSistema.includes(b),
    instalarMotor: async (p: string, ctx: { trabajo?: () => string; orden?: string }) => { llamadas.push(`instalar ${p} ${ctx.trabajo?.()} ${ctx.orden}`); return { ok: true, texto: "HECHO", generacion: 131 }; },
    quitarVarias: async (ids: string[], sueltos: string[]) => { llamadas.push(`quitar ${[...ids, ...sueltos].join(" ")}`); return { ok: true, texto: "HECHO", generacion: 132 }; },
  }) as never;
  const h = { empezo: () => {}, progreso: () => {} };
  const o = (accion: string, capacidades: string[]) => ({ id: "s-0000000000m1", accion, capacidades, huella: "c".repeat(64), aprobada: new Date().toISOString() }) as never;
  assert.deepEqual(await ejecutarOrden(o("instalar", ["motor-codex"]), h, deps([])), { ok: true, generacion: 131 });
  assert.deepEqual(llamadas, ["instalar unstable.codex s-0000000000m1 s-0000000000m1"]);
  llamadas.length = 0;
  assert.deepEqual(await ejecutarOrden(o("instalar", ["motor-claude"]), h, deps([], ["claude"])), { ok: true });
  assert.deepEqual(llamadas, [], "ya estaba en el sistema");
  assert.deepEqual(await ejecutarOrden(o("quitar", ["motor-codex"]), h, deps(["unstable.codex"])), { ok: true, generacion: 132 });
  assert.deepEqual(llamadas, ["quitar unstable.codex"]);
  const r = await ejecutarOrden(o("quitar", ["motor-claude"]), h, deps([], ["claude"]));
  assert.equal(r.ok, false);
  assert.match(r.error!, /no lo instaló NexOS/);
});

test("motores: una orden de motor sin el «dueño» en lo que confirmó la isla no corre", async () => {
  const raiz = mkdtempSync(join(tmpdir(), "nexos-ordenes-"));
  mkdirSync(join(raiz, "compartido"));
  mkdirSync(join(raiz, "panel"));
  writeFileSync(join(raiz, "config.json"), "{}");
  const datos = { accion: "instalar", capacidades: ["motor-codex"], pide: "nexo" };
  const huella = huellaDe("instalar", datos)!;
  writeFileSync(join(raiz, "compartido", "capacidades-ordenes.json"), JSON.stringify({ version: 1, ordenes: [{ id: "s-0000000000m2", accion: "instalar", capacidades: ["motor-codex"], huella, aprobada: new Date().toISOString() }] }));
  const ej = new Ejecuciones(raiz);
  let corrio = false;
  const v = vigilarOrdenes({ raiz, ejecuciones: ej, siVerificado: () => ({ datos }), ejecutar: async () => { corrio = true; return { ok: true }; } });
  v.parar();
  assert.equal(corrio, false);
  assert.equal(ej.ver("s-0000000000m2")?.estado, "fallo");
  assert.equal(ej.ver("s-0000000000m2")?.error, MOTOR_SOLO_DUENO);
  assert.ok(esMotor("motor-codex") && !esMotor("codex"));
});

test("motores: la base no los trae y el instalador ya no baja Claude Code", () => {
  assert.doesNotMatch(leer("panel.nix"), /^\s*unstable\.codex\s*$/m, "Codex fuera de la base");
  assert.doesNotMatch(leer("nexos.nix"), /pkgs\.unstable\.claude-code/, "Claude Code fuera de la base (y del comando agent)");
  assert.doesNotMatch(leer("flake.nix"), /writeShellScriptBin "claude"/, "la ISO ya no necesita un Claude Code de mentira");
  assert.match(leer("flake.nix"), /esMotor b\.environment\.systemPackages/, "imagen-config lo comprueba");
  assert.doesNotMatch(leer("instalador/grafico/servicio.py"), /Bajando Claude Code|400 MB/);
  assert.doesNotMatch(leer("instalador/grafico/ui/index.html"), /Claude Code/);
});

// ---------- 2. Iniciar sesión sin terminal (M3) ----------

test("M3: la salida del motor sin los códigos de la terminal: enlace del fabricante, código para escribir y si pide pegar", () => {
  const claude = "Opening browser to sign in…\r\nIf the browser didn't open, visit:\r\n\x1b]8;;https://claude.ai/oauth/authorize?code=true&x=1\x07https://claude.ai/oauth/authorize?code=true&x=1\x1b]8;;\x07\r\nPaste code here if prompted > ";
  assert.deepEqual(leerSalida("claude", claude), { enlace: "https://claude.ai/oauth/authorize?code=true&x=1", pide_codigo: true });
  const codex = "\x1b[90mOpenAI's command-line coding agent\x1b[0m\r\n1. Open this link in your browser and sign in to your account\r\n   \x1b[94mhttps://auth.openai.com/codex/device\x1b[0m\r\n\r\n2. Enter this one-time code \x1b[90m(expires in 15 minutes)\x1b[0m\r\n   \x1b[94mWXYZ-9K7QP\x1b[0m\r\n";
  assert.deepEqual(leerSalida("codex", codex), { enlace: "https://auth.openai.com/codex/device", codigo_usuario: "WXYZ-9K7QP", pide_codigo: false });
  // Un enlace que no es del fabricante (o sin https) no se muestra.
  assert.deepEqual(leerSalida("claude", "visit: https://ejemplo-falso.test/oauth\nhttp://claude.ai/x\n"), { pide_codigo: false });
  assert.doesNotMatch(sinEscapes(codex), /\x1b/);
});

/** Un motor de mentira en la seudoterminal de verdad (nexos-pty.py): imprime lo que imprime el motor y lee el código. */
function motorDeMentira(motor: "claude" | "codex", conCodigoBueno = "COD-BUENO-1") {
  const d = mkdtempSync(join(tmpdir(), "nexos-sesion-"));
  const js = join(d, "motor.mjs");
  writeFileSync(js, motor === "claude"
    ? `process.stdout.write("Opening browser to sign in\\r\\nIf the browser didn't open, visit:\\r\\nhttps://claude.ai/oauth/authorize?code=true&prueba=1\\r\\nPaste code here if prompted > ");
       let b = ""; process.stdin.setEncoding("utf8"); process.stdin.on("data", (x) => { b += x; if (/[\\r\\n]/.test(b)) { const c = b.trim(); process.stdout.write("\\r\\n" + c + "\\r\\n"); if (c === ${JSON.stringify(conCodigoBueno)}) { process.stdout.write("Login successful.\\r\\n"); process.exit(0); } else { process.stdout.write("OAuth error: invalid code " + c + "\\r\\n"); process.exit(1); } } });`
    : `process.stdout.write("Follow these steps\\r\\n1. Open this link\\r\\n   https://auth.openai.com/codex/device\\r\\n\\r\\n2. Enter this one-time code (expires in 15 minutes)\\r\\n   WXYZ-9K7QP\\r\\n"); setInterval(() => {}, 1000);`);
  return () => spawn("python3", [join(PANEL, "scripts", "nexos-pty.py"), process.execPath, js], { stdio: ["pipe", "pipe", "pipe"], detached: true });
}
const esperar = async (f: () => boolean, ms = 8000) => { const fin = Date.now() + ms; while (!f() && Date.now() < fin) await new Promise((r) => setTimeout(r, 50)); };

test("M3: Claude por la seudoterminal: el enlace, pide el código, el código pegado termina la sesión y no queda en ningún lado", async () => {
  const terminadas: string[] = [];
  const s = crearSesiones({ lanzar: motorDeMentira("claude"), alTerminar: (c, m, e) => terminadas.push(`${c} ${m} ${e}`) });
  s.iniciar("claude", "claude");
  await esperar(() => s.estado("claude")?.estado === "esperando_codigo");
  const r = s.estado("claude")!;
  assert.equal(r.estado, "esperando_codigo");
  assert.equal(r.enlace, "https://claude.ai/oauth/authorize?code=true&prueba=1");
  assert.equal(r.pide_codigo, true);
  assert.equal(s.codigo("claude", "con\u0007control")?.error, "el código no tiene la forma de un código");
  s.codigo("claude", "COD-BUENO-1");
  await esperar(() => s.estado("claude")?.estado === "lista");
  assert.equal(s.estado("claude")?.estado, "lista");
  assert.deepEqual(terminadas, ["claude claude lista"]);
  assert.doesNotMatch(JSON.stringify(s.estado("claude")), /COD-BUENO-1/);
});

test("M3: un código malo da fallo con el motivo del motor, sin repetir el código", async () => {
  const s = crearSesiones({ lanzar: motorDeMentira("claude") });
  s.iniciar("claude", "claude");
  await esperar(() => s.estado("claude")?.estado === "esperando_codigo");
  s.codigo("claude", "SECRETO-MALO-77");
  await esperar(() => s.estado("claude")?.estado === "fallo");
  const r = s.estado("claude")!;
  assert.equal(r.estado, "fallo");
  assert.match(r.error!, /OAuth error/);
  assert.doesNotMatch(r.error!, /SECRETO-MALO-77/);
});

test("M3: Codex por la seudoterminal: enlace y código para escribir; cancelar cierra el proceso; vence a los 10 minutos", async () => {
  const s = crearSesiones({ lanzar: motorDeMentira("codex") });
  s.iniciar("codex", "codex");
  await esperar(() => !!s.estado("codex")?.codigo_usuario);
  assert.deepEqual(s.estado("codex"), { estado: "esperando_navegador", pide_codigo: false, enlace: "https://auth.openai.com/codex/device", codigo_usuario: "WXYZ-9K7QP" });
  assert.equal(s.codigo("codex", "algo")?.error, "este inicio de sesión no pide un código");
  assert.equal(s.cancelar("codex")?.estado, "cancelada");
  // Vence: con un tope corto.
  const v = crearSesiones({ lanzar: motorDeMentira("codex"), venceMs: 300 });
  v.iniciar("codex", "codex");
  await esperar(() => v.estado("codex")?.estado === "fallo", 4000);
  assert.match(v.estado("codex")!.error!, /venció/);
});

test("M3: sesion_iniciar solo con el sí de la isla a una solicitud «sesion» de esa conexión; las demás preguntas, por el socket", async () => {
  const nonce = "a".repeat(32);
  const vistos: string[] = [];
  ap.configurarSesiones((q) => { vistos.push(`${q.pregunta} ${q.conexion} ${q.datos?.motor ?? ""} ${q.codigo ?? ""}`); return { estado: "esperando_navegador", pide_codigo: false, enlace: "https://auth.openai.com/codex/device", codigo_usuario: "WXYZ-9K7QP" }; });
  const pregunta = (q: Record<string, unknown>) => ap.responderSesion(JSON.stringify({ version: 1, nonce, ...q }));
  // Sin el sí: fallo, y no se llama a nada.
  assert.equal((await pregunta({ pregunta: "sesion_iniciar", conexion: "codex", solicitud: "s-ses-1" }))!.estado, "fallo");
  // El sí de la isla (tarjeta) y el "aprobo" del núcleo: recién ahí.
  const datos = { conexion: "codex", motor: "codex" };
  const h = huellaDe("sesion", datos)!;
  ap.anotarRespuesta("s-ses-1", h, true, Date.now(), datos);
  assert.equal(ap.contestar({ solicitud: "s-ses-1", huella: h }).respuesta, "si");
  const r = await pregunta({ pregunta: "sesion_iniciar", conexion: "codex", solicitud: "s-ses-1" });
  assert.deepEqual(r, { version: 1, nonce, conexion: "codex", estado: "esperando_navegador", pide_codigo: false, enlace: "https://auth.openai.com/codex/device", codigo_usuario: "WXYZ-9K7QP" });
  assert.equal((await pregunta({ pregunta: "sesion_iniciar", conexion: "codex", solicitud: "s-ses-1" }))!.estado, "fallo", "el sí vale una vez");
  // El sí de otra solicitud (instalar) no sirve para iniciar sesión, ni el de otra conexión.
  const d2 = { accion: "instalar", capacidades: ["motor-codex"], pide: "dueño" };
  ap.anotarRespuesta("s-ses-2", huellaDe("instalar", d2)!, true, Date.now(), d2);
  ap.contestar({ solicitud: "s-ses-2", huella: huellaDe("instalar", d2)! });
  assert.equal((await pregunta({ pregunta: "sesion_iniciar", conexion: "codex", solicitud: "s-ses-2" }))!.estado, "fallo");
  const d3 = { conexion: "claude", motor: "claude" };
  ap.anotarRespuesta("s-ses-3", huellaDe("sesion", d3)!, true, Date.now(), d3);
  ap.contestar({ solicitud: "s-ses-3", huella: huellaDe("sesion", d3)! });
  assert.equal((await pregunta({ pregunta: "sesion_iniciar", conexion: "codex", solicitud: "s-ses-3" }))!.estado, "fallo");
  // Lo mal formado no se contesta; el código, hasta 512.
  assert.equal(await pregunta({ pregunta: "sesion_codigo", conexion: "codex", codigo: "x".repeat(513) }), null);
  assert.equal(await pregunta({ pregunta: "sesion_estado", conexion: "Codex/../x" }), null);
  assert.equal(await ap.responderSesion(JSON.stringify({ version: 1, nonce: "corto", pregunta: "sesion_estado", conexion: "codex" })), null);
  // Por el socket de verdad.
  const dir = mkdtempSync(join(tmpdir(), "nexos-sock-"));
  const ruta = join(dir, "nexos", "aprobaciones.sock");
  const srv = ap.abrirSocket(ruta)!;
  await new Promise((ok) => setTimeout(ok, 100));
  const resp = await new Promise<string>((ok, mal) => {
    const c = net.connect(ruta, () => c.write(JSON.stringify({ version: 1, nonce, pregunta: "sesion_codigo", conexion: "claude", codigo: "COD-1" }) + "\n"));
    let b = ""; c.setEncoding("utf8"); c.on("data", (x) => { b += x; }); c.on("end", () => ok(b)); c.on("error", mal);
  });
  srv.close();
  assert.equal(JSON.parse(resp).estado, "esperando_navegador");
  assert.equal(JSON.parse(resp).nonce, nonce);
  assert.deepEqual(vistos, ["sesion_iniciar codex codex ", "sesion_codigo claude  COD-1"]);
  ap.configurarSesiones(null);
});

test("M3: la tarjeta «sesion» la escribe el panel; ninguna terminal en el panel", () => {
  const t = tarjetaDe(solicitud("sesion", { conexion: "claude", motor: "claude" }), nombres)!;
  assert.equal(t.titulo, "Iniciar sesión en Claude: claude");
  assert.equal(tarjetaDe(solicitud("sesion", { conexion: "claude", motor: "gemini" }), nombres), null);
  const main = readFileSync(join(PANEL, "servidor", "main.ts"), "utf8");
  assert.doesNotMatch(main, /xfce4-terminal|abrirLogin|\/api\/login/);
  assert.doesNotMatch(readFileSync(join(PANEL, "ui", "app.ts"), "utf8"), /\/api\/login/);
  assert.match(readFileSync(join(PANEL, "servidor", "acceso.ts"), "utf8"), /"\/api\/sesion", "\/api\/sistema"/, "solo con la clave de la ventana");
  assert.match(leer("panel.nix"), /nexos-pty = py "nexos-pty"/);
});

// ---------- 3. Cancelar un cambio del sistema (M4) ----------

test("M4: lo que espera sale de la cola; lo que corre se para con nexos-apply cancelar <trabajo>", async () => {
  const vistas: number[] = [];
  const dejar = cambios.oirCambios((l) => vistas.push(l.length));
  const a = cambios.registrarCambio("Instalar Codex", { orden: "s-0000000000c1" });
  const b = cambios.registrarCambio("Instalar GIMP");
  cambios.empezoCambio(a, "s-0000000000c1");
  cambios.avanceCambio(a, { etapa: "bajando", avance: 45 });
  assert.equal(cambios.cambioDeOrden("s-0000000000c1")?.que, "Instalar Codex");
  assert.deepEqual(cambios.listaCambios().map((c) => [c.que, c.estado, c.avance]), [["Instalar Codex", "corriendo", 45], ["Instalar GIMP", "esperando", undefined]]);
  assert.match((await cambios.cancelarCambio({ id: b.id }, async () => ({ ok: false, texto: "no" }))).texto, /no había empezado/);
  assert.equal(b.ctrl.signal.aborted, true);
  const paradas: string[] = [];
  const r = await cambios.cancelarCambio({ orden: "s-0000000000c1" }, async (t) => { paradas.push(t); return { ok: true, texto: "cancelado" }; });
  assert.deepEqual([r.ok, paradas], [true, ["s-0000000000c1"]]);
  cambios.terminoCambio(a);
  cambios.terminoCambio(b);
  assert.equal((await cambios.cancelarCambio({ id: a.id }, async () => ({ ok: true, texto: "" }))).ok, false, "ya terminó");
  dejar();
  assert.ok(vistas.length >= 4);
  assert.match(cambios.nuevoTrabajo(), /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/);
});

test("M4: el panel registra cada cambio con id propio, lo sigue más que el tope de la unidad y la isla tiene «Cancelar el cambio»", () => {
  const h = readFileSync(join(PANEL, "servidor", "herramientas.ts"), "utf8");
  assert.match(h, /registrarCambio\(queDelCambio\(args\)/);
  assert.match(h, /ctx\.trabajo\?\.\(\) \?\? nuevoTrabajo\(\)/);
  assert.match(h, /timeoutMs: 50 \* 60_000/);
  assert.match(readFileSync(join(PANEL, "scripts", "nexos-apply.py"), "utf8"), /TOPE_UNIDAD = "45min"/);
  assert.match(readFileSync(join(PANEL, "ui", "index.html"), "utf8"), /id="aviso-cancelar-cambio"/);
  const tc = tarjetaDe(solicitud("cancelar", { orden: "s-0000000000c9" }), { ...nombres, cambio: (o: string) => (o === "s-0000000000c9" ? "Instalar Codex" : undefined) })!;
  assert.equal(tc.titulo, "Cancelar: Instalar Codex");
  assert.equal(tarjetaDe(solicitud("cancelar", { orden: "s-otra" }), { ...nombres, cambio: () => undefined }), null, "lo que ya no corre no tiene tarjeta");
  assert.ok(existsSync(join(PANEL, "scripts", "nexos-pty.py")));
});

// ---------- 4. B1: el micrófono sin preguntar, solo en el perfil de la isla ----------

test("B1: sin política de Chromium para todos; el perfil de la isla permite el micrófono solo al panel y conserva lo suyo", async () => {
  assert.doesNotMatch(leer("panel.nix"), /AudioCaptureAllowedUrls/, "ninguna política de micrófono para todos los perfiles");
  const { permitirMicrofonoEnLaIsla } = await import("../servidor/ventana.ts");
  const perfil = mkdtempSync(join(tmpdir(), "nexos-perfil-"));
  mkdirSync(join(perfil, "Default"));
  writeFileSync(join(perfil, "Default", "Preferences"), JSON.stringify({ browser: { window_placement: { x: 1 } }, profile: { content_settings: { exceptions: { media_stream_camera: { "http://127.0.0.1:8765,*": { setting: 2 } } } } } }));
  permitirMicrofonoEnLaIsla(perfil, 8765);
  const p = JSON.parse(readFileSync(join(perfil, "Default", "Preferences"), "utf8"));
  assert.deepEqual(Object.keys(p.profile.content_settings.exceptions.media_stream_mic), ["http://127.0.0.1:8765,*"]);
  assert.equal(p.profile.content_settings.exceptions.media_stream_mic["http://127.0.0.1:8765,*"].setting, 1);
  assert.equal(p.profile.content_settings.exceptions.media_stream_camera["http://127.0.0.1:8765,*"].setting, 2, "la cámara no se toca");
  assert.equal(p.browser.window_placement.x, 1, "lo demás del perfil queda");
  // Un perfil nuevo, también; y escribirlo dos veces no cambia nada.
  const nuevo = mkdtempSync(join(tmpdir(), "nexos-perfil-"));
  permitirMicrofonoEnLaIsla(nuevo, 8765);
  const antes = readFileSync(join(nuevo, "Default", "Preferences"), "utf8");
  permitirMicrofonoEnLaIsla(nuevo, 8765);
  assert.equal(readFileSync(join(nuevo, "Default", "Preferences"), "utf8"), antes);
  assert.match(readFileSync(join(PANEL, "servidor", "ventana.ts"), "utf8"), /permitirMicrofonoEnLaIsla\(rutas\.ventanaPerfil\)/, "antes de abrir la isla");
});

test("motores: la versión que se ve al preguntar por los motores avisa si cambió (capacidades.json sin esperar)", async () => {
  const { anotarEstadoMotor } = await import("../servidor/motores-a-pedido.ts");
  assert.equal(anotarEstadoMotor("codex", { instalado: true, version: "9.9.9", estado: "listo" }), true);
  assert.equal(anotarEstadoMotor("codex", { instalado: true, version: "9.9.9", estado: "sin_sesion" }), false, "la sesión no va al archivo");
  assert.equal(anotarEstadoMotor("codex", { instalado: true, version: "9.9.10", estado: "listo" }), true);
  assert.match(readFileSync(join(PANEL, "servidor", "main.ts"), "utf8"), /if \(cambio\) emitir\(\{ tipo: "capacidades" \}\)/);
});
