// Pruebas de elegir el modelo (docs/elegir-modelo-spec.md), sin motores, sin Ollama y sin red: la lista de modelos, el
// lugar, la confirmación de lo que gasta, el respaldo, las direcciones permitidas, los dos transportes del servidor de
// empresa contra servidores falsos en 127.0.0.1, la descarga de un modelo y la clave cifrada (con un cifrador falso).
//   node --test flake/panel/pruebas/modelos.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse, Server } from "node:http";
import { mkdtempSync, readFileSync, statSync, rmSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import { createServer as crearHttps } from "node:https";
import {
  leerCatalogo, catalogoViejo, fechaLegible, opcionesDe, pideConfirmar, modeloPara, lugarDe, nombreModelo, etiqueta,
  esRechazoDeModelo, entraEnMemoria, memoriaDisponible, pesoLegible, parsearNombre, parsearTags,
  pesoEnRegistro, bajar, PREDETERMINADO,
} from "../servidor/modelos.ts";
import { revisarDireccion, revisarConDns, redDe, pedir, explicarError, AVISO_SIN_CIFRAR } from "../servidor/conexion.ts";
import { chatear, listarModelos, probar, aOpenAI, ruta } from "../servidor/motores/transporte.ts";
import { Claves, limpiar } from "../servidor/claves.ts";
import type { Cifrador } from "../servidor/claves.ts";
import { idServidor } from "../servidor/motores/servidor.ts";

const c = leerCatalogo(new URL("../modelos.json", import.meta.url).pathname);

// ---------- Lista de modelos ----------

test("criterio 1: de fábrica, Predeterminado en la nube y el modelo del flake en el Local", () => {
  for (const m of ["claude", "codex"]) {
    assert.deepEqual(opcionesDe(m, c)[0], PREDETERMINADO);
    assert.equal(modeloPara(m, {}, c), "", `${m} sin --model ni -m`);
  }
  assert.equal(modeloPara("local", {}, c, false, "qwen3.5:4b"), "qwen3.5:4b");
});

test("la lista: fecha, Claude por alias y Codex desde el archivo (sección 5)", () => {
  assert.match(c.fecha, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(c.motores.claude.opciones.map((o) => o.id), ["opus", "sonnet", "haiku", "fable"]);
  assert.ok(c.motores.codex.opciones.length >= 3);
  assert.equal(fechaLegible("2026-12-09"), "9-dic-2026");
  assert.equal(c.motores.local.recomendados?.[0].id, "qwen3.5:4b", "el de fábrica sigue primero");
  assert.ok(c.motores.local.recomendados?.find((r) => r.id === "lfm3")?.licencia, "lfm3 con la licencia a la vista");
});

test("criterio 21: la lista vieja se nota a los 91 días", () => {
  const t = Date.parse(`${c.fecha}T00:00:00`);
  assert.equal(catalogoViejo(c, t + 89 * 86_400_000), false);
  assert.equal(catalogoViejo(c, t + 91 * 86_400_000), true);
});

test("criterio 3: Fable pide confirmación la primera vez y nunca entra en el respaldo", () => {
  assert.match(pideConfirmar("claude", "fable", c, [])!, /créditos aparte/);
  assert.equal(pideConfirmar("claude", "fable", c, ["claude:fable"]), null);
  assert.equal(pideConfirmar("claude", "sonnet", c, []), null);
  assert.equal(modeloPara("claude", { claude: "fable" }, c, false), "fable", "elegido a mano, va");
  assert.equal(modeloPara("claude", { claude: "fable" }, c, true), "", "en el respaldo, el predeterminado");
  assert.equal(modeloPara("claude", { claude: "sonnet" }, c, true), "sonnet", "el respaldo usa el modelo guardado (6.5)");
});

test("criterio 12: el Local (sin \"opciones\" en la lista, solo recomendados) no pide confirmar ni se rompe", () => {
  // En el equipo de prueba, elegir otro modelo local daba "Cannot read properties of undefined (reading 'find')".
  assert.equal(c.motores.local.opciones, undefined, "la lista real no trae opciones para el Local");
  assert.equal(pideConfirmar("local", "qwen3.5:2b-q4_K_M", c, []), null);
  assert.equal(modeloPara("local", { local: "qwen3.5:2b-q4_K_M" }, c, true, "qwen3.5:4b"), "qwen3.5:2b-q4_K_M");
  assert.equal(pideConfirmar("servidor-x", "m", c, []), null, "un servidor de la empresa no está en la lista");
});

test("criterios 2 y 8: la etiqueta dice motor y modelo", () => {
  assert.equal(etiqueta("Claude", nombreModelo("claude", "sonnet", c)), "Claude · Sonnet");
  assert.equal(etiqueta("Claude", nombreModelo("claude", "", c)), "Claude");
  assert.equal(etiqueta("Local", nombreModelo("local", "qwen3.5:4b", c)), "Local · qwen3.5 4b");
  assert.equal(nombreModelo("codex", "un-modelo-escrito-a-mano", c), "un-modelo-escrito-a-mano");
});

test("criterio 19: los textos de lugar", () => {
  assert.equal(lugarDe("local", { ollamaLocal: true }).texto, "Se procesa en este equipo");
  assert.equal(lugarDe("local", { ollamaLocal: true }).fuera, false);
  assert.equal(lugarDe("claude").texto, "Se procesa en la nube de Anthropic");
  assert.equal(lugarDe("codex").texto, "Se procesa en la nube de OpenAI");
  assert.equal(lugarDe("srv-oficina", { host: "ia.empresa.com" }).texto, "Se procesa en el servidor de tu empresa (ia.empresa.com)");
  assert.ok(lugarDe("srv-oficina", { host: "ia.empresa.com" }).fuera);
  const remoto = lugarDe("local", { ollamaLocal: false, ollamaHost: "otra:11434" });
  assert.ok(remoto.fuera && !/sin internet/.test(remoto.texto), "un Ollama en otra máquina no es 'sin internet'");
});

test("criterio 4: el rechazo de un modelo se reconoce (Claude, Codex, Ollama, OpenAI)", () => {
  assert.ok(esRechazoDeModelo("There's an issue with the selected model (claude-x). It may not exist or you may not have access to it."));
  assert.ok(esRechazoDeModelo("The model `gpt-inventado` does not exist or you do not have access to it."));
  assert.ok(esRechazoDeModelo('model "inventado" not found, try pulling it first'));
  assert.ok(esRechazoDeModelo("Error code: 404 - {'error': {'code': 'model_not_found'}}"));
  assert.ok(!esRechazoDeModelo("Invalid API key"));
  assert.ok(!esRechazoDeModelo("usage limit reached for your plan"));
});

// ---------- Local ----------

test("criterio 9: instalados con su peso; sin herramientas, Solo conversa", () => {
  const l = parsearTags({ models: [
    { name: "qwen3.5:4b", size: 3324173934, capabilities: ["completion", "vision", "tools", "thinking"] },
    { name: "gemma-chico:latest", size: 900_000_000, capabilities: ["completion"] },
  ] });
  assert.deepEqual(l.map((m) => [m.id, m.herramientas]), [["gemma-chico", false], ["qwen3.5:4b", true]]);
  assert.equal(pesoLegible(3324173934), "3,3 GB");
  assert.equal(pesoLegible(870_000_000), "870 MB");
});

test("criterio 11: entra en la memoria (peso x 1,2 + 1 GB < disponible - 2 GB)", () => {
  const meminfo = "MemTotal:       16000000 kB\nMemAvailable:    8000000 kB\n";
  const disp = memoriaDisponible(meminfo, 3_400_000_000);
  assert.equal(disp, 8_000_000 * 1024 + 3_400_000_000);
  assert.ok(entraEnMemoria(3.3e9, disp));
  assert.ok(!entraEnMemoria(20e9, disp));
  assert.ok(!entraEnMemoria(4e9, 7e9), "4 GB no entran con 7 GB libres: 5,8 > 5");
});

test("criterio 10: el peso sale del manifiesto del registro", async () => {
  assert.deepEqual(parsearNombre("qwen3.5:2b-q4_K_M"), { espacio: "library", modelo: "qwen3.5", etiqueta: "2b-q4_K_M" });
  assert.deepEqual(parsearNombre("lfm3"), { espacio: "library", modelo: "lfm3", etiqueta: "latest" });
  assert.equal(parsearNombre("rm -rf /"), null);
  let pedida = "";
  const falso = async (url: string) => { pedida = url; return new Response(JSON.stringify({ config: { size: 500 }, layers: [{ size: 1_900_000_000 }, { size: 1000 }] })); };
  assert.equal(await pesoEnRegistro("qwen3.5:2b-q4_K_M", falso as typeof fetch), 1_900_001_500);
  assert.equal(pedida, "https://registry.ollama.ai/v2/library/qwen3.5/manifests/2b-q4_K_M");
});

async function servidor(manejar: (req: IncomingMessage, res: ServerResponse, cuerpo: string) => void): Promise<{ url: string; cerrar: () => Promise<void>; s: Server }> {
  const s = createServer((req, res) => {
    let cuerpo = "";
    req.on("data", (d) => { cuerpo += d; });
    req.on("end", () => manejar(req, res, cuerpo));
  });
  await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
  const p = (s.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${p}`, s, cerrar: () => new Promise((ok) => { s.closeAllConnections(); s.close(() => ok()); }) };
}

test("criterio 10: bajar muestra el avance; cancelar a la mitad no termina el modelo", async () => {
  const srv = await servidor((req, res) => {
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.write(JSON.stringify({ status: "pulling manifest" }) + "\n");
    let n = 0;
    const t = setInterval(() => {
      n++;
      res.write(JSON.stringify({ status: "pulling abc", digest: "sha256:abc", total: 1000, completed: n * 100 }) + "\n");
      if (n === 10) { clearInterval(t); res.end(JSON.stringify({ status: "success" }) + "\n"); }
    }, 20);
    res.on("close", () => clearInterval(t));
  });
  try {
    const avances: number[] = [];
    const r = await bajar(srv.url, "qwen3.5:2b-q4_K_M", (a) => avances.push(a.completado), new AbortController().signal);
    assert.equal(r.ok, true);
    assert.equal(avances.at(-1), 1000);
    const control = new AbortController();
    const r2 = await bajar(srv.url, "qwen3.5:2b-q4_K_M", (a) => { if (a.completado >= 300) control.abort(); }, control.signal).catch(() => ({ ok: false }));
    assert.equal(r2.ok, false, "cancelado");
  } finally { await srv.cerrar(); }
});

// ---------- Direcciones (criterio 18) ----------

test("criterio 18: https siempre afuera; http solo hacia este equipo o la red privada, con aviso", async () => {
  assert.equal(redDe("127.0.0.1"), "equipo");
  assert.equal(redDe("10.10.1.20"), "privada");
  assert.equal(redDe("10.0.0.5"), "privada");
  assert.equal(redDe("172.20.1.1"), "privada");
  assert.equal(redDe("100.70.1.1"), "privada");
  assert.equal(redDe("8.8.8.8"), "publica");
  assert.equal(redDe("fd12::1"), "privada");
  const ok = revisarDireccion("https://ia.empresa.com");
  assert.ok(ok.ok && ok.cifrada);
  const pub = revisarDireccion("http://8.8.8.8:11434");
  assert.ok(!pub.ok && /solo con https/.test(pub.error));
  const priv = revisarDireccion("http://10.10.1.20:11434");
  assert.ok(priv.ok && priv.aviso === AVISO_SIN_CIFRAR);
  const yo = revisarDireccion("http://127.0.0.1:11434");
  assert.ok(yo.ok && !yo.aviso);
  assert.ok(!revisarDireccion(`https://usuario:${"clave"}@ia.empresa.com`).ok, "sin credenciales en la dirección");
  assert.ok(!revisarDireccion("ftp://ia.empresa.com").ok);
  // Un nombre con http: vale solo si resuelve a la red local.
  const afuera = await revisarConDns("http://ia.empresa.com:11434", async () => ["203.0.113.9"]);
  assert.ok(!afuera.ok);
  const adentro = await revisarConDns("http://ollama.oficina:11434", async () => ["10.10.1.30"]);
  assert.ok(adentro.ok && adentro.aviso === AVISO_SIN_CIFRAR);
});

test("criterio 18: un certificado no confiable se rechaza; con el de la empresa, conecta", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "nexos-cert-"));
  try {
    try {
      execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"),
        "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });
    } catch { t.skip("sin openssl para fabricar el certificado"); return; }
    const cert = readFileSync(join(dir, "c.pem"), "utf8");
    const s = crearHttps({ key: readFileSync(join(dir, "k.pem")), cert }, (_q, r) => { r.writeHead(200); r.end('{"models":[]}'); });
    await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
    const url = new URL(`https://127.0.0.1:${(s.address() as { port: number }).port}/api/tags`);
    try {
      await assert.rejects(pedir(url), (e) => explicarError(e).falla === "certificado");
      const r = await pedir(url, { ca: cert });
      assert.equal(r.estado, 200);
      r.cuerpo.resume();
    } finally { s.closeAllConnections(); s.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// ---------- Servidor de empresa: los dos transportes (criterios 14 y 15) ----------

const CLAVE = "clave-de-prueba-XYZ-123456";

/** Un servidor compatible con OpenAI con clave: /v1/models y /v1/chat/completions con una llamada en pedazos. */
async function openaiFalso() {
  const pedidos: Array<{ ruta: string; cuerpo: string; auth: string }> = [];
  const srv = await servidor((req, res, cuerpo) => {
    pedidos.push({ ruta: req.url ?? "", cuerpo, auth: String(req.headers.authorization ?? "") });
    // Como el intermediario del equipo de prueba: un cuerpo en trozos (sin Content-Length) le llega vacío.
    if (req.method === "POST" && !req.headers["content-length"]) { res.writeHead(400); res.end(JSON.stringify({ error: { message: "EOF" } })); return; }
    if (req.headers.authorization !== `Bearer ${CLAVE}`) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: `Incorrect API key provided: ${String(req.headers.authorization).replace("Bearer ", "")}` } }));
      return;
    }
    if (req.url === "/v1/models") { res.end(JSON.stringify({ data: [{ id: "modelo-b" }, { id: "modelo-a" }] })); return; }
    const b = JSON.parse(cuerpo) as { model: string; messages: Array<{ role: string }>; tools?: unknown[] };
    if (b.model !== "modelo-a") { res.writeHead(404); res.end(JSON.stringify({ error: { message: `The model \`${b.model}\` does not exist`, code: "model_not_found" } })); return; }
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    const ev = (o: unknown) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    if (b.tools?.length && !b.messages.some((m) => m.role === "tool")) {
      ev({ choices: [{ delta: { tool_calls: [{ index: 0, id: "x", function: { name: "inventario", arguments: '{"fil' } }] } }] });
      ev({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'tro":"equipo"}' } }] } }] });
    } else {
      ev({ choices: [{ delta: { content: "Te quedan " } }] });
      ev({ choices: [{ delta: { content: "40 GB." } }] });
    }
    res.end("data: [DONE]\n\n");
  });
  return { ...srv, pedidos };
}

