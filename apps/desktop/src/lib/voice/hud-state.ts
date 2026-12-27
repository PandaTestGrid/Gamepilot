/** Pure state projection and message protocol for the on-screen voice companion bar. */
import { devicePlatform } from '@/lib/ai/live-device-tools';

import type { AiInkMark } from './ai-ink';
import { DEFAULT_INK_COLOR, DEFAULT_INK_TOOL, type InkTool } from './ink';

export const VOICE_HUD_CHANNEL = 'gamepilot:voice-hud';
/** Mirrors the reference: only short replies are routed to on-screen captions. */
const REPLY_CAPTION_LIMIT = 180;

export type VoiceHudMode = 'idle' | 'realtime' | 'http' | 'agent';
export type VoiceHudStop = 'none' | 'stop' | 'resume';

export interface VoiceHudSettings {
  /** Route short assistant replies into the bar's inline caption; when off, show task/status only. */
  readonly captions: boolean;
  /** Show the draggable live dialogue bubble; when off, only the bar remains. */
  readonly bubbleEnabled: boolean;
  readonly drawerOpen: boolean;
  readonly inkEnabled: boolean;
  readonly inkTool: InkTool;
  readonly inkColor: string;
  readonly hasInk: boolean;
}

export const DEFAULT_VOICE_HUD_SETTINGS: VoiceHudSettings = {
  captions: true,
  bubbleEnabled: true,
  drawerOpen: false,
  inkEnabled: false,
  inkTool: DEFAULT_INK_TOOL,
  inkColor: DEFAULT_INK_COLOR,
  hasInk: false,
};

export interface VoiceHudBubble {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

export interface VoiceHudSnapshot {
  readonly mode: VoiceHudMode;
  readonly active: boolean;
  /** Latest user goal / voice task; empty when no task is known. */
  readonly task: string;
  /** Human-readable current phase or tool activity. */
  readonly status: string;
  /** Latest assistant caption; the overlay falls back to status when empty. */
  readonly caption: string;
  readonly listening: boolean;
  /** Whether the overlay offers Stop (or Resume when paused). */
  readonly stop: VoiceHudStop;
  /** Active desktop target, e.g. `Windows 前台控制`; empty for non-desktop targets. */
  readonly device: string;
  /** Error from the active session, if any. */
  readonly notice: string;
  /** Overlay chrome preferences (captions, ink drawer, drawing mode, palette). */
  readonly settings: VoiceHudSettings;
  /** Latest live dialogue utterance: shown in the bubble when enabled, or in the bar input when the bubble is off. */
  readonly bubble: VoiceHudBubble | null;
  /** AI-drawn screen marks (pixel coords relative to the ink overlay). */
  readonly aiInk: readonly AiInkMark[];
}

export interface VoiceHudTranscriptEntry {
  readonly role: string;
  readonly text: string;
}

export interface VoiceHudLiveSource {
  readonly active: boolean;
  readonly phase: string;
  readonly activity: string | null;
  readonly feedback: string | null;
  readonly error: string | null;
  readonly userText: string;
  readonly assistantText: string;
  readonly transcript: readonly VoiceHudTranscriptEntry[];
}

export interface VoiceHudHttpSource {
  readonly active: boolean;
  readonly phase: string;
  readonly activity: string | null;
  readonly feedback: string | null;
  readonly liveText: string;
  readonly listening: boolean;
  readonly transcript: readonly VoiceHudTranscriptEntry[];
}

export interface VoiceHudChatSource {
  readonly busy: boolean;
  readonly subtask: string | null;
  readonly messages: readonly { readonly role: string; readonly text: string }[];
  readonly tasks: {
    readonly active: { readonly text: string; readonly stopping: boolean } | null;
    readonly queue: readonly unknown[];
  };
}

export interface VoiceHudVoiceSource {
  readonly recording: boolean;
  readonly transcribing: boolean;
  readonly continuous: boolean;
  readonly liveText: string;
  /** Latest finished dictation transcript; shown in the bubble until the input is sent. */
  readonly lastDictation?: string;
}

export interface VoiceHudAiInkSource {
  readonly marks: readonly AiInkMark[];
}

export interface VoiceHudDeviceSource {
  readonly activeId: string;
  readonly devices: readonly {
    readonly id: string;
    readonly uri: string;
    readonly kind: string;
    readonly status: string;
  }[];
}

export interface VoiceHudSources {
  readonly live: VoiceHudLiveSource;
  readonly http: VoiceHudHttpSource;
  readonly chat: VoiceHudChatSource;
  readonly voice: VoiceHudVoiceSource;
  readonly device: VoiceHudDeviceSource;
  readonly aiInk?: VoiceHudAiInkSource;
}

export type VoiceHudAction =
  | { readonly type: 'submit'; readonly text: string }
  | { readonly type: 'stop' }
  | { readonly type: 'close' }
  | { readonly type: 'toggle-drawer' }
  | { readonly type: 'toggle-draw' }
  | { readonly type: 'set-ink-tool'; readonly tool: InkTool }
  | { readonly type: 'set-ink-color'; readonly color: string }
  | { readonly type: 'clear-ink' }
  | { readonly type: 'toggle-captions' }
  | { readonly type: 'toggle-bubble' };

export type VoiceHudMessage =
  | { readonly kind: 'request' }
  | { readonly kind: 'state'; readonly seq: number; readonly snapshot: VoiceHudSnapshot }
  | { readonly kind: 'action'; readonly id: string; readonly action: VoiceHudAction }
  | { readonly kind: 'ack'; readonly id: string; readonly ok: boolean; readonly message?: string }
  | { readonly kind: 'ink-has'; readonly hasInk: boolean }
  | { readonly kind: 'ink-clear' };

function clip(text: string, limit: number): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

export function isVoiceHudMessage(value: unknown): value is VoiceHudMessage {
  if (!value || typeof value !== 'object') return false;
  const kind = (value as { readonly kind?: unknown }).kind;
  return kind === 'request' || kind === 'state' || kind === 'action' || kind === 'ack'
    || kind === 'ink-has' || kind === 'ink-clear';
}

function lastRoleText(entries: readonly VoiceHudTranscriptEntry[], role: string): string {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.role === role && entry.text.trim()) return entry.text.trim();
  }
  return '';
}

