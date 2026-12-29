import * as THREE from 'three';
import type { MechState, Vec2 } from '../game/types';
import { clamp, damp, lerp, smooth } from './palette';

const FOV = 60;
/** Seconds from the transform key to the chassis locking into its new shape. */
const LOCK_IN = 0.24;
/** Extra tilt of the lens above the mech, lifting the skyline into the top of the frame. */
const AHEAD = 11.5;
/** Height the lens looks at. Split halves look lower, which lifts the mech clear of its corner panel. */
const LOOK = 2.4;
const SPLIT_LOOK = 0;
/** How quickly the rig closes on its mech, per second. */
const FOLLOW = 13;

/**
 * Fixed-heading 3/4 chase camera. `side` is +1 when sitting south of the mech looking north
 * (Blue) and -1 when sitting north looking south (Red), so "up" is always toward the enemy.
 */
export class ChaseCamera {
  readonly cam = new THREE.PerspectiveCamera(FOV, 1, 1, 900);
  /** Point the see-through hole and rain volume centre on. */
  readonly focus = new THREE.Vector3();
  private readonly at = new THREE.Vector3();
  private readonly lead = new THREE.Vector3();
  private hover = 0;
  private trauma = 0;
  /** Seconds since the last transform began. */
  private morph = Infinity;
  private ready = false;
  /** Steady copy used for mouse picking so aim does not jitter with the shake. */
  private readonly steady = new THREE.PerspectiveCamera(FOV, 1, 1, 900);
  private readonly ray = new THREE.Raycaster();
  private readonly plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly hit = new THREE.Vector3();

  constructor(private readonly side: 1 | -1, layer: number, private readonly spawn: Vec2) {
    this.cam.layers.enable(layer);
  }

  reset() {
    this.ready = false;
    this.trauma = 0;
    this.morph = Infinity;
  }

  /** The lens tightens while the machine folds, then kicks wide as it locks in. */
  punch() {
    this.morph = 0;
  }

  shake(x: number, z: number, k: number) {
    const d = Math.hypot(x - this.at.x, z - this.at.z);
    this.trauma = Math.min(1, this.trauma + k * clamp(1 - d / 34));
  }

  update(m: MechState, aspect: number, time: number, dt: number, zoom: number) {
    // While down, linger on the wreck, then drift home to the respawn hologram.
    const home = !m.alive && m.respawnTimer < 2.4;
    // Aim ahead by exactly the distance the follow damping trails, so running at the lens cannot sink the feet into the HUD.
    const trail = m.alive ? 1 / FOLLOW : 0;
    const tx = home ? this.spawn.x : m.x + m.vx * trail;
    const tz = home ? this.spawn.z : m.z + m.vz * trail;
    const far = Math.hypot(tx - this.at.x, tz - this.at.z);
    if (!this.ready) this.at.set(tx, 0, tz);
    else {
      const k = damp(far > 14 ? 5 : FOLLOW, dt);
      this.at.x = lerp(this.at.x, tx, k);
      this.at.z = lerp(this.at.z, tz, k);
    }
    const narrow = clamp(aspect / 1.5, 0.5, 1); // half a screen has half the room to look sideways
    const lx = m.alive ? (m.vx * 0.2 + Math.sin(m.aimYaw) * 2.6) * narrow : 0;
    const lz = m.alive ? (m.vz * 0.2 + Math.cos(m.aimYaw) * 2.6) * 0.3 * narrow : 0; // foreshortened axis: keep the feet in frame
    this.lead.lerp(this.hit.set(clamp(lx, -6, 6), 0, clamp(lz, -6, 6)), this.ready ? damp(2.8, dt) : 1);
    this.hover = this.ready ? lerp(this.hover, smooth(0, 1, m.transformProgress), damp(3, dt)) : m.transformProgress;
    this.ready = true;

    // Low and close behind the shoulder: the line from lens to mech drops 33 degrees. Tall
    // split-screen halves back off only slightly, so both machines stay large.
    const fit = Math.pow(clamp(1.5 / aspect, 1, 1.8), 0.16) * zoom;
    const height = lerp(12.4, 13.6, this.hover) * fit;
    const back = lerp(14.4, 17.2, this.hover) * fit;
    const x = this.at.x + this.lead.x;
    const z = this.at.z + this.lead.z;
    const lookY = aspect < 1 ? SPLIT_LOOK : LOOK;
    this.place(this.steady, x, height, z + this.side * back, x, lookY, z - this.side * AHEAD, aspect);

    const before = this.morph;
    this.morph += dt;
    if (before < LOCK_IN && this.morph >= LOCK_IN) this.trauma = Math.min(1, this.trauma + 0.3);
    const since = this.morph - LOCK_IN;
    const fov = FOV + (since < 0 ? -3.5 * smooth(0, LOCK_IN, this.morph) : 6 * Math.exp(-since * 8));

    this.trauma = Math.max(0, this.trauma - dt * 1.5);
    const s = this.trauma * this.trauma;
    const n = (f: number, o: number) => Math.sin(time * f + o) * 0.6 + Math.sin(time * f * 1.71 + o * 2.3) * 0.4;
    this.place(this.cam, x + n(47, 1) * s * 1.5, height + n(53, 4) * s * 1.2, z + this.side * back + n(43, 7) * s * 1.2, x, lookY, z - this.side * AHEAD, aspect, fov);
    this.cam.rotateZ(n(39, 2) * s * 0.035);
    this.cam.updateMatrixWorld();
    this.focus.set(this.at.x, m.alive ? m.y + 2.4 : 1.5, this.at.z);
  }

  /** Slow aerial fly-around for the end-of-match beat. */
  orbit(cx: number, cz: number, radius: number, height: number, angle: number, lookY: number, aspect: number) {
    const r = radius * Math.pow(clamp(1.5 / aspect, 1, 1.8), 0.4);
    this.place(this.cam, cx + Math.sin(angle) * r, height, cz + Math.cos(angle) * r, cx, lookY, cz, aspect);
    this.steady.copy(this.cam, false);
    this.focus.set(cx, 2, cz);
    this.ready = false;
  }

  /** A composed shot from one point to another, for the title. */
  shot(from: THREE.Vector3, to: THREE.Vector3, fov: number, aspect: number) {
    this.place(this.cam, from.x, from.y, from.z, to.x, to.y, to.z, aspect, fov);
    this.focus.copy(to);
    this.ready = false;
  }

  /** NDC (-1..1) to the y=0 ground plane. A cursor on the skyline aims at the far street below it. */
  pick(nx: number, ny: number): Vec2 | null {
    this.ray.setFromCamera(new THREE.Vector2(nx, ny), this.steady);
    const d = this.ray.ray.direction;
    if (d.y > -0.08) d.setY(-0.08).normalize();
    return this.ray.ray.intersectPlane(this.plane, this.hit) ? { x: this.hit.x, z: this.hit.z } : null;
  }

  private place(c: THREE.PerspectiveCamera, x: number, y: number, z: number, lx: number, ly: number, lz: number, aspect: number, fov = FOV) {
    c.position.set(x, y, z);
    c.up.set(0, 1, 0);
    c.lookAt(lx, ly, lz);
    if (c.aspect !== aspect || c.fov !== fov) {
      c.aspect = aspect;
      c.fov = fov;
      c.updateProjectionMatrix();
    }
    c.updateMatrixWorld();
  }
}
