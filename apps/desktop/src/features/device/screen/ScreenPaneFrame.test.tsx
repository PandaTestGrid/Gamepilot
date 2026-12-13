import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { ViewportToolGroups } from './ScreenPaneFrame';

it('renders primary, secondary and display tools inline without a second overflow menu', () => {
  const action = vi.fn();
  render(<ViewportToolGroups
    primary={<button>控制</button>}
    actions={<button onClick={action}>OCR</button>}
    displays={<button>添加屏幕</button>}
  />);
  const tools = screen.getByTestId('screen-viewport-tools');
  expect(screen.getByRole('group', { name: '画面工具' })).toContainElement(screen.getByRole('button', { name: '控制' }));
  expect(screen.getByRole('button', { name: 'OCR' })).toBeInTheDocument();
  expect(screen.getByTestId('screen-viewport-displays')).toContainElement(screen.getByRole('button', { name: '添加屏幕' }));
  expect(screen.queryByRole('button', { name: '更多画面工具' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'OCR' }));
  expect(action).toHaveBeenCalledOnce();
  expect(tools).toHaveClass('absolute', 'top-2');
});

it('stops pointer, mouse and wheel events from leaking into the canvas', () => {
  const leak = vi.fn();
  render(
    <div
      onPointerDown={leak}
      onPointerMove={leak}
      onPointerUp={leak}
      onMouseDown={leak}
      onMouseMove={leak}
      onMouseUp={leak}
      onClick={leak}
      onDoubleClick={leak}
      onContextMenu={leak}
      onWheel={leak}
    >
      <ViewportToolGroups primary={<button>控制</button>} actions={<button>OCR</button>} displays={<button>屏幕</button>} />
    </div>,
  );
  const tools = screen.getByTestId('screen-viewport-tools');
  fireEvent.pointerDown(tools);
  fireEvent.pointerMove(tools);
  fireEvent.pointerUp(tools);
  fireEvent.mouseDown(tools);
  fireEvent.mouseMove(tools);
  fireEvent.mouseUp(tools);
  fireEvent.wheel(tools);
  expect(leak).not.toHaveBeenCalled();
});
