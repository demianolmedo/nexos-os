// Pruebas sin red del modelo de fábrica en una instalación nueva: el panel lo baja solo con el avance a la vista, espera a
// que arranque Ollama, reintenta sin red y avisa (sin bajarlo) si el equipo no da la memoria o el disco.
//   node --test flake/panel/pruebas/modelo-de-fabrica.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const mf = await import("../servidor/modelo-de-fabrica.ts");
const GB = 1024 ** 3;
const PESO = 3_324_173_934; // qwen3.5:4b, el de fábrica (catálogo de modelos)

test("los umbrales: un equipo de 8 GB de memoria y 5 GB libres después de bajarlo", () => {
  assert.deepEqual(mf.decidir(16 * GB, 40e9, PESO), { bajar: true });
  // Un equipo de 8 GB: el firmware y el kernel se reservan unos cientos de MB, así que MemTotal da menos de 8 GiB; igual entra.
  assert.deepEqual(mf.decidir(7.6 * GB, PESO + 5e9, PESO), { bajar: true }, "8 GB, y justo en el borde del disco: se baja");
  const poca = mf.decidir(5.8 * GB, 40e9, PESO);
  assert.equal(poca.bajar, false);
  assert.match(poca.texto!, /^El modelo local necesita un equipo de 8 GB de memoria y este tiene 6 GB: no lo bajé\./);
  const disco = mf.decidir(16 * GB, 7e9, PESO);
  assert.equal(disco.bajar, false);
  assert.match(disco.texto!, /pesa 3,3 GB y en el disco quedan 7,0 GB: hacen falta 8,3 GB libres/);
  assert.equal(mf.memoriaTotal("MemTotal:       24348180 kB\nMemFree: 1 kB\n"), 24348180 * 1024);
});

function armar(o: { listas: Array<string[] | null>; ram?: number; libre?: number; bajadas?: Array<{ ok: boolean; error?: string }> }) {
  const eventos: Array<Record<string, unknown>> = [];
  const esperas: number[] = [];
  const bajadas = [...(o.bajadas ?? [])];
  let n = 0;
  const vistos: Array<ReturnType<typeof mf.preparacion>> = [];
  return {
    eventos, esperas, vistos,
    correr: () => mf.prepararModeloDeFabrica({
      modelo: () => "qwen3.5:4b", emitir: (e) => eventos.push(e), enEsteEquipo: true, vueltas: 12,
      dormir: async (ms) => { esperas.push(ms); },
      lista: async () => { const l = o.listas[Math.min(n++, o.listas.length - 1)]; return l ? l.map((id) => ({ id, peso: 1, herramientas: true })) : null; },
      pesoDe: async () => PESO, ram: () => o.ram ?? 16 * GB, libre: () => o.libre ?? 40e9,
      bajarFn: async (_m, avance) => {
        avance({ estado: "bajando", completado: PESO / 2, total: PESO });
        vistos.push(mf.preparacion() && { ...mf.preparacion()! });
        return bajadas.shift() ?? { ok: true };
      },
    }),
  };
}

test("instalación nueva: espera a Ollama, baja el modelo con el avance y avisa al terminar", async () => {
  const p = armar({ listas: [null, null, []] });
  await p.correr();
  assert.deepEqual(p.esperas, [10_000, 10_000], "Ollama todavía no respondía: espera sin contar como falta de red");
  const descargas = p.eventos.filter((e) => e.tipo === "descarga");
  assert.deepEqual(descargas[0], { tipo: "descarga", estado: "bajando", modelo: "qwen3.5:4b", fabrica: true, completado: 0, total: PESO });
  assert.deepEqual(descargas.at(-1), { tipo: "descarga", estado: "lista", modelo: "qwen3.5:4b", fabrica: true });
  assert.deepEqual(p.vistos[0], { estado: "bajando", modelo: "qwen3.5:4b", completado: PESO / 2, total: PESO });
  assert.equal(mf.porcentaje(p.vistos[0]!), 50);
  assert.equal(mf.preparacion(), null, "terminado: ya no hay nada que preparar");
});

