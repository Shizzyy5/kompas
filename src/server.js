// Компас: HTTP-сервер. Отдаёт приложение панели (/panel/), админку (/admin/) и API.
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import fastifyCookie from '@fastify/cookie';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDb } from './db.js';
import { ensureAdmin, ensureSettings, seedDemo } from './seed.js';
import { panelRoutes } from './routes/panel.js';
import { adminRoutes } from './routes/admin.js';
import { HttpError, PLAN_FILE } from './util.js';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { verifyPassword } from './auth.js';
import { networkInterfaces } from 'node:os';
import net from 'node:net';

// KOMPAS_ROOT задаёт Компас.exe (папка с exe); в обычном запуске — папка проекта.
const root = process.env.KOMPAS_ROOT || dirname(dirname(fileURLToPath(import.meta.url)));

// Адреса этого компьютера в локальной сети — для ссылок панелей, когда админку открыли через localhost.
// В Docker адрес контейнера панелям не подходит, поэтому там список пуст.
function lanIps() {
  if (existsSync('/.dockerenv')) return [];
  const out = [];
  for (const [name, list] of Object.entries(networkInterfaces())) {
    if (/vEthernet|WSL|VirtualBox|VMware|Hyper-V|Loopback|docker|Bluetooth/i.test(name)) continue;
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.')) out.push(a.address);
  }
  return out;
}

const CSP = [
  "default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "font-src 'self'",
  "img-src 'self' data:", "connect-src 'self'", "worker-src 'self'", "manifest-src 'self'",
  "frame-ancestors 'none'", "base-uri 'none'", "form-action 'self'", "object-src 'none'",
].join('; ');

// Доверие заголовку X-Forwarded-For — только за своим обратным прокси (Caddy/nginx).
//   не задано или 0 — не доверять (адрес клиента = адрес соединения);
//   1 (или другое число N) — доверять N ближайшим прокси: адрес клиента — тот, что дописал наш прокси,
//     а не самый левый в заголовке (его присылает сам клиент и может подделать);
//   список адресов или подсетей через запятую (например 127.0.0.1,172.16.0.0/12) — доверять только им.
// Значение true («верить всему заголовку») не используется: так IP подделывается одной строкой.
export function trustProxySetting(v) {
  const s = String(v ?? '').trim();
  if (!s || s === '0') return false;
  if (/^\d+$/.test(s)) return Number(s);
  return s.split(',').map((x) => x.trim()).filter(Boolean);
}

// Файл с паролем из установки (admin-password.txt) не должен жить дольше, чем этот пароль:
// пароль уже сменили — файл удаляется; ещё действует — admin обязан сменить его при следующем входе.
export function retireAdminPasswordFile(db, dataDir, log) {
  const file = join(dataDir, 'admin-password.txt');
  if (!existsSync(file)) return;
  let pw = '';
  try { pw = (readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith('Пароль:')) || '').slice('Пароль:'.length).trim(); } catch { return; }
  const admin = db.get("SELECT id, pass_hash, must_change FROM users WHERE login = 'admin'");
  if (!admin || !pw || !verifyPassword(pw, admin.pass_hash)) { rmSync(file, { force: true }); return; }
  if (!admin.must_change) {
    db.run('UPDATE users SET must_change = 1 WHERE id = ?', admin.id);
    db.audit(null, 'must_change_set', 'users', admin.id, { reason: 'admin-password.txt' });
    log?.warn('Пароль admin всё ещё совпадает с файлом admin-password.txt: при входе программа попросит его сменить.');
  }
}

