'use strict';
import { Keyboard, listKeyboards, requestKeyboard, POLL_RATES, PER_KEY_EFFECT, MIX_EFFECT, MIX_NO_COLOR } from './protocol.js';
import { ScreenSync, rgbToHsv, areaColor } from './screensync.js';
import { KeycodeSet, hex } from './keycodes.js';
import { evalShowIf } from './showif.js';
import { encodeMacro } from './macros.js';
import { encodeAll, encodeSteps, decodeAll, decodeSteps, splitMacros, toHex, textProblems, isCyr, Recorder, TEMPLATES, hidFromEvent } from './macrosteps.js';
import { initTester, showTester, resetTester, relabelTester } from './tester.js';
import { t, setLang, getLang, detectLang, applyStatic, effectName, normName } from './i18n.js';

const $ = (id) => document.getElementById(id);
const api = window.appApi || null;
const USER_DEFS_KEY = 'userDefinitions';
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const state = {
  kb: null, def: null, kc: null, protocol: 0, kcInfo: null,
  layers: 0, layer: 0, keymap: [], encoders: {},
  sel: null, // { type: 'key', idx } | { type: 'enc', id, dir }
  mode: 'key', category: 0, pendingCode: null,
  history: [], diff: false, factory: null,
  menuValues: {}, light: null,
  pk: null, // свои цвета клавиш: { count, map, colors, sel: Set, paint: [h, s] }
  ind: null, // индикаторы Lock-клавиш
  macros: [], macroCount: 0, macroSize: 0, macroBuf: null, macroSel: 0, macroError: null,
};
let currentTab = 'keymap';

// ================= Внешний вид =================
const prefs = {
  design: localStorage.getItem('design') || 'a',
  theme: localStorage.getItem('theme') || 'dark',
};
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function applyLook() {
  document.body.dataset.design = prefs.design;
  document.body.dataset.theme = prefs.theme === 'system' ? (darkQuery.matches ? 'dark' : 'light') : prefs.theme;
  document.querySelectorAll('#designCards button').forEach((b) => b.classList.toggle('active', b.dataset.design === prefs.design));
  document.querySelectorAll('#themeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.theme === prefs.theme));
  document.querySelectorAll('#langSeg button').forEach((b) => b.classList.toggle('active', b.dataset.lang === getLang()));
  applyAccent();
  if (state.def) requestAnimationFrame(() => { renderKeyboard(); renderPreview(); });
}
// Акцентный цвет хранится отдельно для каждой пары «дизайн + тема»
const ACCENTS = ['#FF7A2F', '#F43F5E', '#EC4899', '#A855F7', '#6366F1', '#2F5BEA', '#0EA5E9', '#14B8A6', '#22C55E', '#EAB308'];
const accentKey = () => `accent:${prefs.design}:${document.body.dataset.theme}`;

function applyAccent() {
  const c = localStorage.getItem(accentKey());
  const body = document.body;
  body.classList.toggle('custom-accent', !!c);
  if (c) {
    const n = parseInt(c.slice(1), 16);
    const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
    body.style.setProperty('--accent', c);
    body.style.setProperty('--on-accent', lum > 0.6 ? '#111111' : '#FFFFFF');
  } else {
    body.style.removeProperty('--accent');
    body.style.removeProperty('--on-accent');
  }
  renderAccentRow(c);
}

function setAccent(c) {
  if (c) localStorage.setItem(accentKey(), c); else localStorage.removeItem(accentKey());
  applyAccent();
}

function renderAccentRow(cur) {
  const row = $('accentRow');
  row.innerHTML = '';
  const def = document.createElement('button');
  def.className = 'acc-default' + (cur ? '' : ' on');
  def.textContent = t('accent.default');
  def.onclick = () => setAccent(null);
  row.appendChild(def);
  ACCENTS.forEach((c) => {
    const b = document.createElement('button');
    b.style.background = c;
    b.title = c;
    b.className = cur && cur.toUpperCase() === c ? 'on' : '';
    b.onclick = () => setAccent(c);
    row.appendChild(b);
  });
  const custom = document.createElement('label');
  const isCustom = cur && !ACCENTS.includes(cur.toUpperCase());
  custom.className = 'acc-custom' + (isCustom ? ' on' : '');
  custom.title = t('accent.custom');
  if (isCustom) custom.style.background = cur;
  custom.innerHTML = `<input type="color" value="${cur || '#FF7A2F'}">`;
  custom.querySelector('input').oninput = (e) => setAccent(e.target.value.toUpperCase());
  row.appendChild(custom);
}

darkQuery.addEventListener('change', () => { if (prefs.theme === 'system') applyLook(); });

function changeLang(lang) {
  setLang(lang);
  applyStatic();
  applyLook();
  if (state.def) {
    state.kc = new KeycodeSet(state.protocol, state.def.customKeycodes || []);
    renderAll();
  }
  renderConnection();
  status(state.def ? t('st.connected') : '');
  renderUpdate();
  relabelTester();
}

// ================= Статус, тосты, модальные окна =================
let toastTimer;
function toast(text, isError = false) {
  const el = $('toast');
  el.textContent = text;
  el.classList.toggle('error', isError);
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), isError ? 4200 : 2200);
}

function status(text, isError = false, withToast = isError) {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('error', isError);
  if (withToast) toast(text, isError);
}

function modal(html, buttons = [{ text: t('common.ok'), value: true, primary: true }]) {
  return new Promise((resolve) => {
    const box = $('modalBox');
    box.innerHTML = html + '<div class="row"></div>';
    const row = box.querySelector('.row');
    buttons.forEach((b) => {
      const btn = document.createElement('button');
      btn.textContent = b.text;
      if (b.primary) btn.className = 'primary';
      if (b.danger) btn.className = 'danger';
      btn.onclick = () => { $('modal').classList.add('hidden'); resolve(typeof b.value === 'function' ? b.value() : b.value); };
      row.appendChild(btn);
    });
    $('modal').classList.remove('hidden');
  });
}

function progressModal(title) {
  $('modalBox').innerHTML = `<div>${esc(title)}</div><div class="progress"><div id="progBar"></div></div>`;
  $('modal').classList.remove('hidden');
  return {
    set: (p) => { const b = $('progBar'); if (b) b.style.width = `${Math.round(p * 100)}%`; },
    close: () => $('modal').classList.add('hidden'),
  };
}

// ================= Описания клавиатур =================
async function allDefinitions() {
  const bundled = api ? await api.listDefinitions() : [];
  const user = JSON.parse(localStorage.getItem(USER_DEFS_KEY) || '[]');
  return [...user, ...bundled];
}

function saveUserDefinition(def) {
  const user = JSON.parse(localStorage.getItem(USER_DEFS_KEY) || '[]').filter((d) => d.vendorProductId !== def.vendorProductId);
  user.push(def);
  localStorage.setItem(USER_DEFS_KEY, JSON.stringify(user));
}

function validDefinition(d) {
  return d && d.matrix && d.layouts && Array.isArray(d.layouts.keys) && typeof d.vendorProductId === 'number';
}

// ================= Подключение =================
function renderConnection() {
  const on = !!state.kb;
  $('connDot').classList.toggle('on', on);
  $('connText').textContent = on ? t('dev.connected') : t('dev.offline');
  $('connSub').textContent = on ? (state.def ? state.def.name : state.kb.name) : '';
  $('connectBtn').classList.toggle('hidden', on);
  $('disconnectBtn').classList.toggle('hidden', !on);
  if (!on) {
    $('deviceTitle').textContent = t('dev.none');
    $('deviceSub').textContent = '';
    $('pollChip').classList.add('hidden');
  } else {
    $('deviceTitle').textContent = state.def ? state.def.name : state.kb.name;
    const fw = state.kcInfo && state.kcInfo.firmware ? ' · ' + t('dev.fw', { v: state.kcInfo.firmware }) : '';
    $('deviceSub').textContent = state.def ? t('dev.sub', { keys: state.def.layouts.keys.length, via: state.protocol }) + fw : '';
    const fwText = state.kcInfo && state.kcInfo.firmware ? t('dev.fw', { v: state.kcInfo.firmware }) : t('set.fwUnknown');
    $('fwInfo').textContent = t('set.fwInfo', { via: state.protocol, kc: state.kcInfo?.kcProtocol ?? '—', fw: fwText });
  }
  document.querySelectorAll('.needs-kb').forEach((c) => c.classList.toggle('hidden', !state.def));
}

async function connect(device) {
  try {
    if (state.kb) await disconnect();
    const kb = new Keyboard(device);
    await kb.open();
    state.kb = kb;
    status(t('st.reading'));
    state.protocol = await kb.getProtocolVersion();
    state.kcInfo = await kb.getKeychronInfo();
    kb.miscVersion = state.kcInfo.misc ? state.kcInfo.misc.version : 0;
    renderConnection();
    const defs = await allDefinitions();
    const def = defs.find((d) => d.vendorProductId === kb.vendorProductId);
    if (!def) {
      $('defMissing').classList.remove('hidden');
      status(t('st.noDef'), true);
      return;
    }
    await loadWithDefinition(def);
  } catch (e) {
    console.error(e);
    status(t('st.connErr', { e: e.message }), true);
  }
}

async function loadWithDefinition(def) {
  const kb = state.kb;
  state.def = def;
  state.kc = new KeycodeSet(state.protocol, def.customKeycodes || []);
  state.layers = await kb.getLayerCount();
  state.layer = Math.min(state.layer, state.layers - 1);
  state.sel = null;
  state.pendingCode = null;
  $('defMissing').classList.add('hidden');

  const prog = progressModal(t('st.readingKeymap'));
  try {
    state.keymap = await kb.readKeymap(state.layers, def.matrix.rows, def.matrix.cols, prog.set);
    state.encoders = {};
    const encIds = [...new Set(def.layouts.keys.filter((k) => k.ei !== undefined).map((k) => k.ei))];
    for (let l = 0; l < state.layers; l++) {
      state.encoders[l] = {};
      for (const id of encIds) {
        try { state.encoders[l][id] = [await kb.getEncoder(l, id, false), await kb.getEncoder(l, id, true)]; } catch { /* нет энкодеров */ }
      }
    }
  } finally {
    prog.close();
  }

  state.history = [];
  resetTester();
  loadFactory();
  $('empty').classList.add('hidden');
  $('tabs').classList.remove('disabled');
  renderConnection();
  showTab(currentTab);
  renderAll();
  await loadMenus();
  await loadMacros();
  await loadSettings();
  status(t('st.connected'));
  checkFirmware(false);
}

// ================= Проверка прошивки =================
const FW_PAGE = 'https://launcher.keychron.com/';
const verOf = (s) => { const m = String(s || '').match(/(\d+)\.(\d+)\.(\d+)/); return m ? m.slice(1).map(Number) : null; };
const verCmp = (a, b) => { for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i]; return 0; };
let fwResult = null;
async function checkFirmware(manual) {
  if (!state.def || !api || !api.latestFirmware) { if (manual) renderFw({ error: 'offline' }); return; }
  const key = devKey('fwLatest');
  const cached = lsGet(key, null);
  let res = cached && !manual && Date.now() - cached.at < 24 * 3600e3 ? cached.res : null;
  if (!res) {
    if (manual) { $('fwLatest').textContent = t('fw.checking'); }
    res = await api.latestFirmware(state.def.vendorProductId).catch((e) => ({ error: e.message }));
    if (!res.error) lsSet(key, { at: Date.now(), res });
  }
  fwResult = res;
  renderFw(res, manual);
}
function renderFw(res = fwResult, manual = false) {
  const el = $('fwLatest');
  if (!el || !res) return;
  const cur = verOf(state.kcInfo?.firmware);
  const latest = verOf(res.version);
  el.innerHTML = '';
  let msg;
  let newer = false;
  if (res.error) msg = t('fw.fail');
  else if (!cur || !latest) msg = t('fw.latestIs', { v: res.version });
  else if (verCmp(latest, cur) > 0) { msg = t('fw.newer', { v: res.version, c: cur.join('.') }); newer = true; }
  else msg = t('fw.upToDate', { v: cur.join('.') });
  el.innerHTML = `<span class="${newer ? 'fw-new' : ''}">${esc(msg)}</span>`;
  if (newer || res.error) el.insertAdjacentHTML('beforeend', ` <a href="${FW_PAGE}" target="_blank" rel="noopener">${esc(t('fw.open'))}</a>`);
  if (newer) {
    el.insertAdjacentHTML('beforeend', `<details class="fw-how"><summary>${esc(t('fw.howTitle'))}</summary><ol>${t('fw.how').split('|').map((x) => `<li>${esc(x)}</li>`).join('')}</ol></details>`);
    if (!manual && localStorage.getItem(devKey('fwNotified')) !== res.version) {
      localStorage.setItem(devKey('fwNotified'), res.version);
      toast(t('fw.newer', { v: res.version, c: cur.join('.') }));
    }
  }
}

function renderAll() {
  renderLayers();
  renderKmTools();
  renderSnapInfo();
  renderKeyboard();
  renderCategories();
  renderPalette();
  renderInspector();
  renderAdvancedOptions();
  renderMacros();
  renderTemplates();
  renderLighting();
  renderDebounce();
  renderPollOptions();
  renderAssignBanner();
  renderProfiles();
}

async function disconnect() {
  stopRecording();
  if (screen.running) await stopScreen();
  if (state.kb) { try { await state.kb.close(); } catch {} }
  state.kb = null;
  state.def = null;
  state.pendingCode = null;
  renderAssignBanner();
  renderConnection();
  $('tabs').classList.add('disabled');
  $('profileSel').classList.add('hidden');
  showTab(currentTab);
}

async function autoConnect() {
  const devs = await listKeyboards();
  if (devs.length === 1) return connect(devs[0]);
  if (devs.length > 1) {
    const opts = devs.map((d, i) => `<option value="${i}">${esc(d.productName)} (PID 0x${d.productId.toString(16)})</option>`).join('');
    const pick = await modal(`<h3>${esc(t('dev.pick'))}</h3><select id="pickDev">${opts}</select>`,
      [{ text: t('common.cancel'), value: null }, { text: t('dev.connect'), value: () => Number($('pickDev').value), primary: true }]);
    if (pick !== null) connect(devs[pick]);
  }
}

// ================= Вкладки =================
function showTab(name) {
  currentTab = name;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  const avail = !!state.def || name === 'settings';
  document.querySelectorAll('.tab').forEach((el) => el.classList.toggle('hidden', !avail || el.id !== `tab-${name}`));
  $('empty').classList.toggle('hidden', avail);
  if (name === 'keymap' && state.def) requestAnimationFrame(renderKeyboard);
  if (name === 'lighting' && state.def) requestAnimationFrame(renderPreview);
  if (name === 'test' && state.def) showTester();
  if (name !== 'macros') stopRecording();
}

// ================= Раскладка =================
function keyIndex(k) { return k.row * state.def.matrix.cols + k.col; }

function renderLayers() {
  const el = $('layers');
  el.innerHTML = '';
  for (let l = 0; l < state.layers; l++) {
    const b = document.createElement('button');
    b.className = 'layer' + (l === state.layer ? ' active' : '');
    const hint = state.layers === 4 ? t(`layer.hint${l}`) : '';
    b.innerHTML = `<b>${esc(t('adv.layer'))} ${l}</b>${hint ? `<span>${esc(hint)}</span>` : ''}`;
    b.onclick = () => { state.layer = l; state.sel = null; renderLayers(); renderKeyboard(); renderInspector(); renderKmTools(); };
    el.appendChild(b);
  }
}

function fitUnit(container, maxX, min = 26, max = 58) {
  const style = getComputedStyle(container);
  const w = container.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
  return Math.max(min, Math.min(max, Math.floor(w / maxX)));
}

function layoutSize(keys) {
  let maxX = 0, maxY = 0;
  keys.forEach((k) => { maxX = Math.max(maxX, k.x + k.w); maxY = Math.max(maxY, k.y + k.h); });
  return { maxX, maxY };
}

function placeKey(div, k, U) {
  Object.assign(div.style, { left: `${k.x * U}px`, top: `${k.y * U}px`, width: `${k.w * U}px`, height: `${k.h * U}px` });
  if (k.r) {
    div.style.transformOrigin = `${(k.rx - k.x) * U}px ${(k.ry - k.y) * U}px`;
    div.style.transform = `rotate(${k.r}deg)`;
  }
}

