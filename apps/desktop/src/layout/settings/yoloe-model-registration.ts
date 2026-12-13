import { yoloInspectModel, yoloModels } from '@/lib/rpc';
import { messageOf } from '@/lib/errors';

/** Inspect existing weights serially; never infer their type from their filename. */
export async function readRegisteredYoloModels(
  onInspect: (name: string) => void,
  cancelled: () => boolean = () => false,
) {
  let models = await yoloModels();
  const errors: string[] = [];
  let changed = false;
  for (const name of models.models) {
    if (cancelled()) break;
    const detail = models.details?.[name];
    if (detail?.registered !== false && (detail?.modelType === 'prompt' || detail?.modelType === 'fixed')) continue;
    onInspect(name);
    try {
      const inspected = await yoloInspectModel(name);
      models = { ...models, details: { ...models.details, ...inspected.details } };
      changed = true;
    } catch (cause) {
      errors.push(`${name} 检查失败：${messageOf(cause)}`);
    }
  }
  return { models, error: errors.length ? errors.join('\n') : null, changed };
}
