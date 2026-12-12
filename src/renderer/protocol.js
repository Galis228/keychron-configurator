// Протокол VIA (raw HID, usage page 0xFF60 / usage 0x61) + расширения Keychron (0xA0..0xA7).
// Команды и форматы восстановлены по коду Keychron Launcher.
'use strict';

export const RAW_USAGE_PAGE = 0xff60;
export const RAW_USAGE = 0x61;
export const KEYCHRON_VID = 0x3434;
const REPORT = 32;

export const CMD = {
  GET_PROTOCOL_VERSION: 0x01,
  GET_KEYBOARD_VALUE: 0x02,
  SET_KEYBOARD_VALUE: 0x03,
  KEYMAP_GET_KEYCODE: 0x04,
  KEYMAP_SET_KEYCODE: 0x05,
  KEYMAP_CLEAR_ALL: 0x06,
  CUSTOM_SET_VALUE: 0x07,
  CUSTOM_GET_VALUE: 0x08,
  CUSTOM_SAVE: 0x09,
  EEPROM_RESET: 0x0a,
  MACRO_GET_COUNT: 0x0c,
  MACRO_GET_BUFFER_SIZE: 0x0d,
  MACRO_GET_BUFFER: 0x0e,
  MACRO_SET_BUFFER: 0x0f,
  MACRO_RESET: 0x10,
  KEYMAP_GET_LAYER_COUNT: 0x11,
  KEYMAP_GET_BUFFER: 0x12,
  KEYMAP_SET_BUFFER: 0x13,
  KEYMAP_GET_ENCODER: 0x14,
  KEYMAP_SET_ENCODER: 0x15,
  KC_GET_PROTOCOL_VERSION: 0xa0,
  KC_GET_FIRMWARE_VERSION: 0xa1,
  KC_GET_SUPPORT_FEATURE: 0xa2,
  KC_GET_DEFAULT_LAYER: 0xa3,
  KC_MISC: 0xa7,
  KC_RGB: 0xa8,
  UNHANDLED: 0xff,
};

// Подкоманды группы KC_MISC (0xA7)
export const MISC = {
  PROTOCOL: 0x01,
  DEBOUNCE_GET: 0x05,
  DEBOUNCE_SET: 0x06,
  SLEEP_GET: 0x0b,
  SLEEP_SET: 0x0c,
  POLL_GET: 0x0d,
  POLL_SET: 0x0e,
};

// Подкоманды группы KC_RGB (0xA8): своя подсветка клавиш и индикаторы
export const RGB = {
  VERSION: 0x01,
  SAVE: 0x02,
  INDICATOR_GET: 0x03,
  INDICATOR_SET: 0x04,
  LED_COUNT: 0x05,
  LED_NUMBER: 0x06,
  EFFECT_GET: 0x07,
  EFFECT_SET: 0x08,
  COLOR_GET: 0x09,
  COLOR_SET: 0x0a,
  MIX_INFO: 0x0b,
  MIX_REGION_GET: 0x0c,
  MIX_REGION_SET: 0x0d,
  MIX_CONF_GET: 0x0e,
  MIX_CONF_SET: 0x0f,
};
// Значение эффекта VIA, при котором работают свои цвета клавиш
export const PER_KEY_EFFECT = 23;
// Значение эффекта VIA для смешанной подсветки (Mix RGB): зоны со своими эффектами
export const MIX_EFFECT = 24;
// Эффекты, которые не берут цвет из настроек: для них прошивка ждёт насыщенность 255
export const MIX_NO_COLOR = new Set([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 21, 23]);

export const POLL_RATES = [8000, 4000, 2000, 1000, 500, 250, 125];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const maskToRates = (mask) => POLL_RATES.filter((_, i) => mask & (1 << i));

export class Keyboard {
  constructor(device) {
    this.device = device;
    this.queue = Promise.resolve();
    this.waiter = null;
    this.onReport = (e) => {
      const data = new Uint8Array(e.data.buffer, e.data.byteOffset, e.data.byteLength);
      if (this.waiter && this.waiter.match(data)) {
        const w = this.waiter;
        this.waiter = null;
        clearTimeout(w.timer);
        w.resolve(data.slice());
      }
    };
  }

