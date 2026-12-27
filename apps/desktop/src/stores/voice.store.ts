/**
 * 语音输入（按住说话）：全局快捷键由引擎的输入监听发出 `voice.ptt`，
 * 前端负责麦克风采集 → 引擎识别（ai.stt）→ 文本发到现有 AI 会话。
 *
 * 配置独立保存在本地；Base URL / Key 留空时回退到当前 AI 模型。
 */
import { create } from 'zustand';

import { dispatchAutomationInput, interruptHttpAutomation } from '@/lib/ai/automation-input';
import { permissionAutoConfirms } from '@/lib/ai/agent-tool-permissions';
import { ensureEgressConsent } from '@/lib/ai/egress-consent';
import { recordTiming } from '@/lib/ai/latency';
import { redactSecrets } from '@/lib/ai/redact';
import { aiStt, onEngineNotification } from '@/lib/rpc';
import {
  EMPTY_VOICE_SETTINGS,
  isLoopbackUrl,
  normalizeLocalSettings,
  resolveVoiceConfig,
  type VoiceEarlyMode,
  type VoiceSettings,
  type VoiceSttProtocol,
} from '@/lib/voice/config';
import { startVoiceRecording, type VoiceRecorder } from '@/lib/voice/recorder';
import { cleanTranscript } from '@/lib/voice/transcript';
import { startVoiceLiveCaptions, type VoiceLiveCaptionFeed } from '@/lib/voice/voice-live-captions';
import { isSpeaking, speakReply, stopSpeaking } from '@/lib/voice/tts';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';
import { useToastStore } from '@/stores/toast.store';
import { useDeviceStore } from '@/stores/device.store';
import { annotatedFrameDataUrl } from '@/lib/device/annotated-frame';

const STORAGE_KEY = 'gamepilot.voice.v1';
const MAX_RECORDING_MS = 60_000;
const MIN_RECORDING_MS = 200;

const PROTOCOLS: readonly VoiceSttProtocol[] = ['auto', 'openai', 'deepseek', 'chat', 'local'];
const EARLY_MODES: readonly VoiceEarlyMode[] = ['auto', 'on', 'off'];

function loadSettings(): VoiceSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return EMPTY_VOICE_SETTINGS;
    }
    const parsed = JSON.parse(raw) as Partial<VoiceSettings>;
    const protocol = PROTOCOLS.includes(parsed.protocol as VoiceSttProtocol)
      ? (parsed.protocol as VoiceSttProtocol)
      : 'auto';
    const early = EARLY_MODES.includes(parsed.early as VoiceEarlyMode)
      ? (parsed.early as VoiceEarlyMode)
      : 'auto';
    return normalizeLocalSettings({
      baseUrl: typeof parsed.baseUrl === 'string' ? parsed.baseUrl : '',
      apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : '',
      model: typeof parsed.model === 'string' ? parsed.model : '',
      protocol,
      language: typeof parsed.language === 'string' ? parsed.language : '',
      early,
      speakReplies: parsed.speakReplies === true,
    });
  } catch {
    return EMPTY_VOICE_SETTINGS;
  }
}

function saveSettings(settings: VoiceSettings): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // 存不下不影响本次会话
  }
}

interface VoiceState extends VoiceSettings {
  readonly recording: boolean;
  readonly transcribing: boolean;
  readonly continuous: boolean;
  readonly analyser: AnalyserNode | null;
  readonly liveText: string;
  readonly setSettings: (patch: Partial<VoiceSettings>) => void;
  readonly startRecording: (options?: { readonly continuous?: boolean }) => Promise<void>;
  readonly stopRecordingAndSend: () => Promise<void>;
  readonly cancelRecording: () => void;
  readonly toggleRecording: () => void;
  readonly toggleContinuous: () => void;
  readonly init: () => Promise<() => void>;
}

