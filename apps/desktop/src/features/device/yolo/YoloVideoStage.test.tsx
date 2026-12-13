import { createRef, useState, type ComponentProps } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { YoloVideoStage, type VideoMark } from './YoloVideoStage';

type Props = ComponentProps<typeof YoloVideoStage>;
const RECT = [0.1, 0.2, 0.3, 0.4] as const;
it('places annotation names outside and above the box', () => {
  setup();
  expect(screen.getByTestId('yolo-mark-label-candidate-1')).toHaveClass('bottom-full');
  expect(screen.getByTestId('yolo-mark-label-candidate-1')).not.toHaveClass('top-0');
});
it('places the label below the box when there is no space above the image edge', () => {
  setup({ marks: [{ ...MARK, rect: [0.1, 0, 0.3, 0.4] }] });
  expect(screen.getByTestId('yolo-mark-label-candidate-1')).toHaveClass('top-full');
});
it.each([100, 0])('places detection labels outside the box at y=%s', (y) => {
  setup({ preview: { dets: [{ class: '目标', conf: 0.9, bbox: [100, y, 200, y + 80] }], ms: 1 } });
  expect(screen.getByTestId('yolo-detection-label-0')).toHaveClass(y === 0 ? 'top-full' : 'bottom-full');
  expect(screen.getByTestId('yolo-detection-label-0')).not.toHaveClass('top-0');
});
const MARK: VideoMark = {
  id: 'candidate-1',
  rect: RECT,
  label: '目标',
  color: '#ff8800',
  enabled: true,
  pending: true,
};

function setup(overrides: Partial<Props> = {}, removeOnDelete = false) {
  const props: Props = {
    frameAreaRef: createRef<HTMLDivElement>(),
    boxRef: createRef<HTMLDivElement>(),
    fitBox: { left: 40, top: 30, width: 1000, height: 500 },
    displayUrl: 'frame.png',
    marks: [MARK],
    roi: null,
    preview: null,
    previewDevice: null,
    running: false,
    inputMode: 'mark',
    isEditMode: false,
    dragging: null,
    resW: 1000,
    resH: 500,
    onPointerDown: vi.fn(),
    onPointerMove: vi.fn(),
    onPointerUp: vi.fn(),
    onRetry: vi.fn(),
    onSelectMark: vi.fn(),
    onUpdateMark: vi.fn(),
    onDeleteMark: vi.fn(),
    onMarkLabelChange: vi.fn(),
    ...overrides,
  };
  function Harness() {
    const [selectedMarkId, select] = useState(props.selectedMarkId ?? null);
    const [marks, setMarks] = useState(props.marks);
    return (
      <YoloVideoStage
        {...props}
        marks={marks}
        selectedMarkId={selectedMarkId}
        onSelectMark={(id) => {
          props.onSelectMark?.(id);
          select(id);
        }}
        onUpdateMark={(id, rect) => {
          props.onUpdateMark?.(id, rect);
          setMarks((current) => current.map((mark) => (mark.id === id ? { ...mark, rect } : mark)));
        }}
        onDeleteMark={(id) => {
          props.onDeleteMark?.(id);
          if (removeOnDelete) {
            setMarks((current) => current.filter((mark) => mark.id !== id));
            select(null);
          }
        }}
        onMarkLabelChange={(id, label) => {
          props.onMarkLabelChange?.(id, label);
          setMarks((current) => current.map((mark) => (mark.id === id ? { ...mark, label } : mark)));
        }}
      />
    );
  }
  const view = render(<Harness />);
  props.boxRef.current!.getBoundingClientRect = () => ({
    x: 40,
    y: 30,
    left: 40,
    top: 30,
    right: 1040,
    bottom: 530,
    width: 1000,
    height: 500,
    toJSON: () => ({}),
  });
  return { ...view, props, mark: screen.getByTestId('yolo-mark-candidate-1') };
}

