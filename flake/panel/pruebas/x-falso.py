#!/usr/bin/env python3
"""Un X de mentira para probar el panel sin pantalla: xdotool, wmctrl, xprop, xwininfo, xrandr, systemd-run y xfdesktop.

Cada herramienta es un guion de /bin/sh con su nombre, en una carpeta que va primera en el PATH, que llama a este
archivo con el nombre como primer argumento (lo arma gestos-v2.test.ts; así anda también dentro de Nix). Guarda
las ventanas en un JSON ($NEXOS_X_FALSO) y anota cada llamada en $NEXOS_X_FALSO.log, así las pruebas miran el
resultado igual que con wmctrl -lG. Imita solo lo que usa el panel, con el formato de salida de las herramientas reales.
Una ventana con "mapeada": false existe (xdotool search la encuentra) pero el gestor no la tomó: wmctrl no la lista hasta
que alguien la mapea (xdotool windowmap), como la ventana líder de GDK de Chromium (prueba de la isla, ventana.test.ts).
"""
import json
import os
import re
import sys

RUTA = os.environ["NEXOS_X_FALSO"]


def cargar():
    with open(RUTA) as f:
        return json.load(f)


def guardar(e):
    with open(RUTA, "w") as f:
        json.dump(e, f, indent=1)


def anotar(*partes):
    with open(RUTA + ".log", "a") as f:
        f.write(" ".join(str(p) for p in partes) + "\n")


def ventana(e, ident):
    i = int(ident, 16) if str(ident).startswith("0x") else int(ident)
    for v in e["ventanas"]:
        if v["id"] == i:
            return v
    sys.exit(1)


def bajo_el_puntero(e):
    px, py = e["puntero"]
    for v in reversed(e["ventanas"]):
        if v["x"] <= px < v["x"] + v["w"] and v["y"] <= py < v["y"] + v["h"] and "hidden" not in v["estado"]:
            return v
    return None


def xdotool(a):
    e = cargar()
    i = 0
    guardado = None
    while i < len(a):
        c = a[i]
        if c == "getactivewindow":
            print(e["activa"]); i += 1
        elif c == "get_desktop":
            print(0); i += 1
        elif c == "getdisplaygeometry":
            print(*e["pantalla"]); i += 1
        elif c == "getwindowgeometry":
            v = ventana(e, a[i + 2] if a[i + 1] == "--shell" else a[i + 1])
            print(f"WINDOW={v['id']}\nX={v['x']}\nY={v['y']}\nWIDTH={v['w']}\nHEIGHT={v['h']}\nSCREEN=0")
            i += 3 if a[i + 1] == "--shell" else 2
        elif c == "windowmove":
            v = ventana(e, a[i + 1])
            v["x"], v["y"] = int(a[i + 2]), int(a[i + 3])
            anotar("windowmove", v["id"], v["x"], v["y"]); i += 4
        elif c == "search":
            # xdotool search [--all] [--class] [--classname] [--name] patrón: ids en decimal, mapeadas o no.
            campos, j = set(), i + 1
            while j < len(a) - 1 and a[j].startswith("--"):
                if a[j] in ("--class", "--classname", "--name"):
                    campos.add(a[j][2:])
                j += 1
            patron = re.compile(a[j], re.I)
            for v in e["ventanas"]:
                inst, _, cls = v["clase"].rpartition(".")
                valores = {"class": cls, "classname": inst, "name": v["titulo"]}
                if any(patron.search(valores[k]) for k in (campos or valores)):
                    print(v["id"])
            i = j + 1
        elif c == "windowmap":
            v = ventana(e, a[i + 1])
            v["mapeada"] = True
            anotar("windowmap", v["id"]); i += 2
        elif c == "windowactivate":
            e["activa"] = ventana(e, a[i + 1])["id"]; i += 2
        elif c == "windowminimize":
            ventana(e, a[i + 1])["estado"].append("hidden"); i += 2
        elif c == "getmouselocation":
            w = bajo_el_puntero(e)
            print(f"X={e['puntero'][0]}\nY={e['puntero'][1]}\nSCREEN=0\nWINDOW={w['id'] if w else 0}"); i += 2
        elif c == "mousemove":
            if a[i + 1] == "restore":
                e["puntero"] = guardado or e["puntero"]; i += 2
                anotar("mousemove restore", *e["puntero"])
            elif a[i + 1].lstrip("-").isdigit() and guardado is not None:
                e["puntero"] = [int(a[i + 1]), int(a[i + 2])]; i += 3
                anotar("mousemove vuelve", *e["puntero"])
            elif a[i + 1] == "--window":
                guardado = list(e["puntero"])
                v = ventana(e, a[i + 2])
                e["puntero"] = [v["x"] + int(a[i + 3]), v["y"] + int(a[i + 4])]; i += 5
                anotar("mousemove", *e["puntero"])
            else:
                guardado = list(e["puntero"])
                e["puntero"] = [int(a[i + 1]), int(a[i + 2])]; i += 3
        elif c == "click":
            j, n = i + 1, 1
            while a[j].startswith("--"):
                if a[j] == "--repeat":
                    n = int(a[j + 1])
                j += 2
            boton = a[j]
            w = bajo_el_puntero(e)
            if w is not None:
                w.setdefault("rueda", {}).setdefault(boton, 0)
                w["rueda"][boton] += n
            anotar("click", boton, "x", n, "sobre", w["id"] if w else 0)
            i = j + 1
        else:
            anotar("xdotool desconocido", *a[i:]); sys.exit(1)
    guardar(e)


