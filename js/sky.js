// Time of day: where the sun stands and the colours of light, sky and haze for every hour.
import * as THREE from '../vendor/three/three.module.js';
import { shared, materials } from './shaders.js';

const SUNRISE = 6.3;
const SUNSET = 18.7;
const HIGHEST = 52;        // degrees above the horizon at noon

// hour, sky overhead, horizon on the sun's side, horizon opposite, glow round the sun, sun light, light from above, light
// from below, exposure, how far the lamps are on. Colours are linear.
const HOURS = [
  [0.0, [0.0030, 0.0050, 0.0130], [0.016, 0.020, 0.034], [0.012, 0.016, 0.030], [0.000, 0.000, 0.000], [0.040, 0.056, 0.092], [0.017, 0.023, 0.040], [0.022, 0.019, 0.021], 1.55, 1.00],
  [4.6, [0.0034, 0.0060, 0.0160], [0.024, 0.027, 0.044], [0.013, 0.018, 0.036], [0.000, 0.000, 0.000], [0.038, 0.052, 0.086], [0.019, 0.025, 0.044], [0.022, 0.019, 0.022], 1.55, 1.00],
  [5.6, [0.022, 0.040, 0.100], [0.34, 0.20, 0.17], [0.085, 0.090, 0.17], [0.48, 0.21, 0.12], [0.03, 0.03, 0.05], [0.100, 0.115, 0.180], [0.055, 0.050, 0.060], 1.45, 0.80],
  [6.4, [0.072, 0.130, 0.29], [0.74, 0.46, 0.31], [0.30, 0.29, 0.40], [1.15, 0.52, 0.22], [1.15, 0.52, 0.22], [0.215, 0.250, 0.370], [0.115, 0.105, 0.115], 1.22, 0.22],
  [7.4, [0.095, 0.205, 0.45], [0.74, 0.62, 0.50], [0.36, 0.44, 0.56], [0.95, 0.62, 0.34], [2.35, 1.48, 0.82], [0.290, 0.360, 0.500], [0.160, 0.150, 0.140], 1.04, 0.00],
  [9.5, [0.085, 0.215, 0.51], [0.52, 0.65, 0.77], [0.42, 0.58, 0.74], [0.55, 0.48, 0.38], [2.75, 2.34, 1.82], [0.335, 0.425, 0.560], [0.190, 0.175, 0.150], 0.93, 0.00],
  [13.0, [0.075, 0.200, 0.50], [0.46, 0.63, 0.80], [0.43, 0.61, 0.79], [0.45, 0.42, 0.36], [2.80, 2.52, 2.08], [0.345, 0.440, 0.575], [0.200, 0.185, 0.160], 0.88, 0.00],
  [16.2, [0.085, 0.200, 0.47], [0.60, 0.65, 0.68], [0.42, 0.55, 0.70], [0.66, 0.50, 0.34], [2.95, 2.26, 1.54], [0.320, 0.410, 0.560], [0.190, 0.165, 0.140], 0.95, 0.00],
  [17.6, [0.098, 0.162, 0.34], [0.84, 0.60, 0.41], [0.36, 0.38, 0.50], [1.15, 0.62, 0.28], [2.75, 1.40, 0.58], [0.265, 0.310, 0.440], [0.160, 0.130, 0.115], 1.06, 0.06],
  [18.6, [0.076, 0.104, 0.225], [0.90, 0.42, 0.23], [0.24, 0.21, 0.34], [1.30, 0.46, 0.16], [1.45, 0.50, 0.17], [0.190, 0.205, 0.335], [0.105, 0.088, 0.100], 1.25, 0.45],
  [19.5, [0.022, 0.036, 0.110], [0.36, 0.16, 0.14], [0.070, 0.070, 0.145], [0.46, 0.16, 0.09], [0.03, 0.03, 0.05], [0.090, 0.104, 0.175], [0.050, 0.044, 0.058], 1.45, 0.88],
  [20.8, [0.0050, 0.0085, 0.0230], [0.036, 0.034, 0.052], [0.018, 0.022, 0.042], [0.02, 0.01, 0.01], [0.042, 0.058, 0.094], [0.021, 0.027, 0.046], [0.024, 0.021, 0.024], 1.55, 1.00],
  [24.0, [0.0030, 0.0050, 0.0130], [0.016, 0.020, 0.034], [0.012, 0.016, 0.030], [0.000, 0.000, 0.000], [0.040, 0.056, 0.092], [0.017, 0.023, 0.040], [0.022, 0.019, 0.021], 1.55, 1.00],
];

const mix = (a, b, t) => (Array.isArray(a) ? a.map((v, i) => v + (b[i] - v) * t) : a + (b - a) * t);

export function hourLook(hour) {
  const h = ((hour % 24) + 24) % 24;
  let i = 1;
  while (HOURS[i][0] < h) i++;
  const [a, b] = [HOURS[i - 1], HOURS[i]];
  let t = (h - a[0]) / (b[0] - a[0]);
  t = t * t * (3 - 2 * t);
  const [, up, low, far, glow, light, fillUp, fillDown, exposure, night] = a.map((v, k) => mix(v, b[k], t));
  return { up, low, far, glow, light, fillUp, fillDown, exposure, night };
}

// The colour of the horizon as it appears on screen, for the strip of the time control.
export function hourCss(hour) {
  const look = hourLook(hour);
  const c = look.low.map((v, i) => {
    let x = (v * 0.75 + look.up[i] * 0.5) * look.exposure;
    x = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
    return Math.round(255 * Math.min(1, Math.max(0, x)) ** (1 / 2.2));
  });
  return `rgb(${c.join(' ')})`;
}

