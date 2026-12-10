/* Компас — приложение панели.
   Данные приходят с сервера одним пакетом (/api/panel/bundle), кэшируются в localStorage
   и работают офлайн. Изменения и экстренный режим приходят по SSE (/api/panel/events). */
(() => {
'use strict';
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const scr = $('#scr'), ui = $('#ui');

/* ---------- связь с сервером ---------- */
const TOKEN_KEY = 'kompas_panel_token', CACHE_KEY = 'kompas_bundle';
const qs = new URLSearchParams(location.search);
let token = qs.get('t');
// exit=1 — запуск на компьютере (ярлык): показать кнопку окна. Ссылка для школьных панелей её не содержит.
if (qs.get('exit') === '1') localStorage.setItem('kompas_exit', '1'); else if (qs.get('exit') === '0') localStorage.removeItem('kompas_exit');
if (token) { localStorage.setItem(TOKEN_KEY, token); history.replaceState(null, '', location.pathname); }
else token = localStorage.getItem(TOKEN_KEY);

let D = null;               // пакет данных
let offset = 0;             // поправка часов: время сервера − время устройства
let lastSync = 0;           // когда последний раз получили данные с сервера
let online = false;
// «Настенное» время школы: Date, у которого getHours()/getDay() дают местное время школы
// (часовой пояс из настроек сервера), а не пояс устройства. Сам момент — по часам сервера.
let fmtTz = null, fmtTzName = '';
function wall(ms) {
  const tz = D && D.settings && D.settings.timeZone;
  if (!tz) return new Date(ms);
  if (fmtTzName !== tz) {
    try { fmtTz = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); } catch { fmtTz = null; }
    fmtTzName = tz;
  }
  if (!fmtTz) return new Date(ms);
  const p = Object.fromEntries(fmtTz.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return new Date(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
}
const now = () => wall(Date.now() + offset);

function fatal(title, text) { $('#fT').textContent = title; $('#fX').innerHTML = text; $('#fatal').hidden = false; }

async function api(path) {
  const t0 = Date.now();
  const r = await fetch(path, { headers: { 'X-Panel-Token': token }, cache: 'no-store' });
  if (r.status === 401) { const e = new Error('unregistered'); e.code = 401; throw e; }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  if (j.serverTime) offset = j.serverTime + (Date.now() - t0) / 2 - Date.now();
  return j;
}

async function loadBundle() {
  try {
    const b = await api('/api/panel/bundle');
    setOnline(true);
    localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), offset, bundle: b }));
    apply(b);
  } catch (e) {
    if (e.code === 401) {
      localStorage.removeItem(CACHE_KEY);
      return fatal('Панель не зарегистрирована', 'Попросите администратора открыть админку → «Панели», создать панель и открыть на этом экране её ссылку вида <code>/panel/?t=…</code>');
    }
    setOnline(false);
    if (!D) fatal('Нет связи с сервером', 'Проверьте сеть. Как только связь появится, экран загрузится сам.');
  }
}

function setOnline(v) { online = v; if (v) lastSync = Date.now(); renderUtil(); }

let es = null;
function connect() {
  if (!window.EventSource || es) return;
  es = new EventSource('/api/panel/events?t=' + encodeURIComponent(token));
  es.addEventListener('state', (ev) => {
    let s; try { s = JSON.parse(ev.data); } catch { return; }
    offset = s.serverTime - Date.now();
    setOnline(true);
    if (D && s.version !== D.version) loadBundle();
    showAlert(s.alert);
  });
  es.onerror = () => { setOnline(false); };
}
// Запасной канал, если SSE режет прокси: раз в минуту лёгкий ping.
setInterval(async () => {
  if (!token || !D) return;
  try { const s = await api('/api/panel/ping'); setOnline(true); if (s.version !== D.version) loadBundle(); showAlert(s.alert); }
  catch (e) { if (e.code === 401) loadBundle(); else setOnline(false); }
}, 60_000);

/* ---------- справочники ---------- */
const ICON = { eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3.2"/>', home: '<path d="M4 10.5L12 4l8 6.5V19a1 1 0 0 1-1 1h-4.5v-5h-5v5H5a1 1 0 0 1-1-1z"/>', cal: '<rect x="3.5" y="5" width="17" height="15.5" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>', bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20.5a2 2 0 0 0 4 0"/>', users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><circle cx="17" cy="9" r="2.5"/><path d="M16.5 14.5a5 5 0 0 1 5 5.5"/>', map: '<path d="M9 4.5L3.5 6.5v13L9 17.5l6 2 5.5-2v-13L15 6.5z"/><path d="M9 4.5v13M15 6.5v13"/>', news: '<path d="M4 10v4l3 1 2 5h2l-1-4 9 3V5L7 9H4z"/>', food: '<path d="M7 3v8M5 3v5a2 2 0 0 0 4 0V3M7 11v10M17 3c-2 0-3 3-3 7h3v11"/>', text: '<path d="M4 18L9 6l5 12M5.5 14h7M15 18l3-8 3 8M16 16h4"/>', globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>', pin: '<path d="M12 21s-7-6.5-7-12a7 7 0 0 1 14 0c0 5.5-7 12-7 12z"/><circle cx="12" cy="9" r="2.5"/>', search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>', x: '<path d="M6 6l12 12M18 6L6 18"/>', wifi: '<path d="M2 8.5a15 15 0 0 1 20 0M5 12a10 10 0 0 1 14 0M8.5 15.5a5 5 0 0 1 7 0"/><path d="M3 3l18 18"/>' };
const ic = (n) => `<svg viewBox="0 0 24 24" class="ic" aria-hidden="true">${ICON[n]}</svg>`;
Object.assign(ICON, { info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5v.01"/>', phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>', mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>', clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', user: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>' });
const NAV = [
  { v: 'home', i: 'home', ru: 'Главная', kz: 'Басты бет' }, { v: 'sched', i: 'cal', ru: 'Расписание', kz: 'Сабақтар' },
  { v: 'bells', i: 'bell', ru: 'Звонки', kz: 'Қоңыраулар' }, { v: 'staff', i: 'users', ru: 'Учителя', kz: 'Мұғалімдер' },
  { v: 'map', i: 'map', ru: 'Карта', kz: 'Карта' }, { v: 'news', i: 'news', ru: 'Объявления', kz: 'Хабарлама' },
  { v: 'food', i: 'food', ru: 'Столовая', kz: 'Асхана' }, { v: 'info', i: 'info', ru: 'О школе', kz: 'Мектеп туралы' }];
const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const DAYS_FULL = ['понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const CATS = { ev: 'События', edu: 'Учёба', par: 'Родителям', club: 'Кружки' };
const plural = (n, a, b, c) => { const m = n % 100, k = n % 10; return n + ' ' + (m > 10 && m < 20 ? c : k === 1 ? a : k >= 2 && k <= 4 ? b : c); };
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const toMin = (s) => { const [h, m] = String(s).split(':').map(Number); return h * 60 + m; };
const fmt = (m) => pad(Math.floor(m / 60) % 24) + ':' + pad(m % 60);
const fmtLeft = (s) => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + pad(m) : pad(m)) + ':' + pad(x); };
const shortName = (n) => { const a = String(n).split(' ').filter(Boolean); return a.length < 2 ? a.join(' ') : a[0] + ' ' + a[1][0] + '.' + (a[2] ? ' ' + a[2][0] + '.' : ''); };
const initials = (n) => { const a = String(n).split(' ').filter(Boolean); return ((a[1]?.[0] || '') + (a[0]?.[0] || '')).toUpperCase(); };
const hue = (id) => 205 + (id * 37) % 80;
const roomLabel = (r) => (/^\d/.test(r) ? 'Кабинет ' + r : r);

/* ---------- индексы по пакету ---------- */
let IX = {};
function index() {
  const t = new Map(D.teachers.map((x) => [x.id, x])), c = new Map(D.classes.map((x) => [x.id, x]));
  const les = new Map();
  for (const [cid, day, num, subject, tid, room] of D.lessons) {
    const k = cid + '|' + day; if (!les.has(k)) les.set(k, []);
    les.get(k).push({ num, subject, tid, room });
  }
  const subs = new Map();
  for (const s of D.subs) subs.set(`${s.date}|${s.class_id}|${s.num}`, s);
  const grades = [...new Set(D.classes.map((x) => x.grade))].sort((a, b) => a - b);
  const shifts = [...new Set(D.classes.map((x) => x.shift))].sort();
  const sat = D.lessons.some((l) => l[1] === 5);
  const floors = (D.floors && D.floors.length ? D.floors.map((f) => f.num) : [...new Set(D.rooms.map((r) => r.floor))].concat(D.panel.floor)).filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b);
  const homeroom = new Map(); D.classes.forEach((x) => { if (x.homeroom_teacher_id) { const a = homeroom.get(x.homeroom_teacher_id) || []; a.push(x.grade + x.letter); homeroom.set(x.homeroom_teacher_id, a); } });
  IX = { g: {}, t, c, les, subs, grades, shifts: shifts.length ? shifts : [1], sat, floors, homeroom };
}
const teacher = (id) => (id == null ? null : IX.t.get(id) || null);
const roomByCode = (code, floor) => D.rooms.find((r) => r.code === code && r.kind !== 'stair' && (floor == null || r.floor === floor)) || null;
const tByRoom = (code) => D.teachers.find((t) => t.room === code);
const purpose = (code) => { const r = roomByCode(code); if (r && r.purpose) return r.purpose; const t = tByRoom(code); return t ? (t.subjects || t.position) : 'Учебный кабинет'; };

