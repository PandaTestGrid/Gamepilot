import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { recordingFindDuplicates } from '@/lib/rpc/recording';
import { messageOf } from '@/lib/errors';

export function useRecordingDeduplicate({
  deviceId,
  recordingId,
  blocked,
  remove,
  note,
  error,
}: {
  deviceId: string;
  recordingId?: string;
  blocked: boolean;
  remove: (frames: readonly number[]) => Promise<void>;
  note: (text: string) => void;
  error: (text: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const active = useRef(false);
  const current = useRef('');
  const isBlocked = useRef(blocked);
  const key = `${deviceId}:${recordingId ?? ''}`;
  useLayoutEffect(() => {
    current.current = key;
    isBlocked.current = blocked;
  }, [key, blocked]);
  useEffect(
    () => () => {
      current.current = '';
    },
    [],
  );
  const run = async (threshold: number): Promise<void> => {
    if (
      active.current ||
      blocked ||
      !recordingId ||
      !Number.isFinite(threshold) ||
      threshold < 0 ||
      threshold > 1
    )
      return;
    active.current = true;
    setBusy(true);
    try {
      const result = await recordingFindDuplicates(deviceId, recordingId, threshold);
      if (current.current !== key || isBlocked.current) return;
      if (!result.indices.length) {
        note('未发现重复帧');
        return;
      }
      await remove(result.indices);
    } catch (cause) {
      if (current.current === key) error(messageOf(cause));
    } finally {
      active.current = false;
      setBusy(false);
    }
  };
  return { busy, run };
}
