import * as THREE from 'three';
import type { Owner } from '../game/types';
import type { PbrSet } from './assets';
import { TEAMS } from './palette';

/** Uniforms shared by every material, updated once per frame (or per viewport). */
export const shared = {
  uTime: { value: 0 },
  /** World point the active viewport is centred on; used for see-through holes and rain. */
  uFocus: { value: new THREE.Vector3() },
  /** Radius of the see-through hole; 0 disables it (title orbit). */
  uHole: { value: 0 },
  /** Mirror image of the city for wet streets, with the matrix that projects world points into it. */
  uMirror: { value: null as THREE.Texture | null },
  uMirrorMat: { value: new THREE.Matrix4() },
  uMirrorOn: { value: 0 },
};

/** Everything drawn into the street reflection carries this layer besides its normal one. */
export const MIRROR_LAYER = 5;
export function mirrored<T extends THREE.Object3D>(o: T): T {
  o.traverse((c) => c.layers.enable(MIRROR_LAYER));
  return o;
}

const HOLE_PARS = /* glsl */ `
uniform vec3 uFocus; uniform float uHole; varying vec3 vWPos;
float ign(vec2 p){ return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
/** Dithers away anything standing between the camera and the player's mech. */
void seeThrough(){
  if (uHole <= 0.0) return;
  vec3 d = uFocus - cameraPosition; float L = length(d); d /= L;
  vec3 ap = vWPos - cameraPosition; float s = dot(ap, d);
  if (s > L - 2.5) return;
  float k = smoothstep(0.62, 1.0, length(ap - d * s) / (uHole * (0.45 + 0.55 * s / L)));
  if (k < 0.08 + 0.92 * ign(gl_FragCoord.xy)) discard;
}`;

const WPOS_VERT = `vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`;

export interface ArmorUniforms {
  uPaint: { value: THREE.Color };
  uTrim: { value: THREE.Color };
  uMetal: { value: THREE.Color };
  uGlowCol: { value: THREE.Color };
  uFlash: { value: number };
  uBoost: { value: number };
}

export class ArmorMaterial extends THREE.MeshStandardMaterial {
  readonly fx: ArmorUniforms;

  constructor(owner: Owner, skin: PbrSet, readonly hole = false) {
    super({ vertexColors: true, ...skin, roughness: 1, metalness: 1, envMapIntensity: 1.5 });
    const t = TEAMS[owner];
    this.fx = {
      uPaint: { value: t.paint.clone() },
      uTrim: { value: t.trim.clone() },
      uMetal: { value: t.metal.clone() },
      uGlowCol: { value: t.glow.clone() },
      uFlash: { value: 0 },
      uBoost: { value: 1 },
    };
    this.defines = { ...this.defines, ...(hole ? { SEE_THROUGH: 1 } : {}) };
    this.onBeforeCompile = (s) => patchArmor(s, this.fx);
    this.customProgramCacheKey = () => (hole ? 'armor-hole' : 'armor');
  }

  /** Eases the livery toward an owner's colours (outposts and turrets change hands). */
  tintTo(owner: Owner, k: number) {
    const t = TEAMS[owner];
    this.fx.uPaint.value.lerp(t.paint, k);
    this.fx.uTrim.value.lerp(t.trim, k);
    this.fx.uMetal.value.lerp(t.metal, k);
    this.fx.uGlowCol.value.lerp(t.glow, k);
  }
}

function patchArmor(s: THREE.WebGLProgramParametersWithUniforms, fx: ArmorUniforms) {
  Object.assign(s.uniforms, fx, { uFocus: shared.uFocus, uHole: shared.uHole });
  s.vertexShader = s.vertexShader
    .replace('#include <common>', `#include <common>\nattribute vec2 aFx; varying vec2 vFx; varying vec3 vWPos;`)
    .replace('#include <project_vertex>', `#include <project_vertex>\nvFx = aFx; ${WPOS_VERT}`);
  s.fragmentShader = s.fragmentShader
    .replace(
      '#include <common>',
      `#include <common>
      uniform vec3 uPaint, uTrim, uMetal, uGlowCol; uniform float uFlash, uBoost; varying vec2 vFx;
      ${HOLE_PARS}`,
    )
    .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
      #ifdef SEE_THROUGH
      seeThrough();
      #endif`)
    .replace(
      '#include <color_fragment>',
      `#include <color_fragment>
      vec3 slotCol = vFx.y < 0.5 ? vec3(1.0) : vFx.y < 1.5 ? uPaint : vFx.y < 2.5 ? uGlowCol : vFx.y < 3.5 ? uTrim : uMetal;
      diffuseColor.rgb *= slotCol;
      if (vFx.x > 0.0) diffuseColor.rgb *= 0.25;`,
    )
    // Paint sits on top of the steel, so coloured plates are less mirror-like than bare frame.
    .replace(
      '#include <metalnessmap_fragment>',
      `#include <metalnessmap_fragment>
      bool painted = vFx.y > 0.5 && vFx.y < 3.5;
      if (painted) metalnessFactor *= 0.36;`,
    )
    .replace(
      '#include <normal_fragment_maps>',
      `#include <normal_fragment_maps>
      // Smooth rain film over paint. Broaden subpixel highlights as the normal varies.
      float variance = min(0.12, dot(fwidth(normal), vec3(0.08)));
      roughnessFactor = max(0.27, roughnessFactor * (painted ? 0.76 : 0.95)) + variance;`,
    )
    .replace(
      '#include <emissivemap_fragment>',
      `#include <emissivemap_fragment>
      totalEmissiveRadiance += slotCol * vColor * vFx.x * uBoost + uFlash * vec3(1.6, 1.35, 1.2);`,
    )
    // Cool rim light: keeps dark armour readable against wet asphalt at gameplay distance.
    .replace(
      '#include <opaque_fragment>',
      `float rim = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 3.0);
      #ifdef USE_ENVMAP
        // A thin transparent coat reflects the existing prefiltered city, without another light loop.
        if (painted && vFx.x == 0.0) {
          vec3 coat = getIBLRadiance(normalize(vViewPosition), normal, 0.19 + variance);
          outgoingLight = mix(outgoingLight, coat, 0.035 + 0.18 * rim);
        }
      #endif
      outgoingLight *= texelRoughness.r;
      outgoingLight += rim * mix(vec3(0.14, 0.21, 0.32), uGlowCol, 0.28) * 0.42;
      #include <opaque_fragment>`,
    );
}

