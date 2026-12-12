"""Pruebas del instalador gráfico de NexOS sin discos ni red (auditoría C3): las cuatro preguntas, el plan del disco,
el host que se escribe y una instalación entera con el equipo simulado.

Correr: python3 -m unittest discover -s flake/instalador/grafico/pruebas -v
"""
import importlib.util
import os
import sys
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("servicio", os.path.join(AQUI, "..", "servicio.py"))
S = importlib.util.module_from_spec(_spec)
sys.modules["servicio"] = S
_spec.loader.exec_module(S)
S.LOG = os.devnull

HUELLAS = {d["path"]: d["huella"] for d in S.EquipoSimulado().discos()}


def con_red():
    e = S.EquipoSimulado()
    e.internet = True
    return e
BUENO = {"idioma": "es-PE", "teclado": "latam", "nombre": "María José Pérez", "clave": "secreto-123", "clave2": "secreto-123",
         "disco": "/dev/sda", "huella": HUELLAS["/dev/sda"], "modo": "todo", "confirmoBorrar": HUELLAS["/dev/sda"]}


class Preguntas(unittest.TestCase):
    def test_usuario_de_tu_nombre(self):
        self.assertEqual(S.usuario_de("María José Pérez"), "maria")
        self.assertEqual(S.usuario_de("  Ñandú 2"), "nandu")
        self.assertEqual(S.usuario_de("Root"), "root1")
        self.assertEqual(S.usuario_de("123"), "persona")

    def test_validar(self):
        self.assertEqual(S.validar(BUENO), [])
        malos = S.validar({**BUENO, "clave2": "otra", "confirmoBorrar": False, "idioma": "xx"})
        self.assertEqual(len(malos), 3)
        self.assertTrue(S.validar({**BUENO, "clave": "123", "clave2": "123"}))
        self.assertTrue(S.validar({**BUENO, "nombre": 'Ana"; rm'}))

    def test_idiomas_y_teclados(self):
        for i in S.IDIOMAS:
            self.assertTrue(any(t["id"] == i["teclado"] for t in S.TECLADOS), i)
            self.assertRegex(i["locale"], r"^[a-z]{2}_[A-Z]{2}\.UTF-8$")
        self.assertEqual(next(i for i in S.IDIOMAS if i["id"] == "es-PE")["zona"], "America/Lima")


class Locales(unittest.TestCase):
    def test_los_idiomas_del_instalador_estan_en_la_base(self):
        """El paquete de idiomas es uno solo para todos los equipos (nexos.nix): cada idioma ofrecido tiene que estar."""
        with open(os.path.join(AQUI, "..", "..", "..", "nexos.nix")) as f:
            base = f.read()
        for i in S.IDIOMAS:
            self.assertIn(f'"{i["locale"].split(".")[0]}"', base, i["locale"])


