import * as THREE from 'three';
import type { StructureKind, StructureState, WorldMarker } from '../game/types';
import type { PbrSet } from './assets';
import type { Bars } from './bars';
import { GLOW, Kit, METAL, PAINT } from './kit';
import { ArmorMaterial, glowShader, mirrored } from './materials';
import { TEAMS, clamp, damp, lerp } from './palette';
import { emblemTexture } from './textures';
import type { Vfx } from './vfx';

const HOT = new THREE.Color(0xffe8c0);
const BASE_LIGHT = 34;

interface StructureGeo {
  body: THREE.BufferGeometry;
  head: THREE.BufferGeometry;
  headAt: readonly [number, number, number];
}

const DARK = 0x707070;

/** Fortress wraps behind the pad; +Z is the side facing midfield. Mostly gunmetal, with paint kept for the crown. */
function baseGeo(): StructureGeo {
  const k = new Kit(6, 0.14);
  k.box(24, 3.2, 5, 0, 1.6, -10.6, { slot: METAL, tz: 0.88 })
    .box(20, 2.6, 4.4, 0, 4.4, -10.9, { slot: METAL, c: DARK, tx: 0.9, tz: 0.8, sz: -0.2 })
    .box(16.5, 1.1, 4.0, 0, 6.1, -11.0, { slot: PAINT, tx: 0.92, tz: 0.8 })
    .box(7, 2.2, 2.6, 0, 7.6, -11.4, { slot: METAL, tx: 0.72, tz: 0.7 })
    .box(4.6, 0.24, 0.16, 0, 7.7, -10.16, { slot: GLOW, glow: 2.6 })
    .box(17, 0.12, 0.16, 0, 3.26, -8.24, { slot: GLOW, glow: 2.2 })
    // Blast door
    .box(6.6, 3.5, 0.6, 0, 1.75, -8.1, { slot: METAL, tx: 0.86 })
    .box(5.0, 2.8, 0.3, 0, 1.4, -7.85, { slot: METAL, c: 0x505050, tx: 0.86 })
    .box(3.4, 0.1, 0.1, 0, 2.3, -7.68, { slot: GLOW, glow: 3 })
    .box(0.07, 2.2, 0.1, 0, 1.1, -7.69, { slot: GLOW, glow: 1.8 });
  // Lit gunports along the upper wall, each under its own brow
  for (let i = -3; i <= 3; i++)
    if (i) k.box(1.7, 0.24, 0.5, i * 2.4, 4.9, -8.86, { slot: METAL }).box(1.2, 0.16, 0.1, i * 2.4, 4.64, -8.74, { slot: GLOW, glow: 1.8 });
  for (let i = -4; i <= 4; i++) k.box(0.4, 2.2, 0.5, i * 2.35, 1.8, -8.2, { slot: METAL, c: DARK, tz: 0.5 });
  k.both((s) => {
    // Corner drums
    k.lathe([[0, 0], [2.7, 0], [2.7, 0.9], [2.35, 1.3], [2.2, 5.4], [2.5, 5.8], [2.5, 6.6], [2.0, 7.2], [1.5, 8.2], [0, 8.2]], 10, s * 11.2, 0, -10, { slot: METAL })
      .cyl(2.56, 2.56, 0.62, 10, s * 11.2, 6.2, -10, { slot: PAINT })
      .cyl(1.3, 1.3, 0.16, 10, s * 11.2, 8.26, -10, { slot: GLOW, glow: 2.4 })
      .box(0.1, 4, 0.1, s * 11.2, 10.2, -10, { slot: METAL })
      .box(0.24, 0.24, 0.24, s * 11.2, 12.2, -10, { c: 0xff3030, glow: 5, bevel: 0 })
      // Buttresses reaching toward the pad
      .plate([[-5.6, 0], [-9.0, 0], [-9.0, 2.9], [-8.2, 2.9]], s * 1.2, s * 7.6, 0, 0, { slot: METAL, pinch: 0.94 })
      .box(0.1, 0.1, 2.4, s * 6.96, 0.4, -7.3, { slot: GLOW, glow: 2.4 });
    // Clawed pylons at the pad's four corners
    for (const z of [-5.6, 5.6])
      k.box(1.5, 0.8, 1.5, s * 7.7, 0.4, z, { slot: METAL, tx: 0.8, tz: 0.8 })
        .box(0.8, 3.0, 0.8, s * 7.7, 2.2, z, { slot: METAL, c: DARK, tx: 0.6, tz: 0.6, sx: -s * 0.4 })
        .box(0.9, 0.5, 0.9, s * 7.62, 1.5, z, { slot: PAINT })
        .box(0.3, 0.42, 0.3, s * 7.28, 3.9, z, { slot: GLOW, glow: 3.6 });
  });
  k.ring(7.0, 7.5, 0.3, 8, 0, 0.1, 0, { slot: METAL }).ring(6.9, 7.0, 0.34, 8, 0, 0.1, 0, { slot: GLOW, glow: 2 });
  const beacon = new Kit(3, 0.05);
  beacon.cyl(0.5, 0.5, 0.3, 12, 0, -0.5, 0, { slot: METAL }).box(1.7, 0.5, 0.5, 0, -0.1, 0, { slot: METAL });
  beacon.both((s) => beacon.box(0.1, 0.36, 0.36, s * 0.88, -0.1, 0, { slot: GLOW, glow: 5 }));
  return { body: k.build(), head: beacon.build(), headAt: [0, 9.3, -11.4] };
}

