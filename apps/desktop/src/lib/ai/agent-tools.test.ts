/** AI 传来的 steps 清洗：去掉旧 `_out`、保证 id 唯一，画布能按顺序自动连线。 */
import { describe, expect, it } from 'vitest';

import {
  AGENT_TOOLS,
  balanceBlockStructure,
  buildAgentContext,
  directionVector,
  executeToolCall,
  toolControlsDevice,
  toolNeedsInputLock,
  sanitizeAiSteps,
  validateRecognizerRefs,
} from '@/lib/ai/agent-tools';
import { validateFlowSteps } from '@/lib/flow/flow-structure';
import type { GraphPayload } from '@/lib/rpc';
import { flowEdges } from '@/lib/flow/flow-edge-model';
import { useDeviceStore } from '@/stores/device.store';

describe('AI 工作流 steps 清洗', () => {
  it('去掉旧 _out/_pendingLink，重复 id 自动去重', () => {
    const steps = sanitizeAiSteps([
      { id: 't', type: 'manual', params: { _out: ['out>old'] } },
      { id: 'a', type: 'click', params: { _pendingLink: true } },
      { id: 'a', type: 'delay', params: {} },
      { type: 'key', params: {} },
    ]);

    expect(steps).toHaveLength(4);
    expect(steps.map((step) => step.id)).toEqual(['t', 'a', 'a_3', 's_4']);
    for (const step of steps) {
      expect(step.params?._out).toBeUndefined();
      expect(step.params?._pendingLink).toBeUndefined();
    }
    // 清洗后没有显式连线 → 画布按步骤顺序自动连线，至少触发器→下一步
    const edges = flowEdges(steps);
    expect(edges.length).toBeGreaterThan(0);
    expect(edges.some((edge) => edge.target === 't')).toBe(false);
  });

  it('常见错名映射到引擎类型（tap_template/click_image → click，press_key → key）', () => {
    const steps = sanitizeAiSteps([
      { id: 't', type: 'manual', params: {} },
      { id: 'a', type: 'tap_template', params: { template: '挑战按钮' } },
      { id: 'b', type: 'click_image', params: { image: '确定' } },
      { id: 'c', type: 'press_key', params: { key: 'back' } },
    ]);

    expect(steps.map((step) => step.type)).toEqual(['manual', 'click', 'click', 'key']);
    expect(steps[1]?.params).toMatchObject({ by: 'recognizer', rec: '挑战按钮' });
    expect(steps[2]?.params).toMatchObject({ by: 'recognizer', rec: '确定' });
    expect(steps[3]?.params).toMatchObject({ value: 'back' });
  });

  it('真的不认识的类型：报错并列出可用类型', () => {
    expect(() =>
      sanitizeAiSteps([
        { id: 't', type: 'manual' },
        { id: 'x', type: 'fly_to_moon' },
      ]),
    ).toThrow(/不认识的步骤类型/);
  });

  it('引用不存在的识别器：报错并给出可用标签与录制建议', () => {
    const steps = sanitizeAiSteps([
      { id: 't', type: 'manual', params: {} },
      { id: 'a', type: 'wait', params: { rec: '查看' } },
    ]);
    const graph = { recognizers: { 挑战: {} } } as unknown as GraphPayload;
    expect(() => validateRecognizerRefs(steps, graph)).toThrow(/不存在的识别器「查看」/);
    expect(() => validateRecognizerRefs(steps, graph)).toThrow(/当前可用识别器：挑战/);
  });

  it('块结构自动补齐：loopend 的 back 指向最近的 loop，缺失的 condend 自动补', () => {
    const steps = sanitizeAiSteps([
      { id: 't', type: 'manual', params: {} },
      { id: 'l', type: 'loop', params: { count: 3 } },
      { id: 'c', type: 'click', params: { rec: '挑战', by: 'recognizer' } },
      { id: 'le', type: 'loopend', params: {} },
      { id: 'cd', type: 'cond', params: { rec: '挑战' } },
      { id: 'stop', type: 'click', params: { rec: '挑战', by: 'recognizer' } },
    ]);
    const balanced = balanceBlockStructure(steps);
    expect(validateFlowSteps(balanced)).toBeNull();
    expect(balanced.find((step) => step.type === 'loopend')?.params?.back).toBe('l');
    expect(balanced.filter((step) => step.type === 'condend')).toHaveLength(1);
  });

  it('孤立的循环结束标记会被丢掉，不会再把整次写入打回', () => {
    const steps = sanitizeAiSteps([
      { id: 't', type: 'manual', params: {} },
      { id: 'le', type: 'loopend', params: { back: 'nothing' } },
    ]);
    expect(balanceBlockStructure(steps).filter((step) => step.type === 'loopend')).toHaveLength(0);
  });

  it('动作原语：WASD/八方向解析成摇杆向量，工具列表包含 analyze_screen/joystick_move', () => {
    expect(directionVector('w')).toEqual([0, -1]);
    expect(directionVector('wd')?.[0]).toBeCloseTo(Math.SQRT1_2);
    expect(directionVector('up_right')?.[1]).toBeCloseTo(-Math.SQRT1_2);
    expect(directionVector('左')).toBeNull();

    const names = AGENT_TOOLS.map((tool) => tool.function.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'set_scene',
        'analyze_screen',
        'joystick_move',
        'move_start',
        'move_update',
        'move_stop',
        'move_for',
        'turn_camera',
        'touch_screen',
        'run_background_task',
        'stop_background_task',
        'read_game_profile',
        'save_game_profile',
        'use_game_profile',
        'start_workflow_run',
        'stop_workflow_run',
        'read_run_status',
        'remember',
        'recall',
        'evaluate_workflow',
        'read_evaluations',
        'replay_last_run',
        'detect_stuck',
        'tap_and_verify',
        'recover_game',
        'type_text',
      ]),
    );
  });

  it('键盘工具已注册，输入执行需要设备锁，非法JSON不得当成空配置', async () => {
    expect(AGENT_TOOLS.map((tool) => tool.function.name)).toEqual(
      expect.arrayContaining(['configure_keyboard_mapping', 'keyboard_control']),
    );
    expect(toolControlsDevice('keyboard_control')).toBe(true);
    expect(toolControlsDevice('type_text')).toBe(true);
    expect(toolNeedsInputLock('type_text')).toBe(true);
    expect(toolControlsDevice('configure_keyboard_mapping')).toBe(false);
    for (const args of ['null', '[]', '1', '{']) {
      await expect(
        executeToolCall(
          {
            id: 'invalid',
            type: 'function',
            function: { name: 'configure_keyboard_mapping', arguments: args },
          },
          'full',
        ),
      ).rejects.toThrow(/JSON/);
    }
  });
  it('3D 运动原语需要控制权限，set_scene 只读也可用', () => {
    for (const name of ['move_start', 'move_update', 'move_stop', 'move_for', 'turn_camera']) {
      expect(toolControlsDevice(name)).toBe(true);
    }
    expect(toolControlsDevice('set_scene')).toBe(false);
  });
  it('停止类工具不需要设备输入锁，其他控制工具需要', () => {
    expect(toolNeedsInputLock('stop_workflow_run')).toBe(false);
    expect(toolNeedsInputLock('stop_background_task')).toBe(false);
    expect(toolNeedsInputLock('tap_screen')).toBe(true);
    expect(toolNeedsInputLock('start_workflow_run')).toBe(true);
    expect(toolNeedsInputLock('read_run_status')).toBe(false);
  });
  it('权限分级：只读拒绝控制/写工作流，控制拒绝写工作流', async () => {
    const tap = {
      id: 'c1',
      type: 'function' as const,
      function: { name: 'tap_screen', arguments: '{"x":0.1,"y":0.2}' },
    };
    const write = {
      id: 'c2',
      type: 'function' as const,
      function: { name: 'write_workflow', arguments: '{"steps":[]}' },
    };
    await expect(executeToolCall(tap, 'readonly')).rejects.toThrow(/只读/);
    await expect(executeToolCall(write, 'control')).rejects.toThrow(/控制/);
    const mapping = {
      ...write,
      function: { name: 'configure_keyboard_mapping', arguments: '{"buttons":[]}' },
    };
    const keyboard = {
      ...tap,
      function: { name: 'keyboard_control', arguments: '{"mode":"native","events":[]}' },
    };
    await expect(executeToolCall(mapping, 'readonly')).rejects.toThrow(/只读/);
    await expect(executeToolCall(mapping, 'control')).rejects.toThrow(/控制/);
    await expect(executeToolCall(keyboard, 'readonly')).rejects.toThrow(/只读/);
    const abort = new AbortController();
    abort.abort();
    await expect(executeToolCall(keyboard, 'full', abort.signal)).rejects.toThrow(/取消/);
  });

  it('系统提示按场景给技能目录：3D 不出现 2D 移动技能', async () => {
    const context = await buildAgentContext('角色怎么走位', '3d');
    expect(context).toContain('当前场景：3D');
    expect(context).toContain('【技能目录】');
    expect(context).toContain('持握移动');
    expect(context).not.toContain('2D 移动');
  });

  it('Windows 使用独立桌面提示，不注入游戏技能，并说明文字和新验证规则', async () => {
    useDeviceStore.setState({
      activeId: 'windows:42',
      devices: [
        {
          id: 'windows:42',
          name: '飞书',
          uri: 'Windows:///?hwnd=42&post=sync&strategy=uia',
          kind: 'windows',
          status: 'connected',
          resolution: [976, 623],
          fps: 10,
        },
      ],
    });
    const context = await buildAgentContext('给飞书发消息', 'unknown');
    expect(context).toContain('Windows 桌面应用助手');
    expect(context).toContain('UIA 控件表');
    expect(context).toContain('type_text');
    expect(context).toContain('不要调用或假想 back / home / recents');
    expect(context).not.toContain('【技能目录】');
    useDeviceStore.setState({ activeId: '', devices: [] });
  });
});
