import * as THREE from 'three';
import type { Owner, Team, WorldMarker } from '../game/types';
import { BANNER_BOTTOM, BREACH_BADGE, MISSION_CARD, type Box } from '../ui/layout';
import { glowShader } from './materials';
import { clamp, damp, lerp } from './palette';

const TONES: Record<Owner, { css: string; light: THREE.Color }> = {
  blue: { css: '#38e4ff', light: new THREE.Color(0x00d8ff) },
  red: { css: '#ff5a6e', light: new THREE.Color(0xff2e4c) },
  neutral: { css: '#ffc860', light: new THREE.Color(0xa87428) },
};
/** Height each kind of beacon floats at, clear of whatever it points to. */
const FLOAT: Record<WorldMarker['kind'], number> = { waypoint: 4.2, capture: 13.2, target: 6, escort: 6, defend: 6 };
/** A shape for every kind of order, so beacons do not rely on colour alone. */
const SHAPE: Record<WorldMarker['kind'], string> = { waypoint: '◎', capture: '◎', target: '◆', defend: '◆', escort: '▲' };
/** Plate half-height as a fraction of the view's half-height, so labels read the same in every layout. */
const PLATE_H = 0.032;
/** Clear space kept round every plate, in CSS pixels. */
const GAP = 10;

/** What the HUD is showing over the world right now. */
export interface Overlays {
  missionCard: boolean;
  banner: boolean;
  /** Players whose half carries a breach badge. */
  breach: Record<Team, boolean>;
}
const LABEL_H = 72;
const MAX_LABELS = 24;

interface Label {
  tex: THREE.CanvasTexture;
  aspect: number;
}

/** Text plates, drawn once per wording and tone and then reused for the rest of the session. */
class LabelCache {
  private readonly items = new Map<string, Label>();

  get(text: string, tone: Owner): Label {
    const key = `${tone}|${text}`;
    let l = this.items.get(key);
    if (l) this.items.delete(key); // re-insert below: Map order doubles as least-recently-used
    else l = this.draw(text, tone);
    this.items.set(key, l);
    return l;
  }

  /** Drops the oldest plates that nothing on screen is using. */
  trim(inUse: (l: Label) => boolean) {
    for (const [key, l] of this.items) {
      if (this.items.size <= MAX_LABELS) return;
      if (inUse(l)) continue;
      l.tex.dispose();
      this.items.delete(key);
    }
  }

  dispose() {
    this.items.forEach((l) => l.tex.dispose());
    this.items.clear();
  }

  private draw(text: string, tone: Owner): Label {
    const el = document.createElement('canvas');
    const g = el.getContext('2d')!;
    const font = '800 34px -apple-system, "Segoe UI", Roboto, Arial, sans-serif';
    g.font = font;
    const w = Math.ceil(g.measureText(text).width) + 64;
    el.width = w;
    el.height = LABEL_H;
    const c = 14;
    g.beginPath(); // cut-corner plate
    g.moveTo(c, 3); g.lineTo(w - 3, 3); g.lineTo(w - 3, LABEL_H - c); g.lineTo(w - c, LABEL_H - 3); g.lineTo(3, LABEL_H - 3); g.lineTo(3, c);
    g.closePath();
    g.fillStyle = 'rgba(4,8,16,0.9)';
    g.fill();
    g.strokeStyle = TONES[tone].css;
    g.lineWidth = 4;
    g.stroke();
    g.fillStyle = TONES[tone].css;
    g.fillRect(14, 20, 7, LABEL_H - 40);
    g.font = font; // resizing the canvas reset it
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#ffffff';
    g.fillText(text, w / 2 + 6, LABEL_H / 2 + 2);
    const tex = new THREE.CanvasTexture(el);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    return { tex, aspect: w / LABEL_H };
  }
}

const clip = new THREE.Vector4();
const RING = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
const COLUMN = new THREE.CylinderGeometry(1, 1, 1, 28, 1, true).translate(0, 0.5, 0);
const PLATE = new THREE.PlaneGeometry(2, 2);
/** Downward arrowhead: two folded blades, so it has a face from every side. */
const CHEVRON = new THREE.ConeGeometry(0.85, 1.25, 4, 1).rotateX(Math.PI).toNonIndexed();
CHEVRON.computeVertexNormals();

class Beacon {
  readonly group = new THREE.Group();
  private readonly ring: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly column: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly chevron: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly plate: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private text = '';
  private tone: Owner | null = null;
  private born = 0;
  label: Label | null = null;
  id: string | null = null;

