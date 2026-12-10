// Замена node:path (только то, что нужно серверу Компаса).
export const join = (...p) => p.filter(Boolean).join('/').replace(/\/+/g, '/');
export const dirname = (p) => { const i = String(p).lastIndexOf('/'); return i > 0 ? p.slice(0, i) : '/'; };
export default { join, dirname };
