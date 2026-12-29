import * as THREE from 'three';
import { clamp, lerp, rng } from './palette';
import { canvas, tileNoise, type Ctx } from './textures';

/** One tileable surface. Roughness (G) and metalness (B) share a texture, as three.js samples them. */
export interface PbrSet {
  /** sRGB albedo. */
  map: THREE.Texture;
  /** Tangent-space normal, with the height the surface was carved from in alpha. */
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
  metalnessMap: THREE.Texture;
}

export interface GameAssets {
  asphalt: PbrSet;
  facade: PbrSet;
  armor: PbrSet;
  dispose(): void;
}

type Rgb = readonly [number, number, number];
type Pt = readonly [number, number];
interface Rect { x: number; y: number; w: number; h: number }

/** How a carved surface turns into light response. Colours are linear. */
interface Look {
  /** Albedo of the darkest and the brightest tone. */
  lo: Rgb;
  hi: Rgb;
  /** Normal strength per unit of height. */
  relief: number;
  /** Fine grit: how far it moves height, tone and roughness. */
  grit: Rgb;
  /** Slow stains: how far they move tone and roughness. */
  stain: Pt;
  /** Direction-stretched scratches in roughness, for brushed metal. */
  brush: number;
  /** Bare, polished material on raised edges, and dirt in the creases. */
  wear: number;
  metal: number;
}

const SIZE = 1024;
const toSrgb = (c: number) => Math.round(255 * (c < 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));

/** Tileable noise shared by all three sets: fine grain, single-texel speckle and broad staining. */
const makeGrain = () => ({ grit: tileNoise(256, 128, 5), speck: tileNoise(256, 256, 6), stain: tileNoise(SIZE, 7, 7) });
type Grain = ReturnType<typeof makeGrain>;

/**
 * Every surface is drawn once as a height field: red is height, green is albedo tone and blue is
 * roughness. Shapes therefore line up across all channels, and `bake` derives the rest.
 */
const ink = (height: number, tone: number, rough: number) =>
  `rgb(${clamp(height) * 255},${clamp(tone) * 255},${clamp(rough) * 255})`;

