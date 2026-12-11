"""Gestos v2 en las reglas, sin cámara ni modelo (spec de gestos, sección 13, criterios 33, 34, 36, 38, 39 y 40).

La pinza y las cuentas de dedos salen de la mano abierta real de MediaPipe, cambiada dedo por dedo (manos_v2.py).
Lo que hace el panel con cada evento (mover la ventana, el ajuste a los bordes, "Volver a su lugar", la rueda, los
atajos) se prueba en flake/panel/servidor/pruebas/gestos-v2.test.ts.

Correr: python3 -m unittest discover -s flake/gestos/pruebas -v
"""
from __future__ import annotations

import os
import random
import sys
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, AQUI)
sys.path.insert(0, os.path.join(AQUI, ".."))

import manos_v2  # noqa: E402
import test_reglas as T  # noqa: E402
from nexos_gestos import reglas as R  # noqa: E402

manos_v2.registrar(T.FIJOS)
DT = T.DT
# Pantalla de referencia para traducir "tamaños de mano" a píxeles como lo hace el panel: 25 cm de mano (unos 2,5
# tamaños) cruzan los 1920 px de ancho.
PX_POR_TAM = 1920 / 2.5


def secuencia(**familias):
    s = T.Secuencia()
    if familias:
        s.r.ajustar(**familias)
    return s


def eventos(s, tipo):
    return [e for e in s.eventos if e["tipo"] == tipo]


def arrastres(s, fase=None):
    return [e for e in eventos(s, "arrastre") if fase is None or e["fase"] == fase]


def con_ruido(s, pose, seg, cx, cy, px=1.0, semilla=1):
    """La mano quieta con el temblor de los puntos del modelo (±px en la imagen de 320 x 240)."""
    rnd = random.Random(semilla)
    for _ in range(round(seg * T.FPS)):
        s.cuadro(T.mano(pose, cx + rnd.uniform(-px, px) / T.ANCHO, cy + rnd.uniform(-px, px) / T.ALTO))
    return s


class Criterio33Pinza(unittest.TestCase):
    def test_pose(self):
        aj = R.Ajustes()
        clase = lambda n: R.clasificar(R.a_pixeles(T.mano(n, 0.5, 0.5), aj), aj)  # noqa: E731
        self.assertEqual(clase("pinza_010"), R.PINZA)
        self.assertEqual(clase("pinza_020"), R.PINZA)
        # Entra por debajo del 25 %: a 30 % todavía no es pinza.
        self.assertNotEqual(clase("pinza_030"), R.PINZA)
        # El puño también junta las puntas (0,20 en la imagen real) pero con los dedos doblados: no es pinza.
        self.assertEqual(clase("puno"), R.PUNO)
        self.assertEqual(clase("abierta"), R.ABIERTA)
        for esc in (0.5, 2.0):
            q = R.a_pixeles(T.mano("pinza", 0.5, 0.5, 0.2 * esc), aj)
            self.assertEqual(R.clasificar(q, aj), R.PINZA, f"escala {esc}")

    def test_entra_al_25_y_suelta_al_40(self):
        s = secuencia(mover=True).armar(0.4)
        s.quieta("pinza", 0.6, 0.4)
        self.assertEqual([e["fase"] for e in arrastres(s)], ["inicio"])
        # Entre 25 % y 40 % sigue agarrada (un temblor no la suelta).
        s.quieta("pinza_035", 0.6, 0.4)
        self.assertEqual([e["fase"] for e in arrastres(s)], ["inicio"])
        s.quieta("pinza_045", 0.3, 0.4)
        fin = arrastres(s, "fin")
        self.assertEqual(len(fin), 1)
        self.assertEqual(fin[0]["motivo"], "soltar")

    def test_agarra_aunque_la_pinza_parpadee(self):
        """Como en la cámara real: la pinza 2 de cada 3 cuadros y un cuadro con las puntas a 0,35 (sin votación)."""
        s = secuencia(mover=True).armar(0.4)
        for _ in range(4):
            s.quieta("pinza", 2 * T.DT, 0.4).quieta("pinza_035", T.DT, 0.4)
        self.assertEqual(len(arrastres(s, "inicio")), 1)

    def test_un_cuadro_suelto_de_pinza_no_agarra(self):
        s = secuencia(mover=True).armar(0.4)
        for _ in range(6):
            s.quieta("pinza", T.DT, 0.4).quieta(R.ABIERTA, 2 * T.DT, 0.4)
        self.assertEqual(arrastres(s), [])

    def test_a_30_no_agarra(self):
        s = secuencia(mover=True).armar(0.4).quieta("pinza_030", 1.5, 0.4)
        self.assertEqual(arrastres(s), [])

    def test_agarra_tras_0_3_s_quieta(self):
        s = secuencia(mover=True).armar(0.4).quieta("pinza", 0.2, 0.4)
        self.assertEqual(arrastres(s), [])
        s.quieta("pinza", 0.4, 0.4)
        self.assertEqual(len(arrastres(s, "inicio")), 1)

    def test_apagada_de_fabrica(self):
        s = T.Secuencia().armar(0.4).quieta("pinza", 1.0, 0.4).mover("pinza", (0.4, 0.5), (0.7, 0.5), 0.5)
        self.assertEqual(arrastres(s), [])
        self.assertEqual(s.gestos(), [])

    def test_sin_armar_no_agarra(self):
        s = secuencia(mover=True).quieta("pinza", 2.0, 0.4)
        self.assertEqual(arrastres(s), [])

    def test_en_la_practica_se_reconoce_aunque_este_apagada(self):
        s = T.Secuencia()
        s.r.practica = True
        s.armar(0.4).quieta("pinza", 0.6, 0.4)
        self.assertEqual(len(arrastres(s, "inicio")), 1)


