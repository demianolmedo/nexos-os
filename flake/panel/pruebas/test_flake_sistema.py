"""nexos-apply sin root (auditoría del 9-dic, C2): lo que decide si root construye algo.

- El flake tiene que ser solo del administrador: dueño, escritura del grupo y de otros, padres y enlaces que salen.
- apps.json es la única entrada de la persona, como datos: nombres válidos y nada más.
- volver acepta solo la copia de un punto de restauración, sin rutas que se escapen.
- traer acepta solo una punta firmada por una llave de los firmantes; conserva las apps del equipo y, si la
  construcción falla, el flake vuelve atrás.
Sin root: el "uid de root" es el de quien corre la prueba (ROOT_UID) y la construcción es falsa. La prueba de hecho, con
root y la persona de verdad, es la VM: nix build .#checks.x86_64-linux.flake-sistema.

Correr: python3 -m unittest discover -s flake/panel/pruebas -p 'test_flake_sistema.py' -v
"""
import json
import os
import shutil
import subprocess
import tempfile
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
APPLY = os.path.join(AQUI, "..", "scripts", "nexos-apply.py")
LINEA_CONFIG = 'CONFIG = json.load(open("/etc/nexos/config.json"))'


def cargar(flake, firmantes, puntos):
    src = open(APPLY).read()
    assert LINEA_CONFIG in src
    conf = {"flake": flake, "host": "prueba", "firmantes": firmantes}
    src = src.replace(LINEA_CONFIG, f"CONFIG = {json.dumps(conf)}").replace('PUNTOS = "/.snapshots/nexos"', f"PUNTOS = {json.dumps(puntos)}")
    ns = {"__name__": "nexos_apply_prueba"}
    exec(compile(src, APPLY, "exec"), ns)
    ns["ROOT_UID"], ns["ROOT_GID"] = os.getuid(), os.getgid()
    # La marca de M4 (en el equipo, /var/lib/nexos-apply): al lado del flake de prueba.
    ns["ESTADO_DIR"] = os.path.join(os.path.dirname(flake), "var-lib-nexos-apply")
    ns["EN_CURSO"] = os.path.join(ns["ESTADO_DIR"], "en-curso.json")
    ns["decir"] = lambda texto: ns.setdefault("_dicho", []).append(texto)
    ns["reconstrucciones"] = []
    ns["reconstruir"] = lambda: (ns["reconstrucciones"].append(1), (ns.get("rc_reconstruir", 0), ["falsa"]))[1]
    return ns


