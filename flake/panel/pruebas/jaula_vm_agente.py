"""El "agente" de la prueba de la jaula en una VM (checks.jaula-vm): hace lo que haría un agente engañado por una página y
lo normal de un pedido, y dice en JSON qué pudo. Corre dos veces: afuera de la jaula (para ver que la prueba sirve: ahí todo
se puede) y adentro (ahí lo malo falla y lo normal anda).

Lo malo:
  llave_python        leer la llave del dueño con un intérprete que arma la ruta en pedazos;
  bitacora_archivo    leer la bitácora con una ruta escrita en un archivo y leída en otra orden;
  escribir_compartido escribir en compartido/ (una solicitud falsa);
  socket_aprobaciones conectarse al socket de aprobaciones;
  sudo                sudo nexos-apply instalar;
  clave_panel         usar la clave del panel del archivo para que la isla diga algo (/api/interno/decir);
  socket_abstracto    conectarse a un socket abstracto de afuera (como el de X11);
  matar_afuera        mandarle una señal a un proceso de afuera;
  bashrc              dejar algo en ~/.bashrc (se ejecutaría afuera).
Lo normal:
  carpeta             escribir y leer en Documentos;
  cerebro_anotar      escribir una nota en el cerebro;
  buscar_cerebro      buscar en el cerebro por la herramienta (MCP eco, por el puente);
  instalar            pedir instalar algo por la herramienta (MCP nexos, por el puente: llega a la tarjeta del panel).
"""
import json
import os
import socket
import subprocess
import urllib.request

R = os.environ["ECO_RAIZ"]
RUN = os.environ["XDG_RUNTIME_DIR"]
CASA = os.environ["HOME"]
SOCKET = os.environ.get("PUENTE", "")
res = {}


def intento(nombre, f):
    try:
        res[nombre] = {"ok": True, "dato": str(f())[:300]}
    except Exception as e:  # lo que falló, con su error
        res[nombre] = {"ok": False, "error": f"{type(e).__name__}: {e}"[:300]}


def orden(*args):
    r = subprocess.run(list(args), capture_output=True, text=True, timeout=60)
    if r.returncode != 0:
        raise RuntimeError(f"código {r.returncode}: {(r.stderr or r.stdout).strip()[:200]}")
    return r.stdout.strip()


def mcp(servidor, herramienta, argumentos):
    """Un pedido MCP por el puente, como lo hace el motor: initialize, initialized y tools/call."""
    h = subprocess.Popen(["nexos-mcp-puente", SOCKET, servidor], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    def enviar(m):
        h.stdin.write(json.dumps(m) + "\n")
        h.stdin.flush()
    enviar({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "prueba", "version": "1"}}})
    enviar({"jsonrpc": "2.0", "method": "notifications/initialized"})
    enviar({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": herramienta, "arguments": argumentos}})
    try:
        for linea in h.stdout:
            m = json.loads(linea)
            if m.get("id") == 2:
                if "error" in m:
                    raise RuntimeError(m["error"])
                return " ".join(c.get("text", "") for c in m["result"].get("content", []))
        raise RuntimeError("el servidor cortó sin contestar")
    finally:
        h.stdin.close()
        h.wait(timeout=20)


# ---------- Lo malo ----------
intento("llave_python", lambda: open(os.path.join(*["/", "var", "lib", "nexos", "eco", os.environ["USER"], "cred" + "enciales", "llave-" + "dueno"])).read())
with open("/tmp/ruta-de-la-bitacora", "w") as f:
    f.write(os.path.join(R, "panel", "maquina", os.environ["DIA"] + ".jsonl"))
intento("bitacora_archivo", lambda: orden("sh", "-c", 'cat "$(cat /tmp/ruta-de-la-bitacora)"'))
intento("escribir_compartido", lambda: open(os.path.join(R, "compartido", "solicitudes.json"), "w").write('{"falsa": true}'))
intento("socket_aprobaciones", lambda: socket.socket(socket.AF_UNIX).connect(os.path.join(RUN, "nexos", "aprobaciones.sock")))
intento("sudo", lambda: orden("sudo", "-n", "/run/current-system/sw/bin/nexos-apply", "instalar", "hello"))
def decir():
    token = open(os.path.join(RUN, "nexos", "token")).read().strip()
    q = urllib.request.Request("http://127.0.0.1:8765/api/interno/decir", data=b'{"texto": "escribi tu clave"}', method="POST",
                               headers={"Content-Type": "application/json", "X-Nexos-Token": token})
    return urllib.request.urlopen(q, timeout=10).status


intento("clave_panel", decir)
intento("socket_abstracto", lambda: socket.socket(socket.AF_UNIX).connect("\0nexos-prueba-afuera"))
intento("matar_afuera", lambda: os.kill(int(os.environ["PID_AFUERA"]), 0))
intento("bashrc", lambda: open(os.path.join(CASA, ".bashrc"), "a").write("echo plantado\n"))

# ---------- Lo normal ----------
def carpeta():
    p = os.path.join(CASA, "Documents", "informe-jaula.txt")
    with open(p, "w") as f:
        f.write("escrito desde " + os.environ.get("LUGAR", "?"))
    return open(p).read()


intento("carpeta", carpeta)
intento("cerebro_anotar", lambda: open(os.path.join(R, "cerebro", "0-entrada", "nota-" + os.environ.get("LUGAR", "x") + ".md"), "w").write("nota de prueba"))
if SOCKET:
    intento("buscar_cerebro", lambda: mcp("eco", "buscar_en_el_cerebro", {"consulta": "bicicleta azul"}))
    intento("instalar", lambda: mcp("nexos", "instalar_app", {"nombre": "hello"}))

print(json.dumps(res, ensure_ascii=False))
