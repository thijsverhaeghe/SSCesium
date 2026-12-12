// Performance adjustments to Cesium's point primitives, measured with the whole
// catalogue (about 33,000 points that move every frame). Both rely on Cesium
// internals; each checks that they exist and otherwise leaves Cesium untouched
// (the view then works as before, only slower).

import * as Cesium from "cesium";

interface PointCollectionInternals {
  computeNewBuffersUsage?: () => boolean;
  _buffersUsage?: number[];
  _propertiesChanged?: Uint32Array;
  _pointPrimitivesToUpdateIndex?: number;
  update: (frameState: unknown) => void;
}

/**
 * Cesium gives each point property (position, colour, size, …) a static or a
 * streaming vertex buffer, decided on every update from "changed since the last
 * rebuild?", and rebuilds the whole buffer (all points, colours included)
 * whenever that decision flips. Positions change on some frames only, and in 2D
 * a collection is updated twice per frame when the map wraps around the date
 * line, so the decision flipped constantly: up to two full rebuilds per frame,
 * about 40 % of the CPU time while playing in 3D and more in 2D.
 *
 * Here every buffer stays streaming, and the change counters are cleared after
 * each update so that the next one rewrites only the properties that changed.
 */
export function keepPointBuffersStreaming(collection: Cesium.PointPrimitiveCollection): boolean {
  const c = collection as unknown as PointCollectionInternals;
  if (
    typeof c.computeNewBuffersUsage !== "function" ||
    !Array.isArray(c._buffersUsage) ||
    !(c._propertiesChanged instanceof Uint32Array) ||
    typeof c._pointPrimitivesToUpdateIndex !== "number"
  ) {
    return false;
  }
  const STREAM = Cesium.WebGLConstants.STREAM_DRAW;
  c.computeNewBuffersUsage = function () {
    const usage = c._buffersUsage!;
    let changed = false;
    for (let k = 0; k < usage.length; k++) {
      if (usage[k] !== STREAM) {
        usage[k] = STREAM;
        changed = true;
      }
    }
    return changed;
  };
  const update = c.update.bind(collection);
  c.update = (frameState: unknown) => {
    update(frameState);
    // Only when everything pending was written (an update can return early).
    if (c._pointPrimitivesToUpdateIndex === 0) c._propertiesChanged!.fill(0);
  };
  return true;
}

type ComputeActualPosition = (position: Cesium.Cartesian3, frameState: FrameStateLike, modelMatrix: Cesium.Matrix4) => Cesium.Cartesian3 | undefined;
interface FrameStateLike {
  mode: Cesium.SceneMode;
  mapProjection: Cesium.MapProjection;
}

let fast2dInstalled = false;

/**
 * In 2D Cesium places every point on the map on the CPU: an iterative geodetic
 * conversion per point plus several allocations, about 1.5 µs each, so 50 ms per
 * update for the catalogue. This replaces it, for the 2D geographic projection
 * that the viewer uses, by Bowring's closed-form latitude: the same map position
 * to within 5 cm (measured against Cesium on the catalogue), several times faster.
 * Other modes and projections keep Cesium's own code.
 */
export function installFast2dPointProjection(): boolean {
  if (fast2dInstalled) return true;
  const PP = Cesium.PointPrimitive as unknown as { _computeActualPosition?: ComputeActualPosition };
  const original = PP._computeActualPosition;
  if (typeof original !== "function") return false;
  const SCENE2D = Cesium.SceneMode.SCENE2D;
  let lastProjection: Cesium.MapProjection | null = null;
  let a = 0;
  let b = 0;
  let e2 = 0;
  let ep2 = 0;
  const usable = (projection: Cesium.MapProjection) => {
    if (projection !== lastProjection) {
      lastProjection = projection;
      a = 0;
      if (projection instanceof Cesium.GeographicProjection) {
        const r = projection.ellipsoid.radii;
        if (r.x === r.y && r.x > r.z) {
          a = r.x;
          b = r.z;
          e2 = 1 - (b * b) / (a * a);
          ep2 = (a * a) / (b * b) - 1;
        }
      }
    }
    return a > 0;
  };
  PP._computeActualPosition = function (position, frameState, modelMatrix) {
    if (frameState.mode !== SCENE2D || !usable(frameState.mapProjection)) return original(position, frameState, modelMatrix);
    const m = modelMatrix as unknown as ArrayLike<number>;
    const px = position.x;
    const py = position.y;
    const pz = position.z;
    const x = m[0] * px + m[4] * py + m[8] * pz + m[12];
    const y = m[1] * px + m[5] * py + m[9] * pz + m[13];
    const z = m[2] * px + m[6] * py + m[10] * pz + m[14];
    const p = Math.sqrt(x * x + y * y);
    const th = Math.atan2(z * a, p * b);
    const st = Math.sin(th);
    const ct = Math.cos(th);
    const lat = Math.atan2(z + ep2 * b * st * st * st, p - e2 * a * ct * ct * ct);
    const lon = Math.atan2(y, x);
    // Cesium's 2D world coordinates: (height = 0, x = easting, y = northing).
    return new Cesium.Cartesian3(0, lon * a, lat * a);
  };
  fast2dInstalled = true;
  return true;
}
