// Prueba de punta a punta de C3 completa en la Mac: el núcleo REAL (una copia de la rama del núcleo sacada de git) y el
// panel con sus módulos de verdad (socket de aprobaciones, tarjetas de las solicitudes, órdenes, ejecución, puerta única,
// capacidades.json). Lo único de mentira: nexos-apply (instala en un apps.json y en carpetas de prueba, según el
// catálogo), sudo y systemctl (dicen que el panel es este proceso), Blender (un guion que contesta bien) y la persona
// (contesta la tarjeta con el botón). Sin pantalla ni nix. Tarda unos 2 minutos (el núcleo apagado más de 60 s).
//   NUCLEO_DIR=<carpeta con nucleo/> node --test --test-concurrency=1 flake/panel/pruebas/punta-a-punta-c3.ts
// Sin NUCLEO_DIR no corre (no está en el check del flake).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, rmSync, unlinkSync } from "node:fs";
import { join, dirname } from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";

const NUCLEO = process.env.NUCLEO_DIR;
const AQUI = dirname(fileURLToPath(import.meta.url));
const dormir = (ms: number) => new Promise((r) => setTimeout(r, ms));
const esperar = async (cond: () => boolean, tope = 15_000) => { const t0 = Date.now(); while (Date.now() - t0 < tope) { try { if (cond()) return true; } catch { /* todavía no */ } await dormir(50); } return false; };