class Discos(unittest.TestCase):
    def setUp(self):
        self.e = S.EquipoSimulado()
        self.discos = {d["path"]: d for d in self.e.discos()}

    def test_no_ofrece_el_del_instalador_ni_los_chicos(self):
        self.assertEqual(sorted(self.discos), ["/dev/nvme0n1", "/dev/sda"])

    def test_nombre_del_disco(self):
        self.assertEqual(S.nombre_disco({"vendor": "ATA     ", "model": "Samsung SSD 860"}), "Samsung SSD 860")
        self.assertEqual(S.nombre_disco({"vendor": "0x1af4", "model": "", "path": "/dev/vda"}), "Disco virtual")
        self.assertEqual(S.nombre_disco({"model": "", "tran": "nvme", "path": "/dev/nvme0n1"}), "Disco NVMe")

    def test_espacio_libre_al_lado_de_windows(self):
        d = self.discos["/dev/nvme0n1"]
        self.assertTrue(d["windows"] and d["puedeLibre"] and d["esp"] == "/dev/nvme0n1p1")
        self.assertGreater(d["libre"], 120e9)
        self.assertFalse(self.discos["/dev/sda"]["puedeLibre"], "sin EFI no hay espacio libre que usar")

    def test_plan_todo_el_disco_uefi(self):
        p = S.plan_disco(self.discos["/dev/sda"], "todo", True)
        self.assertEqual(p["pasos"][0], ["wipefs", "-a", "/dev/sda"])
        self.assertIn(["mkfs.vfat", "-F", "32", "-n", "NEXOS_EFI", "/dev/sda1"], p["pasos"])
        self.assertIn(["mkfs.btrfs", "-f", "-L", "NEXOS", "/dev/sda2"], p["pasos"])
        self.assertEqual((p["esp"], p["raiz"]), ("/dev/sda1", "/dev/sda2"))

    def test_plan_todo_el_disco_bios(self):
        p = S.plan_disco(self.discos["/dev/sda"], "todo", False)
        self.assertIn("1:ef02", p["pasos"][2])
        self.assertEqual(p["esp"], "")
        self.assertFalse(any(c[0] == "mkfs.vfat" for c in p["pasos"]))

    def test_plan_espacio_libre_no_borra_nada(self):
        p = S.plan_disco(self.discos["/dev/nvme0n1"], "libre", True, self.e.tabla("/dev/nvme0n1"))
        self.assertFalse(any(c[0] in ("wipefs", "mkfs.vfat") or "--zap-all" in c for c in p["pasos"]), "ni se borra la tabla ni se formatea la EFI de Windows")
        nueva = p["pasos"][0]
        self.assertEqual(nueva[:2], ["sgdisk", "-n"])
        self.assertTrue(nueva[2].startswith("4:250241024:"), nueva)   # después de C:, alineado a 1 MiB
        self.assertEqual((p["esp"], p["raiz"]), ("/dev/nvme0n1p1", "/dev/nvme0n1p4"))
        with self.assertRaises(ValueError):
            S.plan_disco(self.discos["/dev/nvme0n1"], "libre", False, self.e.tabla("/dev/nvme0n1"))

    def test_bloques_libres_alineados(self):
        libres = S.bloques_libres({"firstlba": 34, "lastlba": 10_000_000, "partitions": [{"start": 2048, "size": 1000}]})
        self.assertTrue(all(a % 2048 == 0 and (b + 1) % 2048 == 0 for a, b in libres))


class Host(unittest.TestCase):
    def test_host_lleva_lo_elegido_y_nada_secreto(self):
        plan = S.plan_disco({"path": "/dev/nvme0n1", "esp": "/dev/nvme0n1p1"}, "libre", True,
                            S.EquipoSimulado().tabla("/dev/nvme0n1"))
        h = S.host_nix(BUENO, plan, "simulado-btrfs", "SIMU-LADO", True, "2026-12-09")
        for t in ['nexos.usuario = "maria";', 'i18n.defaultLocale = "es_PE.UTF-8";', 'services.xserver.xkb.layout = "latam";',
                  'users.users."maria".description = "María José Pérez";', 'subvol=@home', '/dev/disk/by-uuid/SIMU-LADO',
                  'menuentry "Windows"', f'nexos.flakeDir = "{S.RUTA_FLAKE}";']:
            self.assertIn(t, h)
        self.assertNotIn("secreto-123", h)
        self.assertNotRegex(h, r"(?i)password")
        self.assertNotIn("openssh", h)

    def test_comillas_y_dolar_no_rompen_el_nix(self):
        self.assertEqual(S.nix_texto('a"b${c}\\'), '"a\\"b\\${c}\\\\"')


