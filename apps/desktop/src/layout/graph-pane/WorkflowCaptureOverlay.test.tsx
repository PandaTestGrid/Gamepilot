import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { captureNavFrameMock } = vi.hoisted(() => ({
  captureNavFrameMock: vi.fn<(deviceId: string) => Promise<{ image: string; width: number; height: number }>>(),
}));

vi.mock('@/lib/rpc', async (importOriginal) => {
  // eslint-disable-next-line @typescript-eslint/consistent-type-imports
  const actual = await importOriginal<typeof import('@/lib/rpc')>();
  return {
    ...actual,
    captureNavFrame: captureNavFrameMock,
  };
});

import { useDeviceStore } from '@/stores/device.store';
import { useUiStore } from '@/stores/ui.store';

import { WorkflowCaptureOverlay } from './WorkflowCaptureOverlay';

describe('独立工作流窗口的截图录制', () => {
  beforeEach(() => {
    captureNavFrameMock.mockReset();
    captureNavFrameMock.mockResolvedValue({
      image: 'data:image/png;base64,AAAA',
      width: 1000,
      height: 500,
    });
    useDeviceStore.setState({
      devices: [
        {
          id: 'dev-a',
          name: '设备 A',
          kind: 'android',
          status: 'connected',
          uri: 'android:dev-a',
          resolution: [1000, 500],
        } as never,
      ],
      activeId: 'dev-a',
    });
    useUiStore.setState({
      draft: null,
      recordMode: 'marquee',
      recordKind: 'template',
      pendingFlowRecStepId: 'step-1',
      pendingFlowRecSlot: null,
      pendingFlowClickRegionStepId: null,
      pendingFlowClickCoordStepId: null,
      pendingFlowSwipeStepId: null,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    useUiStore.setState({ draft: null, recordMode: 'off', pendingFlowRecStepId: null });
  });

  it('截图加载后在图上拖框会生成草稿，覆盖层不关闭', async () => {
    render(<WorkflowCaptureOverlay workflowRoot="/wf-a" deviceId="dev-a" mode="marquee" />);

    await screen.findByAltText('当前画面截图');
    const stage = screen.getByTestId('workflow-capture-stage');
    stage.getBoundingClientRect = () =>
      ({
        x: 0,
        y: 0,
        left: 0,
        top: 0,
        right: 1000,
        bottom: 500,
        width: 1000,
        height: 500,
        toJSON: () => ({}),
      });
    await act(async () => {
      fireEvent(window, new Event('resize'));
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    });
    fireEvent.pointerDown(stage, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(stage, { clientX: 500, clientY: 300, pointerId: 1 });
    fireEvent.pointerUp(stage, { clientX: 500, clientY: 300, pointerId: 1 });

    await waitFor(() => expect(useUiStore.getState().draft).not.toBeNull());
    const draft = useUiStore.getState().draft;
    expect(draft?.resolution).toEqual([1000, 500]);
    expect(draft?.rect[0]).toBeCloseTo(0.1, 3);
    expect(draft?.rect[1]).toBeCloseTo(0.2, 3);
    expect(draft?.rect[2]).toBeCloseTo(0.4, 3);
    expect(draft?.rect[3]).toBeCloseTo(0.4, 3);
    expect(screen.getByTestId('workflow-capture-overlay')).toBeInTheDocument();
  });
});
