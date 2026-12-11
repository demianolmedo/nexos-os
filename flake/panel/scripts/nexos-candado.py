"""nexos-candado <programa> [args...]: prende Landlock y lanza el programa (la jaula de los motores, jaula.ts).

Corre adentro de bubblewrap, como primer proceso del motor. bubblewrap comparte la red con el sistema (los motores de la
nube la necesitan), y con la red vienen los sockets abstractos de Linux: el de X11 (@/tmp/.X11-unix/X0) y el de la sesión
de XFCE (ICE). Landlock (núcleo 6.12 o más nuevo, ABI 6) los corta: un proceso de la jaula no se conecta a un socket
abstracto de afuera ni le manda señales a un proceso de afuera. No toca archivos ni red (eso lo hace bubblewrap).

Si el núcleo no tiene Landlock con esos alcances, avisa por la salida de error y lanza igual: lo demás de la jaula vale
(X11 pide su cookie, que adentro no está).
"""
import ctypes
import os
import sys

SYS_CREAR = 444       # landlock_create_ruleset (x86_64 y aarch64)
SYS_RESTRINGIR = 446  # landlock_restrict_self
VERSION = 1           # LANDLOCK_CREATE_RULESET_VERSION
ABSTRACTOS = 1        # LANDLOCK_SCOPE_ABSTRACT_UNIX_SOCKET (ABI 6)
SENALES = 2           # LANDLOCK_SCOPE_SIGNAL (ABI 6)
SIN_NUEVOS_PRIVILEGIOS = 38  # PR_SET_NO_NEW_PRIVS


class Reglas(ctypes.Structure):
    _fields_ = [("archivos", ctypes.c_uint64), ("red", ctypes.c_uint64), ("alcance", ctypes.c_uint64)]


def candado():
    """True si quedó prendido; si no, el motivo."""
    libc = ctypes.CDLL(None, use_errno=True)
    libc.syscall.restype = ctypes.c_long
    abi = libc.syscall(SYS_CREAR, None, ctypes.c_size_t(0), ctypes.c_uint32(VERSION))
    if abi < 6:
        return f"el núcleo no tiene Landlock ABI 6 (tiene {abi})"
    reglas = Reglas(0, 0, ABSTRACTOS | SENALES)
    fd = libc.syscall(SYS_CREAR, ctypes.byref(reglas), ctypes.c_size_t(ctypes.sizeof(reglas)), ctypes.c_uint32(0))
    if fd < 0:
        return f"no se pudo crear la regla (errno {ctypes.get_errno()})"
    libc.prctl(SIN_NUEVOS_PRIVILEGIOS, 1, 0, 0, 0)
    if libc.syscall(SYS_RESTRINGIR, ctypes.c_int(fd), ctypes.c_uint32(0)) != 0:
        return f"no se pudo prender (errno {ctypes.get_errno()})"
    os.close(fd)
    return True


def main():
    if len(sys.argv) < 2:
        print("uso: nexos-candado <programa> [args...]", file=sys.stderr)
        return 2
    r = candado()
    if r is not True:
        print(f"nexos-candado: {r}; la jaula sigue sin el corte de sockets abstractos", file=sys.stderr)
    os.execvp(sys.argv[1], sys.argv[1:])


if __name__ == "__main__":
    sys.exit(main())
