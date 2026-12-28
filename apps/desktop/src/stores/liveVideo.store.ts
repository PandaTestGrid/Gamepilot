/** Own the realtime connection and media; model-turn scheduling lives in RealtimeSession. */
import { create } from 'zustand';

import {
  devLog,
  fetchFrameDataUrl,
  liveVideoInterrupt,
  liveVideoPush,
  liveVideoStart,
  liveVideoStop,
  liveVideoTarget,
  liveVideoTaskOutcome,
  liveVideoToolResult,
  onEngineNotification,
  type LiveVideoEventPayload,
} from '@/lib/rpc';
import { LiveTaskRunner, taskCommand, type LiveTaskOutcome } from '@/lib/ai/live-task-runner';
import { ensureAutomationConsent } from '@/lib/ai/automation-consent';
import { RealtimeSession } from '@/lib/ai/realtime-session';
import type { AgentTaskMode } from '@/lib/ai/agent-task-scheduler';
import { ensureEgressConsent } from '@/lib/ai/egress-consent';
import { redactSecrets } from '@/lib/ai/redact';
import {
  appendAssistantCaption,
  finalizeCaptionRole,
  newTranscriptEntry,
  upsertUserCaption,
  type LiveTranscriptEntry,
} from '@/lib/ai/live-transcript';
import { setAiCursorOwner } from '@/lib/window/ai-cursor';
import { recordForegroundTarget, runForegroundInkTool } from '@/lib/ai/foreground-ink';
import { compositeMarkupJpeg } from '@/lib/device/screen-markup';
import { useScreenMarkupStore } from '@/stores/screenMarkup.store';
import { useDryRunStore } from '@/stores/dryRun.store';
import {
  base64ToPcmBytes,
  openLiveDuplexMedia,
  type LiveDuplexMedia,
} from '@/lib/voice/live-audio-media';
import { LiveInputTranscript, type LiveInputCaption } from '@/lib/voice/live-input-transcription';
import {
  ANDROID_KEY_LABELS,
  IOS_KEY_LABELS,
  MACOS_SHORTCUTS,
  SWIPE_PATHS,
  WINDOWS_SHORTCUTS,
  devicePlatform,
} from '@/lib/ai/live-device-tools';
import { useDeviceStore } from '@/stores/device.store';
import { useChatStore } from '@/stores/chat.store';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useToastStore } from '@/stores/toast.store';
import {
  DEFAULT_LIVE_PROFILE,
  createLiveProfileId,
  isGoogleLiveBase,
  loadLiveProfiles,
  saveLegacyLiveConfig,
  saveLiveProfiles,
  type LiveModelProfile,
} from '@/lib/voice/live-model-profiles';

export type LiveVideoPhase = 'idle' | 'connecting' | 'queued' | 'listening' | 'speaking' | 'acting' | 'error';

interface LiveVideoConfig {
  readonly baseUrl: string;
  readonly apiKey: string;
  readonly model: string;
}

interface LiveVideoState extends LiveVideoConfig {
  readonly profiles: readonly LiveModelProfile[];
  readonly activeProfileId: string;
  readonly active: boolean;
  readonly textOnly: boolean;
  readonly phase: LiveVideoPhase;
  readonly sessionId: string | null;
  readonly taskOwner: string | null;
  readonly analyser: AnalyserNode | null;
  readonly outputAnalyser: AnalyserNode | null;
  readonly activity: string | null;
  readonly feedback: string | null;
  readonly error: string | null;
  readonly userText: string;
  readonly assistantText: string;
  readonly transcript: readonly LiveTranscriptEntry[];
  readonly captionIssue: string | null;
  readonly setConfig: (patch: Partial<LiveVideoConfig>) => void;
  readonly selectProfile: (id: string) => void;
  readonly addProfile: (input: {
    readonly label?: string;
    readonly baseUrl?: string;
    readonly apiKey?: string;
    readonly model?: string;
  }) => string;
  readonly updateProfile: (id: string, patch: Partial<Omit<LiveModelProfile, 'id'>>) => void;
  readonly removeProfile: (id: string) => void;
  readonly start: (listen?: boolean) => Promise<void>;
  readonly submitInstruction: (text: string, record?: boolean, mode?: AgentTaskMode) => void;
  readonly updateUserTranscript: (caption: LiveInputCaption) => void;
  readonly interrupt: () => void;
  readonly stop: () => Promise<void>;
}

