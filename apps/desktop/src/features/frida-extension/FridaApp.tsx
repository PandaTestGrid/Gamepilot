import { useEffect, useRef, useState } from 'react';
import { callFridaJob, fridaCall, fridaError } from './api';

interface ScreenDevice {
  readonly id: string;
  readonly name: string;
  readonly kind?: string;
}

interface Target {
  platform: string;
  pid: number;
  name: string;
  windowTitle?: string;
  package?: string;
  serial?: string;
  arch?: string;
}

interface LogEntry {
  id: number;
  level: string;
  text: string;
}

interface Bridge {
  context?: { device?: ScreenDevice | null };
  onContextChanged?: (listener: (context: { device?: ScreenDevice | null }) => void) => () => void;
}

const TEMPLATES = [
  {
    label: '连接信息',
    code: `console.log('arch=' + Process.arch + ' pid=' + Process.id);
console.log(JSON.stringify(Process.enumerateModules().slice(0, 20).map(function (m) {
  return { name: m.name, base: m.base.toString(), size: m.size };
}), null, 2));
`,
  },
  {
    label: '扫描特征码',
    code: `var mod = Process.getModuleByName('game.exe');
var hits = Memory.scanSync(mod.base, mod.size, '48 8B ?? ?? ?? ?? 89');
console.log(JSON.stringify(hits.slice(0, 100).map(function (h) { return h.address.toString(); }), null, 2));
`,
  },
  {
    label: 'Hook 导出函数',
    code: `var target = Module.getGlobalExportByName('TargetFunction');
Interceptor.attach(target, {
  onEnter(args) { console.log('enter', this.context.rip.toString(), args[0].toString()); },
  onLeave(retval) { console.log('leave', retval.toString()); }
});
`,
  },
  {
    label: '读写内存',
    code: `var address = ptr('0x0000000000000000');
console.log('before', address.readU32());
address.writeU32(100);
console.log('after', address.readU32());
`,
  },
];

function screenBridge(): Bridge | undefined {
  return (window as unknown as { gamepilot?: Bridge }).gamepilot;
}

