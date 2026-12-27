export function useEngineStore<T>(selector: (state: { restart: () => Promise<void> }) => T): T {
  return selector({
    restart: async () => {
      const bridge = (window as unknown as {
        gamepilot?: { invoke?: (method: string, params?: Record<string, unknown>) => Promise<unknown> };
      }).gamepilot;
      try {
        await bridge?.invoke?.('engine.call', { method: 'engine.ping', params: {} });
      } catch {
        /* 无宿主时静默 */
      }
    },
  });
}
