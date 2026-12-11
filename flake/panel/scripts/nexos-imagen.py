"""nexos-imagen: achicar, convertir, girar y recortar imágenes con ImageMagick, sin abrir ninguna ventana.

Escalón 2 de la escalera (docs/control-de-apps-spec.md, sección 4.3). El original nunca se toca: el resultado va al lado,
con un nombre nuevo, y se comprueba midiendo el archivo de salida. La primera línea es HECHO: o NO SE PUDO:.

  nexos-imagen achicar RUTA --ancho 800 [--alto N] [--formato jpg]
  nexos-imagen convertir RUTA --formato png
  nexos-imagen girar RUTA --grados 90 [--formato F]
  nexos-imagen recortar RUTA --ancho W --alto H [--x X] [--y Y] [--formato F]
  nexos-imagen info RUTA
"""
from __future__ import annotations

import argparse
import os
import re
import shutil
import subprocess
import sys

FORMATOS = {"jpg": "jpg", "jpeg": "jpg", "png": "png", "webp": "webp", "gif": "gif", "tif": "tif", "tiff": "tif",
            "bmp": "bmp", "avif": "avif", "heic": "heic", "pdf": "pdf"}
NOMBRE_FORMATO = {"JPEG": "jpg", "PNG": "png", "WEBP": "webp", "GIF": "gif", "TIFF": "tif", "BMP": "bmp", "AVIF": "avif",
                  "HEIC": "heic", "PDF": "pdf"}


# ---------- Lógica pura (pruebas/test_nexos_imagen.py) ----------

def formato(texto: str) -> str | None:
    return FORMATOS.get((texto or "").lower().lstrip(".").strip())


def ruta_salida(original: str, sufijo: str, ext: str) -> str:
    """foto.png -> foto-800.jpg; si existe, foto-800 (2).jpg. Nunca el original."""
    carpeta = os.path.dirname(os.path.abspath(original))
    base = os.path.splitext(os.path.basename(original))[0] + (f"-{sufijo}" if sufijo else "")
    ruta = os.path.join(carpeta, f"{base}.{ext}")
    n = 2
    while os.path.lexists(ruta) or os.path.abspath(ruta) == os.path.abspath(original):
        ruta = os.path.join(carpeta, f"{base} ({n}).{ext}")
        n += 1
    return ruta


def argumentos(orden: str, a, ext: str) -> tuple[list[str], str]:
    """Las opciones de magick para la orden y el sufijo del archivo nuevo."""
    ops = ["-auto-orient"]
    sufijo = ""
    if orden == "achicar":
        if not a.ancho and not a.alto:
            raise ValueError("falta --ancho o --alto")
        geo = f"{a.ancho or ''}x{a.alto or ''}>"   # ">" solo achica, nunca agranda
        ops += ["-resize", geo]
        sufijo = str(a.ancho or f"alto{a.alto}")
    elif orden == "girar":
        ops += ["-rotate", str(a.grados)]
        sufijo = f"girada{a.grados}"
    elif orden == "recortar":
        if not a.ancho or not a.alto:
            raise ValueError("falta --ancho y --alto")
        ops += ["-crop", f"{a.ancho}x{a.alto}+{a.x}+{a.y}", "+repage"]
        sufijo = "recorte"
    if ext == "jpg":
        ops += ["-background", "white", "-alpha", "remove", "-alpha", "off", "-quality", "88"]
    return ops, sufijo


# ---------- Con ImageMagick ----------

def magick() -> str | None:
    return shutil.which("magick") or shutil.which("convert")


def medir(ruta: str) -> dict | None:
    m = magick()
    if not m:
        return None
    cmd = [m, "identify"] if m.endswith("magick") else [shutil.which("identify") or "identify"]
    try:
        r = subprocess.run(cmd + ["-format", "%w %h %m", ruta + "[0]"], capture_output=True, text=True, timeout=30)
    except (OSError, subprocess.SubprocessError):
        return None
    p = r.stdout.split()
    if r.returncode != 0 or len(p) < 3:
        return None
    return {"ancho": int(p[0]), "alto": int(p[1]), "formato": NOMBRE_FORMATO.get(p[2].upper(), p[2].lower())}


def decir(ok: bool, resumen: str, *lineas: str) -> int:
    print(("HECHO: " if ok else "NO SE PUDO: ") + resumen)
    for l in lineas:
        if l:
            print(l)
    return 0 if ok else 1


def principal(argv: list[str]) -> int:
    p = argparse.ArgumentParser(prog="nexos-imagen", description=__doc__.split("\n")[0])
    p.add_argument("orden", choices=["achicar", "convertir", "girar", "recortar", "info"])
    p.add_argument("ruta")
    p.add_argument("--ancho", type=int, default=0)
    p.add_argument("--alto", type=int, default=0)
    p.add_argument("--x", type=int, default=0)
    p.add_argument("--y", type=int, default=0)
    p.add_argument("--grados", type=int, default=90)
    p.add_argument("--formato", default="")
    a = p.parse_args(argv)
    ruta = os.path.expanduser(a.ruta)
    if not os.path.isfile(ruta):
        return decir(False, f"no existe la imagen {ruta}.")
    if not magick():
        return decir(False, "falta ImageMagick en el sistema.")
    antes = medir(ruta)
    if not antes:
        return decir(False, f"«{os.path.basename(ruta)}» no es una imagen que ImageMagick pueda leer.")
    if a.orden == "info":
        return decir(True, f"«{os.path.basename(ruta)}»: {antes['ancho']}×{antes['alto']}, {antes['formato'].upper()}, "
                           f"{os.path.getsize(ruta) // 1024} KB.")
    ext = formato(a.formato) if a.formato else antes["formato"]
    if not ext:
        return decir(False, f"formato desconocido «{a.formato}»: jpg, png, webp, gif, tif, bmp, avif o pdf.")
    if a.orden == "convertir" and ext == antes["formato"]:
        return decir(False, f"la imagen ya es {ext.upper()}.")
    try:
        ops, sufijo = argumentos(a.orden, a, ext)
    except ValueError as e:
        return decir(False, f"{e}.")
    salida = ruta_salida(ruta, sufijo, ext)
    m = magick()
    r = subprocess.run([m, ruta + "[0]"] + ops + [salida], capture_output=True, text=True, timeout=180)
    if r.returncode != 0 or not os.path.exists(salida):
        return decir(False, f"ImageMagick falló: {(r.stderr or r.stdout).strip()[:300]}")
    despues = medir(salida)
    if not despues or despues["formato"] != ext:
        return decir(False, f"el archivo {os.path.basename(salida)} no quedó en {ext.upper()}.")
    aviso = ""
    if a.orden == "achicar":
        if a.ancho and despues["ancho"] != a.ancho and antes["ancho"] > a.ancho:
            return decir(False, f"quedó de {despues['ancho']} de ancho y se pidió {a.ancho}.")
        if a.ancho and antes["ancho"] <= a.ancho:
            aviso = f" (ya medía {antes['ancho']} de ancho: no se agranda)"
    return decir(True, f"«{os.path.basename(salida)}»: {despues['ancho']}×{despues['alto']}, {ext.upper()}, "
                       f"{os.path.getsize(salida) // 1024} KB{aviso}. El original quedó igual ({antes['ancho']}×{antes['alto']}).",
                 f"ruta: {salida}")


if __name__ == "__main__":
    sys.exit(principal(sys.argv[1:]))
