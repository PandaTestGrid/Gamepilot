/** Persisted call avatar shared by the realtime and HTTP phone views. */
import type { ReactNode } from 'react';

import type { LiveVideoPhase } from '@/stores/liveVideo.store';
import { AiAvatarSwitch } from '../avatar/AiAvatarSwitch';
import { AiLiveAvatar } from '../avatar/AiLiveAvatar';
import { useAvatarCharacter } from '../avatar/use-avatar-character';

export function AiCallAvatar({
  phase,
  outputAnalyser = null,
}: {
  readonly phase: LiveVideoPhase;
  readonly outputAnalyser?: AnalyserNode | null;
}): ReactNode {
  const [character, setCharacter] = useAvatarCharacter();
  return (
    <>
      <AiAvatarSwitch value={character} onChange={setCharacter} />
      <AiLiveAvatar phase={phase} outputAnalyser={outputAnalyser} kind={character} />
    </>
  );
}
