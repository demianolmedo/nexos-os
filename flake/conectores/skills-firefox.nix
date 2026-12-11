# Skills oficiales del conector de Firefox (Mozilla, https://github.com/mozilla/firefox-mcp), de la misma versión que el
# servidor de nixpkgs (firefox-devtools-mcp 0.10.7), MIT OR Apache-2.0. No vienen en la imagen: las instala NexOS
# (nexos-apply) con el sí de la tarjeta, junto con el conector, y nexos-skills las enlaza en ~/.agents/skills.
# Solo las que andan con el preset slim y no instalan nada: browser-automation, navigate y screenshot. Quedan afuera
# debug (pide el preset developer) y web-performance (corre npm install -g). Las carpetas llevan "firefox-" adelante
# para no chocar con otras skills. Huella: sha256 del archivo de la release, leída el 10-dic-2026.
{ lib, stdenvNoCC, fetchurl }:
stdenvNoCC.mkDerivation {
  pname = "nexos-skills-firefox";
  version = "0.10.7";
  src = fetchurl {
    url = "https://github.com/mozilla/firefox-mcp/archive/refs/tags/v0.10.7.tar.gz";
    hash = "sha256-ILMzDAeQ7hHWbm2mIXGTA1JN/9kvPRVEeF/VIi6i0n0=";
  };
  dontConfigure = true;
  dontBuild = true;
  installPhase = ''
    runHook preInstall
    mkdir -p $out/share/nexos/skills
    for s in browser-automation navigate screenshot; do
      cp -r plugins/firefox-devtools-mcp/skills/$s $out/share/nexos/skills/firefox-$s
    done
    runHook postInstall
  '';
  meta = {
    description = "Skills oficiales del conector de Firefox (Mozilla), para NexOS";
    homepage = "https://github.com/mozilla/firefox-mcp";
    license = with lib.licenses; [ mit asl20 ];
  };
}
