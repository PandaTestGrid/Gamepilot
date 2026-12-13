/**
 * 独立 AI 识别窗口：挂载时把 store 指到 URL 里的识别器；关闭（aiEditor 置空）时关窗。
 *
 * 回归：挂载第一轮 aiEditor 还是 null，直接"看到 null 就关窗"会导致窗口刚开就闪退。
 */
import { render, screen } from '@testing-library/react';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { AiStandalonePane } from '@/layout/ai/AiStandalonePane';
import { useUiStore } from '@/stores/ui.store';

const close = vi.fn(() => Promise.resolve());

vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({ close }),
}));

vi.mock('@/features/device/yolo/YoloRecognizerPane', () => ({
  YoloRecognizerPane: ({ label }: { label: string | null }) => (
    <div data-testid="ai-standalone-pane">{label ?? '新建'}</div>
  ),
}));

beforeEach(() => {
  close.mockClear();
  useUiStore.setState({ aiEditor: null, aiEditorTabs: [] });
});

describe('独立 AI 识别窗口', () => {
  it('挂载后不会自己关窗；用户关闭后才关', async () => {
    render(<AiStandalonePane deviceId="dev-1" label="ai_3" />);

    expect(screen.getByTestId('ai-standalone-pane')).toHaveTextContent('ai_3');
    expect(useUiStore.getState().aiEditor).toEqual({ deviceId: 'dev-1', label: 'ai_3', root: '' });
    expect(close).not.toHaveBeenCalled();

    await act(async () => {
      useUiStore.getState().closeAiEditor();
      await Promise.resolve();
    });

    expect(close).toHaveBeenCalledTimes(1);
  });
});
