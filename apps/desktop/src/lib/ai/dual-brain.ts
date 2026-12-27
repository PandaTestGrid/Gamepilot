/**
 * Realtime dual-brain controller.
 *
 * Fast brain = configured duplex model (kept untouched). This controller listens to the
 * shared timeline, asks the active HTTP vision model (slow brain) for a low-thinking
 * plan/verification, and injects short internal notices into the live session.
 */
import { permissionAutoConfirms, type AgentToolPermission } from '@/lib/ai/agent-tool-permissions';
import { ensureEgressConsent } from '@/lib/ai/egress-consent';
import { annotatedFrameDataUrl } from '@/lib/device/annotated-frame';
import { devLog, liveVideoBrainNotice, liveVideoPushFrame } from '@/lib/rpc';
import { useAiModelsStore } from '@/stores/aiModels.store';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { chatOnce } from './ai-chat-once';
import {
  buildSlowBrainMessages,
  formatSlowBrainNotice,
  parseSlowBrainResult,
  type DualBrainDecision,
  type DualBrainTimelineEntry,
} from './dual-brain-prompt';

type SlowTrigger = 'plan' | 'verify';
type TimelineKind = DualBrainTimelineEntry['kind'];

interface ActiveSession {
  readonly sessionId: string;
  readonly getPhase: () => string;
}

interface InFlight {
  readonly controller: AbortController;
  readonly epoch: number;
  readonly progress: number;
}

const TIMELINE_LIMIT = 80;
const MIN_SLOW_INTERVAL_MS = 800;
const MAX_INJECTION_STREAK = 3;
const NOTICE_WAIT_MS = 3000;

let active: ActiveSession | null = null;
let epoch = 0;
let progress = 0;
let timeline: DualBrainTimelineEntry[] = [];
let goal = '';
let assistantBuffer = '';
let lastFinal = { text: '', at: 0 };
let inFlight: InFlight | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | null = null;
let pendingTrigger: SlowTrigger | null = null;
let lastRequestAt = 0;
let injectionStreak = 0;
let noticeSeq = 0;

function setError(message: string): void {
  if (active) useDualBrainStore.getState().setError(message);
  devLog(`双脑慢脑：${message}`);
}

function addTimeline(kind: TimelineKind, text: string): void {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  if (!cleaned) return;
  timeline.push({ at: Date.now(), kind, text: cleaned.slice(0, 4000) });
  if (timeline.length > TIMELINE_LIMIT) timeline = timeline.slice(-TIMELINE_LIMIT);
}

function clearPending(): void {
  if (pendingTimer !== null) {
    clearTimeout(pendingTimer);
    pendingTimer = null;
  }
  pendingTrigger = null;
}

function cancelInFlight(): void {
  clearPending();
  const current = inFlight;
  inFlight = null;
  current?.controller.abort();
}

function ensureScreenAllowed(baseUrl: string, permission: AgentToolPermission): Promise<boolean> {
  if (!baseUrl.trim()) return Promise.resolve(false);
  if (permissionAutoConfirms(permission)) return Promise.resolve(true);
  const ensure = ensureEgressConsent as unknown as (...args: unknown[]) => Promise<boolean>;
  // Working tree passes permission as the third arg; older builds accept (url, kind, signal).
  const call = ensure.length >= 4
    ? ensure(baseUrl, 'screen', permission)
    : ensure(baseUrl, 'screen');
  return Promise.resolve(call).catch(() => false);
}

function frameBase64Of(dataUrl: string): string | null {
  const prefix = 'data:image/jpeg;base64,';
  return dataUrl.startsWith(prefix) && dataUrl.length > prefix.length
    ? dataUrl.slice(prefix.length)
    : null;
}

