'use strict';
/* 책장 — 폰의 txt 를 정리해 책처럼 넘겨 읽는 웹 앱. 서버 없이 이 기기의 IndexedDB 에만 저장한다. */

const $ = s => document.querySelector(s);
// 대표 글꼴 다섯 + 기기 기본. 웹 글꼴은 처음 고를 때 내려받고, 이후엔 앱이 담아 둔다
const FONT_LIST = [
  { id: 'notoserif', name: '본명조', face: 'Noto Serif KR', css: '"Noto Serif KR",serif' },
  { id: 'nanummj', name: '나눔명조', face: 'Nanum Myeongjo', css: '"Nanum Myeongjo",serif' },
  { id: 'gowun', name: '고운바탕', face: 'Gowun Batang', css: '"Gowun Batang",serif' },
  { id: 'notosans', name: '본고딕', face: 'Noto Sans KR', css: '"Noto Sans KR",sans-serif' },
  { id: 'nanumgo', name: '나눔고딕', face: 'Nanum Gothic', css: '"Nanum Gothic",sans-serif' },
  { id: 'system', name: '기기 기본', face: null, css: 'system-ui,"Apple SD Gothic Neo","Malgun Gothic",sans-serif' },
];
const fontOf = id => FONT_LIST.find(f => f.id === id) || FONT_LIST[0];
const THEMES = ['day', 'paper', 'sepia', 'warm', 'night'];
const THEME_ICON = { day: '☀', paper: '📄', sepia: '☕', warm: '🕯', night: '🌙' };
const THEME_NAME = { day: '낮', paper: '종이(킨들)', sepia: '세피아', warm: '어두운 곳 · 따뜻한 조명', night: '밤' };
const PAD = { l: 16, r: 12, t: 22, b: 26 };   // 글 둘레 — 제본 쪽(왼쪽)만 조금 넓게
const CURVE = 0;       // 위아래 가장자리는 곧게 (네 귀퉁이 모두 똑같이)
const ROOM_L = 5, ROOM_R = 4, ROOM_T = 0, ROOM_B = 0;     // 책 둘레: 왼쪽 제본 · 오른쪽 두께는 얇은 선만

const settings = Object.assign({ theme: 'day', fs: 19, lh: 1.8, font: 'notoserif' },
  JSON.parse(localStorage.getItem('txtbook.settings') || '{}'));
const saveSettings = () => localStorage.setItem('txtbook.settings', JSON.stringify(settings));

/* ───────── IndexedDB ───────── */
let db;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('txtbook', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('meta', { keyPath: 'id' });
      d.createObjectStore('text', { keyPath: 'id' });
      d.createObjectStore('state', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
function tx(store, mode, fn) {
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req && req.result);
    t.onerror = () => rej(t.error);
  });
}
const dbGet = (st, id) => tx(st, 'readonly', s => s.get(id));
const dbPut = (st, v) => tx(st, 'readwrite', s => s.put(v));
const dbDel = (st, id) => tx(st, 'readwrite', s => s.delete(id));
const dbAll = st => tx(st, 'readonly', s => s.getAll());

/* ───────── txt 정리 ───────── */
function decode(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch { return new TextDecoder('euc-kr').decode(buf); }   // 한글 txt 는 대부분 CP949
}

function tidy(t) {
  return t.replace(/ {2,}/g, ' ').trim()
    .replace(/ +([.,!?;:)\]}」』”’>])/g, '$1')            // 문장부호 앞 빈칸
    .replace(/([(\[{「『“‘<]) +/g, '$1')                   // 여는 괄호 뒤 빈칸
    .replace(/([가-힣][,.!?])(?=[가-힣])/g, '$1 ')           // ",흐름" → ", 흐름"
    .replace(/([가-힣]) (히|까|니다|니까|습니다|읍니다)(?=[\s.,!?”\]>]|$)/g, '$1$2')  // "공손 히" → "공손히"
    .replace(/([가-힣]{2,}) (는|을|를|에|의|로|에서|에게|으로|께서)(?=[\s.,!?”\]>]|$)/g, '$1$2'); // "관우 는" → "관우는"
}

function cleanText(raw) {
  const text = raw.replace(/^﻿/, '').replace(/\r\n?/g, '\n').replace(/\t/g, '    ').replace(/[ 　]/g, ' ');
  const lines = text.split('\n');
  const body = lines.filter(l => l.trim());
  const lens = body.map(l => l.trimEnd().length).filter(n => n >= 20);
  const hist = new Map(); lens.forEach(n => hist.set(n, (hist.get(n) || 0) + 1));
  let typical = 0, best = 0; hist.forEach((c, n) => { if (c > best) { best = c; typical = n; } });
  const near = lens.filter(n => Math.abs(n - typical) <= 3).length;
  const hardWrap = lens.length > 20 && near / lens.length > 0.45;              // 글자 수로 강제 줄바꿈된 파일
  const spaceMeans = body.filter(l => / $/.test(l)).length / Math.max(1, body.length) > 0.08; // 줄끝 빈칸 = 낱말 사이
  const indRatio = body.filter(l => /^\s/.test(l)).length / Math.max(1, body.length);
  const useIndent = indRatio > 0.003 && indRatio < 0.6;

  const paras = [];
  let buf = null, prev = '';
  const flush = () => { if (buf !== null) { const t = tidy(buf); if (t) paras.push(t); } buf = null; };
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) { flush(); continue; }
    if (!hardWrap) { flush(); buf = t; flush(); continue; }
    const ind = raw.length - raw.trimStart().length;
    if (buf === null || (useIndent && ind > 0)) { flush(); buf = t; }
    else {
      const join = spaceMeans ? (/\s$/.test(prev) ? ' ' : '') : ' ';
      buf += join + t;
    }
    prev = raw;
    if (raw.trimEnd().length < typical * 0.7 && /[.!?”"'」』>\]]$/.test(t)) flush();  // 짧게 끝난 줄 = 문단 끝
  }
  flush();

  // [대사] 가 많은 파일은 대사를 “ ” 로 바꾸고 따로 문단으로
  const all = paras.join('\n');
  const open = (all.match(/\[/g) || []).length, close = (all.match(/\]/g) || []).length;
  let out = paras;
  if (open > 30 && Math.abs(open - close) < open * 0.1) {
    out = [];
    for (const p of paras) {
      let last = 0;
      p.replace(/\[([^\[\]]*)\]/g, (m, inner, i) => {
        const before = p.slice(last, i).trim(); if (before) out.push(before);
        const q = inner.trim(); if (q) out.push('“' + q + '”');
        last = i + m.length; return m;
      });
      const rest = p.slice(last).trim(); if (rest) out.push(rest);
    }
    out = out.map(t => t.replace(/\[\s*/g, '“').replace(/\s*\]/g, '”'));   // 문단을 넘어간 대사의 남은 괄호
  }
  // 짧고 문장부호로 끝나지 않는 줄 = 제목
  return out.map(t => ({ t, h: t.length <= 20 && !/[.!?,”"'」』>)\]…]$/.test(t) }));
}

/* ───────── 책 상태 ───────── */
let book = null;        // {id,title,paras}
let text = '';          // 문단을 \n 으로 이은 전체 글 (오프셋 기준)
let paraStart = [];
let st = null;          // {id,pos,read:[[s,e]],bms:[{o,at}],hls:[{s,e}],opened}
let pages = [];         // [{s,e,lines:[{o,j,ind,h,blank,w:[[s,e]]}]}]
let pageRead = [];
let cur = 0;
let geo = null;         // 현재 판 크기

function loadBookText() {
  text = book.paras.map(p => p.t).join('\n');
  paraStart = []; let o = 0;
  for (const p of book.paras) { paraStart.push(o); o += p.t.length + 1; }
}

/* 구간 집합 */
function ivAdd(list, s, e) {
  const all = [...list, [s, e]].sort((a, b) => a[0] - b[0]); const out = [];
  for (const iv of all) { const l = out[out.length - 1]; if (l && iv[0] <= l[1]) l[1] = Math.max(l[1], iv[1]); else out.push([...iv]); }
  return out;
}
function ivSub(list, s, e) {
  const out = [];
  for (const [a, b] of list) { if (b <= s || a >= e) out.push([a, b]); else { if (a < s) out.push([a, s]); if (b > e) out.push([e, b]); } }
  return out;
}
function ivCover(list, s, e) { let c = 0; for (const [a, b] of list) c += Math.max(0, Math.min(b, e) - Math.max(a, s)); return c; }

/* ───────── 쪽 나누기 (캔버스로 직접 재서 줄을 만든다) ───────── */
const cv = document.createElement('canvas').getContext('2d');

let measureCache = { key: '', m: null };
function paginate() {
  const stage = $('#stage');
  const W = stage.clientWidth - PAD.l - PAD.r, H = stage.clientHeight - PAD.t - PAD.b;
  const fs = settings.fs, lineH = Math.round(fs * settings.lh);
  const per = Math.max(3, Math.floor(H / lineH));
  const family = fontOf(settings.font).css;
  geo = { W, H, fs, lineH, per };

  // 낱말 너비는 100px 로 한 번만 재 두고 글자 크기에 비례해 쓴다 — 핀치로 크기를 바꿔도 다시 재지 않아 바로 맞춰진다
  const key = family;
  if (measureCache.key !== key) measureCache = { key, m: [new Map(), new Map()] };
  const k = fs / 100;
  const mw = (s, bold) => {
    const c = measureCache.m[bold ? 1 : 0]; let v = c.get(s);
    if (v === undefined) { cv.font = `${bold ? '700 ' : ''}100px ${family}`; v = cv.measureText(s).width; c.set(s, v); }
    return v * k;
  };
  const sp = mw(' ', false);
  geo.sp = sp;
  const maxW = W - 1.5;

  const lines = [];
  book.paras.forEach((p, pi) => {
    const g = paraStart[pi], t = p.t, bold = p.h;
    if (bold && lines.length && !lines[lines.length - 1].blank) lines.push({ blank: true, o: g });
    const words = []; const re = /[^ ]+/g; let m;
    while ((m = re.exec(t))) words.push([m.index, m.index + m[0].length]);
    let cw = [], cwid = 0, first = !bold;
    let avail = maxW - (first ? fs : 0);
    const push = last => {
      lines.push({ o: g + (cw.length ? cw[0][0] : 0), w: cw.map(([a, b]) => [g + a, g + b]), j: !last && !bold, ind: first, h: bold });
      first = false; cw = []; cwid = 0; avail = maxW;
    };
    for (let [a, b] of words) {
      let w = mw(t.slice(a, b), bold);
      if (w > maxW) {                                  // 한 줄보다 긴 낱말 → 글자 단위로 자름
        if (cw.length) push(false);
        while (a < b) {
          let k = a + 1;
          while (k < b && mw(t.slice(a, k + 1), bold) <= avail) k++;
          if (k < b) { cw = [[a, k]]; push(false); a = k; }
          else { cw = [[a, b]]; cwid = mw(t.slice(a, b), bold); a = b; }
        }
        continue;
      }
      const need = cw.length ? cwid + sp + w : w;
      if (need <= avail) { cw.push([a, b]); cwid = need; continue; }
      // 한국 책처럼 음절 단위로도 끊어 줄 끝 빈틈을 줄인다 (닫는 부호는 앞 글자에 붙임)
      if (cw.length && avail - cwid > fs * 1.6) {
        const base = cwid + sp; let k = a;
        while (k < b - 1 && /[가-힣]/.test(t[k]) && base + mw(t.slice(a, k + 1), bold) <= avail) k++;
        while (k > a && /[.,!?;:)\]}」』”’>…·~-]/.test(t[k])) k--;
        if (k - a >= 1 && b - k >= 1) {
          cw.push([a, k]); push(false);
          a = k; w = mw(t.slice(a, b), bold);
        } else push(false);
      } else push(false);
      cw = [[a, b]]; cwid = w;
    }
    push(true);
    if (bold) lines.push({ blank: true, o: g + t.length });
  });

  allLines = lines;
  groupPages(0);

  const root = document.documentElement.style;
  root.setProperty('--fs', fs + 'px'); root.setProperty('--lh', lineH + 'px');
  root.setProperty('--sp', sp.toFixed(2) + 'px'); root.setProperty('--font', family);
  root.setProperty('--pl', PAD.l + 'px'); root.setProperty('--pr', PAD.r + 'px'); root.setProperty('--pt', PAD.t + 'px'); root.setProperty('--pb', PAD.b + 'px');
  calcRead();
}

/* 줄 목록을 쪽으로 묶는다. anchor 줄에서 한 쪽이 시작하게 — 위아래로 밀어 읽은 자리에서 쪽이 이어진다 */
let allLines = [];
function groupPages(anchor) {
  const L = allLines, per = geo.per, out = [];
  anchor = clamp(anchor, 0, Math.max(0, L.length - 1));
  for (let i = anchor; i > 0;) { const a = Math.max(0, i - per); out.unshift({ li: a, lines: L.slice(a, i) }); i = a; }
  for (let j = anchor; j < L.length;) {
    while (j < L.length && L[j].blank && j !== anchor) j++;           // 쪽 맨 위 빈 줄은 건너뜀
    if (j >= L.length) break;
    out.push({ li: j, lines: L.slice(j, j + per) }); j += per;
  }
  pages = out.length ? out : [{ li: 0, lines: [] }];
  pages.forEach(p => { const f = p.lines.find(l => !l.blank) || p.lines[0]; p.s = f ? f.o : 0; });
  for (let i = 0; i < pages.length; i++) pages[i].e = i + 1 < pages.length ? pages[i + 1].s : text.length;
  if (st) calcRead();
}
function lineIndexOf(off) {
  let lo = 0, hi = allLines.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (allLines[m].o <= off) lo = m; else hi = m - 1; }
  return lo;
}
function findPage(off) {
  let lo = 0, hi = pages.length - 1;
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (pages[mid].s <= off) lo = mid; else hi = mid - 1; }
  return lo;
}
function lineOf(off) {
  const p = findPage(off), ls = pages[p].lines; let li = 0;
  for (let i = 0; i < ls.length; i++) if (!ls[i].blank && ls[i].o <= off) li = i;
  return { p, li };
}
function calcRead() {
  pageRead = pages.map(() => false);               // 읽음 · 안 읽음 색은 없앰 (「여기까지」 표시 하나로)
}

