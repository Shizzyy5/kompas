// Тесты карты: маршруты по коридорам, сохранение этажа, загрузка плана, «начать с чистого листа».
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { buildApp } from '../src/server.js';

const require = createRequire(import.meta.url);
require('../public/shared/route.js'); // классический скрипт: кладёт KompasRoute в globalThis
const R = globalThis.KompasRoute;

let app, dir, cookie = '', panelToken;
const PW = 'TestPassword123';
const req = async (method, url, body, extra = {}) => {
  const headers = { cookie, ...(method !== 'GET' ? { 'x-kompas': '1' } : {}), ...extra.headers };
  const opt = { method, url, headers };
  if (extra.raw) { opt.payload = extra.raw; headers['content-type'] = 'application/octet-stream'; } else if (body !== undefined) opt.payload = body;
  const r = await app.inject(opt);
  return { status: r.statusCode, json: (() => { try { return r.json(); } catch { return null; } })(), headers: r.headers, raw: r.rawPayload };
};
// Минимальный PNG: подпись и заголовок IHDR с нужными размерами (серверу важен только заголовок).
const png = (w, h) => { const b = Buffer.alloc(64); Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b); b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'ascii'); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b; };

before(async () => {
  dir = mkdtempSync(join(tmpdir(), 'kompas-map-'));
  app = await buildApp({ dbPath: join(dir, 'k.db'), dataDir: dir, adminPassword: PW, demo: true });
  panelToken = app.db.get('SELECT token FROM panels LIMIT 1').token;
  const r = await req('POST', '/api/auth/login', { login: 'admin', password: PW });
  cookie = String(r.headers['set-cookie']).split(';')[0];
});
after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });

test('маршрут идёт по коридорам, а не по прямой; ответвления и пересечения связаны', () => {
  // Г-образный коридор: от (100,100) вправо до (500,100), вниз до (500,400). Плюс Т-ответвление от середины.
  const G = R.build([[100, 100, 500, 100], [500, 100, 500, 400], [300, 100, 300, 300]]);
  const room = { x: 520, y: 360, w: 80, h: 60 };
  const r = R.route(G, [100, 120], room);
  assert.ok(r.pts.some((p) => Math.abs(p[0] - 500) < 1 && Math.abs(p[1] - 100) < 1), 'проходит через угол коридора');
  assert.ok(r.len > 700 && r.len < 760, `длина по коридору ${r.len}`);
  assert.equal(R.firstTurn(r.pts), 'направо');
  const r2 = R.route(G, [500, 380], { x: 280, y: 290, w: 40, h: 40 }); // по ответвлению
  assert.ok(r2.pts.some((p) => Math.abs(p[0] - 300) < 1 && Math.abs(p[1] - 100) < 1), 'через узел Т-ответвления');
  const X = R.build([[0, 200, 1000, 200], [500, 0, 500, 400]]); // крест без общей точки
  const r3 = R.route(X, [0, 200], { x: 490, y: 0, w: 20, h: 10 });
  assert.ok(r3.len < 760 && !r3.broken, 'пересечение линий — это перекрёсток');
  const none = R.route(R.build([]), [0, 0], { x: 100, y: 0, w: 10, h: 10 });
  assert.equal(none.pts.length, 2, 'без коридоров — прямая');
});

