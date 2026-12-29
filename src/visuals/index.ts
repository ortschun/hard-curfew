import * as THREE from 'three';
import type { ArenaMap, FxEvent, GameState, MechState, Team, Vec2 } from '../game/types';
import { BANNER_FADE, BREACH_AT } from '../ui/layout';
import { createArena } from './arena';
import { buildAssets, type GameAssets } from './assets';
import { Bars } from './bars';
import { ChaseCamera } from './camera';
import { MarkerLayer, type Overlays } from './markers';
import { FOG_COLOR, FOG_DENSITY, mirrored, shared } from './materials';
import { MechView } from './mech';
import { StreetMirror } from './mirror';
import { clamp, rng } from './palette';
import { Post } from './post';
import { StructureLayer } from './structures';
import type { GameRenderer } from './types';
import { UnitLayer } from './units';
import { Vfx } from './vfx';

const BLUE_LAYER = 1;
const RED_LAYER = 2;
const HOLE_RADIUS = 6;
const NO_MARKERS: GameState['markers'] = [];
/** Title staging on the south boulevard: where each mech stands, and where its guns point. */
const HERO = { x: 3.4, z: 46, bodyYaw: Math.PI, aimYaw: Math.PI + 0.5 };
const RIVAL = { x: -4.5, z: 15, bodyYaw: 0, aimYaw: 0.2 };

export function createGameRenderer(): GameRenderer {
  return new Renderer();
}

class Renderer implements GameRenderer {
  private container!: HTMLElement;
  private gl!: THREE.WebGLRenderer;
  private post!: Post;
  private envTarget!: THREE.WebGLRenderTarget;
  private readonly scene = new THREE.Scene();
  private arena!: ReturnType<typeof createArena>;
  private structures!: StructureLayer;
  private units!: UnitLayer;
  private vfx!: Vfx;
  private markers!: MarkerLayer;
  private mirror!: StreetMirror;
  private assets!: GameAssets;
  private ready = false;
  private bars!: Bars;
  private blue!: MechView;
  private red!: MechView;
  private blueCam!: ChaseCamera;
  private redCam!: ChaseCamera;
  private observer: ResizeObserver | null = null;
  private readonly onResize = () => this.resize();

  private time = 0;
  private w = 1;
  private h = 1;
  private split = false;
  private phase: GameState['phase'] | null = null;
  private lastSimTime = 0;
  private endedAt = 0;
  private boom = 0;

  private readonly lens = new THREE.Vector3();
  private readonly look = new THREE.Vector3();

  private readonly overlays: Overlays = { missionCard: false, banner: false, breach: { blue: false, red: false } };
  private bannerUntil = 0;

  // Resolution governor
  private ratio = 1;
  private lastFrame = 0;
  private slow = 0;
  private frames = 0;

