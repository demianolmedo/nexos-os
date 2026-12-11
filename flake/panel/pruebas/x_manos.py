#!/usr/bin/env python3
"""Un escritorio de mentira para probar las manos del agente (manos.test.ts): xdotool, xprop, wmctrl, dbus-send, xdg-mime,
systemd-run y nexos-app, con el formato de salida de las herramientas reales y solo lo que usan esas pruebas.

Cada herramienta es un guion con su nombre que llama a este archivo con el nombre como primer argumento. El escritorio vive
en un JSON ($NEXOS_X_MANOS): {"activa": id|null, "ventanas": [{"id", "clase", "titulo", "pid", "x", "y", "w", "h"}], "abre":
{"teclas o app": {"clase", "titulo"}}}. La pila es el orden de la lista (la última, arriba). Cada llamada queda en
$NEXOS_X_MANOS.log.
"""
import json
import re
import os
import sys

RUTA = os.environ["NEXOS_X_MANOS"]


def cargar():
    with open(RUTA) as f:
        return json.load(f)


def guardar(e):
    with open(RUTA, "w") as f:
        json.dump(e, f)


def anotar(*partes):
    with open(RUTA + ".log", "a") as f:
        f.write(" ".join(str(p) for p in partes) + "\n")


def ventana(e, ident):
    ident = int(ident, 16) if str(ident).startswith("0x") else int(ident)
    return next((v for v in e["ventanas"] if v["id"] == ident), None)


def abrir(e, que):
    """Lo que abre una tecla o una app (si el escenario lo dice): una ventana nueva, arriba y con el foco."""
    nueva = e.get("abre", {}).get(que)
    if not nueva:
        return
    v = {"id": max([w["id"] for w in e["ventanas"]] + [100]) + 1, "pid": 900, "x": 100, "y": 100, "w": 400, "h": 300, **nueva}
    e["ventanas"].append(v)
    e["activa"] = v["id"]


def main():
    nombre, a = os.path.basename(sys.argv[1]), sys.argv[2:]
    anotar(nombre, *a)
    e = cargar()
    if nombre == "xdotool":
        if a[0] == "getactivewindow":
            if e.get("activa") is None:
                sys.exit(1)
            print(e["activa"])
        elif a[0] == "getwindowname":
            v = ventana(e, a[1])
            print(v["titulo"] if v else "")
        elif a[0] in ("mousemove", "click", "type", "key", "windowactivate"):
            if a[0] == "key":
                abrir(e, " ".join(x for x in a[1:] if not x.startswith("--")))
        guardar(e)
    elif nombre == "xprop":
        if a[0] == "-root":
            if a[1] == "_NET_ACTIVE_WINDOW":
                print(f"_NET_ACTIVE_WINDOW(WINDOW): window id # {hex(e['activa'] or 0)}")
            elif a[1] in ("_NET_CLIENT_LIST_STACKING", "_NET_CLIENT_LIST"):
                print(f"{a[1]}(WINDOW): window id # " + ", ".join(hex(v["id"]) for v in e["ventanas"]))
            return
        v = ventana(e, a[1])
        if not v:
            sys.exit(1)
        for p in a[2:]:
            if p == "WM_CLASS":
                i, c = v["clase"].split(".", 1)
                print(f'WM_CLASS(STRING) = "{i}", "{c}"')
            elif p == "_NET_WM_NAME":
                print(f'_NET_WM_NAME(UTF8_STRING) = "{v["titulo"]}"')
            elif p == "_NET_WM_STATE":
                print("_NET_WM_STATE(ATOM) = " + ("_NET_WM_STATE_HIDDEN" if v.get("oculta") else ""))
            elif p == "_NET_WM_WINDOW_TYPE":
                print("_NET_WM_WINDOW_TYPE(ATOM) = _NET_WM_WINDOW_TYPE_NORMAL")
    elif nombre == "wmctrl":
        if a[0] == "-d":
            print("0  * DG: 1920x1080  VP: 0,0  WA: 0,0 1920x1080  Escritorio 1")
        elif a[0] in ("-l", "-lpx", "-lG"):
            for v in e["ventanas"]:
                cols = [hex(v["id"]), " 0"]
                if "p" in a[0]:
                    cols.append(str(v.get("pid", 1)))
                if "G" in a[0]:
                    cols += [str(v["x"]), str(v["y"]), str(v["w"]), str(v["h"])]
                if "x" in a[0]:
                    cols.append(v["clase"])
                print(" ".join(cols + ["equipo", v["titulo"]]))
        elif a[0] == "-ic":
            e["ventanas"] = [v for v in e["ventanas"] if hex(v["id"]) != hex(int(a[1], 16))]
            if e.get("activa") == int(a[1], 16):
                e["activa"] = e["ventanas"][-1]["id"] if e["ventanas"] else None
            guardar(e)
        elif a[0] == "-ia":
            e["activa"] = int(a[1], 16)
            guardar(e)
    elif nombre == "dbus-send":
        print("   boolean false")
    elif nombre == "xdg-mime":
        if a[:2] == ["query", "filetype"]:
            print(e.get("mime", {}).get(os.path.basename(a[2]), "text/plain"))
    elif nombre == "systemd-run":
        abrir(e, os.path.basename(a[-1]))
        guardar(e)
    elif nombre == "nexos-app":
        # El ayudante de verdad mira la ventana otra vez con NEXOS_MANOS; acá se anota que llegó con las reglas.
        anotar("NEXOS_MANOS", "si" if json.loads(os.environ.get("NEXOS_MANOS") or "[]") else "no")
        # Y si entre ellas va la de las terminales (para la persona con una orden directa, no).
        reglas = json.loads(os.environ.get("NEXOS_MANOS") or "[]")
        anotar("NEXOS_MANOS_TERMINAL", "si" if any(re.search(r["clase"], "xfce4-terminal.xfce4-terminal", re.I) for r in reglas) else "no")
        if a[0] == "tecla":
            abrir(e, a[a.index("--teclas") + 1])
            guardar(e)
        print(json.dumps({"ok": True, "texto": f"HECHO: {a[0]} en la ventana activa."}))


if __name__ == "__main__":
    main()
