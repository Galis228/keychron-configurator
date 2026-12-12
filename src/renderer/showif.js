// Безопасное вычисление условий showIf из описаний VIA, например:
// "{id_qmk_rgb_matrix_effect} != 0 && ( {id_qmk_rgb_matrix_effect} < 4 || ... )"
'use strict';

function tokenize(src, vars) {
  const tokens = [];
  const re = /\s*(\{[^}]+\}|\d+|&&|\|\||==|!=|<=|>=|<|>|!|\(|\))/y;
  let pos = 0;
  while (pos < src.length) {
    re.lastIndex = pos;
    const m = re.exec(src);
    if (!m) {
      if (/^\s*$/.test(src.slice(pos))) break;
      throw new Error(`Не удалось разобрать условие: ${src}`);
    }
    pos = re.lastIndex;
    const t = m[1];
    if (t[0] === '{') tokens.push({ num: Number(vars[t.slice(1, -1).trim()] ?? 0) });
    else if (/^\d+$/.test(t)) tokens.push({ num: Number(t) });
    else tokens.push({ op: t });
  }
  return tokens;
}

export function evalShowIf(src, vars) {
  try {
    const t = tokenize(src, vars);
    let i = 0;
    const peek = () => t[i] && t[i].op;
    const primary = () => {
      const tok = t[i++];
      if (!tok) throw new Error('unexpected end');
      if (tok.num !== undefined) return tok.num;
      if (tok.op === '!') return primary() ? 0 : 1;
      if (tok.op === '(') { const v = or(); i++; return v; }
      throw new Error('unexpected ' + tok.op);
    };
    const cmp = () => {
      let a = primary();
      while (['==', '!=', '<', '>', '<=', '>='].includes(peek())) {
        const op = t[i++].op;
        const b = primary();
        a = ({ '==': a === b, '!=': a !== b, '<': a < b, '>': a > b, '<=': a <= b, '>=': a >= b }[op]) ? 1 : 0;
      }
      return a;
    };
    const and = () => { let a = cmp(); while (peek() === '&&') { i++; const b = cmp(); a = a && b ? 1 : 0; } return a; };
    const or = () => { let a = and(); while (peek() === '||') { i++; const b = and(); a = a || b ? 1 : 0; } return a; };
    return !!or();
  } catch {
    return true; // при ошибке лучше показать настройку, чем скрыть
  }
}
