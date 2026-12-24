// One shadow map around the point the camera looks at. It is drawn again only when the view, the sun or a tile changed.
import * as THREE from '../vendor/three/three.module.js';
import { quality } from './config.js';
import { shared } from './shaders.js';

const FARTHEST = 9000;       // metres: from further away no shadow would be wider than a pixel or two

export class Shadow {
  constructor(renderer, terrain, buildings, trees) {
    Object.assign(this, { renderer, terrain, buildings, trees });
    this.decks = null;
    this.stale = true;
    const size = quality.shadowMap;
    const depth = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
    depth.compareFunction = THREE.LessEqualCompare;
    depth.minFilter = THREE.LinearFilter;
    depth.magFilter = THREE.LinearFilter;
    this.target = new THREE.WebGLRenderTarget(size, size, { depthTexture: depth, generateMipmaps: false });
    // The shaders read the map even where it has no effect, and an empty one makes WebGL drop the draw: a page opened
    // far out, where no shadow is drawn, would show the sea alone.
    renderer.initRenderTarget(this.target);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.scene = new THREE.Scene();
    this.scene.matrixWorldAutoUpdate = false;
    this.last = { x: 0, z: 0, radius: 0 };
    this.frame = 0;
    shared.uShadowMap.value = depth;
  }

  update(controls, eye) {
    this.frame++;
    const { terrain, buildings, trees, last } = this;
    const reach = controls.flying ? Math.max(eye.y - controls.y, 200) * 1.6 : controls.distance;
    if (reach > FARTHEST) { shared.uShadow.value.x = 0; this.stale = true; return; }
    // Between the view point and the camera, sized in steps so that it is not drawn anew for every small zoom.
    const radius = 1.35 ** Math.ceil(Math.log(Math.max(reach * 0.95, 160)) / Math.log(1.35));
    const pull = controls.flying ? 0 : 0.28;
    let x = controls.flying ? eye.x + Math.sin(controls.look.heading * Math.PI / 180) * radius * 0.8 : controls.x + (eye.x - controls.x) * pull;
    let z = controls.flying ? eye.z - Math.cos(controls.look.heading * Math.PI / 180) * radius * 0.8 : controls.z + (eye.z - controls.z) * pull;
    const moved = Math.hypot(x - last.x, z - last.z) > radius * 0.08 || radius !== last.radius;
    const changed = (terrain.changed || buildings.changed || trees.changed || terrain.moving || buildings.moving) && this.frame % 6 === 0;
    if (!moved && !changed && !this.stale) return;
    buildings.changed = trees.changed = false;
    this.stale = terrain.changed || terrain.moving || buildings.moving;

    const y = terrain.surface(x, z).y;
    const light = shared.uLightDir.value;
    const { camera } = this;
    const deep = radius * 2 + 1500;
    camera.left = camera.bottom = -radius;
    camera.right = camera.top = radius;
    camera.near = 0;
    camera.far = deep * 2;
    camera.position.set(x, y, z).addScaledVector(light, deep);
    camera.up.set(0, Math.abs(light.y) > 0.99 ? 0 : 1, Math.abs(light.y) > 0.99 ? 1 : 0);
    camera.lookAt(x, y, z);
    camera.updateMatrixWorld();
    // Move in whole texels, so the edges of shadows do not crawl.
    const texel = radius * 2 / quality.shadowMap;
    const local = new THREE.Vector3(x, y, z).applyQuaternion(camera.quaternion.clone().invert());
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion);
    camera.position.addScaledVector(right, Math.round(local.x / texel) * texel - local.x).addScaledVector(up, Math.round(local.y / texel) * texel - local.y);
    camera.updateMatrixWorld();
    camera.updateProjectionMatrix();

    const casters = [...terrain.forShadow(x, z, radius * 1.3), ...buildings.forShadow(x, z, radius * 1.2)];
    if (radius < 3200) casters.push(...trees.forShadow(x, z, radius));
    if (this.decks) casters.push(...this.decks.forShadow(x, z, radius));
    const homes = casters.map((mesh) => [mesh, mesh.parent, mesh.visible, mesh.material]);
    for (const mesh of casters) { mesh.visible = true; mesh.material = mesh.userData.depth; }
    this.scene.children = casters;
    const { renderer } = this;
    const auto = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setRenderTarget(this.target);
    renderer.render(this.scene, camera);
    renderer.setRenderTarget(null);
    renderer.autoClear = auto;
    this.scene.children = [];
    for (const [mesh, parent, visible, material] of homes) { mesh.parent = parent; mesh.visible = visible; mesh.material = material; }

    shared.uShadowMatrix.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const fade = 1 - Math.min(1, Math.max(0, (reach - FARTHEST * 0.7) / (FARTHEST * 0.3)));
    shared.uShadow.value.set(fade, texel * 1.6 + 0.15, 1.3, 1 / quality.shadowMap);
    Object.assign(last, { x, z, radius });
  }
}
