# El núcleo tal cual, la orden `eco`, nexos-eco-iniciar y las unidades de usuario de la conciencia de la máquina. Los
# usan eco.nix y la prueba del vigía en una VM (vigia-vm.nix, criterios 20 y 21: el diario y el estado vigente).
{ pkgs, ecoNucleo }:
{
  # El núcleo tal cual (solo biblioteca estándar de Python), en una ruta estable del perfil del sistema.
  kit = pkgs.runCommand "eco-kit" { } ''
    mkdir -p $out/share
    cp -r ${ecoNucleo}/nucleo $out/share/eco-kit
    chmod -R u+w $out/share/eco-kit
    find $out/share/eco-kit -name __pycache__ -type d -prune -exec rm -rf {} +
  '';
  # `eco` con la raíz del usuario que lo corre. Sin .pyc: el núcleo está en el store, de solo lectura.
  eco = pkgs.writeShellScriptBin "eco" ''
    export ECO_RAIZ="''${ECO_RAIZ:-/var/lib/nexos/eco/$(${pkgs.coreutils}/bin/id -un)}"
    export ECO_SESIONES="''${ECO_SESIONES:-apedido}"   # agentes a pedido: sin proceso vivo por agente (núcleo, pedido 6)
    export PYTHONDONTWRITEBYTECODE=1
    exec ${pkgs.python3}/bin/python3 /run/current-system/sw/share/eco-kit/eco.py "$@"
  '';
  iniciar = pkgs.writeScriptBin "nexos-eco-iniciar"
    ("#!${pkgs.python3}/bin/python3 -I\n" + builtins.readFile ./panel/scripts/nexos-eco-iniciar.py);
  # Lo que el núcleo arma con la bitácora del vigía (fase 2, núcleo a119913): `eco maquina estado` (cada minuto: cada
  # problema abierto hace 10 minutos o más es una línea "Máquina:" del estado vigente, en [rojo] si el vigía lo marca así,
  # y pasa a [verde] al cerrarse) y `eco maquina diario` (el diario de cada día terminado en cerebro/sistema/maquina, a las
  # 00:10 y al arrancar). En NexOS no corre el latido de la Mac: lo hacen estos timers, con el usuario y su raíz. No
  # levantan el servicio y escriben solo si algo cambió. Sin la raíz del núcleo, salen bien sin hacer nada (un servicio de
  # NexOS que falla sería un aviso en rojo del vigía).
  maquina = let
    eco = "/run/current-system/sw/bin/eco";
    orden = o: pkgs.writeShellScript "nexos-maquina-${o}" ''
      [ -x ${eco} ] && [ -f "/var/lib/nexos/eco/$(${pkgs.coreutils}/bin/id -un)/config.json" ] || exit 0
      exec ${eco} maquina ${o}
    '';
    servicio = o: que: {
      description = "NexOS: ${que} (núcleo, eco maquina ${o})";
      path = [ pkgs.git pkgs.coreutils ];
      environment.PYTHONDONTWRITEBYTECODE = "1";
      serviceConfig = { Type = "oneshot"; ExecStart = orden o; Nice = 19; CPUWeight = 10; IOSchedulingClass = "idle"; LogLevelMax = "notice"; };
    };
  in {
    services.nexos-maquina-estado = servicio "estado" "el estado vigente con lo que anotó el vigía";
    timers.nexos-maquina-estado = { wantedBy = [ "timers.target" ]; timerConfig = { OnBootSec = "1min"; OnUnitActiveSec = "1min"; AccuracySec = "10s"; }; };
    services.nexos-maquina-diario = servicio "diario" "el diario de la máquina en el cerebro";
    timers.nexos-maquina-diario = { wantedBy = [ "timers.target" ]; timerConfig = { OnCalendar = "*-*-* 00:10"; OnStartupSec = "3min"; Persistent = true; }; };
  };
}
