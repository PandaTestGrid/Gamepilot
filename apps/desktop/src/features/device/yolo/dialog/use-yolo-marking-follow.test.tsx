import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ preview: vi.fn(), frame: vi.fn(), annotate: vi.fn() }));
vi.mock('@/lib/rpc', () => ({
  previewYolo: mocks.preview,
  recordingFrameAt: mocks.frame,
  assistAnnotate: mocks.annotate,
}));
vi.mock('@/stores/session.store', () => ({
  useSessionStore: (select: (state: object) => unknown) => select({ touch: vi.fn() }),
}));

import type { ExampleMark, Snapshot } from './types';
import { useYoloMarking } from './use-yolo-marking';

const snapshot = (url: string): Snapshot => ({
  url,
  width: 100,
  height: 100,
  recordingId: 'rec-1',
  frameIndex: 1,
});

interface Props {
  frame: Snapshot;
}

interface Options {
  assistChannel?: boolean;
  samplePreview?: boolean;
  previewModel?: string;
  setLocalError?: (message: string | null) => void;
}

function setup(options: Options = {}) {
  const setPreview = vi.fn();
  const setRunning = vi.fn();
  const setLocalError = options.setLocalError ?? vi.fn();
  return renderHook(
    ({ frame }: Props) =>
      useYoloMarking({
        deviceId: 'device',
        open: true,
        label: 'enemy',
        markLabel: 'enemy',
        detectFollowSnapshot: true,
        detectionSource: 'video',
        detectMode: !options.assistChannel,
        detectionClasses: ['enemy'],
        ...(options.assistChannel ? { assistChannel: true } : {}),
        ...(options.samplePreview ? { samplePreview: true } : {}),
        ...(options.previewModel ? { previewModel: options.previewModel } : {}),
        snapshot: frame,
        running: true,
        setRunning,
        setRoi: vi.fn(),
        setFrameNote: vi.fn(),
        setPreview,
        setLocalError,
        previewIdRef: { current: 'preview' },
        conf: 0.3,
        iou: 0.45,
        imgsz: 640,
        tile: false,
        tileSize: 640,
        roi: null,
        marks: [],
        displayW: 100,
        displayH: 100,
      } as never),
    { initialProps: { frame: snapshot('frame-a') } },
  );
}

beforeEach(() => {
  mocks.preview.mockReset();
  mocks.frame.mockReset();
  mocks.annotate.mockReset();
  vi.useFakeTimers();
});

it('跟随检测换帧时不会叠出新请求，等上一个回来再跟上新帧', async () => {
  let release!: () => void;
  mocks.preview.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ dets: [], ms: 1, inferMs: 1, queueMs: 0, device: 'cuda', width: 100, height: 100 });
      }),
  );
  const hook = setup();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(mocks.preview).toHaveBeenCalledTimes(1);

  // 换帧：旧循环在途，绝不能因为 effect 重启再发一个请求（否则引擎队列会被压成几十秒）
  hook.rerender({ frame: snapshot('frame-b') });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(mocks.preview).toHaveBeenCalledTimes(1);

  // 上一个结果回来后，循环才用新帧继续检测
  await act(async () => {
    release();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(200);
  });
  expect(mocks.preview).toHaveBeenCalledTimes(2);
  hook.unmount();
});

it('样本全关掉时不把空示例发给引擎，直接提示去启用样本', async () => {
  const setLocalError = vi.fn();
  const hook = setup({
    assistChannel: true,
    samplePreview: true,
    previewModel: 'yoloe.pt',
    setLocalError,
  });
  const disabledSample: ExampleMark = {
    id: 's1',
    rect: [0, 0, 0.2, 0.2],
    label: 'enemy',
    enabled: false,
    color: '#fff',
    image: 'data:image/png;base64,AA',
    width: 100,
    height: 100,
    sample: true,
  };
  act(() => hook.result.current.setMarks([disabledSample]));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(mocks.annotate).not.toHaveBeenCalled();
  expect(setLocalError).toHaveBeenCalledWith('先在样本里启用至少一个类别，再开始实时检测');
  hook.unmount();
});
