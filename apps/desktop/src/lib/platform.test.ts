import { describe, expect, it } from 'vitest';

import { isMacOS } from '@/lib/platform';

describe('isMacOS', () => {
  it('认得出 WKWebView 的 macOS UA', () => {
    expect(
      isMacOS('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)'),
    ).toBe(true);
  });

  it('Windows 和空 UA 不算 macOS', () => {
    expect(isMacOS('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36')).toBe(false);
    expect(isMacOS('')).toBe(false);
  });
});
