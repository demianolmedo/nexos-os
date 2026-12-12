"""banco_modelos: las pruebas de elegir el modelo que necesitan el equipo (docs/elegir-modelo-spec.md, criterios 1 a 23).

Corre EN el equipo de prueba, con la rama aplicada y el panel andando. Habla con el panel por su API local (el token
de $XDG_RUNTIME_DIR/nexos/token; con la rama frenos, lo de la persona va con la clave de la ventana del modo de prueba,
ver clave_prueba.py), mira los procesos con ps y el registro con journalctl. Cada subcomando deja el
motor y los modelos elegidos como estaban y termina con una línea "PASA" o "FALLA" con lo medido.

  B=~/nexos/flake/panel/pruebas/banco_modelos.py

Sin gasto (solo este equipo):
  python3 $B instalados                           criterio 9: la lista coincide con `ollama list`, con "Solo conversa"
  python3 $B bajar                                criterio 10: baja qwen3.5:2b-q4_K_M (1,9 GB de datos) y cancela otra a la mitad
  python3 $B no-entra [--modelo qwen3.5:27b]      criterio 11: aviso antes de bajar y la cuenta contra `ollama ps`
  python3 $B cambiar-local [--modelo M]           criterio 12: preparando, un solo modelo cargado, primer pedido rápido
  python3 $B borrar [--modelo M]                  criterio 13: el que está en uso no se borra; otro sí, y libera espacio
  python3 $B servidor-ollama --url http://OTRO:11434   criterio 14: otro equipo con Ollama (las herramientas corren acá)
  python3 $B servidor-openai                      criterios 15, 16, 19 y 20: un /v1 de prueba con clave (Ollama de este
                                                  equipo detrás de un intermediario con clave), Probar con la clave mal,
                                                  la clave en ningún lado, la tarjeta una vez y el registro
  python3 $B sobrevive --preparar  /  (reiniciar con inicio automático)  /  python3 $B sobrevive --comprobar   criterio 17
  python3 $B conexion                             criterio 18: http público rechazado, http local con aviso, certificado malo
  python3 $B lista-vieja                          criterio 21: la lista corrida 91 días se avisa una vez (reinicia el panel)
  python3 $B banco-local [--bajar]                criterio 22: tabla de los candidatos (herramientas de 20, velocidad, memoria)
  python3 $B teclado                              criterios 8 y 23: los pasos para mirar la etiqueta y el teclado (a mano)

Con la suscripción (un pedido corto cada uno, "Responde solo: listo"):
  python3 $B fabrica                              criterio 1: Predeterminado, sin --model ni -m en ps; el Local en qwen3.5:4b
  python3 $B claude                               criterio 2: sonnet y haiku (opus va con --gasto-ok, al final)
  python3 $B codex [--modelo gpt-6.2-sol]         criterio 4: -m en ps, y "Otro…" inventado da el error y ofrece Predeterminado
  python3 $B charla                               criterio 6: Claude y Codex recuerdan un dato al cambiar de modelo
  python3 $B recuerda                             criterio 7: Claude en Sonnet sobrevive a cambiar de motor y a reiniciar el panel
  python3 $B fable                                criterio 3: la confirmación y "No" (sin pedido). El respaldo: prueba automática

AL FINAL, con gasto aparte del plan o modelos caros (un pedido corto cada uno, solo con --gasto-ok):
  python3 $B claude --gasto-ok                    criterio 2 con opus
  python3 $B fable --gasto-ok                     criterio 3: "Sí" y un pedido con Fable

Todo lo que se escribe es del banco y se borra al terminar; la clave de prueba vive solo en la memoria de este proceso.
"""
from __future__ import annotations

import argparse
import hashlib
import http.server
import json
import os
import re
import secrets
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request

