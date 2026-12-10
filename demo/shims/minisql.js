// Мини-SQL для онлайн-версии Компаса: тот же интерфейс, что у node:sqlite (DatabaseSync / prepare / run / get / all),
// но без SQLite — таблицы живут в памяти, а сохраняются как JSON (export / globalThis.KOMPAS_DB_BYTES).
// Поддержано ровно то подмножество SQL, которое использует сервер Компаса (src/): таблицы с ограничениями
// (PRIMARY KEY, UNIQUE, NOT NULL, CHECK, DEFAULT, REFERENCES … ON DELETE), INSERT [OR IGNORE] … VALUES/SELECT,
// ON CONFLICT … DO UPDATE, UPDATE, DELETE, SELECT с JOIN, подзапросом во FROM, UNION, ORDER BY, LIMIT, COUNT(*),
// транзакции. Правила сравнения и типов — как в SQLite (affinity, NULL, COLLATE NOCASE только для латиницы).
// Проверяется теми же тестами API, что и настоящая программа (demo/test-minisql.sh).

const OPS = ['<=', '>=', '<>', '!=', '==', '||', '=', '<', '>', '(', ')', ',', '.', ';', '*', '+', '-', '/', '%'];
const RESERVED = new Set(['SELECT', 'FROM', 'WHERE', 'ORDER', 'BY', 'LIMIT', 'OFFSET', 'JOIN', 'LEFT', 'OUTER', 'INNER', 'CROSS', 'ON',
  'UNION', 'ALL', 'AND', 'OR', 'NOT', 'IS', 'IN', 'BETWEEN', 'LIKE', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END', 'NULL', 'AS', 'ASC', 'DESC',
  'COLLATE', 'GROUP', 'HAVING', 'DISTINCT', 'VALUES', 'SET', 'DO', 'EXCEPT', 'INTERSECT']);
const COLKW = new Set(['CONSTRAINT', 'PRIMARY', 'NOT', 'NULL', 'UNIQUE', 'CHECK', 'DEFAULT', 'COLLATE', 'REFERENCES']);

const sqlErr = (msg) => Object.assign(new Error(msg), { code: 'ERR_SQLITE_ERROR' });

function tokenize(sql) {
  const out = []; const n = sql.length; let i = 0;
  while (i < n) {
    const c = sql[i], s = i;
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && sql[i + 1] === '-') { while (i < n && sql[i] !== '\n') i++; continue; }
    if (c === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (/[A-Za-z_]/.test(c)) {
      while (i < n && /[A-Za-z0-9_]/.test(sql[i])) i++;
      out.push({ t: 'id', v: sql.slice(s, i), u: sql.slice(s, i).toUpperCase(), s, e: i }); continue;
    }
    if (c === '"' || c === '`' || c === '[') {
      const e = sql.indexOf(c === '[' ? ']' : c, i + 1); if (e < 0) throw sqlErr('unrecognized token');
      out.push({ t: 'id', v: sql.slice(i + 1, e), u: null, s, e: e + 1 }); i = e + 1; continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(sql[i + 1] || ''))) {
      while (i < n && /[0-9.]/.test(sql[i])) i++;
      if (/[eE]/.test(sql[i] || '') && /[-+0-9]/.test(sql[i + 1] || '')) { i += 2; while (i < n && /[0-9]/.test(sql[i])) i++; }
      out.push({ t: 'num', v: Number(sql.slice(s, i)), s, e: i }); continue;
    }
    if (c === "'") {
      let v = ''; i++;
      for (;;) {
        if (i >= n) throw sqlErr('unrecognized token');
        if (sql[i] === "'") { if (sql[i + 1] === "'") { v += "'"; i += 2; continue; } i++; break; }
        v += sql[i++];
      }
      out.push({ t: 'str', v, s, e: i }); continue;
    }
    if (c === '?') {
      i++; let d = ''; while (/[0-9]/.test(sql[i] || '')) d += sql[i++];
      out.push({ t: 'param', v: d ? Number(d) : null, s, e: i }); continue;
    }
    if ((c === ':' || c === '$' || c === '@') && /[A-Za-z_]/.test(sql[i + 1] || '')) {
      i++; while (i < n && /[A-Za-z0-9_]/.test(sql[i])) i++;
      out.push({ t: 'param', name: sql.slice(s + 1, i), s, e: i }); continue;
    }
    const op = OPS.find((o) => sql.startsWith(o, i));
    if (!op) throw sqlErr(`near "${c}": syntax error`);
    out.push({ t: 'op', v: op, s, e: i + op.length }); i += op.length;
  }
  out.push({ t: 'eof', s: n, e: n });
  return out;
}

class Parser {
  constructor(sql) { this.sql = sql; this.tk = tokenize(sql); this.p = 0; this.np = 0; }
  get cur() { return this.tk[this.p]; }
  is(w) { const t = this.cur; return t.t === 'id' && t.u === w; }
  isOp(o) { const t = this.cur; return t.t === 'op' && t.v === o; }
  eat(w) { if (this.is(w)) { this.p++; return true; } return false; }
  eatOp(o) { if (this.isOp(o)) { this.p++; return true; } return false; }
  need(w) { if (!this.eat(w)) this.fail(); }
  needOp(o) { if (!this.eatOp(o)) this.fail(); }
  fail() { const t = this.cur; throw sqlErr(t.t === 'eof' ? 'incomplete input' : `near "${this.sql.slice(t.s, t.e)}": syntax error`); }
  name() { const t = this.cur; if (t.t !== 'id') this.fail(); this.p++; return t.v; }
  textFrom(s) { return this.sql.slice(s, this.tk[this.p - 1].e); }

