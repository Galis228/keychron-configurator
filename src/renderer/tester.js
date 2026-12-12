// Вкладка «Тест клавиш»: проверка переключателей (матрица / события ОС), звуки и тренажёр печати.
'use strict';
import { hidFromEvent, hidForChar, isCyr } from './macrosteps.js';
import { play, setVolume, loadCustom, SOUND_IDS } from './sounds.js';
import { randomWords, randomPassage } from './texts.js';

let C = null; // контекст из app.js
const ls = {
  get: (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* переполнено */ } },
};

const T = {
  mode: 'keys',
  counts: new Map(), // индекс клавиши → число нажатий
  down: new Set(),
  matrix: ls.get('testMatrix', true),
  matrixOk: true,
  polling: false,
  prev: null,
  sound: ls.get('soundOn', false),
  soundId: ls.get('soundId', 'click'),
  vol: ls.get('soundVol', 60),
};

// ======================= Схема клавиатуры =======================
function kbKeys() { return C.state.def ? C.state.def.layouts.keys : []; }

function renderKb() {
  const el = C.$('testKb');
  if (!C.state.def || !el.parentElement.clientWidth) return;
  const keys = kbKeys();
  const { maxX, maxY } = C.layoutSize(keys);
  const U = C.fitUnit(el.parentElement, maxX, 24, 54);
  el.innerHTML = '';
  el.style.width = `${maxX * U}px`;
  el.style.height = `${maxY * U}px`;
  el.style.setProperty('--kfs', `${Math.max(9, Math.round(U * 0.2))}px`);
  const nextIdx = T.mode === 'type' ? nextKeyIdx() : new Set();
  keys.forEach((k, i) => {
    const code = C.state.keymap[0][C.keyIndex(k)];
    const d = C.state.kc.describe(code);
    const div = document.createElement('div');
    div.className = 'key';
    if (k.color === 'mod' || k.color === 'accent') div.classList.add('mod');
    if (k.ei !== undefined) div.classList.add('knob');
    const n = T.counts.get(i) || 0;
    if (T.mode === 'keys' && n) div.classList.add('tested');
    if (T.down.has(i)) div.classList.add('down');
    if (nextIdx.has(i)) div.classList.add('next');
    div.dataset.idx = i;
    C.placeKey(div, k, U);
    div.innerHTML = `<div class="cap">${C.esc(d.label)}${T.mode === 'keys' && n ? `<sup>${n}</sup>` : ''}</div>`;
    div.title = d.title;
    el.appendChild(div);
  });
  renderCount();
}

function keyEl(i) { return document.querySelector(`#testKb .key[data-idx="${i}"]`); }

function renderCount() {
  const total = kbKeys().length;
  const done = [...T.counts.keys()].length;
  C.$('testCount').textContent = C.t('test.count', { n: done, total });
}

function press(i, kind) {
  T.down.add(i);
  T.counts.set(i, (T.counts.get(i) || 0) + 1);
  const el = keyEl(i);
  if (el) {
    el.classList.add('down');
    if (T.mode === 'keys') {
      el.classList.add('tested');
      const n = T.counts.get(i);
      const cap = el.firstElementChild;
      let sup = cap.querySelector('sup');
      if (!sup) { sup = document.createElement('sup'); cap.appendChild(sup); }
      sup.textContent = n;
    }
  }
  if (T.sound) play(T.soundId, kind, i);
  if (T.mode === 'keys') renderCount();
}
function release(i) {
  T.down.delete(i);
  keyEl(i)?.classList.remove('down');
}

// ======================= Матрица =======================
function matrixMap() {
  const m = new Map();
  kbKeys().forEach((k, i) => {
    const key = `${k.row},${k.col}`;
    if (!m.has(key)) m.set(key, []);
    m.get(key).push(i);
  });
  return m;
}

