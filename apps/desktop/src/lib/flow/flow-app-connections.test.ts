import { expect, it } from 'vitest';
import { connectSteps, validateFlowSteps } from './flow-structure';
import type { FlowStep } from '@/types';

it('allows condition branches to connect to an incomplete app draft', () => {
  const steps: FlowStep[] = [
    { id: 't', type: 'manual', params: { _out: 'c' } },
    { id: 'c', type: 'cond', params: { rec: 'region_1' } },
    { id: 'ce', type: 'condend', params: { back: 'c' } },
    { id: 'app', type: 'app', params: { operation: 'launch', identifier: '', _pendingLink: true } },
  ];
  const result = connectSteps(steps, 'c', 'app', 'then');
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error);
  expect(validateFlowSteps(result.steps)).toBeNull();
  expect(result.steps.find((step) => step.id === 'app')?.params?.identifier).toBe('');
  expect(new Set(result.steps.map((step) => step.id)).size).toBe(result.steps.length);
});
