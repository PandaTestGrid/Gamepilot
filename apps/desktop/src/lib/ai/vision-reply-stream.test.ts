import { expect, it } from 'vitest';
import { previewVisionReply } from './vision-reply-stream';

it('previews only top-level reply, never boxes or embedded keys', () => {
  expect(previewVisionReply('{"reply":"正在标注')).toBe('正在标注');
  expect(previewVisionReply('{"detections":[{"reply":"假的"}],"reply":"完成"}')).toBe('完成');
  expect(previewVisionReply('{"detections":[{"class":"reply"}]}')).toBe('');
});
it('handles split escapes and unicode without flashing broken characters', () => {
  expect(previewVisionReply('{"reply":"a\\n\\u4e2d\\u')).toBe('a\n中');
  expect(previewVisionReply('{"reply":"a\\"b\\\\c"}')).toBe('a"b\\c');
  expect(previewVisionReply('{"reply":"\\uD83D')).toBe('');
  expect(previewVisionReply('{"reply":"\\uD83D\\uDE00')).toBe('😀');
});
