# El instalador gráfico de NexOS (auditoría del 9-dic, C3): la página, el servicio y lo que se instala.
# - ui: la página (el TypeScript se transpila al construir, sin dependencias de npm).
# - servicio: servicio.py con la página al lado.
# - fuente: el flake que queda en el equipo instalado: los módulos de NexOS, equipo-flake.nix como flake.nix, el
#   flake.lock con las mismas versiones de nixpkgs que la ISO (así casi todo sale de la ISO) y el núcleo como fuente.
#   Solo lo público: ni los hosts de nadie ni el instalador; el núcleo, como se publica (nucleo-publico.nix).
{ pkgs, lib, ecoNucleo, lock }:
rec {
  ui = pkgs.runCommand "nexos-instalador-ui" { nativeBuildInputs = [ pkgs.nodejs_24 ]; } ''
    mkdir -p $out
    cp ${./ui/index.html} $out/index.html
    cp ${./ui/estilo.css} $out/estilo.css
    sed 's/fill="#1E1E1F"/fill="#F7F3EC"/g' ${../../panel/ui/marca-agentesnexo.svg} > $out/marca.svg
    node --disable-warning=ExperimentalWarning -e '
      const m = require("node:module"), fs = require("node:fs");
      fs.writeFileSync(process.argv[2], m.stripTypeScriptTypes(fs.readFileSync(process.argv[1], "utf8"), { mode: "strip" }));
    ' ${./ui/app.ts} $out/app.js
    node --check $out/app.js
  '';

  servicio = pkgs.runCommand "nexos-instalador-servicio" { } ''
    mkdir -p $out
    cp ${./servicio.py} $out/servicio.py
    ln -s ${ui} $out/ui
  '';

  # El flake.lock del equipo: solo nixpkgs y nixpkgs-unstable, en las mismas versiones que el flake de NexOS.
  lockEquipo = let
    l = builtins.fromJSON (builtins.readFile lock);
    r = l.nodes.root.inputs;
  in pkgs.writeText "flake.lock" (builtins.toJSON {
    inherit (l) version;
    root = "root";
    nodes = {
      root.inputs = { nixpkgs = r.nixpkgs; nixpkgs-unstable = r.nixpkgs-unstable; };
      ${r.nixpkgs} = l.nodes.${r.nixpkgs};
      ${r.nixpkgs-unstable} = l.nodes.${r.nixpkgs-unstable};
    };
  });

  # Todo el flake de NexOS menos los equipos (hosts/: los datos de cada uno), el instalador, el flake propio y las pruebas: así lo que
  # importen los módulos (claude/, codex/, catalogo/, conectores/...) viaja siempre, sin una lista que se desactualice.
  sistema = lib.cleanSourceWith {
    name = "nexos-sistema";
    src = ../..;
    filter = ruta: tipo:
      let rel = lib.removePrefix (toString ../.. + "/") (toString ruta); in
      # Fuera también las pruebas: las del panel (los checks las leen del repo) y las de VM de los checks (*-vm.nix).
      !(builtins.elem rel [ "hosts" "instalador" "flake.nix" "flake.lock" "panel/pruebas" ]) && !(lib.hasPrefix "result" (baseNameOf ruta))
      && !(tipo == "regular" && lib.hasSuffix "-vm.nix" rel && !(lib.hasInfix "/" rel));
  };

  fuente = pkgs.runCommand "nexos-fuente-equipo" { } ''
    cp -r ${sistema} $out
    chmod -R u+w $out
    mkdir -p $out/hosts
    cp ${./equipo-flake.nix} $out/flake.nix
    cp ${lockEquipo} $out/flake.lock
    cp -r ${ecoNucleo} $out/nucleo-eco
    chmod -R u+w $out
  '';
}
