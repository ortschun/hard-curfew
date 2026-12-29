import * as THREE from 'three';

/** How a part picks its colour. Everything but `raw` is resolved per entity from its team palette. */
export const RAW = 0;
export const PAINT = 1;
export const GLOW = 2;
export const TRIM = 3;
export const METAL = 4;

export interface PartOpts {
  /** Vertex colour; for team slots this acts as a shade multiplier. */
  c?: number;
  slot?: number;
  /** Emissive strength; > 1 blooms. */
  glow?: number;
  rx?: number;
  ry?: number;
  rz?: number;
  /** Chamfer width in world units (boxes and plates). Defaults to the kit's own. */
  bevel?: number;
  /** Scale of the top face relative to the bottom (boxes only). */
  tx?: number;
  tz?: number;
  /** Shift of the top face (boxes only). */
  sx?: number;
  sz?: number;
}

type V3 = [number, number, number];

const m = new THREE.Matrix4();
const q = new THREE.Quaternion();
const e = new THREE.Euler();
const one = new THREE.Vector3(1, 1, 1);
const p = new THREE.Vector3();
const a = new THREE.Vector3();
const b = new THREE.Vector3();
const c = new THREE.Vector3();
const n = new THREE.Vector3();
const vn = new THREE.Vector3();
const col = new THREE.Color();

/** Box faces as corner indices, counter-clockwise from outside. Corners: bit 0 = +x, 1 = +z, 2 = +y. */
const FACES = [[2, 3, 7, 6], [1, 0, 4, 5], [3, 1, 5, 7], [0, 2, 6, 4], [6, 7, 5, 4], [0, 1, 3, 2]];
/** Below this a chamfer is under a pixel wide, so thin strips stay plain boxes. */
const MIN_BEVEL = 0.012;

const step = (from: V3, to: V3, by: number): V3 => {
  const d = Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]) || 1;
  const k = Math.min(by / d, 0.45);
  return [(to[0] - from[0]) * k, (to[1] - from[1]) * k, (to[2] - from[2]) * k];
};

/**
 * Builds one merged geometry out of many primitive parts, so an entire articulated limb (or the
 * whole city) costs a single draw call. Flat faces with chamfered edges: every plate gets a thin
 * facet that turns toward some light and draws a highlight along its rim.
 */
export class Kit {
  private pos: number[] = [];
  private nor: number[] = [];
  private col: number[] = [];
  private fx: number[] = [];
  private uv: number[] = [];
  uvOffset: [number, number] = [0, 0];

  /** `tile`: world units covered by one texture tile. `bevel`: default chamfer width. */
  constructor(private readonly tile = 4, private readonly bevel = 0) {}

  box(w: number, h: number, d: number, x: number, y: number, z: number, o: PartOpts = {}): this {
    const { tx = 1, tz = 1, sx = 0, sz = 0 } = o;
    const v = Array.from({ length: 8 }, (_, i): V3 => {
      const top = i & 4;
      return [
        ((i & 1 ? w : -w) / 2) * (top ? tx : 1) + (top ? sx : 0),
        (top ? h : -h) / 2,
        ((i & 2 ? d : -d) / 2) * (top ? tz : 1) + (top ? sz : 0),
      ];
    });
    this.place(x, y, z, o);
    const cut = Math.min(o.bevel ?? this.bevel, Math.min(w, h, d) * 0.3);
    if (cut < MIN_BEVEL) {
      for (const f of FACES) this.quad(v[f[0]], v[f[1]], v[f[2]], v[f[3]], o);
      return this;
    }
    // Pull each face in from its own edges; the gaps left behind become the chamfers.
    const inset = new Map<number, V3>(); // face * 8 + corner
    FACES.forEach((f, fi) => f.forEach((corner, k) => {
      const s = step(v[corner], v[f[(k + 1) & 3]], cut);
      const t = step(v[corner], v[f[(k + 3) & 3]], cut);
      inset.set(fi * 8 + corner, v[corner].map((base, i) => base + s[i] + t[i]) as V3);
    }));
    const at = (fi: number, corner: number) => inset.get(fi * 8 + corner)!;
    FACES.forEach((f, fi) => {
      this.quad(at(fi, f[0]), at(fi, f[1]), at(fi, f[2]), at(fi, f[3]), o);
      f.forEach((from, k) => {
        const to = f[(k + 1) & 3];
        const other = FACES.findIndex((g, gi) => gi !== fi && g.includes(from) && g.includes(to));
        if (other > fi) this.quad(at(fi, to), at(fi, from), at(other, from), at(other, to), o);
      });
    });
    for (let corner = 0; corner < 8; corner++) {
      const [f0, f1, f2] = FACES.flatMap((f, fi) => (f.includes(corner) ? [fi] : []));
      const [i, j, k] = [at(f0, corner), at(f1, corner), at(f2, corner)];
      // Wind the corner facet so that it faces away from the box centre.
      n.fromArray(j).sub(a.fromArray(i)).cross(c.fromArray(k).sub(a));
      if (n.dot(a) > 0) this.tri(i, j, k, o);
      else this.tri(i, k, j, o);
    }
    return this;
  }