class InstalacionSimulada(unittest.TestCase):
    def test_instalacion_entera(self):
        e = con_red()
        inst = S.Instalacion(e, "/nix/store/x-nexos-fuente-equipo")
        self.assertEqual(inst.empezar(dict(BUENO)), [])
        inst.hilo.join(20)
        self.assertTrue(inst.estado["listo"], inst.estado)
        cmds = [" ".join(c) for c in e.corridos]
        self.assertTrue(cmds[0].startswith("wipefs -a /dev/sda"))
        self.assertTrue(any(c.startswith("mkfs.btrfs") for c in cmds))
        self.assertTrue(any(c == "chpasswd -e -R /mnt" for c in cmds))
        self.assertTrue(any(c == "openssl passwd -6 -stdin" for c in cmds))
        self.assertTrue(any(c == "ln -sfn /etc/zoneinfo/America/Lima /mnt/etc/localtime" for c in cmds))
        self.assertFalse(any("secreto-123" in c for c in cmds), "la contraseña nunca va en los argumentos")
        self.assertIn('nexos.usuario = "maria";', inst.host_escrito)

    def test_flake_del_sistema_de_root_en_main(self):
        """C2, acordado con la rama aislamiento: /etc/nexos/flake de root, sin escritura para otros, git en main."""
        e = S.Equipo.__new__(S.Equipo)
        e.simulado = False
        corridos = []
        e.correr = lambda cmd, ver=True, entrada=None: corridos.append(cmd) or ""
        import tempfile
        from unittest import mock
        with tempfile.TemporaryDirectory() as mnt, mock.patch.object(S, "MNT", mnt):
            inst = S.Instalacion(e, "/x")
            plan = S.plan_disco({"path": "/dev/sda", "esp": ""}, "todo", True)
            inst._escribir_flake(BUENO, plan, "u-raiz", "u-esp", False)
        destino = mnt + S.RUTA_FLAKE
        self.assertEqual(S.RUTA_FLAKE, "/etc/nexos/flake")
        self.assertIn(["chown", "-R", "root:root", destino], corridos)
        self.assertIn(["chmod", "-R", "u=rwX,go=rX", destino], corridos)
        self.assertIn(["chmod", "0755", mnt + "/etc/nexos"], corridos)
        self.assertIn(["git", "-C", destino, "init", "-q", "-b", "main"], corridos)

    def test_sin_confirmar_no_empieza(self):
        inst = S.Instalacion(S.EquipoSimulado(), "/x")
        self.assertTrue(inst.empezar({**BUENO, "confirmoBorrar": False}))
        self.assertIsNone(inst.hilo)