  statements() {
    const out = [];
    while (this.cur.t !== 'eof') {
      if (this.eatOp(';')) continue;
      const s = this.cur.s; const st = this.statement(); st.text = this.textFrom(s); out.push(st);
      if (!this.eatOp(';') && this.cur.t !== 'eof') this.fail();
    }
    return out;
  }
  statement() {
    if (this.is('SELECT')) return this.select();
    if (this.eat('INSERT')) return this.insert();
    if (this.eat('UPDATE')) { const table = this.name(); this.need('SET'); const set = this.setList(); return { k: 'update', table, set, where: this.eat('WHERE') ? this.expr() : null }; }
    if (this.eat('DELETE')) { this.need('FROM'); const table = this.name(); return { k: 'delete', table, where: this.eat('WHERE') ? this.expr() : null }; }
    if (this.eat('CREATE')) return this.create();
    if (this.eat('ALTER')) { this.need('TABLE'); const table = this.name(); this.need('ADD'); this.eat('COLUMN'); return { k: 'alter', table, col: this.colDef() }; }
    if (this.eat('PRAGMA')) {
      const name = this.name().toLowerCase(); let arg = null;
      if (this.eatOp('=')) { const t = this.cur; this.p++; arg = t.v; } else if (this.eatOp('(')) { arg = this.name(); this.needOp(')'); }
      return { k: 'pragma', name, arg };
    }
    if (this.eat('BEGIN')) { if (!this.eat('IMMEDIATE') && !this.eat('DEFERRED')) this.eat('EXCLUSIVE'); this.eat('TRANSACTION'); return { k: 'begin' }; }
    if (this.eat('COMMIT') || this.eat('END')) { this.eat('TRANSACTION'); return { k: 'commit' }; }
    if (this.eat('ROLLBACK')) { this.eat('TRANSACTION'); return { k: 'rollback' }; }
    return this.fail();
  }
  ifNotExists() { if (this.eat('IF')) { this.need('NOT'); this.need('EXISTS'); return true; } return false; }
  nameList() { const a = []; do { a.push(this.name()); if (!this.eat('ASC')) this.eat('DESC'); } while (this.eatOp(',')); this.needOp(')'); return a; }
  setList() { const set = []; do { const c = this.name(); this.needOp('='); set.push([c, this.expr()]); } while (this.eatOp(',')); return set; }
  create() {
    const unique = this.eat('UNIQUE');
    if (this.eat('INDEX')) {
      const ine = this.ifNotExists(); const name = this.name(); this.need('ON'); const table = this.name(); this.needOp('(');
      return { k: 'index', name, table, cols: this.nameList(), unique, ine };
    }
    this.need('TABLE'); const ine = this.ifNotExists(); const table = this.name(); this.needOp('(');
    const cols = [], cons = [];
    do {
      if (['PRIMARY', 'UNIQUE', 'CHECK', 'FOREIGN', 'CONSTRAINT'].some((w) => this.is(w))) cons.push(this.tableCons());
      else cols.push(this.colDef());
    } while (this.eatOp(','));
    this.needOp(')');
    return { k: 'create', table, ine, cols, cons };
  }
  check() { this.needOp('('); const s = this.cur.s; const e = this.expr(); const text = this.textFrom(s); this.needOp(')'); return { e, text }; }
  colDef() {
    const name = this.name(); let type = '';
    while (this.cur.t === 'id' && !COLKW.has(this.cur.u)) { type += (type ? ' ' : '') + this.cur.v; this.p++; }
    if (this.eatOp('(')) while (!this.eatOp(')')) { if (this.cur.t === 'eof') this.fail(); this.p++; }
    const c = { name, type: type.toUpperCase(), notnull: false, pk: false, unique: false, nocase: false, dflt: null, check: null, ref: null };
    for (;;) {
      if (this.eat('CONSTRAINT')) { this.name(); continue; }
      if (this.eat('PRIMARY')) { this.need('KEY'); if (!this.eat('ASC')) this.eat('DESC'); this.eat('AUTOINCREMENT'); c.pk = true; continue; }
      if (this.eat('NOT')) { this.need('NULL'); c.notnull = true; continue; }
      if (this.eat('NULL')) continue;
      if (this.eat('UNIQUE')) { c.unique = true; continue; }
      if (this.eat('CHECK')) { c.check = this.check(); continue; }
      if (this.eat('DEFAULT')) { if (this.eatOp('(')) { c.dflt = this.expr(); this.needOp(')'); } else c.dflt = this.unary(); continue; }
      if (this.eat('COLLATE')) { c.nocase = this.name().toUpperCase() === 'NOCASE'; continue; }
      if (this.eat('REFERENCES')) { c.ref = this.refClause(); continue; }
      return c;
    }
  }
  refClause() {
    const ref = { table: this.name(), col: null, onDelete: null };
    if (this.eatOp('(')) ref.col = this.nameList()[0];
    while (this.eat('ON')) {
      const del = this.eat('DELETE'); if (!del) this.need('UPDATE');
      let act;
      if (this.eat('CASCADE')) act = 'CASCADE';
      else if (this.eat('SET')) act = this.eat('NULL') ? 'SET NULL' : (this.need('DEFAULT'), 'SET DEFAULT');
      else if (this.eat('RESTRICT')) act = 'RESTRICT';
      else { this.need('NO'); this.need('ACTION'); act = null; }
      if (del) ref.onDelete = act;
    }
    return ref;
  }
  tableCons() {
    if (this.eat('CONSTRAINT')) this.name();
    if (this.eat('PRIMARY')) { this.need('KEY'); this.needOp('('); return { pk: this.nameList() }; }
    if (this.eat('UNIQUE')) { this.needOp('('); return { unique: this.nameList() }; }
    if (this.eat('CHECK')) return { check: this.check() };
    this.need('FOREIGN'); this.need('KEY'); this.needOp('('); const cols = this.nameList(); this.need('REFERENCES');
    return { fk: cols, ref: this.refClause() };
  }
  insert() {
    let or = null; if (this.eat('OR')) or = this.name().toUpperCase();
    this.need('INTO'); const table = this.name();
    let cols = null; if (this.eatOp('(')) cols = this.nameList();
    let rows = null, sel = null;
    if (this.eat('VALUES')) {
      rows = [];
      do { this.needOp('('); const r = []; do r.push(this.expr()); while (this.eatOp(',')); this.needOp(')'); rows.push(r); } while (this.eatOp(','));
    } else if (this.is('SELECT')) sel = this.select();
    else if (this.eat('DEFAULT')) { this.need('VALUES'); rows = [[]]; cols = []; }
    else this.fail();
    let up = null;
    if (this.eat('ON')) {
      this.need('CONFLICT'); let target = null; if (this.eatOp('(')) target = this.nameList(); this.need('DO');
      if (this.eat('NOTHING')) up = { target, nothing: true };
      else { this.need('UPDATE'); this.need('SET'); up = { target, set: this.setList(), where: this.eat('WHERE') ? this.expr() : null }; }
    }
    return { k: 'insert', or, table, cols, rows, sel, up };
  }
  select() {
    const cores = [this.core()], ops = [];
    while (this.eat('UNION')) { ops.push(this.eat('ALL') ? 'all' : 'union'); cores.push(this.core()); }
    let order = null, limit = null, offset = null;
    if (this.eat('ORDER')) {
      this.need('BY'); order = [];
      do { const e = this.expr(); let desc = false; if (this.eat('DESC')) desc = true; else this.eat('ASC'); order.push({ e, desc }); } while (this.eatOp(','));
    }
    if (this.eat('LIMIT')) { limit = this.expr(); if (this.eat('OFFSET')) offset = this.expr(); else if (this.eatOp(',')) { offset = limit; limit = this.expr(); } }
    return { k: 'select', cores, ops, order, limit, offset };
  }
  core() {
    this.need('SELECT'); const distinct = this.eat('DISTINCT'); this.eat('ALL');
    const cols = [];
    do {
      if (this.eatOp('*')) { cols.push({ star: true }); continue; }
      const t1 = this.tk[this.p + 1], t2 = this.tk[this.p + 2];
      if (this.cur.t === 'id' && t1.t === 'op' && t1.v === '.' && t2.t === 'op' && t2.v === '*') { const t = this.name(); this.p += 2; cols.push({ star: true, t }); continue; }
      const s = this.cur.s; const e = this.expr(); const text = this.textFrom(s);
      let as = null;
      if (this.eat('AS')) as = this.name(); else if (this.cur.t === 'id' && (this.cur.u === null || !RESERVED.has(this.cur.u))) as = this.name();
      cols.push({ e, name: as ?? (e.k === 'col' ? e.c : text) });
    } while (this.eatOp(','));
    const from = [];
    if (this.eat('FROM')) {
      from.push(this.source());
      for (;;) {
        if (this.eatOp(',')) { from.push(this.source()); continue; }
        let left = false;
        if (this.eat('LEFT')) { this.eat('OUTER'); left = true; this.need('JOIN'); } else if (this.eat('INNER') || this.eat('CROSS')) this.need('JOIN'); else if (!this.eat('JOIN')) break;
        const src = this.source(); src.left = left; if (this.eat('ON')) src.on = this.expr(); from.push(src);
      }
    }
    const where = this.eat('WHERE') ? this.expr() : null;
    if (this.is('GROUP') || this.is('HAVING')) throw sqlErr('GROUP BY is not supported');
    return { distinct, cols, from, where };
  }
  source() {
    let s;
    if (this.eatOp('(')) { s = { sel: this.select() }; this.needOp(')'); } else s = { table: this.name() };
    if (this.eat('AS')) s.alias = this.name(); else if (this.cur.t === 'id' && (this.cur.u === null || !RESERVED.has(this.cur.u))) s.alias = this.name();
    s.alias = s.alias || s.table || '';
    return s;
  }
  // выражения: OR < AND < NOT < сравнения < + - < * / % < || < унарный минус < COLLATE
  expr() { let a = this.and(); while (this.eat('OR')) a = { k: 'or', a, b: this.and() }; return a; }
  and() { let a = this.not(); while (this.eat('AND')) a = { k: 'and', a, b: this.not() }; return a; }
  not() { return this.eat('NOT') ? { k: 'not', a: this.not() } : this.cmp(); }
  cmp() {
    let a = this.add();
    for (;;) {
      const t = this.cur;
      if (t.t === 'op' && ['=', '==', '<>', '!=', '<', '<=', '>', '>='].includes(t.v)) {
        this.p++; a = { k: 'cmp', op: t.v === '==' ? '=' : t.v === '!=' ? '<>' : t.v, a, b: this.add() }; continue;
      }
      if (this.eat('IS')) { const not = this.eat('NOT'); a = { k: 'is', a, b: this.add(), not }; continue; }
      const save = this.p; const not = this.eat('NOT');
      if (this.eat('IN')) {
        this.needOp('('); const list = []; if (!this.isOp(')')) do list.push(this.expr()); while (this.eatOp(','));
        this.needOp(')'); a = { k: 'in', a, list, not }; continue;
      }
      if (this.eat('BETWEEN')) {
        const lo = this.add(); this.need('AND'); const hi = this.add();
        const r = { k: 'and', a: { k: 'cmp', op: '>=', a, b: lo }, b: { k: 'cmp', op: '<=', a, b: hi } };
        a = not ? { k: 'not', a: r } : r; continue;
      }
      if (this.eat('LIKE')) { a = { k: 'like', a, b: this.add(), not }; continue; }
      this.p = save; return a;
    }
  }
  add() {
    let a = this.mul();
    for (;;) { const t = this.cur; if (t.t === 'op' && (t.v === '+' || t.v === '-')) { this.p++; a = { k: 'ar', op: t.v, a, b: this.mul() }; } else return a; }
  }
  mul() {
    let a = this.cat();
    for (;;) { const t = this.cur; if (t.t === 'op' && (t.v === '*' || t.v === '/' || t.v === '%')) { this.p++; a = { k: 'ar', op: t.v, a, b: this.cat() }; } else return a; }
  }
  cat() { let a = this.unary(); while (this.eatOp('||')) a = { k: 'cat', a, b: this.unary() }; return a; }
  unary() {
    if (this.eatOp('-')) return { k: 'neg', a: this.unary() };
    if (this.eatOp('+')) return this.unary();
    let a = this.primary();
    while (this.eat('COLLATE')) a = { k: 'collate', a, nocase: this.name().toUpperCase() === 'NOCASE' };
    return a;
  }
  primary() {
    const t = this.cur;
    if (t.t === 'num' || t.t === 'str') { this.p++; return { k: 'lit', v: t.v }; }
    if (t.t === 'param') { this.p++; return t.name != null ? { k: 'param', name: t.name } : { k: 'param', i: t.v != null ? t.v - 1 : this.np++ }; }
    if (this.eatOp('(')) { const e = this.expr(); this.needOp(')'); return e; }
    if (t.t !== 'id') return this.fail();
    if (t.u === 'NULL') { this.p++; return { k: 'lit', v: null }; }
    if (t.u === 'CASE') {
      this.p++; const base = this.is('WHEN') ? null : this.expr(); const whens = [];
      while (this.eat('WHEN')) { const w = this.expr(); this.need('THEN'); whens.push([w, this.expr()]); }
      const els = this.eat('ELSE') ? this.expr() : null; this.need('END');
      return { k: 'case', base, whens, els };
    }
    if (t.u !== null && RESERVED.has(t.u)) return this.fail();
    this.p++;
    if (this.eatOp('(')) {
      const args = []; let star = false;
      if (this.eatOp('*')) star = true; else if (!this.isOp(')')) do args.push(this.expr()); while (this.eatOp(','));
      this.needOp(')'); return { k: 'fn', name: t.v.toLowerCase(), args, star };
    }
    if (this.eatOp('.')) return { k: 'col', t: t.v, c: this.name() };
    return { k: 'col', t: null, c: t.v };
  }
}

