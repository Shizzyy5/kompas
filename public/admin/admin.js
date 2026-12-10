/* Компас — админ-панель (без сборки, чистый JS). Все данные из API экранируются перед выводом. */
(() => {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const app = $('#app');
const S = { user: null, perms: [], ref: {} };
const DAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб'];
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => iso(new Date());
const COMMON_SUBJECTS = ['Математика', 'Алгебра', 'Геометрия', 'Русский язык', 'Литература', 'Казахский язык', 'Казахская литература', 'Английский язык', 'История Казахстана', 'Всемирная история', 'География', 'Биология', 'Химия', 'Физика', 'Информатика', 'Физкультура', 'Музыка', 'Художественный труд', 'Познание мира', 'Литературное чтение', 'Основы права', 'НВП'];

/* ---------- API ---------- */
async function api(method, path, body, raw) {
  const opt = { method, headers: { 'X-Kompas': '1' }, credentials: 'same-origin' };
  if (raw) { opt.body = raw; opt.headers['Content-Type'] = 'application/octet-stream'; }
  else if (body !== undefined) { opt.body = JSON.stringify(body); opt.headers['Content-Type'] = 'application/json'; }
  const r = await fetch(path, opt);
  let j = null; try { j = await r.json(); } catch { /* пустой ответ */ }
  if (r.status === 401 && !path.startsWith('/api/auth/login') && !path.startsWith('/api/auth/2fa') && !path.startsWith('/api/auth/password')) { S.user = null; renderLogin(); throw new Error('Нужно войти'); }
  if (r.status === 403 && j && j.details && j.details.mustChange) { renderMustChange(); throw new Error('Нужно войти'); }
  if (!r.ok) { const e = new Error((j && j.error) || `Ошибка ${r.status}`); e.details = j && j.details; throw e; }
  return j;
}
let toastT;
function toast(msg, err) { const t = $('#toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : ''); clearTimeout(toastT); toastT = setTimeout(() => { t.className = ''; }, err ? 5000 : 2500); }
const fail = (e) => { if (e.message !== 'Нужно войти') toast(e.message, true); };
// Свои окна вместо confirm/prompt: системные не работают во встроенных окнах и выглядят чужими.
// ask(текст) → true/false; ask(текст, { input: true, value }) → строка или null.
function ask(text, { input = false, value = '', ok = 'Да', cancel = 'Отмена', password = false } = {}) {
  return new Promise((res) => {
    const w = document.createElement('div');
    w.className = 'modal';
    w.innerHTML = `<form class="card ask" novalidate><p class="askt">${esc(text)}</p>${input ? `<input class="askin" value="${esc(value)}" autocomplete="${password ? 'current-password' : 'off'}"${password ? ' type="password"' : ''}>` : ''}<div class="row end" style="margin-top:16px"><button type="button" class="btn ghost" data-no>${esc(cancel)}</button><button class="btn pri" type="submit">${esc(ok)}</button></div></form>`;
    document.body.appendChild(w);
    const inp = w.querySelector('.askin');
    const done = (v) => { w.remove(); document.removeEventListener('keydown', key, true); res(v); };
    const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(input ? null : false); } };
    document.addEventListener('keydown', key, true);
    w.querySelector('form').addEventListener('submit', (e) => { e.preventDefault(); done(input ? inp.value : true); });
    w.addEventListener('click', (e) => { if (e.target === w || e.target.closest('[data-no]')) done(input ? null : false); });
    (inp || w.querySelector('[type=submit]')).focus(); if (inp) inp.select();
  });
}
// Адрес картинки плана этажа (онлайн-версия подменяет его на свой).
const planUrl = (p) => (window.KompasPlanUrl ? window.KompasPlanUrl(p) : '/plans/' + p);
const can = (p) => S.perms.includes(p);
// Ссылка для панелей: если админку открыли на самом сервере (localhost), панелям нужен адрес компьютера в сети.
const panelBase = () => S.lanBase || location.origin;

/* ---------- вход ---------- */
function renderLogin() {
  app.innerHTML = `<div class="login"><form class="card" id="lf"><h1>Компас</h1><p class="lead">Вход в админ-панель школы</p>
  <div class="form" style="grid-template-columns:1fr"><label class="f">Логин<input name="login" autocomplete="username" required maxlength="40"></label>
  <label class="f">Пароль<input name="password" type="password" autocomplete="current-password" required maxlength="200"></label>
  <button class="btn pri" type="submit">Войти</button></div></form></div>`;
  $('#lf').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = new FormData(e.target);
    try {
      const r = await api('POST', '/api/auth/login', { login: f.get('login'), password: f.get('password') });
      if (r && r.need2fa) renderCode(r.ticket); else await boot();
    } catch (err) { toast(err.message, true); }
  });
  $('#lf input').focus();
}
// Второй шаг входа: код из приложения на телефоне (или резервный код).
function renderCode(ticket) {
  app.innerHTML = `<div class="login"><form class="card" id="cf"><h1>Компас</h1><p class="lead">Введите 6 цифр из приложения-аутентификатора на телефоне. Нет телефона — введите один из резервных кодов.</p>
  <div class="form" style="grid-template-columns:1fr"><label class="f">Код<input name="code" autocomplete="one-time-code" inputmode="numeric" required maxlength="12" style="font-size:22px;letter-spacing:.2em"></label>
  <button class="btn pri" type="submit">Войти</button><button class="btn ghost" type="button" id="back">Назад</button></div></form></div>`;
  $('#back').addEventListener('click', renderLogin);
  $('#cf').addEventListener('submit', async (e) => {
    e.preventDefault();
    try { await api('POST', '/api/auth/2fa', { ticket, code: e.target.code.value }); await boot(); }
    catch (err) { toast(err.message, true); if (/Войдите снова|вышло|Слишком/.test(err.message)) renderLogin(); else { e.target.code.value = ''; e.target.code.focus(); } }
  });
  $('#cf input').focus();
}
// Пароль выдан установщиком или администратором: пока не придуман свой, админка закрыта.
const PW_HINT = 'Не короче 12 символов, буквы и цифры, без логина. Надёжно и легко запомнить: три-четыре несвязанных слова и число, например «Алма-Кітап-Тау-2026».';
function renderMustChange() {
  app.innerHTML = `<div class="login"><form class="card" id="mf"><h1>Придумайте свой пароль</h1><p class="lead">Пароль, с которым вы вошли, временный. Чтобы продолжить, задайте свой — его будете знать только вы.</p>
  <div class="form" style="grid-template-columns:1fr"><label class="f">Временный пароль<input name="current" type="password" autocomplete="current-password" required></label>
  <label class="f">Новый пароль<input name="next" type="password" autocomplete="new-password" required minlength="12"></label>
  <label class="f">Новый пароль ещё раз<input name="next2" type="password" autocomplete="new-password" required minlength="12"></label>
  <p class="muted small" style="margin:0">${esc(PW_HINT)}</p>
  <button class="btn pri" type="submit">Сохранить и войти</button><button class="btn ghost" type="button" id="out">Выйти</button></div></form></div>`;
  $('#out').addEventListener('click', async () => { try { await api('POST', '/api/auth/logout', {}); } catch { /* уже вышли */ } S.user = null; renderLogin(); });
  $('#mf').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = e.target;
    if (f.next.value !== f.next2.value) { toast('Новые пароли не совпадают', true); return; }
    try { await api('POST', '/api/auth/password', { current: f.current.value, next: f.next.value }); toast('Пароль сохранён'); await boot(); }
    catch (err) { toast(err.message, true); }
  });
  $('#mf input').focus();
}

/* ---------- каркас ---------- */
const NAV = [
  ['overview', 'Обзор', null], ['rooms', 'Карта школы', 'schedule'], ['teachers', 'Учителя', 'schedule'], ['info', 'О школе', 'content'],
  ['timetable', 'Расписание', 'schedule'], ['subs', 'Замены', 'schedule'], ['bells', 'Звонки и особые дни', 'schedule'], ['classes', 'Классы', 'schedule'],
  ['news', 'Объявления', 'content'], ['menu', 'Столовая', 'content'], ['import', 'Импорт из журнала', 'import'],
  ['panels', 'Панели', 'panels'], ['users', 'Пользователи', 'users'], ['audit', 'Журнал действий', 'audit'], ['settings', 'Настройки', null]];
const ROLE = { admin: 'Администратор', zavuch: 'Завуч', editor: 'Редактор' };

function shell(active) {
  app.innerHTML = `<div class="layout"><nav class="side" aria-label="Разделы"><div class="logo"><svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="18" fill="#fff" stroke="#dfe7fb" stroke-width="1.5"/><path d="M20 6l4.5 14L20 34l-4.5-14z" fill="#2f6bff"/><path d="M20 20h4.5L20 34z" fill="#10204a"/></svg><div>Компас<small>админ-панель</small></div></div>
  ${NAV.filter(([, , p]) => !p || can(p)).map(([k, l]) => `<a href="#/${k}" class="${k === active ? 'on' : ''}">${esc(l)}</a>`).join('')}
  <div class="me"><b>${esc(S.user.name)}</b>${esc(ROLE[S.user.role] || '')} · <a href="#" id="logout">выйти</a></div></nav><main id="main"></main></div>`;
  $('#logout').addEventListener('click', async (e) => { e.preventDefault(); await api('POST', '/api/auth/logout', {}).catch(() => {}); S.user = null; renderLogin(); });
  return $('#main');
}

async function loadRef(...names) {
  await Promise.all(names.map(async (n) => { S.ref[n] = await api('GET', `/api/admin/e/${n}`); }));
}
const tName = (id) => { const t = (S.ref.teachers || []).find((x) => x.id === id); return t ? t.full_name : ''; };
const cName = (id) => { const c = (S.ref.classes || []).find((x) => x.id === id); return c ? c.grade + c.letter : ''; };
const teacherOptions = (sel, empty = '— не указан —') => `<option value="">${esc(empty)}</option>` + (S.ref.teachers || []).map((t) => `<option value="${t.id}" ${t.id === sel ? 'selected' : ''}>${esc(t.full_name)}</option>`).join('');
const classOptions = (sel) => (S.ref.classes || []).map((c) => `<option value="${c.id}" ${c.id === sel ? 'selected' : ''}>${esc(c.grade + c.letter)}</option>`).join('');

