import { DEVICE, DatasetEditor, drawAnnotation, drawSample, aiRecognizer, detail, detailMock, yoloStatusMock, previewYoloMock } from './test-support/yolo-dialog-fixture';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { YoloRecognizerDialog } from '@/features/device/yolo/YoloRecognizerDialog';
import { exampleThumbnailStyle } from '@/lib/recognizer/yolo-example-thumbnail';
import { WORKFLOW_SCOPE, useGraphStore } from '@/stores/graph.store';
import { useSessionStore } from '@/stores/session.store';
import { useYoloStore } from '@/stores/yolo.store';
import type { YoloRecognizerDetail, YoloStatusPayload } from '@/lib/rpc';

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

  it('从画布选择标注会同步高亮右栏并打开浮动编辑器', async () => {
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
