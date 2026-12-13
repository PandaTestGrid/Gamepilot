import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  annotate: vi.fn(),
  vision: vi.fn(),
  chat: vi.fn(),
  frame: vi.fn(),
  adopt: vi.fn(),
  rpc: vi.fn(),
  invoke: vi.fn(),
  sessionSubmit: vi.fn(),
  seek: vi.fn(),
  changeSnapshot: (_value: object | null): void => {},
  take: { id: 'take-1', recordingId: 'rec-1', indices: [10, 20, 30] },
  marks: [] as Array<{ rect: number[]; label: string; image: string; recordingId?: string; frameIndex?: number }>,
  samples: [] as Array<{ rect: number[]; label: string; image: string; recordingId?: string; frameIndex?: number }>,
}));
vi.mock('@/lib/rpc', () => ({
  previewYolo: mocks.preview,
  // 数据标注走独立的 assist.annotate（单参数 payload），用单独的 spy，与 previewYolo 分开。
  assistAnnotate: mocks.annotate,
  recordingFrameAt: mocks.frame,
  yoloAssistWarmup: vi.fn().mockResolvedValue({ model: '', device: '' }),
}));
vi.mock('@/lib/ai/vision-annotation', () => ({
  annotateVisionFrame: mocks.vision,
  chatVisionFrame: mocks.chat,
}));
vi.mock('@/lib/rpc/transport', () => ({ rpc: mocks.rpc }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@/stores/graph.store', () => ({
  graphForDevice: () => null,
  useGraphStore: (select: (state: object) => unknown) => select({}),
}));
vi.mock('@/stores/session.store', () => ({
  useSessionStore: (select: (state: object) => unknown) =>
    select({ frames: {}, createYoloRecognizer: vi.fn(), updateYoloRecognizer: vi.fn() }),
}));
vi.mock('@/features/device/yolo/dialog/use-yolo-model', () => ({
  useYoloModel: () => ({
    ready: true,
    modelType: 'prompt',
    modelRegistered: true,
    modelInfo: {
      models: ['yoloe.pt'],
      model: 'yoloe.pt',
      details: { 'yoloe.pt': { registered: true, modelType: 'prompt', classes: [] } },
    },
  }),
}));
vi.mock('@/features/device/yolo/useYoloRecording', () => ({
  useYoloRecording: () => ({ taking: mocks.take, takes: [mocks.take], recording: false }),
}));
vi.mock('@/features/device/yolo/dialog/use-yolo-session', () => ({
  useYoloSession: () => ({ submit: mocks.sessionSubmit, handleSeek: mocks.seek }),
}));
vi.mock('@/features/device/yolo/dialog/use-yolo-marking', () => ({
  useYoloMarking: () => ({
    // 模板选择按 sample/enabled 标记区分：这里补上这两个字段
    marks: mocks.marks.map((mark) => ({
      ...mark,
      enabled: true,
      ...(mocks.samples.includes(mark) ? { sample: true } : {}),
    })),
    enabledMarks: mocks.marks,
    enabledSamples: mocks.samples,
    toggleSample: vi.fn(),
    refsDirtyRef: { current: false },
    markRefsClean: vi.fn(),
    markRefsDirty: vi.fn(),
    adoptDets: mocks.adopt,
    colorForClass: (label: string) => (label === 'enemy' ? '#60a5fa' : '#4ade80'),
    adoptFrames: (items: { dets: unknown; frame: unknown }[], options: unknown) => {
      for (const item of items) mocks.adopt(item.dets, item.frame, options);
    },
    setInputMode: vi.fn(),
  }),
}));
vi.mock('@/features/device/yolo/dialog/use-yolo-frames', async () => {
  const { useRef, useState } = await import('react');
  return {
    useYoloFrames: () => {
      const [snapshot, setSnapshot] = useState<object | null>(null);
      mocks.changeSnapshot = setSnapshot;
      const [cursor, setCursor] = useState(0);
      const cursorRef = useRef(0);
      return {
        snapshot,
        frameThumbs: new Map<string, string>(),
        setSnapshot,
        cursor,
        cursorRef,
        setCursorAt: (position: number) => {
          cursorRef.current = position;
          setCursor(position);
        },
        frameSeqRef: useRef(0),
        setPlaying: vi.fn(),
        setFollowing: vi.fn(),
        getFrame: (index: number, recordingId?: string) =>
          Promise.resolve({
            url: `data:image/jpeg;base64,frame-${index}`,
            index,
            width: 100,
            height: 100,
            ...(recordingId ? { recordingId } : {}),
          }),
      };
    },
  };
});

