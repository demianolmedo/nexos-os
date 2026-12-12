"""nexos-red-local <carpeta> <puerto>[,<puerto>...] -- <programa> [args...]: la red "local" de un conector (capacidades.ts).

El conector corre en bubblewrap sin red (--unshare-net): adentro solo existe 127.0.0.1 propio. Para que alcance los puertos
que declara su entrada del catálogo (por ejemplo, el del complemento de Blender), el puente abre afuera un socket por puerto
(<carpeta>/<puerto>.sock) que lleva al puerto de verdad. Esto escucha adentro en 127.0.0.1:<puerto>, pasa cada conexión a ese
socket y después se convierte en el programa. Nada más de la red llega: ni internet, ni la red de la casa, ni otros puertos.

El relevo corre en un proceso hijo; muere con el conector (bubblewrap con --unshare-pid y --die-with-parent).
"""
import os
import socket
import sys
import threading
import time


def pasar(a, b):
    """De a hacia b hasta que a termina; entonces cierra solo la escritura de b (la respuesta todavía puede volver)."""
    try:
        while True:
            d = a.recv(65536)
            if not d:
                break
            b.sendall(d)
    except OSError:
        pass
    finally:
        try:
            b.shutdown(socket.SHUT_WR)
        except OSError:
            pass


def atender(cliente, ruta):
    try:
        afuera = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        afuera.connect(ruta)
    except OSError:
        cliente.close()
        return

    def ambos():
        idas = [threading.Thread(target=pasar, args=(cliente, afuera), daemon=True),
                threading.Thread(target=pasar, args=(afuera, cliente), daemon=True)]
        for h in idas:
            h.start()
        for h in idas:
            h.join()
        cliente.close()
        afuera.close()
    threading.Thread(target=ambos, daemon=True).start()


def servir(escucha, ruta):
    while True:
        cliente, _ = escucha.accept()
        atender(cliente, ruta)


def main(argv):
    if len(argv) < 5 or "--" not in argv:
        sys.stderr.write(__doc__)
        return 2
    corte = argv.index("--")
    carpeta, lista, programa = argv[1], argv[2], argv[corte + 1:]
    if not programa:
        sys.stderr.write(__doc__)
        return 2
    puertos = [int(p) for p in lista.split(",") if p.strip().isdigit() and 0 < int(p) < 65536]
    escuchas = []
    for p in puertos:
        s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        s.bind(("127.0.0.1", p))
        s.listen(16)
        escuchas.append((s, os.path.join(carpeta, f"{p}.sock")))
    # Antes de lanzar el programa ya escucha: el conector puede conectarse apenas arranca.
    padre = os.getpid()
    if escuchas and os.fork() == 0:
        # El relevo no toca la entrada ni la salida del conector (son el canal MCP con el puente).
        nulo = os.open(os.devnull, os.O_RDWR)
        os.dup2(nulo, 0)
        os.dup2(nulo, 1)
        for par in escuchas:
            threading.Thread(target=servir, args=par, daemon=True).start()
        # Termina con el programa (en bubblewrap, el espacio de procesos ya lo termina; sin él, esto).
        while os.getppid() == padre:
            time.sleep(0.5)
        os._exit(0)
    for s, _ in escuchas:
        s.close()
    os.execvp(programa[0], programa)


if __name__ == "__main__":
    sys.exit(main(sys.argv))
