#!/bin/sh
# Сборка Компас.exe (Windows x64) в Docker:
#   docker run --rm -v "<папка app>:/w" -v "<куда положить>:/out" node:22-alpine sh /w/exe/build.sh
# Результат: /out/Kompas.exe — node.exe той же версии с вшитым приложением (Node.js SEA).
set -e
V=$(node -v)
mkdir -p /tmp/b /tmp/o
cd /tmp/b
npm init -y >/dev/null
npm i --no-audit --no-fund --silent esbuild@0.24.2 postject@1.0.0-alpha.6
cd /w
[ -d node_modules ] || npm install --omit=dev --no-audit --no-fund --silent
/tmp/b/node_modules/.bin/esbuild exe/entry.mjs --bundle --platform=node --format=cjs --target=node22 \
  --external:@aws-sdk/client-s3 --log-level=error --outfile=/tmp/o/kompas.cjs
cat > /tmp/o/sea.json <<EOF
{ "main": "/tmp/o/kompas.cjs", "output": "/tmp/o/sea.blob", "disableExperimentalSEAWarning": true, "useSnapshot": false, "useCodeCache": false }
EOF
node --experimental-sea-config /tmp/o/sea.json
cd /tmp/o
wget -q "https://nodejs.org/dist/$V/node-$V-win-x64.zip"
unzip -q -j "node-$V-win-x64.zip" "node-$V-win-x64/node.exe"
mv node.exe Kompas.exe
/tmp/b/node_modules/.bin/postject Kompas.exe NODE_SEA_BLOB sea.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2 >/dev/null
cp Kompas.exe /out/Kompas.exe
echo "built Kompas.exe with node $V"