  init(container: HTMLElement, map: ArenaMap) {
    this.container = container;
    const gl = (this.gl = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false }));
    gl.outputColorSpace = THREE.SRGBColorSpace;
    gl.toneMapping = THREE.NoToneMapping; // graded in Post
    gl.shadowMap.enabled = true;
    gl.shadowMap.type = THREE.PCFShadowMap;
    gl.shadowMap.autoUpdate = false; // refreshed once per frame, shared by both viewports
    gl.info.autoReset = false;
    const el = gl.domElement;
    el.style.cssText = 'display:block;width:100%;height:100%';
    container.appendChild(el);
    this.ratio = Math.min(window.devicePixelRatio || 1, 1.5);
    this.post = new Post(4);

    const assets = (this.assets = buildAssets(Math.min(16, gl.capabilities.getMaxAnisotropy())));
    this.mirror = new StreetMirror();

    const scene = this.scene;
    scene.fog = new THREE.FogExp2(FOG_COLOR, FOG_DENSITY);
    scene.background = FOG_COLOR;
    scene.environment = this.buildEnvironment();
    scene.environmentIntensity = 0.8;
    // Night: barely any fill, a hard cold key raked across the lanes so both players see lit
    // flanks and long side shadows, and two low coloured rims that carve out the silhouettes.
    scene.add(mirrored(new THREE.HemisphereLight(0x94add3, 0x584252, 0.62)));
    const moon = new THREE.DirectionalLight(0xb9cbe5, 1.95);
    moon.position.set(-62, 78, 14);
    moon.castShadow = true;
    moon.shadow.mapSize.set(3072, 3072);
    const sc = moon.shadow.camera;
    sc.left = sc.bottom = -100;
    sc.right = sc.top = 100;
    sc.near = 5;
    sc.far = 230;
    moon.shadow.bias = -0.0006;
    moon.shadow.normalBias = 0.05;
    scene.add(mirrored(moon));
    for (const [hex, k, x, y, z] of [[0xff8648, 1.15, 70, 24, -6], [0x38a8d8, 0.4, -50, 22, -60]] as const) {
      const rim = new THREE.DirectionalLight(hex, k);
      rim.position.set(x, y, z);
      scene.add(mirrored(rim));
    }

    const skin = assets.armor;
    this.arena = createArena(map, assets);
    this.structures = new StructureLayer(skin);
    this.units = new UnitLayer(skin);
    this.vfx = new Vfx(skin);
    this.bars = new Bars();
    this.markers = new MarkerLayer({ blue: BLUE_LAYER, red: RED_LAYER, both: 0 });
    this.blue = new MechView('blue', map.blueSpawn, skin, BLUE_LAYER);
    this.red = new MechView('red', map.redSpawn, skin, RED_LAYER);
    scene.add(this.arena.group, this.structures.group, this.units.group, this.vfx.group, this.bars.mesh, this.markers.group);
    this.blue.addTo(scene);
    this.red.addTo(scene);
    this.blueCam = new ChaseCamera(1, BLUE_LAYER, map.blueSpawn);
    this.redCam = new ChaseCamera(-1, RED_LAYER, map.redSpawn);

    this.resize();
    this.warmUp();
    if (typeof ResizeObserver !== 'undefined') {
      this.observer = new ResizeObserver(this.onResize);
      this.observer.observe(container);
    }
    window.addEventListener('resize', this.onResize);
    this.ready = true;
  }

  render(state: GameState, events: FxEvent[], dt: number) {
    if (!this.ready) return;
    this.govern();
    dt = clamp(dt, 0, 0.1);
    this.time += dt;
    const t = this.time;
    shared.uTime.value = t;

    // A clock running backwards or a return to play means a new match.
    if (state.phase !== this.phase || state.time < this.lastSimTime - 0.05) {
      if (state.phase === 'playing' || state.phase === 'title') {
        this.vfx.clear();
        this.blueCam.reset();
        this.redCam.reset();
      }
      if (state.phase === 'victory' || state.phase === 'defeat') this.endedAt = t;
      this.phase = state.phase;
    }
    this.lastSimTime = state.time;
    const ended = state.phase === 'victory' || state.phase === 'defeat';

    this.arena.update(t);
    for (const e of events) {
      this.vfx.handle(e);
      if (e.type === 'transform') (e.team === 'blue' ? this.blueCam : this.redCam).punch();
    }
    if (ended) this.finale(state, t, dt);
    const markers = state.phase === 'playing' ? state.markers : NO_MARKERS;
    this.structures.update(state.structures, markers, state.blueBaseThreat, state.redBaseThreat, t, dt, this.vfx, this.bars);
    this.units.update(state.units, t, dt, this.vfx, this.bars);
    const title = state.phase === 'title';
    this.updateMech(this.blue, title ? this.onStage(state.blueMech, HERO, t) : state.blueMech, t, dt);
    this.updateMech(this.red, title ? this.onStage(state.redMech, RIVAL, t) : state.redMech, t, dt);
    this.vfx.update(dt, state.projectiles);
    this.bars.flush();
    this.markers.update(markers, t, dt);
    this.readOverlays(state, t);
    for (const s of this.vfx.shakes) {
      this.blueCam.shake(s.x, s.z, s.k);
      this.redCam.shake(s.x, s.z, s.k);
    }
    this.vfx.shakes.length = 0;

    const cinematic = title || (ended && t - this.endedAt > 1.4);
    this.split = state.playMode === 'split' && !cinematic;
    const aspect = (this.split ? this.w / 2 : this.w) / this.h;
    if (title) {
      // Knee height behind the hero's shoulder, drifting slowly. On narrow windows it backs off.
      const back = Math.pow(clamp(1.6 / aspect, 1, 3), 0.7);
      this.lens.set(HERO.x + 5.6 * back + Math.sin(t * 0.17) * 0.7, 1.75 + Math.sin(t * 0.23) * 0.25, HERO.z + 8.4 * back);
      this.look.set(HERO.x - 4.6, 3.5, HERO.z - 3); // aims left of the hero: the menu stands there
      this.blueCam.shot(this.lens, this.look, 44, aspect);
    } else if (cinematic) {
      const z = state.winner === 'red' ? 65 : -65; // hold on the fallen HQ
      this.blueCam.orbit(0, z, 31, 17, t * 0.14 + (z > 0 ? Math.PI : 0), 4, aspect);
    } else {
      this.blueCam.update(state.blueMech, aspect, t, dt, 1);
      if (this.split) this.redCam.update(state.redMech, aspect, t, dt, 1);
    }

    this.lock(this.blue, state.blueMech, state, this.blueCam.cam, dt);
    this.lock(this.red, state.redMech, state, this.redCam.cam, dt);

    const gl = this.gl;
    const W = this.post.target.width;
    const H = this.post.target.height;
    gl.info.reset();
    gl.shadowMap.needsUpdate = true;
    shared.uHole.value = cinematic ? 0 : HOLE_RADIUS;
    gl.setScissorTest(this.split);
    if (this.split) {
      const half = W >> 1;
      this.view(this.blueCam, 'blue', 0, half, H);
      this.view(this.redCam, 'red', half, W - half, H);
    } else this.view(this.blueCam, 'blue', 0, W, H);
    gl.setScissorTest(false);

    const hurt = (m: MechState) => (cinematic || !m.alive ? 0 : clamp(m.hitFlash) * 0.3 + clamp(0.3 - m.hp / m.maxHp) * (0.55 + 0.35 * Math.sin(t * 6)));
    this.post.render(gl, this.split, t, hurt(state.blueMech), hurt(state.redMech));
  }

  screenToGround(clientX: number, clientY: number): Vec2 | null {
    if (!this.ready) return null;
    const r = this.gl.domElement.getBoundingClientRect();
    const width = this.split ? r.width / 2 : r.width;
    if (!width || !r.height) return null;
    // Clamp so a cursor drifting over Red's half still gives Blue an edge-of-view aim point.
    const nx = clamp((clientX - r.left) / width) * 2 - 1;
    const ny = 1 - clamp((clientY - r.top) / r.height) * 2;
    return this.blueCam.pick(nx, ny);
  }

  dispose() {
    if (!this.ready) return;
    this.ready = false;
    this.observer?.disconnect();
    window.removeEventListener('resize', this.onResize);
    const textures = new Set<THREE.Texture>();
    this.scene.traverse((o) => {
      if (o instanceof THREE.InstancedMesh || o instanceof THREE.Light) o.dispose();
      const mesh = o as THREE.Mesh;
      if (!mesh.geometry) return;
      mesh.geometry.dispose();
      for (const m of [mesh.material].flat()) {
        for (const v of [...Object.values(m), ...Object.values(m.userData)]) if (v instanceof THREE.Texture) textures.add(v);
        for (const u of Object.values((m as THREE.ShaderMaterial).uniforms ?? {})) if (u.value instanceof THREE.Texture) textures.add(u.value);
        m.dispose();
      }
    });
    textures.forEach((t) => t.dispose());
    this.envTarget.dispose();
    this.structures.dispose();
    this.units.dispose();
    this.markers.dispose();
    this.blue.dispose();
    this.red.dispose();
    this.mirror.dispose();
    this.assets.dispose();
    this.post.dispose();
    this.scene.clear();
    this.gl.dispose();
    this.gl.domElement.remove();
  }

  // ---------------------------------------------------------------- internals

  private view(c: ChaseCamera, viewer: Team, x: number, w: number, h: number) {
    this.markers.layout(c.cam, viewer, this.split ? this.w / 2 : this.w, this.h, this.overlays);
    // Viewport and scissor live on the target so the shadow pass cannot reset them mid-render.
    this.mirror.render(this.gl, this.scene, c.cam);
    const rt = this.post.target;
    rt.viewport.set(x, 0, w, h);
    rt.scissor.set(x, 0, w, h);
    rt.scissorTest = this.split;
    shared.uFocus.value.copy(c.focus);
    this.gl.setRenderTarget(rt);
    this.gl.clear();
    this.gl.render(this.scene, c.cam);
  }

  /** Notes which HUD boxes cover the world this frame, so objective labels can keep out of their way. */
  private readOverlays(s: GameState, t: number) {
    const o = this.overlays;
    if (s.announcement) this.bannerUntil = t + BANNER_FADE;
    o.missionCard = !!s.tutorial;
    o.banner = t < this.bannerUntil;
    const [blue, red] = [s.blueBaseThreat > BREACH_AT, s.redBaseThreat > BREACH_AT];
    o.breach.blue = s.playMode === 'split' ? blue : blue || red; // one screen shows whichever is nearer
    o.breach.red = red;
  }

  private updateMech(v: MechView, m: MechState, t: number, dt: number) {
    v.update(m, t, dt, this.vfx);
    if (!m.alive) return;
    const hp = clamp(m.hp / m.maxHp);
    const sh = m.maxShield > 0 ? clamp(m.shield / m.maxShield) : -1;
    if (hp < 0.999 || (sh >= 0 && sh < 0.999)) this.bars.health(m.x, m.y + 6.7 - m.transformProgress * 3.2, m.z, 1.5, hp, sh);
    if (hp < 0.3 && Math.random() < dt * 16) this.vfx.smoke(m.x, m.y + 3, m.z, 0x1c1f28, 1.5, 1.2, 0.5);
  }

  /** A copy of the mech moved to its title mark; the simulation keeps its own position. */
  private onStage(m: MechState, mark: typeof HERO, t: number): MechState {
    return { ...m, ...mark, aimYaw: mark.aimYaw + Math.sin(t * 0.31 + mark.x) * 0.16 };
  }

  private lock(v: MechView, m: MechState, s: GameState, cam: THREE.Camera, dt: number) {
    const id = m.alive ? m.lockedTargetId : null;
    if (!id || s.phase !== 'playing') return v.setLock(null, cam, dt);
    for (const e of [s.blueMech, s.redMech])
      if (e.id === id) return v.setLock(e.alive ? { x: e.x, y: e.y + 2.8 - e.transformProgress * 1.3, z: e.z, size: 3.5 } : null, cam, dt);
    const u = s.units.find((e) => e.id === id);
    if (u) return v.setLock({ x: u.x, y: u.y + 1, z: u.z, size: this.units.geos[u.kind].size * 0.72 }, cam, dt);
    const b = s.structures.find((e) => e.id === id);
    v.setLock(b ? { x: b.x, y: 2.2, z: b.z, size: b.kind === 'turret' ? 3 : 4.4 } : null, cam, dt);
  }

  /** Chain of explosions rolling through the fallen HQ. */
  private finale(s: GameState, t: number, dt: number) {
    this.boom -= dt;
    if (this.boom > 0 || t - this.endedAt > 9) return;
    this.boom = 0.22 + Math.random() * 0.4;
    const z = s.winner === 'red' ? 65 : -65;
    const r = Math.random;
    this.vfx.handle({
      type: 'explosion', x: (r() - 0.5) * 24, y: 1 + r() * 7, z: z + Math.sign(z) * (r() * 13 - 2), scale: 1.2 + r() * 1.8, team: s.winner ?? 'neutral',
    });
  }

  private resize() {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    if (!w || !h) return;
    this.w = w;
    this.h = h;
    this.gl.setPixelRatio(this.ratio);
    this.gl.setSize(w, h, false);
    this.post.setSize(Math.floor(w * this.ratio), Math.floor(h * this.ratio));
    this.mirror.setSize(Math.floor(w * this.ratio), Math.floor(h * this.ratio));
  }

  /**
   * Draws one frame with every pooled effect and unit type switched on, so no shader
   * compiles (and hitches) the first time something spawns, dies or explodes.
   */
  private warmUp() {
    const hidden: THREE.Object3D[] = [];
    this.scene.traverse((o) => {
      if (!o.visible) hidden.push(o);
      o.visible = true;
      if (o instanceof THREE.InstancedMesh) o.count = 1;
    });
    const culled: THREE.Object3D[] = [];
    this.scene.traverse((o) => {
      if (o.frustumCulled) culled.push(o);
      o.frustumCulled = false;
    });
    this.blueCam.orbit(0, 0, 50, 24, 0.6, 4, this.w / this.h);
    this.blueCam.cam.layers.enable(RED_LAYER);
    this.gl.shadowMap.needsUpdate = true;
    this.view(this.blueCam, 'blue', 0, this.post.target.width, this.post.target.height);
    this.post.render(this.gl, false, 0, 0, 0);
    this.blueCam.cam.layers.disable(RED_LAYER);
    hidden.forEach((o) => (o.visible = false));
    culled.forEach((o) => (o.frustumCulled = true));
  }

  /** Steps internal resolution down if a machine cannot hold frame rate. Never steps back up mid-match. */
  private govern() {
    const now = performance.now();
    const ms = now - this.lastFrame;
    this.lastFrame = now;
    if (ms > 250) return; // tab was hidden or first frame
    this.frames++;
    if (ms > 21) this.slow++;
    if (this.frames < 90) return;
    if (this.slow > 55 && this.mirror.enabled && this.ratio < 0.8) this.mirror.enabled = false;
    else if (this.slow > 55 && this.ratio > 0.65) {
      this.ratio = Math.max(0.65, this.ratio * 0.82);
      this.resize();
    }
    this.frames = this.slow = 0;
  }

  /** Tiny neon light-box prefiltered into an environment map for wet asphalt and metal. */
  private buildEnvironment(): THREE.Texture {
    const s = new THREE.Scene();
    const box = new THREE.BoxGeometry(1, 1, 1);
    const mats: THREE.Material[] = [];
    const add = (hex: number, k: number, x: number, y: number, z: number, w: number, h: number, d: number, side: THREE.Side = THREE.FrontSide) => {
      const m = new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(k), side });
      mats.push(m);
      const o = new THREE.Mesh(box, m);
      o.position.set(x, y, z);
      o.scale.set(w, h, d);
      s.add(o);
    };
    add(0x263449, 1, 0, 0, 0, 60, 40, 60, THREE.BackSide);
    add(0x9ab4cc, 6, -14, 18, 5, 12, 0.5, 12); // moon behind cloud
    add(0x283348, 1, 0, -9, 0, 60, 0.5, 60); // wet street
    add(0xffd2a1, 2.6, 19, 7, 9, 1, 5, 12); // office ribbons
    add(0xc1e4ff, 3.2, -21, 7, -4, 1, 3, 17);
    // Ragged ring of towers: dark slabs carrying narrow bright signs, so plating picks up streaks.
    const r = rng(2098);
    const neon = [0x2aa8ff, 0xff2e6a, 0xffa040, 0x9a5cff, 0x20e8d0];
    for (let i = 0; i < 34; i++) {
      const a = (i / 34) * Math.PI * 2, R = 24 + r() * 3;
      const [x, z] = [Math.sin(a) * R, Math.cos(a) * R];
      add(neon[Math.floor(r() * 5)], 5 + r() * 9, x, -2 + r() * 12, z, 0.5 + r() * 1.6, 1 + r() * 6, 0.5 + r() * 1.6);
    }
    add(0x2aa8ff, 6, 0, 1, 28, 26, 1.2, 0.5); // Metro side
    add(0xff3048, 6, 0, 1, -28, 26, 1.2, 0.5); // NULL SAINT side
    const gen = new THREE.PMREMGenerator(this.gl);
    this.envTarget = gen.fromScene(s, 0.02);
    gen.dispose();
    box.dispose();
    mats.forEach((m) => m.dispose());
    return this.envTarget.texture;
  }
}
