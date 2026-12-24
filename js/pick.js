// The point of a building under the cursor: the one pixel is drawn once more as depth and read back.
import * as THREE from '../vendor/three/three.module.js';

export class Picker {
  constructor(renderer, camera) {
    this.renderer = renderer;
    this.view = camera;
    this.camera = camera.clone();
    this.target = new THREE.WebGLRenderTarget(1, 1, { generateMipmaps: false });
    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = false;
    this.pixel = new Uint8Array(4);
  }

  // x, y: pixels from the top left corner of a view of width by height. Null where none of the meshes is.
  at(x, y, width, height, meshes) {
    if (!meshes.length) return null;
    const { renderer, camera, view, scene, target, pixel } = this;
    camera.copy(view, false);
    camera.setViewOffset(width, height, x, y, 1, 1);
    camera.updateMatrixWorld();
    const homes = meshes.map((mesh) => [mesh, mesh.parent, mesh.material]);
    for (const mesh of meshes) {
      mesh.material = mesh.userData.depth;
      for (const m of [mesh.material].flat()) m.colorWrite = true;
    }
    scene.children = meshes;
    const colour = renderer.getClearColor(new THREE.Color());
    const alpha = renderer.getClearAlpha();
    renderer.setClearColor(0xffffff, 1);
    renderer.setRenderTarget(target);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
    renderer.setRenderTarget(null);
    renderer.setClearColor(colour, alpha);
    scene.children = [];
    for (const [mesh, parent, material] of homes) {
      for (const m of [mesh.userData.depth].flat()) m.colorWrite = false;
      mesh.parent = parent;
      mesh.material = material;
    }
    if (pixel.every((v) => v === 255)) return null;
    const depth = (pixel[0] + pixel[1] / 255 + pixel[2] / 65025 + pixel[3] / 16581375) / 255;
    return new THREE.Vector3((x / width) * 2 - 1, 1 - (y / height) * 2, depth * 2 - 1).unproject(view);
  }
}