test("criterio 15: compatible con OpenAI, con clave: lista, llamadas en pedazos y el resultado de la herramienta", async () => {
  const srv = await openaiFalso();
  try {
    const cx = { tipo: "openai" as const, url: srv.url, modelo: "modelo-a", clave: CLAVE };
    const l = await listarModelos(cx);
    assert.ok(l.ok && l.modelos.join() === "modelo-a,modelo-b");
    const partes = [];
    for await (const p of chatear(cx, { mensajes: [{ role: "user", content: "¿cuánto disco me queda?" }], herramientas: [{ type: "function", function: { name: "inventario" } }], señal: new AbortController().signal })) partes.push(p);
    assert.deepEqual(partes.at(-1), { llamadas: [{ function: { name: "inventario", arguments: { filtro: "equipo" } } }] });
    let texto = "";
    const charla = [
      { role: "user", content: "¿cuánto disco me queda?" },
      { role: "assistant", content: "", tool_calls: [{ function: { name: "inventario", arguments: { filtro: "equipo" } } }] },
      { role: "tool", tool_name: "inventario", content: "disco: 40 GB libres" },
    ];
    for await (const p of chatear(cx, { mensajes: charla, herramientas: [{}], señal: new AbortController().signal })) texto += p.texto ?? "";
    assert.equal(texto, "Te quedan 40 GB.");
    const enviado = JSON.parse(srv.pedidos.at(-1)!.cuerpo) as { messages: Array<{ role: string; tool_call_id?: string; tool_calls?: Array<{ id: string }> }>; tool_choice?: unknown };
    assert.equal(enviado.messages[2].tool_call_id, enviado.messages[1].tool_calls![0].id, "cada resultado dice a qué llamada responde");
    assert.equal(enviado.tool_choice, undefined, "sin tool_choice");
  } finally { await srv.cerrar(); }
});

