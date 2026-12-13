import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { WorkflowScheduleMark } from './WorkflowScheduleMark';
import type { WorkflowSummary } from '@/lib/rpc';
const workflow: WorkflowSummary = { root: '/timer', name: '签到', nodes: 0, edges: 0, templates: 0, recognizers: 0, modified: 0 };
afterEach(cleanup);
it('shows configured schedule without claiming running status', () => {
  render(<WorkflowScheduleMark workflow={{ ...workflow, autoTrigger: 'schedule' }} />);
  expect(screen.getByLabelText('已启用定时触发')).toBeInTheDocument();
});
it('shows interval marker and hides disabled or manual automation', () => {
  const view = render(<WorkflowScheduleMark workflow={{ ...workflow, autoTrigger: 'interval' }} />);
  expect(screen.getByLabelText('已启用间隔触发')).toBeInTheDocument();
  view.rerender(<WorkflowScheduleMark workflow={workflow} />);
  expect(screen.queryByLabelText(/已启用/)).toBeNull();
});
