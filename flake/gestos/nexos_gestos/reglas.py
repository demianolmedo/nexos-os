"""Reglas de los gestos de NexOS: de los 21 puntos de la mano, cuadro a cuadro, a gestos.

No sabe nada de la cámara ni del modelo: recibe (tiempo, puntos) y devuelve eventos. Por eso se prueba con
secuencias fabricadas (pruebas/test_reglas.py). Spec: docs/gestos-camara-spec.md, secciones 3 y 6.

Puntos de MediaPipe Hand Landmarker: 0 muñeca; pulgar 1-4; índice 5-8; medio 9-12; anular 13-16; meñique 17-20.
En cada dedo: base (MCP), primera articulación (PIP), segunda (DIP) y punta.

Todas las distancias se miden en "tamaños de mano" (de la muñeca a la base del dedo medio), así la misma pose da
lo mismo cerca o lejos de la cámara. Es la corrección principal sobre nexo-hands, que usaba distancias absolutas.

Gestos v2 (spec, sección 13), apagados de fábrica: la pinza para mover la ventana activa, dos dedos arriba o abajo
para desplazar y contar dedos (uno, tres o cuatro sostenidos) para los atajos. Con la guía abierta (práctica) se
reconocen siempre, para poder probarlos antes de prenderlos.
"""
from __future__ import annotations

import math
from collections import deque
from dataclasses import dataclass

# Gestos que salen hacia el panel (el panel los ejecuta y los muestra en la isla).
VENTANA_SIGUIENTE = "ventana_siguiente"
VENTANA_ANTERIOR = "ventana_anterior"
ABRIR_NEXOS = "abrir_nexos"
MINIMIZAR = "minimizar"
CERRAR_VENTANA = "cerrar_ventana"
PLAY_PAUSA = "play_pausa"
PISTA_SIGUIENTE = "pista_siguiente"
PISTA_ANTERIOR = "pista_anterior"
VOLUMEN_SUBE = "volumen_sube"
VOLUMEN_BAJA = "volumen_baja"
# v2
DESPLAZAR_ARRIBA = "desplazar_arriba"
DESPLAZAR_ABAJO = "desplazar_abajo"
ATAJO = {1: "atajo_1", 3: "atajo_3", 4: "atajo_4"}

# Poses.
ABIERTA = "abierta"
PUNO = "puno"
DOS_DEDOS = "dos_dedos"
PULGAR_ARRIBA = "pulgar_arriba"
PULGAR_ABAJO = "pulgar_abajo"
PINZA = "pinza"
UN_DEDO = "un_dedo"
TRES_DEDOS = "tres_dedos"
CUATRO_DEDOS = "cuatro_dedos"
OTRA = "otra"
DEDOS_DE = {UN_DEDO: 1, TRES_DEDOS: 3, CUATRO_DEDOS: 4}

DEDOS = ((5, 6, 7, 8), (9, 10, 11, 12), (13, 14, 15, 16), (17, 18, 19, 20))  # índice, medio, anular, meñique
PALMA = (0, 5, 9, 13, 17)