test('карта: сохранить этаж с новыми помещениями, коридорами и местом панели', async () => {
  const m = (await req('GET', '/api/admin/map')).json;
  assert.equal(m.floors.length, 3);
  const panel = m.panels[0];
  const body = {
    name: 'Цокольный', paths: [[50, 200, 950, 200], [500, 200, 500, 380]],
    rooms: [{ code: 'Тир', label: '', purpose: 'Стрелковый клуб', kind: 'big', x: 520, y: 300, w: 200, h: 90 }, { code: 'А', label: 'А', purpose: '', kind: 'stair', x: 20, y: 20, w: 80, h: 140 }],
    panels: [{ id: panel.id, x: 480, y: 210 }],
  };
  const r = await req('PUT', '/api/admin/map/floors/0', body);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.ok(r.json.floors.some((f) => f.num === 0 && f.name === 'Цокольный' && f.paths.length === 2));
  assert.equal(app.db.get('SELECT floor, x, y FROM panels WHERE id = ?', panel.id).floor, 0);
  // правка: переименовать, а «А» удалить (нет в списке)
  const tir = r.json.rooms.find((x) => x.code === 'Тир');
  const r2 = await req('PUT', '/api/admin/map/floors/0', { ...body, panels: [], rooms: [{ ...tir, code: 'Тир-1' }] });
  assert.equal(r2.status, 200);
  assert.deepEqual(app.db.all('SELECT code FROM rooms WHERE floor = 0').map((x) => x.code), ['Тир-1']);
  // ошибки: помещение за краем, дубль кода, кривой коридор
  assert.equal((await req('PUT', '/api/admin/map/floors/0', { ...body, panels: [], rooms: [{ ...body.rooms[0], x: 900 }] })).status, 400);
  assert.equal((await req('PUT', '/api/admin/map/floors/0', { ...body, panels: [], rooms: [body.rooms[0], body.rooms[0]] })).status, 400);
  assert.equal((await req('PUT', '/api/admin/map/floors/0', { ...body, panels: [], paths: [[0, 0, 2000, 0]] })).status, 400);
  // панель видит этаж, его коридоры и своё место
  const b = (await req('GET', '/api/panel/bundle', undefined, { headers: { 'x-panel-token': panelToken } })).json;
  assert.equal(b.panel.floor, 0); assert.equal(b.panel.y, 210);
  assert.ok(b.floors.find((f) => f.num === 0).paths.length === 2);
  assert.ok(b.rooms.find((x) => x.code === 'Тир-1').h === 90);
});

test('план этажа: PNG принимается, высота плана по пропорциям, всё растягивается; SVG и мусор — нет', async () => {
  const before = app.db.get("SELECT y, h FROM rooms WHERE code = 'Тир-1'");
  const r = await req('POST', '/api/admin/map/floors/0/plan', undefined, { raw: png(2000, 1600) });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const f = r.json.floors.find((x) => x.num === 0);
  assert.equal(f.h, 800); // 1000 × 1600 / 2000
  assert.match(f.plan, /^f0-[0-9a-f]{20}\.png$/);
  assert.equal(app.db.get("SELECT y FROM rooms WHERE code = 'Тир-1'").y, before.y * 2);
  const img = await app.inject({ method: 'GET', url: '/plans/' + f.plan });
  assert.equal(img.statusCode, 200); assert.equal(img.headers['content-type'], 'image/png');
  assert.equal((await app.inject({ method: 'GET', url: '/plans/..%2Fk.db' })).statusCode, 404);
  assert.equal((await req('POST', '/api/admin/map/floors/0/plan', undefined, { raw: Buffer.from('<svg onload="alert(1)"></svg>') })).status, 400);
  const del = await req('DELETE', '/api/admin/map/floors/0/plan');
  assert.equal(del.json.floors.find((x) => x.num === 0).plan, null);
  assert.ok(!existsSync(join(dir, 'plans', f.plan)), 'файл картинки удалён');
});

test('этаж с панелью удалить нельзя; без панели — можно', async () => {
  assert.equal((await req('DELETE', '/api/admin/map/floors/0')).status, 400);
  assert.equal((await req('DELETE', '/api/admin/map/floors/3')).status, 200);
  assert.ok(!app.db.get('SELECT 1 AS x FROM rooms WHERE floor = 3'));
});

test('начать с чистого листа: пример удалён и не возвращается после перезапуска', async () => {
  assert.equal((await req('GET', '/api/admin/overview')).json.demo, true);
  assert.equal((await req('POST', '/api/admin/reset', { confirm: 'нет' })).status, 400);
  const r = await req('POST', '/api/admin/reset', { confirm: 'УДАЛИТЬ' });
  assert.equal(r.status, 200);
  for (const t of ['teachers', 'classes', 'lessons', 'rooms', 'news', 'menus']) assert.equal(app.db.get(`SELECT COUNT(*) AS n FROM ${t}`).n, 0, t);
  assert.ok(app.db.get('SELECT COUNT(*) AS n FROM bells').n > 0, 'звонки остались');
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM panels').n, 1, 'панель осталась');
  assert.equal((await req('GET', '/api/admin/overview')).json.demo, false);
  await app.close();
  app = await buildApp({ dbPath: join(dir, 'k.db'), dataDir: dir, adminPassword: PW, demo: true });
  assert.equal(app.db.get('SELECT COUNT(*) AS n FROM teachers').n, 0, 'пример не вернулся');
  const b = (await app.inject({ method: 'GET', url: '/api/panel/bundle', headers: { 'x-panel-token': panelToken } })).json();
  assert.deepEqual(b.floors.map((f) => f.num), [1]);
  assert.equal(b.rooms.length, 0);
});
