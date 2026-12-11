"""Pruebas de nexos-oido sin micrófono ni Vosk (docs/voz-eco-interrupcion-spec.md, partes A, B y C).

La escucha entera (Servicio) corre sobre audio fabricado con el reloj simulado (SistemaSimulado): ruido de cuarto,
tramos de "voz" y un detector falso que "oye" la frase a los 300 ms de voz. Así se prueban las salidas de una toma
(ceros a mitad de una toma, fin de pw-record, guardián por reloj, pausa, bloqueo, apagado), el audio que vuelve como
estaba, la elección de la fuente con y sin cancelación de eco y la regla estricta sin cancelación.

Correr: python3 -m unittest discover -s flake/panel/pruebas -v      (hace falta numpy)
Con Vosk y una frase de verdad (opcional): NEXOS_LIBVOSK=... NEXOS_VOSK_MODELO=... NEXOS_OIDO_FRASE=frase.wav
  (la frase: "Hola Nexo, ¿qué hora es?" en WAV de 16 kHz mono con ruido de fondo y 1,5 s antes; ver banco_voz.py)
"""
from __future__ import annotations

import importlib.util
import os
import sys
import tempfile
import threading
import time
import unittest

import numpy as np

AQUI = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("nexos_oido", os.path.join(AQUI, "..", "scripts", "nexos-oido.py"))
O = importlib.util.module_from_spec(_spec)
sys.modules["nexos_oido"] = O
_spec.loader.exec_module(O)
O.log = lambda msg: None   # el registro del servicio no ensucia la salida de las pruebas

TASA = O.TASA


def silabas(rng, n, base):
    """Un fondo como un video (alguien habla sobre música): ruido con una envolvente que sube y baja unas 4 veces por
    segundo y una sílaba de cada diez más fuerte. Como el video del banco medido en el equipo de prueba: cerca del 5 % de
    los marcos pasa 2 veces la mediana (el video real, 4 %)."""
    t = np.arange(n) / TASA
    fase = rng.uniform(0, 6)
    env = np.clip(0.55 + 0.45 * np.sin(2 * np.pi * 4.1 * t + fase) * np.sin(2 * np.pi * 0.7 * t + 1.0), 0.15, 1.2)
    silaba = np.floor((2 * np.pi * 4.1 * t + fase) / (2 * np.pi)).astype(int)
    return rng.normal(0, base, n) * env * np.where(silaba % 10 == 2, 2.2, 1.0)


def audio(*tramos) -> bytes:
    """("ruido", s) cuarto tranquilo · ("voz", s) alguien habla · ("ceros", s) ceros exactos ·
    ("fondo", s, nivel) un video de fondo · ("voz+fondo", s, voz, fondo) alguien habla con el video de fondo.
    Los niveles son los del banco con micrófono virtual del 9-dic: la frase a 3904, el video a 933 y a 2176."""
    rng = np.random.default_rng(7)
    partes = []
    for tipo, s, *niv in tramos:
        n = int(round(s * TASA))
        if tipo == "ruido":
            partes.append(rng.normal(0, 30, n))
        elif tipo == "voz":
            partes.append(rng.normal(0, 1500, n))
        elif tipo == "fondo":
            partes.append(silabas(rng, n, niv[0]) + rng.normal(0, 30, n))
        elif tipo == "musica":
            partes.append(rng.normal(0, niv[0], n) * (1 + 0.1 * np.sin(2 * np.pi * 2.0 * np.arange(n) / TASA)))
        elif tipo == "voz+musica":
            t = np.arange(n) / TASA
            partes.append(np.sqrt(2) * niv[0] * np.sin(2 * np.pi * TONO * t)
                          + rng.normal(0, niv[1], n) * (1 + 0.1 * np.sin(2 * np.pi * 2.0 * t)))
        elif tipo == "voz+fondo":
            # La voz de la persona es un tono de 600 Hz (el detector de tono de abajo la distingue del video).
            t = np.arange(n) / TASA
            partes.append(np.sqrt(2) * niv[0] * np.sin(2 * np.pi * TONO * t) + silabas(rng, n, niv[1]))
        else:
            partes.append(np.zeros(n))
    return np.clip(np.concatenate(partes), -32767, 32767).astype("<i2").tobytes()