let recorder: VoiceRecorder | null = null;
let session = 0;
let starting = false;
let maxTimer: ReturnType<typeof setTimeout> | null = null;
let early: { promise: Promise<string> } | null = null;
let liveCaptions: VoiceLiveCaptionFeed | null = null;
let confirmAbort: AbortController | null = null;
let continuousTimer: ReturnType<typeof setTimeout> | null = null;

function clearMaxTimer(): void {
  if (maxTimer !== null) {
    clearTimeout(maxTimer);
    maxTimer = null;
  }
}

function toast(message: string): void {
  useToastStore.getState().push(message);
}

function clearContinuousTimer(): void {
  if (continuousTimer !== null) {
    clearTimeout(continuousTimer);
    continuousTimer = null;
  }
}

function scheduleContinuousResume(): void {
  clearContinuousTimer();
  const tick = (): void => {
    continuousTimer = null;
    const state = useVoiceStore.getState();
    if (!state.continuous) {
      return;
    }
    if (state.recording || state.transcribing || starting) {
      continuousTimer = setTimeout(tick, 300);
      return;
    }
    if (useChatStore.getState().busy || isSpeaking()) {
      continuousTimer = setTimeout(tick, 300);
      return;
    }
    void state.startRecording({ continuous: true });
  };
  continuousTimer = setTimeout(tick, 250);
}

