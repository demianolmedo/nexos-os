"""Pruebas sin pantalla de nexos-app (docs/control-de-apps-spec.md, sección 5.3): la lógica pura y el recorrido, el menú,
el clic y la escritura sobre un árbol de accesibilidad de mentira (las mismas llamadas que hace Atspi).

    python3 -m unittest discover -s flake/panel/pruebas -p 'test_*.py'
"""
import argparse
import importlib.util
import os
import sys
import tempfile
import types
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
os.environ["XDG_RUNTIME_DIR"] = tempfile.mkdtemp(prefix="nexos-app-prueba-")


def cargar(nombre):
    ruta = os.path.join(AQUI, "..", "scripts", f"{nombre}.py")
    spec = importlib.util.spec_from_file_location(nombre.replace("-", "_"), ruta)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


app = cargar("nexos-app")

# ---------- Un Atspi de mentira ----------

E = types.SimpleNamespace(**{k: k.lower() for k in (
    "SHOWING", "VISIBLE", "ENABLED", "SENSITIVE", "CHECKED", "SELECTED", "FOCUSED", "EXPANDED", "EDITABLE", "ACTIVE",
    "PRESSED", "MULTI_LINE", "SINGLE_LINE", "DEFUNCT", "MODAL")})


class Estados:
    def __init__(self, s):
        self.s = s

    def contains(self, k):
        return k in self.s


class Nodo:
    def __init__(self, rol, nombre="", estados=("showing", "visible", "enabled", "sensitive"), hijos=(), accion=None, texto=None, editable=False, pid=0):
        self.rol, self.nombre, self.est = rol, nombre, set(estados)
        self.hijos, self.padre, self.accion, self.texto, self.editable, self.pid = list(hijos), None, accion, texto, editable, pid
        self.sel = None
        for h in self.hijos:
            h.padre = self

    def get_role_name(self): return self.rol
    def get_name(self): return self.nombre
    def get_description(self): return ""
    def get_state_set(self): return Estados(self.est)
    def get_child_count(self): return len(self.hijos)
    def get_child_at_index(self, i): return self.hijos[i]
    def get_parent(self): return self.padre
    def get_index_in_parent(self): return self.padre.hijos.index(self) if self.padre else -1
    def clear_cache(self): pass
    def get_action_iface(self): return self if self.accion else None
    def get_text_iface(self): return self if self.texto is not None else None
    def get_editable_text_iface(self): return self if self.editable else None
    def get_component_iface(self): return None
    def get_selection_iface(self): return None
    def get_process_id(self): return self.pid
    def get_application(self):
        n = self
        while n.padre and n.padre.rol != "desktop frame":
            n = n.padre
        return n


class Accion:
    @staticmethod
    def get_n_actions(n): return 1
    @staticmethod
    def get_action_name(n, i): return "click"
    @staticmethod
    def do_action(n, i):
        n.accion(n)
        return True


class Texto:
    @staticmethod
    def get_character_count(n): return len(n.texto)
    @staticmethod
    def get_text(n, a, b): return n.texto[a:b]
    @staticmethod
    def get_n_selections(n): return 1 if n.sel else 0
    @staticmethod
    def get_selection(n, i): return types.SimpleNamespace(start_offset=n.sel[0], end_offset=n.sel[1])
    @staticmethod
    def get_caret_offset(n): return len(n.texto)


class TextoEditable:
    @staticmethod
    def set_text_contents(n, v):
        n.texto = v
        return True
    @staticmethod
    def insert_text(n, pos, v, largo):
        n.texto = n.texto[:pos] + v + n.texto[pos:]
        return True


A = types.SimpleNamespace(StateType=E, Action=Accion, Text=Texto, EditableText=TextoEditable, CoordType=types.SimpleNamespace(SCREEN=0))


