// Коды клавиш QMK/VIA. Протокол VIA < 12 использует старую нумерацию QMK, >= 12 — новую.
'use strict';
import { t, has, keychronName } from './i18n.js';

// Базовые HID-коды (одинаковые в обеих версиях). [код, id, подпись на клавише, описание]
const BASIC = [
  [0x00, 'KC_NO', '', 'Нет действия'],
  [0x01, 'KC_TRNS', '▽', 'Прозрачная (берётся с нижнего слоя)'],
];
'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').forEach((c, i) => BASIC.push([0x04 + i, 'KC_' + c, c, c]));
'1234567890'.split('').forEach((c, i) => BASIC.push([0x1e + i, 'KC_' + c, c, c]));
BASIC.push(
  [0x28, 'KC_ENT', 'Enter', 'Enter'], [0x29, 'KC_ESC', 'Esc', 'Escape'], [0x2a, 'KC_BSPC', 'Bksp', 'Backspace'],
  [0x2b, 'KC_TAB', 'Tab', 'Tab'], [0x2c, 'KC_SPC', 'Space', 'Пробел'], [0x2d, 'KC_MINS', '-', '- _'],
  [0x2e, 'KC_EQL', '=', '= +'], [0x2f, 'KC_LBRC', '[', '[ {'], [0x30, 'KC_RBRC', ']', '] }'],
  [0x31, 'KC_BSLS', '\\', '\\ |'], [0x32, 'KC_NUHS', '#', 'Non-US # ~'], [0x33, 'KC_SCLN', ';', '; :'],
  [0x34, 'KC_QUOT', "'", '\' "'], [0x35, 'KC_GRV', '`', '` ~'], [0x36, 'KC_COMM', ',', ', <'],
  [0x37, 'KC_DOT', '.', '. >'], [0x38, 'KC_SLSH', '/', '/ ?'], [0x39, 'KC_CAPS', 'Caps', 'Caps Lock'],
);
for (let i = 1; i <= 12; i++) BASIC.push([0x39 + i, 'KC_F' + i, 'F' + i, 'F' + i]);
BASIC.push(
  [0x46, 'KC_PSCR', 'PrtSc', 'Print Screen'], [0x47, 'KC_SCRL', 'ScrLk', 'Scroll Lock'], [0x48, 'KC_PAUS', 'Pause', 'Pause'],
  [0x49, 'KC_INS', 'Ins', 'Insert'], [0x4a, 'KC_HOME', 'Home', 'Home'], [0x4b, 'KC_PGUP', 'PgUp', 'Page Up'],
  [0x4c, 'KC_DEL', 'Del', 'Delete'], [0x4d, 'KC_END', 'End', 'End'], [0x4e, 'KC_PGDN', 'PgDn', 'Page Down'],
  [0x4f, 'KC_RGHT', '→', 'Вправо'], [0x50, 'KC_LEFT', '←', 'Влево'], [0x51, 'KC_DOWN', '↓', 'Вниз'], [0x52, 'KC_UP', '↑', 'Вверх'],
  [0x53, 'KC_NUM', 'Num', 'Num Lock'], [0x54, 'KC_PSLS', 'N/', 'Numpad /'], [0x55, 'KC_PAST', 'N*', 'Numpad *'],
  [0x56, 'KC_PMNS', 'N-', 'Numpad -'], [0x57, 'KC_PPLS', 'N+', 'Numpad +'], [0x58, 'KC_PENT', 'NEnt', 'Numpad Enter'],
);
'1234567890'.split('').forEach((c, i) => BASIC.push([0x59 + i, 'KC_P' + c, 'N' + c, 'Numpad ' + c]));
BASIC.push(
  [0x63, 'KC_PDOT', 'N.', 'Numpad .'], [0x64, 'KC_NUBS', '\\|', 'Non-US \\ |'], [0x65, 'KC_APP', 'Menu', 'Меню'],
  [0x67, 'KC_PEQL', 'N=', 'Numpad ='],
);
for (let i = 13; i <= 24; i++) BASIC.push([0x68 + i - 13, 'KC_F' + i, 'F' + i, 'F' + i]);
BASIC.push(
  [0x87, 'KC_INT1', 'Ro', 'Int1 (JIS \\)'], [0x88, 'KC_INT2', 'Kana', 'Int2 (Kana)'], [0x89, 'KC_INT3', '¥', 'Int3 (Yen)'],
  [0x8a, 'KC_INT4', 'Henk', 'Int4 (Henkan)'], [0x8b, 'KC_INT5', 'MHen', 'Int5 (Muhenkan)'],
  [0x90, 'KC_LNG1', 'Lng1', 'Lang1 (Han/Yeong)'], [0x91, 'KC_LNG2', 'Lng2', 'Lang2 (Hanja)'],
);
const MEDIA = [
  [0xa5, 'KC_PWR', 'Power', 'Питание'], [0xa6, 'KC_SLEP', 'Sleep', 'Сон'], [0xa7, 'KC_WAKE', 'Wake', 'Пробуждение'],
  [0xa8, 'KC_MUTE', 'Mute', 'Без звука'], [0xa9, 'KC_VOLU', 'Vol+', 'Громкость +'], [0xaa, 'KC_VOLD', 'Vol-', 'Громкость -'],
  [0xab, 'KC_MNXT', 'Next', 'Следующий трек'], [0xac, 'KC_MPRV', 'Prev', 'Предыдущий трек'], [0xad, 'KC_MSTP', 'Stop', 'Стоп'],
  [0xae, 'KC_MPLY', 'Play', 'Play/Pause'], [0xaf, 'KC_MSEL', 'Sel', 'Выбор медиа'], [0xb0, 'KC_EJCT', 'Eject', 'Извлечь'],
  [0xb1, 'KC_MAIL', 'Mail', 'Почта'], [0xb2, 'KC_CALC', 'Calc', 'Калькулятор'], [0xb3, 'KC_MYCM', 'MyPC', 'Мой компьютер'],
  [0xb4, 'KC_WSCH', 'Srch', 'Поиск в браузере'], [0xb5, 'KC_WHOM', 'Home', 'Домашняя страница'], [0xb6, 'KC_WBAK', 'Back', 'Назад'],
  [0xb7, 'KC_WFWD', 'Fwd', 'Вперёд'], [0xb8, 'KC_WSTP', 'WStop', 'Остановить загрузку'], [0xb9, 'KC_WREF', 'Refr', 'Обновить'],
  [0xba, 'KC_WFAV', 'Fav', 'Избранное'], [0xbb, 'KC_MFFD', 'FFwd', 'Перемотка вперёд'], [0xbc, 'KC_MRWD', 'Rwd', 'Перемотка назад'],
  [0xbd, 'KC_BRIU', 'Bri+', 'Яркость экрана +'], [0xbe, 'KC_BRID', 'Bri-', 'Яркость экрана -'],
];
const MODS = [
  [0xe0, 'KC_LCTL', 'LCtrl', 'Левый Ctrl'], [0xe1, 'KC_LSFT', 'LShift', 'Левый Shift'], [0xe2, 'KC_LALT', 'LAlt', 'Левый Alt'],
  [0xe3, 'KC_LGUI', 'LWin', 'Левый Win'], [0xe4, 'KC_RCTL', 'RCtrl', 'Правый Ctrl'], [0xe5, 'KC_RSFT', 'RShift', 'Правый Shift'],
  [0xe6, 'KC_RALT', 'RAlt', 'Правый Alt'], [0xe7, 'KC_RGUI', 'RWin', 'Правый Win'],
];

