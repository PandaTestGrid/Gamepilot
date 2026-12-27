import { describe, expect, it } from 'vitest';

import { redactSecrets } from '@/lib/ai/redact';

describe('错误脱敏', () => {
  it('替换已知密钥与常见 token 形状', () => {
    const text = 'bad key sk-1234567890abcdef, Authorization: Bearer abcdefghijklmnop, api_key=mysecretvalue';
    const redacted = redactSecrets(text, ['mysecretvalue']);
    expect(redacted).not.toContain('sk-1234567890abcdef');
    expect(redacted).not.toContain('abcdefghijklmnop');
    expect(redacted).not.toContain('mysecretvalue');
    expect(redacted).toContain('Bearer ***');
  });
});
