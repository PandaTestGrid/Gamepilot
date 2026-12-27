interface Bridge {
  invoke: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
}

export function fridaCall<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const value = (window as unknown as { gamepilot?: Bridge }).gamepilot;
  if (!value) return Promise.reject(new Error('扩展宿主桥不可用'));
  return value.invoke(method, params) as Promise<T>;
}

export function fridaError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

interface Job<T> {
  jobId: string;
  kind: string;
  state: 'running' | 'done' | 'error';
  result: T | null;
  error: string | null;
}

export async function callFridaJob<T>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const started = await fridaCall<{ jobId: string }>(method, { ...params, async: true });
  for (;;) {
    await new Promise((resolve) => window.setTimeout(resolve, 150));
    const job = await fridaCall<Job<T>>('job.status', { jobId: started.jobId });
    if (job.state === 'done') return job.result as T;
    if (job.state === 'error') throw new Error(job.error ?? 'Frida 任务失败');
  }
}
