/**
 * Main-window side of the foreground overlay. The compact bar and the full-screen ink
 * layer run in separate WebViews with their own stores, so one bridge publishes snapshots
 * and executes overlay actions against the real stores (voice session, HTTP automation,
 * Agent queue, window focus, ink drawer).
 */
import { dispatchAutomationInput } from '@/lib/ai/automation-input';
import { setUserInkClearer } from '@/lib/ai/foreground-ink';
import {
  VOICE_HUD_CHANNEL,
  isVoiceHudMessage,
  type VoiceHudAction,
  type VoiceHudMessage,
  type VoiceHudSnapshot,
  buildVoiceHudSnapshot,
} from '@/lib/voice/hud-state';
import { isInkColor, isInkTool } from '@/lib/voice/ink';
import { useAiInkStore } from '@/stores/aiInk.store';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useToastStore } from '@/stores/toast.store';
import { useVoiceHudStore } from '@/stores/voiceHud.store';
import { useVoiceStore } from '@/stores/voice.store';

import { hideVoiceBubbleWindow, showVoiceBubbleWindow } from './voice-bubble';
import {
  closeVoiceHudWindow,
  focusVoiceHudMainWindow,
  hideInkVoiceWindow,
  openVoiceHudWindow,
  showInkVoiceWindow,
} from './voice-hud';

