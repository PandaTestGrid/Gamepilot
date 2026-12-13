import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  annotateVisionFrame,
  chatVisionFrame,
  type VisionAnnotationChatMessage,
} from '@/lib/ai/vision-annotation';
import type { YoloPreviewDet } from '@/lib/rpc';
import { messageOf } from '@/lib/errors';
import type { ReviewFrame } from './annotation-project';
import type { Snapshot } from './types';
import { annotationFrameKey } from './frame-identity';

/** 单帧人工对话标注：只在当前帧内多轮修改，不自动连续向云端发送画面。 */
export function useVisionAnnotation({
  deviceId,
  open,
  snapshot,
  liveFrame,
  classes,
  blocked,
  freeze,
  publish,
  onError,
  getCurrentDetections,
}: {
  deviceId: string;
  open: boolean;
  snapshot: Snapshot | null;
  liveFrame?: { imageUrl: string; resolution: readonly [number, number] };
  classes: readonly string[];
  blocked: boolean;
  freeze: (frame: Snapshot) => void;
  publish: (frame: ReviewFrame) => void;
  onError: (message: string | null) => void;
  getCurrentDetections?: (frame: Snapshot) => readonly YoloPreviewDet[];
}) {
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState('');
  const [goals, setGoals] = useState<Record<string, string>>({});
  const [questions, setQuestions] = useState<Record<string, boolean>>({});
  const [choices, setChoices] = useState<Record<string, readonly string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const pendingReply = useRef<{ key: string; index: number } | null>(null);
  const retryRequest = useRef<{
    key: string;
    instruction: string;
    target: Snapshot;
  } | null>(null);
  const [conversations, setConversations] = useState<Record<string, VisionAnnotationChatMessage[]>>({});
  const conversation = useRef<Record<string, VisionAnnotationChatMessage[]>>({});
  const current = useRef(snapshot);
  useLayoutEffect(() => {
    current.current = snapshot;
  }, [snapshot]);

  const finishReply = (status: 'stopped' | 'failed'): void => {
    const pending = pendingReply.current;
    if (!pending) return;
    const entries = [...(conversation.current[pending.key] ?? [])];
    const message = entries[pending.index];
    if (message?.status === 'streaming') {
      entries[pending.index] = { ...message, status };
      conversation.current = { ...conversation.current, [pending.key]: entries };
      setConversations(conversation.current);
    }
    pendingReply.current = null;
  };
  const stop = (): void => {
    controller.current?.abort();
    finishReply('stopped');
    controller.current = null;
    setBusy(false);
  };
  const classKey = JSON.stringify(classes);
  useEffect(
    () => () => {
      if (controller.current) {
        controller.current.abort();
        finishReply('stopped');
        controller.current = null;
        setBusy(false);
      }
    },
    [deviceId, open, classKey, blocked],
  );
  // 浏览切帧不取消请求：结果始终携带发起时冻结的帧来源。

  const frameKey = (frame: Snapshot | null): string => annotationFrameKey(deviceId, frame);
  const sessionKey = (frame: Snapshot | null): string =>
    JSON.stringify([deviceId, frame?.recordingId ?? 'images']);

  /** 人工多轮只回放人工对话；自动批量只留展示记录，不能污染之后的对话。 */
  const historyFor = (key: string): VisionAnnotationChatMessage[] =>
    (conversation.current[key] ?? []).filter((message) => !message.status && !message.auto);

  const execute = async ({
    instruction,
    retry = false,
    target: frozenTarget,
  }: {
    instruction?: string;
    retry?: boolean;
    target?: Snapshot;
  } = {}): Promise<void> => {
    if (controller.current || blocked || !open) return;
    const target =
      frozenTarget ??
      snapshot ??
      (liveFrame?.imageUrl
        ? {
            url: liveFrame.imageUrl,
            width: liveFrame.resolution[0],
            height: liveFrame.resolution[1],
          }
        : null);
    if (!target) {
      onError('当前没有可标注的画面');
      return;
    }
    if (instruction !== undefined && !instruction.trim()) return;
    if (instruction === undefined && !classes.length) {
      onError('请先添加要标注的类别');
      return;
    }
    const request = new AbortController();
    controller.current = request;
    setBusy(true);
    setProgress('正在读取当前画面…');
    onError(null);
    setError(null);
    try {
      let image = target.url;
      if (!image.startsWith('data:')) {
        const response = await fetch(image, { signal: request.signal });
        if (!response.ok) throw new Error('读取当前画面失败');
        const blob = await response.blob();
        image = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () =>
            typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('读取画面失败'));
          reader.onerror = () => reject(new Error('读取画面失败'));
          reader.readAsDataURL(blob);
        });
      }
      if (controller.current !== request || request.signal.aborted) return;
      const frozen = { ...target, url: image };
      // 图片读取期间用户已切换预览时，不把旧画面重新冻结到前台。
      if (frozenTarget === undefined && current.current?.url === snapshot?.url) freeze(frozen);
      const params = {
        image,
        imageSourceId: target.imageSourceId,
        width: target.width,
        height: target.height,
        classes,
        signal: request.signal,
        onProgress: (status: string): void => {
          if (controller.current === request && !request.signal.aborted) setProgress(status);
        },
      };
      const key = frameKey(frozen);
      const chatKey = sessionKey(frozen);
      const history = historyFor(chatKey);
      if (retry && history.at(-1)?.role === 'user' && history.at(-1)?.content === instruction?.trim()) {
        history.pop();
      }
      if (instruction !== undefined) {
        setGoals((values) => (values[chatKey] ? values : { ...values, [chatKey]: instruction.trim() }));
        setQuestions((values) => ({ ...values, [key]: false }));
        if (!retry) {
          const entries = conversation.current[chatKey] ?? [];
          conversation.current = {
            ...conversation.current,
            [chatKey]: [
              ...entries,
              {
                role: 'user',
                content: instruction.trim(),
                ...(target.frameIndex !== undefined ? { frameIndex: target.frameIndex } : {}),
              },
            ],
          };
          setConversations(conversation.current);
        }
      }
      if (instruction !== undefined) {
        retryRequest.current = { key: chatKey, instruction, target: frozen };
        const entries = conversation.current[chatKey] ?? [];
        pendingReply.current = { key: chatKey, index: entries.length };
        conversation.current = {
          ...conversation.current,
          [chatKey]: [
            ...entries,
            {
              role: 'assistant',
              content: '',
              status: 'streaming',
              ...(target.frameIndex !== undefined ? { frameIndex: target.frameIndex } : {}),
            },
          ],
        };
        setConversations(conversation.current);
      }
      const response =
        instruction !== undefined
          ? await chatVisionFrame({
              ...params,
              onReply: (text: string): void => {
                const pending = pendingReply.current;
                if (controller.current !== request || request.signal.aborted || !pending) return;
                const entries = [...(conversation.current[pending.key] ?? [])];
                entries[pending.index] = { ...entries[pending.index]!, content: text };
                conversation.current = { ...conversation.current, [pending.key]: entries };
                setConversations(conversation.current);
              },
              instruction: instruction.trim(),
              history,
              currentDetections: getCurrentDetections?.(frozen) ?? [],
            })
          : null;
      const dets = response?.detections ?? (await annotateVisionFrame(params));
      if (controller.current !== request || request.signal.aborted) return;
      if (response) {
        const entries = [...(conversation.current[chatKey] ?? [])];
        const message: VisionAnnotationChatMessage = {
          role: 'assistant',
          content: response.reply,
          ...(target.frameIndex !== undefined ? { frameIndex: target.frameIndex } : {}),
        };
        if (pendingReply.current) entries[pendingReply.current.index] = message;
        else entries.push(message);
        pendingReply.current = null;
        retryRequest.current = null;
        conversation.current = { ...conversation.current, [chatKey]: entries };
        setConversations(conversation.current);
      }
      setChoices((values) => ({
        ...values,
        [key]: response?.needsClarification ? (response.choices ?? []) : [],
      }));
      setQuestions((values) => ({ ...values, [key]: response?.needsClarification === true }));
      if (response?.needsClarification) return;
      const result: ReviewFrame = {
        targetId: crypto.randomUUID(),
        image,
        imageSourceId: target.imageSourceId,
        width: target.width,
        height: target.height,
        dets,
        ...(target.recordingId !== undefined ? { recordingId: target.recordingId } : {}),
        ...(target.frameIndex !== undefined ? { index: target.frameIndex } : {}),
      };
      publish(result);
    } catch (error) {
      if (controller.current === request && !request.signal.aborted) {
        finishReply('failed');
        setError(messageOf(error));
        onError(messageOf(error));
      }
    } finally {
      if (controller.current === request) {
        controller.current = null;
        setBusy(false);
      }
    }
  };

  /** 追加只用于展示的会话记录（自动批量用），不改写人工对话历史。 */
  const appendMessage = (message: VisionAnnotationChatMessage): void => {
    const key = sessionKey(snapshot);
    const entries = [...(conversation.current[key] ?? []), message];
    conversation.current = { ...conversation.current, [key]: entries };
    setConversations(conversation.current);
  };

  /** 把当前会话的任务固定成最新指令（批量标注的「目标」行）。 */
  const noteTask = (text: string): void => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const key = sessionKey(snapshot);
    setGoals((values) => ({ ...values, [key]: trimmed }));
  };

  return {
    busy,
    progress: busy ? progress : '',
    goal: goals[sessionKey(snapshot)] ?? '',
    awaitingAnswer: questions[frameKey(snapshot)] ?? false,
    choices: questions[frameKey(snapshot)] ? (choices[frameKey(snapshot)] ?? []) : [],
    stop,
    run: (): Promise<void> => execute(),
    canRun: Boolean((snapshot || liveFrame?.imageUrl) && !blocked && open),
    messages: conversations[sessionKey(snapshot)] ?? [],
    error,
    retry: (): Promise<void> => {
      const last = retryRequest.current;
      if (!last || last.key !== sessionKey(snapshot)) return Promise.resolve();
      return execute({ instruction: last.instruction, retry: true, target: last.target });
    },
    send: (instruction: string) => execute({ instruction }),
    appendMessage,
    noteTask,
    newSession: (): void => {
      stop();
      retryRequest.current = null;
      const next = { ...conversation.current };
      delete next[sessionKey(snapshot)];
      conversation.current = next;
      setConversations(next);
      setGoals((values) => ({ ...values, [sessionKey(snapshot)]: '' }));
      setQuestions((values) => ({ ...values, [frameKey(snapshot)]: false }));
      setError(null);
      onError(null);
    },
  };
}