/* ---------- значения: типы и сравнение как в SQLite ---------- */
const NUMRE = /^\s*[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/;
const asciiLower = (s) => s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
const norm = (v) => (v === undefined ? null : typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'bigint' ? Number(v) : v);
function affinity(type) {
  if (/INT/.test(type)) return 'int';
  if (/CHAR|CLOB|TEXT/.test(type)) return 'text';
  if (!type || /BLOB/.test(type)) return 'blob';
  if (/REAL|FLOA|DOUB/.test(type)) return 'real';
  return 'num';
}
const numericAff = (a) => a === 'int' || a === 'real' || a === 'num';
function applyAff(aff, v) {
  v = norm(v);
  if (v == null) return null;
  if (aff === 'text') return typeof v === 'number' ? String(v) : v;
  if (numericAff(aff)) return typeof v === 'string' && NUMRE.test(v) ? Number(v) : v;
  return v;
}
const rank = (v) => (v == null ? 0 : typeof v === 'number' ? 1 : typeof v === 'string' ? 2 : 3);
function cmpVal(a, b, nocase) {
  const ra = rank(a), rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0) return 0;
  if (ra === 2 && nocase) { a = asciiLower(a); b = asciiLower(b); }
  if (ra <= 2) return a < b ? -1 : a > b ? 1 : 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}
