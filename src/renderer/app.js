'use strict';
import { Keyboard, listKeyboards, requestKeyboard, POLL_RATES } from './protocol.js';
import { KeycodeSet, hex } from './keycodes.js';
import { evalShowIf } from './showif.js';
import { encodeMacro } from './macros.js';
import { encodeAll, decodeAll, decodeSteps, Recorder, TEMPLATES } from './macrosteps.js';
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
  menuValues: {}, light: null,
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
  if (state.def) requestAnimationFrame(() => { renderKeyboard(); renderPreview(); });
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

  $('empty').classList.add('hidden');
  $('tabs').classList.remove('disabled');
  renderConnection();
  showTab(currentTab);
  renderAll();
  await loadMenus();
  await loadMacros();
  await loadSettings();
  status(t('st.connected'));
}

function renderAll() {
  renderLayers();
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
}

async function disconnect() {
  stopRecording();
  if (state.kb) { try { await state.kb.close(); } catch {} }
  state.kb = null;
  state.def = null;
  state.pendingCode = null;
  renderAssignBanner();
  renderConnection();
  $('tabs').classList.add('disabled');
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
    b.onclick = () => { state.layer = l; state.sel = null; renderLayers(); renderKeyboard(); renderInspector(); };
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
    panel.appendChild(box);
  });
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
  document.querySelectorAll('.mode-grid .mode').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
  $('advForm').classList.toggle('hidden', state.mode === 'key');
  $('advMods').classList.toggle('hidden', state.mode === 'lt');
  $('advLayerWrap').classList.toggle('hidden', state.mode !== 'lt');
}

async function assign(code, advance = true) {
  const sel = state.sel;
  if (!sel) return status(t('st.selectKey'), true);
  let flash = -1;
  try {
    if (sel.type === 'key') {
      const k = state.def.layouts.keys[sel.idx];
      await state.kb.setKeycode(state.layer, k.row, k.col, code);
      state.keymap[state.layer][keyIndex(k)] = code;
      flash = sel.idx;
      if (advance && state.mode === 'key') state.sel = { type: 'key', idx: Math.min(sel.idx + 1, state.def.layouts.keys.length - 1) };
    } else {
      await state.kb.setEncoder(state.layer, sel.id, sel.dir === 1, code);
      state.encoders[state.layer][sel.id][sel.dir] = code;
    }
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

new ResizeObserver(() => { if (state.def && currentTab === 'keymap') renderKeyboard(); }).observe(document.querySelector('#tab-keymap .kb-card'));
new ResizeObserver(() => { if (state.def && currentTab === 'lighting') renderPreview(); }).observe(document.querySelector('#tab-lighting .preview-card'));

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
  renderLighting();
}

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
    effect, opts, name: cur ? cur[0] : '', mode: L.effect ? modeFor(cur ? cur[0] : '') : 'solid',
    hue: color[0], sat: color[1], bright: v(L.bright, bmax) / bmax, speed: v(L.speed, smax / 2) / smax,
  };
}

const hsl = (h255, s255, l) => `hsl(${Math.round(h255 / 255 * 360)}, ${Math.round(s255 / 255 * 100)}%, ${l}%)`;
const rnd = (i) => ((i * 7919) % 1000) / 1000;