import { useYoloDialog } from './use-yolo-dialog';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function renderAssist(editorMode: 'dataset' | 'recognizer' = 'dataset') {
  return renderHook(() =>
    useYoloDialog({
      deviceId: 'device',
      open: true,
      editLabel: null,
      editorMode,
      onClose: vi.fn(),
    }),
  );
}
beforeEach(() => {
  // 引擎/并发是本地偏好：上一个用例选了 YOLOE 不能漏到下一个用例。
  localStorage.clear();
  mocks.take = { id: 'take-1', recordingId: 'rec-1', indices: [10, 20, 30] };
  mocks.samples = [{ rect: [0, 0, 0.2, 0.2], label: 'enemy', image: 'reference' }];
  mocks.marks = [...mocks.samples];
  mocks.rpc.mockReset();
  mocks.invoke.mockReset().mockResolvedValue('C:/data/annotation-projects/ai_1');
  mocks.frame
    .mockReset()
    .mockImplementation((_device: string, _recording: string, index: number) =>
      Promise.resolve({ index, jpeg: `frame-${index}`, width: 100, height: 100 }),
    );
  mocks.preview.mockReset().mockImplementation((_device: string, request: { targetId: string }) =>
    Promise.resolve({
      targetId: request.targetId,
      width: 100,
      height: 100,
      dets: [{ class: 'enemy', bbox: [0, 0, 20, 20], conf: 0.9 }],
    }),
  );
  mocks.annotate.mockReset().mockImplementation((request: { targetId: string }) =>
    Promise.resolve({
      targetId: request.targetId,
      width: 100,
      height: 100,
      dets: [{ class: 'enemy', bbox: [0, 0, 20, 20], conf: 0.9 }],
    }),
  );
  mocks.adopt.mockReset();
  mocks.vision.mockReset();
  mocks.chat.mockReset();
  mocks.seek.mockReset();
});

