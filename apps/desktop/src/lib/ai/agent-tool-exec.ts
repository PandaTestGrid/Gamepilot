/**
 * AI 工具的执行器：把模型给的 function call 落到「当前设备 / 当前工作流」上。
 *
 * 数据结构见 agent-tool-defs.ts；纯逻辑见 agent-tool-steps.ts；门面见 agent-tools.ts。
 */
import {
  deviceKey,
  deviceSwipe,
  deviceTouch,
  fetchFrameDataUrl,
  graphGet,
  graphSave,
  agentCancel,
  agentRun,
  agentTasks,
  recordTemplate,
  runEvidence,
  runStart,
  runStatus,
  runStop,
  workflowCreate,
  type GraphPayload,
} from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';
import { graphForDevice, useGraphStore } from '@/stores/graph.store';
import { useLibraryStore } from '@/stores/library.store';
import { validateFlowSteps } from '@/lib/flow/flow-structure';
import type { Scene } from '@/lib/ai/skills';
import { saveKeyboardMapping } from '@/lib/ai/keyboard-mapping';
import { runKeyboardControl } from '@/lib/ai/keyboard-control';
import { useAgentMemoryStore } from '@/stores/agentMemory.store';
import { useAgentSceneStore } from '@/stores/agentScene.store';
import { useGameProfileStore } from '@/stores/gameProfile.store';
import { useKeyboardMapStore } from '@/stores/keyboardMap.store';
import { useSessionStore } from '@/stores/session.store';

import type { ToolCall, ToolOutcome } from './agent-tool-defs';
import { angleVector, directionVector } from './agent-tool-motion';
import { balanceBlockStructure, sanitizeAiSteps, validateRecognizerRefs } from './agent-tool-steps';
import { asNumber, asText, sleep } from './agent-tool-utils';
import { CONTROL_TOOLS, WORKFLOW_TOOLS, type AgentToolPermission } from './agent-tool-permissions';


function activeDeviceId(): string {
  const id = useDeviceStore.getState().activeId;
  if (!id) {
    throw new Error('没有当前设备：先连接一台设备');
  }
  return id;
}


function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeAngle(value: unknown, fallback = 0): number {
  const number = asNumber(value, Number.NaN);
  if (!Number.isFinite(number)) {
    return fallback;
  }
  return ((number % 360) + 360) % 360;
}

function sceneOf(): Scene {
  return useAgentSceneStore.getState().scene;
}

interface MoveHold {
  deviceId: string;
  x: number;
  y: number;
  angle: number;
  strength: number;
  startedAt: number;
}

/** 当前是否有一次 move_start 还没 move_stop（跨工具调用的持续移动）。 */
let moveHold: MoveHold | null = null;

export function hasActiveHold(): boolean {
  return moveHold !== null;
}

/** 松开持续移动的手指（取消/结束会话兜底）。返回被释放的设备 id。 */
export async function releaseActiveHold(): Promise<string | null> {
  const hold = moveHold;
  if (!hold) {
    return null;
  }
  moveHold = null;
  try {
    await deviceTouch(hold.deviceId, 'up', hold.x, hold.y);
  } catch {
    // 设备断链时尽力而为，不能因此卡住会话
  }
  return hold.deviceId;
}

/** 摇杆目标点：中心 + 角度方向 × 半径 × 力度。 */
function joystickTarget(angle: number, strength: number): { readonly x: number; readonly y: number } {
  const { center, radius } = useKeyboardMapStore.getState();
  const [dx, dy] = angleVector(angle);
  return {
    x: clamp(center.x + dx * radius * strength, 0, 1),
    y: clamp(center.y + dy * radius * strength, 0, 1),
  };
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}') as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

async function refreshGraph(): Promise<void> {
  await useGraphStore.getState().refresh();
}

async function executeReadWorkflow(): Promise<ToolOutcome> {
  const graph = await graphGet();
  const steps = graph.flow?.steps ?? [];
  const recognizers = Object.keys(graph.recognizers ?? {});
  const content = JSON.stringify({ steps, recognizers }, null, 2);
  return {
    content,
    label: '读取当前工作流',
    detail: `${steps.length} 个模块 · ${recognizers.length} 个识别器`,
  };
}

async function executeWriteWorkflow(args: Record<string, unknown>): Promise<ToolOutcome> {
  const rawSteps = args.steps;
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    throw new Error('write_workflow 需要非空 steps 数组');
  }
  const steps = sanitizeAiSteps(rawSteps);
  const type = steps[0]?.type;
  if (!['manual', 'schedule', 'interval'].includes(type ?? '')) {
    throw new Error('第一步必须是触发器（manual / schedule / interval）');
  }
  const balanced = balanceBlockStructure(steps);
  const structureError = validateFlowSteps(balanced);
  if (structureError) {
    throw new Error(`工作流结构不完整：${structureError}。请按「工作流 DSL 规则」修正块标记后重试。`);
  }
  const graph = await graphGet();
  validateRecognizerRefs(balanced, graph);
  const next = {
    ...graph,
    flow: { steps: balanced as unknown as Record<string, unknown>[] },
  } as GraphPayload;
  await graphSave(next);
  await refreshGraph();
  return {
    content: `已更新当前工作流，共 ${balanced.length} 个模块：${balanced.map((step) => step.type).join(' → ')}`,
    label: '搭建工作流',
    detail: `${balanced.length} 个模块（画布已刷新并自动连线）`,
  };
}

async function executeCreateWorkflow(args: Record<string, unknown>): Promise<ToolOutcome> {
  const name = asText(args.name).trim();
  if (!name) {
    throw new Error('create_workflow 需要 name');
  }
  const result = await workflowCreate(name);
  await useLibraryStore.getState().refresh();
  await useSessionStore.getState().switchWorkflow(result.created);
  return {
    content: `已在当前工作区创建工作流「${name}」并切换过去：${result.created}`,
    label: '新建工作流',
    detail: name,
  };
}

async function executeCreateTemplate(args: Record<string, unknown>): Promise<ToolOutcome> {
  const label = asText(args.label).trim();
  const rect = args.rect;
  if (!label || !Array.isArray(rect) || rect.length !== 4) {
    throw new Error('create_template 需要 label 与 rect:[x,y,w,h]');
  }
  const deviceId = activeDeviceId();
  const result = await recordTemplate({
    deviceId,
    label,
    rect: rect.map((value) => Number(value)) as [number, number, number, number],
    threshold: 0.8,
    search: args.search === 'full' ? 'full' : 'region',
  });
  await refreshGraph();
  return {
    content: `已录制图像模板「${result.label}」，矩形 ${JSON.stringify(result.rect)}，搜索范围 ${result.search}`,
    label: '录制图像模板',
    detail: `${result.label} · ${result.search === 'full' ? '全屏' : '原区域'}`,
  };
}


export async function executeToolCall(
  call: ToolCall,
  permission: AgentToolPermission = 'full',
  signal?: AbortSignal,
): Promise<ToolOutcome> {
  if (signal?.aborted) throw new Error('工具已取消');
  const name = call.function.name;
  if (permission === 'readonly' && (CONTROL_TOOLS.has(name) || WORKFLOW_TOOLS.has(name))) {
    throw new Error(
      `当前是「只读」权限：${name} 会操作设备/修改工作流，已拒绝。切到「控制」或「完全权限」再试。`,
    );
  }
  if (permission === 'control' && WORKFLOW_TOOLS.has(name)) {
    throw new Error(`当前是「控制」权限：${name} 会修改工作流/模板，已拒绝。切到「完全权限」再试。`);
  }
  let args: Record<string, unknown>;
  if (name === 'configure_keyboard_mapping' || name === 'keyboard_control') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(call.function.arguments);
    } catch {
      throw new Error('键盘工具参数必须是有效JSON对象');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('键盘工具参数必须是JSON对象');
    args = parsed as Record<string, unknown>;
  } else args = parseArgs(call.function.arguments);
  switch (name) {
    case 'configure_keyboard_mapping':
      return { content: saveKeyboardMapping(args), label: '配置键盘映射', detail: '已保存游戏方案' };
    case 'keyboard_control':
      return {
        content: await runKeyboardControl(args, signal),
        label: '键盘控制',
        detail: args.mode === 'mapped' ? '映射触屏' : '原生键盘',
      };
    case 'set_subtask': {
      const title = asText(args.title).trim() || '子任务';
      const note = asText(args.note).trim();
      return {
        content: `当前子任务已切换为「${title}」${note ? `：${note}` : ''}`,
        label: `子任务：${title}`,
        detail: note || undefined,
        subtask: `${title}${note ? ` · ${note}` : ''}`,
      };
    }
    case 'capture_screen': {
      const deviceId = activeDeviceId();
      const image = await fetchFrameDataUrl(deviceId);
      if (!image) {
        throw new Error('当前设备还没有画面帧');
      }
      return { content: '已截取当前画面（图片随后附上）', label: '查看设备画面', image };
    }
    case 'analyze_screen': {
      const deviceId = activeDeviceId();
      const image = await fetchFrameDataUrl(deviceId);
      if (!image) {
        throw new Error('当前设备还没有画面帧');
      }
      const graph = graphForDevice(useGraphStore.getState(), deviceId);
      const device = useDeviceStore.getState().devices.find((item) => item.id === deviceId);
      const recognizers = (graph?.recognizers ?? []).map((item) => ({
        label: item.label,
        type: item.type,
        score: Number(item.score.toFixed(3)),
        threshold: item.threshold,
        hit: item.score >= item.threshold,
        state: item.state,
        roi: item.roi,
      }));
      const hits = recognizers.filter((item) => item.hit);
      const content = JSON.stringify(
        {
          device: device
            ? { name: device.name, kind: device.kind, status: device.status, resolution: device.resolution }
            : null,
          hits: hits.map((item) => item.label),
          recognizers,
        },
        null,
        2,
      );
      return {
        content,
        label: '分析画面',
        detail: `${hits.length}/${recognizers.length} 个识别命中`,
        image,
      };
    }
    case 'joystick_move': {
      const deviceId = activeDeviceId();
      const vector = directionVector(args.direction);
      if (!vector) {
        throw new Error('joystick_move 的 direction 无法识别（up/down/left/right/up_right… 或 w/a/s/d）');
      }
      const { center, radius } = useKeyboardMapStore.getState();
      const strength = Math.min(1, Math.max(0.1, asNumber(args.strength, 1)));
      const durationMs = Math.min(10_000, Math.max(50, asNumber(args.durationMs, 300)));
      const x = Math.min(1, Math.max(0, center.x + vector[0] * radius * strength));
      const y = Math.min(1, Math.max(0, center.y + vector[1] * radius * strength));
      await deviceTouch(deviceId, 'down', center.x, center.y);
      await deviceTouch(deviceId, 'move', x, y);
      await sleep(durationMs);
      await deviceTouch(deviceId, 'up', x, y);
      return {
        content: `已推摇杆 ${asText(args.direction)} ${durationMs}ms（力度 ${strength}）`,
        label: '推摇杆',
        detail: `${asText(args.direction)} · ${durationMs}ms`,
      };
    }
    case 'set_scene': {
      const scene = asText(args.scene);
      if (scene !== '2d' && scene !== '3d') {
        throw new Error("set_scene 的 scene 只能是 '2d' 或 '3d'");
      }
      const reason = asText(args.reason);
      useAgentSceneStore.getState().setScene(scene, reason);
      return {
        content: JSON.stringify({ ok: true, scene, reason, note: `后续技能只按 ${scene} 场景路由` }),
        label: '场景判定',
        detail: scene === '2d' ? '2D' : '3D',
      };
    }
    case 'move_start': {
      const deviceId = activeDeviceId();
      if (moveHold) {
        await releaseActiveHold();
      }
      const angle = normalizeAngle(args.angle);
      const strength = clamp(asNumber(args.strength, 1), 0.1, 1);
      const { center } = useKeyboardMapStore.getState();
      const target = joystickTarget(angle, strength);
      await deviceTouch(deviceId, 'down', center.x, center.y);
      await deviceTouch(deviceId, 'move', target.x, target.y);
      moveHold = { deviceId, x: target.x, y: target.y, angle, strength, startedAt: Date.now() };
      return {
        content: JSON.stringify({
          ok: true,
          scene: sceneOf(),
          angle,
          strength,
          hold: true,
          hint: '保持中：move_update 转向 / move_stop 松手；不要调用其他设备工具',
        }),
        label: `持续移动 ${Math.round(angle)}°`,
        detail: `${Math.round(angle)}° · 力度 ${strength}`,
      };
    }
    case 'move_update': {
      if (!moveHold) {
        throw new Error('没有进行中的移动：先 move_start，再 move_update');
      }
      const deviceId = activeDeviceId();
      if (moveHold.deviceId !== deviceId) {
        throw new Error('当前设备已切换：先 move_stop 结束上一台设备上的移动');
      }
      const angle = normalizeAngle(args.angle, moveHold.angle);
      const strength = clamp(asNumber(args.strength, moveHold.strength), 0.1, 1);
      const target = joystickTarget(angle, strength);
      await deviceTouch(deviceId, 'move', target.x, target.y);
      moveHold = { ...moveHold, x: target.x, y: target.y, angle, strength };
      return {
        content: JSON.stringify({
          ok: true,
          scene: sceneOf(),
          angle,
          strength,
          dtMs: Date.now() - moveHold.startedAt,
          hold: true,
        }),
        label: `调整移动 ${Math.round(angle)}°`,
        detail: `${Math.round(angle)}° · 力度 ${strength}`,
      };
    }
    case 'move_stop': {
      const hold = moveHold;
      if (!hold) {
        return {
          content: JSON.stringify({ ok: true, scene: sceneOf(), hold: false, note: '没有进行中的移动' }),
          label: '停止移动',
          detail: '未在移动',
        };
      }
      const deviceId = activeDeviceId();
      moveHold = null;
      await deviceTouch(hold.deviceId === deviceId ? deviceId : hold.deviceId, 'up', hold.x, hold.y);
      return {
        content: JSON.stringify({
          ok: true,
          scene: sceneOf(),
          hold: false,
          dtMs: Date.now() - hold.startedAt,
          angle: hold.angle,
          strength: hold.strength,
        }),
        label: '停止移动',
        detail: `${Math.round(hold.angle)}° · ${Math.round((Date.now() - hold.startedAt) / 1000)}s`,
      };
    }
    case 'move_for': {
      const deviceId = activeDeviceId();
      if (moveHold) {
        await releaseActiveHold();
      }
      const angle = normalizeAngle(args.angle);
      const strength = clamp(asNumber(args.strength, 1), 0.1, 1);
      const durationMs = clamp(asNumber(args.durationMs, 500), 50, 10_000);
      const { center } = useKeyboardMapStore.getState();
      const target = joystickTarget(angle, strength);
      const startedAt = Date.now();
      await deviceTouch(deviceId, 'down', center.x, center.y);
      await deviceTouch(deviceId, 'move', target.x, target.y);
      await sleep(durationMs);
      await deviceTouch(deviceId, 'up', target.x, target.y);
      return {
        content: JSON.stringify({
          ok: true,
          scene: sceneOf(),
          angle,
          strength,
          durationMs: Date.now() - startedAt,
          note: '位移未验证：用 capture_screen / 读数核对 Δ位置',
        }),
        label: `定量移动 ${Math.round(angle)}°`,
        detail: `${Math.round(angle)}° · ${durationMs}ms`,
      };
    }
    case 'turn_camera': {
      const deviceId = activeDeviceId();
      const dx = clamp(asNumber(args.dx, 0.1), -1, 1);
      const dy = clamp(asNumber(args.dy, 0), -1, 1);
      const startX = clamp(asNumber(args.startX, 0.72), 0, 1);
      const startY = clamp(asNumber(args.startY, 0.5), 0, 1);
      const scale = clamp(asNumber(args.scale, 1), 0.05, 1);
      const endX = clamp(startX + dx * scale, 0, 1);
      const endY = clamp(startY + dy * scale, 0, 1);
      const durationMs = clamp(asNumber(args.durationMs, 300), 50, 2000);
      const startedAt = Date.now();
      await deviceSwipe(deviceId, startX, startY, endX, endY, durationMs);
      return {
        content: JSON.stringify({
          ok: true,
          scene: sceneOf(),
          drag: { dx, dy },
          from: [startX, startY],
          to: [endX, endY],
          durationMs: Date.now() - startedAt,
          note: '方向因游戏而异：先小步验证，反了就反向并 remember',
        }),
        label: '转视角',
        detail: `${dx}, ${dy}`,
      };
    }
    case 'detect_stuck': {
      const deviceId = activeDeviceId();
      const before = await fetchFrameDataUrl(deviceId);
      await sleep(Math.min(10_000, Math.max(200, asNumber(args.waitMs, 1200))));
      const after = await fetchFrameDataUrl(deviceId);
      const stuck = Boolean(before && after && before === after);
      return {
        content: stuck
          ? '画面在等待期间完全没变化，疑似卡住；建议 recover_game 或检查弹窗'
          : '画面有变化，没有卡死',
        label: '卡死检测',
        detail: stuck ? '疑似卡住' : '正常',
        ...(after ? { image: after } : {}),
      };
    }
    case 'tap_and_verify': {
      const deviceId = activeDeviceId();
      const x = Math.min(1, Math.max(0, asNumber(args.x)));
      const y = Math.min(1, Math.max(0, asNumber(args.y)));
      const before = await fetchFrameDataUrl(deviceId);
      await useSessionStore.getState().tap(deviceId, x, y);
      await sleep(Math.min(10_000, Math.max(200, asNumber(args.waitMs, 800))));
      const after = await fetchFrameDataUrl(deviceId);
      const changed = Boolean(before && after && before !== after);
      return {
        content: changed
          ? `点击 (${x}, ${y}) 后画面有变化`
          : `点击 (${x}, ${y}) 后画面没变化（可能没点到/按钮禁用/加载慢）`,
        label: '点击验证',
        detail: changed ? '有反应' : '无反应',
        ...(after ? { image: after } : {}),
      };
    }
    case 'recover_game': {
      const deviceId = activeDeviceId();
      const preset = asText(args.preset) || 'back';
      try {
        await runStop(deviceId);
      } catch {
        // 没在跑也无所谓
      }
      await deviceKey(deviceId, preset === 'home' ? 'home' : 'back');
      await sleep(Math.min(10_000, Math.max(200, asNumber(args.waitMs, 1200))));
      if (preset === 'restart_run') {
        await runStart(deviceId);
      }
      const image = await fetchFrameDataUrl(deviceId);
      useAgentMemoryStore
        .getState()
        .remember('最近一次失败恢复', `${preset} @ ${new Date().toLocaleString()}`);
      return {
        content: `已执行恢复：${preset}${preset === 'restart_run' ? '（已重启工作流）' : ''}`,
        label: '失败恢复',
        detail: preset,
        ...(image ? { image } : {}),
      };
    }
    case 'touch_screen': {
      const deviceId = activeDeviceId();
      const phase = asText(args.phase);
      if (!['down', 'move', 'up'].includes(phase)) {
        throw new Error('touch_screen 的 phase 必须是 down/move/up');
      }
      const x = Math.min(1, Math.max(0, asNumber(args.x)));
      const y = Math.min(1, Math.max(0, asNumber(args.y)));
      await deviceTouch(deviceId, phase as 'down' | 'move' | 'up', x, y);
      return { content: `已触控 ${phase} (${x}, ${y})`, label: '触控', detail: `${phase} · ${x}, ${y}` };
    }
    case 'run_background_task': {
      const deviceId = activeDeviceId();
      const actions = args.actions;
      if (!Array.isArray(actions) || actions.length === 0) {
        throw new Error('run_background_task 需要非空 actions 数组');
      }
      const result = await agentRun({
        deviceId,
        actions: actions as never,
        repeat: Math.max(1, asNumber(args.repeat, 1)),
        intervalMs: Math.max(0, asNumber(args.intervalMs, 0)),
        maxDurationMs: Math.max(1000, asNumber(args.maxDurationMs, 600_000)),
        name: asText(args.name) || '后台任务',
      });
      return {
        content: `后台任务已启动：${result.taskId}（${actions.length} 个动作 × ${asNumber(args.repeat, 1)} 轮）`,
        label: '启动后台任务',
        detail: result.taskId,
      };
    }
    case 'stop_background_task': {
      const taskId = asText(args.taskId);
      const tasks = (await agentTasks()).tasks;
      const target = taskId
        ? tasks.find((task) => task.id === taskId)
        : tasks.find(
            (task) =>
              task.deviceId === useDeviceStore.getState().activeId &&
              (task.status === 'running' || task.status === 'queued'),
          );
      if (!target) {
        return { content: '没有找到可停止的后台任务', label: '停止后台任务', detail: '无' };
      }
      const result = await agentCancel(target.id);
      return {
        content: result.cancelled ? `已停止后台任务 ${target.id}` : `后台任务 ${target.id} 已结束`,
        label: '停止后台任务',
        detail: target.id,
      };
    }
    case 'read_game_profile': {
      const profile = useGameProfileStore.getState().active();
      return {
        content: profile ? JSON.stringify(profile, null, 2) : '当前没有启用的游戏档案',
        label: '读取游戏档案',
        detail: profile ? profile.name : '无',
      };
    }
    case 'save_game_profile': {
      const name = asText(args.name).trim();
      if (!name) {
        throw new Error('save_game_profile 需要 name');
      }
      const store = useGameProfileStore.getState();
      const existing = store.profiles.find((profile) => profile.name === name);
      const payload = {
        name,
        packageName: asText(args.packageName),
        note: asText(args.note),
        joystick: {
          centerX: Math.min(1, Math.max(0, asNumber(args.centerX, existing?.joystick.centerX ?? 0.18))),
          centerY: Math.min(1, Math.max(0, asNumber(args.centerY, existing?.joystick.centerY ?? 0.8))),
          radius: Math.min(0.4, Math.max(0.02, asNumber(args.radius, existing?.joystick.radius ?? 0.1))),
        },
      };
      if (existing) {
        store.update(existing.id, payload);
        store.setActive(existing.id);
      } else {
        store.add(payload);
      }
      return {
        content: `游戏档案「${name}」已保存并启用（摇杆 ${payload.joystick.centerX},${payload.joystick.centerY}，半径 ${payload.joystick.radius}）`,
        label: '保存游戏档案',
        detail: name,
      };
    }
    case 'use_game_profile': {
      const name = asText(args.name).trim();
      const store = useGameProfileStore.getState();
      const profile = store.profiles.find((item) => item.name === name);
      if (!profile) {
        throw new Error(`没有叫「${name}」的游戏档案；可先用 save_game_profile 保存`);
      }
      store.setActive(profile.id);
      return { content: `已启用游戏档案「${name}」`, label: '启用游戏档案', detail: name };
    }
    case 'remember': {
      const key = asText(args.key).trim();
      const value = asText(args.value).trim();
      if (!key || !value) {
        throw new Error('remember 需要 key 和 value');
      }
      useAgentMemoryStore.getState().remember(key, value);
      return { content: `已记住「${key}」`, label: '记住', detail: key };
    }
    case 'recall': {
      const notes = useAgentMemoryStore.getState().recall(asText(args.query));
      return {
        content:
          notes.length > 0
            ? JSON.stringify(
                notes.map((note) => ({ [note.key]: note.value })),
                null,
                2,
              )
            : '没有匹配的记忆',
        label: '回忆',
        detail: `${notes.length} 条`,
      };
    }
    case 'read_evaluations': {
      const evaluations = useAgentMemoryStore.getState().evaluations.slice(0, 10);
      return {
        content: evaluations.length > 0 ? JSON.stringify(evaluations, null, 2) : '还没有评测记录',
        label: '读取评测记录',
        detail: `${evaluations.length} 条`,
      };
    }
    case 'evaluate_workflow': {
      const deviceId = activeDeviceId();
      const runs = Math.min(5, Math.max(1, Math.round(asNumber(args.runs, 3))));
      const timeoutMs = Math.min(120_000, Math.max(1000, asNumber(args.timeoutMs, 20_000)));
      const results: { ok: boolean; ms: number; steps: number; error: string }[] = [];
      for (let index = 0; index < runs; index += 1) {
        const started = Date.now();
        await runStart(deviceId);
        let running = true;
        while (Date.now() - started < timeoutMs) {
          const status = await runStatus(deviceId);
          if (!status.running) {
            running = false;
            break;
          }
          await sleep(400);
        }
        if (running) {
          await runStop(deviceId);
          results.push({ ok: false, ms: Date.now() - started, steps: 0, error: '运行超时' });
          continue;
        }
        let evidence: Awaited<ReturnType<typeof runEvidence>> | null;
        try {
          evidence = await runEvidence(deviceId);
        } catch {
          evidence = null;
        }
        const steps = evidence?.evidence?.steps ?? [];
        const bad = steps.find((step) => /失败|超时|错误/.test(step.message));
        results.push({
          ok: !bad,
          ms: Date.now() - started,
          steps: steps.length,
          error: bad?.message ?? '',
        });
      }
      const success = results.filter((item) => item.ok).length;
      const avgMs = Math.round(results.reduce((total, item) => total + item.ms, 0) / results.length);
      useAgentMemoryStore.getState().addEvaluation({
        workflowRoot: '',
        runs,
        success,
        avgMs,
        results,
      });
      return {
        content: JSON.stringify({ runs, success, avgMs, results }, null, 2),
        label: '评测工作流',
        detail: `${success}/${runs} 成功 · 平均 ${avgMs}ms`,
      };
    }
    case 'replay_last_run': {
      const deviceId = activeDeviceId();
      await runStart(deviceId);
      return { content: '已开始回放当前工作流', label: '回放工作流' };
    }
    case 'start_workflow_run': {
      const deviceId = activeDeviceId();
      const stepId = asText(args.stepId);
      await runStart(deviceId, stepId || undefined);
      return { content: '已启动当前工作流快环', label: '启动快环', detail: stepId || '完整工作流' };
    }
    case 'stop_workflow_run': {
      const deviceId = activeDeviceId();
      await runStop(deviceId);
      return { content: '已停止快环工作流', label: '停止快环' };
    }
    case 'read_run_status': {
      const deviceId = activeDeviceId();
      const status = await runStatus(deviceId);
      let evidence: Awaited<ReturnType<typeof runEvidence>> | null;
      try {
        evidence = await runEvidence(deviceId);
      } catch {
        evidence = null;
      }
      const steps = (evidence?.evidence?.steps ?? []).slice(-12).map((step) => ({
        index: step.index,
        stepId: step.stepId,
        kind: step.kind,
        message: step.message,
        score: step.score,
        result: step.result,
      }));
      return {
        content: JSON.stringify(
          { running: status.running, workflows: status.runningWorkflowRoots, steps },
          null,
          2,
        ),
        label: '读取快环状态',
        detail: status.running ? '运行中' : '未运行',
      };
    }
    case 'read_workflow':
      return executeReadWorkflow();
    case 'write_workflow':
      return executeWriteWorkflow(args);
    case 'create_workflow':
      return executeCreateWorkflow(args);
    case 'create_template':
      return executeCreateTemplate(args);
    case 'tap_screen': {
      const deviceId = activeDeviceId();
      const x = asNumber(args.x);
      const y = asNumber(args.y);
      await useSessionStore.getState().tap(deviceId, x, y);
      return { content: `已点击 (${x}, ${y})`, label: '点击画面', detail: `${x}, ${y}` };
    }
    case 'swipe_screen': {
      const deviceId = activeDeviceId();
      await useSessionStore
        .getState()
        .swipe(
          deviceId,
          asNumber(args.fromX),
          asNumber(args.fromY),
          asNumber(args.toX, 1),
          asNumber(args.toY, 1),
          asNumber(args.durationMs, 300),
        );
      return { content: '已滑动', label: '滑动画面' };
    }
    case 'press_key': {
      const deviceId = activeDeviceId();
      const key = asText(args.key);
      await deviceKey(deviceId, key);
      return { content: `已发送按键 ${key}`, label: '按键', detail: key };
    }
    default:
      throw new Error(`未知工具：${name}`);
  }
}

/** 给模型的系统提示：当前工作区上下文（跨工作区一律不给）+ 场景路由 + 技能目录。 */
