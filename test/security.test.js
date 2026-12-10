// Защита входа: временный пароль, сессии, блокировки, двухфакторный вход, доступ по сети, CSRF.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp, trustProxySetting } from '../src/server.js';
import { hashPassword, ipKind, networkAllows, passwordProblem, totpCode, verifyTotp } from '../src/auth.js';

let app, dir, pw;
const jar = {}; // cookie по «устройствам»
const call = async (method, url, body, { as = 'admin', ip = '127.0.0.1', headers = {} } = {}) => {
  const h = { ...(jar[as] ? { cookie: jar[as] } : {}), ...(method !== 'GET' ? { 'x-kompas': '1' } : {}), ...headers };
  const r = await app.inject({ method, url, headers: h, payload: body, remoteAddress: ip });
  const sc = r.headers['set-cookie'];
  if (sc && String(sc).startsWith('kompas_sid=')) jar[as] = String(sc).split(';')[0];
  return { status: r.statusCode, json: (() => { try { return r.json(); } catch { return null; } })() };
};
const step = () => Math.floor(Date.now() / 30000);

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kompas-sec-'));
  // Без пароля в окружении — как установщик: пароль генерируется и записывается в файл.
  app = await buildApp({ dbPath: join(dir, 'k.db'), dataDir: dir, demo: false });
  pw = readFileSync(join(dir, 'admin-password.txt'), 'utf8').split('\n')[1].replace('Пароль: ', '').trim();
});
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

test('правила паролей', () => {
  assert.ok(passwordProblem('Short1'));
  assert.ok(passwordProblem('onlylettersxx'));
  assert.ok(passwordProblem('qwerty123456'));
  assert.ok(passwordProblem('Password2024!'));
  assert.ok(passwordProblem('Kompas2026!!'));
  assert.ok(passwordProblem('aaaaaa111111'));
  assert.ok(passwordProblem('12345678abcd'));
  assert.ok(passwordProblem('zavuch-Lake-42', 'zavuch'));
  assert.equal(passwordProblem('Brown-Lake-Tiger-42', 'admin'), null);
  assert.equal(passwordProblem('кітап-Алма-2026-тау', 'admin'), null);
});

test('выданный пароль читается легко и временный', async () => {
  assert.match(pw, /^[A-HJ-NP-Za-km-np-z2-9]{4}(-[A-HJ-NP-Za-km-np-z2-9]{4}){3}$/);
  const l = await call('POST', '/api/auth/login', { login: 'admin', password: pw });
  assert.equal(l.status, 200);
  assert.equal(l.json.user.mustChange, true);
  const me = await call('GET', '/api/auth/me');
  assert.deepEqual(me.json.perms, []);
  const o = await call('GET', '/api/admin/overview');
  assert.equal(o.status, 403);
  assert.equal(o.json.details.mustChange, true);
  assert.equal((await call('POST', '/api/auth/password', { current: pw, next: 'Brown-Lake-Tiger-42' })).status, 200);
  assert.equal((await call('GET', '/api/admin/overview')).status, 200);
  assert.equal(existsSync(join(dir, 'admin-password.txt')), false, 'файл с временным паролем удалён');
  pw = 'Brown-Lake-Tiger-42';
});

test('сессия: в базе только хэш, выход по бездействию, сброс при смене роли', async () => {
  const sid = jar.admin.split('=')[1];
  assert.equal(app.db.get('SELECT 1 AS x FROM sessions WHERE id = ?', sid), undefined, 'токен не хранится открыто');
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM sessions').n, 1);
  // Вторая учётная запись: завуч; администратор меняет ему роль — сеанс завуча закрывается.
  assert.equal((await call('POST', '/api/admin/e/users', { login: 'zavuch1', name: 'Завуч', role: 'zavuch', password: 'Green-Hill-Otter-77' })).status, 200);
  await call('POST', '/api/auth/login', { login: 'zavuch1', password: 'Green-Hill-Otter-77' }, { as: 'z' });
  await call('POST', '/api/auth/password', { current: 'Green-Hill-Otter-77', next: 'Silver-Moon-Cedar-58' }, { as: 'z' });
  assert.equal((await call('GET', '/api/admin/e/teachers', undefined, { as: 'z' })).status, 200);
  const id = app.db.get("SELECT id FROM users WHERE login = 'zavuch1'").id;
  assert.equal((await call('PUT', `/api/admin/e/users/${id}`, { role: 'editor' })).status, 200);
  assert.equal((await call('GET', '/api/admin/e/news', undefined, { as: 'z' })).status, 401);
  // Бездействие 31 минуту.
  await call('POST', '/api/auth/login', { login: 'zavuch1', password: 'Silver-Moon-Cedar-58' }, { as: 'z' });
  assert.equal((await call('GET', '/api/admin/e/news', undefined, { as: 'z' })).status, 200);
  app.db.run('UPDATE sessions SET last_seen = ? WHERE user_id = ?', Date.now() - 31 * 60 * 1000, id);
  assert.equal((await call('GET', '/api/admin/e/news', undefined, { as: 'z' })).status, 401);
  // Список пользователей не отдаёт секретов.
  const users = (await call('GET', '/api/admin/e/users')).json;
  for (const u of users) for (const k of ['pass_hash', 'totp_secret', 'backup_codes', 'locked_until']) assert.equal(u[k], undefined);
});

