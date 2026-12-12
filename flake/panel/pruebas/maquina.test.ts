// Pruebas sin equipo de la conciencia de la máquina del lado del panel (docs/conciencia-de-la-maquina-spec.md, 2.3, 2.5 y
// criterios 12 a 14, 16 y 19): el bloque [máquina] solo para Nexo y una sola vez, que_paso y por_que con datos, la
// herramienta solo para el coordinador (también en el MCP), los ajustes que deja el núcleo en compartido/, que el renglón
// [equipo] lo dé el núcleo, y que TODO pedido quede en el hilo del núcleo con su canal y su estado (spec 1.5.4 y formato de la rama
// conversaciones del núcleo). Con una bitácora escrita a mano, un núcleo (eco) de mentira y un motor de mentira.
//   node --test flake/panel/pruebas/maquina.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { gzipSync } from "node:zlib";

// La bitácora de prueba va en minutos antes de ahora y los textos dicen "ayer" cerca de la medianoche: la hora del día
// del equipo (el check corre en UTC) no puede cambiar el resultado. Se corre con la hora local en el mediodía.
const desfase = 12 - new Date().getUTCHours();
process.env.TZ = desfase === 0 ? "Etc/GMT" : `Etc/GMT${desfase > 0 ? "-" : "+"}${Math.abs(desfase)}`;   // Etc/GMT-N es UTC+N
const raiz = mkdtempSync(join(tmpdir(), "nexos-maquina-"));
const bin = join(raiz, "bin");
const eco = join(raiz, "eco");
const dir = join(raiz, "eco", "panel", "maquina");   // un solo lugar: dentro de la raíz del núcleo
for (const d of [bin, join(eco, "registro"), join(eco, "compartido"), dir, join(raiz, "casa"), join(raiz, "rt", "nexos")]) mkdirSync(d, { recursive: true });
process.env.HOME = join(raiz, "casa");
process.env.NEXOS_ESTADO = join(raiz, "estado");
process.env.XDG_RUNTIME_DIR = join(raiz, "rt");
process.env.ECO_RAIZ = eco;
const ajustesVigia = join(raiz, "eco", "compartido", "vigia-ajustes.json");
const marcas = join(raiz, "estado", "vigia-marcas.json");
process.env.NEXOS_CATALOGO = new URL("../../catalogo/capacidades.json", import.meta.url).pathname;
const registroEco = join(raiz, "eco.log");
const falso = (n: string, cuerpo: string) => { writeFileSync(join(bin, n), `#!/bin/sh\n${cuerpo}\n`); chmodSync(join(bin, n), 0o755); };
// El núcleo de mentira anota cada llamada con lo que le llega por la entrada (el turno va por ahí).
// Una línea por llamada, en una sola escritura (los turnos se anotan sin esperar y pueden cruzarse con otras llamadas).
const ECO_FALSO = `entrada=$(cat); printf '%s\\t%s\\n' "$*" "$entrada" >> ${registroEco}`;
falso("eco", ECO_FALSO);
falso("sudo", "exit 1");
falso("systemctl", "exit 0");
process.env.NEXOS_ECO_BIN = join(bin, "eco");
process.env.PATH = `${bin}:${process.env.PATH}`;
writeFileSync(join(eco, "config.json"), JSON.stringify({ agentes: [{ nombre: "nexo", funcion: "coordina" }, { nombre: "investigador", funcion: "investiga" }] }));

const ahora = Date.now();
const dia = (t: number) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const ev = (min: number, e: Record<string, unknown>) => ({ t: ahora - min * 60_000, grav: "info", ...e });
function escribirBitacora(eventos: Array<Record<string, unknown>>): void {
  for (const n of readdirSync(dir)) if (/\.jsonl/.test(n)) rmSync(join(dir, n));
  const porDia = new Map<string, string[]>();
  for (const e of eventos) { const d = dia(e.t as number); porDia.set(d, [...(porDia.get(d) ?? []), JSON.stringify(e)]); }
  for (const [d, ls] of porDia) writeFileSync(join(dir, `${d}.jsonl`), ls.join("\n") + "\n");
}
const BASE = [
  ev(50, { tipo: "vigia", que: "arrancó el vigía de la máquina" }),
  ev(45, { tipo: "app", que: "abrió mousepad", app: "mousepad" }),
  ev(44, { tipo: "app", que: "cerró mousepad", app: "mousepad" }),
  ev(40, { tipo: "instalacion", que: "instalado a mano: hello (nix profile)", grav: "novedad", paquete: "hello" }),
  ev(30, { tipo: "error", que: "prueba vigia", grav: "novedad", n: 50, de: "usuario" }),
  ev(20, { tipo: "cierre", que: "Calculadora (gnome-calculator) se cerró solo: SIGSEGV", grav: "novedad", app: "Calculadora", prog: "gnome-calculator",
    senal: "SIGSEGV", ventana: true, mem_libre_mb: 15230, pid: 4242 }),
  ev(20, { tipo: "usb", que: "se enchufó el disco USB Kingston DataTraveler 3.0", grav: "novedad" }),
  ev(10, { tipo: "suspension", que: "volvió de la suspensión: estuvo suspendida 1 min 5 s", segundos: 65 }),
  ev(5, { tipo: "archivo", que: "archivo nuevo en Descargas: informe.pdf (1,2 MB, PDF)", carpeta: "Descargas", nombre: "informe.pdf" }),
];
escribirBitacora(BASE);