/* ---------- время и звонки ---------- */
function dayInfo(d) {
  const dow = (d.getDay() + 6) % 7, key = iso(d), dt = D.dayTypes[key];
  if (dt && dt.kind === 'off') return { off: true, note: dt.note, dow, key };
  if (dow === 6 || (dow === 5 && !IX.sat)) return { off: true, note: '', dow, key };
  return { off: false, kind: dt ? dt.kind : 'normal', note: dt ? dt.note : '', dow, key };
}
const bellsFor = (shift, kind) => ((D.bells[shift] || {})[kind] || []).map(([a, b]) => [toMin(a), toMin(b)]);
// Какую смену показывать на главном: вторая — после окончания последнего урока первой.
function currentShift(sec, kind) {
  if (IX.shifts.length === 1) return IX.shifts[0];
  const b1 = bellsFor(1, kind);
  return b1.length && sec / 60 < b1[b1.length - 1][1] ? 1 : 2;
}
function status(sec, B) {
  const m = sec / 60;
  for (let i = 0; i < B.length; i++) {
    if (m < B[i][0]) { const from = i ? B[i - 1][1] : null; return { k: i ? 'break' : 'before', i, left: B[i][0] * 60 - sec, pct: from !== null ? (sec - from * 60) / ((B[i][0] - from) * 60) : 0 }; }
    if (m < B[i][1]) return { k: 'lesson', i, left: B[i][1] * 60 - sec, pct: (sec - B[i][0] * 60) / ((B[i][1] - B[i][0]) * 60) };
  }
  return { k: 'after', i: B.length, left: 0, pct: 1 };
}
const secOfDay = (d) => d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds();
function weekDate(dow) { const d = now(); const cur = (d.getDay() + 6) % 7; d.setDate(d.getDate() + (dow - cur)); return d; }

/* ---------- состояние экрана ---------- */
const st = { cur: 'home', lang: 'kz', classId: null, day: 0, dep: 'all', q: '', floor: 1, target: null, mq: '', cat: 'all', bShift: null, bKind: null };
// Язык по умолчанию — казахский; кнопка переключает на русский и обратно (перевод — shared/i18n.js).
const setLang = (l) => { st.lang = l; if (window.KompasI18n) window.KompasI18n.set(l); };
setLang(st.lang);
const V = (v) => document.querySelector(`.view[data-v="${v}"]`);
// Даты собираем сами (не все браузеры панелей знают казахский формат дат); на казахский их переводит shared/i18n.js.
const WD_RU = ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const MON_RU = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
const MON_RU_S = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'нояб', 'дек'];
const dateStr = () => { const d = now(); return `${WD_RU[d.getDay()]}, ${d.getDate()} ${MON_RU[d.getMonth()]}`; };

/* ---------- шапка и док ---------- */
function renderNav() {
  const L = st.lang;
  $('#dock').innerHTML = NAV.map((n, i) => `<button class="g nav ${n.v === st.cur ? 'on' : ''}" data-go="${n.v}" aria-label="${n[L]} (${i + 1})">${ic(n.i)}<span>${n[L]}</span></button>`).join('');
  $('#vt').textContent = NAV.find((x) => x.v === st.cur)[L];
  $('#school').textContent = (L === 'kz' && D.school.kz) || D.school.ru;
  $('#itap').textContent = L === 'ru' ? 'Коснитесь экрана, чтобы начать' : 'Бастау үшін экранды түртіңіз';
  renderUtil();
}
function renderUtil() {
  if (!D) return;
  const L = st.lang, stale = !online && Date.now() - lastSync > 120_000;
  const ls = wall(lastSync + offset), since = lastSync ? fmt(ls.getHours() * 60 + ls.getMinutes()) : '';
  $('#util').innerHTML = `${stale ? `<span class="g pill off" role="status">${ic('wifi')}<span>Нет связи · данные от ${since}</span></span>` : ''}<button class="g pill eye ${ui.classList.contains('big') ? 'on' : ''}" data-act="big" aria-pressed="${ui.classList.contains('big')}" aria-label="${L === 'ru' ? 'Режим для слабовидящих' : 'Нашар көретіндерге арналған режим'}" title="${L === 'ru' ? 'Для слабовидящих' : 'Нашар көретіндерге'}">${ic('eye')}</button><button class="g pill" data-act="lang" aria-label="Сменить язык">${ic('globe')}<span>${L === 'ru' ? 'Қазақша' : 'Русский'}</span></button><div class="clock"><b id="clk"></b><span class="d" id="dt"></span></div>`;
  tickClock();
}
function go(v) {
  oskHide();
  if (v === st.cur) return;
  const a = NAV.findIndex((n) => n.v === st.cur), b = NAV.findIndex((n) => n.v === v), dir = b > a ? 1 : -1;
  const inc = V(v), out = V(st.cur);
  inc.style.transition = 'none'; inc.style.transform = `translateX(${5 * dir}%)`; inc.style.opacity = '0'; void inc.offsetWidth;
  inc.style.transition = ''; inc.style.transform = ''; inc.style.opacity = '';
  inc.classList.add('on'); inc.inert = false; out.classList.remove('on'); out.inert = true; out.style.transition = ''; out.style.opacity = ''; out.style.transform = `translateX(${-5 * dir}%)`;
  st.cur = v; renderNav(); tick(); if (v === 'map') drawMap();
}

