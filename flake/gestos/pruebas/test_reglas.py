"""Pruebas de las reglas de gestos, sin cámara ni modelo (spec de gestos, criterios 2, 3, 4 y 7).

Las poses salen de puntos reales: lo que devolvió MediaPipe sobre sus propias imágenes de prueba
(puntos_mediapipe.json). Las secuencias se fabrican moviendo y escalando esas manos dentro de una imagen de
320 x 240 a 15 cuadros por segundo, como la cámara en ritmo activo.

Correr: python3 -m unittest discover -s flake/gestos/pruebas -v
"""
from __future__ import annotations

import json
import math
import os
import sys
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(AQUI, ".."))

from nexos_gestos import reglas as R  # noqa: E402

FPS = 15
DT = 1.0 / FPS
ANCHO, ALTO = 320, 240

with open(os.path.join(AQUI, "puntos_mediapipe.json")) as f:
    FIJOS = json.load(f)


def mano(pose: str, cx: float, cy: float, tam: float = 0.2, mezcla: tuple | None = None):
    """21 puntos normalizados de la imagen CRUDA de la cámara (sin espejo).

    cx, cy: centro de la palma en coordenadas de la PERSONA (0 = su izquierda, 1 = su derecha; 0 = arriba).
    tam: tamaño de la mano (muñeca a base del dedo medio) sobre el alto de la imagen.
    mezcla: (otra_pose, peso) para fabricar una pose a medias.
    """
    def px(nombre):
        d = FIJOS[nombre]
        return [(x * d["ancho"], y * d["alto"]) for x, y in d["puntos"]]
    q = px(pose)
    if mezcla:
        otra, w = mezcla
        q2 = px(otra)
        # Alinear la otra mano sobre la muñeca y la escala de la primera antes de mezclar.
        s = math.dist(q[0], q[9]) / math.dist(q2[0], q2[9])
        q2 = [(q[0][0] + (x - q2[0][0]) * s, q[0][1] + (y - q2[0][1]) * s) for x, y in q2]
        q = [((1 - w) * a[0] + w * b[0], (1 - w) * a[1] + w * b[1]) for a, b in zip(q, q2)]
    t0 = math.dist(q[0], q[9])
    esc = tam * ALTO / t0
    c0 = R.centro(q)
    out = []
    for x, y in q:
        X = cx * ANCHO + (x - c0[0]) * esc
        Y = cy * ALTO + (y - c0[1]) * esc
        out.append((1.0 - X / ANCHO, Y / ALTO))  # a la imagen cruda: espejo
    return out


class Secuencia:
    """Alimenta las reglas cuadro a cuadro y junta los eventos."""

    def __init__(self, aj=None):
        self.r = R.Reglas(aj or R.Ajustes())
        self.t = 0.0
        self.eventos = []

    def cuadro(self, puntos):
        self.eventos += self.r.paso(self.t, puntos)
        self.t += DT

    def quieta(self, pose, seg, cx=0.5, cy=0.5, tam=0.2, **kw):
        for _ in range(round(seg * FPS)):
            self.cuadro(mano(pose, cx, cy, tam, **kw))
        return self

    def nada(self, seg):
        for _ in range(round(seg * FPS)):
            self.cuadro(None)
        return self

    def mover(self, pose, desde, hasta, seg, tam=0.2):
        n = max(2, round(seg * FPS))
        for i in range(n + 1):
            a = i / n
            self.cuadro(mano(pose, desde[0] + (hasta[0] - desde[0]) * a, desde[1] + (hasta[1] - desde[1]) * a, tam))
        return self

    def armar(self, cx=0.5, cy=0.5):
        return self.quieta(R.ABIERTA, 1.3, cx, cy)

    def gestos(self):
        return [e["gesto"] for e in self.eventos if e["tipo"] == "gesto"]

    def tipos(self):
        return [e["tipo"] for e in self.eventos]