async function deliverNotice(
  session: ActiveSession,
  expectedEpoch: number,
  expectedProgress: number,
  content: string,
): Promise<boolean> {
  const deadline = Date.now() + NOTICE_WAIT_MS;
  while (Date.now() < deadline) {
    if (!active || active.sessionId !== session.sessionId || epoch !== expectedEpoch) return false;
    if (progress !== expectedProgress) return false;
    if (session.getPhase() !== 'speaking') break;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!active || active.sessionId !== session.sessionId || epoch !== expectedEpoch) return false;
  if (progress !== expectedProgress) return false;
  if (useChatStore.getState().tasks.active) return false;

  const deviceId = useDeviceStore.getState().activeId;
  if (deviceId) {
    try {
      const dataUrl = await annotatedFrameDataUrl(deviceId);
      if (!active || active.sessionId !== session.sessionId || epoch !== expectedEpoch) return false;
      if (progress !== expectedProgress) return false;
      const base64 = dataUrl ? frameBase64Of(dataUrl) : null;
      if (base64) await liveVideoPushFrame(session.sessionId, base64).catch(() => undefined);
    } catch {
      // The notice can still be delivered without the extra frame.
    }
  }
  if (!active || active.sessionId !== session.sessionId || epoch !== expectedEpoch) return false;
  if (progress !== expectedProgress) return false;
  try {
    await liveVideoBrainNotice(session.sessionId, content, `n${++noticeSeq}`);
    return true;
  } catch (error) {
    setError(error instanceof Error ? error.message : String(error));
    return false;
  }
}

function maybeInject(
  session: ActiveSession,
  requestEpoch: number,
  requestProgress: number,
  decision: DualBrainDecision,
): void {
  if (decision.decision !== 'plan' && decision.decision !== 'verify') return;
  if (decision.taskCompleted || !decision.nextStep) return;
  if (injectionStreak >= MAX_INJECTION_STREAK) return;
  if (useChatStore.getState().tasks.active) return;
  const content = formatSlowBrainNotice(decision);
  void deliverNotice(session, requestEpoch, requestProgress, content).then((sent) => {
    if (
      sent &&
      active?.sessionId === session.sessionId &&
      epoch === requestEpoch &&
      progress === requestProgress
    ) {
      injectionStreak += 1;
    }
  });
}

function scheduleSlow(trigger: SlowTrigger, delayMs = 250): void {
  if (!active || !goal.trim()) return;
  if (useChatStore.getState().tasks.active) return;
  pendingTrigger = trigger;
  if (inFlight) return;
  if (pendingTimer !== null) clearTimeout(pendingTimer);
  const wait = Math.max(delayMs, MIN_SLOW_INTERVAL_MS - (Date.now() - lastRequestAt), 0);
  pendingTimer = setTimeout(() => {
    pendingTimer = null;
    const next = pendingTrigger;
    pendingTrigger = null;
    if (next) void runSlowBrain(next);
  }, wait);
}

async function runSlowBrain(trigger: SlowTrigger): Promise<void> {
  const session = active;
  if (!session || !goal.trim() || inFlight) return;
  if (useChatStore.getState().tasks.active) return;
  const model = useAiModelsStore.getState().active();
  if (!model || !model.baseUrl.trim() || !model.model.trim()) {
    setError('未配置可用的 AI 模型');
    return;
  }
  const permission = useChatStore.getState().permission;
  const allowed = await ensureScreenAllowed(model.baseUrl, permission);
  if (!active || active.sessionId !== session.sessionId) return;
  if (!allowed) {
    setError('未允许把画面发送给慢脑模型');
    return;
  }
  const deviceId = useDeviceStore.getState().activeId;
  if (!deviceId) {
    setError('没有可用的设备画面');
    return;
  }
  let frameDataUrl: string | null;
  try {
    frameDataUrl = await annotatedFrameDataUrl(deviceId);
  } catch (error) {
    setError(`读取画面失败：${error instanceof Error ? error.message : String(error)}`);
    return;
  }
  if (!frameDataUrl) {
    setError('没有可用的设备画面');
    return;
  }
  if (!active || active.sessionId !== session.sessionId) return;

  const requestEpoch = epoch;
  const requestProgress = progress;
  const controller = new AbortController();
  inFlight = { controller, epoch: requestEpoch, progress: requestProgress };
  lastRequestAt = Date.now();
  useDualBrainStore.getState().setThinking();
  devLog(`双脑慢脑开始 ${trigger}（时间线 ${timeline.length} 条）`);

  try {
    const result = await chatOnce(
      {
        baseUrl: model.baseUrl,
        apiKey: model.apiKey,
        model: model.model,
        messages: buildSlowBrainMessages({
          goal,
          trigger,
          timeline: timeline.slice(-24),
          frameDataUrl,
        }),
        temperature: 0.1,
        maxTokens: 1200,
        reasoningEffort: 'low',
      },
      { signal: controller.signal, timeoutMs: 30_000 },
    );
    if (controller.signal.aborted) return;
    if (!active || active.sessionId !== session.sessionId || epoch !== requestEpoch) return;
    if (progress !== requestProgress) {
      // The fast brain moved while slow brain was thinking; discard the stale plan.
      scheduleSlow('verify', 200);
      return;
    }
    const decision = parseSlowBrainResult(result.content ?? '');
    addTimeline(
      'slow',
      decision.taskCompleted
        ? '复核完成'
        : decision.nextStep || decision.reason || decision.decision,
    );
    useDualBrainStore.getState().setResult(
      decision.decision,
      decision.taskCompleted ? '已完成' : decision.nextStep || decision.reason,
    );
    devLog(`双脑慢脑结果 ${decision.decision}${decision.nextStep ? `：${decision.nextStep.slice(0, 120)}` : ''}`);
    if (active?.sessionId === session.sessionId) {
      maybeInject(session, requestEpoch, requestProgress, decision);
    }
  } catch (error) {
    if (controller.signal.aborted) return;
    if (active?.sessionId === session.sessionId && epoch === requestEpoch) {
      setError(error instanceof Error ? error.message : String(error));
    }
  } finally {
    if (inFlight?.controller === controller) {
      inFlight = null;
      if (active?.sessionId === session.sessionId && epoch === requestEpoch && pendingTrigger) {
        const next = pendingTrigger;
        pendingTrigger = null;
        scheduleSlow(next, 250);
      }
    }
  }
}

