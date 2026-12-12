# El flake del sistema es del administrador (auditoría del 9-dic, C2)

`nexos-apply` corre con root y sin clave, porque lo usa el panel. Antes construía desde el flake que estaba en la casa de la persona y era suyo: cualquier programa que corriera como ella editaba un `.nix`, pedía "instala una app" y se volvía root.

## Cómo queda

- **El flake vive en `/etc/nexos/flake`**, de root:root:
  - carpetas en 755, archivos en 644, y lo ejecutable sigue siendo ejecutable;
  - es un repo de git en la rama main, y cada cambio deja un commit;
  - en una instalación nueva lo escribe el instalador gráfico.
- **`nexos-flake-sistema`** corre con root en cada arranque y en cada activación:
  - si falta la carpeta, la arma con el código fuente de la generación aplicada (`nexos.flakeFuente`, que pone `flake.nix`);
  - deja todo de root y sin escritura para nadie más, `.git` incluido.
- **`nexos-apply` no construye nada** si algo del flake, de sus carpetas de arriba o de `.git` no es solo de root, o si hay un enlace que sale del flake. En `git` usa `core.hooksPath=/dev/null`.
- **Lo que pide la persona entra solo como datos:**
  - `instalar` y `quitar` escriben `apps.json`, con nombres de paquetes válidos que existen en nixpkgs;
  - `volver` acepta solo una generación que exista y `/.snapshots/nexos/<id>/apps.json`, de root.

## El camino de desarrollo (equipo de prueba)

`nexos-apply traer <archivo.bundle> <rama>`:
- acepta solo una punta firmada (ssh, `git verify-commit`) por una llave de `nexos.flakeFirmantes`, escritas en `/etc/nexos/firmantes`;
- de fábrica la lista está vacía, así que `traer` está apagado;
- se conservan las apps de este equipo;
- si `nixos-rebuild` falla, el flake vuelve al commit anterior.

En la máquina de desarrollo:

```sh
python3 publicar/flake-firmado.py --llave <llave privada ssh> --salida flake.bundle   # árbol de flake/ de HEAD, firmado
scp flake.bundle equipo: && ssh equipo sudo nexos-apply traer flake.bundle sistema
```

El equipo de prueba firma con la misma llave que ya entra por SSH.

## Migración del equipo de prueba (con el turno de aplicar)

1. Se aplica esta rama una última vez desde `~/nexos/flake`, con el `sudo nexos-apply aplicar` de la generación actual.
2. En la generación nueva, `nexos-flake-sistema` arma `/etc/nexos/flake` con el código de esa generación: es lo mismo que se acaba de aplicar, `apps.json` incluido. `nexos.flakeDir` pasa a `/etc/nexos/flake`.
3. De ahí en adelante, los cambios llegan con `traer`. `~/nexos/flake` queda como copia de trabajo y root ya no lo usa.

Volver a una generación anterior a esta rama vuelve a abrir C2 en esa generación, porque su `nexos-apply` construye desde la casa.

## Pruebas

- **Sin root:** `python3 -m unittest discover -s flake/panel/pruebas -p 'test_flake_sistema.py'`, también en `checks.aislamiento-pruebas`. Cubre el dueño y los permisos del flake, `apps.json`, `volver` y `traer` firmado, sin firma o con otra llave.
- **Prueba de hecho en una VM:** `nix build .#checks.x86_64-linux.flake-sistema`. Un programa como la persona intenta escribir el flake o un gancho, un nombre que es una orden, `volver` con su lista o con una ruta que se escapa, y `traer` sin firma o firmado por ella. No consigue que root construya nada. Lo firmado por los firmantes entra y conserva las apps; si algo deja de ser de root, no se construye hasta que el servicio lo corrige.
