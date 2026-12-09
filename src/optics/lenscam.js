// A real lens as a camera for re-rendering a 3D scene (换焦段 with a lens prescription instead of a pinhole).
// Everything a splat renderer needs from the optical design, at a given subject distance:
//  - where the centre of perspective is (entrance pupil), measured from the sensor
//  - the real magnification there (focus breathing included) → the pinhole focal length that matches it
//  - radial distortion of the subject plane (chief rays traced through every surface)
//  - entrance pupil radius at the chosen F-number → depth-of-field blur
// Units: mm inside the lens engine, metres outside. The engine's sensor plane is z = 0, object side is -z.
import { LensSystem } from './system.js';

// chief ray image height for an object point at height h (mm) on a plane `dist` mm in front of the first vertex
function chiefImage(sys, dist, h) {
  const L = sys.launcher({ dist, height: h });
  const r = L(0, 0); // aimed at the paraxial entrance pupil centre
  const t = sys.trace(r[0], r[1], r[2], r[3], r[4], r[5]);
  return t.ok ? t.y : NaN;
}

export function lensCamera(presc, { distM, fNumber, zoomT = 0 }) {
  const sys = new LensSystem(presc);
  sys.setState({ zoomT });
  const dSensor = distM * 1000; // subject distance from the sensor plane (how cameras state it)
  const dVertex = dSensor + sys.zFront; // zFront < 0: first vertex sits in front of the sensor
  const focusT = sys.focusForDistance(dVertex);
  sys.setState({ zoomT, focusT, fNumber });
  const zEP = sys.zEP; // entrance pupil, mm (negative = in front of the sensor)
  const dEP = dSensor + zEP; // subject → pupil
  // magnification from a small chief ray (real trace), and the distortion curve across the frame
  const h0 = dEP * 0.002;
  const m = Math.abs(chiefImage(sys, dVertex, h0) / h0);
  const fEff = m * dEP; // pinhole at the pupil with this focal length images the subject plane at the same size
  const diag = 21.633; // half diagonal of 36×24
  const curve = [];
  for (let k = 1; k <= 12; k++) {
    const rIdeal = (diag * k) / 12;
    const h = rIdeal / m;
    const r = Math.abs(chiefImage(sys, dVertex, h));
    curve.push([rIdeal, Number.isFinite(r) ? r / rIdeal - 1 : null]);
  }
  return {
    name: presc.name,
    efl: sys.efl,
    focusT,
    fno: sys.fno,
    epRadiusMm: sys.epRadius,
    pupilFromSensorM: -zEP / 1000,
    subjectToPupilM: dEP / 1000,
    magnification: m,
    fEffMm: fEff,
    distortion: curve, // [ideal radius on sensor mm, relative error]
  };
}

// The pupil distance at which a lens renders the subject plane at magnification `m` (to match another shot):
// solve lensCamera(dist).magnification = m by bisection on the sensor distance.
export function distanceForMagnification(presc, m, { fNumber, zoomT = 0, lo = 0.2, hi = 60 } = {}) {
  let a = lo, b = hi;
  for (let i = 0; i < 40; i++) {
    const mid = Math.sqrt(a * b);
    const c = lensCamera(presc, { distM: mid, fNumber, zoomT });
    if (c.magnification > m) a = mid;
    else b = mid;
  }
  return lensCamera(presc, { distM: Math.sqrt(a * b), fNumber, zoomT });
}
