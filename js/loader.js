// Work queue in front of the tile workers. Every frame the map says what it wants and how urgently; what is no longer
// wanted leaves the queue, and a download nobody has asked for in a while is stopped.
import { quality } from './config.js';

const GIVE_UP_AFTER = 45;      // frames without a request before a running download is stopped
const RETRY_MS = 6000;
const MAX_TRIES = 3;

export class Loader {
  constructor() {
    this.workers = Array.from({ length: quality.workers }, () => {
      const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => this.#finish(data);
      return worker;
    });
    this.waiting = new Map();
    this.running = new Map();
    this.byId = new Map();
    this.failed = new Map();
    this.done = [];
    this.ready = new Set();
    this.nextId = 1;
    this.frame = 0;
    this.finished = 0;
  }

  // Lower priority numbers go first. Returns false when the file is known to be missing.
  want(key, priority, job, onDone) {
    const failure = this.failed.get(key);
    if (failure) {
      if (failure.tries >= MAX_TRIES) return false;
      if (performance.now() - failure.at < RETRY_MS) return true;
    }
    const active = this.running.get(key);
    if (active) { active.seen = this.frame; return true; }
    if (this.ready.has(key)) return true;
    this.waiting.set(key, { key, priority, job, onDone, seen: this.frame });
    return true;
  }

  isMissing(key) {
    return (this.failed.get(key)?.tries ?? 0) >= MAX_TRIES;
  }

  // Called once a frame after all want() calls.
  flush() {
    for (const [key, entry] of this.waiting) if (entry.seen < this.frame) this.waiting.delete(key);
    for (const entry of this.running.values()) {
      if (this.frame - entry.seen > GIVE_UP_AFTER && !entry.stopped) {
        entry.stopped = true;
        this.workers[entry.worker].postMessage({ cancel: entry.id });
      }
    }
    this.#start();
    this.frame++;
  }

  // Sends the most urgent entries to the workers, as many as there is room for.
  #start() {
    const free = quality.requests - this.running.size;
    if (free <= 0 || !this.waiting.size) return;
    const next = [...this.waiting.values()].sort((a, b) => a.priority - b.priority).slice(0, free);
    for (const entry of next) {
      this.waiting.delete(entry.key);
      entry.id = this.nextId++;
      entry.worker = entry.id % this.workers.length;
      this.running.set(entry.key, entry);
      this.byId.set(entry.id, entry);
      this.workers[entry.worker].postMessage({ ...entry.job, id: entry.id });
    }
  }

  // Hands finished tiles to the page a few at a time, so that uploads never take a whole frame.
  deliver(budgetMs) {
    const start = performance.now();
    while (this.done.length && performance.now() - start < budgetMs) {
      const { entry, result } = this.done.shift();
      this.ready.delete(entry.key);
      entry.onDone(result);
      this.finished++;
    }
    return this.done.length;
  }

  get busy() {
    return this.waiting.size + this.running.size + this.done.length;
  }

  #finish({ id, result, error, aborted }) {
    const entry = this.byId.get(id);
    this.byId.delete(id);
    this.running.delete(entry.key);
    if (result) {
      this.failed.delete(entry.key);
      this.done.push({ entry, result });
      this.ready.add(entry.key);
    } else if (!aborted) {
      const tries = (this.failed.get(entry.key)?.tries ?? 0) + (error.startsWith('404') ? MAX_TRIES : 1);
      this.failed.set(entry.key, { tries, at: performance.now() });
      console.warn(`map: ${entry.key} not loaded: ${error}`);
    }
    this.#start();
  }
}
