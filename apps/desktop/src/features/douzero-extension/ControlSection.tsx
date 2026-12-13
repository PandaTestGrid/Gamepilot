/**
 * 右侧最上面的控制区：识别 / 自动出牌状态、校准、我方身份与轮到谁、两个开关、开始游戏、分析一次、重置牌局。
 * 纯展示与事件转发；状态与副作用在 use-assistant.ts / use-autoplay.ts。
 */
import type { ReactNode } from 'react';

import { GhostButton } from '@/layout/shell/PanelShell';
import { seatNames } from './sdk';
import type { Autoplay } from './use-autoplay';
import type { useAssistant } from './use-assistant';

function autoplayStatus(autoplay: Autoplay, game: unknown): string {
  if (!autoplay.enabled) return '';
  const label =
    autoplay.phase === 'analysing' || autoplay.thinking
      ? '思考中'
      : autoplay.phase === 'selecting'
        ? '选牌中'
        : autoplay.phase === 'playing'
          ? '出牌中'
          : autoplay.phase === 'verifying'
            ? '校验中'
            : !game
              ? '等待发牌'
              : autoplay.myTurn
                ? '准备出牌'
                : '等待对手';
  const retry = autoplay.attempt > 1 && autoplay.phase !== 'idle' ? `（重试 ${autoplay.attempt - 1}）` : '';
  return `自动出牌：${label}${retry}${autoplay.steps ? ` · 已出 ${autoplay.steps} 手` : ''}`;
}

export function ControlSection({
  assistant,
  autoplay,
  calibrating,
  onCalibrating,
  onReset,
}: {
  assistant: ReturnType<typeof useAssistant>;
  autoplay: Autoplay;
  calibrating: boolean;
  onCalibrating: (on: boolean) => void;
  /** 点任何控制按钮前先退出框选区域这类工具状态。 */
  onReset: () => void;
}): ReactNode {
  const noDevice = !assistant.device;
  const status = calibrating
    ? ''
    : autoplayStatus(autoplay, assistant.game) ||
      (assistant.running
        ? '识别中'
        : assistant.busy
          ? '处理中'
          : assistant.status || (noDevice ? '未选择设备' : ''));
  const turn = assistant.game && !assistant.game.over ? assistant.game.turn : null;
  const tone = noDevice || assistant.error || autoplay.error ? 'warn' : status ? 'ok' : 'idle';
  return (
    <section className="douzero-control" aria-label="控制">
      <div className="douzero-status-row">
        <span className={`douzero-pill is-${tone}`} role="status">
          <i aria-hidden="true" />
          {calibrating ? '校准区域与按钮' : status || '等待识别'}
        </span>
        <GhostButton
          active={calibrating}
          pressed={calibrating}
          disabled={noDevice}
          onClick={() => {
            onReset();
            if (!calibrating) {
              assistant.pause();
              void assistant.sample(true);
            }
            onCalibrating(!calibrating);
          }}
        >
          {calibrating ? '完成' : '校准'}
        </GhostButton>
      </div>
      <div className="douzero-side-row">
        <span className="douzero-role">
          我方 {assistant.game ? (assistant.game.landlord === 'self' ? '地主' : '农民') : '—'}
        </span>
        <span className={turn ? `douzero-chip is-${turn === 'self' ? 'mine' : 'theirs'}` : 'douzero-chip'}>
          {turn ? (turn === 'self' ? '轮到我方' : `轮到${seatNames[turn]}`) : assistant.game ? '本局结束' : '未识别'}
        </span>
      </div>
      <div className="douzero-switches">
        <label className="douzero-switch">
          <input
            type="checkbox"
            checked={assistant.running}
            disabled={noDevice}
            onChange={() => {
              onReset();
              assistant.toggle();
            }}
          />
          <span className="douzero-switch-track" aria-hidden="true" />
          自动识别
        </label>
        <label className="douzero-switch">
          <input
            type="checkbox"
            checked={autoplay.enabled}
            disabled={!autoplay.enabled && noDevice}
            onChange={() => autoplay.setEnabled(!autoplay.enabled)}
          />
          <span className="douzero-switch-track" aria-hidden="true" />
          自动出牌
        </label>
      </div>
      <button
        type="button"
        className={autoplay.enabled ? 'douzero-primary is-running' : 'douzero-primary'}
        disabled={!autoplay.enabled && noDevice}
        onClick={() => {
          onReset();
          onCalibrating(false);
          if (autoplay.enabled) {
            autoplay.setEnabled(false);
            assistant.pause();
          } else autoplay.setEnabled(true);
        }}
      >
        {autoplay.enabled ? '停止' : '开始游戏'}
      </button>
      <div className="douzero-control-row">
        <button
          type="button"
          className="douzero-secondary"
          disabled={noDevice || assistant.adviceBusy}
          onClick={() => {
            onReset();
            void assistant.analyze();
          }}
        >
          {assistant.adviceBusy ? '分析中…' : '分析一次'}
        </button>
        <button
          type="button"
          className="douzero-secondary"
          onClick={() => {
            onReset();
            assistant.newGame();
          }}
        >
          重置牌局
        </button>
      </div>
    </section>
  );
}
