"""nexos-apply: instala o quita apps de NexOS de forma declarativa y reversible, y aplica el sistema.

Corre con root (sudo sin clave: lo usa el panel). Por eso solo construye desde el flake del sistema, que es del
administrador (auditoría del 9-dic, C2): /etc/nexos/flake, de root y sin escritura para nadie más. Si encuentra algo en
esa carpeta (o en /etc/nexos) que no sea de root o que otro pueda escribir, no construye nada.
Lo que pide la persona entra solo como datos validados:
  - instalar y quitar escriben apps.json (nombres de paquetes que existen en nixpkgs) y dejan un commit;
  - volver acepta solo una generación que exista y la copia de apps.json de un punto de restauración (/.snapshots/nexos);
  - traer acepta un bundle de git cuya punta esté firmada por una llave de /etc/nexos/firmantes (nexos.flakeFirmantes).
    Es el camino de desarrollo explícito: sin firmantes, está apagado. Las apps de este equipo se conservan.
Cada cambio queda como una generación de NixOS (lo que usa Deshacer) y como un commit del flake.

Uso (como root, vía sudo):
  nexos-apply instalar <paquete> [<paquete> ...]   (varios: una sola generación)
  nexos-apply quitar <paquete> [<paquete> ...]     (varios: una sola generación)
  nexos-apply volver <generacion> /.snapshots/nexos/<id>/apps.json
  nexos-apply traer <archivo.bundle> <rama>
  nexos-apply aplicar
  nexos-apply generacion
  nexos-apply lista
  nexos-apply ocupado          (dice si otro nexos-apply está trabajando, sin esperar: "libre" o "ocupado")
  nexos-apply seguir <trabajo> (vuelve a seguir un cambio que ya corre o terminó)
  nexos-apply cancelar <trabajo> (para un cambio trabado: apps.json vuelve a como estaba)
  nexos-apply revisar          (al arrancar el equipo: un cambio que quedó a mitad por un corte vuelve atrás)
Instalar, quitar, volver, aplicar y traer corren en su propia unidad (nexos-apply-<trabajo>): si se cae quien lo pidió,
el cambio termina igual. Con --trabajo <id> antes de la orden, el trabajo lleva ese id (el panel usa el de la orden).
La unidad tiene un tope de 45 minutos (M4 de la auditoría final): si se pasa, se la para. Si muere a mitad (el tope,
cancelar, falta de memoria) o se corta la luz, apps.json vuelve a la lista de antes (la marca en
/var/lib/nexos-apply/en-curso.json dice cuál era); el próximo cambio, o el arranque, lo arregla si no se pudo antes.
"""
import fcntl
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import time

os.environ["PATH"] = "/run/wrappers/bin:/run/current-system/sw/bin:" + os.environ.get("PATH", "")
CONFIG = json.load(open("/etc/nexos/config.json"))   # sin variable para cambiarlo: corre con root
FLAKE = os.path.realpath(CONFIG["flake"])
HOST = CONFIG["host"]
FIRMANTES = CONFIG.get("firmantes", "/etc/nexos/firmantes")
APPS = os.path.join(FLAKE, "apps.json")
PERFIL = "/nix/var/nix/profiles/system"
PUNTOS = "/.snapshots/nexos"
TOPE_INSTALAR_JUNTOS = 6  # las partes de un programa caben de sobra
# El candado que pone de a uno a nexos-apply, en una carpeta solo de root: un archivo suelto en /run con 0644 lo podía abrir
# cualquiera para leer y quedarse con el flock (bloqueaba toda instalación).
CANDADO_DIR = "/run/nexos-apply"
# M4: lo que sobrevive a un corte de luz (no en /run): la lista de apps de antes del cambio que está corriendo.
ESTADO_DIR = "/var/lib/nexos-apply"
EN_CURSO = os.path.join(ESTADO_DIR, "en-curso.json")
TOPE_UNIDAD = "45min"
TRABAJO_ACTUAL = None   # el trabajo de esta unidad (correr_trabajo), para la marca
NOMBRE_VALIDO = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9_.+-]{0,99}$")
ID_PUNTO = re.compile(r"^\d{8}-\d{6}(-[a-z0-9]{1,12})?$")
RAMA_VALIDA = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$")
TOPE_APPS = 500
ROOT_UID = ROOT_GID = 0   # constantes (las pruebas sin root las cambian)
PADRES_HASTA = "/"


def decir(texto):
    print(texto, flush=True)


# ---------- el flake es del administrador (C2) ----------
def problema_de_dueno(ruta, st):
    if st.st_uid != ROOT_UID:
        return f"{ruta} es del usuario {st.st_uid}, no de root"
    if not stat.S_ISLNK(st.st_mode) and st.st_mode & 0o022:
        return f"{ruta} lo puede escribir alguien más que root (modo {oct(st.st_mode & 0o7777)})"
    return None