const JPEG_PREFIX = 'data:image/jpeg;base64,';

let media: LiveDuplexMedia | null = null;
let inputTranscript: LiveInputTranscript | null = null;
let listenerReady: Promise<void> | null = null;
let runGeneration = 0;
const handledToolCalls = new Set<string>();
let runner: LiveTaskRunner | null = null;
let handledCommandCaptionId: string | null = null;
let actionVersion = 0;
let direct: RealtimeSession | null = null;
let detachDevice: (() => void) | undefined;
let confirmedSpeechId: string | null = null;

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toast(message: string): void {
  useToastStore.getState().push(message, undefined, 'error');
}

function releaseMedia(): void {
  media?.stop();
  media = null;
}

function report(activity: string | null, feedback: string | null): void {
  useLiveVideoStore.setState((state) => ({
    activity, feedback,
    phase: activity ? 'acting' : state.phase === 'acting' ? 'listening' : state.phase,
  }));
}

async function publishTaskOutcome(run: number, outcome: LiveTaskOutcome, afterToolReply?: Promise<boolean>): Promise<void> {
  const toolReplied = afterToolReply ? await afterToolReply : true;
  const state = useLiveVideoStore.getState();
  const sessionId = state.sessionId;
  const isCurrent = (): boolean => run === runGeneration && !!sessionId &&
    useLiveVideoStore.getState().sessionId === sessionId && outcome.deviceId === useDeviceStore.getState().activeId;
  if (!state.active || !isCurrent() || !sessionId) return;
  const result = redactSecrets(outcome.result, [state.apiKey, ...state.profiles.map((profile) => profile.apiKey),
    ...useAiModelsStore.getState().models.map((model) => model.apiKey)]).trim();
  if (!result) return;
  if (toolReplied) {
    try {
      await liveVideoTaskOutcome(sessionId, { taskId: outcome.taskId, status: outcome.status, result });
      return;
    } catch {
      // Keep the answer in the conversation even when the speech channel cannot deliver it.
    }
  }
  if (!isCurrent()) return;
  useLiveVideoStore.setState((current) => ({
    assistantText: current.assistantText ? `${current.assistantText}\n${result}` : result,
    transcript: [
      ...finalizeCaptionRole(current.transcript, 'assistant'),
      { ...newTranscriptEntry('assistant', result), final: true },
    ],
  }));
}

function bargeIn(): void {
  const state = useLiveVideoStore.getState();
  if (!state.active || !state.sessionId) return;
  runner?.speechStarted();
  media?.interruptOutput();
  if (state.phase === 'speaking') {
    void liveVideoInterrupt(state.sessionId).catch(() => undefined);
    useLiveVideoStore.setState({ phase: 'listening' });
  }
}

function clearRuntime(error: string | null = null): void {
  const liveSessionId = useLiveVideoStore.getState().sessionId;
  runGeneration++;
  if (direct) {
    void direct.close().catch(() => undefined);
    direct = null;
    useDualBrainStore.getState().endSession(liveSessionId);
  }
  setAiCursorOwner('duplex', false);
  detachDevice?.();
  detachDevice = undefined;
  actionVersion++;
  confirmedSpeechId = null;
  handledCommandCaptionId = null;
  runner?.dispose();
  runner = null;
  inputTranscript?.stop();
  inputTranscript = null;
  releaseMedia();
  useLiveVideoStore.setState({
    active: false,
    textOnly: false,
    phase: error ? 'error' : 'idle',
    sessionId: null,
    taskOwner: null,
    analyser: null,
    outputAnalyser: null,
    activity: null,
    feedback: null,
    captionIssue: null,
    error,
  });
}