class MemoriaYAvisos(unittest.TestCase):
    """Prueba en VM del 10-dic: con 3 GB la instalación no terminó y la pantalla quedó quieta sin decir nada."""

    def test_memoria_de_proc_meminfo(self):
        self.assertEqual(S.memoria_total("MemTotal:        3995456 kB\nMemFree: 1 kB\n"), 3995456 * 1024)
        self.assertEqual(S.memoria_total("nada"), 0)

    def test_aviso_con_menos_de_4_gb(self):
        self.assertIn("3 GB", S.aviso_memoria(3 * 1024**3))
        self.assertIn("4 GB", S.aviso_memoria(3 * 1024**3))
        # Un equipo de 4 GB muestra un poco menos (firmware y kernel): no se avisa.
        self.assertEqual(S.aviso_memoria(int(3.7 * 1024**3)), "")
        self.assertEqual(S.aviso_memoria(16 * 1024**3), "")
        self.assertEqual(S.aviso_memoria(0), "", "si no se puede leer, no se asusta a nadie")

    def test_aviso_cuando_no_pasa_nada(self):
        self.assertEqual(S.aviso_quieto(60), "")
        self.assertIn("3 minutos", S.aviso_quieto(200))
        self.assertIn("No apagues", S.aviso_quieto(200))
        self.assertIn("Revisa el cable o el WiFi", S.aviso_quieto(25 * 60))

    def test_el_avance_cuenta_el_tiempo_sin_novedades(self):
        inst = S.Instalacion(S.EquipoSimulado(), "/x")
        self.assertEqual(inst.foto()["quieto"], 0, "antes de empezar no cuenta")
        inst.avance("Instalando NexOS (puede tardar)", 40, "building '/nix/store/x-algo.drv'...")
        inst.ultimo -= 400
        f = inst.foto()
        self.assertGreaterEqual(f["quieto"], 400)
        self.assertIn("minutos", f["aviso"])
        # Una línea nueva vuelve a cero; la misma línea repetida no.
        inst.avance("Instalando NexOS (puede tardar)", 40, "building '/nix/store/x-algo.drv'...")
        self.assertGreaterEqual(inst.foto()["quieto"], 400)
        inst.avance("Instalando NexOS (puede tardar)", 41, "copying path '/nix/store/y-otro'")
        self.assertEqual(inst.foto()["aviso"], "")
        inst.estado["listo"] = True
        inst.ultimo -= 4000
        self.assertEqual(inst.foto()["quieto"], 0, "terminada, no hay nada que avisar")

    def test_sin_red_empieza_solo_y_lo_dice(self):
        """Sin internet se instala igual, sin preguntar ni frenar, con una línea que lo dice."""
        e = S.EquipoSimulado()   # de fábrica, sin red
        inst = S.Instalacion(e, "/x")
        self.assertEqual(inst.empezar(dict(BUENO)), [])
        inst.hilo.join(30)
        self.assertTrue(inst.estado["listo"], inst.estado)
        self.assertEqual(inst.foto()["nota"], S.NOTA_SIN_RED)
        self.assertFalse(hasattr(S, "SIN_INTERNET"))

    def test_con_red_sin_nota(self):
        inst = S.Instalacion(con_red(), "/x")
        self.assertEqual(inst.empezar(dict(BUENO)), [])
        inst.hilo.join(30)
        self.assertEqual(inst.foto()["nota"], "")

    def test_la_pagina_no_pregunta_por_internet(self):
        """Los mismos pasos con red y sin ella: no hay paso del WiFi ni nada que tocar para seguir sin internet."""
        html = open(os.path.join(AQUI, "..", "ui", "index.html"), encoding="utf-8").read()
        app = open(os.path.join(AQUI, "..", "ui", "app.ts"), encoding="utf-8").read()
        self.assertNotIn("hace falta internet", html.lower())
        self.assertNotIn("p-wifi", html)
        self.assertNotIn('"wifi"', app)
        self.assertIn('const ORDEN = ["idioma", "nombre", "clave", "disco"];', app)
        self.assertIn('id="nota"', html)
        self.assertIn('id="aviso-memoria"', html)
        self.assertIn('id="aviso-quieto"', html)

    def test_claude_code_no_se_baja_al_instalar(self):
        # Motores a pedido (10-dic): ni la pantalla ni el servicio hablan de bajar Claude Code o Codex al instalar.
        for f in ("servicio.py", os.path.join("ui", "index.html"), os.path.join("ui", "app.ts")):
            t = open(os.path.join(AQUI, "..", f), encoding="utf-8").read()
            self.assertNotIn("Bajando Claude Code", t, f)
            self.assertNotIn("400 MB", t, f)
        self.assertFalse(hasattr(S, "PASOS_LARGOS"))

    def nixos_install(self, internet: bool) -> str:
        visto = {}

        class P:
            stdout = iter(["installation finished!\n"])

            def __init__(self, args, **kw):
                visto["args"] = args

            def wait(self):
                return 0
        original = S.subprocess.Popen
        S.subprocess.Popen = P
        e = S.Equipo()
        e.hay_internet = lambda: internet
        try:
            e.instalar("/x", lambda l: None)
        finally:
            S.subprocess.Popen = original
        return visto["args"]

    def test_nix_no_queda_colgado_en_una_descarga(self):
        a = " ".join(self.nixos_install(True))
        self.assertIn("--option connect-timeout 20", a)
        self.assertIn("--option stalled-download-timeout 120", a)
        self.assertNotIn("substituters", a, "con red, como siempre")
        self.assertIn("--option fallback true", a, "si la red se cae a mitad de camino, lo que falta sale de la ISO")

    def test_sin_red_nix_no_busca_afuera(self):
        args = self.nixos_install(False)
        i = args.index("substituters")
        # nixos-install pone --extra-substituters auto?trusted=1 antes: con "" se borraba también la tienda de la ISO.
        self.assertEqual(args[i - 1:i + 2], ["--option", "substituters", "auto?trusted=1"], "solo la tienda de la ISO")
        # Sin placa de red Nix apaga la sustitución por su cuenta: se la vuelve a prender (si no, va a GitHub).
        j = args.index("substitute")
        self.assertEqual(args[j - 1:j + 2], ["--option", "substitute", "true"])


