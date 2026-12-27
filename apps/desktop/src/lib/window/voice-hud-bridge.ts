/**
 * Main-window side of the foreground overlay. The compact bar and the full-screen ink
 * layer run in separate WebViews with their own stores, so one bridge publishes snapshots
 * and executes overlay actions against the real stores (voice session, HTTP automation,
 * Agent queue, window focus, ink drawer).
 */
import { dispatchAutomationInput } from '@/lib/ai/automation-input';
import {
  VOICE_HUD_CHANNEL,
  isVoiceHudMessage,
  type VoiceHudAction,
  type VoiceHudMessage,
  type VoiceHudSnapshot,
  buildVoiceHudSnapshot,
} from '@/lib/voice/hud-state';
import { isInkColor, isInkTool } from '@/lib/voice/ink';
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
  return buildVoiceHudSnapshot(
    {
      live: useLiveVideoStore.getState(),
      http: useHttpAutomationStore.getState(),
      chat: useChatStore.getState(),
      voice: useVoiceStore.getState(),
      device: useDeviceStore.getState(),
    },
    {
      captions: chrome.captions,
      drawerOpen: chrome.drawerOpen,
      inkEnabled: chrome.inkEnabled,
      inkTool: chrome.inkTool,
      inkColor: chrome.inkColor,
      hasInk: chrome.hasInk,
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

export function startVoiceHudBridge(): () => void {
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(VOICE_HUD_CHANNEL);
  let disposed = false;
  let seq = 0;
  let applied = '';
  let layoutChain = Promise.resolve();
  const seen = new Set<string>();

  const send = (message: VoiceHudMessage): void => {
    if (disposed || !channel) return;
    channel.postMessage(message);
  };
  const publish = (): void => {
    if (disposed || !channel) return;
    seq += 1;
    send({ kind: 'state', seq, snapshot: voiceHudSnapshot() });
  };
  const acknowledge = (id: string, result: { readonly ok: boolean; readonly message?: string }): void => {
    send({ kind: 'ack', id, ok: result.ok, ...(result.message ? { message: result.message } : {}) });
  };

  const applyLayout = async (): Promise<void> => {
    if (disposed) return;
    const state = useVoiceHudStore.getState();
    const bubble = voiceHudSnapshot().bubble;
    const bubbleKey = state.visible && bubble ? '1' : '';
    const signature = `${state.visible}|${state.drawerOpen}|${state.inkEnabled}|${state.hasInk}|${bubbleKey}`;
    if (signature === applied) return;
    const wasEmpty = applied === '';
    applied = signature;
    const syncBubble = async (): Promise<void> => {
      if (bubble) await showVoiceBubbleWindow();
      else await hideVoiceBubbleWindow();
    };
    if (!state.visible) {
      if (!wasEmpty) {
        send({ kind: 'ink-clear' });
        await hideVoiceBubbleWindow();
        await hideInkVoiceWindow();
        await closeVoiceHudWindow();
      }
      return;
    }
    if (state.inkEnabled) {
      await closeVoiceHudWindow();
      await showInkVoiceWindow(true);
      await syncBubble();
      return;
    }
    if (state.hasInk) {
      await showInkVoiceWindow(false);
      await openVoiceHudWindow(state.drawerOpen);
      await syncBubble();
      return;
    }
    await hideInkVoiceWindow();
    await openVoiceHudWindow(state.drawerOpen);
    await syncBubble();
  };
  const scheduleLayout = (): void => {
    layoutChain = layoutChain.then(applyLayout).catch((error: unknown) => {
      useToastStore.getState().push(messageOf(error), undefined, 'error');
    });
  };

  const receive = (raw: unknown): void => {
    if (disposed || !isVoiceHudMessage(raw)) return;
    if (raw.kind === 'request') {
      publish();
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
  const sync = (): void => {
    publish();
    scheduleLayout();
  };
  const unsubscribers = [
    useLiveVideoStore.subscribe(sync),
    useHttpAutomationStore.subscribe(sync),
    useChatStore.subscribe(sync),
    useVoiceStore.subscribe(sync),
    useDeviceStore.subscribe(publish),
    useVoiceHudStore.subscribe(sync),
  ];
  publish();
  scheduleLayout();

  return () => {
    disposed = true;
    for (const unsubscribe of unsubscribers) unsubscribe();
    channel?.close();
  };
}
