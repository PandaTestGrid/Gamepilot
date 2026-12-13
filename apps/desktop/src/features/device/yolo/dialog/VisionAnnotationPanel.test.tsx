import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { VisionAnnotationTool } from './VisionAnnotationTool';
import { VisionAnnotationPanel } from './VisionAnnotationPanel';
import { useAiModelsStore } from '@/stores/aiModels.store';

it('AI入口只打开对话，不直接请求标注', () => {
  const open = vi.fn();
  const { rerender } = render(<VisionAnnotationTool active={false} onClick={open} />);
  fireEvent.click(screen.getByRole('button', { name: 'AI 标注' }));
  expect(open).toHaveBeenCalledOnce();
  rerender(<VisionAnnotationTool active onClick={open} />);
  expect(screen.getByRole('button', { name: 'AI 标注' })).toHaveAttribute('aria-pressed', 'true');
});
it('打开对话不发送，输入自然语言后发送，运行中可停止并采纳候选', () => {
  useAiModelsStore.setState({
    models: [{ id: 'v', label: '我的大模型', baseUrl: 'http://test', apiKey: 'test', model: 'vision' }],
    activeId: 'v',
  });
  const props = {
    messages: [],
    busy: false,
    canSend: true,
    error: null,
    count: 0,
    onSend: vi.fn().mockResolvedValue(undefined),
    onStop: vi.fn(),
    onClose: vi.fn(),
    onAdopt: vi.fn(),
  };
  const { rerender } = render(<VisionAnnotationPanel {...props} />);
  expect(props.onSend).not.toHaveBeenCalled();
  expect(screen.getByText('我的大模型')).toBeVisible();
  expect(screen.getByRole('button', { name: '发送' })).toBeDisabled();
  fireEvent.change(screen.getByRole('textbox', { name: 'AI 标注要求' }), {
    target: { value: '只标右侧宝箱' },
  });
  fireEvent.click(screen.getByRole('button', { name: '发送' }));
  expect(props.onSend).toHaveBeenCalledWith('只标右侧宝箱');
  rerender(<VisionAnnotationPanel {...props} busy count={2} />);
  expect(screen.getByRole('button', { name: '采纳当前帧 2 个' })).toBeDisabled();
  fireEvent.click(screen.getByRole('button', { name: '停止生成' }));
  expect(props.onStop).toHaveBeenCalledOnce();
  rerender(<VisionAnnotationPanel {...props} count={2} />);
  fireEvent.click(screen.getByRole('button', { name: '采纳当前帧 2 个' }));
  expect(props.onAdopt).toHaveBeenCalledOnce();
});
it('自动下一个仅录像显示，支持快捷发送、并发数与末帧状态', () => {
  const props = {
    messages: [],
    busy: false,
    canSend: true,
    error: null,
    count: 0,
    onSend: vi.fn().mockResolvedValue(undefined),
    onStop: vi.fn(),
    onClose: vi.fn(),
    onAdopt: vi.fn(),
    onAutoNextChange: vi.fn(),
    onConcurrencyChange: vi.fn(),
    onEngineChange: vi.fn(),
    yoloeAvailable: true,
  };
  const { rerender } = render(<VisionAnnotationPanel {...props} />);
  expect(screen.queryByRole('checkbox', { name: '自动下一个' })).not.toBeInTheDocument();
  rerender(<VisionAnnotationPanel {...props} frameIndex={30} autoNext concurrency={6} />);
  expect(screen.getByText('最后一帧')).toBeVisible();
  expect(screen.getByTestId('vision-engine-vision')).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByTestId('vision-engine-yoloe'));
  expect(props.onEngineChange).toHaveBeenCalledWith('yoloe');
  expect(screen.getByRole('spinbutton', { name: '标注并发' })).toHaveValue(6);
  fireEvent.change(screen.getByRole('spinbutton', { name: '标注并发' }), { target: { value: '8' } });
  expect(props.onConcurrencyChange).toHaveBeenCalledWith(8);
  fireEvent.click(screen.getByRole('checkbox', { name: '自动下一个' }));
  expect(props.onAutoNextChange).toHaveBeenCalledWith(false);
  const input = screen.getByRole('textbox', { name: 'AI 标注要求' });
  fireEvent.change(input, { target: { value: '标出敌人' } });
  fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
  expect(props.onSend).toHaveBeenCalledWith('标出敌人');
});
it('本地 YOLOE 不给文字要求，用右栏样本模板走已有智能标注', () => {
  const onRunAssist = vi.fn();
  const onStopAssist = vi.fn();
  const props = {
    messages: [],
    busy: false,
    canSend: true,
    error: null,
    count: 0,
    onSend: vi.fn().mockResolvedValue(undefined),
    onStop: vi.fn(),
    onClose: vi.fn(),
    onAdopt: vi.fn(),
    onEngineChange: vi.fn(),
    onRunAssist,
    onStopAssist,
    canRunAssist: true,
  };
  const { rerender } = render(
    <VisionAnnotationPanel {...props} frameIndex={12} engine="yoloe" yoloeAvailable />,
  );
  expect(screen.queryByRole('textbox', { name: 'AI 标注要求' })).not.toBeInTheDocument();
  expect(screen.queryByRole('checkbox', { name: '自动下一个' })).not.toBeInTheDocument();
  expect(screen.getByText('本地 YOLOE', { selector: 'span' })).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '开始标注' }));
  expect(onRunAssist).toHaveBeenCalledOnce();

  rerender(
    <VisionAnnotationPanel
      {...props}
      frameIndex={12}
      engine="yoloe"
      yoloeAvailable
      canRunAssist={false}
    />,
  );
  expect(screen.getByRole('button', { name: '开始标注' })).toBeDisabled();

  rerender(
    <VisionAnnotationPanel {...props} frameIndex={12} engine="yoloe" yoloeAvailable assistBusy />,
  );
  fireEvent.click(screen.getByRole('button', { name: '停止标注' }));
  expect(onStopAssist).toHaveBeenCalledOnce();
});

