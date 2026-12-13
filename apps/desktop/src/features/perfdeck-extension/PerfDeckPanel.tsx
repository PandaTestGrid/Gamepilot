import { lazy, Suspense, type ReactNode } from 'react';

/** Host view entry: uPlot and the panel stay out of the main bundle until opened. */
const PerfDeckApp = lazy(() => import('./PerfDeckApp').then((module) => ({ default: module.PerfDeckApp })));

interface PanelSdk {
  invoke(method: string, params?: Record<string, unknown>): Promise<unknown>;
}

export function PerfDeckPanel({ sdk }: { sdk: PanelSdk }): ReactNode {
  return (
    <Suspense fallback={null}>
      <PerfDeckApp sdk={sdk} />
    </Suspense>
  );
}
