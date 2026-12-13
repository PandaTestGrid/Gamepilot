import {render,screen,fireEvent} from '@testing-library/react';
import {expect,it,vi} from 'vitest';
import {WalkabilityAiWorkspace} from './WalkabilityAiWorkspace';
vi.mock('./WalkabilityAiFiltersPanel',()=>({WalkabilityAiFiltersPanel:()=> <div>对话编辑器</div>}));
it('keeps a single AI workflow and exposes legacy preview recovery without duplicate controls',()=>{
  const apply=vi.fn();
  render(<WalkabilityAiWorkspace mapId="m" width={4550} height={3713} disabled={false} pending ready onPreview={vi.fn()} onApply={apply} onCancel={vi.fn()} onClose={vi.fn()}/>);
  expect(screen.getByText('对话编辑器')).toBeTruthy();
  expect(screen.queryByRole('button',{name:'区域分析'})).toBeNull();
  expect(screen.queryByRole('button',{name:'全图分块'})).toBeNull();
  expect(screen.queryByRole('button',{name:'应用到通行图'})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'保留修改'}));expect(apply).toHaveBeenCalledOnce();
});