def git(cwd, *args, env=None):
    return subprocess.run(["git", "-C", cwd, "-c", "user.name=p", "-c", "user.email=p@x", *args], capture_output=True, text=True, check=True, env=env).stdout.strip()


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = os.path.realpath(tempfile.mkdtemp(prefix="flake-sistema-"))
        os.chmod(self.tmp, 0o755)
        self.flake = os.path.join(self.tmp, "flake")
        os.makedirs(os.path.join(self.flake, "hosts"))
        with open(os.path.join(self.flake, "flake.nix"), "w") as f:
            f.write("{ outputs = { self }: { }; }\n")
        with open(os.path.join(self.flake, "apps.json"), "w") as f:
            f.write('[ "hello" ]\n')
        git(self.flake, "init", "-q", "-b", "main")
        git(self.flake, "add", "-A")
        git(self.flake, "commit", "-qm", "inicial")
        self.firmantes = os.path.join(self.tmp, "firmantes")
        open(self.firmantes, "w").close()
        self.puntos = os.path.join(self.tmp, "puntos")
        os.makedirs(self.puntos, mode=0o700)
        self.m = cargar(self.flake, self.firmantes, self.puntos)
        self.m["PADRES_HASTA"] = self.tmp   # los padres de la carpeta de prueba no son del sistema (en el sandbox de Nix tampoco)

    def tearDown(self):
        shutil.rmtree(self.tmp, ignore_errors=True)

    def llave(self, nombre):
        ruta = os.path.join(self.tmp, nombre)
        subprocess.run(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", ruta, "-C", nombre], check=True)
        return ruta

    def bundle(self, cambio, llave=None, rama="sistema", apps=None):
        dev = os.path.join(self.tmp, f"dev-{len(os.listdir(self.tmp))}")
        shutil.copytree(self.flake, dev)
        with open(os.path.join(dev, "flake.nix"), "a") as f:
            f.write(f"# {cambio}\n")
        if apps is not None:
            with open(os.path.join(dev, "apps.json"), "w") as f:
                json.dump(apps, f)
        firma = ["-c", "gpg.format=ssh", "-c", f"user.signingkey={llave}", "commit", "-S"] if llave else ["commit"]
        git(dev, "add", "-A")
        git(dev, *firma, "-qm", cambio)
        git(dev, "branch", "-f", rama)
        salida = os.path.join(self.tmp, f"{cambio}.bundle")
        git(dev, "bundle", "create", salida, rama)
        return salida

    def cabeza(self):
        return git(self.flake, "rev-parse", "HEAD")


class Flake(Base):
    def test_un_flake_bien_no_tiene_problemas(self):
        self.assertEqual(self.m["problemas_del_flake"](), [])

    def test_escritura_del_grupo_o_de_otros(self):
        os.chmod(os.path.join(self.flake, "flake.nix"), 0o664)
        self.assertTrue(any("flake.nix" in p for p in self.m["problemas_del_flake"]()))
        os.chmod(os.path.join(self.flake, "flake.nix"), 0o644)
        os.chmod(os.path.join(self.flake, ".git", "hooks"), 0o777)   # un gancho ahí correría como root
        self.assertTrue(any(".git/hooks" in p for p in self.m["problemas_del_flake"]()))

    def test_de_otro_dueno(self):
        self.m["ROOT_UID"] = os.getuid() + 1
        self.assertTrue(self.m["problemas_del_flake"]())
        self.assertFalse(self.m["asegurar_flake"]())

    def test_enlace_que_sale(self):
        os.symlink("/etc/passwd", os.path.join(self.flake, "hosts", "afuera.nix"))
        self.assertTrue(any("sale del flake" in p for p in self.m["problemas_del_flake"]()))

    def test_padre_que_otro_puede_escribir(self):
        os.chmod(self.tmp, 0o777)
        self.assertTrue(any("carpeta de arriba" in p for p in self.m["problemas_del_flake"]()))
        os.chmod(self.tmp, 0o755)


class Apps(Base):
    def test_solo_nombres_validos(self):
        v = self.m["validar_apps"]
        self.assertEqual(v(["vlc", "hello", "vlc"]), ["hello", "vlc"])
        for malo in (["a;b"], ["$(id)"], ["../x"], "vlc", [1], ["x" * 101]):
            with self.assertRaises(ValueError):
                v(malo)

    def test_escribir_deja_un_commit(self):
        self.m["escribir_apps"](["hello", "vlc"], "apps: instalado vlc")
        self.assertEqual(self.m["leer_apps"](), ["hello", "vlc"])
        self.assertIn("apps: instalado vlc", git(self.flake, "log", "--format=%s"))
        self.assertEqual(oct(os.stat(os.path.join(self.flake, "apps.json")).st_mode & 0o777), "0o644")


class Volver(Base):
    def punto(self, ident, apps):
        d = os.path.join(self.puntos, ident)
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "apps.json"), "w") as f:
            json.dump(apps, f)
        return os.path.join(d, "apps.json")

    def test_solo_copias_de_puntos(self):
        c = self.m["copia_de_punto"]
        self.assertEqual(c(self.punto("20261209-120000", ["vlc"])), ["vlc"])
        propia = os.path.join(self.tmp, "apps.json")
        with open(propia, "w") as f:
            json.dump(["cualquiera"], f)
        for malo in (propia, os.path.join(self.puntos, "..", "apps.json"), os.path.join(self.puntos, "20261209-120000", "..", "..", "apps.json"),
                     self.punto("no-es-un-id", ["vlc"]), os.path.join(self.puntos, "20261209-120000", "meta.json")):
            with self.assertRaises((ValueError, OSError)):
                c(malo)
        with self.assertRaises(ValueError):
            c(self.punto("20261209-130000", ["a;b"]))

    def test_volver_con_una_lista_propia_no_toca_nada(self):
        propia = os.path.join(self.tmp, "apps.json")
        with open(propia, "w") as f:
            json.dump(["cualquiera"], f)
        self.assertEqual(self.m["volver"]("1", propia), 2)
        self.assertEqual(self.m["leer_apps"](), ["hello"])


