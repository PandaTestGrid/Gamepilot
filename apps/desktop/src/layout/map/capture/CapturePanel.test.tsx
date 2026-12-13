import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import type { NavScanStatus } from '@/lib/rpc/nav';
import { CapturePanel } from './CapturePanel';
import { CapturePreview } from './CapturePreview';

const status: NavScanStatus = {
  scanId: 'scan', active: true, frames: 8, placed: 4, width: 800, height: 500,
  preview: 'data:image/png;base64,test', previewWidth: 800, previewHeight: 500, elapsedMs: 5000, error: null,
};
function props() {
  return { profile: 'world-map' as const, onProfileChange: vi.fn(), onCapture: vi.fn(), hasRoi: true,
    roiPreview: 'data:image/png;base64,roi', preview: status.preview, scanning: false, busy: false,
    connected: true, name: '清河', onNameChange: vi.fn(), onPick: vi.fn(), onStart: vi.fn(), onStop: vi.fn(), onCancel: vi.fn(),
    onPause: vi.fn(), onRefresh: vi.fn(), onExpand: vi.fn(), onDismissError: vi.fn() };
}

describe('采集面板', () => {
  it('uses fixed preview overlays with keyboard-reachable controls and pins discard confirmation', async () => {
    const user = userEvent.setup();
    render(<CapturePanel {...props()} scanning busy={false} status={status} error="保存失败" sourceChanged />);
    const preview = screen.getByTestId('navigation-capture');
    const controls = screen.getByTestId('capture-controls');
    expect(preview).toHaveClass('h-40', 'min-h-40');
    expect(controls).toHaveClass('absolute', 'opacity-0', 'pointer-events-none', 'group-hover/capture:opacity-100', 'group-focus-within/capture:opacity-100');
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    await user.tab();
    expect(screen.getByRole('button', { name: '放大采集预览' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: '采集设置' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(screen.getByRole('button', { name: '保留' })).toHaveFocus();
    expect(controls).not.toHaveClass('opacity-0');
    expect(screen.getByRole('alert')).toHaveTextContent('保存失败');
    expect(screen.getByText('采集仍绑定原设备')).toBeVisible();
    expect(preview).toHaveClass('h-40', 'min-h-40');
  });
  it('toggles the capture frame display without blocking active capture', () => {
    const change = vi.fn();
    render(<CapturePanel {...props()} scanning showCaptureFrame onShowCaptureFrameChange={change} />);
    fireEvent.click(screen.getByRole('button', { name: '采集设置' }));
    fireEvent.click(screen.getByRole('checkbox', { name: '显示采集框' }));
    expect(change).toHaveBeenCalledWith(false);
  });
  it('continues the selected map only when idle and a capture region is ready', () => {
    const onContinue = vi.fn();
    const { rerender } = render(<CapturePanel {...props()} onContinue={onContinue} />);
    fireEvent.click(screen.getByRole('button', { name: '基于当前地图继续采集' }));
    expect(onContinue).toHaveBeenCalledOnce();
    rerender(<CapturePanel {...props()} onContinue={onContinue} hasRoi={false} />);
    expect(screen.getByRole('button', { name: '基于当前地图继续采集' })).toBeDisabled();
    rerender(<CapturePanel {...props()} onContinue={onContinue} scanning />);
    expect(screen.queryByRole('button', { name: '基于当前地图继续采集' })).not.toBeInTheDocument();
  });
  it('allows live overlap adjustment independently of similarity', () => {
    const change = vi.fn();
    render(<CapturePanel {...props()} scanning status={status} minOverlap={.25} onMinOverlapChange={change} />);
    fireEvent.click(screen.getByRole('button', { name: '采集设置' }));
    expect(screen.getByText('25%')).toBeVisible();
    fireEvent.change(screen.getByRole('slider', { name: '最小重叠' }), { target: { value: '0.4' } });
    expect(change).toHaveBeenCalledWith(.4);
  });
  it('allows live threshold adjustment while scanning', () => {
    const change = vi.fn();
    render(<CapturePanel {...props()} scanning status={status} matchThreshold={.5} onMatchThresholdChange={change} />);
    fireEvent.click(screen.getByRole('button', { name: '采集设置' }));
    const slider = screen.getByRole('slider', { name: '匹配阈值' });
    expect(slider).toBeEnabled();
    expect(slider).toHaveAttribute('min', '0.3');
    expect(slider).toHaveAttribute('max', '0.9');
    fireEvent.change(slider, { target: { value: '0.42' } });
    expect(change).toHaveBeenCalledWith(.42);
  });
  it.each([
    ['pick-roi', '框选中…'], ['start', '正在启动…'], ['capture', '正在截图…'],
    ['pause', '正在暂停…'], ['resume', '正在继续…'], ['save', '正在保存…'], ['cancel', '正在取消…'],
  ] as const)('labels only the pending %s operation', (operation, label) => {
    const scanning = ['pause', 'resume', 'save', 'cancel'].includes(operation);
    render(<CapturePanel {...props()} scanning={scanning} status={status} busy operation={operation} />);
    expect(screen.getByRole('button', { name: label })).toBeDisabled();
    expect(screen.queryByText('处理中…')).not.toBeInTheDocument();
    if (!scanning && operation !== 'start') expect(screen.getByRole('button', { name: '开始采集' })).toBeDisabled();
    if (scanning && operation !== 'save') expect(screen.getByRole('button', { name: '结束并保存' })).toBeDisabled();
  });
  it('keeps first-frame ROI fallback and hides duplicate imagery while expanded', () => {
    const callbacks = props();
    const { rerender } = render(<CapturePanel {...callbacks} scanning preview={null} />);
    expect(screen.getByText('等待首帧')).toBeVisible();
    expect(screen.getByRole('img')).toHaveAttribute('src', callbacks.roiPreview);
    rerender(<CapturePanel {...callbacks} scanning expanded preview={null} roiPreview={null} />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '返回地图' })).toBeEnabled();
  });
  it('shows movement interlock rather than a false disconnected state', () => {
    render(<CapturePanel {...props()} disabledReason="自动行走中，暂不可采集" />);
    expect(screen.getByText('自动行走中，暂不可采集')).toBeVisible();
    expect(screen.queryByText('设备未连接')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '开始采集' })).toBeDisabled();
  });
  it.each([
    ['waiting', 'placed', '等待新画面'], ['stale', 'placed', '画面停更'],
    ['disconnected', 'placed', '设备已断开'], ['error', 'placed', '画面获取失败'],
    ['connected', 'unaligned', '等待重新对齐'], ['connected', 'unchanged', '画面无位移'],
  ] as const)('distinguishes source %s and last outcome %s', (sourceState, lastOutcome, text) => {
    render(<CapturePreview image={status.preview} width={800} height={500} scanning status={{ ...status, sourceState, lastOutcome, sourceFrameIndex: 42, processingMs: 8 }} onClose={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent(text);
    expect(screen.getByText('4 已拼接 / 8 帧')).toBeVisible();
    expect(screen.getByText('源帧 42')).toBeVisible();
  });
  it('待机显示单一选区预览，操作按配置和采集分组', () => {
    const callbacks = props();
    render(<CapturePanel {...callbacks} />);
    expect(screen.getAllByRole('img')).toHaveLength(1);
    expect(screen.getByTestId('capture-panel')).toHaveClass('bg-canvas');
    expect(screen.getByRole('combobox', { name: '采集模式' })).toHaveClass('h-6', 'bg-canvas');
    expect(screen.getByRole('button', { name: '开始采集' })).toHaveClass('h-6');
    expect(screen.getByRole('button', { name: '重新框选' })).toHaveClass('size-6');
    expect(screen.getByText('待采集')).toBeVisible();
    expect(screen.queryByRole('button', { name: '取消' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '刷新选区预览' }));
    expect(callbacks.onRefresh).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '放大采集预览' }));
    expect(callbacks.onExpand).toHaveBeenCalledOnce();
  });
  it('采集中可暂停与改名，选区锁定；取消先就地确认', () => {
    const callbacks = props();
    render(<CapturePanel {...callbacks} scanning status={status} />);
    expect(screen.getByText('采集中')).toBeVisible();
    expect(screen.getByTitle('800 × 500')).toHaveTextContent('4 帧 · 5s');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: '地图名称' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '采集设置' }));
    expect(screen.getByRole('textbox', { name: '地图名称' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: '暂停' }));
    expect(callbacks.onPause).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(callbacks.onCancel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '保留' }));
    expect(screen.queryByRole('button', { name: '确认丢弃' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    fireEvent.click(screen.getByRole('button', { name: '确认丢弃' }));
    expect(callbacks.onCancel).toHaveBeenCalledOnce();
  });
  it('暂停可继续，终态只允许保存或丢弃且显示就地错误', () => {
    const callbacks = props();
    const { rerender } = render(<CapturePanel {...callbacks} scanning status={{ ...status, paused: true }} />);
    expect(screen.getByRole('button', { name: '继续' })).toBeEnabled();
    rerender(<CapturePanel {...callbacks} scanning status={{ ...status, active: false, state: 'limit' }} error="保存失败，请重试" />);
    expect(screen.getByText('已达上限')).toBeVisible();
    expect(screen.queryByRole('button', { name: '继续' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '结束并保存' })).toBeEnabled();
    expect(screen.getByRole('alert')).toHaveTextContent('保存失败，请重试');
    fireEvent.click(screen.getByRole('button', { name: '关闭采集错误' }));
    expect(callbacks.onDismissError).toHaveBeenCalledOnce();
  });
  it('无有效帧不能保存；断线不妨碍已有结果保存', () => {
    const callbacks = props();
    const { rerender } = render(<CapturePanel {...callbacks} scanning status={{ ...status, placed: 0 }} />);
    expect(screen.getByRole('button', { name: '结束并保存' })).toBeDisabled();
    rerender(<CapturePanel {...callbacks} scanning connected={false} status={status} sourceChanged />);
    expect(screen.getByRole('button', { name: '结束并保存' })).toBeEnabled();
    expect(screen.getByText('采集仍绑定原设备')).toBeVisible();
  });
  it('只读大图不显示已移除的标题工具栏和地图编辑工具', () => {
    render(<CapturePreview image={status.preview} width={800} height={500} onClose={vi.fn()} />);
    expect(screen.getByAltText('采集大图')).toBeVisible();
    expect(screen.queryByText('拼接地图')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '放大采集预览' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '关闭采集预览' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '路点' })).not.toBeInTheDocument();
  });
});