it('本地 YOLOE 预热中禁用开始标注，失败时显示原因', () => {
  const props = {
    messages: [],
    busy: false,
    canSend: true,
    error: null,
    count: 0,
    onSend: vi.fn().mockResolvedValue(undefined),
    onStop: vi.fn(),
    onClose: vi.fn(),
    onAdopt: vi.fn(),
    onEngineChange: vi.fn(),
    onRunAssist: vi.fn(),
    onStopAssist: vi.fn(),
    canRunAssist: true,
    frameIndex: 12,
    engine: 'yoloe' as const,
    yoloeAvailable: true,
  };
  const { rerender } = render(<VisionAnnotationPanel {...props} yoloeWarming />);
  expect(screen.getByRole('button', { name: '开始标注' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '实时检测' })).toBeDisabled();
  expect(screen.getByRole('status')).toHaveTextContent('YOLOE 模型加载中…');

  rerender(<VisionAnnotationPanel {...props} yoloeLoadFailed
    detectDisabledReason="YOLOE 加载失败：缺少模型文件"
    annotateDisabledReason="YOLOE 加载失败：缺少模型文件" />);
  expect(screen.getByRole('alert')).toHaveTextContent('YOLOE 加载失败：缺少模型文件');
  expect(screen.getByRole('button', { name: '实时检测' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '开始标注' })).toBeDisabled();

  rerender(<VisionAnnotationPanel {...props} canDetect={false} canRunAssist={false}
    detectDisabledReason="请先选择待检测的图片或录像帧"
    annotateDisabledReason="请先选择待检测的图片或录像帧" />);
  const reason = screen.getByRole('status');
  expect(reason).toHaveTextContent('请先选择待检测的图片或录像帧');
  expect(reason).toHaveClass('text-pending');
  expect(screen.getByRole('button', { name: '实时检测' })).toHaveAttribute('aria-describedby', reason.id);

  rerender(<VisionAnnotationPanel {...props} yoloeWarming={false} />);
  expect(screen.queryByText('请先选择待检测的图片或录像帧')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '开始标注' })).toBeEnabled();
});

it('实时检测有请求在途时显示检测中，而不是一片空白', () => {
  const props = {
    messages: [],
    busy: false,
    canSend: true,
    error: null,
    count: 0,
    onSend: vi.fn().mockResolvedValue(undefined),
    onStop: vi.fn(),
    onClose: vi.fn(),
    onAdopt: vi.fn(),
    onEngineChange: vi.fn(),
    onRunAssist: vi.fn(),
    onStopAssist: vi.fn(),
    canRunAssist: true,
    onToggleDetect: vi.fn(),
    frameIndex: 12,
    engine: 'yoloe' as const,
    yoloeAvailable: true,
  };
  const { rerender } = render(<VisionAnnotationPanel {...props} detecting detectPending />);
  expect(screen.getByRole('status')).toHaveTextContent('检测中…');
  // 结果回来就不再显示检测中
  rerender(<VisionAnnotationPanel {...props} detecting detectPending={false} />);
  expect(screen.queryByText('检测中…')).not.toBeInTheDocument();
});

it('AI 识别里的本地 YOLOE 仍是原来的对话+自动下一个，不出现批量标注按钮', () => {
  const props = {
    messages: [],
    busy: false,
    canSend: true,
    error: null,
    count: 0,
    onSend: vi.fn().mockResolvedValue(undefined),
    onStop: vi.fn(),
    onClose: vi.fn(),
    onAdopt: vi.fn(),
    onEngineChange: vi.fn(),
    onAutoNextChange: vi.fn(),
  };
  render(<VisionAnnotationPanel {...props} frameIndex={12} engine="yoloe" yoloeAvailable autoNext />);
  expect(screen.getByRole('textbox', { name: 'AI 标注要求' })).toBeVisible();
  expect(screen.getByRole('checkbox', { name: '自动下一个' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '开始标注' })).not.toBeInTheDocument();
});

