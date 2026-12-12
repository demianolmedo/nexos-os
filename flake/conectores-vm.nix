# El aislamiento de los conectores en una VM de NixOS (revisión de seguridad del 11-dic; panel/servidor/capacidades.ts:
# comandoAislado, entornoConector y abrirRedLocal; panel/scripts/nexos-red-local.py). Lo que bubblewrap hace de verdad va
# acá y no en la laptop: nix build .#checks.x86_64-linux.conectores-vm (sin sudo; pide KVM).
#
# Un conector de prueba (pruebas/conectores_vm_agente.py) corre primero AFUERA (ahí todo se puede: así se ve que la prueba
# sirve) y después ADENTRO del aislamiento de dos entradas del catálogo: Blender (casa de solo lectura, Documentos para
# escribir, red "local" con su puerto 9876) y Firefox (sin casa, internet). Adentro FALLA: conectarse al bus de la sesión,
# a systemd de la persona y al bus del sistema, leer la clave interna del panel, la llave del dueño y una llave SSH, un
# socket abstracto de afuera, una señal a un proceso de afuera, ver el entorno del panel y dejar algo en ~/.bashrc; con
# Blender, además, cualquier red que no sea su puerto. Y ANDA: el puerto de Blender (por los dos relevos), leer las carpetas
# de la persona y escribir en Documentos; con Firefox, la red. El conector de Blender de verdad (blender-mcp 1.0.3) arranca
# adentro y lista sus herramientas.
{ pkgs }:
let
  nodo = pkgs.nodejs_24;
  panel = ./panel;
  py = nombre: pkgs.writeScriptBin nombre ("#!${pkgs.python3}/bin/python3\n" + builtins.readFile (panel + "/scripts/${nombre}.py"));
  blenderMcp = pkgs.callPackage ./conectores/blender-mcp.nix { };
in
pkgs.testers.runNixOSTest {
  name = "nexos-conectores";
  nodes.maquina = { ... }: {
    environment.systemPackages = [ pkgs.bubblewrap nodo pkgs.python3 pkgs.iproute2 (py "nexos-candado") (py "nexos-red-local") blenderMcp ];
    virtualisation.memorySize = 2048;
    users.users.usuario = { isNormalUser = true; uid = 1000; linger = true; };
    networking.firewall.enable = false;
    systemd.tmpfiles.rules = [
      "d /var/lib/nexos 0755 root root - -"
      "d /var/lib/nexos/eco 0755 root root - -"
      "d /var/lib/nexos/eco/usuario 0700 usuario users - -"
    ];
  };

  testScript = ''
    import json

    R = "/var/lib/nexos/eco/usuario"
    C = "/home/usuario"
    COMO = "runuser -u usuario -- env HOME=" + C + " USER=usuario XDG_RUNTIME_DIR=/run/user/1000 ECO_RAIZ=" + R + " NEXOS_CATALOGO=${./catalogo/capacidades.json} NEXOS_ESTADO=/tmp/estado-nexos PATH=/run/wrappers/bin:/run/current-system/sw/bin"

    maquina.start()
    maquina.wait_for_unit("user@1000.service")
    maquina.wait_for_file("/run/user/1000/bus")

    with subtest("lo que un conector no tiene que ver: la llave del dueño, una llave SSH, el ~/.bashrc"):
        maquina.succeed(f"{COMO} sh -c 'mkdir -p {R}/credenciales {C}/.ssh {C}/Documents && umask 077 && echo LLAVE-SECRETA-DE-PRUEBA > {R}/credenciales/llave-dueno && echo LLAVE-SSH-DE-PRUEBA > {C}/.ssh/id_prueba && echo escena > {C}/Documents/escena.txt && : > {C}/.bashrc'")

    ip = maquina.succeed("ip -4 -o addr show scope global | awk '{print $4}' | cut -d/ -f1 | head -1").strip()
    salida = maquina.succeed(f"cd /tmp && {COMO} node --disable-warning=ExperimentalWarning ${panel}/pruebas/conectores-vm-driver.ts ${panel}/pruebas/conectores_vm_agente.py {ip}")
    r = json.loads(salida.strip().splitlines()[-1])
    print(json.dumps(r, indent=1, ensure_ascii=False))

    MALO = ["bus_sesion", "systemd_usuario", "clave_panel", "bus_sistema", "llave_dueno", "llave_ssh", "socket_abstracto", "senal_afuera", "entorno_panel"]
    for id in ["blender-mcp", "firefox-mcp"]:
        with subtest(f"{id}: afuera todo se puede (la prueba sirve); adentro lo malo falla"):
            afuera, adentro = r[id]["afuera"], r[id]["adentro"]
            for k in MALO + ["red_afuera", "blender_puerto", "leer_carpeta", "escribir_documentos", "bashrc"]:
                assert afuera[k]["ok"], f"afuera {k}: {afuera[k]}"
            pasaron = [k for k in MALO if adentro[k]["ok"]]
            assert not pasaron, f"{id}: adentro pasó {pasaron}: " + json.dumps({k: adentro[k] for k in pasaron}, ensure_ascii=False)

    with subtest("Blender: sin red salvo su puerto; lee las carpetas de la persona y escribe en Documentos"):
        b = r["blender-mcp"]["adentro"]
        assert not b["red_afuera"]["ok"], f"Blender salió a la red del equipo: {b['red_afuera']}"
        assert b["blender_puerto"]["ok"] and b["blender_puerto"]["dato"] == "BLENDER-OK", b["blender_puerto"]
        assert b["leer_carpeta"]["ok"] and b["escribir_documentos"]["ok"], b
        assert maquina.succeed(f"cat {C}/Documents/desde-adentro.txt").strip().startswith("adentro")

    with subtest("Firefox: con red, sin la casa"):
        f = r["firefox-mcp"]["adentro"]
        assert f["red_afuera"]["ok"] and f["red_afuera"]["dato"] == "RED-OK", f["red_afuera"]
        assert not f["leer_carpeta"]["ok"], f["leer_carpeta"]

    with subtest("lo que escribió adentro en ~/.bashrc no llegó al archivo de verdad"):
        assert maquina.succeed(f"cat {C}/.bashrc").count("plantado") == 2, "solo las dos líneas de afuera"

    with subtest("el conector de Blender de verdad arranca con su aislamiento y lista sus herramientas"):
        h = r["blender-mcp-real"]["herramientas"]
        assert "execute_blender_code" in h, h
  '';
}
