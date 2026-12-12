# Prueba de NixOS en una VM del vigía de la máquina (docs/conciencia-de-la-maquina-spec.md, criterios 1 y 11). Lo que pide
# root (llenar la raíz de verdad) va acá y no en la laptop: nix build .#checks.x86_64-linux.vigia-vm (sin sudo; pide KVM).
#  - Criterio 1: con el mismo módulo de la imagen (vigia.nix), una máquina recién arrancada, sin tocar nada, tiene el vigía
#    activo y la bitácora del día en la raíz del núcleo, con los permisos para que el núcleo la lea.
#  - Criterio 11: la raíz al 91 %: la línea de cruce, el problema abierto en pendientes.json (con su aviso pedido) y, al
#    liberar, la línea de resuelto y el problema cerrado.
#  - Criterio 21 (con el núcleo, fase 2): con la raíz al 97 % durante 10 minutos, el estado vigente tiene la línea
#    "[rojo] Máquina: disco / al 9…" (el vigía la marca "nivel": "rojo" y el timer de eco-cli.nix corre `eco maquina
#    estado`); al liberar, la misma línea pasa a [verde] con "resuelto". Ninguna otra línea del estado vigente cambia.
#  - Criterio 20: el diario del día terminado (`eco maquina diario`) queda en cerebro/sistema/maquina/<día>.md, con su
#    frontmatter.
{ pkgs, ecoNucleo }:
let
  cli = import ./eco-cli.nix { inherit pkgs ecoNucleo; };
