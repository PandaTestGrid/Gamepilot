/** Persisted call avatar choice; cat stays the default and pilot is explicit. */
import { useCallback, useState } from 'react';

import type { AvatarCharacter } from '@/lib/avatar/types';

export const AVATAR_CHARACTER_STORAGE_KEY = 'gamepilot.ai-avatar-character.v1';

function readCharacter(): AvatarCharacter {
  if (typeof window === 'undefined') return 'cat';
  try {
    return window.localStorage.getItem(AVATAR_CHARACTER_STORAGE_KEY) === 'pilot' ? 'pilot' : 'cat';
  } catch {
    return 'cat';
  }
}

export function useAvatarCharacter(): readonly [AvatarCharacter, (next: AvatarCharacter) => void] {
  const [character, setCharacter] = useState<AvatarCharacter>(readCharacter);
  const select = useCallback((next: AvatarCharacter) => {
    setCharacter(next);
    try {
      window.localStorage.setItem(AVATAR_CHARACTER_STORAGE_KEY, next);
    } catch {
      // Optional preference; switching still works for the current call.
    }
  }, []);
  return [character, select] as const;
}
