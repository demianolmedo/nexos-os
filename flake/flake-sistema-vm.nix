# Prueba de NixOS en una VM de que el flake del sistema es del administrador (auditoría del 9-dic, C2).
# Se corre sin sudo, porque los builds de Nix no piden la clave: nix build .#checks.x86_64-linux.flake-sistema
#
# Es una prueba de hecho, no de lectura: un programa que corre como la persona intenta todo lo que puede para que
# nexos-apply (root, sin clave) construya algo suyo, y no lo consigue:
#  - escribir el flake o un gancho de git;
#  - un nombre de paquete que es una orden;
#  - volver con una lista propia o con una ruta que sale de los puntos de restauración;
#  - traer un bundle sin firma, o firmado con su propia llave.
# Después, el camino de desarrollo explícito: una punta firmada por una llave de los firmantes entra, se aplica y conserva
# las apps del equipo. Y si algo del flake deja de ser de root, no se construye hasta que el servicio lo corrige.
# nixos-rebuild es uno falso que anota cada llamada: se prueba quién llega a construir, no la construcción.
{ pkgs }:
let
  python = pkgs.python3;
  apply = pkgs.writeScriptBin "nexos-apply" ("#!${python}/bin/python3\n" + builtins.readFile ./panel/scripts/nexos-apply.py);
  fuente = pkgs.runCommand "flake-de-prueba" { } ''
    mkdir -p $out/hosts
    echo '{ description = "flake de prueba"; outputs = { self }: { }; }' > $out/flake.nix
    echo '[ "hello" ]' > $out/apps.json
    echo '{ }' > $out/hosts/vm.nix
  '';
  rebuildFalso = pkgs.writeShellScriptBin "nixos-rebuild" ''echo "$*" >> /var/lib/prueba/reconstrucciones'';
