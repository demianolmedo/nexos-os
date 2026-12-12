# Cómo verificar NexOS

[English](TESTING.md)

> **Versión pública preliminar (v0.1.1-preview), todavía en pruebas.** Acá está cómo comprobar la ISO que descargaste, correr las pruebas y rearmar la imagen tú mismo.

## 1. Comprueba la ISO que descargaste

La ISO preliminar está en [SourceForge](https://sourceforge.net/projects/nexos-os/files/preview/) (pesa 7,1 GB, más de lo que acepta GitHub Releases).

| Archivo | SHA-256 |
|---|---|
| `nexos-instalador-6a21c0e.iso` | `26bd7690b505627e7a49400efac73df30ea7a95fe210a7f227ee45bf7d93e5f9` |

```sh
# Linux
sha256sum nexos-instalador-6a21c0e.iso
# macOS
shasum -a 256 nexos-instalador-6a21c0e.iso
# Windows (PowerShell)
Get-FileHash .\nexos-instalador-6a21c0e.iso -Algorithm SHA256
```

El resultado tiene que ser idéntico al de la tabla. El mismo valor está en la [página](https://nexos.agentesnexo.com), en las [notas de la versión](https://github.com/demianolmedo/nexos-os/releases/tag/v0.1.1-preview) y en el archivo `.sha256` junto a la ISO. Si no coincide, no la instales y avísanos.

## 2. Qué corre en el CI

Cada push y cada pull request corren [`.github/workflows/ci.yml`](.github/workflows/ci.yml) en las máquinas Ubuntu de GitHub:

| Trabajo | Qué corre | Qué necesita |
|---|---|---|
| Pruebas del panel (Node.js) | 25 archivos de [`flake/panel/pruebas/`](flake/panel/pruebas/): frenos de comandos, aprobaciones, la puerta única al núcleo, los argumentos de la jaula, el vigía, conectores, capacidades, órdenes, modelos y la lógica de voz y gestos (con X y audio de mentira) | Node.js 24, Python 3 |
| Pruebas de Python | Los ayudantes de apps y el vigía (`test_nexos_*.py`), el límite de root de `nexos-apply` (`test_flake_sistema.py`), la limpieza semanal (`test_limpieza.py`) y el instalador (`flake/instalador/grafico/pruebas`) | Python 3.12, python-docx, openpyxl, python-pptx, git, ssh-keygen |
| Claves y datos personales | [`publicar/control.py`](publicar/control.py) sobre los archivos y gitleaks sobre toda la historia | gitleaks 8.30.1 (con su suma comprobada) |

[OpenSSF Scorecard](https://scorecard.dev/viewer/?uri=github.com/demianolmedo/nexos-os) corre cada semana y en cada push a `main` ([`scorecard.yml`](.github/workflows/scorecard.yml)).

Una prueba del panel queda fuera del CI y del check `panel`: [`motores-sesiones.test.ts:124`](flake/panel/pruebas/motores-sesiones.test.ts#L124) busca un check (`imagen-config`) que existe solo en el flake privado de desarrollo. En la primera corrida del CI fue la única falla: 286 pruebas del panel, 284 pasaron y 1 la salta la propia prueba.

**Fuera del CI** (muy pesado o pide hardware): las pruebas en VM de NixOS (piden KVM), armar la ISO, los gestos con una cámara de verdad, la voz con un micrófono de verdad y todo lo que necesita un modelo. Están abajo.

## 3. Corre las pruebas en tu equipo

Desde un clon de este repositorio:

```sh
# Pruebas del panel (Node.js 24 o más nuevo; no hace falta npm install, no hay dependencias)
cd flake/panel
node --test pruebas/*.test.ts      # motores-sesiones.test.ts:124 falla fuera del repo privado (ver la sección 2)

# Pruebas de Python
python3 -m pip install python-docx==1.1.2 openpyxl==3.1.5 python-pptx==1.0.2
python3 -m unittest discover -s pruebas -p 'test_nexos_*.py' -v
python3 -m unittest discover -s pruebas -p 'test_flake_sistema.py' -v
cd ..
python3 -m unittest discover -s panel/pruebas -p 'test_limpieza.py' -v
python3 -m unittest discover -s instalador/grafico/pruebas -v
```

## 4. Los checks de Nix, con las pruebas en VM

Con [Nix](https://nixos.org/download/) y flakes, en Linux x86_64:

```sh
# Los livianos (sin VM)
nix build ./flake#checks.x86_64-linux.panel
nix build ./flake#checks.x86_64-linux.apps
nix build ./flake#checks.x86_64-linux.flake-sistema-pruebas
nix build ./flake#checks.x86_64-linux.publico        # nada personal ni claves en el repo

# Pruebas en VM de NixOS (piden KVM; sin sudo)
nix build ./flake#checks.x86_64-linux.jaula-vm       # la jaula: intentos reales de salir, dentro de la jaula de cada motor
nix build ./flake#checks.x86_64-linux.vigia-vm       # el vigía: viene prendido; el disco lleno abre y cierra su problema
nix build ./flake#checks.x86_64-linux.conectores-vm  # el aislamiento de los conectores: intentos reales de salir; Blender llega solo a su puerto
nix build ./flake#checks.x86_64-linux.flake-sistema  # los programas de la persona no consiguen que root construya su código
```

Qué hace cada prueba en VM está escrito al comienzo de su archivo: [`jaula-vm.nix`](flake/jaula-vm.nix), [`vigia-vm.nix`](flake/vigia-vm.nix), [`conectores-vm.nix`](flake/conectores-vm.nix), [`flake-sistema-vm.nix`](flake/flake-sistema-vm.nix).

### Últimos resultados registrados

Corridas en la laptop de pruebas del proyecto (una ThinkPad con NixOS), guardadas en los registros del proyecto. Van para que sepas qué se corrió; para verificarlo, córrelas tú.

| Check | Fecha | Resultado |
|---|---|---|
| `panel` | 10-dic-2026 | 247 pruebas, 0 fallas |
| `apps`, `sin-modo-prueba`, `nucleo` | 10-dic-2026 | en verde |
| `jaula-vm` | 10-dic-2026 | en verde |
| `vigia-vm` | 10-dic-2026 | en verde |
| `panel` (con `conectores-aislados.test.ts`) | 11-dic-2026 | 292 pruebas, 0 fallas, 1 saltada |
| `conectores-vm` | 11-dic-2026 | en verde; con el código de antes del arreglo falla: 8 ataques pasan en el aislamiento de Blender |
| `flake-sistema` (VM) | 11-dic-2026 | en verde, 4 de 4 subtests (hasta ese día no evaluaba) |
| `nix eval` de `ejemplo-vm` y `nix build ./flake#iso --dry-run` sobre un clon limpio de este repositorio | 11-dic-2026 | salida 0 |

## 5. Rearma la ISO

```sh
nix build ./flake#iso
ls result/iso/
```

Todas las entradas (nixpkgs, nixos-unstable, nixos-generators y el núcleo [eco-nucleo](https://github.com/demianolmedo/eco-nucleo)) están fijadas en [`flake/flake.lock`](flake/flake.lock). Cuenta con una descarga y una compilación grandes (la ISO lleva el sistema base completo, las fuentes de nixpkgs y el modelo local de fábrica, para instalar sin internet).

**Reproducibilidad:** la ISO publicada (`nexos-instalador-6a21c0e.iso`) se armó desde el commit `6a21c0e` de este repositorio público, en un clon limpio, con `nix build ./flake#iso`. Armar de nuevo la ISO desde el mismo commit dio el mismo SHA-256 (12-dic-2026). En esa segunda vez el resto del sistema salió de la tienda de Nix local, así que todavía no se comparó un armado completo en otra máquina: si lo haces, cuéntanos el valor que te da.

## 6. Pruébala en una VM

Arranca la ISO en una máquina virtual con los [requisitos del README](README.es.md) (8 GB de RAM, 32 GB de disco, UEFI o BIOS). En una máquina con NixOS también puedes partir del host de ejemplo: `sudo nixos-rebuild switch --flake ./flake#ejemplo-vm`.
