import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { DryRunOverlay } from '@/features/device/screen/DryRunOverlay';
import { useDryRunStore } from '@/stores/dryRun.store';

beforeEach(() => {
  useDryRunStore.setState({ enabled: true, markers: {} });
});

describe('演练预览浮层', () => {
  it('显示当前设备的演练标签与落点', () => {
    useDryRunStore.getState().mark({ deviceId: 'dev-1', label: '点击', x: 0.5, y: 0.5 });
    render(<DryRunOverlay deviceId="dev-1" imageBox={null} />);

    expect(screen.getByTestId('dry-run-overlay')).toBeInTheDocument();
    expect(screen.getByText('演练：点击')).toBeInTheDocument();
    expect(screen.queryByRole('img')).toBeNull();
  });

  it('关闭演练或没有该设备落点时不显示', () => {
    useDryRunStore.getState().mark({ deviceId: 'dev-1', label: '点击', x: 0.5, y: 0.5 });
    const { rerender } = render(<DryRunOverlay deviceId="dev-2" imageBox={null} />);
    expect(screen.queryByTestId('dry-run-overlay')).toBeNull();

    useDryRunStore.setState({ enabled: false });
    rerender(<DryRunOverlay deviceId="dev-1" imageBox={null} />);
    expect(screen.queryByTestId('dry-run-overlay')).toBeNull();
  });
});