function direction(share, highest, out) {
  const angle = share * Math.PI;
  const height = Math.sin(angle) * highest * Math.PI / 180;
  return out.set(Math.cos(angle) * Math.cos(height), Math.sin(height), Math.sin(angle) * Math.cos(height)).normalize();
}

export function setHour(hour) {
  const look = hourLook(hour);
  const set = (uniform, c) => uniform.value.setRGB(c[0], c[1], c[2]);
  set(shared.uSkyUp, look.up);
  set(shared.uSkyLow, look.low);
  set(shared.uSkyFar, look.far);
  set(shared.uGlow, look.glow);
  set(shared.uLight, look.light);
  set(shared.uFillUp, look.fillUp);
  set(shared.uFillDown, look.fillDown);
  shared.uExposure.value = look.exposure;
  shared.uNight.value = look.night;
  const day = (hour - SUNRISE) / (SUNSET - SUNRISE);
  direction(day, HIGHEST, shared.uSunDir.value);
  if (day < 0 || day > 1) {
    // Below the horizon the sine form would run back up, so the sun simply sinks.
    const past = day < 0 ? -day : day - 1;
    shared.uSunDir.value.set(day < 0 ? 1 : -1, -Math.min(past * 2.6, 1), 0.12).normalize();
  }
  const dark = hour < 5.6 || hour > 19.5;
  if (dark) {
    const night = ((hour + 24 - 19.5) % 24) / 10.1;
    direction(0.18 + night * 0.64, 48, shared.uLightDir.value);
  } else {
    shared.uLightDir.value.copy(shared.uSunDir.value);
    shared.uLightDir.value.y = Math.max(shared.uLightDir.value.y, 0.075);
    shared.uLightDir.value.normalize();
  }
  return look;
}

export function createSky(camera) {
  const triangle = new THREE.BufferGeometry();
  triangle.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const fromClip = { value: new THREE.Matrix4() };
  const dome = new THREE.Mesh(triangle, materials.sky({ uFromClip: fromClip }));
  dome.frustumCulled = false;
  dome.renderOrder = -2;

  // Open sea out to the horizon. It is drawn before the land and never written to the depth buffer.
  const rings = [0, 200, 1200, 5000, 16000, 50000, 140000, 420000];
  const sides = 48;
  const points = [];
  const index = [];
  rings.forEach((radius, r) => {
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      points.push(Math.cos(a) * radius, 0, Math.sin(a) * radius);
      if (r === 0) continue;
      const [p, q] = [(r - 1) * sides + s, (r - 1) * sides + (s + 1) % sides];
      index.push(p, p + sides, q, q, p + sides, q + sides);
    }
  });
  const disc = new THREE.BufferGeometry();
  disc.setAttribute('position', new THREE.BufferAttribute(new Float32Array(points), 3));
  disc.setIndex(index);
  const sea = new THREE.Mesh(disc, materials.sea());
  sea.frustumCulled = false;
  sea.renderOrder = -1;

  const group = new THREE.Group();
  group.add(dome, sea);
  return {
    group,
    update() { fromClip.value.copy(camera.matrixWorld).multiply(camera.projectionMatrixInverse); },
  };
}

// A tiling picture that serves every shader: small waves as a slope (rg), soft clouds (b), fine grain (a).
export function createNoise() {
  const size = 256;
  const data = new Uint8Array(size * size * 4);
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const lattice = (n) => Float32Array.from({ length: n * n }, random);
  const smooth = (t) => t * t * (3 - 2 * t);
  const sample = (grid, n, u, v) => {
    const [x, y] = [u * n, v * n];
    const [i, j] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [smooth(x - i), smooth(y - j)];
    const at = (a, b) => grid[(b % n) * n + (a % n)];
    return (at(i, j) * (1 - fx) + at(i + 1, j) * fx) * (1 - fy) + (at(i, j + 1) * (1 - fx) + at(i + 1, j + 1) * fx) * fy;
  };
  const layers = (counts) => counts.map((n) => [n, lattice(n)]);
  const sum = (set, u, v, fall) => {
    let total = 0;
    let weight = 0;
    let w = 1;
    for (const [n, grid] of set) { total += sample(grid, n, u, v) * w; weight += w; w *= fall; }
    return total / weight;
  };
  const cloud = layers([4, 8, 16, 32, 64]);
  const grain = layers([32, 64, 128]);
  // Waves: many small sines with whole numbers of periods, so the picture tiles.
  const waves = Array.from({ length: 46 }, () => {
    const angle = random() * Math.PI * 2;
    const length = 3 + random() * 26;
    const [kx, ky] = [Math.round(Math.cos(angle) * length), Math.round(Math.sin(angle) * length)];
    return { kx, ky, phase: random() * 6.283, size: 1 / (3 + Math.hypot(kx, ky)) };
  });
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const [u, v] = [x / size, y / size];
      let sx = 0;
      let sy = 0;
      for (const w of waves) {
        const c = Math.cos((w.kx * u + w.ky * v) * 6.2832 + w.phase) * w.size;
        sx += c * w.kx;
        sy += c * w.ky;
      }
      const k = (y * size + x) * 4;
      data[k] = Math.max(0, Math.min(255, 127.5 + sx * 17));
      data[k + 1] = Math.max(0, Math.min(255, 127.5 + sy * 17));
      data[k + 2] = 255 * sum(cloud, u, v, 0.55);
      data[k + 3] = 255 * sum(grain, u, v, 0.8);
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  return texture;
}
