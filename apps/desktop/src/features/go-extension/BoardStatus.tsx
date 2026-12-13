/**
 * 右侧最上面的状态区：识别状态（小点 + 文字）和校准按钮。
 * 没识别到棋盘或比例异常时，「校准棋盘」亮起来提醒；校准中可以选路数，显示「恢复自动」和「完成」。
 */
import type { ReactNode } from 'react';

import { GhostButton } from '@/layout/shell/PanelShell';
import { SIZES } from './board';
import { calibrationVisible } from './calibration-mode';
import { gridAbnormal } from './grid';
import type { Autoplay } from './use-autoplay';
import type { DeviceSync } from './use-device-sync';
import type { GoController } from './use-go';

function autoplayStatus(autoplay: Autoplay): string {
  if (!autoplay.enabled) return '';
  const label =
    autoplay.phase === 'moving'
      ? '落子中'
      : autoplay.phase === 'verifying'
        ? '校验中'
        : autoplay.thinking
          ? '思考中'
          : autoplay.passed
            ? '建议虚着，请手动处理'
            : autoplay.myTurn
              ? '准备落子'
              : '等待对手';
  const retry = autoplay.attempt > 1 && autoplay.phase !== 'idle' ? `（重试 ${autoplay.attempt - 1}）` : '';
  return `自动落子：${label}${retry}${autoplay.steps ? ` · 已下 ${autoplay.steps} 步` : ''}`;
}

export function BoardStatus({
  sync,
  autoplay,
  go,
  calibrating: requested,
  onCalibrating,
}: {
  sync: DeviceSync;
  autoplay: Autoplay;
  go: GoController;
  calibrating: boolean;
  onCalibrating: (on: boolean) => void;
}): ReactNode {
  const active = sync.activeCalibration;
  const needGrid = sync.device !== null && active === null;
  const shot = calibrationVisible(sync, requested);
  const abnormal = gridAbnormal(active);
  const missing = /没有找到|找不到/.test(sync.status);
  const hint = shot
    ? active
      ? '拖动网格对齐棋盘'
      : '拖出棋盘范围得到网格'
    : abnormal
      ? '棋盘比例异常'
      : autoplayStatus(autoplay) || sync.status;
  const tone = abnormal || missing ? 'warn' : hint ? 'ok' : 'idle';
  const attention = !shot && (abnormal || missing);
  return (
    <section className="go-card go-status" aria-label="状态">
      <span className={`go-pill is-${tone}`} role="status">
        <i aria-hidden="true" />
        {hint || '等待识别'}
      </span>
      <span className="go-stage-actions">
        {shot ? (
          <>
            {SIZES.map((option) => (
              <GhostButton key={option} active={option === go.size} pressed={option === go.size} onClick={() => sync.chooseSize(option)}>
                {option}路
              </GhostButton>
            ))}
            {sync.hasGridOverride ? <GhostButton onClick={sync.clearGrid}>恢复自动</GhostButton> : null}
            <GhostButton active pressed disabled={needGrid} onClick={() => onCalibrating(false)}>
              完成
            </GhostButton>
          </>
        ) : (
          <GhostButton
            disabled={sync.frame === null}
            onClick={() => onCalibrating(true)}
            testId={attention ? 'calibrate-attention' : undefined}
          >
            校准棋盘
          </GhostButton>
        )}
      </span>
    </section>
  );
}
