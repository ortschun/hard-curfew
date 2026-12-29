import * as THREE from 'three';
import type { ArenaMap, Vec2 } from '../game/types';
import { rng } from './palette';

export type Ctx = CanvasRenderingContext2D;

export function canvas(w: number, h: number, draw: (g: Ctx) => void): HTMLCanvasElement {
  const el = document.createElement('canvas');
  el.width = w;
  el.height = h;
  draw(el.getContext('2d', { willReadFrequently: true })!);
  return el;
}

function tex(el: HTMLCanvasElement, srgb: boolean, repeat: boolean): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(el);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

/** Tileable value noise in 0..1. */
export function tileNoise(size: number, cells: number, seed: number): Float32Array {
  const r = rng(seed);
  const grid = Float32Array.from({ length: cells * cells }, () => r());
  // Cell index, its neighbour and the eased blend weight are the same for every row and column.
  const lo = new Uint16Array(size), hi = new Uint16Array(size), w = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    const g = (i / size) * cells;
    lo[i] = Math.floor(g);
    hi[i] = (lo[i] + 1) % cells;
    const f = g - lo[i];
    w[i] = f * f * (3 - 2 * f);
  }
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const a = lo[y] * cells, b = hi[y] * cells, k = w[y];
    for (let x = 0; x < size; x++) {
      const top = grid[a + lo[x]] + (grid[a + hi[x]] - grid[a + lo[x]]) * w[x];
      const bot = grid[b + lo[x]] + (grid[b + hi[x]] - grid[b + lo[x]]) * w[x];
      out[y * size + x] = top + (bot - top) * k;
    }
  }
  return out;
}

