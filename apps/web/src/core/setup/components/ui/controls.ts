/** Class strings of the Setup controls (tokens only, 36 px on desktop, 44 px on a phone). */
export const setupBtn =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-border-subtle bg-surface px-3 py-1 text-sm font-semibold text-text-main transition-colors hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-9';
export const setupBtnPrimary =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-primary px-3 py-1 text-sm font-semibold text-surface shadow-sm transition-colors hover:opacity-90 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted disabled:opacity-100 disabled:shadow-none sm:min-h-9';
export const setupInput =
  'setup-select min-h-11 w-full rounded-lg border border-border-subtle bg-surface px-3 py-1 text-sm text-text-main placeholder:text-text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary aria-[invalid=true]:border-status-danger disabled:cursor-not-allowed disabled:bg-surface-alt disabled:text-text-muted sm:min-h-9';
/** Square button with only an icon (give it an `aria-label`). */
export const setupIconBtn =
  'inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-border-subtle bg-surface text-text-main transition-colors hover:bg-surface-alt focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40 sm:size-9';
/** `<label>` that wraps its control: the name over the field. */
export const setupLabel = 'flex min-w-0 flex-col gap-1 text-sm font-semibold text-text-main';
const panelBtn =
  'inline-flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-panel-fg disabled:cursor-not-allowed disabled:opacity-60 sm:min-h-10';
/** Buttons on the navy panel: at most one is the main one (gold). */
export const setupPanelBtn = `${panelBtn} bg-panel-line text-panel-fg`;
export const setupPanelBtnMain = `${panelBtn} bg-panel-accent text-primary`;
