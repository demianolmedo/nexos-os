"""Animaciones de la guía de gestos de NexOS: una mano 3D propia, hecha con metaesferas en Blender.

Licencia: Apache-2.0, como el resto de NexOS. La mano no viene de ningún modelo de terceros ni de una persona real:
son cápsulas y elipsoides de metaesfera (se funden en una superficie orgánica) ubicados por cinemática directa
desde los ángulos de cada articulación, que se calculan aquí mismo.

Uso (Blender 5.x, sin ventana):
  blender -b -P mano.py -- SALIDA CLIP [--prueba]
CLIP: armar, barrido, arriba, abajo, puno, dos, dos_barrido, pulgar; los de la v2 (spec 13.7): pinza, borde,
desplazar, contar; o "todos". Deja PNG de 480 x 480 por cuadro en SALIDA/CLIP/; el WebM de 240 x 240 y la imagen fija
los arma hacer.sh con ffmpeg.

Paleta de NexOS: fondo Noche (#0B1320), mano en tono claro, recorrido e indicadores en naranja (#F97316).
"""
import math
import os
import sys

import bpy
from mathutils import Matrix, Quaternion, Vector

ARGS = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
SALIDA = ARGS[0] if ARGS else "/tmp/gestos"
CLIP = ARGS[1] if len(ARGS) > 1 else "todos"
PRUEBA = "--prueba" in ARGS
FPS = 24
RES = 480


def hexa(c, a=1.0):
    c = c.lstrip("#")
    lin = []
    for i in (0, 2, 4):
        v = int(c[i:i + 2], 16) / 255
        lin.append(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4)
    return (*lin, a)


NOCHE = hexa("0B1320")
NOCHE_CLARO = hexa("16253D")
NARANJA = hexa("F97316")
PIEL = hexa("EBDDD0")

# ---------------------------------------------------------------- mano: medidas (unidades: la mano mide ~1)

# Dedos: base (MCP) en la palma, largos de las tres falanges, radio en la base y en la punta, abertura (grados).
DEDOS = {
    "indice": dict(base=(-0.165, 0.0, 0.50), largos=(0.25, 0.15, 0.11), r=(0.050, 0.040), abre=-7),
    "medio": dict(base=(-0.055, 0.0, 0.525), largos=(0.28, 0.17, 0.12), r=(0.052, 0.041), abre=0),
    "anular": dict(base=(0.058, 0.0, 0.505), largos=(0.26, 0.16, 0.11), r=(0.049, 0.039), abre=6),
    "menique": dict(base=(0.160, 0.0, 0.46), largos=(0.20, 0.12, 0.10), r=(0.043, 0.035), abre=13),
}
PULGAR = dict(base=(-0.15, -0.03, 0.10), largos=(0.20, 0.16, 0.125), r=(0.070, 0.055))

# Poses: flexión (MCP, PIP, DIP) en grados por dedo; el pulgar: (abre, flexión de cada falange) y giro.
ABIERTA = {
    "indice": (0, 0, 0), "medio": (0, 0, 0), "anular": (0, 0, 0), "menique": (0, 0, 0),
    "pulgar": dict(abre=42, flex=(0, 6, 6), adelante=12), "abre": 1.0,
}
RELAJADA = {
    "indice": (18, 22, 12), "medio": (20, 25, 14), "anular": (24, 28, 16), "menique": (28, 30, 18),
    "pulgar": dict(abre=30, flex=(12, 16, 10), adelante=22), "abre": 0.4,
}
PUNO = {
    "indice": (88, 100, 62), "medio": (90, 102, 64), "anular": (92, 104, 64), "menique": (94, 104, 62),
    "pulgar": dict(abre=34, flex=(30, 62, 40), adelante=42), "abre": 0.0,
}
DOS = {
    "indice": (0, 0, 0), "medio": (0, 0, 0), "anular": (90, 102, 62), "menique": (92, 102, 60),
    "pulgar": dict(abre=32, flex=(30, 58, 36), adelante=42), "abre": 1.6,
}
PULGAR_AFUERA = {
    "indice": (88, 100, 62), "medio": (90, 102, 64), "anular": (92, 104, 64), "menique": (94, 104, 62),
    "pulgar": dict(abre=84, flex=(0, 0, 0), adelante=4), "abre": 0.0,
}
# v2. Pinza: las puntas del índice y del pulgar se tocan delante de la base del índice (ángulos buscados para que las
# puntas queden a 0,05 una de otra); los otros tres estirados.
PINZA = {
    "indice": (50, 75, 35), "medio": (0, 0, 0), "anular": (0, 0, 0), "menique": (0, 0, 0),
    "pulgar": dict(abre=10, flex=(10, 0, 0), adelante=35), "abre": 1.3,
}
UNO = {
    "indice": (0, 0, 0), "medio": (90, 102, 64), "anular": (92, 104, 64), "menique": (94, 104, 62),
    "pulgar": dict(abre=34, flex=(30, 62, 40), adelante=42), "abre": 0.0,
}
TRES = {
    "indice": (0, 0, 0), "medio": (0, 0, 0), "anular": (0, 0, 0), "menique": (94, 104, 62),
    "pulgar": dict(abre=32, flex=(30, 58, 36), adelante=42), "abre": 1.4,
}
CUATRO = {
    "indice": (0, 0, 0), "medio": (0, 0, 0), "anular": (0, 0, 0), "menique": (0, 0, 0),
    "pulgar": dict(abre=32, flex=(30, 58, 36), adelante=42), "abre": 1.4,
}


