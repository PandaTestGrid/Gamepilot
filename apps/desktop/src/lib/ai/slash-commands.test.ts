import { describe, expect, it } from 'vitest';

import { filterSlashCommands, matchSlashToken, removeSlashToken } from '@/lib/ai/slash-commands';

describe('斜杠指令解析', () => {
  it('识别开头或空格后的斜杠 token', () => {
    expect(matchSlashToken('/')).toEqual({ query: '', start: 0, end: 1 });
    expect(matchSlashToken('帮我做一个 /pl')).toEqual({ query: 'pl', start: 6, end: 9 });
    expect(matchSlashToken('http://example.com')).toBeNull();
    expect(matchSlashToken('/插件 后面有文字')).toBeNull();
  });

  it('移除 token 时保留前面的文字和分隔空格', () => {
    expect(removeSlashToken('/', { query: '', start: 0, end: 1 })).toBe('');
    expect(removeSlashToken('帮我做一个 /', { query: '', start: 6, end: 7 })).toBe('帮我做一个 ');
    expect(removeSlashToken('帮我做一个 /pl', { query: 'pl', start: 6, end: 9 })).toBe('帮我做一个 ');
  });

  it('按触发词、标题和说明过滤指令', () => {
    const items = [
      { id: 'a', trigger: '插件', triggers: ['plugin'], title: '插件', description: '创建工具' },
      { id: 'b', trigger: 'screenshot', triggers: ['截图'], title: '截图', description: '附加画面' },
    ];
    expect(filterSlashCommands(items, 'plu').map((item) => item.id)).toEqual(['a']);
    expect(filterSlashCommands(items, '画面').map((item) => item.id)).toEqual(['b']);
    expect(filterSlashCommands(items, '').map((item) => item.id)).toEqual(['a', 'b']);
  });
});
