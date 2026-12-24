// The ground and its water: a quadtree of tiles that refines towards the camera. A new tile starts in the shape and
// colours of its parent and turns into itself, so detail never pops in.
import * as THREE from '../vendor/three/three.module.js';
import { FOV, dataUrl, quality } from './config.js';
import { TILE_N } from './format.js';
import { DEPTH_HIGH, DEPTH_LOW, materials, shared } from './shaders.js';

const N = TILE_N;
const MORPH_SECONDS = 0.35;
const KEEP_SPLIT = 1.12;      // a split tile stays split a little beyond the distance at which it splits

const box = new THREE.Box3();

export class Terrain {
  constructor(map, loader, scene, anisotropy) {
    this.map = map;
    this.loader = loader;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.anisotropy = anisotropy;
    this.known = Array.from({ length: map.maxLevel + 1 }, (_, level) => new Set(map.tiles[level] ?? []));
    this.grid = makeGrid(quality.meshStep);
    this.blank = blankPicture();
    this.loaded = new Set();
    this.visible = [];
    this.frame = 0;
    this.root = this.#node(0, 0, 0, null);
    this.lowest = map.seaLevel - 40;
  }

  #node(level, i, j, parent) {
    const size = this.map.root.size / 2 ** level;
    const x0 = this.map.root.x0 + i * size;
    const z0 = this.map.root.z0 + j * size;
    return {
      level, i, j, parent, size, x0, z0, key: `t/${level}/${i}_${j}`,
      kids: null, split: false, morph: 1, target: 1, data: null, mesh: null, used: -1, drawn: -1,
      yMin: parent ? parent.yMin : 0, yMax: parent ? parent.yMax : 900,
    };
  }

  #kids(node) {
    if (node.kids) return node.kids;
    node.kids = [];
    const known = this.known[node.level + 1];
    if (!known) return node.kids;
    for (let q = 0; q < 4; q++) {
      const i = node.i * 2 + (q & 1);
      const j = node.j * 2 + (q >> 1);
      if (known.has(`${i}_${j}`)) node.kids.push(this.#node(node.level + 1, i, j, node));
    }
    return node.kids;
  }

  #distance(node, eye) {
    const dx = Math.max(node.x0 - eye.x, 0, eye.x - node.x0 - node.size);
    const dz = Math.max(node.z0 - eye.z, 0, eye.z - node.z0 - node.size);
    const dy = Math.max(node.yMin - eye.y, 0, eye.y - node.yMax);
    return Math.hypot(dx, dy, dz);
  }

  #inView(node, frustum) {
    box.min.set(node.x0, node.yMin - 5, node.z0);
    box.max.set(node.x0 + node.size, node.yMax, node.z0 + node.size);
    return frustum.intersectsBox(box);
  }

  #request(node, distance) {
    if (node.data) return;
    // Coarse tiles first, then the ones that are largest on screen.
    const priority = node.level * 0.6 + distance / node.size;
    this.loader.want(node.key, priority, {
      kind: 'terrain', size: node.size,
      dataUrl: dataUrl(`${node.key}.bin.gz`),
      colourUrl: dataUrl(`c/${node.level}/${node.i}_${node.j}.webp`),
    }, (result) => this.#adopt(node, result));
  }

  #adopt(node, result) {
    node.data = result;
    node.yMin = result.yMin;
    node.yMax = result.yMax;
    node.used = this.frame;
    this.loaded.add(node);
    if (result.image) {
      const texture = new THREE.Texture(result.image);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.flipY = false;
      texture.anisotropy = this.anisotropy;
      texture.needsUpdate = true;
      texture.onUpdate = () => { result.image.close?.(); texture.onUpdate = null; };
      node.texture = texture;
    }
    this.changed = true;
  }

  // The mesh carries the parent's shape beside its own, so it can only be made once the parent is there.
  #build(node) {
    const { data, parent } = node;
    const from = parent?.data;
    let low = data.yMin;
    let high = data.yMax;
    const ph = from ? sampleQuadrant(from.height, node) : data.height;
    const pd = from ? sampleQuadrant(from.depth, node) : data.depth;
    for (let k = 0; k < ph.length; k++) { if (ph[k] < low) low = ph[k]; if (ph[k] > high) high = ph[k]; }
    const range = Math.max(high - low, 0.01);
    const { source } = this.grid;
    const height = new Uint16Array(source.length * 4);
    const slope = new Int16Array(source.length * 4);
    const ps = from ? sampleSlopes(from.slope, node) : data.slope;
    const toHeight = 65535 / range;
    const toDepth = 65535 / (DEPTH_HIGH - DEPTH_LOW);
    const pressDepth = (d) => (Math.min(Math.max(d, DEPTH_LOW), DEPTH_HIGH) - DEPTH_LOW) * toDepth;
    for (let v = 0; v < source.length; v++) {
      const k = source[v];
      height[v * 4] = (data.height[k] - low) * toHeight;
      height[v * 4 + 1] = (ph[k] - low) * toHeight;
      height[v * 4 + 2] = pressDepth(data.depth[k]);
      height[v * 4 + 3] = pressDepth(pd[k]);
      slope[v * 4] = data.slope[k * 2];
      slope[v * 4 + 1] = data.slope[k * 2 + 1];
      slope[v * 4 + 2] = ps[k * 2];
      slope[v * 4 + 3] = ps[k * 2 + 1];
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setIndex(this.grid.index);
    geometry.setAttribute('aGrid', this.grid.attribute);
    geometry.setAttribute('aHeight', new THREE.BufferAttribute(height, 4, true));
    geometry.setAttribute('aSlope', new THREE.BufferAttribute(slope, 4, true));
    node.uniforms = {
      uTile: { value: new THREE.Vector4(node.x0, node.z0, node.size, node.size * 0.03 + 6) },
      uHeights: { value: new THREE.Vector2(low, range) },
      uMorph: { value: 1 },
      uMap: { value: node.texture ?? this.blank },
      uParentMap: { value: parent?.texture ?? this.blank },
      uParentCorner: { value: new THREE.Vector2((node.i & 1) * 0.5, (node.j & 1) * 0.5) },
    };
    const { lit, depth } = materials.terrain(node.uniforms);
    const mesh = new THREE.Mesh(geometry, lit);
    mesh.userData = { lit, depth };
    mesh.frustumCulled = false;
    mesh.matrixAutoUpdate = false;
    mesh.visible = false;
    this.group.add(mesh);
    node.mesh = mesh;
  }

  // camera: position and frustum; pixels: height of the view in CSS pixels.
  // atOnce: before the map is shown, tiles take their own shape without a transition.
  update(eye, frustum, pixels, seconds, atOnce = false) {
    this.frame++;
    this.perSize = pixels / (2 * Math.tan(FOV * Math.PI / 360)) / 512 / quality.texelsPerPixel;
    for (const node of this.visible) node.mesh.visible = false;
    this.visible = [];
    this.pending = 0;
    this.step = atOnce ? 1 : seconds / MORPH_SECONDS;
    if (!this.root.data) {
      this.pending++;
      this.#request(this.root, 0);
      return;
    }
    this.#want(this.root, eye, frustum);
    this.#visit(this.root, eye, frustum, false);
    if (this.frame % 30 === 0) this.#evict();
  }

  #wantsSplit(node, distance) {
    if (!this.#kids(node).length || node.closed) return false;
    return distance < node.size * this.perSize * (node.split ? KEEP_SPLIT : 1);
  }

  // Requests every tile the view needs, on all levels at once, so that a long jump does not load level after level.
  #want(node, eye, frustum) {
    node.used = this.frame;
    if (!this.#wantsSplit(node, this.#distance(node, eye))) return;
    let open = true;
    for (const kid of node.kids) if (this.loader.isMissing(kid.key)) open = false;
    if (!open) { node.closed = true; return; }
    for (const kid of node.kids) {
      kid.used = this.frame;
      const distance = this.#distance(kid, eye);
      const seen = this.#inView(kid, frustum);
      if (!kid.data) {
        if (seen) this.pending++;
        this.#request(kid, seen ? distance : distance + node.size * 4);
      }
      if (seen) this.#want(kid, eye, frustum);
    }
  }

  #visit(node, eye, frustum, folding) {
    if (!this.#inView(node, frustum)) { node.drawn = -1; return; }
    const split = !folding && this.#wantsSplit(node, this.#distance(node, eye));
    if (!node.split && split && node.morph >= 1 && node.kids.every((kid) => kid.data)) {
      node.split = true;
      const wasSeen = node.drawn === this.frame - 1 && this.step < 1;
      for (const kid of node.kids) kid.morph = wasSeen ? 0 : 1;
    }
    if (node.split) {
      const fold = !split;
      let folded = fold;
      for (const kid of node.kids) {
        if (kid.split) { folded = false; continue; }
        const seen = kid.drawn === this.frame - 1;
        // Hurry where finer tiles are waiting already, or a long jump would sharpen level after level.
        const step = !fold && kid.kids?.length && kid.kids.every((k) => k.data) ? this.step * 3 : this.step;
        kid.morph = Math.min(1, Math.max(0, kid.morph + (fold ? -step : step)));
        if (fold && !seen) kid.morph = 0;
        if (kid.morph > 0) folded = false;
      }
      if (!folded) {
        for (const kid of node.kids) this.#visit(kid, eye, frustum, fold);
        return;
      }
      node.split = false;
      node.morph = 1;
    }
    this.#draw(node);
  }

  #draw(node) {
    if (!node.mesh) this.#build(node);
    node.drawn = this.frame;
    node.mesh.visible = true;
    node.uniforms.uMorph.value = node.morph * node.morph * (3 - 2 * node.morph);
    if (node.morph < 1) this.moving = true;
    this.visible.push(node);
  }

  // Tiles as they are shown now, in a square around a point: they cast shadows even from outside the view.
  forShadow(x, z, radius, found = [], node = this.root) {
    if (node.x0 > x + radius || node.z0 > z + radius || node.x0 + node.size < x - radius || node.z0 + node.size < z - radius) return found;
    if (node.split) for (const kid of node.kids) this.forShadow(x, z, radius, found, kid);
    else if (node.mesh) found.push(node.mesh);
    return found;
  }

  #evict() {
    const extra = this.loaded.size - quality.tileStore;
    if (extra <= 0) return;
    for (const n of this.loaded) if (n.split && this.frame - n.used > 120) n.split = false;
    const idle = [...this.loaded].filter((n) => n.level > 2 && !n.split && this.frame - n.used > 60 && !(n.kids ?? []).some((k) => k.data));
    idle.sort((a, b) => a.used - b.used);
    for (const node of idle.filter((n) => !n.parent.split).slice(0, extra)) this.#drop(node);
  }

  #drop(node) {
    this.loaded.delete(node);
    if (node.mesh) {
      this.group.remove(node.mesh);
      node.mesh.geometry.deleteAttribute('aGrid');
      node.mesh.geometry.setIndex(null);
      node.mesh.geometry.dispose();
      node.mesh.userData.lit.dispose();
      node.mesh.userData.depth.dispose();
    }
    node.texture?.dispose();
    node.mesh = node.texture = node.data = node.uniforms = null;
    node.drawn = -1;
  }

  // Height of the ground, or of the water above it, from the finest tile in memory.
  surface(x, z) {
    let node = this.root;
    let best = null;
    while (node) {
      if (node.data) best = node;
      if (!node.kids) break;
      node = node.kids.find((k) => x >= k.x0 && z >= k.z0 && x <= k.x0 + k.size && z <= k.z0 + k.size && (k.data || k.kids));
    }
    const sea = this.map.seaLevel;
    if (!best || x < best.x0 || z < best.z0 || x > best.x0 + best.size || z > best.z0 + best.size) return { y: sea, wet: true, level: -1 };
    const gx = (x - best.x0) / best.size * (N - 1);
    const gz = (z - best.z0) / best.size * (N - 1);
    const c = Math.min(N - 2, Math.floor(gx));
    const r = Math.min(N - 2, Math.floor(gz));
    const [fx, fz, k] = [gx - c, gz - r, r * N + c];
    const at = (a) => (a[k] * (1 - fx) + a[k + 1] * fx) * (1 - fz) + (a[k + N] * (1 - fx) + a[k + N + 1] * fx) * fz;
    const depth = at(best.data.depth);
    return { y: at(best.data.height) + Math.max(depth, 0), wet: depth > 0, level: best.level };
  }

  // First point where a ray meets the ground, or null.
  hit(origin, dir, reach = 200000) {
    let t = 0;
    let before = 0;
    if (origin.y > this.root.yMax && dir.y < 0) t = (origin.y - this.root.yMax) / -dir.y;
    for (let i = 0; i < 400 && t < reach; i++) {
      const y = origin.y + dir.y * t;
      const gap = y - this.surface(origin.x + dir.x * t, origin.z + dir.z * t).y;
      if (gap <= 0) {
        let [near, far] = [before, t];
        for (let k = 0; k < 24; k++) {
          const m = (near + far) / 2;
          const over = origin.y + dir.y * m - this.surface(origin.x + dir.x * m, origin.z + dir.z * m).y;
          if (over > 0) near = m; else far = m;
        }
        return new THREE.Vector3(origin.x + dir.x * far, origin.y + dir.y * far, origin.z + dir.z * far);
      }
      if (dir.y >= 0 && y > this.root.yMax) return null;
      before = t;
      t += Math.max(gap * 0.45, 1 + t * 0.0025);
    }
    return null;
  }
}

