// Pruebas sin pantalla de "Ajustes de NexOS" y de "Más" de la isla (docs/ecosistema-isla-agentes-spec.md, sección 4b,
// criterios 20 a 28), con una casa, un estado y programas de mentira (wpctl, nexos-oido) en el PATH: qué queda en la
// isla y qué en Ajustes, un solo valor, la prueba del micrófono sin guardar audio, los dispositivos del sistema, la
// cancelación de eco sin interruptor, "Nexo, apaga la escucha" y "prende la cámara" con la tarjeta, y que nada se perdió.
//   node --test flake/panel/pruebas/ajustes.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const raiz = mkdtempSync(join(tmpdir(), "nexos-ajustes-prueba-"));
const casa = join(raiz, "casa");
const bin = join(raiz, "bin");
for (const d of [casa, bin, join(raiz, "rt", "nexos")]) mkdirSync(d, { recursive: true });
process.env.HOME = casa;
process.env.NEXOS_ESTADO = join(raiz, "estado");
process.env.XDG_RUNTIME_DIR = join(raiz, "rt");
process.env.PATH = `${bin}:${process.env.PATH}`;
const falso = (n: string, cuerpo: string) => { writeFileSync(join(bin, n), `#!/bin/sh\n${cuerpo}\n`); chmodSync(join(bin, n), 0o755); };

const an = await import("../servidor/ajustes-nexos.ts");
const acceso = await import("../servidor/acceso.ts");
const { ordenDirecta } = await import("../servidor/ordenes.ts");

const leer = (r: string) => readFileSync(new URL(r, import.meta.url), "utf8");
const isla = leer("../ui/index.html");
const appTs = leer("../ui/app.ts");
const ajHtml = leer("../ui/ajustes.html");
const ajTs = leer("../ui/ajustes.ts");
const mainTs = leer("../servidor/main.ts");
const bloqueMas = isla.slice(isla.indexOf('<div id="contenido-mas"'), isla.indexOf('<div id="contenido-historial"'));