def problemas_del_flake(flake=None):
    """Todo lo que impide construir como root desde ese flake: la carpeta, sus padres y cada archivo (también .git, donde
    un gancho correría como root). Vacío si está bien."""
    flake = os.path.realpath(flake or FLAKE)
    res = []
    if not os.path.isdir(flake):
        return [f"no existe el flake del sistema {flake}"]
    p = os.path.dirname(flake)
    while True:   # los padres: si uno lo puede escribir otro, puede cambiar la carpeta entera
        st = os.lstat(p)
        if st.st_uid not in (0, ROOT_UID) or (st.st_mode & 0o022 and not st.st_mode & stat.S_ISVTX):
            res.append(f"{p}: carpeta de arriba del flake que no es solo de root")
        if p in ("/", PADRES_HASTA):
            break
        p = os.path.dirname(p)
    for base, dirs, archivos in os.walk(flake):
        for x in [base] + [os.path.join(base, n) for n in dirs + archivos]:
            st = os.lstat(x)
            mal = problema_de_dueno(x, st)
            if mal:
                res.append(mal)
            elif stat.S_ISLNK(st.st_mode):
                destino = os.path.realpath(x)
                if destino != flake and not destino.startswith(flake + os.sep) and not destino.startswith("/nix/store/"):
                    res.append(f"{x} es un enlace que sale del flake ({destino})")
        if len(res) > 20:
            break
    return res


def asegurar_flake():
    malos = problemas_del_flake()
    if malos:
        decir("ERROR: el flake del sistema no es solo del administrador; no se construye nada (auditoría C2).")
        for m in malos[:10]:
            decir("  - " + m)
        decir("Lo corrige el servicio nexos-flake-sistema (systemctl restart nexos-flake-sistema).")
        return False
    return True


# ---------- apps.json: la única entrada de la persona, como datos ----------
def validar_apps(datos):
    if not isinstance(datos, list) or len(datos) > TOPE_APPS or not all(isinstance(x, str) and NOMBRE_VALIDO.match(x) for x in datos):
        raise ValueError("la lista de apps tiene que ser una lista de nombres de paquetes válidos")
    return sorted(set(datos))


def leer_apps():
    try:
        with open(APPS) as f:
            return validar_apps(json.load(f))
    except FileNotFoundError:
        return []
    except ValueError:
        return []


def git(*args, check=False):
    return subprocess.run(["git", "-C", FLAKE, "-c", "user.name=NexOS", "-c", "user.email=nexos@localhost",
                           "-c", "core.hooksPath=/dev/null", *args], capture_output=True, text=True, check=check)


def es_repo():
    return os.path.isdir(os.path.join(FLAKE, ".git"))


def escribir_apps(lista, mensaje=None):
    """Escribe apps.json (de root, 644) y deja un commit si el flake es un repo."""
    lista = validar_apps(lista)
    fd, tmp = tempfile.mkstemp(dir=FLAKE, prefix=".apps-")
    with os.fdopen(fd, "w") as f:
        json.dump(lista, f, indent=2)
        f.write("\n")
    os.chmod(tmp, 0o644)
    os.replace(tmp, APPS)
    if mensaje and es_repo():
        git("add", "apps.json")
        git("commit", "-q", "-m", mensaje)


def generacion():
    try:
        destino = os.readlink(PERFIL)  # system-N-link
    except OSError:
        return -1
    m = re.search(r"system-(\d+)-link", destino)
    return int(m.group(1)) if m else -1


def existe_paquete(nombre):
    r = subprocess.run(
        ["nix", "eval", "--raw", f"{FLAKE}#nixosConfigurations.{HOST}.pkgs.{nombre}.name"],
        capture_output=True, text=True, timeout=600)
    return r.returncode == 0, (r.stdout.strip() or r.stderr.strip().splitlines()[-1:] or [""])[0]


