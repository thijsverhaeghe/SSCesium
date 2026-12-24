// Santa tab (seasonal, just for fun): Santa's sleigh on the globe, his route so far
// (gold) and still to come (faint dashes), a present at every place he has reached,
// sparkles behind him and the North Pole. The satellites are hidden unless asked for.
// The route and his position come from lib/santa.ts.

import * as Cesium from "cesium";
import type { SceneEngine } from "../engine";
import { SantaRoute, SantaState, santaAt, santaFrame } from "../santa";
import { SANTA_PAST_HEX } from "../santaSeason";
import { GIFT_URL, POLE_URL, SLEIGH_H, SLEIGH_W, sleighImages } from "../santaSprite";
import type { OverlayFrame, ScenarioOverlay } from "./types";

const ROUTE_ALT_M = 15000;
const CHUNK = 64;
const SPRITE_W = 190;
const ARC_STEP_KM = 100;
const R_MEAN = 6371.0088;
const DEG = Math.PI / 180;
const MAX_TILT = 40 * DEG;
const SPARKLES = 90;
const SPARKLE_LIFE_MS = 1100;
const C_PAST = Cesium.Color.fromCssColorString(SANTA_PAST_HEX);
const C_AHEAD = Cesium.Color.fromCssColorString("#e3f2fd").withAlpha(0.32);
const C_LABEL = Cesium.Color.fromCssColorString("#fff8e1");
const C_LABEL_BG = Cesium.Color.fromCssColorString("rgba(10,16,28,0.75)");
const C_SPARK = [Cesium.Color.fromCssColorString("#fff6c8"), Cesium.Color.fromCssColorString("#ffd54a"), Cesium.Color.WHITE];

type U3 = [number, number, number];

/** Points of the great circle from a to b (unit vectors), as Cartesians at the route's height. */
function arc(a: U3, b: U3, out: Cesium.Cartesian3[], skipFirst = false) {
  const dot = Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]));
  const rad = Math.acos(dot);
  const n = Math.max(1, Math.ceil((rad * R_MEAN) / ARC_STEP_KM));
  const sr = Math.sin(rad);
  // At a pole the longitude is that of the hop's other end (on the 2D map, no line along its top).
  const lonA = Math.atan2(a[1], a[0]);
  const lonB = Math.atan2(b[1], b[0]);
  const poleA = Math.abs(a[2]) > 1 - 1e-9;
  for (let k = skipFirst ? 1 : 0; k <= n; k++) {
    const s = k / n;
    let x: number;
    let y: number;
    let z: number;
    if (rad < 1e-9) [x, y, z] = a;
    else {
      const wa = Math.sin((1 - s) * rad) / sr;
      const wb = Math.sin(s * rad) / sr;
      x = wa * a[0] + wb * b[0];
      y = wa * a[1] + wb * b[1];
      z = wa * a[2] + wb * b[2];
    }
    const lat = Math.asin(Math.max(-1, Math.min(1, z / Math.hypot(x, y, z))));
    const lon = Math.abs(lat) > Math.PI / 2 - 1e-7 ? (poleA ? lonB : lonA) : Math.atan2(y, x);
    out.push(Cesium.Cartesian3.fromRadians(lon, lat, ROUTE_ALT_M));
  }
}

