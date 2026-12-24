// Limits per device class. A phone gets fewer trees, smaller shadow maps and a smaller tile store.
const small = Math.min(screen.width, screen.height) < 700;
const touch = matchMedia('(pointer: coarse)').matches;

export const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

export const quality = small && touch
  ? {
    phone: true, pixelRatio: 2, workers: 2, requests: 6, tileStore: 110, meshStep: 2, texelsPerPixel: 2.0,
    buildingRange: 2300, buildingStore: 26, treeRange: 1300, treesPerTile: 2600, shadowMap: 1024, farRange: 16000,
  }
  : {
    phone: false, pixelRatio: 2, workers: 3, requests: 12, tileStore: 260, meshStep: 1, texelsPerPixel: 1.25,
    buildingRange: 4300, buildingStore: 90, treeRange: 2700, treesPerTile: 9000, shadowMap: 2048, farRange: 26000,
  };

let build = '';

// Address of an exported file. The build is part of it, so that after an update a browser never mixes the tiles it has
// kept with new ones.
export const dataUrl = (path) => new URL(`./data/${path}${build && `?${build}`}`, document.baseURI).href;
export const setBuild = (name) => { build = encodeURIComponent(name); };

export const FOV = 38;
// Far enough to see the whole world, 52 km by 39 km, in a window of any shape.
export const maxDistance = () => Math.max(67000, 82000 * innerHeight / innerWidth);
export const MIN_DISTANCE = 70;
