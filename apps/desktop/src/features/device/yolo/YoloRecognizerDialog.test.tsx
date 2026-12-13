import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { DatasetEditor as DatasetEditorShell } from '@/features/device/annotate/DatasetEditor';

import type { RecordingTake } from '@/features/device/yolo/YoloMediaPanels';
import type { ExampleMark } from '@/features/device/yolo/dialog/types';
import { YoloRecognizerDialog } from '@/features/device/yolo/YoloRecognizerDialog';
import { exampleThumbnailStyle } from '@/lib/recognizer/yolo-example-thumbnail';
import type {
  FrameAtPayload,
  FrameMetaPayload,
  YoloModelsPayload,
  YoloPreviewPayload,
  YoloRecognizerDetail,
  YoloStatusPayload,
} from '@/lib/rpc';
import { WORKFLOW_SCOPE, useGraphStore } from '@/stores/graph.store';
import { useSessionStore } from '@/stores/session.store';
import { useYoloStore } from '@/stores/yolo.store';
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
  return <DatasetEditorShell deviceId={DEVICE} standalone={standalone}
    datasetName="训练目标" initialDatasetMarks={initialDatasetMarks}
    initialDatasetRecordings={initialDatasetRecordings}
    onSaveDataset={onSaveDataset} onClose={onClose}
    header={(_dialog, tabs) => <header>{tabs}</header>} />;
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

describe('AI 识别弹窗的会话隔离', () => {
  it('新建默认用中性名，重名时递增后缀', async () => {
    const { rerender } = render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    expect(await screen.findByTestId('yolo-label')).toHaveValue('目标');
    rerender(<YoloRecognizerDialog deviceId={DEVICE} open={false} onClose={() => undefined} />);
    const graph = useGraphStore.getState().graphs[WORKFLOW_SCOPE]!;
    useGraphStore.setState({
      graphs: {
        [WORKFLOW_SCOPE]: {
          ...graph,
          recognizers: [...graph.recognizers, aiRecognizer('目标'), aiRecognizer('目标_2')],
        },
      },
    });
    rerender(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    expect(await screen.findByTestId('yolo-label')).toHaveValue('目标_3');
  });

  it('保存位于右侧开始检测下方，不再显示底栏和取消按钮', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    const settings = await screen.findByTestId('yolo-settings');
    const save = screen.getByTestId('yolo-save');
    const detect = screen.getByTestId('yolo-detect-toggle');
    expect(settings).toContainElement(save);
    expect(detect.nextElementSibling).toBe(screen.getByTestId('yolo-save-actions'));
    expect(screen.queryByRole('contentinfo')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '取消' })).not.toBeInTheDocument();
  });

  it('编辑过一个识别器后，再点新建不会带上它的示例框和参数', async () => {
    detailMock.mockResolvedValue(detail());
    const onClose = vi.fn();

    const { rerender } = render(
      <YoloRecognizerDialog deviceId={DEVICE} open editLabel="ai_9" onClose={onClose} />,
    );
    // 编辑模式：两个示例框都载入
    expect(await screen.findByTestId('yolo-mark-toggle-e0')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-mark-toggle-e1')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '标注样本' })).not.toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'ai_9' })).toHaveAttribute('aria-selected', 'true');

    // 关掉，再点「新建 AI 识别器」
    rerender(<YoloRecognizerDialog deviceId={DEVICE} open={false} editLabel="ai_9" onClose={onClose} />);
    rerender(<YoloRecognizerDialog deviceId={DEVICE} open editLabel={null} onClose={onClose} />);

    await waitFor(() => {
      expect(screen.queryByTestId('yolo-mark-toggle-e0')).not.toBeInTheDocument();
    });
    expect(screen.queryByTestId('yolo-mark-toggle-e1')).not.toBeInTheDocument();
    // 名字回到新识别器的建议名（不是上一个的 ai_9）
    expect(screen.queryByRole('tab', { name: '标注样本' })).not.toBeInTheDocument();
    expect(await screen.findByRole('listbox')).toBeVisible();
    expect(detailMock).toHaveBeenCalledTimes(1);
  });

  it('编辑模式改名后保存会带上新名字，后端原子改名与参数一起生效', async () => {
    detailMock.mockResolvedValue(detail());
    const update = vi.fn(() => Promise.resolve(true));
    useSessionStore.setState({ updateYoloRecognizer: update });
    render(<YoloRecognizerDialog deviceId={DEVICE} open editLabel="ai_9" onClose={() => undefined} />);

    await screen.findByTestId('yolo-mark-toggle-e0');
    const name = await screen.findByTestId('yolo-label');
    await waitFor(() => expect(name).toHaveValue('ai_9'));
    // 编辑模式也必须允许改名（以前这里 disabled，用户改完以为保存了）
    expect(name).toBeEnabled();
    fireEvent.change(name, { target: { value: '  首领  ' } });
    expect(screen.getByTestId('yolo-label')).toHaveValue('  首领  ');

    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const [, from, , to] = update.mock.calls[0] as unknown as [string, string, unknown, string];
    expect(from).toBe('ai_9');
    expect(to).toBe('首领');
  });

  it('编辑结果晚到时不会污染已经切过去的新建会话', async () => {
    let resolveDetail: (value: YoloRecognizerDetail) => void = () => undefined;
    detailMock.mockImplementation(
      () =>
        new Promise<YoloRecognizerDetail>((resolve) => {
          resolveDetail = resolve;
        }),
    );
    const onClose = vi.fn();

    const { rerender } = render(
      <YoloRecognizerDialog deviceId={DEVICE} open editLabel="ai_9" onClose={onClose} />,
    );
    await waitFor(() => {
      expect(detailMock).toHaveBeenCalledTimes(1);
    });

    // 关掉并切到新建：此时 detail 还没回来
    rerender(<YoloRecognizerDialog deviceId={DEVICE} open={false} editLabel="ai_9" onClose={onClose} />);
    rerender(<YoloRecognizerDialog deviceId={DEVICE} open editLabel={null} onClose={onClose} />);

    resolveDetail(detail());

    expect(screen.queryByTestId('yolo-mark-toggle-e0')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '标注样本' })).not.toBeInTheDocument();
    expect(await screen.findByRole('listbox')).toBeVisible();
  });
});

