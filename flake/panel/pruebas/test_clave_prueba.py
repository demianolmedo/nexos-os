"""Pruebas de clave_prueba.py contra un panel de mentira, con y sin frenos (modo de prueba de la clave de la ventana).

Correr: python3 -m unittest flake/panel/pruebas/test_clave_prueba.py -v
"""
import http.server
import importlib.util
import json
import os
import tempfile
import threading
import unittest
from unittest import mock

AQUI = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("clave_prueba", os.path.join(AQUI, "clave_prueba.py"))
C = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(C)

PERSONA = ("/api/modelo", "/api/servidor/guardar", "/api/escucha")


def panel(runtime: str, frenos: bool):
    """Un panel de mentira: con frenos, lo de PERSONA pide la clave de la ventana, que se pide en modo de prueba."""
    estado = {"interna": "clave-interna", "ventana": "clave-ventana-1", "rotar": False, "pedidos": []}
    archivo = os.path.join(runtime, "nexos", "prueba", "clave-ventana")

    class H(http.server.BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass

        def responder(self, codigo, d):
            b = json.dumps(d).encode()
            self.send_response(codigo)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def do_GET(self):
            self.responder(200 if self.headers.get("X-Nexos-Token") == estado["interna"] else 401, {"ok": True})

        def do_POST(self):
            n = int(self.headers.get("Content-Length") or 0)
            cuerpo = json.loads(self.rfile.read(n) or b"{}")
            token = self.headers.get("X-Nexos-Token")
            estado["pedidos"].append((self.path, token))
            if self.path == "/api/interno/prueba/clave":
                if not frenos:
                    return self.responder(404, {"error": "no existe"})
                if cuerpo.get("firma") != "firma-buena":
                    return self.responder(403, {"error": "sin un pedido firmado válido"})
                os.makedirs(os.path.dirname(archivo), mode=0o700, exist_ok=True)
                with open(archivo, "w") as f:
                    f.write(estado["ventana"])
                return self.responder(200, {"ok": True, "archivo": archivo, "vence": 1800})
            if self.path == "/api/interno/prueba/terminar":
                if os.path.exists(archivo):
                    os.remove(archivo)
                return self.responder(200, {"ok": True})
            if not frenos:
                return self.responder(200 if token == estado["interna"] else 401, {"ok": True})
            if self.path in PERSONA:
                if token == estado["interna"]:
                    return self.responder(403, {"error": "esto lo contesta o lo cambia la persona en la isla"})
                if estado["rotar"]:
                    # Un canje fallido cambió la clave de la ventana: el archivo se reescribe con la nueva.
                    estado["rotar"] = False
                    estado["ventana"] = "clave-ventana-2"
                    with open(archivo, "w") as f:
                        f.write(estado["ventana"])
                    return self.responder(401, {"error": "token inválido"})
                return self.responder(200 if token == estado["ventana"] else 401, {"ok": True, "con": "ventana"})
            return self.responder(200 if token == estado["interna"] else 401, {"ok": True, "con": "interna"})

    srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, estado, archivo


class ClavePrueba(unittest.TestCase):
    def armar(self, frenos: bool):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        token = os.path.join(self.tmp.name, "nexos", "token")
        os.makedirs(os.path.dirname(token))
        with open(token, "w") as f:
            f.write("clave-interna")
        srv, estado, archivo = panel(self.tmp.name, frenos)
        self.addCleanup(srv.shutdown)
        return C.Claves(srv.server_address[1], token, self.tmp.name), estado, archivo

    @mock.patch.dict(os.environ, {"NEXOS_PRUEBA_FIRMA": "firma-buena"})
    def test_con_frenos_y_firma_lo_de_la_persona_va_con_la_ventana(self):
        claves, estado, archivo = self.armar(frenos=True)
        self.assertEqual(claves.pedir("/api/conversacion/nueva", {})[1].get("con"), "interna")
        self.assertFalse(os.path.exists(archivo), "sin pedir nada de la persona, no hay modo de prueba")
        codigo, d = claves.pedir("/api/modelo", {"motor": "claude", "modelo": "sonnet"})
        self.assertEqual((codigo, d.get("con")), (200, "ventana"))
        self.assertTrue(os.path.exists(archivo))
        claves.terminar()
        self.assertFalse(os.path.exists(archivo), "al terminar se borra el archivo")
        self.assertIn(("/api/interno/prueba/terminar", "clave-interna"), estado["pedidos"])

    @mock.patch.dict(os.environ, {"NEXOS_PRUEBA_FIRMA": "firma-buena"})
    def test_un_401_relee_el_archivo(self):
        claves, estado, _ = self.armar(frenos=True)
        claves.pedir("/api/modelo", {})
        estado["rotar"] = True
        codigo, d = claves.pedir("/api/escucha", {"preferencia": "automatica"})
        self.assertEqual((codigo, d.get("con")), (200, "ventana"))
        claves.terminar()

    @mock.patch.dict(os.environ, {}, clear=False)
    def test_armado_por_la_persona_en_la_isla(self):
        os.environ.pop("NEXOS_PRUEBA_FIRMA", None)
        claves, estado, archivo = self.armar(frenos=True)
        os.makedirs(os.path.dirname(archivo), mode=0o700)
        with open(archivo, "w") as f:
            f.write(estado["ventana"])
        codigo, d = claves.pedir("/api/modelo", {})
        self.assertEqual((codigo, d.get("con")), (200, "ventana"))
        claves.terminar()
        self.assertTrue(os.path.exists(archivo), "lo armó la persona: el banco no lo termina")
        self.assertFalse(any(r.startswith("/api/interno/prueba/") for r, _ in estado["pedidos"]))

    def test_sin_firma_ni_archivo_queda_el_403(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("NEXOS_PRUEBA_FIRMA", None)
            claves, estado, _ = self.armar(frenos=True)
            self.assertEqual(claves.pedir("/api/modelo", {})[0], 403)
        self.assertFalse(any(r == "/api/interno/prueba/clave" for r, _ in estado["pedidos"]), "sin firma ni se pide")

    @mock.patch.dict(os.environ, {"NEXOS_PRUEBA_FIRMA": "firma-vieja"})
    def test_firma_mala_queda_el_403(self):
        claves, _, archivo = self.armar(frenos=True)
        self.assertEqual(claves.pedir("/api/modelo", {})[0], 403)
        self.assertTrue(claves.sin_modo)
        self.assertFalse(os.path.exists(archivo))

    def test_sin_frenos_todo_con_la_del_archivo(self):
        claves, estado, archivo = self.armar(frenos=False)
        codigo, d = claves.pedir("/api/modelo", {"motor": "claude"})
        self.assertEqual(codigo, 200)
        self.assertFalse(any(r == "/api/interno/prueba/clave" for r, _ in estado["pedidos"]), "no hizo falta pedirla")
        self.assertFalse(os.path.exists(archivo))


if __name__ == "__main__":
    unittest.main()
