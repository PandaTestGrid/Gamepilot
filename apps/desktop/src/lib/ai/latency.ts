/** AI 会话分段耗时：本地 JSONL（最多保留最近 200 条），用于排查慢在哪。 */

export type TimingKind = 'model' | 'tool' | 'confirm' | 'capture';

export interface TimingEntry {
  readonly ts: number;
  readonly kind: TimingKind;
  readonly ms: number;
  readonly label: string;
}

const STORAGE_KEY = 'gamepilot.ai-timing.v1';
const MAX_LINES = 200;

export function recordTiming(kind: TimingKind, ms: number, label = ''): void {
  try {
    const entry: TimingEntry = {
      ts: Date.now(),
      kind,
      ms: Math.max(0, Math.round(ms)),
      label,
    };
    const previous = window.localStorage.getItem(STORAGE_KEY) ?? '';
    const lines = previous.split('\n').filter(Boolean);
    lines.push(JSON.stringify(entry));
    if (lines.length > MAX_LINES) {
      lines.splice(0, lines.length - MAX_LINES);
    }
    window.localStorage.setItem(STORAGE_KEY, lines.join('\n'));
  } catch {
    // 埋点失败不影响会话
  }
}

export function loadTimings(): TimingEntry[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY) ?? '';
    const entries: TimingEntry[] = [];
    for (const line of raw.split('\n')) {
      if (!line.trim()) {
        continue;
      }
      try {
        const value = JSON.parse(line) as Partial<TimingEntry>;
        if (
          typeof value.kind === 'string' &&
          typeof value.ms === 'number' &&
          typeof value.ts === 'number'
        ) {
          entries.push({
            ts: value.ts,
            kind: value.kind,
            ms: value.ms,
            label: typeof value.label === 'string' ? value.label : '',
          });
        }
      } catch {
        // 跳过坏行
      }
    }
    return entries;
  } catch {
    return [];
  }
}
