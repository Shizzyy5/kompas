// База данных Компаса: SQLite через встроенный node:sqlite (без нативных зависимостей).
// Один файл на школу; бэкап — копия файла (см. README).
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// users: must_change — пароль выдан установщиком или администратором, сменить при входе; totp_secret — двухфакторный вход
// (NULL — выключен), totp_last — последний использованный 30-секундный шаг; backup_codes — JSON с хэшами резервных кодов;
// fail_count/fail_at/locked_until — неудачные входы и временная блокировка. sessions.id — SHA-256 от токена из cookie.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  login TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','zavuch','editor')),
  pass_hash TEXT NOT NULL,
  disabled INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  must_change INTEGER NOT NULL DEFAULT 0,
  totp_secret TEXT,
  totp_last INTEGER NOT NULL DEFAULT 0,
  backup_codes TEXT,
  fail_count INTEGER NOT NULL DEFAULT 0,
  fail_at INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS bells (
  shift INTEGER NOT NULL CHECK (shift IN (1,2)),
  kind TEXT NOT NULL CHECK (kind IN ('normal','short')),
  num INTEGER NOT NULL,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  PRIMARY KEY (shift, kind, num)
);

CREATE TABLE IF NOT EXISTS day_types (date TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('normal','short','off')), note TEXT);

CREATE TABLE IF NOT EXISTS teachers (
  id INTEGER PRIMARY KEY,
  full_name TEXT NOT NULL,
  position TEXT NOT NULL DEFAULT '',
  dept TEXT NOT NULL DEFAULT '',
  subjects TEXT NOT NULL DEFAULT '',
  room TEXT NOT NULL DEFAULT '',
  consult_hours TEXT NOT NULL DEFAULT '',
  ext_id TEXT
);

CREATE TABLE IF NOT EXISTS classes (
  id INTEGER PRIMARY KEY,
  grade INTEGER NOT NULL CHECK (grade BETWEEN 0 AND 12),
  letter TEXT NOT NULL,
  shift INTEGER NOT NULL DEFAULT 1 CHECK (shift IN (1,2)),
  homeroom_teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  ext_id TEXT,
  UNIQUE (grade, letter)
);

CREATE TABLE IF NOT EXISTS rooms (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL,
  floor INTEGER NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  purpose TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'room' CHECK (kind IN ('room','big','stair','exit')),
  side TEXT NOT NULL DEFAULT 't' CHECK (side IN ('t','b')),
  x INTEGER NOT NULL,
  w INTEGER NOT NULL,
  UNIQUE (code, floor)
);

CREATE TABLE IF NOT EXISTS lessons (
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  day INTEGER NOT NULL CHECK (day BETWEEN 0 AND 5),
  num INTEGER NOT NULL CHECK (num BETWEEN 1 AND 10),
  subject TEXT NOT NULL,
  teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  room TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (class_id, day, num)
);

CREATE TABLE IF NOT EXISTS substitutions (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL,
  class_id INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  num INTEGER NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  teacher_id INTEGER REFERENCES teachers(id) ON DELETE SET NULL,
  room TEXT NOT NULL DEFAULT '',
  cancelled INTEGER NOT NULL DEFAULT 0,
  note TEXT NOT NULL DEFAULT '',
  UNIQUE (date, class_id, num)
);

CREATE TABLE IF NOT EXISTS news (
  id INTEGER PRIMARY KEY,
  category TEXT NOT NULL DEFAULT 'ev' CHECK (category IN ('ev','edu','par','club')),
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  event_date TEXT,
  show_from TEXT,
  show_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Этажи: подпись, картинка плана (файл в data/plans), высота плана в единицах (ширина всегда 1000)
-- и сеть коридоров — отрезки [x1, y1, x2, y2], по ним строятся маршруты.
CREATE TABLE IF NOT EXISTS floors (
  num INTEGER PRIMARY KEY,
  name TEXT NOT NULL DEFAULT '',
  plan TEXT,
  h INTEGER NOT NULL DEFAULT 400,
  paths TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS menus (date TEXT PRIMARY KEY, data TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS panels (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  floor INTEGER NOT NULL DEFAULT 1,
  x INTEGER NOT NULL DEFAULT 450,
  last_seen INTEGER,
  last_ip TEXT
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (datetime('now')),
  user_id INTEGER,
  user_login TEXT,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT,
  details TEXT
);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at);
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);
  migrate(db);
  return wrap(db);
}

