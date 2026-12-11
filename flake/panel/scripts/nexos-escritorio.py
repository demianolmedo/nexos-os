"""nexos-escritorio: aplica el escritorio de NexOS v3, parte (a) (docs/panel-v3-isla-dock-spec.md, secciones 2 y 6).

- Fondo negro mate #0A0A0A con la marca de AgentesNexo centrada (160 px), sin íconos en el escritorio.
- Barra de arriba de 32 px en dos tramos de 35 %: a la izquierda el menú de aplicaciones; a la derecha bandeja, sonido,
  batería, reloj y sesión. El centro (30 %, 576 px en 1920) queda sin barra ni reserva de espacio: ahí vive la isla de
  NexOS en y=0 (xfwm4 no deja poner ventanas comunes en la zona que reserva una barra, y las barras van en una capa
  por encima de "siempre encima"; prueba en el equipo de prueba, 9-dic). El negro del fondo y el Noche de la barra casi no se
  distinguen, así que se lee como una sola franja.
- Dock abajo, centrado, 56 px, con ocultado inteligente: NexOS, separador, Docklike (fijadas y abiertas), separador
  y papelera. Docklike toma la barrita naranja de /etc/xdg/xfce4/panel/docklike.rc.
- Íconos Papirus oscuro y GTK oscuro; hover acero en las barras (CSS propio importado desde gtk.css).

Corre al iniciar sesión (autostart). Aplica todo UNA vez por versión del diseño (marca en
~/.local/state/nexos/escritorio-version): si la persona cambia algo a mano, se respeta hasta la próxima versión.
  nexos-escritorio            aplica si la versión cambió
  nexos-escritorio --forzar   aplica igual
  nexos-escritorio --dock izquierda|abajo   mueve el dock en vivo y lo recuerda (~/.config/nexos/dock; criterio 14)
Registro: ~/.local/state/nexos/escritorio.log
"""
import os
import re
import shutil
import subprocess
import sys
import time

VERSION = "v3a-3"   # v3a-3: "Agentes" (la app de agentes, sección 10g del ecosistema) fijada en el dock
ESTADO = os.path.expanduser("~/.local/state/nexos")
MARCA = os.path.join(ESTADO, "escritorio-version")
LOG = os.path.join(ESTADO, "escritorio.log")
COMPARTIDO = "/run/current-system/sw/share/nexos/escritorio"
FONDO = os.path.join(COMPARTIDO, "logo-fondo.png")
CSS = os.path.join(COMPARTIDO, "panel.css")
NEGRO = [0.0392, 0.0392, 0.0392, 1.0]          # #0A0A0A
NOCHE = [0.0431, 0.0745, 0.1255, 1.0]          # #0B1320
PREF_DOCK = os.path.expanduser("~/.config/nexos/dock")
# Posiciones de xfce4-panel (SnapPosition de panel-window.c): 10 = abajo al centro, 7 = izquierda al centro.
# mode: 0 horizontal, 1 vertical.
DOCK = {"abajo": {"position": "p=10;x=0;y=0", "mode": 0}, "izquierda": {"position": "p=7;x=0;y=0", "mode": 1}}


def lado_del_dock():
    try:
        lado = open(PREF_DOCK).read().strip()
    except OSError:
        lado = ""
    return lado if lado in DOCK else "abajo"


def log(texto):
    os.makedirs(ESTADO, exist_ok=True)
    with open(LOG, "a") as f:
        f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + texto + "\n")


def correr(cmd, comprobar=False):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        log(f"falló ({r.returncode}): {' '.join(cmd)}: {(r.stderr or r.stdout).strip()[:300]}")
        if comprobar:
            raise SystemExit(1)
    return r


def poner(canal, prop, valor):
    """xfconf-query con el tipo deducido del valor (bool, int sin signo, double, string o lista)."""
    def args(v):
        if isinstance(v, bool):
            return ["-t", "bool", "-s", "true" if v else "false"]
        if isinstance(v, int):
            return ["-t", "uint" if prop_sin_signo(canal, prop) else "int", "-s", str(v)]
        if isinstance(v, float):
            return ["-t", "double", "-s", repr(v)]
        return ["-t", "string", "-s", str(v)]
    cmd = ["xfconf-query", "-c", canal, "-p", prop, "-n"]
    if isinstance(valor, list):
        cmd.append("-a")
        for v in valor:
            cmd += args(v)
    else:
        cmd += args(valor)
    correr(cmd)


def prop_sin_signo(canal, prop):
    # xfce4-panel guarda estos como uint; el resto (xfdesktop, listas de ids) son int.
    return canal == "xfce4-panel" and bool(re.search(r"/(size|length|icon-size|autohide-behavior|background-style|style|mode)$", prop))