/* ───────── 그리기 ───────── */
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function wordHTML(a, b) {
  const cuts = [a, b];
  for (const h of st.hls) if (h.e > a && h.s < b) { cuts.push(Math.max(a, h.s), Math.min(b, h.e)); }
  const pts = [...new Set(cuts)].sort((x, y) => x - y);
  let html = '';
  for (let i = 0; i + 1 < pts.length; i++) {
    const s = pts[i], e = pts[i + 1];
    const hl = st.hls.some(h => h.s <= s && h.e >= e);
    html += `<span class="s${hl ? ' hl' : ''}" data-o="${s}">${esc(text.slice(s, e))}</span>`;
  }
  return `<span class="wd">${html}</span>`;
}

function linesHTML(lines) {
  let html = '';
  const up = st && st.upto != null ? st.upto : -1;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (ln.blank) { html += `<div class="line" data-o="${ln.o}"></div>`; continue; }
    const nx = lines.slice(i + 1).find(l => !l.blank);
    const isUp = up >= ln.o && (nx ? up < nx.o : up <= (ln.w.length ? ln.w[ln.w.length - 1][1] : ln.o));
    const cls = 'line' + (ln.j && ln.w.length > 1 ? ' j' : '') + (ln.ind ? ' ind' : '') + (ln.h ? ' h' : '') + (isUp ? ' upto' : '');
    const upAttr = isUp ? ` data-up="여기까지 · ${st.uptoAt ? when(st.uptoAt) : ''}"` : '';
    html += `<div class="${cls}"${upAttr} data-o="${ln.o}">${ln.w.map(([a, b]) => wordHTML(a, b)).join('')}</div>`;
  }
  return html;
}
function pageHTML(i) {
  const pg = pages[i];
  let html = '<div class="content">' + linesHTML(pg.lines) + '</div>';
  if (st.bms.some(b => b.o >= pg.s && b.o < Math.max(pg.e, pg.s + 1))) html += '<div class="ribbon"></div>';
  html += `<div class="pno">${i + 1} / ${pages.length}</div>`;
  return html;
}

function renderInto(leaf, i) {
  const el = leaf.querySelector('.page');
  if (i < 0 || i >= pages.length) { el.innerHTML = ''; el.className = 'page'; return; }
  el.innerHTML = pageHTML(i);
  el.className = 'page' + (pageRead[i] ? ' read' : '');
  el.dataset.i = i;
}

const dayKey = d => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
let view = null;
function viewTick(next) {
  const now = performance.now();
  if (view && st && pages[view.page]) {
    const el = Math.min(now - view.t, 180000);
    if (el > 1500) {
      const d = new Date(), k = dayKey(d);
      st.days = st.days || {};
      const day = st.days[k] || (st.days[k] = { ms: 0, pg: 0, ch: 0, h: Array(24).fill(0) });
      day.ms += el; day.h[d.getHours()] += el;
      if (next === view.page + 1) {                                  // 앞으로 넘긴 쪽 = 읽은 쪽
        const pg = pages[view.page], ch = pg.e - pg.s;
        day.pg++; day.ch += ch;
        if (el >= 3000) { st.speed = st.speed || { ch: 0, ms: 0 }; st.speed.ch += ch; st.speed.ms += el; }
      }
    }
  }
  view = next == null ? null : { page: next, t: now };
}
function render() {
  if (!view || view.page !== cur) viewTick(cur);
  renderInto($('#top'), cur);
  dropCurl();
  setAngle(0);
  $('#under').style.visibility = 'hidden';
  drawEdges();
  updateFoot();
}

function updateFoot() {
  const n = pages.length;
  const pct = text.length ? Math.round(pages[cur].s / text.length * 100) : 0;
  $('#pos').textContent = `${cur + 1} / ${n}`;
  const sl = $('#slider'); sl.max = n; if (!sl.matches(':active')) sl.value = cur + 1;
}

/* 펼친 책: 쪽의 위아래 가장자리가 제본에서 모이고 바깥쪽으로 벌어진다(갈매기 날개).
   남은 쪽은 오른쪽 날개 밑으로, 넘긴 쪽은 왼쪽 날개 밑으로 부채꼴로 쌓인다 — 제본에선 0, 바깥으로 갈수록 두껍다.
   읽은 쪽은 다른 색 결 */
const dip = u => CURVE * Math.pow(1 - u, 3);
// side: 1 = 오른쪽 날개, -1 = 왼쪽 날개. t = 쌓인 깊이(px)
function wing(W, H, ox, oy, side = 1, t = 0) {
  const pts = [], N = 24;
  const X = u => ox + side * (u * W + t * 0.8 * u * u);
  // 왼쪽 날개는 멀어져 보이게 바깥 끝으로 갈수록 위아래를 줄인다
  const sh = () => 0;
  // 두께는 주로 바깥 옆면으로 — 아래로 많이 벌리면 책이 기울어 보인다
  for (let i = 0; i <= N; i++) { const u = i / N; pts.push([X(u), oy + dip(u) + sh(u)]); }
  for (let i = N; i >= 0; i--) { const u = i / N; pts.push([X(u), oy + H - dip(u) - sh(u)]); }
  return pts;
}
const polyCSS = pts => 'polygon(' + pts.map(([x, y]) => `${x.toFixed(1)}px ${y.toFixed(1)}px`).join(',') + ')';
function clipPages() {
  const st_ = $('#stage');
  const path = polyCSS(wing(st_.clientWidth, st_.clientHeight, 0, 0));
  document.querySelectorAll('.leaf > *').forEach(el => { el.style.clipPath = path; });
}
function drawEdges() {
  const n = pages.length, cv_ = $('#bed'), bk = $('#book'), sg = $('#stage');
  const dpr = window.devicePixelRatio || 1;
  const BW = bk.clientWidth, BH = bk.clientHeight;
  cv_.width = Math.round(BW * dpr); cv_.height = Math.round(BH * dpr);
  const c = cv_.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0); c.clearRect(0, 0, BW, BH);
  const W = sg.clientWidth, H = sg.clientHeight, ox = sg.offsetLeft, oy = sg.offsetTop;
  const LW = ox - 2;                                   // 왼쪽 날개: 비스듬히 보여 좁다
  const css = getComputedStyle(document.body);
  const col = { paper: css.getPropertyValue('--edge').trim(), line: css.getPropertyValue('--edgeLine').trim(),
                read: css.getPropertyValue('--edgeRead').trim(), page: css.getPropertyValue('--page').trim() };
  const max = clamp(n / 60, 1, ROOM_R - 1);           // 남은 쪽 두께는 얇은 선 몇 가닥
  const right = n > 1 ? Math.round(max * (n - 1 - cur) / (n - 1)) : 0;
  const left = n > 1 ? Math.round(max * cur / (n - 1)) : 0;
  const fill = (pts, color, stroke = true) => {
    c.beginPath(); pts.forEach(([x, y], i) => i ? c.lineTo(x, y) : c.moveTo(x, y)); c.closePath();
    c.fillStyle = color; c.fill();
    if (stroke) { c.strokeStyle = col.line; c.lineWidth = 0.5; c.stroke(); }
  };
  // 책 밑 그림자 (가장 깊은 결을 따라)
  c.save(); c.shadowColor = '#0004'; c.shadowBlur = 10; c.shadowOffsetY = 3;
  fill(wing(W, H, ox, oy, 1, right), col.paper, false);
  fill(wing(LW, H, ox, oy, -1, left), col.paper, false);
  c.restore();
  // 왼쪽 날개: 넘긴 쪽 — 깊은 결부터, 맨 위는 왼쪽 종이 자체
  for (let i = left; i >= 1; i--) {
    const k = clamp(Math.floor((1 - i / left) * cur), 0, Math.max(0, cur - 1));
    fill(wing(LW, H, ox, oy, -1, i), pageRead[k] ? col.read : col.paper);
  }
  fill(wing(LW, H, ox, oy, -1, 0), col.page);
  const g = c.createLinearGradient(ox - LW, 0, ox, 0);       // 제본으로 갈수록 어두워짐
  g.addColorStop(0, '#0000'); g.addColorStop(0.55, '#00000014'); g.addColorStop(1, '#00000055');
  fill(wing(LW, H, ox, oy, -1, 0), g, false);
  // 오른쪽 날개: 남은 쪽
  for (let i = right; i >= 1; i--) {
    const k = clamp(cur + Math.ceil(i / right * (n - 1 - cur)), 0, n - 1);
    fill(wing(W, H, ox, oy, 1, i), pageRead[k] ? col.read : col.paper);
  }
}