const num = (v) => (v == null ? null : typeof v === 'number' ? v : typeof v === 'string' ? (Number.parseFloat(v) || 0) : 0);
const txt = (v) => (typeof v === 'string' ? v : v instanceof Uint8Array ? new TextDecoder().decode(v) : String(v));
const truth = (v) => (v == null ? null : num(v) !== 0 ? 1 : 0);

function timeFn(args, kind) {
  const a0 = args[0]; if (a0 == null) return null;
  let d;
  if (String(a0).toLowerCase() === 'now') d = new Date();
  else {
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(String(a0)); if (!m) return null;
    d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)));
  }
  for (const mod of args.slice(1)) {
    const s = String(mod).trim().toLowerCase(); const m = /^([+-]?\d+(?:\.\d+)?)\s+(day|hour|minute|second|month|year)s?$/.exec(s);
    if (m) {
      const n = Number(m[1]), u = m[2];
      if (u === 'month') d.setUTCMonth(d.getUTCMonth() + n); else if (u === 'year') d.setUTCFullYear(d.getUTCFullYear() + n);
      else d = new Date(d.getTime() + n * { day: 864e5, hour: 36e5, minute: 6e4, second: 1e3 }[u]);
    } else if (s === 'start of day') d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    else if (s === 'start of month') d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
    else if (s === 'localtime') d = new Date(d.getTime() - d.getTimezoneOffset() * 6e4);
    else if (s === 'utc') d = new Date(d.getTime() + d.getTimezoneOffset() * 6e4);
    else return null;
  }
  const iso = d.toISOString();
  return kind === 'date' ? iso.slice(0, 10) : kind === 'time' ? iso.slice(11, 19) : `${iso.slice(0, 10)} ${iso.slice(11, 19)}`;
}
const FN = {
  coalesce: (a) => a.find((v) => v != null) ?? null,
  ifnull: (a) => a.find((v) => v != null) ?? null,
  nullif: ([a, b]) => (a != null && b != null && cmpVal(a, b) === 0 ? null : a),
  round: ([x, d]) => { x = num(x); if (x == null) return null; const p = 10 ** (num(d) || 0); return (Math.sign(x) * Math.round(Math.abs(x) * p)) / p; },
  max: (a) => (a.some((v) => v == null) ? null : a.reduce((m, v) => (cmpVal(v, m) > 0 ? v : m))),
  min: (a) => (a.some((v) => v == null) ? null : a.reduce((m, v) => (cmpVal(v, m) < 0 ? v : m))),
  abs: ([x]) => (x == null ? null : Math.abs(num(x))),
  lower: ([s]) => (s == null ? null : asciiLower(txt(s))),
  upper: ([s]) => (s == null ? null : txt(s).replace(/[a-z]+/g, (m) => m.toUpperCase())),
  length: ([s]) => (s == null ? null : s instanceof Uint8Array ? s.length : [...txt(s)].length),
  trim: ([s]) => (s == null ? null : txt(s).trim()),
  substr: ([s, a, l]) => { if (s == null) return null; const c = [...txt(s)]; const st = Math.max(num(a) - 1, 0); return c.slice(st, l == null ? undefined : st + num(l)).join(''); },
  date: (a) => timeFn(a, 'date'),
  datetime: (a) => timeFn(a, 'datetime'),
  time: (a) => timeFn(a, 'time'),
};
const AGG = new Set(['count', 'sum', 'total', 'avg']);
const isAgg = (e) => e.k === 'fn' && (AGG.has(e.name) || ((e.name === 'max' || e.name === 'min') && e.args.length === 1));

