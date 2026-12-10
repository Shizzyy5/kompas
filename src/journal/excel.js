// Excel-адаптер: читает выгрузку (листы «Учителя», «Классы», «Расписание», «Замены») в снимок
// и выгружает текущие данные в тот же формат — этот файл и есть шаблон для заполнения.
import ExcelJS from 'exceljs';

export const SHEETS = {
  teachers: { name: 'Учителя', cols: [['full_name', 'ФИО'], ['position', 'Должность'], ['dept', 'Отдел'], ['subjects', 'Предметы'], ['room', 'Кабинет'], ['consult_hours', 'Консультации']] },
  classes: { name: 'Классы', cols: [['name', 'Класс'], ['shift', 'Смена'], ['homeroom', 'Классный руководитель']] },
  lessons: { name: 'Расписание', cols: [['class', 'Класс'], ['day', 'День'], ['num', 'Урок'], ['subject', 'Предмет'], ['teacher', 'Учитель'], ['room', 'Кабинет']] },
  substitutions: { name: 'Замены', cols: [['date', 'Дата'], ['class', 'Класс'], ['num', 'Урок'], ['subject', 'Предмет'], ['teacher', 'Учитель'], ['room', 'Кабинет'], ['cancelled', 'Отменён'], ['note', 'Примечание']] },
};

const cellValue = (v) => {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'object') {
    if ('result' in v) return cellValue(v.result);
    if ('richText' in v) return v.richText.map((r) => r.text).join('');
    if ('text' in v) return String(v.text);
    return '';
  }
  return v;
};
const norm = (s) => String(s).trim().toLowerCase().replace(/ё/g, 'е');

export async function parseWorkbook(buffer) {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buffer); } catch { throw Object.assign(new Error('Файл не похож на Excel (.xlsx)'), { status: 400 }); }
  const snap = {};
  for (const [key, def] of Object.entries(SHEETS)) {
    const ws = wb.worksheets.find((w) => norm(w.name) === norm(def.name));
    if (!ws) continue;
    const header = {};
    ws.getRow(1).eachCell((c, i) => { header[norm(cellValue(c.value))] = i; });
    const missing = def.cols.filter(([, title]) => !header[norm(title)]).map(([, t]) => t);
    const required = { teachers: ['ФИО'], classes: ['Класс'], lessons: ['Класс', 'День', 'Урок', 'Предмет'], substitutions: ['Дата', 'Класс', 'Урок'] }[key];
    const lack = required.filter((t) => missing.includes(t));
    if (lack.length) throw Object.assign(new Error(`Лист «${def.name}»: нет столбцов ${lack.join(', ')}`), { status: 400 });
    const rows = [];
    for (let r = 2; r <= ws.rowCount && r <= 20001; r++) {
      const row = ws.getRow(r);
      const o = { _row: r }; let any = false;
      for (const [field, title] of def.cols) {
        const i = header[norm(title)];
        if (!i) continue;
        let v = cellValue(row.getCell(i).value);
        if (typeof v === 'string') v = v.trim();
        if (v !== '') any = true;
        o[field] = v;
      }
      if (any) rows.push(o);
    }
    if (key === 'substitutions') rows.forEach((s) => { s.cancelled = ['да', 'yes', '1', 'true', '+'].includes(norm(s.cancelled ?? '')); });
    snap[key] = rows;
  }
  if (!Object.keys(snap).length) throw Object.assign(new Error('В файле нет ни одного листа: Учителя, Классы, Расписание, Замены'), { status: 400 });
  return snap;
}

const DAY = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
export async function exportWorkbook(db) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Компас';
  const tName = new Map(db.all('SELECT id, full_name FROM teachers').map((t) => [t.id, t.full_name]));
  const cName = new Map(db.all('SELECT id, grade, letter FROM classes').map((c) => [c.id, c.grade + c.letter]));
  const data = {
    teachers: db.all('SELECT * FROM teachers ORDER BY full_name'),
    classes: db.all('SELECT * FROM classes ORDER BY grade, letter').map((c) => ({ name: c.grade + c.letter, shift: c.shift, homeroom: tName.get(c.homeroom_teacher_id) || '' })),
    lessons: db.all('SELECT * FROM lessons ORDER BY class_id, day, num').map((l) => ({ class: cName.get(l.class_id), day: DAY[l.day], num: l.num, subject: l.subject, teacher: tName.get(l.teacher_id) || '', room: l.room })),
    substitutions: db.all('SELECT * FROM substitutions ORDER BY date, class_id, num').map((s) => ({ ...s, class: cName.get(s.class_id), teacher: tName.get(s.teacher_id) || '', cancelled: s.cancelled ? 'да' : '' })),
  };
  for (const [key, def] of Object.entries(SHEETS)) {
    const ws = wb.addWorksheet(def.name, { views: [{ state: 'frozen', ySplit: 1 }] });
    ws.columns = def.cols.map(([k, title]) => ({ header: title, key: k, width: Math.max(10, title.length + 4, k === 'full_name' || k === 'teacher' || k === 'homeroom' ? 34 : k === 'position' || k === 'subjects' ? 40 : 12) }));
    ws.getRow(1).font = { bold: true };
    for (const r of data[key]) ws.addRow(r);
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}
