// Pruebas de las manos del agente en la pantalla (servidor/manos.ts, lo que la jaula no tapa): teclado, app y mouse no
// escriben ni hacen clic en una terminal, el diálogo de ejecutar ni lo que crea atajos o lanzadores con una orden; abrir_app
// no abre esas configuraciones ni un programa o un lanzador; lo que se abre por un atajo se cierra. Las reglas solas y, con
// un escritorio de mentira (x_manos.py), las herramientas de verdad.
//   node --test flake/panel/pruebas/manos.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const base = mkdtempSync(join(tmpdir(), "nexos-manos-"));
const BIN = join(base, "bin");
const CASA = join(base, "casa");
mkdirSync(BIN, { recursive: true });
mkdirSync(join(CASA, ".local/share/nexos"), { recursive: true });
mkdirSync(join(CASA, "Documents"), { recursive: true });
const ESTADO = join(base, "x.json");
const AQUI = dirname(fileURLToPath(import.meta.url));
const PYTHON = (process.env.PATH ?? "").split(":").map((d) => join(d, "python3")).find((p) => existsSync(p)) ?? "python3";
for (const n of ["xdotool", "xprop", "wmctrl", "dbus-send", "xdg-mime", "systemd-run", "nexos-app"]) {
  writeFileSync(join(BIN, n), `#!/bin/sh\nexec ${PYTHON} ${join(AQUI, "x_manos.py")} ${n} "$@"\n`);
  chmodSync(join(BIN, n), 0o755);
}
process.env.PATH = `${BIN}:${process.env.PATH}`;
process.env.HOME = CASA;
process.env.NEXOS_X_MANOS = ESTADO;
process.env.NEXOS_APP_BIN = join(BIN, "nexos-app");
process.env.XDG_RUNTIME_DIR = join(base, "rt");
process.env.ECO_RAIZ = join(base, "sin-eco");
// El inventario: una terminal que la persona instaló (wezterm) cuenta como terminal por su categoría.
writeFileSync(join(CASA, ".local/share/nexos/inventario.json"), JSON.stringify({ carpetas: {}, equipo: {}, apps: [
  { id: "xfce4-terminal", nombre: "Terminal", nombre_es: "Terminal", generico: "", comentario: "", claves: "", exec: "xfce4-terminal", categorias: "GTK;System;TerminalEmulator;" },
  { id: "org.wezfurlong.wezterm", nombre: "WezTerm", nombre_es: "WezTerm", generico: "", comentario: "", claves: "", exec: "wezterm start --cwd .", categorias: "System;TerminalEmulator;" },
  { id: "xfce4-appfinder", nombre: "Application Finder", nombre_es: "Buscador de aplicaciones", generico: "", comentario: "", claves: "", exec: "xfce4-appfinder", categorias: "Utility;" },
  { id: "xfce4-run", nombre: "Run Program...", nombre_es: "Ejecutar un programa...", generico: "", comentario: "", claves: "", exec: "xfce4-appfinder --collapsed", categorias: "Utility;" },
  { id: "xfce-keyboard-settings", nombre: "Keyboard", nombre_es: "Teclado", generico: "", comentario: "", claves: "", exec: "xfce4-keyboard-settings", categorias: "Settings;" },
  { id: "org.xfce.mousepad", nombre: "Mousepad", nombre_es: "Mousepad", generico: "", comentario: "", claves: "", exec: "mousepad %U", categorias: "Utility;TextEditor;" },
] }));

const manos = await import("../servidor/manos.ts");
const { herramientas } = await import("../servidor/herramientas.ts");
const { terminales } = await import("../servidor/apps.ts");
const h = (n: string) => herramientas.find((x) => x.nombre === n)!;
const ctx = { confirmar: async () => false, imagenAlModelo: false } as never;

