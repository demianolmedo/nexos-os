# NexOS en este equipo. Lo dejó el instalador en una carpeta del administrador (la persona no lo puede cambiar sin
# su contraseña). nexos-apply lo usa para instalar o quitar apps; cada cambio queda como un commit.
{
  description = "NexOS en este equipo";
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.11";
    nixpkgs-unstable.url = "github:NixOS/nixpkgs/nixos-unstable";
  };
  outputs = { self, nixpkgs, nixpkgs-unstable, ... }:
    let
      system = "x86_64-linux";
      # El núcleo del ecosistema (eco_kit) viaja adentro, como fuente, hasta que se publique; después pasa a ser una
      # entrada más de este flake. El nombre "source" es el que esperan eco.nix y la app de agentes (sourceRoot).
      ecoNucleo = builtins.path { path = ./nucleo-eco; name = "source"; };
      ia = {
        # Lo mismo que la laptop y la VM (unstable.nix): Claude Code sin doInstallCheck, para cuando se elige ese motor.
        nixpkgs.overlays = [ (final: prev: { unstable = import ./unstable.nix { inherit nixpkgs-unstable system; }; }) ];
        _module.args.ecoNucleo = ecoNucleo;
      };
    in {
      nixosConfigurations.equipo = nixpkgs.lib.nixosSystem {
        inherit system;
        modules = [ ia ./nexos.nix ./hosts/equipo.nix ];
      };
    };
}
