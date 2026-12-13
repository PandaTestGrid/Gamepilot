/** AI 识别器面板（中间编辑器区）：标题/返回按钮/关闭语义。 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { YoloRecognizerPane } from '@/features/device/YoloRecognizerPane';
import { useUiStore } from '@/stores/ui.store';

vi.mock('@/features/device/YoloRecognizerEditor', () => ({
  YoloRecognizerEditor: ({
    header,
    onClose,
  }: {
    header: (dialog: unknown) => React.ReactNode;
    onClose: () => void;
  }) => (
    <div>
      {header({
        ready: true,
        checkingComponent: false,
        deviceChip: { text: 'GPU', title: 'GPU 推理', dot: 'bg-confirmed' },
        headerStatus: 'GPU 推理',
        modelInfo: { model: 'yoloe-11s-seg.pt' },
      })}
      <button type="button" data-testid="fake-save-close" onClick={onClose}>
        保存成功
      </button>
    </div>
  ),
}));

beforeEach(() => {
  useUiStore.setState({ aiEditor: null });
});

describe('AI 识别器中间面板', () => {
  it('渲染标题「AI 识别 · label」、模型 chip 与返回工作流按钮', () => {
    render(<YoloRecognizerPane deviceId="dev-1" label="ai_12" />);

    expect(screen.getByTestId('yolo-recognizer-pane')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-recognizer-pane').className).toContain('h-full');
    expect(screen.getByText('AI 识别 · ai_12')).toBeInTheDocument();
    expect(screen.getByText('yoloe-11s-seg.pt')).toBeInTheDocument();
    expect(screen.getByTestId('ai-pane-back')).toHaveTextContent('返回工作流');
  });

  it('点「返回工作流」关闭面板（closeAiEditor）', async () => {
    useUiStore.setState({ aiEditor: { deviceId: 'dev-1', label: 'ai_12' } });
    const user = userEvent.setup();
    render(<YoloRecognizerPane deviceId="dev-1" label="ai_12" />);

    await user.click(screen.getByTestId('ai-pane-back'));
    expect(useUiStore.getState().aiEditor).toBeNull();
  });

  it('保存成功回调（onClose）同样关闭面板回工作流', async () => {
    useUiStore.setState({ aiEditor: { deviceId: 'dev-1', label: 'ai_12' } });
    const user = userEvent.setup();
    render(<YoloRecognizerPane deviceId="dev-1" label="ai_12" />);

    await user.click(screen.getByTestId('fake-save-close'));
    expect(useUiStore.getState().aiEditor).toBeNull();
  });
});