class Traer(Base):
    def test_apagado_sin_firmantes(self):
        b = self.bundle("sin-firmantes", self.llave("dev"))
        self.assertEqual(self.m["traer"](b, "sistema"), 2)
        self.assertEqual(self.m["reconstrucciones"], [])

    def test_sin_firma_o_con_otra_llave_no_entra(self):
        dev = self.llave("dev")
        with open(self.firmantes, "w") as f:
            f.write(f'nexos namespaces="git" {open(dev + ".pub").read()}')
        inicial = self.cabeza()
        for b in (self.bundle("sin-firma"), self.bundle("otra-llave", self.llave("persona"))):
            self.assertEqual(self.m["traer"](b, "sistema"), 1)
            self.assertEqual(self.cabeza(), inicial)
        self.assertEqual(self.m["reconstrucciones"], [])
        self.assertFalse(git(self.flake, "for-each-ref", "refs/nexos"))

    def test_firmado_entra_y_conserva_las_apps(self):
        dev = self.llave("dev")
        with open(self.firmantes, "w") as f:
            f.write(f'nexos namespaces="git" {open(dev + ".pub").read()}')
        b = self.bundle("desarrollo", dev, apps=[])
        self.assertEqual(self.m["traer"](b, "sistema"), 0, self.m.get("_dicho"))
        self.assertIn("# desarrollo", open(os.path.join(self.flake, "flake.nix")).read())
        self.assertEqual(self.m["leer_apps"](), ["hello"])
        self.assertEqual(len(self.m["reconstrucciones"]), 1)
        self.assertTrue(any("firmado por nexos" in d for d in self.m["_dicho"]))

    def test_si_la_construccion_falla_vuelve_atras(self):
        dev = self.llave("dev")
        with open(self.firmantes, "w") as f:
            f.write(f'nexos namespaces="git" {open(dev + ".pub").read()}')
        inicial = self.cabeza()
        self.m["rc_reconstruir"] = 1
        self.assertEqual(self.m["traer"](self.bundle("roto", dev), "sistema"), 1)
        self.assertEqual(self.cabeza(), inicial)

    def test_rama_invalida(self):
        self.assertEqual(self.m["traer"]("/x.bundle", "../../etc"), 2)


class Instalar(Base):
    """Las partes de un programa (app, conector y skills) en una sola generación (decisión del 10-dic)."""

    def test_varios_paquetes_una_sola_reconstruccion(self):
        self.m["existe_paquete"] = lambda n: (True, n)
        self.assertEqual(self.m["instalar"](["unstable.blender", "nexos-blender-mcp-1-0-3", "hello"]), 0)
        self.assertEqual(self.m["leer_apps"](), ["hello", "nexos-blender-mcp-1-0-3", "unstable.blender"])
        self.assertEqual(len(self.m["reconstrucciones"]), 1)

    def test_cada_nombre_se_valida_y_uno_que_no_existe_frena_todo(self):
        self.m["existe_paquete"] = lambda n: (n != "noexiste", n)
        self.assertEqual(self.m["instalar"](["vlc", "x; rm -rf /"]), 2)
        self.assertEqual(self.m["instalar"](["vlc", "noexiste"]), 1)
        self.assertEqual(self.m["instalar"]([f"p{i}" for i in range(7)]), 2, "más de 6 juntos, no")
        self.assertEqual(self.m["leer_apps"](), ["hello"])
        self.assertEqual(self.m["reconstrucciones"], [])

    def test_lo_que_ya_estaba_no_reconstruye(self):
        self.assertEqual(self.m["instalar"](["hello"]), 0)
        self.assertEqual(self.m["reconstrucciones"], [])


