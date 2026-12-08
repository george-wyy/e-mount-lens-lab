// Sequential ray tracing through a real lens prescription.
// Coordinates: optical axis = +z, light travels toward +z, image plane at z = 0,
// so every surface vertex sits at negative z. Units: mm.

export const LAMBDA = { C: 656.27, d: 587.56, F: 486.13 };

// Two-term Cauchy fit from (nd, vd): n(λ) = A + B/λ²
export function indexAt(nd, vd, lam) {
  if (!nd || nd <= 1) return 1;
  if (lam === LAMBDA.d || !vd) return nd;
  const inv = (l) => 1 / (l * l);
  const B = (nd - 1) / vd / (inv(LAMBDA.F) - inv(LAMBDA.C));
  return nd + B * (inv(lam) - inv(LAMBDA.d));
}

function lagrange(vals, u) {
  // vals at u = 0,1,(2); u in [0, n-1]
  const n = vals.length;
  if (n === 1) return vals[0];
  if (n === 2) return vals[0] + (vals[1] - vals[0]) * u;
  const [a, b, c] = vals;
  // monotone guard: fall back to piecewise linear when the parabola overshoots
  const q = (a * (u - 1) * (u - 2)) / 2 - b * u * (u - 2) + (c * u * (u - 1)) / 2;
  const lin = u <= 1 ? a + (b - a) * u : b + (c - b) * (u - 1);
  const lo = Math.min(a, b, c);
  const hi = Math.max(a, b, c);
  return q < lo || q > hi ? lin : q;
}

export class LensSystem {
  constructor(presc) {
    this.p = presc;
    this.nZoom = presc.zoom.length;
    this.isZoom = this.nZoom > 1;
    this.canFocus = presc.zoom.every((z) => z.focus.length > 1);
    this.zoomT = 0;
    this.focusT = 0;
    this.fStopScale = 1; // 1 = wide open
    // Patent tables are rounded, so the infinity image can sit a fraction of a
    // millimetre off the sensor. Measure that per zoom position and absorb it
    // into the back focus, as a real lens would be shimmed.
    this.bfAdj = presc.zoom.map(() => 0);
    const adj = presc.zoom.map((_, k) => {
      this.zoomT = this.nZoom > 1 ? k / (this.nZoom - 1) : 0;
      this.build();
      return this.infImageShift;
    });
    this.bfAdj = adj;
    this.zoomT = 0;
    this.build();
  }

  // ---- configuration -------------------------------------------------------
  varsAt(zoomT, focusT) {
    const Z = this.p.zoom;
    const u = zoomT * (Z.length - 1);
    const names = Object.keys(Z[0].focus[0].vars);
    const out = {};
    for (const name of names) {
      const perZoom = Z.map((z) => {
        const F = z.focus;
        if (F.length === 1 || focusT <= 0) return F[0].vars[name];
        // parametrize focus by magnification (extension ∝ magnification)
        const mMax = Math.abs(F[F.length - 1].mag) || 1;
        const m = focusT * mMax;
        for (let k = 1; k < F.length; k++) {
          const m0 = Math.abs(F[k - 1].mag);
          const m1 = Math.abs(F[k].mag);
          if (m <= m1 || k === F.length - 1) {
            const t = m1 > m0 ? (m - m0) / (m1 - m0) : 1;
            return F[k - 1].vars[name] + (F[k].vars[name] - F[k - 1].vars[name]) * t;
          }
        }
        return F[0].vars[name];
      });
      out[name] = Math.max(0.01, lagrange(perZoom, u));
    }
    return out;
  }

  build() {
    const { surfaces, zoom } = this.p;
    const vars = this.varsAt(this.zoomT, this.focusT);
    const u = this.zoomT * (zoom.length - 1);
    const n = surfaces.length;
    const S = new Array(n);
    let total = 0;
    const th = surfaces.map((s) => (s.dVar ? vars[s.dVar] ?? 0 : s.d));
    th[n - 1] += lagrange(this.bfAdj, u);
    for (const t of th) total += t;
    let z = -total;
    let stopIndex = -1;
    for (let i = 0; i < n; i++) {
      const s = surfaces[i];
      S[i] = {
        i: s.i,
        type: s.type,
        z,
        c: s.R ? 1 / s.R : 0,
        R: s.R,
        k: s.asph ? s.asph.k : 0,
        A: s.asph ? s.asph.A : null,
        sd: s.sd,
        nd: s.nd || 1,
        vd: s.vd || 0,
        t: th[i],
      };
      if (s.type === 'AS') stopIndex = i;
      z += th[i];
    }
    this.S = S;
    this.stopIndex = stopIndex;
    this.zFront = S[0].z;
    this.totalLength = total;
    const ads = zoom.map((q) => q.ad);
    let stopOpen = stopIndex >= 0 ? S[stopIndex].sd : null;
    if (ads.every((a) => a)) stopOpen = lagrange(ads, u) / 2;
    this.stopOpen = stopOpen;
    this.paraxial();
    // Calibrate the wide-open stop to the F-number the patent states: listed
    // stop diameters are often a few percent generous, and the extra rim rays
    // land where the aspheric terms are no longer valid.
    const fnos = zoom.map((q) => q.fno);
    if (fnos.every((f) => f)) {
      const stated = lagrange(fnos, u);
      if (stated > this.fnoOpen) {
        this.stopOpen *= this.fnoOpen / stated;
        this.epRadiusOpen *= this.fnoOpen / stated;
        this.fnoOpen = stated;
        this.fno = stated;
        this.epRadius = this.epRadiusOpen;
      }
    }
    this.stopRadius = this.stopOpen * this.fStopScale;
  }