function renderKeyboard(flashIdx = -1) {
  if (!state.def) return;
  const el = $('keyboard');
  const keys = state.def.layouts.keys;
  const { maxX, maxY } = layoutSize(keys);
  const card = el.parentElement;
  if (!card.clientWidth) return;
  const U = fitUnit(card, maxX);
  el.innerHTML = '';
  el.style.setProperty('--kfs', `${Math.max(9, Math.round(U * 0.2))}px`);
  keys.forEach((k, i) => {
    const code = state.keymap[state.layer][keyIndex(k)];
    const d = state.kc.describe(code);
    const div = document.createElement('div');
    div.className = 'key';
    if (k.color === 'mod' || k.color === 'accent') div.classList.add('mod');
    if (code === 1) div.classList.add('trns');
    if (k.ei !== undefined) div.classList.add('knob');
    if (state.sel && state.sel.type === 'key' && state.sel.idx === i) div.classList.add('selected');
    if (i === flashIdx) div.classList.add('flash');
    if (state.diff && isChanged(state.layer, keyIndex(k))) div.classList.add('changed');
    div.dataset.idx = i;
    div.dataset.kind = d.kind || 'basic';
    placeKey(div, k, U);
    div.innerHTML = `<div class="cap">${esc(d.label)}</div>`;
    div.title = d.title;
    div.onclick = () => {
      if (state.pendingCode !== null) {
        state.sel = { type: 'key', idx: i };
        const code2 = state.pendingCode;
        state.pendingCode = null;
        renderAssignBanner();
        assign(code2, false);
        return;
      }
      state.sel = { type: 'key', idx: i };
      renderKeyboard();
      renderInspector(true);
    };
    el.appendChild(div);
  });
  el.style.width = `${maxX * U}px`;
  el.style.height = `${maxY * U}px`;
  renderEncoders();
}

function renderEncoders() {
  const panel = $('encoderPanel');
  const encs = state.encoders[state.layer] || {};
  const ids = Object.keys(encs);
  panel.classList.toggle('hidden', ids.length === 0);
  panel.innerHTML = '';
  ids.forEach((id) => {
    const box = document.createElement('div');
    box.className = 'enc';
    box.innerHTML = `<b>${esc(t('enc.title', { n: Number(id) + 1 }))}</b>`;
    [t('enc.left'), t('enc.right')].forEach((label, dir) => {
      const slot = document.createElement('div');
      slot.className = 'slot';
      if (state.sel && state.sel.type === 'enc' && state.sel.id === Number(id) && state.sel.dir === dir) slot.classList.add('selected');
      slot.innerHTML = `<div>${esc(label)}</div><div>${esc(state.kc.describe(encs[id][dir]).label)}</div>`;
      slot.onclick = () => {
        if (state.pendingCode !== null) {
          state.sel = { type: 'enc', id: Number(id), dir };
          const c = state.pendingCode; state.pendingCode = null; renderAssignBanner(); assign(c, false); return;
        }
        state.sel = { type: 'enc', id: Number(id), dir }; renderKeyboard(); renderInspector(true);
      };
      box.appendChild(slot);
    });
    const sel = document.createElement('select');
    sel.className = 'enc-preset';
    sel.innerHTML = `<option value="">${esc(t('enc.preset'))}</option>` + KNOB_PRESETS.map(([key], i) => `<option value="${i}">${esc(t(key))}</option>`).join('');
    const curPair = encs[id];
    KNOB_PRESETS.forEach(([, f], i) => { const c = f(); if (c && c[0] === curPair[0] && c[1] === curPair[1]) sel.value = String(i); });
    sel.onchange = () => { if (sel.value !== '') applyKnobPreset(Number(id), Number(sel.value)); };
    box.appendChild(sel);
    panel.appendChild(box);
  });
}

// Пресеты ручки: [влево, вправо]
const kcId = (...ids) => { for (const id of ids) { const c = state.kc.parseId(id); if (c !== null) return c; } return null; };
const KNOB_PRESETS = [
  ['knob.volume', () => [kcId('KC_VOLD'), kcId('KC_VOLU')]],
  ['knob.bright', () => [kcId('KC_BRID'), kcId('KC_BRIU')]],
  ['knob.scroll', () => [kcId('MS_WHLD', 'KC_MS_WH_DOWN', 'KC_WH_D'), kcId('MS_WHLU', 'KC_MS_WH_UP', 'KC_WH_U')]],
  ['knob.hscroll', () => [kcId('MS_WHLL', 'KC_MS_WH_LEFT', 'KC_WH_L'), kcId('MS_WHLR', 'KC_MS_WH_RIGHT', 'KC_WH_R')]],
  ['knob.zoom', () => [state.kc.withMods(1, false, 0x2d), state.kc.withMods(1, false, 0x2e)]],
  ['knob.tracks', () => [kcId('KC_MPRV'), kcId('KC_MNXT')]],
  ['knob.light', () => [kcId('RGB_VAD'), kcId('RGB_VAI')]],
  ['knob.tabs', () => [state.kc.withMods(3, false, 0x2b), state.kc.withMods(1, false, 0x2b)]],
  ['knob.undo', () => [state.kc.withMods(1, false, 0x1d), state.kc.withMods(1, false, 0x1c)]],
];
async function applyKnobPreset(id, i) {
  const pair = KNOB_PRESETS[i][1]();
  if (pair.some((c) => c === null)) return status(t('knob.na'), true);
  const group = [];
  try {
    for (const dir of [0, 1]) await writeEnc(state.layer, id, dir, pair[dir], group);
    pushHistory(group);
    status(t('knob.applied', { p: t(KNOB_PRESETS[i][0]) }), false, true);
  } catch (e) { status(t('st.error', { e: e.message }), true); }
  renderEncoders();
  renderInspector(true);
}

function selectedCode() {
  const sel = state.sel;
  if (!sel || !state.def) return null;
  if (sel.type === 'key') return state.keymap[state.layer][keyIndex(state.def.layouts.keys[sel.idx])];
  return state.encoders[state.layer][sel.id][sel.dir];
}

function renderInspector(pop = false) {
  const code = selectedCode();
  const cap = $('inspCap');
  if (code === null) {
    cap.textContent = '—';
    $('inspName').textContent = t('insp.none');
    $('inspCode').textContent = '';
  } else {
    const d = state.kc.describe(code);
    cap.textContent = d.label || '∅';
    $('inspName').textContent = d.title.replace(/\s*\([^)]*\)$/, '');
    $('inspCode').textContent = `${state.kc.idOf(code)} · ${hex(code)}`;
    if (pop) { cap.classList.remove('pop'); void cap.offsetWidth; cap.classList.add('pop'); }
  }
  const fb = $('inspFactory');
  const sel = state.sel;
  const fcode = sel && sel.type === 'key' ? factoryCode(state.layer, keyIndex(state.def.layouts.keys[sel.idx])) : null;
  fb.classList.toggle('hidden', fcode === null || fcode === code);
  if (fcode !== null && fcode !== code) {
    fb.innerHTML = `<span>${esc(t('snap.was', { k: state.kc.describe(fcode).label || '∅' }))}</span><button class="ghost">${esc(t('snap.revert'))}</button>`;
    fb.querySelector('button').onclick = () => assign(fcode, false);
  }
  document.querySelectorAll('.mode-grid .mode').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
  $('advForm').classList.toggle('hidden', state.mode === 'key');
  $('advMods').classList.toggle('hidden', state.mode === 'lt');
  $('advLayerWrap').classList.toggle('hidden', state.mode !== 'lt');
}

// ---------- Запись с историей для отмены ----------
async function writeKey(layer, i, code, group) {
  const cols = state.def.matrix.cols;
  const before = state.keymap[layer][i];
  if (before === code) return;
  await state.kb.setKeycode(layer, Math.floor(i / cols), i % cols, code);
  state.keymap[layer][i] = code;
  if (group) group.push({ t: 'key', layer, i, before });
}

async function writeEnc(layer, id, dir, code, group) {
  const before = state.encoders[layer][id][dir];
  if (before === code) return;
  await state.kb.setEncoder(layer, id, dir === 1, code);
  state.encoders[layer][id][dir] = code;
  if (group) group.push({ t: 'enc', layer, id, dir, before });
}

function pushHistory(group) {
  if (!group.length) return;
  state.history.push(group);
  if (state.history.length > 200) state.history.shift();
  renderKmTools();
}

async function undo() {
  const group = state.history.pop();
  if (!group) return status(t('km.nothingUndo'), false, true);
  try {
    for (const op of [...group].reverse()) {
      if (op.t === 'key') await writeKey(op.layer, op.i, op.before);
      else await writeEnc(op.layer, op.id, op.dir, op.before);
    }
    status(t('km.undone', { n: group.length }), false, true);
  } catch (e) { status(t('st.error', { e: e.message }), true); }
  renderKeyboard();
  renderInspector(true);
  renderKmTools();
}

async function assign(code, advance = true) {
  const sel = state.sel;
  if (!sel) return status(t('st.selectKey'), true);
  let flash = -1;
  const group = [];
  try {
    if (sel.type === 'key') {
      const k = state.def.layouts.keys[sel.idx];
      await writeKey(state.layer, keyIndex(k), code, group);
      flash = sel.idx;
      if (advance && state.mode === 'key') state.sel = { type: 'key', idx: Math.min(sel.idx + 1, state.def.layouts.keys.length - 1) };
    } else {
      await writeEnc(state.layer, sel.id, sel.dir, code, group);
    }
    pushHistory(group);
    status(t('st.assigned', { k: state.kc.describe(code).title }));
    renderKeyboard(flash);
    renderInspector(true);
  } catch (e) {
    status(t('st.assignFail', { e: e.message }), true);
  }
}

function renderCategories() {
  const el = $('cats');
  el.innerHTML = '';
  state.kc.categories.forEach((c, i) => {
    const b = document.createElement('button');
    b.textContent = c.name;
    b.className = i === state.category ? 'active' : '';
    b.onclick = () => { state.category = i; $('keySearch').value = ''; renderCategories(); renderPalette(); };
    el.appendChild(b);
  });
}

function renderPalette() {
  const q = $('keySearch').value.trim().toLowerCase();
  const cats = state.kc.categories;
  if (state.category >= cats.length) state.category = 0;
  const keys = q
    ? cats.flatMap((c) => c.keys).filter((k) => `${k.id} ${k.label} ${k.title}`.toLowerCase().includes(q))
    : cats[state.category].keys;
  const el = $('palette');
  el.innerHTML = '';
  keys.slice(0, 400).forEach((k, i) => {
    const b = document.createElement('button');
    b.dataset.kind = k.kind;
    if (i < 40) b.style.animationDelay = `${i * 8}ms`;
    b.innerHTML = `<span class="p-cap">${esc(k.label || '∅')}</span><span class="p-name">${esc(k.title)}</span><span class="p-code">${esc(k.id)}</span>`;
    b.title = `${k.title} (${k.id}, ${hex(k.code)})`;
    b.onclick = () => {
      if (state.mode === 'key') return assign(k.code);
      if (k.code > 0xff) return status(t('st.badHex'), true);
      $('advKey').value = String(k.code);
      applyAdvanced();
    };
    el.appendChild(b);
  });
}

function renderAdvancedOptions() {
  const basic = state.kc.categories[0].keys.filter((k) => k.code > 1 && k.code <= 0xff);
  const keep = $('advKey').value;
  $('advKey').innerHTML = basic.map((k) => `<option value="${k.code}">${esc(k.label === k.title ? k.title : `${k.label} — ${k.title}`)}</option>`).join('');
  if (keep) $('advKey').value = keep;
  $('advLayer').innerHTML = Array.from({ length: Math.min(state.layers, 16) }, (_, i) => `<option value="${i}">${i}</option>`).join('');
}

function applyAdvanced() {
  const kc = Number($('advKey').value);
  const mods = [...$('advMods').querySelectorAll('input[value]')].filter((c) => c.checked).reduce((a, c) => a | Number(c.value), 0);
  const right = $('advRight').checked;
  let code;
  if (state.mode === 'lt') code = state.kc.layerTap(Number($('advLayer').value), kc);
  else {
    if (!mods) return status(t('st.needMods'), true);
    code = state.mode === 'mt' ? state.kc.modTap(mods, right, kc) : state.kc.withMods(mods, right, kc);
  }
  assign(code, false);
}

function applyHex() {
  const code = parseInt($('advHex').value.trim().replace(/^0x/i, ''), 16);
  if (Number.isNaN(code) || code < 0 || code > 0xffff) return status(t('st.badHex'), true);
  assign(code, false);
}

function renderAssignBanner() {
  const on = state.pendingCode !== null;
  $('assignBanner').classList.toggle('hidden', !on);
  if (on) $('assignText').textContent = t('mac.assignBanner', { n: state.pendingCode - state.kc.r.MACRO });
}

// Перерисовка схемы при изменении ширины. Защита от зацикливания: появление полосы прокрутки
// меняет ширину на несколько пикселей — на такие колебания не реагируем.
function watchWidth(el, render) {
  let lastW = el.clientWidth;
  let frame = 0;
  new ResizeObserver(() => {
    const w = el.clientWidth;
    if (!w || Math.abs(w - lastW) < 24) return;
    lastW = w;
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(render);
  }).observe(el);
}
watchWidth(document.querySelector('#tab-keymap .kb-card'), () => { if (state.def && currentTab === 'keymap') renderKeyboard(); });
watchWidth(document.querySelector('#tab-lighting .preview-card'), () => { if (state.def && currentTab === 'lighting') renderPreview(); });

// ---------- Исходная (заводская) раскладка ----------
const factoryKey = () => `factory:${state.def.vendorProductId}`;
function loadFactory() {
  const key = factoryKey();
  const pendingKey = `pendingFactory:${state.def.vendorProductId}`;
  // после сброса из программы первое чтение — настоящая заводская раскладка
  if (localStorage.getItem(pendingKey)) { localStorage.removeItem(pendingKey); saveFactory('reset'); return; }
  const raw = localStorage.getItem(key);
  if (raw) { try { state.factory = JSON.parse(raw); return; } catch {} }
  saveFactory('first');
}
function saveFactory(source) {
  state.factory = { source, date: new Date().toISOString(), keymap: state.keymap.map((l) => [...l]), encoders: JSON.parse(JSON.stringify(state.encoders)) };
  localStorage.setItem(factoryKey(), JSON.stringify(state.factory));
  renderSnapInfo();
}
function factoryCode(layer, i) {
  const f = state.factory;
  return f && f.keymap[layer] && f.keymap[layer][i] !== undefined ? f.keymap[layer][i] : null;
}
const isChanged = (layer, i) => { const f = factoryCode(layer, i); return f !== null && f !== state.keymap[layer][i]; };
function renderSnapInfo() {
  const f = state.factory;
  if (!f) { $('snapInfo').textContent = ''; return; }
  const date = new Date(f.date).toLocaleString(getLang());
  $('snapInfo').textContent = t(`snap.info.${f.source}`, { d: date });
}

function renderKmTools() {
  if (!state.def) return;
  $('undoBtn').disabled = !state.history.length;
  $('undoBtn').firstElementChild.textContent = state.history.length ? `${t('km.undo')} (${state.history.length})` : t('km.undo');
  $('diffBtn').classList.toggle('on', state.diff);
  $('resetLayerBtn').disabled = !state.factory;
  const info = $('kmInfo');
  if (state.diff) {
    const n = state.keymap[state.layer].filter((_, i) => isChanged(state.layer, i)).length;
    info.classList.remove('hidden');
    info.innerHTML = `<span>${esc(n ? t('km.diffInfo', { n }) : t('km.diffNone'))}</span>${n ? `<button class="ghost">${esc(t('km.revertLayer'))}</button>` : ''}`;
    const b = info.querySelector('button');
    if (b) b.onclick = () => resetLayer(true);
  } else info.classList.add('hidden');
}

