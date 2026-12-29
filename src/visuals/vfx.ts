import * as THREE from 'three';
import type { FxEvent, ProjectileState } from '../game/types';
import type { PbrSet } from './assets';
import { Kit, METAL, TRIM } from './kit';
import { ArmorMaterial, glowShader, mirrored } from './materials';
import { TEAMS, clamp, damp } from './palette';

const MAX_P = 2200;
const MAX_GLOW = 260;
const MAX_RINGS = 36;
const MAX_BEAMS = 10;
const MAX_DEBRIS = 180;
const MAX_LIGHTS = 4;
const G = 22;

const SOFT = 0;
const PUFF = 1;
const STREAK = 2;
const FLAME = 3; // drawn as SOFT, cools from yellow to deep red over its life

const FIRE = new THREE.Color(0xff7a20);
const EMBER = new THREE.Color(0xff3a10);
const HOT = new THREE.Color(0xffe0a0);
const WHITE = new THREE.Color(0xffffff);
const tmpC = new THREE.Color();
const dir = new THREE.Vector3();
const FWD = new THREE.Vector3(0, 0, 1);
const obj = new THREE.Object3D();

interface Pooled {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  age: number;
  life: number;
  size: number;
}

const rand = (a: number, b: number) => a + Math.random() * (b - a);

/** Every transient effect lives here in fixed-size pools; nothing allocates GPU memory after init. */
export class Vfx {
  readonly group = new THREE.Group();
  /** Collected this frame for the camera rig: position plus strength. */
  readonly shakes: { x: number; z: number; k: number }[] = [];

  // Particle state (struct of arrays, ring-buffer allocation)
  private readonly p = {
    x: new Float32Array(MAX_P), y: new Float32Array(MAX_P), z: new Float32Array(MAX_P),
    vx: new Float32Array(MAX_P), vy: new Float32Array(MAX_P), vz: new Float32Array(MAX_P),
    r: new Float32Array(MAX_P), g: new Float32Array(MAX_P), b: new Float32Array(MAX_P),
    age: new Float32Array(MAX_P), life: new Float32Array(MAX_P),
    s0: new Float32Array(MAX_P), s1: new Float32Array(MAX_P), a: new Float32Array(MAX_P),
    grav: new Float32Array(MAX_P), drag: new Float32Array(MAX_P), kind: new Uint8Array(MAX_P), rot: new Float32Array(MAX_P),
  };
  private head = 0;
  private glows = 0;
  private readonly glowBuf = new Float32Array(MAX_GLOW * 8);
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly aPos: THREE.InstancedBufferAttribute;
  private readonly aVel: THREE.InstancedBufferAttribute;
  private readonly aCol: THREE.InstancedBufferAttribute;
  private readonly aMix: THREE.InstancedBufferAttribute;

  private readonly rings: Pooled[] = [];
  private readonly beams: Pooled[] = [];
  private readonly lights: { l: THREE.PointLight; k: number; decay: number }[] = [];

  private readonly debris: THREE.InstancedMesh;
  private readonly deb = Array.from({ length: MAX_DEBRIS }, () => ({
    p: new THREE.Vector3(0, -99, 0), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(), s: 0, life: 0,
  }));
  private debHead = 0;

  private readonly bolts: THREE.InstancedMesh;
  private readonly orbs: THREE.InstancedMesh;
  private readonly rockets: THREE.InstancedMesh;
  private emit = 0;

  private readonly delayed: { t: number; fn: () => void }[] = [];

