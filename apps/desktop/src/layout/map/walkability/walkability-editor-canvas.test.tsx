import { fireEvent, render, screen, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { WalkabilityEditorCanvas } from './walkability-editor-canvas';

it('keeps the legend on the left and display controls on the right in one footer row', () => {
  render(<WalkabilityEditorCanvas width={4550} height={3713} originalImage={null} mask={null} view="overlay" tool="pan" state={2} brushSize={24} disabled={false} onOperation={vi.fn()} />);
  const footer = screen.getByRole('group', { name: '蒙版画布底栏' });
  const legend = within(footer).getByRole('group', { name: '通行状态图例' });
  const controls = within(footer).getByRole('group', { name: '画布显示控制' });
  expect(footer.children[0]).toBe(legend);
  expect(footer.children[1]).toBe(controls);
  expect(footer).not.toHaveClass('flex-wrap');
  expect(footer).toHaveClass('overflow-x-auto');
  expect(controls).toHaveClass('ml-auto');
  for (const label of ['可通行', '阻挡', '未知']) expect(within(legend).getByText(label)).toBeInTheDocument();
  for (const name of ['缩小', '放大', '适合窗口', '网格']) expect(within(controls).getByRole('button', { name })).toBeInTheDocument();
  expect(within(controls).getByText('4550 × 3713 px')).toBeInTheDocument();
  expect(within(controls).getByText('手工标记已保护')).toBeInTheDocument();
});

it('can hide all standalone controls for a shared workspace footer', () => {
  const { rerender } = render(<WalkabilityEditorCanvas width={1000} height={500} originalImage={null} mask={null} view="overlay" tool="pan" state={2} brushSize={24} disabled={false} onOperation={vi.fn()} hideControls />);
  expect(screen.queryByRole('group', { name: '蒙版画布底栏' })).not.toBeInTheDocument();
  expect(screen.getByTestId('walkability-viewport')).toBeInTheDocument();
  rerender(<WalkabilityEditorCanvas width={1000} height={500} originalImage={null} mask={null} view="overlay" tool="pan" state={2} brushSize={24} disabled={false} onOperation={vi.fn()} />);
  expect(screen.getByRole('group', { name: '蒙版画布底栏' })).toBeInTheDocument();
});

it('selects a region without painting even when editing is disabled',()=>{
  const region=vi.fn(),operation=vi.fn();
  render(<WalkabilityEditorCanvas width={1000} height={500} originalImage="source" mask={null} view="overlay" tool="pan" state={2} brushSize={24} disabled selectingRegion onRegion={region} onOperation={operation} />);
  const viewport=screen.getByTestId('walkability-viewport');viewport.setPointerCapture=vi.fn();viewport.hasPointerCapture=vi.fn(()=>false);
  vi.spyOn(screen.getByRole('img',{name:'通行蒙版画布'}),'getBoundingClientRect').mockReturnValue({left:0,top:0,right:1000,bottom:500,width:1000,height:500,x:0,y:0,toJSON:()=>({})});
  fireEvent.pointerDown(viewport,{button:0,pointerId:1,clientX:100,clientY:100});
  fireEvent.pointerUp(viewport,{pointerId:1,clientX:200,clientY:150});
  expect(region).toHaveBeenCalledWith({x:100,y:100,width:101,height:51});expect(operation).not.toHaveBeenCalled();
});

it('allows left-drag panning in read-only preview without writing operations', () => {
  const operation = vi.fn();
  render(<WalkabilityEditorCanvas width={1000} height={500} originalImage="source" mask="preview" view="overlay" tool="rect" state={2} brushSize={24} disabled onOperation={operation} />);
  const viewport = screen.getByTestId('walkability-viewport');
  viewport.setPointerCapture = vi.fn();
  viewport.hasPointerCapture = vi.fn(() => false);
  fireEvent.pointerDown(viewport, { button: 0, pointerId: 1, clientX: 100, clientY: 100 });
  fireEvent.pointerMove(viewport, { pointerId: 1, clientX: 160, clientY: 135 });
  fireEvent.pointerUp(viewport, { pointerId: 1, clientX: 160, clientY: 135 });
  expect(screen.getByRole('img', { name: '通行蒙版画布' }).style.transform).toContain('translate(60px, 35px)');
  expect(operation).not.toHaveBeenCalled();
});