async function resetLayer(skipAsk = false) {
  if (!state.factory) return;
  if (!skipAsk) {
    const ok = await modal(`<p>${esc(t('km.resetConfirm', { n: state.layer }))}</p>`,
      [{ text: t('common.cancel'), value: false }, { text: t('km.resetLayer'), value: true, danger: true }]);
    if (!ok) return;
  }
  const group = [];
  try {
    const f = state.factory.keymap[state.layer] || [];
    for (let i = 0; i < f.length; i++) await writeKey(state.layer, i, f[i], group);
    const fe = (state.factory.encoders || {})[state.layer] || {};
    for (const [id, pair] of Object.entries(fe)) {
      if (!state.encoders[state.layer]?.[id]) continue;
      for (const dir of [0, 1]) await writeEnc(state.layer, Number(id), dir, pair[dir], group);
    }
    pushHistory(group);
    status(t('km.resetDone', { n: group.length }), false, true);
  } catch (e) { status(t('st.error', { e: e.message }), true); }
  renderKeyboard();
  renderInspector();
  renderKmTools();
}

async function copyLayer() {
  const opts = Array.from({ length: state.layers }, (_, i) => i).filter((i) => i !== state.layer)
    .map((i) => `<option value="${i}">${esc(t('adv.layer'))} ${i}${state.layers === 4 ? ' · ' + esc(t(`layer.hint${i}`)) : ''}</option>`).join('');
  const to = await modal(`<h3>${esc(t('km.copyTitle', { n: state.layer }))}</h3><label class="field">${esc(t('km.copyTo'))}<select id="copyTo">${opts}</select></label><p class="muted small">${esc(t('km.copyHint'))}</p>`,
    [{ text: t('common.cancel'), value: null }, { text: t('km.copyLayer'), value: () => Number($('copyTo').value), primary: true }]);
  if (to === null || to === undefined) return;
  const group = [];
  const prog = progressModal(t('st.writingKeymap'));
  try {
    const src = state.keymap[state.layer];
    for (let i = 0; i < src.length; i++) { await writeKey(to, i, src[i], group); prog.set((i + 1) / src.length); }
    for (const [id, pair] of Object.entries(state.encoders[state.layer] || {})) {
      if (!state.encoders[to]?.[id]) continue;
      for (const dir of [0, 1]) await writeEnc(to, Number(id), dir, pair[dir], group);
    }
  } catch (e) { status(t('st.error', { e: e.message }), true); }
  prog.close();
  pushHistory(group);
  status(t('km.copied', { from: state.layer, to, n: group.length }), false, true);
}

// ---------- Проверка клавиш и выбор клавиши нажатием ----------
// Клавиши схемы с этим HID-кодом на базовом слое (для теста и тренажёра)
function keysForHid0(hid) {
  if (!hid || !state.def) return [];
  return state.def.layouts.keys.map((k, i) => (state.keymap[0][keyIndex(k)] === hid ? i : -1)).filter((i) => i >= 0);
}
function keysForHid(hid) {
  if (!hid || !state.def) return [];
  const keys = state.def.layouts.keys;
  const match = (layer) => keys.map((k, i) => (state.keymap[layer][keyIndex(k)] === hid ? i : -1)).filter((i) => i >= 0);
  let found = match(state.layer);
  for (let l = 0; !found.length && l < state.layers; l++) found = match(l);
  return found;
}