class Quitar(Base):
    """Quitar un programa entero (app, conector y skills) en una sola generación (órdenes de C3, 10-dic)."""

    def setUp(self):
        super().setUp()
        self.m["escribir_apps"](["hello", "unstable.blender", "nexos-blender-mcp-1-0-3"])

    def test_varios_una_sola_reconstruccion(self):
        self.assertEqual(self.m["quitar"](["unstable.blender", "nexos-blender-mcp-1-0-3"]), 0)
        self.assertEqual(self.m["leer_apps"](), ["hello"])
        self.assertEqual(len(self.m["reconstrucciones"]), 1)

    def test_uno_que_no_instalo_el_panel_frena_todo(self):
        self.assertEqual(self.m["quitar"](["unstable.blender", "firefox"]), 1)
        self.assertEqual(self.m["quitar"](["unstable.blender", "x; rm -rf /"]), 2)
        self.assertEqual(self.m["quitar"]([f"p{i}" for i in range(7)]), 2, "más de 6 juntos, no")
        self.assertEqual(self.m["leer_apps"](), ["hello", "nexos-blender-mcp-1-0-3", "unstable.blender"])
        self.assertEqual(self.m["reconstrucciones"], [])

    def test_si_la_construccion_falla_vuelve_atras(self):
        self.m["rc_reconstruir"] = 1
        self.assertEqual(self.m["quitar"](["unstable.blender"]), 1)
        self.assertEqual(self.m["leer_apps"](), ["hello", "nexos-blender-mcp-1-0-3", "unstable.blender"])


class Candado(Base):
    """El candado en una carpeta solo de root, y "ocupado" para la cola del panel sin esperar."""

    def setUp(self):
        super().setUp()
        self.m["CANDADO_DIR"] = os.path.join(self.tmp, "run-nexos-apply")

    def test_carpeta_solo_de_root_y_ocupado(self):
        primero = self.m["tomar_candado"]()
        st = os.lstat(self.m["CANDADO_DIR"])
        self.assertEqual(st.st_mode & 0o777, 0o700)
        self.assertEqual(os.lstat(os.path.join(self.m["CANDADO_DIR"], "lock")).st_mode & 0o777, 0o600)
        self.assertEqual(self.m["ocupado"](), 3, "con el candado tomado por otro")
        self.assertIsNone(self.m["tomar_candado"](esperar=False))
        primero.close()
        self.assertEqual(self.m["ocupado"](), 0)
        self.assertEqual(self.m["_dicho"][-2:], ["ocupado", "libre"])

    def test_carpeta_con_permisos_de_mas_se_corrige(self):
        os.mkdir(self.m["CANDADO_DIR"], 0o777)
        os.chmod(self.m["CANDADO_DIR"], 0o777)
        self.m["tomar_candado"]().close()
        self.assertEqual(os.lstat(self.m["CANDADO_DIR"]).st_mode & 0o777, 0o700)

    def test_un_enlace_en_lugar_de_la_carpeta_no_sirve(self):
        otra = os.path.join(self.tmp, "otra")
        os.mkdir(otra, 0o700)
        os.symlink(otra, self.m["CANDADO_DIR"])
        with self.assertRaises(SystemExit):
            self.m["tomar_candado"]()


