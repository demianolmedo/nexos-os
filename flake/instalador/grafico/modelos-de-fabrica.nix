# La IA que trae la ISO, para que un equipo instalado sin internet la tenga desde el primer minuto:
# - el modelo del motor Local de fábrica, qwen3.5:4b (= 4b-q4_K_M, Apache-2.0), tal como lo guarda Ollama: el manifiesto
#   del registro byte por byte (qwen3.5-4b.manifest; su sha256 es el "digest" que muestra Ollama) y sus capas;
# - la voz: whisper.cpp small cuantizado (MIT) y la voz de Piper es_MX-ald medium (datos Unlicense, base CC0).
# Ningún otro modelo. Todo con su sha256 (salida fija): los mismos archivos que bajaría nexos-modelos y el que elige
# modelo-de-fabrica.ts. El instalador lo copia al sistema nuevo (servicio.py, copiar_modelos).
{ pkgs, lib }:
let
  manifiesto = ./qwen3.5-4b.manifest;
  m = builtins.fromJSON (builtins.readFile manifiesto);
  capas = map (c: lib.removePrefix "sha256:" c.digest) ([ m.config ] ++ m.layers);
  capa = h: pkgs.fetchurl { name = "ollama-sha256-${h}"; url = "https://registry.ollama.ai/v2/library/qwen3.5/blobs/sha256:${h}"; sha256 = h; };
  hf = "https://huggingface.co";
  whisper = pkgs.fetchurl {
    url = "${hf}/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin";
    sha256 = "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb";
  };
  voz = "${hf}/rhasspy/piper-voices/resolve/main/es/es_MX/ald/medium/es_MX-ald-medium";
  vozOnnx = pkgs.fetchurl { url = "${voz}.onnx"; sha256 = "6ca4b9bc22b3fa19792c212822186fa0f34cb73c1bdced6be83e4038aa946e10"; };
  vozJson = pkgs.fetchurl { url = "${voz}.onnx.json"; sha256 = "94bd0137c7736b2b13ec5c04943e4a0a121b2793ad4bf20c64d625365839edc9"; };
in
pkgs.runCommand "nexos-modelos-de-fabrica" { } ''
  mkdir -p $out/ollama/blobs $out/ollama/manifests/registry.ollama.ai/library/qwen3.5 $out/whisper $out/voz
  ${lib.concatMapStrings (h: "ln -s ${capa h} $out/ollama/blobs/sha256-${h}\n") capas}
  cp ${manifiesto} $out/ollama/manifests/registry.ollama.ai/library/qwen3.5/4b
  ln -s ${whisper} $out/whisper/ggml-small-q5_1.bin
  ln -s ${vozOnnx} $out/voz/es_MX-ald-medium.onnx
  ln -s ${vozJson} $out/voz/es_MX-ald-medium.onnx.json
''
