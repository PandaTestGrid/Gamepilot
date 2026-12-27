import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { ScreenRunLabel } from './ScreenRunLabel';
import { useDeviceStore } from '@/stores/device.store';
import { useSessionStore } from '@/stores/session.store';
import type { DeviceRuntime } from '@/types';

const PHONE: DeviceRuntime = {
  id: 'dev-a',
  name: 'V2307A',
  kind: 'android',
  uri: 'Android:///?serial=V2307A',
  resolution: [1080, 2400],
  fps: 30,
  status: 'connected',
};
const TABLET: DeviceRuntime = { ...PHONE, id: 'dev-b', name: 'Pad' };
const OPEN_PROJECT = {
  root: '/p/甲/123',
  graphPath: '/p/甲/123/workflow.json',
  nodes: 0,
  edges: 0,
  recognizers: 0,
  templates: 0,
};

describe('画面功能区左侧：当前 / 运行中的工作流名字', () => {
  beforeEach(() => {
    useDeviceStore.setState({ devices: [PHONE, TABLET], activeId: PHONE.id });
    useSessionStore.setState({ runningWorkflowRoots: {}, currentWorkflow: null });
  });

  it('空闲且没有打开工作流时不显示', () => {
    const { container } = render(<ScreenRunLabel />);
    expect(container).toBeEmptyDOMElement();
  });

  it('空闲时显示当前打开的工作流名字作为标题', () => {
    useSessionStore.setState({ currentWorkflow: OPEN_PROJECT });
    render(<ScreenRunLabel />);
    const label = screen.getByTestId('screen-title-label');
    expect(label).toHaveTextContent('123');
    expect(label).toHaveAttribute('title', '/p/甲/123');
  });

  it('正在跑时显示工作流名字（和运行中标记），不再显示空闲标题', () => {
    useSessionStore.setState({
      currentWorkflow: OPEN_PROJECT,
      runningWorkflowRoots: { [PHONE.id]: ['/p/甲/斗技'] },
    });
    render(<ScreenRunLabel />);
    const label = screen.getByTestId('screen-run-label');
    expect(label).toHaveTextContent('运行中');
    expect(label).toHaveTextContent('斗技');
    expect(label).toHaveAttribute('title', 'V2307A · 运行中 · 斗技');
    expect(screen.queryByTestId('screen-title-label')).toBeNull();
  });

  it('同一台设备跑多份时都列出来', () => {
    useSessionStore.setState({
      runningWorkflowRoots: {
        [PHONE.id]: ['/p/甲/斗技', '/p/甲/百鬼'],
      },
    });
    render(<ScreenRunLabel />);
    expect(screen.getByTestId('screen-run-label')).toHaveTextContent('斗技、百鬼');
  });

  it('只显示当前设备在跑的工作流；当前设备空闲时退回当前打开的工作流名字', () => {
    useSessionStore.setState({
      currentWorkflow: OPEN_PROJECT,
      runningWorkflowRoots: { [TABLET.id]: ['/p/乙/御魂'] },
    });
    render(<ScreenRunLabel />);
    expect(screen.queryByTestId('screen-run-label')).toBeNull();
    expect(screen.getByTestId('screen-title-label')).toHaveTextContent('123');
  });
});