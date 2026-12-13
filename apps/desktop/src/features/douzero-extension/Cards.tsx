import type { ReactNode } from 'react';
import { rankName } from './sdk';

export function Cards({ values, empty = '未确认' }: { values?: number[]; empty?: string }): ReactNode {
  if (!values?.length) {
    return empty ? (
      <div className="cards">
        <span className="cards-empty">
          <span className="cards-empty-mark" aria-hidden>
            ∅
          </span>
          {empty}
        </span>
      </div>
    ) : null;
  }
  return (
    <div className="cards">
      {values.map((rank, index) => (
        <span key={`${rank}/${index}`} className={`card${rank >= 20 ? ' joker' : ''}`}>
          {rankName(rank)}
        </span>
      ))}
    </div>
  );
}
