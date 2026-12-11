/** Every delay the app keeps, in ms: one place, read by the app and by its tests alike. */

/** A change is saved once edits pause this long. */
export const SAVE_DELAY = 400
/** A view moved and left alone is saved this often. */
export const VIEW_SAVE_EVERY = 1500
/** How long the saved canvas may take to load before the store counts as stuck. */
export const STORE_PATIENCE = 3000
/** How long titles wait for their font before they are measured in a fallback. */
export const FONT_PATIENCE = 1500
/** A press held this long, without moving, selects. */
export const LONG_PRESS = 430
/** Two taps this close together are a double tap. */
export const DOUBLE_TAP = 400
/** How long a new node takes to grow in. */
export const BORN = 380