async function currentFrameBase64(deviceId: string): Promise<string> {
  let image: string | null;
  try {
    const target = await liveVideoTarget(deviceId);
    if (target?.target) recordForegroundTarget(deviceId, target.target);
  } catch {
    // Older engines do not expose the target window rect; screen ink will report unavailable.
  }
  try {
    image = await fetchFrameDataUrl(deviceId);
  } catch (error) {
    throw new Error(`读取当前设备画面失败：${messageOf(error)}`, { cause: error });
  }
  if (!image) throw new Error('当前设备没有画面帧');
  if (!image.startsWith(JPEG_PREFIX) || image.length === JPEG_PREFIX.length) {
    throw new Error('当前设备没有 JPEG 画面帧');
  }
  const strokes = useScreenMarkupStore.getState().strokes[deviceId] ?? [];
  if (strokes.length) {
    try {
      image = await compositeMarkupJpeg(image, strokes);
    } catch (error) {
      devLog(`画面上标注合成失败：${messageOf(error)}`);
    }
  }
  if (!image.startsWith(JPEG_PREFIX) || image.length === JPEG_PREFIX.length) {
    throw new Error('当前设备没有 JPEG 画面帧');
  }
  return image.slice(JPEG_PREFIX.length);
}

function describeToolActivity(payload: LiveVideoEventPayload): string {
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(payload.arguments || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
  } catch {
    // 执行器会给出参数错误；状态栏只显示动作类别。
  }
  switch (payload.toolName) {
    case 'tap_screen':
      return args.button === 'right' ? '正在右键点击…' : '正在点击画面…';
    case 'swipe_screen':
      return '正在拖动画面…';
    case 'type_text':
      return '正在输入文字…';
    case 'press_key': {
      const key = typeof args.key === 'string' ? args.key.slice(0, 24) : '';
      return key ? `正在按键 ${key}…` : '正在操作键盘…';
    }
    case 'key_down':
    case 'set_held_keys':
      return '正在按住按键…';
    case 'key_up':
    case 'release_all':
      return '正在松开按键…';
    case 'keyboard_control':
      return '正在执行键盘事件…';
    case 'android_key': {
      const key = typeof args.key === 'string' ? args.key.toLowerCase() : '';
      const label = key in ANDROID_KEY_LABELS ? ANDROID_KEY_LABELS[key as keyof typeof ANDROID_KEY_LABELS] : '按键';
      return `正在按${label}…`;
    }
    case 'android_launch_app':
      return '正在启动应用…';
    case 'swipe_direction': {
      const direction = typeof args.direction === 'string' ? args.direction.toLowerCase() : '';
      const path = direction in SWIPE_PATHS ? SWIPE_PATHS[direction as keyof typeof SWIPE_PATHS] : null;
      return path ? `正在向${path.label}滑动…` : '正在滑动画面…';
    }
    case 'windows_shortcut': {
      const action = typeof args.action === 'string' ? args.action.toLowerCase().replace(/[\s-]+/g, '_') : '';
      const shortcut = Object.prototype.hasOwnProperty.call(WINDOWS_SHORTCUTS, action)
        ? WINDOWS_SHORTCUTS[action as keyof typeof WINDOWS_SHORTCUTS]
        : null;
      return `正在${shortcut?.label ?? '执行快捷键'}…`;
    }
    case 'ios_key': {
      const key = typeof args.key === 'string' ? args.key.toLowerCase() : '';
      const label = key in IOS_KEY_LABELS ? IOS_KEY_LABELS[key as keyof typeof IOS_KEY_LABELS] : '按键';
      return `正在按${label}…`;
    }
    case 'macos_shortcut': {
      const action = typeof args.action === 'string' ? args.action.toLowerCase().replace(/[\s-]+/g, '_') : '';
      const shortcut = Object.prototype.hasOwnProperty.call(MACOS_SHORTCUTS, action)
        ? MACOS_SHORTCUTS[action as keyof typeof MACOS_SHORTCUTS]
        : null;
      return `正在${shortcut?.label ?? '执行快捷键'}…`;
    }
    case 'mouse_scroll': {
      const direction = typeof args.direction === 'string' ? args.direction.toLowerCase() : '';
      return direction === 'down' ? '正在向下滚动…' : '正在向上滚动…';
    }
    case 'draw_on_screen':
      return '正在标注画面…';
    case 'delegate_task':
      return 'Agent 正在处理任务…';
    default:
      return '正在执行操作…';
  }
}

