import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { speakableText, speakReply, stopSpeaking } from '@/lib/voice/tts';

class FakeUtterance {
  text: string;
  lang = '';

  constructor(text: string) {
    this.text = text;
  }
}

const cancel = vi.fn();
const speak = vi.fn();

beforeEach(() => {
  cancel.mockReset();
  speak.mockReset();
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: { cancel, speak },
  });
  vi.stubGlobal('SpeechSynthesisUtterance', FakeUtterance);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('朗读回复', () => {
  it('去掉 Markdown/链接后再朗读', () => {
    expect(speakableText('**好了** 见 [文档](https://example.com) `code`')).toBe('好了 见 文档 code');
  });

  it('使用系统语音朗读并指定语言', () => {
    expect(speakReply('已经完成', 'zh')).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(speak).toHaveBeenCalledTimes(1);
    const utterance = speak.mock.calls[0]![0] as FakeUtterance;
    expect(utterance.text).toBe('已经完成');
    expect(utterance.lang).toBe('zh-CN');
  });

  it('空文本不朗读，stopSpeaking 会取消当前朗读', () => {
    expect(speakReply('   ')).toBe(false);
    expect(speak).not.toHaveBeenCalled();
    stopSpeaking();
    expect(cancel).toHaveBeenCalled();
  });
});