async function pollLoop() {
  if (T.polling) return;
  T.polling = true;
  const map = matrixMap();
  const { rows, cols } = C.state.def.matrix;
  T.prev = null;
  try {
    while (C.getTab() === 'test' && T.matrix && T.mode === 'keys' && C.state.kb && document.visibilityState !== 'hidden') {
      let cur;
      try {
        cur = await C.state.kb.getMatrixState(rows, cols, C.state.protocol >= 12);
      } catch (e) {
        T.matrixOk = false;
        T.matrix = false;
        renderMatrixToggle();
        C.toast(C.t('test.matrixFail'), true);
        break;
      }
      if (T.prev) {
        for (let r = 0; r < rows; r++) {
          const ch = cur[r] ^ T.prev[r];
          if (!ch) continue;
          for (let c = 0; c < cols; c++) {
            const bit = 2 ** c;
            if (!(Math.floor(ch / bit) % 2)) continue;
            const isDown = Math.floor(cur[r] / bit) % 2 === 1;
            (map.get(`${r},${c}`) || []).forEach((i) => {
              const k = kbKeys()[i];
              const kind = k.w >= 4 ? 'space' : '';
              if (isDown) press(i, kind); else release(i);
            });
          }
        }
      }
      T.prev = cur;
      await new Promise((r) => setTimeout(r, 15));
    }
  } finally {
    T.polling = false;
  }
}

function renderMatrixToggle() {
  C.$('matrixToggle').classList.toggle('on', T.matrix);
  C.$('testHint').textContent = T.mode === 'type' ? C.t('type.hint') : C.t(T.matrix ? 'test.hintMatrix' : 'test.hintEvents');
}

// ======================= События ОС =======================
function onKey(e) {
  if (!C.state.def || C.getTab() !== 'test' || !C.$('modal').classList.contains('hidden')) return;
  if (e.target && (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT')) return;
  if (T.mode === 'type') { onTypeKey(e); return; }
  e.preventDefault();
  if (T.matrix) return; // нажатия читаются из матрицы
  if (e.repeat) return;
  const hid = hidFromEvent(e);
  const idxs = C.keysForHid0(hid);
  const kind = e.code === 'Space' ? 'space' : e.code === 'Enter' ? 'enter' : '';
  idxs.forEach((i) => (e.type === 'keydown' ? press(i, kind) : release(i)));
}

// ======================= Звуки =======================
function renderSounds() {
  C.$('soundToggle').classList.toggle('on', T.sound);
  C.$('soundVol').value = T.vol;
  const g = C.$('soundGrid');
  g.innerHTML = '';
  SOUND_IDS.forEach((id) => {
    const b = document.createElement('button');
    b.className = 'sound' + (id === T.soundId ? ' active' : '');
    b.textContent = id === 'custom' && ls.get('soundCustomName', '') ? `${C.t('snd.custom')}: ${ls.get('soundCustomName', '')}` : C.t(`snd.${id}`);
    b.onclick = async () => {
      if (id === 'custom') {
        const ok = await pickCustom();
        if (!ok) return;
      }
      T.soundId = id;
      ls.set('soundId', id);
      if (!T.sound) { T.sound = true; ls.set('soundOn', true); }
      setVolume(T.vol / 100);
      play(id, '', Math.floor(Math.random() * 10));
      renderSounds();
    };
    g.appendChild(b);
  });
}
function pickCustom() {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'audio/*';
    inp.onchange = () => {
      const f = inp.files[0];
      if (!f) { resolve(false); return; }
      if (f.size > 1.5 * 1024 * 1024) { C.toast(C.t('snd.tooBig'), true); resolve(false); return; }
      const rd = new FileReader();
      rd.onload = async () => {
        try {
          await loadCustom(rd.result);
          ls.set('soundCustom', rd.result);
          ls.set('soundCustomName', f.name.replace(/\.[^.]+$/, '').slice(0, 18));
          resolve(true);
        } catch { C.toast(C.t('snd.bad'), true); resolve(false); }
      };
      rd.readAsDataURL(f);
    };
    inp.click();
  });
}

// ======================= Тренажёр печати =======================
const P = {
  src: ls.get('typeSrc', 'time'), // time | words | lit
  lang: ls.get('typeLang', 'ru'),
  len: ls.get('typeLen', 30),
  text: '', author: '', litIdx: -1,
  pos: 0, typed: [], start: 0, finished: true, timer: null,
  log: [], // {t, exp, got, ok}
  sec: [], // по секундам: {raw, errors, correct}
  weak: null,
};