  /**
   * Armour plate: a convex side profile of [z, y] points extruded `w` wide along X, chamfered
   * all the way round both cheeks. `pinch` shrinks the +X cheek so shoulders and cowls taper; a
   * negative width mirrors the plate for the other side of the machine.
   */
  plate(profile: readonly (readonly [number, number])[], w: number, x: number, y: number, z: number, o: PartOpts & { pinch?: number } = {}): this {
    this.place(x, y, z, o);
    const area = profile.reduce((s, [z0, y0], i) => {
      const [z1, y1] = profile[(i + 1) % profile.length];
      return s + z0 * y1 - z1 * y0;
    }, 0);
    const dir = Math.sign(w);
    w = Math.abs(w);
    const pts = area * dir > 0 ? [...profile] : [...profile].reverse();
    const cz = pts.reduce((s, v) => s + v[0], 0) / pts.length;
    const cy = pts.reduce((s, v) => s + v[1], 0) / pts.length;
    const cut = Math.min(o.bevel ?? this.bevel, w * 0.4);
    // Each ring: x position, and how far its outline is pulled toward the middle.
    const ring = (px: number, pull: number, scale: number) => pts.map(([pz, py]): V3 => {
      const d = Math.hypot(pz - cz, py - cy) || 1;
      const k = scale * Math.max(0.2, 1 - pull / d);
      return [px * dir, cy + (py - cy) * k, cz + (pz - cz) * k];
    });
    const far = o.pinch ?? 1;
    const at = (t: number) => 1 + (far - 1) * t; // scale across the width
    const rings = [
      ring(-w / 2, cut * 1.3, 1), ring(-w / 2 + cut, 0, at(cut / w)), ring(w / 2 - cut, 0, at(1 - cut / w)), ring(w / 2, cut * 1.3, far),
    ];
    const last = pts.length - 1;
    for (let r = 0; r < 3; r++)
      for (let i = 0; i <= last; i++) {
        const j = i === last ? 0 : i + 1;
        this.quad(rings[r][j], rings[r][i], rings[r + 1][i], rings[r + 1][j], o);
      }
    for (let i = 1; i < last; i++) {
      this.tri(rings[3][0], rings[3][i + 1], rings[3][i], o);
      this.tri(rings[0][0], rings[0][i], rings[0][i + 1], o);
    }
    return this;
  }

