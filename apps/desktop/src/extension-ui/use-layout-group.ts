import { useGroupRef, type Layout, type LayoutChangedMeta } from 'react-resizable-panels';

/** Standalone UI shim: no host localStorage access inside the isolated WebView. */
export function useLayoutGroup(_spec: unknown): {
  defaultLayout: Layout | undefined;
  onLayoutChanged: (layout: Layout, meta: LayoutChangedMeta) => void;
  groupRef: ReturnType<typeof useGroupRef>;
} {
  return {
    defaultLayout: undefined,
    onLayoutChanged: () => undefined,
    groupRef: useGroupRef(),
  };
}
