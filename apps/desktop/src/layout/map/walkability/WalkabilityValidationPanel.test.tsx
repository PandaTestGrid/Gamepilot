import {fireEvent,render,screen,waitFor} from '@testing-library/react';
import {expect,it,vi} from 'vitest';
import {rpc} from '@/lib/rpc/transport';
import {WalkabilityValidationPanel} from './WalkabilityValidationPanel';
vi.mock('@/lib/rpc/transport',()=>({rpc:vi.fn()}));
it('analyzes draft without saving and displays reachability',async()=>{
  vi.mocked(rpc).mockResolvedValue({connectivityPreview:'components',componentCount:2,pathFound:false,reason:'disconnected'});
  const result=vi.fn();
  render(<WalkabilityValidationPanel mapId="map" revision={7} draft={{operations:[]}} disabled={false} onResult={result} />);
  fireEvent.change(screen.getByLabelText('终点 X'),{target:{value:'50'}});
  fireEvent.click(screen.getByRole('button',{name:'检查连通性与路线'}));
  await waitFor(()=>expect(screen.getByText('2 个连通区 · 起终点不连通')).toBeTruthy());
  expect(rpc).toHaveBeenCalledWith('nav.walkability.analyze',expect.objectContaining({id:'map',revision:7,start:{x:0,y:0},end:{x:50,y:0}}));
});
