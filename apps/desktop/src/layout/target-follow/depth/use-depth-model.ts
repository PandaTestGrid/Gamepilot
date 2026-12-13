/** 深度模型状态：没导入 `.onnx` 时把「开始预览」换成导入入口，导入后刷新。 */
import { useCallback, useEffect, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { depthAddModel, depthStatus, type DepthStatus } from '@/lib/rpc/depth';
import { pickFileResult } from '@/lib/window/native-dialog';
import { useEngineStore } from '@/stores/engine.store';

export interface DepthModel {
  /** null = 还没查到（引擎未就绪）：不能据此拦操作。 */
  readonly status: DepthStatus | null;
  readonly importing: boolean;
  readonly error: string | null;
  /** 引擎能跑深度，但目录里还没有模型。 */
  readonly missing: boolean;
  /** 引擎里没有 onnxruntime：导入模型也没用，要换引擎组件。 */
  readonly runtimeMissing: boolean;
  readonly importModel: () => Promise<void>;
}

export function useDepthModel(active: boolean): DepthModel {
  const engineReady = useEngineStore((state) => state.status === 'ready');
  const [status, setStatus] = useState<DepthStatus | null>(null);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!engineReady || !active) return;
    let alive = true;
    depthStatus()
      .then((next) => {
        if (!alive) return;
        setStatus(next);
        setError(null);
      })
      .catch((reason: unknown) => {
        if (alive) setError(`读取深度模型失败：${messageOf(reason)}`);
      });
    return () => {
      alive = false;
    };
  }, [engineReady, active]);

  const importModel = useCallback(async (): Promise<void> => {
    setError(null);
    const picked = await pickFileResult('选择深度模型（.onnx）', ['onnx']);
    if (picked.kind === 'cancelled') return;
    if (picked.kind === 'unavailable') {
      setError(`原生文件选择不可用：${picked.reason}`);
      return;
    }
    setImporting(true);
    try {
      setStatus(await depthAddModel(picked.path));
    } catch (reason) {
      setError(`导入深度模型失败：${messageOf(reason)}`);
    } finally {
      setImporting(false);
    }
  }, []);

  return {
    status,
    importing,
    error,
    missing: status !== null && status.available && !status.model,
    runtimeMissing: status !== null && !status.available,
    importModel,
  };
}
