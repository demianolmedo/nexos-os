#!/usr/bin/env bash
# Rehace las 12 animaciones de la guía de gestos (spec de gestos, 12.3 y 13.7).
#   1. Render (Blender 5.x, sin ventana; unos 13 min con GPU):  blender -b -P mano.py -- CUADROS todos
#   2. Este script: WebM VP9 de 240 x 240 a 24 cuadros por segundo y una imagen fija WebP por gesto.
# Uso: hacer.sh CUADROS DESTINO   (DESTINO: flake/panel/ui/gestos). Necesita ffmpeg con libvpx-vp9 y cwebp.
set -euo pipefail
CUADROS=${1:?carpeta con los PNG de mano.py}; DESTINO=${2:?carpeta de destino}
mkdir -p "$DESTINO"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
# gesto:cuadro de la imagen fija (el más claro: el indicador completo o la flecha al final del recorrido)
for par in armar:40 barrido:24 arriba:24 abajo:24 puno:46 dos:30 dos_barrido:25 pulgar:26 pinza:22 borde:72 desplazar:25 contar:60; do
  g=${par%%:*}; f=${par##*:}
  ffmpeg -v error -y -framerate 24 -i "$CUADROS/$g/%04d.png" -vf "scale=240:240:flags=lanczos" \
    -c:v libvpx-vp9 -b:v 0 -crf 30 -pix_fmt yuv420p -row-mt 1 -deadline good -cpu-used 1 -an "$DESTINO/$g.webm"
  ffmpeg -v error -y -i "$CUADROS/$g/$(printf %04d "$f").png" -vf "scale=240:240:flags=lanczos" "$tmp/$g.png"
  cwebp -quiet -q 84 "$tmp/$g.png" -o "$DESTINO/$g.webp"
done
du -ch "$DESTINO"/*.webm "$DESTINO"/*.webp | tail -1   # tope de la spec: 2,5 MB entre los 12 (13.7)
