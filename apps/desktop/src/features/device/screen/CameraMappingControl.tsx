import { ChevronDown, ChevronUp, Eye } from 'lucide-react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';

import { cameraSensitivity } from '@/lib/input/camera-sensitivity';
import { directionKeyLabel, type DirectionKeys } from '@/lib/input/keyboard-mapping-keys';

const DIRECTIONS = ['up', 'right', 'down', 'left'] as const;
const LABELS = { up: '上', right: '右', down: '下', left: '左' };

/** 镜头圆盘：拖动位置、左侧灵敏度、方向键原位改键，彼此不抢手势。 */
export function CameraMappingControl({
  x,
  y,
  editing,
  selected,
  keys,
  sensitivity,
  capturingDirection,
  onSensitivity,
  onCapture,
  onSelect,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onLostPointerCapture,
}: {
  readonly x: number;
  readonly y: number;
  readonly editing: boolean;
  readonly selected: boolean;
  readonly keys: DirectionKeys;
  readonly sensitivity?: number;
  readonly capturingDirection?: keyof DirectionKeys;
  readonly onSensitivity: (value: number) => void;
  readonly onCapture: (direction: keyof DirectionKeys) => void;
  readonly onSelect: () => void;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => void;
  readonly onLostPointerCapture: () => void;
}): ReactNode {
  const value = cameraSensitivity(sensitivity);
  return (
    <div
      data-testid="mapping-camera"
      title="镜头拖动起点"
      className="mapping-camera"
      aria-pressed={editing && selected}
      tabIndex={editing ? 0 : -1}
      style={{ left: x, top: y, pointerEvents: editing ? 'auto' : 'none' }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onLostPointerCapture={onLostPointerCapture}
      onClick={() => {
        if (editing) onSelect();
      }}
    >
      {DIRECTIONS.map((direction) => (
        <button
          key={direction}
          type="button"
          tabIndex={editing ? 0 : -1}
          className={`mapping-camera-key mapping-camera-arrow-${direction}`}
          aria-label={`镜头${LABELS[direction]}方向改键`}
          aria-pressed={capturingDirection === direction}
          title="双击改键"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            if (editing) onSelect();
          }}
          onDoubleClick={(event) => {
            event.stopPropagation();
            if (editing) {
              onSelect();
              onCapture(direction);
            }
          }}
        >
          {capturingDirection === direction ? '…' : directionKeyLabel(keys[direction])}
        </button>
      ))}
      <Eye aria-hidden="true" />
      {editing && selected ? (
        <div
          className="mapping-camera-sensitivity"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <button
            type="button"
            aria-label="提高镜头灵敏度"
            disabled={value >= 200}
            onClick={() => onSensitivity(value + 10)}
          >
            <ChevronUp />
          </button>
          <input
            aria-label="镜头灵敏度"
            type="number"
            min={10}
            max={200}
            step={10}
            value={value}
            onChange={(event) => {
              if (Number.isFinite(event.target.valueAsNumber))
                onSensitivity(cameraSensitivity(event.target.valueAsNumber));
            }}
          />
          <button
            type="button"
            aria-label="降低镜头灵敏度"
            disabled={value <= 10}
            onClick={() => onSensitivity(value - 10)}
          >
            <ChevronDown />
          </button>
        </div>
      ) : null}
    </div>
  );
}