if (!NUCLEO) {
  test("punta a punta de C3 (sin NUCLEO_DIR no corre)", { skip: true }, () => {});
} else {
  // ---------- La casa, el sistema y el núcleo de prueba ----------
  const raiz = mkdtempSync("/tmp/c3e-");        // corta: macOS limita la ruta de un socket a 104
  const casa = join(raiz, "casa"), sw = join(raiz, "sw"), bin = join(sw, "bin"), falsos = join(raiz, "falsos"), eco = join(raiz, "eco");
  for (const d of [bin, join(sw, "share", "nexos", "skills"), join(sw, "share", "nexos", "blender"), join(casa, ".agents", "skills"), falsos]) mkdirSync(d, { recursive: true });
  const apps = join(raiz, "apps.json"), pausa = join(raiz, "pausa");
  writeFileSync(apps, "[]\n");
  const sock = join(raiz, "a.sock");
  const llave = `prueba-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
  Object.assign(process.env, {
    HOME: casa, NEXOS_BIN: bin, NEXOS_ESTADO: join(raiz, "estado"), NEXOS_CATALOGO: join(raiz, "capacidades.json"),
    XDG_RUNTIME_DIR: join(raiz, "run"), NEXOS_FLAKE_APPS: apps, NEXOS_APPS_JSON: apps, ECO_RAIZ: eco,
    NEXOS_ECO_BIN: join(NUCLEO, "nucleo", "eco"), PATH: `${falsos}:${process.env.PATH}`,
  });
  const catalogo = JSON.parse(readFileSync(join(AQUI, "..", "..", "catalogo", "capacidades.json"), "utf8"));
  writeFileSync(process.env.NEXOS_CATALOGO!, JSON.stringify(catalogo));
  // systemctl: el panel es este proceso y su unidad viene de la imagen. sudo: solo nexos-apply, que es el de mentira.
  writeFileSync(join(falsos, "systemctl"), `#!/bin/sh\ncase "$*" in *show*nexos-panel*) echo "MainPID=${process.pid}"; echo "FragmentPath=/nix/store/prueba-nexos-panel.service"; echo "DropInPaths=";; esac\nexit 0\n`);
  writeFileSync(join(falsos, "sudo"), `#!/bin/sh\n[ "$1" = "-n" ] && shift\n[ "$1" = "/run/current-system/sw/bin/nexos-apply" ] || exit 1\nshift\nexec python3 ${join(falsos, "nexos-apply.py")} "$@"\n`);
  // nexos-apply de mentira: lo que deja cada paquete sale del catálogo (el binario de la app, el comando del conector, el
  // complemento de Blender, las carpetas de una skill). Con el archivo "pausa", se queda bajando hasta que se borre.
  writeFileSync(join(falsos, "nexos-apply.py"), `import json, os, sys, time
CAT = json.load(open(${JSON.stringify(process.env.NEXOS_CATALOGO)}))["entradas"]
BIN, SW, APPS = ${JSON.stringify(bin)}, ${JSON.stringify(sw)}, ${JSON.stringify(apps)}
a = sys.argv[1:]
if a[:1] == ["--trabajo"]: a = a[2:]
if a == ["ocupado"]: print("libre"); sys.exit(0)
if a[:1] == ["seguir"]: print("ERROR: no hay un trabajo " + a[1]); sys.exit(4)
def archivos(p):
    for e in CAT:
        if e.get("paquete") != p: continue
        if e.get("binario"): yield os.path.join(BIN, e["binario"]), "#!/bin/sh\\necho NEXOS_OK\\n"
        if (e.get("mcp") or {}).get("comando"): yield os.path.join(BIN, os.path.basename(e["mcp"]["comando"])), "#!/bin/sh\\n"
        if e["id"] == "blender-mcp": yield os.path.join(SW, "share", "nexos", "blender", "mcp-%s.zip" % e["version"]), ""
        for c in e.get("carpetas") or []: yield os.path.join(SW, "share", "nexos", "skills", c, "SKILL.md"), "---\\nname: %s\\ndescription: x\\n---\\n" % c
apps = json.load(open(APPS))
gen_f = os.path.join(os.path.dirname(APPS), "gen")
gen = int(open(gen_f).read()) if os.path.exists(gen_f) else 0
cmd, pkgs = a[0], a[1:]
if cmd == "instalar":
    nuevos = [p for p in pkgs if p not in apps]
    if not nuevos: print("LISTO: ya estaba instalado."); sys.exit(0)
    for p in nuevos: print("Paquete encontrado: " + p, flush=True)
    for n in (0, 30, 60, 90):
        print('AVANCE {"etapa": "bajando", "avance": %d}' % n, flush=True); time.sleep(0.6)
        while n == 30 and os.path.exists(${JSON.stringify(pausa)}): time.sleep(0.2)
    print("activating the configuration...", flush=True); print('AVANCE {"etapa": "aplicando"}', flush=True)
    apps += nuevos
    for p in nuevos:
        for f, t in archivos(p):
            os.makedirs(os.path.dirname(f), exist_ok=True); open(f, "w").write(t); os.chmod(f, 0o755)
elif cmd == "quitar":
    falta = [p for p in pkgs if p not in apps]
    if falta: print("ERROR: " + ", ".join(falta) + " no figura en apps.json"); sys.exit(1)
    apps = [x for x in apps if x not in pkgs]
    for p in pkgs:
        for f, _ in archivos(p):
            try: os.unlink(f)
            except OSError: pass
else: print("ERROR: orden desconocida"); sys.exit(2)
gen += 1
open(gen_f, "w").write(str(gen)); json.dump(sorted(apps), open(APPS, "w"))
print("LISTO: %s %s. Generación %d." % ("instalado" if cmd == "instalar" else "quitado", ", ".join(pkgs), 100 + gen))
`);
  for (const f of ["systemctl", "sudo"]) chmodSync(join(falsos, f), 0o755);

  // El núcleo real, en modo NexOS, con el socket del panel de esta prueba. "seguir": vuelve sobre la misma raíz.
  let nucleo: ChildProcess;
  let salidaNucleo = "";
  const arrancarNucleo = async (seguir = false) => {
    salidaNucleo = "";
    nucleo = spawn("python3", [join(AQUI, "nucleo_de_prueba.py"), join(NUCLEO, "nucleo"), eco, llave, ...(seguir ? ["seguir"] : [])], {
      env: { ...process.env, ECO_VERIFICAR_ISLA: "1", ECO_SOCKET_PANEL: sock }, stdio: ["ignore", "pipe", "pipe"],
    });
    nucleo.stdout!.on("data", (b) => { salidaNucleo += String(b); });
    nucleo.stderr!.on("data", (b) => { salidaNucleo += String(b); });
    assert.ok(await esperar(() => salidaNucleo.includes("NUCLEO LISTO") && existsSync(join(eco, "servicio.json"))), salidaNucleo.slice(-2000));
    await dormir(300);
  };
  const apagarNucleo = async () => { nucleo.kill(); await esperar(() => nucleo.exitCode !== null || nucleo.signalCode !== null, 5000); };
  after(() => { try { nucleo.kill(); } catch { /* ya terminó */ } rmSync(raiz, { recursive: true, force: true }); });

  // ---------- El panel, con sus módulos de verdad (lo mismo que conecta main.ts) ----------
  const ap = await import("../servidor/aprobaciones.ts");
  const ord = await import("../servidor/capacidades-ordenes.ts");
  const { ejecutarOrden } = await import("../servidor/ejecutar-ordenes.ts");
  const puerta = await import("../servidor/puerta-nucleo.ts");
  const ecoTs = await import("../servidor/eco.ts");
  const cap = await import("../servidor/capacidades.ts");
  const inv = await import("../servidor/capacidades-inventario.ts");
  const cn = await import("../servidor/capacidades-nucleo.ts");
  const { fuentesCapacidades } = await import("../servidor/asignadas.ts");
  const { instaladorCon } = await import("../servidor/herramientas.ts");
  const { oir, emitir } = await import("../servidor/eventos.ts");
  const pedidos = await import("../servidor/pedidos.ts");
  const { tarjetaDe } = await import("../servidor/tarjeta-solicitud.ts");

  let respuestaIsla: "si" | "no" = "si";
  const tarjetas: Array<{ id: string; titulo: string; detalle: string[]; huella: string; datos?: Record<string, unknown> }> = [];
  const socket = ap.mantenerSocket(sock);
  const solicitudes = ap.vigilarSolicitudes({
    raiz: eco,
    // La tarjeta la escribe el panel con los datos y su inventario (auditoría final, A1), como en main.ts.
    tarjeta: (s) => {
      const caps = new Map(cn.armarCapacidades(inv.inventario(), { esperandoInstalar: [], ...fuentesCapacidades() }).capacidades.map((c) => [c.id, c]));
      return tarjetaDe(s, { capacidad: (id) => caps.get(id), agente: (x) => x });
    },
    mostrar: async (s, t) => { tarjetas.push({ ...s, titulo: t.titulo, detalle: t.detalle }); await dormir(300); return respuestaIsla === "si"; },
    avisarNucleo: (s) => ecoTs.avisarSolicitud(s.id),
  });
  const archivo = cn.mantenerCapacidades({ raiz: eco, oir, leer: () => ({ items: inv.inventario(), esperandoInstalar: [], catalogoFecha: cn.fechaDelCatalogo(), ...fuentesCapacidades() }) });
  let ejecuciones = new ord.Ejecuciones(eco);
  const directo = (ctx: object) => ({ ...ctx, directo: true }) as never;
  const depsOrden = {
    items: () => inv.inventario(), fuentes: fuentesCapacidades,
    conector: (a: { accion: string; nombre: string }, ctx: object) => cap.accionConector(a, directo(ctx), instaladorCon(directo(ctx))),
    quitarVarias: (ids: string[], sueltos: string[], ctx: object) => cap.quitarEntradas(ids, instaladorCon(directo(ctx)), "dueño (isla)", sueltos),
    instalarPaquete: (p: string, ctx: object) => instaladorCon(directo(ctx)).app(p),
    skill: async (id: string, acc: "prender" | "apagar") => inv.skillDeOrden(id, acc),
    quitarSkill: async (id: string) => inv.quitarSkillPropia(id),
    permiso: async (id: string, herramienta: string, nivel: "importante" | "siempre" | "apagada") => cap.ponerPermiso(id, herramienta, nivel),
    sinRevisar: puerta.paqueteSinRevisar,
    paqueteInstalado: (id: string) => cap.paquetesFueraDelCatalogo().find((p) => cn.idDePaquete(p) === id),
    marcarAprobo: (ids: string[]) => cap.marcarAprobo(ids, "dueño (isla)"),
  };
  // Lo que pide 51: capacidades.json al día ANTES de "lista". Se mira qué decía el archivo cuando apareció cada "lista".
  const alAnotarLista: Record<string, Array<Record<string, unknown>>> = {};
  const vigilar = (siVerificado: typeof ap.tomarSiVerificado = ap.tomarSiVerificado) => ord.vigilarOrdenes({
    raiz: eco, ejecuciones, siVerificado, ejecutar: (o, h) => ejecutarOrden(o, h, depsOrden as never),
    alTerminar: async () => { await archivo.ahora(); emitir({ tipo: "capacidades" }); },
  });
  let ordenes = vigilar();
  const espiaLista = setInterval(() => {
    try {
      for (const e of ejecuciones.todas()) if (e.estado === "lista" && !alAnotarLista[e.id]) alAnotarLista[e.id] = JSON.parse(readFileSync(join(eco, "panel", "capacidades.json"), "utf8")).capacidades;
    } catch { /* todavía no */ }
  }, 20);
  puerta.activarPuerta({
    pedir: ecoTs.pedirCambioDeCapacidades, estado: ecoTs.estadoSolicitud, ejecucion: (id) => ejecuciones.ver(id),
    escribirCapacidades: () => archivo.ahora(), decision: pedidos.decisionInstalar, anotarDecision: pedidos.anotarDecisionInstalar,
    idsDelArchivo: (ids) => { const { delCatalogo } = cn.resolverIds(inv.inventario(), fuentesCapacidades()); return ids.map((i) => delCatalogo.get(i.toLowerCase()) ?? null); },
  });
  after(() => { clearInterval(espiaLista); socket.parar(); solicitudes.parar(); ordenes.parar(); archivo.parar(); puerta.activarPuerta(null); });

  const ctxTurno = (progreso: string[] = []) => ({ confirmar: async () => false, imagenAlModelo: false, agente: "nexo", progreso: (l: string) => progreso.push(l) }) as never;
  const enApps = () => JSON.parse(readFileSync(apps, "utf8")) as string[];
  const capArchivo = (id: string) => (JSON.parse(readFileSync(join(eco, "panel", "capacidades.json"), "utf8")).capacidades as Array<Record<string, unknown>>).find((c) => c.id === id);
  const ordenesDelNucleo = () => { try { return JSON.parse(readFileSync(join(eco, "compartido", "capacidades-ordenes.json"), "utf8")).ordenes as Array<Record<string, unknown>>; } catch { return []; } };
  const estado = async (id: string) => (await ecoTs.estadoSolicitud(id))?.estado;

  test("el núcleo real arranca en modo NexOS con la llave del dueño de prueba", async () => {
    await arrancarNucleo();
    await archivo.ahora();
    assert.equal(capArchivo("blender-app")?.estado ?? capArchivo("blender")?.estado, "disponible");
  });

  test("un programa entero: instalar Blender (app y conector) en una generación, y capacidades.json al día antes de \"lista\"", async () => {
    respuestaIsla = "si";
    const progreso: string[] = [];
    const r = await cap.pedirAccionPorElNucleo("instalar", cap.porId("blender")!, ctxTurno(progreso));
    assert.equal(r.ok, true, `${r.texto}\n${salidaNucleo.slice(-1500)}`);
    assert.match(r.texto, /^HECHO: se instaló Blender \(generación 101, se puede deshacer\)\.$/);
    assert.deepEqual(enApps(), ["nexos-blender-mcp-1-0-3", "unstable.blender"], "las dos partes, una sola generación");
    const t = tarjetas.at(-1)!;
    assert.match(t.titulo, /Blender/);
    assert.equal((t.datos as { programa: string }).programa, "blender");
    assert.equal(ord.huellaDe("instalar", t.datos!), t.huella, "la huella del núcleo es la del panel");
    assert.ok(progreso.some((l) => /^Instalando Blender: bajando \d+ %$/.test(l)), progreso.join(" | "));
    assert.deepEqual([ejecuciones.ver(t.id)?.estado, ejecuciones.ver(t.id)?.generacion], ["lista", 101]);
    assert.equal(await esperarEstado(t.id, "aplicada"), true);
    const vistoAlListar = alAnotarLista[t.id]!.filter((c) => (c.programa === "blender"));
    assert.ok(vistoAlListar.length >= 2 && vistoAlListar.every((c) => c.instalada_por === "nexos"), `capacidades.json cuando apareció "lista": ${JSON.stringify(vistoAlListar)}`);
    assert.equal(capArchivo("blender-mcp")?.aprobo, "dueño (isla)");
  });

  test("apagar y prender el conector de Blender: sin generación, con su tarjeta", async () => {
    respuestaIsla = "si";
    const ap1 = await cap.pedirAccionPorElNucleo("apagar", cap.porId("blender-mcp")!, ctxTurno());
    assert.equal(ap1.ok, true, ap1.texto);
    assert.match(ap1.texto, /^HECHO: se apagó el conector de Blender\.$/);
    assert.equal(cap.leerEstado().conectores["blender-mcp"].estado, "apagado");
    assert.ok(await esperar(() => capArchivo("blender-mcp")?.estado === "apagada"));
    const pr = await cap.pedirAccionPorElNucleo("prender", cap.porId("blender-mcp")!, ctxTurno());
    assert.equal(pr.ok, true, pr.texto);
    assert.equal(cap.leerEstado().conectores["blender-mcp"].estado, "prendido");
    assert.deepEqual(enApps(), ["nexos-blender-mcp-1-0-3", "unstable.blender"], "prender y apagar no tocan el sistema");
  });

  test("quitar el programa entero: app y conector juntos, en una generación", async () => {
    respuestaIsla = "si";
    const r = await cap.pedirAccionPorElNucleo("quitar", cap.porId("blender")!, ctxTurno());
    assert.equal(r.ok, true, `${r.texto}\n${salidaNucleo.slice(-1500)}`);
    assert.match(r.texto, /^HECHO: se quitó Blender \(generación 102/);
    assert.deepEqual(enApps(), []);
    assert.equal(await esperarEstado(tarjetas.at(-1)!.id, "aplicada"), true);
  });

  test("\"Ahora no\": NO SE PUDO, no se instala nada y la solicitud queda rechazada", async () => {
    respuestaIsla = "no";
    const r = await cap.pedirAccionPorElNucleo("instalar", cap.porId("inkscape")!, ctxTurno());
    assert.equal(r.ok, false);
    assert.match(r.texto, /la persona dijo que ahora no: no se instaló Inkscape/);
    assert.deepEqual(enApps(), []);
    assert.equal(await estado(tarjetas.at(-1)!.id), "rechazada");
  });

  test("una orden que no coincide con lo confirmado (alguien la cambió en el archivo): fallo y nada instalado", async () => {
    respuestaIsla = "si";
    ordenes.parar();
    const pedido = cap.pedirAccionPorElNucleo("instalar", cap.porId("gimp")!, ctxTurno());
    assert.ok(await esperar(() => ordenesDelNucleo().some((o) => o.id === tarjetas.at(-1)?.id && (o.capacidades as string[]).includes("gimp")), 20_000), "la orden del núcleo");
    const f = join(eco, "compartido", "capacidades-ordenes.json");
    const d = JSON.parse(readFileSync(f, "utf8"));
    for (const o of d.ordenes) if (o.id === tarjetas.at(-1)!.id) o.capacidades = ["libreoffice"];
    writeFileSync(f, JSON.stringify(d));
    ordenes = vigilar();
    const r = await pedido;
    assert.equal(r.ok, false);
    assert.equal(r.texto, "NO SE PUDO: la orden no coincide con lo que se confirmó.");
    assert.deepEqual(enApps(), []);
    assert.equal(await esperarEstado(tarjetas.at(-1)!.id, "fallo"), true);
  });

  test("el panel se reinicia entre el sí y la orden: \"el panel se reinició antes de empezar\", sin instalar", async () => {
    respuestaIsla = "si";
    ordenes.parar();
    const pedido = cap.pedirAccionPorElNucleo("instalar", cap.porId("gimp")!, ctxTurno());
    assert.ok(await esperar(() => ordenesDelNucleo().some((o) => o.id === tarjetas.at(-1)?.id && (o.capacidades as string[]).includes("gimp")), 20_000), "la orden del núcleo");
    // El panel nuevo: lo anotado en disco, sin el sí en memoria.
    ejecuciones = new ord.Ejecuciones(eco);
    ordenes = vigilar(() => undefined);
    const r = await pedido;
    assert.equal(r.texto, "NO SE PUDO: el panel se reinició antes de empezar; hay que pedirlo de nuevo.");
    assert.deepEqual(enApps(), []);
    ordenes.parar();
    ordenes = vigilar();
  });

  test("el núcleo se apaga (quieto) durante una instalación: al volver no marca no_empezo, ni con \"instalando\" ni con \"lista\"", { timeout: 180_000 }, async () => {
    respuestaIsla = "si";
    writeFileSync(pausa, "");
    const pedido = cap.pedirAccionPorElNucleo("instalar", cap.porId("gimp")!, ctxTurno());
    assert.ok(await esperar(() => { const t = tarjetas.at(-1); return !!t && ejecuciones.ver(t.id)?.estado === "instalando" && ejecuciones.ver(t.id)?.etapa === "bajando"; }, 20_000), "instalando");
    const id = tarjetas.at(-1)!.id;
    await apagarNucleo();
    await dormir(65_000);                                    // más que los 60 s del núcleo desde la orden
    await arrancarNucleo(true);
    await dormir(5000);                                      // el núcleo lee capacidades-ejecucion.json cada 2 s
    assert.notEqual(await estado(id), "no_empezo", "con \"instalando\"");
    await apagarNucleo();
    unlinkSync(pausa);
    const r = await pedido;                                  // termina con el núcleo apagado: "lista" en el archivo
    assert.equal(r.ok, true, r.texto);
    assert.equal(ejecuciones.ver(id)?.estado, "lista");
    await arrancarNucleo(true);
    assert.equal(await esperarEstado(id, "aplicada"), true, "con \"lista\": aplicada, no no_empezo");
    assert.deepEqual(enApps(), ["gimp"]);
  });

  test("sin el núcleo: NO SE PUDO con \"el sistema de agentes no responde\", sin tarjeta vieja", async () => {
    await apagarNucleo();
    const antes = tarjetas.length;
    const r = await cap.pedirAccionPorElNucleo("instalar", cap.porId("inkscape")!, ctxTurno());
    assert.equal(r.ok, false);
    assert.match(r.texto, /^NO SE PUDO: el sistema de agentes no responde/);
    assert.equal(tarjetas.length, antes);
    assert.deepEqual(enApps(), ["gimp"]);
  });

  async function esperarEstado(id: string, quiero: string, tope = 15_000): Promise<boolean> {
    const t0 = Date.now();
    let ultimo: string | undefined;
    while (Date.now() - t0 < tope) { ultimo = await estado(id); if (ultimo === quiero) return true; await dormir(300); }
    assert.fail(`la solicitud ${id} quedó ${ultimo}, no ${quiero}\n${salidaNucleo.slice(-1500)}`);
  }
}
