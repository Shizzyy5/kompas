#!/bin/sh
# Тесты API и карты на мини-SQL онлайн-версии вместо SQLite:
#   docker run --rm -v "<папка app>:/app" -w /app -e TZ=Asia/Almaty node:22-alpine sh demo/test-minisql.sh
set -e
[ -d node_modules ] || npm install --no-audit --no-fund --silent
node --disable-warning=ExperimentalWarning --import ./demo/minisql-register.mjs --test test/*.test.js