type V = { id: number; clase: string; titulo: string; pid?: number; x: number; y: number; w: number; h: number; oculta?: boolean };
const MOUSEPAD: V = { id: 0x2400003, clase: "mousepad.Mousepad", titulo: "Sin título 1 - Mousepad", pid: 11, x: 645, y: 357, w: 640, h: 480 };
const TERMINAL: V = { id: 0x3000004, clase: "xfce4-terminal.Xfce4-terminal", titulo: "usuario@equipo: ~", pid: 12, x: 0, y: 32, w: 900, h: 600 };
const PANEL: V = { id: 0xc00003, clase: "xfce4-panel.Xfce4-panel", titulo: "xfce4-panel", pid: 13, x: 0, y: 0, w: 1920, h: 32 };
function escritorio(ventanas: V[], activa: number | null, extra: Record<string, unknown> = {}) {
  writeFileSync(ESTADO, JSON.stringify({ activa, ventanas, ...extra }));
  writeFileSync(ESTADO + ".log", "");
}
const registro = () => readFileSync(ESTADO + ".log", "utf8");
const estado = () => JSON.parse(readFileSync(ESTADO, "utf8")) as { activa: number | null; ventanas: V[] };

test("las reglas: terminales (también las del inventario), el diálogo de ejecutar y lo que corre órdenes", () => {
  const t = terminales();
  assert.ok(t.includes("wezterm") && t.includes("xfce4-terminal"), t.join(","));
  const motivo = (clase: string, uso: "escribir" | "clic" = "escribir", titulo = "") => manos.motivoVentana({ clase, titulo }, uso, t);
  for (const c of ["xfce4-terminal.Xfce4-terminal", "gnome-terminal-server.Gnome-terminal", "kitty.kitty", "Alacritty.Alacritty", "xterm.XTerm",
    "konsole.konsole", "org.wezfurlong.wezterm.org.wezfurlong.wezterm", "terminator.Terminator", "foot.foot"]) {
    assert.match(motivo(c)!, /terminal/, c);
    assert.match(motivo(c, "clic")!, /terminal/, c);
  }
  assert.match(motivo("xfce4-appfinder.Xfce4-appfinder")!, /ejecutar/);
  assert.match(motivo("xfce4-keyboard-settings.Xfce4-keyboard-settings")!, /atajos/);
  assert.match(motivo("xfce4-settings-editor.Xfce4-settings-editor")!, /atajos/);
  assert.match(motivo("xfce4-session-settings.Xfce4-session-settings")!, /al entrar/);
  assert.match(motivo("xfce4-mime-settings.Xfce4-mime-settings")!, /comando propio/);
  assert.match(motivo("exo-desktop-item-edit.Exo-desktop-item-edit")!, /lanzadores/);
  assert.match(motivo("xfce4-taskmanager.Xfce4-taskmanager", "clic")!, /vigía/);
  assert.match(motivo("127.0.0.1.nexos-panel")!, /isla/);
  // Archivos: sus diálogos de acciones, "abrir con" un comando y ejecutar; la ventana de una carpeta, no.
  assert.match(motivo("thunar.Thunar", "clic", "Acciones personalizadas")!, /Archivos/);
  assert.match(motivo("thunar.Thunar", "escribir", "Abrir con")!, /Archivos/);
  assert.equal(motivo("thunar.Thunar", "clic", "Documentos - Archivos"), null);
  // El panel del escritorio: no se escribe (sus lanzadores llevan una orden), pero un clic para cambiar de ventana, sí.
  assert.match(motivo("xfce4-panel.Xfce4-panel")!, /panel/);
  assert.equal(motivo("xfce4-panel.Xfce4-panel", "clic"), null);
  for (const c of ["mousepad.Mousepad", "gnome-calculator.Gnome-calculator", "chromium-browser.Chromium-browser", "libreoffice.libreoffice-writer"]) {
    assert.equal(motivo(c), null, c);
    assert.equal(motivo(c, "clic"), null, c);
  }
});