/* ---------- маршрутизация ---------- */
const SCREENS = {};
async function route() {
  if (!S.user) return;
  const key = (location.hash.replace(/^#\//, '') || 'overview').split('?')[0];
  if (S.skipRoute) { S.skipRoute = false; return; }
  if (S.guard && S.guard() && !await ask('Есть несохранённые изменения на карте. Уйти без сохранения?')) { S.skipRoute = true; history.back(); return; }
  S.guard = null;
  const item = NAV.find(([k]) => k === key);
  if (!item || (item[2] && !can(item[2]))) { location.hash = '#/overview'; return; }
  if (key === 'panels' && S.lanBase === undefined) {
    S.lanBase = null;
    try { const { ips } = await api('GET', '/api/admin/lan'); if (['localhost', '127.0.0.1', '[::1]'].includes(location.hostname) && ips.length) S.lanBase = `${location.protocol}//${ips[0]}${location.port ? ':' + location.port : ''}`; } catch { /* нет прав или сети */ }
  }
  const main = shell(key);
  main.innerHTML = '<p class="muted">Загрузка…</p>';
  try { await SCREENS[key](main); } catch (e) { fail(e); main.innerHTML = `<p class="muted">Не удалось загрузить: ${esc(e.message)}</p>`; }
}
window.addEventListener('hashchange', route);

/* ---------- обзор и экстренный режим ---------- */
const ALERTS = [['evac', 'Эвакуация', 'danger'], ['shelter', 'Укрыться в помещении', 'danger'], ['drill', 'Учебная тревога', 'dark'], ['info', 'Важное сообщение', 'pri']];
SCREENS.overview = async (m) => {
  const o = await api('GET', '/api/admin/overview');
  const a = o.alert || {};
  const online = o.panels.filter((p) => p.online).length;
  m.innerHTML = `<h1>${esc(o.school || 'Обзор')}</h1><p class="lead">Изменения появляются на панелях в течение нескольких секунд.</p>
  ${o.demo ? `<div class="card demo"><h2>Сейчас в программе пример школы</h2><p>Учителя, классы, расписание, карта и меню — примерные, чтобы было видно, как всё работает. Замените их данными своей школы: учителей и расписание — в разделах слева или одним файлом через «Импорт из журнала», карту — в «Карта школы» (загрузите план своего здания).</p>${S.user.role === 'admin' ? '<div class="row"><button class="btn danger" id="resetDemo">Начать с чистого листа</button><span class="muted small">Удалит пример: учителей, классы, расписание, замены, карту, объявления и меню. Звонки, панели и пользователи останутся.</span></div>' : ''}</div>` : ''}
  ${can('alert') ? `<div class="alertbox ${a.active ? 'on' : ''}">${a.active
    ? `<h2>Включено: ${esc(a.title)}</h2><p>${esc(a.text || '')}</p><p class="muted small">Включил(а) ${esc(a.by || '')} в ${esc(new Date(a.startedAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }))}. Все панели показывают оповещение поверх любого экрана.</p><button class="btn" id="alOff">Отключить оповещение</button>`
    : `<h2>Экстренный режим</h2><p class="muted small">Все панели школы сразу покажут оповещение и маршрут к ближайшему выходу. Действие записывается в журнал.</p>
       <label class="f" style="margin:10px 0">Текст для экрана (необязательно)<input id="alText" maxlength="400" placeholder="Например: Пожарная тревога. Выходите через главный вход."></label>
       <div class="row">${ALERTS.map(([k, l, c]) => `<button class="btn ${c}" data-alert="${k}">${esc(l)}</button>`).join('')}</div>`}</div>` : ''}
  <div class="card"><div class="stats">${[['Учителей', o.counts.teachers, 'teachers'], ['Классов', o.counts.classes, 'classes'], ['Уроков в неделю', o.counts.lessons, 'timetable'], ['Помещений', o.counts.rooms, 'rooms'], ['Объявлений', o.counts.news, 'news'], ['Панелей на связи', `${online} из ${o.counts.panels}`, 'panels']].map(([l, v, k]) => { const p = NAV.find((n) => n[0] === k)?.[2]; return !p || can(p) ? `<a class="stat" href="#/${k}"><b>${esc(v)}</b><span>${esc(l)}</span></a>` : `<div class="stat"><b>${esc(v)}</b><span>${esc(l)}</span></div>`; }).join('')}</div></div>
  <div class="card"><h2>Панели</h2>${o.panels.length ? `<table class="t"><tr><th>Панель</th><th>Этаж</th><th>Связь</th></tr>${o.panels.map((p) => `<tr><td>${esc(p.name)}</td><td>${p.floor}</td><td>${p.online ? '<span class="tag ok">на связи</span>' : `<span class="tag warn">нет связи</span> <span class="muted small">${p.last_seen ? 'с ' + esc(new Date(p.last_seen).toLocaleString('ru-RU')) : 'ещё не подключалась'}</span>`}</td></tr>`).join('')}</table>` : '<p class="muted">Панелей пока нет.</p>'}</div>`;
  $$('[data-alert]', m).forEach((b) => b.addEventListener('click', async () => {
    const kind = b.dataset.alert, label = ALERTS.find((x) => x[0] === kind)[1];
    if (!await ask(`Включить «${label}» на всех панелях школы?`)) return;
    try { await api('POST', '/api/admin/alert', { active: true, kind, text: $('#alText').value }); toast('Оповещение включено'); route(); } catch (e) { fail(e); }
  }));
  $('#resetDemo', m)?.addEventListener('click', async () => {
    const w = await ask('Будут удалены учителя, классы, расписание, замены, карта, объявления и меню. Звонки, панели и пользователи останутся.\n\nЧтобы подтвердить, введите слово УДАЛИТЬ', { input: true, ok: 'Удалить' });
    if (w === null) return;
    try { await api('POST', '/api/admin/reset', { confirm: w.trim().toUpperCase() }); toast('Готово: можно заполнять своими данными'); route(); } catch (e) { fail(e); }
  });
  $('#alOff', m)?.addEventListener('click', async () => {
    if (!await ask('Отключить оповещение на всех панелях?')) return;
    try { await api('POST', '/api/admin/alert', { active: false }); toast('Оповещение отключено'); route(); } catch (e) { fail(e); }
  });
};

/* ---------- расписание класса ---------- */
SCREENS.timetable = async (m) => {
  await loadRef('classes', 'teachers', 'rooms');
  if (!S.ref.classes.length) { m.innerHTML = '<h1>Расписание</h1><p class="lead">Сначала добавьте классы.</p>'; return; }
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const classId = Number(q.get('c')) || S.ref.classes[0].id;
  const cls = S.ref.classes.find((c) => c.id === classId) || S.ref.classes[0];
  const lessons = await api('GET', `/api/admin/timetable/${cls.id}`);
  const subjects = [...new Set([...COMMON_SUBJECTS, ...lessons.map((l) => l.subject)])];
  let sat = lessons.some((l) => l.day === 5);
  let rows = Math.max(7, ...lessons.map((l) => l.num));
  const at = (d, n) => lessons.find((l) => l.day === d && l.num === n);
  const roomCodes = S.ref.rooms.filter((r) => r.kind !== 'stair' && r.kind !== 'exit').map((r) => r.code);
  const draw = () => {
    const days = sat ? 6 : 5;
    m.innerHTML = `<h1>Расписание</h1><p class="lead">Пустой предмет — урока нет. Учитель подставит свой кабинет, если поле кабинета пустое.</p>
    <div class="card"><div class="row"><label class="f">Класс<select id="cls">${classOptions(cls.id)}</select></label><span class="sp"></span>
    <label class="row small"><input type="checkbox" id="sat" ${sat ? 'checked' : ''}> Суббота</label>
    <button class="btn ghost" id="addRow">+ строка</button><button class="btn pri" id="save">Сохранить</button></div></div>
    <div class="card tw"><table class="tt"><colgroup><col class="nc">${DAYS.slice(0, days).map(() => '<col>').join('')}</colgroup><tr><th></th>${DAYS.slice(0, days).map((d) => `<th>${d}</th>`).join('')}</tr>
    ${Array.from({ length: rows }, (_, i) => i + 1).map((n) => `<tr><td class="n">${n}</td>${DAYS.slice(0, days).map((_, d) => { const l = at(d, n) || {}; return `<td><div class="cell ${l.subject ? '' : 'empty'}" data-d="${d}" data-n="${n}"><input list="subj" placeholder="предмет" value="${esc(l.subject || '')}" maxlength="80" data-k="subject"><select data-k="teacher_id">${teacherOptions(l.teacher_id ?? null, '— учитель —')}</select><input list="roomsl" placeholder="кабинет" value="${esc(l.room || '')}" maxlength="40" data-k="room"></div></td>`; }).join('')}</tr>`).join('')}</table></div>
    <datalist id="subj">${subjects.map((s) => `<option value="${esc(s)}">`).join('')}</datalist><datalist id="roomsl">${roomCodes.map((s) => `<option value="${esc(s)}">`).join('')}</datalist>`;
    $('#cls').addEventListener('change', (e) => { location.hash = `#/timetable?c=${e.target.value}`; });
    $('#sat').addEventListener('change', (e) => { collect(); sat = e.target.checked; draw(); });
    $('#addRow').addEventListener('click', () => { collect(); rows = Math.min(10, rows + 1); draw(); });
    $('#save').addEventListener('click', save);
    $$('.cell select', m).forEach((s) => s.addEventListener('change', () => {
      const cell = s.closest('.cell'), room = $('[data-k=room]', cell), t = S.ref.teachers.find((x) => x.id === Number(s.value));
      if (t && !room.value) room.value = t.room || '';
    }));
    $$('.cell input[data-k=subject]', m).forEach((i) => i.addEventListener('input', () => i.closest('.cell').classList.toggle('empty', !i.value.trim())));
  };
  const collect = () => {
    lessons.length = 0;
    $$('.cell', m).forEach((c) => {
      const subject = $('[data-k=subject]', c).value.trim(); if (!subject) return;
      lessons.push({ day: +c.dataset.d, num: +c.dataset.n, subject, teacher_id: $('[data-k=teacher_id]', c).value ? Number($('[data-k=teacher_id]', c).value) : null, room: $('[data-k=room]', c).value.trim() });
    });
  };
  const save = async () => {
    collect();
    try { const r = await api('PUT', `/api/admin/timetable/${cls.id}`, { lessons }); toast(`Сохранено: ${r.count} уроков`); } catch (e) { fail(e); }
  };
  draw();
};

/* ---------- замены ---------- */
SCREENS.subs = async (m) => {
  await loadRef('classes', 'teachers');
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(q.get('d') || '') ? q.get('d') : today();
  const list = await api('GET', `/api/admin/e/substitutions?from=${date}&to=${date}`);
  const dow = (new Date(date + 'T12:00:00').getDay() + 6) % 7;
  m.innerHTML = `<h1>Замены</h1><p class="lead">Замены сразу видны на панелях в расписании класса: «Замена: … вместо …».</p>
  <div class="card"><div class="row"><label class="f">Дата<input type="date" id="dt" value="${date}"></label><span class="muted small" style="align-self:flex-end;padding-bottom:9px">${DAYS[dow] || 'Вс'}</span></div></div>
  <div class="card"><h2>Добавить замену</h2><form id="sf" class="form">
   <label class="f">Класс<select name="class_id" required>${classOptions(null)}</select></label>
   <label class="f">Урок №<input name="num" type="number" min="1" max="10" value="1" required></label>
   <label class="f">Учитель на замену<select name="teacher_id">${teacherOptions(null)}</select></label>
   <label class="f">Предмет<input name="subject" maxlength="80"></label>
   <label class="f">Кабинет<input name="room" maxlength="40"></label>
   <label class="f">Примечание<input name="note" maxlength="160" placeholder="необязательно"></label>
   <label class="row small wide"><input type="checkbox" name="cancelled"> Урок отменён</label>
   <p class="muted small wide" id="orig"></p>
   <div class="wide row end"><button class="btn pri" type="submit">Добавить</button></div></form></div>
  <div class="card"><h2>Замены на ${esc(new Date(date + 'T12:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' }))}</h2>${list.length ? `<div class="tw"><table class="t"><tr><th>Класс</th><th>Урок</th><th>Что</th><th>Учитель</th><th>Кабинет</th><th>Примечание</th><th></th></tr>${list.map((s) => `<tr><td>${esc(cName(s.class_id))}</td><td>${s.num}</td><td>${s.cancelled ? '<span class="tag bad">отменён</span>' : esc(s.subject)}</td><td>${esc(tName(s.teacher_id))}</td><td>${esc(s.room)}</td><td>${esc(s.note)}</td><td class="act"><button class="btn sm ghost" data-del="${s.id}">Удалить</button></td></tr>`).join('')}</table></div>` : '<p class="muted">На эту дату замен нет.</p>'}</div>`;
  $('#dt').addEventListener('change', (e) => { location.hash = `#/subs?d=${e.target.value}`; });
  const f = $('#sf');
  let orig = [];
  const showOrig = async () => {
    const cid = Number(f.class_id.value), num = Number(f.num.value);
    if (!cid) return;
    orig = await api('GET', `/api/admin/timetable/${cid}`).catch(() => []);
    const l = orig.find((x) => x.day === dow && x.num === num);
    $('#orig').textContent = l ? `По расписанию: ${l.subject}${l.teacher_id ? ', ' + tName(l.teacher_id) : ''}${l.room ? ', каб. ' + l.room : ''}` : 'По расписанию в этот день такого урока нет — он будет добавлен.';
    if (l) { f.subject.value = l.subject; if (!f.room.value) f.room.value = l.room || ''; }
  };
  f.class_id.addEventListener('change', () => { f.room.value = ''; showOrig(); });
  f.num.addEventListener('change', () => { f.room.value = ''; showOrig(); });
  f.teacher_id.addEventListener('change', () => { const t = S.ref.teachers.find((x) => x.id === Number(f.teacher_id.value)); if (t && t.room && !f.room.value) f.room.value = t.room; });
  showOrig();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api('POST', '/api/admin/e/substitutions', { date, class_id: f.class_id.value, num: f.num.value, teacher_id: f.teacher_id.value || null, subject: f.subject.value, room: f.room.value, note: f.note.value, cancelled: f.cancelled.checked ? 1 : 0 });
      toast('Замена добавлена'); route();
    } catch (err) { fail(err); }
  });
  $$('[data-del]', m).forEach((b) => b.addEventListener('click', async () => { if (!await ask('Удалить замену?')) return; try { await api('DELETE', `/api/admin/e/substitutions/${b.dataset.del}`); route(); } catch (e) { fail(e); } }));
};

