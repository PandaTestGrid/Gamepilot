import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TargetHeadingModule, type TargetHeadingModuleProps } from './TargetHeadingModule';
import { useFollowHeading } from '../../perception/use-follow-heading';
import type { PerceptionController } from '../../perception/use-perception';

vi.mock('../../perception/use-follow-heading', () => ({ useFollowHeading: vi.fn() }));

function controller(patch: Partial<PerceptionController> = {}): PerceptionController {
  const candidate = { sampleId: 'sample', score: .9, angle: 90, bbox: [0, 0, 1, 1] as const, center: [.5, .5] as const, tip: [1, .5] as const };
  return {
    profile: { version: 1, revision: 1, mapId: 'map', roi: [0, 0, 1, 1], activeTargetId: 'arrow', targets: [{ id: 'arrow', name: '箭头', samples: [{ id: 'sample', image: 'reference', width: 100, height: 100, polygon: [[0, 0], [1, 0], [0, 1]], center: [.5, .5], tip: [1, .5] }] }] },
    loading: false, saving: false, capturing: false, dirty: false, error: null, live: false, observing: false, editingFrame: null,
    observation: { mapId: 'map', profileRevision: 1, targetId: 'arrow', image: 'snapshot', width: 100, height: 100, status: 'matched', candidates: [candidate], selected: candidate },
    save: vi.fn(), reload: vi.fn(), detect: vi.fn(), toggleLive: vi.fn(), cancelLive: vi.fn(),
    prepareAndDetect: vi.fn(), prepareAndToggleLive: vi.fn(), beginAnnotation: vi.fn(), cancelAnnotation: vi.fn(),
    beginArrowReference: vi.fn().mockResolvedValue({ image: 'snapshot', width: 100, height: 100, targetId: 'arrow' }), replaceArrowReference: vi.fn(), completeArrowReference: vi.fn(), completeAndTestArrowReference: vi.fn(), setRoiAndCapture: vi.fn(),
    setRoi: vi.fn(), createTarget: vi.fn(), renameTarget: vi.fn(), selectTarget: vi.fn(), removeTarget: vi.fn(), addSample: vi.fn(), removeSample: vi.fn(),
    ...patch,
  };
}
function setup(patch: Partial<TargetHeadingModuleProps> = {}) {
  const props = { perception: controller(), ready: true, active: true, onPickRoi: vi.fn(), ...patch };
  return { props, ...render(<TargetHeadingModule {...props} />) };
}
function expand() { fireEvent.click(screen.getByText('配置方向感知')); }

beforeEach(() => vi.clearAllMocks());

