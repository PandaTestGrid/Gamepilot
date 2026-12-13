import type { ReactNode } from 'react';
import { Cards } from './Cards';
import type { useAssistant } from './use-assistant';

/** 推荐出牌：建议出牌、候选及评分（评分不是胜率，只读）。 */
export function ModelStrip({ assistant }: { assistant: ReturnType<typeof useAssistant> }): ReactNode {
  const advice = assistant.advice;
  return (
    <section className="model-strip" aria-label="模型输出">
      <header className="model-strip-head">
        <h3>推荐出牌</h3>
      </header>
      {advice ? (
        <div className="model-strip-body">
          <div className="model-cell" aria-label="建议出牌">
            <Cards values={advice.action} empty="不出" />
            <span className="model-score">{advice.value.toFixed(4)}</span>
          </div>
          {advice.candidates?.length ? (
            <div className="model-cell model-candidates" aria-label="候选评分">
              {advice.candidates.slice(0, 4).map((candidate, index) => (
                <div key={index} className="model-candidate">
                  <Cards values={candidate.action} empty="不出" />
                  <span className="model-score">{candidate.value.toFixed(4)}</span>
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <span className="dim model-empty">{assistant.adviceBusy ? '分析中…' : '等待牌局'}</span>
      )}
    </section>
  );
}