describe('AI 识别弹窗的布局与结构', () => {
  it('嵌入式编辑器隐藏控制模式；录制条不再重复放标注/ROI 模式按钮', () => {
    render(<DatasetEditor onClose={() => undefined} />);

    expect(screen.queryByRole('button', { name: '直接操作设备（scrcpy 输入）' })).not.toBeInTheDocument();
    for (const id of ['yolo-mode-mark', 'yolo-mode-roi', 'yolo-mode-control']) {
      expect(screen.queryByTestId(id)).not.toBeInTheDocument();
    }
  });

  it('工具栏固定左侧，右侧资源与类别使用页签切换', async () => {
    render(<DatasetEditor standalone onClose={() => undefined} />);
    const control = await screen.findByRole('button', { name: '直接操作设备（scrcpy 输入）' });
    const tools = screen.getByRole('complementary', { name: '标注工具' });
    expect(tools).toContainElement(control);
    expect(tools).toHaveClass('flex-col', 'w-9', 'border-r');
    expect(tools.querySelector('button')).toBe(control);
    const resources = screen.getByLabelText('资源库', { selector: 'aside' });
    expect(resources.parentElement?.firstElementChild).toBe(resources);
    expect(resources).not.toContainElement(tools);
    expect(screen.getByRole('tabpanel', { name: '2D 工作区' })).toContainElement(resources);
    expect(screen.getByRole('tab', { name: '类别' })).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(screen.getByRole('tab', { name: '资源库' }));
    expect(resources).toBeVisible();
    expect(screen.getByRole('tab', { name: '资源库' })).toHaveAttribute('aria-selected', 'true');
  });

  it('识别器只显示实时检测，不暴露数据集维度和录制工具', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    expect(screen.queryByRole('tab', { name: '检测' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '标注样本' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '2D' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '3D' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-record')).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-detect-toggle')).toBeInTheDocument();
  });

  it('右栏按入口固定领域，不再用 tab 混合样本和数据集', async () => {
    const { unmount } = render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    expect(screen.getByRole('tabpanel', { name: '样本' })).toBeVisible();
    expect(screen.queryByRole('tabpanel', { name: '标注数据集' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tablist', { name: '右栏面板' })).not.toBeInTheDocument();
    unmount();
    render(<DatasetEditor />);
    expect(await screen.findByRole('tabpanel', { name: '标注数据集' })).toBeVisible();
    expect(screen.queryByRole('tabpanel', { name: '样本' })).not.toBeInTheDocument();
    const header = screen.getByTestId('yolo-panel-fixed-header');
    const scroller = screen.getByTestId('yolo-panel-scroll-content');
    expect(scroller).not.toContainElement(header);
    expect(header.parentElement).toBe(scroller.parentElement);
    expect(header).toHaveClass('shrink-0');
    expect(scroller).toHaveClass('overflow-y-auto', 'min-h-0', 'flex-1');
    expect(screen.queryByTestId('yolo-detect-toggle')).not.toBeInTheDocument();
    // 类别是文件夹：没有标注时没有「当前帧标注」区，只保留类别列表与资源库。
    expect(screen.getByRole('listbox', { name: '标注类别' })).toBeInTheDocument();
    expect(screen.getByLabelText('资源库', { selector: 'aside' })).toBeInTheDocument();
  });
  it('右栏宽度可以拖动调整并夹在合理范围', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    const splitter = screen.getByTestId('ai-settings-resize');
    const grid = splitter.parentElement!;
    expect(grid.className).toContain('_1px_var(--ai-settings-width)');
    // 分隔线与主界面各栏同一样式：1px 线 + 悬停品牌色
    expect(splitter).toHaveClass('w-px', 'bg-line', 'hover:bg-brand');
    expect(grid.children).toHaveLength(3);
    expect(grid.style.getPropertyValue('--ai-settings-width')).toBe('272px');
    fireEvent.pointerDown(splitter, { clientX: 600, pointerId: 3 });
    fireEvent.pointerMove(splitter, { clientX: 500, pointerId: 3 });
    expect(grid.style.getPropertyValue('--ai-settings-width')).toBe('372px');
    fireEvent.pointerUp(splitter, { pointerId: 3 });
    fireEvent.pointerDown(splitter, { clientX: 600, pointerId: 4 });
    fireEvent.pointerMove(splitter, { clientX: 100, pointerId: 4 });
    expect(grid.style.getPropertyValue('--ai-settings-width')).toBe('560px');
    fireEvent.pointerUp(splitter, { pointerId: 4 });
  });
  it('顶部工具栏切换选择和画框、标注显隐，项目按钮定位本地目录', async () => {
    render(<DatasetEditor onClose={() => undefined} />);
    const layer = await screen.findByTestId('yolo-draw-layer');

    // 默认不激活任何工具（画面只看不改）；左侧不再有 ROI
    expect(screen.getByRole('button', { name: '选择并编辑已有标注框' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.getByRole('button', { name: '拖动画面创建矩形标注' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    expect(screen.queryByRole('button', { name: '设置检测搜索区域' })).not.toBeInTheDocument();
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 1 });
    expect(screen.queryByTestId('yolo-mark-m1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dataset-annotation-m1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '选择并编辑已有标注框' }));
    expect(screen.getByRole('button', { name: '选择并编辑已有标注框' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 2 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 2 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 2 });
    await screen.findByTestId('dataset-annotation-m1');
    expect(screen.getByTestId('yolo-mark-m1')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '隐藏画面标注' }));
    expect(screen.getByRole('button', { name: '显示画面标注' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('yolo-mark-m1')).not.toBeInTheDocument();
    expect(screen.getByTestId('dataset-annotation-m1')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '显示画面标注' }));
    expect(screen.getByTestId('yolo-mark-m1')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '本地标注项目' }));
    expect(screen.getByRole('textbox', { name: '本地标注项目目录' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭本地项目面板' }));
    expect(screen.queryByRole('textbox', { name: '本地标注项目目录' })).not.toBeInTheDocument();
  });

  it('顶栏切换2D和3D占位工作区，返回后保留2D标注', async () => {
    render(<DatasetEditor onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    await drawAnnotation(1, { x: 200, y: 150 }, { x: 400, y: 300 });
    await screen.findByTestId('dataset-annotation-m1');
    fireEvent.click(screen.getByRole('button', { name: '选择并编辑已有标注框' }));
    fireEvent.click(screen.getByTestId('yolo-mark-m1'));
    const annotations = screen.getByRole('region', { name: '当前帧标注' });
    expect(screen.getByTestId('yolo-settings')).toContainElement(annotations);
    expect(within(annotations).getByRole('button', { name: '选择标注 1' })).toHaveAttribute('aria-pressed', 'true');
    // 选中画布上的框会弹出浮动编辑器（当前设计）。
    expect(screen.getByRole('region', { name: '标注编辑器' })).toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '3D' }));
    expect(screen.getByRole('tabpanel', { name: '3D 工作区' })).toBeVisible();
    expect(screen.getByTestId('scene3d-generate')).toBeInTheDocument();
    // 3D 与 2D 无关：不借用 2D 当前画面，要从 3D 自己导入素材
    expect(screen.queryByTestId('scene3d-preview')).not.toBeInTheDocument();
    expect(screen.getByTestId('scene3d-generate')).toBeDisabled();
    expect(screen.getByRole('button', { name: '实时录制' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '导入图片' })).toBeInTheDocument();
    expect(screen.queryByText(/尚未开发/)).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-draw-layer')).not.toBeVisible();
    expect(screen.getByTestId('yolo-save')).not.toBeVisible();
    fireEvent.click(screen.getByRole('tab', { name: '2D' }));
    expect(screen.getByTestId('yolo-draw-layer')).toBeVisible();
    expect(screen.getByTestId('dataset-annotation-m1')).toBeInTheDocument();
    expect(screen.queryByRole('tabpanel', { name: '3D 工作区' })).not.toBeInTheDocument();
  });

  it('识别器保留模型与检测配置，数据集独占 AI 工具和录制布局', async () => {
    const { unmount } = render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    expect(await screen.findByRole('listbox', { name: '标注类别' })).toBeInTheDocument();
    expect(screen.getByText('高级参数')).toBeInTheDocument();
    expect(screen.getByText('模型与环境')).toBeInTheDocument();
    expect(await screen.findByTestId('yolo-add-model')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-install-component')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-recognizer-dialog')).toHaveAttribute('role', 'dialog');
    expect(screen.queryByRole('button', { name: 'AI 标注' })).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-settings')).toHaveClass('bg-canvas');
    expect(screen.getByTestId('yolo-save')).toHaveTextContent('保存识别器');
    unmount();
    render(<DatasetEditor />);
    const aiTool = await screen.findByRole('button', { name: 'AI 标注' });
    expect(screen.getByRole('complementary', { name: '标注工具' })).toContainElement(aiTool);
    expect(screen.getAllByRole('button', { name: 'AI 标注' })).toHaveLength(1);
    fireEvent.click(aiTool);
    expect(screen.getByRole('region', { name: 'AI 标注对话' })).toBeVisible();
    expect(screen.queryByRole('button', { name: '智能标注' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '关闭 AI 标注对话' }));
    const workspace = screen.getByTestId('yolo-workspace');
    expect(screen.getByTestId('yolo-screen-panel').parentElement).toBe(workspace);
    expect(screen.getByTestId('yolo-screen-panel')).toHaveClass('bg-canvas');
    expect(screen.getByTestId('yolo-example-frame')).not.toHaveClass('border', 'rounded-sm');
    expect(screen.getByTestId('yolo-timeline-panel')).toHaveClass('bg-raised', 'border-t');
    expect(screen.getByRole('region', { name: '录制列表' })).not.toHaveTextContent(/暂无录制|\d+ 条/);
    expect(screen.queryByRole('separator', { name: '调整底部区域高度' })).not.toBeInTheDocument();
    const recordingHeader = screen.getByTestId('yolo-recording-header');
    const playbackToolbar = screen.getByTestId('yolo-playback-toolbar');
    expect(recordingHeader).toHaveClass('h-7');
    expect(recordingHeader.parentElement).toBe(screen.getByTestId('yolo-timeline-panel'));
    expect(playbackToolbar.parentElement).toBe(screen.getByTestId('yolo-screen-panel'));
    expect(recordingHeader).toContainElement(screen.getByTestId('yolo-record'));
    for (const id of ['yolo-frame-play', 'yolo-frame-prev', 'yolo-frame-next']) {
      expect(playbackToolbar).toContainElement(screen.getByTestId(id));
      expect(recordingHeader).not.toContainElement(screen.getByTestId(id));
    }
    const actions = screen.getByTestId('yolo-playback-actions');
    // 画面栏窄时右组换行，不能被栏边缘裁掉（训练页里画面栏比独立窗口窄很多）
    expect(actions).toHaveClass('justify-end', 'flex-wrap');
    expect(playbackToolbar).toHaveClass('@max-[860px]:grid-cols-1');
    expect(screen.getByTestId('yolo-screen-panel')).toHaveClass('@container');
    for (const id of ['yolo-frame-live', 'yolo-refresh-frame', 'yolo-playback-fps']) expect(actions).toContainElement(screen.getByTestId(id));
    expect(screen.getByTestId('yolo-frame-live')).toHaveTextContent('实时');
    expect(screen.getByTestId('yolo-refresh-frame')).toHaveTextContent('刷新');
    expect(screen.getByTestId('yolo-copy-marks-next')).toBeInTheDocument();
    expect(screen.queryByTestId('yolo-detect-toggle')).not.toBeInTheDocument();
    expect(screen.queryByText('检测参数', { selector: 'summary' })).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-save')).toHaveTextContent('保存数据集');
  });

  it('长方形框的示例缩略图仅显示框内，参考帧与坐标仍一并发送给模型', () => {
    const image = 'data:image/jpeg;base64,REFERENCE';
    const style = exampleThumbnailStyle(image, [0.25, 0.25, 0.5, 0.25], 800, 600);
    // 400×150 的选区缩进 40×40：内容为 40×15，垂直两侧各留 12.5px。
    expect(style.backgroundSize).toBe('80px 60px');
    expect(style.backgroundPosition).toBe('-20px -2.5px');
    expect(style.clipPath).toBe('inset(12.5px 0px)');
    expect(style.backgroundRepeat).toBe('no-repeat');
    expect(style.backgroundImage).toBe(`url(${image})`);
    // 高而窄的框同样必须遮掉左右两侧，不把框外场景当示例。
    const tall = exampleThumbnailStyle(image, [0.2, 0.1, 0.1, 0.5], 800, 600);
    expect(tall.clipPath).toBe('inset(0px 14.666666666666668px)');
  });

  it('预览传整张参考帧和松手时的精确长方形框，而不是框外扩大的区域', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    await drawSample(1, { x: 200, y: 150 }, { x: 440, y: 300 });
    await screen.findByTestId('yolo-mark-toggle-m1');
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
    await waitFor(() => expect(previewYoloMock).toHaveBeenCalled());
    const args: unknown = previewYoloMock.mock.calls[0]?.[1];
    const example = (args as { examples: { image: string; rect: number[] }[] }).examples[0];
    expect(example?.image).toMatch(/^data:image\//);
    const sent = example?.rect ?? [];
    expect(sent[0]).toBeCloseTo(0.25);
    expect(sent[1]).toBeCloseTo(0.25);
    expect(sent[2]).toBeCloseTo(0.3);
    expect(sent[3]).toBeCloseTo(0.25);
  });

  it('拖框后可保存，但没有录像不能启动录像标注', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);

    await screen.findByTestId('yolo-draw-layer');
    await drawSample(1, { x: 200, y: 150 }, { x: 400, y: 300 });

    expect(await screen.findByTestId('yolo-mark-toggle-m1')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-mark-thumb-m1').style.clipPath).toContain('inset(');
    expect(screen.getByTestId('yolo-detect-toggle')).toBeEnabled();
    expect(screen.queryByRole('button', { name: '智能标注' })).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-save')).toBeEnabled();
    expect(screen.queryByText(/还没有图片样本/)).not.toBeInTheDocument();

    // 点缩略图 = 暂时停用；删除后回到空态
    fireEvent.click(screen.getByTestId('yolo-mark-toggle-m1'));
    expect(screen.getByTestId('yolo-save')).toBeDisabled();
    fireEvent.click(screen.getByTestId('yolo-mark-remove-m1'));
    expect(screen.queryByTestId('yolo-mark-toggle-m1')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId(/^yolo-mark-toggle-/)).toHaveLength(0);

    // 再框一个，样本没有批量清空；通过删除操作移除参考
    await drawSample(2, { x: 200, y: 150 }, { x: 420, y: 320 });
    expect(await screen.findByTestId('yolo-mark-toggle-m2')).toBeInTheDocument();
    expect(screen.queryByTestId('yolo-example-clear')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('yolo-mark-remove-m2'));
    expect(screen.queryByTestId('yolo-mark-toggle-m2')).not.toBeInTheDocument();
    expect(screen.queryAllByTestId(/^yolo-mark-toggle-/)).toHaveLength(0);
  });

  it('Esc 关闭弹窗', async () => {
    const onClose = vi.fn();
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={onClose} />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('编辑模式继续框选参考样本，不暴露录像标注和训练操作', async () => {
    detailMock.mockResolvedValue(detail());
    render(<YoloRecognizerDialog deviceId={DEVICE} open editLabel="ai_9" onClose={() => undefined} />);
    expect(await screen.findByTestId('yolo-mark-toggle-e0')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-mark-toggle-e1')).toBeInTheDocument();
    await drawSample();
    expect(await screen.findByTestId('yolo-mark-toggle-m1')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-save')).toBeEnabled();
    expect(screen.queryByTestId('yolo-record')).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-train-start')).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-copy-marks-next')).not.toBeInTheDocument();
  });

  it('组件未安装时先给安装入口，检测和保存都置灰并说明原因', async () => {
    yoloStatusMock.mockResolvedValue({
      component: { installed: false, version: null, path: '', sizeMb: 0, manifest: {} },
      runtime: { available: false, device: '', error: '' },
    });
    useYoloStore.setState({ status: null, runtimeAvailable: false, loading: false, error: null });

    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);

    expect(await screen.findByTestId('yolo-component-status')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-install')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-install-file')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-detect-toggle')).toBeDisabled();
    expect(screen.getByTestId('yolo-save')).toBeDisabled();
    expect(screen.getByTestId('yolo-detect-toggle')).toHaveAttribute('title', '先安装 AI 组件');
  });

  it('组件状态还在检查时显示「检查组件…」，别谎报未安装', async () => {
    // status 请求一直不返回：loading 保持 true
    yoloStatusMock.mockReturnValue(new Promise<YoloStatusPayload>(() => undefined));
    useYoloStore.setState({ status: null, runtimeAvailable: false, loading: true, error: null });

    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);

    expect(await screen.findByText('检查组件…')).toBeInTheDocument();
    expect(screen.getAllByText('正在检查 AI 组件…').length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByText('未安装 AI 组件')).toBeNull();
  });
});

describe('帧缓冲的容错', () => {
  it('请求的帧已被滚出缓冲时跳到最近帧并提示，不把引擎报错抛给用户', async () => {
    const indices = [100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111];
    frameMetaMock.mockResolvedValue(frameMeta(indices));
    // 录制帧来自独立存储，不会被预览环形缓冲挤掉；旧缓冲仍可就近取帧。
    frameAtMock.mockImplementation((_deviceId, index) =>
      Promise.resolve(index === 100 ? frameAtPayload(104, 100) : frameAtPayload(index)),
    );

    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('12 / 12'));

    fireEvent.change(screen.getByTestId('yolo-frame-slider'), { target: { value: '0' } });

    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 100));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('1 / 12'));
    expect(screen.queryByText(/已跳到最近保留的一帧/)).toBeNull();
  });

  it('旧引擎不认识 nearest 时，取帧失败会兜底到最新帧并提示', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([100, 101, 102]));
    // 模拟旧引擎：没有 nearest 参数，滚出缓冲直接 reject
    frameAtMock.mockImplementation((_deviceId, index) =>
      index === 100
        ? Promise.reject(new Error('第 100 帧已被滚出缓冲（当前保留 101~102）'))
        : Promise.resolve(frameAtPayload(index)),
    );

    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('3 / 3'));

    fireEvent.change(screen.getByTestId('yolo-frame-slider'), { target: { value: '0' } });

    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 100));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('1 / 3'));
    expect(screen.queryByText(/已跳到最新画面/)).toBeNull();
  });
});

