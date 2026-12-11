"""nexos-flake-sistema: el flake del sistema es del administrador (auditoría del 9-dic, C2).

Corre con root en cada arranque y en cada activación (nexos-flake-sistema.service):
- Si falta la carpeta (por ejemplo, un equipo que hasta ahora construía desde la casa de la persona), la arma con el código
  fuente de la generación aplicada (`--fuente`, una ruta de la tienda de Nix: exactamente lo que se construyó). Queda como
  repo de git, rama main, con un primer commit. En una instalación nueva la escribe el instalador y esto no hace nada.
- Siempre deja todo de root y sin escritura para nadie más (también .git: un gancho ahí correría como root).
Así nexos-apply, que corre con root y sin clave, solo construye lo que el administrador puso.

  nexos-flake-sistema [--fuente <ruta>] [--flake /etc/nexos/flake]
"""
import argparse
import json
import os
import shutil
import stat
import subprocess
import sys
import time


def decir(texto):
    print(texto, flush=True)


def sembrar(flake, fuente):
    tmp = flake + ".nuevo"
    shutil.rmtree(tmp, ignore_errors=True)
    shutil.copytree(fuente, tmp, symlinks=True)
    for base, dirs, archivos in os.walk(tmp):
        for x in [base] + [os.path.join(base, n) for n in dirs + archivos]:
            if not os.path.islink(x):
                m = os.lstat(x).st_mode
                os.chmod(x, 0o755 if stat.S_ISDIR(m) or m & 0o111 else 0o644)
    git = ["git", "-C", tmp, "-c", "user.name=NexOS", "-c", "user.email=nexos@localhost", "-c", "core.hooksPath=/dev/null"]
    subprocess.run(git + ["init", "-q", "-b", "main"], check=True)
    subprocess.run(git + ["add", "-A"], check=True)
    subprocess.run(git + ["commit", "-q", "-m", f"NexOS: el flake del sistema pasa a {flake} (desde {fuente}, {time.strftime('%Y-%m-%d %H:%M')})"],
                   check=True)
    os.rename(tmp, flake)
    decir(f"flake del sistema armado en {flake} desde {fuente}")


def solo_root(flake):
    """chown root:root y sin escritura para el grupo y otros. Devuelve cuántas cosas cambió."""
    n = 0
    for base, dirs, archivos in os.walk(flake):
        for x in [base] + [os.path.join(base, d) for d in dirs + archivos]:
            st = os.lstat(x)
            if st.st_uid != 0 or st.st_gid != 0:
                os.lchown(x, 0, 0)
                n += 1
            if not stat.S_ISLNK(st.st_mode) and st.st_mode & 0o022:
                os.chmod(x, st.st_mode & ~0o022 & 0o7777)
                n += 1
    return n


def main(argv):
    ap = argparse.ArgumentParser()
    ap.add_argument("--fuente", default="")
    ap.add_argument("--flake", default=None)
    a = ap.parse_args(argv)
    if os.geteuid() != 0:
        decir("nexos-flake-sistema se corre con root (lo hace nexos-flake-sistema.service)")
        return 2
    flake = a.flake or json.load(open("/etc/nexos/config.json"))["flake"]
    os.makedirs(os.path.dirname(flake), exist_ok=True)
    if not os.path.isdir(flake):
        if not (a.fuente and os.path.isfile(os.path.join(a.fuente, "flake.nix"))):
            decir(f"falta {flake} y no hay fuente para armarlo: instalar apps no va a andar hasta que esté")
            return 0
        sembrar(flake, a.fuente)
    n = solo_root(flake)
    if n:
        decir(f"{flake}: {n} dueños o permisos corregidos (solo root escribe)")
    return 0


if __name__ == "__main__":
    os.umask(0o022)
    sys.exit(main(sys.argv[1:]))
