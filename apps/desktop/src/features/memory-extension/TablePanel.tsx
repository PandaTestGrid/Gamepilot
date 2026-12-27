import { useRef, useState } from 'react';
import { ALL_TYPES, targetLabel, type MemoryType, type ModuleInfo, type TableEntry } from './types';

type NewEntry = Omit<TableEntry, 'id' | 'current' | 'error'>;

function TableValue({
  entry,
  onWrite,
}: {
  entry: TableEntry;
  onWrite: (entry: TableEntry, value?: string) => void;
}) {
  const shown = entry.current ?? entry.value;
  const input = useRef<HTMLInputElement>(null);
  const writeButton = useRef<HTMLButtonElement>(null);
  return (
    <>
      <input
        ref={input}
        key={`${entry.id}:${shown}`}
        className="gp-input h-5 min-w-0 flex-1 font-mono"
        defaultValue={shown}
        title="回车写入"
        onBlur={(event) => {
          if (event.relatedTarget === writeButton.current) return;
          const next = event.currentTarget.value;
          if (next !== shown) onWrite(entry, next);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            event.currentTarget.value = shown;
            event.currentTarget.blur();
          }
        }}
      />
      <button
        ref={writeButton}
        type="button"
        className="gp-ghost shrink-0"
        onClick={() => onWrite(entry, input.current?.value ?? '')}
      >
        写入
      </button>
    </>
  );
}

