#!/usr/bin/env python3
"""Una ventana normal de X para las pruebas con pantalla real (criterios 34 a 39 y 42).

  python3 ventana_de_prueba.py [--clase CLASE] [--titulo TITULO] [--x X --y Y --ancho W --alto H]

Escribe {"id": N} al mostrarse y {"boton": B, "x": X, "y": Y} por cada clic que recibe: así se comprueba que un clic
sobre el mini visor llega a la ventana de atrás y que la rueda (botones 4 y 5) llega a la ventana activa.
Sale al cerrarse su entrada estándar o al recibir WM_DELETE_WINDOW.
"""
import argparse
import json
import os
import select
import sys

from Xlib import X, display


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--clase", default="nexos-prueba")
    ap.add_argument("--titulo", default="Prueba de gestos")
    ap.add_argument("--x", type=int, default=300)
    ap.add_argument("--y", type=int, default=200)
    ap.add_argument("--ancho", type=int, default=640)
    ap.add_argument("--alto", type=int, default=400)
    a = ap.parse_args()
    d = display.Display()
    raiz = d.screen().root
    w = raiz.create_window(a.x, a.y, a.ancho, a.alto, 0, d.screen().root_depth, X.InputOutput, X.CopyFromParent,
                           background_pixel=d.screen().white_pixel,
                           event_mask=X.ButtonPressMask | X.StructureNotifyMask | X.ExposureMask)
    w.set_wm_name(a.titulo)
    w.set_wm_class(a.clase, a.clase)
    borrar = d.intern_atom("WM_DELETE_WINDOW")
    w.set_wm_protocols([borrar])
    w.set_wm_normal_hints(flags=(1 << 0) | (1 << 2), x=a.x, y=a.y)
    w.map()
    d.flush()
    avisado = False
    while True:
        while d.pending_events():
            e = d.next_event()
            if e.type == X.MapNotify and not avisado:
                avisado = True
                print(json.dumps({"id": w.id}), flush=True)
            elif e.type == X.ButtonPress:
                print(json.dumps({"boton": e.detail, "x": e.event_x, "y": e.event_y}), flush=True)
            elif e.type == X.ClientMessage and e.data[1][0] == borrar:
                return 0
            elif e.type == X.DestroyNotify:
                return 0
        r, _, _ = select.select([d.fileno(), sys.stdin.fileno()], [], [], 1.0)
        if sys.stdin.fileno() in r and not os.read(sys.stdin.fileno(), 4096):
            return 0


if __name__ == "__main__":
    sys.exit(main())
