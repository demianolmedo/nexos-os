---
name: imagenes
description: Achicar, convertir de formato, girar y recortar fotos sin abrir ninguna app (ImageMagick); GIMP o Inkscape sin ventana si están instalados.
version: 1
origen: nexos
disparadores: foto, fotos, imagen, imagenes, achicar, achica, redimensionar, jpg, jpeg, png, webp, recortar, girar, rotar
---

# Imágenes

## Cuándo sí y cuándo no
- Sí: "achicá esta foto a 800 de ancho y pasala a JPG", "girala", "recortá…", "pasala a PNG".
- No: retoques artísticos (capas, pinceles): eso es GIMP, y su lienzo no se maneja por controles.

## Camino (escalera: por archivo primero)
1. `nexos-imagen` con `comando`. No abre ventanas. El original nunca se toca: el resultado va al lado, con otro nombre.
2. Si la persona quiere verla: `abrir_app` con `archivo` = la ruta nueva, una vez, al final.

## Cuál es "esta foto"
- Si hay un visor de imágenes al frente: el título de la ventana (`ventanas` con accion listar) trae el nombre del archivo; buscalo con `find ~ -name '<nombre>' 2>/dev/null | head -3`.
- Si está el gestor de archivos al frente: `app` con accion leer y buscar el seleccionado.
- Si no se sabe: preguntá cuál, con el nombre de las últimas de Descargas e Imágenes (`ls -t "$(xdg-user-dir DOWNLOAD)" | head`).

## Órdenes que funcionan
- `nexos-imagen achicar "<ruta>" --ancho 800 --formato jpg` (solo achica, nunca agranda)
- `nexos-imagen convertir "<ruta>" --formato png`
- `nexos-imagen girar "<ruta>" --grados 90`
- `nexos-imagen recortar "<ruta>" --ancho 400 --alto 300 --x 0 --y 0`
- `nexos-imagen info "<ruta>"` (ancho, alto y formato)
- GIMP sin ventana (si está): `gimp-console-3.0 -i -b '<guion>' -b '(gimp-quit 0)'`. Inkscape sin ventana: `inkscape --export-type=png --export-width=800 "<archivo.svg>"`. [a verificar en el equipo]

## Cómo se comprueba
La primera línea es HECHO solo si el archivo nuevo existe y, medido con ImageMagick, tiene el ancho y el formato pedidos. Dice también la medida del original, que queda igual.

## Errores conocidos
- Un PNG con transparencia pasado a JPG queda con fondo blanco.
- Si la foto ya era más chica que lo pedido, no se agranda y lo dice.

## Prueba en el equipo
Pendiente: `nexos-imagen achicar /run/current-system/sw/share/nexos/escritorio/logo-fondo.png --ancho 80 --formato jpg` con la carpeta de salida cambiada a /tmp (copiar antes la imagen). Resultado: se anota acá.
