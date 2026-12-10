// Тесты API: node --test test/  (в контейнере, см. README).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ExcelJS from 'exceljs';
import { buildApp } from '../src/server.js';

let app, dir, cookie = '', panelToken;
const PW = 'TestPassword123';

const req = async (method, url, body, extra = {}) => {
  const headers = { cookie, ...(method !== 'GET' ? { 'x-kompas': '1' } : {}), ...extra.headers };
  const opt = { method, url, headers };
  if (extra.raw) { opt.payload = extra.raw; headers['content-type'] = 'application/octet-stream'; }
  else if (body !== undefined) { opt.payload = body; }
  const r = await app.inject(opt);
  return { status: r.statusCode, json: (() => { try { return r.json(); } catch { return null; } })(), headers: r.headers, raw: r.rawPayload };
};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kompas-'));
  app = await buildApp({ dbPath: join(dir, 'k.db'), dataDir: dir, adminPassword: PW, demo: true });
  panelToken = app.db.get('SELECT token FROM panels LIMIT 1').token;
});
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

test('без входа админка закрыта', async () => {
  assert.equal((await req('GET', '/api/admin/overview')).status, 401);
  assert.equal((await req('GET', '/api/admin/e/teachers')).status, 401);
});

test('неверный пароль и ограничение попыток', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await req('POST', '/api/auth/login', { login: 'nobody', password: 'x' })).status, 401);
  assert.equal((await req('POST', '/api/auth/login', { login: 'nobody', password: 'x' })).status, 429);
});

test('CSRF: изменяющий запрос без заголовка X-Kompas отклоняется', async () => {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { login: 'admin', password: PW } });
  assert.equal(r.statusCode, 403);
});

test('вход администратора, cookie httpOnly + SameSite=Strict', async () => {
  const r = await req('POST', '/api/auth/login', { login: 'admin', password: PW });
  assert.equal(r.status, 200);
  const sc = String(r.headers['set-cookie']);
  assert.match(sc, /HttpOnly/i); assert.match(sc, /SameSite=Strict/i);
  cookie = sc.split(';')[0];
  const me = await req('GET', '/api/auth/me');
  assert.equal(me.json.user.role, 'admin');
});

test('панель: без токена — 401, с токеном — пакет данных', async () => {
  assert.equal((await req('GET', '/api/panel/bundle')).status, 401);
  assert.equal((await req('GET', '/api/panel/bundle?t=wrong-token-wrong-token')).status, 401);
  const r = await req('GET', '/api/panel/bundle', undefined, { headers: { 'x-panel-token': panelToken } });
  assert.equal(r.status, 200);
  const b = r.json;
  assert.equal(b.teachers.length, 19);
  assert.equal(b.classes.length, 22);
  assert.ok(b.lessons.length > 400);
  assert.equal(b.bells[1].normal.length, 7);
  // ни у одного класса уроков в день не больше, чем звонков (баг «среды» в прототипе)
  const perDay = {};
  for (const [c, d] of b.lessons) perDay[c + '|' + d] = (perDay[c + '|' + d] || 0) + 1;
  assert.ok(Math.max(...Object.values(perDay)) <= 7);
  assert.ok(!JSON.stringify(b).includes('pass_hash'));
  // ETag: повторный запрос той же версии — 304
  const r2 = await req('GET', '/api/panel/bundle', undefined, { headers: { 'x-panel-token': panelToken, 'if-none-match': r.headers.etag } });
  assert.equal(r2.status, 304);
});

test('заголовки безопасности', async () => {
  const r = await req('GET', '/panel/');
  assert.equal(r.status, 200);
  assert.match(r.headers['content-security-policy'], /script-src 'self'/);
  assert.equal(r.headers['x-frame-options'], 'DENY');
});

test('CRUD учителя: проверка полей, версия данных растёт, журнал пишется', async () => {
  const v0 = (await req('GET', '/api/admin/overview')).json.version;
  assert.equal((await req('POST', '/api/admin/e/teachers', { full_name: '' })).status, 400);
  const c = await req('POST', '/api/admin/e/teachers', { full_name: 'Тестов Тест Тестович', position: 'Учитель <script>', room: '101' });
  assert.equal(c.status, 200);
  const id = c.json.id;
  assert.equal(c.json.position, 'Учитель <script>'); // хранится как есть, экранирование — при выводе
  const u = await req('PUT', `/api/admin/e/teachers/${id}`, { position: 'Учитель физики' });
  assert.equal(u.json.position, 'Учитель физики');
  assert.equal(u.json.full_name, 'Тестов Тест Тестович');
  assert.ok((await req('GET', '/api/admin/overview')).json.version > v0);
  assert.equal((await req('DELETE', `/api/admin/e/teachers/${id}`)).status, 200);
  assert.equal((await req('DELETE', `/api/admin/e/teachers/${id}`)).status, 404);
  const audit = (await req('GET', '/api/admin/audit')).json;
  assert.ok(audit.some((a) => a.action === 'delete' && a.entity === 'teachers' && a.entity_id === String(id)));
});