class Trabajos(Base):
    """Cada cambio en su unidad: el resultado queda escrito y se puede volver a seguir por su id (C3, 10-dic)."""

    def setUp(self):
        super().setUp()
        self.m["CANDADO_DIR"] = os.path.join(self.tmp, "run-nexos-apply")
        self.m["unidad_activa"] = lambda t: False
        self.m["generacion"] = lambda: 97

    def test_el_trabajo_deja_su_salida_y_su_resultado_y_se_sigue(self):
        self.m["ejecutar"] = lambda args: (self.m["decir"]("Paquete encontrado: gimp"), 0)[1]
        self.assertEqual(self.m["correr_trabajo"]("s-0000000000aa", ["instalar", "gimp"]), 0)
        log, estado = self.m["rutas_trabajo"]("s-0000000000aa")
        with open(estado) as f:
            d = json.load(f)
        self.assertEqual((d["codigo"], d["generacion"]), (0, 97))
        # Lo que dijo el trabajo va al log (en la unidad, su salida); acá se simula y se sigue.
        with open(log, "w") as f:
            f.write("Paquete encontrado: gimp\nAVANCE {\"etapa\": \"bajando\", \"avance\": 40}\nLISTO: instalado gimp. Generación 97.\n")
        self.m["_dicho"] = []
        self.assertEqual(self.m["seguir"]("s-0000000000aa", espera=0.01, gracia=0.05), 0)
        self.assertEqual(self.m["_dicho"][-1], "LISTO: instalado gimp. Generación 97.")
        self.assertEqual(os.lstat(os.path.dirname(log)).st_mode & 0o777, 0o700)

    def test_un_trabajo_que_falla_deja_su_codigo_y_uno_que_no_existe_da_4(self):
        def roto(args):
            raise RuntimeError("se rompió")
        self.m["ejecutar"] = roto
        self.assertEqual(self.m["correr_trabajo"]("s-0000000000bb", ["quitar", "gimp"]), 1)
        self.assertEqual(self.m["seguir"]("s-0000000000bb", espera=0.01, gracia=0.05), 1)
        self.assertEqual(self.m["seguir"]("s-0000000000cc", espera=0.01, gracia=0.05), 4)

    def test_quedan_los_ultimos_20(self):
        self.m["ejecutar"] = lambda args: 0
        for n in range(23):
            self.m["correr_trabajo"](f"t-{n:03d}", ["aplicar"])
            log, estado = self.m["rutas_trabajo"](f"t-{n:03d}")
            os.utime(estado, (1000 + n, 1000 + n))
        self.m["limpiar_trabajos"]()
        quedan = sorted(n for n in os.listdir(os.path.dirname(log)) if n.endswith(".json"))
        self.assertEqual(len(quedan), 20)
        self.assertEqual(quedan[0], "t-003.json")