const isTyping = (e) => {
  const el = e.target;
  return el && (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA' || el.isContentEditable);
};
let pendingMod = null;
function onKeymapKey(e) {
  if (!state.def || currentTab !== 'keymap' || recorder || !$('modal').classList.contains('hidden')) return;
  if (isTyping(e)) return;
  const hid = hidFromEvent(e);
  const isMod = hid >= 0xe0 && hid <= 0xe7;
  if (e.type === 'keydown' && (e.ctrlKey || e.metaKey) && e.code === 'KeyZ') { e.preventDefault(); undo(); pendingMod = null; return; }
  // обычный режим: нажатая клавиша выбирается на схеме
  if (e.type === 'keydown') {
    if (isMod) { pendingMod = hid; return; }
    pendingMod = null;
    if (e.ctrlKey || e.altKey || e.metaKey) return;
  } else {
    if (!isMod || pendingMod !== hid) return;
    pendingMod = null;
  }
  const idxs = keysForHid(hid);
  if (!idxs.length) return;
  e.preventDefault();
  state.sel = { type: 'key', idx: idxs[0] };
  renderKeyboard();
  renderInspector(true);
}
window.addEventListener('keydown', onKeymapKey);
window.addEventListener('keyup', onKeymapKey);
window.addEventListener('blur', () => document.querySelectorAll('#keyboard .key.down').forEach((k) => k.classList.remove('down')));

// ================= Меню из описания (подсветка) =================
function menuControls(def) {
  const out = [];
  const walk = (node) => {
    if (!node) return;
    if (Array.isArray(node)) return node.forEach(walk);
    if (node.type && Array.isArray(node.content) && typeof node.content[0] === 'string') out.push(node);
    else if (node.content) walk(node.content);
  };
  walk(def.menus || []);
  return out;
}

function valueLen(c) {
  if (c.type === 'color') return 2;
  if (c.type === 'range' && c.options && c.options[1] > 255) return 2;
  return 1;
}

async function loadMenus() {
  const ctrls = menuControls(state.def);
  state.menuValues = {};
  for (const c of ctrls) {
    const [id, ch, vid] = c.content;
    try {
      const v = await state.kb.getCustomValue(ch, vid, valueLen(c));
      state.menuValues[id] = c.type === 'color' ? v : (valueLen(c) === 2 ? (v[0] << 8) | v[1] : v[0]);
    } catch { state.menuValues[id] = undefined; }
  }
  // Распознаём основные элементы подсветки
  const L = { effect: null, bright: null, speed: null, color: null, extra: [] };
  for (const c of ctrls) {
    const id = c.content[0].toLowerCase();
    const label = (c.label || '').toLowerCase();
    if (!L.color && c.type === 'color') L.color = c;
    else if (!L.effect && c.type === 'dropdown' && (id.includes('effect') || label.includes('effect'))) L.effect = c;
    else if (!L.speed && c.type === 'range' && (id.includes('speed') || label.includes('speed'))) L.speed = c;
    else if (!L.bright && c.type === 'range' && (id.includes('bright') || label.includes('bright'))) L.bright = c;
    else L.extra.push(c);
  }
  state.light = L;
  await loadPerKey();
  renderLighting();
}

async function loadPerKey() {
  state.pk = null;
  state.ind = null;
  const kb = state.kb;
  try {
    if ((await kb.getRgbVersion()) !== 1) return;
    const count = await kb.getLedCount();
    const map = await kb.getLedMap(state.def.matrix.rows);
    const colors = await kb.getLedColors(count);
    const fav = SWATCHES[0];
    state.pk = { count, map, colors, sel: new Set(), paint: [fav[1], fav[2]] };
  } catch { state.pk = null; }
  state.mix = null;
  if (state.pk) {
    try {
      const info = await kb.getMixInfo();
      if (info.regions > 0 && info.regions <= 8 && info.effects > 0 && info.effects <= 8) {
        const map = await kb.getLedRegions(state.pk.count);
        const zones = [];
        for (let r = 0; r < info.regions; r++) zones.push(await kb.getMixConf(r, info.effects));
        state.mix = { regions: info.regions, effects: info.effects, map: map.map((v) => Math.min(v, info.regions - 1)), zones, zone: 0, step: 0 };
      }
    } catch { state.mix = null; }
  }
  try {
    const ind = await kb.getIndicators();
    if (ind.support & 0x07) state.ind = ind;
  } catch { state.ind = null; }
}

const curEffect = () => (state.light && state.light.effect ? state.menuValues[state.light.effect.content[0]] : undefined);
const isPerKey = () => !!state.pk && curEffect() === PER_KEY_EFFECT;
const isMix = () => !!state.mix && curEffect() === MIX_EFFECT;
// Какой режим вкладки подсветки открыт: эффекты, свои цвета, зоны или «как на экране»
function lightUi() {
  if (isMix()) return 'zones';
  if (isPerKey()) return state.lightUi === 'screen' || screen.running ? 'screen' : 'pk';
  return 'fx';
}
const isPainting = () => lightUi() === 'pk';
const ledOf = (k) => (state.pk && state.pk.map[k.row] ? state.pk.map[k.row][k.col] ?? -1 : -1);

// HSV (0..255) -> CSS rgb
function hsvCss(h, s, v, bright = 1) {
  const H = h / 255 * 6, S = s / 255, V = v / 255 * (0.25 + 0.75 * bright);
  const i = Math.floor(H) % 6, f = H - Math.floor(H);
  const p = V * (1 - S), q = V * (1 - f * S), u = V * (1 - (1 - f) * S);
  const [r, g, b] = [[V, u, p], [q, V, p], [p, V, u], [p, q, V], [u, p, V], [V, p, q]][i];
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
}

let pkSaveTimer = null;
// Записать в клавиатуру цвета указанных светодиодов из state.pk.colors (подряд идущие — пачками)
async function pushLeds(leds, save = true) {
  const pk = state.pk;
  if (!pk || !leds.length || !state.kb) return;
  const sorted = [...new Set(leds)].sort((a, b) => a - b);
  let start = sorted[0], run = [pk.colors[start]];
  for (let i = 1; i <= sorted.length; i++) {
    if (i < sorted.length && sorted[i] === sorted[i - 1] + 1) { run.push(pk.colors[sorted[i]]); continue; }
    await state.kb.setLedColors(start, run);
    if (i < sorted.length) { start = sorted[i]; run = [pk.colors[start]]; }
  }
  if (save) {
    clearTimeout(pkSaveTimer);
    pkSaveTimer = setTimeout(() => state.kb && state.kb.saveRgb().catch(() => {}), 700);
  }
}

async function paintKeys(leds, h, sat) {
  const pk = state.pk;
  if (!pk || !leds.length) return;
  leds.forEach((l) => { pk.colors[l] = [h, sat, 255]; });
  try { await pushLeds(leds); } catch (e) { status(t('st.error', { e: e.message }), true); }
}

async function setLightMode(mode) {
  const L = state.light;
  if (!L || !L.effect || !state.pk) return;
  if (mode !== 'screen' && screen.running) await stopScreen();
  state.lightUi = mode;
  const cur = state.menuValues[L.effect.content[0]];
  if (cur && cur !== PER_KEY_EFFECT && cur !== MIX_EFFECT) localStorage.setItem('lastEffect', String(cur));
  if ((mode === 'pk' || mode === 'screen') && !isPerKey()) {
    writeMenu(L.effect, PER_KEY_EFFECT);
    try { await state.kb.setPerKeyEffect(0); await state.kb.saveRgb(); } catch {}
  } else if (mode === 'zones' && state.mix && !isMix()) {
    writeMenu(L.effect, MIX_EFFECT);
  } else if (mode === 'fx' && (isPerKey() || isMix())) {
    const s = lightState();
    const last = Number(localStorage.getItem('lastEffect'));
    writeMenu(L.effect, s.opts.some((o) => o[1] === last && last !== 0) ? last : 1);
  }
  renderLighting();
}

// Выбор цвета: в режиме своих цветов красит выделенные клавиши, иначе меняет цвет эффекта
function pickColor(h, sat) {
  const ui = lightUi();
  if (ui === 'screen') return;
  if (ui === 'zones') {
    const st = mixStep();
    if (!st) { toast(t('zone.addFirst')); return; }
    st.hue = h; st.sat = sat;
    saveZone(state.mix.zone);
  } else if (isPerKey()) {
    state.pk.paint = [h, sat];
    if (!state.pk.sel.size) toast(t('pk.selectFirst'));
    paintKeys([...state.pk.sel], h, sat);
  } else if (state.light && state.light.color) {
    writeMenu(state.light.color, [h, sat]);
  }
  renderLighting();
}

function currentColor() {
  if (lightUi() === 'zones') { const st = mixStep(); return st ? [st.hue, st.sat] : [0, 0]; }
  if (isPerKey()) return state.pk.paint;
  const s = lightState();
  return [s.hue, s.sat];
}

// Избранные цвета
const favColors = () => JSON.parse(localStorage.getItem('favColors') || '[]');
function saveFav(list) { localStorage.setItem('favColors', JSON.stringify(list.slice(0, 8))); }

const saveTimers = {};
function scheduleSave(channel) {
  clearTimeout(saveTimers[channel]);
  saveTimers[channel] = setTimeout(() => state.kb && state.kb.saveCustom(channel).catch(() => {}), 600);
}

// Живая запись значения: не чаще одного запроса за раз, всегда отправляется последнее
const live = {};
function writeMenu(ctrl, value) {
  const [id, ch, vid] = ctrl.content;
  state.menuValues[id] = value;
  let bytes;
  if (ctrl.type === 'color') bytes = value;
  else if (valueLen(ctrl) === 2) bytes = [value >> 8, value & 0xff];
  else bytes = [value];
  const slot = live[id] || (live[id] = { busy: false, next: null });
  slot.next = bytes;
  const pump = async () => {
    if (slot.busy || !slot.next || !state.kb) return;
    slot.busy = true;
    const b = slot.next; slot.next = null;
    try { await state.kb.setCustomValue(ch, vid, b); scheduleSave(ch); } catch (e) { status(e.message, true); }
    slot.busy = false;
    pump();
  };
  pump();
}

function menuVars() {
  const vars = {};
  for (const [k, v] of Object.entries(state.menuValues)) vars[k] = Array.isArray(v) ? v[0] : v;
  return vars;
}
const visible = (c) => c && state.menuValues[c.content[0]] !== undefined && (!c.showIf || evalShowIf(c.showIf, menuVars()));

// Анимации предпросмотра
function modeFor(name) {
  const n = normName(name);
  if (!n || n === 'none') return 'off';
  if (n === 'solidcolor' || n === 'alphasmods') return 'solid';
  if (n.includes('breath')) return 'breath';
  if (n === 'cycleall') return 'cycle';
  if (n.includes('chevron')) return 'chevron';
  if (n.includes('spiral') || n.includes('pinwheel') || n.includes('outin')) return 'spiral';
  if (n.includes('beacon')) return 'beacon';
  if (n.includes('heatmap')) return 'heat';
  if (n === 'digitalrain') return 'rain';
  if (n.includes('raindrop') || n.includes('pixel') || n.includes('starlight')) return 'drops';
  if (n.includes('splash')) return 'splash';
  if (n.includes('reactive')) return 'react';
  return 'rainbow';
}

// Использует ли эффект выбранный цвет: условие showIf у цвета из описания клавиатуры
function effectUsesColor(effect) {
  const L = state.light || {};
  if (!L.color) return false;
  if (!L.color.showIf || !L.effect) return true;
  return evalShowIf(L.color.showIf, { ...menuVars(), [L.effect.content[0]]: effect });
}

function lightState() {
  const L = state.light || {};
  const v = (c, d) => (c && state.menuValues[c.content[0]] !== undefined ? state.menuValues[c.content[0]] : d);
  const effect = v(L.effect, 1);
  const opts = L.effect ? (L.effect.options || []).map((o, i) => (Array.isArray(o) ? o : [o, i])) : [];
  const cur = opts.find((o) => o[1] === effect);
  const color = v(L.color, [20, 240]);
  const bmax = L.bright && L.bright.options ? L.bright.options[1] : 255;
  const smax = L.speed && L.speed.options ? L.speed.options[1] : 255;
  return {
    effect, opts, name: cur ? cur[0] : '', mode: effect === PER_KEY_EFFECT && state.pk ? 'perkey' : effect === MIX_EFFECT && state.mix ? 'zones' : (L.effect ? modeFor(cur ? cur[0] : '') : 'solid'),
    usesColor: effectUsesColor(effect),
    hue: color[0], sat: color[1], bright: v(L.bright, bmax) / bmax, speed: v(L.speed, smax / 2) / smax,
  };
}

const hsl = (h255, s255, l) => `hsl(${Math.round(h255 / 255 * 360)}, ${Math.round(s255 / 255 * 100)}%, ${l}%)`;
const rnd = (i) => ((i * 7919) % 1000) / 1000;

function ledFor(mode, s, x, y, i, label) {
  const Lm = (base) => Math.round(base * (0.25 + 0.75 * s.bright));
  const col = (hdeg, satp, light) => `hsl(${Math.round(hdeg) % 360}, ${satp}%, ${Lm(light)}%)`;
  // эффекты, которые не берут цвет из настроек, рисуем от красного, как прошивка
  const hdeg = s.usesColor ? s.hue / 255 * 360 : 0, satp = s.usesColor ? Math.round(s.sat / 255 * 100) : 100;
  switch (mode) {
    case 'off': return null;
    case 'solid': case 'react': return col(hdeg, satp, 58);
    case 'breath': return col(hdeg, satp, 50);
    case 'cycle': return col(hdeg, 90, 58);
    case 'rainbow': return col(x * 16, 90, 58);
    case 'chevron': return col(x * 14 + Math.abs(y - 3) * 30, 90, 58);
    case 'spiral': return col(Math.atan2(y - 3, x - 11) * 57 + 180, 90, 58);
    case 'heat': {
      const hot = { W: 1, A: 0.9, S: 1, D: 0.9, E: 0.5, Q: 0.4, R: 0.3 };
      const v = hot[label] ?? (i % 7 === 0 ? 0.2 : 0);
      return v ? col(60 - v * 60, 95, 35 + v * 25) : null;
    }
    case 'rain': return (Math.round(x * 3) % 4 === 0 && (y + x) % 3 < 1.6) ? col(130, 85, 30 + (y * 7) % 30) : null;
    case 'drops': return rnd(i + 3) < 0.45 ? col(rnd(i) * 360, 85, 58) : null;
    case 'splash': return col(hdeg + Math.hypot(x - 7.5, y - 3.5) * 25, 95, 58);
    case 'beacon': { const d = Math.hypot(x - 11, y - 3); return col(hdeg + d * 20, 90, Math.max(20, 62 - d * 3)); }
    default: return col(hdeg, satp, 58);
  }
}

function animFor(mode, x, y, i) {
  switch (mode) {
    case 'breath': return 'breath var(--dur) ease-in-out infinite';
    case 'cycle': case 'rainbow': case 'chevron': case 'spiral': return 'huespin var(--dur) linear infinite';
    case 'beacon': return `huespin var(--dur) linear -${(Math.hypot(x - 11, y - 3) * 0.15).toFixed(2)}s infinite`;
    case 'heat': return `breath calc(var(--dur) * 1.6) ease-in-out -${(rnd(i) * 3).toFixed(2)}s infinite`;
    case 'rain': return `flash var(--dur) linear ${(((x * 0.37) % 1) * 2 + y * 0.18).toFixed(2)}s infinite`;
    case 'drops': return `flash calc(var(--dur) * 2) ease-out -${(rnd(i + 7) * 6).toFixed(2)}s infinite`;
    case 'react': return `flash calc(var(--dur) * 3) ease-out -${(rnd(i) * 9).toFixed(2)}s infinite`;
    case 'splash': return `flash var(--dur) ease-out ${(Math.hypot(x - 7.5, y - 3.5) * 0.12).toFixed(2)}s infinite`;
    default: return '';
  }
}

// Цвет миниатюры эффекта: свой цвет, если эффект его использует, иначе оранжево-красный
function thumbColor(val, s) {
  return effectUsesColor(val) ? hsl(s.hue, s.sat, 55) : 'hsl(12, 90%, 55%)';
}

function renderPreview() {
  if (!state.def || !state.light) return;
  const el = $('previewKb');
  const card = el.parentElement;
  if (!card.clientWidth) return;
  const s = lightState();
  const ui = lightUi();
  const zoneSteps = s.mode === 'zones' ? state.mix.zones.map((z, r) => z[zoneStepNow(r)]) : [];
  const keys = state.def.layouts.keys;
  const { maxX, maxY } = layoutSize(keys);
  // предпросмотр не выше трети окна, чтобы эффекты помещались на один экран
  const U = Math.max(16, Math.min(fitUnit(card, maxX, 16, 40), Math.floor(window.innerHeight * 0.3 / maxY)));
  el.innerHTML = '';
  el.classList.toggle('off', s.mode === 'off');
  el.style.setProperty('--dur', `${(5 - s.speed * 4).toFixed(2)}s`);
  const layer = state.keymap[state.layer] || state.keymap[0];
  keys.forEach((k, i) => {
    const x = k.x + k.w / 2, y = k.y + k.h / 2;
    const label = state.kc.describe(layer[keyIndex(k)]).label;
    const div = document.createElement('div');
    div.className = 'key';
    if (k.ei !== undefined) div.classList.add('knob');
    placeKey(div, k, U);
    let led, anim = s.mode, zone = -1;
    const li = ledOf(k);
    if (s.mode === 'perkey') {
      const c = li >= 0 ? state.pk.colors[li] : null;
      led = c && c[2] ? hsvCss(c[0], c[1], c[2], s.bright) : null;
      if (li >= 0) {
        div.dataset.led = li;
        if (ui === 'pk') {
          div.classList.add('paintable');
          if (state.pk.sel.has(li)) div.classList.add('picked');
        }
      }
    } else if (s.mode === 'zones') {
      if (li >= 0) {
        zone = state.mix.map[li] ?? 0;
        const st = zoneSteps[zone];
        div.classList.add('paintable');
        div.dataset.led = li;
        if (st) {
          anim = modeFor(effectLabel(st.effect));
          const zs = { ...s, hue: st.hue, sat: st.sat, usesColor: !MIX_NO_COLOR.has(st.effect), speed: st.speed / 255 };
          led = ledFor(anim, zs, x, y, i, label);
        }
      }
    } else led = ledFor(s.mode, s, x, y, i, label);
    div.innerHTML = `<div class="cap">${esc(label)}</div>`;
    if (zone >= 0) {
      div.insertAdjacentHTML('beforeend', `<span class="zbadge z${zone}">${zone + 1}</span>`);
      if (zone === state.mix.zone) div.classList.add('zone-cur');
    }
    if (led) {
      div.classList.add('lit');
      div.style.setProperty('--led', led);
      const a = animFor(anim, x, y, i);
      if (a) div.querySelector('.cap').style.animation = a;
    }
    el.appendChild(div);
  });
  el.style.width = `${maxX * U}px`;
  el.style.height = `${maxY * U}px`;
  el.classList.toggle('paint', ui === 'pk' || ui === 'zones');
  $('pkTools').classList.toggle('hidden', ui !== 'pk');
  $('previewName').textContent = ui === 'pk' ? t('pk.selected', { n: state.pk.sel.size })
    : ui === 'zones' ? t('zone.preview', { n: state.mix.zone + 1 })
    : ui === 'screen' ? t(screen.running ? 'scr.previewOn' : 'scr.previewOff')
    : t('light.preview', { name: s.mode === 'off' ? t('light.off') : effectName(s.name || 'Solid Color') });
  $('previewInfo').textContent = t('light.info', { b: Math.round(s.bright * 100), s: Math.round(s.speed * 100) });
}

const SWATCHES = [['orange', 15, 242], ['red', 251, 217], ['pink', 227, 204], ['purple', 188, 204], ['blue', 156, 230], ['teal', 124, 204], ['green', 96, 179], ['white', 0, 0]];

function renderLighting() {
  const L = state.light;
  const hasAny = L && (L.effect || L.bright || L.color);
  $('tab-lighting').querySelector('.light-layout').classList.toggle('hidden', !hasAny);
  let none = $('lightNone');
  if (!none) {
    none = document.createElement('div');
    none.id = 'lightNone'; none.className = 'card muted';
    $('tab-lighting').appendChild(none);
  }
  none.textContent = t('light.none');
  none.classList.toggle('hidden', !!hasAny);
  if (!hasAny) return;

  const s = lightState();
  // Питание
  $('powerWrap').classList.toggle('hidden', !L.effect);
  const on = s.effect !== 0;
  $('powerToggle').classList.toggle('on', on);
  $('powerText').textContent = on ? t('light.on') : t('light.off');

  // Режим: эффекты или свои цвета клавиш
  const ui = lightUi();
  const pkMode = ui !== 'fx';
  $('lightModeSeg').classList.toggle('hidden', !state.pk || !L.effect);
  document.querySelectorAll('#lightModeSeg button').forEach((b) => {
    b.classList.toggle('active', b.dataset.lm === ui);
    if (b.dataset.lm === 'zones') b.classList.toggle('hidden', !state.mix);
  });
  $('zonePanel').classList.toggle('hidden', ui !== 'zones');
  $('screenPanel').classList.toggle('hidden', ui !== 'screen');
  if (ui === 'zones') renderZones();
  if (ui === 'screen') renderScreenPanel();

  // Эффекты
  const fx = $('effects');
  fx.previousElementSibling.classList.toggle('hidden', !L.effect || pkMode);
  fx.classList.toggle('hidden', pkMode);
  const list = s.opts.filter((o) => o[1] !== 0 && o[1] !== PER_KEY_EFFECT && o[1] !== MIX_EFFECT);
  const sig = list.map((o) => o.join(':')).join('|') + getLang();
  if (fx.dataset.sig !== sig) {
    fx.dataset.sig = sig;
    fx.innerHTML = '';
    list.forEach(([name, val], i) => {
      const b = document.createElement('button');
      b.className = 'effect';
      b.dataset.val = val;
      b.dataset.mode = modeFor(name);
      b.style.animationDelay = `${Math.min(i, 20) * 18}ms`;
      b.innerHTML = `<span class="thumb fx-${b.dataset.mode}"></span><span class="fx-name">${esc(effectName(name))}</span>`;
      b.title = String(name);
      b.onclick = () => { writeMenu(L.effect, val); localStorage.setItem('lastEffect', String(val)); renderLighting(); };
      fx.appendChild(b);
    });
  }
  [...fx.children].forEach((b) => {
    b.classList.toggle('on', Number(b.dataset.val) === s.effect);
    b.firstElementChild.style.setProperty('--tc', thumbColor(Number(b.dataset.val), s));
  });

  // Цвет
  const zst = ui === 'zones' ? mixStep() : null;
  const colorOn = ui === 'pk' || (ui === 'zones' ? !!zst && !MIX_NO_COLOR.has(zst.effect) : ui === 'fx' && visible(L.color));
  const [ch, cs] = currentColor();
  const off = s.mode === 'off' || ui === 'screen';
  $('colorBig').style.background = off ? 'var(--panel2)' : hsl(ch, cs, 58);
  $('colorBig').style.boxShadow = off ? 'none' : `0 6px 20px -6px ${hsl(ch, cs, 55)}`;
  const named = SWATCHES.find((w) => w[1] === ch && w[2] === cs);
  $('colorHint').textContent = ui === 'pk' ? t('pk.colorHint')
    : ui === 'zones' ? (zst ? (colorOn ? t('zone.colorHint', { n: state.mix.step + 1 }) : t('light.ownColors')) : t('zone.addFirst'))
    : ui === 'screen' ? t('scr.colorHint')
    : !L.color ? t('light.unsupported') : (colorOn ? (named ? t(`color.${named[0]}`) : t('light.custom')) : t('light.ownColors'));
  document.querySelector('.light-side').classList.toggle('dim', !colorOn);
  const sw = $('swatches');
  sw.innerHTML = '';
  const addSwatch = (h, sat, title, cls = '') => {
    const b = document.createElement('button');
    b.style.background = sat < 20 ? '#F4F4F5' : hsl(h, sat, 58);
    b.title = title;
    b.className = cls + (h === ch && sat === cs ? ' on' : '');
    b.onclick = () => pickColor(h, sat);
    sw.appendChild(b);
    return b;
  };
  SWATCHES.forEach(([n, h, sat]) => addSwatch(h, sat, t(`color.${n}`)));
  favColors().forEach(([h, sat], i) => {
    const b = addSwatch(h, sat, t('fav.remove'), 'fav');
    b.oncontextmenu = (e) => { e.preventDefault(); const f = favColors(); f.splice(i, 1); saveFav(f); renderLighting(); };
  });
  if (favColors().length < 8) {
    const add = document.createElement('button');
    add.className = 'fav-add';
    add.textContent = '+';
    add.title = t('fav.add');
    add.onclick = () => {
      const f = favColors();
      if (!f.some(([h, sat]) => h === ch && sat === cs)) { f.push([ch, cs]); saveFav(f); toast(t('fav.added')); }
      renderLighting();
    };
    sw.appendChild(add);
  }
  $('hueRange').value = ch;
  $('satRange').value = cs;
  $('satRange').style.setProperty('--track', `linear-gradient(90deg, ${hsl(ch, 0, 70)}, ${hsl(ch, 255, 55)})`);

  // Яркость и скорость
  $('brightWrap').classList.toggle('hidden', !L.bright);
  if (L.bright) {
    const [mn, mx] = L.bright.options || [0, 255];
    Object.assign($('brightRange'), { min: mn, max: mx });
    $('brightRange').value = state.menuValues[L.bright.content[0]] ?? mx;
    $('brightVal').textContent = `${Math.round(s.bright * 100)}%`;
  }
  $('speedWrap').classList.toggle('hidden', !L.speed || !visible(L.speed) || pkMode);
  $('extraMenus').classList.toggle('hidden', pkMode);
  if (L.speed) {
    const [mn, mx] = L.speed.options || [0, 255];
    Object.assign($('speedRange'), { min: mn, max: mx });
    $('speedRange').value = state.menuValues[L.speed.content[0]] ?? mx / 2;
    $('speedVal').textContent = s.speed < 0.34 ? t('light.slow') : s.speed < 0.67 ? t('light.medium') : t('light.fast');
  }

  // Остальные параметры
  const ex = $('extraMenus');
  ex.innerHTML = '';
  const extra = L.extra.filter(visible);
  if (extra.length) ex.innerHTML = `<hr><div class="eyebrow">${esc(t('light.extra'))}</div>`;
  extra.forEach((c) => {
    const id = c.content[0];
    const val = state.menuValues[id];
    const row = document.createElement('div');
    row.className = 'extra-menu';
    row.innerHTML = `<span>${esc(c.label)}</span>`;
    if (c.type === 'toggle') {
      const b = document.createElement('button');
      b.className = 'toggle' + (val ? ' on' : '');
      b.innerHTML = '<span></span>';
      b.onclick = () => { writeMenu(c, val ? 0 : 1); renderLighting(); };
      row.appendChild(b);
    } else if (c.type === 'dropdown') {
      const sel = document.createElement('select');
      (c.options || []).map((o, i) => (Array.isArray(o) ? o : [o, i])).forEach(([n, v]) => sel.add(new Option(effectName(n), v, false, v === val)));
      sel.onchange = () => { writeMenu(c, Number(sel.value)); renderLighting(); };
      row.appendChild(sel);
    } else if (c.type === 'range') {
      const [mn, mx] = c.options || [0, 255];
      const r = document.createElement('input');
      Object.assign(r, { type: 'range', min: mn, max: mx, value: val });
      r.oninput = () => writeMenu(c, Number(r.value));
      row.appendChild(r);
    }
    ex.appendChild(row);
  });
  renderIndicators();
  renderPreview();
}

function renderIndicators() {
  const box = $('indicatorBox');
  const ind = state.ind;
  box.classList.toggle('hidden', !ind);
  if (!ind) return;
  box.innerHTML = `<hr><div class="eyebrow">${esc(t('ind.title'))}</div><p class="muted small">${esc(t('ind.hint'))}</p>`;
  [['Num Lock', 0], ['Caps Lock', 1], ['Scroll Lock', 2]].forEach(([name, bit]) => {
    if (!(ind.support & (1 << bit))) return;
    const row = document.createElement('div');
    row.className = 'extra-menu';
    row.innerHTML = `<span>${name}</span>`;
    const b = document.createElement('button');
    const on = !(ind.disabled & (1 << bit));
    b.className = 'toggle' + (on ? ' on' : '');
    b.innerHTML = '<span></span>';
    b.onclick = () => { ind.disabled ^= (1 << bit); state.kb.setIndicators(ind); renderIndicators(); };
    row.appendChild(b);
    box.appendChild(row);
  });
  const sw = document.createElement('div');
  sw.className = 'swatches small-sw';
  SWATCHES.forEach(([n, h, sat]) => {
    const b = document.createElement('button');
    b.style.background = sat < 20 ? '#F4F4F5' : hsl(h, sat, 58);
    b.title = t(`color.${n}`);
    b.className = ind.h === h && ind.s === sat ? 'on' : '';
    b.onclick = () => { ind.h = h; ind.s = sat; state.kb.setIndicators(ind); renderIndicators(); };
    sw.appendChild(b);
  });
  const lbl = document.createElement('div');
  lbl.className = 'small muted';
  lbl.textContent = t('ind.color');
  box.append(lbl, sw);
}

function bindLighting() {
  const onSlide = (el, key, fn) => { el.oninput = () => { const L = state.light; if (L && L[key]) { fn(Number(el.value)); } }; };
  $('hueRange').oninput = () => { if (isPerKey() || state.light?.color) pickColor(Number($('hueRange').value), currentColor()[1]); };
  $('satRange').oninput = () => { if (isPerKey() || state.light?.color) pickColor(currentColor()[0], Number($('satRange').value)); };
  document.querySelectorAll('#lightModeSeg button').forEach((b) => { b.onclick = () => setLightMode(b.dataset.lm); });
  // выделение клавиш: щелчок переключает, протягивание мышью выделяет несколько
  let dragging = false, dragAdd = true;
  const keyAt = (e) => e.target.closest && e.target.closest('#previewKb .key.paintable');
  $('previewKb').addEventListener('mousedown', (e) => {
    const k = keyAt(e);
    if (!k) return;
    if (lightUi() === 'zones') { e.preventDefault(); dragging = 'zone'; zoneBrush(k); return; }
    if (!isPainting()) return;
    e.preventDefault();
    const li = Number(k.dataset.led);
    dragAdd = !state.pk.sel.has(li);
    dragging = true;
    if (dragAdd) state.pk.sel.add(li); else state.pk.sel.delete(li);
    k.classList.toggle('picked', dragAdd);
    $('previewName').textContent = t('pk.selected', { n: state.pk.sel.size });
  });
  $('previewKb').addEventListener('mouseover', (e) => {
    const k = keyAt(e);
    if (!dragging || !k) return;
    if (dragging === 'zone') { zoneBrush(k); return; }
    if (!isPainting()) return;
    const li = Number(k.dataset.led);
    if (dragAdd) state.pk.sel.add(li); else state.pk.sel.delete(li);
    k.classList.toggle('picked', dragAdd);
    $('previewName').textContent = t('pk.selected', { n: state.pk.sel.size });
  });
  window.addEventListener('mouseup', () => { dragging = false; });
  bindLightTools();
  $('pkAll').onclick = () => { state.pk.map.flat().forEach((l) => { if (l >= 0) state.pk.sel.add(l); }); renderPreview(); };
  $('pkNone').onclick = () => { state.pk.sel.clear(); renderPreview(); };
  $('pkFill').onclick = () => {
    const all = [];
    state.pk.map.flat().forEach((l) => { if (l >= 0) all.push(l); });
    paintKeys(all, ...state.pk.paint).then(renderPreview);
  };
  onSlide($('brightRange'), 'bright', (v) => { writeMenu(state.light.bright, v); renderLighting(); });
  onSlide($('speedRange'), 'speed', (v) => { writeMenu(state.light.speed, v); renderLighting(); });
  $('powerToggle').onclick = () => {
    const L = state.light;
    if (!L || !L.effect) return;
    const s = lightState();
    if (s.effect !== 0) {
      if (screen.running) stopScreen();
      localStorage.setItem('lastEffect', String(s.effect)); writeMenu(L.effect, 0);
    }
    else {
      const last = Number(localStorage.getItem('lastEffect'));
      const ok = (last === PER_KEY_EFFECT && state.pk) || (last === MIX_EFFECT && state.mix) || s.opts.some((o) => o[1] === last && last !== 0);
      writeMenu(L.effect, ok ? last : (s.opts.find((o) => o[1] !== 0) || [0, 1])[1]);
    }
    renderLighting();
  };
}

// ================= Зоны (Mix RGB), раскраски, «Как на экране» =================
function effectLabel(val) {
  const o = lightState().opts.find((x) => x[1] === val);
  return o ? o[0] : '';
}

// Какой шаг зоны сейчас показывается в предпросмотре: шаги сменяют друг друга по кругу
function zoneStepNow(r) {
  const steps = state.mix.zones[r] || [];
  if (steps.length < 2) return 0;
  const total = steps.reduce((a, st) => a + Math.max(500, st.duration), 0);
  let tm = Date.now() % total;
  for (let i = 0; i < steps.length; i++) {
    tm -= Math.max(500, steps[i].duration);
    if (tm < 0) return i;
  }
  return 0;
}
let zoneSig = '';
setInterval(() => {
  if (currentTab !== 'lighting' || !state.def || lightUi() !== 'zones') return;
  const sig = state.mix.zones.map((_, r) => zoneStepNow(r)).join(',');
  if (sig !== zoneSig) { zoneSig = sig; renderPreview(); }
}, 250);

const mixStep = () => (state.mix ? (state.mix.zones[state.mix.zone] || [])[state.mix.step] : null);

const zoneTimers = {};
function saveZone(r) {
  clearTimeout(zoneTimers[r]);
  zoneTimers[r] = setTimeout(async () => {
    try { await state.kb.setMixConf(r, state.mix.zones[r], state.mix.effects); } catch (e) { status(t('st.error', { e: e.message }), true); }
  }, 400);
}

// Кисть зон: переносит клавишу в выбранную зону
let zoneDirty = new Set(), zoneRegionTimer = null;
function zoneBrush(el) {
  const li = Number(el.dataset.led), mx = state.mix;
  if (mx.map[li] === mx.zone) return;
  mx.map[li] = mx.zone;
  zoneDirty.add(li);
  el.querySelector('.zbadge').textContent = mx.zone + 1;
  el.querySelector('.zbadge').className = `zbadge z${mx.zone}`;
  el.classList.add('zone-cur');
  clearTimeout(zoneRegionTimer);
  zoneRegionTimer = setTimeout(flushRegions, 250);
}
async function flushRegions(all = false) {
  const mx = state.mix;
  const leds = all ? mx.map.map((_, i) => i) : [...zoneDirty].sort((a, b) => a - b);
  zoneDirty = new Set();
  if (!leds.length || !state.kb) return;
  try {
    let start = leds[0], run = [mx.map[start]];
    for (let i = 1; i <= leds.length; i++) {
      if (i < leds.length && leds[i] === leds[i - 1] + 1) { run.push(mx.map[leds[i]]); continue; }
      await state.kb.setLedRegions(start, run);
      if (i < leds.length) { start = leds[i]; run = [mx.map[start]]; }
    }
    await state.kb.saveRgb();
  } catch (e) { status(t('st.error', { e: e.message }), true); }
  renderPreview();
  renderZones();
}

function renderZones() {
  const mx = state.mix, box = $('zonePanel');
  if (!mx) return;
  const counts = Array.from({ length: mx.regions }, (_, r) => mx.map.filter((v) => v === r).length);
  const steps = mx.zones[mx.zone] || [];
  mx.step = Math.min(mx.step, Math.max(0, steps.length - 1));
  const effects = lightState().opts.filter((o) => o[1] !== 0 && o[1] !== PER_KEY_EFFECT && o[1] !== MIX_EFFECT);
  box.innerHTML = `
    <div class="zone-head">
      <div class="seg" id="zoneTabs">${counts.map((n, r) => `<button data-z="${r}" class="${r === mx.zone ? 'active' : ''}"><i class="zdot z${r}"></i>${esc(t('zone.name', { n: r + 1 }))} · ${esc(t('zone.keys', { n }))}</button>`).join('')}</div>
      <button class="ghost" id="zoneAll">${esc(t('zone.all'))}</button>
    </div>
    <p class="muted small">${esc(t('zone.hint'))}</p>
    <div class="zone-steps">${steps.map((st, i) => `
      <div class="zstep${i === mx.step ? ' on' : ''}" data-i="${i}">
        <b>${i + 1}</b>
        <select class="zfx">${effects.map(([n, v]) => `<option value="${v}"${v === st.effect ? ' selected' : ''}>${esc(effectName(n))}</option>`).join('')}</select>
        <span class="zcolor" style="background:${MIX_NO_COLOR.has(st.effect) ? 'conic-gradient(red, yellow, lime, cyan, blue, magenta, red)' : hsvCss(st.hue, st.sat, 255)}" title="${esc(t('zone.colorTip'))}"></span>
        <label class="zspd"><span>${esc(t('zone.speed'))}</span><input type="range" min="0" max="255" value="${st.speed}"></label>
        <label class="zdur"><span>${esc(t('zone.dur'))}</span><input type="number" min="1" max="99.99" step="0.5" value="${+(st.duration / 1000).toFixed(2)}"> ${esc(t('zone.sec'))}</label>
        <button class="ghost zdel" title="${esc(t('zone.del'))}">✕</button>
      </div>`).join('') || `<div class="muted small">${esc(t('zone.empty'))}</div>`}
    </div>
    ${steps.length < mx.effects ? `<button class="ghost" id="zoneAdd">＋ ${esc(t('zone.add'))}</button>` : ''}
    ${steps.length > 1 ? `<span class="muted small zone-cycle">${esc(t('zone.cycle'))}</span>` : ''}`;
  box.querySelectorAll('#zoneTabs button').forEach((b) => { b.onclick = () => { mx.zone = Number(b.dataset.z); mx.step = 0; renderLighting(); }; });
  $('zoneAll').onclick = () => { mx.map = mx.map.map(() => mx.zone); flushRegions(true); };
  if ($('zoneAdd')) $('zoneAdd').onclick = () => {
    const [h, sat] = SWATCHES[0].slice(1);
    steps.push({ effect: 1, hue: h, sat, speed: 128, duration: 4000 });
    mx.zones[mx.zone] = steps;
    mx.step = steps.length - 1;
    saveZone(mx.zone);
    renderLighting();
  };
  box.querySelectorAll('.zstep').forEach((row) => {
    const i = Number(row.dataset.i), st = steps[i];
    row.onclick = (e) => { if (mx.step !== i && !e.target.closest('select,input,button')) { mx.step = i; renderLighting(); } };
    row.querySelector('.zfx').onchange = (e) => { st.effect = Number(e.target.value); mx.step = i; saveZone(mx.zone); renderLighting(); };
    row.querySelector('.zspd input').oninput = (e) => { st.speed = Number(e.target.value); saveZone(mx.zone); renderPreview(); };
    row.querySelector('.zdur input').onchange = (e) => {
      const v = Math.min(99.99, Math.max(1, Number(e.target.value) || 4));
      e.target.value = v;
      st.duration = Math.round(v * 1000);
      saveZone(mx.zone);
    };
    row.querySelector('.zdel').onclick = () => { steps.splice(i, 1); mx.step = Math.max(0, Math.min(mx.step, steps.length - 1)); saveZone(mx.zone); renderLighting(); };
  });
}

// ---------- Готовые раскраски и инструменты своих цветов ----------
// Светодиоды с положением клавиш на схеме
function ledKeys() {
  const out = [];
  const layer = state.keymap[0] || [];
  for (const k of state.def.layouts.keys) {
    const li = ledOf(k);
    if (li >= 0) out.push({ li, x: k.x + k.w / 2, y: k.y + k.h / 2, row: k.row, code: layer[keyIndex(k)] ?? 0 });
  }
  return out;
}

function keyType(code) {
  if (code >= 0x04 && code <= 0x1d) return 'letter';
  if (code >= 0x1e && code <= 0x27) return 'digit';
  if ((code >= 0x3a && code <= 0x45) || (code >= 0x68 && code <= 0x73)) return 'fn';
  if (code >= 0xe0 && code <= 0xe7) return 'mod';
  if (code >= 0x4f && code <= 0x52) return 'arrow';
  if (code >= 0x49 && code <= 0x4e) return 'nav';
  if (code >= 0x53 && code <= 0x63) return 'numpad';
  if (code >= 0x28 && code <= 0x2c) return 'edit';
  if (code >= 0x2d && code <= 0x38) return 'punct';
  return 'other';
}

const PRESETS = {
  wasd(keys) {
    const hot = new Set([0x1a, 0x04, 0x16, 0x07, 0x4f, 0x50, 0x51, 0x52]);
    const warm = new Set([0x14, 0x08, 0x15, 0x09, 0x2c, 0xe1, 0xe0, 0x2b, 0x29, 0x1e, 0x1f, 0x20, 0x21]);
    return keys.map((k) => (hot.has(k.code) ? [0, 255, 255] : warm.has(k.code) ? [20, 255, 255] : [150, 255, 110]));
  },
  rows(keys) {
    const rows = [...new Set(keys.map((k) => Math.round(k.y)))].sort((a, b) => a - b);
    return keys.map((k) => [Math.round(rows.indexOf(Math.round(k.y)) / rows.length * 255) % 256, 255, 255]);
  },
  cols(keys) {
    const mx = Math.max(...keys.map((k) => k.x)) || 1;
    return keys.map((k) => [Math.round(k.x / mx * 230), 255, 255]);
  },
  ukraine(keys) {
    const ys = keys.map((k) => k.y);
    const mid = (Math.min(...ys) + Math.max(...ys)) / 2;
    return keys.map((k) => (k.y < mid ? [152, 255, 255] : [32, 255, 255]));
  },
  types(keys) {
    const H = { letter: [128, 200], digit: [160, 255], fn: [190, 255], mod: [20, 255], arrow: [85, 255], nav: [100, 220], numpad: [40, 255], edit: [0, 255], punct: [215, 200], other: [235, 255] };
    return keys.map((k) => { const [h, sat] = H[keyType(k.code)]; return [h, sat, 255]; });
  },
  random(keys) { return keys.map(() => [Math.floor(Math.random() * 256), 255, 255]); },
};

async function applyPreset(name) {
  const keys = ledKeys();
  const colors = PRESETS[name](keys);
  keys.forEach((k, i) => { state.pk.colors[k.li] = colors[i]; });
  try { await pushLeds(keys.map((k) => k.li)); } catch (e) { status(t('st.error', { e: e.message }), true); }
  renderPreview();
}

const hexToHsv = (hex) => rgbToHsv(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16));

