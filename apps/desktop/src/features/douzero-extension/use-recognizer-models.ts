/** 识别设置里的模型下拉：读 vision.models（定位器 = role 为 locator 的固定类别模型，分类器 = classifiers）。 */
import { useEffect, useState } from 'react';
import type { ExtensionSdk } from './sdk';
import { classifierErrorMessage } from './use-assistant-recognition';

export interface RecognizerModels {
  locators: string[];
  classifiers: string[];
}

function ids(value: unknown, keep: (item: Record<string, unknown>) => boolean): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object') continue;
    const entry = item as Record<string, unknown>;
    if (typeof entry.id === 'string' && entry.id && keep(entry) && !result.includes(entry.id))
      result.push(entry.id);
  }
  return result;
}

export function parseModels(value: unknown): RecognizerModels {
  const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    locators: ids(raw.models, (item) => item.role === 'locator'),
    classifiers: ids(raw.classifiers, () => true),
  };
}

export function useRecognizerModels(sdk: ExtensionSdk): {
  models: RecognizerModels | null;
  error: string;
  refresh: () => void;
} {
  const [state, setState] = useState<{ models: RecognizerModels | null; error: string }>({
    models: null,
    error: '',
  });
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    sdk.invoke('vision.models').then(
      (value) => {
        if (live) setState({ models: parseModels(value), error: '' });
      },
      (cause: unknown) => {
        if (live) setState({ models: null, error: classifierErrorMessage(cause) });
      },
    );
    return () => {
      live = false;
    };
  }, [sdk, tick]);
  return { ...state, refresh: () => setTick((value) => value + 1) };
}