  constructor() {
    const uC = { value: new THREE.Color() };
    const uPulse = { value: 0 };
    this.ring = new THREE.Mesh(RING, glowShader({
      uniforms: { uC, uPulse },
      fragmentPars: 'uniform vec3 uC; uniform float uPulse;',
      fragment: `
        vec2 p = vUv * 2.0 - 1.0; float r = length(p); float a = atan(p.y, p.x) / 6.28318;
        float px = fwidth(r) * 1.5;
        float rim = smoothstep(0.018 + px, 0.018, abs(r - 0.965));
        float dash = smoothstep(0.03 + px, 0.03, abs(r - 0.87)) * step(0.45, fract(a * 16.0 + uTime * 0.35));
        float sweep = fract(uTime * 0.55);
        float wave = smoothstep(0.10, 0.0, abs(r - sweep)) * (1.0 - sweep) * uPulse;
        col = vec4(uC, step(r, 1.0) * (rim * 1.5 + dash * 0.8 + wave * 0.7 + 0.05));`,
    }));
    this.ring.renderOrder = 4;
    this.column = new THREE.Mesh(COLUMN, glowShader({
      uniforms: { uC },
      fragmentPars: 'uniform vec3 uC;',
      fragment: `
        float edge = 0.35 + 0.65 * pow(1.0 - abs(dot(vN, vV)), 1.5);
        col = vec4(uC, pow(1.0 - vUv.y, 1.6) * edge * (0.75 + 0.25 * sin(vUv.y * 40.0 - uTime * 6.0)) * 0.42);`,
      side: THREE.DoubleSide,
    }));
    this.column.renderOrder = 10;
    this.chevron = new THREE.Mesh(CHEVRON, glowShader({
      uniforms: { uC },
      fragmentPars: 'uniform vec3 uC;',
      fragment: `float f = 1.0 - abs(dot(vN, vV)); col = vec4(uC, 0.55 + f * 1.1);`,
    }));
    this.chevron.renderOrder = 11;
    this.plate = new THREE.Mesh(PLATE, new THREE.ShaderMaterial({
      uniforms: { uMap: { value: null }, uK: { value: 0 }, uAt: { value: new THREE.Vector2() }, uSize: { value: new THREE.Vector2() } },
      vertexShader: /* glsl */ `
        uniform vec2 uAt, uSize; varying vec2 vUv;
        void main(){ vUv = uv; gl_Position = vec4(uAt + position.xy * uSize, 0.0, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap; uniform float uK; varying vec2 vUv;
        void main(){ vec4 t = texture2D(uMap, vUv); gl_FragColor = vec4(t.rgb * 0.8, t.a * uK); }`,
      transparent: true, depthTest: false, depthWrite: false,
    }));
    this.plate.renderOrder = 40;
    this.plate.frustumCulled = false;
    this.group.add(this.ring, this.column, this.chevron, this.plate);
    this.group.visible = false;
  }

  show(m: WorldMarker, labels: LabelCache, time: number, dt: number, fresh: boolean, layer: number) {
    if (fresh) {
      this.born = 0;
      this.group.position.set(m.x, 0, m.z);
    }
    this.born = Math.min(1, this.born + dt * 3.5);
    const g = this.group;
    g.visible = true;
    // Smooths over simulation steps when the marker rides on a moving tank.
    g.position.x = lerp(g.position.x, m.x, damp(24, dt));
    g.position.z = lerp(g.position.z, m.z, damp(24, dt));
    const text = `${SHAPE[m.kind]}  ${m.label}`;
    if (text !== this.text || m.tone !== this.tone) {
      this.text = text;
      this.tone = m.tone;
      this.label = labels.get(text, m.tone);
      this.plate.material.uniforms.uMap.value = this.label.tex;
      this.ring.material.uniforms.uC.value.copy(TONES[m.tone].light);
    }
    for (const o of [g, ...g.children]) o.layers.set(layer);
    const ease = 1 - Math.pow(1 - this.born, 3);
    const radius = m.radius ?? 3;
    this.ring.material.uniforms.uPulse.value = m.pulse ? 1 : 0;
    this.ring.position.y = 0.16 + m.y * 0.1;
    this.ring.scale.setScalar(radius * lerp(1.7, 1, ease));
    const top = FLOAT[m.kind];
    this.column.position.y = 0.1;
    this.column.scale.set(0.5 * ease, top + 9, 0.5 * ease);
    const bob = Math.sin(time * 2.4) * 0.28;
    this.chevron.position.y = top + bob;
    this.chevron.rotation.y = time * 1.1;
    this.chevron.scale.setScalar(ease * (m.pulse ? 1 + 0.07 * Math.sin(time * 5) : 0.9));
    this.plate.position.y = top + 1.1;
    this.plate.material.uniforms.uK.value = ease;
  }

