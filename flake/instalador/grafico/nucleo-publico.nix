# El núcleo de la app como se publica (lo que deja publicar/exportar.py del repo de la app): nucleo/, app/ y anfitrion/
# sin lo generado ni el enlace al binario del anfitrión, más LICENSE, NOTICE y publicar/excepciones.txt si están.
# Es lo que la ISO lleva adentro y con lo que arma la base: el equipo instalado lo vuelve a leer de su carpeta con el
# mismo nombre ("source") y el mismo contenido, así que cae en la misma ruta de la tienda y no se rearma nada.
{ lib }:
src:
let
  raiz = toString src + "/";
  fuera = [ "node_modules" "target" "dist" "dist-web" "dist-real" "salida" "salida-mapa" "test-results"
            "playwright-report" "__pycache__" ".DS_Store" ".git" ];
in
builtins.path {
  path = src;
  name = "source";
  filter = ruta: tipo:
    let
      rel = lib.removePrefix raiz (toString ruta);
      primero = builtins.head (lib.splitString "/" rel);
      base = baseNameOf ruta;
    in
    (builtins.elem primero [ "nucleo" "app" "anfitrion" ] || builtins.elem rel [ "LICENSE" "NOTICE" "publicar" "publicar/excepciones.txt" ])
    && !(builtins.elem base fuera)
    && !(lib.hasSuffix ".pyc" base)
    && rel != "nucleo/bin/eco-anfitrion";
}
