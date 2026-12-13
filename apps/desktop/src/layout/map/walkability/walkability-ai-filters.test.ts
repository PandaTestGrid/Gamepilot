import {expect,it} from 'vitest';
import {parseFilterSuggestion} from './walkability-ai-filters';
const config={medianRadius:1,openRadius:0,closeRadius:2,minWalkableArea:30,minBlockedArea:0,fillHoleArea:0,erodeRadius:0};
it('accepts only bounded structured parameters for local review',()=>{expect(parseFilterSuggestion(JSON.stringify({config,reason:'保留窄路'}))).toEqual({config,reason:'保留窄路'});});
it.each([NaN,Infinity,-1,1.5,4,true])('rejects invalid median radius %s',value=>{expect(()=>parseFilterSuggestion(JSON.stringify({config:{...config,medianRadius:value},reason:''}))).toThrow();});
it('rejects code tools unknown fields and markdown',()=>{
  for(const value of [{config:{...config,script:'run'},reason:''},{config,reason:'',tools:[]},{config:{medianRadius:1},reason:''}])expect(()=>parseFilterSuggestion(JSON.stringify(value))).toThrow();
  expect(()=>parseFilterSuggestion('```json\n{}\n```')).toThrow();
});
