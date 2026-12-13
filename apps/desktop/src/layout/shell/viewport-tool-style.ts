/** Opt-in floating chrome for navigation viewports; never changes shared button defaults. */
export const VIEWPORT_TOOL_GROUP = 'rounded-full border border-line/70 bg-panel/75 p-0.5 backdrop-blur-sm';

export const VIEWPORT_TOOL_BUTTON =
  'flex size-5 shrink-0 items-center justify-center rounded-full text-[10px] [&_svg]:size-3 border border-transparent bg-transparent text-dim hover:bg-fg/10 hover:text-fg focus-visible:outline focus-visible:outline-1 focus-visible:outline-brand disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent';

/** Solid fill so the pressed state reads at 20px; `!` beats the transparent base regardless of CSS order. */
export const VIEWPORT_TOOL_BUTTON_ON = '!bg-brand !text-canvas hover:!bg-brand/85 hover:!text-canvas';

/** Existing GhostButtons keep their contents, state classes and event handlers. */
export const VIEWPORT_TOOL_DESCENDANTS =
  '[&_svg]:size-3 [&_button:not([role=dialog]_button,[role=menu]_button)]:text-[10px] [&_button:not([role=dialog]_button,[role=menu]_button)]:px-1 [&_button:not([role=dialog]_button,[role=menu]_button)]:gap-0.5 [&_button:not([role=dialog]_button,[role=menu]_button)]:h-5 [&_button:not([role=dialog]_button,[role=menu]_button)]:rounded-full [&_button:not([role=dialog]_button,[role=menu]_button)]:border-transparent [&_button:not([role=dialog]_button,[role=menu]_button)]:bg-transparent [&_button:not([role=dialog]_button,[role=menu]_button)]:ring-0 [&_button:hover:not(:disabled):not([role=dialog]_button,[role=menu]_button)]:bg-fg/10 [&_button.bg-active:not([role=dialog]_button,[role=menu]_button)]:bg-brand/15 [&_button.bg-active:not([role=dialog]_button,[role=menu]_button)]:text-brand [&_button[aria-pressed=true]]:bg-brand [&_button[aria-pressed=true]]:text-canvas [&_button:focus-visible]:outline [&_button:focus-visible]:outline-1 [&_button:focus-visible]:outline-brand';