TONO = 600.0


class DetectorTono:
    """Hace de Vosk distinguiendo la persona del video: "oye" la frase cuando `marcos` marcos seguidos traen sobre todo el
    tono de la persona (la puerta de energía es la que decide si llega a escuchar). `palabras_en_fondo`: el peor caso,
    oye "palabras" después de "nexo" también en el fondo (la voz del video)."""

    def __init__(self, marcos=6, palabras_en_fondo=False):
        self.marcos, self.palabras_en_fondo = marcos, palabras_en_fondo
        self.n = 0
        self.fin_de_frase = False

    @staticmethod
    def es_persona(pcm) -> bool:
        x = np.frombuffer(pcm, dtype="<i2").astype(np.float64)
        if not len(x) or not x.any():
            return False
        t = np.arange(len(x)) / TASA
        a = (2 / len(x)) * abs(np.sum(x * np.exp(-2j * np.pi * TONO * t)))
        return (a * a / 2) / np.mean(x * x) > 0.4

    def reiniciar(self):
        self.n = 0

    def alimentar(self, pcm):
        self.n = self.n + 1 if self.es_persona(pcm) else 0
        return {"tipo": "parcial", "conf": 1.0, "despues": 0} if self.n >= self.marcos else None

    def cerrar(self):
        self.n = 0
        return None

    def despues(self, pcm):
        return 1 if self.palabras_en_fondo or self.es_persona(pcm) else 0


class DetectorFalso:
    """Hace de Vosk: "oye" la frase al marco `marcos` desde que abre la puerta. `al_cerrar`: lo que da al cerrar la frase
    (un final). `sigue`: palabras que oye después de "nexo" mientras sigue escuchando la orden."""

    def __init__(self, marcos=6, tipo="parcial", conf=1.0, despues=0, al_cerrar=None, sigue=1):
        self.marcos, self.tipo, self.conf, self.despues_n, self.al_cerrar, self.sigue = marcos, tipo, conf, despues, al_cerrar, sigue
        self.n = 0
        self.fin_de_frase = False

    def reiniciar(self):
        self.n = 0

    def alimentar(self, pcm):
        self.n += 1
        if self.marcos and self.n % self.marcos == 0:
            return {"tipo": self.tipo, "conf": self.conf, "despues": self.despues_n}
        return None

    def cerrar(self):
        self.n = 0
        return dict(self.al_cerrar) if self.al_cerrar else None

    def despues(self, pcm):
        return self.sigue


def correr(pcm: bytes, detector=None, eco=False, **opciones):
    sim = O.SistemaSimulado(pcm, imprimir=False, eco=eco, **opciones)
    srv = O.Servicio(None, sim, detector=detector or (lambda: DetectorFalso()), eco=eco is not False)
    sim.servicio = srv
    try:
        srv.correr()
    except O.FinDelArchivo:
        pass
    return sim, srv


def momentos(sim, tipo):
    return [t for t, k, _ in sim.avisos if k == tipo]


def motivos(sim):
    return [d.get("motivo") for _, k, d in sim.avisos if k == "cancelada"]


def eventos(sim, texto):
    return [t for t, e in sim.eventos if e == texto]


# Hola Nexo a los 1,5 s (con 0,7 s de arranque y piso antes) y la orden de corrido.
PREVIO = ("ruido", 1.5)


