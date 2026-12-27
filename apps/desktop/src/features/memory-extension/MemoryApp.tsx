import { useEffect, useMemo, useRef, useState } from 'react';
import { errorText, memoryCall } from './api';
import { AobPanel } from './AobPanel';
import { AiPanel } from './AiPanel';
import { PointerPanel } from './PointerPanel';
import { ScanPanel } from './ScanPanel';
import { ResizeHandle } from './ResizeHandle';
import { TargetPicker } from './TargetPicker';
import { ScriptPanel } from './ScriptPanel';
import { TablePanel } from './TablePanel';
import {
  targetParams,
  type AttachedInfo,
  type MemoryType,
  type TableEntry,
  type Target,
} from './types';

const TABS = [
  { id: 'scan', label: '扫描' },
  { id: 'pointer', label: '指针' },
  { id: 'aob', label: '特征码' },
  { id: 'script', label: '脚本' },
  { id: 'ai', label: 'AI 助手' },
] as const;

const TABLE_SPLIT_KEY = 'gamepilot:memory:table-share';

function initialTableShare(): number {
  try {
    const value = Number(localStorage.getItem(TABLE_SPLIT_KEY));
    if (Number.isFinite(value) && value > 0) return Math.min(0.78, Math.max(0.18, value));
  } catch {
    // Storage can be unavailable in the extension host.
  }
  return 0.42;
}

type TabId = (typeof TABS)[number]['id'];
type NewEntry = Omit<TableEntry, 'id' | 'current' | 'error'>;

interface ScreenDevice {
  readonly id: string;
  readonly name: string;
  readonly kind?: string;
  readonly status?: string;
}

interface GamePilotBridge {
  context?: { device?: ScreenDevice | null };
  onContextChanged?: (listener: (context: { device?: ScreenDevice | null }) => void) => () => void;
}

let sequence = 0;
function nextId(): string {
  sequence += 1;
  return `${Date.now().toString(36)}-${sequence}`;
}

function withLength(entry: Omit<TableEntry, 'id' | 'current' | 'error'>): TableEntry {
  return { ...entry, id: nextId() };
}

function displayValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint' || typeof value === 'boolean') {
    return String(value);
  }
  if (value === null || value === undefined) return '';
  return JSON.stringify(value) ?? '';
}

function screenBridge(): GamePilotBridge | undefined {
  return (window as unknown as { gamepilot?: GamePilotBridge }).gamepilot;
}