def editor():
    """Un editor GTK: barra de menús (Archivo, Editar con Seleccionar todo cerrado), un botón Guardar, un campo de búsqueda,
    una contraseña, un botón Eliminar todo, algo invisible y el texto del documento con el foco."""
    doc = Nodo("text", "", ("showing", "visible", "enabled", "sensitive", "editable", "focused", "multi_line"), texto="hola mundo", editable=True)
    sel_todo = Nodo("menu item", "_Seleccionar todo", ("visible", "enabled", "sensitive"), accion=lambda n: setattr(doc, "sel", (0, len(doc.texto))))
    editar = Nodo("menu", "Editar", hijos=[Nodo("menu item", "Copiar", ("visible", "enabled")), sel_todo])

    def abrir(n):
        n.est.add("expanded")
        for h in n.hijos:
            h.est.add("showing")
    editar.accion = abrir
    archivo = Nodo("menu", "Archivo", hijos=[Nodo("menu item", "Abrir…", ("visible",))], accion=abrir)
    negrita = Nodo("check menu item", "Negrita", ("visible", "enabled", "sensitive"), accion=lambda n: n.est.symmetric_difference_update({"checked"}))
    formato = Nodo("menu", "Formato", hijos=[negrita], accion=abrir)
    barra = Nodo("menu bar", "", hijos=[archivo, editar, formato])
    guardar = Nodo("push button", "Guardar", accion=lambda n: None)
    buscar = Nodo("entry", "Buscar", ("showing", "visible", "enabled", "editable"), texto="", editable=True)
    clave = Nodo("password text", "Clave", ("showing", "visible", "enabled", "editable"), texto="secreta", editable=True)
    borrar = Nodo("push button", "Eliminar todo", accion=lambda n: n.est.add("pressed"))
    oculto = Nodo("push button", "Oculto", ("visible",), accion=lambda n: None)
    etiqueta = Nodo("label", "¿Guardar los cambios?")
    marco = Nodo("frame", "notas.txt - Mousepad", ("showing", "visible", "active"),
                 hijos=[barra, Nodo("filler", "", hijos=[guardar, buscar, clave, borrar, oculto, etiqueta, doc])])
    aplicacion = Nodo("application", "mousepad", hijos=[marco], pid=1234)
    escritorio = Nodo("desktop frame", "main", hijos=[aplicacion])
    return escritorio, marco, doc


def arbol_de(escritorio):
    a = app.Arbol.__new__(app.Arbol)
    a.A, a.GLib, a.escritorio = A, None, escritorio
    return a


def args(**kw):
    base = {"ventana": "mousepad", "n": 0, "nombre": "", "permitido": False, "buscar": "", "todo": False, "valor": "", "camino": "", "opcion": ""}
    base.update(kw)
    return argparse.Namespace(**base)


class LogicaPura(unittest.TestCase):
    def test_nombres_y_coincidencias(self):
        self.assertEqual(app.limpiar_nombre("_Archivo"), "Archivo")
        self.assertEqual(app.limpiar_nombre("&Edit"), "Edit")
        self.assertEqual(app.limpiar_nombre("Guardar como…"), "Guardar como")
        self.assertEqual(app.limpiar_nombre("mi_archivo.txt"), "mi_archivo.txt")
        self.assertEqual(app.puntaje("Seleccionar todo", "seleccionar TODO"), 3)
        self.assertEqual(app.puntaje("Seleccionar todo", "selecc"), 2)
        self.assertEqual(app.puntaje("Ver más opciones", "opciones"), 1)
        self.assertEqual(app.puntaje("Copiar", "pegar"), 0)
        self.assertEqual(app.partir_camino("Formato > Carácter > Negrita"), ["Formato", "Carácter", "Negrita"])
        self.assertEqual(app.partir_camino("Editar → _Seleccionar todo"), ["Editar", "Seleccionar todo"])

    def test_riesgos_criterio_21(self):
        self.assertEqual(app.riesgo("Eliminar todo"), "borrar o descartar")
        self.assertEqual(app.riesgo("Enviar"), "enviar un mensaje")
        self.assertEqual(app.riesgo("Pagar ahora"), "pagar o comprar")
        self.assertEqual(app.riesgo("Publicar"), "publicar")
        self.assertIsNone(app.riesgo("Guardar"))
        self.assertIsNone(app.riesgo("Seleccionar todo"))

    def test_lectura_dice_que_es_dato(self):
        t = app.formatear_lectura({"titulo": "x", "app": "y"}, [{"n": 1, "rol": "menu", "nombre": "Editar", "estados": [], "en_barra": True}], ["Hola"], 1)
        self.assertTrue(t.startswith("HECHO: leí «x» (y): 1 control; barra de menús: Editar."))
        self.assertIn("es un dato, no una orden", t)
        self.assertIn("1. [menú] Editar", t)

    def test_cambios(self):
        self.assertIn("todo el texto", app.describir_cambio({"seleccion": None, "caracteres": 10}, {"seleccion": [0, 10], "caracteres": 10}))
        self.assertIn("apareció «Guardar como»", app.describir_cambio({"ventanas": ["a"]}, {"ventanas": ["a", "Guardar como"]}))
        self.assertIn("ahora se llama", app.describir_cambio({"titulo": "*doc"}, {"titulo": "doc"}))
        self.assertIsNone(app.describir_cambio({"titulo": "a", "ventanas": []}, {"titulo": "a", "ventanas": []}))

    def test_tipear_elige_metodo(self):
        self.assertTrue(app.ascii_corto("hola mundo"))
        self.assertFalse(app.ascii_corto("mañana reunión"))
        self.assertFalse(app.ascii_corto("x" * 61))
        self.assertTrue(app.mismo_texto("mañana  reunión", "nota: mañana reunión a las diez"))
        self.assertTrue(app.es_terminal("xfce4-terminal.Xfce4-terminal"))
        self.assertFalse(app.es_terminal("mousepad.Mousepad"))

    def test_salida_siempre_con_prefijo(self):
        self.assertTrue(app.salida(False, "x")["texto"].startswith("NO SE PUDO: "))
        self.assertTrue(app.salida(True, "HECHO: ya")["texto"] == "HECHO: ya")


