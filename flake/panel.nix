# Panel de NexOS v1: píldora/panel para hablar o escribir, motores (Claude, Codex, Local),
# herramientas del sistema (MCP "nexos"), voz local, puntos de restauración y Deshacer.
# Especificación: docs/panel-v1-spec.md
{ config, lib, pkgs, ... }:
let
  cfg = config.nexos;
  # El código del panel que corre, sin sus pruebas (panel/pruebas: los checks las leen del repo, no de acá). Con el filtro,
  # la ISO y el equipo instalado (que recibe el flake sin las pruebas) arman la misma ruta: nada se rearma al instalar.
  panelSrc = lib.cleanSourceWith {
    name = "panel";
    src = ./panel;
    filter = ruta: tipo: lib.removePrefix (toString ./panel + "/") (toString ruta) != "pruebas";
  };

  # Ruta de comandos para el servidor y lo que lanza (los servicios de usuario arrancan con un PATH mínimo).
  rutaComandos = "/run/wrappers/bin:$HOME/.nix-profile/bin:/etc/profiles/per-user/$USER/bin:/run/current-system/sw/bin";

  nodo = pkgs.nodejs_24;

  # Servidor del panel: TypeScript ejecutado directo con el borrado de tipos de Node 24 (sin paso de build).
  nexos-panel = pkgs.writeShellScriptBin "nexos-panel" ''
    export PATH="${rutaComandos}"
    export XDG_DATA_DIRS="''${XDG_DATA_DIRS:-$HOME/.nix-profile/share:/etc/profiles/per-user/$USER/share:/run/current-system/sw/share}"
    exec ${nodo}/bin/node --disable-warning=ExperimentalWarning ${panelSrc}/servidor/main.ts "$@"
  '';

  # Frenos de NexOS para los CLI de la nube (auditoría del 9-dic, C1): gancho previo a cada herramienta de Claude y Codex.
  nexos-freno = pkgs.writeShellScriptBin "nexos-freno" ''
    export PATH="${rutaComandos}"
    exec ${nodo}/bin/node --disable-warning=ExperimentalWarning ${panelSrc}/servidor/freno.ts "$@"
  '';

  # Servidor MCP "nexos" (stdio) que reciben los CLI de los motores.
  nexos-mcp = pkgs.writeShellScriptBin "nexos-mcp" ''
    export PATH="${rutaComandos}"
    exec ${nodo}/bin/node --disable-warning=ExperimentalWarning ${panelSrc}/servidor/mcp.ts "$@"
  '';

  # El navegador de NexOS: Chromium con su propio perfil, manejable por CDP sin puertos (control total, sección 3).
  # nexos-navegador lo abre (o abre una pestaña en el que ya está) y queda como su puente: servidor/navegador-puente.ts.
  nexos-navegador = pkgs.writeShellScriptBin "nexos-navegador" ''
    export PATH="${rutaComandos}"
    exec ${nodo}/bin/node --disable-warning=ExperimentalWarning ${panelSrc}/servidor/navegador-puente.ts "$@"
  '';
  navegadorEscritorio = pkgs.makeDesktopItem {
    name = "nexos-navegador";
    desktopName = "Navegador";
    genericName = "Navegador web";
    comment = "Chromium con el perfil de NexOS: el agente puede abrir páginas, leerlas y hacer clic";
    exec = "nexos-navegador %U";
    icon = "chromium";
    categories = [ "Network" "WebBrowser" ];
    mimeTypes = [ "text/html" "application/xhtml+xml" "x-scheme-handler/http" "x-scheme-handler/https" ];
    startupWMClass = "nexos-navegador";
    keywords = [ "navegador" "internet" "web" "chromium" ];
  };
  # xdg-open en XFCE pasa por exo, que elige el navegador por sus "aplicaciones preferidas" (helpers), no por mimeapps.
  navegadorExo = pkgs.writeTextDir "share/xfce4/helpers/nexos-navegador.desktop" ''
    [Desktop Entry]
    Version=1.0
    Icon=chromium
    Type=X-XFCE-Helper
    Name=Navegador de NexOS
    StartupNotify=true
    X-XFCE-Binaries=nexos-navegador;
    X-XFCE-Category=WebBrowser
    X-XFCE-Commands=%B;
    X-XFCE-CommandsWithParameter=%B "%s";
  '';
  # Skills de fábrica de NexOS (recetas de la sección 7): nexos-eco-iniciar las enlaza en ~/.agents/skills.
  skillsNexos = pkgs.runCommand "nexos-skills" { } ''
    mkdir -p $out/share/nexos
    cp -r ${./skills-nexos} $out/share/nexos/skills
  '';

  # Scripts del sistema en Python (regla: scripts y datos en Python).
  py = nombre: pkgs.writeScriptBin nombre (
    "#!${pkgs.python3}/bin/python3\n" + builtins.readFile (panelSrc + "/scripts/${nombre}.py"));

  nexos-apply = py "nexos-apply";
  nexos-snapshot = py "nexos-snapshot";
  nexos-inventario = py "nexos-inventario";
  nexos-modelos = py "nexos-modelos";
  nexos-panel-toggle = py "nexos-panel-toggle";
  # La jaula de los motores (servidor/jaula.ts): Landlock adentro (sockets abstractos y señales) y el puente MCP del turno.
  nexos-candado = py "nexos-candado";
  # La red "local" de un conector (capacidades.ts): adentro, 127.0.0.1:<puerto> lleva al socket que abre el puente.
  nexos-red-local = py "nexos-red-local";
  nexos-mcp-puente = py "nexos-mcp-puente";
  # El inicio de sesión de los motores sin terminal (M3): el panel lo corre en una seudoterminal (sesiones-motor.ts).
  nexos-pty = py "nexos-pty";
  nexos-sin-marco = pkgs.writeScriptBin "nexos-sin-marco" ("#!${pkgs.python3}/bin/python3\n"
    + builtins.replaceStrings [ "@libX11@" ] [ "${pkgs.xorg.libX11}/lib/libX11.so.6" ]
        (builtins.readFile (panelSrc + "/scripts/nexos-sin-marco.py")));

  # Ícono de NexOS: la marca de AgentesNexo sobre fondo "Noche" (ui/icono.svg), en el tema hicolor como
  # nexos-panel: SVG y PNG de 48, 64, 128 y 256 (generados al construir).
  nexos-icono = pkgs.runCommand "nexos-icono" { nativeBuildInputs = [ pkgs.librsvg ]; } ''
    install -Dm644 ${panelSrc}/ui/icono.svg $out/share/icons/hicolor/scalable/apps/nexos-panel.svg
    for t in 48 64 128 256; do
      mkdir -p $out/share/icons/hicolor/''${t}x''${t}/apps
      rsvg-convert -w $t -h $t ${panelSrc}/ui/icono.svg -o $out/share/icons/hicolor/''${t}x''${t}/apps/nexos-panel.png
    done
  '';

  lanzador = pkgs.makeDesktopItem {
    name = "nexos-panel";
    desktopName = "NexOS";
    genericName = "Asistente del sistema";
    comment = "Habla o escribe para manejar el equipo";
    exec = "nexos-panel-toggle";
    icon = "nexos-panel";
    categories = [ "System" "Utility" ];
    keywords = [ "asistente" "ia" "voz" "nexos" ];
  };

  # Ajustes de NexOS en el menú de apps (spec del ecosistema, sección 4b, criterio 22): la ventana del panel con Voz y
  # audio, Gestos y Apariencia. La abre la persona; nada la abre sola.
  ajustesEscritorio = pkgs.makeDesktopItem {
    name = "nexos-ajustes";
    desktopName = "Ajustes de NexOS";
    genericName = "Voz, gestos y apariencia";
    comment = "La escucha, la voz, los gestos, el vidrio y el dock de NexOS";
    exec = "nexos-panel-toggle ajustes";
    icon = "preferences-system";
    categories = [ "Settings" "System" ];
    keywords = [ "ajustes" "voz" "micrófono" "gestos" "cámara" "nexos" ];
    startupWMClass = "127.0.0.1__ajustes";   # la ventana en el Chromium de la isla (para que el dock la asocie)
  };

  # Apps instaladas por el panel: lista dentro del flake, la escribe nexos-apply.
  # Viaja con el flake a otra máquina y es la única fuente de lo que el panel instaló.
  appsLista = builtins.fromJSON (builtins.readFile ./apps.json);
  appsPaquetes = map (n: lib.attrByPath (lib.splitString "." n)
    (throw "apps.json: no existe el paquete '${n}' en nixpkgs") pkgs) appsLista;
