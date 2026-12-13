import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openAiRecognizerEditor } from '@/lib/window/open-ai-editor';
import { useSessionStore } from '@/stores/session.store';
import { useUiStore } from '@/stores/ui.store';

describe('openAiRecognizerEditor', () => {
  beforeEach(() => {
    useUiStore.setState({ aiEditor: null, aiEditorTabs: [], aiEditorActive: false });
  });

  afterEach(() => {
    useUiStore.setState({ aiEditor: null, aiEditorTabs: [], aiEditorActive: false });
    useSessionStore.setState({ currentWorkflow: null });
    vi.unstubAllGlobals();
  });

  it('即使在 Tauri 环境也默认打开中间栏文档，而不是创建独立窗口', () => {
    vi.stubGlobal('__TAURI_INTERNALS__', {});
    useSessionStore.setState({
      currentWorkflow: {
        root: 'S:\\p\\甲\\二分测试',
        graphPath: 'S:\\p\\甲\\二分测试\\graph.json',
        nodes: 0,
        edges: 0,
        recognizers: 0,
        templates: 0,
      },
    });

    openAiRecognizerEditor('dev-1', 'ai_3');

    expect(useUiStore.getState().aiEditor).toEqual({
      deviceId: 'dev-1',
      label: 'ai_3',
      root: 'S:\\p\\甲\\二分测试',
    });
    expect(useUiStore.getState().aiEditorActive).toBe(true);
  });

  it('文档绑定到打开时的工作流：不同工作流里打开同名识别器是两份文档', () => {
    const workflow = (root: string) => ({
      root,
      graphPath: `${root}\\graph.json`,
      nodes: 0,
      edges: 0,
      recognizers: 0,
      templates: 0,
    });
    useSessionStore.setState({ currentWorkflow: workflow('S:\\p\\甲\\二分测试') });
    openAiRecognizerEditor('dev-1', null);
    useSessionStore.setState({ currentWorkflow: workflow('S:\\p\\甲\\战斗') });
    openAiRecognizerEditor('dev-1', null);

    const tabs = useUiStore.getState().aiEditorTabs;
    expect(tabs).toHaveLength(2);
    expect(tabs.map((tab) => tab.root)).toEqual(['S:\\p\\甲\\二分测试', 'S:\\p\\甲\\战斗']);
    expect(useUiStore.getState().aiEditor?.root).toBe('S:\\p\\甲\\战斗');
  });
});