def wmctrl(a):
    e = cargar()
    if a[:1] == ["-lx"] or a[:1] == ["-lG"]:
        for v in e["ventanas"] + e.get("barras", []):
            if v.get("mapeada") is False:
                continue
            if a[0] == "-lx":
                print(f"0x{v['id']:08x}  {v.get('escritorio', 0)} {v['clase']}  equipo {v['titulo']}")
            else:
                print(f"0x{v['id']:08x}  {v.get('escritorio', 0)} {v['x']} {v['y']} {v['w']} {v['h']} equipo {v['titulo']}")
        return
    if a[0] == "-k":
        e["mostrando_escritorio"] = 1 if a[1] == "on" else 0
        anotar("wmctrl -k", a[1])
    elif a[0] == "-ia":
        e["activa"] = ventana(e, a[1])["id"]
    elif a[0] == "-ic":
        v = ventana(e, a[1])
        e["ventanas"].remove(v)
        anotar("cerrada", v["id"])
    elif a[0] in ("-ir", "-i") :
        args = a[1:] if a[0] == "-ir" else a[2:]
        v = ventana(e, args[0])
        if args[1] == "-e":
            _, x, y, w, h = (int(n) for n in args[2].split(","))
            v.update(x=x, y=y, w=w, h=h)
            anotar("wmctrl -e", v["id"], x, y, w, h)
        elif args[1] == "-b":
            op, *props = args[2].split(",")
            nombres = ["_NET_WM_STATE_" + p.upper() for p in props]
            maxi = "_NET_WM_STATE_MAXIMIZED_VERT" in nombres
            if op == "add":
                if maxi and "_NET_WM_STATE_MAXIMIZED_VERT" not in v["estado"]:
                    v["antes"] = [v["x"], v["y"], v["w"], v["h"]]
                    v["x"], v["y"], v["w"], v["h"] = e["area"]
                v["estado"] = sorted(set(v["estado"]) | set(nombres))
            else:
                if maxi and "_NET_WM_STATE_MAXIMIZED_VERT" in v["estado"] and v.get("antes"):
                    v["x"], v["y"], v["w"], v["h"] = v.pop("antes")
                v["estado"] = [s for s in v["estado"] if s not in nombres]
            anotar("wmctrl -b", v["id"], args[2])
    guardar(e)


def xprop(a):
    e = cargar()
    if a[0] == "-root":
        if a[1] == "_NET_WORKAREA":
            print("_NET_WORKAREA(CARDINAL) = " + ", ".join(str(n) for n in e["area"]))
        elif a[1] == "_NET_SHOWING_DESKTOP":
            print(f"_NET_SHOWING_DESKTOP(CARDINAL) = {e.get('mostrando_escritorio', 0)}")
        return
    v = ventana(e, a[1])
    if a[2] == "_NET_WM_STATE":
        print("_NET_WM_STATE(ATOM) = " + ", ".join(s for s in v["estado"] if s.startswith("_NET")))
    elif a[2] == "_NET_FRAME_EXTENTS":
        print("_NET_FRAME_EXTENTS(CARDINAL) = 0, 0, 0, 0")


def xwininfo(a):
    v = ventana(cargar(), a[1])
    print(f"xwininfo: Window id: 0x{v['id']:x} \"{v['titulo']}\"\n\n  Absolute upper-left X:  {v['x']}\n"
          f"  Absolute upper-left Y:  {v['y']}\n  Relative upper-left X:  0\n  Relative upper-left Y:  0\n"
          f"  Width: {v['w']}\n  Height: {v['h']}")


def main():
    nombre, a = sys.argv[1], sys.argv[2:]
    if nombre == "xwininfo":
        xwininfo(a)
    elif nombre == "xdotool":
        xdotool(a)
    elif nombre == "wmctrl":
        wmctrl(a)
    elif nombre == "xprop":
        xprop(a)
    elif nombre == "xrandr":
        w, h = cargar()["pantalla"]
        print(f"Monitors: 1\n 0: +*PANTALLA-1 {w}/300x{h}/200+0+0  PANTALLA-1")
    elif nombre in ("systemd-run", "xfdesktop", "gtk-launch", "xdg-open", "nexos-sin-marco"):
        anotar(nombre, *a)
    else:
        sys.exit(127)


if __name__ == "__main__":
    # El panel llama varias herramientas a la vez: una sola a la vez toca el estado (como un servidor X, que las ordena).
    import fcntl
    with open(RUTA + ".lock", "w") as candado:
        fcntl.flock(candado, fcntl.LOCK_EX)
        main()