function ledFor(mode, s, x, y, i, label) {
  const Lm = (base) => Math.round(base * (0.25 + 0.75 * s.bright));
  const col = (hdeg, satp, light) => `hsl(${Math.round(hdeg) % 360}, ${satp}%, ${Lm(light)}%)`;
  const hdeg = s.hue / 255 * 360, satp = Math.round(s.sat / 255 * 100);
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

function thumbFor(mode, s) {
  const c = hsl(s.hue, s.sat, 55);
  return {
    off: 'background:#111',
    solid: `background:${c}`,
    breath: `background:linear-gradient(90deg,#1A1C21,${c},#1A1C21);animation:breath 2.4s ease-in-out infinite`,
    cycle: `background:${c};animation:huespin 4s linear infinite`,
    rainbow: 'background:linear-gradient(90deg,#f43f5e,#f59e0b,#84cc16,#06b6d4,#6366f1,#d946ef,#f43f5e);background-size:200% 100%;animation:slide 3s linear infinite',
    chevron: 'background:repeating-linear-gradient(120deg,#f59e0b 0 8px,#06b6d4 8px 16px,#d946ef 16px 24px);background-size:200% 100%;animation:slide 6s linear infinite',
    spiral: 'background:conic-gradient(#f43f5e,#f59e0b,#84cc16,#06b6d4,#6366f1,#f43f5e);animation:huespin 3s linear infinite',
    heat: 'background:radial-gradient(circle at 35% 50%,#fde047,#f97316 30%,#7f1d1d 60%,#1A1C21 80%)',
    rain: 'background:repeating-linear-gradient(90deg,#16a34a 0 3px,#0b0c0f 3px 10px);animation:breath 1.6s ease-in-out infinite',
    drops: 'background:radial-gradient(circle at 20% 30%,#f472b6 0 4px,transparent 5px),radial-gradient(circle at 60% 70%,#22d3ee 0 4px,transparent 5px),radial-gradient(circle at 85% 25%,#a3e635 0 4px,transparent 5px),#1A1C21;animation:breath 2s ease-in-out infinite',
    react: `background:radial-gradient(circle at 70% 50%,${c} 0 12%,#1A1C21 30%)`,
    splash: 'background:repeating-radial-gradient(circle at 50% 50%,#06b6d4 0 3px,#1A1C21 3px 9px)',
    beacon: `background:radial-gradient(circle at 50% 50%,${c},#1A1C21 75%)`,
  }[mode];
}

function renderPreview() {
  if (!state.def || !state.light) return;
  const el = $('previewKb');
  const card = el.parentElement;
  if (!card.clientWidth) return;
  const s = lightState();
  const keys = state.def.layouts.keys;
  const { maxX, maxY } = layoutSize(keys);
  const U = fitUnit(card, maxX, 18, 44);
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
    const led = ledFor(s.mode, s, x, y, i, label);
    div.innerHTML = `<div class="cap">${esc(label)}</div>`;
    if (led) {
      div.classList.add('lit');
      div.style.setProperty('--led', led);
      const a = animFor(s.mode, x, y, i);
      if (a) div.querySelector('.cap').style.animation = a;
    }
    el.appendChild(div);
  });
  el.style.width = `${maxX * U}px`;
  el.style.height = `${maxY * U}px`;
  $('previewName').textContent = t('light.preview', { name: s.mode === 'off' ? t('light.off') : effectName(s.name || 'Solid Color') });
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

  // Эффекты
  const fx = $('effects');
  fx.previousElementSibling.classList.toggle('hidden', !L.effect);
  const list = s.opts.filter((o) => o[1] !== 0);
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
      b.innerHTML = `<span class="thumb"></span><span>${esc(effectName(name))}</span>`;
      b.title = String(name);
      b.onclick = () => { writeMenu(L.effect, val); localStorage.setItem('lastEffect', String(val)); renderLighting(); };
      fx.appendChild(b);
    });
  }
  [...fx.children].forEach((b) => {
    b.classList.toggle('on', Number(b.dataset.val) === s.effect);
    const th = b.firstElementChild, css = thumbFor(b.dataset.mode, s);
    if (th.getAttribute('style') !== css) th.setAttribute('style', css);
  });

  // Цвет
  const colorOn = visible(L.color);
  $('colorBig').style.background = s.mode === 'off' ? 'var(--panel2)' : hsl(s.hue, s.sat, 58);
  $('colorBig').style.boxShadow = s.mode === 'off' ? 'none' : `0 6px 20px -6px ${hsl(s.hue, s.sat, 55)}`;
  const named = SWATCHES.find((w) => w[1] === s.hue && w[2] === s.sat);
  $('colorHint').textContent = !L.color ? t('light.unsupported') : (colorOn ? (named ? t(`color.${named[0]}`) : t('light.custom')) : t('light.ownColors'));
  document.querySelector('.light-side').classList.toggle('dim', !colorOn);
  const sw = $('swatches');
  sw.innerHTML = '';
  SWATCHES.forEach(([n, h, sat]) => {
    const b = document.createElement('button');
    b.style.background = sat < 20 ? '#F4F4F5' : hsl(h, sat, 58);
    b.title = t(`color.${n}`);
    b.className = named && named[0] === n ? 'on' : '';
    b.onclick = () => { writeMenu(L.color, [h, sat]); renderLighting(); };
    sw.appendChild(b);
  });
  $('hueRange').value = s.hue;
  $('satRange').value = s.sat;
  $('satRange').style.setProperty('--track', `linear-gradient(90deg, ${hsl(s.hue, 0, 70)}, ${hsl(s.hue, 255, 55)})`);

  // Яркость и скорость
  $('brightWrap').classList.toggle('hidden', !L.bright);
  if (L.bright) {
    const [mn, mx] = L.bright.options || [0, 255];
    Object.assign($('brightRange'), { min: mn, max: mx });
    $('brightRange').value = state.menuValues[L.bright.content[0]] ?? mx;
    $('brightVal').textContent = `${Math.round(s.bright * 100)}%`;
  }
  $('speedWrap').classList.toggle('hidden', !L.speed || !visible(L.speed));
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
  renderPreview();
}

