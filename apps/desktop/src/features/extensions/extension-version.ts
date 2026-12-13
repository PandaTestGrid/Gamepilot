/** Compare dotted release versions; prerelease suffixes sort before the release. */
export function compareExtensionVersions(left: string, right: string): number {
  const parse = (value: string): { core: number[]; pre: string } => {
    const [core = '', pre = ''] = value.trim().replace(/^v/i, '').split('-', 2);
    return { core: core.split('.').map((part) => { const n = Number.parseInt(part, 10); return Number.isFinite(n) ? n : 0; }), pre };
  };
  const a = parse(left);
  const b = parse(right);
  for (let index = 0; index < Math.max(a.core.length, b.core.length); index += 1) {
    const diff = (a.core[index] ?? 0) - (b.core[index] ?? 0);
    if (diff) return diff;
  }
  if (!a.pre && b.pre) return 1;
  if (a.pre && !b.pre) return -1;
  return a.pre.localeCompare(b.pre);
}
export function isNewerExtensionVersion(candidate: string, current: string): boolean {
  return compareExtensionVersions(candidate, current) > 0;
}