/* ---------- вычисление выражений ---------- */
// env: { srcs: [{ alias, tbl, cols, row }], params, named, db, res? }
function findSrc(env, n) {
  for (const s of env.srcs) {
    if (n.t != null && s.alias !== n.t) continue;
    if (s.cols.includes(n.c)) return s;
  }
  return null;
}
const colOf = (n, env) => (n.k === 'col' ? findSrc(env, n)?.tbl?.colMap.get(n.c) ?? null : n.k === 'collate' ? colOf(n.a, env) : null);
const affOf = (n, env) => colOf(n, env)?.aff ?? null;
const collOf = (n, env) => (n.k === 'collate' ? n.nocase : n.k === 'col' ? (colOf(n, env)?.nocase ? true : undefined) : undefined);
function operands(na, va, nb, vb, env) {
  const aa = affOf(na, env), ab = affOf(nb, env);
  if (numericAff(aa) && !numericAff(ab)) vb = applyAff('num', vb);
  else if (numericAff(ab) && !numericAff(aa)) va = applyAff('num', va);
  else if (aa === 'text' && ab == null) vb = applyAff('text', vb);
  else if (ab === 'text' && aa == null) va = applyAff('text', va);
  return [va, vb, collOf(na, env) ?? collOf(nb, env) ?? false];
}
function ev(n, env) {
  switch (n.k) {
    case 'lit': return n.v;
    case 'param': {
      if (n.name != null) {
        const o = env.named || {};
        for (const k of [n.name, ':' + n.name, '$' + n.name, '@' + n.name]) if (Object.prototype.hasOwnProperty.call(o, k)) return norm(o[k]);
        return null;
      }
      return n.i < env.params.length ? norm(env.params[n.i]) : null;
    }
    case 'col': {
      const s = findSrc(env, n);
      if (!s) {
        if (n.t == null && env.res?.has(n.c)) return ev(env.res.get(n.c), env);
        throw sqlErr(`no such column: ${n.t ? n.t + '.' : ''}${n.c}`);
      }
      const v = s.row ? s.row[n.c] : null; return v === undefined ? null : v;
    }
    case 'srccol': { const r = env.srcs[n.i].row; const v = r ? r[n.c] : null; return v === undefined ? null : v; }
    case 'and': { const a = truth(ev(n.a, env)); if (a === 0) return 0; const b = truth(ev(n.b, env)); if (b === 0) return 0; return a === null || b === null ? null : 1; }
    case 'or': { const a = truth(ev(n.a, env)); if (a === 1) return 1; const b = truth(ev(n.b, env)); if (b === 1) return 1; return a === null || b === null ? null : 0; }
    case 'not': { const a = truth(ev(n.a, env)); return a === null ? null : 1 - a; }
    case 'cmp': {
      const [a, b, nc] = operands(n.a, ev(n.a, env), n.b, ev(n.b, env), env);
      if (a == null || b == null) return null;
      const c = cmpVal(a, b, nc);
      return +(n.op === '=' ? c === 0 : n.op === '<>' ? c !== 0 : n.op === '<' ? c < 0 : n.op === '<=' ? c <= 0 : n.op === '>' ? c > 0 : c >= 0);
    }
    case 'is': {
      const [a, b, nc] = operands(n.a, ev(n.a, env), n.b, ev(n.b, env), env);
      const eq = a == null || b == null ? a == null && b == null : cmpVal(a, b, nc) === 0;
      return +(n.not ? !eq : eq);
    }
    case 'in': {
      const a0 = ev(n.a, env); if (a0 == null) return null;
      let sawNull = false;
      for (const x of n.list) {
        const [a, b, nc] = operands(n.a, a0, x, ev(x, env), env);
        if (b == null) { sawNull = true; continue; }
        if (cmpVal(a, b, nc) === 0) return n.not ? 0 : 1;
      }
      return sawNull ? null : n.not ? 1 : 0;
    }
    case 'like': {
      const a = ev(n.a, env), b = ev(n.b, env); if (a == null || b == null) return null;
      const re = new RegExp('^' + txt(b).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '[\\s\\S]*').replace(/_/g, '[\\s\\S]') + '$', 'i');
      return +(re.test(txt(a)) !== n.not);
    }
    case 'ar': {
      const a = num(ev(n.a, env)), b = num(ev(n.b, env)); if (a == null || b == null) return null;
      switch (n.op) {
        case '+': return a + b;
        case '-': return a - b;
        case '*': return a * b;
        case '/': return b === 0 ? null : Number.isInteger(a) && Number.isInteger(b) ? Math.trunc(a / b) : a / b;
        default: return b === 0 ? null : a % b;
      }
    }
    case 'neg': { const a = num(ev(n.a, env)); return a == null ? null : -a; }
    case 'cat': { const a = ev(n.a, env), b = ev(n.b, env); return a == null || b == null ? null : txt(a) + txt(b); }
    case 'collate': return ev(n.a, env);
    case 'case': {
      if (n.base) {
        const bv = ev(n.base, env);
        for (const [w, t] of n.whens) { const wv = ev(w, env); if (bv != null && wv != null && cmpVal(bv, wv, false) === 0) return ev(t, env); }
      } else for (const [w, t] of n.whens) if (truth(ev(w, env)) === 1) return ev(t, env);
      return n.els ? ev(n.els, env) : null;
    }
    case 'fn': {
      if (n.name === 'last_insert_rowid') return env.db.lastRowid;
      if (n.name === 'changes') return env.db.lastChanges;
      if (isAgg(n)) throw sqlErr(`misuse of aggregate function ${n.name}()`);
      const f = FN[n.name]; if (!f) throw sqlErr(`no such function: ${n.name}`);
      return f(n.args.map((a) => ev(a, env)));
    }
    default: throw sqlErr('unsupported expression');
  }
}

/* ---------- таблицы ---------- */
class Table {
  constructor(def) {
    this.name = def.table; this.cols = []; this.colMap = new Map(); this.uniques = []; this.checks = [];
    this.rows = new Map(); this.next = 1; this.alias = null;
    for (const c of def.cols) this.addCol(c);
    for (const k of def.cons) {
      if (k.pk) {
        const c = k.pk.length === 1 && this.colMap.get(k.pk[0]);
        if (c && c.type === 'INTEGER') this.alias = c.name; else this.uniques.push({ cols: k.pk, idx: new Map() });
      } else if (k.unique) this.uniques.push({ cols: k.unique, idx: new Map() });
      else if (k.check) this.checks.push(k.check);
      else if (k.fk) this.colMap.get(k.fk[0]).ref = k.ref;
    }
  }
  addCol(c) {
    const col = { ...c, aff: affinity(c.type) };
    this.cols.push(col); this.colMap.set(c.name, col);
    if (c.pk) { if (c.type === 'INTEGER') this.alias = c.name; else this.uniques.push({ cols: [c.name], idx: new Map() }); }
    if (c.unique) this.uniques.push({ cols: [c.name], idx: new Map() });
    if (c.check) this.checks.push(c.check);
    return col;
  }
  names() { return this.cols.map((c) => c.name); }
  key(u, row) {
    const vals = [];
    for (const c of u.cols) {
      const v = row[c]; if (v == null) return null;
      vals.push(this.colMap.get(c).nocase && typeof v === 'string' ? asciiLower(v) : v);
    }
    return JSON.stringify(vals);
  }
  index(rowid, row) { for (const u of this.uniques) { const k = this.key(u, row); if (k != null) u.idx.set(k, rowid); } if (rowid >= this.next) this.next = rowid + 1; }
  unindex(rowid, row) { for (const u of this.uniques) { const k = this.key(u, row); if (k != null && u.idx.get(k) === rowid) u.idx.delete(k); } }
  scan() { return [...this.rows].sort((a, b) => a[0] - b[0]); }
}