function lastMessageText(entries: readonly { readonly role: string; readonly text: string }[], role: string): string {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.role === role && entry.text.trim()) return entry.text.trim();
  }
  return '';
}

function phaseLabel(phase: string, listening: boolean): string {
  switch (phase) {
    case 'connecting':
      return '连接中';
    case 'queued':
      return '排队中';
    case 'thinking':
      return '思考中';
    case 'acting':
      return '执行中';
    case 'speaking':
      return '播报中';
    case 'paused':
      return '已暂停';
    case 'error':
      return '出错';
    case 'listening':
      return listening ? '正在听' : '待命';
    default:
      return '待命';
  }
}

function bubbleOf(role: VoiceHudBubble['role'], text: string): VoiceHudBubble | null {
  const clean = text.trim();
  return clean ? { role, text: clip(clean, 500) } : null;
}

function lastBubble(entries: readonly { readonly role: string; readonly text: string }[]): VoiceHudBubble | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (!entry || (entry.role !== 'user' && entry.role !== 'assistant')) continue;
    const bubble = bubbleOf(entry.role, entry.text);
    if (bubble) return bubble;
  }
  return null;
}

function desktopBadge(device: VoiceHudDeviceSource): string {
  const current = device.devices.find((item) => item.id === device.activeId);
  if (!current || current.status !== 'connected') return '';
  const platform = devicePlatform(current);
  if (platform === 'windows' || platform === 'macos') {
    const query = current.uri.split('?')[1] ?? '';
    const post = new URLSearchParams(query).get('post')?.toLowerCase();
    const foreground = post === 'global' || post === 'hybrid';
    return `${platform === 'windows' ? 'Windows' : 'macOS'} ${foreground ? '前台控制' : '后台控制'}`;
  }
  if (platform === 'android') return 'Android';
  if (platform === 'ios') return 'iOS';
  return '';
}

