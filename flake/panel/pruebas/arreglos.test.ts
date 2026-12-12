// Arreglos de la prueba en el equipo del 10-dic (control de apps): instalar siempre pregunta, con el nombre y el peso, y sin
// respuesta no instala; con la pantalla bloqueada nada escribe, aprieta teclas ni hace clic. Con programas de mentira
// (sudo, nix, dbus-send, xdotool) en el PATH: se comprueba qué se llamó y qué no.
//   node --test flake/panel/pruebas/arreglos.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, chmodSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { Contexto } from "../servidor/herramientas.ts";

const raiz = mkdtempSync(join(tmpdir(), "nexos-arreglos-"));
const bin = join(raiz, "bin");
mkdirSync(bin, { recursive: true });
const marca = (n: string) => join(raiz, `llamado-${n}`);
const falso = (n: string, cuerpo: string) => { writeFileSync(join(bin, n), `#!/bin/sh\necho "$@" >> ${marca(n)}\n${cuerpo}\n`); chmodSync(join(bin, n), 0o755); };
falso("sudo", "exit 0");
falso("nix", 'echo "these 2 paths will be fetched (12.40 MiB download, 50.10 MiB unpacked):" >&2');
falso("xdotool", 'case "$1" in getactivewindow) echo 12345;; getwindowname) echo "notas.txt - Mousepad";; esac');
falso("wmctrl", "exit 0");
falso("xprop", 'echo \'WM_CLASS(STRING) = "mousepad", "Mousepad"\'');
falso("xfce4-screensaver-command", "exit 0");
falso("xset", "exit 0");
const bloqueo = join(raiz, "bloqueada");
falso("dbus-send", `if [ -e ${bloqueo} ]; then echo "   boolean true"; else echo "   boolean false"; fi`);
falso("nexos-app", "echo '{\"ok\": true, \"texto\": \"HECHO: listo\"}'");
process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.NEXOS_APP_BIN = join(bin, "nexos-app");
process.env.NEXOS_CATALOGO = new URL("../../catalogo/capacidades.json", import.meta.url).pathname;
process.env.NEXOS_ESTADO = join(raiz, "estado");
process.env.XDG_RUNTIME_DIR = join(raiz, "run");

const { herramientas, pesoDeDryRun, parecidosDeNix } = await import("../servidor/herramientas.ts");
const { escribirEnVentana, accionApp, BLOQUEADA } = await import("../servidor/apps.ts");
const { traducir } = await import("../servidor/motores/local-prefijo.ts");
const h = (n: string) => herramientas.find((x) => x.nombre === n)!;
const limpiar = () => { for (const n of ["sudo", "nix", "xdotool"]) rmSync(marca(n), { force: true }); };

