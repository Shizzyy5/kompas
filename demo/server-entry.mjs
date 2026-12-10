// Сервер Компаса внутри браузера (онлайн-версия для проверки). Те же обработчики, проверки и пример школы,
// что и в настоящем сервере (src/), только вместо Fastify — маленький маршрутизатор, вместо файлов — память.
import { openDb } from '../src/db.js';
import { ensureAdmin, ensureSettings, seedDemo } from '../src/seed.js';
import { adminRoutes } from '../src/routes/admin.js';
import { panelRoutes } from '../src/routes/panel.js';
import { HttpError } from '../src/util.js';
import { COOKIE, createSession } from '../src/auth.js';
import { files } from 'node:fs';

export const DEMO_PASSWORD = 'kompas2026demo';
export const PANEL_TOKEN = 'demo-panel-token-0001';

function makeApp(db) {
  const routes = [], hooks = [], cookies = {};
  const app = {
    db, dataDir: '/data',
    decorate(k, v) { app[k] = v; },
    addHook(name, f) { if (name === 'preHandler') hooks.push(f); },
    register: async (plugin) => plugin(app),
  };
  for (const m of ['get', 'post', 'put', 'delete']) {
    app[m] = (path, handler) => {
      const keys = [];
      const re = new RegExp('^' + path.replace(/[.]/g, '\\.').replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
      routes.push({ method: m.toUpperCase(), re, keys, handler });
    };
  }
  async function handle({ method = 'GET', url, headers = {}, body }) {
    const u = new URL(url, 'http://kompas.local');
    const route = routes.find((r) => r.method === method && r.re.test(u.pathname));
    if (!route) return { status: 404, body: { error: 'Нет такого адреса' } };
    const m = u.pathname.match(route.re);
    const req = {
      method, url: u.pathname + u.search, ip: '127.0.0.1', body,
      params: Object.fromEntries(route.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])])),
      query: Object.fromEntries(u.searchParams),
      headers: Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
      cookies: { ...cookies }, log: { error: (e) => console.error(e) }, raw: {},
    };
    const reply = {
      statusCode: 200, sent: false, payload: undefined, headersOut: {},
      code(s) { this.statusCode = s; return this; },
      header(k, v) { this.headersOut[k] = v; return this; },
      send(p) { this.sent = true; this.payload = p; return this; },
      setCookie(k, v) { cookies[k] = v; return this; },
      clearCookie(k) { delete cookies[k]; return this; },
      hijack() {}, raw: {},
    };
    try {
      for (const h of hooks) await h(req, reply);
      const out = await route.handler(req, reply);
      const payload = reply.sent ? reply.payload : out;
      return { status: reply.statusCode, headers: reply.headersOut, body: payload };
    } catch (err) {
      if (err instanceof HttpError || (err.status && err.status < 500)) return { status: err.status, body: { error: err.message, details: err.details } };
      if (/UNIQUE constraint failed/.test(err.message)) return { status: 409, body: { error: 'Такая запись уже есть' } };
      if (/FOREIGN KEY constraint failed/.test(err.message)) return { status: 409, body: { error: 'Запись используется в других данных' } };
      console.error(err);
      return { status: 500, body: { error: 'Внутренняя ошибка: ' + err.message } };
    }
  }
  return { app, handle, cookies };
}

// bytes — сохранённая база (Uint8Array) или null; saved — сохранённые файлы { путь: Uint8Array }.
export async function start({ bytes = null, saved = {} } = {}) {
  globalThis.KOMPAS_DB_BYTES = bytes;
  for (const [p, b] of Object.entries(saved)) files.set(p, b);
  const db = openDb('/data/kompas.db');
  ensureSettings(db);
  ensureAdmin(db, { password: DEMO_PASSWORD, dataDir: '/data' });
  if (seedDemo(db)) db.bump();
  // У онлайн-версии одна панель с постоянным токеном — его знает страница-оболочка.
  const first = db.get('SELECT id FROM panels ORDER BY id LIMIT 1');
  if (first) db.run('UPDATE panels SET token = ? WHERE id = ?', PANEL_TOKEN, first.id);
  else db.run('INSERT INTO panels(name, token, floor, x, y) VALUES (?,?,?,?,?)', 'Холл, 1 этаж', PANEL_TOKEN, 1, 450, 200);
  const { app, handle, cookies } = makeApp(db);
  await adminRoutes(app);
  await panelRoutes(app);
  // Проверяющий сразу внутри админки, без ввода пароля.
  const admin = db.get("SELECT id FROM users WHERE login = 'admin'");
  if (admin) cookies[COOKIE] = createSession(db, admin.id);
  const state = () => { const a = db.setting('alert', { active: false }); return { version: db.version(), alert: a.active ? a : { active: false }, serverTime: Date.now() }; };
  return {
    handle, state,
    onChange: (f) => db.onChange(f),
    exportDb: () => db.raw.export(),
    files: () => Object.fromEntries([...files].filter(([p]) => p.startsWith('/data/plans/'))),
    plan: (name) => files.get('/data/plans/' + name) || null,
  };
}
