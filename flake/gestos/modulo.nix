# Control por gestos con la cámara (docs/gestos-camara-spec.md). Apagado de fábrica: acá solo se instalan las piezas.
# El panel lanza nexos-gestos como unidad transitoria de usuario (systemd-run --user --pipe) únicamente cuando el
# ajuste "Gestos" está prendido; apagado no hay proceso ni cámara abierta.
{ pkgs, ... }:
let
  nexos-gestos = pkgs.callPackage ./paquete.nix { };
in {
  environment.systemPackages = [
    nexos-gestos
    # El mini visor de los gestos (spec 13.6): lo lanza el panel con el primer cuadro y lo cierra al apagar los gestos.
    nexos-gestos.visor
    # Música y video por MPRIS (YouTube en Chromium y Firefox, Spotify, VLC): play-pause, next, previous.
    pkgs.playerctl
  ];
}
