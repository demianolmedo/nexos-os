"""nexos-agentes: abre la app de agentes de AgentesNexo en el escritorio de NexOS (spec del ecosistema, sección 10g).

Es la misma interfaz de la app, servida por el servicio del núcleo en modo web (pedido 5), en una ventana de Chromium.
- El servicio arranca a pedido (nexos-agentes-servicio) y se apaga solo a los 5 minutos sin uso: 0 procesos en reposo.
- La llave del dueño se genera una vez y queda en la raíz (credenciales/, 700); el núcleo guarda solo su huella. La
  página nunca la ve: se abre con un pase de un solo uso (30 s) que el servicio cambia por una cookie HttpOnly.
- El pase lo pide este lanzador (sin ECO_AGENTE), nunca un agente.

  nexos-agentes [--ruta /equipo]
"""
import json
import os
import pwd
import secrets
import subprocess
import sys
import time

USUARIO = pwd.getpwuid(os.getuid()).pw_name
RAIZ = os.environ.get("ECO_RAIZ", f"/var/lib/nexos/eco/{USUARIO}")
ECO = os.environ.get("NEXOS_ECO_BIN", "/run/current-system/sw/bin/eco")
# La ventana va en el Chromium que ya corre la isla (mismo perfil): en el equipo de prueba suma ~31 MB, contra ~290 MB de
# un Chromium aparte (spec, sección 10g y criterio 34). El panel distingue sus ventanas por la clase.
PERFIL = os.path.expanduser("~/.local/share/nexos/ventana")


def acomodar_ventana():
    """Chromium abre la ventana nueva con el tamaño de la última (la isla, chiquita): la primera vez se agranda y se
    centra; después Chromium recuerda dónde la dejó la persona."""
    for _ in range(50):
        r = subprocess.run(["wmctrl", "-lxG"], capture_output=True, text=True)
        for l in r.stdout.splitlines():
            c = l.split()
            if len(c) > 6 and "__abrir" in c[6]:
                if int(c[4]) < 600:
                    subprocess.run(["wmctrl", "-i", "-r", c[0], "-e", "0,320,90,1280,860"])
                subprocess.run(["wmctrl", "-i", "-a", c[0]])
                return
        time.sleep(0.1)


def eco(*args, entrada=None):
    env = {k: v for k, v in os.environ.items() if k != "ECO_AGENTE"}
    env.update(ECO_RAIZ=RAIZ, ECO_SESIONES="apedido", PYTHONDONTWRITEBYTECODE="1")
    return subprocess.run([ECO, *args], input=entrada, capture_output=True, text=True, env=env, timeout=60)


def asegurar_llave():
    ruta = os.path.join(RAIZ, "credenciales", "llave-dueno")
    if os.path.exists(ruta):
        return
    llave = secrets.token_urlsafe(48)
    r = eco("servicio", "iniciar", "--llave-stdin", entrada=llave)
    if r.returncode != 0:
        raise SystemExit(f"no se pudo guardar la huella de la llave: {r.stderr.strip()[:200]}")
    fd = os.open(ruta, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(llave + "\n")


def servicio_vivo():
    try:
        d = json.load(open(os.path.join(RAIZ, "servicio.json")))
        os.kill(int(d["pid"]), 0)
        return True
    except (OSError, ValueError, KeyError):
        return False


def main():
    ruta = sys.argv[sys.argv.index("--ruta") + 1] if "--ruta" in sys.argv else "/equipo"
    if not os.path.exists(os.path.join(RAIZ, "config.json")):
        subprocess.run(["notify-send", "NexOS", "La memoria común todavía se está armando. Prueba en un minuto."])
        return 1
    asegurar_llave()
    if not servicio_vivo():
        subprocess.run(["systemctl", "--user", "start", "nexos-agentes-servicio.service"])
        for _ in range(100):
            if servicio_vivo():
                break
            time.sleep(0.1)
    for intento in range(3):
        r = eco("servicio", "pase", "--ruta", ruta)
        url = r.stdout.strip()
        if r.returncode == 0 and url.startswith("http://127.0.0.1:"):
            break
        time.sleep(0.5)
    else:
        subprocess.run(["notify-send", "NexOS", "La app de agentes no arrancó. El detalle está en journalctl --user -u nexos-agentes-servicio."])
        return 1
    os.makedirs(PERFIL, exist_ok=True)
    subprocess.Popen(["chromium", f"--user-data-dir={PERFIL}", "--disable-features=Translate", "--no-first-run",
                      "--no-default-browser-check", f"--app={url}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                     start_new_session=True)
    acomodar_ventana()
    return 0


if __name__ == "__main__":
    sys.exit(main())