test('подбор пароля: лимит по IP и блокировка учётной записи', async () => {
  // 20 неудач с одного IP по разным логинам — дальше этот IP получает 429 даже с верным паролем.
  for (let i = 0; i < 20; i++) await call('POST', '/api/auth/login', { login: `nobody${i}`, password: 'x' }, { as: 'x', ip: '10.0.0.66' });
  assert.equal((await call('POST', '/api/auth/login', { login: 'admin', password: pw }, { as: 'x', ip: '10.0.0.66' })).status, 429);
  // 10 неудач на учётную запись с разных адресов — блокировка на 15 минут для всех, кроме самого сервера.
  for (let i = 0; i < 10; i++) {
    const r = await call('POST', '/api/auth/login', { login: 'zavuch1', password: 'wrong-' + i }, { as: 'x', ip: `10.0.1.${i + 1}` });
    assert.equal(r.status, 401);
  }
  assert.equal((await call('POST', '/api/auth/login', { login: 'zavuch1', password: 'Silver-Moon-Cedar-58' }, { as: 'x', ip: '10.0.2.1' })).status, 429);
  // Через прокси на этом же компьютере (есть X-Forwarded-For) исключение «с самого сервера» не действует.
  assert.equal((await call('POST', '/api/auth/login', { login: 'zavuch1', password: 'Silver-Moon-Cedar-58' }, { as: 'x', ip: '127.0.0.1', headers: { 'x-forwarded-for': '127.0.0.1' } })).status, 429);
  assert.equal((await call('POST', '/api/auth/login', { login: 'zavuch1', password: 'Silver-Moon-Cedar-58' }, { as: 'x', ip: '127.0.0.1' })).status, 200);
  const audit = (await call('GET', '/api/admin/audit')).json;
  assert.ok(JSON.stringify(audit).includes('account_locked'));
});

test('двухфакторный вход: подключение, вход, повтор кода, резервный код, сброс', async () => {
  assert.equal((await call('POST', '/api/auth/2fa/setup', { password: 'wrong' })).status, 400);
  const s = await call('POST', '/api/auth/2fa/setup', { password: pw });
  assert.equal(s.status, 200);
  assert.match(s.json.secret, /^[A-Z2-7]{32}$/);
  assert.ok(s.json.uri.startsWith('otpauth://totp/'));
  assert.equal((await call('POST', '/api/auth/2fa/enable', { code: '000000' })).status, 400);
  const en = await call('POST', '/api/auth/2fa/enable', { code: totpCode(s.json.secret, step()) });
  assert.equal(en.status, 200);
  assert.equal(en.json.backupCodes.length, 8);
  // Вход: пароль → билет → код. Тот же код второй раз не принимается.
  jar.admin = '';
  const l = await call('POST', '/api/auth/login', { login: 'admin', password: pw });
  assert.equal(l.json.need2fa, true);
  assert.equal(jar.admin, '', 'до кода cookie не выдаётся');
  assert.equal((await call('POST', '/api/auth/2fa', { ticket: l.json.ticket, code: '123456' })).status, 401);
  app.db.run("UPDATE users SET totp_last = 0 WHERE login = 'admin'");
  const code = totpCode(s.json.secret, step());
  assert.equal((await call('POST', '/api/auth/2fa', { ticket: l.json.ticket, code })).status, 200);
  assert.equal((await call('GET', '/api/admin/overview')).status, 200);
  const l2 = await call('POST', '/api/auth/login', { login: 'admin', password: pw }, { as: 'b' });
  assert.equal((await call('POST', '/api/auth/2fa', { ticket: l2.json.ticket, code }, { as: 'b' })).status, 401, 'повтор кода');
  // Резервный код — один раз.
  const bc = en.json.backupCodes[0];
  const l3 = await call('POST', '/api/auth/login', { login: 'admin', password: pw }, { as: 'b' });
  assert.equal((await call('POST', '/api/auth/2fa', { ticket: l3.json.ticket, code: bc.toLowerCase() }, { as: 'b' })).status, 200);
  const l4 = await call('POST', '/api/auth/login', { login: 'admin', password: pw }, { as: 'c' });
  assert.equal((await call('POST', '/api/auth/2fa', { ticket: l4.json.ticket, code: bc }, { as: 'c' })).status, 401);
  // Сброс администратором (для другого пользователя) и выключение своего.
  const zid = app.db.get("SELECT id FROM users WHERE login = 'zavuch1'").id;
  assert.equal((await call('POST', `/api/admin/users/${zid}/reset-2fa`, {})).status, 200);
  assert.equal((await call('POST', '/api/auth/2fa/disable', { password: pw })).status, 200);
  assert.equal(app.db.get("SELECT totp_secret FROM users WHERE login = 'admin'").totp_secret, null);
});

