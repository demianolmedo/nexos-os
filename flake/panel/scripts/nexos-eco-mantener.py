"""nexos-eco-mantener: la memoria común se mantiene sola (docs/ecosistema-memoria-comun-spec.md, sección 10c).

Lo corren temporizadores de systemd de usuario, con la prioridad más baja y sin modelo. Si hay un pedido en curso en el
panel, no hace nada y lo deja para la próxima vuelta (criterio 24). Ninguna tarea borra una memoria ni una nota.

  nexos-eco-mantener respaldo   cada 30 min: respaldo en git local de memorias, cerebro y configuración, y guardia de
                                los índices (eco memoria guardia: repone desde el respaldo y avisa)
  nexos-eco-mantener diaria     tamaño del cerebro, del índice y del respaldo; avisa al pasar el tope
  nexos-eco-mantener semanal    revisión del cerebro (frontmatter, tags, enlaces rotos, huérfanas, textos con forma de
                                credencial), de los handoffs y publicación del estado vigente en cada agente
  nexos-eco-mantener informe    cada 15 días: medición del buscador (eco buscar --medir con el banco de la raíz) y
                                Sistema/Informe de memoria AAAA-MM-DD.md en el cerebro, con números reales
  nexos-eco-mantener indexar    cada hora, enchufado: índice por palabras al día y embeddings en tandas (eco buscar
                                --indexar; el núcleo no corre si existe registro/ocupado, que el panel pone en cada pedido)

Avisos: una línea en la isla, una sola vez por problema (registro/avisos-mantenimiento.json). Registro en
<raíz>/registro/mantenimiento.log, sin textos de las notas.
"""
import json
import os
import pwd
import subprocess
import sys
import time
import urllib.request

USUARIO = pwd.getpwuid(os.getuid()).pw_name
RAIZ = os.environ.get("ECO_RAIZ", f"/var/lib/nexos/eco/{USUARIO}")
ECO = os.environ.get("NEXOS_ECO_BIN", "/run/current-system/sw/bin/eco")
RUNTIME = os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
TOPE_MB = 2048
try:
    PUERTO = json.load(open("/etc/nexos/config.json")).get("puerto", 8765)
except (OSError, ValueError):
    PUERTO = 8765


def r(*partes):
    return os.path.join(RAIZ, *partes)


def log(texto):
    os.makedirs(r("registro"), exist_ok=True)
    with open(r("registro", "mantenimiento.log"), "a") as f:
        f.write(time.strftime("%Y-%m-%d %H:%M:%S ") + texto + "\n")


