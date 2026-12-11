// Pruebas sin pantalla de la puerta única de C3: lo que se pide desde la isla va al núcleo, se espera la tarjeta y la
// orden, y la herramienta contesta como siempre (HECHO o NO SE PUDO). Sin el núcleo, NO SE PUDO en palabras simples; un
// "Ahora no" corta toda instalación del pedido sin otra tarjeta. Además: lo nuevo de capacidades.json para la tarjeta.
//   node --test flake/panel/pruebas/puerta-nucleo.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";

const puerta = await import("../servidor/puerta-nucleo.ts");
const cn = await import("../servidor/capacidades-nucleo.ts");
type Ejecucion = import("../servidor/capacidades-ordenes.ts").Ejecucion;

function deps(guion: { pedir?: () => { ok: true; solicitud: string } | { ok: false; motivo: string; noResponde?: true }; estados?: string[]; ejecuciones?: Array<Ejecucion | undefined> }) {
  const pedidos: unknown[] = [];
  const decisiones: Array<[string[], boolean]> = [];
  let dicho: "si" | "no" | undefined;
  let escrito = 0;
  const estados = [...(guion.estados ?? [])], ejecuciones = [...(guion.ejecuciones ?? [])];
  puerta.activarPuerta({
    pedir: async (p) => { pedidos.push(p); return guion.pedir ? guion.pedir() : { ok: true, solicitud: "s-00000000aa01" }; },
    estado: async () => ({ estado: estados.length > 1 ? estados.shift()! : estados[0] ?? "esperando" }),
    ejecucion: () => (ejecuciones.length > 1 ? ejecuciones.shift() : ejecuciones[0]),
    escribirCapacidades: async () => { escrito++; },
    decision: () => dicho,
    anotarDecision: (c, si) => { decisiones.push([c, si]); dicho = si ? "si" : "no"; },
    idsDelArchivo: (ids) => ids.map((i) => (i === "blender" ? "blender-app" : i === "nada" ? null : i)),
    esperaMs: 5, topeMs: 2000,
  });
  return { pedidos, decisiones, escritos: () => escrito };
}
const ctx = (progreso: string[] = []) => ({ confirmar: async () => false, imagenAlModelo: false, agente: "investigador", progreso: (l: string) => progreso.push(l) });

test("instalar por el núcleo: la solicitud con los ids del archivo, la tarjeta, la orden y HECHO con la generación", async () => {
  const d = deps({ ejecuciones: [undefined, undefined, { id: "s-00000000aa01", estado: "en_cola" }, { id: "s-00000000aa01", estado: "instalando", etapa: "bajando", avance: 40 }, { id: "s-00000000aa01", estado: "lista", generacion: 99 }] });
  const progreso: string[] = [];
  const r = await puerta.pedirConIds("instalar", ["blender", "blender-mcp"], "blender", "Blender", ctx(progreso));
  assert.deepEqual(r, { ok: true, texto: "HECHO: se instaló Blender (generación 99, se puede deshacer).", generacion: 99 });
  assert.deepEqual(d.pedidos, [{ accion: "instalar", capacidades: ["blender-app", "blender-mcp"], programa: "blender", pide: "investigador" }]);
  assert.equal(d.escritos(), 1, "capacidades.json al día antes de pedir: el núcleo solo acepta lo que ve");
  assert.deepEqual(progreso, ["Esperando la confirmación en la isla...", "Espera a que termine otro cambio del sistema...", "Instalando Blender: bajando 40 %"]);
  assert.deepEqual(d.decisiones, [[["blender-app", "blender-mcp"], true]]);
});

test("actualizar por el núcleo (núcleo 25c103f): la solicitud con capacidades.json al día, «Actualizando» y HECHO con la generación; sin decisión de instalar", async () => {
  const d = deps({ ejecuciones: [undefined, { id: "s-00000000aa02", estado: "instalando", etapa: "aplicando" }, { id: "s-00000000aa02", estado: "lista", generacion: 112 }] });
  const progreso: string[] = [];
  const r = await puerta.pedirConIds("actualizar", ["blender-mcp"], undefined, "el conector de Blender", ctx(progreso));
  assert.deepEqual(r, { ok: true, texto: "HECHO: se actualizó el conector de Blender (generación 112, se puede deshacer).", generacion: 112 });
  assert.deepEqual(d.pedidos, [{ accion: "actualizar", capacidades: ["blender-mcp"], pide: "investigador" }]);
  assert.equal(d.escritos(), 1, "version_nueva en capacidades.json antes de pedir");
  assert.deepEqual(progreso, ["Esperando la confirmación en la isla...", "Actualizando el conector de Blender: aplicando"]);
  assert.deepEqual(d.decisiones, [], "el no de instalar del pedido no corta actualizar");
});

