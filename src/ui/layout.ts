/**
 * Where the HUD covers the world, in CSS pixels. styles.css draws these boxes and
 * visuals/markers.ts keeps objective labels out of them, so change both together.
 */
export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const MISSION_CARD: Box = { left: 0, top: 0, right: 374, bottom: 312 };
/** The announcement's width follows its text, so its whole band is reserved. One line, in windows 1024 px and wider. */
export const BANNER_BOTTOM = 113;
/** Seconds the announcement takes to fade once its text is gone. */
export const BANNER_FADE = 0.25;
/** Centred on the threatened player's half. */
export const BREACH_BADGE = { width: 250, top: 124, bottom: 184 };
/** HQ threat above which the curfew lines start to close. */
export const BREACH_AT = 0.25;