class CambioTrabado(Base):
    """M4 de la auditoría final: el tope de la unidad, apps.json que no queda con la lista nueva si el cambio muere a mitad
    (el tope, cancelar, un corte de luz) y cancelar un cambio trabado."""

    def setUp(self):
        super().setUp()
        self.m["CANDADO_DIR"] = os.path.join(self.tmp, "run-nexos-apply")
        self.m["ESTADO_DIR"] = os.path.join(self.tmp, "var-lib-nexos-apply")
        self.m["EN_CURSO"] = os.path.join(self.m["ESTADO_DIR"], "en-curso.json")
        self.m["generacion"] = lambda: 130
        self.m["existe_paquete"] = lambda n: (True, n)

    def apps(self):
        with open(os.path.join(self.flake, "apps.json")) as f:
            return json.load(f)

    def test_la_unidad_lleva_tope_y_cierre(self):
        visto = {}
        def run(cmd, **k):
            visto["cmd"] = cmd
            return subprocess.CompletedProcess(cmd, 0, "", "")
        self.m["subprocess"] = type("S", (), {"run": staticmethod(run), "TimeoutExpired": subprocess.TimeoutExpired, "CompletedProcess": subprocess.CompletedProcess})
        self.assertTrue(self.m["lanzar_unidad"]("p-1", ["instalar", "gimp"]))
        cmd = visto["cmd"]
        self.assertIn("--property=RuntimeMaxSec=45min", cmd)
        self.assertTrue(any(c.startswith("--property=ExecStopPost=") and c.endswith(" _cierre p-1") for c in cmd), cmd)

    def test_mientras_corre_queda_la_marca_y_al_terminar_se_va(self):
        def reconstruir():
            m = self.m["leer_marca"]()
            self.assertEqual((m["anterior"], m["nueva"]), (["hello"], ["gimp", "hello"]))
            return 0, ["ok"]
        self.m["reconstruir"] = reconstruir
        self.assertEqual(self.m["instalar"](["gimp"]), 0)
        self.assertFalse(os.path.exists(self.m["EN_CURSO"]))
        self.assertEqual(os.lstat(self.m["ESTADO_DIR"]).st_mode & 0o777, 0o700)

    def test_un_cambio_que_murio_a_mitad_vuelve_atras_en_el_proximo(self):
        # Se corta la luz durante el rebuild: apps.json quedó con gimp y la marca sigue.
        def corte():
            raise KeyboardInterrupt
        self.m["reconstruir"] = corte
        with self.assertRaises(KeyboardInterrupt):
            self.m["instalar"](["gimp"])
        self.assertEqual(self.apps(), ["gimp", "hello"])
        self.m["reconstruir"] = lambda: (0, ["ok"])
        self.m["unidad_activa"] = lambda t: False
        self.m["ejecutar"] = lambda args: 0
        self.assertEqual(self.m["correr_trabajo"]("p-2", ["aplicar"]), 0)
        self.assertEqual(self.apps(), ["hello"], "el cambio siguiente no instala gimp de paso")
        self.assertFalse(os.path.exists(self.m["EN_CURSO"]))
        self.assertIn("vuelve atrás", git(self.flake, "log", "-1", "--format=%s"))

    def test_revisar_al_arrancar(self):
        self.m["marcar_en_curso"](["hello"], ["gimp", "hello"])
        with open(os.path.join(self.flake, "apps.json"), "w") as f:
            json.dump(["gimp", "hello"], f)
        self.assertEqual(self.m["revisar"](), 0)
        self.assertEqual(self.apps(), ["hello"])

    def test_cierre_por_tope_o_cancelado_deja_el_resultado_y_apps_como_estaba(self):
        for trabajo, cancelado, resultado, motivo in (("p-3", False, "timeout", "tardó más de 45 minutos"), ("p-4", True, "killed", "cancelado por la persona")):
            self.m["TRABAJO_ACTUAL"] = trabajo
            self.m["marcar_en_curso"](["hello"], ["gimp", "hello"])
            with open(os.path.join(self.flake, "apps.json"), "w") as f:
                json.dump(["gimp", "hello"], f)
            if cancelado:
                with open(os.path.join(self.m["carpeta_trabajos"](), f"{trabajo}.cancelar"), "w") as f:
                    f.write("x")
            os.environ["SERVICE_RESULT"] = resultado
            try:
                self.assertEqual(self.m["cierre"](trabajo), 0)
            finally:
                del os.environ["SERVICE_RESULT"]
            self.assertEqual(self.apps(), ["hello"])
            _, estado = self.m["rutas_trabajo"](trabajo)
            with open(estado) as f:
                d = json.load(f)
            self.assertEqual(d["codigo"], 5)
            self.assertIn(motivo, d["motivo"])
            self.assertFalse(os.path.exists(os.path.join(self.m["carpeta_trabajos"](), f"{trabajo}.cancelar")))
            self.m["_dicho"] = []
            self.m["unidad_activa"] = lambda t: False
            self.assertEqual(self.m["seguir"](trabajo, espera=0.01, gracia=0.05), 5)

    def test_cierre_de_un_trabajo_que_termino_solo_no_toca_nada(self):
        self.m["escribir_resultado"]("p-5", 0)
        self.m["marcar_en_curso"](["hello"], ["gimp", "hello"])   # la marca de otro cambio que corre
        self.assertEqual(self.m["cierre"]("p-5"), 0)
        self.assertTrue(os.path.exists(self.m["EN_CURSO"]))

    def test_cancelar(self):
        self.m["unidad_activa"] = lambda t: t == "p-6"
        paradas = []
        def run(cmd, **k):
            if cmd[:2] == ["systemctl", "is-active"]:
                return subprocess.CompletedProcess(cmd, 3, "", "")   # no está aplicando la configuración
            if cmd[:2] == ["systemctl", "stop"]:
                paradas.append(cmd[2])
                self.m["escribir_resultado"]("p-6", 5, "cancelado por la persona")   # lo que hace el cierre
            return subprocess.CompletedProcess(cmd, 0, "", "")
        self.m["subprocess"] = type("S", (), {"run": staticmethod(run), "TimeoutExpired": subprocess.TimeoutExpired, "CompletedProcess": subprocess.CompletedProcess})
        self.assertEqual(self.m["cancelar"]("p-6", espera=0.01, tope=1), 0)
        self.assertEqual(paradas, ["nexos-apply-p-6.service"])
        self.assertTrue(os.path.exists(os.path.join(self.m["carpeta_trabajos"](), "p-6.cancelar")))
        self.assertEqual(self.m["cancelar"]("p-6"), 1, "ya terminó")
        self.assertEqual(self.m["cancelar"]("p-7"), 4, "no corre")

    def test_no_se_cancela_mientras_aplica(self):
        self.m["unidad_activa"] = lambda t: True
        def run(cmd, **k):
            return subprocess.CompletedProcess(cmd, 0 if cmd[:2] == ["systemctl", "is-active"] else 1, "", "")
        self.m["subprocess"] = type("S", (), {"run": staticmethod(run), "TimeoutExpired": subprocess.TimeoutExpired, "CompletedProcess": subprocess.CompletedProcess})
        self.assertEqual(self.m["cancelar"]("p-8"), 1)
        self.assertIn("aplicando", self.m["_dicho"][-1])


