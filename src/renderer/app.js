'use strict';
import { Keyboard, listKeyboards, requestKeyboard, POLL_RATES } from './protocol.js';
import { KeycodeSet, hex } from './keycodes.js';
import { evalShowIf } from './showif.js';
import { encodeMacros, decodeMacros } from './macros.js';

const $ = (id) => document.getElementById(id);
const api = window.appApi || null;
const UNIT = 56;
const USER_DEFS_KEY = 'userDefinitions';

const state = {
  kb: null, def: null, kc: null, protocol: 0, kcInfo: null,
  layers: 0, layer: 0, keymap: [], encoders: {}, // encoders[layer][id] = [ccw, cw]
  sel: null, // { type: 'key', idx } | { type: 'enc', id, dir }
  category: 0, menuValues: {}, macroTexts: [], macroCount: 0, macroSize: 0,
};

// ---------- Статус и модальные окна ----------
function status(text, isError = false) {
  const el = $('status');
  el.textContent = text;
  el.classList.toggle('error', isError);
}

function modal(html, buttons = [{ text: 'OK', value: true, primary: true }]) {
  return new Promise((resolve) => {
    const box = $('modalBox');
    box.innerHTML = html + '<div class="row"></div>';
    const row = box.querySelector('.row');
    buttons.forEach((b) => {
      const btn = document.createElement('button');
      btn.textContent = b.text;
      if (b.primary) btn.className = 'primary';
      if (b.danger) btn.className = 'danger';
      btn.onclick = () => { $('modal').classList.add('hidden'); resolve(b.value); };
      row.appendChild(btn);
    });
    $('modal').classList.remove('hidden');
  });
}

function progressModal(title) {
  $('modalBox').innerHTML = `<div>${title}</div><div class="progress"><div id="progBar"></div></div>`;
  $('modal').classList.remove('hidden');
  return {
    set: (p) => { const b = $('progBar'); if (b) b.style.width = `${Math.round(p * 100)}%`; },
    close: () => $('modal').classList.add('hidden'),
  };
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- Описания клавиатур ----------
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

// ---------- Подключение ----------
async function connect(device) {
  try {
    if (state.kb) await disconnect();
    const kb = new Keyboard(device);
    await kb.open();
    state.kb = kb;
    status('Чтение данных клавиатуры…');

    state.protocol = await kb.getProtocolVersion();
    state.kcInfo = await kb.getKeychronInfo();
    kb.miscVersion = state.kcInfo.misc ? state.kcInfo.misc.version : 0;

    const defs = await allDefinitions();
    const def = defs.find((d) => d.vendorProductId === kb.vendorProductId);
    $('deviceInfo').textContent = `${kb.name} · PID 0x${device.productId.toString(16).padStart(4, '0')}`;
    $('connectBtn').classList.add('hidden');
    $('disconnectBtn').classList.remove('hidden');
    if (!def) {
      $('defMissing').classList.remove('hidden');
      status('Для этой модели нет описания раскладки', true);
      return;
    }
    await loadWithDefinition(def);
  } catch (e) {
    console.error(e);
    status(`Ошибка подключения: ${e.message}`, true);
  }
}

async function loadWithDefinition(def) {
  const kb = state.kb;
  state.def = def;
  state.kc = new KeycodeSet(state.protocol, def.customKeycodes || []);
  state.layers = await kb.getLayerCount();
  state.layer = 0;
  state.sel = null;
  $('defMissing').classList.add('hidden');

  const prog = progressModal('Чтение раскладки…');
  try {
    state.keymap = await kb.readKeymap(state.layers, def.matrix.rows, def.matrix.cols, prog.set);
    state.encoders = {};
    const encIds = [...new Set(def.layouts.keys.filter((k) => k.ei !== undefined).map((k) => k.ei))];
    for (let l = 0; l < state.layers; l++) {
      state.encoders[l] = {};
      for (const id of encIds) {
        try {
          state.encoders[l][id] = [await kb.getEncoder(l, id, false), await kb.getEncoder(l, id, true)];
        } catch { /* энкодеры не поддерживаются */ }
      }
    }
  } finally {
    prog.close();
  }

  const fw = state.kcInfo.firmware ? `прошивка ${state.kcInfo.firmware}` : '';
  $('deviceInfo').textContent = `${def.name} · VIA v${state.protocol} ${fw ? '· ' + fw : ''}`;
  $('fwInfo').textContent = `Протокол VIA: ${state.protocol}; протокол Keychron: ${state.kcInfo.kcProtocol ?? '—'}; ${fw || 'версия прошивки неизвестна'}.`;
  $('empty').classList.add('hidden');
  $('tabs').classList.remove('disabled');
  showTab(currentTab);
  renderLayers();
  renderKeyboard();
  renderCategories();
  renderPalette();
  renderAdvanced();
  loadMenus();
  loadMacros();
  loadSettings();
  status('Клавиатура подключена. Изменения применяются сразу.');
}

async function disconnect() {
  if (state.kb) {
    try { await state.kb.close(); } catch {}
  }
  state.kb = null;
  state.def = null;
  $('deviceInfo').textContent = 'Клавиатура не подключена';
  $('connectBtn').classList.remove('hidden');
  $('disconnectBtn').classList.add('hidden');
  document.querySelectorAll('.tab').forEach((t) => t.classList.add('hidden'));
  $('empty').classList.remove('hidden');
  $('tabs').classList.add('disabled');
}

async function autoConnect() {
  const devs = await listKeyboards();
  if (devs.length === 1) return connect(devs[0]);
  if (devs.length > 1) return chooseDevice(devs);
}

function chooseDevice(devs) {
  const opts = devs.map((d, i) => `<option value="${i}">${esc(d.productName)} (PID 0x${d.productId.toString(16)})</option>`).join('');
  const box = $('modalBox');
  box.innerHTML = `<h3>Найдено несколько устройств Keychron</h3><select id="pickDev" style="width:100%">${opts}</select>
    <div class="row"><button id="pickDevCancel">Отмена</button><button id="pickDevOk" class="primary">Подключить</button></div>`;
  $('modal').classList.remove('hidden');
  $('pickDevCancel').onclick = () => $('modal').classList.add('hidden');
  $('pickDevOk').onclick = () => {
    const d = devs[Number($('pickDev').value)];
    $('modal').classList.add('hidden');
    connect(d);
  };
}

// ---------- Вкладки ----------
let currentTab = 'keymap';
function showTab(name) {
  currentTab = name;
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('hidden', t.id !== `tab-${name}` || !state.def));
}