function bindLightTools() {
  $('pkPreset').onchange = (e) => { const v = e.target.value; e.target.value = ''; if (v) applyPreset(v); };
  // Расширить выделение на весь ряд / до прямоугольника
  $('pkRow').onclick = () => {
    const pk = state.pk, keys = ledKeys();
    if (!pk.sel.size) { toast(t('pk.selectFirst')); return; }
    const ys = new Set(keys.filter((k) => pk.sel.has(k.li)).map((k) => Math.round(k.y * 2)));
    keys.forEach((k) => { if (ys.has(Math.round(k.y * 2))) pk.sel.add(k.li); });
    renderPreview();
  };
  $('pkBlock').onclick = () => {
    const pk = state.pk, keys = ledKeys();
    const sel = keys.filter((k) => pk.sel.has(k.li));
    if (sel.length < 2) { toast(t('pk.blockHint')); return; }
    const x0 = Math.min(...sel.map((k) => k.x)), x1 = Math.max(...sel.map((k) => k.x));
    const y0 = Math.min(...sel.map((k) => k.y)), y1 = Math.max(...sel.map((k) => k.y));
    keys.forEach((k) => { if (k.x >= x0 && k.x <= x1 && k.y >= y0 && k.y <= y1) pk.sel.add(k.li); });
    renderPreview();
  };
  $('pkGrad').onclick = async () => {
    const pk = state.pk;
    const sel = ledKeys().filter((k) => pk.sel.has(k.li));
    if (sel.length < 2) { toast(t('pk.blockHint')); return; }
    const [h1, s1] = pk.paint;
    const [h2, s2] = hexToHsv($('pkColor2').value);
    const xs = sel.map((k) => k.x), ys = sel.map((k) => k.y);
    const byX = Math.max(...xs) - Math.min(...xs) >= Math.max(...ys) - Math.min(...ys);
    const pos = (k) => (byX ? k.x : k.y);
    const lo = Math.min(...sel.map(pos)), span = Math.max(...sel.map(pos)) - lo || 1;
    let dh = h2 - h1;
    if (dh > 128) dh -= 256; else if (dh < -128) dh += 256;
    sel.forEach((k) => {
      const f = (pos(k) - lo) / span;
      pk.colors[k.li] = [Math.round(h1 + dh * f + 256) % 256, Math.round(s1 + (s2 - s1) * f), 255];
    });
    try { await pushLeds(sel.map((k) => k.li)); } catch (e) { status(t('st.error', { e: e.message }), true); }
    renderPreview();
  };
  $('scrStart').onclick = () => (screen.running ? stopScreen() : startScreen());
  document.querySelectorAll('#scrModeSeg button').forEach((b) => { b.onclick = () => { setScrOpt('mode', b.dataset.m); renderScreenPanel(); }; });
  for (const [id, key] of [['scrFps', 'fps'], ['scrSat', 'sat'], ['scrSmooth', 'smooth']]) {
    $(id).oninput = () => {
      setScrOpt(key, Number($(id).value));
      renderScreenPanel();
      if (key === 'fps' && screen.running) restartScreenTimer();
    };
  }
}

