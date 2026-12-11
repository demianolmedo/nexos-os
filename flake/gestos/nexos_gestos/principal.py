"""nexos-gestos: mira la cámara, reconoce gestos de la mano y se los cuenta al panel. Solo reconoce: no ejecuta.

Salida: una línea JSON por evento en stdout (la lee el panel). Entrada: órdenes de una palabra por stdin
(pausa, sigue, salir). Si stdin se cierra (el panel se fue), sale y suelta la cámara.

Tres ritmos (spec de gestos, sección 6, con los ajustes medidos en el equipo de prueba el 9-dic-2026):
  dormido  2 cuadros/s  compara cuadros en gris de 80 x 60. Si algo se mueve (o se acaba de quedar quieto), una
                        sola pasada del modelo revisa si hay una mano; sin mano sigue dormido y la próxima revisión
                        espera el doble (0,5 s a 4 s): el movimiento del fondo no despierta "atento"
  atento   3 cuadros/s  hay una mano a la vista: el modelo corre en cada cuadro; a los 2 s sin mano, vuelve a dormido
  activo  15 cuadros/s  hay una palma a la vista, la ventana de gestos está abierta o se sostiene una pose

Órdenes por stdin (las manda el panel):
  pausa · sigue · salir
  visor 1|0        guía abierta: manda cada cuadro (JPEG en memoria) con los 21 puntos, a ritmo activo
  practica 1|0     guía abierta: además de los gestos, dice por qué uno no salió (eventos "casi")
  ajustes {json}   {"sensibilidad": "estricta|normal|permisiva", "puno": 1|1.5|2.5, "mover": bool,
                   "desplazar": bool, "atajos": [1, 3, 4]}, al instante (las tres últimas son las familias v2)
  mini auto|fijo|0 mini visor (spec 13.6): manda la imagen achicada a 80 x 60 y los 21 puntos solo mientras se usa
                   (armado, arrastrando o sosteniendo una pose, y 3 s después); "fijo", siempre que haya una mano.
                   Nunca hace correr el modelo de más: usa el cuadro que el ritmo de siempre ya pasó por el modelo.

Uso:
  nexos-gestos                         cámara /dev/video0, órdenes por stdin
  nexos-gestos --video prueba.mkv      un video en lugar de la cámara (pruebas), con tiempo del video
"""
from __future__ import annotations

import argparse
import json
import os
import select
import signal
import subprocess
import sys
import time

# MediaPipe escribe avisos de su arranque por stderr: solo errores.
os.environ.setdefault("GLOG_minloglevel", "2")
os.environ.setdefault("TF_CPP_MIN_LOG_LEVEL", "2")

import numpy as np  # noqa: E402

from . import reglas as R  # noqa: E402
from .imagen import a_jpeg, a_rgb, gris_chico, hay_movimiento, para_mini  # noqa: E402