def mezclar(a, b, t):
    """Pose intermedia entre a y b (t de 0 a 1)."""
    out = {}
    for k in a:
        if k == "pulgar":
            out[k] = {
                "abre": a[k]["abre"] + (b[k]["abre"] - a[k]["abre"]) * t,
                "flex": tuple(x + (y - x) * t for x, y in zip(a[k]["flex"], b[k]["flex"])),
                "adelante": a[k]["adelante"] + (b[k]["adelante"] - a[k]["adelante"]) * t,
            }
        elif k == "abre":
            out[k] = a[k] + (b[k] - a[k]) * t
        else:
            out[k] = tuple(x + (y - x) * t for x, y in zip(a[k], b[k]))
    return out


def rot_x(g):
    return Matrix.Rotation(math.radians(g), 3, "X")


def rot_y(g):
    return Matrix.Rotation(math.radians(g), 3, "Y")


def rot_z(g):
    return Matrix.Rotation(math.radians(g), 3, "Z")


def cadena(base, eje, largos, radios, flexiones, giro=Matrix.Identity(3)):
    """Cinemática directa de un dedo: devuelve [(centro, dirección, mitad_del_largo, radio)] por falange.
    La flexión gira hacia -Y (el lado de la palma, que mira a la cámara)."""
    out = []
    p = Vector(base)
    acumulada = 0.0
    n = len(largos)
    for i, (largo, flex) in enumerate(zip(largos, flexiones)):
        acumulada += flex
        d = (giro @ eje @ rot_x(acumulada) @ Vector((0, 0, 1))).normalized()
        r = radios[0] + (radios[1] - radios[0]) * (i / max(1, n - 1))
        out.append((p + d * (largo / 2), d, largo / 2, r))
        p = p + d * largo
    return out


def segmentos(pose):
    """Todas las piezas de la mano en el marco de la mano: (tipo, centro, dirección, mitad, radio)."""
    piezas = []
    for nombre, d in DEDOS.items():
        abre = d["abre"] * pose["abre"]
        eje = rot_y(abre)
        for c, di, h, r in cadena(d["base"], eje, d["largos"], d["r"], pose[nombre]):
            piezas.append(("capsula", c, di, h, r))
    pu = pose["pulgar"]
    # El pulgar sale hacia el lado del índice (-X) y hacia arriba; al flexionarse gira en el plano de la palma hacia el
    # meñique (se cruza por delante de los dedos), inclinado hacia la cámara según "adelante".
    p = Vector(PULGAR["base"])
    acumulada = 0.0
    n = len(PULGAR["largos"])
    for i, (largo, flex) in enumerate(zip(PULGAR["largos"], pu["flex"])):
        acumulada += flex
        d = (rot_x(pu["adelante"] * (1 + 0.4 * i)) @ rot_y(-pu["abre"] + acumulada) @ Vector((0, 0, 1))).normalized()
        r = PULGAR["r"][0] + (PULGAR["r"][1] - PULGAR["r"][0]) * (i / max(1, n - 1))
        piezas.append(("capsula", p + d * (largo / 2), d, largo / 2, r))
        p = p + d * largo
    # Palma: un elipsoide grande, la eminencia del pulgar y la del meñique; la muñeca y el antebrazo hacia abajo.
    piezas.append(("elipsoide", Vector((0.0, 0.01, 0.27)), (0.34, 0.115, 0.40), None, None))
    piezas.append(("elipsoide", Vector((0.0, 0.0, 0.47)), (0.33, 0.10, 0.10), None, None))      # fila de nudillos
    piezas.append(("elipsoide", Vector((-0.12, -0.04, 0.15)), (0.17, 0.11, 0.21), None, None))  # base del pulgar
    piezas.append(("elipsoide", Vector((0.14, 0.0, 0.19)), (0.13, 0.10, 0.25), None, None))     # base del meñique
    piezas.append(("capsula", Vector((0.0, 0.02, -0.16)), Vector((0, 0, 1)), 0.18, 0.118))
    return piezas


