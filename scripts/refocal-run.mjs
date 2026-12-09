// Run 换焦段 on a photo and save renders.  ZS=1.5 GAP=5 N=2.8 node scripts/refocal-run.mjs <photo.jpg> <outdir> [focals]
import { createRequire } from 'node:module';
import fs from 'node:fs';
// puppeteer lives in a sibling capture project; override with PUPPETEER_DIR
const require = createRequire(process.env.PUPPETEER_DIR || (process.env.HOME + '/Projects/mylibrary-promo/capture/'));
const puppeteer = require('puppeteer');
const [img, out, fl = '24,50,85,135'] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const b = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: false, defaultViewport: null,
  args: ['--window-size=1480,1060', '--window-position=2600,0'] });
const p = (await b.pages())[0];
await p.setViewport({ width: +(process.env.VW || 1440), height: +(process.env.VH || 900), deviceScaleFactor: 1 });
p.on('pageerror', (e) => console.log('PAGEERROR', e.message));
p.on('console', (m) => (m.text().startsWith('[refocal]') || m.type() === 'error') && console.log(m.text()));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
await p.goto(`${process.env.HOST || "http://localhost:5199"}/${process.env.QS || ''}#tab=refocal`); await sleep(1500);
const b64 = fs.readFileSync(img).toString('base64');
await p.evaluate((b64, o) => __app.views.refocal._test({ url: `data:image/jpeg;base64,${b64}`, ...o }), b64,
  { zs: +(process.env.ZS || 1.5), gap: +(process.env.GAP || 5), n0: +(process.env.N || 2.8) });
const cv = async () => (await p.evaluateHandle(() => document.querySelector('.rf-canvas:not(.rf-gs)'))).screenshot({ type: 'jpeg', quality: 92 });
for (const f of fl.split(',').map(Number)) {
  await p.evaluate((f) => __app.views.refocal._test({ f1: f }), f); await sleep(700);
  fs.writeFileSync(`${out}/sim${f}.jpg`, await cv());
}
await p.evaluate(() => __app.views.refocal._test({ depth: true })); await sleep(600);
fs.writeFileSync(`${out}/depth.jpg`, await cv());
await p.evaluate(() => __app.views.refocal._test({ depth: false })); await sleep(900);
await p.screenshot({ path: `${out}/page.png` });
await b.close();