/** Relay tower: turned drum on a stepped plinth, four braces, scanning dish on top. */
function outpostGeo(): StructureGeo {
  const k = new Kit(4, 0.07);
  k.lathe([[0, 0], [3.7, 0], [3.7, 0.24], [3.3, 0.52], [2.3, 0.52], [2.0, 1.3], [1.4, 1.5], [0, 1.5]], 8, 0, 0, 0, { slot: METAL })
    .ring(3.0, 3.12, 0.08, 8, 0, 0.55, 0, { slot: GLOW, glow: 2 })
    .lathe([[1.05, 1.4], [0.8, 2.4], [0.72, 5.2], [1.0, 5.4], [1.35, 5.8], [1.35, 6.05], [1.0, 6.3], [0, 6.3]], 16, 0, 0, 0, { slot: METAL, c: 0xd0d0d0 })
    .cyl(1.05, 1.05, 0.26, 16, 0, 2.6, 0, { slot: METAL, c: DARK })
    .cyl(0.86, 0.86, 0.12, 16, 0, 3.9, 0, { slot: GLOW, glow: 2.4 })
    .cyl(1.4, 1.4, 0.16, 16, 0, 5.92, 0, { slot: PAINT });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const [s, c] = [Math.sin(a), Math.cos(a)];
    // Swept brace: a plate leaning in from the plinth to the collar
    k.plate([[2.7, 0.4], [1.2, 0.4], [0.6, 3.2], [0.95, 3.3]], 0.42, 0, 0, 0, { slot: METAL, ry: a })
      .plate([[2.86, 0.62], [2.5, 0.5], [1.55, 2.2], [1.72, 2.3]], 0.52, 0, 0, 0, { slot: PAINT, ry: a })
      .box(0.16, 0.2, 0.16, s * 3.05, 0.7, c * 3.05, { slot: GLOW, glow: 3.6 });
  }
  const spire = new Kit(3, 0.04);
  spire.lathe([[0.4, 0], [0.3, 0.5], [0.26, 1.7], [0, 1.7]], 12, 0, 0.2, 0, { slot: METAL })
    // Dish: outer shell, lip, inner bowl
    .lathe([[0, 0], [0.5, 0.1], [0.95, 0.34], [1.2, 0.62], [1.12, 0.62], [0.88, 0.4], [0.45, 0.18], [0, 0.1]], 24, 0, 1.2, 0.4, { slot: METAL, c: 0xd8d8d8, rx: Math.PI / 2 - 0.35 })
    .box(0.06, 0.06, 1.0, 0, 1.42, 1.0, { slot: METAL, rx: -0.35 })
    .box(0.16, 0.16, 0.16, 0, 1.6, 1.5, { slot: GLOW, glow: 3.6 })
    .box(0.08, 2.6, 0.08, 0, 2.7, -0.2, { slot: METAL })
    .box(1.2, 0.06, 0.06, 0, 2.6, -0.2, { slot: METAL })
    .box(0.8, 0.06, 0.06, 0, 3.1, -0.2, { slot: METAL })
    .box(0.18, 0.18, 0.18, 0, 4.05, -0.2, { slot: GLOW, glow: 4.5 })
    .box(0.6, 0.7, 0.5, 0, 0.8, -0.5, { slot: METAL, c: DARK });
  return { body: k.build(), head: spire.build(), headAt: [0, 6, 0] };
}

