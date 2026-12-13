/**
 * 画布「重新布局」：清 localStorage 摆位，让 FlowCanvas 回到默认网格。
 *
 * 与 store 解耦：由 ui.store 以 \createFlowCanvasActions(set, get)\ 组装。
 */
import { clearStoredPositions, storeStepPositions } from '@/lib/flow/node-positions';
import { gridPositionsForSteps } from '@/lib/flow/flow-layout';
import { flowNodeSizeLookup, measureFlowNodesFromDom } from '@/lib/flow/flow-node-size';
import { SCRIPT_SCOPE, useGraphStore } from '@/stores/graph.store';

import type { UIGet, UISet, UiState } from './types';

export function createFlowCanvasActions(
  set: UISet,
  _get: UIGet,
): Pick<UiState, 'relayoutFlowCanvas'> {
  return {
  relayoutFlowCanvas: () => {
    clearStoredPositions();
    const steps = useGraphStore.getState().graphs[SCRIPT_SCOPE]?.flow?.steps ?? [];
    if (steps.length > 0) {
      // 按画布上卡片的真实高度排：条件卡片有几行条件就有多高，写死行距会压住下面的分支
      storeStepPositions(gridPositionsForSteps(steps, flowNodeSizeLookup(measureFlowNodesFromDom())));
    }
    set((state) => ({ flowRelayoutGeneration: state.flowRelayoutGeneration + 1 }));
  },

  };
}