async function handleRealtimeToolCall(
  sessionId: string,
  payload: LiveVideoEventPayload,
): Promise<void> {
  const toolCallId = payload.toolCallId;
  if (!toolCallId) return;
  const key = `${sessionId}:${toolCallId}`;
  if (handledToolCalls.has(key)) return;
  handledToolCalls.add(key);
  if (handledToolCalls.size > 200) {
    const oldest = handledToolCalls.values().next().value;
    if (oldest) handledToolCalls.delete(oldest);
  }

  const toolName = payload.toolName ?? '';
  if (toolName === 'draw_on_screen' && !direct) {
    const content = runForegroundInkTool(useDeviceStore.getState().activeId, payload.arguments || '{}');
    try {
      await liveVideoToolResult(sessionId, toolCallId, content);
    } catch {
      if (useLiveVideoStore.getState().sessionId === sessionId) useLiveVideoStore.setState({ feedback: '标注结果回传失败' });
    }
    return;
  }
  if (!runner) return;
  if (direct) {
    const session = direct;
    try { await session.tool(toolCallId, toolName, payload.arguments || '{}'); }
    catch (error) { if (direct === session) report(null, messageOf(error)); }
    return;
  }
  let acknowledge!: (ok: boolean) => void;
  const afterToolReply = new Promise<boolean>((resolve) => { acknowledge = resolve; });
  const version = ++actionVersion;
  let content: string;
  try {
    content = await runner.run(toolCallId, toolName, payload.arguments || '{}', describeToolActivity(payload), afterToolReply);
  } catch (error) {
    const message = messageOf(error);
    const feedback = message.includes('切到前台') || message.includes('目标不在前台')
      ? '未发送操作 · 请先切到目标窗口'
      : message.replace(/^引擎返回错误[:：]\s*/, '');
    if (version === actionVersion) report(ongoingActivity(), feedback);
    content = JSON.stringify({ status: 'error', message });
  }
  if (useLiveVideoStore.getState().sessionId !== sessionId) {
    acknowledge(false);
    return;
  }
  try {
    await liveVideoToolResult(sessionId, toolCallId, content);
    acknowledge(true);
  } catch {
    acknowledge(false);
    if (version === actionVersion) useLiveVideoStore.setState({ feedback: '操作结果回传失败' });
  }
}

function ongoingActivity(): string | null {
  const active = useChatStore.getState().tasks.active;
  if (active && active.owner === runner?.owner && !active.stopping) {
    return useLiveVideoStore.getState().activity ?? 'Agent 正在处理任务…';
  }
  return runner?.heldLabel ?? null;
}

function handleEvent(payload: LiveVideoEventPayload): void {
  const state = useLiveVideoStore.getState();
  if (!state.active || payload.sessionId !== state.sessionId) return;
  switch (payload.type) {
    case 'queued':
      useLiveVideoStore.setState({ phase: 'queued' });
      break;
    case 'ready':
    case 'resumed':
      useLiveVideoStore.setState({ phase: state.activity ? 'acting' : 'listening' });
      break;
    case 'turn_completed':
      useLiveVideoStore.setState((current) => ({
        phase: current.activity ? 'acting' : 'listening',
        transcript: finalizeCaptionRole(current.transcript, 'assistant'),
      }));
      if (direct) {
        const session = direct;
        void session.turnComplete().catch((error: unknown) => { if (direct === session) report(null, messageOf(error)); });
      }
      break;
    case 'audio': {
      useLiveVideoStore.setState({ phase: 'speaking' });
      if (payload.audioBase64) {
        try {
          const pcm = base64ToPcmBytes(payload.audioBase64);
          if (payload.encoding === 'pcm16le') media?.playPcm(pcm, payload.sampleRate ?? 24_000, 'pcm16le');
          else media?.playPcm(pcm, payload.sampleRate ?? 24_000);
        } catch (error) {
          useLiveVideoStore.setState({ error: messageOf(error) });
        }
      }
      break;
    }
    case 'text':
      useLiveVideoStore.setState((current) => ({
        assistantText: current.assistantText + (payload.text ?? ''),
        transcript: appendAssistantCaption(current.transcript, payload.text ?? ''),
      }));
      break;
    case 'user_transcript': {
      const text = payload.text?.trim();
      if (!text) break;
      inputTranscript?.acceptProvider(text);
      break;
    }
    case 'interrupted':
      media?.interruptOutput();
      useLiveVideoStore.setState((current) => ({
        phase: current.activity ? 'acting' : 'listening',
        transcript: finalizeCaptionRole(current.transcript, 'assistant'),
      }));
      break;
    case 'tool_call':
      void handleRealtimeToolCall(state.sessionId, payload);
      break;
    case 'tool_error':
      actionVersion++;
      report(runner?.heldLabel ?? null, payload.message ?? '工具参数无效');
      break;
    case 'error': {
      const message = payload.message || payload.code || '实时音视频服务出错';
      const sessionId = state.sessionId;
      clearRuntime(message);
      toast(message);
      if (sessionId) void liveVideoStop(sessionId).catch(() => undefined);
      break;
    }
    case 'closed': {
      const reason = payload.reason;
      if (reason && !['user_stop', 'user_stopped', 'client_closed', 'safety_stop'].includes(reason)) {
        const message = reason === 'model_protocol_error' ? '实时模型协议错误' : `实时音视频会话已结束：${reason}`;
        clearRuntime(message);
        toast(message);
      } else {
        clearRuntime();
      }
      break;
    }
    default:
      break;
  }
}

