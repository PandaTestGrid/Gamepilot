import { describe, expect, it } from 'vitest';

import {
  appendAssistantCaption,
  finalizeCaptionRole,
  newTranscriptEntry,
  upsertUserCaption,
} from './live-transcript';

describe('双工字幕时间线', () => {
  it('AI 流式片段累积到同一轮，轮结束后新回复另起一行', () => {
    let entries = appendAssistantCaption([], '你好，');
    entries = appendAssistantCaption(entries, '有什么可以帮你？');
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ role: 'assistant', text: '你好，有什么可以帮你？', final: false });
    entries = finalizeCaptionRole(entries, 'assistant');
    entries = appendAssistantCaption(entries, '下一句');
    expect(entries.map((entry) => entry.text)).toEqual(['你好，有什么可以帮你？', '下一句']);
  });

  it('用户临时识别原地替换为最终文本，空结果移除占位', () => {
    let entries = upsertUserCaption([], { id: 'voice-1', text: '', final: false });
    expect(entries).toEqual([{ id: 'voice-1', role: 'user', text: '', final: false }]);
    entries = upsertUserCaption(entries, { id: 'voice-1', text: '打开背', final: false });
    entries = upsertUserCaption(entries, { id: 'voice-1', text: '打开背包。', final: true });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ text: '打开背包。', final: true });
    expect(upsertUserCaption(entries, { id: 'voice-2', text: '', final: true })).toEqual(entries);
    entries = upsertUserCaption(entries, { id: 'voice-1', text: '', final: true });
    expect(entries).toEqual([]);
  });

  it('用户文字与双工语音进入同一条时间线', () => {
    const typed = { ...newTranscriptEntry('user', '改为打开背包'), final: true };
    const entries = upsertUserCaption([typed], { id: 'voice-1', text: '打开背', final: true });
    expect(entries.map((entry) => entry.role)).toEqual(['user', 'user']);
    expect(entries.map((entry) => entry.text)).toEqual(['改为打开背包', '打开背']);
  });
});
