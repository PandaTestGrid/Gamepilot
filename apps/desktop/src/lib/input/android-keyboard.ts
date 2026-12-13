/** DOM physical keys → Android KeyEvent constants (not text batching). */
const NAMED: Readonly<Record<string, number>> = {
  ArrowUp: 19,
  ArrowDown: 20,
  ArrowLeft: 21,
  ArrowRight: 22,
  Enter: 66,
  NumpadEnter: 160,
  Escape: 111,
  Backspace: 67,
  Delete: 112,
  Tab: 61,
  Space: 62,
  ShiftLeft: 59,
  ShiftRight: 60,
  ControlLeft: 113,
  ControlRight: 114,
  AltLeft: 57,
  AltRight: 58,
  MetaLeft: 117,
  MetaRight: 118,
  CapsLock: 115,
  Home: 122,
  End: 123,
  PageUp: 92,
  PageDown: 93,
  Insert: 124,
  Minus: 69,
  Equal: 70,
  BracketLeft: 71,
  BracketRight: 72,
  Backslash: 73,
  Semicolon: 74,
  Quote: 75,
  Backquote: 68,
  Comma: 55,
  Period: 56,
  Slash: 76,
  NumpadAdd: 157,
  NumpadSubtract: 156,
  NumpadMultiply: 155,
  NumpadDivide: 154,
  NumpadDecimal: 158,
  NumLock: 143,
  ScrollLock: 116,
  Pause: 121,
};

export function androidKeycode(event: Pick<KeyboardEvent, 'code' | 'key'>): number | null {
  if (NAMED[event.code] !== undefined) return NAMED[event.code]!;
  if (/^Key[A-Z]$/.test(event.code)) return 29 + event.code.charCodeAt(3) - 65;
  if (/^Digit[0-9]$/.test(event.code)) return 7 + Number(event.code.slice(5));
  if (/^Numpad[0-9]$/.test(event.code)) return 144 + Number(event.code.slice(6));
  if (/^F([1-9]|1[0-2])$/.test(event.code)) return 130 + Number(event.code.slice(1));
  const fallback: Readonly<Record<string, number>> = {
    Enter: 66,
    Escape: 111,
    Backspace: 67,
    Delete: 112,
    Tab: 61,
    ' ': 62,
    Shift: 59,
    Control: 113,
    Alt: 57,
    ArrowUp: 19,
    ArrowDown: 20,
    ArrowLeft: 21,
    ArrowRight: 22,
  };
  return fallback[event.key] ?? null;
}

export function androidMetaState(
  event: Pick<KeyboardEvent, 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>,
): number {
  return (
    (event.shiftKey ? 1 : 0) |
    (event.altKey ? 2 : 0) |
    (event.ctrlKey ? 0x1000 : 0) |
    (event.metaKey ? 0x10000 : 0)
  );
}
