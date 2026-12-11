# Escritorio de NexOS v3, parte (a): fondo negro mate con la marca, barra de arriba de 32 px y dock Docklike abajo.
# Spec: docs/panel-v3-isla-dock-spec.md, secciones 2, 6 y 8. Lo aplica nexos-escritorio al iniciar sesión (una vez por
# versión del diseño); acá van los paquetes, la imagen del fondo, el estilo del dock y el CSS de las barras.
{ config, lib, pkgs, ... }:
let
  # Marca de AgentesNexo para el fondo negro: el trazo oscuro (#1E1E1F) pasa a claro (#F7F3EC) y el azul #007AFE queda.
  escritorio = pkgs.runCommand "nexos-escritorio-recursos" { nativeBuildInputs = [ pkgs.librsvg ]; } ''
    d=$out/share/nexos/escritorio
    mkdir -p $d
    sed 's/fill="#1E1E1F"/fill="#F7F3EC"/g' ${./panel/ui/marca-agentesnexo.svg} > marca-clara.svg
    rsvg-convert -w 160 --keep-aspect-ratio marca-clara.svg -o $d/logo-fondo.png
    cp ${./escritorio/panel.css} $d/panel.css
    cp ${./escritorio/picom-pleno.conf} $d/picom-pleno.conf
    cp ${./escritorio/picom-suave.conf} $d/picom-suave.conf
  '';

  nexos-escritorio = pkgs.writeScriptBin "nexos-escritorio"
    ("#!${pkgs.python3}/bin/python3 -I\n" + builtins.readFile ./panel/scripts/nexos-escritorio.py);
  nexos-vidrio = pkgs.writeScriptBin "nexos-vidrio"
    ("#!${pkgs.python3}/bin/python3 -I\n" + builtins.readFile ./panel/scripts/nexos-vidrio.py);
in {
  # /share/nexos no está entre las carpetas que NixOS enlaza en /run/current-system/sw (environment.pathsToLink):
  # sin esto el fondo y el CSS quedaban fuera del perfil (prueba en el equipo de prueba, 9-dic).
  environment.pathsToLink = [ "/share/nexos" ];

  environment.systemPackages = [
    escritorio
    nexos-escritorio
    pkgs.xfce.xfce4-docklike-plugin   # el dock: dentro de xfce4-panel, sin proceso nuevo (GPL-3.0-or-later)
    pkgs.papirus-icon-theme           # íconos de apps con una misma grilla (GPL-3.0)
    nexos-vidrio
    pkgs.picom                        # el vidrio: desenfoque, esquinas y sombras (MIT y MPL-2.0)
    pkgs.mesa-demos                   # glxinfo: nexos-vidrio mira si la gráfica tiene aceleración real
  ];

  # ---------- Parte (c): el vidrio con picom, en tres niveles (spec v3, sección 7) ----------
  # nexos-vidrio elige pleno, suave o apagado (gráfica, corriente y preferencia) y arranca o para nexos-picom.
  systemd.user.services.nexos-picom = {
    description = "NexOS: vidrio (picom)";
    partOf = [ "graphical-session.target" ];
    serviceConfig = {
      ExecStart = "${pkgs.picom}/bin/picom --config %h/.local/state/nexos/picom.conf";
      Restart = "on-failure";
      RestartSec = 2;
    };
  };
  systemd.user.services.nexos-vidrio = {
    description = "NexOS: elige el nivel del vidrio";
    wantedBy = [ "graphical-session.target" ];
    partOf = [ "graphical-session.target" ];
    path = [ pkgs.mesa-demos pkgs.xfce.xfconf pkgs.systemd ];
    serviceConfig = { Type = "oneshot"; ExecStart = "${nexos-vidrio}/bin/nexos-vidrio"; };
  };
  # Al enchufar o desenchufar (solo el cargador, no cada cambio de porcentaje de la batería) se vuelve a evaluar.
  services.udev.extraRules = ''
    SUBSYSTEM=="power_supply", ATTR{type}=="Mains", ACTION=="change", RUN+="${pkgs.systemd}/bin/systemctl --no-block --machine=${config.nexos.usuario}@.host --user start nexos-vidrio.service"
  '';

  # Valores por defecto de Docklike (los toma el plugin cuando todavía no tiene su propio archivo; Settings.cpp de 0.5.0):
  # barrita naranja #F97316 debajo del ícono para las apps abiertas, sin vistas previas ni contador. Las fijadas van por id
  # (nombre del .desktop sin extensión, en minúsculas: Dock.cpp savePinned y AppInfos search). El navegador es el de NexOS
  # (control total, 3.1): StartupWMClass=nexos-navegador agrupa sus ventanas con el ícono.
  # indicatorOrientation 1 = abajo; indicatorStyle 0 = barras (enums de Group.h).
  environment.etc."xdg/xfce4/panel/docklike.rc".text = ''
    [user]
    pinned=nexos-navegador;thunar;xfce4-terminal;org.xfce.mousepad;nexos-agentes;xfce-settings-manager;
    indicatorOrientation=1
    indicatorStyle=0
    inactiveIndicatorStyle=0
    indicatorColorFromTheme=false
    indicatorColor=rgb(249,115,22)
    inactiveColor=rgb(249,115,22)
    showPreviews=false
    showWindowCount=false
    noWindowsListIfSingle=true
    onlyDisplayVisible=false
    forceIconSize=true
    iconSize=36
  '';

  environment.etc."xdg/autostart/nexos-escritorio.desktop".text = ''
    [Desktop Entry]
    Type=Application
    Name=NexOS: escritorio
    Exec=${nexos-escritorio}/bin/nexos-escritorio
    NoDisplay=true
    X-XFCE-Autostart-Override=true
  '';
}