ANCHO, ALTO = 320, 240
# Atento va a 3 cuadros por segundo y no a 5: a 5 midió 15,5 % de un núcleo en el equipo de prueba (tope 12 %); la spec
# preveía este paso (sección 6). La palma se ve igual: apenas aparece, el motor pasa a activo.
# Activo a 15 por segundo (decisión del 9-dic, después de probar con la persona: a 7,5 se perdía la mano al moverla y los
# barridos salían "muy lentos"; el 49 % de un núcleo se acepta). RAPIDO queda para el arrastre, que va al mismo ritmo.
INTERVALO = {"dormido": 0.5, "atento": 1.0 / 3, "activo": 1.0 / 15}
RAPIDO = 1.0 / 15
A_DORMIDO = 2.0     # segundos sin mano para volver de atento a dormido (5 s y "sin movimiento" en la spec)
# Revisiones del modelo en dormido: la primera ya, después la espera se duplica mientras no aparezca una mano.
REVISION_MIN, REVISION_MAX = 0.5, 4.0
CALMA = 3.0         # segundos sin ningún movimiento para que la espera vuelva al mínimo
# Poca luz (spec, criterio 18): brillo medio de la imagen bajo 40 de 255 durante 10 s con alguien delante.
LUZ_BAJA, LUZ_BUENA, LUZ_ESPERA = 40.0, 55.0, 10.0
# Visor de la guía: un cuadro por cada pasada del modelo (15 por segundo) y pausa sola tras 3 minutos sin mano (spec 12.7).
VISOR_INTERVALO, VISOR_SIN_MANO = 1.0 / 15, 180.0
# Media pausa de cuadro de la cámara (30 por segundo): ver correr_camara.
MARGEN_CAMARA = 0.015
# Mini visor (spec 13.6): se va a los 3 s sin uso. La imagen que sale del motor mide 80 x 60 y va difuminada
# (imagen.para_mini); la nítida no sale nunca.
MINI_SIN_USO = 3.0
MINI_ANCHO, MINI_ALTO = 80, 60
# Uno de cada dos cuadros del ritmo activo (7,5 por segundo): medido en el equipo de prueba, el ayudante gasta casi lo mismo a 7,5
# que a 15 por segundo por el ritmo del procesador, pero el motor y el panel achican y pasan la mitad.
MINI_INTERVALO = 0.085