/** R = grain, G = fine wear, B = puddle mask, for the wet street shader. */
export function groundDetail(): THREE.Texture {
  const S = 512;
  const n1 = tileNoise(S, 6, 11);
  const n2 = tileNoise(S, 17, 12);
  const n3 = tileNoise(S, 64, 13);
  const n4 = tileNoise(S, 256, 14);
  const el = canvas(S, S, (g) => {
    const img = g.createImageData(S, S);
    for (let i = 0; i < S * S; i++) {
      const puddle = n1[i] * 0.62 + n2[i] * 0.28 + n3[i] * 0.1;
      img.data[i * 4] = 255 * (0.25 + 0.3 * n3[i] + 0.45 * n4[i]);
      img.data[i * 4 + 1] = 255 * (0.4 * n2[i] + 0.6 * n3[i]);
      img.data[i * 4 + 2] = 255 * puddle;
      img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  });
  return tex(el, false, true);
}

/** Lit windows for distant towers. One tile = 24 x 24 world units: 12 floors by 16 bays. */
export function windowLights(): THREE.Texture {
  const S = 1024;
  const floors = 12;
  const bays = 16;
  const fh = S / floors;
  const bw = S / bays;
  const r = rng(2098);
  const warm = ['#ffc47d', '#ff9234', '#ffe3ae'];
  const cool = ['#89bce6', '#669ada', '#cce6ff'];
  const el = canvas(S, S, (g) => {
    g.fillStyle = '#000';
    g.fillRect(0, 0, S, S);
    for (let f = 0; f < floors; f++) {
      const ribbon = r() > 0.41; // full-width office floor
      const pal = f % 3 === 1 ? cool : warm;
      const pad = ribbon ? 2 : 11;
      for (let bay = 0; bay < bays; bay++) {
        if (r() > (ribbon ? 0.88 : 0.4)) continue;
        const [x, y, w, h] = [bay * bw + pad, f * fh + 15, bw - pad * 2, fh - 28];
        // Ceiling spill, deep sill, mullions and the occasional lowered blind.
        const tone = pal[Math.floor(r() * 3)];
        const light = g.createLinearGradient(x, y, x, y + h);
        light.addColorStop(0, '#fffaed');
        light.addColorStop(0.16, tone);
        light.addColorStop(0.56, tone);
        light.addColorStop(1, '#433550');
        g.globalAlpha = 0.46 + r() * 0.54;
        g.fillStyle = light;
        g.fillRect(x, y, w, h);
        g.globalAlpha = 0.7;
        g.fillStyle = '#101322';
        g.fillRect(x + w * 0.5 - 1, y, 2, h);
        if (r() < 0.35) g.fillRect(x, y, w, h * r() * 0.7);
        if (r() < 0.6) g.fillRect(x + w * 0.1, y + h * 0.68, w * 0.28, 0.32 * h);
      }
    }
  });
  return tex(el, true, true);
}

export const SIGNS = 8;
/** Billboards on the left, vertical lightboxes on the right; see `signUv`. */
export function signAtlas(): THREE.Texture {
  const W = 2048;
  const H = 1024;
  const cw = W / 4;
  const ch = H / 4;
  const signs: [string, string, string, string][] = [
    ['CURFEW 22:00', 'STREETS CLOSED', '#ff2a3c', '#ffb0b0'],
    ['METRO GRID', 'POWER IS ORDER', '#2a9dff', '#c8f0ff'],
    ['SOLAR RAMEN', 'OPEN 26 HRS', '#ff8a2a', '#ffd9a0'],
    ['NULL SIGNAL', 'NO CARRIER', '#ff2e88', '#ffc0dc'],
    ['FLOODGATE 04', 'KEEP CLEAR', '#2affc6', '#d8fff4'],
    ['KINETIC DRYDOCK', 'BAY 11 REFIT', '#ffc030', '#fff0c0'],
    ['SECTOR 9 RAIL', 'LAST TRAIN 21:40', '#b45cff', '#e6ccff'],
    ['RAIN TRANSIT', 'COVERED WALKWAYS', '#9dff3c', '#eaffc8'],
  ];
  const el = canvas(W, H, (g) => {
    g.fillStyle = '#000';
    g.fillRect(0, 0, W, H);
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    signs.forEach(([a, b, c1, c2], i) => {
      const x = (i % 2) * cw;
      const y = Math.floor(i / 2) * ch;
      const gr = g.createLinearGradient(x, y, x, y + ch);
      gr.addColorStop(0, '#0a0e18');
      gr.addColorStop(1, '#16101f');
      g.fillStyle = gr;
      g.fillRect(x, y, cw, ch);
      g.strokeStyle = c1;
      g.lineWidth = 7;
      g.strokeRect(x + 14, y + 14, cw - 28, ch - 28);
      g.fillStyle = c1;
      g.font = '900 84px "Arial Black", Impact, sans-serif';
      g.fillText(a, x + cw / 2, y + ch * 0.42, cw - 70);
      g.fillStyle = c2;
      g.font = '700 38px Arial, sans-serif';
      g.fillText(b, x + cw / 2, y + ch * 0.74, cw - 90);
      g.fillStyle = 'rgba(0,0,0,0.3)';
      for (let s = 0; s < ch; s += 6) g.fillRect(x, y + s, cw, 2);

      const label = ['CURFEW', 'METRO', 'RAMEN', 'SIGNAL', 'GATE', 'DOCK', 'RAIL', 'TRANSIT'][i];
      const left = W / 2 + i * 128;
      const cx = left + 64;
      g.fillStyle = c1;
      g.fillRect(left + 7, 8, 114, H - 16);
      g.strokeStyle = c2;
      g.lineWidth = 4;
      g.strokeRect(left + 14, 16, 100, H - 32);
      g.fillStyle = '#ffffff';
      g.font = '900 92px Arial, sans-serif';
      for (let j = 0; j < label.length; j++) g.fillText(label[j], cx, H / 2 + (j - (label.length - 1) / 2) * 111 + 4);
      for (const y of [58, H - 58]) for (let n = -1; n <= 1; n++) g.fillRect(cx - 31, y + n * 12, 62, 5);
    });
  });
  return tex(el, true, false);
}

export function signUv(i: number): [number, number, number, number] {
  if (i >= SIGNS) {
    const x = 0.5 + (i - SIGNS) / 16;
    return [x, 0, x + 1 / 16, 1];
  }
  const u = (i % 2) * 0.25;
  const v = 1 - (Math.floor(i / 2) + 1) * 0.25;
  return [u, v, u + 0.25, v + 0.25];
}

/** Holographic faction crest, white on black; tinted in the shader. */
export function emblemTexture(team: 'blue' | 'red'): THREE.Texture {
  const S = 512;
  const el = canvas(S, S, (g) => {
    g.fillStyle = '#000';
    g.fillRect(0, 0, S, S);
    g.translate(S / 2, S / 2);
    g.strokeStyle = g.fillStyle = '#fff';
    const arc = (radius: number, from: number, to: number, width: number) => {
      g.lineWidth = width;
      g.beginPath();
      g.arc(0, 0, radius, from, to);
      g.stroke();
    };
    if (team === 'blue') {
      // Metro Tactical: stacked chevrons inside a broken ring.
      for (let i = 0; i < 3; i++) {
        const a = -Math.PI / 2 + (i * Math.PI * 2) / 3;
        arc(208, a + 0.2, a + (Math.PI * 2) / 3 - 0.2, 30);
        arc(166, a + 0.34, a + (Math.PI * 2) / 3 - 0.34, 7);
      }
      for (const [y, k] of [[-72, 1], [2, 1], [76, 0.62]]) {
        g.beginPath();
        for (const [px, py] of [[0, -44], [112, 40], [112, 84], [0, 4], [-112, 84], [-112, 40]]) g.lineTo(px * k, y + py * k);
        g.closePath();
        g.fill();
      }
    } else {
      // NULL SAINT: a halo split down the middle over a vertical slit eye.
      for (const s of [0, Math.PI]) {
        arc(204, s - 1.22, s + 1.22, 26);
        arc(160, s - 0.92, s + 0.92, 8);
      }
      const lens = (w: number, h: number) => {
        g.beginPath();
        g.moveTo(0, -h);
        g.quadraticCurveTo(w, 0, 0, h);
        g.quadraticCurveTo(-w, 0, 0, -h);
        g.closePath();
      };
      lens(150, 236);
      g.globalAlpha = 0.42;
      g.fill();
      g.globalAlpha = 1;
      g.lineWidth = 12;
      g.stroke();
      lens(44, 168);
      g.fill();
    }
  });
  return tex(el, false, false);
}

const path = (g: Ctx, pts: Vec2[]) => {
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(p.x, p.z) : g.moveTo(p.x, p.z)));
};

