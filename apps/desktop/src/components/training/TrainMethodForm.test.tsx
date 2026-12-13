import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ClassifierDatasetInfo } from './ClassifierDatasetInfo';
import { TrainMethodForm } from './TrainMethodForm';
import { TrainParamsForm } from './TrainParamsForm';
import { DEFAULT_CLASSIFIER_FORM } from './train-target';

describe('TrainMethodForm', () => {
  it('三个对象：检测 YOLO / 定位器 / 分类器，当前项 aria-checked', () => {
    const onChange = vi.fn();
    render(<TrainMethodForm value="locator" busy={false} onChange={onChange} />);
    const group = screen.getByRole('radiogroup', { name: '训练方法' });
    expect(group.querySelectorAll('[role="radio"]')).toHaveLength(3);
    expect(screen.getByRole('radio', { name: '检测 YOLO' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('radio', { name: '定位器' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('radio', { name: '分类器' }));
    expect(onChange).toHaveBeenCalledExactlyOnceWith('classifier');
  });

  it('训练中禁用；定位器子集提示只在定位器 + 部分类别时出现；没有说明段落', () => {
    const { rerender } = render(<TrainMethodForm value="detect" busy partialClasses onChange={vi.fn()} />);
    expect(screen.getByRole('radio', { name: '分类器' })).toBeDisabled();
    expect(screen.queryByTestId('train-method-partial')).not.toBeInTheDocument();
    rerender(<TrainMethodForm value="locator" busy={false} partialClasses={false} onChange={vi.fn()} />);
    expect(screen.queryByTestId('train-method-partial')).not.toBeInTheDocument();
    rerender(<TrainMethodForm value="locator" busy={false} partialClasses onChange={vi.fn()} />);
    expect(screen.getByTestId('train-method-partial')).toHaveTextContent('未选类别按背景处理');
    expect(screen.getByTestId('train-method-form').querySelectorAll('h3,h4')).toHaveLength(0);
  });
});

const params = {
  epochs: 30, valRatio: 0.2, onValRatioChange: vi.fn(), imgsz: 640, device: 'auto' as const, name: '', busy: false,
  canTrain: true, blockersCount: 0, starting: false, startError: null, onEpochsChange: vi.fn(), onImgszChange: vi.fn(),
  onDeviceChange: vi.fn(), onNameChange: vi.fn(), onStart: vi.fn(),
};

describe('TrainParamsForm 分类器模式', () => {
  it('隐藏图像尺寸，换成输入尺寸 / 颜色 / 外扩 / 增强，控件样式与现有一致', () => {
    render(<TrainParamsForm {...params} classifier={DEFAULT_CLASSIFIER_FORM} onClassifierChange={vi.fn()} />);
    expect(screen.queryByTestId('train-imgsz')).not.toBeInTheDocument();
    for (const id of ['train-clf-size', 'train-clf-color', 'train-clf-pad', 'train-clf-augment']) {
      expect(screen.getByTestId(id)).toHaveClass('h-8', 'w-full', 'text-body');
    }
    // epochs / 设备 / 模型名 / 切分比例仍在
    for (const id of ['train-split', 'train-epochs', 'train-device', 'train-name']) expect(screen.getByTestId(id)).toBeInTheDocument();
    expect(screen.getByTestId('train-clf-size')).toHaveValue('auto');
    const options = Array.from(screen.getByTestId('train-clf-size').querySelectorAll('option')).map((o) => o.textContent);
    expect(options).toEqual(['自动', '48×48', '32×96', '64×64', '96×32']);
  });

  it('改动各项回调带完整值（尺寸解析为 [w,h]，未知值落回 auto/标准）', () => {
    const onChange = vi.fn();
    render(<TrainParamsForm {...params} classifier={DEFAULT_CLASSIFIER_FORM} onClassifierChange={onChange} />);
    fireEvent.change(screen.getByTestId('train-clf-size'), { target: { value: '32x96' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_CLASSIFIER_FORM, inputSize: [32, 96] });
    fireEvent.change(screen.getByTestId('train-clf-color'), { target: { value: 'gray' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_CLASSIFIER_FORM, color: 'gray' });
    fireEvent.change(screen.getByTestId('train-clf-pad'), { target: { value: '0.2' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_CLASSIFIER_FORM, pad: 0.2 });
    fireEvent.change(screen.getByTestId('train-clf-augment'), { target: { value: 'none' } });
    expect(onChange).toHaveBeenLastCalledWith({ ...DEFAULT_CLASSIFIER_FORM, augment: 'none' });
  });

  it('忙时全部禁用；YOLO 模式（不传 classifier）行为不变', () => {
    const { rerender } = render(<TrainParamsForm {...params} busy classifier={DEFAULT_CLASSIFIER_FORM} onClassifierChange={vi.fn()} />);
    for (const id of ['train-clf-size', 'train-clf-color', 'train-clf-pad', 'train-clf-augment']) expect(screen.getByTestId(id)).toBeDisabled();
    rerender(<TrainParamsForm {...params} />);
    expect(screen.getByTestId('train-imgsz')).toBeInTheDocument();
    expect(screen.queryByTestId('train-clf-size')).not.toBeInTheDocument();
  });

  it('样本少提示按方法用「框」/「张」', () => {
    const { rerender } = render(<TrainParamsForm {...params} blockersCount={1} />);
    expect(screen.getByText(/每类 ≥20 张/)).toBeInTheDocument();
    rerender(<TrainParamsForm {...params} blockersCount={1} classifier={DEFAULT_CLASSIFIER_FORM} />);
    expect(screen.getByText(/每类 ≥20 框/)).toBeInTheDocument();
  });
});

describe('ClassifierDatasetInfo', () => {
  const groups = [
    { id: 'rec:6f952e', images: 87, boxes: 1504 },
    { id: 'rec:907e98', images: 23, boxes: 452 },
  ];

  it('列出来源分组与计数；多来源无单一来源警告', () => {
    render(<ClassifierDatasetInfo groups={groups} blockers={[]} ready />);
    expect(screen.getByTestId('clf-groups-count')).toHaveTextContent('2 个来源');
    expect(screen.getByTestId('clf-groups')).toHaveTextContent('87 图 · 1504 框');
    expect(screen.queryByTestId('clf-single-source')).not.toBeInTheDocument();
    expect(screen.queryByTestId('clf-blockers')).not.toBeInTheDocument();
  });

  it('只有一个来源：显示单一来源验证警告', () => {
    render(<ClassifierDatasetInfo groups={groups.slice(0, 1)} blockers={[]} ready />);
    expect(screen.getByTestId('clf-single-source')).toHaveTextContent('单一来源');
  });

  it('类别覆盖不足（ready:false）显示 blocker；ready:true 的软提示不在此处重复', () => {
    const { rerender } = render(<ClassifierDatasetInfo groups={groups} blockers={['类别 3 只有 4 个框']} ready={false} />);
    expect(screen.getByRole('alert')).toHaveTextContent('类别 3 只有 4 个框');
    rerender(<ClassifierDatasetInfo groups={groups} blockers={['类别 3 少于 20 个框']} ready />);
    expect(screen.queryByTestId('clf-blockers')).not.toBeInTheDocument();
  });

  it('旧引擎没有 groups 且无 blocker：什么都不渲染', () => {
    const { container } = render(<ClassifierDatasetInfo groups={[]} blockers={[]} ready />);
    expect(container).toBeEmptyDOMElement();
  });
});
