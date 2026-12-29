import * as THREE from 'three';
import type { Team } from '../game/types';
import { GLOW, Kit, METAL, PAINT, TRIM, type PartOpts } from './kit';
import { glowShader, type ArmorMaterial } from './materials';
import { clamp, damp, lerp, smooth } from './palette';

// Leg proportions, shared by the geometry and the IK below.
const UPPER = 1.35;
const LOWER = 1.5;
const ANKLE = 0.36;
const HIP_X = 0.98;
const HIP_WALK = 2.62;
const HIP_HOVER = 1.0;

/** Everything the chassis needs to know to strike one frame's pose. */
export interface MechPose {
  /** Raw transform progress, 0 walker to 1 hover, and two eased versions of it. */
  t: number;
  fold: number;
  deploy: number;
  /** Stride strength 0..1 and its phase. */
  amp: number;
  cycle: number;
  /** Aim direction relative to the legs or hull. */
  twist: number;
  kick: number;
  flash: number;
  thrust: number;
  time: number;
  dt: number;
  phase: number;
  strobe: readonly [THREE.Color, THREE.Color];
}

type Outline = readonly (readonly [number, number])[];

const DARK = 0x8c8c8c;
const PALE = 0xffffff;
const BACK = -Math.PI / 2; // turns a lathe's outlet toward -Z

/** Bell nozzle, outlet along +Y before rotation: a ring of fire round a dark cone, behind three steering vanes. */
function nozzle(k: Kit, r: number, x: number, y: number, z: number, rx: number, glow: number) {
  k.lathe([[0, -0.7], [0.62, -0.7], [0.8, -0.4], [0.8, -0.1], [0.94, 0], [1, 0.22], [1, 0.6], [0.88, 0.7], [0.8, 0.5], [0.56, 0.02], [0, 0.02]].map(([a, b]) => [a * r, b * r] as const), 20, x, y, z, { slot: METAL, rx })
    .lathe([[0.97 * r, 0.3 * r], [1.03 * r, 0.32 * r], [1.03 * r, 0.42 * r], [0.97 * r, 0.44 * r]], 20, x, y, z, { slot: TRIM, rx })
    .lathe([[0.78 * r, 0.5 * r], [0.6 * r, 0.14 * r]], 20, x, y, z, { slot: GLOW, glow: glow * 0.2, rx })
    .lathe([[0.56 * r, 0.06 * r], [0.38 * r, 0.06 * r]], 20, x, y, z, { slot: GLOW, glow, rx })
    .lathe([[0.4 * r, 0.04 * r], [0.36 * r, 0.22 * r], [0.16 * r, 0.56 * r], [0, 0.62 * r]], 20, x, y, z, { slot: METAL, c: DARK, rx });
  const [c, s] = [Math.cos(rx), Math.sin(rx)];
  for (const i of [-1, 0, 1]) {
    const [out, up] = [0.58 * r, i * 0.42 * r];
    k.box((i ? 1.5 : 1.7) * r, 0.36 * r, 0.09 * r, x, y + out * c - up * s, z + out * s + up * c, { slot: METAL, rx, bevel: 0 });
  }
}

/** Arc of straight segments in the XY plane, tipped back by `rx`. Angles run anticlockwise from +X. */
function arc(k: Kit, radius: number, from: number, to: number, seg: number, band: number, depth: number, y: number, z: number, o: PartOpts) {
  const d = (to - from) / seg;
  for (let i = 0; i < seg; i++) {
    const a = from + (i + 0.5) * d;
    const [ax, ay] = [Math.cos(a) * radius, Math.sin(a) * radius];
    const rx = o.rx ?? 0;
    k.box(band, 2 * (radius + band / 2) * Math.tan(Math.abs(d) / 2) * 1.01, depth, ax, y + ay * Math.cos(rx), z + ay * Math.sin(rx), { ...o, rz: a });
  }
}

// ---------------------------------------------------------------- shared limbs

function hipsGeo(team: Team) {
  const k = new Kit(3, 0.045);
  k.box(1.3, 0.62, 1.05, 0, 0, 0, { slot: METAL, tx: 1.2 })
    .lathe([[0, -0.26], [0.72, -0.26], [0.82, -0.1], [0.82, 0.14], [0, 0.14]], 16, 0, 0.36, 0, { slot: METAL, c: DARK })
    // Groin guard and tail plate
    .plate([[0.34, 0.3], [0.62, 0.12], [0.5, -0.62], [0.28, -0.62]], 0.62, 0, 0, 0.18, { slot: PAINT })
    .plate([[-0.34, 0.34], [-0.74, 0.2], [-0.62, -0.5], [-0.34, -0.62]], 0.74, 0, 0, 0, { slot: team === 'red' ? TRIM : METAL })
    .box(0.4, 0.07, 0.06, 0, -0.02, -0.74, { slot: GLOW, glow: 2.4 });
  k.both((s) => k
    .plate([[0.5, 0.26], [0.42, -0.4], [-0.44, -0.46], [-0.5, 0.26]], s * 0.2, s * 0.62, -0.06, 0, { slot: PAINT, rz: s * 0.2 })
    .lathe([[0, -0.2], [0.42, -0.2], [0.5, -0.08], [0.5, 0.08], [0.4, 0.2], [0, 0.2]], 16, s * 0.84, 0, 0, { slot: METAL, c: DARK, rz: -s * Math.PI / 2 }));
  return k.build();
}