export async function buildApp({ dbPath, dataDir, adminPassword, demo = true, logger = false } = {}) {
  const db = openDb(dbPath);
  ensureSettings(db);
  ensureAdmin(db, { password: adminPassword, dataDir, log: logger ? console : null });
  if (demo && seedDemo(db)) db.bump();

  retireAdminPasswordFile(db, dataDir || dirname(dbPath), logger ? console : null);

  const app = Fastify({ logger, trustProxy: trustProxySetting(process.env.KOMPAS_TRUST_PROXY), bodyLimit: 256 * 1024, forceCloseConnections: true });
  app.decorate('db', db);
  app.decorate('dataDir', dataDir || dirname(dbPath));
  app.decorate('lanIps', lanIps);
  app.addHook('onClose', async () => db.close());

  await app.register(fastifyCookie);
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: 10 * 1024 * 1024 }, (req, body, done) => done(null, body));

  app.addHook('onSend', async (req, reply, payload) => {
    reply.header('Content-Security-Policy', CSP);
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    reply.header('Cross-Origin-Opener-Policy', 'same-origin');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
    // HTTPS (сервер за Caddy): браузер больше не откроет сайт по незащищённому http.
    if (process.env.KOMPAS_COOKIE_SECURE === '1') reply.header('Strict-Transport-Security', 'max-age=31536000');
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    return payload;
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError || (err.status && err.status < 500)) {
      return reply.code(err.status).send({ error: err.message, details: err.details });
    }
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.statusCode === 413 ? 'Слишком большой запрос' : 'Некорректный запрос' });
    if (/UNIQUE constraint failed/.test(err.message)) return reply.code(409).send({ error: 'Такая запись уже есть' });
    if (/FOREIGN KEY constraint failed/.test(err.message)) return reply.code(409).send({ error: 'Запись используется в других данных' });
    req.log.error(err);
    return reply.code(500).send({ error: 'Внутренняя ошибка сервера' });
  });

  await app.register(fastifyStatic, { root: join(root, 'public'), prefix: '/', index: ['index.html'], cacheControl: true, maxAge: 0 });
  app.get('/', (req, reply) => reply.redirect('/admin/'));
  app.get('/health', () => ({ ok: true }));
  // Картинки планов этажей: имя файла содержит хеш содержимого, поэтому кэш навсегда.
  app.get('/plans/:file', (req, reply) => {
    const f = req.params.file;
    if (!PLAN_FILE.test(f)) throw new HttpError(404, 'Нет такого файла');
    let buf; try { buf = readFileSync(join(dataDir || dirname(dbPath), 'plans', f)); } catch { throw new HttpError(404, 'Нет такого файла'); }
    reply.header('Content-Type', f.endsWith('.png') ? 'image/png' : 'image/jpeg').header('Cache-Control', 'public, max-age=31536000, immutable');
    return reply.send(buf);
  });

  await app.register(panelRoutes);
  await app.register(adminRoutes);
  return app;
}

// Запуск сервера. ports — по очереди, если порт занят (для Компас.exe на обычном компьютере).
export async function main({ ports = [Number(process.env.PORT || 8080)], logger } = {}) {
  const dataDir = process.env.KOMPAS_DATA_DIR || join(root, 'data');
  const app = await buildApp({
    dbPath: join(dataDir, 'kompas.db'), dataDir,
    adminPassword: process.env.KOMPAS_ADMIN_PASSWORD,
    demo: process.env.KOMPAS_DEMO !== '0',
    // В логах — без query (там токен панели), без cookie и тел запросов.
    logger: logger ?? { level: process.env.LOG_LEVEL || 'info', serializers: { req: (r) => ({ method: r.method, url: String(r.url).split('?')[0], ip: r.ip }) } },
  });
  // В Windows второй сервер может занять тот же порт на другом адресе — тогда localhost откроет чужую программу.
  // Поэтому при выборе из нескольких портов сначала проверяем, не отвечает ли там уже кто-то.
  const busy = (port) => Promise.all(['127.0.0.1', '::1'].map((host) => new Promise((res) => {
    const s = net.connect({ host, port }); s.setTimeout(400);
    s.once('connect', () => { s.destroy(); res(true); }); s.once('error', () => res(false)); s.once('timeout', () => { s.destroy(); res(false); });
  }))).then((a) => a.some(Boolean));
  let port = null;
  for (const p of ports) {
    if (ports.length > 1 && await busy(p)) continue;
    try { await app.listen({ host: '0.0.0.0', port: p }); port = p; break; } catch (e) { if (e.code !== 'EADDRINUSE') throw e; }
  }
  if (port === null) throw new Error('Все порты заняты: ' + ports.join(', '));
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => app.close().then(() => process.exit(0)));
  return { app, port, dataDir };
}

if (process.argv[1] && import.meta.url && fileURLToPath(import.meta.url) === process.argv[1]) main();
