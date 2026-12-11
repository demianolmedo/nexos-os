# NexOS

**The operating system you run by asking.** AI-native Linux, built on NixOS. You ask your computer for what you want,
by text, voice or hand gestures, and a team of agents does it: opens, installs, configures and searches, with Undo for
every request. An open project by [AgentesNexo](https://agentesnexo.com), under the Apache License 2.0.

Website: [nexos.agentesnexo.com](https://nexos.agentesnexo.com) · [Español](README.es.md)

> NexOS speaks Spanish today: the island, the agents and the voice. The installer also offers English (United States)
> as the system language.

## Download

| | |
|---|---|
| File | `nexos-instalador-4bb0c99.iso` |
| Size | 7,145,994,240 bytes (7.1 GB) |
| Download | https://sourceforge.net/projects/nexos-os/files/preview/ |
| SHA-256 | `5f7bc9802e7baa6ee7781318151ae198eb0157708555653ee0a938d1fb813673` |

**Requirements:** a 64-bit PC (x86_64) with 8 GB of RAM, UEFI or BIOS boot and a 32 GB disk (or 40 GB free to install
it next to Windows, with UEFI). A 16 GB USB stick.

## Install

No commands to type:

1. Download the ISO.
2. Write it to a 16 GB USB stick with [balenaEtcher](https://etcher.balena.io) or the tool you use (Rufus, GNOME
   Disks).
3. Boot the computer from the stick. The installer opens full screen.
4. Answer four questions: language and country, your name, a password and where NexOS goes (a whole disk, or the free
   space next to Windows). If there is no network it asks for the WiFi; it also installs offline: the ISO carries the
   system and the local AI.
5. It takes 20 to 30 minutes. When it is done, remove the stick and restart.

<details>
<summary>Optional: verify the download</summary>

The result must match the SHA-256 above.

- Linux: `sha256sum nexos-instalador-4bb0c99.iso`
- macOS: `shasum -a 256 nexos-instalador-4bb0c99.iso`
- Windows (PowerShell): `Get-FileHash nexos-instalador-4bb0c99.iso -Algorithm SHA256`

</details>

## What it does

Management lives in the **Agentes app**; the **island** is the quick part, one tap away.

### The island
- Top center. Super+Space opens or shrinks it, Super+Shift+Space opens it listening, Esc goes back.
- You type or speak, then see the steps and a **Checked** line the system builds from each tool's result, not from
  what the model says.
- Cards to confirm what matters: install, remove, give something to an agent.
- Serious notices in one line, with "View", which opens the Agentes app at the right place.
- "More": three switches ("Hola Nexo" listening, spoken replies and camera gestures), a new conversation and the NexOS
  Settings (voice, gestures and appearance).
- The last 5 conversations, with "See all" leading to the app.
- The engine and model selector.

### Agents: a team, each with its own reach
- Four factory agents: **Nexo**, who coordinates, plus a researcher, a programmer and an operator who work on request.
  You can create, edit and duplicate agents.
- Each agent has its own capabilities: skills, connectors and apps. Install, remove, turn on and off, with progress;
  what you remove applies from that agent's next turn.
- Every change goes through your yes on an island card, verified by the system.
- On Nexo's card, "What it knows about the computer": the machine's log, its switch and a button to erase it.
- Memory, accounts and the full history.

### Engines and models
- **Local:** Ollama with `qwen3.5:4b`, shipped in the ISO. Works offline from the first minute.
- **Claude Code and Codex:** with the account of whoever uses them. They download when you pick them, and you sign in
  without a terminal.
- **Your company's server:** Ollama or OpenAI-compatible. The key is encrypted with systemd-creds, bound to this
  computer and this account.
- Pick the model inside each engine; in Local, download and delete models, with a disk cap.
- Every engine shares the same tools and the same memory; when you switch engines, the context carries over.

### Control of the computer
- **Direct orders:** short, common requests are handled without any engine.
- **The ladder:** first its own tools (open an app, volume, music, open a site); then the file (Word, spreadsheets,
  presentations and PDF; photos with ImageMagick; Blender without a window); then the window's controls, through the
  system's accessibility layer; then keyboard shortcuts; and last, screenshot and mouse.
- **The NexOS browser:** Chromium with its own profile, driven over CDP (tabs, read, click, type) without any open
  port.
- What is playing, what is open or running, windows, wallpaper, and typing into the window you had before opening the
  island.
- Install and remove apps with NixOS, one generation at a time, with a cancel option.
- Every tool answers **HECHO** (done) or **NO SE PUDO** (could not), with the checked fact.
- **Factory skills:** files, documents, images, Blender, menus and dialogs, mail (Gmail or Outlook on the web; sending
  always asks first) and full control.
- **Capabilities on request**, from a catalog that ships in the image: LibreOffice, Blender and its official connector,
  GIMP, Inkscape, Firefox with its connector and skills, Obsidian with its skills, and mpv. Nothing installs without
  your yes.

### Voice, on the computer
- What you say is transcribed by whisper.cpp, on the machine.
- Optional spoken replies with Piper (Mexican Spanish voice).
- "Hola Nexo" listening, optional and off by default: Vosk detects the phrase on the computer and whisper confirms it.
  With echo cancellation (PipeWire) it hears you even while NexOS is speaking. Super+Shift+M pauses it.

### Camera gestures
- Off by default: no process and no camera.
- Turned on: the palm switches windows, two fingers drive the music, the thumb the volume, and a fist closes the
  window.
- Optional families: move a window with a pinch, scroll with two fingers, and shortcuts by counting fingers (one, three
  or four).
- A guide to practice every gesture before turning it on, and a mini viewer. Super+Shift+G pauses them; they pause on
  their own on battery, on lock or when the lid closes.
- The gesture engine (MediaPipe) runs without network access and cannot write to disk.

### Memory and brain
- Shared memory with the `eco-nucleo` core (Apache-2.0): each agent's memory, a local search engine and your notes in
  `~/Cerebro`, which open in any editor or Obsidian. It starts empty: it carries nobody's data.
- Before each request the context is assembled; afterwards the turn is recorded, whatever the engine.

### The watcher: Nexo knows what happens on the computer
- It listens to the system log, devices, network, windows (the class, never the title) and installs, and records it on
  the computer (30 days, 50 MB).
- On by default; the switch and "Erase what was recorded" are in the Agentes app.
- Only Nexo sees the activity; the other agents only get the problems that affect them.

### Safety
- **Sandbox:** Claude, Codex and the Local terminal run inside bubblewrap. They see your folders, the brain and the
  system read-only, and nothing else.
- **Brakes:** before every tool; sensitive actions (uploading data, credentials, sudo, mass deletion) ask you on the
  island.
- **Protected zones:** keys, the log, credentials and system code are not touched without you.
- Screen tools never type into a terminal, the run dialog or anything that creates shortcuts or launchers.
- **Isolated connectors,** with a pinned version and only approved tools; a new or changed tool waits for your OK.
- What comes from a web page is data, not an order.
- **Undo:** every request saves a restore point (btrfs) of the system, your home and the memory. The weekly cleanup
  keeps the ones Undo needs.
- The system flake belongs to root; development changes only get in signed.

### Desktop
- XFCE, matte black background with the mark, a 32 px top bar and a dock at the bottom. Optional glass (picom) and a
  suggestion if the computer slows down.

## Build it (for developers)

With Nix and flakes:
```
nix build ./flake#iso                                   # the ISO with the installer
sudo nixos-rebuild switch --flake ./flake#ejemplo-vm    # on a NixOS machine, starting from the example host
```
For your own system, import `nixosModules.default` from the flake.

## Before publishing a change

`nix flake check` runs the public-content control (`publicar/control.py`): it fails if it finds keys, addresses,
personal paths, emails or SSH keys. Exceptions go in `publicar/excepciones.txt`, each with its reason.

## License

Apache 2.0 (see `LICENSE` and `NOTICE`). The AgentesNexo and NexOS marks are not granted: a derivative may say it is
based on NexOS, but may not present itself as NexOS.
