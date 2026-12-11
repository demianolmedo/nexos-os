"""banco_voz: las pruebas de la voz que necesitan el equipo (docs/voz-eco-interrupcion-spec.md, criterios 1 a 19).

Corre EN el equipo de prueba, con la rama aplicada (nixos-rebuild) y la sesión gráfica abierta. Todo el audio vive en
memoria (piper --output-raw y pw-play desde la entrada estándar): no se escribe ningún audio a disco (criterio 18).
Cada subcomando deja el equipo como estaba (volumen, micrófono por defecto, pausa de la escucha, preferencia) y termina
con una línea "PASA" o "FALLA" con los números medidos.

Con qué Python: el de nexos-oido (trae numpy).
  PY=$(head -1 "$(readlink -f "$(command -v nexos-oido)")" | sed 's/^#!//; s/ .*//')
  B=~/nexos/flake/panel/pruebas/banco_voz.py

Banco acústico (spec 2.5; criterios 3, 4 y 5): la música sale por los parlantes y es la referencia de una cancelación
de prueba en modo normal (prueba-eco-sink); la frase sale por los mismos parlantes pero NO está en la referencia, así
que para el cancelador es una voz del cuarto. La frase se ajusta al nivel de una persona a un metro (nivel-persona).
  $PY -I $B nivel-persona                      una vez, con una persona: 3 frases a 1 m (se guarda solo el número)
  $PY -I $B aciertos --volumen 50              criterio 3 (también 75 y 100)
  $PY -I $B aciertos --volumen 50 --sin-eco    criterio 4: lo mismo sin cancelación, para comparar
  $PY -I $B falsos --minutos 60                criterio 5: la escucha real con el fondo a 75 %, sin decir la frase
                                               (--fondo actual: usa lo que ya suena, por ejemplo un video de YouTube)

Escucha real (nexos-oido y nexos-oido-eco de verdad):
  $PY -I $B apagada                            criterio 1: con la escucha apagada no queda nada
  $PY -I $B defecto                            criterio 2: la salida y el micrófono por defecto no cambian
  $PY -I $B presupuesto --segundos 300         criterio 6: procesador y memoria, en silencio y con sonido
  $PY -I $B caida                              criterio 7: se para nexos-oido-eco y la escucha sigue sin_eco
  $PY -I $B sin-cortes                         criterio 9: NexOS lee 10 respuestas con "Nexo", "anexo" y "hola"
  $PY -I $B sin-cortes --sin-eco               criterio 9, sin cancelación
  $PY -I $B reproductor                        criterio 11: la voz no figura en playerctl y la tecla de pausa no la toca

Con un micrófono virtual (la frase entra al micrófono sin pasar por los parlantes; el micrófono por defecto se
cambia durante la prueba y se devuelve al terminar):
  $PY -I $B interrumpir --motor-ok             criterio 8: "Hola Nexo, ¿qué hora es?" mientras NexOS habla (hace un pedido)
  $PY -I $B solo-frase                         criterio 10: "Hola Nexo" y nada más mientras habla
  $PY -I $B parar --motor-ok                   criterio 12: "pará" y otra orden con un pedido largo (hace pedidos)
  $PY -I $B silenciar                          criterios 13, 14 y 17: silencio a mitad de la toma y al sacarlo
  $PY -I $B salidas                            criterio 15: pausa, bloqueo (lo desbloquea la persona), pw-record y servicio
  $PY -I $B guardian                           criterio 16: kill -9 a nexos-oido justo después de la detección
  $PY -I $B disco                              criterio 18: ningún audio nuevo en la casa ni en los temporales
  $PY -I $B persona                            criterio 19: diez "Hola Nexo" de una persona a 1 m (cuenta y anota)
  $PY -I $B persona --cada 8                   lo mismo sin teclado: la isla y la voz dicen "Frase N" cada 8 s, con
                                               el video del banco a 75 % (para una sesión guiada por SSH)

--motor-ok: esos dos hacen pedidos al motor elegido en el panel; sin la opción solo corren con el motor Local.

Puerta de energía con la fuente sin eco (spec 2.3: los factores 1,6 / 2,0 / 2,6 y el mínimo de voz se vuelven a
medir): con un video a 75 % y sin hablar, después hablando a un metro, mirar piso, pico y "voz n/20":
  nexos-oido --niveles 30 --fuente nexos-eco-fuente
"""
from __future__ import annotations

import argparse
import os
import re
import signal
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager, nullcontext

import numpy as np

HOME = os.path.expanduser("~")
RUNTIME = os.environ.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
os.environ.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path={RUNTIME}/bus")
os.environ.setdefault("DISPLAY", ":0")
os.environ["PATH"] = "/run/wrappers/bin:/run/current-system/sw/bin:" + os.environ.get("PATH", "")
VOZ = os.path.join(HOME, ".local", "share", "nexos", "voz", "es_MX-ald-medium.onnx")
PAUSA = os.path.join(HOME, ".local", "state", "nexos", "oido-pausa")
NIVEL_PERSONA = os.path.join(HOME, ".local", "state", "nexos", "banco-nivel-persona")   # un número, no audio
ESTADO_OIDO = os.path.join(RUNTIME, "nexos", "oido-estado")
HABLANDO = os.path.join(RUNTIME, "nexos", "hablando")
TOKEN = os.path.join(RUNTIME, "nexos", "token")
PUERTO = 8765