def cuaternion_x_a(d):
    """Rotación que lleva el eje X local de la cápsula a la dirección d."""
    return Vector((1, 0, 0)).rotation_difference(d)


# ---------------------------------------------------------------- escena

def preparar_escena(n_cuadros, distancia=4.6, alto=0.42):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = "CYCLES"
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for dev in prefs.devices:
            dev.use = True
        sc.cycles.device = "GPU"
    except Exception as e:  # sin Metal: CPU
        print("cycles: CPU", e)
    sc.cycles.samples = 12 if PRUEBA else 32
    sc.cycles.use_denoising = True
    sc.cycles.max_bounces = 6
    sc.render.resolution_x = sc.render.resolution_y = RES
    sc.render.resolution_percentage = 100
    sc.render.fps = FPS
    sc.frame_start, sc.frame_end = 1, n_cuadros
    sc.render.image_settings.file_format = "PNG"
    sc.render.image_settings.color_mode = "RGB"
    sc.view_settings.view_transform = "AgX"
    sc.view_settings.look = "AgX - Medium High Contrast"

    mundo = bpy.data.worlds.new("noche")
    mundo.use_nodes = True
    fondo = mundo.node_tree.nodes["Background"]
    fondo.inputs["Color"].default_value = NOCHE
    fondo.inputs["Strength"].default_value = 0.12
    sc.world = mundo

    # Fondo: un plano detrás de la mano, Noche con un halo un poco más claro al centro (profundidad), que recibe la sombra.
    bpy.ops.mesh.primitive_plane_add(size=12, location=(0, 1.1, 0.35), rotation=(math.radians(90), 0, 0))
    plano = bpy.context.active_object
    m = bpy.data.materials.new("fondo")
    m.use_nodes = True
    nt = m.node_tree
    bsdf = nt.nodes["Principled BSDF"]
    bsdf.inputs["Roughness"].default_value = 0.85
    coord = nt.nodes.new("ShaderNodeTexCoord")
    mapeo = nt.nodes.new("ShaderNodeMapping")
    mapeo.inputs["Scale"].default_value = (0.35, 0.35, 0.35)
    grad = nt.nodes.new("ShaderNodeTexGradient")
    grad.gradient_type = "SPHERICAL"
    rampa = nt.nodes.new("ShaderNodeValToRGB")
    rampa.color_ramp.elements[0].color = NOCHE
    rampa.color_ramp.elements[1].position = 0.7
    rampa.color_ramp.elements[1].color = NOCHE_CLARO
    nt.links.new(coord.outputs["Object"], mapeo.inputs["Vector"])
    nt.links.new(mapeo.outputs["Vector"], grad.inputs["Vector"])
    nt.links.new(grad.outputs["Color"], rampa.inputs["Fac"])
    nt.links.new(rampa.outputs["Color"], bsdf.inputs["Base Color"])
    plano.data.materials.append(m)

    # Luces: principal arriba a la izquierda (sombra suave sobre el fondo), contraluz para recortar la mano, relleno bajo.
    def luz(nombre, pos, energia, tam, color=(1, 1, 1)):
        d = bpy.data.lights.new(nombre, "AREA")
        d.energy, d.size, d.color = energia, tam, color
        o = bpy.data.objects.new(nombre, d)
        sc.collection.objects.link(o)
        o.location = pos
        dirr = (Vector((0, 0, 0.45)) - Vector(pos)).normalized()
        o.rotation_euler = dirr.to_track_quat("-Z", "Y").to_euler()
        return o
    luz("principal", (-2.2, -3.0, 2.6), 520, 2.2, (1.0, 0.96, 0.9))
    luz("contraluz", (2.4, 1.6, 2.2), 420, 1.2, (0.75, 0.85, 1.0))
    luz("relleno", (1.6, -3.2, -0.6), 90, 3.0, (0.9, 0.93, 1.0))

    cam_d = bpy.data.cameras.new("camara")
    cam_d.lens = 70
    cam = bpy.data.objects.new("camara", cam_d)
    sc.collection.objects.link(cam)
    cam.location = (0, -distancia, alto)
    cam.rotation_euler = (math.radians(90), 0, 0)
    sc.camera = cam

    # Brillo del naranja (estela e indicadores): composición con un resplandor suave (Blender 5: grupo de nodos).
    ng = bpy.data.node_groups.new("composicion", "CompositorNodeTree")
    ng.interface.new_socket(name="Image", in_out="OUTPUT", socket_type="NodeSocketColor")
    rl = ng.nodes.new("CompositorNodeRLayers")
    salida = ng.nodes.new("NodeGroupOutput")
    glare = ng.nodes.new("CompositorNodeGlare")
    for nombre, valor in (("Type", "Bloom"), ("Quality", "High"), ("Threshold", 1.0), ("Strength", 0.55), ("Size", 6.0)):
        try:
            glare.inputs[nombre].default_value = valor
        except Exception as e:
            print("glare", nombre, e)
    print("GLARE entradas:", [(i.name, getattr(i, "default_value", None)) for i in glare.inputs][:12])
    ng.links.new(rl.outputs["Image"], glare.inputs["Image"])
    ng.links.new(glare.outputs["Image"], salida.inputs["Image"])
    sc.compositing_node_group = ng
    return sc


