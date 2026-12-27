/** 确认弹窗宿主：显示 confirm.store 当前请求，倒计时结束自动拒绝。 */
import { type ReactNode, useEffect, useState } from 'react';

import { type ConfirmPrompt, useConfirmStore } from '@/stores/confirm.store';

function ConfirmDialog({
  prompt,
  answer,
}: {
  readonly prompt: ConfirmPrompt;
  readonly answer: (ok: boolean) => void;
}): ReactNode {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [prompt]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        answer(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [answer, prompt]);

  const remaining = Math.max(0, Math.ceil((prompt.deadline - now) / 1000));
  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-label={prompt.title}
        data-testid="confirm-dialog"
        className="w-full max-w-sm rounded-sm border border-line bg-panel p-3 shadow-xl"
      >
        <h2 className="text-badge font-medium text-fg">{prompt.title}</h2>
        <p className="mt-1.5 whitespace-pre-wrap text-badge leading-relaxed text-dim">
          {prompt.message}
        </p>
        <p className="mt-2 text-[10px] text-faint">{remaining} 秒后自动取消</p>
        <div className="mt-3 flex justify-end gap-1.5">
          <button
            type="button"
            onClick={() => answer(false)}
            className="rounded-sm border border-line px-2 py-1 text-badge text-dim hover:text-fg"
          >
            {prompt.cancelLabel}
          </button>
          <button
            type="button"
            onClick={() => answer(true)}
            className="rounded-sm border border-brand/60 bg-brand/15 px-2 py-1 text-badge text-fg hover:bg-brand/25"
          >
            {prompt.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ConfirmHost(): ReactNode {
  const prompt = useConfirmStore((state) => state.prompt);
  const answer = useConfirmStore((state) => state.answer);
  if (!prompt) {
    return null;
  }
  return <ConfirmDialog key={prompt.id} prompt={prompt} answer={answer} />;
}