/** Sentry: the head is a single lidded eye with a cannon on either temple. */
function turretGeo(): StructureGeo {
  const k = new Kit(3, 0.06);
  k.lathe([[0, 0], [2.4, 0], [2.4, 0.3], [2.0, 0.9], [1.5, 0.95], [1.3, 1.5], [0.95, 1.6], [0.95, 1.85], [0, 1.85]], 12, 0, 0, 0, { slot: METAL })
    .ring(1.62, 1.72, 0.06, 24, 0, 0.98, 0, { slot: GLOW, glow: 2.4 });
  for (let i = 0; i < 4; i++) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    k.plate([[2.75, 0], [1.4, 0], [1.3, 1.1], [1.75, 1.15], [2.6, 0.5]], 0.8, 0, 0, 0, { slot: PAINT, ry: a });
  }
  const h = new Kit(3, 0.05);
  h.both((s) => {
    // Skull and the heavy lid that overhangs the eye
    h.plate([[0.9, 0.2], [0.7, 0], [-0.9, 0], [-1.3, 0.4], [-0.9, 0.95], [0.5, 0.95]], s * 0.6, s * 0.3, 0, 0, { slot: METAL, c: DARK, pinch: 0.86 })
      .plate([[1.5, 0.72], [1.45, 0.62], [-0.7, 0.9], [-1.15, 1.02], [-0.6, 1.3], [0.4, 1.24]], s * 0.72, s * 0.37, 0, 0, { slot: PAINT, pinch: 0.78 })
      .plate([[1.25, 0.12], [0.9, -0.06], [-0.4, 0], [-0.4, 0.2], [1.1, 0.24]], s * 0.6, s * 0.3, 0, 0, { slot: METAL, pinch: 0.8 })
      // Temple cannons
      .box(0.46, 0.7, 1.5, s * 0.98, 0.5, 0.05, { slot: METAL, tx: 0.8 })
      .box(0.5, 0.14, 0.9, s * 0.98, 0.86, -0.05, { slot: PAINT })
      .barrel(0.16, 0.13, 2.1, 12, s * 0.98, 0.5, 1.6, { slot: METAL, c: 0xb4b4b4 })
      .barrel(0.21, 0.21, 0.4, 12, s * 0.98, 0.5, 2.5, { slot: METAL, c: DARK })
      .barrel(0.19, 0.19, 0.08, 12, s * 0.98, 0.5, 1.2, { slot: GLOW, glow: 2.4 });
  });
  h.lathe([[0.44, 0], [0.42, 0.14], [0.24, 0.27], [0, 0.32]], 24, 0, 0.44, 0.72, { slot: GLOW, glow: 2.6, rx: Math.PI / 2 })
    .lathe([[0, 0], [0.56, 0], [0.56, 0.2], [0.45, 0.24], [0.42, 0.1]], 24, 0, 0.44, 0.7, { slot: METAL, rx: Math.PI / 2 });
  return { body: k.build(), head: h.build(), headAt: [0, 1.85, 0] };
}