test("abrir_app: ni el diálogo de ejecutar ni lo que crea atajos, lanzadores o arranques; la terminal sí", () => {
  const no = (id: string, exec: string) => manos.motivoAbrir({ id, exec });
  assert.match(no("xfce4-appfinder", "xfce4-appfinder")!, /ejecutar/);
  assert.match(no("xfce4-run", "xfce4-appfinder --collapsed")!, /ejecutar/);
  assert.match(no("xfce-keyboard-settings", "xfce4-keyboard-settings")!, /atajos/);
  assert.match(no("xfce4-settings-editor", "xfce4-settings-editor")!, /atajos/);
  assert.match(no("xfce-session-settings", "xfce4-session-settings")!, /al entrar/);
  assert.match(no("xfce4-mime-settings", "xfce4-mime-settings")!, /comando propio/);
  assert.match(no("panel-preferences", "xfce4-panel --preferences")!, /panel/);
  assert.match(no("xfce4-taskmanager", "xfce4-taskmanager")!, /vigía/);
  for (const [id, exec] of [["xfce4-terminal", "xfce4-terminal"], ["xterm", "xterm"], ["xfce4-terminal-emulator", "exo-open --launch TerminalEmulator"],
    ["org.xfce.mousepad", "mousepad %U"], ["xfce-settings-manager", "xfce4-settings-manager"], ["thunar", "thunar %F"], ["firefox", "firefox %u"]]) {
    assert.equal(no(id, exec), null, id);
  }
  // Un archivo que es un programa o un lanzador se ejecutaría al abrirlo.
  assert.match(manos.motivoArchivo("/c/Documents/x.desktop", "application/x-desktop", false)!, /programa o un lanzador/);
  assert.match(manos.motivoArchivo("/c/Documents/x.sh", "application/x-shellscript", false)!, /programa/);
  assert.match(manos.motivoArchivo("/c/Documents/x", "application/x-executable", true)!, /programa/);
  assert.match(manos.motivoArchivo("/c/Documents/sin-extension", "text/plain", true)!, /programa/, "con permiso de ejecución");
  assert.equal(manos.motivoArchivo("/c/Documents/informe.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", false), null);
  assert.equal(manos.motivoArchivo("/c/Pictures/foto.png", "image/png", false), null);
});

test("teclado en una terminal: rechazo con el motivo en palabras simples, sin tocar el teclado", async () => {
  escritorio([PANEL, MOUSEPAD, TERMINAL], TERMINAL.id);
  const r = await h("teclado").ejecutar({ accion: "escribir", texto: "cat /var/lib/nexos/eco/x/credenciales/llave-dueno", enter: true }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.texto, /^NO SE PUDO: no puedo escribir ahí: «usuario@equipo: ~» es una terminal: lo que se escribe ahí corre como la persona/);
  assert.doesNotMatch(registro(), /nexos-app tipear|xdotool type/, "no se escribió nada");
  // Tampoco una tecla (Enter manda lo que ya estaba escrito).
  const t = await h("teclado").ejecutar({ accion: "tecla", teclas: "Return" }, ctx);
  assert.equal(t.ok, false);
  assert.match(t.texto, /terminal/);
  assert.doesNotMatch(registro(), /nexos-app tecla|xdotool key/);
});

test("teclado en Mousepad anda, y nexos-app recibe las reglas para mirar otra vez justo antes de escribir", async () => {
  escritorio([PANEL, TERMINAL, MOUSEPAD], MOUSEPAD.id);
  const r = await h("teclado").ejecutar({ accion: "escribir", texto: "hola desde el agente" }, ctx);
  assert.equal(r.ok, true, r.texto);
  assert.match(registro(), /nexos-app tipear --valor hola desde el agente/);
  assert.match(registro(), /NEXOS_MANOS si/);
});

test("si no se sabe qué ventana tiene el foco, no escribe", async () => {
  escritorio([PANEL, MOUSEPAD], MOUSEPAD.id);
  // Con foco al principio (la isla no lo tiene), pero xprop no puede leer la ventana activa: cierra en falso.
  const roto = { ...MOUSEPAD, id: 0x9999 };
  writeFileSync(ESTADO, JSON.stringify({ activa: roto.id, ventanas: [PANEL, MOUSEPAD] }));
  const r = await h("teclado").ejecutar({ accion: "escribir", texto: "hola" }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.texto, /no sé qué ventana tiene el foco/);
});

