/** 设置 → 工具审计：查看 AI 最近调用了哪些工具（权限/成败/耗时），可清空。 */
import { Trash2 } from 'lucide-react';
import { type ReactNode } from 'react';

import { useAgentAuditStore } from '@/stores/agentAudit.store';

export function AuditSettings(): ReactNode {
  const entries = useAgentAuditStore((state) => state.entries);
  const clear = useAgentAuditStore((state) => state.clear);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <p className="text-[10px] leading-snug text-faint">
          每次工具调用都会记录：工具名、当时权限、成败、耗时。只保留最近 200 条。
        </p>
        <span className="flex-1" />
        <button
          type="button"
          data-testid="audit-clear"
          onClick={clear}
          className="flex items-center gap-1 rounded-sm border border-line px-1.5 py-0.5 text-[10px] text-dim hover:text-failed"
        >
          <Trash2 className="size-3" />
          清空
        </button>
      </div>
      {entries.length === 0 ? (
        <p className="text-[10px] text-faint">还没有工具调用记录。</p>
      ) : (
        <div className="max-h-[380px] space-y-1 overflow-auto">
          {entries.map((entry) => (
            <div
              key={entry.id}
              data-testid="audit-entry"
              className="flex items-center gap-1.5 rounded-sm border border-line/70 px-1.5 py-1 text-[10px]"
            >
              <span className={entry.ok ? 'text-emerald-500' : 'text-failed'}>{entry.ok ? '✓' : '✕'}</span>
              <span className="font-mono text-fg">{entry.tool}</span>
              <span className="rounded-sm bg-raised px-1 text-faint">{entry.permission}</span>
              <span className="min-w-0 flex-1 truncate text-faint">{entry.detail}</span>
              <span className="text-faint">{entry.durationMs}ms</span>
              <span className="text-faint">{new Date(entry.ts).toLocaleTimeString()}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
