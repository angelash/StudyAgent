import type { DrawingPoint, DrawingStroke } from '@study-agent/contracts';
import { bounds, digit, straight, type Trace } from './scratch-digit';

export type ScratchPoint = DrawingPoint;
export type ScratchStroke = DrawingStroke;
type Mark = Trace & { text: string };
type ReadLine = { text: string; uncertain: boolean };
type ReadResult = ReadLine & { lines: ReadLine[] };
const leftFirst = (a: Mark, b: Mark) => a.x - b.x;
const near = (a: number, b: number, limit: number) => Math.abs(a - b) <= limit;
const dot = (item: Trace) => Math.max(item.width, item.height) < 5;

function read(trace: Trace): string {
  if (dot(trace)) return '?';
  if (straight(trace)) {
    if (trace.height <= trace.width * 0.21) return '-';
    if (trace.width <= trace.height * 0.22) return '1';
    const start = trace.points[0], end = trace.points[trace.points.length - 1];
    if ((end.x - start.x) * (end.y - start.y) < 0 && trace.width <= trace.height * 1.5) return '/';
    return '?';
  }
  return digit([trace]);
}

function join(marks: Mark[], parts: Mark[], text: string): Mark {
  for (const item of parts) marks.splice(marks.indexOf(item), 1);
  const group = { ...bounds(parts.flatMap(item => item.points)), text };
  marks.push(group);
  return group;
}

function operators(marks: Mark[]) {
  for (const bar of marks.filter(item => item.text === '-')) {
    const dots = marks.filter(item => dot(item) && near(item.x, bar.x, bar.width * 0.24) && near(item.y, bar.y, bar.width * 0.85));
    const up = dots.find(item => item.y < bar.y), down = dots.find(item => item.y > bar.y);
    if (up && down) { join(marks, [up, bar, down], '÷'); continue; }
    const cross = marks.find(item => item.text === '1' && straight(item) && near(item.x, bar.x, bar.width * 0.32)
      && near(item.y, bar.y, item.height * 0.32) && item.height > bar.width * 0.4 && item.height < bar.width * 2.1);
    if (cross) join(marks, [bar, cross], '+');
  }
  for (const slash of marks.filter(item => item.text === '/')) {
    const cross = marks.find(item => item.text === '?' && straight(item) && item.width > item.height * 0.32
      && near(item.x, slash.x, slash.width * 0.35) && near(item.y, slash.y, slash.height * 0.35)
      && near(item.height, slash.height, slash.height * 0.45));
    if (cross) join(marks, [slash, cross], '×');
  }
}

function splitDigits(marks: Mark[]) {
  for (const extra of marks.filter(item => item.text === '-' || item.text === '1')) {
    if (!marks.includes(extra)) continue;
    const top = extra.text === '-';
    const candidate = marks.find(item => item !== extra && item.height > 6 && item.width >= item.height * 0.23
      && near(item.x, extra.x, item.width * 0.61)
      && (top ? near(item.top, extra.y, item.height * 0.16) && extra.width < item.height * 1.15
        : near(item.y, extra.y, extra.height * 0.32) && item.height <= extra.height * 1.1));
    if (!candidate) continue;
    const result = digit([candidate, extra]);
    if (top ? ['5', '7'].includes(result) : result === '4') join(marks, [candidate, extra], result);
  }
}

function fractions(marks: Mark[]) {
  for (const bar of marks.filter(item => item.text === '-').sort((a, b) => b.width - a.width)) {
    const close = marks.filter(item => /^[0-9?]$/.test(item.text) && !dot(item)
      && near(item.x, bar.x, bar.width * 0.56) && item.width <= bar.width * 1.2);
    const above = close.filter(item => item.bottom <= bar.y + 1 && bar.y - item.bottom <= Math.max(item.height * 0.8, bar.width * 0.32));
    const below = close.filter(item => item.top >= bar.y - 1 && item.top - bar.y <= Math.max(item.height * 0.8, bar.width * 0.32));
    if (!above.length || !below.length) continue;
    const side = (group: Mark[]) => group.sort(leftFirst).map(item => item.text).join('');
    const result = join(marks, [bar, ...above, ...below], side(above) + '/' + side(below));
    result.y = bar.y;
  }
}

function equals(marks: Mark[]) {
  for (const bar of marks.filter(item => item.text === '-')) {
    if (!marks.includes(bar)) continue;
    const second = marks.find(item => item !== bar && item.text === '-' && near(item.x, bar.x, bar.width * 0.27)
      && near(item.width, bar.width, bar.width * 0.4) && near(item.y, bar.y, bar.width * 0.78)
      && Math.abs(item.y - bar.y) > bar.width * 0.12);
    if (second) join(marks, [bar, second], '=');
  }
}

function rows(marks: Mark[]): ReadLine[] {
  const groups: Mark[][] = [];
  for (const item of marks.sort((a, b) => b.height - a.height)) {
    const row = groups.find(([anchor]) => near(anchor.y, item.y, Math.max(5, anchor.height * 0.49)));
    if (row) row.push(item);
    else groups.push([item]);
  }
  return groups.sort(([a], [b]) => a.y - b.y).map(group => {
    const text = group.sort(leftFirst).map(item => item.text).join('');
    return { text, uncertain: text.includes('?') };
  });
}

/** Local draft only. Input is the 640 × 420 logical drawing, with both axes at the same scale. */
export function recognizeScratch(strokes: readonly ScratchStroke[]): ReadResult {
  const invalid = { text: '?', uncertain: true };
  if (strokes.length > 64 || strokes.reduce((total, stroke) => total + stroke.points.length, 0) > 1024 ||
    strokes.some(stroke => !stroke.points.length || stroke.points.some(({ x, y }) =>
      !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 640 || y < 0 || y > 420))) {
    return { ...invalid, lines: [invalid] };
  }
  const marks = strokes.map(stroke => {
    const trace = bounds(stroke.points);
    return { ...trace, text: read(trace) };
  });
  operators(marks);
  splitDigits(marks);
  fractions(marks);
  equals(marks);
  const lines = rows(marks);
  return { lines, text: lines.map(line => line.text).join('\n'), uncertain: lines.some(line => line.uncertain) };
}
