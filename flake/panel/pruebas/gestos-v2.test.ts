// Gestos v2 en el panel (spec de gestos 13.4 a 13.6; criterios 34 a 41 y la parte del panel del 42). El motor de
// verdad no corre: las pruebas mandan los eventos que él manda (sus reglas se prueban en flake/gestos/pruebas).
//
// Sin pantalla (cualquier máquina): un X de mentira (x-falso.py) imita xdotool, wmctrl y xprop y guarda las ventanas.
// Con pantalla y gestor de ventanas (NexOS, o Xvfb con xfwm4): NEXOS_PRUEBA_X=1 y DISPLAY, con una ventana de prueba
// de Xlib (flake/gestos/pruebas/ventana_de_prueba.py) y el mini visor de verdad.
//
// Correr: node --test flake/panel/pruebas/gestos-v2.test.ts
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = dirname(fileURLToPath(import.meta.url));
const GESTOS = join(AQUI, "..", "..", "gestos");
// Python con ruta completa: dentro de Nix no hay /usr/bin/env.
const PYTHON = (process.env.PATH ?? "").split(":").map((d) => join(d, "python3")).find((p) => existsSync(p)) ?? "python3";
const REAL = process.env.NEXOS_PRUEBA_X === "1" && !!process.env.DISPLAY;
const TMP = mkdtempSync(join(tmpdir(), "nexos-gestos-v2-"));
const BIN = join(TMP, "bin");
const ESTADO_X = join(TMP, "x.json");
const VISOR_LOG = join(TMP, "visor.log");
mkdirSync(BIN, { recursive: true });

// Todo lo del panel va a una carpeta de prueba: ni la configuración ni el registro de la persona se tocan.
process.env.HOME = join(TMP, "home");
process.env.NEXOS_ESTADO = join(TMP, "estado");
process.env.NEXOS_DIR_CONFIG = join(TMP, "config");
process.env.XDG_RUNTIME_DIR = join(TMP, "run");
process.env.NEXOS_CONFIG = join(TMP, "no-hay-config.json");
process.env.NEXOS_X_FALSO = ESTADO_X;

function ejecutable(ruta: string, texto: string): void {
  writeFileSync(ruta, texto);
  chmodSync(ruta, 0o755);
}

if (REAL) {
  // El mini visor de verdad (Python con Xlib), desde el código de la rama.
  ejecutable(join(BIN, "nexos-gestos-visor"), `#!/bin/sh\nexec ${PYTHON} -c 'import sys; sys.path.insert(0, "${GESTOS}"); from nexos_gestos.visor import main; sys.exit(main())'\n`);
  // Lanzar apps y sitios no hace falta de verdad: se anota.
  for (const n of ["systemd-run"]) ejecutable(join(BIN, n), `#!/bin/sh\necho "${n} $*" >> "${ESTADO_X}.log"\n`);
} else {
  for (const n of ["xdotool", "wmctrl", "xprop", "xwininfo", "xrandr", "systemd-run", "xfdesktop"]) {
    ejecutable(join(BIN, n), `#!/bin/sh\nexec ${PYTHON} ${join(AQUI, "x-falso.py")} ${n} "$@"\n`);
  }
  ejecutable(join(BIN, "nexos-gestos-visor"), `#!${PYTHON}
import sys, json
with open(${JSON.stringify(VISOR_LOG)}, "a") as f:
    for l in sys.stdin:
        f.write(l); f.flush()
        m = json.loads(l)
        if "img" in m: print(json.dumps({"visible": True}), flush=True)
        if m.get("fin"): print(json.dumps({"visible": False}), flush=True)
        if m.get("salir"): break
`);
}
process.env.PATH = `${BIN}:${process.env.PATH}`;
process.env.NEXOS_GESTOS_VISOR_BIN = join(BIN, "nexos-gestos-visor");

