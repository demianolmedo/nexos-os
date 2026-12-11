"""clave_prueba: la clave de la ventana para los bancos del equipo de prueba (rama frenos, modo de prueba).

Con las claves separadas del panel (rama frenos), lo que hace la persona en la isla no se puede con la clave del
archivo ($XDG_RUNTIME_DIR/nexos/token): elegir modelo o motor, bajar o borrar modelos, los servidores de empresa,
prender la escucha. En el equipo de prueba, con la opción nexos.pruebas.claveVentanaEnArchivo (apagada de fábrica), el
modo de prueba se arma de dos formas (revisión 3 de Fable: la clave del archivo sola ya no alcanza):
  - la persona desde la isla (Más > "Modo de prueba por 30 minutos"): el banco solo lee el archivo;
  - con un pedido firmado desde la Mac (publicar/prueba-firmada.py de la rama frenos, vale para ese equipo y hasta
    30 minutos), que el banco recibe en la variable NEXOS_PRUEBA_FIRMA y manda a POST /api/interno/prueba/clave.
Después lee $XDG_RUNTIME_DIR/nexos/prueba/clave-ventana (600) y la usa donde el panel contesta 403. Si lo armó él, al
terminar llama a POST /api/interno/prueba/terminar, que borra el archivo (si no, vence solo a los 30 minutos).
Mientras dura, la isla muestra "Modo de prueba: la clave de la ventana está en un archivo".

Sin frenos la ruta no existe y todo va con la clave del archivo, como siempre. Un 401 con la clave de la ventana
(cambió tras un canje fallido) relee el archivo y reintenta una vez.
"""
from __future__ import annotations

import atexit
import json
import os
import sys
import urllib.error
import urllib.request

FIRMA = "NEXOS_PRUEBA_FIRMA"


class Claves:
    def __init__(self, puerto: int, token: str, runtime: str):
        self.base = f"http://127.0.0.1:{puerto}"
        self.token = token
        self.archivo = os.path.join(runtime, "nexos", "prueba", "clave-ventana")
        self.armado = False       # el modo de prueba lo armó este banco (y lo termina al salir)
        self.sin_modo = False     # no hay modo de prueba: sin frenos, sin firma o la opción apagada

    def interna(self) -> str:
        with open(self.token) as f:
            return f.read().strip()

    def _http(self, ruta: str, cuerpo: dict | None, metodo: str, token: str, tope: float) -> tuple[int, dict]:
        req = urllib.request.Request(self.base + ruta, method=metodo,
                                     data=json.dumps(cuerpo).encode() if cuerpo is not None else None,
                                     headers={"X-Nexos-Token": token, "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=tope) as r:
                return r.status, json.load(r)
        except urllib.error.HTTPError as e:
            try:
                return e.code, json.load(e)
            except ValueError:
                return e.code, {"error": f"HTTP {e.code}"}
            finally:
                e.close()

    def _leer(self) -> str | None:
        try:
            with open(self.archivo) as f:
                return f.read().strip() or None
        except OSError:
            return None

    def de_ventana(self) -> str | None:
        """La clave de la ventana del modo de prueba, o None si no hay modo de prueba."""
        clave = self._leer()          # armado por la persona en la isla, o por este banco y todavía vigente
        if clave or self.sin_modo:
            return clave
        firma = os.environ.get(FIRMA, "").strip()
        if not firma:
            self.sin_modo = True
            print(f"(sin modo de prueba: lo de la persona queda con 403; armalo en la isla, Más > Modo de prueba por 30 "
                  f"minutos, o pasá un pedido firmado en {FIRMA})", file=sys.stderr, flush=True)
            return None
        codigo, d = self._http("/api/interno/prueba/clave", {"firma": firma}, "POST", self.interna(), 30)
        if codigo != 200 or not d.get("ok"):
            self.sin_modo = True
            print(f"(el panel no armó el modo de prueba: {codigo} {d.get('error', '')})", file=sys.stderr, flush=True)
            return None
        if not self.armado:
            atexit.register(self.terminar)
        self.armado = True
        return self._leer()

    def terminar(self) -> None:
        if self.armado:
            self._http("/api/interno/prueba/terminar", {}, "POST", self.interna(), 15)
            self.armado = False

    def pedir(self, ruta: str, cuerpo: dict | None = None, metodo: str | None = None, tope: float = 120) -> tuple[int, dict]:
        """Con la clave del archivo; si el panel contesta que eso lo hace la persona (403), con la de la ventana."""
        metodo = metodo or ("POST" if cuerpo is not None else "GET")
        codigo, d = self._http(ruta, cuerpo, metodo, self.interna(), tope)
        if codigo != 403:
            return codigo, d
        for _ in range(2):
            ventana = self.de_ventana()
            if not ventana:
                return codigo, d
            codigo, d = self._http(ruta, cuerpo, metodo, ventana, tope)
            if codigo != 401:
                return codigo, d
        return codigo, d
