# La ISO de NexOS (auditoría del 9-dic, C3): arranca directo en el instalador gráfico, a pantalla completa, sin
# escritorio ni comandos. Chromium en modo quiosco sobre cage (Wayland, una sola app) muestra la página; el servicio
# del instalador (servicio.py, root) particiona, instala y reinicia. Las cuentas del medio (nixos y root) quedan sin
# contraseña posible: otra consola (Ctrl+Alt+F2) pide entrar y nadie puede, y no hay acceso remoto.
# La ISO lleva el sistema base ya armado (sin motores: Claude Code y Codex se bajan cuando la persona elige uno) y las
# fuentes de nixpkgs y las entradas de lo que cada equipo arma al instalar: instala con red o sin ella, con los mismos
# pasos (sin red, la pantalla lo dice en una línea).
{ config, lib, pkgs, modulesPath, nexosInstalador, ... }:
let
  inherit (nexosInstalador) paquete base modelos;
  # La página del instalador no necesita nada de afuera: sin sincronización, sin telemetría ni informes, sin servicios
  # de Google de fondo (GCM, componentes, variaciones, navegación segura, sugerencias). En la VM del 10-dic, el Chromium
  # del instalador abría TCP 5228 (GCM) y QUIC 443 contra Google mientras instalaba.
  sinGoogle = [
    "--disable-background-networking" "--disable-component-update" "--disable-sync" "--disable-domain-reliability"
    "--disable-client-side-phishing-detection" "--disable-default-apps" "--disable-breakpad" "--no-pings"
    "--metrics-recording-only" "--no-service-autorun"
    "--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,CertificateTransparencyComponentUpdater"
  ];
  ventana = pkgs.writeShellScript "nexos-instalador-ventana" ''
    until ${pkgs.curl}/bin/curl -sf -o /dev/null http://127.0.0.1:8770/; do sleep 0.5; done
    exec ${pkgs.chromium}/bin/chromium --kiosk --app=http://127.0.0.1:8770/ --ozone-platform=wayland \
      --user-data-dir=/tmp/nexos-instalador-chromium --no-first-run --no-default-browser-check --password-store=basic \
      --disable-gpu --lang=es-419 ${lib.escapeShellArgs sinGoogle}
  '';
in {
  imports = [ (modulesPath + "/installer/cd-dvd/installation-cd-base.nix") ];

  isoImage.volumeID = "NEXOS_INSTALADOR";
  # El archivo con la marca y el commit del que salió: nexos-instalador-<commit>.iso (antes nixos-25.11…-x86_64-linux.iso).
  image.baseName = lib.mkForce "nexos-instalador-${nexosInstalador.rev}";
  isoImage.squashfsCompression = "zstd -Xcompression-level 15";
  # El sistema base de NexOS ya armado y las fuentes de nixpkgs (para evaluar el flake del equipo sin bajarlas).
  isoImage.storeContents = base;

  system.nixos.distroName = "NexOS";
  networking.hostName = "nexos-instalador";
  networking.networkmanager.enable = true;
  networking.wireless.enable = lib.mkForce false;
  hardware.enableRedistributableFirmware = true;
  nix.settings.experimental-features = [ "nix-command" "flakes" ];
  # Memoria (prueba en VM del 10-dic): el medio en vivo guarda en RAM lo que escribe en la tienda, y la página corre en
  # Chromium mientras Nix evalúa el flake. Con 3 GB y sin swap se quedó sin memoria: leyó la ISO unas 8 veces y la
  # instalación no terminó. zram (comprimido en la misma RAM, como el medio de Fedora: hasta el 100 %) le da aire; se
  # piden 4 GB igual (el instalador avisa si hay menos).
  zramSwap = { enable = true; memoryPercent = 100; };

  i18n.defaultLocale = "es_MX.UTF-8";
  services.xserver.xkb.layout = "latam";
  console.useXkbConfig = true;

  # La pantalla: solo el instalador (sin escritorio).
  services.cage = {
    enable = true;
    user = "nixos";
    program = ventana;
    # Sin aceleración: anda en cualquier placa y en las máquinas virtuales.
    environment = { WLR_RENDERER = "pixman"; WLR_NO_HARDWARE_CURSORS = "1"; XKB_DEFAULT_LAYOUT = "latam"; };
  };
  # Nada de Chromium encima del instalador: ni "¿Guardar la contraseña?" (visto en la máquina virtual al poner la
  # contraseña), ni traductor, ni inicio de sesión.
  programs.chromium = {
    enable = true;
    extraOpts = {
      PasswordManagerEnabled = false; AutofillAddressEnabled = false; AutofillCreditCardEnabled = false;
      TranslateEnabled = false; BrowserSignin = 0; SyncDisabled = true; DefaultBrowserSettingEnabled = false;
      # Sin hablar con Google (lo mismo que las opciones de la ventana, como política: gana aunque falte una opción).
      MetricsReportingEnabled = false; ComponentUpdatesEnabled = false; SafeBrowsingProtectionLevel = 0;
      SearchSuggestEnabled = false; SpellcheckEnabled = false; UrlKeyedAnonymizedDataCollectionEnabled = false;
      NetworkPredictionOptions = 2; BackgroundModeEnabled = false; ChromeVariations = 2; DnsOverHttpsMode = "off";
      AlternateErrorPagesEnabled = false; DomainReliabilityAllowed = false;
    };
  };
  services.getty.autologinUser = lib.mkForce null;
  # El medio de NixOS trae nixos y root sin contraseña (y nixos con sudo sin clave): acá quedan bloqueadas, así que
  # desde otra consola no se entra. La pantalla del instalador no las necesita (cage arranca como servicio).
  users.users.nixos = { initialHashedPassword = lib.mkForce null; hashedPassword = lib.mkForce "!"; };
  users.users.root = { initialHashedPassword = lib.mkForce null; hashedPassword = lib.mkForce "!"; };
  services.openssh.enable = lib.mkForce false;

  systemd.services.nexos-instalador = {
    description = "NexOS: el servicio del instalador gráfico";
    wantedBy = [ "multi-user.target" ];
    after = [ "NetworkManager.service" ];
    path = with pkgs; [
      util-linux gptfdisk parted dosfstools btrfs-progs e2fsprogs networkmanager git coreutils systemd openssl shadow
      nixos-install-tools config.nix.package
    ];
    environment.NEXOS_RUTA_FLAKE = "/etc/nexos/flake";
    serviceConfig = {
      ExecStart = "${pkgs.python3}/bin/python3 -I ${paquete.servicio}/servicio.py --puerto 8770 --fuente ${paquete.fuente} --modelos ${modelos} --ui ${paquete.ui}";
      Restart = "on-failure";
      RestartSec = 2;
    };
  };

  system.stateVersion = "25.11";
}
