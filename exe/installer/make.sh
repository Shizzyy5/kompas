#!/bin/sh
# Сборка установщика Kompas-Setup.exe (в Docker, на Linux).
#   1) Kompas.exe:   docker run --rm -v "<app>:/w" -v "<tmp>:/out" node:22-alpine sh /w/exe/build.sh
#   2) установщик:   docker run --rm -v "<app>:/w:ro" -v "<tmp>:/in:ro" -v "<куда>:/out" debian:bookworm-slim sh /w/exe/installer/make.sh
set -e
# Без UTF-8-локали makensis падает на русских именах файлов.
export LANG=C.UTF-8 LC_ALL=C.UTF-8
apt-get update -qq >/dev/null && apt-get install -y -qq nsis perl >/dev/null
VERSION=$(sed -n 's/.*"version": *"\([0-9.]*\)".*/\1/p' /w/package.json | head -1)
rm -rf /stage && mkdir -p /stage/tools /stage/kiosk
cp /in/Kompas.exe /stage/Kompas.exe
# Без чёрного окна консоли: подсистема Windows GUI (поле Subsystem в заголовке PE: 3 → 2).
perl -e 'open F, "+<", $ARGV[0] or die; binmode F; read F, $h, 64; $pe = unpack("V", substr($h, 0x3c, 4));
  seek F, $pe, 0; read F, $s, 4; die "not PE\n" unless $s eq "PE\0\0";
  seek F, $pe + 92, 0; read F, $v, 2; $v = unpack("v", $v); die "subsystem $v\n" unless $v == 3 || $v == 2;
  seek F, $pe + 92, 0; print F pack("v", 2); close F' /stage/Kompas.exe
cp -r /w/public /stage/public
cp -r /w/kiosk/windows /stage/kiosk/windows
cp /w/exe/installer/service.ps1 /stage/tools/service.ps1
# Установленная версия: данные — в ProgramData (Program Files только для чтения).
printf '{ "dataDir": "%%ProgramData%%\\\\Kompas\\\\data" }\n' > /stage/kompas.json
# Инструкция для Блокнота: UTF-8 с BOM и переводы строк Windows.
printf '\357\273\277' > "/stage/Инструкция.txt"
sed 's/\r*$/\r/' "/w/exe/installer/Инструкция.txt" | sed '1s/^\xEF\xBB\xBF//' >> "/stage/Инструкция.txt"
# makensis падает на папке, смонтированной из Windows, — собираем из копии.
mkdir -p /nsi && cp /w/exe/installer/kompas.nsi /nsi/ && cd /nsi
makensis -V2 -INPUTCHARSET UTF8 -DVERSION="$VERSION" kompas.nsi
ls -la /out/Kompas-Setup.exe
cat /stage/kompas.json