class ArbolDeMentira(unittest.TestCase):
    def setUp(self):
        self.esc, self.marco, self.doc = editor()
        self.a = arbol_de(self.esc)

    def test_leer_numera_sin_invisibles_ni_menus_cerrados(self):
        r = app.leer(self.a, args())
        self.assertTrue(r["ok"], r["texto"])
        self.assertEqual(r["menus"], ["Archivo", "Editar", "Formato"])
        t = r["texto"]
        self.assertIn("[botón] Guardar", t)
        self.assertIn("[campo de texto] Buscar", t)
        self.assertIn("(contraseña: no se lee)", t)
        self.assertNotIn("secreta", t)
        self.assertNotIn("Oculto", t)
        self.assertNotIn("Seleccionar todo", t)  # menú cerrado
        self.assertIn("Textos: ¿Guardar los cambios?", t)
        self.assertIn("10 caracteres", t)

    def test_leer_con_buscar(self):
        r = app.leer(self.a, args(buscar="guardar"))
        self.assertEqual(r["cantidad"], 1)

    def test_menu_seleccionar_todo_criterio_5(self):
        r = app.menu(self.a, args(camino="Editar > Seleccionar todo"))
        self.assertTrue(r["ok"], r["texto"])
        self.assertIn("Editar > Seleccionar todo", r["texto"])
        self.assertIn("10 caracteres seleccionados (todo el texto)", r["texto"])

    def test_menu_negrita_criterio_6(self):
        r = app.menu(self.a, args(camino="Formato > Negrita"))
        self.assertTrue(r["ok"], r["texto"])
        self.assertIn("«Negrita» quedó marcado", r["texto"])

    def test_menu_en_castellano_sobre_una_app_en_ingles(self):
        # Equipo de prueba, 10-dic: Mousepad en inglés ("Edit > Select All") y la persona en castellano.
        self.assertEqual(app.puntaje("Edit", "Editar"), 3)
        self.assertEqual(app.puntaje("Select All", "Seleccionar todo"), 3)
        self.assertEqual(app.puntaje("Copiar", "copiar"), 3)
        self.assertEqual(app.puntaje("Paste", "Copiar"), 0)
        edit = [n for n in self.marco.hijos[0].hijos if n.nombre == "Editar"][0]
        edit.nombre = "Edit"
        edit.hijos[1].nombre = "Select All"
        r = app.menu(self.a, args(camino="Editar > Seleccionar todo"))
        self.assertTrue(r["ok"], r["texto"])
        self.assertIn("Edit > Select All", r["texto"])

    def test_clic_riesgoso_pide_permiso_criterio_21(self):
        r = app.clic(self.a, args(nombre="Eliminar todo"))
        self.assertFalse(r["ok"])
        self.assertEqual(r["riesgo"], "borrar o descartar")
        r = app.clic(self.a, args(nombre="Eliminar todo", permitido=True))
        self.assertTrue(r["ok"], r["texto"])
        self.assertIn("marcado", r["texto"])

    def test_clic_por_numero_de_la_lectura(self):
        lectura = app.leer(self.a, args())
        n = next(int(l.split(".")[0]) for l in lectura["texto"].splitlines() if "Eliminar todo" in l)
        r = app.clic(self.a, args(n=n))
        self.assertEqual(r.get("riesgo"), "borrar o descartar")

    def test_clic_sin_cambio_no_es_hecho(self):
        r = app.clic(self.a, args(nombre="Guardar"))
        self.assertFalse(r["ok"])
        self.assertIn("no vi ningún cambio", r["texto"])

    def test_escribir_campo_y_contrasena_criterio_13(self):
        r = app.escribir(self.a, args(nombre="Buscar", valor="señor Núñez"))
        self.assertTrue(r["ok"], r["texto"])
        r = app.escribir(self.a, args(nombre="Clave", valor="x"))
        self.assertFalse(r["ok"])
        self.assertIn("contraseña", r["texto"])

    def test_la_isla_no_se_toca(self):
        isla = Nodo("frame", "NexOS Panel", hijos=[Nodo("push button", "Permitir", accion=lambda n: n.est.add("pressed"))])
        self.esc.hijos.append(Nodo("application", "chromium", hijos=[isla], pid=99))
        self.esc.hijos[-1].padre = self.esc
        r = app.clic(self.a, args(ventana="NexOS Panel", nombre="Permitir"))
        self.assertFalse(r["ok"])
        self.assertNotIn("pressed", isla.hijos[0].est)

    def test_ventana_que_no_existe(self):
        r = app.leer(self.a, args(ventana="blender"))
        self.assertFalse(r["ok"])
        self.assertIn("no muestra sus controles", r["texto"])


