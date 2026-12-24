// Moving the map: drag, wheel, pinch, keys, and flights. The camera hangs on a point on the ground (x, z), at a
// distance, a heading (degrees, 0 north, clockwise) and a tilt (degrees above the horizon, 90 looks straight down).
import * as THREE from '../vendor/three/three.module.js';
import { MIN_DISTANCE, maxDistance, reducedMotion } from './config.js';

const RAD = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const turnTo = (from, to) => ((to - from + 540) % 360) - 180;

export class Controls {
  constructor(camera, element, terrain, world) {
    Object.assign(this, { camera, element, terrain, world });
    this.x = 4600; this.z = -7300; this.y = 0;
    this.distance = 9000; this.heading = 0; this.tilt = 45;
    this.plan = 0;                // 0: 3D, 1: straight down, animated
    this.planOn = false;
    this.flying = false;
    this.flight = null;
    this.drift = new THREE.Vector2();
    this.zoomLeft = 0;            // zoom still to do, as the logarithm of the factor
    this.zoomAt = null;
    this.keys = new Set();
    this.pointers = new Map();
    this.onClick = null;
    this.solidAt = null;          // (x, y) => the point of a building or bridge under these pixels, or null
    this.onMode = null;
    this.ray = new THREE.Raycaster();
    this.eye = new THREE.Vector3();
    this.look = { heading: 0, tilt: 0 };
    this.#listen();
  }

  // -- state -----------------------------------------------------------------------------------------------------

  leastTilt() {
    return clamp(4 + (this.distance - 2000) / 1400, 4, 38);
  }

  place() {
    const { camera } = this;
    if (this.flying) {
      camera.position.copy(this.eye);
      camera.rotation.set(-this.look.tilt * RAD, -this.look.heading * RAD, 0, 'YXZ');
    } else {
      const tilt = this.tilt + (90 - this.tilt) * this.plan;
      const flat = Math.cos(tilt * RAD) * this.distance;
      camera.position.set(
        this.x - Math.sin(this.heading * RAD) * flat,
        this.y + Math.sin(tilt * RAD) * this.distance,
        this.z + Math.cos(this.heading * RAD) * flat,
      );
      const ground = this.terrain.surface(camera.position.x, camera.position.z).y;
      camera.position.y = Math.max(camera.position.y, ground + 6);
      camera.lookAt(this.x, this.y, this.z);
      if (tilt > 89) camera.rotation.set(-tilt * RAD, -this.heading * RAD, 0, 'YXZ');
      this.eye.copy(camera.position);
    }
    camera.updateMatrixWorld();
  }

  get bearing() { return this.flying ? this.look.heading : this.heading; }

  setPlan(on) {
    this.planOn = on;
    if (on && this.flying) this.setFlying(false);
    this.onMode?.();
  }

  setFlying(on) {
    if (on === this.flying) return;
    if (on) {
      this.flight = null;
      this.planOn = false;
      this.plan = 0;
      this.look = { heading: this.heading, tilt: Math.min(this.tilt, 35) };
      this.flying = true;
    } else {
      this.flying = false;
      const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      const hit = dir.y < -0.05 ? this.terrain.hit(this.eye, dir, 20000) : null;
      const ahead = hit ?? this.eye.clone().addScaledVector(dir.setY(0).normalize(), 600);
      this.x = ahead.x; this.z = ahead.z; this.y = this.terrain.surface(ahead.x, ahead.z).y;
      const flat = Math.hypot(this.eye.x - this.x, this.eye.z - this.z);
      this.distance = Math.max(Math.hypot(flat, this.eye.y - this.y), MIN_DISTANCE);
      this.tilt = clamp(Math.atan2(this.eye.y - this.y, flat) / RAD, this.leastTilt(), 89);
      this.heading = this.look.heading;
    }
    this.onMode?.();
  }

  stop() {
    this.flight = null;
    this.drift.set(0, 0);
    this.zoomLeft = 0;
  }

  // -- flights ---------------------------------------------------------------------------------------------------

