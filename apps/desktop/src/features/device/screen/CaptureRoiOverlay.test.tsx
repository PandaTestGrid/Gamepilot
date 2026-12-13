import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { useNavigationStore } from '@/stores/navigation.store';
import { CaptureRoiOverlay } from './CaptureRoiOverlay';

afterEach(() => { cleanup(); useNavigationStore.setState({ captureOverlay: null, roiPickActive: false }); });
it('maps capture bounds into contained image, ignores other devices and does not intercept input', () => {
  useNavigationStore.setState({ captureOverlay: { deviceId: 'd', roi: [.1, .2, .5, .4] } });
  const { rerender } = render(<CaptureRoiOverlay deviceId="d" imageBox={{ left: 20, top: 30, width: 400, height: 200 }} />);
  expect(screen.getByLabelText('采集选区')).toHaveStyle({ left: '60px', top: '70px', width: '200px', height: '80px' });
  expect(screen.getByLabelText('采集选区')).toHaveClass('pointer-events-none', 'border-white');
  rerender(<CaptureRoiOverlay deviceId="other" imageBox={{ left: 0, top: 0, width: 400, height: 200 }} />);
  expect(screen.queryByLabelText('采集选区')).toBeNull();
});