class ModelosDeFabrica(unittest.TestCase):
    """La IA local y la voz que trae la ISO (modelos-de-fabrica.nix) y cómo las copia el instalador."""

    def test_los_mismos_archivos_que_nexos_modelos(self):
        nix = open(os.path.join(AQUI, "..", "modelos-de-fabrica.nix"), encoding="utf-8").read()
        py = open(os.path.join(AQUI, "..", "..", "..", "panel", "scripts", "nexos-modelos.py"), encoding="utf-8").read()
        import re
        shas = re.findall(r'"([0-9a-f]{64})"', py)
        self.assertEqual(len(shas), 3)
        for sha in shas:
            self.assertIn(sha, nix)
        for nombre in ("ggml-small-q5_1.bin", "es_MX-ald-medium.onnx", "es_MX-ald-medium.onnx.json"):
            self.assertIn(nombre, nix)

    def test_el_modelo_es_el_de_fabrica_y_esta_fijado(self):
        import hashlib
        import json
        datos = open(os.path.join(AQUI, "..", "qwen3.5-4b.manifest"), "rb").read()
        # El "digest" que muestra Ollama para qwen3.5:4b (el mismo manifiesto que 4b-q4_K_M).
        self.assertEqual(hashlib.sha256(datos).hexdigest(), "d8b0f5e9760cd1682034f292d7ef72ec46f432149be0df7574bf2d6e92e38c04")
        m = json.loads(datos)
        self.assertEqual(len(m["layers"]), 5)
        self.assertTrue(all(c["digest"].startswith("sha256:") for c in [m["config"], *m["layers"]]))
        panel = open(os.path.join(AQUI, "..", "..", "..", "panel.nix"), encoding="utf-8").read()
        self.assertIn('default = "qwen3.5:4b"', panel, "el manifiesto va como qwen3.5/4b: el modelo que elige el panel")

    def test_pasos_de_la_copia(self):
        pasos = S.pasos_modelos("/nix/store/x-modelos", "/mnt", "ana", 1000, 100, True)
        planos = [" ".join(p) for p in pasos]
        self.assertIn("cp -rL --no-preserve=mode,ownership /nix/store/x-modelos/ollama/. /mnt/var/lib/private/ollama/models/", planos)
        self.assertIn("chmod 0700 /mnt/var/lib/private", planos)
        self.assertIn("cp -rL --no-preserve=mode,ownership /nix/store/x-modelos/whisper /nix/store/x-modelos/voz "
                      "/mnt/home/ana/.local/share/nexos/", planos)
        self.assertEqual(planos[-1], "chown -R 1000:100 /mnt/home/ana/.local")
        self.assertFalse(any("chown 1000:100 /mnt/home/ana" == p for p in planos), "la casa ya existe: no se toca")
        sin_casa = [" ".join(p) for p in S.pasos_modelos("/m", "/mnt", "ana", 1000, 100, False)]
        self.assertIn("chown 1000:100 /mnt/home/ana", sin_casa)

    def test_ids_de(self):
        passwd = "root:x:0:0::/root:/bin/sh\nana:x:1000:100:Ana:/home/ana:/bin/bash\n"
        self.assertEqual(S.ids_de(passwd, "ana"), (1000, 100))
        self.assertIsNone(S.ids_de(passwd, "otra"))

    def test_simulado_no_copia_y_la_iso_los_pasa(self):
        inst = S.Instalacion(con_red(), "/x", "/no-existe")
        inst._copiar_modelos("ana")   # simulado: no toca nada
        iso = open(os.path.join(AQUI, "..", "iso.nix"), encoding="utf-8").read()
        self.assertIn("--modelos ${modelos}", iso)