in
pkgs.testers.runNixOSTest {
  name = "nexos-vigia";
  nodes.maquina = { ... }: {
    imports = [ ./vigia.nix ];
    # El núcleo como lo deja eco.nix (sin la app web: acá alcanza con `eco` y nexos-eco-iniciar).
    environment.pathsToLink = [ "/share/eco-kit" ];
    environment.systemPackages = [ cli.kit cli.eco cli.iniciar pkgs.git ];
    systemd.user.timers = cli.maquina.timers;
    virtualisation.diskSize = 2048;
    # La persona del equipo, con su sesión de usuario desde el arranque (como el inicio automático de la imagen).
    users.users.persona = { isNormalUser = true; extraGroups = [ "wheel" ]; linger = true; };
    # La raíz del núcleo como la arma eco.nix (y la carpeta panel/ que comparten el panel y el núcleo).
    systemd.tmpfiles.rules = [
      "d /var/lib/nexos 0755 root root - -"
      "d /var/lib/nexos/eco 0755 root root - -"
      "d /var/lib/nexos/eco/persona 0700 persona users - -"
      "d /var/lib/nexos/eco/persona/panel 0750 persona users - -"
      "d /var/lib/nexos/eco/persona/compartido 0750 persona users - -"
    ];
    # En la prueba el disco se mira cada 3 s (en el equipo, cada 5 minutos).
    systemd.user.services = cli.maquina.services // { nexos-vigia.environment.NEXOS_VIGIA_DISCO_S = "3"; };
  };

  testScript = ''
    import json

    M = "/var/lib/nexos/eco/persona/panel/maquina"
    USUARIO = "runuser -u persona -- env XDG_RUNTIME_DIR=/run/user/1000"

    def pendientes():
        return json.loads(maquina.succeed(f"cat {M}/pendientes.json")).get("abiertos", {})

    def bitacora():
        salida = maquina.succeed(f"cat {M}/*.jsonl")
        return [json.loads(l) for l in salida.splitlines() if l.strip()]

    maquina.start()
    maquina.wait_for_unit("user@1000.service")

    with subtest("criterio 1: viene prendido, sin tocar nada, con la bitácora del día en la raíz del núcleo"):
        maquina.wait_until_succeeds(f"{USUARIO} systemctl --user is-active nexos-vigia", timeout=90)
        maquina.wait_until_succeeds(f"test -s {M}/$(date +%F).jsonl", timeout=60)
        permisos = maquina.succeed(f"stat -c '%a %U' {M} {M}/$(date +%F).jsonl").split()
        assert permisos == ["750", "persona", "640", "persona"], permisos
        assert any(e["tipo"] == "vigia" and "arrancó" in e["que"] for e in bitacora())
        assert "SystemMaxUse=300M" in maquina.succeed("cat /etc/systemd/journald.conf")
        assert "Storage=none" in maquina.succeed("cat /etc/systemd/coredump.conf")
        print(maquina.succeed(f"{USUARIO} systemctl --user status nexos-vigia --no-pager | head -12"))

    with subtest("criterio 11: la raíz al 91 %, el cruce, el pendiente con su aviso y el cierre al liberar"):
        tam, usado, libre = (int(x) for x in maquina.succeed("df -B1 --output=size,used,avail / | tail -1").split())
        falta = int(0.915 * (usado + libre)) - usado
        maquina.succeed(f"fallocate -l {falta} /relleno")
        print(maquina.succeed("df -h /"))
        maquina.wait_until_succeeds(f"grep -q 'disco:/' {M}/pendientes.json", timeout=60)
        p = pendientes()["disco:/"]
        print(p)
        assert p["grav"] == "aviso" and p["avisado"] and p["que"].startswith("disco / al 9"), p
        # La línea se escribe cuando el evento deja de repetirse (3 s): se espera a que esté.
        maquina.wait_until_succeeds(f"grep -q '\"tipo\":\"disco\"' {M}/$(date +%F).jsonl", timeout=30)
        cruce = [e for e in bitacora() if e["tipo"] == "disco"]
        assert cruce and cruce[0]["que"].startswith("disco / al 9") and cruce[0]["grav"] == "aviso", cruce
        maquina.succeed("rm /relleno")
        maquina.wait_until_succeeds(f"! grep -q 'disco:/' {M}/pendientes.json", timeout=60)
        maquina.wait_until_succeeds(f"grep -q 'resuelto' {M}/$(date +%F).jsonl", timeout=30)
        cierre = [e for e in bitacora() if e["tipo"] == "disco" and "resuelto" in e["que"]]
        print(cierre)
        assert cierre and cierre[0].get("resuelto") == "disco:/", cierre

    with subtest("criterio 21: la raíz al 97 % durante 10 minutos es una línea [rojo] Máquina: en el estado vigente"):
        R = "/var/lib/nexos/eco/persona"
        # La raíz del núcleo como la arma nexos-eco-iniciar (y un archivo del panel: el núcleo sabe que corre con la isla).
        maquina.succeed(f"{USUARIO} HOME=~persona ECO_KIT=/run/current-system/sw/share/eco-kit nexos-eco-iniciar || true")
        maquina.succeed(f"test -s {R}/config.json && test -s {R}/cerebro/estado_vigente.md")
        maquina.succeed(f"echo '{{\"version\":1,\"capacidades\":[],\"esperando_ok\":[]}}' > {R}/panel/capacidades.json && chown persona {R}/panel/capacidades.json")
        ajenas = lambda t: [l for l in t.splitlines() if "Máquina:" not in l and not l.startswith("#")]
        antes = ajenas(maquina.succeed(f"cat {R}/cerebro/estado_vigente.md"))
        tam, usado, libre = (int(x) for x in maquina.succeed("df -B1 --output=size,used,avail / | tail -1").split())
        maquina.succeed(f"fallocate -l {int(0.975 * (usado + libre)) - usado} /relleno")
        print(maquina.succeed("df -h /"))
        maquina.wait_until_succeeds(f"grep -Eq '\"nivel\": ?\"rojo\"' {M}/pendientes.json", timeout=60)
        # 10 minutos abierto y el timer de cada minuto (eco-cli.nix): la línea en rojo.
        maquina.wait_until_succeeds(f"grep -q '\\[rojo\\] Máquina: disco / al 9' {R}/cerebro/estado_vigente.md", timeout=900)
        print(maquina.succeed(f"grep 'Máquina:' {R}/cerebro/estado_vigente.md"))
        maquina.succeed("rm /relleno")
        maquina.wait_until_succeeds(f"grep -q '\\[verde\\] Máquina: disco / al 9.*resuelto' {R}/cerebro/estado_vigente.md", timeout=300)
        print(maquina.succeed(f"grep 'Máquina:' {R}/cerebro/estado_vigente.md"))
        assert ajenas(maquina.succeed(f"cat {R}/cerebro/estado_vigente.md")) == antes, "ninguna otra línea cambia"

    with subtest("criterio 20: el diario del día terminado en el cerebro, sin modelo"):
        R = "/var/lib/nexos/eco/persona"
        hoy = maquina.succeed("date +%F").strip()
        manana = maquina.succeed("date -d tomorrow +%F").strip()
        maquina.succeed(f"{USUARIO} eco maquina diario --hoy {manana}")
        diario = maquina.succeed(f"cat {R}/cerebro/sistema/maquina/{hoy}.md")
        print(diario[:600])
        assert "tipo: diario-maquina" in diario and f"fecha: {hoy}" in diario, diario[:300]
  '';
}
