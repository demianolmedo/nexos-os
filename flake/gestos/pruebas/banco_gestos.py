"""banco_gestos: las pruebas de los gestos v2 que necesitan una persona delante de la cámara (spec de gestos 13.8,
criterio 45: diez intentos por gesto, sentado normal; se acepta con 9 de 10).

Corre EN el equipo, con la rama aplicada y la sesión gráfica abierta. Abre la guía de gestos en la isla (la persona ve
su mano con el esqueleto y si el gesto salió), escucha los eventos del panel y cuenta. En la práctica de la guía las
familias nuevas se reconocen aunque estén apagadas y no se mueve ni se abre nada de verdad. No guarda imágenes.
Al terminar cierra la guía. Solo usa la biblioteca estándar de Python.

  python3 banco_gestos.py pinza      [--intentos 10] [--minutos 4]
      Cada intento: palma quieta (arma, se oye el tono), pinza (pulgar e índice juntos, los otros tres estirados),
      mover la mano un palmo y abrirla. Cuenta un intento por cada vez que se arma; sale bien si agarra y suelta.
  python3 banco_gestos.py desplazar  [--intentos 10] [--minutos 4]     dos dedos hacia arriba o hacia abajo
  python3 banco_gestos.py contar     [--intentos 10] [--minutos 4]     uno, tres o cuatro dedos sostenidos

Termina con una línea "PASA" o "FALLA" y el número: bien de intentos (los intentos son las veces que se armó).
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request

RUNTIME = os.environ.get("XDG_RUNTIME_DIR", f"/run/user/{os.getuid()}")
TOKEN = os.path.join(RUNTIME, "nexos", "token")
PUERTO = int(os.environ.get("NEXOS_PUERTO", "8765"))


def api(ruta: str, cuerpo: dict) -> dict:
    token = open(TOKEN).read().strip()
    req = urllib.request.Request(f"http://127.0.0.1:{PUERTO}{ruta}", data=json.dumps(cuerpo).encode(), method="POST",
                                 headers={"X-Nexos-Token": token, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.load(r)


def nota(texto: str) -> None:
    print(time.strftime("%H:%M:%S ") + texto, flush=True)


def eventos(cola: list, parar: threading.Event) -> None:
    """Los eventos del panel (SSE): solo los de la práctica de la guía."""
    token = open(TOKEN).read().strip()
    # La clave va en la cabecera: en la dirección ya no vale ninguna (auditoría B2).
    req = urllib.request.Request(f"http://127.0.0.1:{PUERTO}/api/eventos", headers={"X-Nexos-Token": token})
    with urllib.request.urlopen(req, timeout=600) as r:
        tipo = ""
        for crudo in r:
            if parar.is_set():
                return
            linea = crudo.decode(errors="replace").strip()
            if linea.startswith("event:"):
                tipo = linea[6:].strip()
            elif linea.startswith("data:") and tipo == "gestos_practica":
                try:
                    cola.append(json.loads(linea[5:]))
                except ValueError:
                    pass


def exito(prueba: str, d: dict) -> str | None:
    """Si el evento es un intento que salió bien, la descripción; si no, None."""
    if prueba == "pinza" and d.get("que") == "arrastre" and d.get("fase") == "fin" and d.get("motivo") == "soltar":
        return f"agarró y soltó (la mano se movió {d.get('dx', 0):+.2f}, {d.get('dy', 0):+.2f} tamaños de mano)"
    g = str(d.get("gesto", ""))
    if prueba == "desplazar" and d.get("que") == "gesto" and g.startswith("desplazar_"):
        return g.replace("_", " ")
    if prueba == "contar" and d.get("que") == "gesto" and g.startswith("atajo_"):
        return f"atajo de {g[-1]} dedo{'s' if g[-1] != '1' else ''}"
    return None


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("prueba", choices=("pinza", "desplazar", "contar"))
    ap.add_argument("--intentos", type=int, default=10)
    ap.add_argument("--minutos", type=float, default=4.0)
    a = ap.parse_args()
    # "Muéstrame la guía" lo puede pedir un programa; la isla la abre y le avisa al panel con su propia clave.
    estado = api("/api/gestos", {"accion": "guia_mostrar", "gesto": a.prueba})
    try:
        # Sin isla a la vista (una prueba en otra máquina) se abre acá. Con las claves separadas (rama frenos) esto lo
        # hace solo la isla: el 403 se ignora.
        estado = api("/api/gestos", {"accion": "guia", "abierta": True})
    except urllib.error.HTTPError as e:
        if e.code != 403:
            raise
    nota(f"guía abierta (gestos: {estado.get('preferencia')}, cámara: {'sí' if estado.get('camara') else 'arrancando'})")
    cola: list = []
    parar = threading.Event()
    threading.Thread(target=eventos, args=(cola, parar), daemon=True).start()
    fin = time.time() + a.minutos * 60
    intentos = bien = 0
    en_curso = False
    desde = 0.0
    try:
        # Hasta completar los intentos (el último tiene 10 s para salir) o hasta que se acabe el tiempo.
        while time.time() < fin and not (intentos >= a.intentos and (not en_curso or time.time() - desde > 10)):
            while cola:
                d = cola.pop(0)
                que = d.get("que")
                if que == "armado":
                    if intentos >= a.intentos:
                        continue  # ya están todos: se espera el resultado del último
                    if en_curso:
                        nota(f"intento {intentos}: no salió")
                    intentos += 1
                    en_curso = True
                    desde = time.time()
                    nota(f"intento {intentos}: armado")
                    continue
                if que == "arrastre" and d.get("fase") == "inicio":
                    nota(f"intento {intentos}: agarró")
                if que == "arrastre" and d.get("motivo") == "perdida":
                    nota(f"intento {intentos}: se perdió la mano")
                texto = exito(a.prueba, d)
                if texto and en_curso:
                    bien += 1
                    en_curso = False
                    nota(f"intento {intentos}: BIEN, {texto} ({bien} de {intentos})")
            time.sleep(0.1)
        if en_curso:
            nota(f"intento {intentos}: no salió")
    except KeyboardInterrupt:
        pass
    finally:
        parar.set()
        # Al volver la isla a reposo, ella misma cierra la guía (y suelta la cámara si los gestos estaban apagados).
        for ruta, cuerpo in (("/api/ventana", {"modo": "reposo"}), ("/api/gestos", {"accion": "guia", "abierta": False})):
            try:
                api(ruta, cuerpo)
            except (OSError, urllib.error.HTTPError):
                pass
    n = max(intentos, 1)
    if intentos < a.intentos:
        veredicto = "INCOMPLETA"
    else:
        veredicto = "PASA" if bien / n >= 0.9 else "FALLA"
    print(f"{veredicto}  criterio 45 ({a.prueba}): {bien} de {intentos} intentos bien ({100 * bien / n:.0f} %; meta 9 de 10)",
          flush=True)
    return 0 if veredicto == "PASA" else 1


if __name__ == "__main__":
    sys.exit(main())