/* ---------- карта школы: редактор ---------- */
// План этажа (картинка школы) + помещения-прямоугольники + линии коридоров (по ним панель строит маршруты)
// + места панелей. Ширина плана — 1000 единиц, высота — по пропорциям картинки.
const TOOLS = [
  ['sel', 'Выбрать', 'Щёлкните помещение, чтобы изменить его. Тяните — передвинуть, за уголок — изменить размер. Оранжевые точки коридора тоже можно тянуть.'],
  ['room', '+ Помещение', 'Обведите помещение на плане: нажмите в одном углу и тяните до противоположного.'],
  ['path', 'Коридор', 'Ставьте точки щелчками вдоль коридоров — по этим линиям панель строит маршруты. Начните с оранжевой точки или с линии, чтобы сделать ответвление. Esc или двойной щелчок — закончить линию.'],
  ['erase', 'Стереть коридор', 'Щёлкните по линии коридора, чтобы удалить этот отрезок.'],
  ['panel', 'Где панель', 'Щёлкните на плане там, где висит панель — там будет «Вы здесь» и начало маршрутов.'],
  ['test', 'Проверить маршрут', 'Щёлкните помещение — покажем маршрут от панели так, как его увидят на экране.'],
];
const clampN = (v, a, b) => Math.max(a, Math.min(b, v));
const snap5 = (v) => Math.round(v / 5) * 5;

async function normalizePlan(file) {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) throw new Error('PDF не подходит. Откройте план и сохраните страницу как картинку JPG или PNG (или сделайте снимок экрана).');
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error('Не удалось открыть картинку. Нужен файл JPG или PNG.'); }
  // Уменьшаем до 2400 точек по длинной стороне: план остаётся чётким, а панели грузят его быстро.
  const k = Math.min(1, 2400 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(bmp, 0, 0, c.width, c.height);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('Не удалось подготовить картинку'))), 'image/jpeg', 0.9));
}

