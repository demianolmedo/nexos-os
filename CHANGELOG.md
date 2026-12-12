# Changelog

All notable changes to NexOS are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Security policy with a threat model and evidence for each claim ([SECURITY.md](SECURITY.md)), architecture ([ARCHITECTURE.md](ARCHITECTURE.md)), how to verify ([TESTING.md](TESTING.md)), contributing guide, code of conduct, issue and pull request templates.
- CI on every push and pull request: panel tests, Python tests, secrets and personal data scan. OpenSSF Scorecard.
- The NixOS VM tests in the public flake: `jaula-vm` and `vigia-vm`, plus the `panel`, `apps` and `flake-sistema-pruebas` checks. `flake-sistema-vm.nix` is published but not wired yet: it does not evaluate.
- Public design specifications in [`especificaciones/`](especificaciones/) and [`llms.txt`](https://nexos.agentesnexo.com/llms.txt).

## [0.1.0-preview] - 2026-12-11

First public preview. **Still in testing**: expect rough edges and report them.

### Added
- NixOS-based distribution with an AI layer: the island (on-screen assistant), the Agents app, local AI (Ollama) and cloud engines (Claude Code, Codex) chosen by the owner.
- Engine jail (bubblewrap and Landlock), approval cards, Undo points (btrfs), machine watcher, voice ("Hola Nexo") and hand gestures.
- Graphical installer ISO that installs without internet. ISO: `nexos-instalador-4bb0c99.iso` on [SourceForge](https://sourceforge.net/projects/nexos-os/files/preview/), SHA-256 `5f7bc9802e7baa6ee7781318151ae198eb0157708555653ee0a938d1fb813673`.

[Unreleased]: https://github.com/demianolmedo/nexos-os/compare/v0.1.0-preview...HEAD
[0.1.0-preview]: https://github.com/demianolmedo/nexos-os/releases/tag/v0.1.0-preview