/* 아래 쌓인 종이를 끌거나 누르면 그 자리로 (훑어 넘기기) */
(() => {
  const bed = $('#bed'); let on = false, target = 0;
  const at = e => { const sg = $('#stage'), r = sg.getBoundingClientRect(); return clamp(Math.round((e.clientX - r.left) / r.width * (pages.length - 1)), 0, pages.length - 1); };
  const show = i => hud(`${i + 1} / ${pages.length}`);
  bed.addEventListener('pointerdown', e => {
    const r = $('#stage').getBoundingClientRect();
    if (e.clientY < r.bottom - CURVE - 4) return;     // 아래 쌓인 부분에서만
    on = true; target = at(e); show(target); try { bed.setPointerCapture(e.pointerId); } catch { }
  });
  bed.addEventListener('pointermove', e => { if (on) { target = at(e); show(target); } });
  const end = () => { if (!on) return; on = false; hud(null); if (target !== cur) { cur = target; render(); saveState(); } };
  bed.addEventListener('pointerup', end); bed.addEventListener('pointercancel', end);
})();

/* ───────── 넘기기 (접어 넘김) ─────────
   종이의 잡은 점 A(오른쪽 끝, 잡은 높이)가 P 로 끌려온다. A 와 P 의 한가운데를 지나는 선이 접힌 자리다.
   접힌 선 바깥쪽(귀퉁이 쪽)은 걷혀 아래 쪽이 보이고, 그 조각은 선에 대해 뒤집혀 종이 뒷면으로 얹힌다.
   아래를 잡으면 아래 귀퉁이부터 비스듬히, 가운데를 잡으면 곧게 접힌다 */
let flip = null;   // {dir, angle, ay, lift, dy}
let curl = null;
function buildCurl() {
  const el = document.createElement('div'); el.id = 'curl';
  el.innerHTML = '<div class="cast"><i></i></div><div class="lift"><div class="flap"><i></i></div></div>';
  $('#stage').appendChild(el);
  curl = { el, cast: el.firstChild, wrap: el.lastChild, flap: el.lastChild.firstChild };
}
function dropCurl() { if (curl) { curl.el.remove(); curl = null; } $('#top').style.clipPath = ''; }
// 볼록 다각형에서 (X−M)·n 의 부호가 sign 인 쪽만 남긴다
function cutPoly(poly, mx, my, nx, ny, sign) {
  const out = [], side = ([x, y]) => sign * ((x - mx) * nx + (y - my) * ny);
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], sa = side(a), sb = side(b);
    if (sa >= 0) out.push(a);
    if (sa * sb < 0) { const t = sa / (sa - sb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  return out;
}
function placeCurl(p) {               // p: 0 = 오른쪽에 펴짐, 1 = 왼쪽으로 다 넘어감
  const sg = $('#stage'), W = sg.clientWidth, H = sg.clientHeight, top = $('#top');
  const ax = W, ay = flip.ay;
  const px = W - 2 * W * p, wgt = Math.pow(Math.sin(Math.PI * clamp(p, 0, 1)), 0.6);
  // 제본에 묶여 있으니 잡은 점은 제본 위·아래 끝에서 원래 거리보다 멀어질 수 없다 (종이가 찢어지지 않게)
  const lo = H - Math.sqrt(Math.max(0, W * W + (H - ay) * (H - ay) - px * px)), hi = Math.sqrt(Math.max(0, W * W + ay * ay - px * px));
  // 접히는 각도 = 끄는 방향. 손가락이 간 방향 그대로 종이 귀퉁이가 따라오고(위로 끌면 가파르게, 옆으로 끌면 곧게,
  // 아래로 끌면 반대로 기운다), 거기에 잡은 높이만큼 기본 기울기를 더한다. 다 넘어갈 즈음엔 둘 다 사라져 반듯이 눕는다
  const follow = p < 0.5 ? 1 : wgt;
  const py = clamp(ay + flip.dy * (2 / FLIP_W) * follow - flip.lift * 0.4 * W * wgt, lo, hi);
  const d = Math.hypot(ax - px, ay - py);
  if (d < 1) { curl.el.style.visibility = 'hidden'; top.style.clipPath = ''; return; }
  curl.el.style.visibility = '';
  const nx = (ax - px) / d, ny = (ay - py) / d, mx = (ax + px) / 2, my = (ay + py) / 2;   // n: 접힌 선에서 귀퉁이 쪽
  const rect = [[0, 0], [W, 0], [W, H], [0, H]];
  const keep = cutPoly(rect, mx, my, nx, ny, -1), fold = cutPoly(rect, mx, my, nx, ny, 1);
  top.style.clipPath = keep.length > 2 ? polyCSS(keep) : 'polygon(0 0)';
  const foldCSS = fold.length > 2 ? polyCSS(fold) : 'polygon(0 0)';
  curl.cast.style.clipPath = foldCSS; curl.flap.style.clipPath = foldCSS;
  // 뒤집기: 접힌 선에 대한 거울상
  const k = 2 * (mx * nx + my * ny);
  curl.flap.style.transform = `matrix(${(1 - 2 * nx * nx).toFixed(5)},${(-2 * nx * ny).toFixed(5)},${(-2 * nx * ny).toFixed(5)},${(1 - 2 * ny * ny).toFixed(5)},${(k * nx).toFixed(2)},${(k * ny).toFixed(2)})`;
  // 접힌 선을 따라가는 그늘 띠 (선에서 귀퉁이 쪽으로 w 만큼)
  const L = 2 * (W + H), w = clamp(d * 0.3, 0, 70), deg = Math.atan2(ny, nx) * 180 / Math.PI;
  const band = `translate(${mx.toFixed(2)}px,${my.toFixed(2)}px) rotate(${deg.toFixed(3)}deg) translate(0,${-L / 2}px)`;
  for (const b of [curl.cast.firstChild, curl.flap.firstChild]) { b.style.width = w.toFixed(1) + 'px'; b.style.height = L + 'px'; b.style.transform = band; }
  curl.wrap.style.filter = `drop-shadow(0 0 ${clamp(d * 0.08, 0, 12).toFixed(1)}px rgba(0,0,0,${clamp(d / 200, 0, 0.3).toFixed(3)}))`;
}
function setAngle(a) {
  if (flip) flip.angle = a;
  if (curl && flip) placeCurl(-a / 180);
}
function startFlip(dir, gy = 0.8) {      // gy: 잡은 높이 (0 = 맨 위, 1 = 맨 아래)
  if (dir > 0 && cur >= pages.length - 1) { toast('마지막 쪽입니다'); return false; }
  if (dir < 0 && cur <= 0) { toast('첫 쪽입니다'); return false; }
  gy = clamp(gy, 0, 1);
  flip = { dir, angle: 0, ay: gy * $('#stage').clientHeight, lift: clamp((gy - 0.5) * 3.4, -1, 1), dy: 0 };     // 아래 · 위 5분의 1 안쪽이면 귀퉁이를 잡은 것과 같다
  const under = $('#under');
  renderInto(under, dir > 0 ? cur + 1 : cur); under.style.visibility = 'visible';
  if (dir < 0) renderInto($('#top'), cur - 1);         // 되넘길 때는 앞 쪽이 왼쪽에서 펴져 온다
  buildCurl();
  setAngle(dir > 0 ? 0 : -180);
  clearSel(); $('#lpmenu').hidden = true;
  return true;
}
const FLIP_W = 1.3;      // 손가락이 쪽 너비의 1.3배를 가면 다 넘어간다 (종이 귀퉁이가 손가락보다 조금 앞서 감)
function dragFlip(dx, dy) {
  const W = $('#stage').clientWidth * FLIP_W;
  flip.dy = dy;
  if (flip.dir > 0) setAngle(-180 * clamp(-dx / W, 0, 1));
  else setAngle(-180 + 180 * clamp(dx / W, 0, 1));
}
function endFlip(commit, v0 = 0) {
  const f = flip; if (!f) return;
  const target = f.dir > 0 ? (commit ? -180 : 0) : (commit ? 0 : -180);
  animateAngle(f.angle, target, () => {
    if (f.dir > 0 && commit) cur++;
    if (f.dir < 0 && commit) { cur--; }
    flip = null;
    render();
    saveState();
  }, v0);
}
let animating = false;
/* 놓은 뒤: 손가락 속도를 이어받아 부드럽게 가라앉는다 (튀지 않는 용수철). 처음에 휙 지나가지 않게 속도에 위 한계를 둔다 */
function animateAngle(from, to, done, v0 = 0) {     // v0: 놓을 때 속도 (도/초)
  animating = true;
  const w = 11;
  let x = from - to, v = clamp(v0, -520, 520), last = performance.now();
  const step = now => {
    const dt = Math.min(0.034, (now - last) / 1000); last = now;
    const c2 = v + w * x, e = Math.exp(-w * dt), nx = (x + c2 * dt) * e;
    v = (c2 - w * (x + c2 * dt)) * e;
    if (Math.abs(nx) < 2.5 || nx * (from - to) < 0) { setAngle(to); animating = false; done(); return; }
    x = nx;
    setAngle(clamp(to + x, -180, 0));
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}
function turn(dir) { if (animating || flip) return; if (startFlip(dir)) endFlip(true); }
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/* ───────── 읽음 / 북마크 / 형광펜 ───────── */
function addBookmark(off) {
  const { p, li } = lineOf(off);
  const same = st.bms.findIndex(b => { const x = lineOf(b.o); return x.p === p && x.li === li; });
  if (same >= 0) { st.bms.splice(same, 1); toast('북마크 해제'); }
  else { st.bms.push({ o: off, at: Date.now() }); toast(`북마크 · ${p + 1}쪽 ${li + 1}번째 줄`); }
  if (navigator.vibrate) navigator.vibrate(25);
  render(); saveState();
}
function snippet(o, max = 60) {
  const pi = paraOf(o), end = paraStart[pi] + book.paras[pi].t.length;
  while (o > paraStart[pi] && text[o - 1] !== ' ') o--;          // 줄이 낱말 가운데서 시작해도 낱말 처음부터
  let s = text.slice(o, Math.min(end, o + 160));
  const m = s.match(/^.*?[.!?”](?=\s|$)/); if (m) s = m[0];
  return s.length > max ? s.slice(0, max) + '…' : s;
}
function paraOf(o) { let lo = 0, hi = paraStart.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (paraStart[m] <= o) lo = m; else hi = m - 1; } return lo; }

function openPanel() {
  const items = [...st.bms.map(b => ({ k: 'bm', o: b.o, ref: b })), ...st.hls.map(h => ({ k: 'hl', o: h.s, ref: h }))].sort((a, b) => a.o - b.o);
  if (st.upto != null) items.unshift({ k: 'up', o: st.upto });
  const ul = $('#marks'); ul.innerHTML = '';
  if (!items.length) ul.innerHTML = '<li class="hint" style="cursor:default">빈 곳을 길게 누르거나, 글을 골라 「북마크」를 누르면 여기 모입니다.</li>';
  for (const it of items) {
    const { p, li } = lineOf(it.o);
    const li_ = document.createElement('li'); if (it.k === 'hl') li_.className = 'hlx';
    const body = it.k === 'hl' ? text.slice(it.ref.s, Math.min(it.ref.e, it.ref.s + 120)) : snippet(it.o);
    li_.innerHTML = `<span class="k">${{ bm: '🔖', hl: '🖍', up: '📍' }[it.k]}</span><div class="t"><small>${it.k === 'up' ? `여기까지 읽음 · ${st.uptoAt ? when(st.uptoAt) + ' · ' : ''}` : ''}${p + 1}쪽 · ${li + 1}번째 줄</small><span>${esc(body)}</span></div><button class="del ib" aria-label="지우기">✕</button>`;
    li_.onclick = e => {
      if (e.target.closest('.del')) {
        if (it.k === 'up') st.upto = null; else if (it.k === 'bm') st.bms.splice(st.bms.indexOf(it.ref), 1); else st.hls.splice(st.hls.indexOf(it.ref), 1);
        saveState(); render(); openPanel(); return;
      }
      closePanel(); goTo(it.o, true);
    };
    ul.appendChild(li_);
  }
  $('#panel').hidden = false;
}
function closePanel() { $('#panel').hidden = true; }
function goTo(off, flash) {
  cur = findPage(off); render(); saveState();
  if (flash) {
    const lines = [...$('#top').querySelectorAll('.line')];
    const ln = lines.filter(l => +l.dataset.o <= off).pop();
    if (ln) ln.classList.add('flash');
  }
}

/* 선택 */
function selRange() {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return null;
  const r = sel.getRangeAt(0);
  if (!$('#top').contains(r.commonAncestorContainer)) return null;
  const s = nodeOff(r.startContainer, r.startOffset, false), e = nodeOff(r.endContainer, r.endOffset, true);
  if (s == null || e == null || e <= s) return null;
  return { s, e };
}
function nodeOff(node, off, isEnd) {
  if (node.nodeType === 3) { const sp = node.parentElement.closest('.s'); return sp ? +sp.dataset.o + off : null; }
  const kids = node.childNodes;
  const target = isEnd ? kids[off - 1] : kids[off];
  if (!target) return null;
  const segs = target.nodeType === 1 ? (target.matches('.s') ? [target] : [...target.querySelectorAll('.s')]) : [];
  if (!segs.length) return null;
  const sp = isEnd ? segs[segs.length - 1] : segs[0];
  return +sp.dataset.o + (isEnd ? sp.textContent.length : 0);
}
function clearSel() { const s = getSelection(); if (s && !s.isCollapsed) s.removeAllRanges(); $('#selbar').hidden = true; }
let selTimer;
document.addEventListener('selectionchange', () => {
  clearTimeout(selTimer);
  selTimer = setTimeout(() => {
    const r = selRange(), bar = $('#selbar');
    if (!r) { bar.hidden = true; return; }
    const rect = getSelection().getRangeAt(0).getBoundingClientRect();
    if (bar.hidden) popAt(bar, rect.left + rect.width / 2, rect.top);
  }, 120);
});
async function copyText(t) {
  try { await navigator.clipboard.writeText(t); }
  catch { const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
}
$('#selbar').addEventListener('click', async e => {
  const act = e.target.closest('button')?.dataset.act; if (!act) return;
  const r = selRange();
  if (act === 'close' || !r) { clearSel(); return; }
  const t = text.slice(r.s, r.e);
  if (act === 'copy') { await copyText(t); toast('복사했습니다'); }
  if (act === 'bookmark') { addBookmark(r.s); }
  if (act === 'upto') { setUpto(r.s); }
  if (act === 'highlight') {
    const inside = st.hls.find(h => h.s <= r.s && h.e >= r.e);
    if (inside) { st.hls.splice(st.hls.indexOf(inside), 1); toast('형광펜 지움'); }
    else { st.hls = st.hls.filter(h => h.e <= r.s || h.s >= r.e); st.hls.push(r); toast('형광펜'); }
    saveState(); render();
  }
  if (act === 'share') {
    if (navigator.share) { try { await navigator.share({ text: t + `\n— ${book.title}` }); } catch { } }
    else { await copyText(t); toast('공유가 안 되는 브라우저라 복사했습니다'); }
  }
  clearSel();
});

/* ───────── 손짓 ───────── */
const ptrs = new Map();
let g = null, longTimer = null, lastTap = null, tapTimer = null;
const stage = $('#stage');

stage.addEventListener('pointerdown', e => {
  if (animating) return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (ptrs.size >= 2) {
    // 두 손가락이 되면 하던 것(넘기기·줄 간격 미리보기·길게 누르기)을 모두 되돌리고 핀치만
    clearTimeout(longTimer);
    if (g && g.mode === 'roll') endRoll(false);
    if (flip && !animating) endFlip(false);
    if (g && (g.mode === 'pinch' || g.mode === 'after')) return;
    const [a, b] = [...ptrs.values()];
    g = { mode: 'pinch', d0: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)), scale: 1 };
    clearSel();
    return;
  }
  if (g && g.mode === 'after') return;          // 핀치 뒤 남은 손가락은 다 뗄 때까지 무시
  g = { mode: 'pending', x0: e.clientX, y0: e.clientY, t0: performance.now(), target: e.target,
        hadSel: !!selRange(), hist: [[performance.now(), e.clientX]] };
  clearTimeout(longTimer);
  longTimer = setTimeout(onLong, 520);
});
stage.addEventListener('contextmenu', e => { if (!e.target.closest('.wd')) e.preventDefault(); });

