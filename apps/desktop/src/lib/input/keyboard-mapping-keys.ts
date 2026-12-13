/** Shared keyboard-binding format. Movement keys belong exclusively to the joystick. */
export function isMovementKey(key: string): boolean {
  return /^(?:w|a|s|d|arrowup|arrowdown|arrowleft|arrowright)$/i.test(key);
}

/** 四方向键位（摇杆 / 镜头各一套，可改）。 */
export interface DirectionKeys {
  readonly up: string;
  readonly left: string;
  readonly down: string;
  readonly right: string;
}

export const DEFAULT_JOYSTICK_KEYS: DirectionKeys = { up: 'w', left: 'a', down: 's', right: 'd' };
export const DEFAULT_CAMERA_KEYS: DirectionKeys = {
  up: 'arrowup',
  left: 'arrowleft',
  down: 'arrowdown',
  right: 'arrowright',
};

/**
 * 方向键捕获：比 `normalizeMappingKey` 更宽松——方向键/字母/数字/空格/修饰键都能用。
 * 摇杆和镜头各自绑四个方向，所以允许方向键（`normalizeMappingKey` 会拒绝）。
 */
export function normalizeDirectionKey(key: string): string | null {
  const lower = key.toLowerCase();
  if (lower === ' ' || lower === 'space' || lower === 'spacebar') return ' ';
  if (/^arrow(?:up|down|left|right)$/.test(lower)) return lower;
  if (/^[a-z0-9]$/.test(lower)) return lower;
  if (/^(?:shift|alt|tab|f[1-9]|f1[0-2])$/.test(lower)) return lower;
  if (lower === 'ctrl' || lower === 'control') return 'control';
  return null;
}

/** 方向键显示名（箭头用符号，按键用大写）。 */
export function directionKeyLabel(key: string): string {
  switch (key) {
    case ' ':
      return 'Space';
    case 'control':
      return 'Ctrl';
    case 'shift':
      return 'Shift';
    case 'alt':
      return 'Alt';
    case 'tab':
      return 'Tab';
    case 'arrowup':
      return '↑';
    case 'arrowdown':
      return '↓';
    case 'arrowleft':
      return '←';
    case 'arrowright':
      return '→';
    default:
      return key.toUpperCase();
  }
}

/** A bindable single key, or null for reserved/unsupported keys (never a chord). */
export function normalizeMappingKey(key: string): string | null {
  const lower = key.toLowerCase();
  if (lower === ' ' || lower === 'space' || lower === 'spacebar') {
    return ' ';
  }
  if (isMovementKey(lower)) {
    return null;
  }
  if (lower === 'ctrl' || lower === 'control') {
    return 'control';
  }
  if (/^(?:shift|alt|tab|f[1-9]|f1[0-2])$/.test(lower)) {
    return lower;
  }
  // Exclude control characters, named keys (including Meta/Escape), and chords.
  return Array.from(lower).length === 1 && !/\s|\p{C}/u.test(lower) ? lower : null;
}

/** Human-readable label; unknown/reserved values remain visible rather than disappearing. */
export function mappingKeyLabel(key: string): string {
  const normalized = normalizeMappingKey(key);
  switch (normalized) {
    case ' ':
      return 'Space';
    case 'shift':
      return 'Shift';
    case 'control':
      return 'Ctrl';
    case 'alt':
      return 'Alt';
    case 'tab':
      return 'Tab';
    default:
      return normalized?.toUpperCase() ?? key;
  }
}
