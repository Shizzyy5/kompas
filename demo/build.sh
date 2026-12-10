#!/bin/sh
# Сборка онлайн-версии Компаса (папка для публикации как страница):
#   docker run --rm -v "<папка app>:/w" -v "<куда>:/out" node:22-alpine sh /w/demo/build.sh
# В страницу попадает только наш код: сервер из src/ + замены модулей Node.js из demo/shims/
# (свой мини-SQL вместо SQLite, свой Buffer). Чужих библиотек и шрифтов нет; esbuild нужен только для склейки.
set -e
mkdir -p /tmp/b && cd /tmp/b
[ -f package.json ] || npm init -y >/dev/null
npm i --no-audit --no-fund --silent esbuild@0.24.2
cd /w
O=/out
rm -rf "$O"/* 2>/dev/null || true
mkdir -p "$O/admin" "$O/panel" "$O/shared" "$O/fonts" "$O/demo"

# 1. Сервер Компаса для браузера: настоящий код из src/ + замены модулей Node.js
/tmp/b/node_modules/.bin/esbuild demo/server-entry.mjs --bundle --platform=browser --format=iife \
  --global-name=KompasServer --target=es2022 --log-level=error \
  --alias:node:sqlite=./demo/shims/minisql.js --alias:node:fs=./demo/shims/fs.js --alias:node:path=./demo/shims/path.js \
  --alias:node:crypto=./demo/shims/crypto.js --alias:exceljs=./demo/shims/exceljs.js \
  --inject:./demo/shims/globals.js --outfile="$O/server.js"
if grep -q "node_modules" "$O/server.js"; then echo "foreign code in server.js"; exit 1; fi

# 2. Оболочка и связь
cp demo/index.html "$O/index.html"
cp demo/client.js "$O/demo/client.js"

# 3. Админка и панель — как есть, только пути из абсолютных в относительные; шрифт — системный
cp public/admin/admin.css public/admin/admin.js "$O/admin/"
cp public/panel/panel.css public/panel/panel.js "$O/panel/"
cp public/shared/route.js public/shared/i18n.js "$O/shared/"
echo "/* онлайн-версия: системный шрифт */" > "$O/fonts/onest.css"
sed -e 's#src="/shared/i18n.js"#src="../shared/i18n.js"#' -e 's#href="/fonts/onest.css"#href="../fonts/onest.css"#' -e 's#href="/admin/admin.css"#href="admin.css"#' \
    -e 's#<script src="/shared/route.js"></script>#<script src="../demo/client.js"></script>\n<script src="../shared/route.js"></script>#' \
    -e 's#src="/admin/admin.js"#src="admin.js"#' public/admin/index.html > "$O/admin/index.html"
sed -e 's#src="/shared/i18n.js"#src="../shared/i18n.js"#' -e 's#<link rel="manifest" href="/panel/manifest.webmanifest">##' -e 's#href="/fonts/onest.css"#href="../fonts/onest.css"#' \
    -e 's#href="/panel/panel.css"#href="panel.css"#' \
    -e 's#<script src="/shared/route.js"></script>#<script src="../demo/client.js"></script>\n<script src="../shared/route.js"></script>#' \
    -e 's#src="/panel/panel.js"#src="panel.js"#' public/panel/index.html > "$O/panel/index.html"
# служебный регистратор офлайн-кэша в рамке не нужен
sed -i "s#if ('serviceWorker' in navigator) navigator.serviceWorker.register#if (false) navigator.serviceWorker.register#" "$O/panel/panel.js"

for f in "$O/admin/index.html" "$O/panel/index.html"; do
  grep -q 'demo/client.js' "$f" || { echo "client.js not injected: $f"; exit 1; }
  if grep -n 'src="/\|href="/' "$f"; then echo "absolute paths left: $f"; exit 1; fi
done
find "$O" -type f | sed "s#^$O/##" | sort
echo "demo built"