class BorrarDisco(unittest.TestCase):
    """Revisión 1 de Fable, 2.1.4: borrar un disco no depende de un "sí" que manda la página; el servicio revisa que la
    confirmación sea la de ese disco, tal como está conectado ahora."""

    def empezar(self, e=None, **cambios):
        inst = S.Instalacion(e or con_red(), "/x")
        errores = inst.empezar({**BUENO, **cambios})
        if inst.hilo:
            inst.hilo.join(20)
        return errores, inst

    def test_un_si_suelto_o_la_ruta_no_alcanzan(self):
        for confirmo in (True, "true", "/dev/sda", "", None):
            errores, inst = self.empezar(confirmoBorrar=confirmo)
            self.assertTrue(errores, confirmo)
            self.assertIsNone(inst.hilo)

    def test_la_confirmacion_de_otro_disco_no_sirve(self):
        errores, inst = self.empezar(huella=HUELLAS["/dev/nvme0n1"], confirmoBorrar=HUELLAS["/dev/nvme0n1"])
        self.assertEqual(errores, ["El disco cambió desde que lo elegiste. Vuelve a elegirlo."])
        self.assertIsNone(inst.hilo)

    def test_el_medio_del_instalador_nunca(self):
        e = con_red()
        errores, inst = self.empezar(e, disco="/dev/sdb", huella="x", confirmoBorrar="x")
        self.assertTrue(errores)
        self.assertEqual(e.corridos, [])

    def test_si_cambia_el_disco_detras_de_la_ruta_no_borra(self):
        e = con_red()
        original = e.discos

        def otro_disco():
            ds = original()
            for d in ds:
                if d["path"] == "/dev/sda":
                    d["huella"] = "otra"
            return ds
        e.discos = otro_disco
        errores, inst = self.empezar(e)
        self.assertTrue(errores)
        self.assertFalse(any(c[0] in ("wipefs", "sgdisk") for c in e.corridos))

    def test_la_huella_cambia_con_la_serie_o_las_particiones(self):
        base = {"blockdevices": [{"path": "/dev/sda", "size": 500e9, "type": "disk", "model": "Disco", "serial": "A1"}]}
        tabla = {"/dev/sda": {"label": "gpt", "partitions": [{"node": "/dev/sda1", "start": 2048, "size": 1000, "type": "x"}]}}
        h = S.describir_discos(base, tabla, "/dev/sdz", True)[0]["huella"]
        otra_serie = {"blockdevices": [{**base["blockdevices"][0], "serial": "B2"}]}
        self.assertNotEqual(h, S.describir_discos(otra_serie, tabla, "/dev/sdz", True)[0]["huella"])
        otra_tabla = {"/dev/sda": {"label": "gpt", "partitions": []}}
        self.assertNotEqual(h, S.describir_discos(base, otra_tabla, "/dev/sdz", True)[0]["huella"])
        self.assertEqual(h, S.describir_discos(base, tabla, "/dev/sdz", True)[0]["huella"])

    def test_con_la_confirmacion_del_disco_si_instala(self):
        errores, inst = self.empezar()
        self.assertEqual(errores, [])
        self.assertTrue(inst.estado["listo"], inst.estado)


class Wifi(unittest.TestCase):
    """Revisión 1 de Fable, 2.1.2: el nombre de la red no va como argumento (nmcli toma lo que empieza con guion como
    opción, y no reconoce `--` como fin de opciones)."""

    def test_archivo_de_la_red(self):
        t = S.conexion_wifi("-a;b", "clave-larga", "WPA2", "u-1")
        self.assertIn("ssid=45;97;59;98;\n", t)
        self.assertIn("key-mgmt=wpa-psk\npsk=clave-larga\n", t)
        self.assertIn("id=-a;b\n", t)
        self.assertIn("key-mgmt=sae", S.conexion_wifi("Red", "clave-larga", "WPA3", "u"))
        self.assertIn("key-mgmt=wpa-psk", S.conexion_wifi("Red", "clave-larga", "WPA2 WPA3", "u"))
        self.assertIn("wep-key-type=1", S.conexion_wifi("Red", "abcde", "WEP", "u"))
        self.assertNotIn("wifi-security", S.conexion_wifi("Bar abierto", "", "", "u"))
        self.assertIn("id=\\sx\\\\y\n", S.conexion_wifi(" x\\y", "", "", "u"))
        for malo in [("", "", ""), ("a\nb", "", ""), ("x" * 33, "", ""), ("Red", "corta", "WPA2"), ("Red", "clave-larga", "WPA2 802.1X"),
                     ("Red", "con\nsalto", "WPA2")]:
            with self.assertRaises(ValueError, msg=malo):
                S.conexion_wifi(malo[0], malo[1], malo[2], "u")

    def test_conectar_no_pasa_ni_nombre_ni_clave_por_argumentos(self):
        import tempfile
        from unittest import mock
        corridos = []

        def correr(cmd, **kw):
            corridos.append(cmd)
            return mock.Mock(returncode=0, stdout="", stderr="")
        with tempfile.TemporaryDirectory() as carpeta, mock.patch.object(S, "NM_CONEXIONES", carpeta), \
                mock.patch.object(S.subprocess, "run", side_effect=correr):
            e = S.Equipo()
            e._redes = [{"ssid": "--show-secrets", "señal": 50, "segura": True, "tipo": "WPA2"}]
            ok, _ = e.conectar("--show-secrets", "clave-del-wifi")
            archivos = os.listdir(carpeta)
            self.assertEqual(len(archivos), 1)
            self.assertEqual(os.stat(os.path.join(carpeta, archivos[0])).st_mode & 0o777, 0o600)
        self.assertTrue(ok)
        planos = [" ".join(c) for c in corridos]
        self.assertFalse(any("--show-secrets" in c or "clave-del-wifi" in c for c in planos), planos)

    def test_lista_de_nmcli_con_escapes(self):
        self.assertEqual(S.campos_nmcli(r"Casa\:2\\B:70:WPA2"), ["Casa:2\\B", "70", "WPA2"])