class TomaNormal(unittest.TestCase):
    def test_con_pedido_termina_por_silencio_medido_con_reloj(self):
        sim, srv = correr(audio(PREVIO, ("voz", 2.0), ("ruido", 4.0)))
        det = momentos(sim, "grabando")
        self.assertEqual(len(det), 1)
        self.assertEqual(len(sim.ordenes), 1, sim.eventos)
        fin = [t for t, e in sim.eventos if e.startswith("panel: orden")][0]
        # La voz termina a los 3,5 s; la toma cierra 1,2 s después (24 marcos), con el reloj.
        self.assertAlmostEqual(fin, 3.5 + O.SILENCIO_FIN_S, delta=0.11)
        self.assertEqual(motivos(sim), [])
        self.assertTrue(sim.sonando)

    def test_hola_nexo_y_nada_mas_cancela_a_los_5_s(self):
        sim, srv = correr(audio(PREVIO, ("voz", 0.5), ("ruido", 8.0)), detector=lambda: DetectorFalso(sigue=0))
        det = momentos(sim, "grabando")[0]
        self.assertEqual(motivos(sim), ["sin_orden"])
        self.assertAlmostEqual(momentos(sim, "cancelada")[0] - det, O.SIN_VOZ_S, delta=0.11)
        self.assertEqual(sim.ordenes, [])
        self.assertEqual(eventos(sim, "tono cancelado"), momentos(sim, "cancelada"))
        self.assertTrue(sim.sonando)

    def test_tope_de_15_s_con_voz_sin_parar(self):
        # Habla de corrido: tramos de 0,4 s con pausas de 0,6 s (menos que el silencio de cierre).
        sim, srv = correr(audio(PREVIO, *([("voz", 0.4), ("ruido", 0.6)] * 18), ("ruido", 2.0)))
        det = momentos(sim, "grabando")[0]
        fin = [t for t, e in sim.eventos if e.startswith("panel: orden")][0]
        self.assertAlmostEqual(fin - det, O.MAX_ORDEN_S, delta=0.11)
        self.assertEqual(motivos(sim), [])


class ConFondo(unittest.TestCase):
    """Puerta de energía y toma con un video de fondo (9-dic: 0 de 10 y 2 de 10 en el equipo de prueba con música)."""

    def correr_fondo(self, fondo, despues=(), palabras_en_fondo=False, frase=0.5, previo=4.0):
        # El video ya suena al abrir el micrófono; "Hola Nexo" desde `previo` (se detecta en "nexo", 0,3 s después).
        return correr(audio(("fondo", previo, fondo), ("voz+fondo", frase, 3904, fondo), *despues),
                      detector=lambda: DetectorTono(palabras_en_fondo=palabras_en_fondo))

    def test_hola_nexo_en_silencio_fondo_bajo_y_fondo_alto(self):
        for fondo in (933, 2176):
            sim, _ = self.correr_fondo(fondo, (("fondo", 7.0, fondo),), frase=1.0)
            det = momentos(sim, "grabando")
            self.assertTrue(det, f"fondo {fondo}: no abrió la puerta")
            self.assertTrue(4.0 <= det[0] <= 5.2, (fondo, det))   # durante la frase
        sim, _ = correr(audio(PREVIO, ("voz", 1.0), ("ruido", 7.0)), detector=lambda: DetectorFalso(sigue=0))
        self.assertEqual(len(momentos(sim, "grabando")), 1)

    def test_que_fondo_habla(self):
        """La toma cambia solo con un fondo que habla (entre el 2 y el 15 % del fondo pasa el umbral de voz): con el cuarto
        tranquilo, una música pareja o una persona que habla todo el tiempo la toma es la de antes; con el video, es la toma
        con fondo."""
        casos = {"ruido": (("ruido", 6.0),), "musica pareja": (("musica", 6.0, 2000),), "video": (("fondo", 6.0, 933),),
                 "persona": tuple([("voz", 0.4), ("ruido", 0.6)] * 6)}
        habla = {}
        for nombre, tramos in casos.items():
            cad = O.Cadena()
            pcm = audio(*tramos)
            for i in range(0, len(pcm) - O.MARCO * 2 + 1, O.MARCO * 2):
                _, nivel = cad.procesar(pcm[i:i + O.MARCO * 2])
                cad.hay_voz(nivel)
            habla[nombre] = O.FONDO_CON_VOZ < cad.voz_en_fondo(cad.fondo_antes()) <= O.FONDO_ES_VOZ
        self.assertEqual(habla, {"ruido": False, "musica pareja": False, "video": True, "persona": False})

    def test_el_fondo_nunca_va_como_pedido(self):
        """Hola Nexo y nada más, con el video sonando: aunque se oigan "palabras", el audio del fondo no se manda."""
        for fondo in (933, 2176):
            # El video suena hace 8 s: la toma con fondo necesita al menos 2 s de fondo medido antes de la frase.
            sim, _ = self.correr_fondo(fondo, (("fondo", 12.0, fondo),), palabras_en_fondo=True, previo=8.0)
            self.assertTrue(momentos(sim, "grabando"), fondo)
            self.assertEqual(sim.ordenes, [], f"fondo {fondo}: mandó el fondo como pedido")
            self.assertEqual(motivos(sim), ["sin_orden"], fondo)

    def test_la_orden_sobre_el_fondo_termina_al_volver_al_fondo(self):
        for fondo in (933, 2176):
            sim, _ = self.correr_fondo(fondo, (("voz+fondo", 2.0, 3904, fondo), ("fondo", 10.0, fondo)), previo=8.0)
            self.assertEqual(len(sim.ordenes), 1, f"fondo {fondo}: {sim.eventos[-6:]}")
            fin = [t for t, e in sim.eventos if e.startswith("panel: orden")][0]
            # La orden termina a los 10,5 s; la toma cierra al volver al fondo (1,2 s de silencio y alguna sílaba fuerte del
            # video en el medio), mucho antes del tope de 8 s desde la detección (16,3 s).
            self.assertLess(fin, 10.5 + O.SILENCIO_FIN_S + 1.0, (fondo, fin))


