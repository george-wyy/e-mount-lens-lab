// Minimal JPEG EXIF reader: just the lens numbers 换焦段 needs (35 mm-equivalent focal length, focal length, F-number).
export function readExif(buf) {
  const v = new DataView(buf);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
  let o = 2;
  while (o + 4 < v.byteLength) {
    const marker = v.getUint16(o), len = v.getUint16(o + 2);
    if (marker === 0xffe1 && v.getUint32(o + 4) === 0x45786966) return parseTiff(v, o + 10);
    if ((marker & 0xff00) !== 0xff00) break;
    o += 2 + len;
  }
  return null;
}

function parseTiff(v, t) {
  const le = v.getUint16(t) === 0x4949;
  const u16 = (p) => v.getUint16(p, le), u32 = (p) => v.getUint32(p, le);
  const rat = (p) => { const d = u32(p + 4); return d ? u32(p) / d : null; };
  const out = {};
  const ifd = (p, want) => {
    if (p + 2 > v.byteLength) return;
    const n = u16(p);
    for (let i = 0; i < n; i++) {
      const e = p + 2 + i * 12;
      if (e + 12 > v.byteLength) return;
      const tag = u16(e), type = u16(e + 2);
      if (want.has(tag)) {
        if (tag === 0x8769) ifd(t + u32(e + 8), want);
        else if (type === 5) out[tag] = rat(t + u32(e + 8));
        else if (type === 3) out[tag] = u16(e + 8);
        else if (type === 4) out[tag] = u32(e + 8);
      }
    }
  };
  try {
    ifd(t + u32(t + 4), new Set([0x8769, 0x829d, 0x920a, 0xa405]));
  } catch {
    return null;
  }
  const r = { focal: out[0x920a] || null, focal35: out[0xa405] || null, fno: out[0x829d] || null };
  return r.focal || r.focal35 || r.fno ? r : null;
}