function thighGeo(team: Team) {
  const k = new Kit(3, 0.045);
  const shell = team === 'red' ? TRIM : PAINT;
  k.box(0.4, UPPER, 0.46, 0, -UPPER / 2, 0, { slot: METAL, c: DARK })
    .plate([[0.46, 0.16], [0.6, -0.28], [0.44, -0.92], [0.06, -1.04], [-0.3, -0.72], [-0.36, 0.04], [-0.06, 0.3]], 0.72, 0, 0, 0, { slot: METAL, c: 0xd8d8d8 })
    .plate([[0.62, 0.06], [0.7, -0.28], [0.52, -0.94], [0.2, -0.98], [0.1, 0.16]], 0.56, 0, 0, 0, { slot: shell })
    .box(0.58, 0.1, 0.3, 0, -0.62, 0.48, { slot: TRIM, rx: 0.2 });
  k.both((s) => k
    .plate([[0.3, 0.02], [0.36, -0.36], [0.2, -0.7], [-0.14, -0.6], [-0.18, 0]], s * 0.1, s * 0.39, 0, 0, { slot: METAL, c: DARK })
    // Knee drum
    .lathe([[0, -0.1], [0.26, -0.1], [0.36, 0], [0.36, 0.1], [0.24, 0.16], [0, 0.16]], 16, s * 0.34, -UPPER, 0, { slot: METAL, rz: -s * Math.PI / 2 })
    .lathe([[0, 0], [0.14, 0], [0.14, 0.04], [0, 0.04]], 12, s * 0.5, -UPPER, 0, { slot: GLOW, glow: 1.1, rz: -s * Math.PI / 2 }));
  return k.build();
}

function shinGeo(team: Team) {
  const k = new Kit(3, 0.045);
  k.box(0.34, LOWER, 0.36, 0, -LOWER / 2, 0, { slot: METAL, c: DARK })
    .plate([[0.3, -0.22], [0.5, -0.5], [0.42, -1.02], [0.24, -1.3], [-0.12, -1.3], [-0.42, -0.84], [-0.44, -0.4], [-0.16, -0.16]], 0.8, 0, 0, 0, { slot: PAINT })
    .plate([[0.58, -0.44], [0.48, -1.06], [0.3, -1.2], [0.36, -0.3]], 0.46, 0, 0, 0, { slot: TRIM })
    // Knee spur: the joint bends backward, so its guard sits behind
    .plate([[-0.1, 0.34], [-0.44, 0.24], [-0.56, -0.16], [-0.36, -0.3], [-0.1, -0.1]], 0.56, 0, 0, 0, { slot: team === 'red' ? PAINT : TRIM })
    .plate([[-0.3, -0.42], [-0.6, -0.5], [-0.58, -0.92], [-0.28, -1.0]], 0.58, 0, 0, 0, { slot: METAL });
  for (let i = 0; i < 3; i++) k.box(0.32, 0.055, 0.06, 0, -0.58 - i * 0.13, -0.6, { slot: GLOW, glow: 1.9 });
  k.both((s) => k.plate([[0.24, -0.5], [0.22, -1.0], [-0.14, -1.0], [-0.26, -0.56]], s * 0.08, s * 0.43, 0, 0, { slot: METAL }));
  if (team === 'red') k.plate([[-0.3, 0.34], [-0.86, 0.72], [-0.6, 0.1]], 0.12, 0, 0, 0, { slot: TRIM });
  return k.build();
}

/** Three splayed toes in front, each with a knuckle and a claw, and a heel spur behind. */
function footGeo() {
  const k = new Kit(3, 0.035);
  k.lathe([[0, -0.36], [0.2, -0.36], [0.27, -0.28], [0.27, 0.28], [0.2, 0.36], [0, 0.36]], 16, 0, 0, 0, { slot: METAL, rz: Math.PI / 2 })
    .plate([[0.42, -0.04], [0.2, 0.16], [-0.26, 0.12], [-0.44, -0.14], [-0.36, -0.32], [0.44, -0.32]], 0.6, 0, 0, 0, { slot: METAL, c: DARK })
    .plate([[0.4, 0.04], [0.14, 0.24], [-0.1, 0.18], [0.0, -0.06], [0.42, -0.14]], 0.44, 0, 0, 0, { slot: PAINT })
    .plate([[-0.3, 0], [-0.78, -0.16], [-0.98, -0.35], [-0.34, -0.35]], 0.3, 0, 0, 0, { slot: PAINT });
  for (const [ry, x, len] of [[0, 0, 1], [0.5, 0.24, 0.9], [-0.5, -0.24, 0.9]]) {
    const at = (d: number) => [x + Math.sin(ry) * d, Math.cos(ry) * d] as const;
    const [mx, mz] = at(0.52);
    k.box(0.26, 0.24, 0.5 * len, mx, -0.2, mz, { slot: METAL, ry, tz: 0.9 });
    const [jx, jz] = at(0.78 * len);
    k.cyl(0.14, 0.14, 0.32, 10, jx, -0.2, jz, { slot: METAL, c: DARK, ry, rz: Math.PI / 2 });
    const [cx, cz] = at(1.0 * len);
    k.box(0.27, 0.26, 0.56 * len, cx, -0.23, cz, { slot: PAINT, ry, tx: 0.7, tz: 0.5, sz: -0.1 });
  }
  return k.build();
}

