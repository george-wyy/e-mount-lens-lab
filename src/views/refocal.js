// 换焦段：一张照片 → 其他焦段大概什么样。
// 不是生成式 AI 编画面：浏览器里用 Depth Anything V2 估出每个像素的远近，把照片还原成一层「浮雕」，
// 再把虚拟相机往后退（长焦）或往前凑（广角）重新拍一张，人保持一样大。背景放大/缩小、脸的透视、
// 原有虚化的放大都由几何关系自然得到；要额外的虚化再按薄透镜公式补。
import * as THREE from 'three';
import { el, slider, seg } from '../ui.js';
import { track } from '../stats.js';
import { readExif } from '../exif.js';
import { SplatView, sharpAvailable, sharpPredict } from './refocal-gs.js';
import { detectFace, faceDistance, noseBoost } from './refocal-face.js';

const FOCALS = [16, 24, 35, 50, 85, 135, 200];
const GRID = 320; // depth mesh resolution on the long side
const BASE = import.meta.env.BASE_URL || '/';

// ---------- depth model (lazy) ----------
let depthPipe = null;
// dev: the model files sit in public/ml (gitignored, scripts/fetch-assets.sh). Hosted site: Hugging Face, or its
// mainland mirror when huggingface.co doesn't answer quickly (it's blocked in mainland China).
async function pickHost() {
  const probe = (u) => fetch(u, { method: 'HEAD', signal: AbortSignal.timeout(2500) }).then((r) => r.ok || r.status < 400).catch(() => false);
  if (await probe('https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/config.json')) return 'https://huggingface.co/';
  return 'https://hf-mirror.com/';
}
async function getDepth(onStatus) {
  if (depthPipe) return depthPipe;
  onStatus('准备深度模型…');
  const T = await import('@huggingface/transformers');
  const local = import.meta.env.DEV && !/[?&]remote/.test(location.search);
  let id = 'onnx-community/depth-anything-v2-small';
  if (local) {
    T.env.allowLocalModels = true;
    T.env.allowRemoteModels = false;
    T.env.localModelPath = `${BASE}ml/`;
    id = 'depth-anything-v2-small';
  } else {
    T.env.allowLocalModels = false;
    T.env.remoteHost = await pickHost();
  }
  const forceCpu = /[?&]cpu/.test(location.search);
  const gpu = !forceCpu && !!navigator.gpu && !!(await navigator.gpu.requestAdapter().catch(() => null));
  const opts = gpu ? { device: 'webgpu', dtype: 'fp16' } : { device: 'wasm', dtype: 'q8' };
  onStatus(`下载深度模型（${gpu ? '约 50 MB' : '约 27 MB'}，只需一次）…`);
  depthPipe = await T.pipeline('depth-estimation', id, {
    ...opts,
    progress_callback: (p) => p.status === 'progress' && p.total > 5e6 && onStatus(`下载深度模型 ${Math.round(p.progress)}%`),
  });
  depthPipe.gpu = gpu;
  return depthPipe;
}

// ---------- small image helpers ----------
function fitCanvas(img, maxSide) {
  const s = Math.min(1, maxSide / Math.max(img.width, img.height));
  const c = document.createElement('canvas');
  c.width = Math.round(img.width * s);
  c.height = Math.round(img.height * s);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}
