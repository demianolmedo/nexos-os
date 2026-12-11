"""Ritmos del motor sin cámara ni modelo: un detector de mentira dice si hay mano y los cuadros se fabrican.

Comprueba lo decidido el 9-dic-2026 tras medir en el equipo de prueba: el movimiento del fondo sin mano no despierta "atento"
(solo pide revisiones del modelo, cada vez más espaciadas) y "atento" vuelve a dormido a los 2 s sin mano.
"""
from __future__ import annotations

import contextlib
import io
import os
import sys
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(AQUI, ".."))
sys.path.insert(0, AQUI)

try:
    import numpy as np
    from nexos_gestos import principal as P
    HAY = True
except ImportError:  # sin numpy: estas pruebas corren en el paquete de Nix
    HAY = False

from test_reglas import mano  # noqa: E402

FPS = 30


class _Punto:
    def __init__(self, x, y):
        self.x, self.y = x, y


class _Res:
    def __init__(self, puntos):
        self.hand_landmarks = [[_Punto(x, y) for x, y in puntos]] if puntos else []


class _MP:
    class ImageFormat:
        SRGB = 1

    class Image:
        def __init__(self, image_format, data):
            self.data = data


class _Detector:
    """Devuelve una mano (puño, para no armar nada) cuando hay_mano(t) es verdad. Cuenta las pasadas."""

    def __init__(self, hay_mano):
        self.hay_mano = hay_mano
        self.pasadas = 0

    def detect_for_video(self, imagen, ts_ms):
        self.pasadas += 1
        return _Res(mano("puno", 0.5, 0.5) if self.hay_mano(ts_ms / 1000) else None)


def cuadro(movimiento: bool, i: int) -> "np.ndarray":
    """YUYV 320x240: gris quieto, o con un bloque claro que salta de lugar (movimiento del fondo)."""
    y = np.full((240, 320), 110, np.uint8)
    if movimiento:
        x = (i * 37) % 240
        y[60:180, x:x + 60] = 200
    yuyv = np.empty((240, 640), np.uint8)
    yuyv[:, 0::2] = y
    yuyv[:, 1::2] = 128
    return yuyv.reshape(-1)


def correr(segundos, hay_movimiento, hay_mano):
    """Como correr_video: cuadros a 30 por segundo, el motor procesa según su ritmo. Devuelve motor, detector y ritmos."""
    det = _Detector(hay_mano)
    m = P.Motor(_MP, det)
    ritmos = []
    proximo = 0.0
    salida = io.StringIO()
    with contextlib.redirect_stdout(salida):
        for i in range(int(segundos * FPS)):
            t = i / FPS
            if t + 1e-9 < proximo:
                continue
            proximo = t + m.procesar(t, cuadro(hay_movimiento(t), i))
            ritmos.append((t, m.ritmo))
    return m, det, ritmos


@unittest.skipUnless(HAY, "sin numpy o linuxpy")
class Ritmos(unittest.TestCase):
    def test_fondo_que_se_mueve_sin_mano_no_despierta(self):
        m, det, ritmos = correr(60, lambda t: True, lambda t: False)
        self.assertEqual({r for _, r in ritmos}, {"dormido"})
        # Revisiones espaciadas hasta 4 s: unas 18 en un minuto, no 120 (2 por segundo) ni 180 (atento a 3).
        self.assertLessEqual(det.pasadas, 22, det.pasadas)
        self.assertGreaterEqual(det.pasadas, 12, det.pasadas)

    def test_mano_despierta_y_a_los_2_s_sin_mano_duerme(self):
        mov = lambda t: 10 <= t < 10.6          # la mano sube (se mueve) y queda quieta
        mano_ = lambda t: 10.3 <= t < 20
        m, det, ritmos = correr(30, mov, mano_)
        despierta = next(t for t, r in ritmos if r != "dormido")
        self.assertLess(despierta - 10.3, 0.6, despierta)
        duerme = next(t for t, r in ritmos if t > 20 and r == "dormido")
        self.assertLess(duerme - 20, 2.5, duerme)
        self.assertTrue(all(r == "dormido" for t, r in ritmos if t > duerme))

    def test_palma_quieta_tras_moverse_se_revisa_aunque_haya_espera(self):
        # El fondo se mueve 20 s (la espera llega a 4 s); a los 20 s la mano aparece y todo queda quieto.
        mov = lambda t: t < 20.2
        mano_ = lambda t: t >= 20
        m, det, ritmos = correr(30, mov, mano_)
        despierta = next(t for t, r in ritmos if r != "dormido")
        self.assertGreaterEqual(despierta, 20)
        self.assertLess(despierta - 20, 4.6, despierta)

    def test_mano_con_fondo_en_movimiento_se_ve_en_menos_de_5_s(self):
        mov = lambda t: True
        mano_ = lambda t: t >= 30
        m, det, ritmos = correr(40, mov, mano_)
        despierta = next(t for t, r in ritmos if r != "dormido")
        self.assertLess(despierta - 30, 4.6, despierta)


if __name__ == "__main__":
    unittest.main()
