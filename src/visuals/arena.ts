import * as THREE from 'three';
import type { ArenaMap, MapBlock, Vec2 } from '../game/types';
import type { GameAssets, PbrSet } from './assets';
import { Kit } from './kit';
import { ArmorMaterial, FOG_COLOR, FOG_DENSITY, createFacadeMaterial, glowShader, mirrored, shared } from './materials';
import { rng } from './palette';
import { SIGNS, groundDetail, groundMacro, groundSpill, signAtlas, signUv, windowLights } from './textures';

const CYAN = 0x18b6ff;
const RED = 0xff2a3c;
const AMBER = 0xb8792a;
const TEAL = 0x10e0c4;
const NEONS = [0xff2e88, 0x2ab8ff, 0xffa030, 0x9a5cff, 0x28ffc0];
const FACADE_TILE = 24;
/** Close buildings and the seawall repeat the cast concrete every 13 units. */
const WALL_TILE = 13;

/** Territory colour: blue in the south, amber midfield, red in the north. */
function territory(z: number): THREE.Color {
  const k = THREE.MathUtils.smoothstep(Math.abs(z), 15, 17);
  return new THREE.Color(AMBER).lerp(new THREE.Color(z > 0 ? CYAN : RED), k);
}

export function createArena(map: ArenaMap, assets: GameAssets) {
  const group = new THREE.Group();
  const add = <T extends THREE.Object3D>(o: T, shadow = false): T => {
    o.traverse((c) => {
      c.matrixAutoUpdate = false;
      c.updateMatrix();
      c.castShadow = shadow;
      c.receiveShadow = shadow;
    });
    group.add(o);
    return o;
  };

  add(buildGround(map, assets.asphalt)).receiveShadow = true;
  const outer = new THREE.Mesh(
    new THREE.PlaneGeometry(900, 900).rotateX(-Math.PI / 2).translate(0, -3, 0),
    new THREE.MeshBasicMaterial({ color: 0x05080f }),
  );
  add(outer);

  // Same plate set as the vehicles, but dull and mostly non-metallic: street furniture, not armour.
  const near = new ArmorMaterial('neutral', assets.armor, true);
  const flat = new ArmorMaterial('neutral', assets.armor);
  for (const m of [near, flat]) {
    m.metalness = 0.35;
    m.envMapIntensity = 1;
  }

  const tall = new Kit(6, 0.09);
  const low = new Kit(6, 0.05);
  const facade = new Kit(WALL_TILE);
  const signs: SignQuad[] = [];
  let buildingIndex = 0;
  map.blocks.forEach((b, i) => {
    buildBlock(b, i, tall, facade, signs, buildingIndex);
    if (b.style === 'building') buildingIndex++;
  });
  buildCanals(map, low);
  buildBridges(map, low);
  buildGantry(tall);
  add(buildLamps(map, tall));
  mirrored(add(new THREE.Mesh(tall.build(), near), true));
  mirrored(add(new THREE.Mesh(low.build(), flat), true));

  const pbr = assets.facade;
  const windows = windowLights();
  mirrored(add(new THREE.Mesh(facade.build(), createFacadeMaterial({ pbr, windows, hole: true })), true));

  const sky = new Kit(FACADE_TILE);
  const skyLow = new Kit(6);
  buildSkyline(sky, skyLow, signs);
  mirrored(add(new THREE.Mesh(sky.build(), createFacadeMaterial({ pbr, windows, hole: false }))));
  mirrored(add(new THREE.Mesh(skyLow.build(), flat)));
  mirrored(add(new THREE.Mesh(signGeometry(signs), signMaterial(signAtlas()))));

  add(new THREE.Mesh(waterGeometry(map), waterMaterial())).renderOrder = 1;
  const strips = add(new THREE.Mesh(laneGeometry(map), laneMaterial()));
  strips.renderOrder = 2;
  mirrored(add(new THREE.Mesh(new THREE.SphereGeometry(420, 32, 20), skyMaterial()))).renderOrder = -1;

  const beams = mirrored(buildSearchlights());
  group.add(beams);
  const rain = buildRain();
  group.add(rain);

  return {
    group,
    update(time: number) {
      beams.children.forEach((b, i) => {
        b.rotation.set(
          0.42 + Math.sin(time * (0.16 + i * 0.03) + i * 1.7) * 0.34,
          time * (i % 2 ? 0.11 : -0.09) + i * 1.3,
          0,
          'YXZ',
        );
      });
    },
  };
}

// ---------------------------------------------------------------- ground