/* ---------- главная ---------- */
function renderHome() {
  const news = D.news.slice(0, 3);
  V('home').innerHTML = `<div class="home">
  <div class="tile now" data-go="bells" role="button" tabindex="0" aria-label="Звонки"><div class="lbl" id="hL"></div><div class="ring"><svg viewBox="0 0 200 200" aria-hidden="true"><circle class="trk" cx="100" cy="100" r="90"/><circle class="prg" id="hR" cx="100" cy="100" r="90" transform="rotate(-90 100 100)"/></svg><div class="c"><b id="hB"></b><span id="hS"></span></div></div></div>
  <div class="tile nx" data-go="bells" role="button" tabindex="0" aria-label="Звонки"><div class="lbl">Далее</div><div class="nxt" id="hN"></div></div>
  <div class="tile qk"><div class="lbl">Быстро найти</div>
   <button class="g qr" data-go="map">${ic('pin')}<span>Найти кабинет</span><i>→</i></button>
   <button class="g qr" data-go="sched">${ic('cal')}<span>Расписание класса</span><i>→</i></button>
   <button class="g qr" data-go="staff">${ic('users')}<span>Найти учителя</span><i>→</i></button>
   <button class="g qr" data-go="food">${ic('food')}<span>Меню столовой</span><i>→</i></button></div>
  <div class="tile an"><div class="lbl">Объявления</div>${news.length ? `<div class="an-l">${news.map((n) => `<div class="ai" data-go="news" role="button" tabindex="0">${n.event_date ? `<span class="date">${esc(dShort(n.event_date))}</span>` : ''}<b>${esc(n.title)}</b><p>${esc(n.body)}</p></div>`).join('')}</div>` : '<p class="hint">Объявлений пока нет.</p>'}</div></div>`;
}
const dShort = (s) => { const d = new Date(s + 'T12:00:00'); return `${d.getDate()} ${MON_RU_S[d.getMonth()]}`; };
function tickHome(d) {
  if (!$('#hL')) return;
  const set = (id, t) => { $(id).textContent = t; };
  const di = dayInfo(d);
  if (di.off) {
    set('#hL', di.note || 'Сегодня уроков нет'); set('#hB', '—'); set('#hS', 'выходной');
    $('#hN').innerHTML = `<b>—</b><span>${esc(nextSchoolDayText(d))}</span>`; $('#hR').style.strokeDashoffset = '565.5'; return;
  }
  const sec = secOfDay(d), shift = currentShift(sec, di.kind), B = bellsFor(shift, di.kind), s = status(sec, B);
  const sh = IX.shifts.length > 1 ? ` · ${shift} смена` : '', short = di.kind === 'short' ? ' · сокращённый день' : '';
  if (!B.length) { set('#hL', 'Звонки не настроены'); set('#hB', '—'); set('#hS', ''); $('#hN').innerHTML = '<b>—</b>'; return; }
  if (s.k === 'lesson') {
    set('#hL', `Идёт ${s.i + 1} урок · ${fmt(B[s.i][0])}–${fmt(B[s.i][1])}${sh}`); set('#hS', 'до звонка');
    $('#hN').innerHTML = s.i + 1 < B.length ? `<b>${fmt(B[s.i + 1][0])}</b><span>${s.i + 2} урок · перемена ${B[s.i + 1][0] - B[s.i][1]} мин с ${fmt(B[s.i][1])}</span>` : `<b>${fmt(B[s.i][1])}</b><span>конец последнего урока</span>`;
  } else if (s.k === 'break') { set('#hL', 'Перемена' + sh); set('#hS', `до ${s.i + 1} урока`); $('#hN').innerHTML = `<b>${fmt(B[s.i][0])}</b><span>${s.i + 1} урок${short}</span>`; }
  else if (s.k === 'before') { set('#hL', (shift === 2 ? 'Вторая смена ещё не началась' : 'До начала уроков') + short); set('#hS', 'до 1 урока'); $('#hN').innerHTML = `<b>${fmt(B[0][0])}</b><span>1 урок</span>`; }
  else { set('#hL', 'Уроки на сегодня закончились'); set('#hS', ''); $('#hN').innerHTML = `<b>—</b><span>${esc(nextSchoolDayText(d))}</span>`; }
  set('#hB', s.k === 'after' ? '—' : fmtLeft(s.left));
  $('#hR').style.strokeDashoffset = (565.5 * (1 - Math.min(1, Math.max(0, s.pct)))).toFixed(1);
}
function nextSchoolDayText(d) {
  for (let i = 1; i <= 14; i++) { const x = new Date(d); x.setDate(x.getDate() + i); const di = dayInfo(x); if (!di.off) { const B = bellsFor(IX.shifts[0], di.kind); return `${i === 1 ? 'завтра' : DAYS_FULL[di.dow]}${B.length ? ', 1 урок в ' + fmt(B[0][0]) : ''}`; } }
  return 'хорошего отдыха';
}

/* ---------- расписание ---------- */
function lessonsFor(cls, dow) {
  const date = iso(weekDate(dow));
  const base = (IX.les.get(cls.id + '|' + dow) || []).map((l) => ({ ...l }));
  const byNum = new Map(base.map((l) => [l.num, l]));
  for (const s of D.subs) {
    if (s.date !== date || s.class_id !== cls.id) continue;
    const l = byNum.get(s.num);
    if (l) { l.sub = s; } else byNum.set(s.num, { num: s.num, subject: s.subject, tid: s.teacher_id, room: s.room, sub: s, added: true });
  }
  return [...byNum.values()].sort((a, b) => a.num - b.num);
}
function renderSched() {
  const el = V('sched');
  if (!D.classes.length) { el.innerHTML = '<div class="empty">Расписание ещё не загружено.</div>'; return; }
  let cls = IX.c.get(st.classId);
  if (!cls) { cls = D.classes[0]; st.classId = cls.id; }
  const letters = D.classes.filter((c) => c.grade === cls.grade);
  const days = IX.sat ? 6 : 5;
  const d = now(), todayDow = (d.getDay() + 6) % 7;
  const date = weekDate(st.day), di = dayInfo(date);
  const kind = di.off ? 'normal' : di.kind;
  const B = bellsFor(cls.shift, kind);
  const ls = lessonsFor(cls, st.day);
  const s = status(secOfDay(d), B);
  el.innerHTML = `<div class="ctl"><div class="seg" role="group" aria-label="Параллель">${IX.grades.map((g) => `<button class="g ${g === cls.grade ? 'on' : ''}" data-grade="${g}">${g}</button>`).join('')}</div>
  <div class="seg" role="group" aria-label="Литера">${letters.map((c) => `<button class="g ${c.id === cls.id ? 'on' : ''}" data-class="${c.id}">${esc(c.letter)}</button>`).join('')}</div>
  <div class="seg" role="group" aria-label="День">${DAYS.slice(0, days).map((x, i) => `<button class="g ${i === st.day ? 'on' : ''}" data-day="${i}">${x}${i === todayDow ? ' · сегодня' : ''}</button>`).join('')}</div></div>
  ${di.off && !ls.length ? `<div class="dayoff"><b>Уроков нет</b><span>${esc(di.note || 'выходной день')}</span></div>` : ls.map((l, i) => {
    const cur = st.day === todayDow && s.k === 'lesson' && B[s.i] && l.num === s.i + 1;
    const b = B[l.num - 1];
    const sub = l.sub, t = teacher(sub && sub.teacher_id != null ? sub.teacher_id : l.tid), oldT = sub && sub.teacher_id != null && l.tid != null && sub.teacher_id !== l.tid ? teacher(l.tid) : null;
    const subject = sub && sub.subject ? sub.subject : l.subject, room = sub && sub.room ? sub.room : l.room;
    let note = t ? `<small><span class="tl" data-t="${t.id}" role="button" tabindex="0">${esc(shortName(t.full_name))}</span></small>` : '';
    if (sub && sub.cancelled) note = `<small class="cancel">Урок отменён${sub.note ? ' · ' + esc(sub.note) : ''}</small>`;
    else if (oldT) note = `<small class="sub">Замена: <span class="tl" data-t="${t.id}" role="button" tabindex="0">${esc(shortName(t.full_name))}</span> вместо ${esc(shortName(oldT.full_name))}</small>`;
    else if (sub && (sub.room !== l.room || l.added)) note += `<small class="sub">${l.added ? 'Дополнительный урок' : 'Изменение'}${sub.note ? ' · ' + esc(sub.note) : ''}</small>`;
    return `<div class="les ${cur ? 'cur' : ''} ${sub && sub.cancelled ? 'cancel' : ''}"><span class="n">${l.num}</span><span class="tm">${b ? fmt(b[0]) + ' – ' + fmt(b[1]) : '—'}</span><span class="s"><b>${esc(subject)}${cur ? '<span class="now-l">идёт сейчас</span>' : ''}</b>${note}</span>${room ? `<button class="g room" data-room="${esc(room)}">${ic('pin')}<span>${esc(room)}</span></button>` : '<span></span>'}</div>`;
  }).join('')}
  <p class="hint">Класс ${esc(cls.grade + cls.letter)}, ${DAYS_FULL[st.day]}${di.kind === 'short' ? ' (сокращённый день)' : ''}: ${plural(ls.filter((l) => !(l.sub && l.sub.cancelled)).length, 'урок', 'урока', 'уроков')}. Нажмите на кабинет, чтобы увидеть маршрут.</p>`;
}

