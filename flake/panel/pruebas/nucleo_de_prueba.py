"""Para la prueba de punta a punta de C3 en la Mac (punta-a-punta-c3.ts): arranca el núcleo real, de una copia sacada de
git, con una raíz temporal en modo NexOS (verificación por la isla), la llave del dueño de prueba y el servicio en este
proceso. No es parte de la imagen: lo usa solo esa prueba.
  python3 nucleo_de_prueba.py <carpeta nucleo> <raíz nueva> <llave> [seguir]
Con "seguir", la raíz ya existe (el núcleo vuelve después de apagarse): solo arranca el servicio."""
import json, os, shutil, sys

nucleo, raiz, llave = sys.argv[1], sys.argv[2], sys.argv[3]
sys.path.insert(0, nucleo)
os.environ["ECO_RAIZ"] = raiz
from eco_kit.comun import config            # noqa: E402
from eco_kit.servicio import servidor, llave_dueno   # noqa: E402

if sys.argv[4:5] == ["seguir"]:
    print("NUCLEO LISTO", flush=True)
    servidor.Servidor(raiz, prueba=True).arrancar()
    sys.exit(0)
ej = json.load(open(os.path.join(nucleo, "config.ejemplo.json")))
cfg = config.Cfg(ej, raiz)
for sub in ("cerebro/personas", "credenciales", "registro", "auditoria", "perfiles", "kit", "credenciales/canales", "compartido", "panel"):
    os.makedirs(cfg.r(*sub.split("/")), exist_ok=True)
with open(cfg.r("config.json"), "w") as f:
    json.dump(ej, f)
for n in cfg.nombres():
    os.makedirs(cfg.carpeta_agente(n), exist_ok=True)
    os.makedirs(cfg.memoria(n), exist_ok=True)
    for pl in ("MEMORY.md", "handoff_latest.md"):
        shutil.copy(os.path.join(nucleo, "plantillas", "memoria", pl), cfg.memoria(n))
shutil.copy(os.path.join(nucleo, "plantillas", "memoria", "estado_vigente.md"), cfg.r("cerebro"))
llave_dueno.guardar_huella(cfg, llave_dueno.huella_de(llave))
ruta = cfg.r("credenciales", "llave-dueno")
with open(ruta, "w") as f:
    f.write(llave + "\n")
os.chmod(ruta, 0o600)
print("NUCLEO LISTO", flush=True)
servidor.Servidor(raiz, prueba=True).arrancar()