  setState({ zoomT, focusT, fNumber } = {}) {
    if (zoomT !== undefined) this.zoomT = Math.min(1, Math.max(0, zoomT));
    if (focusT !== undefined) this.focusT = Math.min(1, Math.max(0, focusT));
    this.fStopScale = 1;
    this.build();
    if (fNumber !== undefined && fNumber > this.fnoOpen) {
      this.fStopScale = this.fnoOpen / fNumber;
      this.stopRadius = this.stopOpen * this.fStopScale;
    }
    this.fno = this.fnoOpen / this.fStopScale;
    this.epRadius = this.epRadiusOpen * this.fStopScale;
  }

  // ---- paraxial ------------------------------------------------------------
  // returns [A,B,C,D] mapping (y,u) just before surface `from` to the plane of
  // surface `to` (exclusive: before refraction at `to`), or to the image plane
  // when to === S.length
  matrix(from, to) {
    const S = this.S;
    const run = (y, uu) => {
      let n = from > 0 ? S[from - 1].nd : 1;
      for (let i = from; i < to; i++) {
        const s = S[i];
        const n2 = s.nd;
        uu = (n * uu - y * s.c * (n2 - n)) / n2;
        y += s.t * uu;
        n = n2;
      }
      return [y, uu];
    };
    const [A, C] = run(1, 0);
    const [B, D] = run(0, 1);
    return [A, B, C, D];
  }

  paraxial() {
    const S = this.S;
    const [A, B, C] = this.matrix(0, S.length);
    this.efl = -1 / C;
    // object distance (from first vertex) conjugate to the image plane
    this.objectDistance = Math.abs(A) < 1e-9 ? Infinity : -B / A;
    if (this.objectDistance < 0 || this.objectDistance > 1e7) this.objectDistance = Infinity;
    // defocus of the infinity image from the sensor (>0: image behind the sensor)
    this.infImageShift = -A / C;
    if (this.stopIndex >= 0) {
      const [a, b] = this.matrix(0, this.stopIndex);
      this.zEP = this.zFront + b / a;
      this.epRadiusOpen = Math.abs(this.stopOpen / a);
    } else {
      this.zEP = this.zFront;
      this.epRadiusOpen = S[0].sd;
    }
    this.fnoOpen = Math.abs(this.efl) / (2 * this.epRadiusOpen);
    this.fno = this.fnoOpen;
    this.epRadius = this.epRadiusOpen;
    this.magnification =
      this.objectDistance === Infinity ? 0 : 1 / (A + C * this.objectDistance) ; // y_img / y_obj
  }

