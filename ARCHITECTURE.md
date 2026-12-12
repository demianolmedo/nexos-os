# NexOS architecture

[Español](ARQUITECTURA.es.md)

> **First public preview (v0.1.0-preview), still in testing.** This page describes the code in this repository. Every component links to the file that implements it. Security properties and their tests are in [SECURITY.md](SECURITY.md).

NexOS is a NixOS configuration (a flake) plus a local panel that lets AI agents operate the desktop when the owner asks. Everything is declared in Nix: the system, the services, the tests and the installer ISO.

## Components at a glance

```mermaid
flowchart LR
  subgraph Owner["Owner's session (user services)"]
    Isla["Island UI<br/>Chromium app window"]
    Panel["Panel server<br/>Node.js, 127.0.0.1:8765<br/>nexos-panel.service"]
    Oido["Voice: 'Hola Nexo'<br/>nexos-oido.service"]
    Gestos["Gestures (camera)<br/>flake/gestos"]
    Vigia["Machine watcher<br/>nexos-vigia.service"]
    Eco["Core 'eco' (memory, agents,<br/>Agents app)<br/>nexos-agentes-servicio"]
    subgraph Jail["Engine jail (bubblewrap)"]
      Motor["Engine: Claude Code, Codex<br/>or local terminal"]
    end
    Puente["MCP bridge of the turn<br/>puente-mcp.ts"]
    Conector["Connectors (MCP)<br/>own bubblewrap sandbox"]
  end
  subgraph Root["Root (system services, sudo without password for two helpers)"]
    Apply["nexos-apply<br/>install / remove / update"]
    Snap["nexos-snapshot<br/>Undo points (btrfs)"]
    Flake["/etc/nexos/flake<br/>root-owned system flake"]
    Ollama["ollama.service<br/>local models"]
  end
  Isla <--> Panel
  Oido --> Panel
  Gestos --> Panel
  Panel --> Motor
  Motor <--> Puente
  Puente --> Panel
  Puente --> Eco
  Puente --> Conector
  Panel <--> Eco
  Vigia --> Eco
  Panel -->|"approved order"| Apply
  Panel --> Snap
  Apply --> Flake
  Panel --> Ollama
```

## Components in text