const m = await import("../servidor/maquina.ts");

test("bloque [máquina]: Nexo recibe lo nuevo una vez; los demás, nada de lo que hace la persona (criterios 12 y 19)", () => {
  const b = m.bloque("nexo", "claude", ahora);
  assert.match(b, /^\[máquina\] Desde tu último turno \(últimas 12 h\): /);
  assert.match(b, /instalado a mano: hello/);
  assert.match(b, /prueba vigia ×50/);
  assert.match(b, /se cerró solo: SIGSEGV/);
  assert.match(b, /estuvo suspendida 1 min/);
  assert.match(b, /1 archivo nuevo en Descargas/);
  assert.match(b, /Detalle: que_paso\.$/);
  assert.doesNotMatch(b, /mousepad|arrancó el vigía/, "lo silencioso (apps, el propio vigía) no va al bloque");
  assert.ok(b.length <= 600 && b.split("\n").length <= 6);
  m.confirmarMarca("nexo");
  assert.equal(m.bloque("nexo", "claude", ahora + 1000), "", "lo ya dado no se repite");
  assert.equal(m.bloque("investigador", "claude", ahora), "", "otro agente: nada");
  // Sin confirmar (el motor no llegó a recibirlo), la próxima vez va de nuevo.
  writeFileSync(join(dir, `${dia(ahora)}.jsonl`), JSON.stringify({ t: ahora + 2000, tipo: "servicio", que: "prueba.service falló (exit-code)", grav: "novedad" }) + "\n", { flag: "a" });
  assert.match(m.bloque("nexo", "local", ahora + 3000), /prueba\.service falló/);
  assert.match(m.bloque("nexo", "local", ahora + 4000), /prueba\.service falló/);
});

test("bloque: con mucho para contar van primero los avisos y lo más nuevo, y los errores sueltos se cuentan", () => {
  const d2 = join(raiz, "estado", "maquina-mucho");
  mkdirSync(d2, { recursive: true });
  const evs = [
    ...Array.from({ length: 30 }, (_, i) => ({ t: ahora - (300 - i) * 60_000, tipo: "error", que: `sudo: a password is required (${i})`, grav: "novedad" })),
    { t: ahora - 200 * 60_000, tipo: "memoria", que: "falta de memoria: el sistema cerró firefox", grav: "aviso" },
    { t: ahora - 2 * 60_000, tipo: "instalacion", que: "instalado a mano: hello (nix profile)", grav: "novedad" },
  ];
  writeFileSync(join(d2, `${dia(ahora)}.jsonl`), evs.map((e) => JSON.stringify(e)).join("\n") + "\n");
  const b = m.bloque("otro-coordinador", "claude", ahora, d2);
  assert.equal(b, "", "sin ser el coordinador, nada");
  writeFileSync(join(eco, "compartido", "capacidades-asignadas.json"), JSON.stringify({ version: 1, coordinador: "otro-coordinador", capacidades: {}, agentes: {} }));
  try {
    const c = m.bloque("otro-coordinador", "local", ahora, d2);
    assert.ok(c.length <= 300, c);
    assert.match(c, /falta de memoria: el sistema cerró firefox/, "el aviso entra siempre");
    assert.match(c, /instalado a mano: hello/, "lo más nuevo entra aunque haya muchos errores antes");
    assert.match(c, /30 errores en el registro del sistema; el último: sudo: a password is required \(29\)/);
    assert.ok(c.indexOf("falta de memoria") < c.indexOf("hello"), "en orden de hora");
  } finally { rmSync(join(eco, "compartido", "capacidades-asignadas.json")); }
});

