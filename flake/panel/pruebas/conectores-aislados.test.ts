// El aislamiento de los conectores (capacidades.ts: comandoAislado, entornoConector, abrirRedLocal; nexos-red-local.py), con
// el mismo encierro de fondo que la jaula de los motores. Hallazgos de la revisión de seguridad del 11-dic (SECURITY.md):
//  1. el conector veía $XDG_RUNTIME_DIR (bus de la sesión, systemd de la persona, la clave interna del panel), el bus del
//     sistema y la raíz del núcleo, y heredaba el entorno del panel;
//  2. "solo_lectura" dejaba toda la casa a la vista (sesiones de motores, llaves SSH) y "local" dejaba toda la red.
// Lo que pasa de verdad dentro de bubblewrap lo prueba checks.conectores-vm (conectores-vm.nix); acá, los argumentos, el
// entorno y los dos relevos de la red local.
//   node --test flake/panel/pruebas/conectores-aislados.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const raiz = mkdtempSync(join(tmpdir(), "nexos-conectores-prueba-"));
const bin = join(raiz, "bin");
mkdirSync(bin, { recursive: true });
for (const p of ["bwrap", "nexos-candado", "nexos-red-local"]) { writeFileSync(join(bin, p), "#!/bin/sh\n"); chmodSync(join(bin, p), 0o755); }
process.env.NEXOS_BIN = bin;
process.env.NEXOS_ESTADO = join(raiz, "estado");
process.env.NEXOS_SIN_ESPIA = "1";
process.env.NEXOS_CATALOGO = fileURLToPath(new URL("../../catalogo/capacidades.json", import.meta.url));

const cap = await import("../servidor/capacidades.ts");

// Una casa con carpetas de la persona, lo que no se tiene que ver (sesión de un motor, llave SSH) y el enlace al núcleo.
const casa = join(raiz, "casa");
for (const d of ["Documents", "Pictures", ".ssh", ".claude"]) mkdirSync(join(casa, d), { recursive: true });
writeFileSync(join(casa, "nota.txt"), "x");
writeFileSync(join(casa, ".ssh", "id_ed25519"), "LLAVE");
const nucleo = join(raiz, "eco", "persona");
mkdirSync(join(nucleo, "credenciales"), { recursive: true });
symlinkSync(nucleo, join(casa, "Cerebro"));
const runtime = join(raiz, "run-user");
mkdirSync(join(runtime, "nexos"), { recursive: true });
const bus = join(raiz, "run-dbus");
mkdirSync(bus);

const entrada = (aislamiento: Record<string, unknown>) => ({ id: "x-mcp", tipo: "conector", nombre: "X", nivel: "fabricante", origen: "pruebas",
  version: "1", mcp: { comando: "/bin/conector", args: ["--a"], env: { PROPIO: "1" } }, aislamiento }) as never;
const opciones = { runtime, raiz: nucleo, busSistema: bus };
/** Los argumentos de bwrap hasta "--" y lo que va después. */
const partes = (args: string[]) => { const i = args.indexOf("--"); return { antes: args.slice(0, i), despues: args.slice(i + 1) }; };
const par = (a: string[], o: string, x: string) => a.some((v, i) => v === o && a[i + 1] === x);
const trio = (a: string[], o: string, x: string, y: string) => a.some((v, i) => v === o && a[i + 1] === x && a[i + 2] === y);