SCREENS.rooms = async (m) => {
  const E = { data: await api('GET', '/api/admin/map'), tool: 'sel', sel: null, dirty: false, chain: null, hover: null, drag: null, test: null, panelId: null };
  const want = Number(new URLSearchParams(location.hash.split('?')[1] || '').get('f'));
  let W;
  const floorOf = (n) => E.data.floors.find((f) => f.num === n);
  const load = (num) => {
    const f = floorOf(num) || { num, name: '', plan: null, h: 400, paths: [] };
    W = { num, name: f.name, plan: f.plan, h: f.h, paths: f.paths.map((s) => s.slice()), rooms: E.data.rooms.filter((r) => r.floor === num).map((r) => ({ ...r })), panels: E.data.panels.map((p) => ({ ...p })) };
    E.sel = null; E.chain = null; E.test = null; E.dirty = false;
    if (!E.panelId || !W.panels.some((p) => p.id === E.panelId)) E.panelId = (W.panels.find((p) => p.floor === num) || W.panels[0] || {}).id ?? null;
  };
  load(floorOf(want) ? want : E.data.floors[0]?.num ?? 1);
  S.guard = () => E.dirty;
  const setDirty = () => { E.dirty = true; $('#saveBar').hidden = false; };

  m.innerHTML = `<h1>Карта школы</h1><p class="lead">Загрузите план этажа (фото или скан плана эвакуации), обведите на нём помещения и нарисуйте линии коридоров — по ним панель строит маршруты. Лестница с одинаковым кодом на разных этажах (например «А») соединяет этажи.</p>
  <div class="card"><div class="row" id="flTabs"></div></div>
  <div class="mapgrid"><div class="card"><div class="row tools" id="tools"></div><p class="muted small" id="help"></p><div class="edwrap"><svg id="ed" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Редактор плана этажа"></svg></div>
    <div class="row" style="margin-top:12px"><label class="f" style="min-width:200px">Название этажа<input id="flName" maxlength="40" placeholder="например: 1 этаж"></label>
    <label class="btn ghost sm filebtn">Загрузить план (JPG, PNG)<input type="file" id="planFile" accept="image/jpeg,image/png,image/webp,image/heic,.jpg,.jpeg,.png"></label>
    <button class="btn ghost sm" id="planDel">Убрать картинку</button><span class="sp"></span><button class="btn ghost sm" id="flDel">Удалить этаж</button></div></div>
  <div class="card mside" id="mside"></div></div>
  <div class="savebar" id="saveBar" hidden><span>Есть несохранённые изменения на этом этаже</span><span class="sp"></span><button class="btn ghost" id="undoAll">Отменить</button><button class="btn pri" id="saveFl">Сохранить этаж</button></div>`;
  const svg = $('#ed', m);

  const tabs = () => {
    $('#flTabs').innerHTML = E.data.floors.map((f) => `<button class="btn sm ${f.num === W.num ? 'pri' : 'ghost'}" data-fl="${f.num}">${esc(f.name || f.num + ' этаж')}</button>`).join('') + '<button class="btn sm ghost" id="flAdd">+ этаж</button>';
    $('#flName').value = W.name; $('#planDel').hidden = !W.plan; $('#saveBar').hidden = !E.dirty;
  };
  const tools = () => {
    $('#tools').innerHTML = TOOLS.map(([k, l]) => `<button class="btn sm ${E.tool === k ? 'on' : 'ghost'}" data-tool="${k}">${l}</button>`).join('');
    const t = TOOLS.find((x) => x[0] === E.tool);
    let help = t[2];
    if ((E.tool === 'panel' || E.tool === 'test') && !W.panels.length) help = 'Сначала добавьте панель в разделе «Панели».';
    if (E.tool === 'test' && E.test) help = E.test;
    if (!W.paths.length && E.tool !== 'path' && W.rooms.length) help += ' На этаже ещё нет линий коридоров — без них маршрут пойдёт по прямой.';
    $('#help').textContent = help;
    svg.style.cursor = E.tool === 'sel' ? 'default' : 'crosshair';
  };

  const draw = () => {
    svg.setAttribute('viewBox', `0 0 1000 ${W.h}`);
    let h = W.plan ? `<image href="${esc(planUrl(W.plan))}" x="0" y="0" width="1000" height="${W.h}" preserveAspectRatio="none"/>` : `<rect x="0" y="0" width="1000" height="${W.h}" fill="#eef3fc"/>`;
    if (!W.plan && W.paths.length) h += `<path class="ecor" d="${W.paths.map(([a, b, c, d]) => `M${a} ${b}L${c} ${d}`).join('')}"/>`;
    W.rooms.forEach((r, i) => {
      h += `<rect class="erm ${r.kind} ${E.sel === r ? 'on' : ''}" data-ri="${i}" x="${r.x}" y="${r.y}" width="${r.w}" height="${r.h}" rx="6"/>`;
      const lab = (r.kind === 'stair' ? 'лестн. ' : '') + (r.label || r.code);
      h += `<text class="elab" x="${r.x + r.w / 2}" y="${r.y + r.h / 2 + 6}" text-anchor="middle" font-size="${clampN(Math.floor(r.w / Math.max(3, lab.length) * 1.5), 10, 20)}">${esc(lab)}</text>`;
    });
    W.paths.forEach(([a, b, c, d], i) => { h += `<line class="eline" x1="${a}" y1="${b}" x2="${c}" y2="${d}"/>`; if (E.tool === 'erase') h += `<line class="ehit" data-si="${i}" x1="${a}" y1="${b}" x2="${c}" y2="${d}"/>`; });
    const vs = new Map(); W.paths.forEach(([a, b, c, d]) => { vs.set(a + ',' + b, [a, b]); vs.set(c + ',' + d, [c, d]); });
    for (const [k, [x, y]] of vs) h += `<circle class="evx" data-vx="${k}" cx="${x}" cy="${y}" r="7"/>`;
    if (E.chain) { h += `<circle class="evx on" cx="${E.chain[0]}" cy="${E.chain[1]}" r="8"/>`; if (E.hover) h += `<line class="eline pv" x1="${E.chain[0]}" y1="${E.chain[1]}" x2="${E.hover[0]}" y2="${E.hover[1]}"/>`; }
    if (E.routeD) h += `<path class="eroute" d="${E.routeD}"/>`;
    for (const p of W.panels.filter((x) => x.floor === W.num)) h += `<g data-pi="${p.id}"><circle class="epn" cx="${p.x}" cy="${p.y}" r="11"/><text class="elab" x="${p.x + 16}" y="${p.y - 12}" font-size="16">${esc(p.name)}</text></g>`;
    if (E.sel && E.tool === 'sel') { const r = E.sel; for (const [k, x, y] of [['nw', r.x, r.y], ['ne', r.x + r.w, r.y], ['sw', r.x, r.y + r.h], ['se', r.x + r.w, r.y + r.h]]) h += `<rect class="ehd" data-h="${k}" x="${x - 7}" y="${y - 7}" width="14" height="14" rx="3"/>`; }
    svg.innerHTML = h;
  };

  const side = () => {
    const box = $('#mside'), r = E.sel;
    if (r) {
      box.innerHTML = `<h2>Помещение</h2><div class="form one">
        <label class="f">Код (номер или название)<input data-k="code" maxlength="40" value="${esc(r.code)}"></label>
        <label class="f">Подпись на плане<input data-k="label" maxlength="40" value="${esc(r.label)}" placeholder="по умолчанию — код"></label>
        <label class="f">Тип<select data-k="kind">${Object.entries(KINDS).map(([k, l]) => `<option value="${k}" ${r.kind === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
        <label class="f">Назначение<input data-k="purpose" maxlength="120" value="${esc(r.purpose)}" placeholder="например: кабинет химии"></label>
        <div class="xy">${['x', 'y', 'w', 'h'].map((k) => `<label class="f">${{ x: 'x', y: 'y', w: 'ширина', h: 'высота' }[k]}<input data-k="${k}" type="number" value="${r[k]}"></label>`).join('')}</div></div>
        ${r.kind === 'stair' ? '<p class="muted small">Лестница соединяет этажи, если на другом этаже есть лестница с тем же кодом.</p>' : ''}
        <div class="row" style="margin-top:12px"><button class="btn ghost sm" id="rmDel">Удалить помещение</button><span class="sp"></span><button class="btn sm" id="rmOk">Готово</button></div>`;
      return;
    }
    const pf = W.panels.filter((p) => p.floor === W.num);
    box.innerHTML = `<h2>Помещения (${W.rooms.length})</h2>${W.rooms.length ? `<input id="rmQ" placeholder="Поиск" style="width:100%;margin-bottom:8px"><div class="rlist">${W.rooms.map((x, i) => `<button class="ri" data-pick="${i}"><b>${esc(x.code)}</b> <span class="muted">${esc(KINDS[x.kind])}${x.purpose ? ' · ' + esc(x.purpose) : ''}</span></button>`).join('')}</div>` : '<p class="muted small">Пока пусто. Выберите «+ Помещение» и обведите кабинет на плане.</p>'}
      <h2 style="margin-top:16px">Панели</h2>${W.panels.length ? `<div class="rlist">${W.panels.map((p) => `<button class="ri ${p.id === E.panelId ? 'on' : ''}" data-pp="${p.id}"><b>${esc(p.name)}</b> <span class="muted">${p.floor === W.num ? 'на этом этаже' : esc((floorOf(p.floor)?.name) || p.floor + ' этаж')}</span></button>`).join('')}</div><p class="muted small">Выберите панель и нажмите «Где панель», затем щёлкните на плане.</p>` : '<p class="muted small">Панелей нет — добавьте в разделе «Панели».</p>'}
      ${pf.length ? '' : ''}`;
  };
  const all = () => { tabs(); tools(); draw(); side(); };
  all();

  // ---------- координаты и привязка ----------
  const pt = (e) => { const p = svg.createSVGPoint(); p.x = e.clientX; p.y = e.clientY; const q = p.matrixTransform(svg.getScreenCTM().inverse()); return [clampN(q.x, 0, 1000), clampN(q.y, 0, W.h)]; };
  const snapPath = (p) => {
    for (const [a, b, c, d] of W.paths) for (const v of [[a, b], [c, d]]) if (Math.hypot(v[0] - p[0], v[1] - p[1]) < 14) return v.slice();
    for (const [a, b, c, d] of W.paths) { const { q } = KompasRoute.proj(p, [a, b], [c, d]); if (Math.hypot(q[0] - p[0], q[1] - p[1]) < 10) return [Math.round(q[0]), Math.round(q[1])]; }
    let [x, y] = p;
    if (E.chain) { const dx = x - E.chain[0], dy = y - E.chain[1]; if (Math.abs(dy) < Math.abs(dx) * 0.15) y = E.chain[1]; else if (Math.abs(dx) < Math.abs(dy) * 0.15) x = E.chain[0]; }
    return [Math.round(x), Math.round(y)];
  };
  const nextCode = () => { const nums = W.rooms.map((r) => parseInt(r.code, 10)).filter((n) => Number.isFinite(n)); let n = nums.length ? Math.max(...nums) + 1 : Math.max(1, W.num) * 100 + 1; while (W.rooms.some((r) => r.code === String(n))) n++; return String(n); };
  const testRoute = (r) => {
    const p = W.panels.find((x) => x.id === E.panelId);
    if (!p) { E.test = 'Нет панели для проверки — добавьте её в разделе «Панели».'; E.routeD = null; return; }
    if (p.floor !== W.num) { E.test = `Панель «${p.name}» на другом этаже. Маршрут на этаж проверяется от лестницы — поставьте панель сюда или проверьте с её этажа.`; E.routeD = null; return; }
    const res = KompasRoute.route(KompasRoute.build(W.paths), [p.x, p.y], r);
    E.routeD = KompasRoute.svgPath(res.pts);
    const scale = S.mapScale || 12, turn = KompasRoute.firstTurn(res.pts);
    E.test = `${r.code}: ${turn ? 'сначала ' + turn + ', ' : ''}≈ ${Math.max(1, Math.round(res.len / scale))} м${res.broken ? '. Линии коридоров не связаны между собой — маршрут пошёл по прямой. Соедините их.' : !W.paths.length ? ' по прямой — нарисуйте линии коридоров.' : '.'}`;
  };

  // ---------- мышь и касания на плане ----------
  svg.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    const p = pt(e), t = e.target;
    if (E.tool === 'sel') {
      if (t.dataset.h && E.sel) E.drag = { k: 'rs', h: t.dataset.h, r: E.sel, o: { ...E.sel } };
      else if (t.dataset.vx) E.drag = { k: 'vx', from: t.dataset.vx.split(',').map(Number) };
      else if (t.closest('[data-pi]')) E.drag = { k: 'pn', p: W.panels.find((x) => x.id === Number(t.closest('[data-pi]').dataset.pi)) };
      else if (t.dataset.ri) { E.sel = W.rooms[Number(t.dataset.ri)]; E.drag = { k: 'mv', r: E.sel, dx: p[0] - E.sel.x, dy: p[1] - E.sel.y }; side(); }
      else { E.sel = null; side(); }
      if (E.drag) svg.setPointerCapture(e.pointerId);
      draw(); return;
    }
    if (E.tool === 'room') { E.drag = { k: 'new', p0: p.map(snap5), r: null }; svg.setPointerCapture(e.pointerId); return; }
    if (E.tool === 'path') {
      const q = snapPath(p);
      if (E.chain && (q[0] !== E.chain[0] || q[1] !== E.chain[1])) { W.paths.push([...E.chain, ...q]); setDirty(); }
      E.chain = q; draw(); return;
    }
    if (E.tool === 'erase' && t.dataset.si) { W.paths.splice(Number(t.dataset.si), 1); setDirty(); draw(); return; }
    if (E.tool === 'panel') {
      const pn = W.panels.find((x) => x.id === E.panelId); if (!pn) return;
      pn.floor = W.num; pn.x = Math.round(p[0]); pn.y = Math.round(p[1]); pn.moved = true; setDirty(); draw(); side(); return;
    }
    if (E.tool === 'test' && t.dataset.ri) { testRoute(W.rooms[Number(t.dataset.ri)]); tools(); draw(); }
  });
  svg.addEventListener('pointermove', (e) => {
    const p = pt(e), d = E.drag;
    if (E.tool === 'path' && E.chain) { E.hover = snapPath(p); draw(); return; }
    if (!d) return;
    if (d.k === 'mv') { d.r.x = clampN(snap5(p[0] - d.dx), 0, 1000 - d.r.w); d.r.y = clampN(snap5(p[1] - d.dy), 0, W.h - d.r.h); }
    if (d.k === 'rs') {
      const o = d.o, X = snap5(p[0]), Y = snap5(p[1]);
      let x1 = o.x, y1 = o.y, x2 = o.x + o.w, y2 = o.y + o.h;
      if (d.h.includes('w')) x1 = Math.min(X, x2 - 10); else x2 = Math.max(X, x1 + 10);
      if (d.h.includes('n')) y1 = Math.min(Y, y2 - 10); else y2 = Math.max(Y, y1 + 10);
      Object.assign(d.r, { x: x1, y: y1, w: x2 - x1, h: y2 - y1 });
    }
    if (d.k === 'vx') {
      const to = [Math.round(p[0]), Math.round(p[1])];
      W.paths = W.paths.map(([a, b, c, dd]) => [...(a === d.from[0] && b === d.from[1] ? to : [a, b]), ...(c === d.from[0] && dd === d.from[1] ? to : [c, dd])]);
      d.from = to;
    }
    if (d.k === 'pn' && d.p) { d.p.x = Math.round(p[0]); d.p.y = Math.round(p[1]); d.p.moved = true; }
    if (d.k === 'new') { const [x0, y0] = d.p0, [x, y] = p.map(snap5); d.r = { x: Math.min(x0, x), y: Math.min(y0, y), w: Math.abs(x - x0), h: Math.abs(y - y0) }; draw(); svg.insertAdjacentHTML('beforeend', `<rect class="erm on" x="${d.r.x}" y="${d.r.y}" width="${d.r.w}" height="${d.r.h}"/>`); return; }
    d.moved = true; draw();
  });
  const endDrag = () => {
    const d = E.drag; E.drag = null; if (!d) return;
    if (d.k === 'new') {
      if (d.r && d.r.w >= 10 && d.r.h >= 10) {
        const r = { id: null, code: nextCode(), label: '', purpose: '', kind: 'room', ...d.r };
        W.rooms.push(r); E.sel = r; E.tool = 'sel'; setDirty(); all();
        const inp = $('#mside [data-k=code]'); inp?.focus(); inp?.select();
      } else draw();
      return;
    }
    if (d.moved) { setDirty(); if (d.k !== 'vx') side(); }
    draw();
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);
  svg.addEventListener('dblclick', () => { if (E.tool === 'path') { E.chain = null; E.hover = null; draw(); } });
  const onKey = (e) => {
    if (!document.body.contains(svg)) { document.removeEventListener('keydown', onKey); return; }
    if (e.target.closest('input,select,textarea')) return;
    if (e.key === 'Escape') { E.chain = null; E.hover = null; if (E.tool === 'sel') { E.sel = null; side(); } draw(); }
    if ((e.key === 'Delete' || e.key === 'Backspace') && E.sel) { e.preventDefault(); W.rooms.splice(W.rooms.indexOf(E.sel), 1); E.sel = null; setDirty(); all(); }
    const mv = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (mv && E.sel) { e.preventDefault(); const s = e.shiftKey ? 10 : 1; E.sel.x = clampN(E.sel.x + mv[0] * s, 0, 1000 - E.sel.w); E.sel.y = clampN(E.sel.y + mv[1] * s, 0, W.h - E.sel.h); setDirty(); draw(); side(); }
  };
  document.addEventListener('keydown', onKey);

  // ---------- боковая панель, этажи, сохранение ----------
  $('#mside').addEventListener('input', (e) => {
    const k = e.target.dataset.k; if (k && E.sel) {
      let v = e.target.value;
      if (['x', 'y', 'w', 'h'].includes(k)) { v = Math.round(Number(v)); if (!Number.isFinite(v)) return; v = k === 'x' ? clampN(v, 0, 1000 - E.sel.w) : k === 'y' ? clampN(v, 0, W.h - E.sel.h) : k === 'w' ? clampN(v, 10, 1000 - E.sel.x) : clampN(v, 10, W.h - E.sel.y); }
      E.sel[k] = v; setDirty(); draw();
    }
    if (e.target.id === 'rmQ') { const q = e.target.value.toLowerCase(); $('#mside [data-pick]').forEach((b) => { b.hidden = q && !b.textContent.toLowerCase().includes(q); }); }
  });
  $('#mside').addEventListener('change', (e) => { if (e.target.dataset.k === 'kind') side(); });
  $('#mside').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.id === 'rmDel') { W.rooms.splice(W.rooms.indexOf(E.sel), 1); E.sel = null; setDirty(); all(); }
    if (b.id === 'rmOk') { E.sel = null; all(); }
    if (b.dataset.pick) { E.sel = W.rooms[Number(b.dataset.pick)]; E.tool = 'sel'; all(); }
    if (b.dataset.pp) { E.panelId = Number(b.dataset.pp); E.tool = 'panel'; all(); }
  });
  $('#tools').addEventListener('click', (e) => { const b = e.target.closest('[data-tool]'); if (!b) return; E.tool = b.dataset.tool; E.chain = null; E.hover = null; E.routeD = null; E.test = null; if (E.tool !== 'sel') E.sel = null; all(); });
  $('#flName').addEventListener('input', (e) => { W.name = e.target.value; setDirty(); });

  const save = async () => {
    const body = { name: W.name, paths: W.paths, rooms: W.rooms.map(({ id, code, label, purpose, kind, x, y, w, h }) => ({ id, code: String(code).trim(), label, purpose, kind, x, y, w, h })), panels: W.panels.filter((p) => p.moved && p.floor === W.num).map(({ id, x, y }) => ({ id, x, y })) };
    E.data = await api('PUT', `/api/admin/map/floors/${W.num}`, body);
    const sel = E.sel ? E.sel.code : null; load(W.num); E.sel = sel ? W.rooms.find((r) => r.code === sel) || null : null; all();
  };
  const switchTo = async (num) => {
    if (E.dirty && !await ask('На этом этаже есть несохранённые изменения. Перейти без сохранения?')) return false;
    load(num); history.replaceState(null, '', `#/rooms?f=${num}`); all(); return true;
  };
  $('#saveFl').addEventListener('click', async () => { try { await save(); toast('Этаж сохранён — панели обновятся сами'); } catch (err) { fail(err); } });
  $('#undoAll').addEventListener('click', () => { load(W.num); all(); });
  $('#flTabs').addEventListener('click', async (e) => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.fl) { await switchTo(Number(b.dataset.fl)); return; }
    if (b.id === 'flAdd') {
      if (E.dirty && !await ask('На этом этаже есть несохранённые изменения. Продолжить без сохранения?')) return;
      const max = E.data.floors.reduce((a, f) => Math.max(a, f.num), 0);
      const v = await ask('Номер нового этажа (например 4; подвал — 0 или -1)', { input: true, value: String(max + 1), ok: 'Добавить' }); if (v === null) return;
      const n = Number(v);
      if (!Number.isInteger(n) || n < -2 || n > 20) { fail(new Error('Номер этажа — целое число от -2 до 20')); return; }
      if (floorOf(n)) { E.dirty = false; switchTo(n); return; }
      try { E.data = await api('PUT', `/api/admin/map/floors/${n}`, { name: '', paths: [], rooms: [], panels: [] }); E.dirty = false; switchTo(n); toast('Этаж добавлен. Загрузите его план.'); } catch (err) { fail(err); }
    }
  });
  $('#flDel').addEventListener('click', async () => {
    if (!await ask(`Удалить «${W.name || W.num + ' этаж'}» со всеми помещениями и линиями? Это попадёт в журнал.`)) return;
    try { E.data = await api('DELETE', `/api/admin/map/floors/${W.num}`); E.dirty = false; load(E.data.floors[0]?.num ?? 1); history.replaceState(null, '', '#/rooms'); all(); toast('Этаж удалён'); } catch (err) { fail(err); }
  });
  $('#planFile').addEventListener('change', async (e) => {
    const file = e.target.files[0]; e.target.value = ''; if (!file) return;
    try {
      if (file.size > 40 * 1024 * 1024) throw new Error('Файл больше 40 МБ — уменьшите его');
      if (E.dirty) await save();
      toast('Загружаю план…');
      const blob = await normalizePlan(file);
      E.data = await api('POST', `/api/admin/map/floors/${W.num}/plan`, undefined, blob);
      load(W.num); all();
      toast(W.rooms.length ? 'План загружен. Проверьте, что помещения и коридоры легли на свои места.' : 'План загружен. Теперь обведите помещения и нарисуйте коридоры.');
    } catch (err) { fail(err); }
  });
  $('#planDel').addEventListener('click', async () => {
    if (!await ask('Убрать картинку плана? Помещения и коридоры останутся.')) return;
    try { if (E.dirty) await save(); E.data = await api('DELETE', `/api/admin/map/floors/${W.num}/plan`); load(W.num); all(); } catch (err) { fail(err); }
  });
};

