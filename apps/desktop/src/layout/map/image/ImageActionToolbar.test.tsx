import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ImageActionToolbar } from './ImageActionToolbar';

it('pairs left-right and up-down flip icons with their intended actions', () => {
  const action = vi.fn();
  render(<ImageActionToolbar onAction={action} />);
  const download = screen.getByRole('button', { name: '下载' });
  expect(screen.getByTestId('editor-topbar')).toContainElement(download);
  fireEvent.click(download);
  expect(action).toHaveBeenLastCalledWith('export');
  expect(screen.queryByRole('button', { name: '另存地图' })).not.toBeInTheDocument();
  const horizontal = screen.getByRole('button', { name: '水平翻转' });
  const vertical = screen.getByRole('button', { name: '垂直翻转' });
  expect(horizontal.querySelector('svg')).toHaveClass('lucide-flip-vertical-2');
  expect(vertical.querySelector('svg')).toHaveClass('lucide-flip-horizontal-2');
  fireEvent.click(horizontal);
  expect(action).toHaveBeenLastCalledWith('flipX');
  fireEvent.click(vertical);
  expect(action).toHaveBeenLastCalledWith('flipY');
});
