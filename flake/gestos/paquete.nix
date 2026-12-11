# nexos-gestos: el motor que mira la cámara y reconoce gestos (docs/gestos-camara-spec.md).
# Python con MediaPipe (rueda oficial, hash fijo), linuxpy (V4L2, sin OpenCV) y numpy. El modelo va en la tienda.
{ lib, python3, callPackage, writeShellScriptBin, runCommand, ffmpeg-headless, fetchurl }:
let
  modelo = callPackage ./modelo.nix { };
  # pillow: JPEG en memoria para el visor de la guía (spec 12.2); nunca se escribe a disco.
  python = python3.withPackages (ps: [ (ps.callPackage ./mediapipe.nix { }) ps.linuxpy ps.numpy ps.pillow ]);
  motor = runCommand "nexos-gestos-motor" { } ''
    mkdir -p $out
    cp -r ${./nexos_gestos} $out/nexos_gestos
  '';
  lanzar = modulo: ''
    export NEXOS_GESTOS_MODELO="''${NEXOS_GESTOS_MODELO:-${modelo}}"
    export PATH="${ffmpeg-headless}/bin:$PATH"
    exec ${python}/bin/python3 -I -c 'import sys; sys.path.insert(0, "${motor}"); from ${modulo} import main; sys.exit(main())' "$@"
  '';
  # Imágenes de prueba de MediaPipe (Apache-2.0): manos solas, sin personas identificables. Solo para las pruebas.
  img = nombre: sha256: fetchurl { url = "https://storage.googleapis.com/mediapipe-assets/${nombre}"; inherit sha256; };
  imagenes = runCommand "nexos-gestos-imagenes" { } ''
    mkdir -p $out
    ln -s ${img "fist.jpg" "43fa1cabf3f90d574accc9a56986e2ee48638ce59fc65af1846487f73bb2ef24"} $out/fist.jpg
    ln -s ${img "victory.jpg" "84cb8853e3df614e0cb5c93a25e3e2f38ea5e4f92fd428ee7d867ed3479d5764"} $out/victory.jpg
    ln -s ${img "thumb_up.jpg" "5d673c081ab13b8a1812269ff57047066f9c33c07db5f4178089e8cb3fdc0291"} $out/thumb_up.jpg
    ln -s ${img "pointing_up.jpg" "ecf8ca2611d08fa25948a4fc10710af9120e88243a54da6356bacea17ff3e36e"} $out/pointing_up.jpg
    ln -s ${img "right_hands.jpg" "4b5134daa4cb60465535239535f9f74c2842aba3aa5fd30bf04ef5678f93d87f"} $out/right_hands.jpg
  '';
  nexos-gestos = writeShellScriptBin "nexos-gestos" (lanzar "nexos_gestos.principal");
  # El mini visor (spec 13.6): otro proceso, fuera del encierro del motor y con la pantalla. Solo Xlib y Pillow: ni
  # MediaPipe ni numpy (menos memoria; tope de la spec, 30 MB).
  pythonVisor = python3.withPackages (ps: [ ps.xlib ps.pillow ]);
  visor = writeShellScriptBin "nexos-gestos-visor" ''
    exec ${pythonVisor}/bin/python3 -I -c 'import sys; sys.path.insert(0, "${motor}"); from nexos_gestos.visor import main; sys.exit(main())' "$@"
  '';
in
nexos-gestos.overrideAttrs (viejo: {
  passthru = (viejo.passthru or { }) // {
    inherit modelo python motor imagenes visor;
    # Pruebas de las reglas, sin cámara ni modelo (criterios 2, 3, 4 y 7): nix build .#checks.x86_64-linux.gestos
    # (Las del modelo no corren dentro del sandbox de Nix: el tcmalloc de MediaPipe aborta sin /sys.)
    pruebas = runCommand "nexos-gestos-pruebas" { } ''
      set -o pipefail
      cp -r ${./pruebas} pruebas; cp -r ${./nexos_gestos} nexos_gestos
      ${python}/bin/python3 -m unittest discover -s pruebas -v 2>&1 | tee $TMPDIR/salida.txt
      mkdir -p $out; cp $TMPDIR/salida.txt $out/
    '';
    # Todas las pruebas sin cámara, con el modelo real (criterios 2 a 7), fuera del sandbox:
    #   nix build .#nexos-gestos.probar && ./result/bin/nexos-gestos-probar
    probar = writeShellScriptBin "nexos-gestos-probar" ''
      d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
      cp -r ${./pruebas} "$d/pruebas"; cp -r ${./nexos_gestos} "$d/nexos_gestos"; chmod -R u+w "$d"
      export NEXOS_GESTOS_MODELO=${modelo} NEXOS_GESTOS_IMAGENES=${imagenes} PATH="${ffmpeg-headless}/bin:$PATH"
      cd "$d" && ${python}/bin/python3 -m unittest discover -s pruebas -v "$@"
    '';
  };
  meta = (viejo.meta or { }) // {
    description = "NexOS: control por gestos de la mano con la cámara (100 % local)";
    license = lib.licenses.asl20;
    mainProgram = "nexos-gestos";
  };
})