  /** World point the plate belongs to. */
  anchor(out: THREE.Vector4): THREE.Vector4 {
    const p = this.group.position;
    return out.set(p.x, this.plate.position.y, p.z, 1);
  }

  /** Centre and half-size in clip space. */
  place(x: number, y: number, w: number, h: number) {
    this.plate.material.uniforms.uAt.value.set(x, y);
    this.plate.material.uniforms.uSize.value.set(w, h);
  }

  hide() {
    this.group.visible = false;
    this.id = null;
  }
}

/** World-space objective beacons. Beacons are pooled and label textures cached, so a frame allocates nothing on the GPU. */
export class MarkerLayer {
  readonly group = new THREE.Group();
  private readonly pool: Beacon[] = [];
  private readonly labels = new LabelCache();

  /** `layers` keeps orders addressed to one player off the other's half of the screen. */
  constructor(private readonly layers: Record<Team | 'both', number>) {
    for (let i = 0; i < 6; i++) this.grow();
  }

  update(list: readonly WorldMarker[], time: number, dt: number) {
    for (const b of this.pool) if (b.id !== null && !list.some((m) => m.id === b.id)) b.hide();
    for (const m of list) {
      let b = this.pool.find((x) => x.id === m.id);
      const fresh = !b;
      if (!b) {
        b = this.pool.find((x) => x.id === null) ?? this.grow();
        b.id = m.id;
      }
      b.show(m, this.labels, time, dt, fresh, this.layers[m.viewer ?? 'both']);
      if (fresh) this.labels.trim((l) => this.pool.some((x) => x.label === l));
    }
  }

  /**
   * Places the plates for one player's view, right before it is drawn: beside their targets, held
   * inside the frame, and clear of the HUD and of each other. Returns the boxes it settled on.
   */
  layout(cam: THREE.PerspectiveCamera, viewer: Team, width: number, height: number, overlays: Overlays): Box[] {
    const placed: Box[] = [];
    const taken: Box[] = [];
    if (overlays.banner) taken.push({ left: 0, top: 0, right: width, bottom: BANNER_BOTTOM });
    if (overlays.breach[viewer])
      taken.push({ left: (width - BREACH_BADGE.width) / 2, right: (width + BREACH_BADGE.width) / 2, top: BREACH_BADGE.top, bottom: BREACH_BADGE.bottom });
    for (const b of this.pool) {
      if (!b.group.visible || !b.label || !b.group.layers.test(cam.layers)) continue;
      const hh = (PLATE_H * height) / 2;
      const hw = Math.min(hh * b.label.aspect, width * 0.22);
      b.anchor(clip).applyMatrix4(cam.matrixWorldInverse).applyMatrix4(cam.projectionMatrix);
      // Targets behind the lens are pinned to the bottom edge on their own side.
      const [nx, ny] = clip.w > 0.5 ? [clip.x / clip.w, clip.y / clip.w + 0.05] : [Math.sign(clip.x || 1) * 2, -2];
      let x = clamp(((nx + 1) / 2) * width, hw + width * 0.015, width - hw - width * 0.015);
      let y = clamp(((1 - ny) / 2) * height, height * 0.15, height * 0.71);
      const hits = (o: Box) => x + hw + GAP > o.left && x - hw - GAP < o.right && y + hh + GAP > o.top && y - hh - GAP < o.bottom;
      if (overlays.missionCard && hits(MISSION_CARD)) {
        const [across, down] = [MISSION_CARD.right + GAP + hw, MISSION_CARD.bottom + GAP + hh];
        if (across - x < down - y) x = across;
        else y = down;
      }
      // Only ever moves down, so this settles once nothing is left above to run into.
      for (let o = taken.find(hits); o; o = taken.find(hits)) y = o.bottom + GAP + hh + 0.01;
      const box = { left: x - hw, right: x + hw, top: y - hh, bottom: y + hh };
      taken.push(box);
      placed.push(box);
      b.place((x / width) * 2 - 1, 1 - (y / height) * 2, (hw / width) * 2, (hh / height) * 2);
    }
    return placed;
  }

  dispose() {
    this.labels.dispose();
  }

  private grow(): Beacon {
    const b = new Beacon();
    this.pool.push(b);
    this.group.add(b.group);
    return b;
  }
}
