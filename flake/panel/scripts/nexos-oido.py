"""nexos-oido: escucha "Hola Nexo" y le pasa el pedido al panel (spec v3, sección 10b, parte e).

Corre solo si la escucha está prendida (~/.config/nexos/escucha = automatica o siempre). Con "apagada" no hay proceso.
Reusa el detector de la TV del dormitorio (nexo-tv-voz, probado el 9-dic-2026): la puerta de energía contra un piso de
ruido que se sigue solo (Cadena.java), Vosk con gramática cerrada y las mismas reglas de disparo (Detector.java), la
toma del pedido hasta el silencio (ServicioEscucha.java) y la doble confirmación con whisper: la hace el panel, y si
whisper no oye "nexo" el audio se descarta sin dejar rastro (control con una charla de 10 min: 0 disparos).

Cancelación de eco (docs/voz-eco-interrupcion-spec.md, parte A): si corre nexos-oido-eco (PipeWire con el módulo
echo-cancel en modo monitor), se graba de su fuente "nexos-eco-fuente", que es el micrófono sin lo que suena por los
parlantes. Si no está o se cae, se graba del micrófono real, como antes, y el estado dice "sin_eco".

Una toma que no termina bien (spec de la voz, parte C) sale siempre por abortar_toma(): descarta el audio, deja lo que
sonaba como estaba, tono de cancelado y aviso al panel. Los topes se miden con el reloj, no contando marcos.

Privacidad:
  - El audio vive en memoria (un anillo de 12 s). No se escribe a disco. Solo va al panel, en 127.0.0.1, cuando Vosk
    oyó la frase. El audio de una toma cancelada no se manda.
  - El registro lleva eventos y números, nunca audio ni texto.
  - El micrófono se cierra (se para pw-record) en pausa, con la pantalla bloqueada, con batería en "automática" y si
    está silenciado con la tecla del equipo.

Uso:
  nexos-oido                       el servicio (lo arranca systemd --user)
  nexos-oido --archivo x.wav       prueba sin micrófono: corre la escucha entera sobre un WAV de 16 kHz mono con el
                                   reloj simulado y dice qué pasó. Para las salidas de una toma (criterios 13 a 16):
                                     --ceros-desde S    desde S segundos el micrófono da ceros y figura silenciado
                                     --casi-ceros-desde S  desde S da 1 LSB (silencio que wpctl no ve)
                                     --corte S          pw-record termina en S
                                     --sin-datos S      pw-record deja de dar audio en S, sin terminar
                                     --trabar S         desde S los marcos no llegan a la toma (prueba del guardián)
  nexos-oido --niveles 10 [--fuente NODO]     diagnóstico: nivel, pico, piso y puerta por segundo (sin audio ni texto)
  nexos-oido --probar-mic 60 [--fuente NODO]  prueba con el micrófono sin tocar el panel: dice cada vez que oye la frase
"""
import collections
import ctypes
import json
import os
import queue
import re
import select
import signal
import struct
import subprocess
import sys
import threading
import time
import urllib.request

import numpy as np

os.environ["PATH"] = "/run/wrappers/bin:/run/current-system/sw/bin:" + os.environ.get("PATH", "")
HOME = os.path.expanduser("~")
RUNTIME = os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
PREF = os.path.join(HOME, ".config", "nexos", "escucha")
SENSIBILIDAD = os.path.join(HOME, ".config", "nexos", "oido-sensibilidad")
PAUSA = os.path.join(HOME, ".local", "state", "nexos", "oido-pausa")
AVISO_VOLUMEN = os.path.join(HOME, ".local", "state", "nexos", "oido-aviso-volumen")
TOKEN = os.path.join(RUNTIME, "nexos", "token")
ESTADO = os.path.join(RUNTIME, "nexos", "oido-estado")     # para el panel si se reinicia (tmpfs)
HABLANDO = os.path.join(RUNTIME, "nexos", "hablando")      # lo escribe el panel mientras suena la voz de NexOS
# Lo que se pausó al oír "Nexo": si la orden es "pausá", el panel lo da por pausado y pide no reanudarlo (control.ts).
PAUSADOS = os.path.join(RUNTIME, "nexos", "oido-pausados.json")
# Lo que la toma dejó en pausa y todavía no devolvió: si este proceso muere (kill -9), el siguiente lo devuelve.
EN_PAUSA = os.path.join(RUNTIME, "nexos", "oido-en-pausa.json")
try:
    PUERTO = json.load(open("/etc/nexos/config.json")).get("puerto", 8765)
except (OSError, ValueError):
    PUERTO = 8765

TASA = 16000
MARCO = 800                      # 50 ms, como en la TV: "parciales seguidos" significa lo mismo
MS = 50

# ---------- Cancelación de eco (parte A) ----------
ECO_FUENTE = "nexos-eco-fuente"
ECO = os.environ.get("NEXOS_OIDO_ECO", "") == "1"   # lo pone oido.nix cuando instala nexos-oido-eco
CONF_SIN_ECO = 0.85              # sin cancelación y con NexOS hablando: solo un final de Vosk con esta confianza
MIRAR_ECO_S = 5.0                # cada cuánto se mira si la cancelación sigue (o volvió)
# Criterio 3: si a volumen 100 % el banco da menos de 7 de 10, la isla lo dice una vez. Se prende con el número medido.
AVISAR_VOLUMEN = os.environ.get("NEXOS_OIDO_AVISO_VOLUMEN", "") == "1"

# ---------- Detector (Detector.java / detector_mac.py) ----------
ALIAS = ["nexo"]
SALUDOS = ["hola", "oye"]        # "Hola Nexo" (la frase de la spec) o "Nexo" al empezar, como en la TV
RELLENO = (
    "anexo,anexos,sexo,texto,textos,eso,esto,esta,este,es,que,el,la,los,las,de,del,y,en,"
    "un,una,uno,no,si,se,lo,le,me,te,mi,tu,su,por,para,con,como,pero,mas,muy,ya,hay,hoy,bien,todo,nada,"
    "vamos,voy,va,ver,vez,conexion,conexión,complejo,próximo,exacto,nene,necio,nunca,noche,neto,seso,queso,"
    "peso,beso,exceso,éxito,sexto,méxico,texas,extra,hola,oye,dime,claro,bueno,ahora,dale,listo,gracias,"
    "favor,tele,pon,baja,sube,volumen,pausa,sigue,capítulo,serie"
)
CONF_MIN = 0.75
PARCIALES_MIN = 3

# ---------- Puerta y ganancia (Cadena.java), medidas en LSB de 16 bits después del pasa altos ----------
# Cambio respecto de la TV, medido en el equipo de prueba el 9-dic: el ruido del cuarto (ventilador) va de 100 a 400 LSB, y con el
# piso de la TV (el mínimo) y 1,8 la puerta quedaba abierta el 84 % del tiempo y Vosk gastaba 10 % de un núcleo. Con el
# piso en la MEDIANA de los últimos 10 s, 2,0 y dos marcos seguidos, en el mismo minuto quedó abierta el 3,5 %.
# "Sensibilidad" (Ajustes avanzados, ~/.config/nexos/oido-sensibilidad): alta 1,6 · normal 2,0 · baja 2,6.
# Con la cancelación de eco el piso cambia de sentido (lo que queda de la música es un resto bajo): estos factores y el
# mínimo de voz se vuelven a medir con la fuente sin eco (banco_voz.py niveles); no se dan por buenos.
FACTORES = {"alta": 1.6, "normal": 2.0, "baja": 2.6}
# La toma con un fondo que habla (9-dic, banco con el Vosk de verdad en el equipo de prueba): con un video de fondo, tras
# un "Hola Nexo" solo, algunas sílabas del video (el 4 % de los marcos) pasaban el umbral de voz; en 5 s juntaban los 4
# marcos de "hay pedido" y el video iba como pedido (3 de 4). Ahora se mide, antes de la frase, qué parte del fondo pasa
# ese umbral. Si pasa entre el 2 y el 15 %, en la toma la voz cuenta solo con dos marcos seguidos, la toma tiene un tope
# corto, y va como pedido solo si tiene al menos 15 puntos más de marcos con voz que el fondo de antes. Por encima del
# 15 % el "fondo" es una voz al nivel de una persona (alguien que habla cerca, o la misma persona antes de llamar a Nexo):
# por energía no se distingue de la orden, y la toma queda como siempre.
# Lo que NO funcionó (medido con Vosk): bajar la puerta de detección (piso en el percentil 20 y factor 1,6) la deja abierta
# con el fondo, Vosk no ve dónde empieza "Hola Nexo" y oye menos (de 4 a 1 de 5 con el video a 933). La detección queda
# como estaba.
FONDO_CON_VOZ = 0.02
FONDO_ES_VOZ = 0.15
FRASE_MARCOS = 30                # los 1,5 s más nuevos son la frase misma (pre-roll y "Hola Nexo"): no cuentan como fondo
FONDO_MIN_MARCOS = 40            # con menos de 2 s de fondo medido, la toma es la de siempre
MARGEN_FONDO = 0.15             # la toma tiene que tener al menos 15 puntos más de marcos "con voz" que el fondo
MAX_ORDEN_FONDO_S = 8.0
SEGUIDOS = 2                     # marcos de 50 ms con voz para abrir la puerta (un golpe suelto no la abre)
MINIMO_VOZ = 40.0
OBJETIVO = 3000.0
GANANCIA_MAX = 10 ** (24 / 20)   # 24 dB (la TV usa 36: su micrófono es mucho más bajo)
PREROLL_MS = 300
COLGADO_MS = 600
ARRANQUE_MS = 700                # al abrir el micrófono la placa da un golpe: se ignora y se mide el piso