in
pkgs.testers.runNixOSTest {
  name = "nexos-flake-sistema";
  nodes.maquina = { ... }: {
    imports = [ ./flake-sistema.nix ];
    nexos.flakeFuente = fuente;
    system.disableInstallerTools = true;   # sin el nixos-rebuild de verdad: el falso anota
    environment.systemPackages = [ apply rebuildFalso pkgs.git pkgs.openssh python ];
    environment.etc."nexos/config.json".text = builtins.toJSON {
      flake = "/etc/nexos/flake"; host = "vm"; firmantes = "/var/lib/prueba/firmantes";
    };
    users.users.persona = { isNormalUser = true; };
    # La misma regla que panel.nix: nexos-apply sin clave para la persona.
    security.sudo.extraRules = [{ users = [ "persona" ]; commands = [ { command = "/run/current-system/sw/bin/nexos-apply"; options = [ "NOPASSWD" ]; } ]; }];
    systemd.tmpfiles.rules = [ "d /var/lib/prueba 0755 root root - -" "d /.snapshots/nexos 0700 root root - -" ];
  };

  testScript = ''
    import shlex

    F = "/etc/nexos/flake"
    APPLY = "sudo -n /run/current-system/sw/bin/nexos-apply"

    def como(usuario, orden):
        return maquina.succeed(f"runuser -u {usuario} -- sh -c {shlex.quote(orden)}")

    def falla_como(usuario, orden):
        return maquina.fail(f"runuser -u {usuario} -- sh -c {shlex.quote(orden)}")

    def construcciones():
        return maquina.succeed("cat /var/lib/prueba/reconstrucciones 2>/dev/null || true").strip()

    def cabeza():
        return maquina.succeed(f"git -C {F} rev-parse HEAD").strip()

    maquina.start()
    maquina.wait_for_unit("nexos-flake-sistema.service")

    with subtest("el flake del sistema: de root, con git, armado desde la generación aplicada"):
        print(maquina.succeed("journalctl -u nexos-flake-sistema -o cat --no-pager"))
        permisos = maquina.succeed(f"stat -c '%U:%G %a' {F} {F}/flake.nix {F}/apps.json {F}/.git {F}/.git/config").split()
        assert permisos == ["root:root", "755", "root:root", "644", "root:root", "644", "root:root", "755", "root:root", "644"], permisos
        assert "flake del sistema pasa a" in maquina.succeed(f"git -C {F} log --format=%s")
        print(maquina.succeed(f"git -C {F} status --short") or "(limpio)")

    with subtest("C2: un programa que corre como la persona no consigue que root construya algo suyo"):
        inicial = cabeza()
        falla_como("persona", f"echo '# de la persona' >> {F}/flake.nix")
        falla_como("persona", f"echo 'touch /root/pwned' > {F}/.git/hooks/post-commit")
        falla_como("persona", f"{APPLY} instalar 'hello;touch /root/pwned'")
        como("persona", "echo '[\"cualquiera\"]' > ~/apps.json")
        print(maquina.fail(f"runuser -u persona -- {APPLY} volver 1 /home/persona/apps.json"))
        falla_como("persona", f"{APPLY} volver 1 /.snapshots/nexos/../../home/persona/apps.json")
        falla_como("persona", f"{APPLY} volver 1 /.snapshots/nexos/20261209-120000/../../../home/persona/apps.json")
        # Un bundle sin firma.
        como("persona", f"cp -r {F} ~/malo && cd ~/malo && echo '# malicioso' >> flake.nix && "
                        "git -c user.name=p -c user.email=p@x commit -qam malo && git branch -f sistema && git bundle create ~/malo.bundle sistema")
        print(maquina.fail(f"runuser -u persona -- {APPLY} traer /home/persona/malo.bundle sistema"))
        # Firmado con una llave de la persona (no está en los firmantes; firmantes todavía vacío: traer apagado).
        como("persona", "ssh-keygen -q -t ed25519 -N ''' -f ~/llave && cd ~/malo && echo '# firmado' >> flake.nix && "
                        "git -c user.name=p -c user.email=p@x -c gpg.format=ssh -c user.signingkey=$HOME/llave commit -S -qam firmado && "
                        "git branch -f sistema && git bundle create ~/firmado.bundle sistema")
        print(maquina.fail(f"runuser -u persona -- {APPLY} traer /home/persona/firmado.bundle sistema"))
        maquina.succeed("ssh-keygen -q -t ed25519 -N ''' -f /root/firma")
        maquina.succeed("printf 'nexos namespaces=\"git\" %s\\n' \"$(cat /root/firma.pub)\" > /var/lib/prueba/firmantes")
        salida = maquina.fail(f"runuser -u persona -- {APPLY} traer /home/persona/firmado.bundle sistema")
        print(salida)
        assert "no está firmada por una llave" in salida, salida
        assert construcciones() == "", construcciones()
        assert cabeza() == inicial
        maquina.fail("test -e /root/pwned")
        assert maquina.succeed(f"cat {F}/apps.json").split() == ["[", '"hello"', "]"]

    with subtest("el camino de desarrollo: una punta firmada por los firmantes entra y conserva las apps del equipo"):
        maquina.succeed(f"cp -r {F} /root/dev && cd /root/dev && echo '# cambio de desarrollo' >> flake.nix && echo '[]' > apps.json && "
                        "git -c user.name=dev -c user.email=dev@x -c gpg.format=ssh -c user.signingkey=/root/firma commit -S -qam desarrollo && "
                        "git branch -f sistema && git bundle create /home/persona/ok.bundle sistema && chmod 644 /home/persona/ok.bundle")
        print(como("persona", f"{APPLY} traer /home/persona/ok.bundle sistema"))
        assert "# cambio de desarrollo" in maquina.succeed(f"cat {F}/flake.nix")
        assert maquina.succeed(f"cat {F}/apps.json").split() == ["[", '"hello"', "]"]
        # nexos-apply suma sus opciones (por ejemplo --log-format internal-json, para el avance): se compara la orden y el flake.
        assert construcciones().split()[:3] == ["switch", "--flake", "/etc/nexos/flake#vm"], construcciones()
        assert maquina.succeed(f"stat -c '%U %a' {F}/flake.nix").split() == ["root", "644"]
        print(maquina.succeed(f"git -C {F} log --format='%h %s'"))

    with subtest("si algo del flake deja de ser de root, no se construye; el servicio lo corrige"):
        maquina.succeed(f"chown persona {F}/hosts/vm.nix")
        salida = maquina.fail(f"runuser -u persona -- {APPLY} aplicar")
        print(salida)
        assert "no es solo del administrador" in salida
        maquina.succeed("systemctl restart nexos-flake-sistema")
        como("persona", f"{APPLY} aplicar")
        assert construcciones().splitlines()[-1].split()[:3] == ["switch", "--flake", "/etc/nexos/flake#vm"], construcciones()
  '';
}