class Criterio34Arrastre(unittest.TestCase):
    """El motor cuenta cuánto se movió la mano; el panel lo pasa a píxeles (2,5 tamaños de mano = el ancho)."""

    def test_mover_y_soltar(self):
        s = secuencia(mover=True).armar(0.4)
        s.quieta("pinza", 0.5, 0.4, 0.5)
        s.mover("pinza", (0.4, 0.5), (0.6, 0.4), 0.5)
        s.quieta("pinza", 0.5, 0.6, 0.4)
        s.quieta("pinza_060", 0.2, 0.6, 0.4)
        mueve = arrastres(s, "mueve")
        self.assertGreaterEqual(len(mueve), 5, "la ventana sigue a la mano mientras se mueve")
        fin = arrastres(s, "fin")[0]
        # Esperado: 0,2 del ancho (64 px de cámara) y -0,1 del alto (-24 px), con la mano de 48 px.
        ex, ey = 0.2 * T.ANCHO / (0.2 * T.ALTO), -0.1 * T.ALTO / (0.2 * T.ALTO)
        self.assertLess(abs(fin["dx"] - ex) * PX_POR_TAM, 20, fin)
        self.assertLess(abs(fin["dy"] - ey) * PX_POR_TAM, 20, fin)
        # Y la última posición que vio el panel antes de soltar está igual de cerca.
        self.assertLess(abs(mueve[-1]["dx"] - ex) * PX_POR_TAM, 20)

    def test_la_mano_quieta_no_mueve_la_ventana(self):
        """Zona muerta y suavizado: el temblor de los puntos (±1,5 px) no produce ningún movimiento."""
        s = secuencia(mover=True).armar(0.4)
        s.quieta("pinza", 0.5, 0.4, 0.5)
        con_ruido(s, "pinza", 3.0, 0.4, 0.5, px=1.5)
        self.assertEqual(arrastres(s, "mueve"), [])

    def test_quieta_despues_de_mover_no_tiembla(self):
        s = secuencia(mover=True).armar(0.4)
        s.quieta("pinza", 0.5, 0.4, 0.5).mover("pinza", (0.4, 0.5), (0.6, 0.5), 0.4)
        con_ruido(s, "pinza", 1.0, 0.6, 0.5, px=1.5)   # en menos de 1 s se asienta
        n = len(arrastres(s, "mueve"))
        con_ruido(s, "pinza", 3.0, 0.6, 0.5, px=1.5, semilla=2)
        self.assertEqual(len(arrastres(s, "mueve")), n, "la ventana no tiembla con la mano quieta")

    def test_movimiento_rapido_sin_atraso(self):
        """Un movimiento de 0,3 s: el filtro no lo frena (al terminar, la ventana ya llegó a menos de 20 px)."""
        s = secuencia(mover=True).armar(0.3)
        s.quieta("pinza", 0.5, 0.3, 0.5).mover("pinza", (0.3, 0.5), (0.7, 0.5), 0.3).quieta("pinza", 0.2, 0.7, 0.5)
        ultimo = arrastres(s, "mueve")[-1]
        esperado = 0.4 * T.ANCHO / (0.2 * T.ALTO)
        self.assertLess(abs(ultimo["dx"] - esperado) * PX_POR_TAM, 20, ultimo)

    def test_mientras_arrastra_no_hay_otros_gestos(self):
        s = secuencia(mover=True, desplazar=True).armar(0.4)
        s.quieta("pinza", 0.5, 0.4).mover("pinza", (0.4, 0.5), (0.8, 0.5), 0.3).mover("pinza", (0.8, 0.5), (0.8, 0.2), 0.3)
        self.assertEqual(s.gestos(), [])

    def test_la_ventana_de_gestos_no_vence_arrastrando(self):
        s = secuencia(mover=True).armar(0.4).quieta("pinza", 0.5, 0.4)
        s.mover("pinza", (0.4, 0.5), (0.5, 0.5), 3.0).mover("pinza", (0.5, 0.5), (0.4, 0.5), 3.0)
        self.assertNotIn("desarmado", s.tipos())
        self.assertEqual(arrastres(s, "fin"), [])


