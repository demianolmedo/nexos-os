"""nexos-vnc: escritorio de la VM por VNC, solo en el localhost de la VM y con contraseña.

La contraseña se crea una vez, al azar, en ~/.local/share/nexos/vnc/ (archivos 600; Deshacer no toca esa carpeta):
  clave.txt  la contraseña en texto, para pasársela a quien vaya a entrar
  clave.vnc  la misma, en el formato de x11vnc
noVNC (otro servicio) la pide en el navegador.
"""
import os
import secrets
import string
import subprocess
import sys

os.environ["PATH"] = "/run/current-system/sw/bin:" + os.environ.get("PATH", "")
DIR = os.path.expanduser("~/.local/share/nexos/vnc")
TXT = os.path.join(DIR, "clave.txt")
VNC = os.path.join(DIR, "clave.vnc")

os.makedirs(DIR, mode=0o700, exist_ok=True)
os.chmod(DIR, 0o700)
if not (os.path.exists(TXT) and os.path.exists(VNC)):
    # VNC usa solo los primeros 8 caracteres de la contraseña.
    clave = "".join(secrets.choice(string.ascii_letters + string.digits) for _ in range(8))
    fd = os.open(TXT, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as f:
        f.write(clave + "\n")
    subprocess.run(["x11vnc", "-storepasswd", clave, VNC], check=True, capture_output=True)
for f in (TXT, VNC):
    os.chmod(f, 0o600)

os.execvp("x11vnc", ["x11vnc", "-display", ":0", "-auth", os.path.expanduser("~/.Xauthority"), "-localhost",
                     "-rfbport", "5900", "-rfbauth", VNC, "-forever", "-shared", "-quiet"] + sys.argv[1:])