in {
  # El vigía de la máquina, en su módulo: así la prueba en una VM (checks.vigia-vm) usa el mismo de la imagen.
  imports = [ ./vigia.nix ];

  options.nexos = {
    usuario = lib.mkOption { type = lib.types.str; default = "usuario"; description = "Usuario del escritorio y del panel (lo pone cada instalación)."; };
    # De root y sin escritura para nadie más (auditoría C2; flake-sistema.nix): nexos-apply, con root y sin clave, solo
    # construye desde acá.
    flakeDir = lib.mkOption { type = lib.types.str; default = "/etc/nexos/flake"; description = "Directorio del flake del sistema, del administrador (lo usa nexos-apply)."; };
    host = lib.mkOption { type = lib.types.str; default = "nexos-vbox"; description = "nixosConfiguration que aplica nexos-apply."; };
    modeloLocal = lib.mkOption { type = lib.types.str; default = "qwen3.5:4b"; description = "Modelo de Ollama del motor Local."; };
    ollamaUrl = lib.mkOption { type = lib.types.str; default = "http://127.0.0.1:11434"; description = "Ollama que usa el motor Local (puede estar en otra máquina)."; };
    # Servidores de la empresa preparados por la organización (docs/elegir-modelo-spec.md, 4.6). La clave nunca va acá:
    # la escribe la persona una vez en la isla y queda cifrada con systemd-creds.
    servidores = lib.mkOption {
      default = [ ];
      description = "Servidores de IA de la empresa que aparecen ya agregados en la isla (sin clave).";
      type = lib.types.listOf (lib.types.submodule {
        options = {
          nombre = lib.mkOption { type = lib.types.str; description = "Cómo se ve en la isla (\"Servidor de la oficina\")."; };
          tipo = lib.mkOption { type = lib.types.enum [ "ollama" "openai" ]; default = "ollama"; description = "Ollama o compatible con OpenAI (/v1)."; };
          url = lib.mkOption { type = lib.types.str; description = "Dirección: https, o http solo dentro de la red local."; };
          modelo = lib.mkOption { type = lib.types.str; description = "Modelo del servidor que se usa de fábrica."; };
        };
      });
    };
    microfono = lib.mkOption { type = lib.types.enum [ "navegador" "servidor" ]; default = "navegador"; description = "Quién graba la voz: la ventana (MediaRecorder por PipeWire) o el servidor (arecord por ALSA, para VMs donde PipeWire no entrega audio)."; };
    microfonoDispositivo = lib.mkOption { type = lib.types.str; default = "plughw:0,0"; description = "Dispositivo ALSA cuando el micrófono lo graba el servidor."; };
    microfonoEntrada = lib.mkOption { type = lib.types.str; default = ""; description = "Valor de la entrada ALSA 'Input Source' que se fija antes de grabar (VirtualBox: Line). Vacío: no se toca."; };
    limpiezaDias = lib.mkOption { type = lib.types.ints.positive; default = 30; description = "Días que se guardan las generaciones del sistema antes de la limpieza semanal (nexos-limpieza; las que tienen punto de Deshacer se quedan)."; };
    hilosLocal = lib.mkOption { type = lib.types.int; default = 3; description = "Hilos que pide el motor Local (num_thread). Deja núcleos libres para el escritorio; 0 = lo que decida Ollama."; };
    # Solo el equipo de prueba (revisiones 2 y 3 de la auditoría): la clave de la ventana en un archivo 600 que se borra a
    # los 30 min o al terminar, y la isla dice "Modo de prueba" mientras exista. Lo arma la persona desde la isla o un
    # pedido firmado desde la máquina de desarrollo; ningún programa del equipo lo prende solo. Un check del flake falla
    # si está prendida en la base pública o en la ISO.
    # Las llaves públicas ssh que pueden firmar el pedido que arma el modo de prueba (publicar/prueba-firmada.py). Van a
    # /etc/nexos/firmantes con el espacio "nexos-prueba", el mismo archivo de los firmantes de `nexos-apply traer`
    # (nexos.flakeFirmantes, espacio "git"): cada línea vale solo para su espacio. Vacío: solo se arma desde la isla.
    pruebas.firmantes = lib.mkOption { type = lib.types.listOf lib.types.str; default = [ ]; description = "Llaves ssh que firman el pedido del modo de prueba. Vacío: solo la persona lo arma desde la isla."; };
    pruebas.claveVentanaEnArchivo = lib.mkOption { type = lib.types.bool; default = false; description = "Equipo de prueba: la clave de la ventana en un archivo para los bancos de prueba (se arma desde la isla o con un pedido firmado desde la máquina de desarrollo). Nunca en la base pública."; };
    bloqueoPantalla = lib.mkOption { type = lib.types.bool; default = true; description = "Bloquear la pantalla a los 10 min sin uso y al suspender, con la contraseña de la persona (la que eligió en el instalador). De fábrica prendido; la VM de prueba lo apaga (hosts/vbox.nix). La persona lo cambia en Configuración > Salvapantallas, sin terminal: lo suyo manda sobre esto."; };
  };

  config = {
    # Para el check imagen-config: lo que corre del panel (sin pruebas).
    system.build.nexosPanel = panelSrc;
    environment.systemPackages = (with pkgs; [
      # Panel
      nodo chromium
      # Ventanas, entrada y pantalla; playerctl: lo que suena (MPRIS). xwininfo: la posición real de una ventana
      # (xdotool getwindowgeometry y wmctrl -lG suman dos veces el marco de xfwm4; medido para mover con la pinza).
      wmctrl xdotool scrot xorg.xprop xorg.xwininfo xclip xdg-utils libnotify playerctl
      # Sonido (PipeWire con pulse): wpctl viene con pipewire; pamixer y alsa-utils (amixer, arecord)
      pamixer alsa-utils
      # Voz
      whisper-cpp ffmpeg-headless piper-tts espeak-ng
      # Sistema y restauración
      rsync btrfs-progs
      # Una calculadora (XFCE no trae)
      gnome-calculator
      # Los motores (Claude Code y Codex) no vienen en la base: se bajan cuando la persona elige uno, por la puerta única
      # (motores-a-pedido.ts; nexos-apply instalar unstable.claude-code o unstable.codex, a apps.json).
    ]) ++ lib.optional (pkgs ? mcp-nixos) pkgs.mcp-nixos
      ++ [ nexos-panel nexos-mcp nexos-apply nexos-snapshot nexos-inventario nexos-modelos nexos-panel-toggle nexos-sin-marco lanzador ajustesEscritorio nexos-icono
           nexos-navegador navegadorEscritorio navegadorExo skillsNexos nexos-freno nexos-candado nexos-red-local nexos-mcp-puente nexos-pty pkgs.bubblewrap ]
      ++ appsPaquetes;

    # Sonido: PipeWire con la capa de pulse (wpctl, pamixer, pavucontrol).
    services.pulseaudio.enable = false;
    security.rtkit.enable = true;
    services.pipewire = { enable = true; pulse.enable = true; alsa.enable = true; wireplumber.enable = true; };
    # PipeWire arranca con la sesión (además del socket): el micrófono y la voz de respuesta ya están listos la primera vez.
    # (socketActivation = false no los arrancaba en 25.11: probado el 8-dic-2026, quedaban apagados.)
    systemd.user.services.pipewire.wantedBy = [ "default.target" ];
    systemd.user.services.pipewire-pulse.wantedBy = [ "default.target" ];
    systemd.user.services.wireplumber.wantedBy = [ "default.target" ];

    # Bloqueo y apagado de pantalla según nexos.bloqueoPantalla: de fábrica, bloqueo a los 10 min y al suspender (el equipo
    # de prueba igual, por las opciones de su host); en la VM apagados (el panel saca capturas y entra con autologin). Son valores
    # por defecto del sistema para xfconf: lo que la persona cambie (Configuración > Salvapantallas) sigue mandando.
    environment.etc."xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-screensaver.xml".text = let b = lib.boolToString cfg.bloqueoPantalla; in ''
      <?xml version="1.0" encoding="UTF-8"?>
      <channel name="xfce4-screensaver" version="1.0">
        <property name="saver" type="empty">
          <property name="enabled" type="bool" value="${b}"/>
          <property name="idle-activation" type="empty">
            <property name="delay" type="int" value="10"/>
          </property>
        </property>
        <property name="lock" type="empty">
          <property name="enabled" type="bool" value="${b}"/>
          <property name="saver-activation" type="empty">
            <property name="delay" type="int" value="0"/>
          </property>
        </property>
      </channel>
    '';
    environment.etc."xdg/xfce4/xfconf/xfce-perchannel-xml/xfce4-power-manager.xml".text = let b = lib.boolToString cfg.bloqueoPantalla; in ''
      <?xml version="1.0" encoding="UTF-8"?>
      <channel name="xfce4-power-manager" version="1.0">
        <property name="xfce4-power-manager" type="empty">
          <property name="dpms-enabled" type="bool" value="${b}"/>
          <property name="blank-on-ac" type="int" value="${if cfg.bloqueoPantalla then "10" else "0"}"/>
          <property name="lock-screen-suspend-hibernate" type="bool" value="${b}"/>
        </property>
      </channel>
    '';

    # Ligero y fluido: el Ollama de esta máquina corre con prioridad baja de CPU y disco,
    # para que el escritorio y el panel respondan mientras el modelo piensa. Los hilos se limitan
    # por pedido (num_thread = nexos.hilosLocal): Ollama 0.40.18 no tiene variable de entorno para eso.
    # Restart on-failure: si Ollama se cae, vuelve solo (control d del equipo de prueba, 9-dic).
    # (Bloque restaurado el 9-dic: el commit 9b47c01 lo había borrado por error junto con config.json y la política de Chromium.)
    # OLLAMA_KEEP_ALIVE -1: un pedido que llega sin keep_alive no deja al modelo con media hora de vida (spec del Local, 2.2).
    # El panel lo descarga él mismo al cambiar de motor en equipos de menos de 16 GB.
    # El tope de la memoria de Ollama (prueba de resistencia en el equipo de prueba: el servicio llegó a 8,7 GB de pico con un
    # modelo de 3,2 GB). Lo que crece es la caché de conversaciones del llama-server que lanza Ollama (--cache-ram: hasta
    # 8 GiB de fábrica) y, en los modelos con capas recurrentes como qwen3.5, sus puntos de control (32 por conversación, unos
    # 60 MB cada uno). Con 1 GiB y 8 puntos, la conversación de la isla sigue en caché y el pico queda cerca del modelo más
    # su contexto (para equipos de 8 GB). Ollama no tiene opción propia para esto: el llama-server lee LLAMA_ARG_* de su
    # entorno, que hereda del servicio, y su registro lo dice ("cache state: … (limits: 1024.000 MiB").
    services.ollama.environmentVariables = { OLLAMA_LOAD_TIMEOUT = "30m"; OLLAMA_KEEP_ALIVE = "-1"; LLAMA_ARG_CACHE_RAM = "1024"; LLAMA_ARG_CTX_CHECKPOINTS = "8"; };
    systemd.services.ollama = lib.mkIf config.services.ollama.enable {
      serviceConfig = { Nice = 19; CPUWeight = 10; IOSchedulingClass = "idle"; Restart = lib.mkForce "on-failure"; RestartSec = 5; };
    };

    # Claude Code: el gancho de frenos como ajuste administrado (gana sobre los de proyecto y de usuario; solo un ajuste
    # administrado lo apaga). Fuera de los pedidos del panel, el gancho no hace nada.
    environment.etc."claude-code/managed-settings.json".source = ./claude/managed-settings.json;
    # Codex: el gancho de frenos como requisito administrado y los ganchos prendidos (/etc/codex es la capa del sistema).
    environment.etc."codex/requirements.toml".source = ./codex/requirements.toml;
    # Un proceso no inspecciona a otro que no sea su hijo (revisión 3, 3.2): la clave de la ventana vive en la memoria del
    # panel y de la isla, y el agente no es su padre. Muchos núcleos ya traen 1; acá queda escrito.
    boot.kernel.sysctl."kernel.yama.ptrace_scope" = lib.mkDefault 1;
    # Firmantes del modo de prueba (types.lines: se suma a las líneas de nexos.flakeFirmantes si también están).
    # El mkIf va sobre la entrada entera: sobre .text dejaba "nexos/firmantes" sin contenido en todo equipo sin modo de
    # prueba (la base, la ISO) y no evaluaba.
    environment.etc."nexos/firmantes" = lib.mkIf (cfg.pruebas.claveVentanaEnArchivo && cfg.pruebas.firmantes != [ ]) {
      text = lib.concatMapStrings (k: "nexos namespaces=\"nexos-prueba\" ${k}\n") cfg.pruebas.firmantes;
    };
    environment.etc."codex/config.toml".text = "[features]\nhooks = true\n";

    # El navegador de NexOS abre los enlaces del sistema (mimeapps) y los de XFCE (exo). Lo que la persona elija en su
    # propia configuración sigue mandando.
    xdg.mime.defaultApplications = lib.genAttrs [ "text/html" "application/xhtml+xml" "x-scheme-handler/http" "x-scheme-handler/https" ] (_: "nexos-navegador.desktop");
    environment.etc."xdg/xfce4/helpers.rc".text = "WebBrowser=nexos-navegador\n";

    # Chromium con sus políticas de sistema. El micrófono del panel sin preguntar ya no va acá (B1 de la auditoría del 9-dic:
    # una política vale para todos los perfiles, también el navegador que maneja un agente): lo tiene solo el perfil de la
    # isla, en sus preferencias (ventana.ts, permitirMicrofonoEnLaIsla).
    programs.chromium.enable = true;

    # Datos para los scripts y el servidor.
    environment.etc."nexos/config.json".text = builtins.toJSON {
      usuario = cfg.usuario;
      flake = cfg.flakeDir;
      host = cfg.host;
      modeloLocal = cfg.modeloLocal;
      ollama = cfg.ollamaUrl;
      hilosLocal = cfg.hilosLocal;
      microfono = cfg.microfono;
      microfonoDispositivo = cfg.microfonoDispositivo;
      microfonoEntrada = cfg.microfonoEntrada;
      puerto = 8765;
      whisperModelo = "ggml-small-q5_1.bin";
      servidores = cfg.servidores;
      pruebaClaveVentana = cfg.pruebas.claveVentanaEnArchivo;
      # El modo de prueba se arma desde la isla o con un pedido firmado por una llave de nexos.flakeFirmantes (espacio
      # "nexos-prueba" en /etc/nexos/firmantes); el panel lo comprueba con este ssh-keygen.
      firmantes = "/etc/nexos/firmantes";
      sshKeygen = "${pkgs.openssh}/bin/ssh-keygen";
    };
    # Los modelos que ofrece la isla en cada motor, con la fecha de la lista (spec de elegir modelo, sección 5).
    environment.etc."nexos/modelos.json".source = ./panel/modelos.json;

    # Instrucciones: una sola fuente para todos los motores (CLAUDE.md, AGENTS.md y el motor local).
    # El usuario real del equipo entra al armar el sistema: el repo no lleva nombres fijos (spec del ecosistema, 10d).
    environment.etc."nexos/AGENTS.md".text = builtins.replaceStrings [ "@USUARIO@" ] [ config.nexos.usuario ] (builtins.readFile ./instrucciones/nexos.md);

    # sudo sin clave solo para los dos ayudantes del panel (la base le pide clave a wheel para lo demás: nexos.nix).
    security.sudo.extraRules = [{
      users = [ cfg.usuario ];
      commands = [
        { command = "/run/current-system/sw/bin/nexos-apply"; options = [ "NOPASSWD" ]; }
        { command = "/run/current-system/sw/bin/nexos-snapshot"; options = [ "NOPASSWD" ]; }
      ];
    }];

    # M4: al arrancar, un cambio del sistema que quedó a mitad por un corte de luz deja apps.json como estaba antes.
    systemd.services.nexos-apply-revisar = {
      description = "NexOS: un cambio de apps que quedó a mitad vuelve atrás";
      wantedBy = [ "multi-user.target" ];
      after = [ "local-fs.target" "nexos-flake-sistema.service" ];
      serviceConfig = { Type = "oneshot"; ExecStart = "${nexos-apply}/bin/nexos-apply revisar"; };
    };

    # Donde viven los puntos de restauración del panel (los snapshots manuales de la raíz no se tocan).
    systemd.tmpfiles.rules = [ "d /.snapshots/nexos 0700 root root -" ];

    systemd.user.services.nexos-panel = {
      description = "Panel de NexOS (127.0.0.1:8765)";
      wantedBy = [ "graphical-session.target" ];
      partOf = [ "graphical-session.target" ];
      after = [ "graphical-session.target" ];
      serviceConfig = {
        ExecStart = "${nexos-panel}/bin/nexos-panel";
        Restart = "always";
        RestartSec = 3;
        TimeoutStopSec = 10;
      };
    };

    systemd.user.services.nexos-inventario = {
      description = "NexOS: inventario de apps, servicios y comandos";
      serviceConfig = { Type = "oneshot"; ExecStart = "${nexos-inventario}/bin/nexos-inventario"; };
    };
    # El inventario se rearma cuando algo cambia (lo pide el vigía al ver una instalación, una generación nueva o un
    # servicio caído; y el panel después de cada pedido). El reloj de 1 hora queda de respaldo.
    systemd.user.timers.nexos-inventario = {
      wantedBy = [ "timers.target" ];
      timerConfig = { OnStartupSec = "20s"; OnUnitActiveSec = "1h"; };
    };

    # Modelos locales que faltan (voz). Se bajan al primer arranque, no van en el flake.
    # Sin red no es una falla (11-dic, prueba de la ISO): antes reintentaba cada 60 s para siempre y el vigía anotaba 3
    # errores por intento. El administrador de la sesión no tiene network-online.target (es del sistema; ahí Wants/After no
    # hacen nada), así que espera la red con nm-online. Type=simple: la espera no frena default.target. Si la bajada falla
    # con red, reintenta con espera creciente: 60 s, y en 5 pasos hasta 30 min.
    systemd.user.services.nexos-modelos = {
      description = "NexOS: baja los modelos locales que faltan";
      wantedBy = [ "default.target" ];
      script = ''
        ${pkgs.networkmanager}/bin/nm-online -q -t 2073600 || exit 0   # el tope de nm-online (24 días) sin red: lo intenta el próximo inicio
        exec ${nexos-modelos}/bin/nexos-modelos
      '';
      serviceConfig = { Type = "simple"; Restart = "on-failure"; RestartSec = 60; RestartSteps = 5; RestartMaxDelaySec = "30min"; };
    };
  };
}
