import { describe, expect, it } from 'vitest';
import { reviewScratch, type DrawingStroke } from '@study-agent/contracts';
import { recognizeScratch } from '../../../web/lib/scratch-math';

// Independently drawn traces in a 640 × 420 sketch, not copies of the recognizer's reference paths.
function stroke(x: number, y: number, ...coordinates: number[]): DrawingStroke {
  return { points: Array.from({ length: coordinates.length / 2 }, (_, i) => ({
    x: x + coordinates[i * 2], y: y + coordinates[i * 2 + 1],
  })) };
}
const one = stroke(50,50, 0,0, 0,30);
const slash = stroke(60,50, 0,30, 14,0);
const six = stroke(80,50, 15,0, 10,2, 5,8, 2,15, 2,22, 5,28, 11,30, 17,29, 20,24, 19,18, 14,15, 8,15, 2,20);
const hook = stroke(80,50, 2,0, 0,14, 9,11, 16,13, 20,18, 20,24, 16,29, 8,30, 1,27);
const cap = stroke(80,50, 2,0, 20,0);
const five = stroke(80,50, 20,1, 3,0, 1,13, 11,12, 19,16, 20,22, 18,27, 11,30, 4,29, 0,27);
const bar = stroke(35,87, 0,0, 30,0);
function shift({ points }: DrawingStroke, dx: number, dy: number) {
  return { points: points.map(p => ({ x: p.x + dx, y: p.y + dy })) };
}
const down = (s: DrawingStroke) => shift(s, -40, 46);
const reverse = ({ points }: DrawingStroke) => ({ points: points.slice().reverse() });

describe('on-device scratch trajectories', () => {
  const fractions: [string, DrawingStroke[]][] = [
    ['1/6', [one, slash, six]], ['1/5', [one, slash, five]], ['1/5', [one, slash, hook, cap]],
    ['1/6', [one, bar, down(six)]], ['1/5', [one, bar, down(hook), down(cap)]],
  ];
  it.each(fractions)('reads %s in either stroke direction without using an answer', (text, strokes) => {
    expect(recognizeScratch(strokes)).toMatchObject({ text, uncertain: false });
    expect(recognizeScratch(strokes.map(reverse).reverse())).toMatchObject({ text, uncertain: false });
  });
  it('keeps the line order and distinguishes a fraction bar from an equality and a plus', () => {
    const first = [one, bar, down(six), stroke(80,82, 0,0, 23,0), stroke(80,92, 0,0, 23,0),
      ...[one, bar, down(hook), down(cap)].map(item => shift(item, 85, 0))];
    const second = [one, slash, five, stroke(120,65, -10,0, 10,0), stroke(120,65, 0,-10, 0,10), shift(one, 100, 0)];
    const result = recognizeScratch([...first, ...second.map(s => shift(s, 0, 115))]);
    expect(result.text).toBe('1/6=1/5\n1/5+1');
    expect(result.lines).toHaveLength(2);
    expect(result.uncertain).toBe(false);
  });
  it('keeps subtraction, multiplication and division strokes distinct', () => {
    const times = [stroke(105,54, 0,0, 20,22), stroke(105,54, 20,0, 0,22)];
    const divide = [stroke(155,65, 0,0, 22,0), stroke(166,56, 0,0), stroke(166,74, 0,0)];
    const strokes = [one, stroke(60,65, 0,0, 20,0), shift(one,40,0), ...times, shift(one,90,0), ...divide, shift(one,140,0)];
    expect(recognizeScratch(strokes).text).toBe('1-1×1÷1');
  });
  it('recognizes the ten digits and two-stroke 4 with different sampling densities', () => {
    const traces = [
      [13,0, 5,3, 1,8, 0,21, 4,28, 12,30, 18,28, 22,20, 22,8, 17,2, 13,0],
      [0,7, 7,0, 8,30],
      [0,6, 4,2, 11,0, 17,3, 19,8, 16,14, 1,29, 21,30],
      [0,4, 6,1, 14,0, 20,4, 18,10, 8,14, 18,15, 21,21, 19,27, 13,30, 4,29, 0,26],
      [15,30, 15,0, 0,20, 21,20],
      [20,1, 3,0, 1,13, 11,12, 19,16, 20,22, 18,27, 11,30, 4,29, 0,27],
      [17,0, 8,6, 2,16, 1,23, 5,29, 13,30, 19,24, 17,17, 9,15, 2,20],
      [0,0, 20,0, 8,30],
      [12,14, 2,9, 3,4, 10,0, 16,1, 20,6, 16,11, 3,18, 1,23, 6,29, 14,30, 20,27, 20,21, 16,17, 12,14],
      [20,6, 14,12, 8,14, 2,11, 1,4, 7,0, 16,1, 20,6, 19,30],
    ];
    expect(recognizeScratch(traces.map((coords, i) => stroke(10 + i * 40, 30, ...coords))).text).toBe('0123456789');
    expect(recognizeScratch([stroke(0,0, 2,0, 0,20, 23,20), stroke(0,0, 16,5, 16,30)]).text).toBe('4');
  });
  it('does not silently drop unknown strokes or invent a digit for a dot or malformed input', () => {
    const unknown = stroke(80,50, 0,0, 20,30, 0,25, 18,0, 7,11, 3,22);
    expect(recognizeScratch([one, slash, unknown])).toMatchObject({ text: '1/?', uncertain: true });
    expect(recognizeScratch([stroke(10,10, 0,0)]).uncertain).toBe(true);
    expect(recognizeScratch([stroke(NaN,10, 0,0)]).uncertain).toBe(true);
    expect(recognizeScratch(Array(65).fill(one)).uncertain).toBe(true);
    expect(recognizeScratch([]).lines).toEqual([]);
  });
});

describe('exact, line-specific checks on learner-confirmed text', () => {
  it('distinguishes sixths from fifths without floating-point rounding', () => {
    const result = reviewScratch('1/6=1/5\n1/6+1/3=1/2\n9007199254740993/2=9007199254740992/2');
    expect(result.map(line => line.status)).toEqual(['incorrect', 'correct', 'incorrect']);
    expect(result[1].line).toBe(2);
  });
  it('respects parentheses, signs, fraction bars, multiplication and full-width digits', () => {
    const result = reviewScratch('１／６÷１／５＝５／６\n-2×(1/3+1/6)=-1\n(1+2)/6=3/6=1/2');
    expect(result.map(line => line.status)).toEqual(['correct', 'correct', 'correct']);
  });
  it('checks a deliberate continuation and identifies the first unequal step', () => {
    const result = reviewScratch('1/6+1/3\n=3/6=1/5\n\n=1/5');
    expect(result.map(line => line.status)).toEqual(['uncertain', 'incorrect', 'uncertain']);
    expect(result[1].message).toContain('第 2 个等号');
    expect(result[2].line).toBe(4);
  });
  it('refuses to guess at a partial or ambiguous equation and flags explicit zero division', () => {
    const result = reviewScratch('1/?=1/6\n1/2/3=1\n1 1/2=3/2\n1=2厘米\n1=\n1/0=5\n1÷(3-3)=0');
    expect(result.slice(0,5).every(line => line.status === 'uncertain')).toBe(true);
    expect(result.slice(5).every(line => line.status === 'incorrect' && line.message.includes('零'))).toBe(true);
  });
});
