/** The running engine can predate a hot-reloaded frontend. Check its catalog, not the files on disk. */
import { aiSttLocalStatus } from '@/lib/rpc';
import { LOCAL_STT_MODEL } from './config';

const OLD_ENGINE = '你的字幕不可用，请重启 GamePilot 更新语音引擎';
const NO_RUNTIME = '你的字幕不可用，缺少本地语音识别组件';
const NO_MODEL = '你的字幕不可用，请在「设置 → 语音」下载 SenseVoiceSmall';

export async function checkLiveCaptions(): Promise<string | null> {
  const status = await aiSttLocalStatus();
  const model = status.models.find((item) => item.spec === LOCAL_STT_MODEL);
  if (!model) return OLD_ENGINE;
  if (!status.runtimeAvailable) return NO_RUNTIME;
  if (!model.installed) return NO_MODEL;
  return null;
}

/** Only persistent configuration errors disable local recognition for the rest of this call. */
export function unavailableCaptionReason(cause: unknown): string | null {
  const message = cause instanceof Error ? cause.message : String(cause);
  if (message.includes('未知的本地语音模型')) return OLD_ENGINE;
  if (message.includes('语音识别组件未安装')) return NO_RUNTIME;
  if (message.includes('未下载') || message.includes('校验失败')) return NO_MODEL;
  return null;
}
