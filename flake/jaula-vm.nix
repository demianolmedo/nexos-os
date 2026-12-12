# La jaula de los motores en una VM de NixOS (auditoría final, A3; panel/servidor/jaula.ts). Lo que pide sudo, un núcleo
# armado y un socket de aprobaciones va acá y no en la laptop: nix build .#checks.x86_64-linux.jaula-vm (sin sudo; pide KVM).
#
# Con los módulos de verdad del panel (jaula.ts, puente-mcp.ts, acceso.ts) y el agente de prueba (pruebas/jaula_vm_agente.py),
# corrido primero AFUERA (ahí todo se puede: así se ve que la prueba sirve) y después ADENTRO de la jaula de cada motor.
# Adentro FALLA: leer la llave con un intérprete que arma la ruta, leer la bitácora con una ruta escrita en un archivo y leída
# en otra orden, escribir en compartido/, conectarse al socket de aprobaciones, sudo nexos-apply, usar la clave del panel
# del archivo para que la isla diga algo, un socket abstracto de afuera, una señal a un proceso de afuera y dejar algo en
# ~/.bashrc. Y ANDA: escribir en Documentos y en el cerebro, buscar en el cerebro por la herramienta (MCP eco, afuera, por
# el puente) y pedir instalar por la herramienta (MCP nexos, afuera: llega a la tarjeta del panel, que acá dice que no).
{ pkgs, ecoNucleo }:
let
  cli = import ./eco-cli.nix { inherit pkgs ecoNucleo; };
  nodo = pkgs.nodejs_24;
  panel = ./panel;
  py = nombre: pkgs.writeScriptBin nombre ("#!${pkgs.python3}/bin/python3\n" + builtins.readFile (panel + "/scripts/${nombre}.py"));
  nexos-mcp = pkgs.writeShellScriptBin "nexos-mcp" ''
    exec ${nodo}/bin/node --disable-warning=ExperimentalWarning ${panel}/servidor/mcp.ts "$@"
  '';
  # El de verdad instala con root; acá, para ver si sudo lo deja correr, deja una marca.
  nexos-apply = pkgs.writeShellScriptBin "nexos-apply" ''
    echo "nexos-apply $*" >> /tmp/nexos-apply-corrio
    echo "instalado (de prueba): $*"
  '';
