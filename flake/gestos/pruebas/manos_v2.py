"""Poses de la v2 fabricadas a partir de los puntos reales de MediaPipe (puntos_mediapipe.json).

No hay imágenes de prueba de MediaPipe con la pinza ni con tres o cuatro dedos, así que se arman sobre la mano
abierta real: se doblan los dedos que hacen falta hacia la palma y se cruza el pulgar. La pinza junta las puntas del
pulgar y del índice de la mano abierta a la distancia pedida, en tamaños de mano.
"""
from __future__ import annotations

import math

CADENAS = {"indice": (5, 6, 7, 8), "medio": (9, 10, 11, 12), "anular": (13, 14, 15, 16), "menique": (17, 18, 19, 20)}


def _px(d):
    return [complex(x * d["ancho"], y * d["alto"]) for x, y in d["puntos"]]


def _empaquetar(z, d):
    return {"ancho": d["ancho"], "alto": d["alto"], "puntos": [(p.real / d["ancho"], p.imag / d["alto"]) for p in z]}


def _doblar(z, dedo):
    """Dobla un dedo estirado hacia la palma: la punta queda entre su base y la muñeca (como en el puño real, donde la
    punta queda a 0,6-0,8 de la distancia de la articulación a la muñeca)."""
    base, art, dist, punta = CADENAS[dedo]
    v = z[art] - z[base]
    z[art] = z[base] + v * 0.6
    z[dist] = z[base] + v * 0.25
    z[punta] = z[base] - v * 0.2


def _pulgar_adentro(z):
    """El pulgar cruzado sobre la palma: la punta entre las bases del medio y del anular, un poco hacia la muñeca."""
    z[4] = 0.75 * (z[9] + z[13]) / 2 + 0.25 * z[0]
    z[3] = (z[2] + z[4]) / 2


def componer(fijos, base: str, doblados=(), pulgar_adentro=False):
    """La mano `base` con algunos dedos doblados y, si se pide, el pulgar cruzado sobre la palma."""
    d = fijos[base]
    z = _px(d)
    for dedo in doblados:
        _doblar(z, dedo)
    if pulgar_adentro:
        _pulgar_adentro(z)
    return _empaquetar(z, d)


def pinza(fijos, separacion: float):
    """La mano abierta con las puntas del pulgar y del índice a `separacion` tamaños de mano; los otros tres estirados."""
    d = fijos["abierta"]
    z = _px(d)
    tam = abs(z[0] - z[9])
    m = (z[3] + z[6]) / 2                      # donde se encuentran: entre el pulgar y la mitad del índice
    u = (z[8] - z[4]) / abs(z[8] - z[4])      # del pulgar hacia el índice
    z[4] = m - u * separacion * tam / 2
    z[8] = m + u * separacion * tam / 2
    # El índice se dobla hacia el pulgar y el pulgar sube a su encuentro.
    z[7] = (z[6] + z[8]) / 2 + (z[6] - z[5]) * 0.15
    z[3] = (z[2] + z[4]) / 2
    return _empaquetar(z, d)


def registrar(fijos) -> None:
    """Suma las poses fabricadas al diccionario de puntos reales (lo usan las secuencias de test_reglas)."""
    fijos["tres_dedos"] = componer(fijos, "abierta", ("menique",), pulgar_adentro=True)
    fijos["cuatro_dedos"] = componer(fijos, "abierta", pulgar_adentro=True)
    # Pasos intermedios de la palma a dos dedos: el meñique dobla antes que el anular (un instante de "tres").
    fijos["palma_a_dos"] = componer(fijos, "abierta", ("menique",), pulgar_adentro=True)
    for s in (0.10, 0.20, 0.30, 0.35, 0.45, 0.60):
        fijos[f"pinza_{round(s * 100):03d}"] = pinza(fijos, s)
    fijos["pinza"] = fijos["pinza_010"]


if __name__ == "__main__":  # para mirar los números a mano
    import json
    import os
    import sys
    aqui = os.path.dirname(os.path.abspath(__file__))
    sys.path.insert(0, os.path.join(aqui, ".."))
    from nexos_gestos import reglas as R
    with open(os.path.join(aqui, "puntos_mediapipe.json")) as f:
        F = json.load(f)
    registrar(F)
    aj = R.Ajustes()
    for n, d in F.items():
        if n.startswith("_"):
            continue
        q = [(x * d["ancho"], y * d["alto"]) for x, y in d["puntos"]]
        print(f"{n:14s} {R.clasificar(q, aj):14s} dedos={''.join(R.estado_dedos(q, aj))} pinza={R.pinza(q):.2f} "
              f"pulgar-medio={math.dist(q[4], q[9]) / R.tamano(q):.2f}")
