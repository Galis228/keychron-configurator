// Формат буфера макросов VIA (протокол >= 10):
//   обычный текст — ASCII-байты;
//   0x01 0x01 kc — нажать и отпустить; 0x01 0x02 kc — зажать; 0x01 0x03 kc — отпустить;
//   0x01 0x04 <цифры ASCII> 0x7C — пауза в мс; 0x00 — конец макроса.
// Текстовая запись: {KC_LCTL,KC_C} — сочетание, {+KC_X} — зажать, {-KC_X} — отпустить, {200} — пауза.
'use strict';

const PREFIX = 1, TAP = 1, DOWN = 2, UP = 3, DELAY = 4;

function codeFor(id, kc) {
  const code = kc.parseId(id.trim());
  if (code === null) throw new Error(`Неизвестная клавиша в макросе: ${id}`);
  if (code > 0xff) throw new Error(`В макросах можно использовать только обычные клавиши: ${id}`);
  return code;
}

export function encodeMacro(text, kc) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '{') {
      const end = text.indexOf('}', i);
      if (end < 0) throw new Error('Нет закрывающей скобки }');
      const body = text.slice(i + 1, end).trim();
      i = end + 1;
      if (/^\d+$/.test(body)) {
        out.push(PREFIX, DELAY, ...[...body].map((c) => c.charCodeAt(0)), 0x7c);
      } else if (body[0] === '+' || body[0] === '-') {
        out.push(PREFIX, body[0] === '+' ? DOWN : UP, codeFor(body.slice(1), kc));
      } else {
        const codes = body.split(',').map((s) => codeFor(s, kc));
        if (codes.length === 1) out.push(PREFIX, TAP, codes[0]);
        else {
          codes.forEach((c) => out.push(PREFIX, DOWN, c));
          [...codes].reverse().forEach((c) => out.push(PREFIX, UP, c));
        }
      }
    } else {
      const c = ch.charCodeAt(0);
      if (c < 0x20 || c > 0x7e) throw new Error(`Символ «${ch}» нельзя напечатать макросом — используйте латиницу или {KC_…}`);
      out.push(c);
      i++;
    }
  }
  return out;
}

export function encodeMacros(texts, kc) {
  const out = [];
  texts.forEach((t) => { out.push(...encodeMacro(t || '', kc), 0); });
  return Uint8Array.from(out);
}

export function decodeMacros(buf, count, kc) {
  const res = [];
  let cur = '';
  let i = 0;
  while (i < buf.length && res.length < count) {
    const b = buf[i];
    if (b === 0) { res.push(cur); cur = ''; i++; continue; }
    if (b === PREFIX && i + 1 < buf.length) {
      const type = buf[i + 1];
      if (type === DELAY) {
        let j = i + 2, digits = '';
        while (j < buf.length && buf[j] !== 0x7c && buf[j] !== 0) digits += String.fromCharCode(buf[j++]);
        cur += `{${digits}}`;
        i = j + 1;
        continue;
      }
      if (type >= TAP && type <= UP) {
        const id = kc.idOf(buf[i + 2]);
        cur += type === TAP ? `{${id}}` : `{${type === DOWN ? '+' : '-'}${id}}`;
        i += 3;
        continue;
      }
      if (type >= 5 && type <= 7) { // 16-битные коды — показываем как есть
        const code = buf[i + 2] | (buf[i + 3] << 8);
        const id = kc.idOf(code);
        cur += type === 5 ? `{${id}}` : `{${type === 6 ? '+' : '-'}${id}}`;
        i += 4;
        continue;
      }
    }
    cur += String.fromCharCode(b);
    i++;
  }
  while (res.length < count) res.push('');
  // склеиваем «зажать+отпустить» обратно в сочетания для читаемости
  return res.map((t) => t.replace(/((?:\{\+[A-Z0-9_]+\})+)((?:\{-[A-Z0-9_]+\})+)/g, (m, downs, ups) => {
    const d = [...downs.matchAll(/\{\+([A-Z0-9_]+)\}/g)].map((x) => x[1]);
    const u = [...ups.matchAll(/\{-([A-Z0-9_]+)\}/g)].map((x) => x[1]);
    return d.length > 1 && d.join() === [...u].reverse().join() ? `{${d.join(',')}}` : m;
  }));
}