test('TOTP: проверка по RFC 6238 и окно ±30 секунд', () => {
  // Тестовый ключ из RFC 6238 (ASCII "12345678901234567890" в base32), T = 59 с → 94287082 → последние 6 цифр.
  const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  assert.equal(totpCode(secret, 1), '287082');
  assert.equal(verifyTotp(secret, '287082', 0, 59 * 1000), 1);
  assert.equal(verifyTotp(secret, '287082', 1, 59 * 1000), null, 'уже использованный шаг');
  assert.equal(verifyTotp(secret, '287082', 0, 200 * 1000), null, 'старый код');
});

test('доступ к админке по сети', async () => {
  assert.equal(ipKind('127.0.0.1'), 'local');
  assert.equal(ipKind('::ffff:192.168.0.5'), 'lan');
  assert.equal(ipKind('172.20.1.1'), 'lan');
  assert.equal(ipKind('172.32.1.1'), 'internet');
  assert.equal(ipKind('8.8.8.8'), 'internet');
  assert.equal(ipKind('fd00::1'), 'lan');
  assert.ok(networkAllows('lan', '10.1.2.3') && !networkAllows('lan', '8.8.8.8') && !networkAllows('local', '10.1.2.3'));
  // Из интернета вход открыт, пока не выбрано «только сеть школы».
  assert.notEqual((await call('POST', '/api/auth/login', { login: 'admin', password: 'x' }, { as: 'w', ip: '8.8.4.4' })).status, 403);
  assert.equal((await call('PUT', '/api/admin/settings', { admin_network: 'lan' })).status, 200);
  assert.equal((await call('POST', '/api/auth/login', { login: 'admin', password: pw }, { as: 'w', ip: '8.8.4.4' })).status, 403);
  assert.equal((await call('GET', '/api/auth/me', undefined, { ip: '8.8.4.4' })).status, 403, 'даже с действующей сессией');
  // Закодированный адрес (%61 = «a») ведёт на тот же маршрут и проходит те же проверки.
  assert.equal((await call('POST', '/api/%61uth/login', { login: 'admin', password: pw }, { as: 'w', ip: '8.8.4.4' })).status, 403);
  assert.equal((await call('GET', '/api/auth/me', undefined, { ip: '192.168.1.20' })).status, 200);
  // Из сети школы нельзя выбрать «только этот компьютер» — потеряете доступ.
  assert.equal((await call('PUT', '/api/admin/settings', { admin_network: 'local' }, { ip: '192.168.1.20' })).status, 400);
  assert.equal((await call('GET', '/api/admin/settings')).json.admin_network, 'lan');
  // Экран панели от этой настройки не зависит.
  const token = app.db.get('SELECT token FROM panels LIMIT 1')?.token;
  if (token) assert.equal((await app.inject({ method: 'GET', url: '/api/panel/bundle', headers: { 'x-panel-token': token }, remoteAddress: '8.8.4.4' })).statusCode, 200);
  await call('PUT', '/api/admin/settings', { admin_network: 'any' });
});

test('CSRF: чужой Origin и запрос без заголовка отклоняются', async () => {
  assert.equal((await call('POST', '/api/admin/e/news', { title: 'x', category: 'ev' }, { headers: { origin: 'https://evil.example', host: 'localhost:80' } })).status, 403);
  const r = await app.inject({ method: 'POST', url: '/api/admin/e/news', headers: { cookie: jar.admin, host: 'localhost' }, payload: { title: 'x', category: 'ev' } });
  assert.equal(r.statusCode, 403);
  const ok = await call('POST', '/api/admin/e/news', { title: 'Из своей админки', category: 'ev' }, { headers: { origin: 'http://localhost', host: 'localhost' } });
  assert.equal(ok.status, 200);
});

