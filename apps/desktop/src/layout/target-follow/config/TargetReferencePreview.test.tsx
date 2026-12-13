import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import { TargetReferencePreview } from './TargetReferencePreview';
it('previews only selected marker geometry from its frozen frame', () => {
  const view = render(<TargetReferencePreview image="data:image/png;base64,FROZEN" roi={[.2, .3, .1, .2]} />);
  const image = view.container.querySelector('img')!;
  Object.defineProperty(image, 'naturalWidth', { value: 800 });
  Object.defineProperty(image, 'naturalHeight', { value: 450 });
  fireEvent.load(image);
  expect(screen.getByRole('img', { name: '已选目标标记' })).toHaveAttribute('viewBox', '160 135 80 90');
  expect(view.container.querySelector('svg image')).toHaveAttribute('href', 'data:image/png;base64,FROZEN');
});