const ID = 0x3a00001;
function estadoFalso(): Record<string, unknown> {
  return {
    pantalla: [1920, 1080], area: [0, 0, 1920, 1080], activa: ID, puntero: [100, 100], mostrando_escritorio: 0,
    ventanas: [
      { id: ID, clase: "nexos-prueba.nexos-prueba", titulo: "Prueba de gestos", x: 300, y: 200, w: 640, h: 400, estado: [] },
      { id: 0x1200001, clase: "nexos-panel.Chromium", titulo: "NexOS Panel", x: 680, y: 3, w: 560, h: 26, estado: [] },
      { id: 0x1300001, clase: "plank.Plank", titulo: "plank", x: 700, y: 1030, w: 520, h: 50, estado: [] },
    ],
    // El dock: una barra de abajo que no reserva espacio (el mini visor va por encima).
    barras: [{ id: 0x1400001, clase: "xfce4-panel.Xfce4-panel", titulo: "xfce4-panel", x: 0, y: 1024, w: 1920, h: 56, estado: [] }],
  };
}

type G = typeof import("../servidor/gestos.ts");
let g: G["paraPruebas"];
let pedir: G["pedirGestos"];
const isla: { linea: string; boton?: { texto: string } }[] = [];
let prueba: ChildProcess | null = null;
let idPrueba = ID;
const otras: ChildProcess[] = [];

function sh(cmd: string, args: string[]): string {
  try { return execFileSync(cmd, args, { encoding: "utf8", timeout: 5_000 }).trim(); } catch { return ""; }
}
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms));

function log(): string {
  return existsSync(ESTADO_X + ".log") ? readFileSync(ESTADO_X + ".log", "utf8") : "";
}

/** Una ventana de prueba de Xlib; devuelve su id cuando ya está a la vista. */
async function ventanaReal(args: string[] = []): Promise<{ id: number; p: ChildProcess; clics: number[] }> {
  const p = spawn(PYTHON, [join(GESTOS, "pruebas", "ventana_de_prueba.py"), ...args], { stdio: ["pipe", "pipe", "inherit"] });
  const clics: number[] = [];
  const id = await new Promise<number>((ok, mal) => {
    let resto = "";
    const reloj = setTimeout(() => mal(new Error("la ventana de prueba no apareció")), 8_000);
    p.stdout!.on("data", (d: Buffer) => {
      resto += d.toString();
      const l = resto.split("\n");
      resto = l.pop() ?? "";
      for (const t of l) {
        const m = JSON.parse(t) as { id?: number; boton?: number };
        if (m.id) { clearTimeout(reloj); ok(m.id); }
        if (m.boton) clics.push(m.boton);
      }
    });
  });
  await esperar(300);
  return { id, p, clics };
}
let clicsPrueba: number[] = [];

/** Contenido de la ventana (como lo da xdotool) y su estado. */
function geometria(id = idPrueba): { x: number; y: number; w: number; h: number } {
  if (!REAL) {
    const v = (JSON.parse(readFileSync(ESTADO_X, "utf8")).ventanas as { id: number; x: number; y: number; w: number; h: number }[]).find((w) => w.id === id)!;
    return { x: v.x, y: v.y, w: v.w, h: v.h };
  }
  // xwininfo: xdotool getwindowgeometry suma dos veces el marco de xfwm4.
  const s = sh("xwininfo", ["-id", String(id)]);
  const n = (k: string) => Number((new RegExp(`${k}:\\s*(-?\\d+)`).exec(s) ?? [])[1]);
  return { x: n("Absolute upper-left X"), y: n("Absolute upper-left Y"), w: n("Width"), h: n("Height") };
}
function estadoWm(id = idPrueba): string {
  return sh("xprop", ["-id", String(id), "_NET_WM_STATE"]);
}
function marco(id = idPrueba): { l: number; r: number; t: number; b: number } {
  const n = (sh("xprop", ["-id", String(id), "_NET_FRAME_EXTENTS"]).split("=")[1] ?? "").split(",").map(Number);
  return n.length === 4 && n.every(Number.isFinite) ? { l: n[0], r: n[1], t: n[2], b: n[3] } : { l: 0, r: 0, t: 0, b: 0 };
}
function area(): { x: number; y: number; w: number; h: number } {
  const m = /=\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d+)/.exec(sh("xprop", ["-root", "_NET_WORKAREA"]))!;
  return { x: +m[1], y: +m[2], w: +m[3], h: +m[4] };
}

