import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import type { ClassifierDetail } from '@/lib/rpc';

import { ClassifierModelList } from './ClassifierModelList';
import { ModelTrainList } from './ModelTrainList';

const ROW: ClassifierDetail = {
  name: 'cls-1', classes: ['3', '4', 'A'], inputSize: [32, 96], color: 'rgb', pad: 0.05,
  metrics: { valAccuracy: 0.981 }, sizeMb: 0.3,
};

describe('ClassifierModelList', () => {
  const handlers = { onRemove: vi.fn(), onConfirmRemove: vi.fn(), onCancelConfirm: vi.fn() };

  it('没有分类器：整个分区不渲染', () => {
    const { container } = render(<ClassifierModelList rows={[]} busy={null} confirming={null} {...handlers} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('显示 kind 徽标、类别数、输入尺寸、验证准确率；没有「设为当前」', () => {
    render(<ClassifierModelList rows={[ROW]} busy={null} confirming={null} {...handlers} />);
    expect(screen.getByTestId('clf-model-kind-0')).toHaveTextContent('分类器');
    const row = screen.getByTestId('clf-model-row-0');
    expect(row).toHaveTextContent('cls-1');
    expect(row).toHaveTextContent('3 个类别');
    expect(row).toHaveTextContent('32×96');
    expect(row).toHaveTextContent('验证 98.1%');
    expect(row).toHaveTextContent('0.3 MB');
    expect(screen.queryByText('设为当前')).not.toBeInTheDocument();
  });

  it('删除需二次确认；可取消', () => {
    const { rerender } = render(<ClassifierModelList rows={[ROW]} busy={null} confirming={null} {...handlers} />);
    fireEvent.click(screen.getByRole('button', { name: '删除分类器 cls-1' }));
    expect(handlers.onRemove).toHaveBeenCalledWith('cls-1');
    expect(handlers.onConfirmRemove).not.toHaveBeenCalled();
    rerender(<ClassifierModelList rows={[ROW]} busy={null} confirming="cls-1" {...handlers} />);
    fireEvent.click(screen.getByTestId('clf-model-remove-cancel-0'));
    expect(handlers.onCancelConfirm).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId('clf-model-remove-confirm-0'));
    expect(handlers.onConfirmRemove).toHaveBeenCalledWith('cls-1');
  });

  it('删除中禁用按钮；缺指标 / 大小时不显示对应项', () => {
    render(<ClassifierModelList rows={[{ ...ROW, metrics: undefined, sizeMb: undefined }]} busy="cls-1" confirming={null} {...handlers} />);
    expect(screen.getByRole('button', { name: '删除分类器 cls-1' })).toBeDisabled();
    expect(screen.getByTestId('clf-model-row-0')).not.toHaveTextContent('验证');
    expect(screen.getByTestId('clf-model-row-0')).not.toHaveTextContent('MB');
  });
});

describe('ModelTrainList 定位器徽标', () => {
  it('role=locator 显示「定位器」，普通检测器不显示', () => {
    render(<ModelTrainList current="" busy={null} confirming={null} onSet={vi.fn()} onRemove={vi.fn()}
      onConfirmRemove={vi.fn()} onCancelConfirm={vi.fn()}
      rows={[
        { name: 'loc-1.pt', mode: 'fixed', detail: { registered: true, modelType: 'fixed', classes: ['目标'], role: 'locator' } },
        { name: 'det.pt', mode: 'fixed', detail: { registered: true, modelType: 'fixed', classes: ['A'] } },
      ]} />);
    expect(screen.getByTestId('model-role-0')).toHaveTextContent('定位器');
    expect(screen.queryByTestId('model-role-1')).not.toBeInTheDocument();
  });
});
