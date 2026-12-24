// What is where: search over places and streets, and the names around a point.
import { dataUrl } from './config.js';
import { fetchGz } from './format.js';

const plain = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/ +/g, ' ').trim();
const KIND_WEIGHT = { island: 0, region: 0, town: 1, airport: 1, district: 2, water: 2, peak: 2, landmark: 2, park: 2, station: 3 };

// Metres. Of two streets that fit a search the longer one is more likely meant.
function lengthOf(line) {
  let sum = 0;
  for (let k = 0; k + 3 < line.length; k += 2) sum += Math.hypot(line[k + 2] - line[k], line[k + 3] - line[k + 1]);
  return sum;
}

export class Places {
  constructor(labels, stations) {
    this.labels = labels;
    this.streets = null;
    const seen = new Set();
    this.entries = [...labels, ...stations.map((s) => ({ ...s, k: 'station' }))].filter((l) => {
      const key = `${l.n}|${Math.round(l.x / 200)}|${Math.round(l.z / 200)}`;
      return !seen.has(key) && seen.add(key);
    }).map((l) => ({ name: l.n, key: plain(l.n), kind: l.k, x: l.x, z: l.z, in: l.in, weight: KIND_WEIGHT[l.k] ?? 3 }));
    this.areas = labels.filter((l) => l.k === 'district' || l.k === 'town' || l.k === 'airport');
    this.waters = labels.filter((l) => l.k === 'water');
  }

  // The street list is large, so it is read when somebody first searches or asks about a point.
  loadStreets() {
    this.reading ??= fetchGz(dataUrl('streets.json.gz'))
      .then((buffer) => {
        this.streets = JSON.parse(new TextDecoder().decode(buffer))
          .map(([name, x, z, line]) => ({ name, key: plain(name), kind: 'street', x, z, line, weight: 4 - Math.min(1.4, lengthOf(line) / 2500) }));
        return this.streets;
      })
      .catch((error) => { console.warn(`map: streets not loaded: ${error.message}`); this.streets = []; return this.streets; });
    return this.reading;
  }

  search(text, limit = 40) {
    const q = plain(text);
    if (!q) return [];
    const words = q.split(' ');
    const hits = [];
    const score = (entry) => {
      const { key } = entry;
      let s;
      if (key === q) s = 0;
      else if (key.startsWith(q)) s = 1;
      else if (key.includes(` ${q}`)) s = 2.5;
      else if (words.every((w) => key.startsWith(w) || key.includes(` ${w}`))) s = 4;
      else if (q.length > 2 && key.includes(q)) s = 6;
      else return;
      hits.push({ entry, s: s + entry.weight * 0.5 + key.length * 0.01 });
    };
    this.entries.forEach(score);
    this.streets?.forEach(score);
    return hits.sort((a, b) => a.s - b.s).slice(0, limit).map((h) => h.entry);
  }

  // The named area around a point, and the region it belongs to.
  areaAt(x, z, wet = false) {
    const nearest = (list, reach) => {
      let best = null;
      let least = reach;
      for (const l of list) {
        const d = Math.hypot(l.x - x, l.z - z);
        if (d < least) { least = d; best = l; }
      }
      return best;
    };
    if (wet) {
      const water = nearest(this.waters, 5000);
      if (water) return { name: water.n, in: water.in ?? '' };
    }
    const area = nearest(this.areas, 2600);
    if (area) return { name: area.n, in: area.in ?? '' };
    const any = nearest(this.labels, 9000);
    return any && !wet ? { name: any.in || any.n, in: '' } : { name: wet ? 'Open water' : 'Unnamed ground', in: '' };
  }

  streetAt(x, z, reach = 160) {
    let best = null;
    let least = reach * reach;
    for (const street of this.streets ?? []) {
      const p = street.line;
      for (let k = 0; k + 3 < p.length; k += 2) {
        const [ax, az, bx, bz] = [p[k], p[k + 1], p[k + 2], p[k + 3]];
        if (Math.min(ax, bx) > x + reach || Math.max(ax, bx) < x - reach || Math.min(az, bz) > z + reach || Math.max(az, bz) < z - reach) continue;
        const [dx, dz] = [bx - ax, bz - az];
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
        const d = (ax + dx * t - x) ** 2 + (az + dz * t - z) ** 2;
        if (d < least) { least = d; best = street; }
      }
    }
    return best;
  }
}
