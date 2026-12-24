// Starts the map, runs the frame loop and ties the page to the scene.
import * as THREE from '../vendor/three/three.module.js';
import { FOV, dataUrl, quality, reducedMotion, setBuild } from './config.js';
import { Loader } from './loader.js';
import { shared } from './shaders.js';
import { createNoise, createSky, setHour } from './sky.js';
import { Terrain } from './terrain.js';
import { Buildings } from './buildings.js';
import { Trees } from './trees.js';
import { createDecks, createLine, createTransit, setLineViewport } from './lines.js';
import { Shadow } from './shadow.js';
import { Picker } from './pick.js';
import { Controls } from './controls.js';
import { Labels } from './labels.js';
import { Places } from './places.js';
import { createUi, LAYERS } from './ui.js';

const START = { x: 3000, z: -6900, distance: 3700, heading: 62, tilt: 17, hour: 17.3 };
const NEAREST_WAIT = 700;         // ms the title stays at least, so that it does not flash
const LONGEST_WAIT = 6000;        // ms after which the map shows itself with what it has

const $ = (id) => document.getElementById(id);

async function readJson(path, fallback, options) {
  try {
    const res = await fetch(dataUrl(path), options);
    if (!res.ok) throw new Error(`${res.status}`);
    return await res.json();
  } catch (error) {
    if (fallback === undefined) throw error;
    console.warn(`map: ${path} not loaded: ${error.message}`);
    return fallback;
  }
}

function fail(text) {
  $('cover').classList.add('failed');
  $('cover-text').textContent = text;
}

const progress = (share, text) => {
  $('progress').value = Math.max($('progress').value, share);
  if (text) $('cover-text').textContent = text;
};

async function start() {
  const probe = document.createElement('canvas').getContext('webgl2');
  if (!probe || typeof DecompressionStream === 'undefined') {
    fail('This browser cannot draw the map. It needs WebGL 2: use a current version of Chrome, Edge, Firefox or Safari, and switch on graphics acceleration.');
    return;
  }
  probe.getExtension('WEBGL_lose_context')?.loseContext();

  let map;
  try {
    map = await readJson('map.json', undefined, { cache: 'no-cache' });
  } catch {
    fail('The map data is missing. If you run the page yourself, export the data into the data folder beside it and reload.');
    return;
  }
  if (map.format !== 1) {
    fail('This page is older than the map data. Reload the page without its cache.');
    return;
  }
  setBuild(map.built ?? '');
  progress(0.08, 'Reading the names');
  const [labels, transit, views] = await Promise.all([
    readJson('labels.json', []), readJson('transit.json', { lines: [], stations: [] }), readJson('views.json', []),
  ]);
  progress(0.16, 'Surveying the ground');
  run(map, labels, transit, views);
}

