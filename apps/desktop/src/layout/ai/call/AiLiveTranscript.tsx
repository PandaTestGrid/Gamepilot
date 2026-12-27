/** Only speech scrolls; following live updates pauses while the user reads back. */
import { clsx } from 'clsx';
import { Captions } from 'lucide-react';
import { type ReactNode, useLayoutEffect, useRef } from 'react';

import type { LiveTranscriptEntry } from '@/lib/ai/live-transcript';
import type { LiveVideoPhase } from '@/stores/liveVideo.store';
import './ai-live-transcript.css';

function syncOverflowFade(log: HTMLDivElement): void {
  const overflow = log.scrollHeight - log.clientHeight > 1;
  log.dataset.fadeTop = String(overflow && log.scrollTop > 1);
  log.dataset.fadeBottom = String(overflow && log.scrollTop + log.clientHeight < log.scrollHeight - 1);
}

export function AiLiveTranscript({
  entries,
  phase,
  model,
  issue,
  logLabel = '双工对话记录',
}: {
  readonly entries: readonly LiveTranscriptEntry[];
  readonly phase: LiveVideoPhase;
  readonly model: string;
  readonly issue?: string | null;
  readonly logLabel?: string;
}): ReactNode {
  const logRef = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const visible = entries.filter((entry) => entry.text.trim().length > 0);

  useLayoutEffect(() => {
    const log = logRef.current;
    if (!log) return;
    if (follow.current) log.scrollTop = log.scrollHeight;
    syncOverflowFade(log);
  }, [entries]);

  useLayoutEffect(() => {
    const log = logRef.current;
    if (!log) return;
    const observer = new ResizeObserver(() => {
      if (follow.current) log.scrollTop = log.scrollHeight;
      syncOverflowFade(log);
    });
    syncOverflowFade(log);
    observer.observe(log);
    return () => observer.disconnect();
  }, []);

  return (
    <section
      data-testid="ai-live-transcript"
      data-phase={phase}
      aria-label="实时对话"
      className="flex h-full min-h-0 flex-col"
    >
      <header className="flex shrink-0 items-center justify-between gap-3 px-1 py-2 text-badge text-dim">
        <span className="inline-flex shrink-0 items-center gap-1">
          <Captions className="size-4" strokeWidth={1.75} aria-hidden="true" />
          实时字幕
        </span>
        <span className="truncate" title={model}>{model}</span>
      </header>
      {issue && (
        <p role="alert" className="shrink-0 px-1 pb-1 text-badge leading-4 text-warn select-text">
          {issue}
        </p>
      )}
      <div
        ref={logRef}
        role="log"
        aria-label={logLabel}
        aria-relevant="additions text"
        data-fade-top="false"
        data-fade-bottom="false"
        className="ai-live-transcript-log min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain px-1 pb-2 select-text"
        onScroll={(event) => {
          const log = event.currentTarget;
          follow.current = log.scrollHeight - log.scrollTop - log.clientHeight <= 8;
          syncOverflowFade(log);
        }}
      >
        {visible.map((entry, index) => {
          const assistant = entry.role === 'assistant';
          const latest = index === visible.length - 1;
          return (
            <article
              key={entry.id}
              data-testid="live-transcript-entry"
              data-role={entry.role}
              data-final={entry.final}
              className="grid grid-cols-[1.25rem_minmax(0,1fr)] items-start gap-2"
            >
              <span className={clsx(
                'sticky top-0 text-center text-badge font-medium',
                latest ? 'leading-6' : 'leading-5',
                assistant ? 'text-brand' : 'text-dim',
              )}>
                {assistant ? 'AI' : '你'}
              </span>
              <p
                className={clsx(
                  'whitespace-pre-wrap [overflow-wrap:anywhere]',
                  latest ? 'text-title leading-6 font-medium text-fg' : 'text-panelhead leading-5 text-dim',
                )}
              >
                {entry.text}
                {!entry.final && (
                  <span
                    className="ml-1 inline-block h-3.5 w-0.5 bg-brand align-middle motion-safe:animate-pulse"
                    aria-hidden="true"
                  />
                )}
              </p>
            </article>
          );
        })}
      </div>
    </section>
  );
}
