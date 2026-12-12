// Pruebas del lado del panel de "Hola Nexo" (docs/voz-eco-interrupcion-spec.md, partes B y C), sin servidor ni audio.
// Correr: node --test flake/panel/pruebas/oido.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { normalizar, ordenDeNexo, esEco, esOrdenDeParar, decidirOrden, Habla, GuardianToma } from "../servidor/oido.ts";

test("normalizar: sin tildes, signos ni mayúsculas", () => {
  assert.equal(normalizar("¡Hola, NEXO! ¿Qué hora es?"), "hola nexo que hora es");
});

test("ordenDeNexo: lo dicho después de la frase, o null si whisper no oyó nexo", () => {
  assert.equal(ordenDeNexo("Hola Nexo, ¿qué hora es?"), "qué hora es?");
  assert.equal(ordenDeNexo("Hola Nexo."), "");
  assert.equal(ordenDeNexo("hola anexo del contrato"), null);
  assert.equal(ordenDeNexo("ayer leímos el capítulo entero sobre nexo"), null);
});

test("esEco: lo oído está en lo que NexOS estaba diciendo (criterio 9)", () => {
  const dicho = "Revisé el anexo del contrato. Hola, el archivo Nexo quedó en la carpeta de descargas.";
  assert.ok(esEco("hola el archivo nexo quedó en la carpeta", dicho));
  assert.ok(esEco("el archivo Nexo quedó en la carpeta de las descargas", dicho), "whisper agrega una palabra");
  assert.ok(!esEco("Hola Nexo, ¿qué hora es?", dicho));
  assert.ok(!esEco("hola nexo", "Son las cinco."));
  assert.ok(!esEco("", dicho));
});

test("esOrdenDeParar: para y nada más (criterio 12)", () => {
  for (const t of ["para", "Para.", "cancela eso", "basta, por favor", "detente", "para ya", "Stop"]) assert.ok(esOrdenDeParar(t), t);
  for (const t of ["para la música", "abre la terminal", "para qué sirve esto", ""]) assert.ok(!esOrdenDeParar(t), t);
});

test("decidirOrden: eco, falso, parar, ocupado, pedido y caja", () => {
  const dicho = "Puedes decir hola nexo y después tu pedido.";
  assert.deepEqual(decidirOrden("hola nexo y después tu pedido", { hablado: dicho, pedidoEnCurso: false }), { tipo: "eco" });
  assert.deepEqual(decidirOrden("hola anexo", { hablado: null, pedidoEnCurso: false }), { tipo: "descartado" });
  assert.deepEqual(decidirOrden("Hola Nexo, para", { hablado: null, pedidoEnCurso: true }), { tipo: "parar" });
  assert.deepEqual(decidirOrden("Hola Nexo, para", { hablado: dicho, pedidoEnCurso: false }), { tipo: "callar" });
  // Sin pedido y con NexOS callado, "para eso" es para lo que suena (el control total lo pausa).
  assert.deepEqual(decidirOrden("Hola Nexo, para eso", { hablado: null, pedidoEnCurso: false }), { tipo: "pedido", texto: "para eso" });
  assert.deepEqual(decidirOrden("Hola Nexo, abre la terminal", { hablado: null, pedidoEnCurso: true }), { tipo: "ocupado" });
  assert.deepEqual(decidirOrden("Hola Nexo", { hablado: null, pedidoEnCurso: true }), { tipo: "ocupado" });
  assert.deepEqual(decidirOrden("Hola Nexo, ¿qué hora es?", { hablado: dicho, pedidoEnCurso: false }), { tipo: "pedido", texto: "qué hora es?" });
  assert.deepEqual(decidirOrden("Hola Nexo.", { hablado: null, pedidoEnCurso: false }), { tipo: "caja" });
});

test("Habla: suena según la ventana, deja el archivo para nexos-oido y vence sola", () => {
  const dir = mkdtempSync(join(tmpdir(), "nexos-habla-"));
  try {
    let ahora = 1_000_000;
    const archivo = join(dir, "hablando");
    const h = new Habla(archivo, () => ahora);
    h.preparar("Son las cinco y diez.", 2000);
    assert.equal(h.activa(), false, "sintetizar no es hablar: cuenta desde que la ventana avisa");
    assert.equal(h.reciente(), null);
    h.cambiar(true);
    assert.ok(h.activa());
    assert.ok(existsSync(archivo));
    assert.equal(h.reciente(), "Son las cinco y diez.");
    ahora += 1000;
    h.cambiar(false);
    assert.ok(!h.activa());
    assert.ok(!existsSync(archivo));
    ahora += 1500;
    assert.equal(h.reciente(), "Son las cinco y diez.", "la cola de la voz todavía cuenta");
    ahora += 1000;
    assert.equal(h.reciente(), null);
    h.cambiar(true);
    ahora += 2000 + 5000 + 1;
    assert.ok(!h.activa(), "sin aviso del final, vence a la duración más 5 s");
    assert.ok(!existsSync(archivo));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("GuardianToma: vuelve solo a reposo si no llega ni la orden ni la cancelación (criterio 16)", async () => {
  const g = new GuardianToma();
  let vencio = 0;
  g.abrir(() => { vencio++; }, 30);
  assert.ok(g.abierta());
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(vencio, 1);
  assert.ok(!g.abierta());
  g.abrir(() => { vencio++; }, 30);
  g.cerrar();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(vencio, 1, "cerrado a tiempo no vence");
});
