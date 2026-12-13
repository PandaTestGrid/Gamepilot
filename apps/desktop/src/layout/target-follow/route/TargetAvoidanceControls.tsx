/** Follow-only avoidance setting; depth preview owns its independent panel. */
export function TargetAvoidanceControls({ enabled, locked, onEnabledChange }: {
  readonly enabled: boolean;
  readonly locked: boolean;
  readonly onEnabledChange: (enabled: boolean) => void;
}) {
  return <section aria-label="深度避障" className="border-b border-line bg-canvas px-2 py-1.5"><label className="flex min-h-6 items-center gap-2 text-dim has-disabled:opacity-40"><input type="checkbox" checked={enabled} disabled={locked} onChange={event => onEnabledChange(event.target.checked)} className="accent-brand" />跟随时使用避障</label></section>;
}
