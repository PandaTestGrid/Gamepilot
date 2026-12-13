/** 默认只用本地时分秒六位数字；同秒或跨天重名时追加数字，保留旧素材。 */
export function recordingTimeLabel(existing: readonly string[], now = new Date()): string {
  const pad = (value: number): string => String(value).padStart(2, '0');
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return uniqueRecordingLabel(time, existing);
}

/** 节点录制创建独立素材，不能用已有名称覆盖其它节点的截图。 */
export function uniqueRecordingLabel(label: string, existing: readonly string[]): string {
  const base = label.trim();
  const used = new Set(existing);
  if (!base || !used.has(base)) return base;
  const separator = /^\d+$/.test(base) ? '' : '_';
  let suffix = 2;
  // 引擎限制识别器名称最长 48 字符；数字时间名的冲突后缀也只用数字。
  const candidateFor = (value: number): string =>
    `${base.slice(0, 48 - String(value).length - separator.length)}${separator}${value}`;
  let candidate = candidateFor(suffix);
  while (used.has(candidate)) {
    suffix += 1;
    candidate = candidateFor(suffix);
  }
  return candidate;
}