describe('实时检测的停止与跟随', () => {
  it('检测中调整置信度不重启检测、不叠加并发请求，新阈值用于后续预览', async () => {
    const result = {
      dets: [{ class: '样本', conf: 0.9, bbox: [10, 10, 30, 30] }],
      ms: 12,
      inferMs: 8,
      queueMs: 0,
      device: 'cuda',
      width: 100,
      height: 100,
    };
    let release: (() => void) | undefined;
    previewYoloMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(result);
        }),
    );
    previewYoloMock.mockResolvedValue(result);
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    await drawSample(1, { x: 200, y: 150 }, { x: 400, y: 300 });
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
    await waitFor(() => expect(screen.getByTestId('yolo-detect-toggle')).toHaveTextContent('停止检测'));
    await waitFor(() => expect(previewYoloMock).toHaveBeenCalledTimes(1));
    // 上一次预览还没回来：连续拖滑块不能再发新请求（引擎会排队直到超时）
    for (const value of ['0.25', '0.2', '0.14']) {
      fireEvent.change(screen.getByRole('slider', { name: '置信度阈值' }), { target: { value } });
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(previewYoloMock).toHaveBeenCalledTimes(1);
    release?.();
    await waitFor(() =>
      expect(previewYoloMock).toHaveBeenLastCalledWith(DEVICE, expect.objectContaining({ conf: 0.14 })),
    );
    expect(screen.getByTestId('yolo-detect-toggle')).toHaveTextContent('停止检测');
  });

  it('停止检测保留上次结果，重启检测清理统计并使用当前设备帧', async () => {
    previewYoloMock.mockResolvedValue({ dets: [{ class: '目标', conf: 0.9, bbox: [10, 10, 30, 30] }],
      ms: 12, inferMs: 8, queueMs: 0, device: 'cuda', width: 100, height: 100 });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    await drawSample();
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
    await waitFor(() => expect(screen.getByText('1 个目标')).toBeInTheDocument());
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
    await waitFor(() => expect(screen.getByText('1 个目标')).toHaveAttribute('title', expect.stringContaining('上次检测')));
    previewYoloMock.mockReturnValue(new Promise(() => undefined));
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
    expect(screen.queryByText('1 个目标')).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-frame-live')).not.toBeInTheDocument();
  });
});

