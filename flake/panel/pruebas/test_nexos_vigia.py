"""Pruebas de nexos-vigia sin equipo de verdad (docs/conciencia-de-la-maquina-spec.md, fase 1 y los avisos críticos).

El registro del sistema, udev, NetworkManager y X son programas de mentira en el PATH que repiten lo que dice un archivo
(con el formato de journalctl -o json, udevadm monitor --property, nmcli monitor y xprop -spy). Las mismas pruebas se
corren después en la laptop con lo real (criterios 1 a 19).

Correr: python3 -m unittest discover -s flake/panel/pruebas -p 'test_nexos_vigia.py' -v
"""
import gzip
import http.server
import importlib.util
import json
import os
import signal
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

AQUI = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(AQUI, "..", "scripts", "nexos-vigia.py")
_TMP = tempfile.mkdtemp(prefix="nexos-vigia-prueba-")
CASA = os.path.join(_TMP, "casa")
os.makedirs(CASA)
os.environ["HOME"] = CASA
os.environ["NEXOS_VIGIA_QUIETO_S"] = "0.3"
os.environ.pop("ECO_KIT", None)
_spec = importlib.util.spec_from_file_location("nexos_vigia", SCRIPT)
V = importlib.util.module_from_spec(_spec)
sys.modules["nexos_vigia"] = V
_spec.loader.exec_module(V)

T0 = 1_796_900_000_000  # una hora fija (ms)


def entrada(t_ms, cursor=None, **campos):
    """Una línea como las de journalctl -o json."""
    d = {"__REALTIME_TIMESTAMP": str(t_ms * 1000), "__CURSOR": cursor or f"s=prueba;i={t_ms}", "_BOOT_ID": "x"}
    d.update({k: str(v) for k, v in campos.items()})
    return json.dumps(d)


def eventos(carpeta):
    res = []
    for n in sorted(os.listdir(carpeta)):
        ruta = os.path.join(carpeta, n)
        if n.endswith(".jsonl"):
            with open(ruta, encoding="utf-8") as f:
                res += [json.loads(l) for l in f if l.strip()]
        elif n.endswith(".jsonl.gz"):
            with gzip.open(ruta, "rt", encoding="utf-8") as f:
                res += [json.loads(l) for l in f if l.strip()]
    return res


