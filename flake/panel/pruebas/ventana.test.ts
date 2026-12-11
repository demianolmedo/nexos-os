// La isla en el primer inicio (B, 11-dic): con un Chromium lento, el panel tomaba la ventana líder de GDK del mismo
// Chromium (WM_CLASS "chromium", "nexos-panel"; 10x10, nunca se muestra) porque a los 10 s sin ventana mapeaba todo lo
// que `xdotool search --class nexos-panel` encontraba. xfwm4 la tomaba, el panel le sacaba el marco a ella y la isla de
// verdad quedaba con el marco de xfwm4, en el dock y sin acomodar. Visto en la ISO 19853cc ("ventana: abierta
// (0x02c00001)") y reproducido en el equipo de prueba frenando Chromium 13 s apenas crea esa ventana.
//
// Sin pantalla: el X de mentira (x-falso.py) y un Chromium de mentira que crea la líder sin mapear y muestra la isla
// recién a los 12 s (más que los 10 s de antes).
//
// Correr: node --test flake/panel/pruebas/ventana.test.ts
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const AQUI = dirname(fileURLToPath(import.meta.url));
// Python con ruta completa: dentro de Nix no hay /usr/bin/env.
const PYTHON = (process.env.PATH ?? "").split(":").map((d) => join(d, "python3")).find((p) => existsSync(p)) ?? "python3";
const TMP = mkdtempSync(join(tmpdir(), "nexos-ventana-"));
const BIN = join(TMP, "bin");
const ESTADO_X = join(TMP, "x.json");
const LANZADOS = join(TMP, "chromium.log");
mkdirSync(BIN, { recursive: true });

// Todo lo del panel va a una carpeta de prueba: ni la configuración ni el perfil de la isla de la persona se tocan.
process.env.HOME = join(TMP, "home");
process.env.NEXOS_ESTADO = join(TMP, "estado");
process.env.NEXOS_DIR_CONFIG = join(TMP, "config");
process.env.XDG_RUNTIME_DIR = join(TMP, "run");
process.env.NEXOS_CONFIG = join(TMP, "no-hay-config.json");
process.env.NEXOS_X_FALSO = ESTADO_X;
process.env.NEXOS_SIN_ESPIA = "1";

function ejecutable(ruta: string, texto: string): void {
  writeFileSync(ruta, texto);
  chmodSync(ruta, 0o755);
}
for (const n of ["xdotool", "wmctrl", "xprop", "xwininfo", "xrandr", "nexos-sin-marco"]) {
  ejecutable(join(BIN, n), `#!/bin/sh\nexec ${PYTHON} ${join(AQUI, "x-falso.py")} ${n} "$@"\n`);
}

const LIDER = 0x3000001;
const ISLA = 0x2800004;
const AGENTES = 0x2800010;
// Chromium de mentira: como el de verdad, primero la ventana líder de GDK (sin mapear) y después, tarde, la isla.
ejecutable(join(BIN, "chromium"), `#!${PYTHON}
import fcntl, json, os, sys, time
ruta = os.environ["NEXOS_X_FALSO"]
demora = float(os.environ.get("NEXOS_CHROMIUM_DEMORA", "0"))
with open(${JSON.stringify(LANZADOS)}, "a") as f:
    f.write(" ".join(sys.argv[1:]) + "\\n")
def agregar(v):
    with open(ruta + ".lock", "w") as candado:
        fcntl.flock(candado, fcntl.LOCK_EX)
        e = json.load(open(ruta))
        e["ventanas"].append(v)
        json.dump(e, open(ruta, "w"), indent=1)
agregar({"id": ${LIDER}, "clase": "chromium.nexos-panel", "titulo": "chromium", "x": 10, "y": 10, "w": 10, "h": 10, "estado": [], "mapeada": False})
time.sleep(demora)
agregar({"id": ${ISLA}, "clase": "127.0.0.1.nexos-panel", "titulo": "NexOS Panel", "x": 894, "y": 0, "w": 132, "h": 32, "estado": []})
time.sleep(600)
`);
process.env.PATH = `${BIN}:${process.env.PATH}`;

function estadoInicial(): void {
  writeFileSync(ESTADO_X, JSON.stringify({
    pantalla: [1920, 1080], area: [0, 32, 1920, 1048], activa: AGENTES, puntero: [100, 100],
    ventanas: [
      // La app de agentes abre en el mismo Chromium de la isla: no es la isla.
      { id: AGENTES, clase: "127.0.0.1__abrir.nexos-panel", titulo: "Agentes", x: 200, y: 200, w: 900, h: 600, estado: [] },
    ],
    barras: [{ id: 0x1400001, clase: "xfce4-panel.Xfce4-panel", titulo: "xfce4-panel", x: 0, y: 1024, w: 1920, h: 56, estado: [] }],
  }));
  rmSync(ESTADO_X + ".log", { force: true });
  rmSync(LANZADOS, { force: true });
}
const xLog = () => (existsSync(ESTADO_X + ".log") ? readFileSync(ESTADO_X + ".log", "utf8") : "");
const ventanas = () => JSON.parse(readFileSync(ESTADO_X, "utf8")).ventanas as Array<{ id: number; mapeada?: boolean; estado: string[]; w: number; h: number }>;
const lanzados = () => (existsSync(LANZADOS) ? readFileSync(LANZADOS, "utf8").trim().split("\n").filter(Boolean).length : 0);