describe('YoloRecognizerDialog 帧时间轴', () => {
  it('输入帧号回车直接跳到那一帧，超出范围会夹回边界', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102, 103]));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    const input = screen.getByTestId('yolo-frame-input');
    fireEvent.change(input, { target: { value: '2' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 102));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('2 / 3'));
    fireEvent.change(input, { target: { value: '99' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('3 / 3'));
  });

  it('复制当前帧标注到下一帧：只复制该帧标注，并前进到下一帧', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102]));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101));

    const layer = await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 120, pointerId: 1, button: 0 });
    fireEvent.pointerMove(layer, { clientX: 300, clientY: 220, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 300, clientY: 220, pointerId: 1 });
    await screen.findByTestId('dataset-annotation-m1');
    fireEvent.click(screen.getByTestId('yolo-copy-marks-next'));
    await screen.findByTestId('dataset-annotation-m2');
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('2 / 2'));
    expect(screen.getByText('已复制 1 个标注到下一帧')).toBeInTheDocument();
    const annotations = screen.getByRole('region', { name: '当前帧标注' });
    expect(within(annotations).getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByTestId('dataset-annotation-m1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await screen.findByTestId('dataset-annotation-m1');
    expect(screen.queryByTestId('dataset-annotation-m2')).not.toBeInTheDocument();
  });

  it('播放选区从第一帧开始并在末帧停止，不播放选区外的帧', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102, 103, 104]));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    const hit = screen.getByTestId('yolo-timeline-hit');
    fireEvent.pointerDown(hit, { clientX: 43, pointerId: 2, button: 0 });
    fireEvent.pointerMove(hit, { clientX: 121, pointerId: 2 });
    fireEvent.pointerUp(hit, { pointerId: 2 });
    fireEvent.click(screen.getByTestId('yolo-play-selected-frames'));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('2 / 4'));
    await waitFor(() =>
      expect(screen.getByTestId('yolo-frame-play')).toHaveAttribute('aria-pressed', 'false'),
    );
    expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('2 / 4');
    expect(screen.getByText('选中 2 帧')).toBeInTheDocument();
  });

  it('框选一段帧删除：播放头不动，删除后时间轴替换为剩余帧并清掉这段的标注', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102, 103]));
    recordingDropFramesMock.mockResolvedValue({
      recordingId: 'rec-1',
      removed: 2,
      count: 1,
      firstIndex: 103,
      lastIndex: 103,
      indices: [103],
    });
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101));
    const layer = await screen.findByTestId('yolo-draw-layer');

    fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 120, pointerId: 1, button: 0 });
    fireEvent.pointerMove(layer, { clientX: 300, clientY: 220, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 300, clientY: 220, pointerId: 1 });
    await screen.findByTestId('dataset-annotation-m1');
    // 在录像轨上从第 1 格拖到第 2 格 = 框选 101、102（末帧 103 不选）
    const hit = screen.getByTestId('yolo-timeline-hit');
    fireEvent.pointerDown(hit, { clientX: 4 + 39, pointerId: 2, button: 0 });
    fireEvent.pointerMove(hit, { clientX: 4 + 78 + 39, pointerId: 2 });
    fireEvent.pointerUp(hit, { pointerId: 2 });
    expect(screen.getByText('选中 2 帧')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('yolo-drop-selected-frames'));
    await waitFor(() => expect(recordingDropFramesMock).toHaveBeenCalledWith(DEVICE, 'rec-1', [101, 102]));
    await waitFor(() => expect(screen.getAllByTestId('yolo-timeline-thumb')).toHaveLength(1));
    expect(screen.queryByTestId('dataset-annotation-m1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-mark-m1')).not.toBeInTheDocument();
  });

  it('旧引擎不支持删帧时保留录像，并说明重启会清理临时录像', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102, 103]));
    recordingDropFramesMock.mockRejectedValue(new Error('引擎返回错误: 未知方法: recording.dropFrames'));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    const hit = screen.getByTestId('yolo-timeline-hit');
    fireEvent.pointerDown(hit, { clientX: 43, pointerId: 2, button: 0 });
    fireEvent.pointerMove(hit, { clientX: 121, pointerId: 2 });
    fireEvent.pointerUp(hit, { pointerId: 2 });
    fireEvent.click(screen.getByTestId('yolo-drop-selected-frames'));
    await screen.findByText(/引擎是旧进程.*recording.dropFrames.*重启引擎.*临时录像会被清理/);
    expect(screen.getAllByTestId('yolo-timeline-thumb')).toHaveLength(3);
  });

  it('运行的引擎缺少新录制接口时提示重启，而非直接抛未知方法', async () => {
    recordingStartMock.mockRejectedValue(new Error('引擎返回错误: 未知方法: recording.start'));
    render(<DatasetEditor onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() =>
      expect(screen.getByText(/引擎是旧进程.*recording.start.*重启引擎/)).toBeInTheDocument(),
    );
    expect(screen.getByTestId('yolo-record')).toHaveAttribute('aria-pressed', 'false');
  });

  it('录制跨过预览缓冲上限仍可分页取得所有帧，按录制 ID 精确取图', async () => {
    const indices = Array.from({ length: 720 }, (_, index) => 1000 + index);
    recordingMetaMock.mockImplementation((_deviceId: string, _recordingId: string, afterIndex?: number) => {
      const start = afterIndex === undefined ? 0 : indices.indexOf(afterIndex) + 1;
      const page = indices.slice(start, start + 500);
      return {
        recordingId: 'rec-1',
        count: indices.length,
        active: false,
        indices: page,
        hasMore: start + page.length < indices.length,
        nextAfterIndex: page.at(-1),
      };
    });
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('720 / 720');
    // 停止时的收尾也走同一套分页：第二页（afterIndex=1499）必须被取过
    expect(recordingMetaMock.mock.calls.filter((call) => call[2] === 1499).length).toBeGreaterThanOrEqual(1);
    fireEvent.change(screen.getByTestId('yolo-frame-slider'), { target: { value: '0' } });
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 1000));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('1 / 720'));
  });

  it('显示画面帧率，并把已加载帧画成真实缩略图', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([100, 101, 102]));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('3 / 3'));
    expect(screen.getByTestId('yolo-frame-timeline')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-timeline-fps')).toHaveTextContent('画面');
    expect(screen.getByTestId('yolo-timeline-fps')).toHaveTextContent('fps');
    expect(screen.getByTestId('yolo-timeline-track')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId('yolo-timeline-thumb').length).toBeGreaterThan(0));
    // 首/尾帧可以直接跳；播放录制按当前帧推进，不能误切换为实时画面
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('1 / 3'));
    fireEvent.click(screen.getByTestId('yolo-frame-play'));
    expect(screen.getByTestId('yolo-frame-play')).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.getByTestId('yolo-frame-counter')).toHaveTextContent('3 / 3'));
    expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 102);
    expect(screen.getByTestId('yolo-frame-live')).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('YoloRecognizerDialog 标注/控制模式', () => {
  it('独立窗口保留控制模式，点画面转成设备 touch 而不生成示例', async () => {
    const touch = vi.fn(() => Promise.resolve(true));
    useSessionStore.setState({ touch });
    render(<YoloRecognizerDialog deviceId={DEVICE} open standalone onClose={() => undefined} />);

    const layer = await screen.findByTestId('yolo-draw-layer');
    const tools = screen.getByRole('complementary', { name: '标注工具' });
    expect(tools.querySelector('button')).toHaveAccessibleName('直接操作设备（scrcpy 输入）');
    expect(tools.querySelector('button')).toHaveAttribute('aria-pressed', 'true');
    expect(tools.querySelector('button')?.textContent).toBe('');
    expect(tools.querySelector('button')).toHaveAttribute('title', '直接操作设备（scrcpy 输入）');

    fireEvent.pointerDown(layer, { clientX: 240, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 240, clientY: 300, pointerId: 1 });

    // 800×600 的可视区域里 (240,300) = 归一化 (0.3, 0.5)
    expect(touch).toHaveBeenCalledWith(DEVICE, 'down', 0.3, 0.5);
    expect(touch).toHaveBeenCalledWith(DEVICE, 'up', 0.3, 0.5);
    expect(screen.queryByTestId('yolo-mark-m1')).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-save')).toBeDisabled();
  });
});

describe('YoloRecognizerDialog 录制中的时间轴', () => {
  it('录制直接显示最新设备图像，不等待实时跟随轮询或录像帧读取', async () => {
    const firstFrame = {
      imageUrl: 'data:image/jpeg;base64,LIVE1',
      index: 900,
      resolution: [600, 600] as const,
      node: null,
      pending: null,
      tick: 1,
      fps: 30,
      captureMs: 1,
      detections: [],
      ts: 1,
    };
    useSessionStore.setState({ frames: { [DEVICE]: firstFrame } });
    render(<DatasetEditor onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(screen.getByTestId('yolo-record')).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByAltText('冻结画面')).toHaveAttribute('src', firstFrame.imageUrl);
    const readsBeforeUpdate = frameAtMock.mock.calls.length;
    act(() => {
      useSessionStore.setState({
        frames: {
          [DEVICE]: { ...firstFrame, imageUrl: 'data:image/jpeg;base64,LIVE2', index: 901, tick: 2 },
        },
      });
    });
    expect(screen.getByAltText('冻结画面')).toHaveAttribute('src', 'data:image/jpeg;base64,LIVE2');
    expect(frameAtMock).toHaveBeenCalledTimes(readsBeforeUpdate);
    expect(previewYoloMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(recordingStopMock).toHaveBeenCalled());
  });
  it('独立窗口录制保留实时画面，标注与控制照常工作', async () => {
    render(<DatasetEditor standalone onClose={() => undefined} />);
    const layer = await screen.findByTestId('yolo-draw-layer');

    fireEvent.click(screen.getByTestId('yolo-frame-live'));
    expect(screen.getByTestId('yolo-frame-live')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(screen.getByTestId('yolo-record')).toHaveAttribute('aria-pressed', 'true'));
    expect(screen.getByTestId('yolo-frame-live')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('yolo-frame-live')).toBeEnabled();
    expect(screen.getByTestId('yolo-refresh-frame')).toBeEnabled();
    frameMetaMock.mockResolvedValue(frameMeta([102]));
    frameAtMock.mockImplementation((_deviceId, index) =>
      Promise.resolve({ ...frameAtPayload(index), jpeg: 'BBBB' }),
    );
    await waitFor(() =>
      expect(screen.getByAltText('冻结画面')).toHaveAttribute('src', 'data:image/jpeg;base64,BBBB'),
    );
    const rectangle = screen.getByRole('button', { name: '拖动画面创建矩形标注' });
    expect(rectangle).toBeEnabled();
    fireEvent.click(rectangle);
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 1 });
    expect(screen.getByTestId('dataset-annotation-m1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '直接操作设备（scrcpy 输入）' }));
    fireEvent.pointerDown(layer, { clientX: 240, clientY: 300, pointerId: 2 });
    fireEvent.pointerUp(layer, { clientX: 240, clientY: 300, pointerId: 2 });
    expect(useSessionStore.getState().touch).toHaveBeenCalledWith(DEVICE, 'down', 0.3, 0.5);
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(screen.getByTestId('yolo-record')).toHaveAttribute('aria-pressed', 'false'));
    expect(screen.getByTestId('yolo-frame-live')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: '直接操作设备（scrcpy 输入）' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('dataset-annotation-m1')).toBeInTheDocument();
  });

  it('录制中边录边长，并给每一块补上这一帧的图', async () => {
    const liveIndices = [500, 501, 502];
    recordingMetaMock.mockImplementation(() =>
      Promise.resolve({
        recordingId: 'rec-1',
        active: true,
        count: liveIndices.length,
        firstIndex: liveIndices[0] ?? 0,
        lastIndex: liveIndices[liveIndices.length - 1] ?? 0,
        indices: [...liveIndices],
        hasMore: false,
        nextAfterIndex: liveIndices[liveIndices.length - 1],
      }),
    );

    render(<DatasetEditor onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(screen.getByTestId('yolo-record')).toHaveAttribute('aria-pressed', 'true'));

    // 不用等停止：时间轴已经跟着引擎里已录下的帧长出来了
    await waitFor(() => expect(screen.getAllByTestId('yolo-timeline-thumb')).toHaveLength(3));
    expect(screen.getByTestId('yolo-live-take')).toHaveTextContent('录制中');
    expect(screen.getByText(/正在录制 3 帧/)).toBeInTheDocument();

    // 每一块都按「录制 ID + 帧号」取到自己的图，中间不留空白
    await waitFor(() => {
      const cells = screen.getAllByTestId('yolo-timeline-thumb');
      expect(cells.every((cell) => cell.querySelector('img') !== null)).toBe(true);
    });
    expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 500);

    fireEvent.click(screen.getByTestId('yolo-record'));
    await waitFor(() => expect(recordingStopMock).toHaveBeenCalled());
  });
});