/** Ground decal: octagon pad for bases, capture ring for everything else. */
const PAD_FRAG = /* glsl */ `
  vec2 p = (vUv * 2.0 - 1.0) * vec2(1.0, -1.0); float r = length(p); float a = atan(p.x, -p.y);
  float oct = max(max(abs(p.x), abs(p.y)), (abs(p.x) + abs(p.y)) * 0.7071) / 0.955;
  float d = mix(r, oct, uBase);
  if (d < 1.0) {
    float turn = fract(a / 6.28318 + 0.5);
    float pulse = 0.5 + 0.5 * sin(uTime * mix(2.0, 11.0, uThreat));
    vec3 own = mix(uC, vec3(1.0, 0.04, 0.02), uThreat * (0.45 + 0.55 * pulse));
    float edge = smoothstep(0.035, 0.012, abs(d - 0.965));
    float inBand = step(0.83, d) * step(d, 0.93);
    float ticks = step(0.12, fract(turn * 48.0));
    float filled = step(turn, uP);
    float sweep = smoothstep(0.12, 0.0, abs(turn - uP)) * step(0.01, uP) * step(uP, 0.99);
    col.rgb += own * edge * 1.25;
    col.rgb += (filled > 0.5 ? uCap * (0.5 + sweep * 2.0) : own * 0.10) * inBand * ticks;
    float chev = step(0.72, fract(d * 5.0 + uTime * 0.7)) * step(d, 0.78) * step(0.22, d);
    float sector = step(0.32, abs(fract(turn * 8.0) - 0.5) * 2.0);
    col.rgb += own * chev * sector * mix(0.10, 0.2, uBase) * (1.0 + uThreat * 1.6);
    col.rgb += uCap * uBusy * step(d, 0.8) * (0.04 + 0.06 * pulse);
    col.rgb += own * (0.03 + 0.02 * uBase + uThreat * 0.5 * pulse) * (1.0 - d * 0.5);
    col.a = 1.0;
  }`;

class StructureView {
  readonly group = new THREE.Group();
  private readonly mat: ArmorMaterial;
  private readonly head: THREE.Mesh;
  private readonly pad: THREE.ShaderMaterial;
  private readonly glow: THREE.PointLight | null = null;
  private readonly holo: THREE.Group | null = null;
  private readonly icon: THREE.Mesh | null = null;
  private threat = 0;
  private busy = 0;
  private shown = 0;
  private readonly front: number;

