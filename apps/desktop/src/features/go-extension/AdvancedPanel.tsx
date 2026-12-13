/** 「更多设置」：规则、贴目、背景。平时折叠，不占地方。 */
import type { ReactNode } from 'react';

import { Select } from '@/ui/controls';
import { TAP_MODES, type TapMode } from './tap-mode';
import { KOMIS, RULES, type Rules } from './ai-level';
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
  rules,
  komi,
  onRules,
  onKomi,
  background,
  onBackground,
}: {
  tapMode: TapMode;
  onTapMode: (mode: TapMode) => void;
  rules: Rules;
  komi: number;
  onRules: (rules: Rules) => void;
  onKomi: (komi: number) => void;
  background: PanelBackground;
  onBackground: (patch: Partial<PanelBackground>) => void;
}): ReactNode {
  return (
    <details className="go-card go-advanced">
      <summary>更多设置</summary>
      <div className="go-advanced-body">
        <section className="go-advanced-block">
          <h4>规则</h4>
          <div className="go-background-row">
            <Select aria-label="规则" value={rules} onChange={(event) => onRules(event.currentTarget.value as Rules)}>
              {RULES.map((rule) => (
                <option key={rule.id} value={rule.id}>
                  {rule.name}
                </option>
              ))}
            </Select>
            <Select aria-label="贴目" value={String(komi)} onChange={(event) => onKomi(Number(event.currentTarget.value))}>
              {KOMIS.map((value) => (
                <option key={value} value={String(value)}>
                  贴 {value}
                </option>
              ))}
            </Select>
          </div>
        </section>

        <section className="go-advanced-block">
          <h4>落子</h4>
          <div className="go-background-row">
            <Select aria-label="落子方式" value={tapMode} onChange={(event) => onTapMode(event.currentTarget.value as TapMode)}>
              {TAP_MODES.map((mode) => (
                <option key={mode.id} value={mode.id}>
                  {mode.name}
                </option>
              ))}
            </Select>
          </div>
        </section>

        <section className="go-advanced-block">
          <h4>背景</h4>
          <div className="go-background-row">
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
