"""nexos-pty: corre un programa en una seudoterminal (PTY) ancha y pasa su salida a stdout; lo que llega por stdin va a la
PTY. Lo usa el panel para el inicio de sesión de los motores sin abrir una terminal (M3): `claude auth login` y
`codex login --device-auth` piden una terminal de verdad para mostrar el enlace y leer el código.

  nexos-pty <programa> [args...]

La PTY tiene 1000 columnas (un enlace largo no se corta en dos renglones). Si se cierra stdin o llega SIGTERM, el programa
recibe SIGTERM (y SIGKILL a los 3 s). Sale con el código del programa.
"""
import fcntl
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


def main():
    args = sys.argv[1:]
    if not args:
        sys.stderr.write("uso: nexos-pty <programa> [args...]\n")
        return 2
    pid, fd = pty.fork()
    if pid == 0:
        try:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", 50, 1000, 0, 0))
        except OSError:
            pass
        try:
            os.execvp(args[0], args)
        except OSError as e:
            sys.stderr.write(f"nexos-pty: {args[0]}: {e.strerror}\n")
        os._exit(127)

    def terminar(*_):
        try:
            os.killpg(pid, signal.SIGTERM)
        except OSError:
            pass
        fin = time.time() + 3
        while time.time() < fin:
            try:
                if os.waitpid(pid, os.WNOHANG)[0]:
                    os._exit(143)
            except ChildProcessError:
                os._exit(143)
            time.sleep(0.1)
        try:
            os.killpg(pid, signal.SIGKILL)
        except OSError:
            pass
        os._exit(143)

    signal.signal(signal.SIGTERM, terminar)
    signal.signal(signal.SIGHUP, terminar)
    entrada = sys.stdin.fileno()
    salida = sys.stdout.buffer
    abiertos = [fd, entrada]
    while True:
        try:
            listos, _, _ = select.select(abiertos, [], [], 0.5)
        except InterruptedError:
            continue
        if fd in listos:
            try:
                datos = os.read(fd, 65536)
            except OSError:
                datos = b""
            if not datos:
                break
            salida.write(datos)
            salida.flush()
        if entrada in listos:
            datos = os.read(entrada, 4096)
            if not datos:
                terminar()
            os.write(fd, datos)
    _, estado = os.waitpid(pid, 0)
    if os.WIFSIGNALED(estado):
        return 128 + os.WTERMSIG(estado)
    return os.WEXITSTATUS(estado)


if __name__ == "__main__":
    sys.exit(main())
