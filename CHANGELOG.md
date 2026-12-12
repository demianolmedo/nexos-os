# Changelog

All notable changes to NexOS are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Security
- **Connector sandbox now has the same base confinement as the engine jail** (fixed in [`71a0516`](https://github.com/demianolmedo/nexos-os/commit/71a0516fb8d69fed999d9344bc25b9131decaa68)): empty `$XDG_RUNTIME_DIR` (no session D-Bus, systemd user manager or panel key), system bus hidden, the core's data absent, own user, IPC and UTS namespaces, Landlock, and a clean environment instead of the panel's. Found in the review of 2026-12-11.
- **`casa: "solo_lectura"`** now shows only the owner's visible folders, read-only (no engine sessions, SSH keys or other dot folders). **`red: "local"`** now means no network except the declared `127.0.0.1` ports, relayed through a socket (`nexos-red-local`); the Blender connector declares its port 9876.
- The published ISO `nexos-instalador-4bb0c99.iso` still has the old connector sandbox; the fix ships in the next ISO (see [SECURITY.md](SECURITY.md#fixed-after-the-preview-iso)).

### Fixed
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

[Unreleased]: https://github.com/demianolmedo/nexos-os/compare/v0.1.0-preview...HEAD
[0.1.0-preview]: https://github.com/demianolmedo/nexos-os/releases/tag/v0.1.0-preview
