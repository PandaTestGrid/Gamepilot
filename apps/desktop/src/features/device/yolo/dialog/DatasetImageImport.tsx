import { useRef, useState } from 'react';
import { ImagePlus } from 'lucide-react';
import type { Snapshot } from './types';

function readImage(file: File): Promise<Snapshot> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`无法读取 ${file.name}`));
    reader.onload = () => {
      if (typeof reader.result !== 'string') { reject(new Error(`无法读取 ${file.name}`)); return; }
      const url = reader.result;
      const image = new Image();
      image.onerror = () => reject(new Error(`无法打开 ${file.name}`));
      image.onload = () => resolve({ url, imageSourceId: crypto.randomUUID(), width: image.naturalWidth, height: image.naturalHeight });
      image.src = url;
    };
    reader.readAsDataURL(file);
  });
}

/** Local image ingestion deliberately has no device/graph RPC dependency. */
export function DatasetImageImport({ disabled, onSelect }: {
  disabled: boolean;
  onSelect: (image: Snapshot) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [images, setImages] = useState<{ name: string; snapshot: Snapshot }[]>([]);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  return <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-line px-2 py-1">
    <button type="button" disabled={disabled || loading} onClick={() => input.current?.click()}
      className="flex h-6 shrink-0 items-center gap-1 rounded-sm px-2 text-badge text-dim hover:bg-raised hover:text-fg disabled:opacity-40">
      <ImagePlus className="size-3.5" strokeWidth={1.75} />导入图片
    </button>
    <input ref={input} type="file" accept="image/*" multiple hidden aria-label="导入标注图片"
      onChange={(event) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = '';
        if (!files.length) return;
        setLoading(true);
        setError('');
        void Promise.all(files.map(async (file) => ({ name: file.name, snapshot: await readImage(file) })))
          .then((next) => { setImages((current) => [...current, ...next]); if (next[0]) onSelect(next[0].snapshot); })
          .catch((caught: unknown) => setError(caught instanceof Error ? caught.message : String(caught)))
          .finally(() => setLoading(false));
      }} />
    {images.map((image, index) => <button key={index} type="button" disabled={disabled || loading}
      onClick={() => onSelect(image.snapshot)} title={image.name}
      className="h-6 max-w-32 shrink-0 truncate rounded-sm px-2 text-badge text-dim hover:bg-raised hover:text-fg disabled:opacity-40">{image.name}</button>)}
    {error ? <span role="alert" className="text-badge text-failed">{error}</span> : null}
  </div>;
}
