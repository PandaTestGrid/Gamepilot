/** 策略编辑器入口回归：策略属于主编辑区，不再混入底部调试抽屉。 */
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import type { RefObject } from 'react';
import type { PanelImperativeHandle } from 'react-resizable-panels';

import { BottomDock } from '@/layout/shell/BottomDock';
import { useDeviceStore } from '@/stores/device.store';
import { useEventStore } from '@/stores/event.store';
import { useLogStore } from '@/stores/log.store';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

function fakePanelRef(): RefObject<PanelImperativeHandle | null> {
  const handle = {
    collapse: () => undefined,
    expand: () => undefined,
    resize: () => undefined,
    getSize: () => ({ asPercentage: 0, inPixels: 260 }),
  };
  return { current: handle as unknown as PanelImperativeHandle };
}

beforeEach(() => {
  useUiStore.setState({ dockTab: 'events', dockOpen: false });
  useDeviceStore.setState({ devices: [], activeId: '', gridView: false });
  useEventStore.setState({ events: {}, filter: 'all', seq: 0 });
  useLogStore.setState({ entries: [], minLevel: 'debug' });
  useSessionStore.setState({
    frames: {},
    links: {},
    running: {},
    ready: {},
    error: null,
    currentWorkflow: null,
  });
});

describe('策略面板挂载', () => {
  it('底部调试抽屉不再展示策略入口', () => {
    render(<BottomDock panelRef={fakePanelRef()} />);
    expect(screen.queryByRole('button', { name: '策略' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '事件流' })).toBeInTheDocument();
  });
});