function makeGrid(step) {
  const side = (N - 1) / step + 1;
  const source = [];
  const grid = [];
  for (let r = 0; r < N; r += step) for (let c = 0; c < N; c += step) { source.push(r * N + c); grid.push(c, r, 0, 0); }
  const index = [];
  for (let r = 0; r < side - 1; r++) {
    for (let c = 0; c < side - 1; c++) {
      const a = r * side + c;
      if ((r + c) & 1) index.push(a, a + side, a + 1, a + 1, a + side, a + side + 1);
      else index.push(a, a + side, a + side + 1, a, a + side + 1, a + 1);
    }
  }
  const skirt = (from, stride, flip) => {
    for (let s = 0; s < side; s++) {
      const top = from + s * stride;
      const low = source.length;
      source.push(source[top]);
      grid.push(grid[top * 4], grid[top * 4 + 1], 1, 0);
      if (s === side - 1) continue;
      const next = top + stride;
      if (flip) index.push(top, next, low, next, low + 1, low);
      else index.push(top, low, next, next, low, low + 1);
    }
  };
  skirt(0, 1, true);
  skirt((side - 1) * side, 1, false);
  skirt(0, side, false);
  skirt(side - 1, side, true);
  return {
    source: Uint32Array.from(source),
    attribute: new THREE.BufferAttribute(Uint8Array.from(grid), 4),
    index: new THREE.BufferAttribute(Uint16Array.from(index), 1),
  };
}