/** La ventana de prueba, activa, sin maximizar y en (300, 200) de 640 x 400. */
async function reiniciarVentana(): Promise<void> {
  if (!REAL) { writeFileSync(ESTADO_X, JSON.stringify(estadoFalso())); return; }
  const hex = "0x" + idPrueba.toString(16);
  sh("wmctrl", ["-ir", hex, "-b", "remove,maximized_vert,maximized_horz"]);
  sh("wmctrl", ["-ir", hex, "-b", "remove,fullscreen"]);
  await esperar(150);
  sh("wmctrl", ["-ir", hex, "-e", "0,300,200,640,400"]);
  sh("wmctrl", ["-ia", hex]);
  await esperar(300);
}

async function arrastrar(dx: number, dy: number, motivo = "soltar"): Promise<void> {
  await g.evento({ tipo: "arrastre", fase: "inicio" });
  for (const f of [0.25, 0.5, 0.75, 1]) await g.evento({ tipo: "arrastre", fase: "mueve", dx: dx * f, dy: dy * f });
  await g.evento({ tipo: "arrastre", fase: "fin", motivo, dx, dy });
  await esperar(REAL ? 400 : 0);
}

before(async () => {
  if (REAL) {
    const v = await ventanaReal();
    prueba = v.p;
    idPrueba = v.id;
    clicsPrueba = v.clics;
  } else {
    writeFileSync(ESTADO_X, JSON.stringify(estadoFalso()));
  }
  const eventos = await import("../servidor/eventos.ts");
  eventos.oir((e) => { if (e.tipo === "gestos") isla.push(e as unknown as { linea: string; boton?: { texto: string } }); });
  const m = await import("../servidor/gestos.ts");
  g = m.paraPruebas;
  pedir = m.pedirGestos;
  // Las familias v2 se prenden como lo haría la persona en "Ajustar" (de fábrica están apagadas: se prueba abajo).
  g.ajustar({ mover: true, desplazar: true, atajos: true });
});

after(() => {
  prueba?.stdin?.end();
  prueba?.kill();
  for (const p of otras) p.kill();
  // Apagar los gestos cierra el mini visor (si quedó abierto, la prueba no terminaría).
  pedir?.({ accion: "preferencia", valor: "apagados" });
  if (!process.env.NEXOS_PRUEBA_GUARDAR) rmSync(TMP, { recursive: true, force: true });
});

test("de fábrica las familias nuevas están apagadas", () => {
  const a = JSON.parse(readFileSync(join(TMP, "config", "gestos-ajustes.json"), "utf8"));
  // Las prendió esta prueba; lo de fábrica sale del mismo normalizador con un archivo vacío.
  writeFileSync(join(TMP, "config", "gestos-ajustes.json"), "{}");
  const f = g.releerAjustes();
  assert.equal(f.mover, false);
  assert.equal(f.desplazar, false);
  assert.equal(f.atajos, false);
  assert.deepEqual(f.atajo1, { tipo: "ventanas" });
  assert.equal(f.atajo3.tipo, "sitio");
  assert.match(f.atajo3.valor ?? "", /youtube\.com/);
  assert.deepEqual(f.atajo4, { tipo: "nada" });
  writeFileSync(join(TMP, "config", "gestos-ajustes.json"), JSON.stringify(a));
  g.releerAjustes();
});

test("34: pinza, mover y soltar deja la ventana donde se espera (20 px de margen) y la isla dice Moviendo", async () => {
  await reiniciarVentana();
  const antes = geometria();
  const A = REAL ? area() : { x: 0, y: 0, w: 1920, h: 1080 };
  const px = A.w / 2.5;
  isla.length = 0;
  await arrastrar(0.5, 0.25);
  const d = geometria();
  assert.ok(Math.abs(d.x - (antes.x + 0.5 * px)) <= 20, `x ${d.x}, esperado ${antes.x + 0.5 * px}`);
  assert.ok(Math.abs(d.y - (antes.y + 0.25 * px)) <= 20, `y ${d.y}, esperado ${antes.y + 0.25 * px}`);
  assert.ok(isla.some((l) => /^Moviendo /.test(l.linea)), JSON.stringify(isla));
  assert.ok(isla.some((l) => /^Movida: /.test(l.linea)));
});

