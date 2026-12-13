/**
 * AI 识别器文档内容区：工作流/AI 文档标签放在中间栏自己的面板头里，
 * 和设备标签分开（不并到顶部工具栏）。
 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { AiDocumentPane } from '@/layout/ai/AiDocumentPane';
import { openPaneWindow } from '@/lib/window/windows';

vi.mock('@/features/graph/GraphTabs', () => ({
  GraphTabs: () => <div data-testid="doc-tabs" />,
}));
vi.mock('@/lib/window/windows', () => ({ openPaneWindow: vi.fn() }));
vi.mock('@/features/device/yolo/YoloRecognizerPane', () => ({
  YoloRecognizerPane: ({ deviceId, label }: { deviceId: string; label: string | null }) => (
    <div data-testid="ai-pane">
      {deviceId}/{label ?? '新建'}
    </div>
  ),
}));

describe('AI 识别器文档内容区', () => {
  it('面板头里有文档标签条，内容是编辑器本身', () => {
    render(<AiDocumentPane deviceId="dev-1" label="ai_3" />);

    expect(screen.getByTestId('doc-tabs')).toBeInTheDocument();
    expect(screen.getByTestId('ai-pane')).toHaveTextContent('dev-1/ai_3');
  });

  it('能像画面一样把 AI 识别弹到独立窗口', async () => {
    const user = userEvent.setup();
    render(<AiDocumentPane deviceId="dev-1" label="ai_3" />);

    await user.click(screen.getByRole('button', { name: '在独立窗口打开 AI 识别' }));
    expect(openPaneWindow).toHaveBeenCalledWith('ai', 'dev-1', 'ai_3');
  });

  it('退到后台（active=false）时只留编辑器内容，不重复路由标签条/独立窗口按钮', () => {
    render(<AiDocumentPane deviceId="dev-1" label="ai_3" active={false} />);

    expect(screen.getByTestId('ai-pane')).toBeInTheDocument();
    expect(screen.queryByTestId('doc-tabs')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '在独立窗口打开 AI 识别' })).not.toBeInTheDocument();
  });
});
