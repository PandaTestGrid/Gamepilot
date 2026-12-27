import { useRef, useState } from 'react';
import { callJob, errorText } from './api';
import { ResizeHandle } from './ResizeHandle';
import { targetParams, type TableEntry } from './types';

const SAMPLE = `[
  {"op": "write", "address": "0x0", "type": "int32", "value": 0}
]`;

interface ScriptResult {
  index: number;
  op?: string;
  ok: boolean;
  error?: string;
  result?: unknown;
}

export function ScriptPanel({ entries }: { entries: TableEntry[] }) {
  const [text, setText] = useState(SAMPLE);
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [ratio, setRatio] = useState(0.5);
  const split = useRef<HTMLDivElement>(null);

  function fromTable(): void {
    const steps = entries.map((entry) => ({
      op: 'write',
      ...targetParams(entry.target),
      type: entry.type,
      value: entry.value,
      ...(entry.length ? { length: entry.length } : {}),
    }));
    setText(JSON.stringify(steps, null, 2));
  }

  async function run(): Promise<void> {
    setBusy(true);
    setError('');
    setOutput('');
    try {
      const steps = JSON.parse(text) as unknown;
      if (!Array.isArray(steps)) throw new Error('脚本必须是 JSON 数组');
      const response = await callJob<{ results: ScriptResult[] }>('script.run', { steps });
      setOutput(JSON.stringify(response.results, null, 2));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }

  function dragSplit(delta: number): void {
    const width = split.current?.clientWidth ?? 0;
    if (width <= 0) return;
    setRatio((previous) => Math.min(0.8, Math.max(0.2, previous + delta / width)));
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-badge">
        <button type="button" className="gp-ghost" onClick={fromTable} disabled={!entries.length}>
          从地址表生成
        </button>
        <button type="button" className="gp-ghost" disabled={busy} onClick={() => void run()}>
          运行
        </button>
        <span className="text-faint">等待 / 读取 / 写入</span>
      </div>
      {error ? <div className="shrink-0 border-b border-line px-3 py-1.5 text-badge text-failed">{error}</div> : null}
      <div ref={split} className="flex min-h-0 flex-1 overflow-hidden p-2">
        <div className="flex min-h-0 min-w-0" style={{ flex: `${ratio} 1 0%` }}>
          <textarea
            className="gp-input min-h-0 w-full resize-none font-mono"
            style={{ height: '100%' }}
            value={text}
            onChange={(event) => setText(event.target.value)}
            spellCheck={false}
          />
        </div>
        <ResizeHandle axis="x" onDrag={dragSplit} />
        <div className="flex min-h-0 min-w-0" style={{ flex: `${1 - ratio} 1 0%` }}>
          <pre
            className="min-h-0 w-full overflow-auto whitespace-pre-wrap rounded-sm border border-line bg-canvas p-2 font-mono text-badge text-dim"
            style={{ height: '100%' }}
          >
            {output}
          </pre>
        </div>
      </div>
    </div>
  );
}