const LETTER_ROWS = {
  en: ['qwertyuiop', 'asdfghjkl', 'zxcvbnm'],
  ru: ['йцукенгшщзхъ', 'фывапролджэ', 'ячсмитьбю'],
  uk: ['йцукенгшщзхї', 'фівапролджє', 'ячсмитьбю'],
};

function newText(same = false) {
  if (!same) {
    if (P.weak) {
      P.text = weakWords(P.weak, P.lang, 25);
      P.author = C.t('type.weakSrc', { k: P.weak.join(' ') });
    } else if (P.src === 'lit') {
      const p = randomPassage(P.lang, P.litIdx);
      P.text = p.t; P.author = p.a; P.litIdx = p.i;
    } else {
      P.text = randomWords(P.lang, P.src === 'time' ? 120 : P.len);
      P.author = '';
    }
  }
  P.pos = 0; P.typed = []; P.start = 0; P.finished = false; P.log = []; P.sec = [];
  clearInterval(P.timer); P.timer = null;
  C.$('typeResult').classList.add('hidden');
  C.$('typeBox').classList.remove('done');
  renderText(true);
  renderLive();
  renderKb();
}

function weakWords(letters, lang, n) {
  const pool = randomWords(lang, 400).split(' ').filter((w) => letters.some((l) => w.includes(l)));
  const out = [];
  for (let i = 0; i < n && pool.length; i++) out.push(pool[Math.floor(Math.random() * pool.length)]);
  return out.length ? out.join(' ') : randomWords(lang, n);
}

function renderText(full) {
  const box = C.$('typeText');
  if (full || box.childElementCount !== P.text.length) {
    box.innerHTML = '';
    [...P.text].forEach((ch) => {
      const s = document.createElement('span');
      s.textContent = ch;
      box.appendChild(s);
    });
  }
  const spans = box.children;
  for (let i = 0; i < spans.length; i++) {
    const s = spans[i];
    const g = P.typed[i];
    s.className = g === undefined ? '' : g === P.text[i] ? 'ok' : (P.text[i] === ' ' ? 'bad sp' : 'bad');
    if (i === P.pos && !P.finished) s.classList.add('cur');
  }
  const cur = spans[P.pos];
  if (cur) {
    const top = cur.offsetTop - box.offsetTop;
    if (top > box.clientHeight * 0.45 || top < box.scrollTop) box.scrollTop = Math.max(0, top - box.clientHeight * 0.3);
  }
  C.$('typeSrc').textContent = P.author ? `— ${P.author}` : '';
}

function elapsed() { return P.start ? (performance.now() - P.start) / 1000 : 0; }

function renderLive() {
  const live = C.$('typeLive');
  if (P.finished && P.start) { live.textContent = ''; return; }
  const secs = elapsed();
  const correct = P.typed.filter((g, i) => g === P.text[i]).length;
  const wpm = secs > 1 ? Math.round(correct / 5 / (secs / 60)) : 0;
  const left = P.src === 'time' && !P.weak ? Math.max(0, P.len - Math.floor(secs)) : null;
  live.innerHTML = left !== null
    ? `<b>${left}</b>s · ${wpm} wpm`
    : `<b>${P.typed.length}</b>/${P.text.length} · ${wpm} wpm`;
}

function nextKeyIdx() {
  const set = new Set();
  if (P.finished || P.pos >= P.text.length) return set;
  const ch = P.text[P.pos];
  const cyr = P.lang !== 'en';
  const hid = hidForChar(ch.toLowerCase(), cyr) ?? hidForChar(ch, cyr);
  if (hid) C.keysForHid0(hid).forEach((i) => set.add(i));
  return set;
}
function markNext() {
  document.querySelectorAll('#testKb .key.next').forEach((k) => k.classList.remove('next'));
  nextKeyIdx().forEach((i) => keyEl(i)?.classList.add('next'));
}

function tick() {
  const s = Math.floor(elapsed());
  while (P.sec.length <= s) P.sec.push({ raw: 0, errors: 0, correct: 0 });
  renderLive();
  if (P.src === 'time' && !P.weak && elapsed() >= P.len) finish();
}