class SalidasDeLaToma(unittest.TestCase):
    """Criterios 13 a 16: toda toma que no termina bien sale por abortar_toma()."""

    def toma(self, **opciones):
        # La persona sigue hablando hasta los 5,5 s: la toma está abierta cuando llega cada salida (a los 2,8 s).
        return correr(audio(PREVIO, ("voz", 4.0), ("ruido", 25.0)), detector=lambda: DetectorFalso(sigue=0), **opciones)

    def comun(self, sim, motivo):
        self.assertEqual(motivos(sim), [motivo], sim.eventos)
        self.assertEqual(sim.ordenes, [], "el audio de una toma cancelada no va a whisper")
        self.assertTrue(sim.sonando, "lo que sonaba vuelve como estaba")
        cancel = momentos(sim, "cancelada")[0]
        vuelve = eventos(sim, "audio como estaba")[0]
        tono = eventos(sim, "tono cancelado")[0]
        self.assertLessEqual(vuelve, tono)
        self.assertLessEqual(tono, cancel)
        return cancel

    def test_silenciar_con_la_tecla(self):   # criterio 13
        det = 1.5 + 0.3
        sim, srv = self.toma(ceros_desde=det + 1.0)
        cancel = self.comun(sim, "silenciado")
        self.assertLess(cancel - (det + 1.0), 1.5)
        self.assertEqual(srv.estado, "silenciado")
        self.assertIn("silenciado", [e for _, e in sim.estados])

    def test_ceros_que_wpctl_no_ve(self):
        det = 1.8
        sim, srv = self.toma(ceros_desde=det + 1.0, silenciado=lambda t: False)
        cancel = self.comun(sim, "silencio_digital")
        self.assertAlmostEqual(cancel - (det + 1.0), 0.3, delta=0.11)

    def test_silencio_de_un_lsb_con_la_cancelacion(self):
        det = 1.8
        sim, srv = self.toma(casi_ceros_desde=det + 1.0)
        cancel = self.comun(sim, "silencio_digital")
        self.assertAlmostEqual(cancel - (det + 1.0), 1.0, delta=0.11)

    def test_silencio_visto_por_wpctl_antes_de_los_ceros(self):
        # La tecla se mira cada 500 ms en la toma aunque el micrófono no dé ceros.
        det = 1.8
        sim, srv = self.toma(silenciado=lambda t: t >= det + 1.0)
        cancel = self.comun(sim, "silenciado")
        self.assertLessEqual(cancel - (det + 1.0), O.MIRAR_SILENCIO_TOMA_S + 0.11)

    def test_sin_reproductor_vuelve_el_volumen(self):   # criterio 14
        sim, srv = self.toma(ceros_desde=2.8, reproductores=())
        self.comun(sim, "silenciado")

    def test_pausa_con_super_mayus_m(self):   # criterio 15
        sim, srv = self.toma(pausa_desde=2.8)
        cancel = self.comun(sim, "pausa")
        self.assertLess(cancel - 2.8, 2.0)
        self.assertEqual(srv.estado, "pausa")

    def test_pantalla_bloqueada(self):   # criterio 15
        sim, srv = self.toma(bloqueo_desde=2.8)
        cancel = self.comun(sim, "bloqueada")
        self.assertLess(cancel - 2.8, 2.0)

    def test_pw_record_termina(self):   # criterio 15
        sim, srv = self.toma(corte=2.8)
        cancel = self.comun(sim, "pw-record")
        self.assertLess(cancel - 2.8, 0.2)
        self.assertGreaterEqual(len(sim.aperturas), 2, "se vuelve a abrir el micrófono")

    def test_pw_record_vivo_sin_audio(self):
        sim, srv = self.toma(sin_datos=2.8)
        cancel = self.comun(sim, "sin_datos")
        self.assertLess(cancel - 2.8, O.SIN_DATOS_S + 0.6)

    def test_apagar_la_escucha(self):   # criterio 15: parar el servicio desde el panel
        sim, srv = self.toma(apagar_desde=2.8)
        self.comun(sim, "apagada")

    def test_senal_de_parar(self):   # criterio 15: systemctl stop (SIGTERM)
        pcm = audio(PREVIO, ("voz", 4.0), ("ruido", 25.0))
        sim = O.SistemaSimulado(pcm, imprimir=False)
        srv = O.Servicio(None, sim, detector=lambda: DetectorFalso(sigue=0), eco=False)
        original = sim.bloqueada

        def bloqueada():
            if sim.t >= 2.8:
                raise SystemExit(0)   # lo que hace el manejador de SIGTERM
            return original()
        sim.bloqueada = bloqueada
        with self.assertRaises(SystemExit):
            srv.correr()
        self.comun(sim, "parado")

    def test_guardian_por_reloj(self):   # la toma deja de avanzar: a los 17 s se cancela igual
        sim, srv = self.toma(trabar=2.0)
        cancel = self.comun(sim, "guardian")
        self.assertAlmostEqual(cancel - momentos(sim, "grabando")[0], O.GUARDIAN_S, delta=0.15)

    def test_al_sacar_el_silencio_vuelve_a_escuchar(self):   # criterio 17
        pcm = audio(PREVIO, ("voz", 1.0), ("ruido", 6.0), ("voz", 1.0), ("ruido", 6.0))
        sim, srv = correr(pcm, detector=lambda: DetectorFalso(sigue=0),
                          silenciado=lambda t: 2.8 <= t < 5.0, ceros_desde=None)
        self.assertEqual(motivos(sim)[0], "silenciado")
        reabre = [t for t, o in sim.aperturas if t > 5.0]
        self.assertTrue(reabre and reabre[0] - 5.0 < 10.0, sim.aperturas)
        self.assertEqual(len(momentos(sim, "grabando")), 2, "la frase siguiente se detecta")