@dataclass
class Ajustes:
    ancho: int = 320
    alto: int = 240
    # La cámara entrega la imagen sin espejo: se invierte x para que "derecha" sea la derecha de la persona.
    espejo: bool = True
    # Tiempos aprendidos en nexo-hands (main.py): calentamiento al aparecer la mano y espera entre acciones iguales.
    calentamiento: float = 0.7
    espera_igual: float = 0.9
    # Si el detector pierde la mano menos que esto, se la sigue considerando presente (parpadeo del detector).
    tolerancia_ausencia: float = 0.3
    # Votación: una pose vale si sale en 3 de los últimos 4 cuadros.
    votos: int = 3
    ventana_votos: int = 4
    # Activación: palma abierta, de frente, con los dedos separados y quieta medio segundo.
    armado_quieta: float = 0.5
    quieta: float = 0.25          # movimiento máximo del centro de la palma, en tamaños de mano
    frente_min: float = 0.55      # ancho de la palma (base del índice a base del meñique) / tamaño: de canto da menos
    separados_min: float = 1.0    # punta del índice a punta del meñique / tamaño
    ventana_activacion: float = 4.0
    renovacion: float = 3.0
    # Barridos: un cuarto de la imagen en menos de medio segundo, casi recto.
    barrido_recorrido: float = 0.25
    # 0,8 s y no 0,5 (9-dic, con la persona): de noche, a 15 cuadros por segundo, un barrido cómodo tardaba más y la guía
    # decía "muy lento".
    barrido_tiempo: float = 0.8
    barrido_desvio: float = 0.5   # desplazamiento perpendicular máximo / desplazamiento principal
    barrido_bloqueo: float = 0.4  # tras un barrido, ninguno otro durante esto
    barrido_vuelta: float = 1.0   # y ninguno en sentido contrario (la vuelta natural de la mano) durante esto
    bajar_confirmar: int = 2      # "minimizar" pide que la mano siga a la vista 2 cuadros después (bajar el brazo no cuenta)
    # Poses sostenidas.
    puno_sostenido: float = 1.5
    dos_dedos_quietos: float = 0.4
    volumen_paso: float = 0.3
    # Tamaño de la mano sobre el alto de la imagen: fuera de este rango se ignora (alguien al fondo, mano pegada).
    tam_min: float = 0.07
    tam_max: float = 0.6
    # Umbrales de la pose, calibrados con los puntos reales de las imágenes de prueba de MediaPipe (9-dic-2026):
    # dedo estirado da 1,32-1,43 y doblado 0,56-0,76 (punta-muñeca / articulación-muñeca).
    dedo_estirado: float = 1.15
    dedo_doblado: float = 0.9
    # Pulgar afuera: punta del pulgar a base del índice / tamaño. Puño 0,15; victoria 0,40; pulgar arriba 0,87.
    pulgar_afuera: float = 0.6
    pulgar_adentro: float = 0.5
    pulgar_vertical: float = 1.2  # en pulgar arriba/abajo, |dy| > 1,2 |dx|
    # Cuatro dedos: el pulgar cruzado sobre la palma (punta del pulgar a base del medio). Palma abierta 1,0; puño 0,13;
    # victoria 0,17 (puntos reales). Con el pulgar un poco afuera es la palma que arma, por eso el margen.
    cuatro_pulgar: float = 0.45

    # ---- v2 (spec 13): familias nuevas, apagadas de fábrica; el panel las prende con "ajustes" ----
    mover: bool = False
    desplazar: bool = False
    atajos: tuple = ()            # cuentas de dedos con atajo: (1, 3) de fábrica cuando se prenden
    # Pinza: entra al 25 % del tamaño de la mano y suelta recién al 40 % (con un temblor no se suelta a mitad de camino).
    pinza_entra: float = 0.25
    pinza_suelta: float = 0.40
    pinza_quieta: float = 0.3     # agarra tras 0,3 s de pinza quieta
    pinza_suelta_cuadros: int = 2  # y suelta con dos cuadros seguidos abiertos (uno solo puede ser ruido)
    # Si la cámara pierde la mano en el arrastre (de noche, con la mano movida, el modelo la perdía 3 a 6 s), aguanta esto
    # sin soltar; cuando vuelve, la ventana sigue desde donde quedó.
    arrastre_ausencia: float = 2.0
    zona_muerta: float = 0.015    # 1,5 % del cuadro: lo que tiembla la mano quieta no mueve la ventana
    # Desplazar: cada barrido son 5 muescas; con los dos dedos sostenidos lejos del punto de partida sigue de a una.
    desplazar_muescas: int = 5
    desplazar_paso: float = 0.25
    desplazar_lejos: float = 0.5  # fracción del recorrido del barrido: más cerca del punto de partida, se detiene
    # Atajos: la misma pose en todos los cuadros durante 0,6 s (más que los 0,4 s de la pausa).
    atajo_sostenido: float = 0.6
    atajo_aviso: float = 0.2      # recién entonces la isla dice qué va a abrir (las transiciones duran menos)


# Sensibilidad (spec 12.4): cada nivel mueve juntos el tiempo de la palma para armar, la votación y el recorrido del barrido.
SENSIBILIDAD = {
    "estricta": dict(armado_quieta=0.7, votos=4, ventana_votos=5, barrido_recorrido=0.30),
    "normal": dict(armado_quieta=0.5, votos=3, ventana_votos=4, barrido_recorrido=0.25),
    "permisiva": dict(armado_quieta=0.35, votos=2, ventana_votos=3, barrido_recorrido=0.18),
}
TIEMPOS_PUNO = (1.0, 1.5, 2.5)


def _dist(a, b) -> float:
    return math.hypot(a[0] - b[0], a[1] - b[1])


def a_pixeles(puntos, aj: Ajustes):
    """De coordenadas normalizadas (0-1) a píxeles, con el espejo ya aplicado."""
    if aj.espejo:
        return [((1.0 - x) * aj.ancho, y * aj.alto) for x, y in puntos]
    return [(x * aj.ancho, y * aj.alto) for x, y in puntos]


def tamano(q) -> float:
    return _dist(q[0], q[9])


def clasificar(q, aj: Ajustes) -> str:
    """Pose de una mano (puntos en píxeles). Lo dudoso da OTRA: una pose a medias no dispara nada."""
    tam = tamano(q)
    if tam <= 1e-6:
        return OTRA
    estado = estado_dedos(q, aj)
    pulgar = _dist(q[4], q[5]) / tam
    # Pinza: las puntas del pulgar y del índice juntas, con los otros tres dedos estirados (así no es el puño, que
    # también junta las puntas, ni la palma). El índice no cuenta: en la pinza queda a medio doblar.
    if estado[1:] == ["e", "e", "e"] and pinza(q) < aj.pinza_entra:
        return PINZA
    if estado == ["e", "e", "e", "e"]:
        if _dist(q[4], q[9]) / tam < aj.cuatro_pulgar:
            return CUATRO_DEDOS
        if pulgar > aj.pulgar_adentro and _dist(q[8], q[20]) / tam > aj.separados_min:
            return ABIERTA
        return OTRA
    if estado == ["e", "e", "d", "d"]:
        return DOS_DEDOS
    if estado == ["e", "e", "e", "d"]:
        return TRES_DEDOS
    if estado == ["e", "d", "d", "d"]:
        # Solo el índice: con el pulgar afuera (la "L") no cuenta.
        return UN_DEDO if pulgar < aj.pulgar_afuera else OTRA
    if estado == ["d", "d", "d", "d"]:
        if pulgar < aj.pulgar_adentro:
            return PUNO
        if pulgar > aj.pulgar_afuera:
            dx = (q[4][0] - q[2][0]) / tam
            dy = (q[4][1] - q[2][1]) / tam
            if abs(dy) > aj.pulgar_vertical * abs(dx):
                return PULGAR_ARRIBA if dy < 0 else PULGAR_ABAJO
        return OTRA
    return OTRA


