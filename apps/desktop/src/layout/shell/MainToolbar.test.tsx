/**
 * 主工具栏（第二行）：设备标签 + 右侧模块入口（模型训练 / 目标跟随 / 地图）。
 *
 * 面板开关已经挪到最上面的自绘标题栏（`layout/PaneToggles.tsx`），
 * 引擎状态不再常驻显示（错误走右下角 toast）。
 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MainToolbar } from '@/layout/shell/MainToolbar';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';
import { useWorkspaceModeStore } from '@/stores/workspace-mode.store';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));
vi.mock('@/lib/window/windows', () => ({ openPaneWindow: vi.fn() }));

beforeEach(() => {
  useWorkspaceModeStore.setState({ mode: null });
  useUiStore.setState({ aiEditor: null, leftPaneOpen: true, rightPaneOpen: true, openWorkflowTabs: [] });
  useDeviceStore.setState({ activeId: 'dev-1', devices: [], gridView: false });
  useSessionStore.setState({ currentWorkflow: null });
});

vi.mock('@/lib/rpc/training-datasets', () => ({
  listTrainingDatasets: vi.fn(() => Promise.resolve({ datasets: [] })),
}));

describe('主工具栏', () => {
  it('模块入口不再重复出现在设备工具栏', () => {
    render(<MainToolbar />);
    expect(screen.queryByRole('button', { name: '模型训练' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '地图' })).not.toBeInTheDocument();
  });
  it('只有设备标签和它后面的「添加设备」，不重复面板开关与引擎状态', () => {
    render(<MainToolbar />);

    expect(screen.getByTestId('main-toolbar')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '添加设备' })).toBeInTheDocument();
    // 面板开关/引擎状态不在这行
    expect(screen.queryByRole('button', { name: '收起左侧栏' })).toBeNull();
    expect(screen.queryByText('引擎已就绪')).toBeNull();
  });

  it('工作流/文档标签不在这里（它们在中间栏面板头）', () => {
    useSessionStore.setState({
      currentWorkflow: {
        root: '/p/甲/斗技',
        graphPath: '/p/甲/斗技/graph.json',
        nodes: 0,
        edges: 0,
        recognizers: 0,
        templates: 0,
      },
    });
    useUiStore.setState({ openWorkflowTabs: ['/p/甲/斗技'] });
    render(<MainToolbar />);

    expect(screen.queryByText('斗技')).not.toBeInTheDocument();
    expect(screen.queryByTitle(/左右分屏/)).not.toBeInTheDocument();
  });
});
