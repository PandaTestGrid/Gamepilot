/** Bounds a read without pretending to cancel an engine operation already in progress. */
export const TRAINING_LOAD_TIMEOUT_MS = 30_000;

export async function trainingRead<T>(request: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      request,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('读取数据集超时，请检查引擎连接后重试')), TRAINING_LOAD_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
