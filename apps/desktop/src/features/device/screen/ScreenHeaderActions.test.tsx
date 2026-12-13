import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { ScreenHeaderActions } from './ScreenHeaderActions';

it('renders primary and secondary tools inline without its own overflow menu', () => {
  render(<ScreenHeaderActions primary={<><button>控制</button><button>映射</button></>}><button>OCR</button></ScreenHeaderActions>);
  expect(screen.getByRole('button', { name: '控制' })).toBeVisible();
  expect(screen.getByRole('button', { name: '映射' })).toBeVisible();
  expect(screen.getByRole('button', { name: 'OCR' })).toBeVisible();
  expect(screen.queryByRole('button', { name: '更多画面工具' })).toBeNull();
  expect(screen.queryByRole('dialog')).toBeNull();
});