def material_piel():
    m = bpy.data.materials.new("piel")
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = PIEL
    b.inputs["Roughness"].default_value = 0.42
    for nombre, valor in (("Subsurface Weight", 0.25), ("Subsurface Scale", 0.06), ("Coat Weight", 0.08), ("Sheen Weight", 0.15)):
        if nombre in b.inputs:
            b.inputs[nombre].default_value = valor
    if "Subsurface Radius" in b.inputs:
        b.inputs["Subsurface Radius"].default_value = (1.0, 0.45, 0.3)
    return m


def material_naranja(fuerza=6.0):
    m = bpy.data.materials.new("naranja")
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.remove(nt.nodes["Principled BSDF"])
    em = nt.nodes.new("ShaderNodeEmission")
    em.inputs["Color"].default_value = NARANJA
    em.inputs["Strength"].default_value = fuerza
    nt.links.new(em.outputs["Emission"], nt.nodes["Material Output"].inputs["Surface"])
    return m


class Mano:
    """La mano como una sola metaesfera: cada pieza es un elemento; la pose se escribe en cuadros clave."""

    def __init__(self):
        self.mb = bpy.data.metaballs.new("mano")
        self.mb.resolution = 0.04
        self.mb.render_resolution = 0.012 if not PRUEBA else 0.02
        self.mb.threshold = 0.6
        self.obj = bpy.data.objects.new("mano", self.mb)
        bpy.context.scene.collection.objects.link(self.obj)
        self.obj.data.materials.append(material_piel())
        self.elementos = []
        for tipo, *_ in segmentos(ABIERTA):
            e = self.mb.elements.new(type="CAPSULE" if tipo == "capsula" else "ELLIPSOID")
            e.stiffness = 2.6
            self.elementos.append(e)

    def pose(self, pose, cuadro, ubic=(0, 0, 0), giro_y=0.0, escala=1.0):
        # Un poco de tres cuartos (giro en Z) para que se lea el volumen; giro_y gira la mano en el plano de la imagen.
        rot = rot_y(giro_y) @ rot_z(-16) @ rot_x(-6)
        base = Vector(ubic)
        for e, (tipo, c, d, h, r) in zip(self.elementos, segmentos(pose)):
            if tipo == "capsula":
                e.co = base + rot @ (c * escala)
                e.rotation = cuaternion_x_a(rot @ d)
                # En una metaesfera el radio de influencia es mayor que el visible: se compensa.
                e.radius = r * escala * 1.55
                e.size_x = h * escala
            else:
                e.co = base + rot @ (c * escala)
                e.rotation = rot.to_quaternion()
                e.radius = 1.0 * escala
                e.size_x, e.size_y, e.size_z = d
            for campo in ("co", "rotation", "radius", "size_x", "size_y", "size_z"):
                e.keyframe_insert(data_path=campo, frame=cuadro)


# ---------------------------------------------------------------- indicadores naranjas

def estela(puntos, desde, hasta, apaga, nombre="estela"):
    """Recorrido del gesto: un tubo naranja que crece con la mano y se apaga después."""
    cd = bpy.data.curves.new(nombre, "CURVE")
    cd.dimensions = "3D"
    cd.bevel_depth = 0.028
    cd.bevel_resolution = 6
    cd.use_fill_caps = True
    sp = cd.splines.new("BEZIER")
    sp.bezier_points.add(len(puntos) - 1)
    for bp, p in zip(sp.bezier_points, puntos):
        bp.co = p
        bp.handle_left_type = bp.handle_right_type = "AUTO"
    o = bpy.data.objects.new(nombre, cd)
    bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(material_naranja())
    cd.bevel_factor_start, cd.bevel_factor_end = 0.0, 0.0
    cd.keyframe_insert("bevel_factor_end", frame=desde)
    cd.keyframe_insert("bevel_factor_start", frame=desde)
    cd.bevel_factor_end = 1.0
    cd.keyframe_insert("bevel_factor_end", frame=hasta)
    cd.keyframe_insert("bevel_factor_start", frame=apaga)
    cd.bevel_factor_start = 0.999
    cd.keyframe_insert("bevel_factor_start", frame=apaga + 10)
    # Punta: una esfera naranja que va adelante del trazo.
    return o


