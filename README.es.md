<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-oscuro.webp">
    <source media="(prefers-color-scheme: light)" srcset="docs/assets/banner-claro.webp">
    <img alt="NexOS" src="docs/assets/banner-oscuro.webp" width="800">
  </picture>
</p>

<h3 align="center">El sistema operativo que se maneja pidiendo.</h3>
<p align="center">Un equipo de agentes de IA maneja tu PC, por texto, voz o gestos. También sin internet.</p>

<p align="center">
  <a href="https://sourceforge.net/projects/nexos-os/files/preview/"><img alt="Descargar la ISO" src="https://img.shields.io/badge/Descargar-F97316?style=for-the-badge&labelColor=0B1320"></a>
  <a href="https://nexos.agentesnexo.com"><img alt="Web" src="https://img.shields.io/badge/Web-1E3350?style=for-the-badge&labelColor=0B1320"></a>
  <a href="LICENSE"><img alt="Licencia: Apache 2.0" src="https://img.shields.io/badge/Apache_2.0-1E3350?style=for-the-badge&labelColor=0B1320"></a>
  <a href="https://github.com/demianolmedo/nexos-os/releases/tag/v0.1.1-preview"><img alt="Versión 0.1.1-preview" src="https://img.shields.io/badge/v0.1.1--preview-1E3350?style=for-the-badge&labelColor=0B1320"></a>
  <a href="README.md"><img alt="Read in English" src="https://img.shields.io/badge/English-1E3350?style=for-the-badge&labelColor=0B1320"></a>
</p>

