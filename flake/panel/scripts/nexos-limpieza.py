"""Limpieza semanal de NixOS que respeta los puntos de Deshacer (auditoría del 9-dic, A1 y M1).

`nix.gc` con `--delete-older-than 14d` borra toda generación del sistema de más de 14 días, y Deshacer vuelve a una
generación por su número (nexos-apply volver): un punto de restauración viejo quedaba apuntando a una generación que ya
no existe. Esta limpieza hace lo mismo que esa opción, salvo con las generaciones que nombra algún punto de Deshacer
(/.snapshots/nexos/<id>/meta.json, campo "generacion"): esas se quedan mientras exista el punto (Deshacer guarda los
últimos 30).

Igual que nix-env con "14d": nunca borra la generación en uso ni la que estaba en uso hace 14 días (la más nueva de las
viejas). Los demás perfiles (/nix/var/nix/profiles y los de root) se limpian con la regla común. Después, nix-store --gc.

Uso (lo corre el servicio nexos-limpieza, como root):
  nexos-limpieza [--dias 14] [--simular]
"""
from __future__ import annotations

import glob
import json
import os
import re
import subprocess
import sys
import time

PERFILES = "/nix/var/nix/profiles"
SISTEMA = os.path.join(PERFILES, "system")
PUNTOS = "/.snapshots/nexos"
OTROS = ["/root/.local/state/nix/profiles"]


def protegidas(puntos: str = PUNTOS) -> set[int]:
    """Las generaciones que nombra algún punto de Deshacer."""
    res = set()
    for meta in glob.glob(os.path.join(puntos, "*", "meta.json")):
        try:
            with open(meta) as f:
                g = json.load(f).get("generacion")
        except (OSError, ValueError, AttributeError):
            continue
        if isinstance(g, int) and g > 0:
            res.add(g)
    return res


def generaciones(perfil: str) -> tuple[list[tuple[int, float]], int | None]:
    """(número, fecha) de cada generación del perfil, como las ve nix-env (la fecha es la del enlace), y la actual."""
    carpeta, nombre = os.path.split(perfil)
    patron = re.compile(rf"^{re.escape(nombre)}-(\d+)-link$")
    gens = []
    for e in os.listdir(carpeta):
        m = patron.match(e)
        if m:
            gens.append((int(m.group(1)), os.lstat(os.path.join(carpeta, e)).st_mtime))
    try:
        m = patron.match(os.path.basename(os.readlink(perfil)))
        actual = int(m.group(1)) if m else None
    except OSError:
        actual = None
    return sorted(gens), actual


def a_borrar(gens: list[tuple[int, float]], actual: int | None, guardar: set[int], ahora: float, dias: int) -> list[int]:
    """Las generaciones a borrar: la regla de nix-env "Nd" (de la más nueva a la más vieja, se conserva la primera más
    vieja que el corte, porque era la que estaba en uso en ese momento) menos la actual y las de Deshacer."""
    corte = ahora - dias * 86400
    res, puede = [], False
    for num, fecha in sorted(gens, key=lambda g: -g[0]):
        if puede:
            if num != actual and num not in guardar:
                res.append(num)
        elif fecha < corte:
            puede = True
    return sorted(res)


def otros_perfiles(raices: list[str], sistema: str = SISTEMA) -> list[str]:
    """Los perfiles (enlaces "X" que apuntan a "X-N-link") fuera del del sistema."""
    res = []
    for raiz in raices:
        if not os.path.isdir(raiz):
            continue
        for carpeta, subcarpetas, archivos in os.walk(raiz):
            for e in sorted(archivos + subcarpetas):
                ruta = os.path.join(carpeta, e)
                if ruta == sistema or not os.path.islink(ruta):
                    continue
                if re.fullmatch(rf"{re.escape(e)}-\d+-link", os.path.basename(os.readlink(ruta))):
                    res.append(ruta)
    return sorted(res)


def correr(cmd: list[str]) -> None:
    print("+ " + " ".join(cmd), flush=True)
    subprocess.run(cmd, check=False)


def limpiar(dias: int, simular: bool = False, ahora: float | None = None, perfiles: str = PERFILES, sistema: str = SISTEMA,
            puntos: str = PUNTOS, otros: list[str] | None = None, ejecutar=correr) -> list[list[str]]:
    ahora = time.time() if ahora is None else ahora
    guardar = protegidas(puntos)
    cmds = []
    if os.path.islink(sistema):
        gens, actual = generaciones(sistema)
        borrar = a_borrar(gens, actual, guardar, ahora, dias)
        conservadas = sorted(g for g, f in gens if g in guardar and f < ahora - dias * 86400)
        print(f"Sistema: {len(gens)} generaciones, en uso la {actual}; se borran {borrar or 'ninguna'}; "
              f"quedan por Deshacer {conservadas or 'ninguna'}.", flush=True)
        if borrar:
            cmds.append(["nix-env", "-p", sistema, "--delete-generations", *map(str, borrar)])
    for p in otros_perfiles([perfiles, *(OTROS if otros is None else otros)], sistema):
        cmds.append(["nix-env", "-p", p, "--delete-generations", f"{dias}d"])
    cmds.append(["nix-store", "--gc"])
    for c in cmds:
        if simular:
            print("(simulado) " + " ".join(c), flush=True)
        else:
            ejecutar(c)
    return cmds


def main() -> int:
    args = sys.argv[1:]
    dias = int(args[args.index("--dias") + 1]) if "--dias" in args else 14
    if dias < 1:
        print("--dias tiene que ser 1 o más.", file=sys.stderr)
        return 2
    limpiar(dias, simular="--simular" in args)
    return 0


if __name__ == "__main__":
    sys.exit(main())