// bilinear sample of a float map
function sampleMap(m, w, h, x, y) {
  x = Math.min(Math.max(x, 0), w - 1);
  y = Math.min(Math.max(y, 0), h - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const x1 = Math.min(x0 + 1, w - 1), y1 = Math.min(y0 + 1, h - 1);
  const fx = x - x0, fy = y - y0;
  return (m[y0 * w + x0] * (1 - fx) + m[y0 * w + x1] * fx) * (1 - fy) + (m[y1 * w + x0] * (1 - fx) + m[y1 * w + x1] * fx) * fy;
}
// push-pull hole filling: values where mask=1 are kept, the rest filled from a blur pyramid. ch = channels.
function pushPull(data, mask, w, h, ch) {
  const levels = [];
  let cur = { d: Float32Array.from(data), m: Float32Array.from(mask), w, h };
  levels.push(cur);
  while (cur.w > 1 || cur.h > 1) {
    const nw = Math.max(1, cur.w >> 1), nh = Math.max(1, cur.h >> 1);
    const d = new Float32Array(nw * nh * ch), m = new Float32Array(nw * nh);
    for (let y = 0; y < nh; y++)
      for (let x = 0; x < nw; x++) {
        let ws = 0;
        const acc = new Float32Array(ch);
        for (let dy = 0; dy < 2; dy++)
          for (let dx = 0; dx < 2; dx++) {
            const sx = Math.min(x * 2 + dx, cur.w - 1), sy = Math.min(y * 2 + dy, cur.h - 1);
            const i = sy * cur.w + sx, wt = cur.m[i];
            if (!wt) continue;
            ws += wt;
            for (let c = 0; c < ch; c++) acc[c] += cur.d[i * ch + c] * wt;
          }
        const o = y * nw + x;
        if (ws > 0) for (let c = 0; c < ch; c++) d[o * ch + c] = acc[c] / ws;
        m[o] = Math.min(1, ws);
      }
    cur = { d, m, w: nw, h: nh };
    levels.push(cur);
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const a = levels[l], b = levels[l + 1];
    for (let y = 0; y < a.h; y++)
      for (let x = 0; x < a.w; x++) {
        const i = y * a.w + x, k = 1 - a.m[i];
        if (k <= 0) continue;
        // bilinear from the coarser level (nearest gives visible blocks)
        const fx = Math.min(b.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5)), fy = Math.min(b.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
        const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(x0 + 1, b.w - 1), y1 = Math.min(y0 + 1, b.h - 1), tx = fx - x0, ty = fy - y0;
        for (let c = 0; c < ch; c++) {
          const v = (b.d[(y0 * b.w + x0) * ch + c] * (1 - tx) + b.d[(y0 * b.w + x1) * ch + c] * tx) * (1 - ty) + (b.d[(y1 * b.w + x0) * ch + c] * (1 - tx) + b.d[(y1 * b.w + x1) * ch + c] * tx) * ty;
          a.d[i * ch + c] = a.d[i * ch + c] * (1 - k) + v * k;
        }
        a.m[i] = 1;
      }
  }
  return levels[0].d;
}

// ---------- post pass: extra bokeh + "not in the photo" hatch ----------
const POST_FRAG = /* glsl */ `
#include <packing>
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform vec2 res;
uniform float near, far, back, zs, f0, n0, f1, n1, outPxPerMm, maxCoc, showHatch, showGuess;
varying vec2 vUv;
const int N = 96;
const float PI = 3.14159265;
float linDepth(vec2 uv) { return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, near, far); }
// extra blur radius (output px) = sqrt(target^2 - blur already baked into the photo, as magnified)
float coc(float zn) {
  float z = max(zn - back, 0.05);               // distance from the ORIGINAL camera
  float zf = zs + back;                          // new focus distance
  float c1 = (f1 * f1 * abs(zn - zf)) / (n1 * zn * max(zf * 1000.0 - f1, 1.0)) * 1000.0; // mm on sensor
  float c0 = (f0 * f0 * abs(z - zs)) / (n0 * z * max(zs * 1000.0 - f0, 1.0)) * 1000.0;
  float mag = (f1 / f0) * (z / zn);              // how much that spot got scaled in the new frame
  float a = c1 * outPxPerMm, b = c0 * mag * outPxPerMm;
  return min(sqrt(max(a * a - b * b, 0.0)), maxCoc) * 0.5;
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec3 lin(vec3 c) { return pow(c, vec3(2.2)); }
void main() {
  vec4 s0 = texture2D(tColor, vUv);
  if (s0.a < 0.5) {
    // outside what the photo saw
    float st = step(0.5, fract((gl_FragCoord.x + gl_FragCoord.y) / 14.0));
    gl_FragColor = vec4(mix(vec3(0.10), vec3(0.14), st * showHatch), 1.0);
    return;
  }
  float zc = linDepth(vUv);
  float cc = coc(zc);
  float R = cc;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.39996;
    float r = maxCoc * 0.5 * (0.25 + 0.75 * fract(float(i) * 0.618));
    float cs = coc(linDepth(vUv + vec2(cos(a), sin(a)) * r / res));
    if (cs >= r * 0.9) R = max(R, cs);
  }
  vec3 acc = lin(s0.rgb) / max(cc * cc, 0.36);
  float wsum = 1.0 / max(cc * cc, 0.36);
  if (R > 0.6) {
    float rot = hash(gl_FragCoord.xy) * 2.0 * PI;
    for (int i = 0; i < N; i++) {
      float rr = sqrt((float(i) + 0.5) / float(N));
      float a = float(i) * 2.39996 + rot;
      vec2 uv = vUv + vec2(cos(a), sin(a)) * rr * R / res;
      vec4 sc = texture2D(tColor, uv);
      if (sc.a < 0.5) continue;
      float zs2 = linDepth(uv);
      float cs = coc(zs2);
      if (zs2 > zc) cs = min(cs, max(cc, 0.6));
      float w = smoothstep(rr * R - 0.7, rr * R + 0.7, cs) / max(cs * cs, 0.36);
      acc += lin(sc.rgb) * w;
      wsum += w;
    }
  }
  vec3 col = pow(acc / wsum, vec3(1.0 / 2.2));
  // background the photo never showed (behind the subject, or beyond a near object): filled in by guesswork
  if (s0.a < 0.9 && showGuess > 0.5) {
    float st = step(0.5, fract((gl_FragCoord.x - gl_FragCoord.y) / 12.0));
    col = mix(col, vec3(dot(col, vec3(0.333))), 0.55) * (0.82 + 0.1 * st);
  }
  gl_FragColor = vec4(col, 1.0);
}`;

export function create(root, app) {
  root.classList.add('vfx', 'rf');
  const stage = el('div', { class: 'rf-stage' });
  const side = el('div', { class: 'rf-side' });
  root.append(side, stage);

  const view = el('div', { class: 'rf-view' });
  const status = el('div', { class: 'rf-status' });
  const tag = el('div', { class: 'rf-tag' });
  const pin = el('div', { class: 'rf-pin', hidden: true });
  const strip = el('div', { class: 'rf-strip' });
  const drop = el('label', { class: 'rf-drop' },
    el('b', {}, '放一张照片进来'),
    el('span', {}, '拖进来、点这里选，或直接粘贴。照片只在你的浏览器里处理，不会上传。'),
  );
  const file = el('input', { type: 'file', accept: 'image/*', hidden: true });
  drop.append(file);
  view.append(drop, pin, status, tag);
  stage.append(view, strip);

  // state
  const S = { f0: 35, n0: 2, f1: 85, n1: 2, linkN: true, zs: 1.5, gap: 3, mode: 'keep', img: null, ready: false, focusUV: null, hold: false, engine: 'fast', lensNo: 0, zsSharp: 1.5, zsManual: false, gapManual: false };

  // ---------- side panel ----------
  const help = el('div', { class: 'note' },
    el('b', {}, '这是怎么算的？'), ' 先估出照片里每个点离镜头多远，把照片变成一层有远近的「浮雕」，再把相机往后退、换长焦重拍（人保持一样大）。',
    '背景变大、脸变平、虚化变多，都是退远了自然发生的，不是 AI 编的。代价是：人背后原本被挡住的地方只能糊一糊，广角往外多看到的部分原图没拍到。',
  );
  const f0S = slider({ label: '原图焦段（等效全画幅）', min: 14, max: 105, step: 1, value: S.f0, fmt: (v) => `${v} mm`, onInput: (v) => { S.f0 = v; if (D?.face && !D.sharp) { applyFace(); rebuild(); } else rerender(); } });
  const exifNote = el('p', { class: 'rf-hint', hidden: true });
  const n0S = slider({ label: '原图光圈', min: 1.2, max: 11, step: 0.1, value: S.n0, fmt: (v) => `F${v.toFixed(1)}`, onInput: (v) => { S.n0 = v; if (S.linkN) { S.n1 = v; n1S.set(v); } rerender(); } });
  const zsS = slider({ label: '人离镜头', min: 0.2, max: 8, step: 0.01, value: S.zs, fmt: (v) => `${v.toFixed(2)} m`, onInput: (v) => { S.zs = v; S.zsManual = true; rebuild(); } });
  const gapS = slider({ label: '背景比人远', min: 0.3, max: 40, step: 0.1, value: S.gap, fmt: (v) => (v >= 39.9 ? '很远' : `${v.toFixed(1)} m`), onInput: (v) => { S.gap = v; S.gapManual = true; rebuild(); } });
  const presets = el('div', { class: 'chips rf-presets' });
  for (const [t, z] of [['脸部特写', 0.7], ['胸像', 1.2], ['半身', 1.8], ['全身', 3.5]]) {
    presets.append(el('button', { class: 'chip', type: 'button', onclick: () => { S.zs = z; S.zsManual = true; zsS.set(z); rebuild(); } }, t));
  }
  const f1S = slider({ label: '换成', min: Math.log(14), max: Math.log(200), step: 0.001, value: Math.log(S.f1), fmt: (v) => `${Math.round(Math.exp(v))} mm`, onInput: (v) => { S.f1 = Math.round(Math.exp(v)); rerender(); markStrip(); } });
  const n1S = slider({ label: '新光圈', min: 1.2, max: 16, step: 0.1, value: S.n1, fmt: (v) => `F${v.toFixed(1)}`, onInput: (v) => { S.n1 = v; S.linkN = false; linkBox.checked = false; rerender(); } });
  const linkBox = el('input', { type: 'checkbox' });
  linkBox.checked = true;
  linkBox.addEventListener('change', () => { S.linkN = linkBox.checked; if (S.linkN) { S.n1 = S.n0; n1S.set(S.n0); rerender(); } });
  const modeSeg = seg([['keep', '人一样大（往后退）'], ['stay', '原地换镜头']], S.mode, (v) => { S.mode = v; rerender(); track('rf_mode', { v }); });
  const readout = el('div', { class: 'kv rf-kv' });
  // high-quality engine: SHARP running on this machine (lab/sharp_server.py), offered only when it answers
  const engineSeg = seg([['fast', '快速（浏览器里）'], ['sharp', '高质量（本机 SHARP）']], S.engine, (v) => {
    S.engine = v;
    track('rf_engine', { v });
    syncEngineUI();
    if (S.img) loadImage(S.img);
  });
  const engineBox = el('div', { hidden: true }, el('h3', {}, '计算方式'), engineSeg.root,
    el('p', { class: 'rf-hint' }, '高质量：苹果 SHARP 把照片重建成三维高斯点云（带真实米数，不用填距离），被挡住的地方补得更好。只在本机运行（研究用途许可）。'));
  const primes = [...app.presc.values()].map((p) => ({ p, l: app.lens(p.no) })).filter((x) => x.l).sort((a, b) => a.l.focalMin - b.l.focalMin || a.l.no - b.l.no);
  const lensSel = el('select', { class: 'rf-lens', 'aria-label': '镜头' },
    el('option', { value: '0' }, '理想镜头（只看焦距）'),
    ...primes.map(({ l }) => el('option', { value: String(l.no) }, l.focalMin === l.focalMax ? l.name : `${l.name}（${l.focalMin}mm 端）`)));
  const lensBox = el('div', { class: 'ctl', hidden: true }, el('div', { class: 'row' }, el('span', {}, '用哪支镜头（真实光路）')), lensSel);
  lensSel.addEventListener('change', () => {
    S.lensNo = Number(lensSel.value);
    const l = S.lensNo && app.lens(S.lensNo);
    if (l) { S.f1 = l.focalMin; f1S.set(Math.log(S.f1)); markStrip(); if (S.n1 < l.fMaxWide) { S.n1 = l.fMaxWide; n1S.set(S.n1); } }
    f1S.enable(!l);
    track('rf_lens', { no: S.lensNo });
    rerender();
  });
  const fastOnly = [];
  function syncEngineUI() {
    const sh = S.engine === 'sharp';
    for (const e of fastOnly) e.hidden = sh;
    lensBox.hidden = !sh;
    if (!sh && S.lensNo) { S.lensNo = 0; lensSel.value = '0'; f1S.enable(true); }
    gsCanvas.style.display = sh && D?.sharp ? 'block' : 'none';
    renderer.domElement.style.display = !sh && D && !D.sharp ? 'block' : 'none';
  }
  sharpAvailable().then((ok) => { engineBox.hidden = !ok; });
  const guessBox = el('input', { type: 'checkbox' });
  guessBox.checked = false;
  guessBox.addEventListener('change', () => { U.showGuess.value = guessBox.checked ? 1 : 0; rerender(); renderStrip(); });
  // sweep: the change is small in a still and obvious in motion
  let sweeping = 0;
  const sweepBtn = el('button', { class: 'btn primary rf-sweep', type: 'button' }, '▶ 从广角扫到长焦');
  async function sweep(lo = 24, hi = 135, ms = 5200) {
    if (!D || sweeping) { sweeping = 0; return; }
    const my = (sweeping = performance.now());
    sweepBtn.textContent = '■ 停';
    track('rf_sweep', {});
    const set = (f) => { S.f1 = Math.round(f); f1S.set(Math.log(S.f1)); markStrip(); rerender(); };
    const t0 = performance.now();
    while (sweeping === my) {
      const t = (performance.now() - t0) / ms;
      if (t >= 2) break;
      const k = t < 1 ? t : 2 - t; // there and back
      const e = k * k * (3 - 2 * k);
      set(Math.exp(Math.log(lo) + (Math.log(hi) - Math.log(lo)) * e));
      await new Promise((r) => requestAnimationFrame(r));
    }
    if (sweeping === my) sweeping = 0;
    sweepBtn.textContent = '▶ 从广角扫到长焦';
  }
  sweepBtn.addEventListener('click', () => sweep());
  const cmpBtn = el('button', { class: 'btn rf-cmp', type: 'button' }, '按住对比原图');
  const holdOn = (e) => { e.preventDefault(); S.hold = true; rerender(); };
  const holdOff = () => { if (S.hold) { S.hold = false; rerender(); } };
  cmpBtn.addEventListener('pointerdown', holdOn);
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) cmpBtn.addEventListener(ev, holdOff);
  const verdict = el('div', { class: 'rf-verdict' });
  // what a focal change does to THIS photo: the nose is ~10 cm in front of the ears, so it's drawn (z+0.1)/z larger
  function showVerdict(zs0, zs1) {
    const a = noseBoost(zs0) * 100, b = noseBoost(zs1) * 100, d = Math.abs(a - b);
    const kind = zs0 < 0.55 ? '特写' : zs0 < 1.0 ? '胸像' : zs0 < 2.2 ? '半身' : '全身';
    const how = d >= 8 ? '脸型会明显变' : d >= 3 ? '脸型有变化，仔细看得出' : '脸型几乎不变，变的主要是背景';
    verdict.replaceChildren(
      el('b', {}, `你这张是${kind}（离脸 ${zs0.toFixed(2)} 米）`),
      el('span', {}, `鼻子比耳朵被放大 ${a.toFixed(0)}% → ${b.toFixed(0)}%`),
      el('em', { class: d >= 8 ? 'hot' : d >= 3 ? 'mid' : '' }, how),
    );
  }
  const newBtn = el('button', { class: 'btn', type: 'button', onclick: () => file.click() }, '换一张照片');
  const sampleBtn = el('button', { class: 'btn', type: 'button', onclick: () => loadURL(`${BASE}sample/refocal-35mm.jpg`) }, '用示例照片');
  const depthBtn = el('button', { class: 'btn', type: 'button' }, '看深度图');
  let showDepth = false;
  depthBtn.addEventListener('click', () => { showDepth = !showDepth; depthBtn.classList.toggle('primary', showDepth); rerender(); });

  const distHint = el('p', { class: 'rf-hint' }, '模型只知道谁近谁远，不知道具体几米，得你给两个数。点画面可以重新指定「人」在哪。');
  const distBox = el('div', {}, el('h3', {}, '离得多远'), distHint, presets, zsS.root, gapS.root);
  const guessRow = el('label', { class: 'checks rf-link' }, guessBox, '标出靠猜补上的地方');
  const sharpNote = el('p', { class: 'rf-hint', hidden: true });
  fastOnly.push(distBox, guessRow, depthBtn);
  side.append(
    el('h2', { class: 'rf-title' }, '换焦段'),
    el('p', { class: 'rf-lead' }, '拿一张定焦拍的人像，看看换成别的焦段大概会是什么样。'),
    el('h3', {}, '原图是怎么拍的'),
    f0S.root, n0S.root, exifNote,
    engineBox,
    distBox,
    el('h3', {}, '换镜头'),
    modeSeg.root, lensBox, f1S.root, el('div', { class: 'rf-btns' }, sweepBtn, cmpBtn), verdict, n1S.root,
    el('label', { class: 'checks rf-link' }, linkBox, '新光圈跟原图一样'),
    guessRow,
    readout,
    el('div', { class: 'rf-btns' }, newBtn, sampleBtn, depthBtn),
    sharpNote,
    help,
    el('p', { class: 'rf-hint' }, '按住画面看原图。深度估计：Depth Anything V2（Small），在你的浏览器里运行。'),
  );

  // ---------- three.js ----------
  const renderer = new THREE.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.domElement.className = 'rf-canvas';
  view.prepend(renderer.domElement);
  renderer.domElement.style.display = 'none';
  const gsCanvas = el('canvas', { class: 'rf-canvas rf-gs' });
  gsCanvas.style.display = 'none';
  view.prepend(gsCanvas);
  let gsView = null;
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(30, 1, 0.05, 500);
  let rt = null;
  const U = {
    tColor: { value: null }, tDepth: { value: null }, res: { value: new THREE.Vector2(1, 1) }, near: { value: 0.05 }, far: { value: 500 },
    back: { value: 0 }, zs: { value: 1.5 }, f0: { value: 35 }, n0: { value: 2 }, f1: { value: 85 }, n1: { value: 2 },
    outPxPerMm: { value: 10 }, maxCoc: { value: 60 }, showHatch: { value: 1 }, showGuess: { value: 0 },
  };
  const postScene = new THREE.Scene();
  const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  postScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2),
    new THREE.ShaderMaterial({ uniforms: U, vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: POST_FRAG, depthTest: false })));

  let D = null; // { disp(Float32), dw, dh, W, H, canvas, tex, fgTex, bgTex }
  let meshes = [];

  const setStatus = (t) => { status.textContent = t || ''; status.hidden = !t; };
  const setTag = (big, sub, orig = false) => { tag.replaceChildren(el('b', {}, big), el('span', {}, sub)); tag.classList.toggle('orig', orig); };

  async function loadImage(img) {
    track('rf_photo', {});
    S.ready = false;
    drop.hidden = true;
    renderer.domElement.style.display = 'block';
    const canvas = fitCanvas(img, 2048);
    S.img = canvas;
    S.focusUV = null;
    if (S.engine === 'sharp') return loadSharp(canvas);
    let pipe;
    try {
      pipe = await getDepth(setStatus);
    } catch (e) {
      console.error(e);
      setStatus('深度模型加载失败：' + (e.message || e));
      return;
    }
    setStatus('正在估算远近…');
    const t0 = performance.now();
    const small = fitCanvas(canvas, 518);
    const T = await import('@huggingface/transformers');
    const raw = await T.RawImage.fromCanvas(small);
    const out = await pipe(raw);
    const pd = out.predicted_depth; // [h, w] relative inverse depth (bigger = nearer)
    const [dh, dw] = pd.dims.slice(-2);
    D = { disp: Float32Array.from(pd.data), dw, dh, W: canvas.width, H: canvas.height, canvas };
    console.log(`[refocal] depth ${dw}x${dh} in ${(performance.now() - t0).toFixed(0)} ms (${pipe.gpu ? 'webgpu' : 'wasm'})`);
    setStatus('找人脸…');
    D.face = await detectFace(canvas);
    S.zsManual = S.gapManual = false;
    S.gap = 3; gapS.set(3);
    if (!D.face) {
      // small face in a big frame: look again in a crop around the near subject's head
      autoFocus();
      const side = Math.round(Math.max(canvas.width, canvas.height) * 0.36);
      const x0 = Math.min(canvas.width - side, Math.max(0, Math.round(S.focusUV[0] * canvas.width - side / 2)));
      const y0 = Math.min(canvas.height - side, Math.max(0, Math.round(S.focusUV[1] * canvas.height - side / 2)));
      if (side > 64 && x0 >= 0 && y0 >= 0) {
        const c = document.createElement('canvas');
        c.width = c.height = 768;
        c.getContext('2d').drawImage(canvas, x0, y0, side, side, 0, 0, 768, 768);
        const f = await detectFace(c);
        if (f) {
          const k = side / 768, X = (u) => (x0 + u * side) / canvas.width, Y = (v) => (y0 + v * side) / canvas.height;
          D.face = { ...f, uv: [X(f.uv[0]), Y(f.uv[1])], ipdPx: f.ipdPx * k, widthFrac: (f.widthFrac * side) / canvas.width, pts: f.pts.map((p) => ({ u: X(p.u), v: Y(p.v), rel: p.rel })) };
        }
      }
      if (!D.face) { S.zs = 1.5; zsS.set(1.5); }
    }
    setStatus('');
    if (D.face) applyFace();
    else {
      autoFocus();
      presets.hidden = false;
      distHint.textContent = '没找到正脸。模型只知道谁近谁远，不知道具体几米，得你给两个数。点画面可以指定「人」在哪。';
    }
    rebuild();
    syncEngineUI();
    S.ready = true;
  }

  // a face gives the distance: adult eyes are ~63 mm apart, so their size in the frame says how far the camera was
  function applyFace() {
    const f = D.face;
    S.focusUV = f.uv;
    if (!S.zsManual) {
      S.zs = Math.min(8, Math.max(0.2, faceDistance(f, S.f0, Math.max(D.W, D.H))));
      zsS.set(S.zs);
    }
    presets.hidden = true;
    distHint.textContent = '已按人脸大小估出距离（成年人两眼相距约 6.3 厘米）。原图焦段填对，这个数才准；不对可以直接拖。';
  }

  async function loadSharp(canvas) {
    setStatus('本机 SHARP 正在把照片重建成三维…');
    try {
      const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.93));
      const t0 = performance.now();
      const bytes = await sharpPredict(blob, S.f0);
      setStatus('载入三维点云…');
      gsView ||= new SplatView(gsCanvas);
      const meta = await gsView.load(bytes);
      D = { disp: meta.disp, dw: meta.dw, dh: meta.dh, W: canvas.width, H: canvas.height, canvas, sharp: true };
      console.log(`[refocal] sharp ${meta.n} splats in ${(performance.now() - t0).toFixed(0)} ms`);
    } catch (e) {
      console.error(e);
      setStatus('SHARP 失败：' + (e.message || e));
      return;
    }
    setStatus('');
    autoFocus();
    S.zsSharp = gsView.subjectDepth(...S.focusUV);
    syncEngineUI();
    S.ready = true;
    rerender();
    renderStrip();
  }

  // Spark sorts splats asynchronously, so a new viewpoint needs a few frames before it's right
  const frame = () => new Promise((r) => requestAnimationFrame(r));
  function gsOpts(f1, w, h, original) {
    const l = !original && S.lensNo ? app.lens(S.lensNo) : null;
    const f = original ? S.f0 : l ? l.focalMin : f1;
    const N1 = l ? Math.max(S.n1, l.fMaxWide) : S.n1;
    // SHARP's splats already carry the photo's own blur, magnified with the scene: add only the difference
    // (same-size framing: 1/N_extra² = 1/N1² − 1/N0²; standing still the baked blur scales by f0/f1 less)
    const k = S.mode === 'keep' ? 1 : S.f0 / f;
    const inv = 1 / (N1 * N1) - (k * k) / (S.n0 * S.n0);
    const N = original || inv <= 0 ? 0 : 1 / Math.sqrt(inv);
    return { w, h, zs: S.zsSharp, f0: S.f0, f1: f, N, mode: original ? 'stay' : S.mode, lens: l ? app.presc.get(l.no) : null, lensN: N1, l };
  }
  // main view and the thumbnail strip share one renderer (one copy of the splats on the GPU): the view always wins,
  // the strip waits for it, and while the strip renders a snapshot of the view covers the canvas
  let gsBusy = 0, showing = false, stripGen = 0;
  const cover = el('canvas', { class: 'rf-cover' });
  async function gsShow() {
    const my = ++gsBusy;
    showing = true;
    const vw = view.clientWidth, vh = view.clientHeight, s = Math.min(vw / D.W, vh / D.H);
    const cw = Math.max(1, Math.floor(D.W * s)), ch = Math.max(1, Math.floor(D.H * s)), pr = Math.min(devicePixelRatio, 2);
    gsCanvas.style.width = `${cw}px`;
    gsCanvas.style.height = `${ch}px`;
    const o = gsOpts(S.f1, Math.round(cw * pr), Math.round(ch * pr), S.hold);
    let r;
    for (let i = 0; i < 6 && my === gsBusy; i++) { r = gsView.render(o); await frame(); }
    if (my !== gsBusy) return;
    r = gsView.render(o);
    showing = false;
    const p = gsView.project(...S.focusUV, S.zsSharp), cr = gsCanvas.getBoundingClientRect(), vr = view.getBoundingClientRect();
    pin.hidden = p[0] < 0 || p[0] > 1 || p[1] < 0 || p[1] > 1;
    pin.style.left = `${cr.left - vr.left + p[0] * cr.width}px`;
    pin.style.top = `${cr.top - vr.top + p[1] * cr.height}px`;
    const d = r.F;
    if (S.hold) setTag(`${S.f0}mm`, `原图 · F${S.n0.toFixed(1)} · 离人 ${S.zsSharp.toFixed(2)} 米`, true);
    else setTag(o.l ? o.l.name.replace(/^(Sonnar|Planar|Vario-Tessar) T\* /, '') : `${o.f1}mm`, `仿真 · F${o.lensN.toFixed(1)}${S.mode === 'keep' ? ` · 相机离人 ${d.toFixed(2)} 米` : ' · 原地不动'}`);
    showVerdict(S.zsSharp, S.mode === 'keep' ? d : S.zsSharp);
    const rows = [
      el('span', {}, 'SHARP 估计人离原相机'), el('b', {}, `${S.zsSharp.toFixed(2)} m`),
      el('span', {}, '相机要站在'), el('b', {}, S.mode === 'keep' ? `${d.toFixed(2)} m（${r.back >= 0 ? '后退' : '前进'} ${Math.abs(r.back).toFixed(2)} m）` : `原地 ${S.zsSharp.toFixed(2)} m`),
    ];
    if (o.l) rows.push(
      el('span', {}, '实际焦距（对焦在人身上）'), el('b', {}, `${r.fEff.toFixed(1)} mm`),
      el('span', {}, '入瞳直径'), el('b', {}, `${r.ep.toFixed(1)} mm`),
      el('span', {}, '画面角落畸变'), el('b', {}, r.corner == null ? '—' : `${(r.corner * 100).toFixed(1)}%（${r.corner < 0 ? '桶形' : '枕形'}）`),
    );
    readout.replaceChildren(...rows);
    sharpNote.hidden = !o.l;
    sharpNote.textContent = o.l ? '真实光路：透视中心放在入瞳上，焦距按近摄时的实际值（含呼吸），畸变由专利处方逐面追迹，景深按入瞳直径。专利实施例 ≠ 量产镜头，畸变是未经机身校正的光学原值。' : '';
  }

  function loadURL(url) {
    const img = new Image();
    img.onload = () => loadImage(img);
    img.onerror = () => setStatus('示例照片没找到');
    img.src = url;
  }
  file.addEventListener('change', () => file.files[0] && loadFile(file.files[0]));
  async function loadFile(f) {
    // the camera wrote down how it was shot: use it
    const ex = readExif(await f.slice(0, 256 * 1024).arrayBuffer());
    if (ex) {
      const f35 = Math.round(ex.focal35 || ex.focal);
      if (f35) { S.f0 = Math.min(105, Math.max(14, f35)); f0S.set(S.f0); }
      if (ex.fno) { S.n0 = Math.min(11, Math.max(1.2, ex.fno)); n0S.set(S.n0); if (S.linkN) { S.n1 = S.n0; n1S.set(S.n0); } }
      exifNote.textContent = `已从照片信息读到：${f35 ? `${f35}mm${ex.focal35 ? '（等效）' : ''}` : ''}${ex.fno ? ` F${ex.fno}` : ''}`;
      exifNote.hidden = false;
    } else exifNote.hidden = true;
    const img = new Image();
    img.onload = () => loadImage(img);
    img.src = URL.createObjectURL(f);
  }
  root.addEventListener('dragover', (e) => e.preventDefault());
  root.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f?.type.startsWith('image/')) loadFile(f); });
  window.addEventListener('paste', (e) => {
    if (root.hidden || root.closest('[hidden]')) return;
    const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/'));
    if (f) loadFile(f);
  });

  // subject = the near cluster around the middle; aim at its upper part, where a face usually is
  // (anything nearer that pokes up from the bottom edge — a handlebar, a table — shouldn't win)
  function autoFocus() {
    const { disp, dw, dh } = D;
    const x0 = Math.floor(dw * 0.2), x1 = Math.ceil(dw * 0.8), y0 = Math.floor(dh * 0.05), y1 = Math.ceil(dh * 0.8);
    const vals = [];
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) vals.push(disp[y * dw + x]);
    vals.sort((p, q) => p - q);
    const lo = vals[Math.floor(vals.length * 0.02)], hi = vals[Math.floor(vals.length * 0.98)];
    // Otsu split of the central disparities: background vs. everything in front of it
    const NB = 64, hist = new Float64Array(NB);
    for (const v of vals) hist[Math.min(NB - 1, Math.max(0, Math.floor(((v - lo) / (hi - lo + 1e-9)) * NB)))]++;
    let best = -1, bk = NB / 2, w0 = 0, s0 = 0;
    const tot = vals.length, sAll = hist.reduce((acc, h, i) => acc + h * i, 0);
    for (let k = 0; k < NB - 1; k++) {
      w0 += hist[k]; s0 += hist[k] * k;
      const w1 = tot - w0;
      if (!w0 || !w1) continue;
      const m0 = s0 / w0, m1 = (sAll - s0) / w1, sb = w0 * w1 * (m0 - m1) ** 2;
      if (sb > best) { best = sb; bk = k + 1; }
    }
    const thr = lo + ((hi - lo) * bk) / NB;
    // row coverage of the near cluster, central band only
    let top = -1;
    for (let y = y0; y < y1 && top < 0; y++) {
      let n = 0;
      for (let x = x0; x < x1; x++) if (disp[y * dw + x] > thr) n++;
      if (n > (x1 - x0) * 0.04) top = y;
    }
    if (top < 0) { S.focusUV = [0.5, 0.4]; return; }
    // head: the run of near pixels around the topmost point; its width predicts where the face centre is
    const near = (x, y) => disp[Math.min(dh - 1, y) * dw + x] > thr;
    let tx = 0, tn = 0;
    for (let x = x0; x < x1; x++) if (near(x, top)) { tx += x; tn++; }
    const runAt = (y, cx) => {
      cx = Math.round(cx);
      if (!near(cx, y)) { let d = 1; while (d < dw * 0.1 && !near(Math.min(x1 - 1, cx + d), y) && !near(Math.max(x0, cx - d), y)) d++; cx = near(Math.min(x1 - 1, cx + d), y) ? cx + d : cx - d; }
      let l = cx, r = cx;
      while (l > 0 && near(l - 1, y)) l--;
      while (r < dw - 1 && near(r + 1, y)) r++;
      return [l, r];
    };
    const probe = Math.min(dh - 1, top + Math.round(dh * 0.03));
    const [l, r] = runAt(probe, tx / tn);
    const headW = Math.min(r - l + 1, dw * 0.5);
    const fy = Math.min(dh - 1, Math.round(top + headW * 0.75));
    const [l2, r2] = runAt(fy, (l + r) / 2);
    S.focusUV = [((l2 + r2) / 2 + 0.5) / dw, (fy + 0.5) / dh];
  }

  // relative disparity → metres: 1/z = a·d + b, anchored at subject (zs) and the far end (zs + gap)
  function metric() {
    const { disp, dw, dh } = D;
    const [u, v] = S.focusUV;
    // subject disparity: median in a small window
    const win = [];
    const cx = u * dw, cy = v * dh, r = Math.max(2, dw * 0.015);
    for (let y = cy - r; y <= cy + r; y++) for (let x = cx - r; x <= cx + r; x++) win.push(sampleMap(disp, dw, dh, x, y));
    win.sort((a, b) => a - b);
    const ds = win[win.length >> 1];
    const sorted = Float32Array.from(disp).sort();
    const dfar = sorted[Math.floor(sorted.length * 0.02)];
    let zfar = S.gap >= 39.9 ? 300 : S.zs + S.gap;
    let a = (1 / S.zs - 1 / zfar) / Math.max(ds - dfar, 1e-6);
    // (Tried: calibrating the subject's depth slope with the face landmarks' relief. Against studio truth it was
    // worse than this plain two-anchor fit: MediaPipe's z is flatter than a real face. The face gives distance only.)
    const b = 1 / S.zs - a * ds;
    const f = (d) => 1 / Math.max(a * d + b, 1 / 400);
    f.dispAt = (zz) => (1 / zz - b) / a;
    f.span = ds - dfar;
    f.zfar = zfar;
    return f;
  }

  function rebuild() {
    if (!D || D.sharp) return;
    for (const m of meshes) { scene.remove(m); m.geometry.dispose(); m.userData.tex?.dispose(); m.userData.alpha?.dispose(); m.material.dispose(); }
    D.depthTex?.dispose();
    meshes = [];
    const toZ = metric();
    const { disp, dw, dh, W, H, canvas } = D;
    const gw = W >= H ? GRID : Math.round((GRID * W) / H), gh = W >= H ? Math.round((GRID * H) / W) : GRID;
    // depth (metres along the axis) on the mesh grid
    const z = new Float32Array(gw * gh);
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) z[y * gw + x] = toZ(sampleMap(disp, dw, dh, (x / (gw - 1)) * (dw - 1), (y / (gh - 1)) * (dh - 1)));
    // split around the subject: everything clearly nearer than halfway (in 1/z) to the background is "foreground"
    const zfar = toZ.zfar;
    const zCut = 2 / (1 / S.zs + 1 / zfar);
    const fgMask = new Float32Array(gw * gh);
    for (let i = 0; i < z.length; i++) fgMask[i] = z[i] < zCut ? 1 : 0;
    // grow the mask a bit so the background layer never keeps subject edge pixels
    const grow = (m, n) => { let cur = m; for (let k = 0; k < n; k++) { const o = Float32Array.from(cur); for (let y = 1; y < gh - 1; y++) for (let x = 1; x < gw - 1; x++) { const i = y * gw + x; if (cur[i - 1] || cur[i + 1] || cur[i - gw] || cur[i + gw]) o[i] = 1; } cur = o; } return cur; };
    const fgGrown = grow(fgMask, 3);
    const keep = fgGrown.map((v) => 1 - v);
    const zBg = pushPull(z, keep, gw, gh, 1);
    // subject cut-out at the depth map's own resolution: a soft ramp around the cut, so a linear-filtered
    // alpha map + alphaTest gives a smooth outline instead of the mesh's staircase
    const dCut = toZ.dispAt(zCut), ramp = Math.max(toZ.span * 0.06, 1e-6);
    const ac = document.createElement('canvas');
    ac.width = dw; ac.height = dh;
    const ax = ac.getContext('2d'), ai = ax.createImageData(dw, dh);
    const alpha = new Float32Array(dw * dh);
    for (let i = 0; i < dw * dh; i++) {
      const v = Math.min(1, Math.max(0, 0.5 + (disp[i] - dCut) / ramp));
      alpha[i] = v;
      ai.data[i * 4] = ai.data[i * 4 + 1] = ai.data[i * 4 + 2] = v * 255;
      ai.data[i * 4 + 3] = 255;
    }
    ax.putImageData(ai, 0, 0);
    const alphaTex = new THREE.CanvasTexture(ac);
    alphaTex.colorSpace = THREE.NoColorSpace;
    // background colour: fill subject pixels (plus a thin margin) from the surroundings
    const cw = Math.min(800, W), ch = Math.round((cw * H) / W);
    const cc = document.createElement('canvas');
    cc.width = cw; cc.height = ch;
    const cx = cc.getContext('2d');
    cx.drawImage(canvas, 0, 0, cw, ch);
    const id = cx.getImageData(0, 0, cw, ch);
    const rgb = new Float32Array(cw * ch * 3);
    let cmask = new Float32Array(cw * ch);
    for (let y = 0; y < ch; y++)
      for (let x = 0; x < cw; x++) {
        const i = y * cw + x;
        rgb[i * 3] = id.data[i * 4]; rgb[i * 3 + 1] = id.data[i * 4 + 1]; rgb[i * 3 + 2] = id.data[i * 4 + 2];
        cmask[i] = sampleMap(alpha, dw, dh, (x / (cw - 1)) * (dw - 1), (y / (ch - 1)) * (dh - 1)) > 0.15 ? 0 : 1;
      }
    // erode the kept area by a few pixels: edge pixels are a mix of subject and background colour
    const er = Math.max(2, Math.round(cw / 200));
    for (let k = 0; k < er; k++) {
      const o = Float32Array.from(cmask);
      for (let y = 1; y < ch - 1; y++) for (let x = 1; x < cw - 1; x++) { const i = y * cw + x; if (!cmask[i - 1] || !cmask[i + 1] || !cmask[i - cw] || !cmask[i + cw]) o[i] = 0; }
      cmask = o;
    }
    const filled = pushPull(rgb, cmask, cw, ch, 3);
    for (let i = 0; i < cw * ch; i++) { id.data[i * 4] = filled[i * 3]; id.data[i * 4 + 1] = filled[i * 3 + 1]; id.data[i * 4 + 2] = filled[i * 3 + 2]; id.data[i * 4 + 3] = cmask[i] ? 255 : 190; }
    cx.putImageData(id, 0, 0);

    const F = (S.f0 / 36) * Math.max(W, H); // focal length in source pixels
    const mk = (zz, tex, alphaMap, push) => {
      const pos = new Float32Array(gw * gh * 3), uv = new Float32Array(gw * gh * 2);
      for (let y = 0; y < gh; y++)
        for (let x = 0; x < gw; x++) {
          const i = y * gw + x, px = (x / (gw - 1)) * W, py = (y / (gh - 1)) * H, d = zz[i] * push;
          pos[i * 3] = ((px - W / 2) / F) * d;
          pos[i * 3 + 1] = (-(py - H / 2) / F) * d;
          pos[i * 3 + 2] = -d;
          uv[i * 2] = x / (gw - 1);
          uv[i * 2 + 1] = 1 - y / (gh - 1);
        }
      const idx = [];
      for (let y = 0; y < gh - 1; y++)
        for (let x = 0; x < gw - 1; x++) {
          const a = y * gw + x, b = a + 1, c = a + gw, d = c + 1;
          idx.push(a, c, b, b, c, d);
        }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      g.setIndex(idx);
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: tex, side: THREE.DoubleSide, alphaMap, alphaTest: alphaMap ? 0.5 : 0 }));
      m.userData.tex = tex;
      if (!alphaMap) m.material.blending = THREE.NoBlending; // not "opaque": keep the texture's alpha (= guessed or not) in the render target
      scene.add(m);
      meshes.push(m);
      return m;
    };
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.NoColorSpace;
    tex.anisotropy = 4;
    const bgTex = new THREE.CanvasTexture(cc);
    bgTex.premultiplyAlpha = false;
    bgTex.colorSpace = THREE.NoColorSpace;
    D.z = z; D.gw = gw; D.gh = gh;
    mk(zBg, bgTex, null, 1.003); // background layer, holes behind the subject filled
    // subject layer depth: inside, the real depth; outside, extend the subject's own depth outward so the
    // mesh doesn't ramp off towards the background (that ramp is what smears hair into spikes)
    const core = new Float32Array(gw * gh);
    for (let y = 1; y < gh - 1; y++)
      for (let x = 1; x < gw - 1; x++) {
        const i = y * gw + x;
        core[i] = fgMask[i] && fgMask[i - 1] && fgMask[i + 1] && fgMask[i - gw] && fgMask[i + gw] && z[i] < zCut * 0.9 ? 1 : 0;
      }
    const zFg = pushPull(z, core, gw, gh, 1);
    const fg = mk(zFg, tex, alphaTex, 1.0); // the subject (and anything as near), cut out by the alpha map
    fg.userData.alpha = alphaTex;
    // depth preview texture
    const dc = document.createElement('canvas');
    dc.width = gw; dc.height = gh;
    const dx = dc.getContext('2d'), di = dx.createImageData(gw, gh);
    const lz0 = Math.log(Math.max(0.3, S.zs * 0.6)), lz1 = Math.log(zfar);
    for (let i = 0; i < gw * gh; i++) {
      const t = 1 - Math.min(1, Math.max(0, (Math.log(z[i]) - lz0) / (lz1 - lz0)));
      di.data[i * 4] = 255 * Math.min(1, t * 1.6); di.data[i * 4 + 1] = 255 * t * t; di.data[i * 4 + 2] = 255 * (0.35 + 0.5 * (1 - t)) * (1 - t * 0.6); di.data[i * 4 + 3] = 255;
    }
    dx.putImageData(di, 0, 0);
    D.depthTex = new THREE.CanvasTexture(dc);
    D.depthTex.colorSpace = THREE.NoColorSpace;
    placePin();
    rerender();
    renderStrip();
  }

  // AF-style marker on the subject, projected into whatever view is showing
  function placePin() {
    if (!S.focusUV || !D) return;
    const { W, H } = D, F = (S.f0 / 36) * Math.max(W, H);
    const p = new THREE.Vector3(((S.focusUV[0] * W - W / 2) / F) * S.zs, (-(S.focusUV[1] * H - H / 2) / F) * S.zs, -S.zs).project(cam);
    const r = renderer.domElement.getBoundingClientRect(), v = view.getBoundingClientRect();
    pin.hidden = Math.abs(p.x) > 1 || Math.abs(p.y) > 1;
    pin.style.left = `${r.left - v.left + ((p.x + 1) / 2) * r.width}px`;
    pin.style.top = `${r.top - v.top + ((1 - p.y) / 2) * r.height}px`;
  }

  // render the scene for focal f into the current canvas size
  function shoot(f, w, h, { original = false } = {}) {
    const { W, H } = D;
    const long = Math.max(W, H), halfHmm = (H / long) * 18;
    const fFinal = original ? S.f0 : f;
    const back = original ? 0 : S.mode === 'keep' ? S.zs * (fFinal / S.f0 - 1) : 0;
    cam.fov = (2 * Math.atan(halfHmm / fFinal) * 180) / Math.PI;
    cam.aspect = W / H;
    cam.position.set(0, 0, back);
    cam.updateProjectionMatrix();
    if (!rt || rt.width !== w || rt.height !== h) {
      rt?.dispose();
      rt = new THREE.WebGLRenderTarget(w, h, { depthTexture: new THREE.DepthTexture(w, h), depthBuffer: true });
      rt.depthTexture.type = THREE.FloatType;
    }
    const fm = meshes[1].material;
    fm.map = showDepth ? D.depthTex : meshes[1].userData.tex;
    fm.alphaMap = showDepth ? null : meshes[1].userData.alpha;
    fm.alphaTest = showDepth ? 0 : 0.5;
    fm.needsUpdate = true;
    meshes[0].visible = !showDepth;
    renderer.setRenderTarget(rt);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, cam);
    renderer.setRenderTarget(null);
    U.tColor.value = rt.texture;
    U.tDepth.value = rt.depthTexture;
    U.res.value.set(w, h);
    U.back.value = back;
    U.zs.value = S.zs;
    U.f0.value = S.f0; U.n0.value = S.n0; U.f1.value = fFinal; U.n1.value = original || showDepth ? 1e4 : S.n1;
    U.outPxPerMm.value = w / ((W / long) * 36);
    U.maxCoc.value = Math.min(80, w * 0.06);
    renderer.render(postScene, postCam);
    return back;
  }

  function sizeCanvas() {
    if (!D) return [0, 0];
    const vw = view.clientWidth, vh = view.clientHeight;
    const s = Math.min(vw / D.W, vh / D.H);
    const w = Math.max(1, Math.floor(D.W * s)), h = Math.max(1, Math.floor(D.H * s));
    renderer.setSize(w, h);
    const pr = renderer.getPixelRatio();
    return [Math.round(w * pr), Math.round(h * pr)];
  }

  let raf = 0;
  function rerender() {
    if (!D || raf) return;
    raf = requestAnimationFrame(() => {
      raf = 0;
      if (D.sharp) { gsShow(); return; }
      const [w, h] = sizeCanvas();
      const back = shoot(S.f1, w, h, { original: S.hold });
      placePin();
      const d = S.zs + back;
      if (S.hold) setTag(`${S.f0}mm`, `原图 · F${S.n0.toFixed(1)} · 离人 ${S.zs.toFixed(2)} 米`, true);
      else setTag(`${S.f1}mm`, `仿真 · F${S.n1.toFixed(1)}${S.mode === 'keep' ? ` · 相机离人 ${d.toFixed(2)} 米` : ' · 原地不动'}`);
      showVerdict(S.zs, S.mode === 'keep' ? d : S.zs);
      const zfar = S.gap >= 39.9 ? Infinity : S.zs + S.gap;
      const bgMag = S.mode === 'keep' ? (S.f1 / S.f0) * (zfar === Infinity ? 1 : zfar / (zfar + back)) : S.f1 / S.f0;
      readout.replaceChildren(
        el('span', {}, '相机要站在'), el('b', {}, S.mode === 'keep' ? `${d.toFixed(2)} m（${back >= 0 ? '后退' : '前进'} ${Math.abs(back).toFixed(2)} m）` : `原地 ${S.zs.toFixed(2)} m`),
        el('span', {}, '背景放大到'), el('b', {}, `${bgMag.toFixed(2)} 倍`),
        el('span', {}, '人的大小'), el('b', {}, S.mode === 'keep' ? '不变' : `${(S.f1 / S.f0).toFixed(2)} 倍`),
      );
    });
  }

  // focal strip: small renders at each standard focal length
  const thumbs = FOCALS.map((f) => {
    const c = el('canvas', { class: 'rf-th' });
    const b = el('button', { type: 'button', class: 'rf-thumb', onclick: () => { S.f1 = f; f1S.set(Math.log(f)); rerender(); markStrip(); track('rf_focal', { f }); } }, c, el('span', {}, `${f}mm`));
    strip.append(b);
    return { f, c, b };
  });
  function markStrip() { for (const t of thumbs) t.b.classList.toggle('on', t.f === S.f1); }
  let stripTimer = 0;
  function renderStrip() {
    clearTimeout(stripTimer);
    stripTimer = setTimeout(async () => {
      if (!D) return;
      const th = 150, tw = Math.round((th * D.W) / D.H);
      if (D.sharp) {
        const my = ++stripGen;
        while (showing) await frame();
        const snap = () => {
          cover.width = gsCanvas.width; cover.height = gsCanvas.height;
          cover.getContext('2d').drawImage(gsCanvas, 0, 0);
          const cr = gsCanvas.getBoundingClientRect(), vr = view.getBoundingClientRect();
          Object.assign(cover.style, { left: `${cr.left - vr.left}px`, top: `${cr.top - vr.top}px`, width: `${cr.width}px`, height: `${cr.height}px` });
          view.append(cover);
        };
        snap();
        for (const t of thumbs) {
          const o = { ...gsOpts(t.f, tw, th, false), lens: null, l: null, f1: t.f, lensN: S.n1 };
          for (let i = 0; i < 5; i++) {
            if (showing) { while (showing) await frame(); snap(); i = 0; }
            if (my !== stripGen) { cover.remove(); return; }
            gsView.render(o);
            await frame();
          }
          if (showing || my !== stripGen) { cover.remove(); return renderStrip(); }
          gsView.render(o);
          t.c.width = tw; t.c.height = th;
          t.c.getContext('2d').drawImage(gsCanvas, 0, 0);
        }
        cover.remove();
        rerender();
        return;
      }
      const keepSize = renderer.getSize(new THREE.Vector2());
      const pr = renderer.getPixelRatio();
      renderer.setPixelRatio(1);
      renderer.setSize(tw, th, false);
      for (const t of thumbs) {
        shoot(t.f, tw, th);
        t.c.width = tw; t.c.height = th;
        t.c.getContext('2d').drawImage(renderer.domElement, 0, 0);
      }
      renderer.setPixelRatio(pr);
      renderer.setSize(keepSize.x, keepSize.y);
      rt?.dispose(); rt = null;
      rerender();
    }, 120);
  }
  // sliders that change the look also refresh the strip
  for (const s of [modeSeg]) s.root.addEventListener('click', () => renderStrip(), true);
  for (const s of [f0S, n0S, n1S]) s.input.addEventListener('change', () => renderStrip());

  // hold = original, tap = set subject
  const cvs = renderer.domElement;
  let downAt = 0, downXY = null;
  const down = (e) => {
    downAt = performance.now(); downXY = [e.clientX, e.clientY];
    setTimeout(() => { if (downAt && performance.now() - downAt >= 240) { S.hold = true; rerender(); } }, 250);
  };
  const up = (e) => {
    if (!downAt) return;
    const short = performance.now() - downAt < 240 && downXY && Math.hypot(e.clientX - downXY[0], e.clientY - downXY[1]) < 6;
    downAt = 0;
    if (S.hold) { S.hold = false; rerender(); return; }
    if (short && D?.sharp) {
      // the subject plane keeps its place when framing is kept; standing still it is magnified f1/f0 about the centre
      const r = gsCanvas.getBoundingClientRect();
      let u = (e.clientX - r.left) / r.width, v = (e.clientY - r.top) / r.height;
      if (S.mode === 'stay') { const k = S.f0 / S.f1; u = 0.5 + (u - 0.5) * k; v = 0.5 + (v - 0.5) * k; }
      S.focusUV = [u, v];
      S.zsSharp = gsView.subjectDepth(u, v);
      pin.classList.remove('blink'); void pin.offsetWidth; pin.classList.add('blink');
      track('rf_focus', {});
      rerender();
      renderStrip();
      return;
    }
    if (short && D) {
      // tap: which source pixel is under the pointer? read back by projecting grid points (cheap: invert via search)
      const r = cvs.getBoundingClientRect();
      const nx = ((e.clientX - r.left) / r.width) * 2 - 1, ny = -(((e.clientY - r.top) / r.height) * 2 - 1);
      const ray = new THREE.Raycaster();
      shoot(S.f1, 2, 2); // make sure cam matches the current view
      ray.setFromCamera(new THREE.Vector2(nx, ny), cam);
      const hit = ray.intersectObject(meshes[1])[0] || ray.intersectObject(meshes[0])[0];
      if (hit?.uv) {
        S.focusUV = [hit.uv.x, 1 - hit.uv.y];
        pin.classList.remove('blink'); void pin.offsetWidth; pin.classList.add('blink');
        track('rf_focus', {});
        rebuild();
      } else rerender();
    }
  };
  for (const c of [cvs, gsCanvas]) {
    c.addEventListener('pointerdown', down);
    c.addEventListener('pointerup', up);
    c.addEventListener('pointerleave', up);
  }

  new ResizeObserver(() => { rerender(); }).observe(view);
  markStrip();
  setStatus('');

  return {
    show() { rerender(); },
    loadURL,
    // metric depth grid of the fast engine (lab/viz explainer renders)
    _dump: () => D && D.z && { z: Array.from(D.z), gw: D.gw, gh: D.gh, W: D.W, H: D.H, f0: S.f0, zs: S.zs },
    // test hook (scripts/refocal-truth.mjs)
    async _test(o) {
      if (o.zs) { S.zs = o.zs; zsS.set(o.zs); }
      if (o.gap) { S.gap = o.gap; gapS.set(o.gap); }
      if (o.n0) { S.n0 = S.n1 = o.n0; n0S.set(o.n0); n1S.set(o.n0); }
      if (o.f0) { S.f0 = o.f0; f0S.set(o.f0); }
      if (o.engine) { S.engine = o.engine; engineSeg.set(o.engine); }
      if (o.url) await new Promise((res) => { const img = new Image(); img.onload = () => loadImage(img).then(res); img.src = o.url; });
      if (o.url && o.focusUV) S.focusUV = o.focusUV;
      // explicit distances override what the face said (loadImage resets to automatic)
      if (o.zs) { S.zs = o.zs; S.zsManual = true; zsS.set(o.zs); }
      if (o.gap) { S.gap = o.gap; S.gapManual = true; gapS.set(o.gap); }
      if (o.focusUV) { S.focusUV = o.focusUV; }
      if (o.f1) { S.f1 = o.f1; f1S.set(Math.log(o.f1)); markStrip(); }
      if (o.depth !== undefined) showDepth = o.depth;
      if (o.mode) { S.mode = o.mode; modeSeg.set(o.mode); }
      if (o.engine) { S.engine = o.engine; engineSeg.set(o.engine); syncEngineUI(); }
      if (o.lensNo !== undefined) { lensSel.value = String(o.lensNo); lensSel.dispatchEvent(new Event('change')); }
      if (o.n1) { S.n1 = o.n1; n1S.set(o.n1); }
      if (D && !D.sharp) rebuild();
      if (D?.sharp) { rerender(); await new Promise((r) => setTimeout(r, 600)); }
      return { zs: S.zs, gap: S.gap, face: D?.face ? { ipdPx: D.face.ipdPx, widthFrac: D.face.widthFrac, uv: D.face.uv } : null, zsSharp: S.zsSharp };
    },
  };
}
