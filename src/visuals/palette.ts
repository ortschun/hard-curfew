import * as THREE from 'three';
import type { Owner } from '../game/types';

export interface TeamPalette {
  /** Main armour paint */
  paint: THREE.Color;
  /** Secondary stripe / plate paint */
  trim: THREE.Color;
  /** Bare structural metal */
  metal: THREE.Color;
  /** Emissive accent (linear, not intensity-scaled) */
  glow: THREE.Color;
  /** Second emissive accent, used for gradients and sparks */
  glow2: THREE.Color;
}

const c = (hex: number) => new THREE.Color(hex);

export const TEAMS: Record<Owner, TeamPalette> = {
  blue: { paint: c(0x1c55c0), trim: c(0xc4d2e4), metal: c(0x4a5464), glow: c(0x00d8ff), glow2: c(0x38e4ff) },
  red: { paint: c(0xa80c1c), trim: c(0x35303a), metal: c(0x3e3842), glow: c(0xff2e4c), glow2: c(0xff7a18) },
  // Unclaimed ground stays dim on purpose, so the two teams own all the bright colour.
  neutral: { paint: c(0x6e6656), trim: c(0x9c8452), metal: c(0x4a4c52), glow: c(0x5e4520), glow2: c(0xffc860) },
};

export const CANAL_GLOW = c(0x0fe0c8);

export const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
/** Frame-rate independent exponential approach factor. */
export const damp = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);

/** Small deterministic PRNG so the city looks identical on every load. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