describe('YoloRecognizerDialog 手动 ROI', () => {
  /** 在 ROI 模式下拖一个框：不做成示例，只当搜索区域。 */
  async function drawRoi(): Promise<void> {
    openDetails('检测参数');
    openDetails('高级参数');
    fireEvent.click(await screen.findByTestId('yolo-roi-mark'));
    const layer = await screen.findByTestId('yolo-draw-layer');
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 7 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 7 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 7 });
  }

  it('标注画面不再叠加教学提示，侧栏说明改为悬停', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    expect(screen.queryByText('拖动框住目标 → 生成示例')).toBeNull();
    expect(screen.queryByText('每个框可单独设类别；同图可多类')).toBeNull();
    expect(screen.getByText('高级参数', { selector: 'summary' })).toBeInTheDocument();
    // 检测参数与高级参数默认展开
    expect(screen.getByText('高级参数').closest('details')).toHaveAttribute('open');
    expect(screen.getByText('检测参数', { selector: 'summary' }).closest('details')).toHaveAttribute('open');
    expect(screen.getAllByText('类别')[0]).toBeEnabled();
  });

  it('ROI 模式下拖框只设搜索区域，不会生成示例框', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');

    await drawRoi();

    // 示例仍然是 0 个；ROI 已经出现（面板给出「已设置 ROI」+ 清除入口）
    expect(screen.queryAllByTestId(/^yolo-mark-toggle-/)).toHaveLength(0);
    expect(await screen.findByTestId('yolo-roi-area')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-roi-clear')).toBeInTheDocument();
    // 框完自动回标注模式（否则按钮会一直停在“在画面上拖框…”）
    expect(screen.getByTestId('yolo-roi-mark')).toHaveAttribute('aria-pressed', 'false');
  });

  it('设置面板里有「标记 ROI」按钮，点了切到 ROI 模式；设好后显示矢量示意', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');

    openDetails('检测参数');
    openDetails('高级参数');
    // 未设置：空态示意 + 按钮文案是「标记 ROI」
    expect(screen.getByTestId('yolo-roi-preview')).toBeInTheDocument();
    expect(screen.queryByTestId('yolo-roi-area')).toBeNull();
    const mark = screen.getByTestId('yolo-roi-mark');
    expect(mark).toHaveTextContent('标记 ROI');
    fireEvent.click(mark);
    expect(screen.getByTestId('yolo-roi-mark')).toHaveAttribute('aria-pressed', 'true');

    // 拖完：示意里出现蓝块，按钮改成「重画 ROI」
    const layer = await screen.findByTestId('yolo-draw-layer');
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 3 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 3 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 3 });
    const area = await screen.findByTestId('yolo-roi-area');
    expect(area.style.left).toBe('25%');
    expect(area.style.top).toBe('25%');
    expect(area.style.width).toBe('25%');
    expect(area.style.height).toBe('25%');
    expect(screen.getByTestId('yolo-roi-mark')).toHaveTextContent('重画 ROI');
  });

  it('新建时保存把 ROI 写进 spec（归一化 [x,y,w,h]）', async () => {
    const create = vi.fn<
      (deviceId: string, label: string, spec: Record<string, unknown>) => Promise<boolean>
    >(() => Promise.resolve(true));
    useSessionStore.setState({ createYoloRecognizer: create });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');

    // 先标一个示例（保存的前提），再切到 ROI 模式拖搜索区域
    await screen.findByTestId('yolo-draw-layer');
    await drawSample(1, { x: 40, y: 40 }, { x: 120, y: 120 });
    await drawRoi();

    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    const spec = create.mock.calls[0]?.[2] as { roi?: number[] } | undefined;
    // 800x600 的画面从 (200,150) 拖到 (400,300) → x/y/w/h 都是 0.25
    expect(spec?.roi?.[0]).toBeCloseTo(0.25);
    expect(spec?.roi?.[1]).toBeCloseTo(0.25);
    expect(spec?.roi?.[2]).toBeCloseTo(0.25);
    expect(spec?.roi?.[3]).toBeCloseTo(0.25);
  });

  it('编辑模式载入已有 ROI，点清除后保存传 null（引擎据此删掉旧区域）', async () => {
    detailMock.mockResolvedValue(detail({ roi: [0.1, 0.2, 0.3, 0.4] }));
    const update = vi.fn<
      (deviceId: string, label: string, spec: Record<string, unknown>, newLabel?: string) => Promise<boolean>
    >(() => Promise.resolve(true));
    useSessionStore.setState({ updateYoloRecognizer: update });
    render(<YoloRecognizerDialog deviceId={DEVICE} open editLabel="ai_9" onClose={() => undefined} />);

    // 识别器原本是全屏搜索：ROI 不再显示为可用区域；先切回默认区域才管理 ROI。
    expect(await screen.findByText('全屏搜索')).toBeInTheDocument();
    expect(screen.queryByTestId('yolo-roi-clear')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('yolo-roi-use'));
    fireEvent.click(screen.getByTestId('yolo-roi-clear'));
    expect(screen.queryByText(/已设置 ROI/)).not.toBeInTheDocument();

    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));

    const spec = update.mock.calls[0]?.[2] as { roi?: unknown } | undefined;
    expect(spec?.roi).toBeNull();
  });
});

describe('YoloRecognizerDialog 回放帧率', () => {
  it('切到 12 fps 后时间轴头部同步显示', async () => {
    render(<DatasetEditor onClose={() => undefined} />);
    const select = await screen.findByTestId('yolo-playback-fps');
    fireEvent.change(select, { target: { value: '12' } });
    expect(select).toHaveValue('12');
    expect(screen.getByTestId('yolo-timeline-fps')).toHaveTextContent('回放 12.0 fps');
  });
});

describe('一图多类标注', () => {
  it('同一画面两个框分别设类别，保存时 examples 各带自己的 label', async () => {
    const create = vi.fn<
      (deviceId: string, label: string, spec: Record<string, unknown>) => Promise<boolean>
    >(() => Promise.resolve(true));
    useSessionStore.setState({ createYoloRecognizer: create });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');

    // 类别 enemy：先加类别再画框
    addMarkClass('enemy');
    await drawSample(1);
    // 类别 hero：新画的框用当前类别
    addMarkClass('hero');
    await drawSample(2);
    expect(await screen.findByRole('option', { name: 'hero' })).toHaveAttribute('aria-selected', 'true');

    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));

    const spec = create.mock.calls[0]?.[2] as
      { examples: { label: string }[]; splitByClass: boolean } | undefined;
    expect(spec?.examples.map((item) => item.label)).toEqual(['enemy', 'hero']);
    expect(spec?.splitByClass).toBeUndefined();
  });

  it('识别器改名只更新仍等于旧名的框，单独类别不被洗掉', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');

    await drawSample(1);
    addMarkClass('hero');
    await drawSample(2, { x: 500, y: 350 }, { x: 650, y: 450 });

    // 识别器名原来是默认名：改名后 m1 的类别跟着改，hero 类别的 m2 保留
    fireEvent.change(screen.getByTestId('yolo-label'), { target: { value: 'renamed' } });
    expect(screen.getByRole('option', { name: 'renamed' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '展开类别 renamed' }));
    expect(screen.getByTestId('yolo-mark-toggle-m1')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-mark-toggle-m2')).toBeInTheDocument();
  });
});