  get name() { return this.device.productName; }
  get vendorProductId() { return this.device.vendorId * 65536 + this.device.productId; }

  async open() {
    if (!this.device.opened) await this.device.open();
    this.device.addEventListener('inputreport', this.onReport);
  }

  async close() {
    this.device.removeEventListener('inputreport', this.onReport);
    if (this.device.opened) await this.device.close();
  }

  // Последовательная отправка: следующая команда уходит только после ответа на предыдущую.
  request(bytes, { timeout = 1000, matchSub = false } = {}) {
    const run = async () => {
      const buf = new Uint8Array(REPORT);
      buf.set(bytes.slice(0, REPORT));
      const match = (d) => (d[0] === buf[0] || d[0] === CMD.UNHANDLED) && (!matchSub || d[0] === CMD.UNHANDLED || d[1] === buf[1]);
      const p = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.waiter = null;
          reject(new Error(`Нет ответа на команду 0x${buf[0].toString(16)}`));
        }, timeout);
        this.waiter = { match, resolve, timer };
      });
      await this.device.sendReport(0, buf);
      const res = await p;
      if (res[0] === CMD.UNHANDLED && buf[0] !== CMD.UNHANDLED) {
        const err = new Error(`Команда 0x${buf[0].toString(16)} не поддерживается прошивкой`);
        err.unsupported = true;
        throw err;
      }
      return res;
    };
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => {});
    return result;
  }

  // ---------- Базовая информация ----------
  async getProtocolVersion() {
    const r = await this.request([CMD.GET_PROTOCOL_VERSION]);
    return (r[1] << 8) | r[2];
  }

  async getKeychronInfo() {
    const info = { kcProtocol: null, firmware: null, features: null, misc: null };
    try { info.kcProtocol = (await this.request([CMD.KC_GET_PROTOCOL_VERSION]))[1]; } catch {}
    try {
      const r = await this.request([CMD.KC_GET_FIRMWARE_VERSION]);
      info.firmware = String.fromCharCode(...r.slice(1).filter((b) => b >= 0x20 && b < 0x7f));
    } catch {}
    try { info.features = Array.from((await this.request([CMD.KC_GET_SUPPORT_FEATURE])).slice(1, 4)); } catch {}
    try {
      const r = await this.request([CMD.KC_MISC, MISC.PROTOCOL], { matchSub: true, timeout: 600 });
      info.misc = { version: r[3] | (r[4] << 8), features: r[5], features2: r[6] };
    } catch {}
    return info;
  }

  // ---------- Раскладка ----------
  async getLayerCount() {
    return (await this.request([CMD.KEYMAP_GET_LAYER_COUNT]))[1];
  }

  async readKeymap(layers, rows, cols, onProgress) {
    const total = layers * rows * cols * 2;
    const bytes = new Uint8Array(total);
    for (let off = 0; off < total; off += 28) {
      const size = Math.min(28, total - off);
      const r = await this.request([CMD.KEYMAP_GET_BUFFER, off >> 8, off & 0xff, size]);
      bytes.set(r.slice(4, 4 + size), off);
      if (onProgress) onProgress(Math.min(1, (off + size) / total));
    }
    const km = [];
    for (let l = 0; l < layers; l++) {
      const layer = [];
      for (let i = 0; i < rows * cols; i++) {
        const o = (l * rows * cols + i) * 2;
        layer.push((bytes[o] << 8) | bytes[o + 1]);
      }
      km.push(layer);
    }
    return km;
  }

  async setKeycode(layer, row, col, code) {
    await this.request([CMD.KEYMAP_SET_KEYCODE, layer, row, col, code >> 8, code & 0xff]);
  }

  async getEncoder(layer, id, clockwise) {
    const r = await this.request([CMD.KEYMAP_GET_ENCODER, layer, id, clockwise ? 1 : 0]);
    return (r[4] << 8) | r[5];
  }

  async setEncoder(layer, id, clockwise, code) {
    await this.request([CMD.KEYMAP_SET_ENCODER, layer, id, clockwise ? 1 : 0, code >> 8, code & 0xff]);
  }

  // ---------- Настраиваемые значения из меню (подсветка и т.п.) ----------
  async getCustomValue(channel, id, len = 1) {
    const r = await this.request([CMD.CUSTOM_GET_VALUE, channel, id]);
    return Array.from(r.slice(3, 3 + len));
  }

  async setCustomValue(channel, id, values) {
    await this.request([CMD.CUSTOM_SET_VALUE, channel, id, ...values]);
  }

  async saveCustom(channel) {
    await this.request([CMD.CUSTOM_SAVE, channel]);
  }

  // ---------- Макросы ----------
  async getMacroCount() { return (await this.request([CMD.MACRO_GET_COUNT]))[1]; }

  async getMacroBufferSize() {
    const r = await this.request([CMD.MACRO_GET_BUFFER_SIZE]);
    return (r[1] << 8) | r[2];
  }

  async readMacroBuffer(size) {
    const out = new Uint8Array(size);
    for (let off = 0; off < size; off += 28) {
      const n = Math.min(28, size - off);
      const r = await this.request([CMD.MACRO_GET_BUFFER, off >> 8, off & 0xff, n]);
      out.set(r.slice(4, 4 + n), off);
    }
    return out;
  }

  // data пишется начиная с адреса start (по умолчанию с начала буфера)
  async writeMacroBuffer(data, start = 0) {
    for (let i = 0; i < data.length; i += 28) {
      const chunk = data.slice(i, i + 28);
      const off = start + i;
      await this.request([CMD.MACRO_SET_BUFFER, off >> 8, off & 0xff, chunk.length, ...chunk]);
    }
  }

  // ---------- Keychron: частота опроса ----------
  async getPollRate() {
    const r = await this.request([CMD.KC_MISC, MISC.POLL_GET], { matchSub: true });
    const v2 = this.miscVersion === 3;
    if (v2) {
      return {
        v2: true,
        usb: 8000 / (1 << r[6]),
        usbSupported: r[5] ? maskToRates(r[5]) : POLL_RATES,
        wireless: 8000 / (1 << r[11]),
        wirelessSupported: maskToRates(r[10]),
      };
    }
    return { v2: false, usb: 8000 / (1 << r[3]), usbSupported: r[4] ? maskToRates(r[4]) : POLL_RATES };
  }

  async setPollRate(usbHz, wirelessHz) {
    const idx = (hz) => Math.round(Math.log2(8000 / hz));
    const bytes = [CMD.KC_MISC, MISC.POLL_SET, idx(usbHz)];
    if (wirelessHz) bytes.push(idx(wirelessHz));
    await this.request(bytes, { matchSub: true });
  }

  // ---------- Keychron: сон и отключение подсветки (секунды) ----------
  async getSleep() {
    const r = await this.request([CMD.KC_MISC, MISC.SLEEP_GET], { matchSub: true });
    return { backlight: r[3] | (r[4] << 8), sleep: r[5] | (r[6] << 8), magnetScan: r[7] | (r[8] << 8) };
  }

  async setSleep({ backlight, sleep: s, magnetScan = 0 }) {
    const r = await this.request([CMD.KC_MISC, MISC.SLEEP_SET,
      backlight & 0xff, backlight >> 8, s & 0xff, s >> 8, magnetScan & 0xff, magnetScan >> 8], { matchSub: true });
    if (r[2] !== 0) throw new Error('Клавиатура отклонила настройки сна');
  }

  // ---------- Keychron: антидребезг ----------
  async getDebounce() {
    const r = await this.request([CMD.KC_MISC, MISC.DEBOUNCE_GET, 0xff], { matchSub: true });
    const type = r[3];
    if (type === 0) return { type: 'qmk', algorithm: r[4], time: r[5] };
    return { type: 'telink', press: r[4], release: r[5] };
  }

  async setDebounce(cfg) {
    const b = cfg.type === 'qmk'
      ? [CMD.KC_MISC, MISC.DEBOUNCE_SET, cfg.algorithm, cfg.time]
      : [CMD.KC_MISC, MISC.DEBOUNCE_SET, cfg.press, cfg.release];
    await this.request(b, { matchSub: true, timeout: 600 }).catch(() => {});
  }

  // ---------- Keychron: свои цвета клавиш (HSV, 0..255) ----------
  async getRgbVersion() {
    const r = await this.request([CMD.KC_RGB, RGB.VERSION], { matchSub: true, timeout: 600 });
    return r[3] | (r[4] << 8);
  }

  async getLedCount() {
    return (await this.request([CMD.KC_RGB, RGB.LED_COUNT], { matchSub: true }))[3];
  }

  // Номера светодиодов для каждой клавиши: map[row][col] = индекс или -1
  async getLedMap(rows) {
    const map = [];
    for (let row = 0; row < rows; row++) {
      const r = await this.request([CMD.KC_RGB, RGB.LED_NUMBER, row, 255, 255, 255], { matchSub: true });
      map.push(Array.from(r.slice(3, 26)).map((v) => (v === 255 ? -1 : v)));
    }
    return map;
  }

  async getLedColors(count) {
    const out = [];
    for (let start = 0; start < count; start += 9) {
      const n = Math.min(9, count - start);
      const r = await this.request([CMD.KC_RGB, RGB.COLOR_GET, start, n], { matchSub: true });
      for (let i = 0; i < n; i++) out.push([r[3 + i * 3], r[4 + i * 3], r[5 + i * 3]]);
    }
    return out;
  }

  // colors: массив [h, s, v] подряд начиная со start (до 9 за раз)
  async setLedColors(start, colors) {
    for (let i = 0; i < colors.length; i += 9) {
      const part = colors.slice(i, i + 9);
      await this.request([CMD.KC_RGB, RGB.COLOR_SET, start + i, part.length, ...part.flat()], { matchSub: true });
    }
  }

  async getPerKeyEffect() { return (await this.request([CMD.KC_RGB, RGB.EFFECT_GET], { matchSub: true }))[3]; }
  async setPerKeyEffect(v) { await this.request([CMD.KC_RGB, RGB.EFFECT_SET, v], { matchSub: true }); }
  async saveRgb() { await this.request([CMD.KC_RGB, RGB.SAVE], { matchSub: true }); }

  // ---- Mix RGB: зоны со своими эффектами (эффект VIA 24) ----
  async getMixInfo() {
    const r = await this.request([CMD.KC_RGB, RGB.MIX_INFO], { matchSub: true, timeout: 600 });
    return { regions: r[3], effects: r[4] };
  }

  // Номер зоны для каждого светодиода
  async getLedRegions(count) {
    const out = [];
    for (let start = 0; start < count; start += 29) {
      const n = Math.min(29, count - start);
      const r = await this.request([CMD.KC_RGB, RGB.MIX_REGION_GET, start, n], { matchSub: true });
      out.push(...Array.from(r.slice(3, 3 + n)));
    }
    return out;
  }

  // regions: номера зон подряд начиная со start (до 28 за раз)
  async setLedRegions(start, regions) {
    for (let i = 0; i < regions.length; i += 28) {
      const part = regions.slice(i, i + 28);
      await this.request([CMD.KC_RGB, RGB.MIX_REGION_SET, start + i, part.length, ...part], { matchSub: true });
    }
  }

  // Шаги зоны: { effect, hue, sat, speed, duration (мс) }; пустые записи (все нули) пропускаются
  async getMixConf(region, total) {
    const out = [];
    for (let start = 0; start < total; start += 3) {
      const n = Math.min(3, total - start);
      const r = await this.request([CMD.KC_RGB, RGB.MIX_CONF_GET, region, start, n], { matchSub: true });
      for (let j = 0; j < n; j++) {
        const b = r.slice(3 + j * 8, 11 + j * 8);
        if (!b.some((v) => v)) continue;
        out.push({ effect: b[0], hue: b[1], sat: b[2], speed: b[3], duration: b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24) });
      }
    }
    return out;
  }

  // Записывает все шаги зоны (недостающие заполняются пустыми) и сохраняет
  async setMixConf(region, steps, total) {
    const empty = { effect: 0, hue: 0, sat: 0, speed: 0, duration: 2000 };
    const all = Array.from({ length: total }, (_, i) => steps[i] || empty);
    for (let start = 0; start < total; start += 3) {
      const part = all.slice(start, start + 3);
      const bytes = part.flatMap((e) => {
        const d = Math.max(0, Math.round(e.duration)) >>> 0;
        return [e.effect, e.hue, MIX_NO_COLOR.has(e.effect) ? 255 : e.sat, e.speed, d & 0xff, (d >> 8) & 0xff, (d >> 16) & 0xff, (d >>> 24) & 0xff];
      });
      // Keychron Launcher не ждёт ответа на эту команду: если его нет, просто идём дальше
      await this.request([CMD.KC_RGB, RGB.MIX_CONF_SET, region, start, part.length, ...bytes], { matchSub: true, timeout: 500 })
        .catch((e) => { if (e.unsupported) throw e; });
    }
    await this.saveRgb();
  }

  // Индикаторы Num/Caps/Scroll Lock: support и disabled — битовые маски (бит 0 Num, 1 Caps, 2 Scroll)
  async getIndicators() {
    const r = await this.request([CMD.KC_RGB, RGB.INDICATOR_GET], { matchSub: true });
    return { support: r[3], disabled: r[4], h: r[5], s: r[6], v: r[7] || 255 };
  }

  async setIndicators({ disabled, h, s, v = 255 }) {
    await this.request([CMD.KC_RGB, RGB.INDICATOR_SET, disabled, h, s, v], { matchSub: true }).catch(() => {});
    await this.saveRgb().catch(() => {});
  }

  // Состояние матрицы переключателей (VIA id_switch_matrix_state = 0x03):
  // массив строк, в каждой — битовая маска нажатых столбцов. Не зависит от раскладки, видно и Fn.
  async getMatrixState(rows, cols, withOffset = true) {
    const bpr = Math.ceil(cols / 8);
    const perReq = withOffset ? Math.floor(28 / bpr) : rows;
    const out = [];
    for (let off = 0; off < rows; off += perReq) {
      const r = await this.request(withOffset ? [CMD.GET_KEYBOARD_VALUE, 0x03, off] : [CMD.GET_KEYBOARD_VALUE, 0x03],
        { matchSub: true, timeout: 400 });
      const base = withOffset ? 3 : 2;
      for (let row = 0; row < perReq && off + row < rows; row++) {
        let v = 0;
        for (let b = 0; b < bpr; b++) v = v * 256 + r[base + row * bpr + b];
        out.push(v);
      }
    }
    return out;
  }

  async resetToFactory() {
    await this.request([CMD.EEPROM_RESET]).catch(() => {});
  }

  delay(ms) { return sleep(ms); }
}

// ---------- Поиск подключённых клавиатур ----------
export function isRawInterface(device) {
  return device.vendorId === KEYCHRON_VID &&
    (device.collections || []).some((c) => c.usagePage === RAW_USAGE_PAGE && c.usage === RAW_USAGE);
}

export async function listKeyboards() {
  if (!navigator.hid) return [];
  return (await navigator.hid.getDevices()).filter(isRawInterface);
}

export async function requestKeyboard() {
  const devs = await navigator.hid.requestDevice({
    filters: [{ vendorId: KEYCHRON_VID, usagePage: RAW_USAGE_PAGE, usage: RAW_USAGE }],
  });
  return devs.filter(isRawInterface);
}
