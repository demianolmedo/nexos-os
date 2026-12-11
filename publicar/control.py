#!/usr/bin/env python3
"""control: falla si en una carpeta a publicar hay claves o datos personales (docs/ecosistema-memoria-comun-spec.md, 10d).

Corre sobre la carpeta EXPORTADA, no sobre el repo privado. Código de salida 0 = limpio; 1 = hallazgos (dice archivo y
línea de cada uno); 2 = uso.

  python3 publicar/control.py <carpeta> [--lista-personal <archivo>] [--sin-gitleaks] [--sin-historia]

1. Claves: gitleaks sobre la carpeta (si está instalado; si no, falla salvo --sin-gitleaks).
2. Patrones genéricos (viven en el repo público): IPs de Tailscale (100.64.0.0/10) y de redes de casa (192.168.x.x),
   rutas /Users/…, C:\\Users\\… y /home/<nombre> distinto del de ejemplo, llaves ssh, correos, "TG" con 4 o 5 dígitos,
   initialPassword y hashedPassword, UUID de partición, claves y direcciones de Tailscale, llaves autorizadas con
   contenido, y openssh o tailscale prendidos.
3. Lista personal (vive SOLO en el repo privado, porque la lista misma es el dato): una palabra o frase por línea.
4. Excepciones escritas (publicar/excepciones.txt, en el público): "patrón  # motivo"; cada una con su motivo. Acotada a un
   archivo: "en <archivo>: patrón  # motivo" (vale solo en ese archivo, nombrado por el final de su ruta). Sin
   publicar/excepciones.txt en la carpeta (el flake que lleva la ISO), las de este repo; --excepciones elige otro archivo.
5. Sin historia: si la carpeta es un repo git, tiene un solo commit (o los posteriores a la exportación).
"""
import argparse
import os
import re
import shutil
import subprocess
import sys

TEXTO = {".nix", ".ts", ".js", ".py", ".sh", ".md", ".json", ".toml", ".css", ".html", ".txt", ".conf", ".yml", ".yaml",
         ".ps1", ".rc", ".desktop", ".svg", ".service", ".cfg", ".ini", ""}