// Диапазоны, которые различаются между версиями
const RANGES = {
  old: {
    MOD_TAP: 0x6000, LAYER_TAP: 0x4000, TO: 0x5010, MO: 0x5100, DF: 0x5200, TG: 0x5300, OSL: 0x5400, OSM: 0x5500,
    TT: 0x5800, MACRO: 0x5f12, USER: 0x5f80,
    mouse: [0xf0, 0xf1, 0xf2, 0xf3, 0xf4, 0xf5, 0xf6, 0xf7, 0xf8, -1, -1, -1, 0xf9, 0xfa, 0xfb, 0xfc, 0xfd, 0xfe, 0xff],
    rgb: { RGB_TOG: 0x5cc2, RGB_MOD: 0x5cc3, RGB_RMOD: 0x5cc4, RGB_HUI: 0x5cc5, RGB_HUD: 0x5cc6, RGB_SAI: 0x5cc7,
      RGB_SAD: 0x5cc8, RGB_VAI: 0x5cc9, RGB_VAD: 0x5cca, RGB_SPI: 0x5ccb, RGB_SPD: 0x5ccc },
    special: { QK_BOOT: 0x5c00, NK_TOGG: 0x5c14, QK_GESC: 0x5c16 },
  },
  v12: {
    MOD_TAP: 0x2000, LAYER_TAP: 0x4000, TO: 0x5200, MO: 0x5220, DF: 0x5240, TG: 0x5260, OSL: 0x5280, OSM: 0x52a0,
    TT: 0x52c0, MACRO: 0x7700, USER: 0x7e00,
    mouse: [0xcd, 0xce, 0xcf, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7, 0xd8, 0xd9, 0xda, 0xdb, 0xdc, 0xdd, 0xde, 0xdf],
    rgb: { RGB_TOG: 0x7820, RGB_MOD: 0x7821, RGB_RMOD: 0x7822, RGB_HUI: 0x7823, RGB_HUD: 0x7824, RGB_SAI: 0x7825,
      RGB_SAD: 0x7826, RGB_VAI: 0x7827, RGB_VAD: 0x7828, RGB_SPI: 0x7829, RGB_SPD: 0x782a },
    special: { QK_BOOT: 0x7c00, NK_TOGG: 0x7013, QK_GESC: 0x7c16 },
  },
};
const MOUSE_NAMES = [
  ['MS_UP', 'M↑', 'Курсор вверх'], ['MS_DOWN', 'M↓', 'Курсор вниз'], ['MS_LEFT', 'M←', 'Курсор влево'], ['MS_RGHT', 'M→', 'Курсор вправо'],
  ['MS_BTN1', 'LMB', 'Левая кнопка мыши'], ['MS_BTN2', 'RMB', 'Правая кнопка мыши'], ['MS_BTN3', 'MMB', 'Средняя кнопка мыши'],
  ['MS_BTN4', 'MB4', 'Кнопка мыши 4'], ['MS_BTN5', 'MB5', 'Кнопка мыши 5'], ['MS_BTN6', 'MB6', 'Кнопка мыши 6'],
  ['MS_BTN7', 'MB7', 'Кнопка мыши 7'], ['MS_BTN8', 'MB8', 'Кнопка мыши 8'],
  ['MS_WHLU', 'W↑', 'Колесо вверх'], ['MS_WHLD', 'W↓', 'Колесо вниз'], ['MS_WHLL', 'W←', 'Колесо влево'], ['MS_WHLR', 'W→', 'Колесо вправо'],
  ['MS_ACL0', 'Acc0', 'Ускорение 0'], ['MS_ACL1', 'Acc1', 'Ускорение 1'], ['MS_ACL2', 'Acc2', 'Ускорение 2'],
];
const RGB_LABELS = {
  RGB_TOG: ['RGB', 'Вкл/выкл подсветку'], RGB_MOD: ['Mode+', 'Следующий эффект'], RGB_RMOD: ['Mode-', 'Предыдущий эффект'],
  RGB_HUI: ['Hue+', 'Оттенок +'], RGB_HUD: ['Hue-', 'Оттенок -'], RGB_SAI: ['Sat+', 'Насыщенность +'], RGB_SAD: ['Sat-', 'Насыщенность -'],
  RGB_VAI: ['Bri+', 'Яркость подсветки +'], RGB_VAD: ['Bri-', 'Яркость подсветки -'], RGB_SPI: ['Spd+', 'Скорость +'], RGB_SPD: ['Spd-', 'Скорость -'],
};
const SPECIAL_LABELS = {
  QK_BOOT: ['Boot', 'Режим прошивки (bootloader)'], NK_TOGG: ['NKRO', 'Переключить NKRO'], QK_GESC: ['Esc`', 'Grave Escape'],
};

