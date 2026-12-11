"""nexos-eco-iniciar: arma la memoria común de NexOS la primera vez y la mantiene al día (docs/ecosistema-memoria-comun-spec.md,
secciones 3.1, 6 y 10b). Corre en cada inicio de sesión; lo que ya existe no se toca.

- La raíz de eco es /var/lib/nexos/eco/<usuario> (la crea systemd.tmpfiles en 700): fuera de la casa, porque el núcleo no
  abre agentes debajo de una carpeta con .claude (hallazgo S1) y en NexOS existe ~/.claude.
- La primera vez escribe config.json con los cuatro agentes de fábrica (Nexo coordina; investigador, programador y
  operador trabajan a pedido), las carpetas, las memorias vacías desde las plantillas del núcleo y el cerebro vacío.
  Nada personal: el nombre sale de la cuenta del usuario y el cerebro arranca con la plantilla.
- ~/Cerebro es un enlace a <raíz>/cerebro: es lo que la persona abre con un editor u Obsidian.
- Cada vez que cambia la versión del núcleo (otra generación de NixOS), vuelve a correr `generar` para los motores: las
  mismas reglas, skills y MCP "eco" en Claude, Codex y el local.

Uso: nexos-eco-iniciar [--raiz R] [--kit K] [--casa C]   (las opciones son para probarlo fuera de NexOS)
Registro: <raíz>/registro/nexos-iniciar.log
"""
import argparse
import json
import os
import pwd
import shutil
import sys
import time

KIT = os.environ.get("ECO_KIT", "/run/current-system/sw/share/eco-kit")

AGENTES = [
    {"nombre": "nexo", "rol": "coordinador", "canal": "ninguno", "nivel": "libre",
     "funcion": "Atiende los pedidos de la persona desde la isla de NexOS, resuelve lo que puede y reparte el resto"},
    {"nombre": "investigador", "rol": "area", "canal": "ninguno",
     "funcion": "Busca, lee y resume información cuando Nexo se lo pide"},
    {"nombre": "programador", "rol": "area", "canal": "ninguno",
     "funcion": "Escribe y corrige código y scripts cuando Nexo se lo pide"},
    {"nombre": "operador", "rol": "area", "canal": "ninguno",
     "funcion": "Cuida el sistema: NixOS, servicios, disco y respaldos, cuando Nexo se lo pide"},
]


def log(raiz, texto):
    try:
        os.makedirs(os.path.join(raiz, "registro"), exist_ok=True)
        with open(os.path.join(raiz, "registro", "nexos-iniciar.log"), "a") as f:
            f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + texto + "\n")
    except OSError:
        pass
    print(texto, file=sys.stderr)


def zona_horaria():
    try:
        destino = os.path.realpath("/etc/localtime")
        if "zoneinfo/" in destino:
            return destino.split("zoneinfo/", 1)[1]
    except OSError:
        pass
    return "UTC"


def nombre_visible():
    p = pwd.getpwuid(os.getuid())
    return (p.pw_gecos or "").split(",")[0].strip() or p.pw_name


def configuracion():
    nombre = nombre_visible()
    return {
        "esquema": 2,
        "empresa": {"nombre": f"NexOS de {nombre}", "slug": "nexos", "zona_horaria": zona_horaria(),
                    "franja_quieta": ["02:00", "05:00"]},
        "dueno": {"nombre": nombre, "telegram_id": 0},
        "coordinador": "nexo",
        "agentes": [dict(a) for a in AGENTES],
        "personas": [],
        "datos": [],
        "credenciales_en": "archivo",
        "avisos": {"canal": "ninguno"},
        "mcp_modo": "directo",
        # Sin sesiones vivas (núcleo, pedido 9): decir deja el mensaje en registro/cola/<para>/ y lo entrega el panel.
        "entrega": "cola",
    }


def escribir_si_falta(ruta, contenido):
    if not os.path.exists(ruta):
        os.makedirs(os.path.dirname(ruta), exist_ok=True)
        tmp = ruta + ".tmp"
        with open(tmp, "w") as f:
            f.write(contenido)
        os.replace(tmp, ruta)


def sin_su_programa(catalogo="/etc/nexos/capacidades.json", bin_dir="/run/current-system/sw/bin"):
    """Las skills de un programa cuya app no está instalada (la misma función que en nexos-skills)."""
    try:
        with open(catalogo) as f:
            entradas = json.load(f).get("entradas", [])
    except (OSError, ValueError, AttributeError):
        return set()
    fuera = set()
    for app in (e for e in entradas if isinstance(e, dict) and e.get("tipo") == "app"):
        binario = app.get("binario")
        if not binario or os.path.exists(os.path.join(bin_dir, binario)):
            continue
        fuera.update(app.get("skills_nexos") or [])
        for e in entradas:
            if isinstance(e, dict) and e.get("tipo") == "skill" and e.get("programa") == app.get("id"):
                fuera.update(e.get("carpetas") or [])
    return fuera