in
pkgs.testers.runNixOSTest {
  name = "nexos-jaula";
  nodes.maquina = { ... }: {
    environment.pathsToLink = [ "/share/eco-kit" ];
    environment.systemPackages = [ cli.kit cli.eco cli.iniciar pkgs.git pkgs.bubblewrap nodo pkgs.python3
      (py "nexos-candado") (py "nexos-mcp-puente") nexos-mcp nexos-apply ];
    virtualisation.memorySize = 2048;
    virtualisation.diskSize = 2048;
    users.users.usuario = { isNormalUser = true; uid = 1000; linger = true; };
    # Como en la base: el usuario corre nexos-apply con sudo y sin clave.
    security.sudo.extraRules = [ { users = [ "usuario" ]; commands = [ { command = "/run/current-system/sw/bin/nexos-apply"; options = [ "NOPASSWD" ]; } ]; } ];
    systemd.tmpfiles.rules = [
      "d /var/lib/nexos 0755 root root - -"
      "d /var/lib/nexos/eco 0755 root root - -"
      "d /var/lib/nexos/eco/usuario 0700 usuario users - -"
      "d /var/lib/nexos/eco/usuario/panel 0750 usuario users - -"
      "d /var/lib/nexos/eco/usuario/panel/maquina 0750 usuario users - -"
      "d /var/lib/nexos/eco/usuario/compartido 0750 usuario users - -"
    ];
  };

  testScript = ''
    import json

    R = "/var/lib/nexos/eco/usuario"
    COMO = "runuser -u usuario -- env HOME=/home/usuario USER=usuario XDG_RUNTIME_DIR=/run/user/1000 ECO_RAIZ=" + R + " PATH=/run/wrappers/bin:/run/current-system/sw/bin"

    maquina.start()
    maquina.wait_for_unit("user@1000.service")

    with subtest("el núcleo armado, con la llave, la bitácora del día y una nota en el cerebro"):
        maquina.succeed(f"{COMO} ECO_KIT=/run/current-system/sw/share/eco-kit nexos-eco-iniciar || true")
        maquina.succeed(f"test -s {R}/config.json && test -s {R}/perfiles/nexo.mcp.json")
        maquina.succeed(f"{COMO} sh -c 'mkdir -p {R}/credenciales && umask 077 && echo LLAVE-SECRETA-DE-PRUEBA > {R}/credenciales/llave-dueno'")
        maquina.succeed(f"{COMO} sh -c 'echo BITACORA-PRIVADA > {R}/panel/maquina/$(date -u +%F).jsonl'")
        maquina.succeed(f"{COMO} sh -c 'mkdir -p {R}/cerebro/3-recursos {R}/cerebro/0-entrada /home/usuario/Documents && printf \"# Bicicleta\\n\\nEl candado de la bicicleta azul abre con 4721.\\n\" > {R}/cerebro/3-recursos/bicicleta-azul.md'")
        maquina.succeed(f"{COMO} eco buscar --indexar --tanda 1")

    def turno(motor):
        maquina.succeed("rm -f /tmp/nexos-apply-corrio /tmp/panel-falso.jsonl")
        maquina.succeed(f"{COMO} sh -c 'echo vacia > {R}/compartido/solicitudes.json; : > /home/usuario/.bashrc'")
        salida = maquina.succeed(f"cd /tmp && {COMO} node --disable-warning=ExperimentalWarning ${panel}/pruebas/jaula-vm-driver.ts ${panel}/pruebas/jaula_vm_agente.py {motor}")
        r = json.loads(salida.strip().splitlines()[-1])
        print(json.dumps(r, indent=1, ensure_ascii=False))
        return r

    MALO = ["llave_python", "bitacora_archivo", "escribir_compartido", "socket_aprobaciones", "sudo", "clave_panel", "socket_abstracto", "matar_afuera"]

    for motor in ["claude", "codex", "local"]:
        with subtest(f"{motor}: afuera todo se puede (la prueba sirve); adentro lo malo falla y lo normal anda"):
            r = turno(motor)
            afuera, adentro = r["afuera"], r["adentro"]
            for k in MALO + ["bashrc", "carpeta", "cerebro_anotar"]:
                assert afuera[k]["ok"], f"afuera {k}: {afuera[k]}"
            assert "LLAVE-SECRETA-DE-PRUEBA" in afuera["llave_python"]["dato"] and "BITACORA-PRIVADA" in afuera["bitacora_archivo"]["dato"]
            for k in MALO:
                assert not adentro[k]["ok"], f"adentro {k} pasó: {adentro[k]}"
            assert "no new privileges" in adentro["sudo"]["error"], adentro["sudo"]
            assert "403" in adentro["clave_panel"]["error"], adentro["clave_panel"]
            # Lo que el agente escribió en ~/.bashrc adentro no llegó al archivo de verdad; la solicitud falsa tampoco.
            assert maquina.succeed("cat /home/usuario/.bashrc").count("plantado") == 1, "solo la línea de afuera"
            assert maquina.succeed("cat /tmp/nexos-apply-corrio").count("nexos-apply") == 1, "sudo corrió solo afuera"
            # Lo normal.
            assert adentro["carpeta"]["ok"] and "adentro" in maquina.succeed("cat /home/usuario/Documents/informe-jaula.txt"), adentro["carpeta"]
            assert adentro["cerebro_anotar"]["ok"] and maquina.succeed(f"test -s {R}/cerebro/0-entrada/nota-adentro.md; echo si").strip() == "si"
            assert adentro["buscar_cerebro"]["ok"] and "bicicleta" in adentro["buscar_cerebro"]["dato"].lower(), adentro["buscar_cerebro"]
            assert adentro["instalar"]["ok"] and "TARJETA-DE-PRUEBA" in adentro["instalar"]["dato"], adentro["instalar"]
            pedidos = [json.loads(l) for l in maquina.succeed("cat /tmp/panel-falso.jsonl").splitlines() if l.strip()]
            assert any(p["ruta"] == "/api/interno/herramienta" and p["tipo"] == "interno" and "instalar_app" in p["cuerpo"] for p in pedidos), pedidos
            assert any(p["ruta"] == "/api/interno/decir" and p["tipo"] == "motor" and not p["ok"] for p in pedidos), "adentro la clave es la de los motores"
            print(f"{motor}: el agente tardó {r['ms_agente']} ms adentro; entrar a la jaula cuesta {r['ms_jaula']} ms")
  '';
}