export const MOD_BITS = { Ctrl: 0x01, Shift: 0x02, Alt: 0x04, Win: 0x08 };
const MOD_SHORT = ['C', 'S', 'A', 'G'];

function modText(m5) {
  const right = m5 & 0x10;
  const parts = [];
  ['Ctrl', 'Shift', 'Alt', 'Win'].forEach((n, i) => { if (m5 & (1 << i)) parts.push((right ? 'R' : '') + n); });
  return parts.join('+');
}

export class KeycodeSet {
  constructor(protocolVersion, customKeycodes = []) {
    this.v12 = protocolVersion >= 12;
    this.r = this.v12 ? RANGES.v12 : RANGES.old;
    this.byCode = new Map();
    this.byId = new Map();
    this.categories = [];
    const add = (cat, code, id, label, title, kind = cat.kind) => {
      if (has('kc.' + id)) title = t('kc.' + id);
      const k = { code, id, label, title, kind, cat: cat.key };
      cat.keys.push(k);
      if (!this.byCode.has(code)) this.byCode.set(code, k);
      this.byId.set(id, k);
    };
    const cat = (key, kind) => { const c = { key, kind, name: t('cat.' + key), keys: [] }; this.categories.push(c); return c; };

    const basic = cat('basic', 'basic');
    BASIC.forEach(([c, id, l, ti]) => add(basic, c, id, l, ti));
    MODS.forEach(([c, id, l, ti]) => add(basic, c, id, l, ti, 'mod'));
    const media = cat('media', 'media');
    MEDIA.forEach(([c, id, l, ti]) => add(media, c, id, l, ti));
    const mouse = cat('mouse', 'media');
    this.r.mouse.forEach((c, i) => { if (c >= 0) add(mouse, c, MOUSE_NAMES[i][0], MOUSE_NAMES[i][1], MOUSE_NAMES[i][2]); });
    const light = cat('light', 'media');
    Object.entries(this.r.rgb).forEach(([id, c]) => add(light, c, id, RGB_LABELS[id][0], RGB_LABELS[id][1]));
    Object.entries(this.r.special).forEach(([id, c]) => add(light, c, id, SPECIAL_LABELS[id][0], SPECIAL_LABELS[id][1]));

    const layers = cat('layers', 'layer');
    for (let l = 0; l < 8; l++) {
      for (const op of ['MO', 'TG', 'TO', 'TT', 'OSL', 'DF']) {
        add(layers, this.r[op] + l, `${op}(${l})`, `${op} ${l}`, t('lk.' + op, { n: l }));
      }
    }

    const macros = cat('macros', 'macro');
    for (let i = 0; i < 16; i++) add(macros, this.r.MACRO + i, `MACRO(${i})`, `M${i}`, t('lk.macro', { n: i }));

    if (customKeycodes.length) {
      const custom = cat('keychron', 'media');
      customKeycodes.forEach((k, i) => {
        const id = k.name || `USER${i}`;
        add(custom, this.r.USER + i, id, k.shortName || k.name, keychronName(k.title, k.name));
      });
    }
  }

