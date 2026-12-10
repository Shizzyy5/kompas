// Пакет данных для панели: всё, что нужно экрану, одним ответом. Панель кэширует его и работает офлайн.
// Персональных данных учеников здесь нет: только расписание, сотрудники (ФИО, должность, кабинет), контент.
import { addDays, isoDate } from './util.js';

export function buildBundle(db, panel) {
  const now = new Date();
  const today = isoDate(now);
  const horizon = isoDate(addDays(now, 14));

  const bells = { 1: { normal: [], short: [] }, 2: { normal: [], short: [] } };
  for (const b of db.all('SELECT * FROM bells ORDER BY shift, kind, num')) bells[b.shift][b.kind].push([b.start, b.end]);

  const dayTypes = Object.fromEntries(db.all('SELECT date, kind, note FROM day_types WHERE date BETWEEN ? AND ?', today, horizon)
    .map((r) => [r.date, { kind: r.kind, note: r.note || '' }]));

  const teachers = db.all('SELECT id, full_name, position, dept, subjects, room, consult_hours FROM teachers ORDER BY full_name COLLATE NOCASE');
  const classes = db.all('SELECT id, grade, letter, shift, homeroom_teacher_id FROM classes ORDER BY grade, letter');
  const rooms = db.all('SELECT code, floor, label, purpose, kind, x, y, w, h FROM rooms ORDER BY floor, x');
  // Этажи: подпись, картинка плана, высота плана (ширина — 1000), коридоры для маршрутов.
  const floors = db.all('SELECT num, name, plan, h, paths FROM floors ORDER BY num').map((f) => ({ ...f, paths: JSON.parse(f.paths) }));

  // Уроки компактно: [class_id, day, num, subject, teacher_id, room]
  const lessons = db.all('SELECT class_id, day, num, subject, teacher_id, room FROM lessons ORDER BY class_id, day, num')
    .map((l) => [l.class_id, l.day, l.num, l.subject, l.teacher_id, l.room]);

  const subs = db.all('SELECT date, class_id, num, subject, teacher_id, room, cancelled, note FROM substitutions WHERE date BETWEEN ? AND ?', today, horizon);

  const news = db.all(`SELECT id, category, title, body, event_date FROM news
    WHERE (show_from IS NULL OR show_from <= ?) AND (show_until IS NULL OR show_until >= ?)
    ORDER BY COALESCE(event_date, '9999'), id LIMIT 60`, today, today);

  const menus = Object.fromEntries(db.all('SELECT date, data FROM menus WHERE date BETWEEN ? AND ?', today, horizon)
    .map((r) => [r.date, JSON.parse(r.data)]));

  const alert = db.setting('alert', { active: false });

  return {
    version: db.version(),
    generatedAt: now.toISOString(),
    school: { ru: db.setting('school_name_ru', ''), kz: db.setting('school_name_kz', '') },
    // Часовой пояс школы: панель показывает время по нему, даже если на устройстве пояс настроен неверно.
    settings: { idleSeconds: db.setting('idle_seconds', 60), mapScale: db.setting('map_scale', 12), timeZone: process.env.TZ || 'Asia/Almaty' },
    panel: { name: panel.name, floor: panel.floor, x: panel.x, y: panel.y ?? 200 },
    bells, dayTypes, teachers, classes, rooms, floors, lessons, subs, news, menus,
    foodSchedule: db.setting('food_schedule', []),
    info: db.setting('school_info', null),
    alert: alert.active ? alert : { active: false },
  };
}