export const useVoiceStore = create<VoiceState>()((set, get) => ({
  ...loadSettings(),
  recording: false,
  transcribing: false,
  continuous: false,
  analyser: null,
  liveText: '',

  setSettings: (patch) => {
    const next = normalizeLocalSettings({
      baseUrl: get().baseUrl,
      apiKey: get().apiKey,
      model: get().model,
      protocol: get().protocol,
      language: get().language,
      early: get().early,
      speakReplies: get().speakReplies,
      ...patch,
    });
    saveSettings(next);
    if (next.speakReplies === false) {
      stopSpeaking();
    }
    set(next);
  },

  startRecording: async (options) => {
    const continuous = options?.continuous === true;
    if (get().recording || get().transcribing || starting) {
      return;
    }
    if (continuous && !get().continuous) {
      return;
    }
    if (!continuous && get().continuous) {
      return;
    }
    const activeModel = useAiModelsStore.getState().active();
    const resolved = resolveVoiceConfig(get(), activeModel);
    if (!resolved.ok) {
      toast(resolved.error);
      if (continuous) {
        set({ continuous: false });
      }
      return;
    }
    if (useChatStore.getState().busy) {
      toast('AI 正在回复，等它结束后再说话');
      if (continuous) {
        set({ continuous: false });
      }
      return;
    }
    stopSpeaking();
    const mine = ++session;
    starting = true;
    early = null;
    liveCaptions?.stop();
    liveCaptions = null;
    set({ liveText: '' });
    let captions: VoiceLiveCaptionFeed | null = null;
    try {
      const earlyEnabled =
        get().early === 'on' ||
        (get().early === 'auto' &&
          (resolved.config.protocol === 'local' || isLoopbackUrl(resolved.config.baseUrl)));
      const liveAllowed =
        resolved.config.protocol === 'local' ||
        isLoopbackUrl(resolved.config.baseUrl) ||
        permissionAutoConfirms(useChatStore.getState().permission);
      captions = liveAllowed
        ? startVoiceLiveCaptions(resolved.config, (text) => {
            if (session === mine) set({ liveText: text });
          })
        : null;
      liveCaptions = captions;
      const next = await startVoiceRecording({
        ...(captions ? { onAudio: (samples, rate) => captions?.observe(samples, rate) } : {}),
        ...(earlyEnabled
          ? {
              onPause: () => {
                const active = recorder;
                if (!active || session !== mine || early !== null) {
                  return;
                }
                const promise = (async () => {
                  const snapshot = await active.snapshot();
                  if (!snapshot.hasSpeech) {
                    return '';
                  }
                  const response = await aiStt({
                    baseUrl: resolved.config.baseUrl,
                    apiKey: resolved.config.apiKey,
                    model: resolved.config.model,
                    protocol: resolved.config.protocol,
                    language: resolved.config.language,
                    audioBase64: snapshot.wavBase64,
                  });
                  return session === mine ? cleanTranscript(response.text) : '';
                })().catch(() => '');
                early = { promise };
              },
            }
          : {}),
        ...(continuous
          ? {
              onSilenceEnd: () => {
                if (get().continuous && get().recording) {
                  void get().stopRecordingAndSend();
                }
              },
              silenceEndMs: 900,
            }
          : {}),
      });
      if (session !== mine) {
        next.cancel();
        captions?.stop();
        if (liveCaptions === captions) liveCaptions = null;
        return;
      }
      recorder = next;
      set({ recording: true, analyser: next.analyser });
      clearMaxTimer();
      maxTimer = setTimeout(() => {
        void get().stopRecordingAndSend();
      }, MAX_RECORDING_MS);
    } catch (error) {
      captions?.stop();
      if (liveCaptions === captions) liveCaptions = null;
      if (session === mine) {
        toast(error instanceof Error ? error.message : String(error));
        set({ liveText: '' });
        if (continuous) {
          set({ continuous: false });
        }
      }
    } finally {
      starting = false;
    }
  },

  stopRecordingAndSend: async () => {
    clearMaxTimer();
    const active = recorder;
    if (!get().recording || active === null) {
      // 开始录音还没完成就松键：作废这次启动（避免麦克风一直开着）。
      if (!get().recording && !get().transcribing) {
        session += 1;
        liveCaptions?.stop();
        liveCaptions = null;
        set({ liveText: '' });
      }
      return;
    }
    recorder = null;
    liveCaptions?.stop();
    liveCaptions = null;
    const mine = ++session;
    set({ recording: false, transcribing: true, analyser: null });
    try {
      const result = await active.stop();
      if (session !== mine) {
        return;
      }
      if (!result.hasSpeech) {
        if (!get().continuous) {
          toast('没听清，请再说一次');
        }
        return;
      }
      if (result.durationMs < MIN_RECORDING_MS) {
        if (!get().continuous) {
          toast('说话时间太短');
        }
        return;
      }
      const activeModel = useAiModelsStore.getState().active();
      const resolved = resolveVoiceConfig(get(), activeModel);
      if (!resolved.ok) {
        toast(resolved.error);
        if (get().continuous) {
          set({ continuous: false });
        }
        return;
      }
      if (useChatStore.getState().busy) {
        toast('AI 正在回复，本次语音未发送');
        if (get().continuous) {
          set({ continuous: false });
        }
        return;
      }
      let allowed = false;
      if (resolved.config.protocol === 'local') {
        allowed = true;
      } else {
        const pending = new AbortController();
        confirmAbort = pending;
        const confirmStarted = Date.now();
        try {
          allowed = await ensureEgressConsent(resolved.config.baseUrl, 'audio', pending.signal);
          recordTiming('confirm', Date.now() - confirmStarted, 'audio');
        } finally {
          if (confirmAbort === pending) {
            confirmAbort = null;
          }
        }
      }
      if (session !== mine) {
        return;
      }
      if (!allowed) {
        toast('未允许把语音发送到这个识别服务');
        if (get().continuous) {
          set({ continuous: false });
        }
        return;
      }
      let text = '';
      if (early !== null && !result.speechAfterSnapshot) {
        text = cleanTranscript(await early.promise);
        if (session !== mine) {
          return;
        }
      }
      if (!text) {
        const response = await aiStt({
          baseUrl: resolved.config.baseUrl,
          apiKey: resolved.config.apiKey,
          model: resolved.config.model,
          protocol: resolved.config.protocol,
          language: resolved.config.language,
          audioBase64: result.wavBase64,
        });
        if (session !== mine) {
          return;
        }
        text = cleanTranscript(response.text);
      }
      if (!text) {
        if (!get().continuous) {
          toast('没听清，请再说一次');
        }
        return;
      }
      if (dispatchAutomationInput(text)) return;
      if (useVoiceModelStore.getState().protocol === 'http') {
        // HTTP LLM mode is a cascade: local/remote STT -> HTTP vision Agent. Attach the
        // current screen (with the user's markup) so the model can see what was pointed at.
        const deviceId = useDeviceStore.getState().activeId;
        const image = deviceId ? await annotatedFrameDataUrl(deviceId).catch(() => null) : null;
        if (session !== mine) {
          return;
        }
        const receipt = useChatStore.getState().submitTask({
          text,
          ...(image ? { images: [image] } : {}),
        });
        if (receipt.status === 'rejected') {
          toast(receipt.message);
          if (get().continuous) {
            set({ continuous: false });
          }
        }
      } else {
        useChatStore.getState().send(text);
      }
    } catch (error) {
      if (session === mine) {
        const message = error instanceof Error ? error.message : String(error);
        toast(
          `语音识别失败：${redactSecrets(message, [
            get().apiKey,
            ...useAiModelsStore.getState().models.map((model) => model.apiKey),
          ])}`,
        );
        if (get().continuous) {
          set({ continuous: false });
        }
      }
    } finally {
      if (session === mine) {
        set({ transcribing: false, liveText: '' });
        if (get().continuous) {
          scheduleContinuousResume();
        }
      }
    }
  },

  cancelRecording: () => {
    session += 1;
    clearMaxTimer();
    clearContinuousTimer();
    confirmAbort?.abort();
    confirmAbort = null;
    early = null;
    liveCaptions?.stop();
    liveCaptions = null;
    const active = recorder;
    recorder = null;
    active?.cancel();
    set({ recording: false, transcribing: false, analyser: null, liveText: '' });
  },

  toggleRecording: () => {
    if (get().continuous) {
      return;
    }
    if (get().recording) {
      void get().stopRecordingAndSend();
      return;
    }
    if (!get().transcribing) {
      void get().startRecording();
    }
  },

  toggleContinuous: () => {
    if (get().continuous) {
      set({ continuous: false, liveText: '' });
      clearContinuousTimer();
      if (get().recording || get().transcribing) {
        get().cancelRecording();
      }
      stopSpeaking();
      return;
    }
    if (get().recording || get().transcribing || starting) {
      toast('正在说话或识别中，稍后再开启语音对话');
      return;
    }
    set({ continuous: true });
    void get().startRecording({ continuous: true });
  },

  init: async () => {
    const unlisten = await onEngineNotification((notification) => {
      if (notification.method === 'voice.ptt') {
        if (interruptHttpAutomation(notification.params.state)) return;
        if (useLiveVideoStore.getState().active) {
          if (notification.params.state === 'down') useLiveVideoStore.getState().interrupt();
          return;
        }
        if (get().continuous) {
          return;
        }
        const state = notification.params.state;
        if (state === 'down') {
          void get().startRecording();
        } else if (state === 'up') {
          void get().stopRecordingAndSend();
        }
        return;
      }
      if (notification.method === 'safety.stop') {
        if (get().continuous) {
          set({ continuous: false });
        }
        clearContinuousTimer();
        get().cancelRecording();
        stopSpeaking();
      }
    });
    const spoken = new Set<number>(
      useChatStore
        .getState()
        .messages.filter((message) => message.role === 'assistant' && !message.streaming)
        .map((message) => message.id),
    );
    const unsubscribe = useChatStore.subscribe((state) => {
      const speak = get().speakReplies;
      for (const message of state.messages) {
        if (message.role !== 'assistant' || message.streaming) {
          continue;
        }
        if (spoken.has(message.id)) {
          continue;
        }
        spoken.add(message.id);
        if (!speak || !message.text.trim() || message.error) {
          continue;
        }
        speakReply(message.text, get().language);
      }
    });
    return () => {
      unlisten();
      unsubscribe();
      stopSpeaking();
    };
  },
}));
