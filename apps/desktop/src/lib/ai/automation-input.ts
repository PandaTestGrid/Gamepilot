/** One entry for typed and recognized goals; protocol chooses transport, never an Agent handoff. */
import { useDualBrainStore } from '@/stores/dualBrain.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import { useLiveVideoStore } from '@/stores/liveVideo.store';
import { useVoiceModelStore } from '@/stores/voiceModel.store';
import { useToastStore } from '@/stores/toast.store';

let inputRevision = 0;
let realtimeOpening: Promise<void> | null = null;

function startTextSession(): Promise<void> {
  if (!realtimeOpening) {
    realtimeOpening = useLiveVideoStore.getState().start(false).finally(() => { realtimeOpening = null; });
  }
  return realtimeOpening;
}

export function startAutomationConversation(): Promise<void> {
  return useVoiceModelStore.getState().protocol === 'http'
    ? useHttpAutomationStore.getState().start(true)
    : useLiveVideoStore.getState().start();
}

/** True means this input belongs to automation (including a visible rejection), not Agent. */
export function dispatchAutomationInput(text: string): boolean {
  if (!useDualBrainStore.getState().enabled) return false;
  if (!text.trim()) return true;
  const revision = ++inputRevision;
  const protocol = useVoiceModelStore.getState().protocol;
  const start = protocol === 'http'
    ? useHttpAutomationStore.getState().start(false)
    : startTextSession();
  void start.then(() => {
    if (revision !== inputRevision || !useDualBrainStore.getState().enabled || useVoiceModelStore.getState().protocol !== protocol) return;
    if (protocol === 'http') useHttpAutomationStore.getState().submit(text);
    else useLiveVideoStore.getState().submitInstruction(text);
  }).catch((error: unknown) => {
    useToastStore.getState().push(error instanceof Error ? error.message : String(error), undefined, 'error');
  });
  return true;
}

/** Global PTT must not open a second recorder during HTTP continuous listening. */
export function interruptHttpAutomation(state: unknown): boolean {
  const session = useHttpAutomationStore.getState();
  if (!session.active) return false;
  if (state === 'down') session.pause();
  return true;
}
