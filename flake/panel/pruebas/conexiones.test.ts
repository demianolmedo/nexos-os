// Pruebas sin pantalla del archivo de conexiones para el núcleo (spec del ecosistema, fase 2; formato v1 del núcleo):
// lo que escribe el panel tiene que pasar las reglas con que el núcleo lo lee, sin direcciones ni claves, escrito de
// forma atómica con 0640, y "Esperando tu OK" tiene que llegar en menos de 2 s.
//   node --test flake/panel/pruebas/conexiones.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, symlinkSync, readdirSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const base = mkdtempSync(join(tmpdir(), "nexos-conexiones-"));
process.env.HOME = join(base, "casa");
process.env.XDG_RUNTIME_DIR = join(base, "rt");
process.env.ECO_RAIZ = join(base, "nucleo");
for (const d of [join(base, "casa"), join(base, "rt", "nexos")]) mkdirSync(d, { recursive: true });
const cx = await import("../servidor/conexiones-nucleo.ts");

/** Las reglas con que el núcleo lee el archivo (formato v1): lo que no las cumple, el núcleo lo descarta. */
function valeParaElNucleo(a: Record<string, unknown>): { archivo: boolean; conexionesValidas: number } {
  const claves = new Set(["version", "elegida", "conexiones", "esperando_ok"]);
  if (Object.keys(a).some((k) => !claves.has(k)) || a.version !== 1 || !Array.isArray(a.conexiones)) return { archivo: false, conexionesValidas: 0 };
  const clavesCx = new Set(["id", "motor", "origen", "etiqueta", "modelo", "estado"]);
  const vistos = new Set<string>();
  let n = 0;
  for (const c of a.conexiones as Record<string, unknown>[]) {
    const id = String(c.id);
    const origenBien = c.motor === "local" ? c.origen === "incluida" : c.motor === "servidor" ? c.origen === "servidor" : c.origen === "equipo";
    const texto = (t: unknown, max: number) => t === undefined || (typeof t === "string" && t.length <= max && !/:\/\/|@|\/|\\|[\u0000-\u001f\u007f]/.test(t));
    if (Object.keys(c).some((k) => !clavesCx.has(k)) || !/^[a-z0-9][a-z0-9-]{0,30}$/.test(id) || vistos.has(id)) continue;
    if (!["claude", "codex", "local", "servidor"].includes(String(c.motor)) || !origenBien) continue;
    if (!["lista", "sin-sesion", "sin-cupo", "detenida", "error"].includes(String(c.estado)) || !texto(c.etiqueta, 40) || !texto(c.modelo, 80)) continue;
    vistos.add(id);
    n++;
  }
  return { archivo: (a.conexiones as unknown[]).length <= 20, conexionesValidas: n };
}

const MOTORES = [
  { id: "claude", nombre: "Claude", instalado: true, estado: "listo" },
  { id: "codex", nombre: "Codex", instalado: true, estado: "sin_sesion" },
  { id: "opencode", nombre: "OpenCode", instalado: true, estado: "listo" },
  { id: "local", nombre: "Local", instalado: true, estado: "preparando" },
  { id: "srv-servidor-de-la-oficina-del-segundo-piso", nombre: "Servidor de la oficina", instalado: true, estado: "no_responde" },
];
const MODELOS: Record<string, string> = { claude: "Sonnet", local: "qwen3.5 4b", "srv-servidor-de-la-oficina-del-segundo-piso": "library/llama3.1:8b" };

