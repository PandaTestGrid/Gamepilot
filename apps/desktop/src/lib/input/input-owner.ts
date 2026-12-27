export type InputRole = 'manual' | 'agent';

export function createInputOwner(role: InputRole = 'manual'): string {
  return `${role}:${crypto.randomUUID()}`;
}