// ---------- Раскладка ----------
function renderLayers() {
  const el = $('layers');
  el.innerHTML = '<span class="muted">Слой:</span>';
  for (let l = 0; l < state.layers; l++) {
    const b = document.createElement('button');
    b.textContent = l;
    b.className = l === state.layer ? 'active' : '';
    b.onclick = () => { state.layer = l; state.sel = null; renderLayers(); renderKeyboard(); };
    el.appendChild(b);
  }
  const hint = document.createElement('span');
  hint.className = 'muted';
  hint.textContent = '  Обычно: 0 — Mac, 1 — Mac Fn, 2 — Windows, 3 — Windows Fn (положение переключателя Mac/Win).';
  el.appendChild(hint);
}

function keyIndex(k) { return k.row * state.def.matrix.cols + k.col; }

function renderKeyboard() {
  const def = state.def;
  const el = $('keyboard');
  el.innerHTML = '';
  const keys = def.layouts.keys;
  let maxX = 0, maxY = 0;
  keys.forEach((k, i) => {
    maxX = Math.max(maxX, k.x + k.w);
    maxY = Math.max(maxY, k.y + k.h);
    const code = state.keymap[state.layer][keyIndex(k)];
    const d = state.kc.describe(code);
    const div = document.createElement('div');
    div.className = 'key';
    if (k.color === 'mod' || k.color === 'accent') div.classList.add('mod');
    if (code === 1) div.classList.add('trns');
    if (k.ei !== undefined) div.classList.add('knob');
    if (state.sel && state.sel.type === 'key' && state.sel.idx === i) div.classList.add('selected');
    Object.assign(div.style, {
      left: `${k.x * UNIT}px`, top: `${k.y * UNIT}px`, width: `${k.w * UNIT}px`, height: `${k.h * UNIT}px`,
    });
    if (k.r) {
      div.style.transformOrigin = `${(k.rx - k.x) * UNIT}px ${(k.ry - k.y) * UNIT}px`;
      div.style.transform = `rotate(${k.r}deg)`;
    }
    div.innerHTML = `<div class="cap">${esc(d.label)}</div>`;
    div.title = `${d.title}\nМатрица: ${k.row},${k.col}`;
    div.onclick = () => { state.sel = { type: 'key', idx: i }; renderKeyboard(); };
    el.appendChild(div);
  });
  el.style.width = `${maxX * UNIT}px`;
  el.style.height = `${maxY * UNIT}px`;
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
    box.innerHTML = `<span>Ручка ${Number(id) + 1}:</span>`;
    ['⟲ влево', '⟳ вправо'].forEach((label, dir) => {
      const slot = document.createElement('div');
      slot.className = 'slot';
      if (state.sel && state.sel.type === 'enc' && state.sel.id === Number(id) && state.sel.dir === dir) slot.classList.add('selected');
      slot.innerHTML = `<div class="muted">${label}</div><div>${esc(state.kc.describe(encs[id][dir]).label)}</div>`;
      slot.onclick = () => { state.sel = { type: 'enc', id: Number(id), dir }; renderKeyboard(); };
      box.appendChild(slot);
    });
    panel.appendChild(box);
  });
}

