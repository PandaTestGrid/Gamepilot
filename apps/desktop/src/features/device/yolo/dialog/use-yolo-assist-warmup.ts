/**
 * 数据标注本地 YOLOE 的模型预热状态（从 use-yolo-dialog 拆出）。
 *
 * 切到本地 YOLOE 时先在辅助 worker 里加载模型，并把示例配置一起建好：
 * worker 重建视觉向量要几秒（示例越多越久），放到预热里做，点「实时检测」第一帧就不用等。
 * 加载/配置中与失败都要可见：返回 `assistWarming` / `assistWarmError` 给面板显示。
 * 状态按「模型 + 示例身份」记录：切换模型或改示例后旧结果自动失效（读取时比对）。
 */
import { useEffect, useMemo, useRef, useState } from 'react';

import { messageOf } from '@/lib/errors';
import { yoloAssistWarmup, type YoloAssistWarmupExample, type YoloTextPrompt } from '@/lib/rpc';
import { capExamplesPerLabel } from './assist-examples';

interface AssistWarmupOptions {
  /** 当前是数据标注且引擎为本地 YOLOE。 */
  active: boolean;
  /** 当前选中的 YOLOE 辅助模型名（空 = 还没有可用模型）。 */
  model: string;
  examples: readonly YoloAssistWarmupExample[];
  prompts: readonly YoloTextPrompt[];
}

export function useYoloAssistWarmup({ active, model, examples, prompts }: AssistWarmupOptions) {
  /** 已经就绪的模型名：`model` 换掉后要重新预热并重新显示加载状态。 */
  const [readyModel, setReadyModel] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ model: string; message: string } | null>(null);
  const readyModelRef = useRef<string | null>(null);
  // 示例图很大，不能进签名（每帧都不同就白预热了）：用「类别 + 框」认示例身份。
  const key = useMemo(
    () =>
      JSON.stringify([
        model,
        examples.map((item) => [item.label, item.rect]),
        prompts.map((item) => item.label),
      ]),
    [model, examples, prompts],
  );
  // 示例数组每次渲染都是新引用：用 ref 传最新值，effect 只按 key 触发，避免每次渲染都重新预热。
  const payloadRef = useRef({ examples, prompts });
  useEffect(() => {
    payloadRef.current = { examples, prompts };
  }, [examples, prompts]);
  const warmActive = active && Boolean(model);
  useEffect(() => {
    if (!warmActive) return;
    let cancelled = false;
    // 首次（换模型后也算首次）要等模型加载：失败要显示原因，这期间「开始标注」禁用。
    const firstForModel = readyModelRef.current !== model;
    const run = (): void => {
      const payload = payloadRef.current;
      yoloAssistWarmup(model, capExamplesPerLabel(payload.examples), payload.prompts)
        .then(() => {
          if (cancelled) return;
          readyModelRef.current = model;
          setReadyModel(model);
          setFailure(null);
        })
        .catch((error: unknown) => {
          if (cancelled || readyModelRef.current === model) return;
          setFailure({ model, message: messageOf(error) });
        });
    };
    if (firstForModel) {
      run();
      return () => {
        cancelled = true;
      };
    }
    // 改了示例只是重建配置：不挡「开始标注」，等手停下来再推一遍即可。
    const timer = window.setTimeout(run, 400);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [warmActive, model, key]);
  const warming = warmActive && readyModel !== model && failure?.model !== model;
  return {
    assistWarming: warming,
    assistWarmError: warmActive && failure?.model === model ? failure.message : null,
    /** 模型与示例配置都已就绪：之后的检测不用再传示例图。 */
    assistWarmReady: warmActive && readyModel === model,
  };
}
