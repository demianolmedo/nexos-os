// El historial de la isla (decisión del 10-dic): las últimas 5 conversaciones y "Ver todo", que abre la
// app Agentes en Conversaciones. Tocar una abre esa conversación con el id de la app ("<agente>-<n del primer turno>",
// sacado de registro/turnos del núcleo), con la app cerrada (el pase) y con la app abierta (panel/app-ir-a.json).
//   node --test flake/panel/pruebas/historial.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const raiz = mkdtempSync(join(tmpdir(), "nexos-historial-"));
process.env.ECO_RAIZ = join(raiz, "eco");
process.env.NEXOS_ESTADO = join(raiz, "estado");
process.env.XDG_RUNTIME_DIR = join(raiz, "run");
await import("../servidor/maquina.ts"); // primero: eco.ts y maquina.ts se importan entre sí
const eco = await import("../servidor/eco.ts");
const leer = (f: string) => readFileSync(new URL(f, import.meta.url), "utf8");

test("de turnos/: el id de la app (el n del primer turno) y el estado de la última línea, de la cola del archivo y sin nombres raros", () => {
  const turnos = join(raiz, "eco", "registro", "turnos");
  mkdirSync(turnos, { recursive: true });
  const l = (d: Record<string, unknown>) => JSON.stringify({ motor: "claude", cuando: 1, pedido: "x", respuesta: "", pasos: [], ...d });
  writeFileSync(join(turnos, "nexo.jsonl"), [
    l({ n: 1, id: "c1" }), l({ n: 2, id: "c2", estado: "pide_permiso" }), l({ n: 3, id: "c2" }), l({ n: 4 }), '{"n": 5, "id": "c3', l({ n: 6, id: "c3" }),
  ].join("\n") + "\n");
  writeFileSync(join(turnos, "investigador.jsonl"), l({ n: 1, id: "c9", estado: "pide_permiso" }) + "\n" + l({ n: 2, id: "c9", estado: "ahora_no" }) + "\n");
  const m = eco.deTurnos([
    { id: "c2", agente: "nexo" }, { id: "c3", agente: "nexo" }, { id: "c9", agente: "investigador" }, { id: "cx", agente: "nexo" },
    { id: "c1", agente: "../nexo" }, { id: "c1", agente: "otro" },
  ]);
  // c2 pidió permiso y después terminó: la app la abre por su primera línea, y vale el estado de la última. Una línea rota
  // no rompe la lectura.
  assert.deepEqual(Object.fromEntries(m), { c2: { conversacion: "nexo-2", estado: "hecho" }, c3: { conversacion: "nexo-6", estado: "hecho" }, c9: { conversacion: "investigador-1", estado: "ahora_no" } });
  // Solo la cola: lo más viejo queda afuera (la isla abre la lista) y la primera línea, cortada, se descarta.
  const cola = eco.deTurnos([{ id: "c3", agente: "nexo" }, { id: "c1", agente: "nexo" }], l({ n: 6, id: "c3" }).length + 8);
  assert.deepEqual(Object.fromEntries(cola), { c3: { conversacion: "nexo-6", estado: "hecho" } });
});

