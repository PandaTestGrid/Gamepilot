import { beforeEach, describe, expect, it, vi } from 'vitest';

import { confirmAction } from '@/stores/confirm.store';
import {
  conversationHasImages,
  egressHost,
  ensureEgressConsent,
  grantEgressConsent,
  hasEgressConsent,
} from '@/lib/ai/egress-consent';

vi.mock('@/stores/confirm.store', () => ({
  confirmAction: vi.fn(),
}));

beforeEach(() => {
  window.localStorage.clear();
  vi.mocked(confirmAction).mockReset();
});

describe('AI 外发同意', () => {
  it('解析服务 host、按服务与类型分别记忆', () => {
    expect(egressHost('https://tokenapi.example.com/v1')).toBe('tokenapi.example.com');
    grantEgressConsent('https://tokenapi.example.com/v1', 'screen');
    expect(hasEgressConsent('https://tokenapi.example.com/other', 'screen')).toBe(true);
    expect(hasEgressConsent('https://tokenapi.example.com', 'audio')).toBe(false);
    expect(hasEgressConsent('https://other.example.com', 'screen')).toBe(false);
  });

  it('首次发送画面/语音要确认，允许后不再问', async () => {
    vi.mocked(confirmAction).mockResolvedValue(true);

    await expect(ensureEgressConsent('https://api.example.com/v1', 'screen', 'control')).resolves.toBe(true);
    expect(confirmAction).toHaveBeenCalledTimes(1);
    await expect(ensureEgressConsent('https://api.example.com/v1', 'screen', 'control')).resolves.toBe(true);
    expect(confirmAction).toHaveBeenCalledTimes(1);
    await expect(ensureEgressConsent('https://api.example.com/v1', 'audio', 'control')).resolves.toBe(true);
    expect(confirmAction).toHaveBeenCalledTimes(2);
  });

  it('完全权限自动允许外发，不弹窗也不记成已同意', async () => {
    await expect(ensureEgressConsent('https://api.example.com/v1', 'screen', 'full')).resolves.toBe(true);
    expect(confirmAction).not.toHaveBeenCalled();
    expect(hasEgressConsent('https://api.example.com/v1', 'screen')).toBe(false);
  });

  it('拒绝时不记住', async () => {
    vi.mocked(confirmAction).mockResolvedValue(false);
    await expect(ensureEgressConsent('https://api.example.com', 'audio', 'readonly')).resolves.toBe(false);
    expect(hasEgressConsent('https://api.example.com', 'audio')).toBe(false);
  });

  it('识别会话里的截图消息', () => {
    expect(conversationHasImages([{ content: '文本' }])).toBe(false);
    expect(
      conversationHasImages([
        {
          content: [
            { type: 'text', text: '画面' },
            { type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } },
          ],
        },
      ]),
    ).toBe(true);
  });
});
