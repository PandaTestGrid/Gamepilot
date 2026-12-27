/** Shared RPC fixtures and editor gestures for the YOLO integration suites. */
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, beforeEach, expect, vi } from 'vitest';

import { DatasetEditor as DatasetEditorShell } from '@/features/device/annotate/DatasetEditor';
import { WORKFLOW_SCOPE, useGraphStore } from '@/stores/graph.store';
import { useSessionStore } from '@/stores/session.store';
import { useYoloStore } from '@/stores/yolo.store';
import type { RecordingTake } from '@/features/device/yolo/YoloMediaPanels';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';
import type { FrameAtPayload, FrameMetaPayload, YoloModelsPayload, YoloRecognizerDetail, YoloStatusPayload } from '@/lib/rpc';
import type { RecognizerView } from '@/types';

const {
  transportRpcMock,
  detailMock,
  frameMetaMock,
  frameAtMock,
  recordingStartMock,
  recordingStopMock,
  recordingMetaMock,
  recordingFrameAtMock,
  recordingDeleteMock,
  recordingDropFramesMock,
  yoloSetModelMock,
  yoloModelsMock,
  yoloStatusMock,
  previewYoloMock,
  assistAnnotateMock,
} = vi.hoisted(() => ({
  transportRpcMock: vi.fn(),
  detailMock: vi.fn<() => Promise<YoloRecognizerDetail>>(),
  frameMetaMock: vi.fn<() => Promise<FrameMetaPayload>>(),
  frameAtMock:
    vi.fn<(deviceId: string, index: number, options?: { nearest?: boolean }) => Promise<FrameAtPayload>>(),
  recordingStartMock: vi.fn(),
  recordingStopMock: vi.fn(),
  recordingMetaMock: vi.fn(),
  recordingFrameAtMock: vi.fn(),
  recordingDeleteMock: vi.fn(),
  recordingDropFramesMock: vi.fn(),
  yoloSetModelMock: vi.fn(),
  yoloModelsMock: vi.fn<() => Promise<YoloModelsPayload>>(),
  yoloStatusMock: vi.fn<() => Promise<YoloStatusPayload>>(),
  previewYoloMock: vi.fn(),
  assistAnnotateMock: vi.fn(),
}));

vi.mock('@/lib/rpc/transport', () => ({ rpc: transportRpcMock }));

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));
vi.mock('@/lib/rpc', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    recognizerDetail: detailMock,
    frameMeta: frameMetaMock,
    frameAt: frameAtMock,
    recordingStatus: vi.fn().mockResolvedValue({ active: false }),
    recordingStart: recordingStartMock,
    recordingStop: recordingStopMock,
    recordingMeta: recordingMetaMock,
    recordingFrameAt: recordingFrameAtMock,
    recordingDelete: recordingDeleteMock,
    recordingDropFrames: recordingDropFramesMock,
    yoloSetModel: yoloSetModelMock,
    yoloModels: yoloModelsMock,
    previewYolo: previewYoloMock,
    // 编辑已有识别器时右栏会轮询运行时判定；保持一个合法的空闲判定，避免影响既有断言。
    recognizerLive: vi.fn().mockResolvedValue({
      label: 'ai_9',
      exists: true,
      enabled: true,
      state: 'idle',
      score: 0,
      reason: 'idle',
      frameIndex: -1,
      resultFrame: -1,
      lagFrames: -1,
      frameAgeMs: 0,
      vote: 0,
      spec: null,
    }),
    probeRecognizer: vi.fn(),
    // 数据标注单帧/批量标注走 assist.annotate；与实时检测的 previewYolo 分开计数。
    assistAnnotate: assistAnnotateMock,
    frameHistory: vi.fn(),
    yoloStatus: yoloStatusMock,
    yoloInstall: vi.fn(),
    yoloRemove: vi.fn(),
  };
});

const DEVICE = 'mock:1';

/** Domains are selected by the editor entry point, never by right-panel tabs. */
function DatasetEditor({ onClose = () => undefined, standalone = false,
  initialDatasetMarks = [], initialDatasetRecordings, onSaveDataset = () => Promise.resolve(),
}: { onClose?: () => void; standalone?: boolean; initialDatasetMarks?: ExampleMark[];
  initialDatasetRecordings?: RecordingTake[];
  onSaveDataset?: (marks: readonly ExampleMark[]) => Promise<void> }) {
  return createElement(DatasetEditorShell, {
    deviceId: DEVICE,
    standalone,
    datasetName: '训练目标',
    initialDatasetMarks,
    initialDatasetRecordings,
    onSaveDataset,
    onClose,
    header: (_dialog, tabs) => createElement('header', null, tabs),
  });
}

