"""nexos-vigia: la conciencia de la máquina (docs/conciencia-de-la-maquina-spec.md, fase 1 y los cuatro avisos críticos).

Un servicio de usuario que escucha los avisos que el sistema ya emite y los anota en una bitácora local. No pregunta en
bucle: se suscribe y duerme. Lo único con reloj son lecturas de un archivo (presión de memoria cada 30 s; disco y batería
cada 5 min).

  Qué escucha                      Con qué
  errores, servicios caídos,       journalctl --follow -o json (prioridad 3 o peor y los avisos de systemd por MESSAGE_ID),
  cierres, falta de memoria,       con un cursor propio: al arrancar repasa lo que pasó mientras estaba parado
  suspensión y tapa
  USB, discos y enchufe            udevadm monitor --udev --property
  red                              nmcli monitor
  apps abiertas y cerradas         xprop -root -spy (la clase de la ventana, nunca el título)
  instalar y quitar a mano         inotify sobre los perfiles de nix y ~/.local/bin; manifest.json del perfil
  archivos nuevos                  inotify sobre Descargas, Escritorio y Documentos (dos niveles): nombre, tamaño y tipo

Dónde escribe: un solo lugar, dentro de la raíz del núcleo (<raíz>/panel/maquina/, carpeta 0750 y archivos 0640), así el
núcleo la lee y la muestra en la app, también cuando corra con su propio usuario; los frenos de <raíz>/panel/ la tapan a
los agentes. Sin núcleo, ~/.local/state/nexos/maquina/.
  AAAA-MM-DD.jsonl   la bitácora: una línea por evento (hora, tipo, qué, gravedad, veces). 30 días y 50 MB como tope;
                     los días viejos se comprimen a los 2 días. Es lo único que rota.
  pendientes.json    los problemas abiertos (primera vez, última, cuántas veces); se cierran solos al dejar de verse.
  borrados.json      la constancia de cada "Borrar lo anotado" que pidió la persona desde la app.
Lo propio del vigía (hasta dónde leyó el registro, lo instalado la última vez) va en ~/.local/state/nexos/vigia/.

Nunca anota teclas, contraseñas, portapapeles, contenido de la pantalla ni de los archivos, ni títulos de ventanas. Cada
texto del registro se corta a 300 caracteres y pasa por el control de claves del núcleo antes de guardarse.

Avisos en la isla (/api/interno/aviso, el mismo del mantenimiento): disco al 90 % o más, un servicio de NexOS caído que
no volvió solo, un proceso matado por falta de memoria y batería al 10 % sin enchufe. Uno por problema: vuelve a avisar
solo si se resolvió y volvió a pasar. Como mucho uno cada 10 minutos (los demás se juntan).

Ajustes y borrar (los escribe el núcleo desde la app Agentes; el vigía solo lee y ejecuta, el núcleo nunca borra nada):
  <raíz>/compartido/vigia-ajustes.json  {"version": 1, "activo": true|false, "nombres_archivos": true|false}. Sin archivo:
                                        activo y con nombres (de fábrica). Apagado no escucha ni escribe nada. Con
                                        "nombres_archivos" en false, un archivo nuevo queda sin su nombre ("archivo nuevo en
                                        Descargas (PDF, 2 MB)"). Se relee al cambiar (inotify), cada 30 s y con SIGHUP.

De sudo, su, pkexec, doas y polkit se anota el hecho ("un sudo falló: pedía la clave"), nunca la orden ni la carpeta
(auditoría final, M1). Lo grave lleva "nivel": "rojo" en pendientes.json (el disco al 97 % o más, un servicio de NexOS
caído que no volvió solo): el núcleo lo pasa al estado vigente.
  <raíz>/compartido/vigia-borrar.json   {"version": 1, "pedidos": [{"borrar": "todo"|"AAAA-MM-DD", "pedido": ISO}]}: cada
                                        pedido se ejecuta una vez y queda en borrados.json.
"""
import ctypes
import json
import os
import pwd
import re
import selectors
import signal
import struct
import subprocess
import sys
import time

HOME = os.path.expanduser("~")
UID = os.getuid()
RAIZ = os.environ.get("ECO_RAIZ") or f"/var/lib/nexos/eco/{pwd.getpwuid(UID).pw_name}"
CARPETA = os.environ.get("NEXOS_VIGIA_DIR") or (os.path.join(RAIZ, "panel", "maquina") if os.path.isdir(RAIZ)
                                                 else os.path.join(HOME, ".local", "state", "nexos", "maquina"))
COMPARTIDO = os.environ.get("NEXOS_VIGIA_COMPARTIDO") or os.path.join(RAIZ, "compartido")
ESTADO = os.environ.get("NEXOS_VIGIA_ESTADO") or os.path.join(HOME, ".local", "state", "nexos", "vigia")
RUNTIME = os.environ.get("XDG_RUNTIME_DIR") or f"/run/user/{UID}"
MB = 1024 * 1024

# Tiempos (las pruebas los achican por el entorno).
QUIETO_S = float(os.environ.get("NEXOS_VIGIA_QUIETO_S", "3"))        # un grupo se escribe tras 3 s sin repetirse
VENTANA_S = 60.0                                                      # o al minuto de su primera vez
VENTANA_UNIDAD_S = 600.0     # el mismo error de la misma unidad en 10 min: una sola entrada con su cuenta (11-dic)
TOPE_POR_MINUTO = 20
PRESION_S = float(os.environ.get("NEXOS_VIGIA_PRESION_S", "30"))
DISCO_S = float(os.environ.get("NEXOS_VIGIA_DISCO_S", "300"))
AVISO_CADA_S = float(os.environ.get("NEXOS_VIGIA_AVISO_CADA_S", "600"))
CAIDO_S = float(os.environ.get("NEXOS_VIGIA_CAIDO_S", "60"))         # un servicio de NexOS que no volvió en 60 s: aviso

# Avisos de systemd (verificados en la laptop de prueba, spec sección 6).
UNIDAD_FALLO = "d9b373ed55a64feb8242e02dbe79a49c"
PROCESO_TERMINO = "98e322203f7a4ed290d09fe03c09fe15"
COREDUMP = "fc2e22bc6ee647b6b90729ab34a250b1"
SUSPENDE = "6bbd95ee977941e497c48be27c254128"
VUELVE = "8811e6df2a8e40f58a94cea26f8ebf14"
TAPA_ABRE = "b72ea4a2881545a0b50e200e55b9b06f"
TAPA_CIERRA = "b72ea4a2881545a0b50e200e55b9b070"
IDS = [UNIDAD_FALLO, PROCESO_TERMINO, COREDUMP, SUSPENDE, VUELVE, TAPA_ABRE, TAPA_CIERRA]
CAMPOS = ("MESSAGE,PRIORITY,MESSAGE_ID,SYSLOG_IDENTIFIER,_COMM,_PID,_UID,_TRANSPORT,_SYSTEMD_UNIT,_SYSTEMD_USER_UNIT,UNIT,"
          "USER_UNIT,UNIT_RESULT,EXIT_CODE,EXIT_STATUS,COREDUMP_SIGNAL,COREDUMP_COMM,COREDUMP_EXE,COREDUMP_PID,COREDUMP_UID,"
          "COREDUMP_UNIT,COREDUMP_USER_UNIT,_SYSTEMD_OWNER_UID")

SENALES = {4: "SIGILL", 5: "SIGTRAP", 6: "SIGABRT", 7: "SIGBUS", 8: "SIGFPE", 9: "SIGKILL", 11: "SIGSEGV", 15: "SIGTERM",
           31: "SIGSYS", 3: "SIGQUIT"}

# ---------- Claves fuera (criterio 15) ----------

_PROPIOS = [  # los del núcleo (comun/credenciales_escaneo.py) por si no está instalado, y algunos genéricos más
    r"sk-" r"ant-[A-Za-z0-9_-]{20,}", r"\b\d{8,10}:[A-Za-z0-9_-]{35}\b", r"AIza[0-9A-Za-z_-]{35}", r"gh[pousr]_[A-Za-z0-9]{30,}",
    r"-----BEGIN [A-Z ]*PRIVATE KEY-----", r"\bAKIA[0-9A-Z]{16}\b", r"\bEAA[A-Za-z0-9]{40,}", r"\bya29\.[A-Za-z0-9_-]{20,}",
    r"\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}", r"\bxox[abprs]-[A-Za-z0-9-]{10,}", r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}",
    r"(?i)\bbearer\s+[A-Za-z0-9._~+/=-]{16,}", r"(?i)\b(password|passwd|contrase(?:ñ|n)a|clave|token|secret|api[_-]?key)\s*[=:]\s*\S{6,}",
]


def _patrones():
    pats = []
    for base in (os.environ.get("ECO_KIT"), "/run/current-system/sw/share/eco-kit"):
        f = os.path.join(base, "eco_kit", "comun", "credenciales_escaneo.py") if base else ""
        if f and os.path.isfile(f):
            try:
                import importlib.util
                spec = importlib.util.spec_from_file_location("credenciales_escaneo", f)
                m = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(m)
                pats = [p for _, p in m.PATRONES]
                break
            except Exception:  # noqa: BLE001 - con un núcleo roto quedan los patrones propios
                pats = []
    return pats + [re.compile(p) for p in _PROPIOS]


PATRONES = _patrones()


def limpiar(texto, n=300):
    """Una línea, sin claves, de hasta n caracteres. Primero se quitan las claves, después se corta."""
    if isinstance(texto, list):  # journald manda bytes que no son UTF-8 como lista de números
        try:
            texto = bytes(texto).decode("utf-8", "replace")
        except (TypeError, ValueError):
            texto = ""
    t = " ".join(str(texto or "")[:4000].split())
    for p in PATRONES:
        t = p.sub("[clave quitada]", t)
    return t if len(t) <= n else t[: n - 1] + "…"


def _forma(texto):
    """La forma de un mensaje para agrupar repetidos: sin números ni identificadores."""
    return re.sub(r"0x[0-9a-f]+|\d+", "#", texto.lower())[:160]


def ahora_ms():
    return int(time.time() * 1000)


def _escribir_json(ruta, datos, modo=0o600):
    tmp = ruta + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, modo)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(datos, f, ensure_ascii=False)
    os.replace(tmp, ruta)


