import { CircleHelp, ExternalLink, FlaskConical, Loader2, PackageCheck, Wrench } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useExtensionWorkbench } from '@/features/extensions/extension-workbench.store';
import { listExtensions } from '@/lib/rpc/extensions';
import { messageOf } from '@/lib/errors';
import { cn } from '@/lib/utils';
import type { PluginCard, PluginDraftCard, PluginResultCard } from '@/lib/ai/plugin-interaction';
import { useChatStore } from '@/stores/chat.store';
import { Button } from '@/ui/controls';
import { AiPluginDraftEditor } from './AiPluginDraftEditor';
import { AiPluginQuestion } from './AiPluginQuestion';

function DraftCard({ card, id, pending }: { card: PluginDraftCard; id: number; pending: boolean }): ReactNode {
  const [spec, setSpec] = useState(card.spec);
  const [error, setError] = useState('');
  return (
    <div className="min-w-0 space-y-2 px-3 py-2">
      <p className="break-words font-medium text-fg">{card.name}</p>
      {pending && spec ? (
        <>
          {spec.description ? <p className="whitespace-pre-wrap break-words text-dim">{spec.description}</p> : null}
          <AiPluginDraftEditor spec={spec} onChange={(next) => { setSpec(next); setError(''); }} />
          <p className="text-badge text-dim">插件代码将使用本机权限运行。</p>
          <div className="flex flex-wrap gap-1">
            <Button variant="primary" onClick={() => {
              try { useChatStore.getState().answerPluginCard(id, { kind: 'install', spec }); }
              catch (cause) { setError(messageOf(cause)); }
            }}>确认安装</Button>
            <Button variant="outline"
              onClick={() => useChatStore.getState().answerPluginCard(id, { kind: 'decline' })}>取消安装</Button>
          </div>
          {error ? <p role="alert" className="text-failed">{error}</p> : null}
        </>
      ) : null}
    </div>
  );
}

function TestPlugin({ card }: { card: PluginResultCard }): ReactNode {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const open = async (): Promise<void> => {
    setBusy(true);
    setError('');
    try {
      const { extensions } = await listExtensions();
      const extension = extensions.find((item) => item.id === card.extensionId && item.installed && item.enabled);
      const view = extension?.views.find((view) => view.id === card.view?.id) ?? extension?.views[0];
      if (!view || !extension) throw new Error('插件未启用或没有可打开的面板');
      useExtensionWorkbench.getState().open(extension.id, view);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3 py-2">
      <p className="min-w-0 break-words font-medium text-fg">{card.name} <span className="font-mono text-badge font-normal text-dim">v{card.version}</span></p>
      <Button variant="outline" disabled={busy} onClick={() => void open()}>
        <ExternalLink className="size-3.5" aria-hidden="true" />打开插件测试
      </Button>
      {error ? <p role="alert" className="basis-full text-failed">{error}</p> : null}
    </div>
  );
}

export function AiPluginCard({ id, card, status, error }: {
  readonly id: number;
  readonly card: PluginCard;
  readonly status: 'running' | 'done' | 'error';
  readonly error: string | null;
}): ReactNode {
  const pending = status === 'running';
  const waiting = pending && (card.kind === 'question' || card.kind === 'draft' && Boolean(card.spec));
  const title = card.kind === 'question' ? (card.mode === 'plan' ? '确认实现方案' : '需要你的回复')
    : card.kind === 'draft' ? (waiting ? '审核实现' : '实现与安装')
      : card.kind === 'tested' ? '面板加载通过'
        : card.kind === 'opened' ? '插件已打开'
          : card.kind === 'action-tested' ? '插件测试结果' : '插件已安装';
  const Icon = card.kind === 'question' ? CircleHelp : card.kind === 'draft' ? Wrench
    : card.kind === 'tested' || card.kind === 'action-tested' ? FlaskConical : card.kind === 'opened' ? ExternalLink : PackageCheck;
  const statusLabel = waiting ? '等待你' : pending ? '安装中' : status === 'error' ? '未完成' : card.kind === 'question' ? '已回复' : null;
  return (
    <section aria-label={title} data-testid="ai-plugin-card"
      className="min-w-0 border border-line bg-panel text-body leading-relaxed">
      <header className="flex min-h-7 flex-wrap items-center gap-2 border-b border-line bg-raised px-3 py-1 text-panelhead font-medium text-fg">
        {pending && !waiting
          ? <Loader2 className="size-3.5 shrink-0 animate-spin text-dim motion-reduce:animate-none" aria-hidden="true" />
          : <Icon className="size-3.5 shrink-0 text-dim" aria-hidden="true" />}
        {title}
        {statusLabel ? (
          <span className="ml-auto inline-flex shrink-0 items-center gap-1 text-badge font-normal text-dim">
            <span className={cn('size-1.5 rounded-full', pending ? 'bg-pending' : status === 'error' ? 'bg-failed' : 'bg-idle')} aria-hidden="true" />
            {statusLabel}
          </span>
        ) : null}
      </header>
      {card.kind === 'question' ? <AiPluginQuestion card={card} id={id} pending={waiting} />
        : card.kind === 'draft' ? <DraftCard card={card} id={id} pending={waiting} />
          : card.kind === 'installed' ? <TestPlugin card={card} />
            : <p className="break-words px-3 py-2 text-fg">
              {card.name}{card.view?.title && card.view.title !== card.name ? ` · ${card.view.title}` : ''}
              {card.kind === 'action-tested' ? ` · ${card.action.button}：${card.action.detail}` : ''}
            </p>}
      {error ? <p role="alert" className="break-words px-3 py-2 text-badge text-failed">{error}</p> : null}
    </section>
  );
}