// ---------------------------------------------------------------- torso and arms

/** Side profile of the dorsal shell; the chase camera looks straight at its rear slope. */
const SHELL: Outline = [[0.8, 0.98], [0.5, 1.5], [-0.3, 1.8], [-1.05, 1.66], [-1.46, 1.12], [-1.3, 0.62], [0.55, 0.6]];

/** Metro Tactical's emblem worn on the back: chevrons in a broken ring, tipped by `rx` to face the chase camera. */
function crest(k: Kit, y: number, z: number, rx: number) {
  const [c, s] = [Math.cos(rx), Math.sin(rx)];
  /** `up` runs along the plate, `out` away from it toward the camera. */
  const put = (w: number, h: number, d: number, x: number, up: number, out: number, o: PartOpts) =>
    k.box(w, h, d, x, y + up * c + out * s, z + up * s - out * c, { ...o, rx });
  k.cyl(0.8, 0.74, 0.12, 24, 0, y - 0.04 * s, z + 0.04 * c, { slot: METAL, c: DARK, rx: rx + BACK });
  for (let i = 0; i < 3; i++) {
    const a = Math.PI / 2 + (i * Math.PI * 2) / 3;
    const [from, to] = [a + 0.3, a + (Math.PI * 2) / 3 - 0.3];
    arc(k, 0.76, from, to, 6, 0.13, 0.2, y, z, { slot: PAINT, rx });
    arc(k, 0.655, from, to, 6, 0.07, 0.26, y, z, { slot: GLOW, glow: 1.5, rx });
  }
  for (const up of [0.16, -0.16])
    for (const side of [-1, 1])
      put(0.46, 0.12, 0.07, side * 0.18, up, 0.13, { slot: GLOW, glow: 1.5, rz: -side * 0.64 });
  put(0.3, 0.7, 0.2, 0, -0.75, -0.12, { slot: METAL });
}