/* ---------- звонки и особые дни ---------- */
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
// «800», «8.00», «8 00», «8» → «08:00»; непонятное оставляем как есть (поле подсветится).
function normTime(v) {
  v = String(v || '').trim(); if (!v) return '';
  let m = v.match(/^(\d{1,2})\D+(\d{1,2})$/) || v.match(/^(\d{1,2})(\d{2})$/);
  if (!m && /^\d{1,2}$/.test(v)) m = [v, v, '0'];
  if (!m) return v;
  const h = +m[1], mi = +m[2];
  return h < 24 && mi < 60 ? `${pad(h)}:${pad(mi)}` : v;
}
SCREENS.bells = async (m) => {
  const [bells, days] = await Promise.all([api('GET', '/api/admin/bells'), api('GET', '/api/admin/daytypes')]);
  const KIND = { normal: 'Обычный день', short: 'Сокращённый день' };
  const block = (shift, kind) => { const rows = bells.filter((b) => b.shift === shift && b.kind === kind); return `<div class="card" data-shift="${shift}" data-kind="${kind}"><h2>${shift} смена · ${KIND[kind]}</h2><table class="t bt"><colgroup><col style="width:64px"><col><col><col style="width:56px"></colgroup><tr><th>Урок</th><th>Начало</th><th>Конец</th><th></th></tr>${rows.map((b, i) => row(i + 1, b.start, b.end)).join('')}</table><div class="row" style="margin-top:10px"><button class="btn sm ghost" data-add>+ урок</button><span class="sp"></span><button class="btn sm pri" data-save>Сохранить</button></div></div>`; };
  const row = (n, a = '', b = '') => `<tr><td class="muted">${n}</td><td><input class="tm" inputmode="numeric" maxlength="5" placeholder="08:00" aria-label="Начало" value="${esc(a)}" data-a required></td><td><input class="tm" inputmode="numeric" maxlength="5" placeholder="08:45" aria-label="Конец" value="${esc(b)}" data-b required></td><td class="act"><button class="btn sm ghost" data-rm>×</button></td></tr>`;
  const KD = { short: 'сокращённый', off: 'выходной / праздник' };
  m.innerHTML = `<h1>Звонки и особые дни</h1><p class="lead">Сокращённый день выбирается для конкретной даты ниже — панели переключатся сами.</p>
  <div class="bells">${[1, 2].map((s) => block(s, 'normal') + block(s, 'short')).join('')}</div>
  <div class="card"><h2>Особые дни</h2><form id="df" class="row"><label class="f">Дата<input type="date" name="date" required min="${today()}"></label><label class="f">Тип<select name="kind"><option value="short">Сокращённый день</option><option value="off">Выходной / праздник</option></select></label><label class="f" style="flex:1">Примечание<input name="note" maxlength="120" placeholder="например: день учителя"></label><button class="btn pri" style="align-self:flex-end">Добавить</button></form>
  ${days.length ? `<table class="t" style="margin-top:12px"><tr><th>Дата</th><th>Тип</th><th>Примечание</th><th></th></tr>${days.map((d) => `<tr><td>${esc(new Date(d.date + 'T12:00:00').toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long' }))}</td><td>${esc(KD[d.kind] || d.kind)}</td><td>${esc(d.note || '')}</td><td class="act"><button class="btn sm ghost" data-unday="${esc(d.date)}">Убрать</button></td></tr>`).join('')}</table>` : '<p class="muted" style="margin-top:12px">Особых дней нет: все учебные дни — обычные.</p>'}</div>`;
  $$('[data-shift]', m).forEach((card) => {
    const tbl = $('table', card);
    const renum = () => $$('tr', tbl).slice(1).forEach((tr, i) => { tr.cells[0].textContent = i + 1; });
    card.addEventListener('focusout', (e) => { if (e.target.matches('.tm')) { e.target.value = normTime(e.target.value); e.target.classList.toggle('bad', !!e.target.value && !TIME_RE.test(e.target.value)); } });
    card.addEventListener('click', async (e) => {
      if (e.target.closest('[data-rm]')) { e.target.closest('tr').remove(); renum(); }
      if (e.target.closest('[data-add]')) {
        const last = $$('tr', tbl).slice(1).pop(); let a = '', b = '';
        if (last) { const end = normTime($('[data-b]', last).value); if (TIME_RE.test(end)) { const [h, mi] = end.split(':').map(Number); const len = card.dataset.kind === 'short' ? 30 : 45; const st = h * 60 + mi + 10; a = `${pad(Math.floor(st / 60) % 24)}:${pad(st % 60)}`; b = `${pad(Math.floor((st + len) / 60) % 24)}:${pad((st + len) % 60)}`; } }
        tbl.insertAdjacentHTML('beforeend', row($$('tr', tbl).length, a, b));
      }
      if (e.target.closest('[data-save]')) {
        const ins = $$('.tm', tbl); ins.forEach((i) => { i.value = normTime(i.value); i.classList.toggle('bad', !TIME_RE.test(i.value)); });
        if (ins.some((i) => !TIME_RE.test(i.value))) { fail(new Error('Время пишется как 08:00 — проверьте отмеченные поля')); return; }
        const lessons = $$('tr', tbl).slice(1).map((tr) => [$('[data-a]', tr).value, $('[data-b]', tr).value]);
        try { await api('PUT', '/api/admin/bells', { shift: Number(card.dataset.shift), kind: card.dataset.kind, lessons }); toast('Звонки сохранены'); } catch (err) { fail(err); }
      }
    });
  });
  $('#df').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = e.target;
    try { await api('PUT', `/api/admin/daytypes/${f.date.value}`, { kind: f.kind.value, note: f.note.value }); toast('Сохранено'); route(); } catch (err) { fail(err); }
  });
  $$('[data-unday]', m).forEach((b) => b.addEventListener('click', async () => { try { await api('PUT', `/api/admin/daytypes/${b.dataset.unday}`, { kind: 'normal' }); route(); } catch (e) { fail(e); } }));
};

