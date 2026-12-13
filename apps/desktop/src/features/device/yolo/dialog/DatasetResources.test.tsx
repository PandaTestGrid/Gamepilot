import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DatasetResources } from './DatasetResources';
import type { YoloDialogModel } from './use-yolo-dialog';
import type { ExampleMark } from './types';

/** 只数「图片 N」这些按钮：每张图上还有删除按钮，不能直接数全部 button。 */
const imageButtons = (): HTMLElement[] => screen.getAllByRole('button', { name: /^图片 \d+$/ });

it('keeps six annotated recording frames even when their image bytes are identical', () => {
  const selectAnnotation = vi.fn();
  const marks = Array.from({ length: 6 }, (_, frameIndex) => ({
    id: `f${frameIndex}`,
    sample: false,
    recordingId: 'take',
    frameIndex,
    image: 'same-image',
    label: '狗',
    rect: [0.1, 0.2, 0.3, 0.4],
    width: 100,
    height: 200,
    enabled: true,
  }));
  const dialog = {
    marks: [...marks, { ...marks[0], id: 'second-box' }],
    takes: [],
    snapshot: { url: 'same-image', recordingId: 'take', frameIndex: 4 },
    selectAnnotation,
  } as unknown as YoloDialogModel;
  render(<DatasetResources dialog={dialog} />);
  expect(screen.getAllByRole('button', { name: /^帧 \d+$/ })).toHaveLength(6);
  expect(screen.getByRole('button', { name: '帧 5' })).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getByRole('button', { name: '帧 1' })).toHaveAttribute('aria-pressed', 'false');
  fireEvent.click(screen.getByRole('button', { name: '帧 6' }));
  expect(selectAnnotation).toHaveBeenCalledWith('f5');
});

it('groups annotations by image in left resources and switches selected image', () => {
  const selectAnnotation = vi.fn();
  const dialog = {
    marks: [
      {
        id: 'a',
        sample: false,
        image: 'one',
        label: '目标',
        rect: [0.1, 0.2, 0.3, 0.4],
        width: 100,
        height: 50,
        enabled: true,
      },
      { id: 'b', sample: false, image: 'one', label: '按钮' },
      { id: 'c', sample: false, image: 'two', label: '目标' },
      { id: 's', sample: true, image: 'reference' },
    ],
    takes: [],
    snapshot: { url: 'one' },
    selectAnnotation,
  } as unknown as YoloDialogModel;
  render(<DatasetResources dialog={dialog} />);
  expect(screen.getByRole('complementary', { name: '资源库' })).toBeInTheDocument();
  expect(imageButtons()).toHaveLength(2);
  // 列表只显示名字 + 框数，不再重复画缩略图和框（图在中间预览区看）
  expect(screen.queryByTestId('resource-box-a')).not.toBeInTheDocument();
  expect(screen.getByTestId('dataset-resource-0')).toHaveTextContent('图片 1');
  expect(screen.getByTestId('dataset-resource-0')).toHaveTextContent('2');
  expect(screen.getByRole('button', { name: '图片 1' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: '图片 2' }));
  expect(selectAnnotation).toHaveBeenCalledWith('c');
  expect(screen.queryByRole('button', { name: /导入/ })).not.toBeInTheDocument();
});

const mark = (
  id: string,
  imageSourceId: string,
  rect: readonly [number, number, number, number],
): ExampleMark => ({
  id,
  label: 'icon',
  rect: [...rect],
  enabled: true,
  color: '#4ade80',
  image: `data:image/png;base64,${imageSourceId}`,
  imageSourceId,
  width: 100,
  height: 100,
  sample: false,
});

function deletable(marks: ExampleMark[], setMarks = vi.fn(), selectAnnotation = vi.fn()): YoloDialogModel {
  return {
    marks,
    setMarks,
    selectAnnotation,
    snapshot: null,
    takes: [],
    activeTakeId: null,
    recording: false,
    running: false,
    playing: false,
    assistBusy: false,
    projectBusy: false,
    selectTake: vi.fn(),
  } as unknown as YoloDialogModel;
}

it('toggles the same resources between names and image previews without duplicating entries', () => {
  const selectAnnotation = vi.fn();
  render(<DatasetResources dialog={deletable([
    mark('a', 'img-1', [0, 0, 1, 1]), mark('b', 'img-1', [0, 0, 0.5, 0.5]),
    mark('c', 'img-2', [0, 0, 1, 1]),
  ], vi.fn(), selectAnnotation)} />);
  const toggle = screen.getByRole('button', { name: '图片预览' });
  expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(screen.queryAllByRole('img')).toHaveLength(0);
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(screen.getAllByRole('img')).toHaveLength(2);
  expect(imageButtons()).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: '图片 2' }));
  expect(selectAnnotation).toHaveBeenCalledWith('c');
  fireEvent.click(toggle);
  expect(screen.queryAllByRole('img')).toHaveLength(0);
  expect(imageButtons()).toHaveLength(2);
});

describe('删除图片', () => {
  it('要点两下：先确认，确认后只删这张图的框', () => {
    const setMarks = vi.fn();
    render(
      <DatasetResources
        dialog={deletable(
          [
            mark('a', 'img-1', [0, 0, 0.2, 0.2]),
            mark('b', 'img-1', [0.3, 0.3, 0.2, 0.2]),
            mark('c', 'img-2', [0, 0, 0.2, 0.2]),
          ],
          setMarks,
        )}
      />,
    );
    fireEvent.click(screen.getByTestId('dataset-resource-delete-0'));
    expect(setMarks).not.toHaveBeenCalled();
    expect(screen.getByText('删 2 个框？')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('dataset-resource-confirm'));
    expect(setMarks).toHaveBeenCalledWith([expect.objectContaining({ id: 'c' })]);
  });

  it('取消确认不会删任何标注', () => {
    const setMarks = vi.fn();
    render(<DatasetResources dialog={deletable([mark('a', 'img-1', [0, 0, 0.2, 0.2])], setMarks)} />);
    fireEvent.click(screen.getByTestId('dataset-resource-delete-0'));
    fireEvent.click(screen.getByLabelText('取消删除'));
    expect(setMarks).not.toHaveBeenCalled();
    expect(screen.getByTestId('dataset-resource-delete-0')).toBeInTheDocument();
  });

  it('删掉当前正在看的图后，自动切到还剩的一张', () => {
    const setMarks = vi.fn();
    const selectAnnotation = vi.fn();
    const dialog = deletable(
      [mark('a', 'img-1', [0, 0, 0.2, 0.2]), mark('c', 'img-2', [0, 0, 0.2, 0.2])],
      setMarks,
      selectAnnotation,
    );
    (dialog as unknown as { snapshot: unknown }).snapshot = {
      url: 'data:image/png;base64,img-1',
      width: 100,
      height: 100,
    };
    render(<DatasetResources dialog={dialog} />);
    fireEvent.click(screen.getByTestId('dataset-resource-delete-0'));
    fireEvent.click(screen.getByTestId('dataset-resource-confirm'));
    expect(setMarks).toHaveBeenCalledWith([expect.objectContaining({ id: 'c' })]);
    expect(selectAnnotation).toHaveBeenCalledWith('c');
  });
});