test("bloque: 'Ahora' con los problemas abiertos cuando cambian; el Local con tope de 300; otro agente, solo lo que lo afecta", () => {
  const abiertos = { "disco:/": { clave: "disco:/", tipo: "disco", que: "disco / al 91 %", grav: "aviso", primera: ahora - 3_600_000, ultima: ahora, veces: 1 },
    "cierre:firefox": { clave: "cierre:firefox", tipo: "cierre", que: "Firefox se cerró solo 2 veces en 10 minutos", grav: "novedad", primera: ahora - 60_000, ultima: ahora, veces: 2 } };
  writeFileSync(join(dir, "pendientes.json"), JSON.stringify({ version: 1, abiertos }));
  try {
  // Cerca de la medianoche la hora va con "ayer" (y el check corre en UTC): la prueba no depende de la hora del día.
  const etiqueta = (t: number) => `${new Date(t).toDateString() === new Date(ahora).toDateString() ? "" : "ayer "}${new Date(t).toTimeString().slice(0, 5)}`;
  const b = m.bloque("nexo", "local", ahora + 5000);
  assert.match(b, /^\[máquina\] Ahora: disco \/ al 91 % \(desde (ayer )?\d\d:\d\d\); Firefox se cerró solo 2 veces/);
  assert.ok(b.length <= 300, `el Local recibe menos: ${b.length}`);
  assert.doesNotMatch(b, /que_paso/, "el Local no tiene que_paso");
  m.confirmarMarca("nexo");
  assert.equal(m.bloque("nexo", "local", ahora + 6000), "", "los mismos problemas abiertos no se repiten");
  const otro = m.bloque("investigador", "claude", ahora + 6000);
  assert.equal(otro, `[estado del equipo] disco / al 91 % (desde ${etiqueta(ahora - 3_600_000)}).`);
  assert.doesNotMatch(otro, /\[máquina\]|Firefox/);
  m.confirmarMarca("investigador");
  assert.equal(m.bloque("investigador", "claude", ahora + 7000), "");
  } finally { rmSync(join(dir, "pendientes.json"), { force: true }); }
});

