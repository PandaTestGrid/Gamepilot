/**
 * 模块栏 → 画布 的指针拖放：过阈值才开始拖、松手把预设与屏幕坐标交给画布、
 * 拖拽后的那次 click 不重复追加积木。
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { JevBlockDragProvider, useJevBlockDrag } from '@/features/jev/JevBlockDrag';
import type { JevBlockPreset } from '@/lib/jev/jev-compile';

const drops: Array<[JevBlockPreset, number, number]> = [];

function PaletteItem({ onAdd }: { readonly onAdd: () => void }) {
  const { beginBlockPointerDrag, consumeDragClick } = useJevBlockDrag();
  return (
    <button
      type="button"
      data-testid="drag-item"
      onPointerDown={(event) => beginBlockPointerDrag('tap', '点击', event)}
      onClick={() => {
        if (consumeDragClick()) {
          return;
        }
        onAdd();
      }}
    >
      点击
    </button>
  );
}

function DropCanvas() {
  const { registerBlockDropHandler } = useJevBlockDrag();
  useEffect(() => {
    registerBlockDropHandler((preset, x, y) => drops.push([preset, x, y]));
  }, [registerBlockDropHandler]);
  return <div data-testid="drop-canvas" />;
}

beforeEach(() => {
  drops.length = 0;
});

function renderHarness(onAdd = vi.fn()): ReturnType<typeof render> {
  return render(
    <JevBlockDragProvider>
      <PaletteItem onAdd={onAdd} />
      <DropCanvas />
    </JevBlockDragProvider>,
  );
}

describe('Jev 模块栏指针拖放', () => {
  it('拖过阈值才出现 ghost，松手把预设和屏幕坐标交给画布', () => {
    renderHarness();
    const item = screen.getByTestId('drag-item');

    fireEvent.pointerDown(item, { button: 0, pointerId: 2, clientX: 10, clientY: 10 });
    expect(screen.queryByTestId('jev-block-drag-ghost')).toBeNull();

    fireEvent.pointerMove(item, { pointerId: 2, clientX: 40, clientY: 40, buttons: 1 });
    expect(screen.getByTestId('jev-block-drag-ghost')).toHaveTextContent('点击');

    fireEvent.pointerUp(item, { pointerId: 2, clientX: 50, clientY: 50 });
    expect(drops).toEqual([['tap', 50, 50]]);
    expect(screen.queryByTestId('jev-block-drag-ghost')).toBeNull();
  });

  it('没拖过阈值：单击照常添加，不触发落点', () => {
    const onAdd = vi.fn();
    renderHarness(onAdd);
    const item = screen.getByTestId('drag-item');

    fireEvent.pointerDown(item, { button: 0, pointerId: 3, clientX: 10, clientY: 10 });
    fireEvent.pointerUp(item, { pointerId: 3, clientX: 12, clientY: 12 });
    fireEvent.click(item);

    expect(drops).toEqual([]);
    expect(onAdd).toHaveBeenCalledTimes(1);
  });

  it('拖拽结束后的 click 被吞掉，不会重复追加积木', () => {
    const onAdd = vi.fn();
    renderHarness(onAdd);
    const item = screen.getByTestId('drag-item');

    fireEvent.pointerDown(item, { button: 0, pointerId: 4, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(item, { pointerId: 4, clientX: 60, clientY: 60, buttons: 1 });
    fireEvent.pointerUp(item, { pointerId: 4, clientX: 60, clientY: 60 });
    fireEvent.click(item);

    expect(drops).toHaveLength(1);
    expect(onAdd).not.toHaveBeenCalled();
  });
});