window.addEventListener('pointermove', e => {
  if (!ptrs.has(e.pointerId) || !g) return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (g.mode === 'after') return;
  if (g.mode === 'pinch') {
    if (ptrs.size < 2) return;
    const [a, b] = [...ptrs.values()];
    const fs = clamp(Math.round(settings.fs * Math.pow(Math.hypot(a.x - b.x, a.y - b.y) / g.d0, 0.75)), 12, 40);
    g.scale = fs / settings.fs;
    $('#top .content').style.transform = `scale(${g.scale})`;
    hud(`글자 ${Math.round(settings.fs * g.scale)}`);
    return;
  }
  const dx = e.clientX - g.x0, dy = e.clientY - g.y0;
  g.hist.push([performance.now(), e.clientX]); if (g.hist.length > 8) g.hist.shift();
  if (g.mode === 'pending') {
    if (Math.hypot(dx, dy) < 10) return;
    clearTimeout(longTimer);
    if (g.hadSel || g.longFired || selRange()) { g.mode = 'none'; return; }
    if (Math.abs(dx) > Math.abs(dy)) { const r = stage.getBoundingClientRect(); g.mode = startFlip(dx < 0 ? 1 : -1, (g.y0 - r.top) / r.height) ? 'flip' : 'none'; }
    else if (Math.abs(dy) > Math.abs(dx)) { g.mode = 'none'; return; }    // 위아래로 밀기는 아무 일 없음
    else return;
  }
  if (g.mode === 'flip') dragFlip(dx, dy);
  if (g.mode === 'roll') moveRoll(e.clientY - g.y0);
});

/* 위아래로 밀기: 지금 쪽 위아래 줄을 이어 붙여 손가락을 따라 움직이고, 놓으면 가까운 줄에서 쪽을 다시 묶는다 */
let roll = null;
function startRoll() {
  const li = pages[cur].li, per = geo.per, from = Math.max(0, li - per), to = Math.min(allLines.length, li + per * 2);
  const c = $('#top .content');
  c.innerHTML = `<div class="roll">${linesHTML(allLines.slice(from, to))}</div>`;
  roll = { li, from, el: c.firstChild, k: 0, minK: -(li - from), maxK: Math.max(0, Math.min(to - li - per, allLines.length - 1 - li)) };
  roll.el.style.transform = `translateY(${-(li - from) * geo.lineH}px)`;
  clearSel();
}
function moveRoll(dy) {
  if (!roll) return;
  const k = clamp(-dy / geo.lineH, roll.minK, roll.maxK);
  roll.k = k;
  roll.el.style.transform = `translateY(${(-(roll.li - roll.from) - k) * geo.lineH}px)`;
}
function endRoll(commit) {
  if (!roll) return;
  const r = roll; roll = null;
  const k = commit ? Math.round(r.k) : 0;
  if (!k) { render(); return; }
  r.el.style.transition = 'transform .12s ease-out';
  r.el.style.transform = `translateY(${(-(r.li - r.from) - k) * geo.lineH}px)`;
  setTimeout(() => {
    const li = clamp(r.li + k, 0, allLines.length - 1);
    groupPages(li);
    cur = Math.max(0, pages.findIndex(p => p.li === li));
    render(); saveState();
  }, 130);
}

/* 미리보기(글자 확대·줄 간격)를 지금 설정값으로 되돌림 */
function resetPreview() {
  const c = $('#top .content'); if (c) c.style.transform = '';
  if (geo) document.documentElement.style.setProperty('--lh', geo.lineH + 'px');
}
function pointerEnd(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  if (!g) return;
  clearTimeout(longTimer);
  if (g.mode === 'after') { if (!ptrs.size) g = null; return; }
  if (g.mode === 'pinch') {
    const fs = clamp(Math.round(settings.fs * g.scale), 12, 40);
    g = ptrs.size ? { mode: 'after' } : null; hud(null);
    resetPreview();
    if (fs !== settings.fs) { settings.fs = fs; saveSettings(); relayout(); hudFlash(`글자 ${fs}`); }
    return;
  }
  const dx = e.clientX - g.x0;
  if (g.mode === 'flip') {
    const h = g.hist, [t2, x2] = h[h.length - 1], [t1, x1] = h.find(([t]) => t2 - t <= 90) || h[0];   // 놓기 직전 움직임만 본다
    const v = (x2 - x1) / Math.max(1, t2 - t1);                       // px/ms
    const W = stage.clientWidth;
    const prog = flip.dir > 0 ? -dx / W : dx / W;
    const vf = flip.dir > 0 ? -v : v;                                  // 넘기는 쪽으로의 속도
    // 살짝만 당겨도 넘어간다 (엄지로 조금 끄는 정도). 되돌리려면 반대쪽으로 다시 밀다가 놓는다
    const go = vf > 0.35 || (prog * W > 22 && vf > -0.08);
    endFlip(e.type !== 'pointercancel' && go, v * 1000 * 180 / (W * FLIP_W));
  } else if (g.mode === 'roll') {
    endRoll(e.type !== 'pointercancel');
  } else if (g.mode === 'pending' && !g.longFired && e.type !== 'pointercancel') {
    onTap(e);
  }
  g = null;
}
window.addEventListener('pointerup', pointerEnd);
window.addEventListener('pointercancel', pointerEnd);

