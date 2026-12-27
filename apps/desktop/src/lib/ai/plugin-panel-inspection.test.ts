import { describe, expect, it } from 'vitest';

import type { ExtensionUiNode } from '@/lib/rpc/extensions';
import { checkPanel, panelButtons, panelLooksChanged } from './plugin-panel-inspection';

const nested: ExtensionUiNode = {
  type: 'stack', children: [
    { type: 'section', title: '样本', children: [
      { type: 'list', items: [{ text: '设备', detail: '已连接', action: 'pick', values: { id: 1 } }] },
      { type: 'text', text: '当前计数：3' },
    ] },
    { type: 'row', children: [
      { type: 'button', label: '增加一', action: 'inc', values: { by: 1 } },
      { type: 'button', label: '删除', action: 'remove', disabled: true },
    ] },
  ],
};

describe('声明式面板测试检查', () => {
  it('只收集声明的按钮，不把列表或表单动作当成按钮', () => {
    expect(panelButtons(nested).map((button) => button.label)).toEqual(['增加一', '删除']);
  });

  it('断言只检查可见文本、分区标题和列表，不匹配按钮文字', () => {
    expect(checkPanel(nested, '当前计数：3', false)).toEqual({ passed: true, text: true, imageNode: undefined });
    expect(checkPanel(nested, '样本', false)?.passed).toBe(true);
    expect(checkPanel(nested, '已连接', false)?.passed).toBe(true);
    expect(checkPanel(nested, '增加一', false)?.passed).toBe(false);
    expect(checkPanel(nested, '', false)).toBeUndefined();
  });

  it('图片断言只判断存在非空图片节点，多个断言需全部满足', () => {
    const withImage: ExtensionUiNode = { type: 'row', children: [nested, { type: 'image', src: 'data:image/png;base64,AA==' }] };
    expect(checkPanel(withImage, '当前计数：3', true)).toEqual({ passed: true, text: true, imageNode: true });
    expect(checkPanel(withImage, '缺少文字', true)).toEqual({ passed: false, text: false, imageNode: true });
    expect(checkPanel(nested, '', true)?.passed).toBe(false);
  });

  it('只看真实界面变化，忽略 action/values 等不可见数据', () => {
    const same: ExtensionUiNode = {
      type: 'stack', children: [
        { type: 'section', title: '样本', children: [
          { type: 'list', items: [{ text: '设备', detail: '已连接', action: 'other', values: { id: 2 } }] },
          { type: 'text', text: '当前计数：3' },
        ] },
        { type: 'row', children: [
          { type: 'button', label: '增加一', action: 'different', values: { by: 9 } },
          { type: 'button', label: '删除', action: 'remove', disabled: true },
        ] },
      ],
    };
    expect(panelLooksChanged(nested, same)).toBe(false);
    const enabled: ExtensionUiNode = { type: 'button', label: '增加一', action: 'inc' };
    expect(panelLooksChanged(enabled, { ...enabled, disabled: true })).toBe(true);
    expect(panelLooksChanged(enabled, { ...enabled, variant: 'primary' })).toBe(true);
    expect(panelLooksChanged(nested, { type: 'text', text: '当前计数：4' })).toBe(true);
  });
});
