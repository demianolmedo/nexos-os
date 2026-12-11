# Conector oficial de Blender (Blender Lab, https://projects.blender.org/lab/blender_mcp), versión fija y con huella
# (docs/control-de-apps-spec.md, 13.4): el servidor MCP (blmcp) y el complemento de Blender de la release v1.0.3,
# GPL-3.0-or-later. No viene en la imagen: lo instala NexOS (nexos-apply) cuando la persona acepta la tarjeta de Blender.
# Las huellas son las de los archivos publicados (sha256 del archivo, leídas el 9-dic-2026).
{ lib, python3Packages, fetchurl, unzip }:
let
  version = "1.0.3";
  # El .mcpb de la release es un zip con la fuente completa del servidor (pyproject.toml, blmcp/ y su documentación).
  servidor = fetchurl {
    url = "https://projects.blender.org/lab/blender_mcp/releases/download/v${version}/blender-${version}.mcpb";
    hash = "sha256-1v4E3Rd2f3x/tFIULx8OZ4fbV120nzl2oWYUJoO1uX4=";
  };
  # El complemento (extensión "mcp" para Blender 5.1 o más): abre el puerto local con el que habla el servidor.
  complemento = fetchurl {
    url = "https://projects.blender.org/lab/blender_mcp/releases/download/v${version}/mcp-${version}.zip";
    hash = "sha256-p6nagWGSUC5aCiAqOWRE4ma0fY/E90rUaYBIvUMEBwc=";
  };
in
python3Packages.buildPythonApplication {
  pname = "nexos-blender-mcp";
  inherit version;
  pyproject = true;
  src = servidor;
  nativeBuildInputs = [ unzip ];
  unpackCmd = "unzip -q $curSrc -d fuente";
  sourceRoot = "fuente";
  build-system = [ python3Packages.setuptools ];
  dependencies = with python3Packages; [ docutils mcp pyyaml ] ++ (mcp.optional-dependencies.cli or [ ]);
  pythonRelaxDeps = [ "mcp" ];
  postInstall = ''
    install -Dm644 ${complemento} $out/share/nexos/blender/mcp-${version}.zip
  '';
  doCheck = false;
  pythonImportsCheck = [ "blmcp" ];
  meta = {
    description = "Conector MCP oficial de Blender (Blender Lab), para NexOS";
    homepage = "https://www.blender.org/lab/mcp-server/";
    license = lib.licenses.gpl3Plus;
    mainProgram = "blender-mcp";
  };
}