def _leer_json(ruta, defecto):
    try:
        with open(ruta, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return defecto


def _dia(t_ms):
    return time.strftime("%Y-%m-%d", time.localtime(t_ms / 1000))


def _mb(n):
    return f"{n / MB:.1f}".replace(".", ",") + " MB" if n >= MB else f"{max(1, round(n / 1024)) if n else 0} KB"


# ---------- Bitácora ----------

class Bitacora:
    """Un JSONL por día. Tope de días y de tamaño total (lo que llegue primero); los días de hace 2 o más, comprimidos."""

    DIA = re.compile(r"^(\d{4}-\d{2}-\d{2})\.jsonl(\.gz)?$")

    def __init__(self, carpeta, dias=30, tope=50 * MB):
        self.carpeta = carpeta
        self.dias = dias
        self.tope = tope
        os.makedirs(carpeta, mode=0o750, exist_ok=True)
        self.total = self._tamano()

    def _tamano(self):
        total = 0
        for n in os.listdir(self.carpeta):
            try:
                total += os.lstat(os.path.join(self.carpeta, n)).st_size
            except OSError:
                pass
        return total

    def escribir(self, ev):
        linea = (json.dumps(ev, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        ruta = os.path.join(self.carpeta, _dia(ev["t"]) + ".jsonl")
        fd = os.open(ruta, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o640)
        try:
            os.write(fd, linea)
        finally:
            os.close(fd)
        self.total += len(linea)
        if self.total > self.tope:
            self.rotar()

    def reemplazar(self, viejo, nuevo):
        """Cambia una línea ya escrita por otra: el mismo error de la misma unidad que se repite queda en una sola entrada
        con su cuenta. El día se escribe entero a un temporal y se renombra (quien lee ve el archivo de antes o el de
        después, nunca a medias). Si la línea ya no está (el día se comprimió o se borró), la nueva va al final."""
        def bytes_de(ev):
            return (json.dumps(ev, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        vieja, linea = bytes_de(viejo), bytes_de(nuevo)
        ruta = os.path.join(self.carpeta, _dia(viejo["t"]) + ".jsonl")
        try:
            with open(ruta, "rb") as f:
                datos = f.read()
        except OSError:
            datos = b""
        i = datos.rfind(vieja)
        if i < 0 or (i > 0 and datos[i - 1:i] != b"\n"):
            return self.escribir(nuevo)
        tmp = ruta + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640)
        with os.fdopen(fd, "wb") as f:
            f.write(datos[:i] + linea + datos[i + len(vieja):])
        os.replace(tmp, ruta)
        self.total += len(linea) - len(vieja)
        return None

    def archivos(self):
        res = []
        for n in os.listdir(self.carpeta):
            m = self.DIA.match(n)
            if m:
                res.append((m.group(1), n))
        return sorted(res)

    def _comprimir(self, ruta):
        """El día al .gz (auditoría final, B4): se escribe entero a un temporal y se renombra; recién después se borra el
        .jsonl. Si el vigía muere entre las dos cosas, la próxima vez se vuelve a juntar sin repetir líneas (cada línea es
        un evento con su hora). Si ya había un .gz de ese día (un evento atrasado), se suma."""
        import gzip
        gz = ruta + ".gz"
        with open(ruta, "rb") as f:
            nuevas = f.read().splitlines()
        viejas = []
        if os.path.exists(gz):
            datos = b""
            try:
                with gzip.open(gz, "rb") as g:
                    while True:
                        trozo = g.read(1 << 16)
                        if not trozo:
                            break
                        datos += trozo
            except (OSError, EOFError):
                pass   # cortado por un corte anterior: queda lo que se pudo leer
            viejas = datos.splitlines()
        vistas, salida = set(), []
        for l in viejas + nuevas:
            if l.strip() and l not in vistas:
                vistas.add(l)
                salida.append(l + b"\n")
        tmp = gz + ".tmp"
        with gzip.open(tmp, "wb") as g:
            g.write(b"".join(salida))
        os.chmod(tmp, 0o640)
        os.replace(tmp, gz)
        os.remove(ruta)

    def rotar(self, ahora=None):
        ahora = ahora or time.time()
        for n in os.listdir(self.carpeta):
            if n.endswith(".tmp"):   # de una compresión o un reemplazo que se cortó: el .jsonl sigue ahí
                try:
                    os.remove(os.path.join(self.carpeta, n))
                except OSError:
                    pass
        hoy = time.strftime("%Y-%m-%d", time.localtime(ahora))
        vence = time.strftime("%Y-%m-%d", time.localtime(ahora - self.dias * 86400))
        comprimir = time.strftime("%Y-%m-%d", time.localtime(ahora - 2 * 86400))
        for dia, n in self.archivos():
            ruta = os.path.join(self.carpeta, n)
            try:
                if dia < vence:
                    os.remove(ruta)
                elif n.endswith(".jsonl") and dia <= comprimir:
                    self._comprimir(ruta)
            except OSError:
                pass
        self.total = self._tamano()
        # Tope de tamaño: primero los días más viejos; nunca los archivos de estado.
        for dia, n in self.archivos():
            if self.total <= self.tope or dia >= hoy:
                break
            try:
                self.total -= os.path.getsize(os.path.join(self.carpeta, n))
                os.remove(os.path.join(self.carpeta, n))
            except OSError:
                pass
        if self.total > self.tope:
            self._recortar_hoy(hoy)
        self.total = self._tamano()

    def _recortar_hoy(self, hoy):
        """Hoy solo ya pasa el tope: quedan las líneas más nuevas que entran en el 70 % del tope."""
        ruta = os.path.join(self.carpeta, hoy + ".jsonl")
        try:
            with open(ruta, "rb") as f:
                lineas = f.read().splitlines(keepends=True)
        except OSError:
            return
        resto = self.total - sum(len(x) for x in lineas)
        lugar = max(0, int(self.tope * 0.7) - resto - 300)
        quedan, usado = [], 0
        for l in reversed(lineas):
            if usado + len(l) > lugar:
                break
            quedan.append(l)
            usado += len(l)
        quedan.reverse()
        quitadas = len(lineas) - len(quedan)
        t = ahora_ms()
        try:
            t = json.loads(quedan[0])["t"] if quedan else t
        except (ValueError, KeyError, IndexError):
            pass
        nota = {"t": t, "tipo": "vigia", "que": f"se quitaron {quitadas} eventos viejos de hoy por el tope de {_mb(self.tope)}",
                "grav": "info"}
        tmp = ruta + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o640)
        with os.fdopen(fd, "wb") as f:
            f.write((json.dumps(nota, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))
            f.writelines(quedan)
        os.replace(tmp, ruta)


# ---------- sudo y compañía: el hecho, sin la orden (auditoría final, M1) ----------

ADMINISTRADOR = {"sudo", "su", "pkexec", "doas", "polkitd", "polkit-agent-helper-1", "run0", "unix_chkpwd"}
_MOTIVOS_ADMIN = [
    (re.compile(r"password is required|a terminal is required", re.I), "pedía la clave"),
    (re.compile(r"incorrect password|authentication failure|auth could not identify|conversation failed", re.I), "la clave no era correcta"),
    (re.compile(r"not allowed|not in the sudoers|NOT in sudoers|not authorized|is not permitted", re.I), "no tenía permiso"),
]


def _sin_orden(msg, ident):
    """"un sudo falló: pedía la clave": el programa y el motivo, sin la orden, la carpeta, el usuario ni la terminal."""
    quien = ident if ident in ADMINISTRADOR else "un pedido de administrador"
    motivo = next((t for rx, t in _MOTIVOS_ADMIN if rx.search(msg)), None)
    return f"un {quien} falló" + (f": {motivo}" if motivo else "")


# ---------- Problemas abiertos ----------

class Pendientes:
    def __init__(self, ruta):
        self.ruta = ruta
        d = _leer_json(ruta, {})
        self.d = d.get("abiertos", {}) if isinstance(d, dict) else {}

    def abrir(self, clave, tipo, que, grav, t, contar=True):
        """True si es nuevo (recién abierto). contar=False: es un estado (disco, batería, red), no algo que se repite."""
        p = self.d.get(clave)
        if p:
            p.update({"ultima": t, "veces": p.get("veces", 1) + (1 if contar else 0), "que": que})
            if grav == "aviso":
                p["grav"] = "aviso"
            self.guardar()
            return False
        self.d[clave] = {"clave": clave, "tipo": tipo, "que": que, "grav": grav, "primera": t, "ultima": t, "veces": 1,
                         "avisado": False}
        self.guardar()
        return True

    def cerrar(self, clave):
        p = self.d.pop(clave, None)
        if p:
            self.guardar()
        return p

    def guardar(self):
        try:
            _escribir_json(self.ruta, {"version": 1, "abiertos": self.d}, 0o640)
        except OSError:
            pass


# ---------- Avisos en la isla ----------

class Avisos:
    """Uno por problema; como mucho uno cada 10 minutos; los que esperan se juntan en uno. Sin panel, se reintenta."""

    def __init__(self, enviar, cada_s=AVISO_CADA_S):
        self.enviar = enviar
        self.cada_s = cada_s
        self.cola = []
        self.ultimo = float("-inf")

    def pedir(self, clave, texto):
        if all(c != clave for c, _ in self.cola):
            self.cola.append((clave, texto))

    def quitar(self, clave):
        self.cola = [x for x in self.cola if x[0] != clave]

    def tic(self, ahora):
        if not self.cola or ahora - self.ultimo < self.cada_s:
            return []
        if len(self.cola) == 1:
            texto = self.cola[0][1]
        else:
            texto = f"Hay {len(self.cola)} cosas para ver: " + "; ".join(t.rstrip(".") for _, t in self.cola) + "."
        if self.enviar(texto[:200]):
            self.ultimo = ahora
            claves = [c for c, _ in self.cola]
            self.cola = []
            return claves
        return []


def enviar_al_panel(texto):
    try:
        import urllib.request
        try:
            puerto = int(os.environ.get("NEXOS_PUERTO") or _leer_json(os.environ.get("NEXOS_CONFIG", "/etc/nexos/config.json"), {}).get("puerto", 8765))
        except (TypeError, ValueError):
            puerto = 8765
        with open(os.path.join(RUNTIME, "nexos", "token"), encoding="utf-8") as f:
            token = f.read().strip()
        # "Ver" abre la app Agentes en la ficha de Nexo, sección "Lo que sabe del equipo".
        req = urllib.request.Request(f"http://127.0.0.1:{puerto}/api/interno/aviso", data=json.dumps({"texto": texto, "ver": "/nexo/equipo"}).encode(),
                                     headers={"X-Nexos-Token": token, "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=5) as r:
            return r.status == 200
    except Exception:  # noqa: BLE001 - sin panel (sesión cerrada): queda para la próxima vuelta
        return False


# ---------- Agrupar repetidos y tope por minuto ----------

class Agrupador:
    """El mismo evento repetido en un minuto es una sola línea con un contador. Tope de 20 líneas por minuto (por la hora
    del evento: lo que se repasa al arrancar no se pierde por llegar junto); lo que sobra se cuenta y se descarta. Los
    avisos no se descartan nunca.
    Lo de una unidad (con "unidad" u "origen") tiene además una ventana de 10 minutos: un servicio que se cae y se
    reintenta cada minuto quedaba en una línea por intento (33 en 8 minutos, prueba de la ISO del 11-dic). Ahora la primera
    vez se escribe enseguida y cada repetición dentro de los 10 minutos cambia esa misma línea (n y hasta), sin sumar otra."""

    def __init__(self, escribir, quieto=QUIETO_S, reemplazar=None):
        self.escribir = escribir
        self.reemplazar = reemplazar
        self.quieto = quieto
        self.grupos = {}  # clave -> [evento, llegada0, llegada_ultima]
        self.repetidos = {}  # clave -> la línea de una unidad tal como quedó escrita (ventana de 10 minutos)
        self.por_minuto = {}
        self.descartados = {}

    def agregar(self, ev, clave, llegada=None):
        llegada = llegada if llegada is not None else time.monotonic()
        g = self.grupos.get(clave)
        if g and ev["t"] - g[0]["t"] < VENTANA_S * 1000 and llegada - g[1] < VENTANA_S:
            g[0]["n"] = g[0].get("n", 1) + 1
            g[0]["hasta"] = ev["t"]
            if ev.get("grav") == "aviso":
                g[0]["grav"] = "aviso"
            g[2] = llegada
            return
        if g:
            self._sacar(clave)
        self.grupos[clave] = [ev, llegada, llegada]

    def vencimiento(self):
        if not self.grupos:
            return None
        return min(min(g[2] + self.quieto, g[1] + VENTANA_S) for g in self.grupos.values())

    def tic(self, llegada=None, todo=False):
        llegada = llegada if llegada is not None else time.monotonic()
        for clave in [c for c, g in self.grupos.items() if todo or llegada >= min(g[2] + self.quieto, g[1] + VENTANA_S)]:
            self._sacar(clave)
        # Lo descartado de minutos ya cerrados queda dicho en una línea.
        minuto_actual = int(time.time() // 60)
        for m in [m for m in self.descartados if m < minuto_actual or todo]:
            n = self.descartados.pop(m)
            self.escribir({"t": m * 60000 + 59999, "tipo": "vigia", "que": f"se descartaron {n} eventos (tope de {TOPE_POR_MINUTO} por minuto)",
                           "grav": "info"})
        for m in [m for m in self.por_minuto if m < minuto_actual - 5]:
            del self.por_minuto[m]
        # Los de una unidad se recuerdan por la hora del evento (el repaso al arrancar trae horas viejas); tope de 200.
        if len(self.repetidos) > 200:
            for c in sorted(self.repetidos, key=lambda c: self.repetidos[c]["t"])[:len(self.repetidos) - 200]:
                del self.repetidos[c]

    def _sacar(self, clave):
        ev = self.grupos.pop(clave)[0]
        de_unidad = bool(ev.get("unidad") or ev.get("origen")) and self.reemplazar is not None
        r = self.repetidos.get(clave) if de_unidad else None
        if r and 0 <= ev["t"] - r["t"] < VENTANA_UNIDAD_S * 1000:
            nuevo = {k: v for k, v in r.items() if k != "w"}
            nuevo["n"] = r.get("n", 1) + ev.get("n", 1)
            nuevo["hasta"] = ev.get("hasta", ev["t"])
            if ev.get("grav") == "aviso":
                nuevo["grav"] = "aviso"
            if ev.get("lineas"):
                nuevo["lineas"] = ev["lineas"]
            self.repetidos[clave] = self.reemplazar(r, nuevo) or nuevo
            return
        m = int(ev["t"] // 60000)
        if ev.get("grav") != "aviso" and self.por_minuto.get(m, 0) >= TOPE_POR_MINUTO:
            self.descartados[m] = self.descartados.get(m, 0) + ev.get("n", 1)
            return
        self.por_minuto[m] = self.por_minuto.get(m, 0) + 1
        escrito = self.escribir(ev)
        if de_unidad:
            self.repetidos[clave] = escrito or ev

    def vaciar(self):
        self.grupos.clear()
        self.descartados.clear()
        self.repetidos.clear()


# ---------- inotify (ctypes, sin dependencias) ----------

IN_MODIFY, IN_CLOSE_WRITE, IN_MOVED_FROM, IN_MOVED_TO, IN_CREATE, IN_DELETE = 0x2, 0x8, 0x40, 0x80, 0x100, 0x200
IN_DELETE_SELF, IN_MOVE_SELF, IN_IGNORED, IN_ISDIR, IN_ONLYDIR, IN_DONT_FOLLOW = 0x400, 0x800, 0x8000, 0x40000000, 0x01000000, 0x02000000


class Inotify:
    def __init__(self):
        self.libc = ctypes.CDLL(None, use_errno=True)
        self.fd = self.libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
        if self.fd < 0:
            raise OSError(ctypes.get_errno(), "inotify_init1")
        self.wd = {}

    def mirar(self, ruta, mascara, dato):
        wd = self.libc.inotify_add_watch(self.fd, os.fsencode(ruta), mascara)
        if wd < 0:
            return None
        self.wd[wd] = (ruta, dato)
        return wd

    def leer(self):
        try:
            datos = os.read(self.fd, 65536)
        except BlockingIOError:
            return []
        res, i = [], 0
        while i + 16 <= len(datos):
            wd, mascara, _cookie, largo = struct.unpack_from("iIII", datos, i)
            nombre = datos[i + 16:i + 16 + largo].split(b"\0", 1)[0].decode("utf-8", "replace")
            i += 16 + largo
            base = self.wd.get(wd)
            if mascara & IN_IGNORED:
                self.wd.pop(wd, None)
                continue
            if base:
                res.append((base[0], base[1], nombre, mascara))
        return res


# ---------- Procesos que escuchan ----------

class Hijo:
    """Un proceso que escucha (journalctl, udevadm, nmcli, xprop). Si muere, se relanza con espera creciente."""

    ESPERAS = [5, 15, 60, 300]

    def __init__(self, nombre, comando, al_linea, entorno=None):
        self.nombre = nombre
        self.comando = comando          # función: devuelve la lista de argumentos (o None si no se puede todavía)
        self.al_linea = al_linea
        self.entorno = entorno          # función: entorno extra
        self.proc = None
        self.resto = b""
        self.intentos = 0
        self.desde = 0.0
        self.proximo = 0.0              # cuándo relanzar (monotonic); 0 = ya
        self.apagado = False

    def arrancar(self, sel):
        args = self.comando()
        if not args:
            self.proximo = time.monotonic() + self.ESPERAS[min(self.intentos, len(self.ESPERAS) - 1)]
            self.intentos += 1
            return False
        env = dict(os.environ)
        env.update(self.entorno() if self.entorno else {})
        try:
            self.proc = subprocess.Popen(args, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env=env,
                                         close_fds=True)
        except OSError:
            self.proc = None
            self.intentos += 1
            self.proximo = time.monotonic() + self.ESPERAS[min(self.intentos - 1, len(self.ESPERAS) - 1)]
            if self.intentos >= 4:
                self.apagado = True   # el programa no está en este equipo: se deja hasta el próximo SIGHUP
            return False
        os.set_blocking(self.proc.stdout.fileno(), False)
        sel.register(self.proc.stdout, selectors.EVENT_READ, self.leer)
        self.desde = time.monotonic()
        self.resto = b""
        return True

    def leer(self, sel):
        try:
            datos = os.read(self.proc.stdout.fileno(), 65536)
        except BlockingIOError:
            return None
        except OSError:
            datos = b""
        if not datos:
            return self.murio(sel)
        self.resto += datos
        *lineas, self.resto = self.resto.split(b"\n")
        for l in lineas:
            self.al_linea(l.decode("utf-8", "replace"))
        if len(self.resto) > 1_000_000:
            self.resto = b""
        return None

    def murio(self, sel):
        try:
            sel.unregister(self.proc.stdout)
        except (KeyError, ValueError):
            pass
        try:
            self.proc.stdout.close()
            codigo = self.proc.wait(timeout=2)
        except (OSError, subprocess.TimeoutExpired):
            codigo = None
        vivio = time.monotonic() - self.desde
        if vivio > 600:
            self.intentos = 0
        espera = self.ESPERAS[min(self.intentos, len(self.ESPERAS) - 1)]
        self.intentos += 1
        self.proximo = time.monotonic() + espera
        self.proc = None
        return (self.nombre, codigo, vivio, espera)

    def parar(self, sel):
        if self.proc:
            try:
                sel.unregister(self.proc.stdout)
            except (KeyError, ValueError):
                pass
            try:
                self.proc.terminate()
                self.proc.wait(timeout=3)
            except (OSError, subprocess.TimeoutExpired):
                try:
                    self.proc.kill()
                except OSError:
                    pass
            try:
                self.proc.stdout.close()
            except OSError:
                pass
            self.proc = None


# ---------- El vigía ----------

TIPOS_ARCHIVO = {
    "pdf": "PDF", "doc": "documento", "docx": "documento", "odt": "documento", "rtf": "documento", "txt": "texto", "md": "texto",
    "xls": "planilla", "xlsx": "planilla", "ods": "planilla", "csv": "planilla", "ppt": "presentación", "pptx": "presentación",
    "odp": "presentación", "jpg": "imagen", "jpeg": "imagen", "png": "imagen", "gif": "imagen", "webp": "imagen", "svg": "imagen",
    "heic": "imagen", "mp4": "video", "mkv": "video", "webm": "video", "mov": "video", "avi": "video", "mp3": "audio", "ogg": "audio",
    "wav": "audio", "flac": "audio", "m4a": "audio", "opus": "audio", "zip": "comprimido", "gz": "comprimido", "xz": "comprimido",
    "7z": "comprimido", "rar": "comprimido", "tar": "comprimido", "zst": "comprimido", "appimage": "programa (AppImage)",
    "deb": "paquete", "rpm": "paquete", "exe": "programa de Windows", "msi": "programa de Windows", "iso": "imagen de disco",
    "json": "datos", "html": "página web", "epub": "libro", "sh": "script", "py": "script",
}
TEMPORAL = re.compile(r"(\.(crdownload|part|partial|download|tmp|swp|swx|kate-swp)$|~$|^\.)", re.I)


class Vigia:
    def __init__(self, carpeta=CARPETA, compartido=COMPARTIDO, estado=ESTADO, enviar=enviar_al_panel):
        self.carpeta = carpeta
        self.compartido = compartido
        self.estado = estado
        self.ruta_config = os.path.join(compartido, "vigia-ajustes.json")
        self.ruta_borrar = os.path.join(compartido, "vigia-borrar.json")
        os.makedirs(carpeta, mode=0o750, exist_ok=True)
        os.makedirs(estado, mode=0o700, exist_ok=True)
        try:
            os.chmod(carpeta, 0o750)
        except OSError:
            pass
        self.cfg = self.leer_config()
        self.bitacora = Bitacora(carpeta, dias=int(self.cfg.get("dias", 30)), tope=int(float(self.cfg.get("tope_mb", 50)) * MB))
        self.pendientes = Pendientes(os.path.join(carpeta, "pendientes.json"))
        self.avisos = Avisos(enviar)
        self.agrupador = Agrupador(self._escribir, reemplazar=self._reemplazar)
        cur = _leer_json(os.path.join(estado, "cursor.json"), {})
        self.cursor = cur.get("cursor") if isinstance(cur, dict) else None
        self.cursor_t = cur.get("t") if isinstance(cur, dict) else None
        self.cursor_guardado = self.cursor
        self.cursor_pendiente = None      # el cursor del último evento del registro que todavía no se escribió
        self.desde_ahora = False
        self.fin = False
        self.recargar = False
        self.revisar_ya = False
        self.sel = None
        self.hijos = {}
        self.ino = None
        # Estado de las fuentes
        self.ventanas = {}                # id -> (clase, pid, nombre)
        self.ventanas_listas = False
        self.ventanas_cerradas = []       # [(clase, pid), cuándo se cerró (ms)]: las últimas, para "tenía ventana"
        self.activa = None                # (clase, desde monotonic)
        self.uso = {}                     # clase -> segundos en la hora
        self.hora_uso = time.localtime().tm_hour
        self.red = None
        self.red_nombre = ""
        self.red_desde = time.monotonic()
        self.suspendido = None
        self.bloque_udev = {}
        self.usb_fijos = set()
        self.niveles_disco = {}
        self.bateria = None
        self.presion_alta = 0
        self.archivos = {}                # carpeta -> {ruta: llegada}
        self.perfiles_cambio = 0.0
        self.instaladores_cambio = 0.0
        self.cierres = {}                 # app -> [t]
        self.cores_vistos = set()
        self.memoria_t = 0
        self.inventario_pedido = float("-inf")
        self.apps_inv = None
        self.apps_inv_mtime = 0
        self.compartido_cambio = 0.0
        self.ino_cfg = None
        self._mtime_borrar = None

    # ----- ajustes -----

    def leer_config(self):
        """compartido/vigia-ajustes.json, del núcleo. Sin archivo, un enlace o uno que no sirve: activo (de fábrica)."""
        d = _leer_compartido(self.ruta_config)
        cfg = {"activo": d.get("activo") is not False, "nombres_archivos": d.get("nombres_archivos") is not False}
        if isinstance(d.get("dias"), int) and 1 <= d["dias"] <= 365:
            cfg["dias"] = d["dias"]
        if isinstance(d.get("tope_mb"), (int, float)) and 1 <= d["tope_mb"] <= 1000:
            cfg["tope_mb"] = d["tope_mb"]
        if os.environ.get("NEXOS_VIGIA_TOPE_MB"):
            cfg["tope_mb"] = os.environ["NEXOS_VIGIA_TOPE_MB"]
        try:
            self._mtime_config = os.lstat(self.ruta_config).st_mtime
        except OSError:
            self._mtime_config = 0
        return cfg

    def revisar_borrados(self):
        """Los pedidos de "Borrar lo anotado" que dejó el núcleo: cada uno se ejecuta una vez y queda la constancia."""
        try:
            m = os.lstat(self.ruta_borrar).st_mtime
        except OSError:
            m = 0
        if m == self._mtime_borrar:
            return
        self._mtime_borrar = m
        d = _leer_compartido(self.ruta_borrar)
        pedidos = d.get("pedidos") if isinstance(d.get("pedidos"), list) else []
        ruta_hechos = os.path.join(self.carpeta, "borrados.json")
        hechos = _leer_json(ruta_hechos, {})
        hechos = hechos.get("hechos", []) if isinstance(hechos, dict) and isinstance(hechos.get("hechos"), list) else []
        propios = _leer_json(os.path.join(self.estado, "borrados-atendidos.json"), [])
        propios = propios if isinstance(propios, list) else []
        vistos = {f"{h.get('borrar')}|{h.get('pedido')}" for h in hechos if isinstance(h, dict)} | set(map(str, propios))
        for p in pedidos[-20:]:
            if not isinstance(p, dict):
                continue
            que, cuando = str(p.get("borrar", "")), str(p.get("pedido", ""))[:40]
            if not (que == "todo" or re.fullmatch(r"\d{4}-\d{2}-\d{2}", que)) or not cuando or f"{que}|{cuando}" in vistos:
                continue
            borrados = 0
            for dia, n in self.bitacora.archivos():
                if que == "todo" or dia == que:
                    try:
                        os.remove(os.path.join(self.carpeta, n))
                        borrados += 1
                    except OSError:
                        pass
            self.bitacora.total = self.bitacora._tamano()
            if que == "todo":
                self.agrupador.vaciar()
            hechos.append({"borrar": que, "pedido": cuando, "hecho": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "archivos": borrados})
            propios.append(f"{que}|{cuando}")
            vistos.add(f"{que}|{cuando}")
            try:
                _escribir_json(ruta_hechos, {"version": 1, "hechos": hechos[-50:]}, 0o640)
                _escribir_json(os.path.join(self.estado, "borrados-atendidos.json"), propios[-100:])
            except OSError:
                pass
            self.evento("vigia", "se borró lo anotado " + ("(todo)" if que == "todo" else f"del {que}") + " a pedido de la persona", "info",
                        borrado=que, clave=f"vigia|borrado|{que}|{cuando}")

    @property
    def activo(self):
        return self.cfg.get("activo") is not False

    # ----- escribir -----

    def _escribir(self, ev):
        if not self.activo:
            return None
        w = ahora_ms()
        if w - ev["t"] >= 1000:
            ev = {**ev, "w": w}   # cuándo se escribió, si no fue enseguida (repaso o grupo): el panel arma "desde tu último turno" con esto
        self.bitacora.escribir(ev)
        return ev   # tal como quedó en la línea: el agrupador la busca así para cambiarla si se repite

    def _reemplazar(self, viejo, nuevo):
        if not self.activo:
            return None
        nuevo = {**nuevo, "w": ahora_ms()}   # cambió ahora: entra en "desde tu último turno"
        self.bitacora.reemplazar(viejo, nuevo)
        return nuevo

    def evento(self, tipo, que, grav="info", t=None, clave=None, **extra):
        if not self.activo:
            return
        ev = {"t": int(t if t is not None else ahora_ms()), "tipo": tipo, "que": limpiar(que), "grav": grav}
        for k, v in extra.items():
            if v is None or v == "" or v == []:
                continue
            if k == "lineas":
                v = [limpiar(x) for x in v][-5:]
            elif isinstance(v, str):
                v = limpiar(v, 200)
            ev[k] = v
        self.agrupador.agregar(ev, clave or f"{tipo}|{_forma(ev['que'])}")

    def abrir_pendiente(self, clave, tipo, que, grav, aviso=None, t=None, contar=True):
        nuevo = self.pendientes.abrir(clave, tipo, limpiar(que, 160), grav, int(t or ahora_ms()), contar)
        if aviso and not self.pendientes.d[clave].get("avisado"):
            self.pendientes.d[clave]["avisado"] = True
            self.pendientes.guardar()
            self.avisos.pedir(clave, aviso)
        return nuevo

    def cerrar_pendiente(self, clave, que=None):
        p = self.pendientes.cerrar(clave)
        if p:
            self.avisos.quitar(clave)
            self.evento(p["tipo"], que or f"resuelto: {p['que']}", "novedad" if p.get("grav") != "info" else "info", resuelto=clave,
                        clave=f"resuelto|{clave}")
        return p

    # ----- registro del sistema -----

    def cmd_journal(self):
        base = ["journalctl", "--follow", "--output=json", "--no-pager", "--lines=all", f"--output-fields={CAMPOS}"]
        if self.desde_ahora:
            base[4] = "--lines=0"
        elif self.cursor:
            base.append(f"--after-cursor={self.cursor}")
        elif self.cursor_t:
            base.append(f"--since=@{int(self.cursor_t / 1000)}")
        else:
            base.append("--boot")   # la primera vez: lo de este arranque (también lo de antes de iniciar sesión)
        matches = ["PRIORITY=0", "PRIORITY=1", "PRIORITY=2", "PRIORITY=3"]
        for i in IDS:
            matches += ["+", f"MESSAGE_ID={i}"]
        matches += ["+", "SYSLOG_IDENTIFIER=systemd-oomd"]
        return base + matches

    def linea_journal(self, linea):
        try:
            e = json.loads(linea)
        except ValueError:
            return
        if not isinstance(e, dict):
            return
        cursor = e.get("__CURSOR")
        try:
            t = int(e.get("__REALTIME_TIMESTAMP", 0)) // 1000 or ahora_ms()
        except (TypeError, ValueError):
            t = ahora_ms()
        try:
            self.procesar_journal(e, t)
        except Exception as ex:  # noqa: BLE001 - un mensaje raro no tumba al vigía
            self.evento("vigia", f"no pude leer un aviso del registro: {type(ex).__name__}", t=t)
        if cursor:
            self.cursor_pendiente = (cursor, t)

    def procesar_journal(self, e, t):
        mid = e.get("MESSAGE_ID", "")
        # Lo de las unidades de usuario de otra persona o de la pantalla de entrada (lightdm) no es de esta persona: la
        # prueba de la ISO 004fec3 anotaba en cada arranque un nexos-eco-iniciar caído que era del usuario lightdm.
        dueno = e.get("_SYSTEMD_OWNER_UID")
        if e.get("USER_UNIT") and dueno and dueno.isdigit() and int(dueno) != os.getuid():
            return None
        if mid == UNIDAD_FALLO:
            return self.unidad_fallo(e, t)
        if mid == PROCESO_TERMINO:
            unidad = e.get("USER_UNIT") or e.get("UNIT") or ""
            if unidad.startswith("nexos-"):
                estado = e.get("EXIT_STATUS") or e.get("EXIT_CODE") or ""
                self.evento("servicio", f"{unidad}: el proceso terminó mal ({estado})", "novedad", t=t, unidad=unidad)
            return None
        if mid == COREDUMP:
            return self.cierre(e, t)
        if mid == SUSPENDE:
            self.suspendido = t
            return None
        if mid == VUELVE:
            dur = (t - self.suspendido) / 1000 if self.suspendido and t > self.suspendido else None
            self.suspendido = None
            self.evento("suspension", "volvió de la suspensión" + (f": estuvo suspendida {_duracion(dur)}" if dur else ""), "info", t=t,
                        segundos=int(dur) if dur else None)
            return None
        if mid in (TAPA_ABRE, TAPA_CIERRA):
            self.evento("tapa", "se abrió la tapa" if mid == TAPA_ABRE else "se cerró la tapa", "info", t=t)
            return None
        msg = limpiar(e.get("MESSAGE", ""), 4000)
        ident = e.get("SYSLOG_IDENTIFIER") or e.get("_COMM") or ""
        if ident == "systemd-oomd" or (e.get("_TRANSPORT") == "kernel" and "Out of memory" in msg):
            return self.falta_de_memoria(msg, ident, t)
        try:
            prioridad = int(e.get("PRIORITY", 6))
        except (TypeError, ValueError):
            prioridad = 6
        if prioridad > 3 or not msg:
            return None
        # USER_UNIT/UNIT: la unidad de la que habla systemd ("Failed to start …"); si no, la que escribió el mensaje.
        unidad = e.get("USER_UNIT") or e.get("UNIT") or e.get("_SYSTEMD_USER_UNIT") or e.get("_SYSTEMD_UNIT") or ""
        origen = unidad if unidad.startswith("nexos-") else None
        if ident in ADMINISTRADOR or re.search(r"\b(COMMAND|PWD|CWD)=", msg):
            # De sudo y compañía, el hecho; nunca la orden, la carpeta ni el usuario (auditoría final, M1).
            que = _sin_orden(msg, ident)
            self.evento("error", que, "novedad", t=t, de=ident or "sistema", origen=origen, clave=f"error|{ident}|{que}")
            return None
        if e.get("_TRANSPORT") == "kernel":
            importante = re.search(r"I/O error|BTRFS (error|critical)|EXT4-fs error|Hardware Error|thermal|overheat|temperature", msg, re.I)
            grav = "novedad" if importante else "info"
            ident = "núcleo"
        else:
            grav = "novedad"
        self.evento("error", msg, grav, t=t, de=ident, origen=origen, clave=f"error|{ident}|{_forma(msg)}")
        return None

    def unidad_fallo(self, e, t):
        usuario = bool(e.get("USER_UNIT"))
        unidad = e.get("USER_UNIT") or e.get("UNIT") or "?"
        resultado = e.get("UNIT_RESULT") or "falla"
        lineas = self.ultimas_lineas(["--user-unit" if usuario else "--unit", unidad], t)
        ambito = "del usuario" if usuario else "del sistema"
        de_nexos = unidad.startswith("nexos-")
        self.evento("servicio", f"{unidad} falló ({resultado})", "novedad", t=t, unidad=unidad, ambito=ambito, resultado=resultado,
                    lineas=lineas)
        clave = f"servicio:{'u' if usuario else 's'}:{unidad}"
        self.abrir_pendiente(clave, "servicio", f"{unidad} caído ({resultado})", "novedad" if not de_nexos else "aviso", t=t)
        self.pendientes.d[clave]["usuario"] = usuario
        self.pendientes.guardar()
        if resultado == "oom-kill":
            self.falta_de_memoria(f"{unidad} terminó por falta de memoria", "systemd", t)
        if usuario:
            self.pedir_inventario()   # el inventario lista los servicios caídos (también los del usuario)
        return None

    def ultimas_lineas(self, filtro, t, n=5):
        try:
            r = subprocess.run(["journalctl", "--no-pager", "-o", "cat", "-n", str(n), f"--until=@{int(t / 1000) + 1}", *filtro],
                               capture_output=True, text=True, timeout=3)
            return [l for l in r.stdout.splitlines() if l.strip()][-n:]
        except (OSError, subprocess.SubprocessError):
            return []

    def cierre(self, e, t):
        try:
            senal = int(e.get("COREDUMP_SIGNAL", 0))
        except (TypeError, ValueError):
            senal = 0
        exe = _programa(e.get("COREDUMP_EXE") or "") or _programa(e.get("COREDUMP_COMM") or "") or "?"
        try:
            uid = int(e.get("COREDUMP_UID", UID))
        except (TypeError, ValueError):
            uid = UID
        try:
            pid = int(e.get("COREDUMP_PID", 0))
        except (TypeError, ValueError):
            pid = 0
        if (pid, exe) in self.cores_vistos:
            return None   # el mismo cierre visto dos veces (journal del sistema y del usuario, o un repaso)
        self.cores_vistos = (self.cores_vistos | {(pid, exe)}) if len(self.cores_vistos) < 200 else {(pid, exe)}
        app = self.nombre_app(exe)
        # Por el proceso o, si la ventana no trae el mismo (visto con la calculadora en la laptop), por la clase. None: ventanas
        # que no son de una app.
        candidatas = list(self.ventanas.values()) + [d for d, cerro in self.ventanas_cerradas if abs(t - cerro) < 15_000]
        ventana = any(v and ((pid and v[1] == pid) or v[0] in (exe.lower(), (e.get("COREDUMP_COMM") or "").lower())) for v in candidatas)
        reciente = ahora_ms() - t < 120_000
        libre = _memoria_libre_mb() if reciente else None
        nombre_senal = SENALES.get(senal, f"señal {senal}" if senal else "sin señal")
        ajeno = uid not in (UID, 0)
        unidad = e.get("COREDUMP_USER_UNIT") or e.get("COREDUMP_UNIT") or ""
        lineas = [] if ajeno or not pid else self.ultimas_lineas([f"_PID={pid}"], t)
        titulo = f"{app} ({exe})" if app and app.lower() != exe.lower() else exe
        self.evento("cierre", f"{titulo} se cerró solo: {nombre_senal}", "info" if ajeno else "novedad", t=t, app=app, prog=exe,
                    senal=nombre_senal, pid=pid or None, ventana=ventana if reciente else None, mem_libre_mb=libre, unidad=unidad,
                    lineas=lineas, origen="otro usuario (compilación o servicio)" if ajeno else None, clave=f"cierre|{exe}|{t}")
        if ajeno:
            return None
        vistos = [x for x in self.cierres.get(exe, []) if t - x < 600_000] + [t]
        self.cierres[exe] = vistos
        if len(vistos) >= 2:
            self.abrir_pendiente(f"cierre:{exe}", "cierre", f"{titulo} se cerró solo {len(vistos)} veces en 10 minutos", "novedad", t=t)
        return None

    def falta_de_memoria(self, msg, ident, t):
        m = re.search(r"Killed process \d+ \(([^)]+)\)", msg) or re.search(r"Killed (\S+)", msg)
        proc = m.group(1) if m else ""
        proc = re.sub(r".*/(app-)?|\.(scope|service)$", "", proc) if "/" in proc else proc
        que = f"falta de memoria: el sistema cerró {proc}" if proc else "falta de memoria: el sistema cerró un proceso"
        self.memoria_t = t
        self.evento("memoria", que, "aviso", t=t, de=ident, prog=proc or None, mem_libre_mb=_memoria_libre_mb() if ahora_ms() - t < 120_000 else None)
        self.abrir_pendiente("memoria", "memoria", que, "aviso", t=t,
                             aviso=f"Faltó memoria y el sistema cerró {proc or 'un programa'}. Detalle: pregúntale a Nexo «¿qué pasó?».")

    # ----- USB, discos y enchufe -----

    def cmd_udev(self):
        return ["udevadm", "monitor", "--udev", "--property", "--subsystem-match=usb", "--subsystem-match=block",
                "--subsystem-match=power_supply"]

    def linea_udev(self, linea):
        linea = linea.strip()
        if not linea:
            if self.bloque_udev:
                b, self.bloque_udev = self.bloque_udev, {}
                try:
                    self.procesar_udev(b)
                except Exception:  # noqa: BLE001
                    pass
            return
        if "=" in linea and not linea.startswith(("UDEV", "KERNEL", "monitor")):
            k, _, v = linea.partition("=")
            self.bloque_udev[k] = v

    def procesar_udev(self, b):
        accion, sub, devpath = b.get("ACTION", ""), b.get("SUBSYSTEM", ""), b.get("DEVPATH", "")
        if sub == "power_supply":
            return self.udev_energia(b)
        if accion not in ("add", "remove"):
            return None
        if sub == "usb" and b.get("DEVTYPE") == "usb_device":
            if re.search(r"/usb\d+$", devpath) or ":09" in b.get("ID_USB_INTERFACES", "")[:4]:
                return None   # concentradores y la raíz del bus
            if accion == "add":
                try:
                    with open(f"/sys{devpath}/removable") as f:
                        if f.read().strip() == "fixed":
                            self.usb_fijos.add(devpath)
                            return None
                except OSError:
                    pass
            elif devpath in self.usb_fijos:
                self.usb_fijos.discard(devpath)
                return None
            if ":08" in b.get("ID_USB_INTERFACES", ""):
                return None   # un pendrive o disco: lo cuenta el evento del disco, con su tamaño
            nombre = _nombre_aparato(b)
            self.evento("usb", f"se enchufó {nombre}" if accion == "add" else f"se quitó {nombre}", "novedad" if accion == "add" else "info",
                        aparato=nombre, clave=f"usb|{accion}|{nombre}")
        elif sub == "block" and b.get("DEVTYPE") == "disk" and (b.get("ID_BUS") == "usb" or b.get("ID_USB_DRIVER")):
            nombre = _nombre_aparato(b)
            tam = ""
            if accion == "add":
                try:
                    with open(f"/sys{devpath}/size") as f:
                        tam = _tamano_disco(int(f.read().strip()) * 512)
                except (OSError, ValueError):
                    pass
            texto = f"se enchufó el disco USB {nombre}" + (f" ({tam})" if tam else "") if accion == "add" else f"se quitó el disco USB {nombre}"
            self.evento("usb", texto, "novedad" if accion == "add" else "info", aparato=nombre, clave=f"disco_usb|{accion}|{nombre}")
        return None

    def udev_energia(self, b):
        if b.get("POWER_SUPPLY_TYPE") == "Battery":
            self.revisar_bateria()
        elif b.get("POWER_SUPPLY_TYPE") == "Mains":
            en_linea = b.get("POWER_SUPPLY_ONLINE")
            if en_linea in ("0", "1"):
                previo = (self.bateria or {}).get("enchufado")
                if previo is None or previo != (en_linea == "1"):
                    self.bateria = {**(self.bateria or {}), "enchufado": en_linea == "1"}
                    self.evento("enchufe", "se enchufó el cargador" if en_linea == "1" else "se desenchufó el cargador", "info")
                    self.revisar_bateria()
        return None

    # ----- red -----

    def cmd_red(self):
        return ["nmcli", "monitor"]

    def linea_red(self, linea):
        l = linea.strip()
        m = re.match(r"(?i)connectivity is now '(\w+)'", l)
        if m:
            return self.estado_red({"full": "conectado", "none": "sin_conexion", "limited": "limitado", "portal": "portal"}.get(m.group(1).lower()))
        m = re.match(r"'(.+)' is now the primary connection", l)
        if m:
            self.red_nombre = m.group(1)[:60]
            if self.red == "sin_conexion":
                return self.estado_red("conectado")
            return None
        if re.match(r"(?i)there's no primary connection|networkmanager is now in the 'disconnected' state", l):
            return self.estado_red("sin_conexion")
        if re.match(r"(?i)networkmanager is now in the 'connected(_global)?' state", l):
            return self.estado_red("conectado")
        return None

    def estado_red(self, nuevo):
        if not nuevo or nuevo == self.red:
            return None
        previo, self.red = self.red, nuevo
        self.red_desde = time.monotonic()
        if previo is None and nuevo == "conectado":
            return None   # lo primero que dice nmcli al arrancar el vigía no es un cambio
        textos = {"conectado": "conectado" + (f" a {self.red_nombre}" if self.red_nombre else ""), "sin_conexion": "sin conexión",
                  "limitado": "conectado sin salida a internet", "portal": "la red pide iniciar sesión (portal)"}
        self.evento("red", textos[nuevo], "info", red=self.red_nombre if nuevo == "conectado" else None, clave=f"red|{nuevo}")
        if nuevo == "conectado":
            self.cerrar_pendiente("red", "volvió la conexión a internet")
        return None

    # ----- apps con ventana (X11) -----

    def entorno_x(self):
        env = {}
        if not os.environ.get("DISPLAY"):
            try:
                r = subprocess.run(["systemctl", "--user", "show-environment"], capture_output=True, text=True, timeout=3)
                for l in r.stdout.splitlines():
                    k, _, v = l.partition("=")
                    if k in ("DISPLAY", "XAUTHORITY"):
                        env[k] = v
            except (OSError, subprocess.SubprocessError):
                pass
        return env

    def cmd_x(self):
        if not os.environ.get("DISPLAY") and not self.entorno_x().get("DISPLAY"):
            return None   # todavía no hay sesión gráfica: se prueba de nuevo más tarde
        return ["xprop", "-root", "-spy", "_NET_CLIENT_LIST", "_NET_ACTIVE_WINDOW"]

    def linea_x(self, linea):
        if linea.startswith("_NET_CLIENT_LIST"):
            ids = set(re.findall(r"0x[0-9a-f]+", linea.partition("#")[2]))
            self.cambio_ventanas(ids)
        elif linea.startswith("_NET_ACTIVE_WINDOW"):
            ids = re.findall(r"0x[0-9a-f]+", linea.partition("#")[2])
            self.cambio_activa(ids[0] if ids else None)

    def datos_ventana(self, wid):
        env = dict(os.environ)
        env.update(self.entorno_x())
        try:
            r = subprocess.run(["xprop", "-id", wid, "WM_CLASS", "_NET_WM_PID", "_NET_WM_WINDOW_TYPE"], capture_output=True, text=True,
                               timeout=2, env=env)
        except (OSError, subprocess.SubprocessError):
            return None
        clase = re.search(r'WM_CLASS\(STRING\) = "([^"]*)", "([^"]*)"', r.stdout)
        if not clase:
            return None
        pid = re.search(r"_NET_WM_PID\(CARDINAL\) = (\d+)", r.stdout)
        tipo = re.search(r"_NET_WM_WINDOW_TYPE\(ATOM\) = (\S+)", r.stdout)
        instancia, nombre = clase.group(1), clase.group(2)
        if tipo and not tipo.group(1).startswith("_NET_WM_WINDOW_TYPE_NORMAL"):
            return None
        if instancia.startswith("127.0.0.1") or nombre == "nexos-panel":
            return None   # las ventanas del propio NexOS (isla, Ajustes, Agentes): las sabe el historial
        return (nombre.lower() or instancia.lower(), int(pid.group(1)) if pid else 0)

    def cambio_ventanas(self, ids):
        nuevas = [w for w in ids if w not in self.ventanas]
        idas = [w for w in self.ventanas if w not in ids]
        antes = {}
        for d in self.ventanas.values():
            if d:
                antes[d[0]] = antes.get(d[0], 0) + 1
        for w in nuevas:
            self.ventanas[w] = self.datos_ventana(w)
        for w in idas:
            d = self.ventanas.pop(w, None)
            if d:   # la ventana de una app que se cae se cierra antes de que llegue el aviso del cierre (~1 s después)
                self.ventanas_cerradas = [x for x in self.ventanas_cerradas[-19:] if ahora_ms() - x[1] < 60_000] + [(d, ahora_ms())]
        despues = {}
        for d in self.ventanas.values():
            if d:
                despues[d[0]] = despues.get(d[0], 0) + 1
        if not self.ventanas_listas:   # lo que ya estaba abierto al arrancar no es un cambio
            self.ventanas_listas = True
            return
        for clase in despues:
            if clase not in antes:
                self.evento("app", f"abrió {self.nombre_app(clase) or clase}", "info", app=clase, clave=f"app|abrio|{clase}")
        for clase in antes:
            if clase not in despues:
                self.evento("app", f"cerró {self.nombre_app(clase) or clase}", "info", app=clase, clave=f"app|cerro|{clase}")

    def cambio_activa(self, wid):
        ahora = time.monotonic()
        if self.activa:
            self.uso[self.activa[0]] = self.uso.get(self.activa[0], 0) + ahora - self.activa[1]
        d = self.ventanas.get(wid) if wid and wid != "0x0" else None
        self.activa = (d[0], ahora) if d else None

    def cerrar_hora_de_uso(self, forzar=False):
        hora = time.localtime().tm_hour
        if hora == self.hora_uso and not forzar:
            return
        ahora = time.monotonic()
        if self.activa:
            self.uso[self.activa[0]] = self.uso.get(self.activa[0], 0) + ahora - self.activa[1]
            self.activa = (self.activa[0], ahora)
        minutos = {k: round(v / 60) for k, v in self.uso.items() if v >= 60}
        if minutos:
            orden = sorted(minutos.items(), key=lambda x: -x[1])
            texto = ", ".join(f"{self.nombre_app(k) or k} {v} min" for k, v in orden[:6])
            self.evento("uso", f"uso de {self.hora_uso:02d} a {(self.hora_uso + 1) % 24:02d} h: {texto}", "info", apps=dict(orden[:12]),
                        clave=f"uso|{self.hora_uso}")
        self.uso = {}
        self.hora_uso = hora

    def nombre_app(self, prog):
        """El nombre de la app como lo ve la persona (Calculadora), por el inventario de NexOS. "" si no está."""
        ruta = os.path.join(HOME, ".local", "share", "nexos", "inventario.json")
        try:
            m = os.stat(ruta).st_mtime
        except OSError:
            return ""
        if self.apps_inv is None or m != self.apps_inv_mtime:
            self.apps_inv_mtime = m
            self.apps_inv = {}
            for a in _leer_json(ruta, {}).get("apps", []):
                nombre = a.get("nombre_es") or a.get("nombre") or ""
                exe = os.path.basename((a.get("exec") or "").split(" ")[0]).lower()
                for k in {exe, (a.get("id") or "").lower(), (a.get("id") or "").lower().split(".")[-1]}:
                    if k:
                        self.apps_inv.setdefault(k, nombre)
        p = (prog or "").lower()
        return self.apps_inv.get(p) or self.apps_inv.get(p.split(".")[-1]) or ""

    # ----- archivos nuevos, instalaciones -----

    def carpetas_usuario(self):
        if os.environ.get("NEXOS_VIGIA_CARPETAS") is not None:
            return [c for c in os.environ["NEXOS_VIGIA_CARPETAS"].split(":") if c]
        res = []
        for k, defecto in (("DOWNLOAD", "Descargas"), ("DESKTOP", "Escritorio"), ("DOCUMENTS", "Documentos")):
            try:
                r = subprocess.run(["xdg-user-dir", k], capture_output=True, text=True, timeout=3)
                c = r.stdout.strip()
            except (OSError, subprocess.SubprocessError):
                c = ""
            c = c if c and c != HOME else os.path.join(HOME, defecto)
            if os.path.isdir(c) and c not in res:
                res.append(c)
        return res

    def perfiles(self):
        """(carpeta de perfiles del usuario, carpeta de perfiles del sistema)."""
        if os.environ.get("NEXOS_VIGIA_PERFILES") is not None:
            u, _, s_ = os.environ["NEXOS_VIGIA_PERFILES"].partition(":")
            return u, s_
        return os.path.join(HOME, ".local", "state", "nix", "profiles"), "/nix/var/nix/profiles"

    def armar_inotify(self):
        try:
            self.ino = Inotify()
        except (OSError, AttributeError):
            self.ino = None   # sin inotify (no es Linux): no hay archivos ni instalaciones
            return
        mascara = IN_CLOSE_WRITE | IN_MOVED_TO | IN_CREATE | IN_DELETE_SELF | IN_ONLYDIR
        for c in self.carpetas_usuario():
            self._mirar_carpeta(c, c, 0, mascara)
        usuario, sistema = self.perfiles()
        if usuario:
            try:
                os.makedirs(usuario, exist_ok=True)   # nix la crea al primer `nix profile install`; vacía no molesta
            except OSError:
                pass
        for p in (usuario, sistema):
            if p:
                self.ino.mirar(p, IN_CREATE | IN_MOVED_TO | IN_DELETE | IN_MOVED_FROM | IN_ONLYDIR, ("perfil", p))
        for c in (os.path.join(HOME, ".local", "bin"), os.path.join(HOME, ".local", "share", "applications")):
            if os.path.isdir(c):
                self.ino.mirar(c, IN_CREATE | IN_MOVED_TO | IN_DELETE | IN_MOVED_FROM | IN_ONLYDIR, ("instalador", c))
        self.sel.register(self.ino.fd, selectors.EVENT_READ, lambda sel: self.leer_inotify())

    def _mirar_carpeta(self, raiz, c, nivel, mascara):
        if len(self.ino.wd) > 300:
            return
        self.ino.mirar(c, mascara, ("archivos", raiz, nivel))
        if nivel >= 1:
            return
        try:
            for n in os.listdir(c):
                s = os.path.join(c, n)
                if not n.startswith(".") and os.path.isdir(s) and not os.path.islink(s):
                    self._mirar_carpeta(raiz, s, nivel + 1, mascara)
        except OSError:
            pass

    def leer_inotify(self):
        if not self.ino:
            return
        for ruta, dato, nombre, mascara in self.ino.leer():
            if not self.activo:
                continue
            if dato[0] == "archivos":
                completa = os.path.join(ruta, nombre)
                if mascara & IN_ISDIR:
                    if mascara & (IN_CREATE | IN_MOVED_TO) and dato[2] == 0 and not nombre.startswith("."):
                        self._mirar_carpeta(dato[1], completa, 1, IN_CLOSE_WRITE | IN_MOVED_TO | IN_CREATE | IN_DELETE_SELF | IN_ONLYDIR)
                    continue
                if mascara & (IN_CLOSE_WRITE | IN_MOVED_TO) and not TEMPORAL.search(nombre):
                    self.archivos.setdefault(ruta, {})[completa] = (time.monotonic(), dato[1])
            elif dato[0] == "perfil":
                self.perfiles_cambio = time.monotonic()
            elif dato[0] == "instalador":
                self.instaladores_cambio = time.monotonic()

    def revisar_archivos(self, ahora, todo=False):
        for carpeta in list(self.archivos):
            rutas = self.archivos[carpeta]
            if not rutas or (not todo and ahora - max(x[0] for x in rutas.values()) < QUIETO_S):
                continue
            del self.archivos[carpeta]
            existentes = []
            for ruta, dato in rutas.items():
                try:
                    st = os.stat(ruta)
                except OSError:
                    continue
                if st.st_size == 0 and any(os.path.exists(ruta + x) for x in (".part", ".crdownload")) and not todo:
                    # Firefox deja un archivo vacío con el nombre final mientras baja: se espera al de verdad.
                    self.archivos.setdefault(carpeta, {})[ruta] = (ahora, dato[1])
                    continue
                existentes.append((os.path.basename(ruta), st.st_size))
            if not existentes:
                continue
            raiz = next(iter(rutas.values()))[1]
            lugar = os.path.basename(raiz) + (("/" + os.path.relpath(carpeta, raiz)) if carpeta != raiz else "")
            # Con "nombres_archivos" apagado (M1): la carpeta, el tipo y el tamaño, sin el nombre.
            con_nombres = self.cfg.get("nombres_archivos") is not False
            if len(existentes) <= 5:
                for i, (nombre, tam) in enumerate(existentes):
                    tipo = TIPOS_ARCHIVO.get(nombre.rsplit(".", 1)[-1].lower(), "archivo") if "." in nombre else "archivo"
                    if con_nombres:
                        self.evento("archivo", f"archivo nuevo en {lugar}: {nombre} ({_mb(tam)}, {tipo})", "info", carpeta=lugar,
                                    nombre=nombre, bytes=tam, tipo_archivo=tipo, clave=f"archivo|{carpeta}|{nombre}")
                    else:
                        self.evento("archivo", f"archivo nuevo en {lugar} ({tipo}, {_mb(tam)})", "info", carpeta=lugar,
                                    bytes=tam, tipo_archivo=tipo, clave=f"archivo|{carpeta}|{ahora}|{i}")
            else:
                total = sum(t for _, t in existentes)
                nombres = (": " + ", ".join(n for n, _ in existentes[:3]) + "…") if con_nombres else ""
                self.evento("archivo", f"{len(existentes)} archivos nuevos en {lugar} ({_mb(total)}){nombres}", "info", carpeta=lugar,
                            cantidad=len(existentes), bytes=total, clave=f"archivos|{carpeta}|{ahora}")

    def revisar_perfiles(self, inicio=False):
        """Lo instalado a mano con nix profile y la generación del sistema, comparados con lo anterior."""
        ruta = os.path.join(self.estado, "instalado.json")
        prev = _leer_json(ruta, {})
        prev = prev if isinstance(prev, dict) else {}
        usuario, sistema = self.perfiles()
        paquetes = set(_paquetes_de_perfil(os.path.join(usuario, "profile"))) if usuario else set()
        if os.environ.get("NEXOS_VIGIA_PERFILES") is None and os.path.lexists(os.path.join(HOME, ".nix-profile")):
            paquetes |= set(_paquetes_de_perfil(os.path.join(HOME, ".nix-profile")))
        gen = _generacion(os.path.join(sistema, "system")) if sistema else None
        hoy = {"usuario": sorted(paquetes), "generacion": gen, "apps_sistema": _apps_de(os.path.join(sistema, "system")) if sistema else []}
        cambios = False
        if "usuario" in prev:
            for n in sorted(set(hoy["usuario"]) - set(prev.get("usuario", []))):
                self.evento("instalacion", f"instalado a mano: {n} (nix profile)", "novedad", paquete=n, clave=f"inst|{n}")
                cambios = True
            for n in sorted(set(prev.get("usuario", [])) - set(hoy["usuario"])):
                self.evento("instalacion", f"quitado a mano: {n} (nix profile)", "novedad", paquete=n, clave=f"quit|{n}")
                cambios = True
        if gen and prev.get("generacion") and gen != prev.get("generacion"):
            nuevas = sorted(set(hoy["apps_sistema"]) - set(prev.get("apps_sistema", [])))
            idas = sorted(set(prev.get("apps_sistema", [])) - set(hoy["apps_sistema"]))
            detalle = "".join([f"; apps nuevas: {', '.join(nuevas[:8])}" if nuevas else "", f"; apps quitadas: {', '.join(idas[:8])}" if idas else ""])
            self.evento("sistema", f"el sistema pasó a la generación {gen} (antes {prev['generacion']}){detalle}", "novedad", generacion=gen,
                        clave=f"gen|{gen}")
            cambios = True
        try:
            _escribir_json(ruta, hoy)
        except OSError:
            pass
        if cambios:
            self.pedir_inventario()

    def revisar_instaladores(self, inicio=False):
        """Otros instaladores (una vez al día y al cambiar): ~/.local/bin, apps del usuario, flatpak, pip y npm de usuario."""
        ruta = os.path.join(self.estado, "instaladores.json")
        prev = _leer_json(ruta, None)
        hoy = _otros_instaladores()
        if isinstance(prev, dict):
            for donde, nombres in hoy.items():
                for n in sorted(set(nombres) - set(prev.get(donde, []))):
                    self.evento("instalacion", f"nuevo en {donde}: {n}", "novedad", paquete=n, donde=donde, clave=f"inst|{donde}|{n}")
                for n in sorted(set(prev.get(donde, [])) - set(nombres)):
                    self.evento("instalacion", f"ya no está en {donde}: {n}", "info", paquete=n, donde=donde, clave=f"quit|{donde}|{n}")
        try:
            _escribir_json(ruta, hoy)
        except OSError:
            pass
        self.instaladores_dia = time.strftime("%Y-%m-%d")

    def pedir_inventario(self):
        """El inventario se rearma cuando algo cambia (spec 1.5.1): como mucho una vez por minuto."""
        ahora = time.monotonic()
        if ahora - self.inventario_pedido < 60:
            return
        self.inventario_pedido = ahora
        try:
            subprocess.Popen(["systemctl", "--user", "start", "--no-block", "nexos-inventario.service"], stdin=subprocess.DEVNULL,
                             stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except OSError:
            pass

    # ----- lecturas con reloj -----

    def discos(self):
        if os.environ.get("NEXOS_VIGIA_DISCOS") is not None:
            return [d for d in os.environ["NEXOS_VIGIA_DISCOS"].split(":") if d]
        return ["/", "/home"]

    def revisar_disco(self):
        vistos = set()
        for d in self.discos():
            try:
                st = os.statvfs(d)
                dev = os.stat(d).st_dev
            except OSError:
                continue
            if dev in vistos or not st.f_blocks:
                continue
            vistos.add(dev)
            usado = st.f_blocks - st.f_bfree
            pct = round(100 * usado / max(1, usado + st.f_bavail))
            libre = st.f_bavail * st.f_frsize
            nivel = 97 if pct >= 97 else 95 if pct >= 95 else 90 if pct >= 90 else 85 if pct >= 85 else 0
            previo = self.niveles_disco.get(d, 0)
            clave = f"disco:{d}"
            if nivel > previo:
                self.evento("disco", f"disco {d} al {pct} % (quedan {_mb(libre)} libres)", "aviso" if nivel >= 90 else "novedad", disco=d,
                            pct=pct, clave=f"disco|{d}|{nivel}")
            self.niveles_disco[d] = nivel if nivel or pct < 83 else previo
            if nivel:
                self.abrir_pendiente(clave, "disco", f"disco {d} al {pct} %", "aviso" if nivel >= 90 else "novedad", contar=False,
                                     aviso=f"El disco está al {pct} % (quedan {_mb(libre)}). Conviene liberar espacio." if nivel >= 90 else None)
                if nivel >= 90:
                    self.pendientes.d[clave]["grav"] = "aviso"
                # Lo grave, en rojo (el núcleo lo pasa al estado vigente); al bajar del 97 %, deja de serlo.
                if pct >= 97:
                    self.pendientes.d[clave]["nivel"] = "rojo"
                else:
                    self.pendientes.d[clave].pop("nivel", None)
                self.pendientes.d[clave]["que"] = f"disco {d} al {pct} %"
                self.pendientes.guardar()
            elif pct < 83 and clave in self.pendientes.d:
                self.niveles_disco[d] = 0
                self.cerrar_pendiente(clave, f"disco {d} bajó al {pct} %: resuelto")

    def revisar_bateria(self):
        base = os.environ.get("NEXOS_VIGIA_ENERGIA", "/sys/class/power_supply")
        try:
            nombres = os.listdir(base)
        except OSError:
            return
        nivel, enchufado, hay_red = None, False, False
        for n in nombres:
            tipo = _leer(os.path.join(base, n, "type"))
            if tipo == "Battery" and nivel is None:
                try:
                    nivel = int(_leer(os.path.join(base, n, "capacity")) or "x")
                except ValueError:
                    nivel = None
                if _leer(os.path.join(base, n, "status")) in ("Charging", "Full"):
                    enchufado = True
            elif tipo == "Mains":
                hay_red = True
                if _leer(os.path.join(base, n, "online")) == "1":
                    enchufado = True
        if nivel is None:
            return
        previo = self.bateria or {}
        self.bateria = {"nivel": nivel, "enchufado": enchufado if hay_red or enchufado else False}
        antes = previo.get("nivel")
        if not enchufado and antes is not None:
            for umbral in (20, 10):
                if antes > umbral >= nivel:
                    self.evento("bateria", f"batería al {nivel} % sin enchufe", "aviso" if umbral == 10 else "novedad", pct=nivel,
                                clave=f"bateria|{umbral}")
        if nivel <= 10 and not enchufado:
            self.abrir_pendiente("bateria", "bateria", f"batería al {nivel} % sin enchufe", "aviso", contar=False,
                                 aviso=f"La batería está al {nivel} %. Enchufa el cargador.")
        elif "bateria" in self.pendientes.d and (enchufado or nivel > 15):
            self.cerrar_pendiente("bateria", "batería: " + ("enchufada" if enchufado else f"al {nivel} %") + ", resuelto")

    def revisar_presion(self):
        ruta = os.environ.get("NEXOS_VIGIA_PRESION", "/proc/pressure/memory")
        m = re.search(r"full avg10=[\d.]+ avg60=([\d.]+)", _leer(ruta, 400))
        if not m:
            return
        if float(m.group(1)) >= 10:
            self.presion_alta += 1
            if self.presion_alta == 2:
                self.evento("memoria", f"presión de memoria alta sostenida (libres: {_mb((_memoria_libre_mb() or 0) * MB)})", "novedad",
                            clave="memoria|presion")
        else:
            self.presion_alta = 0

    def revisar_pendientes(self):
        """Lo abierto que se resuelve solo: un servicio que volvió, la memoria tranquila, cierres que pararon, la red."""
        ahora = ahora_ms()
        for clave, p in list(self.pendientes.d.items()):
            edad = (ahora - p.get("primera", ahora)) / 1000
            if p["tipo"] == "servicio":
                unidad = clave.split(":", 2)[2]
                usuario = p.get("usuario", clave.startswith("servicio:u:"))
                estado = _estado_unidad(unidad, usuario)
                if estado == "activating" and _subestado_unidad(unidad, usuario) == "auto-restart":
                    estado = "failed"   # systemd lo va a reintentar: sigue caído (antes se cerraba y se reabría en cada reintento)
                if estado in ("active", "activating", "reloading"):
                    self.cerrar_pendiente(clave, f"{unidad} volvió a andar: resuelto")
                elif estado in ("inactive", "deactivating"):
                    # Ya no figura como caído (lo reiniciaron a mano, lo pararon o se quitó): el problema dejó de verse.
                    self.cerrar_pendiente(clave, f"{unidad} ya no figura como caído: resuelto")
                elif unidad.startswith("nexos-") and edad >= CAIDO_S and not p.get("avisado"):
                    p["avisado"] = True
                    p["nivel"] = "rojo"
                    self.pendientes.guardar()
                    self.avisos.pedir(clave, f"Se cayó {unidad} y no volvió solo. Detalle: pregúntale a Nexo «¿qué pasó?».")
            elif p["tipo"] == "memoria" and (ahora - p.get("ultima", ahora)) > 600_000:
                self.cerrar_pendiente(clave, "falta de memoria: 10 minutos sin otro cierre, resuelto")
            elif p["tipo"] == "cierre" and (ahora - p.get("ultima", ahora)) > 1_800_000:
                self.cerrar_pendiente(clave, f"{p['que'].split(' se cerró')[0]}: 30 minutos sin cerrarse, resuelto")
        if self.red in ("sin_conexion", "limitado") and time.monotonic() - self.red_desde > 120 and "red" not in self.pendientes.d:
            self.abrir_pendiente("red", "red", "sin conexión a internet" if self.red == "sin_conexion" else "red sin salida a internet", "novedad")

    # ----- vuelta principal -----

    def fuentes(self):
        pedidas = os.environ.get("NEXOS_VIGIA_FUENTES")
        todas = {"journal": (self.cmd_journal, self.linea_journal, None), "udev": (self.cmd_udev, self.linea_udev, None),
                 "red": (self.cmd_red, self.linea_red, lambda: {"LC_ALL": "C"}), "x11": (self.cmd_x, self.linea_x, self.entorno_x)}
        return {k: v for k, v in todas.items() if pedidas is None or k in pedidas.split(",")}

    def arrancar(self):
        for nombre, (cmd, al_linea, env) in self.fuentes().items():
            h = self.hijos.get(nombre) or Hijo(nombre, cmd, al_linea, env)
            self.hijos[nombre] = h
            h.apagado = False
            h.proximo = 0.0
            if h.arrancar(self.sel) and nombre == "journal":
                self.desde_ahora = False
        if "inotify" in (os.environ.get("NEXOS_VIGIA_FUENTES") or "inotify") and self.ino is None:
            self.armar_inotify()

    def parar_fuentes(self):
        for h in self.hijos.values():
            h.parar(self.sel)
        if self.ino:
            try:
                self.sel.unregister(self.ino.fd)
            except (KeyError, ValueError):
                pass
            os.close(self.ino.fd)
            self.ino = None
        self.ventanas, self.ventanas_listas, self.activa = {}, False, None

    def guardar_cursor(self, forzar=False):
        """El cursor avanza solo cuando lo leído ya quedó escrito (si el vigía muere, se vuelve a leer)."""
        if not self.cursor_pendiente:
            return
        if not forzar and any(k.startswith(("error|", "servicio", "cierre|", "memoria", "suspension", "tapa")) for k in self.agrupador.grupos):
            return
        self.cursor, self.cursor_t = self.cursor_pendiente
        self.cursor_pendiente = None
        if self.cursor != self.cursor_guardado:
            try:
                _escribir_json(os.path.join(self.estado, "cursor.json"), {"cursor": self.cursor, "t": self.cursor_t})
                self.cursor_guardado = self.cursor
            except OSError:
                pass

    def revisar_compartido(self):
        """Los ajustes y los pedidos de borrar del núcleo, si cambiaron."""
        try:
            m = os.lstat(self.ruta_config).st_mtime
        except OSError:
            m = 0
        if m != self._mtime_config:
            self.aplicar_config()
        self.revisar_borrados()

    def armar_compartido(self):
        """inotify sobre compartido/ (aparte del de las fuentes: sigue también con el vigía apagado, para volver a prenderlo)."""
        if not os.path.isdir(self.compartido):
            return
        try:
            self.ino_cfg = Inotify()
        except (OSError, AttributeError):
            return
        self.ino_cfg.mirar(self.compartido, IN_CLOSE_WRITE | IN_MOVED_TO | IN_DELETE | IN_ONLYDIR, ("compartido", self.compartido))

        def leer(sel):
            for _ruta, _dato, nombre, _m in self.ino_cfg.leer():
                if nombre in ("vigia-ajustes.json", "vigia-borrar.json"):
                    self.compartido_cambio = time.monotonic()
        self.sel.register(self.ino_cfg.fd, selectors.EVENT_READ, leer)

    def aplicar_config(self):
        antes = self.activo
        self.cfg = self.leer_config()
        self.bitacora.dias = int(self.cfg.get("dias", 30))
        self.bitacora.tope = int(float(self.cfg.get("tope_mb", 50)) * MB)
        self.bitacora.total = self.bitacora._tamano()   # "Borrar lo anotado" pudo vaciar la carpeta
        if self.activo:
            self.pendientes.guardar()
        if antes and not self.activo:
            self.apagado_desde = ahora_ms()
            self.agrupador.vaciar()
            self.archivos = {}
            self.parar_fuentes()
            self.pendientes.d = {}
            self.pendientes.guardar()
        elif not antes and self.activo:
            desde = getattr(self, "apagado_desde", None)
            self.cursor, self.cursor_t, self.cursor_pendiente = None, None, None
            self.desde_ahora = True
            try:
                os.remove(os.path.join(self.estado, "cursor.json"))
            except OSError:
                pass
            self.cursor_guardado = None
            self.evento("vigia", "se prendió de nuevo" + (f"; no se anotó nada desde las {time.strftime('%H:%M', time.localtime(desde / 1000))}" if desde else ""))
            self.arrancar()
            self.revisar_perfiles(inicio=True)
            self.revisar_disco()
            self.revisar_bateria()

    def vuelta(self, prox):
        """Una vuelta: espera lo que llegue (o la próxima lectura con reloj) y hace lo que toca."""
        ahora = time.monotonic()
        limites = [prox["presion"], prox["disco"], prox["hora"]]
        v = self.agrupador.vencimiento()
        if v:
            limites.append(v)
        if self.archivos:
            limites.append(ahora + QUIETO_S)
        if self.perfiles_cambio or self.instaladores_cambio:
            limites.append(ahora + 2)
        limites += [h.proximo for h in self.hijos.values() if h.proc is None and not h.apagado and self.activo]
        if self.compartido_cambio:
            limites.append(self.compartido_cambio + 0.3)
        espera = max(0.05, min(limites) - ahora)
        for clave, _ in self.sel.select(espera):
            r_ = clave.data(self.sel)
            if isinstance(r_, tuple):
                nombre, _codigo, vivio, vuelve = r_
                if nombre == "journal" and vivio < 3 and self.cursor:
                    self.cursor = None   # un cursor que ya no existe (registro rotado): se sigue desde la hora guardada
                if nombre == "x11":
                    self.ventanas_listas = False
                if self.activo and not self.fin:
                    self.evento("vigia", f"se cortó la escucha de {nombre}; vuelve en {vuelve} s", clave=f"vigia|corte|{nombre}")
        ahora = time.monotonic()
        if self.recargar:
            self.recargar = False
            for h in self.hijos.values():
                h.apagado = False
            self.aplicar_config()
            self._mtime_borrar = None
            self.revisar_borrados()
        if self.activo:
            for h in self.hijos.values():
                if h.proc is None and not h.apagado and ahora >= h.proximo:
                    h.arrancar(self.sel)
        self.revisar_archivos(ahora)
        if self.perfiles_cambio and ahora - self.perfiles_cambio >= 2:
            self.perfiles_cambio = 0.0
            if self.activo:
                self.revisar_perfiles()
        if self.instaladores_cambio and ahora - self.instaladores_cambio >= 2:
            self.instaladores_cambio = 0.0
            if self.activo:
                self.revisar_instaladores()
        if self.revisar_ya:
            self.revisar_ya = False
            prox["presion"] = prox["disco"] = 0.0
        if self.compartido_cambio and ahora - self.compartido_cambio >= 0.3:
            self.compartido_cambio = 0.0
            self.revisar_compartido()
        if ahora >= prox["presion"]:
            prox["presion"] = ahora + PRESION_S
            self.revisar_compartido()
            if self.activo:
                self.revisar_presion()
                self.revisar_pendientes()
        if ahora >= prox["disco"]:
            prox["disco"] = ahora + DISCO_S
            if self.activo:
                self.revisar_disco()
                self.revisar_bateria()
        if ahora >= prox["hora"]:
            prox["hora"] = ahora + 3600
            self.bitacora.rotar()
            if self.activo and getattr(self, "instaladores_dia", "") != time.strftime("%Y-%m-%d"):
                self.revisar_instaladores()
        if self.activo:
            self.cerrar_hora_de_uso()
        self.agrupador.tic()
        self.guardar_cursor()
        for clave in self.avisos.tic(time.monotonic()):
            self.evento("vigia", f"aviso en la isla: {clave.split(':', 1)[0]}", "info", clave=f"vigia|aviso|{clave}")

    def correr(self):
        self.sel = selectors.DefaultSelector()
        r, w = os.pipe()
        os.set_blocking(r, False)
        os.set_blocking(w, False)
        signal.set_wakeup_fd(w)
        self.sel.register(r, selectors.EVENT_READ, lambda sel: _vaciar(r))
        signal.signal(signal.SIGTERM, lambda *_: setattr(self, "fin", True))
        signal.signal(signal.SIGINT, lambda *_: setattr(self, "fin", True))
        signal.signal(signal.SIGHUP, lambda *_: setattr(self, "recargar", True))
        signal.signal(signal.SIGUSR1, lambda *_: setattr(self, "revisar_ya", True))
        self.bitacora.rotar()
        self.armar_compartido()
        self.revisar_borrados()
        if self.activo:
            self.evento("vigia", "arrancó el vigía de la máquina")
            self.arrancar()
            self.revisar_perfiles(inicio=True)
            self.revisar_instaladores(inicio=True)
        prox = {"presion": 0.0, "disco": 0.0, "hora": time.monotonic() + 3600}
        errores = 0
        while not self.fin:
            try:
                self.vuelta(prox)
                errores = 0
            except Exception as ex:  # noqa: BLE001 - un error interno se anota y el vigía sigue (no se cae en silencio)
                errores += 1
                self.evento("vigia", f"error interno: {type(ex).__name__}: {ex}", clave="vigia|error-interno")
                time.sleep(min(30, errores))
        # Al parar: lo que esperaba se escribe y el cursor queda donde corresponde.
        self.revisar_archivos(time.monotonic(), todo=True)
        self.agrupador.tic(todo=True)
        self.guardar_cursor(forzar=True)
        self.parar_fuentes()
        return 0


# ---------- Ayudantes ----------

def _vaciar(fd):
    try:
        while os.read(fd, 512):
            pass
    except (BlockingIOError, OSError):
        pass


def _leer_compartido(ruta):
    """Un archivo del núcleo en compartido/: versión 1, sin enlaces y chico. Si no sirve, {}."""
    try:
        st = os.lstat(ruta)
        if not os.path.isfile(ruta) or os.path.islink(ruta) or st.st_size > 64 * 1024:
            return {}
        d = _leer_json(ruta, {})
    except OSError:
        return {}
    return d if isinstance(d, dict) and d.get("version") == 1 else {}


def _leer(ruta, n=200):
    try:
        with open(ruta, encoding="utf-8", errors="replace") as f:
            return f.read(n).strip()
    except OSError:
        return ""


def _memoria_libre_mb():
    m = re.search(r"MemAvailable:\s+(\d+) kB", _leer(os.environ.get("NEXOS_VIGIA_MEMINFO", "/proc/meminfo"), 4000))
    return int(m.group(1)) // 1024 if m else None


def _duracion(s):
    s = int(s)
    if s < 60:
        return f"{s} s"
    if s < 3600:
        return f"{s // 60} min" + (f" {s % 60} s" if s % 60 and s < 600 else "")
    return f"{s // 3600} h {s % 3600 // 60:02d}"


def _programa(ruta):
    """El nombre del programa: sin carpeta ni el envoltorio de NixOS (.gnome-calculator-wrapped -> gnome-calculator)."""
    return re.sub(r"^\.|-wrapped$", "", os.path.basename(ruta or "").strip())


def _tamano_disco(b):
    for unidad, n in (("TB", 1e12), ("GB", 1e9), ("MB", 1e6)):
        if b >= n:
            return f"{round(b / n)} {unidad}"
    return f"{b} B"


def _nombre_aparato(b):
    nombre = (b.get("ID_MODEL_FROM_DATABASE") or b.get("ID_MODEL") or "").replace("_", " ").strip()
    marca = (b.get("ID_VENDOR_FROM_DATABASE") or b.get("ID_VENDOR") or "").replace("_", " ").strip()
    if marca and nombre and marca.split()[0].lower() not in nombre.lower():
        nombre = f"{marca.split()[0]} {nombre}"
    return limpiar(nombre or marca or "un aparato USB", 80)


def _estado_unidad(unidad, usuario):
    """active, failed, inactive... ("" si no se pudo saber: el problema sigue abierto)."""
    try:
        r = subprocess.run(["systemctl"] + (["--user"] if usuario else []) + ["is-active", unidad], capture_output=True, text=True, timeout=3)
        return r.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def _subestado_unidad(unidad, usuario):
    """running, auto-restart, start... ("" si no se pudo saber)."""
    try:
        r = subprocess.run(["systemctl"] + (["--user"] if usuario else []) + ["show", "-p", "SubState", "--value", unidad],
                           capture_output=True, text=True, timeout=3)
        return r.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def _paquetes_de_perfil(perfil):
    """Los paquetes de un perfil de nix por su manifest.json (versión 2: lista; 3: por nombre). Sin manifest: los bin."""
    try:
        real = os.path.realpath(perfil)
        d = _leer_json(os.path.join(real, "manifest.json"), None)
    except OSError:
        return []
    if isinstance(d, dict):
        el = d.get("elements")
        if isinstance(el, dict):
            return sorted(el)
        if isinstance(el, list):
            res = []
            for x in el:
                nombre = (x.get("attrPath") or "").split(".")[-1] if isinstance(x, dict) else ""
                if not nombre and isinstance(x, dict) and x.get("storePaths"):
                    nombre = re.sub(r"^[a-z0-9]{32}-|-\d[\w.]*$", "", os.path.basename(x["storePaths"][0]))
                if nombre:
                    res.append(nombre)
            return sorted(set(res))
    try:
        return sorted(os.listdir(os.path.join(real, "bin")))
    except OSError:
        return []


def _generacion(enlace):
    m = re.search(r"-(\d+)-link$", os.readlink(enlace)) if os.path.islink(enlace) else None
    return int(m.group(1)) if m else None


def _apps_de(enlace):
    try:
        return sorted(n[:-8] for n in os.listdir(os.path.join(os.path.realpath(enlace), "sw", "share", "applications")) if n.endswith(".desktop"))
    except OSError:
        return []


def _otros_instaladores():
    res = {}

    def nombres(c, filtro=None):
        try:
            return sorted(n for n in os.listdir(c) if not n.startswith(".") and (filtro is None or filtro(n)))
        except OSError:
            return []
    res["~/.local/bin"] = nombres(os.path.join(HOME, ".local", "bin"))
    res["apps del usuario"] = [n[:-8] for n in nombres(os.path.join(HOME, ".local", "share", "applications"), lambda n: n.endswith(".desktop"))]
    res["flatpak"] = sorted(set(nombres(os.path.join(HOME, ".local", "share", "flatpak", "app")) + nombres("/var/lib/flatpak/app")))
    py = []
    for c in sorted(__import__("glob").glob(os.path.join(HOME, ".local", "lib", "python3*", "site-packages"))):
        py += [re.sub(r"-[\d.]+.*\.dist-info$", "", n) for n in nombres(c, lambda n: n.endswith(".dist-info"))]
    res["pip de usuario"] = sorted(set(py))
    npm = []
    for c in (os.path.join(HOME, ".npm-global", "lib", "node_modules"), os.path.join(HOME, ".local", "lib", "node_modules")):
        npm += nombres(c)
    res["npm de usuario"] = sorted(set(npm))
    return {k: v for k, v in res.items()}


def main():
    try:
        return Vigia().correr()
    except KeyboardInterrupt:
        return 0


if __name__ == "__main__":
    sys.exit(main())
