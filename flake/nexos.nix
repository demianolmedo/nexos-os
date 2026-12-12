{ config, lib, pkgs, ... }:
let
  # ask-local pasa por el panel (motor Local): hablarle a Ollama por su cuenta, con otras opciones, recargaba el modelo o
  # pisaba su caché, y el pedido siguiente de la isla reprocesaba todo (spec del Local rápido, 2.2). El pedido se ve en la isla.
  ask-local = pkgs.writeShellScriptBin "ask-local" ''
    t="''${XDG_RUNTIME_DIR:-/run/user/$(id -u)}/nexos/token"
    [ -r "$t" ] || { echo "el panel de NexOS no está corriendo"; exit 1; }
    ${pkgs.curl}/bin/curl -sN -H "X-Nexos-Token: $(cat "$t")" -H "Content-Type: application/json" \
      -d "$(${pkgs.jq}/bin/jq -n --arg p "$*" '{texto: $p, motor: "local", directo: false}')" http://127.0.0.1:8765/api/ask \
      | ${pkgs.gnused}/bin/sed -n '/^event: fin$/{n;s/^data: //p}' | ${pkgs.jq}/bin/jq -r '.respuesta // .error'
  '';
  agent = pkgs.writeShellScriptBin "agent" ''
    AG=/etc/nexos/agents; SK=/etc/nexos/skills
    if [ -z "$1" ] || [ "$1" = "list" ]; then echo "Agentes:"; ls "$AG"/*.md 2>/dev/null | sed 's#.*/##;s/.md$//;s/^/  - /'; echo "Skills:"; ls "$SK"/*.md 2>/dev/null | sed 's#.*/##;s/.md$//;s/^/  - /'; exit 0; fi
    name="$1"; shift; role="$AG/$name.md"; [ -f "$role" ] || { echo "no existe agente '$name'"; exit 1; }
    sys="$(cat "$role")"; if [ "$1" = "--skill" ]; then sk="$SK/$2.md"; shift 2; [ -f "$sk" ] && sys="$sys
## Skill:
$(cat "$sk")"; fi
    # Claude Code no viene en la base (motor a pedido): se usa si la persona lo instaló desde Agentes.
    command -v claude >/dev/null || { echo "Claude Code no está instalado: elígelo en la app Agentes, en Conexiones."; exit 1; }
    claude -p "$*" --append-system-prompt "$sys"
  '';
