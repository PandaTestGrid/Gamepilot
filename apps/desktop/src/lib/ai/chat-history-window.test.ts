import { describe, expect, it } from 'vitest';

import { recentChatHistory } from '@/lib/ai/chat-history-window';

describe('AI 历史上下文窗口', () => {
  it('只带最近消息，工具结果和错误不进入新任务历史', () => {
    const history = recentChatHistory(
      [
        { role: 'user', text: '旧问题', error: null },
        { role: 'assistant', text: '旧回答', error: null },
        { role: 'tool', text: '工具结果', error: null },
        { role: 'assistant', text: '错误回答', error: '失败' },
        { role: 'user', text: '新问题', error: null },
      ],
      { maxMessages: 2, maxChars: 100 },
    );
    expect(history).toEqual([
      { role: 'assistant', content: '旧回答' },
      { role: 'user', content: '新问题' },
    ]);
  });

  it('达到字符预算后停止向前扩张，但始终保留最新一条', () => {
    const history = recentChatHistory(
      [
        { role: 'user', text: 'a'.repeat(50), error: null },
        { role: 'assistant', text: 'b'.repeat(50), error: null },
        { role: 'user', text: 'c'.repeat(80), error: null },
      ],
      { maxMessages: 24, maxChars: 100 },
    );
    expect(history).toEqual([{ role: 'user', content: 'c'.repeat(80) }]);
  });
});