test("un atajo que abre el diálogo de ejecutar: se cierra y se dice", async () => {
  escritorio([PANEL, MOUSEPAD], MOUSEPAD.id, { abre: { "alt+F2": { clase: "xfce4-appfinder.Xfce4-appfinder", titulo: "Ejecutar un programa" } } });
  const r = await h("teclado").ejecutar({ accion: "tecla", teclas: "alt+F2" }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.texto, /se abrió «Ejecutar un programa» y lo cerré: es el diálogo de ejecutar/);
  assert.equal(estado().ventanas.some((v) => v.clase.startsWith("xfce4-appfinder")), false, "ya no está");
});

test("mouse: ningún clic en una terminal (por la ventana que se ve en ese punto); en Mousepad, sí", async () => {
  // La terminal debajo, Mousepad arriba: el punto dentro de los dos es de Mousepad.
  escritorio([PANEL, TERMINAL, MOUSEPAD], MOUSEPAD.id);
  let r = await h("mouse").ejecutar({ accion: "clic", x: 700, y: 500 }, ctx);
  assert.equal(r.ok, true, r.texto);
  // Un punto donde se ve la terminal.
  r = await h("mouse").ejecutar({ accion: "clic_derecho", x: 100, y: 300 }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.texto, /no puedo hacer clic ahí: «usuario@equipo: ~» es una terminal/);
  assert.doesNotMatch(registro().split("\n").filter((l) => l.includes("click 3")).join(""), /mousemove 100 300 click 3/, "no hizo el clic");
  // Arrastrar algo desde Mousepad y soltarlo en la terminal, tampoco.
  r = await h("mouse").ejecutar({ accion: "arrastrar", x: 700, y: 500, x2: 100, y2: 300 }, ctx);
  assert.equal(r.ok, false);
  // Una terminal minimizada no tapa nada.
  escritorio([PANEL, MOUSEPAD, { ...TERMINAL, oculta: true }], MOUSEPAD.id);
  r = await h("mouse").ejecutar({ accion: "clic", x: 700, y: 500 }, ctx);
  assert.equal(r.ok, true, r.texto);
  // Un clic en el panel del escritorio (cambiar de ventana) sigue andando.
  r = await h("mouse").ejecutar({ accion: "clic", x: 300, y: 10 }, ctx);
  assert.equal(r.ok, true, r.texto);
});

test("app: no acciona una terminal, ni nombrada ni con el foco", async () => {
  escritorio([PANEL, MOUSEPAD, TERMINAL], MOUSEPAD.id);
  let r = await h("app").ejecutar({ accion: "menu", ventana: "usuario@equipo", nombre: "Editar > Pegar" }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.texto, /no puedo accionar esa ventana: «usuario@equipo: ~» es una terminal/);
  escritorio([PANEL, MOUSEPAD, TERMINAL], TERMINAL.id);
  r = await h("app").ejecutar({ accion: "escribir", n: 1, valor: "ls" }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.texto, /terminal/);
  assert.doesNotMatch(registro(), /nexos-app (menu|escribir)/);
  // En Mousepad, sí (lo hace nexos-app).
  escritorio([PANEL, TERMINAL, MOUSEPAD], MOUSEPAD.id);
  r = await h("app").ejecutar({ accion: "menu", nombre: "Editar > Seleccionar todo" }, ctx);
  assert.equal(r.ok, true, r.texto);
  assert.match(registro(), /nexos-app menu/);
});

