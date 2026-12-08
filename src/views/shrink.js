// Phones: GPU memory is the limit (iOS Safari kills the page well before a desktop would), so textures of loaded
// models are halved in each dimension before their first upload: a quarter of the memory each.
export const PHONE = typeof matchMedia === 'function' && (matchMedia('(pointer: coarse)').matches || innerWidth <= 720);

const done = new WeakSet();
function half(t, max) {
  const img = t?.image;
  if (!img || done.has(t)) return;
  done.add(t);
  const w = img.width, h = img.height;
  if (!w || !h || Math.max(w, h) <= max) return;
  const k = max / Math.max(w, h);
  const c = document.createElement('canvas');
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  img.close?.(); // ImageBitmap
  t.image = c;
  t.needsUpdate = true;
}

/** Shrink every texture under `root` to at most `max` px on a side (phones only; no-op elsewhere). */
export function shrinkTextures(root, max = 512) {
  if (!PHONE) return root;
  root.traverse((o) => {
    for (const m of [].concat(o.material || [])) for (const k in m) if (m[k]?.isTexture) half(m[k], max);
  });
  return root;
}
