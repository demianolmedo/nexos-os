# Cómo contribuir a NexOS

[English](CONTRIBUTING.md)

Gracias por tu interés. NexOS es una **primera versión pública, todavía en pruebas**, así que la ayuda más valiosa hoy es probarlo y contarnos qué pasó.

## Formas de ayudar

- **Pruébalo en tu equipo** y abre un [reporte de fallo](https://github.com/demianolmedo/nexos-os/issues/new?template=bug_report.yml) con tu equipo (modelo, RAM, UEFI o BIOS, GPU), los pasos, qué esperabas y qué viste. Contar que *funciona* en un equipo también sirve: compártelo en [Discussions](https://github.com/demianolmedo/nexos-os/discussions).
- **Propón ideas** en [Discussions](https://github.com/demianolmedo/nexos-os/discussions) o con un [issue de idea](https://github.com/demianolmedo/nexos-os/issues/new?template=feature_request.yml).
- **Revisa el modelo de seguridad** de [SECURITY.es.md](SECURITY.es.md) e intenta romperlo. Las vulnerabilidades se reportan **en privado** ([cómo](SECURITY.es.md#cómo-reportar-una-vulnerabilidad)), nunca en un issue público.
- **Manda un pull request** con arreglos, pruebas y documentación.

## Antes de un pull request

1. Para algo más grande que un arreglo chico, abre antes un issue o una conversación para acordar el camino.
2. Lee [ARQUITECTURA.es.md](ARQUITECTURA.es.md) para ubicar cada pieza.
3. Suma o actualiza una prueba de lo que cambias. Los cambios de seguridad también actualizan la tabla de [SECURITY.es.md](SECURITY.es.md).
4. Corre las pruebas ([TESTING.es.md](TESTING.es.md)); el CI las vuelve a correr en tu pull request.
5. Corre `python3 publicar/control.py . --sin-historia`: nada de claves, contraseñas, datos personales, direcciones IP, rutas locales ni correos en lo que mandas.

## Convenciones

- **Idioma:** el código, sus comentarios, los mensajes de commit y la interfaz están en español (el proyecto se desarrolla en español). Los documentos principales están en inglés con su versión en español (`*.es.md`). Los pull requests y los issues pueden ir en inglés o en español.
- **Estilo del español:** latino neutro, con *tú*.
- **Nix:** todo se declara en el flake; las entradas nuevas se fijan en `flake/flake.lock`.
- **Panel:** Node.js con TypeScript que corre directo (`node --test`), sin dependencias de npm. Los procesos se lanzan siempre con una lista de argumentos, nunca por una shell.
- **Secretos:** nunca en el repositorio. El control y gitleaks corren en el CI.

## Licencia

Al contribuir aceptas que tu aporte se licencia con la [Licencia Apache 2.0](LICENSE), igual que el proyecto. Los nombres y marcas NexOS y AgentesNexo no se licencian (ver [NOTICE](NOTICE)).

## Código de conducta

Este proyecto sigue el [Contributor Covenant](CODE_OF_CONDUCT.md). Trata a los demás con respeto y aporta de forma constructiva.