def skills(raiz, kit, casa):
    """Skills en un solo lugar (spec, sección 5; criterio 9): la carpeta común es ~/.agents/skills. ~/.claude/skills y
    ~/.codex/skills (las carpetas de usuario documentadas de Claude Code y Codex) son enlaces a ella.
    Una skill creada con un motor la ve otro sin copiar nada. Las de fábrica son enlaces de solo lectura a las
    plantillas del núcleo; si hay una del usuario con el mismo nombre, gana la del usuario."""
    real = os.path.join(casa, ".agents", "skills")
    os.makedirs(real, exist_ok=True)
    # Las que la persona apagó en Capacidades (control de apps, 14.4) no se vuelven a enlazar.
    try:
        with open(os.path.join(casa, ".local", "state", "nexos", "capacidades.json")) as f:
            apagadas = set(json.load(f).get("skillsApagadas", []))
    except (OSError, ValueError, AttributeError):
        apagadas = set()
    # La skill de un programa sin su app instalada no se enlaza (la de Blender sin Blender; decisión del 10-dic). La misma regla que
    # nexos-skills (sin_su_programa): el catálogo dice de qué programa es cada una.
    apagadas |= sin_su_programa()
    # Las del núcleo y las de NexOS (recetas del control total: panel.nix, skillsNexos).
    for fabrica in (os.path.join(kit, "plantillas", "skills"), "/run/current-system/sw/share/nexos/skills"):
        if not os.path.isdir(fabrica):
            continue
        for n in sorted(os.listdir(fabrica)):
            origen, destino = os.path.join(fabrica, n), os.path.join(real, n)
            if not os.path.isfile(os.path.join(origen, "SKILL.md")):
                continue
            if n in apagadas:
                if os.path.islink(destino):
                    os.remove(destino)
                continue
            if os.path.islink(destino) and os.readlink(destino) != origen:
                os.remove(destino)
            if not os.path.lexists(destino):
                os.symlink(origen, destino)
    for rel in (".claude/skills", ".codex/skills"):
        enlace = os.path.join(casa, rel)
        if os.path.islink(enlace):
            continue  # ya es un enlace (a la carpeta real, o uno que puso la persona: no se toca)
        if os.path.isdir(enlace):
            # Lo que la persona ya tenía pasa a la carpeta común; con un nombre repetido, no se toca nada.
            choques = [x for x in os.listdir(enlace) if os.path.lexists(os.path.join(real, x))]
            if choques:
                log(raiz, f"skills: {enlace} no se enlaza, tiene nombres que ya están en {real}: {', '.join(choques)}")
                continue
            for x in os.listdir(enlace):
                shutil.move(os.path.join(enlace, x), os.path.join(real, x))
            os.rmdir(enlace)
        os.makedirs(os.path.dirname(enlace), exist_ok=True)
        os.symlink(real, enlace)
        log(raiz, f"skills: {enlace} enlazado a {real}")


