import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { DatasetPreview } from '@/lib/rpc';
import { TrainScopeForm } from './TrainScopeForm';
import { TrainBaseForm } from './TrainBaseForm';
import { TrainParamsForm } from './TrainParamsForm';

it('stacked scope gives all 109 classes the remaining scroll area, not a seven-row cap', () => {
  const classes = Array.from({ length: 109 }, (_, index) => ({ label: `class-${index}`, images: 2, boxes: 4, workflowCount: 1, notes: [] }));
  const preview: DatasetPreview = { root: '', workflows: [], classes, sources: [{ workflow: 'dataset', path: 'dataset', examples: 436, classes: classes.map((item) => item.label) }], samples: [], totalImages: 218, totalBoxes: 436, orphanImages: 0, warnings: [], blockers: [], ready: true };
  const toggle = vi.fn();
  render(<TrainScopeForm preview={preview} selectedSources={['dataset']} selectedClasses={classes.map((item) => item.label)} busy={false} stacked
    onToggleSource={vi.fn()} onAllSources={vi.fn()} onToggleClass={toggle} onAllClasses={vi.fn()} />);
  const list = screen.getByTestId('train-class-list');
  expect(screen.getByTestId('train-scope')).toHaveClass('min-h-0', 'flex-1');
  expect(list).toHaveClass('min-h-0', 'flex-1', 'overflow-y-auto');
  expect(list).not.toHaveClass('max-h-40');
  expect(list.parentElement).toHaveClass('min-h-0', 'flex-1');
  expect(list.parentElement?.parentElement).toHaveClass('min-h-0', 'flex-1');
  expect(screen.getByTestId('train-source-list').parentElement).toHaveClass('shrink-0');
  expect(list.children).toHaveLength(109);
  fireEvent.click(screen.getByTestId('train-class-class-108'));
  expect(toggle).toHaveBeenCalledWith('class-108');
});

it('base select is full width and never nested in a mode label', () => {
  const changeMode = vi.fn();
  const props = { mode: 'scratch' as const, base: 'yolo11n' as const, selectedModel: 'custom.pt', models: [{ name: 'custom.pt', detail: null }], busy: false, onChangeMode: changeMode, onChangeBase: vi.fn(), onChangeModel: vi.fn() };
  const { container, rerender } = render(<TrainBaseForm {...props} />);
  const select = screen.getByTestId('train-base');
  expect(select).toHaveClass('h-8', 'w-full', 'text-body');
  expect(select.closest('label')).toBeNull();
  expect(container.querySelector('label label')).toBeNull();
  expect(screen.getByTestId('train-base-mode-scratch').parentElement).toHaveClass('items-center');
  fireEvent.click(screen.getByTestId('train-base-mode-incremental'));
  expect(changeMode).toHaveBeenCalledWith('incremental');
  rerender(<TrainBaseForm {...props} mode="incremental" />);
  expect(container.querySelector('label label')).toBeNull();
  expect(screen.getByTestId('train-base-model-0')).toBeChecked();
  expect(select).toBeDisabled();
  expect(screen.queryByText(/在旧模型权重上继续训/)).not.toBeInTheDocument();
});

it('entering incremental mode selects the first available model when unset', () => {
  const onChangeModel = vi.fn();
  const onChangeMode = vi.fn();
  render(<TrainBaseForm mode="scratch" base="yolo11n" selectedModel="" models={[{ name: 'existing.pt', detail: null }]} busy={false}
    onChangeModel={onChangeModel} onChangeMode={onChangeMode} onChangeBase={vi.fn()} />);
  fireEvent.click(screen.getByTestId('train-base-mode-incremental'));
  expect(onChangeModel).toHaveBeenCalledExactlyOnceWith('existing.pt');
  expect(onChangeMode).toHaveBeenCalledExactlyOnceWith('incremental');
});

it('parameters share aligned controls and the model name keeps its own readable height', () => {
  const onNameChange = vi.fn();
  render(<TrainParamsForm epochs={30} valRatio={0.2} onValRatioChange={vi.fn()} imgsz={640} device="auto" name="" busy={false}
    canTrain blockersCount={0} starting={false} startError={null} onEpochsChange={vi.fn()} onImgszChange={vi.fn()} onDeviceChange={vi.fn()}
    onNameChange={onNameChange} onStart={vi.fn()} />);
  for (const id of ['train-split', 'train-epochs', 'train-imgsz', 'train-device', 'train-name']) {
    expect(screen.getByTestId(id)).toHaveClass('h-8', 'w-full', 'text-body');
    expect(screen.getByTestId(id)).not.toHaveClass('flex-1');
  }
  expect(screen.getByTestId('train-device').parentElement).toHaveClass('grid', 'items-center');
  fireEvent.change(screen.getByTestId('train-name'), { target: { value: 'readable-model' } });
  expect(onNameChange).toHaveBeenCalledWith('readable-model');
  expect(screen.queryByText(/训练在引擎侧后台跑/)).not.toBeInTheDocument();
});
