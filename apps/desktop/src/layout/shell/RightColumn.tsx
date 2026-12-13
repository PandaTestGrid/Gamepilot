/** 右栏共享工作区与扩展视图；工作流详情仍属于画布。 */
import { type ReactNode } from 'react';

import { RightSidebar } from './RightSidebar';

export function RightColumn(): ReactNode {
  return (
    <div data-testid="right-column-workspace" className="h-full min-h-0">
      <RightSidebar />
    </div>
  );
}
