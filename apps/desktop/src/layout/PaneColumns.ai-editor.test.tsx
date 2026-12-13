/** 中间栏：aiEditor 状态时渲染 AI 识别面板，否则工作流画布；切设备自动关闭。 */
import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PaneColumns } from '@/layout/PaneColumns';
import { useDeviceStore } from '@/stores/device.store';
import { useUiStore } from '@/stores/ui.store';

vi.mock('react-resizable-panels', () => ({
  Group: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  Separator: () => <div />,
  usePanelRef: () => ({
    current: { expand: vi.fn(), collapse: vi.fn(), isCollapsed: () => false },
  }),
}));
vi.mock('@/layout/useLayoutGroup', () => ({
  useLayoutGroup: () => ({ defaultLayout: {}, onLayoutChanged: vi.fn(), groupRef: { current: null } }),
}));
vi.mock('@/features/device/ScreenPane', () => ({ ScreenPane: () => <div data-testid="screen-pane" /> }));
vi.mock('@/features/graph/GraphPane', () => ({ GraphPane: () => <div data-testid="graph-pane" /> }));
vi.mock('@/features/device/YoloRecognizerPane', () => ({
  YoloRecognizerPane: ({ label }: { label: string | null }) => (
    <div data-testid="ai-pane">{label}</div>
  ),
}));
vi.mock('@/layout/RightColumn', () => ({ RightColumn: () => <div data-testid="right-column" /> }));

beforeEach(() => {
  useUiStore.setState({ aiEditor: null });
  useDeviceStore.setState({ activeId: 'dev-1' });
});

describe('中间栏 AI 编辑器', () => {
  it('没有 aiEditor 时渲染工作流画布', () => {
    render(<PaneColumns />);
    expect(screen.getByTestId('graph-pane')).toBeInTheDocument();
    expect(screen.queryByTestId('ai-pane')).not.toBeInTheDocument();
  });

  it('aiEditor 属于当前设备时中间渲染 AI 识别面板', () => {
    useUiStore.setState({ aiEditor: { deviceId: 'dev-1', label: 'ai_12' } });
    render(<PaneColumns />);
    expect(screen.getByTestId('ai-pane')).toHaveTextContent('ai_12');
    expect(screen.queryByTestId('graph-pane')).not.toBeInTheDocument();
  });

  it('设备切换后自动关闭旧设备的 AI 面板，回到工作流', async () => {
    useUiStore.setState({ aiEditor: { deviceId: 'dev-1', label: 'ai_12' } });
    useDeviceStore.setState({ activeId: 'dev-2' });
    render(<PaneColumns />);

    await waitFor(() => expect(useUiStore.getState().aiEditor).toBeNull());
    expect(screen.queryByTestId('ai-pane')).not.toBeInTheDocument();
    expect(screen.getByTestId('graph-pane')).toBeInTheDocument();
  });
});