def flecha(antes, fin, desde, hasta):
    """Punta de flecha naranja al final del recorrido: dice hacia dónde fue el gesto, también en la imagen fija."""
    d = (Vector(fin) - Vector(antes)).normalized()
    bpy.ops.mesh.primitive_cone_add(vertices=24, radius1=0.075, radius2=0.0, depth=0.15, location=Vector(fin) + d * 0.06)
    o = bpy.context.active_object
    o.name = "flecha"
    o.rotation_mode = "QUATERNION"
    o.rotation_quaternion = Vector((0, 0, 1)).rotation_difference(d)
    bpy.ops.object.shade_smooth()
    o.data.materials.append(material_naranja())
    visible(o, desde, hasta)
    return o


def anillo(centro, radio, desde, hasta, apaga, nombre="anillo"):
    """Cuenta de una pose sostenida: un arco naranja que se completa alrededor de la mano."""
    cd = bpy.data.curves.new(nombre, "CURVE")
    cd.dimensions = "3D"
    cd.bevel_depth = 0.022
    cd.bevel_resolution = 6
    sp = cd.splines.new("BEZIER")
    n = 16
    sp.bezier_points.add(n)
    for i, bp in enumerate(sp.bezier_points):
        a = math.pi / 2 - 2 * math.pi * i / n
        bp.co = (centro[0] + radio * math.cos(a), centro[1], centro[2] + radio * math.sin(a))
        bp.handle_left_type = bp.handle_right_type = "AUTO"
    o = bpy.data.objects.new(nombre, cd)
    bpy.context.scene.collection.objects.link(o)
    o.data.materials.append(material_naranja(5.0))
    cd.bevel_factor_start, cd.bevel_factor_end = 0.0, 0.0
    cd.keyframe_insert("bevel_factor_end", frame=desde)
    cd.bevel_factor_end = 1.0
    cd.keyframe_insert("bevel_factor_end", frame=hasta)
    cd.keyframe_insert("bevel_factor_start", frame=apaga)
    cd.bevel_factor_start = 0.999
    cd.keyframe_insert("bevel_factor_start", frame=apaga + 8)
    # Pista apagada debajo del arco: el recorrido completo, tenue.
    pista = o.copy()
    pista.data = cd.copy()
    pista.data.animation_data_clear()
    pista.data.bevel_factor_start, pista.data.bevel_factor_end = 0.0, 1.0
    pista.data.bevel_depth = 0.008
    pm = material_naranja(0.35)
    pista.data.materials.clear()
    pista.data.materials.append(pm)
    bpy.context.scene.collection.objects.link(pista)
    return o


def visible(o, desde, hasta):
    """Aparece en 'desde' y desaparece en 'hasta' (escala, sin cortes bruscos)."""
    o.scale = (0, 0, 0)
    o.keyframe_insert("scale", frame=max(1, desde - 3))
    o.scale = (1, 1, 1)
    o.keyframe_insert("scale", frame=desde)
    o.keyframe_insert("scale", frame=hasta)
    o.scale = (0, 0, 0)
    o.keyframe_insert("scale", frame=hasta + 3)


def barra(pos, ancho, alto, nombre="barra"):
    bpy.ops.mesh.primitive_cube_add(size=1, location=pos)
    o = bpy.context.active_object
    o.name = nombre
    o.scale = (ancho, 0.04, alto)
    bpy.ops.object.transform_apply(scale=True)
    mod = o.modifiers.new("bisel", "BEVEL")
    mod.width, mod.segments = min(ancho, alto) * 0.45, 4
    o.data.materials.append(material_naranja(4.0))
    return o


def suave(t):
    """Facilidad de entrada y salida (seno), para que el gesto se lea como un movimiento humano."""
    return 0.5 - 0.5 * math.cos(math.pi * max(0.0, min(1.0, t)))


# ---------------------------------------------------------------- los ocho gestos

