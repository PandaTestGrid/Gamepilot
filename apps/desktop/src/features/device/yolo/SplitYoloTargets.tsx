import { useState } from 'react';
import { useSessionStore } from '@/stores/session.store';

/** Explicit migration for old material cards containing several annotated classes. */
export function SplitYoloTargets({ deviceId, label }: { readonly deviceId: string; readonly label: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const split = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const ok = await useSessionStore.getState().updateYoloRecognizer(deviceId, label, { splitByClass: true });
    setBusy(false);
    if (!ok) setError(useSessionStore.getState().error ?? '生成目标失败');
  };
  return (
    <div className="py-1">
      <button
        type="button"
        disabled={busy}
        title="按样本类别生成独立识别目标；原素材及工作流引用保留"
        className="h-6 text-[10px] text-brand hover:underline disabled:opacity-40"
        onClick={() => void split()}
      >
        {busy ? '生成中…' : '按类别生成目标'}
      </button>
      {error ? (
        <p role="alert" className="text-[10px] text-failed">
          {error}
        </p>
      ) : null}
    </div>
  );
}