export function TablePanel({
  entries,
  modules,
  onPatch,
  onRemove,
  onRead,
  onWrite,
  onReadAll,
  onClear,
  onAddManual,
}: {
  entries: TableEntry[];
  modules: ModuleInfo[];
  onPatch: (id: string, patch: Partial<TableEntry>) => void;
  onRemove: (id: string) => void;
  onRead: (entry: TableEntry) => void;
  onWrite: (entry: TableEntry, value?: string) => void;
  onReadAll: () => void;
  onClear: () => void;
  onAddManual: (entry: NewEntry) => void;
}) {
  const [showAdd, setShowAdd] = useState(false);
  const [note, setNote] = useState('');
  const [mode, setMode] = useState<'address' | 'module'>('address');
  const [address, setAddress] = useState('');
  const [module, setModule] = useState('');
  const [offset, setOffset] = useState('0');
  const [offsets, setOffsets] = useState('');
  const [type, setType] = useState<MemoryType>('int32');
  const [value, setValue] = useState('0');
  const [length, setLength] = useState('4');

  function add(): void {
    const target =
      mode === 'address'
        ? { address: address.trim() }
        : {
            module: module.trim(),
            offset: offset.trim() || '0',
            offsets: offsets
              .split(/[\s,，]+/)
              .map((item) => item.trim())
              .filter(Boolean),
          };
    onAddManual({
      note: note.trim(),
      target,
      type,
      value,
      length: type === 'bytes' || type === 'string' || type === 'wstring' ? Number(length) || 4 : undefined,
      frozen: false,
    });
    setNote('');
    setShowAdd(false);
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-1 border-b border-line bg-panel px-2 py-1">
        <button type="button" className="gp-ghost" onClick={() => setShowAdd((open) => !open)}>
          手动添加地址
        </button>
        <button type="button" className="gp-ghost ml-auto" disabled={!entries.length} onClick={onReadAll}>
          读取全部
        </button>
        <button type="button" className="gp-ghost" disabled={!entries.length} onClick={onClear}>
          清空
        </button>
      </div>

      {showAdd ? (
        <div className="flex shrink-0 flex-wrap items-end gap-2 border-b border-line px-2 py-1.5 text-badge">
          <label className="flex flex-col gap-1">
            <span className="text-faint">描述</span>
            <input className="gp-input h-6 w-32" value={note} onChange={(event) => setNote(event.target.value)} />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-faint">目标</span>
            <select
              className="gp-select h-6 w-28"
              value={mode}
              onChange={(event) => setMode(event.target.value as 'address' | 'module')}
            >
              <option value="address">绝对地址</option>
              <option value="module">模块 + 偏移</option>
            </select>
          </label>
          {mode === 'address' ? (
            <label className="flex flex-col gap-1">
              <span className="text-faint">地址</span>
              <input
                className="gp-input h-6 w-44 font-mono"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder="0x..."
              />
            </label>
          ) : (
            <>
              <label className="flex flex-col gap-1">
                <span className="text-faint">模块</span>
                <select
                  className="gp-select h-6 w-40"
                  value={module}
                  onChange={(event) => setModule(event.target.value)}
                >
                  <option value="">选择模块</option>
                  {modules.map((item) => (
                    <option key={`${item.name}:${item.base}`} value={item.name}>
                      {item.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-faint">偏移</span>
                <input
                  className="gp-input h-6 w-28 font-mono"
                  value={offset}
                  onChange={(event) => setOffset(event.target.value)}
                  placeholder="0x1234"
                />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-faint">指针偏移</span>
                <input
                  className="gp-input h-6 w-40 font-mono"
                  value={offsets}
                  onChange={(event) => setOffsets(event.target.value)}
                  placeholder="0x10, 0x20"
                />
              </label>
            </>
          )}
          <label className="flex flex-col gap-1">
            <span className="text-faint">类型</span>
            <select
              className="gp-select h-6 w-28"
              value={type}
              onChange={(event) => setType(event.target.value as MemoryType)}
            >
              {ALL_TYPES.map((item) => (
                <option key={item.value} value={item.value}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-faint">数值</span>
            <input className="gp-input h-6 w-28" value={value} onChange={(event) => setValue(event.target.value)} />
          </label>
          {type === 'bytes' || type === 'string' || type === 'wstring' ? (
            <label className="flex flex-col gap-1">
              <span className="text-faint">长度</span>
              <input
                className="gp-input h-6 w-20"
                type="number"
                min={1}
                value={length}
                onChange={(event) => setLength(event.target.value)}
              />
            </label>
          ) : null}
          <button
            type="button"
            className="gp-ghost"
            disabled={mode === 'address' ? !address.trim() : !module.trim()}
            onClick={add}
          >
            添加
          </button>
        </div>
      ) : null}

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full table-fixed border-collapse text-badge">
          <thead className="sticky top-0 z-10 bg-panel text-left text-faint">
            <tr>
              <th className="w-14 px-2 py-1 text-left align-middle font-normal">激活</th>
              <th className="w-36 px-2 py-1 text-left align-middle font-normal">描述</th>
              <th className="px-2 py-1 text-left align-middle font-normal">地址</th>
              <th className="w-32 px-2 py-1 text-left align-middle font-normal">类型</th>
              <th className="w-56 px-2 py-1 text-left align-middle font-normal">数值</th>
              <th className="w-20 px-2 py-1 text-left align-middle font-normal" />
            </tr>
          </thead>
          <tbody>
            {entries.map((entry) => (
              <tr key={entry.id} className="border-t border-line/60">
                <td className="px-2 py-1 align-middle">
                  <input
                    type="checkbox"
                    checked={entry.frozen}
                    title="冻结"
                    onChange={(event) => onPatch(entry.id, { frozen: event.target.checked })}
                  />
                </td>
                <td className="px-2 py-1 align-middle">
                  <input
                    className="gp-input h-5 w-full"
                    value={entry.note}
                    onChange={(event) => onPatch(entry.id, { note: event.target.value })}
                  />
                </td>
                <td
                  className="max-w-0 px-2 py-1 align-middle"
                  onDoubleClick={() => onRead(entry)}
                  title={entry.error || '双击读取'}
                >
                  <div className={`truncate font-mono ${entry.error ? 'text-failed' : ''}`}>
                    {targetLabel(entry.target)}
                  </div>
                  {entry.error ? <div className="truncate text-failed">{entry.error}</div> : null}
                </td>
                <td className="px-2 py-1 align-middle">
                  <select
                    className="gp-select h-5 w-full"
                    value={entry.type}
                    onChange={(event) =>
                      onPatch(entry.id, { type: event.target.value as MemoryType, current: undefined })
                    }
                  >
                    {ALL_TYPES.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </td>
                <td className="px-2 py-1 align-middle">
                  <div className="flex items-center gap-1">
                    <TableValue entry={entry} onWrite={onWrite} />
                    {entry.type === 'bytes' || entry.type === 'string' || entry.type === 'wstring' ? (
                      <input
                        key={`${entry.id}:length:${entry.length ?? 4}`}
                        className="gp-input h-5 w-10"
                        type="number"
                        min={1}
                        defaultValue={entry.length ?? 4}
                        title="长度"
                        onBlur={(event) => {
                          const next = Number(event.target.value) || 1;
                          if (next !== (entry.length ?? 4)) onPatch(entry.id, { length: next });
                        }}
                      />
                    ) : null}
                  </div>
                </td>
                <td className="px-1 py-1 align-middle">
                  <div className="flex items-center gap-1">
                    <button type="button" className="gp-ghost shrink-0" onClick={() => onRead(entry)}>
                      读取
                    </button>
                    <button
                      type="button"
                      className="gp-ghost shrink-0 px-1"
                      title="删除"
                      onClick={() => onRemove(entry.id)}
                    >
                      ×
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