class Base(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(dir=_TMP)
        self.carpeta = os.path.join(self.dir, "maquina")
        self.compartido = os.path.join(self.dir, "compartido")
        os.makedirs(self.compartido)
        self.config = os.path.join(self.compartido, "vigia-ajustes.json")
        self.enviados = []
        self.v = V.Vigia(self.carpeta, self.compartido, os.path.join(self.dir, "estado"), enviar=lambda t: self.enviados.append(t) or True)

    def escribir(self):
        self.v.agrupador.tic(todo=True)
        return [e for e in eventos(self.carpeta) if e["tipo"] != "vigia"]


class RegistroDelSistema(Base):
    def test_servicio_caido_con_nombre_resultado_y_pendiente(self):  # criterio 2
        with mock.patch.object(self.v, "ultimas_lineas", return_value=["arrancando", "error: no encontré el archivo"]):
            self.v.linea_journal(entrada(T0, MESSAGE_ID=V.UNIDAD_FALLO, USER_UNIT="prueba-vigia.service", UNIT_RESULT="exit-code",
                                         MESSAGE="prueba-vigia.service: Failed with result 'exit-code'.", PRIORITY=4))
        ev = self.escribir()
        self.assertEqual(len(ev), 1)
        self.assertEqual(ev[0]["tipo"], "servicio")
        self.assertIn("prueba-vigia.service", ev[0]["que"])
        self.assertIn("exit-code", ev[0]["que"])
        self.assertEqual(ev[0]["t"], T0, "la hora es la del registro, no la de lectura")
        self.assertEqual(ev[0]["lineas"][-1], "error: no encontré el archivo")
        self.assertIn("servicio:u:prueba-vigia.service", self.v.pendientes.d)

    def test_servicio_de_nexos_caido_avisa_una_vez_y_se_cierra_al_volver(self):
        with mock.patch.object(self.v, "ultimas_lineas", return_value=[]):
            self.v.linea_journal(entrada(V.ahora_ms() - 120_000, MESSAGE_ID=V.UNIDAD_FALLO, USER_UNIT="nexos-oido.service", UNIT_RESULT="signal"))
        with mock.patch.object(V, "_estado_unidad", return_value="failed"):
            self.v.revisar_pendientes()
            self.v.revisar_pendientes()
        self.assertEqual(self.v.avisos.tic(10_000), ["servicio:u:nexos-oido.service"])
        self.assertEqual(len(self.enviados), 1)
        self.assertIn("nexos-oido.service", self.enviados[0])
        with mock.patch.object(V, "_estado_unidad", return_value="active"):
            self.v.revisar_pendientes()
        self.assertNotIn("servicio:u:nexos-oido.service", self.v.pendientes.d)
        self.assertTrue(any("volvió a andar" in e["que"] for e in self.escribir()))

    def test_servicio_que_ya_no_figura_como_caido_se_cierra(self):
        # Laptop, 10-dic: la unidad de prueba del criterio 2 se reinició a mano (reset-failed) y el problema seguía abierto.
        with mock.patch.object(self.v, "ultimas_lineas", return_value=[]):
            self.v.linea_journal(entrada(T0, MESSAGE_ID=V.UNIDAD_FALLO, USER_UNIT="prueba.service", UNIT_RESULT="exit-code"))
        with mock.patch.object(V, "_estado_unidad", return_value=""):
            self.v.revisar_pendientes()
        self.assertIn("servicio:u:prueba.service", self.v.pendientes.d, "sin saber el estado, sigue abierto")
        with mock.patch.object(V, "_estado_unidad", return_value="inactive"):
            self.v.revisar_pendientes()
        self.assertNotIn("servicio:u:prueba.service", self.v.pendientes.d)
        self.assertTrue(any("ya no figura como caído" in e["que"] for e in self.escribir()))

    def test_app_que_se_cierra_sola_con_programa_senal_y_nombre_de_la_app(self):  # criterio 3
        os.makedirs(os.path.join(CASA, ".local", "share", "nexos"), exist_ok=True)
        with open(os.path.join(CASA, ".local", "share", "nexos", "inventario.json"), "w") as f:
            json.dump({"apps": [{"id": "org.gnome.Calculator", "nombre": "Calculator", "nombre_es": "Calculadora", "exec": "gnome-calculator"}]}, f)
        # Las ventanas que no son de una app (el escritorio, el panel) quedan como None: no rompen la cuenta (laptop, 10-dic).
        # Una ventana que no trae el proceso del cierre (pid 0) se reconoce por la clase.
        self.v.ventanas = {"0x1": ("gnome-calculator", 0), "0x2": None}
        with mock.patch.object(self.v, "ultimas_lineas", return_value=[]):
            self.v.linea_journal(entrada(V.ahora_ms(), MESSAGE_ID=V.COREDUMP, COREDUMP_SIGNAL=11, COREDUMP_PID=4242, COREDUMP_UID=os.getuid(),
                                         COREDUMP_EXE="/nix/store/abc-gnome-calculator-48/bin/.gnome-calculator-wrapped",
                                         COREDUMP_COMM=".gnome-calculat", MESSAGE="Process 4242 (.gnome-calculat) dumped core.", PRIORITY=2))
            # El mismo cierre otra vez (journal del sistema y del usuario): no se cuenta dos veces.
            self.v.linea_journal(entrada(V.ahora_ms(), MESSAGE_ID=V.COREDUMP, COREDUMP_SIGNAL=11, COREDUMP_PID=4242, COREDUMP_UID=os.getuid(),
                                         COREDUMP_EXE="/nix/store/abc-gnome-calculator-48/bin/.gnome-calculator-wrapped"))
        ev = self.escribir()
        self.assertEqual(len(ev), 1)
        c = ev[0]
        self.assertEqual((c["tipo"], c["prog"], c["app"], c["senal"]), ("cierre", "gnome-calculator", "Calculadora", "SIGSEGV"))
        self.assertTrue(c["ventana"])
        self.assertNotIn("n", c)
        self.assertIn("mem_libre_mb", c) if os.path.exists("/proc/meminfo") else None

    def test_la_ventana_se_cerro_antes_del_aviso_del_cierre(self):
        # En la laptop: la ventana de la calculadora desaparece al morir el proceso, ~1 s antes de que systemd-coredump
        # escriba el aviso. "Tenía ventana" igual.
        self.v.ventanas = {"0x1": ("gnome-calculator", 4242)}
        self.v.ventanas_listas = True
        self.v.cambio_ventanas(set())
        self.assertEqual(self.v.ventanas, {})
        with mock.patch.object(self.v, "ultimas_lineas", return_value=[]):
            self.v.linea_journal(entrada(V.ahora_ms() + 900, MESSAGE_ID=V.COREDUMP, COREDUMP_SIGNAL=11, COREDUMP_PID=4242, COREDUMP_UID=os.getuid(),
                                         COREDUMP_EXE="/x/bin/.gnome-calculator-wrapped"))
        c = [e for e in self.escribir() if e["tipo"] == "cierre"]
        self.assertTrue(c[0]["ventana"])

    def test_cierre_de_una_compilacion_queda_como_info(self):
        self.v.linea_journal(entrada(T0, MESSAGE_ID=V.COREDUMP, COREDUMP_SIGNAL=6, COREDUMP_PID=9, COREDUMP_UID=30001, COREDUMP_EXE="/x/python3"))
        ev = self.escribir()
        self.assertEqual(ev[0]["grav"], "info")
        self.assertIn("otro usuario", ev[0]["origen"])

    def test_error_repetido_50_veces_es_una_linea_con_contador(self):  # criterio 4
        for i in range(50):
            self.v.linea_journal(entrada(T0 + i * 200, PRIORITY=3, SYSLOG_IDENTIFIER="usuario", MESSAGE="prueba vigia", _TRANSPORT="syslog"))
        ev = self.escribir()
        self.assertEqual(len(ev), 1)
        self.assertEqual((ev[0]["que"], ev[0]["n"], ev[0]["de"]), ("prueba vigia", 50, "usuario"))

    def test_servicio_que_se_reintenta_cada_minuto_es_una_entrada_con_su_cuenta(self):
        # Prueba de la ISO (11-dic): nexos-modelos sin red, un intento por minuto, dejaba una línea por intento (33 en 8 min).
        with mock.patch.object(self.v, "ultimas_lineas", return_value=[]):
            for i in range(8):
                t = T0 + i * 60_000
                self.v.linea_journal(entrada(t, MESSAGE_ID=V.UNIDAD_FALLO, USER_UNIT="nexos-modelos.service", UNIT_RESULT="exit-code"))
                self.v.linea_journal(entrada(t + 1, PRIORITY=3, SYSLOG_IDENTIFIER="systemd", USER_UNIT="nexos-modelos.service",
                                             MESSAGE="Failed to start NexOS: baja los modelos locales que faltan.", _TRANSPORT="journal"))
                self.v.agrupador.tic(llegada=time.monotonic() + 3600)   # cada intento sale del agrupador de 1 minuto
            ev = self.escribir()
            caidas = [e for e in ev if e["tipo"] == "servicio"]
            errores = [e for e in ev if e["tipo"] == "error"]
            self.assertEqual(len(caidas), 1, "una sola entrada para las 8 caídas")
            self.assertEqual((caidas[0]["n"], caidas[0]["t"], caidas[0]["hasta"]), (8, T0, T0 + 7 * 60_000))
            self.assertEqual(len(errores), 1)
            self.assertEqual((errores[0]["n"], errores[0]["origen"]), (8, "nexos-modelos.service"))
            # Pasados los 10 minutos de la primera, la caída siguiente es una entrada nueva.
            self.v.linea_journal(entrada(T0 + 11 * 60_000, MESSAGE_ID=V.UNIDAD_FALLO, USER_UNIT="nexos-modelos.service", UNIT_RESULT="exit-code"))
            self.assertEqual(len([e for e in self.escribir() if e["tipo"] == "servicio"]), 2)

    def test_servicio_que_systemd_va_a_reintentar_sigue_caido(self):
        # Antes, "activating" (auto-restart) contaba como "volvió a andar": se cerraba y se reabría en cada reintento.
        with mock.patch.object(self.v, "ultimas_lineas", return_value=[]):
            self.v.linea_journal(entrada(V.ahora_ms(), MESSAGE_ID=V.UNIDAD_FALLO, USER_UNIT="nexos-modelos.service", UNIT_RESULT="exit-code"))
        with mock.patch.object(V, "_estado_unidad", return_value="activating"), mock.patch.object(V, "_subestado_unidad", return_value="auto-restart"):
            self.v.revisar_pendientes()
        self.assertIn("servicio:u:nexos-modelos.service", self.v.pendientes.d)
        with mock.patch.object(V, "_estado_unidad", return_value="activating"), mock.patch.object(V, "_subestado_unidad", return_value="start"):
            self.v.revisar_pendientes()
        self.assertNotIn("servicio:u:nexos-modelos.service", self.v.pendientes.d)

    def test_unidad_de_usuario_de_otro_no_se_anota(self):
        # La pantalla de entrada (lightdm) arranca las mismas unidades de usuario: su caída no es de la persona.
        with mock.patch.object(self.v, "ultimas_lineas", return_value=[]):
            self.v.linea_journal(entrada(T0, MESSAGE_ID=V.UNIDAD_FALLO, USER_UNIT="nexos-eco-iniciar.service", UNIT_RESULT="exit-code",
                                         _SYSTEMD_OWNER_UID=os.getuid() + 1))
            self.v.linea_journal(entrada(T0 + 1, PRIORITY=3, SYSLOG_IDENTIFIER="systemd", USER_UNIT="nexos-eco-iniciar.service",
                                         MESSAGE="Failed to start NexOS: memoria común.", _SYSTEMD_OWNER_UID=os.getuid() + 1))
        self.assertEqual(self.escribir(), [])
        self.assertNotIn("servicio:u:nexos-eco-iniciar.service", self.v.pendientes.d)
        with mock.patch.object(self.v, "ultimas_lineas", return_value=[]):
            self.v.linea_journal(entrada(T0 + 2, MESSAGE_ID=V.UNIDAD_FALLO, USER_UNIT="nexos-eco-iniciar.service", UNIT_RESULT="exit-code",
                                         _SYSTEMD_OWNER_UID=os.getuid()))
        self.assertEqual(len(self.escribir()), 1, "la de la persona sí")

    def test_reemplazar_cambia_la_linea_sin_sumar_otra(self):
        carpeta = os.path.join(self.dir, "b")
        b = V.Bitacora(carpeta)
        a = {"t": T0, "tipo": "servicio", "que": "x falló", "grav": "novedad"}
        b.escribir({"t": T0 - 5, "tipo": "app", "que": "antes", "grav": "info"})
        b.escribir(a)
        b.escribir({"t": T0 + 5, "tipo": "app", "que": "después", "grav": "info"})
        b.reemplazar(a, {**a, "n": 3, "hasta": T0 + 120_000})
        ev = eventos(carpeta)
        self.assertEqual([e["que"] for e in ev], ["antes", "x falló", "después"])
        self.assertEqual(ev[1]["n"], 3)
        self.assertEqual(b.total, b._tamano())
        self.assertFalse([n for n in os.listdir(carpeta) if n.endswith(".tmp")])
        b.reemplazar({"t": T0, "tipo": "no", "que": "está", "grav": "info"}, {"t": T0, "tipo": "nueva", "que": "al final", "grav": "info"})
        self.assertEqual(eventos(carpeta)[-1]["que"], "al final", "si la línea ya no está, la nueva va al final")

    def test_sin_claves(self):  # criterio 15
        clave = "sk-" + "ant-PRUEBA1234567890abcdef"
        self.v.linea_journal(entrada(T0, PRIORITY=3, SYSLOG_IDENTIFIER="usuario", MESSAGE=f"token {clave}"))
        self.v.linea_journal(entrada(T0 + 1, PRIORITY=3, SYSLOG_IDENTIFIER="usuario", MESSAGE="password=hunter2hunter2 al conectar"))
        self.escribir()
        with open(os.path.join(self.carpeta, V._dia(T0) + ".jsonl"), encoding="utf-8") as f:
            crudo = f.read()
        self.assertNotIn("PRUEBA1234567890", crudo)
        self.assertNotIn("hunter2", crudo)
        self.assertIn("[clave quitada]", crudo)

    def test_texto_cortado_a_300(self):
        self.v.linea_journal(entrada(T0, PRIORITY=3, SYSLOG_IDENTIFIER="x", MESSAGE="a" * 5000))
        self.assertLessEqual(len(self.escribir()[0]["que"]), 300)

    def test_falta_de_memoria_avisa(self):
        self.v.linea_journal(entrada(V.ahora_ms(), PRIORITY=3, _TRANSPORT="kernel",
                                     MESSAGE="Out of memory: Killed process 777 (firefox) total-vm:123kB, anon-rss:9kB"))
        ev = self.escribir()
        self.assertEqual((ev[0]["tipo"], ev[0]["grav"], ev[0]["prog"]), ("memoria", "aviso", "firefox"))
        self.assertIn("memoria", self.v.pendientes.d)
        self.v.avisos.tic(10_000)
        self.assertIn("firefox", self.enviados[0])

    def test_suspension_con_duracion(self):  # criterio 9
        self.v.linea_journal(entrada(T0, MESSAGE_ID=V.SUSPENDE, MESSAGE="Performing sleep operation 'suspend'..."))
        self.v.linea_journal(entrada(T0 + 65_000, MESSAGE_ID=V.VUELVE, MESSAGE="System returned from sleep operation 'suspend'."))
        ev = self.escribir()
        self.assertEqual(len(ev), 1)
        self.assertEqual(ev[0]["segundos"], 65)
        self.assertIn("1 min 5 s", ev[0]["que"])

    def test_errores_del_nucleo_comunes_no_son_novedad(self):
        self.v.linea_journal(entrada(T0, PRIORITY=3, _TRANSPORT="kernel", MESSAGE="ACPI BIOS Error (bug): Could not resolve symbol"))
        self.v.linea_journal(entrada(T0 + 5, PRIORITY=3, _TRANSPORT="kernel", MESSAGE="BTRFS error (device sda6): bdev errs: wr 1"))
        ev = {e["que"][:4]: e["grav"] for e in self.escribir()}
        self.assertEqual(ev, {"ACPI": "info", "BTRF": "novedad"})

    def test_error_de_un_servicio_de_nexos_lleva_su_origen(self):
        self.v.linea_journal(entrada(T0, PRIORITY=3, SYSLOG_IDENTIFIER="sudo", _SYSTEMD_USER_UNIT="nexos-panel.service",
                                     MESSAGE="usuario : a password is required ; COMMAND=/x/git -C /y status"))
        ev = self.escribir()[0]
        self.assertEqual(ev["origen"], "nexos-panel.service")
        self.assertNotIn("COMMAND", ev["que"], "de sudo, el hecho sin la orden (auditoría final, M1)")


class Aparatos(Base):
    def bloque(self, **p):
        for k, v in p.items():
            self.v.linea_udev(f"{k}={v}")
        self.v.linea_udev("")

    def test_pendrive_enchufado_y_quitado_con_nombre(self):  # criterio 7
        self.v.linea_udev("UDEV  [123.4] add      /devices/pci0000:00/0000:00:14.0/usb1/1-1 (usb)")
        self.bloque(ACTION="add", SUBSYSTEM="usb", DEVTYPE="usb_device", DEVPATH="/devices/x/usb1/1-1", ID_USB_INTERFACES=":080650:",
                    ID_MODEL="DataTraveler_3.0", ID_VENDOR="Kingston")
        self.bloque(ACTION="add", SUBSYSTEM="block", DEVTYPE="disk", DEVPATH="/devices/x/usb1/1-1/host/sdb", ID_BUS="usb",
                    ID_MODEL="DataTraveler_3.0", ID_VENDOR="Kingston")
        self.bloque(ACTION="remove", SUBSYSTEM="block", DEVTYPE="disk", DEVPATH="/devices/x/usb1/1-1/host/sdb", ID_BUS="usb",
                    ID_MODEL="DataTraveler_3.0", ID_VENDOR="Kingston")
        ev = self.escribir()
        self.assertEqual([e["que"] for e in ev], ["se enchufó el disco USB Kingston DataTraveler 3.0", "se quitó el disco USB Kingston DataTraveler 3.0"])

    def test_raton_usb_si_y_concentradores_no(self):
        self.bloque(ACTION="add", SUBSYSTEM="usb", DEVTYPE="usb_device", DEVPATH="/devices/x/usb2", ID_MODEL="xHCI Host Controller")
        self.bloque(ACTION="add", SUBSYSTEM="usb", DEVTYPE="usb_device", DEVPATH="/devices/x/usb2/2-1", ID_USB_INTERFACES=":090000:")
        self.bloque(ACTION="add", SUBSYSTEM="usb", DEVTYPE="usb_device", DEVPATH="/devices/x/usb2/2-2", ID_USB_INTERFACES=":030102:",
                    ID_VENDOR_FROM_DATABASE="Logitech, Inc.", ID_MODEL_FROM_DATABASE="M90/M100 Optical Mouse")
        self.assertEqual([e["que"] for e in self.escribir()], ["se enchufó Logitech, M90/M100 Optical Mouse"])

    def test_cargador(self):
        self.bloque(ACTION="change", SUBSYSTEM="power_supply", POWER_SUPPLY_TYPE="Mains", POWER_SUPPLY_ONLINE="0", DEVPATH="/x/AC")
        self.bloque(ACTION="change", SUBSYSTEM="power_supply", POWER_SUPPLY_TYPE="Mains", POWER_SUPPLY_ONLINE="0", DEVPATH="/x/AC")
        self.bloque(ACTION="change", SUBSYSTEM="power_supply", POWER_SUPPLY_TYPE="Mains", POWER_SUPPLY_ONLINE="1", DEVPATH="/x/AC")
        self.assertEqual([e["que"] for e in self.escribir()], ["se desenchufó el cargador", "se enchufó el cargador"])


class Red(Base):
    def test_wifi_apagado_y_prendido(self):  # criterio 8
        for l in ["NetworkManager is running", "There's no primary connection", "Connectivity is now 'none'",
                  "NetworkManager is now in the 'disconnected' state", "wlp61s0: unavailable"]:
            self.v.linea_red(l)
        self.v.agrupador.tic(todo=True)
        for l in ["wlp61s0: connecting (prepare)", "'Casa de prueba' is now the primary connection", "Connectivity is now 'full'"]:
            self.v.linea_red(l)
        self.assertEqual([e["que"] for e in self.escribir()], ["sin conexión", "conectado a Casa de prueba"])

    def test_sin_internet_mas_de_dos_minutos_es_pendiente(self):
        self.v.linea_red("Connectivity is now 'limited'")
        self.v.red_desde -= 200
        self.v.revisar_pendientes()
        self.assertIn("red", self.v.pendientes.d)
        self.v.linea_red("Connectivity is now 'full'")
        self.assertNotIn("red", self.v.pendientes.d)


class Ventanas(Base):
    def setUp(self):
        super().setUp()
        props = {"0x1": ('"xfdesktop", "Xfdesktop"', 10, "_NET_WM_WINDOW_TYPE_DESKTOP"), "0x2": ('"127.0.0.1", "nexos-panel"', 11, "_NET_WM_WINDOW_TYPE_NORMAL"),
                 "0x3": ('"mousepad", "Mousepad"', 12, "_NET_WM_WINDOW_TYPE_NORMAL"), "0x4": ('"mousepad", "Mousepad"', 12, "_NET_WM_WINDOW_TYPE_NORMAL")}

        def falso(args, **_):
            wid = args[2]
            c, pid, tipo = props[wid]
            salida = f"WM_CLASS(STRING) = {c}\n_NET_WM_PID(CARDINAL) = {pid}\n_NET_WM_WINDOW_TYPE(ATOM) = {tipo}\n"
            self.pedidos.append(args)
            return subprocess.CompletedProcess(args, 0, salida, "")
        self.pedidos = []
        self.p = mock.patch.object(V.subprocess, "run", side_effect=falso)
        self.p.start()
        os.environ["DISPLAY"] = ":9"

    def tearDown(self):
        self.p.stop()

    def test_abrir_y_cerrar_una_app_sin_titulo(self):  # criterio 5
        self.v.linea_x("_NET_CLIENT_LIST(WINDOW): window id # 0x1, 0x2")
        self.v.linea_x("_NET_CLIENT_LIST(WINDOW): window id # 0x1, 0x2, 0x3")
        self.v.linea_x("_NET_ACTIVE_WINDOW(WINDOW): window id # 0x3, 0x0")
        self.v.linea_x("_NET_CLIENT_LIST(WINDOW): window id # 0x1, 0x2, 0x3, 0x4")   # otra ventana de la misma app
        self.v.linea_x("_NET_CLIENT_LIST(WINDOW): window id # 0x1, 0x2, 0x3")
        self.v.linea_x("_NET_CLIENT_LIST(WINDOW): window id # 0x1, 0x2")
        ev = self.escribir()
        self.assertEqual([e["que"] for e in ev], ["abrió mousepad", "cerró mousepad"])
        for args in self.pedidos:
            self.assertNotIn("WM_NAME", args)
            self.assertNotIn("_NET_WM_NAME", args)
        self.assertNotIn("nexos-panel", json.dumps(ev))

    def test_minutos_de_uso_por_app(self):
        self.v.linea_x("_NET_CLIENT_LIST(WINDOW): window id # 0x3")
        self.v.linea_x("_NET_ACTIVE_WINDOW(WINDOW): window id # 0x3, 0x0")
        self.v.activa = (self.v.activa[0], self.v.activa[1] - 1500)
        self.v.cerrar_hora_de_uso(forzar=True)
        ev = self.escribir()
        self.assertEqual(ev[0]["tipo"], "uso")
        self.assertEqual(ev[0]["apps"], {"mousepad": 25})


class Archivos(Base):
    def test_descarga_con_nombre_tamano_y_tipo_sin_contenido(self):  # criterio 10
        desc = os.path.join(self.dir, "Descargas")
        os.makedirs(desc)
        ruta = os.path.join(desc, "informe.pdf")
        with open(ruta, "w") as f:
            f.write("CONTENIDO-SECRETO-DEL-ARCHIVO " * 100)
        self.v.archivos = {desc: {ruta: (0.0, desc)}}
        self.v.revisar_archivos(10.0)
        ev = self.escribir()
        self.assertEqual((ev[0]["nombre"], ev[0]["tipo_archivo"], ev[0]["carpeta"]), ("informe.pdf", "PDF", "Descargas"))
        self.assertEqual(ev[0]["bytes"], os.path.getsize(ruta))
        for n in os.listdir(self.carpeta):
            with open(os.path.join(self.carpeta, n), "rb") as f:
                self.assertNotIn(b"CONTENIDO-SECRETO", f.read())

    def test_firefox_espera_al_archivo_de_verdad(self):
        desc = os.path.join(self.dir, "Descargas")
        os.makedirs(desc)
        ruta = os.path.join(desc, "foto.jpg")
        open(ruta, "w").close()
        open(ruta + ".part", "w").close()
        self.v.archivos = {desc: {ruta: (0.0, desc)}}
        self.v.revisar_archivos(10.0)
        self.assertEqual(self.escribir(), [])
        os.remove(ruta + ".part")
        with open(ruta, "w") as f:
            f.write("x" * 3000)
        self.v.revisar_archivos(20.0)
        self.assertEqual(self.escribir()[0]["bytes"], 3000)

    def test_muchos_archivos_juntos_son_una_linea(self):
        desc = os.path.join(self.dir, "Documentos")
        os.makedirs(desc)
        rutas = {}
        for i in range(12):
            r = os.path.join(desc, f"f{i}.txt")
            open(r, "w").close()
            rutas[r] = (0.0, desc)
        self.v.archivos = {desc: rutas}
        self.v.revisar_archivos(10.0)
        ev = self.escribir()
        self.assertEqual(len(ev), 1)
        self.assertEqual(ev[0]["cantidad"], 12)

    @unittest.skipUnless(sys.platform.startswith("linux"), "inotify es de Linux")
    def test_inotify_de_verdad(self):
        desc = os.path.join(self.dir, "Descargas")
        os.makedirs(os.path.join(desc, "sub"))
        ino = V.Inotify()
        ino.mirar(desc, V.IN_CLOSE_WRITE | V.IN_MOVED_TO, ("archivos", desc, 0))
        with open(os.path.join(desc, "a.zip.crdownload"), "w") as f:
            f.write("x")
        os.rename(os.path.join(desc, "a.zip.crdownload"), os.path.join(desc, "a.zip"))
        nombres = [(n, bool(m & V.IN_MOVED_TO)) for _, _, n, m in ino.leer()]
        self.assertIn(("a.zip", True), nombres)
        os.close(ino.fd)


class Instalaciones(Base):
    def perfil(self, carpeta, n, paquetes):
        gen = os.path.join(self.dir, "store", f"perfil-{n}")
        os.makedirs(os.path.join(gen, "bin"), exist_ok=True)
        with open(os.path.join(gen, "manifest.json"), "w") as f:
            json.dump({"version": 3, "elements": {p: {"active": True, "storePaths": [f"/nix/store/x-{p}"]} for p in paquetes}}, f)
        os.makedirs(carpeta, exist_ok=True)
        link = os.path.join(carpeta, f"profile-{n}-link")
        os.symlink(gen, link)
        tmp = os.path.join(carpeta, "profile.tmp")
        os.symlink(f"profile-{n}-link", tmp)
        os.replace(tmp, os.path.join(carpeta, "profile"))

    def sistema(self, carpeta, n, apps):
        gen = os.path.join(self.dir, "store", f"sistema-{n}")
        os.makedirs(os.path.join(gen, "sw", "share", "applications"), exist_ok=True)
        for a in apps:
            open(os.path.join(gen, "sw", "share", "applications", a + ".desktop"), "w").close()
        os.makedirs(carpeta, exist_ok=True)
        os.symlink(gen, os.path.join(carpeta, f"system-{n}-link"))
        tmp = os.path.join(carpeta, "system.tmp")
        os.symlink(f"system-{n}-link", tmp)
        os.replace(tmp, os.path.join(carpeta, "system"))

    def test_nix_profile_install_y_remove(self):  # criterio 6
        u, s = os.path.join(self.dir, "perfiles-u"), os.path.join(self.dir, "perfiles-s")
        self.sistema(s, 96, ["firefox"])
        with mock.patch.dict(os.environ, {"NEXOS_VIGIA_PERFILES": f"{u}:{s}"}), mock.patch.object(self.v, "pedir_inventario") as inv:
            self.v.revisar_perfiles(inicio=True)
            self.assertEqual(self.escribir(), [], "la primera vez es la base: no hay cambios")
            self.perfil(u, 1, ["hello"])
            self.v.revisar_perfiles()
            self.perfil(u, 2, [])
            self.v.revisar_perfiles()
            self.sistema(s, 97, ["firefox", "gimp"])
            self.v.revisar_perfiles()
            self.assertEqual(inv.call_count, 3, "el inventario se rearma cuando algo cambia")
        self.assertEqual([e["que"] for e in self.escribir()], ["instalado a mano: hello (nix profile)", "quitado a mano: hello (nix profile)",
                                                            "el sistema pasó a la generación 97 (antes 96); apps nuevas: gimp"])

    def test_lo_instalado_con_el_vigia_apagado_entra_al_arrancar(self):
        u, s = os.path.join(self.dir, "pu"), os.path.join(self.dir, "ps")
        os.makedirs(u)
        with mock.patch.dict(os.environ, {"NEXOS_VIGIA_PERFILES": f"{u}:{s}"}), mock.patch.object(self.v, "pedir_inventario"):
            self.v.revisar_perfiles(inicio=True)
            self.perfil(u, 1, ["hello"])
            self.v.revisar_perfiles(inicio=True)
        self.assertEqual(self.escribir()[0]["que"], "instalado a mano: hello (nix profile)")

    def test_otros_instaladores(self):
        b = os.path.join(CASA, ".local", "bin")
        os.makedirs(b, exist_ok=True)
        self.v.revisar_instaladores(inicio=True)
        open(os.path.join(b, "herramienta"), "w").close()
        self.v.revisar_instaladores()
        os.remove(os.path.join(b, "herramienta"))
        self.assertEqual(self.escribir()[0]["que"], "nuevo en ~/.local/bin: herramienta")


class DiscoYBateria(Base):
    def disco(self, pct):
        bloques = 1000
        libres = bloques - pct * 10
        st = os.statvfs_result((4096, 4096, bloques, libres, libres, 0, 0, 0, 0, 255))
        return mock.patch.object(V.os, "statvfs", return_value=st)

    def test_disco_al_91_cruza_avisa_una_vez_y_se_cierra_al_liberar(self):  # criterios 11 y 24
        with mock.patch.dict(os.environ, {"NEXOS_VIGIA_DISCOS": "/"}):
            with self.disco(91):
                self.v.revisar_disco()
                self.v.revisar_disco()
            self.assertEqual(self.v.pendientes.d["disco:/"]["grav"], "aviso")
            self.assertEqual(self.v.pendientes.d["disco:/"]["veces"], 1, "un estado no se cuenta en cada vuelta")
            self.v.avisos.tic(10_000)
            with self.disco(92):
                self.v.revisar_disco()
            self.v.avisos.tic(20_000)
            self.assertEqual(len(self.enviados), 1, "uno por problema")
            with self.disco(60):
                self.v.revisar_disco()
            self.assertNotIn("disco:/", self.v.pendientes.d)
            with self.disco(91):
                self.v.revisar_disco()
            self.v.avisos.tic(30_000)
            self.assertEqual(len(self.enviados), 2, "resuelto y vuelto a pasar: avisa de nuevo")
        que = [e["que"] for e in self.escribir()]
        self.assertTrue(que[0].startswith("disco / al 91 %"), que)
        self.assertIn("disco / bajó al 60 %: resuelto", que)
        self.assertTrue(any(e.get("resuelto") == "disco:/" for e in eventos(self.carpeta)), "el cierre lleva la clave del asunto")
        with open(os.path.join(self.carpeta, "pendientes.json")) as f:
            self.assertIn("disco:/", json.load(f)["abiertos"])

    def test_bateria_al_10_sin_enchufe(self):
        base = os.path.join(self.dir, "power")
        for n, d in {"AC": {"type": "Mains", "online": "0"}, "BAT0": {"type": "Battery", "capacity": "21", "status": "Discharging"}}.items():
            os.makedirs(os.path.join(base, n))
            for k, v in d.items():
                with open(os.path.join(base, n, k), "w") as f:
                    f.write(v + "\n")
        with mock.patch.dict(os.environ, {"NEXOS_VIGIA_ENERGIA": base}):
            self.v.revisar_bateria()
            for nivel in ("19", "9"):
                with open(os.path.join(base, "BAT0", "capacity"), "w") as f:
                    f.write(nivel)
                self.v.revisar_bateria()
            self.assertIn("bateria", self.v.pendientes.d)
            self.v.avisos.tic(10_000)
            with open(os.path.join(base, "AC", "online"), "w") as f:
                f.write("1")
            self.v.revisar_bateria()
        self.assertNotIn("bateria", self.v.pendientes.d)
        self.assertEqual(self.enviados, ["La batería está al 9 %. Enchufa el cargador."])
        self.assertEqual([e["que"] for e in self.escribir()][:2], ["batería al 19 % sin enchufe", "batería al 9 % sin enchufe"])


class TopesYAjustes(Base):
    def test_tope_de_1_mb_con_10000_eventos(self):  # criterio 17
        b = V.Bitacora(self.carpeta, tope=1 * V.MB)
        for i in range(10_000):
            b.escribir({"t": V.ahora_ms(), "tipo": "error", "que": f"evento de prueba número {i} " + "x" * 120, "grav": "novedad"})
        total = sum(os.path.getsize(os.path.join(self.carpeta, n)) for n in os.listdir(self.carpeta))
        self.assertLessEqual(total, 1 * V.MB)
        ev = eventos(self.carpeta)
        self.assertTrue(ev[-1]["que"].startswith("evento de prueba número 9999"), "quedan los más nuevos")
        self.assertTrue(any("por el tope" in e["que"] for e in ev))

    def test_30_dias_y_comprimidos_a_los_2(self):
        b = V.Bitacora(self.carpeta)
        ahora = time.time()
        for d in (0, 1, 2, 5, 31, 40):
            t = int((ahora - d * 86400) * 1000)
            b.escribir({"t": t, "tipo": "x", "que": f"hace {d} días", "grav": "info"})
        b.rotar(ahora)
        nombres = sorted(os.listdir(self.carpeta))
        self.assertEqual(sum(n.endswith(".gz") for n in nombres), 2, nombres)
        self.assertEqual(sorted(e["que"] for e in eventos(self.carpeta)), ["hace 0 días", "hace 1 días", "hace 2 días", "hace 5 días"])
        # Un evento atrasado de un día ya comprimido se suma al .gz sin perder lo que había.
        b.escribir({"t": int((ahora - 5 * 86400) * 1000), "tipo": "x", "que": "atrasado", "grav": "info"})
        b.rotar(ahora)
        self.assertIn("atrasado", [e["que"] for e in eventos(self.carpeta)])
        self.assertIn("hace 5 días", [e["que"] for e in eventos(self.carpeta)])

    def test_tope_de_20_lineas_por_minuto(self):
        for i in range(30):
            self.v.evento("error", f"distinto {chr(65 + i)}", "novedad", t=T0 + i)
        self.v.evento("memoria", "falta de memoria", "aviso", t=T0 + 40)
        ev = [e for e in self.escribir()]
        todos = eventos(self.carpeta)
        self.assertEqual(len([e for e in ev if e["tipo"] == "error"]), 20)
        self.assertTrue(any(e["tipo"] == "memoria" for e in ev), "un aviso no se descarta")
        self.assertTrue(any(e["que"] == "se descartaron 10 eventos (tope de 20 por minuto)" for e in todos))

    def test_apagado_no_escribe_nada(self):  # criterio 16
        with open(self.config, "w") as f:
            json.dump({"version": 1, "activo": False}, f)
        v = V.Vigia(os.path.join(self.dir, "m2"), self.compartido, os.path.join(self.dir, "e2"), enviar=lambda t: True)
        v.linea_journal(entrada(T0, PRIORITY=3, SYSLOG_IDENTIFIER="u", MESSAGE="no debe quedar"))
        v.evento("usb", "se enchufó algo", "novedad")
        v.agrupador.tic(todo=True)
        self.assertEqual(eventos(os.path.join(self.dir, "m2")), [])

    def test_ajustes_del_nucleo_sin_archivo_o_raro_queda_prendido(self):
        for contenido in (None, "no es json", json.dumps({"version": 2, "activo": False}), json.dumps({"version": 1, "activo": "no"})):
            if contenido is None:
                if os.path.exists(self.config):
                    os.remove(self.config)
            else:
                with open(self.config, "w") as f:
                    f.write(contenido)
            self.assertTrue(self.v.leer_config()["activo"], contenido)
        otro = os.path.join(self.dir, "ajeno.json")
        with open(otro, "w") as f:
            json.dump({"version": 1, "activo": False}, f)
        os.remove(self.config)
        os.symlink(otro, self.config)
        self.assertTrue(self.v.leer_config()["activo"], "un enlace no es del núcleo")

    def test_borrar_lo_anotado_a_pedido_una_vez_y_con_constancia(self):
        b = self.v.bitacora
        ahora = time.time()
        dias = [time.strftime("%Y-%m-%d", time.localtime(ahora - d * 86400)) for d in (0, 1, 3)]
        for d in (0, 1, 3):
            b.escribir({"t": int((ahora - d * 86400) * 1000), "tipo": "x", "que": f"hace {d}", "grav": "info"})
        b.rotar(ahora)
        with open(os.path.join(self.compartido, "vigia-borrar.json"), "w") as f:
            json.dump({"version": 1, "pedidos": [{"borrar": dias[1], "pedido": "2026-12-10T15:00:00-04:00"}]}, f)
        self.v.revisar_borrados()
        self.v.agrupador.tic(todo=True)
        self.assertEqual(sorted(e["que"] for e in eventos(self.carpeta) if e["tipo"] == "x"), ["hace 0", "hace 3"])
        with open(os.path.join(self.carpeta, "borrados.json")) as f:
            hechos = json.load(f)["hechos"]
        self.assertEqual([(h["borrar"], h["archivos"]) for h in hechos], [(dias[1], 1)])
        self.assertTrue(any(e.get("borrado") == dias[1] for e in eventos(self.carpeta)), "queda dicho en la bitácora")
        # Otra vez el mismo archivo (el vigía lo relee): no se repite. Uno nuevo de "todo" borra los días, no el estado.
        self.v._mtime_borrar = None
        self.v.revisar_borrados()
        with open(os.path.join(self.compartido, "vigia-borrar.json"), "w") as f:
            json.dump({"version": 1, "pedidos": [{"borrar": dias[1], "pedido": "2026-12-10T15:00:00-04:00"},
                                                 {"borrar": "todo", "pedido": "2026-12-10T16:00:00-04:00"}, {"borrar": "../x", "pedido": "y"}]}, f)
        self.v.pendientes.abrir("disco:/", "disco", "disco / al 91 %", "aviso", V.ahora_ms(), contar=False)
        self.v.revisar_borrados()
        self.v.agrupador.tic(todo=True)
        self.assertEqual([e["tipo"] for e in eventos(self.carpeta)], ["vigia"], "solo queda la constancia de hoy")
        self.assertEqual(sorted(os.listdir(self.carpeta)), sorted(["borrados.json", "pendientes.json", V._dia(V.ahora_ms()) + ".jsonl"]))
        with open(os.path.join(self.carpeta, "borrados.json")) as f:
            self.assertEqual([h["borrar"] for h in json.load(f)["hechos"]], [dias[1], "todo"])

    def test_permisos_para_que_lo_lea_el_nucleo(self):
        self.v.evento("usb", "se enchufó algo", "novedad")
        self.escribir()
        self.v.pendientes.guardar()
        self.assertEqual(os.stat(self.carpeta).st_mode & 0o777, 0o750)
        for n in os.listdir(self.carpeta):
            self.assertEqual(os.stat(os.path.join(self.carpeta, n)).st_mode & 0o777, 0o640, n)

    def test_avisos_juntos_y_uno_cada_10_minutos(self):
        a = V.Avisos(lambda t: self.enviados.append(t) or True, cada_s=600)
        a.pedir("disco:/", "El disco está al 91 %.")
        self.assertEqual(a.tic(1000), ["disco:/"])
        a.pedir("memoria", "Faltó memoria.")
        a.pedir("bateria", "La batería está al 9 %.")
        self.assertEqual(a.tic(1100), [])
        self.assertEqual(a.tic(1700), ["memoria", "bateria"])
        self.assertEqual(self.enviados[1], "Hay 2 cosas para ver: Faltó memoria; La batería está al 9 %.")
        sin_panel = V.Avisos(lambda t: False)
        sin_panel.pedir("x", "y")
        self.assertEqual(sin_panel.tic(5000), [])
        self.assertEqual(len(sin_panel.cola), 1, "sin panel queda para la próxima vuelta")


# ---------- El servicio entero, con programas de mentira ----------

FALSO = r'''#!@PY@
import json, os, sys, time
nombre = os.path.basename(sys.argv[0])
with open(os.environ["VIGIA_FALSO_LOG"], "a") as f:
    f.write(json.dumps([nombre] + sys.argv[1:]) + "\n")
if nombre == "systemctl":
    if "show-environment" in sys.argv:
        print("DISPLAY=:9")
    elif "is-active" in sys.argv:
        print("failed")
    sys.exit(0)
if nombre == "xdg-user-dir":
    sys.exit(1)
if nombre == "journalctl" and "--follow" not in sys.argv:
    sys.exit(0)
if nombre == "xprop" and "-spy" not in sys.argv:
    sys.exit(0)
fuente = os.path.join(os.environ["VIGIA_FALSO_DIR"], nombre + ".txt")
despues = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--after-cursor=")), None)
if os.environ.get("VIGIA_FALSO_MUERE") == nombre:
    sys.exit(1)
visto = 0
if "--lines=0" in sys.argv:  # solo lo nuevo, como journalctl -n 0 -f
    try:
        visto = len(open(fuente).read().splitlines())
    except OSError:
        pass
saltando = despues is not None
while True:
    try:
        lineas = open(fuente).read().splitlines()
    except OSError:
        lineas = []
    for l in lineas[visto:]:
        if saltando:
            if json.loads(l).get("__CURSOR") == despues:
                saltando = False
            continue
        sys.stdout.write(l + "\n")
        sys.stdout.flush()
    visto = len(lineas)
    time.sleep(0.1)
'''


class AuditoriaFinal(Base):
    """Auditoría final del 10-dic: M1 (sudo sin la orden; nombres de archivos opcionales), B4 (comprimir sin duplicar) y el
    nivel rojo en pendientes.json (punto 12 del cierre)."""

    def test_de_un_sudo_queda_el_hecho_sin_la_orden(self):
        for i, msg in enumerate(["usuario : a password is required ; PWD=/home/usuario/proyecto ; USER=root ; COMMAND=/run/current-system/sw/bin/nexos-apply instalar gimp",
                                 "pam_unix(sudo:auth): authentication failure; logname=usuario uid=1000 euid=0 tty=/dev/pts/2 ruser=usuario rhost=  user=usuario",
                                 "usuario : command not allowed ; TTY=pts/1 ; PWD=/tmp ; USER=root ; COMMAND=/bin/cat /etc/shadow"]):
            self.v.linea_journal(entrada(T0 + i * 1000, MESSAGE=msg, SYSLOG_IDENTIFIER="sudo", PRIORITY=1))
        self.v.linea_journal(entrada(T0 + 5000, MESSAGE="==== AUTHENTICATING FOR org.freedesktop.systemd1.manage-units ==== COMMAND=/usr/bin/x CWD=/home/usuario/secreto",
                                     SYSLOG_IDENTIFIER="pkexec", PRIORITY=3))
        ev = self.escribir()
        texto = json.dumps(ev, ensure_ascii=False)
        for dato in ("COMMAND", "PWD", "CWD", "nexos-apply", "/home/usuario", "shadow", "pts/", "logname", "secreto"):
            self.assertNotIn(dato, texto, dato)
        que = [e["que"] for e in ev]
        self.assertIn("un sudo falló: pedía la clave", que)
        self.assertIn("un sudo falló: la clave no era correcta", que)
        self.assertIn("un sudo falló: no tenía permiso", que)
        self.assertIn("un pkexec falló", que)

    def test_sin_nombres_de_archivos_queda_la_carpeta_el_tipo_y_el_tamano(self):
        with open(self.config, "w") as f:
            json.dump({"version": 1, "activo": True, "nombres_archivos": False}, f)
        self.v.cfg = self.v.leer_config()
        desc = os.path.join(self.dir, "Descargas")
        os.makedirs(desc)
        ruta = os.path.join(desc, "pasaporte-de-fulana.pdf")
        with open(ruta, "wb") as f:
            f.write(b"x" * 2_100_000)
        self.v.archivos = {desc: {ruta: (0.0, desc)}}
        self.v.revisar_archivos(10.0)
        muchos = {os.path.join(desc, f"secreto-{i}.txt"): (0.0, desc) for i in range(7)}
        for r in muchos:
            open(r, "w").write("x")
        self.v.archivos = {desc: muchos}
        self.v.revisar_archivos(20.0)
        ev = self.escribir()
        self.assertEqual(ev[0]["que"], "archivo nuevo en Descargas (PDF, 2,0 MB)", ev[0]["que"])
        self.assertTrue(ev[1]["que"].startswith("7 archivos nuevos en Descargas ("), ev[1]["que"])
        self.assertNotIn("pasaporte", json.dumps(ev))
        self.assertNotIn("secreto", json.dumps(ev))
        # De fábrica (sin el campo), con nombres.
        with open(self.config, "w") as f:
            json.dump({"version": 1, "activo": True}, f)
        self.assertTrue(self.v.leer_config()["nombres_archivos"])

    def test_comprimir_cortado_a_mitad_no_duplica_el_dia(self):
        b = V.Bitacora(self.carpeta)
        ahora = time.time()
        t = int((ahora - 5 * 86400) * 1000)
        for i in range(3):
            b.escribir({"t": t + i, "tipo": "x", "que": f"evento {i}", "grav": "info"})
        dia = V._dia(t)
        jsonl = os.path.join(self.carpeta, dia + ".jsonl")
        # El vigía murió después de escribir el .gz y antes de borrar el .jsonl (y dejó un temporal de otra vuelta).
        with open(jsonl, "rb") as f, gzip.open(jsonl + ".gz", "wb") as g:
            g.write(f.read())
        open(jsonl + ".gz.tmp", "wb").write(b"basura")
        b.rotar(ahora)
        self.assertEqual(sorted(e["que"] for e in eventos(self.carpeta)), ["evento 0", "evento 1", "evento 2"], "sin repetir")
        self.assertEqual(sorted(os.listdir(self.carpeta)), [dia + ".jsonl.gz"])
        # Un .gz cortado a la mitad (de las versiones que sumaban miembros): queda lo que se pudo leer y lo nuevo.
        with open(jsonl + ".gz", "rb") as f:
            entero = f.read()
        with open(jsonl + ".gz", "wb") as f:
            f.write(entero[: len(entero) - 6])
        b.escribir({"t": t + 9, "tipo": "x", "que": "atrasado", "grav": "info"})
        b.rotar(ahora)
        self.assertIn("atrasado", [e["que"] for e in eventos(self.carpeta)])

    def test_nivel_rojo_con_el_disco_al_97_y_un_servicio_de_nexos_que_no_volvio(self):
        bloques = 1000

        def disco(pct):
            libres = bloques - pct * 10
            return mock.patch.object(V.os, "statvfs", return_value=os.statvfs_result((4096, 4096, bloques, libres, libres, 0, 0, 0, 0, 255)))

        with mock.patch.dict(os.environ, {"NEXOS_VIGIA_DISCOS": "/"}):
            with disco(92):
                self.v.revisar_disco()
            self.assertNotIn("nivel", self.v.pendientes.d["disco:/"], "al 92 %, aviso pero no rojo")
            with disco(97):
                self.v.revisar_disco()
            with open(os.path.join(self.carpeta, "pendientes.json")) as f:
                self.assertEqual(json.load(f)["abiertos"]["disco:/"]["nivel"], "rojo")
            with disco(93):
                self.v.revisar_disco()
            self.assertNotIn("nivel", self.v.pendientes.d["disco:/"], "al bajar del 97 %, deja de ser rojo")
        with mock.patch.object(self.v, "ultimas_lineas", return_value=[]):
            self.v.linea_journal(entrada(V.ahora_ms() - 120_000, MESSAGE_ID=V.UNIDAD_FALLO, USER_UNIT="nexos-oido.service", UNIT_RESULT="signal"))
        self.assertNotIn("nivel", self.v.pendientes.d["servicio:u:nexos-oido.service"], "recién caído: puede volver solo")
        with mock.patch.object(V, "_estado_unidad", return_value="failed"):
            self.v.revisar_pendientes()
        self.assertEqual(self.v.pendientes.d["servicio:u:nexos-oido.service"]["nivel"], "rojo")


class PanelFalso(http.server.BaseHTTPRequestHandler):
    recibidos = []

    def do_POST(self):
        cuerpo = self.rfile.read(int(self.headers["Content-Length"]))
        PanelFalso.recibidos.append((self.path, self.headers.get("X-Nexos-Token"), json.loads(cuerpo)))
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *a):
        pass


