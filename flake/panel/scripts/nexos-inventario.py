"""nexos-inventario: inventario simple de lo instalado en NexOS.

Escribe ~/.local/share/nexos/inventario.md (lo leen los agentes; lo citan las instrucciones)
e inventario.json (lo usa el panel para abrir apps por nombre).
Se regenera solo: al arrancar el panel, después de cada pedido y cuando el vigía (nexos-vigia) ve un cambio (algo
instalado o quitado, una generación nueva del sistema, un servicio caído). Un timer de usuario cada hora queda de respaldo.
"""
import configparser
import glob
import json
import os
import shutil
import subprocess
import time

os.environ["PATH"] = "/run/wrappers/bin:/run/current-system/sw/bin:" + os.environ.get("PATH", "")
HOME = os.path.expanduser("~")
DESTINO = os.path.join(HOME, ".local/share/nexos")
CONFIG = json.load(open("/etc/nexos/config.json"))

COMANDOS = [
    "wmctrl", "xdotool", "scrot", "xprop", "xclip", "xdg-open", "gtk-launch", "notify-send", "wpctl", "pamixer",
    "xfconf-query", "systemctl", "journalctl", "nix", "nixos-rebuild", "nexos-apply", "git", "gh", "curl", "jq",
    "rg", "python3", "node", "ffmpeg", "whisper-cli", "piper", "espeak-ng", "claude", "codex", "ollama",
    "chromium", "firefox", "thunar", "mousepad", "xfce4-terminal", "gnome-calculator", "btrfs", "rsync",
]


def sh(*cmd, timeout=15):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return r.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        return ""


def dirs_apps():
    datos = os.environ.get("XDG_DATA_DIRS", "").split(":") + [
        os.path.join(HOME, ".local/share"), os.path.join(HOME, ".nix-profile/share"),
        f"/etc/profiles/per-user/{os.environ.get('USER', CONFIG['usuario'])}/share", "/run/current-system/sw/share"]
    vistos, res = set(), []
    for d in datos:
        if not d:
            continue
        a = os.path.realpath(os.path.join(d, "applications"))
        if a not in vistos and os.path.isdir(a):
            vistos.add(a)
            res.append(a)
    return res


def apps():
    vistas = {}
    for d in dirs_apps():
        for f in sorted(glob.glob(os.path.join(d, "*.desktop"))):
            ident = os.path.basename(f)[:-8]
            if ident in vistas:
                continue
            cp = configparser.RawConfigParser(strict=False, interpolation=None)
            cp.optionxform = str
            try:
                cp.read(f, encoding="utf-8")
                e = cp["Desktop Entry"]
            except (configparser.Error, KeyError, UnicodeDecodeError):
                continue
            if e.get("Type", "Application") != "Application":
                continue
            if e.get("NoDisplay", "false").lower() == "true" or e.get("Hidden", "false").lower() == "true":
                continue
            vistas[ident] = {
                "id": ident,
                "nombre": e.get("Name", ident),
                "nombre_es": e.get("Name[es]", ""),
                "generico": e.get("GenericName[es]", "") or e.get("GenericName", ""),
                "comentario": e.get("Comment[es]", "") or e.get("Comment", ""),
                "claves": ";".join(filter(None, [e.get("Keywords", ""), e.get("Keywords[es]", "")])),
                "exec": e.get("Exec", ""),
                "categorias": e.get("Categories", ""),
            }
    return sorted(vistas.values(), key=lambda a: a["nombre"].lower())


def servicios(usuario):
    base = ["systemctl"] + (["--user"] if usuario else [])
    salida = sh(*base, "list-units", "--type=service", "--state=running", "--no-legend", "--plain")
    return [l.split()[0] for l in salida.splitlines() if l.strip()]


