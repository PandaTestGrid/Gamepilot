import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { expect, it } from 'vitest';
import { SegmentationCategoryRows } from './SegmentationCategoryRows';
import { initialSegmentationConfig } from './segmentation-config-storage';
import type { SegmentationConfig } from './use-segmentation-preview';
function Harness() {
  const [config, setConfig] = useState<SegmentationConfig>(() => ({ ...initialSegmentationConfig(), textPrompts: [{ label: 'nav-ground', text: 'stone pavement' }, { label: 'nav-ground', text: 'walkway' }], examples: [{ label: 'nav-ground', rect: [0, 0, .2, .2] }] }));
  return <><SegmentationCategoryRows config={config} onChange={setConfig} /><output data-testid="config">{JSON.stringify(config)}</output></>;
}
it('shares purpose across prompts and preserves stable sample IDs when renamed', () => {
  render(<Harness />);
  fireEvent.change(screen.getByLabelText('规划用途 1'), { target: { value: 'danger' } });
  expect(screen.getByLabelText('规划用途 2')).toHaveValue('danger');
  fireEvent.click(screen.getByRole('button', { name: '管理类别' }));
  fireEvent.change(screen.getByLabelText('类别名称 nav-ground'), { target: { value: '自定义地表' } });
  expect(screen.getByLabelText('目标类别 1')).toHaveDisplayValue('自定义地表');
  expect(screen.getByRole('button', { name: '删除类别 自定义地表' })).toBeDisabled();
  expect(screen.getByTestId('config')).toHaveTextContent('"label":"nav-ground"');
});
it('adds a custom category with safe ignore default', () => {
  render(<Harness />);
  fireEvent.click(screen.getByRole('button', { name: '管理类别' }));
  fireEvent.change(screen.getByLabelText('新类别名称'), { target: { value: '自定义' } });
  fireEvent.click(screen.getByRole('button', { name: '新增类别' }));
  const config = JSON.parse(screen.getByTestId('config').textContent) as SegmentationConfig;
  expect(config.categories?.at(-1)).toMatchObject({ name: '自定义', purpose: 'ignore' });
});
