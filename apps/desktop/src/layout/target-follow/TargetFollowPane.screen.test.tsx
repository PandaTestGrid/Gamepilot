import { act, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSessionStore } from '@/stores/session.store';
import { TargetFollowPane } from './TargetFollowPane';
import type { PerceptionController } from '../perception/use-perception';

function perceptionController(): PerceptionController {
  return {
    profile: null, loading: false, saving: false, dirty: false, error: null,
    observation: null, live: false, observing: false, capturing: false, editingFrame: null,
    save: vi.fn(), reload: vi.fn(), detect: vi.fn(), toggleLive: vi.fn(), cancelLive: vi.fn(),
    beginAnnotation: vi.fn(), beginArrowReference: vi.fn(), cancelAnnotation: vi.fn(),
    prepareAndDetect: vi.fn(), prepareAndToggleLive: vi.fn(), replaceArrowReference: vi.fn(),
    setRoiAndCapture: vi.fn(), completeArrowReference: vi.fn(), completeAndTestArrowReference: vi.fn(), setRoi: vi.fn(), createTarget: vi.fn(), renameTarget: vi.fn(), selectTarget: vi.fn(),
    removeTarget: vi.fn(), addSample: vi.fn(), removeSample: vi.fn(),
  };
}
const annotationFrame = () => ({ image: 'data:image/png;base64,ARROW', width: 100, height: 100, targetId: 'arrow' });
vi.mock('./depth/DepthPreview', () => ({ DepthPreview: () => <div data-testid="depth-content" /> }));
const state = vi.hoisted(() => ({ host: null as HTMLElement | null }));
vi.mock('@/features/device/screen/screen-portal-host', () => ({ useScreenPortalHost: (id: string | null) => id ? state.host : null }));
vi.mock('./config/use-target-follow', () => ({ useTargetFollow: () => ({ busy: false, snapshot: null, error: '', stop: vi.fn(), start: vi.fn() }) }));
beforeEach(() => {
  state.host = null;
  useSessionStore.setState({ ready: { d: true }, frames: { d: { imageUrl: 'blob:live', index: 1, ts: 1, resolution: [800, 450], node: null, pending: null, tick: 1, fps: 30, captureMs: 1, detections: [] } } });
});
it('routes the complete depth module only to its independent depthHost', () => {
  const liveHost = document.createElement('div');
  const depthHost = document.createElement('div');
  document.body.append(liveHost, depthHost); state.host = liveHost;
  const view = render(<TargetFollowPane deviceId="d" depthHost={depthHost} />);
  expect(within(view.container).getByRole('checkbox', { name: '跟随时使用避障' })).toBeInTheDocument();
  expect(within(view.container).queryByRole('button', { name: '开启深度预览' })).not.toBeInTheDocument();
  expect(within(depthHost).queryByRole('button', { name: '开启深度预览' })).not.toBeInTheDocument();
  expect(within(depthHost).getByTestId('depth-content')).toBeInTheDocument();
  expect(within(liveHost).queryByTestId('depth-content')).not.toBeInTheDocument();
  const preview = within(depthHost).getByTestId('depth-content');
  view.rerender(<TargetFollowPane deviceId="d" depthHost={depthHost} active={false} />);
  expect(within(depthHost).getByTestId('depth-content')).toBe(preview);
  expect(within(depthHost).getByTestId('depth-content')).toBeInTheDocument();
  view.unmount(); liveHost.remove(); depthHost.remove();
});

it('waits for a pending depth host without rendering over the live screen or configuration', () => {
  const liveHost = document.createElement('div'); document.body.append(liveHost); state.host = liveHost;
  const view = render(<TargetFollowPane deviceId="d" depthHost={null} />);
  expect(screen.queryByRole('region', { name: '深度预览面板' })).not.toBeInTheDocument();
  expect(screen.queryByTestId('depth-content')).not.toBeInTheDocument();
  expect(within(view.container).getByRole('checkbox', { name: '跟随时使用避障' })).toBeInTheDocument();
  expect(within(liveHost).getByLabelText('目标跟随画面')).toBeInTheDocument();
  view.unmount(); liveHost.remove();
});

it('never restores a duplicate preview when the left screen is unavailable', () => {
  render(<TargetFollowPane deviceId="d" />);
  expect(screen.getByRole('button', { name: '框选目标标记' })).toBeDisabled();
  expect(screen.queryByLabelText('目标跟随画面')).not.toBeInTheDocument();
  expect(screen.queryByRole('img', { name: '目标跟随实时画面' })).not.toBeInTheDocument();
});
it('leaves shared route annotations alone while inactive and after a later target switch', async () => {
  const host = document.createElement('div'); document.body.append(host); state.host = host;
  const perception = perceptionController();
  const view = render(<TargetFollowPane deviceId="d" active={false} perception={perception} />);
  const editing = { ...perception, editingFrame: annotationFrame() };
  view.rerender(<TargetFollowPane deviceId="d" active={false} perception={editing} />);
  await act(async () => { await Promise.resolve(); });
  expect(perception.cancelAnnotation).not.toHaveBeenCalled();
  view.rerender(<TargetFollowPane deviceId="d" perception={editing} />);
  state.host = null;
  view.rerender(<TargetFollowPane deviceId="d" perception={editing} />);
  await act(async () => { await Promise.resolve(); });
  expect(perception.cancelAnnotation).not.toHaveBeenCalled();
  view.unmount(); host.remove();
});

it('keeps the inline direction editor without a live-screen portal host', async () => {
  const perception = perceptionController();
  const view = render(<TargetFollowPane deviceId="d" perception={perception} />);
  const editing = { ...perception, editingFrame: annotationFrame() };
  view.rerender(<TargetFollowPane deviceId="d" perception={editing} />);
  await act(async () => { await Promise.resolve(); });
  expect(perception.cancelAnnotation).not.toHaveBeenCalled();
  expect(screen.getByTestId('perception-inline-reference')).toBeInTheDocument();
  expect(screen.getAllByRole('application', { name: '箭头设置画面', hidden: true })).toHaveLength(1);
  expect(screen.queryByLabelText('目标跟随画面')).not.toBeInTheDocument();
});
it.each(['inactive', 'disconnected'] as const)('cancels target-owned annotation on %s', async reason => {
  const host = document.createElement('div'); document.body.append(host); state.host = host;
  const perception = perceptionController();
  const view = render(<TargetFollowPane deviceId="d" perception={perception} />);
  const editing = { ...perception, editingFrame: annotationFrame() };
  view.rerender(<TargetFollowPane deviceId="d" perception={editing} />);
  expect(perception.cancelAnnotation).not.toHaveBeenCalled();
  if (reason === 'disconnected') act(() => useSessionStore.setState({ ready: { d: false } }));
  view.rerender(<TargetFollowPane deviceId="d" active={reason !== 'inactive'} perception={editing} />);
  await waitFor(() => expect(perception.cancelAnnotation).toHaveBeenCalledOnce());
  view.unmount(); host.remove();
});

it('portals only while target mode is active and removes escaped content when hidden', async () => {
  const host = document.createElement('div'); document.body.append(host); state.host = host;
  const view = render(<TargetFollowPane deviceId="d" />);
  expect(host.querySelector('[aria-label="目标实时预览"]')).not.toBeNull();
  expect(host.querySelector('img')).toBeNull();
  view.rerender(<TargetFollowPane deviceId="d" active={false} />);
  await waitFor(() => expect(host).toBeEmptyDOMElement());
  view.unmount(); host.remove();
});