# ---------- El avance de nix, por bytes reales ----------
class Avance:
    """Lee la salida de nixos-rebuild con --log-format internal-json. El avance es lo que nix lleva bajado contra lo que dijo
    que iba a bajar (lo mismo que su barra muestra como "MiB DL"), solo mientras baja. La etapa: "bajando", "armando" o
    "aplicando". linea() devuelve el texto para la persona (o None) y, si cambió, una línea AVANCE {"etapa", "avance"?}."""
    COPIA, DESCARGA, BUILD, SUSTITUIR = 100, 101, 105, 108
    PROGRESO, ESPERADO = 105, 106
    APLICANDO = re.compile(r"^(activating the configuration|setting up /etc|reloading user units|restarting systemd|stopping the following units|starting the following units|switching to system configuration)", re.I)
    ARMANDO = re.compile(r"^(building '|these \d+ derivations? will be built|this derivation will be built)")

    def __init__(self):
        self.etapa = None
        self.avance = None
        self.descargas = {}      # id de la descarga -> [bajado, esperado]
        self.bajado = 0          # de las descargas que ya terminaron
        self.esperado_por = {}   # lo que cada actividad dijo que se iba a bajar
        self.ultimo = None
        self.vio_json = False

    def _por_texto(self, t):
        t = t.strip()
        if self.APLICANDO.match(t):
            self.etapa = "aplicando"
        elif self.ARMANDO.match(t):
            self.etapa = "armando"
        elif "will be fetched" in t or t.startswith("copying path '"):
            self.etapa = "bajando"

    def linea(self, l):
        texto = None
        if l.startswith("@nix "):
            self.vio_json = True
            try:
                d = json.loads(l[5:])
            except ValueError:
                return None, None
            accion, i, campos = d.get("action"), d.get("id"), d.get("fields") or []
            if accion == "start":
                t = d.get("type")
                if t == self.DESCARGA:
                    self.descargas[i] = [0, 0]
                if t in (self.COPIA, self.DESCARGA, self.SUSTITUIR):
                    self.etapa = "bajando"
                elif t == self.BUILD:
                    self.etapa = "armando"
                texto = d.get("text") or None
            elif accion == "stop":
                x = self.descargas.pop(i, None)
                if x:
                    self.bajado += x[0]
            elif accion == "result":
                tipo = d.get("type")
                try:
                    if tipo == self.PROGRESO and i in self.descargas and len(campos) >= 2:
                        self.descargas[i] = [int(campos[0]), int(campos[1])]
                    elif tipo == self.ESPERADO and len(campos) >= 2 and campos[0] == self.DESCARGA:
                        self.esperado_por[i] = int(campos[1])
                except (TypeError, ValueError):
                    pass
            elif accion == "msg" and int(d.get("level", 9)) <= 3:
                texto = d.get("msg") or None
                if texto:
                    self._por_texto(texto)
        else:
            texto = l
            self._por_texto(l)
        esperado = max(sum(self.esperado_por.values()), self.bajado + sum(x[1] for x in self.descargas.values()))
        hecho = self.bajado + sum(x[0] for x in self.descargas.values())
        self.avance = min(99, hecho * 100 // esperado) if self.etapa == "bajando" and esperado > 0 else None
        estado = (self.etapa, self.avance)
        if self.etapa and estado != self.ultimo:
            self.ultimo = estado
            return texto, "AVANCE " + json.dumps({"etapa": self.etapa, **({"avance": self.avance} if self.avance is not None else {})})
        return texto, None


def correr_rebuild(extra):
    p = subprocess.Popen(
        ["nixos-rebuild", "switch", "--flake", f"{FLAKE}#{HOST}", *extra],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1)
    av = Avance()
    ultimas = []
    for linea in p.stdout:
        texto, avance = av.linea(linea.rstrip())
        if texto:
            decir(texto)
            ultimas = (ultimas + [texto])[-15:]
        if avance:
            decir(avance)
    p.wait()
    return p.returncode, ultimas, av.vio_json


def reconstruir():
    """nixos-rebuild switch con la salida en vivo (el panel muestra el progreso). Solo desde el flake del administrador.
    Con --log-format internal-json para el avance por bytes; si nixos-rebuild no lo acepta, sin él (solo la etapa)."""
    if not asegurar_flake():
        return 1, ["el flake del sistema no es solo del administrador"]
    decir(f"Aplicando la configuración ({FLAKE}#{HOST})...")
    rc, ultimas, vio_json = correr_rebuild(["--log-format", "internal-json"])
    if rc != 0 and not vio_json and any(("log-format" in l or "unrecognized" in l) for l in ultimas):
        decir("(nixos-rebuild no acepta --log-format: sigue sin el avance por bytes)")
        rc, ultimas, _ = correr_rebuild([])
    return rc, ultimas


# ---------- M4: un cambio que muere a mitad no deja apps.json con la lista nueva ----------
def asegurar_estado_dir():
    try:
        os.mkdir(ESTADO_DIR, 0o700)
    except FileExistsError:
        pass
    st = os.lstat(ESTADO_DIR)
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != ROOT_UID:
        raise SystemExit(f"ERROR: {ESTADO_DIR} no es una carpeta de root")
    if stat.S_IMODE(st.st_mode) != 0o700:
        os.chmod(ESTADO_DIR, 0o700)


def marcar_en_curso(anterior, nueva):
    asegurar_estado_dir()
    tmp = EN_CURSO + ".tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as f:
        json.dump({"trabajo": TRABAJO_ACTUAL, "anterior": anterior, "nueva": nueva, "desde": time.strftime("%Y-%m-%dT%H:%M:%S%z")}, f)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, EN_CURSO)


