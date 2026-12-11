"""Pruebas con el modelo real, sin cámara (spec de gestos, criterios 5, 6 y el aviso de poca luz del 18).

5. Las imágenes de prueba de MediaPipe (puño, victoria, pulgar arriba, índice, mano abierta) dan la pose esperada
   (el índice solo, desde la v2, es "un dedo": el atajo 1).
6. Un video fabricado moviendo una imagen de mano abierta de lado a lado dispara "ventana siguiente" o
   "anterior" según el sentido, pasando por el motor completo (ritmos, modelo y reglas) con --video.

Necesitan MediaPipe, el modelo (NEXOS_GESTOS_MODELO) y las imágenes (NEXOS_GESTOS_IMAGENES); sin eso se saltean.
El paquete las corre en la tienda de Nix: nix build .#checks.x86_64-linux.gestos
"""
from __future__ import annotations

import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(AQUI, ".."))

MODELO = os.environ.get("NEXOS_GESTOS_MODELO", "")
IMAGENES = os.environ.get("NEXOS_GESTOS_IMAGENES", "")
try:
    import numpy as np
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions, vision
    HAY = bool(MODELO and IMAGENES and os.path.exists(MODELO))
except ImportError:
    HAY = False

from nexos_gestos import reglas as R  # noqa: E402


def cargar(nombre):
    im = mp.Image.create_from_file(os.path.join(IMAGENES, nombre))
    return np.array(im.numpy_view())[:, :, :3]  # copia: la vista muere con la imagen


def mano_abierta():
    """La mano abierta de right_hands.jpg (mitad derecha)."""
    return np.ascontiguousarray(cargar("right_hands.jpg")[:, 360:])


@unittest.skipUnless(HAY, "sin MediaPipe, modelo o imágenes")
class Criterio5Imagenes(unittest.TestCase):
    def test_poses_de_las_imagenes_de_mediapipe(self):
        casos = {
            "puño": (cargar("fist.jpg"), R.PUNO),
            "victoria": (cargar("victory.jpg"), R.DOS_DEDOS),
            "pulgar arriba": (cargar("thumb_up.jpg"), R.PULGAR_ARRIBA),
            "pulgar abajo (pulgar arriba girada)": (np.ascontiguousarray(cargar("thumb_up.jpg")[::-1, ::-1]), R.PULGAR_ABAJO),
            "mano abierta": (mano_abierta(), R.ABIERTA),
            "índice solo (atajo de un dedo, v2)": (cargar("pointing_up.jpg"), R.UN_DEDO),
        }
        opt = vision.HandLandmarkerOptions(base_options=BaseOptions(model_asset_path=MODELO),
                                           running_mode=vision.RunningMode.IMAGE, num_hands=1)
        with vision.HandLandmarker.create_from_options(opt) as det:
            for nombre, (arr, esperado) in casos.items():
                im = mp.Image(image_format=mp.ImageFormat.SRGB, data=arr)
                r = det.detect(im)
                self.assertTrue(r.hand_landmarks, f"{nombre}: el modelo no vio la mano")
                aj = R.Ajustes(ancho=arr.shape[1], alto=arr.shape[0])
                q = R.a_pixeles([(p.x, p.y) for p in r.hand_landmarks[0]], aj)
                pose = R.clasificar(q, aj)
                print(f"  {nombre}: {pose}")
                self.assertEqual(pose, esperado, nombre)


def fabricar_video(ruta, recorrido, fps=30):
    """Fondo claro; la mano aparece quieta (para armar), barre según `recorrido` y se queda quieta.

    recorrido: lista de (segundos, x_inicial, x_final) en coordenadas de la imagen CRUDA de la cámara (0-1).
    None en x: sin mano (fondo solo)."""
    ancho, alto = 320, 240
    src = mano_abierta()
    h = 120
    w = int(src.shape[1] * h / src.shape[0])
    ys = (np.arange(h) * src.shape[0] / h).astype(int)
    xs = (np.arange(w) * src.shape[1] / w).astype(int)
    chica = src[ys][:, xs]
    fondo = np.full((alto, ancho, 3), 236, dtype=np.uint8)
    p = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{ancho}x{alto}",
                          "-r", str(fps), "-i", "-", "-c:v", "ffv1", ruta], stdin=subprocess.PIPE)
    for seg, x0, x1 in recorrido:
        n = max(1, round(seg * fps))
        for i in range(n):
            cuadro = fondo.copy()
            if x0 is not None:
                x = x0 + (x1 - x0) * (i / max(1, n - 1))
                cx = int(x * ancho - w / 2)
                cy = (alto - h) // 2
                a, b = max(0, cx), min(ancho, cx + w)
                if b > a:
                    cuadro[cy:cy + h, a:b] = chica[:, a - cx:b - cx]
            p.stdin.write(cuadro.tobytes())
    p.stdin.close()
    p.wait()