HOME = os.path.expanduser("~")
RUNTIME = os.environ.setdefault("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
os.environ.setdefault("DBUS_SESSION_BUS_ADDRESS", f"unix:path={RUNTIME}/bus")
os.environ["PATH"] = "/run/wrappers/bin:/run/current-system/sw/bin:" + os.environ.get("PATH", "")
TOKEN = os.path.join(RUNTIME, "nexos", "token")
PUERTO = 8765
OLLAMA = "http://127.0.0.1:11434"
ESTADO = os.path.join(HOME, ".local", "state", "nexos")
BANCO = os.path.join(ESTADO, "banco-modelos")          # solo datos del banco, nunca la clave
PEDIDO_CORTO = "Responde solo con la palabra: listo."


def _cargar_claves():
    """clave_prueba.py, al lado de este archivo (sirve también con python3 -I)."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("clave_prueba", os.path.join(os.path.dirname(os.path.abspath(__file__)), "clave_prueba.py"))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m.Claves(PUERTO, TOKEN, RUNTIME)


# Con frenos, lo de la persona (elegir modelo o motor, bajar, servidores, prender la escucha) va con la clave de la
# ventana del modo de prueba (clave_prueba.py); sin frenos, todo con la del archivo.
CLAVES = _cargar_claves()


# ---------- utilidades ----------

def nota(t: str):
    print(time.strftime("%H:%M:%S") + "  " + t, flush=True)


def veredicto(criterio: str, ok: bool, detalle: str) -> int:
    print(f"\n{'PASA' if ok else 'FALLA'}  criterio {criterio}: {detalle}", flush=True)
    return 0 if ok else 1


def sh(*cmd, tope=60, entrada: str | None = None) -> str:
    try:
        return subprocess.run(list(cmd), capture_output=True, text=True, timeout=tope, input=entrada).stdout
    except (OSError, subprocess.SubprocessError):
        return ""


def api(ruta: str, cuerpo: dict | None = None, metodo: str | None = None, tope: float = 120) -> dict:
    try:
        return CLAVES.pedir(ruta, cuerpo, metodo, tope)[1]
    except (urllib.error.URLError, OSError) as e:
        # El panel reiniciándose (criterios 7, 17 y 21) o caído: se responde como un error, sin cortar el banco.
        return {"error": f"sin conexión con el panel: {getattr(e, 'reason', e)}"}


def esperar(cond, tope: float, paso: float = 0.5):
    t0 = time.time()
    while time.time() - t0 < tope:
        v = cond()
        if v:
            return v, time.time() - t0
        time.sleep(paso)
    return None, tope


def modelos() -> dict:
    return api("/api/modelos")


def motor_de(d: dict, motor: str) -> dict:
    return next((m for m in d.get("motores", []) if m["motor"] == motor), {})


class Recordar:
    """Anota el motor y los modelos elegidos, y los devuelve al salir (también si la prueba falla)."""

    def __enter__(self):
        self.motor = api("/api/motores").get("elegido", "local")
        self.modelos = {m["motor"]: m["elegido"] for m in modelos().get("motores", [])}
        return self

    def __exit__(self, *_):
        for m, v in self.modelos.items():
            if m.startswith("srv-"):
                continue
            api("/api/modelo", {"motor": m, "modelo": v, "confirmado": True})
        api("/api/motor", {"motor": self.motor})


def pedido(texto: str, motor: str, tope: float = 300, ps: str | None = None) -> tuple[dict, list[str]]:
    """Manda un pedido a un motor y espera que termine. Con `ps`, anota los procesos que lo atienden (para ver los
    argumentos: --model, -m)."""
    r = api("/api/pedido", {"texto": texto, "motor": motor})
    pid = r.get("id", "")
    vistos: list[str] = []
    t0 = time.time()
    while time.time() - t0 < tope:
        if ps:
            # -ww y la línea entera: el --model de Claude va después de --mcp-config (un JSON largo).
            for linea in sh("ps", "-ww", "-eo", "args", tope=5).splitlines():
                if re.search(ps, linea) and linea not in vistos:
                    vistos.append(linea)
        p = api(f"/api/pedido?id={pid}")
        if p.get("estado") in ("hecho", "error", "parado"):
            return p, vistos
        time.sleep(0.2 if ps else 1.0)
    api("/api/parar", {})
    return api(f"/api/pedido?id={pid}"), vistos


PS = {"claude": r"(^|/)claude .*-p ", "codex": r"(^|/)codex .*exec"}


def args_modelo(lineas: list[str]) -> list[str]:
    """Lo que se pasó como modelo en los procesos vistos (--model X o -m X)."""
    res = []
    for l in lineas:
        m = re.search(r"(?:--model|\s-m)\s+(\S+)", l)
        res.append(m.group(1) if m else "")
    return res


def ollama_list() -> list[tuple[str, str]]:
    """(nombre, tamaño) de `ollama list`."""
    filas = []
    for l in sh("ollama", "list").splitlines()[1:]:
        p = l.split()
        if len(p) >= 4:
            filas.append((p[0].removesuffix(":latest"), f"{p[2]} {p[3]}"))
    return filas


def ollama_ps() -> list[tuple[str, str]]:
    filas = []
    for l in sh("ollama", "ps").splitlines()[1:]:
        p = l.split()
        if len(p) >= 4:
            filas.append((p[0].removesuffix(":latest"), f"{p[2]} {p[3]}"))
    return filas


def libre(ruta="/var/lib") -> int:
    s = os.statvfs(ruta)
    return s.f_bavail * s.f_frsize


class Eventos:
    """Escucha los eventos del panel (SSE) en un hilo: modelo_local, descarga, modelos."""

    def __init__(self):
        self.lista: list[tuple[float, str, dict]] = []
        token = open(TOKEN).read().strip()
        # La clave va en la cabecera: en la dirección ya no vale ninguna (auditoría B2).
        self.r = urllib.request.urlopen(urllib.request.Request(f"http://127.0.0.1:{PUERTO}/api/eventos", headers={"X-Nexos-Token": token}), timeout=3600)
        threading.Thread(target=self._leer, daemon=True).start()

    def _leer(self):
        tipo = ""
        try:
            for l in self.r:
                l = l.decode().rstrip("\n")
                if l.startswith("event:"):
                    tipo = l[6:].strip()
                elif l.startswith("data:"):
                    try:
                        self.lista.append((time.time(), tipo, json.loads(l[5:])))
                    except ValueError:
                        pass
        except (OSError, ValueError):
            pass

    def de(self, tipo: str) -> list[dict]:
        return [d for _, t, d in self.lista if t == tipo]


# ---------- criterios con la suscripción ----------

def c_fabrica(a) -> int:
    d = modelos()
    with Recordar():
        detalles, ok = [], True
        for m in ("claude", "codex"):
            api("/api/modelo", {"motor": m, "modelo": ""})
        for m in ("claude", "codex"):
            est = next((x for x in api("/api/motores").get("motores", []) if x["id"] == m), {})
            if est.get("estado") != "listo":
                detalles.append(f"{m}: {est.get('estado', 'no está')} (no se prueba)")
                continue
            p, vistos = pedido(PEDIDO_CORTO, m, ps=PS[m])
            pasados = [x for x in args_modelo(vistos) if x]
            ok &= not pasados and bool(vistos)
            detalles.append(f"{m}: {len(vistos)} procesos vistos, modelo pasado: {pasados or 'ninguno'}, pie «{p.get('modeloNombre') or '(solo el motor)'}»")
        local = motor_de(d, "local").get("elegido")
        ok &= local == "qwen3.5:4b" or bool(a.no_fabrica)
        detalles.append(f"Local: {local}")
    return veredicto("1", ok, "; ".join(detalles))


def c_claude(a) -> int:
    probar = ["sonnet", "haiku"] + (["opus"] if a.gasto_ok else [])
    detalles, ok = [], True
    with Recordar():
        for alias in probar:
            api("/api/modelo", {"motor": "claude", "modelo": alias})
            p, vistos = pedido(PEDIDO_CORTO, "claude", ps=PS["claude"])
            pasado = [x for x in args_modelo(vistos) if x]
            bien = pasado[:1] == [alias] and p.get("modeloNombre", "").lower() == alias and alias in (p.get("modeloReal") or "").lower() and p.get("estado") == "hecho"
            ok &= bien
            detalles.append(f"{alias}: ps --model {pasado[:1] or '?'}, pie «Claude · {p.get('modeloNombre')}», informado {p.get('modeloReal')}, {p.get('estado')}")
    if not a.gasto_ok:
        detalles.append("opus queda para el final (--gasto-ok)")
    return veredicto("2", ok, "; ".join(detalles))


def c_fable(a) -> int:
    d = modelos()
    ya = next((o.get("confirmado") for o in motor_de(d, "claude").get("opciones", []) if o["id"] == "fable"), None)
    with Recordar() as r:
        antes = r.modelos.get("claude", "")
        res = api("/api/modelo", {"motor": "claude", "modelo": "fable"})
        sigue = motor_de(modelos(), "claude").get("elegido")
        detalles = [f"primera vez: {'pide confirmar' if res.get('confirmar') else 'NO pidió' if not ya else 'ya estaba confirmado'} ({res.get('confirmar', '')[:80]})",
                    f"con «No» queda {sigue!r} (antes {antes!r})"]
        ok = (bool(res.get("confirmar")) or bool(ya)) and sigue == antes
        if a.gasto_ok:
            api("/api/modelo", {"motor": "claude", "modelo": "fable", "confirmado": True})
            p, vistos = pedido(PEDIDO_CORTO, "claude", ps=PS["claude"])
            pasado = [x for x in args_modelo(vistos) if x]
            ok &= pasado[:1] == ["fable"] and p.get("estado") == "hecho"
            detalles.append(f"con «Sí»: --model {pasado[:1]}, pie «Claude · {p.get('modeloNombre')}», {p.get('estado')}")
    detalles.append("el respaldo nunca cae en Fable: prueba automática (modelos.test.ts, criterio 3); acá no hay forma segura de dejar un motor sin cupo")
    return veredicto("3", ok, "; ".join(detalles))


def con_sesion(motor: str) -> bool:
    """Sin sesión el panel manda el pedido a otro motor (respaldo): lo medido no sería de este."""
    est = next((x for x in api("/api/motores").get("motores", []) if x["id"] == motor), {})
    return bool(est.get("sesion")) or est.get("estado") == "listo"


def c_codex(a) -> int:
    if not con_sesion("codex"):
        return veredicto("4", False, "NO SE PRUEBA: Codex sin sesión en este equipo (el pedido lo atiende otro motor)")
    detalles, ok = [], True
    with Recordar():
        api("/api/modelo", {"motor": "codex", "modelo": a.modelo})
        p, vistos = pedido(PEDIDO_CORTO, "codex", ps=PS["codex"])
        pasado = [x for x in args_modelo(vistos) if x]
        ok &= pasado[:1] == [a.modelo] and p.get("estado") == "hecho"
        detalles.append(f"{a.modelo}: ps -m {pasado[:1]}, {p.get('estado')}, respuesta «{(p.get('respuesta') or p.get('error') or '')[:60]}»")
        inventado = "modelo-que-no-existe-nexos"
        api("/api/modelo", {"motor": "codex", "modelo": inventado})
        p, _ = pedido(PEDIDO_CORTO, "codex")
        ok &= p.get("estado") == "error" and p.get("causa") == "modelo"
        detalles.append(f"«Otro…» inventado: {p.get('estado')}, causa {p.get('causa')} (la isla ofrece «Volver a Predeterminado»), texto de Codex «{(p.get('error') or '')[:100]}»")
    return veredicto("4", ok, "; ".join(detalles))


def c_charla(a) -> int:
    detalles, ok = [], True
    casos = {"claude": ("sonnet", "haiku"), "codex": ("gpt-6.2-sol", "gpt-6-luna")}
    for motor in [m for m in casos if not con_sesion(m)]:
        casos.pop(motor)
        detalles.append(f"{motor}: NO SE PRUEBA, sin sesión")
    with Recordar():
        for motor, (m1, m2) in casos.items():
            numero = str(secrets.randbelow(9000) + 1000)
            api("/api/conversacion/nueva", {"motor": motor})
            api("/api/modelo", {"motor": motor, "modelo": m1})
            pedido(f"Acuérdate de este número: {numero}. Responde solo: anotado.", motor)
            api("/api/modelo", {"motor": motor, "modelo": m2})
            p, _ = pedido("¿Qué número te pedí que recordaras? Responde solo el número.", motor)
            bien = numero in (p.get("respuesta") or "")
            ok &= bien
            detalles.append(f"{motor} {m1} -> {m2}: {'recuerda' if bien else 'NO recuerda'} ({(p.get('respuesta') or p.get('error') or '')[:60]})")
    return veredicto("6", ok, "; ".join(detalles))


def c_recuerda(a) -> int:
    with Recordar():
        api("/api/modelo", {"motor": "claude", "modelo": "sonnet"})
        api("/api/motor", {"motor": "local"})
        api("/api/motor", {"motor": "claude"})
        tras_motor = motor_de(modelos(), "claude").get("elegido")
        sh("systemctl", "--user", "restart", "nexos-panel")
        esperar(lambda: os.path.exists(TOKEN) and api("/api/motores").get("elegido"), 60, 1)
        time.sleep(2)
        tras_reinicio = motor_de(modelos(), "claude").get("elegido")
    return veredicto("7", tras_motor == "sonnet" and tras_reinicio == "sonnet",
                     f"después de pasar por Local: {tras_motor}; después de reiniciar el panel: {tras_reinicio}")


# ---------- Local ----------

def c_instalados(a) -> int:
    lista = ollama_list()
    d = motor_de(modelos(), "local")
    isla = {o["id"]: o for o in d.get("opciones", [])}
    faltan = [n for n, _ in lista if n not in isla]
    sobran = [n for n in isla if n not in [x for x, _ in lista]]
    conversa = []
    for n, _ in lista:
        caps = json.loads(urllib.request.urlopen(urllib.request.Request(f"{OLLAMA}/api/show", data=json.dumps({"model": n}).encode()), timeout=30).read()).get("capabilities", [])
        sin = "tools" not in caps
        if sin != bool(isla.get(n, {}).get("soloConversa")):
            conversa.append(n)
    for n, peso in lista:
        print(f"  {n:30s} ollama: {peso:10s} isla: {isla.get(n, {}).get('pesoTexto', '-'):10s} {'Solo conversa' if isla.get(n, {}).get('soloConversa') else ''}")
    return veredicto("9", not faltan and not sobran and not conversa,
                     f"{len(lista)} modelos; faltan en la isla: {faltan or 'ninguno'}; sobran: {sobran or 'ninguno'}; 'Solo conversa' distinto de /api/show: {conversa or 'ninguno'}")


def c_bajar(a) -> int:
    ev = Eventos()
    nombre = a.modelo
    if any(n == nombre for n, _ in ollama_list()):
        return veredicto("10", False, f"{nombre} ya está instalado: bórralo primero (python3 $B borrar --modelo {nombre})")
    previa = api("/api/local/previa", {"modelo": nombre})
    nota(f"antes de bajar: {previa.get('texto')}")
    r = api("/api/local/bajar", {"modelo": nombre})
    if not r.get("ok"):
        return veredicto("10", False, f"no arrancó: {r.get('error')}")
    hecho, s = esperar(lambda: [d for d in ev.de("descarga") if d.get("estado") in ("lista", "error", "cancelada")], 3600, 2)
    avances = [d for d in ev.de("descarga") if d.get("estado") == "bajando"]
    instalado = any(n == nombre for n, _ in ollama_list())
    detalle = (f"antes: «{previa.get('texto')}»; {len(avances)} avisos de avance; terminó «{hecho[0].get('estado') if hecho else 'no terminó'}» en {s:.0f} s; "
               f"en la lista: {'sí' if instalado and nombre in [o['id'] for o in motor_de(modelos(), 'local').get('opciones', [])] else 'no'}")
    # Cancelar a la mitad: otro modelo, cancelado al 20 %.
    otro = a.otro
    if not any(n == otro for n, _ in ollama_list()):
        ev2 = Eventos()
        api("/api/local/bajar", {"modelo": otro, "forzar": True})
        esperar(lambda: [d for d in ev2.de("descarga") if d.get("total") and d.get("completado", 0) / d["total"] > 0.2], 1800, 1)
        api("/api/local/cancelar", {})
        esperar(lambda: [d for d in ev2.de("descarga") if d.get("estado") in ("cancelada", "error", "lista")], 60, 1)
        quedo = any(n == otro for n, _ in ollama_list())
        detalle += f"; cancelar {otro} al 20 %: {'QUEDÓ en la lista' if quedo else 'no quedó en la lista'}"
        instalado &= not quedo
    return veredicto("10", bool(previa.get("ok")) and bool(avances) and instalado, detalle)


def c_no_entra(a) -> int:
    previa = api("/api/local/previa", {"modelo": a.modelo})
    r = api("/api/local/bajar", {"modelo": a.modelo})
    ok = previa.get("ok") and previa.get("entra") is False and "No entra en la memoria" in (previa.get("texto") or "") and not r.get("ok")
    nota(f"{a.modelo}: {previa.get('texto') or previa.get('error')}; sin la segunda confirmación: {r.get('error')}")
    # La cuenta contra lo que ocupan cargados (hasta 3 modelos instalados).
    filas = []
    for n, peso in ollama_list()[:3]:
        urllib.request.urlopen(urllib.request.Request(f"{OLLAMA}/api/generate", data=json.dumps({"model": n, "prompt": "hola", "stream": False, "options": {"num_predict": 1, "num_ctx": 8192}, "keep_alive": "30s"}).encode()), timeout=600).read()
        cargado = dict(ollama_ps()).get(n, "?")
        filas.append(f"{n}: archivo {peso}, cargado {cargado}")
    for f in filas:
        nota("cuenta: " + f + "  (estimación: archivo x 1,2 + 1 GB)")
    return veredicto("11", bool(ok), f"{a.modelo}: entra={previa.get('entra')}; sin forzar: «{r.get('error')}»; cuentas: {' | '.join(filas)}")


def c_cambiar_local(a) -> int:
    instalados = [n for n, _ in ollama_list()]
    with Recordar() as r:
        actual = r.modelos.get("local", "qwen3.5:4b")
        destino = a.modelo or next((n for n in instalados if n != actual), "")
        if not destino:
            return veredicto("12", False, "hace falta otro modelo instalado (bajar uno con: python3 $B bajar)")
        api("/api/motor", {"motor": "local"})
        ev = Eventos()
        res = api("/api/modelo", {"motor": "local", "modelo": destino})
        listo, s = esperar(lambda: [d for d in ev.de("modelo_local") if d.get("estado") == "listo"], 600, 1)
        prep = ev.de("modelo_local")
        cargados = ollama_ps()
        t1 = time.time()
        p, _ = pedido("¿Cuántos núcleos tiene este equipo?", "local", tope=600)
        # Hasta la primera herramienta (o hasta la respuesta, si no usó ninguna): sin reprocesar todo, segundos.
        marcas = [paso.get("inicio") for paso in p.get("pasos", []) if paso.get("inicio")] or [p.get("fin")]
        espera_primero = (marcas[0] / 1000 - t1) if marcas[0] else time.time() - t1
        detalle = (f"{res.get('texto') or res.get('error')}; avisó «preparando, unos {prep[0].get('segundos') if prep else '?'} s» y «listo» a los {s:.0f} s; "
                   f"cargados: {cargados}; primer pedido: primera herramienta a los {espera_primero:.0f} s (frío: 60 a 100 s)")
    return veredicto("12", bool(listo) and len(cargados) == 1 and espera_primero < 40, detalle)


def c_borrar(a) -> int:
    en_uso = motor_de(modelos(), "local").get("elegido")
    r1 = api("/api/local/borrar", {"modelo": en_uso})
    otro = a.modelo or next((n for n, _ in ollama_list() if n != en_uso), "")
    if not otro:
        return veredicto("13", False, "no hay otro modelo instalado para borrar")
    tam = next((t for n, t in ollama_list() if n == otro), "0 GB").split()
    peso = float(tam[0]) * {"GB": 1e9, "MB": 1e6}.get(tam[1] if len(tam) > 1 else "GB", 1e9)
    antes = libre()
    r2 = api("/api/local/borrar", {"modelo": otro})
    # btrfs devuelve el espacio de lo borrado con unos segundos de atraso: se espera hasta 60 s.
    os.sync()
    esperar(lambda: libre() - antes >= 0.8 * peso, 60, 2)
    despues = libre()
    sigue = any(n == otro for n, _ in ollama_list())
    return veredicto("13", not r1.get("ok") and r2.get("ok") and not sigue,
                     f"el en uso ({en_uso}): «{r1.get('error')}»; {otro}: «{r2.get('texto') or r2.get('error')}», se liberaron {(despues - antes) / 1e9:.1f} GB")


# ---------- Servidor de la empresa ----------

class Intermediario:
    """Un servidor /v1 de prueba con clave: el Ollama de este equipo detrás de un intermediario que pide la clave.
    Anota lo que recibe (sin guardarlo) y, con `huella`, acepta la clave cuyo sha256 coincide (para el reinicio)."""

    def __init__(self, clave: str | None, huella: str | None = None, puerto: int = 0):
        self.clave, self.huella, self.pedidos = clave, huella, []
        yo = self

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass

            def _ok(self) -> bool:
                dada = (self.headers.get("Authorization") or "").removeprefix("Bearer ")
                return dada == yo.clave if yo.clave else hashlib.sha256(dada.encode()).hexdigest() == yo.huella

            def _pasar(self, metodo: str):
                yo.pedidos.append(self.path)
                if not self._ok():
                    self.send_response(401)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(b'{"error":{"message":"clave incorrecta"}}')
                    return
                largo = int(self.headers.get("Content-Length") or 0)
                cuerpo = self.rfile.read(largo) if largo else None
                req = urllib.request.Request(f"{OLLAMA}{self.path}", data=cuerpo, method=metodo, headers={"Content-Type": "application/json"})
                try:
                    with urllib.request.urlopen(req, timeout=600) as r:
                        self.send_response(r.status)
                        self.send_header("Content-Type", r.headers.get("Content-Type", "application/json"))
                        self.end_headers()
                        while True:
                            parte = r.read1(65536) if hasattr(r, "read1") else r.read(65536)
                            if not parte:
                                break
                            self.wfile.write(parte)
                            self.wfile.flush()
                except urllib.error.HTTPError as e:
                    self.send_response(e.code)
                    self.end_headers()
                    self.wfile.write(e.read())

            def do_GET(self):
                self._pasar("GET")

            def do_POST(self):
                self._pasar("POST")

        self.srv = http.server.ThreadingHTTPServer(("127.0.0.1", puerto), H)
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def cerrar(self):
        self.srv.shutdown()


def buscar_texto(valor: str) -> list[str]:
    """Dónde aparece un texto: el repo, /etc/nexos, la carpeta de ajustes y estado, la memoria común, los registros del
    panel y de usuario, y los procesos."""
    hallado = []
    for lugar in [os.path.join(HOME, "nexos"), "/etc/nexos", ESTADO, os.path.join(HOME, ".config", "nexos"), f"/var/lib/nexos/eco/{os.environ.get('USER', '')}"]:
        if os.path.exists(lugar):
            r = subprocess.run(["grep", "-rIl", "--", valor, lugar], capture_output=True, text=True)
            hallado += [f"{lugar}: {l}" for l in r.stdout.splitlines()]
    if valor in sh("journalctl", "--user", "--since", "-3h", "--no-pager", "-o", "cat", tope=120):
        hallado.append("journalctl --user")
    if valor in sh("ps", "-eo", "args"):
        hallado.append("ps")
    return hallado


def c_servidor_ollama(a) -> int:
    if not a.url:
        return veredicto("14", False, "falta --url http://OTRO-EQUIPO:11434 (un equipo de la red con Ollama)")
    with Recordar():
        prueba = api("/api/servidor/probar", {"tipo": "ollama", "url": a.url})
        nota(f"Probar: {prueba.get('texto')} {prueba.get('aviso') or ''} modelos: {prueba.get('modelos')}")
        modelo = a.modelo or (prueba.get("modelos") or [""])[0]
        g = api("/api/servidor/guardar", {"nombre": "Banco otro equipo", "tipo": "ollama", "url": a.url, "modelo": modelo})
        if not g.get("ok"):
            return veredicto("14", False, f"no se guardó: {g.get('error')}")
        api("/api/servidor/tarjeta", {"id": g["id"]})
        api("/api/motor", {"motor": g["id"]})
        p, _ = pedido("¿Cuánto disco me queda?", g["id"], tope=600)
        pasos = [s.get("herramienta") for s in p.get("pasos", [])]
        api("/api/servidor/borrar", {"id": g["id"]})
    return veredicto("14", bool(prueba.get("ok") and prueba.get("modelos")) and bool(pasos) and p.get("estado") == "hecho",
                     f"Probar listó {len(prueba.get('modelos') or [])} modelos; pedido con {modelo}: {p.get('estado')}, herramientas de este equipo {pasos}, «{(p.get('respuesta') or p.get('error') or '')[:80]}», lugar «{p.get('lugarTexto')}»")


def c_servidor_openai(a) -> int:
    clave = "nexos-banco-" + secrets.token_hex(16)     # solo en la memoria de este proceso
    proxy = Intermediario(clave)
    modelo = a.modelo or "qwen3.5:4b"
    resultados = []
    try:
        with Recordar():
            mala = api("/api/servidor/probar", {"tipo": "openai", "url": proxy.url, "modelo": modelo, "clave": "otra-" + secrets.token_hex(8)})
            bien = api("/api/servidor/probar", {"tipo": "openai", "url": proxy.url, "modelo": modelo, "clave": clave})
            resultados.append(veredicto("15", mala.get("falla") == "clave" and bool(bien.get("ok")),
                                        f"clave mal: «{mala.get('texto')}» ({mala.get('falla')}); clave bien: «{bien.get('texto')}»"))
            g = api("/api/servidor/guardar", {"nombre": "Banco servidor v1", "tipo": "openai", "url": proxy.url, "modelo": modelo, "clave": clave})
            primera = g.get("tarjeta")
            g2 = api("/api/servidor/guardar", {"id": g.get("id"), "nombre": "Banco servidor v1", "tipo": "openai", "url": proxy.url, "modelo": modelo})
            api("/api/servidor/tarjeta", {"id": g.get("id")})
            g3 = api("/api/servidor/guardar", {"id": g.get("id"), "nombre": "Banco servidor v1", "tipo": "openai", "url": proxy.url, "modelo": modelo})
            d = modelos()
            lugares = {m: motor_de(d, m).get("lugar", {}).get("texto") for m in ("local", "claude", g.get("id"))}
            resultados.append(veredicto("19", bool(primera) and bool(g2.get("tarjeta")) and not g3.get("tarjeta") and "servidor de tu empresa" in (lugares.get(g.get("id")) or ""),
                                        f"tarjeta al agregar: {'sí' if primera else 'no'}; después de verla: {'otra vez' if g3.get('tarjeta') else 'no vuelve'}; lugares: {lugares}. "
                                        f"La marca de fuera del equipo en la etiqueta se mira en la isla"))
            api("/api/motor", {"motor": g["id"]})
            p, _ = pedido("¿Cuánto disco me queda?", g["id"], tope=900)
            resultados.append(veredicto("15", p.get("estado") == "hecho" and bool(p.get("pasos")),
                                        f"pedido por el /v1 con clave: {p.get('estado')}, {len(p.get('pasos', []))} pasos de este equipo, «{(p.get('respuesta') or p.get('error') or '')[:80]}»"))
            # Criterio 20: el registro dice motor, modelo y lugar, y el historial lo muestra.
            filas = api("/api/historial?tam=10").get("items", [])
            fila = next((f for f in filas if f.get("id") == p.get("id")), {})
            resultados.append(veredicto("20", fila.get("motor") == g["id"] and fila.get("modeloNombre") == modelo and fila.get("lugar") == "empresa",
                                        f"historial: motor {fila.get('motor')}, modelo {fila.get('modeloNombre')}, lugar {fila.get('lugar')}"))
            # Criterio 16: la clave en ningún lado.
            hallado = buscar_texto(clave)
            cred = os.path.join(ESTADO, "claves", f"{g['id']}.cred")
            modo = oct(os.stat(cred).st_mode & 0o777) if os.path.exists(cred) else "no existe"
            resultados.append(veredicto("16", not hallado and modo == "0o600", f"apariciones de la clave: {hallado or 0}; archivo cifrado {cred}: {modo}"))
            api("/api/servidor/borrar", {"id": g["id"]})
    finally:
        proxy.cerrar()
    return max(resultados)


def c_sobrevive(a) -> int:
    os.makedirs(BANCO, exist_ok=True)
    datos = os.path.join(BANCO, "sobrevive.json")
    if a.preparar:
        clave = "nexos-banco-" + secrets.token_hex(16)
        proxy = Intermediario(clave, puerto=18431)
        g = api("/api/servidor/guardar", {"nombre": "Banco reinicio", "tipo": "openai", "url": proxy.url, "modelo": a.modelo or "qwen3.5:4b", "clave": clave})
        proxy.cerrar()
        if not g.get("ok"):
            return veredicto("17", False, f"no se guardó: {g.get('error')}")
        api("/api/servidor/tarjeta", {"id": g["id"]})
        # Solo la huella de la clave (sha256): después del reinicio el intermediario reconoce la clave sin guardarla.
        json.dump({"id": g["id"], "huella": hashlib.sha256(clave.encode()).hexdigest()}, open(datos, "w"))
        print(f"Listo. Reinicia el equipo (con inicio de sesión automático) y corre: python3 {sys.argv[0]} sobrevive --comprobar")
        return 0
    d = json.load(open(datos))
    proxy = Intermediario(None, huella=d["huella"], puerto=18431)
    try:
        with Recordar():
            api("/api/motor", {"motor": d["id"]})
            p, _ = pedido(PEDIDO_CORTO, d["id"], tope=600)
    finally:
        proxy.cerrar()
        api("/api/servidor/borrar", {"id": d["id"]})
        os.remove(datos)
    return veredicto("17", p.get("estado") == "hecho", f"después del reinicio, sin volver a escribir la clave: {p.get('estado')} «{(p.get('respuesta') or p.get('error') or '')[:80]}»")


def ip_local() -> str:
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect(("10.255.255.255", 1))
        return s.getsockname()[0]
    except OSError:
        return "127.0.0.1"
    finally:
        s.close()


def c_conexion(a) -> int:
    publica = api("/api/servidor/probar", {"tipo": "ollama", "url": "http://1.1.1.1:11434"})
    local = api("/api/servidor/probar", {"tipo": "ollama", "url": f"http://{ip_local()}:11434"})
    # Un certificado no confiable: un https propio con un certificado fabricado en el momento (en la memoria del banco).
    d = os.path.join(RUNTIME, "nexos-banco-cert")
    os.makedirs(d, exist_ok=True)
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", f"{d}/k.pem", "-out", f"{d}/c.pem", "-days", "1",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1"], capture_output=True)
    import ssl
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(f"{d}/c.pem", f"{d}/k.pem")
    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), http.server.BaseHTTPRequestHandler)
    srv.socket = ctx.wrap_socket(srv.socket, server_side=True)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    cert = api("/api/servidor/probar", {"tipo": "ollama", "url": f"https://127.0.0.1:{srv.server_address[1]}"})
    srv.shutdown()
    shutil.rmtree(d, ignore_errors=True)
    # El código del servidor del panel (no las pruebas), sin contar los comentarios que dicen que eso no se hace.
    fuente = os.path.join(HOME, "nexos", "flake", "panel", "servidor")
    lineas = sh("grep", "-rn", "rejectUnauthorized: false\\|NODE_TLS_REJECT_UNAUTHORIZED", fuente).splitlines() if os.path.exists(fuente) else []
    salteo = "\n".join(l for l in lineas if not l.split(":", 2)[-1].lstrip().startswith(("//", "/*", "*")))
    ok = publica.get("falla") == "direccion" and local.get("aviso") and cert.get("falla") == "certificado" and not salteo.strip()
    return veredicto("18", bool(ok), f"http público: «{publica.get('texto')}»; http en la red local ({ip_local()}): aviso «{local.get('aviso')}» ({local.get('texto')}); "
                                     f"certificado propio no confiable: «{cert.get('texto')}»; opción para saltearlo en el código: {salteo.strip() or 'ninguna'}")


def c_lista_vieja(a) -> int:
    origen = "/etc/nexos/modelos.json"
    viejo = os.path.join(RUNTIME, "nexos-banco-modelos-viejo.json")
    c = json.load(open(origen))
    fecha = time.strftime("%Y-%m-%d", time.localtime(time.time() - 91 * 86400))
    c["fecha"] = fecha
    json.dump(c, open(viejo, "w"))
    try:
        sh("systemctl", "--user", "set-environment", f"NEXOS_MODELOS={viejo}")
        sh("systemctl", "--user", "restart", "nexos-panel")
        esperar(lambda: os.path.exists(TOKEN) and api("/api/motores").get("elegido"), 60, 1)
        primera = modelos()
        api("/api/modelos/vista", {})
        segunda = modelos()
    finally:
        sh("systemctl", "--user", "unset-environment", "NEXOS_MODELOS")
        sh("systemctl", "--user", "restart", "nexos-panel")
        os.remove(viejo)
    return veredicto("21", primera.get("vieja") is True and segunda.get("vieja") is False,
                     f"lista del {primera.get('fechaTexto')}: avisa la primera vez ({primera.get('vieja')}), después no ({segunda.get('vieja')}). El texto se ve en la isla al abrirla")


def c_banco_local(a) -> int:
    catalogo = json.load(open("/etc/nexos/modelos.json"))
    # El de fábrica primero, como referencia para comparar.
    candidatos = ["qwen3.5:4b"] + [r["id"] for r in catalogo["motores"]["local"]["recomendados"]] + ["qwen3.5:4b-mtp-q4_K_M", "bonsai-2:4b"]
    herramientas = os.path.join(HOME, "nexos", "tests", "tool_calling.py")
    filas = []
    for m in candidatos:
        if not any(n == m for n, _ in ollama_list()):
            if not a.bajar:
                filas.append((m, "sin bajar", "", "", ""))
                continue
            nota(f"bajando {m} (descarga de datos)")
            sh("ollama", "pull", m, tope=7200)
        salida = sh("python3", herramientas, m, OLLAMA, "3", tope=7200)
        r = re.search(r"(\d+)/(\d+) correctas \| tiempo medio ([\d.]+)s \| generación ([\d.]+) tok/s", salida)
        carga = dict(ollama_ps()).get(m, "?")
        filas.append((m, f"{r.group(1)}/{r.group(2)}" if r else "error", f"{r.group(4)} tok/s" if r else "", f"{r.group(3)} s" if r else "", carga))
    print("\n| Modelo | Herramientas | Escritura | Tiempo medio | Memoria cargado | Trampas |\n|---|---|---|---|---|---|")
    for f in filas:
        print(f"| {f[0]} | {f[1]} | {f[2]} | {f[3]} | {f[4]} | falta el banco de trampas (spec del Local) |")
    return veredicto("22", any(f[1] not in ("sin bajar", "error") for f in filas),
                     "tabla arriba; la lista de 'Bajar otro' se actualiza con esto y la decisión del dueño")


def c_teclado(a) -> int:
    print("""Criterio 8 (la etiqueta), a mano:
  1. Elige Codex y en "Otro…" escribe: un-modelo-con-nombre-largo-para-probar-la-etiqueta
  2. La etiqueta de la barra recorta con puntos suspensivos, la caja de texto sigue usable y al pasar el mouse el
     título dice el nombre completo. Después vuelve Codex a Predeterminado.
Criterio 23 (teclado y lector), a mano, con Orca prendido (Super+Alt+S):
  1. Super+Espacio, Tab hasta la etiqueta del motor, Enter.
  2. Tab recorre los motores; Enter despliega uno; Tab entra a sus modelos; las flechas eligen (Fable no: pide Enter).
  3. Orca lee cada opción con lo que se lee, el nombre técnico, el lugar y su aviso.
  4. "Bajar otro modelo", "Otro…" y "Agregar el servidor de mi empresa" se alcanzan y se usan sin mouse.""")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="c", required=True)
    p = sub.add_parser("fabrica"); p.add_argument("--no-fabrica", action="store_true", help="el Local no está en qwen3.5:4b a propósito")
    sub.add_parser("claude").add_argument("--gasto-ok", action="store_true")
    sub.add_parser("fable").add_argument("--gasto-ok", action="store_true")
    sub.add_parser("codex").add_argument("--modelo", default="gpt-6.2-sol")
    for n in ("charla", "recuerda", "instalados", "conexion", "lista-vieja", "teclado"):
        sub.add_parser(n)
    p = sub.add_parser("bajar"); p.add_argument("--modelo", default="qwen3.5:2b-q4_K_M"); p.add_argument("--otro", default="qwen3.5:9b")
    sub.add_parser("no-entra").add_argument("--modelo", default="qwen3.5:27b")
    sub.add_parser("cambiar-local").add_argument("--modelo", default="")
    sub.add_parser("borrar").add_argument("--modelo", default="")
    p = sub.add_parser("servidor-ollama"); p.add_argument("--url", default=""); p.add_argument("--modelo", default="")
    sub.add_parser("servidor-openai").add_argument("--modelo", default="")
    p = sub.add_parser("sobrevive"); g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--preparar", action="store_true"); g.add_argument("--comprobar", action="store_true"); p.add_argument("--modelo", default="")
    sub.add_parser("banco-local").add_argument("--bajar", action="store_true")
    a = ap.parse_args()
    tabla = {"fabrica": c_fabrica, "claude": c_claude, "fable": c_fable, "codex": c_codex,
             "charla": c_charla, "recuerda": c_recuerda, "instalados": c_instalados, "bajar": c_bajar, "no-entra": c_no_entra,
             "cambiar-local": c_cambiar_local, "borrar": c_borrar, "servidor-ollama": c_servidor_ollama,
             "servidor-openai": c_servidor_openai, "sobrevive": c_sobrevive, "conexion": c_conexion,
             "lista-vieja": c_lista_vieja, "banco-local": c_banco_local, "teclado": c_teclado}
    return tabla[a.c](a)


if __name__ == "__main__":
    sys.exit(main())
