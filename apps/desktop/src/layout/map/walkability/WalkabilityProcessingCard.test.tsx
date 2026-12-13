import {render,screen} from '@testing-library/react';
import {expect,it} from 'vitest';
import {WalkabilityProcessingCard} from './WalkabilityProcessingCard';
it('renders domain result counts separately from natural AI replies',()=>{
  render(<WalkabilityProcessingCard message={{id:1,role:'tool',reasoning:'',streaming:false,error:null,text:JSON.stringify({before:{walkable:10,blocked:20,unknown:5},after:{walkable:15,blocked:15,unknown:5}}),tool:{name:'process_walkability',label:'处理',status:'done'}}}/>);
  expect(screen.getByText('草稿已更新')).toBeTruthy();expect(screen.getByText('可通行')).toBeTruthy();expect(screen.getByText('(+5)')).toBeTruthy();expect(screen.getByText('调试结果')).toBeTruthy();
});
