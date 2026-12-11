"""nexos-snapshot: puntos de restauración del panel de NexOS (btrfs) y Deshacer.

Cada punto vive en /.snapshots/nexos/<id>/ con:
  home/       snapshot de solo lectura de @home
  apps.json   copia de la lista de apps del flake
  meta.json   id, fecha, generación de NixOS
Los snapshots manuales de la raíz de /.snapshots (por ejemplo *-instalada-*) no se tocan nunca.

Uso (como root, vía sudo):
  nexos-snapshot crear <id>
  nexos-snapshot restaurar <id> [--simular]
  nexos-snapshot listar
"""
import json
import os
import re
import shutil
import subprocess
import sys
import time

os.environ["PATH"] = "/run/wrappers/bin:/run/current-system/sw/bin:" + os.environ.get("PATH", "")
CONFIG = json.load(open("/etc/nexos/config.json"))
APPS = os.path.join(CONFIG["flake"], "apps.json")
BASE = "/.snapshots/nexos"
CONSERVAR = 30
# La memoria común (eco) vive fuera de la casa, en un subvolumen propio (systemd.tmpfiles "v"): el punto la guarda igual
# que a /home, así Deshacer también devuelve la memoria (ecosistema, criterio 16c).
ECO = "/var/lib/nexos/eco"


def es_subvolumen(ruta):
    return os.path.isdir(ruta) and subprocess.run(["btrfs", "subvolume", "show", ruta], capture_output=True).returncode == 0
ID_VALIDO = re.compile(r"^\d{8}-\d{6}(-[a-z0-9]{1,12})?$")

# No se restauran: sesiones de los motores, registro y datos del panel, cachés y estado vivo de la sesión.
EXCLUIR = [
    "/*/.claude/", "/*/.claude.json", "/*/.claude.json.*", "/*/.codex/", "/*/.gemini/",
    "/*/.local/state/nexos/", "/*/.local/share/nexos/", "/*/.cache/",
    "/*/.local/state/wireplumber/", "/*/.local/state/nix/", "/*/.nix-profile", "/*/.nix-defexpr/",
    "/*/.Xauthority", "/*/.ICEauthority", "/*/.xsession-errors*", "/*/.dbus/", "/*/.pki/",
    "/*/.local/share/recently-used.xbel", "/*/.local/share/gvfs-metadata/",
    "/*/.mozilla/", "/*/.config/chromium/", "/*/.config/pulse/", "/*/.config/xfce4/xfconf/",
    "/*/.bash_history", "/*/.python_history", "/*/.lesshst", "/*/.viminfo",
]


def salir(datos, rc=0):
    print("RESULTADO " + json.dumps(datos, ensure_ascii=False), flush=True)
    sys.exit(rc)


def generacion():
    m = re.search(r"system-(\d+)-link", os.readlink("/nix/var/nix/profiles/system"))
    return int(m.group(1)) if m else -1


def leer(ruta, defecto=None):
    try:
        with open(ruta) as f:
            return json.load(f)
    except (FileNotFoundError, json.JSONDecodeError):
        return defecto


def puntos():
    if not os.path.isdir(BASE):
        return []
    return sorted(d for d in os.listdir(BASE) if ID_VALIDO.match(d) and os.path.isdir(os.path.join(BASE, d)))


def borrar_punto(pid):
    d = os.path.join(BASE, pid)
    for sub in ("home", "eco"):
        if os.path.isdir(os.path.join(d, sub)):
            subprocess.run(["btrfs", "subvolume", "delete", os.path.join(d, sub)], capture_output=True)
    shutil.rmtree(d, ignore_errors=True)


def crear(pid):
    d = os.path.join(BASE, pid)
    if os.path.exists(d):
        salir({"ok": False, "error": f"el punto {pid} ya existe"}, 1)
    os.makedirs(d, mode=0o700)
    r = subprocess.run(["btrfs", "subvolume", "snapshot", "-r", "/home", os.path.join(d, "home")],
                       capture_output=True, text=True)
    if r.returncode != 0:
        shutil.rmtree(d, ignore_errors=True)
        salir({"ok": False, "error": r.stderr.strip()}, 1)
    if es_subvolumen(ECO):
        r = subprocess.run(["btrfs", "subvolume", "snapshot", "-r", ECO, os.path.join(d, "eco")], capture_output=True, text=True)
        if r.returncode != 0:
            borrar_punto(pid)
            salir({"ok": False, "error": "memoria: " + r.stderr.strip()}, 1)
    if os.path.exists(APPS):
        shutil.copy2(APPS, os.path.join(d, "apps.json"))
    else:
        with open(os.path.join(d, "apps.json"), "w") as f:
            f.write("[]\n")
    meta = {"id": pid, "fecha": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "generacion": generacion()}
    with open(os.path.join(d, "meta.json"), "w") as f:
        json.dump(meta, f)
    borrados = []
    lista = puntos()
    for viejo in lista[:-CONSERVAR] if len(lista) > CONSERVAR else []:
        borrar_punto(viejo)
        borrados.append(viejo)
    meta.update({"ok": True, "borrados": borrados})
    salir(meta)


