// Описание сущностей для общего CRUD админки: поля, проверка, права.
import { bad, DATE_RE } from './util.js';

const str = (max, required = false) => ({ type: 'str', max, required });
const int = (min, max, required = false) => ({ type: 'int', min, max, required });
const date = (required = false) => ({ type: 'date', required });
const oneOf = (values, required = true) => ({ type: 'enum', values, required });
const ref = (table) => ({ type: 'ref', table });

export const ENTITIES = {
  teachers: {
    perm: 'schedule', order: 'full_name COLLATE NOCASE',
    fields: { full_name: str(120, true), position: str(160), dept: str(80), subjects: str(200), room: str(40), consult_hours: str(120) },
  },
  classes: {
    perm: 'schedule', order: 'grade, letter',
    fields: { grade: int(0, 12, true), letter: str(4, true), shift: oneOf([1, 2]), homeroom_teacher_id: ref('teachers') },
  },
  rooms: {
    perm: 'schedule', order: 'floor, code',
    // Прямоугольник на плане этажа: ширина плана всегда 1000 единиц, высота — своя у каждого этажа (до 3000).
    fields: { code: str(40, true), floor: int(-2, 20, true), label: str(40), purpose: str(120), kind: oneOf(['room', 'big', 'stair', 'exit']), x: int(0, 1000, true), y: int(0, 3000, true), w: int(10, 1000, true), h: int(10, 3000, true) },
    check(v) { if (v.x + v.w > 1000) throw bad(`Помещение ${v.code || ''} выходит за правый край плана`); },
  },
  news: {
    perm: 'content', order: 'COALESCE(event_date, show_from, created_at) DESC',
    fields: { category: oneOf(['ev', 'edu', 'par', 'club']), title: str(140, true), body: str(600), event_date: date(), show_from: date(), show_until: date() },
    check(v) { if (v.show_from && v.show_until && v.show_from > v.show_until) throw bad('«Показывать с» позже, чем «Показывать до»'); },
  },
  substitutions: {
    perm: 'schedule', order: 'date DESC, class_id, num',
    fields: { date: date(true), class_id: { ...ref('classes'), required: true }, num: int(1, 10, true), subject: str(80), teacher_id: ref('teachers'), room: str(40), cancelled: oneOf([0, 1], false), note: str(160) },
  },
  panels: {
    perm: 'panels', order: 'name', // токен нужен в админке: из него собирается ссылка для панели
    fields: { name: str(80, true), floor: int(-2, 20, true), x: int(0, 1000, true), y: int(0, 3000) },
    check(v, partial) { if (v.y === null || (v.y === undefined && !partial)) { if (partial) delete v.y; else v.y = 200; } },
  },
  users: {
    perm: 'users', order: 'login', hidden: ['pass_hash', 'totp_secret', 'totp_last', 'backup_codes', 'fail_count', 'fail_at', 'locked_until'],
    fields: { login: { type: 'str', max: 40, required: true, re: /^[a-zA-Z0-9._-]{3,40}$/ }, name: str(80, true), role: oneOf(['admin', 'zavuch', 'editor']), disabled: oneOf([0, 1], false) },
  },
};

// Приводит и проверяет тело запроса. partial — для правки (можно прислать не все поля).
export function validate(db, name, body, partial = false) {
  const spec = ENTITIES[name];
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Ожидался объект');
  const out = {};
  for (const [k, f] of Object.entries(spec.fields)) {
    let v = body[k];
    if (v === undefined) { if (!partial && f.required) throw bad(`Не заполнено поле ${k}`, { field: k }); continue; }
    if (v === '' || v === null) {
      if (f.required) throw bad(`Не заполнено поле ${k}`, { field: k });
      out[k] = f.type === 'str' ? '' : null; continue;
    }
    switch (f.type) {
      case 'str':
        if (typeof v !== 'string' && typeof v !== 'number') throw bad(`Поле ${k}: ожидался текст`, { field: k });
        v = String(v).trim().replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
        if (v.length > f.max) throw bad(`Поле ${k}: не длиннее ${f.max} символов`, { field: k });
        if (f.re && !f.re.test(v)) throw bad(`Поле ${k}: недопустимые символы`, { field: k });
        if (f.required && !v) throw bad(`Не заполнено поле ${k}`, { field: k });
        break;
      case 'int':
        v = Number(v);
        if (!Number.isInteger(v) || v < f.min || v > f.max) throw bad(`Поле ${k}: целое от ${f.min} до ${f.max}`, { field: k });
        break;
      case 'date':
        if (typeof v !== 'string' || !DATE_RE.test(v)) throw bad(`Поле ${k}: дата в формате ГГГГ-ММ-ДД`, { field: k });
        break;
      case 'enum': {
        const hit = f.values.find((x) => String(x) === String(v));
        if (hit === undefined) throw bad(`Поле ${k}: недопустимое значение`, { field: k });
        v = hit; break;
      }
      case 'ref':
        v = Number(v);
        if (!Number.isInteger(v) || !db.get(`SELECT 1 AS x FROM ${f.table} WHERE id = ?`, v)) throw bad(`Поле ${k}: запись не найдена`, { field: k });
        break;
    }
    out[k] = v;
  }
  spec.check?.(out, partial);
  return out;
}

export const publicRow = (name, row) => {
  if (!row) return row;
  const r = { ...row };
  if (name === 'users') { r.twofa = !!r.totp_secret; r.locked = (r.locked_until || 0) > Date.now(); }
  for (const h of ENTITIES[name].hidden || []) delete r[h];
  return r;
};
