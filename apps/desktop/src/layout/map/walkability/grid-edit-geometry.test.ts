import { expect, it } from 'vitest';
import { gridRectangle, zoomAt } from './grid-edit-geometry';
it('fills entire grid cells for a click or reversed region drag', () => {
  expect(gridRectangle({x:125,y:245},{x:125,y:245},1,100,4550,3713)).toEqual({kind:'rect',x:100,y:200,width:100,height:100,state:1,source:'manual'});
  expect(gridRectangle({x:320,y:410},{x:125,y:245},2,100,4550,3713)).toMatchObject({x:100,y:200,width:300,height:300});
});
it('clips edge cells to native map extent', () => {
  expect(gridRectangle({x:4549,y:3712},{x:4549,y:3712},0,100,4550,3713)).toMatchObject({x:4500,y:3700,width:50,height:13});
});
it('keeps cursor map location fixed when zooming', () => {
  const pan = zoomAt(1,2,{x:30,y:-20},{x:100,y:80});
  expect(pan).toEqual({x:-40,y:-120});
  expect((100-pan.x)/2).toBe(100-30);
  expect((80-pan.y)/2).toBe(80+20);
});