export function buildVoiceHudSnapshot(
  sources: VoiceHudSources,
  settings: VoiceHudSettings = DEFAULT_VOICE_HUD_SETTINGS,
): VoiceHudSnapshot {
  const { live, http, chat, voice, device } = sources;
  const aiInk = sources.aiInk?.marks ?? [];
  const httpActive = http.active;
  const liveActive = live.active;
  // Dictation is not screen control: it never makes the overlay look like a phone call.
  const agentActive = chat.busy || Boolean(chat.tasks.active) || chat.tasks.queue.length > 0;
  const active = httpActive || liveActive || agentActive;
  const mode: VoiceHudMode = httpActive ? 'http' : liveActive ? 'realtime' : agentActive ? 'agent' : 'idle';
  const notice = (live.error ?? '').trim() || (http.phase === 'error' ? (http.feedback ?? '').trim() : '');

  if (mode === 'http') {
    const rawCaption = lastRoleText(http.transcript, 'assistant');
    const bubble = bubbleOf('user', http.liveText) ?? lastBubble(http.transcript);
    return {
      mode,
      active,
      task: clip(lastRoleText(http.transcript, 'user'), 300),
      status: clip((http.activity ?? '').trim() || (http.feedback ?? '').trim() || phaseLabel(http.phase, http.listening), 120),
      caption: settings.captions && rawCaption.length <= REPLY_CAPTION_LIMIT ? rawCaption : '',
      listening: http.listening,
      stop: http.phase === 'paused' ? 'resume' : 'stop',
      device: desktopBadge(device),
      notice: clip(notice, 300),
      settings,
      bubble,
      aiInk,
    };
  }

  if (mode === 'realtime') {
    const task = clip(lastRoleText(live.transcript, 'user') || live.userText.trim(), 300);
    const rawCaption = lastRoleText(live.transcript, 'assistant') || live.assistantText.trim();
    const caption = settings.captions && rawCaption.length <= REPLY_CAPTION_LIMIT ? rawCaption : '';
    const bubble = lastBubble(live.transcript)
      ?? bubbleOf('user', live.userText)
      ?? bubbleOf('assistant', live.assistantText);
    return {
      mode,
      active,
      task,
      status: clip((live.activity ?? '').trim() || (live.feedback ?? '').trim() || phaseLabel(live.phase, live.phase === 'listening'), 120),
      caption,
      listening: live.phase === 'listening',
      // A pure listening realtime turn has nothing to interrupt; only show stop while acting/speaking.
      stop: live.phase === 'listening' ? 'none' : 'stop',
      device: desktopBadge(device),
      notice: clip(notice, 300),
      settings,
      bubble,
      aiInk,
    };
  }

  if (mode === 'agent') {
    const task = clip((chat.tasks.active?.text ?? '').trim() || lastMessageText(chat.messages, 'user'), 300);
    const rawCaption = lastMessageText(chat.messages, 'assistant');
    const caption = settings.captions && rawCaption.length <= REPLY_CAPTION_LIMIT ? rawCaption : '';
    const bubble = bubbleOf('user', voice.liveText)
      ?? bubbleOf('user', voice.lastDictation ?? '')
      ?? lastBubble(chat.messages)
      ?? bubbleOf('user', chat.tasks.active?.text ?? '');
    const status = clip(chat.tasks.active?.stopping
      ? '正在停止'
      : (chat.subtask ?? '').trim()
        || (chat.tasks.active ? '正在执行' : chat.busy ? '正在执行' : chat.tasks.queue.length ? '排队中' : '待命'), 120);
    return {
      mode,
      active,
      task,
      status,
      caption,
      listening: false,
      stop: 'stop',
      device: desktopBadge(device),
      notice: clip(notice, 300),
      settings,
      bubble,
      aiInk,
    };
  }

  // Idle still carries dictation (and any spoken line) for the bubble; the overlay itself
  // stays in "待命" and never shows a phone-style "正在听" for the dictation microphone.
  const idleBubble = bubbleOf('user', voice.liveText) ?? bubbleOf('user', voice.lastDictation ?? '');
  return {
    mode: 'idle',
    active: false,
    task: '',
    status: '待命',
    caption: '',
    listening: false,
    stop: 'none',
    device: desktopBadge(device),
    notice: clip(notice, 300),
    settings,
    bubble: idleBubble,
    aiInk,
  };
}
