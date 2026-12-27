import { useRef, useState } from 'react';
import { errorText, memoryCall } from './api';
import { MemoryViewer } from './MemoryViewer';
import { ScanControls } from './ScanControls';
import { ScanResults } from './ScanResults';
import { ResizeHandle } from './ResizeHandle';
import { VALUE_MODES } from './scanModes';
import {
  type JobSnapshot,
  type MemoryType,
  type ModuleInfo,
  type ScanMode,
  type ScanResult,
} from './types';

interface ScanSummary {
  count?: number;
  truncated?: boolean;
  cancelled?: boolean;
  canUndo?: boolean;
}

const CONTROLS_WIDTH_KEY = 'gamepilot:memory:controls-width';

function initialControlsWidth(): number {
  try {
    const value = Number(localStorage.getItem(CONTROLS_WIDTH_KEY));
    if (Number.isFinite(value) && value >= 220) return value;
  } catch {
    // Storage can be unavailable in the extension host.
  }
  return 318;
}

function scanValueInput(raw: string, hex: boolean, type: MemoryType): string {
  const text = raw.trim();
  if (!hex || type === 'float' || type === 'double' || !text) return text;
  if (/^0x[0-9a-f]+$/i.test(text)) return text;
  if (/^[0-9a-f]+$/i.test(text)) return `0x${text}`;
  return text;
}

