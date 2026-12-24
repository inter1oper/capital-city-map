// The band, the sheets, search, the strip of the day and the small controls. Nothing here draws the map.
import { hourCss } from './sky.js';
import { NAMES_OF_KINDS } from './labels.js';

const $ = (id) => document.getElementById(id);
const CLOSE = '<button type="button" class="close" aria-label="Close"><svg viewBox="0 0 14 14" aria-hidden="true"><path d="M1.4 0 7 5.6 12.6 0 14 1.4 8.4 7l5.6 5.6-1.4 1.4L7 8.4 1.4 14 0 12.6 5.6 7 0 1.4z"/></svg></button>';
const FIRST_HOUR = 5;
const LAST_HOUR = 23;

export const LAYERS = [
  ['buildings', 'Buildings', true], ['trees', 'Trees', true], ['bridges', 'Bridges', true],
  ['labels', 'Names', true], ['transit', 'Metro and rail', false],
];

const make = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
};

export function createUi({ map, places, views, actions }) {
  const sheet = $('sheet');
  const body = $('sheet-body');
  const search = $('search');
  let panel = null;
  let noticeTimer = 0;

  // -- sheets ----------------------------------------------------------------------------------------------------

  function open(name, side, build) {
    panel = name;
    sheet.dataset.panel = name;
    sheet.dataset.side = side;
    sheet.style.left = name === 'results' && innerWidth > 760 ? `${search.getBoundingClientRect().left}px` : '';
    body.replaceChildren();
    body.innerHTML = name === 'results' ? '' : CLOSE;
    body.querySelector('.close')?.addEventListener('click', close);
    build(body);
    sheet.hidden = false;
    document.body.dataset.sheet = side;
    sheet.scrollTop = 0;
    for (const b of document.querySelectorAll('[data-panel][aria-expanded]')) b.setAttribute('aria-expanded', String(b.dataset.panel === name));
    search.setAttribute('aria-expanded', String(name === 'results'));
  }

  function close() {
    const was = panel;
    panel = null;
    sheet.hidden = true;
    delete document.body.dataset.sheet;
    for (const b of document.querySelectorAll('[data-panel][aria-expanded]')) {
      if (b.dataset.panel === was && sheet.contains(document.activeElement)) b.focus();
      b.setAttribute('aria-expanded', 'false');
    }
    search.setAttribute('aria-expanded', 'false');
    search.removeAttribute('aria-activedescendant');
    if (was === 'place') actions.clearPlace();
  }

  function rows(list, { large = false, onPick }) {
    const ul = make('ul', undefined, large ? 'rows large' : 'rows');
    for (const item of list) {
      const li = make('li');
      const button = make('button');
      button.type = 'button';
      button.append(make('span', item.name));
      if (item.note) button.append(make('small', item.note));
      button.addEventListener('click', () => onPick(item));
      li.append(button);
      ul.append(li);
    }
    return ul;
  }

  const panels = {
    places(target) {
      target.append(make('h2', 'Places'));
      const pick = (item) => actions.goTo(item);
      const group = (title, kinds, large) => {
        const found = places.entries.filter((e) => kinds.includes(e.kind));
        const names = new Set();
        const list = found.filter((e) => !names.has(e.name) && names.add(e.name)).sort((a, b) => a.name.localeCompare(b.name));
        if (!list.length) return;
        if (title) target.append(make('h3', title));
        target.append(rows(list.map((e) => ({ ...e, note: !large && e.in !== e.name ? e.in : '' })), { large, onPick: pick }));
      };
      group('', ['island', 'region'], true);
      group('Towns', ['town']);
      group('Airports', ['airport']);
      group('Peaks', ['peak']);
      group('Landmarks', ['landmark']);
    },
    views(target) {
      target.append(make('h2', 'Views'), make('p', 'Places the game team keeps coming back to.', 'quiet'));
      if (!views.length) target.append(make('p', 'No views in this build.', 'empty'));
      target.append(rows([...views].sort((a, b) => a.n.localeCompare(b.n)).map((v) => ({ ...v, name: v.n })), { onPick: actions.goToView }));
    },
    layers(target) {
      target.append(make('h2', 'Layers'));
      const box = make('div', undefined, 'switches');
      for (const [key, title] of LAYERS) {
        const label = make('label', title);
        const input = make('input');
        input.type = 'checkbox';
        input.setAttribute('role', 'switch');
        input.checked = actions.layer(key);
        input.addEventListener('change', () => actions.setLayer(key, input.checked));
        label.append(input);
        box.append(label);
      }
      target.append(box);
    },
    help(target) {
      target.append(make('h2', 'Keys and gestures'));
      const dl = make('dl', undefined, 'keys');
      const lines = matchMedia('(pointer: coarse)').matches
        ? [['One finger', 'move'], ['Pinch', 'zoom, and turn'], ['Two fingers up or down', 'tilt'], ['Tap', 'what is here'], ['Double tap', 'go closer']]
        : [['Drag', 'move'], ['Wheel or pinch', 'zoom to the cursor'], ['Right-drag or Ctrl-drag', 'turn and tilt'], ['Click', 'what is here'], ['Double-click', 'go closer'],
          ['Arrows or W A S D', 'move'], ['Q and E', 'turn'], ['Shift and arrows', 'turn and tilt'], ['+ and \u2212', 'zoom'], ['N', 'north up'], ['P', 'look straight down'],
          ['F', 'fly: W A S D to move, E and Q to rise and sink, drag to look, Shift for speed'], ['/', 'search'], ['Esc', 'close, or stop flying']];
      for (const [key, does] of lines) dl.append(make('dt', key), make('dd', does));
      target.append(dl);
      if (map.attribution?.length) target.append(make('h3', 'Sources'), ...map.attribution.map((line) => make('p', line, 'quiet')));
    },
  };

  for (const button of document.querySelectorAll('[data-panel][aria-expanded]')) {
    button.addEventListener('click', () => {
      const name = button.dataset.panel;
      if (panel === name) close();
      else open(name, 'right', panels[name]);
    });
  }

  // -- what is here ----------------------------------------------------------------------------------------------

  function showPlace({ name, within, street, y, wet, at }) {
    open('place', 'left', (target) => {
      target.append(make('h2', name));
      if (within) target.append(make('p', within, 'quiet'));
      const dl = make('dl', undefined, 'facts');
      const fact = (key, value) => { const dd = make('dd', value); dl.append(make('dt', key), dd); return dd; };
      const streetCell = street === undefined ? null : fact('Street', street);
      fact(wet ? 'Water level' : 'Height', `${y.toFixed(1)} m (${Math.round(y * 3.28084)} ft)`);
      fact('Game position', at);
      const act = make('div', undefined, 'act');
      const copyButton = make('button', 'Copy position');
      copyButton.type = 'button';
      copyButton.addEventListener('click', async () => {
        copyButton.textContent = await copy(at) ? 'Copied' : 'Copying is blocked';
        setTimeout(() => { copyButton.textContent = 'Copy position'; }, 1600);
      });
      const closer = make('button', 'Go closer');
      closer.type = 'button';
      closer.addEventListener('click', actions.closer);
      act.append(copyButton, closer);
      target.append(dl, act);
      showPlace.street = (text) => { if (streetCell) streetCell.textContent = text; };
    });
  }

  // -- search ----------------------------------------------------------------------------------------------------

  let results = [];
  let chosen = -1;

  function showResults() {
    const text = search.value.trim();
    if (!text) { if (panel === 'results') close(); return; }
    results = places.search(text).map((entry) => {
      const area = entry.kind === 'street' ? places.areaAt(entry.x, entry.z) : null;
      const note = area ? area.name : [NAMES_OF_KINDS[entry.kind], entry.in !== entry.name && entry.in].filter(Boolean).join(', ');
      return { ...entry, note };
    });
    const once = new Set();
    results = results.filter((r) => !once.has(r.name + r.note) && once.add(r.name + r.note)).slice(0, 12);
    chosen = results.length ? 0 : -1;
    open('results', 'left', (target) => {
      const ul = make('ul', undefined, 'rows');
      ul.id = 'results';
      ul.setAttribute('role', 'listbox');
      ul.setAttribute('aria-label', 'Results');
      results.forEach((entry, i) => {
        const li = make('li');
        li.id = `result-${i}`;
        li.setAttribute('role', 'option');
        li.append(make('span', entry.name), make('small', entry.note));
        li.addEventListener('pointerdown', (e) => e.preventDefault());
        li.addEventListener('click', () => pick(entry));
        ul.append(li);
      });
      target.append(ul);
      if (!results.length) target.append(make('p', places.streets ? `Nothing is called \u201c${text}\u201d.` : 'Reading the street list.', 'empty'));
    });
    mark();
  }

  function mark() {
    [...sheet.querySelectorAll('[role="option"]')].forEach((li, i) => {
      li.setAttribute('aria-selected', String(i === chosen));
      if (i === chosen) li.scrollIntoView({ block: 'nearest' });
    });
    if (chosen >= 0) search.setAttribute('aria-activedescendant', `result-${chosen}`);
    else search.removeAttribute('aria-activedescendant');
  }

  function pick(entry) {
    search.value = entry.name;
    search.blur();
    close();
    actions.goTo(entry);
  }

  search.addEventListener('focus', () => {
    if (!places.streets) places.loadStreets().then(() => { if (document.activeElement === search) showResults(); });
    if (search.value) { search.select(); showResults(); }
  });
  search.addEventListener('input', showResults);
  search.addEventListener('blur', () => { if (panel === 'results') close(); });
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length) chosen = (chosen + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length;
      mark();
    } else if (e.key === 'Enter' && results[chosen]) pick(results[chosen]);
    else if (e.key === 'Escape') { e.stopPropagation(); search.value = ''; search.blur(); $('stage').focus(); }
  });

  // -- the day ---------------------------------------------------------------------------------------------------

  const strip = $('day-strip');
  strip.width = 180;
  const pen = strip.getContext('2d');
  for (let i = 0; i < strip.width; i++) {
    pen.fillStyle = hourCss(FIRST_HOUR + (i / (strip.width - 1)) * (LAST_HOUR - FIRST_HOUR));
    pen.fillRect(i, 0, 1, 1);
  }
  const hourInput = $('hour');
  const hourTab = $('hour-tab');
  const clock = (h) => {
    const minutes = Math.round(h * 12) * 5;
    const [hh, mm] = [Math.floor(minutes / 60) % 24, minutes % 60];
    return `${hh % 12 || 12}:${String(mm).padStart(2, '0')} ${hh < 12 ? 'am' : 'pm'}`;
  };
  function showHour(h) {
    hourInput.value = h;
    hourInput.setAttribute('aria-valuetext', clock(h));
    hourTab.textContent = clock(h);
    hourTab.style.left = `clamp(42px, ${((h - FIRST_HOUR) / (LAST_HOUR - FIRST_HOUR) * 100).toFixed(2)}%, calc(100% - 42px))`;
  }
  hourInput.addEventListener('input', () => actions.setTime(Number(hourInput.value)));
  const drag = (e) => {
    if (e.type === 'pointerdown') { e.currentTarget.setPointerCapture(e.pointerId); e.preventDefault(); }
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    actions.setTime(FIRST_HOUR + Math.min(1, Math.max(0, e.clientX / innerWidth)) * (LAST_HOUR - FIRST_HOUR));
  };
  for (const target of [strip, hourTab]) {
    target.addEventListener('pointerdown', drag);
    target.addEventListener('pointermove', drag);
  }

  // -- tools -----------------------------------------------------------------------------------------------------

  $('compass').addEventListener('click', actions.north);
  $('plan').addEventListener('click', actions.togglePlan);
  $('fly').addEventListener('click', actions.toggleFly);
  $('closer').addEventListener('click', () => actions.zoom(0.5));
  $('farther').addEventListener('click', () => actions.zoom(2));
  $('share').addEventListener('click', async () => {
    const url = actions.link();
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      try { await navigator.share({ title: document.title, url }); } catch { /* the person closed the share sheet */ }
      return;
    }
    notice(await copy(url) ? 'Link to this view copied' : 'The link to this view is in the address bar');
  });

  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target === search) return;
    if (e.key === '/') { e.preventDefault(); search.focus(); }
    else if (e.key === 'Escape') { if (panel) close(); else actions.stopFlying(); }
    else if (e.key === 'n' || e.key === 'N') actions.north();
    else if (e.key === 'p' || e.key === 'P') actions.togglePlan();
    else if (e.key === 'f' || e.key === 'F') actions.toggleFly();
  });

  // -- colophon --------------------------------------------------------------------------------------------------

  const built = new Date(map.built);
  const date = Number.isNaN(built.getTime()) ? map.built : built.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  $('updated').textContent = `Updated ${date}, build ${map.commit}.`;
  $('attribution').textContent = (map.attribution ?? []).join('. ').replace(/\.\./g, '.');

  function notice(text, stays = false) {
    clearTimeout(noticeTimer);
    $('notice').textContent = text;
    $('notice').hidden = false;
    if (!stays) noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 2600);
  }

  let shownScale = '';
  return {
    showPlace, showHour, notice, close,
    setStreet: (text) => { if (panel === 'place') showPlace.street?.(text); },
    refreshLayers: () => { if (panel === 'layers') open('layers', 'right', panels.layers); },
    showMode({ plan, flying }) {
      $('plan').setAttribute('aria-pressed', String(plan));
      $('plan').querySelector('span').textContent = plan ? '3D' : '2D';
      $('plan').setAttribute('aria-label', plan ? 'Back to 3D' : 'Look straight down');
      $('plan').title = plan ? 'Back to 3D (P)' : 'Look straight down (P)';
      $('fly').setAttribute('aria-pressed', String(flying));
    },
    showView(heading, metresPerPixel) {
      $('needle').setAttribute('transform', `rotate(${(-heading).toFixed(1)} 20 20)`);
      let length = 10 ** Math.floor(Math.log10(metresPerPixel * 120));
      for (const m of [5, 2]) if (length * m <= metresPerPixel * 120) { length *= m; break; }
      const text = length >= 1000 ? `${length / 1000} km` : `${length} m`;
      if (text !== shownScale) { $('scale-text').textContent = text; shownScale = text; }
      $('scale-bar').style.width = `${Math.round(length / metresPerPixel)}px`;
    },
  };
}

export async function copy(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.append(area);
    area.select();
    let done = false;
    try { done = document.execCommand('copy'); } catch { done = false; }
    area.remove();
    return done;
  }
}
