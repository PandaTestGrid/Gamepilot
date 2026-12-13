/**
 * 新建地图：拍摄当前画面，或从本地图片导入，直接建成一张导航地图。
 */
import { type ReactNode } from 'react';

import { cn } from '@/lib/utils';

import { NAV_BUTTON, NAV_FIELD } from '../../nav-common/navigation-theme';

interface NewMapPanelProps {
  readonly connected: boolean;
  readonly busy: boolean;
  readonly name: string;
  readonly onNameChange: (name: string) => void;
  readonly onShoot: () => void;
  readonly onImport: () => void;
}

export function NewMapPanel({
  connected,
  busy,
  name,
  onNameChange,
  onShoot,
  onImport,
}: NewMapPanelProps): ReactNode {
  return (
    <div className="flex flex-col">

      <div className="flex flex-col gap-2 p-2">
        <input
          value={name}
          aria-label="新地图名称"
          placeholder="地图 N"
          disabled={busy}
          onChange={(event) => onNameChange(event.target.value)}
          className={NAV_FIELD}
        />
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onShoot}
            disabled={!connected || busy}
            className={cn(NAV_BUTTON, 'flex-1')}
          >
            拍摄当前画面
          </button>
          <button type="button" onClick={onImport} disabled={busy} className={cn(NAV_BUTTON, 'flex-1')}>
            导入图片
          </button>
        </div>
      </div>
    </div>
  );
}
