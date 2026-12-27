import { ArrowUp, Check } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { PLUGIN_REPLY_LIMIT, type PluginQuestion } from '@/lib/ai/plugin-interaction';
import { useChatStore } from '@/stores/chat.store';
import { Button, Input } from '@/ui/controls';
import { ChatMarkdown } from '../messages/ChatMarkdown';

export function AiPluginQuestion({ card, id, pending }: {
  readonly card: PluginQuestion;
  readonly id: number;
  readonly pending: boolean;
}): ReactNode {
  const [value, setValue] = useState('');
  const send = (text: string): void => {
    if (useChatStore.getState().answerPluginCard(id, { kind: 'reply', text })) setValue('');
  };
  return (
    <>
      <div className="min-w-0 px-3 py-2">
        <ChatMarkdown text={card.prompt} context="plan" />
      </div>
      {pending ? (
        <div className="space-y-2 border-t border-line bg-canvas px-3 py-2">
          {card.mode === 'plan' || card.options.length > 0 ? (
            <div className="flex flex-wrap items-start gap-1">
              {card.mode === 'plan' ? (
                <Button variant="primary"
                  onClick={() => useChatStore.getState().answerPluginCard(id, { kind: 'approve' })}>
                  <Check className="size-3.5 shrink-0" aria-hidden="true" />
                  按此实现
                </Button>
              ) : null}
              {card.options.map((option) => (
                <Button key={option} variant="outline" className="max-w-full py-1 text-left leading-tight break-words"
                  onClick={() => send(option)}>{option}</Button>
              ))}
            </div>
          ) : null}
          <form className="flex min-w-0 items-center gap-1"
            onSubmit={(event) => { event.preventDefault(); send(value); }}>
            <Input value={value} onChange={(event) => setValue(event.target.value)} maxLength={PLUGIN_REPLY_LIMIT}
              aria-label="插件需求回复" placeholder={card.mode === 'plan' ? '修改方案…' : '自行补充…'}
              className="flex-1" />
            <Button type="submit" variant="outline" className="size-6 shrink-0 px-0" aria-label="发送需求回复" disabled={!value.trim()}>
              <ArrowUp className="size-3.5" aria-hidden="true" />
            </Button>
          </form>
        </div>
      ) : card.reply ? (
        <p className="border-t border-line px-3 py-2 text-badge whitespace-pre-wrap break-words text-dim">{card.reply}</p>
      ) : null}
    </>
  );
}