class Poses(unittest.TestCase):
    def test_cada_pose_real(self):
        aj = R.Ajustes()
        esperado = {"abierta": R.ABIERTA, "puno": R.PUNO, "dos_dedos": R.DOS_DEDOS, "pulgar_arriba": R.PULGAR_ARRIBA,
                    "pulgar_abajo": R.PULGAR_ABAJO, "indice": R.UN_DEDO}
        for nombre, pose in esperado.items():
            q = R.a_pixeles(mano(nombre, 0.5, 0.5), aj)
            self.assertEqual(R.clasificar(q, aj), pose, nombre)

    def test_criterio_3_escala(self):
        """La misma pose a escala 0,5 y 2 da el mismo resultado."""
        aj = R.Ajustes()
        for nombre in ("abierta", "puno", "dos_dedos", "pulgar_arriba", "pulgar_abajo", "indice"):
            base = R.clasificar(R.a_pixeles(mano(nombre, 0.5, 0.5, 0.2), aj), aj)
            for esc in (0.5, 2.0):
                q = R.a_pixeles(mano(nombre, 0.5, 0.5, 0.2 * esc), aj)
                self.assertEqual(R.clasificar(q, aj), base, f"{nombre} a escala {esc}")

    def test_criterio_3_escala_en_secuencia(self):
        """Y la secuencia completa (armar + barrido) da lo mismo con la mano chica o grande."""
        for tam in (0.1, 0.2, 0.4):
            s = Secuencia()
            s.quieta(R.ABIERTA, 1.3, tam=tam).mover(R.ABIERTA, (0.35, 0.5), (0.7, 0.5), 0.3, tam=tam).quieta(R.ABIERTA, 0.2, 0.7, tam=tam)
            self.assertEqual(s.gestos(), [R.VENTANA_SIGUIENTE], f"tam {tam}")

    def test_pose_a_medias_es_otra(self):
        aj = R.Ajustes()
        q = R.a_pixeles(mano("abierta", 0.5, 0.5, mezcla=("puno", 0.5)), aj)
        self.assertEqual(R.clasificar(q, aj), R.OTRA)