async function assign(code) {
  const sel = state.sel;
  if (!sel) return status('Сначала выберите клавишу на схеме', true);
  try {
    if (sel.type === 'key') {
      const k = state.def.layouts.keys[sel.idx];
      await state.kb.setKeycode(state.layer, k.row, k.col, code);
      state.keymap[state.layer][keyIndex(k)] = code;
      // переходим к следующей клавише, как в VIA
      state.sel = { type: 'key', idx: Math.min(sel.idx + 1, state.def.layouts.keys.length - 1) };
    } else {
      await state.kb.setEncoder(state.layer, sel.id, sel.dir === 1, code);
      state.encoders[state.layer][sel.id][sel.dir] = code;
    }
    status(`Назначено: ${state.kc.describe(code).title}`);
    renderKeyboard();
  } catch (e) {
    status(`Не удалось назначить: ${e.message}`, true);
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
  let keys;
  if (q) {
    keys = state.kc.categories.flatMap((c) => c.keys)
      .filter((k) => `${k.id} ${k.label} ${k.title}`.toLowerCase().includes(q));
  } else {
    keys = state.kc.categories[state.category].keys;
  }
  const el = $('palette');
  el.innerHTML = '';
  keys.forEach((k) => {
    const b = document.createElement('button');
    b.textContent = k.label || '∅';
    b.title = `${k.title} (${k.id}, ${hex(k.code)})`;
    b.onclick = () => assign(k.code);
    el.appendChild(b);
  });
}

function renderAdvanced() {
  const basic = state.kc.categories[0].keys.filter((k) => k.code > 1);
  $('advKey').innerHTML = basic.map((k) => `<option value="${k.code}">${esc(k.title)}</option>`).join('');
  $('advLayer').innerHTML = Array.from({ length: Math.min(state.layers, 16) }, (_, i) => `<option>${i}</option>`).join('');
  const update = () => {
    const t = $('advType').value;
    $('advMods').classList.toggle('hidden', t === 'lt' || t === 'hex');
    $('advLayerWrap').classList.toggle('hidden', t !== 'lt');
    $('advKeyWrap').classList.toggle('hidden', t === 'hex');
    $('advHexWrap').classList.toggle('hidden', t !== 'hex');
  };
  $('advType').onchange = update;
  update();
}

function applyAdvanced() {
  const t = $('advType').value;
  const kc = Number($('advKey').value);
  const mods = [...$('advMods').querySelectorAll('input[value]')].filter((c) => c.checked).reduce((a, c) => a | Number(c.value), 0);
  const right = $('advRight').checked;
  let code;
  if (t === 'hex') {
    code = parseInt($('advHex').value.trim(), 16);
    if (Number.isNaN(code) || code < 0 || code > 0xffff) return status('Неверный код. Пример: 0x0004', true);
  } else if (t === 'lt') {
    code = state.kc.layerTap(Number($('advLayer').value), kc);
  } else {
    if (!mods) return status('Отметьте хотя бы один модификатор', true);
    code = t === 'mt' ? state.kc.modTap(mods, right, kc) : state.kc.withMods(mods, right, kc);
  }
  assign(code);
}

// ---------- Меню (подсветка и прочие параметры из JSON) ----------
function menuControls(def) {
  const out = [];
  const walk = (node, path) => {
    if (!node) return;
    if (Array.isArray(node)) return node.forEach((n) => walk(n, path));
    if (node.type && Array.isArray(node.content) && typeof node.content[0] === 'string') {
      out.push({ ...node, path });
    } else if (node.content) {
      walk(node.content, node.label ? [...path, node.label] : path);
    }
  };
  walk(def.menus || [], []);
  return out;
}

function valueLen(ctrl) {
  if (ctrl.type === 'color') return 2;
  if (ctrl.type === 'range' && ctrl.options && ctrl.options[1] > 255) return 2;
  return 1;
}

async function loadMenus() {
  const ctrls = menuControls(state.def);
  state.menuValues = {};
  for (const c of ctrls) {
    const [id, ch, vid] = c.content;
    try {
      const v = await state.kb.getCustomValue(ch, vid, valueLen(c));
      state.menuValues[id] = valueLen(c) === 2 && c.type === 'range' ? (v[0] << 8) | v[1] : (c.type === 'color' ? v : v[0]);
    } catch { state.menuValues[id] = undefined; }
  }
  renderMenus();
}

const saveTimers = {};
function scheduleSave(channel) {
  clearTimeout(saveTimers[channel]);
  saveTimers[channel] = setTimeout(() => state.kb && state.kb.saveCustom(channel).catch(() => {}), 600);
}

function hsvToCss(h, s) {
  return `hsl(${Math.round(h / 255 * 360)}, ${Math.round(s / 255 * 100)}%, ${Math.round(100 - s / 255 * 50)}%)`;
}

function renderMenus() {
  const ctrls = menuControls(state.def);
  const el = $('menus');
  el.innerHTML = '';
  if (!ctrls.length) { el.innerHTML = '<div class="card muted">Для этой модели нет настраиваемых параметров подсветки.</div>'; return; }
  const card = document.createElement('div');
  card.className = 'card';
  card.innerHTML = '<h3>Подсветка</h3>';
  const vars = {};
  for (const [k, v] of Object.entries(state.menuValues)) vars[k] = Array.isArray(v) ? v[0] : v;

  ctrls.forEach((c) => {
    if (c.showIf && !evalShowIf(c.showIf, vars)) return;
    const [id, ch, vid] = c.content;
    const val = state.menuValues[id];
    const row = document.createElement('div');
    row.className = 'menu-item';
    const label = { Brightness: 'Яркость', Effect: 'Эффект', 'Effect Speed': 'Скорость эффекта', Color: 'Цвет' }[c.label] || c.label;
    row.innerHTML = `<div>${esc(label)}</div><div class="ctl"></div>`;
    const ctl = row.querySelector('.ctl');
    const write = async (bytes, newVal) => {
      state.menuValues[id] = newVal;
      try { await state.kb.setCustomValue(ch, vid, bytes); scheduleSave(ch); } catch (e) { status(e.message, true); }
    };
    if (val === undefined) {
      ctl.innerHTML = '<span class="muted">не поддерживается</span>';
    } else if (c.type === 'range') {
      const [min, max] = c.options || [0, 255];
      ctl.innerHTML = `<input type="range" min="${min}" max="${max}" value="${val}"><span class="val">${val}</span>`;
      const r = ctl.querySelector('input');
      r.oninput = () => { ctl.querySelector('.val').textContent = r.value; };
      r.onchange = () => {
        const v = Number(r.value);
        write(max > 255 ? [v >> 8, v & 0xff] : [v], v);
      };
    } else if (c.type === 'dropdown') {
      const opts = (c.options || []).map((o, i) => (Array.isArray(o) ? o : [o, i]));
      ctl.innerHTML = `<select>${opts.map(([n, v]) => `<option value="${v}" ${v === val ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`;
      ctl.querySelector('select').onchange = async (e) => {
        const v = Number(e.target.value);
        await write([v], v);
        renderMenus();
      };
    } else if (c.type === 'toggle') {
      ctl.innerHTML = `<input type="checkbox" ${val ? 'checked' : ''}>`;
      ctl.querySelector('input').onchange = (e) => write([e.target.checked ? 1 : 0], e.target.checked ? 1 : 0);
    } else if (c.type === 'color') {
      const [h, s] = val;
      ctl.innerHTML = `<span class="swatch" style="background:${hsvToCss(h, s)}"></span>
        <label class="muted"> Оттенок <input type="range" min="0" max="255" value="${h}" data-k="h"></label>
        <label class="muted"> Насыщенность <input type="range" min="0" max="255" value="${s}" data-k="s"></label>`;
      const [hr, sr] = ctl.querySelectorAll('input');
      const upd = () => { ctl.querySelector('.swatch').style.background = hsvToCss(Number(hr.value), Number(sr.value)); };
      hr.oninput = upd; sr.oninput = upd;
      const commit = () => write([Number(hr.value), Number(sr.value)], [Number(hr.value), Number(sr.value)]);
      hr.onchange = commit; sr.onchange = commit;
    }
    card.appendChild(row);
  });
  el.appendChild(card);
}

// ---------- Макросы ----------
async function loadMacros() {
  const kb = state.kb;
  try {
    state.macroCount = await kb.getMacroCount();
    state.macroSize = await kb.getMacroBufferSize();
    const buf = await kb.readMacroBuffer(state.macroSize);
    state.macroTexts = decodeMacros(buf, state.macroCount, state.kc);
  } catch (e) {
    state.macroCount = 0;
    $('macroList').innerHTML = `<p class="muted">Макросы не поддерживаются: ${esc(e.message)}</p>`;
    $('macroSave').disabled = true;
    return;
  }
  $('macroSave').disabled = false;
  const el = $('macroList');
  el.innerHTML = '';
  state.macroTexts.forEach((t, i) => {
    const row = document.createElement('div');
    row.className = 'macro';
    row.innerHTML = `<b>M${i}</b><input value="${esc(t)}" data-i="${i}" spellcheck="false">`;
    row.querySelector('input').oninput = (e) => { state.macroTexts[i] = e.target.value; updateMacroSpace(); };
    el.appendChild(row);
  });
  updateMacroSpace();
}

function updateMacroSpace() {
  try {
    const bytes = encodeMacros(state.macroTexts, state.kc);
    $('macroSpace').textContent = `Занято ${bytes.length} из ${state.macroSize} байт`;
    $('macroSpace').style.color = bytes.length > state.macroSize ? '#ff8a8d' : '';
  } catch (e) {
    $('macroSpace').textContent = e.message;
    $('macroSpace').style.color = '#ff8a8d';
  }
}

async function saveMacros() {
  try {
    const bytes = encodeMacros(state.macroTexts, state.kc);
    if (bytes.length > state.macroSize) throw new Error('Макросы не помещаются в память клавиатуры');
    const full = new Uint8Array(state.macroSize);
    full.set(bytes);
    const prog = progressModal('Запись макросов…');
    try { await state.kb.writeMacroBuffer(full); } finally { prog.close(); }
    status('Макросы записаны');
  } catch (e) {
    status(`Ошибка: ${e.message}`, true);
  }
}

// ---------- Настройки Keychron ----------
async function loadSettings() {
  await loadPoll();
  await loadSleepAndDebounce();
}

async function loadPoll() {
  const kb = state.kb;
  try {
    const p = await kb.getPollRate();
    const fill = (sel, list, cur) => {
      sel.innerHTML = (list.length ? list : POLL_RATES).map((hz) => `<option value="${hz}" ${hz === cur ? 'selected' : ''}>${hz} Гц</option>`).join('');
    };
    fill($('pollUsb'), p.usbSupported, p.usb);
    $('pollWlWrap').classList.toggle('hidden', !p.v2 || !p.wirelessSupported.length);
    if (p.v2) fill($('pollWl'), p.wirelessSupported, p.wireless);
    $('pollCard').classList.remove('hidden');
  } catch { $('pollCard').classList.add('hidden'); }
}

async function loadSleepAndDebounce() {
  const kb = state.kb;
  // Сон
  try {
    const s = await kb.getSleep();
    $('sleepBacklight').value = s.backlight;
    $('sleepSleep').value = s.sleep;
    state.magnetScan = s.magnetScan;
    $('sleepCard').classList.remove('hidden');
  } catch { $('sleepCard').classList.add('hidden'); }
  // Антидребезг
  try {
    const d = await kb.getDebounce();
    state.debounce = d;
    const row = $('debounceRow');
    if (d.type === 'qmk') {
      const algos = ['Symmetric (defer global)', 'Symmetric (defer per key)', 'Eager per row', 'Eager per key', 'Asymmetric (eager-defer per key)', 'None'];
      row.innerHTML = `<label>Алгоритм <select id="dbAlgo">${algos.map((a, i) => `<option value="${i}" ${i === d.algorithm ? 'selected' : ''}>${a}</option>`).join('')}</select></label>
        <label>Время, мс <input type="number" id="dbTime" min="0" max="50" value="${d.time}"></label>
        <button id="dbApply" class="primary">Применить</button>`;
    } else {
      row.innerHTML = `<label>Нажатие, мс <input type="number" id="dbPress" min="0" max="50" value="${d.press}"></label>
        <label>Отпускание, мс <input type="number" id="dbRelease" min="0" max="50" value="${d.release}"></label>
        <button id="dbApply" class="primary">Применить</button>`;
    }
    $('dbApply').onclick = async () => {
      const cfg = d.type === 'qmk'
        ? { type: 'qmk', algorithm: Number($('dbAlgo').value), time: Number($('dbTime').value) }
        : { type: 'telink', press: Number($('dbPress').value), release: Number($('dbRelease').value) };
      await kb.setDebounce(cfg);
      status('Антидребезг сохранён');
    };
    $('debounceCard').classList.remove('hidden');
  } catch { $('debounceCard').classList.add('hidden'); }
}

// ---------- Резервная копия ----------
function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportBackup() {
  const data = {
    app: 'keychron-configurator', version: 1, name: state.def.name, vendorProductId: state.def.vendorProductId,
    protocol: state.protocol, keymap: state.keymap, encoders: state.encoders, macros: state.macroTexts,
  };
  download(`${state.def.name.replace(/[^\w-]+/g, '_')}_backup.json`, JSON.stringify(data, null, 1));
}

async function importBackup(file) {
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== 'keychron-configurator' || !Array.isArray(data.keymap)) throw new Error('Это не файл резервной копии');
    if (data.vendorProductId !== state.def.vendorProductId) {
      const ok = await modal('<p>Копия сделана для другой модели. Всё равно загрузить?</p>',
        [{ text: 'Отмена', value: false }, { text: 'Загрузить', value: true, danger: true }]);
      if (!ok) return;
    }
    const { rows, cols } = state.def.matrix;
    const prog = progressModal('Запись раскладки…');
    let done = 0;
    const total = Math.min(data.keymap.length, state.layers) * rows * cols;
    try {
      for (let l = 0; l < Math.min(data.keymap.length, state.layers); l++) {
        for (let i = 0; i < rows * cols; i++) {
          const code = data.keymap[l][i];
          if (code !== undefined && code !== state.keymap[l][i]) {
            await state.kb.setKeycode(l, Math.floor(i / cols), i % cols, code);
            state.keymap[l][i] = code;
          }
          prog.set(++done / total);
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
    if (Array.isArray(data.macros) && state.macroCount) {
      state.macroTexts = Array.from({ length: state.macroCount }, (_, i) => data.macros[i] || '');
      await saveMacros();
      await loadMacros();
    }
    renderKeyboard();
    status('Резервная копия загружена в клавиатуру');
  } catch (e) {
    status(`Ошибка: ${e.message}`, true);
  }
}

// ---------- Обновления ----------
function setupUpdates() {
  if (!api) return;
  api.version().then((v) => { $('appVersion').textContent = `v${v}`; });
  api.onUpdateStatus((s) => {
    const banner = $('updateBanner');
    const text = $('updateText');
    $('updateInstallBtn').classList.add('hidden');
    switch (s.state) {
      case 'checking': status('Проверка обновлений…'); break;
      case 'none': status('Установлена последняя версия'); break;
      case 'dev': status('Режим разработки: автообновление отключено'); break;
      case 'available': banner.classList.remove('hidden'); text.textContent = `Найдена версия ${s.version}, загружается…`; break;
      case 'downloading': banner.classList.remove('hidden'); text.textContent = `Загрузка обновления: ${s.percent}%`; break;
      case 'ready':
        banner.classList.remove('hidden');
        text.textContent = `Обновление ${s.version} готово. Оно установится при закрытии программы или сейчас:`;
        $('updateInstallBtn').classList.remove('hidden');
        break;
      case 'error': status(`Обновление не удалось: ${s.message}`, true); break;
      default: break;
    }
  });
  $('updateInstallBtn').onclick = () => api.installUpdate();
  $('checkUpdates').onclick = () => api.checkUpdates();

  api.onPickDevice(async (devices, respond) => {
    const opts = devices.map((d) => `<option value="${esc(d.deviceId)}">${esc(d.name)} (PID 0x${d.productId.toString(16)})</option>`).join('');
    const box = $('modalBox');
    box.innerHTML = `<h3>Выберите устройство</h3><select id="pickSel" style="width:100%">${opts}</select>
      <div class="row"><button id="pickCancel">Отмена</button><button id="pickOk" class="primary">Подключить</button></div>`;
    $('modal').classList.remove('hidden');
    $('pickCancel').onclick = () => { $('modal').classList.add('hidden'); respond(''); };
    $('pickOk').onclick = () => { const v = $('pickSel').value; $('modal').classList.add('hidden'); respond(v); };
  });
}

// ---------- Привязка событий ----------
function bind() {
  document.querySelectorAll('#tabs button').forEach((b) => { b.onclick = () => showTab(b.dataset.tab); });
  $('tabs').classList.add('disabled');
  $('connectBtn').onclick = async () => {
    try {
      const devs = await requestKeyboard();
      if (!devs.length) return status('Клавиатура не выбрана или не найдена. Проверьте кабель и режим USB.', true);
      await connect(devs[0]);
    } catch (e) { status(`Ошибка: ${e.message}`, true); }
  };
  $('disconnectBtn').onclick = () => disconnect();
  $('keySearch').oninput = renderPalette;
  $('advApply').onclick = applyAdvanced;
  $('macroSave').onclick = saveMacros;
  $('exportBtn').onclick = exportBackup;
  $('importBtn').onclick = () => $('importFile').click();
  $('importFile').onchange = (e) => { if (e.target.files[0]) importBackup(e.target.files[0]); e.target.value = ''; };

  $('pollApply').onclick = async () => {
    try {
      const wl = $('pollWlWrap').classList.contains('hidden') ? undefined : Number($('pollWl').value);
      await state.kb.setPollRate(Number($('pollUsb').value), wl);
      await loadPoll();
      status('Частота опроса изменена');
    } catch (e) { status(`Ошибка: ${e.message}`, true); }
  };
  $('sleepApply').onclick = async () => {
    const backlight = Number($('sleepBacklight').value) || 0;
    const sleep = Number($('sleepSleep').value) || 0;
    if (sleep && backlight > sleep) return status('Время сна должно быть не меньше времени отключения подсветки', true);
    try {
      await state.kb.setSleep({ backlight, sleep, magnetScan: state.magnetScan || 0 });
      status('Настройки энергосбережения сохранены');
    } catch (e) { status(`Ошибка: ${e.message}`, true); }
  };
  $('factoryReset').onclick = async () => {
    const ok = await modal('<p>Сбросить раскладку, макросы и подсветку к заводским? Отменить это нельзя.</p>',
      [{ text: 'Отмена', value: false }, { text: 'Сбросить', value: true, danger: true }]);
    if (!ok) return;
    await state.kb.resetToFactory();
    status('Сброс выполнен. Переподключите клавиатуру.');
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
      if (!validDefinition(def)) throw new Error('Файл не похож на описание клавиатуры (нет matrix/layouts.keys)');
      if (state.kb && def.vendorProductId !== state.kb.vendorProductId) def.vendorProductId = state.kb.vendorProductId;
      saveUserDefinition(def);
      if (state.kb) await loadWithDefinition(def);
    } catch (err) { status(`Ошибка: ${err.message}`, true); }
  };
  $('defNetBtn').onclick = async () => {
    if (!state.kb) return;
    try {
      status('Загрузка описания…');
      const url = `https://launcher.keychron.com/static/device/${state.kb.vendorProductId}/json/v3.json`;
      const r = await fetch(url);
      if (!r.ok) throw new Error(`сервер ответил ${r.status}`);
      const def = await r.json();
      if (!validDefinition(def)) throw new Error('получен некорректный файл');
      saveUserDefinition(def);
      await loadWithDefinition(def);
    } catch (err) { status(`Не удалось скачать описание: ${err.message}`, true); }
  };

  if (navigator.hid) {
    navigator.hid.addEventListener('disconnect', (e) => {
      if (state.kb && e.device === state.kb.device) { disconnect(); status('Клавиатура отключена', true); }
    });
    navigator.hid.addEventListener('connect', () => { if (!state.kb) autoConnect(); });
  } else {
    status('WebHID недоступен в этом окружении', true);
  }
}

bind();
setupUpdates();
autoConnect();

// Для отладки из DevTools
window.__state = state;