def clip_armar(mano):
    n = 60
    for f in range(1, n + 1):
        t = (f - 1) / FPS
        sube = suave(t / 0.5)
        abre = suave((t - 0.25) / 0.45)
        pose = mezclar(RELAJADA, ABIERTA, abre)
        mano.pose(pose, f, ubic=(0, 0, -0.35 * (1 - sube)))
    anillo((0.0, -0.45, 0.47), 0.72, 22, 34, 50)
    destello = anillo((0.0, -0.46, 0.47), 0.82, 34, 37, 44, "listo")
    destello.data.bevel_depth = 0.012
    return n


def clip_barrido(mano, eje="x", sentido=1, pose=ABIERTA, n=56):
    x0, x1 = -0.55 * sentido, 0.55 * sentido
    puntos = []
    for f in range(1, n + 1):
        t = (f - 1) / FPS
        a = suave((t - 0.4) / 0.45)
        pos = x0 + (x1 - x0) * a
        ubic = (pos, 0, 0) if eje == "x" else (0, 0, pos * 0.75)
        mano.pose(pose, f, ubic=ubic, escala=0.82)
    # La estela sigue el centro de la palma, un poco delante de la mano.
    for i in range(9):
        a = i / 8
        pos = x0 + (x1 - x0) * a
        puntos.append((pos, -0.35, 0.36) if eje == "x" else (0.0, -0.35, 0.30 + pos * 0.75))
    estela(puntos, int(0.4 * FPS) + 1, int(0.85 * FPS) + 1, int(1.5 * FPS))
    flecha(puntos[-2], puntos[-1], int(0.85 * FPS) + 1, int(1.5 * FPS) + 6)
    return n


def clip_puno(mano):
    n = 72
    for f in range(1, n + 1):
        t = (f - 1) / FPS
        cierra = suave((t - 0.3) / 0.3)
        abre = suave((t - 2.45) / 0.35)
        pose = mezclar(mezclar(ABIERTA, PUNO, cierra), ABIERTA, abre)
        mano.pose(pose, f)
    anillo((0.0, -0.45, 0.40), 0.62, int(0.65 * FPS), int(2.15 * FPS), int(2.45 * FPS))
    return n


def clip_dos(mano):
    n = 60
    for f in range(1, n + 1):
        t = (f - 1) / FPS
        cambia = suave((t - 0.3) / 0.3)
        vuelve = suave((t - 2.0) / 0.3)
        mano.pose(mezclar(mezclar(ABIERTA, DOS, cambia), ABIERTA, vuelve), f)
    anillo((0.0, -0.45, 0.47), 0.70, int(0.65 * FPS), int(1.05 * FPS), int(1.9 * FPS))
    # Símbolo de pausa al completarse.
    for i, x in enumerate((-0.07, 0.07)):
        b = barra((0.62 + x, -0.5, 0.95), 0.07, 0.24, f"pausa{i}")
        visible(b, int(1.08 * FPS), int(1.9 * FPS))
    return n


def clip_pulgar(mano):
    n = 76
    for f in range(1, n + 1):
        t = (f - 1) / FPS
        # Arriba de 0,2 a 1,4 s; gira y queda abajo de 1,8 a 3 s.
        giro = 90 - 180 * suave((t - 1.45) / 0.4)
        mano.pose(PULGAR_AFUERA, f, ubic=(-0.05, 0, 0.42), giro_y=giro, escala=0.95)
    # Barras de volumen: suben de a una con el pulgar arriba y bajan con el pulgar abajo.
    for i in range(4):
        b = barra((0.55 + i * 0.13, -0.5, -0.05 + i * 0.06), 0.08, 0.14 + i * 0.12, f"vol{i}")
        b.location.z = -0.25 + (0.14 + i * 0.12) / 2
        aparece = int((0.45 + 0.25 * i) * FPS)
        se_va = int((2.75 - 0.25 * i) * FPS)
        visible(b, aparece, se_va)
    return n


# ---------------------------------------------------------------- v2 (spec 13.7)

def material_plano(color, fuerza=0.0):
    m = bpy.data.materials.new("plano")
    m.use_nodes = True
    b = m.node_tree.nodes["Principled BSDF"]
    b.inputs["Base Color"].default_value = color
    b.inputs["Roughness"].default_value = 0.6
    if fuerza and "Emission Color" in b.inputs:
        b.inputs["Emission Color"].default_value = color
        b.inputs["Emission Strength"].default_value = fuerza
    return m


