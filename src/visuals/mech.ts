import * as THREE from 'three';
import type { MechState, Team, Vec2 } from '../game/types';
import type { PbrSet } from './assets';
import { ArmorMaterial, glowShader, mirrored } from './materials';
import { MechBody } from './mech-kit';
import { TEAMS, clamp, damp, lerp, smooth } from './palette';
import type { Vfx } from './vfx';

const WHITE_HOT = new THREE.Color(0xfff0d0);

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

export class MechView {
  readonly group = new THREE.Group();
  private readonly glow: THREE.Color;
  private readonly body: MechBody;
  private readonly yaw = new THREE.Group();
  private readonly tilt = new THREE.Group();
  private readonly shield: THREE.Mesh;
  private readonly wash: THREE.Mesh;
  private readonly holo: THREE.Group;
  private holoMat!: THREE.ShaderMaterial;
  private readonly reticle: THREE.Mesh;
  private readonly reticleGroup = new THREE.Group();
  readonly underglow: THREE.PointLight;
  private readonly scan: THREE.Mesh;
  private readonly strobe = [new THREE.Color(), new THREE.Color()] as const;
  private readonly tip = new THREE.Vector3();
  private cycle = 0;
  private lastCycle = 0;
  private flip = 0;
  private reverse = false;
  private pitch = 0;
  private roll = 0;
  private stride = 0;
  private trail = 0;
  private wasAlive = true;
  private sink = 0;

