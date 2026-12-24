// Readers for the map's binary files (layout in tools/world: the web map exporter). Used by the worker and the page.

export const TILE_N = 129;
const TERRAIN_MAGIC = 0x314D4343;

// Fetches a .gz file and returns its content. Some servers unpack .gz on their own, so the first two bytes decide.
export async function fetchGz(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  const raw = new Uint8Array(await res.arrayBuffer());
  if (raw[0] !== 0x1f || raw[1] !== 0x8b) return raw.buffer;
  const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

// Heights are stored as differences along each row; the sums wrap at 65536, which Uint16Array does by itself.
function readRows(buffer, offset, n) {
  const q = new Uint16Array(buffer.slice(offset, offset + n * n * 2));
  for (let r = 0; r < n; r++) {
    for (let c = 1, k = r * n + 1; c < n; c++, k++) q[k] += q[k - 1];
  }
  return q;
}

// Ground heights, depth of the water above the ground (negative: dry) and tree cover of one tile.
export function readTerrain(buffer) {
  const view = new DataView(buffer);
  if (view.getUint32(0, true) !== TERRAIN_MAGIC) throw new Error('not a terrain tile');
  const n = view.getUint16(4, true);
  const hasWater = (view.getUint16(6, true) & 1) === 1;
  const yMin = view.getFloat32(8, true);
  const yStep = view.getFloat32(12, true);
  let offset = 16;
  const q = readRows(buffer, offset, n);
  offset += n * n * 2;
  const height = new Float32Array(n * n);
  for (let k = 0; k < q.length; k++) height[k] = yMin + q[k] * yStep;
  const depth = new Float32Array(n * n).fill(-20);
  if (hasWater) {
    const w = readRows(buffer, offset, n);
    offset += n * n * 2;
    fillDepth(depth, height, w, yMin, yStep, n);
  }
  const trees = new Uint8Array(buffer.slice(offset, offset + 4096));
  return { n, height, depth, trees, hasWater };
}

// The shore falls where the depth passes zero between two samples, so a dry sample beside water needs the depth it
// would have under that water: the level of its wet neighbours minus its own ground, and never above zero.
function fillDepth(depth, height, w, yMin, yStep, n) {
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const k = r * n + c;
      if (w[k] !== 0xffff) {
        depth[k] = Math.max(yMin + w[k] * yStep - height[k], 0.15);
        continue;
      }
      let sum = 0;
      let count = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const rr = r + dr;
          const cc = c + dc;
          if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue;
          const v = w[rr * n + cc];
          if (v !== 0xffff) { sum += v; count++; }
        }
      }
      if (count) depth[k] = Math.max(Math.min(yMin + (sum / count) * yStep - height[k], -0.15), -20);
    }
  }
}

export function readBuildings(buffer) {
  const view = new DataView(buffer);
  const count = view.getUint32(0, true);
  const vertexCount = view.getUint32(4, true);
  const unit = view.getFloat32(8, true);
  let offset = 12;
  const take = (Type, length) => {
    const bytes = length * Type.BYTES_PER_ELEMENT;
    const out = new Type(buffer.slice(offset, offset + bytes));
    offset += bytes;
    return out;
  };
  return {
    count, vertexCount, unit,
    points: take(Uint16Array, count),
    base: take(Int16Array, count),
    height: take(Uint16Array, count),
    kind: take(Uint8Array, count),
    tone: take(Uint8Array, count),
    xz: take(Int16Array, vertexCount * 2),
  };
}

export function readDecks(buffer) {
  const view = new DataView(buffer);
  const count = view.getUint32(0, true);
  const decks = [];
  let offset = 4;
  for (let d = 0; d < count; d++) {
    const n = view.getUint16(offset, true);
    const roadClass = view.getUint8(offset + 2);
    const halfWidth = view.getFloat32(offset + 4, true);
    offset += 8;
    decks.push({ roadClass, halfWidth, points: new Float32Array(buffer.slice(offset, offset + n * 12)) });
    offset += n * 12;
  }
  return decks;
}