test("que_paso: línea de tiempo con horas, filtros y lo que hizo NexOS (criterio 13)", () => {
  escribirBitacora(BASE);
  const r = m.quePaso({ desde: "1h" }, ahora);
  assert.equal(r.ok, true);
  const lineas = r.texto.split("\n");
  assert.match(lineas[0], /^HECHO: lo que pasó en el equipo entre \d\d:\d\d y ahora \(\d+ eventos/);
  const hh = (min: number) => new Date(ahora - min * 60_000).toTimeString().slice(0, 5);
  assert.ok(lineas.includes(`${hh(40)} instalación: instalado a mano: hello (nix profile)`), r.texto);
  assert.ok(lineas.includes(`${hh(45)} app: abrió mousepad`));
  assert.ok(lineas.some((l) => l.startsWith(`${hh(20)} cierre: Calculadora (gnome-calculator) se cerró solo: SIGSEGV; tenía ventana`)));
  assert.ok(!lineas.some((l) => /arrancó el vigía/.test(l)), "lo interno del vigía no estorba");
  const solo = m.quePaso({ desde: "1h", tipo: "instalaciones" }, ahora).texto.split("\n");
  assert.equal(solo.length, 2);
  assert.match(m.quePaso({ desde: "1h", texto: "kingston" }, ahora).texto, /Kingston/);
  assert.match(m.quePaso({ desde: "ayer" }, ahora).texto, /^HECHO: no hay nada anotado/);
  assert.equal(m.momento("ayer", ahora, 0), new Date(new Date(ahora).setHours(0, 0, 0, 0)).getTime() - 86_400_000);
  assert.equal(m.momento("30 min", ahora, 0), ahora - 1_800_000);
  assert.equal(m.momento("la última hora", ahora, 0), ahora - 3_600_000);
});

test("que_paso lee también días comprimidos", () => {
  const ayer = ahora - 86_400_000;
  writeFileSync(join(dir, `${dia(ayer - 86_400_000 * 2)}.jsonl.gz`), gzipSync(JSON.stringify({ t: ayer - 86_400_000 * 2, tipo: "usb", que: "se enchufó un ratón", grav: "novedad" }) + "\n"));
  assert.match(m.quePaso({ desde: "4d" }, ahora).texto, /se enchufó un ratón/);
});

test("por_que: la señal, la hora y la memoria; sin suponer (criterio 14)", () => {
  mkdirSync(join(raiz, "casa", ".local", "share", "nexos"), { recursive: true });
  writeFileSync(join(raiz, "casa", ".local", "share", "nexos", "inventario.json"), JSON.stringify({ apps: [{ id: "org.gnome.Calculator", nombre: "Calculator", nombre_es: "Calculadora", exec: "gnome-calculator" }] }));
  const r = m.quePaso({ por_que: "la calculadora" }, ahora);
  const hora = new Date(ahora - 20 * 60_000).toTimeString().slice(0, 8);
  assert.match(r.texto, new RegExp(`^HECHO: Calculadora \\(gnome-calculator\\) se cerró solo el \\d+-\\w+ a las ${hora}\\.`));
  assert.match(r.texto, /- Señal: SIGSEGV \(violación de segmento/);
  assert.match(r.texto, /- Tenía una ventana abierta\./);
  assert.match(r.texto, /- Memoria libre en ese momento: 15\.230 MB\./);
  assert.match(r.texto, /En ese minuto también: \d\d:\d\d:\d\d se enchufó el disco USB Kingston/);
  // Por el nombre del programa también.
  assert.match(m.quePaso({ por_que: "gnome-calculator" }, ahora).texto, /SIGSEGV/);
  // Lo que no está anotado no se inventa.
  assert.match(m.quePaso({ por_que: "firefox" }, ahora).texto, /^HECHO: no hay ningún cierre ni falla de «firefox» anotado desde el \d{4}-\d\d-\d\d\. Si pasó antes, o con el vigía apagado, no quedó anotado: no lo sé\./);
});

test("que_paso es solo del coordinador: la herramienta y el MCP (criterio 19)", async () => {
  const { herramientas } = await import("../servidor/herramientas.ts");
  const h = herramientas.find((x) => x.nombre === "que_paso")!;
  assert.ok(h.soloCoordinador);
  const conf = async () => false;
  assert.match((await h.ejecutar({ desde: "1h" }, { confirmar: conf, imagenAlModelo: false, agente: "investigador" })).texto, /^NO SE PUDO: lo que pasa en el equipo lo sabe solo el coordinador/);
  assert.match((await h.ejecutar({ desde: "1h" }, { confirmar: conf, imagenAlModelo: false, agente: "nexo" })).texto, /^HECHO: lo que pasó/);
  // El coordinador lo dice el núcleo (capacidades-asignadas.json): si cambia, cambia acá.
  writeFileSync(join(eco, "compartido", "capacidades-asignadas.json"), JSON.stringify({ version: 1, coordinador: "jefa", capacidades: {}, agentes: {} }));
  assert.equal(m.coordinador(), "jefa");
  assert.equal(m.esCoordinador("nexo"), false);
  rmSync(join(eco, "compartido", "capacidades-asignadas.json"));
  const lista = async (agente: string) => {
    const hijo = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", new URL("../servidor/mcp.ts", import.meta.url).pathname], { env: { ...process.env, NEXOS_AGENTE: agente }, stdio: ["pipe", "pipe", "ignore"] });
    let salida = "";
    hijo.stdout.on("data", (d) => { salida += d; });
    hijo.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }) + "\n");
    hijo.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
    hijo.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "que_paso", arguments: { desde: "1h" } } }) + "\n");
    for (let i = 0; i < 100 && salida.split("\n").filter(Boolean).length < 3; i++) await new Promise((ok) => setTimeout(ok, 50));
    hijo.kill();
    const r = salida.split("\n").filter(Boolean).map((l) => JSON.parse(l));
    return { nombres: (r.find((x) => x.id === 2)?.result?.tools ?? []).map((t: { name: string }) => t.name) as string[], llamada: r.find((x) => x.id === 3) };
  };
  const nexo = await lista("nexo");
  assert.ok(nexo.nombres.includes("que_paso") && nexo.nombres.includes("que_hay"));
  assert.match(nexo.llamada.result.content[0].text, /^HECHO: lo que pasó/);
  const inv = await lista("investigador");
  assert.ok(inv.nombres.includes("que_hay"), "las otras herramientas sí");
  assert.ok(!inv.nombres.includes("que_paso"), "que_paso no está entre las del investigador");
  assert.equal(inv.llamada.error?.code, -32602, "y llamarla igual no anda");
});