test("35: soltar en cada franja: media pantalla izquierda, derecha o maximizada; en el centro queda donde se soltó", async () => {
  const A = REAL ? area() : { x: 0, y: 0, w: 1920, h: 1080 };
  const px = A.w / 2.5;
  const tol = 20;
  // El centro de la ventana (300 + 320 = 620 en x) tiene que llegar al 8 % de cada lado.
  await reiniciarVentana();
  await arrastrar((A.x + 0.03 * A.w - 620) / px, 0);
  let d = geometria(), m = REAL ? marco() : { l: 0, r: 0, t: 0, b: 0 };
  assert.ok(Math.abs(d.x - m.l - A.x) <= tol && Math.abs(d.w + m.l + m.r - A.w / 2) <= tol && Math.abs(d.h + m.t + m.b - A.h) <= tol, `izquierda ${JSON.stringify(d)}`);
  assert.ok(isla.some((l) => l.linea === "Suelta para media pantalla izquierda"));

  await reiniciarVentana();
  await arrastrar((A.x + 0.97 * A.w - 620) / px, 0);
  d = geometria();
  assert.ok(Math.abs(d.x - m.l - (A.x + A.w / 2)) <= tol && Math.abs(d.w + m.l + m.r - A.w / 2) <= tol, `derecha ${JSON.stringify(d)}`);

  await reiniciarVentana();
  await arrastrar(0, (A.y + 0.02 * A.h - 400) / px);
  if (REAL) await esperar(300);
  const e = REAL ? estadoWm() : JSON.stringify(JSON.parse(readFileSync(ESTADO_X, "utf8")).ventanas[0].estado);
  assert.match(e, /MAXIMIZED_VERT/);
  assert.match(e, /MAXIMIZED_HORZ/);

  await reiniciarVentana();
  const antes = geometria();
  await arrastrar(0.4, 0.2);
  d = geometria();
  assert.ok(Math.abs(d.x - (antes.x + 0.4 * px)) <= tol && Math.abs(d.y - (antes.y + 0.2 * px)) <= tol && d.w === antes.w, `centro ${JSON.stringify(d)}`);
});

test("36: si se pierde la mano la ventana queda donde está y 'Volver a su lugar' la devuelve", async () => {
  await reiniciarVentana();
  const antes = geometria();
  const A = REAL ? area() : { x: 0, y: 0, w: 1920, h: 1080 };
  const px = A.w / 2.5;
  isla.length = 0;
  await g.evento({ tipo: "arrastre", fase: "inicio" });
  await g.evento({ tipo: "arrastre", fase: "mueve", dx: -0.6, dy: 0 });   // hacia la franja izquierda
  await g.evento({ tipo: "arrastre", fase: "fin", motivo: "perdida", dx: -0.6, dy: 0 });
  await esperar(REAL ? 400 : 0);
  const d = geometria();
  assert.ok(Math.abs(d.x - (antes.x - 0.6 * px)) <= 20, `queda donde está: ${JSON.stringify(d)}`);
  assert.equal(d.w, antes.w, "sin ajuste a los bordes");
  const aviso = isla.find((l) => l.boton);
  assert.equal(aviso?.boton?.texto, "Volver a su lugar");
  const r = await g.volver();
  assert.equal(r.ok, true);
  await esperar(REAL ? 400 : 0);
  const v = geometria();
  assert.ok(Math.abs(v.x - antes.x) <= 20 && Math.abs(v.y - antes.y) <= 20, `volvió: ${JSON.stringify(v)}`);
  assert.equal((await g.volver()).ok, false, "una sola vez");
});