  constructor(readonly s: StructureState, g: StructureGeo, skin: PbrSet) {
    this.mat = new ArmorMaterial(s.owner, skin, true);
    this.front = s.kind === 'base' && s.z > 0 ? Math.PI : 0;
    this.shown = s.captureProgress;
    this.group.position.set(s.x, 0, s.z);
    const mk = (geo: THREE.BufferGeometry) => {
      const m = new THREE.Mesh(geo, this.mat);
      m.castShadow = m.receiveShadow = true;
      return m;
    };
    const body = mirrored(mk(g.body));
    body.rotation.y = this.front;
    this.head = mirrored(mk(g.head));
    this.head.position.set(g.headAt[0], g.headAt[1], g.headAt[2]);
    if (s.kind === 'base') body.add(this.head);
    else this.group.add(this.head);
    this.group.add(body);

    const pal = TEAMS[s.owner];
    this.pad = glowShader({
      uniforms: {
        uC: { value: pal.glow.clone() }, uCap: { value: pal.glow.clone() }, uP: { value: 0 },
        uThreat: { value: 0 }, uBusy: { value: 0 }, uBase: { value: s.kind === 'base' ? 1 : 0 },
      },
      fragmentPars: 'uniform vec3 uC, uCap; uniform float uP, uThreat, uBusy, uBase;',
      fragment: PAD_FRAG,
      contact: '0.78 * (1.0 - uBase) * (1.0 - smoothstep(0.35, 0.68, r))',
    });
    const pad = new THREE.Mesh(PAD_GEO, this.pad);
    pad.scale.setScalar(s.captureRadius);
    pad.position.y = 0.11;
    pad.renderOrder = 2;
    this.group.add(pad);

    if (s.kind === 'base') {
      this.glow = new THREE.PointLight(pal.glow, BASE_LIGHT, 34, 1.7);
      this.glow.position.y = 6;
      this.group.add(mirrored(this.glow));
      this.holo = new THREE.Group();
      const mat = glowShader({
        uniforms: { uMap: { value: emblemTexture(s.z > 0 ? 'blue' : 'red') }, uC: { value: pal.glow.clone() }, uThreat: this.pad.uniforms.uThreat },
        fragmentPars: 'uniform sampler2D uMap; uniform vec3 uC; uniform float uThreat;',
        fragment: `
          float glitch = step(0.985, fract(sin(floor(vUv.y * 34.0) + floor(uTime * 12.0)) * 4375.5)) * 0.05;
          float m = texture2D(uMap, vUv + vec2(glitch, 0.0)).r;
          float scan = 0.62 + 0.38 * sin(vUv.y * 210.0 - uTime * 7.0);
          vec3 c = mix(uC, vec3(1.0, 0.08, 0.04), uThreat * (0.5 + 0.5 * sin(uTime * 11.0)));
          col = vec4(c * 1.7, m * scan * (0.9 + 0.1 * sin(uTime * 23.0)));`,
      });
      for (const r of [0, Math.PI]) {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(6.6, 6.6), mat);
        m.rotation.y = r;
        m.position.z = r ? -0.03 : 0.03;
        this.holo.add(m);
      }
      const back = this.front ? 1 : -1;
      this.holo.position.set(0, 13.2, back * 10.4);
      this.holo.children.forEach((c) => (c.renderOrder = 8));
      this.group.add(mirrored(this.holo));
    } else if (s.kind === 'outpost') {
      this.icon = new THREE.Mesh(new THREE.OctahedronGeometry(0.75, 0), glowShader({
        uniforms: { uC: this.pad.uniforms.uC },
        fragmentPars: 'uniform vec3 uC;',
        fragment: `col = vec4(uC, 0.35 + pow(1.0 - abs(dot(vN, vV)), 1.5) * 1.6);`,
        side: THREE.DoubleSide,
      }));
      this.icon.position.y = 11.4;
      this.group.add(this.icon);
    }
  }

  update(s: StructureState, marked: boolean, threat: number, time: number, dt: number, vfx: Vfx, bars: Bars) {
    const k = damp(5, dt);
    const pal = TEAMS[s.owner];
    this.mat.tintTo(s.owner, k);
    const u = this.pad.uniforms;
    u.uC.value.lerp(pal.glow, k);

    // Capture fill: sign carries the team, magnitude the arc length.
    this.shown = lerp(this.shown, clamp(s.captureProgress, -1, 1), damp(12, dt));
    const side = this.shown >= 0 ? 'blue' : 'red';
    u.uP.value = Math.abs(this.shown) < 0.004 ? 0 : Math.abs(this.shown);
    u.uCap.value.copy(TEAMS[side].glow);
    this.busy = lerp(this.busy, s.capturingTeam ? 1 : 0, damp(7, dt));
    u.uBusy.value = this.busy;
    this.threat = lerp(this.threat, threat, damp(4, dt));
    u.uThreat.value = this.threat;

    const kick = clamp(s.muzzleFlash);
    this.mat.fx.uFlash.value = clamp(s.hitFlash) * (s.kind === 'base' ? 0.06 : 0.25);
    const alarm = this.threat * (0.5 + 0.5 * Math.sin(time * 11));
    this.mat.fx.uBoost.value = 1 + 0.12 * Math.sin(time * 2 + s.x) + alarm * 1.6 + this.busy * 0.4 * (0.5 + 0.5 * Math.sin(time * 9)) + kick * 0.4;

    const dead = s.hp <= 0;
    if (s.kind === 'turret') {
      this.head.rotation.set(dead ? 0.38 : 0, s.turretYaw, 0, 'YXZ');
      this.head.position.y = 1.85 - (dead ? 0.2 : 0);
      if (kick > 0.25) {
        const [fx, fz] = [Math.sin(s.turretYaw), Math.cos(s.turretYaw)];
        for (const e of [-0.98, 0.98]) {
          vfx.glow(s.x + fx * 2.8 + fz * e, 2.35, s.z + fz * 2.8 - fx * e, 1.3 * kick, pal.glow2, 1.6);
          vfx.glow(s.x + fx * 2.8 + fz * e, 2.35, s.z + fz * 2.8 - fx * e, 0.5 * kick, HOT, 2);
        }
      }
    } else if (s.kind === 'outpost') {
      this.head.rotation.y = time * 0.7 + s.x;
      this.icon!.rotation.y = time * 1.6;
      this.icon!.position.y = 11.4 + Math.sin(time * 1.8 + s.z) * 0.25;
    } else {
      this.head.rotation.y = time * (2.2 + this.threat * 5);
      this.holo!.rotation.y = this.front + Math.sin(time * 0.55) * 0.95; // sways so the crest always reads
      this.glow!.color.lerpColors(pal.glow, TEAMS.red.glow, alarm);
      this.glow!.intensity = BASE_LIGHT * (0.92 + 0.08 * Math.sin(time * 3)) + alarm * 420;
    }
    if (dead && Math.random() < dt * 9)
      vfx.smoke(s.x + Math.random() - 0.5, 2.4, s.z + Math.random() - 0.5, 0x1c2028, 1.7, 1.6, 0.5);

    const top = s.kind === 'base' ? 6.4 : s.kind === 'outpost' ? 9.4 : 4.6;
    const frac = clamp(s.hp / s.maxHp);
    const contested = s.capturingTeam !== null || (Math.abs(s.captureProgress) > 0.01 && Math.abs(s.captureProgress) < 0.99);
    // One cue at a time: the idle crystal makes way for a capture dial or an objective beacon.
    if (this.icon) this.icon.visible = !contested && !marked;
    if (contested) bars.dial(s.x, top + 1.5, s.z, s.kind === 'base' ? 1.6 : 1.05, u.uP.value, u.uCap.value);
    if (frac < 0.999 && !dead) bars.health(s.x, top, s.z, s.kind === 'base' ? 3.4 : 1.7, frac);
  }

  dispose() {
    this.group.removeFromParent();
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) (o.material as THREE.Material).dispose();
    });
  }
}