test("instalar siempre pregunta, con el nombre y el peso; sin respuesta no instala (cualquier paquete, cualquier motor)", async () => {
  limpiar();
  const preguntas: Array<{ accion: string; detalle: string; si?: string; no?: string }> = [];
  // Un paquete fuera del catálogo: el peso sale de nix build --dry-run (sin instalar nada).
  let r = await h("instalar_app").ejecutar({ nombre: "audacity" }, { confirmar: async (accion, detalle, op) => { preguntas.push({ accion, detalle, ...op }); return false; }, imagenAlModelo: false });
  assert.equal(r.ok, false);
  assert.equal(preguntas[0].accion, "Instalar audacity");
  assert.match(preguntas[0].detalle, /Peso: 12 MB de descarga, 50 MB en disco/);
  assert.deepEqual([preguntas[0].si, preguntas[0].no], ["Instalar", "Ahora no"]);
  assert.match(r.texto, /no lo instales por otra vía/);
  assert.equal(existsSync(marca("sudo")), false, "nexos-apply no se llamó");
  assert.match(readFileSync(marca("nix"), "utf8"), /build --dry-run --no-link path:.*#nixosConfigurations\..*\.pkgs\.audacity/, "con path: (el flake del sistema es de root)");
  // Uno del catálogo: el peso medido del catálogo, sin nix.
  limpiar();
  r = await h("instalar_app").ejecutar({ nombre: "libreoffice" }, { confirmar: async (a, d) => { preguntas.push({ accion: a, detalle: d }); return false; }, imagenAlModelo: false });
  assert.match(preguntas[1].detalle, /293 MB de descarga/);
  assert.equal(existsSync(marca("nix")), false);
  assert.equal(existsSync(marca("sudo")), false);
  // Con el sí, instala (nexos-apply por sudo).
  limpiar();
  r = await h("instalar_app").ejecutar({ nombre: "audacity" }, { confirmar: async () => true, imagenAlModelo: false });
  assert.match(readFileSync(marca("sudo"), "utf8"), /nexos-apply (--trabajo \S+ )?instalar audacity/);
});

test("el Local pide instalar y sin respuesta no instala", async () => {
  limpiar();
  // La herramienta agrupada del Local termina en instalar_app: la misma pregunta. "Sin respuesta" es la tarjeta que vence
  // (pedirConfirmacion contesta false a los 10 minutos).
  const t = traducir("apps", { accion: "instalar", nombre: "libreoffice" });
  assert.deepEqual(t, { tipo: "herramienta", nombre: "instalar_app", args: { nombre: "libreoffice" } });
  const vence = () => new Promise<boolean>((ok) => setTimeout(() => ok(false), 20));
  const r = await h("instalar_app").ejecutar((t as { args: Record<string, unknown> }).args, { confirmar: vence, imagenAlModelo: false });
  assert.equal(r.ok, false);
  assert.equal(existsSync(marca("sudo")), false);
});

test("con la pantalla bloqueada: ni escribir, ni teclas, ni app, ni mouse (y no se despierta la pantalla)", async () => {
  writeFileSync(bloqueo, "");
  limpiar();
  const ctx = { confirmar: async () => true, imagenAlModelo: false };
  assert.equal((await escribirEnVentana("hola", ctx)).texto, BLOQUEADA);
  assert.equal((await h("teclado").ejecutar({ accion: "escribir", texto: "hola" }, ctx)).texto, BLOQUEADA);
  assert.equal((await h("teclado").ejecutar({ accion: "tecla", teclas: "ctrl+s" }, ctx)).texto, BLOQUEADA);
  assert.equal((await h("mouse").ejecutar({ accion: "clic", x: 10, y: 10 }, ctx)).texto, BLOQUEADA);
  const r = await accionApp({ accion: "clic", nombre: "Guardar" }, ctx, { pausa: async () => null, recordar: async () => {}, despertar: async () => {}, pendiente: async () => false });
  assert.equal(r.texto, BLOQUEADA);
  assert.match(BLOQUEADA, /la pantalla está bloqueada/);
  assert.equal(existsSync(marca("xdotool")), false, "no se escribió ni se hizo clic");
  assert.equal(existsSync(join(raiz, "llamado-xfce4-screensaver-command")), false, "no se despertó la pantalla");
  // Desbloqueada, escribir sigue andando (va a nexos-app tipear).
  rmSync(bloqueo);
  assert.match((await escribirEnVentana("hola", ctx)).texto, /^HECHO/);
});

test("el peso que sale de nix build --dry-run", () => {
  assert.deepEqual(parecidosDeNix("error: attribute 'gimpp' missing\n       Did you mean one of gimp, gimp3 or gimpPlugins?"), ["gimp", "gimp3", "gimpPlugins"]);
  assert.deepEqual(parecidosDeNix("error: attribute 'audacityc' missing\n       Did you mean audacity?"), ["audacity"]);
  assert.deepEqual(parecidosDeNix("error: attribute 'zzz' missing"), []);
  assert.equal(pesoDeDryRun("these 30 paths will be fetched (293.33 MiB download, 1615.53 MiB unpacked):"), "293 MB de descarga, 1,6 GB en disco");
  assert.equal(pesoDeDryRun("this path will be fetched (0.17 MiB download, 0.95 MiB unpacked):"), "1 MB de descarga, 1 MB en disco");
  assert.match(pesoDeDryRun("these 3 derivations will be built:"), /construirlo/);
  assert.match(pesoDeDryRun("error: attribute 'xyz' missing"), /no lo encontró/);
  assert.match(pesoDeDryRun(""), /ya está en el equipo/);
});

test("un pedido de instalar, una tarjeta: el catálogo e instalar_app comparten la respuesta y \"Ahora no\" corta todo", async () => {
  // system-57, 10-dic: "Instálame GIMP" sacó la tarjeta del catálogo y después la de instalar_app (164 s).
  const pedidos = await import("../servidor/pedidos.ts");
  const { oir } = await import("../servidor/eventos.ts");
  const { antesDelPedido } = await import("../servidor/capacidades.ts");
  let respuesta = true;
  const tarjetas: string[] = [];
  const dejar = oir((ev) => {
    if (ev.tipo !== "confirmacion") return;
    tarjetas.push(String(ev.accion));
    pedidos.responderConfirmacion(String(ev.id), respuesta);
  });
  const ctxDe = (pid: string): Contexto => ({ confirmar: (a, d, op) => pedidos.pedirConfirmacion(pid, a, d, op), imagenAlModelo: false });
  const instaladas: string[] = [];
  const inst = { app: async (p: string) => { instaladas.push(p); return { ok: true, texto: `HECHO: instalé ${p}` }; }, quitarApp: async () => ({ ok: true, texto: "" }) };
  try {
    // 1. Sí en la tarjeta del catálogo: instala, el motor lo sabe y instalar_app no vuelve a preguntar.
    limpiar();
    const c1 = ctxDe("p-gimp-si");
    const antes = await antesDelPedido("Instálame GIMP", "s-si", "local", c1.confirmar, inst);
    assert.deepEqual(tarjetas, ["Instalar GIMP 3.0.4"]);
    assert.deepEqual(instaladas, ["gimp"]);
    assert.match(antes.renglones, /\[capacidad\] ya quedó instalado GIMP con el sí de la persona: no lo instales de nuevo/);
    const r1 = await h("instalar_app").ejecutar({ nombre: "gimp" }, c1);
    assert.equal(tarjetas.length, 1, "instalar_app no saca una segunda tarjeta");
    assert.equal(r1.ok, true);
    // 2. Al revés: el sí de instalar_app vale para la tarjeta del conector en el mismo pedido.
    tarjetas.length = 0;
    const c2 = ctxDe("p-gimp-al-reves");
    assert.equal((await h("instalar_app").ejecutar({ nombre: "GIMP" }, c2)).ok, true);
    assert.equal((await h("conector").ejecutar({ accion: "instalar", nombre: "gimp" }, c2)).ok, true);
    assert.deepEqual(tarjetas, ["Instalar GIMP"], "una sola tarjeta");
    // 3. "Ahora no" en la del catálogo: instalar_app, otra app o nexos-apply por la terminal no preguntan ni instalan.
    respuesta = false;
    tarjetas.length = 0;
    instaladas.length = 0;
    limpiar();
    const c3 = ctxDe("p-gimp-no");
    const no = await antesDelPedido("Instálame GIMP", "s-no", "local", c3.confirmar, inst);
    assert.match(no.renglones, /no quiso instalar GIMP/);
    const r3 = await h("instalar_app").ejecutar({ nombre: "gimp" }, c3);
    assert.equal(r3.ok, false);
    assert.match(r3.texto, /^NO SE PUDO: no se instaló GIMP/);
    assert.equal((await h("instalar_app").ejecutar({ nombre: "audacity" }, c3)).ok, false);
    assert.equal((await h("comando").ejecutar({ cmd: "sudo nexos-apply instalar gimp" }, c3)).ok, false);
    assert.deepEqual(tarjetas, ["Instalar GIMP 3.0.4"], "solo la primera tarjeta");
    assert.deepEqual(instaladas, []);
    assert.equal(existsSync(marca("sudo")), false, "no se llamó a nexos-apply");
    // 4. "Ahora no" en instalar_app corta la del conector del mismo pedido.
    tarjetas.length = 0;
    const c4 = ctxDe("p-instalar-no");
    assert.equal((await h("instalar_app").ejecutar({ nombre: "gimp" }, c4)).ok, false);
    assert.equal((await h("conector").ejecutar({ accion: "instalar", nombre: "gimp" }, c4)).ok, false);
    assert.deepEqual(tarjetas, ["Instalar GIMP"]);
    assert.equal(existsSync(marca("sudo")), false);
    // 5. Un pedido nuevo vuelve a preguntar; un sí anterior no salta el freno de la terminal.
    tarjetas.length = 0;
    respuesta = true;
    const c5 = ctxDe("p-otro");
    assert.equal((await h("instalar_app").ejecutar({ nombre: "audacity" }, c5)).ok, true);
    assert.deepEqual(tarjetas, ["Instalar audacity"]);
    await h("comando").ejecutar({ cmd: "sudo nexos-apply instalar audacity; echo y algo más" }, c5);
    assert.equal(tarjetas.length, 2, "la terminal pregunta igual");
  } finally {
    dejar();
  }
});

test("pedido de instalar: qué es y qué nombra", async () => {
  const { pedidoDeInstalar, entradasDeObjetivo } = await import("../servidor/capacidades.ts");
  assert.deepEqual(pedidoDeInstalar("Instálame el programa GIMP para editar fotos"), { objetivo: "gimp", compuesto: false });
  assert.deepEqual(pedidoDeInstalar("¿Me instalas Audacity, por favor?"), { objetivo: "audacity", compuesto: false });
  assert.deepEqual(pedidoDeInstalar("instala gimp y edita la foto"), { objetivo: "gimp", compuesto: true });
  assert.deepEqual(pedidoDeInstalar("Instálame un programa para editar fotos"), { objetivo: "", compuesto: false });
  for (const no of ["no instales nada", "desinstala gimp", "¿cómo se instala gimp?", "abre gimp", "qué hora es"]) assert.equal(pedidoDeInstalar(no), null, no);
  assert.deepEqual(entradasDeObjetivo("gimp").map((e) => e.id), ["gimp"]);
  assert.deepEqual(entradasDeObjetivo("suite de oficina").map((e) => e.id), ["libreoffice"]);
});

test("tarjeta de instalar sin respuesta: vence corto, no instala, la cola sigue y no cuenta como «Ahora no»", async () => {
  // Banco del 10-dic, system-59: "Instálame el programa GIMP para editar fotos" dejó la tarjeta 10 minutos con la cola
  // frenada (el contestador de la prueba había perdido la clave al reiniciarse el panel).
  const pedidos = await import("../servidor/pedidos.ts");
  const { oir } = await import("../servidor/eventos.ts");
  const { antesDelPedido, respuestaDeInstalar, pedidoDeInstalar } = await import("../servidor/capacidades.ts");
  const ctxDe = (pid: string): Contexto => ({ confirmar: (a, d, op) => pedidos.pedirConfirmacion(pid, a, d, op), imagenAlModelo: false });
  const instaladas: string[] = [];
  const inst = { app: async (p: string) => { instaladas.push(p); return { ok: true, texto: `HECHO: instalé ${p}` }; }, quitarApp: async () => ({ ok: true, texto: "" }) };
  const texto = "Instálame el programa GIMP para editar fotos";
  process.env.NEXOS_TOPE_INSTALAR_MS = "600"; // corto, pero más que lo que tarda en mostrarse la tarjeta
  const tarjetas: string[] = [];
  let contestar: boolean | null = null;
  const dejar = oir((ev) => { if (ev.tipo === "confirmacion") { tarjetas.push(String(ev.accion)); if (contestar !== null) pedidos.responderConfirmacion(String(ev.id), contestar); } });
  try {
    limpiar();
    const t0 = Date.now();
    const r = await antesDelPedido(texto, "s-vence", "local", ctxDe("p-vence").confirmar, inst);
    assert.ok(Date.now() - t0 < 5000, "no espera 10 minutos");
    assert.equal(r.tarjeta?.respuesta, "vencida");
    assert.deepEqual(instaladas, [], "sin respuesta no instala");
    assert.match(r.renglones, /Nadie contestó la pregunta para instalar GIMP/);
    // El pedido termina sin motor y lo dice claro.
    assert.match(respuestaDeInstalar(pedidoDeInstalar(texto), r) ?? "", /^No instalé GIMP: nadie contestó la pregunta en 1 minuto\. Si lo quieres, pídemelo de nuevo\.$/);
    // instalar_app en el mismo pedido tampoco pregunta (la tarjeta que venció corta).
    const r2 = await h("instalar_app").ejecutar({ nombre: "gimp" }, ctxDe("p-vence"));
    assert.equal(r2.ok, false);
    assert.equal(tarjetas.length, 1);
    // Vencida no es "Ahora no": al repetir el pedido, la tarjeta vuelve a salir.
    contestar = false;
    const r3 = await antesDelPedido(texto, "s-vence", "local", ctxDe("p-vence-2").confirmar, inst);
    assert.equal(r3.tarjeta?.respuesta, "no");
    assert.equal(tarjetas.length, 2);
    assert.match(respuestaDeInstalar(pedidoDeInstalar(texto), r3) ?? "", /^No instalé GIMP: dijiste que ahora no/);
    // Después de "Ahora no", pedirlo por su nombre lo ofrece otra vez; lo que el panel propone solo, no.
    assert.equal((await antesDelPedido("instala gimp", "s-vence", "local", ctxDe("p-vence-3").confirmar, inst)).tarjeta?.respuesta, "no");
    assert.equal(tarjetas.length, 3);
    assert.equal((await antesDelPedido("retoca esta foto con gimp", "s-vence", "local", ctxDe("p-vence-4").confirmar, inst)).tarjeta, undefined);
    assert.equal(tarjetas.length, 3);
    // Si la persona sigue con otro pedido, la tarjeta de instalar que espera se cierra sin instalar (la cola sigue);
    // otras tarjetas (un comando) no.
    process.env.NEXOS_TOPE_INSTALAR_MS = String(10 * 60_000);
    contestar = null;
    let vencio = false;
    const espera = pedidos.pedirConfirmacion("p-sigue", "Instalar GIMP", "...", { si: "Instalar", no: "Ahora no", instalar: ["gimp"], alVencer: () => { vencio = true; } });
    const otra = pedidos.pedirConfirmacion("p-sigue", "Comando que borra", "rm x", 60_000);
    assert.equal(pedidos.cerrarTarjetasDeInstalar(), 1);
    assert.equal(await espera, false);
    assert.equal(vencio, true);
    assert.equal(pedidos.cerrarConfirmaciones(), 1, "la del comando seguía esperando");
    assert.equal(await otra, false);
    // Cerrada por otro pedido, la respuesta dice eso (no "nadie contestó en 2 minutos"): banco del 10-dic, system-61.
    const cierra = oir((ev) => { if (ev.tipo === "confirmacion") pedidos.cerrarTarjetasDeInstalar(); });
    try {
      const cerrada = await antesDelPedido(texto, "s-otro", "local", ctxDe("p-otro-pedido").confirmar, inst);
      assert.equal(cerrada.tarjeta?.respuesta, "otro_pedido");
      assert.equal(respuestaDeInstalar(pedidoDeInstalar(texto), cerrada), "No instalé GIMP: llegó otro pedido antes de que contestaras y la pregunta se cerró sin instalar. Si lo quieres, pídemelo de nuevo.");
      assert.match(cerrada.renglones, /La pregunta para instalar GIMP se cerró sin instalar porque llegó otro pedido/);
      const porHerramienta = await h("instalar_app").ejecutar({ nombre: "gimp" }, ctxDe("p-otro-pedido-2"));
      assert.match(porHerramienta.texto, /la pregunta se cerró sin instalar porque llegó otro pedido/);
      const sinMotor = await pedidos.instalarSinMotor("instálame audacity", { renglones: "", instalado: [], avisos: [] }, ctxDe("p-otro-pedido-3"), (_n, f) => f);
      assert.equal(sinMotor.final, "No instalé audacity: llegó otro pedido antes de que contestaras y la pregunta se cerró sin instalar. Si lo quieres, pídemelo de nuevo.");
      assert.deepEqual(instaladas, [], "no instaló nada");
    } finally {
      cierra();
    }
    const fuente = readFileSync(new URL("../servidor/pedidos.ts", import.meta.url), "utf8");
    assert.ok(/if \(!a2a && !deAfuera\) \{[\s\S]{0,1500}?cerrarTarjetasDeInstalar\(\);/.test(fuente), "encolar lo hace con cada pedido de la persona");
  } finally {
    dejar();
    delete process.env.NEXOS_TOPE_INSTALAR_MS;
  }
});

test("pedido de instalar sin motor: termina en la tarjeta o en un «no se puede», nunca en un plan", async () => {
  const pedidos = await import("../servidor/pedidos.ts");
  const { oir } = await import("../servidor/eventos.ts");
  const ctxDe = (pid: string): Contexto => ({ confirmar: (a, d, op) => pedidos.pedirConfirmacion(pid, a, d, op), imagenAlModelo: false });
  const comoPaso = (_n: string, f: (x: string) => Promise<{ ok: boolean; texto: string }>) => f;
  const vacio = { renglones: "", instalado: [], avisos: [] };
  let contestar = true;
  const dejar = oir((ev) => { if (ev.tipo === "confirmacion") pedidos.responderConfirmacion(String(ev.id), contestar); });
  const nixOriginal = readFileSync(join(bin, "nix"), "utf8");
  try {
    // Un paquete fuera del catálogo: instalar_app como paso, con su tarjeta; el final es lo que pasó.
    limpiar();
    let r = await pedidos.instalarSinMotor("instálame audacity", vacio, ctxDe("p-audacity"), comoPaso);
    assert.equal(r.final, "Listo: instalé audacity. Lo abres desde el menú de apps.");
    assert.match(readFileSync(marca("sudo"), "utf8"), /nexos-apply (--trabajo \S+ )?instalar audacity/);
    contestar = false;
    limpiar();
    r = await pedidos.instalarSinMotor("instálame audacity", vacio, ctxDe("p-audacity-no"), comoPaso);
    assert.match(r.final ?? "", /^No instalé audacity: dijiste que ahora no/);
    assert.equal(existsSync(marca("sudo")), false);
    // Un nombre que NixOS no tiene: no se pregunta y se dice rápido, sin el modelo (banco del 10-dic, system-61:
    // "instálame algoquenoexiste" pasó por el modelo 38 s). Con los parecidos que sugiere nix, si los hay.
    writeFileSync(join(bin, "nix"), `#!/bin/sh\necho "$@" >> ${marca("nix")}\necho "error: attribute 'algoquenoexiste' missing" >&2\nexit 1\n`);
    limpiar();
    r = await pedidos.instalarSinMotor("instálame algoquenoexiste", vacio, ctxDe("p-ps"), comoPaso);
    assert.equal(r.final, "No hay ningún programa «algoquenoexiste» para instalar en NixOS. Si me dices para qué lo quieres, busco uno parecido.");
    assert.equal(existsSync(marca("sudo")), false);
    writeFileSync(join(bin, "nix"), `#!/bin/sh\necho "error:\n       … while evaluating\n       error: attribute 'gimpp' missing\n       Did you mean one of gimp, gimp3 or gimpPlugins?" >&2\nexit 1\n`);
    r = await pedidos.instalarSinMotor("instálame gimpp", vacio, ctxDe("p-gimpp"), comoPaso);
    assert.equal(r.final, "No hay ningún programa «gimpp» para instalar en NixOS. Parecidos: gimp, gimp3, gimpPlugins; si es alguno, pídeme «instala gimp».");
    // Sin nombre concreto: sigue el motor con el mismo renglón.
    r = await pedidos.instalarSinMotor("Instálame un programa para editar fotos", vacio, ctxDe("p-fotos"), comoPaso);
    assert.equal(r.final, undefined);
    assert.match(r.renglones, /es un pedido de instalar/);
    // Lo que no es instalar no se toca.
    assert.deepEqual(await pedidos.instalarSinMotor("abre gimp", { ...vacio, renglones: "x" }, ctxDe("p-abrir"), comoPaso), { renglones: "x", final: undefined });
  } finally {
    writeFileSync(join(bin, "nix"), nixOriginal);
    dejar();
  }
});

test("sí o no por voz con la tarjeta de instalar abierta: contesta esa tarjeta, con la seguridad del botón", async () => {
  // Revisión de Fable a e3ad3a2, punto 4: "sí, instálalo" entraba como pedido nuevo y cerraba la tarjeta sin instalar.
  const pedidos = await import("../servidor/pedidos.ts");
  const { oir } = await import("../servidor/eventos.ts");
  const { antesDelPedido, pedidoDeInstalar } = await import("../servidor/capacidades.ts");
  const op = () => ({ si: "Instalar", no: "Ahora no", instalar: ["gimp"] });
  // Las respuestas cortas, como las escribe la transcripción.
  for (const si of ["Sí.", "Nexo, sí, instálalo.", "dale", "Sí, por favor", "ok", "Instálalo"]) assert.equal(pedidos.respuestaCorta(si), "si", si);
  for (const no of ["No.", "Ahora no", "no, gracias", "Cancela", "Todavía no"]) assert.equal(pedidos.respuestaCorta(no), "no", no);
  for (const duda of ["sí, pero después", "sí o no", "instala gimp", "abre el navegador", "no sé"]) assert.equal(pedidos.respuestaCorta(duda), null, duda);
  // Sí: instala; no: no instala.
  let t = pedidos.pedirConfirmacion("p-voz-si", "Instalar GIMP 3.0.4", "...", op());
  assert.equal(pedidos.contestarTarjetaPorTexto("Nexo, sí, instálalo."), "contestada");
  assert.equal(await t, true);
  t = pedidos.pedirConfirmacion("p-voz-no", "Instalar GIMP 3.0.4", "...", op());
  assert.equal(pedidos.contestarTarjetaPorTexto("ahora no"), "contestada");
  assert.equal(await t, false);
  // Ante la duda no contesta: sigue como pedido nuevo, que cierra la de instalar sin instalar.
  t = pedidos.pedirConfirmacion("p-voz-duda", "Instalar GIMP 3.0.4", "...", op());
  assert.equal(pedidos.contestarTarjetaPorTexto("sí, pero después"), null);
  assert.equal(pedidos.cerrarTarjetasDeInstalar(), 1);
  assert.equal(await t, false);
  // El sí por voz no permite un comando peligroso (eso es con el botón); el no, sí lo corta.
  t = pedidos.pedirConfirmacion("p-voz-cmd", "Comando que borra archivos", "rm -r x", 60_000);
  assert.equal(pedidos.contestarTarjetaPorTexto("sí"), null);
  assert.equal(pedidos.contestarTarjetaPorTexto("no"), "contestada");
  assert.equal(await t, false);
  // Con dos tarjetas abiertas no se adivina cuál.
  const a = pedidos.pedirConfirmacion("p-dos", "Instalar GIMP 3.0.4", "...", op());
  const b = pedidos.pedirConfirmacion("p-dos", "Instalar Audacity", "...", { si: "Instalar", no: "Ahora no", instalar: ["audacity"] });
  assert.equal(pedidos.contestarTarjetaPorTexto("sí"), null);
  assert.equal(pedidos.cerrarConfirmaciones(), 2);
  assert.deepEqual(await Promise.all([a, b]), [false, false]);
  // La tarjeta del catálogo contestada por voz instala.
  const instaladas: string[] = [];
  const inst = { app: async (p: string) => { instaladas.push(p); return { ok: true, texto: `HECHO: instalé ${p}` }; }, quitarApp: async () => ({ ok: true, texto: "" }) };
  const dejar = oir((ev) => { if (ev.tipo === "confirmacion") pedidos.contestarTarjetaPorTexto("sí, instálalo"); });
  try {
    const r = await antesDelPedido("Instálame GIMP", "s-voz", "local", (x, d, o) => pedidos.pedirConfirmacion("p-voz-cat", x, d, o), inst);
    assert.equal(r.tarjeta?.respuesta, "si");
    assert.deepEqual(instaladas, ["gimp"]);
  } finally {
    dejar();
  }
  // encolar lo hace con lo que dice o escribe la persona, antes de cerrar la tarjeta como pedido nuevo.
  const fuente = readFileSync(new URL("../servidor/pedidos.ts", import.meta.url), "utf8");
  assert.ok(/const contestada = actual \? contestarTarjetaPorTexto\(texto\) : null;[\s\S]{0,700}?if \(actual && contestada\) return actual;\n[^\n]*\n[^\n]*\n\s*cerrarTarjetasDeInstalar\(\);/.test(fuente), "encolar: primero contesta la tarjeta, después la cierra");
  // Lo que no es un programa no es un pedido de instalar (no gasta la búsqueda).
  for (const no of ["quiero instalar una impresora", "instala la actualización", "instálame el driver de la impresora", "instala el idioma inglés"]) assert.equal(pedidoDeInstalar(no), null, no);
  assert.deepEqual(pedidoDeInstalar("instala redis"), { objetivo: "redis", compuesto: false });
});

test("el sí dicho o escrito solo contesta tarjetas de antes del motor; las de instalar_app en un turno de motor van con el botón", async () => {
  // Revisión del 10-dic: con Claude (herramientas en paralelo) un agente podría hacer sonar "Nexo, sí" mientras espera la
  // tarjeta de instalar_app. El no, dicho o escrito, vale para cualquiera.
  const pedidos = await import("../servidor/pedidos.ts");
  const { oir } = await import("../servidor/eventos.ts");
  const { antesDelPedido } = await import("../servidor/capacidades.ts");
  const ctxDe = (pid: string): Contexto => ({ confirmar: (a, d, op) => pedidos.pedirConfirmacion(pid, a, d, op), imagenAlModelo: false });
  const abiertas = () => pedidos.estadoGeneral().confirmaciones as Array<{ id: string; accion: string }>;
  const esperarTarjeta = async () => { for (let i = 0; i < 200 && !abiertas().length; i++) await new Promise((ok) => setTimeout(ok, 5)); return abiertas()[0]; };
  // 1. Sí por voz con la tarjeta de instalar_app abierta durante un turno de motor: no instala y sigue esperando el botón.
  limpiar();
  await pedidos.enTurnoDeMotor(async () => {
    const herramienta = h("instalar_app").ejecutar({ nombre: "gimp" }, ctxDe("p-motor-si"));
    const tarjeta = await esperarTarjeta();
    assert.equal(tarjeta.accion, "Instalar GIMP");
    assert.equal(pedidos.contestarTarjetaPorTexto("Nexo, sí, instálalo."), "boton");
    assert.equal(pedidos.contestarTarjetaPorTexto("dale"), "boton");
    await new Promise((ok) => setTimeout(ok, 30));
    assert.equal(abiertas().length, 1, "la tarjeta sigue abierta");
    assert.equal(existsSync(marca("sudo")), false, "el sí dicho no instaló nada");
    // Con el botón sí instala.
    assert.equal(pedidos.responderConfirmacion(tarjeta.id, true), true);
    assert.equal((await herramienta).ok, true);
    assert.match(readFileSync(marca("sudo"), "utf8"), /nexos-apply (--trabajo \S+ )?instalar gimp/);
  });
  // 2. No por voz con la de instalar_app de un turno de motor: no instala.
  limpiar();
  await pedidos.enTurnoDeMotor(async () => {
    const herramienta = h("instalar_app").ejecutar({ nombre: "gimp" }, ctxDe("p-motor-no"));
    await esperarTarjeta();
    assert.equal(pedidos.contestarTarjetaPorTexto("ahora no"), "contestada");
    assert.equal((await herramienta).ok, false);
    assert.equal(existsSync(marca("sudo")), false);
  });
  // 3. La tarjeta del catálogo (antes del motor): el sí dicho instala; el no dicho, no.
  const instaladas: string[] = [];
  const inst = { app: async (p: string) => { instaladas.push(p); return { ok: true, texto: `HECHO: instalé ${p}` }; }, quitarApp: async () => ({ ok: true, texto: "" }) };
  let decir = "sí, instálalo";
  const dejar = oir((ev) => { if (ev.tipo === "confirmacion") pedidos.contestarTarjetaPorTexto(decir); });
  try {
    const si = await antesDelPedido("Instálame GIMP", "s-catalogo-si", "claude", ctxDe("p-cat-si").confirmar, inst);
    assert.equal(si.tarjeta?.respuesta, "si");
    assert.deepEqual(instaladas, ["gimp"]);
    decir = "no";
    const no = await antesDelPedido("Instálame GIMP", "s-catalogo-no", "claude", ctxDe("p-cat-no").confirmar, inst);
    assert.equal(no.tarjeta?.respuesta, "no");
    assert.deepEqual(instaladas, ["gimp"], "el no dicho no instaló");
  } finally {
    dejar();
  }
  // El turno del motor de cada pedido corre dentro de enTurnoDeMotor, y encolar no cierra la tarjeta ante ese sí.
  const fuente = readFileSync(new URL("../servidor/pedidos.ts", import.meta.url), "utf8");
  assert.ok(/else await enTurnoDeMotor\(async \(\) => \{ for \(;;\) \{\n\s*try \{\n\s*if \(enPausa\) throw[\s\S]*?await motores\[p\.motor\]\.ejecutar/.test(fuente), "el motor corre dentro de enTurnoDeMotor");
  assert.ok(/if \(actual && contestada === "boton"\) \{[\s\S]{0,500}?return actual;\n\s*\}/.test(fuente), "con «boton» la tarjeta queda abierta");
});

test("«instala GIMP y ábrelo»: una sola instalación, abre la app de verdad y la respuesta no contradice a los pasos", async () => {
  // system-62 (bf1d473), con el Local: la tarjeta del catálogo instaló GIMP, el modelo instaló también gimp-with-plugins
  // (segunda tarjeta), abrir_app("gimp-with-plugins") falló y el final dijo "El sistema ya tenía GIMP instalado… Lo abrí".
  const pedidos = await import("../servidor/pedidos.ts");
  const { oir } = await import("../servidor/eventos.ts");
  const { antesDelPedido, pedidoDeInstalar } = await import("../servidor/capacidades.ts");
  const { corregirFinal } = await import("../servidor/comprobado.ts");
  const { sinVariante } = await import("../servidor/herramientas.ts");
  const ctxDe = (pid: string): Contexto => ({ confirmar: (a, d, op) => pedidos.pedirConfirmacion(pid, a, d, op), imagenAlModelo: false });
  const tarjetas: string[] = [];
  const dejar = oir((ev) => { if (ev.tipo === "confirmacion") { tarjetas.push(String(ev.accion)); pedidos.responderConfirmacion(String(ev.id), true); } });
  const instaladas: string[] = [];
  const inst = { app: async (p: string) => { instaladas.push(p); return { ok: true, texto: `HECHO: ${p} instalado` }; }, quitarApp: async () => ({ ok: true, texto: "" }) };
  const abiertas: string[] = [];
  let abre = true;
  // abrir_app de mentira (sin ventanas en la prueba): el resto de los pasos es el de verdad.
  const comoPaso = (n: string, f: (x: string) => Promise<{ ok: boolean; texto: string }>) => n === "abrir_app"
    ? async (x: string) => { abiertas.push(x); return abre ? { ok: true, texto: `HECHO: abrí ${x}: ventana «${x}».` } : { ok: false, texto: `NO SE PUDO: pedí abrir ${x} pero no vi la ventana en 10 s.` }; }
    : f;
  const binFalso = mkdtempSync(join(tmpdir(), "nexos-bin-"));
  try {
    assert.deepEqual(pedidoDeInstalar("Instala GIMP y ábrelo"), { objetivo: "gimp", compuesto: false, abrir: true });
    assert.deepEqual(pedidoDeInstalar("instala gimp y abre gimp"), { objetivo: "gimp", compuesto: false, abrir: true });
    assert.deepEqual(pedidoDeInstalar("Instálame GIMP y ponlo"), { objetivo: "gimp", compuesto: false, abrir: true });
    assert.deepEqual(pedidoDeInstalar("instala gimp y abre la foto playa.jpg con gimp"), { objetivo: "gimp", compuesto: true });
    // 1. El catálogo instala y abre, en el panel y sin motor: una tarjeta, una instalación, la app del catálogo.
    limpiar();
    const texto = "Instala GIMP y ábrelo";
    const r = await antesDelPedido(texto, "s-abrir", "local", ctxDe("p-abrir").confirmar, inst);
    const fin = await pedidos.instalarSinMotor(texto, r, ctxDe("p-abrir"), comoPaso);
    assert.equal(fin.final, "Listo: instalé GIMP y lo abrí.");
    assert.deepEqual([tarjetas, instaladas, abiertas], [["Instalar GIMP 3.0.4"], ["gimp"], ["GIMP"]]);
    // Si no se abre, lo dice: instaló, pero no abrió.
    abre = false;
    const r2 = await antesDelPedido(texto, "s-abrir-2", "local", ctxDe("p-abrir-2").confirmar, inst);
    assert.equal((await pedidos.instalarSinMotor(texto, r2, ctxDe("p-abrir-2"), comoPaso)).final, "Instalé GIMP, pero no lo pude abrir: pedí abrir GIMP pero no vi la ventana en 10 s.");
    abre = true;
    // Ya instalado: sin tarjeta, lo abre y lo dice.
    writeFileSync(join(binFalso, "gimp"), "");
    process.env.NEXOS_BIN = binFalso;
    tarjetas.length = 0;
    const r3 = await antesDelPedido(texto, "s-abrir-3", "local", ctxDe("p-abrir-3").confirmar, inst);
    assert.equal((await pedidos.instalarSinMotor(texto, r3, ctxDe("p-abrir-3"), comoPaso)).final, "GIMP ya estaba instalado; lo abrí.");
    assert.equal(tarjetas.length, 0);
    // 2. El motor intenta una variante después de instalar GIMP: queda bloqueado, sin tarjeta ni segunda instalación, y
    // se le dice cómo abrirlo.
    limpiar();
    const variante = await h("instalar_app").ejecutar({ nombre: "gimp-with-plugins" }, ctxDe("p-variante"));
    assert.equal(variante.ok, true);
    assert.match(variante.texto, /^HECHO: GIMP ya está instalado; no hizo falta preguntar ni instalar nada\. «gimp-with-plugins» es el mismo programa: no se instala aparte\. Para abrirlo: abrir_app con nombre «GIMP»\.$/);
    assert.equal(tarjetas.length, 0);
    assert.equal(existsSync(marca("sudo")), false);
    // Aunque todavía no figure instalado: la tarjeta de GIMP ya dijo que sí en este pedido, así que no sale otra, y se
    // instala el GIMP del catálogo, no la variante.
    delete process.env.NEXOS_BIN;
    const r4 = await antesDelPedido("Instálame GIMP", "s-variante", "local", ctxDe("p-variante-2").confirmar, { app: async () => ({ ok: true, texto: "HECHO: listo" }), quitarApp: inst.quitarApp });
    assert.equal(r4.tarjeta?.respuesta, "si");
    await h("instalar_app").ejecutar({ nombre: "gimp-with-plugins" }, ctxDe("p-variante-2"));
    assert.equal(tarjetas.length, 1, "una sola tarjeta en el pedido");
    assert.match(readFileSync(marca("sudo"), "utf8"), /nexos-apply (--trabajo \S+ )?instalar gimp$/m);
    assert.equal(sinVariante("gimp-with-plugins"), "GIMP");
    assert.equal(sinVariante("foo-bin"), "foo");
    // 3. Un abrir que falla y un final que dice "lo abrí" (y "ya estaba instalado") se corrige con lo que pasó.
    const pasos = [
      { herramienta: "instalar_app", entrada: JSON.stringify({ nombre: "gimp" }), salida: "HECHO: gimp instalado (generación 62)" },
      { herramienta: "buscar_paquete", entrada: JSON.stringify({ texto: "gimp" }), salida: "Paquetes encontrados: gimp, gimp-with-plugins" },
      { herramienta: "abrir_app", entrada: JSON.stringify({ nombre: "gimp-with-plugins" }), salida: "NO SE PUDO: no hay ninguna app instalada llamada «gimp-with-plugins». Ofrece buscarla para instalarla." },
    ];
    const nombreDe = (n: string) => (n === "gimp" ? "GIMP" : n);
    assert.equal(corregirFinal("El sistema ya tenía GIMP instalado, así que no hizo falta instalarlo. Lo abrí directamente.", pasos, nombreDe),
      "Instalé GIMP. No lo pude abrir: no hay ninguna app instalada llamada «gimp-with-plugins».");
    assert.equal(corregirFinal("Abrí GIMP.", pasos, nombreDe), "Instalé GIMP. No lo pude abrir: no hay ninguna app instalada llamada «gimp-with-plugins».");
    // Lo que no contradice a los pasos queda como está.
    assert.equal(corregirFinal("Instalé GIMP, pero no lo pude abrir.", pasos, nombreDe), null);
    assert.equal(corregirFinal("No lo abrí: no encontré la app.", pasos, nombreDe), null);
    assert.equal(corregirFinal("Lo abrí.", [...pasos, { herramienta: "mcp__nexos__abrir_app", entrada: JSON.stringify({ nombre: "GIMP" }), salida: "HECHO: abrí GIMP: ventana «GIMP»." }], nombreDe), null);
    assert.equal(corregirFinal("GIMP ya estaba instalado.", [{ herramienta: "instalar_app", entrada: "{}", salida: "HECHO: gimp ya estaba instalado." }]), null);
    // Otra app que sí ya estaba, o una terminal que abrió la app después del abrir que falló: no se corrige.
    const dos = [pasos[0], { herramienta: "instalar_app", entrada: JSON.stringify({ nombre: "inkscape" }), salida: "HECHO: Inkscape ya está instalado; no hizo falta preguntar ni instalar nada." }];
    assert.equal(corregirFinal("Instalé GIMP. Inkscape ya estaba instalado.", dos, nombreDe), null);
    assert.equal(corregirFinal("Lo abrí desde la terminal.", [...pasos, { herramienta: "Bash", entrada: JSON.stringify({ command: "gtk-launch gimp" }), salida: "" }], nombreDe), null);
    // Un "ya estaba" sin nombre, cuando en el pedido se instaló, es falso.
    assert.equal(corregirFinal("Listo, ya estaba instalado.", [pasos[0]], nombreDe), "Instalé GIMP.");
    const fuente = readFileSync(new URL("../servidor/pedidos.ts", import.meta.url), "utf8");
    assert.ok(/\} \}\);\n(\s*\/\/[^\n]*\n)+\s*if \(p\.respuesta\) \{\n\s*const corregida = corregirFinal\(p\.respuesta, p\.pasos/.test(fuente), "el final de cada motor pasa por corregirFinal");
  } finally {
    delete process.env.NEXOS_BIN;
    dejar();
  }
});

// Revisión de Fable a 0a64abe: un caso por punto.
test("Fable 1: corregirFinal no pisa lo que el agente resolvió por otra vía (un paso con HECHO después del abrir que falló)", async () => {
  const { corregirFinal } = await import("../servidor/comprobado.ts");
  const fallo = { herramienta: "abrir_app", entrada: JSON.stringify({ nombre: "Photoshop" }), salida: "NO SE PUDO: no hay ninguna app instalada llamada «Photoshop»." };
  const web = { herramienta: "abrir_url", entrada: JSON.stringify({ url: "photoshop.com" }), salida: "HECHO: abrí photoshop.com en el navegador." };
  assert.equal(corregirFinal("Abrí la web de Photoshop.", [fallo, web]), null);
  const enfocar = { herramienta: "ventanas", entrada: JSON.stringify({ accion: "enfocar", ventana: "GIMP" }), salida: "HECHO: enfoqué «GIMP»." };
  assert.equal(corregirFinal("Lo abrí: ya estaba abierto y lo traje al frente.", [{ ...fallo, entrada: "{\"nombre\":\"gimp\"}" }, enfocar]), null);
  // Sin nada que lo resuelva después, se sigue corrigiendo.
  assert.match(corregirFinal("Abrí Photoshop.", [fallo]) ?? "", /^No lo pude abrir: no hay ninguna app instalada llamada «Photoshop»\.$/);
});

test("Fable 2: un sí dicho o escrito no contesta una tarjeta de un pedido que mandó otro programa", async () => {
  const pedidos = await import("../servidor/pedidos.ts");
  const t = pedidos.pedirConfirmacion("p-ajeno", "Instalar GIMP 3.0.4", "...", { si: "Instalar", no: "Ahora no", instalar: ["gimp"], deOtroPrograma: true });
  assert.equal(pedidos.contestarTarjetaPorTexto("sí, instálalo"), "boton", "sigue esperando el botón");
  assert.equal(pedidos.contestarTarjetaPorTexto("no"), "contestada", "el no sí la corta");
  assert.equal(await t, false);
  // En el panel sale del pedido en curso (deAfuera u otro agente), no de lo que diga la herramienta.
  const fuente = readFileSync(new URL("../servidor/pedidos.ts", import.meta.url), "utf8");
  assert.ok(/ajeno: op\.deOtroPrograma === true \|\| \(!!p && \(!!p\.deAfuera \|\| p\.idMensaje !== undefined\)\)/.test(fuente));
  assert.ok(/if \(r === "si" && \(c\.deMotor \|\| c\.ajeno \|\| motoresCorriendo > 0\)\) return "boton";/.test(fuente));
});

test("Fable 3: una frase mixta («Inkscape ya estaba, e instalé GIMP») conserva lo verdadero", async () => {
  const { corregirFinal } = await import("../servidor/comprobado.ts");
  const pasos = [
    { herramienta: "instalar_app", entrada: JSON.stringify({ nombre: "gimp" }), salida: "HECHO: gimp instalado (generación 63)" },
  ];
  assert.equal(corregirFinal("Inkscape ya estaba instalado, e instalé GIMP.", pasos, (n) => (n === "gimp" ? "GIMP" : n)), null);
  // Lo falso de una cláusula sigue corrigiéndose.
  assert.equal(corregirFinal("GIMP ya estaba instalado, así que no hizo falta nada.", pasos, (n) => (n === "gimp" ? "GIMP" : n)), "Instalé GIMP.");
});

test("Fable 4: corregirFinal corrige un «lo instalé» falso cuando instalar_app no instaló", async () => {
  const { corregirFinal } = await import("../servidor/comprobado.ts");
  const nombreDe = (n: string) => (n === "gimp" ? "GIMP" : n);
  const no = { herramienta: "instalar_app", entrada: JSON.stringify({ nombre: "gimp" }), salida: "NO SE PUDO: no se instaló GIMP: la persona dijo que ahora no (o ya lo había dicho en este pedido); en este pedido no se instala nada más." };
  assert.equal(corregirFinal("Listo, instalé GIMP.", [no], nombreDe), "No instalé GIMP: dijiste que ahora no.");
  const noHay = { herramienta: "mcp__nexos__instalar_app", entrada: JSON.stringify({ nombre: "photoshop" }), salida: "NO SE PUDO: no hay ningún paquete «photoshop» en NixOS. Busca el nombre real con buscar_paquete." };
  assert.equal(corregirFinal("Lo instalé y quedó listo.", [noHay]), "No instalé photoshop: no hay ningún programa «photoshop» en NixOS.");
  // Lo verdadero queda: "no lo instalé", o un instalar que después sí anduvo.
  assert.equal(corregirFinal("No lo instalé: dijiste que ahora no.", [no], nombreDe), null);
  assert.equal(corregirFinal("Instalé GIMP.", [no, { herramienta: "instalar_app", entrada: JSON.stringify({ nombre: "gimp" }), salida: "HECHO: gimp instalado" }], nombreDe), null);
});

test("Fable 5: abrir_app con una variante corta no abre otra app («term-bin» no es la terminal)", async () => {
  const { appDeVariante } = await import("../servidor/herramientas.ts");
  const app = (id: string, nombre: string) => ({ id, nombre, nombre_es: "", generico: "", comentario: "", claves: "", exec: id, categorias: "" });
  const terminal = app("xfce4-terminal", "Xfce Terminal");
  const gimp = app("gimp", "GNU Image Manipulation Program");
  const buscar = (n: string) => ({ app: /^term/i.test(n) ? terminal : /^gimp$/i.test(n) ? gimp : undefined });
  assert.equal(appDeVariante("term-bin", buscar), undefined);
  assert.equal(appDeVariante("vi-full", buscar), undefined, "menos de 4 letras");
  assert.equal(appDeVariante("gimp-with-plugins", buscar)?.id, "gimp");
  const fuente = readFileSync(new URL("../servidor/herramientas.ts", import.meta.url), "utf8");
  assert.ok(/if \(!app\) app = appDeVariante\(nombre\);/.test(fuente), "abrir_app la usa");
});

test("instalar_app de un programa con partes usa la tarjeta del programa entero (decisión del 10-dic)", async () => {
  limpiar();
  const tarjetas: string[] = [];
  const r = await h("instalar_app").ejecutar({ nombre: "blender" }, { confirmar: async (a) => { tarjetas.push(a); return false; }, imagenAlModelo: false });
  assert.deepEqual(tarjetas, ["Instalar Blender (app, skill y conector)"]);
  assert.equal(r.ok, false);
  assert.equal(existsSync(marca("sudo")), false, "sin el sí no instala nada");
});

test("C3, una sola puerta: con el núcleo, «instala X» va por él, sin la tarjeta propia ni el instalador del panel (10-dic)", async () => {
  const { antesDelPedido, respuestaDeInstalar, pedidoDeInstalar } = await import("../servidor/capacidades.ts");
  const propias: string[] = [];
  const instaladas: string[] = [];
  const confirmar = async (t: string) => { propias.push(t); return true; };
  const inst = { app: async (p: string) => { instaladas.push(p); return { ok: true, texto: `HECHO: instalé ${p}` }; }, quitarApp: async () => ({ ok: true, texto: "" }) };
  const pedidos: Array<{ ids: string[]; programa?: string; nombre: string }> = [];
  let contesta: { ok: boolean; texto: string; respuesta?: "no" | "vencida" } = { ok: true, texto: "HECHO: se instaló GIMP (generación 7, se puede deshacer)." };
  const porNucleo = async (ids: string[], programa: string | undefined, nombre: string) => { pedidos.push({ ids, programa, nombre }); return contesta; };
  const texto = "Instálame GIMP";
  const final = (r: Awaited<ReturnType<typeof antesDelPedido>>) => respuestaDeInstalar(pedidoDeInstalar(texto), r) ?? "";
  // Confirmar en la tarjeta del núcleo: instalado, sin otra tarjeta.
  const r = await antesDelPedido(texto, "s-nucleo-1", "claude", confirmar, inst, undefined, porNucleo);
  assert.equal(pedidos.length, 1);
  assert.deepEqual([pedidos[0].ids.includes("gimp"), pedidos[0].nombre], [true, "GIMP"]);
  assert.deepEqual([r.tarjeta?.respuesta, r.instalado], ["si", ["GIMP"]]);
  assert.match(final(r), /^Listo: instalé GIMP\./);
  // "Ahora no" en la tarjeta del núcleo.
  contesta = { ok: false, respuesta: "no", texto: "NO SE PUDO: la persona dijo que ahora no: no se instaló GIMP." };
  const r2 = await antesDelPedido(texto, "s-nucleo-2", "claude", confirmar, inst, undefined, porNucleo);
  assert.equal(r2.tarjeta?.respuesta, "no");
  assert.match(final(r2), /^No instalé GIMP: dijiste que ahora no\./);
  // Nadie contestó.
  contesta = { ok: false, respuesta: "vencida", texto: "NO SE PUDO: nadie contestó la tarjeta a tiempo: no se instaló GIMP." };
  const r3 = await antesDelPedido(texto, "s-nucleo-3", "claude", confirmar, inst, undefined, porNucleo);
  assert.equal(r3.tarjeta?.respuesta, "vencida");
  assert.match(r3.renglones, /Nadie contestó la pregunta para instalar GIMP: no se instaló nada/);
  // Sin el núcleo: no se pudo, dicho en palabras simples y sin vuelta a la tarjeta vieja.
  contesta = { ok: false, texto: "NO SE PUDO: el sistema de agentes no responde, así que no se puede pedir la confirmación." };
  const r4 = await antesDelPedido(texto, "s-nucleo-4", "claude", confirmar, inst, undefined, porNucleo);
  assert.deepEqual([r4.tarjeta?.respuesta, r4.instalado], ["si", []]);
  assert.match(final(r4), /^No se pudo instalar GIMP: el sistema de agentes no responde/);
  assert.deepEqual([propias, instaladas], [[], []], "ninguna tarjeta propia ni instalación directa");
});

test("«No ofrecer más» en la tarjeta del núcleo (formato de 51): Nexo no vuelve a proponer eso antes del pedido; nombrado para instalar, sí", async () => {
  const { antesDelPedido } = await import("../servidor/capacidades.ts");
  const puerta = await import("../servidor/puerta-nucleo.ts");
  // El archivo que deja el núcleo: solo la versión 1, sin enlaces.
  const eco = mkdtempSync(join(tmpdir(), "nexos-no-ofrecer-"));
  mkdirSync(join(eco, "compartido"));
  writeFileSync(join(eco, "compartido", "capacidades-no-ofrecer.json"), JSON.stringify({ version: 1, ids: ["blender-app", "../raro", 7] }));
  assert.deepEqual(puerta.leerNoOfrecer(eco), ["blender-app"]);
  writeFileSync(join(eco, "compartido", "capacidades-no-ofrecer.json"), JSON.stringify({ version: 2, ids: ["x"] }));
  assert.deepEqual(puerta.leerNoOfrecer(eco), []);
  let lista: string[] = [];
  puerta.activarPuerta({
    pedir: async () => ({ ok: true, solicitud: "s-000000000c01" }), estado: async () => null, ejecucion: () => undefined, escribirCapacidades: async () => {},
    decision: () => undefined, anotarDecision: () => {}, idsDelArchivo: (ids) => ids.map((i) => (i === "blender" ? "blender-app" : i)), noOfrecer: () => lista,
  });
  const inst = { app: async () => ({ ok: true, texto: "" }), quitarApp: async () => ({ ok: true, texto: "" }) };
  const nombrados: boolean[] = [];
  const propone = async (texto: string, sesion: string) => {
    const llamadas: string[][] = [];
    await antesDelPedido(texto, sesion, "claude", async () => false, inst as never, undefined, async (ids, _p, _n, nombrado) => { llamadas.push(ids); nombrados.push(nombrado); return { ok: false, texto: "NO SE PUDO", respuesta: "no" } as never; });
    return llamadas;
  };
  try {
    assert.deepEqual(await propone("abre blender y modela un cubo", "s-nof-1"), [["blender", "blender-mcp"]], "sin el no, se propone");
    // El núcleo anota todas las capacidades de la solicitud que la persona marcó.
    lista = ["blender-app", "blender-mcp"];
    assert.equal(puerta.vetadaPorElNucleo("blender"), true);
    assert.deepEqual(await propone("abre blender y modela un cubo", "s-nof-2"), [], "con «No ofrecer más», Nexo no lo propone");
    assert.equal((await propone("Instálame Blender", "s-nof-3")).length, 1, "si la persona lo nombra para instalarlo, sí");
    assert.deepEqual(nombrados, [false, true], "la propuesta va con el agente; lo nombrado, como pedido de la persona (pide «dueño»)");
  } finally { puerta.activarPuerta(null); rmSync(eco, { recursive: true, force: true }); }
});
