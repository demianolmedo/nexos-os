# Control de cualquier app (docs/control-de-apps-spec.md): la escalera de caminos.
#   Escalón 2, por archivo: nexos-documento (python-docx, openpyxl, python-pptx), nexos-imagen (ImageMagick) y
#     nexos-blender (bpy sin ventana). Ninguno abre ventanas; el resultado se abre una vez al final (abrir_app archivo).
#   Escalón 3, los controles de la ventana: la accesibilidad del sistema (AT-SPI) prendida y nexos-app (PyGObject).
#   Capacidades a pedido (sección 13): el catálogo de la imagen y el conector oficial de Blender como paquete.
# Las seis skills de la sección 8 viajan en flake/skills-nexos (panel.nix las copia; nexos-eco-iniciar las enlaza).
{ config, lib, pkgs, ... }:
let
  cfg = config.nexos;

  # Un intérprete propio para los ayudantes: no se toca el python3 del sistema.
  pyApps = pkgs.python3.withPackages (ps: with ps; [ python-docx openpyxl python-pptx pygobject3 ]);
  # Atspi-2.0 (at-spi2-core) y GLib/GObject para PyGObject.
  tiposGi = lib.makeSearchPath "lib/girepository-1.0" [ pkgs.at-spi2-core pkgs.glib.out pkgs.gobject-introspection ];

  ayudante = nombre: pkgs.writeShellScriptBin nombre ''
    export GI_TYPELIB_PATH="${tiposGi}''${GI_TYPELIB_PATH:+:$GI_TYPELIB_PATH}"
    # Para saber si la persona está usando el mouse o el teclado (extensión MIT-SCREEN-SAVER de X).
    export NEXOS_LIBXSS="${pkgs.xorg.libXScrnSaver}/lib/libXss.so.1"
    export NEXOS_LIBX11="${pkgs.xorg.libX11}/lib/libX11.so.6"
    exec ${pyApps}/bin/python3 -I ${./panel/scripts + "/${nombre}.py"} "$@"
  '';
  # Las skills de NexOS en ~/.agents/skills al aplicar el sistema, no solo al iniciar sesión (equipo de prueba, 10-dic).
  nexos-skills = pkgs.writeScriptBin "nexos-skills" ("#!${pkgs.python3}/bin/python3 -I\n" + builtins.readFile ./panel/scripts/nexos-skills.py);

  # El puente de los conectores del catálogo (13.4, 13.8 y 14): los cuatro motores lanzan esto, que aplica el permiso
  # por herramienta, solo ofrece las herramientas aprobadas, anota el último uso y arranca el conector aislado.
  nexos-conector = pkgs.writeShellScriptBin "nexos-conector" ''
    export PATH="/run/wrappers/bin:/run/current-system/sw/bin:$PATH"
    exec ${pkgs.nodejs_24}/bin/node --disable-warning=ExperimentalWarning ${./panel}/servidor/puente-conector.ts "$@"
  '';
in {
  options.nexos.accesibilidad = lib.mkOption {
    type = lib.types.bool;
    default = true;
    description = ''
      Accesibilidad del sistema (AT-SPI) prendida siempre: el agente lee los menús, botones y campos de las ventanas
      como texto (escalón 3). Si la medición del criterio 3 da un costo visible, se apaga acá.
    '';
  };

  config = {
    environment.systemPackages = [
      (ayudante "nexos-app")
      (ayudante "nexos-documento")
      (ayudante "nexos-imagen")
      (ayudante "nexos-blender")
      nexos-conector
      nexos-skills
      pkgs.imagemagick     # achicar, convertir, girar y recortar (Apache-2.0 con la cláusula de ImageMagick)
      pkgs.poppler-utils   # pdftotext: leer un PDF como dato
      pkgs.bubblewrap      # los conectores corren aislados, con lo que declara su entrada del catálogo (13.8)
    ];

    # Escalón 3: con el servicio prendido NixOS deja de poner NO_AT_BRIDGE=1 en la sesión y levanta el bus de la
    # accesibilidad. Las apps Qt solo se conectan si detectan un lector de pantalla, salvo con estas variables.
    services.gnome.at-spi2-core.enable = lib.mkIf cfg.accesibilidad true;
    environment.sessionVariables = lib.mkIf cfg.accesibilidad {
      QT_ACCESSIBILITY = "1";
      QT_LINUX_ACCESSIBILITY_ALWAYS_ON = "1";
    };

    # Al aplicar una generación, cada persona con sesión abierta recibe las skills nuevas (corre como ella; nunca frena la
    # activación). Para una persona nueva lo hace nexos-eco-iniciar al entrar.
    system.userActivationScripts.nexos-skills.text = "${nexos-skills}/bin/nexos-skills || true";

    # El catálogo de capacidades de la etapa 1 (13.9): solo lectura, viaja con la imagen.
    environment.etc."nexos/capacidades.json".source = ./catalogo/capacidades.json;

    # El conector oficial de Blender como paquete del sistema: no está instalado, pero nexos-apply lo puede sumar a
    # apps.json con el sí de la persona (se instala y se deshace igual que una app). El nombre lleva la versión: una
    # actualización de NexOS no lo cambia sola (13.4). Cuando el catálogo suba de versión, el atributo de la anterior se
    # deja acá hasta que ninguna instalación lo tenga, para que la generación de la persona siga armando.
    nixpkgs.overlays = [ (final: prev: {
      nexos-blender-mcp-1-0-3 = final.callPackage ./conectores/blender-mcp.nix { };
      # Catálogo del 10-dic (docs/catalogo-propuesta-2026-12.md): skills oficiales de Firefox y de Obsidian, fijadas por
      # versión, y mpv con MPRIS para que lo maneje la herramienta medios. Igual que el conector: se instalan con el sí.
      nexos-skills-firefox-0-10-7 = final.callPackage ./conectores/skills-firefox.nix { };
      nexos-skills-obsidian-1-2-3 = final.callPackage ./conectores/skills-obsidian.nix { };
      nexos-mpv-mpris = final.mpv.override { scripts = [ final.mpvScripts.mpris ]; };
    }) ];
  };
}