function onTypeKey(e) {
  if (e.type !== 'keydown') {
    const idxs = C.keysForHid0(hidFromEvent(e));
    idxs.forEach(release);
    return;
  }
  if (e.key === 'Tab') { e.preventDefault(); P.weak = null; newText(); return; }
  if (e.key === 'Escape') { e.preventDefault(); newText(true); return; }
  // подсветка нажатой клавиши и звук
  const hidIdx = C.keysForHid0(hidFromEvent(e));
  if (!e.repeat) hidIdx.forEach((i) => press(i, e.code === 'Space' ? 'space' : e.code === 'Enter' ? 'enter' : ''));
  if (P.finished) {
    if (e.key === 'Enter') { e.preventDefault(); P.weak = null; newText(); }
    return;
  }
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  if (e.key === 'Backspace') {
    e.preventDefault();
    if (P.pos > 0) { P.pos--; P.typed.length = P.pos; renderText(); markNext(); }
    return;
  }
  if (e.key.length !== 1) return;
  e.preventDefault();
  if (!P.start) {
    P.start = performance.now();
    P.timer = setInterval(tick, 200);
  }
  const exp = P.text[P.pos];
  const got = e.key;
  // не та раскладка — не считаем ошибкой, а подсказываем
  if (/[a-z]/i.test(got) && isCyr(exp) || isCyr(got) && /[a-z]/i.test(exp)) {
    const live = C.$('typeLive');
    live.innerHTML = `<span class="layout-warn">${C.esc(C.t('type.layout'))}</span>`;
    return;
  }
  const ok = got === exp;
  const now = elapsed();
  P.log.push({ t: now, exp, got, ok });
  const s = Math.floor(now);
  while (P.sec.length <= s) P.sec.push({ raw: 0, errors: 0, correct: 0 });
  P.sec[s].raw++;
  if (ok) P.sec[s].correct++; else P.sec[s].errors++;
  P.typed[P.pos] = got;
  P.pos++;
  renderText();
  markNext();
  if (P.pos >= P.text.length) finish();
}

function finish() {
  if (P.finished) return;
  P.finished = true;
  clearInterval(P.timer);
  P.timer = null;
  C.$('typeBox').classList.add('done');
  renderText();
  markNext();
  renderLive();
  renderResult();
}

function stats() {
  const dur = P.src === 'time' && !P.weak ? Math.min(P.len, elapsed()) : elapsed();
  const min = Math.max(dur, 0.5) / 60;
  const correctChars = P.typed.filter((g, i) => g === P.text[i]).length;
  const ksOk = P.log.filter((l) => l.ok).length;
  const ksBad = P.log.length - ksOk;
  const wpm = Math.round(correctChars / 5 / min);
  const raw = Math.round(P.log.length / 5 / min);
  const acc = P.log.length ? Math.round((ksOk / P.log.length) * 100) : 0;
  // по секундам: накопленная скорость и сырая скорость в секунде
  // неполную последнюю секунду пересчитываем по её длительности (короткий хвост < 0,3 с отбрасываем)
  let secs = P.sec.slice(0, Math.max(1, Math.ceil(dur)));
  const tail = dur - Math.floor(dur);
  if (secs.length > 1 && tail > 0 && tail < 0.3) {
    const last = secs.pop();
    const prev = secs[secs.length - 1];
    secs[secs.length - 1] = { raw: prev.raw + last.raw, errors: prev.errors + last.errors, correct: prev.correct + last.correct, span: 1 + tail };
  } else if (tail > 0 && secs.length) secs[secs.length - 1] = { ...secs[secs.length - 1], span: tail };
  let cum = 0;
  let tsum = 0;
  const series = secs.map((s) => {
    cum += s.correct;
    tsum += s.span || 1;
    return { wpm: Math.round(cum / 5 / (tsum / 60)), raw: Math.round((s.raw / (s.span || 1)) * 12), err: s.errors };
  });
  const raws = series.map((s) => s.raw);
  const mean = raws.reduce((a, b) => a + b, 0) / (raws.length || 1);
  const sd = Math.sqrt(raws.reduce((a, b) => a + (b - mean) ** 2, 0) / (raws.length || 1));
  const cons = mean ? Math.max(0, Math.round(100 * (1 - sd / mean))) : 0;
  // по буквам
  const letters = new Map();
  const conf = new Map();
  let prevT = 0;
  P.log.forEach((l) => {
    const k = l.exp.toLowerCase();
    if (!letters.has(k)) letters.set(k, { n: 0, err: 0, time: 0, timed: 0 });
    const s = letters.get(k);
    s.n++;
    if (!l.ok) {
      s.err++;
      const key = `${l.exp}→${l.got}`;
      conf.set(key, (conf.get(key) || 0) + 1);
    } else if (l.t - prevT < 3) { s.time += l.t - prevT; s.timed++; }
    prevT = l.t;
  });
  return { dur, wpm, raw, acc, cons, ksOk, ksBad, series, letters, conf };
}