const objFrom = (cols, vals) => { const o = {}; cols.forEach((c, i) => { o[c] = vals[i]; }); return o; };
const dedupe = (rows) => { const seen = new Set(); return rows.filter((r) => { const k = JSON.stringify(r); if (seen.has(k)) return false; seen.add(k); return true; }); };

class Engine {
  constructor() { this.tables = new Map(); this.ddl = []; this.log = []; this.inTx = false; this.fk = true; this.lastRowid = 0; this.lastChanges = 0; }
  table(name) { const t = this.tables.get(name); if (!t) throw sqlErr(`no such table: ${name}`); return t; }

  // изменения строк с журналом отката (откат оператора при ошибке и ROLLBACK)
  ins(t, rowid, row) { t.rows.set(rowid, row); t.index(rowid, row); this.log.push(['i', t, rowid]); }
  del(t, rowid) {
    const row = t.rows.get(rowid); t.unindex(rowid, row); t.rows.delete(rowid); this.log.push(['d', t, rowid, row]);
    if (rowid === t.next - 1) { let m = 0; for (const k of t.rows.keys()) if (k > m) m = k; t.next = m + 1; }
  }
  upd(t, rowid, row) { const old = t.rows.get(rowid); t.unindex(rowid, old); t.rows.set(rowid, row); t.index(rowid, row); this.log.push(['u', t, rowid, old]); }
  undo(mark) {
    while (this.log.length > mark) {
      const [op, t, rowid, row] = this.log.pop();
      if (op === 'i') { t.unindex(rowid, t.rows.get(rowid)); t.rows.delete(rowid); } else if (op === 'd') { t.rows.set(rowid, row); t.index(rowid, row); } else { t.unindex(rowid, t.rows.get(rowid)); t.rows.set(rowid, row); t.index(rowid, row); }
    }
  }

  rowEnv(t, row, env) { return { ...env, srcs: [{ alias: t.name, tbl: t, cols: t.names(), row }] }; }
  prepRow(t, row, env) {
    for (const c of t.cols) row[c.name] = applyAff(c.aff, row[c.name]);
    for (const c of t.cols) if (c.notnull && row[c.name] == null) throw sqlErr(`NOT NULL constraint failed: ${t.name}.${c.name}`);
    if (t.checks.length) {
      const e = this.rowEnv(t, row, env);
      for (const ck of t.checks) if (truth(ev(ck.e, e)) === 0) throw sqlErr(`CHECK constraint failed: ${ck.text}`);
    }
    if (this.fk) for (const c of t.cols) if (c.ref && row[c.name] != null && !this.parentHas(c.ref, row[c.name])) throw sqlErr('FOREIGN KEY constraint failed');
  }
  parentHas(ref, v) {
    const p = this.table(ref.table), col = ref.col || p.alias;
    if (col === p.alias) return p.rows.has(num(v));
    for (const r of p.rows.values()) if (r[col] != null && cmpVal(r[col], v, false) === 0) return true;
    return false;
  }
  conflict(t, row, self) {
    if (t.alias) { const id = row[t.alias]; if (id !== self && t.rows.has(id)) return { cols: [t.alias], rowid: id }; }
    for (const u of t.uniques) { const k = t.key(u, row); if (k == null) continue; const r = u.idx.get(k); if (r !== undefined && r !== self) return { cols: u.cols, rowid: r }; }
    return null;
  }
  uniqueErr(t, cols) { return sqlErr(`UNIQUE constraint failed: ${cols.map((c) => `${t.name}.${c}`).join(', ')}`); }
  updateRow(t, rowid, old, set, env) {
    const row = { ...old };
    for (const [c, e] of set) { if (!t.colMap.has(c)) throw sqlErr(`no such column: ${c}`); row[c] = ev(e, env); }
    if (t.alias && applyAff('int', row[t.alias]) !== rowid) throw sqlErr('changing a row id is not supported');
    this.prepRow(t, row, env);
    const cf = this.conflict(t, row, rowid); if (cf) throw this.uniqueErr(t, cf.cols);
    this.upd(t, rowid, row);
  }
  deleteRow(t, rowid) {
    if (!t.rows.has(rowid)) return;
    const row = t.rows.get(rowid);
    this.del(t, rowid);
    for (const ct of this.tables.values()) for (const c of ct.cols) {
      if (!c.ref || c.ref.table !== t.name || !this.fk) continue;
      const pcol = c.ref.col || t.alias, pv = pcol === t.alias ? rowid : row[pcol];
      for (const [crid, crow] of ct.scan()) {
        if (crow[c.name] == null || cmpVal(crow[c.name], pv, false) !== 0) continue;
        if (c.ref.onDelete === 'CASCADE') this.deleteRow(ct, crid);
        else if (c.ref.onDelete === 'SET NULL') this.upd(ct, crid, { ...crow, [c.name]: null });
        else throw sqlErr('FOREIGN KEY constraint failed');
      }
    }
  }