export interface FacadeLook {
  pbr: PbrSet;
  /** Shared atlas of office windows, also used on the upper storeys inside the arena. */
  windows: THREE.Texture;
  hole: boolean;
}

/**
 * Concrete high-rise. Close buildings light up some of the window slits carved into the facade
 * set (they are its only black, fully rough texels); each cell picks its own slits and hue.
 */
export function createFacadeMaterial({ pbr, windows, hole }: FacadeLook) {
  const mat = new THREE.MeshStandardMaterial({
    vertexColors: true, ...pbr, roughness: 1, metalness: 1, envMapIntensity: 1.3,
    emissive: 0xffffff, emissiveMap: windows, emissiveIntensity: hole ? 0.88 : 1.35,
  });
  mat.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uFocus: shared.uFocus, uHole: shared.uHole });
    s.vertexShader = s.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWPos;`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${WPOS_VERT}`);
    s.fragmentShader = s.fragmentShader.replace('#include <common>', `#include <common>\n${HOLE_PARS}`);
    if (hole) s.fragmentShader = s.fragmentShader
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>\nseeThrough();`)
      .replace('#include <emissivemap_fragment>', `
        float slit = smoothstep(0.90, 0.97, texture2D(roughnessMap, vRoughnessMapUv).g)
                   * (1.0 - smoothstep(0.004, 0.02, dot(texture2D(map, vMapUv).rgb, vec3(0.333))));
        vec2 cell = floor(vMapUv * vec2(12.0, 5.0));
        float pick = fract(sin(dot(cell, vec2(41.7, 289.3))) * 43758.5);
        vec3 hue = pick < 0.5 ? vec3(1.0, 0.56, 0.2) : pick < 0.78 ? vec3(0.2, 0.75, 1.0) : vec3(1.0, 0.16, 0.45);
        vec3 office = texture2D(emissiveMap, vMapUv * vec2(0.5, 0.48)).rgb * totalEmissiveRadiance;
        float upper = smoothstep(7.8, 8.5, vWPos.y) * (1.0 - abs(inverseTransformDirection(normalize(vNormal), viewMatrix).y));
        totalEmissiveRadiance = mix(hue * slit * step(0.52, fract(pick * 7.13)) * 2.4, office, upper);`);
  };
  mat.customProgramCacheKey = () => `facade-${hole}`;
  return mat;
}

const FOG_GLSL = /* glsl */ `
uniform float uFog;
float fogK(float d){ return clamp(exp(-uFog * uFog * d * d), 0.0, 1.0); }`;
export const FOG_DENSITY = 0.0086;
export const FOG_COLOR = new THREE.Color(0x41475c);

/** Additive unlit shader material helper that fades with the scene fog. */
export function glowShader(opts: {
  uniforms?: Record<string, THREE.IUniform>;
  vertexPars?: string;
  vertex?: string;
  fragmentPars?: string;
  /** Must assign `vec4 col` (rgb = light, a = strength). */
  fragment: string;
  side?: THREE.Side;
  depthTest?: boolean;
  /** Ground decals may attenuate the street under their emitted light. */
  contact?: string;
}): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uFog: { value: FOG_DENSITY }, ...opts.uniforms },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying float vDist; varying vec3 vN; varying vec3 vV;
      ${opts.vertexPars ?? ''}
      void main(){
        vUv = uv; vec3 pos = position; ${opts.vertex ?? ''}
        vec4 mv = modelViewMatrix * vec4(pos, 1.0);
        vDist = -mv.z; vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; varying vec2 vUv; varying float vDist; varying vec3 vN; varying vec3 vV;
      ${FOG_GLSL}
      // Interpolated vectors and uvs overshoot [0, 1] at edges: pow() of a negative is NaN, and a
      // high power of anything above 1 is a blinding pixel that bloom smears across the screen.
      float facing(){ return min(abs(dot(vN, vV)), 1.0); }
      ${opts.fragmentPars ?? ''}
      void main(){
        vec4 col = vec4(0.0);
        ${opts.fragment.replace(/abs\(dot\(vN, vV\)\)/g, 'facing()').replace(/1\.0 - vUv\.y/g, 'clamp(1.0 - vUv.y, 0.0, 1.0)')}
        gl_FragColor = vec4(col.rgb * col.a * fogK(vDist), ${opts.contact ? `(${opts.contact}) * fogK(vDist)` : '1.0'});
      }`,
    transparent: true,
    depthWrite: false,
    depthTest: opts.depthTest ?? true,
    blending: opts.contact ? THREE.CustomBlending : THREE.AdditiveBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneMinusSrcAlphaFactor,
    side: opts.side ?? THREE.FrontSide,
    toneMapped: false,
  });
}