test("hueco 1: sin bus de la sesión, systemd de la persona, clave del panel, bus del sistema ni núcleo; con Landlock", () => {
  for (const red of ["ninguna", "local", "internet"]) {
    const { antes, despues } = partes(cap.comandoAislado(entrada({ casa: "nada", red }), casa, join(bin, "bwrap"), opciones).args);
    assert.ok(par(antes, "--tmpfs", runtime), `${red}: $XDG_RUNTIME_DIR vacío adentro`);
    assert.ok(par(antes, "--tmpfs", bus), `${red}: el bus del sistema tapado`);
    assert.ok(par(antes, "--tmpfs", nucleo), `${red}: la raíz del núcleo no existe adentro`);
    for (const o of ["--unshare-user", "--disable-userns", "--unshare-ipc", "--unshare-pid", "--unshare-uts", "--die-with-parent"]) assert.ok(antes.includes(o), `${red}: ${o}`);
    assert.equal(despues[0], join(bin, "nexos-candado"), `${red}: Landlock antes del conector (sockets abstractos y señales)`);
  }
});

test("hueco 1: el entorno del panel no pasa al conector, solo lo básico y lo que declara el catálogo", () => {
  const panel = { PATH: "/bin", LANG: "es_ES.UTF-8", LC_TIME: "es_BO.UTF-8", DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
    DISPLAY: ":0", XAUTHORITY: join(casa, ".Xauthority"), SSH_AUTH_SOCK: "/run/user/1000/ssh", NEXOS_TOKEN: "secreto", WAYLAND_DISPLAY: "w",
    PULSE_SERVER: "x", XDG_RUNTIME_DIR: "/run/user/1000" };
  const e = cap.entornoConector(panel, { PROPIO: "1" }, casa, runtime);
  assert.deepEqual(Object.keys(e).sort(), ["HOME", "LANG", "LC_TIME", "PATH", "PROPIO", "XDG_RUNTIME_DIR"]);
  assert.equal(e.HOME, casa);
});

test("hueco 2: solo_lectura muestra las carpetas de la persona de solo lectura, sin sesiones, llaves ni el enlace al núcleo vivo", () => {
  const { antes } = partes(cap.comandoAislado(entrada({ casa: "solo_lectura", escribe_en: ["DOCUMENTS"], red: "ninguna" }), casa, join(bin, "bwrap"), opciones).args);
  assert.ok(par(antes, "--tmpfs", casa), "la casa adentro empieza vacía");
  for (const d of ["Documents", "Pictures", "nota.txt"]) assert.ok(par(antes, "--ro-bind", join(casa, d)), `${d} de solo lectura`);
  for (const d of [".ssh", ".claude"]) assert.ok(!antes.some((v) => v.startsWith(join(casa, d))), `${d} no se ve`);
  assert.ok(trio(antes, "--symlink", nucleo, join(casa, "Cerebro")), "el enlace se rehace como enlace (el núcleo, adentro, no existe)");
  // Documentos para escribir, montado después (encima) de su versión de solo lectura.
  const ro = antes.findIndex((v, i) => v === "--ro-bind" && antes[i + 1] === join(casa, "Documents"));
  const rw = antes.findIndex((v, i) => v === "--bind" && antes[i + 1] === join(casa, "Documents"));
  assert.ok(ro >= 0 && rw > ro, "escribe_en encima");
});

test("hueco 2: red local es sin red salvo los puertos declarados, por el relevo; sin puertos o sin carpeta, sin red", () => {
  const blender = entrada({ casa: "solo_lectura", red: "local", puertos: [9876] });
  const conRelevo = cap.comandoAislado(blender, casa, join(bin, "bwrap"), { ...opciones, redLocal: join(raiz, "red") }).args;
  const { antes, despues } = partes(conRelevo);
  assert.ok(antes.includes("--unshare-net"), "sin la red del equipo");
  assert.ok(trio(antes, "--ro-bind", join(raiz, "red"), join(runtime, cap.RED_LOCAL_ADENTRO)), "los sockets del puente adentro");
  assert.deepEqual(despues.slice(0, 5), [join(bin, "nexos-candado"), join(bin, "nexos-red-local"), join(runtime, cap.RED_LOCAL_ADENTRO), "9876", "--"]);
  assert.deepEqual(despues.slice(5), ["/bin/conector", "--a"]);
  for (const [e, o] of [[entrada({ red: "local" }), { ...opciones, redLocal: join(raiz, "red") }], [blender, opciones]] as const) {
    const a = cap.comandoAislado(e, casa, join(bin, "bwrap"), o).args;
    assert.ok(a.includes("--unshare-net") && !a.includes(join(bin, "nexos-red-local")), "sin relevo: sin red");
  }
  const internet = cap.comandoAislado(entrada({ casa: "nada", red: "internet" }), casa, join(bin, "bwrap"), opciones).args;
  assert.ok(!internet.includes("--unshare-net"), "internet sigue con la red");
});

