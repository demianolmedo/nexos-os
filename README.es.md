# NexOS

**El sistema operativo que se maneja pidiendo.** Linux nativo de IA, sobre NixOS. Le pedís al equipo lo que querés, por
texto, por voz o con gestos, y un equipo de agentes lo hace: abre, instala, configura y busca, con Deshacer para cada
pedido. Proyecto abierto de [AgentesNexo](https://agentesnexo.com), bajo la Licencia Apache 2.0.

Página: [nexos.agentesnexo.com](https://nexos.agentesnexo.com) · [English](README.md)

> Hoy NexOS habla castellano: la isla, los agentes y la voz. El instalador también ofrece inglés (Estados Unidos) como
> idioma del sistema.

## Descargar

| | |
|---|---|
| Archivo | `nexos-instalador-4bb0c99.iso` |
| Tamaño | 7.145.994.240 bytes (7,1 GB) |
| Descarga | https://sourceforge.net/projects/nexos-os/files/preview/ |
| SHA-256 | `5f7bc9802e7baa6ee7781318151ae198eb0157708555653ee0a938d1fb813673` |

**Requisitos:** una PC de 64 bits (x86_64) con 8 GB de RAM, arranque UEFI o BIOS y un disco de 32 GB (o 40 GB libres
para instalarlo al lado de Windows, con UEFI). Un pendrive de 16 GB.

## Cómo se instala

Sin escribir ningún comando:

1. Bajá la ISO.
2. Grabala en un pendrive de 16 GB con [balenaEtcher](https://etcher.balena.io) o la herramienta que uses (Rufus,
   "Discos").
3. Arrancá el equipo desde el pendrive. Se abre el instalador, a pantalla completa.
4. Contestá cuatro preguntas: idioma y país, tu nombre, una contraseña y dónde va NexOS (todo un disco, o el espacio
   libre al lado de Windows). Si no hay red, te pide el WiFi; sin internet también instala: la ISO trae el sistema y la
   IA local.
5. Tarda entre 20 y 30 minutos. Al terminar, sacá el pendrive y reiniciá.

<details>
<summary>Opcional: comprobar la descarga</summary>

El resultado tiene que ser igual al SHA-256 de arriba.

- Linux: `sha256sum nexos-instalador-4bb0c99.iso`
- macOS: `shasum -a 256 nexos-instalador-4bb0c99.iso`
- Windows (PowerShell): `Get-FileHash nexos-instalador-4bb0c99.iso -Algorithm SHA256`

</details>

## Qué trae

La gestión vive en la **app Agentes**; la **isla** es lo rápido, a un toque.

### La isla
- Arriba al centro. Super+Espacio la abre o la achica, Super+Mayús+Espacio la abre escuchando y Esc vuelve.
- Escribís o hablás, y ves los pasos y una línea de **Comprobado** que arma el sistema con el resultado de cada
  herramienta, no con lo que dice el modelo.
- Tarjetas para confirmar lo que importa: instalar, quitar, darle algo a un agente.
- Los avisos graves en una línea, con "Ver", que abre la app Agentes en el lugar justo.
- "Más": tres interruptores (escucha "Hola Nexo", responder hablando y gestos con la cámara), conversación nueva y
  Ajustes de NexOS (voz, gestos y apariencia).
- Las últimas 5 conversaciones, con "Ver todo" hacia la app.
- El selector de motor y de modelo.

### Agentes: un equipo, cada uno con lo suyo
- Cuatro agentes de fábrica: **Nexo**, que coordina, y un investigador, un programador y un operador que trabajan a
  pedido. Se pueden crear, editar y duplicar agentes.
- Cada agente tiene sus capacidades: skills, conectores y apps. Instalar, quitar, prender y apagar, con su avance; lo
  que se quita vale desde el próximo turno de ese agente.
- Cada cambio pasa por tu sí en una tarjeta de la isla, verificado por el sistema.
- En la ficha de Nexo, "Lo que sabe del equipo": la bitácora de la máquina, su interruptor y borrar lo anotado.
- La memoria, las cuentas y el historial completo.

### Motores y modelos
- **Local:** Ollama con `qwen3.5:4b`, que viene en la ISO. Funciona sin internet desde el primer minuto.
- **Claude Code y Codex:** con la cuenta de quien los usa. Se bajan cuando los elegís y se inicia sesión sin terminal.
- **El servidor de tu empresa:** Ollama o compatible con OpenAI. La clave queda cifrada con systemd-creds, atada a este
  equipo y a esta cuenta.
- Elegís el modelo dentro de cada motor; en el Local, bajás y borrás modelos, con un tope en el disco.
- Todos los motores comparten las mismas herramientas y la misma memoria; al cambiar de motor, el contexto pasa al
  siguiente.

### Control del equipo
- **Órdenes directas:** lo común y corto se resuelve sin pasar por ningún motor.
- **La escalera:** primero las herramientas propias (abrir una app, volumen, música, abrir un sitio); después el archivo
  (Word, planillas, presentaciones y PDF; fotos con ImageMagick; Blender sin ventana); después los controles de la
  ventana, por la accesibilidad del sistema; después los atajos de teclado; y al final, la captura y el mouse.
- **El navegador de NexOS:** Chromium con su propio perfil, manejado por CDP (pestañas, leer, clic, escribir) sin
  ningún puerto abierto.
- Lo que suena, lo que hay abierto o corriendo, las ventanas, el fondo de pantalla, y escribir en la ventana que tenías
  antes de abrir la isla.
- Instalar y quitar apps con NixOS, de a una generación por vez y con la opción de cancelar.
- Cada herramienta contesta **HECHO** o **NO SE PUDO**, con el dato comprobado.
- **Skills de fábrica:** archivos, documentos, imágenes, Blender, menús y diálogos, correo (Gmail u Outlook en la web;
  mandar pide confirmación siempre) y control total.
- **Capacidades a pedido**, de un catálogo que viene en la imagen: LibreOffice, Blender y su conector oficial, GIMP,
  Inkscape, Firefox con su conector y sus skills, Obsidian con sus skills y mpv. Nada se instala sin tu sí.

### Voz, en el equipo
- Lo que decís se transcribe con whisper.cpp, en la máquina.
- Respuesta hablada opcional, con Piper (voz en castellano de México).
- Escucha "Hola Nexo", opcional y apagada de fábrica: Vosk detecta la frase en el equipo y whisper confirma. Con
  cancelación de eco (PipeWire), te escucha aunque NexOS esté hablando. Super+Mayús+M la pausa.

### Gestos con la cámara
- Apagados de fábrica: sin proceso y sin cámara.
- Prendidos: la palma cambia de ventana, dos dedos manejan la música, el pulgar el volumen y el puño cierra la ventana.
- Familias opcionales: mover la ventana con la pinza, desplazar con dos dedos y atajos contando dedos (uno, tres o
  cuatro).
- Una guía para practicar cada gesto antes de prenderlo y un mini visor. Super+Mayús+G los pausa; se pausan solos con
  batería, al bloquear o al cerrar la tapa.
- El motor de gestos (MediaPipe) corre sin red y sin poder escribir en el disco.

### Memoria y cerebro
- Memoria común con el núcleo `eco-nucleo` (Apache-2.0): la memoria de cada agente, un
  buscador local y tus notas en `~/Cerebro`, que se abren con cualquier editor u Obsidian. Arranca vacía: no trae datos
  de nadie.
- Antes de cada pedido se arma el contexto; después, el turno queda anotado, sea cual sea el motor.

### El vigía: Nexo sabe lo que pasa en la máquina
- Escucha el registro del sistema, los dispositivos, la red, las ventanas (la clase, nunca el título) y las
  instalaciones, y lo anota en el equipo (30 días, 50 MB).
- Prendido de fábrica; el interruptor y "Borrar lo anotado" están en la app Agentes.
- La actividad la ve solo Nexo; los otros agentes reciben solo los problemas que los afectan.

### Seguridad
- **Jaula:** Claude, Codex y la terminal del Local corren dentro de bubblewrap. Ven tus carpetas, el cerebro y el
  sistema de solo lectura, y nada más.
- **Frenos:** antes de cada herramienta; lo delicado (subir datos, credenciales, sudo, borrar en masa) te pregunta en la
  isla.
- **Zonas protegidas:** las llaves, la bitácora, las credenciales y el código del sistema no se tocan sin vos.
- Las herramientas de pantalla no escriben en una terminal, en el diálogo de ejecutar ni en lo que crea atajos o
  lanzadores.
- **Conectores aislados,** con versión fija y solo las herramientas aprobadas; una nueva o cambiada espera tu OK.
- Lo que viene de una página es un dato, no una orden.
- **Deshacer:** cada pedido guarda un punto de restauración (btrfs) del sistema, la casa y la memoria. La limpieza
  semanal no borra los que sirven para deshacer.
- El flake del sistema es de root; los cambios de desarrollo entran solo firmados.

### Escritorio
- XFCE, fondo negro mate con la marca, barra de arriba de 32 px y dock abajo. Vidrio opcional (picom) y una sugerencia
  si el equipo se pone lento.

## Cómo se arma (para quien desarrolla)

Con Nix y flakes:
```
nix build ./flake#iso                                   # la ISO con el instalador
sudo nixos-rebuild switch --flake ./flake#ejemplo-vm    # en un equipo con NixOS, partiendo del host de ejemplo
```
Para tu propio sistema, importá `nixosModules.default` del flake.

## Antes de publicar un cambio

`nix flake check` corre el control de lo público (`publicar/control.py`): falla si encuentra claves, direcciones,
rutas personales, correos o llaves. Las excepciones van en `publicar/excepciones.txt`, cada una con su motivo.

## Licencia

Apache 2.0 (ver `LICENSE` y `NOTICE`). Las marcas AgentesNexo y NexOS no se ceden: un derivado puede decir que se basa
en NexOS, pero no presentarse como NexOS.
