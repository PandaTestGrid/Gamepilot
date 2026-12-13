import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { YoloDatasetTab } from './YoloDatasetTab';
import type { YoloSettingsPanelProps } from './YoloSettingsPanel';

vi.mock('../annotate/DatasetAnnotationList', () => ({ DatasetAnnotationList: () => null }));

it('keeps the category tree flush with sidebar edges like the workspace tree', () => {
  const props = {
    marks: [], markLabel: 'icon', setMarkLabel: vi.fn(), running: false,
  } as unknown as YoloSettingsPanelProps;
  render(<YoloDatasetTab props={props} onStartTraining={vi.fn()} />);
  const panel = screen.getByRole('tabpanel', { name: '标注数据集' });
  expect(panel).toHaveClass('flex', 'min-w-0', 'flex-col');
  expect(panel).not.toHaveClass('p-2', 'px-2', 'gap-4');
  expect(screen.getByRole('region', { name: '类别' }).parentElement).toBe(panel);
  expect(screen.getByRole('option', { name: 'icon' }).closest('.group')).toHaveClass('bg-active');
});