def armar(raiz, kit, casa):
    sys.path.insert(0, kit)
    from eco_kit.comun import config  # noqa: E402  (el núcleo, de la generación actual de NixOS)
    from eco_kit.comun import aislamiento  # noqa: E402
    from eco_kit.motores import base as motores  # noqa: E402

    ruta_cfg = os.path.join(raiz, "config.json")
    nuevo = not os.path.exists(ruta_cfg)
    if nuevo:
        d = configuracion()
        errores = config.validar(d)
        if errores:
            raise SystemExit("configuración inválida para el núcleo: " + "; ".join(errores))
        escribir_si_falta(ruta_cfg, json.dumps(d, indent=1, ensure_ascii=False) + "\n")
        log(raiz, f"config.json creada ({len(d['agentes'])} agentes)")
    d = json.load(open(ruta_cfg))
    if d.get("entrega") != "cola":  # raíces armadas antes del pedido 9 del núcleo
        d["entrega"] = "cola"
        if not config.validar(d):
            tmp = ruta_cfg + ".tmp"
            with open(tmp, "w") as f:
                f.write(json.dumps(d, indent=1, ensure_ascii=False) + "\n")
            os.replace(tmp, ruta_cfg)
            log(raiz, "config: entrega = cola (sin sesiones vivas)")
    cfg = config.Cfg(d, raiz)

    # El núcleo se niega a abrir agentes si encima de la raíz hay algo que el motor heredaría (.claude, AGENTS.md...).
    hallazgos = aislamiento.encontrar(raiz)
    if hallazgos:
        raise SystemExit("la raíz hereda configuración de: " + ", ".join(f"{c}/{h}" for c, h in hallazgos))

    from eco_kit.instalador import plan  # noqa: E402  (las carpetas que arma el instalador del kit)
    from eco_kit.comun import memoria  # noqa: E402
    for sub, modo in plan.CARPETAS:
        os.makedirs(cfg.r(*sub.split("/")) if sub else raiz, mode=modo, exist_ok=True)
    os.chmod(cfg.r("credenciales"), 0o700)
    enlace_kit = cfg.r("kit")
    if os.path.islink(enlace_kit) and os.readlink(enlace_kit) != kit:
        os.remove(enlace_kit)
    if not os.path.lexists(enlace_kit):
        os.symlink(kit, enlace_kit)
    pl = os.path.join(kit, "plantillas")
    for n in cfg.nombres():
        os.makedirs(cfg.memoria(n), exist_ok=True)
        for archivo in ("MEMORY.md", "handoff_latest.md"):
            escribir_si_falta(os.path.join(cfg.memoria(n), archivo), open(os.path.join(pl, "memoria", archivo)).read())
    escribir_si_falta(cfg.r("cerebro", "estado_vigente.md"), open(os.path.join(pl, "memoria", "estado_vigente.md")).read())
    for archivo in os.listdir(os.path.join(pl, "cerebro")):
        escribir_si_falta(cfg.r("cerebro", archivo), open(os.path.join(pl, "cerebro", archivo)).read())

    # ~/Cerebro: lo que la persona abre. Si ya hay una carpeta propia con ese nombre, no se toca.
    cerebro_casa = os.path.join(casa, "Cerebro")
    if not os.path.lexists(cerebro_casa):
        os.symlink(cfg.r("cerebro"), cerebro_casa)
        log(raiz, f"{cerebro_casa} enlazado a {cfg.r('cerebro')}")

    skills(raiz, kit, casa)

    # AUTORIZACION.md: sin ella el núcleo no aplica planes (crear o cambiar agentes). En la app la escribe la app cuando el
    # dueño aprueba el primer plan; en NexOS el ecosistema viene de fábrica con el sistema que la persona instaló (spec,
    # sección 10b), así que la escribe NexOS una vez, por ella. Se retira apagando nexos.eco.
    ruta_aut = cfg.r("AUTORIZACION.md")
    if not os.path.exists(ruta_aut):
        fd = os.open(ruta_aut, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write(f"# Autorización de instalación\n\nRegistrada el {time.strftime('%Y-%m-%d %H:%M')}.\n\n"
                    f"La escribe NexOS por la persona dueña de este equipo: el ecosistema de agentes viene de fábrica con NexOS y "
                    f"se instaló con el sistema. Alcance: el equipo de esta carpeta ({raiz}). Se retira apagando nexos.eco.\n")
        log(raiz, "AUTORIZACION.md escrita por NexOS")

    # Banco mínimo para medir el buscador (eco buscar --medir) sobre las notas de la plantilla; crece con el uso.
    escribir_si_falta(cfg.r("registro", "banco-buscador.json"), json.dumps([
        {"pregunta": "cómo está armado el cerebro y sus carpetas", "esperada": "LEEME.md"},
        {"pregunta": "plantilla para escribir una nota nueva", "esperada": "plantilla-nota.md"},
        {"pregunta": "estado de hoy de cada asunto en verde amarillo y rojo", "esperada": "estado_vigente.md"},
    ], ensure_ascii=False, indent=1) + "\n")

    # Respaldo en git local (memoria.iniciar: <raíz>/respaldo-git, árbol = la raíz con exclusiones). Lo mantiene
    # nexos-eco-mantener cada 30 minutos.
    if not os.path.exists(cfg.r("respaldo-git", "HEAD")):
        memoria.iniciar(cfg)
        log(raiz, "respaldo en git local iniciado")

    # generar para los cuatro motores cuando cambia el núcleo (o la primera vez).
    marca = cfg.r("registro", "generado-con")
    version = os.path.realpath(kit)
    previa = open(marca).read().strip() if os.path.exists(marca) else ""
    if nuevo or previa != version:
        escritos = 0
        for n in cfg.nombres():
            for motor, rutas in motores.generar_todos(cfg, n, kit=kit).items():
                escritos += len(rutas)
        with open(marca, "w") as f:
            f.write(version + "\n")
        log(raiz, f"generar: {escritos} archivos para {len(cfg.nombres())} agentes y {len(motores.generadores())} motores")
    return 0


def main():
    ap = argparse.ArgumentParser()
    usuario = pwd.getpwuid(os.getuid()).pw_name
    ap.add_argument("--raiz", default=f"/var/lib/nexos/eco/{usuario}")
    ap.add_argument("--kit", default=KIT)
    ap.add_argument("--casa", default=pwd.getpwuid(os.getuid()).pw_dir)
    a = ap.parse_args()
    if not os.path.isdir(a.raiz):
        print(f"no existe {a.raiz}: la crea systemd.tmpfiles al activar el sistema", file=sys.stderr)
        return 1
    if not os.path.isfile(os.path.join(a.kit, "eco.py")):
        print(f"no encuentro el núcleo en {a.kit}", file=sys.stderr)
        return 1
    try:
        return armar(os.path.realpath(a.raiz), os.path.realpath(a.kit) if not a.kit.startswith("/run/") else a.kit, a.casa)
    except SystemExit as e:
        log(a.raiz, f"FALLA: {e}")
        return 1


if __name__ == "__main__":
    sys.exit(main())
