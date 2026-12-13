/** 右侧「操作模型」面板：启停 + 模型返回键位 + 键位规则。 */
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';

import { ActionModelPanel } from '@/layout/action-model/ActionModelPanel';
import { DEFAULT_ACTION_CONFIG, useActionModelStore } from '@/stores/actionModel.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';

beforeEach(() => {
  localStorage.clear();
  useActionModelStore.setState({
    config: DEFAULT_ACTION_CONFIG,
    running: false,
    paused: false,
    error: null,
    lastResult: null,
    lastImage: null,
    lastLatencyMs: null,
    lastWidth: 0,
    lastHeight: 0,
  });
  useGameProfileStore.setState({ profiles: [], activeId: null });
});

describe('操作模型面板', () => {
  it('停止时显示启动按钮', () => {
    render(<ActionModelPanel />);
    expect(screen.getByTestId('action-model-start')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '最近动作' })).toBeInTheDocument();
    expect(screen.getByText('尚未运行')).toBeInTheDocument();
  });

  it('展示送给模型的那一帧画面', () => {
    useActionModelStore.setState({ lastImage: 'data:image/jpeg;base64,AAAA' });
    render(<ActionModelPanel />);
    expect(screen.getByAltText('模型输入画面')).toHaveAttribute('src', 'data:image/jpeg;base64,AAAA');
    expect(screen.getByAltText('模型输入画面')).toHaveClass('max-h-[min(32vh,260px)]', 'object-contain');
    fireEvent.click(screen.getByRole('tab', { name: '最近动作' }));
    expect(screen.getByAltText('模型输入画面')).not.toBeVisible();
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'action-panel-actions');
  });

  it('运行中显示暂停与停止按钮', () => {
    useActionModelStore.setState({ running: true });
    render(<ActionModelPanel />);
    expect(screen.getByTestId('action-model-stop')).toBeInTheDocument();
    expect(screen.getByTestId('action-model-pause')).toBeInTheDocument();
  });

  it('点暂停后变成「继续」，再点恢复', () => {
    useActionModelStore.setState({ running: true, paused: false });
    render(<ActionModelPanel />);
    fireEvent.click(screen.getByTestId('action-model-pause'));
    expect(useActionModelStore.getState().paused).toBe(true);
    expect(screen.getByTestId('action-model-resume')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('action-model-resume'));
    expect(useActionModelStore.getState().paused).toBe(false);
  });

  it('展示模型返回的键位（6 步 × 33ms）', () => {
    useActionModelStore.setState({
      lastResult: {
        raw: '<|action_start|>1 2 0 ; W ; W J ; ; ; ;',
        action: '<|action_start|>1 2 0 ; W ; W J ;  ;  ;  ; <|action_end|>',
        mouse: [1, 2, 0],
        steps: [['W'], ['W', 'J'], [], [], [], []],
      },
    });
    render(<ActionModelPanel />);
    expect(screen.getByText('W J')).toBeInTheDocument();
    expect(screen.getByText('鼠标 1 2 0')).toBeInTheDocument();
    expect(screen.getByText('0ms')).toBeInTheDocument();
    expect(screen.getByText('165ms')).toBeInTheDocument();
  });

  it('面板里可以编辑任务/规则，写进 gameRules', () => {
    render(<ActionModelPanel />);
    fireEvent.change(screen.getByTestId('action-model-task'), { target: { value: '目标：清怪' } });
    expect(useActionModelStore.getState().config.gameRules).toBe('目标：清怪');
  });

  it('面板里可以直接切画质', () => {
    render(<ActionModelPanel />);
    const select = screen.getByTestId('action-model-panel-max-side');
    fireEvent.change(select, { target: { value: '640' } });
    expect(useActionModelStore.getState().config.maxSide).toBe(640);
  });

  it('显示本次帧分辨率与决策耗时', () => {
    useActionModelStore.setState({ lastLatencyMs: 1234, lastWidth: 640, lastHeight: 292 });
    render(<ActionModelPanel />);
    expect(screen.getByTestId('action-model-resolution')).toHaveTextContent('640×292');
    expect(screen.getByTestId('action-model-latency')).toHaveTextContent('1234 ms');
  });

  it('有当前游戏档案时显示键位规则', () => {
    useGameProfileStore.setState({
      profiles: [
        {
          id: 'p1',
          name: 'City Arena',
          packageName: '',
          note: '',
          joystick: { centerX: 0.2, centerY: 0.8, radius: 0.1 },
          buttons: [{ key: 'j', label: 'Normal attack', x: 0.9, y: 0.8 }],
        },
      ],
      activeId: 'p1',
    });
    render(<ActionModelPanel />);
    expect(screen.getByText(/- J -> Normal attack/)).toBeInTheDocument();
  });
});
