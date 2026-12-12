# Arquitectura de NexOS

[English](ARCHITECTURE.md)

> **Versión pública preliminar (v0.1.1-preview), todavía en pruebas.** Esta página describe el código de este repositorio. Cada pieza enlaza al archivo que la implementa. Las propiedades de seguridad y sus pruebas están en [SECURITY.es.md](SECURITY.es.md).

NexOS es una configuración de NixOS (un flake) más un panel local que deja que agentes de IA manejen el escritorio cuando la persona lo pide. Todo está declarado en Nix: el sistema, los servicios, las pruebas y la ISO del instalador.

## Las piezas de un vistazo

```mermaid
flowchart LR
  subgraph Persona["Sesión de la persona (servicios de usuario)"]
    Isla["Isla<br/>ventana de Chromium"]
    Panel["Servidor del panel<br/>Node.js, 127.0.0.1:8765<br/>nexos-panel.service"]
    Oido["Voz: 'Hola Nexo'<br/>nexos-oido.service"]
    Gestos["Gestos (cámara)<br/>flake/gestos"]
    Vigia["Vigía de la máquina<br/>nexos-vigia.service"]
    Eco["Núcleo 'eco' (memoria, agentes,<br/>app Agentes)<br/>nexos-agentes-servicio"]
    subgraph Jaula["Jaula de los motores (bubblewrap)"]
      Motor["Motor: Claude Code, Codex<br/>o la terminal del Local"]
    end
    Puente["Puente MCP del turno<br/>puente-mcp.ts"]
    Conector["Conectores (MCP)<br/>con su propio bubblewrap"]
  end
  subgraph Root["Root (servicios del sistema, sudo sin clave para dos ayudantes)"]
    Apply["nexos-apply<br/>instalar / quitar / actualizar"]
    Snap["nexos-snapshot<br/>puntos de Deshacer (btrfs)"]
    Flake["/etc/nexos/flake<br/>flake del sistema, de root"]
    Ollama["ollama.service<br/>modelos locales"]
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
  Panel -->|"orden aprobada"| Apply
  Panel --> Snap
  Apply --> Flake
  Panel --> Ollama
```

## Las piezas en texto