function buildGround(map: ArenaMap, asphalt: PbrSet): THREE.Mesh {
  const { halfW: W, halfD: D } = map;
  const shape = new THREE.Shape([
    new THREE.Vector2(-W - 3, -D - 3), new THREE.Vector2(W + 3, -D - 3),
    new THREE.Vector2(W + 3, D + 3), new THREE.Vector2(-W - 3, D + 3),
  ]);
  for (const c of map.canals) {
    const [x0, x1, y0, y1] = [c.x - c.w / 2, c.x + c.w / 2, -c.z - c.d / 2, -c.z + c.d / 2];
    shape.holes.push(new THREE.Path([
      new THREE.Vector2(x0, y0), new THREE.Vector2(x0, y1), new THREE.Vector2(x1, y1), new THREE.Vector2(x1, y0),
    ]));
  }
  const geo = new THREE.ShapeGeometry(shape);
  const p = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + W) / map.width, (p.getY(i) + D) / map.depth);
  geo.rotateX(-Math.PI / 2);

  const mat = new THREE.MeshStandardMaterial({
    map: groundMacro(map), emissiveMap: groundSpill(map), emissive: 0xffffff, emissiveIntensity: 0.23,
    roughness: 0.8, metalness: 0, envMapIntensity: 0.66,
  });
  // The macro map lays out lanes and paint across the arena; the slab set tiles beneath it in world space.
  const extra = {
    uDetail: { value: groundDetail() },
    uSlab: { value: asphalt.map }, uSlabN: { value: asphalt.normalMap }, uSlabR: { value: asphalt.roughnessMap },
  };
  mat.userData.detail = extra.uDetail.value;
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, extra, {
      uTime: shared.uTime, uMirror: shared.uMirror, uMirrorMat: shared.uMirrorMat, uMirrorOn: shared.uMirrorOn,
    });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed,1.0)).xyz;');
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D uDetail, uSlab, uSlabN, uSlabR, uMirror; uniform mat4 uMirrorMat;
        uniform float uTime, uMirrorOn; varying vec3 vWPos;
        float h21(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        /** Expanding rain rings; returns a tangent-plane slope. */
        vec2 ripples(vec2 p){
          vec2 sum = vec2(0.0);
          for (int k = 0; k < 2; k++) {
            vec2 q = p * (1.1 + float(k) * 0.55) + float(k) * 7.3;
            vec2 id = floor(q); vec2 f = fract(q) - 0.5;
            float h = h21(id + float(k) * 3.1);
            float t = fract(uTime * 0.9 + h * 9.0);
            vec2 o = f - (vec2(h, fract(h * 17.0)) - 0.5) * 0.45;
            float r = length(o); float R = t * 0.42;
            sum += normalize(o + 1e-4) * (1.0 - smoothstep(0.0, 0.08, abs(r - R))) * (1.0 - t);
          }
          return sum;
        }`)
      .replace('#include <map_fragment>', `#include <map_fragment>
        vec3 dFine = texture2D(uDetail, vWPos.xz * 0.11).rgb;
        vec3 dWide = texture2D(uDetail, vWPos.xz * 0.021).rgb;
        vec2 slabUv = vec2(vWPos.x, -vWPos.z) / 14.0;
        vec4 relief = texture2D(uSlabN, slabUv);
        // Rain settles where the road is low: joints and cracks fill before the slabs do.
        float wet = smoothstep(0.31, 0.665, dWide.b + (dFine.g - 0.5) * 0.23 + max(0.5 - relief.a, 0.0) * 0.22);
        // A second, wider read of the same slabs breaks up the repeat.
        float worn = 0.55 + 0.7 * texture2D(uSlab, slabUv.yx * 0.23).g;
        diffuseColor.rgb *= texture2D(uSlab, slabUv).rgb * worn * mix(1.26, 0.58, wet);`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        float slabR = texture2D(uSlabR, slabUv).g;
        roughnessFactor = mix(slabR * 0.68, 0.19 + max(slabR - 0.78, 0.0) * 0.55, wet);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        vec2 slope = ripples(vWPos.xz) * wet * 0.105 * (1.0 - smoothstep(15.0, 52.0, vViewPosition.z));
        vec2 crack = relief.xy * 2.0 - 1.0;
        slope += vec2(crack.x, -crack.y) * mix(0.58, 0.085, wet);
        normal = normalize(normal + (viewMatrix * vec4(slope.x, 0.0, slope.y, 0.0)).xyz);`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance *= mix(0.35 + dFine.r * 0.3, 1.1 + 2.0 * (abs(slope.x) + abs(slope.y)), wet);`)
      .replace('#include <opaque_fragment>', `
        if (uMirrorOn > 0.5) {
          vec4 m = uMirrorMat * vec4(vWPos, 1.0);
          float grazing = 1.0 - clamp(dot(normalize(vNormal), normalize(vViewPosition)), 0.0, 1.0);
          float fresnel = grazing * grazing * grazing;
          // Rain stretches highlights along the reflection, with a sharp centre in deep water.
          vec2 at = m.xy / m.w + slope * vec2(0.028, 0.095);
          at.y += (dFine.r - 0.56) * mix(0.12, 0.026, wet);
          float lod = mix(2.8, 0.32, wet);
          // Vary the tap spacing with road grain so bright strips do not echo in parallel.
          float spread = mix(0.027, 0.011, wet) * (1.0 - 0.5 * grazing);
          vec2 dy = vec2(0.0, spread * (0.4 + dFine.g));
          vec3 core = textureLod(uMirror, at, lod).rgb;
          vec3 trail = (textureLod(uMirror, at + dy, lod + 1.25).rgb
                      + textureLod(uMirror, at - dy, lod + 1.25).rgb) * 0.34
                     + (textureLod(uMirror, at + dy * 2.25, lod + 2.1).rgb
                      + textureLod(uMirror, at - dy * 2.25, lod + 2.1).rgb) * 0.16;
          vec3 img = mix(trail, core, 0.22 + 0.38 * wet);
          float sheen = mix(0.29, 1.0, wet) * (0.33 + 0.56 * fresnel);
          outgoingLight = outgoingLight * (1.0 - 0.42 * sheen) + min(img, vec3(4.0)) * sheen;
        }
        outgoingLight *= sampledDiffuseColor.a;
        #include <opaque_fragment>`)
      .replace('#include <fog_fragment>', `#include <fog_fragment>
        // Deepen only the nearby road shadows. A bright channel protects saturated neon.
        float nearRoad = 1.0 - smoothstep(20.0, 48.0, vViewPosition.z);
        float peak = max(gl_FragColor.r, max(gl_FragColor.g, gl_FragColor.b));
        gl_FragColor.rgb *= 1.0 - 0.24 * nearRoad * (1.0 - smoothstep(0.035, 0.16, peak));`);
  };
  mat.customProgramCacheKey = () => 'ground';
  return new THREE.Mesh(geo, mat);
}

