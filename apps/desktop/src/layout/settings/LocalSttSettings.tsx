/** 设置 → 语音：本地 ONNX 模型状态与下载。 */
import { type ReactNode, useCallback, useEffect, useState } from 'react';

import { aiSttLocalInstall, aiSttLocalStatus, onEngineNotification, type AiSttLocalStatus } from '@/lib/rpc';
import { LOCAL_STT_MODEL } from '@/lib/voice/config';
import { useVoiceStore } from '@/stores/voice.store';

const inputCls =
  'h-6 w-full rounded-sm border border-line bg-canvas px-1.5 text-badge text-fg focus:border-brand focus:outline-none';

function formatSize(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

function compactModelName(spec: string): string {
  return spec === LOCAL_STT_MODEL ? 'SenseVoiceSmall (INT8)' : spec;
}

export function LocalSttSettings(): ReactNode {
  const model = useVoiceStore((state) => state.model);
  const setSettings = useVoiceStore((state) => state.setSettings);
  const [status, setStatus] = useState<AiSttLocalStatus | null>(null);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState<{ spec: string; value: number; loading?: boolean } | null>(null);

  const refresh = useCallback(async () => {
    try {
      const result = await aiSttLocalStatus();
      setStatus(result);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    let stop: (() => void) | null = null;
    let cancelled = false;
    const run = async (): Promise<void> => {
      try {
        const result = await aiSttLocalStatus();
        if (alive) {
          setStatus(result);
        }
      } catch (cause) {
        if (alive) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
      }
    };
    void run();
    void onEngineNotification((notification) => {
      if (notification.method !== 'ai.stt.local.progress') {
        return;
      }
      const params = notification.params;
      const spec = typeof params.spec === 'string' ? params.spec : '';
      if (spec !== LOCAL_STT_MODEL) {
        return;
      }
      const state = params.state;
      const value = typeof params.progress === 'number' ? params.progress : 0;
      if (state === 'downloading' || state === 'loading') {
        setProgress({ spec, value, loading: state === 'loading' });
        return;
      }
      setProgress(null);
      if (state === 'error') {
        setError(typeof params.error === 'string' ? params.error : '下载失败');
      }
      void run();
    }).then((unlisten) => {
      if (cancelled) {
        unlisten();
      } else {
        stop = unlisten;
      }
    });
    return () => {
      alive = false;
      cancelled = true;
      stop?.();
    };
  }, []);

  const models = status?.models.filter((item) => item.spec === LOCAL_STT_MODEL) ?? [];
  const selected = models.some((item) => item.spec === model)
    ? model
    : (models[0]?.spec ?? model);
  const current = models.find((item) => item.spec === selected);
  const downloading = progress !== null && progress.spec === selected;

  const download = async (): Promise<void> => {
    if (!selected) {
      return;
    }
    setError('');
    setProgress({ spec: selected, value: 0 });
    try {
      const result = await aiSttLocalInstall(selected);
      if (result.installed) {
        setProgress(null);
        await refresh();
        return;
      }
    } catch (cause) {
      setProgress(null);
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  return (
    <div className="space-y-1.5">
      <label className="block space-y-0.5">
        <span className="block text-badge text-fg">本地模型</span>
        <select
          data-testid="voice-local-model"
          value={selected}
          disabled={!status || downloading}
          onChange={(event) => setSettings({ model: event.target.value })}
          className={inputCls}
        >
          {models.map((item) => (
            <option key={item.spec} value={item.spec}>
              {compactModelName(item.spec)}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-2 text-badge">
        {downloading ? (
          <span className="text-brand">{progress.loading ? '加载中…' : `下载中 ${progress.value}%`}</span>
        ) : status && !current ? (
          <span className="text-failed">请重启引擎以加载新模型</span>
        ) : current?.installed ? (
          <span className="text-brand">已安装</span>
        ) : (
          <span className="text-faint">
            {current ? `未安装 · ${formatSize(current.sizeBytes)}` : '读取中…'}
          </span>
        )}
        {current && !current.installed && !downloading ? (
          <button
            type="button"
            data-testid="voice-local-download"
            disabled={!status?.runtimeAvailable}
            onClick={() => void download()}
            className="rounded-sm border border-line px-1.5 py-0.5 text-badge text-dim hover:text-fg disabled:opacity-40"
          >
            下载
          </button>
        ) : null}
      </div>
      {status && !status.runtimeAvailable ? (
        <p className="text-badge text-failed">缺少本地识别组件（local-stt 额外依赖）</p>
      ) : null}
      {error ? <p className="text-badge text-failed">{error}</p> : null}
    </div>
  );
}
