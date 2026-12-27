/** Semantic avatar phases shared by the call UI and the renderer. */
export type AvatarPhase =
  | 'idle'
  | 'connecting'
  | 'queued'
  | 'listening'
  | 'speaking'
  | 'acting'
  | 'error';

/** Selectable call avatar; pilot stays static while cat uses the Live2D mascot. */
export type AvatarCharacter = 'pilot' | 'cat';