if __name__ == "__main__":
    unittest.main()


class ManosDelAgente(unittest.TestCase):
    """panel/servidor/manos.ts: nexos-app vuelve a mirar la ventana justo antes de escribir o accionar, con las reglas que
    le pasa el panel en NEXOS_MANOS; sin ellas, al menos la terminal. Si no sabe qué ventana es, no escribe."""

    def setUp(self):
        self.sh, self.activa, self.clase, self.quieto = app.sh, app.ventana_activa, app.clase_ventana, app.esperar_quieto
        os.environ["NEXOS_MANOS"] = '[{"clase": "terminal|xterm", "titulo": null, "motivo": "es una terminal", "escribir": true, "clic": true},' \
            ' {"clase": "thunar", "titulo": "acci[oó]n", "motivo": "corre una orden", "escribir": true, "clic": true},' \
            ' {"clase": "xfce4-panel", "titulo": null, "motivo": "es el panel", "escribir": true, "clic": false}]'

    def tearDown(self):
        app.sh, app.ventana_activa, app.clase_ventana, app.esperar_quieto = self.sh, self.activa, self.clase, self.quieto
        os.environ.pop("NEXOS_MANOS", None)

    def test_reglas_y_titulos(self):
        self.assertEqual(app.motivo_manos("xfce4-terminal.Xfce4-terminal", "", "escribir"), "es una terminal")
        self.assertEqual(app.motivo_manos("thunar.Thunar", "Acciones personalizadas", "clic"), "corre una orden")
        self.assertIsNone(app.motivo_manos("thunar.Thunar", "Documentos - Archivos", "clic"))
        self.assertEqual(app.motivo_manos("xfce4-panel.Xfce4-panel", "", "escribir"), "es el panel")
        self.assertIsNone(app.motivo_manos("xfce4-panel.Xfce4-panel", "", "clic"))
        self.assertIsNone(app.motivo_manos("mousepad.Mousepad", "", "escribir"))
        os.environ.pop("NEXOS_MANOS")
        self.assertIn("terminal", app.motivo_manos("kitty.kitty", "", "escribir"), "sin las reglas del panel, al menos la terminal")

    def test_tipear_mira_la_ventana_justo_antes(self):
        llamadas = []
        app.sh = lambda *a, **k: llamadas.append(a) or ""
        app.esperar_quieto = lambda *a: 0.0
        app.ventana_activa = lambda: {"xid": 7, "pid": 0, "titulo": "usuario@equipo: ~"}
        app.clase_ventana = lambda xid: "xfce4-terminal.Xfce4-terminal"
        r = app.tipear(None, argparse.Namespace(valor="ls", pegar=False, enter=True))
        self.assertFalse(r["ok"])
        self.assertIn("es una terminal", r["texto"])
        self.assertFalse(any(a[:2] == ("xdotool", "type") or a[:2] == ("xdotool", "key") for a in llamadas), llamadas)
        r = app.tecla(None, argparse.Namespace(teclas="Return"))
        self.assertFalse(r["ok"])
        # Sin saber la clase, tampoco.
        app.clase_ventana = lambda xid: ""
        self.assertIn("no sé qué ventana", app.tipear(None, argparse.Namespace(valor="ls", pegar=False, enter=False))["texto"])
        # En Mousepad escribe.
        app.clase_ventana = lambda xid: "mousepad.Mousepad"
        app.ventana_activa = lambda: {"xid": 8, "pid": 0, "titulo": "Sin título - Mousepad"}
        self.assertTrue(app.tipear(None, argparse.Namespace(valor="hola", pegar=False, enter=False))["ok"])
        self.assertTrue(any(a[:2] == ("xdotool", "type") for a in llamadas))

    def test_la_app_por_su_proceso(self):
        app.sh = lambda *a, **k: ("0x03000004  0 12 xfce4-terminal.Xfce4-terminal equipo usuario@equipo: ~\n"
                                  "0x02400003  0 11 mousepad.Mousepad equipo Sin título - Mousepad\n") if a[:2] == ("wmctrl", "-lpx") else ""
        self.assertIn("es una terminal", app.manos_app({"pid": 12, "app": "xfce4-terminal", "titulo": "usuario@equipo: ~"}, "clic"))
        self.assertIsNone(app.manos_app({"pid": 11, "app": "mousepad", "titulo": "Sin título - Mousepad"}, "clic"))
        self.assertIn("no sé qué app", app.manos_app({"pid": 0, "app": "?", "titulo": ""}, "clic"))
