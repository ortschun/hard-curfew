import * as THREE from 'three';
import { MIRROR_LAYER, shared } from './materials';

const SCALE = 0.4;

/**
 * Low-resolution mirror image of the city about y = 0, sampled by the wet street shader.
 * The scenery is a handful of merged meshes, so the extra pass costs few draw calls.
 */
export class StreetMirror {
  enabled = true;
  readonly target = new THREE.WebGLRenderTarget(4, 4, {
    type: THREE.HalfFloatType, minFilter: THREE.LinearMipmapLinearFilter, generateMipmaps: true,
  });
  private readonly cam = new THREE.PerspectiveCamera();
  private readonly dir = new THREE.Vector3();
  private readonly plane = new THREE.Plane();
  private readonly clip = new THREE.Vector4();
  private readonly q = new THREE.Vector4();

  constructor() {
    this.cam.layers.set(MIRROR_LAYER);
    shared.uMirror.value = this.target.texture;
  }

  setSize(w: number, h: number) {
    this.target.setSize(Math.max(4, Math.floor(w * SCALE)), Math.max(4, Math.floor(h * SCALE)));
  }

  render(gl: THREE.WebGLRenderer, scene: THREE.Scene, view: THREE.PerspectiveCamera) {
    shared.uMirrorOn.value = this.enabled ? 1 : 0;
    if (!this.enabled) return;
    const c = this.cam;
    view.getWorldDirection(this.dir);
    c.position.copy(view.position).setY(-view.position.y);
    c.up.set(0, 1, 0).applyQuaternion(view.quaternion);
    c.up.y *= -1;
    c.lookAt(c.position.x + this.dir.x, c.position.y - this.dir.y, c.position.z + this.dir.z);
    c.near = view.near;
    c.far = view.far;
    c.updateMatrixWorld();
    c.projectionMatrix.copy(view.projectionMatrix);
    shared.uMirrorMat.value
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(c.projectionMatrix)
      .multiply(c.matrixWorldInverse);

    // Slide the near plane onto the street so nothing below it leaks in (Lengyel's oblique clip).
    this.plane.set(new THREE.Vector3(0, 1, 0), 0).applyMatrix4(c.matrixWorldInverse);
    const { clip, q } = this;
    const e = c.projectionMatrix.elements;
    clip.set(this.plane.normal.x, this.plane.normal.y, this.plane.normal.z, this.plane.constant);
    q.set((Math.sign(clip.x) + e[8]) / e[0], (Math.sign(clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    clip.multiplyScalar(2 / clip.dot(q));
    [e[2], e[6], e[10], e[14]] = [clip.x, clip.y, clip.z + 1, clip.w];
    c.projectionMatrixInverse.copy(c.projectionMatrix).invert();

    const hole = shared.uHole.value;
    const shadows = gl.shadowMap.needsUpdate;
    shared.uHole.value = 0;
    gl.shadowMap.needsUpdate = false; // this camera's layers would drop casters from the map
    gl.setRenderTarget(this.target);
    gl.clear();
    gl.render(scene, c);
    gl.shadowMap.needsUpdate = shadows;
    shared.uHole.value = hole;
  }

  dispose() {
    this.target.dispose();
    shared.uMirror.value = null;
  }
}