def correr_motor(ruta):
    from nexos_gestos import principal
    salida = io.StringIO()
    with contextlib.redirect_stdout(salida):
        principal.main(["--video", ruta, "--fps", "30", "--modelo", MODELO])
    return [json.loads(l) for l in salida.getvalue().splitlines() if l.strip()]


@unittest.skipUnless(HAY, "sin MediaPipe, modelo o imágenes")
class Criterio6VideoFabricado(unittest.TestCase):
    def _gestos(self, recorrido):
        with tempfile.TemporaryDirectory() as d:
            ruta = os.path.join(d, "barrido.mkv")
            fabricar_video(ruta, recorrido)
            ev = correr_motor(ruta)
        print("  " + " ".join(e["tipo"] + (":" + e["gesto"] if e["tipo"] == "gesto" else "") for e in ev if e["tipo"] != "ritmo"))
        return [e["gesto"] for e in ev if e["tipo"] == "gesto"], ev

    def test_barrido_a_la_derecha_de_la_persona(self):
        # En la imagen cruda la derecha de la persona es hacia x menor (la cámara no es un espejo).
        g, ev = self._gestos([(0.6, None, None), (1.8, 0.65, 0.65), (0.3, 0.65, 0.30), (0.8, 0.30, 0.30)])
        self.assertIn("armado", [e["tipo"] for e in ev])
        self.assertEqual(g, [R.VENTANA_SIGUIENTE])

    def test_barrido_a_la_izquierda_de_la_persona(self):
        g, _ = self._gestos([(0.6, None, None), (1.8, 0.35, 0.35), (0.3, 0.35, 0.70), (0.8, 0.70, 0.70)])
        self.assertEqual(g, [R.VENTANA_ANTERIOR])

    def test_sin_palma_quieta_no_hay_gesto(self):
        # La mano entra barriendo y se va: nunca se armó.
        g, ev = self._gestos([(0.6, None, None), (0.6, 0.9, 0.1), (0.6, None, None)])
        self.assertEqual(g, [])
        self.assertNotIn("armado", [e["tipo"] for e in ev])


@unittest.skipUnless(HAY, "sin MediaPipe, modelo o imágenes")
class Criterio21Visor(unittest.TestCase):
    def test_visor_manda_imagen_y_esqueleto(self):
        """Con la guía abierta, cada cuadro llega como JPEG (en memoria) con los 21 puntos de la mano."""
        import base64
        with tempfile.TemporaryDirectory() as d:
            ruta = os.path.join(d, "mano.mkv")
            fabricar_video(ruta, [(0.4, None, None), (1.2, 0.5, 0.5)])
            from nexos_gestos import principal
            salida = io.StringIO()
            with contextlib.redirect_stdout(salida):
                principal.main(["--video", ruta, "--fps", "30", "--modelo", MODELO, "--visor"])
        ev = [json.loads(l) for l in salida.getvalue().splitlines() if l.strip()]
        visor = [e for e in ev if e["tipo"] == "visor"]
        self.assertGreaterEqual(len(visor), 14, len(visor))   # 1,6 s a 10 cuadros por segundo (ritmo activo, spec 13.10)
        con_mano = [e for e in visor if e["puntos"]]
        self.assertTrue(con_mano, "el visor nunca vio la mano")
        self.assertEqual(len(con_mano[-1]["puntos"]), 21)
        jpg = base64.b64decode(con_mano[-1]["jpg"])
        self.assertTrue(jpg.startswith(b"\xff\xd8"), "no es un JPEG")
        self.assertLess(len(jpg), 40_000)
        sin = [e for e in visor if not e["puntos"]]
        self.assertTrue(sin and sin[0]["aviso"] == "sin_mano", sin[:1])


@unittest.skipUnless(HAY, "sin MediaPipe, modelo o imágenes")
class Criterio18PocaLuz(unittest.TestCase):
    def test_imagen_oscura_con_movimiento_avisa(self):
        """12 s de imagen oscura (brillo ~17) con algo que se mueve: el motor avisa poca luz una vez."""
        with tempfile.TemporaryDirectory() as d:
            ruta = os.path.join(d, "oscuro.mkv")
            p = subprocess.Popen(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "320x240",
                                  "-r", "30", "-i", "-", "-c:v", "ffv1", ruta], stdin=subprocess.PIPE)
            for i in range(30 * 12):
                f = np.full((240, 320, 3), 15, np.uint8)
                x = (i * 7) % 260
                f[80:160, x:x + 60] = 45
                p.stdin.write(f.tobytes())
            p.stdin.close()
            p.wait()
            ev = correr_motor(ruta)
        luz = [e for e in ev if e["tipo"] == "luz"]
        self.assertEqual(len(luz), 1, luz)
        self.assertTrue(luz[0]["baja"])


if __name__ == "__main__":
    unittest.main()