export function MemoryApp() {
  const [screenDevice, setScreenDevice] = useState<ScreenDevice | null>(
    () => screenBridge()?.context?.device ?? null,
  );
  const [attached, setAttached] = useState<AttachedInfo | null>(null);
  const [targetMessage, setTargetMessage] = useState('');
  const [followNonce, setFollowNonce] = useState(0);
  const [entries, setEntries] = useState<TableEntry[]>([]);
  const [tableLoaded, setTableLoaded] = useState(false);
  const [tab, setTab] = useState<TabId>('scan');
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [attaching, setAttaching] = useState(false);
  const [tableShare, setTableShare] = useState(initialTableShare);
  const scanSplit = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const bridge = screenBridge();
    return bridge?.onContextChanged?.((context) => {
      setScreenDevice(context.device ?? null);
    });
  }, []);

  useEffect(() => {
    const key = attached?.name;
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      setTableLoaded(false);
      if (!key) return;
      void memoryCall<{ entries: TableEntry[] }>('table.load')
        .then((response) => {
          if (!active) return;
          const loaded = Array.isArray(response.entries)
            ? response.entries.filter((item): item is TableEntry => {
                if (!item || !item.id || !item.target) return false;
                return Boolean(item.target.address || item.target.module);
              })
            : [];
          setEntries(loaded.map((item) => ({ ...item, current: undefined, error: undefined, frozen: false })));
        })
        .catch((cause: unknown) => {
          if (active) setError(errorText(cause));
        })
        .finally(() => {
          if (active) setTableLoaded(true);
        });
    });
    return () => {
      active = false;
    };
  }, [attached?.name]);

  useEffect(() => {
    if (!tableLoaded) return;
    const timer = window.setTimeout(() => {
      const saved = entries.map(({ current: _current, error: _error, ...rest }) => rest);
      void memoryCall('table.save', { entries: saved })
        .then(() => setSaveError(''))
        .catch((cause: unknown) => setSaveError(errorText(cause)));
    }, 500);
    return () => window.clearTimeout(timer);
  }, [entries, tableLoaded]);

  useEffect(() => {
    let active = true;
    const device = screenDevice;
    const run = async (): Promise<void> => {
      if (!device) {
        if (active) {
          setAttached(null);
          setEntries([]);
          setTableLoaded(false);
          setTargetMessage('当前画面未选择窗口');
        }
        await memoryCall('process.detach').catch(() => undefined);
        return;
      }
      if (device.kind !== 'windows' || !device.id.startsWith('windows:')) {
        if (active) {
          setAttached(null);
          setEntries([]);
          setTableLoaded(false);
          setTargetMessage('当前画面不是 Windows 窗口');
        }
        await memoryCall('process.detach').catch(() => undefined);
        return;
      }
      try {
        const info = await memoryCall<AttachedInfo>('process.follow', {
          deviceId: device.id,
          name: device.name,
        });
        if (!active) return;
        setAttached(info);
        setTargetMessage('');
        setEntries([]);
        setTableLoaded(false);
      } catch (cause) {
        if (!active) return;
        setAttached(null);
        setEntries([]);
        setTableLoaded(false);
        setTargetMessage(errorText(cause));
      }
    };
    queueMicrotask(() => void run());
    return () => {
      active = false;
    };
  }, [screenDevice, followNonce]);

  const frozenJson = useMemo(
    () =>
      JSON.stringify(
        entries
          .filter((entry) => entry.frozen)
          .map((entry) => ({
            id: entry.id,
            target: entry.target,
            type: entry.type,
            value: entry.value,
            length: entry.length,
          })),
      ),
    [entries],
  );

  useEffect(() => {
    if (!attached) return;
    const items = JSON.parse(frozenJson) as unknown[];
    void memoryCall('freeze.set', { entries: items }).catch((cause: unknown) =>
      setError(errorText(cause)),
    );
  }, [attached, frozenJson]);

  function addEntry(target: Target, type: MemoryType, value = ''): void {
    const numeric = !['bytes', 'string', 'wstring'].includes(type);
    setEntries((previous) => [
      ...previous,
      {
        id: nextId(),
        note: '',
        target,
        type,
        value,
        length: numeric ? undefined : 4,
        frozen: false,
        current: value || undefined,
      },
    ]);
  }

  function addScanEntry(address: string, type: MemoryType, value: string): void {
    addEntry({ address }, type, value);
  }

  function patchEntry(id: string, patch: Partial<TableEntry>): void {
    setEntries((previous) =>
      previous.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    );
  }

  async function readEntry(entry: TableEntry): Promise<void> {
    if (!entry.target.address && !entry.target.module) {
      patchEntry(entry.id, { error: '目标为空' });
      return;
    }
    try {
      const response = await memoryCall<{ value: unknown }>('memory.read', {
        ...targetParams(entry.target),
        type: entry.type,
        ...(entry.length ? { length: entry.length } : {}),
      });
      patchEntry(entry.id, { current: displayValue(response.value), error: undefined });
    } catch (cause) {
      patchEntry(entry.id, { error: errorText(cause) });
    }
  }

  async function writeEntry(entry: TableEntry, valueOverride?: string): Promise<void> {
    if (!entry.target.address && !entry.target.module) {
      patchEntry(entry.id, { error: '目标为空' });
      return;
    }
    const value = valueOverride ?? entry.value;
    if (valueOverride !== undefined && valueOverride !== entry.value) {
      patchEntry(entry.id, { value: valueOverride });
    }
    try {
      await memoryCall('memory.write', {
        ...targetParams(entry.target),
        type: entry.type,
        value,
        ...(entry.length ? { length: entry.length } : {}),
      });
      await readEntry(entry);
    } catch (cause) {
      patchEntry(entry.id, { error: errorText(cause) });
    }
  }

  async function readAll(): Promise<void> {
    const updated = await Promise.all(
      entries.map(async (entry) => {
        if (!entry.target.address && !entry.target.module) {
          return { ...entry, error: '目标为空' };
        }
        try {
          const response = await memoryCall<{ value: unknown }>('memory.read', {
            ...targetParams(entry.target),
            type: entry.type,
            ...(entry.length ? { length: entry.length } : {}),
          });
          return { ...entry, current: displayValue(response.value), error: undefined };
        } catch (cause) {
          return { ...entry, error: errorText(cause) };
        }
      }),
    );
    setEntries(updated);
  }

  function collectTarget(target: Target, type: MemoryType, value: string): void {
    addEntry(target, type, value);
  }

  async function attachTarget(pid: number, name: string): Promise<void> {
    setAttaching(true);
    setTargetMessage('');
    try {
      const info = await memoryCall<AttachedInfo>('process.attach', { pid, name });
      setAttached(info);
      setEntries([]);
      setTableLoaded(false);
    } catch (cause) {
      setAttached(null);
      setTargetMessage(errorText(cause));
    } finally {
      setAttaching(false);
    }
  }

  async function detachToPicker(): Promise<void> {
    await memoryCall('process.detach').catch(() => undefined);
    setAttached(null);
    setEntries([]);
    setTableLoaded(false);
    setTargetMessage('选择目标进程');
  }

  function dragTableSplit(delta: number): void {
    const height = scanSplit.current?.clientHeight ?? 0;
    if (height <= 0) return;
    setTableShare((previous) => {
      const next = Math.min(0.78, Math.max(0.18, previous - delta / height));
      try {
        localStorage.setItem(TABLE_SPLIT_KEY, String(next));
      } catch {
        // Ignore unavailable storage.
      }
      return next;
    });
  }

  const retry = (): void => {
    setTargetMessage('');
    setFollowNonce((value) => value + 1);
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-canvas text-badge text-fg">
      {error || saveError ? (
        <div className="flex items-center gap-2 border-b border-line px-2 py-1 text-failed">
          <span className="min-w-0 flex-1 break-words">{error || saveError}</span>
          <button
            type="button"
            className="gp-ghost"
            onClick={() => {
              setError('');
              setSaveError('');
            }}
          >
            关闭
          </button>
        </div>
      ) : null}
      {attached ? (
        <main className="flex min-w-0 min-h-0 flex-1 flex-col">
          <div className="flex items-center gap-1 border-b border-line bg-panel px-2 py-1.5">
            {TABS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`rounded-sm px-2.5 py-1 text-badge ${
                  tab === item.id ? 'bg-active text-fg' : 'text-dim hover:bg-raised hover:text-fg'
                }`}
                onClick={() => setTab(item.id)}
              >
                {item.label}
              </button>
            ))}
            <span
              className="ml-auto min-w-0 max-w-72 truncate text-faint"
              title={attached.windowTitle || attached.name}
            >
              {attached.windowTitle || attached.name} · {attached.pid}
            </span>
            <button type="button" className="gp-ghost shrink-0" onClick={() => void detachToPicker()}>
              切换目标
            </button>
          </div>
          <div
            ref={scanSplit}
            className={tab === 'scan' ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'hidden'}
          >
              <div className="flex min-h-0 overflow-hidden" style={{ flex: `${1 - tableShare} 1 0%` }}>
                <ScanPanel key={attached.pid} modules={attached.modules} onAdd={addScanEntry} />
              </div>
              <ResizeHandle axis="y" onDrag={dragTableSplit} />
              <div className="flex min-h-0 overflow-hidden" style={{ flex: `${tableShare} 1 0%` }}>
                <TablePanel
                  entries={entries}
                  modules={attached.modules}
                  onPatch={patchEntry}
                  onRemove={(id) => setEntries((previous) => previous.filter((entry) => entry.id !== id))}
                  onRead={(entry) => void readEntry(entry)}
                  onWrite={(entry, value) => void writeEntry(entry, value)}
                  onReadAll={() => void readAll()}
                  onClear={() => setEntries([])}
                  onAddManual={(entry: NewEntry) => setEntries((previous) => [...previous, withLength(entry)])}
                />
              </div>
          </div>
          <div className={tab === 'pointer' ? 'flex min-h-0 flex-1 overflow-hidden' : 'hidden'}>
            <PointerPanel key={attached.pid} onAdd={collectTarget} />
          </div>
          <div className={tab === 'aob' ? 'flex min-h-0 flex-1 overflow-hidden' : 'hidden'}>
            <AobPanel key={attached.pid} modules={attached.modules} onAdd={addScanEntry} />
          </div>
          <div className={tab === 'script' ? 'flex min-h-0 flex-1 overflow-hidden' : 'hidden'}>
            <ScriptPanel entries={entries} />
          </div>
          <div className={tab === 'ai' ? 'flex min-h-0 flex-1 overflow-hidden' : 'hidden'}>
            <AiPanel deviceId={screenDevice?.id} />
          </div>
        </main>
      ) : (
        <TargetPicker
          message={targetMessage || (screenDevice ? '正在跟随画面窗口…' : '当前画面未选择窗口')}
          onAttach={(pid, name) => void attachTarget(pid, name)}
          onRetry={screenDevice?.kind === 'windows' ? retry : undefined}
          attaching={attaching}
        />
      )}
    </div>
  );
}