test('закодированный адрес не обходит вход и CSRF', async () => {
  for (const url of ['/api/%61dmin/overview', '/api/%61dmin/settings', '/api/admin/%6Fverview']) {
    const r = await app.inject({ method: 'GET', url });
    assert.equal(r.statusCode, 401, url);
  }
  assert.equal((await app.inject({ method: 'POST', url: '/api/%61dmin/reset', payload: { confirm: 'УДАЛИТЬ' } })).statusCode, 403, 'без X-Kompas');
  assert.equal((await app.inject({ method: 'POST', url: '/api/%61dmin/reset', headers: { 'x-kompas': '1' }, payload: {} })).statusCode, 401, 'без входа');
  const csrf = await app.inject({ method: 'POST', url: '/api/%61dmin/e/news', headers: { cookie: jar.admin }, payload: { title: 'x', category: 'ev' } });
  assert.equal(csrf.statusCode, 403);
  assert.equal((await call('GET', '/api/%61dmin/overview')).status, 200, 'со входом адрес работает как обычно');
});

test('X-Forwarded-For: доверие только своему прокси', async () => {
  assert.equal(trustProxySetting(undefined), false);
  assert.equal(trustProxySetting('0'), false);
  assert.equal(trustProxySetting('1'), 1);
  assert.deepEqual(trustProxySetting('127.0.0.1, 172.16.0.0/12'), ['127.0.0.1', '172.16.0.0/12']);
  const d = mkdtempSync(join(tmpdir(), 'kompas-xff-'));
  process.env.KOMPAS_TRUST_PROXY = '1';
  const a = await buildApp({ dbPath: join(d, 'k.db'), dataDir: d, adminPassword: 'Brown-Lake-Tiger-42', demo: false });
  delete process.env.KOMPAS_TRUST_PROXY;
  try {
    a.db.setSetting('admin_network', 'lan');
    const login = (xff) => a.inject({ method: 'POST', url: '/api/auth/login', remoteAddress: '172.18.0.2', headers: { 'x-kompas': '1', 'x-forwarded-for': xff }, payload: { login: 'admin', password: 'Brown-Lake-Tiger-42' } });
    // Клиент из интернета подставил «10.1.1.1», прокси дописал его настоящий адрес — верим только дописанному.
    assert.equal((await login('10.1.1.1, 8.8.8.8')).statusCode, 403);
    assert.equal((await login('192.168.1.20')).statusCode, 200);
  } finally { await a.close(); rmSync(d, { recursive: true, force: true }); }
});

test('файл с паролем из установки не живёт дольше этого пароля', async () => {
  const d = mkdtempSync(join(tmpdir(), 'kompas-pwf-'));
  const file = join(d, 'admin-password.txt');
  try {
    let a = await buildApp({ dbPath: join(d, 'k.db'), dataDir: d, demo: false });
    const p = readFileSync(file, 'utf8').split('\n')[1].replace('Пароль: ', '').trim();
    // Пароль из файла почему-то считается постоянным — при запуске снова требуем сменить его.
    a.db.run("UPDATE users SET must_change = 0 WHERE login = 'admin'");
    await a.close();
    a = await buildApp({ dbPath: join(d, 'k.db'), dataDir: d, demo: false });
    assert.equal(a.db.get("SELECT must_change FROM users WHERE login = 'admin'").must_change, 1);
    assert.ok(existsSync(file));
    // Пароль сменили в обход «Настроек» — файл удаляется при запуске.
    a.db.run("UPDATE users SET pass_hash = ?, must_change = 0 WHERE login = 'admin'", hashPassword('Silver-Moon-Cedar-58'));
    await a.close();
    a = await buildApp({ dbPath: join(d, 'k.db'), dataDir: d, demo: false });
    assert.equal(existsSync(file), false);
    assert.equal(a.db.get("SELECT must_change FROM users WHERE login = 'admin'").must_change, 0);
    assert.ok(p.length > 0);
    await a.close();
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('смена пароля admin через «Пользователи» удаляет файл с паролем из установки', async () => {
  writeFileSync(join(dir, 'admin-password.txt'), 'Логин: admin\nПароль: old\n');
  const id = app.db.get("SELECT id FROM users WHERE login = 'admin'").id;
  const r = await call('PUT', `/api/admin/e/users/${id}`, { password: 'Green-River-Stone-73' });
  assert.equal(r.status, 200);
  assert.equal(existsSync(join(dir, 'admin-password.txt')), false);
  pw = 'Green-River-Stone-73';
});