describe('TargetHeadingModule', () => {
  it('uses the compact target inspector shell while preserving the embedded perception panel', () => {
    setup();
    expect(screen.getByRole('region', { name: '方向感知' })).toHaveClass('bg-canvas', 'border-b');
    expect(screen.getByRole('heading', { name: '方向感知' }).closest('header')).toHaveClass('h-5', 'bg-raised');
    expect(screen.getByRole('button', { name: '开启方向感知' })).toHaveClass('h-6', 'focus-visible:outline-brand');
    expect(screen.getByText('配置方向感知')).toHaveClass('min-h-5', 'bg-raised', 'focus-visible:outline-brand');
  });

  it('starts disabled and can start and stop independently without any target configuration', () => {
    const { props } = setup();
    const start = screen.getByRole('button', { name: '开启方向感知' });
    expect(start).toHaveAttribute('aria-pressed', 'false');
    expect(useFollowHeading).toHaveBeenLastCalledWith(props.perception, false);
    fireEvent.click(start);
    expect(screen.getByRole('button', { name: '停止方向感知' })).toHaveAttribute('aria-pressed', 'true');
    expect(useFollowHeading).toHaveBeenLastCalledWith(props.perception, true);
    fireEvent.click(screen.getByRole('button', { name: '停止方向感知' }));
    expect(useFollowHeading).toHaveBeenLastCalledWith(props.perception, false);
  });

  it.each([{ active: false }, { ready: false }, { editingBlocked: true }])('pauses enabled sensing for %j without discarding user intent', patch => {
    const { props, rerender } = setup();
    fireEvent.click(screen.getByRole('button', { name: '开启方向感知' }));
    rerender(<TargetHeadingModule {...props} {...patch} />);
    expect(useFollowHeading).toHaveBeenLastCalledWith(props.perception, false);
    expect(screen.getByRole('button', { name: '停止方向感知' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('已暂停')).toBeVisible();
    rerender(<TargetHeadingModule {...props} />);
    expect(useFollowHeading).toHaveBeenLastCalledWith(props.perception, true);
  });

  it('does not disable configuration or activation just because the workspace is inactive', () => {
    setup({ active: false });
    expect(screen.getByRole('button', { name: '开启方向感知' })).toBeEnabled();
    expand();
    expect(screen.getByRole('button', { name: '重新设置箭头' })).toBeEnabled();
    expect(screen.getByRole('button', { name: '重新测试' })).toBeEnabled();
  });

  it.each([{ ready: false }, { editingBlocked: true }])('blocks device actions for %j', patch => {
    setup(patch);
    expect(screen.getByRole('button', { name: '开启方向感知' })).toBeDisabled();
    expand();
    expect(screen.getByRole('button', { name: '重新设置箭头' })).toBeDisabled();
    expect(screen.getByRole('button', { name: '重新测试' })).toBeDisabled();
  });

  it('keeps configuration collapsed and a single compass visible after expansion', () => {
    setup();
    expect(screen.getByText('配置方向感知').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByRole('img', { name: '朝向指南针' })).toBeVisible();
    expand();
    expect(screen.getAllByRole('img', { name: '朝向指南针' })).toHaveLength(1);
    expect(screen.getByTestId('compass-needle')).toHaveAttribute('transform', 'rotate(90 72 72)');
  });

  it.each([
    { active: false }, { ready: false }, { editingBlocked: true },
    { perception: controller({ dirty: true }) }, { perception: controller({ error: '离线' }) },
    { perception: controller({ editingFrame: { image: 'edit', width: 100, height: 100, targetId: 'arrow' } }) },
    { perception: controller({ observation: null }) },
    { perception: controller({ observation: { ...controller().observation!, status: 'ambiguous' } }) },
    { perception: controller({ observation: { ...controller().observation!, selected: null } }) },
    { perception: controller({ observation: { ...controller().observation!, selected: { ...controller().observation!.selected!, angle: NaN } } }) },
  ])('does not display a stale or invalid heading for case %#', patch => {
    setup(patch);
    expect(screen.getByRole('img', { name: '朝向指南针' })).toBeVisible();
    expect(screen.queryByTestId('compass-needle')).not.toBeInTheDocument();
  });

  it('omits the compass when no saved samples exist and handles missing controllers', () => {
    const { props, rerender } = setup({ perception: controller({ profile: null }) });
    expect(screen.queryByRole('img', { name: '朝向指南针' })).not.toBeInTheDocument();
    rerender(<TargetHeadingModule {...props} perception={undefined} />);
    expect(screen.queryByRole('button', { name: '开启方向感知' })).not.toBeInTheDocument();
    expect(screen.queryByText('配置方向感知')).not.toBeInTheDocument();
  });

  it('forwards ROI picking and lets the controller own reference editing', async () => {
    const { props } = setup();
    expand();
    fireEvent.click(screen.getByRole('button', { name: '重新设置箭头' }));
    expect(props.onPickRoi).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: '重新测试' }));
    await waitFor(() => expect(props.perception.prepareAndDetect).toHaveBeenCalledOnce());
    expect(props.perception.beginAnnotation).not.toHaveBeenCalled();
  });
});
