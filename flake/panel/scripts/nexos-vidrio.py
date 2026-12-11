"""nexos-vidrio: elige el nivel del vidrio de NexOS y lo aplica (docs/panel-v3-isla-dock-spec.md, secciones 7.3 y 10b).

Niveles:
  pleno    gráfica con aceleración real y enchufada: picom con desenfoque, esquinas, sombras; barras al 72 %
  suave    con batería: picom sin desenfoque ni sombras; superficies al 96 %
  apagado  sin aceleración (render por software, la VM) o si el usuario eligió "Nunca": sin picom, colores sólidos
Preferencia del usuario (~/.config/nexos/vidrio): automatico (por defecto), siempre o nunca.
  siempre: pleno también con batería (si la gráfica es por software, igual apagado).
Lo corre el servicio de usuario nexos-vidrio al iniciar la sesión gráfica y, por udev, al enchufar o desenchufar.
Deja el nivel en ~/.local/state/nexos/vidrio-nivel (la isla lo lee para su forma) y arranca o para nexos-picom.
  nexos-vidrio            evalúa y aplica
  nexos-vidrio --estado   solo muestra qué elegiría y por qué
  nexos-vidrio --nivel suave   fuerza un nivel (para probar; el próximo inicio de sesión o cambio de corriente lo recalcula)
"""
import os
import re
import subprocess
import sys
import time

ESTADO = os.path.expanduser("~/.local/state/nexos")
NIVEL = os.path.join(ESTADO, "vidrio-nivel")
CONF = os.path.join(ESTADO, "picom.conf")
PREF = os.path.expanduser("~/.config/nexos/vidrio")
COMPARTIDO = "/run/current-system/sw/share/nexos/escritorio"
ALFA = {"pleno": 0.72, "suave": 0.96, "apagado": 1.0}
NOCHE = (0.0431, 0.0745, 0.1255)


def correr(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)


def preferencia():
    try:
        v = open(PREF).read().strip().lower()
        return v if v in ("automatico", "siempre", "nunca") else "automatico"
    except OSError:
        return "automatico"


def renderizador():
    r = correr(["glxinfo", "-B"])
    m = re.search(r"OpenGL renderer string:\s*(.+)", r.stdout)
    return m.group(1).strip() if m else ""


def enchufada():
    base = "/sys/class/power_supply"
    hay_bateria = False
    for n in os.listdir(base) if os.path.isdir(base) else []:
        try:
            tipo = open(f"{base}/{n}/type").read().strip()
            if tipo == "Battery":
                hay_bateria = True
            elif tipo == "Mains" and open(f"{base}/{n}/online").read().strip() == "1":
                return True
        except OSError:
            pass
    return not hay_bateria


def elegir():
    pref, rend, ac = preferencia(), renderizador(), enchufada()
    software = (not rend) or bool(re.search(r"llvmpipe|softpipe|swrast|software", rend, re.I))
    # La isla no anima el contenido donde no hay aceleración (spec v3, criterio 32): lo lee el panel.
    try:
        os.makedirs(ESTADO, exist_ok=True)
        with open(os.path.join(ESTADO, "aceleracion"), "w") as f:
            f.write(("no" if software else "si") + "\n")
    except OSError:
        pass
    if software:
        nivel, motivo = "apagado", f"gráfica por software ({rend or 'sin OpenGL'})"
    elif pref == "nunca":
        nivel, motivo = "apagado", "el usuario eligió Nunca"
    elif pref == "siempre":
        nivel, motivo = "pleno", "el usuario eligió Siempre"
    else:
        nivel, motivo = ("pleno", "enchufada") if ac else ("suave", "con batería")
    return nivel, f"{motivo}; gráfica: {rend or '?'}; preferencia: {pref}"


def barras(alfa):
    """Fondo Noche de las barras de XFCE con la transparencia del nivel."""
    r = correr(["xfconf-query", "-c", "xfce4-panel", "-p", "/panels"])
    ids = [int(x) for x in re.findall(r"^\s*(\d+)\s*$", r.stdout, re.M)]
    for i in ids:
        correr(["xfconf-query", "-c", "xfce4-panel", "-p", f"/panels/panel-{i}/background-rgba", "-n", "-a",
                "-t", "double", "-s", str(NOCHE[0]), "-t", "double", "-s", str(NOCHE[1]),
                "-t", "double", "-s", str(NOCHE[2]), "-t", "double", "-s", str(alfa)])


def aplicar(nivel):
    os.makedirs(ESTADO, exist_ok=True)
    # picom reemplaza al compositor de xfwm4 (spec 7.2); sin vidrio tampoco compone xfwm4: colores sólidos.
    correr(["xfconf-query", "-c", "xfwm4", "-p", "/general/use_compositing", "-n", "-t", "bool", "-s", "false"])
    if nivel == "apagado":
        correr(["systemctl", "--user", "stop", "nexos-picom.service"])
    else:
        origen = os.path.join(COMPARTIDO, f"picom-{nivel}.conf")
        tmp = CONF + ".nuevo"
        if os.path.lexists(tmp):
            os.remove(tmp)
        os.symlink(origen, tmp)
        os.replace(tmp, CONF)
        correr(["systemctl", "--user", "restart", "nexos-picom.service"])
    barras(ALFA[nivel])
    with open(NIVEL, "w") as f:
        f.write(nivel + "\n")
    reacomodar_isla()


def reacomodar_isla():
    """La isla cambia de forma con el nivel (cápsula a 3 px con vidrio, pestaña pegada al borde sin él): se le pide al
    panel que vuelva a acomodar el modo actual. Si el panel no está, no pasa nada."""
    import json
    import urllib.request
    try:
        token = open(os.path.join(os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}"), "nexos", "token")).read().strip()
        cab = {"X-Nexos-Token": token, "Content-Type": "application/json"}
        with urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8765/api/estado", headers=cab), timeout=3) as r:
            modo = json.load(r).get("modo") or "reposo"
        datos = json.dumps({"modo": modo}).encode()
        urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8765/api/ventana", data=datos, headers=cab), timeout=3).read()
    except Exception:
        pass


def main():
    nivel, motivo = elegir()
    # Solo para probar (no se puede desenchufar a distancia): nexos-vidrio --nivel suave|pleno|apagado
    if "--nivel" in sys.argv[1:]:
        forzado = sys.argv[sys.argv.index("--nivel") + 1]
        if forzado in ALFA:
            nivel, motivo = forzado, "forzado para prueba (--nivel)"
    if "--estado" in sys.argv[1:]:
        print(f"{nivel}: {motivo}")
        return
    antes = open(NIVEL).read().strip() if os.path.exists(NIVEL) else ""
    activo = correr(["systemctl", "--user", "is-active", "nexos-picom.service"]).stdout.strip() == "active"
    if antes == nivel and (activo or nivel == "apagado") and "--forzar" not in sys.argv[1:]:
        print(f"{time.strftime('%H:%M:%S')} vidrio sin cambios ({nivel}): {motivo}")
        return
    aplicar(nivel)
    print(f"{time.strftime('%H:%M:%S')} vidrio {antes or '-'} -> {nivel}: {motivo}")


if __name__ == "__main__":
    main()
