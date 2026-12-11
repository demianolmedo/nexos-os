# Paquetes de la escucha "Hola Nexo" (los usa oido.nix; aparte para poder construirlos y probarlos solos).
{ pkgs, lib }:
rec {
  # libvosk 0.3.45 (Apache-2.0): la biblioteca en C que trae la rueda oficial de PyPI. Solo se usa la .so, por ctypes;
  # el paquete de Python no hace falta (nixpkgs 25.11 no tiene vosk). Depende de libstdc++, libm, libgcc_s y libc.
  libvosk = pkgs.stdenv.mkDerivation {
    pname = "libvosk";
    version = "0.3.45";
    src = pkgs.fetchurl {
      url = "https://files.pythonhosted.org/packages/fc/ca/83398cfcd557360a3d7b2d732aee1c5f6999f68618d1645f38d53e14c9ff/vosk-0.3.45-py3-none-manylinux_2_12_x86_64.manylinux2010_x86_64.whl";
      hash = "sha256-JeAlCTxDmdcnj1Q1aO2MxUYKw6S/SMI2c6zh4l0mYZ8=";
    };
    nativeBuildInputs = [ pkgs.unzip pkgs.autoPatchelfHook ];
    buildInputs = [ pkgs.stdenv.cc.cc.lib ];
    unpackPhase = "unzip -q $src vosk/libvosk.so";
    installPhase = "install -Dm555 vosk/libvosk.so $out/lib/libvosk.so";
    meta = { license = lib.licenses.asl20; platforms = [ "x86_64-linux" ]; };
  };

  # Modelo chico de castellano de Vosk (39 MB, Apache-2.0): el mismo que usa el detector de la TV.
  modeloVosk = pkgs.fetchzip {
    url = "https://alphacephei.com/vosk/models/vosk-model-small-es-0.42.zip";
    hash = "sha256-b79NJOACK8pT+ZQEL+rI5MfqkYfMUGrU2Hj3mGyUNIA=";
  };

  python = pkgs.python3.withPackages (ps: [ ps.numpy ]);
  nexos-oido = pkgs.writeScriptBin "nexos-oido"
    ("#!${python}/bin/python3 -I\nimport os\n"
      + "os.environ.setdefault('NEXOS_LIBVOSK', '${libvosk}/lib/libvosk.so')\n"
      + "os.environ.setdefault('NEXOS_VOSK_MODELO', '${modeloVosk}')\n"
      + builtins.readFile ./panel/scripts/nexos-oido.py);

  # Cancelación de eco para "Hola Nexo" (docs/voz-eco-interrupcion-spec.md, parte A). Corre como un cliente aparte de
  # PipeWire (`pipewire -c` con este archivo, unidad nexos-oido-eco), solo mientras corre la escucha.
  # - Modo monitor: la referencia es el monitor de la salida por defecto (lo que suena por los parlantes). No crea una
  #   salida virtual: la salida y el micrófono por defecto, el volumen y lo que ven las apps no cambian (criterio 2).
  # - Su fuente, nexos-eco-fuente, es solo para nexos-oido: priority.session = 0, así nunca pasa a ser el micrófono por
  #   defecto. Las llamadas del navegador siguen con el micrófono real y su propia cancelación.
  # - La captura y la referencia son pasivas (lo pone el módulo): sin nadie grabando de la fuente, el micrófono real
  #   se suspende igual que hoy cuando la escucha está en pausa.
  # - 16 kHz mono: lo que pide nexos-oido, y un tercio del trabajo de WebRTC frente a 48 kHz estéreo.
  # - node.latency 960/48000: bloques de 20 ms (dos de los 10 ms que pide WebRTC). Con los 480 que pide el módulo solo,
  #   todo el grafo de audio pasaría a ciclos de 10 ms mientras escucha.
  # - gain_control apagado: la ganancia automática arruina la detección de retardo (aviso en aec-webrtc.cpp de 1.4.9)
  #   y nexos-oido ya tiene la suya. Las claves webrtc.* que la biblioteca no conoce se ignoran.
  ecoConf = pkgs.writeText "nexos-oido-eco.conf" ''
    context.properties = {
      log.level = 2
    }
    context.spa-libs = {
      audio.convert.* = audioconvert/libspa-audioconvert
      support.*       = support/libspa-support
    }
    context.modules = [
      { name = libpipewire-module-rt args = { } flags = [ ifexists nofail ] }
      { name = libpipewire-module-protocol-native }
      { name = libpipewire-module-client-node }
      { name = libpipewire-module-adapter }
      { name = libpipewire-module-echo-cancel
        args = {
          library.name = aec/libspa-aec-webrtc
          monitor.mode = true
          node.latency = 960/48000
          audio.rate = 16000
          audio.channels = 1
          audio.position = [ MONO ]
          aec.args = {
            webrtc.gain_control = false
            webrtc.high_pass_filter = true
            webrtc.noise_suppression = true
            webrtc.voice_detection = false
          }
          capture.props = {
            node.name = "nexos-eco-captura"
            node.description = "NexOS: micrófono para la cancelación de eco"
          }
          source.props = {
            node.name = "nexos-eco-fuente"
            node.description = "NexOS: micrófono sin eco"
            priority.session = 0
          }
          sink.props = {
            node.name = "nexos-eco-referencia"
            node.description = "NexOS: lo que suena (referencia de la cancelación de eco)"
          }
        }
      }
    ]
  '';

  # Pruebas de la escucha sin micrófono ni Vosk (salidas de una toma, cancelación de eco, voz propia):
  #   nix build .#checks.x86_64-linux.oido
  pruebas = pkgs.runCommand "nexos-oido-pruebas" { } ''
    set -o pipefail
    mkdir -p panel/scripts panel/pruebas
    cp ${./panel/scripts/nexos-oido.py} panel/scripts/nexos-oido.py
    cp ${./panel/pruebas/test_oido.py} panel/pruebas/test_oido.py
    export HOME=$TMPDIR XDG_RUNTIME_DIR=$TMPDIR
    ${python}/bin/python3 -m unittest discover -s panel/pruebas -v 2>&1 | tee $TMPDIR/salida.txt
    mkdir -p $out; cp $TMPDIR/salida.txt $out/
  '';
}
