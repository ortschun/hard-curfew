import * as THREE from 'three';

const MAX = 80;

/** Billboarded health bars and capture dials, all drawn in one instanced call. */
export class Bars {
  readonly mesh: THREE.Mesh;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly pos = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly val = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
  private readonly col = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3);
  private n = 0;

  constructor() {
    const quad = new THREE.PlaneGeometry(2, 2);
    this.geo.index = quad.index;
    this.geo.setAttribute('position', quad.attributes.position);
    this.geo.setAttribute('iPos', this.pos); // xyz, half width
    this.geo.setAttribute('iVal', this.val); // fill, second fill (-1 = none), kind, half height
    this.geo.setAttribute('iCol', this.col);
    this.mesh = new THREE.Mesh(this.geo, new THREE.ShaderMaterial({
      vertexShader: /* glsl */ `
        attribute vec4 iPos, iVal; attribute vec3 iCol; varying vec2 vP; varying vec4 vV; varying vec3 vC; varying float vAsp;
        void main(){
          vP = position.xy; vV = iVal; vC = iCol; vAsp = iPos.w / iVal.w;
          vec4 mv = viewMatrix * vec4(iPos.xyz, 1.0);
          mv.xy += position.xy * vec2(iPos.w, iVal.w);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vP; varying vec4 vV; varying vec3 vC; varying float vAsp;
        void main(){
          vec3 c = vec3(0.004, 0.008, 0.016); float a = 0.82;
          if (vV.z > 0.5) {
            float r = length(vP); float ang = atan(vP.x, vP.y) / 6.28318; ang = ang < 0.0 ? ang + 1.0 : ang;
            if (r > 1.0 || r < 0.58) discard;
            if (r < 0.94 && r > 0.64) c = ang < vV.x ? vC * 1.9 : vec3(0.03, 0.04, 0.06);
          } else {
            vec2 px = vec2((vP.x * 0.5 + 0.5), vP.y * 0.5 + 0.5);
            float bx = 0.09 / vAsp; bool two = vV.y >= 0.0;
            float split = two ? 0.36 : 0.0;
            if (px.x > bx && px.x < 1.0 - bx) {
              float u = (px.x - bx) / (1.0 - 2.0 * bx);
              float notch = step(0.09, fract(u * 10.0));
              if (px.y > split + 0.12 && px.y < 0.86) c = (u < vV.x ? vC * 1.25 : vec3(0.035, 0.04, 0.055)) * mix(0.35, 1.0, notch);
              if (two && px.y > 0.12 && px.y < 0.34) c = u < vV.y ? vec3(0.5, 0.95, 1.3) : vec3(0.03, 0.04, 0.055);
            }
          }
          gl_FragColor = vec4(c, a);
        }`,
      transparent: true, depthWrite: false,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 25;
  }

  /** Green to amber to red by remaining health, so bars never read as team colour. */
  health(x: number, y: number, z: number, width: number, hp: number, shield = -1) {
    const c = hp > 0.55 ? [0.16, 0.9, 0.3] : hp > 0.28 ? [1, 0.62, 0.06] : [1, 0.12, 0.08];
    this.push(x, y, z, width, shield >= 0 ? 0.34 : 0.24, hp, shield, 0, c[0], c[1], c[2]);
  }

  dial(x: number, y: number, z: number, size: number, fill: number, c: THREE.Color) {
    this.push(x, y, z, size, size, fill, -1, 1, c.r, c.g, c.b);
  }

  flush() {
    this.geo.instanceCount = this.n;
    this.pos.needsUpdate = this.val.needsUpdate = this.col.needsUpdate = true;
    this.n = 0;
  }

  private push(x: number, y: number, z: number, w: number, h: number, a: number, b: number, kind: number, r: number, g: number, bl: number) {
    if (this.n >= MAX) return;
    const i = this.n++;
    this.pos.setXYZW(i, x, y, z, w);
    this.val.setXYZW(i, a, b, kind, h);
    this.col.setXYZ(i, r, g, bl);
  }
}