// ---------- «Как на экране» ----------
const screen = { running: false, sync: null, prev: null, sent: null, smooth: null, busy: false, timer: null, keys: null };
const scrOpts = () => ({ mode: 'keys', fps: 15, sat: 140, smooth: 40, ...lsGet('screenSync', {}) });
function setScrOpt(k, v) { const o = scrOpts(); o[k] = v; lsSet('screenSync', o); }

function renderScreenPanel() {
  const o = scrOpts();
  $('scrStart').textContent = t(screen.running ? 'scr.stop' : 'scr.start');
  $('scrStart').classList.toggle('danger', screen.running);
  $('scrState').textContent = t(screen.running ? 'scr.on' : 'scr.off');
  $('scrState').classList.toggle('live', screen.running);
  document.querySelectorAll('#scrModeSeg button').forEach((b) => b.classList.toggle('active', b.dataset.m === o.mode));
  $('scrFps').value = o.fps; $('scrFpsVal').textContent = t('scr.fpsVal', { n: o.fps });
  $('scrSat').value = o.sat; $('scrSatVal').textContent = `${o.sat}%`;
  $('scrSmooth').value = o.smooth; $('scrSmoothVal').textContent = `${o.smooth}%`;
}

function markLive() {
  const b = document.querySelector('#tabs button[data-tab=lighting]');
  if (b) b.classList.toggle('live', screen.running);
}

async function startScreen() {
  if (!state.pk || !state.kb) return;
  if (!isPerKey()) await setLightMode('screen');
  state.lightUi = 'screen';
  const o = scrOpts();
  const sync = new ScreenSync();
  try {
    await sync.start({ fps: o.fps, onEnd: () => { if (screen.sync === sync) stopScreen(); } });
  } catch (e) {
    sync.stop();
    toast(t('scr.denied', { e: e.message }), true);
    return;
  }
  const { maxX, maxY } = layoutSize(state.def.layouts.keys);
  screen.keys = [];
  for (const k of state.def.layouts.keys) {
    const li = ledOf(k);
    if (li >= 0) screen.keys.push({ li, x0: k.x / maxX, x1: (k.x + k.w) / maxX, y0: k.y / maxY, y1: (k.y + k.h) / maxY });
  }
  screen.sync = sync;
  screen.prev = state.pk.colors.map((c) => c.slice());
  screen.sent = state.pk.colors.map((c) => c.slice());
  screen.smooth = new Array(state.pk.count).fill(null);
  screen.running = true;
  if (api && api.setThrottle) api.setThrottle(false);
  restartScreenTimer();
  markLive();
  renderLighting();
}

function restartScreenTimer() {
  clearInterval(screen.timer);
  screen.timer = setInterval(screenFrame, Math.round(1000 / Math.max(2, Math.min(30, scrOpts().fps))));
}

async function stopScreen() {
  if (!screen.running) return;
  screen.running = false;
  clearInterval(screen.timer);
  if (screen.sync) screen.sync.stop();
  screen.sync = null;
  if (api && api.setThrottle) api.setThrottle(true);
  // ждём, пока допишется последний кадр, и возвращаем прежние цвета
  for (let i = 0; i < 50 && screen.busy; i++) await new Promise((r) => setTimeout(r, 20));
  if (state.pk && screen.prev) {
    state.pk.colors = screen.prev;
    try { if (state.kb) await state.kb.setLedColors(0, state.pk.colors); } catch { /* отключена */ }
  }
  screen.prev = null;
  markLive();
  if (state.def && currentTab === 'lighting') renderLighting();
}

async function screenFrame() {
  if (screen.busy || !screen.running || !state.kb || !state.pk) return;
  screen.busy = true;
  try {
    const W = 64, H = 36;
    const img = screen.sync && screen.sync.grab(W, H);
    if (!img) return;
    const o = scrOpts();
    const k = Math.min(0.9, Math.max(0, o.smooth / 100));
    const avg = o.mode === 'avg' ? areaColor(img, 0, 0, W, H) : null;
    const changed = [];
    for (const key of screen.keys) {
      let c = avg;
      if (!c) {
        const x0 = Math.max(0, Math.floor(key.x0 * W)), x1 = Math.min(W, Math.max(x0 + 1, Math.ceil(key.x1 * W)));
        const y0 = Math.max(0, Math.floor(key.y0 * H)), y1 = Math.min(H, Math.max(y0 + 1, Math.ceil(key.y1 * H)));
        c = areaColor(img, x0, y0, x1, y1);
      }
      const p = screen.smooth[key.li];
      const sm = p ? [p[0] * k + c[0] * (1 - k), p[1] * k + c[1] * (1 - k), p[2] * k + c[2] * (1 - k)] : c;
      screen.smooth[key.li] = sm;
      const [h, s0, v] = rgbToHsv(sm[0], sm[1], sm[2]);
      const hsv = [h, Math.min(255, Math.round(s0 * o.sat / 100)), v];
      const old = screen.sent[key.li];
      let dh = Math.abs(hsv[0] - old[0]);
      dh = Math.min(dh, 256 - dh);
      if ((dh > 3 && hsv[1] > 20 && hsv[2] > 20) || Math.abs(hsv[1] - old[1]) > 8 || Math.abs(hsv[2] - old[2]) > 8) {
        screen.sent[key.li] = hsv;
        state.pk.colors[key.li] = hsv;
        changed.push(key.li);
      }
    }
    if (changed.length) {
      await pushLeds(changed, false);
      if (currentTab === 'lighting') {
        const b = lightState().bright;
        for (const li of changed) {
          const el = document.querySelector(`#previewKb .key[data-led="${li}"]`);
          if (!el) continue;
          const c = state.pk.colors[li];
          el.classList.add('lit');
          el.style.setProperty('--led', hsvCss(c[0], c[1], Math.max(c[2], 1), b));
        }
      }
    }
  } catch (e) {
    if (screen.running) status(t('st.error', { e: e.message }), true);
  } finally { screen.busy = false; }
}

// ================= Макросы =================
async function loadMacros() {
  const kb = state.kb;
  $('tab-macros').querySelector('.macro-layout').classList.remove('hidden');
  try {
    state.macroCount = await kb.getMacroCount();
    state.macroSize = await kb.getMacroBufferSize();
    if (!state.macroCount || !state.macroSize) throw new Error('0');
    state.macroBuf = await kb.readMacroBuffer(state.macroSize);
    state.macros = restoreSources(decodeAll(state.macroBuf, state.macroCount), state.macroBuf);
    state.macroError = null;
  } catch (e) {
    state.macroCount = 0;
    state.macros = [];
    state.macroError = e.message;
  }
  state.macroSel = Math.min(state.macroSel, Math.max(0, state.macroCount - 1));
  renderMacros();
}

// ---------- Имена, кириллица, исходные шаги ----------
const devKey = (name) => `${name}:${state.def?.vendorProductId ?? 0}`;
const lsGet = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* полон */ } };
const macroOpts = () => ({ cyrSwitch: localStorage.getItem('cyrSwitch') || 'winspace', cyrLayout: localStorage.getItem('cyrLayout') || (getLang() === 'uk' ? 'uk' : 'ru') });
const macroName = (i) => lsGet(devKey('macroNames'), {})[i] || '';
const macroLabel = (i) => macroName(i) || t('mac.title', { n: i });
const hasCyr = (steps) => (steps || []).some((s) => s.t === 'text' && [...(s.text || '')].some(isCyr));

// Кириллический текст в клавиатуре хранится как нажатия; исходные шаги держим локально, по байтам
function restoreSources(decoded, buf) {
  const src = lsGet(devKey('macroSrc'), {});
  const parts = splitMacros(buf, decoded.length);
  return decoded.map((steps, i) => src[toHex(parts[i])] || steps);
}
function rememberSources() {
  const map = {};
  const opts = macroOpts();
  state.macros.forEach((steps) => { if (hasCyr(steps)) map[toHex(encodeSteps(steps, opts))] = steps; });
  lsSet(devKey('macroSrc'), map);
}

const keyName = (code) => {
  if (!code) return '—';
  const k = state.kc.byCode.get(code);
  return k ? (k.label || k.id) : hex(code);
};
const MOD_NAME = { 0xe0: 'Ctrl', 0xe1: 'Shift', 0xe2: 'Alt', 0xe3: 'Win', 0xe4: 'RCtrl', 0xe5: 'RShift', 0xe6: 'RAlt', 0xe7: 'RWin' };

function stepSummary(s) {
  if (s.t === 'combo') return [...(s.mods || []).map((m) => MOD_NAME[m]), s.key ? (MOD_NAME[s.key] || keyName(s.key)) : null].filter(Boolean).join(' + ');
  if (s.t === 'text') return `“${s.text}”`;
  if (s.t === 'delay') return `${s.ms} ${t('step.ms')}`;
  return `${s.t === 'down' ? '↓' : '↑'} ${MOD_NAME[s.key] || keyName(s.key)}`;
}

function macroSummary(steps) {
  if (!steps.length) return t('mac.empty');
  const s = steps.slice(0, 3).map(stepSummary).join(', ');
  return steps.length > 3 ? `${s}…` : s;
}

function renderMacroList() {
  const el = $('macroList');
  if (el.children.length !== state.macros.length) {
    el.innerHTML = '';
    state.macros.forEach((_, i) => {
      const b = document.createElement('button');
      b.className = 'm-item';
      b.style.animationDelay = `${Math.min(i, 16) * 20}ms`;
      b.innerHTML = `<b>M${i}</b><span class="m-name"></span><span class="m-sum"></span>`;
      b.onclick = () => { stopRecording(); state.macroSel = i; renderMacros(); };
      el.appendChild(b);
    });
  }
  state.macros.forEach((steps, i) => {
    const b = el.children[i];
    b.classList.toggle('active', i === state.macroSel);
    b.querySelector('.m-name').textContent = macroLabel(i);
    b.querySelector('.m-sum').textContent = macroSummary(steps);
  });
  renderMacroMem();
}

function renderMacroMem() {
  let used = 0;
  try { used = encodeAll(state.macros, macroOpts()).length; } catch {}
  const total = state.macroSize || 1;
  const pct = Math.round(used / total * 100);
  $('macroMem').textContent = state.macroCount ? t('mac.mem', { pct, used, total: state.macroSize }) : '';
  $('macroMemBar').style.width = `${Math.min(100, pct)}%`;
  $('macroMemBar').parentElement.classList.toggle('over', used > total);
}

function keyOptions(selected, { allowNone = false, mods = true } = {}) {
  const basic = state.kc.categories[0].keys.filter((k) => k.code > 1 && k.code <= 0xff && (mods || k.kind !== 'mod'));
  const media = state.kc.categories[1].keys.filter((k) => k.code <= 0xff);
  const opt = (k) => `<option value="${k.code}" ${k.code === selected ? 'selected' : ''}>${esc(k.label === k.title || !k.label ? k.title : `${k.label} — ${k.title}`)}</option>`;
  let html = allowNone ? `<option value="0" ${!selected ? 'selected' : ''}>—</option>` : '';
  html += `<optgroup label="${esc(t('cat.basic'))}">${basic.map(opt).join('')}</optgroup>`;
  html += `<optgroup label="${esc(t('cat.media'))}">${media.map(opt).join('')}</optgroup>`;
  if (selected && selected > 0xff) html += `<option value="${selected}" selected>${hex(selected)}</option>`;
  return html;
}

const seenSteps = new WeakSet();
function renderSteps() {
  const steps = state.macros[state.macroSel] || [];
  const list = $('steps');
  list.innerHTML = '';
  $('stepsEmpty').classList.toggle('hidden', steps.length > 0);
  const kindName = { combo: t('step.press'), text: t('step.type'), delay: t('step.wait'), down: t('step.down'), up: t('step.up') };
  steps.forEach((s, i) => {
    const li = document.createElement('li');
    li.className = 'step';
    li.dataset.t = s.t;
    li.draggable = true;
    if (seenSteps.has(s)) li.style.animation = 'none';
    else { li.style.animationDelay = `${Math.min(i, 12) * 25}ms`; seenSteps.add(s); }
    li.innerHTML = `<span class="handle" title="drag">⋮⋮</span><span class="kind"><i></i>${esc(kindName[s.t])}</span><div class="body"></div>
      <div class="tools"><button data-a="up" title="${esc(t('step.up1'))}">↑</button><button data-a="down" title="${esc(t('step.down1'))}">↓</button><button data-a="del" title="${esc(t('step.remove'))}">✕</button></div>`;
    const body = li.querySelector('.body');
    if (s.t === 'combo') {
      const mods = [0xe0, 0xe1, 0xe2, 0xe3, ...(s.mods || []).filter((m) => m > 0xe3)];
      mods.forEach((m) => {
        const c = document.createElement('span');
        c.className = 'modchip' + ((s.mods || []).includes(m) ? ' on' : '');
        c.textContent = MOD_NAME[m];
        c.onclick = () => {
          const set = new Set(s.mods || []);
          if (set.has(m)) set.delete(m); else set.add(m);
          s.mods = [0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7].filter((x) => set.has(x));
          macroChanged();
        };
        body.appendChild(c);
      });
      body.insertAdjacentHTML('beforeend', `<span class="plus">+</span><select>${keyOptions(s.key, { allowNone: true })}</select>`);
      body.querySelector('select').onchange = (e) => { s.key = Number(e.target.value); macroChanged(false); };
    } else if (s.t === 'text') {
      body.innerHTML = `<input type="text" spellcheck="false" placeholder="${esc(t('step.textPh'))}">`;
      const inp = body.querySelector('input');
      inp.value = s.text;
      const check = () => {
        const bad = [...new Set(textProblems(inp.value, macroOpts().cyrLayout))];
        let w = body.querySelector('.warn');
        if (bad.length && !w) { w = document.createElement('div'); w.className = 'warn'; body.appendChild(w); }
        if (w) { if (bad.length) w.textContent = t('step.unsupported', { c: bad.join(' ') }); else w.remove(); }
      };
      check();
      inp.oninput = () => { const had = hasCyr(steps); s.text = inp.value; check(); macroChanged(false); if (had !== hasCyr(steps)) renderCyrOpts(); };
    } else if (s.t === 'delay') {
      body.innerHTML = `<input type="number" min="0" max="99999" step="10" value="${Number(s.ms) || 0}"> <span class="muted">${esc(t('step.ms'))}</span>`;
      body.querySelector('input').oninput = (e) => { s.ms = Number(e.target.value) || 0; macroChanged(false); };
    } else {
      body.innerHTML = `<select>${keyOptions(s.key)}</select>`;
      body.querySelector('select').onchange = (e) => { s.key = Number(e.target.value); macroChanged(false); };
    }
    li.querySelector('.tools').onclick = (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (!a) return;
      if (a === 'del') steps.splice(i, 1);
      else {
        const j = a === 'up' ? i - 1 : i + 1;
        if (j < 0 || j >= steps.length) return;
        [steps[i], steps[j]] = [steps[j], steps[i]];
      }
      macroChanged();
    };
    // перетаскивание
    li.ondragstart = (e) => { li.classList.add('dragging'); e.dataTransfer.setData('text/plain', String(i)); e.dataTransfer.effectAllowed = 'move'; };
    li.ondragend = () => li.classList.remove('dragging');
    li.ondragover = (e) => {
      e.preventDefault();
      const after = e.offsetY > li.offsetHeight / 2;
      li.classList.toggle('drop-after', after);
      li.classList.toggle('drop-before', !after);
    };
    li.ondragleave = () => li.classList.remove('drop-after', 'drop-before');
    li.ondrop = (e) => {
      e.preventDefault();
      const from = Number(e.dataTransfer.getData('text/plain'));
      let to = i + (li.classList.contains('drop-after') ? 1 : 0);
      li.classList.remove('drop-after', 'drop-before');
      if (Number.isNaN(from) || from === to || from + 1 === to) return;
      const [moved] = steps.splice(from, 1);
      if (from < to) to--;
      steps.splice(to, 0, moved);
      macroChanged();
    };
    list.appendChild(li);
  });
}