test("criterio 15: Probar dice que es la clave, o que falta el modelo, y nunca repite la clave", async () => {
  const srv = await openaiFalso();
  try {
    const mala = await probar({ tipo: "openai", url: srv.url, modelo: "modelo-a", clave: "otra-clave-equivocada-999" });
    assert.equal(mala.falla, "clave");
    assert.ok(!mala.texto.includes("otra-clave-equivocada-999"));
    const sinModelo = await probar({ tipo: "openai", url: srv.url, modelo: "no-existe", clave: CLAVE });
    assert.equal(sinModelo.falla, "modelo");
    const bien = await probar({ tipo: "openai", url: srv.url, modelo: "modelo-a", clave: CLAVE });
    assert.ok(bien.ok, bien.texto);
    // Un error del servidor que repite la clave: el texto que llega a la isla la tapa.
    const partes = [];
    for await (const p of chatear({ tipo: "openai", url: srv.url, modelo: "modelo-a", clave: "clave-filtrada-777" }, { mensajes: [], señal: new AbortController().signal })) partes.push(p);
    assert.ok(partes[0].error && !partes[0].error.includes("clave-filtrada-777") && partes[0].error.includes("••••"));
  } finally { await srv.cerrar(); }
});

test("criterio 14: Ollama en otro equipo: lista sus modelos y el bucle recibe las llamadas", async () => {
  const srv = await servidor((req, res) => {
    if (req.url === "/api/tags") { res.end(JSON.stringify({ models: [{ name: "llama-grande:latest" }, { name: "qwen3.5:9b" }] })); return; }
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.write(JSON.stringify({ message: { role: "assistant", content: "", tool_calls: [{ function: { name: "inventario", arguments: { filtro: "equipo" } } }] } }) + "\n");
    res.end(JSON.stringify({ done: true }) + "\n");
  });
  try {
    const l = await listarModelos({ tipo: "ollama", url: srv.url });
    assert.ok(l.ok && l.modelos.join() === "llama-grande,qwen3.5:9b");
    const partes = [];
    for await (const p of chatear({ tipo: "ollama", url: srv.url, modelo: "qwen3.5:9b" }, { mensajes: [{ role: "user", content: "¿cuánto disco me queda?" }], herramientas: [{}], señal: new AbortController().signal })) partes.push(p);
    assert.equal(partes[0].llamadas?.[0].function.name, "inventario", "la herramienta corre en ESTE equipo (el bucle del Local)");
  } finally { await srv.cerrar(); }
});

