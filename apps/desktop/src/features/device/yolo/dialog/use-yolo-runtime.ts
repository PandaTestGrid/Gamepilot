/**
 * AI 识别编辑器的「运行时判定」：轮询 `recognizer.live`，并提供按已保存参数试跑的 `probe`。
 *
 * 只负责取数与状态（live / liveError / probing / probeResult / probeError），不画框：
 * 试跑结果的框由调用方决定是否交给画面（实时画面且未回放时）。
 * 旧引擎没有这两个方法，错误统一转成「重启引擎」的可读提示。
 */
import { useCallback, useEffect, useRef, useState } from 'react';

import { isUnknownMethodError } from '@/lib/engine/engine-methods';
import { messageOf } from '@/lib/errors';
import {
  probeRecognizer,
  recognizerLive,
  type YoloRuntimeLive,
  type YoloRuntimeProbe,
} from '@/lib/rpc';

/** 运行时判定的轮询间隔：和主界面识别投票节奏接近，不必更快。 */
const LIVE_POLL_MS = 500;

export interface UseYoloRuntimeOptions {
  readonly deviceId?: string;
  readonly label: string | null;
  /** 只有检测模式且已保存识别器时才轮询；标注数据集不参与运行时识别。 */
  readonly enabled: boolean;
}

export interface YoloRuntimeModel {
  readonly live: YoloRuntimeLive | null;
  readonly liveError: string | null;
  readonly probing: boolean;
  readonly probeResult: YoloRuntimeProbe | null;
  readonly probeError: string | null;
  /** 失败返回 null，原因写进 probeError。 */
  readonly probe: () => Promise<YoloRuntimeProbe | null>;
}

function liveErrorMessage(error: unknown): string {
  const message = messageOf(error);
  return isUnknownMethodError(message) ? '引擎不支持运行时判定，重启引擎后可看' : message;
}

function probeErrorMessage(error: unknown): string {
  const message = messageOf(error);
  return isUnknownMethodError(message) ? '引擎不支持按保存参数试跑，重启引擎后再试' : message;
}

/** 一次响应属于哪个识别器：scope 变了，旧数据在读取时自然失效，不需要在 effect 里清状态。 */
interface Scoped<T> {
  readonly scope: string;
  readonly value: T;
  readonly error: string | null;
}

const EMPTY_SCOPE = '';

export function useYoloRuntime({ deviceId, label, enabled }: UseYoloRuntimeOptions): YoloRuntimeModel {
  const targetDevice = deviceId ?? '';
  const targetLabel = label ?? '';
  const scoped = targetDevice.length > 0 && targetLabel.length > 0;
  const active = enabled && scoped;
  // scope 只由设备 + 识别器决定：enabled=false 只是暂停轮询，读取旧判定/试跑结果仍按同一识别器归属。
  const scope = scoped ? `${targetDevice}\u0000${targetLabel}` : EMPTY_SCOPE;

  const [liveState, setLiveState] = useState<Scoped<YoloRuntimeLive | null>>({
    scope: EMPTY_SCOPE,
    value: null,
    error: null,
  });
  const [probeState, setProbeState] = useState<Scoped<YoloRuntimeProbe | null>>({
    scope: EMPTY_SCOPE,
    value: null,
    error: null,
  });
  const [probing, setProbing] = useState(false);
  // 每发一个请求取一个新序号：label/device 变了以后回来的旧响应直接丢掉。
  const requestSeq = useRef(0);
  const probingRef = useRef(false);
  // probe 是异步的，回来时要确认目标还是当时那个识别器。
  const scopeRef = useRef(scope);
  useEffect(() => {
    scopeRef.current = scope;
  }, [scope]);

  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const request = async (): Promise<void> => {
      const seq = (requestSeq.current += 1);
      try {
        const payload = await recognizerLive(targetDevice, targetLabel);
        if (stopped || seq !== requestSeq.current) return;
        setLiveState({ scope, value: payload, error: null });
      } catch (error: unknown) {
        if (stopped || seq !== requestSeq.current) return;
        setLiveState({ scope, value: null, error: liveErrorMessage(error) });
      }
    };
    void request();
    const timer = window.setInterval(() => void request(), LIVE_POLL_MS);
    return () => {
      stopped = true;
      requestSeq.current += 1;
      window.clearInterval(timer);
    };
  }, [active, scope, targetDevice, targetLabel]);

  const probe = useCallback(async (): Promise<YoloRuntimeProbe | null> => {
    if (!targetDevice || !targetLabel || probingRef.current) return null;
    const calledScope = scopeRef.current;
    if (!calledScope) return null;
    probingRef.current = true;
    setProbing(true);
    try {
      const result = await probeRecognizer(targetDevice, targetLabel);
      if (scopeRef.current !== calledScope) return null;
      setProbeState({ scope: calledScope, value: result, error: null });
      return result;
    } catch (error: unknown) {
      if (scopeRef.current !== calledScope) return null;
      setProbeState({ scope: calledScope, value: null, error: probeErrorMessage(error) });
      return null;
    } finally {
      probingRef.current = false;
      setProbing(false);
    }
  }, [targetDevice, targetLabel]);

  const live = liveState.scope === scope ? liveState.value : null;
  const liveError = liveState.scope === scope ? liveState.error : null;
  const probeResult = probeState.scope === scope ? probeState.value : null;
  const probeError = probeState.scope === scope ? probeState.error : null;
  return { live, liveError, probing, probeResult, probeError, probe };
}