def _cargar_claves():
    """clave_prueba.py, al lado de este archivo (sirve también con python3 -I)."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("clave_prueba", os.path.join(os.path.dirname(os.path.abspath(__file__)), "clave_prueba.py"))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m.Claves(PUERTO, TOKEN, RUNTIME)


# Con frenos, lo de la persona (elegir modelo o motor, bajar, servidores, prender la escucha) va con la clave de la
# ventana del modo de prueba (clave_prueba.py); sin frenos, todo con la del archivo.
CLAVES = _cargar_claves()
TASA_PIPER = 22050
TASA_MIC = 16000

FRASES = [  # 10 órdenes distintas para el banco (criterio 3)
    "Hola Nexo, ¿qué hora es?", "Hola Nexo, abrí la terminal.", "Hola Nexo, subí el volumen.",
    "Hola Nexo, buscá recetas de pan.", "Hola Nexo, cerrá esta ventana.", "Hola Nexo, poné música tranquila.",
    "Hola Nexo, ¿cuánta batería queda?", "Hola Nexo, abrí el gestor de archivos.", "Hola Nexo, bajá el brillo.",
    "Hola Nexo, mostrame las descargas.",
]
# Variaciones de la voz sintética (velocidad y entonación): con una sola voz instalada, es lo que da "10 grabaciones".
VARIANTES = [(1.0, 0.667), (0.9, 0.5), (1.1, 0.8), (0.95, 0.6), (1.05, 0.7), (0.85, 0.55), (1.15, 0.75), (1.0, 0.4),
             (0.92, 0.9), (1.08, 0.5)]
FONDO_TEXTO = (
    "Bienvenidos a un nuevo episodio. Hoy vamos a recorrer la costa con la cámara en mano, vamos a probar la comida "
    "del puerto y a charlar con la gente que vive acá hace años. El texto que leímos ayer hablaba del anexo del "
    "contrato, de la conexión con la ciudad y del próximo viaje. Si les gusta este contenido, suscríbanse y nos vemos "
    "en el siguiente capítulo de la serie, que va a estar lleno de sorpresas y de música."
)
RESPUESTAS_CON_NEXO = [  # criterio 9: NexOS dice "Nexo", "anexo" y "hola" en sus respuestas
    "Hola. El anexo del contrato quedó en la carpeta Documentos.",
    "Nexo es el nombre de este asistente. Hola de nuevo.",
    "Listo: abrí el anexo tres y el anexo cuatro.",
    "Hola, encontré tres archivos con la palabra Nexo en el nombre.",
    "El texto dice: hola Nexo, bienvenido al equipo.",
    "Nexo, NexOS y anexo son palabras distintas: te dejé las tres en la nota.",
    "Hola. Revisé el anexo y no falta ninguna firma.",
    "Guardé la conexión con el servidor Nexo en tus ajustes.",
    "Hola Nexo es la frase para hablarme sin tocar nada.",
    "El anexo B tiene la lista de precios. Hola y gracias.",
]
LARGO = ("Te cuento lo que encontré sobre el clima de la semana. El lunes va a estar nublado con algunas lluvias "
         "por la tarde, el martes sale el sol y la temperatura sube un poco, el miércoles vuelve el viento del sur "
         "y el jueves hay probabilidad de tormentas. El fin de semana se espera tiempo estable y agradable.")


# ---------- utilidades ----------

def sh(*cmd, tope=20, entrada: bytes | None = None) -> str:
    try:
        r = subprocess.run(list(cmd), capture_output=True, timeout=tope, input=entrada)
        return r.stdout.decode(errors="replace")
    except (OSError, subprocess.SubprocessError):
        return ""


def nota(t: str):
    print(time.strftime("%H:%M:%S") + "  " + t, flush=True)


def veredicto(criterio: str, ok: bool, detalle: str) -> int:
    print(f"\n{'PASA' if ok else 'FALLA'}  criterio {criterio}: {detalle}", flush=True)
    return 0 if ok else 1


def api(ruta: str, cuerpo: dict | None = None, metodo: str = "POST") -> dict:
    codigo, d = CLAVES.pedir(ruta, (cuerpo or {}) if metodo == "POST" else None, metodo, 30)
    if codigo >= 400:
        raise urllib.error.HTTPError(f"http://127.0.0.1:{PUERTO}{ruta}", codigo, str(d.get("error", "")), None, None)
    return d


def journal(unidad: str, desde: float) -> list[str]:
    salida = sh("journalctl", "--user", "-u", unidad, "--since", f"@{desde:.3f}", "--no-pager", "-o", "cat", tope=30)
    return [l for l in salida.splitlines() if l.strip()]


def esperar(cond, tope: float, paso: float = 0.1):
    """Espera hasta que cond() dé algo verdadero; devuelve (valor, segundos) o (None, tope)."""
    t0 = time.time()
    while time.time() - t0 < tope:
        v = cond()
        if v:
            return v, time.time() - t0
        time.sleep(paso)
    return None, tope


def leer(ruta: str) -> str:
    try:
        return open(ruta).read().strip()
    except OSError:
        return ""


def estado_oido() -> str:
    return leer(ESTADO_OIDO)


def volumen_salida() -> tuple[float, bool]:
    s = sh("wpctl", "get-volume", "@DEFAULT_AUDIO_SINK@")
    try:
        return float(s.split()[1]), "MUTED" in s
    except (IndexError, ValueError):
        return 0.0, False


def pid_de(unidad: str) -> int:
    try:
        return int(sh("systemctl", "--user", "show", unidad, "-p", "MainPID", "--value").strip() or 0)
    except ValueError:
        return 0


def reproductores() -> dict:
    """{nombre: estado} de lo que publica MPRIS."""
    r = {}
    for n in sh("playerctl", "-l").split():
        r[n] = sh("playerctl", "-p", n, "status").strip()
    return r


@contextmanager
def volumen(v: float | None):
    """Pone la salida en v (0 a 1, como el control de volumen) y la devuelve como estaba."""
    antes, mudo = volumen_salida()
    try:
        if v is not None:
            sh("wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", f"{v:.2f}")
            sh("wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "0")
        yield
    finally:
        sh("wpctl", "set-volume", "@DEFAULT_AUDIO_SINK@", f"{antes:.2f}")
        sh("wpctl", "set-mute", "@DEFAULT_AUDIO_SINK@", "1" if mudo else "0")


@contextmanager
def escucha_en_pausa():
    """La escucha de verdad no tiene que oír el banco: se pausa como con Super+Mayús+M y se devuelve como estaba."""
    ya = os.path.exists(PAUSA)
    if not ya:
        os.makedirs(os.path.dirname(PAUSA), exist_ok=True)
        open(PAUSA, "w").write(time.strftime("%Y-%m-%dT%H:%M:%S") + "\n")
        esperar(lambda: estado_oido() == "pausa", 3)
    try:
        yield
    finally:
        if not ya:
            try:
                os.remove(PAUSA)
            except OSError:
                pass


# ---------- audio en memoria ----------

def piper(texto: str, largo: float = 1.0, ruido: float = 0.667) -> np.ndarray:
    """La frase con la voz de NexOS (piper), en memoria: float32 a 22050 Hz."""
    r = subprocess.run(["piper", "-m", VOZ, "--output-raw", "--length-scale", str(largo), "--noise-scale", str(ruido)],
                       input=texto.encode(), capture_output=True, timeout=120)
    x = np.frombuffer(r.stdout, dtype="<i2").astype(np.float32)
    if not len(x):
        raise SystemExit(f"piper no devolvió audio ({r.stderr.decode(errors='replace')[-200:]})")
    return x / 32768.0


def silencio(s: float) -> np.ndarray:
    return np.zeros(int(s * TASA_PIPER), np.float32)


def musica(segundos: float, semilla: int = 3) -> np.ndarray:
    """Un fondo de música fabricado (acordes, bajo, bombo y platillo), sin derechos de nadie."""
    t = np.arange(int(segundos * TASA_PIPER)) / TASA_PIPER
    rng = np.random.default_rng(semilla)
    acordes = [(220.0, 277.2, 329.6), (196.0, 246.9, 293.7), (174.6, 220.0, 261.6), (196.0, 246.9, 311.1)]
    x = np.zeros_like(t, dtype=np.float32)
    compas = 2.0
    for i, a in enumerate(acordes * int(segundos / compas / 4 + 1)):
        ini, fin = int(i * compas * TASA_PIPER), int((i + 1) * compas * TASA_PIPER)
        if ini >= len(t):
            break
        tt = t[ini:fin] - t[ini]
        env = np.minimum(1, tt / 0.05) * np.exp(-tt / 1.6)
        for f in a:
            x[ini:fin] += 0.08 * env * (np.sin(2 * np.pi * f * tt) + 0.3 * np.sin(4 * np.pi * f * tt))
        x[ini:fin] += 0.12 * env * np.sin(2 * np.pi * a[0] / 2 * tt)
    for b in np.arange(0, segundos, 0.5):   # bombo
        i = int(b * TASA_PIPER)
        tt = np.arange(int(0.15 * TASA_PIPER)) / TASA_PIPER
        seg = 0.5 * np.exp(-tt / 0.04) * np.sin(2 * np.pi * (60 + 80 * np.exp(-tt / 0.02)) * tt)
        x[i:i + len(seg)] += seg[:max(0, len(x) - i)]
    for b in np.arange(0.25, segundos, 0.5):   # platillo
        i = int(b * TASA_PIPER)
        n = int(0.05 * TASA_PIPER)
        seg = 0.06 * rng.normal(0, 1, n) * np.exp(-np.arange(n) / (0.01 * TASA_PIPER))
        x[i:i + n] += seg[:max(0, len(x) - i)]
    return x.astype(np.float32)


def fondo(segundos: float) -> np.ndarray:
    """El "video": alguien que habla (piper) sobre música, a nivel de un video de YouTube."""
    voz = piper(FONDO_TEXTO, 1.0, 0.7)
    vueltas = int(np.ceil(segundos * TASA_PIPER / len(voz)))
    voz = np.tile(voz, vueltas)[:int(segundos * TASA_PIPER)]
    x = 0.7 * voz + musica(segundos)[:len(voz)]
    return (x / max(1e-6, np.abs(x).max()) * 0.8).astype(np.float32)


def a_bytes(x: np.ndarray, g: float = 1.0) -> bytes:
    y = x * g
    if np.abs(y).max() > 0.99:
        nota(f"aviso: la frase recorta (pico {np.abs(y).max():.2f}); se limita")
    return (np.clip(y, -0.99, 0.99) * 32767).astype("<i2").tobytes()


class Reproductor:
    """pw-play desde la memoria, en un hilo. `objetivo`: un nodo (si no, la salida por defecto)."""

    def __init__(self, x: np.ndarray, objetivo: str | None = None, nombre: str = "banco", ganancia: float = 1.0,
                 vueltas: int = 1, tasa: int = TASA_PIPER):
        cmd = ["pw-play", "--raw", "--rate", str(tasa), "--channels", "1", "--format", "s16",
               "-P", f"{{ node.name = {nombre} media.role = Music }}"]
        if objetivo:
            cmd += ["--target", objetivo]
        self.p = subprocess.Popen(cmd + ["-"], stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.datos = a_bytes(x, ganancia)
        self.vueltas = vueltas
        self.h = threading.Thread(target=self._dar, daemon=True)
        self.h.start()

    def _dar(self):
        try:
            for _ in range(self.vueltas):
                for i in range(0, len(self.datos), 8192):
                    self.p.stdin.write(self.datos[i:i + 8192])
            self.p.stdin.close()
        except (BrokenPipeError, ValueError):
            pass

    def esperar(self):
        self.h.join()
        self.p.wait()

    def parar(self):
        try:
            self.p.terminate()
            self.p.wait(timeout=3)
        except (subprocess.TimeoutExpired, OSError):
            self.p.kill()


def decir(x: np.ndarray, ganancia: float = 1.0, objetivo: str | None = None, linkear_a: str | None = None):
    """Reproduce y espera a que termine. Con `linkear_a`, la frase entra a ese nodo sin pasar por los parlantes."""
    if linkear_a:
        p = subprocess.Popen(["pw-play", "--raw", "--rate", str(TASA_PIPER), "--channels", "1", "--format", "s16",
                              "-P", "{ node.name = banco-frase node.autoconnect = false }", "-"],
                             stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
        esperar(lambda: "banco-frase:" in sh("pw-link", "-o"), 3, 0.02)
        for o in [l for l in sh("pw-link", "-o").split() if l.startswith("banco-frase:")]:
            sh("pw-link", o, f"{linkear_a}:input_MONO")
        p.stdin.write(a_bytes(x, ganancia))
        p.stdin.close()
        p.wait()
        return
    r = Reproductor(x, objetivo, "banco-frase", ganancia)
    r.esperar()


class Grabador:
    """pw-record desde la memoria (nunca a disco), para medir niveles."""

    def __init__(self, fuente: str | None = None):
        cmd = ["pw-record", "--raw", "--rate", str(TASA_MIC), "--channels", "1", "--format", "s16"]
        if fuente:
            cmd += ["--target", fuente]
        self.p = subprocess.Popen(cmd + ["-"], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        self.trozos = []
        self.h = threading.Thread(target=self._leer, daemon=True)
        self.h.start()

    def _leer(self):
        while True:
            d = self.p.stdout.read(3200)
            if not d:
                break
            self.trozos.append(d)

    def parar(self) -> np.ndarray:
        self.p.terminate()
        self.p.wait(timeout=3)
        self.h.join(2)
        x = np.frombuffer(b"".join(self.trozos), dtype="<i2").astype(np.float32)
        self.trozos = []
        return x


def nivel_voz(x: np.ndarray) -> float:
    """Nivel de la voz como lo ve nexos-oido: RMS por marco de 50 ms tras el pasa altos, percentil 90."""
    if len(x) < 1600:
        return 0.0
    k = 128
    c = np.cumsum(np.concatenate([np.zeros(1), x]))
    media = np.concatenate([np.full(k, x[:k].mean()), (c[k:-1] - c[:-k - 1]) / k])[:len(x)]
    y = x - media
    n = len(y) // 800
    rms = np.sqrt((y[:n * 800].reshape(n, 800) ** 2).mean(axis=1))
    return float(np.percentile(rms, 90))


# ---------- cancelación de prueba y micrófono virtual ----------

def conf_produccion() -> str:
    linea = sh("systemctl", "--user", "show", "nexos-oido-eco", "-p", "ExecStart", "--value")
    m = re.search(r"-c\s+(\S+\.conf)", linea)
    if not m:
        raise SystemExit("no encuentro la configuración de nexos-oido-eco (¿está aplicada la rama?)")
    return open(m.group(1)).read()


@contextmanager
def cancelacion_de_prueba():
    """La misma cancelación que nexos-oido-eco pero en modo normal (spec 2.5, paso 1): crea prueba-eco-sink."""
    txt = conf_produccion()
    txt = txt.replace("monitor.mode = true", "monitor.mode = false")
    for viejo, nuevo in (("nexos-eco-captura", "prueba-eco-captura"), ("nexos-eco-fuente", "prueba-eco-fuente"),
                         ("nexos-eco-referencia", "prueba-eco-sink")):
        txt = txt.replace(viejo, nuevo)
    txt = re.sub(r"(\n\s*)sink\.props = \{", r'\1playback.props = { node.name = "prueba-eco-salida" }\1sink.props = { priority.session = 0', txt, count=1)
    d = os.path.join(RUNTIME, "nexos-banco")
    os.makedirs(d, exist_ok=True)
    ruta = os.path.join(d, "prueba-eco.conf")
    open(ruta, "w").write(txt)
    p = subprocess.Popen(["pipewire", "-c", ruta], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        ok, _ = esperar(lambda: 'node.name = "prueba-eco-fuente"' in sh("pw-cli", "ls", "Node"), 10, 0.3)
        if not ok:
            raise SystemExit("la cancelación de prueba no arrancó")
        yield
    finally:
        p.terminate()
        p.wait(timeout=5)
        os.remove(ruta)


def ruido_de_cuarto(segundos: float) -> np.ndarray:
    rng = np.random.default_rng(11)
    b = rng.normal(0, 1, int(segundos * TASA_PIPER)).astype(np.float32)
    b = np.cumsum(b) * 0.02            # rosado aproximado
    b -= np.convolve(b, np.ones(64) / 64, mode="same")
    return (b / np.abs(b).max() * 0.01).astype(np.float32)


@contextmanager
def microfono_virtual():
    """Un micrófono de mentira como fuente por defecto, con ruido de cuarto (un micrófono real nunca da ceros exactos).
    La captura de nexos-oido-eco y nexos-oido pasan a él; al terminar se devuelve el micrófono por defecto de antes."""
    antes = sh("pw-metadata", "0", "default.configured.audio.source")
    m = re.search(r"value:'(\{.*?\})'", antes)
    previo = m.group(1) if m else ""
    nodo = subprocess.Popen(["pw-cli", "-m", "create-node", "adapter",
                             "{ factory.name=support.null-audio-sink node.name=nexos-prueba-mic "
                             "node.description=\"Prueba NexOS\" media.class=Audio/Source/Virtual audio.position=[MONO] }"],
                            stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ruido = None
    try:
        ok, _ = esperar(lambda: "nexos-prueba-mic:input_MONO" in sh("pw-link", "-i"), 10, 0.2)
        if not ok:
            raise SystemExit("no se pudo crear el micrófono virtual")
        sh("pw-metadata", "0", "default.configured.audio.source", '{"name":"nexos-prueba-mic"}', "Spa:String:JSON")
        ruido = subprocess.Popen(["pw-play", "--raw", "--rate", str(TASA_PIPER), "--channels", "1", "--format", "s16",
                                  "-P", "{ node.name = banco-ruido node.autoconnect = false }", "-"],
                                 stdin=subprocess.PIPE, stderr=subprocess.DEVNULL)
        esperar(lambda: "banco-ruido:" in sh("pw-link", "-o"), 3, 0.05)
        for o in [l for l in sh("pw-link", "-o").split() if l.startswith("banco-ruido:")]:
            sh("pw-link", o, "nexos-prueba-mic:input_MONO")
        datos = a_bytes(ruido_de_cuarto(60))

        def dar():
            try:
                while True:
                    ruido.stdin.write(datos)
            except (BrokenPipeError, ValueError, OSError):
                pass
        threading.Thread(target=dar, daemon=True).start()
        # La escucha y su cancelación (BindsTo) arrancan de nuevo con el micrófono nuevo como fuente por defecto.
        sh("systemctl", "--user", "restart", "nexos-oido")
        ok, _ = esperar(lambda: estado_oido() in ("escuchando", "sin_eco"), 15, 0.3)
        time.sleep(1.5)
        enlazado = sh("pw-link", "-l")
        nota(f"micrófono virtual listo; escucha: {estado_oido()}; "
             f"la captura {'toma' if 'nexos-prueba-mic:capture_MONO' in enlazado else 'NO toma'} el micrófono virtual")
        yield "nexos-prueba-mic"
    finally:
        if ruido:
            ruido.kill()
        if previo:
            sh("pw-metadata", "0", "default.configured.audio.source", previo, "Spa:String:JSON")
        else:
            sh("pw-metadata", "-d", "0", "default.configured.audio.source")
        nodo.kill()
        sh("wpctl", "set-mute", "@DEFAULT_AUDIO_SOURCE@", "0")
        sh("systemctl", "--user", "restart", "nexos-oido")


def frase_en_memoria(i: int = 0, texto: str | None = None) -> np.ndarray:
    largo, ruido = VARIANTES[i % len(VARIANTES)]
    return np.concatenate([silencio(0.3), piper(texto or FRASES[i], largo, ruido), silencio(0.3)])


GANANCIA_VIRTUAL = 0.35   # la frase en el micrófono virtual: nivel parecido al de una persona cerca


def oir_frase_virtual(texto: str):
    decir(frase_en_memoria(0, texto), GANANCIA_VIRTUAL, linkear_a="nexos-prueba-mic")


def lineas(unidad: str, desde: float, patron: str) -> list[str]:
    return [l for l in journal(unidad, desde) if re.search(patron, l)]


def esperar_deteccion(desde: float, tope: float = 8) -> float | None:
    v, s = esperar(lambda: lineas("nexos-oido", desde, r"detectado \("), tope, 0.2)
    return s if v else None


def motor_gratis() -> bool:
    try:
        return api("/api/estado", metodo="GET").get("ajustes", {}).get("motor") == "local"
    except Exception:  # noqa: BLE001
        return False


# ---------- criterios ----------

def c_nivel_persona(a) -> int:
    print("Paso 4 del banco: una persona a un metro del equipo dice tres frases ('Hola Nexo, ¿qué hora es?' y otras dos)."
          "\nNo se guarda audio: solo el nivel (un número). Empieza en 3 s y dura 15 s.")
    with escucha_en_pausa():
        time.sleep(3)
        g = Grabador()
        nota("hablá ahora")
        time.sleep(15)
        x = g.parar()
    n = nivel_voz(x)
    open(NIVEL_PERSONA, "w").write(f"{n:.1f}\n")
    return veredicto("3 (paso 4)", n > 50, f"nivel de una persona a 1 m: {n:.0f} LSB (guardado en {NIVEL_PERSONA})")


def calibrar(x: np.ndarray, objetivo: float, intentos: int = 4) -> float:
    """La ganancia con la que la frase, por los parlantes, llega al micrófono como una persona a un metro."""
    g = 0.3
    for _ in range(intentos):
        rec = Grabador()
        time.sleep(0.3)
        decir(x, g)
        time.sleep(0.3)
        n = nivel_voz(rec.parar())
        nota(f"calibración: ganancia {g:.3f} -> nivel {n:.0f} (objetivo {objetivo:.0f})")
        if n <= 0:
            break
        if abs(n - objetivo) / objetivo < 0.15:
            return g
        g = min(3.0, g * objetivo / n)
    return g


def c_aciertos(a) -> int:
    if not os.path.exists(NIVEL_PERSONA):
        raise SystemExit("primero: nivel-persona (una vez, con una persona)")
    objetivo = float(leer(NIVEL_PERSONA))
    vol = a.volumen / 100
    oido = sh("sh", "-c", "command -v nexos-oido").strip()
    frases = [frase_en_memoria(i) for i in range(10)]
    musica_video = fondo(90)
    aciertos = 0
    with escucha_en_pausa(), volumen(vol):
        g = calibrar(frases[0], objetivo)
        with cancelacion_de_prueba() if not a.sin_eco else nullcontext():
            fuente = "prueba-eco-fuente" if not a.sin_eco else None
            destino = "prueba-eco-sink" if not a.sin_eco else None
            video = Reproductor(musica_video, destino, "banco-video", vueltas=10)
            time.sleep(3)
            cuenta = subprocess.Popen([oido, "--probar-mic", "100"] + (["--fuente", fuente] if fuente else []),
                                      stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
            oidas = []
            threading.Thread(target=lambda: [oidas.append(time.time()) for l in cuenta.stdout if "OÍDO" in l],
                             daemon=True).start()
            time.sleep(3)
            for i, x in enumerate(frases):
                t0 = time.time()
                decir(x, g)
                time.sleep(4.5)
                ok = any(t0 <= t <= time.time() for t in oidas)
                aciertos += ok
                nota(f"frase {i + 1}: {'oída' if ok else 'NO oída'}")
            cuenta.terminate()
            video.parar()
    meta = {50: 9, 75: 8}.get(a.volumen)
    detalle = f"volumen {a.volumen} %, {'sin' if a.sin_eco else 'con'} cancelación: {aciertos} de 10 (ganancia de la frase {g:.3f})"
    if a.sin_eco or meta is None:
        if a.volumen == 100 and not a.sin_eco and aciertos < 7:
            detalle += ". Menos de 7: prender el aviso de volumen máximo (NEXOS_OIDO_AVISO_VOLUMEN=1) y decidir"
        return veredicto("3/4", True, detalle + " (se anota)")
    return veredicto("3", aciertos >= meta, detalle + f" (meta {meta})")


def c_falsos(a) -> int:
    desde = time.time()
    with volumen(0.75):
        video = None
        if a.fondo == "propio":
            video = Reproductor(fondo(600), None, "banco-video", vueltas=int(a.minutos / 10) + 1)
        nota(f"{a.minutos} min con el fondo a 75 %, sin decir la frase")
        time.sleep(a.minutos * 60)
        if video:
            video.parar()
    det = lineas("nexos-oido", desde, r"detectado \(")
    llegaron = lineas("nexos-oido", desde, r"respuesta del panel: (pedido|caja|parar|ocupado|callar)")
    return veredicto("5", len(det) < 1,
                     f"{len(det)} detecciones que llegaron al panel en {a.minutos} min; {len(llegaron)} confirmadas por whisper")


def c_apagada(a) -> int:
    pref = leer(os.path.join(HOME, ".config", "nexos", "escucha")) or "apagada"
    try:
        api("/api/escucha", {"preferencia": "apagada"})
        time.sleep(3)
        eco = sh("pgrep", "-f", "nexos-oido-eco").split()
        oido = sh("pgrep", "nexos-oido").split()
        fuente = "nexos-eco-fuente" in sh("wpctl", "status")
    finally:
        if pref != "apagada":
            # Con las claves separadas (rama frenos), un programa puede APAGAR la escucha pero no prenderla: eso lo hace
            # la persona en la isla. Si el panel no deja, se le pide a la persona por la isla.
            try:
                api("/api/escucha", {"preferencia": pref})
            except urllib.error.HTTPError as e:
                if e.code != 403:
                    raise
                anunciar("La prueba apagó 'Hola Nexo': volvé a prenderla en Más, Escucha", "isla")
                nota("la escucha quedó apagada: la persona la vuelve a prender en la isla (Más, Escucha)")
    return veredicto("1", not eco and not oido and not fuente,
                     f"pgrep nexos-oido-eco: {eco or 'nada'}; pgrep nexos-oido: {oido or 'nada'}; "
                     f"nexos-eco-fuente en wpctl: {'sí' if fuente else 'no'}")


def nombre_defecto(cual: str) -> str:
    s = sh("wpctl", "inspect", f"@DEFAULT_AUDIO_{cual}@")
    m = re.search(r'node\.name = "([^"]+)"', s)
    return m.group(1) if m else "?"


def c_defecto(a) -> int:
    con = (nombre_defecto("SINK"), nombre_defecto("SOURCE"))
    hay = "nexos-eco-fuente" in sh("wpctl", "status")
    sh("systemctl", "--user", "stop", "nexos-oido-eco")
    time.sleep(2)
    sin = (nombre_defecto("SINK"), nombre_defecto("SOURCE"))
    sh("systemctl", "--user", "start", "nexos-oido-eco")
    ok = hay and con == sin and not any(n.startswith("nexos-eco") for n in con)
    return veredicto("2", ok, f"con la cancelación: salida {con[0]}, micrófono {con[1]}; sin ella: {sin[0]}, {sin[1]}; "
                              f"fuente sin eco {'presente' if hay else 'AUSENTE'}. El volumen del panel actúa sobre "
                              f"@DEFAULT_AUDIO_SINK@, que es la misma salida")


def uso(pids: list[int]) -> tuple[float, float]:
    """(segundos de procesador, MB de memoria) sumando los procesos."""
    cpu, mem = 0.0, 0.0
    hz = os.sysconf("SC_CLK_TCK")
    for p in pids:
        try:
            campos = open(f"/proc/{p}/stat").read().rsplit(")", 1)[1].split()
            cpu += (int(campos[11]) + int(campos[12])) / hz
            for l in open(f"/proc/{p}/status"):
                if l.startswith("VmRSS:"):
                    mem += int(l.split()[1]) / 1024
        except (OSError, IndexError, ValueError):
            pass
    return cpu, mem


def procesos_escucha() -> list[int]:
    oido, eco = pid_de("nexos-oido"), pid_de("nexos-oido-eco")
    hijos = [int(x) for x in sh("pgrep", "-P", str(oido)).split()] if oido else []
    return [p for p in [oido, eco] + hijos if p]


def medir(segundos: int) -> tuple[float, float, float]:
    pids = procesos_escucha()
    pw = [int(x) for x in sh("pgrep", "-x", "pipewire").split()]
    c0, _ = uso(pids)
    p0, _ = uso(pw)
    t0 = time.time()
    mem_max = 0.0
    while time.time() - t0 < segundos:
        time.sleep(10)
        mem_max = max(mem_max, uso(pids)[1])
    c1, _ = uso(pids)
    p1, _ = uso(pw)
    dt = time.time() - t0
    return (c1 - c0) / dt * 100, mem_max, (p1 - p0) / dt * 100


def c_presupuesto(a) -> int:
    if estado_oido() not in ("escuchando",):
        nota(f"aviso: la escucha está en '{estado_oido()}' (se espera 'escuchando', con la cancelación)")
    nota(f"en silencio, {a.segundos} s (que no suene nada)")
    cpu_s, mem_s, pw_s = medir(a.segundos)
    nota(f"con sonido a 75 %, {a.segundos} s")
    with volumen(0.75):
        video = Reproductor(fondo(120), None, "banco-video", vueltas=int(a.segundos / 120) + 1)
        cpu_v, mem_v, pw_v = medir(a.segundos)
        video.parar()
    ok = cpu_s < 5 and cpu_v < 35 and max(mem_s, mem_v) < 260
    return veredicto("6", ok, f"nexos-oido + nexos-oido-eco + pw-record: {cpu_s:.1f} % de un núcleo en silencio, "
                              f"{cpu_v:.1f} % con sonido; memoria máx. {max(mem_s, mem_v):.0f} MB. "
                              f"(PipeWire, para anotar: {pw_s:.1f} % y {pw_v:.1f} %)")


def c_caida(a) -> int:
    if estado_oido() != "escuchando":
        raise SystemExit(f"la escucha tiene que estar escuchando con la cancelación (está en '{estado_oido()}')")
    desde = time.time()
    sh("systemctl", "--user", "stop", "nexos-oido-eco")
    v, s = esperar(lambda: estado_oido() == "sin_eco" and lineas("nexos-oido", desde, "micrófono abierto: micrófono real"), 15, 0.2)
    enlazado = re.findall(r"(\S+):capture_\w+\n\s+\|-> nexos-oido:", sh("pw-link", "-l"))
    nota(f"sin cancelación en {s:.1f} s; nexos-oido graba de: {', '.join(enlazado) or '?'}")
    # Sin cancelación, una frase por los parlantes llega al micrófono como la de una persona (nada la resta).
    t1 = time.time()
    decir(frase_en_memoria(0, "Hola Nexo."), 0.3)
    oida = esperar_deteccion(t1, 10)
    sh("systemctl", "--user", "start", "nexos-oido-eco")
    vuelve, s2 = esperar(lambda: estado_oido() == "escuchando", 120, 1.0)   # se la vuelve a buscar a los 10, 30, 90 s
    nota(f"la cancelación {'volvió' if vuelve else 'NO volvió'} en {s2:.0f} s")
    return veredicto("7", bool(v) and s < 10 and oida is not None,
                     f"pasó a sin_eco en {s:.1f} s (meta < 10), grabando de {', '.join(enlazado) or '?'}; "
                     f"'Hola Nexo' {'detectado' if oida is not None else 'NO detectado'}")


def preparar_motor(a):
    if not a.motor_ok and not motor_gratis():
        raise SystemExit("esta prueba hace pedidos: elegí el motor Local en el panel o pasá --motor-ok")


def c_interrumpir(a) -> int:
    preparar_motor(a)
    with microfono_virtual():
        desde = time.time()
        api("/api/interno/decir", {"texto": LARGO})
        if not esperar(lambda: os.path.exists(HABLANDO), 30)[0]:
            raise SystemExit("NexOS no empezó a hablar")
        time.sleep(3)
        oir_frase_virtual("Hola Nexo, ¿qué hora es?")
        corte, _ = esperar(lambda: lineas("nexos-panel", desde, r"voz de NexOS cortada a \d+ ms"), 10, 0.2)
        ms = int(re.search(r"cortada a (\d+) ms", corte[0]).group(1)) if corte else None
        time.sleep(15)
        volvio = bool(lineas("nexos-panel", desde, r"la voz sigue"))
        e = api("/api/estado", metodo="GET")
        textos = [p.get("texto", "") for p in (e.get("recientes") or [])] + [(e.get("actual") or {}).get("texto", "")]
        hora = any("hora" in t.lower() for t in textos)
    return veredicto("8", ms is not None and ms < 500 and not volvio and hora,
                     f"voz cortada a {ms} ms de la detección (meta < 500); {'volvió' if volvio else 'no volvió'}; "
                     f"pedido de la hora {'hecho' if hora else 'NO hecho'}")


def c_sin_cortes(a) -> int:
    if a.sin_eco:
        sh("systemctl", "--user", "stop", "nexos-oido-eco")
        esperar(lambda: estado_oido() == "sin_eco", 15)
    desde = time.time()
    antes = ids_de_pedidos()
    try:
        for i, t in enumerate(RESPUESTAS_CON_NEXO):
            api("/api/interno/decir", {"texto": t})
            esperar(lambda: os.path.exists(HABLANDO), 30)
            esperar(lambda: not os.path.exists(HABLANDO), 60)
            time.sleep(2)
            nota(f"respuesta {i + 1} leída")
    finally:
        if a.sin_eco:
            sh("systemctl", "--user", "start", "nexos-oido-eco")
    cortes = lineas("nexos-panel", desde, r"voz de NexOS cortada")
    det = lineas("nexos-oido", desde, r"detectado \(")
    nuevos = len(ids_de_pedidos() - antes)
    return veredicto("9", not cortes and nuevos <= 0,
                     f"{'sin' if a.sin_eco else 'con'} cancelación: {len(cortes)} cortes, {len(det)} detecciones, "
                     f"{max(0, nuevos)} pedidos nuevos (meta: 0 cortes y 0 pedidos)")


def c_solo_frase(a) -> int:
    with microfono_virtual():
        desde = time.time()
        api("/api/interno/decir", {"texto": LARGO})
        esperar(lambda: os.path.exists(HABLANDO), 30)
        time.sleep(3)
        oir_frase_virtual("Hola Nexo.")
        corte, _ = esperar(lambda: lineas("nexos-panel", desde, r"voz de NexOS cortada"), 10, 0.2)
        cancel, s = esperar(lambda: lineas("nexos-oido", desde, r"toma cancelada: sin_orden"), 12, 0.2)
        det = lineas("nexos-oido", desde, r"detectado \(")
        volvio, _ = esperar(lambda: os.path.exists(HABLANDO), 8, 0.2)
    print("(El texto de la respuesta tiene que seguir en la isla: se mira en la pantalla.)")
    return veredicto("10", bool(corte) and bool(cancel) and not volvio,
                     f"voz {'cortada' if corte else 'NO cortada'}; tono de cancelado {'sí' if cancel else 'no'}; "
                     f"la voz {'VOLVIÓ' if volvio else 'no volvió'}; detecciones {len(det)}")


def c_reproductor(a) -> int:
    api("/api/interno/decir", {"texto": LARGO})
    esperar(lambda: os.path.exists(HABLANDO), 30)
    time.sleep(1)
    lista = sh("playerctl", "-l").split()
    isla = []
    for n in lista:
        m = re.match(r"chromium\.instance(\d+)$", n)
        try:
            if m and b"--class=nexos-panel" in open(f"/proc/{m.group(1)}/cmdline", "rb").read():
                isla.append(n)
        except OSError:
            pass
    antes = reproductores()
    sh("xdotool", "key", "XF86AudioPlay")
    time.sleep(1.5)
    despues = reproductores()
    sigue = os.path.exists(HABLANDO)
    video = [n for n, e in antes.items() if e == "Playing"]
    pausado = all(despues.get(n) == "Paused" for n in video)
    if video:
        sh("xdotool", "key", "XF86AudioPlay")
    detalle = (f"playerctl -l: {lista or 'nada'}; la isla {'APARECE' if isla else 'no aparece'}; tecla de pausa: la voz "
               f"{'sigue' if sigue else 'SE CORTÓ'}" + (f", el video {'se pausó' if pausado else 'NO se pausó'}" if video
                                                       else " (sin video sonando: poné uno para ver que se pausa)"))
    return veredicto("11", not isla and sigue and (pausado or not video), detalle)


def ids_de_pedidos() -> set:
    e = api("/api/estado", metodo="GET")
    return {p.get("id") for p in (e.get("recientes") or []) + (e.get("cola") or []) + [e.get("actual") or {}] if p.get("id")}


def pedido_largo() -> str:
    r = api("/api/pedido", {"texto": "Escribí los números del uno al doscientos, uno por línea, despacio, y al final decí listo."})
    return r.get("id", "")


def c_parar(a) -> int:
    preparar_motor(a)
    with microfono_virtual():
        pedido_largo()
        esperar(lambda: (api("/api/estado", metodo="GET").get("actual") or {}).get("estado") in ("pensando", "ejecutando"), 60, 1)
        desde = time.time()
        oir_frase_virtual("Hola Nexo, pará.")
        v, s = esperar(lambda: (api("/api/estado", metodo="GET").get("actual") or {}).get("estado") in (None, "parado")
                       or lineas("nexos-panel", desde, "se detiene como con el botón Parar"), 30, 0.5)
        parado = bool(v)
        pedido_largo()
        esperar(lambda: (api("/api/estado", metodo="GET").get("actual") or {}).get("estado") in ("pensando", "ejecutando"), 60, 1)
        cola0 = len(api("/api/estado", metodo="GET").get("cola") or [])
        desde2 = time.time()
        oir_frase_virtual("Hola Nexo, abrí la terminal.")
        ocupado, _ = esperar(lambda: lineas("nexos-oido", desde2, "respuesta del panel: ocupado"), 30, 0.5)
        cola1 = len(api("/api/estado", metodo="GET").get("cola") or [])
        api("/api/parar", {})
    return veredicto("12", parado and bool(ocupado) and cola1 == cola0,
                     f"'pará': pedido {'detenido' if parado else 'NO detenido'} ({s:.1f} s); 'abrí la terminal': "
                     f"{'tono de ocupado' if ocupado else 'sin tono de ocupado'}, cola {cola0} -> {cola1}")


def c_silenciar(a) -> int:
    resultados = []
    with microfono_virtual():
        video = Reproductor(fondo(120), None, "banco-video", vueltas=3)
        time.sleep(2)
        vol0, _ = volumen_salida()
        mpris = [n for n, e in reproductores().items() if e == "Playing"]
        desde = time.time()
        oir_frase_virtual("Hola Nexo.")
        if esperar_deteccion(desde, 8) is None:
            video.parar()
            return veredicto("13", False, "la frase no se detectó")
        time.sleep(1.0)
        sh("wpctl", "set-mute", "@DEFAULT_AUDIO_SOURCE@", "1")
        cancel, s = esperar(lambda: lineas("nexos-oido", desde, r"toma cancelada: silenciado"), 5, 0.05)
        time.sleep(0.5)
        vol1, _ = volumen_salida()
        sigue = all(reproductores().get(n) == "Playing" for n in mpris)
        isla = api("/api/estado", metodo="GET").get("escucha", {}).get("estado")
        pedidos = lineas("nexos-oido", desde, r"respuesta del panel")
        resultados.append(veredicto("13/14", bool(cancel) and s < 1.5 and abs(vol1 - vol0) < 0.02 and sigue and not pedidos
                                    and isla == "silenciado",
                                    f"cancelada en {s:.2f} s desde el silencio (meta < 1,5 s); volumen {vol0:.2f} -> {vol1:.2f}"
                                    f"; reproductores {'siguen' if sigue else 'NO siguen'} ({mpris or 'ninguno con MPRIS'}); "
                                    f"isla: {isla}; pedidos: {len(pedidos)}"))
        sh("wpctl", "set-mute", "@DEFAULT_AUDIO_SOURCE@", "0")
        vuelve, s2 = esperar(lambda: estado_oido() in ("escuchando", "sin_eco"), 12, 0.2)
        time.sleep(1.5)
        desde3 = time.time()
        oir_frase_virtual("Hola Nexo.")
        otra = esperar_deteccion(desde3, 8)
        video.parar()
        resultados.append(veredicto("17", bool(vuelve) and s2 < 10 and otra is not None,
                                    f"vuelve a escuchar a los {s2:.1f} s de sacar el silencio (meta < 10 s); "
                                    f"la frase siguiente {'se detecta' if otra is not None else 'NO se detecta'}"))
    return max(resultados)


def c_salidas(a) -> int:
    fallas = 0
    with microfono_virtual():
        video = Reproductor(fondo(300), None, "banco-video", vueltas=2)
        time.sleep(2)
        for nombre in ("pausa", "bloqueo", "pw-record", "servicio"):
            vol0, _ = volumen_salida()
            desde = time.time()
            oir_frase_virtual("Hola Nexo.")
            if esperar_deteccion(desde, 8) is None:
                fallas += veredicto("15", False, f"{nombre}: la frase no se detectó")
                continue
            time.sleep(0.8)
            t = time.time()
            if nombre == "pausa":
                api("/api/escucha/pausa", {"pausa": True})
            elif nombre == "bloqueo":
                sh("xfce4-screensaver-command", "-l")
            elif nombre == "pw-record":
                sh("pkill", "-f", "node.name = nexos-oido")
            else:
                sh("systemctl", "--user", "stop", "nexos-oido")
            reposo, s = esperar(lambda: api("/api/estado", metodo="GET").get("escucha", {}).get("estado") != "grabando"
                                and lineas("nexos-panel", t, "toma cancelada|vuelve a reposo"), 5, 0.1)
            time.sleep(1)
            vol1, _ = volumen_salida()
            pedidos = lineas("nexos-oido", desde, r"respuesta del panel")
            fallas += veredicto("15", bool(reposo) and s < 2 and abs(vol1 - vol0) < 0.02 and not pedidos,
                                f"{nombre}: reposo en {s:.1f} s (meta < 2 s), volumen {vol0:.2f} -> {vol1:.2f}, pedidos {len(pedidos)}")
            if nombre == "pausa":
                api("/api/escucha/pausa", {"pausa": False})
            elif nombre == "bloqueo":
                input("Desbloqueá la pantalla y apretá Enter acá... ")
            elif nombre == "servicio":
                sh("systemctl", "--user", "start", "nexos-oido")
            esperar(lambda: estado_oido() in ("escuchando", "sin_eco"), 20, 0.3)
            time.sleep(2)
        video.parar()
    return 1 if fallas else 0


def c_guardian(a) -> int:
    with microfono_virtual():
        video = Reproductor(fondo(120), None, "banco-video", vueltas=2)
        time.sleep(2)
        vol0, _ = volumen_salida()
        desde = time.time()
        oir_frase_virtual("Hola Nexo.")
        if esperar_deteccion(desde, 8) is None:
            video.parar()
            return veredicto("16", False, "la frase no se detectó")
        sh("systemctl", "--user", "kill", "-s", "KILL", "nexos-oido")
        reposo, s = esperar(lambda: api("/api/estado", metodo="GET").get("escucha", {}).get("estado") != "grabando", 25, 0.2)
        esperar(lambda: estado_oido() in ("escuchando", "sin_eco"), 20, 0.3)
        time.sleep(2)
        vol1, _ = volumen_salida()
        video.parar()
    return veredicto("16", bool(reposo) and s <= 20,
                     f"la isla volvió a reposo a los {s:.1f} s (meta <= 20 s); volumen {vol0:.2f} -> {vol1:.2f} "
                     f"(lo devuelve la escucha al rearrancar)")


def c_disco(a) -> int:
    desde = a.desde or (time.time() - 6 * 3600)
    lugares = [HOME, "/tmp", "/var/tmp", RUNTIME, "/dev/shm"]
    salida = sh("find", *lugares, "-xdev", "-newermt", f"@{desde:.0f}", "-type", "f", "(", "-iname", "*.wav", "-o",
                "-iname", "*.raw", "-o", "-iname", "*.pcm", "-o", "-iname", "*.ogg", "-o", "-iname", "*.opus", "-o",
                "-iname", "*.mp3", "-o", "-iname", "*.flac", "-o", "-iname", "*.webm", "-o", "-iname", "*.aiff", ")",
                tope=300)
    archivos = [l for l in salida.splitlines() if l.strip()]
    # Un WebM sin pista de audio es un video mudo (las animaciones de la guía de gestos, capturas): no es audio.
    def con_audio(f: str) -> bool:
        if not f.lower().endswith(".webm"):
            return True
        r = sh("ffprobe", "-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "csv=p=0", f)
        return bool(r.strip()) or not sh("sh", "-c", "command -v ffprobe").strip()
    archivos = [f for f in archivos if con_audio(f)]
    return veredicto("18", not archivos, f"audios nuevos desde {time.strftime('%H:%M', time.localtime(desde))}: "
                                         f"{archivos[:10] or 'ninguno'}")


def anunciar(texto: str, como: str) -> None:
    """Le avisa a la persona por la isla (una línea) y por la voz de NexOS, sin que tenga que tocar nada."""
    try:
        if como in ("isla", "ambos"):
            api("/api/interno/aviso", {"texto": texto})
        if como in ("voz", "ambos"):
            api("/api/interno/decir", {"texto": texto})
    except Exception as e:  # noqa: BLE001
        nota(f"no se pudo avisar ({e}); sigue igual")


def c_persona(a) -> int:
    print("Criterio 19: una persona a un metro, con un video sonando a 75 %, dice 'Hola Nexo' (sin orden) diez veces,"
          " cuando se le pide. Se cuenta con la escucha de verdad.")
    oidas = 0
    if not a.cada:
        for i in range(10):
            desde = time.time()
            input(f"\n[{i + 1}/10] Apretá Enter y decí 'Hola Nexo'... ")
            ok = esperar_deteccion(desde, 8) is not None
            oidas += ok
            nota("oída" if ok else "NO oída")
            time.sleep(6)
        return veredicto("19", oidas >= 8, f"{oidas} de 10 (meta 8)")
    # Sin teclado: cada `cada` segundos la isla y la voz de NexOS dicen "Frase N" y la persona dice "Hola Nexo". El
    # video de fondo es el del banco (alguien que habla sobre música) con la salida a 75 %, como pide el criterio.
    with volumen(0.75):
        video = Reproductor(fondo(120), None, "banco-video", vueltas=int(10 * a.cada / 120) + 2) if a.fondo == "propio" else None
        try:
            time.sleep(3)
            for i in range(10):
                t0 = time.time()
                anunciar(f"Frase {i + 1}", a.aviso)
                nota(f"[{i + 1}/10] anunciada")
                ok = esperar_deteccion(t0, max(2.0, a.cada - 1.0)) is not None
                oidas += ok
                nota(f"[{i + 1}/10] {'oída' if ok else 'NO oída'}")
                time.sleep(max(0.0, a.cada - (time.time() - t0)))
        finally:
            if video:
                video.parar()
    return veredicto("19", oidas >= 8, f"{oidas} de 10 (meta 8), una cada {a.cada:.0f} s, aviso por {a.aviso}")


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="c", required=True)
    sub.add_parser("nivel-persona")
    p = sub.add_parser("aciertos")
    p.add_argument("--volumen", type=int, choices=(50, 75, 100), required=True)
    p.add_argument("--sin-eco", action="store_true")
    p = sub.add_parser("falsos")
    p.add_argument("--minutos", type=int, default=60)
    p.add_argument("--fondo", choices=("propio", "actual"), default="propio")
    for n in ("apagada", "defecto", "caida", "solo-frase", "reproductor", "silenciar", "salidas", "guardian"):
        sub.add_parser(n)
    p = sub.add_parser("persona")
    p.add_argument("--cada", type=float, default=0.0, help="sin teclado: avisa 'Frase N' cada tantos segundos (por ejemplo 8)")
    p.add_argument("--aviso", choices=("voz", "isla", "ambos"), default="ambos")
    p.add_argument("--fondo", choices=("propio", "actual"), default="propio", help="con --cada: el video del banco o lo que ya suena")
    p = sub.add_parser("presupuesto")
    p.add_argument("--segundos", type=int, default=300)
    for n in ("interrumpir", "parar"):
        sub.add_parser(n).add_argument("--motor-ok", action="store_true")
    sub.add_parser("sin-cortes").add_argument("--sin-eco", action="store_true")
    sub.add_parser("disco").add_argument("--desde", type=float, default=0.0, help="segundos epoch (por defecto, 6 h atrás)")
    a = ap.parse_args()
    signal.signal(signal.SIGTERM, lambda *_: (_ for _ in ()).throw(KeyboardInterrupt()))
    tabla = {"nivel-persona": c_nivel_persona, "aciertos": c_aciertos, "falsos": c_falsos, "apagada": c_apagada,
             "defecto": c_defecto, "presupuesto": c_presupuesto, "caida": c_caida, "interrumpir": c_interrumpir,
             "sin-cortes": c_sin_cortes, "solo-frase": c_solo_frase, "reproductor": c_reproductor, "parar": c_parar,
             "silenciar": c_silenciar, "salidas": c_salidas, "guardian": c_guardian, "disco": c_disco,
             "persona": c_persona}
    return tabla[a.c](a)


if __name__ == "__main__":
    sys.exit(main())