const PAD_GEO = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);

export class StructureLayer {
  readonly group = new THREE.Group();
  private readonly geos: Record<StructureKind, StructureGeo> = {
    base: baseGeo(), outpost: outpostGeo(), turret: turretGeo(),
  };
  private readonly views = new Map<string, StructureView>();
  constructor(private readonly skin: PbrSet) {}

  update(list: StructureState[], markers: readonly WorldMarker[], blueThreat: number, redThreat: number, time: number, dt: number, vfx: Vfx, bars: Bars) {
    for (const s of list) {
      let v = this.views.get(s.id);
      if (!v) {
        v = new StructureView(s, this.geos[s.kind], this.skin);
        this.views.set(s.id, v);
        this.group.add(v.group);
      }
      const marked = markers.some((m) => Math.hypot(m.x - s.x, m.z - s.z) < 1);
      v.update(s, marked, s.kind !== 'base' ? 0 : clamp(s.z > 0 ? blueThreat : redThreat), time, dt, vfx, bars);
    }
    if (this.views.size > list.length)
      for (const [id, v] of this.views)
        if (!list.some((s) => s.id === id)) {
          v.dispose();
          this.views.delete(id);
        }
  }

  dispose() {
    for (const g of Object.values(this.geos)) {
      g.body.dispose();
      g.head.dispose();
    }
  }
}
