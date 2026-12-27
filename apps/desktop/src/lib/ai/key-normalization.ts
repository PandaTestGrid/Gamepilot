/** Platform-aware aliases for the generic key names emitted by language models. */
export function normalizePressKey(deviceKind: string | undefined, key: string): string {
  const normalized = key.trim().toLowerCase();
  if (deviceKind === 'windows') return normalized;
  const aliases: Readonly<Record<string, string>> = {
    backspace: 'delete',
    del: 'delete',
    return: 'enter',
    escape: 'back',
    esc: 'back',
  };
  return aliases[normalized] ?? normalized;
}
