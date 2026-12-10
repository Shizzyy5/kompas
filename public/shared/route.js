// Маршруты по плану этажа. Коридоры — отрезки [x1, y1, x2, y2], которые школа рисует в админке поверх своего плана.
// Из них строится граф (концы рядом — склеиваются, пересечения и Т-образные примыкания — узлы),
// путь ищется алгоритмом Дейкстры. Общий файл для панели и админки (проверка маршрута в редакторе карты).
(function (g) {
  'use strict';
  const SNAP = 10;
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function proj(p, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
    const t = L ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L)) : 0;
    return { t, q: [a[0] + t * dx, a[1] + t * dy] };
  }
  function cross(a, b, c, d) {
    const r = [b[0] - a[0], b[1] - a[1]], s = [d[0] - c[0], d[1] - c[1]], den = r[0] * s[1] - r[1] * s[0];
    if (Math.abs(den) < 1e-9) return null;
    const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den, u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
    return t > 0 && t < 1 && u > 0 && u < 1 ? [a[0] + t * r[0], a[1] + t * r[1]] : null;
  }

  function build(paths) {
    const segs = (paths || []).map(([x1, y1, x2, y2]) => [[x1, y1], [x2, y2]]);
    const nodes = [];
    const nodeAt = (p) => { for (let i = 0; i < nodes.length; i++) if (dist(nodes[i], p) <= SNAP) return i; nodes.push([p[0], p[1]]); return nodes.length - 1; };
    for (const [a, b] of segs) { nodeAt(a); nodeAt(b); }
    for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) { const p = cross(...segs[i], ...segs[j]); if (p) nodeAt(p); }
    const edges = [], seen = new Set();
    for (const [a, b] of segs) {
      const on = [];
      nodes.forEach((n, i) => { const { t, q } = proj(n, a, b); if (dist(q, n) <= SNAP) on.push([t, i]); });
      on.sort((x, y) => x[0] - y[0]);
      for (let k = 0; k + 1 < on.length; k++) {
        const i = on[k][1], j = on[k + 1][1], key = i < j ? i + '|' + j : j + '|' + i;
        if (i !== j && !seen.has(key)) { seen.add(key); edges.push([i, j]); }
      }
    }
    const adj = nodes.map(() => []);
    for (const [i, j] of edges) { const L = dist(nodes[i], nodes[j]); adj[i].push([j, L]); adj[j].push([i, L]); }
    return { nodes, edges, adj };
  }

  // Ближайшая точка коридора к точке p.
  function attach(G, p) {
    let best = null;
    for (const [i, j] of G.edges) {
      const { q } = proj(p, G.nodes[i], G.nodes[j]), d = dist(p, q);
      if (!best || d < best.d) best = { i, j, q, d };
    }
    return best;
  }

  function dijkstra(G, src) {
    const n = G.nodes.length, D = new Array(n).fill(Infinity), P = new Array(n).fill(-1), done = new Array(n).fill(false);
    for (const [k, d] of src) if (d < D[k]) D[k] = d;
    for (;;) {
      let u = -1;
      for (let k = 0; k < n; k++) if (!done[k] && D[k] < Infinity && (u < 0 || D[k] < D[u])) u = k;
      if (u < 0) break;
      done[u] = true;
      for (const [v, L] of G.adj[u]) if (D[u] + L < D[v]) { D[v] = D[u] + L; P[v] = u; }
    }
    return { D, P };
  }

  const clampRect = (p, r) => [Math.max(r.x, Math.min(r.x + r.w, p[0])), Math.max(r.y, Math.min(r.y + r.h, p[1]))];
  const center = (r) => [r.x + r.w / 2, r.y + r.h / 2];

  // Путь от точки A до помещения (или точки) B. Возвращает { pts, len }.
  // Конец пути — край помещения, ближайший к коридору. Нет коридоров — прямая линия.
  function route(G, A, B) {
    const isRect = !Array.isArray(B);
    const Bc = isRect ? center(B) : B;
    const a = attach(G, A), b = attach(G, Bc);
    if (!a || !b) { const end = isRect ? clampRect(A, B) : Bc; return { pts: [A, end], len: dist(A, end) }; }
    let best = null;
    if ((a.i === b.i && a.j === b.j) || (a.i === b.j && a.j === b.i)) best = { len: dist(a.q, b.q), mid: [] };
    const { D, P } = dijkstra(G, [[a.i, dist(a.q, G.nodes[a.i])], [a.j, dist(a.q, G.nodes[a.j])]]);
    for (const k of [b.i, b.j]) {
      const L = D[k] + dist(G.nodes[k], b.q);
      if (L < Infinity && (!best || L < best.len)) {
        const mid = []; for (let u = k; u >= 0; u = P[u]) mid.unshift(G.nodes[u]);
        best = { len: L, mid };
      }
    }
    if (!best) { const end = isRect ? clampRect(A, B) : Bc; return { pts: [A, end], len: dist(A, end), broken: true }; }
    const end = isRect ? clampRect(b.q, B) : Bc;
    const raw = [A, a.q, ...best.mid, b.q, end], pts = [];
    for (const p of raw) if (!pts.length || dist(pts[pts.length - 1], p) > 1) pts.push(p);
    let len = 0; for (let k = 1; k < pts.length; k++) len += dist(pts[k - 1], pts[k]);
    return { pts, len };
  }

  // «налево» / «направо» / null — по первому заметному участку пути (план висит так, как стоит зритель).
  function firstTurn(pts) {
    const o = pts[0];
    for (let k = 1; k < pts.length; k++) {
      const dx = pts[k][0] - o[0], dy = pts[k][1] - o[1];
      if (Math.hypot(dx, dy) < 30) continue;
      return Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? 'налево' : 'направо') : null;
    }
    return null;
  }
  const d = (pts) => 'M' + pts.map((p) => Math.round(p[0]) + ' ' + Math.round(p[1])).join(' L');

  g.KompasRoute = { build, route, attach, proj, firstTurn, svgPath: d, center, dist };
})(typeof self !== 'undefined' ? self : globalThis);
