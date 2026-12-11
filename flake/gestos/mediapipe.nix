# MediaPipe (Apache-2.0) desde la rueda oficial de PyPI, con hash fijo. No está en nixpkgs (25.11 ni unstable).
# La rueda es "py3-none": el código Python habla por ctypes con una sola biblioteca nativa (libmediapipe.so),
# que solo pide glibc, libEGL y libGLESv2 (de libglvnd). autoPatchelfHook le fija esas rutas.
# Se quitan matplotlib, sounddevice y opencv-contrib-python: solo los usan el dibujo (drawing_utils) y el audio,
# que NexOS no carga. Probado en el equipo de prueba el 9-dic-2026 con Python 3.13 (docs/gestos-camara-spec.md, criterio 1).
# Se llama con python3Packages.callPackage (o ps.callPackage dentro de withPackages).
{ lib, python, buildPythonPackage, fetchurl, autoPatchelfHook, libglvnd, stdenv, absl-py, numpy, flatbuffers, certifi }:
buildPythonPackage rec {
  pname = "mediapipe";
  version = "1.3.0";
  format = "wheel";
  src = fetchurl {
    url = "https://files.pythonhosted.org/packages/83/14/479fcd609575e84261d2eb62058cdd527b7964afa5a7bdfcca18196f9516/mediapipe-1.3.0-py3-none-manylinux_2_28_x86_64.whl";
    sha256 = "ebe8c22a8e682a44659a199b480bf133b8a852c17c851861373c9ed226583ed8";
  };
  nativeBuildInputs = [ autoPatchelfHook ];
  buildInputs = [ libglvnd stdenv.cc.cc.lib ];
  pythonRemoveDeps = [ "matplotlib" "sounddevice" "opencv-contrib-python" ];
  dependencies = [ absl-py numpy flatbuffers certifi ];
  # vision/__init__.py carga siempre drawing_styles y drawing_utils, que importan cv2 y matplotlib. NexOS no dibuja:
  # se quitan esas dos líneas y sus alias. El resto de la API de visión queda igual.
  postInstall = ''
    substituteInPlace $out/${python.sitePackages}/mediapipe/tasks/python/vision/__init__.py \
      --replace-fail "import mediapipe.tasks.python.vision.drawing_styles" "# NexOS: sin drawing_styles ni drawing_utils (piden OpenCV y matplotlib)" \
      --replace-fail "import mediapipe.tasks.python.vision.drawing_utils" "" \
      --replace-fail "drawing_styles = drawing_styles" "" \
      --replace-fail "drawing_utils = drawing_utils" ""
  '';
  # Lo que usa nexos-gestos: la tarea Hand Landmarker.
  pythonImportsCheck = [ "mediapipe" "mediapipe.tasks.python.vision" ];
  meta = {
    description = "MediaPipe Tasks (rueda oficial) para el control por gestos de NexOS";
    homepage = "https://github.com/google-ai-edge/mediapipe";
    license = lib.licenses.asl20;
    platforms = [ "x86_64-linux" ];
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
  };
}
