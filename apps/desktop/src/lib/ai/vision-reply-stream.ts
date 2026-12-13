/** Preview only the top-level JSON reply string; never parse or publish partial boxes. */
export function previewVisionReply(source: string): string {
  let depth = 0;
  let index = 0;
  while (index < source.length) {
    const char = source[index];
    if (char === '{' || char === '[') depth += 1;
    else if (char === '}' || char === ']') depth -= 1;
    else if (char === '"') {
      const start = index;
      index += 1;
      while (index < source.length) {
        if (source[index] === '\\') index += 2;
        else if (source[index] === '"') break;
        else index += 1;
      }
      if (index >= source.length) return '';
      if (depth === 1 && source.slice(start, index + 1) === '"reply"') {
        const suffix = source.slice(index + 1);
        const value = /^\s*:\s*"/.exec(suffix);
        if (value) return decodePartialString(suffix.slice(value[0].length));
      }
    }
    index += 1;
  }
  return '';
}

function decodePartialString(value: string): string {
  let text = '';
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index]!;
    if (char === '"') break;
    if (char !== '\\') {
      text += char;
      continue;
    }
    const escape = value[++index];
    if (!escape) break;
    if (escape === 'u') {
      const hex = value.slice(index + 1, index + 5);
      if (!/^[0-9a-f]{4}$/i.test(hex)) break;
      text += String.fromCharCode(parseInt(hex, 16));
      index += 4;
    } else {
      const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' };
      if (!(escape in escapes)) break;
      text += escapes[escape];
    }
  }
  // A split Unicode surrogate pair must not flash a replacement character.
  return text.replace(/[\uD800-\uDBFF]$/, '');
}