test("sin red reintenta, cada vez más espaciado, y sigue desde donde quedó", async () => {
  const p = armar({ listas: [[]], bajadas: [{ ok: false, error: "fetch failed" }, { ok: false, error: "fetch failed" }, { ok: true }] });
  await p.correr();
  assert.deepEqual(p.esperas, [30_000, 60_000]);
  assert.ok(p.eventos.some((e) => e.estado === "esperando_red" && e.error === "fetch failed"));
  assert.equal(p.vistos[1]?.completado, PESO / 2, "el avance se conserva entre intentos");
  assert.equal(p.eventos.filter((e) => e.tipo === "descarga").at(-1)?.estado, "lista");
});

test("con el modelo ya instalado no hace nada; sin memoria o sin disco, avisa y no lo baja", async () => {
  const ya = armar({ listas: [["qwen3.5:4b"]] });
  await ya.correr();
  assert.deepEqual(ya.eventos, []);
  const poca = armar({ listas: [[]], ram: 3.8 * GB });
  await poca.correr();
  assert.equal(poca.vistos.length, 0, "no se bajó nada");
  assert.equal(mf.preparacion()?.estado, "no_entra");
  assert.match(String(poca.eventos.find((e) => e.estado === "no_entra")?.error), /necesita un equipo de 8 GB de memoria y este tiene 4 GB/);
  // Otro equipo (Ollama en un servidor): ese baja sus modelos.
  const otro = armar({ listas: [[]] });
  await mf.prepararModeloDeFabrica({ modelo: () => "x", emitir: (e) => otro.eventos.push(e), enEsteEquipo: false });
  assert.deepEqual(otro.eventos, []);
});

test("a la vista: el motor Local, Cuentas (conexiones.json) y la isla no dicen «Lista» mientras se prepara", async () => {
  const local = readFileSync(new URL("../servidor/motores/local.ts", import.meta.url), "utf8");
  assert.match(local, /estado: "bajando_modelo", avance: pct,[\s\S]{0,200}detalle: p\.estado === "bajando" \? `Preparando el modelo local… \$\{pct\} %`/);
  // Cuentas: "preparando" con el avance (núcleo 952eaa1).
  const { armarConexiones } = await import("../servidor/conexiones-nucleo.ts");
  const a = armarConexiones({ motores: [{ id: "local", nombre: "Local", instalado: true, estado: "bajando_modelo", avance: 43.6 }], elegido: "claude", modeloDe: () => "qwen3.5:4b", esperandoOk: [] });
  assert.deepEqual([a.conexiones[0].estado, a.conexiones[0].avance], ["preparando", 44]);
  const b = armarConexiones({ motores: [{ id: "local", nombre: "Local", instalado: true, estado: "listo", avance: 50 }], elegido: "claude", modeloDe: () => "qwen3.5:4b", esperandoOk: [] });
  assert.deepEqual([b.conexiones[0].estado, "avance" in b.conexiones[0]], ["lista", false], "el avance solo va con preparando");
  const isla = readFileSync(new URL("../ui/app.ts", import.meta.url), "utf8");
  assert.match(isla, /`Preparando el modelo local… \$\{pct\} %`/);
  assert.match(isla, /if \(estado\.modeloFabrica\) return \{ clave: "listo", texto: modeloFabricaTexto\(estado\.modeloFabrica\) \};/);
  const main = readFileSync(new URL("../servidor/main.ts", import.meta.url), "utf8");
  assert.match(main, /void prepararModeloDeFabrica\(\{ modelo: modeloLocal,/);
  assert.match(main, /modeloFabrica: preparacion\(\) \?\? undefined/);
  // El servicio nexos-modelos ya no baja el modelo del Local (lo hace el panel, con avance y umbrales).
  assert.doesNotMatch(readFileSync(new URL("../scripts/nexos-modelos.py", import.meta.url), "utf8"), /ollama", "pull"/);
});
