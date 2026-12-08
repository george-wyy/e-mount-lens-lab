// Geometry of the glass elements, shared by the 2D sketch and the 3D bench.

export function sag(s, r) {
  const r2 = r * r;
  const q2 = 1 - (1 + s.k) * s.c * s.c * r2;
  if (q2 <= 0) return NaN;
  let z = (s.c * r2) / (1 + Math.sqrt(q2));
  if (s.A) {
    let pw = r2;
    for (let j = 0; j < s.A.length; j++) {
      pw *= r2;
      z += s.A[j] * pw;
    }
  }
  return z;
}

function safeHeight(s, h) {
  let hh = h;
  for (let k = 0; k < 40 && !Number.isFinite(sag(s, hh)); k++) hh *= 0.97;
  return hh;
}

export const GLASS = {
  asph: { color: '#ff9d4d', label: '非球面' },
  ed: { color: '#5fe0a0', label: '低色散 (νd ≥ 80)' },
  hi: { color: '#b08cff', label: '高折射 (nd ≥ 1.85)' },
  std: { color: '#7fb4e6', label: '普通玻璃' },
  cover: { color: '#59606c', label: '传感器保护玻璃' },
};

export function glassClass(e) {
  if (e.cover) return 'cover';
  if (e.asph) return 'asph';
  if (e.vd >= 80) return 'ed';
  if (e.nd >= 1.85) return 'hi';
  return 'std';
}

// One entry per glass element: outline of the upper half as [z, r] points,
// starting on the axis at the front vertex and ending on the axis at the rear.
export function elements(sys, steps = 28) {
  const S = sys.S;
  const out = [];
  for (let i = 0; i < S.length - 1; i++) {
    const a = S[i];
    if (a.nd <= 1) continue;
    const b = S[i + 1];
    const h1 = safeHeight(a, a.sd || b.sd || 10);
    const h2 = safeHeight(b, b.sd || a.sd || 10);
    const H = Math.max(h1, h2);
    const pts = [];
    for (let k = 0; k <= steps; k++) {
      const r = (h1 * k) / steps;
      pts.push([a.z + sag(a, r), r]);
    }
    if (h1 < H) pts.push([a.z + sag(a, h1), H]);
    if (h2 < H) pts.push([b.z + sag(b, h2), H]);
    for (let k = steps; k >= 0; k--) {
      const r = (h2 * k) / steps;
      pts.push([b.z + sag(b, r), r]);
    }
    const e = {
      index: i,
      pts,
      nd: a.nd,
      vd: a.vd,
      asph: !!(a.A || a.k || b.A || b.k),
      cover: a.type === 'CG',
      H,
    };
    e.cls = glassClass(e);
    out.push(e);
  }
  return out;
}

// 2D cross-section sketch on a canvas (used in the catalog detail panel).
export function drawSketch(canvas, sys, rays = true) {
  const dpr = window.devicePixelRatio || 1;
  const W = canvas.clientWidth;
  const Hh = canvas.clientHeight;
  canvas.width = W * dpr;
  canvas.height = Hh * dpr;
  const g = canvas.getContext('2d');
  g.scale(dpr, dpr);
  g.clearRect(0, 0, W, Hh);
  const els = elements(sys);
  const maxR = Math.max(22, ...els.map((e) => e.H));
  const z0 = sys.zFront - 6;
  const scale = Math.min((W - 16) / (0 - z0 + 4), (Hh - 14) / (2 * maxR));
  const X = (z) => 8 + (z - z0) * scale;
  const Y = (r) => Hh / 2 - r * scale;
  g.strokeStyle = '#2a2f38';
  g.beginPath();
  g.moveTo(0, Hh / 2);
  g.lineTo(W, Hh / 2);
  g.stroke();
  if (rays) {
    g.lineWidth = 0.7;
    const half = (Math.atan(21.6 / sys.efl) * 180) / Math.PI;
    for (const [ang, col] of [[0, 'rgba(255,208,138,.75)'], [half * 0.7, 'rgba(79,209,197,.6)']]) {
      g.strokeStyle = col;
      for (const ray of sys.fan({ angleDeg: ang }, 7)) {
        const p = ray.path;
        g.beginPath();
        for (let i = 0; i < p.length; i += 3) (i ? g.lineTo : g.moveTo).call(g, X(p[i + 2]), Y(p[i + 1]));
        g.stroke();
      }
    }
  }
  g.lineWidth = 1;
  for (const e of els) {
    const col = GLASS[e.cls].color;
    g.beginPath();
    e.pts.forEach(([z, r], i) => (i ? g.lineTo : g.moveTo).call(g, X(z), Y(r)));
    for (let i = e.pts.length - 1; i >= 0; i--) g.lineTo(X(e.pts[i][0]), Y(-e.pts[i][1]));
    g.closePath();
    g.fillStyle = col + '55';
    g.strokeStyle = col;
    g.fill();
    g.stroke();
  }
  if (sys.stopIndex >= 0) {
    const zs = sys.S[sys.stopIndex].z;
    g.strokeStyle = '#e7e9ee';
    g.lineWidth = 2;
    for (const sgn of [1, -1]) {
      g.beginPath();
      g.moveTo(X(zs), Y(sgn * sys.stopRadius));
      g.lineTo(X(zs), Y(sgn * (sys.stopRadius + maxR * 0.35)));
      g.stroke();
    }
  }
  g.strokeStyle = '#4fd1c5';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(X(0), Y(11.9));
  g.lineTo(X(0), Y(-11.9));
  g.stroke();
}
