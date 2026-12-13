import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { DatasetLoading } from './DatasetLoading';

it('shows no bar before the engine reports a picture total', () => {
  render(<DatasetLoading progress={{ phase: 'scan', completed: 1, total: 3 }} />);
  expect(screen.getByRole('status')).toHaveTextContent('正在读取数据集');
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  expect(screen.getByText('读取标注文件')).toBeInTheDocument();
});

it('renders real picture counters during hashing', () => {
  render(<DatasetLoading progress={{ phase: 'hash', completed: 5, total: 20 }} />);
  expect(screen.getByRole('progressbar', { name: '标注图片读取进度' })).toHaveAttribute('value', '5');
  expect(screen.getByRole('progressbar')).toHaveAttribute('max', '20');
  expect(screen.getByText('第 5 张，共 20 张')).toBeInTheDocument();
  expect(screen.getByText('25%')).toBeInTheDocument();
});