class LosSieteGestos(unittest.TestCase):
    """Criterio 2: cada uno de los 7 gestos da su acción."""

    def test_1_barrido_derecha_e_izquierda(self):
        s = Secuencia().armar(0.4)
        s.mover(R.ABIERTA, (0.4, 0.5), (0.75, 0.5), 0.3).quieta(R.ABIERTA, 0.2, 0.75)
        self.assertEqual(s.gestos(), [R.VENTANA_SIGUIENTE])
        s = Secuencia().armar(0.6)
        s.mover(R.ABIERTA, (0.6, 0.5), (0.25, 0.5), 0.3).quieta(R.ABIERTA, 0.2, 0.25)
        self.assertEqual(s.gestos(), [R.VENTANA_ANTERIOR])

    def test_2_barrido_arriba_abre_nexos(self):
        s = Secuencia().armar(0.5, 0.6)
        s.mover(R.ABIERTA, (0.5, 0.6), (0.5, 0.3), 0.3).quieta(R.ABIERTA, 0.2, 0.5, 0.3)
        self.assertEqual(s.gestos(), [R.ABRIR_NEXOS])

    def test_3_barrido_abajo_minimiza(self):
        s = Secuencia().armar(0.5, 0.35)
        s.mover(R.ABIERTA, (0.5, 0.35), (0.5, 0.65), 0.3).quieta(R.ABIERTA, 0.3, 0.5, 0.65)
        self.assertEqual(s.gestos(), [R.MINIMIZAR])

    def test_4_puno_sostenido_cierra(self):
        s = Secuencia().armar().quieta(R.PUNO, 1.8)
        self.assertEqual(s.gestos(), [R.CERRAR_VENTANA])
        fases = [e["fase"] for e in s.eventos if e["tipo"] == "cerrar"]
        self.assertEqual(fases[0], "inicio")
        self.assertIn("progreso", fases)

    def test_5_dos_dedos_quietos_pausa(self):
        s = Secuencia().armar().quieta(R.DOS_DEDOS, 0.8)
        self.assertEqual(s.gestos(), [R.PLAY_PAUSA])

    def test_6_dos_dedos_barrido_pista(self):
        s = Secuencia().armar(0.4)
        s.quieta(R.DOS_DEDOS, 0.2, 0.4).mover(R.DOS_DEDOS, (0.4, 0.5), (0.75, 0.5), 0.3).quieta(R.DOS_DEDOS, 0.1, 0.75)
        self.assertEqual(s.gestos(), [R.PISTA_SIGUIENTE])
        s = Secuencia().armar(0.6)
        s.quieta(R.DOS_DEDOS, 0.2, 0.6).mover(R.DOS_DEDOS, (0.6, 0.5), (0.25, 0.5), 0.3).quieta(R.DOS_DEDOS, 0.1, 0.25)
        self.assertEqual(s.gestos(), [R.PISTA_ANTERIOR])

    def test_6b_tras_el_barrido_no_pausa(self):
        """Al terminar un barrido con dos dedos la mano queda quieta: no dispara la pausa."""
        s = Secuencia().armar(0.4)
        s.quieta(R.DOS_DEDOS, 0.2, 0.4).mover(R.DOS_DEDOS, (0.4, 0.5), (0.75, 0.5), 0.3).quieta(R.DOS_DEDOS, 1.2, 0.75)
        self.assertEqual(s.gestos(), [R.PISTA_SIGUIENTE])

    def test_7_pulgar_volumen_repetido(self):
        s = Secuencia().armar().quieta(R.PULGAR_ARRIBA, 1.2)
        g = s.gestos()
        self.assertTrue(set(g) == {R.VOLUMEN_SUBE} and 2 <= len(g) <= 4, g)
        s = Secuencia().armar().quieta(R.PULGAR_ABAJO, 1.2)
        g = s.gestos()
        self.assertTrue(set(g) == {R.VOLUMEN_BAJA} and 2 <= len(g) <= 4, g)
        # Se corta al soltar.
        s = Secuencia().armar().quieta(R.PULGAR_ARRIBA, 0.8)
        n = len(s.gestos())
        s.quieta(R.ABIERTA, 1.0)
        self.assertEqual(len(s.gestos()), n)


class Negativos(unittest.TestCase):
    def test_mano_quieta_no_dispara(self):
        for pose in (R.PUNO, R.DOS_DEDOS, R.PULGAR_ARRIBA, R.OTRA if False else "indice"):
            s = Secuencia().quieta(pose, 3.0)
            self.assertEqual(s.eventos, [], pose)
        # La palma quieta arma, pero sola no hace nada.
        s = Secuencia().quieta(R.ABIERTA, 6.0)
        self.assertEqual(s.gestos(), [])

    def test_mano_que_pasa_de_largo(self):
        s = Secuencia().mover(R.ABIERTA, (0.05, 0.5), (0.95, 0.5), 0.6).nada(1.0)
        self.assertEqual(s.eventos, [])

    def test_pose_a_medias_armado(self):
        s = Secuencia().armar().quieta("abierta", 2.0, mezcla=("puno", 0.5))
        self.assertEqual(s.gestos(), [])

    def test_mano_fuera_de_rango(self):
        s = Secuencia().quieta(R.ABIERTA, 1.3, tam=0.04).mover(R.ABIERTA, (0.4, 0.5), (0.8, 0.5), 0.3, tam=0.04)
        self.assertEqual(s.eventos, [])

    def test_vuelta_de_la_mano_no_cuenta(self):
        s = Secuencia().armar(0.4)
        s.mover(R.ABIERTA, (0.4, 0.5), (0.75, 0.5), 0.3).mover(R.ABIERTA, (0.75, 0.5), (0.4, 0.5), 0.35).quieta(R.ABIERTA, 0.3, 0.4)
        self.assertEqual(s.gestos(), [R.VENTANA_SIGUIENTE])

    def test_bajar_el_brazo_no_minimiza(self):
        """Barrido hacia abajo que termina fuera de la imagen (bajar el brazo): nada."""
        s = Secuencia().armar(0.5, 0.4)
        s.mover(R.ABIERTA, (0.5, 0.4), (0.5, 0.7), 0.25).nada(1.0)
        self.assertEqual(s.gestos(), [])

    def test_ventana_vence(self):
        s = Secuencia().armar(0.4).quieta(R.ABIERTA, 4.5, 0.4)
        self.assertIn("desarmado", s.tipos())
        s.nada(1.0)  # la mano se va y vuelve: sin armar de nuevo, nada
        s.mover(R.ABIERTA, (0.4, 0.5), (0.75, 0.5), 0.3)
        self.assertEqual(s.gestos(), [])


