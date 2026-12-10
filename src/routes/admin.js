// API админ-панели. Все изменения — только после входа, с проверкой роли и записью в журнал действий.
import {
  ACCOUNT_LIMIT, ACCOUNT_LOCK_MS, COOKIE, NETWORKS, can, createSession, deleteSession, deleteUserSessions, hashPassword, loginBlocked, loginFailed, loginOk,
  networkAllows, newBackupCodes, newToken, newTotpSecret, otpauthUri, passwordProblem, permsOf, sessionUser, useBackupCode, verifyPassword, verifyTotp,
} from '../auth.js';
import { ENTITIES, publicRow, validate } from '../entities.js';
import { ADAPTERS, applySnapshot } from '../journal/index.js';
import { exportWorkbook } from '../journal/excel.js';
import { bad, DATE_RE, HttpError, imageInfo, PLAN_FILE, TIME_RE } from '../util.js';
import { ensureFloors } from '../db.js';
import { cleanInfo, EMPTY_INFO } from '../info.js';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const DUMMY_HASH = hashPassword('dummy-password-1');
const TICKET_MS = 5 * 60 * 1000;

export async function adminRoutes(app) {
  const db = app.db;
  const secure = process.env.KOMPAS_COOKIE_SECURE === '1';
  // Откуда можно входить в админку: настройка «Доступ к админке»; по умолчанию — из переменной окружения.
  const adminNetwork = () => db.setting('admin_network', NETWORKS.includes(process.env.KOMPAS_ADMIN_NETWORK) ? process.env.KOMPAS_ADMIN_NETWORK : 'any');

  // Хук действует только на маршруты этого плагина (/api/admin/… и /api/auth/…). Какой это маршрут, решаем по его шаблону,
  // а не по req.url: в адресе может прийти закодированный путь (/api/%61dmin/…), который Fastify всё равно направит сюда.
  // Всё, что не /api/auth, считается админкой и требует входа (онлайн-версия без Fastify передаёт только req.url).
  app.addHook('preHandler', async (req) => {
    const route = req.routeOptions?.url ?? req.url;
    const isAuth = route.startsWith('/api/auth');
    // Сеть: при «только сеть школы» из интернета админка не отвечает, даже если порт открыли наружу.
    if (!networkAllows(adminNetwork(), req.ip)) throw new HttpError(403, 'Админка недоступна из этой сети');
    // CSRF: изменяющие запросы — только из нашей админки: свой заголовок, cookie SameSite=Strict и тот же Origin.
    if (req.method !== 'GET') {
      if (req.headers['x-kompas'] !== '1') throw new HttpError(403, 'Запрос отклонён');
      const origin = req.headers.origin;
      if (origin && origin !== 'null') { let h = ''; try { h = new URL(origin).host; } catch { /* мусор */ } if (h !== req.headers.host) throw new HttpError(403, 'Запрос отклонён'); }
    }
    req.user = sessionUser(db, req.cookies[COOKIE]);
    if (!isAuth && !req.user) throw new HttpError(401, 'Нужно войти');
    // Временный пароль: пока не придуман свой, остальная админка закрыта.
    if (!isAuth && req.user.mustChange) throw new HttpError(403, 'Сначала придумайте свой пароль', { mustChange: true });
  });
  const need = (req, perm) => { if (!can(req.user, perm)) throw new HttpError(403, 'Недостаточно прав'); };
  const changed = (req, action, entity, id, details) => { if (entity === 'rooms' || entity === 'panels') ensureFloors(db); db.audit(req.user, action, entity, id, details); db.bump(); };
  const meOf = (u) => ({ id: u.id, login: u.login, name: u.name, role: u.role, mustChange: !!(u.mustChange ?? u.must_change), twofa: !!(u.twofa ?? u.totp_secret) });
  const startSession = (reply, u) => {
    const sid = createSession(db, u.id);
    reply.setCookie(COOKIE, sid, { path: '/', httpOnly: true, sameSite: 'strict', secure, maxAge: 12 * 3600 });
    return { user: meOf(u) };
  };
  const tooMany = () => new HttpError(429, 'Слишком много попыток. Подождите 15 минут.');
  // Неудача входа: счётчики по IP и по учётной записи; после ACCOUNT_LIMIT неудач подряд — блокировка на 15 минут.
  const failLogin = (req, login, u, action) => {
    loginFailed(req.ip, login);
    if (u) {
      const now = Date.now(), count = now - u.fail_at < ACCOUNT_LOCK_MS ? u.fail_count + 1 : 1;
      const lock = count >= ACCOUNT_LIMIT ? now + ACCOUNT_LOCK_MS : u.locked_until;
      db.run('UPDATE users SET fail_count = ?, fail_at = ?, locked_until = ? WHERE id = ?', lock > now ? 0 : count, now, lock, u.id);
      if (lock > now && lock !== u.locked_until) db.audit(null, 'account_locked', 'users', u.id, { login: u.login, ip: req.ip });
    }
    db.audit(null, action, 'users', u ? u.id : null, { login: String(login).slice(0, 40), ip: req.ip });
  };
  // Блокировка учётной записи не мешает входу с самого сервера: так подбором нельзя «запереть» администратора.
  // «С самого сервера» — по адресу самого соединения, а не по req.ip (его можно задать заголовком X-Forwarded-For),
  // и только без X-Forwarded-For: запросы через свой обратный прокси на этом же компьютере исключением не считаются.
  const fromServerItself = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1', undefined, ''].includes(req.socket?.remoteAddress ?? req.ip) && !req.headers['x-forwarded-for'];
  const isLocked = (req, u) => u && u.locked_until > Date.now() && !fromServerItself(req);

  // ---------- вход ----------
  // Шаг 2 (код из приложения) — по одноразовому билету, который выдаётся после верного пароля.
  const tickets = new Map();
  const newTicket = (u) => {
    const now = Date.now();
    for (const [k, t] of tickets) if (t.exp < now) tickets.delete(k);
    if (tickets.size > 1000) tickets.clear();
    const t = newToken(24); tickets.set(t, { userId: u.id, exp: now + TICKET_MS, tries: 0 }); return t;
  };

  app.post('/api/auth/login', (req, reply) => {
    const { login, password } = req.body || {};
    if (typeof login !== 'string' || typeof password !== 'string' || !login || login.length > 40 || password.length > 200) throw bad('Введите логин и пароль');
    if (loginBlocked(req.ip, login)) throw tooMany();
    const u = db.get('SELECT * FROM users WHERE login = ? AND disabled = 0', login);
    if (isLocked(req, u)) throw tooMany();
    const ok = verifyPassword(password, u ? u.pass_hash : DUMMY_HASH) && !!u;
    if (!ok) { failLogin(req, login, u, 'login_failed'); throw new HttpError(401, 'Неверный логин или пароль'); }
    if (u.totp_secret) return { need2fa: true, ticket: newTicket(u) };
    loginOk(req.ip, login);
    db.run('UPDATE users SET fail_count = 0, locked_until = 0 WHERE id = ?', u.id);
    db.audit(u, 'login', 'users', u.id, { ip: req.ip });
    return startSession(reply, u);
  });

  app.post('/api/auth/2fa', (req, reply) => {
    const { ticket, code } = req.body || {};
    const t = typeof ticket === 'string' && tickets.get(ticket);
    if (!t || t.exp < Date.now()) { if (t) tickets.delete(ticket); throw new HttpError(401, 'Время на ввод кода вышло. Войдите снова.'); }
    const u = db.get('SELECT * FROM users WHERE id = ? AND disabled = 0', t.userId);
    if (!u || !u.totp_secret) { tickets.delete(ticket); throw new HttpError(401, 'Войдите снова'); }
    if (loginBlocked(req.ip, u.login) || isLocked(req, u)) { tickets.delete(ticket); throw tooMany(); }
    const c = String(code ?? '').replace(/\s/g, '');
    const step = verifyTotp(u.totp_secret, c, u.totp_last);
    let rest = null;
    if (step === null) rest = useBackupCode(u.backup_codes, c);
    if (step === null && rest === null) {
      failLogin(req, u.login, u, 'login_2fa_failed');
      if (++t.tries >= 5) tickets.delete(ticket);
      throw new HttpError(401, 'Неверный код');
    }
    tickets.delete(ticket);
    if (step !== null) db.run('UPDATE users SET totp_last = ? WHERE id = ?', step, u.id);
    else { db.run('UPDATE users SET backup_codes = ? WHERE id = ?', JSON.stringify(rest), u.id); db.audit(u, 'backup_code_used', 'users', u.id, { left: rest.length }); }
    loginOk(req.ip, u.login);
    db.run('UPDATE users SET fail_count = 0, locked_until = 0 WHERE id = ?', u.id);
    db.audit(u, 'login', 'users', u.id, { ip: req.ip, twofa: true });
    return startSession(reply, u);
  });

  app.post('/api/auth/logout', (req, reply) => {
    deleteSession(db, req.cookies[COOKIE]);
    reply.clearCookie(COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', (req) => {
    if (!req.user) throw new HttpError(401, 'Нужно войти');
    return { user: meOf(req.user), perms: permsOf(req.user) };
  });

  app.post('/api/auth/password', (req) => {
    if (!req.user) throw new HttpError(401, 'Нужно войти');
    const { current, next } = req.body || {};
    const u = db.get('SELECT * FROM users WHERE id = ?', req.user.id);
    if (typeof current !== 'string' || !verifyPassword(current, u.pass_hash)) throw bad('Текущий пароль неверный');
    const p = passwordProblem(next, u.login);
    if (p) throw bad(p);
    if (verifyPassword(next, u.pass_hash)) throw bad('Новый пароль совпадает с текущим');
    db.run('UPDATE users SET pass_hash = ?, must_change = 0 WHERE id = ?', hashPassword(next), u.id);
    deleteUserSessions(db, u.id, req.cookies[COOKIE]);
    // Временный пароль из установки больше не нужен — файл с ним удаляем.
    if (u.login === 'admin') rmSync(join(app.dataDir, 'admin-password.txt'), { force: true });
    db.audit(req.user, 'password_changed', 'users', u.id);
    return { ok: true };
  });

  // ---------- двухфакторный вход: включить / выключить для себя ----------
  const pending2fa = new Map(); // userId → { secret, exp }
  const needPassword = (req) => {
    const u = db.get('SELECT * FROM users WHERE id = ?', req.user.id);
    if (typeof req.body?.password !== 'string' || !verifyPassword(req.body.password, u.pass_hash)) throw bad('Пароль неверный');
    return u;
  };
  app.post('/api/auth/2fa/setup', (req) => {
    if (!req.user || req.user.mustChange) throw new HttpError(401, 'Нужно войти');
    const u = needPassword(req);
    const secret = newTotpSecret();
    pending2fa.set(u.id, { secret, exp: Date.now() + 10 * 60 * 1000 });
    return { secret, uri: otpauthUri(secret, u.login) };
  });
  app.post('/api/auth/2fa/enable', (req) => {
    if (!req.user || req.user.mustChange) throw new HttpError(401, 'Нужно войти');
    const p = pending2fa.get(req.user.id);
    if (!p || p.exp < Date.now()) throw bad('Начните подключение заново');
    const step = verifyTotp(p.secret, String(req.body?.code ?? '').replace(/\s/g, ''), 0);
    if (step === null) throw bad('Код не подошёл. Проверьте время на телефоне и введите новый код.');
    const { codes, hashes } = newBackupCodes();
    db.run('UPDATE users SET totp_secret = ?, totp_last = ?, backup_codes = ? WHERE id = ?', p.secret, step, JSON.stringify(hashes), req.user.id);
    pending2fa.delete(req.user.id);
    deleteUserSessions(db, req.user.id, req.cookies[COOKIE]);
    db.audit(req.user, '2fa_enabled', 'users', req.user.id);
    return { backupCodes: codes };
  });
  app.post('/api/auth/2fa/disable', (req) => {
    if (!req.user || req.user.mustChange) throw new HttpError(401, 'Нужно войти');
    const u = needPassword(req);
    db.run('UPDATE users SET totp_secret = NULL, totp_last = 0, backup_codes = NULL WHERE id = ?', u.id);
    db.audit(req.user, '2fa_disabled', 'users', u.id);
    return { ok: true };
  });
  // Администратор сбрасывает двухфакторный вход сотруднику, потерявшему телефон.
  app.post('/api/admin/users/:id/reset-2fa', (req) => {
    need(req, 'users');
    const id = Number(req.params.id);
    if (id === req.user.id) throw bad('Свой двухфакторный вход выключайте в «Настройках»');
    const r = db.run('UPDATE users SET totp_secret = NULL, totp_last = 0, backup_codes = NULL WHERE id = ?', id);
    if (!r.changes) throw new HttpError(404, 'Запись не найдена');
    deleteUserSessions(db, id);
    changed(req, '2fa_reset', 'users', id);
    return { ok: true };
  });


  // ---------- обзор ----------
  app.get('/api/admin/overview', () => {
    const count = (t) => db.get(`SELECT COUNT(*) AS n FROM ${t}`).n;
    const now = Date.now();
    return {
      version: db.version(), alert: db.setting('alert', { active: false }),
      counts: { teachers: count('teachers'), classes: count('classes'), lessons: count('lessons'), rooms: count('rooms'), news: count('news'), panels: count('panels') },
      panels: db.all('SELECT id, name, floor, last_seen FROM panels ORDER BY name').map((p) => ({ ...p, online: !!p.last_seen && now - p.last_seen < 120_000 })),
      school: db.setting('school_name_ru', ''),
      demo: !!db.setting('demo_data', false),
    };
  });

  // ---------- начать с чистого листа: убрать пример школы ----------
  app.post('/api/admin/reset', (req) => {
    if (req.user.role !== 'admin') throw new HttpError(403, 'Только администратор');
    if ((req.body || {}).confirm !== 'УДАЛИТЬ') throw bad('Для подтверждения введите слово УДАЛИТЬ');
    const plans = db.all('SELECT plan FROM floors WHERE plan IS NOT NULL').map((r) => r.plan);
    db.tx(() => {
      for (const t of ['lessons', 'substitutions', 'classes', 'teachers', 'rooms', 'floors', 'news', 'menus', 'day_types']) db.run(`DELETE FROM ${t}`);
      db.run('INSERT INTO floors(num, paths) VALUES (1, ?)', '[]');
      db.run('UPDATE panels SET floor = 1, x = 500, y = 200');
      db.setSetting('food_schedule', []);
      db.setSetting('school_info', EMPTY_INFO);
      db.setSetting('demo_data', false); db.setSetting('demo_seeded', true);
    });
    for (const p of plans) removePlan(p);
    changed(req, 'reset', 'school', null);
    return { ok: true };
  });

  // ---------- карта: этажи, план-картинка, коридоры, помещения, места панелей ----------
  const plansDir = join(app.dataDir, 'plans');
  const removePlan = (file) => { if (file && PLAN_FILE.test(file)) rmSync(join(plansDir, file), { force: true }); };
  const floorNum = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < -2 || n > 20) throw bad('Этаж — целое число от -2 до 20'); return n; };
  const mapData = () => ({
    floors: db.all('SELECT * FROM floors ORDER BY num').map((f) => ({ ...f, paths: JSON.parse(f.paths) })),
    rooms: db.all('SELECT id, code, floor, label, purpose, kind, x, y, w, h FROM rooms ORDER BY floor, code'),
    panels: db.all('SELECT id, name, floor, x, y FROM panels ORDER BY name'),
  });
  app.get('/api/admin/map', (req) => { need(req, 'schedule'); return mapData(); });

  // Сохранить этаж целиком (то, что сейчас в редакторе): помещения, которых нет в списке, удаляются.
  app.put('/api/admin/map/floors/:num', (req) => {
    need(req, 'schedule');
    const num = floorNum(req.params.num);
    const b = req.body || {};
    const old = db.get('SELECT * FROM floors WHERE num = ?', num);
    const h = old ? old.h : 400;
    const name = String(b.name ?? '').trim().slice(0, 40);
    if (!Array.isArray(b.paths) || b.paths.length > 1000) throw bad('Коридоры: ожидался список отрезков (не больше 1000)');
    const paths = b.paths.map((s) => {
      if (!Array.isArray(s) || s.length !== 4 || !s.every((n) => Number.isFinite(n))) throw bad('Коридоры: неверный отрезок');
      const [x1, y1, x2, y2] = s.map((n) => Math.round(n));
      if ([x1, x2].some((x) => x < 0 || x > 1000) || [y1, y2].some((y) => y < 0 || y > h)) throw bad('Коридор выходит за план этажа');
      return [x1, y1, x2, y2];
    }).filter(([x1, y1, x2, y2]) => x1 !== x2 || y1 !== y2);
    if (!Array.isArray(b.rooms) || b.rooms.length > 500) throw bad('Помещения: ожидался список (не больше 500)');
    const rooms = b.rooms.map((r) => {
      const v = validate(db, 'rooms', { ...r, floor: num });
      if (v.y + v.h > h) throw bad(`Помещение ${v.code} выходит за нижний край плана`);
      return { id: Number.isInteger(r.id) ? r.id : null, ...v };
    });
    const codes = new Set();
    for (const r of rooms) { if (codes.has(r.code)) throw bad(`Код «${r.code}» на этаже встречается дважды`); codes.add(r.code); }
    const panels = Array.isArray(b.panels) && can(req.user, 'panels') ? b.panels : [];
    db.tx(() => {
      db.run('INSERT INTO floors(num, name, paths, h) VALUES (?,?,?,?) ON CONFLICT(num) DO UPDATE SET name = excluded.name, paths = excluded.paths', num, name, JSON.stringify(paths), h);
      const keep = rooms.filter((r) => r.id).map((r) => r.id);
      for (const r of db.all('SELECT id FROM rooms WHERE floor = ?', num)) if (!keep.includes(r.id)) db.run('DELETE FROM rooms WHERE id = ?', r.id);
      // Сначала временные коды, чтобы переименование «101 ↔ 102» не упёрлось в UNIQUE.
      for (const r of rooms) if (r.id) db.run("UPDATE rooms SET code = '~' || id WHERE id = ? AND floor = ?", r.id, num);
      for (const r of rooms) {
        const vals = [r.code, num, r.label, r.purpose, r.kind, r.x, r.y, r.w, r.h];
        if (r.id && db.get('SELECT 1 AS x FROM rooms WHERE id = ? AND floor = ?', r.id, num)) db.run('UPDATE rooms SET code=?, floor=?, label=?, purpose=?, kind=?, x=?, y=?, w=?, h=? WHERE id = ?', ...vals, r.id);
        else db.run('INSERT INTO rooms(code, floor, label, purpose, kind, x, y, w, h) VALUES (?,?,?,?,?,?,?,?,?)', ...vals);
      }
      for (const p of panels) {
        const x = Math.round(Number(p.x)), y = Math.round(Number(p.y));
        if (!Number.isInteger(p.id) || !(x >= 0 && x <= 1000 && y >= 0 && y <= h)) throw bad('Место панели вне плана');
        db.run('UPDATE panels SET floor = ?, x = ?, y = ? WHERE id = ?', num, x, y, p.id);
      }
    });
    changed(req, 'update', 'floors', num, { rooms: rooms.length, paths: paths.length });
    return mapData();
  });

  app.delete('/api/admin/map/floors/:num', (req) => {
    need(req, 'schedule');
    const num = floorNum(req.params.num);
    if (db.get('SELECT 1 AS x FROM panels WHERE floor = ?', num)) throw bad('На этом этаже стоит панель — сначала перенесите её на другой этаж');
    const f = db.get('SELECT plan FROM floors WHERE num = ?', num);
    db.tx(() => { db.run('DELETE FROM rooms WHERE floor = ?', num); db.run('DELETE FROM floors WHERE num = ?', num); });
    removePlan(f?.plan);
    changed(req, 'delete', 'floors', num);
    return mapData();
  });

  // План этажа — картинка JPG/PNG. Высота плана подстраивается под пропорции картинки,
  // уже нарисованное (помещения, коридоры, панели) растягивается вместе с ней.
  app.post('/api/admin/map/floors/:num/plan', (req) => {
    need(req, 'schedule');
    const num = floorNum(req.params.num);
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Пришлите картинку JPG или PNG');
    const img = imageInfo(req.body);
    if (!img) throw bad('Это не JPG и не PNG. Сохраните план как картинку JPG или PNG.');
    if (img.w < 200 || img.h < 100) throw bad('Картинка слишком маленькая — нужна хотя бы 200 × 100 точек');
    const h = Math.max(150, Math.min(3000, Math.round(1000 * img.h / img.w)));
    const file = `f${num < 0 ? 'm' + -num : num}-${createHash('sha256').update(req.body).digest('hex').slice(0, 20)}.${img.ext}`;
    mkdirSync(plansDir, { recursive: true });
    writeFileSync(join(plansDir, file), req.body);
    const old = db.get('SELECT * FROM floors WHERE num = ?', num);
    const k = h / (old ? old.h : 400);
    db.tx(() => {
      if (!old) db.run('INSERT INTO floors(num, paths) VALUES (?, ?)', num, '[]');
      const paths = old ? JSON.parse(old.paths).map(([x1, y1, x2, y2]) => [x1, Math.round(y1 * k), x2, Math.round(y2 * k)]) : [];
      db.run('UPDATE floors SET plan = ?, h = ?, paths = ? WHERE num = ?', file, h, JSON.stringify(paths), num);
      db.run('UPDATE rooms SET y = ROUND(y * ?), h = MAX(10, ROUND(h * ?)) WHERE floor = ?', k, k, num);
      db.run('UPDATE panels SET y = ROUND(y * ?) WHERE floor = ?', k, num);
    });
    if (old?.plan && old.plan !== file) removePlan(old.plan);
    changed(req, 'plan', 'floors', num, { w: img.w, h: img.h });
    return mapData();
  });

  app.delete('/api/admin/map/floors/:num/plan', (req) => {
    need(req, 'schedule');
    const num = floorNum(req.params.num);
    const f = db.get('SELECT plan FROM floors WHERE num = ?', num);
    db.run('UPDATE floors SET plan = NULL WHERE num = ?', num);
    removePlan(f?.plan);
    changed(req, 'plan_removed', 'floors', num);
    return mapData();
  });

  // ---------- общий CRUD ----------
  const entityFrom = (req) => {
    const name = req.params.entity;
    if (!Object.hasOwn(ENTITIES, name)) throw new HttpError(404, 'Нет такого раздела');
    need(req, ENTITIES[name].perm);
    return name;
  };

  app.get('/api/admin/e/:entity', (req) => {
    const name = entityFrom(req);
    const q = req.query || {};
    if (name === 'substitutions' && DATE_RE.test(q.from || '') && DATE_RE.test(q.to || '')) {
      return db.all(`SELECT * FROM substitutions WHERE date BETWEEN ? AND ? ORDER BY ${ENTITIES[name].order}`, q.from, q.to);
    }
    return db.all(`SELECT * FROM ${name} ORDER BY ${ENTITIES[name].order} LIMIT 5000`).map((r) => publicRow(name, r));
  });

  app.post('/api/admin/e/:entity', (req) => {
    const name = entityFrom(req);
    const v = validate(db, name, req.body);
    if (name === 'users') {
      const p = passwordProblem(req.body.password, v.login);
      if (p) throw bad(p);
      // Пароль придумал администратор — сотрудник сменит его на свой при первом входе.
      v.pass_hash = hashPassword(req.body.password); v.must_change = 1;
    }
    if (name === 'panels') v.token = newToken(18);
    const cols = Object.keys(v);
    const id = Number(db.run(`INSERT INTO ${name}(${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, ...cols.map((c) => v[c])).lastInsertRowid);
    changed(req, 'create', name, id, name === 'users' ? { login: v.login, role: v.role } : undefined);
    return publicRow(name, db.get(`SELECT * FROM ${name} WHERE id = ?`, id));
  });

  app.put('/api/admin/e/:entity/:id', (req) => {
    const name = entityFrom(req);
    const id = Number(req.params.id);
    const old = db.get(`SELECT * FROM ${name} WHERE id = ?`, id);
    if (!old) throw new HttpError(404, 'Запись не найдена');
    const v = validate(db, name, { ...publicRow(name, old), ...req.body });
    if (name === 'users') {
      if (req.body.password) {
        const p = passwordProblem(req.body.password, v.login);
        if (p) throw bad(p);
        v.pass_hash = hashPassword(req.body.password);
        if (id !== req.user.id) v.must_change = 1;
        // Пароль admin сменили — пароль из установки больше не действует, файл с ним не нужен.
        if (old.login === 'admin') rmSync(join(app.dataDir, 'admin-password.txt'), { force: true });
      }
      if (id === req.user.id && (v.role !== 'admin' || v.disabled)) throw bad('Нельзя снять с себя права администратора или заблокировать себя');
      // Новый пароль, другая роль или блокировка — прежние сеансы этого пользователя закрываются.
      if (v.disabled || v.pass_hash || v.role !== old.role) deleteUserSessions(db, id, id === req.user.id ? req.cookies[COOKIE] : undefined);
    }
    const cols = Object.keys(v);
    db.run(`UPDATE ${name} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, ...cols.map((c) => v[c]), id);
    changed(req, 'update', name, id, name === 'users' ? { login: v.login, role: v.role, disabled: v.disabled, password: !!v.pass_hash } : undefined);
    return publicRow(name, db.get(`SELECT * FROM ${name} WHERE id = ?`, id));
  });

  app.delete('/api/admin/e/:entity/:id', (req) => {
    const name = entityFrom(req);
    const id = Number(req.params.id);
    if (name === 'users' && id === req.user.id) throw bad('Нельзя удалить себя');
    const r = db.run(`DELETE FROM ${name} WHERE id = ?`, id);
    if (!r.changes) throw new HttpError(404, 'Запись не найдена');
    changed(req, 'delete', name, id);
    return { ok: true };
  });

  app.get('/api/admin/lan', (req) => { need(req, 'panels'); return { ips: app.lanIps ? app.lanIps() : [] }; });
  app.post('/api/admin/panels/:id/rotate', (req) => {
    need(req, 'panels');
    const id = Number(req.params.id);
    const r = db.run('UPDATE panels SET token = ? WHERE id = ?', newToken(18), id);
    if (!r.changes) throw new HttpError(404, 'Панель не найдена');
    db.audit(req.user, 'rotate_token', 'panels', id);
    return db.get('SELECT * FROM panels WHERE id = ?', id);
  });

  // ---------- расписание уроков класса ----------
  app.get('/api/admin/timetable/:classId', (req) => {
    need(req, 'schedule');
    return db.all('SELECT day, num, subject, teacher_id, room FROM lessons WHERE class_id = ? ORDER BY day, num', Number(req.params.classId));
  });

  app.put('/api/admin/timetable/:classId', (req) => {
    need(req, 'schedule');
    const classId = Number(req.params.classId);
    if (!db.get('SELECT 1 AS x FROM classes WHERE id = ?', classId)) throw new HttpError(404, 'Класс не найден');
    const list = req.body?.lessons;
    if (!Array.isArray(list) || list.length > 60) throw bad('Ожидался список уроков');
    const seen = new Set();
    const rows = list.map((l, i) => {
      const day = Number(l.day), num = Number(l.num);
      if (!Number.isInteger(day) || day < 0 || day > 5 || !Number.isInteger(num) || num < 1 || num > 10) throw bad(`Урок ${i + 1}: неверный день или номер`);
      if (seen.has(`${day}|${num}`)) throw bad(`Урок ${num} в один день указан дважды`);
      seen.add(`${day}|${num}`);
      const subject = String(l.subject ?? '').trim();
      if (!subject || subject.length > 80) throw bad(`Урок ${num}: укажите предмет (до 80 символов)`);
      const t = l.teacher_id == null || l.teacher_id === '' ? null : Number(l.teacher_id);
      if (t !== null && !db.get('SELECT 1 AS x FROM teachers WHERE id = ?', t)) throw bad(`Урок ${num}: учитель не найден`);
      return [classId, day, num, subject, t, String(l.room ?? '').trim().slice(0, 40)];
    });
    db.tx(() => {
      db.run('DELETE FROM lessons WHERE class_id = ?', classId);
      for (const r of rows) db.run('INSERT INTO lessons VALUES (?,?,?,?,?,?)', ...r);
    });
    changed(req, 'update', 'timetable', classId, { lessons: rows.length });
    return { ok: true, count: rows.length };
  });

  // ---------- звонки и типы дней ----------
  app.get('/api/admin/bells', (req) => { need(req, 'schedule'); return db.all('SELECT * FROM bells ORDER BY shift, kind, num'); });

  app.put('/api/admin/bells', (req) => {
    need(req, 'schedule');
    const { shift, kind, lessons } = req.body || {};
    if (![1, 2].includes(shift) || !['normal', 'short'].includes(kind) || !Array.isArray(lessons) || lessons.length < 1 || lessons.length > 10) throw bad('Неверный шаблон звонков');
    let prev = '';
    lessons.forEach(([a, b], i) => {
      if (!TIME_RE.test(a) || !TIME_RE.test(b)) throw bad(`Урок ${i + 1}: время в формате ЧЧ:ММ`);
      if (a >= b) throw bad(`Урок ${i + 1}: конец должен быть позже начала`);
      if (prev && a < prev) throw bad(`Урок ${i + 1} начинается раньше, чем закончился предыдущий`);
      prev = b;
    });
    db.tx(() => {
      db.run('DELETE FROM bells WHERE shift = ? AND kind = ?', shift, kind);
      lessons.forEach(([a, b], i) => db.run('INSERT INTO bells VALUES (?,?,?,?,?)', shift, kind, i + 1, a, b));
    });
    changed(req, 'update', 'bells', `${shift}/${kind}`);
    return { ok: true };
  });

  app.get('/api/admin/daytypes', (req) => { need(req, 'schedule'); return db.all("SELECT * FROM day_types WHERE date >= date('now', '-30 days') ORDER BY date"); });

  app.put('/api/admin/daytypes/:date', (req) => {
    need(req, 'schedule');
    const date = req.params.date;
    if (!DATE_RE.test(date)) throw bad('Дата в формате ГГГГ-ММ-ДД');
    const { kind, note } = req.body || {};
    if (kind === 'normal') db.run('DELETE FROM day_types WHERE date = ?', date);
    else if (['short', 'off'].includes(kind)) db.run('INSERT INTO day_types(date, kind, note) VALUES (?,?,?) ON CONFLICT(date) DO UPDATE SET kind = excluded.kind, note = excluded.note', date, kind, String(note ?? '').slice(0, 120));
    else throw bad('Тип дня: normal, short или off');
    changed(req, 'update', 'day_types', date, { kind });
    return { ok: true };
  });

  // ---------- столовая ----------
  app.get('/api/admin/menu/:date', (req) => {
    need(req, 'content');
    if (!DATE_RE.test(req.params.date)) throw bad('Неверная дата');
    const r = db.get('SELECT data FROM menus WHERE date = ?', req.params.date);
    return r ? JSON.parse(r.data) : { meals: [] };
  });

  app.put('/api/admin/menu/:date', (req) => {
    need(req, 'content');
    const date = req.params.date;
    if (!DATE_RE.test(date)) throw bad('Неверная дата');
    const meals = req.body?.meals;
    if (!Array.isArray(meals) || meals.length > 8) throw bad('Ожидался список приёмов пищи');
    const clean = meals.map((m) => {
      const name = String(m?.name ?? '').trim().slice(0, 40);
      if (!name) throw bad('У приёма пищи нет названия');
      if (!Array.isArray(m.items) || m.items.length > 20) throw bad(`${name}: до 20 блюд`);
      return { name, items: m.items.map((it) => [String(it?.[0] ?? '').trim().slice(0, 80), String(it?.[1] ?? '').trim().slice(0, 80)]).filter((it) => it[0]) };
    });
    if (!clean.length) db.run('DELETE FROM menus WHERE date = ?', date);
    else db.run('INSERT INTO menus(date, data) VALUES (?,?) ON CONFLICT(date) DO UPDATE SET data = excluded.data', date, JSON.stringify({ meals: clean }));
    changed(req, 'update', 'menus', date);
    return { ok: true };
  });

  app.post('/api/admin/menu/:date/copy', (req) => {
    need(req, 'content');
    const { date } = req.params; const days = Number(req.body?.days);
    if (!DATE_RE.test(date) || !Number.isInteger(days) || days < 1 || days > 30) throw bad('Неверные параметры');
    const r = db.get('SELECT data FROM menus WHERE date = ?', date);
    if (!r) throw bad('На эту дату меню нет');
    const base = new Date(`${date}T12:00:00`);
    db.tx(() => { for (let i = 1; i <= days; i++) { const d = new Date(base); d.setDate(d.getDate() + i); if (d.getDay() === 0) continue; const iso = d.toISOString().slice(0, 10); db.run('INSERT INTO menus(date, data) VALUES (?,?) ON CONFLICT(date) DO UPDATE SET data = excluded.data', iso, r.data); } });
    changed(req, 'copy', 'menus', date, { days });
    return { ok: true };
  });

  // ---------- о школе (справочная информация на панели) ----------
  // Заполняют все, кто ведёт контент (редактор, завуч), администратор — тоже.
  app.get('/api/admin/info', (req) => { need(req, 'content'); return db.setting('school_info', EMPTY_INFO); });
  app.put('/api/admin/info', (req) => {
    need(req, 'content');
    const info = cleanInfo(req.body);
    db.setSetting('school_info', info);
    changed(req, 'update', 'school_info', null, { sections: info.sections.length });
    return { ok: true };
  });

  // ---------- настройки ----------
  const SETTINGS = {
    school_name_ru: { perm: 'settings', check: (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 80 },
    school_name_kz: { perm: 'settings', check: (v) => typeof v === 'string' && v.length <= 80 },
    idle_seconds: { perm: 'settings', check: (v) => Number.isInteger(v) && v >= 20 && v <= 3600 },
    map_scale: { perm: 'settings', check: (v) => Number.isFinite(v) && v >= 2 && v <= 100 },
    food_schedule: { perm: 'content', check: (v) => Array.isArray(v) && v.length <= 20 && v.every((r) => Array.isArray(r) && r.length === 2 && r.every((x) => typeof x === 'string' && x.length <= 80)) },
    admin_network: { perm: 'settings', check: (v) => NETWORKS.includes(v) },
  };
  app.get('/api/admin/settings', (req) => ({
    ...Object.fromEntries(Object.keys(SETTINGS).map((k) => [k, k === 'admin_network' ? adminNetwork() : db.setting(k)])),
    client_network: networkAllows('local', req.ip) ? 'local' : networkAllows('lan', req.ip) ? 'lan' : 'internet',
  }));
  app.put('/api/admin/settings', (req) => {
    const body = req.body || {};
    const keys = Object.keys(body).filter((k) => Object.hasOwn(SETTINGS, k));
    if (!keys.length) throw bad('Нечего сохранять');
    for (const k of keys) { need(req, SETTINGS[k].perm); if (!SETTINGS[k].check(body[k])) throw bad(`Недопустимое значение: ${k}`); }
    // Нельзя закрыть админку для той сети, из которой сейчас работаете, — иначе сами потеряете доступ.
    if (keys.includes('admin_network') && !networkAllows(body.admin_network, req.ip)) throw bad('С этого устройства вы потеряете доступ к админке. Выберите этот вариант, работая с самого сервера.');
    for (const k of keys) db.setSetting(k, typeof body[k] === 'string' ? body[k].trim() : body[k]);
    changed(req, 'update', 'settings', keys.join(','));
    return { ok: true };
  });

  // ---------- экстренный режим ----------
  app.post('/api/admin/alert', (req) => {
    need(req, 'alert');
    const { active, kind, title, text } = req.body || {};
    let alert = { active: false };
    if (active) {
      const KINDS = { evac: 'Эвакуация', shelter: 'Укрыться в помещении', drill: 'Учебная тревога', info: 'Важное сообщение' };
      if (!Object.hasOwn(KINDS, kind)) throw bad('Неизвестный тип оповещения');
      alert = {
        active: true, kind, title: String(title || KINDS[kind]).trim().slice(0, 60),
        text: String(text ?? '').trim().slice(0, 400), startedAt: new Date().toISOString(), by: req.user.name,
      };
    }
    db.setSetting('alert', alert);
    changed(req, active ? 'alert_on' : 'alert_off', 'alert', null, active ? { kind } : undefined);
    return alert;
  });

  // ---------- импорт из электронного журнала / Excel ----------
  app.post('/api/admin/import', async (req) => {
    need(req, 'import');
    if (!Buffer.isBuffer(req.body) || !req.body.length) throw bad('Пришлите файл .xlsx');
    const snap = await ADAPTERS.excel.fromBuffer(req.body);
    const dryRun = req.query?.apply !== '1';
    const res = applySnapshot(db, snap, { dryRun });
    if (res.applied) changed(req, 'import', 'journal', 'excel', res.counts);
    return res;
  });

  app.get('/api/admin/export.xlsx', async (req, reply) => {
    need(req, 'import');
    const buf = await exportWorkbook(db);
    reply.header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    reply.header('Content-Disposition', `attachment; filename="kompas-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    return reply.send(buf);
  });

  // ---------- журнал действий ----------
  app.get('/api/admin/audit', (req) => {
    need(req, 'audit');
    const limit = Math.min(500, Math.max(1, Number(req.query?.limit) || 200));
    return db.all('SELECT * FROM audit ORDER BY id DESC LIMIT ?', limit);
  });
}