function torsoGeo(team: Team) {
  const k = new Kit(3, 0.05);
  const red = team === 'red';
  const core = red ? TRIM : PAINT;
  k.lathe([[0, -0.2], [0.78, -0.2], [0.94, -0.02], [0.94, 0.2], [0.8, 0.36], [0, 0.36]], 20, 0, 0, 0, { slot: METAL, c: DARK })
    .box(1.5, 0.9, 1.7, 0, 0.78, -0.02, { slot: METAL, c: DARK, tx: 1.12 })
    .plate(SHELL.map(([z, y]) => [z * 0.93, y - 0.1] as const), 0.6, 0, 0, 0, { slot: METAL, c: DARK });
  k.both((s) => {
    k.plate(SHELL, s * 0.76, s * 0.64, 0, 0, { slot: core, rz: -s * 0.1, pinch: 0.8, bevel: 0.07 })
      // Overlapping scales down the back, then a pale edge along the trench
      .box(0.52, 0.08, 0.5, s * 0.66, 1.76, -0.62, { slot: red ? PAINT : TRIM, rx: -0.17, rz: -s * 0.1 })
      .box(0.5, 0.62, 0.09, s * 0.64, 1.4, -1.32, { slot: core, rx: 0.62, tx: 0.9 })
      .box(0.36, 0.05, 0.08, s * 0.64, 1.24, -1.45, { slot: GLOW, glow: 1.8 })
      // Chest intakes flanking the cockpit
      .plate([[1.36, 0.6], [1.2, 1.06], [0.5, 1.2], [0.4, 0.46], [1.0, 0.3]], s * 0.54, s * 0.72, 0, 0, { slot: METAL, pinch: 0.84 })
      .box(0.34, 0.24, 0.12, s * 0.7, 0.78, 1.32, { slot: METAL, c: 0x3c3c3c, rx: -0.3 })
      .box(0.3, 0.05, 0.05, s * 0.7, 0.84, 1.37, { slot: GLOW, glow: 2.2 })
      .box(0.3, 0.05, 0.05, s * 0.7, 0.73, 1.4, { slot: GLOW, glow: 2.2 })
      // Shoulder bearings
      .lathe([[0, -0.3], [0.36, -0.3], [0.36, 0.1], [0.46, 0.18], [0.46, 0.34], [0, 0.34]], 16, s * 1.12, 1.06, 0, { slot: METAL, rz: -s * Math.PI / 2 })
      .box(0.36, 0.42, 1.1, s * 0.94, 0.62, -0.3, { slot: METAL });
    // Thruster under its cowl
    nozzle(k, 0.44, s * 0.6, 0.5, -1.34, BACK - 0.34, 3.6);
    k.plate([[-0.7, 0.98], [-1.5, 0.98], [-1.86, 0.74], [-1.72, 0.66], [-0.7, 0.72]], 0.92, s * 0.6, 0, 0, { slot: PAINT })
      .box(0.5, 0.05, 0.3, s * 0.6, 0.99, -1.34, { slot: TRIM });
  });
  k.box(0.26, 0.9, 0.5, 0, 0.55, -1.12, { slot: METAL })
    // Cockpit: hooked nose, brow and a wrapped visor
    .plate([[1.84, 0.92], [1.5, 1.3], [0.7, 1.56], [0.4, 1.0], [0.6, 0.62], [1.62, 0.66]], 0.7, 0, 0, 0, { slot: PAINT, bevel: 0.09 })
    .plate([[1.7, 1.26], [0.9, 1.68], [0.3, 1.66], [0.6, 1.42], [1.56, 1.16]], 0.46, 0, 0, 0, { slot: red ? PAINT : TRIM })
    .box(0.56, 0.13, 0.1, 0, 1.1, 1.72, { slot: GLOW, glow: 4, rx: -0.7 })
    .box(0.4, 0.22, 0.4, 0, 0.6, 1.55, { slot: METAL });
  k.both((s) => k.box(0.05, 0.1, 0.5, s * 0.36, 1.18, 1.36, { slot: GLOW, glow: 3.4, rx: 0.42 }));

  if (red) {
    // The slit eye burns between the shells, under a halo split down the middle.
    k.box(0.17, 0.62, 0.12, 0, 1.54, -1.2, { slot: GLOW, glow: 4, rx: 0.6, tx: 0.08 })
      .box(0.17, 0.52, 0.12, 0, 1.02, -1.43, { slot: GLOW, glow: 4, rx: Math.PI - 0.16, tx: 0.08 });
    for (const side of [0, Math.PI]) {
      const tilt = { rx: -0.16 };
      arc(k, 1.02, side - 1.2, side + 1.2, 9, 0.17, 0.2, 2.2, -0.86, { slot: PAINT, ...tilt });
      arc(k, 0.88, side - 1.08, side + 1.08, 9, 0.055, 0.12, 2.2, -0.86, { slot: GLOW, glow: 3.2, ...tilt });
    }
    k.both((s) => k
      .box(0.1, 0.86, 0.34, s * 0.52, 3.24, -1.02, { slot: PAINT, rz: s * 0.62, tx: 0.4, tz: 0.12, sz: -0.12 }) // blades off the crown
      .box(0.12, 0.7, 0.3, s * 0.42, 1.98, -0.8, { slot: METAL, rz: -s * 0.2 }));
  } else {
    crest(k, 2.02, -1.12, 0.46);
    // Heat-sink louvres stepping down the spine below the crest
    for (const [y, z, rx] of [[1.18, -1.4, -0.5], [0.94, -1.38, 0.2]])
      k.box(0.34, 0.1, 0.09, 0, y, z, { slot: GLOW, glow: 2.8, rx }).box(0.46, 0.05, 0.2, 0, y + 0.1, z + 0.03, { slot: METAL, rx: rx + 1.3 });
    // Radio whip and sensor blade
    k.box(0.045, 1.5, 0.045, 0.94, 2.4, -0.7, { slot: METAL, rx: -0.12 })
      .plate([[-0.3, 1.5], [-0.62, 2.35], [-0.9, 2.35], [-1.0, 1.5]], 0.07, -0.94, 0, 0, { slot: TRIM });
  }
  return k.build();
}

/** Shoulder armour for the +X side; the other side is the same mesh mirrored. */
function podGeo(team: Team) {
  const k = new Kit(3, 0.055);
  const shell: Outline = [[1.0, -0.2], [0.86, 0.24], [0.44, 0.5], [-0.56, 0.52], [-1.0, 0.18], [-0.94, -0.42], [-0.3, -0.66], [0.5, -0.6]];
  k.box(0.78, 0.7, 1.3, -0.02, -0.12, 0, { slot: METAL, c: DARK })
    .plate(shell, 0.96, 0.14, 0, 0, { slot: PAINT, pinch: 0.76, bevel: 0.08 })
    .plate(shell.map(([z, y]) => [z * 1.015, y * 1.03] as const), 0.13, -0.16, 0, 0, { slot: TRIM })
    .lathe([[0, 0], [0.24, 0], [0.24, 0.05], [0.17, 0.09], [0, 0.09]], 16, 0.6, -0.1, -0.02, { slot: METAL, rz: BACK })
    // Rear vents: status lights the pilot behind can read
    .box(0.4, 0.06, 0.07, 0.14, 0.04, -0.96, { slot: GLOW, glow: 2.2 })
    .box(0.56, 0.4, 0.06, 0.14, -0.04, -0.94, { slot: METAL, c: DARK })
    .box(0.4, 0.06, 0.07, 0.14, -0.1, -0.96, { slot: GLOW, glow: 2.2 });
  if (team === 'blue') {
    // Six-tube micro-missile rack
    k.box(0.84, 0.44, 1.16, 0.02, 0.74, -0.04, { slot: METAL })
      .box(0.7, 0.07, 0.94, 0.02, 0.98, -0.04, { slot: PAINT })
      .box(0.86, 0.08, 0.2, 0.02, 0.96, 0.34, { slot: TRIM });
    for (const x of [-0.24, 0.02, 0.28])
      for (const y of [0.64, 0.84])
        k.barrel(0.105, 0.105, 0.06, 12, x, y, 0.55, { slot: METAL, c: DARK })
          .barrel(0.06, 0.02, 0.1, 10, x, y, 0.6, { c: 0xff8a30, glow: 0.7 })
          .lathe([[0.075, 0], [0.12, 0], [0.12, 0.08], [0.075, 0.08]], 12, x, y, -0.6, { slot: METAL, c: PALE, rx: BACK })
          .cyl(0.075, 0.075, 0.03, 10, x, y, -0.62, { c: 0x120a06, rx: BACK });
  } else {
    // Forward-swept talon and a raked rear blade
    k.plate([[1.86, 0.02], [0.6, 0.66], [-0.3, 0.6], [0.2, 0.05]], 0.3, 0.2, 0, 0, { slot: PAINT })
      .plate([[-0.3, 0.42], [-1.72, 1.34], [-1.36, 0.6], [-0.8, 0.1]], 0.14, 0.3, 0, 0, { slot: PAINT })
      .plate([[-0.5, 0.46], [-1.36, 1.0], [-1.14, 0.62], [-0.84, 0.3]], 0.18, 0.3, 0, 0, { slot: GLOW, glow: 1.6 });
  }
  return k.build();
}