/** Emissive lane guides plus chevrons, generated straight from the unit waypoints. */
function laneGeometry(map: ArenaMap): THREE.BufferGeometry {
  const pos: number[] = [];
  const col: number[] = [];
  const run: number[] = [];
  const quad = (a: number[], b: number[], c: number[], d: number[], tint: THREE.Color, t0: number, t1: number, y: number) => {
    // Chevron halves come in with either winding; the material is double-sided.
    for (const [v, t] of [[a, t0], [b, t1], [c, t1], [a, t0], [c, t1], [d, t0]] as const) {
      pos.push(v[0], y, v[1]);
      col.push(tint.r, tint.g, tint.b);
      run.push(t);
    }
  };
  const HALF = 7;
  const blocked = (x: number, z: number) =>
    map.canals.some((c) => Math.abs(z - c.z) < c.d / 2 + 1.6 && Math.abs(x - c.x) < c.w / 2 + 6) ||
    Math.hypot(x, Math.abs(z) - 65) < 10.5 || Math.hypot(x, z) < 16 || (Math.abs(x) > 1 && Math.abs(x) < 15.5 && Math.abs(z) > 47);

  const roads = Object.values(map.lanes).map((lane) => lane.slice(1, -1)); // the first and last legs run into the HQ pads
  /** Edge lines stop where they would cut across another road, so junctions stay open. */
  const crossing = (own: Vec2[], x: number, z: number) => roads.some((road) => road !== own && road.some((b, i) => {
    if (!i) return false;
    const a = road[i - 1];
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const t = THREE.MathUtils.clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz), 0, 1);
    return Math.hypot(x - a.x - dx * t, z - a.z - dz * t) < HALF - 0.4;
  }));

  for (const pts of roads) {
    const dir = pts.slice(1).map((p, i) => norm(p.x - pts[i].x, p.z - pts[i].z));
    for (const side of [-1, 1]) {
      const off = pts.map((p, i) => {
        const d0 = dir[Math.max(0, i - 1)];
        const d1 = dir[Math.min(dir.length - 1, i)];
        const nx = -(d0.z + d1.z), nz = d0.x + d1.x;
        const l = Math.hypot(nx, nz) || 1;
        const cos = Math.max(0.5, (nx * -d1.z + nz * d1.x) / l);
        return { x: p.x + (nx / l) * (HALF / cos) * side, z: p.z + (nz / l) * (HALF / cos) * side };
      });
      let dist = 0;
      for (let i = 1; i < off.length; i++) {
        const a = off[i - 1], b = off[i];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        const d = norm(b.x - a.x, b.z - a.z);
        const w = 0.09;
        for (let s = 0; s < len; s += 2) {
          const e = Math.min(len, s + 2);
          const x0 = a.x + d.x * s, z0 = a.z + d.z * s, x1 = a.x + d.x * e, z1 = a.z + d.z * e;
          if (blocked((x0 + x1) / 2, (z0 + z1) / 2) || crossing(pts, (x0 + x1) / 2, (z0 + z1) / 2)) continue;
          quad(
            [x0 - d.z * w, z0 + d.x * w], [x1 - d.z * w, z1 + d.x * w],
            [x1 + d.z * w, z1 - d.x * w], [x0 + d.z * w, z0 - d.x * w],
            territory((z0 + z1) / 2), dist + s, dist + e, 0.09,
          );
        }
        dist += len;
      }
    }
    // Chevrons point out from each half toward midfield.
    let dist = 0;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const d = norm(b.x - a.x, b.z - a.z);
      for (let s = 4; s < len; s += 7) {
        const x = a.x + d.x * s, z = a.z + d.z * s;
        if (blocked(x, z) || [-24, 24].some((oz) => Math.hypot(Math.abs(x) - 46, z - oz) < 9) || Math.hypot(x, Math.abs(z) - 27) < 7) continue;
        const f = z > 0 ? 1 : -1;
        const [fx, fz] = [d.x * f, d.z * f];
        const tint = territory(z).multiplyScalar(0.36);
        for (const side of [-1, 1]) {
          const at = (u: number, v: number) => [x + fx * u - fz * v * side, z + fz * u + fx * v * side];
          quad(at(0.9, 0), at(-0.5, 1.7), at(-1.2, 1.7), at(0.2, 0), tint, dist + s, dist + s, 0.085);
        }
      }
      dist += len;
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setAttribute('aRun', new THREE.Float32BufferAttribute(run, 1));
  return g;
}

const norm = (x: number, z: number): Vec2 => {
  const l = Math.hypot(x, z) || 1;
  return { x: x / l, z: z / l };
};

function laneMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uFog: { value: FOG_DENSITY } },
    vertexShader: /* glsl */ `
      attribute float aRun; attribute vec3 color; varying float vRun; varying vec3 vCol; varying float vDist;
      void main(){ vRun = aRun; vCol = color; vec4 mv = modelViewMatrix * vec4(position,1.0); vDist = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `
      uniform float uTime, uFog; varying float vRun; varying vec3 vCol; varying float vDist;
      void main(){
        float pulse = pow(0.5 + 0.5 * sin(vRun * 0.22 - uTime * 3.0), 6.0);
        float k = exp(-uFog * uFog * vDist * vDist);
        gl_FragColor = vec4(vCol * (0.2 + pulse * 0.8) * k, 1.0);
      }`,
    side: THREE.DoubleSide, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false,
  });
}

// ---------------------------------------------------------------- canals and bridges

const WATER_Y = -1.05;

function buildCanals(map: ArenaMap, k: Kit) {
  for (const c of map.canals) {
    k.box(c.w, 0.2, c.d, c.x, -2.2, c.z, { c: 0x1a2a30 });
    for (const s of [-1, 1]) {
      const z = c.z + (s * c.d) / 2;
      k.box(c.w, 2.4, 0.5, c.x, -1.12, z + s * 0.2, { c: 0x6d7a80 });
      k.box(c.w, 0.26, 0.7, c.x, 0.05, z + s * 0.3, { c: 0x8793a0 });
      k.box(c.w, 0.1, 0.12, c.x, -0.3, z - s * 0.08, { c: TEAL, glow: 1.5 });
      for (let x = c.x - c.w / 2 + 3; x < c.x + c.w / 2; x += 5) {
        k.box(0.7, 2.1, 0.5, x, -1.1, z - s * 0.2, { c: 0x56636a, tz: 0.4, sz: s * 0.15 });
      }
    }
    for (const s of [-1, 1]) k.box(0.5, 2.4, c.d, c.x + (s * c.w) / 2, -1.12, c.z, { c: 0x57646a });
  }
}

function waterGeometry(map: ArenaMap): THREE.BufferGeometry {
  const k = new Kit(1);
  for (const c of map.canals) k.box(c.w, 0.02, c.d, c.x, WATER_Y, c.z);
  return k.build();
}

function waterMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uFog: { value: FOG_DENSITY }, uFogCol: { value: FOG_COLOR } },
    vertexShader: /* glsl */ `
      varying vec3 vW; varying float vDist; varying vec2 vEdge;
      void main(){ vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; vec4 mv = viewMatrix * w; vDist = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `
      uniform float uTime, uFog; uniform vec3 uFogCol; varying vec3 vW; varying float vDist;
      float cell(vec2 p){
        float d = 1.0;
        vec2 i = floor(p), f = fract(p);
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
          vec2 g = vec2(float(x), float(y));
          vec2 h = fract(sin(vec2(dot(i + g, vec2(127.1, 311.7)), dot(i + g, vec2(269.5, 183.3)))) * 43758.5);
          h = 0.5 + 0.42 * sin(uTime * 1.3 + 6.2831 * h);
          d = min(d, length(g + h - f));
        }
        return d;
      }
      void main(){
        // Flow runs outward along each channel.
        vec2 p = vec2(vW.x - uTime * 1.6, vW.z);
        float a = cell(p * vec2(0.36, 1.8)); float b = cell(p * vec2(0.74, 4.1) + 3.7);
        float caustic = pow(a, 3.0) * 1.5 + pow(b, 4.0) * 0.8;
        float band = pow(0.5 + 0.5 * sin(vW.z * 2.2 + sin(vW.x * 0.5 - uTime) * 1.4), 8.0) * 0.2;
        float edge = smoothstep(3.2, 5.0, abs(vW.z));
        vec3 col = mix(vec3(0.006, 0.038, 0.058), vec3(0.032, 0.24, 0.27), clamp(caustic + band, 0.0, 1.4));
        col += vec3(0.03, 0.48, 0.44) * edge * (0.25 + 0.4 * b);
        gl_FragColor = vec4(mix(uFogCol, col, exp(-uFog * uFog * vDist * vDist)), 1.0);
      }`,
  });
}

function buildBridges(map: ArenaMap, k: Kit) {
  for (const b of map.bridges) {
    k.box(b.w, 0.5, b.d, b.x, -0.2, b.z, { c: 0x5d6470 });
    for (let i = 0; i < b.d / 2; i++)
      k.box(b.w - 1.2, 0.05, 1.7, b.x, 0.055, b.z - b.d / 2 + 1 + i * 2, { c: i % 2 ? 0x474e5a : 0x525a67 });
    for (const s of [-1, 1]) {
      const x = b.x + s * (b.w / 2 - 0.3);
      k.box(0.55, 0.9, b.d, x, 0.45, b.z, { c: 0x7b838f, tx: 0.65 });
      k.box(0.14, 0.1, b.d - 0.6, x, 0.94, b.z, { c: AMBER, glow: 0.7 });
      for (const e of [-1, 1]) {
        k.box(1, 1.7, 1, x, 0.85, b.z + (e * b.d) / 2, { c: 0x6a7280, tx: 0.7, tz: 0.7 });
        k.box(0.34, 0.24, 0.34, x, 1.82, b.z + (e * b.d) / 2, { c: AMBER, glow: 2 });
      }
      // Hazard teeth along the deck edge
      for (let z = -b.d / 2 + 1; z < b.d / 2; z += 1.5)
        k.box(0.5, 0.04, 0.7, x - s * 0.75, 0.09, b.z + z, { c: 0x8a6420 });
    }
    // Truss legs visible inside the channel
    for (const s of [-1, 1]) k.box(0.5, 2, b.d - 2, b.x + s * (b.w / 2 - 0.4), -1.2, b.z, { c: 0x394049 });
  }
}

/** The trusses land on the roofs, leaving all three lanes clear. Merged into the see-through kit. */
function buildGantry(k: Kit) {
  const steel = { c: 0x485262, bevel: 0 };
  for (const z of [-34, 34]) {
    for (const x of [-22, 22]) k.box(0.8, 2.5, 1.1, x, 15.25, z, steel);
    for (const y of [16.4, 18.2]) k.box(45, 0.24, 0.84, 0, y, z, steel);
    for (let i = 0; i < 22; i++)
      k.box(2.7, 0.16, 0.29, -21 + i * 2, 17.3, z, { ...steel, rz: (i % 2 ? -1 : 1) * 0.733 });
    for (const x of [-17, -9, 9, 17]) {
      k.box(2.7, 0.25, 0.96, x, 16.19, z, steel);
      k.box(2.5, 0.09, 0.65, x, 16.05, z, { c: 0xffe5c2, glow: 2.6, bevel: 0 });
    }
  }
}

