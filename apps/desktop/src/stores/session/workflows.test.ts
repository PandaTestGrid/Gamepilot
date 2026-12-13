/**
 * 切工作流入口（session.switchWorkflow）：标签可能来自别的工作区，工作区列表只装当前工作区。
 * 这里守住"目录真没了才关标签、别的工作区先切工作区再切工作流"这条行为。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type RpcArgs = { method?: string; params?: Record<string, unknown> };
const invoke = vi.fn((_cmd: string, args?: RpcArgs): Promise<unknown> => {
  if (args?.method === 'project.set') {
    return Promise.resolve({
      root: typeof args.params?.dir === 'string' ? args.params.dir : '',
      graphPath: '',
      nodes: 0,
      edges: 0,
      recognizers: 0,
      templates: 0,
    });
  }
  return Promise.resolve({});
});
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string, args?: RpcArgs): Promise<unknown> => invoke(cmd, args),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(() => Promise.resolve(() => undefined)) }));

import { registerWorkflowCatalog } from '@/stores/session/library-access';
import { switchWorkflowAction } from '@/stores/session/workflows';
import { useUiStore } from '@/stores/ui.store';

function calls(method: string): Record<string, unknown>[] {
  return invoke.mock.calls
    .filter(([cmd, args]) => cmd === 'engine_rpc' && args?.method === method)
    .map(([, args]) => args?.params ?? {});
}

interface Stubs {
  readonly set: (patch: Record<string, unknown>) => void;
  readonly get: () => Record<string, unknown>;
  readonly sync: ReturnType<typeof vi.fn>;
  readonly error: () => string | null;
}

function makeStubs(): Stubs {
  const sync = vi.fn(() => Promise.resolve());
  let error: string | null = null;
  return {
    set: (patch) => {
      if (typeof patch.error === 'string') {
        error = patch.error;
      } else if (patch.error === null) {
        error = null;
      }
    },
    get: () => ({
      enterWorkflowSwitch: vi.fn(),
      leaveWorkflowSwitch: vi.fn(),
      syncCurrentWorkflow: sync,
    }),
    sync,
    error: () => error,
  };
}

beforeEach(() => {
  invoke.mockClear();
  useUiStore.setState({ openWorkflowTabs: [], startPageOpen: false, workflowSplitOpen: false });
});

describe('switchWorkflow：跨工作区标签与已删目录', () => {
  it('标签来自别的工作区：先切工作区，再把工作流切过去（create=false）', async () => {
    const switched: string[] = [];
    registerWorkflowCatalog({
      hasWorkflow: () => Promise.resolve(false),
      switchToWorkflowWorkspace: (root) => {
        switched.push(root);
        return Promise.resolve(true);
      },
    });
    const stubs = makeStubs();

    await switchWorkflowAction(stubs.set as never, stubs.get as never, '/wsB/行为树');

    expect(switched).toEqual(['/wsB/行为树']);
    expect(calls('project.set')).toEqual([{ dir: '/wsB/行为树', create: false }]);
    expect(useUiStore.getState().openWorkflowTabs).toContain('/wsB/行为树');
    expect(stubs.sync).toHaveBeenCalled();
    expect(stubs.error()).toBeNull();
  });

  it('工作流目录真被删：父目录不是已登记工作区 → 关标签并报错，不调 project.set', async () => {
    registerWorkflowCatalog({
      hasWorkflow: () => Promise.resolve(false),
      switchToWorkflowWorkspace: () => Promise.resolve(false),
    });
    useUiStore.setState({ openWorkflowTabs: ['/gone/旧行为树'] });
    const stubs = makeStubs();

    await switchWorkflowAction(stubs.set as never, stubs.get as never, '/gone/旧行为树');

    expect(calls('project.set')).toEqual([]);
    expect(stubs.error()).toContain('已被删除或不存在');
    expect(useUiStore.getState().openWorkflowTabs).not.toContain('/gone/旧行为树');
  });

  it('同工作区标签：不查工作区，直接切', async () => {
    const switchWorkspace = vi.fn(() => Promise.resolve(true));
    registerWorkflowCatalog({
      hasWorkflow: () => Promise.resolve(true),
      switchToWorkflowWorkspace: switchWorkspace,
    });
    const stubs = makeStubs();

    await switchWorkflowAction(stubs.set as never, stubs.get as never, '/wsA/斗技');

    expect(switchWorkspace).not.toHaveBeenCalled();
    expect(calls('project.set')).toEqual([{ dir: '/wsA/斗技', create: false }]);
    expect(stubs.error()).toBeNull();
  });
});