class ActivacionObligatoria(unittest.TestCase):
    """Criterio 4: las mismas secuencias, sin la palma previa, no disparan nada."""

    def test_sin_armar(self):
        casos = [
            lambda s: s.quieta(R.ABIERTA, 0.3, 0.4).mover(R.ABIERTA, (0.4, 0.5), (0.75, 0.5), 0.3),
            lambda s: s.quieta(R.PUNO, 2.0),
            lambda s: s.quieta(R.DOS_DEDOS, 1.0),
            lambda s: s.quieta(R.DOS_DEDOS, 0.3, 0.4).mover(R.DOS_DEDOS, (0.4, 0.5), (0.75, 0.5), 0.3),
            lambda s: s.quieta(R.PULGAR_ARRIBA, 1.5),
            lambda s: s.quieta(R.PULGAR_ABAJO, 1.5),
        ]
        for i, caso in enumerate(casos):
            s = Secuencia()
            caso(s)
            self.assertEqual(s.gestos(), [], f"caso {i}")


class CierreSostenido(unittest.TestCase):
    """Criterio 7 (lógica): puño 1 s no cierra; 1,6 s cierra; 1 s y mano abierta cancela."""

    def test_un_segundo_no_cierra(self):
        s = Secuencia().armar().quieta(R.PUNO, 1.0)
        self.assertEqual(s.gestos(), [])

    def test_uno_coma_seis_cierra(self):
        s = Secuencia().armar().quieta(R.PUNO, 1.6 + 3 * DT)  # 3 cuadros de votación
        self.assertEqual(s.gestos(), [R.CERRAR_VENTANA])

    def test_abrir_la_mano_cancela(self):
        s = Secuencia().armar().quieta(R.PUNO, 1.0).quieta(R.ABIERTA, 1.5)
        self.assertEqual(s.gestos(), [])
        fases = [e["fase"] for e in s.eventos if e["tipo"] == "cerrar"]
        self.assertEqual(fases[0], "inicio")
        self.assertEqual(fases[-1], "cancelado")

    def test_no_cierra_dos_veces(self):
        s = Secuencia().armar().quieta(R.PUNO, 4.0)
        self.assertEqual(s.gestos(), [R.CERRAR_VENTANA])


class Encadenar(unittest.TestCase):
    def test_siguiente_siguiente(self):
        """La ventana se renueva tras cada gesto: dos barridos a la derecha separados dan dos acciones."""
        s = Secuencia().armar(0.4)
        for _ in range(2):
            s.mover(R.ABIERTA, (0.4, 0.5), (0.75, 0.5), 0.3).nada(0.2).quieta(R.ABIERTA, 1.0, 0.4)
        self.assertEqual(s.gestos(), [R.VENTANA_SIGUIENTE, R.VENTANA_SIGUIENTE])


