// Защита входа: пароли (scrypt), сессии, роли, ограничение попыток, блокировка учётных записей,
// двухфакторный вход (TOTP, RFC 6238) с резервными кодами, доступ к админке только из нужной сети.
import { scryptSync, randomBytes, timingSafeEqual, createHash, createHmac } from 'node:crypto';

export const COOKIE = 'kompas_sid';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;  // не дольше рабочего дня
const SESSION_IDLE_MS = 30 * 60 * 1000;      // без действий 30 минут — нужно войти снова
const TOUCH_MS = 60 * 1000;                  // время последнего действия пишем не чаще раза в минуту

// ---------- пароли ----------
export function hashPassword(pw) {
  const salt = randomBytes(16);
  const key = scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

export function verifyPassword(pw, stored) {
  const [alg, s, k] = String(stored).split('$');
  if (alg !== 'scrypt' || !s || !k || typeof pw !== 'string') return false;
  const key = Buffer.from(k, 'base64');
  const got = scryptSync(pw, Buffer.from(s, 'base64'), key.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(key, got);
}

export const PASSWORD_RULE = 'Пароль: не короче 12 символов, с буквами и цифрами, без логина и без простых сочетаний вроде qwerty123456.';
// Слова, которые первыми пробуют при подборе (после удаления цифр и знаков, без учёта регистра).
const WEAK = new Set(['qwerty', 'qwertyuiop', 'qwertyu', 'asdfgh', 'asdfghjkl', 'zxcvbn', 'qwe', 'asd', 'abc', 'abcdef', 'password', 'passw', 'pass',
  'parol', 'пароль', 'admin', 'administrator', 'админ', 'kompas', 'компас', 'school', 'shkola', 'школа', 'mektep', 'мектеп', 'letmein', 'welcome',
  'йцукен', 'йцукенгшщзхъ', 'фывапр', 'test', 'user', 'iloveyou', 'monkey', 'dragon', 'football', 'secret', 'qazwsx', 'zaq', 'xsw']);
// null — пароль подходит; иначе — что не так.
export function passwordProblem(pw, login = '') {
  if (typeof pw !== 'string' || pw.length < 12) return PASSWORD_RULE;
  if (pw.length > 200) return 'Пароль: не длиннее 200 символов.';
  if (!/\d/.test(pw) || !/\p{L}/u.test(pw)) return PASSWORD_RULE;
  const low = pw.toLowerCase();
  if (login && login.length >= 3 && low.includes(login.toLowerCase())) return 'Пароль не должен содержать логин.';
  const letters = low.replace(/[^\p{L}]/gu, '');
  if (WEAK.has(letters) || new Set(low).size < 6 || /(.)\1{4}/.test(low) || /(0123|1234|2345|3456|4567|5678|6789|7890|9876|8765|7654|6543|5432|4321|3210)\d{4}/.test(low)) {
    return 'Слишком простой пароль: его легко подобрать. Возьмите три-четыре несвязанных слова и цифры.';
  }
  return null;
}
export const passwordOk = (pw, login) => passwordProblem(pw, login) === null;

export const newToken = (bytes = 24) => randomBytes(bytes).toString('base64url');
// В базе хранится только хэш токена сессии: копия базы не даёт войти чужими сессиями.
export const tokenHash = (t) => createHash('sha256').update(String(t)).digest('base64url');

// ---------- сессии ----------
export function createSession(db, userId) {
  const id = newToken(32), now = Date.now();
  db.run('DELETE FROM sessions WHERE expires_at < ? OR last_seen < ?', now, now - SESSION_IDLE_MS);
  db.run('INSERT INTO sessions(id, user_id, expires_at, last_seen) VALUES (?,?,?,?)', tokenHash(id), userId, now + SESSION_TTL_MS, now);
  return id;
}

export function sessionUser(db, sid) {
  if (!sid || typeof sid !== 'string' || sid.length > 100) return null;
  const h = tokenHash(sid), now = Date.now();
  const r = db.get(`SELECT u.id, u.login, u.name, u.role, u.must_change, u.totp_secret, s.expires_at, s.last_seen FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.id = ? AND u.disabled = 0`, h);
  if (!r) return null;
  if (r.expires_at < now || r.last_seen < now - SESSION_IDLE_MS) { db.run('DELETE FROM sessions WHERE id = ?', h); return null; }
  if (now - r.last_seen > TOUCH_MS) db.run('UPDATE sessions SET last_seen = ? WHERE id = ?', now, h);
  return { id: r.id, login: r.login, name: r.name, role: r.role, mustChange: !!r.must_change, twofa: !!r.totp_secret };
}
export const deleteSession = (db, sid) => { if (sid) db.run('DELETE FROM sessions WHERE id = ?', tokenHash(sid)); };
export const deleteUserSessions = (db, userId, exceptSid) => (exceptSid
  ? db.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', userId, tokenHash(exceptSid))
  : db.run('DELETE FROM sessions WHERE user_id = ?', userId));

// ---------- роли ----------
// admin — всё; zavuch — контент + расписание + экстренный режим; editor — объявления, столовая, «О школе».
const CAN = {
  admin: new Set(['content', 'schedule', 'alert', 'panels', 'users', 'settings', 'audit', 'import']),
  zavuch: new Set(['content', 'schedule', 'alert', 'audit', 'import']),
  editor: new Set(['content']),
};
export const can = (user, perm) => !!user && !user.mustChange && CAN[user.role]?.has(perm);
export const permsOf = (user) => ['content', 'schedule', 'alert', 'panels', 'users', 'settings', 'audit', 'import'].filter((p) => can(user, p));

// ---------- ограничение попыток ----------
// 5 неудачных попыток за 10 минут на пару «IP + логин», 20 — на один IP (подбор по многим логинам).
// 10 неудач на логин с любых адресов за 15 минут — учётная запись блокируется на 15 минут (запись в БД).
const WINDOW = 10 * 60 * 1000, PAIR_LIMIT = 5, IP_LIMIT = 20;
export const ACCOUNT_LIMIT = 10, ACCOUNT_LOCK_MS = 15 * 60 * 1000;
const fails = new Map();
const recent = (key) => { const now = Date.now(); const a = (fails.get(key) || []).filter((t) => now - t < WINDOW); if (a.length) fails.set(key, a); else fails.delete(key); return a; };
export function loginBlocked(ip, login) {
  return recent(`p|${ip}|${String(login).toLowerCase()}`).length >= PAIR_LIMIT || recent(`i|${ip}`).length >= IP_LIMIT;
}
export function loginFailed(ip, login) {
  for (const k of [`p|${ip}|${String(login).toLowerCase()}`, `i|${ip}`]) fails.set(k, [...recent(k), Date.now()]);
  if (fails.size > 50000) fails.clear(); // защита памяти от потока мусорных логинов
}
export const loginOk = (ip, login) => fails.delete(`p|${ip}|${String(login).toLowerCase()}`);

// ---------- двухфакторный вход (TOTP) ----------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function base32(buf) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits) out += B32[(val << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, ''), out = [];
  let bits = 0, val = 0;
  for (const c of clean) { val = (val << 5) | B32.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
export const newTotpSecret = () => base32(randomBytes(20));
export function totpCode(secret, step) {
  const msg = Buffer.alloc(8);
  for (let i = 7, s = step; i >= 0; i--, s = Math.floor(s / 256)) msg[i] = s & 255;
  const h = createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1e6).padStart(6, '0');
}
// Номер 30-секундного шага, если код подошёл (±1 шаг на расхождение часов) и ещё не использовался; иначе null.
export function verifyTotp(secret, code, lastStep = 0, now = Date.now()) {
  if (!secret || !/^\d{6}$/.test(String(code))) return null;
  const cur = Math.floor(now / 30000);
  for (const step of [cur, cur - 1, cur + 1]) {
    if (step > (lastStep || 0) && timingSafeEqual(Buffer.from(totpCode(secret, step)), Buffer.from(String(code)))) return step;
  }
  return null;
}
export const otpauthUri = (secret, login, issuer = 'Компас') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(login)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
// Резервные коды: 8 одноразовых кодов вида ABCDE-FGHJK; в базе — только их хэши.
export function newBackupCodes() {
  const codes = Array.from({ length: 8 }, () => base32(randomBytes(7)).slice(0, 10).replace(/^(.{5})/, '$1-'));
  return { codes, hashes: codes.map((c) => tokenHash(c.replace('-', ''))) };
}
// Вернуть оставшиеся хэши, если код подошёл (использованный удаляется), иначе null.
export function useBackupCode(hashesJson, code) {
  const c = String(code).toUpperCase().replace(/[^A-Z2-7]/g, '');
  if (c.length !== 10) return null;
  let list; try { list = JSON.parse(hashesJson || '[]'); } catch { return null; }
  const h = tokenHash(c), i = list.indexOf(h);
  return i < 0 ? null : list.filter((_, j) => j !== i);
}

// ---------- откуда можно входить в админку ----------
// any — откуда угодно; lan — только из локальной сети (и с этого компьютера); local — только с этого компьютера.
export const NETWORKS = ['any', 'lan', 'local'];
export function ipKind(ip) {
  let a = String(ip || '').toLowerCase();
  if (!a) return 'local'; // встроенный сервер онлайн-версии: запросы из той же страницы
  if (a.startsWith('::ffff:')) a = a.slice(7);
  if (a === '::1' || a.startsWith('127.')) return 'local';
  const m = a.match(/^(\d+)\.(\d+)\.\d+\.\d+$/);
  if (m) {
    const [x, y] = [Number(m[1]), Number(m[2])];
    if (x === 10 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) || (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127)) return 'lan';
    return 'internet';
  }
  if (/^f[cd]/.test(a) || /^fe[89ab]/.test(a)) return 'lan';
  return 'internet';
}
export function networkAllows(level, ip) {
  const k = ipKind(ip);
  return level === 'local' ? k === 'local' : level === 'lan' ? k !== 'internet' : true;
}
