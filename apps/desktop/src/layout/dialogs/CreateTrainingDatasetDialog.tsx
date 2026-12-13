import { useEffect, useRef, useState } from 'react';
import { messageOf } from '@/lib/errors';

export function CreateTrainingDatasetDialog({ onCreate, onCancel }: {
  onCreate: (name: string) => Promise<void>;
  onCancel: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    input.current?.focus();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} aria-labelledby="create-dataset-title"
    onCancel={(event) => { event.preventDefault(); if (!submitting.current) onCancel(); }}
    className="m-auto w-80 max-w-[calc(100vw-2rem)] rounded-sm border border-line bg-panel p-0 text-fg backdrop:bg-black/50">
    <form onSubmit={(event) => {
      event.preventDefault();
      if (!name.trim() || submitting.current) return;
      submitting.current = true;
      setBusy(true); setError('');
      void onCreate(name.trim()).catch((caught: unknown) => {
        setError(messageOf(caught));
      }).finally(() => { submitting.current = false; setBusy(false); });
    }}>
      <h2 id="create-dataset-title" className="border-b border-line px-3 py-2 text-body font-medium">新建数据集</h2>
      <div className="flex flex-col gap-2 p-3">
        <label htmlFor="new-dataset-name" className="text-badge text-dim">数据集名称</label>
        <input ref={input} id="new-dataset-name" value={name} disabled={busy} autoComplete="off"
          onChange={(event) => setName(event.target.value)}
          className="h-7 min-w-0 rounded-sm border border-line bg-canvas px-2 text-body focus:border-brand focus:outline-none disabled:opacity-40" />
        {error ? <span role="alert" className="text-badge text-failed">{error}</span> : null}
      </div>
      <div className="flex justify-end gap-2 border-t border-line px-3 py-2">
        <button type="button" disabled={busy} onClick={onCancel} className="h-7 rounded-sm px-3 text-badge text-dim hover:bg-raised disabled:opacity-40">取消</button>
        <button type="submit" disabled={busy || !name.trim()} className="h-7 rounded-sm bg-brand px-3 text-badge font-medium text-[#0b0d12] enabled:hover:opacity-90 disabled:opacity-40">{busy ? '创建中…' : '创建'}</button>
      </div>
    </form>
  </dialog>;
}