/* ---------- звонки ---------- */
function renderBells() {
  const d = now(), di = dayInfo(d);
  const sec = secOfDay(d), todayKind = di.off ? 'normal' : di.kind;
  const shift = st.bShift || currentShift(sec, todayKind), kind = st.bKind || todayKind;
  const B = bellsFor(shift, kind), live = !di.off && kind === todayKind, s = live ? status(sec, B) : { k: 'none', i: -1 };
  V('bells').innerHTML = `<div class="bells"><div>${B.length ? B.map((b, i) => {
    const cur = s.k === 'lesson' && s.i === i, past = live && (s.i > i || s.k === 'after'); const br = i + 1 < B.length ? B[i + 1][0] - b[1] : 0; const curB = s.k === 'break' && s.i === i + 1;
    return `<div class="bl ${cur ? 'cur' : ''} ${past ? 'past' : ''}"><span class="n">${i + 1}</span><span class="tm">${fmt(b[0])} – ${fmt(b[1])}</span><span class="muted">${b[1] - b[0]} мин</span>${cur ? `<div class="pg"><i id="bP" style="width:${Math.round(s.pct * 100)}%"></i></div>` : ''}</div>${br ? `<div class="brk ${curB ? 'cur' : ''}">перемена ${br} мин${br >= 15 ? ' · большая' : ''}${curB ? ' · сейчас' : ''}</div>` : ''}`;
  }).join('') : '<div class="empty">Звонки не настроены.</div>'}</div>
  <div class="side-c">${IX.shifts.length > 1 ? `<div class="tile"><div class="lbl">Смена</div><div class="seg"><button class="g ${shift === 1 ? 'on' : ''}" data-shift="1">1 смена</button><button class="g ${shift === 2 ? 'on' : ''}" data-shift="2">2 смена</button></div></div>` : ''}
  <div class="tile"><div class="lbl">Тип дня</div><div class="seg"><button class="g ${kind === 'normal' ? 'on' : ''}" data-kind="normal">Обычный</button><button class="g ${kind === 'short' ? 'on' : ''}" data-kind="short">Сокращённый</button></div><p class="hint">${di.off ? 'Сегодня выходной.' : `Сегодня ${todayKind === 'short' ? 'сокращённый' : 'обычный'} день${di.note ? ': ' + esc(di.note) : ''}.`}</p></div></div></div>`;
}

/* ---------- учителя ---------- */
function renderStaff() {
  const deps = [...new Set(D.teachers.map((t) => t.dept).filter(Boolean))];
  V('staff').innerHTML = `<div class="ctl"><label class="search">${ic('search')}<input id="sq" placeholder="ФИО или предмет" autocomplete="off" inputmode="none" maxlength="60"></label><div class="hs"><button class="g chip ${st.dep === 'all' ? 'on' : ''}" data-dep="all"><span>Все</span></button>${deps.map((k) => `<button class="g chip ${k === st.dep ? 'on' : ''}" data-dep="${esc(k)}"><span>${esc(k)}</span></button>`).join('')}</div></div><div class="sgrid" id="sg"></div>`;
  $('#sq').value = st.q; staffGrid();
}
function staffGrid() {
  const q = st.q.trim().toLowerCase().replace(/ё/g, 'е');
  const list = D.teachers.filter((t) => (st.dep === 'all' || t.dept === st.dep) && (!q || (t.full_name + ' ' + t.position + ' ' + t.subjects).toLowerCase().replace(/ё/g, 'е').includes(q)));
  $('#sg').innerHTML = list.length ? list.map((t) => `<button class="g tc" data-t="${t.id}"><span class="av" style="--h:${hue(t.id)}">${esc(initials(t.full_name))}</span><span class="tx"><b>${esc(shortName(t.full_name))}</b><small>${esc(t.position)}</small>${t.room ? `<small>${esc(roomLabel(t.room))}</small>` : ''}</span></button>`).join('') : '<div class="empty">Никого не нашли. Попробуйте фамилию или предмет.</div>';
}
let lastFocus = null;
function openT(id) {
  const t = teacher(id); if (!t) return;
  lastFocus = document.activeElement;
  const r = t.room ? roomByCode(t.room) : null, hr = IX.homeroom.get(t.id);
  $('#pane').innerHTML = `<div class="hd"><span class="av" style="--h:${hue(t.id)}">${esc(initials(t.full_name))}</span><div><h4>${esc(t.full_name)}</h4><span class="muted">${esc(t.position)}</span></div></div><dl class="dl">${t.subjects ? `<dt>Предметы</dt><dd>${esc(t.subjects)}</dd>` : ''}${t.room ? `<dt>Где найти</dt><dd>${esc(roomLabel(t.room))}${r ? ' · ' + r.floor + ' этаж' : ''}</dd>` : ''}${hr ? `<dt>Классный руководитель</dt><dd>${esc(hr.join(', '))}</dd>` : ''}${t.consult_hours ? `<dt>Консультации</dt><dd>${esc(t.consult_hours)}</dd>` : ''}</dl><div class="btns">${r ? `<button class="g btn pri" data-room="${esc(t.room)}">${ic('pin')}<span>Показать на карте</span></button>` : ''}<button class="g btn" data-act="close">${ic('x')}<span>Закрыть</span></button></div>`;
  $('#sheet').classList.add('open');
  setTimeout(() => { const b = $('#pane .btn'); if (b) b.focus({ preventScroll: true }); }, 60);
}
const sheetOpen = () => $('#sheet').classList.contains('open');
function closeSheet() { if (!sheetOpen()) return; $('#sheet').classList.remove('open'); if (lastFocus && document.contains(lastFocus) && scr.contains(lastFocus)) lastFocus.focus({ preventScroll: true }); }