function onTap(e) {
  if (g.hadSel) { clearSel(); return; }
  const now = performance.now();
  if (!$('#lpmenu').hidden) { $('#lpmenu').hidden = true; return; }
  showUI(true);                  // 한 번 두드리기 = 툴바 열기. 닫기는 열린 뒤 아무 데나 누르기 (#scrim)
}

function onLong() {
  if (!g || g.mode !== 'pending') return;
  g.longFired = true;
  if (g.target.closest && g.target.closest('.wd')) return;   // 글 위 = 브라우저 글 선택에 맡김
  const y = g.y0;
  const lines = [...$('#top').querySelectorAll('.line')];
  let off = pages[cur].s;
  for (const l of lines) { const r = l.getBoundingClientRect(); if (r.top <= y && l.textContent) off = +l.dataset.o; }
  if (navigator.vibrate) navigator.vibrate(15);
  openLpMenu(off, g.x0, g.y0);
}
/* 빈 곳 길게 누르기 메뉴: 여기까지 / 북마크 */
/* 누른 자리 바로 위에 살짝 떠오르는 작은 메뉴 (위가 좁으면 아래로) */
function popAt(m, x, y) {
  m.hidden = false; m.classList.remove('in'); void m.offsetWidth;
  const w = m.offsetWidth, h = m.offsetHeight;
  let top = y - h - 12, below = false;
  if (top < 8) { top = y + 34; below = true; }
  m.style.left = clamp(x - w / 2, 8, innerWidth - w - 8) + 'px';
  m.style.top = clamp(top, 8, innerHeight - h - 8) + 'px';
  m.classList.toggle('below', below); m.classList.add('in');
}
function openLpMenu(off, x, y) {
  const m = $('#lpmenu');
  m.dataset.o = off;
  m.querySelector('[data-act=upto]').textContent = sameLine(st.upto, off) ? '📍 여기까지 지우기' : '📍 여기까지';
  m.querySelector('[data-act=bm]').textContent = st.bms.some(b => sameLine(b.o, off)) ? '🔖 북마크 지우기' : '🔖 북마크';
  popAt(m, x, y);
}
function sameLine(a, b) { if (a == null || b == null) return false; const x = lineOf(a), y = lineOf(b); return x.p === y.p && x.li === y.li; }
const DOW = '일월화수목금토';
const pad2 = n => String(n).padStart(2, '0');
function when(at) { const d = new Date(at); return `${d.getMonth() + 1}.${d.getDate()}(${DOW[d.getDay()]}) ${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
function setUpto(off) {
  if (sameLine(st.upto, off)) { st.upto = null; toast('여기까지 표시를 지웠습니다'); }
  else {
    const at = Date.now();
    st.upto = off; st.uptoAt = at;
    (st.uptoLog = st.uptoLog || []).push({ o: off, at });             // 통계용 기록
    const { p, li } = lineOf(off); toast(`여기까지 읽음 · ${p + 1}쪽 ${li + 1}번째 줄`);
  }
  render(); saveState();
}
$('#lpmenu').addEventListener('click', e => {
  const act = e.target.closest('button')?.dataset.act; if (!act) return;
  const off = +$('#lpmenu').dataset.o; $('#lpmenu').hidden = true;
  if (act === 'upto') setUpto(off); else addBookmark(off);
});

/* 키보드 · 휠 (PC 에서 볼 때) */
window.addEventListener('keydown', e => {
  if ($('#reader').hidden || !$('#panel').hidden) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') turn(1);
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') turn(-1);
  else if (e.key === '+' || e.key === '=') { settings.fs = clamp(settings.fs + 1, 12, 40); saveSettings(); relayout(); hudFlash(`글자 ${settings.fs}`); }
  else if (e.key === '-') { settings.fs = clamp(settings.fs - 1, 12, 40); saveSettings(); relayout(); hudFlash(`글자 ${settings.fs}`); }
  else if (e.key === 'ArrowDown') { settings.lh = clamp(+(settings.lh + 0.1).toFixed(1), 1.2, 3.2); saveSettings(); relayout(); hudFlash(`줄 간격 ${settings.lh}`); }
  else if (e.key === 'ArrowUp') { settings.lh = clamp(+(settings.lh - 0.1).toFixed(1), 1.2, 3.2); saveSettings(); relayout(); hudFlash(`줄 간격 ${settings.lh}`); }
});
stage.addEventListener('wheel', e => {
  e.preventDefault();
  if (e.ctrlKey) { settings.fs = clamp(settings.fs + (e.deltaY < 0 ? 1 : -1), 12, 40); saveSettings(); relayout(); hudFlash(`글자 ${settings.fs}`); }
  else if (Math.abs(e.deltaY) > 20) turn(e.deltaY > 0 ? 1 : -1);
}, { passive: false });

/* ───────── 화면 조각 ───────── */
function hud(t) { const h = $('#hud'); if (t == null) h.hidden = true; else { h.textContent = t; h.hidden = false; } }
let hudT; function hudFlash(t) { hud(t); clearTimeout(hudT); hudT = setTimeout(() => hud(null), 700); }
let toastT; function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => el.hidden = true, 1600); }

function applyTheme() {
  document.body.className = settings.theme;
  $('#themeBtn').textContent = THEME_ICON[settings.theme];
  $('meta[name=theme-color]').content = getComputedStyle(document.body).getPropertyValue('--bg').trim();
  $('#fontBtn').style.fontFamily = fontOf(settings.font).css;
}

function sizeStage() {
  const bk = $('#book'), sg = $('#stage');
  const w = Math.min(window.innerWidth - ROOM_L - ROOM_R, 760);
  bk.style.width = (w + ROOM_L + ROOM_R) + 'px';
  sg.style.left = ROOM_L + 'px'; sg.style.top = ROOM_T + 'px';
  sg.style.width = w + 'px';
  sg.style.height = (bk.clientHeight - ROOM_T - ROOM_B) + 'px';
  clipPages();
}

/* 고른 웹 글꼴을 이 책에 쓰인 글자만큼 받아 둔 뒤 잰다 (안 받으면 쪽이 어긋남) */
let fontJob = { key: '', p: null };
function ensureFont() {
  const f = fontOf(settings.font);
  if (!f.face || !document.fonts) return Promise.resolve();
  const key = f.id + '|' + (book && book.id);
  if (fontJob.key === key) return fontJob.p;       // 같은 글꼴·책이면 받던(받은) 것을 그대로 — 크기와 상관없음
  const chars = [...new Set(text)].join('');
  const job = Promise.all([document.fonts.load(`${settings.fs}px "${f.face}"`, chars), document.fonts.load(`700 ${settings.fs}px "${f.face}"`, chars)]);
  fontJob = { key, p: Promise.race([job, new Promise(r => setTimeout(r, 6000))]).catch(() => {}) };
  return fontJob.p;
}

let layoutSeq = 0;
async function relayout() {
  if (!book) return;
  const my = ++layoutSeq;
  const anchor = pages.length ? pages[cur].s : st.pos;
  resetPreview();
  viewTick(null);
  sizeStage();
  await ensureFont();
  if (my !== layoutSeq || !book) return;          // 그 사이 다른 바꾸기가 왔으면 그것만
  paginate();
  cur = findPage(anchor);
  render();
}

/* ───────── 저장 ───────── */
let saveT;
function saveState() {
  if (!st) return;
  st.pos = pages[cur] ? pages[cur].s : st.pos;
  st.opened = Date.now();
  clearTimeout(saveT);
  saveT = setTimeout(() => dbPut('state', st), 300);
}

/* ───────── 서재 ───────── */
let libDir = '';                       // 책장에서 지금 보고 있는 폴더 ('' = 맨 위)
const inDir = (d, base) => !base || d === base || d.startsWith(base + '/');
function goDir(d) {
  if (d) history.pushState({ lib: d }, ''); else if (history.state && history.state.lib) history.replaceState(null, '');
  libDir = d; showLibrary(); $('#library').scrollTop = 0;
}
function drawLibHead() {
  const h = $('#library header h1'), up = $('#libUp');
  up.hidden = !libDir;
  h.textContent = libDir ? '📁 ' + libDir.split('/').pop() : '책장';
  h.title = libDir ? '책장 / ' + libDir.split('/').join(' / ') : '';
}
/* 크롬은 손가락이 닿기 전에 쌓은 방문 기록은 뒤로 키가 건너뛴다(앱을 열자마자 책이 뜬 경우 → 사이트 밖으로 나감).
   그럴 땐 처음 만질 때 쌓는다 */
let pendingPush = null;
function pushWhenTouched(state) {
  const ua = navigator.userActivation;
  if (!ua || ua.isActive) { history.pushState(state, ''); return; }
  pendingPush = state;
}
for (const t of ['pointerup', 'touchend', 'keydown', 'click'])
  addEventListener(t, () => { if (pendingPush && book) { history.pushState(pendingPush, ''); } pendingPush = null; }, true);
async function showLibrary() {
  viewTick(null);
  if (st) { clearTimeout(saveT); await dbPut('state', st); }
  book = null; st = null; pages = [];
  document.documentElement.classList.remove('resume');
  $('#reader').hidden = true; $('#library').hidden = false; closePanel(); clearSel();
  const all = await dbAll('meta'), states = await dbAll('state');
  const sMap = new Map(states.map(s => [s.id, s]));
  const recent = m => sMap.get(m.id)?.opened || m.added;
  all.sort((a, b) => recent(b) - recent(a));
  // 지금 폴더(libDir)에 바로 든 책, 그리고 한 단계 아래 폴더들
  if (libDir && !all.some(m => inDir(m.dir || '', libDir))) libDir = '';     // 다 지워진 폴더면 맨 위로
  const metas = all.filter(m => (m.dir || '') === libDir);
  const subs = new Map();
  for (const m of all) {
    const d = m.dir || '';
    if (d === libDir || !inDir(d, libDir)) continue;
    const name = d.slice(libDir ? libDir.length + 1 : 0).split('/')[0];
    const f = subs.get(name) || subs.set(name, { name, ids: [], last: 0 }).get(name);
    f.ids.push(m.id); f.last = Math.max(f.last, recent(m));
  }
  drawLibHead();
  const ul = $('#books'); ul.innerHTML = '';
  $('#empty').hidden = all.length > 0;
  // 폴더: 책 상자. 누르면 들어가고, 길게 누르면 안의 책을 모두 고른다
  for (const f of [...subs.values()].sort((a, b) => b.last - a.last)) {
    const li = document.createElement('li');
    li.className = 'spine folder';
    li.innerHTML = `<div class="bk box"><b>${esc(f.name)}</b><small>${f.ids.length}권</small></div>`;
    li.title = `📁 ${f.name} · ${f.ids.length}권`;
    if (f.ids.every(id => picked.has(id))) li.classList.add('picked');
    let t = null, longed = false;
    li.onpointerdown = () => { longed = false; t = setTimeout(() => { longed = true; if (navigator.vibrate) navigator.vibrate(20); const on = !f.ids.every(id => picked.has(id)); f.ids.forEach(id => on ? picked.add(id) : picked.delete(id)); togglePick(null, false); showLibrary(); }, 550); };
    li.onpointerup = li.onpointerleave = li.onpointercancel = () => clearTimeout(t);
    li.oncontextmenu = e => e.preventDefault();
    li.onclick = () => { if (longed) return; if (picked.size) { const on = !f.ids.every(id => picked.has(id)); f.ids.forEach(id => on ? picked.add(id) : picked.delete(id)); togglePick(null, false); showLibrary(); return; } goDir(libDir ? libDir + '/' + f.name : f.name); };
    ul.appendChild(li);
  }
  // 책꽂이: 책등이 선반에 꽂힌다. 두께 = 글 양, 높이·색은 책마다 고정, 아래 띠 = 읽은 만큼
  const COLORS = ['#7a2e2e', '#2f4a6b', '#3f5e3a', '#6b4f2a', '#4a3a6b', '#2d5a5a', '#8a5a2b', '#5a2f4a', '#3b3b3b', '#6b2f2f'];
  for (const m of metas) {
    const s = sMap.get(m.id), pct = s && m.chars ? Math.round(s.pos / m.chars * 100) : 0;
    const h = [...m.id].reduce((x, ch) => (x * 33 + ch.charCodeAt(0)) >>> 0, 5);
    const li = document.createElement('li');
    li.className = 'spine';
    li.style.setProperty('--w', clamp(Math.round(m.chars / 6000), 30, 62) + 'px');
    li.style.setProperty('--h', (150 + h % 34) + 'px');
    li.style.setProperty('--c', COLORS[h % COLORS.length]);
    li.innerHTML = `<div class="bk"><b>${esc(m.title)}</b><i style="height:${pct}%"></i><small>${pct}%</small></div>`;
    li.title = `${m.title} · ${pct}% · ${(m.chars / 10000).toFixed(1)}만 자 (길게 누르면 지우기)`;
    li.dataset.id = m.id;
    if (picked.has(m.id)) li.classList.add('picked');
    let t = null, longed = false;
    li.onpointerdown = () => { longed = false; t = setTimeout(() => { longed = true; if (navigator.vibrate) navigator.vibrate(20); togglePick(m.id, true); }, 550); };
    li.onpointerup = li.onpointerleave = li.onpointercancel = () => clearTimeout(t);
    li.oncontextmenu = e => e.preventDefault();
    li.onclick = () => { if (longed) return; if (picked.size) togglePick(m.id); else openBook(m.id); };
    ul.appendChild(li);
  }
}

/* 책꽂이에서 길게 누르면 고르기 — 이어서 누르는 책도 함께 골라진다. 위에 공유 · 지우기 */
const picked = new Set();
function togglePick(id, on) {
  if (id != null) { if (on === true) picked.add(id); else if (picked.has(id)) picked.delete(id); else picked.add(id); }
  document.querySelectorAll('#books .spine').forEach(li => li.classList.toggle('picked', picked.has(li.dataset.id)));
  const n = picked.size;
  $('#pickbar').hidden = !n; $('#fab').hidden = !!n;
  $('#pickCount').textContent = `${n}권 골랐음`;
}
function clearPick() { picked.clear(); togglePick(null, false); }
async function bookFile(id) {
  const [m, t] = await Promise.all([dbGet('meta', id), dbGet('text', id)]);
  const body = t.paras.map(p => p.h ? '\n' + p.t + '\n' : '  ' + p.t).join('\n');
  return new File(['\uFEFF' + body], m.title.replace(/[\\/:*?"<>|]/g, '_') + '.txt', { type: 'text/plain' });
}
async function sharePicked() {
  const files = await Promise.all([...picked].map(bookFile));
  const url = location.origin + location.pathname;
  const text = `책 ${files.length}권을 보냅니다. 「책장」에서 열면 책처럼 넘겨 읽을 수 있어요: ${url}`;
  if (navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files, title: '책장', text }); clearPick(); } catch (e) { if (e.name !== 'AbortError') toast('공유하지 못했습니다'); }
    return;
  }
  // 파일 공유가 안 되는 브라우저: 내려받기 + 주소 복사
  for (const f of files) { const a = document.createElement('a'); a.href = URL.createObjectURL(f); a.download = f.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000); }
  await copyText(text); toast('파일을 내려받고, 책장 주소를 복사했습니다'); clearPick();
}
async function deletePicked() {
  const n = picked.size;
  if (!confirm(`책 ${n}권을 이 기기에서 지울까요? 북마크와 읽은 자리도 함께 지워집니다.`)) return;
  for (const id of picked) { await dbDel('meta', id); await dbDel('text', id); await dbDel('state', id); }
  clearPick(); showLibrary(); toast(`${n}권 지웠습니다`);
}
$('#pickShare').onclick = sharePicked;
$('#pickDel').onclick = deletePicked;
$('#pickClose').onclick = clearPick;

/* 다른 앱에서 「공유 → 책장」으로 보낸 파일 받기 (홈 화면에 설치한 안드로이드). 서비스 워커가 받아 둔 것을 꽂는다 */
async function takeInbox() {
  if (!('caches' in window)) return;
  const c = await caches.open('txtbook-inbox'); const keys = await c.keys(); if (!keys.length) return;
  let n = 0, last = null;
  for (const k of keys) {
    try {
      const r = await c.match(k); const name = decodeURIComponent(r.headers.get('x-name') || 'book.txt');
      const res = await readAny(new File([await r.blob()], name));
      last = await saveBook(res.paras, name, res.size, res.title); n++;
    } catch (e) { toast(e.message); }
    await c.delete(k);
  }
  if (history.replaceState && location.search) history.replaceState(null, '', location.pathname);
  if (n) { toast(`${n}권 받았습니다`); await showLibrary(); }
}

async function openBook(id) {
  if (!(history.state && history.state.book)) pushWhenTouched({ book: id, lib: libDir });
  const [m, t, s] = await Promise.all([dbGet('meta', id), dbGet('text', id), dbGet('state', id)]);
  book = { id, title: m.title, paras: t.paras };
  localStorage.setItem('txtbook.last', id);          // 다음에 열면 책꽂이를 거치지 않고 이 책부터
  st = Object.assign({ id, pos: 0, read: [], bms: [], hls: [], opened: Date.now() }, s || {});
  loadBookText();
  $('#library').hidden = true; $('#reader').hidden = false;
  document.documentElement.classList.remove('resume');
  $('#reader').classList.remove('ui');
  document.title = book.title;
  await ensureFont();
  pages = [];
  sizeStage(); paginate();
  cur = findPage(st.upto != null ? st.upto : st.pos);      // 「여기까지」를 찍어 두었으면 그 자리부터, 없으면 마지막에 보던 쪽
  render();
}

/* ───────── 파일 → 문단 ─────────
   txt 는 강제 줄바꿈을 다시 잇고, 나머지는 글만 뽑아 같은 책 화면으로 읽는다.
   그림·표·쪽 모양은 버린다. 스캔한 PDF(글자 없는 그림)는 못 읽는다. */
const LIB = {
  pdf: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs',
  pdfWorker: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs',
  pdfCmaps: 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/cmaps/',
  zip: 'https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js',
};
function loadScript(src) {
  return new Promise((res, rej) => { const el = document.createElement('script'); el.src = src; el.onload = res; el.onerror = () => rej(new Error('라이브러리를 못 받았습니다 (인터넷 확인)')); document.head.appendChild(el); });
}
async function zipOf(buf) { if (!window.JSZip) await loadScript(LIB.zip); return window.JSZip.loadAsync(buf); }
const blocksToParas = blocks => blocks
  .map(b => ({ t: tidy(b.t.replace(/\s+/g, ' ')), h: !!b.h }))
  .filter(p => p.t)
  .map(p => ({ t: p.t, h: p.h || (p.t.length <= 20 && !/[.!?,”"'」』>)\]…]$/.test(p.t)) }));

// HTML · EPUB 장: 글이 든 가장 안쪽 덩어리마다 한 문단, 제목 태그는 제목
const BLOCK = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,dd,dt,td,th,div,section,article';
function htmlBlocks(doc) {
  const out = [];
  doc.querySelectorAll('script,style,nav').forEach(e => e.remove());
  for (const el of doc.querySelectorAll(BLOCK)) {
    if (el.querySelector(BLOCK)) {                       // 안에 덩어리가 또 있으면 바깥 글만
      const own = [...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' ').trim();
      if (own) out.push({ t: own });
      continue;
    }
    const t = el.textContent.trim(); if (t) out.push({ t, h: /^H\d$/.test(el.tagName) });
  }
  return out;
}
function parseMarkup(text, type = 'text/html') {
  let d = new DOMParser().parseFromString(text, type);
  if (d.querySelector('parsererror')) d = new DOMParser().parseFromString(text, 'text/html');
  return d;
}

async function readEpub(buf) {
  const zip = await zipOf(buf);
  const cont = parseMarkup(await zip.file('META-INF/container.xml').async('string'), 'application/xml');
  const opfPath = cont.querySelector('rootfile').getAttribute('full-path');
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const opf = parseMarkup(await zip.file(opfPath).async('string'), 'application/xml');
  const items = new Map([...opf.querySelectorAll('manifest > item')].map(i => [i.getAttribute('id'), i.getAttribute('href')]));
  const title = opf.querySelector('metadata title, title')?.textContent.trim();
  const blocks = [];
  for (const ref of opf.querySelectorAll('spine > itemref')) {
    const href = items.get(ref.getAttribute('idref')); if (!href) continue;
    const f = zip.file(decodeURIComponent(base + href)); if (!f) continue;
    blocks.push(...htmlBlocks(parseMarkup(await f.async('string'), 'application/xhtml+xml')));
  }
  return { paras: blocksToParas(blocks), title };
}

async function readDocx(buf) {
  const zip = await zipOf(buf);
  const doc = parseMarkup(await zip.file('word/document.xml').async('string'), 'application/xml');
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const blocks = [];
  for (const p of doc.getElementsByTagNameNS(W, 'p')) {
    let t = '';
    for (const n of p.getElementsByTagNameNS(W, '*')) {
      if (n.localName === 't') t += n.textContent;
      else if (n.localName === 'tab') t += ' ';
      else if (n.localName === 'br') t += '\n';
    }
    const style = p.getElementsByTagNameNS(W, 'pStyle')[0]?.getAttributeNS(W, 'val') || '';
    t.split('\n').forEach(x => blocks.push({ t: x, h: /heading|title|제목/i.test(style) }));
  }
  return { paras: blocksToParas(blocks) };
}

async function readPdf(buf) {
  const pdfjs = await import(LIB.pdf);
  pdfjs.GlobalWorkerOptions.workerSrc = LIB.pdfWorker;
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(buf), cMapUrl: LIB.pdfCmaps, cMapPacked: true }).promise;
  const blocks = []; let cur = null, chars = 0;
  for (let n = 1; n <= pdf.numPages; n++) {
    if (n % 10 === 1) toast(`PDF 읽는 중… ${n} / ${pdf.numPages}`);
    const page = await pdf.getPage(n);
    const tc = await page.getTextContent();
    // 같은 높이의 글 조각을 한 줄로
    const lines = [];
    for (const it of tc.items) {
      if (!it.str) continue;
      const x = it.transform[4], y = it.transform[5], size = Math.hypot(it.transform[2], it.transform[3]) || 10;
      let ln = lines.find(l => Math.abs(l.y - y) < size * 0.4);
      if (!ln) { ln = { y, x, size, parts: [] }; lines.push(ln); }
      ln.parts.push({ x, s: it.str, w: it.width }); ln.x = Math.min(ln.x, x);
    }
    lines.sort((a, b) => b.y - a.y);
    lines.forEach(l => { l.parts.sort((a, b) => a.x - b.x); let t = '', end = null;
      for (const p of l.parts) { if (end !== null && p.x - end > l.size * 0.25 && !/\s$/.test(t)) t += ' '; t += p.s; end = p.x + p.w; }
      l.t = t.trim(); });
    const body = lines.filter(l => l.t && !/^[-–—\s]*\d+[-–—\s]*$/.test(l.t));   // 쪽 번호 버림
    const left = Math.min(...body.map(l => l.x));
    const gaps = body.slice(1).map((l, i) => body[i].y - l.y).filter(g => g > 0).sort((a, b) => a - b);
    const gap = gaps.length ? gaps[gaps.length >> 1] : 14;
    body.forEach((l, i) => {
      chars += l.t.length;
      const prev = body[i - 1];
      const newPara = !cur || (prev && prev.y - l.y > gap * 1.45) || l.x - left > l.size * 0.8 || l.size > (prev?.size || l.size) * 1.15;
      if (newPara) { cur = { t: l.t, h: prev && l.size > prev.size * 1.15 }; blocks.push(cur); }
      else cur.t += ' ' + l.t;
    });
  }
  if (chars < 20) throw new Error('글자가 없는 PDF 입니다 (스캔한 그림 PDF 는 읽을 수 없음)');
  return { paras: blocksToParas(blocks) };
}

async function readAny(f) {
  const ext = (f.name.match(/\.([^.]+)$/) || [])[1]?.toLowerCase() || '';
  const buf = await f.arrayBuffer();
  let r;
  if (ext === 'pdf') r = await readPdf(buf);
  else if (ext === 'epub') r = await readEpub(buf);
  else if (ext === 'docx') r = await readDocx(buf);
  else if (ext === 'html' || ext === 'htm' || ext === 'xhtml') r = { paras: blocksToParas(htmlBlocks(parseMarkup(decode(buf)))) };
  else if (['hwp', 'hwpx', 'doc', 'ppt', 'pptx', 'xls', 'xlsx'].includes(ext)) throw new Error(`.${ext} 는 아직 못 읽습니다 — PDF 나 txt 로 저장해서 열어 주세요`);
  else r = { paras: cleanText(decode(buf)) };                        // txt · md · 그 밖의 글 파일
  if (!r.paras.length) throw new Error('읽을 글이 없습니다');
  return { ...r, size: buf.byteLength };
}

async function saveBook(paras, name, size, title, dir) {
  title = (title || name.replace(/\.[^.]+$/, '')).trim() || '제목 없음';
  const chars = paras.reduce((n, p) => n + p.t.length + 1, 0);
  const key = name.replace(/\.txt$/i, '');               // 예전 txt 책과 같은 id
  const id = 'b' + Array.from(key + '|' + size).reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7).toString(36);
  const old = await dbGet('meta', id);
  if (dir == null) dir = old ? old.dir || '' : '';
  await dbPut('meta', { id, title, chars, dir, added: old ? old.added : Date.now() });
  await dbPut('text', { id, paras });
  return id;
}
// 예전 txt 호출 그대로 (책 id 가 같게 유지)
async function importBuffer(buf, name) { return saveBook(cleanText(decode(buf)), name, buf.byteLength); }

/* 파일 찾기: 떠 있는 버튼 — 끌면 옮겨지고(자리 기억), 누르면 파일 고르기 */
(() => {
  const fab = $('#fab');
  const pos = JSON.parse(localStorage.getItem('txtbook.fab') || 'null');
  const place = (x, y) => {
    x = clamp(x, 6, innerWidth - fab.offsetWidth - 6); y = clamp(y, 6, innerHeight - fab.offsetHeight - 6);
    fab.style.left = x + 'px'; fab.style.top = y + 'px'; fab.style.right = 'auto'; fab.style.bottom = 'auto';
    return { x, y };
  };
  if (pos) requestAnimationFrame(() => place(pos.x, pos.y));
  let d = null;
  fab.addEventListener('pointerdown', e => { const r = fab.getBoundingClientRect(); d = { dx: e.clientX - r.left, dy: e.clientY - r.top, x0: e.clientX, y0: e.clientY, moved: false }; try { fab.setPointerCapture(e.pointerId); } catch { } });
  fab.addEventListener('pointermove', e => {
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 8) return;
    d.moved = true; fab.classList.add('drag');
    d.p = place(e.clientX - d.dx, e.clientY - d.dy);
  });
  fab.addEventListener('pointerup', () => {
    if (!d) return;
    fab.classList.remove('drag');
    if (d.moved) localStorage.setItem('txtbook.fab', JSON.stringify(d.p)); else pickBooks();
    d = null;
  });
  fab.addEventListener('pointercancel', () => { d = null; fab.classList.remove('drag'); });
  addEventListener('resize', () => { const r = fab.getBoundingClientRect(); if (fab.style.left) place(r.left, r.top); });
})();
/* ＋ : 폴더 고르기를 이 브라우저가 할 수 있으면 「파일 / 폴더」를 묻고, 못 하면 바로 파일 고르기(여러 개) */
const canFolder = 'webkitdirectory' in document.createElement('input');
function pickBooks() { if (canFolder) $('#addSheet').hidden = false; else $('#file').click(); }
$('#addSheet').onclick = e => {
  const act = e.target.closest('button')?.dataset.act;
  $('#addSheet').hidden = true;
  if (act === 'files') $('#file').click(); else if (act === 'folder') $('#folder').click();
};
const BOOK_EXT = /\.(txt|md|text|csv|log|pdf|epub|docx|html?|xhtml)$/i;
async function importFiles(list) {
  const files = [...list].filter(f => BOOK_EXT.test(f.name));
  if (!files.length) { toast('읽을 수 있는 책 파일이 없습니다 (txt · PDF · EPUB · docx · HTML)'); return; }
  let ok = 0, last = null; const bad = [];
  for (const [i, f] of files.entries()) {
    toast(files.length > 1 ? `책 꽂는 중… ${i + 1} / ${files.length}` : '글을 뽑는 중…');
    const rel = (f.webkitRelativePath || '').split('/').slice(0, -1).join('/');
    const dir = [libDir, rel].filter(Boolean).join('/');
    try { const r = await readAny(f); last = await saveBook(r.paras, f.name, r.size, r.title, dir); ok++; }
    catch (err) { console.error(f.name, err); bad.push(f.name); }
  }
  if (files.length === 1 && last) { openBook(last); return; }
  await showLibrary();
  toast(`${ok}권 꽂았습니다` + (bad.length ? ` · ${bad.length}개는 못 읽음` : ''));
}
for (const id of ['#file', '#folder']) $(id).onchange = e => { const l = [...e.target.files]; e.target.value = ''; if (l.length) importFiles(l); };
$('#toLib').onclick = () => history.state && history.state.book ? history.back() : showLibrary();
$('#libUp').onclick = () => history.state && history.state.lib === libDir && libDir ? history.back() : goDir(libDir.split('/').slice(0, -1).join('/'));
function showUI(on) {
  $('#reader').classList.toggle('ui', on);
  if (on) { clearSel(); $('#lpmenu').hidden = true; }      // 툴바가 뜨면 고른 글 · 길게 누르기 메뉴는 치운다
}
/* 툴바가 열린 동안: 쪽 어디를 눌러도 툴바만 닫힌다 */
(() => {
  const sc = $('#scrim');
  sc.addEventListener('pointerdown', e => { e.preventDefault(); e.stopPropagation(); showUI(false); });
  for (const t of ['click', 'contextmenu', 'touchend']) sc.addEventListener(t, e => e.preventDefault(), { passive: false });
})();
/* 왼쪽 아래 손잡이(가로줄 둘): 누르거나 위로 끌면 아래 툴바가 올라온다 */
(() => {
  const gr = $('#grab'); let y0 = null;
  gr.addEventListener('pointerdown', e => { y0 = e.clientY; e.stopPropagation(); });
  gr.addEventListener('pointermove', e => { if (y0 !== null && y0 - e.clientY > 12) { showUI(true); y0 = null; } });
  gr.addEventListener('pointerup', () => { if (y0 !== null) showUI(true); y0 = null; });
  // 툴바를 아래로 밀면 다시 숨김
  const bar = $('#bar'); let by = null;
  bar.addEventListener('pointerdown', e => { if (e.target === bar) by = e.clientY; });
  bar.addEventListener('pointermove', e => { if (by !== null && e.clientY - by > 12) { showUI(false); by = null; } });
  bar.addEventListener('pointerup', () => { by = null; });
})();
/* 폰의 뒤로 키 = 책꽂이로 */
// 뒤로 키: 책 → 그 책이 있던 폴더 → 위 폴더 → … → 맨 위 책장 → 사이트 밖
addEventListener('popstate', () => {
  const s = history.state || {};
  if (s.book && book) return;
  libDir = s.lib || '';
  showLibrary();
});

// 두드릴 때 브라우저가 단어를 골라 검색 창을 띄우는 것(크롬 「터치하여 검색」)을 막는다. 길게 눌러 고른 글은 그대로 둔다
stage.addEventListener('touchend', e => { if (!selRange() && e.cancelable) e.preventDefault(); }, { passive: false });
// 📍 = 가장 최근에 찍은 「여기까지」 자리로 바로
$('#uptoBtn').onclick = () => {
  if (!st || st.upto == null) { toast('찍어 둔 「여기까지」가 없습니다'); return; }
  cur = findPage(st.upto); render(); saveState(); showUI(false);
  toast(`여기까지 · ${st.uptoAt ? when(st.uptoAt) : ''}`);
};
$('#bmBtn').onclick = () => openPanel();
$('#statBtn').onclick = () => openStats();
$('#closeStats').onclick = () => { $('#stats').hidden = true; };

/* ───────── 통계 ───────── */
const fmtMin = ms => { const m = Math.round(ms / 60000); return m < 60 ? `${m}분` : `${Math.floor(m / 60)}시간 ${m % 60}분`; };
const fmtN = n => n.toLocaleString('ko-KR');
function hourType(h) {
  const sum = (a, b) => h.slice(a, b).reduce((x, y) => x + y, 0);
  const slots = [['🌅 아침형', sum(5, 9)], ['☀️ 오전형', sum(9, 12)], ['🍱 점심 독서가', sum(12, 14)], ['☕ 오후형', sum(14, 18)], ['🌆 저녁형', sum(18, 22)], ['🦉 밤 올빼미형', sum(22, 24) + sum(0, 5)]];
  slots.sort((a, b) => b[1] - a[1]);
  return slots[0][1] ? slots[0][0] : '';
}
function bars(vals, labels, fmt, today) {        // 한 계열 막대: 범례 없이, 가장 큰 막대만 값 표시, 누르면 값
  const max = Math.max(1, ...vals), top = vals.indexOf(Math.max(...vals));
  return `<div class="chart">` + vals.map((v, i) => `<div class="col${i === today ? ' today' : ''}" data-tip="${labels[i]} · ${fmt(v)}">
    ${i === top && v ? `<em>${fmt(v)}</em>` : ''}<i style="height:${v ? Math.max(3, v / max * 100) : 0}%"></i><span>${labels[i].replace(/^.*?(\d+)$/, '$1')}</span></div>`).join('') + `</div><p class="tip">막대를 누르면 값이 보입니다</p>`;
}
async function openStats() {
  viewTick(cur);                                   // 지금까지 읽던 시간도 넣고
  const days = st.days || {}, now = new Date();
  const today = days[dayKey(now)] || { ms: 0, pg: 0, ch: 0 };
  // 최근 14일
  const keys = [], vals = [], labels = [];
  for (let i = 13; i >= 0; i--) { const d = new Date(now); d.setDate(d.getDate() - i); const k = dayKey(d); keys.push(k); vals.push((days[k]?.ms || 0) / 60000); labels.push(`${d.getMonth() + 1}/${d.getDate()}(${DOW[d.getDay()]}) ${d.getDate()}`); }
  // 연속 읽은 날 (1분 이상)
  let streak = 0; for (let i = 0; i < 365; i++) { const d = new Date(now); d.setDate(d.getDate() - i); const ms = days[dayKey(d)]?.ms || 0; if (ms >= 60000) streak++; else if (i > 0) break; }
  // 속도 · 남은 시간 · 다 읽는 날
  const sp = st.speed && st.speed.ms > 120000 ? st.speed.ch / (st.speed.ms / 60000) : 0;
  const left = text.length - pages[cur].s;
  const leftMin = sp ? left / sp : 0;
  const recent = keys.slice(-7).map(k => days[k]?.ms || 0).filter(x => x > 0);
  const perDay = recent.length ? recent.reduce((a, b) => a + b, 0) / 7 / 60000 : 0;
  let finish = '';
  if (sp && perDay > 1) { const d = new Date(now); d.setDate(d.getDate() + Math.ceil(leftMin / perDay)); finish = `${d.getMonth() + 1}월 ${d.getDate()}일(${DOW[d.getDay()]})`; }
  // 시간대
  const hours = Array(24).fill(0); Object.values(days).forEach(d => d.h && d.h.forEach((v, i) => hours[i] += v));
  const type = hourType(hours);
  // 모두 합
  const allMs = Object.values(days).reduce((a, d) => a + d.ms, 0), allCh = Object.values(days).reduce((a, d) => a + d.ch, 0);
  const best = Object.entries(days).sort((a, b) => b[1].ms - a[1].ms)[0];
  const states = await dbAll('state'), shelfMs = states.reduce((a, s) => a + Object.values(s.days || {}).reduce((x, d) => x + d.ms, 0), 0);
  // 여기까지 기록
  const log = (st.uptoLog || []).slice().sort((a, b) => b.at - a.at).slice(0, 12);
  const logHTML = log.map((u, i) => {
    const { p } = lineOf(u.o), prev = log[i + 1], gap = prev ? p - lineOf(prev.o).p : null;
    return `<li><b>${when(u.at)}</b><span>${p + 1}쪽</span><small>${gap === null ? '첫 기록' : (gap >= 0 ? `+${gap}쪽` : `${gap}쪽`)}</small></li>`;
  }).join('');
  const pct = Math.round(pages[cur].s / Math.max(1, text.length) * 100);
  $('#statsBody').innerHTML = `
    <h3>${esc(book.title)}</h3>
    <div class="prog"><i style="width:${pct}%"></i></div><p class="sub">${cur + 1} / ${pages.length}쪽 · ${pct}%</p>
    <div class="tiles">
      <div><small>오늘</small><b>${fmtMin(today.ms)}</b><span>${today.pg}쪽 넘김</span></div>
      <div><small>연속</small><b>${streak ? `🔥 ${streak}일` : '—'}</b><span>${streak > 1 ? '매일 읽는 중' : '하루 1분이면 이어져요'}</span></div>
      <div><small>읽는 속도</small><b>${sp ? `${fmtN(Math.round(sp))}자` : '재는 중'}</b><span>${sp ? '1분에' : '몇 쪽 더 넘기면 나와요'}</span></div>
      <div><small>끝까지</small><b>${sp ? fmtMin(leftMin * 60000) : '—'}</b><span>${finish ? `이대로면 ${finish} 완독` : (sp ? '최근 7일 기록이 쌓이면 날짜도' : '')}</span></div>
    </div>
    <h4>최근 14일 읽은 시간 <small>분</small></h4>
    ${bars(vals.map(v => Math.round(v)), labels, v => `${v}분`, 13)}
    <h4>언제 읽나 ${type ? `<small>${type}</small>` : ''}</h4>
    ${bars(hours.map(v => Math.round(v / 60000)), hours.map((_, i) => `${i}시 ${i}`), v => `${v}분`, now.getHours())}
    <h4>📍 여기까지 기록</h4>
    ${logHTML ? `<ul class="uplog">${logHTML}</ul>` : '<p class="sub">빈 곳을 길게 눌러 「여기까지」를 찍으면 날짜·시간과 함께 쌓입니다.</p>'}
    <h4>재미로 보는 숫자</h4>
    <ul class="fun">
      <li>이 책에서 넘긴 글 <b>${fmtN(allCh)}자</b> — 원고지 <b>${fmtN(Math.round(allCh / 200))}장</b>, A4 <b>${fmtN(Math.round(allCh / 1800))}쪽</b> 분량</li>
      <li>이 책 읽은 시간 <b>${fmtMin(allMs)}</b>${best && best[1].ms ? ` · 가장 많이 읽은 날 <b>${best[0].slice(5).replace('-', '/')}</b> (${fmtMin(best[1].ms)})` : ''}</li>
      <li>책꽂이 전체 <b>${states.length}권</b> · 모두 <b>${fmtMin(shelfMs)}</b></li>
    </ul>`;
  $('#statsBody').querySelectorAll('.chart').forEach(ch => ch.addEventListener('click', e => {
    const col = e.target.closest('.col'); if (!col) return;
    ch.querySelectorAll('.col.on').forEach(c => c.classList.remove('on')); col.classList.add('on');
    ch.nextElementSibling.textContent = col.dataset.tip.replace(/ \d+ ·/, ' ·');
  }));
  $('#stats').hidden = false;
}
$('#closePanel').onclick = () => closePanel();
$('#themeBtn').onclick = () => {
  settings.theme = THEMES[(THEMES.indexOf(settings.theme) + 1) % THEMES.length];
  saveSettings(); applyTheme(); drawEdges(); toast(THEME_NAME[settings.theme]);
};
$('#fontBtn').onclick = () => {
  const ul = $('#fonts'); ul.innerHTML = '';
  for (const f of FONT_LIST) {
    const li = document.createElement('li');
    li.className = f.id === fontOf(settings.font).id ? 'on' : '';
    li.innerHTML = `<b style="font-family:${f.css.replace(/"/g, "'")}">${f.name}</b><span style="font-family:${f.css.replace(/"/g, "'")}">가을 하늘 공활한데 높고 구름 없이</span>`;
    li.onclick = async () => { $('#fontSheet').hidden = true; if (f.id === settings.font) return; settings.font = f.id; saveSettings(); applyTheme(); toast(`${f.name} 불러오는 중…`); await relayout(); toast(f.name); };
    ul.appendChild(li);
  }
  const row = document.createElement('li');
  row.className = 'lhrow';
  row.innerHTML = `<b>줄 간격</b><input type="range" min="1.2" max="3.2" step="0.1" value="${settings.lh}"><span>${settings.lh.toFixed(1)}</span>`;
  const rg = row.querySelector('input');
  rg.oninput = () => { row.querySelector('span').textContent = (+rg.value).toFixed(1); document.documentElement.style.setProperty('--lh', Math.round(settings.fs * rg.value) + 'px'); };
  rg.onchange = () => { settings.lh = +rg.value; saveSettings(); relayout(); };
  ul.appendChild(row);
  $('#fontSheet').hidden = false;
  if (document.fonts) FONT_LIST.forEach(f => f.face && document.fonts.load(`16px "${f.face}"`, f.name + '가을 하늘 공활한데 높고 구름 없이'));
};
// 위 막대 스크롤: 끄는 동안 쪽수만 보여 주고, 놓으면 그 쪽으로
$('#slider').oninput = e => { const i = +e.target.value - 1; $('#pos').textContent = `${i + 1} / ${pages.length}`; };
$('#slider').onchange = e => { cur = +e.target.value - 1; render(); saveState(); };
$('#fontSheet').onclick = e => { if (e.target.id === 'fontSheet') $('#fontSheet').hidden = true; };

