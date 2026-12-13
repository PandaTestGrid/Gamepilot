import { type ReactNode } from 'react';
import { FlowModulePointerDragProvider } from '@/features/graph/flow/flow-module-pointer-drag';
import { HomeDockWorkspace } from './HomeDockWorkspace';

/** Every document shares the main dock layout, including the device viewport. */
export function WorkspaceLayout(): ReactNode {
  return <FlowModulePointerDragProvider><HomeDockWorkspace /></FlowModulePointerDragProvider>;
}
