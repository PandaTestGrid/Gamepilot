import { ReactFlowProvider } from '@xyflow/react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { FlowCanvas } from '../FlowCanvas';
import { FlowStepEditor } from '../FlowStepEditor';
import { DEFAULT_INFERENCE_PARAMS } from '@/lib/flow/flow-inference-params';
import * as workflowHooks from '@/lib/hooks/useLiveWorkflow';
import { useGraphStore } from '@/stores/graph.store';
import type { GraphData } from '@/types';

vi.mock('@/lib/rpc/model-components', () => ({ listModelComponents: vi.fn().mockResolvedValue({ components: [], root: '' }) }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(() => Promise.resolve({})) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));

const step = { id: 'infer', type: 'inference', params: { ...DEFAULT_INFERENCE_PARAMS } };
const graph: GraphData = {
  deviceId: '__script__', nodes: [], edges: [], recognizers: [], variables: [],
  activeNodeId: null, pendingNodeId: null,
  flow: { steps: [{ id: 'trigger', type: 'manual', params: {} }, step] },
};

afterEach(() => vi.restoreAllMocks());

describe('inference workflow surfaces', () => {
  it('renders fields in the canvas card and details and merges field edits with existing params', () => {
    vi.spyOn(workflowHooks, 'useCurrentWorkflowLive').mockReturnValue(false);
    const updateFlowStep = vi.fn().mockResolvedValue(undefined);
    const original = useGraphStore.getState().updateFlowStep;
    useGraphStore.setState({ updateFlowStep });
    try {
      render(<>
        <ReactFlowProvider><FlowCanvas graph={graph} /></ReactFlowProvider>
        <FlowStepEditor step={step} graph={graph} />
      </>);
      const card = document.querySelector('[data-flow-step-id="infer"]') as HTMLElement;
      expect(within(card).getByLabelText('JSON 输入')).toHaveValue('{}');
      fireEvent.change(within(card).getByLabelText('结果变量'), { target: { value: 'reply' } });
      expect(updateFlowStep).toHaveBeenLastCalledWith('infer', {
        params: { ...DEFAULT_INFERENCE_PARAMS, output: 'reply' },
      });
      const editor = screen.getByTestId('flow-step-editor');
      expect(within(editor).getByLabelText('模型组件')).toHaveValue(DEFAULT_INFERENCE_PARAMS.component);
      fireEvent.change(within(editor).getByLabelText('JSON 输入'), { target: { value: '{"x":1}' } });
      expect(updateFlowStep).toHaveBeenLastCalledWith('infer', {
        params: { ...DEFAULT_INFERENCE_PARAMS, input: '{"x":1}' },
      });
      expect(within(editor).queryByText(/URL|模型 ID/)).not.toBeInTheDocument();
      expect(within(editor).queryByText('此模块不需要图像配置。')).not.toBeInTheDocument();
    } finally {
      cleanup();
      useGraphStore.setState({ updateFlowStep: original });
    }
  });

  it('passes the live-workflow lock to native fields on both surfaces', () => {
    vi.spyOn(workflowHooks, 'useCurrentWorkflowLive').mockReturnValue(true);
    render(<>
      <ReactFlowProvider><FlowCanvas graph={graph} /></ReactFlowProvider>
      <FlowStepEditor step={step} graph={graph} />
    </>);
    expect(screen.getAllByTestId('inference-step-fields')).toHaveLength(2);
    for (const fields of screen.getAllByTestId('inference-step-fields')) {
      for (const field of within(fields).getAllByRole('textbox', { hidden: true })) expect(field).toBeDisabled();
      expect(within(fields).getByRole('spinbutton', { hidden: true })).toBeDisabled();
      expect(within(fields).getByRole('combobox', { hidden: true })).toBeDisabled();
    }
  });
});