class AudioComoEstaba(unittest.TestCase):
    def test_lo_pausado_por_un_proceso_muerto_vuelve_al_arrancar(self):   # kill -9 en la toma (criterio 16)
        sim = O.SistemaSimulado(audio(("ruido", 2.0)), imprimir=False)
        sim.pausado_guardado = {"reproductores": ["musica"], "volumen": None}
        sim.sonando = False
        srv = O.Servicio(None, sim, detector=lambda: DetectorFalso(marcos=0), eco=False)
        try:
            srv.correr()
        except O.FinDelArchivo:
            pass
        self.assertTrue(sim.sonando)
        self.assertIsNone(sim.pausado_guardado)

    def test_al_parar_vuelve_lo_de_una_orden_en_curso(self):
        """systemctl stop mientras whisper transcribe: la orden sigue en el panel, pero lo que sonaba vuelve ya."""
        sim = O.SistemaSimulado(audio(("ruido", 2.0)), imprimir=False, apagar_desde=0.0)
        sim.sonando = False
        srv = O.Servicio(None, sim, detector=lambda: DetectorFalso(marcos=0), eco=False)
        srv.en_vuelo = [{"pausado": {"reproductores": ["video"], "volumen": None}, "hilo": None}]
        self.assertEqual(srv.correr(), 0)
        self.assertTrue(sim.sonando)
        self.assertEqual(len(eventos(sim, "audio como estaba")), 1)

    def test_el_audio_se_devuelve_una_sola_vez(self):
        sim = O.SistemaSimulado(b"", imprimir=False)
        srv = O.Servicio(None, sim, detector=lambda: DetectorFalso(), eco=False)
        toma = {"pausado": {"reproductores": ["video"], "volumen": None}, "hilo": None}
        srv._devolver_audio(toma)
        srv._devolver_audio(toma)
        self.assertEqual(len(eventos(sim, "audio como estaba")), 1)

    def test_cancelar_antes_de_terminar_de_pausar(self):
        """Si la toma se cancela mientras el hilo todavía está pausando, se espera a que pause y recién ahí se
        reanuda: si no, lo que sonaba quedaría en pausa."""
        reanudado = []

        class Sim(O.SistemaSimulado):
            def esperar(self, hilo, tope):
                hilo.join(tope)

            def reanudar_audio(self, estado):
                reanudado.append(estado)
        sim = Sim(b"", imprimir=False)
        srv = O.Servicio(None, sim, detector=lambda: DetectorFalso(), eco=False)
        toma = {"pausado": None, "hilo": None}

        def pausar():
            time.sleep(0.2)
            toma["pausado"] = {"reproductores": ["video"], "volumen": None}
        toma["hilo"] = threading.Thread(target=pausar)
        toma["hilo"].start()
        srv._devolver_audio(toma)
        self.assertEqual(reanudado, [{"reproductores": ["video"], "volumen": None}])


