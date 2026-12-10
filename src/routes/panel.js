// API для панелей. Панель опознаётся по токену (выдаётся в админке, раздел «Панели»).
import { buildBundle } from '../bundle.js';
import { HttpError } from '../util.js';

export async function panelRoutes(app) {
  const db = app.db;
  const seen = new Map();

  function panelFor(req) {
    const token = req.headers['x-panel-token'] || req.query?.t;
    if (typeof token !== 'string' || token.length < 16 || token.length > 64) throw new HttpError(401, 'Панель не зарегистрирована');
    const p = db.get('SELECT * FROM panels WHERE token = ?', token);
    if (!p) throw new HttpError(401, 'Панель не зарегистрирована');
    const now = Date.now();
    if (now - (seen.get(p.id) || 0) > 30_000) { seen.set(p.id, now); db.run('UPDATE panels SET last_seen = ?, last_ip = ? WHERE id = ?', now, req.ip, p.id); }
    return p;
  }

  app.get('/api/panel/bundle', (req, reply) => {
    const p = panelFor(req);
    const v = String(db.version());
    if (req.headers['if-none-match'] === `"${v}"`) return reply.code(304).send();
    reply.header('ETag', `"${v}"`);
    return { ...buildBundle(db, p), serverTime: Date.now() };
  });

  // Лёгкая проверка: версия данных, экстренный режим и точное время.
  app.get('/api/panel/ping', (req) => {
    panelFor(req);
    const alert = db.setting('alert', { active: false });
    return { version: db.version(), alert: alert.active ? alert : { active: false }, serverTime: Date.now() };
  });

  // Server-Sent Events: изменения приходят сразу (экстренный режим — за 1–2 секунды).
  app.get('/api/panel/events', (req, reply) => {
    const p = panelFor(req);
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive',
      'X-Accel-Buffering': 'no', 'Content-Security-Policy': "default-src 'none'", 'X-Content-Type-Options': 'nosniff',
    });
    const send = () => {
      const alert = db.setting('alert', { active: false });
      res.write(`event: state\ndata: ${JSON.stringify({ version: db.version(), alert: alert.active ? alert : { active: false }, serverTime: Date.now() })}\n\n`);
    };
    res.write('retry: 5000\n\n');
    send();
    const off = db.onChange(send);
    const hb = setInterval(() => {
      res.write(`: ping\n\n`);
      db.run('UPDATE panels SET last_seen = ? WHERE id = ?', Date.now(), p.id);
    }, 25_000);
    req.raw.on('close', () => { off(); clearInterval(hb); });
  });
}
