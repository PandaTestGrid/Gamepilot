import { Puzzle } from 'lucide-react';

export function ExtensionGlyph({ name }: { id: string; name: string }) {
  return (
    <span className="extm-icon" aria-hidden="true" title={name}>
      <Puzzle size={18} strokeWidth={1.6} />
    </span>
  );
}
