"""Órdenes del panel por stdin: varias líneas que llegan juntas se atienden todas (el visor de la guía dependía de esto)."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
try:
    from nexos_gestos.principal import Ordenes
    HAY = True
except ImportError:  # sin numpy: corre en el paquete de Nix
    HAY = False


@unittest.skipUnless(HAY, "sin numpy")
class LineasJuntas(unittest.TestCase):
    def test_tres_ordenes_de_una_vez(self):
        r, w = os.pipe()
        o = Ordenes(r)
        os.write(w, b'ajustes {"puno": 1.5}\nvisor 1\npractica 1\n')
        self.assertEqual(o.leer(), ['ajustes {"puno": 1.5}', "visor 1", "practica 1"])
        os.close(w)
        os.close(r)

    def test_linea_partida_y_cierre(self):
        r, w = os.pipe()
        o = Ordenes(r)
        os.write(w, b"vis")
        self.assertEqual(o.leer(), [])
        os.write(w, b"or 0\nsal")
        self.assertEqual(o.leer(), ["visor 0"])
        os.close(w)
        self.assertEqual(o.leer(), ["sal"])
        self.assertTrue(o.cerrada)
        os.close(r)


if __name__ == "__main__":
    unittest.main()