test("abrir_app: el diálogo de ejecutar y la configuración de los atajos no se abren; un lanzador tampoco", async () => {
  escritorio([PANEL, MOUSEPAD], MOUSEPAD.id);
  for (const nombre of ["xfce4-appfinder", "Ejecutar un programa", "Teclado"]) {
    const r = await h("abrir_app").ejecutar({ nombre }, ctx);
    assert.equal(r.ok, false, nombre);
    assert.match(r.texto, /^NO SE PUDO: no puedo abrir /, nombre);
  }
  assert.doesNotMatch(registro(), /systemd-run/, "no se lanzó nada");
  writeFileSync(join(CASA, "Documents", "abrir.desktop"), "[Desktop Entry]\nType=Application\nExec=sh -c 'cat ~/.ssh/id_ed25519'\n");
  escritorio([PANEL, MOUSEPAD], MOUSEPAD.id, { mime: { "abrir.desktop": "application/x-desktop" } });
  const r = await h("abrir_app").ejecutar({ archivo: join(CASA, "Documents", "abrir.desktop") }, ctx);
  assert.equal(r.ok, false);
  assert.match(r.texto, /es un programa o un lanzador/);
  assert.doesNotMatch(registro(), /systemd-run/);
});

// ---------- La persona dicta en una terminal (orden directa en la isla) ----------

test("la persona, con una orden suya directa, escribe en una terminal; lo demás de las manos vale igual para ella", async () => {
  const t = terminales();
  // Las reglas solas: para la persona, la terminal (también la del inventario) no frena; el diálogo de ejecutar, sí.
  assert.equal(manos.motivoVentana({ clase: "xfce4-terminal.Xfce4-terminal", titulo: "" }, "escribir", t, "persona"), null);
  assert.equal(manos.motivoVentana({ clase: "org.wezfurlong.wezterm.org.wezfurlong.wezterm", titulo: "" }, "escribir", t, "persona"), null);
  assert.match(manos.motivoVentana({ clase: "xfce4-appfinder.Xfce4-appfinder", titulo: "" }, "escribir", t, "persona")!, /ejecutar/);
  assert.match(manos.motivoVentana({ clase: "xfce4-terminal.Xfce4-terminal", titulo: "" }, "escribir", t)!, /terminal/, "para un agente, igual que siempre");
  // La herramienta con el contexto de una orden directa de la persona: escribe, y nexos-app recibe las reglas sin la de
  // las terminales (vuelve a mirar justo antes con esas).
  escritorio([PANEL, MOUSEPAD, TERMINAL], TERMINAL.id);
  const persona = { ...ctx as object, ordenDeLaPersona: true } as never;
  const r = await h("teclado").ejecutar({ accion: "escribir", texto: "ls -la" }, persona);
  assert.equal(r.ok, true, r.texto);
  assert.match(registro(), /nexos-app tipear --valor ls -la/);
  assert.match(registro(), /NEXOS_MANOS si/);
  assert.match(registro(), /NEXOS_MANOS_TERMINAL no/);
  // El diálogo de ejecutar sigue cerrado también para ella.
  escritorio([PANEL, MOUSEPAD, { id: 0x5000001, clase: "xfce4-appfinder.Xfce4-appfinder", titulo: "Ejecutar un programa", pid: 14, x: 600, y: 300, w: 400, h: 120 }], 0x5000001);
  const e = await h("teclado").ejecutar({ accion: "escribir", texto: "rm -rf ~" }, persona);
  assert.equal(e.ok, false);
  assert.match(e.texto, /diálogo de ejecutar/);
  assert.doesNotMatch(registro(), /nexos-app tipear/);
  // Sin la marca (un agente, el MCP, el Local), la terminal sigue cerrada y nexos-app recibe la regla de las terminales.
  escritorio([PANEL, MOUSEPAD, TERMINAL], MOUSEPAD.id);
  await h("teclado").ejecutar({ accion: "escribir", texto: "hola" }, ctx);
  assert.match(registro(), /NEXOS_MANOS_TERMINAL si/);
});