  describe(code) {
    const k = this.byCode.get(code);
    if (k) return { label: k.label, title: `${k.title} (${k.id})`, kind: k.kind };
    const r = this.r;
    const basicLabel = (kc) => (this.byCode.get(kc) || { label: hex(kc) }).label;
    if (code >= r.MOD_TAP && code < r.MOD_TAP + 0x2000 && (this.v12 || code < 0x8000)) {
      const m = (code >> 8) & 0x1f, kc = code & 0xff;
      return { label: `${modText(m)}\n${basicLabel(kc)}`, title: t('lk.MT', { mods: modText(m), key: basicLabel(kc) }), kind: 'mod' };
    }
    if (code >= r.LAYER_TAP && code < r.LAYER_TAP + 0x1000) {
      const l = (code >> 8) & 0x0f, kc = code & 0xff;
      return { label: `LT${l}\n${basicLabel(kc)}`, title: t('lk.LT', { n: l, key: basicLabel(kc) }), kind: 'layer' };
    }
    if (code >= 0x0100 && code < 0x2000) {
      const m = (code >> 8) & 0x1f, kc = code & 0xff;
      return { label: `${modText(m).split('+').map((s) => s[0] === 'R' ? 'R' + s[1] : s[0]).join('')}+${basicLabel(kc)}`,
        title: `${modText(m)} + ${basicLabel(kc)}`, kind: 'mod' };
    }
    if (code >= r.OSM && code < r.OSM + 0x20) return { label: `OSM\n${modText(code & 0x1f)}`, title: t('lk.OSM', { mods: modText(code & 0x1f) }), kind: 'mod' };
    return { label: hex(code), title: t('lk.code', { hex: hex(code) }), kind: 'basic' };
  }

  modTap(mods, right, kc) { return this.r.MOD_TAP | (((mods | (right ? 0x10 : 0)) & 0x1f) << 8) | (kc & 0xff); }
  layerTap(layer, kc) { return this.r.LAYER_TAP | ((layer & 0x0f) << 8) | (kc & 0xff); }
  withMods(mods, right, kc) { return (((mods | (right ? 0x10 : 0)) & 0x1f) << 8) | (kc & 0xff); }

  // Для текстового редактора макросов
  parseId(id) {
    const k = this.byId.get(id.toUpperCase()) || this.byId.get(id);
    return k ? k.code : null;
  }

  idOf(code) {
    const k = this.byCode.get(code);
    return k ? k.id : hex(code);
  }
}

export function hex(n) { return '0x' + n.toString(16).toUpperCase().padStart(4, '0'); }
export { MOD_SHORT };
