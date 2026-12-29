import * as THREE from 'three';
import type { UnitKind, UnitState } from '../game/types';
import type { PbrSet } from './assets';
import type { Bars } from './bars';
import { GLOW, Kit, METAL, PAINT, TRIM } from './kit';
import { ArmorMaterial, glowShader, mirrored } from './materials';
import { TEAMS, clamp, damp, lerp, smooth } from './palette';
import type { Vfx } from './vfx';

interface UnitGeo {
  body: THREE.BufferGeometry;
  turret: THREE.BufferGeometry;
  rotor?: THREE.BufferGeometry;
  rotorAt?: [number, number, number][];
  /** Turret pivot, muzzle offsets (in turret space), bar height, blob size */
  pivot: [number, number, number];
  muzzles: [number, number, number][];
  top: number;
  size: number;
}

const DARK = 0x8a8a8a;
const STEEL = 0xb4b4b4;

/** Engine bell opening toward -Z, with the burner recessed inside. */
function nozzle(k: Kit, r: number, x: number, y: number, z: number, glow: number) {
  const rx = -Math.PI / 2;
  k.lathe([[0, 0], [r, 0], [r * 1.14, 0.12], [r, 0.62], [r * 0.86, 0.62], [r * 0.68, 0.2]], 16, x, y, z, { slot: METAL, rx })
    .lathe([[r * 0.7, 0.22], [0, 0.22]], 16, x, y, z, { slot: GLOW, glow, rx });
}

/** Hovertank: one low wedge. Every line falls toward the nose, so it reads as a blade on the road. */
function tankGeo(): UnitGeo {
  const k = new Kit(3, 0.06);
  k.plate([[2.6, 0.6], [2.2, 0.4], [-2.1, 0.4], [-2.4, 0.78], [-2.1, 1.2], [0.2, 1.24]], 2.5, 0, 0, 0, { slot: METAL, c: DARK })
    .box(2.6, 0.1, 3.8, 0, 0.36, -0.1, { slot: GLOW, glow: 1.3, bevel: 0 })
    .box(1.0, 0.16, 1.0, 0, 1.26, -1.55, { slot: METAL });
  for (let i = 0; i < 3; i++) k.box(0.8, 0.06, 0.12, 0, 1.36, -1.25 - i * 0.28, { slot: METAL, c: 0x303030, rx: -0.5 });
  k.both((s) => {
    // Glacis: two folded plates meeting on a raised centre seam
    k.plate([[2.95, 0.68], [2.7, 0.55], [-0.2, 0.9], [-0.2, 1.44], [0.55, 1.44]], s * 1.12, s * 0.58, 0, 0, { slot: PAINT, pinch: 0.86 })
      // Skirts
      .plate([[2.55, 0.52], [2.2, 0.28], [-2.3, 0.28], [-2.6, 0.7], [-2.1, 1.08], [0.9, 1.04]], s * 0.92, s * 1.66, 0, 0, { slot: METAL, pinch: 0.84 })
      .plate([[1.5, 1.0], [1.3, 0.84], [-1.9, 0.84], [-2.0, 1.14], [0.7, 1.18]], s * 0.8, s * 1.62, 0, 0, { slot: PAINT, pinch: 0.8 })
      .box(0.5, 0.05, 0.5, s * 1.6, 1.2, -0.2, { slot: TRIM })
      .box(0.07, 0.1, 3.5, s * 2.1, 0.52, -0.1, { slot: GLOW, glow: 2.4 })
      .box(0.46, 0.09, 0.1, s * 1.62, 0.74, 2.33, { c: 0xfff0d0, glow: 3.4 });
    for (let i = -1; i <= 1; i++) k.box(0.12, 0.34, 0.62, s * 2.1, 0.8, i * 1.15 - 0.2, { slot: METAL, c: DARK });
    nozzle(k, 0.3, s * 0.68, 0.84, -2.24, 3);
  });
  const t = new Kit(3, 0.05);
  t.cyl(1.02, 0.94, 0.2, 16, 0, 0.02, 0, { slot: METAL, c: DARK });
  t.both((s) => t
    .plate([[1.25, 0.24], [1.0, 0.08], [-1.15, 0.08], [-1.5, 0.3], [-1.2, 0.68], [0.15, 0.72]], s * 0.86, s * 0.44, 0, 0, { slot: PAINT, pinch: 0.76 })
    .plate([[0.2, 0.3], [-1.3, 0.3], [-1.5, 0.52], [-0.1, 0.58]], s * 0.2, s * 0.92, 0, 0, { slot: METAL })
    .box(0.12, 0.04, 0.7, s * 0.52, 0.73, -0.55, { slot: TRIM }));
  t.box(0.56, 0.42, 0.7, 0, 0.42, 1.0, { slot: METAL, tx: 0.8 })
    .barrel(0.19, 0.15, 2.3, 12, 0, 0.42, 2.3, { slot: METAL, c: STEEL })
    .barrel(0.25, 0.25, 0.5, 12, 0, 0.42, 1.7, { slot: METAL, c: DARK })
    .box(0.52, 0.3, 0.42, 0, 0.42, 3.42, { slot: METAL, c: DARK })
    .barrel(0.22, 0.22, 0.08, 12, 0, 0.42, 2.02, { slot: GLOW, glow: 2.2 })
    .box(0.36, 0.2, 0.4, -0.3, 0.82, -0.2, { slot: METAL })
    .box(0.24, 0.09, 0.05, -0.3, 0.84, 0.02, { slot: GLOW, glow: 3 })
    .box(0.035, 1.1, 0.035, 0.6, 1.2, -1.0, { slot: METAL, rx: -0.15 });
  return { body: k.build(), turret: t.build(), pivot: [0, 1.4, -0.35], muzzles: [[0, 0.42, 3.7]], top: 3.5, size: 4.4 };
}