export function voiceHudSnapshot(): VoiceHudSnapshot {
  const chrome = useVoiceHudStore.getState();
  const hasAiInk = useAiInkStore.getState().marks.length > 0;
  return buildVoiceHudSnapshot(
    {
      live: useLiveVideoStore.getState(),
      http: useHttpAutomationStore.getState(),
      chat: useChatStore.getState(),
      voice: useVoiceStore.getState(),
      device: useDeviceStore.getState(),
      aiInk: useAiInkStore.getState(),
    },
    {
      captions: chrome.captions,
      drawerOpen: chrome.drawerOpen,
      inkEnabled: chrome.inkEnabled,
      inkTool: chrome.inkTool,
      inkColor: chrome.inkColor,
      hasInk: chrome.hasInk || hasAiInk,
    },
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export type VoiceHudActionSender = (message: VoiceHudMessage) => void;

/** Execute one overlay action against the live main-window stores. */
export async function handleVoiceHudAction(
  action: VoiceHudAction,
  send?: VoiceHudActionSender,
): Promise<{ readonly ok: boolean; readonly message?: string }> {
  switch (action.type) {
    case 'submit': {
      const text = action.text.trim();
      if (!text) return { ok: false, message: '请输入指令' };
      if (useDualBrainStore.getState().enabled && dispatchAutomationInput(text)) return { ok: true };
      const receipt = useChatStore.getState().submitTask({ text }, 'queue');
      return receipt.status === 'rejected' ? { ok: false, message: receipt.message } : { ok: true };
    }
    case 'stop': {
      const http = useHttpAutomationStore.getState();
      if (http.active) {
        if (http.phase === 'paused') http.resume();
        else http.pause();
        return { ok: true };
      }
      const live = useLiveVideoStore.getState();
      if (live.active) {
        live.interrupt();
        return { ok: true };
      }
      const chat = useChatStore.getState();
      if (chat.tasks.active || chat.busy || chat.tasks.queue.length > 0) {
        chat.cancel();
        return { ok: true };
      }
      const voice = useVoiceStore.getState();
      if (voice.recording || voice.transcribing) {
        voice.cancelRecording();
        return { ok: true };
      }
      return { ok: true };
    }
    case 'end': {
      const http = useHttpAutomationStore.getState();
      if (http.active) {
        try {
          await http.stop();
          return { ok: true };
        } catch (error) {
          return { ok: false, message: messageOf(error) };
        }
      }
      const live = useLiveVideoStore.getState();
      if (live.active) {
        try {
          await live.stop();
          return { ok: true };
        } catch (error) {
          return { ok: false, message: messageOf(error) };
        }
      }
      return { ok: true };
    }
    case 'focus': {
      // Leave drawing first so the interactive ink layer stops covering the main window.
      const overlay = useVoiceHudStore.getState();
      if (overlay.inkEnabled) overlay.setInkEnabled(false);
      try {
        await focusVoiceHudMainWindow();
        return { ok: true };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    }
    case 'close': {
      send?.({ kind: 'ink-clear' });
      useAiInkStore.getState().clear();
      useVoiceHudStore.getState().setVisible(false);
      return { ok: true };
    }
    case 'toggle-drawer': {
      const state = useVoiceHudStore.getState();
      state.setDrawerOpen(!state.drawerOpen);
      return { ok: true };
    }
    case 'toggle-draw': {
      const state = useVoiceHudStore.getState();
      state.setInkEnabled(!state.inkEnabled);
      return { ok: true };
    }
    case 'set-ink-tool': {
      if (!isInkTool(action.tool)) return { ok: false, message: '未知画笔工具' };
      useVoiceHudStore.getState().setInkTool(action.tool);
      return { ok: true };
    }
    case 'set-ink-color': {
      if (!isInkColor(action.color)) return { ok: false, message: '未知画笔颜色' };
      useVoiceHudStore.getState().setInkColor(action.color);
      return { ok: true };
    }
    case 'clear-ink': {
      send?.({ kind: 'ink-clear' });
      useAiInkStore.getState().clear();
      useVoiceHudStore.getState().setHasInk(false);
      return { ok: true };
    }
    case 'toggle-captions': {
      const state = useVoiceHudStore.getState();
      state.setCaptions(!state.captions);
      return { ok: true };
    }
  }
}

export interface VoiceHudBridgeOptions {
  /** Override the bubble auto-dismiss delays (ms); tests use short values. */
  readonly bubbleTtlMs?: { readonly user?: number; readonly assistant?: number };
}

export function startVoiceHudBridge(options: VoiceHudBridgeOptions = {}): () => void {
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(VOICE_HUD_CHANNEL);
  const bubbleTtl = {
    user: options.bubbleTtlMs?.user ?? 5000,
    assistant: options.bubbleTtlMs?.assistant ?? 10000,
  };
  let disposed = false;
  let seq = 0;
  let layoutApplied = '';
  let bubbleApplied = '';
  let layoutChain = Promise.resolve();
  let bubbleChain = Promise.resolve();
  let publishTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPublished = '';
  let bubbleTimer: ReturnType<typeof setTimeout> | null = null;
  let timedBubbleKey = '';
  let dismissedBubbleKey = '';
  const seen = new Set<string>();

  const send = (message: VoiceHudMessage): void => {
    if (disposed || !channel) return;
    channel.postMessage(message);
  };
  const reportError = (error: unknown): void => {
    useToastStore.getState().push(messageOf(error), undefined, 'error');
  };
  const rawSnapshot = (): VoiceHudSnapshot => voiceHudSnapshot();
  const keyOf = (bubble: VoiceHudSnapshot['bubble']): string => (bubble ? `${bubble.role}:${bubble.text}` : '');
  /** Hide an auto-dismissed bubble without changing the stores; a new utterance brings it back. */
  const visibleSnapshot = (): VoiceHudSnapshot => {
    const snapshot = rawSnapshot();
    if (snapshot.bubble && keyOf(snapshot.bubble) === dismissedBubbleKey) return { ...snapshot, bubble: null };
    return snapshot;
  };

  const publishNow = (force = false): void => {
    if (disposed || !channel) return;
    const snapshot = visibleSnapshot();
    const serialized = JSON.stringify(snapshot);
    if (!force && serialized === lastPublished) return;
    lastPublished = serialized;
    seq += 1;
    send({ kind: 'state', seq, snapshot });
  };
  /** Coalesce streaming caption/activity updates to ~20 Hz and drop identical snapshots. */
  const schedulePublish = (): void => {
    if (publishTimer !== null || disposed) return;
    publishTimer = setTimeout(() => {
      publishTimer = null;
      publishNow();
    }, 50);
  };

  const clearBubbleTimer = (): void => {
    if (bubbleTimer !== null) {
      clearTimeout(bubbleTimer);
      bubbleTimer = null;
    }
  };

  const applyBubble = async (): Promise<void> => {
    if (disposed) return;
    const state = useVoiceHudStore.getState();
    const present = state.visible && visibleSnapshot().bubble !== null;
    const key = present ? '1' : '';
    if (key === bubbleApplied) return;
    bubbleApplied = key;
    if (present) await showVoiceBubbleWindow();
    else await hideVoiceBubbleWindow();
  };
  const scheduleBubble = (): void => {
    bubbleChain = bubbleChain.then(applyBubble).catch(reportError);
  };

  /** Auto-dismiss the bubble after the latest utterance settles; streaming text keeps resetting it. */
  const syncBubbleTtl = (): void => {
    const state = useVoiceHudStore.getState();
    const raw = rawSnapshot();
    const key = keyOf(raw.bubble);
    if (!state.visible || !key) {
      clearBubbleTimer();
      timedBubbleKey = '';
      if (!key) dismissedBubbleKey = '';
      return;
    }
    if (key === dismissedBubbleKey) {
      clearBubbleTimer();
      return;
    }
    if (key === timedBubbleKey && bubbleTimer !== null) return;
    clearBubbleTimer();
    timedBubbleKey = key;
    const role = raw.bubble?.role === 'assistant' ? 'assistant' : 'user';
    bubbleTimer = setTimeout(() => {
      bubbleTimer = null;
      if (disposed) return;
      dismissedBubbleKey = key;
      publishNow(true);
      scheduleBubble();
    }, bubbleTtl[role]);
  };

  const applyLayout = async (): Promise<void> => {
    if (disposed) return;
    const state = useVoiceHudStore.getState();
    const hasAiInk = useAiInkStore.getState().marks.length > 0;
    const signature = `${state.visible}|${state.drawerOpen}|${state.inkEnabled}|${hasAiInk ? '1' : ''}`;
    if (signature === layoutApplied) return;
    const wasEmpty = layoutApplied === '';
    layoutApplied = signature;
    if (!state.visible) {
      if (!wasEmpty) {
        if (hasAiInk) useAiInkStore.getState().clear();
        send({ kind: 'ink-clear' });
        await hideInkVoiceWindow();
        await closeVoiceHudWindow();
      }
      return;
    }
    if (state.inkEnabled) {
      await closeVoiceHudWindow();
      await showInkVoiceWindow(true);
      return;
    }
    if (hasAiInk) {
      // AI marks stay visible click-through while the AI works; the compact bar remains
      // the only interactive surface, so close/drag stay reliable.
      await showInkVoiceWindow(false);
      await openVoiceHudWindow(state.drawerOpen);
      return;
    }
    await hideInkVoiceWindow();
    await openVoiceHudWindow(state.drawerOpen);
  };
  const scheduleLayout = (): void => {
    layoutChain = layoutChain.then(applyLayout).catch(reportError);
  };

  const sync = (): void => {
    if (disposed) return;
    if (!useVoiceHudStore.getState().visible && useAiInkStore.getState().marks.length > 0) {
      useAiInkStore.getState().clear();
      return;
    }
    syncBubbleTtl();
    schedulePublish();
    scheduleLayout();
    scheduleBubble();
  };

  const acknowledge = (id: string, result: { readonly ok: boolean; readonly message?: string }): void => {
    send({ kind: 'ack', id, ok: result.ok, ...(result.message ? { message: result.message } : {}) });
  };

  const receive = (raw: unknown): void => {
    if (disposed || !isVoiceHudMessage(raw)) return;
    if (raw.kind === 'request') {
      publishNow(true);
      return;
    }
    if (raw.kind === 'ink-has') {
      if (typeof raw.hasInk === 'boolean') useVoiceHudStore.getState().setHasInk(raw.hasInk);
      return;
    }
    if (raw.kind !== 'action' || seen.has(raw.id)) return;
    seen.add(raw.id);
    if (seen.size > 200) {
      const oldest = seen.values().next().value;
      if (oldest) seen.delete(oldest);
    }
    void handleVoiceHudAction(raw.action, send)
      .then((result) => acknowledge(raw.id, result))
      .catch((error: unknown) => acknowledge(raw.id, { ok: false, message: messageOf(error) }));
  };

  channel?.addEventListener('message', (event: MessageEvent) => receive(event.data));
  const unsubscribers = [
    useLiveVideoStore.subscribe(sync),
    useHttpAutomationStore.subscribe(sync),
    useChatStore.subscribe(sync),
    useVoiceStore.subscribe(sync),
    useDeviceStore.subscribe(schedulePublish),
    useVoiceHudStore.subscribe(sync),
    useAiInkStore.subscribe(sync),
  ];
  setUserInkClearer(() => {
    send({ kind: 'ink-clear' });
    useVoiceHudStore.getState().setHasInk(false);
  });
  syncBubbleTtl();
  publishNow(true);
  scheduleLayout();
  scheduleBubble();

  return () => {
    disposed = true;
    setUserInkClearer(null);
    if (publishTimer !== null) clearTimeout(publishTimer);
    clearBubbleTimer();
    for (const unsubscribe of unsubscribers) unsubscribe();
    channel?.close();
  };
}