  // ---- real ray trace ------------------------------------------------------
  // o, d: arrays [x,y,z]; d normalized. Returns { ok, x, y, path, blockedAt }.
  // path (if wanted) is a flat array of xyz points starting with the origin.
  trace(ox, oy, oz, dx, dy, dz, lam = LAMBDA.d, wantPath = false, zEnd = 0) {
    const S = this.S;
    const path = wantPath ? [ox, oy, oz] : null;
    let n1 = 1;
    for (let i = 0; i < S.length; i++) {
      const s = S[i];
      const pz = oz - s.z;
      const c = s.c;
      // sphere / plane intersection
      const od = ox * dx + oy * dy + pz * dz;
      const oo = ox * ox + oy * oy + pz * pz;
      const Bq = c * od - dz;
      const Cq = c * oo - 2 * pz;
      const disc = Bq * Bq - c * Cq;
      if (disc < 0) return { ok: false, blockedAt: i, path };
      let t = Cq / (-Bq + Math.sqrt(disc));
      let x = ox + t * dx;
      let y = oy + t * dy;
      let zz = pz + t * dz;
      let r2 = x * x + y * y;
      let dsag; // d(sag)/d(r²)
      if (s.A || s.k) {
        // Newton refinement on the aspheric sag
        for (let it = 0; it < 12; it++) {
          const q2 = 1 - (1 + s.k) * c * c * r2;
          if (q2 <= 0) return { ok: false, blockedAt: i, path };
          const q = Math.sqrt(q2);
          let sag = (c * r2) / (1 + q);
          dsag = c / (2 * q);
          if (s.A) {
            let pw = r2; // r^2
            for (let j = 0; j < s.A.length; j++) {
              // term A_j * r^(4+2j) = A_j * r2^(2+j)
              dsag += s.A[j] * (2 + j) * pw;
              pw *= r2;
              sag += s.A[j] * pw;
            }
          }
          const F = zz - sag;
          if (Math.abs(F) < 1e-10) break;
          const Fp = dz - dsag * 2 * (x * dx + y * dy);
          const dt = F / Fp;
          t -= dt;
          x = ox + t * dx;
          y = oy + t * dy;
          zz = pz + t * dz;
          r2 = x * x + y * y;
        }
      } else {
        const q2 = 1 - c * c * r2;
        dsag = q2 > 0 ? c / (2 * Math.sqrt(q2)) : 0;
      }
      ox = x;
      oy = y;
      oz = zz + s.z;
      if (wantPath) path.push(ox, oy, oz);
      const lim = i === this.stopIndex ? this.stopRadius : s.sd;
      if (lim && r2 > lim * lim * 1.0002) return { ok: false, blockedAt: i, path };
      const n2 = s.nd > 1 ? indexAt(s.nd, s.vd, lam) : 1;
      if (n2 !== n1) {
        // normal (pointing +z)
        let nx = -2 * x * dsag;
        let ny = -2 * y * dsag;
        const nl = 1 / Math.sqrt(nx * nx + ny * ny + 1);
        nx *= nl;
        ny *= nl;
        const nz = nl;
        const cosI = dx * nx + dy * ny + dz * nz;
        const mu = n1 / n2;
        const sin2 = mu * mu * (1 - cosI * cosI);
        if (sin2 > 1) return { ok: false, blockedAt: i, path };
        const kk = Math.sqrt(1 - sin2) - mu * cosI;
        dx = mu * dx + kk * nx;
        dy = mu * dy + kk * ny;
        dz = mu * dz + kk * nz;
        n1 = n2;
      }
    }
    // propagate to the plane z = zEnd
    const t = (zEnd - oz) / dz;
    ox += t * dx;
    oy += t * dy;
    if (wantPath) path.push(ox, oy, zEnd);
    return { ok: true, x: ox, y: oy, dx, dy, dz, path };
  }

  // Build a launch function for an object point. field: {angleDeg} for an
  // object at infinity, or {dist, height} (dist measured from the front vertex).
  launcher(field) {
    const zStart = this.zFront - Math.max(8, this.S[0].sd * 0.6);
    if (field.dist === undefined || field.dist === Infinity) {
      const th = ((field.angleDeg || 0) * Math.PI) / 180;
      const dy = Math.sin(th);
      const dz = Math.cos(th);
      // aim at pupil-plane point (px,py); start on the plane z = zStart
      return (px, py) => {
        const t = (this.zEP - zStart) / dz;
        return [px, py - t * dy, zStart, 0, dy, dz];
      };
    }
    const zo = this.zFront - field.dist;
    const ho = field.height || 0;
    return (px, py) => {
      let dx = px;
      let dy = py - ho;
      let dz = this.zEP - zo;
      const l = Math.hypot(dx, dy, dz);
      dx /= l;
      dy /= l;
      dz /= l;
      if (zo < zStart) {
        const t = (zStart - zo) / dz;
        return [dx * t, ho + dy * t, zStart, dx, dy, dz, zo, ho];
      }
      return [0, ho, zo, dx, dy, dz, zo, ho];
    };
  }

  // Range of pupil-plane y (at x=0) that actually gets through for a field.
  passRange(launch, lam = LAMBDA.d) {
    const R = this.epRadiusOpen;
    const span = Math.max(4 * R, this.S[0].sd * 1.5);
    const N = 240;
    let lo = null;
    let hi = null;
    let best = null;
    for (let k = 0; k <= N; k++) {
      const py = -span + (2 * span * k) / N;
      const r = launch(0, py);
      if (this.trace(r[0], r[1], r[2], r[3], r[4], r[5], lam).ok) {
        // keep the contiguous run nearest the pupil centre
        if (lo === null) lo = py;
        hi = py;
      } else if (lo !== null) {
        const cand = [lo, hi];
        if (!best || Math.abs((cand[0] + cand[1]) / 2) < Math.abs((best[0] + best[1]) / 2)) best = cand;
        lo = hi = null;
      }
    }
    if (lo !== null) {
      const cand = [lo, hi];
      if (!best || Math.abs((cand[0] + cand[1]) / 2) < Math.abs((best[0] + best[1]) / 2)) best = cand;
    }
    return best; // null when nothing passes
  }