function buildLamps(map: ArenaMap, k: Kit) {
  const lamps: number[] = [];
  const near = (x: number, z: number) =>
    map.blocks.some((b) => Math.abs(x - b.x) < b.w / 2 + 1.5 && Math.abs(z - b.z) < b.d / 2 + 1.5) ||
    Math.abs(z) < 8 || Math.abs(Math.abs(z) - 22) < 6 || Math.abs(z) > 52;
  for (const x of [-46, 0, 46])
    for (let z = -44; z <= 44; z += 8)
      for (const s of [-1, 1]) {
        const px = x + s * 8.4;
        if (near(px, z) || (Math.round((z + 44) / 8) + (s > 0 ? 1 : 0)) % 2) continue;
        const hue = territory(z).getHex();
        k.box(0.5, 0.5, 0.5, px, 0.25, z, { c: 0x3a4250, tx: 0.7, tz: 0.7 });
        k.box(0.16, 5.4, 0.16, px, 2.9, z, { c: 0x4c5564 });
        k.box(1.7, 0.14, 0.22, px - s * 0.75, 5.55, z, { c: 0x4c5564 });
        const lamp = new THREE.Color(hue).lerp(new THREE.Color(0xffefd9), 0.36);
        k.box(1, 0.1, 0.3, px - s, 5.44, z, { c: lamp.getHex(), glow: 3.8 });
        lamps.push(px - s, 5.44, z);
      }
  // One camera-facing veil per luminaire, tapered down to the pavement.
  const plane = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setIndex(plane.index);
  geo.setAttribute('position', plane.attributes.position);
  geo.setAttribute('anchor', new THREE.InstancedBufferAttribute(new Float32Array(lamps), 3));
  geo.instanceCount = lamps.length / 3;
  const veil = new THREE.Mesh(geo, new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: `
      attribute vec3 anchor; varying vec2 v; varying float depth;
      void main(){
        v = vec2(position.x * 7.0, position.y * 8.0 - 1.5);
        vec4 mv = viewMatrix * vec4(anchor, 1.0);
        depth = -mv.z;
        mv.xy += v;
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `
      varying vec2 v; varying float depth;
      void main(){
        float halo = exp(-dot(v,v) * 0.88) * 0.095;
        float t = clamp(-v.y / 5.4, 0.0, 1.0);
        float cone = exp(-v.x * v.x / (0.18 + 2.5 * t)) * smoothstep(0.0, 0.1, t) * (1.0 - t);
        float haze = smoothstep(23.0, 41.0, depth) * (1.0 - smoothstep(60.0, 130.0, depth));
        gl_FragColor = vec4(vec3(0.87, 0.9, 1.0) * (halo + cone * 0.062) * haze, 1.0);
      }`,
  }));
  veil.frustumCulled = false;
  return veil;
}

// ---------------------------------------------------------------- blocks

interface SignQuad {
  x: number; y: number; z: number; w: number; h: number; ry: number; sign: number; gain: number;
}

function buildBlock(b: MapBlock, i: number, k: Kit, f: Kit, signs: SignQuad[], n: number) {
  const { x, z, w, d, h } = b;
  const r = rng(900 + i * 31);
  const neon = NEONS[i % NEONS.length];
  const trimRing = (y: number, tw: number, td: number, c: number, glow: number, t = 0.14) => {
    for (const s of [-1, 1]) {
      k.box(tw + t * 2, t, t, x, y, z + s * (td / 2 + t / 2), { c, glow });
      k.box(t, t, td, x + s * (tw / 2 + t / 2), y, z, { c, glow });
    }
  };
  switch (b.style) {
    case 'wall': {
      const alongX = w > d;
      const len = alongX ? w : d;
      const inward = alongX ? -Math.sign(z) : -Math.sign(x);
      f.box(w, h, d, x, h / 2 - 0.1, z, { c: 0xb4c0d6 });
      k.box(w + 0.4, 0.8, d + 0.4, x, h, z, { c: 0x79859a });
      for (let t = -len / 2 + 6; t < len / 2; t += 10) {
        const [px, pz] = alongX ? [x + t, z + inward * 1.7] : [x + inward * 1.7, z + t];
        const c = alongX ? (z > 0 ? CYAN : RED) : territory(pz).getHex();
        k.box(alongX ? 1.6 : 1.1, h + 1.2, alongX ? 1.1 : 1.6, px, h / 2, pz, { c: 0x465063, tx: 0.8, tz: 0.8 });
        k.box(alongX ? 0.3 : 0.2, 4.6, alongX ? 0.2 : 0.3, px + (alongX ? 0 : inward * 0.52), 4.2, pz + (alongX ? inward * 0.52 : 0), { c, glow: 1.6 });
      }
      break;
    }
    case 'bastion_wall': {
      const c = b.accent === 'red' ? RED : CYAN;
      const paint = b.accent === 'red' ? 0x7a2230 : 0x27508f;
      const front = b.accent === 'red' ? 1 : -1;
      k.box(w, 1.6, d, x, 0.8, z, { c: 0x6e7888 });
      k.box(w, h - 1.6, d, x, 1.6 + (h - 1.6) / 2, z, { c: paint, tx: 0.84, tz: 0.76 });
      k.box(w * 0.88, 0.6, d * 0.82, x, h + 0.1, z, { c: 0x8b95a6 });
      for (const s of [-1, 1]) {
        k.box(1.5, h + 1.2, 1.5, x + s * (w / 2 - 0.7), (h + 1.2) / 2, z + front * (d / 2 - 0.7), { c: 0x505a6b, tx: 0.7, tz: 0.7 });
        k.box(0.5, 0.35, 0.5, x + s * (w / 2 - 0.7), h + 1.35, z + front * (d / 2 - 0.7), { c, glow: 4 });
      }
      trimRing(1.66, w, d, c, 2.6);
      k.box(w * 0.5, 0.7, 0.16, x, 4.3, z + front * (d / 2 - 0.36), { c, glow: 2.4, rx: front * -0.18 });
      k.box(w * 0.44, 1.1, d * 0.42, x, h + 0.9, z, { c: 0x424b5a, tx: 0.8, tz: 0.8 });
      k.cyl(0.9, 0.7, 0.8, 8, x, h + 1.8, z, { c: 0x687284 });
      k.box(0.12, 3, 0.12, x + 2.6, h + 1.8, z, { c: 0x8b95a6 });
      k.box(0.3, 0.3, 0.3, x + 2.6, h + 3.4, z, { c, glow: 5 });
      break;
    }
    case 'pillar': {
      k.box(w, 1.4, d, x, 0.7, z, { c: 0x7c8494 });
      k.box(w * 0.78, h - 2.6, d * 0.78, x, 1.4 + (h - 2.6) / 2, z, { c: 0x616a7a, tx: 0.86, tz: 0.86 });
      k.box(w * 0.7, 1.4, d * 0.7, x, h - 0.5, z, { c: 0x7c8494, tx: 1.55, tz: 1.55 });
      k.box(w * 1.05, 0.5, d * 1.05, x, h + 0.4, z, { c: 0x59616f });
      for (let n = 0; n < 3; n++) // Sheared-off highway rebar and girder stubs
        k.box(0.22, 1.2 + r() * 1.6, 0.22, x + (r() - 0.5) * 3, h + 1, z + (r() - 0.5) * 3, { c: 0x8a5a3a, rx: (r() - 0.5) * 0.9, rz: (r() - 0.5) * 0.9 });
      // Worn warning paint round the foot; no lights, so the mechs stay the brightest thing here.
      for (const s of [-1, 1])
        for (let n = -1; n <= 1; n++) {
          k.box(0.62, 0.5, 0.05, x + n * 1.25, 0.45, z + s * (d / 2 + 0.02), { c: 0x6e5220 });
          k.box(0.05, 0.5, 0.62, x + s * (w / 2 + 0.02), 0.45, z + n * 1.25, { c: 0x6e5220 });
        }
      break;
    }
    case 'overpass': {
      k.box(w, h * 0.55, d, x, h * 0.275, z, { c: 0x6a7282, tz: 0.8 });
      k.box(w * 0.98, h * 0.45, d * 0.8, x, h * 0.775, z, { c: 0x566070, tx: 0.94, tz: 0.82 });
      k.box(w * 0.5, 0.5, d * 0.4, x - w * 0.12, h + 0.2, z, { c: 0x3e4654 });
      for (const s of [-1, 1]) {
        for (let n = -3; n <= 3; n++)
          k.box(0.6, 0.9, 0.06, x + n * 1.25, 1.1, z + s * (d / 2 - 0.14), { c: n % 2 ? 0x1c1e22 : 0x8a6a24, rz: 0.35 });
        k.box(w * 0.8, 0.12, 0.12, x, h * 0.57, z + s * d * 0.41, { c: AMBER, glow: 0.8 });
        k.box(0.4, 0.4, 0.4, x + s * w * 0.42, h + 0.15, z, { c: AMBER, glow: 2 });
      }
      break;
    }
    case 'building': {
      f.uvOffset = [Math.floor(r() * 16) / 16, Math.floor(r() * 12) / 12];
      const tint = [0xb8c4dc, 0xd4c2c8, 0xc2d0cc, 0xcfc4b4][i % 4];
      const h1 = h * 0.58;
      const [w2, d2] = [w * 0.76, d * 0.74];
      const [ox, oz] = [(r() - 0.5) * w * 0.16, (r() - 0.5) * d * 0.16];
      k.box(w + 0.3, 1.1, d + 0.3, x, 0.55, z, { c: 0x4a5364 });
      f.box(w, h1 - 1.1, d, x, 1.1 + (h1 - 1.1) / 2, z, { c: tint });
      k.box(w + 0.5, 0.55, d + 0.5, x, h1 + 0.1, z, { c: 0x717c90 });
      k.box(w - 0.6, 0.12, d - 0.6, x, h1 + 0.42, z, { c: 0x39414f });
      trimRing(h1 - 0.3, w, d, neon, 2.6);
      f.box(w2, h - h1 - 0.4, d2, x + ox, h1 + (h - h1) / 2, z + oz, { c: tint });
      k.box(w2 + 0.4, 0.5, d2 + 0.4, x + ox, h - 0.1, z + oz, { c: 0x717c90 });
      k.box(w2 - 0.5, 0.12, d2 - 0.5, x + ox, h + 0.18, z + oz, { c: 0x323a48 });
      // Corner columns
      for (const sx of [-1, 1]) for (const sz of [-1, 1])
        k.box(0.8, h1, 0.8, x + sx * (w / 2 - 0.1), h1 / 2, z + sz * (d / 2 - 0.1), { c: 0x586275 });
      // Rooftop plant: fans, ducts, tank, helipad ring, mast
      const top = h + 0.2;
      k.ring(2.1, 2.5, 0.1, 16, x + ox, top + 0.08, z + oz + d2 * 0.16, { c: neon, glow: 1.6 });
      k.cyl(2.1, 2.1, 0.08, 16, x + ox, top + 0.05, z + oz + d2 * 0.16, { c: 0x1c222d });
      k.box(2.6, 1.1, 1.7, x + ox - w2 * 0.2, top + 0.55, z + oz - d2 * 0.3, { c: 0x6a7588 });
      k.cyl(0.6, 0.6, 0.2, 10, x + ox - w2 * 0.27, top + 1.2, z + oz - d2 * 0.3, { c: 0x20262f });
      k.cyl(0.6, 0.6, 0.2, 10, x + ox - w2 * 0.13, top + 1.2, z + oz - d2 * 0.3, { c: 0x20262f });
      k.cyl(0.85, 0.85, 1.9, 10, x + ox + w2 * 0.27, top + 0.95, z + oz - d2 * 0.32, { c: 0x7c5c46 });
      k.cyl(0.95, 0.2, 0.5, 10, x + ox + w2 * 0.27, top + 2.1, z + oz - d2 * 0.32, { c: 0x5c4434 });
      k.box(0.14, 6, 0.14, x + ox + w2 * 0.06, top + 3, z + oz - d2 * 0.36, { c: 0x8f9ab0 });
      k.box(1.1, 0.08, 0.08, x + ox + w2 * 0.06, top + 4.2, z + oz - d2 * 0.36, { c: 0x8f9ab0 });
      k.box(0.34, 0.34, 0.34, x + ox + w2 * 0.06, top + 6.1, z + oz - d2 * 0.36, { c: 0xff3030, glow: 6 });
      // Setback terrace clutter on the exposed lower roof
      for (let n = 0; n < 7; n++) {
        const side = n % 4;
        const [px, pz] = side < 2
          ? [x + (side ? 1 : -1) * (w / 2 - 0.9), z + (r() - 0.5) * (d - 3)]
          : [x + (r() - 0.5) * (w - 3), z + (side === 2 ? 1 : -1) * (d / 2 - 1)];
        k.box(0.8 + r() * 0.7, 0.5 + r() * 0.7, 0.8 + r() * 0.6, px, h1 + 0.8, pz, { c: 0x5c667a });
      }
      // Neon on both player-facing sides, and the lane-facing side.
      // Offset the billboard and lightbox pairs so neighbours carry different messages.
      const first = (n >> 1) * 4 + (n & 1) + (n >> 2);
      const sw = Math.min(w * 0.82, 9);
      for (const s of [-1, 1])
        signs.push({ x, y: h1 - 2.4, z: z + s * (d / 2 + 0.22), w: sw, h: sw / 2, ry: s > 0 ? 0 : Math.PI, sign: (first + (s > 0 ? 3 : 0)) % SIGNS, gain: 0.72 });
      // Narrow lightboxes run up the outer column, leaving the billboard clear.
      const bx = x + Math.sign(x) * (w / 2 - 0.45);
      for (const side of [-1, 1]) {
        const bz = z + side * (d / 2 + 0.46);
        k.box(1.32, h - 2, 0.42, bx, h * 0.5, bz, { c: 0x384152 });
        signs.push({ x: bx, y: h * 0.5, z: bz + side * 0.22, w: 1.26, h: h - 2.15,
          ry: side > 0 ? 0 : Math.PI, sign: SIGNS + (first + (side > 0 ? 3 : 0)) % SIGNS, gain: 1.63 });
      }
      const laneSide = -Math.sign(x);
      signs.push({ x: x + laneSide * (w / 2 + 0.22), y: h1 - 2.2, z, w: sw, h: sw / 2, ry: (laneSide * Math.PI) / 2, sign: (first + 6) % SIGNS, gain: 0.72 });
      break;
    }
  }
}

// ---------------------------------------------------------------- skyline

function buildSkyline(f: Kit, k: Kit, signs: SignQuad[]) {
  const r = rng(1998);
  for (let ring = 0; ring < 3; ring++) {
    const n = [40, 44, 40][ring];
    for (let i = 0; i < n; i++) {
      const a = ((i + r() * 0.6) / n) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      // Hug a rounded square so towers line the seawall evenly.
      const sq = 1 / Math.max(Math.abs(c), Math.abs(s));
      const R = ([104, 134, 176][ring] + r() * 12) * Math.min(sq, 1.25);
      const w = 10 + r() * 14, d = 10 + r() * 14;
      const h = [16, 34, 56][ring] + r() * r() * [26, 48, 90][ring];
      const [x, z] = [c * R, s * R];
      f.uvOffset = [Math.floor(r() * 16) / 16, Math.floor(r() * 12) / 12];
      const tint = r() > 0.5 ? 0x8a97b4 : 0x9a8aa4;
      f.box(w, h * 0.7, d, x, h * 0.35 - 3, z, { c: tint });
      f.box(w * 0.7, h * 0.3, d * 0.7, x, h * 0.85 - 3, z, { c: tint });
      const neon = NEONS[Math.floor(r() * NEONS.length)];
      if (r() > 0.45) k.box(w * 0.74, 0.5, d * 0.74, x, h - 2.8, z, { c: neon, glow: 1.1 });
      if (r() > 0.5) {
        k.box(0.4, h * 0.25, 0.4, x, h * 1.12 - 3, z, { c: 0x4a5264 });
        k.box(1, 1, 1, x, h * 1.25 - 3, z, { c: 0xff3030, glow: 7 });
      }
      // Occasional illuminated pilasters outline the second row through the rain.
      if (ring === 1 && i % 3 === 0) {
        for (const offset of [0, 0.85, 1.7])
          k.box(0.3, h * 0.6, 0.3, x - Math.sign(c) * (w / 2 - 0.3 - offset), h * 0.37 - 3,
            z - Math.sign(s) * (d / 2 + 0.16), { c: neon, glow: 2.4 });
      }
      if (ring === 0 && h > 20) {
        const alongX = Math.abs(s) > Math.abs(c);
        const side = -Math.sign(alongX ? s : c);
        const bx = x + (alongX ? w * 0.34 : side * (w * 0.5 + 0.16));
        const bz = z + (alongX ? side * (d * 0.5 + 0.16) : d * 0.34);
        signs.push({ x: bx, y: h * 0.37, z: bz, w: 2.1, h: h * 0.56,
          ry: alongX ? (side > 0 ? 0 : Math.PI) : side * Math.PI / 2, sign: SIGNS + i % SIGNS, gain: 2.2 });
      }
      if (ring < 2 && r() > 0.66) {
        const horizontal = Math.abs(c) > Math.abs(s);
        const ry = horizontal ? (c > 0 ? -Math.PI / 2 : Math.PI / 2) : s > 0 ? Math.PI : 0;
        const sw = 11 + r() * 9;
        signs.push({
          x: x - (horizontal ? Math.sign(c) * (w / 2 + 0.4) : 0), y: Math.max(13, h * 0.52),
          z: z - (horizontal ? 0 : Math.sign(s) * (d / 2 + 0.4)),
          w: sw, h: sw / 2, ry, sign: (signs.length * 3) % SIGNS, gain: 0.62,
        });
      }
    }
  }
}

function signGeometry(signs: SignQuad[]): THREE.BufferGeometry {
  const pos: number[] = [], uv: number[] = [], gain: number[] = [];
  const v = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  for (const s of signs) {
    const [u0, v0, u1, v1] = signUv(s.sign);
    for (const [cx, cy] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]]) {
      v.set((cx - 0.5) * s.w, (cy - 0.5) * s.h, 0).applyAxisAngle(up, s.ry);
      pos.push(s.x + v.x, s.y + v.y, s.z + v.z);
      uv.push(cx ? u1 : u0, cy ? v1 : v0);
      gain.push(s.gain, s.x * 0.37 + s.z * 0.71);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setAttribute('aGain', new THREE.Float32BufferAttribute(gain, 2));
  return g;
}

function signMaterial(map: THREE.Texture) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: shared.uTime, uFocus: shared.uFocus, uHole: shared.uHole,
      uMap: { value: map }, uFog: { value: FOG_DENSITY }, uFogCol: { value: FOG_COLOR },
    },
    vertexShader: /* glsl */ `
      attribute vec2 aGain; varying vec2 vUv; varying vec2 vG; varying float vDist; varying vec3 vW;
      void main(){ vUv = uv; vG = aGain; vW = position; vec4 mv = modelViewMatrix * vec4(position,1.0); vDist = -mv.z; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap; uniform float uTime, uFog, uHole; uniform vec3 uFogCol, uFocus;
      varying vec2 vUv; varying vec2 vG; varying float vDist; varying vec3 vW;
      void main(){
        vec3 d = uFocus - cameraPosition; float L = length(d); d /= L;
        vec3 ap = vW - cameraPosition; float s = dot(ap, d);
        if (uHole > 0.0 && s < L - 2.5 && length(ap - d * s) < uHole * 0.8 * (0.45 + 0.55 * s / L)) discard;
        float n = fract(sin(floor(uTime * 9.0) + vG.y) * 4375.5);
        float flick = (sin(uTime * 0.7 + vG.y) > 0.93 && n > 0.45) ? 0.35 : 1.0;
        vec3 c = texture2D(uMap, vUv).rgb * vG.x * flick;
        gl_FragColor = vec4(mix(uFogCol, c, exp(-uFog * uFog * vDist * vDist * 0.55)), 1.0);
      }`,
  });
}

function skyMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uFogCol: { value: FOG_COLOR } },
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: /* glsl */ `varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform vec3 uFogCol; varying vec3 vD;
      float h(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
      float ns(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
        return mix(mix(h(i), h(i+vec2(1,0)), f.x), mix(h(i+vec2(0,1)), h(i+vec2(1,1)), f.x), f.y); }
      void main(){
        vec3 d = normalize(vD);
        float e = max(d.y, 0.0);
        vec2 p = d.xz / (e + 0.16);
        float cloud = ns(p * 1.6 + uTime * 0.02) * 0.6 + ns(p * 4.1 - uTime * 0.03) * 0.4;
        vec3 city = mix(vec3(0.155, 0.07, 0.055), vec3(0.028, 0.10, 0.16), smoothstep(-0.7, 0.7, d.z));
        vec3 col = mix(uFogCol + city * 0.52, vec3(0.013, 0.018, 0.042), smoothstep(0.04, 0.68, e));
        col += city * smoothstep(0.42, 0.85, cloud) * exp(-e * 2.8) * 0.55;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

function buildSearchlights(): THREE.Group {
  const g = new THREE.Group();
  const geo = new THREE.CylinderGeometry(13, 0.8, 170, 40, 8, true).translate(0, 85, 0);
  const spots: [number, number, number][] = [
    [-94, 88, 0x4aa8ff], [94, 88, 0x4aa8ff], [-94, -88, 0xff5a50], [94, -88, 0xff5a50], [0, -118, 0xffc070], [0, 118, 0x9ad4ff],
  ];
  for (const [x, z, c] of spots) {
    const m = new THREE.Mesh(geo, glowShader({
      uniforms: { uC: { value: new THREE.Color(c) } },
      fragmentPars: 'uniform vec3 uC;',
      fragment: `float f = pow(facing(), 4.0); col = vec4(uC, f * pow(1.0 - vUv.y, 1.6) * 0.13);`,
      side: THREE.DoubleSide,
    }));
    (m.material as THREE.ShaderMaterial).uniforms.uFog.value = 0.0015;
    m.position.set(x, 8, z);
    g.add(m);
  }
  return g;
}

/** Rain volume wrapped around the active camera focus, one draw call. */
function buildRain(): THREE.LineSegments {
  const N = 2800;
  const r = rng(7);
  const pos: number[] = [], end: number[] = [];
  for (let i = 0; i < N; i++) {
    const v = [r(), r(), r()];
    pos.push(...v, ...v);
    end.push(0, 1);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aEnd', new THREE.Float32BufferAttribute(end, 1));
  const m = new THREE.LineSegments(g, new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uFocus: shared.uFocus },
    vertexShader: /* glsl */ `
      attribute float aEnd; uniform float uTime; uniform vec3 uFocus; varying float vA;
      const vec3 B = vec3(64.0, 30.0, 64.0);
      void main(){
        vec3 p = position * B;
        p.y = B.y - mod(p.y + uTime * (34.0 + position.x * 14.0), B.y);
        p.x += p.y * 0.1;
        p.xz = mod(p.xz - uFocus.xz, B.xz) - B.xz * 0.5 + uFocus.xz;
        p.y += aEnd * 1.1; p.x += aEnd * 0.11;
        vA = (1.0 - aEnd) * 0.105 * smoothstep(2.0, 9.0, distance(cameraPosition, p));
        gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `varying float vA; void main(){ gl_FragColor = vec4(vec3(0.5, 0.68, 0.95) * vA, 1.0); }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  m.frustumCulled = false;
  m.renderOrder = 20;
  return m;
}