function bake(paint: (g: Ctx) => void, look: Look, { grit, speck, stain }: Grain, anisotropy: number): PbrSet {
  const S = SIZE;
  const mask = S - 1;
  const src = canvas(S, S, paint).getContext('2d')!.getImageData(0, 0, S, S).data;
  const n = S * S;
  const height = new Float32Array(n);
  for (let y = 0; y < S; y++)
    for (let x = 0; x < S; x++) {
      const k = ((y & 255) << 8) | (x & 255);
      height[y * S + x] = src[(y * S + x) * 4] / 255 + (grit[k] * 0.5 + speck[k] * 0.5 - 0.5) * look.grit[0];
    }

  // Tone to sRGB, tabulated: a power curve per texel would dominate the bake.
  const [red, green, blue] = [0, 1, 2].map((c) => Uint8Array.from({ length: 4096 }, (_, i) => toSrgb(lerp(look.lo[c], look.hi[c], i / 4095))));
  const map = new Uint8Array(n * 4);
  const nor = new Uint8Array(n * 4);
  const orm = new Uint8Array(n * 4);
  for (let y = 0; y < S; y++) {
    const up = ((y - 1) & mask) * S, at = y * S, dn = ((y + 1) & mask) * S;
    const up4 = ((y - 4) & mask) * S, dn4 = ((y + 4) & mask) * S;
    for (let x = 0; x < S; x++) {
      const l = (x - 1) & mask, r = (x + 1) & mask;
      const i = at + x;
      // Sobel gradient. The canvas runs downward while v runs up, so rows are flipped on output.
      const gx = height[up + r] + 2 * height[at + r] + height[dn + r] - height[up + l] - 2 * height[at + l] - height[dn + l];
      const gy = height[up + l] + 2 * height[up + x] + height[up + r] - height[dn + l] - 2 * height[dn + x] - height[dn + r];
      const nx = -gx * look.relief, ny = -gy * look.relief;
      const inv = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);
      const around = (height[up4 + x] + height[dn4 + x] + height[at + ((x - 4) & mask)] + height[at + ((x + 4) & mask)]) * 0.25;
      const edge = clamp((height[i] - around) * 14, -1, 1) * look.wear;

      const k = ((y & 255) << 8) | (x & 255);
      const g = grit[k] * 0.5 + speck[k] * 0.5 - 0.5;
      const st = stain[i] - 0.5;
      const rough = src[i * 4 + 2] / 255;
      // Fully rough texels mark window slits: pure black, unweathered, and rougher than
      // anything else is allowed to get, so the facade shader can find them.
      const loose = rough > 0.97 ? 0 : 1;
      const tone = loose * clamp((src[i * 4 + 1] / 255) * (1 + g * look.grit[1] + st * look.stain[0] + edge * 0.7));
      const streak = speck[((y & 255) << 8) | ((x >> 4) & 255)] - 0.5;
      const o = ((S - 1 - y) * S + x) * 4;
      const shadeAt = (tone * 4095) | 0;
      map[o] = red[shadeAt];
      map[o + 1] = green[shadeAt];
      map[o + 2] = blue[shadeAt];
      nor[o] = nx * inv + 127.5;
      nor[o + 1] = ny * inv + 127.5;
      nor[o + 2] = inv + 127.5;
      nor[o + 3] = clamp(height[i]) * 255;
      // Store shallow cavity occlusion in the unused red channel of the linear ORM.
      orm[o] = 255 * (1 - clamp((around - height[i]) * 1.6) * 0.55);
      orm[o + 1] = clamp(rough + loose * (g * look.grit[2] + st * look.stain[1] + streak * look.brush - edge * 0.3), 0.06, loose ? 0.96 : 1) * 255;
      orm[o + 2] = look.metal * clamp(1 + Math.min(0, edge) * 1.4) * 255;
      map[o + 3] = orm[o + 3] = 255;
    }
  }
  const tex = (data: Uint8Array<ArrayBuffer>, space: string) => {
    const t = new THREE.DataTexture(data, S, S);
    t.colorSpace = space;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.magFilter = THREE.LinearFilter;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = anisotropy;
    t.needsUpdate = true;
    return t;
  };
  const response = tex(orm, THREE.NoColorSpace);
  return { map: tex(map, THREE.SRGBColorSpace), normalMap: tex(nor, THREE.NoColorSpace), roughnessMap: response, metalnessMap: response };
}

// ---------------------------------------------------------------- drawing helpers

/** Rectangle with cut corners, shrunk by `inset`. */
function cutRect(g: Ctx, { x, y, w, h }: Rect, cut: number, inset: number) {
  const [x0, y0, x1, y1] = [x + inset, y + inset, x + w - inset, y + h - inset];
  const c = Math.max(0, Math.min(cut, (x1 - x0) / 2, (y1 - y0) / 2));
  g.beginPath();
  for (const [px, py] of [[x0 + c, y0], [x1 - c, y0], [x1, y0 + c], [x1, y1 - c], [x1 - c, y1], [x0 + c, y1], [x0, y1 - c], [x0, y0 + c]]) g.lineTo(px, py);
  g.closePath();
}

/** Ramps from one height to another over `steps` pixels: a chamfer going up, or a recess going down. */
function ramp(g: Ctx, r: Rect, cut: number, from: number, to: number, steps: number, tone: number, rough: number) {
  for (let i = 0; i <= steps; i++) {
    cutRect(g, r, cut, i);
    g.fillStyle = ink(lerp(from, to, i / steps), tone, rough);
    g.fill();
  }
}

