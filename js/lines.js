// Road bridges as solid decks on piers, rail lines, and the street a search has found.
import * as THREE from '../vendor/three/three.module.js';
import { dataUrl } from './config.js';
import { fetchGz, readDecks } from './format.js';
import { materials } from './shaders.js';

const PIER_EVERY = 42;
const DECK_DEPTH = 1.7;
const CHUNK = 8192;

export async function createDecks(scene) {
  const group = new THREE.Group();
  scene.add(group);
  const decks = readDecks(await fetchGz(dataUrl('decks.bin.gz')));
  const chunks = new Map();
  for (const deck of decks) {
    const key = `${Math.floor(deck.points[0] / CHUNK)}_${Math.floor(deck.points[2] / CHUNK)}`;
    if (!chunks.has(key)) chunks.set(key, { position: [], deck: [], index: [] });
    addDeck(chunks.get(key), deck);
  }
  const { lit, depth } = materials.deck();
  for (const { position, deck, index } of chunks.values()) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(position), 3));
    geometry.setAttribute('aDeck', new THREE.BufferAttribute(new Float32Array(deck), 4));
    geometry.setIndex(index);
    geometry.computeBoundingSphere();
    const mesh = new THREE.Mesh(geometry, lit);
    mesh.userData = { lit, depth };
    mesh.matrixAutoUpdate = false;
    group.add(mesh);
  }
  return {
    group,
    count: decks.length,
    forShadow(x, z, radius) {
      if (!group.visible) return [];
      return group.children.filter(({ geometry: { boundingSphere: s } }) => Math.hypot(s.center.x - x, s.center.z - z) < s.radius + radius * 1.5);
    },
  };
}

function addDeck(out, { points, halfWidth, roadClass }) {
  const n = points.length / 3;
  if (n < 2) return;
  const put = (x, y, z, across, along, part) => {
    out.position.push(x, y, z);
    out.deck.push(across, along, part, roadClass);
    return out.position.length / 3 - 1;
  };
  let along = 0;
  let sincePier = PIER_EVERY / 2;
  let last = null;
  for (let k = 0; k < n; k++) {
    const p = (i, axis) => points[Math.max(0, Math.min(n - 1, i)) * 3 + axis];
    let [dx, dz] = [p(k + 1, 0) - p(k - 1, 0), p(k + 1, 2) - p(k - 1, 2)];
    const length = Math.hypot(dx, dz) || 1;
    dx /= length;
    dz /= length;
    const [x, y, z] = [p(k, 0), p(k, 1) + 0.25, p(k, 2)];
    const step = k ? Math.hypot(x - p(k - 1, 0), z - p(k - 1, 2)) : 0;
    along += step;
    const [sx, sz] = [-dz * halfWidth, dx * halfWidth];
    const ring = [
      put(x + sx, y, z + sz, 1, along, 0), put(x - sx, y, z - sz, -1, along, 0),
      put(x + sx, y, z + sz, 1, along, 1), put(x + sx, y - DECK_DEPTH, z + sz, 1, along, 1),
      put(x - sx, y, z - sz, -1, along, 1), put(x - sx, y - DECK_DEPTH, z - sz, -1, along, 1),
    ];
    if (last) {
      for (const [a, b] of [[0, 1], [2, 3], [4, 5], [3, 5]]) {
        out.index.push(last[a], last[b], ring[a], last[b], ring[b], ring[a]);
      }
      // Piers run down past the ground; what is under it is never seen.
      for (sincePier += step; sincePier >= PIER_EVERY; sincePier -= PIER_EVERY) {
        const back = Math.min(1, (sincePier - PIER_EVERY) / Math.max(step, 0.01));
        const at = (axis, now) => now + (p(k - 1, axis) - now) * back;
        addPier(out, put, at(0, x), at(1, y - 0.25) - DECK_DEPTH + 0.3, at(2, z), dx, dz, Math.max(1.4, halfWidth * 0.62), along);
      }
    }
    last = ring;
  }
}

function addPier(out, put, x, top, z, dx, dz, half, along) {
  const foot = top < 80 ? Math.min(-6, top - 30) : top - 80;
  const thick = 1.0;
  const corners = [[-half, -thick], [half, -thick], [half, thick], [-half, thick]].map(([a, b]) => [x - dz * a + dx * b, z + dx * a + dz * b]);
  for (let s = 0; s < 4; s++) {
    const [[ax, az], [bx, bz]] = [corners[s], corners[(s + 1) % 4]];
    const q = [put(ax, foot, az, 0, along, 2), put(bx, foot, bz, 0, along, 2), put(ax, top, az, 0, along, 2), put(bx, top, bz, 0, along, 2)];
    out.index.push(q[0], q[1], q[2], q[2], q[1], q[3]);
  }
}

// ---------------------------------------------------------------------------------------------------------------------

const viewport = { value: new THREE.Vector2(1, 1) };
export const setLineViewport = (width, height) => viewport.value.set(width, height);

function lineGeometry(paths) {
  const position = [];
  const along = [];
  const index = [];
  for (const path of paths) {
    for (let k = 0; k < path.length; k++) {
      const a = path[Math.max(0, k - 1)];
      const b = path[Math.min(path.length - 1, k + 1)];
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
      const length = Math.hypot(...d) || 1;
      const v = position.length / 3;
      for (const side of [-1, 1]) {
        position.push(...path[k]);
        along.push(d[0] / length, d[1] / length, d[2] / length, side);
      }
      if (k) index.push(v - 2, v - 1, v, v - 1, v + 1, v);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('aAlong', new THREE.BufferAttribute(new Float32Array(along), 4));
  geometry.setIndex(index);
  return geometry;
}

export function createLine(paths, { colour, edge = '#000000', width, least = 0, aside = 0, opacity = 1, onTop = true, order = 10 }) {
  const uniforms = {
    uColour: { value: new THREE.Color().setStyle(colour, THREE.LinearSRGBColorSpace) },
    uEdge: { value: new THREE.Color().setStyle(edge, THREE.LinearSRGBColorSpace) },
    uWidth: { value: width }, uLeast: { value: least }, uAside: { value: aside }, uOpacity: { value: opacity }, uViewport: viewport,
  };
  const mesh = new THREE.Mesh(lineGeometry(paths), materials.line(uniforms, { depthTest: !onTop }));
  mesh.frustumCulled = false;
  mesh.matrixAutoUpdate = false;
  mesh.renderOrder = order;
  return mesh;
}

// Rail runs under the ground for long stretches, so its lines are drawn over everything, as on a printed map.
// Metro lines that share a tunnel run side by side.
const ASIDE = { Orange: -5, Silver: 0, Blue: 5, Green: -5, Yellow: 0 };

export function createTransit(scene, transit) {
  const group = new THREE.Group();
  for (const line of transit.lines) {
    if (!(line.pts?.length > 1)) continue;
    const metro = line.k === 'metro';
    // All in the same sense, eastwards or northwards, so that "to the right" means the same for each.
    const [a, b] = [line.pts[0], line.pts.at(-1)];
    const [east, north] = [b[0] - a[0], a[2] - b[2]];
    const points = (Math.abs(east) > Math.abs(north) ? east : north) < 0 ? [...line.pts].reverse() : line.pts;
    group.add(createLine([points], {
      aside: ASIDE[line.n.split(' ')[0]] ?? 0,
      colour: metro ? line.color : '#3a3d40', edge: '#ffffff', width: metro ? 5 : 3.4, opacity: 0.95, order: metro ? 9 : 8,
    }));
  }
  group.visible = false;
  scene.add(group);
  return group;
}
