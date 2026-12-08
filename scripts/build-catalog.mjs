// Merge the two researched spec tables into src/data/catalog.json and mark
// which lenses have a patent prescription available for ray tracing.
import { readFileSync, writeFileSync } from 'node:fs';
const R = (p) => JSON.parse(readFileSync(new URL(p, import.meta.url)));
const all = [...R('../research/catalog_A.json'), ...R('../research/catalog_B.json')].sort((a, b) => a.no - b.no);
const presc = new Set(R('../src/data/prescriptions.json').map((p) => p.no));
for (const l of all) l.hasPrescription = presc.has(l.no);
writeFileSync(new URL('../src/data/catalog.json', import.meta.url), JSON.stringify(all));
writeFileSync(new URL('../src/data/body.json', import.meta.url), JSON.stringify(R('../research/zve1_body.json')));
import { existsSync } from 'node:fs';
if (existsSync(new URL('../research/cameras.json', import.meta.url))) {
  const cams = R('../research/cameras.json').filter((c) => c.sensorWmm && c.imageWpx);
  writeFileSync(new URL('../src/data/cameras.json', import.meta.url), JSON.stringify(cams));
  console.log(`cameras: ${cams.length}`);
}
console.log(`catalog: ${all.length} lenses, ${all.filter((l) => l.hasPrescription).length} with prescriptions, ${all.filter((l) => !l.verified).length} flagged unverified`);