it('删除正在编辑的框后可选中另一个，只保留一组编辑角点且不套用旧拖拽', () => {
  const other = { ...MARK, id: 'other', label: '金币', rect: [0.6, 0.5, 0.1, 0.2] as const };
  const { mark, props } = setup({ tool: 'select', marks: [MARK, other] }, true);
  fireEvent.pointerDown(mark, { button: 0, pointerId: 1, clientX: 140, clientY: 130 });
  fireEvent.pointerMove(mark, { pointerId: 1, clientX: 240, clientY: 180 });
  fireEvent.keyDown(mark, { key: 'Delete' });
  expect(screen.queryByTestId('yolo-mark-candidate-1')).toBeNull();
  const remaining = screen.getByTestId('yolo-mark-other');
  fireEvent.pointerDown(remaining, { button: 0, pointerId: 2, clientX: 650, clientY: 290 });
  fireEvent.pointerUp(remaining, { pointerId: 2 });
  expect(remaining).toHaveAttribute('aria-pressed', 'true');
  expect(remaining).toHaveStyle({ left: '60%', top: '50%', width: '10%', height: '20%' });
  expect(remaining.querySelectorAll('[data-corner]')).toHaveLength(4);
  expect(remaining.className).not.toContain('outline-offset-2');
  const updates = vi.mocked(props.onUpdateMark!).mock.calls.length;
  fireEvent.pointerMove(remaining, { pointerId: 1, clientX: 900, clientY: 400 });
  expect(vi.mocked(props.onUpdateMark!).mock.calls).toHaveLength(updates);
});

it('矩形工具横竖虚线跟随鼠标，离开画面隐藏', () => {
  setup({ tool: 'draw' });
  const layer = screen.getByTestId('yolo-draw-layer');
  fireEvent.pointerMove(layer, { clientX: 290, clientY: 280 });
  expect(screen.getByTestId('yolo-crosshair-vertical')).toHaveStyle({ left: '25%' });
  expect(screen.getByTestId('yolo-crosshair-horizontal')).toHaveStyle({ top: '50%' });
  fireEvent.pointerLeave(layer.parentElement!);
  expect(screen.queryByTestId('yolo-crosshair')).not.toBeInTheDocument();
});
it('滚轮放大中间画面，缩回 1 倍时复位平移', () => {
  const { container } = setup();
  const area = screen.getByTestId('yolo-example-frame');
  const box = container.querySelector('img')!.parentElement as HTMLElement;
  fireEvent.wheel(area, { deltaY: -100, clientX: 300, clientY: 200 });
  expect(box.style.transform).toContain('scale(1.15)');
  fireEvent.wheel(area, { deltaY: 100, clientX: 300, clientY: 200 });
  expect(box.style.transform).toBe('translate(0px, 0px) scale(1)');
});

it('放大后可以拖动平移，且平移被限制在画面内', () => {
  setup({ inputMode: 'control' });
  const area = screen.getByTestId('yolo-example-frame');
  const box = area.querySelector('img')!.parentElement as HTMLElement;
  fireEvent.wheel(area, { deltaY: -100, clientX: 300, clientY: 200 });
  fireEvent.pointerDown(area, { button: 1, pointerId: 7, clientX: 300, clientY: 200 });
  fireEvent.pointerMove(area, { pointerId: 7, clientX: 100, clientY: 50 });
  fireEvent.pointerUp(area, { pointerId: 7 });
  // 平移量不会超过「放大后多出来的部分」，也不会变成正值（拖出黑边）
  const match = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(box.style.transform);
  const x = Number(match?.[1]);
  const y = Number(match?.[2]);
  expect(x).toBeLessThanOrEqual(0);
  expect(y).toBeLessThanOrEqual(0);
  expect(x).toBeGreaterThanOrEqual(1000 * (1 - 1.15));
  expect(y).toBeGreaterThanOrEqual(500 * (1 - 1.15));
});

it('选择工具不显示辅助线或浮动编辑器，Escape取消选中', () => {  setup({ tool: 'select', selectedMarkId: MARK.id });
  fireEvent.pointerMove(screen.getByTestId('yolo-draw-layer'), { clientX: 290, clientY: 280 });
  expect(screen.queryByTestId('yolo-crosshair')).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: '标注编辑器' })).toHaveClass('absolute');
  fireEvent.keyDown(screen.getByTestId(`yolo-mark-${MARK.id}`), { key: 'Escape' });
  expect(screen.queryByRole('region', { name: '标注编辑器' })).not.toBeInTheDocument();
});

function lastRect(props: Props): readonly number[] {
  return vi.mocked(props.onUpdateMark!).mock.calls.at(-1)![1];
}

