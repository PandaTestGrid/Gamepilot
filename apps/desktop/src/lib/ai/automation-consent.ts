/** Automation screen/audio consent compatible with both supported consent call signatures. */
import { ensureEgressConsent, type EgressKind } from './egress-consent';
import { permissionAutoConfirms, type AgentToolPermission } from './agent-tool-permissions';

export function ensureAutomationConsent(baseUrl: string, kind: EgressKind, permission: AgentToolPermission, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  const ensure = ensureEgressConsent as unknown as (...args: unknown[]) => Promise<boolean>;
  // The legacy helper accepted signal in slot three; newer builds carry permission there.
  if (ensure.length === 3) {
    return permissionAutoConfirms(permission) ? Promise.resolve(true) : ensure(baseUrl, kind, signal);
  }
  return ensure(baseUrl, kind, permission, signal);
}
