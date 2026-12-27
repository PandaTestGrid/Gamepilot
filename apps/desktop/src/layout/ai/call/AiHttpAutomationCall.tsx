/** HTTP simplex automation uses the same goal controls as the realtime call, without Agent cards. */
import { ArrowUp, Mic, Pause, Play, Square } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useToastStore } from '@/stores/toast.store';
import { useHttpAutomationStore } from '@/stores/httpAutomation.store';
import { AiLiveDualBrain } from './AiLiveDualBrain';

export function AiHttpAutomationCall(): ReactNode {
  const state = useHttpAutomationStore();
  const [draft, setDraft] = useState('');
  const submit = (): void => {
    if (!draft.trim()) return;
    state.submit(draft);
    setDraft('');
  };
  return (
    <div data-testid="ai-http-automation-call" className="flex min-h-0 flex-1 flex-col gap-2 px-3 py-2">
      <div className="flex items-center justify-between border-b border-line pb-1 text-badge">
        <span className="text-fg">HTTP 单工 · 快慢脑</span>
        <span role="status" className="text-dim">{state.activity ?? (state.phase === 'paused' ? '已暂停' : '等待指令')}</span>
      </div>
      <AiLiveDualBrain />
      <div className="min-h-0 flex-1 space-y-3 overflow-auto py-2" role="log" aria-label="自动化会话">
        {state.transcript.map((entry, index) => (
          <div key={index} className={entry.role === 'user' ? 'ml-6 rounded-md bg-raised px-2 py-1 text-body text-fg' : 'mr-6 whitespace-pre-wrap text-body text-fg'}>
            {entry.text}
          </div>
        ))}
      </div>
      {state.feedback ? <p role="status" className="text-badge text-pending">{state.feedback}</p> : null}
      {state.listening ? <div className="flex min-h-6 items-center gap-2 text-badge text-dim"><Mic className="size-3.5 shrink-0 text-brand" />{state.liveText || '正在听…'}</div> : null}
      <div className="flex items-center justify-center gap-3 py-1">
        {!state.listening ? <button type="button" aria-label="开启麦克风" onClick={() => { void state.start(true).catch((error: unknown) => useToastStore.getState().push(error instanceof Error ? error.message : String(error))); }} className="rounded-full border border-line p-2 text-fg hover:bg-raised"><Mic className="size-4" /></button> : null}
        <button type="button" aria-label={state.phase === 'paused' ? '继续操作' : '暂停操作'}
          onClick={state.phase === 'paused' ? state.resume : state.pause} className="rounded-full border border-line p-2 text-fg hover:bg-raised">
          {state.phase === 'paused' ? <Play className="size-4" /> : <Pause className="size-4" />}
        </button>
        <button type="button" aria-label="结束自动化会话" onClick={() => void state.stop()} className="rounded-full border border-line p-2 text-failed hover:bg-raised"><Square className="size-4" /></button>
      </div>
      <div data-testid="ai-chat-composer" className="flex min-w-0 items-center gap-2 rounded-md border border-line bg-panel px-2 py-1 focus-within:border-brand/70">
        <textarea aria-label="通话指令" data-testid="ai-chat-input" placeholder="输入指令" rows={1} value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); submit(); } }}
          className="min-w-0 flex-1 resize-none bg-transparent text-body leading-6 text-fg outline-none placeholder:text-dim" />
        <button type="button" aria-label="发送指令" disabled={!draft.trim()} onClick={submit} className="rounded-full p-1 text-brand disabled:opacity-40"><ArrowUp className="size-4" /></button>
      </div>
    </div>
  );
}