class Criterio36ManoPerdida(unittest.TestCase):
    def test_aguanta_la_ausencia(self):
        s = secuencia(mover=True).armar(0.4)
        s.quieta("pinza", 0.5, 0.4).mover("pinza", (0.4, 0.5), (0.55, 0.5), 0.3).nada(0.6)
        self.assertEqual(arrastres(s, "fin"), [])
        s.mover("pinza", (0.55, 0.5), (0.6, 0.5), 0.2)
        self.assertEqual(arrastres(s, "fin"), [])
        self.assertGreater(len(arrastres(s, "mueve")), 0)

    def test_si_no_vuelve_queda_donde_esta(self):
        s = secuencia(mover=True).armar(0.4)
        s.quieta("pinza", 0.5, 0.4).mover("pinza", (0.4, 0.5), (0.6, 0.5), 0.3).quieta("pinza", 0.3, 0.6).nada(2.4)
        fin = arrastres(s, "fin")
        self.assertEqual(len(fin), 1)
        self.assertEqual(fin[0]["motivo"], "perdida")
        # El panel recibe dónde quedó (lo último que vio), para no moverla más y ofrecer "Volver a su lugar".
        self.assertAlmostEqual(fin[0]["dx"], arrastres(s, "mueve")[-1]["dx"], delta=0.05)


class ManoPerdidaYVuelve(unittest.TestCase):
    def test_vuelve_en_otro_lugar_y_sigue_desde_donde_quedo(self):
        s = secuencia(mover=True).armar(0.4)
        s.quieta("pinza", 0.5, 0.4, 0.5).mover("pinza", (0.4, 0.5), (0.55, 0.5), 0.3).quieta("pinza", 0.6, 0.55, 0.5)
        antes = arrastres(s, "mueve")[-1]["dx"]
        # Se pierde 1,2 s (de noche, la mano movida) y reaparece más a la izquierda: la ventana no salta.
        s.nada(1.2).quieta("pinza", 0.8, 0.3, 0.5)
        self.assertEqual(arrastres(s, "fin"), [])
        despues = arrastres(s, "mueve")[-1]["dx"] if len(arrastres(s, "mueve")) else antes
        self.assertAlmostEqual(despues, antes, delta=0.15)
        # Y sigue moviéndola desde ahí.
        s.mover("pinza", (0.3, 0.5), (0.45, 0.5), 0.3).quieta("pinza", 0.6, 0.45, 0.5)
        self.assertGreater(arrastres(s, "mueve")[-1]["dx"], antes + 0.4)


