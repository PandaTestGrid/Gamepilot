import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ImageViewToolbar } from './ImageViewToolbar';

it('distinguishes original size from fit with a visible 1:1 label', () => {
  const action = vi.fn();
  render(<ImageViewToolbar percent={43} onAction={action} />);
  const actual = screen.getByRole('button', { name: '1:1' });
  expect(actual).toHaveTextContent('1:1');
  expect(actual).toHaveAttribute('title', '原始尺寸（1:1）');
  expect(actual.querySelector('svg')).toBeNull();
  fireEvent.click(actual);
  expect(action).toHaveBeenLastCalledWith('actual');
  fireEvent.click(screen.getByRole('button', { name: '适应窗口' }));
  expect(action).toHaveBeenLastCalledWith('fit');
});
