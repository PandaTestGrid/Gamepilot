import { render, screen } from '@testing-library/react';
import { ChatMarkdown } from './ChatMarkdown';

it('渲染 GFM 表格', () => {
  render(
    <ChatMarkdown
      text={'| 步骤 | 类型 |\n| --- | --- |\n| click | 点击 |'}
    />,
  );
  expect(screen.getByRole('table')).toBeInTheDocument();
  expect(screen.getByRole('columnheader', { name: '步骤' })).toBeInTheDocument();
  expect(screen.getByRole('cell', { name: '点击' })).toBeInTheDocument();
});

it('渲染代码块、行内代码和粗体', () => {
  render(<ChatMarkdown text={'**找到敌人** 和 `click`\n\n```ts\nconst a = 1;\n```'} />);
  expect(screen.getByText('找到敌人').tagName).toBe('STRONG');
  expect(screen.getByText('click').tagName).toBe('CODE');
  expect(screen.getByText('const a = 1;').tagName).toBe('CODE');
});

it('不渲染原始 HTML 且忽略空白输入', () => {
  const { container } = render(<ChatMarkdown text={'<script>alert(1)</script>'} />);
  expect(container.querySelector('script')).toBeNull();
  const { container: empty } = render(<ChatMarkdown text={'  '} />);
  expect(empty).toBeEmptyDOMElement();
});

it('方案卡渲染标题与列表，但不加载模型给出的远程图片或链接', () => {
  render(<ChatMarkdown context="plan" text={'**画面快照**\n\n- 查分辨率\n- [帮助](https://example.invalid)\n- ![预览](https://example.invalid/image.png)'} />);
  expect(screen.getByText('画面快照').tagName).toBe('STRONG');
  expect(screen.getAllByRole('listitem')).toHaveLength(3);
  expect(screen.getByText('帮助')).toBeInTheDocument();
  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.queryByRole('img')).toBeNull();
});
