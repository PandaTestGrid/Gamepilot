/** Host-rendered JSON UI tree for extension views. No plugin HTML/JS is executed. */
import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';
import type { ExtensionUiNode } from '@/lib/rpc/extensions';
import { Button } from '@/ui/controls';
import { ExtensionForm } from './ExtensionForm';

type ActionHandler = (action: string, values: Record<string, unknown>) => void;

export function ExtensionUiView({
  ui,
  onAction,
  busy = false,
}: {
  ui: ExtensionUiNode;
  onAction: ActionHandler;
  busy?: boolean;
}): ReactNode {
  const node = ui;
  switch (node.type) {
    case 'stack':
    case 'row':
    case 'section': {
      const children = node.children.map((child, index) => (
        <ExtensionUiView key={index} ui={child} onAction={onAction} busy={busy} />
      ));
      return node.type === 'section' ? (
        <section aria-label={node.title} className="min-w-0 border border-line bg-panel">
          <h2 className="min-h-5 border-b border-line bg-raised px-2 py-1 text-badge leading-tight font-medium break-words text-fg">
            {node.title}
          </h2>
          <div className="flex min-w-0 flex-col gap-2 p-2">{children}</div>
        </section>
      ) : (
        <div className={cn('flex min-w-0 gap-2', node.type === 'row' ? 'flex-wrap items-center' : 'flex-col')}>
          {children}
        </div>
      );
    }
    case 'text':
      return (
        <p className={cn('text-body leading-relaxed whitespace-pre-wrap break-words', node.muted ? 'text-dim' : 'text-fg')}>
          {node.text}
        </p>
      );
    case 'button':
      return (
        <Button
          variant={node.variant === 'primary' ? 'primary' : 'outline'}
          disabled={busy || node.disabled}
          onClick={() => {
            if (!busy && !node.disabled) onAction(node.action, node.values ?? {});
          }}
          className="w-fit max-w-full py-1 text-left leading-tight break-words"
        >
          {node.label}
        </Button>
      );
    case 'form':
      return <ExtensionForm node={node} onAction={onAction} busy={busy} />;
    case 'divider':
      return <div className="h-px bg-line" />;
    case 'list':
      return node.items.length ? (
        <ul className="flex min-w-0 flex-col divide-y divide-line border-y border-line">
          {node.items.map((item, index) => (
            <li key={index} className="flex min-h-row min-w-0 flex-wrap items-center gap-x-2 gap-y-1 py-1 text-body">
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-fg">{item.text}</span>
              {'detail' in item && item.detail ? (
                <span className="min-w-0 max-w-[60%] text-right break-words text-dim tabular-nums">
                  {item.detail}
                </span>
              ) : null}
              {item.action ? (
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => onAction(item.action!, item.values ?? {})}
                  className="shrink-0"
                >
                  执行
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null;
    case 'image':
      return (
        <img
          src={node.src}
          alt={node.alt ?? ''}
          style={node.maxHeight ? { maxHeight: node.maxHeight } : undefined}
          className="max-w-full rounded-sm border border-line object-contain"
        />
      );
  }
}