// The parent's samples under one of its four children, filled in between by halves.
function sampleQuadrant(values, node) {
  const out = new Float32Array(N * N);
  const [cx, cz] = [(node.i & 1) * (N - 1), (node.j & 1) * (N - 1)];
  for (let r = 0; r < N; r++) {
    const [r0, fr] = [(cz + r) >> 1, (cz + r) & 1];
    for (let c = 0; c < N; c++) {
      const [c0, fc] = [(cx + c) >> 1, (cx + c) & 1];
      const k = r0 * N + c0;
      const top = fc ? (values[k] + values[k + 1]) / 2 : values[k];
      out[r * N + c] = fr ? (top + (fc ? (values[k + N] + values[k + N + 1]) / 2 : values[k + N])) / 2 : top;
    }
  }
  return out;
}

function sampleSlopes(pairs, node) {
  const out = new Int16Array(N * N * 2);
  for (let axis = 0; axis < 2; axis++) {
    const one = new Float32Array(N * N);
    for (let k = 0; k < one.length; k++) one[k] = pairs[k * 2 + axis];
    const quarter = sampleQuadrant(one, node);
    for (let k = 0; k < one.length; k++) out[k * 2 + axis] = quarter[k];
  }
  return out;
}

function blankPicture() {
  const texture = new THREE.DataTexture(new Uint8Array([120, 126, 104, 255]), 1, 1);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}
