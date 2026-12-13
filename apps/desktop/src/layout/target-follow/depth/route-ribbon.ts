import type { RouteResult } from './route-result';

/** Variable-width ribbon follows the computed path without spline corner-cutting.
 * Clip at the same safe grid; ribbon decoration cannot paint across blocked cells.
 */
export function routeRibbon(route: RouteResult, width: number, height: number): string {
  const points = route.points;
  if (points.length < 2) return '';
  const near = Math.max(.08, (route.perspective?.[0] ?? 1) + .08);
  const left: string[] = [], right: string[] = [];
  points.forEach(([x, y], i) => {
    const prev = points[Math.max(0, i - 1)]!, next = points[Math.min(points.length - 1, i + 1)]!;
    const dx = (next[0] - prev[0]) * width, dy = (next[1] - prev[1]) * height;
    const len = Math.hypot(dx, dy) || 1;
    const t = i / (points.length - 1);
    const scale = route.perspective?.[i] === undefined ? 1 - t * .8 : Math.min(1, Math.max(.12, (route.perspective[i] + .08) / near));
    const radius = width * .009 * scale;
    const nx = -dy / len * radius, ny = dx / len * radius;
    left.push(`${x * width + nx},${y * height + ny}`);
    right.push(`${x * width - nx},${y * height - ny}`);
  });
  return `M${left.join('L')}L${right.reverse().join('L')}Z`;
}
export function routeSafeClip(route: RouteResult, width: number, height: number): string {
  const grid = route.grid;
  if (!grid) return '';
  const cw = width / grid.width, ch = height / grid.height, paths: string[] = [];
  // One rectangle per horizontal run of safe cells, not one per cell: the browser re-parses
  // this clip on every update, and a 80x45 grid is thousands of subpaths cell by cell.
  for (let y = 0; y < grid.height; y += 1) {
    for (let x = 0; x < grid.width;) {
      if (!grid.safe[y * grid.width + x]) { x += 1; continue; }
      let end = x;
      while (end < grid.width && grid.safe[y * grid.width + end]) end += 1;
      paths.push(`M${x * cw},${y * ch}h${(end - x) * cw}v${ch}h${-(end - x) * cw}Z`);
      x = end;
    }
  }
  return paths.join('');
}
