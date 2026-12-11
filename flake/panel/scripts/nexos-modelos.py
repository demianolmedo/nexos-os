"""nexos-modelos: baja los modelos locales que faltan (no van en el flake).

- Voz: whisper.cpp small cuantizado (ggml-small-q5_1.bin, 190 MB) en ~/.local/share/nexos/whisper/.
- Respuesta hablada: voz de Piper es_MX-ald-medium (63 MB) en ~/.local/share/nexos/voz/.
- El modelo del motor Local ya no se baja acá: lo baja el panel al iniciar la sesión, con el avance en la isla y en
  Cuentas, y con los umbrales de memoria y disco (servidor/modelo-de-fabrica.ts).
Verifica el sha256 de lo que baja. Si falla, el servicio reintenta solo.
"""
import hashlib
import os
import sys
import urllib.request

os.environ["PATH"] = "/run/wrappers/bin:/run/current-system/sw/bin:" + os.environ.get("PATH", "")
BASE = os.path.expanduser("~/.local/share/nexos")
# (carpeta, nombre): (url, sha256)
MODELOS = {
    ("whisper", "ggml-small-q5_1.bin"): (
        "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin",
        "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb"),
    # Respuesta hablada (opcional, apagada por defecto): voz de Piper en español latinoamericano, calidad media.
    ("voz", "es_MX-ald-medium.onnx"): (
        "https://huggingface.co/rhasspy/piper-voices/resolve/main/es/es_MX/ald/medium/es_MX-ald-medium.onnx",
        "6ca4b9bc22b3fa19792c212822186fa0f34cb73c1bdced6be83e4038aa946e10"),
    ("voz", "es_MX-ald-medium.onnx.json"): (
        "https://huggingface.co/rhasspy/piper-voices/resolve/main/es/es_MX/ald/medium/es_MX-ald-medium.onnx.json",
        "94bd0137c7736b2b13ec5c04943e4a0a121b2793ad4bf20c64d625365839edc9"),
}


def bajar(clave):
    carpeta, nombre = clave
    url, sha = MODELOS[clave]
    destino = os.path.join(BASE, carpeta)
    final = os.path.join(destino, nombre)
    if os.path.exists(final):
        print(f"{nombre}: ya está")
        return True
    os.makedirs(destino, exist_ok=True)
    parcial = final + ".parcial"
    print(f"{nombre}: bajando {url}", flush=True)
    h = hashlib.sha256()
    with urllib.request.urlopen(url, timeout=60) as r, open(parcial, "wb") as f:
        while True:
            bloque = r.read(1 << 20)
            if not bloque:
                break
            f.write(bloque)
            h.update(bloque)
    if h.hexdigest() != sha:
        os.remove(parcial)
        print(f"{nombre}: sha256 no coincide ({h.hexdigest()})", file=sys.stderr)
        return False
    os.replace(parcial, final)
    print(f"{nombre}: listo", flush=True)
    return True


if __name__ == "__main__":
    ok = all(bajar(n) for n in MODELOS)
    sys.exit(0 if ok else 1)
