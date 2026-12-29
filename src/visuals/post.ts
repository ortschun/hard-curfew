import * as THREE from 'three';
import { FullScreenQuad } from 'three/examples/jsm/postprocessing/Pass.js';

const VERT = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const LEVELS = 5;

const pass = (uniforms: Record<string, THREE.IUniform>, fragmentShader: string, extra: THREE.ShaderMaterialParameters = {}) =>
  new THREE.ShaderMaterial({ uniforms, vertexShader: VERT, fragmentShader, depthTest: false, depthWrite: false, toneMapped: false, ...extra });

/**
 * HDR scene target, dual-filter bloom and a final grade. Both split-screen halves are drawn
 * into the same target, so the neon glow costs one bloom chain regardless of play mode.
 */
export class Post {
  readonly target: THREE.WebGLRenderTarget;
  private readonly mips: THREE.WebGLRenderTarget[] = [];
  private readonly quad = new FullScreenQuad();
  bloom = true;

  private readonly down = pass(
    { tSrc: { value: null }, uPx: { value: new THREE.Vector2() }, uFirst: { value: 0 } },
    /* glsl */ `
      uniform sampler2D tSrc; uniform vec2 uPx; uniform float uFirst; varying vec2 vUv;
      vec3 s(vec2 o){
        vec3 c = min(texture2D(tSrc, vUv + o * uPx).rgb, vec3(24.0));
        if (uFirst > 0.5) { float l = max(c.r, max(c.g, c.b)); c *= smoothstep(0.82, 2.1, l); c /= 1.0 + l * 0.22; }
        return c;
      }
      void main(){
        vec3 c = s(vec2(0.0)) * 4.0 + s(vec2(-1,-1)) + s(vec2(1,-1)) + s(vec2(-1,1)) + s(vec2(1,1));
        c += (s(vec2(-2,0)) + s(vec2(2,0)) + s(vec2(0,-2)) + s(vec2(0,2))) * 0.5;
        gl_FragColor = vec4(c / 10.0, 1.0);
      }`,
  );
  private readonly up = pass(
    { tSrc: { value: null }, uPx: { value: new THREE.Vector2() }, uGain: { value: 1 } },
    /* glsl */ `
      uniform sampler2D tSrc; uniform vec2 uPx; uniform float uGain; varying vec2 vUv;
      void main(){
        vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
        for (int i = 0; i < 4; i++) {
          vec2 d = i < 2 ? vec2(float(i) * 2.0 - 1.0, 0.0) : vec2(0.0, float(i - 2) * 2.0 - 1.0);
          vec2 e = i < 2 ? vec2(float(i) * 2.0 - 1.0, 1.0) : vec2(-1.0, float(i - 2) * 2.0 - 1.0);
          c += texture2D(tSrc, vUv + d * uPx).rgb * 2.0 + texture2D(tSrc, vUv + e * uPx).rgb;
        }
        gl_FragColor = vec4(c / 16.0 * uGain, 1.0);
      }`,
    { blending: THREE.AdditiveBlending, transparent: true },
  );
  private readonly final = pass(
    {
      tScene: { value: null }, tBloom: { value: null }, uBloom: { value: 0.54 }, uSplit: { value: 0 },
      uRes: { value: new THREE.Vector2() }, uTime: { value: 0 }, uHurt: { value: new THREE.Vector2() },
    },
    /* glsl */ `
      uniform sampler2D tScene, tBloom; uniform float uBloom, uSplit, uTime; uniform vec2 uRes, uHurt; varying vec2 vUv;
      vec3 curve(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
      void main(){
        // MSAA covers silhouettes. Suppress isolated shader glints before grading the scene.
        vec3 c = texture2D(tScene, vUv).rgb;
        vec2 dx = vec2(1.0 / uRes.x, 0.0), dy = vec2(0.0, 1.0 / uRes.y);
        vec3 avg = (texture2D(tScene, vUv - dx).rgb + texture2D(tScene, vUv + dx).rgb
                  + texture2D(tScene, vUv - dy).rgb + texture2D(tScene, vUv + dy).rgb) * 0.25;
        float contrast = dot(abs(avg - c), vec3(0.25, 0.6, 0.15));
        c = mix(c, min(avg, c + 0.38), 0.26 * smoothstep(0.025, 0.2, contrast));
        c += texture2D(tBloom, vUv).rgb * uBloom;
        vec2 v = vUv; float right = step(0.5, vUv.x) * uSplit;
        if (uSplit > 0.5) v.x = fract(v.x * 2.0);
        vec2 q = v - 0.5; float vig = dot(q, q);
        c *= 1.0 - vig * 0.63;
        c += vec3(0.55, 0.02, 0.03) * smoothstep(0.14, 0.5, vig) * (right > 0.5 ? uHurt.y : uHurt.x);
        // Per-channel filmic curve mixed with a hue-preserving one: neon stays saturated.
        float m = max(c.r, max(c.g, c.b)) + 1e-4;
        c = mix(curve(c), c / m * curve(vec3(m)).x, 0.39);
        // Night-shoot grade: drain muted colours toward teal-grey, leave saturated light alone.
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        float sat = 1.0 - min(c.r, min(c.g, c.b)) / (max(c.r, max(c.g, c.b)) + 1e-4);
        c = mix(vec3(l) * vec3(0.98, 1.0, 1.04), c, 0.73 + 0.27 * smoothstep(0.45, 0.9, sat));
        c = pow(c, vec3(1.01, 1.01, 1.02));
        c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
        c += (fract(sin(dot(gl_FragCoord.xy + uTime * 60.0, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.008;
        if (uSplit > 0.5) {
          float px = (vUv.x - 0.5) * uRes.x;
          float w = max(2.0, uRes.x * 0.0016);
          if (abs(px) < w) c = vec3(0.01, 0.012, 0.02);
        }
        gl_FragColor = vec4(c, 1.0);
      }`,
  );
  private readonly black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);

  constructor(samples: number) {
    this.target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples });
    for (let i = 0; i < LEVELS; i++)
      this.mips.push(new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: false }));
    this.black.needsUpdate = true;
  }

  setSize(w: number, h: number) {
    this.target.setSize(w, h);
    this.mips.forEach((m, i) => m.setSize(Math.max(2, w >> (i + 1)), Math.max(2, h >> (i + 1))));
    this.final.uniforms.uRes.value.set(w, h);
  }

  render(r: THREE.WebGLRenderer, split: boolean, time: number, hurtBlue: number, hurtRed: number) {
    const draw = (mat: THREE.Material, to: THREE.WebGLRenderTarget | null) => {
      this.quad.material = mat;
      r.setRenderTarget(to);
      this.quad.render(r);
    };
    const auto = r.autoClear;
    r.autoClear = false;
    if (this.bloom) {
      let src: THREE.WebGLRenderTarget = this.target;
      this.mips.forEach((m, i) => {
        this.down.uniforms.tSrc.value = src.texture;
        this.down.uniforms.uPx.value.set(1 / src.width, 1 / src.height);
        this.down.uniforms.uFirst.value = i ? 0 : 1;
        draw(this.down, m);
        src = m;
      });
      for (let i = LEVELS - 1; i > 0; i--) {
        this.up.uniforms.tSrc.value = this.mips[i].texture;
        this.up.uniforms.uPx.value.set(1 / this.mips[i].width, 1 / this.mips[i].height);
        // Keep a sharp core while carrying faint light farther into the mist.
        this.up.uniforms.uGain.value = i === 1 ? 0.76 : 0.98;
        draw(this.up, this.mips[i - 1]);
      }
    }
    const u = this.final.uniforms;
    u.tScene.value = this.target.texture;
    u.tBloom.value = this.bloom ? this.mips[0].texture : this.black;
    u.uSplit.value = split ? 1 : 0;
    u.uTime.value = time % 10;
    u.uHurt.value.set(hurtBlue, hurtRed);
    draw(this.final, null);
    r.autoClear = auto;
  }

  dispose() {
    this.target.dispose();
    this.mips.forEach((m) => m.dispose());
    [this.down, this.up, this.final].forEach((m) => m.dispose());
    this.black.dispose();
    this.quad.dispose();
  }
}