def estado_dedos(q, aj: Ajustes) -> list:
    """Por dedo (índice, medio, anular, meñique): "e" estirado, "d" doblado o "?" dudoso."""
    out = []
    for base, art, _, punta in DEDOS:
        r = _dist(q[0], q[punta]) / max(_dist(q[0], q[art]), 1e-6)
        out.append("e" if r > aj.dedo_estirado else "d" if r < aj.dedo_doblado else "?")
    return out


def pinza(q) -> float:
    """Distancia de la punta del pulgar a la del índice, en tamaños de mano."""
    return _dist(q[4], q[8]) / max(tamano(q), 1e-6)


def de_frente(q, aj: Ajustes) -> bool:
    return _dist(q[5], q[17]) / max(tamano(q), 1e-6) > aj.frente_min


def centro(q):
    return (sum(q[i][0] for i in PALMA) / len(PALMA), sum(q[i][1] for i in PALMA) / len(PALMA))


class Suave:
    """Filtro "One Euro" (Casiez y otros, CHI 2012): quita el temblor con la mano quieta sin atrasar el movimiento rápido.
    El corte sube con la velocidad: quieta filtra a 1,5 Hz; a 2 imágenes por segundo, a unos 5,5 Hz."""

    def __init__(self, corte_min: float = 1.5, beta: float = 2.0, corte_d: float = 1.0):
        self.corte_min, self.beta, self.corte_d = corte_min, beta, corte_d
        self.x = None
        self.dx = 0.0
        self.t = None

    @staticmethod
    def _alfa(corte: float, dt: float) -> float:
        tau = 1.0 / (2 * math.pi * corte)
        return 1.0 / (1.0 + tau / dt)

    def __call__(self, t: float, x: float) -> float:
        if self.x is None or self.t is None or t <= self.t:
            self.x, self.t = x, t
            return x
        dt = t - self.t
        self.t = t
        a_d = self._alfa(self.corte_d, dt)
        self.dx = a_d * ((x - self.x) / dt) + (1 - a_d) * self.dx
        a = self._alfa(self.corte_min + self.beta * abs(self.dx), dt)
        self.x = a * x + (1 - a) * self.x
        return self.x


