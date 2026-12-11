# Skills oficiales de Obsidian (https://github.com/obsidianmd/obsidian-skills), versión 1.2.3, MIT. No vienen en la
# imagen: las instala NexOS (nexos-apply) con el sí de la tarjeta y nexos-skills las enlaza en ~/.agents/skills.
# Solo las que trabajan sobre los archivos: obsidian-markdown, obsidian-bases y json-canvas. Quedan afuera obsidian-cli
# (trae eval y plugin:install), obsidian-headless (pide la cuenta de Sync), defuddle (sale a internet) y knap.
# Huella: sha256 del archivo de la release, leída el 10-dic-2026.
{ lib, stdenvNoCC, fetchurl }:
stdenvNoCC.mkDerivation {
  pname = "nexos-skills-obsidian";
  version = "1.2.3";
  src = fetchurl {
    url = "https://github.com/obsidianmd/obsidian-skills/archive/refs/tags/1.2.3.tar.gz";
    hash = "sha256-I3tp90octpfmTk2gInfPhquUhllpQunsj5d+HnoMwaQ=";
  };
  dontConfigure = true;
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    mkdir -p $out/share/nexos/skills
    for s in obsidian-markdown obsidian-bases json-canvas; do
      cp -r plugins/obsidian/skills/$s $out/share/nexos/skills/$s
    done
    runHook postInstall
  '';
  meta = {
    description = "Skills oficiales de Obsidian, para NexOS";
    homepage = "https://github.com/obsidianmd/obsidian-skills";
    license = lib.licenses.mit;
  };
}
