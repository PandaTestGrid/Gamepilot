/** 通行区域编辑的会话状态：编辑哪张地图、离开前是否需要保存确认。 */
import { useCallback, useRef, useState } from 'react';
import { messageOf } from '@/lib/errors';

export interface WalkabilityLeaveDialog {
  readonly open: boolean;
  readonly saving: boolean;
  readonly error: string;
  readonly cancel: () => void;
  readonly discard: () => void;
  readonly save: () => void;
}

export function useWalkabilityEditSession() {
  const [mapId, setMapId] = useState<string | null>(null);
  const status = useRef({ dirty: false, busy: false });
  const saveRef = useRef<(() => Promise<boolean>) | null>(null);
  const resolver = useRef<((proceed: boolean) => void) | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const onState = useCallback((dirty: boolean, busy: boolean) => { status.current = { dirty, busy }; }, []);
  const onSaveReady = useCallback((save: (() => Promise<boolean>) | null) => { saveRef.current = save; }, []);
  const close = useCallback(() => { status.current = { dirty: false, busy: false }; setMapId(null); }, []);
  const resolveLeave = (proceed: boolean): void => {
    if (proceed) close();
    setConfirming(false);
    resolver.current?.(proceed);
    resolver.current = null;
  };
  const askLeave = (reason: string): Promise<boolean> => {
    setError(reason);
    setConfirming(true);
    return new Promise(resolve => { resolver.current = resolve; });
  };
  /** Resolves true when editing may be left; unsaved edits are saved first or confirmed away by the user. */
  const leave = async (): Promise<boolean> => {
    if (resolver.current || saving || (status.current.busy && !status.current.dirty)) return false;
    if (status.current.dirty) {
      let failure = '';
      setSaving(true);
      try {
        if (!(await saveRef.current?.())) failure = '自动保存未完成，请重试或留在编辑中';
      } catch (cause) {
        failure = messageOf(cause);
      } finally { setSaving(false); }
      // The dialog opens only after saving is released, otherwise its buttons stay disabled.
      if (failure) return askLeave(failure);
    }
    close();
    return true;
  };
  const dialog: WalkabilityLeaveDialog = {
    open: confirming, saving, error,
    cancel: () => resolveLeave(false),
    discard: () => resolveLeave(true),
    save: () => {
      setSaving(true);
      void (async () => {
        try {
          if (await saveRef.current?.()) resolveLeave(true);
          else setError('保存未完成，请检查当前预览或处理错误后重试');
        } catch (cause) { setError(messageOf(cause)); }
        finally { setSaving(false); }
      })();
    },
  };
  return { mapId, open: setMapId, close, leave, onState, onSaveReady, dialog };
}
