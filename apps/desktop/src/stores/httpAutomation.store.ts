/** HTTP automation session binding: microphone, fresh device frames, safety and one device writer. */
import { create } from 'zustand';
import { HttpAutomation, abortableDelay, type AutomationFrame, type AutomationPhase, type AutomationUpdate } from '@/lib/ai/http-automation';
import { ActionDialogue } from '@/lib/ai/action-dialogue';
import { HistoryArchive } from '@/lib/ai/history-archive';
import { ScreenWatch } from '@/lib/ai/screen-watch';
import { SpeechDispatch } from '@/lib/ai/speech-dispatch';
import { devicePlatform } from '@/lib/ai/live-device-tools';
import { deviceCommand } from '@/lib/ai/device-command';
import { useDryRunStore } from '@/stores/dryRun.store';
import { isSpeaking, speakReply, stopSpeaking } from '@/lib/voice/tts';
import { LiveTaskRunner, taskCommand } from '@/lib/ai/live-task-runner';
import { ensureAutomationConsent } from '@/lib/ai/automation-consent';
import { redactSecrets } from '@/lib/ai/redact';
import { compositeMarkupJpeg } from '@/lib/device/screen-markup';
import { applyForegroundInk, recordForegroundTarget } from '@/lib/ai/foreground-ink';
import { useScreenMarkupStore } from '@/stores/screenMarkup.store';
import { LiveInputTranscript } from '@/lib/voice/live-input-transcription';
import { startVoiceRecording, type VoiceRecorder } from '@/lib/voice/recorder';
import { resolveVoiceConfig } from '@/lib/voice/config';
import { bytesToBase64, encodeWavPcm16 } from '@/lib/voice/wav';
import { cleanTranscript } from '@/lib/voice/transcript';
import { aiStt, liveVideoFrame, onEngineNotification } from '@/lib/rpc';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useVoiceStore } from '@/stores/voice.store';
import { sessionHandleOrNull } from '@/stores/session/access';

export interface HttpAutomationEntry { readonly role: 'user' | 'assistant'; readonly text: string }
interface HttpAutomationState {
  readonly active: boolean;
  readonly phase: AutomationPhase;
  readonly sessionId: string | null;
  readonly activity: string | null;
  readonly feedback: string | null;
  readonly liveText: string;
  readonly listening: boolean;
  readonly analyser: AnalyserNode | null;
  readonly transcript: readonly HttpAutomationEntry[];
  readonly start: (listen?: boolean) => Promise<void>;
  readonly submit: (text: string) => void;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: () => Promise<void>;
}
let runtime: HttpAutomation | null = null;
let speech: SpeechDispatch | null = null;
let watch: ScreenWatch | null = null;
let openingMic: Promise<void> | null = null;
let runner: LiveTaskRunner | null = null;
let history: HistoryArchive | null = null;
let mic: VoiceRecorder | null = null;
let captions: LiveInputTranscript | null = null;
let generation = 0;
let setup: AbortController | null = null;
let startPending: Promise<void> | null = null;
let attachMicrophone: (() => Promise<void>) | null = null;
let detach: Array<() => void> = [];
// HTTP simplex is half-duplex: while the AI speaks (and briefly after), the microphone must
// not transcribe the speaker output as a new user instruction (echo / self-trigger loop).
let echoGuardUntil = 0;

function echoGuarded(): boolean {
  if (isSpeaking()) {
    echoGuardUntil = Date.now() + 350;
    return true;
  }
  return Date.now() < echoGuardUntil;
}

function failure(error: unknown): string {
  return redactSecrets(error instanceof Error ? error.message : String(error), useAiModelsStore.getState().models.map((model) => model.apiKey));
}

function report(update: AutomationUpdate): void {
  const { assistant, slow, ...patch } = update;
  useHttpAutomationStore.setState((state) => ({ ...patch,
    ...(assistant ? { transcript: [...state.transcript, { role: 'assistant' as const, text: assistant }] } : {}),
  }));
  if (assistant) {
    speech?.interrupt();
    if (useVoiceStore.getState().speakReplies) {
      echoGuardUntil = Date.now() + 350;
      speakReply(assistant, useVoiceStore.getState().language);
    }
  }
  if (slow === 'thinking') useDualBrainStore.getState().setThinking();
  else if (slow) useDualBrainStore.getState().setResult(slow.decision, slow.nextStep || slow.reason);
}

