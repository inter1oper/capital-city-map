// Tree crowns on the leaf tiles around the camera, one instanced mesh a tile.
import * as THREE from '../vendor/three/three.module.js';
import { dataUrl, quality } from './config.js';
import { materials } from './shaders.js';

const LEVEL = 6;
const CLOSE = 420;         // metres: tiles nearer than this get rounder crowns
const FEW = 2600;          // trees: a close tile with no more than this gets the roundest
const box = new THREE.Box3();

export class Trees {
  constructor(map, loader, scene) {
    this.map = map;
    this.loader = loader;
    this.known = new Set(map.tiles[LEVEL]);
    this.houses = new Set(map.buildingTiles);
    this.size = map.root.size / 2 ** LEVEL;
    this.tiles = new Map();
    this.group = new THREE.Group();
    scene.add(this.group);
    this.shown = true;
    this.frame = 0;
    this.crowns = [crown(0), crown(quality.phone ? 0 : 1), crown(quality.phone ? 1 : 2)];
  }

  update(eye, frustum) {
    this.frame++;
    this.pending = 0;
    this.group.visible = this.shown;
    for (const tile of this.tiles.values()) for (const mesh of tile.meshes) mesh.visible = false;
    if (!this.shown || eye.y > quality.treeRange + 700) return;
    const { x0, z0 } = this.map.root;
    const range = quality.treeRange;
    for (let i = Math.floor((eye.x - range - x0) / this.size); i <= (eye.x + range - x0) / this.size; i++) {
      for (let j = Math.floor((eye.z - range - z0) / this.size); j <= (eye.z + range - z0) / this.size; j++) {
        const name = `${i}_${j}`;
        if (!this.known.has(name)) continue;
        const [west, north] = [x0 + i * this.size, z0 + j * this.size];
        const tile = this.tiles.get(name);
        box.min.set(west - 8, tile ? tile.yMin - 5 : -5, north - 8);
        box.max.set(west + this.size + 8, tile ? tile.yMin + 900 : 1500, north + this.size + 8);
        const distance = box.distanceToPoint(eye);
        if (distance > range) continue;
        const seen = frustum.intersectsBox(box);
        if (tile) {
          tile.used = this.frame;
          if (seen && tile.count) this.#show(tile, distance);
        } else if (seen) {
          this.pending++;
          this.loader.want(`trees/${name}`, 4 + distance / this.size, {
            kind: 'trees', size: this.size, seed: i * 73856093 ^ j * 19349663, limit: quality.treesPerTile,
            dataUrl: dataUrl(`t/${LEVEL}/${name}.bin.gz`), colourUrl: dataUrl(`c/${LEVEL}/${name}.webp`),
            buildingUrl: this.houses.has(name) ? dataUrl(`b/${name}.bin.gz`) : null,
          }, (result) => this.#adopt(name, west, north, result));
        }
      }
    }
    if (this.frame % 30 === 0) this.#evict();
  }

  // From further away fewer, larger crowns give the same cover.
  #show(tile, distance) {
    const share = Math.min(1, Math.max(0.3, 1.25 - distance / 1700));
    const mesh = tile.meshes[distance >= CLOSE ? 0 : tile.count > FEW ? 1 : 2];
    mesh.visible = true;
    mesh.geometry.instanceCount = Math.ceil(tile.count * share);
    tile.corner.w = share ** -0.42;
  }

  #adopt(name, west, north, r) {
    const corner = new THREE.Vector4(west, r.yMin, north, 1);
    const { lit, depth } = materials.tree({ uCorner: { value: corner } });
    const spot = new THREE.InstancedBufferAttribute(r.place, 4);
    const tint = new THREE.InstancedBufferAttribute(r.tint, 4, true);
    const meshes = this.crowns.map((shape) => {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setIndex(shape.index);
      geometry.setAttribute('position', shape.attributes.position);
      geometry.setAttribute('aSpot', spot);
      geometry.setAttribute('aTint', tint);
      geometry.instanceCount = Math.ceil(r.count * 0.5);
      const mesh = new THREE.Mesh(geometry, lit);
      mesh.userData = { lit, depth };
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      mesh.visible = false;
      this.group.add(mesh);
      return mesh;
    });
    this.tiles.set(name, { meshes, corner, count: r.count, yMin: r.yMin, used: this.frame, spot, tint, west, north });
    this.changed = true;
  }

  forShadow(x, z, radius) {
    if (!this.shown) return [];
    const found = [];
    for (const tile of this.tiles.values()) {
      const near = Math.abs(tile.west + this.size / 2 - x) < radius + this.size / 2 && Math.abs(tile.north + this.size / 2 - z) < radius + this.size / 2;
      if (near && tile.count && this.frame - tile.used < 2) {
        found.push(tile.meshes.find((mesh) => mesh.visible) ?? tile.meshes[0]);
      }
    }
    return found;
  }

  #evict() {
    const most = quality.phone ? 16 : 48;
    if (this.tiles.size <= most) return;
    const idle = [...this.tiles].filter(([, t]) => this.frame - t.used > 60).sort((a, b) => a[1].used - b[1].used);
    for (const [name, tile] of idle.slice(0, this.tiles.size - most)) {
      for (const mesh of tile.meshes) {
        this.group.remove(mesh);
        // The crown shape is shared by all tiles and must survive.
        mesh.geometry.setIndex(null);
        mesh.geometry.deleteAttribute('position');
        mesh.geometry.dispose();
      }
      tile.meshes[0].userData.lit.dispose();
      tile.meshes[0].userData.depth.dispose();
      this.tiles.delete(name);
    }
  }
}

function crown(detail) {
  const soft = new THREE.IcosahedronGeometry(1, detail);
  const points = soft.attributes.position;
  // Merge the corners the generator repeats for every face, and shake them a little so the crown is not a ball.
  const seen = new Map();
  const position = [];
  const index = [];
  for (let v = 0; v < points.count; v++) {
    const [x, y, z] = [points.getX(v), points.getY(v), points.getZ(v)];
    const key = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`;
    if (!seen.has(key)) {
      const lobes = Math.sin(x * 4.1 + 1.3) * Math.sin(y * 3.7 + 0.4) * Math.sin(z * 4.3 + 2.1);
      const swell = 0.92 + 0.26 * lobes + 0.10 * Math.sin(x * 12.9 + y * 7.1 + z * 31.7);
      seen.set(key, position.length / 3);
      position.push(x * swell, y * swell, z * swell);
    }
    index.push(seen.get(key));
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(position), 3));
  geometry.setIndex(index);
  return geometry;
}