const FOREARM: Outline = [[0.86, 0.1], [0.62, 0.4], [-0.5, 0.42], [-0.86, 0.12], [-0.74, -0.3], [0.6, -0.34]];

function forearm(team: Team) {
  const k = new Kit(3, 0.045);
  k.box(0.36, 0.8, 0.4, -0.04, 0.5, -0.24, { slot: METAL, c: DARK }) // upper arm, up into the pauldron
    .box(0.5, 0.56, 1.3, 0, 0, 0.1, { slot: METAL, c: DARK })
    .plate(FOREARM, 0.66, 0, 0.04, 0, { slot: team === 'red' ? TRIM : METAL })
    .box(0.5, 0.12, 0.8, 0, 0.44, 0.04, { slot: PAINT })
    .box(0.36, 0.06, 0.06, 0, 0.1, -0.84, { slot: GLOW, glow: 2.4 });
  return k;
}

function gatlingGeo(team: Team) {
  return forearm(team)
    .lathe([[0, -0.2], [0.3, -0.2], [0.36, -0.12], [0.36, 0.12], [0.3, 0.2], [0, 0.2]], 16, 0.42, 0.06, -0.24, { slot: METAL, rz: BACK }) // ammo drum
    .lathe([[0, -0.16], [0.34, -0.16], [0.38, 0], [0.38, 0.14], [0.26, 0.18], [0, 0.18]], 16, 0, -0.02, 0.84, { slot: TRIM, rx: Math.PI / 2 })
    .build();
}

/** Spins about its own axis, so it is a mesh of its own. */
function barrelsGeo() {
  const k = new Kit(3, 0.02);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    k.barrel(0.068, 0.068, 1.35, 10, Math.cos(a) * 0.19, Math.sin(a) * 0.19, 0.67, { slot: METAL, c: PALE });
  }
  for (const z of [0.5, 1.14]) k.lathe([[0, -0.05], [0.29, -0.05], [0.29, 0.05], [0, 0.05]], 16, 0, 0, z, { slot: METAL, rx: Math.PI / 2 });
  return k.build();
}

/** Rail-plasma lance: two rails squeezing a lit core. */
function cannonGeo(team: Team) {
  const k = forearm(team);
  const heavy = team === 'red' ? 1.25 : 1;
  k.box(0.24, 0.15 * heavy, 1.5, 0, 0.16 * heavy, 1.4, { slot: METAL, c: PALE })
    .box(0.24, 0.15 * heavy, 1.5, 0, -0.2 * heavy, 1.4, { slot: METAL, c: PALE })
    .barrel(0.08, 0.08, 1.4, 10, 0, -0.02, 1.36, { slot: GLOW, glow: 2.6 })
    .box(0.42 * heavy, 0.56 * heavy, 0.24, 0, -0.02, 0.86, { slot: TRIM });
  for (const z of [1.22, 1.58, 1.94]) k.box(0.36 * heavy, 0.58 * heavy, 0.11, 0, -0.02, z, { slot: METAL });
  return k.build();
}

// ---------------------------------------------------------------- pursuit hull

/**
 * Hover form: the hips telescope into a wedge nose while the folded legs vanish inside two
 * swept nacelles. Same plates, same chamfers, so it reads as the walker lying down to run.
 */
