/** Process-unique ids for overlay actions; multiple overlay WebViews share one channel. */
const prefix = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
let sequence = 0;

export function nextVoiceHudActionId(): string {
  sequence += 1;
  return `voice-hud-${prefix}-${sequence}`;
}