  // Meridional fan of n rays with paths, for drawing.
  fan(field, n, lam = LAMBDA.d, zEnd = 0) {
    const launch = this.launcher(field);
    const range = this.passRange(launch, lam);
    if (!range) return [];
    const [lo, hi] = range;
    const rays = [];
    for (let k = 0; k < n; k++) {
      const f = n === 1 ? 0.5 : k / (n - 1);
      const py = lo + (hi - lo) * (0.02 + 0.96 * f);
      const r = launch(0, py);
      const res = this.trace(r[0], r[1], r[2], r[3], r[4], r[5], lam, true, zEnd);
      if (r.length > 6 && res.path) res.path.unshift(0, r[7], r[6]);
      res.pupil = f * 2 - 1;
      rays.push(res);
    }
    return rays;
  }

  // 3D bundle: rings of rays over the pupil.
  bundle(field, rings, lam = LAMBDA.d, zEnd = 0) {
    const launch = this.launcher(field);
    const range = this.passRange(launch, lam);
    if (!range) return [];
    const cy = (range[0] + range[1]) / 2;
    const ry = (range[1] - range[0]) / 2;
    const rx = Math.max(ry, this.epRadius);
    const rays = [];
    for (let j = 1; j <= rings; j++) {
      const m = 6 * j;
      for (let k = 0; k < m; k++) {
        const a = (2 * Math.PI * k) / m;
        const r = launch((rx * 1.02 * j * Math.cos(a)) / rings, cy + (ry * 0.98 * j * Math.sin(a)) / rings);
        const res = this.trace(r[0], r[1], r[2], r[3], r[4], r[5], lam, true, zEnd);
        if (r.length > 6 && res.path) res.path.unshift(0, r[7], r[6]);
        if (res.ok) rays.push(res);
      }
    }
    return rays;
  }

  // Spot diagram at the plane z = zEnd: intersection points for 3 wavelengths.
  spot(field, zEnd = 0, grid = 21) {
    const launch = this.launcher(field);
    const range = this.passRange(launch);
    const out = { pts: { C: [], d: [], F: [] }, cx: 0, cy: 0, rms: 0, n: 0, total: 0, geoR: 0 };
    if (!range) return out;
    const cyP = (range[0] + range[1]) / 2;
    const ryP = (range[1] - range[0]) / 2;
    const rxP = Math.max(ryP, this.epRadius) * 1.05;
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (const key of ['C', 'd', 'F']) {
      const lam = LAMBDA[key];
      for (let a = 0; a < grid; a++) {
        for (let b = 0; b < grid; b++) {
          const ux = (a / (grid - 1)) * 2 - 1;
          const uy = (b / (grid - 1)) * 2 - 1;
          if (key === 'd') out.total++;
          const r = launch(ux * rxP, cyP + uy * ryP * 1.05);
          const res = this.trace(r[0], r[1], r[2], r[3], r[4], r[5], lam, false, zEnd);
          if (!res.ok) continue;
          out.pts[key].push(res.x, res.y);
          if (key === 'd') {
            sx += res.x;
            sy += res.y;
            n++;
          }
        }
      }
    }
    if (!n) return out;
    out.cx = sx / n;
    out.cy = sy / n;
    let s2 = 0;
    let mx = 0;
    const P = out.pts.d;
    for (let i = 0; i < P.length; i += 2) {
      const d2 = (P[i] - out.cx) ** 2 + (P[i + 1] - out.cy) ** 2;
      s2 += d2;
      if (d2 > mx) mx = d2;
    }
    out.rms = Math.sqrt(s2 / n);
    out.geoR = Math.sqrt(mx);
    out.n = n;
    return out;
  }

  // focusT that brings an object at `dist` (from front vertex) into focus
  focusForDistance(dist) {
    if (!this.canFocus) return 0;
    if (dist === Infinity) return 0;
    const keepT = this.focusT;
    let lo = 0;
    let hi = 1;
    const od = (t) => {
      this.focusT = t;
      this.build();
      return this.objectDistance;
    };
    const near = od(1);
    let res;
    if (dist <= near) res = 1;
    else {
      for (let i = 0; i < 28; i++) {
        const mid = (lo + hi) / 2;
        if (od(mid) > dist) lo = mid;
        else hi = mid;
      }
      res = (lo + hi) / 2;
    }
    this.focusT = keepT;
    this.build();
    return res;
  }
}
