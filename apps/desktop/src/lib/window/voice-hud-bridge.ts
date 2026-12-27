/**
 * Main-window side of the voice companion bar. The overlay has its own WebView and
 * Zustand stores, so one bridge publishes read-only snapshots and executes its actions
 * against the real stores (voice session, HTTP automation, Agent queue, window focus).
 */
import { dispatchAutomationInput } from '@/lib/ai/automation-input';
import {
  VOICE_HUD_CHANNEL,
  buildVoiceHudSnapshot,
  isVoiceHudMessage,
  type VoiceHudAction,
  type VoiceHudMessage,
  type VoiceHudSnapshot,
} from '@/lib/voice/hud-state';
import { useChatStore } from '@/stores/chat.store';
import { useDeviceStore } from '@/stores/device.store';
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceHudStore } from '@/stores/voiceHud.store';
import { useVoiceStore } from '@/stores/voice.store';

import { focusVoiceHudMainWindow, openVoiceHudWindow, setVoiceHudVisible } from './voice-hud';

export function voiceHudSnapshot(): VoiceHudSnapshot {
  return buildVoiceHudSnapshot({
    live: useLiveVideoStore.getState(),
    http: useHttpAutomationStore.getState(),
    chat: useChatStore.getState(),
    voice: useVoiceStore.getState(),
    device: useDeviceStore.getState(),
  });
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Execute one overlay action against the live main-window stores. */
export async function handleVoiceHudAction(action: VoiceHudAction): Promise<{ readonly ok: boolean; readonly message?: string }> {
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
      try {
        await focusVoiceHudMainWindow();
        return { ok: true };
      } catch (error) {
        return { ok: false, message: messageOf(error) };
      }
    }
    case 'close': {
      try {
        await setVoiceHudVisible(false);
      } catch {
        useVoiceHudStore.getState().setVisible(false);
      }
      return { ok: true };
    }
  }
}

export function startVoiceHudBridge(): () => void {
  const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(VOICE_HUD_CHANNEL);
  let disposed = false;
  let seq = 0;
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
  const receive = (raw: unknown): void => {
    if (disposed || !isVoiceHudMessage(raw)) return;
    if (raw.kind === 'request') {
      publish();
      return;
    }
    if (raw.kind !== 'action' || seen.has(raw.id)) return;
    seen.add(raw.id);
    if (seen.size > 200) {
      const oldest = seen.values().next().value;
      if (oldest) seen.delete(oldest);
    }
    void handleVoiceHudAction(raw.action)
      .then((result) => acknowledge(raw.id, result))
      .catch((error: unknown) => acknowledge(raw.id, { ok: false, message: messageOf(error) }));
  };

  channel?.addEventListener('message', (event: MessageEvent) => receive(event.data));
  const unsubscribers = [
    useLiveVideoStore.subscribe(publish),
    useHttpAutomationStore.subscribe(publish),
    useChatStore.subscribe(publish),
    useVoiceStore.subscribe(publish),
    useDeviceStore.subscribe(publish),
  ];
  if (useVoiceHudStore.getState().visible) {
    void openVoiceHudWindow().catch(() => {
      useVoiceHudStore.getState().setVisible(false);
    });
  }
  publish();

  return () => {
    disposed = true;
    for (const unsubscribe of unsubscribers) unsubscribe();
    channel?.close();
  };
}
