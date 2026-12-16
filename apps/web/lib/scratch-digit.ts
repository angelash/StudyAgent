import type { DrawingPoint } from '@study-agent/contracts';

type Point = DrawingPoint;
export type Trace = {
  x: number; y: number; width: number; height: number;
  left: number; top: number; right: number; bottom: number;
  points: Point[]; length: number;
};
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

export function bounds(points: Point[]): Trace {
  const xs = points.map(p => p.x), ys = points.map(p => p.y);
  const left = Math.min(...xs), top = Math.min(...ys), right = Math.max(...xs), bottom = Math.max(...ys);
  const length = points.reduce((sum, point, i) => sum + (i ? distance(point, points[i - 1]) : 0), 0);
  return { left, top, right, bottom, width: right - left, height: bottom - top,
    x: (left + right) / 2, y: (top + bottom) / 2, points, length };
}

// Sample along the ink, not by event count. A pause or a fast pen movement should not dominate the shape.
function samples(trace: Trace, frame: Trace): Point[] {
  const { points, length } = trace;
  const result: Point[] = [];
  let segment = 1, start = 0;
  for (let i = 0; i <= 28; i++) {
    const target = length * i / 28;
    while (segment < points.length - 1 && start + distance(points[segment - 1], points[segment]) < target) {
      start += distance(points[segment - 1], points[segment++]);
    }
    const a = points[segment - 1], b = points[segment] ?? a;
    const t = (target - start) / (distance(a, b) || 1);
    result.push({
      x: 0.7 * (a.x + (b.x - a.x) * t - frame.left) / Math.max(frame.width, 1),
      y: (a.y + (b.y - a.y) * t - frame.top) / Math.max(frame.height, 1),
    });
  }
  return result;
}

// Small, authored reference paths in a 7 by 10 grid. These are geometry rules, not an OCR model.
const shapes: [string, number[]][] = [
  ['0', [4,0, 2,0, 0,2, 0,7, 1,9, 3,10, 5,10, 7,8, 7,3, 6,1, 4,0]],
  ['0', [4,0, 2,1, 0,4, 0,8, 2,10, 5,10, 7,7, 7,3, 6,1, 4,0]],
  ['1', [0,3, 3,0, 3,10]],
  ['1', [0,2, 3,0, 3,10, 0,10, 6,10]],
  ['2', [0,2, 1,1, 3,0, 5,0, 7,2, 7,3, 6,5, 0,10, 7,10]],
  ['2', [0,2, 2,0, 5,0, 7,2, 6,5, 1,9, 0,10, 0,9, 2,8, 7,10]],
  ['3', [0,1, 2,0, 5,0, 7,2, 6,4, 3,5, 6,5, 7,7, 6,9, 4,10, 1,10, 0,9]],
  ['3', [0,0, 7,0, 3,4, 6,5, 7,7, 6,9, 3,10, 0,9]],
  ['4', [5,10, 5,0, 0,7, 7,7]],
  ['4', [1,0, 0,6, 7,6, 5,6, 5,2, 5,10]],
  ['5', [7,0, 1,0, 0,5, 2,4, 5,4, 7,6, 7,8, 5,10, 2,10, 0,9]],
  ['5', [7,0, 0,0, 0,4, 5,4, 7,5, 7,8, 5,10, 1,10, 0,9]],
  ['6', [6,0, 4,0, 2,1, 0,4, 0,8, 2,10, 5,10, 7,8, 7,6, 5,5, 2,5, 0,7]],
  ['6', [6,0, 3,2, 1,5, 0,7, 1,9, 3,10, 6,9, 7,7, 6,5, 3,5, 1,6]],
  ['7', [0,0, 7,0, 2,10]],
  ['7', [0,1, 0,0, 7,0, 4,5, 3,10]],
  ['8', [4,5, 1,3, 1,1, 3,0, 5,0, 7,2, 6,4, 1,6, 0,8, 2,10, 5,10, 7,8, 6,6, 4,5]],
  ['9', [6,4, 4,5, 1,5, 0,3, 1,1, 3,0, 6,0, 7,3, 6,7, 4,10]],
  ['9', [7,3, 5,5, 2,5, 0,4, 0,2, 2,0, 5,0, 7,2, 7,10]],
];
const references = shapes.map(([digit, path]) => {
  const frame = bounds(Array.from({ length: path.length / 2 }, (_, i) => ({ x: path[i * 2], y: path[i * 2 + 1] })));
  return { digit, samples: samples(frame, frame) };
});

// Bidirectional nearest distances tolerate a reversed path, a different start on a loop and a separate top stroke on 5.
function deviation(a: Point[], b: Point[]) {
  let sum = 0, worst = 0;
  for (const point of a) {
    let nearest = Infinity;
    for (const other of b) {
      const dx = point.x - other.x, dy = point.y - other.y;
      nearest = Math.min(nearest, dx * dx + dy * dy);
    }
    sum += nearest;
    worst = Math.max(worst, nearest);
  }
  return 0.8 * Math.sqrt(sum / a.length) + 0.2 * Math.sqrt(worst);
}

export function digit(paths: Trace[]): string {
  const frame = paths.length === 1 ? paths[0] : bounds(paths.flatMap(path => path.points));
  const ratio = frame.width / frame.height, travel = paths.reduce((sum, path) => sum + path.length, 0) / frame.height;
  if (frame.height < 6 || ratio < 0.13 || ratio > 1.35 || travel > 5.4) return '?';
  const cloud = paths.flatMap(path => samples(path, frame));
  const scores = new Map<string, number>();
  for (const reference of references) {
    const key = reference.digit;
    if (key === '1' ? ratio > 0.66 : ratio < 0.26) continue;
    const score = (deviation(cloud, reference.samples) + deviation(reference.samples, cloud)) / 2;
    scores.set(key, Math.min(scores.get(key) ?? Infinity, score));
  }
  const [best, next] = [...scores].sort((a, b) => a[1] - b[1]);
  if (!best || best[1] > 0.103 || (next && next[1] - best[1] < 0.012)) return '?';
  return best[0];
}

export function straight(trace: Trace) {
  const start = trace.points[0], end = trace.points[trace.points.length - 1];
  const span = distance(start, end);
  if (span < 5 || trace.length > span * 1.18) return false;
  return trace.points.every(p => Math.abs((p.x - start.x) * (end.y - start.y) - (p.y - start.y) * (end.x - start.x)) <= 0.11 * span * span);
}
