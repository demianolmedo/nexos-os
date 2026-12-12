<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-oscuro.webp">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-claro.webp">
    <img alt="NexOS" src="docs/assets/banner-oscuro.webp" width="800">
  </picture>
</p>

<h3 align="center">The operating system you run by asking.</h3>
<p align="center">A team of AI agents runs your PC, by text, voice or gestures. Even offline.</p>

<p align="center">
  <a href="https://sourceforge.net/projects/nexos-os/files/preview/"><img alt="Download the ISO" src="https://img.shields.io/badge/Download-F97316?style=for-the-badge&labelColor=0B1320"></a>
  <a href="https://nexos.agentesnexo.com"><img alt="Website" src="https://img.shields.io/badge/Website-1E3350?style=for-the-badge&labelColor=0B1320"></a>
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/Apache_2.0-1E3350?style=for-the-badge&labelColor=0B1320"></a>
  <a href="https://github.com/demianolmedo/nexos-os/releases/tag/v0.1.0-preview"><img alt="Version 0.1.0-preview" src="https://img.shields.io/badge/v0.1.0--preview-1E3350?style=for-the-badge&labelColor=0B1320"></a>
  <a href="README.es.md"><img alt="Leer en español" src="https://img.shields.io/badge/Espa%C3%B1ol-1E3350?style=for-the-badge&labelColor=0B1320"></a>
</p>

