// Макрос как список понятных шагов и его упаковка в буфер VIA.
// Шаг: { t: 'combo', mods: [kc...], key: kc } | { t: 'text', text } | { t: 'delay', ms }
//      | { t: 'down', key } | { t: 'up', key }
'use strict';

const PREFIX = 1, TAP = 1, DOWN = 2, UP = 3, DELAY = 4;
export const MOD_KEYS = [0xe0, 0xe1, 0xe2, 0xe3, 0xe4, 0xe5, 0xe6, 0xe7];
const isMod = (k) => k >= 0xe0 && k <= 0xe7;

// ---------- Кириллица: печать через переключение раскладки ----------
const RU = 'ёйцукенгшщзхъфывапролджэячсмитьбю';
const RU_KEYS = [0x35, 0x14, 0x1a, 0x08, 0x15, 0x17, 0x1c, 0x18, 0x0c, 0x12, 0x13, 0x2f, 0x30,
  0x04, 0x16, 0x07, 0x09, 0x0a, 0x0b, 0x0d, 0x0e, 0x0f, 0x33, 0x34, 0x1d, 0x1b, 0x06, 0x19, 0x05, 0x11, 0x10, 0x36, 0x37];
const UK_EXTRA = { 'і': 0x16, 'ї': 0x30, 'є': 0x34, 'ґ': 'ralt-u' };
const CYR_SWITCH = {
  winspace: [PREFIX, DOWN, 0xe3, PREFIX, TAP, 0x2c, PREFIX, UP, 0xe3],
  altshift: [PREFIX, DOWN, 0xe2, PREFIX, TAP, 0xe1, PREFIX, UP, 0xe2],
  ctrlshift: [PREFIX, DOWN, 0xe0, PREFIX, TAP, 0xe1, PREFIX, UP, 0xe0],
};
export const CYR_SWITCH_NAMES = { winspace: 'Win+Space', altshift: 'Alt+Shift', ctrlshift: 'Ctrl+Shift' };
const delayBytes = (ms) => [PREFIX, DELAY, ...String(ms).split('').map((c) => c.charCodeAt(0)), 0x7c];

// HID-код буквы в русской или украинской раскладке: [код, shift] или null
function cyrKey(ch, layout) {
  const lower = ch.toLowerCase();
  const shift = lower !== ch;
  if (layout === 'uk') {
    if (UK_EXTRA[lower]) return [UK_EXTRA[lower], shift];
    if ('ыъэё'.includes(lower)) return null;
  }
  const i = RU.indexOf(lower);
  return i >= 0 ? [RU_KEYS[i], shift] : null;
}
export const isCyr = (ch) => /[\u0400-\u04ff]/.test(ch);
export function textProblems(text, layout = 'ru') {
  return [...text].filter((ch) => !(ch.charCodeAt(0) >= 0x20 && ch.charCodeAt(0) <= 0x7e) && !(isCyr(ch) && cyrKey(ch, layout)));
}

function encodeText(text, opts, out) {
  let cyrOn = false;
  const sw = CYR_SWITCH[opts.cyrSwitch || 'winspace'];
  const toggle = () => { out.push(...sw, ...delayBytes(60)); cyrOn = !cyrOn; };
  for (const ch of text) {
    const c = ch.charCodeAt(0);
    if (isCyr(ch)) {
      const k = cyrKey(ch, opts.cyrLayout || 'ru');
      if (!k) continue;
      if (!cyrOn) toggle();
      const [key, shift] = k;
      if (key === 'ralt-u') { out.push(PREFIX, DOWN, 0xe6, PREFIX, TAP, 0x18, PREFIX, UP, 0xe6); continue; }
      if (shift) out.push(PREFIX, DOWN, 0xe1, PREFIX, TAP, key, PREFIX, UP, 0xe1);
      else out.push(PREFIX, TAP, key);
    } else if (c >= 0x20 && c <= 0x7e) {
      // пробел и цифры печатаются в любой раскладке, остальное — в английской
      if (cyrOn && !/[ 0-9]/.test(ch)) toggle();
      out.push(c);
    }
  }
  if (cyrOn) toggle();
}

