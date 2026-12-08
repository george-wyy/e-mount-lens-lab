// Anonymous usage statistics, only when the hosted site sets self.LENSLAB_SITE.stats (see public/site.js).
// A random device id in localStorage, no cookies, no personal data: which tabs, lessons, lenses and buttons get used.
const URL_ = self.LENSLAB_SITE?.stats;
export const statsOn = !!URL_;
const rid = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
let dev = '', visit = '', src = '', queue = [], t0 = Date.now();
export function track(type, data = {}) {
  if (!statsOn) return;
  queue.push({ ts: Date.now(), type, ...data });
  if (queue.length >= 40) flush();
}
function flush(beacon) {
  if (!queue.length) return;
  const body = JSON.stringify({ dev, visit, v: '1', src, ev: queue.splice(0, 60) });
  if (beacon && navigator.sendBeacon) navigator.sendBeacon(URL_, new Blob([body], { type: 'application/json' }));
  else fetch(URL_, { method: 'POST', body, headers: { 'content-type': 'application/json' }, keepalive: true }).catch(() => {});
}
export function initStats(app) {
  if (!statsOn) return;
  dev = localStorage.getItem('lenslab.dev') || rid();
  localStorage.setItem('lenslab.dev', dev);
  visit = rid();
  const q = new URLSearchParams(location.search);
  let ref = '';
  try { ref = document.referrer ? new URL(document.referrer).hostname : ''; } catch {}
  src = q.get('utm_source') || q.get('from') || (ref && ref !== location.hostname ? ref : 'direct');
  const n = Number(localStorage.getItem('lenslab.visits') || 0) + 1;
  localStorage.setItem('lenslab.visits', String(n));
  track('open', { n, w: innerWidth, h: innerHeight, cam: app.camera?.id });
  document.getElementById('statsNote')?.removeAttribute('hidden');
  // clicks on controls: the visible label + the tab is enough to tell lessons, lenses, models and jumps apart
  addEventListener('click', (e) => {
    const b = e.target.closest('button, .lesson, [role="tab"], a, select, input[type="checkbox"]');
    if (!b) return;
    const label = (b.getAttribute('aria-label') || b.textContent || b.title || b.name || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    track('click', { tab: app.current, label, cls: String(b.className || '').split(' ')[0].slice(0, 20) });
  }, true);
  addEventListener('change', (e) => {
    if (e.target.tagName === 'SELECT') track('select', { tab: app.current, id: e.target.id || '', value: String(e.target.value).slice(0, 40) });
  }, true);
  let lastHash = '';
  const onHash = () => { if (location.hash !== lastHash) { lastHash = location.hash; const h = new URLSearchParams(location.hash.slice(1)); track('view', { tab: h.get('tab'), lens: h.get('lens') }); } };
  setInterval(() => { onHash(); flush(); }, 15000);
  setTimeout(onHash, 1500);
  addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { track('leave', { sec: Math.round((Date.now() - t0) / 1000), tab: app.current }); flush(true); }
    else t0 = Date.now();
  });
}
