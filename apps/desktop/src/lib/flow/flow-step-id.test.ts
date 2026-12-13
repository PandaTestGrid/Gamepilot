import { afterEach, describe, expect, it, vi } from 'vitest';

import { createStepIdFactory, newStepId } from './flow-step-id';
import { appendPaletteModule, insertPaletteModuleAfter } from './flow-palette-insert';
import { flowEdges, linearizeFlow } from './flow-edge-model';
import { migrateFlowSteps, validateFlowSteps } from './flow-structure';
import { wrapSelectionInLoop } from './flow-wrap-loop';
import type { PaletteModule } from './flow-step-meta';
import type { FlowStep } from '@/types';

const collisionId = 's_1c278a6b131d4d5c';
const moduleOf = (type: string): PaletteModule => ({ type, label: type, hint: '', defaultParams: {} });
const trigger: FlowStep = { id: collisionId, type: 'manual', params: {} };
const assertUnique = (steps: readonly FlowStep[]): void => {
  expect(new Set(steps.map((step) => step.id)).size).toBe(steps.length);
  expect(validateFlowSteps(steps)).toBeNull();
};

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function repeatEntropy(): void {
  vi.stubGlobal('crypto', { randomUUID: () => '1c278a6b-131d-4d5c-8000-000000000000' });
  vi.spyOn(Date, 'now').mockReturnValue(1234);
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
}

describe('flow-scoped step IDs', () => {
  it('reserves existing and newly allocated IDs even with a repeated UUID', () => {
    repeatEntropy();
    const allocate = createStepIdFactory([trigger, { id: `${collisionId}_1` }]);
    const ids = Array.from({ length: 30 }, () => allocate());
    expect(new Set(ids).size).toBe(30);
    expect(ids).not.toContain(collisionId);
    expect(ids).not.toContain(`${collisionId}_1`);
  });

  it('fallback stays unique when the timestamp and random source are frozen', () => {
    repeatEntropy();
    vi.stubGlobal('crypto', undefined);
    const ids = Array.from({ length: 50 }, () => newStepId());
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(['cond', 'loop', 'parallel', 'app'])('adds %s and structural marks without stealing existing IDs', (type) => {
    repeatEntropy();
    const first = appendPaletteModule([trigger], moduleOf(type))!;
    const second = appendPaletteModule(first.steps, moduleOf(type))!;
    assertUnique(second.steps);
    expect(second.steps[0]).toEqual(trigger);
    for (const step of second.steps) {
      if (step.type === 'condend' || step.type === 'loopend') {
        expect(second.steps.some((head) => head.id === step.params?.back)).toBe(true);
      }
    }
  });

  it('shares reservations with an automatically created trigger', () => {
    repeatEntropy();
    assertUnique(appendPaletteModule([], moduleOf('parallel'))!.steps);
  });

  it('condition and app additions remain connectable under collisions', () => {
    repeatEntropy();
    const cond = insertPaletteModuleAfter([trigger], trigger.id, moduleOf('cond'));
    expect(cond.ok).toBe(true);
    if (!cond.ok) return;
    const app = insertPaletteModuleAfter(cond.steps, cond.primaryId, moduleOf('app'), 'then');
    expect(app.ok).toBe(true);
    if (!app.ok) return;
    assertUnique(app.steps);
    expect(flowEdges(app.steps)).toContainEqual({ source: cond.primaryId, sourceHandle: 'then', target: app.primaryId });
  });

  it('linearization reserves IDs for synthetic condition marks', () => {
    repeatEntropy();
    const steps: FlowStep[] = [trigger, { id: 'c', type: 'cond', params: {} }, { id: 'a', type: 'app', params: {} }];
    const result = linearizeFlow(steps, [
      { source: trigger.id, sourceHandle: 'out', target: 'c' },
      { source: 'c', sourceHandle: 'else', target: 'a' },
    ]);
    expect(result.ok).toBe(true);
    if (result.ok) assertUnique(result.steps);
  });

  it('loop wrapping reserves both new IDs against the original flow', () => {
    repeatEntropy();
    const result = wrapSelectionInLoop([trigger, { id: 'a', type: 'app', params: {} }], ['a']);
    expect(result.ok).toBe(true);
    if (result.ok) assertUnique(result.steps);
  });

  it('repairs copied duplicate IDs without stealing later IDs and is idempotent', () => {
    repeatEntropy();
    const original: FlowStep[] = [trigger, { id: 'copy', type: 'app' }, { id: 'copy', type: 'app' }, { id: `${collisionId}_1`, type: 'app' }];
    const repaired = migrateFlowSteps(original);
    assertUnique(repaired);
    expect(repaired.at(-1)?.id).toBe(`${collisionId}_1`);
    expect(original[2]?.id).toBe('copy');
    expect(migrateFlowSteps(repaired)).toEqual(repaired);
  });
});
