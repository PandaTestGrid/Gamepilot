import { fireEvent, render, screen } from '@testing-library/react';
import { expect,it,vi } from 'vitest';
import { WalkabilityFiltersPanel } from './WalkabilityFiltersPanel';
it('only previews configured native mask filters and requires apply',()=>{
  const preview=vi.fn(),apply=vi.fn();
  const props={disabled:false,pending:false,busy:false,onPreview:preview,onApply:apply,onCancel:vi.fn()};
  const {rerender}=render(<WalkabilityFiltersPanel {...props} />);
  expect(screen.getByRole<HTMLButtonElement>('button',{name:'预览通行处理'}).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('闭运算半径'),{target:{value:'2'}});
  fireEvent.click(screen.getByRole('button',{name:'预览通行处理'}));
  expect(preview).toHaveBeenCalledWith(expect.objectContaining({closeRadius:2,erodeRadius:0}));
  expect(apply).not.toHaveBeenCalled();
  rerender(<WalkabilityFiltersPanel {...props} pending />);
  expect(screen.getByLabelText<HTMLInputElement>('闭运算半径').closest('fieldset')?.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'应用通行处理'}));
  expect(apply).toHaveBeenCalledOnce();
});