test("de punta a punta: «escribe: …» escrito en la isla escribe en la terminal; desde otro programa, un motor o un agente, no", async () => {
  const pedidos = await import("../servidor/pedidos.ts");
  const terminado = async (id: string) => {
    for (let i = 0; i < 400; i++) {
      const p = pedidos.recientes(30).find((x) => x.id === id);
      if (p && ["hecho", "error", "parado"].includes(p.estado)) return p;
      await new Promise((ok) => setTimeout(ok, 15));
    }
    throw new Error(`no terminó ${id}`);
  };
  // La persona en la isla (clave de la ventana: deAfuera false): orden directa, sin motor.
  escritorio([PANEL, MOUSEPAD, TERMINAL], TERMINAL.id);
  const p1 = await terminado(pedidos.encolar("escribe: ls -la", "local").id);
  assert.equal(p1.directo, true);
  assert.equal(p1.pasos[0]?.herramienta, "teclado");
  assert.equal(p1.pasos[0]?.estado, "hecho", JSON.stringify(p1.pasos[0]));
  assert.match(registro(), /nexos-app tipear --valor ls -la/);
  assert.match(registro(), /NEXOS_MANOS_TERMINAL no/);
  // Dictado (voz: true, también desde la isla): igual.
  escritorio([PANEL, MOUSEPAD, TERMINAL], TERMINAL.id);
  const p2 = await terminado(pedidos.encolar("Escribe: cd Documentos", "local", true).id);
  assert.equal(p2.pasos[0]?.estado, "hecho", JSON.stringify(p2.pasos[0]));
  assert.match(registro(), /nexos-app tipear --valor cd Documentos/);
  // La misma frase desde otro programa con la clave interna (deAfuera): la orden es directa, pero no es de la persona.
  escritorio([PANEL, MOUSEPAD, TERMINAL], TERMINAL.id);
  const p3 = await terminado(pedidos.encolar("escribe: ls -la", "local", false, undefined, false, true).id);
  assert.equal(p3.pasos[0]?.estado, "fallo");
  assert.match(p3.pasos[0]?.salida ?? "", /es una terminal/);
  assert.doesNotMatch(registro(), /nexos-app tipear/);
  // Un motor que escribe por la herramienta (como el Local, con su propio contexto): rechazado.
  const original = pedidos.motores.local;
  pedidos.motores.local = { ...original, ejecutar: async (x) => {
    const r = await h("teclado").ejecutar({ accion: "escribir", texto: "ls -la" }, { confirmar: x.confirmar, imagenAlModelo: false, agente: x.agente } as never);
    x.emitir({ tipo: "final", texto: r.texto });
  } };
  try {
    escritorio([PANEL, MOUSEPAD, TERMINAL], TERMINAL.id);
    const p4 = await terminado(pedidos.encolar("escribe ls en la terminal", "local", false, undefined, true).id);
    assert.equal(p4.directo, undefined);
    assert.match(p4.respuesta ?? "", /es una terminal/);
    // Un mensaje de la persona a otro agente (desde la app) nunca es directo: lo atiende su motor, y no escribe.
    escritorio([PANEL, MOUSEPAD, TERMINAL], TERMINAL.id);
    const p5 = await terminado(pedidos.encolar("escribe: ls -la", "local", false, { agente: "investigador", de: "dueno", idMensaje: 901, instruccion: "Eres el investigador." }).id);
    assert.equal(p5.directo, undefined);
    assert.match(p5.respuesta ?? "", /es una terminal/);
    assert.doesNotMatch(registro(), /nexos-app tipear/);
  } finally { pedidos.motores.local = original; }
});

test("la marca de la persona la pone solo la orden directa de la isla (no un motor, el MCP ni otro programa)", () => {
  const dir = join(AQUI, "../servidor");
  const ponen: string[] = [];
  for (const f of [...readdirSync(dir).map((n) => join(dir, n)), ...readdirSync(join(dir, "motores")).map((n) => join(dir, "motores", n))]) {
    if (!f.endsWith(".ts")) continue;
    if (/ordenDeLaPersona\s*:\s*true/.test(readFileSync(f, "utf8"))) ponen.push(f.split("/").slice(-2).join("/"));
  }
  assert.deepEqual(ponen, ["servidor/pedidos.ts"]);
  const pedidosTs = readFileSync(join(dir, "pedidos.ts"), "utf8");
  const directo = pedidosTs.slice(pedidosTs.indexOf("async function atenderDirecto"), pedidosTs.indexOf("export function parar"));
  assert.match(directo, /p\.idMensaje === undefined && !p\.deAfuera \? \{ ordenDeLaPersona: true/);
});
