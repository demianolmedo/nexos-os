# El flake del sistema es del administrador (auditoría del 9-dic, C2). nexos-apply corre con root y sin clave porque lo
# usa el panel; por eso solo construye desde /etc/nexos/flake, de root y sin escritura para nadie más:
# - nexos-flake-sistema (root, en cada arranque y activación) lo arma si falta, con el código fuente de la generación
#   aplicada, y deja todo de root;
# - lo que pide la persona entra como datos validados (apps.json, puntos de restauración);
# - los cambios de desarrollo entran firmados: `nexos-apply traer <bundle> <rama>` solo acepta una punta firmada por una
#   llave de nexos.flakeFirmantes (vacío de fábrica: apagado). Se arman con publicar/flake-firmado.py.
{ config, lib, pkgs, ... }:
let
  cfg = config.nexos;
  sistema = pkgs.writeScriptBin "nexos-flake-sistema"
    ("#!${pkgs.python3}/bin/python3 -I\n" + builtins.readFile ./panel/scripts/nexos-flake-sistema.py);
in {
  options.nexos = {
    flakeFirmantes = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [ ];
      description = "Llaves públicas ssh que pueden firmar lo que trae `nexos-apply traer` (el camino de desarrollo). Vacío: apagado.";
    };
    flakeFuente = lib.mkOption {
      type = lib.types.nullOr lib.types.path;
      default = null;
      description = "El código fuente de este flake (lo pone flake.nix). Con él se arma /etc/nexos/flake si falta.";
    };
  };

  config = {
    environment.systemPackages = [ sistema ];
    # Formato de allowed_signers de ssh (lo lee git verify-commit con gpg.format=ssh).
    environment.etc."nexos/firmantes".text = lib.concatMapStrings (k: "nexos namespaces=\"git\" ${k}\n") cfg.flakeFirmantes;
    systemd.services.nexos-flake-sistema = {
      description = "NexOS: el flake del sistema es del administrador";
      wantedBy = [ "multi-user.target" ];
      after = [ "local-fs.target" ];
      restartTriggers = lib.optional (cfg.flakeFuente != null) "${cfg.flakeFuente}";
      path = [ pkgs.git ];
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStart = "${sistema}/bin/nexos-flake-sistema" + lib.optionalString (cfg.flakeFuente != null) " --fuente ${cfg.flakeFuente}";
      };
    };
  };
}