test("20: con la escucha o los gestos prendidos, la isla en reposo muestra el micrófono o la cámara, y un toque los pausa", () => {
  // Los dos indicadores están en la fila de la isla en reposo, al lado de la marca.
  const fila = isla.slice(isla.indexOf('id="fila-aviso"'), isla.indexOf("</div>", isla.indexOf('id="oido"')));
  assert.match(fila, /id="camara-isla"/);
  assert.match(fila, /id="oido"/);
  // Se ven siempre que estén prendidos: solo se ocultan apagados.
  assert.match(appTs, /b\.hidden = preferencia === "apagada";/);
  assert.match(appTs, /b\.hidden = !prendidos;/);
  // Un toque: la pausa de la escucha y la de los gestos.
  assert.match(appTs, /\$\("oido"\)\.addEventListener\("click", \(\) => void pausarEscucha\(\)\)/);
  assert.match(appTs, /\$\(id\)\.addEventListener\("click", \(\) => void api<EstadoGestos>\("\/api\/gestos", \{ accion: "pausa" \}\)/);
  // Pausar lo puede pedir también un atajo (es lo que protege); sacar la pausa, solo la persona.
  assert.equal(acceso.permitido("interno", "POST", "/api/escucha/pausa", { pausa: true }).ok, true);
  assert.equal(acceso.permitido("interno", "POST", "/api/escucha/pausa", { pausa: false }).ok, false);
  assert.equal(acceso.permitido("interno", "POST", "/api/gestos", { accion: "pausa" }).ok, true);
  // Menos de 1 s: nexos-oido mira la pausa en cada vuelta, que dura como mucho medio segundo.
  const oido = leer("../scripts/nexos-oido.py");
  assert.match(oido, /datos = self\.fuente\.leer\(0\.1 if en_toma else 0\.5\)/);
  assert.match(oido, /self\.informar\(motivo\)\n\s+self\.S\.dormir\(0\.5\)/);
});

test("21: «Más» entra en una pantalla: tres interruptores, los accesos y Ajustes de NexOS, sin desplazar", () => {
  const filas = [...bloqueMas.matchAll(/<li\b[^>]*>/g)].filter((m) => !m[0].includes("mas-sugerencia"));
  assert.equal(filas.length, 8, "ocho renglones fijos (la sugerencia de rendimiento aparece solo cuando hay una)");
  assert.deepEqual([...bloqueMas.matchAll(/role="switch"[^>]*id="(mas-[a-z]+)"/g)].map((m) => m[1]), ["mas-escucha", "mas-hablar", "mas-gestos"]);
  for (const id of ["mas-agentes", "mas-capacidades", "mas-historial", "mas-nueva", "mas-ajustes"]) assert.match(bloqueMas, new RegExp(`id="${id}"`), id);
  assert.doesNotMatch(bloqueMas, /role="radiogroup"/, "en «Más» no quedan grupos de tres opciones");
  // El alto: la isla crece hasta 460 px con la caja de 86 y 16 de márgenes (app.ts altoDeseado) → 358 px de contenido.
  // Ocho renglones de 34 px sin espacio entre ellos, la línea que separa los interruptores (9), el título (28) y la nota
  // de una línea (24): 333.
  const css = leer("../ui/estilo.css");
  assert.match(css, /#contenido-mas \.lista-mas \{ gap: 0; \}/);
  assert.match(css, /#contenido-mas \.item \{ min-height: 34px; padding: 5px 10px; \}/);
  assert.match(css, /#contenido-mas li:has\(> #mas-gestos\) \{ border-bottom: 1px solid var\(--borde\); margin-bottom: 4px; padding-bottom: 4px; \}/);
  assert.match(appTs, /return Math\.max\(150, Math\.min\(460, Math\.ceil\(h\)\)\);/);
  assert.ok(8 * 34 + 9 + 28 + 24 <= 460 - 86 - 16);
  assert.ok(/<p class="nota">([^<]*)<\/p>/.exec(bloqueMas)![1].length <= 80, "la nota entra en una línea de la isla");
});

test("22: la ventana se abre desde «Más» y desde el menú de apps, con cuatro secciones, y nunca sola", () => {
  assert.deepEqual([...ajHtml.matchAll(/role="tab"[^>]*data-seccion="([a-z]+)"[^>]*>([^<]+)</g)].map((m) => [m[1], m[2]]),
    [["voz", "Voz y audio"], ["gestos", "Gestos"], ["apariencia", "Apariencia"], ["sistema", "Sistema"]]);
  assert.match(appTs, /\$\("mas-ajustes"\)\.addEventListener\("click", \(\) => abrirAjustes\("voz"\)\)/);
  assert.match(appTs, /api\("\/api\/nexos-ajustes\/abrir", \{ seccion \}\)/);
  // Menú de apps: una entrada propia que pide al panel abrirla.
  const nix = leer("../../panel.nix");
  assert.match(nix, /name = "nexos-ajustes";\s+desktopName = "Ajustes de NexOS";[\s\S]{0,200}exec = "nexos-panel-toggle ajustes";/);
  assert.match(nix, /lanzador ajustesEscritorio nexos-icono/);
  assert.match(leer("../scripts/nexos-panel-toggle.py"), /elif accion == "ajustes":\n\s+ruta, datos = "\/api\/nexos-ajustes\/abrir", \{\}/);
  // Nunca sola: el único lugar que la abre es esa ruta, que pide alguien (la isla, el menú o la guía de gestos).
  assert.equal([...mainTs.matchAll(/abrirVentanaPropia\("ajustes"/g)].length, 1);
  assert.match(mainTs, /if \(ruta === "\/api\/nexos-ajustes\/abrir"\) \{[\s\S]{0,200}await abrirVentanaPropia\("ajustes"/);
  // Abrirla no pide la clave de la ventana (el menú usa la interna); cambiar algo desde ella, sí.
  assert.equal(acceso.permitido("interno", "POST", "/api/nexos-ajustes/abrir", {}).ok, true);
  for (const r of ["/api/nexos-ajustes/sensibilidad", "/api/nexos-ajustes/probar", "/api/nexos-ajustes/bloqueo", "/api/nexos-ajustes/reiniciar-agentes"]) {
    assert.equal(acceso.permitido("interno", "POST", r, {}).ok, false, r);
    assert.equal(acceso.permitido("ventana", "POST", r, {}).ok, true, r);
  }
  assert.equal(acceso.permitido("lectura", "GET", "/api/nexos-ajustes", null).ok, true, "leer, con cualquier clave");
  // La ventana cambia su código de un solo uso, como Capacidades (un código gastado es alarma).
  assert.match(mainTs, /if \(u\.pathname === "\/api\/nexos-ajustes\/canje" && req\.method === "POST"\) \{/);
  assert.match(ajTs, /history\.replaceState[\s\S]{0,80}\n[\s\S]{0,40}fetch\("\/api\/nexos-ajustes\/canje"/);
});

test("23: un solo valor: lo que cambia en «Más» se ve en Ajustes al instante, y al revés", () => {
  // Las dos ventanas escuchan los mismos eventos del panel y llaman a las mismas rutas.
  for (const ev of ["oido", "ajustes", "gestos_estado", "vidrio"]) {
    assert.match(appTs, new RegExp(`es\\.addEventListener\\("${ev}"`), `isla: ${ev}`);
    assert.match(ajTs, new RegExp(`es\\.addEventListener\\("${ev}"`), `ajustes: ${ev}`);
  }
  assert.match(ajTs, /es\.addEventListener\("dock"/);
  // El panel avisa cada cambio a todas las ventanas.
  assert.match(mainTs, /async function cambiarEscucha[\s\S]{0,1400}emitir\(\{ tipo: "oido", \.\.\.escucha\(\) \}\)/);
  // Al apagar se anota el valor que tenía (también lo elegido antes de esta versión): prender vuelve a él.
  assert.match(mainTs, /ajustesNexos\.recordarPrendido\("escucha", escucha\(\)\.preferencia\);\n[\s\S]{0,200}writeFileSync\(join\(rutas\.home, "\.config", "nexos", "escucha"\)/);
  assert.match(mainTs, /if \(c\.accion === "preferencia"\) ajustesNexos\.recordarPrendido\("gestos", estadoGestos\(\)\.preferencia\);/);
  assert.match(mainTs, /ajustesNexos\.recordarPrendido\("hablar", ajustes\.hablar\);\n\s+cambios\.hablar = hablar;/);
  assert.match(mainTs, /emitir\(\{ tipo: "vidrio", \.\.\.vidrio\(\) \}\)/);
  assert.match(mainTs, /emitir\(\{ tipo: "dock", lado: dockLado\(\) \}\)/);
  assert.match(leer("../servidor/pedidos.ts"), /emitir\(\{ tipo: "ajustes", ajustes \}\)/);
  // El interruptor de «Más» no pisa lo elegido en Ajustes: apagar y prender vuelve al último valor prendido.
  assert.equal(an.valorAlPrender("escucha"), "automatica", "de fábrica");
  an.recordarPrendido("escucha", "siempre");
  an.recordarPrendido("escucha", "apagada");
  assert.equal(an.resolverPrendido("escucha", "prendida"), "siempre");
  an.recordarPrendido("gestos", "siempre");
  assert.equal(an.resolverPrendido("gestos", "prendidos"), "siempre");
  assert.equal(an.resolverPrendido("hablar", "prendido"), "si_hable");
  an.recordarPrendido("hablar", "siempre");
  assert.equal(an.resolverPrendido("hablar", "prendido"), "siempre");
  assert.equal(an.resolverPrendido("hablar", "nunca"), "nunca", "lo demás queda igual");
  assert.match(appTs, /elegirEscucha\(estado\.escucha\.preferencia === "apagada" \? "prendida" : "apagada"\)/);
  assert.match(appTs, /elegirGestos\(estado\.gestos\.preferencia === "apagados" \? "prendidos" : "apagados"\)/);
  // Prender desde «Más» sigue pidiendo la clave de la ventana; apagar, no.
  assert.equal(acceso.permitido("interno", "POST", "/api/escucha", { preferencia: "prendida" }).ok, false);
  assert.equal(acceso.permitido("interno", "POST", "/api/escucha", { preferencia: "apagada" }).ok, true);
  assert.equal(acceso.permitido("interno", "POST", "/api/gestos", { accion: "preferencia", valor: "prendidos" }).ok, false);
  assert.equal(acceso.permitido("interno", "POST", "/api/ajustes", { hablar: "prendido" }).ok, false);
});

test("24: «Probar el micrófono» dice si oyó la frase, sin guardar audio; «Oír» reproduce la voz elegida", async () => {
  // nexos-oido de mentira: anota si la escucha estaba en pausa mientras probaba y dice cuántas veces oyó la frase.
  const salida = join(raiz, "oido-detecciones");
  const vista = join(raiz, "pausa-vista");
  falso("nexos-oido", `[ "$1" = "--probar-mic" ] || exit 2\nif [ -e "${join(raiz, "estado", "oido-pausa")}" ]; then echo si > "${vista}"; else echo no > "${vista}"; fi\nn=$(cat "${salida}")\n[ "$n" -gt 0 ] && echo "   3.1 s  OÍDO (detección 1)"\necho "detecciones: $n; piso final 120"`);
  writeFileSync(salida, "1");
  const antes = new Set(readdirSync(raiz, { recursive: true }).map(String));
  let r = await an.probarMicrofono({ segundos: 3, escuchaActiva: false });
  assert.deepEqual([r.ok, r.oyo, r.texto], [true, true, "Te oí: la frase llegó bien."]);
  assert.equal(readFileSync(vista, "utf8").trim(), "no", "con la escucha apagada no hay nada que pausar");
  writeFileSync(salida, "0");
  r = await an.probarMicrofono({ segundos: 3, escuchaActiva: false });
  assert.deepEqual([r.ok, r.oyo], [true, false]);
  assert.match(r.texto, /^No oí la frase/);
  // Con la escucha prendida, se pausa mientras dura la prueba (la frase no se toma como pedido) y vuelve como estaba.
  writeFileSync(salida, "1");
  r = await an.probarMicrofono({ segundos: 3, escuchaActiva: true, esperaPausaMs: 10 });
  assert.equal(r.oyo, true);
  assert.equal(readFileSync(vista, "utf8").trim(), "si", "la escucha estaba en pausa durante la prueba");
  assert.equal(existsSync(join(raiz, "estado", "oido-pausa")), false, "la pausa de la prueba se saca al terminar");
  // Sin guardar audio: la prueba no dejó ningún archivo (solo los del programa de mentira y la carpeta del estado).
  const nuevos = readdirSync(raiz, { recursive: true }).map(String).filter((f) => !antes.has(f));
  assert.deepEqual(nuevos.filter((f) => f !== "pausa-vista" && f !== "estado"), []);
  // Un micrófono que no abre lo dice.
  falso("nexos-oido", "exit 1");
  r = await an.probarMicrofono({ segundos: 3, escuchaActiva: false });
  assert.deepEqual([r.ok, r.texto], [false, "No se pudo abrir el micrófono para la prueba."]);
  // La prueba abre el micrófono: solo con la clave de la ventana (la persona en Ajustes).
  assert.equal(acceso.permitido("interno", "POST", "/api/nexos-ajustes/probar", {}).ok, false);
  // «Oír»: la voz de NexOS por /api/hablar, con el volumen de la voz y avisando que suena (la escucha la reconoce).
  // La frase no dice la palabra de la escucha, para que no se dispare sola.
  const frase = /const FRASE_VOZ = "([^"]+)";/.exec(ajTs)![1];
  assert.doesNotMatch(frase.toLowerCase(), /nex/);
  assert.match(ajTs, /fetch\("\/api\/hablar", \{[^}]*\}, body: JSON\.stringify\(\{ texto: FRASE_VOZ \}\) \}\)/);
  assert.match(ajTs, /a\.volume = Math\.max\(0, Math\.min\(1, Number\(\$<HTMLInputElement>\("volumen-voz"\)\.value\) \/ 100\)\);/);
  assert.match(ajTs, /a\.onplaying = \(\) => avisarHablando\(true\);/);
  const { vozDeNexos } = await import("../servidor/voz.ts");
  assert.deepEqual(vozDeNexos(), { nombre: "Castellano de México (voz «ald»)", lista: false }, "sin bajar todavía: «Oír» queda deshabilitado");
  assert.match(ajTs, /\$<HTMLButtonElement>\("oir-voz"\)\.disabled = !d\.voz\.lista;/);
});

test("25: «Cambiar» abre el sonido del sistema y Ajustes muestra el micrófono nuevo sin reiniciar nada", async () => {
  const nombre = join(raiz, "mic-por-defecto");
  falso("wpctl", `[ "$1" = inspect ] || exit 2\ncase "$2" in\n  @DEFAULT_AUDIO_SOURCE@) echo 'id 52, type PipeWire:Interface:Node'; echo "  * node.description = \\"$(cat "${nombre}")\\""; echo '  * node.name = "alsa_input.x"';;\n  @DEFAULT_AUDIO_SINK@) echo '  * node.description = "Parlantes internos"';;\nesac`);
  writeFileSync(nombre, "Micrófono interno");
  assert.deepEqual(await an.dispositivos(), { entrada: "Micrófono interno", salida: "Parlantes internos" });
  // La persona elige otro micrófono en el sonido del sistema: la próxima lectura ya lo muestra.
  writeFileSync(nombre, "Auriculares USB");
  assert.equal((await an.dispositivos()).entrada, "Auriculares USB");
  // Sin micrófono: lo dice.
  falso("wpctl", "exit 1");
  assert.deepEqual(await an.dispositivos(), { entrada: "Ninguno", salida: "Ninguna" });
  // Dos botones, uno por pestaña del sonido del sistema; con la ventana a la vista se vuelve a leer cada 3 s.
  assert.equal(an.pestanaSonido("salida"), "3");
  assert.equal(an.pestanaSonido("entrada"), "4");
  assert.equal(an.pestanaSonido(undefined), "4", "«No encuentro un micrófono» sigue abriendo la entrada");
  assert.deepEqual([...ajHtml.matchAll(/data-sonido="([a-z]+)">Cambiar</g)].map((m) => m[1]), ["entrada", "salida"]);
  assert.match(ajTs, /window\.setInterval\(\(\) => \{ if \(document\.visibilityState === "visible" && v\.d && !v\.probando\) void cargar\(false\); \}, 3000\);/);
  // La escucha sigue al micrófono por defecto: graba sin un dispositivo fijo, y la cancelación de eco captura del
  // micrófono por defecto (su captura no lleva target.object).
  const eco = leer("../../oido-paquetes.nix");
  const captura = eco.slice(eco.indexOf("capture.props"), eco.indexOf("}", eco.indexOf("capture.props")));
  assert.doesNotMatch(captura, /target\.object|node\.target/);
  assert.match(leer("../scripts/nexos-oido.py"), /if objetivo:\n\s+cmd \+= \["--target", objetivo\]/);
});

test("26: la cancelación de eco no pide nada: sin interruptor, con su estado y el porqué", () => {
  assert.deepEqual(an.estadoEco({ preferencia: "automatica", estado: "escuchando" }), { activa: true, texto: "Activa. Se maneja sola: ayuda a oírte con música en este equipo." });
  assert.equal(an.estadoEco({ preferencia: "siempre", estado: "grabando" }).activa, true);
  assert.deepEqual(an.estadoEco({ preferencia: "apagada", estado: "apagada" }), { activa: false, texto: "No está activa porque la escucha está apagada. Se prende sola con la escucha." });
  assert.match(an.estadoEco({ preferencia: "automatica", estado: "sin_eco" }).texto, /^No está activa: no pudo arrancar/);
  assert.equal(an.estadoEco({ preferencia: "automatica", estado: "pausa" }).texto, "En pausa, junto con la escucha.");
  assert.equal(an.estadoEco({ preferencia: "automatica", estado: "error" }).texto, "No está activa: no hay micrófono.");
  // En la ventana: el renglón tiene el texto y una marca, ningún control.
  const fila = ajHtml.slice(ajHtml.indexOf("Cancelación de eco"), ajHtml.indexOf("</div>", ajHtml.indexOf("Cancelación de eco")));
  assert.doesNotMatch(fila, /<button|<input|role="switch"|<select/);
  assert.match(fila, /id="eco-texto"/);
});

test("27: «Nexo, apaga la escucha» la apaga; «Nexo, prende la cámara» pide confirmación a la persona", async () => {
  const o = (t: string) => { const x = ordenDirecta(t) as { herramienta?: string; args?: Record<string, unknown> } | null; return [x?.herramienta, x?.args]; };
  assert.deepEqual(o("Nexo, apaga la escucha"), ["escucha", { accion: "apagar" }]);
  assert.deepEqual(o("deja de escuchar"), ["escucha", { accion: "apagar" }]);
  assert.deepEqual(o("pausa la escucha"), ["escucha", { accion: "pausar" }]);
  assert.deepEqual(o("prende la escucha"), ["escucha", { accion: "prender" }]);
  assert.deepEqual(o("Nexo, prende la cámara"), ["gestos", { accion: "prender" }]);
  assert.deepEqual(o("apaga los gestos"), ["gestos", { accion: "apagar" }]);
  assert.deepEqual(o("pausa la cámara"), ["gestos", { accion: "pausar" }]);
  // La herramienta existe para Claude y Codex (MCP) y no suma fichas al Local: va por orden directa.
  const herr = leer("../servidor/herramientas.ts");
  assert.match(herr, /nombre: "escucha",/);
  assert.match(herr, /if \(accion === "prender"\) return prenderEnPanel\("escucha"\);/);
  assert.match(herr, /if \(accion === "prender"\) return prenderEnPanel\("camara"\);/);
  assert.doesNotMatch(leer("../servidor/motores/local-prefijo.ts"), /nombre: "escucha"|"escucha":/);
  // Apagar lo puede pedir cualquiera (la clave interna); prender directo, no: va por la tarjeta.
  assert.equal(acceso.permitido("interno", "POST", "/api/escucha", { preferencia: "apagada" }).ok, true);
  assert.equal(acceso.permitido("interno", "POST", "/api/escucha", { preferencia: "siempre" }).ok, false);
  assert.equal(acceso.permitido("interno", "POST", "/api/interno/encender", { que: "camara" }).ok, true, "solo pregunta");
  // La tarjeta: sin el sí no se aplica; con el sí, sí; sin un pedido en curso no hay a quién preguntarle.
  const aplicado: string[] = [];
  const conRespuesta = (si: boolean) => ({ pedido: "p1", confirmar: async (_p: string, accion: string) => { aplicado.push(`tarjeta: ${accion}`); return si; }, aplicar: async () => { aplicado.push("prendida"); return "Gestos prendidos."; } });
  assert.deepEqual(await an.prenderConPermiso("camara", conRespuesta(false)), { ok: true, permitido: false, texto: "No se prendió: la cámara sigue como estaba." });
  assert.deepEqual(aplicado, ["tarjeta: Prender la cámara para los gestos"]);
  assert.deepEqual(await an.prenderConPermiso("camara", conRespuesta(true)), { ok: true, permitido: true, texto: "Gestos prendidos." });
  const sinPedido = await an.prenderConPermiso("escucha", { ...conRespuesta(true), pedido: null });
  assert.equal(sinPedido.permitido, false);
  assert.equal(aplicado.filter((x) => x === "prendida").length, 1);
  // La tarjeta de prender se contesta solo con el botón: un «sí» dicho o escrito no la contesta (no es de instalar).
  const pedidos = await import("../servidor/pedidos.ts");
  const t = pedidos.pedirConfirmacion("p-camara", an.TARJETAS_PRENDER.camara.accion, an.TARJETAS_PRENDER.camara.detalle, { si: "Prender", no: "Ahora no" });
  assert.equal(pedidos.contestarTarjetaPorTexto("Nexo, sí"), null);
  assert.equal(pedidos.cerrarConfirmaciones(), 1);
  assert.equal(await t, false);
  // El panel arma la tarjeta con el pedido en curso y prende recién con el sí.
  assert.match(mainTs, /pedido: pedidoActualId\(\),\s+confirmar: \(pid, accion, detalle, op\) => pedirConfirmacion\(pid, accion, detalle, op\),/);
});

test("28: nada se perdió: todo lo que se cambiaba en «Más» sigue en la isla o en Ajustes", () => {
  // Lo que había en «Más» en 399caad, y dónde está ahora.
  const enLaIsla: Record<string, RegExp> = {
    "escucha (prender y apagar)": /id="mas-escucha"/, "responder hablando (prender y apagar)": /id="mas-hablar"/, "gestos (prender y apagar)": /id="mas-gestos"/,
    "equipo de agentes": /id="mas-agentes"/, capacidades: /id="mas-capacidades"/, historial: /id="mas-historial"/, "conversación nueva": /id="mas-nueva"/,
  };
  for (const [que, re] of Object.entries(enLaIsla)) assert.match(bloqueMas, re, que);
  const enAjustes: Record<string, RegExp> = {
    "vidrio (tres valores)": /data-vidrio="automatico"[\s\S]*data-vidrio="siempre"[\s\S]*data-vidrio="nunca"/,
    "escucha (tres valores)": /data-escucha="apagada"[\s\S]*data-escucha="automatica"[\s\S]*data-escucha="siempre"/,
    "dock": /data-dock="abajo"[\s\S]*data-dock="izquierda"/,
    "gestos (tres valores)": /data-gestos="apagados"[\s\S]*data-gestos="automatico"[\s\S]*data-gestos="siempre"/,
    "guía de gestos": /id="abrir-guia"/,
    "responder hablando (tres valores)": /data-hablar="si_hable"[\s\S]*data-hablar="siempre"[\s\S]*data-hablar="nunca"/,
    "revisar el texto dictado": /id="aj-revisar"/, "saltar los anuncios": /id="aj-anuncios"/,
    "ajustes de sonido": /data-sonido="entrada"/, "modo de prueba (equipo de prueba)": /id="armar-prueba"/,
  };
  for (const [que, re] of Object.entries(enAjustes)) assert.match(ajHtml, re, que);
  // Lo de «Ajustar» de la guía de gestos, ahora en la sección Gestos.
  for (const a of ["ventanas", "musica", "volumen", "cerrar", "leyenda", "mover", "desplazar", "atajos"]) assert.match(ajHtml, new RegExp(`data-ajuste="${a}"`), a);
  for (const re of [/data-g-sensibilidad="estricta"/, /data-puno="2\.5"/, /data-minivisor="nunca"/, /data-atajo-tipo="1"/, /data-atajo-tipo="3"/, /data-atajo-tipo="4"/, /id="gestos-fabrica"/]) assert.match(ajHtml, re);
  // Y desde la guía se llega a Ajustes en la sección Gestos.
  assert.match(appTs, /\$\("guia-ajustar"\)\.addEventListener\("click", \(\) => \{ volverDeGuia\(\); abrirAjustes\("gestos"\); \}\);/);
  // Lo que se movió no quedó repetido en la isla.
  for (const id of ["aj-revisar", "aj-anuncios", "aj-prueba", "mas-sonido", "mas-guia-gestos", "pestana-ajustar", "data-dock", "data-ajuste"]) assert.doesNotMatch(isla, new RegExp(id), id);
  // Nuevo y sin emojis en la interfaz.
  assert.doesNotMatch(ajHtml + bloqueMas, /\p{Extended_Pictographic}/u);
});

// ---------- Tanda final: el bloqueo de pantalla (Apariencia), reiniciar el sistema de agentes (Sistema) y el tope de Ollama ----------

/** Un xfconf de mentira: lo de fábrica (/etc/xdg, panel.nix) y lo que escribe la persona, por canal y propiedad. */
function xfconfFalso(fabrica: Record<string, string>) {
  const persona: Record<string, string> = {};
  const llamadas: string[][] = [];
  const correr = async (cmd: string, args: string[]) => {
    llamadas.push([cmd, ...args]);
    const canal = args[args.indexOf("-c") + 1], prop = args[args.indexOf("-p") + 1], k = `${canal}${prop}`;
    const s = args.indexOf("-s");
    if (s >= 0) { persona[k] = args[s + 1]; return { codigo: 0, salida: "" }; }
    const v = persona[k] ?? fabrica[k];
    return v === undefined ? { codigo: 1, salida: "", error: `La propiedad "${prop}" no existe en el canal "${canal}".` } : { codigo: 0, salida: v + "\n" };
  };
  return { correr, persona, llamadas };
}
const FABRICA = {
  "xfce4-screensaver/saver/enabled": "true", "xfce4-screensaver/saver/idle-activation/delay": "10", "xfce4-screensaver/lock/enabled": "true",
  "xfce4-power-manager/xfce4-power-manager/lock-screen-suspend-hibernate": "true", "xfce4-power-manager/xfce4-power-manager/blank-on-ac": "10",
};

test("bloqueo de pantalla en Apariencia: muestra lo que hay en xfconf y lo elegido va al canal de la persona", async () => {
  const x = xfconfFalso(FABRICA);
  assert.deepEqual(await an.leerBloqueo(x.correr), { activo: true, minutos: 10 }, "lo de fábrica, leído de verdad");
  // Prendido a los 30 minutos: salvapantallas, bloqueo, la pantalla que se apaga a los mismos minutos y al suspender.
  const r = await an.guardarBloqueo({ activo: true, minutos: 30 }, x.correr);
  assert.deepEqual(r, { ok: true, bloqueo: { activo: true, minutos: 30 } });
  assert.deepEqual(x.persona, {
    "xfce4-screensaver/saver/idle-activation/delay": "30", "xfce4-screensaver/saver/enabled": "true", "xfce4-screensaver/lock/enabled": "true",
    "xfce4-power-manager/xfce4-power-manager/lock-screen-suspend-hibernate": "true", "xfce4-power-manager/xfce4-power-manager/dpms-enabled": "true",
    "xfce4-power-manager/xfce4-power-manager/blank-on-ac": "30", "xfce4-power-manager/xfce4-power-manager/blank-on-battery": "30",
  });
  // Cada escritura crea la propiedad en el canal de la persona si solo estaba la de fábrica, con su tipo.
  for (const l of x.llamadas.filter((l) => l.includes("-s"))) assert.deepEqual(l.slice(5, 8), ["-n", "-t", l[7]], l.join(" "));
  assert.ok(x.llamadas.filter((l) => l.includes("-s")).every((l) => ["bool", "int"].includes(l[7])));
  // Apagado: ni salvapantallas ni bloqueo, tampoco al suspender; el apagado de la pantalla queda como estaba.
  const r2 = await an.guardarBloqueo({ activo: false, minutos: 30 }, x.correr);
  assert.deepEqual(r2.bloqueo, { activo: false, minutos: 30 });
  assert.equal(x.persona["xfce4-screensaver/lock/enabled"], "false");
  assert.equal(x.persona["xfce4-power-manager/xfce4-power-manager/lock-screen-suspend-hibernate"], "false");
  assert.equal(x.persona["xfce4-power-manager/xfce4-power-manager/blank-on-ac"], "30", "apagar el bloqueo no toca el apagado de la pantalla");
  // Lo que no es un valor válido no se escribe.
  const antes = x.llamadas.length;
  assert.equal((await an.guardarBloqueo({ activo: "si", minutos: 5 }, x.correr)).ok, false);
  assert.equal((await an.guardarBloqueo({ activo: true, minutos: 0 }, x.correr)).ok, false);
  assert.equal((await an.guardarBloqueo({ activo: true, minutos: 2.5 }, x.correr)).ok, false);
  assert.equal((await an.guardarBloqueo({ activo: true, minutos: 500 }, x.correr)).ok, false);
  assert.equal(x.llamadas.length, antes);
  // Sin sesión de XFCE (no se puede leer nada): null, y Ajustes lo dice.
  assert.equal(await an.leerBloqueo(async () => ({ codigo: 1, salida: "", error: "sin D-Bus" })), null);
  assert.match(ajTs, /No se pudo leer el bloqueo de este escritorio/);
  // Una escritura que falla se dice.
  const mal = await an.guardarBloqueo({ activo: true, minutos: 5 }, async () => ({ codigo: 1, salida: "", error: "sin D-Bus" }));
  assert.equal(mal.ok, false);
  assert.match(mal.error!, /no se pudo guardar \(sin D-Bus\)/);
});

test("bloqueo de pantalla: el xfconf-query de verdad del PATH, la ruta del panel y la ventana", async () => {
  // Un xfconf-query de mentira en el PATH (guarda cada propiedad en un archivo): el camino que usa el panel.
  const datos = join(raiz, "xfconf");
  mkdirSync(datos, { recursive: true });
  falso("xfconf-query", `d=${datos}; c=; p=; s=; hay=
while [ $# -gt 0 ]; do case "$1" in -c) c=$2; shift;; -p) p=$2; shift;; -s) s=$2; hay=1; shift;; esac; shift; done
f="$d/$(echo "$c$p" | tr / _)"
if [ -n "$hay" ]; then printf '%s\\n' "$s" > "$f"; exit 0; fi
[ -f "$f" ] && cat "$f" && exit 0
echo "no existe" >&2; exit 1`);
  const r = await an.guardarBloqueo({ activo: true, minutos: 15 });
  assert.deepEqual(r, { ok: true, bloqueo: { activo: true, minutos: 15 } });
  assert.equal(readFileSync(join(datos, "xfce4-screensaver_saver_idle-activation_delay"), "utf8").trim(), "15");
  assert.equal(readFileSync(join(datos, "xfce4-power-manager_xfce4-power-manager_lock-screen-suspend-hibernate"), "utf8").trim(), "true");
  assert.deepEqual(await an.leerBloqueo(), { activo: true, minutos: 15 });
  // La ruta: solo con la clave de la ventana (acceso.ts); la sección Apariencia tiene el interruptor y los minutos.
  assert.match(mainTs, /if \(ruta === "\/api\/nexos-ajustes\/bloqueo"\) \{[\s\S]{0,300}ajustesNexos\.guardarBloqueo\(\{ activo: cuerpo\.activo, minutos: cuerpo\.minutos \}\)/);
  assert.match(mainTs, /bloqueo: await ajustesNexos\.leerBloqueo\(\)/);
  const apariencia = ajHtml.slice(ajHtml.indexOf('id="sec-apariencia"'), ajHtml.indexOf('id="sec-sistema"'));
  assert.match(apariencia, /role="switch" class="interruptor" id="aj-bloqueo"/);
  assert.match(apariencia, /<select id="bloqueo-minutos">[\s\S]*value="10"[\s\S]*value="30"[\s\S]*<\/select>/);
  assert.match(ajTs, /cambiar<[^>]+>\("\/api\/nexos-ajustes\/bloqueo", \{ activo, minutos \}/);
  // Lo de fábrica sigue en panel.nix como valor del sistema (lo de la persona manda).
  const nix = leer("../../panel.nix");
  assert.match(nix, /xfce4-screensaver\.xml/);
  assert.match(nix, /lock-screen-suspend-hibernate/);
});

test("reiniciar el sistema de agentes desde Ajustes: reinicia la unidad, espera que vuelva y conteste, y lo dice", async () => {
  const eco = await import("../servidor/eco.ts");
  let pid = 100;
  const llamadas: string[][] = [];
  const base = {
    armado: () => true, vivo: () => ({ pid }), esperaMs: 1, vueltas: 20,
    systemctl: async (a: string[]) => { llamadas.push(a); pid = 200; return { codigo: 0, salida: "", error: "" }; },
    contesta: async () => {},
  };
  assert.deepEqual(await eco.reiniciarServicio(base), { ok: true, texto: "Listo: el sistema de agentes se reinició y contesta." });
  assert.deepEqual(llamadas, [["--user", "restart", "nexos-agentes-servicio.service"]]);
  // No vuelve (el mismo proceso o ninguno), no contesta, systemctl falla, o el núcleo todavía no está armado.
  pid = 100;
  assert.match((await eco.reiniciarServicio({ ...base, systemctl: async () => ({ codigo: 0, salida: "", error: "" }) })).texto, /no volvió a arrancar/);
  assert.match((await eco.reiniciarServicio({ ...base, vivo: () => null })).texto, /no volvió a arrancar/);
  pid = 100;
  const sinContestar = await eco.reiniciarServicio({ ...base, contesta: async () => { throw new Error("HTTP 500"); } });
  assert.deepEqual([sinContestar.ok, /todavía no contesta \(HTTP 500\)/.test(sinContestar.texto)], [false, true]);
  const fallo = await eco.reiniciarServicio({ ...base, systemctl: async () => ({ codigo: 5, salida: "", error: "Unit nexos-agentes-servicio.service not found.\n" }) });
  assert.deepEqual(fallo, { ok: false, texto: "No se pudo reiniciar: Unit nexos-agentes-servicio.service not found.." });
  assert.match((await eco.reiniciarServicio({ ...base, armado: () => false })).texto, /todavía no está armado/);
  // La ruta (con la clave de la ventana), el botón en la sección Sistema y el estado.
  assert.match(mainTs, /if \(ruta === "\/api\/nexos-ajustes\/reiniciar-agentes"\) \{[\s\S]{0,200}await reiniciarServicio\(\)[\s\S]{0,120}registrarEvento\("Reiniciar el sistema de agentes/);
  const sistema = ajHtml.slice(ajHtml.indexOf('id="sec-sistema"'));
  assert.match(sistema, /Reiniciar el sistema de agentes[\s\S]*id="reiniciar-agentes">Reiniciar</);
  assert.match(ajTs, /api<\{ ok: boolean; texto: string \}>\("\/api\/nexos-ajustes\/reiniciar-agentes", \{\}\)/);
  assert.equal(eco.estadoServicio(), "sin_crear", "sin config.json del núcleo");
  // El mensaje de "no responde" dice dónde está el botón (la isla y el agente lo repiten tal cual).
  assert.equal(eco.REINICIAR_EN, "Ajustes de NexOS, en la sección Sistema, con «Reiniciar el sistema de agentes»");
  assert.match(leer("../servidor/puerta-nucleo.ts"), /no se puede pedir la confirmación\. Se reinicia en \$\{REINICIAR_EN\}\./);
  assert.doesNotMatch(leer("../servidor/eco.ts"), /todavía no tiene dónde reiniciarlo/);
});

test("tope de los modelos del Local: borra lo que no se usa hace una semana, nunca el de fábrica, el elegido, uno cargado ni uno de embeddings", async () => {
  const ot = await import("../servidor/ollama-tope.ts");
  const GB = 1024 ** 3, DIA = 86_400_000, ahora = Date.parse("2026-12-20T12:00:00Z");
  const hace = (d: number) => new Date(ahora - d * DIA).toISOString();
  const modelos = [
    { id: "qwen3.5:4b", peso: 3.3 * GB, modificado: hace(60), embeddings: false },     // de fábrica
    { id: "gemma4:e4b", peso: 5 * GB, modificado: hace(40), embeddings: false },       // elegido
    { id: "viejo:7b", peso: 4.5 * GB, modificado: hace(30), embeddings: false },
    { id: "otro:3b", peso: 2 * GB, modificado: hace(20), embeddings: false },
    { id: "reciente:2b", peso: 1.5 * GB, modificado: hace(2), embeddings: false },
    { id: "nomic-embed-text", peso: 0.3 * GB, modificado: hace(90), embeddings: true },
  ];
  const plan = ot.planLimpieza({ modelos, protegidos: ["qwen3.5:4b", "gemma4:e4b:latest"], uso: { "otro:3b": hace(10) }, tope: 13 * GB, ahora });
  // 16,6 GB: primero el que hace más que no se usa (viejo), y con eso alcanza.
  assert.deepEqual(plan.borrar.map((b) => b.id), ["viejo:7b"]);
  assert.ok(plan.queda <= 13 * GB);
  // Con un tope más bajo sigue con el siguiente sin uso; lo usado hace menos de una semana, lo protegido y el de embeddings no.
  const plan2 = ot.planLimpieza({ modelos, protegidos: ["qwen3.5:4b", "gemma4:e4b"], uso: { "otro:3b": hace(10) }, tope: 2 * GB, ahora });
  assert.deepEqual(plan2.borrar.map((b) => b.id), ["viejo:7b", "otro:3b"]);
  assert.deepEqual(ot.planLimpieza({ modelos, protegidos: [], uso: { "viejo:7b": hace(1), "otro:3b": hace(1) }, tope: 0, ahora }).borrar.map((b) => b.id), ["qwen3.5:4b", "gemma4:e4b"],
    "sin protegidos, lo usado ayer tampoco se toca");
  assert.deepEqual(ot.planLimpieza({ modelos, protegidos: [], uso: {}, tope: 100 * GB, ahora }).borrar, [], "bajo el tope no se borra nada");
  // El tope: la cuarta parte del disco, entre 6 y 30 GiB.
  assert.equal(ot.topeDelDisco(32 * GB), 8 * GB);
  assert.equal(ot.topeDelDisco(16 * GB), 6 * GB);
  assert.equal(ot.topeDelDisco(1000 * GB), 30 * GB);

  // Una pasada con un Ollama de mentira: borra por la API (DELETE /api/delete) y lo anota; lo cargado en /api/ps no se toca.
  const tags = { models: modelos.map((m) => ({ name: m.id === "nomic-embed-text" ? "nomic-embed-text:latest" : m.id, size: m.peso, modified_at: m.modificado, capabilities: m.embeddings ? ["embedding"] : ["completion", "tools"] })) };
  const borrados: string[] = [];
  const buscar = async (url: string, init?: RequestInit) => {
    if (url.endsWith("/api/tags")) return new Response(JSON.stringify(tags));
    if (url.endsWith("/api/ps")) return new Response(JSON.stringify({ models: [{ name: "viejo:7b" }] }));
    if (url.endsWith("/api/delete")) { assert.equal(init?.method, "DELETE"); borrados.push(JSON.parse(String(init?.body)).model); return new Response("", { status: 200 }); }
    return new Response("", { status: 404 });
  };
  const anotados: string[] = [];
  const r = await ot.limpiarModelos({ ollama: "http://127.0.0.1:11434", tope: 12 * GB, protegidos: () => ["qwen3.5:4b", "gemma4:e4b"], buscar, ahora: () => ahora, anotar: (b, l) => anotados.push(`${b.id} ${l}`) });
  assert.deepEqual(borrados, ["otro:3b"], "viejo está cargado: sigue el siguiente sin uso; reciente se usó hace dos días");
  assert.deepEqual(r.borrados.map((b) => b.id), ["otro:3b"]);
  assert.deepEqual(anotados, ["otro:3b 2,1 GB"]);
  // Sin Ollama, no hace nada.
  assert.deepEqual((await ot.limpiarModelos({ ollama: "http://127.0.0.1:1", tope: 0, protegidos: () => [], buscar: async () => { throw new Error("ECONNREFUSED"); }, anotar: () => assert.fail() })).borrados, []);
  // El uso lo anota el panel con cada pedido del Local (una vez por minuto por modelo).
  ot.olvidarEscrituras();
  ot.anotarUso("gemma4:e4b:latest", ahora);
  ot.anotarUso("gemma4:e4b", ahora + 1000);
  assert.deepEqual(ot.leerUso(), { "gemma4:e4b": new Date(ahora).toISOString() });
  assert.match(mainTs, /if \(p\?\.motor === "local" && p\.estado === "pensando"\) ollamaTope\.anotarUso\(p\.modelo \|\| modeloLocal\(\)\)/);
  assert.match(mainTs, /protegidos: \(\) => \[sistema\.modeloLocal, modeloLocal\(\), ollamaTope\.modeloDelBuscador\(RAIZ\) \?\? ""\]/);
  assert.match(mainTs, /registrarEvento\(`Limpieza de modelos locales: se borró \$\{b\.id\}`/);
  // El modelo del buscador del núcleo (cerebro.semantico.modelo) también queda protegido.
  const rn = join(raiz, "nucleo");
  mkdirSync(rn, { recursive: true });
  writeFileSync(join(rn, "config.json"), JSON.stringify({ cerebro: { semantico: { modelo: "embeddinggemma:latest" } } }));
  assert.equal(ot.modeloDelBuscador(rn), "embeddinggemma");
  assert.equal(ot.modeloDelBuscador(join(raiz, "no-existe")), undefined);
});

test("tope de la memoria de Ollama: la caché de conversaciones del llama-server con 1 GiB y 8 puntos de control", () => {
  const nix = leer("../../panel.nix");
  assert.match(nix, /services\.ollama\.environmentVariables = \{[^}]*LLAMA_ARG_CACHE_RAM = "1024";[^}]*LLAMA_ARG_CTX_CHECKPOINTS = "8";[^}]*\};/);
  assert.match(nix, /OLLAMA_KEEP_ALIVE = "-1"/, "lo de antes sigue");
});