function hullGeo(team: Team) {
  const k = new Kit(3, 0.06);
  const core = team === 'red' ? TRIM : PAINT;
  const nose = { rx: Math.PI / 2 }; // local Y runs to the nose, local Z points down
  k.box(1.5, 2.9, 0.74, 0, 0.02, 1.9, { slot: METAL, c: DARK, ...nose, tx: 0.4, tz: 0.3, sz: 0.16 })
    .box(1.16, 2.7, 0.4, 0, 0.32, 1.9, { slot: core, ...nose, tx: 0.42, tz: 0.36, sz: 0.36 })
    .box(0.3, 2.2, 0.08, 0, 0.5, 1.72, { slot: TRIM, ...nose, tx: 0.5, sz: 0.22 })
    .box(0.62, 0.07, 0.1, 0, -0.1, 3.36, { slot: GLOW, glow: 3.4 })
    .box(1.5, 0.6, 2.6, 0, -0.02, -0.7, { slot: METAL, c: DARK, tx: 0.86 })
    .box(1.5, 0.08, 3.4, 0, -0.36, 0, { slot: GLOW, glow: 1.4 })
    .plate([[-1.2, 0.36], [-2.1, 0.22], [-2.3, -0.1], [-1.2, -0.24]], 0.8, 0, 0, 0, { slot: core })
    .box(0.5, 0.06, 0.06, 0, 0.06, -2.24, { slot: GLOW, glow: 3 });
  k.both((s) => {
    const x = s * 1.74;
    k.box(1.0, 0.24, 1.0, s * 1.1, 0.02, 0.5, { slot: METAL, tz: 0.8 }) // spars carrying the nacelle
      .box(1.0, 0.24, 0.7, s * 1.1, 0.02, -1.1, { slot: METAL, tz: 0.8 })
      .plate([[2.3, -0.2], [1.5, 0.24], [-0.9, 0.5], [-1.85, 0.42], [-2.0, -0.02], [-1.7, -0.42], [1.3, -0.42]], s * 0.92, x, 0, 0, { slot: PAINT, pinch: 0.8, bevel: 0.09 })
      .plate([[1.86, 0.1], [-0.9, 0.56], [-1.5, 0.5], [-0.6, 0.3]], 0.2, s * 1.66, 0.01, 0, { slot: TRIM })
      .box(0.1, 0.07, 2.5, s * 2.2, -0.16, -0.1, { slot: GLOW, glow: 2.6 })
      // Intake and headlight in the nacelle's prow
      .box(0.42, 0.1, 0.12, x, -0.02, 2.0, { c: 0xfff2d8, glow: 4.5, rx: -0.5 })
      .box(0.5, 0.2, 0.5, s * 1.7, 0.42, 0.5, { slot: METAL, c: DARK, tz: 0.4, sz: -0.12 })
      .box(0.36, 0.06, 0.06, s * 1.7, 0.42, 0.78, { slot: GLOW, glow: 2 })
      // Swept winglet
      .plate([[0.2, 0.02], [-1.5, 0.02], [-2.0, -0.05], [-1.4, -0.07], [0.2, -0.07]], s * 0.8, s * 2.4, -0.1, 0, { slot: PAINT, pinch: 0.55, rz: s * 0.3 })
      .box(0.06, 0.1, 0.8, s * 2.8, 0.03, -1.05, { slot: GLOW, glow: 3 })
      .plate([[-0.9, 0.4], [-1.9, 1.06], [-2.2, 1.0], [-1.9, 0.36]], 0.08, s * 1.96, 0, 0, { slot: team === 'red' ? PAINT : TRIM, rz: -s * 0.16 });
    nozzle(k, 0.56, x, 0, -2.06, BACK, 5);
  });
  return k.build();
}

/** Tapered plume pointing down -Z from its nozzle, with v = 0 at the nozzle. */
function plumeGeo() {
  const g = new THREE.CylinderGeometry(1, 0.25, 1, 18, 1, true).rotateX(Math.PI / 2).translate(0, 0, -0.5);
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setY(i, 1 - uv.getY(i));
  return g;
}

function plume(glow: THREE.Color, geo: THREE.BufferGeometry) {
  const mesh = new THREE.Mesh(geo, glowShader({
    uniforms: { uC: { value: glow.clone() }, uK: { value: 0 } },
    fragmentPars: 'uniform vec3 uC; uniform float uK;',
    fragment: `
      float along = 1.0 - vUv.y; // 1 at the nozzle
      float body = pow(abs(dot(vN, vV)), 1.3);
      float shock = 0.72 + 0.28 * sin(vUv.y * 34.0 - uTime * 60.0);
      col = vec4(mix(uC, vec3(1.0, 0.97, 0.9), pow(along, 9.0) * 0.8) * (0.5 + body), pow(along, 1.7) * shock * uK * 1.5);`,
    side: THREE.DoubleSide,
  }));
  mesh.renderOrder = 9;
  return mesh;
}

/** Everything is modelled facing +Z, matching `yaw = atan2(dx, dz)`. */
function buildGeo(team: Team) {
  return {
    hips: hipsGeo(team), thigh: thighGeo(team), shin: shinGeo(team), foot: footGeo(), torso: torsoGeo(team), pod: podGeo(team),
    gatling: gatlingGeo(team), barrels: barrelsGeo(), cannon: cannonGeo(team), hull: hullGeo(team),
    ram: new Kit(3).lathe([[0, 0], [0.11, 0], [0.13, 0.06], [0.13, 0.6], [0.09, 0.66], [0, 0.66]], 12, 0, 0, 0, { slot: METAL, c: DARK }).build(),
    rod: new Kit(3).lathe([[0, -0.06], [0.1, -0.06], [0.1, 0.06], [0.06, 0.08], [0.06, 0.72], [0, 0.72]], 12, 0, 0, 0, { slot: TRIM, c: PALE }).build(),
    plume: plumeGeo(),
  };
}

