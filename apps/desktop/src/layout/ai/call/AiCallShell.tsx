/** Shared phone-call layout: operations, avatar, transcript, controls and input. */
import type { ReactNode } from 'react';

import { AiLiveOperations } from './AiLiveOperations';

export function AiCallShell({
  testId,
  activity,
  feedback,
  statusLine,
  avatar,
  transcript,
  controls,
  composer,
}: {
  readonly testId: string;
  readonly activity: string | null;
  readonly feedback: string | null;
  readonly statusLine?: ReactNode;
  readonly avatar: ReactNode;
  readonly transcript: ReactNode;
  readonly controls: ReactNode;
  readonly composer: ReactNode;
}): ReactNode {
  return (
    <div className="min-h-0 flex-1 overflow-auto" data-testid={testId}>
      <div className="mx-auto flex h-full min-h-[300px] w-full max-w-[520px] flex-col [container-type:size]">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col px-3 pt-2">
          <AiLiveOperations activity={activity} feedback={feedback} />
          {statusLine}
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 py-2">{avatar}</div>
          <div className="h-[clamp(72px,28cqh,156px)] min-w-0 shrink-0">{transcript}</div>
        </div>
        <div className="flex min-h-0 min-w-0 shrink-0 flex-col gap-3 px-3 pt-2 pb-3">
          {controls}
          <div className="min-w-0">{composer}</div>
        </div>
      </div>
    </div>
  );
}