const unitOf = (latDeg: number, lonDeg: number): U3 => {
  const la = latDeg * DEG;
  const lo = lonDeg * DEG;
  return [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
};

interface Sparkle {
  p: Cesium.PointPrimitive;
  born: number;
}

export class SantaOverlay implements ScenarioOverlay {
  readonly route: SantaRoute;
  state: SantaState;
  /** Tracked objects more than 30° above his horizon (updated every second; null until counted). */
  overhead: number | null = null;
  /** Bumped when Santa reaches another stop. */
  revision = 0;
  private readonly engine: SceneEngine;
  private destroyed = false;
  private flat: boolean;
  private showSats = false;
  private follow = false;
  private ahead: Cesium.PolylineCollection;
  private past: Cesium.PolylineCollection;
  private current: Cesium.Polyline;
  private chunks: { line: Cesium.Polyline; done: number }[] = [];
  private gifts: Cesium.BillboardCollection;
  private giftList: Cesium.Billboard[] = [];
  private giftsShown = 0;
  private sprites: Cesium.BillboardCollection;
  private sprite: Cesium.Billboard;
  private labels: Cesium.LabelCollection;
  private townLabel: Cesium.Label;
  private sparkleCol: Cesium.PointPrimitiveCollection;
  private sparkles: Sparkle[] = [];
  private nextSparkle = 0;
  private readonly images = sleighImages();
  private image = "";
  private facing: 1 | -1 = -1;
  private tilt = 0;
  private lastStop = -2;
  private lastOverheadWall = 0;
  private readonly santaPos = new Cesium.Cartesian3();
  private readonly aheadPos = new Cesium.Cartesian3();
  private followEntity: Cesium.Entity;

  constructor(engine: SceneEngine, route: SantaRoute) {
    this.engine = engine;
    this.route = route;
    this.flat = engine.currentViewMode === "2d";
    this.state = santaAt(route, engine.simMs());
    const prims = engine.viewer.scene.primitives;
    this.ahead = prims.add(new Cesium.PolylineCollection());
    this.past = prims.add(new Cesium.PolylineCollection());
    this.gifts = prims.add(new Cesium.BillboardCollection());
    this.labels = prims.add(new Cesium.LabelCollection());
    this.sparkleCol = prims.add(new Cesium.PointPrimitiveCollection());
    this.sprites = prims.add(new Cesium.BillboardCollection());

    // The route still to come (all of it, faint; the gold one is drawn over it).
    const stops = route.stops;
    // One material per line: a polyline destroys its material with it.
    const aheadMat = () => Cesium.Material.fromType("PolylineDash", { color: C_AHEAD, dashLength: 14 });
    const pastMat = () => Cesium.Material.fromType("PolylineGlow", { color: C_PAST, glowPower: 0.22, taperPower: 1 });
    for (let c = 0; c * CHUNK < route.legs.length; c++) {
      const pts: Cesium.Cartesian3[] = [];
      const end = Math.min(route.legs.length, (c + 1) * CHUNK);
      for (let k = c * CHUNK; k < end; k++) arc(stops[k].u, stops[k + 1].u, pts, k > c * CHUNK);
      this.ahead.add({ positions: pts, width: 1.6, material: aheadMat() });
      this.chunks.push({ line: this.past.add({ positions: [pts[0], pts[0]], width: 6, material: pastMat(), show: false }), done: 0 });
    }
    this.current = this.past.add({ positions: [Cesium.Cartesian3.ZERO, Cesium.Cartesian3.ZERO], width: 6, material: pastMat(), show: false });

    for (let k = 1; k < stops.length - 1; k++) {
      const s = stops[k];
      this.giftList.push(
        this.gifts.add({
          position: Cesium.Cartesian3.fromDegrees(s.lonDeg, s.latDeg, 2000),
          image: GIFT_URL,
          width: 14,
          height: 14,
          show: false,
          scaleByDistance: new Cesium.NearFarScalar(3e5, 1.3, 2e7, 0.55),
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        })
      );
    }
    const polePos = Cesium.Cartesian3.fromDegrees(0, 90, 0);
    this.sprites.add({ position: polePos, image: POLE_URL, width: 26, height: 42, verticalOrigin: Cesium.VerticalOrigin.BOTTOM, disableDepthTestDistance: Number.POSITIVE_INFINITY });
    this.labels.add({
      position: polePos,
      text: "North Pole",
      font: "600 12px system-ui, sans-serif",
      fillColor: C_LABEL,
      showBackground: true,
      backgroundColor: C_LABEL_BG,
      pixelOffset: new Cesium.Cartesian2(16, -20),
      horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
    this.townLabel = this.labels.add({
      position: polePos,
      text: "",
      font: "600 12px system-ui, sans-serif",
      fillColor: C_LABEL,
      showBackground: true,
      backgroundColor: C_LABEL_BG,
      pixelOffset: new Cesium.Cartesian2(10, 12),
      horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
      verticalOrigin: Cesium.VerticalOrigin.TOP,
      show: false,
    });
    for (let k = 0; k < SPARKLES; k++) {
      this.sparkles.push({ p: this.sparkleCol.add({ position: polePos, pixelSize: 3, color: C_SPARK[k % 3], show: false }), born: 0 });
    }
    this.sprite = this.sprites.add({
      position: polePos,
      image: this.images.left[0],
      width: SPRITE_W,
      height: (SPRITE_W * SLEIGH_H) / SLEIGH_W,
      scaleByDistance: new Cesium.NearFarScalar(2e5, 1.25, 2.5e7, 0.55),
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
      alignedAxis: Cesium.Cartesian3.ZERO,
    });
    const pos = new Cesium.CallbackPositionProperty(() => this.santaPos, false, Cesium.ReferenceFrame.FIXED);
    this.followEntity = engine.viewer.entities.add({
      position: pos,
      point: { pixelSize: 1, color: Cesium.Color.TRANSPARENT },
      viewFrom: new Cesium.ConstantProperty(new Cesium.Cartesian3(0, -2.6e6, 2.2e6)),
    });
    this.apply(this.state, engine.simMs());
  }

  // ------------------------------------------------------------------ settings

  /** Show the satellites too (hidden by default in this tab). */
  setShowSatellites(show: boolean) {
    if (show === this.showSats) return;
    this.showSats = show;
    this.engine.refreshVisibility();
    this.engine.markOrbitsDirty();
  }

  setShowAhead(show: boolean) {
    this.ahead.show = show;
  }

  /** Keep the camera on Santa (3D: orbit around him; 2D: the map follows him). */
  setFollow(follow: boolean) {
    this.follow = follow;
    const viewer = this.engine.viewer;
    if (follow) {
      this.engine.unlockCamera();
      if (!this.flat) viewer.trackedEntity = this.followEntity;
      else viewer.camera.setView({ destination: Cesium.Cartesian3.fromDegrees(this.state.lonDeg, this.state.latDeg, 8e6) });
    } else if (viewer.trackedEntity === this.followEntity) {
      viewer.trackedEntity = undefined;
      this.engine.unlockCamera();
    }
  }

  get following() {
    return this.follow;
  }

  /** Fly to where Santa is (or will be at `ms`); `wide` for a view of a whole hemisphere. */
  flyToSanta(ms?: number, wide = false) {
    const viewer = this.engine.viewer;
    if (this.follow) return;
    const st = ms === undefined ? this.state : santaAt(this.route, ms);
    if (this.flat) {
      viewer.camera.flyTo({
        destination: wide ? Cesium.Rectangle.fromDegrees(-180, -82, 180, 82) : Cesium.Cartesian3.fromDegrees(st.lonDeg, Math.max(-80, Math.min(80, st.latDeg)), 9e6),
        duration: 1.5,
      });
      return;
    }
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(st.lonDeg, st.latDeg, 0), 1), {
      offset: new Cesium.HeadingPitchRange(0, wide ? -80 * DEG : -55 * DEG, wide ? 1.8e7 : 6.5e6),
      duration: 1.6,
    });
  }

  /** Fly to a place (e.g. just before Santa gets there). */
  flyTo(latDeg: number, lonDeg: number) {
    if (this.follow) return;
    const viewer = this.engine.viewer;
    if (this.flat) {
      viewer.camera.flyTo({ destination: Cesium.Cartesian3.fromDegrees(lonDeg, latDeg, 4e6), duration: 1.5 });
      return;
    }
    viewer.camera.flyToBoundingSphere(new Cesium.BoundingSphere(Cesium.Cartesian3.fromDegrees(lonDeg, latDeg, 0), 1), {
      offset: new Cesium.HeadingPitchRange(0, -65 * DEG, 3.2e6),
      duration: 1.6,
    });
  }

  // ------------------------------------------------------------------ overlay hooks

  visible(): boolean {
    return this.showSats;
  }

  setViewMode(mode: "3d" | "2d") {
    this.flat = mode === "2d";
    if (this.follow) this.setFollow(true);
  }

  update(frame: OverlayFrame) {
    if (this.destroyed) return;
    const st = santaAt(this.route, frame.ms);
    this.state = st;
    this.apply(st, frame.ms);
    const wall = performance.now();
    if (wall - this.lastOverheadWall > 1000) {
      this.lastOverheadWall = wall;
      this.overhead = this.countOverhead(frame, st);
    }
  }

  private apply(st: SantaState, ms: number) {
    const route = this.route;
    const stops = route.stops;
    Cesium.Cartesian3.fromElements(st.ecef[0] * 1000, st.ecef[1] * 1000, st.ecef[2] * 1000, this.santaPos);
    this.sprite.position = this.santaPos;

    // Route so far: whole chunks, then the hop in progress.
    const completed = st.phase === "after" ? route.legs.length : st.phase === "before" ? 0 : st.last;
    this.chunks.forEach((c, i) => {
      const want = Math.max(0, Math.min(CHUNK, completed - i * CHUNK));
      if (want === c.done) return;
      c.done = want;
      c.line.show = want > 0;
      if (want > 0) {
        const pts: Cesium.Cartesian3[] = [];
        for (let k = i * CHUNK; k < i * CHUNK + want; k++) arc(stops[k].u, stops[k + 1].u, pts, k > i * CHUNK);
        c.line.positions = pts;
      }
    });
    const flying = st.phase === "flying" && st.at < 0;
    if (flying) {
      const pts: Cesium.Cartesian3[] = [];
      arc(stops[st.last].u, unitOf(st.latDeg, st.lonDeg), pts);
      this.current.positions = pts.length > 1 ? pts : [pts[0], pts[0]];
    }
    this.current.show = flying;

    // A present at every place reached.
    const reached = st.phase === "before" ? 0 : Math.min(stops.length - 2, st.at >= 0 ? st.at : st.last);
    if (reached !== this.giftsShown) {
      const [a, b] = reached > this.giftsShown ? [this.giftsShown, reached] : [reached, this.giftsShown];
      for (let k = a; k < b; k++) this.giftList[k].show = reached > this.giftsShown;
      this.giftsShown = reached;
    }
    const lastTown = st.phase === "flying" && st.last > 0 && st.last < stops.length - 1 ? st.last : -1;
    if (lastTown !== this.lastStop) {
      this.lastStop = lastTown;
      this.revision++;
      this.townLabel.show = lastTown > 0;
      if (lastTown > 0) {
        const s = stops[lastTown];
        this.townLabel.position = Cesium.Cartesian3.fromDegrees(s.lonDeg, s.latDeg, 2000);
        this.townLabel.text = s.name;
      }
    }

    // The sleigh: hidden behind the globe; facing and tilted along its path on the screen.
    const scene = this.engine.viewer.scene;
    let visible = true;
    if (!this.flat) {
      const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, scene.camera.positionWC);
      visible = occluder.isPointVisible(this.santaPos);
    }
    this.sprite.show = visible;
    if (visible && st.speedKms > 0) {
      const v = Math.hypot(st.vel[0], st.vel[1], st.vel[2]);
      if (v > 0) {
        const k = 200e3 / v;
        Cesium.Cartesian3.fromElements(this.santaPos.x + st.vel[0] * k, this.santaPos.y + st.vel[1] * k, this.santaPos.z + st.vel[2] * k, this.aheadPos);
        const w0 = Cesium.SceneTransforms.worldToWindowCoordinates(scene, this.santaPos);
        const w1 = Cesium.SceneTransforms.worldToWindowCoordinates(scene, this.aheadPos);
        if (w0 && w1) {
          const dx = w1.x - w0.x;
          const dy = w1.y - w0.y;
          if (Math.hypot(dx, dy) > 0.5) {
            if (dx * this.facing < -1) this.facing = this.facing > 0 ? -1 : 1;
            const target = Math.max(-MAX_TILT, Math.min(MAX_TILT, Math.atan2(-dy, Math.abs(dx)))) * this.facing;
            this.tilt += (target - this.tilt) * 0.2;
          }
        }
      }
    } else if (st.speedKms === 0) {
      this.tilt *= 0.9;
    }
    this.sprite.rotation = this.tilt;
    const blink = Math.floor(performance.now() / 450) % 2;
    const image = (this.facing > 0 ? this.images.right : this.images.left)[blink];
    if (image !== this.image) {
      this.image = image;
      this.sprite.image = image;
    }
    this.sparkle(visible && st.phase === "flying", ms);
  }

  /** Sparkles left behind (and around him while he delivers). */
  private sparkle(on: boolean, _ms: number) {
    const now = performance.now();
    const cam = this.engine.viewer.scene.camera;
    const dist = Cesium.Cartesian3.distance(cam.positionWC, this.santaPos);
    const spread = Math.min(4e5, Math.max(2e3, dist * 0.012));
    if (on) {
      for (let n = 0; n < 3; n++) {
        const s = this.sparkles[this.nextSparkle];
        this.nextSparkle = (this.nextSparkle + 1) % SPARKLES;
        s.born = now;
        s.p.position = new Cesium.Cartesian3(
          this.santaPos.x + (Math.random() - 0.5) * spread,
          this.santaPos.y + (Math.random() - 0.5) * spread,
          this.santaPos.z + (Math.random() - 0.5) * spread
        );
        s.p.show = true;
      }
    }
    for (const s of this.sparkles) {
      if (!s.p.show) continue;
      const age = (now - s.born) / SPARKLE_LIFE_MS;
      if (age >= 1) {
        s.p.show = false;
        continue;
      }
      const c = s.p.color;
      s.p.color = new Cesium.Color(c.red, c.green, c.blue, 1 - age);
      s.p.pixelSize = 1.5 + 3.5 * (1 - age) * (0.6 + 0.4 * Math.sin((s.born + now) * 0.02));
    }
  }

  /** Tracked objects more than 30° above Santa's horizon. */
  private countOverhead(frame: OverlayFrame, st: SantaState): number {
    const { ecef, up } = santaFrame(st);
    const pv = frame.pv;
    const n = pv.length / 6;
    let count = 0;
    for (let i = 0; i < n; i++) {
      const o = i * 6;
      const x = pv[o];
      if (x !== x) continue;
      const y = pv[o + 1];
      const dx = frame.rotC * x + frame.rotS * y - ecef[0];
      const dy = -frame.rotS * x + frame.rotC * y - ecef[1];
      const dz = pv[o + 2] - ecef[2];
      const d = Math.hypot(dx, dy, dz);
      if (dx * up[0] + dy * up[1] + dz * up[2] > 0.5 * d) count++;
    }
    return count;
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    const viewer = this.engine.viewer;
    if (viewer.trackedEntity === this.followEntity) {
      viewer.trackedEntity = undefined;
      this.engine.unlockCamera();
    }
    viewer.entities.remove(this.followEntity);
    const prims = viewer.scene.primitives;
    for (const p of [this.ahead, this.past, this.gifts, this.sparkleCol, this.sprites, this.labels]) prims.remove(p);
  }
}