/** Splits the tile into uneven panels on an 8-pixel grid. */
function panels(r: () => number, min: number, stop: number): Rect[] {
  const out: Rect[] = [];
  const cut = (b: Rect, depth: number) => {
    const wide = b.w >= b.h;
    const side = wide ? b.w : b.h;
    if (side < min * 2 || (depth > 2 && r() < stop)) {
      out.push(b);
      return;
    }
    const at = Math.round((side * (0.34 + r() * 0.32)) / 8) * 8;
    if (wide) {
      cut({ ...b, w: at }, depth + 1);
      cut({ ...b, x: b.x + at, w: b.w - at }, depth + 1);
    } else {
      cut({ ...b, h: at }, depth + 1);
      cut({ ...b, y: b.y + at, h: b.h - at }, depth + 1);
    }
  };
  cut({ x: 0, y: 0, w: SIZE, h: SIZE }, 0);
  return out;
}

/** Repeats a drawing across the tile's borders so it stays seamless. */
function wrapped(g: Ctx, draw: () => void) {
  for (const ox of [-SIZE, 0, SIZE])
    for (const oy of [-SIZE, 0, SIZE]) {
      g.save();
      g.translate(ox, oy);
      draw();
      g.restore();
    }
}

const disc = (g: Ctx, x: number, y: number, radius: number, fill: string) => {
  g.beginPath();
  g.arc(x, y, radius, 0, 7);
  g.fillStyle = fill;
  g.fill();
};

// ---------------------------------------------------------------- surfaces

/** Machined alloy: chamfered plates, recessed hatches, louvres and countersunk bolts. */
function paintArmor(g: Ctx) {
  const r = rng(2098);
  g.fillStyle = ink(0.2, 0.34, 0.8);
  g.fillRect(0, 0, SIZE, SIZE);
  for (const p of panels(r, 132, 0.24)) {
    const cut = r() > 0.72 ? 24 + r() * 14 : 5 + r() * 6;
    const top = 0.56 + r() * 0.14;
    const tone = 0.74 + r() * 0.2;
    const rough = 0.36 + r() * 0.14;
    ramp(g, { x: p.x + 3, y: p.y + 3, w: p.w - 6, h: p.h - 6 }, cut, 0.3, top, 6, tone, rough);
    const kind = r();
    const inner = { x: p.x + 26, y: p.y + 26, w: p.w - 52, h: p.h - 52 };
    const across = inner.w > inner.h;
    if (inner.w > 40 && inner.h > 40) {
      if (kind < 0.34) {
        ramp(g, inner, cut * 0.8, top, top - 0.14, 5, tone * 0.9, rough + 0.1); // recessed hatch
        if (kind < 0.16) ramp(g, { x: inner.x + 14, y: inner.y + 14, w: inner.w - 28, h: inner.h - 28 }, cut * 0.6, top - 0.14, top - 0.02, 4, tone, rough);
      } else if (kind < 0.5) {
        for (let s = 0; s + 12 <= (across ? inner.w : inner.h); s += 20) // louvres
          ramp(g, across ? { x: inner.x + s, y: inner.y, w: 12, h: inner.h } : { x: inner.x, y: inner.y + s, w: inner.w, h: 12 }, 4, top, 0.24, 4, 0.36, 0.72);
      } else if (kind < 0.72) {
        // Single milled groove running the length of the plate.
        const slot = across ? { x: inner.x, y: p.y + p.h / 2 - 5, w: inner.w, h: 10 } : { x: p.x + p.w / 2 - 5, y: inner.y, w: 10, h: inner.h };
        ramp(g, slot, 5, top, top - 0.2, 4, tone * 0.6, 0.6);
      }
    }
    const c = Math.max(16, cut * 0.75);
    for (const x of [p.x + c, p.x + p.w - c])
      for (const y of [p.y + c, p.y + p.h - c]) {
        disc(g, x, y, 7.5, ink(top - 0.18, 0.4, 0.7));
        disc(g, x, y, 5.5, ink(top + 0.02, 0.95, 0.3));
        disc(g, x, y, 2, ink(top - 0.1, 0.5, 0.6));
      }
  }
}

