import { useState } from 'react';
import { Check, MousePointerClick, Send } from 'lucide-react';
import type { AiActionPart } from './aiTypes';
import './ai-panel.css';

export function AiActionCard({
  part,
  onRespond,
}: {
  part: AiActionPart;
  onRespond: (response: string) => void;
}) {
  const [custom, setCustom] = useState('');
  const answered = part.answer !== undefined;
  const submitCustom = (): void => {
    const response = custom.trim();
    if (!response) return;
    onRespond(response);
    setCustom('');
  };
  const respondWithOption = (option: string): void => {
    const notes = custom.trim();
    onRespond(notes ? `${option}；补充：${notes}` : option);
    setCustom('');
  };

  return (
    <div className={`ai-action ${answered ? 'is-answered' : part.expired ? 'is-expired' : ''}`}>
      <div className="ai-action-head">
        <MousePointerClick size={14} />
        <span>需要你操作</span>
      </div>
      <div className="ai-action-prompt">{part.prompt}</div>
      {answered ? (
        <div className="ai-action-answer">
          <Check size={13} />
          <span>已回复：{part.answer}</span>
        </div>
      ) : part.expired ? (
        <div className="ai-action-expired">已停止</div>
      ) : (
        <>
          <div className="ai-action-options">
            {part.options.map((option) => (
              <button key={option} type="button" onClick={() => respondWithOption(option)}>
                {option}
              </button>
            ))}
          </div>
          <div className="ai-action-reply">
            <input
              value={custom}
              onChange={(event) => setCustom(event.target.value)}
              placeholder="输入回复"
              autoFocus
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  submitCustom();
                }
              }}
            />
            <button
              type="button"
              disabled={!custom.trim()}
              aria-label="发送回复"
              className={custom.trim() ? 'is-ready' : undefined}
              onClick={submitCustom}
            >
              <Send size={12} />
              发送
            </button>
          </div>
        </>
      )}
    </div>
  );
}