| Component | What it does | Where |
|---|---|---|
| NixOS module | Imports everything below and sets the base (users, `sudo` with password for `wheel`, cleanup, clock) | [`flake/nexos.nix`](flake/nexos.nix) |
| Flake | Inputs pinned in `flake.lock`; outputs: `nixosModules.default`, `nixosConfigurations.ejemplo-vm`, the installer ISO and the `checks` | [`flake/flake.nix`](flake/flake.nix), [`flake/flake.lock`](flake/flake.lock) |
| Panel server | Node.js server on `127.0.0.1:8765` (no npm dependencies). Receives requests from the island, voice and gestures, runs engines, tools and orders, keeps the history | [`flake/panel/servidor/main.ts`](flake/panel/servidor/main.ts), module in [`flake/panel.nix`](flake/panel.nix) |
| Island | The on-screen UI (a Chromium app window pointed at the panel). It holds the only key that can answer approval cards | [`flake/panel/ui/`](flake/panel/ui/), keys in [`acceso.ts`](flake/panel/servidor/acceso.ts) |
| Engines | Claude Code, Codex and the local model (Ollama) behind one interface | [`flake/panel/servidor/motores/`](flake/panel/servidor/motores/) |
| Engine jail | bubblewrap + Landlock around every engine | [`jaula.ts`](flake/panel/servidor/jaula.ts), [`nexos-candado.py`](flake/panel/scripts/nexos-candado.py) |
| NexOS tools (MCP "nexos") | Open apps and links, windows, browser tabs, media, volume, files, install requests | [`mcp.ts`](flake/panel/servidor/mcp.ts), [`herramientas.ts`](flake/panel/servidor/herramientas.ts), [`control.ts`](flake/panel/servidor/control.ts), [`navegador.ts`](flake/panel/servidor/navegador.ts) |
| MCP bridge | One socket per turn that exposes only that turn's MCP servers to the jailed engine | [`puente-mcp.ts`](flake/panel/servidor/puente-mcp.ts) |
| Core "eco" | Shared memory ("brain"), agents, their capabilities and the Agents app. It comes from the separate [eco-nucleo](https://github.com/demianolmedo/eco-nucleo) repository, pinned by commit | [`flake/eco.nix`](flake/eco.nix), [`flake/eco-cli.nix`](flake/eco-cli.nix), panel client [`eco.ts`](flake/panel/servidor/eco.ts) |
| Capabilities and catalog | Apps, skills and connectors that can be installed, with fixed versions; requests, cards and orders | [`flake/catalogo/`](flake/catalogo/), [`capacidades.ts`](flake/panel/servidor/capacidades.ts), [`capacidades-ordenes.ts`](flake/panel/servidor/capacidades-ordenes.ts), [`ejecutar-ordenes.ts`](flake/panel/servidor/ejecutar-ordenes.ts) |
| Approvals | The card, the owner's "yes" (once, 2 minutes, exact hash) and the socket the core asks through | [`aprobaciones.ts`](flake/panel/servidor/aprobaciones.ts), [`tarjeta-solicitud.ts`](flake/panel/servidor/tarjeta-solicitud.ts), [`puerta-nucleo.ts`](flake/panel/servidor/puerta-nucleo.ts) |
| Connectors | Third-party MCP servers launched through the `nexos-conector` bridge, in a bubblewrap sandbox with the jail's base confinement plus what their catalog entry declares (home, folders, network) | [`puente-conector.ts`](flake/panel/servidor/puente-conector.ts), [`flake/conectores/`](flake/conectores/) |
| Root helpers | `nexos-apply` (install, remove, update, signed bundles) and `nexos-snapshot` (Undo points) | [`nexos-apply.py`](flake/panel/scripts/nexos-apply.py), [`nexos-snapshot.py`](flake/panel/scripts/nexos-snapshot.py), [`restauracion.ts`](flake/panel/servidor/restauracion.ts) |
| System flake | The flake the machine rebuilds from, owned by root in `/etc/nexos/flake` | [`flake/flake-sistema.nix`](flake/flake-sistema.nix), [`nexos-flake-sistema.py`](flake/panel/scripts/nexos-flake-sistema.py) |
| Machine watcher | Records system events so the coordinator agent knows what happened | [`flake/vigia.nix`](flake/vigia.nix), [`nexos-vigia.py`](flake/panel/scripts/nexos-vigia.py), [`maquina.ts`](flake/panel/servidor/maquina.ts) |
| Voice | Wake word "Hola Nexo", speech to text (whisper) and replies (Piper), in Spanish | [`flake/oido.nix`](flake/oido.nix), [`oido.ts`](flake/panel/servidor/oido.ts), [`nexos-oido.py`](flake/panel/scripts/nexos-oido.py) |
| Gestures | Hand gestures from the camera | [`flake/gestos/`](flake/gestos/), [`gestos.ts`](flake/panel/servidor/gestos.ts) |
| Desktop | XFCE theme, compositor, dock and island styling | [`flake/escritorio.nix`](flake/escritorio.nix), [`flake/escritorio/`](flake/escritorio/) |
| Installer | Graphical installer ISO that works without internet | [`flake/instalador/grafico/`](flake/instalador/grafico/) |

## What happens with one request

Example: the owner types "install LibreOffice" in the island.

1. **The island sends the text** to the panel over `127.0.0.1` with its window key ([`main.ts`](flake/panel/servidor/main.ts), keys in [`acceso.ts`](flake/panel/servidor/acceso.ts)).
2. **The panel creates a request** ([`pedidos.ts`](flake/panel/servidor/pedidos.ts)). Simple direct orders ("pause", "volume 30") are answered without a model ([`ordenes.ts`](flake/panel/servidor/ordenes.ts)). Otherwise the panel picks the engine and model ([`selector.ts`](flake/panel/servidor/selector.ts), [`modelos.ts`](flake/panel/servidor/modelos.ts)) and adds context from the core's memory ([`eco.ts`](flake/panel/servidor/eco.ts)). Only the coordinator agent (Nexo) also gets the machine summary ([`maquina.ts`](flake/panel/servidor/maquina.ts)).
3. **The engine starts inside the jail** ([`jaula.ts`](flake/panel/servidor/jaula.ts)) and reaches tools only through the turn's MCP bridge ([`puente-mcp.ts`](flake/panel/servidor/puente-mcp.ts)): NexOS tools, the core's memory, and the connectors this agent is allowed to use ([`asignadas.ts`](flake/panel/servidor/asignadas.ts)).
4. **Anything that changes the system becomes a request in the core.** The panel builds an approval card from the data (not from free text) and the island shows it ([`tarjeta-solicitud.ts`](flake/panel/servidor/tarjeta-solicitud.ts)). The owner presses Yes or No.
5. **With the "yes" verified** ([`aprobaciones.ts`](flake/panel/servidor/aprobaciones.ts)), the panel runs the order ([`ejecutar-ordenes.ts`](flake/panel/servidor/ejecutar-ordenes.ts)): it takes an Undo point ([`restauracion.ts`](flake/panel/servidor/restauracion.ts) → `nexos-snapshot`) and calls `sudo nexos-apply`, which validates the names and rebuilds the system from the root-owned flake as a new NixOS generation ([`nexos-apply.py`](flake/panel/scripts/nexos-apply.py)). Changes are serialized in one queue ([`cola-sistema.ts`](flake/panel/servidor/cola-sistema.ts)).
6. **The result is checked, not assumed.** Tools answer `HECHO` (done) or `NO SE PUDO` (could not), and the island shows a "Comprobado" line with what was actually verified ([`comprobado.ts`](flake/panel/servidor/comprobado.ts)).
7. **The request is saved** in the history ([`registro.ts`](flake/panel/servidor/registro.ts)) and the island updates through server events ([`eventos.ts`](flake/panel/servidor/eventos.ts)). Undo is available from the island.

## Where data lives

| Data | Path | Who can read it |
|---|---|---|
| Core root: shared brain, agents, their memories, shared files, requests, conversations, owner key | `/var/lib/nexos/eco/<user>/` (inside the `/var/lib/nexos/eco` btrfs subvolume, so Undo covers it) | The owner and the core. Inside the jail only `cerebro/` (read and write) and `agentes/`, `claude/`, `compartido/`, `panel/` (read only) exist; the owner key, the log, the registry and conversations do not ([`jaula.ts:62-67`](flake/panel/servidor/jaula.ts#L62-L67)) |
| Machine log | `<core root>/panel/maquina/` (0750 / 0640), 30 days or 50 MB | The owner, the core and the coordinator agent |
| Panel history | `~/.local/state/nexos/audit/` (90 days, 50 MB) | The owner (not visible inside the jail) |
| Panel runtime keys and sockets | `$XDG_RUNTIME_DIR/nexos/` (memory only) | The owner's processes; the engine jail sees only the engines' key, connectors see nothing |
| Inventory and local data | `~/.local/share/nexos/` | The owner; the inventory is read-only inside the jail |
| Engine sessions | `~/.claude`, `~/.codex` | The owner and that engine |
| Undo points | `/.snapshots/nexos/<id>/` (read-only btrfs snapshots), 30 kept | Root |
| System flake and app list | `/etc/nexos/flake/` (owned by root) | Everyone reads; only root writes |
| Local models | Ollama's store (`ollama.service`) | System service |

## systemd services

| Unit | Kind | Defined in |
|---|---|---|
| `nexos-panel` | user | [`panel.nix:333`](flake/panel.nix#L333) |
| `nexos-inventario` (+ timer) | user | [`panel.nix:346`](flake/panel.nix#L346) |
| `nexos-modelos` | user | [`panel.nix:362`](flake/panel.nix#L362) |
| `nexos-agentes-servicio`, `nexos-eco-iniciar` and the core's timers | user | [`eco.nix`](flake/eco.nix), [`eco-cli.nix`](flake/eco-cli.nix) |
| `nexos-vigia` | user | [`vigia.nix:15`](flake/vigia.nix#L15) |
| `nexos-oido`, `nexos-oido-eco` | user | [`oido.nix`](flake/oido.nix) |
| `nexos-picom`, `nexos-vidrio` | user | [`escritorio.nix`](flake/escritorio.nix) |
| `ollama` | system | [`panel.nix:256`](flake/panel.nix#L256) |
| `nexos-apply-revisar` | system | [`panel.nix:323`](flake/panel.nix#L323) |
| `nexos-flake-sistema` | system | [`flake-sistema.nix:31`](flake/flake-sistema.nix#L31) |
| `nexos-limpieza` (+ weekly timer) | system | [`nexos.nix:57`](flake/nexos.nix#L57) |
| `nexos-reloj-local` | system | [`nexos.nix:109`](flake/nexos.nix#L109) |

## Design documents

Public specifications are in [`especificaciones/`](especificaciones/). How to run the tests and rebuild the ISO: [TESTING.md](TESTING.md).
