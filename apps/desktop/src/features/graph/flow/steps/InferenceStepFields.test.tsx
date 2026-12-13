import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { InferenceStepFields } from './InferenceStepFields';
import { FlowStepIcon } from '../flow-step-icons';
import { DEFAULT_INFERENCE_PARAMS } from '@/lib/flow/flow-inference-params';
import { defaultModuleStep, flowModuleGroupsForDevice, flowStepTitle, isKnownFlowStepType } from '@/lib/flow/flow-step-meta';
import { flowPaneContextMenu } from '../flow-context-menu';

import { listModelComponents } from '@/lib/rpc/model-components';
vi.mock('@/lib/rpc/model-components', () => ({ listModelComponents: vi.fn() }));
beforeEach(() => vi.mocked(listModelComponents).mockResolvedValue({ root: '', components: [
  { id: 'douzero-int8', name: 'DouZero', version: '1', installed: true, running: false, sizeBytes: 0, path: '' },
  { id: 'custom', name: 'Custom', version: '1', installed: true, running: false, sizeBytes: 0, path: '' },
] }));
const labels = ['模型组件', 'JSON 输入', '结果变量', '超时 (ms)'];

describe('InferenceStepFields', () => {
  it('renders the fixed defaults without writing them on mount', async () => {
    const patch = vi.fn();
    render(<InferenceStepFields params={{}} onPatch={patch} />);
    await screen.findByRole('option', { name: 'DouZero · 1' });
    expect(screen.queryByText(/URL|模型 ID/)).not.toBeInTheDocument();
    for (const [index, value] of Object.values(DEFAULT_INFERENCE_PARAMS).entries()) {
      expect(screen.getByLabelText(labels[index]!)).toHaveValue(value);
    }
    expect(screen.getByLabelText('JSON 输入').tagName).toBe('TEXTAREA');
    expect(patch).not.toHaveBeenCalled();
    expect(screen.queryByText(/引擎|解析|不需要图像/)).not.toBeInTheDocument();
  });

  it('patches each field and keeps nested variable references and incomplete JSON as text', async () => {
    const patch = vi.fn();
    render(<InferenceStepFields params={{ ...DEFAULT_INFERENCE_PARAMS }} onPatch={patch} compact />);
    await screen.findByRole('option', { name: 'Custom · 1' });
    const values = {
      component: 'custom',
      input: '{"nested":[{"$var":"score"}]}',
      output: 'response',
      timeout_ms: 23000,
    };
    Object.entries(values).forEach(([key, value], index) => {
      fireEvent.change(screen.getByLabelText(labels[index]!), { target: { value } });
      expect(patch).toHaveBeenLastCalledWith({ [key]: value });
    });
    fireEvent.change(screen.getByLabelText('JSON 输入'), { target: { value: '{' } });
    expect(patch).toHaveBeenLastCalledWith({ input: '{' });
  });

  it('bounds timeout to the engine range and restores the default for empty input', async () => {
    const patch = vi.fn();
    render(<InferenceStepFields params={{}} onPatch={patch} />);
    await screen.findByRole('option', { name: 'DouZero · 1' });
    const timeout = screen.getByLabelText('超时 (ms)');
    expect(timeout).toHaveAttribute('min', '100');
    expect(timeout).toHaveAttribute('max', '60000');
    for (const [value, expected] of [['1', 100], ['0', 100], ['-10', 100], ['100000', 60000], ['123.9', 123], ['', 10000]] as const) {
      fireEvent.change(timeout, { target: { value } });
      expect(patch).toHaveBeenLastCalledWith({ timeout_ms: expected });
    }
  });

  it('disables every field and blocks patches when locked', async () => {
    const patch = vi.fn();
    render(<InferenceStepFields params={{}} onPatch={patch} disabled />);
    await screen.findByRole('option', { name: 'DouZero · 1' });
    for (const label of labels) {
      const field = screen.getByLabelText(label);
      expect(field).toBeDisabled();
      fireEvent.change(field, { target: { value: '123' } });
    }
    expect(patch).not.toHaveBeenCalled();
  });
});

describe('inference metadata', () => {
  it('registers palette/type/defaults for every target and creates independent params', () => {
    expect(isKnownFlowStepType('inference')).toBe(true);
    for (const kind of [undefined, 'android', 'emulator', 'ios', 'windows'] as const) {
      const entries = flowModuleGroupsForDevice(kind).flatMap((group) => group.items);
      const matches = entries.filter((item) => item.type === 'inference');
      expect(matches).toHaveLength(1);
      const module = matches[0]!;
      expect(module.label).toBe('本地模型');
      expect(module.defaultParams).toEqual(DEFAULT_INFERENCE_PARAMS);
      const step = defaultModuleStep(module, () => 'infer-1');
      expect(step).toEqual({ id: 'infer-1', type: 'inference', params: DEFAULT_INFERENCE_PARAMS });
      expect(step.params).not.toBe(module.defaultParams);
    }
  });

  it('summarizes model/result and exposes the shared context-menu entry and local CPU icon', () => {
    expect(flowStepTitle({ id: 'i', type: 'inference' })).toBe('本地模型 · douzero-int8 → inference_result');
    expect(flowStepTitle({ id: 'i', type: 'inference', params: { component: 'detector', output: 'result' } }))
      .toBe('本地模型 · detector → result');
    const pick = vi.fn();
    const menu = flowPaneContextMenu({ x: 0, y: 0 }, { x: 0, y: 0 }, pick, 'windows');
    const entry = menu.items.find((item) => item.label === '本地模型');
    expect(entry).toBeDefined();
    entry?.onSelect?.();
    expect(pick).toHaveBeenCalledWith(expect.objectContaining({ type: 'inference', defaultParams: DEFAULT_INFERENCE_PARAMS }));
    const { container } = render(<FlowStepIcon type="inference" />);
    expect(container.querySelector('.lucide-cpu')).not.toBeNull();
  });
});