| Pieza | Qué hace | Dónde |
|---|---|---|
| Módulo de NixOS | Importa todo lo de abajo y fija la base (usuarios, `sudo` con clave para `wheel`, limpieza, reloj) | [`flake/nexos.nix`](flake/nexos.nix) |
| Flake | Entradas fijadas en `flake.lock`; salidas: `nixosModules.default`, `nixosConfigurations.ejemplo-vm`, la ISO del instalador y los `checks` | [`flake/flake.nix`](flake/flake.nix), [`flake/flake.lock`](flake/flake.lock) |
| Servidor del panel | Servidor Node.js en `127.0.0.1:8765` (sin dependencias de npm). Recibe los pedidos de la isla, la voz y los gestos, corre motores, herramientas y órdenes, y guarda el historial | [`main.ts`](flake/panel/servidor/main.ts), módulo en [`flake/panel.nix`](flake/panel.nix) |
| Isla | La interfaz en pantalla (una ventana de Chromium que apunta al panel). Tiene la única clave que contesta tarjetas de aprobación | [`flake/panel/ui/`](flake/panel/ui/), claves en [`acceso.ts`](flake/panel/servidor/acceso.ts) |
| Motores | Claude Code, Codex y el modelo local (Ollama) detrás de una sola interfaz | [`flake/panel/servidor/motores/`](flake/panel/servidor/motores/) |
| Jaula de los motores | bubblewrap y Landlock alrededor de cada motor | [`jaula.ts`](flake/panel/servidor/jaula.ts), [`nexos-candado.py`](flake/panel/scripts/nexos-candado.py) |
| Herramientas de NexOS (MCP "nexos") | Abrir apps y enlaces, ventanas, pestañas, música y video, volumen, archivos, pedidos de instalar | [`mcp.ts`](flake/panel/servidor/mcp.ts), [`herramientas.ts`](flake/panel/servidor/herramientas.ts), [`control.ts`](flake/panel/servidor/control.ts), [`navegador.ts`](flake/panel/servidor/navegador.ts) |
| Puente MCP | Un socket por turno que le muestra al motor encerrado solo los servidores MCP de ese turno | [`puente-mcp.ts`](flake/panel/servidor/puente-mcp.ts) |
| Núcleo "eco" | La memoria común ("cerebro"), los agentes, sus capacidades y la app Agentes. Viene del repositorio aparte [eco-nucleo](https://github.com/demianolmedo/eco-nucleo), fijado por commit | [`flake/eco.nix`](flake/eco.nix), [`flake/eco-cli.nix`](flake/eco-cli.nix), cliente del panel en [`eco.ts`](flake/panel/servidor/eco.ts) |
| Capacidades y catálogo | Apps, skills y conectores que se pueden instalar, con versiones fijas; solicitudes, tarjetas y órdenes | [`flake/catalogo/`](flake/catalogo/), [`capacidades.ts`](flake/panel/servidor/capacidades.ts), [`capacidades-ordenes.ts`](flake/panel/servidor/capacidades-ordenes.ts), [`ejecutar-ordenes.ts`](flake/panel/servidor/ejecutar-ordenes.ts) |
| Aprobaciones | La tarjeta, el "sí" de la persona (una vez, 2 minutos, la huella exacta) y el socket por el que pregunta el núcleo | [`aprobaciones.ts`](flake/panel/servidor/aprobaciones.ts), [`tarjeta-solicitud.ts`](flake/panel/servidor/tarjeta-solicitud.ts), [`puerta-nucleo.ts`](flake/panel/servidor/puerta-nucleo.ts) |
| Conectores | Servidores MCP de terceros que se lanzan por el puente `nexos-conector`, en bubblewrap con el encierro de fondo de la jaula más lo que declara su entrada del catálogo (casa, carpetas, red) | [`puente-conector.ts`](flake/panel/servidor/puente-conector.ts), [`flake/conectores/`](flake/conectores/) |
| Ayudantes de root | `nexos-apply` (instalar, quitar, actualizar, paquetes firmados) y `nexos-snapshot` (puntos de Deshacer) | [`nexos-apply.py`](flake/panel/scripts/nexos-apply.py), [`nexos-snapshot.py`](flake/panel/scripts/nexos-snapshot.py), [`restauracion.ts`](flake/panel/servidor/restauracion.ts) |
| Flake del sistema | El flake desde el que se reconstruye la máquina, de root, en `/etc/nexos/flake` | [`flake/flake-sistema.nix`](flake/flake-sistema.nix), [`nexos-flake-sistema.py`](flake/panel/scripts/nexos-flake-sistema.py) |
| Vigía de la máquina | Anota los eventos del sistema para que el agente coordinador sepa qué pasó | [`flake/vigia.nix`](flake/vigia.nix), [`nexos-vigia.py`](flake/panel/scripts/nexos-vigia.py), [`maquina.ts`](flake/panel/servidor/maquina.ts) |
| Voz | La palabra de activación "Hola Nexo", voz a texto (whisper) y respuestas (Piper), en español | [`flake/oido.nix`](flake/oido.nix), [`oido.ts`](flake/panel/servidor/oido.ts), [`nexos-oido.py`](flake/panel/scripts/nexos-oido.py) |
| Gestos | Gestos de la mano con la cámara | [`flake/gestos/`](flake/gestos/), [`gestos.ts`](flake/panel/servidor/gestos.ts) |
| Escritorio | Tema de XFCE, compositor, dock y estilo de la isla | [`flake/escritorio.nix`](flake/escritorio.nix), [`flake/escritorio/`](flake/escritorio/) |
| Instalador | ISO con instalador gráfico que funciona sin internet | [`flake/instalador/grafico/`](flake/instalador/grafico/) |

## Qué pasa con un pedido

Ejemplo: la persona escribe "instala LibreOffice" en la isla.

1. **La isla manda el texto** al panel por `127.0.0.1` con su clave de la ventana ([`main.ts`](flake/panel/servidor/main.ts), claves en [`acceso.ts`](flake/panel/servidor/acceso.ts)).
2. **El panel crea un pedido** ([`pedidos.ts`](flake/panel/servidor/pedidos.ts)). Las órdenes directas simples ("pausa", "volumen 30") se resuelven sin modelo ([`ordenes.ts`](flake/panel/servidor/ordenes.ts)). Si no, el panel elige el motor y el modelo ([`selector.ts`](flake/panel/servidor/selector.ts), [`modelos.ts`](flake/panel/servidor/modelos.ts)) y suma el contexto de la memoria del núcleo ([`eco.ts`](flake/panel/servidor/eco.ts)). Solo el agente coordinador (Nexo) recibe además el resumen de la máquina ([`maquina.ts`](flake/panel/servidor/maquina.ts)).
3. **El motor arranca dentro de la jaula** ([`jaula.ts`](flake/panel/servidor/jaula.ts)) y llega a las herramientas solo por el puente MCP del turno ([`puente-mcp.ts`](flake/panel/servidor/puente-mcp.ts)): las de NexOS, la memoria del núcleo y los conectores que ese agente puede usar ([`asignadas.ts`](flake/panel/servidor/asignadas.ts)).
4. **Todo lo que cambia el sistema pasa a ser una solicitud del núcleo.** El panel arma la tarjeta con los datos (no con un texto libre) y la isla la muestra ([`tarjeta-solicitud.ts`](flake/panel/servidor/tarjeta-solicitud.ts)). La persona toca Sí o No.
5. **Con el "sí" verificado** ([`aprobaciones.ts`](flake/panel/servidor/aprobaciones.ts)), el panel ejecuta la orden ([`ejecutar-ordenes.ts`](flake/panel/servidor/ejecutar-ordenes.ts)): saca un punto de Deshacer ([`restauracion.ts`](flake/panel/servidor/restauracion.ts) → `nexos-snapshot`) y llama a `sudo nexos-apply`, que valida los nombres y reconstruye el sistema desde el flake de root como una generación nueva de NixOS ([`nexos-apply.py`](flake/panel/scripts/nexos-apply.py)). Los cambios van de a uno, en una cola ([`cola-sistema.ts`](flake/panel/servidor/cola-sistema.ts)).
6. **El resultado se comprueba, no se supone.** Las herramientas contestan `HECHO` o `NO SE PUDO`, y la isla muestra una línea "Comprobado" con lo que de verdad se verificó ([`comprobado.ts`](flake/panel/servidor/comprobado.ts)).
7. **El pedido se guarda** en el historial ([`registro.ts`](flake/panel/servidor/registro.ts)) y la isla se actualiza por eventos del servidor ([`eventos.ts`](flake/panel/servidor/eventos.ts)). Deshacer está disponible desde la isla.

## Dónde se guardan los datos

| Datos | Ruta | Quién los lee |
|---|---|---|
| Raíz del núcleo: cerebro común, agentes, sus memorias, archivos compartidos, solicitudes, conversaciones, llave de la persona | `/var/lib/nexos/eco/<usuario>/` (dentro del subvolumen btrfs `/var/lib/nexos/eco`, así Deshacer la cubre) | La persona y el núcleo. Dentro de la jaula solo existen `cerebro/` (lectura y escritura) y `agentes/`, `claude/`, `compartido/`, `panel/` (solo lectura); la llave, la bitácora, el registro y las conversaciones no ([`jaula.ts:62-67`](flake/panel/servidor/jaula.ts#L62-L67)) |
| Bitácora de la máquina | `<raíz del núcleo>/panel/maquina/` (0750 / 0640), 30 días o 50 MB | La persona, el núcleo y el agente coordinador |
| Historial del panel | `~/.local/state/nexos/audit/` (90 días, 50 MB) | La persona (no se ve dentro de la jaula) |
| Claves y sockets del panel | `$XDG_RUNTIME_DIR/nexos/` (solo en memoria) | Los procesos de la persona; la jaula de los motores ve solo la clave de los motores, los conectores no ven nada |
| Inventario y datos locales | `~/.local/share/nexos/` | La persona; el inventario es de solo lectura dentro de la jaula |
| Sesiones de los motores | `~/.claude`, `~/.codex` | La persona y ese motor |
| Puntos de Deshacer | `/.snapshots/nexos/<id>/` (instantáneas btrfs de solo lectura), se guardan 30 | Root |
| Flake del sistema y lista de apps | `/etc/nexos/flake/` (de root) | Todos leen; solo root escribe |
| Modelos locales | El almacén de Ollama (`ollama.service`) | Servicio del sistema |

## Servicios de systemd

| Unidad | Tipo | Dónde |
|---|---|---|
| `nexos-panel` | usuario | [`panel.nix:333`](flake/panel.nix#L333) |
| `nexos-inventario` (+ timer) | usuario | [`panel.nix:346`](flake/panel.nix#L346) |
| `nexos-modelos` | usuario | [`panel.nix:362`](flake/panel.nix#L362) |
| `nexos-agentes-servicio`, `nexos-eco-iniciar` y los timers del núcleo | usuario | [`eco.nix`](flake/eco.nix), [`eco-cli.nix`](flake/eco-cli.nix) |
| `nexos-vigia` | usuario | [`vigia.nix:15`](flake/vigia.nix#L15) |
| `nexos-oido`, `nexos-oido-eco` | usuario | [`oido.nix`](flake/oido.nix) |
| `nexos-picom`, `nexos-vidrio` | usuario | [`escritorio.nix`](flake/escritorio.nix) |
| `ollama` | sistema | [`panel.nix:256`](flake/panel.nix#L256) |
| `nexos-apply-revisar` | sistema | [`panel.nix:323`](flake/panel.nix#L323) |
| `nexos-flake-sistema` | sistema | [`flake-sistema.nix:31`](flake/flake-sistema.nix#L31) |
| `nexos-limpieza` (+ timer semanal) | sistema | [`nexos.nix:57`](flake/nexos.nix#L57) |
| `nexos-reloj-local` | sistema | [`nexos.nix:109`](flake/nexos.nix#L109) |

## Documentos de diseño

Las especificaciones públicas están en [`especificaciones/`](especificaciones/). Cómo correr las pruebas y rearmar la ISO: [TESTING.es.md](TESTING.es.md).