test("ajustes del núcleo (compartido/vigia-ajustes.json): apagado no da bloque; sin archivo o con uno ajeno, prendido (criterio 16)", () => {
  escribirBitacora(BASE);
  m.olvidarMarcas();
  writeFileSync(ajustesVigia, JSON.stringify({ version: 1, activo: false }));
  assert.equal(m.activo(), false);
  assert.equal(m.bloque("nexo", "claude", ahora + 99_000), "", "apagado: sin bloque");
  assert.match(m.quePaso({ desde: "1h" }, ahora).texto, /El vigía está apagado \(se prende en la app Agentes/);
  rmSync(ajustesVigia);
  assert.equal(m.activo(), true, "de fábrica, sin archivo: prendido");
  writeFileSync(join(raiz, "ajeno.json"), JSON.stringify({ version: 1, activo: false }));
  symlinkSync(join(raiz, "ajeno.json"), ajustesVigia);
  assert.equal(m.activo(), true, "un enlace no es del núcleo");
  rmSync(ajustesVigia);
});

test("[equipo] sale una sola vez: lo da el núcleo en la pista del coordinador (a119913) y el bloque del panel ya no lo arma", () => {
  escribirBitacora([]);
  m.olvidarMarcas();
  writeFileSync(join(eco, "compartido", "equipo-novedades.json"), JSON.stringify({ version: 1, novedades: [
    { t: (ahora - 30 * 60_000) / 1000, agente: "investigador", estado: "termino", texto: "comparar precios de pasajes" },
  ] }));
  assert.doesNotMatch(m.bloque("nexo", "claude", ahora), /\[equipo\]/);
  assert.doesNotMatch(readFileSync(new URL("../servidor/maquina.ts", import.meta.url), "utf8"), /equipo-novedades\.json/);
  // Con el Local, la pista se acorta a 2 punteros, pero el renglón [equipo] queda.
  assert.match(readFileSync(new URL("../servidor/eco.ts", import.meta.url), "utf8"), /const equipo = lineas\.filter\(\(l\) => l\.startsWith\("\[equipo\]"\)\)/);
  rmSync(join(eco, "compartido", "equipo-novedades.json"));
});

test("frenos: un agente no lee, borra ni apaga el vigía sin la persona; la isla no tiene la bitácora, solo el aviso con Ver", async () => {
  const { frenoComando, decidirFreno } = await import("../servidor/control.ts");
  const casa = "/home/usuario";
  for (const c of ["cat /var/lib/nexos/eco/usuario/panel/maquina/2026-12-10.jsonl", "cat ~/.local/state/nexos/maquina/2026-12-10.jsonl",
    "rm -rf $HOME/.local/state/nexos/vigia", "systemctl --user stop nexos-vigia", "echo x > /var/lib/nexos/eco/usuario/compartido/vigia-ajustes.json"])
    assert.ok(frenoComando(c, casa), c);
  assert.equal(frenoComando("journalctl -p 3 -n 5", casa), null, "el registro del sistema se sigue leyendo");
  assert.ok(decidirFreno("Read", { file_path: "/var/lib/nexos/eco/usuario/panel/maquina/pendientes.json" }, casa));
  // La interfaz de la bitácora va en la app Agentes (es de 51): en Ajustes de la isla no hay nada del vigía.
  const html = readFileSync(new URL("../ui/ajustes.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /vigía|vigia|sec-equipo|Borrar lo anotado/);
  const app = readFileSync(new URL("../ui/app.ts", import.meta.url), "utf8");
  const main = readFileSync(new URL("../servidor/main.ts", import.meta.url), "utf8");
  assert.match(app, /if \(d\.ver\) avisarConVer\(texto, d\.ver\)/);
  assert.match(app, /api\("\/api\/agentes", \{ ruta \}\)/);
  assert.match(main, /emitir\(\{ tipo: "aviso_sistema", texto, deOtroPrograma: true, \.\.\.\(ver \? \{ ver \} : \{\}\) \}\)/);
  assert.match(main, /if \(await traerAgentes\(ruta\)\)/);
  assert.match(main, /const panel = join\(RAIZ, "panel"\);[\s\S]{0,200}"app-ir-a\.json\.tmp"/, "con la app abierta, la sección va a <raíz>/panel/app-ir-a.json");
  assert.doesNotMatch(main, /join\(compartido, "app-ir-a/, "compartido/ es del núcleo");
  assert.doesNotMatch(main, /nexos-ajustes\/maquina/);
});

test("el panel: Nexo recibe el bloque y queda en el historial; el segundo pedido no; el investigador nunca (criterios 12 y 19)", async () => {
  escribirBitacora(BASE);
  rmSync(join(dir, "pendientes.json"), { force: true });
  m.olvidarMarcas();
  const pedidos = await import("../servidor/pedidos.ts");
  const { buscarPorId } = await import("../servidor/registro.ts");
  const recibidos: Array<{ agente?: string; texto: string }> = [];
  pedidos.motores.local = { ...pedidos.motores.local, ejecutar: async (x) => { recibidos.push({ agente: x.agente, texto: x.texto }); x.emitir({ tipo: "final", texto: "Hola." }); } };
  const hecho = async (id: string) => {
    for (let i = 0; i < 200; i++) {
      const p = pedidos.recientes(10).find((x) => x.id === id);
      if (p && ["hecho", "error", "parado"].includes(p.estado)) return p;
      await new Promise((ok) => setTimeout(ok, 25));
    }
    throw new Error("el pedido no terminó");
  };
  const p1 = pedidos.encolar("hola", "local", false, undefined, true);
  await hecho(p1.id);
  assert.match(recibidos[0].texto, /\[máquina\] Desde tu último turno[^\n]*instalado a mano: hello[\s\S]*---\nPedido: hola$/);
  // El bloque queda en el pedido (en memoria) y no en el historial guardado (auditoría final, A2).
  assert.match(String(pedidos.recientes(10).find((x) => x.id === p1.id)?.maquina), /instalado a mano: hello/, "se ve en el pedido");
  assert.ok(buscarPorId(p1.id), "el pedido sí queda en el historial");
  assert.equal((buscarPorId(p1.id) as Record<string, unknown>).maquina, undefined, "sin el bloque [máquina] en el historial guardado");
  assert.doesNotMatch(readdirSync(join(process.env.NEXOS_ESTADO!, "audit")).map((f) => readFileSync(join(process.env.NEXOS_ESTADO!, "audit", f), "utf8")).join(""), /hello/);
  const p2 = pedidos.encolar("hola", "local", false, undefined, true);
  await hecho(p2.id);
  assert.doesNotMatch(recibidos[1].texto, /\[máquina\]/, "un segundo hola: sin bloque");
  assert.equal(buscarPorId(p2.id)?.maquina, undefined);
  // Lo nuevo para el investigador (un pedido desde Agentes llega como mensaje de la cola): sin bloque.
  writeFileSync(join(dir, `${dia(ahora)}.jsonl`), JSON.stringify({ t: Date.now(), tipo: "instalacion", que: "instalado a mano: cowsay (nix profile)", grav: "novedad" }) + "\n", { flag: "a" });
  const p3 = pedidos.encolar("dueno → investigador: busca precios de pasajes", "local", false, { agente: "investigador", de: "dueno", idMensaje: 7, instruccion: "Eres el investigador." });
  await hecho(p3.id);
  assert.equal(recibidos[2].agente, "investigador");
  assert.doesNotMatch(recibidos[2].texto, /\[máquina\]|cowsay|hello/);
  // Nexo, en cambio, lo recibe en su próximo turno.
  const p4 = pedidos.encolar("hola", "local", false, undefined, true);
  await hecho(p4.id);
  assert.match(recibidos[3].texto, /instalado a mano: cowsay/);
});

/** Los turnos que el panel mandó al núcleo (eco relevo turno <agente> <motor>, con el JSON por la entrada). */
function turnosAnotados(): Array<{ agente: string; motor: string; d: Record<string, unknown> }> {
  return readFileSync(registroEco, "utf8").split("\n").filter((l) => l.startsWith("relevo turno ")).map((l) => {
    const [args, json] = l.split("\t");
    const [, , agente, motor] = args.split(" ");
    return { agente, motor, d: JSON.parse(json) };
  });
}

test("TODO pedido queda en el hilo del núcleo: directos, con motor, fallas, permisos, Ahora no y cancelados, con canal y estado", async () => {
  const pedidos = await import("../servidor/pedidos.ts");
  const { oir } = await import("../servidor/eventos.ts");
  writeFileSync(registroEco, "");
  type X = Parameters<typeof pedidos.motores.local.ejecutar>[0];
  let hacer: (x: X) => Promise<void> = async (x) => { x.emitir({ tipo: "final", texto: "Listo." }); };
  pedidos.motores.local = { ...pedidos.motores.local, ejecutar: (x) => hacer(x) };
  let contestar = true;
  const dejar = oir((ev) => { if (ev.tipo === "confirmacion") setTimeout(() => pedidos.responderConfirmacion(String(ev.id), contestar), 20); });
  const terminado = async (id: string) => {
    for (let i = 0; i < 400; i++) {
      const p = pedidos.recientes(30).find((x) => x.id === id);
      if (p && ["hecho", "error", "parado"].includes(p.estado)) return p;
      await new Promise((ok) => setTimeout(ok, 15));
    }
    throw new Error(`no terminó ${id}`);
  };
  const N = 2;
  const ids: Record<string, string[]> = { directo: [], hecho: [], fallo: [], permiso_si: [], permiso_no: [], solicitud_no: [], cancelado: [], voz: [], terminal: [], app: [], agente: [] };
  try {
    for (let i = 0; i < N; i++) {
      ids.directo.push((await terminado(pedidos.encolar("¿qué hora es?", "local").id)).id);
      hacer = async (x) => { x.emitir({ tipo: "final", texto: "Hola." }); };
      ids.hecho.push((await terminado(pedidos.encolar("hola", "local", false, undefined, true).id)).id);
      hacer = async (x) => { x.emitir({ tipo: "error", mensaje: "el motor no respondió", causa: "otro" }); };
      ids.fallo.push((await terminado(pedidos.encolar("cuéntame algo", "local", false, undefined, true).id)).id);
      contestar = true;
      hacer = async (x) => { const ok = await x.confirmar("Mandar el correo", "a quien corresponde"); x.emitir({ tipo: "final", texto: ok ? "Lo mandé." : "No lo mandé." }); };
      ids.permiso_si.push((await terminado(pedidos.encolar("manda el correo", "local", false, undefined, true).id)).id);
      contestar = false;
      ids.permiso_no.push((await terminado(pedidos.encolar("manda el otro correo", "local", false, undefined, true).id)).id);
      // La tarjeta de una solicitud del núcleo (C3: instalar por una sola puerta) es del pedido que la pidió.
      hacer = async (x) => { pedidos.vincularSolicitud(`s${i}`); const ok = await pedidos.pedirConfirmacion(`solicitud-s${i}`, "Instalar cowsay", "Lo pidió: nexo."); x.emitir({ tipo: "final", texto: ok ? "Instalé cowsay." : "No instalé cowsay: dijiste que ahora no." }); };
      ids.solicitud_no.push((await terminado(pedidos.encolar("instala cowsay", "local", false, undefined, true).id)).id);
      contestar = true;
      hacer = (x) => new Promise((ok) => { x.señal.addEventListener("abort", () => ok(), { once: true }); setTimeout(() => pedidos.parar(), 30); });
      ids.cancelado.push((await terminado(pedidos.encolar("haz algo largo", "local", false, undefined, true).id)).id);
      hacer = async (x) => { x.emitir({ tipo: "final", texto: "Hola." }); };
      ids.voz.push((await terminado(pedidos.encolar("hola por voz", "local", true, undefined, true).id)).id);
      ids.terminal.push((await terminado(pedidos.encolar("hola de otro programa", "local", false, undefined, true, true).id)).id);
      ids.app.push((await terminado(pedidos.encolar("dueno → investigador: busca algo", "local", false, { agente: "investigador", de: "dueno", idMensaje: 100 + i, instruccion: "Eres el investigador." }).id)).id);
      ids.agente.push((await terminado(pedidos.encolar("nexo → investigador: busca otra cosa", "local", false, { agente: "investigador", de: "nexo", idMensaje: 200 + i, instruccion: "Eres el investigador." }).id)).id);
    }
    const todos = Object.values(ids).flat();
    for (let i = 0; i < 200 && new Set(turnosAnotados().map((t) => t.d.id)).size < todos.length; i++) await new Promise((ok) => setTimeout(ok, 25));
  } finally { dejar(); }
  const t = turnosAnotados();
  const de = (id: string) => t.filter((x) => x.d.id === id);
  const estados = (id: string) => de(id).map((x) => x.d.estado);
  for (const id of ids.directo) {
    assert.deepEqual(estados(id), ["hecho"]);
    assert.equal(de(id)[0].motor, "directo", "sin motor: «directo»");
    assert.match(String(de(id)[0].d.respuesta), /^Son las \d\d:\d\d\./);
  }
  for (const id of ids.hecho) assert.deepEqual(estados(id), ["hecho"]);
  for (const id of ids.fallo) {
    assert.deepEqual(estados(id), ["fallo"]);
    assert.equal(de(id)[0].d.respuesta, "", "sin terminar: respuesta vacía");
    assert.match(String(de(id)[0].d.error), /el motor no respondió/);
  }
  for (const id of ids.permiso_si) assert.deepEqual(estados(id), ["pide_permiso", "hecho"], "otra línea con el mismo id al cambiar de estado");
  for (const id of ids.permiso_no) assert.deepEqual(estados(id), ["pide_permiso", "ahora_no"]);
  for (const id of ids.solicitud_no) assert.deepEqual(estados(id), ["pide_permiso", "ahora_no"], "la tarjeta de la solicitud del núcleo cuenta para su pedido");
  for (const id of ids.cancelado) assert.deepEqual(estados(id), ["cancelado"]);
  for (const k of ["directo", "hecho", "fallo", "permiso_si", "permiso_no", "solicitud_no", "cancelado"]) for (const id of ids[k]) assert.equal(de(id)[0].d.canal, "isla", k);
  for (const id of ids.voz) assert.equal(de(id)[0].d.canal, "voz");
  for (const id of ids.terminal) assert.equal(de(id)[0].d.canal, "terminal");
  for (const id of ids.app) { assert.equal(de(id)[0].d.canal, "app", "un mensaje de la persona desde la app"); assert.equal(de(id)[0].agente, "investigador"); }
  for (const id of ids.agente) assert.equal(de(id)[0].d.canal, "agente", "de agente a agente");
  // Los N de cada tipo, todos: ninguno se pierde.
  for (const [k, lista] of Object.entries(ids)) assert.equal(lista.filter((id) => de(id).length).length, N, k);
  for (const x of t) {
    assert.match(String(x.d.id), /^[A-Za-z0-9._-]{1,64}$/);
    assert.ok(typeof x.d.inicio === "number" && x.d.inicio > 1.7e9 && x.d.inicio < 1e10, "inicio en segundos");
  }
});

test("un turno que el núcleo no anotó se reintenta una vez y, si no, queda dicho en el registro del panel", async () => {
  const { anotarTurno } = await import("../servidor/eco.ts");
  const intentos = join(raiz, "intentos");
  writeFileSync(intentos, "");
  falso("eco", `printf x >> ${intentos}; cat > /dev/null; exit 3`);
  const errores: string[] = [];
  const antes = console.error;
  console.error = (t: string) => { errores.push(String(t)); };
  try {
    anotarTurno("local", { pedido: "hola", respuesta: "Hola." }, "nexo");
    for (let i = 0; i < 200 && !errores.length; i++) await new Promise((ok) => setTimeout(ok, 25));
  } finally { console.error = antes; falso("eco", ECO_FALSO); }
  assert.equal(readFileSync(intentos, "utf8"), "xx", "dos intentos");
  assert.match(errores[0], /el turno de nexo no se pudo anotar \(eco relevo turno: 3 y 3\)/);
});

test("orden directa: «¿por qué se cerró la calculadora?» contesta con la bitácora, sin motor (criterio 14)", async () => {
  escribirBitacora(BASE);
  const pedidos = await import("../servidor/pedidos.ts");
  const p = pedidos.encolar("¿Por qué se cerró la calculadora?", "local");
  let r: { estado?: string; respuesta?: string; pasos?: Array<{ herramienta: string }> } | undefined;
  for (let i = 0; i < 200; i++) { r = pedidos.recientes(10).find((x) => x.id === p.id); if (r?.estado === "hecho") break; await new Promise((ok) => setTimeout(ok, 25)); }
  assert.equal(r?.pasos?.[0]?.herramienta, "que_paso");
  assert.match(String(r?.respuesta), /^Calculadora \(gnome-calculator\) se cerró solo el .* a las \d\d:\d\d:\d\d\.\n- Señal: SIGSEGV/);
  const q = pedidos.encolar("¿Qué pasó en la máquina en la última hora?", "local");
  for (let i = 0; i < 200; i++) { r = pedidos.recientes(10).find((x) => x.id === q.id); if (r?.estado === "hecho") break; await new Promise((ok) => setTimeout(ok, 25)); }
  assert.match(String(r?.respuesta), /instalado a mano: hello/);
  assert.ok(existsSync(join(dir, `${dia(ahora)}.jsonl`)));
  // Lo contestado con la bitácora va marcado al núcleo (A2, a119913): ese turno no entra en el buscador común.
  let turnos: string[] = [];
  for (let i = 0; i < 200; i++) {
    try { turnos = readFileSync(registroEco, "utf8").split("\n").filter((l) => l.startsWith("relevo turno") && /Qué pasó en la máquina|Por qué se cerró la calculadora/.test(l)); } catch { turnos = []; }
    if (turnos.length >= 2) break;
    await new Promise((ok) => setTimeout(ok, 25));
  }
  assert.ok(turnos.length >= 2 && turnos.every((l) => l.includes('"maquina":true')), turnos.join("\n"));
  assert.equal(pedidos.usoLaBitacora({ pasos: [{ herramienta: "mcp__nexos__que_paso" } as never] }), true, "también por el MCP de un motor");
  assert.equal(pedidos.usoLaBitacora({ pasos: [{ herramienta: "abrir_app" } as never] }), false);
});

test("auditoría final, M1: lo que le llega al motor de Nexo, para la app (panel/maquina/al-motor.json, formato de 51)", () => {
  const nube = { tipo: "nube", texto: "Se procesa en la nube de Anthropic", fuera: true };
  const ajustesVigia = join(eco, "compartido", "vigia-ajustes.json");
  m.escribirAlMotor("claude", nube, dir);
  let d = JSON.parse(readFileSync(join(dir, "al-motor.json"), "utf8"));
  assert.deepEqual([d.version, d.motor, d.nube, d.nombres_archivos], [1, "claude", true, true]);
  assert.match(d.texto, /los nombres de los archivos nuevos\) sale del equipo: se procesa en la nube de Anthropic\. La bitácora completa queda en este equipo\./);
  // Con el interruptor de los nombres apagado, el texto lo dice.
  writeFileSync(ajustesVigia, JSON.stringify({ version: 1, activo: true, nombres_archivos: false }));
  m.escribirAlMotor("claude", nube, dir);
  d = JSON.parse(readFileSync(join(dir, "al-motor.json"), "utf8"));
  assert.equal(d.nombres_archivos, false);
  assert.match(d.texto, /sin el nombre/);
  // Con el Local en este equipo, no sale nada.
  m.escribirAlMotor("local", { tipo: "equipo", texto: "Se procesa en este equipo", fuera: false }, dir);
  d = JSON.parse(readFileSync(join(dir, "al-motor.json"), "utf8"));
  assert.deepEqual([d.motor, d.nube], ["local", false]);
  assert.match(d.texto, /no sale de acá/);
  rmSync(ajustesVigia);
  assert.match(readFileSync(new URL("../servidor/main.ts", import.meta.url), "utf8"), /escribirAlMotor\(ajustes\.motor, lugarDelMotor\(ajustes\.motor\)\)/);
});
