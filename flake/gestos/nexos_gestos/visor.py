"""nexos-gestos-visor: el mini visor de los gestos (spec de gestos, sección 13.6).

Un cuadro de 200 x 150 abajo a la derecha que muestra la mano que ve la cámara: el esqueleto sobre la imagen
difuminada, el nombre del gesto y, durante un arrastre, el borde hacia el que va la ventana. Es una ventana propia y
liviana (Python con Xlib), no otra ventana de Chromium: no recibe el puntero ni el foco. Es una ventana sin gestor
(override-redirect) con la forma de entrada vacía: probado con xfwm4 el 9-dic-2026, una ventana manejada recibe un
marco del gestor y ese marco se queda con los clics aunque la ventana de adentro tenga la forma vacía.

Vive fuera del encierro del motor: lo lanza el panel, que le pasa por la entrada estándar, línea por línea en JSON,
solo lo que el motor ya mandó para él (la imagen de 80 x 60 y los 21 puntos). La imagen nítida nunca llega acá.

  {"lugar": [x, y]}                     dónde va (lo calcula el panel: 16 px del borde derecho, por encima del dock)
  {"img": base64 RGB, "ancho": 80, "alto": 60, "puntos": [[x, y] x 21] | null, "texto": "Palma", "armado": bool,
   "borde": "izquierda" | "derecha" | "arriba" | ""}
  {"sin_mano": true}                    fijado y sin mano: lo dice y no gasta nada más
  {"fin": true}                         se esconde (fijado no se esconde)
  {"fijo": true | false}
  {"salir": true}

Por la salida avisa {"ventana": id} al crear la ventana y {"visible": bool} al mostrarse o esconderse.
Escondido no hace nada: espera la próxima línea sin reloj (0 % de CPU, spec 13.6).
"""
from __future__ import annotations

import base64
import json
import os
import select
import sys
import time

from PIL import Image, ImageDraw, ImageFont

ANCHO, ALTO = 200, 150
RADIO = 12
# Si en modo automático deja de llegar todo (el panel se trabó), se esconde solo.
SIN_NOVEDADES = 4.0
# Como mucho 10 cuadros por segundo: para un cuadro de 200 x 150 se ve igual de fluido y cuesta dos tercios.
INTERVALO = 0.1
# Paleta de NexOS (v3): Noche, el claro de la piel y el naranja de los indicadores.
NOCHE = (11, 19, 32)
CLARO = (247, 243, 236)
NARANJA = (249, 115, 22)
# Conexiones de los 21 puntos de MediaPipe (las mismas que dibuja la guía).
HUESOS = ((0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8), (5, 9), (9, 10), (10, 11), (11, 12),
          (9, 13), (13, 14), (14, 15), (15, 16), (13, 17), (17, 18), (18, 19), (19, 20), (0, 17))


def _fuente(tam: int):
    try:
        return ImageFont.load_default(size=tam)
    except TypeError:  # Pillow viejo: la fuente de mapa de bits
        return ImageFont.load_default()