# ---------- Toma del pedido (ServicioEscucha.java), con algo más de margen para pensar en voz alta ----------
# Todo medido con el reloj desde la detección (spec de la voz, 4.2): si los marcos dejan de llegar, el tiempo sigue.
SILENCIO_FIN_S = 1.2
MAX_ORDEN_S = 15.0
SIN_VOZ_S = 5.0                  # "Hola Nexo" y nada más: a los 5 s, tono de cancelado y sigue (regla de la voz: 4-6 s)
GUARDIA_S = 0.3                  # la cola de "nexo" no cuenta como pedido
MIN_VOZ = 4
SEGUIR_VOSK_S = 1.5              # tras un parcial sin palabras después de "nexo", Vosk sigue oyendo: la orden dicha de corrido cuenta
GUARDIAN_S = 17.0                # el tope de 15 s más margen: pasado esto, la toma se cancela pase lo que pase
ANILLO_S = 12

# ---------- Salidas de una toma (parte C) ----------
CEROS_TOMA = 6                   # 300 ms de silencio digital en una toma: se mira la tecla de silencio
CASI_CEROS_TOMA = 20             # 1 s de nada por encima de 1 LSB sin silencio visible: se cancela igual
CEROS_FUERA = 20                 # fuera de una toma: 1 s de silencio digital y se mira la tecla
SIN_DATOS_S = 1.5                # pw-record vivo pero sin audio: se lo trata como terminado
PRIMER_DATO_S = 4.0              # al abrir, la placa puede tardar en despertar: el primer audio tiene más margen
MIRAR_SILENCIO_TOMA_S = 0.5      # en una toma, la tecla de silencio se mira cada 500 ms en el micrófono real
MIRAR_BLOQUEO_TOMA_S = 1.0
MIRAR_LENTO_S = 10.0             # fuera de una toma: loginctl y wpctl cuestan, cada 10 s alcanza
MIRAR_SILENCIADO_S = 2.0         # silenciado: cada 2 s, para volver a escuchar enseguida al sacar el silencio
# Motivos que cierran el micrófono: después del aviso de cancelada el estado lo dice el bucle, no "escuchando".
MOTIVOS_DE_PAUSA = {"pausa", "bateria", "bloqueada", "silenciado", "apagada", "parado"}


def log(msg: str):
    print(time.strftime("%H:%M:%S") + " " + msg, file=sys.stderr, flush=True)


class Vosk:
    """libvosk por ctypes (la API en C de vosk_api.h): sin el paquete de Python ni sus dependencias de red."""

    def __init__(self, lib: str, modelo: str, palabras: list):
        self.l = ctypes.CDLL(lib)
        l = self.l
        l.vosk_set_log_level.argtypes = [ctypes.c_int]
        l.vosk_model_new.restype = ctypes.c_void_p
        l.vosk_model_new.argtypes = [ctypes.c_char_p]
        l.vosk_recognizer_new_grm.restype = ctypes.c_void_p
        l.vosk_recognizer_new_grm.argtypes = [ctypes.c_void_p, ctypes.c_float, ctypes.c_char_p]
        l.vosk_recognizer_set_words.argtypes = [ctypes.c_void_p, ctypes.c_int]
        l.vosk_recognizer_accept_waveform.restype = ctypes.c_int
        l.vosk_recognizer_accept_waveform.argtypes = [ctypes.c_void_p, ctypes.c_char_p, ctypes.c_int]
        for f in ("vosk_recognizer_result", "vosk_recognizer_partial_result", "vosk_recognizer_final_result"):
            getattr(l, f).restype = ctypes.c_char_p
            getattr(l, f).argtypes = [ctypes.c_void_p]
        l.vosk_recognizer_reset.argtypes = [ctypes.c_void_p]
        l.vosk_set_log_level(-1)
        self.modelo = l.vosk_model_new(modelo.encode())
        if not self.modelo:
            raise RuntimeError(f"no se pudo cargar el modelo de Vosk en {modelo}")
        self.rec = l.vosk_recognizer_new_grm(self.modelo, float(TASA), json.dumps(palabras, ensure_ascii=False).encode())
        l.vosk_recognizer_set_words(self.rec, 1)

    def aceptar(self, pcm: bytes) -> bool:
        return self.l.vosk_recognizer_accept_waveform(self.rec, pcm, len(pcm)) == 1

    def resultado(self) -> dict:
        return json.loads(self.l.vosk_recognizer_result(self.rec) or b"{}")

    def parcial(self) -> dict:
        return json.loads(self.l.vosk_recognizer_partial_result(self.rec) or b"{}")

    def final(self) -> dict:
        return json.loads(self.l.vosk_recognizer_final_result(self.rec) or b"{}")

    def reiniciar(self):
        self.l.vosk_recognizer_reset(self.rec)


class Detector:
    """Reglas de disparo de la TV: un resultado FINAL cuya primera palabra (o la segunda, detrás de "hola") es "nexo" con
    confianza >= 0,75, o tres resultados PARCIALES seguidos así."""

    def __init__(self, vosk: Vosk):
        self.v = vosk
        self.parciales = 0
        self.fin_de_frase = False   # Vosk cerró una frase (silencio interno): la próxima empieza en este marco

    def reiniciar(self):
        self.v.reiniciar()
        self.parciales = 0

    @staticmethod
    def _posicion(pal: list) -> int:
        while pal and pal[0] == "[unk]":   # ruido antes de la frase
            pal.pop(0)
        if len(pal) > 1 and pal[0] in SALUDOS:
            return 1 if pal[1] in ALIAS else -1
        return 0 if pal and pal[0] in ALIAS else -1

    def _final(self, r: dict):
        res = list(r.get("result") or [])
        pal = [w.get("word") for w in res]
        quitados = 0
        while pal and pal[0] == "[unk]":
            pal.pop(0)
            quitados += 1
        i = self._posicion(pal)
        if i < 0:
            return None
        w = res[quitados + i]
        if float(w.get("conf", 0)) < CONF_MIN:
            return None
        return {"tipo": "final", "conf": float(w.get("conf", 0)), "despues": len(pal) - i - 1}

    def alimentar(self, pcm: bytes):
        self.fin_de_frase = False
        if self.v.aceptar(pcm):
            self.parciales = 0
            self.fin_de_frase = True
            return self._final(self.v.resultado())
        pal = self.v.parcial().get("partial", "").split()
        i = self._posicion(pal)
        if i < 0:
            self.parciales = 0
            return None
        self.parciales += 1
        if self.parciales >= PARCIALES_MIN:
            self.parciales = 0
            return {"tipo": "parcial", "conf": 1.0, "despues": len(pal) - i - 1}
        return None

    def cerrar(self):
        d = self._final(self.v.final())
        self.reiniciar()
        return d

    def despues(self, pcm: bytes) -> int:
        """Sin reiniciar: cuántas palabras oye Vosk detrás de "nexo" en la frase en curso (-1 si ya no ve "nexo")."""
        if self.v.aceptar(pcm):
            res = [w.get("word") for w in (self.v.resultado().get("result") or [])]
        else:
            res = self.v.parcial().get("partial", "").split()
        pal = [w for w in res if w != "[unk]"]
        i = self._posicion(list(pal))
        return len(pal) - i - 1 if i >= 0 else -1


