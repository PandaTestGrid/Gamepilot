import { beforeEach, describe, expect, it } from 'vitest';

import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';

beforeEach(() => {
  window.localStorage.clear();
  useVoiceModelStore.setState({ protocol: 'realtime' });
});

describe('语音协议设置', () => {
  it('默认走实时模型，切换 HTTP LLM 后持久化', () => {
    expect(useVoiceModelStore.getState().protocol).toBe('realtime');
    useVoiceModelStore.getState().setProtocol('http');
    expect(window.localStorage.getItem('gamepilot.voice-model.protocol.v1')).toBe('http');
    expect(useVoiceModelStore.getState().protocol).toBe('http');
    expect(useDualBrainStore.getState().enabled).toBe(true);
    useDualBrainStore.getState().setEnabled(false);
    useVoiceModelStore.getState().setProtocol('realtime');
    expect(useDualBrainStore.getState().enabled).toBe(false);
  });
});
