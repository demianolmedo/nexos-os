"""Pruebas de nexos-limpieza sin nix (auditoría A1 y M1): la limpieza de 14 días no borra las generaciones que tienen
punto de Deshacer, y en lo demás hace lo mismo que nix-env --delete-generations 14d.

Correr: python3 -m unittest discover -s flake/panel/pruebas -p 'test_limpieza.py' -v
"""
import importlib.util
import json
import os
import sys
import tempfile
import unittest

AQUI = os.path.dirname(os.path.abspath(__file__))
_spec = importlib.util.spec_from_file_location("nexos_limpieza", os.path.join(AQUI, "..", "scripts", "nexos-limpieza.py"))
L = importlib.util.module_from_spec(_spec)
sys.modules["nexos_limpieza"] = L
_spec.loader.exec_module(L)

DIA = 86400
AHORA = 1_800_000_000.0


class Regla(unittest.TestCase):
    def test_como_nix_env_14d(self):
        # 1..4 de hace 30, 25, 20 y 15 días; 5 y 6 de esta semana; en uso la 6.
        gens = [(1, AHORA - 30 * DIA), (2, AHORA - 25 * DIA), (3, AHORA - 20 * DIA), (4, AHORA - 15 * DIA),
                (5, AHORA - 3 * DIA), (6, AHORA - DIA)]
        self.assertEqual(L.a_borrar(gens, 6, set(), AHORA, 14), [1, 2, 3], "la 4 estaba en uso hace 14 días: queda")

    def test_respeta_los_puntos_de_deshacer(self):
        gens = [(1, AHORA - 30 * DIA), (2, AHORA - 25 * DIA), (3, AHORA - 20 * DIA), (4, AHORA - 15 * DIA), (5, AHORA - DIA)]
        self.assertEqual(L.a_borrar(gens, 5, {2}, AHORA, 14), [1, 3])

    def test_nunca_la_actual(self):
        gens = [(1, AHORA - 30 * DIA), (2, AHORA - 25 * DIA), (3, AHORA - 20 * DIA)]
        # En uso la 1 (después de volver atrás): la 3 era la de hace 14 días, se borra solo la 2.
        self.assertEqual(L.a_borrar(gens, 1, set(), AHORA, 14), [2])
        self.assertEqual(L.a_borrar(gens, 2, set(), AHORA, 14), [1])

    def test_todo_reciente_no_borra(self):
        self.assertEqual(L.a_borrar([(7, AHORA - DIA), (8, AHORA)], 8, set(), AHORA, 14), [])


class Equipo(unittest.TestCase):
    """Un /nix/var/nix/profiles y un /.snapshots/nexos de mentira en una carpeta temporal."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        r = self.tmp.name
        self.perfiles = os.path.join(r, "profiles")
        self.puntos = os.path.join(r, "puntos")
        os.makedirs(os.path.join(self.perfiles, "per-user", "root"))
        os.makedirs(self.puntos)
        self.sistema = os.path.join(self.perfiles, "system")
        for n, dias in [(40, 30), (41, 25), (42, 20), (43, 15), (44, 2), (45, 1)]:
            enlace = os.path.join(self.perfiles, f"system-{n}-link")
            os.symlink(f"/nix/store/x-sistema-{n}", enlace)
            os.utime(enlace, (AHORA - dias * DIA, AHORA - dias * DIA), follow_symlinks=False)
        os.symlink("system-45-link", self.sistema)
        os.symlink("/nix/store/x-perfil-3", os.path.join(self.perfiles, "per-user", "root", "profile-3-link"))
        os.symlink("profile-3-link", os.path.join(self.perfiles, "per-user", "root", "profile"))
        for pid, gen in [("p1", 41), ("p2", 44), ("roto", "no")]:
            os.makedirs(os.path.join(self.puntos, pid))
            with open(os.path.join(self.puntos, pid, "meta.json"), "w") as f:
                json.dump({"id": pid, "generacion": gen}, f)

    def tearDown(self):
        self.tmp.cleanup()

    def limpiar(self, simular=False):
        corridos = []
        cmds = L.limpiar(14, simular=simular, ahora=AHORA, perfiles=self.perfiles, sistema=self.sistema, puntos=self.puntos,
                         otros=[], ejecutar=corridos.append)
        return cmds, corridos

    def test_lee_los_puntos(self):
        self.assertEqual(L.protegidas(self.puntos), {41, 44})

    def test_generaciones_y_la_actual(self):
        gens, actual = L.generaciones(self.sistema)
        self.assertEqual([g for g, _ in gens], [40, 41, 42, 43, 44, 45])
        self.assertEqual(actual, 45)

    def test_limpieza_entera(self):
        cmds, corridos = self.limpiar()
        self.assertEqual(corridos, cmds)
        self.assertEqual(cmds[0], ["nix-env", "-p", self.sistema, "--delete-generations", "40", "42"],
                         "la 41 tiene punto de Deshacer; la 43 era la que estaba en uso hace 14 días")
        self.assertEqual(cmds[1], ["nix-env", "-p", os.path.join(self.perfiles, "per-user", "root", "profile"), "--delete-generations", "14d"])
        self.assertEqual(cmds[-1], ["nix-store", "--gc"])
        self.assertEqual(len(cmds), 3, "el perfil del sistema no se limpia con la regla común")

    def test_simular_no_corre_nada(self):
        cmds, corridos = self.limpiar(simular=True)
        self.assertEqual(corridos, [])
        self.assertTrue(cmds)


class Modulo(unittest.TestCase):
    def test_la_base_no_usa_nix_gc(self):
        """nix.gc borraría las generaciones de Deshacer: la base usa nexos-limpieza, y ningún equipo lo vuelve a prender."""
        raiz = os.path.join(AQUI, "..", "..")
        with open(os.path.join(raiz, "nexos.nix")) as f:
            base = f.read()
        self.assertIn("nexos-limpieza", base)
        self.assertIn("nix.gc.automatic = lib.mkDefault false", base)
        # Los días salen de nexos.limpiezaDias (30 de fábrica, 10-dic); el valor evaluado lo mira el check limpieza-config.
        self.assertIn("--dias ${toString config.nexos.limpiezaDias}", base)
        carpeta = os.path.join(raiz, "hosts")
        for host in sorted(os.listdir(carpeta)) if os.path.isdir(carpeta) else []:
            if host.endswith(".nix"):
                with open(os.path.join(carpeta, host)) as f:
                    self.assertNotIn("nix.gc", f.read(), host)


if __name__ == "__main__":
    unittest.main()