class AvanceNix(unittest.TestCase):
    """El avance por bytes reales de nix (internal-json) y la etapa."""

    def setUp(self):
        self.m = cargar("/nonexistent", "/nonexistent", "/nonexistent")
        self.a = self.m["Avance"]()

    def j(self, **d):
        return "@nix " + json.dumps(d)

    def test_bajando_por_bytes_armando_y_aplicando(self):
        a = self.a
        self.assertEqual(a.linea("building the system configuration..."), ("building the system configuration...", None))
        a.linea(self.j(action="start", id=1, type=102, level=3, text="", fields=[]))
        a.linea(self.j(action="result", id=1, type=106, fields=[101, 1000]))
        t, av = a.linea(self.j(action="start", id=2, type=108, level=4, text="copying path '/nix/store/a-gimp' from 'https://cache.nixos.org'", fields=[]))
        self.assertTrue(t.startswith("copying path"))
        self.assertEqual(json.loads(av[7:]), {"etapa": "bajando", "avance": 0})
        a.linea(self.j(action="start", id=3, type=101, level=4, text="", fields=[]))
        _, av = a.linea(self.j(action="result", id=3, type=105, fields=[250, 500, 1, 0]))
        self.assertEqual(json.loads(av[7:]), {"etapa": "bajando", "avance": 25})
        a.linea(self.j(action="stop", id=3))
        a.linea(self.j(action="start", id=4, type=101, level=4, text="", fields=[]))
        _, av = a.linea(self.j(action="result", id=4, type=105, fields=[750, 750, 1, 0]))
        self.assertEqual(json.loads(av[7:]), {"etapa": "bajando", "avance": 99}, "no llega a 100 mientras baja")
        _, av = a.linea(self.j(action="start", id=5, type=105, level=3, text="building '/nix/store/x-system.drv'", fields=[]))
        self.assertEqual(json.loads(av[7:]), {"etapa": "armando"})
        _, av = a.linea("activating the configuration...")
        self.assertEqual(json.loads(av[7:]), {"etapa": "aplicando"})
        self.assertTrue(a.vio_json)

    def test_sin_lo_esperado_no_hay_porcentaje(self):
        _, av = self.a.linea("copying path '/nix/store/a' from 'https://cache.nixos.org'...")
        self.assertEqual(json.loads(av[7:]), {"etapa": "bajando"})
        self.assertEqual(self.a.linea(self.j(action="msg", level=0, msg="error: algo")), ("error: algo", None))
        self.assertEqual(self.a.linea(self.j(action="msg", level=5, msg="ruido")), (None, None))
        self.assertEqual(self.a.linea("@nix {no es json"), (None, None))


if __name__ == "__main__":
    unittest.main()
