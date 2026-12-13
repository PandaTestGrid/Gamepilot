import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { SelectionFrame } from './SelectionBox';

afterEach(cleanup);
describe('SelectionFrame size label', () => {
  it('keeps a tiny selection label on one line outside its top edge', () => {
    render(<SelectionFrame rectPx={{ left: 40, top: 60, width: 8, height: 9 }} label="0.041 × 0.062" />);
    const label = screen.getByTestId('selection-size-label');
    expect(label).toHaveClass('w-max', 'whitespace-nowrap', 'bottom-full', 'pointer-events-none');
    expect(label).toHaveTextContent('0.041 × 0.062');
  });
  it('places the label below selections against the top edge', () => {
    render(<SelectionFrame rectPx={{ left: 200, top: 0, width: 8, height: 9 }} label="0.041 × 0.062" />);
    expect(screen.getByTestId('selection-size-label')).toHaveClass('top-full', 'right-0');
  });
});
