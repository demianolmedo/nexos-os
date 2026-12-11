"""Pruebas de nexos-skills: las skills de NexOS se enlazan al aplicar el sistema (arreglo del 10-dic)."""
import importlib.util
import json
import os
import tempfile
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("nexos_skills", os.path.join(AQUI, "..", "scripts", "nexos-skills.py"))
sk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(sk)


class Skills(unittest.TestCase):
    def test_enlaza_respeta_las_propias_y_las_apagadas(self):
        d = tempfile.mkdtemp()
        fab, real = os.path.join(d, "fabrica"), os.path.join(d, "real")
        for n in ("documentos", "imagenes", "correo", "blender"):
            os.makedirs(os.path.join(fab, n))
            open(os.path.join(fab, n, "SKILL.md"), "w").write("x")
        os.makedirs(os.path.join(real, "documentos"))                          # copia personalizada: gana
        open(os.path.join(real, "documentos", "SKILL.md"), "w").write("mía")
        os.symlink("/otro/lado/imagenes", os.path.join(real, "imagenes"))       # enlace viejo: se rehace
        os.symlink(os.path.join(fab, "correo"), os.path.join(real, "correo"))   # apagada: se saca
        hechas, sacadas = sk.enlazar(real, fab, {"correo"})
        self.assertEqual(sorted(hechas), ["blender", "imagenes"])
        self.assertEqual(sacadas, ["correo"])
        self.assertFalse(os.path.islink(os.path.join(real, "documentos")))
        self.assertEqual(open(os.path.join(real, "documentos", "SKILL.md")).read(), "mía")
        self.assertEqual(os.readlink(os.path.join(real, "imagenes")), os.path.join(fab, "imagenes"))
        self.assertFalse(os.path.lexists(os.path.join(real, "correo")))
        self.assertEqual(sk.enlazar(real, fab, {"correo"}), ([], []))           # la segunda vez no hay nada que hacer

    def test_el_enlace_a_una_skill_que_ya_no_esta_se_saca(self):
        d = tempfile.mkdtemp()
        fab, real = os.path.join(d, "fabrica"), os.path.join(d, "real")
        os.makedirs(os.path.join(fab, "documentos"))
        open(os.path.join(fab, "documentos", "SKILL.md"), "w").write("x")
        os.makedirs(real)
        os.symlink(os.path.join(fab, "firefox-navigate"), os.path.join(real, "firefox-navigate"))   # su paquete se quitó
        os.symlink("/otro/lado/roto", os.path.join(real, "ajeno"))                                  # roto, pero no es de la fábrica
        hechas, sacadas = sk.enlazar(real, fab, set())
        self.assertEqual((hechas, sacadas), (["documentos"], ["firefox-navigate"]))
        self.assertFalse(os.path.lexists(os.path.join(real, "firefox-navigate")))
        self.assertTrue(os.path.islink(os.path.join(real, "ajeno")), "lo ajeno no se toca")

    def test_sin_fabrica_no_hace_nada(self):
        self.assertEqual(sk.enlazar(tempfile.mkdtemp(), "/no/existe", set()), ([], []))

    def test_la_skill_de_un_programa_solo_con_su_app(self):
        # decisión del 10-dic: la skill blender salía prendida y para todos sin Blender instalado.
        d = tempfile.mkdtemp()
        fab, real, bin_dir = os.path.join(d, "fabrica"), os.path.join(d, "real"), os.path.join(d, "bin")
        os.makedirs(bin_dir)
        for n in ("documentos", "blender", "firefox-navigate"):
            os.makedirs(os.path.join(fab, n))
            open(os.path.join(fab, n, "SKILL.md"), "w").write("x")
        cat = os.path.join(d, "capacidades.json")
        with open(cat, "w") as f:
            json.dump({"entradas": [
                {"id": "blender", "tipo": "app", "binario": "blender", "skills_nexos": ["blender"]},
                {"id": "firefox", "tipo": "app", "binario": "firefox"},
                {"id": "firefox-skills", "tipo": "skill", "programa": "firefox", "carpetas": ["firefox-navigate"]},
            ]}, f)
        self.assertEqual(sk.sin_su_programa(cat, bin_dir), {"blender", "firefox-navigate"})
        os.makedirs(real)
        os.symlink(os.path.join(fab, "blender"), os.path.join(real, "blender"))   # enlazada de antes, sin la app: se saca
        hechas, sacadas = sk.enlazar(real, fab, sk.sin_su_programa(cat, bin_dir))
        self.assertEqual((hechas, sacadas), (["documentos"], ["blender"]))
        # Con Blender instalado (quien ya tenía la app), la skill vuelve; Firefox sigue sin su skill.
        open(os.path.join(bin_dir, "blender"), "w").close()
        self.assertEqual(sk.sin_su_programa(cat, bin_dir), {"firefox-navigate"})
        self.assertEqual(sk.enlazar(real, fab, sk.sin_su_programa(cat, bin_dir)), (["blender"], []))
        self.assertEqual(sk.sin_su_programa("/no/existe", bin_dir), set(), "sin catálogo no saca nada")


if __name__ == "__main__":
    unittest.main()
