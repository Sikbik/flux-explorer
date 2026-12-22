/**
 * The camera: where it looks, how it drifts, and how it flies. Pure state and maths, no rendering.
 *
 * It always looks at a point on the surface. From afar that is the same as looking at the centre of
 * the planet. Closer in, the camera leans back so the horizon comes into view and the stacks of a data
 * centre stand up instead of being seen from straight above.
 */
import { Matrix4, type PerspectiveCamera, Vector3 } from "three/webgpu";

const RAD = Math.PI / 180;

export const FOV = 27;
export const MIN_ZOOM = 0.8;
export const MAX_ZOOM = 16;
/** The largest part of a side that insets may take together; beyond it they shrink. */
const MOST_INSET = 0.55;
/** Share of the canvas (its shorter side) the planet's disc fills at zoom 1. */
const FILL = 0.745;
/** Resting latitude, and the tilt of the planet's axis on screen. */
export const REST_LAT = 26;
const AXIS_TILT = 9 * RAD;

/** Degrees per second of the idle rotation, over busy and over empty hemispheres. */
const DRIFT_SLOW = 1.15;
const DRIFT_FAST = 5.2;
const IDLE_DELAY = 3.2;
/** CSS pixels one planet radius should cover at the target of a focus. */
const SITE_SCALE = 2150;

export interface Inset {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

interface Pose {
  lat: number;
  lon: number;
  zoom: number;
  lift: number;
}

interface Flight {
  from: Pose;
  to: Pose;
  angle: number;
  /** how far the camera pulls back on the way, in powers of e */
  dip: number;
  elapsed: number;
  duration: number;
}

const smooth = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const step = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/** The shortest signed way from one longitude to another. */
export const turn = (from: number, to: number) => ((((to - from + 180) % 360) + 360) % 360) - 180;

export class CameraRig {
  lat = REST_LAT;
  lon = 14;
  zoom = 1;
  /** height above the ground of the point the camera looks at */
  lift = 0;
  /** 0 from afar, 1 leaning back close to the ground */
  closeness = 0;
  /** 0..1, how much of the idle drift is running */
  private drift = 1;
  private idle = IDLE_DELAY;
  private held = false;
  private speedLat = 0;
  private speedLon = 0;
  private flight: Flight | null = null;
  private sway = 0;
  /** true after a focus: stay on the target instead of drifting away */
  private parked = false;
  /** no motion of its own: flights become cuts, and nothing drifts */
  still = false;
  /** the pointer is on something: hold the view so it stays there */
  attentive = false;
  /** visible share of the network per longitude, 0..1; slows the drift where there is much to see */
  private readonly busy = new Float32Array(72).fill(1);

  private width = 1;
  private height = 1;
  private inset: Inset = { top: 0, right: 0, bottom: 0, left: 0 };

  /** world units between the camera and the surface point it looks at */
  altitude = 5;

  private readonly basis = new Matrix4();
  private readonly up = new Vector3();
  private readonly east = new Vector3();
  private readonly north = new Vector3();
  private readonly target = new Vector3();
  private readonly eye = new Vector3();
  private readonly right = new Vector3();
  private readonly view = new Vector3();

  resize(width: number, height: number, inset: Inset): void {
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    // An inset meant for a wide page must not squeeze the planet away in a narrow one.
    const x = Math.min(1, (this.width * MOST_INSET) / Math.max(1, inset.left + inset.right));
    const y = Math.min(1, (this.height * MOST_INSET) / Math.max(1, inset.top + inset.bottom));
    this.inset = { left: inset.left * x, right: inset.right * x, top: inset.top * y, bottom: inset.bottom * y };
  }

  /** Teaches the idle drift where the network is. */
  setNetwork(directions: Float32Array, count: number): void {
    let top = 0;
    for (let n = 0; n < 72; n++) {
      const lon = (n * 5 - 180) * RAD;
      const x = Math.sin(lon);
      const z = Math.cos(lon);
      let sum = 0;
      for (let i = 0; i < count; i++) sum += Math.max(0, directions[i * 3]! * x + directions[i * 3 + 2]! * z);
      this.busy[n] = sum;
      top = Math.max(top, sum);
    }
    for (let n = 0; n < 72; n++) this.busy[n] = top > 0 ? this.busy[n]! / top : 1;
  }

  get moving(): boolean {
    return (
      this.held ||
      this.flight !== null ||
      Math.abs(this.speedLat) + Math.abs(this.speedLon) > 0.02 ||
      (!this.still && (this.drift > 0 || !this.parked))
    );
  }

  /** The user is steering, flying or flinging: frames matter more than power. */
  get urgent(): boolean {
    return this.held || this.flight !== null || Math.abs(this.speedLat) + Math.abs(this.speedLon) > 0.5;
  }

  hold(): void {
    this.held = true;
    this.flight = null;
    this.speedLat = 0;
    this.speedLon = 0;
    this.idle = 0;
    this.drift = 0;
  }