function run(map, labels, transit, views) {
  const began = performance.now();
  const stage = $('stage');
  const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', alpha: false, stencil: false });
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;      // the shaders write display colours themselves
  renderer.sortObjects = true;
  renderer.info.autoReset = false;
  stage.append(renderer.domElement);

  const scene = new THREE.Scene();
  scene.matrixWorldAutoUpdate = false;
  const camera = new THREE.PerspectiveCamera(FOV, 1, 1, 500000);
  camera.rotation.order = 'YXZ';
  shared.uNoise.value = createNoise();
  shared.uSeaLevel.value = map.seaLevel;

  const loader = new Loader();
  const sky = createSky(camera);
  scene.add(sky.group);
  const terrain = new Terrain(map, loader, scene, Math.min(8, renderer.capabilities.getMaxAnisotropy()));
  const buildings = new Buildings(map, loader, scene);
  const trees = new Trees(map, loader, scene);
  const transitGroup = createTransit(scene, transit);
  const shadow = new Shadow(renderer, terrain, buildings, trees);
  const picker = new Picker(renderer, camera);
  const controls = new Controls(camera, stage, terrain, map.world);
  const places = new Places(labels, transit.stations);
  const names = new Labels($('labels'), labels, transit.stations, terrain, map);
  let decks = null;
  createDecks(scene).then((d) => { decks = d; d.group.visible = layers.bridges; shadow.decks = d; shadow.stale = true; wake(); })
    .catch((error) => console.warn(`map: bridges not loaded: ${error.message}`));

  // -- state of the page -----------------------------------------------------------------------------------------

  const layers = Object.fromEntries(LAYERS.map(([key, , on]) => [key, on]));
  let hour = START.hour;
  let pin = null;
  let streetLine = null;
  let lastWake = performance.now();
  const wake = () => { lastWake = performance.now(); };

  function setTime(h) {
    hour = Math.min(23, Math.max(5, h));
    const look = setHour(hour);
    document.documentElement.toggleAttribute('data-night', look.night > 0.6);
    ui?.showHour(hour);
    shadow.stale = true;
    wake();
    queueHash();
  }

  function setLayer(name, on) {
    if (!(name in layers)) return;
    layers[name] = Boolean(on);
    buildings.shown = layers.buildings;
    trees.shown = layers.trees;
    names.shown = layers.labels;
    names.stations = layers.transit;
    names.stale = true;
    transitGroup.visible = layers.transit;
    if (decks) decks.group.visible = layers.bridges;
    shadow.stale = true;
    wake();
    queueHash();
  }

  // -- link to the view -----------------------------------------------------------------------------------------

  let hashTimer = 0;
  function writeHash() {
    clearTimeout(hashTimer);
    hashTimer = 0;
    const on = LAYERS.filter(([key]) => layers[key]).map(([key]) => key);
    const parts = [
      `x=${Math.round(controls.x)}`, `z=${Math.round(controls.z)}`, `d=${Math.round(controls.distance)}`,
      `h=${Math.round(controls.heading)}`, `t=${Math.round(controls.tilt)}`, `time=${hour.toFixed(2)}`,
    ];
    if (controls.planOn) parts.push('plan=1');
    if (LAYERS.some(([key, , first]) => layers[key] !== first)) parts.push(`layers=${on.join('.')}`);
    history.replaceState(null, '', `#${parts.join('&')}`);
    return location.href;
  }
  function queueHash() {
    if (!hashTimer && ready) hashTimer = setTimeout(() => (controls.flight ? (hashTimer = 0, queueHash()) : writeHash()), 500);
  }
  function readHash() {
    const p = new URLSearchParams(location.hash.slice(1));
    const number = (key, fallback) => (p.has(key) && Number.isFinite(Number(p.get(key))) ? Number(p.get(key)) : fallback);
    controls.flyTo(number('x', START.x), number('z', START.z), number('d', START.distance), number('h', START.heading), number('t', START.tilt), true);
    controls.planOn = p.get('plan') === '1';
    controls.plan = controls.planOn ? 1 : 0;
    if (p.has('layers')) {
      const on = p.get('layers').split('.');
      for (const [key] of LAYERS) setLayer(key, on.includes(key));
    }
    setTime(number('time', START.hour));
    ui?.showMode({ plan: controls.planOn, flying: false });
  }

  // -- actions ---------------------------------------------------------------------------------------------------

  const REACH = { island: 11000, region: 11000, town: 2600, airport: 4200, water: 6500, peak: 3600, district: 1900, park: 1700, landmark: 760, station: 700 };

  function goTo(entry) {
    clearStreet();
    if (entry.kind === 'street') { goToStreet(entry); return; }
    controls.setPlan(controls.planOn);
    controls.flyTo(entry.x, entry.z, REACH[entry.kind] ?? 1800, controls.heading, 42);
    if (['landmark', 'station', 'park', 'peak'].includes(entry.kind)) setPin(entry.x, entry.z);
    else setPin(null);
    wake();
  }

  function goToStreet(street) {
    const { line } = street;
    let [x0, x1, z0, z1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let k = 0; k < line.length; k += 2) {
      x0 = Math.min(x0, line[k]); x1 = Math.max(x1, line[k]);
      z0 = Math.min(z0, line[k + 1]); z1 = Math.max(z1, line[k + 1]);
    }
    setPin(null);
    showStreet(street);
    controls.flyTo((x0 + x1) / 2, (z0 + z1) / 2, Math.min(24000, Math.max(560, Math.hypot(x1 - x0, z1 - z0) * 1.7)), controls.heading, 52);
    wake();
  }

  let shownStreet = null;
  function showStreet(street) {
    shownStreet = street;
    drawStreet();
  }
  function drawStreet() {
    if (streetLine) { scene.remove(streetLine); streetLine.geometry.dispose(); streetLine.material.dispose(); streetLine = null; }
    if (!shownStreet) return;
    const path = [];
    const { line } = shownStreet;
    for (let k = 0; k + 1 < line.length; k += 2) {
      const [ax, az, bx, bz] = [line[k], line[k + 1], line[k + 2] ?? line[k], line[k + 3] ?? line[k + 1]];
      const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / 14));
      for (let s = 0; s < (k + 3 < line.length ? steps : 1); s++) {
        const [x, z] = [ax + (bx - ax) * s / steps, az + (bz - az) * s / steps];
        path.push([x, terrain.surface(x, z).y + 1.2, z]);
      }
    }
    streetLine = createLine([path], { colour: '#f49fb6', edge: '#000000', width: 7, least: 9 });
    scene.add(streetLine);
    drawStreet.level = terrain.loaded.size;
  }
  function clearStreet() { shownStreet = null; drawStreet(); }

  function goToView(view) {
    clearStreet();
    setPin(null);
    const ground = terrain.surface(view.x, view.z).y;
    const above = view.y - ground;
    const heading = ((view.yaw % 360) + 360) % 360;
    const [s, c] = [Math.sin(heading * Math.PI / 180), Math.cos(heading * Math.PI / 180)];
    if (above > 90 && view.pitch < -4) {
      const flat = above / Math.tan(-view.pitch * Math.PI / 180);
      controls.flyTo(view.x + s * flat, view.z - c * flat, Math.hypot(flat, above), heading, -view.pitch);
    } else {
      // Poses at eye level: the same direction from above the roofs, a hundred metres further back.
      const ahead = 120 + Math.max(above, 0) * 1.5;
      controls.flyTo(view.x + s * ahead, view.z - c * ahead, 230 + Math.max(above, 0) * 2.5, heading, 17);
    }
    wake();
  }

  // On the ground, or at a height of its own on a building.
  function setPin(x, z, y = null) {
    pin = x === null ? null : new THREE.Vector3(x, y ?? terrain.surface(x, z).y, z);
    if (pin) pin.onGround = y === null;
    $('pin').hidden = !pin;
  }

  async function showPoint(hit, label = null, solid = false) {
    clearStreet();
    const spot = terrain.surface(hit.x, hit.z);
    setPin(hit.x, hit.z, solid ? hit.y : null);
    const area = places.areaAt(hit.x, hit.z, spot.wet);
    const { y } = spot;
    const at = `${hit.x.toFixed(1)} ${y.toFixed(1)} ${hit.z.toFixed(1)}`;
    ui.showPlace({
      name: label?.n ?? area.name,
      within: label ? (label.in && label.in !== label.n ? label.in : '') : (area.in && area.in !== area.name ? area.in : ''),
      street: spot.wet ? undefined : 'Looking it up', y, wet: spot.wet, at,
    });
    wake();
    if (spot.wet) return;
    await places.loadStreets();
    const street = places.streetAt(hit.x, hit.z);
    ui.setStreet(street ? street.name : 'None within 160 m');
  }

  const actions = {
    goTo, goToView, setTime, setLayer,
    layer: (key) => layers[key],
    clearPlace: () => setPin(null),
    closer: () => { if (pin) controls.flyTo(pin.x, pin.z, Math.max(260, controls.distance * 0.35)); wake(); },
    north: () => { controls.north(); wake(); },
    togglePlan: () => { controls.setPlan(!controls.planOn); wake(); queueHash(); },
    toggleFly: () => { controls.setFlying(!controls.flying); if (controls.flying) ui.notice('W A S D to fly, drag to look, Esc to stop'); wake(); },
    stopFlying: () => { controls.setFlying(false); clearStreet(); setPin(null); wake(); },
    zoom: (factor) => { controls.zoomBy(factor); wake(); },
    link: writeHash,
  };
  let ready = false;
  const ui = createUi({ map, places, views, actions });
  controls.onMode = () => { ui.showMode({ plan: controls.planOn, flying: controls.flying }); wake(); };
  controls.solidAt = (x, y) => {
    const meshes = [...buildings.group.children, ...(decks?.group.children ?? [])].filter((mesh) => mesh.visible && mesh.parent.visible);
    return shared.uUpright.value < 0.5 ? null : picker.at(x, y, stage.clientWidth, stage.clientHeight, meshes);
  };
  controls.onClick = (hit, x, y) => {
    const label = names.at(x, y);
    if (label) showPoint(new THREE.Vector3(label.x, 0, label.z), label);
    else if (hit) showPoint(hit.point, null, hit.solid);
  };
  stage.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse' && !e.buttons) stage.classList.toggle('on-label', Boolean(names.at(e.clientX, e.clientY)));
  });
  addEventListener('hashchange', () => { readHash(); wake(); });
  for (const type of ['pointerdown', 'pointermove', 'wheel', 'keydown']) addEventListener(type, wake, { passive: true });

  // -- size and sharpness ----------------------------------------------------------------------------------------

  let sharpness = Math.min(devicePixelRatio || 1, quality.pixelRatio);
  let sharpest = sharpness;
  function resize() {
    const finest = Math.min(devicePixelRatio || 1, quality.pixelRatio);      // changes with the browser's zoom and the screen
    if (finest !== sharpest) sharpness = sharpest = finest;
    const [w, h] = [stage.clientWidth || innerWidth, stage.clientHeight || innerHeight];
    renderer.setPixelRatio(sharpness);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    setLineViewport(w, h);
    names.stale = true;
    wake();
  }
  addEventListener('resize', resize);

  // Keeps to 60 frames a second by lowering the resolution, and raises it again when there is room.
  const times = [];
  let slowFor = 0;
  let fastFor = 0;
  function adapt(ms) {
    times.push(ms);
    if (times.length > 90) times.shift();
    if (loader.busy || times.length < 40) return;
    const mean = times.reduce((a, b) => a + b, 0) / times.length;
    slowFor = mean > 21 ? slowFor + 1 : 0;
    fastFor = mean < 13.5 ? fastFor + 1 : 0;
    const next = slowFor > 40 ? Math.max(0.8, sharpness * 0.85) : fastFor > 240 ? Math.min(sharpest, sharpness * 1.12) : sharpness;
    if (next === sharpness) return;
    sharpness = next;
    times.length = slowFor = fastFor = 0;
    resize();
  }

  // -- frame -----------------------------------------------------------------------------------------------------

  const frustum = new THREE.Frustum();
  const matrix = new THREE.Matrix4();
  let last = performance.now();
  let skipped = false;
  let frameMs = 0;
  let cpuMs = 0;

  function frame(now) {
    requestAnimationFrame(frame);
    const gap = now - last;
    // Nothing moves but the water: half the frames do, and none at all when motion is not wanted.
    const idle = now - lastWake > 2500 && !loader.busy && !controls.flight && !terrain.moving && !buildings.moving;
    if (idle && (reducedMotion.matches || (skipped = !skipped))) { if (reducedMotion.matches) last = now; return; }
    last = now;
    const dt = Math.min(gap / 1000, 0.1);
    const t0 = performance.now();
    const moved = controls.update(dt);
    if (moved) { wake(); queueHash(); }
    if (!reducedMotion.matches) shared.uTime.value += dt;
    draw(dt, now, moved);
    cpuMs += (performance.now() - t0 - cpuMs) * 0.08;
    if (!idle && gap < 90) { frameMs += (gap - frameMs) * 0.05; adapt(gap); }
  }

  function draw(dt, now, moved) {
    const eye = camera.position;
    const above = Math.max(eye.y - terrain.surface(eye.x, eye.z).y, 3);
    camera.near = Math.min(Math.max(above * 0.1, 0.8), 900);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(matrix);
    shared.uEye.value.copy(eye);
    shared.uRelief.value = 1 + Math.min(1.9, Math.max(0, (above - 2500) / 14000));
    const upright = 1 - controls.plan * 0.97;
    if (upright !== shared.uUpright.value) shadow.stale = true;
    shared.uUpright.value = upright;
    shared.uTreesOn.value = layers.trees ? upright : 0;
    terrain.moving = buildings.moving = false;
    const height = stage.clientHeight;
    terrain.update(eye, frustum, height, dt, !ready);
    buildings.update(eye, frustum, dt);
    trees.update(eye, frustum);
    loader.flush();
    const left = loader.deliver(ready ? 5 : 14);
    if (left) wake();
    sky.update();
    shadow.update(controls, eye);
    renderer.info.reset();
    renderer.render(scene, camera);
    names.update(camera, controls.distance, stage.clientWidth, height, now, moved || !ready);
    const perPixel = 2 * Math.tan(FOV * Math.PI / 360) * (controls.flying ? above : controls.distance) / height;
    ui.showView(controls.bearing, perPixel);
    if (pin) {
      if (terrain.changed && pin.onGround) pin.y = terrain.surface(pin.x, pin.z).y;
      const s = pin.clone().project(camera);
      $('pin').style.transform = `translate3d(${((s.x * 0.5 + 0.5) * stage.clientWidth).toFixed(1)}px, ${((0.5 - s.y * 0.5) * height).toFixed(1)}px, 0)`;
      $('pin').style.visibility = s.z < 1 ? '' : 'hidden';
    }
    if (shownStreet && terrain.changed && !loader.busy) drawStreet();
    if (terrain.changed) names.stale = true;
    if (!loader.busy) terrain.changed = false;
    if (!ready) opening(now, dt);
  }

  let most = 1;
  let drawnFor = 0;       // ms; a tab in the background draws nothing and must not open half loaded
  function opening(now, dt) {
    drawnFor += dt * 1000;
    const waiting = terrain.pending + buildings.pending + trees.pending * 0.5;
    most = Math.max(most, loader.finished + loader.busy);
    const share = loader.finished / most;
    progress(0.16 + 0.84 * share, `Surveying the ground, ${loader.finished} of ${most} sheets`);
    const enough = terrain.root.data && waiting === 0 && !loader.busy;
    const waited = now - began;
    if (!terrain.root.data && loader.isMissing(terrain.root.key)) { fail('The ground of the map is missing from this build.'); return; }
    if ((enough && waited > NEAREST_WAIT) || (drawnFor > LONGEST_WAIT && terrain.root.data)) {
      ready = true;
      api.ready = true;
      progress(1);
      document.body.dataset.state = 'ready';
      times.length = 0;
      wake();
      setTimeout(() => $('cover').remove(), 1100);
    }
  }

  renderer.domElement.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    writeHash();
    ui.notice('The graphics card dropped the map. It comes back as soon as the card is free.', true);
  });
  // The tiles' pictures are not kept in memory, so the view is loaded again from its link.
  renderer.domElement.addEventListener('webglcontextrestored', () => location.reload());

  const api = {
    ready: false,
    stats: () => ({
      frameMs: Math.round(frameMs * 100) / 100, cpuMs: Math.round(cpuMs * 100) / 100, sharpness: Math.round(sharpness * 100) / 100,
      draws: renderer.info.render.calls, triangles: renderer.info.render.triangles,
      tiles: terrain.loaded.size, tilesShown: terrain.visible.length,
      buildingTiles: buildings.near.tiles.size, farBuildingTiles: buildings.far.tiles.size, treeTiles: trees.tiles.size,
      geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures,
      buildingMB: Math.round(buildings.bytes / 1e5) / 10, heapMB: performance.memory ? Math.round(performance.memory.usedJSHeapSize / 1e6) : null,
      waiting: loader.busy, labels: names.active.size,
      view: { x: controls.x, z: controls.z, y: controls.y, distance: controls.distance, heading: controls.heading, tilt: controls.tilt, eye: camera.position.toArray() },
    }),
    flyTo: (x, z, distance, heading, tilt, instant) => { controls.flyTo(x, z, distance, heading, tilt, instant); wake(); },
    setTime, setLayer,
    parts: { terrain, buildings, trees, loader, controls, shadow, renderer, camera },
    // Draws one frame at once, for tests in a tab whose frame loop is paused.
    step: (dt = 0.016) => { const now = performance.now(); controls.update(dt); shared.uTime.value += dt; draw(dt, now, true); },
  };
  window.__map = api;

  resize();
  readHash();
  requestAnimationFrame(frame);
}

start().catch((error) => { console.error(error); fail('The map could not start. Reload the page; if it stays like this, the browser console says why.'); });