def ventana(pos, ancho=0.62, alto=0.42, nombre="ventana"):
    """Una ventana de escritorio, plana y detrás de la mano: cuerpo azulado, barra de título naranja y tres renglones.
    Devuelve las piezas con su desplazamiento respecto del centro (se mueven juntas con mover_ventana)."""
    piezas = []

    def caja(dx, dz, w, h, prof, mat, n):
        bpy.ops.mesh.primitive_cube_add(size=1, location=(pos[0] + dx, pos[1] - prof, pos[2] + dz))
        o = bpy.context.active_object
        o.name = n
        o.scale = (w, 0.02, h)
        # Escala 1 (visible() la anima de 0 a 1), sin aplicar la posición: transform_apply la aplica por defecto y la
        # pieza quedaba corrida el doble al moverla.
        bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
        o.data.materials.append(mat)
        piezas.append((o, (dx, -prof, dz)))
        return o

    caja(0, 0, ancho, alto, 0.0, material_plano(hexa("2B3D5C"), 0.6), nombre)
    # Pegadas al cuerpo (6 mm delante): más adelante, la luz de arriba les pone sombra encima y la barra parece flotar.
    caja(0, alto / 2 - 0.035, ancho, 0.07, 0.006, material_naranja(2.5), f"{nombre}_titulo")
    gris = material_plano(hexa("7D8FB0"), 0.5)
    for i in range(3):
        w = ancho * 0.6 - i * 0.08
        caja(-ancho / 2 + 0.06 + w / 2, alto * 0.18 - i * 0.09, w, 0.025, 0.006, gris, f"{nombre}_linea{i}")
    return piezas


def mover_ventana(piezas, pos, f):
    for o, (dx, dy, dz) in piezas:
        o.location = (pos[0] + dx, pos[1] + dy, pos[2] + dz)
        o.keyframe_insert("location", frame=f)


def visible_ventana(piezas, desde, hasta):
    for o, _ in piezas:
        visible(o, desde, hasta)


def pantalla(ancho=2.1, alto=1.32, centro=(0, 0.55, 0.32)):
    """El contorno de la pantalla, tenue: así se entiende "media pantalla" y "arriba"."""
    m = material_naranja(0.5)
    for x, z, w, h in ((0, alto / 2, ancho, 0.012), (0, -alto / 2, ancho, 0.012), (-ancho / 2, 0, 0.012, alto), (ancho / 2, 0, 0.012, alto)):
        bpy.ops.mesh.primitive_cube_add(size=1, location=(centro[0] + x, centro[1], centro[2] + z))
        o = bpy.context.active_object
        o.scale = (w, 0.01, h)
        o.data.materials.append(m)


def clip_pinza(mano):
    """Pinza sobre la barra de título, agarra (un destello), mueve la ventana y al abrir la mano la suelta."""
    n = 76
    v = ventana((0.0, 0.45, 0.0), 0.95, 0.62)
    for f in range(1, n + 1):
        t = (f - 1) / FPS
        cierra = suave((t - 0.25) / 0.3)
        abre = suave((t - 2.3) / 0.3)
        pose = mezclar(mezclar(ABIERTA, PINZA, cierra), ABIERTA, abre)
        mueve = suave((t - 0.95) / 1.1)
        x = -0.42 + 0.84 * mueve
        sube = 0.12 * suave((t - 2.5) / 0.4)
        mano.pose(pose, f, ubic=(x, 0, -0.42 - sube), escala=0.78)
        # La pinza toma la ventana por la barra de título, cerca de su esquina izquierda.
        mover_ventana(v, (x + 0.33, 0.45, -0.05), f)
    destello = anillo((-0.56, -0.45, -0.06), 0.14, int(0.6 * FPS), int(0.9 * FPS), int(1.0 * FPS), "agarra")
    destello.data.bevel_depth = 0.016
    return n


def clip_borde(mano):
    """Pinza hacia el borde izquierdo de la pantalla; al soltar, la ventana pasa a ocupar la mitad izquierda."""
    n = 84
    pantalla()
    chica = ventana((0.2, 0.45, 0.2), 0.56, 0.38)
    mitad = ventana((-0.525, 0.5, 0.32), 1.03, 1.3, "mitad")
    suelta = int(1.95 * FPS)
    for f in range(1, n + 1):
        t = (f - 1) / FPS
        cierra = suave((t - 0.2) / 0.3)
        abre = suave((t - 1.85) / 0.25)
        pose = mezclar(mezclar(ABIERTA, PINZA, cierra), ABIERTA, abre)
        mueve = suave((t - 0.65) / 1.0)
        x = 0.1 - 0.82 * mueve
        mano.pose(pose, f, ubic=(x, 0, -0.32), escala=0.72)
        mover_ventana(chica, (x + 0.1, 0.45, 0.2), f)
    # Al soltar, la ventana chica se va y aparece la de media pantalla.
    visible_ventana(chica, 1, suelta)
    visible_ventana(mitad, suelta + 2, n + 10)
    franja = barra((-1.0, 0.5, 0.32), 0.06, 1.2, "franja")
    visible(franja, int(1.4 * FPS), int(2.1 * FPS))
    return n


