# Changelog

All notable changes to NexOS are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1-preview] - 2026-12-12

Second preview. **Still in testing.** ISO `nexos-instalador-6a21c0e.iso` on [SourceForge](https://sourceforge.net/projects/nexos-os/files/preview/), 7,145,994,240 bytes, SHA-256 `26bd7690b505627e7a49400efac73df30ea7a95fe210a7f227ee45bf7d93e5f9`, built from commit `6a21c0e` of this repository (see [TESTING.md](TESTING.md)).

### Changed
- The whole interface is in neutral Latin American Spanish, with "tú": the island, the Agents app, the installer, Nexo's and the agents' instructions and prompts, the voice (Piper), the machine watcher, notices, skills and the catalog.

### Security
- **Connector sandbox now has the same base confinement as the engine jail** (fixed in [`71a0516`](https://github.com/demianolmedo/nexos-os/commit/71a0516fb8d69fed999d9344bc25b9131decaa68)): empty `$XDG_RUNTIME_DIR` (no session D-Bus, systemd user manager or panel key), system bus hidden, the core's data absent, own user, IPC and UTS namespaces, Landlock, and a clean environment instead of the panel's. Found in the review of 2026-12-11.
- **`casa: "solo_lectura"`** now shows only the owner's visible folders, read-only (no engine sessions, SSH keys or other dot folders). **`red: "local"`** now means no network except the declared `127.0.0.1` ports, relayed through a socket (`nexos-red-local`); the Blender connector declares its port 9876.
- These fixes ship in the v0.1.1-preview ISO. The previous ISO `nexos-instalador-4bb0c99.iso` (v0.1.0-preview) still has the old connector sandbox (see [SECURITY.md](SECURITY.md#fixed-after-the-preview-iso)).

### Fixed
- `checks.instalador` copies `panel.nix` and `nexos-modelos.py`, which the factory-model tests read (it failed with `FileNotFoundError`).
- `flake-sistema-vm.nix` evaluates (escaped quotes) and its assertions accept the extra options `nexos-apply` passes to `nixos-rebuild`; it is now a check.

### Added
- Tests: `conectores-aislados.test.ts` (CI) and the NixOS VM test `conectores-vm` (real escape attempts inside the connector sandbox; the real `blender-mcp` starts).
- Security policy with a threat model and evidence for each claim ([SECURITY.md](SECURITY.md)), architecture ([ARCHITECTURE.md](ARCHITECTURE.md)), how to verify ([TESTING.md](TESTING.md)), contributing guide, code of conduct, issue and pull request templates.
- CI on every push and pull request: panel tests, Python tests, secrets and personal data scan. OpenSSF Scorecard.
- The NixOS VM tests in the public flake: `jaula-vm`, `vigia-vm`, `conectores-vm` and `flake-sistema`, plus the `panel`, `apps` and `flake-sistema-pruebas` checks.
- Public design specifications in [`especificaciones/`](especificaciones/) and [`llms.txt`](https://nexos.agentesnexo.com/llms.txt).

## [0.1.0-preview] - 2026-12-11

First public preview. **Still in testing**: expect rough edges and report them.

### Added
- NixOS-based distribution with an AI layer: the island (on-screen assistant), the Agents app, local AI (Ollama) and cloud engines (Claude Code, Codex) chosen by the owner.
- Engine jail (bubblewrap and Landlock), approval cards, Undo points (btrfs), machine watcher, voice ("Hola Nexo") and hand gestures.
- Graphical installer ISO that installs without internet. ISO: `nexos-instalador-4bb0c99.iso` on [SourceForge](https://sourceforge.net/projects/nexos-os/files/preview/), SHA-256 `5f7bc9802e7baa6ee7781318151ae198eb0157708555653ee0a938d1fb813673`.

[Unreleased]: https://github.com/demianolmedo/nexos-os/compare/v0.1.1-preview...HEAD
[0.1.1-preview]: https://github.com/demianolmedo/nexos-os/releases/tag/v0.1.1-preview
[0.1.0-preview]: https://github.com/demianolmedo/nexos-os/releases/tag/v0.1.0-preview