/** Gunship: a needle fuselage slung between two ducted rotors. */
function chopperGeo(): UnitGeo {
  const k = new Kit(3, 0.05);
  k.box(0.1, 0.06, 2.4, 0, 0.67, -0.6, { slot: TRIM })
    .box(0.62, 0.12, 1.6, 0, -0.52, 0.1, { slot: METAL });
  k.both((s) => {
    k.plate([[3.0, -0.12], [2.5, -0.36], [0.5, -0.52], [-1.5, -0.2], [-3.4, 0.14], [-3.4, 0.34], [-1.2, 0.6], [0.6, 0.66], [1.8, 0.42]], s * 0.5, s * 0.25, 0, 0, { slot: METAL, pinch: 0.72 })
      .plate([[1.0, 0.4], [0.7, -0.1], [-1.5, 0.05], [-1.9, 0.36], [-0.9, 0.52]], s * 0.2, s * 0.5, 0, 0, { slot: PAINT, pinch: 0.8 })
      // Canopy
      .plate([[2.3, 0.2], [2.1, 0.08], [0.8, 0.24], [0.7, 0.72], [1.2, 0.72]], s * 0.32, s * 0.17, 0, 0, { slot: GLOW, glow: 1.5, pinch: 0.7 })
      // Pylon and duct
      .plate([[0.6, 0.16], [-0.6, 0.16], [-0.45, 0.4], [0.35, 0.42]], s * 0.9, s * 0.85, 0, 0, { slot: METAL, c: DARK })
      .lathe([[1.24, -0.2], [1.38, -0.28], [1.54, -0.04], [1.5, 0.2], [1.36, 0.28], [1.24, 0.14], [1.24, -0.2]], 28, s * 2.35, 0.3, 0.05, { slot: PAINT })
      .lathe([[1.33, 0.275], [1.42, 0.27]], 28, s * 2.35, 0.32, 0.05, { slot: GLOW, glow: 2.2 })
      .box(0.5, 0.16, 0.7, s * 3.86, 0.3, -0.05, { slot: METAL, tz: 0.7 })
      .box(0.05, 0.07, 0.4, s * 4.12, 0.3, 0, { slot: GLOW, glow: 3 })
      // Rocket pod
      .barrel(0.21, 0.21, 1.2, 12, s * 0.86, -0.18, 0.35, { slot: METAL })
      .barrel(0.17, 0.17, 0.05, 12, s * 0.86, -0.18, 0.97, { c: 0xffa040, glow: 1.3 })
      // V tail
      .plate([[-2.5, 0], [-3.1, 0], [-3.75, 1.15], [-3.35, 1.15]], s * 0.09, s * 0.2, 0.24, 0, { slot: PAINT, rz: -s * 0.7 });
    nozzle(k, 0.17, s * 0.3, 0.3, -1.75, 2.6);
  });
  const gun = new Kit(3, 0.03);
  gun.lathe([[0, -0.26], [0.2, -0.2], [0.3, 0], [0.26, 0.14], [0, 0.14]], 14, 0, 0, 0, { slot: METAL, c: DARK });
  gun.both((s) => gun.barrel(0.075, 0.06, 1.2, 10, s * 0.12, -0.1, 0.6, { slot: METAL, c: STEEL }));
  const rotor = new Kit(3);
  for (let i = 0; i < 3; i++) rotor.box(0.2, 0.03, 2.36, 0, 0, 0, { slot: METAL, c: 0xc8c8c8, ry: (i * Math.PI) / 3 });
  rotor.lathe([[0, -0.14], [0.24, -0.1], [0.2, 0.12], [0, 0.22]], 14, 0, 0.02, 0, { slot: TRIM });
  return {
    body: k.build(), turret: gun.build(), rotor: rotor.build(), rotorAt: [[2.35, 0.3, 0.05], [-2.35, 0.3, 0.05]],
    pivot: [0, -0.58, 1.4], muzzles: [[0.12, -0.1, 1.3], [-0.12, -0.1, 1.3]], top: 1.9, size: 4,
  };
}