class Criterio38PunoNoCierra(unittest.TestCase):
    def test_cerrar_la_mano_suelta_y_no_cierra(self):
        s = secuencia(mover=True).armar(0.4)
        s.quieta("pinza", 0.5, 0.4).mover("pinza", (0.4, 0.5), (0.6, 0.5), 0.3)
        s.quieta(R.PUNO, 3.0, 0.6)
        fin = arrastres(s, "fin")
        self.assertEqual([e["motivo"] for e in fin], ["puno"])
        self.assertNotIn(R.CERRAR_VENTANA, s.gestos())
        self.assertEqual(eventos(s, "cerrar"), [], "ni siquiera empieza la cuenta del puño")

    def test_despues_de_abrir_la_mano_el_puno_vuelve_a_cerrar(self):
        s = secuencia(mover=True).armar(0.4)
        s.quieta("pinza", 0.5, 0.4).quieta(R.PUNO, 0.5, 0.4).quieta(R.ABIERTA, 0.5, 0.4)
        s.quieta(R.PUNO, 1.8, 0.4)
        self.assertEqual(s.gestos(), [R.CERRAR_VENTANA])


class Criterio39Desplazar(unittest.TestCase):
    def barrido(self, s, y0, y1, x0=0.5, x1=0.5, quieta=0.2):
        s.quieta(R.DOS_DEDOS, 0.2, x0, y0).mover(R.DOS_DEDOS, (x0, y0), (x1, y1), 0.3).quieta(R.DOS_DEDOS, quieta, x1, y1)
        return s

    def test_abajo_y_arriba(self):
        s = self.barrido(secuencia(desplazar=True).armar(0.5, 0.35), 0.35, 0.65)
        self.assertEqual(s.gestos(), [R.DESPLAZAR_ABAJO])
        self.assertEqual(eventos(s, "gesto")[0]["muescas"], 5)
        s = self.barrido(secuencia(desplazar=True).armar(0.5, 0.65), 0.65, 0.35)
        self.assertEqual(s.gestos(), [R.DESPLAZAR_ARRIBA])

    def test_en_diagonal_nada(self):
        s = self.barrido(secuencia(desplazar=True).armar(0.35, 0.35), 0.35, 0.65, 0.35, 0.65)
        self.assertEqual(s.gestos(), [])

    def test_despues_del_barrido_no_hay_pausa(self):
        s = self.barrido(secuencia(desplazar=True).armar(0.5, 0.35), 0.35, 0.65, quieta=1.5)
        self.assertNotIn(R.PLAY_PAUSA, s.gestos())
        self.assertEqual(set(s.gestos()), {R.DESPLAZAR_ABAJO})

    def test_sostenido_sigue_despacio_y_para_al_volver(self):
        s = self.barrido(secuencia(desplazar=True).armar(0.5, 0.35), 0.35, 0.65, quieta=1.5)
        g = eventos(s, "gesto")
        sostenidos = [e for e in g if e.get("sostenido")]
        self.assertTrue(4 <= len(sostenidos) <= 5, len(sostenidos))
        self.assertTrue(all(e["muescas"] == 1 for e in sostenidos))
        n = len(g)
        # Vuelve al centro: se detiene, y la vuelta no es un barrido hacia arriba.
        s.mover(R.DOS_DEDOS, (0.5, 0.65), (0.5, 0.35), 0.3).quieta(R.DOS_DEDOS, 1.0, 0.5, 0.35)
        self.assertEqual(len(eventos(s, "gesto")), n, s.gestos()[n:])

    def test_apagado_de_fabrica(self):
        s = self.barrido(T.Secuencia().armar(0.5, 0.35), 0.35, 0.65, quieta=1.0)
        self.assertEqual(s.gestos(), [], "ni desplaza ni pausa")

    def test_a_los_lados_sigue_siendo_pista(self):
        s = T.Secuencia().armar(0.4)
        s.r.ajustar(desplazar=True)
        s.quieta(R.DOS_DEDOS, 0.2, 0.4).mover(R.DOS_DEDOS, (0.4, 0.5), (0.75, 0.5), 0.3).quieta(R.DOS_DEDOS, 0.1, 0.75)
        self.assertEqual(s.gestos(), [R.PISTA_SIGUIENTE])