export function startDualBrainSession(sessionId: string, getPhase: () => string): void {
  if (!useDualBrainStore.getState().enabled) return;
  cancelInFlight();
  epoch += 1;
  progress = 0;
  timeline = [];
  goal = '';
  assistantBuffer = '';
  lastFinal = { text: '', at: 0 };
  lastRequestAt = 0;
  injectionStreak = 0;
  active = { sessionId, getPhase };
  useDualBrainStore.getState().beginSession(sessionId);
}

export function endDualBrainSession(sessionId?: string): void {
  if (sessionId && active && active.sessionId !== sessionId) {
    useDualBrainStore.getState().endSession(sessionId);
    return;
  }
  const ending = active?.sessionId ?? sessionId ?? null;
  epoch += 1;
  cancelInFlight();
  active = null;
  timeline = [];
  goal = '';
  assistantBuffer = '';
  injectionStreak = 0;
  useDualBrainStore.getState().endSession(ending);
}

export function noteDualBrainCaption(caption: { readonly text: string; readonly final: boolean }): void {
  if (!active) return;
  const text = caption.text.trim();
  if (!text || !caption.final) return;
  const now = Date.now();
  if (lastFinal.text === text && now - lastFinal.at < 2000) return;
  lastFinal = { text, at: now };
  // A new user goal invalidates any slow-brain work for the previous goal.
  epoch += 1;
  cancelInFlight();
  progress += 1;
  goal = text;
  assistantBuffer = '';
  injectionStreak = 0;
  addTimeline('user', text);
  useDualBrainStore.getState().reset();
  scheduleSlow('plan', 150);
}

export function noteDualBrainAssistantText(delta: string): void {
  if (!active) return;
  if (delta) assistantBuffer += delta;
}

export function noteDualBrainTurnCompleted(): void {
  if (!active) return;
  const text = assistantBuffer.trim();
  if (text) addTimeline('assistant', text);
  assistantBuffer = '';
  progress += 1;
  scheduleSlow('verify', 250);
}

export function noteDualBrainToolCall(toolName: string, args: string): void {
  if (!active) return;
  addTimeline('tool_call', `${toolName} ${args}`);
}

export function noteDualBrainToolResult(toolName: string, content: string): void {
  if (!active) return;
  let ok = true;
  let text = content;
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && (parsed as Record<string, unknown>).status === 'error') ok = false;
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>;
      const result = record.result ?? record.message ?? record.status;
      if (typeof result === 'string' && result.trim()) text = result;
    }
  } catch {
    // Plain text results are still useful in the timeline.
  }
  addTimeline('tool_result', `${toolName}${ok ? ' 成功' : ' 失败'}：${text}`);
  progress += 1;
  injectionStreak = 0;
  scheduleSlow('verify', 350);
}

/** For tests and future callers: whether a dual-brain session is currently running. */
export function isDualBrainActive(): boolean {
  return Boolean(active);
}
