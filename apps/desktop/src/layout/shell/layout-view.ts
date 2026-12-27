/**
 * 布局里的「面板显隐」状态：与比例（layout-specs）分开存。
 *
 * 自定义布局要同时记住两样：各栏比例 + 哪些面板开着。这里只做后者，
 * 并给出一份"默认视图"（恢复默认布局用）。
 */
import type { LayoutView } from '@/layout/shell/custom-layouts';
import { useUiStore } from '@/stores/ui.store';

export const DEFAULT_LAYOUT_VIEW: LayoutView = {
  leftPaneOpen: true,
  editorPaneOpen: true,
  rightPaneOpen: true,
  materialOpen: true,
  flowDockOpen: false,
  flowDockTab: 'console',
  dockOpen: false,
  dockTab: 'events',
};

export function currentLayoutView(): LayoutView {
  const state = useUiStore.getState();
  return {
    leftPaneOpen: state.leftPaneOpen,
    editorPaneOpen: state.editorPaneOpen,
    rightPaneOpen: state.rightPaneOpen,
    materialOpen: state.materialOpen,
    flowDockOpen: state.flowDockOpen,
    flowDockTab: state.flowDockTab,
    dockOpen: state.dockOpen,
    dockTab: state.dockTab,
  };
}

export function applyLayoutView(view: LayoutView): void {
  useUiStore.setState({
    leftPaneOpen: view.leftPaneOpen,
    editorPaneOpen: view.editorPaneOpen,
    rightPaneOpen: view.rightPaneOpen,
    materialOpen: view.materialOpen,
    flowDockOpen: view.flowDockOpen,
    flowDockTab: view.flowDockTab,
    dockOpen: view.dockOpen,
    dockTab: view.dockTab,
  });
}
