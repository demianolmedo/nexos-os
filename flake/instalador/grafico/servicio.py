"""nexos-instalador: el servicio del instalador gráfico de NexOS (auditoría del 9-dic, C3).

La ISO arranca directo en una página a pantalla completa (Chromium en modo quiosco sobre cage) que habla con este
servicio en 127.0.0.1. Cuatro preguntas (idioma y país, tu nombre, contraseña y disco) y el WiFi solo si no hay red.
Cero comandos: el servicio particiona, arma el sistema con el flake que trae la ISO, crea la cuenta y reinicia.

  python3 servicio.py --puerto 8770 --fuente /nix/store/...-nexos-fuente-equipo --modelos /nix/store/...-nexos-modelos-de-fabrica
                                                                                    (en la ISO, como root)
  python3 servicio.py --simular --puerto 8770                                         (en cualquier equipo: discos
                                                                                       y WiFi de mentira, no escribe nada)

El disco: "todo el disco" (GPT nueva: EFI de 512 MiB o arranque BIOS de 1 MiB, y btrfs con @, @home, @nix y
@snapshots, la base de Deshacer) o "el espacio libre", al lado de otro sistema (UEFI: se usa la EFI que ya hay y solo
se le agrega el arranque de NexOS). El arranque es GRUB con /boot dentro de btrfs, como en el equipo de prueba.
La contraseña viaja solo por la entrada estándar (openssl la cifra, chpasswd la pone): ni archivos ni registro.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import shutil
import subprocess
import sys
import threading
import time
import unicodedata
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

AQUI = os.path.dirname(os.path.abspath(__file__))
NM_CONEXIONES = "/etc/NetworkManager/system-connections"
MNT = "/mnt"
# Dónde queda el flake del sistema instalado (lo arregla el aislamiento, auditoría C2): una carpeta del administrador,
# fuera de la casa de la persona, para que ningún programa suyo pueda cambiar el sistema.
RUTA_FLAKE = os.environ.get("NEXOS_RUTA_FLAKE", "/etc/nexos/flake")
HOST = "equipo"
MIN_DISCO_GB = 32
MIN_LIBRE_GB = 40
# La memoria para instalar (prueba en VM del 10-dic): con 3 GB y sin swap el medio en vivo se quedó sin memoria (leyó la
# ISO de 3,8 GiB unas 8 veces) y la instalación no terminó. La ISO trae zram; aun así se piden 4 GB. Un equipo de 4 GB
# muestra un poco menos en MemTotal (lo que se reservan el firmware y el kernel): el corte es 3,5 GiB.
MIN_RAM_GB = 4
RAM_CORTE = int(3.5 * 1024**3)
# Sin novedades de nixos-install: a los 3 minutos se avisa en la pantalla; a los 20, que se revise la conexión.
QUIETO_AVISO = 180
QUIETO_LIMITE = 20 * 60
# Lo que se baja al instalar (lo propio de este equipo que no trae la ISO) no queda colgado: Nix corta una conexión que
# no arranca o que se queda sin datos, y reintenta (download-attempts, 5 de fábrica).
OPCIONES_NIX = ["--option", "connect-timeout", "20", "--option", "stalled-download-timeout", "120"]
# Sin internet también se instala: la ISO trae el sistema armado, las fuentes de nixpkgs y las entradas
# de lo que cada equipo arma al instalar (flake.nix, entradasSinRed). Sin red, Nix no busca nada afuera: solo la tienda
# de la ISO (nixos-install suma "auto?trusted=1"). Claude Code y Codex se bajan después, cuando la persona elige un motor.
# Sin placa de red, Nix "no tiene internet" y apaga la sustitución (substitute = false, "disabling some network-dependent
# features"): no copiaba ni la fuente de nixpkgs desde la tienda de la ISO y la iba a buscar a GitHub (ISO 7ad147c, y la
# b0f1947 además vaciaba la lista: nixos-install pone "--extra-substituters auto?trusted=1" antes de estas opciones).
# Acá: sustituir sí, y solo desde la tienda de la ISO. Reproducido en la laptop con `unshare -n`: sin esto, GitHub; con
# esto, todo desde la tienda.
OPCIONES_SIN_RED = ["--option", "substitute", "true", "--option", "substituters", "auto?trusted=1"]
# Con red, igual que siempre; si la red se cae a mitad de camino, lo que no se puede bajar se toma de la ISO (fallback).
OPCIONES_CON_RED = ["--option", "fallback", "true"]
NOTA_SIN_RED = "Sin conexión: se instala con lo que trae la imagen; las actualizaciones llegan cuando haya internet."
LOG = "/tmp/nexos-instalador.log"
GIB = 1024 ** 3

# Idioma y país: de acá salen el idioma del sistema, el teclado y la zona horaria (una sola pregunta).
IDIOMAS = [
    {"id": "es-AR", "texto": "Español (Argentina)", "locale": "es_AR.UTF-8", "teclado": "latam", "zona": "America/Argentina/Buenos_Aires"},
    {"id": "es-BO", "texto": "Español (Bolivia)", "locale": "es_BO.UTF-8", "teclado": "latam", "zona": "America/La_Paz"},
    {"id": "es-CL", "texto": "Español (Chile)", "locale": "es_CL.UTF-8", "teclado": "latam", "zona": "America/Santiago"},
    {"id": "es-CO", "texto": "Español (Colombia)", "locale": "es_CO.UTF-8", "teclado": "latam", "zona": "America/Bogota"},
    {"id": "es-CR", "texto": "Español (Costa Rica)", "locale": "es_CR.UTF-8", "teclado": "latam", "zona": "America/Costa_Rica"},
    {"id": "es-EC", "texto": "Español (Ecuador)", "locale": "es_EC.UTF-8", "teclado": "latam", "zona": "America/Guayaquil"},
    {"id": "es-ES", "texto": "Español (España)", "locale": "es_ES.UTF-8", "teclado": "es", "zona": "Europe/Madrid"},
    {"id": "es-GT", "texto": "Español (Guatemala)", "locale": "es_GT.UTF-8", "teclado": "latam", "zona": "America/Guatemala"},
    {"id": "es-MX", "texto": "Español (México)", "locale": "es_MX.UTF-8", "teclado": "latam", "zona": "America/Mexico_City"},
    {"id": "es-PA", "texto": "Español (Panamá)", "locale": "es_PA.UTF-8", "teclado": "latam", "zona": "America/Panama"},
    {"id": "es-PE", "texto": "Español (Perú)", "locale": "es_PE.UTF-8", "teclado": "latam", "zona": "America/Lima"},
    {"id": "es-PY", "texto": "Español (Paraguay)", "locale": "es_PY.UTF-8", "teclado": "latam", "zona": "America/Asuncion"},
    {"id": "es-DO", "texto": "Español (República Dominicana)", "locale": "es_DO.UTF-8", "teclado": "latam", "zona": "America/Santo_Domingo"},
    {"id": "es-UY", "texto": "Español (Uruguay)", "locale": "es_UY.UTF-8", "teclado": "latam", "zona": "America/Montevideo"},
    {"id": "es-VE", "texto": "Español (Venezuela)", "locale": "es_VE.UTF-8", "teclado": "latam", "zona": "America/Caracas"},
    {"id": "es-US", "texto": "Español (Estados Unidos)", "locale": "es_US.UTF-8", "teclado": "latam", "zona": "America/New_York"},
    {"id": "en-US", "texto": "English (United States)", "locale": "en_US.UTF-8", "teclado": "us", "zona": "America/New_York"},
]
TECLADOS = [
    {"id": "latam", "texto": "Latinoamericano", "layout": "latam", "variante": ""},
    {"id": "es", "texto": "Español (España)", "layout": "es", "variante": ""},
    {"id": "us", "texto": "Inglés (Estados Unidos)", "layout": "us", "variante": ""},
    {"id": "us-intl", "texto": "Inglés internacional, con teclas muertas", "layout": "us", "variante": "intl"},
]
RESERVADOS = {"root", "nixos", "nobody", "admin", "daemon", "bin", "sys", "sync", "games", "man", "lp", "mail", "news",
              "uucp", "proxy", "backup", "list", "irc", "messagebus", "systemd", "ollama", "sshd", "nixbld", "polkituser",
              "usuario-nuevo"}


def log(texto: str):
    try:
        with open(LOG, "a") as f:
            f.write(time.strftime("%H:%M:%S ") + texto + "\n")
    except OSError:
        pass


# ---------- La memoria y los avisos ----------

def memoria_total(meminfo: str) -> int:
    """MemTotal de /proc/meminfo, en bytes (0 si no se puede leer)."""
    m = re.search(r"^MemTotal:\s+(\d+) kB", meminfo, re.M)
    return int(m.group(1)) * 1024 if m else 0


def aviso_memoria(total: int) -> str:
    """Con menos de 4 GB se avisa en palabras simples y se deja seguir."""
    if not total or total >= RAM_CORTE:
        return ""
    gb = max(1, round(total / 1024**3))
    return (f"Este equipo tiene {gb} GB de memoria y NexOS pide {MIN_RAM_GB} GB. Puedes instalar igual, pero va a tardar "
            "mucho más y puede quedarse quieto un buen rato.")


def aviso_quieto(segundos: float) -> str:
    """Lo que se muestra cuando nixos-install no dice nada hace rato (se baja algo grande, o la red se cortó)."""
    if segundos < QUIETO_AVISO:
        return ""
    minutos = int(segundos // 60)
    if segundos < QUIETO_LIMITE:
        return (f"Hace {minutos} minutos que no hay novedades. Puede estar bajando algo grande o la conexión puede estar "
                "lenta. No apagues el equipo.")
    return (f"Hace {minutos} minutos que la instalación no avanza. Revisa el cable o el WiFi. Si en 10 minutos sigue igual, "
            "reinicia el equipo con el instalador puesto y vuelve a instalar.")


# ---------- Las preguntas ----------

def usuario_de(nombre: str) -> str:
    """El nombre de la cuenta a partir de "tu nombre": la primera palabra, sin tildes, en minúsculas."""
    sin = unicodedata.normalize("NFKD", nombre).encode("ascii", "ignore").decode().lower()
    palabras = re.findall(r"[a-z][a-z0-9]*", sin)
    u = (palabras[0] if palabras else "persona")[:24]
    if u in RESERVADOS:
        u = f"{u}1"
    return u


def validar(d: dict) -> list[str]:
    """Lo que falta o está mal en lo que eligió la persona (en palabras de persona)."""
    errores = []
    if not any(i["id"] == d.get("idioma") for i in IDIOMAS):
        errores.append("Elige el idioma y el país.")
    if not any(t["id"] == d.get("teclado") for t in TECLADOS):
        errores.append("Elige el teclado.")
    nombre = str(d.get("nombre", "")).strip()
    if not nombre or len(nombre) > 60 or any(c in nombre for c in "\":;\\\n"):
        errores.append("Escribe tu nombre (sin comillas ni dos puntos).")
    clave = str(d.get("clave", ""))
    if len(clave) < 6:
        errores.append("La contraseña tiene que tener al menos 6 caracteres.")
    if clave != str(d.get("clave2", "")):
        errores.append("Las dos contraseñas no son iguales.")
    if "\n" in clave or "\r" in clave:
        errores.append("La contraseña no puede tener saltos de línea.")
    if d.get("modo") not in ("todo", "libre"):
        errores.append("Elige cómo usar el disco.")
    if not str(d.get("disco", "")).startswith("/dev/"):
        errores.append("Elige el disco.")
    # Borrar un disco: la confirmación trae la huella de ese mismo disco (modelo, serie, tamaño y particiones tal como
    # los mostró la pantalla); empezar() la compara con el disco que hay ahora. No alcanza un "sí" suelto.
    if not d.get("huella"):
        errores.append("Elige el disco.")
    elif d.get("modo") == "todo" and d.get("confirmoBorrar") != d.get("huella"):
        errores.append("Confirma que se borra todo lo que hay en ese disco.")
    return errores


def nix_texto(s: str) -> str:
    """Una cadena para un archivo .nix (entre comillas, con lo especial escapado)."""
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"').replace("${", "\\${") + '"'


# ---------- Discos ----------

def gb(b: int) -> str:
    return f"{b / 1e9:.0f} GB" if b >= 10e9 else f"{b / 1e9:.1f} GB".replace(".", ",")


def bloques_libres(tabla: dict, sector: int = 512) -> list[tuple[int, int]]:
    """Huecos de una tabla GPT (sfdisk --json), alineados a 1 MiB, en sectores."""
    alinear = 1024 * 1024 // sector
    partes = tabla.get("partitions", [])
    primero = tabla.get("firstlba", 2048)
    ultimo = tabla.get("lastlba")
    ocupados = sorted((p["start"], p["start"] + p["size"] - 1) for p in partes)
    libres, cursor = [], primero
    for ini, fin in ocupados:
        if ini > cursor:
            libres.append((cursor, ini - 1))
        cursor = max(cursor, fin + 1)
    if ultimo and ultimo > cursor:
        libres.append((cursor, ultimo))
    res = []
    for ini, fin in libres:
        a = ((ini + alinear - 1) // alinear) * alinear
        b = ((fin + 1) // alinear) * alinear - 1
        if b > a:
            res.append((a, b))
    return sorted(res, key=lambda x: x[1] - x[0], reverse=True)


ESP_TIPO = "c12a7328-f81f-11d2-ba4b-00a0c93ec93b"


TIPOS_DISCO = {"nvme": "Disco NVMe", "sata": "Disco SATA", "usb": "Disco USB", "mmc": "Tarjeta de memoria",
               "virtio": "Disco virtual", "ata": "Disco SATA", "scsi": "Disco"}


def nombre_disco(d: dict) -> str:
    """El nombre que se muestra: fabricante y modelo; sin modelo (un disco virtual da solo un número de fabricante como
    0x1af4), el tipo de disco."""
    fabricante = str(d.get("vendor") or "").strip()
    modelo = str(d.get("model") or "").strip()
    if re.fullmatch(r"0x[0-9a-fA-F]+", fabricante) or fabricante.upper() == "ATA":
        fabricante = ""
    if modelo:
        return f"{fabricante} {modelo}".strip()
    tran = str(d.get("tran") or "").strip()
    if not tran and "/vd" in str(d.get("path", "")):
        tran = "virtio"
    return TIPOS_DISCO.get(tran, "Disco")


def describir_discos(lsblk: dict, tablas: dict[str, dict], medio: str, uefi: bool) -> list[dict]:
    """Los discos donde se puede instalar: ni el del instalador, ni de solo lectura, ni de menos de 32 GB."""
    res = []
    for d in lsblk.get("blockdevices", []):
        if d.get("type") != "disk" or d.get("ro") in (True, "1", 1) or (d.get("size") or 0) < MIN_DISCO_GB * 1e9:
            continue
        hijos = d.get("children") or []
        if d.get("path") == medio or any(h.get("path") == medio for h in hijos):
            continue
        tabla = tablas.get(d["path"]) or {}
        sector = tabla.get("sectorsize", 512)
        libres = bloques_libres(tabla, sector) if tabla.get("label") == "gpt" else []
        libre = (libres[0][1] - libres[0][0] + 1) * sector if libres else 0
        esp = next((p for p in tabla.get("partitions", []) if p.get("type", "").lower() == ESP_TIPO), None)
        sistemas = sorted({str(h.get("fstype") or "") for h in hijos if h.get("fstype")})
        windows = any((h.get("fstype") == "ntfs") for h in hijos)
        modelo = nombre_disco(d)
        # Huella: si cambia el disco detrás de esa ruta (otro pendrive, otras particiones), cambia la huella.
        huella = hashlib.sha256(json.dumps([d["path"], d.get("size"), modelo, d.get("serial") or "", tabla.get("label"),
                                            [(p.get("node"), p.get("start"), p.get("size"), p.get("type")) for p in tabla.get("partitions", [])]],
                                           sort_keys=True).encode()).hexdigest()[:24]
        puede_libre = bool(uefi and esp and libre >= MIN_LIBRE_GB * 1e9 and tabla.get("label") == "gpt")
        res.append({
            "path": d["path"], "huella": huella, "modelo": modelo, "tamaño": d["size"], "tamañoTexto": gb(d["size"]),
            "extraible": d.get("rm") in (True, "1", 1) or d.get("tran") == "usb",
            "particiones": len(hijos), "sistemas": sistemas, "windows": windows,
            "libre": libre, "libreTexto": gb(libre) if libre else "", "puedeLibre": puede_libre,
            "esp": esp["node"] if esp else "",
        })
    return res


def _texto_keyfile(v: str) -> str:
    """Un valor de texto como lo escribe GKeyFile (g_key_file_set_string): barra invertida doble y espacio inicial \\s."""
    v = v.replace("\\", "\\\\")
    return "\\s" + v[1:] if v.startswith(" ") else v


def conexion_wifi(ssid: str, clave: str, tipo: str, uid: str) -> str:
    """El archivo de NetworkManager para una red (formato keyfile). Puro: lo prueban las pruebas.

    El nombre de la red va como lista de bytes ("72;111;..."), que NetworkManager lee sin ambigüedad, y la seguridad sale
    del tipo que informó el escaneo (columna SECURITY de nmcli)."""
    if not ssid or len(ssid.encode()) > 32 or any(ord(c) < 32 or c == "\x7f" for c in ssid):
        raise ValueError("Ese nombre de red no es válido.")
    if any(ord(c) < 32 or c == "\x7f" for c in clave):
        raise ValueError("La contraseña del WiFi tiene caracteres que no se pueden usar.")
    if "802.1X" in tipo:
        raise ValueError("Esa red pide usuario de empresa: conecta un cable de red para instalar.")
    seguridad = ""
    if "WEP" in tipo:
        if not clave:
            raise ValueError("Esa red pide contraseña.")
        # 5 o 13 caracteres, o 10 o 26 hexadecimales: clave directa; si no, frase.
        directa = len(clave) in (5, 13) or (len(clave) in (10, 26) and re.fullmatch(r"[0-9a-fA-F]+", clave))
        seguridad = f"[wifi-security]\nkey-mgmt=none\nwep-key-type={1 if directa else 2}\nwep-key0={_texto_keyfile(clave)}\n\n"
    elif "OWE" in tipo and not clave:
        seguridad = "[wifi-security]\nkey-mgmt=owe\n\n"
    elif clave or ("WPA" in tipo):
        if not (8 <= len(clave) <= 63 or (len(clave) == 64 and re.fullmatch(r"[0-9a-fA-F]+", clave))):
            raise ValueError("La contraseña del WiFi tiene entre 8 y 63 caracteres.")
        # Solo WPA3 (SAE) si la red no ofrece WPA2 ni WPA1; si no, WPA2 personal (sirve también en redes mixtas).
        gestion = "sae" if "WPA3" in tipo and "WPA2" not in tipo and "WPA1" not in tipo else "wpa-psk"
        seguridad = f"[wifi-security]\nkey-mgmt={gestion}\npsk={_texto_keyfile(clave)}\n\n"
    ssid_bytes = "".join(f"{b};" for b in ssid.encode())
    return (f"[connection]\nid={_texto_keyfile(ssid)}\nuuid={uid}\ntype=wifi\n\n"
            f"[wifi]\nmode=infrastructure\nssid={ssid_bytes}\n\n{seguridad}"
            "[ipv4]\nmethod=auto\n\n[ipv6]\nmethod=auto\n")


def campos_nmcli(linea: str) -> list[str]:
    """Separa una línea de `nmcli -t` (los dos puntos y la barra invertida de los valores vienen escapados)."""
    campos, actual, i = [], [], 0
    while i < len(linea):
        c = linea[i]
        if c == "\\" and i + 1 < len(linea):
            actual.append(linea[i + 1])
            i += 2
            continue
        if c == ":":
            campos.append("".join(actual))
            actual = []
        else:
            actual.append(c)
        i += 1
    campos.append("".join(actual))
    return campos


def escribir_conexion_wifi(ssid: str, clave: str, tipo: str, carpeta: str) -> tuple[str, str]:
    import uuid as _uuid
    uid = str(_uuid.uuid4())
    texto = conexion_wifi(ssid, clave, tipo, uid)
    os.makedirs(carpeta, mode=0o700, exist_ok=True)
    ruta = os.path.join(carpeta, f"nexos-{uid}.nmconnection")
    fd = os.open(ruta, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(texto)
    return ruta, uid


def nodo_particion(disco: str, num: int) -> str:
    return f"{disco}p{num}" if re.search(r"\d$", disco) else f"{disco}{num}"


def plan_disco(disco: dict, modo: str, uefi: bool, tabla: dict | None = None) -> dict:
    """Qué se hace con el disco, en comandos (sin ejecutarlos). Puro: lo prueban las pruebas."""
    path = disco["path"]
    pasos: list[list[str]] = []
    if modo == "todo":
        pasos += [["wipefs", "-a", path], ["sgdisk", "--zap-all", path]]
        if uefi:
            pasos.append(["sgdisk", "-n", "1:0:+512M", "-t", "1:ef00", "-c", "1:NEXOS_EFI", "-n", "2:0:0", "-t", "2:8300", "-c", "2:NEXOS", path])
            esp, raiz, formatear_esp = nodo_particion(path, 1), nodo_particion(path, 2), True
        else:
            pasos.append(["sgdisk", "-n", "1:0:+1M", "-t", "1:ef02", "-c", "1:BIOS", "-n", "2:0:0", "-t", "2:8300", "-c", "2:NEXOS", path])
            esp, raiz, formatear_esp = "", nodo_particion(path, 2), False
    else:
        if not uefi or not disco.get("esp"):
            raise ValueError("el espacio libre solo se usa con arranque UEFI y una partición EFI que ya existe")
        libres = bloques_libres(tabla or {}, (tabla or {}).get("sectorsize", 512))
        if not libres:
            raise ValueError("no hay espacio libre")
        a, b = libres[0]
        num = max([int(re.search(r"(\d+)$", p["node"]).group(1)) for p in (tabla or {}).get("partitions", [])] + [0]) + 1
        pasos.append(["sgdisk", "-n", f"{num}:{a}:{b}", "-t", f"{num}:8300", "-c", f"{num}:NEXOS", path])
        esp, raiz, formatear_esp = disco["esp"], nodo_particion(path, num), False
    pasos.append(["partprobe", path])
    pasos.append(["udevadm", "settle"])
    if formatear_esp:
        pasos.append(["mkfs.vfat", "-F", "32", "-n", "NEXOS_EFI", esp])
    pasos.append(["mkfs.btrfs", "-f", "-L", "NEXOS", raiz])
    return {"pasos": pasos, "esp": esp, "raiz": raiz, "formatearEsp": formatear_esp, "uefi": uefi, "disco": path}


# ---------- Lo que se escribe en el sistema instalado ----------

def host_nix(d: dict, plan: dict, uuid_raiz: str, uuid_esp: str, windows: bool, fecha: str) -> str:
    """hosts/equipo.nix: lo elegido al instalar. Sin contraseñas, llaves ni acceso remoto."""
    idioma = next(i for i in IDIOMAS if i["id"] == d["idioma"])
    teclado = next(t for t in TECLADOS if t["id"] == d["teclado"])
    usuario = usuario_de(d["nombre"])
    btrfs = lambda sv: f'{{ device = "/dev/disk/by-uuid/{uuid_raiz}"; fsType = "btrfs"; options = [ "subvol={sv}" "compress=zstd" "noatime" ]; }}'
    if plan["uefi"]:
        arranque = f'''  boot.loader.efi = {{ canTouchEfiVariables = true; efiSysMountPoint = "/boot/efi"; }};
  boot.loader.grub = {{ enable = true; efiSupport = true; device = "nodev"; configurationLimit = 10; }};
  fileSystems."/boot/efi" = {{ device = "/dev/disk/by-uuid/{uuid_esp}"; fsType = "vfat"; options = [ "fmask=0077" "dmask=0077" "nofail" ]; }};'''
    else:
        arranque = f'''  boot.loader.grub = {{ enable = true; device = {nix_texto(plan["disco"])}; configurationLimit = 10; }};'''
    if windows and plan["uefi"]:
        arranque += '''
  # Windows en el mismo equipo: una entrada en el menú (se busca su gestor de arranque por el archivo).
  boot.loader.grub.extraEntries = \'\'
    menuentry "Windows" --class windows --id windows {
      insmod part_gpt
      insmod fat
      insmod chain
      search --no-floppy --file --set=root /EFI/Microsoft/Boot/bootmgfw.efi
      chainloader /EFI/Microsoft/Boot/bootmgfw.efi
    }
  \'\';
  time.hardwareClockInLocalTime = true;'''
    return f'''# Este equipo, como lo dejó el instalador de NexOS el {fecha}. Lo elegido al instalar: idioma, teclado, la cuenta y
# el disco. Sin contraseñas (la cuenta tiene la suya, puesta aparte), sin llaves y sin acceso remoto.
{{ lib, ... }}:
{{
  imports = [ ./equipo-hardware.nix ../arranque/grub.nix ];

  nexos.usuario = {nix_texto(usuario)};
  nexos.host = "{HOST}";
  nexos.flakeDir = {nix_texto(RUTA_FLAKE)};
  users.users.{nix_texto(usuario)}.description = {nix_texto(d["nombre"].strip())};

  i18n.defaultLocale = {nix_texto(idioma["locale"])};
  services.xserver.xkb.layout = {nix_texto(teclado["layout"])};
  services.xserver.xkb.variant = {nix_texto(teclado["variante"])};

  fileSystems."/" = {btrfs("@")};
  fileSystems."/home" = {btrfs("@home")};
  fileSystems."/nix" = {btrfs("@nix")};
  fileSystems."/.snapshots" = {btrfs("@snapshots")};
{arranque}
  boot.supportedFilesystems = [ "btrfs" ];

  system.stateVersion = "25.11";
}}
'''


def montajes(plan: dict) -> list[list[str]]:
    raiz = plan["raiz"]
    opciones = "compress=zstd,noatime"
    pasos = [["mount", raiz, "/tmp/nexos-btrfs"]]
    pasos += [["btrfs", "subvolume", "create", f"/tmp/nexos-btrfs/{sv}"] for sv in ("@", "@home", "@nix", "@snapshots")]
    pasos += [["umount", "/tmp/nexos-btrfs"], ["mount", "-o", f"subvol=@,{opciones}", raiz, MNT]]
    for sv, dest in (("@home", "home"), ("@nix", "nix"), ("@snapshots", ".snapshots")):
        pasos += [["mkdir", "-p", f"{MNT}/{dest}"], ["mount", "-o", f"subvol={sv},{opciones}", raiz, f"{MNT}/{dest}"]]
    if plan["esp"]:
        pasos += [["mkdir", "-p", f"{MNT}/boot/efi"], ["mount", "-o", "fmask=0077,dmask=0077", plan["esp"], f"{MNT}/boot/efi"]]
    return pasos


# ---------- El equipo (de verdad o de mentira) ----------

class Equipo:
    """Lo que el instalador le pide al equipo. SimuladoEquipo lo reemplaza en --simular y en las pruebas."""

    simulado = False

    def correr(self, cmd: list[str], entrada: str | None = None, ver: bool = True) -> str:
        if ver:
            log("$ " + " ".join(cmd))
        r = subprocess.run(cmd, capture_output=True, text=True, input=entrada)
        if r.returncode != 0:
            raise RuntimeError(f"{os.path.basename(cmd[0])} falló: {(r.stderr or r.stdout).strip()[-300:]}")
        return r.stdout

    def uefi(self) -> bool:
        return os.path.isdir("/sys/firmware/efi")

    def medio(self) -> str:
        """El dispositivo del que arrancó el instalador (no se ofrece)."""
        try:
            fuente = subprocess.run(["findmnt", "-no", "SOURCE", "/iso"], capture_output=True, text=True).stdout.strip()
            return "/dev/" + subprocess.run(["lsblk", "-no", "PKNAME", fuente], capture_output=True, text=True).stdout.split()[0] if fuente else ""
        except (IndexError, OSError):
            return ""

    def discos(self) -> list[dict]:
        lsblk = json.loads(self.correr(["lsblk", "-J", "-b", "-o", "NAME,PATH,SIZE,TYPE,TRAN,VENDOR,MODEL,SERIAL,RM,RO,FSTYPE,LABEL"], ver=False))
        tablas = {}
        for d in lsblk.get("blockdevices", []):
            if d.get("type") == "disk":
                try:
                    tablas[d["path"]] = json.loads(self.correr(["sfdisk", "--json", d["path"]], ver=False))["partitiontable"]
                except (RuntimeError, ValueError, KeyError):
                    tablas[d["path"]] = {}
        self._tablas = tablas
        return describir_discos(lsblk, tablas, self.medio(), self.uefi())

    def tabla(self, path: str) -> dict:
        return getattr(self, "_tablas", {}).get(path) or {}

    def hay_internet(self) -> bool:
        r = subprocess.run(["nmcli", "-t", "-f", "CONNECTIVITY", "general"], capture_output=True, text=True)
        return r.stdout.strip() == "full"

    def seguridad(self, ssid: str) -> str:
        return next((r.get("tipo", "") for r in getattr(self, "_redes", []) if r["ssid"] == ssid), "")

    def redes(self) -> list[dict]:
        subprocess.run(["nmcli", "device", "wifi", "rescan"], capture_output=True)
        salida = subprocess.run(["nmcli", "-t", "-f", "SSID,SIGNAL,SECURITY", "device", "wifi", "list"], capture_output=True, text=True).stdout
        vistas, res = set(), []
        for l in salida.splitlines():
            p = campos_nmcli(l)
            if len(p) >= 3 and p[0] and p[0] not in vistas:
                vistas.add(p[0])
                res.append({"ssid": p[0], "señal": int(p[1] or 0) if p[1].isdigit() else 0, "segura": bool(p[2] and p[2] != "--"), "tipo": p[2]})
        self._redes = sorted(res, key=lambda r: -r["señal"])[:20]
        return self._redes

    def conectar(self, ssid: str, clave: str) -> tuple[bool, str]:
        """El nombre de la red y su clave nunca van como argumentos de nmcli (un nombre que empiece con guion se tomaría
        como opción, y la clave se vería en la lista de procesos): se escribe la conexión como archivo de
        NetworkManager (de root, 600, como los que escribe él) y se la levanta por su identificador."""
        try:
            archivo, uid = escribir_conexion_wifi(ssid, clave, self.seguridad(ssid), NM_CONEXIONES)
        except ValueError as e:
            return False, str(e)
        subprocess.run(["nmcli", "connection", "load", archivo], capture_output=True, text=True, timeout=30)
        r = subprocess.run(["nmcli", "--wait", "60", "connection", "up", "uuid", uid], capture_output=True, text=True, timeout=80)
        if r.returncode != 0:
            subprocess.run(["nmcli", "connection", "delete", "uuid", uid], capture_output=True, timeout=30)
            return False, "No se pudo conectar. Revisa la contraseña del WiFi."
        return True, f"Conectado a {ssid}."

    def uuid(self, nodo: str) -> str:
        return self.correr(["blkid", "-s", "UUID", "-o", "value", nodo], ver=False).strip()

    def memoria(self) -> int:
        try:
            with open("/proc/meminfo") as f:
                return memoria_total(f.read())
        except OSError:
            return 0

    def instalar(self, fuente: str, al_linea) -> None:
        red = OPCIONES_CON_RED if self.hay_internet() else OPCIONES_SIN_RED
        p = subprocess.Popen(["nixos-install", "--flake", f"{MNT}{RUTA_FLAKE}#{HOST}", "--no-root-passwd", "--no-channel-copy",
                              *OPCIONES_NIX, *red],
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        for l in p.stdout:
            al_linea(l.rstrip())
        if p.wait() != 0:
            raise RuntimeError("nixos-install no terminó bien (el detalle está en el registro)")

    def reiniciar(self):
        subprocess.Popen(["systemctl", "reboot"])


class EquipoSimulado(Equipo):
    """Discos y WiFi de mentira: para mirar la interfaz y probar el servicio sin tocar nada."""

    simulado = True

    def __init__(self):
        self.internet = False
        self.ram = 8 * 1024**3
        self.corridos: list[list[str]] = []
        self._tablas = {
            "/dev/nvme0n1": {"label": "gpt", "sectorsize": 512, "firstlba": 2048, "lastlba": 500118158, "partitions": [
                {"node": "/dev/nvme0n1p1", "start": 2048, "size": 204800, "type": ESP_TIPO.upper()},
                {"node": "/dev/nvme0n1p2", "start": 206848, "size": 32768, "type": "E3C9E316-0B5C-4DB8-817D-F92DF00215AE"},
                {"node": "/dev/nvme0n1p3", "start": 239616, "size": 250000000, "type": "EBD0A0A2-B9E5-4433-87C0-68B6B72699C7"}]},
            "/dev/sda": {"label": "gpt", "sectorsize": 512, "firstlba": 2048, "lastlba": 976773134, "partitions": []},
        }

    def correr(self, cmd, entrada=None, ver=True):
        self.corridos.append(cmd)
        log("(simulado) $ " + " ".join(cmd))
        return ""

    def uefi(self):
        return True

    def medio(self):
        return "/dev/sdb"

    def discos(self):
        lsblk = {"blockdevices": [
            {"path": "/dev/nvme0n1", "size": 256060514304, "type": "disk", "tran": "nvme", "model": "Disco interno NVMe", "rm": False, "ro": False,
             "children": [{"path": "/dev/nvme0n1p1", "fstype": "vfat"}, {"path": "/dev/nvme0n1p2"}, {"path": "/dev/nvme0n1p3", "fstype": "ntfs"}]},
            {"path": "/dev/sda", "size": 500107862016, "type": "disk", "tran": "sata", "model": "Disco SATA", "rm": False, "ro": False},
            {"path": "/dev/sdb", "size": 16008609792, "type": "disk", "tran": "usb", "model": "Pendrive del instalador", "rm": True, "ro": False},
        ]}
        return describir_discos(lsblk, self._tablas, self.medio(), True)

    def hay_internet(self):
        return self.internet

    def redes(self):
        return [{"ssid": "Casa", "señal": 82, "segura": True}, {"ssid": "Vecinos 5G", "señal": 40, "segura": True}, {"ssid": "Bar abierto", "señal": 25, "segura": False}]

    def conectar(self, ssid, clave):
        time.sleep(1)
        if ssid == "Casa" and clave != "clave-de-prueba":
            return False, "La contraseña del WiFi no es correcta."
        self.internet = True
        return True, f"Conectado a {ssid}."

    def uuid(self, nodo):
        return "SIMU-LADO" if "p1" in nodo or nodo.endswith("1") else "simulado-btrfs"

    def memoria(self):
        return self.ram

    def instalar(self, fuente, al_linea):
        for i in range(30):
            time.sleep(0.15)
            al_linea(f"copying path '/nix/store/{i:032d}-paquete-{i}' from 'local'...")
        al_linea("installation finished!")

    def reiniciar(self):
        log("(simulado) reiniciar")


# ---------- La instalación ----------

def pasos_modelos(origen: str, raiz: str, usuario: str, uid: int, gid: int, home_existe: bool) -> list[list[str]]:
    """La IA local y la voz que trae la ISO (modelos-de-fabrica.nix), donde las buscan en el sistema nuevo: así ni el
    panel (modelo-de-fabrica.ts) ni nexos-modelos bajan nada, con red o sin ella.
    - Ollama corre con DynamicUser: su carpeta es /var/lib/private/ollama (/var/lib/ollama apunta ahí). Queda de root y,
      al arrancar, systemd se la pasa entera a su usuario (StateDirectory).
    - La voz va en la carpeta de la persona (~/.local/share/nexos/whisper y voz), de ella."""
    copiar = ["cp", "-rL", "--no-preserve=mode,ownership"]
    priv = f"{raiz}/var/lib/private"
    datos = f"{raiz}/home/{usuario}/.local/share/nexos"
    pasos = [["mkdir", "-p", f"{priv}/ollama/models"], ["chmod", "0700", priv],
             [*copiar, f"{origen}/ollama/.", f"{priv}/ollama/models/"]]
    if not home_existe:
        pasos += [["mkdir", "-p", f"{raiz}/home/{usuario}"], ["chown", f"{uid}:{gid}", f"{raiz}/home/{usuario}"],
                  ["chmod", "0700", f"{raiz}/home/{usuario}"]]
    pasos += [["mkdir", "-p", datos], [*copiar, f"{origen}/whisper", f"{origen}/voz", f"{datos}/"],
              ["chown", "-R", f"{uid}:{gid}", f"{raiz}/home/{usuario}/.local"]]
    return pasos


def ids_de(passwd: str, usuario: str) -> tuple[int, int] | None:
    for l in passwd.splitlines():
        c = l.split(":")
        if len(c) >= 4 and c[0] == usuario and c[2].isdigit() and c[3].isdigit():
            return int(c[2]), int(c[3])
    return None


class Instalacion:
    def __init__(self, equipo: Equipo, fuente: str, modelos: str = ""):
        self.equipo = equipo
        self.fuente = fuente
        self.modelos = modelos
        self.estado = {"fase": "esperando", "porcentaje": 0, "linea": "", "error": "", "listo": False, "nota": ""}
        self.hilo: threading.Thread | None = None
        self.ultimo = time.monotonic()  # la última novedad (línea o fase nueva)

    def avance(self, fase: str, porcentaje: int, linea: str = ""):
        if (fase, linea[-160:]) != (self.estado["fase"], self.estado["linea"]):
            self.ultimo = time.monotonic()
        self.estado.update({"fase": fase, "porcentaje": porcentaje, "linea": linea[-160:]})

    def foto(self) -> dict:
        """El avance para la pantalla: con los segundos sin novedades y el aviso si hace rato que no pasa nada."""
        en_curso = self.estado["fase"] != "esperando" and not self.estado["listo"] and not self.estado["error"]
        quieto = int(time.monotonic() - self.ultimo) if en_curso else 0
        return {**self.estado, "quieto": quieto, "aviso": aviso_quieto(quieto)}
        log(f"[{porcentaje:3d} %] {fase}{': ' + linea if linea else ''}")

    def empezar(self, d: dict) -> list[str]:
        errores = validar(d)
        if errores:
            return errores
        if self.hilo and self.hilo.is_alive():
            return ["Ya se está instalando."]
        # El disco se revisa acá, del lado del servicio, contra lo que hay conectado ahora.
        disco = next((x for x in self.equipo.discos() if x["path"] == d.get("disco")), None)
        if not disco or not hmac.compare_digest(str(disco["huella"]), str(d.get("huella", ""))):
            return ["El disco cambió desde que lo elegiste. Vuelve a elegirlo."]
        if d.get("modo") == "libre" and not disco["puedeLibre"]:
            return ["Ese disco no tiene espacio libre suficiente."]
        self.hilo = threading.Thread(target=self._instalar, args=(dict(d),), daemon=True)
        self.hilo.start()
        return []

    def _instalar(self, d: dict):
        e = self.equipo
        clave = d.pop("clave", "")
        d.pop("clave2", None)
        try:
            discos = {x["path"]: x for x in e.discos()}
            disco = discos.get(d["disco"])
            if not disco or disco["huella"] != d.get("huella"):
                raise RuntimeError("Ese disco ya no está. Vuelve a elegirlo.")
            if d["modo"] == "libre" and not disco["puedeLibre"]:
                raise RuntimeError("Ese disco no tiene espacio libre suficiente.")
            uefi = e.uefi()
            plan = plan_disco(disco, d["modo"], uefi, e.tabla(disco["path"]))
            self.avance("Preparando el disco", 3)
            for cmd in plan["pasos"]:
                e.correr(cmd)
            if not e.simulado:
                os.makedirs("/tmp/nexos-btrfs", exist_ok=True)
            for cmd in montajes(plan):
                e.correr(cmd)
            uuid_raiz = e.uuid(plan["raiz"])
            uuid_esp = e.uuid(plan["esp"]) if plan["esp"] else ""
            self.avance("Copiando NexOS", 8)
            self._escribir_flake(d, plan, uuid_raiz, uuid_esp, disco["windows"])
            total = [0]

            def al_linea(l: str):
                if l.startswith("copying path") or l.startswith("building"):
                    total[0] += 1
                # nixos-install no dice cuánto falta: el avance sube despacio hasta 90 % con cada paquete copiado.
                self.avance("Instalando NexOS (puede tardar)", min(90, 10 + int(80 * (1 - 1 / (1 + total[0] / 400)))), l)
            # Sin red no se pregunta ni se frena: se instala con lo que trae la ISO y se dice en una línea.
            self.estado["nota"] = "" if e.hay_internet() else NOTA_SIN_RED
            e.instalar(self.fuente, al_linea)
            self.avance("Creando tu cuenta", 92)
            usuario = usuario_de(d["nombre"])
            # El sistema instalado no trae chpasswd (visto en la máquina virtual): la clave se cifra acá (openssl, por la
            # entrada estándar) y se pone con el chpasswd del instalador sobre /mnt. Ni la clave ni su cifrado van en los
            # argumentos, en un archivo o en el registro.
            cifrada = e.correr(["openssl", "passwd", "-6", "-stdin"], entrada=clave + "\n", ver=False).strip()
            e.correr(["chpasswd", "-e", "-R", MNT], entrada=f"{usuario}:{cifrada}\n")
            idioma = next(i for i in IDIOMAS if i["id"] == d["idioma"])
            e.correr(["ln", "-sfn", f"/etc/zoneinfo/{idioma['zona']}", f"{MNT}/etc/localtime"])
            self._copiar_wifi()
            self._copiar_modelos(usuario)
            self.avance("Listo", 100)
            self.estado["listo"] = True
        except Exception as ex:  # noqa: BLE001 - se muestra en la pantalla
            log(f"ERROR: {ex}")
            self.estado["error"] = str(ex)

    def _escribir_flake(self, d: dict, plan: dict, uuid_raiz: str, uuid_esp: str, windows: bool):
        """El flake del sistema en la carpeta del administrador: lo que trae la ISO, el host y el hardware de este equipo."""
        e = self.equipo
        destino = f"{MNT}{RUTA_FLAKE}"
        host = host_nix(d, plan, uuid_raiz, uuid_esp, windows, time.strftime("%Y-%m-%d"))
        if e.simulado:
            e.correr(["cp", "-r", f"{self.fuente}/.", destino])
            e.correr(["escribir", f"{destino}/hosts/{HOST}.nix"], entrada=host)
            self.host_escrito = host
            return
        os.makedirs(destino, exist_ok=True)
        # Con los permisos de ejecución de la ISO: el núcleo y los módulos tienen que quedar idénticos a los que armaron la
        # base de la ISO (misma ruta en la tienda, nada que rearmar ni bajar). El dueño y la escritura se ponen abajo.
        e.correr(["cp", "-rT", self.fuente, destino])
        os.makedirs(f"{destino}/hosts", exist_ok=True)
        with open(f"{destino}/hosts/{HOST}.nix", "w") as f:
            f.write(host)
        hw = e.correr(["nixos-generate-config", "--root", MNT, "--no-filesystems", "--show-hardware-config"])
        with open(f"{destino}/hosts/{HOST}-hardware.nix", "w") as f:
            f.write(hw)
        # Del administrador: ningún programa de la persona puede cambiar el sistema (auditoría C2).
        # Como lo revisa nexos-apply (rama aislamiento): todo de root, carpetas 0755 y archivos 0644 (lo ejecutable 0755),
        # sin escritura para el grupo ni otros, también en /etc/nexos.
        e.correr(["chown", "-R", "root:root", destino])
        e.correr(["chmod", "-R", "u=rwX,go=rX", destino])
        padre = os.path.dirname(destino)
        e.correr(["chown", "root:root", padre])
        e.correr(["chmod", "0755", padre])
        # Un repo git en la rama main: los cambios del sistema quedan con historia (los siguientes commits los hace
        # nexos-apply como root) y se pueden volver atrás.
        e.correr(["git", "-C", destino, "init", "-q", "-b", "main"])
        e.correr(["git", "-C", destino, "add", "-A"])
        e.correr(["git", "-C", destino, "-c", "user.name=Instalador de NexOS", "-c", "user.email=nexos@localhost", "commit", "-q", "-m", "NexOS instalado"])

    def _copiar_modelos(self, usuario: str):
        if not self.modelos or self.equipo.simulado or not os.path.isdir(self.modelos):
            return
        self.avance("Copiando la IA local y la voz", 95)
        try:
            with open(f"{MNT}/etc/passwd") as f:
                ids = ids_de(f.read(), usuario)
        except OSError:
            ids = None
        if not ids:
            raise RuntimeError(f"No encontré la cuenta {usuario} en el sistema nuevo.")
        for cmd in pasos_modelos(self.modelos, MNT, usuario, *ids, os.path.isdir(f"{MNT}/home/{usuario}")):
            self.equipo.correr(cmd)

    def _copiar_wifi(self):
        origen = NM_CONEXIONES
        if self.equipo.simulado or not os.path.isdir(origen):
            return
        destino = f"{MNT}/etc/NetworkManager/system-connections"
        os.makedirs(destino, mode=0o700, exist_ok=True)
        for f in os.listdir(origen):
            if f.endswith(".nmconnection"):
                shutil.copy2(f"{origen}/{f}", f"{destino}/{f}")
                os.chmod(f"{destino}/{f}", 0o600)


# ---------- HTTP ----------

TIPOS = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml"}


def servir(puerto: int, equipo: Equipo, fuente: str, ui: str, modelos: str = ""):
    inst = Instalacion(equipo, fuente, modelos)
    # Ficha de esta sesión: la página la lee de /api/estado (otra página no puede: no es su origen y el nombre de
    # host se revisa) y la devuelve en cada POST. Un encabezado propio además obliga a una consulta previa que acá
    # no se contesta, así que un POST desde otro sitio ni sale del navegador.
    ficha = secrets.token_urlsafe(24)

    class H(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def _json(self, o: dict, codigo: int = 200):
            b = json.dumps(o, ensure_ascii=False).encode()
            self.send_response(codigo)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(b)

        def _cuerpo(self) -> dict:
            n = int(self.headers.get("Content-Length") or 0)
            try:
                return json.loads(self.rfile.read(min(n, 100_000)) or b"{}")
            except ValueError:
                return {}

        def _local(self) -> bool:
            """Solo la página del propio instalador: el nombre de host tiene que ser este servicio (una página ajena que
            cambie a dónde apunta su nombre no pasa) y, si viene, el origen también."""
            propios = {f"127.0.0.1:{puerto}", f"localhost:{puerto}"}
            if self.headers.get("Host") not in propios:
                return False
            origen = self.headers.get("Origin")
            return origen is None or origen in {f"http://{h}" for h in propios}

        def do_GET(self):
            if not self._local():
                self._json({"error": "origen no permitido"}, 403)
                return
            ruta = self.path.split("?")[0]
            if ruta == "/api/estado":
                ram = equipo.memoria()
                self._json({"idiomas": IDIOMAS, "teclados": TECLADOS, "discos": equipo.discos(), "internet": equipo.hay_internet(),
                            "uefi": equipo.uefi(), "simulado": equipo.simulado, "minLibreGB": MIN_LIBRE_GB, "ficha": ficha,
                            "memoriaGB": round(ram / 1024**3, 1), "minRamGB": MIN_RAM_GB, "avisoMemoria": aviso_memoria(ram)})
                return
            if ruta == "/api/redes":
                self._json({"redes": equipo.redes()})
                return
            if ruta == "/api/avance":
                self._json(inst.foto())
                return
            archivo = {"/": "index.html"}.get(ruta, ruta.lstrip("/"))
            p = os.path.join(ui, os.path.basename(archivo))
            if not os.path.isfile(p):
                self.send_response(404)
                self.end_headers()
                return
            self.send_response(200)
            self.send_header("Content-Type", TIPOS.get(os.path.splitext(p)[1], "application/octet-stream"))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            with open(p, "rb") as f:
                self.wfile.write(f.read())

        def do_POST(self):
            # El cuerpo se lee antes de contestar (también el 403): si no, el cliente puede ver la conexión cortada.
            c = self._cuerpo()
            if not self._local() or not hmac.compare_digest(self.headers.get("X-Nexos-Ficha", ""), ficha):
                self._json({"error": "origen no permitido"}, 403)
                return
            ruta = self.path.split("?")[0]
            if ruta == "/api/usuario":
                self._json({"usuario": usuario_de(str(c.get("nombre", "")))})
            elif ruta == "/api/wifi":
                ok, texto = equipo.conectar(str(c.get("ssid", "")), str(c.get("clave", "")))
                self._json({"ok": ok, "texto": texto, "internet": equipo.hay_internet()})
            elif ruta == "/api/instalar":
                errores = inst.empezar(c)
                self._json({"ok": not errores, "errores": errores})
            elif ruta == "/api/reiniciar":
                self._json({"ok": True})
                equipo.reiniciar()
            else:
                self._json({"error": "no existe"}, 404)

    srv = ThreadingHTTPServer(("127.0.0.1", puerto), H)
    print(f"instalador de NexOS en http://127.0.0.1:{puerto}{' (simulado)' if equipo.simulado else ''}", flush=True)
    srv.serve_forever()


def main() -> int:
    args = sys.argv[1:]
    puerto = int(args[args.index("--puerto") + 1]) if "--puerto" in args else 8770
    fuente = args[args.index("--fuente") + 1] if "--fuente" in args else os.path.join(AQUI, "fuente-de-prueba")
    ui = args[args.index("--ui") + 1] if "--ui" in args else os.path.join(AQUI, "ui")
    modelos = args[args.index("--modelos") + 1] if "--modelos" in args else ""
    if "--simular" in args:
        servir(puerto, EquipoSimulado(), fuente, ui)
        return 0
    if os.geteuid() != 0:
        print("El instalador corre como root (lo arranca la ISO).", file=sys.stderr)
        return 1
    servir(puerto, Equipo(), fuente, ui, modelos)
    return 0


if __name__ == "__main__":
    sys.exit(main())
