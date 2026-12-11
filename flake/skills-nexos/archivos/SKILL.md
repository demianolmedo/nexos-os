---
name: archivos
description: Buscar, mover, copiar, renombrar, comprimir y descomprimir archivos y carpetas de la persona con comandos, con las reglas de confirmación de siempre.
version: 1
origen: nexos
disparadores: archivo, archivos, carpeta, carpetas, comprimir, descomprimir, zip, renombrar, mover archivos, copiar archivos, buscar archivo, descargas
---

# Archivos y carpetas

## Cuándo sí y cuándo no
- Sí: "buscá el PDF de la factura", "mové las fotos de Descargas a Imágenes", "comprimí esta carpeta", "renombrá…".
- No: abrir un archivo para verlo (eso es `abrir_app` con `archivo`); documentos de oficina (skill documentos).

## Camino
Por `comando`: es el escalón 2 (sin ventanas). El gestor de archivos solo si la persona pide verlo: `abrir_app` con `archivo` = la carpeta.

## Órdenes que funcionan
- Las carpetas de la persona: `xdg-user-dir DOCUMENTS`, `xdg-user-dir DOWNLOAD`, `xdg-user-dir PICTURES`.
- Buscar por nombre: `find "$(xdg-user-dir DOCUMENTS)" -iname '*factura*' -newermt '-30 days' 2>/dev/null | head -20`
- Buscar texto adentro: `rg -il "texto" "$(xdg-user-dir DOCUMENTS)" | head -20`
- Mover o copiar sin pisar: `mv -n origen destino/`, `cp -n origen destino/` (después, `ls` del destino).
- Renombrar: `mv -n "viejo.pdf" "nuevo.pdf"`.
- Comprimir: `cd "<carpeta padre>" && zip -qr "Nombre.zip" "Carpeta"`; descomprimir: `unzip -n "archivo.zip" -d "destino"`.
- Tamaño: `du -sh "<ruta>"`.

## Cómo se comprueba
- Después de mover, copiar o renombrar: `ls -la` del destino y que el origen ya no esté (al mover).
- Después de comprimir: `unzip -l` del zip, con la cantidad de archivos.
- Decí la ruta final y cuántos archivos fueron.

## Reglas
- Borrar dentro de las carpetas de la persona tiene respaldo (punto de restauración): no se pregunta. Borrar de forma recursiva fuera de ellas, o en una carpeta entera de primer nivel, pide permiso solo (lo frena `comando`).
- Nunca tocar carpetas ocultas de configuración ni credenciales (`~/.ssh`, `~/.claude`, `~/.config/...`).
- Nunca pisar: `-n` en mv y cp.

## Errores conocidos
- En este equipo las carpetas pueden estar en inglés (Documents, Downloads): usar `xdg-user-dir`, no adivinar.

## Prueba en el equipo
Pendiente: `mkdir -p /tmp/prueba-archivos && cp -n /etc/hostname /tmp/prueba-archivos/ && cd /tmp && zip -qr prueba.zip prueba-archivos && unzip -l prueba.zip`. Resultado: se anota acá.