  insert(st, env) {
    const t = this.table(st.table), cols = st.cols ?? t.names();
    for (const c of cols) if (!t.colMap.has(c)) throw sqlErr(`table ${t.name} has no column named ${c}`);
    let data;
    if (st.rows) data = st.rows.map((r) => { if (r.length !== cols.length) throw sqlErr(`${r.length} values for ${cols.length} columns`); return r.map((e) => ev(e, env)); });
    else { const r = this.select(st.sel, env); if (r.cols.length !== cols.length) throw sqlErr(`table ${t.name} has ${cols.length} columns but ${r.cols.length} values were supplied`); data = r.rows; }
    let changes = 0;
    for (const vals of data) {
      const row = {};
      for (const c of t.cols) { const i = cols.indexOf(c.name); row[c.name] = i >= 0 ? norm(vals[i]) : c.dflt ? ev(c.dflt, { ...env, srcs: [] }) : null; }
      let rowid = t.next;
      if (t.alias) {
        const v = applyAff('int', row[t.alias]);
        if (v == null) row[t.alias] = t.next; else if (!Number.isInteger(v)) throw sqlErr('datatype mismatch'); else { row[t.alias] = v; rowid = v; }
      }
      try { this.prepRow(t, row, env); } catch (e) { if (st.or === 'IGNORE' && !/FOREIGN KEY/.test(e.message)) continue; throw e; }
      const cf = this.conflict(t, row, undefined);
      if (cf) {
        const tg = st.up?.target;
        if (st.up && (!tg || (tg.length === cf.cols.length && tg.every((c) => cf.cols.includes(c))))) {
          if (st.up.nothing) continue;
          const old = t.rows.get(cf.rowid);
          const uenv = { ...env, srcs: [{ alias: t.name, tbl: t, cols: t.names(), row: old }, { alias: 'excluded', tbl: t, cols: t.names(), row }] };
          if (st.up.where && truth(ev(st.up.where, uenv)) !== 1) continue;
          this.updateRow(t, cf.rowid, old, st.up.set, uenv); changes++; continue;
        }
        if (st.or === 'IGNORE') continue;
        throw this.uniqueErr(t, cf.cols);
      }
      this.ins(t, rowid, row); this.lastRowid = rowid; changes++;
    }
    return changes;
  }
  matching(t, where, env) {
    const src = { alias: t.name, tbl: t, cols: t.names(), row: null }, e = { ...env, srcs: [src] }, ids = [];
    for (const [rowid, row] of t.scan()) { src.row = row; if (!where || truth(ev(where, e)) === 1) ids.push(rowid); }
    return { ids, src, e };
  }
  update(st, env) {
    const t = this.table(st.table), { ids, src, e } = this.matching(t, st.where, env);
    for (const rowid of ids) { const old = t.rows.get(rowid); src.row = old; this.updateRow(t, rowid, old, st.set, e); }
    return ids.length;
  }
  remove(st, env) {
    const t = this.table(st.table), { ids } = this.matching(t, st.where, env);
    let n = 0; for (const rowid of ids) if (t.rows.has(rowid)) { this.deleteRow(t, rowid); n++; }
    return n;
  }

  select(sel, env) {
    if (sel.cores.length === 1) {
      const r = this.core(sel.cores[0], env, sel.order);
      return this.limit(r, sel, env);
    }
    let res = this.core(sel.cores[0], env, null);
    sel.ops.forEach((op, i) => {
      const r = this.core(sel.cores[i + 1], env, null);
      if (r.cols.length !== res.cols.length) throw sqlErr('SELECTs to the left and right of UNION do not have the same number of result columns');
      res.rows = res.rows.concat(r.rows); if (op === 'union') res.rows = dedupe(res.rows);
    });
    if (sel.order) {
      const src = { alias: '', tbl: null, cols: res.cols, row: null }, e = { ...env, srcs: [src] };
      const keyed = res.rows.map((r) => { src.row = objFrom(res.cols, r); return { r, k: sel.order.map((o) => (o.e.k === 'lit' && typeof o.e.v === 'number' ? r[o.e.v - 1] : ev(o.e, e))) }; });
      keyed.sort((x, y) => { for (let j = 0; j < sel.order.length; j++) { const c = cmpVal(x.k[j], y.k[j], sel.order[j].e.k === 'collate' && sel.order[j].e.nocase); if (c) return sel.order[j].desc ? -c : c; } return 0; });
      res.rows = keyed.map((x) => x.r);
    }
    return this.limit(res, sel, env);
  }
  limit(res, sel, env) {
    if (sel.limit == null) return res;
    const e = { ...env, srcs: [] }, lim = num(ev(sel.limit, e)), off = sel.offset ? num(ev(sel.offset, e)) : 0;
    res.rows = res.rows.slice(off, lim < 0 ? undefined : off + lim);
    return res;
  }
  core(core, env, order) {
    const srcs = core.from.map((f) => {
      if (f.sel) { const r = this.select(f.sel, env); return { alias: f.alias, tbl: null, cols: r.cols, data: r.rows.map((v) => objFrom(r.cols, v)), on: f.on, left: f.left }; }
      const t = this.table(f.table); return { alias: f.alias, tbl: t, cols: t.names(), data: t.scan().map((x) => x[1]), on: f.on, left: f.left };
    });
    const e = { ...env, srcs: srcs.map((s) => ({ alias: s.alias, tbl: s.tbl, cols: s.cols, row: null })) };
    let out = [];
    const loop = (i) => {
      if (i === srcs.length) { if (!core.where || truth(ev(core.where, e)) === 1) out.push(e.srcs.map((s) => s.row)); return; }
      let hit = false;
      for (const r of srcs[i].data) { e.srcs[i].row = r; if (srcs[i].on && truth(ev(srcs[i].on, e)) !== 1) continue; hit = true; loop(i + 1); }
      if (!hit && srcs[i].left) { e.srcs[i].row = null; loop(i + 1); }
      e.srcs[i].row = null;
    };
    loop(0);
    const set = (snap) => snap.forEach((r, i) => { e.srcs[i].row = r; });

    const names = [], exprs = [];
    for (const c of core.cols) {
      if (c.star) {
        let any = false;
        srcs.forEach((s, i) => { if (c.t && s.alias !== c.t) return; any = true; s.cols.forEach((cn) => { names.push(cn); exprs.push({ k: 'srccol', i, c: cn }); }); });
        if (!any) throw sqlErr(c.t ? `no such table: ${c.t}` : 'no tables specified');
      } else { names.push(c.name); exprs.push(c.e); }
    }
    let rows;
    if (exprs.some(isAgg)) {
      rows = [exprs.map((x) => {
        if (!isAgg(x)) { if (!out.length) return null; set(out[out.length - 1]); return ev(x, e); }
        if (x.star) return out.length;
        const vals = out.map((s) => { set(s); return ev(x.args[0], e); }).filter((v) => v != null);
        if (x.name === 'count') return vals.length;
        if (x.name === 'max') return vals.length ? vals.reduce((m, v) => (cmpVal(v, m) > 0 ? v : m)) : null;
        if (x.name === 'min') return vals.length ? vals.reduce((m, v) => (cmpVal(v, m) < 0 ? v : m)) : null;
        const sum = vals.reduce((a, v) => a + num(v), 0);
        if (x.name === 'avg') return vals.length ? sum / vals.length : null;
        return x.name === 'sum' && !vals.length ? null : sum;
      })];
    } else {
      if (order) {
        e.res = new Map(core.cols.filter((c) => !c.star).map((c) => [c.name, c.e]));
        const keyed = out.map((s) => { set(s); return { s, k: order.map((o) => (o.e.k === 'lit' && typeof o.e.v === 'number' ? ev(exprs[o.e.v - 1], e) : ev(o.e, e))) }; });
        const nc = order.map((o) => collOf(o.e, e) ?? false);
        keyed.sort((x, y) => { for (let j = 0; j < order.length; j++) { const c = cmpVal(x.k[j], y.k[j], nc[j]); if (c) return order[j].desc ? -c : c; } return 0; });
        out = keyed.map((x) => x.s);
        delete e.res;
      }
      rows = out.map((s) => { set(s); return exprs.map((x) => ev(x, e)); });
    }
    if (core.distinct) rows = dedupe(rows);
    return { cols: names, rows };
  }

