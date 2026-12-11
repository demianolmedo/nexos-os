# El vigía de la máquina (docs/conciencia-de-la-maquina-spec.md, fase 1): escucha el registro del sistema, udev, la red,
# las ventanas (la clase, nunca el título) y las instalaciones, y anota lo que pasa en <raíz del núcleo>/panel/maquina
# (30 días, 50 MB), donde lo lee el núcleo para la app Agentes. Prendido de fábrica, sin configurar nada; el interruptor y
# "Borrar lo anotado" están en la app (compartido/vigia-ajustes.json y vigia-borrar.json). Duerme hasta que algo pasa:
# prioridad mínima y un techo de memoria por si algo se descontrola.
# Lo importa panel.nix; la prueba en una VM (vigia-vm.nix, checks.vigia-vm) importa este mismo módulo.
{ pkgs, ... }:
let
  # -I como los scripts del ecosistema (sin rutas del usuario en sys.path).
  nexos-vigia = pkgs.writeScriptBin "nexos-vigia" ("#!${pkgs.python3}/bin/python3 -I\n" + builtins.readFile ./panel/scripts/nexos-vigia.py);
in {
  config = {
    environment.systemPackages = [ nexos-vigia ];

    systemd.user.services.nexos-vigia = {
      description = "NexOS: vigía de la máquina (bitácora de lo que pasa en el equipo)";
      wantedBy = [ "default.target" ];
      after = [ "graphical-session.target" ];
      # journalctl, udevadm, systemctl, nmcli, xprop y xdg-user-dir del sistema que corre (los servicios de usuario
      # arrancan con un PATH mínimo).
      path = [ "/run/current-system/sw" ];
      environment.PYTHONDONTWRITEBYTECODE = "1";
      serviceConfig = {
        ExecStart = "${nexos-vigia}/bin/nexos-vigia";
        ExecReload = "${pkgs.coreutils}/bin/kill -HUP $MAINPID";
        Restart = "always";
        RestartSec = 5;
        Nice = 19;
        CPUWeight = 10;
        IOSchedulingClass = "idle";
        MemoryMax = "150M";
      };
    };

    # El registro del sistema con tope propio (sin esto systemd deja crecer hasta el 10 % del disco; spec 1.5.3).
    services.journald.extraConfig = "SystemMaxUse=300M";
    # Los cierres quedan en el registro (el vigía los lee de ahí), pero sin volcado de memoria en disco: un volcado puede
    # traer claves y llenar la raíz.
    systemd.coredump.extraConfig = "Storage=none";
  };
}
