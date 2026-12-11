"""nexos-skills: enlaza las skills de NexOS de la imagen en ~/.agents/skills al aplicar el sistema.

Antes solo lo hacía nexos-eco-iniciar al iniciar sesión, y una generación nueva dejaba las skills nuevas afuera hasta
volver a entrar (equipo de prueba, 10-dic: el Local no encontró la skill documentos y fue por otro camino). Corre como
cada persona con sesión abierta (system.userActivationScripts). Mismas reglas que nexos-eco-iniciar:
  - una carpeta propia con el mismo nombre gana (es una skill personalizada) y no se toca;
  - un enlace que apunta a otro lado se rehace; uno que ya está bien se deja;
  - las que la persona apagó en Capacidades (capacidades.json, skillsApagadas) no se enlazan, y su enlace se saca;
  - la skill de un programa (la de Blender, las de Firefox) se enlaza solo si la app de ese programa está instalada;
    sin la app, su enlace se saca y queda en "Puede tener" (decisión del 10-dic). Quien ya tenía la app la sigue teniendo;
  - el enlace a una skill de la fábrica que ya no está (se quitó su paquete, como las Skills de Firefox) se saca: si no,
    queda roto en ~/.agents/skills (equipo de prueba, 10-dic).
"""
import json
import os
import sys

FABRICA = "/run/current-system/sw/share/nexos/skills"
CATALOGO = "/etc/nexos/capacidades.json"
BIN = "/run/current-system/sw/bin"


def apagadas(casa):
    try:
        with open(os.path.join(casa, ".local", "state", "nexos", "capacidades.json")) as f:
            return set(json.load(f).get("skillsApagadas", []))
    except (OSError, ValueError, AttributeError):
        return set()


def sin_su_programa(catalogo=CATALOGO, bin_dir=BIN):
    """Las skills de un programa cuya app no está instalada: las de NexOS (skills_nexos de la app) y las carpetas de las
    skills del catálogo de ese programa. La app está si su ejecutable está en el sistema."""
    try:
        with open(catalogo) as f:
            entradas = json.load(f).get("entradas", [])
    except (OSError, ValueError, AttributeError):
        return set()
    apps = {e.get("id"): e for e in entradas if isinstance(e, dict) and e.get("tipo") == "app"}
    fuera = set()
    for app in apps.values():
        binario = app.get("binario")
        if not binario or os.path.exists(os.path.join(bin_dir, binario)):
            continue
        fuera.update(app.get("skills_nexos") or [])
        for e in entradas:
            if isinstance(e, dict) and e.get("tipo") == "skill" and e.get("programa") == app.get("id"):
                fuera.update(e.get("carpetas") or [])
    return fuera


def enlazar(real, fabrica, fuera):
    """Devuelve (enlazadas, quitadas). No toca carpetas reales ni enlaces ajenos a la fábrica que no choquen."""
    hechas, sacadas = [], []
    if not os.path.isdir(fabrica):
        return hechas, sacadas
    os.makedirs(real, exist_ok=True)
    for n in sorted(os.listdir(real)):
        destino = os.path.join(real, n)
        if os.path.islink(destino) and os.readlink(destino).startswith(fabrica.rstrip("/") + "/") and not os.path.exists(destino):
            os.remove(destino)
            sacadas.append(n)
    for n in sorted(os.listdir(fabrica)):
        origen, destino = os.path.join(fabrica, n), os.path.join(real, n)
        if not os.path.isfile(os.path.join(origen, "SKILL.md")):
            continue
        if n in fuera:
            if os.path.islink(destino):
                os.remove(destino)
                sacadas.append(n)
            continue
        if os.path.islink(destino) and os.readlink(destino) != origen:
            os.remove(destino)
        if not os.path.lexists(destino):
            os.symlink(origen, destino)
            hechas.append(n)
    return hechas, sacadas


def main():
    casa = os.path.expanduser("~")
    try:
        fuera = apagadas(casa) | sin_su_programa(os.environ.get("NEXOS_CATALOGO", CATALOGO), os.environ.get("NEXOS_BIN", BIN))
        hechas, sacadas = enlazar(os.path.join(casa, ".agents", "skills"), os.environ.get("NEXOS_SKILLS_FABRICA", FABRICA), fuera)
    except OSError as e:
        print(f"nexos-skills: {e}", file=sys.stderr)
        return 0  # nunca frena la activación del sistema
    if hechas or sacadas:
        print(f"nexos-skills: enlazadas {', '.join(hechas) or 'ninguna'}; sacadas {', '.join(sacadas) or 'ninguna'}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