PATRONES = [
    ("IP de Tailscale", re.compile(r"\b100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}\b")),
    ("IP de red de casa", re.compile(r"\b192\.168\.\d{1,3}\.\d{1,3}\b")),
    ("ruta de una Mac", re.compile(r"/Users/[A-Za-z0-9._-]+")),
    ("ruta de Windows", re.compile(r"[A-Za-z]:\\\\?Users\\\\?[A-Za-z0-9._-]+", re.I)),
    ("carpeta de un usuario", re.compile(r"/home/(?!usuario\b|<usuario>|\$|\{|@USUARIO@)[a-z_][a-z0-9_-]*")),
    ("llave ssh", re.compile(r"\bssh-(ed25519|rsa|dss)\s+AAAA[0-9A-Za-z+/=]{20,}")),
    ("correo", re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")),
    ("referencia a Telegram", re.compile(r"\bTG\s?\d{4,5}\b")),
    ("contraseña fija", re.compile(r"\b(initialPassword|hashedPassword|initialHashedPassword)\b")),
    ("UUID de partición", re.compile(r"\b[0-9A-F]{4}-[0-9A-F]{4}\b|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b")),
    ("clave de Tailscale", re.compile(r"tskey-[A-Za-z0-9-]+")),
    ("dirección de Tailscale", re.compile(r"\b[a-z0-9-]+\.ts\.net\b")),
    ("llaves autorizadas con contenido", re.compile(r"authorizedKeys\.keys\s*=\s*\[\s*\"")),
    ("openssh prendido", re.compile(r"services\.openssh\s*=\s*\{[^}]*enable\s*=\s*true|services\.openssh\.enable\s*=\s*true")),
    ("tailscale prendido", re.compile(r"services\.tailscale\s*=\s*\{[^}]*enable\s*=\s*true|services\.tailscale\.enable\s*=\s*true")),
]


def leer_excepciones(carpeta, ruta=None):
    """[(archivo o None, patrón)]: las excepciones de la carpeta (o las de este repo, o las de `ruta`)."""
    exc = []
    if not ruta:
        ruta = os.path.join(carpeta, "publicar", "excepciones.txt")
        if not os.path.exists(ruta):
            ruta = os.path.join(os.path.dirname(os.path.abspath(__file__)), "excepciones.txt")
    if os.path.exists(ruta):
        for l in open(ruta, encoding="utf-8"):
            l = l.rstrip("\n")
            if not l.strip() or l.lstrip().startswith("#"):
                continue
            patron, _, motivo = l.partition("  #")
            if not motivo.strip():
                print(f"excepción sin motivo (no vale): {l}", file=sys.stderr)
                continue
            m = re.match(r"en (\S+): (.+)$", patron.strip())
            exc.append((m.group(1), re.compile(m.group(2))) if m else (None, re.compile(patron.strip())))
    return exc


def vale(exc, rel):
    """Las excepciones que valen en ese archivo: las generales y las acotadas a él."""
    return [e for archivo, e in exc if archivo is None or rel == archivo or rel.endswith("/" + archivo)]


def leer_lista(ruta):
    if not ruta:
        return []
    return [l.strip() for l in open(ruta, encoding="utf-8") if l.strip() and not l.startswith("#")]


def archivos(carpeta):
    """Los archivos de texto a revisar. Un enlace (también roto) no se abre: se revisa adónde apunta (B3 de la auditoría
    final: un enlace roto tumbaba el control con FileNotFoundError en vez de dar hallazgos)."""
    for base, dirs, fs in os.walk(carpeta):
        dirs[:] = [d for d in dirs if d not in (".git", "node_modules", "result")]
        for f in fs + [d for d in dirs if os.path.islink(os.path.join(base, d))]:
            ruta = os.path.join(base, f)
            if os.path.islink(ruta):
                yield ruta
            elif os.path.splitext(f)[1].lower() in TEXTO and os.path.isfile(ruta) and os.path.getsize(ruta) < 2_000_000:
                yield ruta


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("carpeta")
    ap.add_argument("--lista-personal", default=os.environ.get("NEXOS_LISTA_PERSONAL", ""))
    ap.add_argument("--sin-gitleaks", action="store_true")
    ap.add_argument("--sin-historia", action="store_true")
    ap.add_argument("--excepciones", default="")
    a = ap.parse_args()
    carpeta = os.path.abspath(a.carpeta)
    if not os.path.isdir(carpeta):
        print("no existe la carpeta", file=sys.stderr)
        return 2
    todas = leer_excepciones(carpeta, a.excepciones)
    personal = [(p, re.compile(re.escape(p), re.I)) for p in leer_lista(a.lista_personal)]
    hallazgos = []

    for ruta in archivos(carpeta):
        rel = os.path.relpath(ruta, carpeta)
        if rel in (os.path.join("publicar", "excepciones.txt"), os.path.join("publicar", "control.py"), os.path.join("publicar", "test_control.py")):  # los patrones y su prueba
            continue
        try:
            lineas = [f"enlace -> {os.readlink(ruta)}"] if os.path.islink(ruta) else open(ruta, encoding="utf-8").read().splitlines()
        except (UnicodeDecodeError, OSError):
            continue
        excepciones = vale(todas, rel)
        for i, linea in enumerate(lineas, 1):
            for nombre, rx in PATRONES:
                for m in rx.finditer(linea):
                    if not any(e.search(m.group(0)) or e.search(linea) for e in excepciones):
                        hallazgos.append((rel, i, nombre, m.group(0)[:60]))
            for p, rx in personal:
                if rx.search(linea) and not any(e.search(linea) for e in excepciones):
                    hallazgos.append((rel, i, "dato personal", "(de la lista privada)"))

    if not a.sin_gitleaks:
        if not shutil.which("gitleaks"):
            hallazgos.append(("-", 0, "gitleaks", "no está instalado"))
        else:
            r = subprocess.run(["gitleaks", "detect", "--no-git", "--no-banner", "--source", carpeta, "--redact"], capture_output=True, text=True)
            if r.returncode != 0:
                hallazgos.append(("-", 0, "gitleaks", (r.stdout + r.stderr).strip().splitlines()[-1][:120] if (r.stdout + r.stderr).strip() else "hallazgos"))

    if not a.sin_historia and os.path.isdir(os.path.join(carpeta, ".git")):
        r = subprocess.run(["git", "-C", carpeta, "rev-list", "--count", "HEAD"], capture_output=True, text=True)
        if r.returncode == 0 and int(r.stdout.strip() or 0) > 1:
            marca = subprocess.run(["git", "-C", carpeta, "rev-list", "--max-parents=0", "HEAD"], capture_output=True, text=True).stdout.split()
            if len(marca) != 1:
                hallazgos.append((".git", 0, "historia", "hay más de una raíz de historia"))

    for rel, i, nombre, muestra in hallazgos:
        print(f"{rel}:{i}: {nombre}: {muestra}")
    print(f"\n{len(hallazgos)} hallazgo(s)" if hallazgos else "limpio: 0 hallazgos")
    return 1 if hallazgos else 0


if __name__ == "__main__":
    sys.exit(main())
