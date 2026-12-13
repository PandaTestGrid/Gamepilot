import { MARK_COLORS } from './types';

/** Keep category colors stable as boxes are added, removed, or renamed. */
export function createClassColors(): (label: string) => string {
  const colors = new Map<string, string>();
  return (label) => {
    const key = label.trim();
    const existing = colors.get(key);
    if (existing) return existing;
    const index = colors.size;
    const color = MARK_COLORS[index] ?? `hsl(${((index - MARK_COLORS.length) * 137.508 + 15) % 360} 75% 68%)`;
    colors.set(key, color);
    return color;
  };
}
