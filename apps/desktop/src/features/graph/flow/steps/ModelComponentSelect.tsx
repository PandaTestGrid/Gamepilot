import { useEffect, useState, type ReactNode } from 'react';
import { listModelComponents, type ModelComponent } from '@/lib/rpc/model-components';
import { messageOf } from '@/lib/errors';
import { useUiStore } from '@/stores/ui.store';

export function ModelComponentSelect({ value, disabled, className, onChange }: {
  value: string; disabled: boolean; className: string; onChange: (value: string) => void;
}): ReactNode {
  const [components, setComponents] = useState<ModelComponent[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    const load = (): void => {
      void listModelComponents().then((result) => {
        if (!cancelled) { setComponents(result.components.filter((item) => item.installed)); setError(null); }
      }).catch((cause: unknown) => { if (!cancelled) setError(messageOf(cause)); });
    };
    load();
    window.addEventListener('gamepilot:model-components-changed', load);
    return () => { cancelled = true; window.removeEventListener('gamepilot:model-components-changed', load); };
  }, []);
  return <>
    <label className="block space-y-0.5">
      <span className="text-faint">模型组件</span>
      <select className={className} value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
        <option value="">选择模型</option>
        {value && !components.some((item) => item.id === value) ? <option value={value} disabled>{value}（未安装）</option> : null}
        {components.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.version}</option>)}
      </select>
    </label>
    {value && !components.some((item) => item.id === value) ? <button type="button" disabled={disabled} className="text-badge text-brand" onClick={() => useUiStore.getState().openSettings('extensions')}>管理扩展…</button> : null}
    {error ? <span role="alert" className="text-badge text-failed">{error}</span> : null}
  </>;
}
