# Ecosistema y memoria común (docs/ecosistema-memoria-comun-spec.md). Activo de fábrica (sección 10b).
# El núcleo es el de la app AgentesNexo (`agentesnexo-app/nucleo`, eco_kit), traído como entrada del flake y fijado por
# commit: NexOS no copia su código (criterio 1). Una mejora del núcleo llega con `nix flake update eco-nucleo` y se vuelve
# atrás con la generación anterior.
{ config, lib, pkgs, ecoNucleo, ... }:
let
  cfg = config.nexos.eco;
  usuario = config.nexos.usuario;
  raiz = "/var/lib/nexos/eco/${usuario}";

  # El núcleo, la orden `eco` y nexos-eco-iniciar (eco-cli.nix: los usa también la prueba del vigía en una VM).
  inherit (import ./eco-cli.nix { inherit pkgs ecoNucleo; }) kit eco iniciar maquina;
  # La app de agentes en modo web (núcleo, pedido 5; spec, sección 10g): la interfaz de la app compilada desde el mismo
  # commit fijado del repo, servida por el servicio del núcleo. Sin Tauri: la ventana es el Chromium que ya corre.
  agentesWeb = pkgs.buildNpmPackage {
    pname = "agentesnexo-app-web";
    version = "0.1.0";
    src = ecoNucleo;            # el repo entero: la interfaz importa plantillas de ../nucleo
    sourceRoot = "source/app";
    npmDepsHash = "sha256-QVBVDZIpn+lxzcL/kHcDXO9/3QML2ZUZ0lOUgIZBPno=";
    npmFlags = [ "--ignore-scripts" ];               # sin descargas en la instalación (navegadores de prueba, etc.)
    env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = "1";
    installPhase = "runHook preInstall; cp -r dist $out; runHook postInstall";
  };
  agentes = pkgs.writeScriptBin "nexos-agentes"
    ("#!${pkgs.python3}/bin/python3 -I\n" + builtins.readFile ./panel/scripts/nexos-agentes.py);
  agentesEscritorio = pkgs.makeDesktopItem {
    name = "nexos-agentes";
    desktopName = "Agentes";
    genericName = "Equipo de agentes";
    comment = "El equipo de agentes de NexOS: fichas, tareas y memoria";
    exec = "nexos-agentes";
    icon = "system-users";
    categories = [ "System" "Utility" ];
    keywords = [ "agentes" "equipo" "nexos" "memoria" ];
    startupWMClass = "127.0.0.1__abrir";   # la ventana de la app en el Chromium de la isla (para que el dock la asocie)
  };
  mantener = pkgs.writeScriptBin "nexos-eco-mantener"
    ("#!${pkgs.python3}/bin/python3 -I\n" + builtins.readFile ./panel/scripts/nexos-eco-mantener.py);
  # La memoria se mantiene sola (sección 10c): temporizadores de usuario, prioridad mínima, sin modelo, nunca durante un
  # pedido (el script lo comprueba). Persistent: si el equipo estuvo apagado, corre lo atrasado al volver.
  tarea = nombre: cuando: {
    services."nexos-eco-${nombre}" = {
      description = "NexOS: mantenimiento de la memoria (${nombre})";
      unitConfig.ConditionPathExists = "${raiz}/config.json";
      path = [ pkgs.git pkgs.coreutils ];   # el respaldo del núcleo usa git (los servicios de usuario arrancan con un PATH mínimo)
      environment.PYTHONDONTWRITEBYTECODE = "1";
      serviceConfig = { Type = "oneshot"; ExecStart = "${mantener}/bin/nexos-eco-mantener ${nombre}"; Nice = 19; CPUWeight = 10; IOSchedulingClass = "idle"; };
    };
    timers."nexos-eco-${nombre}" = {
      wantedBy = [ "timers.target" ];
      timerConfig = cuando // { Persistent = true; };
    };
  };