/** Dreadnought: a hammerhead. Wide armoured bow with an eye at each end, thin neck, heavy engine stern. */
function dreadnoughtGeo(): UnitGeo {
  const k = new Kit(4, 0.1);
  // Neck, keel and stern block
  k.plate([[4.2, -0.5], [3.4, -0.8], [-3.6, -0.85], [-4.3, -0.2], [-3.9, 0.7], [3.6, 0.55]], 2.0, 0, 0, 0, { slot: METAL })
    .plate([[3.4, 0.5], [-3.3, 0.6], [-3.6, 1.0], [-1.6, 1.5], [0.4, 1.0]], 1.3, 0, 0, 0, { slot: PAINT })
    .box(5.4, 1.35, 3.0, 0, -0.05, -2.7, { slot: METAL, tx: 0.86, tz: 0.84 })
    // Bridge
    .plate([[-0.6, 1.2], [-2.7, 1.3], [-2.9, 2.0], [-2.4, 2.5], [-1.3, 2.4]], 1.0, 0, 0, 0, { slot: METAL })
    .box(0.8, 0.13, 0.1, 0, 2.05, -1.02, { slot: GLOW, glow: 3.4, rx: -0.4 })
    .plate([[-2.7, 2.2], [-3.6, 2.0], [-4.4, 3.7], [-4.0, 3.7]], 0.16, 0, 0, 0, { slot: PAINT })
    .box(0.05, 1.5, 0.05, 0.3, 3.1, -2.2, { slot: METAL })
    .box(0.16, 0.16, 0.16, 0.3, 3.9, -2.2, { c: 0xff3030, glow: 5, bevel: 0 })
    .box(0.1, 0.05, 3.2, 0, 1.18, 1.4, { slot: TRIM, rx: 0.17 });
  for (let i = 0; i < 4; i++) k.box(2.3, 0.7, 0.18, 0, 0.1, 0.1 + i * 0.75, { slot: METAL, c: DARK });
  k.both((s) => {
    // Hammer
    k.plate([[5.9, -0.12], [5.4, -0.5], [3.4, -0.55], [3.0, 0.1], [3.4, 0.62], [4.9, 0.55]], s * 4.3, s * 2.15, 0, 0, { slot: METAL, pinch: 0.7 })
      .plate([[5.3, 0.4], [3.5, 0.45], [3.6, 0.78], [4.7, 0.76]], s * 3.6, s * 1.95, 0, 0, { slot: PAINT, pinch: 0.72 })
      .box(0.9, 0.05, 0.9, s * 2.9, 0.77, 4.25, { slot: TRIM })
      .box(2.5, 0.08, 0.08, s * 1.75, -0.12, 5.84, { slot: GLOW, glow: 2.6, ry: s * 0.03 })
      .lathe([[0, 0], [0.52, 0], [0.56, 0.12], [0.44, 0.26], [0.34, 0.14]], 18, s * 4.2, 0.02, 4.4, { slot: METAL, c: DARK, rz: -s * Math.PI / 2 })
      .lathe([[0.35, 0.13], [0.2, 0.22], [0, 0.24]], 18, s * 4.2, 0.02, 4.4, { slot: GLOW, glow: 3.4, rz: -s * Math.PI / 2 })
      // Stern shoulders with lift pods
      .plate([[-0.7, 0.1], [-1.2, -0.3], [-4.1, -0.3], [-4.6, 0.1], [-4.0, 0.62], [-1.4, 0.58]], s * 1.5, s * 3.3, 0, 0, { slot: PAINT, pinch: 0.8 })
      .box(0.08, 0.09, 2.4, s * 4.0, 0.14, -2.6, { slot: GLOW, glow: 2.4 })
      .cyl(0.95, 1.05, 0.3, 18, s * 3.1, -0.55, -2.5, { slot: METAL, c: DARK })
      .cyl(0.75, 0.75, 0.06, 18, s * 3.1, -0.72, -2.5, { slot: GLOW, glow: 1.8 })
      .cyl(0.6, 0.7, 0.24, 18, s * 2.8, -0.62, 4.3, { slot: METAL, c: DARK })
      .cyl(0.46, 0.46, 0.06, 18, s * 2.8, -0.76, 4.3, { slot: GLOW, glow: 1.8 });
    nozzle(k, 0.62, s * 0.85, 0, -4.05, 3.6);
    nozzle(k, 0.5, s * 2.25, 0, -4.0, 3.6);
  });
  const t = new Kit(3, 0.05);
  t.cyl(0.8, 1.0, 0.5, 16, 0, -0.05, 0, { slot: METAL, c: DARK })
    .box(1.9, 0.66, 1.8, 0, -0.58, 0.1, { slot: METAL, tx: 1.15, tz: 1.1 });
  t.both((s) => t
    .barrel(0.24, 0.18, 2.9, 12, s * 0.62, -0.6, 2.1, { slot: METAL, c: STEEL })
    .barrel(0.29, 0.29, 0.14, 12, s * 0.62, -0.6, 1.5, { slot: GLOW, glow: 2.4 })
    .barrel(0.28, 0.28, 0.42, 12, s * 0.62, -0.6, 3.4, { slot: METAL, c: DARK }));
  return { body: k.build(), turret: t.build(), pivot: [0, -0.7, 2.2], muzzles: [[0.62, -0.6, 3.8], [-0.62, -0.6, 3.8]], top: 4.6, size: 9.5 };
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

class UnitView {
  readonly group = new THREE.Group();
  readonly mat: ArmorMaterial;
  private readonly body = new THREE.Group();
  private readonly turret: THREE.Mesh;
  private readonly rotors: THREE.Mesh[] = [];
  private readonly ground: THREE.Mesh;
  private born = 0;
  private pitch = 0;
  private roll = 0;
  seen = 0;

  constructor(u: Pick<UnitState, 'kind' | 'team'>, private readonly geo: UnitGeo, skin: PbrSet, discGeo: THREE.BufferGeometry, bladeGeo: THREE.BufferGeometry) {
    this.mat = new ArmorMaterial(u.team, skin, u.kind === 'dreadnought'); // big enough to hide the player
    const mesh = (g: THREE.BufferGeometry, m: THREE.Material = this.mat) => {
      const o = new THREE.Mesh(g, m);
      o.castShadow = o.receiveShadow = m === this.mat;
      return o;
    };
    this.group.add(this.body);
    this.body.add(mesh(geo.body));
    this.turret = mesh(geo.turret);
    this.turret.position.set(...geo.pivot);
    this.body.add(this.turret);
    for (const at of geo.rotorAt ?? []) {
      const r = mesh(geo.rotor!);
      r.position.set(...at);
      const blur = mesh(bladeGeo, glowShader({
        uniforms: { uC: { value: TEAMS[u.team].glow } },
        fragmentPars: 'uniform vec3 uC;',
        fragment: `vec2 p = vUv * 2.0 - 1.0; float r = length(p); float a = atan(p.y, p.x);
          col = vec4(mix(vec3(0.5), uC, 0.5), step(r, 1.0) * smoothstep(0.1, 0.9, r) * (0.18 + 0.2 * pow(abs(sin(a * 2.0 + uTime * 37.0)), 4.0)));`,
        side: THREE.DoubleSide,
      }));
      blur.position.set(at[0], at[1] + 0.1, at[2]);
      this.rotors.push(r);
      this.body.add(r, blur);
    }
    mirrored(this.body);
    const air = u.kind !== 'tank';
    this.ground = mesh(discGeo, glowShader({
      uniforms: { uC: { value: TEAMS[u.team].glow }, uAir: { value: air ? 1 : 0 } },
      fragmentPars: 'uniform vec3 uC; uniform float uAir;',
      fragment: `vec2 p = vUv * 2.0 - 1.0; float r = length(p); float a = atan(p.y, p.x);
        float soft = pow(max(0.0, 1.0 - r), 1.6) * (0.75 + 0.25 * sin(r * 22.0 - uTime * 20.0));
        float ring = smoothstep(0.06, 0.02, abs(r - 0.84)) + smoothstep(0.03, 0.01, abs(r - 0.66)) * step(0.5, fract((a + uTime) * 1.2732));
        col = vec4(uC, mix(soft * 1.1, ring * 1.1 + soft * 0.3, uAir));`,
    }));
    this.ground.renderOrder = 3;
    this.ground.scale.setScalar(u.kind === 'tank' ? 3.6 : u.kind === 'chopper' ? 2.5 : 4.8);
    this.group.add(this.ground);
  }

  update(u: UnitState, time: number, dt: number, vfx: Vfx, bars: Bars) {
    this.born += dt;
    const grow = smooth(0, 0.45, this.born);
    this.group.position.set(u.x, 0, u.z);
    this.body.scale.setScalar(lerp(0.3, 1, grow));
    this.body.rotation.y = u.yaw;

    const s = Math.sin(u.yaw), c = Math.cos(u.yaw);
    const fwd = u.vx * s + u.vz * c, lat = u.vx * c - u.vz * s;
    const heavy = u.kind === 'dreadnought' ? 0.35 : 1;
    this.pitch = lerp(this.pitch, clamp(fwd * 0.022 * heavy, -0.25, 0.25), damp(4, dt));
    this.roll = lerp(this.roll, clamp(-lat * 0.03 * heavy, -0.3, 0.3), damp(4, dt));
    const kick = clamp(u.muzzleFlash);
    this.body.rotation.x = u.kind === 'tank' ? Math.sin(time * 2.1 + u.bobPhase) * 0.015 - kick * 0.03 : this.pitch;
    this.body.rotation.z = u.kind === 'tank' ? Math.cos(time * 1.7 + u.bobPhase) * 0.02 : this.roll;
    // Bob only visually; the simulation keeps the authoritative height.
    this.body.position.y = u.y + Math.sin(time * 2.6 + u.bobPhase) * (u.kind === 'tank' ? 0.07 : 0.16);
    this.body.rotation.order = 'YXZ';

    this.turret.rotation.y = wrap(u.turretYaw - u.yaw);
    const recoil = kick * (u.kind === 'tank' ? 0.3 : 0.12);
    const [px, py, pz] = this.geo.pivot;
    const ta = this.turret.rotation.y;
    this.turret.position.set(px - Math.sin(ta) * recoil, py, pz - Math.cos(ta) * recoil);
    this.rotors.forEach((r, i) => (r.rotation.y = time * 31 * (i ? -1 : 1)));
    this.ground.position.y = 0.13;

    this.mat.fx.uFlash.value = clamp(u.hitFlash) * 0.35 + (1 - grow) * 1.2;
    this.mat.fx.uBoost.value = 0.9 + 0.12 * Math.sin(time * 9 + u.bobPhase) + kick * 0.5;

    const pal = TEAMS[u.team];
    if (kick > 0.25) {
      const v = new THREE.Vector3();
      this.group.updateMatrixWorld(true);
      for (const m of this.geo.muzzles) {
        this.turret.localToWorld(v.set(...m));
        vfx.glow(v.x, v.y, v.z, (u.kind === 'chopper' ? 0.8 : 1.6) * kick, pal.glow2, 1.6);
        vfx.glow(v.x, v.y, v.z, 0.6 * kick, HOT, 2);
      }
    }
    const frac = clamp(u.hp / u.maxHp);
    if (frac < 0.45 && Math.random() < dt * 14)
      vfx.smoke(u.x + (Math.random() - 0.5) * 1.6, u.y + 1.6, u.z + (Math.random() - 0.5) * 1.6, 0x20232c, 1.5, 1.3, 0.5);
    if (frac < 0.999 && u.hp > 0) bars.health(u.x, u.y + this.geo.top, u.z, u.kind === 'dreadnought' ? 2.4 : 1.4, frac);
  }

  dispose() {
    this.group.removeFromParent();
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) (o.material as THREE.Material).dispose();
    });
  }
}