test("Ahora no: NO SE PUDO y en este pedido no se vuelve a preguntar; la tarjeta vencida, igual", async () => {
  const d = deps({ estados: ["esperando", "rechazada"] });
  const r = await puerta.porElNucleo({ accion: "instalar", capacidades: ["gimp"] }, "GIMP", ctx());
  assert.equal(r.ok, false);
  assert.match(r.texto, /^NO SE PUDO: la persona dijo que ahora no: no se instaló GIMP\. En este pedido no se instala nada más/);
  const otra = await puerta.porElNucleo({ accion: "instalar", capacidades: ["vlc"] }, "VLC", ctx());
  assert.match(otra.texto, /ya dijo que no en este pedido/);
  assert.equal(d.pedidos.length, 1, "sin otra solicitud");
  deps({ estados: ["vencida"] });
  assert.match((await puerta.porElNucleo({ accion: "quitar", capacidades: ["gimp"] }, "GIMP", ctx())).texto, /nadie contestó la tarjeta a tiempo: no se quitó GIMP/);
});

test("sin el núcleo, NO SE PUDO en palabras simples y sin vuelta a la tarjeta vieja; un 422 pasa su motivo; un fallo de la orden, el suyo", async () => {
  deps({ pedir: () => ({ ok: false, motivo: "el sistema de agentes no responde", noResponde: true }) });
  const r = await puerta.porElNucleo({ accion: "instalar", capacidades: ["gimp"] }, "GIMP", ctx());
  assert.match(r.texto, /^NO SE PUDO: el sistema de agentes no responde, así que no se puede pedir la confirmación/);
  // Y dice dónde se reinicia (Ajustes de NexOS, sección Sistema).
  assert.match(r.texto, /Se reinicia en Ajustes de NexOS, en la sección Sistema, con «Reiniciar el sistema de agentes»\. Decíselo a la persona/);
  deps({ pedir: () => ({ ok: false, motivo: "ya está instalada" }) });
  assert.equal((await puerta.porElNucleo({ accion: "instalar", capacidades: ["gimp"] }, "GIMP", ctx())).texto, "NO SE PUDO: ya está instalada");
  deps({ ejecuciones: [{ id: "s-00000000aa01", estado: "fallo", error: "la orden no coincide con lo que se confirmó" }] });
  assert.equal((await puerta.porElNucleo({ accion: "quitar", capacidades: ["gimp"] }, "GIMP", ctx())).texto, "NO SE PUDO: la orden no coincide con lo que se confirmó.");
  deps({});
  assert.match((await puerta.pedirConIds("instalar", ["nada"], undefined, "Nada", ctx())).texto, /no aparece en Capacidades/);
  puerta.activarPuerta(null);
  assert.equal(puerta.puertaActiva(), false);
});

test("capacidades.json para la tarjeta: el peso del catálogo, se_quita en lo de NexOS, los paquetes sin revisar y los ya instalados fuera del catálogo", () => {
  assert.equal(cn.idDePaquete("GIMP-with-plugins"), "paquete-gimp-with-plugins");
  assert.equal(cn.idDePaquete("python3Packages.numpy"), "paquete-python3packages.numpy");
  assert.equal(cn.idDePaquete("a+b"), "paquete-a-b");
  // La regla del núcleo es ^[a-z0-9][a-z0-9._-]{0,60}$: hasta 61 caracteres en total, o sea un nombre de hasta 53.
  assert.equal(cn.idDePaquete("x".repeat(54)), null, "un nombre más largo no se ofrece");
  assert.equal(cn.idDePaquete("x".repeat(53)), `paquete-${"x".repeat(53)}`);
  const it = (id: string, tipo: "app" | "conector", estado: string) => ({ id, nombre: id.split(":")[1], tipo, que: "", nivel: "nexos", origen: "", permisos: [], version: "1", estado, instalado: estado !== "disponible", noUsado: false, peso: "", acciones: [] }) as never;
  const a = cn.armarCapacidades([it("app:gimp", "app", "instalada"), it("disponible:blender", "app", "disponible")], {
    esperandoInstalar: [], porPrograma: true,
    catalogo: [{ id: "gimp", tipo: "app", paquete: "gimp", descarga_mb: 78, disco_mb: 301 }, { id: "blender", tipo: "app", paquete: "unstable.blender", descarga_mb: 823, disco_mb: 3819 }],
    instaladas: { conectores: {}, apps: { gimp: {} } },
    sinRevisar: [{ id: "paquete-inkscape", paquete: "inkscape", nombre: "inkscape", version: "1.4.2", descarga_mb: 90, disco_mb: 310 }],
    paquetesNexos: ["krita"],
  });
  const de = (id: string) => a.capacidades.find((c) => c.id === id) as Record<string, unknown> | undefined;
  assert.deepEqual([de("gimp")?.descarga_mb, de("gimp")?.disco_mb, de("gimp")?.se_quita], [78, 301, true]);
  assert.deepEqual([de("blender")?.descarga_mb, de("blender")?.se_quita], [823, undefined], "lo disponible no lleva se_quita");
  assert.deepEqual(de("paquete-inkscape"), { id: "paquete-inkscape", tipo: "app", nombre: "inkscape", nivel: "sin_revisar", de: "NixOS", puede: ["Programa de NixOS que NexOS no revisó"], estado: "disponible", fija: false, para: "todos", version: "1.4.2", descarga_mb: 90, disco_mb: 310 });
  assert.deepEqual([de("paquete-krita")?.estado, de("paquete-krita")?.instalada_por, de("paquete-krita")?.se_quita], ["prendida", "nexos", true]);
  assert.equal(de("paquete-inkscape")?.programa, undefined, "sin programa ni instalada_por");
  const r = cn.resolverIds([it("app:gimp", "app", "instalada")], { instaladas: { conectores: {}, apps: { gimp: {} } } });
  assert.equal(r.porId.get("gimp")?.instaladaPor, "nexos");
  assert.equal(r.delCatalogo.get("gimp"), "gimp");
});

