"""Conversión de cuadros de la cámara (YUYV 4:2:2) y detección de movimiento. Sin dependencias de V4L2."""
from __future__ import annotations

import numpy as np


def gris_chico(yuyv: np.ndarray, ancho: int, alto: int) -> np.ndarray:
    """Imagen en gris de 80 x 60 (promedio de bloques de 4 x 4 del canal Y). Para comparar cuadros, barata."""
    y = yuyv.reshape(alto, ancho * 2)[:, 0::2]
    by, bx = alto // 60, ancho // 80
    return y[: 60 * by, : 80 * bx].reshape(60, by, 80, bx).mean(axis=(1, 3), dtype=np.float32)


def a_rgb(yuyv: np.ndarray, ancho: int, alto: int) -> np.ndarray:
    """YUYV (BT.601) a RGB de 8 bits, contiguo, para el modelo."""
    a = yuyv.reshape(alto, ancho // 2, 4).astype(np.int32)
    y = a[:, :, (0, 2)].reshape(alto, ancho) - 16
    u = np.repeat(a[:, :, 1] - 128, 2, axis=1)
    v = np.repeat(a[:, :, 3] - 128, 2, axis=1)
    c = 298 * y + 128
    rgb = np.empty((alto, ancho, 3), dtype=np.uint8)
    rgb[:, :, 0] = np.clip((c + 409 * v) >> 8, 0, 255)
    rgb[:, :, 1] = np.clip((c - 100 * u - 208 * v) >> 8, 0, 255)
    rgb[:, :, 2] = np.clip((c + 516 * u) >> 8, 0, 255)
    return rgb


def hay_movimiento(gris: np.ndarray, previo: np.ndarray, umbral_pixel: float = 12.0, fraccion: float = 0.01) -> bool:
    """Movimiento si más del 1 % de los 4.800 puntos cambió más de 12 niveles.

    Se descuenta el cambio de brillo de toda la imagen (la pantalla que ilumina la pieza, la exposición automática):
    eso no es alguien moviéndose. Con nadie delante, en el equipo de prueba, ningún cuadro pasó del 0,1 % (9-dic-2026)."""
    d = (gris - previo) - (float(gris.mean()) - float(previo.mean()))
    return float(np.mean(np.abs(d) > umbral_pixel)) > fraccion




def achicar(rgb: np.ndarray, ancho: int, alto: int) -> np.ndarray:
    """Promedio por bloques (320 x 240 a 80 x 60: bloques de 4 x 4)."""
    h, w = rgb.shape[:2]
    by, bx = h // alto, w // ancho
    return rgb[: alto * by, : ancho * bx].reshape(alto, by, ancho, bx, -1).mean(axis=(1, 3)).astype(np.uint8)


# Desenfoque de la imagen chica del mini visor. Medido el 9-dic-2026 con tesseract (pruebas/test_mini_visor.py): solo
# achicada a 80 x 60 y agrandada en el visor, un texto con letras de 20 px de alto en la imagen de 320 x 240 se seguía
# leyendo. Con este desenfoque deja de leerse hasta letras de unos 40 px (la sexta parte del alto de la imagen).
DESENFOQUE = 1.8


def para_mini(rgb: np.ndarray, ancho: int = 80, alto: int = 60) -> bytes:
    """Lo único de la imagen que sale del motor para el mini visor (spec 13.6): 80 x 60, difuminada, RGB crudo."""
    from PIL import Image, ImageFilter
    im = Image.fromarray(rgb)
    # reduce() promedia bloques en C (0,07 ms contra 1 ms de numpy, medido): la misma imagen que achicar().
    chica = im.reduce((im.width // ancho, im.height // alto))
    return chica.filter(ImageFilter.GaussianBlur(DESENFOQUE)).tobytes()


def a_jpeg(rgb: np.ndarray, calidad: int = 70) -> bytes:
    """JPEG en memoria para el visor de la guía (nunca a disco). Pillow solo se carga si el visor se abre."""
    import io
    from PIL import Image
    b = io.BytesIO()
    Image.fromarray(rgb).save(b, format="JPEG", quality=calidad, optimize=False)
    return b.getvalue()
