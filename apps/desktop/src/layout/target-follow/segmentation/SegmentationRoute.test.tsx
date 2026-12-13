import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { StandalonePane } from '@/layout/shell/StandalonePane';
vi.mock('./SegmentationPane', () => ({ SegmentationPane: ({ deviceId }: { deviceId: string }) => <div data-testid="segmentation-device">{deviceId}</div> }));
it('dispatches the standalone segmentation route with its device', () => {
  render(<StandalonePane pane="segmentation" deviceId="android:a" />);
  expect(screen.getByTestId('segmentation-device')).toHaveTextContent('android:a');
  expect(screen.queryByTestId('screen-viewport')).not.toBeInTheDocument();
});
