/** Project browsers follow the workspace tree's compact rows and quiet selection. */
import { LIST_ROW } from '@/features/library/workspace/constants';

export const PROJECT_LIST_HEADER = '@container flex h-7 shrink-0 items-center gap-1 overflow-hidden border-b border-line px-2';
export const PROJECT_LIST_BODY = 'min-h-0 flex-1 overflow-y-auto py-1';
export const PROJECT_LIST_ADD = 'ml-1 flex h-5 shrink-0 items-center gap-1 rounded-sm border border-line px-1.5 text-badge text-dim hover:bg-raised hover:text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40';
export const PROJECT_LIST_ROW = `${LIST_ROW} text-dim hover:bg-raised focus-visible:-outline-offset-1 focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:opacity-40`;
