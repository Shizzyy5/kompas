// Онлайн-версия: админка и панель работают как обычно, но их запросы к /api/ уходят не в сеть,
// а в страницу-оболочку (index.html), где запущен сервер Компаса. Связь — postMessage (работает в любой рамке).
(() => {
  'use strict';
  if (window.parent === window) { location.replace('../index.html'); return; } // открыто отдельно — в оболочку

  // В изолированной рамке хранилище браузера может быть недоступно — заменяем памятью.
  try { localStorage.setItem('kompas_probe', '1'); localStorage.removeItem('kompas_probe'); } catch {
    const m = new Map();
    const mem = { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
    try { Object.defineProperty(window, 'localStorage', { value: mem, configurable: true }); } catch { /* оставляем как есть */ }
  }

  const pending = new Map(); let seq = 0;
  const call = (msg) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); window.parent.postMessage({ kompas: 'req', id, ...msg }, '*'); });

  // Картинки планов: оболочка присылает байты, здесь из них делаются blob:-адреса (синхронно доступны приложению).
  const plans = {};
  window.KompasPlanUrl = (name) => plans[name] || '';

  const streams = new Set();
  window.addEventListener('message', (e) => {
    const d = e.data; if (!d || typeof d !== 'object') return;
    if (d.kompas === 'res' && pending.has(d.id)) { pending.get(d.id)(d); pending.delete(d.id); }
    if (d.kompas === 'state') streams.forEach((s) => s.emit('state', d.state));
  });

  const realFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    const i = url.pathname.indexOf('/api/');
    if (i < 0) return realFetch(input, init);
    let body = init.body;
    if (body instanceof Blob) body = new Uint8Array(await body.arrayBuffer());
    else if (typeof body === 'string') { try { body = JSON.parse(body); } catch { /* как есть */ } }
    const r = await call({ method: (init.method || 'GET').toUpperCase(), url: url.pathname.slice(i) + url.search, headers: init.headers || {}, body, have: Object.keys(plans) });
    for (const [name, bytes] of Object.entries(r.plans || {})) plans[name] = URL.createObjectURL(new Blob([bytes], { type: name.endsWith('.png') ? 'image/png' : 'image/jpeg' }));
    const binary = r.body instanceof Uint8Array;
    const payload = r.status === 204 || r.status === 304 || r.body === undefined || r.body === null ? null : binary ? r.body : JSON.stringify(r.body);
    return new Response(payload, { status: r.status, headers: { 'Content-Type': binary ? 'application/octet-stream' : 'application/json', ...(r.headers || {}) } });
  };

  // Server-Sent Events → сообщения от оболочки.
  class DemoEventSource {
    constructor() { this.l = {}; this.onerror = null; streams.add(this); call({ method: 'STATE' }).then((r) => this.emit('state', r.state)); }
    addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
    removeEventListener(t, f) { this.l[t] = (this.l[t] || []).filter((x) => x !== f); }
    emit(t, data) { const ev = { data: JSON.stringify(data) }; (this.l[t] || []).forEach((f) => f(ev)); }
    close() { streams.delete(this); }
  }
  window.EventSource = DemoEventSource;

  // Скачивание файлов (выгрузка Excel) в онлайн-версии недоступно — прячем ссылку.
  const st = document.createElement('style');
  st.textContent = 'a[href$="export.xlsx"]{display:none!important}';
  document.head.appendChild(st);
})();
