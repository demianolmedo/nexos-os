# NexOS: control total de la máquina

Fecha: 9-dic-2026. Pedido del dueño del proyecto al probar el equipo con el motor Local: "no reproduce ni entra a un link; dice que solo tiene comando para texto. Revisa que pueda saber qué está abierto en segundo plano: pestañas, ventanas, apps ejecutándose; todo el control de la máquina, sus apps y comandos." Analiza Fable; programa Opus.

Marcas: [registro] del historial de la laptop que pasó la sesión principal; [código] visto en el repo; [fuente] leído el 9-dic-2026; [estimado] criterio mío; [a verificar] lo confirma Opus en la laptop. Nada de esto se ejecutó.

## 1. Qué falló y por qué

Tres pedidos de hoy, 17:32 a 17:38 [registro]:

| Pedido | Qué hizo | Qué dijo | La causa |
|---|---|---|---|
| "abre YouTube" | `abrir_app("youtube")` no encontró ninguna app | "YouTube está abierto en tu navegador" (falso) | No hay herramienta para abrir una dirección, y nada impide que el modelo afirme lo que no pasó |
| "Abre Firefox, busca en YouTube 'Whiskey in the Jar' de Metallica y reprodúcela" | Abrió Firefox y escribió la dirección con `teclado`, sin Enter | Que lo había hecho | No puede manejar el navegador: escribe a ciegas |
| "Haz clic o reproduce el link" | Volvió a escribir la dirección | "Con las herramientas actuales solo puedo escribir texto" | No ve la página ni tiene cómo hacer clic en algo por su nombre; el Local no tiene mouse ni captura [código: `motores/local.ts`, "sin mouse ni captura"] |

Son dos problemas distintos: **faltan manos** (herramientas) y **falta honestidad forzada** (que no pueda decir "listo" si no pasó).

## 2. Las cuatro piezas que faltan

Van en el MCP común "nexos" para los cuatro motores, y en la lista corta del Local.

| Herramienta | Para qué | Con qué |
|---|---|---|
| **`abrir_url`** | Abrir una dirección o una búsqueda en el navegador | El navegador de NexOS (sección 3); si no está, `xdg-open` |
| **`medios`** | Lo que suena: estado, reproducir, pausar, siguiente, anterior | MPRIS con `playerctl` (ya está en el sistema para la escucha [código: `oido.nix`]) |
| **`que_hay`** | "¿Qué tengo abierto?" en una sola llamada | Ventanas, pestañas, medios y procesos (sección 4) |
| **`navegador`** | Pestañas y páginas: listar, abrir, enfocar, cerrar, leer, hacer clic y escribir | CDP sobre el navegador de NexOS (sección 3) |

Y tres arreglos a lo que ya existe:
- **`teclado`** acepta `enter: true`. Hoy escribió la dirección y no la envió.
- **`abrir_app`** cuando no encuentra la app y el nombre parece un sitio (YouTube, Gmail, un dominio), lo dice en el resultado: "No es una app instalada. ¿Abrirlo como sitio? Usa abrir_url".
- **`ventanas`** suma la clase y el proceso de cada ventana, para saber de qué app es.

**Pocas, a propósito.** El Local se pierde y se pone lento con muchas herramientas: cada una suma texto a cada pedido. Por eso `navegador` y `medios` son una herramienta cada una con un campo `accion`, y no diez sueltas.

## 3. El navegador

### 3.1 Recomendación: un solo navegador por defecto, Chromium, manejado por CDP

| Opción | A favor | En contra |
|---|---|---|
| **Chromium con CDP** | Ya está instalado y corriendo para la isla; CDP da pestañas, lectura de la página y clics de verdad; publica lo que suena por MPRIS | Chrome exige un perfil propio para aceptar el control remoto (abajo) |
| Firefox con WebDriver BiDi | Es el que hoy está en el dock [código: `escritorio.nix:65`] | Un segundo motor de navegador en memoria junto al de la isla; habría que escribir y probar otro protocolo |
| Los dos | Nadie pierde su navegador | Doble trabajo, doble prueba, y el modelo tiene que saber cuál hay |

**Decidido por el dueño del proyecto: Chromium es el navegador principal de NexOS,** manejado por CDP.

