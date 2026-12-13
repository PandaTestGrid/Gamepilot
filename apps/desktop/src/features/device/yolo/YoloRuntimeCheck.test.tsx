/** 「运行时判定」面板：状态/原因文案、已存参数摘要、试跑按钮与结果/错误。 */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { YoloRuntimeCheck } from '@/features/device/yolo/YoloRuntimeCheck';
import type {
  YoloRuntimeLive,
  YoloRuntimeProbe,
  YoloRuntimeReason,
  YoloRuntimeSpec,
  YoloRuntimeState,
} from '@/lib/rpc';

const SPEC: YoloRuntimeSpec = {
  threshold: 0.3,
  imgsz: 640,
  tile: false,
  tileSize: 640,
  classes: ['小绿蛙'],
  roi: null,
  search: 'region',
};

const LIVE: YoloRuntimeLive = {
  label: 'AI 1',
  exists: true,
  enabled: true,
  state: 'confirmed',
  score: 0.93,
  reason: 'hit',
  frameIndex: 1234,
  resultFrame: 1220,
  lagFrames: 14,
  frameAgeMs: 35,
  vote: 2,
  spec: SPEC,
};

const PROBE: YoloRuntimeProbe = {
  label: 'AI 1',
  dets: Array.from({ length: 8 }, () => ({ class: '小绿蛙', conf: 0.95, bbox: [0, 0, 10, 10] as const })),
  ms: 45.2,
  inferMs: 40.1,
  queueMs: 5.1,
  device: 'cuda',
  width: 904,
  height: 1600,
  frameIndex: 1234,
  frameAgeMs: 12.4,
  pausedRuntimeMs: 3000,
  spec: SPEC,
};

function renderCheck(patch: {
  label?: string | null;
  live?: YoloRuntimeLive | null;
  liveError?: string | null;
  probing?: boolean;
  probeResult?: YoloRuntimeProbe | null;
  probeError?: string | null;
  canProbe?: boolean;
  onProbe?: () => void;
} = {}) {
  return render(
    <YoloRuntimeCheck
      label={patch.label === undefined ? 'AI 1' : patch.label}
      live={patch.live === undefined ? LIVE : patch.live}
      liveError={patch.liveError ?? null}
      probing={patch.probing ?? false}
      probeResult={patch.probeResult ?? null}
      probeError={patch.probeError ?? null}
      canProbe={patch.canProbe ?? true}
      onProbe={patch.onProbe ?? vi.fn()}
    />,
  );
}

describe('YoloRuntimeCheck', () => {
  it('没有 label（未保存）只显示一行提示，不出现试跑按钮', () => {
    renderCheck({ label: null, live: null });
    expect(screen.getByText('运行时判定')).toBeInTheDocument();
    expect(screen.getByTestId('yolo-runtime-unsaved')).toHaveTextContent('保存识别器后可看运行时判定');
    expect(screen.queryByTestId('yolo-runtime-probe')).not.toBeInTheDocument();
  });

  it('三种状态：稳定 / 待确认 / 未命中，并带分数', () => {
    const cases: ReadonlyArray<[YoloRuntimeState, string]> = [
      ['confirmed', '稳定'],
      ['pending', '待确认'],
      ['idle', '未命中'],
    ];
    for (const [state, text] of cases) {
      const { unmount } = renderCheck({
        live: { ...LIVE, state, reason: state === 'confirmed' ? 'hit' : 'no_hit' },
      });
      expect(screen.getByTestId('yolo-runtime-state')).toHaveTextContent(`${text} · 0.93`);
      unmount();
    }
  });

  it.each<[YoloRuntimeReason, string, YoloRuntimeState]>([
    ['hit', '命中', 'confirmed'],
    ['no_hit', '未命中', 'idle'],
    ['stale', '结果过期', 'idle'],
    ['preview_hold', '预览让路', 'pending'],
    ['unavailable', '组件未就绪', 'pending'],
    ['no_image', '没有画面', 'idle'],
    ['disabled', '已关闭', 'pending'],
    ['not_loaded', '未加载', 'pending'],
    ['skip', '等待生效', 'pending'],
    ['idle', '等待画面', 'idle'],
  ])('原因 %s → 括号补「%s」', (reason, text, state) => {
    renderCheck({ live: { ...LIVE, reason, state } });
    const line = screen.getByTestId('yolo-runtime-state');
    if (reason === 'hit') {
      expect(line).toHaveTextContent('稳定 · 0.93');
      expect(line.textContent).not.toContain('（');
      return;
    }
    expect(line).toHaveTextContent(text);
    expect(line.textContent).toContain(`（${text}）`);
  });

  it('第二行显示已保存参数摘要：阈值两位小数、分块关、ROI 无、类别数', () => {
    renderCheck({
      live: {
        ...LIVE,
        spec: { ...SPEC, threshold: 0.3, imgsz: 640, tile: false, classes: ['a', 'b', 'c', 'd', 'e'] },
      },
    });
    expect(screen.getByTestId('yolo-runtime-spec')).toHaveTextContent(
      '已存 0.30 · 640 · 分块关 · ROI 无 · 类别 5',
    );
  });

  it('分块开启写块大小，ROI 存在写「ROI 有」', () => {
    renderCheck({
      live: {
        ...LIVE,
        spec: { ...SPEC, tile: true, tileSize: 960, roi: [0.1, 0.1, 0.8, 0.7], classes: [] },
      },
    });
    expect(screen.getByTestId('yolo-runtime-spec')).toHaveTextContent(
      '已存 0.30 · 640 · 分块 960 · ROI 有 · 类别 0',
    );
  });

  it('按钮 title 说明试跑会暂停运行时识别，点击触发 onProbe', async () => {
    const onProbe = vi.fn();
    const user = userEvent.setup();
    renderCheck({ onProbe });
    const button = screen.getByTestId('yolo-runtime-probe');
    expect(button).toHaveAttribute('title', '用已保存参数在当前帧检测一次；运行时识别会暂停约 3 秒');
    expect(button).toBeEnabled();
    await user.click(button);
    expect(onProbe).toHaveBeenCalledTimes(1);
  });

  it('canProbe=false 或试跑中时按钮禁用', () => {
    const { unmount } = renderCheck({ canProbe: false });
    expect(screen.getByTestId('yolo-runtime-probe')).toBeDisabled();
    unmount();

    renderCheck({ probing: true });
    expect(screen.getByTestId('yolo-runtime-probe')).toBeDisabled();
  });

  it('试跑结果：目标数 · 耗时 · 帧龄', () => {
    renderCheck({ probeResult: PROBE });
    expect(screen.getByTestId('yolo-runtime-probe-result')).toHaveTextContent(
      '8 个目标 · 45ms · 帧龄 12ms',
    );
  });

  it('试跑错误显示在结果位置', () => {
    renderCheck({ probeError: '当前没有可检测的画面' });
    expect(screen.getByTestId('yolo-runtime-probe-error')).toHaveTextContent('当前没有可检测的画面');
    expect(screen.queryByTestId('yolo-runtime-probe-result')).not.toBeInTheDocument();
  });

  it('没有判定但有错误时显示错误，不显示状态行', () => {
    renderCheck({ live: null, liveError: '引擎不支持运行时判定，重启引擎后可看' });
    expect(screen.queryByTestId('yolo-runtime-state')).not.toBeInTheDocument();
    expect(screen.getByTestId('yolo-runtime-live-error')).toHaveTextContent('引擎不支持运行时判定');
  });
});
