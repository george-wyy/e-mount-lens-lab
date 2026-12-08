// Asset URLs.
// - asset(p): files under public/, prefixed with Vite's base (so the site works under /repo/ on GitHub Pages).
// - Product photos: the local build reads public/img/; the public build (VITE_REMOTE_IMG=1) loads them from
//   sony.jp so the repository never contains Sony's images. Either way a drawn outline replaces a photo that
//   fails to load.

const BASE = import.meta.env.BASE_URL || '/';
const REMOTE = import.meta.env.VITE_REMOTE_IMG === '1';
const SONY = 'https://www.sony.jp/products/picture/';
// Body model codes whose product photo sits under a different file name on sony.jp.
const CAM_PIC = { 'ILME-FX2': 'ILME-FX2B' };

export const asset = (p) => BASE + String(p).replace(/^\//, '');

let lensByNo = new Map();
let camById = new Map();
export function registerProducts(lenses, cameras) {
  lensByNo = new Map(lenses.map((l) => [l.no, l]));
  camById = new Map(cameras.map((c) => [c.id, c]));
}

function lensSrc(l) {
  return REMOTE ? `${SONY}${l.model}.jpg` : asset(`img/lens/${l.no}.jpg`);
}
function camSrc(c) {
  return REMOTE ? `${SONY}${CAM_PIC[c.model] || c.model}.jpg` : asset(`img/camera/${c.id}.jpg`);
}

// Side-view outline of a lens from its diameter and length (mm), 4:3 like the photos.
export function lensOutline(l) {
  const W = 400, H = 300;
  const d = l?.diameterMm || 75, len = l?.lengthMm || 100;
  const s = Math.min(300 / len, 190 / d);
  const w = len * s, h = d * s, x = (W - w) / 2, y = (H - h) / 2;
  const mount = Math.min(h * 0.72, 60 * s), mw = 8 * s;
  const ring = (fx, fw) => `<rect x="${x + w * fx}" y="${y - 1}" width="${w * fw}" height="${h + 2}" rx="3" fill="#2a2f38"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="#f4f5f7"/>
<rect x="${x - mw}" y="${(H - mount) / 2}" width="${mw}" height="${mount}" fill="#9aa1ab"/>
<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${Math.min(12, h / 8)}" fill="#1b1f26"/>
${ring(0.55, 0.18)}${ring(0.2, 0.12)}
<rect x="${x + w - 3}" y="${y + h * 0.08}" width="3" height="${h * 0.84}" fill="#c9ccd2"/>
<text x="${W / 2}" y="${H - 14}" font-family="system-ui,sans-serif" font-size="15" fill="#6b7280" text-anchor="middle">${(l?.name || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')} · 示意轮廓</text>
</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

// Front outline of a body from width x height (mm).
export function cameraOutline(c) {
  const W = 400, H = 300;
  const bw = c?.widthMm || 125, bh = c?.heightMm || 75;
  const s = Math.min(320 / bw, 200 / bh);
  const w = bw * s, h = bh * s, x = (W - w) / 2, y = (H - h) / 2 + 6;
  const r = Math.min(h * 0.42, 29 * s);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}">
<rect width="${W}" height="${H}" fill="#f4f5f7"/>
<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${10 * s}" fill="#1b1f26"/>
<rect x="${x}" y="${y}" width="${w * 0.22}" height="${h}" rx="${10 * s}" fill="#2a2f38"/>
<circle cx="${x + w * 0.5}" cy="${y + h * 0.55}" r="${r}" fill="#9aa1ab"/>
<circle cx="${x + w * 0.5}" cy="${y + h * 0.55}" r="${r * 0.82}" fill="#0d1014"/>
<text x="${W / 2}" y="${H - 14}" font-family="system-ui,sans-serif" font-size="15" fill="#6b7280" text-anchor="middle">${(c?.name || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')} · 示意轮廓</text>
</svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

function wire(img, src, fallback) {
  img.referrerPolicy = 'no-referrer';
  img.onerror = () => {
    img.onerror = null;
    img.src = fallback;
  };
  img.src = src;
  return img;
}

// Point an <img> at a lens photo (by catalog number), with outline fallback.
export function setLensImg(img, no) {
  const l = lensByNo.get(no);
  if (!l) return img;
  return wire(img, lensSrc(l), lensOutline(l));
}
export function setCameraImg(img, id) {
  const c = camById.get(id);
  if (!c) return img;
  return wire(img, camSrc(c), cameraOutline(c));
}