/* ---------- общий редактор таблиц ---------- */
const CATS = { ev: 'События', edu: 'Учёба', par: 'Родителям', club: 'Кружки' };
const KINDS = { room: 'Кабинет', big: 'Большое помещение', stair: 'Лестница', exit: 'Выход' };
const ENT = {
  teachers: {
    title: 'Учителя', lead: 'Сотрудники, которых видят ученики и родители: ФИО, должность, кабинет, часы консультаций.', ref: [],
    cols: [['ФИО', (r) => esc(r.full_name)], ['Должность', (r) => esc(r.position)], ['Отдел', (r) => esc(r.dept)], ['Кабинет', (r) => esc(r.room)]],
    fields: [{ k: 'full_name', l: 'ФИО полностью', req: 1, max: 120, wide: 1 }, { k: 'position', l: 'Должность', max: 160 }, { k: 'dept', l: 'Отдел (фильтр на панели)', max: 80, list: () => [...new Set(S.rows.map((r) => r.dept).filter(Boolean))] },
      { k: 'subjects', l: 'Предметы', max: 200 }, { k: 'room', l: 'Кабинет', max: 40 }, { k: 'consult_hours', l: 'Консультации', max: 120, ph: 'Вт 14:30–15:30' }],
  },
  classes: {
    title: 'Классы', lead: 'Параллели и литеры. Смена определяет, по каким звонкам идут уроки класса.', ref: ['teachers'],
    cols: [['Класс', (r) => esc(r.grade + r.letter)], ['Смена', (r) => r.shift], ['Классный руководитель', (r) => esc(tName(r.homeroom_teacher_id))]],
    fields: [{ k: 'grade', l: 'Параллель', type: 'number', min: 0, max: 12, req: 1 }, { k: 'letter', l: 'Литера', max: 4, req: 1 }, { k: 'shift', l: 'Смена', type: 'select', opts: () => [[1, '1 смена'], [2, '2 смена']] },
      { k: 'homeroom_teacher_id', l: 'Классный руководитель', type: 'select', opts: () => [['', '— нет —'], ...S.ref.teachers.map((t) => [t.id, t.full_name])] }],
  },
  news: {
    title: 'Объявления', lead: 'На панели показываются объявления, у которых сегодня внутри периода «Показывать с — до». Пустые даты — без ограничения.', ref: [],
    cols: [['Заголовок', (r) => esc(r.title)], ['Категория', (r) => esc(CATS[r.category])], ['Дата события', (r) => esc(r.event_date || '')], ['Показ', (r) => esc(`${r.show_from || '…'} — ${r.show_until || '…'}`)]],
    fields: [{ k: 'title', l: 'Заголовок', req: 1, max: 140, wide: 1 }, { k: 'body', l: 'Текст', type: 'textarea', max: 600, wide: 1 }, { k: 'category', l: 'Категория', type: 'select', opts: () => Object.entries(CATS) },
      { k: 'event_date', l: 'Дата события', type: 'date' }, { k: 'show_from', l: 'Показывать с', type: 'date' }, { k: 'show_until', l: 'Показывать до', type: 'date' }],
  },
  panels: {
    title: 'Панели', lead: 'У каждой панели своя ссылка с секретным токеном. Откройте её на панели один раз — дальше панель запомнит её сама. Место панели — точка «Вы здесь» и начало маршрутов: удобнее всего поставить его в разделе «Карта школы» → «Где панель».', ref: [],
    cols: [['Название', (r) => esc(r.name)], ['Этаж', (r) => r.floor], ['Ссылка для панели', (r) => `<span class="copy">${esc(panelBase())}/panel/?t=${esc(r.token)}</span>`], ['Связь', (r) => (r.last_seen && Date.now() - r.last_seen < 120000 ? '<span class="tag ok">на связи</span>' : '<span class="tag warn">нет связи</span>')]],
    fields: [{ k: 'name', l: 'Название (где висит)', req: 1, max: 80, wide: 1 }, { k: 'floor', l: 'Этаж', type: 'number', min: -2, max: 20, req: 1 }, { k: 'x', l: 'x на плане (0–1000)', type: 'number', min: 0, max: 1000, req: 1 }, { k: 'y', l: 'y на плане', type: 'number', min: 0, max: 3000 }],
    extra: (r) => `<button class="btn sm ghost" data-copy="${esc(panelBase())}/panel/?t=${esc(r.token)}">Копировать</button><button class="btn sm ghost" data-rotate="${r.id}">Новый токен</button>`,
  },
  users: {
    title: 'Пользователи', lead: 'Администратор — всё; завуч — расписание, замены, контент, экстренный режим, импорт; редактор — объявления, столовая, «О школе». Пароль, который вы задаёте, временный: при первом входе сотрудник придумает свой.', ref: [],
    cols: [['Логин', (r) => esc(r.login)], ['Имя', (r) => esc(r.name)], ['Роль', (r) => esc(ROLE[r.role])], ['Статус', (r) => (r.disabled ? '<span class="tag bad">заблокирован</span>' : '<span class="tag ok">активен</span>')],
      ['Защита', (r) => [r.twofa ? '<span class="tag ok">вход с кодом</span>' : '', r.must_change ? '<span class="tag">сменит пароль</span>' : '', r.locked ? '<span class="tag bad">подбор пароля — пауза 15 мин</span>' : ''].join(' ')]],
    fields: [{ k: 'login', l: 'Логин (латиница, цифры, . _ -)', req: 1, max: 40 }, { k: 'name', l: 'Имя', req: 1, max: 80 }, { k: 'role', l: 'Роль', type: 'select', opts: () => Object.entries(ROLE) },
      { k: 'disabled', l: 'Статус', type: 'select', opts: () => [[0, 'активен'], [1, 'заблокирован']] }, { k: 'password', l: 'Временный пароль (не короче 12 символов, буквы и цифры)', type: 'password', max: 200, newOnlyReq: 1 }],
    extra: (r) => (r.twofa && r.id !== S.user.id ? `<button class="btn sm ghost" data-reset2fa="${r.id}">Сбросить вход с кодом</button>` : ''),
  },
};

for (const [name, def] of Object.entries(ENT)) {
  SCREENS[name] = async (m) => {
    if (def.ref.length) await loadRef(...def.ref);
    const rows = await api('GET', `/api/admin/e/${name}`);
    S.rows = rows;
    m.innerHTML = `<h1>${esc(def.title)}</h1><p class="lead">${esc(def.lead)}</p>
    <div class="card"><div class="row"><input id="flt" placeholder="Поиск" style="max-width:280px"><span class="sp"></span><button class="btn pri" id="add">Добавить</button></div></div>
    <div class="card tw"><table class="t" id="tbl"><tr>${def.cols.map(([l]) => `<th>${esc(l)}</th>`).join('')}<th></th></tr>${rows.map((r) => `<tr data-id="${r.id}">${def.cols.map(([, f]) => `<td>${f(r)}</td>`).join('')}<td class="act">${def.extra ? def.extra(r) : ''}<button class="btn sm ghost" data-edit="${r.id}">Изменить</button><button class="btn sm ghost" data-del="${r.id}">Удалить</button></td></tr>`).join('')}</table>${rows.length ? '' : '<p class="muted">Пока пусто.</p>'}</div>`;
    def.after?.(m, rows);
    $('#flt').addEventListener('input', (e) => { const q = e.target.value.toLowerCase(); $$('#tbl tr[data-id]').forEach((tr) => { tr.hidden = q && !tr.textContent.toLowerCase().includes(q); }); });
    $('#add').addEventListener('click', () => editForm(name, def, null));
    m.addEventListener('click', async (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.edit) editForm(name, def, rows.find((r) => r.id === Number(b.dataset.edit)));
      if (b.dataset.del) { if (!await ask('Удалить запись? Это действие попадёт в журнал.')) return; try { await api('DELETE', `/api/admin/e/${name}/${b.dataset.del}`); toast('Удалено'); route(); } catch (err) { fail(err); } }
      if (b.dataset.copy) { try { await navigator.clipboard.writeText(b.dataset.copy); toast('Ссылка скопирована'); } catch { ask('Скопируйте ссылку:', { input: true, value: b.dataset.copy, ok: 'Готово', cancel: 'Закрыть' }); } }
      if (b.dataset.reset2fa) { if (!await ask('Сбросить вход с кодом этому сотруднику? Например, если он потерял телефон. Войти он сможет по паролю и заново подключит код в «Настройках».')) return; try { await api('POST', `/api/admin/users/${b.dataset.reset2fa}/reset-2fa`, {}); toast('Вход с кодом сброшен'); route(); } catch (err) { fail(err); } }
      if (b.dataset.rotate) { if (!await ask('Выдать новый токен? Старая ссылка перестанет работать — панель нужно будет открыть по новой.')) return; try { await api('POST', `/api/admin/panels/${b.dataset.rotate}/rotate`, {}); toast('Токен обновлён'); route(); } catch (err) { fail(err); } }
    });
  };
}