/** Brutalist cast concrete: stepped volumes with deep vertical window slits and ribbon windows. */
function paintFacade(g: Ctx) {
  const r = rng(1968);
  g.fillStyle = ink(0.2, 0.3, 0.8);
  g.fillRect(0, 0, SIZE, SIZE);
  // Fully rough and pitch black: what createFacadeMaterial looks for when it lights a window.
  const slit = (s: Rect, wall: number) => {
    ramp(g, { x: s.x - 7, y: s.y - 7, w: s.w + 14, h: s.h + 14 }, 0, wall, 0.1, 7, 0.34, 0.8);
    g.fillStyle = ink(0.06, 0, 1);
    g.fillRect(s.x, s.y, s.w, s.h);
  };
  const vols = panels(r, 150, 0.3).map((p) => ({ p, h: 0.34 + r() * 0.42 }));
  vols.sort((a, b) => a.h - b.h); // tall volumes last, so their shadows fall on the low ones
  for (const { p, h } of vols) {
    const drop = (h - 0.3) * 120;
    if (drop > 4) {
      const gr = g.createLinearGradient(0, p.y + p.h, 0, p.y + p.h + drop);
      gr.addColorStop(0, 'rgba(60,20,220,0.8)');
      gr.addColorStop(1, 'rgba(60,20,220,0)');
      g.fillStyle = gr;
      g.fillRect(p.x, p.y + p.h, p.w, drop);
    }
    const tone = 0.5 + r() * 0.26;
    ramp(g, { x: p.x + 1, y: p.y + 1, w: p.w - 2, h: p.h - 2 }, 0, h - 0.16, h, 5, tone, 0.66);
    // Formwork joints and tie holes
    const joint = ink(h - 0.07, tone * 0.72, 0.76);
    g.fillStyle = joint;
    for (let y = p.y + 84; y < p.y + p.h - 20; y += 84) g.fillRect(p.x + 6, y, p.w - 12, 2.5);
    for (let y = p.y + 42; y < p.y + p.h - 10; y += 84) for (const x of [p.x + 22, p.x + p.w - 22]) disc(g, x, y, 4, joint);
    const pick = r();
    if (p.h > 210 && pick < 0.72) {
      const count = Math.max(1, Math.min(4, Math.floor((p.w - 70) / 52)));
      const len = p.h * (0.5 + r() * 0.26);
      const y0 = p.y + (p.h - len) * (0.3 + r() * 0.3);
      for (let i = 0; i < count; i++) {
        const x = p.x + p.w / 2 + (i - (count - 1) / 2) * 52 - 10;
        // Floor slabs break each slit into storeys.
        for (let y = y0; y + 30 < y0 + len; y += 76) slit({ x, y, w: 20, h: Math.min(62, y0 + len - y) }, h);
      }
    } else if (p.w > 210 && pick < 0.8) {
      const y0 = p.y + p.h * (0.26 + r() * 0.2);
      for (let k = 0; k < 2 && y0 + k * 46 + 18 < p.y + p.h - 26; k++)
        for (let x = p.x + 28; x + 40 < p.x + p.w - 22; x += 66) slit({ x, y: y0 + k * 46, w: Math.min(54, p.x + p.w - 22 - x), h: 17 }, h);
    }
  }
}

