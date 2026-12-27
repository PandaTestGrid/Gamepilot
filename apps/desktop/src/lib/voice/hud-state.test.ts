import { describe, expect, it } from 'vitest';

import { DEFAULT_VOICE_HUD_SETTINGS, buildVoiceHudSnapshot, type VoiceHudSources } from './hud-state';

function sources(overrides: Partial<VoiceHudSources> = {}): VoiceHudSources {
  return {
    live: {
      active: false,
      phase: 'idle',
      activity: null,
      feedback: null,
      error: null,
      userText: '',
      assistantText: '',
      transcript: [],
    },
    http: {
      active: false,
      phase: 'listening',
      activity: null,
      feedback: null,
      liveText: '',
      listening: false,
      transcript: [],
    },
    chat: {
      busy: false,
      subtask: null,
      messages: [],
      tasks: { active: null, queue: [] },
    },
    voice: {
      recording: false,
      transcribing: false,
      continuous: false,
      liveText: '',
    },
    device: {
      activeId: 'windows:1',
      devices: [{ id: 'windows:1', uri: 'Windows:///?hwnd=1&post=global', kind: 'windows', status: 'connected' }],
    },
    ...overrides,
  };
}

describe('语音画面浮层状态', () => {
  it('实时直控：任务取用户目标，字幕取助手最新回复，并显示前台控制徽标', () => {
    const snapshot = buildVoiceHudSnapshot(sources({
      live: {
        active: true,
        phase: 'acting',
        activity: '正在执行',
        feedback: null,
        error: null,
        userText: '打开设置',
        assistantText: '好的',
        transcript: [
          { role: 'user', text: '打开设置' },
          { role: 'assistant', text: '好的' },
          { role: 'user', text: '再点一下' },
        ],
      },
    }));
    expect(snapshot).toMatchObject({
      mode: 'realtime',
      active: true,
      task: '再点一下',
      status: '正在执行',
      caption: '好的',
      listening: false,
      stop: 'stop',
      device: 'Windows 前台控制',
      notice: '',
    });
  });

  it('实时待命时沿用最新用户文字并显示正在听', () => {
    const snapshot = buildVoiceHudSnapshot(sources({
      live: {
        active: true,
        phase: 'listening',
        activity: null,
        feedback: null,
        error: null,
        userText: '返回桌面',
        assistantText: '',
        transcript: [{ role: 'user', text: '返回桌面' }],
      },
    }));
    expect(snapshot).toMatchObject({
      mode: 'realtime',
      task: '返回桌面',
      status: '正在听',
      caption: '',
      listening: true,
      stop: 'none',
    });
  });

  it('关闭对话气泡时快照仍保留最新对话供输入框显示，语音字幕仍保留', () => {
    const snapshot = buildVoiceHudSnapshot(
      sources({
        live: {
          active: true,
          phase: 'speaking',
          activity: null,
          feedback: null,
          error: null,
          userText: '打开设置',
          assistantText: '好的',
          transcript: [
            { role: 'user', text: '打开设置' },
            { role: 'assistant', text: '好的' },
          ],
        },
      }),
      { ...DEFAULT_VOICE_HUD_SETTINGS, bubbleEnabled: false },
    );
    expect(snapshot.bubble).toEqual({ role: 'assistant', text: '好的' });
    expect(snapshot.caption).toBe('好的');
    expect(snapshot.settings.bubbleEnabled).toBe(false);
  });

  it('关闭回复转字幕时不再向浮层输出助手字幕，任务与设置仍保留', () => {
    const snapshot = buildVoiceHudSnapshot(
      sources({
        live: {
          active: true,
          phase: 'listening',
          activity: null,
          feedback: null,
          error: null,
          userText: '打开设置',
          assistantText: '好的',
          transcript: [
            { role: 'user', text: '打开设置' },
            { role: 'assistant', text: '好的' },
          ],
        },
      }),
      { ...DEFAULT_VOICE_HUD_SETTINGS, captions: false, inkTool: 'marker', inkColor: 'blue', hasInk: true },
    );
    expect(snapshot.caption).toBe('');
    expect(snapshot.task).toBe('打开设置');
    expect(snapshot.settings).toMatchObject({ captions: false, inkTool: 'marker', inkColor: 'blue', hasInk: true });
  });

  it('超过 180 字的长回复不进入画面上字幕，任务仍然保留', () => {
    const snapshot = buildVoiceHudSnapshot(sources({
      live: {
        active: true,
        phase: 'listening',
        activity: null,
        feedback: null,
        error: null,
        userText: '解释一下',
        assistantText: '',
        transcript: [
          { role: 'user', text: '解释一下' },
          { role: 'assistant', text: '长'.repeat(181) },
        ],
      },
    }));
    expect(snapshot.caption).toBe('');
    expect(snapshot.task).toBe('解释一下');
  });

  it('HTTP 单工暂停时提供“继续”，并带出暂停原因', () => {
    const snapshot = buildVoiceHudSnapshot(sources({
      http: {
        active: true,
        phase: 'paused',
        activity: null,
        feedback: '需要确认下一步',
        liveText: '',
        listening: false,
        transcript: [
          { role: 'user', text: '打开设置' },
          { role: 'assistant', text: '已打开设置' },
        ],
      },
    }));
    expect(snapshot).toMatchObject({
      mode: 'http',
      active: true,
      task: '打开设置',
      status: '需要确认下一步',
      caption: '已打开设置',
      stop: 'resume',
      device: 'Windows 前台控制',
    });
  });

  it('HTTP 出错后即使会话已经停止也保留错误提示', () => {
    const snapshot = buildVoiceHudSnapshot(sources({
      http: {
        active: false,
        phase: 'error',
        activity: null,
        feedback: '未允许向 HTTP 模型发送画面',
        liveText: '',
        listening: false,
        transcript: [],
      },
    }));
    expect(snapshot).toMatchObject({
      mode: 'idle',
      active: false,
      stop: 'none',
      notice: '未允许向 HTTP 模型发送画面',
    });
  });

  it('Agent 前台控制：显示当前任务、子任务状态与最新助手消息', () => {
    const snapshot = buildVoiceHudSnapshot(sources({
      chat: {
        busy: true,
        subtask: '正在查找设置入口',
        messages: [
          { role: 'user', text: '打开设置' },
          { role: 'assistant', text: '正在处理' },
          { role: 'assistant', text: '已找到设置入口' },
        ],
        tasks: { active: { text: '打开设置并关闭蓝牙', stopping: false }, queue: [] },
      },
      device: {
        activeId: 'macos:2',
        devices: [{ id: 'macos:2', uri: 'Mac:///?wid=2&post=global', kind: 'remote', status: 'connected' }],
      },
    }));
    expect(snapshot).toMatchObject({
      mode: 'agent',
      active: true,
      task: '打开设置并关闭蓝牙',
      status: '正在查找设置入口',
      caption: '已找到设置入口',
      listening: false,
      stop: 'stop',
      device: 'macOS 前台控制',
    });
  });

  it('听写不进入控屏状态：浮层保持待命，只把正在说的话放进气泡', () => {
    const snapshot = buildVoiceHudSnapshot(sources({
      chat: {
        busy: false,
        subtask: null,
        messages: [],
        tasks: { active: null, queue: [] },
      },
      voice: { recording: true, transcribing: false, continuous: false, liveText: '帮我关掉这个窗口', lastDictation: '上一句' },
    }));
    expect(snapshot).toMatchObject({
      mode: 'idle',
      active: false,
      task: '',
      status: '待命',
      listening: false,
      stop: 'none',
      bubble: { role: 'user', text: '帮我关掉这个窗口' },
    });
    expect(buildVoiceHudSnapshot(sources()).stop).toBe('none');

    const finished = buildVoiceHudSnapshot(sources({
      voice: { recording: false, transcribing: false, continuous: false, liveText: '', lastDictation: '已识别的一句' },
    }));
    expect(finished).toMatchObject({
      mode: 'idle',
      active: false,
      listening: false,
      stop: 'none',
      bubble: { role: 'user', text: '已识别的一句' },
    });
  });

  it('实时对话气泡：HTTP 优先显示正在说的用户语音，之后切到最新助手回复', () => {
    const listening = buildVoiceHudSnapshot(sources({
      http: {
        active: true, phase: 'listening', activity: null, feedback: null,
        liveText: 'hello hello，帮我画出我的手机在哪', listening: true,
        transcript: [{ role: 'assistant', text: '上一轮回复' }],
      },
    }));
    expect(listening.bubble).toEqual({ role: 'user', text: 'hello hello，帮我画出我的手机在哪' });

    const replied = buildVoiceHudSnapshot(sources({
      http: {
        active: true, phase: 'listening', activity: null, feedback: null,
        liveText: '', listening: false,
        transcript: [{ role: 'user', text: '帮我画出我的手机在哪' }, { role: 'assistant', text: '已找到手机' }],
      },
    }));
    expect(replied.bubble).toEqual({ role: 'assistant', text: '已找到手机' });
  });

  it('实时对话气泡：直选取最新转写（含进行中的回复），Agent 取实时语音/最新消息，空闲为空', () => {
    const realtime = buildVoiceHudSnapshot(sources({
      live: {
        active: true, phase: 'speaking', activity: null, feedback: null, error: null,
        userText: '帮我打开设置', assistantText: '正在打开',
        transcript: [{ role: 'user', text: '帮我打开设置' }, { role: 'assistant', text: '正在打开' }],
      },
    }));
    expect(realtime.bubble).toEqual({ role: 'assistant', text: '正在打开' });

    const agentSpeaking = buildVoiceHudSnapshot(sources({
      voice: { recording: true, transcribing: false, continuous: false, liveText: '帮我关掉这个窗口' },
      chat: { busy: false, subtask: null, messages: [{ role: 'assistant', text: '上一条回复' }], tasks: { active: null, queue: [] } },
    }));
    expect(agentSpeaking.bubble).toEqual({ role: 'user', text: '帮我关掉这个窗口' });

    const agentMessage = buildVoiceHudSnapshot(sources({
      chat: {
        busy: true, subtask: null,
        messages: [{ role: 'user', text: '打开设置' }, { role: 'assistant', text: '好的' }],
        tasks: { active: { text: '打开设置', stopping: false }, queue: [] },
      },
    }));
    expect(agentMessage.bubble).toEqual({ role: 'assistant', text: '好的' });
    expect(buildVoiceHudSnapshot(sources()).bubble).toBeNull();
  });


  it('把 AI 标注原样放进快照，未提供时为空气泡数组', () => {
    const marks = [{ id: 'a', kind: 'stroke' as const, expiresAt: 123, points: [[10, 20], [30, 40]] as const, color: '#ff453a', width: 4, alpha: 1 }];
    expect(buildVoiceHudSnapshot(sources({ aiInk: { marks } })).aiInk).toBe(marks);
    expect(buildVoiceHudSnapshot(sources()).aiInk).toEqual([]);
  });

  it('桌面徽标区分前后台控制，非桌宠设备不冒充前台', () => {
    const desktop = (uri: string, id = 'windows:1') => ({
      activeId: id,
      devices: [{ id, uri, kind: 'windows', status: 'connected' }],
    });
    expect(buildVoiceHudSnapshot(sources({ device: desktop('Windows:///?hwnd=1&post=sync') })).device).toBe('Windows 后台控制');
    expect(buildVoiceHudSnapshot(sources({ device: desktop('Windows:///?hwnd=1&post=global') })).device).toBe('Windows 前台控制');
    expect(buildVoiceHudSnapshot(sources({ device: desktop('Windows:///?hwnd=1&post=hybrid') })).device).toBe('Windows 前台控制');
    const mac = (post: string) => ({ activeId: 'macos:2', devices: [{ id: 'macos:2', uri: `Mac:///?wid=2${post}`, kind: 'remote', status: 'connected' }] });
    expect(buildVoiceHudSnapshot(sources({ device: mac('') })).device).toBe('macOS 后台控制');
    expect(buildVoiceHudSnapshot(sources({ device: mac('&post=global') })).device).toBe('macOS 前台控制');
    const android = { activeId: 'android:1', devices: [{ id: 'android:1', uri: 'Android:///?serial=1', kind: 'android', status: 'connected' }] };
    expect(buildVoiceHudSnapshot(sources({ device: android })).device).toBe('Android');
  });
});