test("el archivo: lo que sabe la isla, en las palabras del núcleo, y pasa sus reglas", () => {
  const a = cx.armarConexiones({ motores: MOTORES, elegido: "claude", modeloDe: (id) => MODELOS[id] ?? "", esperandoOk: ["nexo", "Investigador ", "nexo"] });
  assert.deepEqual(a, {
    version: 1, elegida: "claude",
    conexiones: [
      { id: "claude", motor: "claude", origen: "equipo", estado: "lista", etiqueta: "Claude", modelo: "Sonnet" },
      { id: "codex", motor: "codex", origen: "equipo", estado: "sin-sesion", etiqueta: "Codex" },
      // Un motor que el núcleo no conoce no es una conexión.
      { id: "local", motor: "local", origen: "incluida", estado: "lista", etiqueta: "Modelo local", modelo: "qwen3.5 4b" },
      // El servidor: id recortado a la forma del núcleo; el modelo con "/" se omite (si no, el núcleo descarta la conexión).
      { id: "srv-servidor-de-la-oficina-del", motor: "servidor", origen: "servidor", estado: "detenida", etiqueta: "Servidor de la oficina" },
    ],
    esperando_ok: ["nexo"],
  });
  assert.deepEqual(valeParaElNucleo(a as unknown as Record<string, unknown>), { archivo: true, conexionesValidas: 4 });
  // Nada de direcciones, claves ni rutas aunque vengan en el nombre o el modelo.
  const b = cx.armarConexiones({ motores: [{ id: "srv-x", nombre: "https://10.0.0.5:11434", instalado: true, estado: "listo" }, { id: "local", nombre: "Local", estado: "listo" }], elegido: "srv-x",
    modeloDe: (id) => (id === "srv-x" ? "usuario@clave" : "C:\\modelos\\x"), esperandoOk: [] });
  assert.deepEqual(b.conexiones, [{ id: "srv-x", motor: "servidor", origen: "servidor", estado: "lista" }, { id: "local", motor: "local", origen: "incluida", estado: "lista", etiqueta: "Modelo local" }]);
  assert.equal(b.elegida, "srv-x");
  assert.doesNotMatch(JSON.stringify(b), /https|10\.0\.0\.5|@|clave|modelos/);
  // Elegido un motor que no figura: sin "elegida" (puede faltar).
  assert.equal("elegida" in cx.armarConexiones({ motores: MOTORES, elegido: "opencode", modeloDe: () => "", esperandoOk: [] }), false);
  // Hasta 20 conexiones, ids sin repetir.
  const muchos = Array.from({ length: 30 }, (_, i) => ({ id: `srv-${"x".repeat(40)}`, nombre: `S${i}`, instalado: true, estado: "listo" }));
  const c = cx.armarConexiones({ motores: muchos, elegido: "", modeloDe: () => "", esperandoOk: [] });
  assert.equal(c.conexiones.length, 20);
  assert.equal(new Set(c.conexiones.map((x) => x.id)).size, 20);
  assert.deepEqual(valeParaElNucleo(c as unknown as Record<string, unknown>), { archivo: true, conexionesValidas: 20 });
});

test("se escribe atómico, 0640, en <raíz>/panel/ (la crea), solo si cambió y nunca por un enlace", () => {
  const raiz = join(base, "nucleo-1");
  const a = cx.armarConexiones({ motores: MOTORES, elegido: "local", modeloDe: (id) => MODELOS[id] ?? "", esperandoOk: [] });
  assert.equal(cx.escribirConexiones(raiz, a), "sin-nucleo", "sin el núcleo creado no se crea nada");
  assert.equal(existsSync(raiz), false);
  mkdirSync(raiz);
  writeFileSync(join(raiz, "config.json"), "{}");
  assert.equal(cx.escribirConexiones(raiz, a), "escrito");
  const f = join(raiz, "panel", "conexiones.json");
  assert.equal(statSync(f).mode & 0o777, 0o640);
  assert.equal(statSync(join(raiz, "panel")).mode & 0o002, 0, "ni la carpeta ni el archivo los escribe cualquiera");
  assert.deepEqual(JSON.parse(readFileSync(f, "utf8")), a);
  assert.deepEqual(readdirSync(join(raiz, "panel")), ["conexiones.json"], "no queda el temporal");
  const fecha = statSync(f).mtimeMs;
  assert.equal(cx.escribirConexiones(raiz, a), "igual", "sin cambios no se toca (el núcleo relee al cambiar la fecha)");
  assert.equal(statSync(f).mtimeMs, fecha);
  // El archivo pasa a ser un enlace (alguien lo cambió): se reemplaza el enlace, no lo que apunta.
  const ajeno = join(base, "ajeno.json");
  writeFileSync(ajeno, "no tocar");
  rmSync(f);
  symlinkSync(ajeno, f);
  assert.equal(cx.escribirConexiones(raiz, a), "escrito");
  assert.equal(readFileSync(ajeno, "utf8"), "no tocar");
  // panel/ como enlace: no se escribe.
  const raiz2 = join(base, "nucleo-2");
  mkdirSync(raiz2);
  writeFileSync(join(raiz2, "config.json"), "{}");
  mkdirSync(join(base, "otra-carpeta"));
  symlinkSync(join(base, "otra-carpeta"), join(raiz2, "panel"));
  assert.equal(cx.escribirConexiones(raiz2, a), "enlace");
  assert.deepEqual(readdirSync(join(base, "otra-carpeta")), []);
});