function modeLabel() {
  if (P.weak) return C.t('type.weakMode');
  if (P.src === 'time') return C.t('type.modeTime', { n: P.len });
  if (P.src === 'words') return C.t('type.modeWords', { n: P.len });
  return C.t('type.lit');
}

function renderResult() {
  const st = stats();
  if (!P.log.length) return;
  const key = `${P.weak ? 'weak' : P.src}:${P.src === 'lit' ? '' : P.len}:${P.lang}`;
  const bests = ls.get('typeBest', {});
  const prevBest = bests[key] || 0;
  if (st.wpm > prevBest) { bests[key] = st.wpm; ls.set('typeBest', bests); }
  const hist = ls.get('typeHistory', []);
  hist.unshift({ d: Date.now(), wpm: st.wpm, acc: st.acc, mode: modeLabel(), lang: P.lang });
  ls.set('typeHistory', hist.slice(0, 30));

  const esc = C.esc;
  const card = (label, val, sub = '', cls = '') => `<div class="stat ${cls}"><div class="stat-l">${esc(label)}</div><div class="stat-v">${val}</div>${sub ? `<div class="stat-s">${esc(sub)}</div>` : ''}</div>`;
  const conf = [...st.conf.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const slow = [...st.letters.entries()].filter(([k, s]) => k.trim() && s.timed >= 2)
    .map(([k, s]) => [k, s.time / s.timed]).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const weakLetters = [...st.letters.entries()].filter(([k, s]) => k.trim() && s.err).sort((a, b) => b[1].err / b[1].n - a[1].err / a[1].n).slice(0, 5).map(([k]) => k);
  const shown = (ch) => (ch === ' ' ? '␣' : esc(ch));

  const el = C.$('typeResult');
  el.innerHTML = `
    <div class="stats">
      ${card('wpm', `<span class="acc-t">${st.wpm}</span>`, st.wpm > prevBest && prevBest ? C.t('type.newBest') : C.t('type.best', { n: Math.max(prevBest, st.wpm) }))}
      ${card(C.t('type.accuracy'), `${st.acc}%`)}
      ${card('raw wpm', st.raw)}
      ${card(C.t('type.consistency'), `${st.cons}%`)}
      ${card(C.t('type.keystrokes'), `<small>${st.ksOk}/${st.ksBad}</small>`, C.t('type.ksHint'))}
      ${card(C.t('type.duration'), `${Math.round(st.dur)}s`)}
      ${card(C.t('type.mode'), `<small>${esc(modeLabel())}</small>`, { ru: 'русский', uk: 'українська', en: 'english' }[P.lang])}
    </div>
    <div class="res-card chart-card">${chartSvg(st.series)}
      <div class="chart-legend"><span class="lg wpm">wpm</span><span class="lg raw">raw</span><span class="lg err">✕ ${esc(C.t('type.errors'))}</span></div>
    </div>
    <div class="res-row">
      <div class="res-card heat-card">
        <div class="row between"><h3>${esc(C.t('type.heatmap'))}</h3><span class="heat-legend">${esc(C.t('type.fewer'))}<i></i>${esc(C.t('type.more'))}</span></div>
        ${heatmap(st.letters)}
      </div>
      <div class="res-card conf-card">
        <h3>${esc(C.t('type.confused'))}</h3>
        ${conf.length ? `<ul class="conf">${conf.map(([k, n]) => { const [a, b] = k.split('→'); return `<li><kbd>${shown(a)}</kbd><span class="arrow">→</span><kbd class="bad">${shown(b)}</kbd><span class="muted">×${n}</span></li>`; }).join('')}</ul>` : `<p class="muted small">${esc(C.t('type.noErrors'))}</p>`}
        ${slow.length ? `<h3>${esc(C.t('type.slowest'))}</h3><ul class="conf">${slow.map(([k, s]) => `<li><kbd>${shown(k)}</kbd><span class="muted">${Math.round(s * 1000)} ms</span></li>`).join('')}</ul>` : ''}
      </div>
    </div>
    <div class="res-actions">
      <button class="ghost" id="resWeak" ${weakLetters.length ? '' : 'disabled'}>ϟ ${esc(C.t('type.weak'))}</button>
      <button class="ghost" id="resRepeat">↻ ${esc(C.t('type.repeat'))}</button>
      <button class="primary" id="resNext">${esc(C.t('type.next'))} →</button>
    </div>`;
  el.classList.remove('hidden');
  C.$('resWeak').onclick = () => { P.weak = weakLetters; newText(); };
  C.$('resRepeat').onclick = () => newText(true);
  C.$('resNext').onclick = () => { P.weak = null; newText(); };
  renderHistory();
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function chartSvg(series) {
  const W = 820, H = 220, L = 34, R = 30, Tp = 12, B = 26;
  const n = series.length;
  const maxV = Math.max(20, ...series.map((s) => Math.max(s.wpm, s.raw)));
  const stepV = [10, 20, 25, 50, 100, 200].find((st) => st * 5 >= maxV) || 250;
  const top = Math.ceil(maxV / stepV) * stepV;
  const maxE = Math.max(1, ...series.map((s) => s.err));
  const x = (i) => (n <= 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (n - 1));
  const y = (v) => H - B - (v / top) * (H - Tp - B);
  const ye = (v) => H - B - (v / maxE) * (H - Tp - B);
  let g = '';
  for (let v = 0; v <= top; v += stepV) g += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" class="ax" text-anchor="end">${Math.round(v)}</text>`;
  for (let v = 0; v <= maxE; v += Math.max(1, Math.ceil(maxE / 4))) g += `<text x="${W - R + 6}" y="${ye(v) + 4}" class="ax err">${v}</text>`;
  const step = Math.max(1, Math.ceil(n / 15));
  series.forEach((_, i) => { if (i % step === 0 || i === n - 1) g += `<text x="${x(i)}" y="${H - 6}" class="ax" text-anchor="middle">${i + 1}</text>`; });
  const path = (k) => series.map((s, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(s[k]).toFixed(1)}`).join('');
  const dots = series.map((s, i) => `<circle cx="${x(i)}" cy="${y(s.wpm)}" r="3" class="dot"/>`).join('');
  const errs = series.map((s, i) => (s.err ? `<path d="M${x(i) - 4},${ye(s.err) - 4}l8,8m0,-8l-8,8" class="xm"/>` : '')).join('');
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img">${g}<path d="${path('raw')}" class="ln raw"/><path d="${path('wpm')}" class="ln wpm"/>${dots}${errs}</svg>`;
}

function heatmap(letters) {
  const rows = LETTER_ROWS[P.lang] || LETTER_ROWS.en;
  let maxRate = 0;
  letters.forEach((s) => { if (s.n) maxRate = Math.max(maxRate, s.err / s.n); });
  return `<div class="heat">${rows.map((row, ri) => `<div class="heat-row" style="padding-left:${ri * 18}px">${[...row].map((ch) => {
    const s = letters.get(ch);
    const rate = s && s.n ? s.err / s.n : 0;
    const a = maxRate ? rate / maxRate : 0;
    const cls = !s ? 'none' : rate ? 'hot' : 'ok';
    const title = s ? `${ch}: ${s.err}/${s.n}` : ch;
    return `<span class="hk ${cls}" style="--h:${a.toFixed(2)}" title="${C.esc(title)}">${C.esc(ch)}</span>`;
  }).join('')}</div>`).join('')}</div>`;
}

function renderHistory() {
  const hist = ls.get('typeHistory', []);
  const el = C.$('typeHistory');
  if (!hist.length) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  el.innerHTML = `<h3>${C.esc(C.t('type.history'))}</h3><table class="hist"><tbody>${hist.slice(0, 10).map((h) =>
    `<tr><td class="muted">${new Date(h.d).toLocaleString(C.getLang(), { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</td><td><b>${h.wpm}</b> wpm</td><td>${h.acc}%</td><td class="muted">${C.esc(h.mode)} · ${h.lang}</td></tr>`).join('')}</tbody></table>`;
}

function renderTypeOpts() {
  document.querySelectorAll('#typeSrcSeg button').forEach((b) => b.classList.toggle('active', b.dataset.src === P.src));
  C.$('typeLang').value = P.lang;
  const len = C.$('typeLen');
  len.classList.toggle('hidden', P.src === 'lit');
  const opts = P.src === 'time' ? [15, 30, 60, 120] : [15, 30, 60, 100];
  if (!opts.includes(P.len)) P.len = 30;
  len.innerHTML = opts.map((v) => `<option value="${v}" ${v === P.len ? 'selected' : ''}>${v}${P.src === 'time' ? ' s' : ''}</option>`).join('');
}

// ======================= Режимы вкладки =======================
function setMode(m) {
  T.mode = m;
  T.down.clear();
  document.querySelectorAll('#testModeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.tm === m));
  C.$('keysActions').classList.toggle('hidden', m !== 'keys');
  C.$('typeBox').classList.toggle('hidden', m !== 'type');
  C.$('typeResult').classList.toggle('hidden', m !== 'type' || !P.finished || !P.log.length);
  C.$('typeHistory').classList.toggle('hidden', m !== 'type' || !ls.get('typeHistory', []).length);
  C.$('tab-test').classList.toggle('typing', m === 'type');
  renderMatrixToggle();
  if (m === 'type') {
    renderTypeOpts();
    if (!P.text) newText(); else { renderText(true); renderLive(); }
    renderHistory();
  }
  renderKb();
  if (m === 'keys' && T.matrix) pollLoop();
}

export function showTester() {
  if (!C.state.def) return;
  requestAnimationFrame(() => {
    setMode(T.mode);
  });
}

export function resetTester() {
  T.counts.clear();
  T.down.clear();
  T.matrixOk = true;
}

export function relabelTester() {
  renderSounds();
  if (C.getTab() === 'test') setMode(T.mode);
}

export function initTester(ctx) {
  C = ctx;
  window.addEventListener('keydown', onKey);
  window.addEventListener('keyup', onKey);
  window.addEventListener('blur', () => { T.down.clear(); document.querySelectorAll('#testKb .key.down').forEach((k) => k.classList.remove('down')); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && C.getTab() === 'test' && T.mode === 'keys' && T.matrix) pollLoop(); });
  new ResizeObserver(() => { if (C.state.def && C.getTab() === 'test') renderKb(); }).observe(C.$('testKb').parentElement);

  document.querySelectorAll('#testModeSeg button').forEach((b) => { b.onclick = () => setMode(b.dataset.tm); });
  C.$('matrixToggle').onclick = (e) => {
    e.preventDefault();
    T.matrix = !T.matrix;
    ls.set('testMatrix', T.matrix);
    renderMatrixToggle();
    if (T.matrix) pollLoop();
  };
  C.$('testRepeat').onclick = () => { T.counts.clear(); T.down.clear(); renderKb(); };
  C.$('soundToggle').onclick = () => {
    T.sound = !T.sound;
    ls.set('soundOn', T.sound);
    if (T.sound) { setVolume(T.vol / 100); play(T.soundId); }
    renderSounds();
  };
  C.$('soundVol').oninput = (e) => { T.vol = Number(e.target.value); ls.set('soundVol', T.vol); setVolume(T.vol / 100); };
  C.$('soundVol').onchange = () => play(T.soundId);

  document.querySelectorAll('#typeSrcSeg button').forEach((b) => {
    b.onclick = () => { P.src = b.dataset.src; P.weak = null; ls.set('typeSrc', P.src); renderTypeOpts(); newText(); b.blur(); };
  });
  C.$('typeLang').onchange = (e) => { P.lang = e.target.value; P.weak = null; ls.set('typeLang', P.lang); newText(); e.target.blur(); };
  C.$('typeLen').onchange = (e) => { P.len = Number(e.target.value); ls.set('typeLen', P.len); newText(); e.target.blur(); };
  C.$('typeNew').onclick = (e) => { P.weak = null; newText(); e.currentTarget.blur(); };

  const custom = ls.get('soundCustom', '');
  if (custom) loadCustom(custom).catch(() => {});
  renderSounds();
  renderTypeOpts();
}

export { isCyr };