export function encodeSteps(steps, opts = {}) {
  const out = [];
  for (const s of steps) {
    if (s.t === 'text') {
      encodeText(s.text || '', opts, out);
    } else if (s.t === 'delay') {
      const ms = Math.max(0, Math.min(99999, Math.round(Number(s.ms) || 0)));
      out.push(PREFIX, DELAY, ...String(ms).split('').map((c) => c.charCodeAt(0)), 0x7c);
    } else if (s.t === 'down' || s.t === 'up') {
      if (s.key) out.push(PREFIX, s.t === 'down' ? DOWN : UP, s.key & 0xff);
    } else if (s.t === 'combo') {
      const mods = (s.mods || []).filter(isMod);
      if (!s.key && !mods.length) continue;
      if (!mods.length) { out.push(PREFIX, TAP, s.key & 0xff); continue; }
      mods.forEach((m) => out.push(PREFIX, DOWN, m));
      if (s.key) out.push(PREFIX, TAP, s.key & 0xff);
      [...mods].reverse().forEach((m) => out.push(PREFIX, UP, m));
    }
  }
  return out;
}

export function encodeAll(macros, opts = {}) {
  const out = [];
  macros.forEach((steps) => { out.push(...encodeSteps(steps || [], opts), 0); });
  return Uint8Array.from(out);
}

// Байты каждого макроса отдельно (для сравнения с сохранёнными исходными шагами)
export function splitMacros(buf, count) {
  const res = [];
  let start = 0;
  for (let i = 0; i < buf.length && res.length < count; i++) {
    if (buf[i] === 0) { res.push(buf.slice(start, i)); start = i + 1; }
    else if (buf[i] === PREFIX && buf[i + 1] === DELAY) {
      let j = i + 2;
      while (j < buf.length && buf[j] !== 0x7c && buf[j] !== 0) j++;
      i = j;
    } else if (buf[i] === PREFIX && buf[i + 1] >= 1 && buf[i + 1] <= 3) i += 2;
    else if (buf[i] === PREFIX && buf[i + 1] >= 5 && buf[i + 1] <= 7) i += 3;
  }
  while (res.length < count) res.push(new Uint8Array(0));
  return res;
}
export const toHex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

function rawOps(bytes) {
  const ops = [];
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    if (b === PREFIX && i + 1 < bytes.length) {
      const type = bytes[i + 1];
      if (type === DELAY) {
        let j = i + 2, digits = '';
        while (j < bytes.length && bytes[j] !== 0x7c && bytes[j] !== 0) digits += String.fromCharCode(bytes[j++]);
        ops.push({ op: 'delay', ms: Number(digits) || 0 });
        i = j + 1;
        continue;
      }
      if (type >= TAP && type <= UP) {
        ops.push({ op: ['', 'tap', 'down', 'up'][type], key: bytes[i + 2] });
        i += 3;
        continue;
      }
      if (type >= 5 && type <= 7) {
        ops.push({ op: ['tap', 'down', 'up'][type - 5], key: bytes[i + 2] | (bytes[i + 3] << 8) });
        i += 4;
        continue;
      }
    }
    ops.push({ op: 'char', ch: String.fromCharCode(b) });
    i++;
  }
  return ops;
}

// Байты одного макроса -> шаги, с распознаванием сочетаний
export function decodeSteps(bytes) {
  const ops = rawOps(bytes);
  const steps = [];
  let i = 0;
  while (i < ops.length) {
    const o = ops[i];
    if (o.op === 'char') {
      const last = steps[steps.length - 1];
      if (last && last.t === 'text') last.text += o.ch; else steps.push({ t: 'text', text: o.ch });
      i++;
      continue;
    }
    if (o.op === 'delay') { steps.push({ t: 'delay', ms: o.ms }); i++; continue; }
    if (o.op === 'tap') { steps.push({ t: 'combo', mods: [], key: o.key }); i++; continue; }
    if (o.op === 'down' && isMod(o.key)) {
      // модификаторы вниз, [tap], модификаторы вверх в обратном порядке
      let j = i;
      const mods = [];
      while (j < ops.length && ops[j].op === 'down' && isMod(ops[j].key)) mods.push(ops[j++].key);
      let key = 0;
      if (j < ops.length && ops[j].op === 'tap') key = ops[j++].key;
      else if (j + 1 < ops.length && ops[j].op === 'down' && ops[j + 1].op === 'up' && ops[j].key === ops[j + 1].key) {
        key = ops[j].key; j += 2;
      }
      const ups = [];
      let k = j;
      while (k < ops.length && ops[k].op === 'up' && ups.length < mods.length) ups.push(ops[k++].key);
      if (ups.length === mods.length && ups.join() === [...mods].reverse().join()) {
        steps.push({ t: 'combo', mods, key });
        i = k;
        continue;
      }
    }
    if (o.op === 'down' && i + 1 < ops.length && ops[i + 1].op === 'up' && ops[i + 1].key === o.key) {
      steps.push({ t: 'combo', mods: [], key: o.key });
      i += 2;
      continue;
    }
    steps.push({ t: o.op, key: o.key });
    i++;
  }
  return steps;
}

