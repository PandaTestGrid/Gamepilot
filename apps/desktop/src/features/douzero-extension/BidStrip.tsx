import { useMemo, type ReactNode } from 'react';
import { scoreHand } from './bid-score';
import type { useAssistant } from './use-assistant';

const OPENING_HAND = 17;

/** 叫牌建议：发牌后（还没有牌局、手牌 17 张）按手牌打分给出叫几分。 */
export function BidStrip({ assistant }: { assistant: ReturnType<typeof useAssistant> }): ReactNode {
  const hand = assistant.latest.hand;
  const key = hand?.slice().sort((a, b) => a - b).join(',') ?? '';
  const result = useMemo(() => (key ? scoreHand(key.split(',').map(Number)) : null), [key]);
  if (assistant.game || !result || hand?.length !== OPENING_HAND) return null;
  return (
    <section className="model-strip" aria-label="叫牌建议">
      <header className="model-strip-head">
        <h3>叫牌建议</h3>
      </header>
      <div className="model-strip-body">
        <div className="model-cell">
          <strong className="bid-level" data-bid={result.bid}>
            {result.bid ? `叫 ${result.bid} 分` : '不叫'}
          </strong>
          <span className="model-score" aria-label="手牌评分">
            {result.score.toFixed(1)}
          </span>
        </div>
      </div>
    </section>
  );
}
