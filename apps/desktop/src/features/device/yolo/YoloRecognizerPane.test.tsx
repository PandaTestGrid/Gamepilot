/** AI 识别器面板（中间编辑器区）：标题/返回按钮/关闭语义。 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { YoloRecognizerPane } from '@/features/device/yolo/YoloRecognizerPane';
import { useUiStore } from '@/stores/ui.store';

vi.mock('@/features/device/yolo/YoloRecognizerEditor', () => ({
  YoloRecognizerEditor: ({
    header,
    onClose,
  }: {
    header: (dialog: unknown, tabs: React.ReactNode) => React.ReactNode;
    onClose: () => void;
  }) => (
    <div>
      {header(
        {
          ready: true,
          checkingComponent: false,
          deviceChip: { text: 'GPU', title: 'GPU 推理', dot: 'bg-confirmed' },
          headerStatus: 'GPU 推理',
          modelInfo: { model: 'yoloe-11s-seg.pt' },
        },
        <div role="tablist" aria-label="标注维度">
          <button role="tab" aria-selected="true">
            2D
          </button>
          <button role="tab" aria-selected="false">
            3D
          </button>
        </div>,
      )}
      <button type="button" data-testid="fake-save-close" onClick={onClose}>
        保存成功
      </button>
    </div>
  ),
}));

beforeEach(() => {
  useUiStore.setState({ aiEditor: null, aiEditorTabs: [] });
});

describe('AI 识别器中间面板', () => {
  it('标题仅显示 label，页签只剩 2D/3D，关闭用自带图标按钮', () => {
    render(<YoloRecognizerPane deviceId="dev-1" label="ai_12" />);

    expect(screen.getByTestId('yolo-recognizer-pane')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-recognizer-pane').className).toContain('h-full');
    expect(screen.getByText('ai_12')).toBeInTheDocument();
    expect(screen.queryByText('AI 识别 · ai_12')).toBeNull();
    expect(screen.queryByText('yoloe-11s-seg.pt')).toBeNull();
    expect(screen.getByTestId('ai-pane-back')).toHaveAttribute('aria-label', '关闭识别器');
    expect(screen.getByRole('tab', { name: '2D' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: '3D' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: '标注样本' })).not.toBeInTheDocument();
  });

  it('独立窗口里使用自绘标题栏控件（最小化/最大化/关闭窗口）', () => {
    window.history.replaceState({}, '', '/?pane=ai&device=dev-1');
    try {
      render(<YoloRecognizerPane deviceId="dev-1" label="ai_12" />);
      expect(screen.getByRole('button', { name: '最小化' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '最大化' })).toBeInTheDocument();
      expect(screen.getByTestId('ai-pane-back')).toHaveAttribute('aria-label', '关闭窗口');
    } finally {
      window.history.replaceState({}, '', '/');
    }
  });

  it('点「返回工作流」关闭面板（closeAiEditor）', async () => {
    useUiStore.setState({ aiEditor: { deviceId: 'dev-1', label: 'ai_12', root: '' } });
    const user = userEvent.setup();
    render(<YoloRecognizerPane deviceId="dev-1" label="ai_12" />);

    await user.click(screen.getByTestId('ai-pane-back'));
    expect(useUiStore.getState().aiEditor).toBeNull();
  });

  it('保存成功回调（onClose）同样关闭面板回工作流', async () => {
    useUiStore.setState({ aiEditor: { deviceId: 'dev-1', label: 'ai_12', root: '' } });
    const user = userEvent.setup();
    render(<YoloRecognizerPane deviceId="dev-1" label="ai_12" />);

    await user.click(screen.getByTestId('fake-save-close'));
    expect(useUiStore.getState().aiEditor).toBeNull();
  });
});