class Servicio(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.mkdtemp(dir=_TMP)
        self.bin = os.path.join(self.dir, "bin")
        self.fal = os.path.join(self.dir, "fal")
        self.carpeta = os.path.join(self.dir, "maquina")
        for d in (self.bin, self.fal, os.path.join(self.dir, "rt", "nexos")):
            os.makedirs(d)
        for n in ("journalctl", "udevadm", "nmcli", "xprop", "systemctl", "xdg-user-dir"):
            with open(os.path.join(self.bin, n), "w") as f:
                f.write(FALSO.replace("@PY@", sys.executable))
            os.chmod(os.path.join(self.bin, n), 0o755)
        self.log = os.path.join(self.dir, "llamadas.log")
        os.makedirs(os.path.join(self.dir, "compartido"))
        self.config = os.path.join(self.dir, "compartido", "vigia-ajustes.json")
        self.proc = None
        self.http = None

    def tearDown(self):
        self.parar()
        if self.http:
            self.http.shutdown()

    def env(self, **extra):
        e = {"PATH": f"{self.bin}:/usr/bin:/bin", "HOME": CASA, "NEXOS_VIGIA_DIR": self.carpeta, "NEXOS_VIGIA_COMPARTIDO": os.path.join(self.dir, "compartido"),
             "NEXOS_VIGIA_ESTADO": os.path.join(self.dir, "estado"),
             "VIGIA_FALSO_DIR": self.fal, "VIGIA_FALSO_LOG": self.log, "NEXOS_VIGIA_QUIETO_S": "0.5", "NEXOS_VIGIA_CARPETAS": "",
             "NEXOS_VIGIA_PERFILES": f"{os.path.join(self.dir, 'pu')}:", "NEXOS_VIGIA_DISCOS": "", "NEXOS_VIGIA_ENERGIA": "/nada",
             "XDG_RUNTIME_DIR": os.path.join(self.dir, "rt"), "NEXOS_PUERTO": "1", "PYTHONDONTWRITEBYTECODE": "1"}
        e.update(extra)
        return e

    def arrancar(self, **extra):
        self.proc = subprocess.Popen([sys.executable, "-I", SCRIPT], env=self.env(**extra), stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)

    def parar(self):
        if self.proc and self.proc.poll() is None:
            self.proc.send_signal(signal.SIGTERM)
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
                self.proc.wait()
        if self.proc and self.proc.stderr:
            err = self.proc.stderr.read().decode()
            self.proc.stderr.close()
            self.assertNotIn("Traceback", err, err)
        self.proc = None

    def agregar(self, nombre, *lineas):
        with open(os.path.join(self.fal, nombre + ".txt"), "a") as f:
            for l in lineas:
                f.write(l + "\n")

    def esperar(self, cond, tope=8.0):
        fin = time.time() + tope
        while time.time() < fin:
            ev = eventos(self.carpeta) if os.path.isdir(self.carpeta) else []
            if cond(ev):
                return ev
            time.sleep(0.1)
        self.fail(f"no pasó a tiempo; bitácora: {eventos(self.carpeta) if os.path.isdir(self.carpeta) else None}")

    def test_prendido_de_fabrica_y_lo_de_mientras_estaba_parado(self):  # criterios 1, 2 y 18
        self.agregar("journalctl", entrada(T0, "c1", PRIORITY=3, SYSLOG_IDENTIFIER="u", MESSAGE="antes de arrancar"))
        self.arrancar()
        ev = self.esperar(lambda ev: any(e["que"] == "antes de arrancar" for e in ev))
        self.assertTrue(any(e["tipo"] == "vigia" and "arrancó" in e["que"] for e in ev), "hay bitácora del día al arrancar")
        inicio = time.time()
        self.agregar("journalctl", entrada(V.ahora_ms(), "c2", MESSAGE_ID=V.UNIDAD_FALLO, USER_UNIT="prueba.service", UNIT_RESULT="exit-code"))
        self.esperar(lambda ev: any("prueba.service falló" in e["que"] for e in ev), tope=5)
        self.assertLess(time.time() - inicio, 5, "criterio 2: en 5 s")
        self.parar()
        with open(os.path.join(self.dir, "estado", "cursor.json")) as f:
            self.assertEqual(json.load(f)["cursor"], "c2")
        # Parado: un error. Al arrancar aparece con su hora real.
        t_parado = V.ahora_ms() - 30_000
        self.agregar("journalctl", entrada(t_parado, "c3", PRIORITY=3, SYSLOG_IDENTIFIER="u", MESSAGE="mientras estaba parado"))
        self.arrancar()
        ev = self.esperar(lambda ev: any(e["que"] == "mientras estaba parado" for e in ev))
        self.assertEqual([e["t"] for e in ev if e["que"] == "mientras estaba parado"], [t_parado])
        self.assertEqual(len([e for e in ev if e["que"] == "antes de arrancar"]), 1, "lo ya leído no se repite")
        with open(self.log) as f:
            llamadas = [json.loads(l) for l in f]
        seguir = [c for c in llamadas if c[0] == "journalctl" and "--follow" in c]
        self.assertIn("--boot", seguir[0], "la primera vez: desde el arranque")
        self.assertIn("--after-cursor=c2", seguir[-1])
        self.assertTrue(all(any(a.startswith("--output-fields=") for a in c) for c in seguir), "solo los campos que usa (sin COREDUMP_ENVIRON)")
        self.assertEqual(os.stat(self.carpeta).st_mode & 0o777, 0o750)

    def test_apagado_y_prendido_desde_ajustes(self):  # criterio 16
        with open(self.config, "w") as f:
            json.dump({"version": 1, "activo": False}, f)
        self.agregar("journalctl", entrada(V.ahora_ms(), "c1", PRIORITY=3, SYSLOG_IDENTIFIER="u", MESSAGE="con el vigía apagado"))
        self.arrancar()
        time.sleep(2)
        self.assertEqual(eventos(self.carpeta), [])
        with open(self.config, "w") as f:
            json.dump({"version": 1, "activo": True}, f)
        if not sys.platform.startswith("linux"):
            self.proc.send_signal(signal.SIGHUP)   # en Linux lo ve inotify sobre compartido/, sin señal
        ev = self.esperar(lambda ev: any("se prendió de nuevo" in e["que"] for e in ev))
        time.sleep(1)
        self.assertFalse(any(e["que"] == "con el vigía apagado" for e in eventos(self.carpeta)), "lo de mientras estaba apagado no se anota")
        with open(self.log) as f:
            self.assertTrue(any("--lines=0" in json.loads(l) for l in f))

    def test_escucha_que_se_corta_vuelve_y_queda_anotado(self):
        self.arrancar(VIGIA_FALSO_MUERE="nmcli", NEXOS_VIGIA_FUENTES="journal,red")
        self.esperar(lambda ev: any("se cortó la escucha de red" in e["que"] for e in ev))
        self.assertIsNone(self.proc.poll(), "el vigía sigue andando")

    def test_aviso_en_la_isla_con_la_clave_interna(self):
        self.http = http.server.HTTPServer(("127.0.0.1", 0), PanelFalso)
        threading.Thread(target=self.http.serve_forever, daemon=True).start()
        with open(os.path.join(self.dir, "rt", "nexos", "token"), "w") as f:
            f.write("clave-de-prueba\n")
        PanelFalso.recibidos = []
        self.arrancar(NEXOS_PUERTO=str(self.http.server_address[1]), NEXOS_VIGIA_FUENTES="journal")
        self.agregar("journalctl", entrada(V.ahora_ms(), "c1", PRIORITY=3, _TRANSPORT="kernel", MESSAGE="Out of memory: Killed process 5 (chromium)"))
        fin = time.time() + 8
        while time.time() < fin and not PanelFalso.recibidos:
            time.sleep(0.1)
        self.assertEqual(len(PanelFalso.recibidos), 1)
        ruta, token, cuerpo = PanelFalso.recibidos[0]
        self.assertEqual((ruta, token), ("/api/interno/aviso", "clave-de-prueba"))
        self.assertIn("chromium", cuerpo["texto"])
        self.assertEqual(cuerpo["ver"], "/nexo/equipo", "Ver abre la app en la ficha de Nexo, Lo que sabe del equipo")


if __name__ == "__main__":
    unittest.main()