test("la terminal del agente no instala ni quita con nexos-apply (una sola puerta); mirar sí", async () => {
  const { NEXOS_APPLY_CAMBIO } = await import("../servidor/herramientas.ts");
  for (const c of ["sudo nexos-apply instalar gimp", "sudo -n /run/current-system/sw/bin/nexos-apply quitar vlc", `sudo "nexos-apply" "instalar" x`, "sudo nexos-apply --trabajo t-1 aplicar", "echo; sudo nexos-apply volver 90 /x"]) assert.ok(NEXOS_APPLY_CAMBIO.test(c), c);
  for (const c of ["sudo nexos-apply lista", "nexos-apply generacion", "sudo nexos-apply ocupado", "sudo nexos-apply seguir t-1"]) assert.ok(!NEXOS_APPLY_CAMBIO.test(c), c);
});

test("auditoría final, M2: con la puerta única, sudo y los ayudantes desde la terminal del agente se niegan sin tarjeta; mirar sigue con la suya", async () => {
  const { niegaSudo, herramientas, NO_POR_LA_TERMINAL } = await import("../servidor/herramientas.ts");
  const { frenoComando } = await import("../servidor/control.ts");
  const niega = (c: string) => niegaSudo(c, frenoComando(c));
  puerta.activarPuerta(null);
  assert.equal(niega("sudo nexos-apply instalar gimp"), false, "sin la puerta (sin núcleo), la tarjeta de siempre");
  deps({});
  try {
    for (const c of ["sudo nexos-apply instalar gimp", "sudo -n /run/current-system/sw/bin/nexos-apply quitar vlc", "x=sudo; $x -n nexos-apply instalar gimp",
      "$(which sudo) -n true", "/run/wrappers/bin/sudo nexos-snapshot restaurar 20261209", "sudo nexos-apply lista; sudo nexos-apply instalar gimp", "sudo systemctl restart bluetooth"]) {
      assert.ok(niega(c), `niega: ${c}`);
    }
    for (const c of ["sudo nexos-apply lista", "nexos-apply generacion", "ls -la", "cat ~/.ssh/id_ed25519"]) assert.equal(niega(c), false, `no niega: ${c}`);
    // La herramienta comando del Local: NO SE PUDO sin abrir ninguna tarjeta.
    const comando = herramientas.find((h) => h.nombre === "comando")!;
    let tarjetas = 0;
    const r = await comando.ejecutar({ cmd: "sudo -n nexos-apply instalar gimp" }, { confirmar: async () => { tarjetas++; return true; }, imagenAlModelo: false });
    assert.equal(r.ok, false);
    assert.ok(r.texto.includes(NO_POR_LA_TERMINAL) && /instalar_app/.test(r.texto), r.texto);
    assert.equal(tarjetas, 0, "sin la tarjeta vieja");
  } finally { puerta.activarPuerta(null); }
});

test("lo que la persona nombra para instalar va al núcleo como «dueño»; lo que propone Nexo, con el agente (formato de 51)", async () => {
  const d = deps({ ejecuciones: [{ id: "s-00000000aa01", estado: "lista", generacion: 7 }] });
  try {
    await puerta.pedirConIds("instalar", ["blender"], "blender", "Blender", ctx(), true);
    await puerta.pedirConIds("instalar", ["blender"], "blender", "Blender", ctx());
    assert.deepEqual(d.pedidos.map((x) => (x as { pide: string }).pide), ["dueño", "investigador"]);
  } finally { puerta.activarPuerta(null); }
});
