{
  description = "NexOS: Linux nativo de IA (NixOS). Base pública de AgentesNexo, Apache-2.0.";
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.11";
    nixpkgs-unstable.url = "github:NixOS/nixpkgs/nixos-unstable";
    nixos-generators = { url = "github:nix-community/nixos-generators"; inputs.nixpkgs.follows = "nixpkgs"; };
    # Núcleo del ecosistema (eco_kit, Apache-2.0), fijado por commit en flake.lock.
    eco-nucleo = { url = "github:demianolmedo/eco-nucleo/731999040c8597dcb117176741fca3f52e5c0cf2"; flake = false; };
  };
  outputs = { self, nixpkgs, nixpkgs-unstable, nixos-generators, eco-nucleo, ... }:
    let
      system = "x86_64-linux";
      pkgs = nixpkgs.legacyPackages.${system};
      # Las herramientas de IA de nixos-unstable, igual que en los equipos que deja el instalador (unstable.nix).
      ia = { nixpkgs.overlays = [ (final: prev: {
        unstable = import ./unstable.nix { inherit nixpkgs-unstable system; };
      }) ]; _module.args.ecoNucleo = eco-nucleo;
        # El código de este flake: con él, nexos-flake-sistema arma /etc/nexos/flake si falta.
        nexos.flakeFuente = ./.; };
      # Instalador gráfico: la ISO lleva el sistema base ya armado y las fuentes de nixpkgs. Sin motores: Claude Code (que
      # no se puede redistribuir en una imagen) y Codex se bajan cuando la persona elige uno en la app Agentes.
      iaLibre = { nixpkgs.overlays = [ (final: prev: {
        unstable = import nixpkgs-unstable { inherit system; config.allowUnfree = true; };
      }) ]; _module.args.ecoNucleo = nucleoPublico; };
      # El núcleo como se publica: lo que la ISO lleva adentro y con lo que arma la base (nucleo-publico.nix).
      nucleoPublico = import ./instalador/grafico/nucleo-publico.nix { inherit (nixpkgs) lib; } eco-nucleo;
      baseIso = nixpkgs.lib.nixosSystem { inherit system; modules = [ iaLibre ./nexos.nix ./instalador/grafico/base-iso.nix ]; };
      instalador = {
        # El commit del que sale la ISO (va en el nombre del archivo: nexos-instalador-<commit>.iso).
        rev = self.shortRev or self.dirtyShortRev or "sin-commit";
        paquete = import ./instalador/grafico/paquete.nix { inherit pkgs; inherit (nixpkgs) lib; ecoNucleo = nucleoPublico; lock = ./flake.lock; };
        # La IA local y la voz de fábrica (modelos-de-fabrica.nix): van en la tienda de la ISO, no en el sistema armado.
        modelos = import ./instalador/grafico/modelos-de-fabrica.nix { inherit pkgs; inherit (nixpkgs) lib; };
        base = [ baseIso.config.system.build.toplevel nixpkgs.outPath nixpkgs-unstable.outPath instalador.modelos ] ++ entradasSinRed;
      };
      # Instalar sin internet. Cada equipo arma al instalar unas pocas piezas propias (etc, initrd, módulos del núcleo,
      # unidades, udev, system-path y la raíz del sistema) con las mismas entradas que esas piezas de la base; pero esas
      # entradas no quedan en el sistema armado y sin red no hay de dónde sacarlas. Acá viajan en la ISO.
      entradasSinRed = let
        c = baseIso.config;
        de = d: pkgs.writeText "nexos-entradas-${d.name}" (builtins.toJSON d.drvAttrs);
      in map de [
        c.system.build.toplevel c.system.path c.system.build.etc c.system.build.bootStage1 c.system.build.initialRamdisk
        c.system.build.modulesClosure c.environment.etc."systemd/system".source c.environment.etc."udev/rules.d".source
        c.environment.etc."udev/hwdb.bin".source
      ] ++ c.systemd.tmpfiles.packages ++ (with baseIso.pkgs; [ ckbcomp kbd.dev xkbvalidate ]);
    in {
      # Para armar tu propio sistema con NexOS: imports = [ nexos.nixosModules.default ./mi-host.nix ];
      nixosModules.default = { imports = [ ia ./nexos.nix ]; };
      nixosConfigurations.ejemplo-vm = nixpkgs.lib.nixosSystem { inherit system; modules = [ self.nixosModules.default ./hosts/ejemplo-vm.nix ]; };
      packages.${system} = {
        nexos-gestos = pkgs.callPackage ./gestos/paquete.nix { };
        # La ISO con el instalador gráfico (4 preguntas, sin comandos). Depende del control de lo público, también
        # sobre el núcleo que lleva adentro, y del modo de prueba: con un dato personal sembrado o con la clave de la
        # ventana en un archivo, no se arma.
        iso = (self.nixosConfigurations.instalador.extendModules { modules = [
          { system.extraDependencies = [ self.checks.${system}.publico self.checks.${system}.nucleo self.checks.${system}.sin-modo-prueba ]; } ]; }).config.system.build.isoImage;
      };
      nixosConfigurations.instalador = nixpkgs.lib.nixosSystem {
        inherit system;
        specialArgs.nexosInstalador = instalador;
        modules = [ ./instalador/grafico/iso.nix ];
      };
      checks.${system} = {
        # La clave de la ventana en un archivo es solo para un equipo de prueba: prendida en la base pública, en la VM de
        # ejemplo o en la ISO, `nix flake check` falla.
        sin-modo-prueba = let
            prendida = builtins.filter (x: x.prendida) [
              { nombre = "nixosModules.default"; prendida = (nixpkgs.lib.nixosSystem { inherit system; modules = [ self.nixosModules.default ]; }).config.nexos.pruebas.claveVentanaEnArchivo; }
              { nombre = "ejemplo-vm"; prendida = self.nixosConfigurations.ejemplo-vm.config.nexos.pruebas.claveVentanaEnArchivo; }
              { nombre = "la base de la ISO"; prendida = baseIso.config.nexos.pruebas.claveVentanaEnArchivo; }
            ];
            nombres = builtins.concatStringsSep ", " (map (x: x.nombre) prendida);
          # La VM de ejemplo además tiene que evaluar entera (sin construirla): así se ve una base que no evalúa.
          in builtins.seq self.nixosConfigurations.ejemplo-vm.config.system.build.toplevel.drvPath
          (pkgs.runCommand "nexos-sin-modo-prueba" { } (if prendida == [ ] then "touch $out" else ''
            echo "nexos.pruebas.claveVentanaEnArchivo está prendida en: ${nombres}. Es solo para un equipo de prueba." >&2
            exit 1
          ''));
        gestos = self.packages.${system}.nexos-gestos.pruebas;
        oido = (import ./oido-paquetes.nix { inherit pkgs; lib = nixpkgs.lib; }).pruebas;
        # Pruebas sin pantalla del panel: frenos, aprobaciones, la puerta única, la jaula (argumentos), el vigía, conectores,
        # capacidades, órdenes, modelos, voz y gestos (con un X de mentira). Las mismas corren en el CI del repo público.
        panel = pkgs.runCommand "nexos-panel-pruebas" { nativeBuildInputs = [ pkgs.nodejs_24 pkgs.python3 pkgs.openssl ]; } ''
          cp -r ${./.} flake && chmod -R u+w flake && cd flake/panel
          export HOME=$TMPDIR
          # Sin la de motores-sesiones.test.ts:124: revisa un check del flake privado de desarrollo (imagen-config) que este no tiene.
          node --test --test-skip-pattern="la base no los trae y el instalador ya no baja Claude Code" pruebas/*.test.ts
          touch $out
        '';
        # Los ayudantes de apps en Python (documentos de verdad) y el vigía de la máquina.
        apps = pkgs.runCommand "nexos-apps-pruebas" {
          nativeBuildInputs = [ (pkgs.python3.withPackages (ps: with ps; [ python-docx openpyxl python-pptx ])) ];
        } ''
          cp -r ${./panel} panel && chmod -R u+w panel && cd panel
          HOME=$TMPDIR python3 -m unittest discover -s pruebas -p 'test_nexos_*.py' -v
          touch $out
        '';
        # El flake del sistema es de root: nexos-apply no construye nada que la persona pueda cambiar.
        flake-sistema-pruebas = pkgs.runCommand "nexos-flake-sistema-pruebas" { nativeBuildInputs = [ pkgs.python3 pkgs.git pkgs.openssh ]; } ''
          cp -r ${./panel} panel && chmod -R u+w panel
          HOME=$TMPDIR python3 -m unittest discover -s panel/pruebas -p 'test_flake_sistema.py' -v
          touch $out
        '';
        # Pruebas en una VM de NixOS (piden KVM; corren sin sudo). Lo que hace cada una está al comienzo de su archivo.
        flake-sistema = import ./flake-sistema-vm.nix { inherit pkgs; };
        vigia-vm = import ./vigia-vm.nix { inherit pkgs; ecoNucleo = eco-nucleo; };
        jaula-vm = import ./jaula-vm.nix { inherit pkgs; ecoNucleo = eco-nucleo; };
        conectores-vm = import ./conectores-vm.nix { inherit pkgs; };
        # La limpieza semanal no borra las generaciones con punto de Deshacer (auditoría A1 y M1).
        limpieza = pkgs.runCommand "nexos-limpieza-pruebas" { nativeBuildInputs = [ pkgs.python3 ]; } ''
          mkdir -p r/panel && cp ${./nexos.nix} r/nexos.nix
          cp -r ${./panel/scripts} r/panel/scripts && cp -r ${./panel/pruebas} r/panel/pruebas
          python3 -m unittest discover -s r/panel/pruebas -p test_limpieza.py -v && touch $out
        '';
        instalador = pkgs.runCommand "nexos-instalador-pruebas" { nativeBuildInputs = [ pkgs.python3 ]; } ''
          # Con nexos.nix al lado: una prueba revisa que cada idioma del instalador esté en la base. Con panel.nix y
          # nexos-modelos.py: los modelos de fábrica de la ISO son el del panel y los mismos archivos de la voz.
          mkdir -p r/instalador r/panel/scripts && cp -r ${./instalador/grafico} r/instalador/grafico && cp ${./nexos.nix} r/nexos.nix
          cp ${./panel.nix} r/panel.nix && cp ${./panel/scripts/nexos-modelos.py} r/panel/scripts/nexos-modelos.py && chmod -R u+w r
          python3 -m unittest discover -s r/instalador/grafico/pruebas -v && touch $out
        '';
        # El núcleo viaja dentro de la ISO: el mismo control de lo público.
        nucleo = pkgs.runCommand "nexos-control-nucleo" { nativeBuildInputs = [ pkgs.python3 pkgs.gitleaks ]; } ''
          cp -r ${nucleoPublico} n && chmod -R u+w n && find n -xtype l -delete
          python3 ${./..}/publicar/control.py n --sin-historia && touch $out
        '';
        # Nada personal ni claves en lo publicado: si el control encuentra algo, `nix flake check` falla.
        publico = pkgs.runCommand "nexos-control-publico" { nativeBuildInputs = [ pkgs.python3 pkgs.gitleaks ]; } ''
          python3 ${./..}/publicar/control.py ${./..} --sin-historia && touch $out
        '';
      };
    };
}