type V = typeof import("../servidor/ventana.ts");
let v: V;
before(async () => { v = await import("../servidor/ventana.ts"); });
after(() => { v?.cerrarVentana(); rmSync(TMP, { recursive: true, force: true }); });

test("esLaIsla: la ventana de la app, no la líder de GDK ni la app de agentes", () => {
  assert.equal(v.esLaIsla("127.0.0.1.nexos-panel", "NexOS Panel"), true);
  // Antes de que la página ponga su título, Chromium muestra la dirección: la clase alcanza.
  assert.equal(v.esLaIsla("127.0.0.1.nexos-panel", "127.0.0.1:8765/?c=abc"), true);
  assert.equal(v.esLaIsla("chromium.nexos-panel", "chromium"), false);
  assert.equal(v.esLaIsla("chromium.nexos-panel", "NexOS Panel"), false);
  assert.equal(v.esLaIsla("127.0.0.1__abrir.nexos-panel", "Agentes"), false);
  assert.equal(v.esLaIsla("127.0.0.1__abrir.nexos-panel", "NexOS Panel"), false);
  // Si otra versión de Chromium arma la instancia distinto, queda el título.
  assert.equal(v.esLaIsla("nexos-panel.Chromium", "NexOS Panel"), true);
  assert.equal(v.esLaIsla("mousepad.Mousepad", "NexOS Panel - notas"), false);
});

test("idVentana no toma la líder de GDK aunque alguien la haya mapeado y esté primera en la lista", async () => {
  estadoInicial();
  const e = JSON.parse(readFileSync(ESTADO_X, "utf8"));
  e.ventanas.unshift({ id: LIDER, clase: "chromium.nexos-panel", titulo: "chromium", x: 10, y: 10, w: 10, h: 10, estado: [] });
  e.ventanas.push({ id: ISLA, clase: "127.0.0.1.nexos-panel", titulo: "NexOS Panel", x: 894, y: 0, w: 132, h: 32, estado: [] });
  writeFileSync(ESTADO_X, JSON.stringify(e));
  assert.equal(await v.idVentana(true), `0x${ISLA.toString(16).padStart(8, "0")}`);
});

test("Chromium lento (12 s): la isla de verdad sale sin marco, fuera del dock y acomodada; la líder no se toca; Super+Espacio en el medio no lanza otro Chromium", { timeout: 60_000 }, async () => {
  estadoInicial();
  process.env.NEXOS_CHROMIUM_DEMORA = "12";
  const t0 = Date.now();
  const apertura = v.abrir("token-de-prueba", true);
  await new Promise((r) => setTimeout(r, 2_000));
  // Super+Espacio mientras Chromium todavía no mostró nada: espera la misma apertura.
  const atajo = v.alternar("token-de-prueba");
  const r = await apertura;
  const ra = await atajo;
  const id = `0x${ISLA.toString(16).padStart(8, "0")}`;
  assert.deepEqual(r, { ok: true, detalle: `abierta (${id})` });
  assert.ok(Date.now() - t0 >= 12_000, "esperó a la isla de verdad");
  assert.equal(ra.ok, true);
  assert.equal(lanzados(), 1, "un solo Chromium");
  const log = xLog();
  assert.doesNotMatch(log, /windowmap/, "no se mapea nada desde el panel");
  assert.match(log, new RegExp(`nexos-sin-marco ${id}`), "el marco se saca a la isla");
  assert.doesNotMatch(log, new RegExp(`${LIDER}|0x0*${LIDER.toString(16)}`), "a la líder de GDK no se le hace nada");
  const isla = ventanas().find((w) => w.id === ISLA)!;
  assert.ok(isla.estado.includes("_NET_WM_STATE_SKIP_TASKBAR") && isla.estado.includes("_NET_WM_STATE_ABOVE") && isla.estado.includes("_NET_WM_STATE_STICKY"), isla.estado.join(","));
  // Acomodada: Super+Espacio la dejó en la caja (560 de ancho), no en el tamaño con que la abrió Chromium.
  assert.equal(isla.w, 560);
  assert.equal(ventanas().find((w) => w.id === LIDER)!.mapeada, false, "la líder sigue sin mostrarse");
});