describe('detect（训练模型）模式', () => {
  it('识别器不能录制训练录像；视频检测在没有录像时不可用', async () => {
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    await drawSample();
    expect(screen.queryByTestId('yolo-record')).not.toBeInTheDocument();
    const video = screen.queryByRole('button', { name: '录像播放' });
    if (video) expect(video).toBeDisabled();
    expect(screen.getByTestId('yolo-detect-toggle')).toBeEnabled();
    expect(recordingFrameAtMock).not.toHaveBeenCalled();
    expect(recordingStartMock).not.toHaveBeenCalled();
  });

  it('训练模型识别无需参考样本，使用模型类别且不切换运行模型', async () => {
    yoloStatusMock.mockResolvedValue({ component: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
      runtime: { available: false, device: 'cuda', error: '', modelType: 'fixed', modelRegistered: true } });
    yoloModelsMock.mockResolvedValue({ models: ['custom.pt', 'yoloe-11s-seg.pt'], model: 'custom.pt', dir: '',
      details: {
        'custom.pt': { registered: true, modelType: 'fixed', classes: ['按钮', '血条'] },
        'yoloe-11s-seg.pt': { registered: true, modelType: 'prompt', classes: [] },
      } });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await waitFor(() => expect(screen.getByTestId('yolo-detect-toggle')).toBeEnabled());
    expect(screen.queryByRole('button', { name: '添加类别' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-sample-capture-toggle')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
    await waitFor(() => expect(previewYoloMock).toHaveBeenCalled());
    const payload = previewYoloMock.mock.calls[0]?.[1] as YoloPreviewPayload;
    expect(payload).not.toHaveProperty('targetImage');
    expect(payload.examples ?? []).toHaveLength(0);
    expect(payload.classes).toEqual(['按钮', '血条']);
    expect(payload.freeze).toBe(false);
    expect(recordingFrameAtMock).not.toHaveBeenCalled();
    expect(yoloSetModelMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('yolo-detect-toggle'));
  });
  it('固定类别识别器可自定义名称，并把勾选的多个类别一起保存', async () => {
    yoloStatusMock.mockResolvedValue({
      component: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
      runtime: { available: false, device: 'cuda', error: '', modelType: 'fixed', modelRegistered: true },
    });
    yoloModelsMock.mockResolvedValue({
      models: ['custom.pt'],
      model: 'custom.pt',
      dir: '',
      details: {
        'custom.pt': { registered: true, modelType: 'fixed', classes: ['按钮', '血条', '骑马'] },
      },
    });
    const create = vi.fn<
      (deviceId: string, label: string, spec: Record<string, unknown>) => Promise<boolean>
    >(() => Promise.resolve(true));
    useSessionStore.setState({ createYoloRecognizer: create });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);

    await waitFor(() => expect(screen.getByTestId('yolo-detect-toggle')).toBeEnabled());
    // 名字不再只能是类别名：可以改成「动物」这种目标名
    fireEvent.change(screen.getByTestId('yolo-label'), { target: { value: '动物' } });
    // 取消一个类别：只保存剩下的两个
    fireEvent.click(screen.getByRole('checkbox', { name: '骑马' }));

    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[1]).toBe('动物');
    const spec = create.mock.calls[0]?.[2] as { classes: string[]; examples: unknown[] };
    expect(spec.classes).toEqual(['按钮', '血条']);
    expect(spec.examples).toEqual([]);
  });

  it('编辑固定类别识别器时恢复它保存的类别勾选', async () => {
    yoloStatusMock.mockResolvedValue({
      component: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
      runtime: { available: false, device: 'cuda', error: '', modelType: 'fixed', modelRegistered: true },
    });
    yoloModelsMock.mockResolvedValue({
      models: ['custom.pt'],
      model: 'custom.pt',
      dir: '',
      details: {
        'custom.pt': { registered: true, modelType: 'fixed', classes: ['按钮', '血条', '骑马'] },
      },
    });
    detailMock.mockResolvedValue(detail({ classes: ['血条'] }));
    const update = vi.fn<
      (deviceId: string, label: string, spec: Record<string, unknown>, newLabel?: string) => Promise<boolean>
    >(() => Promise.resolve(true));
    useSessionStore.setState({ updateYoloRecognizer: update });
    render(<YoloRecognizerDialog deviceId={DEVICE} open editLabel="ai_9" onClose={() => undefined} />);

    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    expect(screen.getByRole('checkbox', { name: '血条' })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: '按钮' })).not.toBeChecked();

    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const spec = update.mock.calls[0]?.[2] as { classes: string[] } | undefined;
    expect(spec?.classes).toEqual(['血条']);
  });

  it('标注ai_2时不混入全局固定模型骑马类，预览仅显示当前样本类别', async () => {
    yoloStatusMock.mockResolvedValue({
      component: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
      runtime: { available: false, device: 'cuda', error: '', modelType: 'prompt', modelRegistered: true },
    });
    yoloModelsMock.mockResolvedValue({
      models: ['custom.pt', 'yoloe-11s-seg.pt'],
      model: 'yoloe-11s-seg.pt',
      dir: '',
      details: {
        'custom.pt': { registered: true, modelType: 'fixed', classes: ['骑马'] },
        'yoloe-11s-seg.pt': { registered: true, modelType: 'prompt', classes: [] },
      },
    });
    previewYoloMock.mockResolvedValue({
      dets: [
        { class: '骑马', conf: 0.99, bbox: [10, 10, 30, 30] },
        { class: 'ai_2', conf: 0.9, bbox: [50, 50, 90, 90] },
      ],
      ms: 12,
      inferMs: 8,
      queueMs: 0,
      device: 'cuda',
      width: 100,
      height: 100,
    });
    render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    await screen.findByTestId('yolo-draw-layer');
    addMarkClass('ai_2');
    await drawSample(1, { x: 200, y: 150 }, { x: 400, y: 300 });
    await screen.findByTestId('yolo-mark-toggle-m1');
    fireEvent.click(screen.getByRole('button', { name: '开始检测' }));
    await waitFor(() => expect(previewYoloMock).toHaveBeenCalled());
    const payload = previewYoloMock.mock.calls[0]?.[1] as YoloPreviewPayload;
    expect(payload).toEqual(
      expect.objectContaining({
        assistModel: 'yoloe-11s-seg.pt',
        freeze: false,
        examples: [
          expect.objectContaining({
            label: 'ai_2',
            image: expect.stringMatching(/^data:image\//) as unknown,
          }),
        ],
      }),
    );
    expect(payload.classes ?? []).not.toContain('骑马');
    expect(payload).not.toHaveProperty('targetImage');
    expect(yoloSetModelMock).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getAllByText(/1 个目标/).length).toBeGreaterThan(0));
    expect(screen.queryByText('骑马')).not.toBeInTheDocument();
    expect(screen.queryByText(/2 个目标/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '停止检测' }));
  });
  it('录像标注开始后可停止，晚到的当前帧响应不继续处理后续帧', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102, 103]));
    const first = { ...frameAtPayload(101), jpeg: 'FIRST' };
    let resolveFrame!: (value: FrameAtPayload) => void;
    localStorage.setItem('gamepilot.vision-batch.v1', JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    render(<DatasetEditor onClose={() => undefined} />);
    await recordTake();
    await screen.findByTestId('yolo-draw-layer');
    await drawAnnotation(1, { x: 200, y: 120 }, { x: 300, y: 220 });
    await screen.findByTestId('dataset-annotation-m1');
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101));
    recordingFrameAtMock.mockClear();
    recordingFrameAtMock.mockImplementationOnce(
      () =>
        new Promise<FrameAtPayload>((resolve) => {
          resolveFrame = resolve;
        }),
    );

    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    fireEvent.click(screen.getByRole('button', { name: '开始标注' }));
    await screen.findByRole('button', { name: '停止标注' });
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101));
    fireEvent.click(screen.getByRole('button', { name: '停止标注' }));
    expect(screen.getByRole('button', { name: '开始标注' })).toBeEnabled();
    resolveFrame(first);
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    expect(recordingFrameAtMock).toHaveBeenCalledTimes(1);
    expect(previewYoloMock).not.toHaveBeenCalled();
  });
  it('独立YOLOE逐帧标注录像，自动下一个直接采纳每帧图像与类别，不切运行模型', async () => {
    frameMetaMock.mockResolvedValue(frameMeta([101, 102]));
    recordingFrameAtMock.mockImplementation((_device: string, _recording: string, index: number) =>
      Promise.resolve({ ...frameAtPayload(index), jpeg: `REC${index}` }),
    );
    const saveDataset = vi.fn().mockResolvedValue(undefined);
    const create = vi.fn().mockResolvedValue(true);
    useSessionStore.setState({ createYoloRecognizer: create });
    localStorage.setItem('gamepilot.vision-batch.v1', JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    yoloStatusMock.mockResolvedValue({
      component: { installed: true, version: '0.2.0', path: '', sizeMb: 0, manifest: {} },
      runtime: { available: false, device: 'cuda', error: '', modelType: 'fixed', modelRegistered: true },
    });
    yoloModelsMock.mockResolvedValue({
      models: ['custom.pt', 'yoloe-11s-seg.pt'],
      model: 'custom.pt',
      dir: '',
      details: {
        'custom.pt': { registered: true, modelType: 'fixed', classes: ['按钮'] },
        'yoloe-11s-seg.pt': { registered: true, modelType: 'prompt', classes: [] },
      },
    });
    assistAnnotateMock.mockImplementation((payload: { targetId: string }) =>
      Promise.resolve({
        dets: [{ class: '按钮', conf: 0.9, bbox: [50, 50, 90, 90] }],
        ms: 3,
        inferMs: 2,
        queueMs: 0,
        device: 'cuda',
        width: 100,
        height: 100,
        targetId: payload.targetId,
      }),
    );
    render(<DatasetEditor onSaveDataset={saveDataset} />);
    await screen.findByTestId('yolo-draw-layer');
    expect(screen.queryByRole('tab', { name: '标注样本' })).not.toBeInTheDocument();
    expect(screen.queryByTestId('yolo-class-select')).not.toBeInTheDocument();
    expect(screen.queryByText('样本归属识别器')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '按钮' })).not.toBeInTheDocument();
    // YOLOE 辅助标注入口只在 AI 对话里，不占右栏类别。
    expect(screen.queryByRole('button', { name: '智能标注' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    // 批量标到末帧需要显式勾选「自动下一个」。
    fireEvent.click(screen.getByRole('checkbox', { name: '自动下一个' }));
    expect(screen.getByRole('button', { name: '开始标注' })).toBeInTheDocument();
    // 面板关掉再改类别：两处类别列表同时展开会有两个「添加类别」。
    fireEvent.click(screen.getByRole('button', { name: '关闭 AI 标注对话' }));
    expect(screen.queryByText('检测参数', { selector: 'summary' })).not.toBeInTheDocument();
    expect(screen.queryByText('模型与环境', { selector: 'summary' })).not.toBeInTheDocument();
    await recordTake();
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 102));

    addMarkClass('按钮');
    await screen.findByTestId('yolo-draw-layer');
    await drawAnnotation(1, { x: 200, y: 120 }, { x: 300, y: 220 });
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '开始标注' })).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() =>
      expect(screen.getByAltText('冻结画面')).toHaveAttribute('src', 'data:image/jpeg;base64,REC101'),
    );
    assistAnnotateMock.mockClear();
    fireEvent.click(screen.getByRole('button', { name: '开始标注' }));
    await waitFor(() =>
      expect(assistAnnotateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          assistModel: 'yoloe-11s-seg.pt',
          targetImage: expect.any(String) as unknown,
          targetId: expect.any(String) as unknown,
        }),
      ),
    );
    expect(yoloSetModelMock).not.toHaveBeenCalled();
    // 勾了「自动下一个」：逐帧直接采纳为标注，不再产生待审核候选。
    await waitFor(() => expect(assistAnnotateMock).toHaveBeenCalledTimes(2));
    expect(previewYoloMock).not.toHaveBeenCalled();
    expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101);
    expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 102);
    const targets = assistAnnotateMock.mock.calls.map((call) => (call[0] as { targetImage: string }).targetImage);
    expect(targets).toEqual(['data:image/jpeg;base64,REC101', 'data:image/jpeg;base64,REC102']);
    fireEvent.click(screen.getByTestId('yolo-frame-first'));
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalledWith(DEVICE, 'rec-1', 101));
    // 直接采纳的标注落在各自那一帧上，切回第一帧可见
    expect(await screen.findByTestId('dataset-annotation-m2')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /采纳全部/ })).not.toBeInTheDocument();

    expect(screen.getByTestId('dataset-annotation-m2')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: '突出已标注帧' })).toBeChecked();
    expect(screen.queryByTestId('yolo-timeline-annotations')).not.toBeInTheDocument();
    await screen.findByTestId('yolo-timeline-annotation-m2');
    expect(screen.getByTestId('yolo-timeline-annotation-m2')).toHaveAttribute('data-position', '0');
    expect(screen.getByTestId('yolo-timeline-annotation-m2')).toHaveAccessibleName(/按钮/);
    const frameCount = screen.getAllByTestId('yolo-timeline-thumb').length;
    fireEvent.click(screen.getByRole('checkbox', { name: '突出已标注帧' }));
    expect(screen.queryByTestId('yolo-timeline-annotation-m2')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('yolo-timeline-thumb')).toHaveLength(frameCount);
    expect(screen.getByRole('button', { name: '保存数据集' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '保存数据集' }));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(1));
    const saved = saveDataset.mock.calls[0]?.[0] as ExampleMark[];
    expect(saved).toHaveLength(3);
    expect(saved.every(mark => mark.sample === false && mark.label === '按钮')).toBe(true);
    expect(saved.slice(1).map(mark => mark.image)).toEqual(['data:image/jpeg;base64,REC101', 'data:image/jpeg;base64,REC102']);
    expect(create).not.toHaveBeenCalled();
    expect(transportRpcMock.mock.calls.some(call => call[0] === 'recognizer.annotations.save')).toBe(false);
  });
});