def quitar_marca():
    try:
        os.unlink(EN_CURSO)
    except FileNotFoundError:
        pass


def leer_marca():
    try:
        st = os.lstat(EN_CURSO)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != ROOT_UID:
            return None
        with open(EN_CURSO) as f:
            d = json.load(f)
        return {"trabajo": d.get("trabajo"), "anterior": validar_apps(d.get("anterior", [])), "nueva": validar_apps(d.get("nueva", []))}
    except (FileNotFoundError, ValueError, json.JSONDecodeError, OSError):
        return None


def volver_si_quedo_a_mitad(motivo):
    """Si un cambio quedó a mitad (la marca sigue ahí), apps.json vuelve a la lista de antes. Con el candado tomado."""
    m = leer_marca()
    if m is None:
        if os.path.lexists(EN_CURSO):
            quitar_marca()   # una marca rota o ajena no sirve: no se toca apps.json con ella
        return False
    if leer_apps() != m["anterior"]:
        escribir_apps(m["anterior"], f"apps: vuelve atrás ({motivo}; trabajo {m['trabajo'] or 'sin id'})")
        decir(f"apps.json volvió a como estaba antes del cambio {m['trabajo'] or ''} ({motivo}).")
    quitar_marca()
    return True


def cambiar(lista_nueva, accion, nombre):
    anterior = leer_apps()
    marcar_en_curso(anterior, lista_nueva)
    escribir_apps(lista_nueva, f"apps: {accion} {nombre}")
    rc, ultimas = reconstruir()
    if rc != 0:
        escribir_apps(anterior, f"apps: vuelve atrás ({accion} {nombre} no se pudo aplicar)")
        quitar_marca()
        decir(f"ERROR: nixos-rebuild falló ({rc}); apps.json vuelve a como estaba.")
        decir("\n".join(ultimas[-5:]))
        return 1
    quitar_marca()
    decir(f"LISTO: {accion} {nombre}. Generación {generacion()}.")
    return 0


# ---------- volver: solo generaciones y puntos de restauración ----------
def copia_de_punto(ruta):
    """La copia de apps.json de un punto de restauración, validada: la ruta, el dueño y el contenido."""
    real = os.path.realpath(ruta)
    partes = os.path.relpath(real, PUNTOS).split(os.sep)
    if real != os.path.join(PUNTOS, *partes) or len(partes) != 2 or not ID_PUNTO.match(partes[0]) or partes[1] != "apps.json":
        raise ValueError(f"la copia tiene que ser {PUNTOS}/<id>/apps.json")
    st = os.lstat(real)
    if not stat.S_ISREG(st.st_mode) or problema_de_dueno(real, st) or problema_de_dueno(os.path.dirname(real), os.lstat(os.path.dirname(real))):
        raise ValueError("la copia de apps.json del punto no es solo del administrador")
    with open(real) as f:
        return validar_apps(json.load(f))


