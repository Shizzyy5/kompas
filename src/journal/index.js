// Адаптер электронного журнала.
//
// Любой источник (Excel-выгрузка, API Kundelik/BilimClass/Mektep и т. п.) приводит свои данные
// к одному «снимку» и отдаёт его applySnapshot. Всё, что зависит от конкретного журнала,
// живёт только внутри его адаптера; остальной Компас о журнале ничего не знает.
//
// Снимок:
// {
//   teachers:      [{ full_name, position?, dept?, subjects?, room?, consult_hours?, ext_id? }],
//   classes:       [{ name: '7А', shift?: 1|2, homeroom?: 'ФИО', ext_id? }],
//   lessons:       [{ class: '7А', day: 0..5, num: 1..10, subject, teacher?: 'ФИО', room? }],
//   substitutions: [{ date: 'ГГГГ-ММ-ДД', class, num, subject?, teacher?, room?, cancelled?, note? }]
// }
// Отсутствующий раздел (undefined) не трогается; пустой массив очищает соответствующие данные.
//
// Чтобы подключить журнал с API: создать journal/<имя>.js с функцией fetchSnapshot(config) → снимок,
// зарегистрировать в ADAPTERS и вызывать по расписанию (см. README, раздел «Электронный журнал»).
import { parseWorkbook } from './excel.js';

export const ADAPTERS = {
  excel: { title: 'Excel-выгрузка', fromBuffer: parseWorkbook },
};

const LAT = { A: 'А', B: 'Б', V: 'В', G: 'Г', D: 'Д', E: 'Е' };
export function parseClassName(s) {
  const m = String(s ?? '').trim().toUpperCase().replace(/\s|-/g, '').match(/^(\d{1,2})(\p{L})$/u);
  if (!m) return null;
  const grade = Number(m[1]);
  if (grade > 12) return null;
  return { grade, letter: LAT[m[2]] || m[2] };
}

const DAYS = { 'пн': 0, 'понедельник': 0, 'вт': 1, 'вторник': 1, 'ср': 2, 'среда': 2, 'чт': 3, 'четверг': 3, 'пт': 4, 'пятница': 4, 'сб': 5, 'суббота': 5,
  'дс': 0, 'дүйсенбі': 0, 'сс': 1, 'сейсенбі': 1, 'ср.': 2, 'сәрсенбі': 2, 'бс': 3, 'бейсенбі': 3, 'жм': 4, 'жұма': 4, 'сн': 5, 'сенбі': 5 };
export function parseDay(v) {
  if (typeof v === 'number' && v >= 1 && v <= 6) return v - 1;
  const s = String(v ?? '').trim().toLowerCase();
  if (/^[1-6]$/.test(s)) return Number(s) - 1;
  return DAYS[s] ?? DAYS[s.replace(/\.$/, '')] ?? null;
}

const normName = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').replace(/ё/g, 'е').replace(/Ё/g, 'Е').toLowerCase();

