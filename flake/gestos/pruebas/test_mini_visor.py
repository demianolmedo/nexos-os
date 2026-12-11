"""Mini visor (spec de gestos 13.6; criterios 42 y 43).

- El motor: manda la imagen de 80 x 60 y los puntos solo mientras se usa (al armar, y se va a los 3 s), nada con el
  mini visor apagado ni con la guía abierta, y fijado avisa "sin mano" una vez y no gasta más.
- La imagen que sale del motor no deja leer un texto puesto delante de la cámara (con tesseract, si está).
- El cuadro que dibuja el ayudante (Pillow, sin X).
- Con pantalla (NEXOS_PRUEBA_X=1 y DISPLAY, con un gestor de ventanas): la ventana mide 200 x 150, va donde la pone el
  panel, un clic encima llega a la ventana de atrás y no toma el foco.

Correr: python3 -m unittest discover -s flake/gestos/pruebas -v
"""
from __future__ import annotations

import base64
import contextlib
import io
import json
import os
import select
import shutil
import subprocess
import sys
import tempfile
import time
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(AQUI, ".."))
sys.path.insert(0, AQUI)

try:
    import numpy as np
    from PIL import Image, ImageDraw, ImageFont
    from nexos_gestos import imagen
    from nexos_gestos import principal as P
    from nexos_gestos import visor as V
    HAY = True
except ImportError:  # sin numpy o Pillow: corren en el paquete de Nix
    HAY = False

from test_reglas import mano  # noqa: E402

X_REAL = os.environ.get("NEXOS_PRUEBA_X") == "1" and bool(os.environ.get("DISPLAY"))
FPS = 30


if HAY:
    from test_ritmos import _MP, _Res, cuadro  # noqa: E402

    class _Detector:
        """La mano que dice pose(t) (un nombre de test_reglas, o None)."""

        def __init__(self, pose):
            self.pose = pose

        def detect_for_video(self, imagen_, ts_ms):
            p = self.pose(ts_ms / 1000)
            return _Res(mano(p, 0.5, 0.5) if p else None)


def correr(segundos, pose, ordenes=()):
    """El motor con un detector de mentira a 30 cuadros por segundo. Devuelve los eventos que emitió."""
    m = P.Motor(_MP, _Detector(pose))
    salida = io.StringIO()
    proximo = 0.0
    with contextlib.redirect_stdout(salida):
        for o in ordenes:
            m.orden(o, 0.0)
        for i in range(int(segundos * FPS)):
            t = i / FPS
            if t + 1e-9 < proximo:
                continue
            proximo = t + m.procesar(t, cuadro(i % 7 == 0, i))
    return [json.loads(l) for l in salida.getvalue().splitlines() if l.strip()]


@unittest.skipUnless(HAY, "sin numpy o Pillow")
class MotorMiniVisor(unittest.TestCase):
    @staticmethod
    def pose_armar_y_quedarse(t):
        # La palma quieta arma; después un dedo (los atajos están apagados: no hace nada) y la mano se va a los 10 s.
        return None if t < 1 or t >= 10 else "abierta" if t < 2.5 else "indice"

    def test_aparece_al_armar_y_se_va_a_los_3_s(self):
        ev = correr(12, self.pose_armar_y_quedarse, ["mini auto"])
        armado = next(e["t"] for e in ev if e["tipo"] == "armado")
        mini = [e for e in ev if e["tipo"] == "mini"]
        cuadros = [e for e in mini if "img" in e]
        self.assertTrue(cuadros, "sin cuadros")
        self.assertGreaterEqual(cuadros[0]["t"], armado - 1e-6, "nada antes de armar")
        fin = [e for e in mini if e.get("fin")]
        self.assertEqual(len(fin), 1)
        self.assertAlmostEqual(fin[0]["t"] - armado, 3.0, delta=0.2)
        self.assertTrue(all(e["t"] < fin[0]["t"] for e in cuadros), "nada después de irse")
        # Uno de cada dos cuadros del ritmo activo: unos 7,5 por segundo mientras está a la vista (3 s y algo más).
        self.assertGreaterEqual(len(cuadros), 20)
        self.assertLessEqual(len(cuadros), 40)

    def test_criterio_43_lo_que_recibe_el_ayudante_mide_80_x_60(self):
        ev = correr(5, self.pose_armar_y_quedarse, ["mini auto"])
        c = next(e for e in ev if e["tipo"] == "mini" and "img" in e)
        self.assertEqual((c["ancho"], c["alto"]), (80, 60))
        self.assertEqual(len(base64.b64decode(c["img"])), 80 * 60 * 3)
        self.assertEqual(len(c["puntos"]), 21)

    def test_apagado_no_manda_nada(self):
        ev = correr(8, self.pose_armar_y_quedarse)
        self.assertEqual([e for e in ev if e["tipo"] == "mini"], [])
        ev = correr(8, self.pose_armar_y_quedarse, ["mini auto", "mini 0"])
        self.assertEqual([e for e in ev if e["tipo"] == "mini"], [])

    def test_con_la_guia_abierta_no_manda_nada(self):
        ev = correr(6, self.pose_armar_y_quedarse, ["mini auto", "visor 1"])
        self.assertEqual([e for e in ev if e["tipo"] == "mini"], [])
        self.assertTrue([e for e in ev if e["tipo"] == "visor"])

    def test_fijado_sin_mano_avisa_una_vez_y_no_gasta(self):
        ev = correr(10, lambda t: "indice" if 1 <= t < 4 else None, ["mini fijo"])
        mini = [e for e in ev if e["tipo"] == "mini"]
        cuadros = [e for e in mini if "img" in e]
        # Con una mano a la vista (sin armar, ritmo atento: 3 por segundo) se actualiza.
        self.assertTrue(6 <= len(cuadros) <= 14, len(cuadros))
        sin = [e for e in mini if e.get("sin_mano")]
        # Una al fijarlo (se ve desde ya) y otra cuando la mano se va; nada más después.
        self.assertEqual(len(sin), 2)
        self.assertEqual(sin[0]["t"], 0.0)
        self.assertTrue(all(e["t"] < sin[1]["t"] for e in cuadros))
        self.assertFalse([e for e in mini if e.get("fin")], "fijado no se va")