/** Scales a canvas so drawing happens directly in world XZ units. */
function worldSpace(g: Ctx, map: ArenaMap, size: number) {
  g.scale(size / map.width, size / map.depth);
  g.translate(map.halfW, map.halfD);
}

/** Whole-arena albedo: sidewalks, asphalt lanes, plaza, stains and worn paint. */
export function groundMacro(map: ArenaMap): THREE.Texture {
  const S = 2048;
  const r = rng(404);
  const el = canvas(S, S, (g) => {
    worldSpace(g, map, S);
    const { halfW, halfD } = map;
    g.fillStyle = '#3c4351';
    g.fillRect(-halfW, -halfD, map.width, map.depth);
    for (let z = -halfD; z < halfD; z += 4)
      for (let x = -halfW; x < halfW; x += 4) {
        const v = r();
        g.fillStyle = v > 0.5 ? `rgba(255,255,255,${(v - 0.5) * 0.12})` : `rgba(0,0,0,${(0.5 - v) * 0.4})`;
        g.fillRect(x, z, 4, 4);
      }
    // Asphalt lanes with kerbs, following the real unit waypoints.
    const lanes = Object.values(map.lanes);
    const cross: Vec2[][] = [22, -22].map((z) => [{ x: -46, z }, { x: 46, z }]);
    g.lineJoin = 'round';
    for (const [w, col] of [[17, '#6b7486'], [16.2, '#141922'], [15.4, '#252b37']] as const) {
      g.lineWidth = w;
      g.strokeStyle = col;
      for (const l of lanes) {
        path(g, l);
        g.stroke();
      }
      g.lineWidth = w * 0.62;
      for (const l of cross) {
        path(g, l);
        g.stroke();
      }
    }
    // HQ aprons and the central plaza.
    for (const s of [1, -1]) {
      g.fillStyle = s > 0 ? '#24344f' : '#43242c';
      g.fillRect(-15, s > 0 ? 50 : -78, 30, 28);
      g.strokeStyle = s > 0 ? '#5d86c4' : '#b04a55';
      g.lineWidth = 0.35;
      g.strokeRect(-14.4, s > 0 ? 50.6 : -77.4, 28.8, 26.8);
    }
    g.fillStyle = '#3a404e';
    g.beginPath();
    g.arc(0, 0, 16, 0, 7);
    g.fill();
    for (const [rad, col, w] of [[15.6, '#5c5038', 0.4], [12.6, '#1b202b', 0.5], [9.6, '#5c5038', 0.3]] as const) {
      g.strokeStyle = col;
      g.lineWidth = w;
      g.beginPath();
      g.arc(0, 0, rad, 0, 7);
      g.stroke();
    }
    g.strokeStyle = 'rgba(16,20,28,0.8)';
    g.lineWidth = 0.18;
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      g.beginPath();
      g.moveTo(Math.cos(a) * 9.6, Math.sin(a) * 9.6);
      g.lineTo(Math.cos(a) * 16, Math.sin(a) * 16);
      g.stroke();
    }
    // Zebra crossings where the cross streets meet the lanes.
    g.fillStyle = 'rgba(205,214,228,0.5)';
    for (const x of [-46, 0, 46])
      for (const z of [30.5, 13.8, -13.8, -30.5])
        for (let k = -6; k <= 6; k += 1.5) if (Math.hypot(x, z) > 17) g.fillRect(x + k - 0.4, z - 1.2, 0.8, 2.4);
    // Tyre marks, scorches, patched tar.
    for (let i = 0; i < 260; i++) {
      const x = (r() * 2 - 1) * halfW, z = (r() * 2 - 1) * halfD;
      const rad = 0.6 + r() * 3.4;
      const gr = g.createRadialGradient(x, z, 0, x, z, rad);
      gr.addColorStop(0, `rgba(4,6,10,${0.16 + r() * 0.3})`);
      gr.addColorStop(1, 'rgba(4,6,10,0)');
      g.fillStyle = gr;
      g.fillRect(x - rad, z - rad, rad * 2, rad * 2);
    }
    for (let i = 0; i < 70; i++) {
      g.fillStyle = `rgba(${r() > 0.5 ? '10,13,19' : '88,96,112'},${0.14 + r() * 0.2})`;
      g.fillRect((r() * 2 - 1) * halfW, (r() * 2 - 1) * halfD, 1.5 + r() * 5, 1 + r() * 4);
    }
    // The road is opaque. Store a soft footprint in alpha to shade reflection and albedo together.
    g.globalCompositeOperation = 'destination-out';
    g.fillStyle = 'rgba(0,0,0,0.155)';
    for (const b of map.blocks) {
      for (let i = 1; i <= 10; i++) {
        const pad = 0.12 + 0.023 * i * i;
        g.beginPath();
        g.roundRect(b.x - b.w / 2 - pad, b.z - b.d / 2 - pad, b.w + pad * 2, b.d + pad * 2, pad);
        g.fill();
      }
    }
  });
  const t = tex(el, true, false);
  t.anisotropy = 16;
  return t;
}

