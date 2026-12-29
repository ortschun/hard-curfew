import type { AiDifficulty, Team } from '../game/types';

/** Faction crests, matching the holograms over each HQ. They take the current text colour. */
export const EMBLEM: Record<Team, string> = {
  // Metro Tactical: chevrons inside a broken ring
  blue: `<svg class="emblem" viewBox="0 0 64 64" aria-hidden="true">
    <path d="M37.2 6.5A26 26 0 0 1 56.6 40.4M51.7 49A26 26 0 0 1 12.3 49M7.4 40.4A26 26 0 0 1 26.8 6.5" fill="none" stroke="currentColor" stroke-width="4.5"/>
    <path d="M32 17 47 28.5v6.5L32 23.5 17 35v-6.5ZM32 30 47 41.5v6.5L32 36.5 17 48v-6.5Z" fill="currentColor"/>
  </svg>`,
  // NULL SAINT: a halo split over a vertical slit eye
  red: `<svg class="emblem" viewBox="0 0 64 64" aria-hidden="true">
    <path d="M24 7.3A26 26 0 0 0 24 56.7M40 7.3A26 26 0 0 1 40 56.7" fill="none" stroke="currentColor" stroke-width="4.5"/>
    <path d="M32 3Q50 32 32 61Q14 32 32 3Z" fill="currentColor" fill-opacity=".28" stroke="currentColor" stroke-width="2"/>
    <path d="M32 12Q38 32 32 52Q26 32 32 12Z" fill="currentColor"/>
  </svg>`,
};

/** The rival's eye: half shut for Rookie, wide open for Veteran. */
export const EYE: Record<AiDifficulty, string> = {
  rookie: eye('M4 21Q32 15 60 21Q32 45 4 21Z', 'M2 21Q32 13 62 21M8 13Q32 6 56 13'),
  veteran: eye('M4 20Q32-7 60 20Q32 47 4 20Z', 'M4 20Q32-7 60 20Q32 47 4 20Z'),
};

function eye(opening: string, lids: string): string {
  const id = `eye-${lids.length}`;
  return `<svg class="eye" viewBox="0 0 64 40" aria-hidden="true">
    <clipPath id="${id}"><path d="${opening}"/></clipPath>
    <g clip-path="url(#${id})">
      <path d="M0 0H64V40H0Z" fill="#2a0508"/>
      <circle cx="32" cy="20" r="12.5" fill="#ff2e4c"/>
      <circle cx="32" cy="20" r="8" fill="#ff8a3c"/>
      <path d="M32 6Q36 20 32 34Q28 20 32 6Z" fill="#14020a"/>
    </g>
    <path d="${lids}" fill="none" stroke="#ff2e4c" stroke-width="2.5" stroke-linecap="round"/>
  </svg>`;
}

/** Wins as five-bar gates; past two gates the number is easier to read than the scratches. */
export function tally(wins: number): string {
  if (!wins) return '';
  if (wins > 10) return `<span class="tally-count">×${wins}</span>`;
  let d = '';
  for (let i = 0; i < wins; i++) {
    const gate = Math.floor(i / 5) * 30;
    d += i % 5 === 4 ? `M${gate} 15 ${gate + 23} 3` : `M${gate + 3 + (i % 5) * 5.5} 1V17`;
  }
  const width = Math.floor((wins - 1) / 5) * 30 + 24;
  return `<svg class="tally" viewBox="0 0 ${width} 18" style="width:${width}px" role="img" aria-label="${wins} won"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2.2"/></svg>`;
}

/** Letterforms drawn as strokes on a 66 x 100 cell (W is wider), so the wordmark looks the same on every machine. */
const LETTERS: Record<string, string> = {
  H: 'M10 0V100M56 0V100M10 50H56',
  A: 'M10 100V27L27 10H39L56 27V100M10 64H56',
  R: 'M10 100V10H40L56 26V39L41 54H10M33 54 56 79V100',
  D: 'M10 10H37L56 29V71L37 90H10Z',
  C: 'M56 33V27L39 10H27L10 27V73L27 90H39L56 73V67',
  U: 'M10 0V73L27 90H39L56 73V0',
  F: 'M56 10H10V100M10 50H47',
  E: 'M56 10H10V90H56M10 50H49',
  W: 'M10 0V74L25 90H30L44 75L58 90H63L78 74V0M44 80V32',
};

function word(text: string, y: number): string {
  let x = 0;
  return [...text].map((letter) => {
    const glyph = `<path transform="translate(${x} ${y})" d="${LETTERS[letter]}"/>`;
    x += (letter === 'W' ? 88 : 66) + 12;
    return glyph;
  }).join('');
}

/** HARD over CURFEW, cut in two by the curfew line. The half below the cut has slipped sideways. */
export const WORDMARK = `
  <svg class="wordmark" viewBox="0 0 478 216" role="img" aria-label="HARD CURFEW">
    <defs>
      <g id="wm" fill="none" stroke="#f2f7ff" stroke-width="20" stroke-miterlimit="8">${word('HARD', 0)}${word('CURFEW', 116)}</g>
      <clipPath id="wm-top"><path d="M-10-10H500V172H-10Z"/></clipPath>
      <clipPath id="wm-low"><path d="M-10 177H500V230H-10Z"/></clipPath>
      <linearGradient id="wm-line" gradientUnits="userSpaceOnUse" x1="-80" x2="860" y1="0" y2="0">
        <stop offset="0" stop-color="#00d8ff"/><stop offset=".5" stop-color="#fff"/><stop offset=".72" stop-color="#ff2e4c"/><stop offset="1" stop-color="#ff2e4c" stop-opacity="0"/>
      </linearGradient>
    </defs>
    <use href="#wm" clip-path="url(#wm-top)"/>
    <g transform="translate(9 0)"><use href="#wm" clip-path="url(#wm-low)"/></g>
    <path class="cut" d="M-80 173.3H860V175.7H-80Z" fill="url(#wm-line)"/>
  </svg>`;