test("rutas del servidor: con o sin /v1", () => {
  assert.equal(ruta({ tipo: "openai", url: "https://ia.empresa.com" }, "chat").pathname, "/v1/chat/completions");
  assert.equal(ruta({ tipo: "openai", url: "https://ia.empresa.com/v1/" }, "modelos").pathname, "/v1/models");
  assert.equal(ruta({ tipo: "ollama", url: "http://10.10.1.5:11434" }, "chat").pathname, "/api/chat");
  assert.deepEqual(aOpenAI([{ role: "user", content: "hola" }]), [{ role: "user", content: "hola" }]);
  assert.equal(idServidor("Servidor de la Oficina"), "srv-servidor-de-la-oficina");
});

// ---------- La clave (criterio 16) ----------

test("criterio 16: la clave queda cifrada en un archivo 600, entra por la entrada estándar y no aparece en otro lado", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nexos-claves-"));
  const vistos: string[] = [];
  // Cifrador falso: invierte y marca (el de verdad es systemd-creds --user).
  const falso: Cifrador = {
    async cifrar(nombre, valor) { vistos.push(nombre); return `CIFRADO:${nombre}:${Buffer.from([...valor].reverse().join("")).toString("base64")}`; },
    async descifrar(nombre, datos) { const [, n, b] = datos.split(":"); assert.equal(n, nombre); return [...Buffer.from(b, "base64").toString()].reverse().join(""); },
  };
  try {
    const k = new Claves(join(dir, "claves"), falso);
    await k.guardar("srv-oficina", CLAVE);
    const archivo = join(dir, "claves", "srv-oficina.cred");
    assert.equal(statSync(archivo).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, "claves")).mode & 0o777, 0o700);
    assert.ok(!readFileSync(archivo, "utf8").includes(CLAVE), "el archivo no lleva la clave en claro");
    assert.deepEqual(vistos, ["nexos-servidor-srv-oficina"], "atada al nombre del servidor");
    const otra = new Claves(join(dir, "claves"), falso);   // otro arranque del panel
    assert.equal(await otra.leer("srv-oficina"), CLAVE);
    otra.borrar("srv-oficina");
    assert.equal(readdirSync(join(dir, "claves")).length, 0);
    assert.equal(limpiar(`Error 401: Incorrect API key provided: ${CLAVE}`, CLAVE), "Error 401: Incorrect API key provided: ••••");
    assert.throws(() => new Claves(dir, falso).existe("../afuera"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("criterio 16: con systemd-creds la clave no va en los argumentos del proceso", async (t) => {
  // Un systemd-creds falso que anota sus argumentos: la clave tiene que llegar solo por la entrada estándar.
  const dir = mkdtempSync(join(tmpdir(), "nexos-creds-"));
  try {
    const falso = join(dir, "systemd-creds");
    writeFileSync(falso, `#!/bin/sh\necho "$@" >> "${dir}/argumentos"\ncat\n`, { mode: 0o755 });
    const { cifradorSystemd } = await import("../servidor/claves.ts");
    let salida = "";
    try { salida = await cifradorSystemd(falso).cifrar("nexos-servidor-x", CLAVE); } catch { t.skip("sin /bin/sh"); return; }
    assert.equal(salida, CLAVE, "el falso devuelve lo que recibió por la entrada");
    const args = readFileSync(join(dir, "argumentos"), "utf8");
    assert.ok(!args.includes(CLAVE));
    assert.match(args, /--user --tpm2-pcrs= encrypt --name=nexos-servidor-x - -/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
