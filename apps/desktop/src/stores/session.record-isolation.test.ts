import { beforeEach, expect, it, vi } from 'vitest';
import { toGraphData } from '@/lib/flow/graph-adapter';
import type { GraphPayload } from '@/lib/rpc';
import { SCRIPT_SCOPE, useGraphStore } from './graph.store';
import { useSessionStore } from './session.store';
import { useUiStore } from './ui.store';
import type { RecordDraft } from '@/types';
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => {})) }));
const root = 'S:/record-isolation';
const device = 'record-device';
const raw: GraphPayload = {
  version: 1, defaults: {}, nodes: [], edges: [],
  recognizers: { 工作台: { type: 'template', template: 'templates/工作台.png' }, region_3: { type: 'template', template: 'templates/region_3.png' } },
  flow: { steps: [
    { id: 'trigger', type: 'manual' },
    { id: 'old', type: 'click', params: { by: 'recognizer', rec: '工作台' } },
    { id: 'edited', type: 'click', params: { by: 'recognizer', rec: 'region_3' } },
  ] },
};
beforeEach(() => {
  invoke.mockReset();
  useSessionStore.getState().resetForEngineRestart();
  useSessionStore.setState({ currentWorkflow: { root, graphPath: `${root}/graph.json`, nodes: 0, edges: 0, recognizers: 2, templates: 2 }, ready: { [device]: true }, running: {}, runningWorkflowRoots: {}, frames: {} });
  useGraphStore.setState({ graphs: { [SCRIPT_SCOPE]: toGraphData(device, raw) }, raws: { [SCRIPT_SCOPE]: raw }, workflowSnapshots: {}, liveByDevice: {} });
  useUiStore.setState({ pendingFlowRecStepId: 'edited', pendingFlowRecSlot: null, pendingPolicyRec: null });
});
it('给不同名称的节点重新录制时，重名素材不能覆盖旧节点截图', async () => {
  const response = { ...raw, recognizers: { ...raw.recognizers, 工作台_2: { type: 'template', template: 'templates/工作台_2.png' } } };
  invoke.mockImplementation((_command: string, args: { method: string; params: { graph?: GraphPayload } }) => {
    if (args.method === 'record.template') return Promise.resolve({ label: '工作台_2', mode: 'template', graph: response });
    if (args.method === 'graph.save') return Promise.resolve(args.params.graph ?? response);
    return Promise.resolve(response);
  });
  const draft: RecordDraft = { rect: [0, 0, .2, .2], label: '工作台', threshold: .82, score: 1, asEnter: false, asActionTarget: false, search: 'region', targetMode: 'new', targetNodeId: null, newNodeId: 'unused', newNodeName: '' };
  await useSessionStore.getState().record(device, draft);
  const calls = invoke.mock.calls as [string, { method: string; params: { label?: string } }][];
  const call = calls.find(([, args]) => args.method === 'record.template');
  expect(call?.[1].params.label).toBe('工作台_2');
  expect(raw.recognizers?.工作台?.template).toBe('templates/工作台.png');
  const steps = useGraphStore.getState().graphs[SCRIPT_SCOPE]?.flow?.steps ?? [];
  expect(steps.find((step) => step.id === 'old')?.params?.rec).toBe('工作台');
  expect(steps.find((step) => step.id === 'edited')?.params?.rec).toBe('工作台_2');
});