def volver(gen_texto, copia):
    if not gen_texto.isdigit():
        decir("Uso: nexos-apply volver <generacion> /.snapshots/nexos/<id>/apps.json")
        return 2
    gen = int(gen_texto)
    try:
        apps = copia_de_punto(copia)
    except (OSError, ValueError) as ex:
        decir(f"ERROR: {ex}")
        return 2
    if not os.path.islink(f"{PERFIL}-{gen}-link"):
        decir(f"ERROR: la generación {gen} ya no existe (la limpieza la borró).")
        return 1
    if not asegurar_flake():
        return 1
    escribir_apps(apps, f"apps: vuelve a la generación {gen}")
    if generacion() == gen:
        decir(f"LISTO: el sistema ya está en la generación {gen}.")
        return 0
    decir(f"Volviendo el sistema a la generación {gen}...")
    r = subprocess.run(["nix-env", "-p", PERFIL, "--switch-generation", str(gen)], capture_output=True, text=True)
    if r.returncode != 0:
        decir("ERROR: " + r.stderr.strip())
        return 1
    r = subprocess.run([os.path.join(PERFIL, "bin", "switch-to-configuration"), "switch"],
                       stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
    decir(r.stdout.strip()[-2000:])
    if r.returncode != 0:
        decir(f"ERROR: switch-to-configuration terminó con {r.returncode}")
        return 1
    decir(f"LISTO: sistema en la generación {gen}.")
    return 0


# ---------- traer: el camino de desarrollo, firmado ----------
def firmantes_validos():
    try:
        with open(FIRMANTES) as f:
            return [l for l in f.read().splitlines() if l.strip() and not l.lstrip().startswith("#")]
    except OSError:
        return []


def traer(bundle, rama):
    if not firmantes_validos():
        decir(f"ERROR: traer está apagado: no hay llaves en {FIRMANTES} (nexos.flakeFirmantes).")
        return 2
    if not RAMA_VALIDA.match(rama) or ".." in rama:
        decir("ERROR: nombre de rama inválido")
        return 2
    if not es_repo():
        decir(f"ERROR: {FLAKE} no es un repo de git")
        return 1
    if not asegurar_flake():
        return 1
    # El bundle es solo datos (git no corre nada del origen). Se copia antes a una carpeta de root: lo que se verifica es
    # lo que se usa.
    with tempfile.TemporaryDirectory(prefix="nexos-traer-") as tmp:
        copia = os.path.join(tmp, "traido.bundle")
        try:
            with open(bundle, "rb") as origen, open(copia, "wb") as destino:
                shutil.copyfileobj(origen, destino, 1 << 20)
        except OSError as ex:
            decir(f"ERROR: no se pudo leer {bundle}: {ex.strerror or ex}")
            return 1
        r = git("fetch", "-q", "--no-tags", copia, f"+refs/heads/{rama}:refs/nexos/traido")
        if r.returncode != 0:
            decir(f"ERROR: el bundle no trae la rama {rama}: {r.stderr.strip()[-300:]}")
            return 1
    r = git("-c", "gpg.format=ssh", "-c", f"gpg.ssh.allowedSignersFile={FIRMANTES}", "verify-commit", "-v", "refs/nexos/traido")
    salida = (r.stdout + r.stderr).strip()
    # Con una llave que no está en los firmantes, git igual dice 'Good "git" signature with ...' (la firma es válida) pero
    # termina con 1 y "No principal matched": hacen falta las dos cosas, el código 0 y el firmante nombrado.
    if r.returncode != 0 or 'Good "git" signature for ' not in salida:
        git("update-ref", "-d", "refs/nexos/traido")
        decir("ERROR: la punta del bundle no está firmada por una llave de " + FIRMANTES + "; no se tocó nada.")
        decir("  " + (salida.splitlines()[-1] if salida else "sin firma"))
        return 1
    firmante = re.search(r'Good "git" signature for (\S+)', salida)
    antes = git("rev-parse", "HEAD").stdout.strip()
    apps = leer_apps()
    if git("reset", "-q", "--hard", "refs/nexos/traido").returncode != 0:
        decir("ERROR: no se pudo poner el commit traído")
        return 1
    git("update-ref", "-d", "refs/nexos/traido")
    for base, dirs, archivos in os.walk(FLAKE):   # lo traído también queda solo de root
        for x in [base] + [os.path.join(base, n) for n in dirs + archivos]:
            st = os.lstat(x)
            if (st.st_uid, st.st_gid) != (ROOT_UID, ROOT_GID):
                os.lchown(x, ROOT_UID, ROOT_GID)
            if not stat.S_ISLNK(st.st_mode) and st.st_mode & 0o022:
                os.chmod(x, st.st_mode & 0o7755)
    if leer_apps() != apps:
        escribir_apps(apps, "apps: se conservan las de este equipo")
    decir(f"Traído {git('rev-parse', '--short', 'HEAD').stdout.strip()}, firmado por {firmante.group(1) if firmante else '?'}.")
    rc, ultimas = reconstruir()
    if rc != 0:
        git("reset", "-q", "--hard", antes)
        decir(f"ERROR: nixos-rebuild falló ({rc}); el flake vuelve a {antes[:10]}.")
        decir("\n".join(ultimas[-5:]))
        return 1
    decir(f"LISTO: sistema traído y aplicado. Generación {generacion()}.")
    return 0


def instalar(nombres):
    """instalar acepta varios paquetes (las partes de un programa: app, conector y skills) en una sola generación, con un
    solo nixos-rebuild (quitar, igual). Cada nombre se valida igual que siempre."""
    nombres = list(dict.fromkeys(nombres))
    if not nombres or len(nombres) > TOPE_INSTALAR_JUNTOS or not all(isinstance(n, str) and NOMBRE_VALIDO.match(n) for n in nombres):
        decir("ERROR: nombre de paquete inválido")
        return 2
    if not asegurar_flake():
        return 1
    apps = leer_apps()
    nuevos = [n for n in nombres if n not in apps]
    if not nuevos:
        decir(f"LISTO: {', '.join(nombres)} ya estaba instalado.")
        return 0
    for nombre in nuevos:
        decir(f"Buscando el paquete {nombre} en nixpkgs...")
        ok, info = existe_paquete(nombre)
        if not ok:
            decir(f"ERROR: no existe el paquete '{nombre}' en nixpkgs. Prueba con buscar_paquete. ({info})")
            return 1
        decir(f"Paquete encontrado: {info}")
    return cambiar(apps + nuevos, "instalado", ", ".join(nuevos))


def quitar(nombres):
    """quitar acepta varios paquetes (las partes de un programa) en una sola generación. Si uno no lo instaló el panel
    (no está en apps.json), no se quita nada."""
    nombres = list(dict.fromkeys(nombres))
    if not nombres or len(nombres) > TOPE_INSTALAR_JUNTOS or not all(isinstance(n, str) and NOMBRE_VALIDO.match(n) for n in nombres):
        decir("ERROR: nombre de paquete inválido")
        return 2
    if not asegurar_flake():
        return 1
    apps = leer_apps()
    faltan = [n for n in nombres if n not in apps]
    if faltan:
        decir(f"ERROR: {', '.join(faltan)} no figura en apps.json. Lo instalado por el panel es: {', '.join(apps) or 'nada'}. "
              "Si es parte del sistema base, se quita en el flake del sistema.")
        return 1
    return cambiar([a for a in apps if a not in nombres], "quitado", ", ".join(nombres))


def asegurar_carpeta_candado():
    """/run/nexos-apply: de root y solo de root (0700). Un enlace o una carpeta de otro dueño no sirven."""
    try:
        os.mkdir(CANDADO_DIR, 0o700)
    except FileExistsError:
        pass
    st = os.lstat(CANDADO_DIR)
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != ROOT_UID:
        raise SystemExit(f"ERROR: {CANDADO_DIR} no es una carpeta de root")
    if stat.S_IMODE(st.st_mode) != 0o700:
        os.chmod(CANDADO_DIR, 0o700)


def tomar_candado(esperar=True):
    """El candado de nexos-apply (/run/nexos-apply/lock). La carpeta es de root y solo de root (0700); si la encuentra de
    otro dueño o con permisos para otros, no sigue. Devuelve el archivo abierto con el flock, o None si está ocupado y
    no hay que esperar."""
    asegurar_carpeta_candado()
    fd = os.open(os.path.join(CANDADO_DIR, "lock"), os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    candado = os.fdopen(fd, "w")
    try:
        fcntl.flock(candado, fcntl.LOCK_EX | (0 if esperar else fcntl.LOCK_NB))
    except BlockingIOError:
        candado.close()
        return None
    return candado


def ocupado():
    """Para la cola del panel: si otro nexos-apply (traer, una terminal) tiene el candado, "ocupado" (código 3)."""
    candado = tomar_candado(esperar=False)
    if candado is None:
        decir("ocupado")
        return 3
    candado.close()
    decir("libre")
    return 0


def ejecutar(args):
    """Lo que cambia el sistema (con el candado tomado). Devuelve el código de salida."""
    cmd = args[0] if args else ""
    if cmd == "instalar" and len(args) >= 2:
        return instalar(args[1:])
    if cmd == "quitar" and len(args) >= 2:
        return quitar(args[1:])
    if cmd == "aplicar" and len(args) == 1:
        rc, ultimas = reconstruir()
        decir("LISTO" if rc == 0 else "ERROR: " + "\n".join(ultimas[-5:]))
        return 0 if rc == 0 else 1
    if cmd == "volver" and len(args) == 3:
        return volver(args[1], args[2])
    if cmd == "traer" and len(args) == 3:
        return traer(args[1], args[2])
    decir(__doc__)
    return 2


# ---------- Cada cambio corre en su propia unidad (systemd-run) ----------
# Un switch no puede quedar cortado a medias porque se reinició quien lo pidió (el panel, una terminal): el trabajo corre
# en una unidad del sistema, nexos-apply-<trabajo>, con la salida en /run/nexos-apply/trabajos/<trabajo>.log y el
# resultado en <trabajo>.json. Quien lo pidió solo lo sigue ("seguir"); si se cae, el trabajo termina igual y se puede
# volver a seguir por su id.
CON_UNIDAD = {"instalar", "quitar", "volver", "aplicar", "traer"}
ID_TRABAJO = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$")
TRABAJOS_GUARDADOS = 20


def carpeta_trabajos():
    asegurar_carpeta_candado()
    d = os.path.join(CANDADO_DIR, "trabajos")
    try:
        os.mkdir(d, 0o700)
    except FileExistsError:
        pass
    st = os.lstat(d)
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != ROOT_UID:
        raise SystemExit(f"ERROR: {d} no es una carpeta de root")
    return d


def rutas_trabajo(trabajo):
    d = carpeta_trabajos()
    return os.path.join(d, f"{trabajo}.log"), os.path.join(d, f"{trabajo}.json")


def trabajo_nuevo():
    return f"t-{time.strftime('%Y%m%d-%H%M%S')}-{os.urandom(3).hex()}"


def lanzar_unidad(trabajo, args):
    """Arranca el trabajo en su unidad. False si systemd-run no está (entonces corre acá mismo)."""
    log, _ = rutas_trabajo(trabajo)
    if os.path.exists(log):
        decir(f"ERROR: ya hay un trabajo {trabajo}")
        return None
    yo = os.path.realpath(sys.argv[0])
    # M4: tope de tiempo, y al pararse (tope, cancelar, falta de memoria) el cierre deja apps.json como estaba y el
    # resultado anotado, así quien lo sigue se entera.
    cmd = ["systemd-run", f"--unit=nexos-apply-{trabajo}", "--collect", "--quiet", "--service-type=exec",
           "--setenv=HOME=/root", f"--property=StandardOutput=append:{log}", "--property=StandardError=inherit",
           f"--property=RuntimeMaxSec={TOPE_UNIDAD}", "--property=TimeoutStopSec=90",
           f"--property=ExecStopPost={yo} _cierre {trabajo}",
           "--", yo, "_unidad", trabajo, *args]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired):
        return False
    if r.returncode != 0:
        decir(f"ERROR: no se pudo arrancar el trabajo ({(r.stderr or r.stdout).strip()[-300:]})")
        return None
    return True


def correr_trabajo(trabajo, args):
    """Adentro de la unidad: espera el candado, hace el cambio y deja el resultado."""
    global TRABAJO_ACTUAL
    TRABAJO_ACTUAL = trabajo
    candado = tomar_candado(esperar=False)
    if candado is None:
        decir("Esperando a que termine otro cambio del sistema...")
        candado = tomar_candado()
    try:
        volver_si_quedo_a_mitad("un cambio anterior quedó a mitad")
        rc = ejecutar(args)
    except Exception as ex:   # noqa: BLE001 — el resultado tiene que quedar escrito igual
        decir(f"ERROR: {type(ex).__name__}: {ex}")
        rc = 1
    escribir_resultado(trabajo, rc)
    limpiar_trabajos()
    candado.close()
    return rc


def escribir_resultado(trabajo, rc, motivo=None):
    _, estado = rutas_trabajo(trabajo)
    tmp = estado + ".tmp"
    with open(tmp, "w") as f:
        json.dump({"codigo": rc, "generacion": generacion(), "fin": time.strftime("%Y-%m-%dT%H:%M:%S%z"), **({"motivo": motivo} if motivo else {})}, f)
    os.replace(tmp, estado)


def cierre(trabajo):
    """ExecStopPost de la unidad: corre siempre al pararse. Si el trabajo terminó solo, ya dejó su resultado y no se hace
    nada. Si no (el tope de 45 minutos, cancelar, falta de memoria), apps.json vuelve a la lista de antes y queda el
    resultado con el motivo, para quien lo sigue."""
    log, estado = rutas_trabajo(trabajo)
    if os.path.exists(estado):
        return 0
    cancelado = os.path.exists(os.path.join(carpeta_trabajos(), f"{trabajo}.cancelar"))
    resultado = os.environ.get("SERVICE_RESULT", "")
    motivo = ("cancelado por la persona" if cancelado
              else "tardó más de 45 minutos y se paró" if resultado == "timeout"
              else f"se cortó a mitad ({resultado or 'sin motivo'})")
    # Con el candado si está libre; si otro cambio ya lo tomó, ese mismo vuelve atrás la marca al empezar.
    candado = tomar_candado(esperar=False)
    try:
        if candado is not None:
            m = leer_marca()
            if m is not None and m["trabajo"] in (trabajo, None):
                volver_si_quedo_a_mitad(motivo)
    finally:
        if candado is not None:
            candado.close()
    decir(f"ERROR: {motivo}; el sistema sigue como estaba antes de este cambio")
    escribir_resultado(trabajo, 5, motivo)
    try:
        os.unlink(os.path.join(carpeta_trabajos(), f"{trabajo}.cancelar"))
    except FileNotFoundError:
        pass
    return 0


def cancelar(trabajo, espera=0.5, tope=120):
    """Para un cambio que corre. No si ya está aplicando la configuración (son segundos y cortarlo deja el sistema a
    medias): termina solo. Espera al cierre para decir cómo quedó."""
    _, estado = rutas_trabajo(trabajo)
    if os.path.exists(estado):
        decir(f"ERROR: el cambio {trabajo} ya había terminado.")
        return 1
    if not unidad_activa(trabajo):
        decir(f"ERROR: no hay un cambio {trabajo} corriendo.")
        return 4
    if subprocess.run(["systemctl", "is-active", "--quiet", "nixos-rebuild-switch-to-configuration.service"]).returncode == 0:
        decir("ERROR: ya está aplicando la configuración; termina en segundos y no se puede cortar a mitad.")
        return 1
    with open(os.path.join(carpeta_trabajos(), f"{trabajo}.cancelar"), "w") as f:
        f.write(time.strftime("%Y-%m-%dT%H:%M:%S%z"))
    subprocess.run(["systemctl", "stop", f"nexos-apply-{trabajo}.service"], capture_output=True, text=True, timeout=200)
    fin = time.time() + tope
    while time.time() < fin and not os.path.exists(estado):
        time.sleep(espera)
    if not os.path.exists(estado):
        decir("ERROR: la unidad se paró pero no dejó el resultado.")
        return 1
    decir("LISTO: cancelado; el sistema sigue como estaba antes de este cambio")
    return 0


def revisar():
    """Al arrancar: si un cambio quedó a mitad por un corte (la marca sigue y no hay ningún nexos-apply corriendo), apps.json
    vuelve a la lista de antes."""
    candado = tomar_candado(esperar=False)
    if candado is None:
        decir("ocupado: lo revisa el próximo cambio")
        return 0
    try:
        volver_si_quedo_a_mitad("el equipo se apagó a mitad del cambio")
    finally:
        candado.close()
    return 0


def limpiar_trabajos():
    d = carpeta_trabajos()
    hechos = sorted((os.lstat(os.path.join(d, n)).st_mtime, n[:-5]) for n in os.listdir(d) if n.endswith(".json"))
    for _, t in hechos[:-TRABAJOS_GUARDADOS]:
        for ext in (".json", ".log"):
            try:
                os.unlink(os.path.join(d, t + ext))
            except OSError:
                pass


def unidad_activa(trabajo):
    return subprocess.run(["systemctl", "is-active", "--quiet", f"nexos-apply-{trabajo}.service"]).returncode == 0


def seguir(trabajo, espera=0.5, gracia=30):
    """Muestra la salida del trabajo desde el principio hasta que termina y sale con su código."""
    log, estado = rutas_trabajo(trabajo)
    pos, sin_nada = 0, 0.0
    try:
        while True:
            if os.path.exists(log):
                with open(log, "rb") as f:
                    f.seek(pos)
                    nuevo = f.read()
                if nuevo:
                    corte = nuevo.rfind(b"\n") + 1 if not os.path.exists(estado) else len(nuevo)
                    for linea in nuevo[:corte].decode("utf-8", "replace").splitlines():
                        decir(linea)
                    pos += corte
            if os.path.exists(estado) and (not os.path.exists(log) or os.path.getsize(log) <= pos):
                with open(estado) as f:
                    return int(json.load(f).get("codigo", 1))
            if not unidad_activa(trabajo):
                sin_nada += espera
                if sin_nada >= gracia:
                    decir(f"ERROR: no hay un trabajo {trabajo} corriendo ni terminado")
                    return 4
            else:
                sin_nada = 0.0
            time.sleep(espera)
    except BrokenPipeError:
        return 0   # quien seguía se fue; el trabajo sigue en su unidad


def main():
    if os.geteuid() != 0:
        decir("nexos-apply se corre con sudo")
        return 2
    args = sys.argv[1:]
    trabajo = None
    if args[:1] == ["--trabajo"]:
        if len(args) < 3 or not ID_TRABAJO.match(args[1]):
            decir("ERROR: id de trabajo inválido")
            return 2
        trabajo, args = args[1], args[2:]
    if not args:
        decir(__doc__)
        return 2
    cmd = args[0]
    if cmd == "generacion":
        decir(str(generacion()))
        return 0
    if cmd == "lista":
        decir(json.dumps(leer_apps()))
        return 0
    if cmd == "ocupado" and len(args) == 1:
        return ocupado()
    if cmd == "seguir" and len(args) == 2 and ID_TRABAJO.match(args[1]):
        return seguir(args[1])
    if cmd == "_unidad" and len(args) >= 3 and ID_TRABAJO.match(args[1]) and os.environ.get("INVOCATION_ID"):
        return correr_trabajo(args[1], args[2:])
    if cmd == "_cierre" and len(args) == 2 and ID_TRABAJO.match(args[1]) and os.environ.get("INVOCATION_ID"):
        return cierre(args[1])
    if cmd == "cancelar" and len(args) == 2 and ID_TRABAJO.match(args[1]):
        return cancelar(args[1])
    if cmd == "revisar" and len(args) == 1:
        return revisar()
    if cmd in CON_UNIDAD:
        trabajo = trabajo or trabajo_nuevo()
        lanzado = lanzar_unidad(trabajo, args)
        if lanzado:
            return seguir(trabajo)
        if lanzado is None:
            return 1
        decir("(sin systemd-run: el cambio corre acá mismo)")
    candado = tomar_candado()  # noqa: F841 — se suelta al terminar el proceso
    volver_si_quedo_a_mitad("un cambio anterior quedó a mitad")
    return ejecutar(args)


if __name__ == "__main__":
    os.umask(0o022)
    sys.exit(main())