interface Leg {
  side: number;
  hip: THREE.Group;
  knee: THREE.Group;
  ankle: THREE.Group;
  /** Hydraulic ram from thigh to shin: the cylinder hangs off the hip, the rod off the knee. */
  ram: THREE.Mesh;
  rod: THREE.Mesh;
}

// Where the ram bolts onto the thigh and the shin.
const RAM = { y: -0.3, z: -0.46 };
const ROD = { y: -0.42, z: -0.52 };

/** The visible machine. MechView owns placement, lean and effects; the body only poses itself. */
export class MechBody {
  readonly root = new THREE.Group(); // doubles as the hips
  private readonly geo: ReturnType<typeof buildGeo>;
  private readonly torso = new THREE.Group();
  private readonly hull: THREE.Mesh;
  private readonly legs: Leg[] = [];
  private readonly guns: THREE.Group[] = [];
  private readonly pods: THREE.Mesh[] = [];
  private readonly barrels: THREE.Mesh;
  private readonly lamps: THREE.MeshBasicMaterial[] = [];
  private readonly dorsalJets: THREE.Mesh[] = [];
  private readonly hullJets: THREE.Mesh[] = [];
  private spin = 0;
  private spinV = 0;

  constructor(team: Team, private readonly mat: ArmorMaterial, glow: THREE.Color) {
    const geo = (this.geo = buildGeo(team));
    const part = (g: THREE.BufferGeometry, parent: THREE.Object3D) => {
      const m = new THREE.Mesh(g, mat);
      m.castShadow = m.receiveShadow = true;
      parent.add(m);
      return m;
    };
    this.root.add(this.torso);
    this.torso.rotation.order = 'YXZ';
    part(geo.hips, this.root);
    part(geo.torso, this.torso);
    this.hull = part(geo.hull, this.root);
    for (const side of [1, -1]) {
      const hip = new THREE.Group(), knee = new THREE.Group(), ankle = new THREE.Group();
      part(geo.thigh, hip);
      part(geo.shin, knee);
      part(geo.foot, ankle);
      knee.position.y = -UPPER;
      ankle.position.y = -LOWER;
      hip.add(knee);
      knee.add(ankle);
      this.root.add(hip);
      const ram = part(geo.ram, hip), rod = part(geo.rod, knee);
      ram.position.set(0, RAM.y, RAM.z);
      rod.position.set(0, ROD.y, ROD.z);
      this.legs.push({ side, hip, knee, ankle, ram, rod });

      const gun = new THREE.Group();
      part(side > 0 ? geo.gatling : geo.cannon, gun);
      this.torso.add(gun);
      this.guns.push(gun);
      const pod = part(geo.pod, this.torso);
      pod.scale.x = side;
      this.pods.push(pod);

      const a = plume(glow, geo.plume), b = plume(glow, geo.plume);
      a.position.set(side * 0.6, 0.42, -1.58);
      a.rotation.x = -0.34;
      this.torso.add(a);
      this.dorsalJets.push(a);
      b.position.set(side * 1.74, 0, -2.3);
      this.hull.add(b);
      this.hullJets.push(b);
      if (team === 'blue') {
        const lamp = new THREE.MeshBasicMaterial({ color: 0xffffff });
        const m = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.1, 0.2), lamp);
        m.position.set(0.02, 1.05, -0.3);
        pod.add(m);
        this.lamps.push(lamp);
      }
    }
    this.barrels = part(geo.barrels, this.guns[0]);
    this.barrels.position.set(0, -0.02, 0.85);
  }

  pose({ t, fold, deploy, amp, cycle, twist, kick, flash, thrust, time, dt, phase, strobe }: MechPose) {
    const surge = Math.sin(Math.PI * t);
    const idle = (1 - amp) * (1 - fold);
    const bob = Math.abs(Math.sin(cycle)) * 0.13 * amp - Math.sin(time * 1.7 + phase) * 0.018 * idle;
    const hoverBob = Math.sin(time * 3.4 + phase) * 0.07 * fold;
    const hipY = lerp(HIP_WALK - 0.06 * amp, HIP_HOVER, fold) - surge * 0.18 - bob + hoverBob;
    this.root.position.y = hipY;
    this.root.rotation.z = Math.sin(cycle) * 0.05 * amp;
    this.legs.forEach((leg, i) => this.poseLeg(leg, cycle + i * Math.PI, hipY, amp, fold));

    // The torso sinks into the hull and leans into the slipstream, still turning with the aim.
    this.torso.rotation.set(lerp(0.02, 0.13, fold), twist, -this.root.rotation.z * 1.3);
    this.torso.position.set(0, lerp(0.5, 0.02, fold), lerp(0, -0.35, fold));
    this.guns.forEach((g, i) =>
      g.position.set((i ? -1 : 1) * lerp(1.66, 1.3, fold), lerp(0.78, 0.56, fold), lerp(0.3, 0.62, fold) - kick * (i ? 0.24 : 0.12)));
    this.pods.forEach((p, i) => {
      p.position.set((i ? -1 : 1) * lerp(1.54, 1.26, fold), lerp(1.62, 1.0, fold), lerp(-0.08, -0.45, fold));
      p.rotation.set(lerp(-0.04, 0.1, fold), 0, (i ? 1 : -1) * lerp(0.1, 0.02, fold));
    });
    this.spinV = lerp(this.spinV, kick > 0.02 ? 34 : 0, damp(kick > 0.02 ? 20 : 2.5, dt));
    this.spin += this.spinV * dt;
    this.barrels.rotation.z = this.spin;

    this.hull.visible = deploy > 0.02;
    const pop = 1 + Math.sin(Math.PI * smooth(0.55, 1, t)) * 0.07; // overshoot as the hull locks in
    this.hull.scale.set(lerp(0.5, 1, deploy) * pop, lerp(0.4, 1, deploy), lerp(0.25, 1, deploy) * pop);
    const flame = (j: THREE.Mesh, radius: number, length: number, k: number) => {
      j.scale.set(radius, radius, length * (0.92 + Math.random() * 0.16));
      (j.material as THREE.ShaderMaterial).uniforms.uK.value = k;
    };
    for (const j of this.dorsalJets) flame(j, 0.3, 0.45 + amp * 0.7 + surge * 2 + thrust * fold * 0.6, 0.26 + amp * 0.5 + surge);
    for (const j of this.hullJets) flame(j, 0.42, 1.0 + thrust * 2.8 + surge * 2, 0.5 + thrust * 0.7 + surge);

    this.mat.fx.uFlash.value = flash * 0.12;
    this.mat.fx.uBoost.value = 1 + kick * 0.4 + surge * 1.6;
    this.lamps.forEach((l, i) => l.color.copy(strobe[i]));
  }

  /** World position of gun `i`'s muzzle, valid once matrices are up to date. */
  muzzle(i: number, out: THREE.Vector3) {
    return this.guns[i].localToWorld(out.set(0, 0, 2.2));
  }

  /** The walker standing at rest, drawn in someone else's material. */
  hologram(mat: THREE.Material): THREE.Object3D {
    const g = new THREE.Group();
    const geo = this.geo;
    const add = (geom: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0) => {
      const m = new THREE.Mesh(geom, mat);
      m.position.set(x, y, z);
      m.rotation.x = rx;
      g.add(m);
      return m;
    };
    add(geo.hips, 0, HIP_WALK, 0);
    add(geo.torso, 0, HIP_WALK + 0.5, 0);
    add(geo.gatling, 1.66, HIP_WALK + 1.28, 0.3);
    add(geo.cannon, -1.66, HIP_WALK + 1.28, 0.3);
    for (const s of [1, -1]) {
      add(geo.pod, s * 1.54, HIP_WALK + 2.12, -0.08).scale.x = s;
      add(geo.thigh, s * HIP_X, HIP_WALK, 0, 0.6);
      add(geo.shin, s * HIP_X, HIP_WALK - UPPER * Math.cos(0.6), -UPPER * Math.sin(0.6), -0.5);
      add(geo.foot, s * HIP_X, ANKLE, 0.1);
    }
    return g;
  }

  dispose() {
    Object.values(this.geo).forEach((g) => g.dispose());
  }

  /** Reverse-joint two-bone IK, blended toward the pose that tucks the leg inside its nacelle. */
  private poseLeg(leg: Leg, phase: number, hipY: number, amp: number, fold: number) {
    leg.hip.visible = fold < 0.97;
    if (!leg.hip.visible) return;
    const swing = Math.cos(phase) * 1.05 * amp;
    const lift = Math.max(0, -Math.sin(phase)) * 0.75 * amp;
    const dy = hipY - ANKLE - lift;
    const dz = swing + 0.12;
    const D = clamp(Math.hypot(dy, dz), 0.6, UPPER + LOWER - 0.01);
    const phi = Math.atan2(-dz, dy);
    const a = phi + Math.acos(clamp((UPPER * UPPER + D * D - LOWER * LOWER) / (2 * UPPER * D), -1, 1));
    const b = phi - Math.acos(clamp((LOWER * LOWER + D * D - UPPER * UPPER) / (2 * LOWER * D), -1, 1));
    const toe = Math.max(0, -Math.sin(phase)) * 0.45 * amp;
    leg.hip.rotation.x = lerp(a, 1.42, fold);
    leg.knee.rotation.x = lerp(b - a, -2.82, fold);
    leg.ankle.rotation.x = lerp(-b + toe, 1.2, fold);
    leg.hip.position.set(leg.side * lerp(HIP_X, 1.6, fold), lerp(0, 0.05, fold), lerp(0, 0.15, fold));
    leg.hip.rotation.z = leg.side * lerp(0.07, 0.02, fold);

    // Each half of the ram points at the other half's anchor.
    const bend = leg.knee.rotation.x, c = Math.cos(bend), s = Math.sin(bend);
    const aim = Math.atan2(ROD.y * s + ROD.z * c - RAM.z, ROD.y * c - ROD.z * s - UPPER - RAM.y);
    leg.ram.rotation.x = aim;
    leg.rod.rotation.x = aim + Math.PI - bend;
  }
}