def _ocr(ruta):
    r = subprocess.run(["tesseract", ruta, "-", "--psm", "6"], capture_output=True, text=True, timeout=60)
    return " ".join(r.stdout.split())


def _fuente(tam):
    try:
        return ImageFont.load_default(size=tam)
    except TypeError:
        return None


@unittest.skipUnless(HAY and shutil.which("tesseract") and _fuente(20) is not None, "sin tesseract o sin Pillow 10.1")
class Criterio43NoSeLee(unittest.TestCase):
    """Un texto delante de la cámara: en la imagen nítida se lee (así la prueba vale); en el mini visor, no."""

    def test_texto(self):
        lienzo = V.Lienzo()
        with tempfile.TemporaryDirectory() as d:
            # Letras de 10 a 44 px de alto en la imagen de 320 x 240 (de un papel cerca a un cartel grande).
            for tam in (14, 28, 40, 56, 64):
                im = Image.new("RGB", (320, 240), (235, 235, 230))
                dib = ImageDraw.Draw(im)
                dib.text((10, 40), "NEXOS 2048", font=_fuente(tam), fill=(10, 10, 10))
                dib.text((10, 48 + tam), "CLAVE 7391", font=_fuente(tam), fill=(10, 10, 10))
                nitida = os.path.join(d, f"nitida_{tam}.png")
                im.save(nitida)
                self.assertIn("CLAVE", _ocr(nitida), f"la nítida de {tam} debería leerse")
                chica = imagen.para_mini(np.asarray(im))
                # Como la dibuja el ayudante, y vuelta a reflejar para darle al lector la mejor chance (y agrandada).
                vista = lienzo.componer(chica, 80, 60).convert("RGB").transpose(Image.FLIP_LEFT_RIGHT)
                for nombre, img in (("mini", vista), ("mini_x4", vista.resize((800, 600), Image.LANCZOS))):
                    ruta = os.path.join(d, f"{nombre}_{tam}.png")
                    img.save(ruta)
                    leido = _ocr(ruta)
                    for palabra in ("NEXOS", "CLAVE", "2048", "7391"):
                        self.assertNotIn(palabra, leido, f"{nombre}, letras de tamaño {tam}: leyó {leido!r}")


@unittest.skipUnless(HAY, "sin Pillow")
class Cuadro(unittest.TestCase):
    def setUp(self):
        self.l = V.Lienzo()
        self.img = bytes([200, 120, 90]) * (80 * 60)

    def test_tamano_y_bytes_para_x(self):
        c = self.l.componer(self.img, 80, 60, mano("abierta", 0.5, 0.5), "Palma", True)
        self.assertEqual(c.size, (200, 150))
        self.assertEqual(len(self.l.a_x(c, False)), 200 * 150 * 4)
        self.assertEqual(len(V.Lienzo(vidrio=True).a_x(c, True)), 200 * 150 * 4)

    def test_espejo(self):
        """La mano a la derecha de la persona (izquierda en la imagen cruda) se dibuja a la derecha del cuadro."""
        puntos = mano("abierta", 0.8, 0.5, 0.15)
        c = self.l.componer(None, 80, 60, puntos, "", True).convert("RGB")
        a = np.asarray(c).astype(int)
        naranja = (abs(a[:, :, 0] - 249) < 40) & (abs(a[:, :, 1] - 115) < 40) & (abs(a[:, :, 2] - 22) < 40)
        cols = np.where(naranja.any(axis=0))[0]
        self.assertGreater(cols.mean(), 100)

    def test_borde_del_arrastre(self):
        for borde, zona in (("izquierda", (slice(40, 110), slice(0, 4))), ("derecha", (slice(40, 110), slice(196, 199))),
                            ("arriba", (slice(1, 4), slice(40, 160)))):
            a = np.asarray(self.l.componer(None, 80, 60, None, "", False, borde).convert("RGB")).astype(int)
            z = a[zona]
            self.assertTrue((abs(z[:, :, 0] - 249) < 30).all(), borde)

    def test_sin_mano(self):
        c = self.l.componer(sin_mano=True)
        a = np.asarray(c.convert("L"))
        self.assertGreater(a[60:90, 60:140].max(), 150, "el texto 'Sin mano' en el medio")