test("la isla: las últimas 5, «Ver todo» en la app, tocar una abre esa conversación y Deshacer sigue a un toque", () => {
  const isla = leer("../ui/index.html");
  const app = leer("../ui/app.ts");
  const main = leer("../servidor/main.ts");
  // Fuera el historial completo de la isla (tabla, filtros, páginas, exportar y su modo de ventana).
  for (const viejo of ['id="historial"', 'id="h-cuerpo"', 'id="h-exportar"', "h-buscar", "paginacion"]) assert.ok(!isla.includes(viejo), viejo);
  assert.doesNotMatch(app, /"historial" \| "guia"|ponerModo\("historial"|vista=historial|\/api\/historial\.csv/);
  assert.doesNotMatch(main, /historial\.csv|consultaDe|"historial", "guia"/);
  assert.doesNotMatch(leer("../servidor/ventana.ts"), /historial/);
  // Lo nuevo: un panel en línea, como "Más", con 5 y "Ver todo".
  assert.match(isla, /<div id="contenido-historial" class="contenido" data-c="historial">[\s\S]*<ul id="lista-historial"[\s\S]*<button type="button" id="historial-todo"/);
  assert.match(app, /api<\{ items: FilaHist\[\] \}>\("\/api\/historial\?tam=5"\)/);
  assert.match(leer("../ui/estilo.css"), /body\[data-contenido="historial"\] \[data-c="historial"\] \{ display: block; \}/, "se ve");
  assert.match(app, /if \(b\) abrirEnAgentes\("\/conversaciones", b\.dataset\.conversacion \|\| undefined\);/);
  assert.match(app, /\$\("historial-todo"\)\.addEventListener\("click", \(\) => abrirEnAgentes\("\/conversaciones"\)\);/);
  assert.match(app, /<span class="hueco-deshacer">\$\{f\.deshacer \? `<button type="button" class="boton chico fantasma" data-deshacer=/);
  assert.match(app, /ev\.key\.toLowerCase\(\) === "h"\) \{ ev\.preventDefault\(\); abrirEnLinea\("historial"\); return; \}/, "Ctrl+H");
  // El servidor: hasta 10, con el id de la app; la ruta lleva /<agente>-<n> solo con un id válido (el del núcleo).
  assert.match(main, /const filas = recientes\(Math\.min\(10, Math\.max\(1, Number\(u\.searchParams\.get\("tam"\) \?\? 5\) \|\| 5\)\)\);/);
  // Terminado, el estado que anotó el núcleo (el de la app: "Ahora no"); en curso, el del panel.
  assert.match(main, /\.\.\.\(terminado && t \? \{ estadoTurno: t\.estado \} : \{\}\)/);
  assert.match(app, /ahora_no: \["parado", "ahora no"\]/);
  assert.match(main, /const conversacion = typeof cuerpo\.conversacion === "string" && \/\^\[a-z0-9\]\[a-z0-9-\]\{0,24\}-\\d\{1,9\}\$\/\.test\(cuerpo\.conversacion\)/);
  assert.match(main, /\+ \(conversacion \? `\/\$\{conversacion\}` : ""\);/);
  // La misma ruta va al pase (app cerrada) y a app-ir-a.json (app abierta): el núcleo acepta /conversaciones/<agente>-<n>.
  assert.match(main, /JSON\.stringify\(\{ version: 1, ruta, pedido:/);
});

test("auditoría final, M5 y A2: el historial guarda 90 días y hasta 50 MB, lee solo lo reciente y no guarda el bloque [máquina]", async () => {
  const reg = await import("../servidor/registro.ts");
  const { rutas } = await import("../servidor/config.ts");
  const { readdirSync, existsSync } = await import("node:fs");
  mkdirSync(rutas.audit, { recursive: true });
  const ahora = new Date(2026, 11, 10, 12).getTime();
  const nombre = (d: number) => { const f = new Date(ahora - d * 86_400_000); return `${f.getFullYear()}-${String(f.getMonth() + 1).padStart(2, "0")}-${String(f.getDate()).padStart(2, "0")}.jsonl`; };
  // 200 días de mentira, uno por archivo, con un pedido cada uno; el de hace 3 días trae el bloque [máquina] de antes.
  for (let d = 0; d < 200; d++) {
    const fila = { id: `p-${d}`, texto: `pedido ${d}`, motor: "local", estado: "hecho", creado: ahora - d * 86_400_000, pasos: [], ...(d === 3 ? { maquina: "[máquina] archivo nuevo en Descargas: secreto.pdf" } : {}) };
    writeFileSync(join(rutas.audit, nombre(d)), JSON.stringify(fila) + "\n");
  }
  const t = performance.now();
  const r = reg.podar(ahora);
  assert.equal(r.borrados.length, 110, "más de 90 días: fuera (quedan 90)");
  assert.deepEqual(r.limpiados, [nombre(3)]);
  assert.doesNotMatch(readFileSync(join(rutas.audit, nombre(3)), "utf8"), /maquina|secreto/);
  assert.equal(reg.todos(ahora).length, 30, "se leen los últimos 30 días");
  assert.ok(performance.now() - t < 1000, "en menos de 1 s");
  assert.equal(reg.buscarPorId("p-60")?.texto, "pedido 60", "uno más viejo se encuentra igual");
  // Con más de lo que entra, se va lo más viejo; el día de hoy queda.
  const r2 = reg.podar(ahora, 2000);
  assert.ok(r2.borrados.length > 0 && existsSync(join(rutas.audit, nombre(0))));
  assert.equal(readdirSync(rutas.audit).length, 90 - r2.borrados.length);
  // Lo nuevo se guarda sin el bloque.
  reg.registrar({ id: "p-nuevo", texto: "hola", motor: "claude", estado: "hecho", creado: Date.now(), pasos: [], maquina: "[máquina] algo" } as never);
  assert.equal((reg.buscarPorId("p-nuevo") as Record<string, unknown>).maquina, undefined);
});
