# Design specifications / Especificaciones de diseño

These are the design documents NexOS was built from, in Spanish (the language the project is developed in). They are dated snapshots: the code is the source of truth, and [ARCHITECTURE.md](../ARCHITECTURE.md) and [SECURITY.md](../SECURITY.md) describe the current state.

Estos son los documentos de diseño con los que se construyó NexOS, en español. Son fotos con fecha: el código manda, y [ARQUITECTURA.es.md](../ARQUITECTURA.es.md) y [SECURITY.es.md](../SECURITY.es.md) describen el estado actual.

| Document / Documento | What it covers / Qué cubre |
|---|---|
| [control-total-spec.md](control-total-spec.md) | Full control of the desktop: tools, direct orders, the "Comprobado" line, web pages treated as data and the actions that always ask first / Control total del escritorio: herramientas, órdenes directas, la línea "Comprobado", las páginas como dato y lo que siempre pregunta |
| [flake-del-sistema.md](flake-del-sistema.md) | Why the system flake belongs to root and how signed updates enter / Por qué el flake del sistema es de root y cómo entran las actualizaciones firmadas |

**Not published yet / Todavía sin publicar:** the specifications of the shared memory ecosystem, the island and dock (v3), the camera gestures, the machine watcher, voice, the local engine and model selection. They still contain internal notes from development and will be published once they are cleaned. Their behavior is described, with links to the code, in ARCHITECTURE.md and SECURITY.md.

Las especificaciones del ecosistema de memoria común, la isla y el dock (v3), los gestos con cámara, el vigía, la voz, el motor local y la elección de modelo todavía tienen notas internas del desarrollo; se publican cuando estén limpias. Lo que hacen está descrito, con enlaces al código, en ARQUITECTURA.es.md y SECURITY.es.md.