  /** Moves with the pointer: `dx`, `dy` in CSS pixels, `dt` in seconds since the last move. */
  drag(dx: number, dy: number, dt: number): void {
    this.lift *= 0.94;
    const perPixel = this.degreesPerPixel;
    const dLon = clamp((-dx * perPixel) / Math.max(0.3, Math.cos(this.lat * RAD)), -40, 40);
    const dLat = clamp(dy * perPixel, -30, 30);
    this.lon += dLon;
    this.lat = clamp(this.lat + dLat, -84, 84);
    const k = clamp(dt / 0.05, 0.05, 1);
    const rate = 1 / Math.max(dt, 1 / 240);
    this.speedLon += (dLon * rate - this.speedLon) * k;
    this.speedLat += (dLat * rate - this.speedLat) * k;
  }

  /** `stalled`: seconds since the pointer last moved; a held-then-released globe does not fly off. */
  release(stalled: number): void {
    this.held = false;
    this.idle = 0;
    if (this.still || stalled > 0.08) {
      this.speedLat = 0;
      this.speedLon = 0;
    }
    const top = 260 / Math.sqrt(this.zoom);
    this.speedLon = clamp(this.speedLon, -top, top);
    this.speedLat = clamp(this.speedLat, -top, top);
  }

  zoomBy(factor: number): void {
    this.flight = null;
    this.zoom = clamp(this.zoom * factor, MIN_ZOOM, MAX_ZOOM);
    this.idle = 0;
    this.drift = 0;
    this.parked = this.zoom > 1.25;
  }

  rotateBy(dLat: number, dLon: number): void {
    this.flight = null;
    this.lat = clamp(this.lat + dLat, -84, 84);
    this.lon += dLon;
    this.idle = 0;
    this.drift = 0;
  }

  flyTo(lat: number, lon: number, zoom: number, park: boolean, lift = 0): void {
    const to = { lat: clamp(lat, -84, 84), lon, zoom: clamp(zoom, MIN_ZOOM, MAX_ZOOM), lift };
    this.speedLat = 0;
    this.speedLon = 0;
    this.idle = 0;
    this.drift = 0;
    this.parked = park;
    if (this.still) {
      this.lat = to.lat;
      this.lon = to.lon;
      this.zoom = to.zoom;
      this.lift = to.lift;
      this.flight = null;
      return;
    }
    const a = this.lat * RAD;
    const b = to.lat * RAD;
    const cos = Math.sin(a) * Math.sin(b) + Math.cos(a) * Math.cos(b) * Math.cos((to.lon - this.lon) * RAD);
    const angle = Math.acos(clamp(cos, -1, 1));
    const climb = Math.abs(Math.log(to.zoom / this.zoom));
    // Far apart and close in: rise first so the ground does not rush by.
    const closest = Math.min(this.zoom, to.zoom);
    this.flight = {
      from: { lat: this.lat, lon: this.lon, zoom: this.zoom, lift: this.lift },
      to: { ...to, lon: this.lon + turn(this.lon, to.lon) },
      angle,
      dip: Math.max(0, Math.log(closest / 1.1)) * Math.min(1, angle / 0.5),
      elapsed: 0,
      duration: clamp(0.75 + angle * 0.75 + climb * 0.42, 0.9, 2.8),
    };
  }

  /** Back to the resting view, keeping the side of the planet that is in sight. */
  rest(): void {
    this.flyTo(REST_LAT, this.lon, 1, false);
  }

  get resting(): boolean {
    return !this.held && !this.parked && this.flight === null && this.zoom < 1.25;
  }

  /**
   * A zoom that shows a data centre at the same size in any canvas: a small panel has to come closer
   * than a full page.
   */
  get siteZoom(): number {
    return clamp((this.restAltitude * SITE_SCALE) / this.pixelsPerUnit, 4.6, 11.5);
  }

  /** The site zoom, drawn back as far as it takes for a tower `tall` planet radii high to fit. */
  towerZoom(tall: number): number {
    const free = this.height - this.inset.top - this.inset.bottom;
    // The camera looks down at an angle, so a tower spans less of the screen than its length.
    const fits = (free * this.restAltitude) / (Math.max(1e-6, tall) * this.pixelsPerUnit);
    return clamp(fits, Math.min(2.6, this.siteZoom), this.siteZoom);
  }

  /** The altitude from which the whole planet fits the free part of the canvas. */
  private get restAltitude(): number {
    const { width, height, inset } = this;
    const free = Math.min(width - inset.left - inset.right, height - inset.top - inset.bottom);
    const disc = (free / height) * FILL * Math.tan((FOV * RAD) / 2);
    return Math.sqrt(1 + 1 / (disc * disc)) - 1;
  }

  /** CSS-pixel accuracy of a drag at the centre of the view. */
  private get degreesPerPixel(): number {
    return this.altitude / this.pixelsPerUnit / RAD;
  }

  /** CSS pixels covered by one world unit at distance 1. */
  get pixelsPerUnit(): number {
    return this.height / 2 / Math.tan((FOV * RAD) / 2);
  }