class Http(unittest.TestCase):
    """Revisión 1 de Fable, 2.1.1: nombre de host y origen en TODOS los pedidos, y los POST con la ficha de la sesión."""

    @classmethod
    def setUpClass(cls):
        import socket
        import threading
        with socket.socket() as so:
            so.bind(("127.0.0.1", 0))
            cls.puerto = so.getsockname()[1]
        cls.hilo = threading.Thread(target=S.servir, args=(cls.puerto, S.EquipoSimulado(), "/x", os.path.join(AQUI, "..", "ui")), daemon=True)
        cls.hilo.start()
        import time
        for _ in range(50):
            try:
                with socket.create_connection(("127.0.0.1", cls.puerto), timeout=0.2):
                    break
            except OSError:
                time.sleep(0.05)

    def pedir(self, metodo, ruta, encabezados=None, cuerpo=None):
        import http.client
        import json
        c = http.client.HTTPConnection("127.0.0.1", self.puerto, timeout=10)
        enc = {"Host": f"127.0.0.1:{self.puerto}", **(encabezados or {})}
        datos = json.dumps(cuerpo).encode() if cuerpo is not None else None
        if datos is not None:
            enc["Content-Type"] = "application/json"
        c.request(metodo, ruta, body=datos, headers=enc)
        r = c.getresponse()
        b = r.read()
        c.close()
        return r.status, (json.loads(b) if r.getheader("Content-Type", "").startswith("application/json") else b)

    def test_get_desde_la_pagina_propia(self):
        estado, d = self.pedir("GET", "/api/estado")
        self.assertEqual(estado, 200)
        self.assertTrue(d["discos"] and d["ficha"])
        self.assertEqual((d["minRamGB"], d["avisoMemoria"]), (4, ""), "8 GB simulados: sin aviso")

    def test_avance_con_tiempo_sin_novedades(self):
        estado, d = self.pedir("GET", "/api/avance")
        self.assertEqual(estado, 200)
        self.assertEqual((d["quieto"], d["aviso"]), (0, ""))

    def test_get_con_otro_nombre_de_host_o_de_otro_origen(self):
        for enc in ({"Host": f"ataque.example:{self.puerto}"}, {"Host": "127.0.0.1"},
                    {"Origin": "http://ataque.example"}, {"Origin": "null"}):
            for ruta in ("/api/estado", "/api/redes", "/api/avance", "/", "/app.js"):
                estado, _ = self.pedir("GET", ruta, enc)
                self.assertEqual(estado, 403, (enc, ruta))

    def test_post_sin_la_ficha_no(self):
        estado, _ = self.pedir("POST", "/api/usuario", {}, {"nombre": "Ana"})
        self.assertEqual(estado, 403)
        estado, _ = self.pedir("POST", "/api/usuario", {"X-Nexos-Ficha": "otra"}, {"nombre": "Ana"})
        self.assertEqual(estado, 403)
        _, d = self.pedir("GET", "/api/estado")
        estado, r = self.pedir("POST", "/api/usuario", {"X-Nexos-Ficha": d["ficha"]}, {"nombre": "Ana"})
        self.assertEqual((estado, r), (200, {"usuario": "ana"}))
        estado, _ = self.pedir("POST", "/api/usuario", {"X-Nexos-Ficha": d["ficha"], "Origin": "http://ataque.example"}, {"nombre": "Ana"})
        self.assertEqual(estado, 403)


if __name__ == "__main__":
    unittest.main()