class Criterio40Atajos(unittest.TestCase):
    def test_un_dedo_0_6_s_si_0_4_no(self):
        s = secuencia(atajos=(1, 3)).armar().quieta("indice", 0.6 + DT)
        self.assertEqual(s.gestos(), ["atajo_1"])
        inicio = [e for e in eventos(s, "atajo") if e["fase"] == "inicio"]
        self.assertEqual(len(inicio), 1)
        self.assertLess(inicio[0]["t"], eventos(s, "gesto")[0]["t"], "la isla avisa antes de abrir")
        for seg in (0.4, 0.53):
            s = secuencia(atajos=(1, 3)).armar().quieta("indice", seg).nada(1.0)
            self.assertEqual(s.gestos(), [], seg)

    def test_bajar_la_mano_cancela(self):
        s = secuencia(atajos=(1, 3)).armar().quieta("indice", 0.4).nada(1.0)
        fases = [e["fase"] for e in eventos(s, "atajo")]
        self.assertEqual(fases, ["inicio", "cancelado"])

    def test_tres_dedos(self):
        s = secuencia(atajos=(1, 3)).armar().quieta("tres_dedos", 0.7)
        self.assertEqual(s.gestos(), ["atajo_3"])

    def test_sostener_no_repite(self):
        s = secuencia(atajos=(1, 3)).armar().quieta("tres_dedos", 3.0)
        self.assertEqual(s.gestos(), ["atajo_3"])

    def test_cuatro_apagado_no_hace_nada(self):
        s = secuencia(atajos=(1, 3)).armar().quieta("cuatro_dedos", 1.5)
        self.assertEqual(s.gestos(), [])
        self.assertEqual(eventos(s, "atajo"), [])
        s = secuencia(atajos=(1, 3, 4)).armar().quieta("cuatro_dedos", 0.7)
        self.assertEqual(s.gestos(), ["atajo_4"])

    def test_de_palma_a_dos_dedos_no_dispara_atajos(self):
        """Al pasar de la palma a dos dedos la mano muestra un instante tres dedos: eso no cuenta."""
        s = secuencia(atajos=(1, 3, 4)).armar()
        s.quieta("palma_a_dos", 2 * DT).quieta(R.DOS_DEDOS, 0.8)
        self.assertEqual(s.gestos(), [R.PLAY_PAUSA])
        self.assertEqual(eventos(s, "atajo"), [])

    def test_apagados_de_fabrica(self):
        for pose in ("indice", "tres_dedos", "cuatro_dedos"):
            s = T.Secuencia().armar().quieta(pose, 1.5)
            self.assertEqual(s.gestos(), [], pose)

    def test_sin_armar_nada(self):
        for pose in ("indice", "tres_dedos"):
            s = secuencia(atajos=(1, 3, 4)).quieta(pose, 2.0)
            self.assertEqual(s.eventos, [], pose)


class LosSieteDeSiempreConTodoPrendido(unittest.TestCase):
    """Prender las familias nuevas no cambia los gestos de la v1."""

    def test_v1_igual(self):
        todo = dict(mover=True, desplazar=True, atajos=(1, 3, 4))
        s = secuencia(**todo).armar(0.4)
        s.mover(R.ABIERTA, (0.4, 0.5), (0.75, 0.5), 0.3).quieta(R.ABIERTA, 0.2, 0.75)
        self.assertEqual(s.gestos(), [R.VENTANA_SIGUIENTE])
        self.assertEqual(secuencia(**todo).armar().quieta(R.PUNO, 1.8).gestos(), [R.CERRAR_VENTANA])
        self.assertEqual(secuencia(**todo).armar().quieta(R.DOS_DEDOS, 0.8).gestos(), [R.PLAY_PAUSA])
        g = secuencia(**todo).armar().quieta(R.PULGAR_ARRIBA, 1.2).gestos()
        self.assertTrue(set(g) == {R.VOLUMEN_SUBE} and 2 <= len(g) <= 4, g)


if __name__ == "__main__":
    unittest.main()