function editForm(name, def, row) {
  const isNew = !row;
  const v = row || {};
  const field = (f) => {
    const val = v[f.k] ?? '', req = f.req || (f.newOnlyReq && isNew) ? 'required' : '';
    let input;
    if (f.type === 'select') input = `<select name="${f.k}" ${req}>${f.opts().map(([k, l]) => `<option value="${esc(k)}" ${String(k) === String(val) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    else if (f.type === 'textarea') input = `<textarea name="${f.k}" maxlength="${f.max}" ${req}>${esc(val)}</textarea>`;
    else input = `<input name="${f.k}" type="${f.type || 'text'}" ${f.type === 'password' ? 'autocomplete="new-password"' : `value="${esc(val)}"`} ${f.max ? `maxlength="${f.max}"` : ''} ${f.min != null ? `min="${f.min}"` : ''} ${f.max != null && f.type === 'number' ? `max="${f.max}"` : ''} ${f.ph ? `placeholder="${esc(f.ph)}"` : ''} ${f.list ? `list="dl-${f.k}"` : ''} ${req}>${f.list ? `<datalist id="dl-${f.k}">${f.list().map((x) => `<option value="${esc(x)}">`).join('')}</datalist>` : ''}`;
    return `<label class="f ${f.wide ? 'wide' : ''}">${esc(f.l)}${f.type === 'password' && !isNew ? ' — пусто, если не меняете' : ''}${input}</label>`;
  };
  const wrap = document.createElement('div');
  wrap.className = 'modal';
  wrap.innerHTML = `<form class="card" novalidate><h2>${isNew ? 'Добавить' : 'Изменить'}: ${esc(def.title.toLowerCase())}</h2><div class="form">${def.fields.map(field).join('')}</div><div class="row end" style="margin-top:16px"><button type="button" class="btn ghost" data-x>Отмена</button><button class="btn pri" type="submit">Сохранить</button></div></form>`;
  document.body.appendChild(wrap);
  const form = $('form', wrap);
  const close = () => wrap.remove();
  wrap.addEventListener('click', (e) => { if (e.target === wrap || e.target.closest('[data-x]')) close(); });
  wrap.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  $('input,select,textarea', form)?.focus();
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    $$('.bad', form).forEach((x) => x.classList.remove('bad'));
    const data = {};
    for (const f of def.fields) {
      let val = form.elements[f.k].value;
      if (f.type === 'number' && val !== '') val = Number(val);
      if (f.type === 'password' && !val) continue;
      data[f.k] = val;
    }
    try {
      if (isNew) await api('POST', `/api/admin/e/${name}`, data); else await api('PUT', `/api/admin/e/${name}/${row.id}`, data);
      toast('Сохранено'); close(); route();
    } catch (err) {
      if (err.details && err.details.field && form.elements[err.details.field]) form.elements[err.details.field].classList.add('bad');
      fail(err);
    }
  });
}

/* ---------- столовая ---------- */
SCREENS.menu = async (m) => {
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(q.get('d') || '') ? q.get('d') : today();
  const [menu, settings] = await Promise.all([api('GET', `/api/admin/menu/${date}`), api('GET', '/api/admin/settings')]);
  const meals = menu.meals.length ? menu.meals : [{ name: 'Завтрак', items: [] }, { name: 'Обед', items: [] }];
  const mealHtml = (ml) => `<div class="card" data-meal><div class="row"><label class="f" style="flex:1">Приём пищи<input data-name value="${esc(ml.name)}" maxlength="40"></label><button type="button" class="btn sm ghost" data-rmmeal style="align-self:flex-end">Убрать</button></div><label class="f" style="margin-top:8px">Блюда — каждое с новой строки, аллергены через «|»<textarea data-items rows="5" placeholder="Каша овсяная | молоко, глютен">${esc(ml.items.map(([n, a]) => (a ? `${n} | ${a}` : n)).join('\n'))}</textarea></label></div>`;
  m.innerHTML = `<h1>Столовая</h1><p class="lead">Панель показывает меню на сегодня (или ближайший день, если на сегодня его нет).</p>
  <div class="card"><div class="row"><label class="f">Дата<input type="date" id="dt" value="${date}"></label><span class="sp"></span><label class="f">Скопировать на следующие дни<input type="number" id="cpn" min="1" max="30" value="5" style="width:90px"></label><button class="btn ghost" id="cp" style="align-self:flex-end">Копировать</button></div></div>
  <div id="meals">${meals.map(mealHtml).join('')}</div>
  <div class="row"><button class="btn ghost" id="addMeal">+ приём пищи</button><span class="sp"></span><button class="btn pri" id="save">Сохранить меню</button></div>`;
  $('#dt').addEventListener('change', (e) => { location.hash = `#/menu?d=${e.target.value}`; });
  $('#addMeal').addEventListener('click', () => $('#meals').insertAdjacentHTML('beforeend', mealHtml({ name: '', items: [] })));
  $('#meals').addEventListener('click', (e) => { if (e.target.closest('[data-rmmeal]')) e.target.closest('[data-meal]').remove(); });
  const collect = () => $$('[data-meal]', m).map((c) => ({ name: $('[data-name]', c).value.trim(), items: $('[data-items]', c).value.split('\n').map((l) => l.split('|').map((x) => x.trim())).filter((x) => x[0]).map(([n, a]) => [n, a || '']) })).filter((ml) => ml.name || ml.items.length);
  $('#save').addEventListener('click', async () => { try { await api('PUT', `/api/admin/menu/${date}`, { meals: collect() }); toast('Меню сохранено'); } catch (e) { fail(e); } });
  $('#cp').addEventListener('click', async () => { const n = Number($('#cpn').value); if (!await ask(`Скопировать меню на ${n} следующих дней (кроме воскресений)? Существующие меню на эти дни будут заменены.`)) return; try { await api('PUT', `/api/admin/menu/${date}`, { meals: collect() }); await api('POST', `/api/admin/menu/${date}/copy`, { days: n }); toast('Скопировано'); } catch (e) { fail(e); } });
};

/* ---------- о школе ---------- */
SCREENS.info = async (m) => {
  const I = await api('GET', '/api/admin/info');
  const c = I.contacts || {}, two = (o) => ({ kz: (o && o.kz) || '', ru: (o && o.ru) || '' });
  const pairIn = (lbl, key, o, max) => `<label class="f">${lbl} — қазақша<input data-c="${key}.kz" value="${esc(two(o).kz)}" maxlength="${max}"></label><label class="f">${lbl} — по-русски<input data-c="${key}.ru" value="${esc(two(o).ru)}" maxlength="${max}"></label>`;
  const oneIn = (lbl, key, ph) => `<label class="f">${lbl}<input data-c="${key}" value="${esc(c[key] || '')}" maxlength="120" placeholder="${esc(ph)}"></label>`;
  const secHtml = (s) => `<div class="card isec" data-sec><div class="row"><b class="secn"></b><span class="sp"></span><button type="button" class="btn sm ghost" data-mv="-1" title="Выше">↑</button><button type="button" class="btn sm ghost" data-mv="1" title="Ниже">↓</button><button type="button" class="btn sm ghost" data-rm>Удалить</button></div>
    <div class="grid2" style="margin-top:8px"><label class="f">Заголовок — қазақша<input data-s="title.kz" value="${esc(two(s.title).kz)}" maxlength="80"></label><label class="f">Заголовок — по-русски<input data-s="title.ru" value="${esc(two(s.title).ru)}" maxlength="80"></label>
    <label class="f">Текст — қазақша<textarea data-s="text.kz" rows="6" maxlength="2000">${esc(two(s.text).kz)}</textarea></label><label class="f">Текст — по-русски<textarea data-s="text.ru" rows="6" maxlength="2000">${esc(two(s.text).ru)}</textarea></label></div></div>`;
  m.innerHTML = `<h1>О школе</h1><p class="lead">Справочная информация для раздела «О школе» на экране панели. Пишите на одном или двух языках: если казахский текст не заполнен, панель покажет русский, и наоборот.</p>
  <div class="card"><h2>Контакты</h2><div class="grid2">${pairIn('Адрес', 'address', c.address, 200)}${pairIn('Режим работы', 'hours', c.hours, 200)}${oneIn('Директор', 'director', 'ФИО')}${oneIn('Телефон', 'phone', '+7 …')}${oneIn('Эл. почта', 'email', 'school@…')}${oneIn('Сайт', 'site', 'school.kz')}</div></div>
  <h2 style="margin:22px 0 4px">Разделы</h2><p class="muted small" style="margin:0 0 12px">Например: история школы, приём у директора, приём в 1 класс, кружки, правила. На панели — карточки; по касанию открывается полный текст. До 20 разделов.</p>
  <div id="secs">${(I.sections || []).map(secHtml).join('')}</div>
  <div class="row"><button class="btn ghost" id="addSec">+ раздел</button><span class="sp"></span><button class="btn pri" id="save">Сохранить</button></div>`;
  const num = () => { $$('[data-sec]', m).forEach((s, i) => { $('.secn', s).textContent = `Раздел ${i + 1}`; }); $('#addSec').disabled = $$('[data-sec]', m).length >= 20; };
  num();
  $('#addSec').addEventListener('click', () => { $('#secs').insertAdjacentHTML('beforeend', secHtml({})); num(); $('#secs [data-sec]:last-child input').focus(); });
  $('#secs').addEventListener('click', async (e) => {
    const sec = e.target.closest('[data-sec]'); if (!sec) return;
    if (e.target.closest('[data-rm]')) { if (await ask('Удалить этот раздел? Он исчезнет с панели после сохранения.')) { sec.remove(); num(); } return; }
    const mv = e.target.closest('[data-mv]'); if (!mv) return;
    const sib = +mv.dataset.mv < 0 ? sec.previousElementSibling : sec.nextElementSibling;
    if (sib) { if (+mv.dataset.mv < 0) sib.before(sec); else sib.after(sec); num(); }
  });
  const filled = (s) => [...s.querySelectorAll('[data-s]')].some((i) => i.value.trim());
  const collect = () => {
    const contacts = {};
    $$('[data-c]', m).forEach((i) => { const [k, l] = i.dataset.c.split('.'); if (l) (contacts[k] ||= {})[l] = i.value; else contacts[k] = i.value; });
    const sections = $$('[data-sec]', m).filter(filled).map((s) => { const o = { title: {}, text: {} }; $$('[data-s]', s).forEach((i) => { const [k, l] = i.dataset.s.split('.'); o[k][l] = i.value; }); return o; });
    return { contacts, sections };
  };
  $('#save').addEventListener('click', async () => {
    $$('.bad', m).forEach((x) => x.classList.remove('bad'));
    try { await api('PUT', '/api/admin/info', collect()); toast('Сохранено — панели обновятся через пару секунд'); }
    catch (e) {
      const s = e.details && e.details.section !== undefined ? $$('[data-sec]', m).filter(filled)[e.details.section] : null;
      if (s) { $$('[data-s^="title"]', s).forEach((i) => i.classList.add('bad')); s.scrollIntoView({ block: 'center' }); }
      fail(e);
    }
  });
};

