import { render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';

import { useAiCursor } from '@/lib/window/ai-cursor';
import { AiScreenCursor } from './AiScreenCursor';

afterEach(() => useAiCursor.setState({ cursor: null }));

it('按黑边内实际画面定位，只在受控设备显示', () => {
  useAiCursor.setState({ cursor: { deviceId: 'win', x: 0.25, y: 0.5, seq: 1, action: 'click' } });
  const box = { left: 50, top: 10, width: 800, height: 450 };
  const view = render(<AiScreenCursor deviceId="win" imageBox={box} />);
  expect(screen.getByTestId('ai-screen-cursor')).toHaveStyle({ left: '250px', top: '235px' });
  view.rerender(<AiScreenCursor deviceId="other" imageBox={box} />);
  expect(screen.queryByTestId('ai-screen-cursor')).toBeNull();
});