in {
  imports = [ ./panel.nix ./escritorio.nix ./oido.nix ./gestos/modulo.nix ./eco.nix ./control-apps.nix ./flake-sistema.nix ];

  nixpkgs.config.allowUnfree = true;
  nix.settings.experimental-features = [ "nix-command" "flakes" ];
  networking.hostName = "nexos";
  networking.networkmanager.enable = true;

  # Lo que necesita un equipo cualquiera (auditoría del 9-dic, A1). Todo con mkDefault: el host o el instalador mandan.
  # - Castellano con teclado latinoamericano de fábrica; el instalador deja elegir el idioma, el país y el teclado.
  # - La zona horaria no se fija acá: la pone el instalador en /etc/localtime y se cambia desde el escritorio.
  # - Firmware redistribuible (WiFi y Bluetooth de casi todos los equipos), microcódigo, gráficos y Bluetooth.
  # - Memoria comprimida, TRIM del disco y limpieza semanal de la tienda (las generaciones viejas no llenan el disco).
  i18n.defaultLocale = lib.mkDefault "es_MX.UTF-8";
  # Los idiomas que ofrece el instalador (instalador/grafico/servicio.py, IDIOMAS): una sola lista para todos los
  # equipos, así el paquete de idiomas sale armado de la ISO.
  i18n.supportedLocales = lib.mkDefault (map (l: "${l}.UTF-8/UTF-8") [
    "es_AR" "es_BO" "es_CL" "es_CO" "es_CR" "es_DO" "es_EC" "es_ES" "es_GT" "es_MX" "es_PA" "es_PE" "es_PY" "es_US"
    "es_UY" "es_VE" "en_US"
  ]);
  services.xserver.xkb.layout = lib.mkDefault "latam";
  console.useXkbConfig = lib.mkDefault true;
  hardware.enableRedistributableFirmware = lib.mkDefault true;
  hardware.cpu.intel.updateMicrocode = lib.mkDefault config.hardware.enableRedistributableFirmware;
  hardware.cpu.amd.updateMicrocode = lib.mkDefault config.hardware.enableRedistributableFirmware;
  hardware.graphics.enable = lib.mkDefault true;
  hardware.bluetooth.enable = lib.mkDefault true;
  services.blueman.enable = lib.mkDefault true;   # XFCE no trae su propio gestor de Bluetooth
  zramSwap = { enable = lib.mkDefault true; memoryPercent = lib.mkDefault 50; };
  services.fstrim.enable = lib.mkDefault true;
  # Limpieza semanal de generaciones (auditoría A1) que respeta las que tienen punto de Deshacer (hallazgo M1: nix.gc las
  # borraba y Deshacer vuelve por número de generación). nix.gc queda apagado. De fábrica guarda 30 días (decisión del
  # 10-dic: el Deshacer sirve un mes); cada host lo cambia con nexos.limpiezaDias (la laptop de prueba, 14).
  nix.gc.automatic = lib.mkDefault false;
  systemd.services.nexos-limpieza = {
    description = "Limpieza de generaciones viejas de NixOS que respeta los puntos de Deshacer";
    path = [ config.nix.package ];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${pkgs.python3}/bin/python3 -I ${./panel/scripts/nexos-limpieza.py} --dias ${toString config.nexos.limpiezaDias}";
      Nice = 19;
      IOSchedulingClass = "idle";
    };
    startAt = lib.mkDefault "weekly";
  };
  systemd.timers.nexos-limpieza.timerConfig = { Persistent = true; RandomizedDelaySec = "45min"; };
  warnings = lib.optional config.nix.gc.automatic
    "nix.gc.automatic borra generaciones con punto de restauración de Deshacer: NexOS ya limpia con nexos-limpieza.";
  # Los archivos repetidos de la tienda se unen una vez por semana (no en cada instalación, que la hacía más lenta), y si
  # al instalar quedan menos de 3 GiB libres, Nix borra lo que ya nadie usa hasta tener 10 GiB (nunca generaciones).
  nix.optimise = { automatic = lib.mkDefault true; dates = lib.mkDefault [ "weekly" ]; };
  nix.settings.min-free = lib.mkDefault (3 * 1024 * 1024 * 1024);
  nix.settings.max-free = lib.mkDefault (10 * 1024 * 1024 * 1024);

  # El usuario del equipo (nexos.usuario). En la base pública no hay contraseña fija, ni llaves autorizadas, ni acceso
  # remoto, ni entrada automática: cada instalación los pone en su host (spec del ecosistema, 10d).
  users.users.${config.nexos.usuario} = {
    isNormalUser = true;
    extraGroups = [ "wheel" "video" "audio" "networkmanager" ];
  };
  security.sudo.wheelNeedsPassword = lib.mkDefault true;

  # Escritorio AMIGABLE: XFCE (iconos, menú, barra, ventanas, gestor de archivos)
  # Lo de NexOS corre solo en la sesión de una persona (11-dic, prueba de la ISO 004fec3). Las unidades de usuario son de
  # todos los usuarios: la pantalla de entrada (lightdm, un usuario del sistema) también arrancaba nexos-modelos (con red,
  # bajaba los modelos a su casa), el vigía, el inventario, los timers del núcleo y nexos-eco-iniciar, que fallaba ("no
  # existe /var/lib/nexos/eco/lightdm") y el vigía de la persona lo anotaba como error suyo en cada arranque. Un drop-in por
  # prefijo (nexos-.service.d y nexos-.timer.d: vale para toda unidad nexos-*) con ConditionUser=!@system. Como unidad en
  # texto y no como servicio: un servicio de NixOS trae Environment=PATH=… de fábrica, y como drop-in por prefijo pisaría
  # el PATH de cada nexos-* (nexos-oido se quedaría sin pipewire ni playerctl).
  systemd.user.units."nexos-.service" = { overrideStrategy = "asDropin"; text = "[Unit]\nConditionUser=!@system\n"; };
  systemd.user.units."nexos-.timer" = { overrideStrategy = "asDropin"; text = "[Unit]\nConditionUser=!@system\n"; };

  # Hora con Windows al lado (time.hardwareClockInLocalTime: la laptop y el equipo que el instalador deja junto a Windows).
  # Windows guarda la hora local en el reloj del equipo. Al apagar, save-hwclock de nixpkgs la escribe así (--localtime),
  # pero al arrancar nadie la lee como local: queda tomada como UTC. Prueba de la ISO ba73b26 (11-dic): tras un reinicio
  # limpio, 6 h atrás sin red. Este servicio la lee como hora local antes que el resto (antes de time-set.target y de
  # timesyncd). Probado en la VM de la ISO 004fec3, en tres intentos:
  #  - hwclock --hctosys espera un tic del reloj y en la VM se vence ("select() a /dev/rtc0 … expiró"): se lee de /sys;
  #  - /dev/rtc (udev) y /sys/class/rtc/rtc0 (el módulo rtc_cmos) no existen tan temprano: va después de que udev recorre
  #    los equipos y de cargar los módulos, y espera rtc0 hasta 10 s.
  #  Con eso, un reinicio limpio sin red: la hora bien (±10 s), el reloj en hora local y timedatectl coherente.
  # X-OnlyManualStart: no corre al aplicar una generación nueva (en un equipo andando, con el reloj escrito en UTC por la
  # sincronización del kernel, saltaría la hora); solo al arrancar.
  # /etc/adjtime con LOCAL (lo mismo que timedatectl set-local-rtc 1): systemd y timedatectl lo leen de la 3.a línea.
  environment.etc.adjtime = lib.mkIf config.time.hardwareClockInLocalTime { text = "0.0 0 0.0\n0\nLOCAL\n"; mode = "0644"; };
  systemd.services.nexos-reloj-local = lib.mkIf config.time.hardwareClockInLocalTime {
    description = "NexOS: leer el reloj del equipo como hora local (Windows al lado)";
    wantedBy = [ "sysinit.target" ];
    after = [ "systemd-udev-trigger.service" "systemd-modules-load.service" ];
    before = [ "sysinit.target" "time-set.target" "systemd-timesyncd.service" "shutdown.target" ];
    conflicts = [ "shutdown.target" ];
    unitConfig = { DefaultDependencies = false; "X-OnlyManualStart" = true; };
    restartIfChanged = false;
    serviceConfig.Type = "oneshot";
    script = ''
      r=/sys/class/rtc/rtc0; i=0
      while [ ! -r $r/time ] && [ $i -lt 50 ]; do sleep 0.2; i=$((i + 1)); done
      [ -r $r/time ] || { echo "sin reloj del equipo (rtc0): la hora queda como está"; exit 0; }
      date -s "$(cat $r/date) $(cat $r/time)"
    '';
  };

  # Revisión mensual del disco (btrfs scrub): encuentra bloques dañados antes de que falte el dato. Solo si la raíz es
  # btrfs, que es lo que deja el instalador. Antes estaba solo en la laptop y en la VM.
  services.btrfs.autoScrub = lib.mkIf ((config.fileSystems."/".fsType or "") == "btrfs") {
    enable = lib.mkDefault true; interval = lib.mkDefault "monthly"; fileSystems = lib.mkDefault [ "/" ];
  };
  services.xserver.enable = true;
  services.xserver.desktopManager.xfce.enable = true;
  services.displayManager.autoLogin = { enable = lib.mkDefault false; user = config.nexos.usuario; };

  # (Las Guest Additions de VirtualBox van solo en hosts/vbox.nix: en una máquina física no corresponden.)

  # Ollama de unstable: los modelos nuevos (qwen3.5) piden una versión reciente.
  services.ollama = { enable = true; package = pkgs.unstable.ollama; };

  # Claude Code y Codex no vienen en la base ni se bajan al instalar: son motores a pedido (panel/servidor/motores-a-pedido.ts).
  # Un solo navegador en la imagen: el de NexOS (Chromium, panel.nix), que el agente puede manejar. Firefox se suma
  # pidiéndolo ("instala Firefox"): con él andan abrir direcciones y lo que suena, no leer páginas ni hacer clic.
  environment.systemPackages = with pkgs; [
    git gh fastfetch curl wget htop ripgrep jq python3 tmux
    xfce.xfce4-terminal
    ask-local agent
  ];

  environment.etc."nexos/agents/coder.md".text = "Eres CODER de NexOS: programas/depuras con calidad, seguridad y simplicidad. Conciso. Español neutro de «tú», técnicos en inglés.";
  environment.etc."nexos/agents/ops.md".text = "Eres OPS de NexOS (NixOS): instalas/configuras/monitoreas. Todo reversible (rollback), least privilege, declarativo.";
  environment.etc."nexos/agents/researcher.md".text = "Eres RESEARCHER de NexOS: investigas con rigor, citas fuentes, distingues hecho de especulación.";
  environment.etc."nexos/agents/content.md".text = "Eres CONTENT de NexOS: claro y profesional, NUNCA emojis. No firmas por nadie.";
  environment.etc."nexos/skills/nixos-best-practices.md".text = "Cambios via configuration.nix. nixos-rebuild test antes de switch. Rollback si falla. Secretos como variables fuera del repo.";

  system.stateVersion = "25.11";
}