const HOT = new THREE.Color(0xffe8c0);

export class UnitLayer {
  readonly group = new THREE.Group();
  readonly geos: Record<UnitKind, UnitGeo> = { tank: tankGeo(), chopper: chopperGeo(), dreadnought: dreadnoughtGeo() };
  private readonly views = new Map<string, UnitView>();
  private readonly disc = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  private readonly blade = new THREE.PlaneGeometry(2.36, 2.36).rotateX(-Math.PI / 2);
  private frame = 0;

  constructor(private readonly skin: PbrSet) {
    // One hidden unit per kind keeps every unit shader compiled for the whole match.
    for (const kind of ['tank', 'chopper', 'dreadnought'] as const) {
      const v = new UnitView({ kind, team: 'blue' }, this.geos[kind], skin, this.disc, this.blade);
      v.group.visible = false;
      this.group.add(v.group);
    }
  }

  update(units: UnitState[], time: number, dt: number, vfx: Vfx, bars: Bars) {
    this.frame++;
    for (const u of units) {
      let v = this.views.get(u.id);
      if (!v) {
        v = new UnitView(u, this.geos[u.kind], this.skin, this.disc, this.blade);
        this.views.set(u.id, v);
        this.group.add(v.group);
      }
      v.seen = this.frame;
      v.update(u, time, dt, vfx, bars);
    }
    for (const [id, v] of this.views)
      if (v.seen !== this.frame) {
        v.dispose();
        this.views.delete(id);
      }
  }

  dispose() {
    for (const g of Object.values(this.geos)) {
      g.body.dispose();
      g.turret.dispose();
      g.rotor?.dispose();
    }
    this.disc.dispose();
    this.blade.dispose();
  }
}
