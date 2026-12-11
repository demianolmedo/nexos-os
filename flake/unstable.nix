# Las herramientas de IA de nixos-unstable (cambian cada semana), igual en todos los equipos: la laptop y la VM
# (flake.nix) y los equipos que deja el instalador (instalador/grafico/equipo-flake.nix, que viaja como flake.nix).
# Claude Code sin doInstallCheck: no es libre de redistribuir, así que se baja y se arma en el equipo, y su control
# (correr `claude --version` dentro del armado) no hace falta; en la VM de prueba del 10-dic, el control equivalente de
# Antigravity dejó la instalación quieta. Claude Code y Codex son motores a pedido: no vienen en la base ni se bajan al
# instalar; se bajan cuando la persona elige ese motor (panel/servidor/motores-a-pedido.ts, nexos-apply instalar).
{ nixpkgs-unstable, system }:
let
  u = import nixpkgs-unstable { inherit system; config.allowUnfree = true; };
in
u // {
  claude-code = u.claude-code.overrideAttrs (_: { doInstallCheck = false; });
}