/* ---------- карта ---------- */
// Этаж: своя картинка плана (если школа загрузила) или схема; ширина плана — 1000 единиц, высота — своя.
const DEF_PATHS = [[20, 200, 980, 200]];
const planUrl = (p) => (window.KompasPlanUrl ? window.KompasPlanUrl(p) : '/plans/' + p);
const FL = (n) => (D.floors || []).find((f) => f.num === n) || { num: n, name: '', plan: null, h: 400, paths: D.floors && D.floors.length ? [] : DEF_PATHS };
const floorName = (n) => FL(n).name || `${n} этаж`;
const graph = (n) => { IX.g = IX.g || {}; return IX.g[n] || (IX.g[n] = KompasRoute.build(FL(n).paths)); };
const here = () => [D.panel.x, D.panel.y ?? 200];
function renderMap() {
  if (!IX.floors.includes(st.floor)) st.floor = IX.floors.includes(D.panel.floor) ? D.panel.floor : IX.floors[0];
  V('map').innerHTML = `<div class="mapv"><div class="mapbox"><div class="seg" role="group" aria-label="Этаж" style="align-self:flex-start">${IX.floors.map((f) => `<button class="g" data-floor="${f}">${esc(floorName(f))}</button>`).join('')}</div><div class="plan tile" style="padding:0"><svg id="plan" viewBox="0 0 1000 400" preserveAspectRatio="xMidYMid meet" role="img" aria-label="План этажа"></svg></div><div class="minfo" id="minfo"></div></div>
  <div class="side"><label class="search">${ic('search')}<input id="mq" placeholder="Кабинет или место" autocomplete="off" inputmode="none" maxlength="40"></label><div class="plist" id="pl"></div></div></div>`;
  $('#mq').value = st.mq; placeList(); drawMap();
}
function placeList() {
  const q = st.mq.trim().toLowerCase();
  const list = D.rooms.filter((r) => r.kind !== 'stair' && r.kind !== 'exit').filter((r) => !q || (r.code + ' ' + purpose(r.code)).toLowerCase().includes(q));
  $('#pl').innerHTML = list.length ? list.map((r) => `<button class="g pi ${r.code === st.target ? 'on' : ''}" data-room="${esc(r.code)}"><span><b>${esc(r.code)}</b> · ${esc(purpose(r.code))}</span><em>${esc(floorName(r.floor).replace(/ этаж$/, ' эт.'))}</em></button>`).join('') : `<div class="empty">${D.rooms.length ? 'Нет такого места' : 'Карта школы ещё не заполнена.'}</div>`;
}
// Размер подписи так, чтобы она поместилась в прямоугольник помещения.
const fitFont = (text, w, max) => Math.max(11, Math.min(max, Math.floor((w - 14) / (Math.max(1, String(text).length) * 0.6))));
const metres = (len) => Math.max(1, Math.round(len / (D.settings.mapScale || 12)));
const goText = (r) => { const t = KompasRoute.firstTurn(r.pts); return t ? `Идите ${t}, около ${metres(r.len)} м по коридору` : `Идите по линии на плане, около ${metres(r.len)} м`; };
// Маршрут от панели до помещения: по нарисованным коридорам, на другой этаж — через общую лестницу (одинаковый код).
function route(tg) {
  const pf = D.panel.floor, R = KompasRoute;
  if (tg.floor === pf) {
    const r = R.route(graph(pf), here(), tg);
    return { legs: { [pf]: R.svgPath(r.pts) }, text: r.len < (D.settings.mapScale || 12) * 2 ? 'Это прямо здесь, рядом с панелью.' : goText(r) + '.' };
  }
  const sa = D.rooms.filter((r) => r.kind === 'stair' && r.floor === pf), sb = D.rooms.filter((r) => r.kind === 'stair' && r.floor === tg.floor);
  let best = null;
  for (const a of sa) {
    const b = sb.find((x) => x.code === a.code); if (!b) continue;
    const r1 = R.route(graph(pf), here(), a), r2 = R.route(graph(tg.floor), R.center(b), tg);
    if (!best || r1.len + r2.len < best.cost) best = { a, b, r1, r2, cost: r1.len + r2.len };
  }
  const dir = tg.floor > pf ? 'поднимитесь' : 'спуститесь';
  if (!best) return { legs: {}, text: `${dir[0].toUpperCase() + dir.slice(1)} на ${floorName(tg.floor).toLowerCase()}.` };
  const t1 = KompasRoute.firstTurn(best.r1.pts);
  return {
    stair: best.a.code,
    legs: { [pf]: R.svgPath(best.r1.pts), [tg.floor]: R.svgPath(best.r2.pts) },
    dot: { floor: tg.floor, p: R.center(best.b) },
    text: `Идите ${t1 ? t1 + ' ' : ''}к лестнице ${best.a.label || best.a.code} (≈ ${metres(best.r1.len)} м), ${dir} на ${floorName(tg.floor).toLowerCase()}, затем ≈ ${metres(best.r2.len)} м.`,
  };
}
function floorSvg(floor, { target, rt, cls = '' } = {}) {
  const F = FL(floor), onPlan = !!F.plan;
  let h = onPlan ? `<image href="${esc(planUrl(F.plan))}" x="0" y="0" width="1000" height="${F.h}" preserveAspectRatio="none"${cls ? ' opacity=".35"' : ''}/>`
    : F.paths.length ? `<path class="${cls ? 'acorp' : 'corp'}" d="${F.paths.map(([a, b, c, d]) => `M${a} ${b}L${c} ${d}`).join('')}"/>` : '';
  for (const r of D.rooms.filter((x) => x.floor === floor)) {
    const isT = target && target.floor === floor && target.code === r.code, stair = r.kind === 'stair', hot = stair && rt && rt.stair === r.code;
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2, w = Math.max(4, r.w - 8), hh = Math.max(4, r.h - 8);
    const lab = stair ? 'лестн. ' + (r.label || r.code) : r.label || r.code;
    if (cls) {
      const ex = r.kind === 'exit' || (rt && rt.exit === r.code);
      if (onPlan && !ex) continue;
      const fs = fitFont(lab, r.w, Math.min(20, r.h * 0.4));
      h += `<rect class="${ex ? 'ax' : 'ar'}" x="${r.x + 4}" y="${r.y + 4}" width="${w}" height="${hh}" rx="12"/><text class="at ${ex ? 'x' : ''}" x="${cx}" y="${cy + fs * 0.35}" text-anchor="middle" font-size="${fs}">${esc(lab)}</text>`;
      continue;
    }
    const c = isT ? 'tg' : r.kind === 'exit' ? 'exit' : hot ? 'hot' : r.kind === 'big' ? 'big' : '';
    h += `<g ${stair || r.kind === 'exit' ? '' : `data-room="${esc(r.code)}"`}><rect class="rm ${c} ${onPlan ? 'ov' : ''}" x="${r.x + 4}" y="${r.y + 4}" width="${w}" height="${hh}" rx="${Math.min(14, hh / 3)}"/>`;
    if (onPlan) { if (isT) { const fs = fitFont(lab, r.w, Math.min(22, r.h * 0.4)); h += `<text class="rt tg" x="${cx}" y="${cy + fs * 0.35}" text-anchor="middle" font-size="${fs}">${esc(lab)}</text>`; } }
    else if (stair) {
      for (let y = r.y + 26; y < r.y + r.h - 34; y += 16) h += `<line class="stl" x1="${r.x + 20}" x2="${r.x + r.w - 20}" y1="${y}" y2="${y}"/>`;
      h += `<text class="rt st" x="${cx}" y="${r.y + r.h - 18}" text-anchor="middle" font-size="${fitFont(lab, r.w, Math.min(17, r.h * 0.3))}">${esc(lab)}</text>`;
    } else { const fs = fitFont(lab, r.w, Math.min(22, r.h * 0.4)); h += `<text class="rt ${isT ? 'tg' : r.kind === 'exit' ? 'exit' : ''}" x="${cx}" y="${cy + fs * 0.35}" text-anchor="middle" font-size="${fs}">${esc(lab)}</text>`; }
    h += '</g>';
  }
  if (rt && rt.legs[floor]) h += `<path class="${cls ? 'aroute' : 'route'}" d="${rt.legs[floor]}"/>`;
  if (!cls && rt && rt.dot && rt.dot.floor === floor) h += `<circle cx="${rt.dot.p[0]}" cy="${rt.dot.p[1]}" r="9" fill="#0e9f7e"/>`;
  if (floor === D.panel.floor) {
    const [x, y] = here(), tx = x > 820 ? x - 20 : x + 20, anchor = x > 820 ? 'end' : 'start', ty = y < 40 ? y + 34 : y - 16;
    h += cls ? `<circle cx="${x}" cy="${y}" r="12" fill="#ffd48a" stroke="#fff" stroke-width="3"/><text x="${tx}" y="${ty}" text-anchor="${anchor}" font-size="18" font-weight="600" fill="#fff">Вы здесь</text>`
      : `<circle class="here" cx="${x}" cy="${y}" r="12" fill="#ffb020"/><circle cx="${x}" cy="${y}" r="10" fill="#ffb020" stroke="#fff" stroke-width="3"/><text class="yh" x="${tx}" y="${ty}" text-anchor="${anchor}" font-size="18" font-weight="600" fill="#b86a00">Вы здесь</text>`;
  }
  return h;
}
function drawMap() {
  const svg = $('#plan'); if (!svg) return;
  V('map').querySelectorAll('[data-floor]').forEach((b) => b.classList.toggle('on', +b.dataset.floor === st.floor));
  const tg = st.target ? roomByCode(st.target) : null, rt = tg ? route(tg) : null;
  svg.setAttribute('viewBox', `0 0 1000 ${FL(st.floor).h}`);
  svg.innerHTML = floorSvg(st.floor, { target: tg, rt });
  const info = $('#minfo');
  if (!tg) { info.textContent = D.rooms.length ? `Выберите место в списке или на плане — появится маршрут от этой панели (жёлтая точка, ${floorName(D.panel.floor).toLowerCase()}).` : 'Карта появится, когда школа заполнит её в админке.'; return; }
  const t = tByRoom(tg.code);
  let txt = `<b>${esc(tg.code)}</b> · ${esc(purpose(tg.code))}${t && !/директор/i.test(t.position) ? ' · ' + esc(shortName(t.full_name)) : ''} · ${esc(floorName(tg.floor).toLowerCase())}. ${esc(rt.text)}`;
  if (tg.floor !== D.panel.floor) txt += st.floor !== tg.floor ? ` <b>Откройте «${esc(floorName(tg.floor))}» — там вторая часть пути.</b>` : ` <b>Откройте «${esc(floorName(D.panel.floor))}» — там начало пути.</b>`;
  info.innerHTML = txt;
}
function selectRoom(code) {
  const r = roomByCode(code); if (!r) return;
  st.target = code; st.floor = r.floor; closeSheet(); if (st.cur !== 'map') go('map');
  placeList(); drawMap();
  const b = V('map').querySelector('.pi.on'), pl = $('#pl'); if (b && pl) pl.scrollTop = b.offsetTop - pl.offsetTop - pl.clientHeight / 2;
}