  // Zooms out, travels and zooms in on one smooth curve (van Wijk and Nuij, "Smooth and efficient zooming and panning").
  flyTo(x, z, distance = this.distance, heading = this.heading, tilt = this.tilt, instant = false) {
    if (this.flying) this.setFlying(false);
    this.stop();
    this.#clampTarget();
    const to = {
      x: clamp(x, this.world.x0 - 2000, this.world.x1 + 2000), z: clamp(z, this.world.z0 - 2000, this.world.z1 + 2000),
      distance: clamp(distance, MIN_DISTANCE, maxDistance()), heading, tilt: clamp(tilt, 4, 89.9),
    };
    if (instant || reducedMotion.matches) {
      this.x = to.x; this.z = to.z; this.distance = to.distance; this.heading = to.heading; this.tilt = to.tilt;
      this.tilt = Math.max(this.tilt, this.leastTilt());
      this.y = this.terrain.surface(this.x, this.z).y;
      this.settled = false;
      return;
    }
    const from = { x: this.x, z: this.z, distance: this.distance, heading: this.heading, tilt: this.tilt };
    const rho = 1.25;
    const [w0, w1] = [from.distance, to.distance];
    const u1 = Math.hypot(to.x - from.x, to.z - from.z);
    let S;
    let path;
    if (u1 < 1) {
      S = Math.abs(Math.log(w1 / w0)) / rho;
      path = (s) => ({ u: S ? s / S : 1, w: w0 * Math.exp((w1 < w0 ? -1 : 1) * rho * s) });
    } else {
      const b = (i) => (w1 * w1 - w0 * w0 + (i ? -1 : 1) * rho ** 4 * u1 * u1) / (2 * (i ? w1 : w0) * rho * rho * u1);
      const r = (i) => Math.log(-b(i) + Math.sqrt(b(i) ** 2 + 1));
      const [r0, r1] = [r(0), r(1)];
      S = (r1 - r0) / rho;
      path = (s) => ({
        u: (w0 * (Math.cosh(r0) * Math.tanh(rho * s + r0) - Math.sinh(r0))) / (rho * rho) / u1,
        w: (w0 * Math.cosh(r0)) / Math.cosh(rho * s + r0),
      });
    }
    const turn = turnTo(from.heading, to.heading);
    const seconds = clamp(S * 0.85 + Math.abs(turn) / 160, 0.7, 4.2);
    this.flight = { from, to, S, path, turn, seconds, t: 0 };
  }