let rzT; window.addEventListener('resize', () => { clearTimeout(rzT); rzT = setTimeout(relayout, 150); });
/* 새 판 확인: 홈 화면에 설치한 앱은 새로 고침 단추가 없고 뒤에 계속 살아 있어서 옛 판이 남는다.
   앱으로 돌아올 때마다 올라가 있는 파일이 바뀌었는지 보고, 바뀌었으면 다시 연다 (보던 쪽으로 돌아온다) */
let verTag = null;
async function checkUpdate() {
  if (location.protocol === 'file:') return;
  try {
    const tags = await Promise.all(['./', 'app.js', 'style.css'].map(async u => {
      const r = await fetch(u, { method: 'HEAD', cache: 'no-store' });
      return r.ok ? (r.headers.get('etag') || r.headers.get('last-modified') || '').replace(/^W\//, '').replace(/-gzip/, '') : null;
    }));
    if (tags.some(t => !t)) return;
    const t = tags.join('|');
    if (verTag === null) { verTag = t; return; }
    if (t === verTag) return;
    if (st) { viewTick(null); await dbPut('state', st); }
    location.reload();
  } catch { }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { if (st) { viewTick(null); dbPut('state', st); } }
  else if (book && !$('#reader').hidden) view = { page: cur, t: performance.now() };
  if (!document.hidden) checkUpdate();
});

(async () => {
  applyTheme();
  db = await openDB();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  // 보던 책이 있으면 책꽂이를 거치지 않고 바로 그 자리로. 공유로 받은 파일이 있을 때는 책꽂이부터
  const last = localStorage.getItem('txtbook.last');
  if (last && !location.search && await dbGet('meta', last).catch(() => null)) {
    // 그 책이 든 폴더를 바닥 자리로 깔아 두고 책을 연다 — 뒤로 키를 누르면 그 폴더 책장으로
    libDir = (await dbGet('meta', last)).dir || '';
    history.replaceState(libDir ? { lib: libDir } : null, '');
    try { await openBook(last); } catch { await showLibrary(); }
  } else await showLibrary();
  takeInbox();
  checkUpdate();
})();

window.__txtbook = { importBuffer, openBook, cleanText, decode, readAny, saveBook };
