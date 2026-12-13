/** Device tabs live here; document entrances belong to the project sidebar. */
import { type ReactNode } from 'react';
import { DeviceTabs } from '@/layout/shell/DeviceTabs';

export function MainToolbar(): ReactNode {
  return <div data-testid="main-toolbar" className="flex h-8 shrink-0 items-stretch gap-1 border-b border-line bg-panel px-1">
    <div className="flex min-w-0 flex-1 items-center overflow-hidden"><DeviceTabs /></div>
  </div>;
}
