// Place names as HTML on top of the canvas: chosen by rank and distance, kept apart, hidden behind hills.
import * as THREE from '../vendor/three/three.module.js';
import { quality } from './config.js';

const LAYOUT_MS = 140;
const MOST = quality.phone ? 26 : 64;

// How far each kind shows (metres from the camera, by rank where it matters), how early it is placed, how it is set.
const KINDS = {
  island: { reach: [Infinity], from: 5200, order: 0, font: '700 21px', gap: 14 },
  region: { reach: [Infinity], from: 5200, order: 0, font: '700 21px', gap: 14 },
  airport: { reach: [26000], order: 2, font: '700 13px', mark: 'airport' },
  town: { reach: [30000, 30000, 22000], order: 2, font: '700 15px', gap: 6 },
  water: { reach: [42000, 30000, 16000, 9000], order: 3, font: 'italic 400 17px', serif: true, gap: 8 },
  peak: { reach: [24000, 24000, 16000], order: 3, font: 'italic 700 14px', serif: true, mark: 'peak' },
  district: { reach: [22000, 13000, 7600], order: 4, font: '500 14px', gap: 6 },
  landmark: { reach: [9000, 9000, 7000, 6000, 5200], order: 5, font: '500 13px', mark: 'landmark' },
  park: { reach: [12000, 11000, 9500, 8000], order: 6, font: 'italic 700 14px', serif: true, gap: 4 },
  station: { reach: [4200], order: 7, font: '500 12px', mark: 'station' },
};
const SANS = '"Helvetica Neue", Helvetica, "Nimbus Sans", Arial, sans-serif';
const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, "URW Palladio L", "Noto Serif", Georgia, serif';

export const NAMES_OF_KINDS = {
  island: 'Region', region: 'Region', town: 'Town', district: 'District', park: 'Park', landmark: 'Landmark',
  water: 'Water', peak: 'Peak', station: 'Station', airport: 'Airport',
};

export class Labels {
  constructor(layer, labels, stations, terrain, map) {
    this.layer = layer;
    this.terrain = terrain;
    this.shown = true;
    this.stations = false;
    this.nextLayout = 0;
    this.active = new Map();
    this.spare = [];
    const pen = document.createElement('canvas').getContext('2d');
    const known = new Set(labels.filter((l) => l.k === 'station').map((l) => l.n));
    const extra = stations.filter((s) => !known.has(s.n)).map((s) => ({ k: 'station', r: 5, x: s.x, z: s.z, y: s.y, n: s.n, in: '' }));
    this.items = [...labels, ...extra].filter((l) => KINDS[l.k]).map((label) => {
      const style = label.k === 'island' && label.r > 1 ? 'district' : label.k;     // an island of its own name, not a region
      const kind = KINDS[style];
      const text = label.k === 'peak' && label.y > 60 ? `${label.n} ${Math.round(label.y)} m` : label.n;
      pen.font = `${kind.font} ${kind.serif ? SERIF : SANS}`;
      const size = parseInt(kind.font.match(/(\d+)px/)[1], 10);
      const lines = wrap(text, pen, kind.mark ? 170 : size * 9);
      const reach = kind.reach[Math.min(label.r ?? 0, kind.reach.length - 1)];
      const line = Math.round(size * 1.16);
      return {
        line, label, style, kind, lines, reach, order: kind.order * 10 + (label.r ?? 0),
        width: Math.max(...lines.map((l) => pen.measureText(l).width)) + (kind.mark ? 18 : 4),
        height: lines.length * line + 2,
        at: new THREE.Vector3(label.x, Math.max(label.y ?? 0, map.seaLevel), label.z),
        screen: new THREE.Vector3(), seen: false,
      };
    }).sort((a, b) => a.order - b.order);
  }

  update(camera, distance, width, height, now, moved) {
    this.layer.hidden = !this.shown;
    if (!this.shown) return;
    if (now > this.nextLayout && (moved || this.stale)) {
      this.nextLayout = now + LAYOUT_MS;
      this.stale = moved;
      this.#layout(camera, distance, width, height);
    } else if (moved) this.stale = true;
    const sharp = devicePixelRatio || 1;
    for (const [item, element] of this.active) {
      this.#project(item, camera, width, height);
      // On whole pixels of the screen, or the letters blur.
      const [x, y] = [Math.round(item.screen.x * sharp) / sharp, Math.round(item.screen.y * sharp) / sharp];
      element.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    }
  }