  constructor(readonly team: Team, private readonly spawn: Vec2, skin: PbrSet, layer: number) {
    const pal = TEAMS[team];
    const mat = new ArmorMaterial(team, skin);
    const glow = (this.glow = team === 'red' ? new THREE.Color(0xff5a12) : pal.glow.clone()); // orange visor against crimson paint
    mat.fx.uGlowCol.value.copy(glow);
    this.body = new MechBody(team, mat, glow);
    this.group.add(this.yaw);
    this.yaw.add(this.tilt);
    this.tilt.add(this.body.root);

    this.shield = new THREE.Mesh(new THREE.SphereGeometry(3.4, 48, 32), glowShader({
      uniforms: { uC: { value: pal.glow2.clone() }, uK: { value: 0 } },
      fragmentPars: 'uniform vec3 uC; uniform float uK;',
      fragment: `
        float f = 1.0 - abs(dot(vN, vV));
        float rim = pow(f, 5.0) * 1.5 + smoothstep(0.80, 0.97, f) * 0.5;
        col = vec4(uC * rim, uK * uK);`,
    }));
    this.shield.visible = false;
    this.group.add(this.shield);

    this.wash = new THREE.Mesh(new THREE.PlaneGeometry(9.5, 9.5).rotateX(-Math.PI / 2), glowShader({
      uniforms: { uC: { value: glow.clone() }, uK: { value: 0 } },
      fragmentPars: 'uniform vec3 uC; uniform float uK;',
      contact: '0.72 * (1.0 - smoothstep(0.12, 0.83, r))',
      fragment: `
        float r = length(vUv - 0.5) * 2.0; float a = atan(vUv.y - 0.5, vUv.x - 0.5);
        float ring = 0.5 + 0.5 * sin(r * 26.0 - uTime * 22.0 + sin(a * 7.0) * 0.8);
        col = vec4(uC, uK * (pow(max(0.0, 1.0 - r), 1.6) * 0.9 + ring * smoothstep(1.0, 0.45, r) * smoothstep(0.2, 0.5, r) * 0.22));`,
    }));
    this.wash.renderOrder = 3;
    this.group.add(this.wash);

    this.underglow = new THREE.PointLight(glow, 0, 13, 1.8);

    // Band of hard light that sweeps the chassis while it changes shape.
    this.scan = new THREE.Mesh(new THREE.CylinderGeometry(3.1, 3.1, 1, 40, 1, true), glowShader({
      uniforms: { uC: { value: pal.glow2.clone() }, uK: { value: 0 } },
      fragmentPars: 'uniform vec3 uC; uniform float uK;',
      fragment: `
        float core = smoothstep(0.5, 0.0, abs(vUv.y - 0.5));
        float arc = step(0.62, fract(sin(floor(vUv.x * 60.0) + floor(uTime * 40.0) * 7.0) * 4375.5));
        col = vec4(mix(uC, vec3(1.0), pow(core, 8.0) * 0.6) * (pow(core, 5.0) * 0.8 + arc * core * 0.5), uK);`,
      side: THREE.DoubleSide,
    }));
    this.scan.visible = false;
    this.group.add(this.scan);

    this.holo = this.buildHologram(pal.glow2);
    this.reticle = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), glowShader({
      uniforms: { uC: { value: team === 'blue' ? new THREE.Color(0x40e8ff) : new THREE.Color(0xff8a28) } },
      fragmentPars: 'uniform vec3 uC;',
      fragment: `
        vec2 p = vUv * 2.0 - 1.0; float r = length(p); float a = atan(p.y, p.x) + uTime * 1.4;
        float seg = step(0.32, abs(fract(a / 1.5708) - 0.5) * 2.0);
        float ring = smoothstep(0.045, 0.02, abs(r - 0.82)) * seg;
        float b = a - uTime * 2.8;
        float inner = smoothstep(0.03, 0.01, abs(r - 0.62)) * step(0.6, fract(b / 2.0944));
        vec2 q = abs(p); float tick = step(min(q.x, q.y), 0.022) * step(0.86, max(q.x, q.y)) * step(r, 1.0);
        col = vec4(uC * 1.4, ring + inner * 0.8 + tick);`,
      depthTest: false,
    }));
    this.reticle.renderOrder = 30;
    this.reticle.layers.set(layer);
    this.reticleGroup.add(this.reticle);
    this.reticleGroup.visible = false;
  }

  addTo(scene: THREE.Object3D) {
    mirrored(this.body.root);
    // The light stays out of the group: hiding it on death would change the light count and recompile shaders.
    scene.add(this.group, this.holo, this.reticleGroup, mirrored(this.underglow));
  }

  /** World position the reticle should track, or null when nothing is locked. */
  setLock(target: { x: number; y: number; z: number; size: number } | null, camera: THREE.Camera, dt: number) {
    const g = this.reticleGroup;
    if (!target) {
      g.visible = false;
      return;
    }
    const k = g.visible ? damp(18, dt) : 1;
    if (!g.visible) g.scale.setScalar(target.size * 2.4); // snap-in from wide
    g.visible = true;
    g.position.lerp(new THREE.Vector3(target.x, target.y, target.z), k);
    g.scale.setScalar(lerp(g.scale.x, target.size, damp(9, dt)));
    g.quaternion.copy(camera.quaternion);
  }

  update(m: MechState, time: number, dt: number, vfx: Vfx) {
    const pal = TEAMS[this.team];
    const t = clamp(m.transformProgress);
    if (m.alive && !this.wasAlive) {
      vfx.beam(m.x, m.z, pal.glow2, 2.6, 0.8);
      vfx.ring(m.x, 0.2, m.z, 7, pal.glow2, 0.5);
      this.pitch = this.roll = this.stride = 0;
    }
    this.wasAlive = m.alive;
    this.group.visible = m.alive;
    this.updateHologram(m, time);
    if (!m.alive) {
      this.underglow.intensity = 0;
      return;
    }

    const speed = Math.hypot(m.vx, m.vz);
    const fold = smooth(0.0, 0.75, t);
    const deploy = smooth(0.3, 1, t);

    // Walkers wade into the channel, hovercraft skim over it.
    this.sink = lerp(this.sink, m.inCanal && m.y < 0.5 ? 1 - fold : 0, damp(8, dt));
    this.group.position.set(m.x, m.y - this.sink * 1.15, m.z);

    // Retreating while firing: the legs back-pedal instead of twisting the waist right round.
    const away = Math.abs(wrap(m.aimYaw - m.bodyYaw));
    this.reverse = fold < 0.5 && away > (this.reverse ? 1.6 : 2.0);
    this.flip = lerp(this.flip, this.reverse ? Math.PI : 0, damp(12, dt));
    const heading = m.bodyYaw + this.flip;
    this.cycle += (m.walkCycle - this.lastCycle) * (this.reverse ? -1 : 1);
    this.lastCycle = m.walkCycle;
    this.yaw.rotation.y = heading;
    this.underglow.position.set(m.x, m.y + 0.9, m.z);

    // Velocity in the body frame drives lean.
    const s = Math.sin(heading), c = Math.cos(heading);
    const fwd = m.vx * s + m.vz * c;
    const lat = m.vx * c - m.vz * s;
    const kick = clamp(m.muzzleFlash);
    this.pitch = lerp(this.pitch, clamp(fwd * lerp(0.008, 0.006, fold), -0.3, 0.3), damp(6, dt));
    // Banking comes from how far the nose lags the direction of travel, plus sideways slip.
    this.roll = lerp(this.roll, clamp(-lat * lerp(0.01, 0.034, fold), -0.55, 0.55), damp(7, dt));
    const twist = wrap(m.aimYaw - heading);
    this.stride = lerp(this.stride, clamp(speed / 7), damp(9, dt));
    const amp = this.stride * (1 - fold);
    // Recoil shoves the chassis back along the line of fire.
    const shove = kick * lerp(0.05, 0.02, fold);
    this.tilt.rotation.set(this.pitch - Math.cos(twist) * shove, 0, this.roll + Math.sin(twist) * shove);
    this.tilt.position.set(-Math.sin(twist) * kick * 0.12, 0, -Math.cos(twist) * kick * 0.12);

    const flash = clamp(m.hitFlash);
    this.blink(time);
    this.body.pose({
      t, fold, deploy, amp, twist, kick, flash, time, dt, cycle: this.cycle, strobe: this.strobe,
      thrust: clamp(speed / 24), phase: this.team === 'red' ? 2 : 0,
    });

    const morph = Math.sin(Math.PI * t);
    this.scan.visible = morph > 0.02;
    this.scan.position.y = lerp(5.6, 0.5, t);
    this.scan.scale.set(lerp(0.8, 1.05, morph), 0.3, lerp(0.8, 1.05, morph));
    (this.scan.material as THREE.ShaderMaterial).uniforms.uK.value = morph;

    // Feedback
    this.shield.visible = m.hitFlash > 0 && m.shield > 0;
    (this.shield.material as THREE.ShaderMaterial).uniforms.uK.value = flash;
    const swell = lerp(1.04, 1, flash); // the bubble gives a little as the hit drains away
    this.shield.position.y = lerp(2.6, 1.3, fold);
    this.shield.scale.set(swell, swell * lerp(1, 0.66, fold), swell);

    const thrust = 0.65 + clamp(speed / 20) * 0.5;
    (this.wash.material as THREE.ShaderMaterial).uniforms.uK.value = (fold * thrust + 0.1) * 0.24;
    this.wash.position.y = 0.12 - m.y;
    this.wash.visible = !(m.inCanal && fold < 0.5);
    this.underglow.intensity = lerp(3, 8, fold) * (0.9 + 0.1 * Math.sin(time * 31)) + kick * 34;

    // Twin exhaust ribbons and spray
    if (fold > 0.6 && speed > 4) {
      this.trail += dt * 70;
      while (this.trail > 1) {
        this.trail -= 1;
        const side = Math.random() < 0.5 ? -1 : 1;
        const bx = -s * 2.6 + c * side * 0.75, bz = -c * 2.6 - s * side * 0.75;
        vfx.spark(m.x + bx, m.y + 1.0, m.z + bz, -m.vx * 0.12 - s * 5, 0.2, -m.vz * 0.12 - c * 5, this.glow, 0.85, 0.28);
        if (Math.random() < 0.3)
          vfx.smoke(m.x + bx * 0.8, 0.25, m.z + bz * 0.8, m.inCanal ? 0x7fe8dc : 0x8fa4c0, 0.9, 0.55, 0.16);
      }
    }
    if (kick > 0.25) {
      this.group.updateMatrixWorld(true);
      for (const i of [0, 1]) {
        const p = this.body.muzzle(i, this.tip);
        vfx.glow(p.x, p.y, p.z, 1.25 * kick, pal.glow2, 1.5);
        vfx.glow(p.x, p.y, p.z, 0.55 * kick, WHITE_HOT, 2.2);
      }
    }
  }

  /** Double-flash pursuit strobe, cyan on one shoulder and deep blue on the other. */
  private blink(time: number) {
    const k = (time * 2.6) % 1;
    const on = (a: number) => (k > a && k < a + 0.12) || (k > a + 0.2 && k < a + 0.3);
    this.strobe[0].setRGB(0.02, on(0) ? 7 : 0.12, on(0) ? 9 : 0.16);
    this.strobe[1].setRGB(0.02, on(0.5) ? 1.4 : 0.05, on(0.5) ? 11 : 0.3);
  }

  dispose() {
    this.body.dispose();
  }

  private buildHologram(color: THREE.Color): THREE.Group {
    const g = new THREE.Group();
    g.position.set(this.spawn.x, 0, this.spawn.z);
    const mat = glowShader({
      uniforms: { uC: { value: color.clone() }, uK: { value: 0 } },
      vertexPars: 'varying float vY;',
      vertex: 'vY = (modelMatrix * vec4(position, 1.0)).y;',
      fragmentPars: 'uniform vec3 uC; uniform float uK; varying float vY;',
      fragment: `
        if (vY > uK * 6.5) discard;
        float scan = 0.45 + 0.55 * step(0.45, fract(vY * 4.0 - uTime * 2.0));
        float edge = smoothstep(0.5, 0.0, uK * 6.5 - vY);
        col = vec4(uC, (pow(1.0 - abs(dot(vN, vV)), 1.5) * 1.1 + 0.16) * scan + edge * 1.6);`,
    });
    this.holoMat = mat;
    g.add(this.body.hologram(mat));
    const beam = new THREE.Mesh(new THREE.CylinderGeometry(2.8, 2.8, 26, 24, 1, true).translate(0, 13, 0), glowShader({
      uniforms: { uC: { value: color.clone() } },
      fragmentPars: 'uniform vec3 uC;',
      fragment: `float l = 0.55 + 0.45 * sin(vUv.x * 120.0 + uTime * 3.0);
        col = vec4(uC, smoothstep(3.0, 14.0, vDist) * facing() * pow(1.0 - vUv.y, 2.2) * (0.16 + 0.24 * l) * (0.8 + 0.2 * sin(vUv.y * 60.0 - uTime * 14.0)));`,
      side: THREE.DoubleSide,
    }));
    beam.renderOrder = 4;
    g.add(beam);
    g.visible = false;
    return g;
  }

  private updateHologram(m: MechState, time: number) {
    // Boot Camp parks the rival with an endless timer: that is an absence, not a respawn.
    this.holo.visible = !m.alive && m.respawnTimer < 60;
    if (!this.holo.visible) return;
    this.holo.rotation.y = time * 0.9;
    this.holoMat.uniforms.uK.value = clamp(1.08 - m.respawnTimer / 4, 0.06, 1.1);
  }
}
