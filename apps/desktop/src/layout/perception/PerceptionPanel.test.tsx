import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { PerceptionController } from './use-perception';
import { PerceptionPanel } from './PerceptionPanel';
import { useNavigationStore } from '@/stores/navigation.store';
function setup(patch: Partial<PerceptionController> = {}, variant: 'default' | 'floating' = 'default') {
  const candidate = { sampleId: 's', score: .8, angle: 90, bbox: [.1, .2, .3, .4] as const, center: [.2, .3] as const, tip: [.8, .3] as const };
  const p: PerceptionController = {
    profile: { version: 1, revision: 2, mapId: 'm', roi: [0, 0, 1, 1], activeTargetId: 't', targets: [{ id: 't', name: '玩家', samples: [{ id: 's', image: 'frozen', width: 200, height: 100, polygon: [[0, 0], [1, 0], [0, 1]], center: [.2, .3], tip: [.8, .3] }] }] },
    loading: false, saving: false, capturing: false, dirty: false, error: null, live: false, observing: false, editingFrame: null,
    observation: { mapId: 'm', profileRevision: 2, targetId: 't', image: 'same-frame', width: 200, height: 100, status: 'matched', candidates: [candidate], selected: candidate },
    prepareAndDetect: vi.fn(), prepareAndToggleLive: vi.fn(), save: vi.fn().mockResolvedValue(true), reload: vi.fn(), detect: vi.fn(), toggleLive: vi.fn(), cancelLive: vi.fn(), beginAnnotation: vi.fn(), cancelAnnotation: vi.fn(), beginArrowReference: vi.fn(), replaceArrowReference: vi.fn(), completeArrowReference: vi.fn(), completeAndTestArrowReference: vi.fn(), setRoiAndCapture: vi.fn(), setRoi: vi.fn(), createTarget: vi.fn(), renameTarget: vi.fn(), selectTarget: vi.fn(), removeTarget: vi.fn(), addSample: vi.fn(), removeSample: vi.fn(), ...patch,
  };
  const props = { perception: p, connected: true, onPickRoi: vi.fn(), variant };
  return { p, props, ...render(<PerceptionPanel {...props} />) };
}
describe('PerceptionPanel guided setup', () => {
  it('floating mode reserves recording-style preview and full-width primary before setup', () => {
    const { props } = setup({ profile: { version: 1, revision: 0, mapId: 'm', roi: null, activeTargetId: null, targets: [] }, observation: null }, 'floating');
    expect(screen.getByTestId('perception-floating-body')).toHaveClass('h-96', 'min-h-0', 'flex-col');
    expect(screen.getByTestId('perception-floating-preview')).toHaveClass('h-40', 'min-h-40', 'flex-1', 'bg-canvas');
    const primary = screen.getByRole('button', { name: '设置角色箭头' }); expect(primary).toHaveClass('w-full', 'border-brand', 'text-brand', 'h-6');
    expect(primary.closest('footer')).toHaveClass('border-t', 'px-2', 'py-1');
    fireEvent.click(primary); expect(props.onPickRoi).toHaveBeenCalledOnce();
  });
  it('floating mode uses single original image and compact result without duplicate compass', () => {
    const { container, p } = setup({}, 'floating');
    const image = screen.getByRole('img', { name: '检测快照' }); expect(image).toHaveClass('h-full', 'w-full');
    expect(image.querySelector('image')).toHaveAttribute('href', 'data:image/png;base64,same-frame');
    expect(container.querySelectorAll('image')).toHaveLength(1);
    expect(screen.queryByRole('img', { name: '朝向指南针' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '识别一次' })); expect(p.prepareAndDetect).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('checkbox', { name: '连续识别' })); expect(p.prepareAndToggleLive).toHaveBeenCalledOnce();
  });
  it('floating one-shot recognition shows pending status without changing continuous mode', () => {
    setup({ observing: true }, 'floating');
    expect(screen.getByRole('button', { name: '识别中' })).toBeDisabled();
    expect(screen.getByRole('checkbox', { name: '连续识别' })).not.toBeChecked();
  });
  it('floating capture errors retain explicit retry and failed saves retry CAS', () => {
    const { p } = setup({ dirty: true, error: '保存失败' }, 'floating');
    fireEvent.click(screen.getByRole('button', { name: '重试' })); expect(p.save).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert').parentElement).toHaveClass('max-h-20', 'overflow-y-auto');
  });
  it('keeps compact flat controls and one original result screenshot', () => {
    const { container, p } = setup();
    expect(container.firstElementChild).toHaveClass('bg-canvas', 'text-badge');
    expect(screen.getByRole('button', { name: '重新设置箭头' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: '重新测试' })); expect(p.prepareAndDetect).toHaveBeenCalledOnce();
    expect(container.querySelectorAll('image')).toHaveLength(1);
    expect(container.querySelector('image')).toHaveAttribute('href', 'data:image/png;base64,same-frame');
    expect(screen.getByTestId('perception-bbox')).toHaveAttribute('width', '60');
    expect(screen.getByTestId('perception-direction')).toHaveAttribute('x2', '160');
    expect(screen.queryByText(/原图模板匹配|箭头提取/)).not.toBeInTheDocument();
  });
  it('offers one novice entry before any ROI and no premature test or live actions', () => {
    const { props } = setup({ profile: { version: 1, revision: 0, mapId: 'm', roi: null, activeTargetId: null, targets: [] }, observation: null });
    fireEvent.click(screen.getByRole('button', { name: '设置角色箭头' })); expect(props.onPickRoi).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: '重新测试' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });
  it('continues a captured region or allows explicit region reselection', () => {
    const { p, props } = setup({ profile: { version: 1, revision: 0, mapId: 'm', roi: [0, 0, 1, 1], activeTargetId: null, targets: [] }, observation: null });
    fireEvent.click(screen.getByRole('button', { name: '继续设置' })); expect(p.beginArrowReference).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '重新框选' })); expect(props.onPickRoi).toHaveBeenCalledOnce();
  });
  it('renders one dedicated setup image with selection tools and no stale results', () => {
    const { p, container } = setup({ editingFrame: { image: 'captured', width: 80, height: 40, targetId: 't' } });
    expect(screen.getByTestId('perception-inline-reference')).toHaveClass('h-[320px]');
    expect(screen.getByRole('application', { name: '箭头设置画面' })).toHaveAttribute('viewBox', '0 0 80 40');
    expect(container.querySelectorAll('image')).toHaveLength(1);
    expect(screen.getByRole('button', { name: '矩形' })).toBeVisible();
    expect(screen.getByRole('button', { name: '多边形' })).toBeVisible();
    expect(screen.getByRole('button', { name: '方向' })).toBeVisible();
    expect(screen.queryByRole('img', { name: '检测快照' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '取消' })); expect(p.cancelAnnotation).toHaveBeenCalledOnce();
  });
  it('selects the arrow region before its tip and confirms using the original captured image', async () => {
    const { p, container } = setup({ editingFrame: { image: 'captured', width: 80, height: 40, targetId: 't' } });
    const editor = screen.getByRole('application', { name: '箭头设置画面' });
    fireEvent.load(container.querySelector('image')!);
    vi.spyOn(editor, 'getBoundingClientRect').mockReturnValue({ x: 0, y: 0, left: 0, top: 0, width: 80, height: 40, right: 80, bottom: 40, toJSON: () => ({}) });
    expect(screen.getByRole('button', { name: '方向' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '确认并测试' })).toBeDisabled();
    fireEvent.pointerDown(editor, { clientX: 0, clientY: 0, pointerId: 1, button: 0 });
    fireEvent.pointerMove(editor, { clientX: 79, clientY: 39, pointerId: 1 });
    fireEvent.pointerUp(editor, { clientX: 79, clientY: 39, pointerId: 1 });
    fireEvent.pointerDown(editor, { clientX: 64, clientY: 12, pointerId: 2, button: 0 });
    fireEvent.click(screen.getByRole('button', { name: '确认并测试' }));
    await waitFor(() => expect(p.completeAndTestArrowReference).toHaveBeenCalledExactlyOnceWith('t', expect.objectContaining({ image: 'captured', width: 80, height: 40, tip: [.8, .3] })));
    expect(p.completeArrowReference).not.toHaveBeenCalled();
  });
  it('shows capture progress without duplicate entry actions', () => {
    setup({ capturing: true }); expect(screen.getByText('正在截取')).toBeVisible();
    expect(screen.queryByRole('button', { name: '重新设置箭头' })).not.toBeInTheDocument();
  });
  it('retries a failed first capture without persisting an empty reference', () => {
    const { p } = setup({ dirty: true, error: '截取失败', observation: null, profile: { version: 1, revision: 0, mapId: 'm', roi: [0, 0, 1, 1], activeTargetId: null, targets: [] } });
    fireEvent.click(screen.getByRole('button', { name: '重试' })); expect(p.beginArrowReference).toHaveBeenCalledOnce(); expect(p.save).not.toHaveBeenCalled();
  });
  it('uses original image even when filtered diagnostics are returned', () => {
    const { container } = setup({ observation: { mapId: 'm', profileRevision: 2, targetId: 't', image: 'raw', filteredImage: 'filtered', width: 200, height: 100, status: 'not_found', candidates: [], diagnostics: { foregroundPixels: 4 } } });
    expect(container.querySelectorAll('image')).toHaveLength(1); expect(container.querySelector('image')).toHaveAttribute('href', 'data:image/png;base64,raw');
    expect(screen.getByText('检测详情').closest('details')).not.toHaveAttribute('open');
  });
  it.each(['not_found', 'ambiguous'] as const)('does not display rejected %s as a compass heading', status => {
    setup({ observation: { mapId: 'm', profileRevision: 2, targetId: 't', image: 'frame', width: 200, height: 100, status, candidates: [] } });
    expect(screen.queryByTestId('compass-needle')).not.toBeInTheDocument();
  });
  it.each([{ error: '离线' }, { dirty: true }, { editingFrame: { image: 'frozen', width: 20, height: 20, targetId: 't' } }])('suppresses obsolete heading for %j', patch => { setup(patch); expect(screen.queryByTestId('compass-needle')).not.toBeInTheDocument(); });
  it('suppresses heading after disconnect', () => { const { props, rerender } = setup(); rerender(<PerceptionPanel {...props} connected={false} />); expect(screen.queryByTestId('compass-needle')).not.toBeInTheDocument(); });
  it.each([['appearance_mismatch', '未找到外观与边缘一致的箭头'], ['shape_mismatch', '箭头形状与参考不匹配'], ['direction_ambiguous', '方向不明确'], ['unconfigured', '未配置参考箭头']])('translates rejection %s', (reason, label) => {
    setup({ observation: { mapId: 'm', profileRevision: 2, targetId: 't', image: 'frame', width: 200, height: 100, status: 'not_found', reason, candidates: [] } }); expect(screen.getByText(label)).toBeVisible();
  });
  it('cancels active region selection explicitly', async () => {
    setup(); let picked!: Promise<unknown>; act(() => { picked = useNavigationStore.getState().requestRoiPick(); });
    fireEvent.click(screen.getByRole('button', { name: '取消框选' })); await expect(picked).resolves.toBeNull();
  });
  it('confirms dropping dirty edits before reload', async () => {
    const { p } = setup({ dirty: true, error: '版本冲突', observation: null });
    fireEvent.click(screen.getByRole('button', { name: '放弃修改并重新加载' }));
    const dialog = await screen.findByRole('alertdialog'); fireEvent.click(dialog.querySelectorAll('button')[1]!);
    await waitFor(() => expect(p.reload).toHaveBeenCalledOnce());
  });
});