function ensureListener(): Promise<void> {
  listenerReady ??= onEngineNotification((notification) => {
    if (notification.method === 'safety.interrupt' && runner &&
        notification.params.deviceId === useDeviceStore.getState().activeId &&
        notification.params.reason === 'manual_input') {
      actionVersion++;
      if (direct) void direct.stop('用户已接管').catch(() => undefined);
      else runner.stop('用户已接管');
      media?.interruptOutput();
      const id = useLiveVideoStore.getState().sessionId;
      if (id) void liveVideoInterrupt(id).catch(() => undefined);
    }
    if (notification.method === 'safety.stop' && runner) useLiveVideoStore.getState().interrupt();
    if (notification.method === 'live.video.event') {
      handleEvent(notification.params as unknown as LiveVideoEventPayload);
    }
  })
    .then(() => undefined)
    .catch((error: unknown) => {
      listenerReady = null;
      throw error;
    });
  return listenerReady;
}

const loadedProfiles = loadLiveProfiles(window.localStorage);
const initialProfile =
  loadedProfiles.profiles.find((item) => item.id === loadedProfiles.activeId) ??
  loadedProfiles.profiles[0] ??
  DEFAULT_LIVE_PROFILE;

function persistProfiles(
  profiles: readonly LiveModelProfile[],
  activeProfileId: string,
  active: LiveVideoConfig,
): void {
  saveLiveProfiles(window.localStorage, { profiles, activeId: activeProfileId });
  saveLegacyLiveConfig(window.localStorage, active);
}