/** Heaved road slabs: ragged expansion joints, hairline cracks, tar seams and chipped lips. */
function paintAsphalt(g: Ctx) {
  const r = rng(404);
  g.fillStyle = ink(0.12, 0.16, 0.9);
  g.fillRect(0, 0, SIZE, SIZE);
  g.lineJoin = g.lineCap = 'round';
  const [w, h] = [SIZE / 4, SIZE / 2];
  for (let row = 0; row < 2; row++)
    for (let col = 0; col < 4; col++) {
      const x = col * w + row * w * 0.42, y = row * h;
      const gap = 5;
      const corners: Pt[] = [[x + gap, y + gap], [x + w - gap, y + gap], [x + w - gap, y + h - gap], [x + gap, y + h - gap]];
      const pts: Pt[] = [];
      corners.forEach(([ax, ay], i) => {
        const [bx, by] = corners[(i + 1) % 4];
        const len = Math.hypot(bx - ax, by - ay);
        const [nx, ny] = [(ay - by) / len, (bx - ax) / len];
        const n = Math.round(len / 15);
        let drift = 0;
        for (let k = 0; k < n; k++) {
          drift = drift * 0.72 + (r() - 0.5) * 5;
          const chip = r() > 0.95 ? 6 + r() * 9 : 0; // bites taken out of the lip
          const inward = Math.max(-3, drift) + chip + (k === 0 ? 5 : 0);
          pts.push([ax + ((bx - ax) * k) / n + nx * inward, ay + ((by - ay) * k) / n + ny * inward]);
        }
      });
      const top = 0.54 + r() * 0.16;
      const tone = 0.56 + r() * 0.24;
      wrapped(g, () => {
        g.beginPath();
        pts.forEach(([px, py]) => g.lineTo(px, py));
        g.closePath();
        g.fillStyle = ink(top, tone, 0.78);
        g.fill();
        g.clip();
        for (let k = 0; k < 7; k++) { // worn, rounded lip
          g.strokeStyle = ink(lerp(top, 0.34, k / 6), tone * lerp(1.12, 0.8, k / 6), 0.8);
          g.lineWidth = 16 - k * 2.2;
          g.stroke();
        }
      });
    }
  const wander = (n: number, step: number, turn: number): Pt[] => {
    let [x, y, a] = [r() * SIZE, r() * SIZE, r() * 6.283];
    return Array.from({ length: n }, () => {
      a += (r() - 0.5) * turn;
      return [(x += Math.cos(a) * step), (y += Math.sin(a) * step)] as const;
    });
  };
  const line = (pts: Pt[], width: number, style: string) => {
    g.strokeStyle = style;
    g.lineWidth = width;
    wrapped(g, () => {
      g.beginPath();
      pts.forEach(([x, y]) => g.lineTo(x, y));
      g.stroke();
    });
  };
  for (let i = 0; i < 9; i++) {
    const crack = wander(10 + r() * 16, 12, 1.5);
    line(crack, 5, ink(0.46, 0.46, 0.84));
    line(crack, 2.2, ink(0.16, 0.16, 0.92));
  }
  for (let i = 0; i < 3; i++) line(wander(16, 16, 0.7), 8 + r() * 4, ink(0.62, 0.2, 0.42)); // glossy tar repairs
}

/** Carves all three surfaces in memory; nothing is fetched. */
export function buildAssets(anisotropy: number): GameAssets {
  const grain = makeGrain();
  const armor = bake(paintArmor, {
    lo: [0.2, 0.2, 0.22], hi: [0.94, 0.96, 1], relief: 0.52, grit: [0.009, 0.065, 0.06], stain: [0.14, 0.1], brush: 0.08, wear: 0.44, metal: 0.87,
  }, grain, anisotropy);
  const facade = bake(paintFacade, {
    lo: [0, 0, 0], hi: [0.155, 0.165, 0.185], relief: 1.5, grit: [0.03, 0.34, 0.1], stain: [0.5, 0.12], brush: 0, wear: 0.5, metal: 0,
  }, grain, anisotropy);
  const asphalt = bake(paintAsphalt, {
    lo: [0.05, 0.055, 0.06], hi: [0.95, 0.98, 1], relief: 1.7, grit: [0.09, 0.55, 0.16], stain: [0.6, 0.2], brush: 0, wear: 0.5, metal: 0,
  }, grain, anisotropy);
  return {
    asphalt, facade, armor,
    dispose() {
      for (const s of [asphalt, facade, armor]) for (const t of [s.map, s.normalMap, s.roughnessMap]) t.dispose();
    },
  };
}