def resumen_rsync(lineas):
    borrar, recuperar, cambiar = [], [], []
    for l in lineas:
        if l.startswith("*deleting"):
            ruta = l.split(None, 1)[1]
            if not ruta.endswith("/"):
                borrar.append(ruta)
        elif len(l) > 12 and l[1] in "fdL" and l[0] in "><ch.":
            ruta = l[12:].strip() if l[11] == " " else l.split(None, 1)[1]
            if l[2:11].startswith("+++"):
                if not ruta.endswith("/"):
                    recuperar.append(ruta)
            elif l[0] in "<>c" or "s" in l[2:5] or "t" in l[2:6]:
                if not ruta.endswith("/"):
                    cambiar.append(ruta)
    return borrar, recuperar, cambiar


def restaurar(pid, simular):
    d = os.path.join(BASE, pid)
    meta = leer(os.path.join(d, "meta.json"))
    if not meta or not os.path.isdir(os.path.join(d, "home")):
        salir({"ok": False, "error": f"no existe el punto {pid}"}, 1)

    # 1. Sistema: si la lista de apps cambió, volver a la configuración de antes.
    apps_antes = leer(os.path.join(d, "apps.json"), [])
    apps_ahora = leer(APPS, [])
    sistema = None
    if sorted(apps_antes) != sorted(apps_ahora):
        sistema = {"generacion": meta["generacion"], "apps_antes": apps_antes, "apps_ahora": apps_ahora}
        if not simular:
            print(f"Volviendo el sistema a la generación {meta['generacion']}...", flush=True)
            r = subprocess.run(["nexos-apply", "volver", str(meta["generacion"]), os.path.join(d, "apps.json")],
                               stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            print(r.stdout, flush=True)
            sistema["ok"] = r.returncode == 0
            if r.returncode != 0:
                salir({"ok": False, "error": "no se pudo volver el sistema", "sistema": sistema}, 1)

    # 2. Archivos: /home como estaba en el snapshot, sin tocar sesiones ni cachés.
    cmd = ["rsync", "-a", "--delete", "--numeric-ids", "--itemize-changes"]
    if simular:
        cmd.append("--dry-run")
    for e in EXCLUIR:
        cmd += ["--exclude", e]
    cmd += [os.path.join(d, "home") + "/", "/home/"]
    r = subprocess.run(cmd, capture_output=True, text=True)
    lineas = [l for l in r.stdout.splitlines() if l.strip()]
    borrar, recuperar, cambiar = resumen_rsync(lineas)
    # 3. La memoria común, si el punto la tiene (los puntos de antes del ecosistema no la traen).
    if os.path.isdir(os.path.join(d, "eco")) and os.path.isdir(ECO):
        cmd = ["rsync", "-a", "--delete", "--numeric-ids", "--itemize-changes", "--exclude", "*/registro/*.log"]
        if simular:
            cmd.append("--dry-run")
        cmd += [os.path.join(d, "eco") + "/", ECO + "/"]
        re_ = subprocess.run(cmd, capture_output=True, text=True)
        b, rc, c = resumen_rsync([l for l in re_.stdout.splitlines() if l.strip()])
        borrar += ["eco/" + x for x in b]
        recuperar += ["eco/" + x for x in rc]
        cambiar += ["eco/" + x for x in c]
        if re_.returncode not in (0, 24):
            r = re_
    datos = {
        "ok": r.returncode in (0, 24),
        "simulado": simular,
        "punto": pid,
        "fecha": meta.get("fecha"),
        "sistema": sistema,
        "archivos": {
            "borrar": len(borrar), "recuperar": len(recuperar), "restaurar": len(cambiar),
            "ejemplos_borrar": borrar[:15], "ejemplos_recuperar": recuperar[:15], "ejemplos_restaurar": cambiar[:15],
        },
    }
    if r.returncode not in (0, 24):
        datos["error"] = r.stderr.strip()[-1000:]
    salir(datos, 0 if datos["ok"] else 1)


def main():
    if os.geteuid() != 0:
        print("nexos-snapshot se corre con sudo")
        return 2
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    cmd = sys.argv[1]
    if cmd == "listar":
        salir([leer(os.path.join(BASE, p, "meta.json"), {"id": p}) for p in puntos()])
    if cmd in ("crear", "restaurar") and len(sys.argv) >= 3:
        pid = sys.argv[2]
        if not ID_VALIDO.match(pid):
            salir({"ok": False, "error": "id inválido"}, 2)
        if cmd == "crear":
            crear(pid)
        restaurar(pid, "--simular" in sys.argv[3:])
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main())