async function drawAnnotation(pointerId = 1, from = { x: 200, y: 150 }, to = { x: 400, y: 300 }): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
  const layer = await screen.findByTestId('yolo-draw-layer');
  fireEvent.pointerDown(layer, { clientX: from.x, clientY: from.y, pointerId, button: 0 });
  fireEvent.pointerMove(layer, { clientX: to.x, clientY: to.y, pointerId });
  fireEvent.pointerUp(layer, { clientX: to.x, clientY: to.y, pointerId });
}

function openDetails(label: string): void {
  const summary = screen.getByText(label, { selector: 'summary' });
  if (!summary.closest('details')?.hasAttribute('open')) fireEvent.click(summary);
}

function addMarkClass(name: string): void {
  fireEvent.click(screen.getByRole('button', { name: '添加类别' }));
  fireEvent.change(screen.getByRole('textbox', { name: '新类别' }), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: '确认添加类别' }));
  // 类别文件夹行就是「当前类别」按钮；嵌套标注行的类别下拉也有同名 option，只认按钮。
  const categories = within(screen.getByRole('listbox', { name: '标注类别' }));
  const option = categories.getAllByRole('option', { name }).find((item) => item.tagName === 'BUTTON');
  expect(option).toHaveAttribute('aria-selected', 'true');
}

/** 旧用例显式进入和退出持续样本模式，避免跨操作泄漏用途。 */
async function drawSample(pointerId = 1, from = { x: 200, y: 150 }, to = { x: 400, y: 300 }): Promise<void> {

  const toggle = screen.getByTestId('yolo-sample-capture-toggle');
  if (toggle.getAttribute('aria-pressed') !== 'true') fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(screen.queryByTestId('yolo-sample-draw-layer')).not.toBeInTheDocument();
  const layer = await screen.findByTestId('yolo-draw-layer');
  fireEvent.pointerDown(layer, { clientX: from.x, clientY: from.y, pointerId, button: 0 });
  fireEvent.pointerMove(layer, { clientX: to.x, clientY: to.y, pointerId });
  fireEvent.pointerUp(layer, { clientX: to.x, clientY: to.y, pointerId });
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'false');
}

function aiRecognizer(label: string): RecognizerView {
  return {
    label,
    type: 'yolo',
    classes: [],
    examplesCount: 1,
    score: 0,
    threshold: 0.3,
    roi: [0, 0, 1, 1],
    search: 'region',
    samples: 0,
    state: 'idle',
  };
}

function detail(extra: Partial<YoloRecognizerDetail> = {}): YoloRecognizerDetail {
  return {
    label: 'ai_9',
    threshold: 0.13,
    search: 'full',
    imgsz: 1280,
    tile: true,
    tileSize: 960,
    tileOverlap: 0.2,
    examples: [
      {
        rect: [0.1, 0.1, 0.2, 0.2],
        label: 'ai_9',
        image: 'data:image/jpeg;base64,AAAA',
        width: 8,
        height: 8,
      },
      {
        rect: [0.5, 0.5, 0.2, 0.2],
        label: 'ai_9',
        image: 'data:image/jpeg;base64,BBBB',
        width: 8,
        height: 8,
      },
    ],
    ...extra,
  };
}

function frameMeta(indices: number[], width = 100, height = 100): FrameMetaPayload {
  return {
    count: indices.length,
    firstIndex: indices[0] ?? 0,
    lastIndex: indices[indices.length - 1] ?? 0,
    width,
    height,
    indices,
  };
}

function frameAtPayload(index: number, requestedIndex = index): FrameAtPayload {
  return { index, requestedIndex, jpeg: 'AAAA', width: 100, height: 100, ts: 1 };
}

/** 手动录制：点一次开始、再点一次结束，生成一条 take（时间轴只显示录制内容）。 */
async function recordTake(): Promise<void> {
  await screen.findByTestId('yolo-draw-layer');
  fireEvent.click(screen.getByTestId('yolo-record'));
  await waitFor(() => expect(screen.getByTestId('yolo-record')).toHaveAttribute('aria-pressed', 'true'));
  fireEvent.click(screen.getByTestId('yolo-record'));
  await waitFor(() => expect(recordingStopMock).toHaveBeenCalled());
  await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).not.toHaveTextContent('未录制'));
  // 保存不再抢画面；测试需要浏览录制时显式选择最新帧。
  fireEvent.click(screen.getByTestId('yolo-frame-last'));
}