test('неизвестная сущность и SQL в имени раздела', async () => {
  assert.equal((await req('GET', '/api/admin/e/sessions')).status, 404);
  assert.equal((await req('GET', '/api/admin/e/teachers;DROP TABLE users')).status, 404);
});

test('расписание класса: сохранение и проверка дублей', async () => {
  const cls = app.db.get("SELECT id FROM classes WHERE grade = 5 AND letter = 'А'");
  const bad = await req('PUT', `/api/admin/timetable/${cls.id}`, { lessons: [{ day: 0, num: 1, subject: 'А' }, { day: 0, num: 1, subject: 'Б' }] });
  assert.equal(bad.status, 400);
  const ok = await req('PUT', `/api/admin/timetable/${cls.id}`, { lessons: [{ day: 2, num: 1, subject: 'Математика', teacher_id: null, room: '301' }] });
  assert.equal(ok.json.count, 1);
  const got = (await req('GET', `/api/admin/timetable/${cls.id}`)).json;
  assert.deepEqual(got.map((l) => [l.day, l.num, l.subject]), [[2, 1, 'Математика']]);
});

test('звонки: проверка порядка времени', async () => {
  assert.equal((await req('PUT', '/api/admin/bells', { shift: 1, kind: 'short', lessons: [['09:00', '08:00']] })).status, 400);
  assert.equal((await req('PUT', '/api/admin/bells', { shift: 1, kind: 'short', lessons: [['08:00', '08:30'], ['08:20', '08:50']] })).status, 400);
  assert.equal((await req('PUT', '/api/admin/bells', { shift: 1, kind: 'short', lessons: [['08:00', '08:30'], ['08:35', '09:05']] })).status, 200);
});

test('экстренный режим доходит до панели', async () => {
  await req('POST', '/api/admin/alert', { active: true, kind: 'evac', text: 'Пожарная тревога' });
  const p = await req('GET', '/api/panel/ping', undefined, { headers: { 'x-panel-token': panelToken } });
  assert.equal(p.json.alert.active, true);
  assert.equal(p.json.alert.title, 'Эвакуация');
  await req('POST', '/api/admin/alert', { active: false });
  const p2 = await req('GET', '/api/panel/ping', undefined, { headers: { 'x-panel-token': panelToken } });
  assert.equal(p2.json.alert.active, false);
  assert.equal((await req('POST', '/api/admin/alert', { active: true, kind: 'unknown' })).status, 400);
});

test('роли: редактор не видит расписание и пользователей', async () => {
  const r = await req('POST', '/api/admin/e/users', { login: 'editor1', name: 'Редактор', role: 'editor', password: 'EditorPass123' });
  assert.equal(r.status, 200);
  assert.equal(r.json.pass_hash, undefined);
  assert.equal((await req('POST', '/api/admin/e/users', { login: 'editor2', name: 'Р', role: 'editor', password: 'short' })).status, 400);
  const adminCookie = cookie;
  cookie = '';
  const l = await req('POST', '/api/auth/login', { login: 'editor1', password: 'EditorPass123' });
  cookie = String(l.headers['set-cookie']).split(';')[0];
  // пароль выдал администратор — до смены на свой остальная админка закрыта
  assert.equal(l.json.user.mustChange, true);
  assert.equal((await req('GET', '/api/admin/e/news')).status, 403);
  assert.equal((await req('POST', '/api/auth/password', { current: 'EditorPass123', next: 'EditorPass123' })).status, 400);
  assert.equal((await req('POST', '/api/auth/password', { current: 'EditorPass123', next: 'qwerty123456' })).status, 400);
  assert.equal((await req('POST', '/api/auth/password', { current: 'EditorPass123', next: 'Editor1-Brown-Lake-42' })).status, 400); // содержит логин
  assert.equal((await req('POST', '/api/auth/password', { current: 'EditorPass123', next: 'Brown-Lake-Tiger-42' })).status, 200);
  assert.equal((await req('GET', '/api/admin/e/news')).status, 200);
  assert.equal((await req('GET', '/api/admin/e/teachers')).status, 403);
  assert.equal((await req('GET', '/api/admin/e/users')).status, 403);
  assert.equal((await req('POST', '/api/admin/alert', { active: true, kind: 'evac' })).status, 403);
  await req('POST', '/api/auth/logout', {});
  assert.equal((await req('GET', '/api/admin/e/news')).status, 401);
  cookie = adminCookie;
});

