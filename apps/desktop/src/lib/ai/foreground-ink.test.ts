import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applyForegroundInk,
  foregroundTarget,
  parseInkToolArgs,
  recordForegroundTarget,
  resetForegroundInkState,
  runForegroundInkInstruction,
  runForegroundInkTool,
  setUserInkClearer,
} from './foreground-ink';
import { useAiInkStore } from '@/stores/aiInk.store';
import { useDeviceStore } from '@/stores/device.store';

function useDevice(id: string, uri: string, kind = 'windows'): void {
  useDeviceStore.setState({ activeId: id, devices: [{ id, uri, kind, status: 'connected' }] } as never);
}

beforeEach(() => {
  resetForegroundInkState();
  useAiInkStore.getState().clear();
  useDevice('windows:1', 'Windows:///?hwnd=1&post=global');
});

afterEach(() => {
  resetForegroundInkState();
  useAiInkStore.getState().clear();
  vi.restoreAllMocks();
});

describe('前景 AI 标注入口', () => {
  it('用目标窗口矩形把 0..1 坐标映射成覆盖层像素；Windows 无缩放时保持原始值', () => {
    recordForegroundTarget('windows:1', { x: 100, y: 60, width: 800, height: 600 });
    expect(foregroundTarget('windows:1')).toEqual({ x: 100, y: 60, width: 800, height: 600 });
    expect(applyForegroundInk('windows:1', { shape: 'label', x: 0.5, y: 0.5, text: '手机在这里' })).toMatchObject({ ok: true, marks: 1 });
    expect(useAiInkStore.getState().marks[0]).toMatchObject({
      kind: 'label', x: 500, y: 328, text: '手机在这里', bg: true,
    });
    expect(applyForegroundInk('windows:1', { shape: 'circle', cx: 0.5, cy: 0.5, r: 0.1, color: 'amber' })).toMatchObject({ ok: true });
    const circle = useAiInkStore.getState().marks[1];
    expect(circle).toMatchObject({ kind: 'stroke', color: '#ffb547' });
    expect(circle?.kind === 'stroke' ? circle.points[0] : null).toEqual([580, 328]);
  });

  it('macOS 目标矩形按屏幕点直接映射', () => {
    useDevice('macos:1', 'Mac:///?wid=2', 'remote');
    recordForegroundTarget('macos:1', { x: 40, y: 50, width: 400, height: 300 });
    expect(applyForegroundInk('macos:1', { shape: 'label', x: 0.5, y: 0.5, text: '这里' })).toEqual({ ok: true, marks: 1 });
    expect(useAiInkStore.getState().marks[0]).toMatchObject({ x: 240, y: 168 });
  });

  it('缺少目标矩形或参数无效时返回错误；无效目标不会被记录', () => {
    useDevice('android:1', 'Android:///?serial=1', 'android');
    expect(applyForegroundInk('android:1', { shape: 'circle', cx: 0.5, cy: 0.5, r: 0.1 })).toEqual({
      ok: false, message: '当前画面缺少窗口位置信息，无法在屏幕上标注',
    });
    recordForegroundTarget('windows:1', { x: 0, y: 0, width: 0, height: 100 });
    recordForegroundTarget('windows:1', { x: 'bad', y: 0, width: 10, height: 10 });
    expect(foregroundTarget('windows:1')).toBeNull();
    recordForegroundTarget('windows:1', { x: 0, y: 0, width: 100, height: 100 });
    expect(applyForegroundInk('windows:1', { shape: 'label', x: 0.5, y: 0.5, text: '  ' })).toMatchObject({ ok: false });
  });

  it('AI clear 同时清空 AI 标记并通过桥接清空用户手绘', () => {
    recordForegroundTarget('windows:1', { x: 0, y: 0, width: 100, height: 100 });
    const clearUser = vi.fn();
    setUserInkClearer(clearUser);
    applyForegroundInk('windows:1', { shape: 'pen', points: [[0.1, 0.1], [0.2, 0.2]] });
    expect(useAiInkStore.getState().marks).toHaveLength(1);
    expect(applyForegroundInk('windows:1', { shape: 'clear' })).toEqual({ ok: true });
    expect(useAiInkStore.getState().marks).toEqual([]);
    expect(clearUser).toHaveBeenCalledOnce();
  });

  it('解析实时 draw_on_screen 参数并回传 JSON；非法参数回错误 JSON', () => {
    recordForegroundTarget('windows:1', { x: 0, y: 0, width: 1000, height: 500 });
    expect(parseInkToolArgs('{"shape":"ellipse","cx":0.5,"cy":0.5,"rx":0.2,"ry":0.1,"angle":30,"color":"blue"}')).toEqual({
      shape: 'ellipse', cx: 0.5, cy: 0.5, rx: 0.2, ry: 0.1, angle: 30, color: 'blue',
    });
    expect(parseInkToolArgs('{"shape":"pen","points":[0.1,0.2,0.3,0.4]}')).toEqual({ shape: 'pen', points: [[0.1, 0.2], [0.3, 0.4]] });
    expect(() => parseInkToolArgs('{"shape":"pen","points":[0.1,0.2,0.3]}')).toThrow('扁平 points');
    expect(() => parseInkToolArgs('{"shape":"pen","points":[[2,0],[0.1,0.2]]}')).toThrow('points[0].x');
    expect(() => parseInkToolArgs('{"shape":"label","x":0.5,"y":0.5,"text":""}')).toThrow('text');
    expect(() => parseInkToolArgs('{"shape":"crayon"}')).toThrow('shape');
    expect(JSON.parse(runForegroundInkTool('windows:1', '{"shape":"circle","cx":0.5,"cy":0.5,"r":0.2}'))).toMatchObject({ status: 'ok', shape: 'circle', marks: 1 });
    expect(JSON.parse(runForegroundInkTool('windows:1', '{"shape":"pen","points":[[0.1,0.2],[0.3,0.4]]}'))).toMatchObject({ status: 'ok', shape: 'pen' });
    expect(useAiInkStore.getState().marks).toHaveLength(2);
    expect(JSON.parse(runForegroundInkTool('windows:1', '{"shape":"crayon"}'))).toMatchObject({ status: 'error' });
    expect(JSON.parse(runForegroundInkInstruction('windows:1', { shape: 'clear' }))).toMatchObject({ status: 'ok', shape: 'clear' });
    expect(useAiInkStore.getState().marks).toHaveLength(0);
  });
});