it('多模型可切换，新会话清空草稿，边缘可调宽', () => {
  const first = { id: 'v', label: '视觉一', baseUrl: 'http://test', apiKey: 'test', model: 'vision' };
  useAiModelsStore.setState({ models: [first, { ...first, id: 'v2', label: '视觉二' }], activeId: 'v' });
  const props = {
    messages: [],
    busy: false,
    canSend: true,
    error: null,
    count: 0,
    onSend: vi.fn().mockResolvedValue(undefined),
    onStop: vi.fn(),
    onClose: vi.fn(),
    onAdopt: vi.fn(),
    onNewSession: vi.fn(),
  };
  render(<VisionAnnotationPanel {...props} />);
  fireEvent.change(screen.getByRole('combobox', { name: '标注模型' }), { target: { value: 'v2' } });
  expect(useAiModelsStore.getState().activeId).toBe('v2');
  expect(props.onStop).toHaveBeenCalledOnce();
  fireEvent.change(screen.getByRole('textbox', { name: 'AI 标注要求' }), { target: { value: '草稿' } });
  fireEvent.click(screen.getByRole('button', { name: '新建标注会话' }));
  expect(props.onNewSession).toHaveBeenCalledOnce();
  expect(screen.getByRole('textbox', { name: 'AI 标注要求' })).toHaveValue('');
  fireEvent.keyDown(screen.getByRole('separator', { name: '调整 AI 对话宽度' }), { key: 'ArrowRight' });
  expect(screen.getByRole('region', { name: 'AI 标注对话' })).toHaveStyle({ width: '304px' });
});
it('显示当前目标、实际处理阶段和待回答提示', () => {
  const props = {
    messages: [{ role: 'assistant' as const, content: '请确认左边还是右边？' }],
    busy: true,
    canSend: true,
    error: null,
    count: 0,
    onSend: vi.fn().mockResolvedValue(undefined),
    onStop: vi.fn(),
    onClose: vi.fn(),
    onAdopt: vi.fn(),
    goal: '标出人物',
    progress: '正在校验标注结果…',
  };
  const { rerender } = render(<VisionAnnotationPanel {...props} />);
  expect(screen.getByLabelText('当前标注目标')).toHaveTextContent('标出人物');
  expect(screen.getByRole('status')).toHaveTextContent('正在校验标注结果…');
  expect(screen.getByRole('log')).not.toContainElement(screen.getByRole('status'));
  rerender(
    <VisionAnnotationPanel {...props} busy={false} awaitingAnswer choices={['左边人物', '右边人物']} />,
  );
  fireEvent.click(screen.getByRole('button', { name: '左边人物' }));
  expect(props.onSend).toHaveBeenCalledWith('左边人物');
  expect(screen.getByRole('status')).toHaveTextContent('需要你补充信息');
  expect(screen.getByRole('textbox', { name: 'AI 标注要求' })).toHaveAttribute(
    'placeholder',
    '补充说明或回答 AI 的问题…',
  );
});
it.each(['正在连接 AI 模型…', '正在接收标注结果…'])('请求状态不伪装成AI对话：%s', (progress) => {
  const props = { messages: [{ role: 'assistant' as const, content: '', status: 'streaming' as const }], busy: true, canSend: true, error: null, count: 0, onSend: vi.fn(), onStop: vi.fn(), onClose: vi.fn(), onAdopt: vi.fn(), progress };
  const { rerender } = render(<VisionAnnotationPanel {...props} />);
  expect(screen.getByRole('status')).toHaveTextContent(progress);
  expect(screen.getByRole('log')).not.toHaveTextContent(progress);
  expect(screen.queryByLabelText('AI 回复')).not.toBeInTheDocument();
  rerender(<VisionAnnotationPanel {...props} progress="" messages={[{ role: 'assistant', content: '找到一个目标', status: 'streaming' }]} />);
  expect(screen.getByRole('log')).toHaveTextContent('找到一个目标');
  expect(screen.getByRole('status')).toHaveTextContent('生成中');
});

it('Enter发送、Shift换行、中文输入不误发，回复使用Markdown并可重试', () => {
  const onSend = vi.fn().mockResolvedValue(undefined);
  const onRetry = vi.fn().mockResolvedValue(undefined);
  render(<VisionAnnotationPanel messages={[{ role: 'assistant', content: '**找到敌人**', status: 'stopped' }]} busy={false} canSend error="请求失败" count={0} onSend={onSend} onStop={vi.fn()} onClose={vi.fn()} onAdopt={vi.fn()} onRetry={onRetry} />);
  const input = screen.getByRole('textbox', { name: 'AI 标注要求' });
  fireEvent.change(input, { target: { value: '标出敌人' } });
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(onSend).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(onSend).toHaveBeenCalledWith('标出敌人');
  expect(screen.getByText('找到敌人').tagName).toBe('STRONG');
  expect(screen.getByText('已停止')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: '重试' }));
  expect(onRetry).toHaveBeenCalledOnce();
});
