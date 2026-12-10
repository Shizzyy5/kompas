// Замена node:fs для онлайн-версии: файлы (пароль, картинки планов) живут в памяти страницы.
export const files = new Map();
const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' });
export const mkdirSync = () => {};
export function writeFileSync(p, data) { files.set(p, typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)); }
export function readFileSync(p, enc) {
  const b = files.get(p); if (!b) throw enoent(p);
  return enc ? new TextDecoder().decode(b) : Buffer.from(b);
}
export const existsSync = (p) => files.has(p);
export const rmSync = (p) => { files.delete(p); };
export default { files, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync };
