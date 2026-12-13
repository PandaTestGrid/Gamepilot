/**
 * 控制台指令的历史 + 执行（底部命令输入框和「控制台」Tab 共用同一份）。
 *
 * 只做只读排查：发一条 RPC 看返回值，不提供"随手改图"的写命令。
 * 状态放 store 而不是 ConsolePane 组件里，是因为底部状态行的命令框
 * 和抽屉里的控制台是同一个控制台的两个入口（UE 的 Cmd 输入框也是这样）。
 */
import { create } from 'zustand';

import { devLog, rpc } from '@/lib/rpc';
import { useDeviceStore } from './device.store';

export interface ConsoleLine {
  readonly id: number;
  readonly kind: 'input' | 'ok' | 'error';
  readonly text: string;
}

interface ConsoleState {
  readonly lines: readonly ConsoleLine[];
  /** `name` + 原始 JSON 参数（空 = {}），自动补当前 deviceId */
  readonly run: (name: string, rawParams: string) => Promise<void>;
  /** 一行 "method {json}"，来自底部命令输入框 */
  readonly runLine: (line: string) => Promise<void>;
  readonly clear: () => void;
}

let nextId = 1;

function parseParams(raw: string): { params: Record<string, unknown> } | { error: string } {
  if (!raw.trim()) {
    return { params: {} };
  }
  try {
    return { params: JSON.parse(raw) as Record<string, unknown> };
  } catch (error) {
    return { error: `参数不是合法 JSON: ${String(error)}` };
  }
}

export const useConsoleStore = create<ConsoleState>((set, get) => ({
  lines: [],
  run: async (name, rawParams) => {
    const parsed = parseParams(rawParams);
    if ('error' in parsed) {
      set((state) => ({
        lines: [...state.lines.slice(-99), { id: nextId++, kind: 'error', text: parsed.error }],
      }));
      return;
    }
    const activeId = useDeviceStore.getState().activeId;
    let params = parsed.params;
    if (
      !('deviceId' in params) &&
      name !== 'engine.ping' &&
      name !== 'device.list' &&
      name !== 'project.get'
    ) {
      // 大多数方法都要 deviceId：不填就补当前设备，省得每次手打
      if (activeId) {
        params = { deviceId: activeId, ...params };
      }
    }
    set((state) => ({
      lines: [
        ...state.lines.slice(-99),
        { id: nextId++, kind: 'input', text: `${name} ${JSON.stringify(params)}` },
      ],
    }));
    try {
      const result = await rpc<unknown>(name, params);
      set((state) => ({
        lines: [
          ...state.lines.slice(-99),
          { id: nextId++, kind: 'ok', text: JSON.stringify(result, null, 2) },
        ],
      }));
      devLog(`控制台: ${name} 成功`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set((state) => ({
        lines: [...state.lines.slice(-99), { id: nextId++, kind: 'error', text: message }],
      }));
      devLog(`控制台: ${name} 失败 ${message}`);
    }
  },
  runLine: async (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }
    const space = trimmed.indexOf(' ');
    const name = space < 0 ? trimmed : trimmed.slice(0, space);
    const raw = space < 0 ? '' : trimmed.slice(space + 1);
    await get().run(name, raw);
  },
  clear: () => set({ lines: [] }),
}));
