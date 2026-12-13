import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { AnnotationFloatingEditor } from './AnnotationFloatingEditor';
import type { VideoMark } from '../yolo/YoloVideoStage';
const data: VideoMark = { id: 'd', label: '数据敌人', rect: [0, 0, 0.2, 0.2], enabled: true, color: '#fff', sample: false };
const sample: VideoMark = { ...data, id: 's', label: '参考敌人', sample: true };

beforeEach(() => {
  // 位置会写进 localStorage：每个用例从默认（右下角）开始
  window.localStorage.clear();
});

/** 给面板和它的父区域一个固定尺寸（jsdom 默认全是 0，量不出可移动范围）。 */
function mockLayout(): () => void {
  // eslint-disable-next-line @typescript-eslint/unbound-method -- 只为原样还原原型方法
  const original = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const rect =
      this.tagName === 'SECTION'
        ? { left: 8, top: 8, width: 192, height: 120 }
        : { left: 0, top: 0, width: 500, height: 300 };
    return {
      ...rect,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      x: rect.left,
      y: rect.top,
      toJSON: () => ({}),
    };
  };
  return () => {
    HTMLElement.prototype.getBoundingClientRect = original;
  };
}

it('下方是去重类别列表，点击只给当前框设置类别', () => {
  const onRename = vi.fn(); const onSelect = vi.fn();
  render(<AnnotationFloatingEditor selected={data} marks={[data, { ...data, id: 'd2' }, { ...data, id: 'dog', label: '狗' }]}
    classes={['狗', '猫']} onRename={onRename} onSelect={onSelect} />);
  const list = screen.getByRole('listbox', { name: '可选类别' });
  expect(within(list).getAllByRole('option')).toHaveLength(3);
  expect(within(list).queryByText('标注')).not.toBeInTheDocument();
  fireEvent.click(within(list).getByRole('option', { name: '狗' }));
  expect(onRename).toHaveBeenCalledWith('d', '狗');
  expect(onSelect).not.toHaveBeenCalled();
});
it('样本与数据各自编辑列表，不混排', () => {
  const props = { marks: [data, sample], onSelect: vi.fn(), onDelete: vi.fn() };
  const { rerender } = render(<AnnotationFloatingEditor {...props} selected={data} />);
  expect(within(screen.getByRole('listbox')).queryByText('参考敌人')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: '删除标注' })).toBeVisible();
  rerender(<AnnotationFloatingEditor {...props} selected={sample} />);
  expect(screen.getByRole('region', { name: '样本编辑器' })).toBeVisible();
  expect(within(screen.getByRole('listbox')).queryByText('数据敌人')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: '删除样本' }));
  expect(props.onDelete).toHaveBeenCalledWith('s');
});
it('允许删掉最后一个字后重输，空白不保存，结束编辑恢复有效名称', () => {
  const onRename = vi.fn();
  const selected = { ...sample, label: '目' };
  const props = { selected, marks: [selected], onRename };
  const { rerender } = render(<AnnotationFloatingEditor {...props} />);
  const input = screen.getByRole('textbox', { name: '标注类别' });
  fireEvent.change(input, { target: { value: '' } });
  expect(input).toHaveValue('');
  expect(onRename).not.toHaveBeenCalled();
  rerender(<AnnotationFloatingEditor {...props} selected={{ ...selected }} />);
  expect(input).toHaveValue('');
  fireEvent.change(input, { target: { value: '新名称' } });
  expect(input).toHaveValue('新名称');
  expect(onRename).toHaveBeenLastCalledWith('s', '新名称');
  rerender(<AnnotationFloatingEditor {...props} selected={{ ...selected, label: '新名称' }} />);
  fireEvent.change(input, { target: { value: '   ' } });
  fireEvent.blur(input);
  expect(input).toHaveValue('新名称');
  expect(onRename).toHaveBeenCalledTimes(1);
});
it('切换框时不把上一个输入草稿带给另一个框', () => {
  const props = { marks: [data, sample], onRename: vi.fn() };
  const { rerender } = render(<AnnotationFloatingEditor {...props} selected={data} />);
  expect(screen.getByRole('combobox', { name: '标注类别' })).toHaveValue('数据敌人');
  rerender(<AnnotationFloatingEditor {...props} selected={sample} />);
  expect(screen.getByRole('textbox', { name: '标注类别' })).toHaveValue('参考敌人');
});

it('标注从已有类别选择，不通过数据集命名或自由输入改类别', () => {
  const onRename = vi.fn();
  render(<AnnotationFloatingEditor selected={data} marks={[data]} classes={['按钮', '怪物', '按钮']} onRename={onRename} />);
  const select = screen.getByRole('combobox', { name: '标注类别' });
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  fireEvent.change(select, { target: { value: '按钮' } });
  expect(onRename).toHaveBeenCalledWith('d', '按钮');
  expect(within(select).getAllByRole('option', { name: '按钮' })).toHaveLength(1);
});

it('拖动标题栏移动编辑器，位置不超出父区域', () => {
  render(<AnnotationFloatingEditor selected={data} marks={[data]} />);
  const panel = screen.getByRole('region', { name: '标注编辑器' });
  panel.getBoundingClientRect = () => ({ left: 8, top: 8, width: 192, height: 120 }) as DOMRect;
  panel.parentElement!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 500, height: 300 }) as DOMRect;
  const header = screen.getByLabelText('移动标注编辑器');
  header.setPointerCapture = vi.fn();
  header.hasPointerCapture = vi.fn().mockReturnValue(false);
  fireEvent.pointerDown(header, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
  fireEvent.pointerMove(header, { pointerId: 1, clientX: 1000, clientY: 1000 });
  // 500-192-16=292、300-120-16=164，再加 8px 内边距
  expect(panel).toHaveStyle({ left: '300px', top: '172px' });
  fireEvent.pointerUp(header, { pointerId: 1 });
});

it('默认停在画面右下角', () => {
  const restore = mockLayout();
  try {
    render(<div><AnnotationFloatingEditor selected={data} marks={[data]} /></div>);
    expect(screen.getByRole('region', { name: '标注编辑器' })).toHaveStyle({ left: '300px', top: '172px' });
  } finally {
    restore();
  }
});

it('拖动后的位置会记住：切换数据、重新挂载仍停在同一处', () => {
  const restore = mockLayout();
  try {
    const first = render(<div><AnnotationFloatingEditor selected={data} marks={[data]} /></div>);
    const panel = screen.getByRole('region', { name: '标注编辑器' });
    const header = screen.getByLabelText('移动标注编辑器');
    header.setPointerCapture = vi.fn();
    header.hasPointerCapture = vi.fn().mockReturnValue(false);
    fireEvent.pointerDown(header, { button: 0, pointerId: 1, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(header, { pointerId: 1, clientX: -1000, clientY: -1000 });
    fireEvent.pointerUp(header, { pointerId: 1 });
    expect(panel).toHaveStyle({ left: '8px', top: '8px' });
    expect(JSON.parse(window.localStorage.getItem('gamepilot.yolo-editor-position.v1')!)).toEqual({ x: 0, y: 0 });

    // 换成另一份数据（重新挂载）后仍停在左上角
    first.unmount();
    render(<div><AnnotationFloatingEditor selected={sample} marks={[sample]} /></div>);
    expect(screen.getByRole('region', { name: '样本编辑器' })).toHaveStyle({ left: '8px', top: '8px' });
  } finally {
    restore();
  }
});