// Старые базы: помещения были «сверху/снизу коридора» (side), стали прямоугольниками x, y, w, h.
export const DEFAULT_PATHS = [[20, 200, 980, 200]];
function migrate(db) {
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  if (!cols('rooms').includes('y')) {
    db.exec('ALTER TABLE rooms ADD COLUMN y INTEGER; ALTER TABLE rooms ADD COLUMN h INTEGER;');
    db.exec("UPDATE rooms SET y = CASE side WHEN 't' THEN 20 ELSE 236 END, h = 144 WHERE y IS NULL");
  }
  if (!cols('panels').includes('y')) db.exec('ALTER TABLE panels ADD COLUMN y INTEGER NOT NULL DEFAULT 200');
  // Защита входа (версия 1.0): новые поля пользователей; старые сессии хранили токен открыто — сбрасываем.
  const uc = cols('users');
  for (const [c, d] of [['must_change', 'INTEGER NOT NULL DEFAULT 0'], ['totp_secret', 'TEXT'], ['totp_last', 'INTEGER NOT NULL DEFAULT 0'], ['backup_codes', 'TEXT'],
    ['fail_count', 'INTEGER NOT NULL DEFAULT 0'], ['fail_at', 'INTEGER NOT NULL DEFAULT 0'], ['locked_until', 'INTEGER NOT NULL DEFAULT 0']]) {
    if (!uc.includes(c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} ${d}`);
  }
  if (!cols('sessions').includes('last_seen')) {
    db.exec('DROP TABLE sessions');
    db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL, last_seen INTEGER NOT NULL)');
  }
  ensureFloors(db);
}
// У каждого этажа, где есть помещения или панели, должна быть строка в floors.
export function ensureFloors(db) {
  (db.raw || db).prepare(`INSERT OR IGNORE INTO floors(num, paths)
    SELECT floor, ? FROM (SELECT floor FROM rooms UNION SELECT floor FROM panels)`).run(JSON.stringify(DEFAULT_PATHS));
}

// node:sqlite не принимает undefined и boolean — приводим.
const norm = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : v);
const normArgs = (args) => args.map((a) => (a && typeof a === 'object' && !Array.isArray(a)
  ? Object.fromEntries(Object.entries(a).map(([k, v]) => [k, norm(v)]))
  : norm(a)));
const plain = (r) => (r ? { ...r } : r);

function wrap(db) {
  const cache = new Map();
  const st = (sql) => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
  const api = {
    raw: db,
    all: (sql, ...a) => st(sql).all(...normArgs(a)).map(plain),
    get: (sql, ...a) => plain(st(sql).get(...normArgs(a))),
    run: (sql, ...a) => st(sql).run(...normArgs(a)),
    exec: (sql) => db.exec(sql),
    tx(fn) {
      db.exec('BEGIN IMMEDIATE');
      try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
    },
    setting(key, fallback = null) {
      const r = api.get('SELECT value FROM settings WHERE key = ?', key);
      if (!r) return fallback;
      try { return JSON.parse(r.value); } catch { return fallback; }
    },
    setSetting(key, value) {
      api.run('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
    },
    // Версия данных: панели перезагружают пакет, когда она растёт.
    version: () => api.setting('data_version', 1),
    bump() { const v = api.version() + 1; api.setSetting('data_version', v); listeners.forEach((f) => f(v)); return v; },
    onChange(f) { listeners.add(f); return () => listeners.delete(f); },
    audit(user, action, entity, entityId, details) {
      api.run('INSERT INTO audit(user_id, user_login, action, entity, entity_id, details) VALUES (?,?,?,?,?,?)',
        user?.id ?? null, user?.login ?? null, action, entity, entityId == null ? null : String(entityId),
        details == null ? null : JSON.stringify(details));
    },
    close: () => db.close(),
  };
  const listeners = new Set();
  return api;
}