class Reglas:
    """Máquina de estados de los gestos. paso(t, puntos) por cada cuadro procesado; devuelve una lista de eventos.

    Eventos (diccionarios con "tipo"):
      armado {hasta}            la palma quieta abrió la ventana de gestos
      desarmado                 la ventana se cerró sola
      gesto {gesto}             uno de los 7 gestos (10 acciones); v2: desplazar_* {muescas} y atajo_1, atajo_3, atajo_4
      cerrar {fase, resta}      cuenta regresiva del puño: inicio, progreso, cancelado
      arrastre {fase, dx, dy}   la pinza (v2): inicio, mueve y fin {motivo: soltar, puno o perdida}. dx y dy son lo
                                que se movió la mano desde que agarró, en tamaños de mano (derecha y abajo, positivos)
      atajo {fase, dedos}       contar dedos (v2): inicio (la isla dice qué va a abrir) o cancelado
    """

    def __init__(self, aj: Ajustes | None = None):
        self.aj = aj or Ajustes()
        self.practica = False   # guía abierta: además de los gestos, dice por qué uno no salió ("casi")
        self.reiniciar()

    def ajustar(self, sensibilidad: str | None = None, puno: float | None = None, mover: bool | None = None,
                desplazar: bool | None = None, atajos=None) -> None:
        """Cambia la sensibilidad, el tiempo del puño o las familias v2 al instante, sin reiniciar el motor."""
        if mover is not None:
            self.aj.mover = bool(mover)
        if desplazar is not None:
            self.aj.desplazar = bool(desplazar)
        if atajos is not None:
            self.aj.atajos = tuple(sorted({int(n) for n in atajos if int(n) in ATAJO}))
        if sensibilidad in SENSIBILIDAD:
            for k, v in SENSIBILIDAD[sensibilidad].items():
                setattr(self.aj, k, v)
            self.poses = deque(self.poses, maxlen=self.aj.ventana_votos)
        if puno is not None:
            self.aj.puno_sostenido = min(TIEMPOS_PUNO, key=lambda x: abs(x - float(puno)))

    # ---------- estado ----------

    def reiniciar(self) -> None:
        self.armado_hasta = None      # None: sin armar
        self.ultima_vista = None      # última vez que se vio una mano válida
        self.aparicion = None         # cuándo apareció (para el calentamiento)
        self.poses = deque(maxlen=self.aj.ventana_votos)
        self.tray = deque()           # (t, x, y, pose) del centro de la palma, en fracciones de la imagen
        self.tray_desde = 0.0         # los barridos solo miran la trayectoria desde aquí
        self.palma_desde = None
        self.palma_ref = None
        self.puno_desde = None
        self.puno_avisado = 0.0
        self.puno_hecho = False
        self.dos_desde = None
        self.dos_ref = None
        self.dos_hecho = False
        self.pulgar = None            # (pose, próximo paso)
        self.ultimo = {}              # gesto -> t de la última vez
        self.ultimo_barrido = None    # (t, dx, dy)
        self.bajar_pendiente = None   # cuadros que faltan para confirmar "minimizar"
        self.pose_actual = OTRA
        self.palma_vista = False
        self.diag = deque()           # trayectoria más larga, solo en práctica (para "muy lento" y "muy corto")
        self.diag_desde = 0.0
        self.ultimo_casi = -1e9
        self.sin_armar = None         # (pose, desde) de una pose sostenida sin haber armado
        # v2
        self.pinza_desde = None       # (t, centro) de la pinza quieta antes de agarrar
        self.pinza_cuadros = deque(maxlen=3)  # si cada uno de los últimos 3 cuadros fue pinza
        self.arrastre = None          # dict mientras la pinza tiene agarrada la ventana
        self.puno_bloqueado = False   # el puño que soltó un arrastre no cuenta como "cerrar" hasta abrir la mano
        self.desplazo = None          # dict mientras se sostienen los dos dedos lejos del punto de partida
        self.atajo = None             # dict de la cuenta de dedos en curso
        self.ultimo_uso = -1e9        # último armado, gesto, arrastre o atajo (el mini visor se va 3 s después)

    @property
    def armado(self) -> bool:
        return self.armado_hasta is not None

    @property
    def sosteniendo(self) -> bool:
        return ((self.puno_desde is not None and not self.puno_hecho) or self.pulgar is not None
                or self.arrastre is not None or self.desplazo is not None
                or (self.atajo is not None and not self.atajo["hecho"]))

    @property
    def arrastrando(self) -> bool:
        return self.arrastre is not None

    def _con(self, familia: str) -> bool:
        """¿La familia v2 está prendida? Con la guía abierta, siempre: así se practica antes de prenderla."""
        return self.practica or bool(getattr(self.aj, familia))

    def _atajos(self) -> tuple:
        return tuple(ATAJO) if self.practica else self.aj.atajos

    # ---------- utilidades ----------

    def _votada(self):
        if len(self.poses) < self.aj.votos:
            return None
        cuenta = {}
        for p in self.poses:
            cuenta[p] = cuenta.get(p, 0) + 1
        pose, n = max(cuenta.items(), key=lambda kv: kv[1])
        return pose if n >= self.aj.votos else None

    def _puede(self, gesto: str, t: float) -> bool:
        return t - self.ultimo.get(gesto, -1e9) >= self.aj.espera_igual

    def _disparar(self, gesto: str, t: float, ev: list, **extra) -> None:
        self.ultimo[gesto] = t
        self.ultimo_uso = t
        ev.append({"tipo": "gesto", "gesto": gesto, **extra, "t": round(t, 3)})
        if self.armado:
            self.armado_hasta = max(self.armado_hasta, t + self.aj.renovacion)

    def _cancelar_puno(self, t: float, ev: list) -> None:
        if self.puno_desde is not None and not self.puno_hecho:
            ev.append({"tipo": "cerrar", "fase": "cancelado", "t": round(t, 3)})
        self.puno_desde = None
        self.puno_hecho = False

    def _perdida(self, t: float, ev: list) -> None:
        """La mano se fue (más que la tolerancia): se corta todo lo sostenido."""
        if self.arrastre is not None:
            # La ventana queda donde está, sin ajuste a los bordes; el panel ofrece "Volver a su lugar".
            self._soltar(t, "perdida", ev)
        self._cancelar_atajo(t, ev)
        self.desplazo = None
        self.pinza_desde = None
        self.puno_bloqueado = False
        self._cancelar_puno(t, ev)
        self.poses.clear()
        self.tray.clear()
        self.aparicion = None
        self.palma_desde = None
        self.dos_desde = None
        self.dos_hecho = False
        self.pulgar = None
        self.bajar_pendiente = None
        self.pose_actual = OTRA
        self.palma_vista = False

    # ---------- paso ----------

    def paso(self, t: float, puntos) -> list:
        """Un cuadro: t en segundos (monótono), puntos = 21 pares (x, y) normalizados, o None si no hay mano."""
        self._cuadro = None
        ev = self._paso(t, puntos)
        # Con la guía abierta, después de evaluar los gestos (si uno salió en este cuadro, no hay nada que explicar).
        if self.practica and self._cuadro is not None and self.arrastre is None:
            self._diagnostico(t, *self._cuadro, ev)
        return ev

    def _paso(self, t: float, puntos) -> list:
        aj = self.aj
        ev: list = []
        q = None
        if puntos is not None:
            q = a_pixeles(puntos, aj)
            tam_rel = tamano(q) / aj.alto
            if not (aj.tam_min <= tam_rel <= aj.tam_max):
                q = None

        if q is None:
            tolerancia = aj.arrastre_ausencia if self.arrastre is not None else aj.tolerancia_ausencia
            if self.ultima_vista is not None and t - self.ultima_vista > tolerancia:
                self._perdida(t, ev)
                self.ultima_vista = None
            if self.bajar_pendiente is not None:
                self.bajar_pendiente = None  # bajó el brazo y salió de la imagen: no era "minimizar"
            self._vencer(t, ev)
            return ev

        if self.aparicion is None:
            self.aparicion = t
        self.ultima_vista = t
        pose = clasificar(q, aj)
        self.poses.append(pose)
        cx, cy = centro(q)
        tam = tamano(q)
        self.tray.append((t, cx / aj.ancho, cy / aj.alto, pose))
        while self.tray and t - self.tray[0][0] > aj.barrido_tiempo + 0.2:
            self.tray.popleft()
        self.pose_actual = pose
        self.palma_vista = pose == ABIERTA

        votada = self._votada()
        calentando = t - self.aparicion < aj.calentamiento
        if not calentando:
            self._cuadro = (cx / aj.ancho, cy / aj.alto, pose, votada)

        if not self.armado:
            # La quietud de la palma se cuenta durante el calentamiento, pero se arma recién al terminarlo.
            self._intentar_armar(t, q, votada, (cx, cy), tam, ev, puede_armar=not calentando)
            return ev
        if calentando:
            self._vencer(t, ev)
            return ev

        # El puño que soltó un arrastre no es "cerrar" hasta que la mano se abra.
        if self.puno_bloqueado and pose != PUNO and votada != PUNO:
            self.puno_bloqueado = False
            self.puno_desde = None
            self.puno_hecho = False
        # Arrastrando, la pinza manda: ningún otro gesto mira esta mano.
        if self.arrastre is not None:
            self._arrastrar(t, q, pose, (cx, cy), ev)
            self._vencer(t, ev)
            return ev
        if self._con("mover") and self._agarrar(t, q, votada, (cx, cy), tam, ev):
            self._vencer(t, ev)
            return ev

        # Confirmación pendiente de "minimizar".
        if self.bajar_pendiente is not None:
            self.bajar_pendiente -= 1
            if self.bajar_pendiente <= 0:
                self.bajar_pendiente = None
                self._disparar(MINIMIZAR, t, ev)

        self._barridos(t, ev)
        self._desplazar_sostenido(t, votada, ev)
        self._puno(t, votada, ev)
        self._dos_dedos(t, votada, (cx, cy), tam, ev)
        self._pulgar(t, votada, ev)
        self._contar(t, pose, ev)
        self._vencer(t, ev)
        return ev

    # ---------- partes ----------

    def _intentar_armar(self, t, q, votada, c, tam, ev, puede_armar=True) -> None:
        aj = self.aj
        if votada == ABIERTA and de_frente(q, aj):
            if self.palma_desde is None or _dist(c, self.palma_ref) > aj.quieta * tam:
                self.palma_desde, self.palma_ref = t, c
            elif t - self.palma_desde >= aj.armado_quieta and puede_armar:
                self.armado_hasta = t + aj.ventana_activacion
                self.tray_desde = t
                self.palma_desde = None
                self.ultimo_uso = t
                ev.append({"tipo": "armado", "hasta": round(self.armado_hasta, 3), "t": round(t, 3)})
        else:
            self.palma_desde = None

    def _barridos(self, t, ev) -> None:
        aj = self.aj
        puntos = [p for p in self.tray if p[0] >= self.tray_desde and t - p[0] <= aj.barrido_tiempo]
        if len(puntos) < 2:
            return
        _, xf, yf, _ = puntos[-1]
        mejor = None
        for i, (ti, xi, yi, _) in enumerate(puntos[:-1]):
            dx, dy = xf - xi, yf - yi
            for prin, perp, eje in ((dx, dy, "h"), (dy, dx, "v")):
                if abs(prin) >= aj.barrido_recorrido and abs(perp) <= aj.barrido_desvio * abs(prin):
                    if mejor is None or abs(prin) > abs(mejor[0]):
                        mejor = (prin, eje, i)
        if mejor is None:
            return
        prin, eje, i = mejor
        tramo = puntos[i:]
        n_palma = sum(1 for p in tramo if p[3] == ABIERTA)
        n_dos = sum(1 for p in tramo if p[3] == DOS_DEDOS)
        familia = None
        if max(n_palma, n_dos) * 3 >= len(tramo):
            familia = ABIERTA if n_palma >= n_dos else DOS_DEDOS
        # Pase lo que pase, este recorrido ya se usó: el próximo barrido empieza de cero.
        self.tray_desde = t + 1e-6
        if familia is None:
            return
        sentido = (1 if prin > 0 else -1)
        if self.ultimo_barrido is not None:
            tb, eje_b, sentido_b = self.ultimo_barrido
            if t - tb < aj.barrido_bloqueo:
                return
            if eje_b == eje and sentido_b == -sentido and t - tb < aj.barrido_vuelta:
                return
        self.ultimo_barrido = (t, eje, sentido)
        if familia == ABIERTA:
            if eje == "h":
                gesto = VENTANA_SIGUIENTE if sentido > 0 else VENTANA_ANTERIOR
            elif sentido < 0:
                gesto = ABRIR_NEXOS
            else:
                if self._puede(MINIMIZAR, t):
                    self.bajar_pendiente = aj.bajar_confirmar
                return
        else:
            # La mano queda quieta con los dos dedos al terminar el barrido: eso no es "pausa".
            self.dos_hecho = True
            self.dos_desde = None
            if eje != "h":
                # Dos dedos arriba o abajo: desplaza (v2). Abajo baja por el documento, como la rueda hacia abajo.
                if not self._con("desplazar"):
                    return
                gesto = DESPLAZAR_ABAJO if sentido > 0 else DESPLAZAR_ARRIBA
                if self._puede(gesto, t):
                    self._disparar(gesto, t, ev, muescas=aj.desplazar_muescas)
                    # Sostener los dos dedos lejos del punto de partida sigue desplazando, despacio.
                    self.desplazo = {"sentido": sentido, "y0": puntos[i][2], "proximo": t + 2 * aj.desplazar_paso}
                return
            gesto = PISTA_SIGUIENTE if sentido > 0 else PISTA_ANTERIOR
        if self._puede(gesto, t):
            self._disparar(gesto, t, ev)

    def _desplazar_sostenido(self, t, votada, ev) -> None:
        d = self.desplazo
        if d is None:
            return
        aj = self.aj
        y = self.tray[-1][2]
        desp = (y - d["y0"]) * d["sentido"]
        d["max"] = max(d.get("max", desp), desp)
        # Se detiene al volver hacia el centro: apenas la mano emprende la vuelta, no recién al llegar.
        volviendo = desp < d["max"] - 0.3 * aj.barrido_recorrido
        lejos = desp >= aj.desplazar_lejos * aj.barrido_recorrido and not volviendo
        if votada not in (DOS_DEDOS, None) or not lejos:
            # Volvió al centro (o cambió de pose): se detiene. La vuelta de la mano no es un barrido al revés.
            self.desplazo = None
            self.ultimo_barrido = (t, "v", d["sentido"])
            return
        self.ultimo_barrido = (t, "v", d["sentido"])
        if t >= d["proximo"]:
            d["proximo"] = t + aj.desplazar_paso
            gesto = DESPLAZAR_ABAJO if d["sentido"] > 0 else DESPLAZAR_ARRIBA
            self._disparar(gesto, t, ev, muescas=1, sostenido=True)

    # ---------- pinza: mover la ventana (v2) ----------

    def _agarrar(self, t, q, votada, c, tam, ev) -> bool:
        """Pinza quieta 0,3 s: agarra la ventana activa. Devuelve True si empezó un arrastre.

        Sin votación: con la cámara real (9-dic, a unos 8 cuadros por segundo) la pinza parpadea, unos 0,5 s de pinza y un
        cuadro de "palma" con las puntas a 0,35-0,43, y la votación de 3 en 4 nunca la dejaba agarrar. Vale si la pinza se
        vio en 2 de los últimos 3 cuadros; ya empezada, un cuadro con las puntas por debajo del umbral de soltar y los otros
        tres dedos estirados también cuenta."""
        aj = self.aj
        empezada = self.pinza_desde is not None
        tres = estado_dedos(q, aj)[1:] == ["e", "e", "e"]
        es_pinza = self.poses[-1] == PINZA or (empezada and tres and pinza(q) < aj.pinza_suelta)
        self.pinza_cuadros.append(es_pinza)
        if sum(self.pinza_cuadros) < 2 or not es_pinza and not empezada:
            self.pinza_desde = None
            return False
        if self.pinza_desde is None or _dist(c, self.pinza_desde[1]) > aj.quieta * tam:
            self.pinza_desde = (t, c)
            return False
        if t - self.pinza_desde[0] < aj.pinza_quieta:
            return False
        x, y = c[0] / aj.ancho, c[1] / aj.alto
        self.arrastre = {"x0": x, "y0": y, "tam": tam, "fx": Suave(), "fy": Suave(), "ax": x, "ay": y, "quieto": True,
                         "abierta": 0, "lx": x, "ly": y, "visto": t, "lento": 0, "crudos": deque(maxlen=5)}
        self.arrastre["fx"](t, x)
        self.arrastre["fy"](t, y)
        self.pinza_desde = None
        self.ultimo_uso = t
        # Cancela lo que se estuviera contando con la mano.
        self._cancelar_atajo(t, ev)
        self.dos_desde = None
        ev.append({"tipo": "arrastre", "fase": "inicio", "t": round(t, 3)})
        return True

    def _desplazamiento(self, a: dict) -> tuple:
        """Lo que se movió la mano (filtrado) desde que agarró, en tamaños de mano del momento de agarrar."""
        return ((a["lx"] - a["x0"]) * self.aj.ancho / a["tam"], (a["ly"] - a["y0"]) * self.aj.alto / a["tam"])

    def _arrastrar(self, t, q, pose, c, ev) -> None:
        aj = self.aj
        a = self.arrastre
        if t - a["visto"] > 0.2:
            # La mano vuelve después de perderse: se sigue desde donde quedó la ventana, con la mano donde reapareció.
            x, y = c[0] / aj.ancho, c[1] / aj.alto
            a["x0"] += x - a["lx"]
            a["y0"] += y - a["ly"]
            a["fx"], a["fy"] = Suave(), Suave()
            a["fx"](t, x)
            a["fy"](t, y)
            a["lx"], a["ly"], a["ax"], a["ay"] = x, y, x, y
            a["crudos"].clear()
            a["quieto"] = True
        a["visto"] = t
        # Cerrar la mano del todo es soltar, nunca "cerrar la ventana".
        if pose == PUNO or estado_dedos(q, aj) == ["d", "d", "d", "d"]:
            self.puno_bloqueado = True
            self.puno_desde, self.puno_hecho = t, True
            self._soltar(t, "puno", ev)
            return
        if pinza(q) > aj.pinza_suelta:
            # Abriendo: la posición queda congelada; con dos cuadros seguidos abiertos, suelta.
            a["abierta"] += 1
            if a["abierta"] >= aj.pinza_suelta_cuadros:
                self._soltar(t, "soltar", ev)
            return
        a["abierta"] = 0
        fx, fy = a["fx"](t, c[0] / aj.ancho), a["fy"](t, c[1] / aj.alto)
        a["lx"], a["ly"] = fx, fy
        self.ultimo_uso = t
        lejos = max(abs(fx - a["ax"]), abs(fy - a["ay"]))
        if a["quieto"]:
            # Zona muerta: el temblor de la mano quieta no mueve la ventana; pasarla empieza a seguir la mano.
            if lejos <= aj.zona_muerta:
                return
            a["quieto"] = False
        # Quieta otra vez: lenta y con el filtro ya alcanzado (si no, la ventana quedaría corta del lugar).
        rapidez = math.hypot(a["fx"].dx, a["fy"].dx)
        a["crudos"].append((c[0] / aj.ancho, c[1] / aj.alto))
        mx = sum(p[0] for p in a["crudos"]) / len(a["crudos"])
        my = sum(p[1] for p in a["crudos"]) / len(a["crudos"])
        alcanzo = len(a["crudos"]) == a["crudos"].maxlen and max(abs(fx - mx), abs(fy - my)) < 0.004
        a["lento"] = a["lento"] + 1 if rapidez < 0.05 and alcanzo else 0
        if lejos > 0.002:
            a["ax"], a["ay"] = fx, fy
            dx, dy = self._desplazamiento(a)
            ev.append({"tipo": "arrastre", "fase": "mueve", "dx": round(dx, 4), "dy": round(dy, 4), "t": round(t, 3)})
        if a["lento"] >= 4:
            # Unos 0,25 s así: vuelve la zona muerta.
            a["quieto"] = True

    def _soltar(self, t, motivo, ev) -> None:
        a = self.arrastre
        self.arrastre = None
        dx, dy = self._desplazamiento(a)
        ev.append({"tipo": "arrastre", "fase": "fin", "motivo": motivo, "dx": round(dx, 4), "dy": round(dy, 4), "t": round(t, 3)})
        self.ultimo_uso = t
        self.ultimo["arrastre"] = t  # la práctica no explica nada justo después ("muy lento" al soltar)
        self.tray_desde = t + 1e-6   # lo que hizo la mano arrastrando no es un barrido
        self.dos_hecho = True        # ni una pausa al abrir la mano en dos dedos
        if self.armado:
            self.armado_hasta = max(self.armado_hasta, t + self.aj.renovacion)

    # ---------- contar dedos: atajos (v2) ----------

    def _cancelar_atajo(self, t, ev) -> None:
        a = self.atajo
        if a is not None and a["avisado"] and not a["hecho"]:
            ev.append({"tipo": "atajo", "fase": "cancelado", "dedos": a["dedos"], "t": round(t, 3)})
        self.atajo = None

    def _contar(self, t, pose, ev) -> None:
        """Uno, tres o cuatro dedos, la MISMA pose en todos los cuadros durante 0,6 s (sin votación: la transición de la
        palma a dos dedos muestra un instante otras cuentas, y eso no puede contar)."""
        aj = self.aj
        n = DEDOS_DE.get(pose)
        if n is None or n not in self._atajos():
            self._cancelar_atajo(t, ev)
            return
        a = self.atajo
        if a is None or a["dedos"] != n:
            self._cancelar_atajo(t, ev)
            self.atajo = {"dedos": n, "desde": t, "avisado": False, "hecho": False}
            return
        if a["hecho"]:
            return
        if not a["avisado"] and t - a["desde"] >= aj.atajo_aviso - 1e-6:
            a["avisado"] = True
            self.ultimo_uso = t
            ev.append({"tipo": "atajo", "fase": "inicio", "dedos": n,
                       "resta": round(max(0.0, aj.atajo_sostenido - (t - a["desde"])), 2), "t": round(t, 3)})
        if t - a["desde"] >= aj.atajo_sostenido - 1e-6:
            a["hecho"] = True
            if self._puede(ATAJO[n], t):
                self._disparar(ATAJO[n], t, ev, dedos=n)

    def _puno(self, t, votada, ev) -> None:
        aj = self.aj
        recientes = list(self.poses)[-2:]
        if self.puno_bloqueado:
            return
        if self.puno_desde is None:
            if votada == PUNO and not self.puno_hecho:
                self.puno_desde = t
                self.puno_avisado = t
                ev.append({"tipo": "cerrar", "fase": "inicio", "resta": aj.puno_sostenido, "t": round(t, 3)})
            return
        if self.puno_hecho:
            if PUNO not in recientes:
                self.puno_desde = None
                self.puno_hecho = False
            return
        # Abrir la mano (dos cuadros seguidos sin puño) cancela.
        if len(recientes) == 2 and PUNO not in recientes:
            self._cancelar_puno(t, ev)
            return
        transcurrido = t - self.puno_desde
        if transcurrido >= aj.puno_sostenido:
            self.puno_hecho = True
            self._disparar(CERRAR_VENTANA, t, ev)
        elif t - self.puno_avisado >= 0.5:
            self.puno_avisado = t
            ev.append({"tipo": "cerrar", "fase": "progreso", "resta": round(aj.puno_sostenido - transcurrido, 2), "t": round(t, 3)})

    def _dos_dedos(self, t, votada, c, tam, ev) -> None:
        aj = self.aj
        if votada != DOS_DEDOS:
            self.dos_desde = None
            if votada is not None:
                self.dos_hecho = False
            return
        if self.dos_hecho:
            return
        if self.dos_desde is None or _dist(c, self.dos_ref) > aj.quieta * tam:
            self.dos_desde, self.dos_ref = t, c
        elif t - self.dos_desde >= aj.dos_dedos_quietos and self._puede(PLAY_PAUSA, t):
            self.dos_hecho = True
            self._disparar(PLAY_PAUSA, t, ev)

    def _pulgar(self, t, votada, ev) -> None:
        aj = self.aj
        if votada not in (PULGAR_ARRIBA, PULGAR_ABAJO):
            if votada is not None or (self.poses and self.poses[-1] not in (PULGAR_ARRIBA, PULGAR_ABAJO)):
                self.pulgar = None
            return
        if self.pulgar is None or self.pulgar[0] != votada:
            self.pulgar = (votada, t + aj.volumen_paso)
            return
        # Se corta al soltar: el último cuadro también tiene que ser el pulgar (la votación tarda un cuadro más).
        if t >= self.pulgar[1] and self.poses[-1] == votada:
            self.pulgar = (votada, t + aj.volumen_paso)
            self._disparar(VOLUMEN_SUBE if votada == PULGAR_ARRIBA else VOLUMEN_BAJA, t, ev)

    def _casi(self, t, motivo, ev, gesto=None) -> None:
        if t - self.ultimo_casi < 1.5:
            return
        self.ultimo_casi = t
        self.diag_desde = t
        ev.append({"tipo": "casi", "motivo": motivo, **({"gesto": gesto} if gesto else {}), "t": round(t, 3)})

    def _diagnostico(self, t, x, y, pose, votada, ev) -> None:
        """Solo con la guía abierta: avisa por qué un gesto no salió. Nunca dispara una acción."""
        aj = self.aj
        self.diag.append((t, x, y, pose))
        while self.diag and t - self.diag[0][0] > 1.6:
            self.diag.popleft()
        tramo = [p for p in self.diag if p[0] >= self.diag_desde]
        if len(tramo) < 3:
            return
        thr = aj.barrido_recorrido

        def mayor_desplazamiento(puntos):
            mejor = (0.0, None)
            xf, yf = puntos[-1][1], puntos[-1][2]
            for ti, xi, yi, _ in puntos[:-1]:
                for prin, perp in ((xf - xi, yf - yi), (yf - yi, xf - xi)):
                    if abs(perp) <= aj.barrido_desvio * abs(prin) and abs(prin) > mejor[0]:
                        mejor = (abs(prin), ti)
            return mejor

        if not self.armado:
            # Un gesto hecho sin armar antes con la palma.
            corto_plazo = [p for p in tramo if t - p[0] <= aj.barrido_tiempo]
            d, _ = mayor_desplazamiento(corto_plazo) if len(corto_plazo) >= 2 else (0.0, None)
            if d >= thr and sum(1 for p in corto_plazo if p[3] in (ABIERTA, DOS_DEDOS)) * 3 >= len(corto_plazo):
                self._casi(t, "sin_armar", ev, "barrido")
                return
            if votada in (PUNO, DOS_DEDOS, PULGAR_ARRIBA, PULGAR_ABAJO):
                if self.sin_armar is None or self.sin_armar[0] != votada:
                    self.sin_armar = (votada, t)
                elif t - self.sin_armar[1] >= 0.6:
                    self._casi(t, "sin_armar", ev, votada)
                    self.sin_armar = None
            else:
                self.sin_armar = None
            return
        self.sin_armar = None
        if t - max(self.ultimo.values(), default=-1e9) < 1.2:
            return  # acaba de salir un gesto: lo que sigue es la vuelta de la mano
        # Muy lento: el recorrido alcanzó, pero en ningún medio segundo se movió lo suficiente.
        d, desde = mayor_desplazamiento(tramo)
        if d >= thr and desde is not None and t - desde > aj.barrido_tiempo:
            rapido = any(mayor_desplazamiento([q for q in tramo if p[0] <= q[0] <= p[0] + aj.barrido_tiempo])[0] >= thr
                         for p in tramo if len([q for q in tramo if p[0] <= q[0] <= p[0] + aj.barrido_tiempo]) >= 2)
            if not rapido:
                self._casi(t, "lento", ev)
                return
        # Muy corto: se movió rápido y se detuvo antes de recorrer lo necesario.
        reciente = [p for p in tramo if t - p[0] <= 0.25]
        quieta = len(reciente) >= 2 and max(abs(p[1] - reciente[-1][1]) + abs(p[2] - reciente[-1][2]) for p in reciente) < 0.03
        if quieta:
            ventana = [p for p in tramo if t - p[0] <= aj.barrido_tiempo + 0.25]
            d2, _ = mayor_desplazamiento(ventana) if len(ventana) >= 2 else (0.0, None)
            if 0.45 * thr <= d2 < thr:
                self._casi(t, "corto", ev)

    def _vencer(self, t, ev) -> None:
        if self.armado and t > self.armado_hasta and not self.sosteniendo and self.bajar_pendiente is None:
            self.armado_hasta = None
            self.palma_desde = None
            self.ultimo_barrido = None
            ev.append({"tipo": "desarmado", "t": round(t, 3)})
