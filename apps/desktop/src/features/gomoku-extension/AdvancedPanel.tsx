/** 「更多设置」：背景。平时折叠，不占地方。 */
import type { ReactNode } from 'react';

import { Select } from '@/ui/controls';
import { TAP_MODES, type TapMode } from './tap-mode';
import {
  BACKGROUNDS,
  BACKGROUND_MODES,
  type BackgroundId,
  type BackgroundMode,
  type PanelBackground,
} from './backgrounds';

export function AdvancedPanel({
  tapMode,
  onTapMode,
  background,
  onBackground,
}: {
  tapMode: TapMode;
  onTapMode: (mode: TapMode) => void;
  background: PanelBackground;
  onBackground: (patch: Partial<PanelBackground>) => void;
}): ReactNode {
  return (
    <details className="gomoku-card gomoku-advanced">
      <summary>更多设置</summary>
      <div className="gomoku-advanced-body">
        <section className="gomoku-advanced-block">
          <h4>落子</h4>
          <div className="gomoku-background-row">
            <Select aria-label="落子方式" value={tapMode} onChange={(event) => onTapMode(event.currentTarget.value as TapMode)}>
              {TAP_MODES.map((mode) => (
                <option key={mode.id} value={mode.id}>
                  {mode.name}
                </option>
              ))}
            </Select>
          </div>
        </section>

        <section className="gomoku-advanced-block">
          <h4>背景</h4>
          <div className="gomoku-background-row">
            <Select
              aria-label="背景"
              value={background.mode}
              onChange={(event) => onBackground({ mode: event.currentTarget.value as BackgroundMode })}
            >
              {BACKGROUND_MODES.map((mode) => (
                <option key={mode.id} value={mode.id}>
                  {mode.name}
                </option>
              ))}
            </Select>
            {background.mode !== 'off' ? (
              <Select
                aria-label="背景图片"
                value={background.image}
                onChange={(event) => onBackground({ image: event.currentTarget.value as BackgroundId })}
              >
                {BACKGROUNDS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </Select>
            ) : null}
          </div>
        </section>
      </div>
    </details>
  );
}
