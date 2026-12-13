import { useEffect } from 'react';
import { render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { TargetDepthPanel } from './TargetDepthPanel';

const lifecycle = vi.hoisted(() => ({ mount: vi.fn(), unmount: vi.fn(), activate: vi.fn(), release: vi.fn() }));
vi.mock('../depth/DepthPreview', () => ({ DepthPreview: ({ deviceId, active }: { deviceId: string; active: boolean }) => {
  useEffect(() => { lifecycle.mount(deviceId); return () => { lifecycle.unmount(deviceId); }; }, [deviceId]);
  useEffect(() => { if (!active) return; lifecycle.activate(deviceId); return () => { lifecycle.release(deviceId); }; }, [deviceId, active]);
  return <div data-testid="depth-content"><button type="button" disabled={!active}>开始深度预览</button>{deviceId}</div>;
} }));
beforeEach(() => vi.clearAllMocks());

it('renders one inline depth viewport without a second header or open gate', () => {
  render(<TargetDepthPanel deviceId="d" active disabled={false} />);
  const panel = screen.getByRole('region', { name: '深度预览面板' });
  expect(panel).toContainElement(screen.getByTestId('depth-content'));
  expect(lifecycle.mount).toHaveBeenCalledExactlyOnceWith('d');
  expect(screen.getAllByRole('button')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: '开启深度预览' })).not.toBeInTheDocument();
  expect(panel.querySelector('header')).toBeNull();
  expect(panel.className).not.toMatch(/absolute|fixed/);
});

it('keeps the viewport mounted and delegates availability cleanup to depth preview', () => {
  const view = render(<TargetDepthPanel deviceId="d" active disabled={false} />);
  view.rerender(<TargetDepthPanel deviceId="d" active={false} disabled={false} />);
  expect(lifecycle.release).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('button')).toBeDisabled();
  expect(screen.getByTestId('depth-content')).toBeInTheDocument();
  view.rerender(<TargetDepthPanel deviceId="d" active disabled={false} />);
  view.rerender(<TargetDepthPanel deviceId="d" active disabled />);
  expect(lifecycle.release).toHaveBeenCalledTimes(2);
  expect(screen.getByRole('button')).toBeDisabled();
  expect(lifecycle.mount).toHaveBeenCalledTimes(1);
  view.rerender(<TargetDepthPanel deviceId="d" active disabled={false} />);
  view.unmount();
  expect(lifecycle.release).toHaveBeenCalledTimes(3);
  expect(lifecycle.unmount).toHaveBeenCalledExactlyOnceWith('d');
});
