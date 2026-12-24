// Buildings: every footprint near the camera, and from further away the large ones on their own tiles.
import * as THREE from '../vendor/three/three.module.js';
import { dataUrl, quality } from './config.js';
import { materials, shared } from './shaders.js';

const NEAR_LEVEL = 6;
const box = new THREE.Box3();

export class Buildings {
  constructor(map, loader, scene) {
    this.map = map;
    this.loader = loader;
    this.near = this.#set(map.buildingTiles, NEAR_LEVEL, 'b', 1, quality.buildingRange, 1);
    this.far = this.#set(map.farBuildingTiles, map.farBuildingLevel, 'bl', 2 ** (NEAR_LEVEL - map.farBuildingLevel), quality.farRange, 0);
    this.group = new THREE.Group();
    scene.add(this.group);
    this.shown = true;
    this.frame = 0;
  }

  #set(names, level, folder, cells, range, near) {
    return { known: new Set(names), level, folder, cells, range, near, size: this.map.root.size / 2 ** level, tiles: new Map() };
  }

  update(eye, frustum, seconds) {
    this.frame++;
    this.pending = 0;
    this.group.visible = this.shown;
    if (!this.shown) return;
    this.#walk(this.near, eye, frustum, seconds);
    this.#walk(this.far, eye, frustum, seconds);
    this.#leaveOutNear();
    if (this.frame % 30 === 0) this.#evict();
  }

  #walk(set, eye, frustum, seconds) {
    for (const tile of set.tiles.values()) tile.mesh.visible = false;
    const { x0, z0 } = this.map.root;
    if (eye.y > set.range + 1000) return;
    const from = (v, o) => Math.max(0, Math.floor((v - set.range - o) / set.size));
    const to = (v, o) => Math.min(2 ** set.level - 1, Math.floor((v + set.range - o) / set.size));
    for (let i = from(eye.x, x0); i <= to(eye.x, x0); i++) {
      for (let j = from(eye.z, z0); j <= to(eye.z, z0); j++) {
        const name = `${i}_${j}`;
        if (!set.known.has(name)) continue;
        const [west, north] = [x0 + i * set.size, z0 + j * set.size];
        const tile = set.tiles.get(name);
        box.min.set(west - 20, tile ? tile.yMin - 5 : -10, north - 20);
        box.max.set(west + set.size + 20, tile ? tile.yMax + 5 : 1500, north + set.size + 20);
        const distance = box.distanceToPoint(eye);
        if (distance > set.range) continue;
        const seen = frustum.intersectsBox(box);
        if (tile) {
          tile.used = this.frame;
          tile.age += seconds;
          tile.uniforms.uCentre.value.w = tile.age;
          tile.mesh.visible = seen;
          if (tile.age < 0.8) this.moving = true;
        } else if (seen) {
          this.pending++;
          const url = dataUrl(`${set.folder}/${name}.bin.gz`);
          const priority = (set.near ? 2.5 : 1.5) + distance / set.size;
          this.loader.want(`${set.folder}/${name}`, priority, { kind: 'buildings', url, cells: set.cells },
            (result) => this.#adopt(set, name, i, j, result));
        }
      }
    }
  }

  #adopt(set, name, i, j, r) {
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(new THREE.BufferAttribute(r.index, 1));
    geometry.setAttribute('aPlace', new THREE.BufferAttribute(r.place, 4));
    geometry.setAttribute('aLook', new THREE.BufferAttribute(r.look, 4));
    const { x0, z0 } = this.map.root;
    const uniforms = {
      uCentre: { value: new THREE.Vector4(x0 + (i + 0.5) * set.size, z0 + (j + 0.5) * set.size, r.unit, 0) },
      uNearSet: { value: set.near },
    };
    const { lit, depth } = materials.building(uniforms);
    const mesh = new THREE.Mesh(geometry, lit);
    mesh.userData = { lit, depth };
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    this.group.add(mesh);
    set.tiles.set(name, {
      mesh, uniforms, i, j, age: 0, used: this.frame, starts: r.starts, hidden: '', near: set.near,
      yMin: Number.isFinite(r.yMin) ? r.yMin : 0, yMax: Number.isFinite(r.yMax) ? r.yMax : 0,
      bytes: r.index.byteLength + r.place.byteLength + r.look.byteLength,
    });
    this.changed = true;
  }

  // A far tile skips the blocks for which the near tile is on screen, and draws the rest in as few runs as possible.
  #leaveOutNear() {
    const { cells } = this.far;
    for (const tile of this.far.tiles.values()) {
      if (!tile.mesh.visible) continue;
      const shows = [];
      for (let r = 0; r < cells; r++) {
        for (let c = 0; c < cells; c++) {
          const near = this.near.tiles.get(`${tile.i * cells + c}_${tile.j * cells + r}`);
          shows.push(!near || near.used !== this.frame);
        }
      }
      const hidden = shows.map((s) => (s ? '1' : '0')).join('');
      if (hidden === tile.hidden) continue;
      tile.hidden = hidden;
      const { geometry, userData } = tile.mesh;
      geometry.clearGroups();
      for (let k = 0; k < shows.length; k++) {
        if (!shows[k]) continue;
        const start = tile.starts[k];
        while (k + 1 < shows.length && shows[k + 1]) k++;
        const count = tile.starts[k + 1] - start;
        if (count) geometry.addGroup(start, count, 0);
      }
      // Three draws the runs of a geometry only for a list of materials.
      userData.lit = [].concat(userData.lit).slice(0, 1);
      userData.depth = [].concat(userData.depth).slice(0, 1);
      tile.mesh.material = userData.lit;
    }
  }

  forShadow(x, z, radius) {
    if (!this.shown) return [];
    const found = [];
    for (const set of [this.near, this.far]) {
      for (const tile of set.tiles.values()) {
        const { x: cx, y: cz } = tile.uniforms.uCentre.value;
        const reach = radius + set.size / 2;
        if (Math.abs(cx - x) < reach && Math.abs(cz - z) < reach && this.frame - tile.used < 2) found.push(tile.mesh);
      }
    }
    return found;
  }

  #evict() {
    for (const [set, most] of [[this.near, quality.buildingStore], [this.far, 40]]) {
      if (set.tiles.size <= most) continue;
      const idle = [...set.tiles].filter(([, t]) => this.frame - t.used > 60).sort((a, b) => a[1].used - b[1].used);
      for (const [name, tile] of idle.slice(0, set.tiles.size - most)) {
        this.group.remove(tile.mesh);
        tile.mesh.geometry.dispose();
        for (const m of [tile.mesh.userData.lit, tile.mesh.userData.depth].flat()) m.dispose();
        set.tiles.delete(name);
      }
    }
  }

  get bytes() {
    let sum = 0;
    for (const set of [this.near, this.far]) for (const tile of set.tiles.values()) sum += tile.bytes;
    return sum;
  }

  setUpright(value) { shared.uUpright.value = value; }
}
