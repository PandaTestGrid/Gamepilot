import { NUMERIC_TYPES, type MemoryType, type ModuleInfo, type ScanMode } from './types';
import { SCAN_MODES, VALUE_MODES } from './scanModes';

export function ScanControls({
  type,
  onType,
  mode,
  onMode,
  value,
  onValue,
  value2,
  onValue2,
  hex,
  onHex,
  negate,
  onNegate,
  alignment,
  onAlignment,
  start,
  onStart,
  stop,
  onStop,
  moduleChoice,
  onModuleChoice,
  modules,
  writable,
  onWritable,
  executable,
  onExecutable,
  copyOnWrite,
  onCopyOnWrite,
  fastScan,
  onFastScan,
  pauseGame,
  onPauseGame,
  busy,
  firstDone,
  canUndo,
  cancelRequested,
  onFirstScan,
  onNextScan,
  onUndo,
  onCancel,
  onReset,
  onViewMemory,
  width,
}: {
  type: MemoryType;
  onType: (value: MemoryType) => void;
  mode: ScanMode;
  onMode: (value: ScanMode) => void;
  value: string;
  onValue: (value: string) => void;
  value2: string;
  onValue2: (value: string) => void;
  hex: boolean;
  onHex: (value: boolean) => void;
  negate: boolean;
  onNegate: (value: boolean) => void;
  alignment: string;
  onAlignment: (value: string) => void;
  start: string;
  onStart: (value: string) => void;
  stop: string;
  onStop: (value: string) => void;
  moduleChoice: string;
  onModuleChoice: (value: string) => void;
  modules: ModuleInfo[];
  writable: boolean;
  onWritable: (value: boolean) => void;
  executable: boolean;
  onExecutable: (value: boolean) => void;
  copyOnWrite: boolean;
  onCopyOnWrite: (value: boolean) => void;
  fastScan: boolean;
  onFastScan: (value: boolean) => void;
  pauseGame: boolean;
  onPauseGame: (value: boolean) => void;
  busy: boolean;
  firstDone: boolean;
  canUndo: boolean;
  cancelRequested: boolean;
  onFirstScan: () => void;
  onNextScan: () => void;
  onUndo: () => void;
  onCancel: () => void;
  onReset: () => void;
  onViewMemory: () => void;
  width: number;
}) {
  const needsValue = VALUE_MODES.has(mode);
  const needsSecondValue = mode === 'between';
  const isFloat = type === 'float' || type === 'double';

  return (
    <div
      className="flex h-full min-h-0 shrink-0 flex-col gap-2 overflow-y-auto bg-panel p-2 text-badge"
      style={{ width }}
    >
      <div className="grid grid-cols-2 gap-1">
        <button type="button" className="gp-ghost" disabled={busy} onClick={onFirstScan}>
          新的扫描
        </button>
        <button type="button" className="gp-ghost" disabled={!firstDone || busy} onClick={onNextScan}>
          再次扫描
        </button>
        <button type="button" className="gp-ghost" disabled={!canUndo || busy} onClick={onUndo}>
          撤销扫描
        </button>
        <button type="button" className="gp-ghost" disabled={busy} onClick={onReset}>
          重置
        </button>
        <button
          type="button"
          className="gp-ghost col-span-2"
          disabled={!busy || cancelRequested}
          onClick={onCancel}
        >
          取消扫描
        </button>
      </div>

      <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
        <span className="text-faint">数值</span>
        <div className="flex min-w-0 items-center gap-1.5">
          <input
            className="gp-input h-6 min-w-0 flex-1 font-mono"
            value={value}
            disabled={!needsValue || busy}
            onChange={(event) => onValue(event.target.value)}
          />
          <label className="flex shrink-0 items-center gap-1 text-dim">
            <input
              type="checkbox"
              checked={hex}
              disabled={!needsValue || busy || isFloat}
              onChange={(event) => onHex(event.target.checked)}
            />
            十六进制
          </label>
        </div>

        <span className="text-faint">扫描类型</span>
        <div className="flex min-w-0 items-center gap-1.5">
          <select
            className="gp-select h-6 min-w-0 flex-1"
            value={mode}
            disabled={busy}
            onChange={(event) => onMode(event.target.value as ScanMode)}
          >
            {SCAN_MODES.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
          <label className="flex shrink-0 items-center gap-1 text-dim">
            <input
              type="checkbox"
              checked={negate}
              disabled={busy}
              onChange={(event) => onNegate(event.target.checked)}
            />
            非
          </label>
        </div>

        {needsSecondValue ? (
          <>
            <span className="text-faint">上限</span>
            <input
              className="gp-input h-6 min-w-0 font-mono"
              value={value2}
              disabled={busy}
              onChange={(event) => onValue2(event.target.value)}
            />
          </>
        ) : null}

        <span className="text-faint">数值类型</span>
        <select
          className="gp-select h-6 min-w-0"
          value={type}
          disabled={busy}
          onChange={(event) => onType(event.target.value as MemoryType)}
        >
          {NUMERIC_TYPES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      </div>

      <div className="border-t border-line pt-2">
        <div className="mb-1 text-faint">内存扫描选项</div>
        <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-x-2 gap-y-1.5">
          <span className="text-faint">起始</span>
          <input
            className="gp-input h-6 font-mono"
            value={start}
            disabled={busy}
            onChange={(event) => {
              onStart(event.target.value);
              onModuleChoice('');
            }}
          />
          <span className="text-faint">停止</span>
          <input
            className="gp-input h-6 font-mono"
            value={stop}
            disabled={busy}
            onChange={(event) => {
              onStop(event.target.value);
              onModuleChoice('');
            }}
          />
          <span className="text-faint">模块</span>
          <select
            className="gp-select h-6 min-w-0"
            value={moduleChoice}
            disabled={busy}
            onChange={(event) => onModuleChoice(event.target.value)}
          >
            <option value="">全部内存</option>
            {modules.map((module) => (
              <option key={`${module.name}:${module.base}`} value={module.name}>
                {module.name}
              </option>
            ))}
          </select>
        </div>

        <div className="mt-1.5 grid grid-cols-2 gap-x-2 gap-y-1 text-dim">
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={writable}
              disabled={busy}
              onChange={(event) => onWritable(event.target.checked)}
            />
            可写
          </label>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={executable}
              disabled={busy}
              onChange={(event) => onExecutable(event.target.checked)}
            />
            可执行
          </label>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={copyOnWrite}
              disabled={busy}
              onChange={(event) => onCopyOnWrite(event.target.checked)}
            />
            写时拷贝
          </label>
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={fastScan}
              disabled={busy}
              onChange={(event) => onFastScan(event.target.checked)}
            />
            快速扫描
          </label>
        </div>

        <div className="mt-1.5 grid grid-cols-[4.5rem_minmax(0,1fr)] items-center gap-2">
          <span className="text-faint">对齐</span>
          <select
            className="gp-select h-6 w-28"
            value={alignment}
            disabled={busy || !needsValue}
            onChange={(event) => onAlignment(event.target.value)}
          >
            <option value="0">自动</option>
            <option value="1">1</option>
            <option value="2">2</option>
            <option value="4">4</option>
            <option value="8">8</option>
          </select>
        </div>

        <label className="mt-1.5 flex items-center gap-1 text-dim">
          <input
            type="checkbox"
            checked={pauseGame}
            disabled={busy}
            onChange={(event) => onPauseGame(event.target.checked)}
          />
          扫描时暂停游戏
        </label>
      </div>

      <div className="mt-auto pt-2">
        <button type="button" className="gp-ghost w-full" disabled={busy} onClick={onViewMemory}>
          查看内存
        </button>
      </div>
    </div>
  );
}