test("«Esperando tu OK» llega al archivo en menos de 2 s al abrirse una tarjeta, y sale al cerrarse", async () => {
  const raiz = process.env.ECO_RAIZ!;
  mkdirSync(raiz, { recursive: true });
  writeFileSync(join(raiz, "config.json"), "{}");
  const { oir } = await import("../servidor/eventos.ts");
  const pedidos = await import("../servidor/pedidos.ts");
  const m = cx.mantenerConexiones({
    raiz, oir, cadaMs: 3_600_000,
    leer: async () => ({ motores: MOTORES, elegido: "claude", modeloDe: (id) => MODELOS[id] ?? "", esperandoOk: pedidos.agentesEsperandoOk() }),
  });
  try {
    const f = join(raiz, "panel", "conexiones.json");
    const leer = () => { try { return JSON.parse(readFileSync(f, "utf8")) as { esperando_ok: string[] }; } catch { return null; } };
    const esperar = async (cond: () => boolean, tope = 2000) => { const t0 = Date.now(); while (Date.now() - t0 < tope) { if (cond()) return Date.now() - t0; await new Promise((r) => setTimeout(r, 20)); } return -1; };
    assert.ok(await esperar(() => leer() !== null) >= 0, "se escribe al arrancar");
    assert.deepEqual(leer()!.esperando_ok, []);
    const t = pedidos.pedirConfirmacion("p-conexiones", "Comando que borra archivos", "rm x", 60_000);
    const abierta = await esperar(() => leer()!.esperando_ok.includes("nexo"));
    assert.ok(abierta >= 0 && abierta < 2000, `con la tarjeta abierta, en ${abierta} ms`);
    pedidos.cerrarConfirmaciones();
    await t;
    const cerrada = await esperar(() => leer()!.esperando_ok.length === 0);
    assert.ok(cerrada >= 0 && cerrada < 2000, `al cerrarse, en ${cerrada} ms`);
  } finally { m.parar(); }
});

test("el panel lo mantiene: al arrancar, con cada cambio de motor, modelo, sesión o tarjeta, y cada minuto", () => {
  const main = readFileSync(new URL("../servidor/main.ts", import.meta.url), "utf8");
  assert.match(main, /mantenerConexiones\(\{\s+raiz: RAIZ, oir,/);
  assert.match(main, /esperandoOk: agentesEsperandoOk\(\)/);
  const fuente = readFileSync(new URL("../servidor/conexiones-nucleo.ts", import.meta.url), "utf8");
  assert.match(fuente, /new Set\(\["ajustes", "modelos", "sesiones", "confirmacion", "confirmacion_cerrada", "modelo_local", "descarga"\]\)/);
  assert.match(fuente, /cadaMs: d\.cadaMs \?\? 60_000/);
  assert.match(fuente, /const periodico = setInterval\(\(\) => void ahora\(true\), d\.cadaMs\);/);
  // El núcleo solo lo lee: el panel no le escribe nada más.
  assert.equal([...main.matchAll(/escribirConexiones\(|writeFileSync\([^)]*conexiones/g)].length, 0, "main.ts solo usa mantenerConexiones");
});