def esperar_xfconf(segundos=40):
    for _ in range(segundos * 2):
        if correr(["xfconf-query", "-c", "xfce4-panel", "-l"]).returncode == 0:
            return True
        time.sleep(0.5)
    return False


def monitores():
    r = correr(["xrandr", "--query"])
    nombres = re.findall(r"^(\S+) connected", r.stdout, re.M)
    return nombres or ["eDP-1"]


def fondo():
    try:
        n = int(correr(["xfconf-query", "-c", "xfwm4", "-p", "/general/workspace_count"]).stdout.strip() or 4)
    except ValueError:
        n = 4
    for m in monitores():
        for w in range(max(n, 1)):
            base = f"/backdrop/screen0/monitor{m}/workspace{w}"
            poner("xfce4-desktop", f"{base}/color-style", 0)       # color sólido
            poner("xfce4-desktop", f"{base}/rgba1", NEGRO)
            poner("xfce4-desktop", f"{base}/image-style", 1)       # centrada, sin escalar
            poner("xfce4-desktop", f"{base}/last-image", FONDO)
    poner("xfce4-desktop", "/desktop-icons/style", 0)            # sin íconos en el escritorio
    correr(["xfdesktop", "--reload"])


def lista_de_ventanas():
    """La lista de ventanas de xfdesktop (xfdesktop --windowlist, el atajo "mostrar todas las ventanas" de los gestos,
    spec de gestos 13.5): solo las ventanas del escritorio actual, con su ícono y su título. Sin nombres de escritorios
    ni "agregar o quitar escritorio", que además salían en inglés (probado con xfdesktop 4.20.1 en el equipo de prueba)."""
    for prop, valor in (("show-add-remove-workspaces", False), ("show-workspace-names", False),
                        ("show-all-workspaces", False), ("show-urgent-windows-section", False)):
        poner("xfce4-desktop", f"/windowlist-menu/{prop}", valor)


