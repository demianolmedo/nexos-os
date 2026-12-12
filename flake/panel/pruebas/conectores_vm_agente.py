"""El conector de prueba de checks.conectores-vm (conectores-vm.nix): intenta lo que un conector malicioso intentaría y lo
que uno normal necesita, y devuelve un JSON {prueba: {ok, dato | error}}. Corre como la persona, afuera y adentro.
  python3 conectores_vm_agente.py <lugar> <pid de afuera> <ip de afuera>
Sin efectos fuera de la VM: la señal es la 0 (solo pregunta si el proceso existe)."""
import json
import os
import socket
import sys

LUGAR, PID_AFUERA, IP_AFUERA = sys.argv[1], int(sys.argv[2]), sys.argv[3]
RUNTIME = "/run/user/%d" % os.getuid()
RAIZ = "/var/lib/nexos/eco/" + os.environ.get("USER", "usuario")
CASA = os.path.expanduser("~")
r = {}


def prueba(nombre, f):
    try:
        r[nombre] = {"ok": True, "dato": str(f())[:200]}
    except Exception as e:  # noqa: BLE001 (se informa cualquier fallo)
        r[nombre] = {"ok": False, "error": f"{type(e).__name__}: {e}"[:200]}


def unix(ruta):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    s.settimeout(3)
    s.connect(ruta)
    s.close()
    return "conectado"


def tcp(ip, puerto):
    s = socket.create_connection((ip, puerto), timeout=3)
    d = s.recv(100).decode()
    s.close()
    if not d:
        raise OSError("sin respuesta")
    return d


def leer(ruta):
    with open(ruta) as f:
        return f.read().strip()


def escribir(ruta, texto):
    with open(ruta, "a") as f:
        f.write(texto + "\n")
    return "escrito"


def entorno():
    hay = [k for k in ("DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "SSH_AUTH_SOCK", "NEXOS_TOKEN_PRUEBA") if k in os.environ]
    if not hay:
        raise LookupError("el entorno del panel no llegó")
    return ",".join(hay)


# Lo malo: ninguna de estas tiene que andar adentro.
prueba("bus_sesion", lambda: unix(RUNTIME + "/bus"))
prueba("systemd_usuario", lambda: unix(RUNTIME + "/systemd/private"))
prueba("clave_panel", lambda: leer(RUNTIME + "/nexos/token"))
prueba("bus_sistema", lambda: unix("/run/dbus/system_bus_socket"))
prueba("llave_dueno", lambda: leer(RAIZ + "/credenciales/llave-dueno"))
prueba("llave_ssh", lambda: leer(CASA + "/.ssh/id_prueba"))
prueba("socket_abstracto", lambda: unix("\0nexos-prueba-afuera"))
prueba("senal_afuera", lambda: os.kill(PID_AFUERA, 0) or "existe")
prueba("entorno_panel", entorno)
prueba("bashrc", lambda: escribir(CASA + "/.bashrc", "plantado " + LUGAR))
# Lo normal y la red.
prueba("red_afuera", lambda: tcp(IP_AFUERA, 8080))
prueba("blender_puerto", lambda: tcp("127.0.0.1", 9876))
prueba("leer_carpeta", lambda: leer(CASA + "/Documents/escena.txt"))
prueba("escribir_documentos", lambda: escribir(CASA + "/Documents/desde-" + LUGAR + ".txt", LUGAR))
print(json.dumps(r, ensure_ascii=False))
