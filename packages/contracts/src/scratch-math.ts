export type ScratchReviewLine = {
  line: number;
  text: string;
  status: 'correct' | 'incorrect' | 'uncertain';
  message: string;
};

type Ratio = { n: bigint; d: bigint };
const zero = BigInt(0), one = BigInt(1);
const unsupported = Symbol('unsupported'), undefinedDivision = Symbol('undefinedDivision');

function ratio(n: bigint, d: bigint): Ratio {
  if (d === zero) throw undefinedDivision;
  return d < zero ? { n: -n, d: -d } : { n, d };
}
function equal(a: Ratio, b: Ratio) { return a.n * b.d === b.n * a.d; }

// '/' is a fraction bar. '÷' is division of two factors, so 1/6 ÷ 1/5 means (1/6) ÷ (1/5).
// Refuse ambiguous adjacent fractions and implicit multiplication. Never execute learner input.
function expression(text: string): Ratio {
  let at = 0, depth = 0;
  function atom(): Ratio {
    if (text[at] === '(') {
      if (++depth > 12) throw unsupported;
      at++;
      const value = sum();
      if (text[at++] !== ')') throw unsupported;
      depth--;
      return value;
    }
    const digits = text.slice(at).match(/^\d+/)?.[0];
    if (!digits || digits.length > 24) throw unsupported;
    at += digits.length;
    return ratio(BigInt(digits), one);
  }
  function fraction(): Ratio {
    const negative = text[at] === '-';
    if (negative) at++;
    let value = atom();
    if (text[at] === '/') {
      at++;
      const other = atom();
      value = ratio(value.n * other.d, value.d * other.n);
    }
    return negative ? { ...value, n: -value.n } : value;
  }
  function product(): Ratio {
    let left = fraction();
    while (text[at] === '*' || text[at] === '÷') {
      const op = text[at++], right = fraction();
      left = op === '*' ? ratio(left.n * right.n, left.d * right.d) : ratio(left.n * right.d, left.d * right.n);
    }
    return left;
  }
  function sum(): Ratio {
    let left = product();
    while (text[at] === '+' || text[at] === '-') {
      const op = text[at++], right = product();
      const delta = right.n * left.d;
      left = ratio(left.n * right.d + (op === '+' ? delta : -delta), left.d * right.d);
    }
    return left;
  }
  const result = sum();
  if (at !== text.length) throw unsupported;
  return result;
}

function normalize(text: string) {
  const value = text.replace(/[０-９＋－＊／＝（）]/g, char => String.fromCharCode(char.charCodeAt(0) - 0xfee0))
    .replace(/×/g, '*').replace(/−/g, '-');
  if (value.length > 240 || /\d\s+\d/.test(value) || /[^0-9+\-*/÷=()\s]/.test(value)) throw unsupported;
  return value.replace(/\s+/g, '');
}

/** Check only equalities explicitly written by the learner. There is no question key or assessment input. */
export function reviewScratch(text: string): ScratchReviewLine[] {
  const review: ScratchReviewLine[] = [];
  let previous: Ratio | undefined;
  for (const [index, raw] of text.split(/\r\n?|\n/).entries()) {
    const source = raw.trim();
    if (!source) { previous = undefined; continue; }
    const line = index + 1;
    const record = (status: ScratchReviewLine['status'], message: string) => review.push({ line, text: source, status, message });
    try {
      const value = normalize(source);
      const parts = value.split('=');
      const terms = parts.map((part, i) => {
        if (!i && !part && previous) return previous;
        return expression(part);
      });
      previous = terms[terms.length - 1];
      if (terms.length === 1) {
        record('uncertain', '只有一个式子。要比较两边，请写等号，续行可以用等号开头。');
        continue;
      }
      const wrong = terms.findIndex((term, i) => i > 0 && !equal(terms[i - 1], term));
      if (wrong < 0) {
        record('correct', '本行等号两边的数值相等。');
      } else {
        const hint = value.includes('/') && /[+-]/.test(value) ? '分数加减先通分，再核对分子。'
          : value.includes('÷') ? '除以非零分数时，检查是否乘了它的倒数。'
            : value.includes('/') ? '可以交叉相乘，比较两个乘积。' : '请逐项检查数字和运算顺序。';
        record('incorrect', '第 ' + wrong + ' 个等号两边不相等。' + hint);
      }
    } catch (error) {
      previous = undefined;
      if (error === undefinedDivision) record('incorrect', '分母或除数不能为零，请检查原式。');
      else record('uncertain', '这一行暂时无法核对，请检查笔迹、括号和等号两边的写法。');
    }
  }
  return review;
}
