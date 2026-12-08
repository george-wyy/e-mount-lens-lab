// Sanity check: computed paraxial values vs the values stated in the patents.
import { readFileSync } from 'node:fs';
import { LensSystem } from '../src/optics/system.js';

const P = JSON.parse(readFileSync(new URL('../src/data/prescriptions.json', import.meta.url)));
const pad = (s, n) => String(s).padEnd(n);
const f = (x, d = 2) => (Number.isFinite(x) ? x.toFixed(d) : String(x));
console.log(pad('lens', 34), pad('zoom', 5), pad('EFL calc/stated', 18), pad('F# calc/stated', 16), pad('infShift', 9), pad('near calc/stated', 20), pad('rms0 µm', 8), 'rmsEdge µm / pass%');
let bad = 0;
for (const p of P) {
  const sys = new LensSystem(p);
  for (let k = 0; k < sys.nZoom; k++) {
    const zt = sys.nZoom > 1 ? k / (sys.nZoom - 1) : 0;
    sys.setState({ zoomT: zt, focusT: 0 });
    const st = p.zoom[k];
    const efl = sys.efl;
    const fno = sys.fnoOpen;
    const shift = sys.infImageShift;
    const s0 = sys.spot({ angleDeg: 0 });
    const half = (Math.atan(p.imageDiagonal / 2 / efl) * 180) / Math.PI;
    const s1 = sys.spot({ angleDeg: half * 0.7 });
    let near = '-';
    if (st.focus.length > 1) {
      sys.setState({ zoomT: zt, focusT: 1 });
      near = `${f(sys.objectDistance, 0)}/${f(st.focus[st.focus.length - 1].d0, 0)}`;
    }
    const eflErr = Math.abs(efl - st.f) / st.f;
    const flag = eflErr > 0.02 || Math.abs(shift) > 0.3 || s0.rms * 1000 > 40 ? '  <<<' : '';
    if (flag) bad++;
    console.log(
      pad(p.name, 34), pad(k, 5), pad(`${f(efl)}/${st.f}`, 18), pad(`${f(fno)}/${st.fno}`, 16), pad(f(shift, 3), 9), pad(near, 20),
      pad(f(s0.rms * 1000, 1), 8), `${f(s1.rms * 1000, 1)} / ${Math.round((100 * s1.n) / Math.max(1, s1.total))}%${flag}`
    );
  }
}
console.log(bad ? `\n${bad} rows flagged` : '\nall rows within tolerance');
