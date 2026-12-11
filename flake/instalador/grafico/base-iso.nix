# El sistema base que lleva la ISO ya armado: NexOS con un equipo genérico (una cuenta "persona", GRUB EFI y btrfs como
# los que escribe el instalador). No arranca nunca: sirve para que la instalación copie casi todo desde la ISO y no
# lo baje. Lo que cambia por equipo (la cuenta, el idioma, los discos) es chico y se arma al instalar.
{ lib, ... }:
{
  imports = [ ../../arranque/grub.nix ];
  nexos.usuario = "persona";
  nexos.host = "equipo";
  nexos.flakeDir = "/etc/nexos/flake";
  boot.loader.efi = { canTouchEfiVariables = true; efiSysMountPoint = "/boot/efi"; };
  boot.loader.grub = { enable = true; efiSupport = true; device = "nodev"; };
  boot.supportedFilesystems = [ "btrfs" ];
  fileSystems."/" = { device = "/dev/disk/by-label/NEXOS"; fsType = "btrfs"; options = [ "subvol=@" ]; };
  fileSystems."/boot/efi" = { device = "/dev/disk/by-label/NEXOS_EFI"; fsType = "vfat"; };
  system.stateVersion = "25.11";
}