// Проверяет снимок и (если dryRun = false) применяет его в одной транзакции.
// Учителя и классы обновляются по ФИО / названию — id сохраняются, ссылки на них не ломаются.
export function applySnapshot(db, snap, { dryRun = true } = {}) {
  const errors = [], warnings = [];
  const err = (where, msg) => { if (errors.length < 200) errors.push(`${where}: ${msg}`); };
  const res = { teachers: 0, classes: 0, lessons: 0, substitutions: 0 };

  const teacherNames = new Map(db.all('SELECT id, full_name FROM teachers').map((t) => [normName(t.full_name), t.id]));
  const snapTeachers = new Map();
  (snap.teachers || []).forEach((t, i) => {
    const n = normName(t.full_name);
    if (!n) return err(`Учителя, строка ${t._row ?? i + 2}`, 'нет ФИО');
    if (n.length > 120) return err(`Учителя, строка ${t._row ?? i + 2}`, 'ФИО длиннее 120 символов');
    if (snapTeachers.has(n)) return err(`Учителя, строка ${t._row ?? i + 2}`, `ФИО «${t.full_name}» повторяется`);
    snapTeachers.set(n, t);
  });
  const teacherKnown = (name) => !name || snapTeachers.has(normName(name)) || teacherNames.has(normName(name));

  const snapClasses = new Map();
  (snap.classes || []).forEach((c, i) => {
    const where = `Классы, строка ${c._row ?? i + 2}`;
    const p = parseClassName(c.name);
    if (!p) return err(where, `не понял класс «${c.name}» (пример: 7А)`);
    const key = p.grade + p.letter;
    if (snapClasses.has(key)) return err(where, `класс ${key} повторяется`);
    const shift = c.shift == null || c.shift === '' ? 1 : Number(c.shift);
    if (shift !== 1 && shift !== 2) return err(where, 'смена должна быть 1 или 2');
    if (c.homeroom && !teacherKnown(c.homeroom)) warnings.push(`${where}: классный руководитель «${c.homeroom}» не найден среди учителей`);
    snapClasses.set(key, { ...p, shift, homeroom: c.homeroom, ext_id: c.ext_id });
  });
  const existingClasses = new Map(db.all('SELECT id, grade, letter FROM classes').map((c) => [c.grade + c.letter, c.id]));
  const classKnown = (k) => snapClasses.has(k) || existingClasses.has(k);

  const lessonKeys = new Set();
  const lessons = [];
  (snap.lessons || []).forEach((l, i) => {
    const where = `Расписание, строка ${l._row ?? i + 2}`;
    const p = parseClassName(l.class);
    if (!p) return err(where, `не понял класс «${l.class}»`);
    const key = p.grade + p.letter;
    if (!classKnown(key)) return err(where, `класса ${key} нет ни в листе «Классы», ни в базе`);
    const day = parseDay(l.day);
    if (day === null) return err(where, `не понял день «${l.day}» (Пн…Сб)`);
    const num = Number(l.num);
    if (!Number.isInteger(num) || num < 1 || num > 10) return err(where, 'номер урока — от 1 до 10');
    const subject = String(l.subject ?? '').trim();
    if (!subject) return err(where, 'нет предмета');
    if (subject.length > 80) return err(where, 'предмет длиннее 80 символов');
    const k = `${key}|${day}|${num}`;
    if (lessonKeys.has(k)) return err(where, `у ${key} уже есть ${num} урок в этот день`);
    lessonKeys.add(k);
    if (l.teacher && !teacherKnown(l.teacher)) warnings.push(`${where}: учитель «${l.teacher}» не найден — урок будет без учителя`);
    lessons.push({ key, day, num, subject, teacher: l.teacher, room: String(l.room ?? '').trim().slice(0, 40) });
  });

  const subs = [];
  (snap.substitutions || []).forEach((s, i) => {
    const where = `Замены, строка ${s._row ?? i + 2}`;
    const p = parseClassName(s.class);
    if (!p || !classKnown(p.grade + p.letter)) return err(where, `неизвестный класс «${s.class}»`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(s.date))) return err(where, 'дата в формате ГГГГ-ММ-ДД');
    const num = Number(s.num);
    if (!Number.isInteger(num) || num < 1 || num > 10) return err(where, 'номер урока — от 1 до 10');
    if (s.teacher && !teacherKnown(s.teacher)) warnings.push(`${where}: учитель «${s.teacher}» не найден`);
    subs.push({ key: p.grade + p.letter, date: s.date, num, subject: String(s.subject ?? '').trim().slice(0, 80), teacher: s.teacher, room: String(s.room ?? '').trim().slice(0, 40), cancelled: s.cancelled ? 1 : 0, note: String(s.note ?? '').trim().slice(0, 160) });
  });

  res.teachers = snapTeachers.size; res.classes = snapClasses.size; res.lessons = lessons.length; res.substitutions = subs.length;
  if (dryRun || errors.length) return { ok: errors.length === 0, applied: false, counts: res, errors, warnings: warnings.slice(0, 200) };

  db.tx(() => {
    for (const [n, t] of snapTeachers) {
      const vals = [String(t.full_name).trim().replace(/\s+/g, ' '), str(t.position, 160), str(t.dept, 80), str(t.subjects, 200), str(t.room, 40), str(t.consult_hours, 120), t.ext_id ?? null];
      const id = teacherNames.get(n);
      if (id) db.run('UPDATE teachers SET full_name=?, position=?, dept=?, subjects=?, room=?, consult_hours=?, ext_id=? WHERE id=?', ...vals, id);
      else teacherNames.set(n, Number(db.run('INSERT INTO teachers(full_name, position, dept, subjects, room, consult_hours, ext_id) VALUES (?,?,?,?,?,?,?)', ...vals).lastInsertRowid));
    }
    const tId = (name) => (name ? teacherNames.get(normName(name)) ?? null : null);
    for (const [key, c] of snapClasses) {
      const id = existingClasses.get(key);
      if (id) db.run('UPDATE classes SET shift=?, homeroom_teacher_id=?, ext_id=? WHERE id=?', c.shift, tId(c.homeroom), c.ext_id ?? null, id);
      else existingClasses.set(key, Number(db.run('INSERT INTO classes(grade, letter, shift, homeroom_teacher_id, ext_id) VALUES (?,?,?,?,?)', c.grade, c.letter, c.shift, tId(c.homeroom), c.ext_id ?? null).lastInsertRowid));
    }
    if (snap.lessons) {
      // Расписание заменяется целиком для классов, которые есть в снимке.
      for (const key of new Set(lessons.map((l) => l.key))) db.run('DELETE FROM lessons WHERE class_id = ?', existingClasses.get(key));
      for (const l of lessons) db.run('INSERT INTO lessons VALUES (?,?,?,?,?,?)', existingClasses.get(l.key), l.day, l.num, l.subject, tId(l.teacher), l.room);
    }
    for (const s of subs) {
      db.run(`INSERT INTO substitutions(date, class_id, num, subject, teacher_id, room, cancelled, note) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(date, class_id, num) DO UPDATE SET subject=excluded.subject, teacher_id=excluded.teacher_id, room=excluded.room, cancelled=excluded.cancelled, note=excluded.note`,
      s.date, existingClasses.get(s.key), s.num, s.subject, tId(s.teacher), s.room, s.cancelled, s.note);
    }
  });
  return { ok: true, applied: true, counts: res, errors, warnings: warnings.slice(0, 200) };
}

const str = (v, max) => String(v ?? '').trim().slice(0, max);