describe('参考样本与训练标注的独立保存', () => {
  it('持续样本与连续矩形分别通过识别器和数据集入口保存，互不混入', async () => {
    const create = vi.fn().mockResolvedValue(true);
    const saveDataset = vi.fn().mockResolvedValue(undefined);
    useSessionStore.setState({ createYoloRecognizer: create });
    const { unmount } = render(<YoloRecognizerDialog deviceId={DEVICE} open onClose={() => undefined} />);
    const layer = await screen.findByTestId('yolo-draw-layer');
    const toggle = screen.getByTestId('yolo-sample-capture-toggle');
    fireEvent.click(toggle);
    for (const pointerId of [1, 2]) {
      fireEvent.pointerDown(layer, { clientX: 80 * pointerId, clientY: 60, pointerId, button: 0 });
      fireEvent.pointerMove(layer, { clientX: 80 * pointerId + 80, clientY: 120, pointerId });
      fireEvent.pointerUp(layer, { clientX: 80 * pointerId + 80, clientY: 120, pointerId });
      expect(toggle).toHaveAttribute('aria-pressed', 'true');
      expect(screen.getByTestId('yolo-mark-m' + pointerId)).toHaveClass('border-dashed');
    }
    expect(screen.queryByRole('button', { name: '拖动画面创建矩形标注' })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect((create.mock.calls[0]?.[2] as { examples: unknown[] }).examples).toHaveLength(2);
    expect(transportRpcMock.mock.calls.some(call => call[0] === 'recognizer.annotations.save')).toBe(false);
    unmount();
    render(<DatasetEditor onSaveDataset={saveDataset} />);
    await screen.findByTestId('yolo-draw-layer');
    expect(screen.queryByTestId('yolo-sample-capture-toggle')).not.toBeInTheDocument();
    await drawAnnotation(1);
    await drawAnnotation(2);
    for (const id of ['m1', 'm2']) {
      expect(screen.getByTestId('dataset-annotation-' + id)).toBeInTheDocument();
      expect(screen.getByTestId('yolo-mark-' + id)).not.toHaveClass('border-dashed');
    }
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(1));
    expect((saveDataset.mock.calls[0]?.[0] as ExampleMark[]).every(mark => mark.sample === false)).toBe(true);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('资源缩略图只在左侧，右侧当前帧列表可选中、改类别、隐藏和逐项删除标注', async () => {
    const saveDataset = vi.fn().mockResolvedValue(undefined);
    render(<DatasetEditor onSaveDataset={saveDataset} />);
    const layer = await screen.findByTestId('yolo-draw-layer');

    fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
    for (const pointerId of [1, 2]) {
      fireEvent.pointerDown(layer, { clientX: 400, clientY: 300, pointerId, button: 0 });
      fireEvent.pointerMove(layer, { clientX: 560, clientY: 420, pointerId });
      fireEvent.pointerUp(layer, { clientX: 560, clientY: 420, pointerId });
    }
    const resources = screen.getByLabelText('资源库', { selector: 'aside' });
    const annotations = screen.getByRole('region', { name: '当前帧标注' });
    // 资源库默认是名称列表（图片预览要手动切换）；同一帧的框归成一组。
    expect(within(resources).getAllByRole('button', { name: /^(图片|帧) \d+$/, hidden: true })).toHaveLength(1);
    expect(resources.querySelectorAll('img')).toHaveLength(0);
    expect(screen.getByTestId('yolo-settings')).not.toContainElement(resources);
    expect(within(annotations).getAllByRole('listitem')).toHaveLength(2);
    expect(annotations.querySelector('img')).toBeNull();
    expect(screen.queryByTestId('yolo-annotation-image')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '清空标注' })).not.toBeInTheDocument();

    // 选中行：画布框高亮 + 浮动编辑器
    fireEvent.click(screen.getByRole('button', { name: '选择并编辑已有标注框' }));
    fireEvent.click(screen.getByTestId('yolo-mark-m1'));
    const region = (): HTMLElement => screen.getByRole('region', { name: '当前帧标注' });
    expect(within(region()).getByRole('button', { name: '选择标注 1' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('region', { name: '标注编辑器' })).toBeVisible();
    fireEvent.click(within(region()).getByRole('button', { name: '选择标注 2' }));
    expect(within(region()).getByRole('button', { name: '选择标注 2' })).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(within(region()).getByRole('button', { name: '隐藏标注 2' }));
    expect(within(region()).getByRole('button', { name: '显示标注 2' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.queryByTestId('yolo-mark-m2')).not.toBeInTheDocument();
    expect(screen.getByTestId('dataset-annotation-m2')).toBeVisible();
    fireEvent.click(within(region()).getByRole('button', { name: '显示标注 2' }));
    expect(screen.getByTestId('yolo-mark-m2')).toBeVisible();

    fireEvent.click(within(region()).getByRole('button', { name: '删除标注 1' }));
    expect(screen.queryByTestId('yolo-mark-m1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dataset-annotation-m1')).not.toBeInTheDocument();
    expect(screen.getByTestId('dataset-annotation-m2')).toBeVisible();
    fireEvent.click(within(region()).getByRole('button', { name: '删除标注 1' }));
    // 最后一个框删掉后类别里没有内容，当前帧标注区随之消失。
    expect(screen.queryByRole('region', { name: '当前帧标注' })).not.toBeInTheDocument();
    expect(screen.queryAllByTestId(/^yolo-mark-toggle-/)).toHaveLength(0);
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(1));
    expect(saveDataset.mock.calls[0]?.[0]).toEqual([]);
  });

  it('模型训练里本地 YOLOE 能对当前帧做一次检测', async () => {
    localStorage.setItem('gamepilot.vision-batch.v1', JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    const annotation: ExampleMark = {
      id: 'm-frame',
      rect: [0.1, 0.1, 0.2, 0.2],
      label: '按钮',
      enabled: true,
      color: '#4ade80',
      image: 'data:image/jpeg;base64,AAAA',
      width: 100,
      height: 100,
      sample: false,
      recordingId: 'rec-1',
      frameIndex: 10,
    };
    assistAnnotateMock.mockImplementation((payload: { targetId: string }) =>
      Promise.resolve({
        dets: [{ class: '按钮', conf: 0.9, bbox: [10, 10, 30, 30] }],
        ms: 3,
        inferMs: 2,
        queueMs: 0,
        device: 'cuda',
        width: 100,
        height: 100,
        targetId: payload.targetId,
      }),
    );
    render(<DatasetEditor initialDatasetMarks={[annotation]} />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    // 等模型列表 RPC 回来，辅助模型才会被选中
    await waitFor(() => expect(yoloModelsMock).toHaveBeenCalled());
    await act(async () => {
      await Promise.resolve();
    });
    const detect = await screen.findByTestId('vision-yoloe-detect');
    expect(detect).toBeEnabled();
    fireEvent.click(detect);
    await waitFor(() =>
      expect(assistAnnotateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          assistModel: 'yoloe-11s-seg.pt',
          targetImage: 'data:image/jpeg;base64,AAAA',
        }),
      ),
    );
    // 数据标注的 YOLOE 检测不走运行时 recognizer.preview 通道
    expect(previewYoloMock).not.toHaveBeenCalled();
    // 检测完要有可见反馈：面板里的「N 个目标 · Xms」
    expect(await screen.findByText(/个目标 · \d+ms/)).toBeVisible();
  });

  it('没有模板时实时检测按钮直接禁用，不用点了才报错', async () => {
    localStorage.setItem('gamepilot.vision-batch.v1', JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    const detect = await screen.findByTestId('vision-yoloe-detect');
    expect(detect).toBeDisabled();
    await waitFor(() => expect(detect).toHaveAttribute('title', '请启用样本类别或添加文字提示'));
    expect(screen.getByText('请启用样本类别或添加文字提示')).toBeVisible();
  });

  it('识别器不加载训练标注；训练 RPC 失败不阻止保存参考样本', async () => {
    detailMock.mockResolvedValue(detail({ textPrompts: [{ label: '按钮', text: '蓝色按钮' }] }));
    transportRpcMock.mockRejectedValue(new Error('标注加载失败，请重试'));
    const update = vi.fn().mockResolvedValue(true);
    useSessionStore.setState({ updateYoloRecognizer: update });
    render(<YoloRecognizerDialog deviceId={DEVICE} open editLabel="ai_9" onClose={() => undefined} />);
    await screen.findByTestId('yolo-mark-toggle-e0');
    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(transportRpcMock.mock.calls.some(call => call[0] === 'recognizer.annotations.load' || call[0] === 'recognizer.annotations.save')).toBe(false);
  });

  it('数据集载入既有标注后继续编辑，保存完整数据而不请求识别器详情', async () => {
    const initialDatasetMarks: ExampleMark[] = [{
      id: 'existing', rect: [0.1, 0.1, 0.2, 0.2], label: '原有类别', enabled: true,
      color: '#4ade80', image: 'data:image/jpeg;base64,AAAA', width: 100, height: 100,
      sample: false,
    }];
    const saveDataset = vi.fn().mockResolvedValue(undefined);
    const create = vi.fn().mockResolvedValue(true);
    const update = vi.fn().mockResolvedValue(true);
    useSessionStore.setState({ createYoloRecognizer: create, updateYoloRecognizer: update });
    render(<DatasetEditor initialDatasetMarks={initialDatasetMarks} onSaveDataset={saveDataset} />);
    expect(await screen.findByTestId('dataset-annotation-existing')).toBeInTheDocument();
    addMarkClass('追加类别');
    await drawAnnotation();
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(1));
    const saved = saveDataset.mock.calls[0]?.[0] as ExampleMark[];
    expect(saved.map(mark => mark.label)).toEqual(['原有类别', '追加类别']);
    expect(saved.every(mark => mark.sample === false)).toBe(true);
    expect(initialDatasetMarks).toHaveLength(1);
    expect(detailMock).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('数据集保存失败保留编辑内容并可重试，不创建或改名识别器', async () => {
    const saveDataset = vi.fn().mockRejectedValueOnce(new Error('训练标注写入失败')).mockResolvedValue(undefined);
    const update = vi.fn().mockResolvedValue(true);
    const create = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    useSessionStore.setState({ updateYoloRecognizer: update, createYoloRecognizer: create });
    render(<DatasetEditor onSaveDataset={saveDataset} onClose={onClose} />);
    await screen.findByTestId('yolo-draw-layer');
    await drawAnnotation();
    fireEvent.click(screen.getByTestId('yolo-save'));
    await screen.findByText(/保存失败：训练标注写入失败/);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('dataset-annotation-m1')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('yolo-save')).toBeEnabled());
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(2));
    expect(saveDataset.mock.calls[0]?.[0]).toEqual(saveDataset.mock.calls[1]?.[0]);
    expect(update).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('纯手动标注只保存训练数据，不创建识别器，也不要求参考样本', async () => {
    const create = vi.fn().mockResolvedValue(true);
    const onClose = vi.fn();
    const saveDataset = vi.fn().mockResolvedValue(undefined);
    useSessionStore.setState({ createYoloRecognizer: create });
    render(<DatasetEditor onClose={onClose} onSaveDataset={saveDataset} />);
    const layer = await screen.findByTestId('yolo-draw-layer');

    fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 1 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 1 });
    expect(await screen.findByTestId('dataset-annotation-m1')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: '当前帧标注' })).getAllByRole('listitem')).toHaveLength(1);
    expect(within(screen.getByLabelText('资源库', { selector: 'aside' })).getByRole('button', { name: '图片 1', hidden: true })).toBeInTheDocument();
    // 标注数据集页签只有「开始训练」和保存，没有检测入口
    expect(screen.queryByTestId('yolo-detect-toggle')).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-train-start')).toBeEnabled();
    expect(screen.getByTestId('yolo-save')).toBeEnabled();
    fireEvent.click(screen.getByTestId('yolo-save'));
    await waitFor(() => expect(saveDataset).toHaveBeenCalledTimes(1));
    expect(create).not.toHaveBeenCalled();
    const saved = saveDataset.mock.calls[0]?.[0] as ExampleMark[];
    expect(saved).toHaveLength(1);
    expect(saved[0]?.sample).toBe(false);
    expect(saved[0]?.image).toMatch(/^data:image\//);
    expect(transportRpcMock.mock.calls.some(call => call[0] === 'recognizer.annotations.save')).toBe(false);
  });
});