function renderMacros() {
  const has = state.macroCount > 0;
  const layout = $('tab-macros').querySelector('.macro-layout');
  layout.classList.toggle('hidden', !has);
  let msg = $('macroNone');
  if (!msg) { msg = document.createElement('div'); msg.id = 'macroNone'; msg.className = 'card muted'; $('tab-macros').appendChild(msg); }
  msg.classList.toggle('hidden', has || !state.def);
  msg.textContent = t('mac.unsupported', { e: state.macroError || '—' });
  if (!has) return;
  const nm = $('meName');
  if (document.activeElement !== nm) nm.value = macroName(state.macroSel);
  nm.placeholder = t('mac.title', { n: state.macroSel });
  renderCyrOpts();
  renderMacroList();
  renderSteps();
  $('recText').textContent = recorder ? t('mac.stop') : t('mac.record');
}

function renderTemplates() {
  const el = $('templates');
  el.innerHTML = '';
  TEMPLATES.forEach(([key, steps]) => {
    const b = document.createElement('button');
    b.innerHTML = `<b>${esc(t(key))}</b><span>${esc(steps.map(stepSummary).join(', '))}</span>`;
    b.onclick = () => {
      const cur = state.macros[state.macroSel];
      cur.push(...JSON.parse(JSON.stringify(steps)));
      macroChanged();
    };
    el.appendChild(b);
  });
}

let macroTimer = null;
function macroChanged(rerender = true) {
  if (rerender) renderSteps();
  renderMacroList();
  $('meSaved').textContent = t('mac.saving');
  clearTimeout(macroTimer);
  macroTimer = setTimeout(saveMacros, 700);
}

function renderCyrOpts() {
  const show = hasCyr(state.macros[state.macroSel]);
  $('cyrOpts').classList.toggle('hidden', !show);
  if (show) { const o = macroOpts(); $('cyrSwitch').value = o.cyrSwitch; $('cyrLayout').value = o.cyrLayout; }
}

// Проверка макроса без назначения: проигрываем шаги в окне
async function testMacro() {
  const steps = state.macros[state.macroSel] || [];
  if (!steps.length) return toast(t('mac.empty'));
  let stop = false;
  const p = modal(`<h3>${esc(t('mac.testTitle', { n: macroLabel(state.macroSel) }))}</h3><p class="muted small">${esc(t('mac.testInfo'))}</p><div class="mac-sim" id="macSim"></div>`,
    [{ text: t('common.ok'), value: true, primary: true }]);
  p.then(() => { stop = true; });
  const out = $('macSim');
  const held = new Set();
  const chip = (txt, cls = '') => { const c = document.createElement('span'); c.className = `sim-chip ${cls}`; c.textContent = txt; out.appendChild(c); out.scrollTop = out.scrollHeight; return c; };
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const caret = document.createElement('i');
  caret.className = 'sim-caret';
  out.appendChild(caret);
  for (const s of steps) {
    if (stop) break;
    caret.remove();
    if (s.t === 'text') {
      const span = chip('', 'txt');
      for (const ch of s.text || '') { if (stop) break; span.textContent += ch; await wait(28); }
    } else if (s.t === 'combo') {
      const label = stepSummary(s);
      if ((s.mods || []).length === 0 && s.key === 0x28) out.appendChild(document.createElement('br'));
      else if ((s.mods || []).length === 0 && s.key === 0x2c) chip(' ', 'txt');
      else chip(label, 'key');
      await wait(90);
    } else if (s.t === 'delay') {
      const c = chip(`⏱ ${s.ms} ${t('step.ms')}`, 'delay');
      await wait(Math.min(Number(s.ms) || 0, 3000));
      c.classList.add('done');
    } else if (s.t === 'down') { held.add(s.key); chip(`↓ ${MOD_NAME[s.key] || keyName(s.key)}`, 'key hold'); await wait(60); }
    else { held.delete(s.key); chip(`↑ ${MOD_NAME[s.key] || keyName(s.key)}`, 'key'); await wait(60); }
    out.appendChild(caret);
  }
  if (!stop && held.size) chip(t('mac.testHeld', { k: [...held].map((k) => MOD_NAME[k] || keyName(k)).join(', ') }), 'warn');
}

async function saveMacros() {
  if (!state.kb || !state.macroCount) return;
  const bytes = encodeAll(state.macros, macroOpts());
  rememberSources();
  if (bytes.length > state.macroSize) {
    $('meSaved').textContent = t('mac.tooBig');
    return status(t('mac.tooBig'), true);
  }
  const full = new Uint8Array(state.macroSize);
  full.set(bytes);
  const old = state.macroBuf || new Uint8Array(state.macroSize);
  let a = 0;
  while (a < bytes.length && full[a] === old[a]) a++;
  let b = bytes.length;
  while (b > a && full[b - 1] === old[b - 1]) b--;
  try {
    if (b > a) await state.kb.writeMacroBuffer(full.slice(a, b), a);
    state.macroBuf = full;
    $('meSaved').textContent = t('mac.saved');
  } catch (e) {
    $('meSaved').textContent = '';
    status(t('st.error', { e: e.message }), true);
  }
}

// Запись с клавиатуры
let recorder = null, recBase = null;
function onRecKey(e) {
  if (!recorder) return;
  if (e.target.closest && e.target.closest('#recBtn')) { if (e.type === 'keydown' && (e.code === 'Enter' || e.code === 'Space')) return; }
  e.preventDefault();
  e.stopPropagation();
  if (e.type === 'keydown') recorder.keydown(e); else recorder.keyup(e);
  state.macros[state.macroSel] = recBase.concat(recorder.steps);
  renderSteps();
  renderMacroList();
}
function startRecording() {
  recorder = new Recorder({ delays: $('recDelays').checked });
  recBase = state.macros[state.macroSel].slice();
  window.addEventListener('keydown', onRecKey, true);
  window.addEventListener('keyup', onRecKey, true);
  $('recBtn').classList.add('on');
  $('recText').textContent = t('mac.stop');
  $('meSaved').textContent = t('mac.recording');
  $('recBtn').blur();
}
function stopRecording() {
  if (!recorder) return;
  window.removeEventListener('keydown', onRecKey, true);
  window.removeEventListener('keyup', onRecKey, true);
  recorder = null;
  $('recBtn').classList.remove('on');
  $('recText').textContent = t('mac.record');
  macroChanged();
}

// ================= Настройки клавиатуры =================
async function loadSettings() {
  await loadPoll();
  await loadSleepAndDebounce();
}

let pollInfo = null;
async function loadPoll() {
  try {
    pollInfo = await state.kb.getPollRate();
    renderPollOptions();
    $('pollCard').classList.remove('hidden');
    $('pollChip').textContent = `USB · ${t('set.hz', { v: pollInfo.usb })}`;
    $('pollChip').classList.remove('hidden');
  } catch { pollInfo = null; $('pollCard').classList.add('hidden'); $('pollChip').classList.add('hidden'); }
}

function renderPollOptions() {
  if (!pollInfo) return;
  const p = pollInfo;
  const fill = (sel, list, cur) => {
    sel.innerHTML = (list.length ? list : POLL_RATES).map((hz) => `<option value="${hz}" ${hz === cur ? 'selected' : ''}>${esc(t('set.hz', { v: hz }))}</option>`).join('');
  };
  fill($('pollUsb'), p.usbSupported, p.usb);
  $('pollWlWrap').classList.toggle('hidden', !p.v2 || !p.wirelessSupported.length);
  if (p.v2) fill($('pollWl'), p.wirelessSupported, p.wireless);
  $('pollChip').textContent = `USB · ${t('set.hz', { v: p.usb })}`;
}

async function loadSleepAndDebounce() {
  try {
    const s = await state.kb.getSleep();
    $('sleepBacklight').value = s.backlight;
    $('sleepSleep').value = s.sleep;
    state.magnetScan = s.magnetScan;
    $('sleepCard').classList.remove('hidden');
  } catch { $('sleepCard').classList.add('hidden'); }
  try {
    state.debounce = await state.kb.getDebounce();
    renderDebounce();
    $('debounceCard').classList.remove('hidden');
  } catch { state.debounce = null; $('debounceCard').classList.add('hidden'); }
}