def clip_desplazar(mano):
    """Dos dedos hacia abajo: el contenido de la ventana baja."""
    n = 60
    v = ventana((0.5, 0.45, 0.35), 0.62, 0.8)
    for f in range(1, n + 1):
        t = (f - 1) / FPS
        a = suave((t - 0.4) / 0.45)
        mano.pose(DOS, f, ubic=(-0.3, 0, 0.35 - 0.6 * a), escala=0.75)
    for o, (dx, dy, dz) in v:
        if "_linea" in o.name:
            o.location = (0.5 + dx, 0.45 + dy, 0.35 + dz)
            o.keyframe_insert("location", frame=int(0.4 * FPS) + 1)
            o.location.z -= 0.24
            o.keyframe_insert("location", frame=int(0.85 * FPS) + 1)
    puntos = [(-0.3, -0.35, 0.62 - 0.6 * i / 8) for i in range(9)]
    estela(puntos, int(0.4 * FPS) + 1, int(0.85 * FPS) + 1, int(1.6 * FPS))
    flecha(puntos[-2], puntos[-1], int(0.85 * FPS) + 1, int(1.6 * FPS) + 6)
    return n


def cifra(texto, pos, desde, hasta):
    bpy.ops.object.text_add(location=pos, rotation=(math.radians(90), 0, 0))
    o = bpy.context.active_object
    o.data.body = texto
    o.data.size = 0.34
    o.data.align_x = "CENTER"
    o.data.extrude = 0.01
    o.data.materials.append(material_naranja(4.0))
    visible(o, desde, hasta)
    return o


def clip_contar(mano):
    """Uno, tres y cuatro dedos sostenidos: cada cuenta completa su anillo y muestra el número."""
    n = 96
    for f in range(1, n + 1):
        t = (f - 1) / FPS
        p = RELAJADA
        for desde, pose in ((0.15, UNO), (1.35, TRES), (2.55, CUATRO)):
            p = mezclar(p, pose, suave((t - desde) / 0.25))
        mano.pose(p, f, ubic=(-0.12, 0, 0), escala=0.9)
    for i, (num, desde) in enumerate((("1", 0.45), ("3", 1.65), ("4", 2.85))):
        a = anillo((-0.12, -0.45, 0.47), 0.62, int(desde * FPS), int((desde + 0.6) * FPS), int((desde + 0.85) * FPS), f"cuenta{i}")
        a.data.bevel_depth = 0.02
        cifra(num, (0.62, -0.5, 0.75), int((desde + 0.6) * FPS), int((desde + 1.05) * FPS))
    return n


CLIPS = {
    "armar": clip_armar,
    "barrido": lambda m: clip_barrido(m, "x", 1),
    "arriba": lambda m: clip_barrido(m, "z", 1),
    "abajo": lambda m: clip_barrido(m, "z", -1),
    "puno": clip_puno,
    "dos": clip_dos,
    "dos_barrido": lambda m: clip_barrido(m, "x", 1, DOS),
    "pulgar": clip_pulgar,
    "pinza": clip_pinza,
    "borde": clip_borde,
    "desplazar": clip_desplazar,
    "contar": clip_contar,
}


DISTANCIA = {"barrido": 5.6, "arriba": 5.6, "abajo": 5.6, "dos_barrido": 5.6, "pulgar": 5.0, "pinza": 5.2, "borde": 6.2,
             "desplazar": 5.4, "contar": 4.8}


def hacer(nombre):
    preparar_escena(10, DISTANCIA.get(nombre, 4.6))
    mano = Mano()
    n = CLIPS[nombre](mano)
    sc = bpy.context.scene
    sc.frame_end = n
    carpeta = os.path.join(SALIDA, nombre)
    os.makedirs(carpeta, exist_ok=True)
    sc.render.filepath = os.path.join(carpeta, "")
    if PRUEBA:
        for f in sorted({1, n // 3, n // 2, (2 * n) // 3, n}):
            sc.frame_set(f)
            sc.render.filepath = os.path.join(carpeta, f"prueba_{f:03d}.png")
            bpy.ops.render.render(write_still=True)
    else:
        bpy.ops.render.render(animation=True)


for nombre in (CLIPS if CLIP == "todos" else CLIP.split(",")):
    hacer(nombre)
