import { beforeEach, describe, expect, it } from 'vitest';

import { useVoiceHudStore } from './voiceHud.store';

beforeEach(() => {
  window.localStorage.clear();
  useVoiceHudStore.setState({
    visible: false,
    captions: true,
    bubbleEnabled: true,
    drawerOpen: false,
    inkEnabled: false,
    inkTool: 'pen',
    inkColor: 'red',
    hasInk: false,
  });
});

describe('语音浮层偏好', () => {
  it('显示、回复字幕、画笔工具与颜色会持久化，非法值被忽略', () => {
    const store = useVoiceHudStore.getState();
    store.setVisible(true);
    store.setCaptions(false);
    store.setBubbleEnabled(false);
    store.setInkTool('marker');
    store.setInkColor('blue');
    store.setInkTool('crayon' as never);
    store.setInkColor('pink');
    expect(useVoiceHudStore.getState()).toMatchObject({
      visible: true,
      captions: false,
      bubbleEnabled: false,
      inkTool: 'marker',
      inkColor: 'blue',
    });
    expect(window.localStorage.getItem('gamepilot.voice-hud.v1')).toBe('1');
    expect(window.localStorage.getItem('gamepilot.voice-hud.captions.v1')).toBe('0');
    expect(window.localStorage.getItem('gamepilot.voice-hud.bubble.v1')).toBe('0');
    expect(window.localStorage.getItem('gamepilot.voice-hud.ink-tool.v1')).toBe('marker');
    expect(window.localStorage.getItem('gamepilot.voice-hud.ink-color.v1')).toBe('blue');
  });

  it('隐藏浮层会收起抽屉并退出画画/墨迹状态，但保留画笔与字幕偏好', () => {
    useVoiceHudStore.setState({ captions: false, bubbleEnabled: false, inkTool: 'marker', inkColor: 'green' });
    useVoiceHudStore.getState().setVisible(true);
    useVoiceHudStore.setState({ drawerOpen: true, inkEnabled: true, hasInk: true });
    useVoiceHudStore.getState().setVisible(false);
    expect(useVoiceHudStore.getState()).toMatchObject({
      visible: false,
      drawerOpen: false,
      inkEnabled: false,
      hasInk: false,
      captions: false,
      bubbleEnabled: false,
      inkTool: 'marker',
      inkColor: 'green',
    });
    expect(window.localStorage.getItem('gamepilot.voice-hud.v1')).toBe('0');
  });
});