test("37: la isla, el dock y una ventana a pantalla completa no se mueven; una maximizada se restaura al agarrarla", async () => {
  const casos: [string, () => Promise<number>][] = REAL ? [
    ["isla", async () => { const v = await ventanaReal(["--clase", "nexos-panel", "--titulo", "NexOS Panel", "--x", "700", "--y", "40", "--ancho", "560", "--alto", "60"]); otras.push(v.p); return v.id; }],
    ["dock", async () => { const v = await ventanaReal(["--clase", "plank", "--titulo", "plank", "--x", "700", "--y", "900", "--ancho", "400", "--alto", "60"]); otras.push(v.p); return v.id; }],
  ] : [["isla", async () => 0x1200001], ["dock", async () => 0x1300001]];
  for (const [nombre, crear] of casos) {
    await reiniciarVentana();
    const id = await crear();
    if (REAL) { sh("wmctrl", ["-ia", "0x" + id.toString(16)]); await esperar(300); }
    else { const e = JSON.parse(readFileSync(ESTADO_X, "utf8")); e.activa = id; writeFileSync(ESTADO_X, JSON.stringify(e)); }
    const antes = geometria(id);
    isla.length = 0;
    await arrastrar(0.4, 0.2);
    assert.deepEqual(geometria(id), antes, nombre);
    assert.ok(isla.some((l) => l.linea === "Esta ventana no se mueve"), `${nombre}: ${JSON.stringify(isla)}`);
  }
  // Pantalla completa.
  await reiniciarVentana();
  const hex = "0x" + idPrueba.toString(16);
  if (REAL) { sh("wmctrl", ["-ir", hex, "-b", "add,fullscreen"]); await esperar(400); }
  else { const e = JSON.parse(readFileSync(ESTADO_X, "utf8")); e.ventanas[0].estado = ["_NET_WM_STATE_FULLSCREEN"]; writeFileSync(ESTADO_X, JSON.stringify(e)); }
  const full = geometria();
  isla.length = 0;
  await arrastrar(0.4, 0.2);
  assert.deepEqual(geometria(), full);
  assert.ok(isla.some((l) => /pantalla completa/.test(l.linea)));
  // Maximizada: se restaura al agarrar y se mueve.
  await reiniciarVentana();
  if (REAL) { sh("wmctrl", ["-ir", hex, "-b", "add,maximized_vert,maximized_horz"]); await esperar(400); }
  else sh("wmctrl", ["-ir", hex, "-b", "add,maximized_vert,maximized_horz"]);
  await arrastrar(0.1, 0.1);
  const e = REAL ? estadoWm() : JSON.stringify(JSON.parse(readFileSync(ESTADO_X, "utf8")).ventanas[0].estado);
  assert.doesNotMatch(e, /MAXIMIZED/);
  assert.ok(geometria().w <= 660, "volvió a su tamaño de antes");
});

test("38: si el arrastre termina con el puño, la ventana queda abierta donde se soltó", async () => {
  await reiniciarVentana();
  await arrastrar(0.3, 0, "puno");
  if (REAL) assert.ok(sh("wmctrl", ["-l"]).includes("0x" + idPrueba.toString(16).padStart(8, "0")));
  else assert.ok((JSON.parse(readFileSync(ESTADO_X, "utf8")).ventanas as { id: number }[]).some((v) => v.id === ID));
  assert.ok(!log().includes("cerrada"));
});

test("39: dos dedos hacia abajo: la rueda baja 5 muescas en la ventana activa, aunque el puntero esté en otro lado", async () => {
  await reiniciarVentana();
  if (REAL) { sh("xdotool", ["mousemove", "5", "5"]); await esperar(100); clicsPrueba.length = 0; }
  const antes = REAL ? "" : log();
  await g.evento({ tipo: "gesto", gesto: "desplazar_abajo", muescas: 5, t: 0 });
  await esperar(REAL ? 500 : 0);
  if (REAL) {
    assert.deepEqual(clicsPrueba, [5, 5, 5, 5, 5]);
    const p = sh("xdotool", ["getmouselocation", "--shell"]);
    assert.match(p, /^X=5$/m, "el puntero vuelve a su lugar");
  } else {
    const nuevo = log().slice(antes.length);
    assert.match(nuevo, new RegExp(`click 5 x 5 sobre ${ID}`));
    assert.match(nuevo, /mousemove vuelve 100 100/);
  }
  // Apagado en "Ajustar": nada.
  g.ajustar({ desplazar: false });
  if (REAL) clicsPrueba.length = 0;
  const antes2 = log();
  await g.evento({ tipo: "gesto", gesto: "desplazar_abajo", muescas: 5, t: 0 });
  await esperar(REAL ? 300 : 0);
  if (REAL) assert.deepEqual(clicsPrueba, []); else assert.equal(log(), antes2);
  g.ajustar({ desplazar: true });
});