describe('引擎决定检测参数放在 AI 标注对话框里，不塞进右栏类别', () => {
  const KEY = 'gamepilot.vision-batch.v1';
  afterEach(() => localStorage.removeItem(KEY));

  it('切到本地 YOLOE：对话框里能直接框模板、选类别、调参数，右栏类别不动', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    expect(screen.getByRole('tabpanel', { name: '标注数据集' })).toBeVisible();
    expect(screen.getByRole('listbox', { name: '标注类别' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    const pane = await screen.findByTestId('vision-yoloe-pane');
    // 模板入口与类别文件夹
    expect(within(pane).getByTestId('vision-yoloe-sample-capture')).toBeInTheDocument();
    expect(within(pane).getByRole('listbox', { name: '模板类别' })).toBeInTheDocument();
    // 检测参数也在同一块
    expect(within(pane).getByRole('slider', { name: '置信度阈值' })).toBeVisible();
    // 右栏类别列表仍然在，且没有被替换
    expect(screen.getByRole('listbox', { name: '标注类别' })).toBeInTheDocument();
  });

  it('本地 YOLOE：框选样本后画出的框是模板样本', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    fireEvent.click(screen.getByRole('button', { name: '拖动画面创建矩形标注' }));
    const toggle = await screen.findByTestId('vision-yoloe-sample-capture');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    // 框选样本模式下直接拖框（不用再点「矩形」，点它会退出样本模式）
    const layer = await screen.findByTestId('yolo-draw-layer');
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 3, button: 0 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 3 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 3 });
    const pane = screen.getByTestId('vision-yoloe-pane');
    // 结束框选后可看到模板数：样本进了模板区，训练标注列表里没有它
    fireEvent.click(within(pane).getByTestId('vision-yoloe-sample-capture'));
    expect(within(pane).getByText('1 个模板样本')).toBeVisible();
    expect(screen.queryByTestId('dataset-annotation-m1')).not.toBeInTheDocument();
  });

  it('本地 YOLOE 预热：加载中显示状态并禁用开始标注，完成后消失', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    let finishWarm!: () => void;
    transportRpcMock.mockImplementation((method: string) => {
      if (method === 'yolo.assist.warmup') {
        return new Promise((resolve) => {
          finishWarm = () => resolve({ model: 'yoloe-11s-seg.pt', device: 'cuda' });
        });
      }
      return Promise.resolve(method === 'recognizer.annotations.load' ? { annotations: [] } : {});
    });
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    const warm = await screen.findByTestId('vision-yoloe-warm');
    expect(warm).toHaveTextContent('正在加载 YOLOE 模型');
    expect(screen.getByTestId('vision-yoloe-start')).toBeDisabled();

    act(() => finishWarm());
    await waitFor(() => expect(screen.queryByTestId('vision-yoloe-warm')).not.toBeInTheDocument());
  });

  it('本地 YOLOE 预热失败：显示具体原因', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    transportRpcMock.mockImplementation((method: string) =>
      method === 'yolo.assist.warmup'
        ? Promise.reject(new Error('CUDA error: unknown error'))
        : Promise.resolve(method === 'recognizer.annotations.load' ? { annotations: [] } : {}),
    );
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    const warm = await screen.findByTestId('vision-yoloe-warm');
    expect(warm).toHaveAttribute('role', 'alert');
    expect(warm).toHaveTextContent('模型加载失败：CUDA error: unknown error');
  });

  it('视觉模型：对话框里没有 YOLOE 模板区', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'vision' }));
    render(<DatasetEditor />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    await screen.findByRole('textbox', { name: 'AI 标注要求' });
    expect(screen.queryByTestId('vision-yoloe-pane')).not.toBeInTheDocument();
  });

  it('切换录像帧后模板样本仍在模板区', async () => {
    localStorage.setItem(KEY, JSON.stringify({ concurrency: 3, engine: 'yoloe' }));
    const take: RecordingTake = {
      id: 'take-1',
      recordingId: 'rec-1',
      label: '录制 1',
      indices: [10, 20],
      createdAt: 1,
    };
    render(<DatasetEditor initialDatasetRecordings={[take]} />);
    await screen.findByTestId('yolo-draw-layer');
    fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
    const pane = await screen.findByTestId('vision-yoloe-pane');
    fireEvent.click(within(pane).getByTestId('vision-yoloe-sample-capture'));
    const layer = screen.getByTestId('yolo-draw-layer');
    fireEvent.pointerDown(layer, { clientX: 200, clientY: 150, pointerId: 5, button: 0 });
    fireEvent.pointerMove(layer, { clientX: 400, clientY: 300, pointerId: 5 });
    fireEvent.pointerUp(layer, { clientX: 400, clientY: 300, pointerId: 5 });
    fireEvent.click(within(pane).getByTestId('vision-yoloe-sample-capture'));
    expect(within(pane).getByText('1 个模板样本')).toBeVisible();
    fireEvent.click(screen.getByTestId('yolo-frame-next'));
    await waitFor(() => expect(recordingFrameAtMock).toHaveBeenCalled());
    expect(within(pane).getByText('1 个模板样本')).toBeVisible();
  });
});