class CancelacionDeEco(unittest.TestCase):
    """Parte A: graba de la fuente sin eco si existe; si se cae, del micrófono real con el estado sin_eco."""

    def test_con_la_cancelacion_graba_de_su_fuente(self):
        sim, srv = correr(audio(("ruido", 3.0)), eco=True)
        self.assertEqual(sim.aperturas[0][1], O.ECO_FUENTE)
        self.assertEqual(srv.estado, "escuchando")

    def test_sin_la_cancelacion_instalada_es_como_antes(self):
        sim, srv = correr(audio(("ruido", 3.0)), eco=False)
        self.assertEqual(sim.aperturas[0][1], None)
        self.assertEqual(srv.estado, "escuchando")

    def test_si_no_arranca_graba_del_microfono_real(self):
        sim = O.SistemaSimulado(audio(("ruido", 5.0)), imprimir=False, eco=False)
        srv = O.Servicio(None, sim, detector=lambda: DetectorFalso(marcos=0), eco=True)
        try:
            srv.correr()
        except O.FinDelArchivo:
            pass
        self.assertEqual(sim.aperturas[0][1], None)
        self.assertEqual(srv.estado, "sin_eco")

    def test_caida_con_pw_record_sin_nodo(self):   # criterio 7
        sim, srv = correr(audio(("ruido", 20.0)), eco=12.0)
        self.assertEqual(sim.aperturas[0][1], O.ECO_FUENTE)
        real = [t for t, o in sim.aperturas if o is None]
        self.assertTrue(real and real[0] - 12.0 < 10.0, sim.aperturas)
        self.assertIn("sin_eco", [e for _, e in sim.estados])

    def test_caida_con_pw_record_mudado_al_microfono(self):   # criterio 7, el otro caso de WirePlumber
        sim, srv = correr(audio(("ruido", 20.0)), eco=12.0, eco_se_muda=True)
        real = [t for t, o in sim.aperturas if o is None]
        self.assertTrue(real and real[0] - 12.0 < 10.0, sim.aperturas)

    def test_sin_la_cancelacion_no_la_busca_a_cada_rato(self):
        """pw-cli enumera todo el grafo: sin la cancelación se la vuelve a buscar cada vez más espaciado (10 s, 30 s...)."""
        sim = O.SistemaSimulado(audio(("ruido", 300.0)), imprimir=False, eco=False)
        llamadas = []
        original = sim.eco_vivo
        sim.eco_vivo = lambda: (llamadas.append(sim.t), original())[1]
        srv = O.Servicio(None, sim, detector=lambda: DetectorFalso(marcos=0), eco=True)
        try:
            srv.correr()
        except O.FinDelArchivo:
            pass
        self.assertLessEqual(len(llamadas), 6 + 5, llamadas)   # 6 al arrancar y unas pocas en 5 minutos

    def test_vuelve_cuando_la_cancelacion_vuelve(self):
        pcm = audio(("ruido", 40.0))
        sim = O.SistemaSimulado(pcm, imprimir=False, eco=True)
        sim.eco_desde = 4.0     # arranca tarde: primero el micrófono real
        srv = O.Servicio(None, sim, detector=lambda: DetectorFalso(marcos=0), eco=True)
        try:
            srv.correr()
        except O.FinDelArchivo:
            pass
        self.assertEqual(sim.aperturas[0][1], None)
        self.assertEqual(sim.aperturas[-1][1], O.ECO_FUENTE)
        self.assertEqual(srv.estado, "escuchando")