test('импорт Excel: выгрузка → проверка → загрузка; ошибки с номерами строк', async () => {
  const x = await app.inject({ method: 'GET', url: '/api/admin/export.xlsx', headers: { cookie } });
  assert.equal(x.statusCode, 200);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(x.rawPayload);
  assert.ok(wb.getWorksheet('Расписание').rowCount > 400);
  // поменяем один урок и добавим ошибочную строку
  const ws = wb.getWorksheet('Расписание');
  ws.getRow(2).getCell(4).value = 'Астрономия';
  const dry = await req('POST', '/api/admin/import', undefined, { raw: Buffer.from(await wb.xlsx.writeBuffer()) });
  assert.equal(dry.status, 200);
  assert.equal(dry.json.ok, true);
  assert.equal(dry.json.applied, false);
  ws.addRow(['99Я', 'Пн', 1, 'Химия', '', '']);
  const bad = await req('POST', '/api/admin/import', undefined, { raw: Buffer.from(await wb.xlsx.writeBuffer()) });
  assert.equal(bad.json.ok, false);
  assert.match(bad.json.errors[0], /Расписание, строка \d+/);
  ws.spliceRows(ws.rowCount, 1);
  const ok = await req('POST', '/api/admin/import?apply=1', undefined, { raw: Buffer.from(await wb.xlsx.writeBuffer()) });
  assert.equal(ok.json.applied, true);
  assert.ok(app.db.get("SELECT 1 AS x FROM lessons WHERE subject = 'Астрономия'"));
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM teachers').n, 19); // обновились по ФИО, без дублей
  assert.equal((await req('POST', '/api/admin/import', undefined, { raw: Buffer.from('not an excel file') })).status, 400);
});

test('нельзя удалить или разжаловать себя', async () => {
  const me = (await req('GET', '/api/auth/me')).json.user;
  assert.equal((await req('DELETE', `/api/admin/e/users/${me.id}`)).status, 400);
  assert.equal((await req('PUT', `/api/admin/e/users/${me.id}`, { role: 'editor' })).status, 400);
});

test('о школе: пример, проверка полей, редактор может менять, панель получает', async () => {
  const g = await req('GET', '/api/admin/info');
  assert.equal(g.status, 200);
  assert.equal(g.json.sections.length, 5);
  assert.ok(g.json.contacts.address.kz && g.json.contacts.address.ru);
  const noTitle = await req('PUT', '/api/admin/info', { contacts: {}, sections: [{ title: { kz: 'Бар' } }, { title: {}, text: { ru: 'текст' } }] });
  assert.equal(noTitle.status, 400);
  assert.equal(noTitle.json.details.section, 1);
  assert.equal((await req('PUT', '/api/admin/info', { sections: [{ title: { ru: 'x' }, text: { ru: 'я'.repeat(2001) } }] })).status, 400);
  assert.equal((await req('PUT', '/api/admin/info', { sections: Array.from({ length: 21 }, () => ({ title: { ru: 'x' } })) })).status, 400);
  assert.equal((await req('PUT', '/api/admin/info', { contacts: { address: 'строка' } })).status, 400);
  // редактор (создан в тесте ролей) заполняет справку сам
  const adminCookie = cookie; cookie = '';
  const l = await req('POST', '/api/auth/login', { login: 'editor1', password: 'Brown-Lake-Tiger-42' });
  cookie = String(l.headers['set-cookie']).split(';')[0];
  const v0 = app.db.version();
  const put = await req('PUT', '/api/admin/info', { contacts: { phone: ' +7 700 \n 000 ', address: { ru: 'ул. Школьная, 1' } }, sections: [{ title: { kz: 'Тарих', ru: 'История' }, text: { ru: 'строка 1\r\n\r\n\r\n\r\nстрока 2\u0007' } }] });
  assert.equal(put.status, 200);
  assert.ok(app.db.version() > v0);
  cookie = adminCookie;
  const b = (await req('GET', '/api/panel/bundle', undefined, { headers: { 'x-panel-token': panelToken } })).json;
  assert.equal(b.info.contacts.phone, '+7 700 000');
  assert.deepEqual(b.info.contacts.address, { kz: '', ru: 'ул. Школьная, 1' });
  assert.equal(b.info.sections.length, 1);
  assert.equal(b.info.sections[0].text.ru, 'строка 1\n\nстрока 2');
  assert.equal(b.info.sections[0].text.kz, '');
  const a = await req('GET', '/api/admin/audit');
  assert.ok(JSON.stringify(a.json).includes('school_info'));
});