  #fly(dt) {
    const f = this.flight;
    f.t = Math.min(1, f.t + dt / f.seconds);
    const e = f.t < 0.5 ? 4 * f.t ** 3 : 1 - (-2 * f.t + 2) ** 3 / 2;
    const { u, w } = f.path(f.S * e);
    const k = clamp(u, 0, 1);
    this.x = f.from.x + (f.to.x - f.from.x) * k;
    this.z = f.from.z + (f.to.z - f.from.z) * k;
    this.distance = clamp(w, MIN_DISTANCE, maxDistance());
    this.heading = f.from.heading + f.turn * e;
    this.tilt = Math.max(f.from.tilt + (f.to.tilt - f.from.tilt) * e, this.leastTilt());
    if (f.t >= 1) {
      Object.assign(this, { x: f.to.x, z: f.to.z, distance: f.to.distance, heading: (f.to.heading + 360) % 360 });
      this.flight = null;
    }
  }

  north() { this.#turnTo(0, this.tilt); }

  #turnTo(heading, tilt) {
    if (this.flying) { this.look.heading = heading; return; }
    this.flyTo(this.x, this.z, this.distance, heading, tilt);
  }

  zoomBy(factor, at = null) {
    if (this.flying) return;
    this.flight = null;
    this.zoomAt = at;
    this.zoomLeft = clamp(this.zoomLeft + Math.log(factor), -2.2, 2.2);
  }

  // -- every frame -----------------------------------------------------------------------------------------------

  update(dt) {
    const before = [this.x, this.z, this.distance, this.heading, this.tilt, this.plan, this.eye.x, this.eye.z, this.eye.y, this.y].join();
    if (this.flying) this.#flyByKeys(dt);
    else {
      this.#moveByKeys(dt);
      if (this.flight) this.#fly(dt);
      if (this.zoomLeft) {
        const part = this.zoomLeft * (1 - Math.exp(-dt * 14));
        this.#scale(Math.exp(part), this.zoomAt);
        this.zoomLeft -= part;
        if (Math.abs(this.zoomLeft) < 0.002) this.zoomLeft = 0;
      }
      if (this.drift.lengthSq() > 0.01 && !this.pointers.size) {
        this.x += this.drift.x * dt;
        this.z += this.drift.y * dt;
        this.drift.multiplyScalar(Math.exp(-dt * 4.6));
        if (this.drift.length() < this.distance * 0.004) this.drift.set(0, 0);
      }
      const goal = this.planOn ? 1 : 0;
      if (this.plan !== goal) {
        const step = reducedMotion.matches ? 1 : dt * 2.2;
        this.plan = goal ? Math.min(1, this.plan + step) : Math.max(0, this.plan - step);
      }
      this.#clampTarget();
      this.tilt = clamp(this.tilt, this.leastTilt(), 89.9);
      const ground = this.terrain.surface(this.x, this.z).y;
      this.y += (ground - this.y) * (1 - Math.exp(-dt * 7));
      if (Math.abs(ground - this.y) < 0.05) this.y = ground;
    }
    this.place();
    return before !== [this.x, this.z, this.distance, this.heading, this.tilt, this.plan, this.eye.x, this.eye.z, this.eye.y, this.y].join();
  }

  #clampTarget() {
    this.x = clamp(this.x, this.world.x0 - 3000, this.world.x1 + 3000);
    this.z = clamp(this.z, this.world.z0 - 3000, this.world.z1 + 3000);
    this.distance = clamp(this.distance, MIN_DISTANCE, maxDistance());
  }

  // Zooms so that the ground under the cursor stays under it.
  #scale(factor, at) {
    const wanted = clamp(this.distance * factor, MIN_DISTANCE, maxDistance());
    const f = wanted / this.distance;
    if (at && f !== 1) {
      this.x = at.x + (this.x - at.x) * f;
      this.z = at.z + (this.z - at.z) * f;
    }
    this.distance = wanted;
  }

  #moveByKeys(dt) {
    const has = (...codes) => codes.some((c) => this.keys.has(c));
    const shift = has('ShiftLeft', 'ShiftRight');
    const right = (has('ArrowRight', 'KeyD') ? 1 : 0) - (has('ArrowLeft', 'KeyA') ? 1 : 0);
    const ahead = (has('ArrowUp', 'KeyW') ? 1 : 0) - (has('ArrowDown', 'KeyS') ? 1 : 0);
    const turn = (has('KeyE') ? 1 : 0) - (has('KeyQ') ? 1 : 0) + (shift ? right : 0);
    const tilt = shift ? ahead : 0;
    const zoom = (has('Equal', 'NumpadAdd') ? 1 : 0) - (has('Minus', 'NumpadSubtract') ? 1 : 0);
    if (!right && !ahead && !turn && !zoom) return;
    this.flight = null;
    if (!shift && (right || ahead)) {
      const speed = this.distance * 0.75 * dt;
      const [s, c] = [Math.sin(this.heading * RAD), Math.cos(this.heading * RAD)];
      this.x += (c * right + s * ahead) * speed;
      this.z += (s * right - c * ahead) * speed;
    }
    this.heading = (this.heading + turn * dt * 70 + 360) % 360;
    this.tilt += tilt * dt * 40;
    if (zoom) this.#scale(Math.exp(-zoom * dt * 1.6), null);
  }

  #flyByKeys(dt) {
    const has = (...codes) => codes.some((c) => this.keys.has(c));
    const right = (has('KeyD', 'ArrowRight') ? 1 : 0) - (has('KeyA', 'ArrowLeft') ? 1 : 0);
    const ahead = (has('KeyW', 'ArrowUp') ? 1 : 0) - (has('KeyS', 'ArrowDown') ? 1 : 0);
    const rise = (has('KeyE', 'Space') ? 1 : 0) - (has('KeyQ', 'KeyC') ? 1 : 0);
    const ground = this.terrain.surface(this.eye.x, this.eye.z).y;
    const height = Math.max(this.eye.y - ground, 12);
    const speed = clamp(height * 0.9 + 25, 40, 9000) * (has('ShiftLeft', 'ShiftRight') ? 3.5 : 1);
    this.pace ??= new THREE.Vector3();
    const dir = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const side = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const goal = dir.multiplyScalar(ahead).addScaledVector(side, right);
    goal.y += rise;
    if (goal.lengthSq()) goal.normalize().multiplyScalar(speed);
    this.pace.lerp(goal, 1 - Math.exp(-dt * 5));
    this.eye.addScaledVector(this.pace, dt);
    this.eye.x = clamp(this.eye.x, this.world.x0 - 9000, this.world.x1 + 9000);
    this.eye.z = clamp(this.eye.z, this.world.z0 - 9000, this.world.z1 + 9000);
    this.eye.y = clamp(this.eye.y, this.terrain.surface(this.eye.x, this.eye.z).y + 4, 30000);
  }

  // -- pointer ---------------------------------------------------------------------------------------------------

  rayAt(clientX, clientY) {
    const r = this.element.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2((clientX - r.left) / r.width * 2 - 1, 1 - (clientY - r.top) / r.height * 2), this.camera);
    return this.ray.ray;
  }

  groundAt(clientX, clientY) {
    const { origin, direction } = this.rayAt(clientX, clientY);
    return this.terrain.hit(origin, direction);
  }

  // What is seen under these pixels: the ground, or a building in front of it.
  #pointAt(clientX, clientY) {
    const ground = this.groundAt(clientX, clientY);
    const solid = this.solidAt?.(clientX, clientY);
    const eye = this.camera.position;
    return solid && (!ground || solid.distanceTo(eye) < ground.distanceTo(eye)) ? { point: solid, solid: true } : ground && { point: ground, solid: false };
  }

  // Where the ray meets the height of the point that was grabbed; kept near, so a drag at the horizon does not leap.
  #slide(clientX, clientY, height) {
    const { origin, direction } = this.rayAt(clientX, clientY);
    if (direction.y > -0.02) return null;
    const t = (height - origin.y) / direction.y;
    if (t < 0 || t > this.distance * 9) return null;
    return { x: origin.x + direction.x * t, z: origin.z + direction.z * t };
  }

  #listen() {
    const { element: el } = this;
    let lastTap = 0;
    let travelled = 0;
    let clickTimer = 0;
    let track = [];
    const pointers = this.pointers;

    const begin = (p) => {
      p.grab = this.groundAt(p.x, p.y);
      track = [];
    };

    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('pointerdown', (e) => {
      el.setPointerCapture(e.pointerId);
      el.blur();       // or the frame of an earlier key press stays around the map
      el.focus({ preventScroll: true, focusVisible: false });
      this.stop();
      const p = { x: e.clientX, y: e.clientY, turn: e.button === 2 || e.button === 1 || e.ctrlKey || e.metaKey };
      pointers.set(e.pointerId, p);
      if (pointers.size === 1) { travelled = 0; begin(p); }
      if (pointers.size === 2) {
        travelled = 99;
        const [a, b] = [...pointers.values()];
        this.pinch = { ax: a.x, ay: a.y, bx: b.x, by: b.y, mode: null, at: this.groundAt((a.x + b.x) / 2, (a.y + b.y) / 2) };
      }
    });

    el.addEventListener('pointermove', (e) => {
      const p = pointers.get(e.pointerId);
      if (!p) return;
      const [dx, dy] = [e.clientX - p.x, e.clientY - p.y];
      const old = { x: p.x, y: p.y };
      p.x = e.clientX;
      p.y = e.clientY;
      travelled += Math.abs(dx) + Math.abs(dy);
      if (pointers.size === 2) { this.#pinch(p, old); return; }
      if (pointers.size > 2 || travelled < 4) return;
      if (this.flying) {
        this.look.heading = (this.look.heading + dx * 0.16 + 360) % 360;
        this.look.tilt = clamp(this.look.tilt + dy * 0.14, -50, 88);
        return;
      }
      if (p.turn) {
        this.heading = (this.heading + dx * 0.28 + 360) % 360;
        if (!this.planOn) this.tilt = clamp(this.tilt + dy * 0.22, this.leastTilt(), 89.9);
        return;
      }
      this.#pan(p, dx, dy);
      track.push({ t: performance.now(), x: this.x, z: this.z });
      if (track.length > 8) track.shift();
    });

    const end = (e) => {
      const p = pointers.get(e.pointerId);
      if (!p) return;
      pointers.delete(e.pointerId);
      this.pinch = null;
      if (pointers.size === 1) { begin([...pointers.values()][0]); return; }
      if (pointers.size || e.type === 'pointercancel') return;
      const now = performance.now();
      if (travelled >= 6) {
        const first = track.find((s) => now - s.t < 110);
        if (first && !p.turn && !this.flying && !reducedMotion.matches) {
          const dt = Math.max((now - first.t) / 1000, 0.016);
          this.drift.set((this.x - first.x) / dt, (this.z - first.z) / dt).clampLength(0, this.distance * 3);
        }
        return;
      }
      if (e.button !== 0 || this.flying) return;
      if (now - lastTap < 320) {
        clearTimeout(clickTimer);
        lastTap = 0;
        const hit = this.#pointAt(e.clientX, e.clientY);
        if (hit) this.flyTo(hit.point.x, hit.point.z, this.distance * 0.4);
        return;
      }
      lastTap = now;
      const { clientX, clientY } = e;
      clickTimer = setTimeout(() => {
        this.onClick?.(this.#pointAt(clientX, clientY), clientX, clientY);
      }, 330);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);

    el.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (this.flying) { this.setFlying(false); return; }
      const unit = e.deltaMode === 1 ? 18 : e.deltaMode === 2 ? 400 : 1;
      const strength = e.ctrlKey ? 0.011 : 0.0017;      // a pinch on a trackpad arrives as a wheel with ctrl
      const step = clamp(e.deltaY * unit * strength, -0.6, 0.6);
      this.flight = null;
      const now = performance.now();
      if (!this.zoomAt || now - (this.wheelAt ?? 0) > 180 || Math.hypot(e.clientX - this.wheelX, e.clientY - this.wheelY) > 4) {
        this.zoomAt = this.groundAt(e.clientX, e.clientY);
        this.wheelX = e.clientX;
        this.wheelY = e.clientY;
      }
      this.wheelAt = now;
      this.zoomLeft = clamp(this.zoomLeft + step, -2.2, 2.2);
    }, { passive: false });

    addEventListener('keydown', (e) => {
      if (e.target.closest?.('input, textarea, select, [role=listbox]') || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target.closest?.('button, a') && (e.code === 'Space' || e.code === 'Enter')) return;
      if (/^(Arrow|Key[WASDQEC]$|Equal|Minus|Numpad(Add|Subtract)|Shift|Space)/.test(e.code)) {
        this.keys.add(e.code);
        if (e.code.startsWith('Arrow') || e.code === 'Space') e.preventDefault();
      }
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.keys.clear());
  }

  #pan(p, dx, dy) {
    const now = p.grab && this.#slide(p.x, p.y, p.grab.y);
    if (now) {
      this.x += clamp(p.grab.x - now.x, -this.distance * 2, this.distance * 2);
      this.z += clamp(p.grab.z - now.z, -this.distance * 2, this.distance * 2);
      this.#clampTarget();
      this.place();
      return;
    }
    const perPixel = this.distance / this.element.clientHeight * 0.9;
    const [s, c] = [Math.sin(this.heading * RAD), Math.cos(this.heading * RAD)];
    this.x += (-c * dx + s * dy) * perPixel;
    this.z += (-s * dx - c * dy) * perPixel;
    p.grab = null;
  }

  // Two fingers: spread to zoom and turn, or both up and down together to tilt.
  #pinch(moved, old) {
    const g = this.pinch;
    if (!g || this.flying) return;
    const [a, b] = [...this.pointers.values()];
    const was = moved === a ? { a: old, b } : { a, b: old };
    if (!g.mode) {
      const [ay, by] = [a.y - g.ay, b.y - g.by];
      const spread = Math.abs(Math.hypot(a.x - b.x, a.y - b.y) - Math.hypot(g.ax - g.bx, g.ay - g.by));
      const most = Math.max(Math.abs(ay), Math.abs(by), spread);
      // The fingers report one after the other, so a quick swipe looks like one finger until the other has moved too.
      if (most < 9 || (most < 32 && Math.min(Math.abs(ay), Math.abs(by)) < 2 && Math.abs(ay - by) > 8)) return;
      const together = ay * by > 0 && spread < Math.min(Math.abs(ay), Math.abs(by)) && Math.abs(a.x - g.ax) < Math.abs(ay) * 1.4;
      g.mode = together && !this.planOn ? 'tilt' : 'zoom';
    }
    if (g.mode === 'tilt') {
      this.tilt = clamp(this.tilt + (a.y + b.y - was.a.y - was.b.y) * 0.13, this.leastTilt(), 89.9);
      return;
    }
    const length = (p, q) => Math.max(Math.hypot(p.x - q.x, p.y - q.y), 20);
    const angle = (p, q) => Math.atan2(q.y - p.y, q.x - p.x);
    this.#scale(length(was.a, was.b) / length(a, b), g.at);
    const turn = (angle(a, b) - angle(was.a, was.b)) / RAD;
    this.heading = (this.heading - (((turn + 540) % 360) - 180) + 360) % 360;
    this.place();
    const now = g.at && this.#slide((a.x + b.x) / 2, (a.y + b.y) / 2, g.at.y);
    if (now) { this.x += g.at.x - now.x; this.z += g.at.z - now.z; }
  }
}