def emitir(ev: dict) -> None:
    sys.stdout.write(json.dumps(ev, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def crear_detector(modelo: str):
    import mediapipe as mp
    from mediapipe.tasks.python import BaseOptions, vision
    opciones = vision.HandLandmarkerOptions(
        base_options=BaseOptions(model_asset_path=modelo, delegate=BaseOptions.Delegate.CPU),
        running_mode=vision.RunningMode.VIDEO,
        # Una mano: con dos, el detector de palmas corre en cada cuadro buscando la segunda (el doble de CPU,
        # medido en el equipo de prueba: 12,4 ms contra 25,7 ms por cuadro).
        num_hands=1,
        min_hand_detection_confidence=0.5, min_hand_presence_confidence=0.5, min_tracking_confidence=0.5)
    return mp, vision.HandLandmarker.create_from_options(opciones)


class Motor:
    """Ritmos, modelo y reglas. procesar(t, cuadro) devuelve cuánto esperar hasta el próximo cuadro."""

    def __init__(self, mp, detector, aj: R.Ajustes | None = None, depurar: bool = False, ritmo_fijo: str = ""):
        self.mp, self.det = mp, detector
        self.fijo = ritmo_fijo  # solo para medir: el modelo corre al ritmo pedido aunque no haya movimiento ni mano
        self.visor = False       # guía abierta: cada cuadro va al panel, con los puntos
        self.visor_desde = 0.0
        self.ultimo_visor = -1e9
        self.mini = "0"          # mini visor: "0", "auto" o "fijo"
        self.mini_visible = False
        self.mini_sin_mano = False
        self.ultimo_mini = -1e9
        self.reglas = R.Reglas(aj or R.Ajustes(ancho=ANCHO, alto=ALTO))
        self.depurar = depurar
        self.ritmo = "dormido"
        self.previo = None
        self.ultimo_mov = -1e9
        self.ultima_mano = -1e9
        self.ts_ms = 0
        self.cuadros = {"dormido": 0, "atento": 0, "activo": 0}
        self.oscuro_desde = None
        self.aviso_luz = False
        self.movia = True            # así el primer cuadro cuenta como "se quedó quieto" y se revisa una vez
        self.pendiente = False
        self.vacias = 0
        self.espera = REVISION_MIN
        self.ultima_revision = -1e9
        self.cuenta = {"movimientos": 0, "revisiones": 0, "manos_en_revision": 0}

    def _ritmo(self, nuevo: str, t: float) -> None:
        if nuevo != self.ritmo:
            self.ritmo = nuevo
            emitir({"tipo": "ritmo", "ritmo": nuevo, "t": round(t, 3)})

    def _luz(self, t: float, brillo: float) -> None:
        """Avisa una vez si la imagen queda oscura con alguien delante (algo se movió hace menos de 2 s), no de noche
        con la pieza vacía."""
        if brillo < LUZ_BAJA and t - self.ultimo_mov < 2.0:
            if self.oscuro_desde is None:
                self.oscuro_desde = t
            elif not self.aviso_luz and t - self.oscuro_desde >= LUZ_ESPERA:
                self.aviso_luz = True
                emitir({"tipo": "luz", "baja": True, "brillo": round(brillo), "t": round(t, 3)})
        elif brillo > LUZ_BUENA:
            self.oscuro_desde = None
            if self.aviso_luz:
                self.aviso_luz = False
                emitir({"tipo": "luz", "baja": False, "brillo": round(brillo), "t": round(t, 3)})

    def orden(self, linea: str, t: float) -> None:
        """visor 1|0, practica 1|0 o ajustes {json} (las demás órdenes las maneja el lazo de la cámara)."""
        palabra, _, resto = linea.strip().partition(" ")
        if palabra == "visor":
            self.visor = resto.strip() == "1"
            self.visor_desde = t
            self.ultima_mano = max(self.ultima_mano, t)  # los 3 minutos sin mano cuentan desde que se abre
        elif palabra == "practica":
            self.reglas.practica = resto.strip() == "1"
        elif palabra == "ajustes":
            try:
                a = json.loads(resto or "{}")
                self.reglas.ajustar(sensibilidad=a.get("sensibilidad"), puno=a.get("puno"), mover=a.get("mover"),
                                    desplazar=a.get("desplazar"), atajos=a.get("atajos"))
            except (ValueError, TypeError) as e:
                emitir({"tipo": "error", "detalle": f"ajustes: {e}"})
        elif palabra == "mini":
            v = resto.strip()
            antes = self.mini
            self.mini = v if v in ("auto", "fijo") else "0"
            if self.mini == "0" or (antes == "fijo" and self.mini != "fijo"):
                self._mini_fin(t)
            self.mini_sin_mano = False
            if self.mini == "fijo" and antes != "fijo" and not self.visor:
                # Fijado se ve desde ya, aunque no haya ninguna mano (y sin gastar nada hasta que aparezca una).
                self.mini_sin_mano = self.mini_visible = True
                emitir({"tipo": "mini", "sin_mano": True, "t": round(t, 3)})

    def _visor(self, t: float, yuyv: np.ndarray, rgb, puntos, brillo: float) -> None:
        """Un cuadro para la guía: JPEG en memoria, los 21 puntos (sin espejo; la isla lo refleja) y un aviso."""
        # Con margen: la cámara entrega a 30 por segundo y cada pasada cae unos ms antes o después de 1/15 s; sin margen
        # se saltaba un cuadro de cada dos y el visor quedaba en unos 8 por segundo.
        if t - self.ultimo_visor < VISOR_INTERVALO * 0.6:
            return
        self.ultimo_visor = t
        if t - self.ultima_mano > VISOR_SIN_MANO:
            self.visor = False
            emitir({"tipo": "visor_pausa", "t": round(t, 3)})
            return
        aviso = ""
        if brillo < LUZ_BAJA:
            aviso = "luz"
        elif puntos is None:
            aviso = "sin_mano"
        else:
            aj = self.reglas.aj
            tam = R.tamano(R.a_pixeles(puntos, aj)) / aj.alto
            aviso = "acercar" if tam < aj.tam_min * 1.4 else "alejar" if tam > aj.tam_max * 0.85 else ""
        import base64
        jpg = a_jpeg(rgb if rgb is not None else a_rgb(yuyv, ANCHO, ALTO))
        emitir({"tipo": "visor", "jpg": base64.b64encode(jpg).decode(), "puntos": [[round(x, 4), round(y, 4)] for x, y in puntos] if puntos else None,
                "aviso": aviso, "pose": self.reglas.pose_actual if puntos else "", "armado": self.reglas.armado, "t": round(t, 3)})

    def _mini_fin(self, t: float) -> None:
        if self.mini_visible:
            self.mini_visible = False
            emitir({"tipo": "mini", "fin": True, "t": round(t, 3)})

    def _mini(self, t: float, puntos) -> None:
        """Mini visor (spec 13.6): la imagen achicada y los puntos, solo mientras se usa. Corre después de las reglas."""
        if self.mini == "0" or self.visor:
            return
        r = self.reglas
        if self.mini == "fijo" and puntos is None and not r.arrastrando:
            # Fijado y sin mano: lo dice una vez y no manda nada más hasta que vuelva una mano.
            if not self.mini_sin_mano:
                self.mini_sin_mano = self.mini_visible = True
                emitir({"tipo": "mini", "sin_mano": True, "t": round(t, 3)})
            return
        en_uso = r.arrastrando or r.sosteniendo or t - r.ultimo_uso < MINI_SIN_USO
        if not (en_uso or self.mini == "fijo"):
            self._mini_fin(t)
            return
        if self._rgb is None or t - self.ultimo_mini < MINI_INTERVALO:
            return
        import base64
        self.ultimo_mini = t
        self.mini_visible = True
        self.mini_sin_mano = False
        chica = para_mini(self._rgb, MINI_ANCHO, MINI_ALTO)
        emitir({"tipo": "mini", "img": base64.b64encode(chica).decode(), "ancho": MINI_ANCHO, "alto": MINI_ALTO,
                "puntos": [[round(x, 4), round(y, 4)] for x, y in puntos] if puntos else None,
                "pose": r.pose_actual if puntos else "", "armado": r.armado, "arrastre": r.arrastrando, "t": round(t, 3)})

    def reiniciar(self) -> None:
        self._mini_fin(0.0)
        self.reglas.reiniciar()
        self.previo = None
        self.ritmo = "dormido"
        self.movia = True
        self.pendiente = False
        self.vacias = 0
        self.espera = REVISION_MIN
        self.ultima_revision = -1e9

    def _modelo(self, t: float, yuyv: np.ndarray):
        """Una pasada del modelo: los 21 puntos de la mano más grande vista, o None."""
        rgb = a_rgb(yuyv, ANCHO, ALTO)
        imagen = self.mp.Image(image_format=self.mp.ImageFormat.SRGB, data=rgb)
        self.ts_ms = max(self.ts_ms + 1, int(t * 1000))
        res = self.det.detect_for_video(imagen, self.ts_ms)
        puntos = None
        if res.hand_landmarks:
            puntos = [(p.x, p.y) for p in res.hand_landmarks[0]]
            self.ultima_mano = t
        del imagen
        self._rgb = rgb
        return puntos

    def procesar(self, t: float, yuyv: np.ndarray) -> float:
        self.cuadros[self.ritmo] += 1
        gris = gris_chico(yuyv, ANCHO, ALTO)
        movio = self.previo is not None and hay_movimiento(gris, self.previo)
        self.previo = gris
        if movio:
            self.ultimo_mov = t
            self.cuenta["movimientos"] += 1
        self._luz(t, float(gris.mean()))
        self._brillo = float(gris.mean())
        self._rgb = None
        if self.visor:
            # Guía abierta: el modelo corre en cada cuadro (ritmo activo) para dibujar el esqueleto.
            puntos = self._modelo(t, yuyv)
            self._visor(t, yuyv, self._rgb, puntos, self._brillo)
            self._ritmo("activo", t)
            return self._seguir(t, puntos) if self.visor else INTERVALO["activo"]
        if self.fijo:
            self.ritmo = self.fijo
            if self.fijo == "dormido":
                return INTERVALO["dormido"]
        elif self.ritmo == "dormido":
            # "Atento" exige una mano: el movimiento solo pide una revisión del modelo, con espera creciente.
            se_detuvo = self.movia and not movio
            self.movia = movio
            # Un movimiento que cayó dentro de la espera no se pierde: queda pendiente y se revisa al vencer
            # (así una palma que subió y quedó quieta se ve igual, a lo sumo 4 s después).
            self.pendiente = self.pendiente or movio or se_detuvo
            if not self.pendiente or t - self.ultima_revision < self.espera - 1e-6:
                return INTERVALO["dormido"]
            self.pendiente = False
            self.ultima_revision = t
            self.cuenta["revisiones"] += 1
            puntos = self._modelo(t, yuyv)
            if puntos is None:
                # Con la pieza en calma la próxima revisión vuelve a ser inmediata. Con movimiento, las dos primeras
                # van seguidas (la mano que sube tarda en verse entera) y después la espera se duplica.
                self.vacias = 0 if t - self.ultimo_mov >= CALMA else self.vacias + 1
                self.espera = REVISION_MIN if self.vacias < 2 else min(REVISION_MAX, self.espera * 2)
                return INTERVALO["dormido"]
            self.vacias = 0
            self.cuenta["manos_en_revision"] += 1
            self.espera = REVISION_MIN
            self._ritmo("atento", t)
            return self._seguir(t, puntos)
        return self._seguir(t, self._modelo(t, yuyv))

    def _seguir(self, t: float, puntos) -> float:
        for ev in self.reglas.paso(t, puntos):
            emitir(ev)
        self._mini(t, puntos)
        if self.depurar:
            print(f"{t:8.3f} {self.ritmo:7s} mano={'si' if puntos else 'no'} pose={self.reglas.pose_actual} "
                  f"armado={self.reglas.armado}", file=sys.stderr)

        r = self.reglas
        if self.fijo:
            return INTERVALO[self.fijo]
        if self.visor:
            return INTERVALO["activo"]
        if r.arrastrando:
            self._ritmo("activo", t)
            return RAPIDO
        if r.armado or r.palma_vista or r.sosteniendo:
            self._ritmo("activo", t)
        elif t - self.ultima_mano >= A_DORMIDO:
            self._ritmo("dormido", t)
            self.movia = False
            self.vacias = 0
            self.espera = REVISION_MIN
            self.ultima_revision = t
        else:
            self._ritmo("atento", t)
        return INTERVALO[self.ritmo]


# ---------- fuentes ----------

class Ordenes:
    """Órdenes del panel por stdin, línea por línea, sin el búfer de sys.stdin.

    Probado en la laptop: el panel manda "ajustes", "visor 1" y "practica 1" juntas; sys.stdin.readline() se llevaba las
    tres a su búfer y devolvía una sola, y select() ya no avisaba de las otras: el visor de la guía nunca se prendía.
    Acá se lee el descriptor con os.read y se devuelven todas las líneas completas que llegaron."""

    def __init__(self, fd: int) -> None:
        self.fd = fd
        self.resto = b""
        self.cerrada = False

    def leer(self) -> list[str]:
        """Llamar cuando select() dice que hay datos. Devuelve las líneas completas; al cerrarse el panel, cerrada=True."""
        datos = os.read(self.fd, 65536)
        if not datos:
            self.cerrada = True
            lineas, self.resto = ([self.resto.decode(errors="replace")] if self.resto.strip() else []), b""
            return lineas
        self.resto += datos
        *completas, self.resto = self.resto.split(b"\n")
        return [l.decode(errors="replace") for l in completas if l.strip()]


def correr_video(motor: Motor, ruta: str, fps: float, tiempo_real: bool = False, bucle: bool = False, con_ordenes: bool = False) -> None:
    """Pruebas: decodifica con ffmpeg a YUYV 320x240 (el mismo formato de la cámara) y usa el tiempo del video.
    Con tiempo_real espera entre cuadros como la cámara (medir CPU, probar la guía); con bucle vuelve a empezar; con
    con_ordenes atiende las órdenes del panel por stdin, como con la cámara (así se prueba la guía sin cámara)."""
    tam = ANCHO * ALTO * 2
    i, proximo, inicio = 0, 0.0, None
    entrada = Ordenes(sys.stdin.fileno()) if con_ordenes else None
    while True:
        p = subprocess.Popen(["ffmpeg", "-v", "error", "-nostdin", "-i", ruta, "-vf", f"scale={ANCHO}:{ALTO}",
                              "-pix_fmt", "yuyv422", "-f", "rawvideo", "-"], stdout=subprocess.PIPE)
        while True:
            datos = p.stdout.read(tam)
            if len(datos) < tam:
                break
            t = i / fps
            i += 1
            if t + 1e-9 < proximo:
                continue
            if tiempo_real:
                if inicio is None:
                    inicio = time.monotonic() - t
                time.sleep(max(0.0, inicio + t - time.monotonic()))
            if entrada is not None and select.select([entrada.fd], [], [], 0)[0]:
                lineas = entrada.leer()
                if entrada.cerrada or any(l.strip() == "salir" for l in lineas):
                    p.kill()
                    return
                for linea in lineas:
                    motor.orden(linea, t)
            espera = motor.procesar(t, np.frombuffer(datos, dtype=np.uint8))
            proximo = t + espera
        p.stdout.close()
        p.wait()
        if not bucle:
            break
    emitir({"tipo": "fin", "cuadros": motor.cuadros, **motor.cuenta})


def correr_camara(motor: Motor, ruta: str, con_ordenes: bool) -> None:
    from .camara import Camara, CamaraOcupada, Vigia
    vigia = Vigia(ruta)
    cam = Camara(ruta, ANCHO, ALTO, vigia)
    pausado = False            # pausa pedida por el panel (clic en el ícono, atajo, batería, bloqueo)
    reintento = 0.0
    entrada = Ordenes(sys.stdin.fileno()) if con_ordenes else None
    proximo = time.monotonic()

    def soltar(motivo: str) -> None:
        if cam.abierta:
            cam.cerrar()
            motor.reiniciar()
            emitir({"tipo": "camara", "abierta": False, "motivo": motivo})

    def tomar() -> bool:
        nonlocal reintento
        try:
            cam.abrir()
        except CamaraOcupada:
            reintento = time.monotonic() + 10
            emitir({"tipo": "camara", "abierta": False, "motivo": "ocupada"})
            return False
        except OSError as e:
            reintento = time.monotonic() + 10
            emitir({"tipo": "error", "detalle": f"cámara: {e}"})
            return False
        emitir({"tipo": "camara", "abierta": True})
        return True

    tomar()
    try:
        while True:
            ahora = time.monotonic()
            espera = max(0.0, proximo - ahora) if cam.abierta else 1.0
            leer = [vigia.fd] + ([entrada.fd] if entrada is not None else [])
            r, _, _ = select.select(leer, [], [], espera)
            if entrada is not None and entrada.fd in r:
                salir = False
                for linea in entrada.leer():
                    orden = linea.strip()
                    if orden == "salir":
                        salir = True
                        break
                    if orden == "pausa":
                        pausado = True
                        soltar("pausa")
                    elif orden == "sigue":
                        pausado = False
                        reintento = 0.0
                    else:
                        motor.orden(orden, time.monotonic())
                        proximo = time.monotonic()
                if salir or entrada.cerrada:
                    break  # "salir" o el panel se fue
            if vigia.fd in r and vigia.leer() and cam.abierta:
                # Otra app abrió la cámara (una videollamada, por ejemplo): se suelta ya para no trabarla.
                soltar("otra_app")
                reintento = time.monotonic() + 2
            if not cam.abierta:
                ahora = time.monotonic()
                if not pausado and vigia.otros <= 0 and ahora >= reintento and ahora - vigia.ultimo_cambio >= 2:
                    if tomar():
                        proximo = time.monotonic()
                continue
            if time.monotonic() < proximo:
                continue
            try:
                t, cuadro = cam.cuadro()
            except (TimeoutError, OSError) as e:
                soltar("error")
                emitir({"tipo": "error", "detalle": f"cámara: {e}"})
                reintento = time.monotonic() + 5
                continue
            # Con margen: cuadro() descarta lo que quedó en cola y espera el próximo cuadro de la cámara (cada 33 ms). Sin
            # margen, despertar justo a los 66,7 ms caía a veces un poco después del cuadro bueno y se esperaba uno más:
            # el ritmo activo quedaba en unos 9 por segundo en lugar de 15 (medido en el equipo de prueba).
            espera = motor.procesar(t, cuadro)
            proximo = t + max(0.0, espera - MARGEN_CAMARA)
    finally:
        cam.cerrar()
        emitir({"tipo": "camara", "abierta": False, "motivo": "salida"})
        emitir({"tipo": "fin", "cuadros": motor.cuadros, **motor.cuenta})


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="nexos-gestos", description=__doc__.split("\n")[0])
    ap.add_argument("--modelo", default=os.environ.get("NEXOS_GESTOS_MODELO", ""), help="hand_landmarker.task")
    ap.add_argument("--dispositivo", default="/dev/video0")
    ap.add_argument("--video", help="usar un video en lugar de la cámara (pruebas)")
    ap.add_argument("--fps", type=float, default=30.0, help="cuadros por segundo del video de --video")
    ap.add_argument("--tiempo-real", action="store_true", help="con --video: ir al ritmo del video (medir CPU)")
    ap.add_argument("--sin-ordenes", action="store_true", help="no leer órdenes por stdin (pruebas a mano)")
    ap.add_argument("--depurar", action="store_true", help="una línea por cuadro procesado en stderr")
    ap.add_argument("--bucle", action="store_true", help="con --video: repetirlo sin fin (probar la guía)")
    ap.add_argument("--visor", action="store_true", help="con --video: como con la guía abierta (pruebas del visor)")
    ap.add_argument("--practica", action="store_true", help="con --video: modo práctica (eventos 'casi')")
    ap.add_argument("--mini", choices=["auto", "fijo"], default="", help="con --video: el mini visor (pruebas y capturas)")
    ap.add_argument("--ajustes", default="", help='JSON inicial, por ejemplo {"sensibilidad": "permisiva", "puno": 2.5}')
    ap.add_argument("--ritmo-fijo", choices=["dormido", "atento", "activo"], default="", help="medir el costo de un ritmo con la cámara real")
    a = ap.parse_args(argv)
    if not a.modelo or not os.path.exists(a.modelo):
        print("nexos-gestos: falta el modelo (--modelo o NEXOS_GESTOS_MODELO)", file=sys.stderr)
        return 2
    # SIGTERM (systemctl stop, el panel al apagar): salida ordenada, que suelta la cámara y lo avisa.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    mp, det = crear_detector(a.modelo)
    motor = Motor(mp, det, depurar=a.depurar, ritmo_fijo=a.ritmo_fijo)
    if a.ajustes:
        motor.orden("ajustes " + a.ajustes, 0.0)
    if a.practica:
        motor.orden("practica 1", 0.0)
    if a.visor:
        motor.orden("visor 1", 0.0)
    if a.mini:
        motor.orden("mini " + a.mini, 0.0)
    emitir({"tipo": "listo", "fuente": "video" if a.video else "camara"})
    try:
        if a.video:
            correr_video(motor, a.video, a.fps, a.tiempo_real, a.bucle, con_ordenes=not a.sin_ordenes and a.bucle)
        else:
            correr_camara(motor, a.dispositivo, con_ordenes=not a.sin_ordenes)
    except KeyboardInterrupt:
        pass
    finally:
        det.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