class AjustesDeLaGuia(unittest.TestCase):
    """Criterio 27: sensibilidad en tres niveles y tiempo del puño en tres valores, al instante."""

    def test_barrido_dudoso_sale_en_permisiva_y_no_en_estricta(self):
        def correr(nivel):
            s = Secuencia()
            s.r.ajustar(sensibilidad=nivel)
            s.quieta(R.ABIERTA, 1.3, 0.4).mover(R.ABIERTA, (0.4, 0.5), (0.62, 0.5), 0.3).quieta(R.ABIERTA, 0.3, 0.62)
            return s.gestos()
        self.assertEqual(correr("permisiva"), [R.VENTANA_SIGUIENTE])
        self.assertEqual(correr("estricta"), [])
        self.assertEqual(correr("normal"), [])

    def test_puno_de_2_5_s(self):
        s = Secuencia()
        s.r.ajustar(puno=2.5)
        s.armar().quieta(R.PUNO, 2.0)
        self.assertEqual(s.gestos(), [])
        s.quieta(R.PUNO, 0.8)
        self.assertEqual(s.gestos(), [R.CERRAR_VENTANA])

    def test_puno_de_1_s(self):
        s = Secuencia()
        s.r.ajustar(puno=1.0)
        s.armar().quieta(R.PUNO, 1.0 + 4 * DT)
        self.assertEqual(s.gestos(), [R.CERRAR_VENTANA])

    def test_cambiar_la_votacion_en_marcha(self):
        s = Secuencia().armar()
        s.r.ajustar(sensibilidad="estricta")
        self.assertEqual(s.r.poses.maxlen, 5)
        s.quieta(R.DOS_DEDOS, 0.9)
        self.assertEqual(s.gestos(), [R.PLAY_PAUSA])


class PracticaDicePorQue(unittest.TestCase):
    """Criterio 23: con la guía abierta, el motor dice por qué un gesto no salió (y nunca dispara por eso)."""

    def casi(self, s):
        return [e["motivo"] for e in s.eventos if e["tipo"] == "casi"]

    def test_barrido_corto(self):
        s = Secuencia()
        s.r.practica = True
        s.armar(0.4).mover(R.ABIERTA, (0.4, 0.5), (0.55, 0.5), 0.2).quieta(R.ABIERTA, 0.6, 0.55)
        self.assertEqual(s.gestos(), [])
        self.assertIn("corto", self.casi(s))

    def test_barrido_lento(self):
        s = Secuencia()
        s.r.practica = True
        s.armar(0.35).mover(R.ABIERTA, (0.35, 0.5), (0.70, 0.5), 1.8).quieta(R.ABIERTA, 0.3, 0.70)
        self.assertEqual(s.gestos(), [])
        self.assertIn("lento", self.casi(s))

    def test_sin_armar(self):
        s = Secuencia()
        s.r.practica = True
        # La mano entra moviéndose (nunca queda quieta, así que no arma) y barre.
        s.mover(R.ABIERTA, (0.18, 0.5), (0.32, 0.5), 1.0).mover(R.ABIERTA, (0.32, 0.5), (0.70, 0.5), 0.3).nada(1.6)
        self.assertEqual(s.gestos(), [])
        self.assertIn("sin_armar", self.casi(s))
        s2 = Secuencia()
        s2.r.practica = True
        s2.quieta(R.PUNO, 2.0)
        self.assertEqual(self.casi(s2), ["sin_armar"])

    def test_sin_practica_no_dice_nada(self):
        s = Secuencia().armar(0.4).mover(R.ABIERTA, (0.4, 0.5), (0.55, 0.5), 0.2).quieta(R.ABIERTA, 0.6, 0.55)
        self.assertEqual(self.casi(s), [])

    def test_barrido_bien_hecho_no_dice_casi(self):
        s = Secuencia()
        s.r.practica = True
        s.armar(0.4).mover(R.ABIERTA, (0.4, 0.5), (0.75, 0.5), 0.3).quieta(R.ABIERTA, 1.0, 0.75)
        self.assertEqual(s.gestos(), [R.VENTANA_SIGUIENTE])
        self.assertEqual(self.casi(s), [])


if __name__ == "__main__":
    unittest.main()
