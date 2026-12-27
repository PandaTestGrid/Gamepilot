/** 错误/日志脱敏：替换已知 Key 与常见 token 形状。 */

export function redactSecrets(text: string, secrets: readonly string[] = []): string {
  let out = text;
  for (const secret of secrets) {
    const value = secret.trim();
    if (value.length < 6) {
      continue;
    }
    out = out.split(value).join('***');
  }
  out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-***');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, 'Bearer ***');
  out = out.replace(
    /(\b(?:api[_-]?key|authorization|access[_-]?token|token)\b\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{8,}/gi,
    '$1***',
  );
  return out;
}