def panel(ruta, datos=None):
    try:
        token = open(os.path.join(RUNTIME, "nexos", "token")).read().strip()
        req = urllib.request.Request(f"http://127.0.0.1:{PUERTO}{ruta}", data=None if datos is None else json.dumps(datos).encode(),
                                     headers={"X-Nexos-Token": token, "Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=5) as resp:
            return json.load(resp)
    except Exception:  # noqa: BLE001 - sin panel (sesión cerrada) se sigue igual
        return None


def ocupado():
    e = panel("/api/estado")
    return bool(e and e.get("actual"))


def avisar_una_vez(clave, texto):
    ruta = r("registro", "avisos-mantenimiento.json")
    try:
        vistos = json.load(open(ruta))
    except (OSError, ValueError):
        vistos = {}
    if clave in vistos:
        return
    vistos[clave] = time.strftime("%Y-%m-%d %H:%M")
    with open(ruta + ".tmp", "w") as f:
        json.dump(vistos, f)
    os.replace(ruta + ".tmp", ruta)
    panel("/api/interno/aviso", {"texto": texto})
    log(f"aviso: {clave}")


def resuelto(clave):
    ruta = r("registro", "avisos-mantenimiento.json")
    try:
        vistos = json.load(open(ruta))
        if vistos.pop(clave, None):
            with open(ruta, "w") as f:
                json.dump(vistos, f)
    except (OSError, ValueError):
        pass


def eco(*args, tope=600):
    env = {**os.environ, "ECO_RAIZ": RAIZ, "ECO_SIN_NOTIFICACIONES": "1", "PYTHONDONTWRITEBYTECODE": "1"}
    try:
        p = subprocess.run([ECO, *args], capture_output=True, text=True, timeout=tope, env=env)
        return p.returncode, (p.stdout + p.stderr).strip()
    except (OSError, subprocess.TimeoutExpired) as e:
        return 1, str(e)


def tamano_mb(ruta):
    total = 0
    for base, _, archivos in os.walk(ruta):
        for a in archivos:
            try:
                total += os.lstat(os.path.join(base, a)).st_size
            except OSError:
                pass
    return total / 1048576


def contar():
    memorias = 0
    for base, _, archivos in os.walk(RAIZ):
        if os.sep + "memory" in base or os.sep + "memoria" in base:
            memorias += sum(1 for a in archivos if a.endswith(".md") and a not in ("MEMORY.md", "handoff_latest.md"))
    notas = sum(sum(1 for a in fs if a.endswith(".md")) for b, _, fs in os.walk(r("cerebro")) if "/Sistema" not in b)
    return {"memorias": memorias, "notas": notas}


def respaldo():
    codigo, salida = eco("memoria", "guardia")
    if codigo == 0:
        resuelto("respaldo")
        log("respaldo: bien")
    else:
        avisar_una_vez("respaldo", "La memoria no se pudo respaldar. El detalle está en el registro de mantenimiento.")
        log(f"respaldo: falla {codigo}: {salida[-300:]}")
    return 0


def diaria():
    medidas = {"cerebro": tamano_mb(r("cerebro")), "respaldo": tamano_mb(r("respaldo-git")),
               "indice": sum(os.path.getsize(r("registro", f)) for f in os.listdir(r("registro")) if f.startswith("busqueda"))
               / 1048576 if os.path.isdir(r("registro")) else 0}
    total = sum(medidas.values())
    log("disco: " + ", ".join(f"{k} {v:.1f} MB" for k, v in medidas.items()))
    if total > TOPE_MB:
        avisar_una_vez("disco", f"La memoria ocupa {total:.0f} MB, más de lo previsto ({TOPE_MB} MB).")
    else:
        resuelto("disco")
    return 0


def semanal():
    partes = []
    for args in (("cerebro", "revisar"), ("handoff", "revisar"), ("estado", "publicar"), ("cerebro", "duplicados")):
        codigo, salida = eco(*args)
        partes.append({"orden": " ".join(args), "codigo": codigo, "resumen": salida.splitlines()[:12]})
        log(f"semanal: eco {' '.join(args)} -> {codigo}")
    with open(r("registro", "semanal.json"), "w") as f:
        json.dump({"fecha": time.strftime("%Y-%m-%d %H:%M"), "partes": partes}, f, ensure_ascii=False, indent=1)
    return 0


def enchufado():
    base = "/sys/class/power_supply"
    try:
        tipos = [(d, open(os.path.join(base, d, "type")).read().strip()) for d in os.listdir(base)]
        redes = [d for d, t in tipos if t == "Mains"]
        return not redes or any(open(os.path.join(base, d, "online")).read().strip() == "1" for d in redes)
    except OSError:
        return True


def indexar():
    if not enchufado():
        log("indexar: con batería; queda para cuando esté enchufado")
        return 0
    codigo, salida = eco("buscar", "--indexar", tope=3600)
    log(f"indexar -> {codigo}: {salida.splitlines()[-1][:160] if salida else ''}")
    return 0


def medir():
    banco = r("registro", "banco-buscador.json")
    if not os.path.exists(banco):
        return None
    codigo, salida = eco("buscar", "--medir", banco, "--json")
    log(f"medir -> {codigo}")
    if codigo != 0:
        return None
    try:
        return json.loads(salida)
    except ValueError:
        return None


def informe():
    medicion = medir()
    ahora = contar()
    ruta_prev = r("registro", "informe.json")
    try:
        prev = json.load(open(ruta_prev))
    except (OSError, ValueError):
        prev = {}
    try:
        semanal_ = json.load(open(r("registro", "semanal.json")))
    except (OSError, ValueError):
        semanal_ = {}
    fallas = []
    try:
        desde = time.time() - 15 * 86400
        for l in open(r("registro", "mantenimiento.log")):
            try:
                t = time.mktime(time.strptime(l[:19], "%Y-%m-%d %H:%M:%S"))
            except ValueError:
                continue
            if t >= desde and "falla" in l:
                fallas.append(l[:19] + " " + l[20:].strip()[:160])
    except OSError:
        pass
    _, ultimo = subprocess.getstatusoutput(f"GIT_DIR={r('respaldo-git')} git log -1 --format=%cd --date=format:'%Y-%m-%d %H:%M' 2>/dev/null")
    fecha = time.strftime("%Y-%m-%d")
    lineas = [
        "---", f"title: Informe de memoria {fecha}", f"date: {fecha}", "tags: [sistema]", "type: reference",
        "summary: Estado de la memoria común en los últimos 15 días (lo escribe solo NexOS).", "---", "",
        f"# Informe de memoria {fecha}", "",
        "## Cuánto hay",
        f"- Memorias de los agentes: {ahora['memorias']}" + (f" ({ahora['memorias'] - prev['memorias']:+d} desde el informe anterior)" if "memorias" in prev else ""),
        f"- Notas del cerebro: {ahora['notas']}" + (f" ({ahora['notas'] - prev['notas']:+d})" if "notas" in prev else ""),
        f"- Último respaldo en git local: {ultimo.strip() or 'ninguno todavía'}", "",
        "## Revisión de la semana" + (f" ({semanal_.get('fecha')})" if semanal_ else ""),
    ]
    for p in semanal_.get("partes", []):
        lineas.append(f"- `eco {p['orden']}`: " + ("bien" if p["codigo"] == 0 else f"código {p['codigo']}"))
        lineas += [f"  - {x}" for x in p["resumen"][:6]]
    if not semanal_:
        lineas.append("- Todavía no corrió la revisión semanal.")
    lineas += ["", "## Acierto del buscador (banco de la raíz)"]
    if medicion:
        lineas.append("- " + json.dumps(medicion, ensure_ascii=False)[:600])
        try:
            previas = [json.loads(l) for l in open(r("registro", "medicion-buscador.jsonl")) if l.strip()]
        except (OSError, ValueError):
            previas = []
        if len(previas) >= 2:
            def top1(x):  # {"modos": {"palabras": {"primero": 0.667, "en_5": 1.0, "mrr": 0.833}}}
                try:
                    return float(x["modos"]["palabras"]["primero"])
                except (KeyError, TypeError, ValueError):
                    return 0.0
            antes, hoy = top1(previas[-2]), top1(previas[-1])
            if antes - hoy >= 0.10:
                avisar_una_vez(f"buscador-{fecha}", f"El buscador acierta menos que hace 15 días ({hoy:.0%} contra {antes:.0%}).")
    else:
        lineas.append("- No se pudo medir (sin banco o falló la medición).")
    lineas += ["", "## Lo que falló en estos 15 días"] + ([f"- {x}" for x in fallas[-20:]] or ["- Nada."])
    lineas += ["", "Nada se borró solo: lo que se reemplaza se marca como superado. Lo que haya que fusionar lo decide una persona."]
    os.makedirs(r("cerebro", "Sistema"), exist_ok=True)
    with open(r("cerebro", "Sistema", f"Informe de memoria {fecha}.md"), "w") as f:
        f.write("\n".join(lineas) + "\n")
    with open(ruta_prev, "w") as f:
        json.dump({**ahora, "fecha": fecha}, f)
    log(f"informe: Sistema/Informe de memoria {fecha}.md")
    return 0


def main():
    tareas = {"respaldo": respaldo, "diaria": diaria, "semanal": semanal, "informe": informe, "indexar": indexar}
    if len(sys.argv) != 2 or sys.argv[1] not in tareas:
        print(__doc__)
        return 2
    if not os.path.exists(r("config.json")):
        return 0  # la memoria común todavía no está armada
    if sys.argv[1] in ("respaldo", "indexar"):
        if ocupado():  # vuelve a correr en 30 minutos
            log("respaldo: hay un pedido en curso; queda para la próxima vuelta")
            return 0
    else:
        for _ in range(180):  # las tareas espaciadas esperan a que el panel quede libre (hasta 3 horas)
            if not ocupado():
                break
            time.sleep(60)
        else:
            log(f"{sys.argv[1]}: el panel estuvo ocupado 3 horas; queda para la próxima vuelta")
            return 0
    return tareas[sys.argv[1]]()


if __name__ == "__main__":
    sys.exit(main())