class Cadena:
    """Pasa altos (resta la media móvil de 8 ms: saca la continua de ~2000 LSB y el zumbido de la placa del equipo de prueba),
    nivel por marco, piso de ruido que baja rápido y sube muy despacio, y ganancia automática con limitador suave para
    lo que va a Vosk. Todo con numpy: en silencio cuesta décimas de milisegundo por marco."""

    K = 128

    def __init__(self, factor: float = FACTORES["normal"]):
        self.cola = np.zeros(self.K, dtype=np.float32)
        self.factor = factor
        self.piso = None
        self.medidos = []
        self.historia = collections.deque(maxlen=200)   # niveles de los últimos 10 s sin voz: el piso es su mediana
        self.cuenta = 0
        self.racha = 0
        self.ventana = collections.deque([0.0] * 6, maxlen=6)
        self.g = 1.0
        self.niveles = collections.deque(maxlen=200)    # todos los marcos de los últimos 10 s, con puerta o sin ella

    def procesar(self, bruto: bytes):
        x = np.frombuffer(bruto, dtype="<i2").astype(np.float32)
        ext = np.concatenate([self.cola, x])
        self.cola = ext[-self.K:]
        c = np.cumsum(ext, dtype=np.float64)
        media = (c[self.K:] - c[:-self.K]) / self.K
        y = x - media.astype(np.float32)
        nivel = float(np.sqrt(np.mean(y * y)))
        filtrado = np.clip(y, -32767, 32767).astype("<i2")
        return filtrado, nivel

    def medir_arranque(self, nivel: float):
        self.medidos.append(nivel)

    def fijar_piso(self):
        ultimos = self.medidos[-6:]   # el golpe del arranque queda afuera
        if ultimos:
            self.historia.extend(ultimos)
            self.piso = float(np.median(ultimos))
        self.medidos = []

    def hay_voz(self, nivel: float, abierta: bool = False):
        """Devuelve (voz en este marco, abrir la puerta). Con la puerta abierta la historia se alimenta 1 de cada 4
        marcos: si el ruido sube para quedarse (un ventilador), el piso lo alcanza y la puerta no queda trabada."""
        if self.piso is None:
            self.piso = max(nivel, 2.0)
        self.cuenta += 1
        if not abierta or self.cuenta % 4 == 0:
            self.historia.append(nivel)
        if self.cuenta % 10 == 0 and len(self.historia) >= 20:
            orden = sorted(self.historia)
            self.piso = max(orden[len(orden) // 2], 2.0)
        self.niveles.append(nivel)
        voz = nivel > self.piso * self.factor and nivel > MINIMO_VOZ
        self.racha = self.racha + 1 if voz else 0
        return voz, self.racha >= SEGUIDOS

    def umbral(self) -> float:
        return max(MINIMO_VOZ, (self.piso or 0.0) * self.factor)

    def fondo_antes(self) -> list:
        """Los niveles de antes de la frase: los últimos 10 s menos la frase misma (vacío si hay menos de 2 s)."""
        h = list(self.niveles)[:-FRASE_MARCOS]
        return h if len(h) >= FONDO_MIN_MARCOS else []

    def voz_en_fondo(self, fondo: list) -> float:
        """Qué parte del fondo de antes de la frase pasa el umbral de voz (un video o música con voces: algunas sílabas)."""
        u = self.umbral()
        return sum(1 for x in fondo if x > u) / len(fondo) if fondo else 0.0

    def ganancia(self, nivel: float):
        """La ganancia sigue el nivel de los últimos 300 ms en cada marco (es solo aritmética); el audio con ganancia se
        arma solo cuando Vosk lo va a escuchar."""
        self.ventana.append(nivel * nivel)
        n300 = (sum(self.ventana) / len(self.ventana)) ** 0.5
        objetivo = max(1.0, min(GANANCIA_MAX, OBJETIVO / max(n300, 1e-3)))
        self.g += (objetivo - self.g) * (0.5 if objetivo < self.g else 0.05)

    def para_vosk(self, filtrado: bytes) -> bytes:
        y = np.frombuffer(filtrado, dtype="<i2").astype(np.float32) * self.g
        a = np.abs(y)
        y = np.where(a > 24000, np.sign(y) * (24000 + (a - 24000) * 0.25), y)
        return np.clip(y, -32767, 32767).astype("<i2").tobytes()


def silencio_digital(bruto: bytes) -> int:
    """2: ceros exactos; 1: nada por encima de 1 LSB (con la cancelación de eco un micrófono silenciado puede no dar
    ceros exactos); 0: hay señal."""
    if not bruto.strip(b"\x00"):
        return 2
    x = np.frombuffer(bruto, dtype="<i2")
    return 1 if int(x.max()) <= 1 and int(x.min()) >= -1 else 0


def wav(pcm: bytes) -> bytes:
    return (b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, TASA, TASA * 2, 2, 16)
            + b"data" + struct.pack("<I", len(pcm)) + pcm)


def al_panel(tipo: str, cuerpo: bytes, extra: dict | None = None, espera: float = 5.0, ruta: str = "/api/interno/oido") -> dict:
    try:
        with open(TOKEN) as f:
            token = f.read().strip()
        cab = {"X-Nexos-Token": token, "X-Oido": tipo,
               "Content-Type": "audio/wav" if tipo == "orden" else "application/json"}
        for k, v in (extra or {}).items():
            cab[k] = str(v)
        req = urllib.request.Request(f"http://127.0.0.1:{PUERTO}{ruta}", data=cuerpo, method="POST", headers=cab)
        with urllib.request.urlopen(req, timeout=espera) as r:
            return json.load(r)
    except Exception as e:  # noqa: BLE001 - el panel puede estar reiniciándose
        return {"error": str(e)[:120]}


class Oido:
    """La máquina de estados de la escucha, marco a marco. `t` es el momento de cada marco (segundos, reloj monotónico
    en el servicio, simulado en las pruebas): los topes de la toma se miden con él."""

    def __init__(self, vosk, reloj=time.monotonic, detector=None):
        self.det = detector if detector is not None else Detector(vosk)
        self.reloj = reloj
        self.cad = Cadena(FACTORES.get(leer(SENSIBILIDAD, "normal"), FACTORES["normal"]))
        self.anillo = collections.deque(maxlen=ANILLO_S * 1000 // MS)   # marcos filtrados (en memoria)
        self.total = 0
        self.puerta = False
        self.inicio = 0
        self.inicio_frase = 0
        self.colgado = 0
        self.estado = "detectando"   # detectando | orden | esperando_panel
        self.toma = []
        self.voz_despues = 0
        self.t_det = 0.0             # cuándo se oyó la frase
        self.ult_voz = 0.0           # último marco con voz en la toma
        self.vosk_sigue_hasta = 0.0
        self.ignorar = 0
        self.detecciones = self.envios = 0
        self.ocupado_hasta = 0.0
        self.aceptar = None          # filtro de detecciones (sin cancelación y con NexOS hablando)
        self.rechazada = False
        self.con_fondo = False       # la toma empezó con un fondo que habla (un video, música con voces)
        self.umbral_toma = 0.0
        self.racha_toma = 0
        self.frac_fondo = 0.0
        self.n_toma = self.n_voz_toma = 0
        self.max_orden = MAX_ORDEN_S

    # --- un marco de 50 ms ---
    def marco(self, bruto: bytes, t: float | None = None):
        t = self.reloj() if t is None else t
        filtrado, nivel = self.cad.procesar(bruto)
        pcm = filtrado.tobytes()
        if self.ignorar > 0:
            self.ignorar -= 1
            self.cad.medir_arranque(nivel)
            if self.ignorar == 0:
                self.cad.fijar_piso()
            return None
        voz, abrir = self.cad.hay_voz(nivel, self.puerta or self.estado != "detectando")
        self.cad.ganancia(nivel)
        self.anillo.append(pcm)
        self.total += 1
        if self.estado == "orden":
            return self._seguir_orden(pcm, voz, t, nivel)
        if self.estado == "esperando_panel" or t < self.ocupado_hasta:
            return None
        return self._detectar(pcm, voz, abrir, t)

    def _desde(self, inicio: int) -> list:
        n = self.total - inicio
        return list(self.anillo)[-n:] if 0 < n <= len(self.anillo) else list(self.anillo)

    def _detectar(self, pcm: bytes, voz: bool, abrir: bool, t: float):
        if voz and (self.puerta or abrir):
            self.colgado = COLGADO_MS // MS
            if not self.puerta:
                self.puerta = True
                self.rechazada = False
                self.inicio = self.inicio_frase = self.total - 1 - PREROLL_MS // MS
                self.det.reiniciar()
                d = None
                for m in self._desde(self.inicio):   # el pre-roll y el marco actual
                    d = self.det.alimentar(self.cad.para_vosk(m))
                    if d:
                        break
                return self._detectado(d, t) if d else None
        if not self.puerta:
            return None
        d = self.det.alimentar(self.cad.para_vosk(pcm))
        if d:
            return self._detectado(d, t)
        if self.det.fin_de_frase:
            self.inicio_frase = self.total - PREROLL_MS // MS
        if not voz:
            self.colgado -= 1
            if self.colgado <= 0:
                self.puerta = False
                d = self.det.cerrar()
                if d:
                    return self._detectado(d, t)
        return None

    def _detectado(self, d: dict, t: float):
        if self.aceptar is not None and not self.aceptar(d):
            # Sin reiniciar Vosk: si la frase termina con un final confiable, se acepta ese.
            if not self.rechazada:
                self.rechazada = True
                log(f"detección ignorada ({d['tipo']}, conf {d['conf']:.2f}): habla NexOS y no hay cancelación de eco")
            return None
        self.detecciones += 1
        log(f"detectado ({d['tipo']}, conf {d['conf']:.2f}, {d['despues']} palabras después)")
        # La toma arranca donde arrancó la frase de "nexo" (no lo dicho antes en el mismo tramo) y trae todo lo dicho.
        self.toma = self._desde(max(self.inicio, self.inicio_frase))
        # Probado en la laptop: "Hola Nexo, ¿qué hora es?" dicho de corrido se detectó a mitad de la orden; lo que
        # quedaba cayó en la guardia y la toma terminó "sin pedido". Si el parcial no trae palabras después de "nexo",
        # Vosk sigue oyendo SEGUIR_VOSK_S y, si aparecen, hay pedido.
        self.vosk_sigue_hasta = t + SEGUIR_VOSK_S if d["tipo"] == "parcial" and d["despues"] == 0 else 0.0
        if not self.vosk_sigue_hasta:
            self.det.reiniciar()
        self.puerta = False
        self.estado = "orden"
        self.t_det = t
        # Con un fondo que habla, lo que cuenta como voz en la toma se mide contra lo más fuerte del fondo de antes.
        self.frac_fondo = self.cad.voz_en_fondo(self.cad.fondo_antes())
        self.con_fondo = FONDO_CON_VOZ < self.frac_fondo <= FONDO_ES_VOZ
        self.umbral_toma = self.cad.umbral()
        self.n_toma = self.n_voz_toma = self.racha_toma = 0
        self.max_orden = MAX_ORDEN_FONDO_S if self.con_fondo else MAX_ORDEN_S
        self.voz_despues = MIN_VOZ if d["despues"] > 0 else 0
        # Con un final que ya trae la orden, el silencio arranca con 600 ms a cuenta (antes: 12 marcos).
        self.ult_voz = t - COLGADO_MS / 1000 if (d["tipo"] == "final" and d["despues"] > 0) else t
        return "grabando"

    def _distinto_del_fondo(self) -> bool:
        """Con fondo: la toma tiene más marcos "con voz" que el fondo de antes de la frase. Si no, es el mismo fondo (la voz
        de un video) y nunca va como pedido."""
        return self.n_toma > 0 and self.n_voz_toma / self.n_toma > self.frac_fondo + MARGEN_FONDO

    def _seguir_orden(self, pcm: bytes, voz: bool, t: float, nivel: float | None = None):
        self.toma.append(pcm)
        transcurrido = t - self.t_det
        if self.con_fondo and nivel is not None:
            sobre = nivel > self.umbral_toma
            if transcurrido > GUARDIA_S + 1e-6:
                self.n_toma += 1
                self.n_voz_toma += sobre
            self.racha_toma = self.racha_toma + 1 if sobre else 0
            voz = self.racha_toma >= SEGUIDOS   # una sílaba suelta del fondo no alarga la toma
        if self.vosk_sigue_hasta:
            if self.det.despues(self.cad.para_vosk(pcm)) > 0:
                self.voz_despues = max(self.voz_despues, MIN_VOZ)
                self.vosk_sigue_hasta = 0.0
            elif t >= self.vosk_sigue_hasta:
                self.vosk_sigue_hasta = 0.0
            if not self.vosk_sigue_hasta:
                self.det.reiniciar()
        if voz:
            self.ult_voz = t
            if transcurrido > GUARDIA_S + 1e-6:
                self.voz_despues += 1
        hay_pedido = self.voz_despues >= MIN_VOZ
        if self.con_fondo and hay_pedido and not self._distinto_del_fondo():
            hay_pedido = False
        if hay_pedido and t - self.ult_voz >= SILENCIO_FIN_S - 1e-6:
            return self._terminar(True)
        if transcurrido >= self.max_orden - 1e-6:
            if self.con_fondo and not hay_pedido:
                log("toma descartada: se parece al fondo (no va como pedido)")
            return self._terminar(hay_pedido)
        if transcurrido >= SIN_VOZ_S - 1e-6 and not hay_pedido:
            return self._terminar(False)
        return None

    def _terminar(self, pedido: bool):
        self.estado = "esperando_panel"
        audio = b"".join(self.toma)
        self.toma = []
        self.envios += 1
        log(f"toma terminada: {len(audio) / 2 / TASA:.1f} s, {'con' if pedido else 'sin'} pedido")
        return ("orden", audio, pedido)

    def vencida(self, t: float) -> bool:
        """El guardián por reloj: una toma abierta más de 17 s desde la detección no termina nunca bien."""
        return self.estado == "orden" and t - self.t_det >= GUARDIAN_S

    def descartar(self, t: float):
        """Tira la toma (el audio no va a ningún lado) y vuelve a detectar después del tono de cancelado."""
        self.toma = []
        self.estado = "detectando"
        self.puerta = False
        self.vosk_sigue_hasta = 0.0
        self.det.reiniciar()
        self.ocupado_hasta = t + 1.0


# ---------- Estado de la escucha: preferencia, pausa, bloqueo, batería y tecla de silencio ----------

def leer(ruta: str, defecto: str = "") -> str:
    try:
        with open(ruta) as f:
            return f.read().strip()
    except OSError:
        return defecto


def enchufado() -> bool:
    base = "/sys/class/power_supply"
    hay = False
    try:
        for d in os.listdir(base):
            if leer(os.path.join(base, d, "type")) == "Mains":
                hay = True
                if leer(os.path.join(base, d, "online")) == "1":
                    return True
    except OSError:
        return True
    return not hay   # sin cargador conocido (escritorio, VM): como enchufado


_sesion = {"id": "", "hasta": 0.0}


def bloqueada() -> bool:
    """xfce4-screensaver no marca LockedHint en logind (probado en el equipo de prueba: queda en "no" con la pantalla bloqueada), así
    que se le pregunta a él; con la pantalla bloqueada el protector está activo. Sin xfce4-screensaver, LockedHint."""
    try:
        r = subprocess.run(["xfce4-screensaver-command", "-q"], capture_output=True, text=True, timeout=3)
        if r.returncode == 0 and r.stdout:
            return "is active" in r.stdout
    except (OSError, subprocess.SubprocessError):
        pass
    try:
        if not _sesion["id"] or time.time() > _sesion["hasta"]:
            r = subprocess.run(["loginctl", "show-user", str(os.getuid()), "-p", "Display", "--value"],
                               capture_output=True, text=True, timeout=3)
            _sesion["id"] = r.stdout.strip()
            _sesion["hasta"] = time.time() + 60
        if not _sesion["id"]:
            return False
        r = subprocess.run(["loginctl", "show-session", _sesion["id"], "-p", "LockedHint", "--value"],
                           capture_output=True, text=True, timeout=3)
        return r.stdout.strip() == "yes"
    except (OSError, subprocess.SubprocessError):
        return False


def silenciado() -> bool:
    """La tecla de silencio se mira en el micrófono real (la fuente por defecto), no en la fuente sin eco: esa no es la
    fuente por defecto (priority.session = 0) y la tecla no la toca."""
    try:
        r = subprocess.run(["wpctl", "get-volume", "@DEFAULT_AUDIO_SOURCE@"], capture_output=True, text=True, timeout=3)
        return "MUTED" in r.stdout
    except (OSError, subprocess.SubprocessError):
        return False


def eco_vivo() -> bool:
    """¿Existe la fuente sin eco? (nexos-oido-eco cargó el módulo y su nodo está en el grafo)."""
    r = _correr("pw-cli", "ls", "Node", tope=3)
    return bool(r and r.returncode == 0
                and re.search(r'node\.name\s*=\s*"?' + re.escape(ECO_FUENTE) + r'"?\s*$', r.stdout, re.M))


class PwRecord:
    """El micrófono: pw-record a 16 kHz mono en crudo por la salida estándar. Con `objetivo`, graba de ese nodo y no se
    pasa solo a otro si el nodo desaparece (node.dont-reconnect): así la caída de la cancelación se nota."""

    def __init__(self, objetivo: str | None = None):
        props = ("{ node.name = nexos-oido node.description = \"NexOS: escucha Hola Nexo\" media.role = Communication"
                 + (" node.dont-reconnect = true" if objetivo else "") + " }")
        cmd = ["pw-record", "--rate", str(TASA), "--channels", "1", "--format", "s16", "--raw", "--latency", "50ms", "-P", props]
        if objetivo:
            cmd += ["--target", objetivo]
        self.proc = subprocess.Popen(cmd + ["-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)

    def leer(self, espera: float):
        """None: nada en `espera` segundos; b"": terminó; si no, el audio que haya (hasta 200 ms)."""
        listo, _, _ = select.select([self.proc.stdout], [], [], espera)
        if not listo:
            return None
        return self.proc.stdout.read(MARCO * 2 * 4)

    def viva(self) -> bool:
        return self.proc.poll() is None

    def codigo(self):
        return self.proc.poll()

    def cerrar(self):
        self.proc.terminate()
        try:
            self.proc.wait(timeout=2)
        except subprocess.TimeoutExpired:
            self.proc.kill()


class Sistema:
    """Lo que la escucha le pide al equipo. En las pruebas (--archivo y pruebas/test_oido.py) lo reemplaza SistemaSimulado."""

    def __init__(self):
        self._cola = queue.Queue()
        threading.Thread(target=self._avisos, daemon=True).start()

    def _avisos(self):
        # Un solo hilo: los avisos al panel llegan en orden (estado, grabando, cancelada).
        while True:
            tipo, cuerpo, extra = self._cola.get()
            al_panel(tipo, cuerpo, extra)

    ahora = staticmethod(time.monotonic)
    pared = staticmethod(time.time)
    dormir = staticmethod(time.sleep)

    @staticmethod
    def hilo(f, *args):
        t = threading.Thread(target=f, args=args, daemon=True)
        t.start()
        return t

    @staticmethod
    def esperar(hilo, tope: float):
        if hilo is not None and hilo is not threading.current_thread():
            hilo.join(tope)

    preferencia = staticmethod(lambda: leer(PREF, "apagada"))
    pausa = staticmethod(lambda: os.path.exists(PAUSA))
    enchufado = staticmethod(enchufado)
    bloqueada = staticmethod(bloqueada)
    silenciado = staticmethod(silenciado)
    eco_vivo = staticmethod(eco_vivo)

    @staticmethod
    def eco_proceso() -> int:
        """El proceso de nexos-oido-eco: vigilarlo cuesta un stat cada 5 s (pw-cli, en cambio, enumera todo el grafo)."""
        r = _correr("systemctl", "--user", "show", "nexos-oido-eco", "-p", "MainPID", "--value")
        try:
            return int(r.stdout.strip()) if r and r.returncode == 0 else 0
        except ValueError:
            return 0

    @staticmethod
    def eco_sigue(pid) -> bool:
        return bool(pid) and os.path.exists(f"/proc/{pid}")

    hablando = staticmethod(lambda: os.path.exists(HABLANDO))
    abrir_microfono = staticmethod(lambda objetivo: PwRecord(objetivo))

    @staticmethod
    def pausar_audio() -> dict:
        return pausar_audio(Sistema.guardar_pausado)

    @staticmethod
    def reanudar_audio(estado: dict):
        reanudar_audio(estado)

    @staticmethod
    def tono(tipo: str):
        tono(tipo)

    @staticmethod
    def guardar_pausado(estado: dict):
        if not estado.get("reproductores") and estado.get("volumen") is None:
            return
        try:
            fd = os.open(EN_PAUSA, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "w") as f:
                json.dump(estado, f)
        except OSError:
            pass

    @staticmethod
    def anotar_pausados(reproductores: list):
        try:
            with open(PAUSADOS, "w") as f:
                json.dump({"t": time.time(), "reproductores": reproductores}, f)
        except OSError:
            pass

    @staticmethod
    def leer_pausado() -> dict | None:
        try:
            with open(EN_PAUSA) as f:
                return json.load(f)
        except (OSError, ValueError):
            return None

    @staticmethod
    def borrar_pausado():
        try:
            os.remove(EN_PAUSA)
        except OSError:
            pass

    def avisar(self, tipo: str, datos: dict | None = None, extra: dict | None = None):
        self._cola.put((tipo, json.dumps(datos or {}).encode(), extra))

    @staticmethod
    def avisar_ya(tipo: str, datos: dict | None = None):
        al_panel(tipo, json.dumps(datos or {}).encode(), espera=2.0)

    @staticmethod
    def orden(audio: bytes) -> dict:
        return al_panel("orden", wav(audio), {"X-Oido-Pedido": "1"}, espera=60)

    @staticmethod
    def aviso_isla(texto: str):
        al_panel("aviso", json.dumps({"texto": texto}).encode(), ruta="/api/interno/aviso")

    @staticmethod
    def volumen_salida() -> float:
        v = _correr("wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@")
        try:
            return float(v.stdout.split()[1]) if v and v.returncode == 0 else 0.0
        except (IndexError, ValueError):
            return 0.0

    avisado_volumen = staticmethod(lambda: os.path.exists(AVISO_VOLUMEN))

    @staticmethod
    def marcar_avisado_volumen():
        try:
            os.makedirs(os.path.dirname(AVISO_VOLUMEN), exist_ok=True)
            with open(AVISO_VOLUMEN, "w") as f:
                f.write(time.strftime("%Y-%m-%d") + "\n")
        except OSError:
            pass

    @staticmethod
    def escribir_estado(estado: str):
        try:
            with open(ESTADO, "w") as f:
                f.write(estado + "\n")
        except OSError:
            pass

    @staticmethod
    def borrar_estado():
        try:
            os.remove(ESTADO)
        except OSError:
            pass


class Servicio:
    def __init__(self, vosk, sistema=None, detector=None, eco: bool = ECO, avisar_volumen: bool = AVISAR_VOLUMEN):
        self.S = sistema or Sistema()
        self.vosk = vosk
        self.fabrica_detector = detector      # en las pruebas, un detector falso (sin Vosk)
        self.eco_esperado = eco
        self.avisar_volumen = avisar_volumen
        self.oido = self._nuevo_oido()
        self.fuente = None
        self.en_eco = False
        self.estado = ""
        self.lento = {"bloqueada": False, "silenciado": False}
        self.t_lento = {"bloqueada": -1e9, "silenciado": -1e9, "volumen": -1e9}
        self.ceros = self.ceros_exactos = 0
        self.silencio_mirado = False
        self.ultimo_dato = 0.0
        self.hubo_dato = False
        self.t_eco = 0.0
        self.t_en_eco = 0.0
        self.eco_fallas = 0
        self.eco_no_antes = 0.0
        self.primera = True
        self.eco_pid = 0
        self.toma = None                      # lo de la toma abierta: qué se pausó y el hilo que lo pausó
        self.en_vuelo = []                    # tomas mandadas al panel que todavía no volvieron (su audio sigue en pausa)
        self.salidas = []                     # hilos que devuelven el audio de una toma cancelada
        self.volumen_dicho = False

    def _nuevo_oido(self) -> Oido:
        det = self.fabrica_detector() if self.fabrica_detector else None
        o = Oido(self.vosk, self.S.ahora, det)
        o.aceptar = self._aceptar
        return o

    def estado_escucha(self) -> str:
        return "sin_eco" if self.eco_esperado and not self.en_eco else "escuchando"

    def informar(self, estado: str):
        if estado == self.estado:
            return
        self.estado = estado
        log(f"estado: {estado}")
        self.S.escribir_estado(estado)
        self.S.avisar("estado", {"estado": estado})

    def toma_abierta(self) -> bool:
        return self.oido.estado == "orden"

    # --- el micrófono ---
    def abrir(self):
        objetivo = None
        if self.eco_esperado and self.S.ahora() >= self.eco_no_antes:
            # Al arrancar, nexos-oido-eco arranca a la par: se le dan hasta 3 s para publicar su fuente.
            intentos = 6 if self.primera else 1
            for i in range(intentos):
                if self.S.eco_vivo():
                    objetivo = ECO_FUENTE
                    break
                if i + 1 < intentos:
                    self.S.dormir(0.5)
        self.primera = False
        self.fuente = self.S.abrir_microfono(objetivo)
        self.en_eco = objetivo is not None
        self.oido = self._nuevo_oido()
        self.oido.ignorar = ARRANQUE_MS // MS
        self.ceros = self.ceros_exactos = 0
        self.silencio_mirado = False
        self.ultimo_dato = self.t_eco = self.S.ahora()
        self.hubo_dato = False
        if self.en_eco:
            self.t_en_eco = self.ultimo_dato
            self.eco_pid = self.S.eco_proceso()
        log(f"micrófono abierto: {'fuente sin eco' if self.en_eco else 'micrófono real'}")
        self.informar(self.estado_escucha())

    def cerrar(self):
        if self.fuente:
            self.fuente.cerrar()
        self.fuente = None

    def falla_eco(self, ahora: float):
        """La fuente sin eco se cayó o dejó de dar audio: se vuelve a probar en 10 s, 30 s, 90 s... (hasta 10 min)."""
        if self.en_eco and ahora - self.t_en_eco > 300:
            self.eco_fallas = 0
        self.eco_fallas += 1
        self.eco_no_antes = ahora + min(600.0, 10.0 * 3 ** (self.eco_fallas - 1))

    def revisar_eco(self, ahora: float) -> bool:
        """Fuera de una toma. Con la cancelación: cada 5 s se mira que su proceso siga (un stat); si se cayó se pasa al
        micrófono real (si pw-record se queda sin nodo, se nota antes: termina o deja de dar audio). Sin ella: se
        vuelve a probar a los 10 s, 30 s, 90 s... hasta 10 min. Devuelve True si cerró el micrófono para reabrirlo."""
        if not self.eco_esperado or ahora - self.t_eco < MIRAR_ECO_S:
            return False
        self.t_eco = ahora
        if self.en_eco:
            if self.S.eco_sigue(self.eco_pid):
                return False
            log("la cancelación de eco se cayó: sigue con el micrófono real")
            self.falla_eco(ahora)
        elif ahora < self.eco_no_antes:
            return False
        elif not self.S.eco_vivo():
            self.falla_eco(ahora)
            return False
        else:
            log("volvió la cancelación de eco")
        self.cerrar()
        return True

    def fin_de_fuente(self, motivo: str):
        """pw-record terminó (o dejó de dar audio): cancela la toma abierta y vuelve a abrir."""
        codigo = self.fuente.codigo() if self.fuente else None
        if self.toma_abierta():
            self.abortar_toma(motivo)
        estaba_en_eco = self.en_eco
        self.cerrar()
        if estaba_en_eco:
            log(f"la fuente sin eco no da audio ({motivo}): sigue con el micrófono real")
            self.falla_eco(self.S.ahora())
            return
        log(f"pw-record terminó (código {codigo}, {motivo}); se reabre en 3 s")
        self.informar("error")
        self.S.dormir(3)

    # --- pausa, bloqueo, batería y tecla de silencio ---
    def motivo_pausa(self, pref: str, ahora: float, en_toma: bool) -> str:
        if self.S.pausa():
            return "pausa"
        if pref == "automatica" and not self.S.enchufado():
            return "bateria"
        if ahora - self.t_lento["bloqueada"] >= (MIRAR_BLOQUEO_TOMA_S if en_toma else MIRAR_LENTO_S):
            self.t_lento["bloqueada"] = ahora
            self.lento["bloqueada"] = self.S.bloqueada()
        cada = MIRAR_SILENCIO_TOMA_S if en_toma else (MIRAR_SILENCIADO_S if self.lento["silenciado"] else MIRAR_LENTO_S)
        if ahora - self.t_lento["silenciado"] >= cada:
            self.t_lento["silenciado"] = ahora
            self.lento["silenciado"] = self.S.silenciado()
        if self.lento["bloqueada"]:
            return "bloqueada"
        if self.lento["silenciado"]:
            return "silenciado"
        return ""

    def revisar_volumen(self, ahora: float):
        """Criterio 3: con el volumen al máximo la escucha puede fallar; la isla lo dice una sola vez."""
        if not self.avisar_volumen or self.volumen_dicho or ahora - self.t_lento["volumen"] < MIRAR_LENTO_S:
            return
        self.t_lento["volumen"] = ahora
        if self.S.avisado_volumen():
            self.volumen_dicho = True
            return
        if self.S.volumen_salida() >= 0.95:
            self.S.aviso_isla("Con el volumen al máximo puede que no te oiga.")
            self.S.marcar_avisado_volumen()
            self.volumen_dicho = True
            log("aviso de volumen máximo dado (una sola vez)")

    # --- la toma ---
    def _aceptar(self, d: dict) -> bool:
        """Con la cancelación activa, todo pasa (la voz de NexOS está en la referencia). Sin ella, mientras NexOS habla
        solo vale un final de Vosk con confianza alta: la voz propia diciendo "nexo" no tiene que dispararse sola."""
        if self.en_eco or not self.S.hablando():
            return True
        return d.get("tipo") == "final" and float(d.get("conf", 0)) >= CONF_SIN_ECO

    def procesar(self, bruto: bytes, t: float):
        sd = silencio_digital(bruto)
        if sd:
            self.ceros += 1
            self.ceros_exactos = self.ceros_exactos + 1 if sd == 2 else 0
            if self.toma_abierta():
                if self.ceros >= CEROS_TOMA and not self.silencio_mirado:
                    self.silencio_mirado = True
                    if self.S.silenciado():
                        self.lento["silenciado"] = True
                        self.t_lento["silenciado"] = t
                        self.abortar_toma("silenciado")
                        return
                if self.ceros_exactos >= CEROS_TOMA or self.ceros >= CASI_CEROS_TOMA:
                    self.abortar_toma("silencio_digital")
            elif self.ceros == CEROS_FUERA and self.S.silenciado():   # 1 s de silencio digital: la tecla de silencio
                self.lento["silenciado"] = True
                self.t_lento["silenciado"] = t
            return
        self.ceros = self.ceros_exactos = 0
        self.silencio_mirado = False
        r = self.oido.marco(bruto, t)
        if r == "grabando":
            self.al_oir()
        elif isinstance(r, tuple):
            if r[2]:
                toma, self.toma = self.toma, None
                if toma is not None:
                    self.en_vuelo.append(toma)
                self.S.hilo(self.enviar, self.oido, toma, r[1])
            else:   # "Hola Nexo" y nada más en 5 s: es una toma que no termina bien
                self.abortar_toma("sin_orden")

    def al_oir(self):
        self.informar("grabando")
        self.toma = {"pausado": None, "hilo": None}
        # Primero el aviso al panel (corta la voz de NexOS en menos de 500 ms), después lo que suena y el tono.
        self.S.avisar("grabando", {}, {"X-Oido-Detectado": str(int(self.S.pared() * 1000))})
        self.toma["hilo"] = self.S.hilo(self.al_detectar, self.toma)

    def al_detectar(self, toma: dict):
        """En un hilo: pausa lo que suena y hace el tono (meta: menos de 1 s desde "Nexo")."""
        t0 = time.time()
        pausado = self.S.pausar_audio()
        toma["pausado"] = pausado
        self.S.guardar_pausado(pausado)
        self.S.anotar_pausados(pausado["reproductores"])
        self.S.tono("escucha")
        log(f"audio en pausa en {int((time.time() - t0) * 1000)} ms ({len(pausado['reproductores'])} reproductores"
            f"{', volumen bajado' if pausado['volumen'] is not None else ''})")

    def _devolver_audio(self, toma: dict | None):
        """Lo que sonaba vuelve como estaba, una sola vez. Antes se espera al hilo que lo pausó: si no, se reanudaría
        antes de pausar."""
        if not toma or toma.get("devuelto"):
            return
        toma["devuelto"] = True
        self.S.esperar(toma.get("hilo"), 4.0)
        self.S.reanudar_audio(toma.get("pausado") or {})
        self.S.borrar_pausado()

    def abortar_toma(self, motivo: str, final: bool = False):
        """Toda toma que no termina bien sale por acá, siempre en el mismo orden: descarta el audio, devuelve lo que sonaba
        (reproductores o volumen), tono de cancelado, aviso al panel con el motivo y de nuevo a detectar.
        `final`: el proceso termina, así que todo se hace ya y no en un hilo."""
        if self.oido.estado == "detectando" and self.toma is None:
            return
        self.oido.descartar(self.S.ahora())
        toma, self.toma = self.toma, None
        log(f"toma cancelada: {motivo}")
        if final:
            self._salir_de_toma(toma, motivo, True)
        else:
            self.salidas = [h for h in self.salidas if h is not None and h.is_alive()]
            self.salidas.append(self.S.hilo(self._salir_de_toma, toma, motivo, False))
        if self.estado == "grabando" and motivo not in MOTIVOS_DE_PAUSA:
            self.informar(self.estado_escucha())

    def _salir_de_toma(self, toma: dict | None, motivo: str, final: bool):
        self._devolver_audio(toma)
        self.S.tono("cancelado")
        if final:
            self.S.avisar_ya("cancelada", {"motivo": motivo})
        else:
            self.S.avisar("cancelada", {"motivo": motivo})

    def revisar_toma(self, ahora: float):
        if self.oido.vencida(ahora):
            self.abortar_toma("guardian")

    def enviar(self, oido: Oido, toma: dict | None, audio: bytes):
        """En un hilo: la orden va al panel (whisper confirma "nexo"). Con un pedido en curso el panel contesta "ocupado"
        y suena el tono de ocupado. Confirmada o no, lo que sonaba sigue apenas vuelve la respuesta."""
        r = self.S.orden(audio)
        if r.get("ocupado"):
            self.S.tono("ocupado")
        if r.get("reanudar", True) is not False:
            self._devolver_audio(toma)
        elif toma:
            # "Hola Nexo, pausá" o "poné otra cosa": la pausa de la escucha ya es lo que se pidió (control total, 6).
            toma["devuelto"] = True
            self.S.borrar_pausado()
        if toma in self.en_vuelo:
            self.en_vuelo.remove(toma)
        resultado = ("descartado" if r.get("descartado") else "ocupado" if r.get("ocupado")
                     else "ignorado" if r.get("ignorar") else "error" if r.get("error") else r.get("accion", "ok"))
        log(f"respuesta del panel: {resultado}")
        oido.ocupado_hasta = self.S.ahora() + (2.0 if resultado != "descartado" else 0.5)
        oido.estado = "detectando"
        if oido is self.oido and self.estado == "grabando":
            self.informar(self.estado_escucha())

    def recuperar_audio(self):
        """Si una escucha anterior murió en medio de una toma (kill -9), lo que dejó en pausa vuelve a sonar."""
        p = self.S.leer_pausado()
        if p:
            log("una escucha anterior dejó audio en pausa: se devuelve")
            self.S.reanudar_audio(p)
            self.S.borrar_pausado()

    # --- el bucle ---
    def correr(self) -> int:
        self.recuperar_audio()
        buf = b""
        try:
            while True:
                ahora = self.S.ahora()
                pref = self.S.preferencia()
                if pref not in ("automatica", "siempre"):
                    if self.toma_abierta():
                        self.abortar_toma("apagada", final=True)
                    log("escucha apagada: termina el proceso")
                    self.cerrar()
                    self.S.borrar_estado()
                    return 0
                en_toma = self.toma_abierta()
                motivo = self.motivo_pausa(pref, ahora, en_toma)
                if motivo:
                    if en_toma:
                        self.abortar_toma(motivo)
                    if self.fuente:
                        self.cerrar()
                        buf = b""
                    self.informar(motivo)
                    self.S.dormir(0.5)
                    continue
                if self.fuente is not None and not en_toma:
                    if self.revisar_eco(ahora):
                        buf = b""
                    self.revisar_volumen(ahora)
                if self.fuente is None:
                    self.abrir()
                    buf = b""
                datos = self.fuente.leer(0.1 if en_toma else 0.5)
                ahora = self.S.ahora()
                if datos is None:
                    if not self.fuente.viva():
                        self.fin_de_fuente("pw-record")
                        buf = b""
                    elif ahora - self.ultimo_dato > (SIN_DATOS_S if self.hubo_dato else PRIMER_DATO_S):
                        self.fuente.cerrar()
                        self.fin_de_fuente("sin_datos")
                        buf = b""
                    else:
                        self.revisar_toma(ahora)
                    continue
                if not datos:
                    self.fin_de_fuente("pw-record")
                    buf = b""
                    continue
                self.ultimo_dato = ahora
                self.hubo_dato = True
                buf += datos
                n = len(buf) // (MARCO * 2)
                for i in range(n):
                    # Cada marco con su momento: los que llegaron juntos se reparten hacia atrás, 50 ms cada uno.
                    self.procesar(buf[i * MARCO * 2:(i + 1) * MARCO * 2], ahora - (n - 1 - i) * MS / 1000)
                buf = buf[n * MARCO * 2:]
                self.revisar_toma(ahora)
        finally:
            if self.toma_abierta():
                self.abortar_toma("parado", final=True)
            # Al terminar, nada queda en pausa: ni lo de una toma cancelada recién, ni lo de una orden que el panel
            # todavía está transcribiendo (la orden sigue su curso; el audio vuelve ya).
            for h in self.salidas:
                self.S.esperar(h, 5.0)
            for toma in list(self.en_vuelo):
                self._devolver_audio(toma)
            self.cerrar()


# ---------- Audio que suena mientras se toma la orden (regla de la voz de NexOS) ----------
# Apenas se oye "Nexo" (detección parcial) se pausa lo que esté sonando por MPRIS (YouTube, Spotify, VLC...) o, si no hay
# reproductor, se baja el volumen; suena un tono y la orden se toma en silencio. Si whisper no confirma, sigue solo en
# menos de 1 s; sin orden, tono de cancelado y sigue.

def _correr(*args, tope=3):
    try:
        return subprocess.run(list(args), capture_output=True, text=True, timeout=tope)
    except (OSError, subprocess.SubprocessError):
        return None


def es_la_isla(nombre: str, proc: str = "/proc") -> bool:
    """La voz de NexOS no es un reproductor (spec de la voz, 3.2). La ventana de la isla se lanza sin sesión de medios;
    si igual apareciera por MPRIS, se la reconoce por su proceso (chromium.instance<PID> con --class=nexos-panel)."""
    m = re.match(r"chromium\.instance(\d+)$", nombre)
    if not m:
        return False
    try:
        with open(f"{proc}/{m.group(1)}/cmdline", "rb") as f:
            return b"--class=nexos-panel" in f.read()
    except OSError:
        return False


def pausar_audio(anotar=None) -> dict:
    """Pausa lo que suena. `anotar` recibe lo pausado ANTES de cada pausa: si el proceso muere a mitad (kill -9), la
    escucha siguiente lo devuelve (reanudar algo que ya sonaba no cambia nada)."""
    estado = {"reproductores": [], "volumen": None}
    r = _correr("playerctl", "-l")
    for nombre in (r.stdout.split() if r and r.returncode == 0 else []):
        if es_la_isla(nombre):
            continue
        st = _correr("playerctl", "-p", nombre, "status")
        if st and st.stdout.strip() == "Playing":
            estado["reproductores"].append(nombre)
            if anotar:
                anotar(estado)
            _correr("playerctl", "-p", nombre, "pause")
    if not estado["reproductores"]:
        v = _correr("wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@")
        try:
            actual = float(v.stdout.split()[1]) if v and v.returncode == 0 else 0.0
        except (IndexError, ValueError):
            actual = 0.0
        if actual > 0.15 and "MUTED" not in (v.stdout if v else ""):
            estado["volumen"] = actual
            if anotar:
                anotar(estado)
            _correr("wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", "0.15")
    return estado


def reanudar_audio(estado: dict):
    for nombre in estado.get("reproductores", []):
        _correr("playerctl", "-p", nombre, "play")
    if estado.get("volumen") is not None:
        _correr("wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", f"{estado['volumen']:.2f}")


TONOS = {
    "escucha": [(660, 0.07), (880, 0.09)],                     # sube: te escucho
    "cancelado": [(660, 0.09), (440, 0.12)],                   # baja: no hubo orden o se canceló
    "ocupado": [(440, 0.10), (0, 0.07), (440, 0.10)],          # dos iguales: estoy con otro pedido
}


def tono(tipo: str):
    """Un tono corto por la salida de audio (pw-play desde la memoria, sin archivos)."""
    tasa = 22050
    partes = []
    for f, d in TONOS.get(tipo, TONOS["cancelado"]):
        t = np.arange(int(tasa * d)) / tasa
        env = np.minimum(1, np.minimum(t, d - t) / 0.01)
        partes.append((0.25 * env * np.sin(2 * np.pi * f * t) * 32767).astype("<i2"))
    try:
        subprocess.run(["pw-play", "--rate", str(tasa), "--channels", "1", "--format", "s16", "--raw", "-"],
                       input=np.concatenate(partes).tobytes(), timeout=3, stderr=subprocess.DEVNULL)
    except (OSError, subprocess.SubprocessError):
        pass


def cargar_vosk() -> Vosk:
    palabras = list(dict.fromkeys(ALIAS + SALUDOS + [w.strip().lower() for w in RELLENO.split(",") if w.strip()]))
    t0 = time.time()
    v = Vosk(os.environ.get("NEXOS_LIBVOSK", "libvosk.so"), os.environ["NEXOS_VOSK_MODELO"], palabras + ["[unk]"])
    log(f"Vosk listo en {int((time.time() - t0) * 1000)} ms; gramática de {len(palabras) + 1} palabras")
    return v


# ---------- Pruebas sin micrófono: la escucha entera con el reloj simulado ----------

class FinDelArchivo(Exception):
    pass


class FuenteSimulada:
    """Hace de pw-record: el audio del cuarto es el PCM según el reloj simulado (un marco de 50 ms por lectura). Con el
    micrófono cerrado el tiempo pasa igual, como en un cuarto de verdad."""

    def __init__(self, sim, objetivo):
        self.sim = sim
        self.objetivo = objetivo
        self.terminada = False
        self.callada = False

    def leer(self, espera: float):
        s = self.sim
        if self.terminada:
            return b""
        if s.corte is not None and s.t >= s.corte:
            s.corte = None
            self.terminada = True
            s.evento("pw-record termina")
            return b""
        if self.objetivo and not s.eco_vivo() and not s.eco_se_muda:
            self.terminada = True           # node.dont-reconnect: sin la fuente sin eco, pw-record se queda sin nodo
            s.evento("la fuente sin eco desaparece: pw-record termina")
            return b""
        if s.sin_datos is not None and s.t >= s.sin_datos:
            s.sin_datos = None
            self.callada = True
            s.evento("pw-record deja de dar audio")
        if self.callada:
            s.dormir(espera)                # vivo pero callado: el select vence
            return None
        i = int(round(s.t * 1000 / MS))
        if (i + 1) * MARCO * 2 > len(s.pcm):
            raise FinDelArchivo()
        bruto = s.pcm[i * MARCO * 2:(i + 1) * MARCO * 2]
        t = s.t
        s.t += MS / 1000
        if s.ceros_desde is not None and t >= s.ceros_desde:
            bruto = b"\x00" * len(bruto)
        elif s.casi_ceros_desde is not None and t >= s.casi_ceros_desde:
            bruto = (np.arange(MARCO) % 2).astype("<i2").tobytes()   # 0 y 1 LSB
        if s.trabar is not None and t >= s.trabar and s.servicio is not None:
            s.trabar = None
            s.servicio.oido.ignorar = 10 ** 9   # los marcos ya no llegan a la máquina de la toma
            s.evento("la toma deja de recibir marcos (prueba del guardián)")
        return bruto

    def viva(self) -> bool:
        return not self.terminada

    def codigo(self):
        return 0 if self.terminada else None

    def cerrar(self):
        self.terminada = True


class SistemaSimulado:
    """El equipo de mentira para las pruebas: reloj simulado, hilos en el acto y todo lo que se haría, anotado.
    `eco`: True (siempre), un número (hasta ese momento) o False. `eco_se_muda`: al caerse la cancelación, WirePlumber
    pasa pw-record al micrófono real en vez de dejarlo sin nodo (el otro caso posible)."""

    def __init__(self, pcm: bytes = b"", *, ceros_desde=None, casi_ceros_desde=None, corte=None, sin_datos=None,
                 trabar=None, eco=False, eco_se_muda=False, hablando=False, silenciado=None, pausa_desde=None,
                 bloqueo_desde=None, apagar_desde=None, respuesta=None, imprimir=True, reproductores=("musica",)):
        self.t = 0.0
        self.pcm = pcm
        self.fin = len(pcm) / 2 / TASA + 10
        self.ceros_desde, self.casi_ceros_desde, self.corte, self.sin_datos = ceros_desde, casi_ceros_desde, corte, sin_datos
        self.trabar, self.servicio = trabar, None
        self.eco_hasta = float("inf") if eco is True else (eco or None)
        self.eco_desde = 0.0
        self.eco_se_muda = eco_se_muda
        self.esta_hablando = hablando
        self._silenciado = silenciado
        self.pausa_desde, self.bloqueo_desde, self.apagar_desde = pausa_desde, bloqueo_desde, apagar_desde
        self.respuesta = respuesta or {"accion": "pedido"}
        self.imprimir = imprimir
        self.reproductores = list(reproductores)
        self.eventos = []          # (t, texto)
        self.avisos = []           # (t, tipo, datos)
        self.ordenes = []          # audio que fue al panel
        self.sonando = True        # lo que suena en el equipo
        self.aperturas = []        # objetivo de cada pw-record
        self.pausado_guardado = None
        self.estados = []

    def evento(self, texto: str):
        self.eventos.append((round(self.t, 2), texto))
        if self.imprimir:
            print(f"{self.t:6.2f} s  {texto}", flush=True)

    def ahora(self):
        return self.t

    def pared(self):
        return 1_700_000_000 + self.t

    def dormir(self, s):
        self.t += s
        if self.t > self.fin:
            raise FinDelArchivo()

    def hilo(self, f, *args):
        f(*args)
        return None

    def esperar(self, hilo, tope):
        pass

    def preferencia(self):
        return "apagada" if self.apagar_desde is not None and self.t >= self.apagar_desde else "siempre"

    def pausa(self):
        return self.pausa_desde is not None and self.t >= self.pausa_desde

    def enchufado(self):
        return True

    def bloqueada(self):
        return self.bloqueo_desde is not None and self.t >= self.bloqueo_desde

    def silenciado(self):
        if self._silenciado is not None:
            return self._silenciado(self.t)
        return self.ceros_desde is not None and self.t >= self.ceros_desde

    def eco_vivo(self):
        return self.eco_hasta is not None and self.eco_desde <= self.t < self.eco_hasta

    def eco_proceso(self):
        return 1 if self.eco_vivo() else 0

    def eco_sigue(self, pid):
        return bool(pid) and self.eco_vivo()

    def hablando(self):
        return self.esta_hablando(self.t) if callable(self.esta_hablando) else bool(self.esta_hablando)

    def abrir_microfono(self, objetivo):
        self.aperturas.append((round(self.t, 2), objetivo))
        self.evento(f"pw-record abierto ({objetivo or 'micrófono real'})")
        return FuenteSimulada(self, objetivo)

    def pausar_audio(self):
        self.sonando = False
        self.evento("audio en pausa")
        return {"reproductores": list(self.reproductores), "volumen": None if self.reproductores else 1.0}

    def reanudar_audio(self, estado):
        if estado.get("reproductores") or estado.get("volumen") is not None:
            self.sonando = True
            self.evento("audio como estaba")

    def tono(self, tipo):
        self.evento(f"tono {tipo}")

    def guardar_pausado(self, estado):
        self.pausado_guardado = estado

    def anotar_pausados(self, reproductores):
        pass

    def leer_pausado(self):
        return self.pausado_guardado

    def borrar_pausado(self):
        self.pausado_guardado = None

    def avisar(self, tipo, datos=None, extra=None):
        self.avisos.append((round(self.t, 2), tipo, datos or {}))
        if tipo != "estado":
            self.evento(f"panel: {tipo}" + (f" ({datos['motivo']})" if datos and datos.get("motivo") else ""))

    def avisar_ya(self, tipo, datos=None):
        self.avisar(tipo, datos)

    def orden(self, audio):
        self.ordenes.append(audio)
        self.evento(f"panel: orden de {len(audio) / 2 / TASA:.1f} s")
        return dict(self.respuesta)

    def aviso_isla(self, texto):
        self.evento(f"isla: {texto}")

    def volumen_salida(self):
        return 1.0

    def avisado_volumen(self):
        return any("isla:" in e for _, e in self.eventos)

    def marcar_avisado_volumen(self):
        pass

    def escribir_estado(self, estado):
        self.estados.append((round(self.t, 2), estado))

    def borrar_estado(self):
        pass


def leer_wav(ruta: str) -> bytes:
    import wave
    with wave.open(ruta) as w:
        assert w.getframerate() == TASA and w.getnchannels() == 1 and w.getsampwidth() == 2, "hace falta WAV de 16 kHz, mono, 16 bits"
        return w.readframes(w.getnframes())


def probar_archivo(ruta: str, opciones: dict) -> int:
    """La escucha entera sobre un WAV, con el reloj simulado: dice cuándo detecta, qué hace con lo que suena y cómo
    termina cada toma. Con las opciones simula las salidas de una toma (parte C de la spec de la voz)."""
    pcm = leer_wav(ruta)
    sim = SistemaSimulado(pcm, **opciones)
    srv = Servicio(cargar_vosk(), sim, eco=False)
    sim.servicio = srv
    srv.primera = False
    srv.oido.ignorar = 0
    try:
        srv.correr()
    except FinDelArchivo:
        print(f"{sim.t:6.2f} s  fin del archivo (si había una toma abierta, se cancela como al parar el servicio)")
    finally:
        srv.cerrar()
    print(f"detecciones: {srv.oido.detecciones}; órdenes al panel: {len(sim.ordenes)}; "
          f"cancelaciones: {sum(1 for a in sim.avisos if a[1] == 'cancelada')}; "
          f"audio al terminar: {'sonando' if sim.sonando else 'EN PAUSA'}")
    return 0


def _pw_record_simple(fuente: str | None) -> subprocess.Popen:
    cmd = ["pw-record", "--rate", str(TASA), "--channels", "1", "--format", "s16", "--raw", "--latency", "50ms"]
    if fuente:
        cmd += ["--target", fuente]
    return subprocess.Popen(cmd + ["-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, bufsize=0)


def probar_mic(segundos: int, fuente: str | None = None) -> int:
    """Para la prueba de aciertos (criterio 21 de la v3 y 3 a 5 de la voz): el detector real con el micrófono (o con la
    fuente que se indique, por ejemplo la del banco con cancelación), sin mandar nada al panel. Solo cuenta detecciones:
    después de cada una vuelve a detectar en 1 s (sin tomar la orden, que con música de fondo podría durar 15 s y
    tapar la frase siguiente)."""
    p = _pw_record_simple(fuente)
    o = Oido(cargar_vosk())
    o.ignorar = ARRANQUE_MS // MS
    buf, t0 = b"", time.time()
    try:
        while time.time() - t0 < segundos:
            buf += p.stdout.read(MARCO * 2)
            while len(buf) >= MARCO * 2:
                bruto, buf = buf[:MARCO * 2], buf[MARCO * 2:]
                r = o.marco(bruto)
                if r == "grabando":
                    print(f"{time.time() - t0:6.1f} s  OÍDO (detección {o.detecciones})", flush=True)
                    o.descartar(o.reloj())
    finally:
        p.terminate()
    print(f"detecciones: {o.detecciones}; piso final {o.cad.piso or 0:.0f}")
    return 0


def niveles(segundos: int, fuente: str | None = None) -> int:
    p = _pw_record_simple(fuente)
    c = Cadena()
    buf, n, fila = b"", 0, []
    try:
        while n < segundos * 20 + ARRANQUE_MS // MS:
            buf += p.stdout.read(MARCO * 2)
            while len(buf) >= MARCO * 2:
                bruto, buf = buf[:MARCO * 2], buf[MARCO * 2:]
                _, nivel = c.procesar(bruto)
                pico = int(np.max(np.abs(np.frombuffer(bruto, dtype="<i2").astype(np.int32))))
                n += 1
                if n <= ARRANQUE_MS // MS:
                    c.medir_arranque(nivel)
                    if n == ARRANQUE_MS // MS:
                        c.fijar_piso()
                    continue
                fila.append((nivel, c.hay_voz(nivel)[1], pico))
                if len(fila) == 20:
                    nv = [f[0] for f in fila]
                    print(f"nivel med {np.median(nv):7.1f}  max {max(nv):7.1f}  pico {max(f[2] for f in fila):6d}  "
                          f"piso {c.piso:7.1f}  voz {sum(f[1] for f in fila):2d}/20", flush=True)
                    fila = []
    finally:
        p.terminate()
    return 0


def _opcion(nombre: str, tipo=float):
    if nombre in sys.argv:
        i = sys.argv.index(nombre)
        if i + 1 < len(sys.argv):
            return tipo(sys.argv[i + 1])
    return None


def main() -> int:
    if len(sys.argv) > 2 and sys.argv[1] == "--archivo":
        opciones = {k: v for k, v in {
            "ceros_desde": _opcion("--ceros-desde"), "casi_ceros_desde": _opcion("--casi-ceros-desde"),
            "corte": _opcion("--corte"), "sin_datos": _opcion("--sin-datos"), "trabar": _opcion("--trabar"),
        }.items() if v is not None}
        return probar_archivo(sys.argv[2], opciones)
    fuente = _opcion("--fuente", str)
    if len(sys.argv) > 1 and sys.argv[1] == "--probar-mic":
        return probar_mic(int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].isdigit() else 60, fuente)
    if len(sys.argv) > 1 and sys.argv[1] == "--niveles":
        return niveles(int(sys.argv[2]) if len(sys.argv) > 2 and sys.argv[2].isdigit() else 10, fuente)
    if leer(PREF, "apagada") not in ("automatica", "siempre"):
        log("escucha apagada: no arranca")
        return 0

    def parar(*_):
        raise SystemExit(0)   # el finally de correr() cancela la toma abierta y deja el audio como estaba
    signal.signal(signal.SIGTERM, parar)
    return Servicio(cargar_vosk()).correr()


if __name__ == "__main__":
    sys.exit(main())
