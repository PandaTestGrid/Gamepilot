import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ warm: vi.fn() }));
vi.mock('@/lib/rpc', () => ({ yoloAssistWarmup: mocks.warm }));

import { useYoloAssistWarmup } from './use-yolo-assist-warmup';

const rect = [0, 0, 0.1, 0.1] as const;

beforeEach(() => {
  mocks.warm.mockReset();
  mocks.warm.mockResolvedValue({ model: 'm.pt', device: 'cuda' });
});

it('预热时把示例一起送过去，并按类别裁剪，完成后不再显示加载中', async () => {
  const examples = Array.from({ length: 12 }, () => ({ rect, label: 'enemy', image: 'data:image/png;base64,AA' }));
  const { result } = renderHook(() =>
    useYoloAssistWarmup({ active: true, model: 'm.pt', examples, prompts: [] }),
  );
  await waitFor(() => expect(mocks.warm).toHaveBeenCalled());
  expect(mocks.warm.mock.calls[0]?.[0]).toBe('m.pt');
  expect(mocks.warm.mock.calls[0]?.[1]).toHaveLength(8);
  await waitFor(() => expect(result.current.assistWarming).toBe(false));
});

it('模型加载失败时给出原因并结束加载中状态', async () => {
  mocks.warm.mockRejectedValue(new Error('CUDA error: unknown error'));
  const { result } = renderHook(() =>
    useYoloAssistWarmup({ active: true, model: 'm.pt', examples: [], prompts: [] }),
  );
  await waitFor(() => expect(result.current.assistWarmError).toBe('CUDA error: unknown error'));
  expect(result.current.assistWarming).toBe(false);
});

it('不是数据标注的 YOLOE 引擎时不预热', () => {
  const { result } = renderHook(() =>
    useYoloAssistWarmup({ active: false, model: 'm.pt', examples: [], prompts: [] }),
  );
  expect(mocks.warm).not.toHaveBeenCalled();
  expect(result.current.assistWarming).toBe(false);
});