/* ---------- объявления, столовая ---------- */
function renderNews() {
  const cats = Object.keys(CATS).filter((k) => D.news.some((n) => n.category === k));
  if (st.cat !== 'all' && !cats.includes(st.cat)) st.cat = 'all';
  const list = D.news.filter((n) => st.cat === 'all' || n.category === st.cat);
  V('news').innerHTML = `${cats.length > 1 ? `<div class="ctl"><div class="seg" role="group" aria-label="Категория"><button class="g ${st.cat === 'all' ? 'on' : ''}" data-cat="all">Все</button>${cats.map((k) => `<button class="g ${k === st.cat ? 'on' : ''}" data-cat="${k}">${CATS[k]}</button>`).join('')}</div></div>` : ''}${list.length ? `<div class="ngrid">${list.map((n) => `<div class="tile nc">${n.event_date ? `<span class="date">${esc(dShort(n.event_date))}</span>` : ''}<span class="cat ${n.category}">${CATS[n.category] || ''}</span><h4>${esc(n.title)}</h4><p>${esc(n.body)}</p></div>`).join('')}</div>` : '<div class="empty">Объявлений пока нет.</div>'}`;
}
function renderFood() {
  const today = iso(now());
  const date = Object.keys(D.menus).sort().find((d) => d >= today);
  const menu = date ? D.menus[date] : null;
  V('food').innerHTML = `${menu && date !== today ? `<p class="fdate">Меню на ${esc(dShort(date))}</p>` : ''}${menu ? `<div class="food">${menu.meals.map((m) => `<div class="tile"><div class="lbl">${esc(m.name)}</div><ul>${m.items.map(([n, a]) => `<li><span>${esc(n)}</span>${a ? `<em>${esc(a)}</em>` : ''}</li>`).join('')}</ul></div>`).join('')}</div>` : '<div class="empty">Меню ещё не опубликовано.</div>'}${menu ? '<p class="hint">Серым — аллергены.</p>' : ''}`;
}

/* ---------- о школе ---------- */
// Тексты школы на двух языках: показываем текущий, если он пуст — другой.
const pick = (o) => (o && (o[st.lang] || o[st.lang === 'kz' ? 'ru' : 'kz'])) || '';
function renderInfo() {
  const I = D.info || {}, c = I.contacts || {}, secs = I.sections || [];
  const rows = [['pin', 'Адрес', pick(c.address)], ['clock', 'Режим работы', pick(c.hours)], ['user', 'Директор', c.director], ['phone', 'Телефон', c.phone], ['mail', 'Эл. почта', c.email], ['globe', 'Сайт', c.site]].filter((r) => r[2]);
  V('info').innerHTML = !rows.length && !secs.length ? '<div class="empty">Справочная информация ещё не заполнена.</div>'
    : `<div class="info${rows.length ? '' : ' nocon'}">${rows.length ? `<div class="tile con"><div class="lbl">Контакты</div><dl class="cl">${rows.map(([i, l, v]) => `<div>${ic(i)}<dt>${l}</dt><dd translate="no">${esc(v)}</dd></div>`).join('')}</dl></div>` : ''}${secs.length ? `<div class="ngrid isec">${secs.map((s, i) => `<div class="tile nc is" data-info="${i}" role="button" tabindex="0"><h4 translate="no">${esc(pick(s.title))}</h4>${pick(s.text) ? `<p translate="no">${esc(pick(s.text))}</p>` : ''}</div>`).join('')}</div>` : ''}</div>`;
}
function openInfo(i) {
  const s = D.info?.sections?.[i]; if (!s) return;
  lastFocus = document.activeElement;
  $('#pane').innerHTML = `<h4 translate="no">${esc(pick(s.title))}</h4><p class="itext" translate="no">${esc(pick(s.text))}</p><div class="btns"><button class="g btn" data-act="close">${ic('x')}<span>Закрыть</span></button></div>`;
  $('#sheet').classList.add('open');
  setTimeout(() => { const b = $('#pane .btn'); if (b) b.focus({ preventScroll: true }); }, 60);
}

/* ---------- экстренный режим ---------- */
const ALERT_KIND = { evac: 'Экстренное оповещение', shelter: 'Экстренное оповещение', drill: 'Учебная тревога', info: 'Сообщение администрации' };
let alertKey = '';
function showAlert(a) {
  const el = $('#alert');
  if (!a || !a.active) { el.classList.remove('open'); alertKey = ''; return; }
  const key = a.startedAt + a.kind;
  if (key === alertKey) return;
  alertKey = key;
  closeSheet(); idle.classList.remove('open');
  el.classList.toggle('info', a.kind === 'info');
  $('#alK').textContent = ALERT_KIND[a.kind] || 'Оповещение';
  $('#alT').textContent = a.title;
  $('#alX').textContent = a.text || (a.kind === 'shelter' ? 'Оставайтесь в помещении, закройте двери, следуйте указаниям учителя.' : a.kind === 'info' ? '' : 'Сохраняйте спокойствие. Следуйте за учителем к ближайшему выходу. Не пользуйтесь лифтом.');
  const svg = $('#alMap'), ex = el.querySelector('.ex');
  const showRoute = a.kind === 'evac' || a.kind === 'drill';
  if (showRoute && D) {
    const er = exitRoute();
    $('#alE').innerHTML = er.text ? `<b>Ближайший выход:</b> ${esc(er.text)}` : '';
    svg.setAttribute('viewBox', `0 0 1000 ${FL(D.panel.floor).h}`); svg.innerHTML = floorSvg(D.panel.floor, { rt: er, cls: 'a' });
    ex.hidden = false;
  } else { $('#alE').textContent = ''; ex.hidden = true; }
  $('#alS').textContent = a.startedAt ? `Объявлено в ${fmt(wall(Date.parse(a.startedAt)).getHours() * 60 + wall(Date.parse(a.startedAt)).getMinutes())}` : '';
  el.classList.add('open');
}
function exitRoute() {
  const pf = D.panel.floor, R = KompasRoute, G = graph(pf);
  const best = (list) => list.map((r) => ({ r, w: R.route(G, here(), r) })).sort((a, b) => a.w.len - b.w.len)[0];
  const e = best(D.rooms.filter((r) => r.kind === 'exit' && r.floor === pf));
  if (e) { const t = R.firstTurn(e.w.pts); return { exit: e.r.code, legs: { [pf]: R.svgPath(e.w.pts) }, text: `${e.r.label || e.r.code}, ${e.w.len < (D.settings.mapScale || 12) * 2 ? 'прямо здесь' : (t ? t + ' ' : '') + '≈ ' + metres(e.w.len) + ' м'}.` }; }
  const s = best(D.rooms.filter((r) => r.kind === 'stair' && r.floor === pf));
  const exitFloor = D.rooms.find((r) => r.kind === 'exit');
  if (s) { const t = R.firstTurn(s.w.pts); return { exit: s.r.code, legs: { [pf]: R.svgPath(s.w.pts) }, text: `лестница ${s.r.label || s.r.code} ${t ? t + ' ' : ''}≈ ${metres(s.w.len)} м, спуститесь на ${exitFloor ? floorName(exitFloor.floor).toLowerCase() : '1 этаж'} к выходу.` }; }
  return { legs: {}, text: '' };
}

