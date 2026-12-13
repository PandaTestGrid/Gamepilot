/**
 * YOLO 弹窗的模型/组件状态（从 use-yolo-dialog 拆出）：
 * `yolo.status/models/model.set/model.add`、worker 预热、组件安装与 GPU/CPU 徽标。
 */
import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useState,
} from 'react';

import type { YoloPreviewResult } from '@/features/device/yolo/dialog/types';
import { messageOf } from '@/lib/errors';
import { pickFileResult } from '@/lib/window/native-dialog';
import {
  yoloAddModel,
  yoloModels,
  yoloSetModel,
  yoloStatus,
  yoloWarmup,
  type YoloModelDetail,
  type YoloModelType,
  type YoloStatusPayload,
} from '@/lib/rpc';
import { useYoloStore } from '@/stores/yolo.store';

export type { YoloModelType };

/** 只认引擎给的新契约值：prompt / fixed；其余（含旧值）一律视为未知。 */
function readModelType(value: unknown): YoloModelType {
  return value === 'prompt' || value === 'fixed' ? value : '';
}

/** 当前权重类型：`yolo.status.runtime.modelType` 权威，status 不可用时退回当前模型详情。 */
function modelTypeOf(
  statusPayload: YoloStatusPayload | null,
  detail: YoloModelDetail | undefined,
): YoloModelType {
  const statusType = statusPayload?.runtime?.modelType;
  return statusType === undefined ? readModelType(detail?.modelType) : readModelType(statusType);
}

/** 是否已登记：status.runtime.modelRegistered 权威，其次模型详情；已有类型即已登记。 */
function registeredOf(
  statusPayload: YoloStatusPayload | null,
  detail: YoloModelDetail | undefined,
  modelType: YoloModelType,
): boolean {
  const flag = statusPayload?.runtime?.modelRegistered ?? detail?.registered;
  if (typeof flag === 'boolean') {
    return flag;
  }
  return modelType !== '';
}

interface YoloModelOptions {
  open: boolean;
  setPreview: Dispatch<SetStateAction<YoloPreviewResult | null>>;
}

