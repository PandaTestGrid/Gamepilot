import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';

import { DatasetSamples } from '@/components/training/DatasetSamples';
import type { DatasetSample } from '@/lib/rpc';

const IMAGE = 'data:image/png;base64,iVBORw0KGgo=';

function sample(index: number): DatasetSample {
  return {
    label: index % 2 === 0 ? '按钮' : '血条',
    image: IMAGE,
    width: 320,
    height: 180,
    rect: [0.1, 0.1, 0.2, 0.2],
    source: `D:/ws/甲/斗技/frames/${index}.jpg`,
    boxes: (index % 3) + 1,
    boxList:
      index % 3 === 2
        ? [
            { label: '按钮', rect: [0.1, 0.1, 0.2, 0.2] },
            { label: '血条', rect: [0.5, 0.6, 0.3, 0.1] },
            { label: '按钮', rect: [0.2, 0.4, 0.2, 0.2] },
          ]
        : [{ label: index % 2 === 0 ? '按钮' : '血条', rect: [0.1, 0.1, 0.2, 0.2] }],
  };
}

describe('训练集预览', () => {
  it('同类别在缩略图、灯箱和图例中保持同色', async () => {
    const user = userEvent.setup();
    render(<DatasetSamples samples={[sample(2)]} />);
    const first = screen.getByTestId('sample-box-0-0').style.borderColor;
    expect(first).toBeTruthy();
    expect(screen.getByTestId('sample-box-0-2').style.borderColor).toBe(first);
    expect(screen.getByTestId('sample-box-0-1').style.borderColor).not.toBe(first);
    await user.click(screen.getByTestId('dataset-sample-0'));
    expect(screen.getByTestId('preview-box-0').style.borderColor).toBe(first);
    expect(screen.getByTestId('preview-box-2').style.borderColor).toBe(first);
    expect(screen.getByTestId('sample-preview-label-0').previousElementSibling).toHaveStyle({ borderColor: first });
  });
  it('自适应网格最多展示 12 张，缩略图叠加该画面的所有框，多类别角标 first+「+n」', () => {
    render(<DatasetSamples samples={Array.from({ length: 14 }, (_, index) => sample(index))} />);

    expect(screen.getByTestId('dataset-samples')).toBeInTheDocument();
    expect(screen.getByText('14 张 · 预览 12 张')).toBeInTheDocument();
    expect(screen.getByTestId('dataset-sample-0')).toBeInTheDocument();
    expect(screen.getByTestId('dataset-sample-0')).toHaveStyle({ aspectRatio: '320 / 180' });
    expect(screen.getByTestId('dataset-sample-11')).toBeInTheDocument();
    expect(screen.queryByTestId('dataset-sample-12')).not.toBeInTheDocument();
    expect(screen.getAllByAltText('按钮 示例').length).toBeGreaterThan(0);

    // index 2 有 3 个框（按钮/血条/按钮）：全部叠加 + 角标「按钮 +1」
    expect(screen.getByTestId('sample-box-2-0')).toBeInTheDocument();
    expect(screen.getByTestId('sample-box-2-1')).toBeInTheDocument();
    expect(screen.getByTestId('sample-box-2-2')).toBeInTheDocument();
    expect(screen.getByTestId('dataset-sample-2')).toHaveTextContent('按钮 +1');
    // 单类别样本角标就是类别名
    expect(screen.getByTestId('dataset-sample-0')).toHaveTextContent('按钮');
  });

  it('灯箱：大图叠加框 + 每个框的类别列表 + 来源/尺寸/框数，可关闭', async () => {
    const user = userEvent.setup();
    render(<DatasetSamples samples={[sample(2)]} />);

    expect(screen.queryByTestId('sample-preview')).not.toBeInTheDocument();
    await user.click(screen.getByTestId('dataset-sample-0'));

    const dialog = screen.getByTestId('sample-preview');
    expect(dialog).toHaveAttribute('role', 'dialog');
    const image = screen.getByAltText('按钮 大图');
    const bounds = screen.getByTestId('sample-preview-image-bounds');
    expect(image.parentElement).toBe(bounds);
    expect(bounds).toHaveStyle({ aspectRatio: '320 / 180' });
    expect(image).toHaveClass('h-full', 'w-full');
    expect(screen.getByTestId('preview-box-0').parentElement?.parentElement).toBe(bounds);
    expect(screen.getByTestId('preview-box-0')).toBeInTheDocument();
    expect(screen.getByTestId('preview-box-2')).toBeInTheDocument();
    expect(screen.getByTestId('sample-preview-label-0')).toHaveTextContent('按钮');
    expect(screen.getByTestId('sample-preview-label-1')).toHaveTextContent('血条');
    expect(screen.getByTestId('sample-preview-source')).toHaveTextContent(
      'D:/ws/甲/斗技/frames/2.jpg',
    );
    expect(screen.getByText('本图 3 个框')).toBeInTheDocument();
    expect(screen.getByText('320×180')).toBeInTheDocument();

    await user.click(screen.getByTestId('sample-preview-close'));
    expect(screen.queryByTestId('sample-preview')).not.toBeInTheDocument();
  });

  it('空列表不显示教程或零计数', () => {
    render(<DatasetSamples samples={[]} />);
    expect(screen.queryByTestId('dataset-samples-empty')).not.toBeInTheDocument();
    expect(screen.queryByText(/0 张|没有可用于/)).not.toBeInTheDocument();
  });
  it('区分总量与预览数量，筛选后关闭不再属于范围的灯箱', async () => {
    const user = userEvent.setup(); const selected = sample(0);
    const { rerender } = render(<DatasetSamples samples={[selected]} totalImages={100} />);
    expect(screen.getByText('100 张 · 预览 1 张')).toBeVisible();
    await user.click(screen.getByTestId('dataset-sample-0'));
    expect(screen.getByTestId('sample-preview')).toBeVisible();
    rerender(<DatasetSamples samples={[]} totalImages={0} />);
    expect(screen.queryByTestId('sample-preview')).not.toBeInTheDocument();
  });
});
