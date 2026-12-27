import { useRef, useState } from 'react';

import { checkRecognizerName, trimRecognizerName } from '@/lib/recognizer/recognizer-name';
import { openAiRecognizerEditor } from '@/lib/window/open-ai-editor';
import { useSessionStore } from '@/stores/session.store';
import type { RecognizerView } from '@/types';

interface RenameDraft {
  readonly label: string;
  readonly value: string;
  readonly error: string | null;
}

export interface MaterialItemActions {
  readonly editing: RenameDraft | null;
  readonly editActive: boolean;
  readonly beginRename: () => void;
  readonly changeName: (value: string) => void;
  readonly submitName: () => void;
  readonly cancelName: () => void;
  readonly blurName: () => void;
  readonly edit: () => void;
  readonly toggle: () => void;
  readonly remove: () => void;
}

/** The list and tile presentations share the same edit session and per-device toggle guard. */
export function useMaterialItemActions(deviceId: string, recognizers: readonly RecognizerView[]) {
  const rename = useSessionStore((state) => state.renameRecognizer);
  const removeRecognizer = useSessionStore((state) => state.removeRecognizer);
  const setRecognizerEnabled = useSessionStore((state) => state.setRecognizerEnabled);
  const workflowRoot = useSessionStore((state) => state.currentWorkflow?.root ?? '');
  const [toggling, setToggling] = useState<ReadonlySet<string>>(new Set());
  const togglesInFlight = useRef(new Set<string>());
  const [editing, setEditing] = useState<RenameDraft | null>(null);
  // A blur after Enter or Escape must not submit the same rename twice.
  const finished = useRef(false);

  const toggleKey = (label: string): string => `${workflowRoot}:${deviceId}:${label}`;
  const toggleRecognizer = async (item: RecognizerView): Promise<void> => {
    const key = toggleKey(item.label);
    if (togglesInFlight.current.has(key)) return;
    togglesInFlight.current.add(key);
    setToggling(new Set(togglesInFlight.current));
    try {
      await setRecognizerEnabled(deviceId, item.label, item.enabled === false);
    } finally {
      togglesInFlight.current.delete(key);
      setToggling(new Set(togglesInFlight.current));
    }
  };

  const actionsFor = (item: RecognizerView, editActive: boolean): MaterialItemActions => {
    const { label } = item;
    const draft = editing?.label === label ? editing : null;
    const submitName = (): void => {
      if (!draft) return;
      const error = checkRecognizerName(draft.value, { current: label, existing: recognizers.map((item) => item.label) });
      if (error) {
        setEditing({ label, value: draft.value, error });
        return;
      }
      finished.current = true;
      setEditing(null);
      const name = trimRecognizerName(draft.value);
      if (name !== label) void rename(deviceId, label, name);
    };
    return {
      editing: draft,
      editActive,
      beginRename: () => {
        finished.current = false;
        setEditing({ label, value: label, error: null });
      },
      changeName: (value) => setEditing({ label, value, error: null }),
      submitName,
      cancelName: () => {
        finished.current = true;
        setEditing(null);
      },
      blurName: () => {
        if (finished.current) {
          finished.current = false;
          return;
        }
        submitName();
      },
      edit: () => openAiRecognizerEditor(deviceId, label),
      toggle: () => { void toggleRecognizer(item); },
      remove: () => { void removeRecognizer(deviceId, label); },
    };
  };

  return { actionsFor, workflowRoot, isToggling: (label: string) => toggling.has(toggleKey(label)) };
}