  constructor(skin: PbrSet) {
    const quad = new THREE.PlaneGeometry(2, 2);
    const n = MAX_P + MAX_GLOW;
    this.geo = new THREE.InstancedBufferGeometry();
    this.geo.index = quad.index;
    this.geo.setAttribute('position', quad.attributes.position);
    const attr = (size: number) => new THREE.InstancedBufferAttribute(new Float32Array(n * size), size).setUsage(THREE.DynamicDrawUsage) as THREE.InstancedBufferAttribute;
    this.geo.setAttribute('iPos', (this.aPos = attr(4))); // xyz, size
    this.geo.setAttribute('iVel', (this.aVel = attr(4))); // xyz, rotation
    this.geo.setAttribute('iCol', (this.aCol = attr(4))); // rgb, alpha
    this.geo.setAttribute('iMix', (this.aMix = attr(1))); // shape id
    const sprites = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        attribute vec4 iPos, iVel, iCol; attribute float iMix;
        varying vec2 vP; varying vec4 vC; varying float vK; varying float vR;
        void main(){
          vP = position.xy; vC = iCol; vK = iMix; vR = iVel.w;
          vec4 mv = viewMatrix * vec4(iPos.xyz, 1.0);
          if (iMix > 1.5) {
            vec3 v = (viewMatrix * vec4(iVel.xyz, 0.0)).xyz;
            float sp = length(v.xy); vec2 d = sp > 0.01 ? v.xy / sp : vec2(0.0, 1.0);
            float len = iPos.w * (1.0 + min(sp * 0.10, 5.0));
            mv.xy += d * position.y * len + vec2(-d.y, d.x) * position.x * iPos.w * 0.34;
          } else {
            float c = cos(iVel.w), s = sin(iVel.w);
            mv.xy += mat2(c, s, -s, c) * position.xy * iPos.w;
          }
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vP; varying vec4 vC; varying float vK; varying float vR;
        void main(){
          float r = length(vP);
          if (r > 1.0) discard;
          float a; float opaque = 0.0;
          if (vK > 0.5 && vK < 1.5) {
            float an = atan(vP.y, vP.x);
            float lump = r + 0.13 * sin(an * 5.0 + vR * 9.0) + 0.08 * sin(an * 9.0 - vR * 5.0 + r * 7.0);
            a = smoothstep(0.95, 0.25, lump) * vC.a; opaque = 1.0;
          } else {
            float f = 1.0 - r; a = (f * f * 0.75 + pow(f, 6.0) * 1.4) * vC.a;
          }
          // Premultiplied: opacity 0 behaves additively, 1 like ordinary smoke.
          gl_FragColor = vec4(vC.rgb * a, a * opaque);
        }`,
      transparent: true, depthWrite: false,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.OneFactor,
    }));
    sprites.frustumCulled = false;
    sprites.renderOrder = 12;
    this.group.add(mirrored(sprites));

    const flat = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_RINGS; i++) {
      const mat = glowShader({
        uniforms: { uC: { value: new THREE.Color() }, uK: { value: 0 } },
        fragmentPars: 'uniform vec3 uC; uniform float uK;',
        fragment: `float r = length(vUv * 2.0 - 1.0);
          float w = mix(0.2, 0.05, uK);
          float ring = smoothstep(w, 0.0, abs(r - 0.9)) * step(r, 1.0);
          col = vec4(uC, (ring * 1.4 + pow(clamp(r, 0.0, 1.0), 6.0) * 0.1 * step(r, 0.9)) * pow(1.0 - uK, 1.5));`,
        side: THREE.DoubleSide,
      });
      this.rings.push(this.pooled(new THREE.Mesh(flat, mat), mat, 6));
    }
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 24, 1, true).translate(0, 0.5, 0);
    for (let i = 0; i < MAX_BEAMS; i++) {
      const mat = glowShader({
        uniforms: { uC: { value: new THREE.Color() }, uK: { value: 0 } },
        fragmentPars: 'uniform vec3 uC; uniform float uK;',
        fragment: `// Fade the entire column near the lens, retaining a hot core at the capture pad.
          float f = pow(facing(), 3.2) * smoothstep(4.0, 19.0, vDist);
          col = vec4(uC, f * pow(1.0 - vUv.y, 3.0) * (0.84 + 0.16 * sin(vUv.y * 46.0 - uTime * 14.0)) * (1.0 - uK) * 0.72);`,
        side: THREE.DoubleSide,
      });
      this.beams.push(this.pooled(new THREE.Mesh(cyl, mat), mat, 7));
    }
    for (let i = 0; i < MAX_LIGHTS; i++) {
      const l = new THREE.PointLight(0xffffff, 0, 30, 1.7);
      l.position.set(0, -50, 0);
      this.group.add(mirrored(l)); // every camera must see the same light count
      this.lights.push({ l, k: 0, decay: 5 });
    }

    const scrap = new Kit(1).box(1, 0.35, 0.8, 0, 0, 0, { slot: METAL, tx: 0.6 }).box(0.3, 0.3, 0.9, 0.2, 0.1, 0, { c: 0xff6a20, glow: 0.9 });
    this.debris = this.instanced(scrap.build(), new ArmorMaterial('neutral', skin), MAX_DEBRIS);
    this.debris.castShadow = true;
    this.debris.count = MAX_DEBRIS;

    const hot = () => new THREE.MeshBasicMaterial({ color: 0xffffff });
    this.bolts = this.instanced(new THREE.OctahedronGeometry(1, 0), hot(), 256);
    this.orbs = this.instanced(new THREE.IcosahedronGeometry(1, 1), hot(), 96);
    const rk = new Kit(1);
    rk.barrel(0.17, 0.17, 1.1, 8, 0, 0, 0, { slot: TRIM }).barrel(0.17, 0, 0.42, 8, 0, 0, 0.76, { c: 0xd83020 })
      .barrel(0.13, 0.13, 0.08, 8, 0, 0, -0.59, { c: 0xffb050, glow: 6 })
      .box(0.75, 0.04, 0.3, 0, 0, -0.42, { slot: METAL, tz: 0.5 }).box(0.04, 0.75, 0.3, 0, 0, -0.42, { slot: METAL });
    this.rockets = this.instanced(rk.build(), new ArmorMaterial('neutral', skin), 96);
  }

  // ------------------------------------------------------------ primitives

  spark(x: number, y: number, z: number, vx: number, vy: number, vz: number, c: THREE.Color, size: number, life: number, grav = 0) {
    this.particle(STREAK, x, y, z, vx, vy, vz, c, 2.2, size, size * 0.3, life, grav, 1.2);
  }

  smoke(x: number, y: number, z: number, hex: number, size: number, life: number, alpha: number) {
    tmpC.set(hex);
    this.particle(PUFF, x, y, z, rand(-0.7, 0.7), rand(0.7, 1.8), rand(-0.7, 0.7), tmpC, 1, size * 0.45, size * 1.5, life, 0, 1, alpha);
  }

  /** One-frame soft light sprite. */
  glow(x: number, y: number, z: number, size: number, c: THREE.Color, gain = 1) {
    if (this.glows >= MAX_GLOW) return;
    this.glowBuf.set([x, y, z, size, c.r * gain, c.g * gain, c.b * gain, 0], this.glows++ * 8);
  }

  ring(x: number, y: number, z: number, size: number, c: THREE.Color, life = 0.5, gain = 1.6) {
    const r = this.take(this.rings);
    r.mesh.position.set(x, Math.max(y, 0.14), z);
    this.start(r, size, life, c, gain);
  }

  beam(x: number, z: number, c: THREE.Color, radius: number, life = 0.9) {
    const b = this.take(this.beams);
    b.mesh.position.set(x, 0, z);
    this.start(b, radius, life, c, 1.05);
  }

  light(x: number, y: number, z: number, c: THREE.Color, k: number, decay = 5) {
    const slot = this.lights.reduce((a, b) => (b.k < a.k ? b : a));
    if (slot.k > k) return;
    slot.l.position.set(x, y, z);
    slot.l.color.copy(c);
    slot.k = k;
    slot.decay = decay;
  }

  explosion(x: number, y: number, z: number, scale: number, tint: THREE.Color) {
    const s = clamp(scale, 0.3, 5);
    const n = Math.round(8 + s * 6);
    this.particle(SOFT, x, y, z, 0, 0, 0, HOT, 1.8, s * 1.5, s * 3, 0.12, 0, 0);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.283, up = Math.random(), v = rand(2, 9) * Math.sqrt(s);
      const [vx, vy, vz] = [Math.cos(a) * v, up * v * 0.9, Math.sin(a) * v];
      this.particle(FLAME, x + vx * 0.05, y + vy * 0.05, z + vz * 0.05, vx, vy, vz, Math.random() < 0.6 ? FIRE : EMBER, 1.25, s * rand(0.5, 0.9), s * rand(0.9, 1.5), rand(0.22, 0.55), -3, 4);
      if (i % 2) this.particle(PUFF, x + vx * 0.08, y + vy * 0.08, z + vz * 0.08, vx * 0.45, rand(1.2, 3.4), vz * 0.45, tmpC.set(i % 4 === 1 ? 0x1c1f28 : 0x343a48), 1, s * 0.6, s * rand(1.5, 2.4), rand(0.7, 1.7), -0.4, 2.2, 0.6);
      const sv = rand(9, 24) * Math.sqrt(s);
      this.spark(x, y, z, Math.cos(a) * sv, rand(3, 15), Math.sin(a) * sv, Math.random() < 0.7 ? HOT : tint, rand(0.18, 0.34), rand(0.3, 0.8), G);
    }
    this.ring(x, y * 0.4, z, 1.2 + s * 2.4, FIRE, 0.34, 1);
    if (s > 1.6) this.ring(x, 0.2, z, 2 + s * 3.6, tint, 0.6, 0.8);
    this.scrap(x, y, z, Math.round(s * 4), s);
    this.light(x, y + 1.5, z, FIRE, 42 * s, 6.5);
    this.shakes.push({ x, z, k: 0.26 * s });
  }

  scrap(x: number, y: number, z: number, n: number, s: number) {
    for (let i = 0; i < n; i++) {
      const d = this.deb[this.debHead++ % MAX_DEBRIS];
      const a = Math.random() * 6.283, v = rand(3, 11) * Math.sqrt(s);
      d.p.set(x, Math.max(y, 0.5), z);
      d.v.set(Math.cos(a) * v, rand(5, 14), Math.sin(a) * v);
      d.w.set(rand(-9, 9), rand(-9, 9), rand(-9, 9));
      d.s = rand(0.22, 0.6) * Math.min(1.5, Math.sqrt(s));
      d.life = rand(1.4, 2.8);
    }
  }

  // ------------------------------------------------------------ events

  handle(ev: FxEvent) {
    switch (ev.type) {
      case 'explosion':
        this.explosion(ev.x, ev.y, ev.z, ev.scale, TEAMS[ev.team ?? 'neutral'].glow2);
        break;
      case 'hit': {
        const c = TEAMS[ev.team].glow2;
        const n = ev.heavy ? 14 : 6;
        for (let i = 0; i < n; i++)
          this.spark(ev.x, ev.y, ev.z, rand(-9, 9), rand(1, 10), rand(-9, 9), i % 3 ? HOT : c, rand(0.14, 0.26), rand(0.15, 0.4), G);
        this.particle(SOFT, ev.x, ev.y, ev.z, 0, 0, 0, c, 2.4, ev.heavy ? 1.4 : 0.6, ev.heavy ? 2.6 : 1.2, 0.13, 0, 0);
        if (ev.heavy) {
          this.ring(ev.x, ev.y, ev.z, 3.2, c, 0.3);
          this.light(ev.x, ev.y + 1, ev.z, c, 60, 8);
          this.shakes.push({ x: ev.x, z: ev.z, k: 0.16 });
        }
        break;
      }
      case 'muzzle': {
        // The mechs light their own barrels; the simulation's spawn point sits inside the chest.
        const own = ev.kind === 'autocannon' || ev.kind === 'plasma';
        const c = ev.kind === 'missile' ? FIRE : TEAMS[ev.team].glow2;
        const big = ev.kind === 'dreadnought_bolt' ? 2 : ev.kind === 'plasma' || ev.kind === 'missile' ? 1.4 : 0.8;
        const [sx, cz] = [Math.sin(ev.yaw), Math.cos(ev.yaw)];
        if (!own) {
          this.particle(SOFT, ev.x, ev.y, ev.z, sx * 3, 0, cz * 3, c, 2.4, big * 0.8, big * 1.5, 0.08, 0, 0);
          this.particle(SOFT, ev.x, ev.y, ev.z, sx * 4, 0, cz * 4, HOT, 2.6, big * 0.45, big * 0.7, 0.07, 0, 0);
        }
        for (let i = 0; i < 2; i++)
          this.spark(ev.x, ev.y, ev.z, sx * 15 + rand(-4, 4), rand(0, 4), cz * 15 + rand(-4, 4), HOT, 0.16, 0.16, G);
        if (ev.kind === 'missile')
          for (let i = 0; i < 4; i++) this.smoke(ev.x - sx * 0.8, ev.y, ev.z - cz * 0.8, 0x8a93a6, 1.1, 0.6, 0.35);
        this.light(ev.x, ev.y + 0.4, ev.z, c, 24 * big, 14);
        break;
      }
      case 'transform': {
        const c = TEAMS[ev.team].glow2;
        this.ring(ev.x, 0.2, ev.z, 7.5, c, 0.5, 2.2);
        this.ring(ev.x, ev.y + 1.8, ev.z, 5.4, WHITE, 0.3, 1.2);
        this.later(0.13, () => this.ring(ev.x, 0.3, ev.z, 10, c, 0.42, 1.4));
        this.particle(SOFT, ev.x, ev.y + 1.6, ev.z, 0, 0, 0, c, 1.8, 2, 4.2, 0.24, 0, 0);
        for (let i = 0; i < 26; i++) {
          const a = (i / 26) * 6.283;
          this.spark(ev.x + Math.cos(a) * 1.8, ev.y + rand(0.3, 3), ev.z + Math.sin(a) * 1.8, Math.cos(a) * rand(6, 13), rand(-1, 7), Math.sin(a) * rand(6, 13), i % 3 ? c : WHITE, 0.24, rand(0.2, 0.45), 6);
        }
        this.light(ev.x, ev.y + 2, ev.z, c, 110, 6);
        break;
      }
      case 'capture': {
        const c = TEAMS[ev.owner].glow;
        const big = ev.kind === 'base' ? 2 : ev.kind === 'outpost' ? 1.3 : 0.8;
        this.beam(ev.x, ev.z, c, 3 * big, 1.5);
        this.beam(ev.x, ev.z, TEAMS[ev.owner].glow2, 1.2 * big, 1.1);
        for (let i = 0; i < 3; i++) this.later(i * 0.16, () => this.ring(ev.x, 0.25, ev.z, (6 + i * 3.5) * big, c, 0.8));
        for (let i = 0; i < 40; i++) {
          const a = Math.random() * 6.283, r = rand(1, 5) * big;
          this.particle(SOFT, ev.x + Math.cos(a) * r, rand(0, 1), ev.z + Math.sin(a) * r, 0, rand(5, 15), 0, c, 1.8, 0.35, 0.08, rand(0.6, 1.4), 0, 0.6);
        }
        this.light(ev.x, 4, ev.z, c, 220 * big, 2.4);
        break;
      }
      case 'spawn': {
        const c = TEAMS[ev.team].glow2;
        const k = ev.kind === 'dreadnought' ? 2 : 1;
        this.beam(ev.x, ev.z, c, 1.9 * k, 0.9);
        this.ring(ev.x, 0.2, ev.z, 6 * k, c, 0.6);
        for (let i = 0; i < 16; i++)
          this.particle(SOFT, ev.x + rand(-2, 2) * k, rand(0, 5), ev.z + rand(-2, 2) * k, 0, rand(3, 9), 0, c, 1.6, 0.24, 0.05, rand(0.4, 0.9), 0, 0);
        this.light(ev.x, 3, ev.z, c, 90, 3.5);
        break;
      }
      case 'death': {
        const tint = TEAMS[ev.team].glow2;
        if (!ev.isMech) {
          this.explosion(ev.x, ev.y + 0.6, ev.z, 1.7, tint);
          break;
        }
        this.explosion(ev.x, ev.y + 2, ev.z, 1.5, tint);
        for (let i = 0; i < 5; i++)
          this.later(0.14 + i * 0.13, () => this.explosion(ev.x + rand(-2.2, 2.2), ev.y + rand(1, 3.6), ev.z + rand(-2.2, 2.2), rand(0.7, 1.2), tint));
        this.later(0.92, () => {
          this.explosion(ev.x, ev.y + 1.6, ev.z, 3.2, tint);
          this.beam(ev.x, ev.z, FIRE, 1.8, 0.55);
          this.scrap(ev.x, ev.y + 2, ev.z, 22, 2.2);
        });
        break;
      }
      case 'base_alarm': {
        const z = ev.team === 'blue' ? 65 : -65;
        this.ring(0, 0.3, z, 17, TEAMS.red.glow, 1, 1.4);
        break;
      }
    }
  }

  // ------------------------------------------------------------ projectiles

  private drawProjectiles(list: ProjectileState[], dt: number) {
    let nb = 0, no = 0, nr = 0;
    this.emit = Math.min(this.emit + dt * 60, 3);
    const puffs = Math.floor(this.emit);
    this.emit -= puffs;
    for (const p of list) {
      const pal = TEAMS[p.team];
      dir.set(p.vx, p.vy, p.vz);
      if (dir.lengthSq() < 1e-4) dir.set(0, 0, 1);
      dir.normalize();
      obj.position.set(p.x, p.y, p.z);
      obj.quaternion.setFromUnitVectors(FWD, dir);
      const bolt = (w: number, len: number, back: number, c: THREE.Color, gain: number) => {
        if (nb >= 256) return;
        obj.position.set(p.x - dir.x * back, p.y - dir.y * back, p.z - dir.z * back);
        obj.scale.set(w, w, len);
        obj.updateMatrix();
        this.bolts.setMatrixAt(nb, obj.matrix);
        this.bolts.setColorAt(nb++, tmpC.copy(c).multiplyScalar(gain));
      };
      switch (p.kind) {
        case 'autocannon':
          bolt(0.11, 1.5, 0.7, pal.glow2, 5);
          this.glow(p.x, p.y, p.z, 0.7, pal.glow, 0.9);
          break;
        case 'turret_bolt':
          bolt(0.2, 0.75, 0, pal.glow2, 4.5);
          this.glow(p.x, p.y, p.z, 1.05, pal.glow, 1.1);
          break;
        case 'dreadnought_bolt':
          bolt(0.36, 2.9, 0.8, pal.glow, 6);
          bolt(0.17, 3.4, 0.8, WHITE, 5);
          this.glow(p.x, p.y, p.z, 2.5, pal.glow, 1.3);
          for (let i = 0; i < puffs; i++) this.spark(p.x, p.y, p.z, rand(-3, 3), rand(-2, 3), rand(-3, 3), pal.glow2, 0.2, 0.3);
          break;
        case 'plasma':
          if (no < 96) {
            obj.scale.setScalar(0.4 + 0.07 * Math.sin(p.age * 40));
            obj.rotation.set(p.age * 9, p.age * 7, 0);
            obj.updateMatrix();
            this.orbs.setMatrixAt(no, obj.matrix);
            this.orbs.setColorAt(no++, tmpC.copy(pal.glow2).lerp(WHITE, 0.4).multiplyScalar(4));
          }
          this.glow(p.x, p.y, p.z, 1.9, pal.glow, 1.4);
          for (let i = 0; i < puffs; i++)
            this.particle(SOFT, p.x + rand(-0.2, 0.2), p.y + rand(-0.2, 0.2), p.z + rand(-0.2, 0.2), 0, 0, 0, pal.glow, 1.3, 0.55, 0.05, 0.28, 0, 0);
          break;
        case 'missile':
          if (nr < 96) {
            obj.scale.setScalar(1.25);
            obj.updateMatrix();
            this.rockets.setMatrixAt(nr++, obj.matrix);
          }
          this.glow(p.x - dir.x * 0.9, p.y - dir.y * 0.9, p.z - dir.z * 0.9, 1.15, FIRE, 1.7);
          for (let i = 0; i < puffs; i++) {
            const b = 0.8 + i * 0.3;
            this.smoke(p.x - dir.x * b, p.y - dir.y * b, p.z - dir.z * b, 0x9aa3b8, 0.75, 0.75, 0.34);
            this.particle(SOFT, p.x - dir.x * b, p.y - dir.y * b, p.z - dir.z * b, -dir.x * 4, 0, -dir.z * 4, FIRE, 1.6, 0.42, 0.05, 0.16, 0, 0);
          }
          break;
      }
    }
    for (const [mesh, n] of [[this.bolts, nb], [this.orbs, no], [this.rockets, nr]] as const) {
      mesh.count = n;
      mesh.instanceMatrix.needsUpdate = true;
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    }
  }

  // ------------------------------------------------------------ frame

  /** Call after every view has pushed its glows for the frame. */
  update(dt: number, projectiles: ProjectileState[]) {
    for (let i = this.delayed.length - 1; i >= 0; i--) {
      const d = this.delayed[i];
      if ((d.t -= dt) <= 0) {
        this.delayed.splice(i, 1);
        d.fn();
      }
    }
    this.drawProjectiles(projectiles, dt);

    const p = this.p;
    const pos = this.aPos.array as Float32Array, vel = this.aVel.array as Float32Array;
    const col = this.aCol.array as Float32Array, mix = this.aMix.array as Float32Array;
    let n = 0;
    const write = (i: number) => {
      const t = p.age[i] / p.life[i];
      const o = n * 4;
      pos[o] = p.x[i]; pos[o + 1] = p.y[i]; pos[o + 2] = p.z[i];
      pos[o + 3] = p.s0[i] + (p.s1[i] - p.s0[i]) * (1 - (1 - t) * (1 - t));
      vel[o] = p.vx[i]; vel[o + 1] = p.vy[i]; vel[o + 2] = p.vz[i]; vel[o + 3] = p.rot[i];
      const cool = p.kind[i] === FLAME ? 1 - t * 0.85 : 1;
      col[o] = p.r[i]; col[o + 1] = p.g[i] * cool; col[o + 2] = p.b[i] * cool * cool;
      col[o + 3] = p.a[i] * (1 - t) * (p.kind[i] === PUFF ? Math.min(1, t * 8) : 1);
      mix[n++] = p.kind[i] === FLAME ? SOFT : p.kind[i];
    };
    // Smoke first so fire and sparks composite on top of it.
    for (let i = 0; i < MAX_P; i++) {
      if (p.life[i] <= 0) continue;
      p.age[i] += dt;
      if (p.age[i] >= p.life[i]) {
        p.life[i] = 0;
        continue;
      }
      const k = Math.exp(-p.drag[i] * dt);
      p.vx[i] *= k; p.vz[i] *= k;
      p.vy[i] = p.vy[i] * k - p.grav[i] * dt;
      p.x[i] += p.vx[i] * dt; p.y[i] += p.vy[i] * dt; p.z[i] += p.vz[i] * dt;
      if (p.y[i] < 0.08 && p.grav[i] > 0) {
        p.y[i] = 0.08;
        p.vy[i] *= -0.4;
      }
      if (p.kind[i] === PUFF) write(i);
    }
    for (let i = 0; i < MAX_P; i++) if (p.life[i] > 0 && p.kind[i] !== PUFF) write(i);
    for (let i = 0; i < this.glows; i++) {
      const o = n * 4, s = i * 8, b = this.glowBuf;
      pos.set([b[s], b[s + 1], b[s + 2], b[s + 3]], o);
      vel.fill(0, o, o + 4);
      col.set([b[s + 4], b[s + 5], b[s + 6], 1], o);
      mix[n++] = SOFT;
    }
    this.glows = 0;
    this.geo.instanceCount = n;
    for (const a of [this.aPos, this.aVel, this.aCol, this.aMix]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, n * a.itemSize);
      a.needsUpdate = true;
    }

    for (const list of [this.rings, this.beams])
      for (const r of list) {
        if (!r.mesh.visible) continue;
        r.age += dt;
        const t = r.age / r.life;
        if (t >= 1) {
          r.mesh.visible = false;
          continue;
        }
        r.mat.uniforms.uK.value = t;
        const e = 1 - Math.pow(1 - t, 3);
        if (list === this.rings) r.mesh.scale.set(r.size * (0.12 + 0.88 * e), 1, r.size * (0.12 + 0.88 * e));
        else r.mesh.scale.set(r.size * (1 - t * 0.7), 34, r.size * (1 - t * 0.7));
      }

    for (const s of this.lights) {
      s.k *= 1 - damp(s.decay, dt);
      if (s.k < 0.4) s.k = 0;
      s.l.intensity = s.k;
    }

    this.deb.forEach((d, i) => {
      if (d.life > 0) {
        d.life -= dt;
        d.v.y -= G * dt;
        d.p.addScaledVector(d.v, dt);
        if (d.p.y < 0.12) {
          d.p.y = 0.12;
          d.v.set(d.v.x * 0.55, Math.abs(d.v.y) * 0.32, d.v.z * 0.55);
          d.w.multiplyScalar(0.5);
        }
        d.r.set(d.r.x + d.w.x * dt, d.r.y + d.w.y * dt, d.r.z + d.w.z * dt);
        obj.position.copy(d.p);
        obj.rotation.copy(d.r);
        obj.scale.setScalar(d.s * clamp(d.life * 2.5));
      } else {
        obj.position.set(0, -99, 0);
        obj.scale.setScalar(0);
      }
      obj.updateMatrix();
      this.debris.setMatrixAt(i, obj.matrix);
    });
    this.debris.instanceMatrix.needsUpdate = true;
  }

  /** Drops everything in flight, for restarts. */
  clear() {
    this.p.life.fill(0);
    this.delayed.length = 0;
    this.shakes.length = 0;
    for (const r of [...this.rings, ...this.beams]) r.mesh.visible = false;
    for (const l of this.lights) l.k = 0;
    for (const d of this.deb) d.life = 0;
  }

  // ------------------------------------------------------------ helpers

  private particle(kind: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, c: THREE.Color,
    gain: number, s0: number, s1: number, life: number, grav: number, drag: number, alpha = 1) {
    const p = this.p, i = this.head;
    this.head = (this.head + 1) % MAX_P;
    p.x[i] = x; p.y[i] = y; p.z[i] = z;
    p.vx[i] = vx; p.vy[i] = vy; p.vz[i] = vz;
    p.r[i] = c.r * gain; p.g[i] = c.g * gain; p.b[i] = c.b * gain;
    p.s0[i] = s0; p.s1[i] = s1; p.age[i] = 0; p.life[i] = life;
    p.grav[i] = grav; p.drag[i] = drag; p.kind[i] = kind; p.a[i] = alpha;
    p.rot[i] = Math.random() * 6.283;
  }

  private later(t: number, fn: () => void) {
    this.delayed.push({ t, fn });
  }

  private pooled(mesh: THREE.Mesh, mat: THREE.ShaderMaterial, order: number): Pooled {
    mesh.visible = false;
    mesh.renderOrder = order;
    this.group.add(mirrored(mesh));
    return { mesh, mat, age: 0, life: 1, size: 1 };
  }

  /** Prefers a free slot, else recycles the one closest to finishing. */
  private take(pool: Pooled[]): Pooled {
    return pool.find((r) => !r.mesh.visible) ?? pool.reduce((a, b) => (b.age / b.life > a.age / a.life ? b : a));
  }

  private start(r: Pooled, size: number, life: number, c: THREE.Color, gain: number) {
    r.age = 0;
    r.life = life;
    r.size = size;
    r.mat.uniforms.uC.value.copy(c).multiplyScalar(gain);
    r.mat.uniforms.uK.value = 0;
    r.mesh.visible = true;
  }

  private instanced(g: THREE.BufferGeometry, m: THREE.Material, n: number) {
    const mesh = new THREE.InstancedMesh(g, m, n);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.count = 0;
    this.group.add(mirrored(mesh));
    return mesh;
  }
}
