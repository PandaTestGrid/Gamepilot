interface Bridge {
  invoke: (method: string, params?: Record<string, unknown>) => Promise<unknown>;
}

function bridge(): Bridge {
  const value = (window as unknown as { gamepilot?: Bridge }).gamepilot;
  if (!value) throw new Error('扩展宿主桥不可用');
  return value;
}

export function memoryCall<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  return bridge().invoke(method, params) as Promise<T>;
}

interface JobStatus<T> {
  jobId: string;
  kind: string;
  state: 'running' | 'done' | 'error';
  result: T | null;
  error: string | null;
}

/** 长操作在扩展进程里排队执行，RPC 立即返回，前端轮询结果。 */
export async function callJob<T>(
  method: string,
  params: Record<string, unknown> = {},
): Promise<T> {
  const started = await memoryCall<{ jobId: string }>(method, { ...params, async: true });
  for (;;) {
    await new Promise((resolve) => window.setTimeout(resolve, 150));
    const job = await memoryCall<JobStatus<T>>('job.status', { jobId: started.jobId });
    if (job.state === 'done') return job.result as T;
    if (job.state === 'error') throw new Error(job.error ?? '任务失败');
  }
}

export function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