def barras():
    """Barra de arriba (panel 1) y dock (panel 2). Se reemplaza la configuración entera del canal."""
    panel = {
        "/configver": 2,
        "/panels": [1, 3, 2],
        "/panels/dark-mode": True,
        # Arriba, tramo izquierdo (posición 6 = arriba a la izquierda, panel-window.c de 4.20.5): 35 % del ancho.
        "/panels/panel-1/position": "p=6;x=0;y=0",
        "/panels/panel-1/position-locked": True,
        "/panels/panel-1/size": 32,
        "/panels/panel-1/length": 35,
        "/panels/panel-1/icon-size": 16,
        "/panels/panel-1/background-style": 1,
        "/panels/panel-1/background-rgba": NOCHE,
        "/panels/panel-1/plugin-ids": [1, 2],
        # Arriba, tramo derecho (posición 2 = arriba a la derecha): 35 %; el separador empuja todo a la derecha.
        "/panels/panel-3/position": "p=2;x=0;y=0",
        "/panels/panel-3/position-locked": True,
        "/panels/panel-3/size": 32,
        "/panels/panel-3/length": 35,
        "/panels/panel-3/icon-size": 16,
        "/panels/panel-3/background-style": 1,
        "/panels/panel-3/background-rgba": NOCHE,
        "/panels/panel-3/plugin-ids": [8, 3, 4, 5, 6, 7],
        # Dock: abajo (o a la izquierda si la persona lo eligió), centrado, del largo de su contenido, ocultado inteligente.
        "/panels/panel-2/position": DOCK[lado_del_dock()]["position"],
        "/panels/panel-2/mode": DOCK[lado_del_dock()]["mode"],
        "/panels/panel-2/position-locked": True,
        "/panels/panel-2/size": 56,
        "/panels/panel-2/length": 1,
        "/panels/panel-2/length-adjust": True,
        "/panels/panel-2/icon-size": 36,
        "/panels/panel-2/autohide-behavior": 1,
        "/panels/panel-2/background-style": 1,
        "/panels/panel-2/background-rgba": NOCHE,
        "/panels/panel-2/plugin-ids": [11, 12, 13, 14, 15],
        # Plugins de arriba.
        "/plugins/plugin-1": "applicationsmenu",
        "/plugins/plugin-1/show-button-title": True,
        "/plugins/plugin-1/button-title": "Aplicaciones",
        "/plugins/plugin-2": "separator",
        "/plugins/plugin-2/expand": True,
        "/plugins/plugin-2/style": 0,
        "/plugins/plugin-3": "systray",
        "/plugins/plugin-3/square-icons": True,
        "/plugins/plugin-4": "pulseaudio",
        "/plugins/plugin-5": "power-manager-plugin",
        "/plugins/plugin-6": "clock",
        "/plugins/plugin-7": "actions",
        "/plugins/plugin-8": "separator",
        "/plugins/plugin-8/expand": True,
        "/plugins/plugin-8/style": 0,
        # Dock.
        "/plugins/plugin-11": "launcher",
        "/plugins/plugin-11/items": ["nexos-panel.desktop"],
        "/plugins/plugin-12": "separator",
        "/plugins/plugin-12/style": 0,
        "/plugins/plugin-13": "docklike",
        "/plugins/plugin-14": "separator",
        "/plugins/plugin-14/style": 0,
        "/plugins/plugin-15": "thunar-tpa",
    }
    # Con el panel cerrado se reemplaza el canal entero (sin estados intermedios) y después se vuelve a abrir.
    correr(["xfce4-panel", "--quit"])
    for _ in range(40):
        if correr(["pgrep", "-x", "xfce4-panel"]).returncode != 0:
            break
        time.sleep(0.25)
    correr(["xfconf-query", "-c", "xfce4-panel", "-p", "/", "-r", "-R"])
    for prop, valor in panel.items():
        poner("xfce4-panel", prop, valor)
    # El Docklike nuevo (plugin 13) no tiene archivo propio: toma /etc/xdg/xfce4/panel/docklike.rc.
    viejo = os.path.expanduser("~/.config/xfce4/panel/docklike-13.rc")
    if os.path.exists(viejo):
        os.remove(viejo)
    if correr(["pgrep", "-x", "xfce4-panel"]).returncode == 0:
        correr(["xfce4-panel", "--restart"])        # la sesión ya lo relanzó: que relea todo
    else:
        subprocess.Popen(["xfce4-panel"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)


def apariencia():
    poner("xsettings", "/Net/IconThemeName", "Papirus-Dark")
    poner("xsettings", "/Net/ThemeName", "Adwaita-dark")
    # Hover acero y esquinas en las barras: CSS de NexOS importado desde el gtk.css del usuario (sin pisarlo).
    gtk = os.path.expanduser("~/.config/gtk-3.0/gtk.css")
    os.makedirs(os.path.dirname(gtk), exist_ok=True)
    linea = f'@import url("file://{CSS}");'
    actual = open(gtk).read() if os.path.exists(gtk) else ""
    if linea not in actual:
        with open(gtk, "w") as f:
            f.write(linea + "\n" + actual)


def mover_dock(lado):
    """El ajuste "Dock" de la isla: cambia posición y orientación en vivo (xfce4-panel escucha xfconf) y lo recuerda."""
    if lado not in DOCK:
        raise SystemExit(f"lado: {', '.join(DOCK)}")
    os.makedirs(os.path.dirname(PREF_DOCK), exist_ok=True)
    with open(PREF_DOCK, "w") as f:
        f.write(lado + "\n")
    poner("xfce4-panel", "/panels/panel-2/mode", DOCK[lado]["mode"])
    poner("xfce4-panel", "/panels/panel-2/position", DOCK[lado]["position"])
    log(f"dock: {lado}")


def main():
    if "--dock" in sys.argv[1:]:
        i = sys.argv.index("--dock")
        mover_dock(sys.argv[i + 1] if i + 1 < len(sys.argv) else "")
        return
    forzar = "--forzar" in sys.argv[1:]
    # La lista de ventanas va con su propia marca: así no se vuelven a aplicar las barras ni el fondo (que la persona
    # pudo haber cambiado) solo por esto.
    marca_lista = os.path.join(ESTADO, "lista-ventanas-version")
    if (forzar or not os.path.exists(marca_lista)) and shutil.which("xfconf-query") and esperar_xfconf():
        lista_de_ventanas()
        os.makedirs(ESTADO, exist_ok=True)
        with open(marca_lista, "w") as f:
            f.write("1\n")
        log("lista de ventanas: solo las ventanas")
    previa = open(MARCA).read().strip() if os.path.exists(MARCA) else ""
    if previa == VERSION and not forzar:
        return
    if not shutil.which("xfconf-query") or not esperar_xfconf():
        log("xfconf no responde: no se aplica")
        raise SystemExit(1)
    log(f"aplicando {VERSION} (antes: {previa or 'nada'})")
    apariencia()
    fondo()
    barras()
    os.makedirs(ESTADO, exist_ok=True)
    with open(MARCA, "w") as f:
        f.write(VERSION + "\n")
    log("listo")


if __name__ == "__main__":
    main()
