# NexOS v3, parte (e): escucha con "Hola Nexo" (spec docs/panel-v3-isla-dock-spec.md, sección 10b).
# nexos-oido corre solo si la persona prende la escucha en "Más" (~/.config/nexos/escucha = automatica o siempre):
# de fábrica está apagada y no hay proceso. Detecta la frase con Vosk (local, gramática cerrada) y le pasa el audio del
# pedido al panel, que confirma con whisper que se dijo "nexo" antes de hacer nada.
# Con sonido fuerte por los parlantes (docs/voz-eco-interrupcion-spec.md, parte A) graba de nexos-oido-eco, la
# cancelación de eco de PipeWire, que existe solo mientras existe la escucha.
{ config, lib, pkgs, ... }:
let
  p = import ./oido-paquetes.nix { inherit pkgs lib; };
in {
  environment.systemPackages = [ p.nexos-oido ];

  systemd.user.services.nexos-oido = {
    description = "NexOS: escucha \"Hola Nexo\"";
    wantedBy = [ "graphical-session.target" ];
    partOf = [ "graphical-session.target" ];
    # graphical-session.target explícito: sin él, systemd pone el target después de este servicio y, como el panel va después
    # del target, queda un ciclo que a veces borra el arranque del panel (check sesion-sin-ciclos, 11-dic).
    after = [ "graphical-session.target" "pipewire.service" "nexos-panel.service" ];
    # La cancelación de eco arranca con la escucha y se apaga con ella (nexos-oido-eco: BindsTo + After).
    wants = [ "nexos-oido-eco.service" ];
    path = [ pkgs.pipewire pkgs.wireplumber pkgs.systemd pkgs.playerctl ];   # playerctl: pausar lo que suena al oír "Nexo"
    environment = {
      NEXOS_LIBVOSK = "${p.libvosk}/lib/libvosk.so";
      NEXOS_VOSK_MODELO = "${p.modeloVosk}";
      NEXOS_OIDO_ECO = "1";
    };
    # Con la escucha apagada (el valor de fábrica) el servicio ni arranca: costo cero (criterio 19).
    unitConfig.ConditionPathExists = "%h/.config/nexos/escucha";
    serviceConfig = {
      ExecCondition = "${pkgs.gnugrep}/bin/grep -qxE 'automatica|siempre' %h/.config/nexos/escucha";
      ExecStart = "${p.nexos-oido}/bin/nexos-oido";
      Restart = "on-failure";
      RestartSec = 5;
      Nice = 5;
      MemoryMax = "250M";
      NoNewPrivileges = true;
      # Solo habla con PipeWire (socket local) y con el panel en 127.0.0.1.
      RestrictAddressFamilies = [ "AF_UNIX" "AF_INET" ];
    };
  };

  # Cancelación de eco solo para la escucha (spec de la voz, 2.2): un cliente aparte de PipeWire con el módulo
  # echo-cancel en modo monitor. Atada a nexos-oido: con la escucha apagada no existe (criterio 1). Si no arranca o se
  # cae, nexos-oido graba del micrófono real, como antes, y lo dice (estado sin_eco).
  systemd.user.services.nexos-oido-eco = {
    description = "NexOS: cancelación de eco para \"Hola Nexo\"";
    bindsTo = [ "nexos-oido.service" ];
    after = [ "nexos-oido.service" "pipewire.service" "wireplumber.service" ];
    serviceConfig = {
      ExecStart = "${config.services.pipewire.package}/bin/pipewire -c ${p.ecoConf}";
      Restart = "on-failure";
      RestartSec = 5;
      MemoryMax = "80M";
      NoNewPrivileges = true;
      RestrictAddressFamilies = [ "AF_UNIX" ];
    };
  };
}