/* ---------- такт ---------- */
let lastKey = '', lastDay = '';
function keepScroll(v, fn) { const el = V(v), y = el.scrollTop; fn(); el.scrollTop = y; }
function tickClock() {
  const d = now(), m = d.getHours() * 60 + d.getMinutes();
  const c = $('#clk'); if (c) c.textContent = fmt(m);
  const dt = $('#dt'); if (dt) dt.textContent = dateStr();
  $('#iclk').textContent = fmt(m); $('#idt').textContent = dateStr();
}
function tick() {
  if (!D) return;
  const d = now();
  tickClock();
  if (iso(d) !== lastDay) { lastDay = iso(d); st.day = Math.min((d.getDay() + 6) % 7, IX.sat ? 5 : 4); renderAll(); }
  tickHome(d);
  const di = dayInfo(d), sec = secOfDay(d);
  const kind = di.off ? 'normal' : di.kind, sh = currentShift(sec, kind), B = bellsFor(sh, kind), s = status(sec, B);
  const key = s.k + s.i + sh + kind;
  if (key !== lastKey) { lastKey = key; keepScroll('bells', renderBells); keepScroll('sched', renderSched); }
  const bp = $('#bP'); if (bp) bp.style.width = Math.round(Math.min(1, s.pct) * 100) + '%';
  $('#inext').textContent = di.off ? 'Сегодня уроков нет' : s.k === 'lesson' ? `Звонок в ${fmt(B[s.i][1])}` : s.k === 'after' || !B.length ? 'Уроки закончились' : `${s.i + 1} урок в ${fmt(B[s.i][0])}`;
}
function renderAll() {
  renderNav(); renderHome(); renderSched(); renderBells(); renderStaff(); renderMap(); renderNews(); renderFood(); renderInfo();
  if (oskFor) { oskDraw(); const el = document.getElementById(oskFor); if (el) el.focus({ preventScroll: true }); else oskHide(); }
  lastKey = '';
}
function apply(b) {
  const first = !D;
  D = b; index();
  if (first) { st.floor = D.panel.floor; const d = now(); st.day = Math.min((d.getDay() + 6) % 7, IX.sat ? 5 : 4); }
  $('#fatal').hidden = true;
  lastDay = iso(now());
  // Перерисовка без потери места прокрутки и открытого раздела.
  const ys = [...document.querySelectorAll('.view')].map((v) => v.scrollTop);
  renderAll(); tick();
  document.querySelectorAll('.view').forEach((v, i) => { v.scrollTop = ys[i]; });
  showAlert(D.alert);
  resetIdle();
}

/* ---------- касания, мышь, клавиатура ---------- */
let suppress = false;
scr.addEventListener('click', (e) => { if (suppress) { suppress = false; e.preventDefault(); e.stopPropagation(); } }, true);
scr.addEventListener('click', (e) => {
  const el = e.target.closest('[data-go],[data-info],[data-grade],[data-class],[data-day],[data-t],[data-room],[data-floor],[data-shift],[data-kind],[data-dep],[data-cat],[data-act]');
  if (!el || !D) return; const d = el.dataset;
  if (d.go) go(d.go);
  else if (d.grade) { const c = D.classes.find((x) => x.grade === +d.grade); if (c) st.classId = c.id; keepScroll('sched', renderSched); }
  else if (d.class) { st.classId = +d.class; keepScroll('sched', renderSched); }
  else if (d.day) { st.day = +d.day; keepScroll('sched', renderSched); }
  else if (d.info !== undefined) openInfo(+d.info);
  else if (d.t !== undefined) openT(+d.t);
  else if (d.room) selectRoom(d.room);
  else if (d.floor) { st.floor = +d.floor; drawMap(); }
  else if (d.shift) { st.bShift = +d.shift; keepScroll('bells', renderBells); }
  else if (d.kind) { st.bKind = d.kind; keepScroll('bells', renderBells); }
  else if (d.dep) { st.dep = d.dep; V('staff').querySelectorAll('[data-dep]').forEach((b) => b.classList.toggle('on', b.dataset.dep === st.dep)); staffGrid(); }
  else if (d.cat) { st.cat = d.cat; renderNews(); }
  else if (d.act === 'close') closeSheet();
  else if (d.act === 'big') { ui.classList.toggle('big'); renderNav(); }
  else if (d.act === 'lang') { setLang(st.lang === 'ru' ? 'kz' : 'ru'); renderAll(); tick(); }
});
$('#sheet').addEventListener('click', (e) => { if (e.target.id === 'sheet') closeSheet(); });
scr.addEventListener('input', (e) => { if (e.target.id === 'sq') { st.q = e.target.value; staffGrid(); } if (e.target.id === 'mq') { st.mq = e.target.value; placeList(); } });

/* ---------- своя экранная клавиатура ----------
   Системную не используем (inputmode=none): в режиме киоска на Windows её нет,
   а на Android через её настройки можно выйти в другие приложения. */
const OSK_ROWS = ['1234567890', 'әіңғүұқөһ', 'йцукенгшщзхъ', 'фывапролджэ', 'ячсмитьбюё'];
const osk = document.createElement('div');
osk.className = 'osk'; osk.id = 'osk'; osk.hidden = true; osk.setAttribute('translate', 'no'); osk.setAttribute('aria-hidden', 'true');
ui.appendChild(osk);
let oskFor = null;
function oskDraw() {
  const ru = st.lang === 'ru', k = (c) => `<button type="button" tabindex="-1" data-k="${c}">${c}</button>`;
  osk.innerHTML = OSK_ROWS.map((r, i) => `<div class="r">${[...r].map(k).join('')}${i === 4 ? `<button type="button" tabindex="-1" class="fn" data-k="bs" aria-label="${ru ? 'Стереть' : 'Өшіру'}">⌫</button>` : ''}</div>`).join('')
    + `<div class="r"><button type="button" tabindex="-1" class="fn" data-k="clr">${ru ? 'Очистить' : 'Тазалау'}</button>${k('-')}<button type="button" tabindex="-1" class="sp" data-k=" " aria-label="${ru ? 'Пробел' : 'Бос орын'}"></button>${k('.')}<button type="button" tabindex="-1" class="fn acc" data-k="ok">${ru ? 'Готово' : 'Дайын'}</button></div>`;
}
function oskShow(id) { oskFor = id; oskDraw(); osk.hidden = false; }
function oskHide() { if (osk.hidden) return; osk.hidden = true; oskFor = null; if (document.activeElement && document.activeElement.matches('#sq,#mq')) document.activeElement.blur(); }
scr.addEventListener('focusin', (e) => { if (e.target.matches('#sq,#mq')) { e.target.setAttribute('inputmode', 'none'); oskShow(e.target.id); } });
scr.addEventListener('pointerdown', (e) => { if (!osk.hidden && !e.target.closest('#osk,.search')) oskHide(); }, true);
osk.addEventListener('pointerdown', (e) => {
  e.preventDefault(); // поле поиска не теряет фокус
  const b = e.target.closest('[data-k]'); if (!b) return;
  b.classList.add('dn'); setTimeout(() => b.classList.remove('dn'), 130);
  const k = b.dataset.k, el = oskFor && document.getElementById(oskFor);
  if (k === 'ok' || !el) { oskHide(); return; }
  const v = el.value;
  const nv = k === 'bs' ? v.slice(0, -1) : k === 'clr' ? '' : (v.length < (el.maxLength > 0 ? el.maxLength : 60) ? v + k : v);
  if (nv === v) return;
  el.value = nv; el.dispatchEvent(new Event('input', { bubbles: true }));
  if (document.activeElement !== el) el.focus({ preventScroll: true });
});
// Касание клавиши не должно забирать фокус у поля (иначе мигает курсор и прячется подсветка).
osk.addEventListener('mousedown', (e) => e.preventDefault());
osk.addEventListener('touchstart', (e) => e.preventDefault(), { passive: false });

