// Ground truth for 换焦段: render the studio at 35 mm (input) and at other focals from farther back (truth),
// then run 换焦段 on the 35 mm frame and save its output next to the truth.  node scripts/refocal-truth.mjs <outdir>
import { createRequire } from 'node:module';
import fs from 'node:fs';
// puppeteer lives in a sibling capture project; override with PUPPETEER_DIR
const require = createRequire(process.env.PUPPETEER_DIR || (process.env.HOME + '/Projects/mylibrary-promo/capture/'));
const puppeteer = require('puppeteer');
const out = process.argv[2] || 'refocal-out';
fs.mkdirSync(out, { recursive: true });
const D0 = +(process.env.D0 || 1.3), N = +(process.env.N || 2.8), BG = +(process.env.BG || 6);
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: false, defaultViewport: null,
  args: ['--window-size=1480,1060', '--window-position=2600,0', '--host-resolver-rules=MAP www.sony.jp 127.0.0.1:9'] });
const p = (await b.pages())[0];
await p.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
p.on('pageerror', (e) => console.log('PAGEERROR', e.message));
p.on('console', (m) => m.text().startsWith('[refocal]') && console.log(m.text()));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await p.goto('http://localhost:5199/#tab=studio'); await sleep(9000);
await p.addStyleTag({ content: '.ov-wrap,.faces,.vf-info,.hud,.lesson-cap{display:none!important}' });
const grab = async (f, d) => {
  await p.evaluate((f, d, N, BG) => { const v = __app.views.studio; Object.assign(v._st, { f, D: d, focus: d, N, lock: true, aspect: '3:2', bgDist: BG }); v._sync(); }, f, d, N, BG);
  await sleep(2500);
  const h = await p.evaluateHandle(() => __app.views.studio._canvas);
  return h.screenshot({ type: 'jpeg', quality: 95 });
};
const save = (name, buf) => fs.writeFileSync(`${out}/${name}`, buf);
save('in35.jpg', await grab(35, D0));
for (const f of [24, 85, 135]) save(`truth${f}.jpg`, await grab(f, (D0 * f) / 35));
// run 换焦段 on the 35 mm frame
const GAP = +(process.env.GAP || 4.7);
await p.goto('http://localhost:5199/#tab=refocal'); await sleep(1500);
const b64 = fs.readFileSync(`${out}/in35.jpg`).toString('base64');
await p.evaluate(async (b64, D0, N, GAP) => {
  const v = __app.views.refocal;
  await v._test({ url: `data:image/jpeg;base64,${b64}`, zs: D0, n0: N, gap: GAP });
}, b64, D0, N, GAP);
for (const f of [24, 85, 135]) {
  await p.evaluate((f) => __app.views.refocal._test({ f1: f }), f);
  await sleep(800);
  const h = await p.evaluateHandle(() => document.querySelector('.rf-canvas:not(.rf-gs)'));
  save(`sim${f}.jpg`, await h.screenshot({ type: 'jpeg', quality: 95 }));
}
await p.evaluate(() => __app.views.refocal._test({ f1: 85, depth: true }));
await sleep(800);
save('depth.jpg', await (await p.evaluateHandle(() => document.querySelector('.rf-canvas:not(.rf-gs)'))).screenshot({ type: 'jpeg' }));
await p.evaluate(() => __app.views.refocal._test({ depth: false }));
await sleep(600);
await p.screenshot({ path: `${out}/page.png` });
await b.close();