export function decodeAll(buf, count) {
  const res = [];
  let start = 0;
  for (let i = 0; i < buf.length && res.length < count; i++) {
    if (buf[i] === 0) { res.push(decodeSteps(buf.slice(start, i))); start = i + 1; }
    else if (buf[i] === PREFIX && buf[i + 1] === DELAY) {
      // цифры паузы не содержат 0x00, но пропустим их, чтобы не спутать
      let j = i + 2;
      while (j < buf.length && buf[j] !== 0x7c && buf[j] !== 0) j++;
      i = j;
    } else if (buf[i] === PREFIX && buf[i + 1] >= 1 && buf[i + 1] <= 3) i += 2;
    else if (buf[i] === PREFIX && buf[i + 1] >= 5 && buf[i + 1] <= 7) i += 3;
  }
  while (res.length < count) res.push([]);
  return res;
}

// ---------- Запись с клавиатуры: KeyboardEvent.code -> HID ----------
const CODE_MAP = {
  Enter: 0x28, Escape: 0x29, Backspace: 0x2a, Tab: 0x2b, Space: 0x2c, Minus: 0x2d, Equal: 0x2e,
  BracketLeft: 0x2f, BracketRight: 0x30, Backslash: 0x31, Semicolon: 0x33, Quote: 0x34, Backquote: 0x35,
  Comma: 0x36, Period: 0x37, Slash: 0x38, CapsLock: 0x39, PrintScreen: 0x46, ScrollLock: 0x47, Pause: 0x48,
  Insert: 0x49, Home: 0x4a, PageUp: 0x4b, Delete: 0x4c, End: 0x4d, PageDown: 0x4e,
  ArrowRight: 0x4f, ArrowLeft: 0x50, ArrowDown: 0x51, ArrowUp: 0x52, NumLock: 0x53,
  NumpadDivide: 0x54, NumpadMultiply: 0x55, NumpadSubtract: 0x56, NumpadAdd: 0x57, NumpadEnter: 0x58,
  NumpadDecimal: 0x63, IntlBackslash: 0x64, ContextMenu: 0x65, NumpadEqual: 0x67,
  ControlLeft: 0xe0, ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3, OSLeft: 0xe3,
  ControlRight: 0xe4, ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7, OSRight: 0xe7,
};
for (let i = 0; i < 26; i++) CODE_MAP['Key' + String.fromCharCode(65 + i)] = 0x04 + i;
for (let i = 1; i <= 9; i++) { CODE_MAP['Digit' + i] = 0x1d + i; CODE_MAP['Numpad' + i] = 0x58 + i; }
CODE_MAP.Digit0 = 0x27; CODE_MAP.Numpad0 = 0x62;
for (let i = 1; i <= 12; i++) CODE_MAP['F' + i] = 0x39 + i;
for (let i = 13; i <= 24; i++) CODE_MAP['F' + i] = 0x68 + i - 13;

export function hidFromEvent(e) { return CODE_MAP[e.code] || 0; }

// Печатаемые символы для HID-кода (раскладка US), чтобы склеивать запись в «Текст»
const US = {};
for (let i = 0; i < 26; i++) US[0x04 + i] = [String.fromCharCode(97 + i), String.fromCharCode(65 + i)];
'1234567890'.split('').forEach((c, i) => { US[0x1e + i] = [c, '!@#$%^&*()'[i]]; });
Object.assign(US, {
  0x2c: [' ', ' '], 0x2d: ['-', '_'], 0x2e: ['=', '+'], 0x2f: ['[', '{'], 0x30: [']', '}'], 0x31: ['\\', '|'],
  0x33: [';', ':'], 0x34: ["'", '"'], 0x35: ['`', '~'], 0x36: [',', '<'], 0x37: ['.', '>'], 0x38: ['/', '?'],
});
export function charFor(key, shift) { const p = US[key]; return p ? p[shift ? 1 : 0] : null; }