// Мышь тянет как палец; горизонтальное движение — смена раздела. Касание прокручивает нативно.
let drag = null; const vw = $('#views');
vw.addEventListener('pointerdown', (e) => {
  if (e.button > 0 || e.target.closest('input')) return; const cur = V(st.cur);
  drag = { id: e.pointerId, type: e.pointerType, x: e.clientX, y: e.clientY, hs: e.target.closest('.hs'), vs: e.target.closest('.plist') || cur, mode: null, view: cur };
  drag.sl = drag.hs ? drag.hs.scrollLeft : 0; drag.st = drag.vs.scrollTop;
});
window.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return; const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
  if (!drag.mode) { if (Math.hypot(dx, dy) < 8) return; drag.mode = Math.abs(dx) > Math.abs(dy) ? (drag.hs && drag.hs.scrollWidth > drag.hs.clientWidth ? 'hs' : 'swipe') : 'v'; if (drag.mode === 'swipe') drag.view.style.transition = 'none'; }
  if (drag.mode === 'swipe') { const i = NAV.findIndex((n) => n.v === st.cur), edge = (dx > 0 && i === 0) || (dx < 0 && i === NAV.length - 1); drag.view.style.transform = `translateX(${dx * (edge ? 0.12 : 0.35)}px)`; drag.view.style.opacity = String(1 - Math.min(0.5, Math.abs(dx) / 900)); }
  else if (drag.type === 'mouse') { if (drag.mode === 'hs') drag.hs.scrollLeft = drag.sl - dx; else drag.vs.scrollTop = drag.st - dy; }
});
function endDrag(e, cancel) {
  if (!drag || e.pointerId !== drag.id) return; const dx = e.clientX - drag.x, d = drag; drag = null; if (!d.mode) return;
  suppress = true; setTimeout(() => { suppress = false; }, 80);
  if (d.mode === 'swipe') { d.view.style.transition = ''; d.view.style.opacity = ''; const i = NAV.findIndex((n) => n.v === st.cur), j = i + (dx < 0 ? 1 : -1); if (!cancel && Math.abs(dx) > 80 && j >= 0 && j < NAV.length) go(NAV[j].v); else d.view.style.transform = ''; }
}
window.addEventListener('pointerup', (e) => endDrag(e, false));
window.addEventListener('pointercancel', (e) => endDrag(e, true));
scr.addEventListener('dragstart', (e) => e.preventDefault());
// Режим киоска: без контекстного меню и масштабирования.
document.addEventListener('contextmenu', (e) => e.preventDefault());
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });

/* ---------- кнопка окна (только на компьютере) ---------- */
const winBtn = $('#winBtn'), winMenu = $('#winMenu');
const isFs = () => !!document.fullscreenElement;
// Edge в режиме киоска уже во весь экран и свернуть его нельзя — пункт не показываем.
const browserFs = () => !isFs() && screen.width - innerWidth < 2 && screen.height - innerHeight < 2;
function winLabel() { const b = winMenu.querySelector('[data-win=fs]'); b.textContent = isFs() ? 'Свернуть в окно' : 'Во весь экран'; b.hidden = browserFs(); }
if (localStorage.getItem('kompas_exit') === '1') {
  winBtn.hidden = false; ui.classList.add('has-win');
  // Во весь экран — с первого касания (браузер разрешает это только по действию пользователя).
  const autoFs = () => { if (localStorage.getItem('kompas_fs') !== '0' && !isFs() && !browserFs() && document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {}); };
  document.addEventListener('pointerdown', autoFs, { once: true, capture: true });
  winBtn.addEventListener('click', (e) => { e.stopPropagation(); winLabel(); winMenu.hidden = !winMenu.hidden; });
  winMenu.addEventListener('click', async (e) => {
    e.stopPropagation();
    const b = e.target.closest('[data-win]'); if (!b) return;
    if (b.dataset.win === 'fs') {
      try { if (isFs()) { localStorage.setItem('kompas_fs', '0'); await document.exitFullscreen(); } else { localStorage.removeItem('kompas_fs'); await document.documentElement.requestFullscreen(); } } catch { /* браузер не дал */ }
      winMenu.hidden = true;
    } else if (b.dataset.win === 'close') {
      window.close();
      setTimeout(() => { $('#winHint').textContent = 'Браузер не дал закрыть окно — нажмите Alt+F4.'; }, 300);
    }
  });
  document.addEventListener('pointerdown', (e) => { if (!winMenu.hidden && !e.target.closest('#winMenu,#winBtn')) winMenu.hidden = true; });
  document.addEventListener('fullscreenchange', winLabel);
}
// Плитки-кнопки (div с role=button) нажимаются и с клавиатуры.
scr.addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role=button]')) { e.preventDefault(); e.target.click(); } });

document.addEventListener('keydown', (e) => {
  if (!D || e.ctrlKey || e.metaKey || e.altKey) return; resetIdle();
  if (idle.classList.contains('open')) { e.preventDefault(); hideIdle(); return; }
  if ($('#alert').classList.contains('open')) return;
  if (e.key === 'Escape') { if (sheetOpen()) { closeSheet(); e.preventDefault(); } else if (e.target.matches('input')) e.target.blur(); return; }
  if (e.target.matches('input')) return;
  if (sheetOpen()) { if (e.key === 'Tab') { const f = [...$('#pane').querySelectorAll('button')]; const i = f.indexOf(document.activeElement); e.preventDefault(); f.at((i + (e.shiftKey ? -1 : 1) + f.length) % f.length).focus(); } return; }
  const i = NAV.findIndex((n) => n.v === st.cur), v = V(st.cur);
  if (e.key === 'ArrowRight' && i < NAV.length - 1) { go(NAV[i + 1].v); e.preventDefault(); }
  else if (e.key === 'ArrowLeft' && i > 0) { go(NAV[i - 1].v); e.preventDefault(); }
  else if (/^[1-8]$/.test(e.key)) { go(NAV[+e.key - 1].v); e.preventDefault(); }
  else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { v.scrollBy({ top: (e.key === 'ArrowDown' ? 1 : -1) * 90, behavior: 'smooth' }); e.preventDefault(); }
  else if (e.key === 'PageDown' || e.key === 'PageUp') { v.scrollBy({ top: (e.key === 'PageDown' ? 1 : -1) * v.clientHeight * 0.85, behavior: 'smooth' }); e.preventDefault(); }
  else if (e.key === 'Home' || e.key === 'End') { v.scrollTo({ top: e.key === 'Home' ? 0 : v.scrollHeight, behavior: 'smooth' }); e.preventDefault(); }
  else if (e.key === ' ' && !e.target.closest('button')) { v.scrollBy({ top: v.clientHeight * 0.85, behavior: 'smooth' }); e.preventDefault(); }
});

/* ---------- режим ожидания: через N секунд без касаний — сброс к главной ---------- */
let idleT; const idle = $('#idle');
function resetIdle() { clearTimeout(idleT); if (D) idleT = setTimeout(showIdle, (D.settings.idleSeconds || 60) * 1000); }
function showIdle() {
  oskHide();
  closeSheet(); Object.assign(st, { q: '', mq: '', target: null, dep: 'all', cat: 'all', bShift: null, bKind: null, floor: D.panel.floor });
  setLang('kz');
  ui.classList.remove('big'); renderAll(); tick(); idle.classList.add('open');
}
function hideIdle() { idle.classList.remove('open'); go('home'); document.querySelectorAll('.view').forEach((v) => { v.scrollTop = 0; }); resetIdle(); }
idle.addEventListener('click', hideIdle);
scr.addEventListener('pointerdown', resetIdle); scr.addEventListener('wheel', resetIdle, { passive: true });

/* ---------- запуск ---------- */
document.querySelectorAll('.view').forEach((v) => { v.inert = !v.classList.contains('on'); });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/panel/sw.js', { scope: '/panel/' }).catch(() => {});
if (!token) {
  fatal('Панель не зарегистрирована', 'Откройте на этом экране ссылку из админки (раздел «Панели»): <code>/panel/?t=…</code>');
} else {
  try { const c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (c && c.bundle) { offset = c.offset || 0; lastSync = c.at; apply(c.bundle); } } catch { /* кэш повреждён */ }
  if (!D) fatal('Загрузка…', '');
  loadBundle().then(connect);
}
setInterval(tick, 1000);
})();
