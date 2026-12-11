"""nexos-mcp-puente <socket> <servidor>: un servidor MCP de stdio que corre afuera de la jaula (jaula.ts, puente-mcp.ts).

El motor (Claude o Codex) corre encerrado y lanza este programa como si fuera el servidor MCP. El programa se conecta al
socket del turno que abrió el panel, dice qué servidor quiere ("nexos", "eco" o un conector) y desde ahí pasa los bytes
tal cual en los dos sentidos. El panel lanza el servidor de verdad afuera, solo si es uno de los de ese turno.
"""
import json
import os
import socket
import sys
import threading


def main():
    if len(sys.argv) != 3:
        print("uso: nexos-mcp-puente <socket> <servidor>", file=sys.stderr)
        return 2
    ruta, servidor = sys.argv[1], sys.argv[2]
    s = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    try:
        s.connect(ruta)
    except OSError as e:
        print(f"nexos-mcp-puente: el panel no abrió el puente de este turno ({e})", file=sys.stderr)
        return 1
    s.sendall((json.dumps({"servidor": servidor}) + "\n").encode())

    def al_panel():
        entrada = sys.stdin.buffer.raw
        try:
            while True:
                d = os.read(entrada.fileno(), 65536)
                if not d:
                    break
                s.sendall(d)
        except OSError:
            pass
        try:
            s.shutdown(socket.SHUT_WR)
        except OSError:
            pass

    threading.Thread(target=al_panel, daemon=True).start()
    salida = sys.stdout.buffer.raw
    try:
        while True:
            d = s.recv(65536)
            if not d:
                break
            vista = memoryview(d)
            while vista:
                n = os.write(salida.fileno(), vista)
                vista = vista[n:]
    except OSError:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
