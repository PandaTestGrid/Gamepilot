import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
beforeEach(() => { selection.setState({ refresh: vi.fn(async () => {}) }); });
import { TrainingProjectList } from './TrainingProjectList';
import { useTrainingProjectSelectionStore as selection } from './training-project-selection.store';
import { LIST_ROW } from '@/features/library/workspace/constants';
import { DockPanelChromeContext } from '@/layout/docking/dock-panel-chrome-context';

it('renders the title in the native dock header instead of adding a second content header', () => {
  const target = document.createElement('div');
  const { container } = render(<DockPanelChromeContext.Provider value={{ docked: true, headerTarget: target }}><TrainingProjectList /></DockPanelChromeContext.Provider>);
  expect(target.querySelector('header')).toHaveClass('h-7', 'px-2');
  expect(target).toHaveTextContent('模型训练');
  expect(container.querySelector('header')).toBeNull();
});

afterEach(() => { cleanup(); act(() => selection.setState(selection.getInitialState())); });
it('matches compact workspace rows and uses accent only on the selected icon', () => {
  selection.setState({ rows: [{ id: 'one', name: '训练甲', images: 0, boxes: 0 }], selectedId: 'one', busy: false });
  render(<TrainingProjectList />);
  const row = screen.getByRole('button', { name: '训练甲' });
  expect(row).toHaveClass(...LIST_ROW.split(' '));
  expect(row).toHaveClass('bg-active', 'text-dim');
  expect(row).not.toHaveClass('text-brand');
  expect(row.querySelector('svg')).toHaveClass('text-brand');
  expect(screen.getByRole('button', { name: '新建训练项目' })).toHaveTextContent('新建');
});