export function useYoloModel({ open, setPreview }: YoloModelOptions) {
  const {
    status,
    runtimeAvailable,
    runtimeDevice,
    runtimeError,
    loading,
    installing,
    progress,
    stage,
    error,
    refresh,
    install,
  } = useYoloStore();
  const [modelInfo, setModelInfo] = useState<{
    models: string[];
    model: string;
    device?: string;
    details?: Readonly<Record<string, YoloModelDetail>>;
  } | null>(null);
  // 当前权重类型：prompt（视觉提示，靠示例定义类别）与 fixed（训练模型，类别固定）交互不同
  const [modelType, setModelType] = useState<YoloModelType>('');
  // 当前权重是否已登记。加载完成前按已登记处理，避免闪一下「未登记」。
  const [modelRegistered, setModelRegistered] = useState(true);
  // 旧引擎没有 yolo.models：别让「正在读取模型列表…」永远转着
  const [modelUnavailable, setModelUnavailable] = useState(false);
  const [modelBusy, setModelBusy] = useState(false);
  const [modelNote, setModelNote] = useState<string | null>(null);
  const deviceChip =
    modelInfo?.device === 'cuda' || runtimeDevice === 'cuda'
      ? { text: 'GPU', tone: 'text-confirmed', dot: 'bg-confirmed', title: 'worker 在 GPU（CUDA）上推理' }
      : modelInfo?.device === 'cpu' || runtimeDevice === 'cpu'
        ? {
            text: 'CPU',
            tone: 'text-pending',
            dot: 'bg-pending',
            title: 'worker 回落到了 CPU 推理：没装 CUDA 组件或 CUDA 不可用，会明显变慢',
          }
        : modelInfo
          ? { text: '加载中', tone: 'text-faint', dot: 'bg-idle', title: 'worker 未启动 / 模型加载中' }
          : null;
  const headerStatus = !deviceChip || deviceChip.text === '加载中' ? '组件就绪' : `${deviceChip.text} 推理`;
  const loadModelInfo = useCallback(async (): Promise<void> => {
    try {
      const [result, statusPayload] = await Promise.all([
        yoloModels(),
        yoloStatus().catch(() => null),
      ]);
      setModelInfo({
        models: [...result.models],
        model: result.model,
        device: result.device,
        details: result.details,
      });
      const detail = result.details?.[result.model];
      const nextType = modelTypeOf(statusPayload, detail);
      setModelType(nextType);
      setModelRegistered(registeredOf(statusPayload, detail, nextType));
      setModelUnavailable(false);
    } catch {
      // 旧引擎没有模型接口：显示一句说明，不显示模型行
      setModelInfo(null);
      setModelUnavailable(true);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const changed = (): void => { void loadModelInfo(); };
    window.addEventListener('gamepilot:yolo-models-changed', changed);
    return () => window.removeEventListener('gamepilot:yolo-models-changed', changed);
  }, [open, loadModelInfo]);

  const switchModel = useCallback(async (name: string): Promise<void> => {
    setModelBusy(true);
    setModelNote(null);
    try {
      const result = await yoloSetModel(name);
      setModelInfo({
        models: [...result.models],
        model: result.model,
        device: result.device,
        details: result.details,
      });
      // 切过去成功 = 引擎已完成登记检查（未登记的模型会阻塞检查后登记）。
      const detail = result.details?.[result.model];
      const nextType = readModelType(detail?.modelType);
      setModelType(nextType);
      setModelRegistered(detail?.registered ?? true);
      setModelNote('已切换：下一次检测时加载新模型（约 3–10 秒）');
      setPreview(null);
    } catch (caught) {
      setModelNote(messageOf(caught));
    } finally {
      setModelBusy(false);
    }
  }, [setPreview]);

  const addModel = useCallback(async (): Promise<void> => {
    const picked = await pickFileResult('选择模型权重（.pt，或内含 .pt 的 .zip）', ['pt', 'zip']);
    if (picked.kind === 'cancelled') {
      return;
    }
    if (picked.kind === 'unavailable') {
      setModelNote(`原生文件选择不可用：${picked.reason}`);
      return;
    }
    setModelBusy(true);
    setModelNote(null);
    try {
      const added = await yoloAddModel(picked.path);
      const first = added.added[0];
      if (first) {
        await switchModel(first);
        if (added.added.length > 1) {
          setModelNote(`已导入 ${added.added.length} 个模型，已切到 ${first}`);
        }
      } else {
        await loadModelInfo();
      }
    } catch (caught) {
      setModelNote(messageOf(caught));
    } finally {
      setModelBusy(false);
    }
  }, [loadModelInfo, switchModel]);
  useEffect(() => {
    if (!open) {
      return;
    }
    void refresh();
    // 打开弹窗就后台预热 worker：模型加载完，状态从「未启动」变成 GPU/CPU
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void yoloWarmup()
        .then(() => {
          if (!cancelled) {
            void loadModelInfo();
          }
        })
        .catch(() => undefined);
    }, 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, refresh, loadModelInfo]);
  const componentReady = Boolean(status?.installed) || runtimeAvailable;
  useEffect(() => {
    if (!open || !componentReady || modelInfo) {
      return;
    }
    const timer = window.setTimeout(() => void loadModelInfo(), 0);
    return () => window.clearTimeout(timer);
  }, [open, componentReady, modelInfo, loadModelInfo]);
  const ready = Boolean(status?.installed) || runtimeAvailable;
  // 刚打开弹窗时 status 还在查：别在这 1~2 秒里谎报「未安装 AI 组件」
  const checkingComponent = loading && !ready;
  const installFromFile = async (): Promise<void> => {
    const picked = await pickFileResult('选择 AI 组件包（.zip）', ['zip']);
    if (picked.kind === 'cancelled') {
      return;
    }
    if (picked.kind === 'unavailable') {
      useYoloStore.setState({ error: `原生文件选择不可用：${picked.reason}` });
      return;
    }
    await install(picked.path);
  };

  return {
    status,
    runtimeAvailable,
    runtimeDevice,
    runtimeError,
    loading,
    installing,
    progress,
    stage,
    error,
    refresh,
    install,
    modelInfo,
    modelType,
    /** 当前权重是否已登记；未登记时不能开始检测，也不能新增识别器 */
    modelRegistered,
    /** 当前权重的详情（fixed 模型用它展示固定类别/指标） */
    modelDetail: modelInfo?.details?.[modelInfo.model] ?? null,
    modelUnavailable,
    modelBusy,
    modelNote,
    setModelNote,
    loadModelInfo,
    switchModel,
    addModel,
    installFromFile,
    deviceChip,
    headerStatus,
    ready,
    checkingComponent,
  };
}