test("el catálogo: Blender declara su único puerto; Firefox, internet sin casa", async () => {
  const blender = cap.porId("blender-mcp")!;
  assert.deepEqual(blender.aislamiento, { casa: "solo_lectura", escribe_en: ["DOCUMENTS"], red: "local", puertos: [9876] });
  assert.equal(blender.mcp!.env!.BLENDER_MCP_PORT, "9876");
  assert.deepEqual(cap.porId("firefox-mcp")!.aislamiento, { casa: "nada", red: "internet" });
});

test("los dos relevos de la red local llevan al puerto de verdad de 127.0.0.1, y nada más", async (t) => {
  // El "Blender" de mentira, afuera, en un puerto libre.
  const blender = net.createServer((s) => { s.on("data", (d) => s.end(`BLENDER:${d}`)); });
  await new Promise<void>((ok) => blender.listen(0, "127.0.0.1", ok));
  const puerto = (blender.address() as net.AddressInfo).port;
  // Una carpeta corta: la ruta de un socket tiene tope (104 o 108 bytes); la de verdad es /run/user/<uid>/nexos/conectores.
  const base = mkdtempSync("/tmp/nxr-");
  t.after(() => { blender.close(); });
  const red = await cap.abrirRedLocal(entrada({ red: "local", puertos: [puerto] }), base);
  assert.ok(red, "el puente abre su carpeta");
  t.after(() => red!.cerrar());
  // Afuera: el socket del puente lleva al puerto.
  const porSocket = await new Promise<string>((ok, mal) => {
    const c = net.connect(join(red!.dir, `${puerto}.sock`), () => c.write("hola"));
    let t = ""; c.on("data", (d) => { t += d; }); c.on("end", () => ok(t)); c.on("error", mal);
  });
  assert.equal(porSocket, "BLENDER:hola");
  // Adentro (acá sin bubblewrap): nexos-red-local escucha en otro puerto libre y lo pasa al socket, y después es el programa.
  const libre = await new Promise<number>((ok) => { const s = net.createServer(); s.listen(0, "127.0.0.1", () => { const p = (s.address() as net.AddressInfo).port; s.close(() => ok(p)); }); });
  // El socket del puente se llama como el puerto de adentro: un enlace al de verdad basta para la prueba.
  symlinkSync(join(red!.dir, `${puerto}.sock`), join(red!.dir, `${libre}.sock`));
  const ayudante = fileURLToPath(new URL("../scripts/nexos-red-local.py", import.meta.url));
  const cliente = `import socket,time\nfor _ in range(50):\n  try:\n    s=socket.create_connection(('127.0.0.1',${libre}),timeout=2);break\n  except OSError: time.sleep(0.1)\ns.sendall(b'adentro');s.shutdown(socket.SHUT_WR)\nprint(s.recv(100).decode())`;
  const salida = await new Promise<string>((ok) => {
    const h = spawn("python3", [ayudante, red!.dir, String(libre), "--", "python3", "-c", cliente], { stdio: ["ignore", "pipe", "pipe"] });
    let t = ""; h.stdout.on("data", (d) => { t += d; }); h.on("close", () => ok(t.trim()));
  });
  assert.equal(salida, "BLENDER:adentro");
  // Sin puertos declarados no hay relevo.
  assert.equal(await cap.abrirRedLocal(entrada({ red: "local" }), base), null);
});