> [!WARNING]
> **Versión pública preliminar (v0.1.1-preview), todavía en pruebas.** Pruébala primero en una máquina virtual o en un equipo de repuesto, y respalda tus datos antes de instalarla junto a otro sistema. Qué está probado y qué no: [SECURITY.es.md](SECURITY.es.md#limitaciones-conocidas).

<p align="center"><a href="SECURITY.es.md">Seguridad</a> · <a href="ARQUITECTURA.es.md">Arquitectura</a> · <a href="TESTING.es.md">Cómo verificar</a> · <a href="CONTRIBUTING.es.md">Cómo contribuir</a> · <a href="CHANGELOG.md">Cambios</a></p>
<p align="center"><a href="https://github.com/demianolmedo/nexos-os/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/demianolmedo/nexos-os/actions/workflows/ci.yml/badge.svg?branch=main"></a> <a href="https://scorecard.dev/viewer/?uri=github.com/demianolmedo/nexos-os"><img alt="OpenSSF Scorecard" src="https://api.scorecard.dev/projects/github.com/demianolmedo/nexos-os/badge"></a></p>

<p align="center">
  <img alt="El escritorio de NexOS con la isla abierta: Nexo ordena Descargas, les escribe al operador y al investigador y comprueba el resultado" src="docs/assets/portada.webp" width="820">
</p>
<p align="center"><sub>Interfaz real de NexOS; pedido de ejemplo. Hoy NexOS habla español; el instalador también ofrece inglés (Estados Unidos) como idioma del sistema.</sub></p>

<table>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/assets/isla.webp" width="260" alt="La isla"><br>
      <b>La isla</b><br>
      <sub>Escribe o habla y mira cada paso. Super+Espacio.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/agentes.webp" width="260" alt="Un equipo de agentes"><br>
      <b>Un equipo de agentes</b><br>
      <sub>Nexo coordina; cada agente con sus skills, apps y permisos.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/vigia.webp" width="260" alt="Nexo sabe lo que pasa"><br>
      <b>Nexo sabe lo que pasa</b><br>
      <sub>El vigía anota la máquina, en el equipo. Lo ves y lo borras.</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/assets/motores.webp" width="260" alt="Motores y modelos"><br>
      <b>Motores y modelos</b><br>
      <sub>Local, Claude Code, Codex o el servidor de tu empresa.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/local.webp" width="260" alt="IA local sin internet"><br>
      <b>IA local sin internet</b><br>
      <sub>qwen3.5:4b viene en la ISO y contesta sin red.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/memoria.webp" width="260" alt="Memoria y cerebro"><br>
      <b>Memoria y cerebro</b><br>
      <sub>Una memoria para todos los motores; tus notas en ~/Cerebro.</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/assets/control.webp" width="260" alt="Control del equipo"><br>
      <b>Control del equipo</b><br>
      <sub>Apps, archivos, navegador y ventanas, por la vía más directa.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/voz.webp" width="260" alt="Voz"><br>
      <b>Voz</b><br>
      <sub>whisper.cpp y Piper en el equipo. "Hola Nexo" es opcional.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/gestos.webp" width="260" alt="Gestos con la cámara"><br>
      <b>Gestos con la cámara</b><br>
      <sub>Ventanas, música, volumen y cerrar, con la mano. Apagados de fábrica.</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/assets/capacidades.webp" width="260" alt="Capacidades a pedido"><br>
      <b>Capacidades a pedido</b><br>
      <sub>Skills, conectores y apps del catálogo de la imagen.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/seguridad.webp" width="260" alt="Jaula y frenos"><br>
      <b>Jaula y frenos</b><br>
      <sub>Los motores corren en bubblewrap; lo delicado te pregunta antes.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/deshacer.webp" width="260" alt="Comprobado y con Deshacer"><br>
      <b>Comprobado y con Deshacer</b><br>
      <sub>Hecho solo si una herramienta lo confirma. Cada pedido se deshace.</sub>
    </td>
  </tr>
  <tr>
    <td width="33%" valign="top">
      <img src="docs/assets/instalador.webp" width="260" alt="Instala sin internet"><br>
      <b>Instala sin internet</b><br>
      <sub>Cuatro preguntas, sin comandos, al lado de Windows si quieres.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/escritorio.webp" width="260" alt="El escritorio"><br>
      <b>El escritorio</b><br>
      <sub>XFCE negro mate, la isla arriba y el dock abajo.</sub>
    </td>
    <td width="33%" valign="top">
      <img src="docs/assets/codigo.webp" width="260" alt="Código abierto"><br>
      <b>Código abierto</b><br>
      <sub>Apache 2.0, sobre NixOS. La marca NexOS queda reservada.</sub>
    </td>
  </tr>
</table>

<details>
<summary><b>Instalar en 3 pasos</b> · requisitos · SHA-256</summary>
<br>

<ol>
  <li>Descarga la ISO (7,1 GB) de <a href="https://sourceforge.net/projects/nexos-os/files/preview/">SourceForge</a>.</li>
  <li>Grábala en una memoria USB de 16 GB con <a href="https://etcher.balena.io">balenaEtcher</a> (o Rufus, "Discos").</li>
  <li>Arranca desde la memoria USB y responde cuatro preguntas: idioma, nombre, contraseña y disco. 20 a 30 minutos, sin comandos, con o sin internet.</li>
</ol>

<table>
  <tr><th align="left">Requisitos</th><th></th></tr>
  <tr><td>Equipo</td><td>PC de 64 bits (x86_64)</td></tr>
  <tr><td>Memoria</td><td>8 GB de RAM</td></tr>
  <tr><td>Arranque</td><td>UEFI o BIOS</td></tr>
  <tr><td>Disco</td><td>32 GB, o 40 GB libres al lado de Windows (UEFI)</td></tr>
  <tr><td>Memoria USB</td><td>16 GB</td></tr>
  <tr><td>Archivo</td><td><code>nexos-instalador-6a21c0e.iso</code> · 7.145.994.240 bytes</td></tr>
  <tr><td>SHA-256</td><td><code>26bd7690b505627e7a49400efac73df30ea7a95fe210a7f227ee45bf7d93e5f9</code></td></tr>
</table>

Opcional: comprobar la descarga (el resultado tiene que ser igual al SHA-256):

```
sha256sum nexos-instalador-6a21c0e.iso                          # Linux
shasum -a 256 nexos-instalador-6a21c0e.iso                     # macOS
Get-FileHash nexos-instalador-6a21c0e.iso -Algorithm SHA256    # Windows (PowerShell)
```

</details>

<details>
<summary><b>Todo lo que hace NexOS</b>, en detalle</summary>
<br>

La gestión vive en la **app Agentes**; la **isla** es lo rápido, a un toque.

#### La isla
- Arriba al centro. Super+Espacio la abre o la achica, Super+Mayús+Espacio la abre escuchando y Esc vuelve.
- Escribes o hablas, y ves los pasos y una línea de **Comprobado** que arma el sistema con el resultado de cada
  herramienta, no con lo que dice el modelo.
- Tarjetas para confirmar lo que importa: instalar, quitar, darle algo a un agente.
- Los avisos graves en una línea, con "Ver", que abre la app Agentes en el lugar justo.
- "Más": tres interruptores (escucha "Hola Nexo", responder hablando y gestos con la cámara), conversación nueva y
  Ajustes de NexOS (voz, gestos y apariencia).
- Las últimas 5 conversaciones, con "Ver todo" hacia la app.
- El selector de motor y de modelo.

#### Agentes: un equipo, cada uno con lo suyo
- Cuatro agentes de fábrica: **Nexo**, que coordina, y un investigador, un programador y un operador que trabajan a
  pedido. Se pueden crear, editar y duplicar agentes.
- Cada agente tiene sus capacidades: skills, conectores y apps. Instalar, quitar, activar y desactivar, con su avance; lo
  que se quita vale desde el próximo turno de ese agente.
- Cada cambio pasa por tu sí en una tarjeta de la isla, verificado por el sistema.
- En la ficha de Nexo, "Lo que sabe del equipo": la bitácora de la máquina, su interruptor y borrar lo anotado.
- La memoria, las cuentas y el historial completo.

#### Motores y modelos
- **Local:** Ollama con `qwen3.5:4b`, que viene en la ISO. Funciona sin internet desde el primer minuto.
- **Claude Code y Codex:** con la cuenta de quien los usa. Se descargan cuando los eliges y se inicia sesión sin terminal.
- **El servidor de tu empresa:** Ollama o compatible con OpenAI. La clave queda cifrada con systemd-creds, atada a este
  equipo y a esta cuenta.
- Eliges el modelo dentro de cada motor; en el Local, descargas y borras modelos, con un tope en el disco.
- Todos los motores comparten las mismas herramientas y la misma memoria; al cambiar de motor, el contexto pasa al
  siguiente.

#### Control del equipo
- **Órdenes directas:** lo común y corto se resuelve sin pasar por ningún motor.
- **La escalera:** primero las herramientas propias (abrir una app, volumen, música, abrir un sitio); después el archivo
  (Word, planillas, presentaciones y PDF; fotos con ImageMagick; Blender sin ventana); después los controles de la
  ventana, por la accesibilidad del sistema; después los atajos de teclado; y al final, la captura y el mouse.
- **El navegador de NexOS:** Chromium con su propio perfil, manejado por CDP (pestañas, leer, clic, escribir) sin
  ningún puerto abierto.
- Lo que suena, lo que hay abierto o corriendo, las ventanas, el fondo de pantalla, y escribir en la ventana que tenías
  antes de abrir la isla.
- Instalar y quitar apps con NixOS, una generación a la vez y con la opción de cancelar.
- Cada herramienta contesta **HECHO** o **NO SE PUDO**, con el dato comprobado.
- **Skills de fábrica:** archivos, documentos, imágenes, Blender, menús y diálogos, correo (Gmail u Outlook en la web;
  enviar siempre pide confirmación) y control total.
- **Capacidades a pedido**, de un catálogo que viene en la imagen: LibreOffice, Blender y su conector oficial, GIMP,
  Inkscape, Firefox con su conector y sus skills, Obsidian con sus skills y mpv. Nada se instala sin tu sí.

#### Voz, en el equipo
- Lo que dices se transcribe con whisper.cpp, en la máquina.
- Respuesta hablada opcional, con Piper (voz en español de México).
- Escucha "Hola Nexo", opcional y apagada de fábrica: Vosk detecta la frase en el equipo y whisper confirma. Con
  cancelación de eco (PipeWire), te escucha aunque NexOS esté hablando. Super+Mayús+M la pausa.

#### Gestos con la cámara
- Apagados de fábrica: sin proceso y sin cámara.
- Activados: la palma cambia de ventana, dos dedos manejan la música, el pulgar el volumen y el puño cierra la ventana.
- Familias opcionales: mover la ventana con la pinza, desplazar con dos dedos y atajos contando dedos (uno, tres o
  cuatro).
- Una guía para practicar cada gesto antes de activarlo y un mini visor. Super+Mayús+G los pausa; se pausan solos con
  batería, al bloquear o al cerrar la tapa.
- El motor de gestos (MediaPipe) corre sin red y sin poder escribir en el disco.

#### Memoria y cerebro
- Memoria común con el núcleo `eco-nucleo` (Apache-2.0): la memoria de cada agente, un
  buscador local y tus notas en `~/Cerebro`, que se abren con cualquier editor u Obsidian. Arranca vacía: no trae datos
  de nadie.
- Antes de cada pedido se arma el contexto; después, el turno queda anotado, sea cual sea el motor.

#### El vigía: Nexo sabe lo que pasa en la máquina
- Escucha el registro del sistema, los dispositivos, la red, las ventanas (la clase, nunca el título) y las
  instalaciones, y lo anota en el equipo (30 días, 50 MB).
- Activo de fábrica; el interruptor y "Borrar lo anotado" están en la app Agentes.
- La actividad la ve solo Nexo; los otros agentes reciben solo los problemas que los afectan.

#### Seguridad
- **Jaula:** Claude, Codex y la terminal del Local corren dentro de bubblewrap. Ven tus carpetas, el cerebro y el
  sistema de solo lectura, y nada más.
- **Frenos:** antes de cada herramienta; lo delicado (subir datos, credenciales, sudo, borrar en masa) te pregunta en la
  isla.
- **Zonas protegidas:** las llaves, la bitácora, las credenciales y el código del sistema no se tocan sin ti.
- Las herramientas de pantalla no escriben en una terminal, en el diálogo de ejecutar ni en lo que crea atajos o
  lanzadores.
- **Conectores aislados,** con versión fija y solo las herramientas aprobadas; una nueva o cambiada espera tu OK.
- Lo que viene de una página es un dato, no una orden.
- **Deshacer:** cada pedido guarda un punto de restauración (btrfs) del sistema, la casa y la memoria. La limpieza
  semanal no borra los que sirven para deshacer.
- El flake del sistema es de root; los cambios de desarrollo entran solo firmados.
- **Los límites conocidos** y la evidencia (código y pruebas) de cada una de estas afirmaciones: [SECURITY.es.md](SECURITY.es.md).

#### Escritorio
- XFCE, fondo negro mate con la marca, barra de arriba de 32 px y dock abajo. Vidrio opcional (picom) y una sugerencia
  si el equipo se pone lento.

</details>

## Cómo se arma (para quien desarrolla)

Con Nix y flakes:
```
nix build ./flake#iso                                   # la ISO con el instalador
sudo nixos-rebuild switch --flake ./flake#ejemplo-vm    # en un equipo con NixOS, partiendo del host de ejemplo
```
Para tu propio sistema, importa `nixosModules.default` del flake.

`nix flake check` corre el control de lo público (`publicar/control.py`): falla si encuentra claves, direcciones, rutas personales, correos o llaves. Las excepciones van en `publicar/excepciones.txt`, cada una con su motivo.

Cada push corre en el CI las pruebas del panel, las de Python y la búsqueda de claves. Las pruebas en VM de NixOS (la jaula y el vigía), cómo comprobar el SHA-256 de la ISO y cómo rearmarla: [TESTING.es.md](TESTING.es.md). Cómo encajan las piezas: [ARQUITECTURA.es.md](ARQUITECTURA.es.md).

## Licencia

Apache 2.0 (ver `LICENSE` y `NOTICE`). Las marcas AgentesNexo y NexOS no se ceden: un derivado puede decir que se basa en NexOS, pero no presentarse como NexOS. Proyecto abierto de [AgentesNexo](https://agentesnexo.com).