describe('YoloVideoStage mark editing', () => {
  it('distinguishes reference samples from training annotations by border only, without role prefixes', () => {
    setup({
      marks: [
        MARK,
        { ...MARK, id: 'sample-1', pending: false, sample: true, label: '按钮' },
        { ...MARK, id: 'annotation-1', pending: false, sample: false, label: '按钮' },
      ],
    });
    const sample = screen.getByTestId('yolo-mark-sample-1');
    const annotation = screen.getByTestId('yolo-mark-annotation-1');
    expect(sample).toHaveClass('border-dashed');
    expect(sample).toHaveAttribute('data-kind', 'sample');
    expect(sample).toHaveTextContent('按钮');
    expect(sample).not.toHaveTextContent('样本 ·');
    expect(annotation).not.toHaveClass('border-dashed');
    expect(annotation).toHaveAttribute('data-kind', 'annotation');
    expect(annotation).toHaveTextContent('按钮');
    expect(annotation).not.toHaveTextContent('标注 ·');
    expect(screen.getByTestId('yolo-mark-candidate-1')).toHaveTextContent('候选 · 目标');
  });

  it('selects candidate IDs without starting a drawing and exposes the selected toolbar', () => {
    const { mark, props } = setup();
    const capture = vi.spyOn(mark, 'setPointerCapture');
    fireEvent.pointerDown(mark, { clientX: 240, clientY: 180, pointerId: 7, button: 0 });
    expect(props.onSelectMark).toHaveBeenCalledWith('candidate-1');
    expect(capture).toHaveBeenCalledWith(7);
    expect(mark).toHaveFocus();
    expect(mark).toHaveAttribute('aria-pressed', 'true');
    expect(mark).toHaveClass('border-dashed', 'border-2');
    expect(mark).not.toHaveClass('ring-2', 'ring-brand', 'hover:ring-brand');
    expect(mark).toHaveStyle({ color: MARK.color, borderColor: MARK.color });
    expect(mark.querySelector('[data-corner]')).toHaveClass('border-current');
    expect(mark.querySelectorAll('[data-corner]')).toHaveLength(4);
    expect(screen.getByRole('combobox', { name: '标注类别' })).toHaveValue('目标');
    fireEvent.pointerUp(mark, { pointerId: 7 });
    fireEvent.click(mark);
    expect(props.onPointerDown).not.toHaveBeenCalled();
    expect(props.onPointerMove).not.toHaveBeenCalled();
    expect(props.onPointerUp).not.toHaveBeenCalled();
  });

  it('moves in normalized image-box coordinates and clamps movement to image bounds', () => {
    const { mark, props } = setup();
    fireEvent.pointerDown(mark, { clientX: 240, clientY: 180, pointerId: 1, button: 0 });
    fireEvent.pointerMove(mark, { clientX: 340, clientY: 230, pointerId: 1 });
    const rect = lastRect(props);
    expect(rect[0]).toBeCloseTo(0.2);
    expect(rect[1]).toBeCloseTo(0.3);
    expect(rect.slice(2)).toEqual([0.3, 0.4]);
    fireEvent.pointerMove(mark, { clientX: 2040, clientY: -500, pointerId: 1 });
    expect(lastRect(props)).toEqual([0.7, 0, 0.3, 0.4]);
    fireEvent.pointerUp(mark, { pointerId: 1 });
    const count = vi.mocked(props.onUpdateMark!).mock.calls.length;
    fireEvent.pointerMove(mark, { clientX: 300, clientY: 300, pointerId: 1 });
    expect(props.onUpdateMark).toHaveBeenCalledTimes(count);
  });

  it.each([
    ['nw', 140, 130, -500, -500, [0, 0, 0.4, 0.6]],
    ['ne', 440, 130, 2000, -500, [0.1, 0, 0.9, 0.6]],
    ['sw', 140, 330, -500, 2000, [0, 0.2, 0.4, 0.8]],
    ['se', 440, 330, 2000, 2000, [0.1, 0.2, 0.9, 0.8]],
  ] as const)(
    'resizes the %s corner with its opposite corner anchored and bounded',
    (corner, x, y, endX, endY, expected) => {
      const { mark, props } = setup({ selectedMarkId: MARK.id });
      const handle = mark.querySelector(`[data-corner="${corner}"]`)!;
      fireEvent.pointerDown(handle, { clientX: x, clientY: y, pointerId: 1, button: 0 });
      fireEvent.pointerMove(handle, { clientX: endX, clientY: endY, pointerId: 1 });
      lastRect(props).forEach((value, index) => expect(value).toBeCloseTo(expected[index]!));
      fireEvent.pointerUp(handle, { pointerId: 1 });
      expect(props.onPointerDown).not.toHaveBeenCalled();
    },
  );

  it('enforces minimum dimensions without flipping a corner', () => {
    const { mark, props } = setup({ selectedMarkId: MARK.id });
    const handle = mark.querySelector('[data-corner="nw"]')!;
    fireEvent.pointerDown(handle, { clientX: 140, clientY: 130, pointerId: 1, button: 0 });
    fireEvent.pointerMove(handle, { clientX: 2000, clientY: 2000, pointerId: 1 });
    const rect = lastRect(props);
    expect(rect[0]).toBeCloseTo(0.395);
    expect(rect[1]).toBeCloseTo(0.595);
    expect(rect[2]).toBeCloseTo(0.005);
    expect(rect[3]).toBeCloseTo(0.005);
  });

  it('ignores other pointers and rolls back the current gesture on pointercancel', () => {
    const { mark, props } = setup();
    fireEvent.pointerDown(mark, { clientX: 240, clientY: 180, pointerId: 1, button: 0 });
    fireEvent.pointerMove(mark, { clientX: 500, clientY: 300, pointerId: 2 });
    expect(props.onUpdateMark).not.toHaveBeenCalled();
    fireEvent.pointerMove(mark, { clientX: 340, clientY: 230, pointerId: 1 });
    fireEvent.pointerCancel(mark, { pointerId: 1 });
    expect(lastRect(props)).toEqual(RECT);
    expect(mark.style.left).toBe('10%');
    expect(mark.style.top).toBe('20%');
  });

  it('deletes a focused selection with Delete/Backspace and deselects with Escape', () => {
    const { mark, props } = setup();
    fireEvent.click(mark);
    mark.focus();
    fireEvent.keyDown(mark, { key: 'Delete' });
    fireEvent.keyDown(mark, { key: 'Backspace' });
    expect(props.onDeleteMark).toHaveBeenCalledTimes(2);
    expect(props.onDeleteMark).toHaveBeenLastCalledWith(MARK.id);
    fireEvent.keyDown(mark, { key: 'Escape' });
    expect(props.onSelectMark).toHaveBeenLastCalledWith(null);
    expect(screen.queryByRole('combobox', { name: '标注类别' })).not.toBeInTheDocument();
  });

  it('edits category without leaking keyboard events to the canvas', () => {
    const { props } = setup({ selectedMarkId: MARK.id, classes: ['角色'] });
    const input = screen.getByRole('combobox', { name: '标注类别' });
    fireEvent.change(input, { target: { value: '角色' } });
    expect(props.onMarkLabelChange).toHaveBeenCalledWith(MARK.id, '角色');
    fireEvent.keyDown(input, { key: 'Delete' });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(props.onDeleteMark).not.toHaveBeenCalled();
    expect(props.onSelectMark).not.toHaveBeenCalled();
  });

  it.each([
    { inputMode: 'control' as const },
    { inputMode: 'roi' as const },
    { running: true },
    { marks: [{ ...MARK, enabled: false }] },
  ])('does not intercept marks or expose editing for %j', (overrides) => {
    const { mark, props } = setup({ selectedMarkId: MARK.id, ...overrides });
    expect(mark).toHaveClass('pointer-events-none');
    expect(mark).not.toHaveAttribute('tabindex');
    expect(mark.querySelector('[data-corner]')).toBeNull();
    expect(screen.queryByRole('combobox', { name: '标注类别' })).not.toBeInTheDocument();
    fireEvent.pointerDown(mark, { pointerId: 1, button: 0 });
    fireEvent.click(mark);
    expect(props.onSelectMark).not.toHaveBeenCalled();
    const draw = screen.getByTestId('yolo-draw-layer');
    fireEvent.pointerDown(draw, { pointerId: 1, button: 0 });
    fireEvent.pointerMove(draw, { pointerId: 1 });
    fireEvent.pointerUp(draw, { pointerId: 1 });
    expect(props.onPointerDown).toHaveBeenCalledTimes(1);
    expect(props.onPointerMove).toHaveBeenCalledTimes(1);
    expect(props.onPointerUp).toHaveBeenCalledTimes(1);
  });
});
