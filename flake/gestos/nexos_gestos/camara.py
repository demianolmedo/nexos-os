"""Cámara por V4L2 (linuxpy, sin OpenCV) y vigía de otras apps que la piden (inotify sobre /dev/videoN).

Los cuadros viven en memoria: se copian del búfer del driver, se usan y se descartan. Nada va a disco.

La cámara es de una app por vez (V4L2 da EBUSY a la segunda que pide búferes). Para no trabar una videollamada,
el vigía avisa apenas otro proceso abre el dispositivo; el motor suelta la cámara y la vuelve a tomar cuando nadie
más la tiene abierta.
"""
from __future__ import annotations

import ctypes
import errno
import os
import select
import struct
import time

import numpy as np
from linuxpy.video import device as v4l2

BT = v4l2.BufferType.VIDEO_CAPTURE
MM = v4l2.Memory.MMAP


class CamaraOcupada(Exception):
    """Otra app tiene la cámara (EBUSY)."""


from .imagen import a_rgb, gris_chico, hay_movimiento  # noqa: F401  (se usaban desde aquí)


# ---------- vigía: inotify sobre el dispositivo ----------

_IN_OPEN, _IN_CLOSE_WRITE, _IN_CLOSE_NOWRITE = 0x20, 0x08, 0x10
_IN_NONBLOCK, _IN_CLOEXEC = 0o4000, 0o2000000
_EV = struct.Struct("iIII")


class Vigia:
    """Cuenta cuántas veces OTRO proceso tiene abierta la cámara. Las aperturas propias se descuentan."""

    def __init__(self, ruta: str):
        libc = ctypes.CDLL(None, use_errno=True)
        self.fd = libc.inotify_init1(_IN_NONBLOCK | _IN_CLOEXEC)
        if self.fd < 0:
            raise OSError(ctypes.get_errno(), "inotify_init1")
        if libc.inotify_add_watch(self.fd, ruta.encode(), _IN_OPEN | _IN_CLOSE_WRITE | _IN_CLOSE_NOWRITE) < 0:
            raise OSError(ctypes.get_errno(), f"inotify_add_watch {ruta}")
        self.propias_aperturas = 0
        self.propios_cierres = 0
        self.otros = 0           # aperturas ajenas sin cerrar
        self.ultimo_cambio = 0.0

    def leer(self) -> bool:
        """Procesa los avisos pendientes. Devuelve True si hubo una apertura ajena nueva."""
        nueva = False
        while True:
            try:
                datos = os.read(self.fd, 4096)
            except BlockingIOError:
                break
            i = 0
            while i + _EV.size <= len(datos):
                _, mask, _, largo = _EV.unpack_from(datos, i)
                i += _EV.size + largo
                if mask & _IN_OPEN:
                    if self.propias_aperturas > 0:
                        self.propias_aperturas -= 1
                    else:
                        self.otros += 1
                        nueva = True
                        self.ultimo_cambio = time.monotonic()
                elif mask & (_IN_CLOSE_WRITE | _IN_CLOSE_NOWRITE):
                    if self.propios_cierres > 0:
                        self.propios_cierres -= 1
                    elif self.otros > 0:
                        self.otros -= 1
                        self.ultimo_cambio = time.monotonic()
        return nueva


# ---------- cámara ----------

class Camara:
    def __init__(self, ruta: str = "/dev/video0", ancho: int = 320, alto: int = 240, vigia: Vigia | None = None):
        self.ruta, self.ancho, self.alto = ruta, ancho, alto
        self.vigia = vigia
        self.fd = None
        self.bufs = []

    @property
    def abierta(self) -> bool:
        return self.fd is not None

    def abrir(self) -> None:
        if self.vigia:
            self.vigia.propias_aperturas += 1
        fd = os.open(self.ruta, os.O_RDWR | os.O_NONBLOCK | os.O_CLOEXEC)
        try:
            v4l2.set_format(fd, BT, self.ancho, self.alto, "YUYV")
            f = v4l2.get_format(fd, BT)
            if (f.width, f.height) != (self.ancho, self.alto) or int(f.pixel_format) != int(v4l2.PixelFormat.YUYV):
                raise OSError(errno.EINVAL, f"la cámara no da YUYV {self.ancho}x{self.alto} (da {f})")
            self.bufs = v4l2.create_mmap_buffers(fd, BT, MM, 2)
            v4l2.enqueue_buffers(fd, BT, MM, len(self.bufs))
            v4l2.stream_on(fd, BT)
        except OSError as e:
            self.fd = fd
            self.cerrar()
            if e.errno == errno.EBUSY:
                raise CamaraOcupada() from e
            raise
        self.fd = fd

    def cerrar(self) -> None:
        if self.fd is None:
            return
        fd, self.fd = self.fd, None
        for paso in (lambda: v4l2.stream_off(fd, BT),):
            try:
                paso()
            except OSError:
                pass
        for b in self.bufs:
            try:
                b.close()
            except Exception:
                pass
        self.bufs = []
        try:
            v4l2.free_buffers(fd, BT, MM)
        except OSError:
            pass
        if self.vigia:
            self.vigia.propios_cierres += 1
        os.close(fd)

    def _sacar(self):
        return v4l2.dequeue_buffer(self.fd, BT, MM)

    def cuadro(self, espera: float = 1.0):
        """Un cuadro FRESCO: descarta lo que quedó en cola (puede tener medio segundo) y espera el próximo.

        Devuelve (t_monotónico, ndarray uint8 YUYV de alto x ancho*2). La copia vive solo en memoria."""
        # Vaciar la cola: los búferes llenos son viejos.
        while True:
            try:
                b = self._sacar()
            except BlockingIOError:
                break
            except OSError as e:
                if e.errno == errno.EAGAIN:
                    break
                raise
            v4l2.enqueue_buffer_raw(self.fd, b)
        fin = time.monotonic() + espera
        while True:
            r, _, _ = select.select([self.fd], [], [], max(0.0, fin - time.monotonic()))
            if not r:
                raise TimeoutError("la cámara no entrega cuadros")
            try:
                b = self._sacar()
            except (BlockingIOError, InterruptedError):
                continue
            t = time.monotonic()
            usados = int(b.bytesused)  # antes de devolver el búfer: QBUF lo pone en cero
            datos = np.frombuffer(self.bufs[b.index], dtype=np.uint8, count=usados).copy()
            v4l2.enqueue_buffer_raw(self.fd, b)
            if usados == self.ancho * self.alto * 2:
                return t, datos
            # cuadro incompleto: se descarta y se espera el siguiente