  exec1(st, env) {
    switch (st.k) {
      case 'select': return this.select(st, env);
      case 'insert': return { changes: this.insert(st, env) };
      case 'update': return { changes: this.update(st, env) };
      case 'delete': return { changes: this.remove(st, env) };
      case 'create':
        if (this.tables.has(st.table)) { if (st.ine) return { changes: 0 }; throw sqlErr(`table ${st.table} already exists`); }
        this.tables.set(st.table, new Table(st)); this.ddl.push(st.text); return { changes: 0 };
      case 'index': {
        if (st.unique) {
          const t = this.table(st.table), u = { cols: st.cols, idx: new Map() };
          for (const [rowid, row] of t.rows) { const k = t.key(u, row); if (k == null) continue; if (u.idx.has(k)) throw this.uniqueErr(t, st.cols); u.idx.set(k, rowid); }
          t.uniques.push(u);
        }
        this.ddl.push(st.text); return { changes: 0 };
      }
      case 'alter': {
        const t = this.table(st.table);
        if (t.colMap.has(st.col.name)) throw sqlErr(`duplicate column name: ${st.col.name}`);
        if (st.col.notnull && !st.col.dflt) throw sqlErr('Cannot add a NOT NULL column with default value NULL');
        const col = t.addCol(st.col);
        for (const row of t.rows.values()) row[col.name] = col.dflt ? applyAff(col.aff, ev(col.dflt, { ...env, srcs: [] })) : null;
        this.ddl.push(st.text); return { changes: 0 };
      }
      case 'pragma':
        if (st.name === 'table_info') {
          const t = this.tables.get(st.arg); if (!t) return { cols: [], rows: [] };
          return { cols: ['cid', 'name', 'type', 'notnull', 'dflt_value', 'pk'], rows: t.cols.map((c, i) => [i, c.name, c.type, c.notnull ? 1 : 0, null, c.pk ? 1 : 0]) };
        }
        if (st.name === 'foreign_keys' && st.arg != null) this.fk = ['1', 'ON', 'TRUE', 'YES'].includes(String(st.arg).toUpperCase());
        return { cols: [], rows: [] };
      case 'begin': if (this.inTx) throw sqlErr('cannot start a transaction within a transaction'); this.inTx = true; return { changes: 0 };
      case 'commit': if (!this.inTx) throw sqlErr('cannot commit - no transaction is active'); this.inTx = false; this.log.length = 0; return { changes: 0 };
      case 'rollback': if (!this.inTx) throw sqlErr('cannot rollback - no transaction is active'); this.undo(0); this.inTx = false; return { changes: 0 };
      default: throw sqlErr('unsupported statement');
    }
  }
  run(st, args) {
    const named = args.length === 1 && args[0] && typeof args[0] === 'object' && !Array.isArray(args[0]) && !(args[0] instanceof Uint8Array) ? args[0] : null;
    const env = { srcs: [], params: named ? [] : args, named, db: this };
    const mark = this.log.length;
    try {
      const r = this.exec1(st, env);
      if (r.changes !== undefined) this.lastChanges = r.changes;
      if (!this.inTx) this.log.length = 0;
      return r;
    } catch (e) { this.undo(mark); if (!this.inTx) this.log.length = 0; throw e; }
  }
}

class StatementSync {
  #db; #st;
  constructor(db, sql) {
    const sts = new Parser(sql).statements();
    if (!sts.length) throw sqlErr('empty statement');
    this.#db = db; this.#st = sts[0]; this.sourceSQL = sql;
  }
  all(...a) { const r = this.#db.run(this.#st, a); return r.rows ? r.rows.map((v) => objFrom(r.cols, v)) : []; }
  get(...a) { return this.all(...a)[0]; }
  run(...a) { const r = this.#db.run(this.#st, a); return { changes: r.rows ? 0 : r.changes, lastInsertRowid: this.#db.lastRowid }; }
  iterate(...a) { return this.all(...a)[Symbol.iterator](); }
}

export class DatabaseSync {
  #e = new Engine();
  constructor() {
    const saved = globalThis.KOMPAS_DB_BYTES;
    if (saved && saved.length) this.#load(JSON.parse(new TextDecoder().decode(saved)));
  }
  #load(data) {
    for (const text of data.ddl) for (const st of new Parser(text).statements()) this.#e.run(st, []);
    for (const [name, rows] of Object.entries(data.tables)) {
      const t = this.#e.tables.get(name); if (!t) continue;
      for (const [rowid, row] of rows) { t.rows.set(rowid, row); t.index(rowid, row); }
    }
    this.#e.lastRowid = data.last || 0;
  }
  exec(sql) { for (const st of new Parser(sql).statements()) this.#e.run(st, []); }
  prepare(sql) { return new StatementSync(this.#e, sql); }
  get isOpen() { return true; }
  get isTransaction() { return this.#e.inTx; }
  close() {}
  // Снимок базы для сохранения в браузере (JSON в байтах).
  export() {
    const tables = {}; for (const [n, t] of this.#e.tables) tables[n] = t.scan();
    return new TextEncoder().encode(JSON.stringify({ v: 1, ddl: this.#e.ddl, tables, last: this.#e.lastRowid }));
  }
}
export { StatementSync };
export default { DatabaseSync, StatementSync };
