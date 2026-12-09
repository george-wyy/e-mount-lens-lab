import catalog from './data/catalog.json';
import prescriptions from './data/prescriptions.json';
import body from './data/body.json';
import cameras from './data/cameras.json';
import { registerProducts } from './assets.js';
import { initStats, track } from './stats.js';

registerProducts(catalog, cameras);

const app = {
  catalog,
  body,
  cameras,
  camera: cameras.find((c) => c.id === (localStorage.getItem('lenslab.camera') || 'zv-e1')) || cameras[0],
  setCamera(id) {
    const c = cameras.find((x) => x.id === id);
    if (!c) return;
    app.camera = c;
    localStorage.setItem('lenslab.camera', id);
    document.getElementById('bodySel').value = id;
    for (const v of Object.values(app.views)) {
      try {
        v.onCamera?.();
      } catch (e) {
        console.error('onCamera', e); // one view failing must not stop the others from updating
      }
    }
  },
  presc: new Map(prescriptions.map((p) => [p.no, p])),
  lens: (no) => catalog.find((l) => l.no === no),
  views: {},
  current: null,
  async go(tab, opts = {}) {
    for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== `view-${tab}`;
    app.views[app.current]?.hide?.();
    app.current = tab;
    if (!app.views[tab]) {
      const root = document.getElementById(`view-${tab}`);
      const mod =
        tab === 'catalog' ? await import('./views/catalog.js') : tab === 'bench' ? await import('./views/bench.js') : tab === 'refocal' ? await import('./views/refocal.js') : await import('./views/studio.js');
      app.views[tab] = mod.create(root, app);
    }
    app.views[tab].show?.(opts);
    const q = new URLSearchParams();
    q.set('tab', tab);
    if (opts.lensNo) q.set('lens', opts.lensNo);
    history.replaceState(null, '', `#${q}`);
    track('view', { tab, lens: opts.lensNo || null });
  },
};

const bodySel = document.getElementById('bodySel');
for (const c of cameras) {
  const o = document.createElement('option');
  o.value = c.id;
  o.textContent = `${c.name} · ${c.format === 'FF' ? '全画幅' : 'APS-C'} ${Math.round(c.megapixels)}MP`;
  bodySel.append(o);
}
bodySel.value = app.camera.id;
bodySel.addEventListener('change', () => app.setCamera(bodySel.value));

for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => app.go(b.dataset.tab));

const q = new URLSearchParams(location.hash.slice(1));
app.go(q.get('tab') || 'catalog', q.get('lens') ? { lensNo: Number(q.get('lens')) } : {});
window.__app = app;
const foot = document.querySelector('.site-foot');
foot?.addEventListener('click', (e) => e.target.tagName !== 'A' && foot.classList.toggle('open'));
initStats(app);
window.addEventListener('hashchange', () => {
  const h = new URLSearchParams(location.hash.slice(1));
  const tab = h.get('tab');
  if (tab && tab !== app.current) app.go(tab, h.get('lens') ? { lensNo: Number(h.get('lens')) } : {});
});