class Lienzo:
    """Compone el cuadro con Pillow. Sin X: se prueba en cualquier máquina (pruebas/test_mini_visor.py).

    Pensado para gastar poco (spec 13.6: 1,5 % de un núcleo a la vista): lo fijo (esquinas, filo, etiquetas) se dibuja
    una vez, el oscurecido es una tabla sobre la imagen chica y los bytes para X salen de un empaquetador de Pillow."""

    def __init__(self, vidrio: bool = False):
        self.vidrio = vidrio
        self.fuente = _fuente(12)
        self.fuente_grande = _fuente(14)
        # Esquinas redondeadas (dibujadas al doble y achicadas: borde suave) y el filo claro de 1 px.
        m = Image.new("L", (ANCHO * 2, ALTO * 2), 0)
        ImageDraw.Draw(m).rounded_rectangle((0, 0, ANCHO * 2 - 1, ALTO * 2 - 1), RADIO * 2, fill=255)
        m = m.resize((ANCHO, ALTO), Image.BOX)
        # Vidrio donde hay compositor: el fondo deja ver un poco lo de atrás. Sin compositor, sólido.
        self.mascara = m.point(lambda v: v * 235 // 255) if vidrio else m
        b = Image.new("L", (ANCHO * 2, ALTO * 2), 0)
        ImageDraw.Draw(b).rounded_rectangle((1, 1, ANCHO * 2 - 2, ALTO * 2 - 2), RADIO * 2, outline=255, width=2)
        filo = Image.new("RGBA", (ANCHO, ALTO), (*CLARO, 0))
        filo.putalpha(b.resize((ANCHO, ALTO), Image.BOX).point(lambda v: v * 60 // 255))
        self.filo = filo
        # Oscurecer hacia Noche (el esqueleto se lee encima): una mezcla sobre la imagen de 80 x 60. Con point() y una
        # tabla, Pillow redondea las 768 entradas en Python en cada cuadro (medido en el equipo de prueba: la mitad del costo).
        self.noche_chica: dict = {}
        # El fondo agrandado se rehace como mucho 5 veces por segundo (agrandar es lo más caro del cuadro); el esqueleto,
        # en cada cuadro.
        self.fondo = None
        self.fondo_t = -1.0
        self.vacio = Image.new("RGB", (ANCHO, ALTO), NOCHE)
        self.color = {True: Image.new("RGB", (ANCHO, ALTO), NARANJA), False: Image.new("RGB", (ANCHO, ALTO), CLARO)}
        self.etiquetas: dict = {}

    def _etiqueta(self, texto: str) -> Image.Image:
        e = self.etiquetas.get(texto)
        if e is None:
            w = int(ImageDraw.Draw(self.vacio).textlength(texto, font=self.fuente)) + 14
            e = Image.new("RGBA", (w, 18), (0, 0, 0, 0))
            d = ImageDraw.Draw(e)
            d.rounded_rectangle((0, 0, w - 1, 17), 9, fill=(*NOCHE, 200))
            d.text((7, 2), texto, font=self.fuente, fill=(*CLARO, 255))
            if len(self.etiquetas) > 64:
                self.etiquetas.clear()
            self.etiquetas[texto] = e
        return e

    def componer(self, img: bytes | None = None, ancho: int = 80, alto: int = 60, puntos=None, texto: str = "",
                 armado: bool = False, borde: str = "", sin_mano: bool = False) -> Image.Image:
        """El cuadro RGBA de 200 x 150. La imagen llega sin espejo (como la ve la cámara) y se refleja acá."""
        if img and not sin_mano:
            ahora = time.monotonic()
            if self.fondo is None or ahora - self.fondo_t >= 0.2:
                chica = Image.frombytes("RGB", (ancho, alto), img).transpose(Image.FLIP_LEFT_RIGHT)
                fondo = self.noche_chica.get((ancho, alto)) or self.noche_chica.setdefault((ancho, alto), Image.new("RGB", (ancho, alto), NOCHE))
                chica = Image.blend(fondo, chica, 0.75)
                # Agrandarla 2,5 veces con interpolación la deja todavía más difuminada.
                self.fondo = chica.resize((ANCHO, ALTO), Image.BILINEAR)
                self.fondo_t = ahora
            cuadro = self.fondo.copy()
        else:
            cuadro = self.vacio.copy()
        d = ImageDraw.Draw(cuadro)
        if puntos and not sin_mano:
            # El esqueleto directo, de 2 px: dibujarlo al doble y achicarlo costaba la mitad del cuadro en el equipo de prueba.
            p = [((1.0 - x) * ANCHO, y * ALTO) for x, y in puntos]
            color = NARANJA if armado else CLARO
            for a, b in HUESOS:
                d.line((p[a], p[b]), fill=color, width=2)
            for x, y in p:
                d.ellipse((x - 2.2, y - 2.2, x + 2.2, y + 2.2), fill=NARANJA)
        if borde in ("izquierda", "derecha", "arriba"):
            # El borde hacia el que va la ventana: una franja naranja de ese lado.
            caja = {"izquierda": (0, 0, 5, ALTO), "derecha": (ANCHO - 6, 0, ANCHO, ALTO), "arriba": (0, 0, ANCHO, 5)}[borde]
            d.rectangle(caja, fill=NARANJA)
        cuadro = cuadro.convert("RGBA")
        if sin_mano:
            t = "Sin mano"
            w = ImageDraw.Draw(cuadro).textlength(t, font=self.fuente_grande)
            ImageDraw.Draw(cuadro).text(((ANCHO - w) / 2, ALTO / 2 - 9), t, font=self.fuente_grande, fill=(*CLARO, 220))
        elif texto:
            cuadro.alpha_composite(self._etiqueta(texto), (8, ALTO - 26))
        cuadro.alpha_composite(self.filo)
        cuadro.putalpha(self.mascara)
        return cuadro

    def a_x(self, cuadro: Image.Image, argb: bool) -> bytes:
        """Los bytes de un ZPixmap de 32 bits (BGRA en memoria). Con compositor, alfa premultiplicado; sin compositor,
        las esquinas quedan del color Noche."""
        if argb:
            return cuadro.convert("RGBa").tobytes("raw", "BGRa")
        base = self.vacio.copy()
        base.paste(cuadro, (0, 0), cuadro)
        return base.tobytes("raw", "BGRX")


class Ventana:
    """La ventana de X: sin gestor de ventanas (override-redirect: sin marco, en todos los escritorios, fuera de la lista
    de ventanas y sin foco), encima de todo y con la forma de entrada vacía (los clics pasan a la ventana de atrás)."""

    def __init__(self):
        from Xlib import X, Xatom, display
        from Xlib.ext import shape
        self.X, self.shape = X, shape
        self.d = display.Display()
        self.pantalla = self.d.screen()
        raiz = self.pantalla.root
        self.raiz = raiz
        # Vidrio solo si hay compositor (alguien tiene la selección _NET_WM_CM_S0) y una visual de 32 bits.
        cm = self.d.get_selection_owner(self.d.intern_atom(f"_NET_WM_CM_S{self.d.get_default_screen()}"))
        visual = None
        if getattr(cm, "id", cm):
            for prof in self.pantalla.allowed_depths:
                if prof.depth == 32:
                    for v in prof.visuals:
                        if v.visual_class == X.TrueColor:
                            visual = v.visual_id
                            break
        self.argb = visual is not None
        if self.argb:
            self.profundidad = 32
            mapa = raiz.create_colormap(visual, X.AllocNone)
            self.win = raiz.create_window(0, 0, ANCHO, ALTO, 0, 32, X.InputOutput, visual,
                                          colormap=mapa, border_pixel=0, background_pixel=0, override_redirect=True,
                                          event_mask=X.ExposureMask | X.StructureNotifyMask)
        else:
            self.profundidad = self.pantalla.root_depth
            self.win = raiz.create_window(0, 0, ANCHO, ALTO, 0, self.profundidad, X.InputOutput, X.CopyFromParent,
                                          background_pixel=self.pantalla.black_pixel, override_redirect=True,
                                          event_mask=X.ExposureMask | X.StructureNotifyMask)
        w = self.win
        w.set_wm_name("NexOS gestos")
        w.set_wm_class("nexos-gestos-visor", "nexos-gestos-visor")
        a = self.d.intern_atom
        # El tipo lo leen los compositores (sombras, animaciones); WM_HINTS sin foco, por si acaso.
        w.change_property(a("_NET_WM_WINDOW_TYPE"), Xatom.ATOM, 32, [a("_NET_WM_WINDOW_TYPE_NOTIFICATION")])
        w.set_wm_hints(flags=1, input=0)
        # Forma de entrada vacía: ningún punto de la ventana recibe el puntero.
        w.shape_rectangles(shape.SO.Set, shape.SK.Input, X.Unsorted, 0, 0, [])
        self.gc = w.create_gc()
        self.lugar = (0, 0)
        self.visible = False
        self.d.flush()

    @property
    def id(self) -> int:
        return self.win.id

    def ubicar(self, x: int, y: int) -> None:
        self.lugar = (int(x), int(y))
        self.win.configure(x=self.lugar[0], y=self.lugar[1])
        self.d.flush()

    def mostrar(self) -> None:
        if not self.visible:
            self.win.map()
            self.win.configure(x=self.lugar[0], y=self.lugar[1], stack_mode=self.X.Above)
            self.visible = True
            self.d.flush()

    def esconder(self) -> None:
        if self.visible:
            self.win.unmap()
            self.visible = False
            self.d.flush()

    def pintar(self, datos: bytes) -> None:
        self.win.put_image(self.gc, 0, 0, ANCHO, ALTO, self.X.ZPixmap, self.profundidad, 0, datos)
        # Sin gestor que la mantenga arriba: cada cuadro la vuelve a subir (una ventana que se trae al frente la taparía).
        self.win.configure(stack_mode=self.X.Above)
        self.d.flush()

    def eventos(self) -> bool:
        """Atiende lo pendiente de X. Devuelve True si hay que volver a pintar (Expose)."""
        repintar = False
        while self.d.pending_events():
            e = self.d.next_event()
            if e.type == self.X.Expose:
                repintar = True
        return repintar


def decir(d: dict) -> None:
    sys.stdout.write(json.dumps(d) + "\n")
    sys.stdout.flush()


def main(argv=None) -> int:
    ventana = Ventana()
    lienzo = Lienzo(vidrio=ventana.argb)
    decir({"ventana": ventana.id, "vidrio": ventana.argb})
    fijo = False
    ultimo = None            # bytes del último cuadro (para repintar tras un Expose)
    ultima_novedad = 0.0
    ultimo_pintado = 0.0
    fd = sys.stdin.fileno()
    resto = b""
    while True:
        # Escondido: sin reloj. A la vista y sin fijar: se despierta para esconderse si deja de llegar todo.
        espera = None if not ventana.visible or fijo else max(0.0, ultima_novedad + SIN_NOVEDADES - time.monotonic())
        r, _, _ = select.select([fd, ventana.d.fileno()], [], [], espera)
        if ventana.d.fileno() in r or ventana.d.pending_events():
            if ventana.eventos() and ultimo is not None and ventana.visible:
                ventana.pintar(ultimo)
        if fd in r:
            datos = os.read(fd, 1 << 20)
            if not datos:
                break
            resto += datos
            *lineas, resto = resto.split(b"\n")
            # Si se juntaron varios cuadros, solo vale el último: dibujar los viejos sería gastar en algo que no se ve.
            cuadros = [i for i, l in enumerate(lineas) if b'"img"' in l]
            for i, l in enumerate(lineas):
                if not l.strip() or (i in cuadros and i != cuadros[-1]):
                    continue
                if i in cuadros and ventana.visible and time.monotonic() - ultimo_pintado < INTERVALO:
                    ultima_novedad = time.monotonic()
                    continue
                try:
                    m = json.loads(l)
                except ValueError:
                    continue
                ultima_novedad = time.monotonic()
                if m.get("salir"):
                    return 0
                if "lugar" in m:
                    ventana.ubicar(*m["lugar"])
                if "fijo" in m:
                    fijo = bool(m["fijo"])
                if m.get("fin"):
                    if not fijo:
                        ventana.esconder()
                        decir({"visible": False})
                    continue
                if m.get("sin_mano") or "img" in m:
                    img = base64.b64decode(m["img"]) if m.get("img") else None
                    cuadro = lienzo.componer(img, int(m.get("ancho", 80)), int(m.get("alto", 60)), m.get("puntos"),
                                             str(m.get("texto", "")), bool(m.get("armado")), str(m.get("borde", "")),
                                             sin_mano=bool(m.get("sin_mano")))
                    ultimo = lienzo.a_x(cuadro, ventana.argb)
                    estaba = ventana.visible
                    ventana.mostrar()
                    ventana.pintar(ultimo)
                    ultimo_pintado = time.monotonic()
                    if not estaba:
                        decir({"visible": True})
        elif ventana.visible and not fijo and time.monotonic() - ultima_novedad >= SIN_NOVEDADES:
            ventana.esconder()
            decir({"visible": False})
    return 0


if __name__ == "__main__":
    sys.exit(main())
