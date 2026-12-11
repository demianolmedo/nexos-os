# Host de ejemplo: NexOS en una máquina virtual o en un equipo cualquiera con btrfs. Copialo, cambiá el usuario y
# generá el hardware de tu equipo con `nixos-generate-config` (va en hardware.nix, al lado de este archivo).
# No trae contraseña, llaves ni acceso remoto: la contraseña la pone `nixos-install` (o `passwd` después).
{ lib, ... }:
{
  imports = lib.optional (builtins.pathExists ./hardware.nix) ./hardware.nix;

  nexos.usuario = "usuario";            # el usuario del escritorio
  nexos.host = "ejemplo-vm";            # el nombre de esta configuración (lo usa nexos-apply)
  time.timeZone = lib.mkDefault "UTC";  # cambiala por la tuya, por ejemplo "America/Mexico_City"

  boot.loader.systemd-boot.enable = lib.mkDefault true;
  boot.loader.efi.canTouchEfiVariables = lib.mkDefault true;
  fileSystems."/" = lib.mkDefault { device = "/dev/disk/by-label/nixos"; fsType = "btrfs"; options = [ "subvol=@" "compress=zstd" ]; };
  fileSystems."/home" = lib.mkDefault { device = "/dev/disk/by-label/nixos"; fsType = "btrfs"; options = [ "subvol=@home" "compress=zstd" ]; };
  fileSystems."/boot" = lib.mkDefault { device = "/dev/disk/by-label/BOOT"; fsType = "vfat"; };
}