class VozPropia(unittest.TestCase):
    """Sección 3.3: sin cancelación y con NexOS hablando, solo un final de Vosk con confianza 0,85 o más."""

    def test_sin_cancelacion_un_parcial_no_dispara(self):
        sim, srv = correr(audio(PREVIO, ("voz", 1.0), ("ruido", 4.0)), hablando=True)
        self.assertEqual(momentos(sim, "grabando"), [])

    def test_sin_cancelacion_un_final_confiable_si(self):
        fin = {"tipo": "final", "conf": 0.9, "despues": 2}
        sim, srv = correr(audio(PREVIO, ("voz", 1.0), ("ruido", 4.0)), hablando=True,
                          detector=lambda: DetectorFalso(al_cerrar=fin))
        self.assertEqual(len(momentos(sim, "grabando")), 1)
        self.assertEqual(len(sim.ordenes), 1)

    def test_sin_cancelacion_un_final_dudoso_no(self):
        fin = {"tipo": "final", "conf": 0.8, "despues": 2}
        sim, srv = correr(audio(PREVIO, ("voz", 1.0), ("ruido", 4.0)), hablando=True,
                          detector=lambda: DetectorFalso(al_cerrar=fin))
        self.assertEqual(momentos(sim, "grabando"), [])

    def test_con_cancelacion_el_parcial_vale(self):
        sim, srv = correr(audio(PREVIO, ("voz", 1.0), ("ruido", 4.0)), hablando=True, eco=True)
        self.assertEqual(len(momentos(sim, "grabando")), 1)

    def test_callada_el_parcial_vale(self):
        sim, srv = correr(audio(PREVIO, ("voz", 1.0), ("ruido", 4.0)), hablando=False)
        self.assertEqual(len(momentos(sim, "grabando")), 1)


class PanelYAvisos(unittest.TestCase):
    def test_con_otro_pedido_suena_el_tono_de_ocupado(self):   # criterio 12, lado de la escucha
        sim, srv = correr(audio(PREVIO, ("voz", 2.0), ("ruido", 4.0)), respuesta={"ocupado": True})
        self.assertEqual(len(eventos(sim, "tono ocupado")), 1)
        self.assertTrue(sim.sonando)

    def test_pausa_por_voz_queda_en_pausa(self):   # "Hola Nexo, pausá" (control total): no se reanuda
        sim, srv = correr(audio(PREVIO, ("voz", 2.0), ("ruido", 4.0)), respuesta={"accion": "pedido", "reanudar": False})
        self.assertEqual(len(sim.ordenes), 1)
        self.assertFalse(sim.sonando)
        self.assertIsNone(sim.pausado_guardado, "nada que devolver si el proceso muere después")

    def test_el_aviso_de_grabando_sale_antes_que_la_pausa(self):   # criterio 8: la voz se corta enseguida
        sim, srv = correr(audio(PREVIO, ("voz", 2.0), ("ruido", 4.0)))
        textos = [e for _, e in sim.eventos]
        self.assertLess(textos.index("panel: grabando"), textos.index("audio en pausa"))

    def test_aviso_de_volumen_maximo_una_sola_vez(self):   # criterio 3
        sim = O.SistemaSimulado(audio(("ruido", 30.0)), imprimir=False)
        srv = O.Servicio(None, sim, detector=lambda: DetectorFalso(marcos=0), eco=False, avisar_volumen=True)
        try:
            srv.correr()
        except O.FinDelArchivo:
            pass
        self.assertEqual(len([e for _, e in sim.eventos if e.startswith("isla:")]), 1)

    def test_sin_el_aviso_prendido_no_dice_nada(self):
        sim, srv = correr(audio(("ruido", 30.0)))
        self.assertEqual([e for _, e in sim.eventos if e.startswith("isla:")], [])


