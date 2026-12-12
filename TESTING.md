# How to verify NexOS

[Español](TESTING.es.md)

> **Public preview (v0.1.1-preview), still in testing.** Here is how to check the ISO you downloaded, run the tests, and rebuild the image yourself.

## 1. Check the ISO you downloaded

The preview ISO is on [SourceForge](https://sourceforge.net/projects/nexos-os/files/preview/) (it is 7.1 GB, too large for GitHub Releases).

| File | SHA-256 |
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

The result must match the table exactly. The same hash is published on the [website](https://nexos.agentesnexo.com), in the [release notes](https://github.com/demianolmedo/nexos-os/releases/tag/v0.1.1-preview) and in the `.sha256` file next to the ISO. If they differ, do not install it and tell us.

## 2. What runs in CI

Every push and pull request runs [`.github/workflows/ci.yml`](.github/workflows/ci.yml) on GitHub's Ubuntu runners:

| Job | What it runs | Needs |
|---|---|---|
| Panel tests (Node.js) | 25 test files in [`flake/panel/pruebas/`](flake/panel/pruebas/): command brakes, approvals, the single gate to the core, the engine jail arguments, the machine watcher, connectors, capabilities, orders, models, voice and gestures logic (with fake X and audio) | Node.js 24, Python 3 |
| Python tests | App helpers and the machine watcher (`test_nexos_*.py`), the root boundary of `nexos-apply` (`test_flake_sistema.py`), the weekly cleanup (`test_limpieza.py`), the installer (`flake/instalador/grafico/pruebas`) | Python 3.12, python-docx, openpyxl, python-pptx, git, ssh-keygen |
| Secrets and personal data | [`publicar/control.py`](publicar/control.py) over the files and gitleaks over the whole history | gitleaks 8.30.1 (checksum verified) |

[OpenSSF Scorecard](https://scorecard.dev/viewer/?uri=github.com/demianolmedo/nexos-os) runs weekly and on every push to `main` ([`scorecard.yml`](.github/workflows/scorecard.yml)).

One panel test is skipped in CI and in the `panel` check: [`motores-sesiones.test.ts:124`](flake/panel/pruebas/motores-sesiones.test.ts#L124) looks for a check (`imagen-config`) that exists only in the private development flake. In the first CI run it was the only failure: 286 panel tests, 284 passed, 1 skipped by the test itself.

**Not in CI** (too heavy, or needs hardware): the NixOS VM tests (need KVM), building the ISO, the gesture tests with a real camera, voice with a real microphone, and anything that needs a model. They are described below.

## 3. Run the tests on your computer

From a clone of this repository:

```sh
# Panel tests (Node.js 24 or newer; no npm install needed, there are no dependencies)
cd flake/panel
node --test pruebas/*.test.ts      # motores-sesiones.test.ts:124 fails outside the private repo (see section 2)

# Python tests
python3 -m pip install python-docx==1.1.2 openpyxl==3.1.5 python-pptx==1.0.2
python3 -m unittest discover -s pruebas -p 'test_nexos_*.py' -v
python3 -m unittest discover -s pruebas -p 'test_flake_sistema.py' -v
cd ..
python3 -m unittest discover -s panel/pruebas -p 'test_limpieza.py' -v
python3 -m unittest discover -s instalador/grafico/pruebas -v
```

## 4. Nix checks, including the VM tests

With [Nix](https://nixos.org/download/) and flakes enabled, on x86_64 Linux:

```sh
# The light checks (no VM)
nix build ./flake#checks.x86_64-linux.panel
nix build ./flake#checks.x86_64-linux.apps
nix build ./flake#checks.x86_64-linux.flake-sistema-pruebas
nix build ./flake#checks.x86_64-linux.publico        # no personal data or keys in the repo

# NixOS VM tests (need KVM; no sudo)
nix build ./flake#checks.x86_64-linux.jaula-vm       # engine jail: real escape attempts inside each engine's jail
nix build ./flake#checks.x86_64-linux.vigia-vm       # machine watcher: on by default, disk-full problem opens and closes
nix build ./flake#checks.x86_64-linux.conectores-vm  # connector sandbox: real escape attempts; Blender reaches only its port
nix build ./flake#checks.x86_64-linux.flake-sistema  # the owner's programs cannot make root build their code
```

What each VM test does is written at the top of its file: [`jaula-vm.nix`](flake/jaula-vm.nix), [`vigia-vm.nix`](flake/vigia-vm.nix), [`conectores-vm.nix`](flake/conectores-vm.nix), [`flake-sistema-vm.nix`](flake/flake-sistema-vm.nix).

### Last recorded results

Runs on the maintainers' test laptop (a ThinkPad with NixOS), kept in the project's records. They are listed so you know what was run; run them yourself to verify.

| Check | Date | Result |
|---|---|---|
| `panel` | 2026-12-10 | 247 tests, 0 failures |
| `apps`, `sin-modo-prueba`, `nucleo` | 2026-12-10 | green |
| `jaula-vm` | 2026-12-10 | green |
| `vigia-vm` | 2026-12-10 | green |
| `panel` (with `conectores-aislados.test.ts`) | 2026-12-11 | 292 tests, 0 failures, 1 skipped |
| `conectores-vm` | 2026-12-11 | green; on the code before the fix it fails: 8 attacks get through in the Blender sandbox |
| `flake-sistema` (VM) | 2026-12-11 | green, 4 of 4 subtests (it did not evaluate before that day) |
| `nix eval` of `ejemplo-vm` and `nix build ./flake#iso --dry-run` on a clean clone of this repository | 2026-12-11 | exit code 0 |

## 5. Rebuild the ISO

```sh
nix build ./flake#iso
ls result/iso/
```

All inputs (nixpkgs, nixos-unstable, nixos-generators and the [eco-nucleo](https://github.com/demianolmedo/eco-nucleo) core) are pinned in [`flake/flake.lock`](flake/flake.lock). Expect a large download and build (the ISO carries the full base system, nixpkgs sources and the factory local model, so it works without internet).

**Reproducibility:** the published ISO (`nexos-instalador-6a21c0e.iso`) was built from commit `6a21c0e` of this public repository, from a clean clone, with `nix build ./flake#iso`. Building the ISO derivation a second time from the same commit gave the same SHA-256 (2026-12-12). In that second build the rest of the system came from the local Nix store, so a full rebuild on another machine has not been compared yet: if you do it, tell us the hash you get.

## 6. Try it in a VM

Boot the ISO in a virtual machine with the [requirements in the README](README.md) (8 GB of RAM, 32 GB of disk, UEFI or BIOS). On a NixOS machine you can also start from the example host: `sudo nixos-rebuild switch --flake ./flake#ejemplo-vm`.
