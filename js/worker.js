// Fetches, unpacks and meshes tiles away from the page's main thread.
import earcut from '../vendor/three/earcut.js';
import { fetchGz, readTerrain, readBuildings, TILE_N } from './format.js';

const running = new Map();

self.onmessage = async ({ data: job }) => {
  if (job.cancel !== undefined) {
    running.get(job.cancel)?.abort();
    return;
  }
  const stop = new AbortController();
  running.set(job.id, stop);
  try {
    const { result, transfer } = await jobs[job.kind](job, stop.signal);
    self.postMessage({ id: job.id, result }, transfer);
  } catch (error) {
    self.postMessage({ id: job.id, error: String(error?.message ?? error), aborted: stop.signal.aborted });
  } finally {
    running.delete(job.id);
  }
};

const jobs = { terrain, buildings, trees };

async function fetchImage(url, signal) {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  return createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

async function terrain({ dataUrl, colourUrl, size }, signal) {
  // A tile without its picture still has its shape, so a missing picture is not an error.
  const [buffer, image] = await Promise.all([
    fetchGz(dataUrl, signal),
    fetchImage(colourUrl, signal).catch((error) => { if (signal.aborted) throw error; return null; }),
  ]);
  const { n, height, depth, trees: cover } = readTerrain(buffer);
  if (n !== TILE_N) throw new Error(`tile with ${n} samples a side`);
  const slope = slopes(height, n, size / (n - 1));
  let yMin = Infinity;
  let yMax = -Infinity;
  let wet = false;
  for (let k = 0; k < height.length; k++) {
    const top = height[k] + Math.max(depth[k], 0);
    if (height[k] < yMin) yMin = height[k];
    if (top > yMax) yMax = top;
    if (depth[k] > 0) wet = true;
  }
  const result = { height, depth, slope, cover, image, yMin, yMax, wet };
  const transfer = [height.buffer, depth.buffer, slope.buffer, cover.buffer];
  if (image) transfer.push(image);
  return { result, transfer };
}

// Rise per metre east and south at each sample, full range 4. The edges use the three nearest samples, so the shading of two
// neighbouring tiles meets without a visible line.
function slopes(h, n, step) {
  const out = new Int16Array(n * n * 2);
  const press = (s) => Math.max(-32767, Math.min(32767, s / step * 8191.75));
  const at = (k, stride, i) => {
    if (i === 0) return (-3 * h[k] + 4 * h[k + stride] - h[k + 2 * stride]) / 2;
    if (i === n - 1) return (3 * h[k] - 4 * h[k - stride] + h[k - 2 * stride]) / 2;
    return (h[k + stride] - h[k - stride]) / 2;
  };
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      const k = r * n + c;
      out[k * 2] = press(at(k, 1, c));
      out[k * 2 + 1] = press(at(k, n, r));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------

const BIG_HEIGHT = 18;     // metres: buildings this tall, or with this much ground, are also in the far set
const BIG_AREA = 1500;     // square metres

// One vertex: x, z and y in steps, height above the building's foot; then kind, tone, flags, height of the building.
// Walls and roof share the vertices of the roof edge: the shader takes the normal from the face itself.
async function buildings({ url, cells }, signal) {
  const b = readBuildings(await fetchGz(url, signal));
  let vertices = 0;
  let triangles = 0;
  for (let i = 0; i < b.count; i++) {
    const n = b.points[i];
    vertices += n * 2 + 2;
    triangles += n * 2 + n + 4;
  }
  const place = new Int16Array(vertices * 4);
  const look = new Uint8Array(vertices * 4);
  const order = cells > 1 ? orderByCell(b, cells) : null;
  const index = new Uint32Array(triangles * 3);
  const starts = new Uint32Array(cells * cells + 1);
  const firstPoint = new Uint32Array(b.count + 1);
  for (let i = 0; i < b.count; i++) firstPoint[i + 1] = firstPoint[i] + b.points[i];

  let v = 0;
  let t = 0;
  let cell = 0;
  let yMin = Infinity;
  let yMax = -Infinity;
  const flat = [];
  const put = (x, z, y, above, i, flags) => {
    place[v * 4] = x; place[v * 4 + 1] = z; place[v * 4 + 2] = y; place[v * 4 + 3] = above;
    look[v * 4] = b.kind[i]; look[v * 4 + 1] = b.tone[i]; look[v * 4 + 2] = flags;
    look[v * 4 + 3] = Math.min(255, Math.round(b.height[i] / 10));
    return v++;
  };

  for (let o = 0; o < b.count; o++) {
    const i = order ? order.index[o] : o;
    if (order) while (cell < order.cell[i]) starts[++cell] = t;
    const n = b.points[i];
    if (n < 3) continue;
    const p = firstPoint[i] * 2;
    let area = 0;
    for (let k = 0, j = n - 1; k < n; j = k++) {
      area += b.xz[p + j * 2] * b.xz[p + k * 2 + 1] - b.xz[p + k * 2] * b.xz[p + j * 2 + 1];
    }
    const squareMetres = Math.abs(area / 2) * b.unit * b.unit;
    if (b.height[i] > 1200 && squareMetres < 60) continue;       // a cable that hangs high in the air, not a building
    const big = b.height[i] >= BIG_HEIGHT * 10 || squareMetres >= BIG_AREA;
    const foot = b.base[i];
    const top = foot + b.height[i];
    yMin = Math.min(yMin, foot);
    yMax = Math.max(yMax, top);
    const pitched = b.kind[i] === 0 && n === 4 && !big && b.height[i] < 140;
    const rise = pitched ? Math.min(28, b.height[i] * 0.3) : 0;
    const eaves = top - rise;
    // 4: no windows, for obelisks and spires. The landmarks come as a stack of blocks, one for each step of the model.
    const slender = b.kind[i] === 4 && squareMetres < 300 && b.height[i] * 0.1 > 0.85 * Math.sqrt(squareMetres);
    const flags = (big ? 1 : 0) + (slender ? 4 : 0);
    const first = v;
    // Walls start a little under the ground, because the ground of a coarser tile can lie lower.
    for (let k = 0; k < n; k++) {
      put(b.xz[p + k * 2], b.xz[p + k * 2 + 1], foot - 25, -25, i, flags);
      put(b.xz[p + k * 2], b.xz[p + k * 2 + 1], eaves, eaves - foot, i, flags);
    }
    // The last corner of both triangles of a wall is the same one: the shader counts the windows from it.
    // Counter-clockwise on a north-up map gives a negative sum here, as z grows to the south.
    const out = area < 0;
    for (let k = 0; k < n; k++) {
      const a = first + k * 2;
      const c = first + ((k + 1) % n) * 2;
      if (out) { index[t++] = a; index[t++] = c; index[t++] = a + 1; index[t++] = c; index[t++] = c + 1; index[t++] = a + 1; }
      else { index[t++] = a; index[t++] = a + 1; index[t++] = c; index[t++] = c; index[t++] = a + 1; index[t++] = c + 1; }
    }
    if (pitched) {
      const side = (q, r) => Math.hypot(b.xz[p + q * 2] - b.xz[p + r * 2], b.xz[p + q * 2 + 1] - b.xz[p + r * 2 + 1]);
      const s = side(0, 1) + side(2, 3) < side(1, 2) + side(3, 0) ? 0 : 1;    // the short pair starts at corner s
      const mid = (q, r, axis) => (b.xz[p + (q % 4) * 2 + axis] + b.xz[p + (r % 4) * 2 + axis]) / 2;
      const ridgeA = put(mid(s, s + 1, 0), mid(s, s + 1, 1), top, top - foot, i, flags | 2);
      const ridgeB = put(mid(s + 2, s + 3, 0), mid(s + 2, s + 3, 1), top, top - foot, i, flags | 2);
      const e = (q) => first + (q % 4) * 2 + 1;
      const faces = [e(s), e(s + 1), ridgeA, e(s + 1), e(s + 2), ridgeB, e(s + 1), ridgeB, ridgeA,
        e(s + 2), e(s + 3), ridgeB, e(s + 3), e(s), ridgeA, e(s + 3), ridgeA, ridgeB];
      for (let f = 0; f < faces.length; f += 3) {
        index[t++] = faces[f];
        index[t++] = out ? faces[f + 1] : faces[f + 2];
        index[t++] = out ? faces[f + 2] : faces[f + 1];
      }
    } else {
      flat.length = 0;
      for (let k = 0; k < n * 2; k++) flat.push(b.xz[p + k]);
      const roof = earcut(flat);
      for (let f = 0; f < roof.length; f += 3) {
        const [q, r, s] = [roof[f], roof[f + 1], roof[f + 2]];
        const turn = (flat[r * 2] - flat[q * 2]) * (flat[s * 2 + 1] - flat[q * 2 + 1])
          - (flat[s * 2] - flat[q * 2]) * (flat[r * 2 + 1] - flat[q * 2 + 1]);
        index[t++] = first + q * 2 + 1;
        index[t++] = first + (turn < 0 ? r : s) * 2 + 1;
        index[t++] = first + (turn < 0 ? s : r) * 2 + 1;
      }
    }
  }
  while (cell < cells * cells) starts[++cell] = t;
  const result = {
    place: place.slice(0, v * 4), look: look.slice(0, v * 4), index: index.slice(0, t), starts,
    unit: b.unit, count: b.count, yMin: yMin / 10, yMax: yMax / 10,
  };
  return { result, transfer: [result.place.buffer, result.look.buffer, result.index.buffer, starts.buffer] };
}

// Far tiles cover several near ones. Sorted by near tile, the part under a loaded near tile can be left out.
function orderByCell(b, cells) {
  const half = 8192 / 2 / b.unit;
  const cell = new Uint16Array(b.count);
  for (let i = 0, p = 0; i < b.count; p += b.points[i], i++) {
    let x = 0;
    let z = 0;
    for (let k = 0; k < b.points[i]; k++) { x += b.xz[(p + k) * 2]; z += b.xz[(p + k) * 2 + 1]; }
    const clampCell = (sum) => Math.max(0, Math.min(cells - 1, Math.floor((sum / b.points[i] / half + 1) / 2 * cells)));
    cell[i] = clampCell(z) * cells + clampCell(x);
  }
  const index = Uint32Array.from({ length: b.count }, (_, i) => i).sort((p, q) => cell[p] - cell[q]);
  return { cell, index };
}

// ---------------------------------------------------------------------------------------------------------------------

// Tree crowns for one leaf tile, scattered by the tree cover. The ground picture and the footprints keep them off
// roads and roofs. The list is in random order, so the page can draw the first part of it from far away.
async function trees({ dataUrl, colourUrl, buildingUrl, size, seed, limit }, signal) {
  const [buffer, picture, houses] = await Promise.all([
    fetchGz(dataUrl, signal),
    readPicture(colourUrl, signal).catch(() => null),
    buildingUrl ? fetchGz(buildingUrl, signal).then(readBuildings).catch(() => null) : null,
  ]);
  const { n, height, depth, trees: cover } = readTerrain(buffer);
  const random = mulberry(seed);
  const cell = size / 64;
  const crownArea = 95;
  let total = 0;
  for (let k = 0; k < cover.length; k++) total += cover[k] / 255 * cell * cell / crownArea;
  const thin = Math.min(1, limit / Math.max(total, 1));
  const blocked = houses ? roofMask(houses, size) : null;

  const spots = [];
  for (let r = 0; r < 64; r++) {
    for (let c = 0; c < 64; c++) {
      const share = cover[r * 64 + c] / 255;
      if (share < 0.03) continue;
      let wanted = share * cell * cell / crownArea * thin;
      wanted = Math.floor(wanted) + (random() < wanted % 1 ? 1 : 0);
      for (let k = 0; k < wanted; k++) {
        // The picture shows the crowns where the game has them: the darkest green of a few tries is most likely one.
        let best = null;
        for (let attempt = 0; attempt < 7; attempt++) {
          const x = (c + random()) * cell;
          const z = (r + random()) * cell;
          if (blocked && blocked.hit(x, z)) continue;
          const colour = picture ? picture.at(x / size, z / size) : [70, 88, 52];
          if (picture && !isGreen(colour)) continue;
          if (best && best.colour[1] <= colour[1]) continue;
          best = { x, z, colour };
          if (colour[1] < CROWN_GREEN) break;
        }
        if (!best) continue;
        const g = groundAt(height, depth, n, best.x / size * (n - 1), best.z / size * (n - 1));
        if (g.depth > -0.1) continue;
        spots.push(best.x, g.y, best.z, (0.62 + 0.62 * random()) * (0.75 + 0.35 * share), best.colour, random());
      }
    }
  }
  const count = spots.length / 6;
  const order = Uint32Array.from({ length: count }, (_, i) => i);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  let yMin = Infinity;
  for (let i = 0; i < count; i++) yMin = Math.min(yMin, spots[i * 6 + 1]);
  const place = new Uint16Array(count * 4);
  const tint = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    const s = order[i] * 6;
    place[i * 4] = spots[s] * 50;
    place[i * 4 + 1] = (spots[s + 1] - yMin) * 50;
    place[i * 4 + 2] = spots[s + 2] * 50;
    place[i * 4 + 3] = spots[s + 3] * 10000;
    tint.set(spots[s + 4].slice(0, 3), i * 4);
    tint[i * 4 + 3] = spots[s + 5] * 255;
  }
  return { result: { place, tint, count, yMin: count ? yMin : 0 }, transfer: [place.buffer, tint.buffer] };
}

const CROWN_GREEN = 104;     // crowns are painted darker than this, grass lighter
const isGreen = ([r, g, b]) => g >= b && g >= r * 0.9 && Math.max(r, g, b) - Math.min(r, g, b) > 14;

async function readPicture(url, signal) {
  const image = await fetchImage(url, signal);
  const { width, height } = image;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  image.close();
  const { data } = context.getImageData(0, 0, width, height);
  return {
    at(u, v) {
      const k = (Math.min(height - 1, Math.floor(v * height)) * width + Math.min(width - 1, Math.floor(u * width))) * 4;
      return [data[k], data[k + 1], data[k + 2]];
    },
  };
}

function groundAt(height, depth, n, gx, gz) {
  const c = Math.min(n - 2, Math.floor(gx));
  const r = Math.min(n - 2, Math.floor(gz));
  const fx = gx - c;
  const fz = gz - r;
  const k = r * n + c;
  const mix = (a) => (a[k] * (1 - fx) + a[k + 1] * fx) * (1 - fz) + (a[k + n] * (1 - fx) + a[k + n + 1] * fx) * fz;
  return { y: mix(height), depth: mix(depth) };
}

// Footprints on a grid of 2 m cells, with a margin of one cell for the crown.
function roofMask(b, size) {
  const m = size / 2;
  const grid = new Uint8Array(m * m);
  const xs = [];
  for (let i = 0, p = 0; i < b.count; p += b.points[i], i++) {
    const n = b.points[i];
    const px = (k) => (b.xz[(p + k) * 2] * b.unit + size / 2) / 2;
    const pz = (k) => (b.xz[(p + k) * 2 + 1] * b.unit + size / 2) / 2;
    let low = Infinity;
    let high = -Infinity;
    for (let k = 0; k < n; k++) { low = Math.min(low, pz(k)); high = Math.max(high, pz(k)); }
    for (let r = Math.max(0, Math.floor(low - 0.5)); r <= Math.min(m - 1, Math.ceil(high + 0.5)); r++) {
      const line = Math.max(low + 0.01, Math.min(high - 0.01, r + 0.5));
      xs.length = 0;
      for (let k = 0, j = n - 1; k < n; j = k++) {
        const [za, zb] = [pz(j), pz(k)];
        if ((za > line) !== (zb > line)) xs.push(px(j) + (line - za) / (zb - za) * (px(k) - px(j)));
      }
      xs.sort((a, c) => a - c);
      for (let q = 0; q + 1 < xs.length; q += 2) {
        const from = Math.max(0, Math.floor(xs[q] - 1));
        const to = Math.min(m - 1, Math.ceil(xs[q + 1] + 1));
        for (let c = from; c <= to; c++) grid[r * m + c] = 1;
      }
    }
  }
  return { hit: (x, z) => grid[Math.min(m - 1, Math.floor(z / 2)) * m + Math.min(m - 1, Math.floor(x / 2))] === 1 };
}

function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