in {
  options.nexos.eco.enable = lib.mkOption {
    type = lib.types.bool;
    default = true;
    description = "Memoria común, cerebro y agentes de fábrica (núcleo eco_kit de la app AgentesNexo).";
  };

  config = lib.mkIf cfg.enable {
    environment.pathsToLink = [ "/share/eco-kit" ];
    environment.systemPackages = [ kit eco iniciar mantener agentes agentesEscritorio pkgs.python3 pkgs.git ];
    systemd.user = lib.mkMerge [
      (tarea "respaldo" { OnStartupSec = "10min"; OnUnitActiveSec = "30min"; })
      (tarea "diaria" { OnCalendar = "daily"; RandomizedDelaySec = "1h"; })
      (tarea "semanal" { OnCalendar = "weekly"; RandomizedDelaySec = "2h"; })
      (tarea "informe" { OnCalendar = "*-*-01,15 10:00"; })
      (tarea "indexar" { OnStartupSec = "15min"; OnUnitActiveSec = "1h"; })
      # La conciencia de la máquina, fase 2: el estado vigente cada minuto y el diario (eco-cli.nix).
      maquina
      # El servicio del núcleo para la app de agentes: lo arranca nexos-agentes y se apaga solo a los 5 min sin uso.
      { services.nexos-agentes-servicio = {
        description = "NexOS: app de agentes (servicio del núcleo en modo web, a pedido)";
        unitConfig.ConditionPathExists = "${raiz}/config.json";
        # /run/current-system/sw: claude, codex, ollama y lo demás del sistema. Los servicios de usuario arrancan con un PATH
        # mínimo y las sesiones de los agentes que abre el núcleo lo heredan (núcleo 3b67cec, "Sin conexión con el motor").
        path = [ pkgs.git pkgs.coreutils "/run/current-system/sw" ];
        environment = { ECO_RAIZ = raiz; ECO_SESIONES = "apedido"; PYTHONDONTWRITEBYTECODE = "1"; };
        # --tema: la paleta de NexOS v3 sobre la de la app (núcleo, nucleo-nexos-paleta).
        serviceConfig = { ExecStart = "${eco}/bin/eco servicio correr --interfaz ${agentesWeb} --tema ${./escritorio/agentes-tema.css} --inactivo-min 5"; Restart = "no"; Nice = 5; };
      }; }
      # Cada inicio de sesión (y después de cada cambio del núcleo): arma la raíz, ~/Cerebro, las skills, el respaldo y
      # corre `generar` para los cuatro motores. Lo que ya existe no se toca. Prioridad mínima.
      { services.nexos-eco-iniciar = {
        description = "NexOS: memoria común (arma la raíz de eco y genera la configuración de los motores)";
        wantedBy = [ "default.target" ];
        unitConfig.ConditionPathIsDirectory = raiz;
        path = [ pkgs.git pkgs.coreutils ];
        environment = { ECO_KIT = "/run/current-system/sw/share/eco-kit"; PYTHONDONTWRITEBYTECODE = "1"; };
        serviceConfig = {
          Type = "oneshot";
          ExecStart = "${iniciar}/bin/nexos-eco-iniciar";
          Nice = 19;
          IOSchedulingClass = "idle";
        };
      }; }
    ];

    # La raíz va FUERA de la casa (sección 3.1): el núcleo no abre agentes debajo de una carpeta con .claude (hallazgo
    # S1) y en NexOS existe ~/.claude. 700 y del usuario: nadie más la ve. /var/lib/nexos/eco es un subvolumen de btrfs
    # ("v"), así el punto de restauración de cada pedido le saca un snapshot como a /home y Deshacer devuelve la memoria.
    systemd.tmpfiles.rules = [
      "d /var/lib/nexos 0755 root root - -"
      "v /var/lib/nexos/eco 0755 root root - -"
      "d ${raiz} 0700 ${usuario} users - -"
    ];

  };
}
