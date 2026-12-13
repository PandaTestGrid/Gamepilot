import { useState, type ReactNode } from 'react';
import type { IDockviewPanelHeaderProps } from 'dockview-react';
import { ChevronDown, ChevronUp } from 'lucide-react';

const HEADER_HEIGHT = 28;

/** Keep the dock tab available instead of removing the panel from its layout. */
export function DockPanelCollapseButton({ api, title }: Pick<IDockviewPanelHeaderProps, 'api'> & { title: string }): ReactNode {
  const [collapsed, setCollapsed] = useState(false);
  const [expandedHeight, setExpandedHeight] = useState(210);
  const label = `${collapsed ? '展开' : '收起'} ${title}`;
  return <button
    type="button"
    className="flex size-6 items-center justify-center rounded text-dim hover:bg-raised hover:text-fg focus-visible:outline focus-visible:outline-brand"
    aria-label={label}
    title={label}
    aria-expanded={!collapsed}
    onClick={event => {
      event.stopPropagation();
      if (collapsed) {
        api.group.api.setConstraints({ minimumHeight: 100, maximumHeight: Number.POSITIVE_INFINITY });
        api.setSize({ height: expandedHeight });
      } else {
        setExpandedHeight(Math.max(100, api.height));
        api.group.api.setConstraints({ minimumHeight: HEADER_HEIGHT, maximumHeight: HEADER_HEIGHT });
        api.setSize({ height: HEADER_HEIGHT });
      }
      setCollapsed(!collapsed);
    }}
  >
    {collapsed ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
  </button>;
}
