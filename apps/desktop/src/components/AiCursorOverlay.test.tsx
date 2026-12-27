import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { AiCursorOverlay } from '@/components/AiCursorOverlay';

const mocks = vi.hoisted(() => ({
  handler: null as ((event: { payload: Record<string, unknown> }) => void) | null,
}));

vi.mock('@tauri-apps/api/event', () => ({
  listen: vi.fn((_name: string, handler: (event: { payload: Record<string, unknown> }) => void) => {
    mocks.handler = handler;
    return Promise.resolve(() => undefined);
  }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve(undefined)) }));

beforeEach(() => {
  mocks.handler = null;
});

afterEach(() => { vi.useRealTimers(); });

describe('AI 光标叠加层', () => {
  it('动作脉冲结束后保留小箭头，不显示文字牌', async () => {
    vi.useFakeTimers();
    const view = render(<AiCursorOverlay />);
    await act(async () => Promise.resolve());
    act(() => {
      mocks.handler?.({ payload: { action: 'right_click', label: '右键', seq: 1 } });
    });

    expect(screen.queryByText('右键')).toBeNull();
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(view.container.querySelector('.ai-cursor-root')).toHaveAttribute('data-action', 'right_click');
    expect(view.container.querySelector('.ai-cursor-ring')).toBeInTheDocument();
    expect(view.container.querySelector('.ai-cursor-arrow')).toHaveAttribute('width', '22');
  });
});