// Записывающее устройство: копит нажатия и превращает их в шаги
export class Recorder {
  constructor({ delays = false } = {}) {
    this.delays = delays;
    this.steps = [];
    this.held = new Set();
    this.last = 0;
  }

  pushDelay() {
    const now = performance.now();
    if (this.delays && this.last && now - this.last > 40) this.steps.push({ t: 'delay', ms: Math.round((now - this.last) / 10) * 10 });
    this.last = now;
  }

  keydown(e) {
    const key = hidFromEvent(e);
    if (!key || e.repeat) return;
    if (isMod(key)) { this.held.add(key); return; }
    this.pushDelay();
    const mods = [...this.held];
    const onlyShift = mods.length && mods.every((m) => m === 0xe1 || m === 0xe5);
    const ch = (!mods.length || onlyShift) ? charFor(key, onlyShift) : null;
    const last = this.steps[this.steps.length - 1];
    if (ch !== null) {
      if (last && last.t === 'text') last.text += ch; else this.steps.push({ t: 'text', text: ch });
    } else {
      this.steps.push({ t: 'combo', mods, key });
    }
  }

  keyup(e) {
    const key = hidFromEvent(e);
    if (!isMod(key) || !this.held.has(key)) return;
    // одиночное нажатие модификатора (например, Win) — тоже шаг
    const last = this.steps[this.steps.length - 1];
    const used = last && last.t === 'combo' && last.mods.includes(key);
    if (!used && this.held.size === 1) { this.pushDelay(); this.steps.push({ t: 'combo', mods: [], key }); }
    this.held.delete(key);
  }
}

// Готовые шаблоны (ключ перевода + шаги)
const C = 0xe0, S = 0xe1, A = 0xe2, G = 0xe3;
const K = (ch) => 0x04 + ch.charCodeAt(0) - 97;
export const TEMPLATES = [
  ['tpl.copy', [{ t: 'combo', mods: [C], key: K('c') }]],
  ['tpl.paste', [{ t: 'combo', mods: [C], key: K('v') }]],
  ['tpl.undo', [{ t: 'combo', mods: [C], key: K('z') }]],
  ['tpl.selectAll', [{ t: 'combo', mods: [C], key: K('a') }]],
  ['tpl.screenshot', [{ t: 'combo', mods: [G, S], key: K('s') }]],
  ['tpl.taskmgr', [{ t: 'combo', mods: [C, S], key: 0x29 }]],
  ['tpl.desktop', [{ t: 'combo', mods: [G], key: K('d') }]],
  ['tpl.lock', [{ t: 'combo', mods: [G], key: K('l') }]],
  ['tpl.newTab', [{ t: 'combo', mods: [C], key: K('t') }]],
  ['tpl.reopenTab', [{ t: 'combo', mods: [C, S], key: K('t') }]],
  ['tpl.emoji', [{ t: 'combo', mods: [G], key: 0x37 }]],
  ['tpl.signature', [{ t: 'text', text: 'Best regards,' }, { t: 'combo', mods: [S], key: 0x28 }]],
];

// Клавиша (HID), на которой печатается символ: латиница — по US, кириллица — по ЙЦУКЕН
const CYR_PUNCT = { '.': 0x38, ',': 0x38, '!': 0x1e, '"': 0x1f, '№': 0x20, ';': 0x21, '%': 0x22, ':': 0x23, '?': 0x24, '*': 0x25, '(': 0x26, ')': 0x27, "'": 0x35 };
export function hidForChar(ch, cyrLayout = false) {
  if (ch === ' ') return 0x2c;
  if (cyrLayout && CYR_PUNCT[ch]) return CYR_PUNCT[ch];
  if (isCyr(ch)) {
    const k = cyrKey(ch, 'uk') || cyrKey(ch, 'ru');
    return k && typeof k[0] === 'number' ? k[0] : null;
  }
  for (const [key, pair] of Object.entries(US)) if (pair[0] === ch || pair[1] === ch) return Number(key);
  return null;
}
