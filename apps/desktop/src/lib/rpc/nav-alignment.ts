import { rpc } from './transport';
import type { TargetFollowConfig } from './nav-target';
export interface AlignmentConfig { readonly deviceId: string; readonly mapId: string; readonly target: readonly [number, number]; readonly joystick: TargetFollowConfig['joystick']; readonly camera: NonNullable<TargetFollowConfig['camera']> }
export interface AlignmentSnapshot { readonly runId: string; readonly active: boolean; readonly state: string; readonly error: string | null; readonly heading?: number | null; readonly targetBearing?: number | null; readonly angleError?: number | null }
export const startAlignment = (config: AlignmentConfig): Promise<AlignmentSnapshot> => rpc('nav.alignment.start', { ...config });
export const statusAlignment = (runId: string): Promise<AlignmentSnapshot> => rpc('nav.alignment.status', { runId });
export const stopAlignment = (runId: string): Promise<AlignmentSnapshot> => rpc('nav.alignment.stop', { runId });