export function ScanPanel({
  modules,
  onAdd,
}: {
  modules: ModuleInfo[];
  onAdd: (address: string, type: MemoryType, value: string) => void;
}) {
  const [type, setType] = useState<MemoryType>('int32');
  const [mode, setMode] = useState<ScanMode>('exact');
  const [value, setValue] = useState('');
  const [value2, setValue2] = useState('');
  const [hex, setHex] = useState(false);
  const [negate, setNegate] = useState(false);
  const [alignment, setAlignment] = useState('0');
  const [start, setStart] = useState('0x0');
  const [stop, setStop] = useState('0x7FFFFFFFFFFF');
  const [moduleChoice, setModuleChoice] = useState('');
  const [writable, setWritable] = useState(true);
  const [executable, setExecutable] = useState(false);
  const [copyOnWrite, setCopyOnWrite] = useState(false);
  const [fastScan, setFastScan] = useState(true);
  const [pauseGame, setPauseGame] = useState(false);
  const [results, setResults] = useState<ScanResult[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [firstDone, setFirstDone] = useState(false);
  const [canUndo, setCanUndo] = useState(false);
  const [busy, setBusy] = useState(false);
  const [cancelRequested, setCancelRequested] = useState(false);
  const [progress, setProgress] = useState<{ processed: number; total: number } | null>(null);
  const [error, setError] = useState('');
  const [selectedAddress, setSelectedAddress] = useState<string | undefined>(undefined);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [scanType, setScanType] = useState<MemoryType>('int32');
  const [controlsWidth, setControlsWidth] = useState(initialControlsWidth);
  const activeJob = useRef<string | null>(null);
  const undoStack = useRef<{ results: ScanResult[]; truncated: boolean }[]>([]);
  const root = useRef<HTMLDivElement>(null);

  async function runStream(
    method: string,
    params: Record<string, unknown>,
  ): Promise<{ summary: ScanSummary; received: number }> {
    const started = await memoryCall<{ jobId: string }>(method, { ...params, async: true });
    activeJob.current = started.jobId;
    let cursor = 0;
    let received = 0;
    try {
      for (;;) {
        await new Promise((resolve) => window.setTimeout(resolve, 100));
        const snapshot = await memoryCall<JobSnapshot>('job.status', {
          jobId: started.jobId,
          cursor,
        });
        if (snapshot.results?.length) {
          received += snapshot.results.length;
          setResults((previous) => [...previous, ...(snapshot.results ?? [])]);
        }
        cursor = snapshot.nextCursor ?? cursor;
        if (snapshot.progress) setProgress(snapshot.progress);
        if (snapshot.state === 'error') throw new Error(snapshot.error ?? '扫描失败');
        if (snapshot.state === 'done') {
          return { summary: snapshot.result ?? {}, received };
        }
      }
    } finally {
      if (activeJob.current === started.jobId) activeJob.current = null;
    }
  }

  async function cancelScan(): Promise<void> {
    const jobId = activeJob.current;
    if (!jobId) return;
    setCancelRequested(true);
    try {
      await memoryCall('job.cancel', { jobId });
    } catch (cause) {
      setError(errorText(cause));
      setCancelRequested(false);
    }
  }

  function regionParams(): Record<string, unknown> {
    return {
      start: start.trim(),
      stop: stop.trim(),
      writable,
      executable,
      copyOnWrite,
    };
  }

  async function firstScan(): Promise<void> {
    const snapshotMode = !VALUE_MODES.has(mode);
    if (!snapshotMode) {
      if (!value.trim()) {
        setError('请输入数值');
        return;
      }
      if (mode === 'between' && !value2.trim()) {
        setError('请输入上限');
        return;
      }
    }
    const previous = { results, truncated, firstDone, canUndo, undoStack: [...undoStack.current] };
    setBusy(true);
    setError('');
    setProgress(null);
    setResults([]);
    setTruncated(false);
    setCanUndo(false);
    setSelectedAddress(undefined);
    try {
      if (snapshotMode) {
        const { summary } = await runStream('scan.unknown', {
          type,
          pauseGame,
          ...regionParams(),
        });
        if (summary.cancelled) {
          setResults(previous.results);
          setTruncated(previous.truncated);
          setFirstDone(previous.firstDone);
          setCanUndo(previous.canUndo);
          undoStack.current = previous.undoStack;
          return;
        }
        setFirstDone(true);
        setTruncated(Boolean(summary.truncated));
        if (mode === 'unknown') setMode('changed');
      } else {
        const { summary } = await runStream('scan.first', {
          type,
          mode,
          value: scanValueInput(value, hex, type),
          ...(mode === 'between' ? { value2: scanValueInput(value2, hex, type) } : {}),
          negate,
          alignment: Number(alignment),
          fast: fastScan,
          pauseGame,
          ...regionParams(),
        });
        setFirstDone(true);
        setTruncated(Boolean(summary.truncated));
      }
      setScanType(type);
      undoStack.current = [];
    } catch (cause) {
      setResults(previous.results);
      setTruncated(previous.truncated);
      setFirstDone(previous.firstDone);
      setCanUndo(previous.canUndo);
      undoStack.current = previous.undoStack;
      setError(errorText(cause));
    } finally {
      setBusy(false);
      setProgress(null);
      setCancelRequested(false);
    }
  }

  async function nextScan(): Promise<void> {
    if (mode === 'unknown') {
      setError('未知初始值只用于新的扫描');
      return;
    }
    if (type !== scanType) {
      setError('数值类型已更改，请使用新的扫描');
      return;
    }
    if (VALUE_MODES.has(mode)) {
      if (!value.trim()) {
        setError('请输入数值');
        return;
      }
      if (mode === 'between' && !value2.trim()) {
        setError('请输入上限');
        return;
      }
    }
    setBusy(true);
    setError('');
    setProgress(null);
    undoStack.current.push({ results, truncated });
    setResults([]);
    setTruncated(false);
    setSelectedAddress(undefined);
    try {
      const { summary } = await runStream('scan.next', {
        mode,
        ...(VALUE_MODES.has(mode)
          ? { value: scanValueInput(value, hex, type) }
          : {}),
        ...(mode === 'between' ? { value2: scanValueInput(value2, hex, type) } : {}),
        negate,
        pauseGame,
      });
      setTruncated(Boolean(summary.truncated));
      const can = Boolean(summary.canUndo);
      setCanUndo(can);
      if (!can) undoStack.current = [];
    } catch (cause) {
      const previous = undoStack.current.pop();
      if (previous) {
        setResults(previous.results);
        setTruncated(previous.truncated);
      }
      setError(errorText(cause));
    } finally {
      setBusy(false);
      setProgress(null);
      setCancelRequested(false);
    }
  }

  async function undo(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      const response = await memoryCall<{ count: number; truncated: boolean; canUndo?: boolean }>(
        'scan.undo',
        { includeResults: false },
      );
      const previous = undoStack.current.pop();
      if (previous) {
        setResults(previous.results);
        setTruncated(previous.truncated);
      } else {
        setResults([]);
        setTruncated(false);
      }
      const can = Boolean(response.canUndo);
      setCanUndo(can);
      if (!can) undoStack.current = [];
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  async function reset(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await memoryCall('scan.reset');
      setResults([]);
      setTruncated(false);
      setFirstDone(false);
      setCanUndo(false);
      setProgress(null);
      setSelectedAddress(undefined);
      undoStack.current = [];
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function chooseModule(name: string): void {
    setModuleChoice(name);
    const module = modules.find((item) => item.name === name);
    if (!module) return;
    try {
      const base = BigInt(module.base);
      setStart(module.base);
      setStop(`0x${(base + BigInt(module.size)).toString(16)}`);
    } catch {
      setStart(module.base);
    }
  }

  function dragControlsWidth(delta: number): void {
    const width = root.current?.clientWidth ?? 0;
    if (width <= 0) return;
    setControlsWidth((previous) => {
      const max = Math.max(230, Math.min(width - 220, width * 0.65));
      const next = Math.min(max, Math.max(220, previous - delta));
      try {
        localStorage.setItem(CONTROLS_WIDTH_KEY, String(next));
      } catch {
        // Ignore unavailable storage.
      }
      return next;
    });
  }

  const percent =
    progress && progress.total > 0
      ? Math.floor(Math.min(1, progress.processed / progress.total) * 100)
      : null;

  return (
    <div ref={root} className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <div className="flex shrink-0 items-center gap-2 border-b border-line bg-panel px-2 py-1 text-badge">
          <span className="text-dim">
            结果: {results.length}
            {truncated ? '（已截断）' : ''}
          </span>
          {busy ? (
            <span className="text-faint">
              扫描中{percent !== null ? ` ${percent}%` : ''}
            </span>
          ) : null}
        </div>
        {error ? <div className="shrink-0 border-b border-line px-2 py-1 text-failed">{error}</div> : null}
        <ScanResults
          results={results}
          type={type}
          onAdd={onAdd}
          selectedAddress={selectedAddress}
          onSelect={setSelectedAddress}
        />
      </div>
      <ResizeHandle axis="x" onDrag={dragControlsWidth} />
      <ScanControls
        type={type}
        onType={setType}
        mode={mode}
        onMode={setMode}
        value={value}
        onValue={setValue}
        value2={value2}
        onValue2={setValue2}
        hex={hex}
        onHex={setHex}
        negate={negate}
        onNegate={setNegate}
        alignment={alignment}
        onAlignment={setAlignment}
        start={start}
        onStart={setStart}
        stop={stop}
        onStop={setStop}
        moduleChoice={moduleChoice}
        onModuleChoice={chooseModule}
        modules={modules}
        writable={writable}
        onWritable={setWritable}
        executable={executable}
        onExecutable={setExecutable}
        copyOnWrite={copyOnWrite}
        onCopyOnWrite={setCopyOnWrite}
        fastScan={fastScan}
        onFastScan={setFastScan}
        pauseGame={pauseGame}
        onPauseGame={setPauseGame}
        busy={busy}
        firstDone={firstDone}
        canUndo={canUndo}
        cancelRequested={cancelRequested}
        onFirstScan={() => void firstScan()}
        onNextScan={() => void nextScan()}
        onUndo={() => void undo()}
        onCancel={() => void cancelScan()}
        onReset={() => void reset()}
        onViewMemory={() => setViewerOpen(true)}
        width={controlsWidth}
      />
      {viewerOpen ? (
        <MemoryViewer
          initialAddress={selectedAddress ?? ''}
          onClose={() => setViewerOpen(false)}
        />
      ) : null}
    </div>
  );
}
