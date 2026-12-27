import { describe, expect, it } from 'vitest';

import { cleanTranscript, isHallucination } from '@/lib/voice/transcript';

describe('语音识别结果清洗', () => {
  it('过滤静音上常见的字幕鸣谢幻觉', () => {
    for (const text of [
      '(字幕:貝爾)',
      '（字幕：贝尔）',
      '(字幕製作:貝爾)',
      '字幕製作：貝爾',
      '字幕制作：贝尔',
      '字幕由 Amara.org 社区提供',
      '本字幕由 xx 字幕组制作',
      '请不吝点赞 订阅 转发 打赏支持明镜与点点栏目',
      '請不吝點贊訂閱轉發打賞支持明鏡與點點欄目',
      'Thanks for watching!',
      '字幕：测试',
      '。',
      '...',
      '我看你不太好看你不太好看你不太好看你不太好看你不太好看你不太好看你不太好看你不太好看你不太好看你不太好看',
    ]) {
      expect(isHallucination(text)).toBe(true);
      expect(cleanTranscript(text)).toBe('');
    }
  });

  it('多行里只去掉鸣谢行，保留实际内容', () => {
    expect(cleanTranscript('(字幕製作:貝爾)\n打开设置')).toBe('打开设置');
    expect(cleanTranscript('(字幕製作:貝爾)\n\n打开设置\n谢谢观看')).toBe('打开设置');
  });

  it('正常语音保留', () => {
    expect(cleanTranscript(' 打开设置 ')).toBe('打开设置');
    expect(cleanTranscript('帮我看看字幕对不对')).toBe('帮我看看字幕对不对');
    expect(cleanTranscript('字幕怎么关')).toBe('字幕怎么关');
    expect(cleanTranscript('这个字幕制作很难')).toBe('这个字幕制作很难');
    expect(cleanTranscript('')).toBe('');
  });
});