> [!WARNING]
> **First public preview (v0.1.0-preview), still in testing.** Try it in a virtual machine or on a spare computer first, and back up your data before installing next to another system. What is tested and what is not: [SECURITY.md](SECURITY.md#known-limitations).

<p align="center"><a href="SECURITY.md">Security</a> · <a href="ARCHITECTURE.md">Architecture</a> · <a href="TESTING.md">How to verify</a> · <a href="CONTRIBUTING.md">Contributing</a> · <a href="CHANGELOG.md">Changelog</a></p>
<p align="center"><a href="https://github.com/demianolmedo/nexos-os/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/demianolmedo/nexos-os/actions/workflows/ci.yml/badge.svg?branch=main"></a> <a href="https://scorecard.dev/viewer/?uri=github.com/demianolmedo/nexos-os"><img alt="OpenSSF Scorecard" src="https://api.scorecard.dev/projects/github.com/demianolmedo/nexos-os/badge"></a></p>

<p align="center">
  <img alt="The NexOS desktop with the island open: Nexo sorts the Downloads folder, writes to the operator and the researcher, and checks the result" src="docs/assets/portada.webp" width="820">
</p>
<p align="center"><sub>Real NexOS interface; sample request. NexOS speaks Spanish today; the installer also offers English (US) as the system language.</sub></p>

<table>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/assets/isla.webp" width="260" alt="The island"><br>
      <b>The island</b><br>
      <sub>Type or speak and watch every step. Super+Space.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/agentes.webp" width="260" alt="A team of agents"><br>
      <b>A team of agents</b><br>
      <sub>Nexo coordinates; each agent has its own skills, apps and permissions.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/vigia.webp" width="260" alt="Nexo knows the machine"><br>
      <b>Nexo knows the machine</b><br>
      <sub>The watcher records what happens, on the computer. You see it and erase it.</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/assets/motores.webp" width="260" alt="Engines and models"><br>
      <b>Engines and models</b><br>
      <sub>Local, Claude Code, Codex or your company's server.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/local.webp" width="260" alt="Local AI, offline"><br>
      <b>Local AI, offline</b><br>
      <sub>qwen3.5:4b ships in the ISO and answers with no network.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/memoria.webp" width="260" alt="Memory and brain"><br>
      <b>Memory and brain</b><br>
      <sub>One memory across engines; your notes in ~/Cerebro.</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/assets/control.webp" width="260" alt="Control of the computer"><br>
      <b>Control of the computer</b><br>
      <sub>Apps, files, browser and windows, by the most direct path.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/voz.webp" width="260" alt="Voice"><br>
      <b>Voice</b><br>
      <sub>whisper.cpp and Piper on the machine. "Hola Nexo" is optional.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/gestos.webp" width="260" alt="Camera gestures"><br>
      <b>Camera gestures</b><br>
      <sub>Windows, music, volume and close, by hand. Off by default.</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/assets/capacidades.webp" width="260" alt="Capabilities on request"><br>
      <b>Capabilities on request</b><br>
      <sub>Skills, connectors and apps from the built-in catalog.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/seguridad.webp" width="260" alt="Sandbox and brakes"><br>
      <b>Sandbox and brakes</b><br>
      <sub>Engines run in bubblewrap; sensitive steps ask you first.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/deshacer.webp" width="260" alt="Checked and undoable"><br>
      <b>Checked and undoable</b><br>
      <sub>Done only when a tool confirms it. Every request can be undone.</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/assets/instalador.webp" width="260" alt="Installs offline"><br>
      <b>Installs offline</b><br>
      <sub>Four questions, no commands, next to Windows if you want.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/escritorio.webp" width="260" alt="The desktop"><br>
      <b>The desktop</b><br>
      <sub>XFCE in matte black, the island on top, the dock below.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/codigo.webp" width="260" alt="Open source"><br>
      <b>Open source</b><br>
      <sub>Apache 2.0, on NixOS. The NexOS mark stays reserved.</sub>
    </td>
  </tr>
</table>

<details>
<summary><b>Install in 3 steps</b> · requirements · SHA-256</summary>
<br>

<ol>
  <li>Download the ISO (7.1 GB) from <a href="https://sourceforge.net/projects/nexos-os/files/preview/">SourceForge</a>.</li>
  <li>Write it to a 16 GB USB stick with <a href="https://etcher.balena.io">balenaEtcher</a> (or Rufus, GNOME Disks).</li>
  <li>Boot from the stick and answer four questions: language, name, password and disk. 20 to 30 minutes, no commands, with or without internet.</li>
</ol>

<table>
  <tr><th align="left">Requirements</th><th></th></tr>
  <tr><td>Computer</td><td>64-bit PC (x86_64)</td></tr>
  <tr><td>Memory</td><td>8 GB of RAM</td></tr>
  <tr><td>Boot</td><td>UEFI or BIOS</td></tr>
  <tr><td>Disk</td><td>32 GB, or 40 GB free next to Windows (UEFI)</td></tr>
  <tr><td>USB stick</td><td>16 GB</td></tr>
  <tr><td>File</td><td><code>nexos-instalador-4bb0c99.iso</code> · 7,145,994,240 bytes</td></tr>
  <tr><td>SHA-256</td><td><code>5f7bc9802e7baa6ee7781318151ae198eb0157708555653ee0a938d1fb813673</code></td></tr>
</table>

Optional: verify the download (the result must match the SHA-256):

```
sha256sum nexos-instalador-4bb0c99.iso                          # Linux
shasum -a 256 nexos-instalador-4bb0c99.iso                     # macOS
Get-FileHash nexos-instalador-4bb0c99.iso -Algorithm SHA256    # Windows (PowerShell)
```

</details>

<details>
<summary><b>Everything NexOS does</b>, in detail</summary>
<br>

Management lives in the **Agentes app**; the **island** is the quick part, one tap away.

#### The island
- Top center. Super+Space opens or shrinks it, Super+Shift+Space opens it listening, Esc goes back.
- You type or speak, then see the steps and a **Checked** line the system builds from each tool's result, not from
  what the model says.
- Cards to confirm what matters: install, remove, give something to an agent.
- Serious notices in one line, with "View", which opens the Agentes app at the right place.
- "More": three switches ("Hola Nexo" listening, spoken replies and camera gestures), a new conversation and the NexOS
  Settings (voice, gestures and appearance).
- The last 5 conversations, with "See all" leading to the app.
- The engine and model selector.

#### Agents: a team, each with its own reach
- Four factory agents: **Nexo**, who coordinates, plus a researcher, a programmer and an operator who work on request.
  You can create, edit and duplicate agents.
- Each agent has its own capabilities: skills, connectors and apps. Install, remove, turn on and off, with progress;
  what you remove applies from that agent's next turn.
- Every change goes through your yes on an island card, verified by the system.
- On Nexo's card, "What it knows about the computer": the machine's log, its switch and a button to erase it.
- Memory, accounts and the full history.

#### Engines and models
- **Local:** Ollama with `qwen3.5:4b`, shipped in the ISO. Works offline from the first minute.
- **Claude Code and Codex:** with the account of whoever uses them. They download when you pick them, and you sign in
  without a terminal.
- **Your company's server:** Ollama or OpenAI-compatible. The key is encrypted with systemd-creds, bound to this
  computer and this account.
- Pick the model inside each engine; in Local, download and delete models, with a disk cap.
- Every engine shares the same tools and the same memory; when you switch engines, the context carries over.

#### Control of the computer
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

#### Voice, on the computer
- What you say is transcribed by whisper.cpp, on the machine.
- Optional spoken replies with Piper (Mexican Spanish voice).
- "Hola Nexo" listening, optional and off by default: Vosk detects the phrase on the computer and whisper confirms it.
  With echo cancellation (PipeWire) it hears you even while NexOS is speaking. Super+Shift+M pauses it.

#### Camera gestures
- Off by default: no process and no camera.
- Turned on: the palm switches windows, two fingers drive the music, the thumb the volume, and a fist closes the
  window.
- Optional families: move a window with a pinch, scroll with two fingers, and shortcuts by counting fingers (one, three
  or four).
- A guide to practice every gesture before turning it on, and a mini viewer. Super+Shift+G pauses them; they pause on
  their own on battery, on lock or when the lid closes.
- The gesture engine (MediaPipe) runs without network access and cannot write to disk.

#### Memory and brain
- Shared memory with the `eco-nucleo` core (Apache-2.0): each agent's memory, a local search engine and your notes in
  `~/Cerebro`, which open in any editor or Obsidian. It starts empty: it carries nobody's data.
- Before each request the context is assembled; afterwards the turn is recorded, whatever the engine.

#### The watcher: Nexo knows what happens on the computer
- It listens to the system log, devices, network, windows (the class, never the title) and installs, and records it on
  the computer (30 days, 50 MB).
- On by default; the switch and "Erase what was recorded" are in the Agentes app.
- Only Nexo sees the activity; the other agents only get the problems that affect them.

#### Safety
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
- **Known limits** and the evidence (code and tests) behind each of these claims: [SECURITY.md](SECURITY.md).

#### Desktop
- XFCE, matte black background with the mark, a 32 px top bar and a dock at the bottom. Optional glass (picom) and a
  suggestion if the computer slows down.

</details>

## Build it (for developers)

With Nix and flakes:
```
nix build ./flake#iso                                   # the ISO with the installer
sudo nixos-rebuild switch --flake ./flake#ejemplo-vm    # on a NixOS machine, starting from the example host
```
For your own system, import `nixosModules.default` from the flake.

`nix flake check` runs the public-content control (`publicar/control.py`): it fails if it finds keys, addresses, personal paths, emails or SSH keys. Exceptions go in `publicar/excepciones.txt`, each with its reason.

Every push runs the panel tests, the Python tests and the secrets scan in CI. The NixOS VM tests (engine jail and watcher), checking the ISO's SHA-256 and rebuilding it: [TESTING.md](TESTING.md). How the pieces fit: [ARCHITECTURE.md](ARCHITECTURE.md).

## License

Apache 2.0 (see `LICENSE` and `NOTICE`). The AgentesNexo and NexOS marks are not granted: a derivative may say it is based on NexOS, but may not present itself as NexOS. An open project by [AgentesNexo](https://agentesnexo.com).