test("40 y 41: atajos por cantidad de dedos; cambiar tres dedos a otra app rige sin reiniciar el motor y sigue tras reiniciar", async () => {
  const antes = log();
  await g.evento({ tipo: "gesto", gesto: "atajo_3", dedos: 3, t: 0 });
  assert.match(log().slice(antes.length), /systemd-run .*xdg-open https:\/\/www\.youtube\.com/);
  if (!REAL) {
    const a1 = log();
    await g.evento({ tipo: "gesto", gesto: "atajo_1", dedos: 1, t: 0 });
    assert.match(log().slice(a1.length), /xfdesktop --windowlist/);
  }
  // Cuatro dedos está en "nada" de fábrica: no hace nada.
  const a4 = log();
  isla.length = 0;
  await g.evento({ tipo: "atajo", fase: "inicio", dedos: 4, t: 0 });
  await g.evento({ tipo: "gesto", gesto: "atajo_4", dedos: 4, t: 0 });
  assert.equal(log(), a4);
  assert.equal(isla.length, 0);
  // Criterio 41: tres dedos pasa a abrir otra app desde "Ajustar".
  g.ajustar({ atajo3: { tipo: "app", valor: "org.gnome.Calculator", nombre: "Calculadora" } });
  isla.length = 0;
  await g.evento({ tipo: "atajo", fase: "inicio", dedos: 3, t: 0 });
  assert.ok(isla.some((l) => l.linea === "Tres dedos: Calculadora…"), JSON.stringify(isla));
  const a3 = log();
  await g.evento({ tipo: "gesto", gesto: "atajo_3", dedos: 3, t: 0 });
  assert.match(log().slice(a3.length), /systemd-run .*gtk-launch org\.gnome\.Calculator/);
  // "Reiniciar la sesión": el panel vuelve a leer sus ajustes del disco.
  const r = g.releerAjustes();
  assert.equal(r.atajo3.valor, "org.gnome.Calculator");
  // Una dirección que no es http ni https no se guarda.
  g.ajustar({ atajo1: { tipo: "sitio", valor: "file:///etc/passwd" } });
  assert.deepEqual(g.releerAjustes().atajo1, { tipo: "ventanas" });
});

test("42 (panel): el mini visor se lanza al primer cuadro, abajo a la derecha por encima del dock, y se esconde al terminar", async () => {
  const img = Buffer.alloc(80 * 60 * 3, 90).toString("base64");
  await g.evento({ tipo: "mini", img, ancho: 80, alto: 60, puntos: null, pose: "abierta", armado: true, t: 0 });
  await esperar(REAL ? 1500 : 400);
  assert.equal(g.visorVisible(), true);
  if (!REAL) {
    const l = readFileSync(VISOR_LOG, "utf8").trim().split("\n").map((t) => JSON.parse(t));
    // 1920 - 200 - 16 = 1704; el dock de mentira empieza en y = 1024: 1024 - 150 - 16 = 858.
    assert.deepEqual(l.find((m) => m.lugar)?.lugar, [1704, 858]);
    const c = l.find((m) => m.img);
    assert.equal(c.texto, "Palma");
    assert.equal(Buffer.from(c.img, "base64").length, 80 * 60 * 3, "al visor llega solo la imagen de 80 x 60");
  }
  await g.evento({ tipo: "mini", fin: true, t: 1 });
  await esperar(REAL ? 800 : 300);
  assert.equal(g.visorVisible(), false);
  // "Nunca" en Ajustar: no se lanza ni recibe nada.
  g.ajustar({ minivisor: "nunca" });
  await g.evento({ tipo: "mini", img, ancho: 80, alto: 60, puntos: null, pose: "abierta", armado: true, t: 2 });
  await esperar(300);
  assert.equal(g.visorVisible(), false);
  g.ajustar({ minivisor: "auto" });
});