/* ---------- импорт ---------- */
SCREENS.import = async (m) => {
  m.innerHTML = `<h1>Импорт из электронного журнала</h1><p class="lead">Пока прямое подключение к журналу не настроено, данные загружаются из Excel. Учителя и классы обновляются по ФИО и названию, расписание классов из файла заменяется целиком.</p>
  <div class="card"><h2>1. Шаблон</h2><p class="muted small">Скачайте текущие данные — это и есть шаблон: листы «Учителя», «Классы», «Расписание», «Замены». Можно заполнить только нужные листы.</p><a class="btn" href="/api/admin/export.xlsx">Скачать Excel</a></div>
  <div class="card"><h2>2. Загрузка</h2><div class="row"><input type="file" id="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"><button class="btn pri" id="check" disabled>Проверить</button></div><div id="res"></div></div>`;
  let buf = null;
  $('#file').addEventListener('change', async (e) => { const f = e.target.files[0]; buf = f ? await f.arrayBuffer() : null; $('#check').disabled = !buf; $('#res').innerHTML = ''; });
  const show = (r, applied) => {
    $('#res').innerHTML = `<div style="margin-top:14px">${applied ? '<p><span class="tag ok">Загружено</span></p>' : r.ok ? '<p><span class="tag ok">Ошибок нет</span> Проверьте числа и нажмите «Загрузить».</p>' : '<p><span class="tag bad">Есть ошибки</span> Исправьте файл и проверьте снова.</p>'}
    <p class="small">Учителей: <b>${r.counts.teachers}</b> · классов: <b>${r.counts.classes}</b> · уроков: <b>${r.counts.lessons}</b> · замен: <b>${r.counts.substitutions}</b></p>
    ${r.errors.length ? `<p class="small"><b>Ошибки</b></p><ul class="list-msg">${r.errors.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${r.warnings.length ? `<p class="small"><b>Предупреждения</b></p><ul class="list-msg">${r.warnings.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
    ${r.ok && !applied ? '<div class="row end"><button class="btn pri" id="apply">Загрузить</button></div>' : ''}</div>`;
    $('#apply')?.addEventListener('click', async () => {
      if (!await ask('Загрузить данные? Расписание классов из файла заменит текущее.')) return;
      try { show(await api('POST', '/api/admin/import?apply=1', undefined, buf), true); toast('Данные загружены'); } catch (e) { fail(e); }
    });
  };
  $('#check').addEventListener('click', async () => { try { show(await api('POST', '/api/admin/import', undefined, buf), false); } catch (e) { fail(e); } });
};

/* ---------- журнал действий ---------- */
SCREENS.audit = async (m) => {
  const rows = await api('GET', '/api/admin/audit?limit=300');
  const ACT = { create: 'создание', update: 'изменение', delete: 'удаление', login: 'вход', login_failed: 'неудачный вход', password_changed: 'смена пароля', must_change_set: 'нужно сменить пароль',alert_on: 'ВКЛ. оповещение', alert_off: 'выкл. оповещение', import: 'импорт', copy: 'копирование', rotate_token: 'новый токен панели' };
  m.innerHTML = `<h1>Журнал действий</h1><p class="lead">Кто и когда менял данные. Последние 300 записей.</p><div class="card tw"><table class="t"><tr><th>Когда (UTC)</th><th>Кто</th><th>Действие</th><th>Раздел</th><th>Запись</th><th>Подробности</th></tr>${rows.map((r) => `<tr><td class="small">${esc(r.at)}</td><td>${esc(r.user_login || '—')}</td><td>${r.action.startsWith('alert') || r.action === 'login_failed' ? `<span class="tag ${r.action === 'alert_on' || r.action === 'login_failed' ? 'bad' : 'warn'}">${esc(ACT[r.action] || r.action)}</span>` : esc(ACT[r.action] || r.action)}</td><td>${esc(r.entity)}</td><td>${esc(r.entity_id || '')}</td><td class="small muted">${esc(r.details || '')}</td></tr>`).join('')}</table></div>`;
};

/* ---------- настройки ---------- */
SCREENS.settings = async (m) => {
  const s = await api('GET', '/api/admin/settings');
  m.innerHTML = `<h1>Настройки</h1><p class="lead">Общие параметры панелей и ваш пароль.</p>
  ${can('settings') ? `<form class="card" id="sf"><h2>Школа и панели</h2><div class="form"><label class="f">Название школы (рус.)<input name="school_name_ru" value="${esc(s.school_name_ru)}" maxlength="80" required></label><label class="f">Название школы (каз.)<input name="school_name_kz" value="${esc(s.school_name_kz)}" maxlength="80"></label>
  <label class="f">Возврат на главный экран, сек<input name="idle_seconds" type="number" min="20" max="3600" value="${esc(s.idle_seconds)}"></label><label class="f">Масштаб карты, единиц плана на 1 м<input name="map_scale" type="number" min="2" max="100" step="0.5" value="${esc(s.map_scale)}"></label></div><div class="row end" style="margin-top:12px"><button class="btn pri">Сохранить</button></div></form>` : ''}
  <form class="card" id="pf"><h2>Сменить пароль</h2><div class="form"><label class="f">Текущий пароль<input name="current" type="password" autocomplete="current-password" required></label><label class="f">Новый пароль<input name="next" type="password" autocomplete="new-password" required minlength="12"></label></div><p class="muted small">${esc(PW_HINT)} После смены другие ваши сеансы завершатся.</p><div class="row end"><button class="btn pri">Сменить пароль</button></div></form>
  <div class="card" id="tfa"><h2>Вход с кодом из телефона</h2>${S.user.twofa
    ? `<p><span class="tag ok">включён</span></p><p class="muted small">При входе после пароля нужен 6-значный код из приложения. Даже если пароль узнают, без вашего телефона войти не получится.</p><div class="row end"><button class="btn ghost" id="tfaOff">Выключить</button></div>`
    : `<p class="muted small">Двухфакторный вход: после пароля нужен 6-значный код из приложения на телефоне (Google Authenticator, Microsoft Authenticator, Яндекс Ключ). Даже если пароль узнают, без вашего телефона войти не получится. Рекомендуется для администраторов.</p><div class="row end"><button class="btn pri" id="tfaOn">Включить</button></div>`}<div id="tfaBox"></div></div>
  ${can('settings') ? `<form class="card" id="nf"><h2>Откуда можно входить в админку</h2><div class="form" style="grid-template-columns:1fr">${[
    ['any', 'Откуда угодно', 'Нужно, если программа работает на сервере в интернете.'],
    ['lan', 'Только из сети школы', 'С компьютеров и телефонов, подключённых к сети школы (Wi-Fi или кабель). Из интернета админка не откроется, даже если узнают адрес и пароль.'],
    ['local', 'Только с этого компьютера', 'Самый строгий вариант: админка открывается только на компьютере, где установлен «Компас».'],
  ].map(([v, t, d]) => `<label class="radio"><input type="radio" name="net" value="${v}" ${s.admin_network === v ? 'checked' : ''} ${(v === 'local' && s.client_network !== 'local') || (v === 'lan' && s.client_network === 'internet') ? 'disabled' : ''}><span><b>${t}</b><small class="muted">${d}</small></span></label>`).join('')}</div>
  <p class="muted small">Экраны панелей работают при любом варианте. Вариант, при котором вы сами потеряете доступ, выбрать нельзя: для этого откройте админку на самом сервере.</p><div class="row end"><button class="btn pri">Сохранить</button></div></form>` : ''}`;
  $('#sf')?.addEventListener('submit', async (e) => {
    e.preventDefault(); const f = e.target;
    try { await api('PUT', '/api/admin/settings', { school_name_ru: f.school_name_ru.value, school_name_kz: f.school_name_kz.value, idle_seconds: Number(f.idle_seconds.value), map_scale: Number(f.map_scale.value) }); toast('Сохранено'); } catch (err) { fail(err); }
  });
  $('#nf')?.addEventListener('submit', async (e) => {
    e.preventDefault(); const v = e.target.querySelector('[name=net]:checked')?.value;
    try { await api('PUT', '/api/admin/settings', { admin_network: v }); toast('Сохранено'); } catch (err) { fail(err); }
  });
  $('#pf').addEventListener('submit', async (e) => {
    e.preventDefault(); const f = e.target;
    try { await api('POST', '/api/auth/password', { current: f.current.value, next: f.next.value }); f.reset(); toast('Пароль изменён'); } catch (err) { fail(err); }
  });
  $('#tfaOff')?.addEventListener('click', async () => {
    const p = await ask('Чтобы выключить вход с кодом, введите свой пароль:', { input: true, password: true, ok: 'Выключить' });
    if (p === null) return;
    try { await api('POST', '/api/auth/2fa/disable', { password: p }); S.user.twofa = false; toast('Вход с кодом выключен'); route(); } catch (err) { fail(err); }
  });
  $('#tfaOn')?.addEventListener('click', async () => {
    const p = await ask('Чтобы подключить вход с кодом, введите свой пароль:', { input: true, password: true, ok: 'Дальше' });
    if (p === null) return;
    let r; try { r = await api('POST', '/api/auth/2fa/setup', { password: p }); } catch (err) { fail(err); return; }
    const key = r.secret.replace(/(.{4})/g, '$1 ').trim();
    $('#tfaBox').innerHTML = `<ol class="steps"><li>Установите на телефон приложение Google Authenticator, Microsoft Authenticator или Яндекс Ключ.</li>
      <li><span>В приложении нажмите «+» → «Ввести ключ настройки» (или «Ввести вручную»). Название — Компас, ключ:</span><div class="tfakey" translate="no">${esc(key)}</div><span>Тип — «по времени».</span></li>
      <li>Введите 6 цифр, которые показывает приложение:</li></ol>
      <div class="row"><input id="tfaCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" style="font-size:20px;letter-spacing:.2em;width:9em"><button class="btn pri" id="tfaOk">Подтвердить</button></div>`;
    $('#tfaOn').disabled = true; $('#tfaCode').focus();
    $('#tfaOk').addEventListener('click', async () => {
      try {
        const res = await api('POST', '/api/auth/2fa/enable', { code: $('#tfaCode').value });
        S.user.twofa = true;
        $('#tfa').innerHTML = `<h2>Вход с кодом включён</h2><p>Резервные коды. Перепишите их и храните отдельно от телефона. Каждый код срабатывает один раз — если телефон потерян или сломан.</p>
          <div class="codes" translate="no">${res.backupCodes.map((c) => `<code>${esc(c)}</code>`).join('')}</div>
          <p class="muted small">Больше эти коды не покажутся. Другие ваши сеансы завершены.</p><div class="row end"><button class="btn pri" id="tfaDone">Я записал(а) коды</button></div>`;
        $('#tfaDone').addEventListener('click', () => route());
      } catch (err) { fail(err); }
    });
  });
};

/* ---------- язык: по умолчанию казахский, кнопка вверху справа переключает на русский ---------- */
const LANG_KEY = 'kompas_admin_lang';
let lang = 'kz';
try { lang = localStorage.getItem(LANG_KEY) === 'ru' ? 'ru' : 'kz'; } catch { /* нет хранилища */ }
const langBtn = document.createElement('button');
langBtn.type = 'button'; langBtn.className = 'langsw'; langBtn.setAttribute('translate', 'no');
const langLabel = () => { langBtn.textContent = lang === 'kz' ? 'Русский' : 'Қазақша'; langBtn.title = lang === 'kz' ? 'Переключить на русский' : 'Қазақ тіліне ауыстыру'; };
langBtn.addEventListener('click', () => {
  lang = lang === 'kz' ? 'ru' : 'kz';
  try { localStorage.setItem(LANG_KEY, lang); } catch { /* нет хранилища */ }
  if (window.KompasI18n) window.KompasI18n.set(lang);
  langLabel();
  if (S.user) route(); else renderLogin();
});
langLabel(); document.body.appendChild(langBtn);
if (window.KompasI18n) window.KompasI18n.set(lang);

/* ---------- запуск ---------- */
async function boot() {
  try { const r = await api('GET', '/api/auth/me'); S.user = r.user; S.perms = r.perms; $('#toast').className = ''; if (r.user.mustChange) renderMustChange(); else route(); }
  catch { if (!S.user) renderLogin(); }
}
boot();
})();
