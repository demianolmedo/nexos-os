# El menú de arranque de NexOS para un equipo cualquiera (lo usa el instalador gráfico): GRUB con el tema de NexOS
# (fondo #0A0A0A, la marca de AgentesNexo y la entrada elegida en naranja) y "NexOS" en el menú, la entrada del
# firmware y os-release. Lo que depende del disco (EFI o BIOS, Windows al lado) lo escribe el instalador en el host.
# (Es el mismo tema que usa el host del equipo de prueba.)
{ lib, pkgs, ... }:
let
  temaGrub = pkgs.runCommand "nexos-tema-grub" { nativeBuildInputs = [ pkgs.grub2 pkgs.librsvg ]; } ''
    mkdir -p $out
    cp ${./tema-grub/theme.txt} $out/theme.txt
    sed 's/fill="#1E1E1F"/fill="#F7F3EC"/g' ${../panel/ui/marca-agentesnexo.svg} > marca-clara.svg
    rsvg-convert -w 160 -h 90 --keep-aspect-ratio marca-clara.svg -o $out/logo.png
    r=0x20-0x7E,0xA0-0xFF,0x2190-0x2193
    f=${pkgs.dejavu_fonts}/share/fonts/truetype
    grub-mkfont -r $r -s 16 -o $out/dejavu-16.pf2 $f/DejaVuSans.ttf
    grub-mkfont -r $r -s 20 -o $out/dejavu-20.pf2 $f/DejaVuSans.ttf
    grub-mkfont -r $r -s 20 -o $out/dejavu-negrita-20.pf2 $f/DejaVuSans-Bold.ttf
    grub-mkfont -r $r -s 28 -o $out/dejavu-negrita-28.pf2 $f/DejaVuSans-Bold.ttf
  '';
in {
  system.nixos.distroName = lib.mkDefault "NexOS";
  boot.loader.timeout = lib.mkDefault 5;
  boot.loader.grub = {
    splashImage = null;
    backgroundColor = "#0A0A0A";
    theme = temaGrub;
  };
}
