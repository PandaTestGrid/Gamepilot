import type { ReactNode } from 'react';

import '@/components/ai-cursor-overlay.css';

export function AiPointer({ action, seq }: { action: string; seq: number }): ReactNode {
  return (
    <div className="ai-cursor-scene" data-action={action} aria-hidden="true">
      {action !== 'idle' && <span key={seq} className="ai-cursor-ring" />}
      <svg className="ai-cursor-arrow" viewBox="0 0 24 24" width="22" height="22">
        <path d="M2 2 22 11 13 13 10 22Z" fill="currentColor" stroke="#071b30" strokeWidth="3.5" strokeLinejoin="round" />
        <path d="M2 2 13 13 10 22Z" fill="#217cff" />
        <path d="M2 2 22 11 13 13 10 22Z" fill="none" stroke="#edffff" strokeWidth="1.4" strokeLinejoin="round" />
        <path d="m16 18 2-2 2 2-2 2Z" fill="currentColor" stroke="#071b30" strokeWidth="1" />
      </svg>
    </div>
  );
}
