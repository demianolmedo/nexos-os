"""nexos-panel-toggle: trae el panel de NexOS al frente con el foco en la caja (atajo Super+Espacio y lanzador).

Con "gestos" (Super+Mayús+G) pausa o sigue los gestos con la cámara. Con "ajustes" (el menú de apps) abre la ventana
Ajustes de NexOS.

Si la ventana no existe, el servidor la abre. Si el servidor no responde, lo arranca.
"""
import json
import os
import subprocess
import sys
import time
import urllib.error
import urllib.request

os.environ["PATH"] = "/run/wrappers/bin:/run/current-system/sw/bin:" + os.environ.get("PATH", "")
RUNTIME = os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
TOKEN = os.path.join(RUNTIME, "nexos", "token")
PUERTO = json.load(open("/etc/nexos/config.json")).get("puerto", 8765)


def pedir(accion):
    with open(TOKEN) as f:
        token = f.read().strip()
    # "pausa-escucha" (Super+Mayús+M): pausa o reanuda la escucha "Hola Nexo"; "gestos" (Super+Mayús+G): pausa o sigue
    # los gestos con la cámara; lo demás mueve la ventana.
    if accion == "pausa-escucha":
        ruta, datos = "/api/escucha/pausa", {}
    elif accion == "gestos":
        ruta, datos = "/api/gestos", {"accion": "pausa"}
    elif accion == "ajustes":
        ruta, datos = "/api/nexos-ajustes/abrir", {}
    else:
        ruta, datos = "/api/ventana", {"accion": accion}
    req = urllib.request.Request(
        f"http://127.0.0.1:{PUERTO}{ruta}", method="POST",
        data=json.dumps(datos).encode(),
        headers={"Content-Type": "application/json", "X-Nexos-Token": token})
    with urllib.request.urlopen(req, timeout=10) as r:
        return json.load(r)


def main():
    accion = sys.argv[1] if len(sys.argv) > 1 else "traer"
    for intento in range(20):
        try:
            print(json.dumps(pedir(accion), ensure_ascii=False))
            return 0
        except urllib.error.HTTPError as e:
            # El panel respondió y dijo que no (por ejemplo, sacar la pausa de la escucha lo hace la persona en la isla):
            # no se reintenta.
            print(e.read().decode("utf-8", "replace"), file=sys.stderr)
            return 1
        except (OSError, ValueError):
            if intento == 0:
                subprocess.run(["systemctl", "--user", "start", "nexos-panel.service"])
            time.sleep(0.5)
    print("El panel no responde: systemctl --user status nexos-panel", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
