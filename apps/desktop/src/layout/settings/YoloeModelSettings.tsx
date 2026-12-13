import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { FolderPlus, RefreshCw } from 'lucide-react';

import { messageOf } from '@/lib/errors';
import { yoloAddModel, yoloModels } from '@/lib/rpc';
import type { YoloModelsPayload } from '@/lib/rpc/recognizers';
import { pickFileResult } from '@/lib/window/native-dialog';
import { readRegisteredYoloModels } from './yoloe-model-registration';

export function YoloeModelSettings(): ReactNode {
  const [models, setModels] = useState<YoloModelsPayload | null>(null);
  const [busy, setBusy] = useState<'read' | 'import' | null>('read');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState<string | null>(null);
  const refresh = useCallback(async (): Promise<void> => {
    setBusy('read');
    setError(null);
    try {
      const result = await readRegisteredYoloModels(setInspecting);
      setModels(result.models);
      setError(result.error);
      if (result.changed) window.dispatchEvent(new Event('gamepilot:yolo-models-changed'));
    } catch (cause) {
      setError(`读取模型失败：${messageOf(cause)}`);
    } finally {
      setInspecting(null);
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void readRegisteredYoloModels((name) => {
      if (!cancelled) setInspecting(name);
    }, () => cancelled).then((result) => {
      if (cancelled) return;
      setModels(result.models);
      setError(result.error);
      if (result.changed) window.dispatchEvent(new Event('gamepilot:yolo-models-changed'));
    }).catch((cause: unknown) => {
      if (!cancelled) setError(`读取模型失败：${messageOf(cause)}`);
    }).finally(() => {
      if (!cancelled) {
        setInspecting(null);
        setBusy(null);
      }
    });
    return () => { cancelled = true; };
  }, []);

  const importModel = async (): Promise<void> => {
    setBusy('import');
    setError(null);
    setNotice(null);
    try {
      const picked = await pickFileResult('导入本地 YOLOE 模型', ['pt', 'zip']);
      if (picked.kind === 'cancelled') return;
      if (picked.kind === 'unavailable') throw new Error(`文件选择不可用：${picked.reason}`);
      const result = await yoloAddModel(picked.path);
      setModels(await yoloModels());
      setNotice(result.added.length ? `已导入：${result.added.join('、')}` : null);
      window.dispatchEvent(new Event('gamepilot:yolo-models-changed'));
    } catch (cause) {
      setError(`导入失败：${messageOf(cause)}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex min-w-0 flex-col gap-3" data-testid="yoloe-model-settings">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => void importModel()} disabled={busy !== null}
          className="flex h-7 items-center gap-1.5 rounded-sm border border-brand/50 px-2.5 text-badge text-brand enabled:hover:bg-brand/10 disabled:opacity-40">
          <FolderPlus className="size-3.5" strokeWidth={1.75} />
          {busy === 'import' ? '导入并检查中…' : '导入模型…'}
        </button>
        <button type="button" onClick={() => void refresh()} disabled={busy !== null}
          className="flex h-7 items-center gap-1.5 rounded-sm px-2 text-badge text-dim enabled:hover:bg-raised disabled:opacity-40">
          <RefreshCw className="size-3.5" strokeWidth={1.75} />刷新
        </button>
        {busy === 'read' ? <span role="status" className="min-w-0 break-all text-badge text-pending">{inspecting ? `正在检查并登记：${inspecting}` : '正在读取模型…'}</span> : null}
      </div>
      {error ? <p role="alert" className="whitespace-pre-wrap break-words text-badge text-pending">{error}</p> : null}
      {notice ? <p role="status" className="break-words text-badge text-dim">{notice}</p> : null}
      {models?.models.length ? (
        <ul aria-label="已导入模型" className="divide-y divide-line border-y border-line">
          {models.models.map((name) => {
            const detail = models.details?.[name];
            const kind = detail?.modelType === 'prompt' ? 'YOLOE · 视觉提示'
              : detail?.modelType === 'fixed' ? '固定类别' : '未登记';
            return <li key={name} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 py-2 text-badge">
              <span className="min-w-0 flex-1 break-all text-fg">{name}</span>
              <span className={detail?.modelType ? 'text-dim' : 'text-pending'}>{kind}</span>
              {typeof detail?.sizeMb === 'number' ? <span className="tabular-nums text-dim">{detail.sizeMb.toFixed(1)} MB</span> : null}
            </li>;
          })}
        </ul>
      ) : null}
    </div>
  );
}