describe('recorded annotation frame review', () => {
  it('删除前面的候选后其余框身份不变，连续改名和移动仍编辑同一框', async () => {
    mocks.chat.mockResolvedValueOnce({ reply: '完成', detections: [
      { class: '金币', conf: 0.9, bbox: [0, 0, 20, 20] },
      { class: '敌人', conf: 0.9, bbox: [50, 50, 70, 70] },
    ] });
    const { result } = renderAssist();
    act(() => mocks.changeSnapshot({ url: 'data:image/jpeg;base64,YQ==', width: 100, height: 100, recordingId: 'rec-1', frameIndex: 10 }));
    await act(async () => { await result.current.sendVision('标出目标'); });
    const [first, second] = result.current.candidateMarks;
    act(() => result.current.deleteReviewMark(first!.id));
    expect(result.current.candidateMarks[0]!.id).toBe(second!.id);
    act(() => result.current.renameReviewMark(second!.id, '宝箱'));
    act(() => result.current.updateReviewMark(second!.id, [0.4, 0.4, 0.2, 0.2]));
    expect(result.current.candidateMarks[0]).toMatchObject({ id: second!.id, label: '宝箱' });
    result.current.candidateMarks[0]!.rect.forEach((value, index) => expect(value).toBeCloseTo([0.4, 0.4, 0.2, 0.2][index]!));
    act(() => result.current.deleteReviewMark(second!.id));
    expect(result.current.candidateMarks).toHaveLength(0);
  });
  it('自动下一个从当前帧起批量并发标注到末帧，逐帧自动采纳且不带对话历史', async () => {
    mocks.chat.mockResolvedValue({
      reply: '已标出',
      detections: [{ class: '宝箱', conf: 0.9, bbox: [10, 10, 30, 30] }],
    });
    const { result } = renderAssist();
    act(() => {
      mocks.changeSnapshot({
        url: 'data:image/jpeg;base64,YQ==',
        width: 100,
        height: 100,
        recordingId: 'rec-1',
        frameIndex: 10,
      });
      result.current.setVisionAutoNext(true);
    });
    await act(async () => {
      await result.current.sendVision('标出宝箱');
    });
    expect(mocks.chat).toHaveBeenCalledTimes(3);
    expect(mocks.chat.mock.calls.map((call) => (call[0] as { image: string }).image)).toEqual([
      'data:image/jpeg;base64,YQ==',
      'data:image/jpeg;base64,frame-20',
      'data:image/jpeg;base64,frame-30',
    ]);
    for (const call of mocks.chat.mock.calls) {
      expect((call[0] as { history: unknown[] }).history).toEqual([]);
    }
    expect(mocks.adopt).toHaveBeenCalledTimes(3);
    expect(result.current.candidateMarks).toHaveLength(0);
    const summary = result.current.visionMessages.at(-1);
    expect(summary?.role).toBe('assistant');
    expect(summary?.content).toContain('已标注 3/3 帧');
  });
  it('本地 YOLOE 引擎批量标注：逐帧走辅助 worker，自动采纳且不调用视觉模型', async () => {
    const { result } = renderAssist();
    act(() => {
      mocks.changeSnapshot({
        url: 'data:image/jpeg;base64,YQ==',
        width: 100,
        height: 100,
        recordingId: 'rec-1',
        frameIndex: 10,
      });
      result.current.setVisionAutoNext(true);
      result.current.setVisionEngine('yoloe');
    });
    expect(result.current.visionEngine).toBe('yoloe');
    await act(async () => {
      await result.current.sendVision('标出按钮');
    });
    expect(mocks.chat).not.toHaveBeenCalled();
    expect(mocks.annotate).toHaveBeenCalledTimes(3);
    for (const call of mocks.annotate.mock.calls) {
      const request = call[0] as { assistModel: string; targetImage: string };
      expect(request.assistModel).toBe('yoloe.pt');
      expect(request.targetImage).toMatch(/^data:image\/jpeg;base64,/);
    }
    expect(mocks.adopt).toHaveBeenCalledTimes(3);
    expect(result.current.visionMessages.at(-1)?.content).toContain('已标注 3/3 帧');
  });
  it('YOLOE 模板两套都用：AI 识别里的实时画面样本 + 录像帧上的标注', async () => {
    mocks.samples = [
      { rect: [0, 0, 0.2, 0.2], label: 'live', image: 'live-ref' },
      { rect: [0.1, 0.1, 0.3, 0.3], label: 'recorded', image: 'recorded-ref', recordingId: 'rec-1', frameIndex: 10 },
    ];
    mocks.marks = [...mocks.samples, { rect: [0.4, 0.4, 0.6, 0.6], label: 'annotation', image: 'annotation-ref' }];
    const { result } = renderAssist();
    act(() => result.current.setAssistAutoNext(true));
    act(() =>
      mocks.changeSnapshot({
        url: 'data:image/jpeg;base64,YQ==',
        width: 100,
        height: 100,
        recordingId: 'rec-1',
        frameIndex: 10,
      }),
    );
    await act(async () => {
      await result.current.runAssist();
    });
    expect(mocks.annotate).toHaveBeenCalledTimes(3);
    const examples = (mocks.annotate.mock.calls[0]?.[0] as { examples: Array<{ label: string }> }).examples;
    expect(examples.map((item) => item.label)).toEqual(['live', 'recorded', 'annotation']);
  });
  it('标注对话使用编辑后的当前候选，多轮替换不自动采纳', async () => {
    mocks.chat
      .mockResolvedValueOnce({
        reply: '已标出',
        detections: [{ class: '宝箱', conf: 0.9, bbox: [10, 10, 30, 30] }],
      })
      .mockResolvedValueOnce({ reply: '已删除', detections: [] });
    const { result } = renderAssist();
    act(() => mocks.changeSnapshot({ url: 'data:image/jpeg;base64,YQ==', width: 100, height: 100 }));
    await act(async () => {
      await result.current.sendVision('标出宝箱');
    });
    expect(result.current.candidateMarks[0]).toMatchObject({ pending: true, label: '宝箱' });
    act(() => result.current.updateReviewMark(result.current.candidateMarks[0]!.id, [0.2, 0.2, 0.4, 0.4]));
    await act(async () => {
      await result.current.sendVision('删除这个框');
    });
    expect(mocks.chat).toHaveBeenLastCalledWith(
      expect.objectContaining({
        instruction: '删除这个框',
        currentDetections: [
          expect.objectContaining({ class: '宝箱', bbox: [20, 20, 60.00000000000001, 60.00000000000001] }),
        ],
      }),
    );
    expect(result.current.candidateMarks).toHaveLength(0);
    expect(mocks.adopt).not.toHaveBeenCalled();
  });
  it('AI candidates use existing review/edit/adopt pipeline without becoming samples automatically', async () => {
    mocks.chat.mockResolvedValueOnce({
      reply: '已标出',
      detections: [{ class: 'enemy', bbox: [10, 10, 30, 30], conf: 0.9 }],
    });
    const { result } = renderAssist();
    act(() => {
      mocks.changeSnapshot({ url: 'data:image/jpeg;base64,YQ==', width: 100, height: 100 });
    });
    await act(async () => {
      await result.current.sendVision('标出enemy');
    });
    expect(mocks.chat).toHaveBeenCalledOnce();
    expect(result.current.visionError).toBeNull();
    expect(result.current.assistCount).toBe(1);
    expect(result.current.candidateMarks).toHaveLength(1);
    expect(result.current.candidateMarks[0]).toMatchObject({ pending: true, label: 'enemy' });
    expect(mocks.adopt).not.toHaveBeenCalled();
    const id = result.current.candidateMarks[0]!.id;
    act(() => result.current.updateReviewMark(id, [0.2, 0.2, 0.4, 0.4]));
    act(() => result.current.adoptAssist());
    expect(mocks.adopt).toHaveBeenCalledOnce();
    expect(mocks.adopt).toHaveBeenCalledWith(
      [expect.objectContaining({ bbox: [20, 20, 60.00000000000001, 60.00000000000001] })],
      expect.objectContaining({ imageUrl: 'data:image/jpeg;base64,YQ==' }),
      expect.any(Object),
    );
    expect(mocks.preview).not.toHaveBeenCalled();
    expect(mocks.annotate).not.toHaveBeenCalled();
  });
  it('reviews and edits candidates before adopting only the visible frame; bulk adoption is explicit', async () => {
    const { result } = renderAssist();
    // 没勾「自动下一个」：一次只标一帧，结果进候选区（勾选时才是直接采纳）。
    for (let frame = 0; frame < 3; frame += 1) {
      await act(async () => {
        await result.current.runAssist();
      });
    }
    expect(result.current.assistCount).toBe(3);
    const candidate = result.current.candidateMarks[0]!;
    act(() => result.current.renameReviewMark(candidate.id, 'reviewed'));
    act(() => result.current.updateReviewMark(candidate.id, [0.1, 0.2, 0.3, 0.4]));
    expect(result.current.assistResult?.dets[0]).toEqual(
      expect.objectContaining({ class: 'reviewed', bbox: [10, 20, 40, 60.00000000000001] }),
    );
    act(() => result.current.adoptAssist());
    expect(mocks.adopt).toHaveBeenCalledTimes(1);
    expect(mocks.adopt).toHaveBeenLastCalledWith(
      expect.arrayContaining([expect.objectContaining({ class: 'reviewed' })]),
      expect.objectContaining({ frameIndex: 30 }),
      expect.any(Object),
    );
    expect(result.current.assistCount).toBe(2);
    act(() => result.current.adoptAssist(true));
    expect(mocks.adopt).toHaveBeenCalledTimes(3);
    expect(result.current.assistCount).toBe(0);
  });

  it('新建会话清空未采纳的 YOLOE 候选，但不影响已采纳的标注', async () => {
    const { result } = renderAssist();
    for (let frame = 0; frame < 3; frame += 1) {
      await act(async () => {
        await result.current.runAssist();
      });
    }
    expect(result.current.assistCount).toBe(3);
    // 先采纳第一帧：已采纳的标注要保留在数据集里，不能被新建会话删掉
    act(() => result.current.adoptAssist());
    expect(mocks.adopt).toHaveBeenCalledTimes(1);
    expect(result.current.assistCount).toBe(2);
    act(() => result.current.newVisionSession());
    expect(result.current.assistCount).toBe(0);
    expect(result.current.candidateMarks).toHaveLength(0);
    expect(mocks.adopt).toHaveBeenCalledTimes(1);
  });

  it('没勾选自动下一个时一次只标一帧，再点才继续下一帧', async () => {
    const { result } = renderAssist();
    await act(async () => {
      await result.current.runAssist();
    });
    expect(mocks.annotate).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.runAssist();
    });
    expect(mocks.annotate).toHaveBeenCalledTimes(2);
  });

  it('没勾自动下一个只进候选不采纳，勾上才直接写进标注', async () => {
    const { result } = renderAssist();
    await act(async () => {
      await result.current.runAssist();
    });
    // 未勾选：结果留在候选区，不动数据集
    expect(mocks.adopt).not.toHaveBeenCalled();
    expect(result.current.assistCount).toBe(1);
    act(() => result.current.setAssistAutoNext(true));
    await act(async () => {
      await result.current.runAssist();
    });
    // 勾选：直接采纳（会连标到末帧），不再产生新候选
    expect(mocks.adopt).toHaveBeenCalled();
    expect(result.current.assistCount).toBe(1);
  });

  it('deleting an unreviewed candidate removes it from later bulk adoption', async () => {
    const { result } = renderAssist();
    for (let frame = 0; frame < 3; frame += 1) {
      await act(async () => {
        await result.current.runAssist();
      });
    }
    const candidate = result.current.candidateMarks[0]!;
    act(() => result.current.deleteReviewMark(candidate.id));
    expect(result.current.currentAssistCount).toBe(0);
    expect(result.current.assistCount).toBe(2);
    act(() => result.current.adoptAssist(true));
    expect(mocks.adopt.mock.calls.flatMap((call) => call[0] as unknown[])).toHaveLength(2);
  });

  it('selected annotation only processes selected real frame indices, even beyond the current cursor', async () => {
    const { result } = renderAssist();
    act(() => result.current.setAssistAutoNext(true));
    await act(async () => {
      await result.current.runAssist([20]);
    });
    expect(mocks.frame).toHaveBeenCalledExactlyOnceWith('device', 'rec-1', 20);
    expect(mocks.annotate).toHaveBeenCalledTimes(1);
    expect(result.current.cursor).toBe(1);
  });

  it('shows the source before inference and publishes a frame without waiting for the whole video', async () => {
    const response = deferred<{ targetId: string; width: number; height: number; dets: [] }>();
    mocks.annotate.mockImplementationOnce(() => response.promise);
    const { result } = renderAssist();
    act(() => result.current.setAssistAutoNext(true));
    act(() => {
      result.current.setAssistAutoNext(false);
      void result.current.runAssist();
    });
    await waitFor(() => expect(mocks.annotate).toHaveBeenCalledTimes(1));
    expect(result.current.snapshot).toEqual(
      expect.objectContaining({
        frameIndex: 10,
        recordingId: 'rec-1',
        url: 'data:image/jpeg;base64,frame-10',
      }),
    );
    expect(result.current.assistProgress).toBe('帧 1 / 3');
    await act(async () => {
      response.resolve({
        targetId: (mocks.annotate.mock.calls[0]![0] as { targetId: string }).targetId,
        width: 100,
        height: 100,
        dets: [],
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.assistBusy).toBe(false));
    expect(result.current.assistResult?.index).toBe(10);
    expect(mocks.frame).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.runAssist();
    });
    expect(result.current.snapshot?.frameIndex).toBe(20);
    expect(result.current.cursor).toBe(1);
    expect(result.current.assistCount).toBe(1);
    expect(mocks.frame).toHaveBeenCalledTimes(2);
  });

  it('stopping retains completed candidates and ignores the in-flight late response', async () => {
    const pending = deferred<{ targetId: string; width: number; height: number; dets: [] }>();
    mocks.annotate
      .mockImplementationOnce((request: { targetId: string }) =>
        Promise.resolve({
          targetId: request.targetId,
          width: 100,
          height: 100,
          dets: [{ class: 'enemy', bbox: [0, 0, 20, 20], conf: 0.9 }],
        }),
      )
      .mockImplementationOnce(() => pending.promise);
    const { result } = renderAssist();
    act(() => result.current.setAssistAutoNext(true));
    act(() => {
      void result.current.runAssist();
    });
    await waitFor(() => expect(mocks.annotate).toHaveBeenCalledTimes(2));
    // 勾了「自动下一个」：完成的那一帧直接写进标注，不再产生候选。
    expect(result.current.assistCount).toBe(0);
    await waitFor(() => expect(mocks.adopt).toHaveBeenCalledTimes(1));
    act(() => result.current.stopAssist());
    await act(async () => {
      pending.resolve({
        targetId: (mocks.annotate.mock.calls[1]![0] as { targetId: string }).targetId,
        width: 100,
        height: 100,
        dets: [],
      });
      await Promise.resolve();
    });
    // 停止后晚到的结果不再采纳，也不留下候选
    expect(result.current.assistCount).toBe(0);
    expect(mocks.adopt).toHaveBeenCalledTimes(1);
    expect(mocks.frame).toHaveBeenCalledTimes(2);
  });

  it('changing auto-next during inference stops after the visible frame and keeps prior review results on errors', async () => {
    const pending = deferred<{ targetId: string; width: number; height: number; dets: [] }>();
    mocks.annotate.mockImplementationOnce(() => pending.promise);
    const { result } = renderAssist();
    act(() => result.current.setAssistAutoNext(true));
    act(() => {
      void result.current.runAssist();
    });
    await waitFor(() => expect(mocks.annotate).toHaveBeenCalledTimes(1));
    act(() => result.current.setAssistAutoNext(false));
    await act(async () => {
      pending.resolve({
        targetId: (mocks.annotate.mock.calls[0]![0] as { targetId: string }).targetId,
        width: 100,
        height: 100,
        dets: [],
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.assistBusy).toBe(false));
    expect(mocks.frame).toHaveBeenCalledTimes(1);
    mocks.annotate.mockRejectedValueOnce(new Error('worker failed'));
    await act(async () => {
      await result.current.runAssist();
    });
    expect(result.current.localError).toBe('worker failed');
    expect(result.current.assistProgress).toBe('帧 2 / 3');
    expect(result.current.assistBusy).toBe(false);
  });

  it('clears review results only when the selected video changes', async () => {
    const { result, rerender } = renderAssist();
    act(() => result.current.setAssistAutoNext(false));
    await act(async () => {
      await result.current.runAssist();
    });
    expect(result.current.assistCount).toBe(1);
    act(() => {
      mocks.changeSnapshot(null);
    });
    expect(result.current.assistCount).toBe(1);
    mocks.take = { id: 'take-2', recordingId: 'rec-2', indices: [10, 20, 30] };
    rerender();
    await waitFor(() => expect(result.current.assistCount).toBe(0));
    await act(async () => {
      await result.current.runAssist();
    });
    expect(mocks.frame).toHaveBeenLastCalledWith('device', 'rec-2', 10);
    expect(result.current.assistCount).toBe(1);
  });
});
