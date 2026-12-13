/** Step IDs are opaque; reserve against the whole input flow and every ID allocated in a mutation. */
let stepIdSequence = 0;

export function newStepId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return `s_${uuid.replaceAll('-', '').slice(0, 16)}`;
  stepIdSequence += 1;
  return `s_${Date.now().toString(36)}_${stepIdSequence.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** A repeated UUID/clock/random source must not create duplicates or make allocation loop forever. */
export function createStepIdFactory(steps: readonly { readonly id: string }[]): () => string {
  const reserved = new Set(steps.map((step) => String(step.id ?? '').trim()));
  let suffix = 0;
  return () => {
    const candidate = newStepId();
    let id = candidate;
    while (reserved.has(id)) {
      suffix += 1;
      id = `${candidate}_${suffix.toString(36)}`;
    }
    reserved.add(id);
    return id;
  };
}
