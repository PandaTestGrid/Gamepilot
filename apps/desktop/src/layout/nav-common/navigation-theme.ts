/** 地图与目标跟随工作区共用的样式：只用应用主题 token，不写死颜色。 */
export const NAV_BORDER = 'border-line';
export const NAV_PANEL = 'bg-panel';
export const NAV_BAR = 'bg-panel';
export const NAV_ACCENT_TEXT = 'text-dim';
export const NAV_DIM = 'text-dim';
export const NAV_FIELD =
  'h-7 rounded-sm border border-line bg-canvas px-2 text-badge text-fg outline-none placeholder:text-faint focus:border-brand';
/** Shared target inspector rhythm, matching the existing direction module. */
export const NAV_INSPECTOR_HEADER = 'flex h-10 items-center gap-2 border-b border-line px-3 text-dim';
export const NAV_INSPECTOR_DISCLOSURE = 'flex min-h-9 cursor-pointer list-none items-center gap-2 px-3 text-dim hover:bg-raised focus-visible:outline-2 focus-visible:outline-brand [&::-webkit-details-marker]:hidden';
export const NAV_INSPECTOR_BODY = 'flex flex-col gap-2 px-3 pb-3 pt-2';
export const NAV_BUTTON =
  'h-7 rounded-sm border border-line bg-raised px-3 text-badge text-fg hover:bg-active focus-visible:outline-2 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-40';
