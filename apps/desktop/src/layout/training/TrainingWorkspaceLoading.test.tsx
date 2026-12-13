import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { TrainingWorkspaceLoading } from './TrainingWorkspaceLoading';

afterEach(cleanup);

it('centers a flat branded loading state with real progress and one asset counter', () => {
  const { container } = render(<TrainingWorkspaceLoading phase="dataset" datasetName="战斗标注" progress={{ phase: 'assets', completed: 56, total: 112 }} />);
  expect(screen.getByRole('img', { name: 'GamePilot' })).toBeInTheDocument();
  expect(screen.getByRole('status')).toHaveTextContent('正在打开数据集');
  expect(container.querySelector('.training-loading-content')?.parentElement).toHaveClass('training-loading-stage');
  expect(container.querySelector('.training-loading-content')).not.toHaveClass('border', 'shadow');
  expect(screen.getByRole('progressbar', { name: '素材读取进度' })).toHaveAttribute('value', '56');
  expect(screen.getByText('50%')).toBeInTheDocument();
  expect(screen.getByText('第 56 张，共 112 张')).toBeInTheDocument();
  expect(screen.queryByText('56 / 112')).not.toBeInTheDocument();
  expect(screen.getByText('读取素材').closest('li')).toHaveAttribute('aria-current', 'step');
});

it('keeps unmeasured preparation honest without a fake percentage', () => {
  render(<TrainingWorkspaceLoading phase="dataset" progress={{ phase: 'complete', completed: 112, total: 112 }} />);
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  expect(screen.queryByText('100%')).not.toBeInTheDocument();
  expect(screen.getByRole('list', { name: '加载阶段' })).toBeInTheDocument();
});