  update(dt: number): void {
    const flight = this.flight;
    if (flight) {
      flight.elapsed += dt;
      const t = clamp(flight.elapsed / flight.duration, 0, 1);
      const e = smooth(t);
      const { from, to } = flight;
      this.lat = from.lat + (to.lat - from.lat) * e;
      this.lon = from.lon + (to.lon - from.lon) * e;
      this.lift = from.lift + (to.lift - from.lift) * e;
      const rise = Math.sin(Math.PI * e);
      this.zoom = Math.exp(Math.log(from.zoom) + Math.log(to.zoom / from.zoom) * e - flight.dip * rise * rise);
      if (t >= 1) {
        this.flight = null;
        this.idle = 0;
      }
    } else if (!this.held) {
      const spinning = Math.abs(this.speedLat) + Math.abs(this.speedLon) > 0.02;
      if (spinning) {
        const decay = Math.exp(-3.4 * dt);
        this.lon += this.speedLon * dt;
        this.lat = clamp(this.lat + this.speedLat * dt, -84, 84);
        this.speedLon *= decay;
        this.speedLat *= decay;
      } else {
        this.speedLat = 0;
        this.speedLon = 0;
      }
      this.idle += dt;
      const drifting = !this.still && !this.parked && !this.attentive && this.idle > IDLE_DELAY;
      this.drift = this.still ? 0 : clamp(this.drift + (drifting ? dt / 2.5 : -dt / 0.4), 0, 1);
      if (this.drift > 0) {
        const slot = (((this.lon + 180) % 360) + 360) % 360;
        const n = Math.floor(slot / 5);
        const f = slot / 5 - n;
        const seen = this.busy[n % 72]! * (1 - f) + this.busy[(n + 1) % 72]! * f;
        const ease = this.drift * this.drift * (3 - 2 * this.drift);
        // The surface moves the way the Earth turns, so the camera travels west.
        this.lon -= (DRIFT_FAST + (DRIFT_SLOW - DRIFT_FAST) * step(0.25, 0.8, seen)) * ease * dt;
        const settle = 1 - Math.exp(-0.35 * dt * ease);
        this.lat += (REST_LAT - this.lat) * settle;
        this.zoom += (1 - this.zoom) * settle;
      }
    }
    if (!this.still && this.zoom > 1.5) this.sway += dt;
    if (this.lon > 540 || this.lon < -540) {
      const wrapped = turn(0, this.lon);
      if (this.flight) {
        this.flight.from.lon += wrapped - this.lon;
        this.flight.to.lon += wrapped - this.lon;
      }
      this.lon = wrapped;
    }
  }

  /** Writes the pose and the projection. */
  apply(camera: PerspectiveCamera): void {
    const { width, height, inset } = this;
    const freeH = height - inset.top - inset.bottom;
    this.altitude = this.restAltitude / this.zoom;

    const lat = this.lat * RAD;
    const lon = this.lon * RAD;
    this.target.set(Math.cos(lat) * Math.sin(lon), Math.sin(lat), Math.cos(lat) * Math.cos(lon));
    this.east.set(Math.cos(lon), 0, -Math.sin(lon));
    this.north.crossVectors(this.target, this.east);

    const close = step(Math.log(1.35), Math.log(6.5), Math.log(this.zoom));
    this.closeness = close;
    const pitch = close * 54 * RAD;
    const bearing = close * 9 * RAD * Math.sin(this.sway * 0.16) - (1 - close) * AXIS_TILT;
    // Lean back towards the south, turned by the bearing.
    this.up.copy(this.north).multiplyScalar(Math.cos(bearing)).addScaledVector(this.east, Math.sin(bearing));
    this.eye
      .copy(this.target)
      .multiplyScalar(1 + this.lift * close + this.altitude * Math.cos(pitch))
      .addScaledVector(this.up, -this.altitude * Math.sin(pitch));

    this.view
      .copy(this.target)
      .multiplyScalar(-1 - this.lift * close)
      .add(this.eye)
      .normalize();
    this.right.crossVectors(this.up, this.view).normalize();
    this.up.crossVectors(this.view, this.right);
    this.basis.makeBasis(this.right, this.up, this.view);
    camera.quaternion.setFromRotationMatrix(this.basis);
    camera.position.copy(this.eye);
    camera.updateMatrix();
    camera.updateMatrixWorld(true);

    camera.fov = FOV;
    camera.aspect = width / height;
    camera.near = Math.max(0.01, this.altitude * 0.1);
    camera.far = this.altitude + 4;
    // Centre the view in the part of the canvas the page leaves free, and give a leaning camera more sky.
    const shiftX = (inset.right - inset.left) / 2;
    const shiftY = (inset.bottom - inset.top) / 2 - close * freeH * 0.1;
    camera.setViewOffset(width, height, shiftX, shiftY, width, height);
    camera.updateProjectionMatrix();
  }
}