@unittest.skipUnless(HAY and X_REAL, "sin pantalla (NEXOS_PRUEBA_X=1 y DISPLAY)")
class Criterio42Ventana(unittest.TestCase):
    """Con X de verdad y un gestor de ventanas (en NexOS, o Xvfb con xfwm4)."""

    def setUp(self):
        from Xlib import display
        self.d = display.Display()
        g = self.d.screen()
        self.W, self.H = g.width_in_pixels, g.height_in_pixels
        self.lugar = (self.W - 200 - 16, self.H - 150 - 16)
        # La ventana de atrás, justo debajo de donde va el mini visor.
        self.atras = subprocess.Popen([sys.executable, os.path.join(AQUI, "ventana_de_prueba.py"), "--x", str(self.W - 420),
                                       "--y", str(self.H - 320), "--ancho", "400", "--alto", "300"],
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.id_atras = json.loads(self.atras.stdout.readline())["id"]
        time.sleep(0.4)
        subprocess.run(["wmctrl", "-ia", hex(self.id_atras)], check=False)
        time.sleep(0.4)
        codigo = os.path.join(AQUI, "..")
        self.visor = subprocess.Popen([sys.executable, "-c", f"import sys; sys.path.insert(0, {codigo!r}); "
                                       "from nexos_gestos.visor import main; sys.exit(main())"],
                                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        self.id_visor = json.loads(self.visor.stdout.readline())["ventana"]

    def tearDown(self):
        for p in (self.visor, self.atras):
            try:
                p.stdin.close()
            except OSError:
                pass
            p.terminate()
            p.wait(timeout=5)

    def decir(self, m):
        self.visor.stdin.write(json.dumps(m) + "\n")
        self.visor.stdin.flush()

    def leer(self, espera=3.0):
        r, _, _ = select.select([self.visor.stdout], [], [], espera)
        return json.loads(self.visor.stdout.readline()) if r else None

    def activa(self):
        s = subprocess.run(["xprop", "-root", "_NET_ACTIVE_WINDOW"], capture_output=True, text=True).stdout
        return int(s.split("#")[-1].strip().split(",")[0], 16)

    def test_lugar_tamano_clics_y_foco(self):
        from Xlib import X
        from Xlib.ext import shape
        self.decir({"lugar": list(self.lugar)})
        self.decir({"img": base64.b64encode(bytes([90, 140, 200]) * 4800).decode(), "ancho": 80, "alto": 60,
                    "puntos": mano("abierta", 0.5, 0.5), "texto": "Palma", "armado": True})
        self.assertEqual(self.leer(), {"visible": True})
        time.sleep(0.5)
        w = self.d.create_resource_object("window", self.id_visor)
        geo = w.get_geometry()
        pos = w.translate_coords(self.d.screen().root, 0, 0)
        self.assertEqual((geo.width, geo.height), (200, 150))
        self.assertEqual((-pos.x, -pos.y), self.lugar)
        self.assertEqual(w.get_attributes().map_state, X.IsViewable)
        # La forma de entrada está vacía: ningún punto del visor recibe el puntero.
        self.assertEqual(list(w.shape_get_rectangles(shape.SK.Input).rectangles), [])
        # No tomó el foco: la activa sigue siendo la de atrás.
        self.assertEqual(self.activa(), self.id_atras)
        # Un clic en el medio del visor llega a la ventana de atrás.
        cx, cy = self.lugar[0] + 100, self.lugar[1] + 75
        subprocess.run(["xdotool", "mousemove", str(cx), str(cy), "click", "1"], check=True)
        r, _, _ = select.select([self.atras.stdout], [], [], 3.0)
        self.assertTrue(r, "el clic no llegó a la ventana de atrás")
        self.assertEqual(json.loads(self.atras.stdout.readline())["boton"], 1)
        self.assertEqual(self.activa(), self.id_atras)
        # Se esconde al terminar.
        self.decir({"fin": True})
        self.assertEqual(self.leer(), {"visible": False})
        time.sleep(0.3)
        self.assertEqual(w.get_attributes().map_state, X.IsUnmapped)

    def test_fijado_no_se_esconde_y_dice_sin_mano(self):
        self.decir({"lugar": list(self.lugar)})
        self.decir({"fijo": True})
        self.decir({"sin_mano": True})
        self.assertEqual(self.leer(), {"visible": True})
        self.decir({"fin": True})
        self.assertIsNone(self.leer(1.0), "fijado no se va")


if __name__ == "__main__":
    unittest.main()
