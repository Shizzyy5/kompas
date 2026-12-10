// Глобальные объекты Node.js, которые использует код сервера: Buffer и process.env.
// Buffer — свой, небольшой: только то, что нужно серверу Компаса (кодировки utf8/base64/base64url/hex/ascii, чтение чисел).
const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function toB64(u) {
  let s = '';
  for (let i = 0; i < u.length; i += 3) {
    const n = (u[i] << 16) | ((u[i + 1] ?? 0) << 8) | (u[i + 2] ?? 0);
    s += b64[n >> 18] + b64[(n >> 12) & 63] + (i + 1 < u.length ? b64[(n >> 6) & 63] : '=') + (i + 2 < u.length ? b64[n & 63] : '=');
  }
  return s;
}
function fromB64(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((s.length * 3) / 4)); let o = 0, acc = 0, bits = 0;
  for (const ch of s) { acc = ((acc << 6) | b64.indexOf(ch)) & 0xffffff; bits += 6; if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 255; } }
  return out.subarray(0, o);
}
export class Buffer extends Uint8Array {
  static from(v, enc = 'utf8') {
    if (typeof v === 'string') {
      let u;
      if (enc === 'base64' || enc === 'base64url') u = fromB64(v);
      else if (enc === 'hex') { u = new Uint8Array(v.length >> 1); for (let i = 0; i < u.length; i++) u[i] = parseInt(v.substr(i * 2, 2), 16); }
      else if (enc === 'ascii' || enc === 'latin1' || enc === 'binary') u = Uint8Array.from(v, (c) => c.charCodeAt(0) & 255);
      else u = new TextEncoder().encode(v);
      const b = new Buffer(u.length); b.set(u); return b;
    }
    if (v instanceof ArrayBuffer) { const b = new Buffer(v.byteLength); b.set(new Uint8Array(v)); return b; }
    if (ArrayBuffer.isView(v)) { const b = new Buffer(v.byteLength); b.set(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)); return b; }
    if (Array.isArray(v)) { const b = new Buffer(v.length); b.set(v); return b; }
    throw new TypeError('Buffer.from: unsupported value');
  }
  static alloc(n, fill = 0) { const b = new Buffer(n); if (fill) b.fill(fill); return b; }
  static isBuffer(x) { return x instanceof Buffer; }
  static byteLength(s) { return typeof s === 'string' ? new TextEncoder().encode(s).length : s.byteLength; }
  static concat(list, total) {
    const n = total ?? list.reduce((a, b) => a + b.length, 0), out = new Buffer(n); let o = 0;
    for (const b of list) { out.set(b.subarray(0, n - o), o); o += b.length; if (o >= n) break; }
    return out;
  }
  toString(enc = 'utf8', start = 0, end = this.length) {
    const u = new Uint8Array(this.buffer, this.byteOffset + start, Math.max(0, Math.min(end, this.length) - start));
    if (enc === 'base64') return toB64(u);
    if (enc === 'base64url') return toB64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    if (enc === 'hex') return Array.from(u, (x) => x.toString(16).padStart(2, '0')).join('');
    if (enc === 'ascii' || enc === 'latin1' || enc === 'binary') return Array.from(u, (x) => String.fromCharCode(enc === 'ascii' ? x & 127 : x)).join('');
    return new TextDecoder().decode(u);
  }
  equals(b) { return this.length === b.length && this.every((x, i) => x === b[i]); }
  readUInt8(o = 0) { return this[o]; }
  readUInt16BE(o = 0) { return (this[o] << 8) | this[o + 1]; }
  readUInt32BE(o = 0) { return ((this[o] << 24) >>> 0) + ((this[o + 1] << 16) | (this[o + 2] << 8) | this[o + 3]); }
  toJSON() { return { type: 'Buffer', data: Array.from(this) }; }
}
globalThis.Buffer = Buffer;
globalThis.process = globalThis.process || { env: { TZ: 'Asia/Almaty' } };
