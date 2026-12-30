// The shared recipe for two-option segmented controls (the review form's
// thumbs, the reviews filter). The track is `rounded-xl p-1` or
// `rounded-lg p-0.5` with `bg-gray-100 dark:bg-neutral-800`; the segments use
// these classes plus their own size and radius (the base has no radius, so
// it never conflicts with theirs).
export const SEGMENT_BASE =
  "inline-flex items-center justify-center gap-2 border border-transparent text-sm font-medium [-webkit-tap-highlight-color:transparent] transition-[color,background-color,box-shadow,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-shopstr-purple motion-safe:enabled:active:scale-[0.97] disabled:cursor-not-allowed disabled:opacity-50 dark:focus-visible:outline-shopstr-yellow";
export const SEGMENT_IDLE =
  "text-gray-500 hover:text-light-text dark:text-gray-400 dark:hover:text-dark-text";
// A selected segment that is not a rating, so neutral text instead of green
// or red.
export const SEGMENT_SELECTED =
  "bg-white text-light-text shadow-sm dark:bg-neutral-900 dark:text-dark-text";