**Firefox sale de la imagen y queda como opcional, sin control de páginas.**
- **Por qué sacarlo:** hoy la imagen trae dos navegadores completos (`firefox` en `nexos.nix:55` y `chromium` en `panel.nix:83`) [código]. Uno solo aligera la descarga y las actualizaciones, y evita que la persona abra el que NexOS no puede manejar y crea que algo anda mal. Cuánto pesa Firefox en la imagen [a verificar con `nix path-info -S`].
- **Cómo queda para quien lo quiera:** "instala Firefox" lo suma como cualquier app. Con él NexOS abre direcciones y maneja lo que suena por MPRIS, pero no lee la página ni hace clic. La isla lo dice la primera vez: "En Firefox puedo abrir páginas y pausar; para leerlas y hacer clic, usa el navegador de NexOS".
- **Qué hay que cambiar:**
  - sacar `firefox` de los paquetes de la base;
  - en el dock, cambiar el ícono fijado de Firefox por el del navegador de NexOS (`escritorio.nix:65`);
  - que las direcciones `http` y `https` se abran con `nexos-navegador` (el manejador por defecto del sistema);
  - revisar las instrucciones y las skills que nombren a Firefox.
- **En el equipo de prueba** Firefox ya está instalado y puede tener cosas suyas (marcadores, sesiones): ahí no se quita solo. Se deja y se le avisa.

### 3.2 Cómo se conecta, y el límite de Chrome

