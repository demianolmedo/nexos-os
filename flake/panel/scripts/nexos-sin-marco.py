"""nexos-sin-marco <id-de-ventana>: quita el marco de xfwm4 a una ventana (la del panel de NexOS).

Escribe _MOTIF_WM_HINTS con su tipo propio (_MOTIF_WM_HINTS). xprop la escribe como CARDINAL y xfwm4 la ignora:
lo probamos en la VM el 8-dic-2026 (con CARDINAL el marco seguía; con este tipo, _NET_FRAME_EXTENTS pasa a 0).
"""
import ctypes
import sys

LIBX11 = "@libX11@"

if len(sys.argv) != 2:
    sys.exit(__doc__)
x = ctypes.cdll.LoadLibrary(LIBX11)
x.XOpenDisplay.restype = ctypes.c_void_p
x.XOpenDisplay.argtypes = [ctypes.c_char_p]
x.XInternAtom.restype = ctypes.c_ulong
x.XInternAtom.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
x.XChangeProperty.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_ulong, ctypes.c_ulong,
                              ctypes.c_int, ctypes.c_int, ctypes.c_void_p, ctypes.c_int]
x.XFlush.argtypes = [ctypes.c_void_p]
x.XCloseDisplay.argtypes = [ctypes.c_void_p]
pantalla = x.XOpenDisplay(None)
if not pantalla:
    sys.exit("nexos-sin-marco: no hay DISPLAY")
atomo = x.XInternAtom(pantalla, b"_MOTIF_WM_HINTS", 0)
pistas = (ctypes.c_long * 5)(2, 0, 0, 0, 0)  # flags = decoraciones; decoraciones = ninguna
x.XChangeProperty(pantalla, int(sys.argv[1], 0), atomo, atomo, 32, 0, ctypes.cast(pistas, ctypes.c_void_p), 5)
x.XFlush(pantalla)
x.XCloseDisplay(pantalla)