function renderDebounce() {
  const d = state.debounce;
  if (!d) return;
  const row = $('debounceRow');
  if (d.type === 'qmk') {
    const algos = ['Symmetric (defer global)', 'Symmetric (defer per key)', 'Eager per row', 'Eager per key', 'Asymmetric (eager-defer per key)', 'None'];
    row.innerHTML = `<label class="field">${esc(t('set.debAlgo'))} <select id="dbAlgo">${algos.map((a, i) => `<option value="${i}" ${i === d.algorithm ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
      <label class="field">${esc(t('set.debTime'))} <input type="number" id="dbTime" min="0" max="50" value="${d.time}"></label>
      <button id="dbApply" class="primary">${esc(t('common.apply'))}</button>`;
  } else {
    row.innerHTML = `<label class="field">${esc(t('set.debPress'))} <input type="number" id="dbPress" min="0" max="50" value="${d.press}"></label>
      <label class="field">${esc(t('set.debRelease'))} <input type="number" id="dbRelease" min="0" max="50" value="${d.release}"></label>
      <button id="dbApply" class="primary">${esc(t('common.apply'))}</button>`;
  }
  $('dbApply').onclick = async () => {
    const cfg = d.type === 'qmk'
      ? { type: 'qmk', algorithm: Number($('dbAlgo').value), time: Number($('dbTime').value) }
      : { type: 'telink', press: Number($('dbPress').value), release: Number($('dbRelease').value) };
    await state.kb.setDebounce(cfg);
    Object.assign(d, cfg);
    status(t('st.debSet'), false, true);
  };
}

// ================= Резервная копия =================
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Снимок всего состояния клавиатуры (для резервной копии и профилей)
function snapshot() {
  const light = {};
  menuControls(state.def).forEach((c) => {
    const v = state.menuValues[c.content[0]];
    if (v !== undefined) light[c.content[0]] = { ch: c.content[1], id: c.content[2], len: c.type === 'color' ? 2 : valueLen(c), v };
  });
  return {
    app: 'keychron-configurator', version: 3, name: state.def.name, vendorProductId: state.def.vendorProductId,
    protocol: state.protocol, keymap: state.keymap.map((l) => Array.from(l)), encoders: JSON.parse(JSON.stringify(state.encoders)),
    macroSteps: JSON.parse(JSON.stringify(state.macros)), macroNames: lsGet(devKey('macroNames'), {}),
    light, ledColors: state.pk ? state.pk.colors.map((c) => c.slice()) : null,
    mix: state.mix ? { map: state.mix.map.slice(), zones: JSON.parse(JSON.stringify(state.mix.zones)) } : null,
  };
}

// Записать снимок в клавиатуру: только то, что отличается
async function applySnapshot(data, title) {
  const { rows, cols } = state.def.matrix;
  const layers = Math.min(data.keymap.length, state.layers);
  const prog = progressModal(title);
  const group = [];
  let changes = 0;
  try {
    const total = layers * rows * cols;
    let done = 0;
    for (let l = 0; l < layers; l++) {
      for (let i = 0; i < rows * cols; i++) {
        const code = data.keymap[l][i];
        if (code !== undefined && code !== state.keymap[l][i]) { await writeKey(l, i, code, group); changes++; }
        if (++done % 20 === 0) prog.set(done / total * 0.8);
      }
      for (const [id, pair] of Object.entries((data.encoders || {})[l] || {})) {
        if (!state.encoders[l] || !state.encoders[l][id]) continue;
        for (const dir of [0, 1]) if (pair[dir] !== undefined && pair[dir] !== state.encoders[l][id][dir]) { await writeEnc(l, Number(id), dir, pair[dir], group); changes++; }
      }
    }
    pushHistory(group);
    if (state.macroCount) {
      let macros = null;
      if (Array.isArray(data.macroSteps)) macros = data.macroSteps;
      else if (Array.isArray(data.macros)) macros = data.macros.map((txt) => decodeSteps(encodeMacro(txt || '', state.kc)));
      if (macros) {
        state.macros = Array.from({ length: state.macroCount }, (_, i) => JSON.parse(JSON.stringify(macros[i] || [])));
        if (data.macroNames) lsSet(devKey('macroNames'), data.macroNames);
        await saveMacros();
      }
    }
    prog.set(0.9);
    if (data.light) {
      const chans = new Set();
      for (const [key, L] of Object.entries(data.light)) {
        const cur = state.menuValues[key];
        if (cur === undefined || JSON.stringify(cur) === JSON.stringify(L.v)) continue;
        const bytes = Array.isArray(L.v) ? L.v : (L.len === 2 ? [L.v >> 8, L.v & 0xff] : [L.v]);
        await state.kb.setCustomValue(L.ch, L.id, bytes);
        state.menuValues[key] = L.v;
        chans.add(L.ch);
        changes++;
      }
      for (const ch of chans) await state.kb.saveCustom(ch).catch(() => {});
    }
    if (data.ledColors && state.pk && data.ledColors.length === state.pk.count
      && JSON.stringify(data.ledColors) !== JSON.stringify(state.pk.colors)) {
      await state.kb.setLedColors(0, data.ledColors);
      await state.kb.saveRgb();
      state.pk.colors = data.ledColors.map((c) => c.slice());
      changes++;
    }
    const mx = state.mix;
    if (data.mix && mx && data.mix.map && data.mix.map.length === mx.map.length) {
      if (JSON.stringify(data.mix.map) !== JSON.stringify(mx.map)) {
        await state.kb.setLedRegions(0, data.mix.map);
        await state.kb.saveRgb();
        mx.map = data.mix.map.slice();
        changes++;
      }
      for (let r = 0; r < mx.regions; r++) {
        const z = (data.mix.zones || [])[r];
        if (!z || JSON.stringify(z) === JSON.stringify(mx.zones[r])) continue;
        mx.zones[r] = JSON.parse(JSON.stringify(z.slice(0, mx.effects)));
        await state.kb.setMixConf(r, mx.zones[r], mx.effects);
        changes++;
      }
    }
    prog.set(1);
  } finally { prog.close(); }
  renderAll();
  return changes;
}

function exportBackup() {
  download(`${state.def.name.replace(/[^\w-]+/g, '_')}_backup.json`, JSON.stringify(snapshot(), null, 1));
}

async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'keychron-configurator' || !Array.isArray(data.keymap)) throw new Error(t('bk.notBackup'));
    if (data.vendorProductId !== state.def.vendorProductId) {
      const ok = await modal(`<p>${esc(t('bk.otherModel'))}</p>`,
        [{ text: t('common.cancel'), value: false }, { text: t('bk.loadBtn'), value: true, danger: true }]);
      if (!ok) return;
    }
    await applySnapshot(data, t('st.writingKeymap'));
    status(t('bk.loaded'), false, true);
  } catch (e) {
    status(t('st.error', { e: e.message }), true);
  }
}

// ================= Профили =================
const profiles = () => lsGet(devKey('profiles'), []);
const saveProfiles = (list) => lsSet(devKey('profiles'), list);
const activeProfile = () => localStorage.getItem(devKey('activeProfile')) || '';

function renderProfiles() {
  if (!state.def) return;
  const list = profiles();
  const act = activeProfile();
  const sel = $('profileSel');
  sel.classList.toggle('hidden', !list.length);
  sel.innerHTML = `<option value="" disabled ${act && list.some((p) => p.id === act) ? '' : 'selected'}>${esc(t('prof.pick'))}</option>`
    + list.map((p) => `<option value="${p.id}" ${p.id === act ? 'selected' : ''}>${esc(p.name)}</option>`).join('');
  const el = $('profileList');
  el.innerHTML = list.length ? '' : `<p class="muted small">${esc(t('prof.none'))}</p>`;
  list.forEach((p) => {
    const row = document.createElement('div');
    row.className = 'prof' + (p.id === act ? ' active' : '');
    row.innerHTML = `<div class="prof-info"><b>${esc(p.name)}</b><span class="muted small">${esc(t('prof.saved', { d: new Date(p.date).toLocaleString(getLang()) }))}</span></div>
      <div class="row">
        <button class="${p.id === act ? 'ghost' : 'primary'}" data-a="apply">${esc(t(p.id === act ? 'prof.reapply' : 'prof.apply'))}</button>
        <button class="ghost" data-a="update" title="${esc(t('prof.updateHint'))}">${esc(t('prof.update'))}</button>
        <button class="ghost" data-a="rename">${esc(t('prof.rename'))}</button>
        <button class="ghost danger-text" data-a="del">✕</button>
      </div>`;
    row.onclick = async (e) => {
      const a = e.target.closest('button')?.dataset.a;
      if (a === 'apply') applyProfile(p.id);
      else if (a === 'update') {
        const ok = await modal(`<p>${esc(t('prof.updateConfirm', { n: p.name }))}</p>`, [{ text: t('common.cancel'), value: false }, { text: t('prof.update'), value: true, primary: true }]);
        if (!ok) return;
        const l = profiles(); const q = l.find((x) => x.id === p.id); q.data = snapshot(); q.date = Date.now(); saveProfiles(l);
        localStorage.setItem(devKey('activeProfile'), p.id); renderProfiles(); toast(t('prof.updated'));
      } else if (a === 'rename') {
        const name = await askName(p.name);
        if (!name) return;
        const l = profiles(); l.find((x) => x.id === p.id).name = name; saveProfiles(l); renderProfiles();
      } else if (a === 'del') {
        const ok = await modal(`<p>${esc(t('prof.delConfirm', { n: p.name }))}</p>`, [{ text: t('common.cancel'), value: false }, { text: t('prof.del'), value: true, danger: true }]);
        if (!ok) return;
        saveProfiles(profiles().filter((x) => x.id !== p.id));
        if (activeProfile() === p.id) localStorage.removeItem(devKey('activeProfile'));
        renderProfiles();
      }
    };
    el.appendChild(row);
  });
}

async function askName(def = '') {
  return modal(`<h3>${esc(t('prof.name'))}</h3><input id="profName" maxlength="32" value="${esc(def)}" placeholder="${esc(t('prof.namePh'))}" style="width:100%">`,
    [{ text: t('common.cancel'), value: null }, { text: t('common.ok'), value: () => $('profName').value.trim() || null, primary: true }])
    .finally(() => {});
}

async function saveNewProfile() {
  const name = await (async () => { const p = askName(); setTimeout(() => $('profName')?.focus(), 30); return p; })();
  if (!name) return;
  const l = profiles();
  const id = `p${Date.now().toString(36)}`;
  l.push({ id, name, date: Date.now(), data: snapshot() });
  saveProfiles(l);
  localStorage.setItem(devKey('activeProfile'), id);
  renderProfiles();
  toast(t('prof.created', { n: name }));
}

async function applyProfile(id) {
  const p = profiles().find((x) => x.id === id);
  if (!p) return;
  try {
    const n = await applySnapshot(p.data, t('prof.applying', { n: p.name }));
    localStorage.setItem(devKey('activeProfile'), id);
    renderProfiles();
    status(t('prof.applied', { n: p.name, c: n }), false, true);
  } catch (e) { status(t('st.error', { e: e.message }), true); renderProfiles(); }
}

// ================= Обновления =================
let lastUpdate = null;
function renderUpdate() {
  const s = lastUpdate;
  if (!s) return;
  const banner = $('updateBanner');
  const text = $('updateText');
  $('updateInstallBtn').classList.add('hidden');
  switch (s.state) {
    case 'checking': status(t('upd.checking')); break;
    case 'none': status(t('upd.none')); break;
    case 'dev': status(t('upd.dev')); break;
    case 'available': banner.classList.remove('hidden'); text.textContent = t('upd.available', { v: s.version }); break;
    case 'downloading': banner.classList.remove('hidden'); text.textContent = t('upd.downloading', { p: s.percent }); break;
    case 'ready':
      banner.classList.remove('hidden');
      text.textContent = t('upd.ready', { v: s.version });
      $('updateInstallBtn').classList.remove('hidden');
      break;
    case 'error': status(t('upd.error', { m: s.message }), true); break;
    default: break;
  }
}

// ================= Что нового и подсказки =================
const CHANGES = {
  '0.3.3': ['chg.033.1', 'chg.033.2', 'chg.033.3', 'chg.033.4'],
  '0.3.0': ['chg.030.1', 'chg.030.2', 'chg.030.3', 'chg.030.4', 'chg.030.5', 'chg.030.6', 'chg.030.7', 'chg.030.8'],
};
async function welcome(v) {
  const last = localStorage.getItem('lastVersion');
  localStorage.setItem('lastVersion', v);
  if (!last) { if (!localStorage.getItem('toured')) showTour(); return; }
  if (last !== v && CHANGES[v]) showChanges(v);
}
function showChanges(v) {
  return modal(`<h3>${esc(t('chg.title', { v }))}</h3><ul class="chg">${CHANGES[v].map((k) => `<li>${esc(t(k))}</li>`).join('')}</ul>`,
    [{ text: t('chg.ok'), value: true, primary: true }]);
}
const TOUR = ['tour.1', 'tour.2', 'tour.3', 'tour.4', 'tour.5', 'tour.6'];
async function showTour() {
  localStorage.setItem('toured', '1');
  for (let i = 0; i < TOUR.length; i++) {
    const [title, text] = t(TOUR[i]).split('|');
    const dots = TOUR.map((_, j) => `<i class="${j === i ? 'on' : ''}"></i>`).join('');
    const r = await modal(`<div class="tour"><div class="tour-dots">${dots}</div><h3>${esc(title)}</h3><p>${esc(text)}</p></div>`,
      [{ text: t('tour.skip'), value: 'skip' }, { text: i === TOUR.length - 1 ? t('tour.done') : t('tour.next'), value: 'next', primary: true }]);
    if (r === 'skip') break;
  }
}

// ================= Масштаб интерфейса =================
const SCALES = [90, 100, 110, 125, 150];
function applyScale() {
  const v = Number(localStorage.getItem('uiScale')) || 100;
  if (api && api.setZoom) { document.body.style.zoom = ''; api.setZoom(v / 100); }
  else document.body.style.zoom = v === 100 ? '' : String(v / 100);
  document.querySelectorAll('#scaleSeg button').forEach((b) => b.classList.toggle('active', Number(b.dataset.scale) === v));
}

function setupUpdates() {
  if (!api) return;
  api.version().then((v) => { $('appVersion').textContent = `v${v}`; startupDone.then(() => welcome(v)); });
  api.onUpdateStatus((s) => { lastUpdate = s; renderUpdate(); });
  $('updateInstallBtn').onclick = async () => {
    $('updateInstallBtn').disabled = true;
    try { await disconnect(); } catch { /* всё равно ставим */ }
    api.installUpdate();
  };
  $('checkUpdates').onclick = () => api.checkUpdates();
  api.onPickDevice(async (devices, respond) => {
    const opts = devices.map((d) => `<option value="${esc(d.deviceId)}">${esc(d.name)} (PID 0x${d.productId.toString(16)})</option>`).join('');
    const v = await modal(`<h3>${esc(t('dev.pick'))}</h3><select id="pickSel">${opts}</select>`,
      [{ text: t('common.cancel'), value: '' }, { text: t('dev.connect'), value: () => $('pickSel').value, primary: true }]);
    respond(v);
  });
}

// ================= События =================
function bind() {
  initTester({
    state, $, t, esc, toast, getLang, keyIndex, layoutSize, fitUnit, placeKey, keysForHid0,
    getTab: () => currentTab, watchWidth,
  });
  document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
  $('tabs').classList.add('disabled');
  $('connectBtn').onclick = async () => {
    try {
      const devs = await requestKeyboard();
      if (!devs.length) return status(t('st.noKb'), true);
      await connect(devs[0]);
    } catch (e) { status(t('st.error', { e: e.message }), true); }
  };
  $('disconnectBtn').onclick = () => disconnect();

  // Раскладка
  $('keySearch').oninput = renderPalette;
  document.querySelectorAll('.mode-grid .mode').forEach((b) => {
    b.onclick = () => { state.mode = b.dataset.mode; renderInspector(); };
  });
  $('advApply').onclick = applyAdvanced;
  $('hexApply').onclick = applyHex;
  $('setTrns').onclick = () => assign(1, false);
  $('setNone').onclick = () => assign(0, false);
  $('undoBtn').onclick = undo;
  $('diffBtn').onclick = () => { state.diff = !state.diff; renderKeyboard(); renderKmTools(); };
  $('copyLayerBtn').onclick = copyLayer;
  $('resetLayerBtn').onclick = () => resetLayer();
  $('snapBtn').onclick = async () => {
    const ok = await modal(`<p>${esc(t('snap.confirm'))}</p>`, [{ text: t('common.cancel'), value: false }, { text: t('snap.save'), value: true, primary: true }]);
    if (ok) { saveFactory('manual'); renderKeyboard(); renderKmTools(); toast(t('snap.saved')); }
  };
  $('assignCancel').onclick = () => { state.pendingCode = null; renderAssignBanner(); };

  // Макросы
  $('recBtn').onclick = () => (recorder ? stopRecording() : startRecording());
  document.querySelectorAll('[data-add]').forEach((b) => {
    b.onclick = () => {
      const steps = state.macros[state.macroSel];
      if (!steps) return;
      const kind = b.dataset.add;
      const step = kind === 'combo' ? { t: 'combo', mods: [0xe0], key: 0x06 }
        : kind === 'text' ? { t: 'text', text: '' }
          : kind === 'delay' ? { t: 'delay', ms: 100 }
            : { t: kind, key: 0xe1 };
      steps.push(step);
      macroChanged();
      const last = $('steps').lastElementChild;
      if (last) { last.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); last.querySelector('input,select')?.focus(); }
    };
  });
  $('macroTestBtn').onclick = testMacro;
  $('meName').oninput = (e) => {
    const names = lsGet(devKey('macroNames'), {});
    const v = e.target.value.trim();
    if (v) names[state.macroSel] = v; else delete names[state.macroSel];
    lsSet(devKey('macroNames'), names);
    renderMacroList();
  };
  $('meName').onkeydown = (e) => { if (e.key === 'Enter') e.target.blur(); };
  $('cyrSwitch').onchange = (e) => { localStorage.setItem('cyrSwitch', e.target.value); macroChanged(); };
  $('cyrLayout').onchange = (e) => { localStorage.setItem('cyrLayout', e.target.value); macroChanged(); };
  $('macroClear').onclick = () => { stopRecording(); state.macros[state.macroSel] = []; macroChanged(); };
  $('assignMacroBtn').onclick = () => {
    stopRecording();
    state.pendingCode = state.kc.r.MACRO + state.macroSel;
    state.mode = 'key';
    renderInspector();
    showTab('keymap');
    renderAssignBanner();
  };

  // Подсветка
  bindLighting();

  // Вид
  document.querySelectorAll('#designCards button').forEach((b) => {
    b.onclick = () => { prefs.design = b.dataset.design; localStorage.setItem('design', prefs.design); applyLook(); };
  });
  document.querySelectorAll('#themeSeg button').forEach((b) => {
    b.onclick = () => { prefs.theme = b.dataset.theme; localStorage.setItem('theme', prefs.theme); applyLook(); };
  });
  document.querySelectorAll('#langSeg button').forEach((b) => { b.onclick = () => changeLang(b.dataset.lang); });
  $('scaleSeg').innerHTML = SCALES.map((v) => `<button data-scale="${v}">${v}%</button>`).join('');
  document.querySelectorAll('#scaleSeg button').forEach((b) => {
    b.onclick = () => { localStorage.setItem('uiScale', b.dataset.scale); applyScale(); if (state.def) requestAnimationFrame(() => { renderKeyboard(); renderPreview(); }); };
  });
  applyScale();
  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || !['Equal', 'Minus', 'Digit0', 'NumpadAdd', 'NumpadSubtract', 'Numpad0'].includes(e.code)) return;
    e.preventDefault();
    const cur = Number(localStorage.getItem('uiScale')) || 100;
    let i = SCALES.indexOf(cur); if (i < 0) i = 1;
    if (e.code === 'Digit0' || e.code === 'Numpad0') i = 1;
    else i = Math.max(0, Math.min(SCALES.length - 1, i + (e.code === 'Equal' || e.code === 'NumpadAdd' ? 1 : -1)));
    localStorage.setItem('uiScale', String(SCALES[i]));
    applyScale();
  });
  if (api && api.gpuEnabled) {
    api.gpuEnabled().then((on) => {
      $('gpuRow').classList.remove('hidden');
      $('gpuToggle').classList.toggle('on', on);
      $('gpuToggle').onclick = async () => {
        const ok = await modal(`<p>${esc(t('set.gpuRestart'))}</p>`, [{ text: t('common.cancel'), value: false }, { text: t('set.gpuRestartBtn'), value: true, primary: true }]);
        if (!ok) return;
        try { await disconnect(); } catch { /* перезапуск всё равно */ }
        api.setGpu(!on);
      };
    });
  }
  $('tourBtn').onclick = showTour;
  $('changesBtn').onclick = () => showChanges('0.3.0');
  $('fwCheck').onclick = () => checkFirmware(true);

  // Резервная копия
  $('exportBtn').onclick = exportBackup;
  $('profileNew').onclick = saveNewProfile;
  $('profileSel').onchange = (e) => { if (e.target.value) applyProfile(e.target.value); };
  $('importBtn').onclick = () => $('importFile').click();
  $('importFile').onchange = (e) => { if (e.target.files[0]) importBackup(e.target.files[0]); e.target.value = ''; };

  // Настройки клавиатуры
  $('pollApply').onclick = async () => {
    try {
      const wl = $('pollWlWrap').classList.contains('hidden') ? undefined : Number($('pollWl').value);
      await state.kb.setPollRate(Number($('pollUsb').value), wl);
      await loadPoll();
      status(t('st.pollSet'), false, true);
    } catch (e) { status(t('st.error', { e: e.message }), true); }
  };
  $('sleepApply').onclick = async () => {
    const backlight = Number($('sleepBacklight').value) || 0;
    const sleep = Number($('sleepSleep').value) || 0;
    if (sleep && backlight > sleep) return status(t('st.sleepOrder'), true);
    try {
      await state.kb.setSleep({ backlight, sleep, magnetScan: state.magnetScan || 0 });
      status(t('st.sleepSet'), false, true);
    } catch (e) { status(t('st.error', { e: e.message }), true); }
  };
  $('factoryReset').onclick = async () => {
    const ok = await modal(`<p>${esc(t('set.resetConfirm'))}</p>`,
      [{ text: t('common.cancel'), value: false }, { text: t('set.resetBtn'), value: true, danger: true }]);
    if (!ok) return;
    localStorage.setItem(`pendingFactory:${state.def.vendorProductId}`, '1');
    await state.kb.resetToFactory();
    status(t('set.resetDone'), false, true);
    await disconnect();
  };

  // Описание раскладки
  $('defFileBtn').onclick = () => $('defFile').click();
  $('defFile').onchange = async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const def = JSON.parse(await f.text());
      if (!validDefinition(def)) throw new Error(t('st.defBad'));
      if (state.kb && def.vendorProductId !== state.kb.vendorProductId) def.vendorProductId = state.kb.vendorProductId;
      saveUserDefinition(def);
      if (state.kb) await loadWithDefinition(def);
    } catch (err) { status(t('st.error', { e: err.message }), true); }
  };
  $('defNetBtn').onclick = async () => {
    if (!state.kb) return;
    try {
      status(t('st.defLoading'));
      const r = await fetch(`https://launcher.keychron.com/static/device/${state.kb.vendorProductId}/json/v3.json`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const def = await r.json();
      if (!validDefinition(def)) throw new Error(t('st.defBad'));
      saveUserDefinition(def);
      await loadWithDefinition(def);
    } catch (err) { status(t('st.defFail', { e: err.message }), true); }
  };

  if (navigator.hid) {
    navigator.hid.addEventListener('disconnect', (e) => {
      if (state.kb && e.device === state.kb.device) { disconnect(); status(t('st.kbGone'), true); }
    });
    navigator.hid.addEventListener('connect', () => { if (!state.kb) autoConnect(); });
  } else {
    status(t('st.noHid'), true);
  }
}

setLang(detectLang());
applyStatic();
applyLook();
renderConnection();
bind();
setupUpdates();
showTab('keymap');
let startupResolve;
const startupDone = new Promise((r) => { startupResolve = r; });
autoConnect().catch(() => {}).finally(() => setTimeout(startupResolve, 300));

window.__state = state; // для отладки из DevTools