function bindLighting() {
  const onSlide = (el, key, fn) => { el.oninput = () => { const L = state.light; if (L && L[key]) { fn(Number(el.value)); } }; };
  onSlide($('hueRange'), 'color', (v) => { writeMenu(state.light.color, [v, lightState().sat]); renderLighting(); });
  onSlide($('satRange'), 'color', (v) => { writeMenu(state.light.color, [lightState().hue, v]); renderLighting(); });
  onSlide($('brightRange'), 'bright', (v) => { writeMenu(state.light.bright, v); renderLighting(); });
  onSlide($('speedRange'), 'speed', (v) => { writeMenu(state.light.speed, v); renderLighting(); });
  $('powerToggle').onclick = () => {
    const L = state.light;
    if (!L || !L.effect) return;
    const s = lightState();
    if (s.effect !== 0) { localStorage.setItem('lastEffect', String(s.effect)); writeMenu(L.effect, 0); }
    else {
      const last = Number(localStorage.getItem('lastEffect'));
      const ok = s.opts.some((o) => o[1] === last && last !== 0);
      writeMenu(L.effect, ok ? last : (s.opts.find((o) => o[1] !== 0) || [0, 1])[1]);
    }
    renderLighting();
  };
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
    state.macros = decodeAll(state.macroBuf, state.macroCount);
    state.macroError = null;
  } catch (e) {
    state.macroCount = 0;
    state.macros = [];
    state.macroError = e.message;
  }
  state.macroSel = Math.min(state.macroSel, Math.max(0, state.macroCount - 1));
  renderMacros();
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
    b.querySelector('.m-name').textContent = t('mac.title', { n: i });
    b.querySelector('.m-sum').textContent = macroSummary(steps);
  });
  renderMacroMem();
}

function renderMacroMem() {
  let used = 0;
  try { used = encodeAll(state.macros).length; } catch {}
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
        const bad = /[^\x20-\x7e]/.test(inp.value);
        let w = body.querySelector('.warn');
        if (bad && !w) { w = document.createElement('div'); w.className = 'warn'; w.textContent = t('step.latinOnly'); body.appendChild(w); }
        if (!bad && w) w.remove();
      };
      check();
      inp.oninput = () => { s.text = inp.value; check(); macroChanged(false); };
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
  $('meTitle').textContent = t('mac.title', { n: state.macroSel });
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

async function saveMacros() {
  if (!state.kb || !state.macroCount) return;
  const bytes = encodeAll(state.macros);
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

function exportBackup() {
  const data = {
    app: 'keychron-configurator', version: 2, name: state.def.name, vendorProductId: state.def.vendorProductId,
    protocol: state.protocol, keymap: state.keymap, encoders: state.encoders, macroSteps: state.macros,
  };
  download(`${state.def.name.replace(/[^\w-]+/g, '_')}_backup.json`, JSON.stringify(data, null, 1));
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
    const { rows, cols } = state.def.matrix;
    const prog = progressModal(t('st.writingKeymap'));
    const layers = Math.min(data.keymap.length, state.layers);
    let done = 0;
    try {
      for (let l = 0; l < layers; l++) {
        for (let i = 0; i < rows * cols; i++) {
          const code = data.keymap[l][i];
          if (code !== undefined && code !== state.keymap[l][i]) {
            await state.kb.setKeycode(l, Math.floor(i / cols), i % cols, code);
            state.keymap[l][i] = code;
          }
          prog.set(++done / (layers * rows * cols));
        }
        for (const [id, pair] of Object.entries((data.encoders || {})[l] || {})) {
          if (!state.encoders[l] || !state.encoders[l][id]) continue;
          for (const dir of [0, 1]) {
            await state.kb.setEncoder(l, Number(id), dir === 1, pair[dir]);
            state.encoders[l][id][dir] = pair[dir];
          }
        }
      }
    } finally { prog.close(); }
    if (state.macroCount) {
      let macros = null;
      if (Array.isArray(data.macroSteps)) macros = data.macroSteps;
      else if (Array.isArray(data.macros)) macros = data.macros.map((txt) => decodeSteps(encodeMacro(txt || '', state.kc)));
      if (macros) {
        state.macros = Array.from({ length: state.macroCount }, (_, i) => macros[i] || []);
        await saveMacros();
        renderMacros();
      }
    }
    renderKeyboard();
    status(t('bk.loaded'), false, true);
  } catch (e) {
    status(t('st.error', { e: e.message }), true);
  }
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

function setupUpdates() {
  if (!api) return;
  api.version().then((v) => { $('appVersion').textContent = `v${v}`; });
  api.onUpdateStatus((s) => { lastUpdate = s; renderUpdate(); });
  $('updateInstallBtn').onclick = () => api.installUpdate();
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

  // Резервная копия
  $('exportBtn').onclick = exportBackup;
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
autoConnect();

window.__state = state; // для отладки из DevTools
