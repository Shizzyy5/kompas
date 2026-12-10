// Для проверки мини-SQL: подменяет node:sqlite на demo/shims/minisql.js в тестах API (demo/test-minisql.sh).
export async function resolve(spec, ctx, next) {
  if (spec === 'node:sqlite') return { url: new URL('./minisql-node.mjs', import.meta.url).href, shortCircuit: true };
  return next(spec, ctx);
}