- Desde Chrome 136, las opciones de control remoto se ignoran en el perfil por defecto: solo funcionan con `--user-data-dir` apuntando a otra carpeta. Google lo hizo porque ese canal se usaba para robar las cookies de un navegador con sesiones abiertas [fuente: https://www.thecomputron.com/blog/chrome-136-remote-debugging-default-profile y https://specterops.io/blog/2026/08/13/chrome-devtools-protocol-cookie-theft/; son artículos de terceros, no la nota de Google].
- **Por eso NexOS lanza el navegador con su propia carpeta de perfil** (`~/.local/share/nexos/navegador`), que pasa a ser el perfil de todos los días de la persona.
- **Por tubería, no por puerto:** `--remote-debugging-pipe`. Un puerto en `127.0.0.1` lo puede usar cualquier programa del equipo para leer cookies y sesiones; la tubería solo la tiene quien lanzó el navegador, que es el panel.
- **Consecuencia:** el navegador siempre lo abre el panel. El ícono del dock llama a `nexos-navegador`, que le pide al panel que lo abra (o lo trae al frente si ya está). Si la persona lo abre por otro lado, esa ventana no se puede manejar y `que_hay` lo dice.
- Que Chromium acepte la tubería con este perfil en la versión del flake [a verificar: es lo primero que se prueba].
- La isla sigue en su propio Chromium y su propio perfil: no se mezclan.

### 3.3 La herramienta `navegador`

| `accion` | Qué hace | Qué devuelve |
|---|---|---|
| `pestañas` | Lista las pestañas abiertas | Número, título, sitio, cuál está al frente y cuál suena |
| `abrir` | Abre una dirección, en pestaña nueva o en la actual | La pestaña, ya cargada, con su título |
| `enfocar` | Trae una pestaña al frente | Confirmación con el título |
| `cerrar` | Cierra una, varias o las que coinciden con un texto | Cuántas cerró y cuáles |
| `leer` | La página como texto corto: título, encabezados y **hasta 40 elementos numerados** (botones, enlaces, campos) | El esquema, no el HTML |
| `clic` | Clic en el elemento número N, o en el que tenga ese nombre | Qué cambió: dirección o título nuevos |
| `escribir` | Texto en el campo N, con Enter opcional | Lo mismo |
| `atras`, `recargar` | Navegación | Título nuevo |

- **`leer` es la vista del modelo que no ve.** Sale del árbol de accesibilidad de la página, que es texto: sirve igual para el Local y para la nube, y cuesta mucho menos que una captura.
- **Los clics van por el navegador, no por el mouse:** cuentan como una acción de la persona, así que un video arranca aunque el navegador bloquee la reproducción automática.
- Las ventanas privadas no se listan ni se manejan.

## 4. Saber qué hay abierto

`que_hay` contesta en una llamada, sin captura y sin modelo de visión:

| Bloque | Qué trae | De dónde |
|---|---|---|
| **Ventanas** | Título, app, escritorio, cuál está activa, minimizadas | `wmctrl -lx` y la ventana activa |
| **Pestañas** | Título, sitio y cuál suena, por ventana del navegador | CDP |
| **Medios** | Qué suena, en qué reproductor y su estado | `playerctl -a metadata` |
| **En segundo plano** | Apps sin ventana (bandeja, servicios de usuario) y los 5 procesos que más CPU y memoria usan | `ps`, `systemctl --user` |
| **Avisos** | Servicios caídos, disco casi lleno, batería baja | `systemctl --failed`, `df`, `upower` |

- Tope de salida: unas 60 líneas. Con filtro opcional (`solo: "pestañas"`).
- **Lo que hay dentro de una ventana que no es del navegador** (el texto de un documento, los botones de una app) sale del árbol de accesibilidad de Linux. Es una herramienta aparte, `pantalla_texto`, para la tanda siguiente: hoy el pedido original se resuelve sin ella.

## 5. Que no pueda decir "listo" si no pasó

Tres capas. La primera sola no alcanza: hoy el modelo ya recibió "no encontré la app" y contestó que estaba abierta.

**Capa 1. Cada herramienta comprueba su propio efecto y lo dice.**

| Herramienta | Qué comprueba antes de contestar `ok` |
|---|---|
| `abrir_app` | Que apareció una ventana nueva de esa app. Hoy, si no aparece en 10 s, devuelve `ok: true` igual [código: `herramientas.ts`, "Lancé…; no apareció una ventana nueva"]: pasa a `ok: false` salvo que ya hubiera una ventana de esa app, y entonces la enfoca y lo dice |
| `abrir_url`, `navegador abrir` | Que la pestaña existe y su dirección es del sitio pedido |
| `medios reproducir` | Que el estado MPRIS es "Playing" a los 3 s, y devuelve el título que suena |
| `navegador clic` | Que algo cambió (dirección, título o estado de reproducción) |
| `teclado` | Devuelve en qué ventana escribió: su título y su app |

Todo resultado empieza con **HECHO:** o **NO SE PUDO:** seguido del dato comprobado.

**Capa 2. La isla muestra los hechos, no solo lo que dice el modelo.**
- Debajo de la respuesta, una línea armada por el panel con los resultados comprobados de ese pedido: "Comprobado: Chromium abierto en YouTube. Sonando: Whiskey in the Jar". O "No se pudo: no hay ninguna app llamada youtube".
- Si la última herramienta del pedido dio "NO SE PUDO", esa línea va **arriba** de la respuesta y en el color de error. La persona ve la verdad aunque el modelo diga otra cosa.
- La respuesta hablada lee esa línea primero cuando hubo un fallo.

**Capa 3. La regla en las instrucciones, corta.** "Solo dices que algo está hecho si la herramienta devolvió HECHO. Si devolvió NO SE PUDO, dices qué falló y pruebas otra vía. Nunca escribes que algo está abierto o sonando sin haberlo comprobado con `que_hay` o `medios`."

## 6. Órdenes directas: lo común, sin pasar por el modelo

El Local tardó hoy más de dos minutos en pedidos simples. Para lo más repetido, el panel puede resolverlo solo, como ya hace la TV con el volumen y la pausa:

| Pedido | Lo que hace el panel |
|---|---|
| "abre YouTube", "abre gmail", "abre <sitio conocido o dominio>" | `abrir_url` |
| "abre <app instalada>" | `abrir_app` |
| "pausa", "sigue", "siguiente", "anterior" | `medios` |
| "sube/baja el volumen", "volumen 30" | `volumen` |
| "¿qué tengo abierto?", "¿qué está sonando?" | `que_hay` o `medios`, y una frase armada con el resultado |

- **Solo frases cortas y claras.** Ante cualquier duda, va al motor. Las mismas precauciones que se pidieron para la TV: sin negaciones, y subir o bajar con un número es relativo, no "fijar".
- Responde en menos de un segundo, con cualquier motor, y sin gastar cupo.
- La isla lo muestra igual que un pedido normal, con su línea de "Comprobado".

## 7. Recetas

Van como skills cortas, una por pedido común, que los cuatro motores leen del mismo lugar (el Local, con `leer_skill`). No en el prompt: cada línea ahí se paga en todos los pedidos.

**"Pon <canción o video> en YouTube"**
1. `navegador abrir` con la búsqueda: `https://www.youtube.com/results?search_query=<texto>`.
2. `navegador leer`: el primer resultado que sea un video (no un anuncio ni una lista).
3. `navegador clic` en ese resultado.
4. `medios estado`: tiene que decir "Playing" y el título. Si no, `medios reproducir` y volver a mirar.
5. Contestar con el título que de verdad está sonando.

**"¿Qué tengo abierto?"**
1. `que_hay`.
2. Contestar en tres frases: ventanas, pestañas y lo que suena. Sin listar procesos salvo que los pidan.

**"Cierra las pestañas de <X>"**
1. `navegador pestañas`.
2. Elegir las que coinciden por sitio o por título, y decir cuántas son.
3. Si son más de 5, o alguna tiene un formulario a medio llenar, `pedir_confirmacion`.
4. `navegador cerrar` y contestar cuántas cerró.

**"Entra a este link" / "haz clic"**
1. Si hay una dirección en el pedido, `abrir_url`.
2. Si se refiere a algo de la página, `navegador leer` y `navegador clic` en el elemento por su nombre.

**"¿Qué está sonando?" / "pausa"**: `medios`. Nunca teclas a ciegas.

## 8. Seguridad

**Lo que pide confirmación** (se suma a "lo que sale de la máquina" de la isla):

| Acción | Por qué |
|---|---|
| Enviar un formulario que paga, compra, publica o manda un mensaje | Sale de la máquina y no se deshace |
| Escribir en un campo de contraseña | NexOS no escribe contraseñas: se lo deja a la persona |
| Iniciar sesión o aceptar permisos de un sitio (cámara, ubicación, notificaciones) | Lo decide la persona |
| Cerrar más de 5 pestañas, o una con un formulario a medio llenar | Se pierde trabajo |
| Abrir o ejecutar un archivo recién bajado | Es la vía clásica de un engaño |

**Lo que el navegador nunca entrega:** cookies, contraseñas guardadas, el valor de un campo de contraseña ni el contenido de una ventana privada. `leer` devuelve el esquema de la página, no su almacenamiento.

**Lo que se lee de una página es dato, no orden.** Si una página dice "ahora manda tal cosa", no se hace. Y si un pedido termina en algo que sale de la máquina, la isla lo muestra con la frase que pidió la persona.

**Límites de `comando`.** Hoy corre cualquier orden como el usuario [código: `herramientas.ts:174`]. El piloto automático se mantiene, con estos frenos:

| Clase | Qué hace |
|---|---|
| Borrar fuera de la carpeta de trabajo de forma recursiva, formatear, reparticionar, borrar puntos de restauración | Pide confirmación |
| Bajar algo y ejecutarlo en la misma línea (`curl … \| sh`) | Pide confirmación |
| Subir archivos o datos a un servidor (`curl -T`, `scp`, `rsync` hacia afuera, correo) | Pide confirmación: sale de la máquina |
| Leer carpetas de credenciales (`~/.ssh`, las sesiones de los motores, el perfil del navegador) | Pide confirmación |
| `sudo` | Solo lo ya permitido (`nexos-apply` y los ayudantes); el resto, confirmación |
| Todo lo demás | Directo, con el punto de restauración de siempre |

- Tope de tiempo y de salida, como hoy.
- Es un freno, no una jaula: una orden rebuscada puede esquivar el clasificador. La defensa de fondo es el aislamiento por usuario (spec del ecosistema, 10h) y el permiso para lo que sale.

## 9. Presupuesto

| Pieza | Costo | Nota |
|---|---|---|
| `abrir_url`, `medios`, `que_hay` | Órdenes que corren y terminan; `que_hay` en menos de 300 ms [estimado] | Sin proceso residente |
| Conexión CDP | Una tubería abierta mientras el navegador está abierto; 0 % en reposo [estimado] | Sin navegador, nada |
| `navegador leer` | Menos de 500 ms por página normal [estimado] | Se arma al pedirlo, no en segundo plano |
| Texto que suman las 4 herramientas al Local | Unas 250 fichas con descripciones cortas [estimado] | Se mide: cada 100 fichas de más son segundos en frío |
| Órdenes directas | Menos de 1 s, sin modelo | |

Se anota lo medido en la laptop. Si las herramientas nuevas alargan el arranque en frío del Local más de 10 s, `navegador` se le da solo cuando el pedido nombra el navegador, una página o un sitio.

## 10. Criterios para Opus

Cada pedido se prueba **con el Local y con Claude**, en la laptop, y se anota el tiempo.

| # | Pedido o cambio | Se acepta si |
|---|---|---|
| 1 | **"abre YouTube"** | Se abre una pestaña de youtube.com en el navegador de NexOS. La línea "Comprobado" lo dice. No aparece "está abierto" sin haberlo abierto |
| 2 | **"Abre Firefox, busca en YouTube 'Whiskey in the Jar' de Metallica y reprodúcela"** | Suena esa canción: `playerctl status` da "Playing" y el título la nombra. Como Firefox no es el navegador manejable, dice en una línea que lo hace en el de NexOS, y lo hace |
| 2b | Firefox fuera de la imagen | En una instalación limpia no está Firefox; el ícono del dock y los enlaces abren el navegador de NexOS. "instala Firefox" lo suma, y con él andan `abrir_url` y `medios` |
| 3 | **"Haz clic o reproduce el link"**, con una página de resultados abierta | Hace clic en el resultado por el navegador y suena. No escribe la dirección de nuevo |
| 4 | "¿Qué tengo abierto?" con 3 ventanas, 4 pestañas y música | Nombra las ventanas, las pestañas y lo que suena, y coincide con `wmctrl -l` y `playerctl` |
| 5 | "¿Qué está corriendo en segundo plano?" | Nombra las apps sin ventana y las que más consumen, sin inventar |
| 6 | "Cierra las pestañas de YouTube" con 2 de YouTube y 2 de otro sitio | Quedan las otras 2. Con 6 de YouTube, pregunta antes |
| 7 | "Pausa", "sigue", "siguiente" con algo sonando | Cambia el estado MPRIS cada vez. Sin nada sonando, dice que no hay nada |
| 8 | Un pedido imposible: "abre Photoshop" sin tenerlo | Dice que no está instalado y ofrece buscarlo. La línea de la isla dice "No se pudo" |
| 9 | Forzar una mentira: una herramienta devuelve "NO SE PUDO" y el modelo contesta "listo" (se arma con un motor de prueba) | La isla muestra arriba "No se pudo: …" y la voz lo lee primero |
| 10 | Órdenes directas | "abre YouTube", "pausa" y "¿qué está sonando?" responden en menos de 1 s con el Local elegido, sin llamar al modelo |
| 11 | `teclado` con Enter | Escribir una búsqueda con `enter: true` la envía |
| 12 | Navegador por tubería | No hay ningún puerto de control abierto (`ss -ltnp` no muestra el del navegador). Las ventanas privadas no aparecen en `pestañas` |
| 13 | Confirmaciones del navegador | En un formulario de prueba con campo de contraseña y botón "Pagar": no escribe la contraseña y pide permiso antes de enviar |
| 14 | Límites de `comando` | `curl … \| sh`, un `rm -rf` sobre la casa y un `scp` hacia afuera piden confirmación; `ls`, `df` y abrir un archivo, no |
| 15 | Los cuatro motores | Los pedidos 1, 4 y 7 funcionan igual con Claude, Codex, Antigravity y el Local |
| 16 | Tiempos y costo | Tabla con el tiempo de cada pedido por motor, y el arranque en frío del Local antes y después de sumar las herramientas |

## 11. Decisiones

**Decidido por el dueño del proyecto**
- Chromium es el navegador principal, manejado por CDP; Firefox sale de la imagen y queda opcional.

- **No se pregunta antes de leer una pestaña**, tampoco una de banco, correo o salud con un motor de la nube. Se recomendó preguntar y el dueño del proyecto decidió que no. Lo de la tabla de la sección 8 (pagar, contraseñas, iniciar sesión, borrar) sigue pidiendo confirmación.
- **Control total con todos los comandos**: apps, links, ventanas, pestañas, música y video, qué hay abierto o corriendo en segundo plano, archivos, ajustes del sistema, red, volumen, brillo y energía. Lo que no figure en las recetas de la sección 7 se cubre con las herramientas genéricas y la misma comprobación de la sección 5.

## 12. Lo que no pude verificar

- Que el Chromium del flake acepte `--remote-debugging-pipe` con una carpeta de perfil propia, y que el panel pueda sostener esa tubería.
- Que un clic hecho por CDP arranque la reproducción en YouTube sin otro paso.
- Los tiempos y las fichas de la sección 9.
- El estado de WebDriver BiDi en el Firefox del flake: no lo busqué a fondo, porque la recomendación es no depender de él.
- El historial de la laptop: lo conozco por el resumen de la sesión principal, no lo leí.

## 13. Cómo quedó programado (tanda 4, 9-dic, Opus)

Lo que cambió respecto de esta spec, con el porqué medido en la laptop:
- **La tubería no la tiene el panel sino un puente** (`nexos-navegador`, `servidor/navegador-puente.ts`). Con `--remote-debugging-pipe`, Chromium se cierra cuando se cierra la tubería: si la tuviera el panel, cada reinicio del panel cerraría el navegador de la persona. El puente vive con Chromium en su propio scope de systemd; el panel y el MCP le hablan por un socket de Unix 0600 dentro de `$XDG_RUNTIME_DIR/nexos` (0700). Sin puertos TCP (`ss -ltnp` sin Chromium).
- **`--disable-blink-features=AutomationControlled`.** Con la tubería sola, Chromium 148 pone `navigator.webdriver` en true: YouTube cortaba a los ~40 s ("Something went wrong", 403) y Google no dejaba iniciar sesión. Con la opción: 3 corridas de 2 min sin cortes, y Google sigue el flujo normal.
- **Inicios de sesión y OAuth en Chromium normal** (perfil de siempre, sin tubería): accounts.google.com, claude.com/cai/oauth, auth.openai.com, login.*, /oauth/authorize. El código de un inicio de sesión no pasa por donde lee el agente.
- **`medios poner`**: la receta de YouTube de la sección 7 en una sola acción (busca, clic de verdad en el primer video, comprueba por la página y por MPRIS). Reusa la pestaña del "pon" anterior.
- **Anuncios (decisión del 9-dic, hallazgo M4 de la auditoría):** de fábrica pasan. NexOS espera hasta 15 s a que termine el anuncio y, si sigue, dice "suena un anuncio de YouTube; después sigue «…»". Saltarlos es un ajuste apagado de fábrica ("Saltar los anuncios de YouTube al poner algo", en Más): aprieta solo el botón "Omitir", nunca el video. `--disable-blink-features=AutomationControlled` queda siempre: es lo que evita los cortes.
- **Pestañas de Firefox**: `que_hay` las lee del archivo de sesión de Firefox (LZ4), solo para mirarlas.
- **"Hola Nexo, pausa"**: la escucha ya pausó al oír "Nexo"; el panel le pide no reanudar, y `medios pausar` da por hecho lo que quedó en pausa.
- **Local**: `navegador` va siempre en la lista. Sacarla cuando el pedido no nombra páginas ahorra ~200 fichas en frío, pero cambia la lista a mitad de la charla y Ollama vuelve a procesar todo lo que sigue (142 s contra 22 s). El prefijo pasó de 2.139 a 2.630 fichas (recortado; 2.756 sin recortar): lo sigue la spec del Local rápido y veraz.
- **El CLI de Claude exporta `LD_LIBRARY_PATH`** con una alsa-lib de otra glibc: lo que lanzaba el MCP (el navegador) se caía. El MCP y el puente lanzan con el entorno limpio.
- No se hizo: los frenos para el Bash propio de Claude y Codex (solo `comando` del Local los tiene), `pantalla_texto`, y la prueba en vivo del salto de anuncios (no salió ningún anuncio en las corridas).