class Piezas(unittest.TestCase):
    def test_silencio_digital(self):
        self.assertEqual(O.silencio_digital(b"\x00" * 1600), 2)
        self.assertEqual(O.silencio_digital(np.array([0, 1, -1, 0] * 200, dtype="<i2").tobytes()), 1)
        self.assertEqual(O.silencio_digital(np.array([0, 2, -1, 0] * 200, dtype="<i2").tobytes()), 0)

    def test_la_isla_no_se_pausa(self):
        with tempfile.TemporaryDirectory() as d:
            for pid, args in (("41", b"chromium\x00--app=http://127.0.0.1\x00--class=nexos-panel\x00"),
                              ("42", b"chromium\x00--user-data-dir=/x\x00")):
                os.makedirs(os.path.join(d, pid))
                with open(os.path.join(d, pid, "cmdline"), "wb") as f:
                    f.write(args)
            self.assertTrue(O.es_la_isla("chromium.instance41", d))
            self.assertFalse(O.es_la_isla("chromium.instance42", d))
            self.assertFalse(O.es_la_isla("firefox", d))

    def test_pausar_audio_salta_la_isla(self):
        llamadas = []

        class R:
            def __init__(self, out):
                self.stdout, self.returncode = out, 0

        def falso(*args, tope=3):
            llamadas.append(args)
            if args == ("playerctl", "-l"):
                return R("chromium.instance41\nfirefox\n")
            if args[-1] == "status":
                return R("Playing\n")
            return R("")
        viejo_correr, viejo_isla = O._correr, O.es_la_isla
        O._correr, O.es_la_isla = falso, lambda n, proc="/proc": n == "chromium.instance41"
        try:
            e = O.pausar_audio()
        finally:
            O._correr, O.es_la_isla = viejo_correr, viejo_isla
        self.assertEqual(e["reproductores"], ["firefox"])
        self.assertNotIn(("playerctl", "-p", "chromium.instance41", "pause"), llamadas)

    def test_eco_vivo_lee_pw_cli(self):
        class R:
            returncode = 0
            stdout = '\tid 71, type PipeWire:Interface:Node/3\n \t\tnode.name = "nexos-eco-fuente"\n'
        viejo = O._correr
        O._correr = lambda *a, tope=3: R()
        try:
            self.assertTrue(O.eco_vivo())
            R.stdout = '\t\tnode.name = "nexos-eco-fuente-otra"\n'
            self.assertFalse(O.eco_vivo())
        finally:
            O._correr = viejo


@unittest.skipUnless(os.environ.get("NEXOS_VOSK_MODELO") and os.environ.get("NEXOS_OIDO_FRASE"),
                     "con Vosk y una frase de verdad: NEXOS_LIBVOSK, NEXOS_VOSK_MODELO y NEXOS_OIDO_FRASE")
class ConVosk(unittest.TestCase):
    """La frase de verdad por el detector real, y la tecla de silencio a mitad de la toma (lo mismo que --archivo)."""

    @classmethod
    def setUpClass(cls):
        cls.vosk = O.cargar_vosk()
        cls.pcm = O.leer_wav(os.environ["NEXOS_OIDO_FRASE"])

    def correr_vosk(self, **opciones):
        sim = O.SistemaSimulado(self.pcm, imprimir=False, **opciones)
        srv = O.Servicio(self.vosk, sim, eco=False)
        sim.servicio = srv
        try:
            srv.correr()
        except O.FinDelArchivo:
            pass
        return sim

    def test_detecta_y_manda_la_orden(self):
        sim = self.correr_vosk()
        self.assertEqual(len(momentos(sim, "grabando")), 1)
        self.assertEqual(len(sim.ordenes), 1)

    def test_silenciar_a_mitad_de_la_toma(self):
        det = momentos(self.correr_vosk(), "grabando")[0]
        sim = self.correr_vosk(ceros_desde=det + 0.5)
        self.assertEqual(motivos(sim), ["silenciado"])
        self.assertEqual(sim.ordenes, [])
        self.assertTrue(sim.sonando)


if __name__ == "__main__":
    unittest.main()