/** Low-res light spill: every neon source smeared onto the wet street. */
export function groundSpill(map: ArenaMap): THREE.Texture {
  const S = 1024;
  const el = canvas(S, S, (g) => {
    g.fillStyle = '#000';
    g.fillRect(0, 0, S, S);
    worldSpace(g, map, S);
    g.globalCompositeOperation = 'lighter';
    const pool = (x: number, z: number, rad: number, rgb: string, k: number) => {
      const gr = g.createRadialGradient(x, z, 0, x, z, rad);
      gr.addColorStop(0, `rgba(${rgb},${k})`);
      gr.addColorStop(0.4, `rgba(${rgb},${k * 0.42})`);
      gr.addColorStop(1, `rgba(${rgb},0)`);
      g.fillStyle = gr;
      g.fillRect(x - rad, z - rad, rad * 2, rad * 2);
    };
    pool(0, 65, 34, '20,110,255', 0.34);
    pool(0, -65, 34, '255,36,44', 0.3);
    pool(0, 0, 22, '255,170,50', 0.1);
    const signs = ['255,46,136', '42,190,255', '255,150,50', '150,80,255', '40,255,190'];
    map.blocks.forEach((b, i) => {
      if (b.style === 'wall') return;
      const rgb = b.accent === 'blue' ? '30,130,255' : b.accent === 'red' ? '255,50,60' : signs[i % signs.length];
      pool(b.x, b.z, Math.max(b.w, b.d) * 1.25, rgb, b.style === 'building' ? 0.55 : 0.3);
    });
    for (const c of map.canals)
      for (let x = c.x - c.w / 2; x <= c.x + c.w / 2; x += 4)
        for (const s of [-1, 1]) pool(x, c.z + (s * c.d) / 2, 7, '16,210,190', 0.2);
    // Lane strips, tinted from red territory (north) to blue (south).
    for (const l of Object.values(map.lanes))
      for (let i = 1; i < l.length; i++) {
        const [p0, p1] = [l[i - 1], l[i]];
        const n = Math.ceil(Math.hypot(p1.x - p0.x, p1.z - p0.z) / 4);
        for (let k = 0; k < n; k++) {
          const x = p0.x + ((p1.x - p0.x) * k) / n;
          const z = p0.z + ((p1.z - p0.z) * k) / n;
          pool(x, z, 10, z > 12 ? '16,110,220' : z < -12 ? '220,50,40' : '150,120,90', 0.05);
        }
      }
  });
  return tex(el, true, false);
}