beforeEach(() => {
  // 引擎偏好是本地记忆：别的用例选了 YOLOE 不能漏到下一个用例。
  localStorage.removeItem('gamepilot.vision-batch.v1');
  transportRpcMock.mockReset();
  transportRpcMock.mockImplementation((method: string) =>
    Promise.resolve(method === 'recognizer.annotations.load' ? { annotations: [] } : {}),
  );
  detailMock.mockReset();
  frameMetaMock.mockReset();
  frameAtMock.mockReset();
  recordingStartMock.mockReset();
  recordingStopMock.mockReset();
  recordingMetaMock.mockReset();
  recordingFrameAtMock.mockReset();
  recordingDeleteMock.mockReset();
  recordingDropFramesMock.mockReset();
  recordingStartMock.mockResolvedValue({ recordingId: 'rec-1', active: true, count: 0 });
  recordingStopMock.mockResolvedValue({ recordingId: 'rec-1', active: false, count: 0 });
  recordingMetaMock.mockImplementation(async () => {
    const meta = await frameMetaMock();
    return { recordingId: 'rec-1', active: false, ...meta, hasMore: false };
  });
  recordingFrameAtMock.mockImplementation((_deviceId: string, _recordingId: string, index: number) =>
    Promise.resolve(frameAtPayload(index)),
  );
  recordingDeleteMock.mockResolvedValue({ ok: true });
  recordingDropFramesMock.mockResolvedValue({
    recordingId: 'rec-1',
    removed: 1,
    count: 1,
    firstIndex: 102,
    lastIndex: 102,
    indices: [102],
  });
  yoloModelsMock.mockReset();
  previewYoloMock.mockReset();
  assistAnnotateMock.mockReset();
  yoloStatusMock.mockReset();

  yoloStatusMock.mockResolvedValue({
    component: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
    runtime: {
      available: false,
      device: 'cuda',
      error: '',
      modelRegistered: true,
    },
  });
  frameMetaMock.mockResolvedValue(frameMeta([101]));
  frameAtMock.mockImplementation((_deviceId, index) => Promise.resolve(frameAtPayload(index)));
  yoloModelsMock.mockResolvedValue({
    models: ['yoloe-11s-seg.pt'],
    model: 'yoloe-11s-seg.pt',
    dir: '',
    device: 'cuda',
    details: { 'yoloe-11s-seg.pt': { registered: true, modelType: 'prompt', classes: [] } },
  });
  previewYoloMock.mockResolvedValue({
    dets: [],
    ms: 12,
    inferMs: 8,
    queueMs: 0,
    device: 'cuda',
    width: 100,
    height: 100,
  });

  // jsdom 没有布局：给拖框一个固定的画面尺寸，让归一化坐标算得出来
  // （指针捕获由 src/test/setup.ts 补的空实现负责）
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    x: 0,
    y: 0,
    left: 0,
    top: 0,
    right: 800,
    bottom: 600,
    width: 800,
    height: 600,
    toJSON: () => ({}),
  });

  if (typeof crypto.randomUUID !== 'function') {
    Object.defineProperty(crypto, 'randomUUID', { value: () => 'uuid-1', writable: true });
  }
  useYoloStore.setState({
    status: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
    runtimeAvailable: false,
    loading: false,
    installing: false,
    error: null,
    runtimeError: null,
    runtimeDevice: 'cuda',
  });
  useGraphStore.setState({
    graphs: {
      [WORKFLOW_SCOPE]: {
        deviceId: '',
        nodes: [],
        edges: [],
        recognizers: [aiRecognizer('ai_8'), aiRecognizer('ai_9')],
        variables: [],
        activeNodeId: null,
        pendingNodeId: null,
      },
    },
  });
  useSessionStore.setState({ frames: {}, touch: vi.fn(() => Promise.resolve(true)), currentWorkflow: null });
});

afterEach(() => {
  vi.restoreAllMocks();
});

export {
  DEVICE,
  DatasetEditor,
  drawAnnotation,
  openDetails,
  addMarkClass,
  drawSample,
  aiRecognizer,
  detail,
  frameMeta,
  frameAtPayload,
  recordTake,
  transportRpcMock,
  detailMock,
  frameMetaMock,
  frameAtMock,
  recordingStartMock,
  recordingStopMock,
  recordingMetaMock,
  recordingFrameAtMock,
  recordingDropFramesMock,
  yoloSetModelMock,
  yoloModelsMock,
  yoloStatusMock,
  previewYoloMock,
  assistAnnotateMock,
};