export const useLiveVideoStore = create<LiveVideoState>()((set, get) => ({
  baseUrl: initialProfile.baseUrl,
  apiKey: initialProfile.apiKey,
  model: initialProfile.model,
  profiles: loadedProfiles.profiles,
  activeProfileId: initialProfile.id,
  active: false,
  textOnly: false,
  phase: 'idle',
  sessionId: null,
  taskOwner: null,
  analyser: null,
  outputAnalyser: null,
  activity: null,
  feedback: null,
  error: null,
  userText: '',
  assistantText: '',
  transcript: [],
  captionIssue: null,

  setConfig: (patch) => {
    const current = get();
    const next: LiveVideoConfig = {
      baseUrl: patch.baseUrl ?? current.baseUrl,
      apiKey: patch.apiKey ?? current.apiKey,
      model: patch.model ?? current.model,
    };
    const index = current.profiles.findIndex((item) => item.id === current.activeProfileId);
    const profiles = index >= 0
      ? current.profiles.map((item, itemIndex) => (itemIndex === index ? { ...item, ...next } : item))
      : [{ ...DEFAULT_LIVE_PROFILE, ...next }];
    const activeProfileId = index >= 0 ? current.activeProfileId : (profiles[0]?.id ?? DEFAULT_LIVE_PROFILE.id);
    persistProfiles(profiles, activeProfileId, next);
    set({ ...next, profiles, activeProfileId });
  },

  selectProfile: (id) => {
    const current = get();
    const profile = current.profiles.find((item) => item.id === id);
    if (!profile) return;
    const next: LiveVideoConfig = {
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKey,
      model: profile.model,
    };
    persistProfiles(current.profiles, profile.id, next);
    set({ ...next, activeProfileId: profile.id });
  },

  addProfile: (input) => {
    const current = get();
    const id = createLiveProfileId(current.profiles);
    const model = (input.model ?? '').trim();
    const baseUrl = (input.baseUrl ?? '').trim();
    const profile: LiveModelProfile = {
      id,
      label: (input.label ?? '').trim() || model || baseUrl || '新配置',
      baseUrl,
      apiKey: input.apiKey ?? '',
      model,
    };
    const profiles = [...current.profiles, profile];
    persistProfiles(profiles, id, profile);
    set({
      profiles,
      activeProfileId: id,
      baseUrl: profile.baseUrl,
      apiKey: profile.apiKey,
      model: profile.model,
    });
    return id;
  },

  updateProfile: (id, patch) => {
    const current = get();
    const profiles = current.profiles.map((item) => {
      if (item.id !== id) return item;
      return {
        ...item,
        ...(patch.label !== undefined ? { label: patch.label } : {}),
        ...(patch.baseUrl !== undefined ? { baseUrl: patch.baseUrl } : {}),
        ...(patch.apiKey !== undefined ? { apiKey: patch.apiKey } : {}),
        ...(patch.model !== undefined ? { model: patch.model } : {}),
      };
    });
    const active = profiles.find((item) => item.id === current.activeProfileId);
    const next: LiveVideoConfig = active
      ? { baseUrl: active.baseUrl, apiKey: active.apiKey, model: active.model }
      : { baseUrl: current.baseUrl, apiKey: current.apiKey, model: current.model };
    persistProfiles(profiles, current.activeProfileId, next);
    set({ profiles, ...(active ? next : {}) });
  },

  removeProfile: (id) => {
    const current = get();
    if (current.profiles.length <= 1) return;
    const profiles = current.profiles.filter((item) => item.id !== id);
    if (profiles.length === current.profiles.length) return;
    const active = profiles.find((item) => item.id === current.activeProfileId) ?? profiles[0] ?? DEFAULT_LIVE_PROFILE;
    const next: LiveVideoConfig = {
      baseUrl: active.baseUrl,
      apiKey: active.apiKey,
      model: active.model,
    };
    persistProfiles(profiles, active.id, next);
    set({ ...next, profiles, activeProfileId: active.id });
  },

  start: async (listen = true) => {
    const state = get();
    if (state.active) return;
    if (!state.apiKey.trim()) {
      const message = '请先在「设置 → 语音」填写双工 API Key 或短期令牌';
      set({ error: message, phase: 'error' });
      toast(message);
      return;
    }
    if (!state.baseUrl.trim() || !state.model.trim()) {
      const message = '请先在「设置 → 语音」填写双工 Base URL 和模型';
      set({ error: message, phase: 'error' });
      toast(message);
      return;
    }
    if (!useDeviceStore.getState().activeId) {
      const message = '请先连接并选择设备';
      set({ error: message, phase: 'error' });
      toast(message);
      return;
    }

    const dualBrain = useDualBrainStore.getState().enabled;
    const deviceId = useDeviceStore.getState().activeId;
    if (dualBrain && (useDualBrainStore.getState().sessionId || useChatStore.getState().busy)) {
      toast('请先结束当前会话或任务');
      return;
    }
    const run = ++runGeneration;
    const consent = new AbortController();
    handledToolCalls.clear();
    confirmedSpeechId = null;
    handledCommandCaptionId = null;
    let notices = Promise.resolve();
    runner = new LiveTaskRunner(report, (outcome, afterToolReply) => {
      notices = notices.then(() => publishTaskOutcome(run, outcome, afterToolReply));
    }, { delegateTasks: !dualBrain });
    detachDevice?.();
    const offDevice = useDeviceStore.subscribe((current, previous) => {
      if (dualBrain && (current.activeId !== deviceId || !current.devices.some((d) => d.id === deviceId && d.status === 'connected'))) { void get().stop(); return; }
      if (current.activeId !== previous.activeId) runner?.stop('设备已切换');
      else if (runner?.heldLabel && !current.devices.some((d) => d.id === current.activeId && d.status === 'connected')) {
        runner.stop('设备已断开');
      }
    });
    const offPermission = useChatStore.subscribe((current, previous) => {
      if (current.permission !== previous.permission) { if (dualBrain) void get().stop(); else runner?.stop('权限已切换'); }
    });
    const offPreview = useDryRunStore.subscribe((current, previous) => {
      if (current.enabled !== previous.enabled) { if (direct) get().interrupt(); else runner?.stop('演练模式已切换'); }
    });
    detachDevice = () => { consent.abort(); offDevice(); offPermission(); offPreview(); };
    inputTranscript?.stop();
    inputTranscript = listen ? new LiveInputTranscript({
      onUpdate: (caption) => get().updateUserTranscript(caption),
      onIssue: (captionIssue) => set({ captionIssue }),
    }) : null;
    set({
      active: true, textOnly: !listen, phase: 'connecting', activity: null, feedback: null, error: null,
      taskOwner: dualBrain ? null : runner.owner,
      userText: '', assistantText: '', transcript: [], captionIssue: null,
    });
    let sessionId = '';
    try {
      const permission = useChatStore.getState().permission;
      if (dualBrain) {
        if (listen && !await ensureAutomationConsent(state.baseUrl, 'audio', permission, consent.signal)) throw new Error('未允许把语音发送到这个双工服务');
        if (run !== runGeneration || !get().active) return;
        if (!await ensureAutomationConsent(state.baseUrl, 'screen', permission, consent.signal)) throw new Error('未允许把画面发送到这个双工服务');
      } else {
        const audioAllowed = await ensureEgressConsent(state.baseUrl, 'audio', permission);
        if (run !== runGeneration || !get().active) return;
        if (useChatStore.getState().permission !== permission) throw new Error('权限已切换，请重新发起');
        if (!audioAllowed) throw new Error('未允许把语音发送到这个双工服务');
        const screenAllowed = await ensureEgressConsent(state.baseUrl, 'screen', permission);
        if (run !== runGeneration || !get().active) return;
        if (useChatStore.getState().permission !== permission) throw new Error('权限已切换，请重新发起');
        if (!screenAllowed) throw new Error('未允许把画面发送到这个双工服务');
      }
      if (run !== runGeneration || !get().active) return;
      await ensureListener();
      if (run !== runGeneration) return;
      const activeDevice = useDeviceStore
        .getState()
        .devices.find((item) => item.id === useDeviceStore.getState().activeId);
      const platform = devicePlatform(activeDevice);
      const deviceKind = platform !== 'other' ? platform : activeDevice?.kind;
      sessionId = (
        await liveVideoStart({
          apiKey: state.apiKey,
          baseUrl: state.baseUrl,
          model: state.model,
          ...(deviceKind ? { deviceKind } : {}),
          ...(dualBrain ? { dualBrain: true } : {}),
        })
      ).sessionId;
      if (run !== runGeneration || !get().active) {
        devLog('双工连接已取消（连接完成前已挂断）');
        await liveVideoStop(sessionId).catch(() => undefined);
        return;
      }
      set({ sessionId });
      if (dualBrain && runner) {
        useDualBrainStore.getState().beginSession(sessionId);
        direct = new RealtimeSession({ sessionId, deviceId, writer: runner,
          providerVoiceOnly: () => listen && Boolean(get().captionIssue),
          current: () => run === runGeneration && get().sessionId === sessionId && useDeviceStore.getState().activeId === deviceId,
          report: (update) => {
            if (update.say) {
              const entry = { ...newTranscriptEntry('assistant', update.say), final: true };
              set((current) => ({ transcript: [...current.transcript, entry], assistantText: current.assistantText + entry.text }));
            }
            report(update.phase === 'working' ? (update.activity === 'Planning' ? '核对新画面' : '正在执行') : null,
              update.status === 'max_steps' ? '已到达本轮操作上限' : update.text || null);
          },
        });
      }
      const shortAudio = dualBrain && isGoogleLiveBase(state.baseUrl);
      let lastImage = -Infinity;
      let sendQueue = Promise.resolve();
      const opened = await openLiveDuplexMedia((audioBase64) => {
        if (run !== runGeneration) return;
        sendQueue = sendQueue
          .then(async () => {
            const current = get();
            if (run !== runGeneration || !current.active || current.sessionId !== sessionId) return;
            const deviceId = useDeviceStore.getState().activeId;
            if (!deviceId) throw new Error('请先连接并选择设备');
            const withFrame = !shortAudio || performance.now() - lastImage >= 800;
            const frameBase64 = withFrame ? await currentFrameBase64(deviceId) : '';
            if (withFrame) lastImage = performance.now();
            const latest = get();
            if (run !== runGeneration || !latest.active || latest.sessionId !== sessionId) return;
            await liveVideoPush(sessionId, audioBase64, frameBase64);
          })
          .catch((error: unknown) => {
            const current = get();
            if (run !== runGeneration || current.sessionId !== sessionId) return;
            const message = messageOf(error);
            clearRuntime(message);
            toast(message);
            void liveVideoStop(sessionId).catch(() => undefined);
          });
      }, (samples, sampleRate) => {
        if (run === runGeneration) inputTranscript?.observe(samples, sampleRate);
      }, shortAudio ? 2048 : 16000, listen);

      const current = get();
      if (run !== runGeneration || !current.active || current.sessionId !== sessionId) {
        opened.stop();
        return;
      }
      media = opened;
      setAiCursorOwner('duplex', useChatStore.getState().permission !== 'readonly' && !useDryRunStore.getState().enabled);
      set({
        phase: 'listening',
        analyser: listen ? opened.analyser : null,
        outputAnalyser: opened.outputAnalyser ?? null,
      });
    } catch (error) {
      const message = messageOf(error);
      devLog(`双工连接失败：${message}`);
      const shouldReport = run === runGeneration && get().active;
      if (sessionId) await liveVideoStop(sessionId).catch(() => undefined);
      if (shouldReport) {
        clearRuntime(message);
        toast(message);
      }
    }
  },

  submitInstruction: (text, record = true, mode = 'queue') => {
    const message = text.trim();
    if (!runner || !message || !get().sessionId) return;
    if (record) {
      const caption = newTranscriptEntry('user', message);
      set((current) => ({ transcript: [...current.transcript, { ...caption, final: true }] }));
    }
    if (direct) {
      const session = direct;
      media?.interruptOutput();
      void session.submit(message).catch((error: unknown) => { if (session === direct) report(null, messageOf(error)); });
      return;
    }
    const op = taskCommand(message);
    const version = ++actionVersion;
    if (op !== 'status') media?.interruptOutput();
    if (!op) runner.acceptInstruction();
    const pending = op
      ? runner.control(op)
      : runner.requestTask(message, mode);
    void pending.catch((error: unknown) => {
      if (version === actionVersion) report(ongoingActivity(), messageOf(error));
    });
  },

  updateUserTranscript: (caption) => {
    if (caption.text.trim() && confirmedSpeechId !== caption.id) {
      confirmedSpeechId = caption.id;
      bargeIn();
    }
    set((current) => ({
      transcript: upsertUserCaption(current.transcript, caption),
      userText: caption.text || current.userText,
    }));
    const op = caption.final ? taskCommand(caption.text) : null;
    if (!op) direct?.speech(caption.id, caption.text, caption.final);
    if (caption.id !== handledCommandCaptionId && (op === 'stop' || op === 'pause' || op === 'status' || (op === 'resume' && direct))) {
      handledCommandCaptionId = caption.id;
      get().submitInstruction(caption.text, false);
    }
  },

  interrupt: () => {
    const sessionId = get().sessionId;
    actionVersion++;
    if (direct) void direct.stop('已暂停').catch(() => undefined);
    else runner?.stop();
    media?.interruptOutput();
    useLiveVideoStore.setState({ phase: 'listening', activity: null });
    if (sessionId) void liveVideoInterrupt(sessionId).catch(() => undefined);
  },

  stop: async () => {
    const sessionId = get().sessionId;
    clearRuntime();
    if (sessionId) await liveVideoStop(sessionId).catch(() => undefined);
  },
}));

// 刷新/关闭窗口时引擎进程可能还活着（开发热更新、独立面板窗口），主动放掉会话，避免占着引擎的会话名额。
if (typeof window !== 'undefined') {
  const releaseLiveSession = (): void => {
    const sessionId = useLiveVideoStore.getState().sessionId;
    if (sessionId) void liveVideoStop(sessionId).catch(() => undefined);
  };
  window.addEventListener('pagehide', releaseLiveSession);
  window.addEventListener('beforeunload', releaseLiveSession);
}
