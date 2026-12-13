/** 「更多设置」：局面（FEN）、背景。平时折叠，不占地方。 */
import { useRef, type ReactNode } from 'react';

import { GhostButton } from '@/layout/shell/PanelShell';
import { Input, Select } from '@/ui/controls';
import {
  BACKGROUNDS,
  BACKGROUND_MODES,
  type BackgroundId,
  type BackgroundMode,
  type PanelBackground,
} from './backgrounds';
import type { PikafishController } from './use-pikafish';

export function AdvancedPanel({
  pikafish,
  background,
  onBackground,
  onFenError,
}: {
  pikafish: PikafishController;
  background: PanelBackground;
  onBackground: (patch: Partial<PanelBackground>) => void;
  onFenError: (message: string) => void;
}): ReactNode {
  const fenInput = useRef<HTMLInputElement>(null);
  return (
    <details className="pikafish-card pikafish-advanced">
      <summary>更多设置</summary>
      <div className="pikafish-advanced-body">
        <section className="pikafish-advanced-block">
          <h4>局面</h4>
          <div className="pikafish-fen-row">
            <Input
              key={pikafish.fen}
              ref={fenInput}
              aria-label="FEN"
              className="pikafish-fen"
              defaultValue={pikafish.fen}
            />
            <GhostButton onClick={() => onFenError(pikafish.applyFen(fenInput.current?.value ?? ''))}>应用</GhostButton>
            <GhostButton onClick={pikafish.copyFen}>复制</GhostButton>
          </div>
        </section>

        <section className="pikafish-advanced-block">
          <h4>背景</h4>
          <div className="pikafish-background-row">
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