export const useHttpAutomationStore = create<HttpAutomationState>((set, get) => ({
  active: false, phase: 'listening', sessionId: null, activity: null, feedback: null,
  liveText: '', listening: false, analyser: null, transcript: [],
  start: (listen = true) => {
    if (startPending) return startPending;
    if (get().active) {
      if (!listen || get().listening || !attachMicrophone) return Promise.resolve();
      openingMic ??= attachMicrophone().finally(() => { openingMic = null; });
      return openingMic;
    }
    const mine = ++generation;
    const controller = new AbortController();
    setup = controller;
    const signal = controller.signal;
    const pending = (async () => {
      const device = useDeviceStore.getState();
      const deviceId = device.activeId;
      const model = useAiModelsStore.getState().active();
      if (!deviceId || device.devices.find((item) => item.id === deviceId)?.status !== 'connected') {
        throw new Error('请先连接并选择设备');
      }
      if (!model?.baseUrl.trim() || !model.model.trim()) throw new Error('请先配置 HTTP 视觉模型');
      if (useChatStore.getState().busy) throw new Error('其他 AI 会话正在运行，请先停止');
      if (useDualBrainStore.getState().sessionId) throw new Error('请先结束当前自动化通话');
      const permission = useChatStore.getState().permission;
      if (!await ensureAutomationConsent(model.baseUrl, 'screen', permission, signal)) throw new Error('未允许向 HTTP 模型发送画面');
      if (mine !== generation || signal.aborted) return;
      if (useChatStore.getState().permission !== permission) throw new Error('权限已切换，请重新发起');
      if (useDeviceStore.getState().activeId !== deviceId) throw new Error('设备已切换');
      if (useAiModelsStore.getState().active() !== model) throw new Error('模型配置已切换');
      const sessionId = `http-${crypto.randomUUID()}`;
      const current = (): boolean => mine === generation && !signal.aborted && get().active;
      const guard = (): void => {
        if (!current()) throw new DOMException('已取消', 'AbortError');
        if (useDeviceStore.getState().activeId !== deviceId) throw new Error('设备已切换');
        if (useChatStore.getState().permission !== permission) throw new Error('权限已切换，请重新发起');
        const latest = useAiModelsStore.getState().active();
        if (latest?.id !== model.id || latest.baseUrl !== model.baseUrl || latest.model !== model.model || latest.apiKey !== model.apiKey) {
          throw new Error('模型配置已切换，请重新发起');
        }
      };
      const capture = async (requestSignal: AbortSignal, after?: AutomationFrame): Promise<AutomationFrame> => {
        guard();
        if (after) await abortableDelay(180, requestSignal);
        if (requestSignal.aborted) throw new DOMException('已取消', 'AbortError');
        const frame = await liveVideoFrame(deviceId, after?.index, after?.ts);
        if (frame.target) recordForegroundTarget(deviceId, frame.target);
        guard();
        if (requestSignal.aborted) throw new DOMException('已取消', 'AbortError');
        if (after && (frame.index <= after.index || frame.ts <= after.ts)) throw new Error('动作后没有新画面，已停止以避免重复操作');
        const strokes = useScreenMarkupStore.getState().strokes[deviceId] ?? [];
        const dataUrl = strokes.length ? await compositeMarkupJpeg(frame.image, strokes) : frame.image;
        guard();
        if (requestSignal.aborted) throw new DOMException('已取消', 'AbortError');
        return { dataUrl, index: frame.index, ts: frame.ts };
      };
      const platform = devicePlatform(device.devices.find((item) => item.id === deviceId));
      const archive = new HistoryArchive(sessionId);
      history = archive;
      const dialogue = new ActionDialogue(model, platform, {
        history: archive, contextTokens: model.contextWindow, prefill: true, prefillSignal: signal,
      });
      const observer = new ScreenWatch({
        capture,
        onArchive: (frame, ratio) => { archive.append({ kind: 'frame', text: `画面变化 ${(ratio * 100).toFixed(1)}%`, frames: [frame] }); },
        mode: () => {
          if (!current() || get().phase === 'paused' || get().phase === 'error') return 'paused';
          if (speech?.speaking) return 'speaking';
          if (runtime?.busy) return get().activity === '慢脑验收中' ? 'thinking' : 'active';
          return get().listening ? 'idle' : 'paused';
        },
        onProbe: (frame, ratio) => current() && runtime ? runtime.observe(frame, ratio) : Promise.resolve(false),
      });
      watch = observer;
      const writer = new LiveTaskRunner((activity, feedback) => { if (current()) set({ activity, feedback }); }, undefined, { delegateTasks: false });
      runner = writer;
      runtime = new HttpAutomation({
        capture,
        watch: observer,
        fast: (input) => { guard(); return dialogue.fast(input); },
        slow: async (input) => { guard(); return await dialogue.review(input); },
        execute: async (tool, json, requestSignal) => {
          guard();
          writer.acceptInstruction();
          const abort = (): void => writer.stop();
          requestSignal.addEventListener('abort', abort, { once: true });
          try {
            if (requestSignal.aborted) throw new DOMException('已取消', 'AbortError');
            let content: string;
            try {
              const mapped = deviceCommand(platform, tool, json);
              content = await writer.run(crypto.randomUUID(), mapped.name, mapped.json, mapped.name);
            }
            catch (error) { content = JSON.stringify({ status: 'error', message: failure(error) }); }
            guard();
            if (requestSignal.aborted) throw new DOMException('已取消', 'AbortError');
            const source = sessionHandleOrNull()?.getState().frames[deviceId];
            return { content, after: { dataUrl: '', index: source?.index ?? -1, ts: Date.now() / 1000 } };
          } finally { requestSignal.removeEventListener('abort', abort); }
        },
        ink: (instruction) => { applyForegroundInk(deviceId, instruction); },
        cancelActions: () => writer.stopAndDrain(''),
        report: (update) => { if (current()) report(update); },
        history: archive,
      });
      echoGuardUntil = 0;
      set({ active: true, sessionId, phase: 'listening', feedback: null, activity: null, transcript: [] });
      useDualBrainStore.getState().beginSession(sessionId);
      speech = new SpeechDispatch(runtime, (text) => { if (current()) get().submit(text); });
      detach.push(useDryRunStore.subscribe((next, old) => { if (next.enabled !== old.enabled) get().pause(); }));
      detach.push(useDeviceStore.subscribe((next) => {
        if (next.activeId !== deviceId || next.devices.find((item) => item.id === deviceId)?.status !== 'connected') void get().stop();
      }));
      detach.push(useChatStore.subscribe((next) => { if (next.permission !== permission) void get().stop(); }));
      detach.push(useAiModelsStore.subscribe(() => {
        try { guard(); } catch { void get().stop(); }
      }));
      const offEngine = await onEngineNotification((message) => {
        if (!current()) return;
        if (message.method === 'safety.stop' || (message.method === 'safety.interrupt' &&
          (!message.params.deviceId || message.params.deviceId === deviceId))) get().pause();
      });
      if (!current()) { offEngine(); return; }
      detach.push(offEngine);
      observer.start();
      attachMicrophone = async () => {
        if (get().listening) return;
        guard();
        const recognition = resolveVoiceConfig(useVoiceStore.getState(), model);
        if (!recognition.ok) throw new Error(recognition.error);
        const config = recognition.config;
        if (config.protocol !== 'local' && !await ensureAutomationConsent(config.baseUrl, 'audio', permission, signal)) {
          throw new Error('未允许向识别服务发送语音');
        }
        if (!current()) return;
        guard();
        captions = new LiveInputTranscript({
          activity: { thresholdDbfs: -45, silenceEndMs: 650 }, partialIntervalFrames: 13, requireFinalRecognition: true,
          onIssue: (issue) => { if (current() && issue) set({ feedback: issue }); },
          recognize: async (samples, rate) => {
            guard();
            const result = await aiStt({ ...config, audioBase64: bytesToBase64(encodeWavPcm16(samples, rate)) });
            guard();
            return cleanTranscript(result.text);
          },
          onUpdate: (caption) => {
            if (!current() || echoGuarded()) return;
            set({ liveText: caption.final ? '' : caption.text });
            speech?.update(caption, useVoiceStore.getState().early !== 'off');
          },
        });
        const opened = await startVoiceRecording({ streamOnly: true, onAudio: (samples, rate) => { if (current() && !echoGuarded()) captions?.observe(samples, rate); } });
        if (!current()) { opened.cancel(); return; }
        mic = opened;
        set({ listening: true, analyser: opened.analyser });
      };
      if (listen) await attachMicrophone();
    })().catch(async (error: unknown) => {
      if (mine !== generation) return;
      const message = failure(error);
      await get().stop();
      set({ phase: 'error', feedback: message });
      throw new Error(message, { cause: error });
    }).finally(() => { if (startPending === pending) startPending = null; });
    startPending = pending;
    return pending;
  },
  submit: (text) => {
    if (!get().active || !runtime || !text.trim()) return;
    speech?.interrupt();
    stopSpeaking();
    const op = taskCommand(text);
    if (op === 'stop' || op === 'pause') { get().pause(); return; }
    if (op === 'resume') { get().resume(); return; }
    if (op === 'status') { set({ feedback: get().activity ?? '等待指令' }); return; }
    set((state) => ({ transcript: [...state.transcript, { role: 'user', text: text.trim() }] }));
    useDualBrainStore.getState().setResult('none', '');
    void runtime.submit(text).catch((error: unknown) => set({ feedback: failure(error), phase: 'error' }));
  },
  pause: () => { speech?.interrupt(); stopSpeaking(); echoGuardUntil = 0; runtime?.pause(); },
  resume: () => { void runtime?.resume().catch((error: unknown) => set({ feedback: failure(error) })); },
  stop: async () => {
    generation++;
    echoGuardUntil = 0;
    setup?.abort(); setup = null;
    attachMicrophone = null;
    openingMic = null;
    speech = null;
    watch?.stop(); watch = null;
    stopSpeaking();
    const endingHistory = history; history = null;
    captions?.stop(); captions = null;
    mic?.cancel(); mic = null;
    for (const dispose of detach) dispose();
    detach = [];
    const ending = runtime; runtime = null;
    runner?.dispose(); runner = null;
    useDualBrainStore.getState().endSession(get().sessionId);
    set({ active: false, phase: 'listening', sessionId: null, analyser: null, listening: false, liveText: '', activity: null });
    await ending?.close();
    await endingHistory?.close().catch(() => undefined);
  },
}));

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => { void useHttpAutomationStore.getState().stop(); });