  #project(item, camera, width, height) {
    const s = item.screen.copy(item.at).project(camera);
    s.x = (s.x * 0.5 + 0.5) * width;
    s.y = (0.5 - s.y * 0.5) * height;
    return s;
  }

  #layout(camera, distance, width, height) {
    const placed = this.#chrome();
    const chosen = new Set();
    const eye = camera.position;
    for (const item of this.items) {
      if (chosen.size >= MOST) break;
      const { kind } = item;
      if (kind === KINDS.station && !this.stations) continue;
      const far = eye.distanceTo(item.at);
      if (far > item.reach * (this.active.has(item) ? 1.06 : 1)) continue;
      if (kind.from && distance < kind.from) continue;
      const s = this.#project(item, camera, width, height);
      if (s.z > 1 || s.x < -40 || s.y < 0 || s.x > width + 40 || s.y > height + 10) continue;
      const left = kind.mark ? s.x - 9 : s.x - item.width / 2;
      const rect = [left, s.y - item.height / 2, left + item.width, s.y + item.height / 2];
      if (rect[0] < 6 || rect[2] > width - 6 || rect[3] > height - 4) continue;       // cut off by the window
      const gap = kind.gap ?? 5;
      if (placed.some((r) => rect[0] - gap < r[2] && rect[2] + gap > r[0] && rect[1] - gap < r[3] && rect[3] + gap > r[1])) continue;
      if (this.#behindHill(eye, item.at, far)) continue;
      item.rect = rect;
      placed.push(rect);
      chosen.add(item);
    }
    for (const [item, element] of this.active) {
      if (chosen.has(item)) continue;
      this.active.delete(item);
      element.classList.remove('on');
      setTimeout(() => { element.remove(); this.spare.push(element); }, 260);
    }
    for (const item of chosen) if (!this.active.has(item)) this.active.set(item, this.#element(item));
  }

  // The parts of the page that lie over the map: no name is set under them.
  #chrome() {
    const found = [];
    for (const element of document.querySelectorAll('.band, .day, .day output, .tools, .imprint, .scale, .sheet:not([hidden])')) {
      const r = element.getBoundingClientRect();
      if (r.width) found.push([r.left, r.top, r.right, r.bottom]);
    }
    return found;
  }

  #behindHill(eye, at, far) {
    if (eye.y > 3500) return false;
    const steps = 18;
    for (let k = 2; k < steps; k++) {
      const t = k / steps;
      const y = eye.y + (at.y + 12 - eye.y) * t;
      if (y > this.terrain.root.yMax) continue;
      if (this.terrain.surface(eye.x + (at.x - eye.x) * t, eye.z + (at.z - eye.z) * t).y > y + 6 + far * 0.002) return true;
    }
    return false;
  }

  #element(item) {
    const element = this.spare.pop() ?? document.createElement('div');
    element.className = `label k-${item.style} r-${item.label.r ?? 0}`;
    element.innerHTML = item.kind.mark ? MARKS[item.kind.mark] : '';
    const text = document.createElement('span');
    item.lines.forEach((line, i) => { if (i) text.append(document.createElement('br')); text.append(line); });
    const [half, tall] = [Math.ceil(item.width / 2) + 1, Math.ceil((item.lines.length * item.line) / 2)];
    text.style.lineHeight = `${item.line}px`;
    text.style.top = `${-tall}px`;
    if (!item.kind.mark) { text.style.left = `${-half}px`; text.style.width = `${half * 2}px`; }
    element.append(text);
    this.layer.append(element);
    requestAnimationFrame(() => element.classList.add('on'));
    return element;
  }

  // The label under a point of the screen, if any.
  at(x, y) {
    if (!this.shown) return null;
    for (const item of this.active.keys()) {
      const left = item.kind.mark ? item.screen.x - 9 : item.screen.x - item.width / 2;
      if (x >= left - 3 && x <= left + item.width + 3 && Math.abs(y - item.screen.y) <= item.height / 2 + 3) return item.label;
    }
    return null;
  }
}

function wrap(text, pen, limit) {
  if (pen.measureText(text).width <= limit) return [text];
  const lines = [''];
  for (const word of text.split(' ')) {
    const next = lines.at(-1) ? `${lines.at(-1)} ${word}` : word;
    if (pen.measureText(next).width > limit && lines.at(-1)) lines.push(word);
    else lines[lines.length - 1] = next;
  }
  return lines;
}

const MARKS = {
  landmark: '<svg viewBox="0 0 14 14" aria-hidden="true"><path class="plate" d="M0 0h14v14H0z"/><path class="sign" d="M7 2 2 5.2h10zM3 6h1.6v4.4H3zm3.2 0h1.6v4.4H6.2zm3.2 0H11v4.4H9.4zM2 11h10v1.2H2z"/></svg>',
  station: '<svg viewBox="0 0 14 14" aria-hidden="true"><path class="plate" d="M0 0h14v14H0z"/><path class="sign" d="M2.4 11V3h2L7 7.6 9.6 3h2v8H9.8V6.2L7.6 10H6.4L4.2 6.2V11z"/></svg>',
  airport: '<svg viewBox="0 0 14 14" aria-hidden="true"><path class="plate" d="M0 0h14v14H0z"/><path class="sign" d="M7 1.6c.6 0 .9.7.9 1.5v2.3l4.3 2.7v1.2L7.9 8v2.4l1.3 1v.9L7 11.7l-2.2.6v-.9l1.3-1V8L1.8 9.3V8.1l4.3-2.7V3.1c0-.8.3-1.5.9-1.5z"/></svg>',
  peak: '<svg viewBox="0 0 14 14" aria-hidden="true"><path class="peak" d="M7 2.2 12.4 12H1.6z"/></svg>',
};