export function FridaApp() {
  const [screenDevice, setScreenDevice] = useState<ScreenDevice | null>(
    () => screenBridge()?.context?.device ?? null,
  );
  const [connected, setConnected] = useState<Target | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectNonce, setConnectNonce] = useState(0);
  const [code, setCode] = useState(TEMPLATES[0]?.code ?? '');
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [scriptRunning, setScriptRunning] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const cursor = useRef(0);
  const logBox = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const bridge = screenBridge();
    return bridge?.onContextChanged?.((context) => {
      setScreenDevice(context.device ?? null);
    });
  }, []);

  useEffect(() => {
    let active = true;
    const deviceId = screenDevice?.id;
    const deviceName = screenDevice?.name ?? '';
    queueMicrotask(() => {
      if (!active) return;
      if (!deviceId) {
        setConnected(null);
        setError('');
        setConnecting(false);
        return;
      }
      setConnecting(true);
      setError('');
      setConnected(null);
      setLogs([]);
      setScriptRunning(false);
      cursor.current = 0;
      void callFridaJob<Target>('connect', { deviceId, name: deviceName })
        .then((target) => {
          if (!active) return;
          setConnected(target);
        })
        .catch((cause: unknown) => {
          if (!active) return;
          setError(fridaError(cause));
        })
        .finally(() => {
          if (active) setConnecting(false);
        });
    });
    return () => {
      active = false;
    };
  }, [screenDevice?.id, screenDevice?.name, connectNonce]);

  useEffect(() => {
    if (!connected) return;
    let active = true;
    const timer = window.setInterval(() => {
      void fridaCall<{ logs: LogEntry[]; nextCursor: number; scriptRunning: boolean }>('poll', {
        cursor: cursor.current,
      })
        .then((result) => {
          if (!active) return;
          cursor.current = result.nextCursor;
          if (result.logs.length) {
            setLogs((previous) => [...previous, ...result.logs].slice(-3000));
          }
          setScriptRunning(result.scriptRunning);
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [connected]);

  useEffect(() => {
    logBox.current?.scrollTo({ top: logBox.current.scrollHeight });
  }, [logs]);

  function reconnect(): void {
    if (!screenDevice?.id) return;
    setConnectNonce((value) => value + 1);
  }

  async function disconnect(): Promise<void> {
    setBusy(true);
    setError('');
    try {
      await fridaCall('disconnect');
    } catch (cause) {
      setError(fridaError(cause));
    } finally {
      setConnected(null);
      setScriptRunning(false);
      setLogs([]);
      setBusy(false);
    }
  }

  async function runScript(): Promise<void> {
    if (!connected || !code.trim() || busy) return;
    setBusy(true);
    setError('');
    setLogs([]);
    cursor.current = 0;
    try {
      await fridaCall('script.start', { code });
      setScriptRunning(true);
    } catch (cause) {
      setError(fridaError(cause));
      setScriptRunning(false);
    } finally {
      setBusy(false);
    }
  }

  async function stopScript(): Promise<void> {
    setBusy(true);
    try {
      await fridaCall('script.stop');
    } catch (cause) {
      setError(fridaError(cause));
    } finally {
      setScriptRunning(false);
      setBusy(false);
    }
  }

  const label = connected
    ? `${connected.name} · ${connected.pid}${connected.arch ? ` · ${connected.arch}` : ''}`
    : screenDevice
      ? `${screenDevice.name} · ${screenDevice.id}`
      : '当前画面未选择窗口或设备';

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-canvas text-badge text-fg">
      <div className="flex flex-wrap items-center gap-2 border-b border-line bg-panel px-2 py-1.5">
        <span className="min-w-0 flex-1 truncate text-dim" title={label}>
          {label}
        </span>
        {connected ? (
          <button type="button" className="gp-ghost" disabled={busy} onClick={() => void disconnect()}>
            断开
          </button>
        ) : null}
        <button
          type="button"
          className="gp-ghost"
          disabled={!screenDevice || connecting || busy}
          onClick={reconnect}
        >
          {connecting ? '连接中…' : '重新连接'}
        </button>
      </div>
      {error ? <div className="border-b border-line px-2 py-1.5 text-failed">{error}</div> : null}
      {connected ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-2 py-1.5">
            <select
              className="gp-select w-40"
              value=""
              onChange={(event) => {
                const found = TEMPLATES.find((item) => item.label === event.target.value);
                if (found) setCode(found.code);
                event.currentTarget.value = '';
              }}
            >
              <option value="">插入模板</option>
              {TEMPLATES.map((item) => (
                <option key={item.label} value={item.label}>
                  {item.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="gp-ghost"
              disabled={busy || !code.trim() || scriptRunning}
              onClick={() => void runScript()}
            >
              运行
            </button>
            <button
              type="button"
              className="gp-ghost"
              disabled={busy || !scriptRunning}
              onClick={() => void stopScript()}
            >
              停止
            </button>
            <button type="button" className="gp-ghost ml-auto" onClick={() => setLogs([])}>
              清空输出
            </button>
            <span className={scriptRunning ? 'text-confirmed' : 'text-faint'}>
              {scriptRunning ? '脚本运行中' : '脚本已停止'}
            </span>
          </div>
          <div className="grid min-h-0 flex-1 grid-cols-2 gap-2 p-2">
            <textarea
              className="gp-input min-h-0 resize-none font-mono"
              value={code}
              disabled={scriptRunning}
              onChange={(event) => setCode(event.target.value)}
              spellCheck={false}
            />
            <div
              ref={logBox}
              className="min-h-0 overflow-auto whitespace-pre-wrap break-words rounded-sm border border-line bg-canvas p-2 font-mono text-badge"
            >
              {logs.map((item) => (
                <div key={item.id} className={item.level === 'error' ? 'text-failed' : 'text-dim'}>
                  {item.text}
                </div>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center text-faint">
          {connecting ? '正在连接当前画面…' : '选择 Windows 窗口或 Android 设备后自动连接'}
        </div>
      )}
    </div>
  );
}