  /**
   * Turns a [radius, y] outline about local Y: nozzles, joints, rings. The outline runs so that
   * the solid lies on its left, i.e. bottom to top on the outside. Twelve or more segments shade
   * smoothly around the axis; fewer read as a machined n-gon.
   */
  lathe(outline: readonly (readonly [number, number])[], seg: number, x: number, y: number, z: number, o: PartOpts = {}): this {
    this.place(x, y, z, o);
    const off = Math.PI / seg;
    const smooth = seg >= 12;
    for (let k = 1; k < outline.length; k++) {
      const [r0, y0] = outline[k - 1], [r1, y1] = outline[k];
      const len = Math.hypot(r1 - r0, y1 - y0) || 1;
      const [nr, ny] = [(y1 - y0) / len, (r0 - r1) / len];
      for (let i = 0; i < seg; i++) {
        const t0 = (i / seg) * Math.PI * 2 + off, t1 = ((i + 1) / seg) * Math.PI * 2 + off;
        const s0 = Math.sin(t0), c0 = Math.cos(t0), s1 = Math.sin(t1), c1 = Math.cos(t1);
        const [v0, v1, v2, v3]: V3[] = [[s0 * r0, y0, c0 * r0], [s1 * r0, y0, c1 * r0], [s1 * r1, y1, c1 * r1], [s0 * r1, y1, c0 * r1]];
        const n0: V3 | undefined = smooth ? [s0 * nr, ny, c0 * nr] : undefined;
        const n1: V3 | undefined = smooth ? [s1 * nr, ny, c1 * nr] : undefined;
        this.tri(v0, v1, v2, o, n0, n1, n1);
        this.tri(v0, v2, v3, o, n0, n1, n0);
      }
    }
    return this;
  }

  /** Cylinder / cone / n-gon prism along local Y. `r` bottom radius, `rt` top radius. */
  cyl(r: number, rt: number, h: number, seg: number, x: number, y: number, z: number, o: PartOpts = {}): this {
    return this.lathe([[0, -h / 2], [r, -h / 2], [rt, h / 2], [0, h / 2]], seg, x, y, z, o);
  }

  /** Cylinder along local Z; `r` back radius, `rf` front radius. */
  barrel(r: number, rf: number, len: number, seg: number, x: number, y: number, z: number, o: PartOpts = {}): this {
    return this.cyl(r, rf, len, seg, x, y, z, { ...o, rx: Math.PI / 2 });
  }

  /** Flat ring (washer) lying in XZ with a square profile. */
  ring(ri: number, ro: number, h: number, seg: number, x: number, y: number, z: number, o: PartOpts = {}): this {
    return this.lathe([[ri, -h / 2], [ro, -h / 2], [ro, h / 2], [ri, h / 2], [ri, -h / 2]], seg, x, y, z, o);
  }

  /** Mirrors a set of parts across X. */
  both(fn: (side: 1 | -1) => void): this {
    fn(1);
    fn(-1);
    return this;
  }

  build(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aFx', new THREE.Float32BufferAttribute(this.fx, 2));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    return g;
  }

  private place(x: number, y: number, z: number, o: PartOpts) {
    q.setFromEuler(e.set(o.rx ?? 0, o.ry ?? 0, o.rz ?? 0));
    m.compose(p.set(x, y, z), q, one);
  }

  private quad(v0: V3, v1: V3, v2: V3, v3: V3, o: PartOpts) {
    this.tri(v0, v1, v2, o);
    this.tri(v0, v2, v3, o);
  }

  /** Vertex normals are optional; without them the face shades flat. */
  private tri(v0: V3, v1: V3, v2: V3, o: PartOpts, n0?: V3, n1?: V3, n2?: V3) {
    a.fromArray(v0).applyMatrix4(m);
    b.fromArray(v1).applyMatrix4(m);
    c.fromArray(v2).applyMatrix4(m);
    n.subVectors(b, a).cross(p.subVectors(c, a));
    if (n.lengthSq() < 1e-12) return;
    n.normalize();
    col.set(o.c ?? 0xffffff);
    const ax = Math.abs(n.x), ay = Math.abs(n.y), az = Math.abs(n.z);
    const own = [n0, n1, n2];
    [a, b, c].forEach((v, i) => {
      const given = own[i];
      if (given) vn.fromArray(given).applyQuaternion(q);
      else vn.copy(n);
      this.pos.push(v.x, v.y, v.z);
      this.nor.push(vn.x, vn.y, vn.z);
      this.col.push(col.r, col.g, col.b);
      this.fx.push(o.glow ?? 0, o.slot ?? RAW);
      const [ou, ov] = this.uvOffset;
      if (ay > ax && ay > az) this.uv.push(v.x / this.tile + ou, v.z / this.tile + ov);
      else if (ax > az) this.uv.push(v.z / this.tile + ou, v.y / this.tile + ov);
      else this.uv.push(v.x / this.tile + ou, v.y / this.tile + ov);
    });
  }
}