def main():
    os.makedirs(DESTINO, exist_ok=True)
    lista = apps()
    apps_panel = []
    try:
        apps_panel = json.load(open(os.path.join(CONFIG["flake"], "apps.json")))
    except (OSError, json.JSONDecodeError):
        pass
    usuario_dirs = {k: sh("xdg-user-dir", k) for k in ("DESKTOP", "DOCUMENTS", "DOWNLOAD", "PICTURES", "MUSIC", "VIDEOS")}
    comandos = [c for c in COMANDOS if shutil.which(c)]
    pantalla = sh("xdotool", "getdisplaygeometry")
    fallidos = sh("systemctl", "--failed", "--no-legend", "--plain")
    # Los servicios de NexOS son de usuario: sin --user no aparecían nunca (spec de la conciencia de la máquina, 1.5.2).
    fallidos_usuario = sh("systemctl", "--user", "--failed", "--no-legend", "--plain")
    datos = {
        "generado": time.strftime("%Y-%m-%d %H:%M:%S"),
        "equipo": {
            "host": sh("hostname"),
            "nixos": sh("nixos-version"),
            "cpu": sh("sh", "-c", "grep -m1 'model name' /proc/cpuinfo | cut -d: -f2").strip(),
            "nucleos": os.cpu_count(),
            "memoria": sh("sh", "-c", "free -h | awk '/Mem:/{print $2\" total, \"$7\" libre\"}'"),
            "disco": sh("sh", "-c", "df -h / | awk 'NR==2{print $2\" total, \"$4\" libre (\"$5\" usado)\"}'"),
            "pantalla": pantalla,
            "generacion": sh("sh", "-c", "readlink /nix/var/nix/profiles/system | grep -o '[0-9]*'"),
        },
        "carpetas": usuario_dirs,
        "apps": lista,
        "apps_panel": apps_panel,
        "servicios_sistema": servicios(False),
        "servicios_usuario": servicios(True),
        "fallidos": [l.split()[0] for l in fallidos.splitlines() if l.strip()],
        "fallidos_usuario": [l.split()[0] for l in fallidos_usuario.splitlines() if l.strip()],
        "comandos": comandos,
    }
    with open(os.path.join(DESTINO, "inventario.json.tmp"), "w") as f:
        json.dump(datos, f, ensure_ascii=False, indent=1)
    os.replace(os.path.join(DESTINO, "inventario.json.tmp"), os.path.join(DESTINO, "inventario.json"))

    eq = datos["equipo"]
    md = [f"# Inventario de NexOS (generado {datos['generado']}; se regenera solo)", "",
          "## Equipo",
          f"- {eq['host']}, NixOS {eq['nixos']}, generación {eq['generacion']}",
          f"- CPU: {eq['cpu']} ({eq['nucleos']} núcleos). Memoria: {eq['memoria']}. Disco /: {eq['disco']}",
          f"- Pantalla: {pantalla or 'sin datos'} (DISPLAY=:0)", "",
          "## Carpetas del usuario"]
    md += [f"- {k}: {v}" for k, v in usuario_dirs.items() if v]
    md += ["", f"## Apps con ventana ({len(lista)}). Abrir: `gtk-launch <id>`"]
    for a in lista:
        extra = " / ".join(x for x in (a["nombre_es"], a["generico"]) if x and x != a["nombre"])
        md.append(f"- `{a['id']}`: {a['nombre']}" + (f" ({extra})" if extra else ""))
    md += ["", "## Instaladas por el panel (apps.json, se cambian con nexos-apply)",
           ", ".join(apps_panel) or "ninguna", "",
           "## Servicios del sistema en marcha", ", ".join(datos["servicios_sistema"]) or "ninguno", "",
           "## Servicios del usuario en marcha", ", ".join(datos["servicios_usuario"]) or "ninguno", "",
           "## Servicios fallidos del sistema", ", ".join(datos["fallidos"]) or "ninguno", "",
           "## Servicios fallidos del usuario (los de NexOS son de usuario)", ", ".join(datos["fallidos_usuario"]) or "ninguno", "",
           "## Comandos disponibles", " ".join(comandos), ""]
    with open(os.path.join(DESTINO, "inventario.md.tmp"), "w") as f:
        f.write("\n".join(md))
    os.replace(os.path.join(DESTINO, "inventario.md.tmp"), os.path.join(DESTINO, "inventario.md"))
    print(f"inventario: {len(lista)} apps, {len(comandos)} comandos -> {DESTINO}/inventario.md")


if __name__ == "__main__":
    main()
