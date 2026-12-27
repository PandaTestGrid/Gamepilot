import { useEffect, useState } from 'react';
import { errorText, memoryCall } from './api';

function parseHex(value: string): bigint | null {
  try {
    return BigInt(value.trim());
  } catch {
    return null;
  }
}

export function MemoryViewer({
  initialAddress,
  onClose,
}: {
  initialAddress: string;
  onClose: () => void;
}) {
  const [address, setAddress] = useState(initialAddress);
  const [size, setSize] = useState('256');
  const [hex, setHex] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let active = true;
    const run = async (): Promise<void> => {
      if (!address.trim()) {
        setHex('');
        setError('');
        setLoading(false);
        return;
      }
      setLoading(true);
      setError('');
      try {
        const response = await memoryCall<{ value: string }>('memory.read', {
          address: address.trim(),
          type: 'bytes',
          length: Number(size),
        });
        if (active) setHex(response.value ?? '');
      } catch (cause) {
        if (active) {
          setHex('');
          setError(errorText(cause));
        }
      } finally {
        if (active) setLoading(false);
      }
    };
    queueMicrotask(() => void run());
    return () => {
      active = false;
    };
  }, [refresh, address, size]);

  const bytes = hex ? hex.split(/\s+/).filter(Boolean) : [];
  const base = parseHex(address);
  const rows: { offset: number; bytes: string[] }[] = [];
  for (let offset = 0; offset < bytes.length; offset += 16) {
    rows.push({ offset, bytes: bytes.slice(offset, offset + 16) });
  }

  return (
    <div className="fixed inset-0 z-20 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-full w-[560px] max-w-full flex-col rounded-sm border border-line bg-panel text-badge shadow-xl">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-2 py-1.5">
          <input
            className="gp-input h-6 w-44 font-mono"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="0x..."
          />
          <select className="gp-select h-6 w-24" value={size} onChange={(event) => setSize(event.target.value)}>
            {[128, 256, 512, 1024].map((value) => (
              <option key={value} value={String(value)}>
                {value} 字节
              </option>
            ))}
          </select>
          <button type="button" className="gp-ghost" disabled={loading} onClick={() => setRefresh((v) => v + 1)}>
            刷新
          </button>
          <button type="button" className="gp-ghost ml-auto" onClick={onClose}>
            关闭
          </button>
        </div>
        {error ? <div className="border-b border-line px-2 py-1.5 text-failed">{error}</div> : null}
        <div className="min-h-0 flex-1 overflow-auto p-2 font-mono text-badge">
          {rows.map((row) => {
            const rowAddress = base !== null ? base + BigInt(row.offset) : null;
            const ascii = row.bytes
              .map((item) => {
                const value = Number.parseInt(item, 16);
                return value >= 32 && value <= 126 ? String.fromCharCode(value) : '.';
              })
              .join('');
            return (
              <div key={row.offset} className="flex gap-2 whitespace-pre">
                <span className="text-faint">
                  {rowAddress !== null ? `0x${rowAddress.toString(16).toUpperCase()}` : ''}
                </span>
                <span className="text-dim">{row.bytes.map((item) => item.padStart(2, '0')).join(' ')}</span>
                <span>{ascii}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
