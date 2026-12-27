/** Typed goals/control commands go to the realtime fast brain, never to background Agent. */
import { currentDualBrainGoal, noteDualBrainCaption, suspendDualBrainGoal } from './dual-brain';
import { taskCommand, type LiveTaskRunner } from './live-task-runner';
import { liveVideoInstruction, liveVideoInterrupt } from '@/lib/rpc';

export async function submitLiveAutomationInput(input: {
  readonly sessionId: string;
  readonly text: string;
  readonly runner: LiveTaskRunner;
  readonly current: () => boolean;
  readonly interruptOutput: () => void;
  readonly report: (activity: string | null, feedback: string | null) => void;
}): Promise<void> {
  const op = taskCommand(input.text);
  if (op === 'status') { input.report(input.runner.heldLabel, '快慢脑通话中'); return; }
  suspendDualBrainGoal();
  input.interruptOutput();
  await input.runner.stopAndDrain(op === 'pause' || op === 'stop' ? '已暂停' : '正在更新目标');
  if (!input.current()) return;
  await liveVideoInterrupt(input.sessionId);
  if (!input.current()) return;
  if (op === 'pause' || op === 'stop') { input.report(null, '已暂停'); return; }
  const text = op === 'resume' ? currentDualBrainGoal() : input.text;
  if (!text.trim()) { input.report(null, '没有可继续的目标'); return; }
  try {
    await liveVideoInstruction(input.sessionId, text);
    if (!input.current()) return;
    input.runner.acceptInstruction();
    noteDualBrainCaption({ text, final: true });
  } catch (error) {
    suspendDualBrainGoal();
    await input.runner.stopAndDrain('目标投递失败，保持暂停');
    throw error;
  }
}
