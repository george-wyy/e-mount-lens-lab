// Virtual studio: a furnished room with a realistic person, photographed
// through a simulated E-mount body. Field of view comes from focal length +
// sensor size; blur comes from the thin-lens circle of confusion evaluated per
// pixel from the depth buffer. Scene units: metres.
//
// Assets: people = Microsoft Rocketbox (MIT); furniture, textures, HDRI = Poly Haven (CC0).
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';
import { el, slider, check, seg, F_STOPS, fmtM } from '../ui.js';
import { asset, setLensImg } from '../assets.js';
import { CHARS, loadChar, STATIC, loadStatic, loadScanHead } from './chars.js';
import { shrinkTextures } from './shrink.js';

const SHUTTERS = [1 / 8000, 1 / 4000, 1 / 2000, 1 / 1000, 1 / 500, 1 / 250, 1 / 125, 1 / 100, 1 / 60, 1 / 50, 1 / 30, 1 / 25, 1 / 15, 1 / 8, 1 / 4];
const SCENES = { indoor: ['室内', 7], cloudy: ['阴天', 12], sunny: ['晴天', 15] };
const VIRTUAL = { no: 0, name: '虚拟万能镜头 12–600mm F1.2（教学用）', focalMin: 12, focalMax: 600, fMaxWide: 1.2, fMaxTele: 1.2, fMin: 22, minFocusM: 0.2, blades: 11, diameterMm: 90, lengthMm: 130, kind: 'zoom' };
const PEOPLE = { f: ['写实女', 'Female_Adult_05', 'f005'], m: ['写实男', 'Male_Adult_01', 'm002'] };
// seg order: image-to-3D characters that exist on disk (filled in by probeStatic), then VRoid ones, then the scans
const READY = ['t_pixar', 't_whale', 't_lens', 't_guy']; // image-to-3D characters present in public/models/chars
const MODELS = { ...Object.fromEntries(READY.map((k) => [k, STATIC[k][0]])), f: PEOPLE.f[0], m: PEOPLE.m[0] }; // VRoid recolours (CHARS) kept in code but hidden: image-to-3D looks far better
const LOUPE_Z = 2; // device pixels per sensor pixel in the 100% view

const POST_FRAG = /* glsl */ `
#include <packing>
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform vec2 res;
uniform float near, far, focusDist, focal, fno, pxPerM, maxCoc, blades, polyMix, exposure, noiseAmp, seed;
varying vec2 vUv;
const int N = 110;
const float PI = 3.14159265;
float linDepth(vec2 uv) { return -perspectiveDepthToViewZ(texture2D(tDepth, uv).x, near, far); }
// circle-of-confusion radius in output pixels for a point at distance z (m)
float cocR(float z) {
  float c = focal * focal * abs(z - focusDist) / (fno * z * max(focusDist - focal, 1e-4));
  return min(c * pxPerM, maxCoc) * 0.5;
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + seed) * 43758.5453); }
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  float zc = linDepth(vUv);
  float cc = cocR(zc);
  // how far do we have to look for blurred things that spill onto this pixel?
  float R = cc;
  for (int i = 0; i < 16; i++) {
    float a = float(i) * 2.39996;
    float r = maxCoc * 0.5 * (0.25 + 0.75 * fract(float(i) * 0.618));
    vec2 uv = vUv + vec2(cos(a), sin(a)) * r / res;
    float cs = cocR(linDepth(uv));
    if (cs >= r * 0.9) R = max(R, cs);
  }
  vec3 c0 = texture2D(tColor, vUv).rgb;
  float w0 = 1.0 / (max(cc, 0.6) * max(cc, 0.6));
  vec3 acc = c0 * w0;
  float wsum = w0;
  if (R > 0.6) {
    float rot = hash(gl_FragCoord.xy) * 2.0 * PI;
    float sg = 2.0 * PI / blades;
    for (int i = 0; i < N; i++) {
      float rr = sqrt((float(i) + 0.5) / float(N));
      float a = float(i) * 2.39996 + rot;
      vec2 uv = vUv + vec2(cos(a), sin(a)) * rr * R / res;
      float zs = linDepth(uv);
      float cs = cocR(zs);
      // the blurred background must not smear over a sharper thing in front of it
      if (zs > zc) cs = min(cs, max(cc, 0.6));
      // aperture shape: circle wide open, polygon when stopped down
      float poly = cos(PI / blades) / cos(mod(a + 0.3, sg) - 0.5 * sg);
      float w = smoothstep(rr * R - 0.7, rr * R + 0.7, cs * mix(1.0, poly, polyMix));
      w /= max(cs, 0.6) * max(cs, 0.6);
      acc += texture2D(tColor, uv).rgb * w;
      wsum += w;
    }
  }
  vec3 col = acc / wsum * exposure;
  col = aces(col);
  col = pow(col, vec3(1.0 / 2.2));
  float n = hash(gl_FragCoord.xy * 1.7) + hash(gl_FragCoord.yx * 2.3 + 11.0) - 1.0;
  col += n * noiseAmp * (0.35 + 0.65 * (1.0 - dot(col, vec3(0.333))));
  gl_FragColor = vec4(col, 1.0);
}`;

function canvasTex(w, h, draw) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

function pbr(id, repX, repY, extra = {}) {
  const L = new THREE.TextureLoader();
  const load = (n, srgb) => {
    const t = L.load(asset(`tex/${id}/${n}.jpg`));
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(repX, repY);
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  return new THREE.MeshStandardMaterial({ map: load('diff', true), normalMap: load('nor'), roughnessMap: load('rough'), ...extra });
}

// Which background set the studio builds. 'cafe' = 窗边咖啡馆 (mood board R1, first scene to perfect); 'living' = old living room.
const SET = 'cafe';

// Extra café dressing: coffee bar + espresso machine, menu board, wall shelves with jars, second window, rug, more tables, plants.
function buildCafeExtras(bg, prop, C) {
  const std = (color, rough = 0.6, metal = 0) => new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
  const box = (w, h, d, mat, x, y, z, parent = bg, shadow = true) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = shadow;
    parent.add(m);
    return m;
  };
  const cyl = (r, h, mat, x, y, z, parent = bg, seg = 16) => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), mat);
    m.position.set(x, y, z);
    m.castShadow = m.receiveShadow = true;
    parent.add(m);
    return m;
  };
  const wood = std('#5a3b28', 0.55), dark = std('#2a211b', 0.5), steel = std('#b9b6b0', 0.3, 0.9), cream = std('#e8dcc8', 0.5);
  // ---- coffee bar on the back wall, left of the window
  const bar = new THREE.Group();
  bar.position.set(-5.0, 0, 0.45);
  bg.add(bar);
  box(2.6, 1.0, 0.6, std('#3a4a44', 0.7), 0, 0.5, 0, bar);
  box(2.75, 0.06, 0.72, wood, 0, 1.03, 0.02, bar);
  // espresso machine silhouette
  box(0.62, 0.38, 0.45, steel, -0.7, 1.25, -0.02, bar);
  box(0.66, 0.05, 0.48, dark, -0.7, 1.46, -0.02, bar);
  for (const dx of [-0.16, 0.16]) { cyl(0.03, 0.08, dark, -0.7 + dx, 1.13, 0.2, bar); }
  // grinder
  box(0.18, 0.38, 0.2, dark, -0.15, 1.25, -0.05, bar);
  cyl(0.07, 0.14, std('#d8d0c4', 0.3), -0.15, 1.5, -0.05, bar);
  // cups, jars, cake dome
  for (let i = 0; i < 5; i++) cyl(0.04, 0.07, cream, 0.15 + i * 0.1, 1.09, 0.12, bar, 12);
  cyl(0.15, 0.03, cream, 0.95, 1.07, 0.05, bar);
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: '#ffffff', transparent: true, opacity: 0.25, roughness: 0.05 }));
  dome.position.set(0.95, 1.085, 0.05);
  bar.add(dome);
  cyl(0.09, 0.07, std('#c98b4a', 0.6), 0.95, 1.1, 0.05, bar);
  // stools
  for (const dx of [-0.8, 0, 0.8]) {
    cyl(0.17, 0.05, std('#8a5a3a', 0.5), dx, 0.7, 0.8, bar);
    cyl(0.02, 0.68, dark, dx, 0.35, 0.8, bar, 8);
    cyl(0.14, 0.02, dark, dx, 0.01, 0.8, bar, 12);
  }
  // menu board over the bar
  const menu = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.8), new THREE.MeshStandardMaterial({
    roughness: 0.9,
    map: canvasTex(512, 280, (c, w, h) => {
      c.fillStyle = '#23262a'; c.fillRect(0, 0, w, h);
      c.strokeStyle = '#8b6b45'; c.lineWidth = 10; c.strokeRect(5, 5, w - 10, h - 10);
      c.fillStyle = '#f1e7d2'; c.font = 'bold 34px serif'; c.fillText('CAFE', 30, 55);
      c.font = '22px serif';
      ['Espresso      22', 'Americano     26', 'Latte        32', 'Flat White   34', 'Pour Over    38', 'Cheesecake   30'].forEach((t, i) => c.fillText(t, 30, 100 + i * 28));
    }),
  }));
  menu.position.set(-5.0, 2.0, 0.03);
  bg.add(menu);
  // ---- wall shelves with jars (right of the window gap)
  const shelfMat = wood;
  for (const [sx, sy, sw] of [[-6.2, 1.6, 1.0], [-6.2, 2.1, 1.0], [0.9, 1.55, 0.9], [0.9, 2.0, 0.9]]) {
    box(sw, 0.035, 0.22, shelfMat, sx, sy, 0.12);
    const jars = ['#d9c3a0', '#8aa37a', '#c27a4a', '#e8e0d0', '#6b8cae'];
    for (let i = 0; i < 4; i++) {
      const h = 0.12 + ((i * 37) % 5) * 0.015;
      const m = std(jars[(i + Math.round(sx * 3)) % jars.length], 0.35);
      cyl(0.05, h, m, sx - sw / 2 + 0.12 + i * (sw - 0.2) / 3, sy + 0.018 + h / 2, 0.12, bg, 12);
    }
  }
  // ---- second window on the right
  const win2 = new THREE.Group();
  win2.position.set(5.6, 1.75, 0.02);
  win2.add(new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.7), new THREE.MeshBasicMaterial({ color: new THREE.Color('#e9d9bf').multiplyScalar(1.8) })));
  const fm = std('#2b2622', 0.6);
  for (const [w, h, x, y] of [[1.6, 0.06, 0, 0.86], [1.6, 0.06, 0, -0.86], [0.06, 1.75, -0.75, 0], [0.06, 1.75, 0.75, 0], [0.05, 1.7, 0, 0], [1.5, 0.05, 0, 0.1]]) box(w, h, 0.06, fm, x, y, 0.03, win2, false);
  bg.add(win2);
  // ---- rug under the mid ground (off-centre so the person stays on wood)
  const rug = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 1.8), new THREE.MeshStandardMaterial({
    roughness: 1,
    map: canvasTex(256, 160, (c, w, h) => {
      c.fillStyle = '#7a3b32'; c.fillRect(0, 0, w, h);
      c.strokeStyle = '#e6d3a8'; c.lineWidth = 6; c.strokeRect(10, 10, w - 20, h - 20);
      c.strokeStyle = '#3b4f63'; c.lineWidth = 4; c.strokeRect(24, 24, w - 48, h - 48);
      c.fillStyle = '#c99b4e';
      for (let i = 0; i < 5; i++) { c.beginPath(); c.moveTo(48 + i * 40, h / 2); c.lineTo(68 + i * 40, h / 2 - 20); c.lineTo(88 + i * 40, h / 2); c.lineTo(68 + i * 40, h / 2 + 20); c.fill(); }
    }),
  }));
  rug.rotation.x = -Math.PI / 2;
  rug.rotation.z = 0.12;
  rug.position.set(0.2, 0.006, 3.0);
  rug.receiveShadow = true;
  bg.add(rug);
  // ---- furniture (async)
  (async () => {
    // extra tables further back, sides only
    for (const [x, z, ry] of [[-4.4, 3.4, 0.4], [3.6, 3.9, -0.2], [-1.3, 4.5, 0.1], [5.4, 2.6, 0.3]]) {
      const t = await prop('WoodenTable_01', bg, { x, z, ry, h: 0.74, src: C('WoodenTable_01') });
      prop('WoodenChair_01', bg, { x: x - 0.55, z: z + 0.1, ry: ry + Math.PI / 2, h: 0.9, src: C('WoodenChair_01') });
      prop('WoodenChair_01', bg, { x: x + 0.55, z: z - 0.1, ry: ry - Math.PI / 2, h: 0.9, src: C('WoodenChair_01') });
      prop('ceramic_vase_01', bg, { x: x + 0.1, z, y: t.top, h: 0.16, src: C('ceramic_vase_01') });
      // cups on table
      for (const dx of [-0.25, 0.3]) cyl(0.04, 0.07, cream, x + dx, t.top + 0.035, z + 0.1, bg, 12);
    }
    // plants
    prop('potted_plant_02', bg, { x: -6.3, z: 0.7, h: 0.9, src: C('potted_plant_02') });
    prop('potted_plant_04', bg, { x: 6.2, z: 0.8, s: 1.3 });
    prop('potted_plant_04', bg, { x: -4.3, z: 3.6, s: 1.0 });
    prop('potted_plant_02', bg, { x: 6.2, z: 3.4, h: 1.1, src: C('potted_plant_02') });
    // pendant lamps over the back tables and the bar
    for (const [x, z] of [[-4.4, 3.4], [3.6, 3.9], [-5.0, 0.7]]) prop('hanging_industrial_lamp', bg, { x, z, y: 2.1, h: 0.4, src: C('hanging_industrial_lamp') });
  })();
  for (const [x, z] of [[-4.4, 3.4], [3.6, 3.9], [-5.0, 0.7]]) {
    const glow = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffd49a').multiplyScalar(8) }));
    glow.position.set(x, 2.05, z);
    bg.add(glow);
  }
  const barLight = new THREE.PointLight('#ffbf7a', 4, 5, 1.6);
  barLight.position.set(-5.0, 1.9, 0.9);
  bg.add(barLight);
}

// Window-side café: daylight window on the left, wooden tables, industrial lamps, bare bulbs at several depths
// (small bright sources are what turn into bokeh discs). Assets: Poly Haven + ambientCG, CC0 (public/models/cafe, public/tex).
function buildCafe(scene, bg, prop, fillShelf, key, fill) {
  new HDRLoader().load(asset('hdri/comfy_cafe_2k.hdr'), (t) => {
    t.mapping = THREE.EquirectangularReflectionMapping;
    scene.environment = t;
    scene.environmentIntensity = 0.45;
  });
  // window light from the left (cool daylight) + warm room fill from the right
  key.color.set('#eef3ff');
  key.intensity = 2.6;
  key.position.set(-5, 3.4, 2.2);
  fill.color.set('#ffc98f');
  fill.intensity = 0.55;
  fill.position.set(4, 2.4, 2.5);
  const acg = (id, rx, ry) => {
    const L = new THREE.TextureLoader();
    const ld = (n, srgb) => {
      const t = L.load(asset(`tex/${id}/${id}_1K-JPG_${n}.jpg`));
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(rx, ry);
      t.anisotropy = 8;
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      return t;
    };
    return new THREE.MeshStandardMaterial({ map: ld('Color', true), normalMap: ld('NormalGL'), roughnessMap: ld('Roughness') });
  };
  const C = (id) => `models/cafe/${id}/${id}_1k.gltf`;
  // floor + back wall
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 8), acg('WoodFloor043', 5, 3));
  floor.rotation.x = -Math.PI / 2;
  floor.position.set(0, 0.002, 3.6);
  floor.receiveShadow = true;
  bg.add(floor);
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(14, 3.4), acg('Plaster001', 4, 1));
  wall.material.color.set('#efe6da');
  wall.position.y = 1.7;
  wall.receiveShadow = true;
  bg.add(wall);
  // big window (an emissive daylight panel behind dark mullions)
  const win = new THREE.Group();
  win.position.set(-2.1, 1.75, 0.02);
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 1.9), new THREE.MeshBasicMaterial({ color: new THREE.Color('#dfeaf5').multiplyScalar(2.2) }));
  win.add(glass);
  const frameMat = new THREE.MeshStandardMaterial({ color: '#2b2622', roughness: 0.6 });
  const bar = (w, h, x, y) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, 0.06), frameMat); m.position.set(x, y, 0.03); win.add(m); };
  bar(3.7, 0.07, 0, 0.96); bar(3.7, 0.07, 0, -0.96); bar(3.7, 0.05, 0, 0.25);
  for (const x of [-1.83, -0.6, 0.6, 1.83]) bar(0.06, 1.95, x, 0);
  bg.add(win);
  // sill with plants
  const sill = new THREE.Mesh(new THREE.BoxGeometry(3.8, 0.05, 0.3), new THREE.MeshStandardMaterial({ color: '#6b4a34', roughness: 0.5 }));
  sill.position.set(-2.1, 0.78, 0.15);
  sill.castShadow = sill.receiveShadow = true;
  bg.add(sill);
  (async () => {
    prop('potted_plant_02', bg, { x: -3.4, z: 0.18, y: 0.8, h: 0.55 });
    prop('ceramic_vase_01', bg, { x: -1.4, z: 0.15, y: 0.8, h: 0.22, src: C('ceramic_vase_01') });
    prop('potted_plant_02', bg, { x: -0.6, z: 0.2, y: 0.8, h: 0.42 });
    // tables and chairs at two depths
    for (const [x, z, ry] of [[-2.6, 1.3, 0.2], [0.9, 2.6, -0.3], [-0.9, 0.7, 0.1]]) {
      const t = await prop('WoodenTable_01', bg, { x, z, ry, h: 0.74, src: C('WoodenTable_01') });
      prop('WoodenChair_01', bg, { x: x - 0.55, z: z + 0.1, ry: ry + Math.PI / 2, h: 0.9, src: C('WoodenChair_01') });
      prop('WoodenChair_01', bg, { x: x + 0.55, z: z - 0.1, ry: ry - Math.PI / 2, h: 0.9, src: C('WoodenChair_01') });
      prop('ceramic_vase_01', bg, { x: x + 0.1, z, y: t.top, h: 0.16, src: C('ceramic_vase_01') });
    }
    // bookshelf + armchair on the right
    const shelf = await prop('wooden_bookshelf_worn', bg, { x: 2.4, z: 0.25 });
    fillShelf(bg, shelf, 2.4);
    prop('modern_arm_chair_01', bg, { x: 4.1, z: 1.0, ry: -0.6, src: C('modern_arm_chair_01') });
    prop('potted_plant_04', bg, { x: 3.5, z: 0.5, s: 1.1 });
    // industrial lamps over the tables
    for (const [x, z] of [[-2.6, 1.3], [0.9, 2.6]]) {
      prop('hanging_industrial_lamp', bg, { x, z, y: 2.05, h: 0.45, src: C('hanging_industrial_lamp') });
    }
  })();
  for (const [x, z] of [[-2.6, 1.3], [0.9, 2.6]]) {
    const l = new THREE.PointLight('#ffbf7a', 5, 6, 1.6);
    l.position.set(x, 1.95, z);
    bg.add(l);
    const glow = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffd49a').multiplyScalar(8) }));
    glow.position.set(x, 2.0, z);
    bg.add(glow);
  }
  // bare bulbs on cords at three depths: the bokeh
  const cordMat = new THREE.MeshBasicMaterial({ color: '#1a1714' });
  const bulbGeo = new THREE.SphereGeometry(0.028, 10, 8);
  let n = 0;
  for (const [z, xs] of [[0.35, [-0.9, 0.2, 0.9, 1.5, 3.3]], [1.2, [-1.3, -0.5, 0.4, 1.1]], [2.0, [-4.2, -0.9, 0.0, 0.8, 1.9, 3.6]], [3.0, [-3.4, -0.6, 0.5, 2.6]]]) {
    for (const x of xs) {
      const y = 1.75 + 0.45 * Math.sin(n * 2.3);
      const cord = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.004, 3.4 - y), cordMat);
      cord.position.set(x, (3.4 + y) / 2, z);
      bg.add(cord);
      const b = new THREE.Mesh(bulbGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(['#ffd9a0', '#ffc27a', '#ffe4b8'][n % 3]).multiplyScalar(10) }));
      b.position.set(x, y - 0.03, z);
      bg.add(b);
      n++;
    }
  }
  buildCafeExtras(bg, prop, C);
}

function buildSet() {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#0c0d10');
  if (SET !== 'cafe') new HDRLoader().load(asset('hdri/brown_photostudio_02.hdr'), (t) => {
    t.mapping = THREE.EquirectangularReflectionMapping;
    scene.environment = t;
    scene.environmentIntensity = 0.55;
  });
  const key = new THREE.DirectionalLight('#fff0dc', 2.4);
  key.position.set(2.5, 4.2, 5);
  key.target.position.set(0, 1, -1);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  Object.assign(key.shadow.camera, { left: -5, right: 5, top: 5, bottom: -3, near: 0.5, far: 30 });
  key.shadow.bias = -0.0004;
  key.shadow.normalBias = 0.02;
  scene.add(key, key.target);
  const fill = new THREE.DirectionalLight('#b9ccff', 0.5);
  fill.position.set(-4, 2.5, 3);
  scene.add(fill);

  // room shell
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(14, 80), pbr('laminate_floor_02', 7, 40));
  floor.rotation.x = -Math.PI / 2;
  floor.position.z = -6;
  floor.receiveShadow = true;
  scene.add(floor);
  const wallMat = pbr('beige_wall_001', 10, 2.4);
  for (const sx of [-1, 1]) {
    const w = new THREE.Mesh(new THREE.PlaneGeometry(80, 3.4), wallMat);
    w.rotation.y = -sx * (Math.PI / 2);
    w.position.set(sx * 7, 1.7, -6);
    scene.add(w);
  }
  const ceil = new THREE.Mesh(new THREE.PlaneGeometry(14, 80), new THREE.MeshStandardMaterial({ color: '#d8d4cc', roughness: 1 }));
  ceil.rotation.x = Math.PI / 2;
  ceil.position.set(0, 3.4, -6);
  scene.add(ceil);

  const gltf = new GLTFLoader();
  // one load per file; every further copy is a clone that shares geometry, materials and textures.
  // (Loading each chair/table separately put ~1 GB of duplicate textures on the GPU and crashed phones
  // as soon as a wide or pulled-back shot brought the whole café into view.)
  const gltfCache = new Map();
  const prop = async (id, parent, { x = 0, z = 0, y = 0, ry = 0, s = 1, h = 0, src = '' } = {}) => {
    const url = asset(src || `models/ph/${id}/${id}.gltf`);
    if (!gltfCache.has(url)) gltfCache.set(url, gltf.loadAsync(url).then((g) => (shrinkTextures(g.scene), g)));
    const o = (await gltfCache.get(url)).scene.clone();
    o.scale.setScalar(s);
    if (h) {
      const b0 = new THREE.Box3().setFromObject(o);
      o.scale.setScalar((s * h) / (b0.max.y - b0.min.y));
    }
    o.rotation.y = ry;
    o.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(o);
    o.position.set(x, y - box.min.y, z);
    o.traverse((m) => m.isMesh && ((m.castShadow = true), (m.receiveShadow = true)));
    parent.add(o);
    return { o, top: y + (box.max.y - box.min.y), size: box.getSize(new THREE.Vector3()) };
  };

  // rows of books on each shelf board (procedural: colour + size variation)
  const bookCols = ['#7b2d26', '#1f3b57', '#c9a45c', '#2f5d46', '#5b3a6b', '#d9d2c0', '#2b2f38', '#b0632f', '#8c8577', '#3d5a80'];
  const fillShelf = (parent, shelf, cx) => {
    const w = shelf.size.x * 0.82;
    const h = shelf.size.y;
    const levels = 5;
    let seed = Math.abs(Math.round(cx * 100)) + 7;
    const rnd = () => ((seed = (seed * 9301 + 49297) % 233280), seed / 233280);
    for (let lv = 0; lv < levels; lv++) {
      const y0 = h * (0.045 + (lv * 0.93) / levels);
      let x = cx - w / 2;
      while (x < cx + w / 2 - 0.03) {
        if (rnd() < 0.08) {
          x += 0.06 + rnd() * 0.1;
          continue;
        }
        const bw = 0.018 + rnd() * 0.03;
        const bh = (h / levels) * (0.5 + rnd() * 0.3);
        const book = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, 0.13 + rnd() * 0.05), new THREE.MeshStandardMaterial({ color: bookCols[(rnd() * bookCols.length) | 0], roughness: 0.75 }));
        book.position.set(x + bw / 2, y0 + bh / 2, 0.25);
        book.rotation.z = rnd() < 0.07 ? 0.18 : 0;
        book.castShadow = true;
        parent.add(book);
        x += bw + 0.002;
      }
    }
  };

  // ---- background (café or the old living room); the whole group slides back and forth
  const bg = new THREE.Group();
  if (SET === 'cafe') buildCafe(scene, bg, prop, fillShelf, key, fill);
  else {
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(14, 3.4), pbr('painted_plaster_wall', 5, 1.2));
  wall.position.y = 1.7;
  wall.receiveShadow = true;
  bg.add(wall);
  (async () => {
    const shelf = await prop('wooden_bookshelf_worn', bg, { x: -2.3, z: 0.25 });
    const s2 = shelf.o.clone();
    s2.position.x = -2.3 + shelf.size.x + 0.04;
    bg.add(s2);
    fillShelf(bg, shelf, -2.3);
    fillShelf(bg, shelf, -2.3 + shelf.size.x + 0.04);
    prop('Sofa_01', bg, { x: 1.5, z: 0.62 });
    prop('mid_century_lounge_chair', bg, { x: 3.9, z: 1.1, ry: -0.7 });
    prop('potted_plant_02', bg, { x: -3.9, z: 0.6, s: 1.3 });
    prop('hanging_picture_frame_01', bg, { x: 1.0, z: 0.04, y: 1.55 });
    prop('hanging_picture_frame_01', bg, { x: 2.1, z: 0.04, y: 1.75, s: 0.8 });
    const tb = await prop('side_table_01', bg, { x: -0.1, z: 0.55 });
    prop('ceramic_vase_02', bg, { x: -0.1, z: 0.55, y: tb.top });
    const ct = await prop('coffee_table_round_01', bg, { x: 1.5, z: 1.7 });
    prop('book_encyclopedia_set_01', bg, { x: 1.45, z: 1.7, y: ct.top, ry: 0.4 });
    prop('modern_ceiling_lamp_01', bg, { x: 1.5, z: 1.4, y: 2.45 });
  })();
  const lampLight = new THREE.PointLight('#ffc98a', 6, 9, 1.8);
  lampLight.position.set(1.5, 2.3, 1.4);
  bg.add(lampLight);
  // warm fairy lights: small bright sources are what turn into bokeh discs
  const bulbGeo = new THREE.SphereGeometry(0.012, 8, 6);
  const bulbCols = ['#ffd9a0', '#ffc27a', '#ffe9c8', '#ffb08a'];
  const bulb = (x, y, z, i) => {
    const b = new THREE.Mesh(bulbGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(bulbCols[i % 4]).multiplyScalar(9) }));
    b.position.set(x, y, z);
    bg.add(b);
  };
  for (let i = 0; i < 70; i++) {
    const u = i / 69;
    const sagY = 0.22 * Math.sin(((u * 5) % 1) * Math.PI);
    bulb(-5.2 + u * 10.4, 2.75 - sagY, 0.12 + 0.03 * Math.sin(i * 1.7), i);
  }
  for (let i = 0; i < 26; i++) bulb(-2.75 + (i % 13) * 0.16, 1.05 + Math.floor(i / 13) * 0.62 + 0.02 * Math.sin(i), 0.5, i);
  }
  scene.add(bg);

  // ---- foreground: a plant on a side table, 1 m in front of the subject, off to the side
  const fg = new THREE.Group();
  fg.position.set(-0.7, 0, 1.0);
  scene.add(fg);
  prop('side_table_01', fg).then((t) => prop('potted_plant_04', fg, { y: t.top, s: 0.9 }));

  // ---- distance cards on the floor behind the subject
  const cards = [];
  for (const d of [1, 2, 3, 5, 8, 12, 20]) {
    const tex = canvasTex(256, 160, (g, w) => {
      g.fillStyle = '#f4f1ea';
      g.fillRect(0, 0, w, 160);
      g.fillStyle = '#1b1d22';
      g.font = 'bold 96px Helvetica';
      g.textAlign = 'center';
      g.fillText(`${d} m`, w / 2, 112);
    });
    const plain = () => new THREE.MeshStandardMaterial({ color: '#e9e5dc' });
    const card = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.15, 0.006), [plain(), plain(), plain(), plain(), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 }), plain()]);
    card.position.set(0.75 + d * 0.035, 0.074, -d);
    card.rotation.x = -0.28;
    card.castShadow = true;
    card.userData.d = d;
    scene.add(card);
    cards.push(card);
  }

  // ---- people
  const people = {};
  const fbx = new FBXLoader();
  const TL = new THREE.TextureLoader();
  const tex = (url, srgb) => {
    const t = TL.load(url);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  };
  const eye = new THREE.Vector3(0, 1.6, 0.1);
  const loadPerson = async (k) => {
    if (k === 'scan') return (people[k] = await loadScanHead());
    if (STATIC[k]) return (people[k] = await loadStatic(k));
    if (CHARS[k]) return (people[k] = await loadChar(k));
    const [, dir, pre] = PEOPLE[k];
    const o = await fbx.loadAsync(asset(`models/people/${dir}/${dir}.fbx`));
    o.scale.setScalar(0.01);
    o.traverse((m) => {
      if (!m.isMesh) return;
      m.castShadow = true;
      m.frustumCulled = false;
      m.material = m.material.map((old) => {
        const part = old.name.includes('opacity') ? 'opacity' : old.name.includes('head') ? 'head' : 'body';
        if (part === 'opacity') return new THREE.MeshStandardMaterial({ map: tex(asset(`models/people/${dir}/${pre}_opacity_color.png`), true), transparent: true, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.6 });
        return new THREE.MeshStandardMaterial({ map: tex(asset(`models/people/${dir}/${pre}_${part}_color.jpg`), true), normalMap: tex(asset(`models/people/${dir}/${pre}_${part}_normal.jpg`)), roughness: part === 'head' ? 0.55 : 0.8 });
      });
    });
    o.userData.bone = (n) => o.getObjectByName(n);
    // relax the A-pose: try each local axis and keep the rotation that lowers the hand most
    const tmp = new THREE.Vector3();
    for (const sd of ['L', 'R']) {
      const up = o.userData.bone(`Bip01_${sd}_UpperArm`);
      const hand = o.userData.bone(`Bip01_${sd}_Hand`);
      if (!up || !hand) continue;
      const q0 = up.quaternion.clone();
      let best = null;
      for (const ax of [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)]) {
        for (const sgn of [1, -1]) {
          up.quaternion.copy(q0).multiply(new THREE.Quaternion().setFromAxisAngle(ax, sgn * 0.68));
          o.updateMatrixWorld(true);
          const y = hand.getWorldPosition(tmp).y;
          if (!best || y < best.y) best = { y, q: up.quaternion.clone() };
        }
      }
      up.quaternion.copy(best.q);
    }
    o.userData.measureEye = () => {
      o.updateMatrixWorld(true);
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      o.userData.bone('Bip01_LEye')?.getWorldPosition(a);
      o.userData.bone('Bip01_REye')?.getWorldPosition(b);
      o.userData.eye = a.add(b).multiplyScalar(0.5);
      o.userData.eye.z += 0.012;
    };
    o.userData.measureEye();
    people[k] = o;
    return o;
  };
  if (import.meta.env.DEV) window.__people = people;
  return { scene, bg, eye, cards, people, loadPerson };
}

export function create(root, app) {
  const stage = el('div', { class: 'stage' });
  const side = el('div', { class: 'side' });
  const vfWrap = el('div', { class: 'vf-wrap' });
  const vfInfo = el('div', { class: 'vf-info' });
  const vfTag = el('div', { class: 'hud' });
  const ovWrap = el('div', { class: 'ov-wrap' });
  const ovHud = el('div', { class: 'hud' }, '俯瞰：绿 = 对焦平面 · 橙 = 清晰范围（景深）· 白线 = 取景范围（可拖动旋转）');
  // UI direction A「取景器」(mood board R1): viewfinder is the hero; camera-style dial strip below it;
  // lessons in a slim left rail; overhead map is a picture-in-picture; everything else in a drawer.
  const rail = el('div', { class: 'rail' });
  const vfRow = el('div', { class: 'vf-row' });
  const dialStrip = el('div', { class: 'dials' });
  const lessonCap = el('div', { class: 'lesson-cap', hidden: true });
  const ovToggle = el('button', { class: 'ov-toggle', type: 'button', title: '放大 / 缩小俯瞰图' }, '俯瞰 ⤢');
  lessonCap.addEventListener('click', () => (lessonCap.hidden = true));
  ovToggle.addEventListener('click', () => { ovWrap.classList.toggle('big'); layout(); });
  // model picker as faces on the picture itself (the drawer copy stays): visitors rarely open the drawer
  const faces = el('div', { class: 'faces', role: 'group', 'aria-label': '换模特' });
  vfRow.append(vfWrap, ovWrap, lessonCap, faces);
  ovWrap.append(ovToggle);
  stage.append(vfRow, dialStrip);
  const drawerBtn = el('button', { class: 'drawer-btn', type: 'button' }, '更多设置');
  drawerBtn.addEventListener('click', () => { root.classList.toggle('drawer-open'); drawerBtn.classList.toggle('on'); });
  const sheetX = el('button', { class: 'sheet-x', type: 'button' }, '完成');
  sheetX.addEventListener('click', () => drawerBtn.click());
  root.classList.add('vfui');
  root.append(rail, stage, side);

  const { scene, bg, eye, cards, people, loadPerson } = buildSet();
  const NEAR = 0.05;
  const FAR = 150;

  // viewfinder renderer + post pass
  const vf = new THREE.WebGLRenderer({ antialias: false });
  vf.shadowMap.enabled = true;
  vf.shadowMap.type = THREE.PCFShadowMap;
  vfWrap.append(vf.domElement, vfInfo, vfTag);
  const shot = new THREE.PerspectiveCamera(30, 16 / 9, NEAR, FAR);
  let rt = null;
  let rt2 = null;
  const postScene = new THREE.Scene();
  const blitScene = new THREE.Scene();
  const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const U = {
    tColor: { value: null }, tDepth: { value: null }, res: { value: new THREE.Vector2(1, 1) },
    near: { value: NEAR }, far: { value: FAR }, focusDist: { value: 2 }, focal: { value: 0.05 }, fno: { value: 2 }, pxPerM: { value: 1 },
    maxCoc: { value: 80 }, blades: { value: 9 }, polyMix: { value: 0 }, exposure: { value: 1 }, noiseAmp: { value: 0 }, seed: { value: 0 },
  };
  postScene.add(
    new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({ uniforms: U, vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }', fragmentShader: POST_FRAG, depthTest: false })
    )
  );
  const blitMat = new THREE.MeshBasicMaterial({ depthTest: false });
  blitScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), blitMat));

  // overview renderer
  const ov = new THREE.WebGLRenderer({ antialias: true });
  ov.setPixelRatio(Math.min(2, window.devicePixelRatio));
  ov.shadowMap.enabled = true;
  ov.toneMapping = THREE.ACESFilmicToneMapping;
  ovWrap.append(ov.domElement, ovHud);
  const ovCam = new THREE.PerspectiveCamera(40, 2, 0.1, 400);
  ovCam.layers.enable(1);
  ovCam.position.set(5.5, 2.9, 6.5);
  const ovCtl = new OrbitControls(ovCam, ov.domElement);
  ovCtl.target.set(0, 1, -1);
  ovCtl.enableDamping = true;
  ovCtl.maxPolarAngle = Math.PI / 2 - 0.02;
  const helpers = new THREE.Group();
  scene.add(helpers);

  // ---- state
  const lensList = [VIRTUAL, ...app.catalog.filter((l) => l.kind !== 'converter').sort((a, b) => a.focalMin - b.focalMin || a.focalMax - b.focalMax)];
  const st = {
    lens: VIRTUAL, f: 50, N: 2, D: 2.5, camH: 1.5, bgDist: 6, lock: true, focus: 2.5, person: 't_pixar',
    sceneKey: 'indoor', shutter: 1 / 50, iso: 800, autoIso: true, aspect: '16:9', crop: 1, cropKey: 'full', loupe: false,
  };
  let lesson = null;
  let crops = [];
  const cam = () => app.camera;

  function setPerson(k) {
    st.person = k;
    for (const b of faces.children) b.classList.toggle('on', b.dataset.k === k);
    personSeg?.set?.(k);
    for (const [pk, o] of Object.entries(people)) o.visible = pk === k;
    const show = (o) => {
      if (!o.parent) scene.add(o);
      o.visible = st.person === k;
      if (st.person === k) eye.copy(o.userData.eye);
      sync();
    };
    if (people[k]) show(people[k]);
    else loadPerson(k).then(show);
  }

  function buildCrops() {
    const c = cam();
    crops = [['full', c.format === 'FF' ? '全画幅，不裁切 1.0×' : 'APS-C 全幅面，不裁切', 1]];
    const modes = c.stabilizationModes || [];
    if (modes.includes('Active')) crops.push(['active', '增强防抖 Active ≈1.1×*', 1.1]);
    if (modes.includes('Dynamic Active')) crops.push(['dyn', '动态增强 Dynamic Active ≈1.3×*', 1.3]);
    if (c.format === 'FF') crops.push(['s35', 'APS-C / Super35 模式 1.5×', 1.5]);
    const seen = new Set();
    for (const v of c.video || []) {
      if (v.crop && v.crop > 1.01 && !seen.has(v.mode)) {
        seen.add(v.mode);
        crops.push([`v:${v.mode}`, `${v.mode} 录像裁切 ${v.crop}×`, v.crop]);
      }
    }
    cropSel.replaceChildren(...crops.map(([k, t]) => el('option', { value: k }, t)));
    if (!crops.find((x) => x[0] === st.cropKey)) st.cropKey = 'full';
    st.crop = crops.find((x) => x[0] === st.cropKey)[2];
  }

  const maxAp = (l, f) => {
    if (l.focalMax === l.focalMin) return l.fMaxWide;
    const t = (Math.log(f) - Math.log(l.focalMin)) / (Math.log(l.focalMax) - Math.log(l.focalMin));
    return l.fMaxWide + (l.fMaxTele - l.fMaxWide) * t;
  };

  // ---- controls
  const lensSel = el('select', { class: 'full', 'aria-label': '镜头' });
  for (const l of lensList) lensSel.append(el('option', { value: l.no }, l.name));
  lensSel.addEventListener('change', () => {
    setLens(Number(lensSel.value));
    user();
  });
  const thumb = el('img', { class: 'lens-thumb', alt: '' });
  const sF = slider({ label: '焦距', min: 0, max: 1, value: 0.5, fmt: () => '', onInput: (v) => ((st.f = Math.exp(Math.log(st.lens.focalMin) + v * (Math.log(st.lens.focalMax) - Math.log(st.lens.focalMin)))), user()) });
  const sN = slider({ label: '光圈', min: 0, max: 1, step: 1, value: 0, fmt: () => '', onInput: (v) => ((st.N = stops()[v]), user()) });
  const sD = slider({ label: '拍摄距离（机位到人物）', min: Math.log(0.3), max: Math.log(25), value: Math.log(st.D), fmt: () => '', onInput: (v) => ((st.D = Math.exp(v)), user()) });
  const sH = slider({ label: '机位高度', min: 0.3, max: 2.5, step: 0.01, value: st.camH, fmt: (v) => `${v.toFixed(2)} m`, onInput: (v) => ((st.camH = v), user()) });
  const sBg = slider({ label: '背景墙离人物', min: Math.log(1.5), max: Math.log(30), value: Math.log(st.bgDist), fmt: () => '', onInput: (v) => ((st.bgDist = Math.exp(v)), user()) });
  const personSeg = seg(Object.entries(MODELS).map(([k, t]) => [k, t]), st.person, (v) => setPerson(v));
  for (const k of READY) {
    const b = el('button', { type: 'button', class: 'face', title: `换成「${STATIC[k][0]}」`, 'aria-label': STATIC[k][0] },
      el('img', { src: asset(`models/chars/${k}_face.jpg`), alt: '', draggable: 'false' }), el('span', {}, STATIC[k][0]));
    b.dataset.k = k;
    b.addEventListener('click', () => setPerson(k));
    faces.append(b);
  }
  const cLock = check('对焦锁定人物眼睛（Eye AF）', st.lock, (v) => ((st.lock = v), user()));
  const sFocus = slider({ label: '对焦距离', min: Math.log(0.2), max: Math.log(100), value: Math.log(st.focus), fmt: () => '', onInput: (v) => ((st.focus = Math.exp(v)), user()) });
  const sceneSeg = seg(Object.entries(SCENES).map(([k, [t, ev]]) => [k, `${t} EV${ev}`]), st.sceneKey, (v) => ((st.sceneKey = v), user()));
  const sT = slider({ label: '快门', min: 0, max: SHUTTERS.length - 1, step: 1, value: SHUTTERS.indexOf(1 / 50), fmt: () => '', onInput: (v) => ((st.shutter = SHUTTERS[v]), user()) });
  const sIso = slider({ label: 'ISO', min: Math.log2(50), max: Math.log2(102400), step: 1 / 3, value: Math.log2(st.iso), fmt: () => '', onInput: (v) => ((st.iso = 2 ** v), (st.autoIso = false), user()) });
  const cAuto = check('自动 ISO（保持亮度正确）', st.autoIso, (v) => ((st.autoIso = v), user()));
  const aspSeg = seg([['16:9', '16:9 视频'], ['3:2', '3:2 照片']], st.aspect, (v) => ((st.aspect = v), layout(), user()));
  const cropSel = el('select', { class: 'full', 'aria-label': '裁切' });
  cropSel.addEventListener('change', () => {
    st.cropKey = cropSel.value;
    st.crop = crops.find((c) => c[0] === st.cropKey)[2];
    user();
  });
  const cLoupe = check('100% 放大检视（看单个像素）', st.loupe, (v) => ((st.loupe = v), layout(), sync()));
  const meter = el('i');
  const meterText = el('div', { class: 'spot-cap' });
  const kv = el('div', { class: 'kv' });
  const camNote = el('div', { class: 'note' });
  const lessonNote = el('div', { class: 'note' }, '选一课，参数会自己动起来演示；随时可以接手自己拖。也可以直接点取景画面，对焦到你点的地方。');
  const toBench = el('button', { class: 'btn', type: 'button' }, '在光学台看这支镜头的光路');
  toBench.addEventListener('click', () => app.go('bench', { lensNo: st.lens.no }));

  const base = { lock: true, camH: 1.5, autoIso: true, crop: 1, cropKey: 'full', loupe: false };
  const LESSONS = [
    {
      t: '① 光圈与景深', s: '光圈从 F1.4 收到 F16',
      text: '<b>只动光圈。</b>F 值越小，光束越粗，没对上焦的点摊成的圆斑越大：背景的小灯变成大光斑，前景的植物也糊掉。收到 F16，前后都清楚了，但 ISO 涨了 7 挡，噪点明显。看俯瞰图里橙色的清晰范围怎么变宽。',
      setup: () => Object.assign(st, base, { f: 50, D: 2.5, bgDist: 6 }),
      anim: (t) => (st.N = Math.exp(Math.log(1.4) + t * (Math.log(16) - Math.log(1.4)))),
    },
    {
      t: '② 焦距与视角', s: '机位不动，16mm 拉到 200mm',
      text: '<b>只动焦距，机位不动。</b>传感器大小固定，焦距越长，它"看到"的角度越窄，画面就是把中间那一块放大。注意人物和背景的相对大小关系没有变，只是裁得更紧。',
      setup: () => Object.assign(st, base, { N: 4, D: 4, bgDist: 6 }),
      anim: (t) => (st.f = Math.exp(Math.log(16) + t * (Math.log(200) - Math.log(16)))),
    },
    {
      t: '③ 空间压缩', s: '边变焦边后退，人物大小不变',
      text: '<b>焦距变长的同时机位后退，让人物在画面里一样大。</b>背景的沙发、书架被越"拉"越近、越大。所谓长焦压缩空间，其实是站得远造成的：透视只取决于机位到各物体的距离比，焦距只负责裁切。',
      setup: () => Object.assign(st, base, { N: 4, bgDist: 8 }),
      anim: (t) => {
        st.f = Math.exp(Math.log(20) + t * (Math.log(200) - Math.log(20)));
        st.D = (st.f / 35) * 1.5;
      },
    },
    {
      t: '④ 拍摄距离与景深', s: '85mm F1.8，从 8 米走到 1.2 米',
      text: '<b>焦距和光圈都不动，只是走近。</b>对焦距离越近，清晰范围越薄：8 米外全身像前后都还算清楚，走到 1.2 米拍特写，清晰范围只剩几厘米，耳朵都开始虚。',
      setup: () => Object.assign(st, base, { f: 85, N: 1.8, bgDist: 6 }),
      anim: (t) => (st.D = Math.exp(Math.log(8) + t * (Math.log(1.2) - Math.log(8)))),
    },
    {
      t: '⑤ 等效曝光', s: '光圈每收一挡，快门慢一挡，亮度不变',
      text: '<b>ISO 固定，光圈从 F1.4 收到 F11，快门同步放慢。</b>画面亮度始终不变，变的是景深（光圈管）和运动模糊（快门管，本仿真暂未渲染运动模糊）。拍视频时快门通常锁在帧率的两倍分之一（25p 用 1/50），所以实际上是靠光圈、ISO 和 ND 滤镜来配平。',
      setup: () => Object.assign(st, base, { f: 50, D: 2.5, bgDist: 6, autoIso: false, iso: 800, sceneKey: 'indoor' }),
      anim: (t) => {
        st.N = Math.exp(Math.log(1.4) + t * (Math.log(11) - Math.log(1.4)));
        st.shutter = (st.N * st.N) / (2 ** SCENES[st.sceneKey][1] * (st.iso / 100));
      },
    },
    {
      t: '⑥ 防抖裁切', s: '不裁切 → Active → Dynamic Active',
      text: '<b>电子防抖要留出画面边缘来做位移补偿，所以会裁切。</b>20mm 的镜头开 Dynamic Active 后视角约等于 26mm。想手持自拍又开强防抖，镜头就得比你以为的更广。<br>* 索尼只说明"视角变窄"，没有公布具体倍率；1.1× / 1.3× 是第三方测得的约值。没有这两个模式的机身，这一课不会有变化。',
      setup: () => Object.assign(st, base, { f: 20, N: 4, D: 0.7, bgDist: 5, camH: 1.55 }),
      anim: (t) => {
        const want = t < 0.33 ? 'full' : t < 0.66 ? 'active' : 'dyn';
        const c = crops.find((x) => x[0] === want) || crops[0];
        st.cropKey = c[0];
        st.crop = c[2];
      },
    },
    {
      t: '⑦ 换机身：全画幅 vs APS-C', s: '同一支 35mm 镜头，换到小一号的传感器上',
      text: '<b>镜头没变，换了一块小 1.5 倍的传感器。</b>镜头投出来的像是一样的，小传感器只截取中间一块，所以视角变窄（35mm 看起来像 52mm）。同样的 ISO 下，小传感器收到的总光量少一半多，噪点更明显。想拍回同样的取景就得后退，一后退，背景虚化就变弱：这就是"全画幅虚化更好"的由来。<br>演示结束后可以在右上角"机身"里自己换。',
      setup: () => Object.assign(st, base, { f: 35, N: 2.8, D: 2.2, bgDist: 6, autoIso: false, iso: 6400, shutter: 1 / 1000, sceneKey: 'indoor' }),
      anim: (t) => {
        const ff = app.cameras.find((c) => c.id === 'zv-e1') || app.cameras.find((c) => c.format === 'FF');
        const apsc = app.cameras.find((c) => c.format === 'APS-C');
        const want = t < 0.5 || !apsc ? ff : apsc;
        if (want && app.camera.id !== want.id) app.setCamera(want.id);
      },
    },
  ];
  const lessonBox = el('div', { class: 'lessons' });
  const lessonBtns = LESSONS.map((L, i) => {
    const m = L.t.match(/^(\S)\s*(.*)$/);
    const b = el('button', { class: 'lesson', type: 'button', title: `${L.t} — ${L.s}` }, el('i', {}, m[1]), el('b', {}, m[2].split('：')[0].split(' ')[0]), el('span', {}, L.s));
    b.addEventListener('click', () => startLesson(i));
    lessonBox.append(b);
    return b;
  });

  rail.append(el('div', { class: 'rail-h' }, '小课'), lessonBox);
  lessonCap.append(lessonNote);
  side.append(
    sheetX,
    el('h3', {}, '镜头'),
    el('div', { class: 'lens-pick' }, thumb, lensSel),
    sF.root,
    sN.root,
    el('h3', {}, '机位与布景'),
    personSeg.root,
    el('div', { class: 'ai-note' }, '模特为原创角色，3D 模型由 AI 生成（腾讯混元3D）'),
    sD.root,
    sH.root,
    sBg.root,
    el('h3', {}, '对焦'),
    el('div', { class: 'checks' }, cLock.root),
    sFocus.root,
    el('h3', {}, '曝光'),
    sceneSeg.root,
    sT.root,
    sIso.root,
    el('div', { class: 'checks' }, cAuto.root),
    el('div', { class: 'meter' }, meter),
    meterText,
    el('h3', {}, '机身、画幅与裁切'),
    camNote,
    aspSeg.root,
    el('div', { style: 'height:8px' }),
    cropSel,
    el('div', { class: 'checks', style: 'margin-top:8px' }, cLoupe.root),
    el('h3', {}, '算出来的量'),
    kv,
    el('div', { style: 'height:12px' }),
    toBench
  );


  // ---- dial strip: each cell drives one of the existing sliders (drag sideways or scroll, like a camera dial)
  const dials = [];
  function dial(s, label, short = (t) => t) {
    const val = el('b');
    const ticks = el('i', { class: 'ticks' });
    const cell = el('div', { class: 'dial', title: `${label}：左右拖动或滚轮` }, el('span', {}, label), val, ticks);
    const inp = s.input;
    const range = () => +inp.max - +inp.min;
    const put = (v) => {
      const st = +inp.step || 0.001;
      v = Math.min(+inp.max, Math.max(+inp.min, Math.round((v - +inp.min) / st) * st + +inp.min));
      if (v === +inp.value) return;
      inp.value = v;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    };
    let x0 = 0, v0 = 0, acc = 0;
    cell.addEventListener('pointerdown', (e) => { cell.setPointerCapture(e.pointerId); x0 = e.clientX; v0 = +inp.value; cell.classList.add('drag'); });
    cell.addEventListener('pointermove', (e) => { if (cell.classList.contains('drag')) put(v0 - ((e.clientX - x0) / 320) * range()); });
    const end = () => cell.classList.remove('drag');
    cell.addEventListener('pointerup', end);
    cell.addEventListener('pointercancel', end);
    cell.addEventListener('wheel', (e) => {
      e.preventDefault();
      acc += e.deltaY + e.deltaX;
      const st = +inp.step > 0.01 ? +inp.step : range() / 60;
      while (Math.abs(acc) >= 40) { put(+inp.value + Math.sign(acc) * st); acc -= Math.sign(acc) * 40; }
    }, { passive: false });
    dials.push(() => {
      val.textContent = short(s.root.querySelector('.row b').textContent);
      const fr = (+inp.value - +inp.min) / (range() || 1);
      ticks.style.backgroundPositionX = `${-fr * 320}px`;
      cell.classList.toggle('off', s.root.classList.contains('disabled') || inp.disabled);
    });
    dialStrip.append(cell);
  }
  const head = (t) => t.split('（')[0];
  dial(sF, '焦距', head);
  dial(sN, '光圈');
  dial(sT, '快门');
  dial(sIso, 'ISO', (t) => t.replace('ISO ', ''));
  dial(sFocus, '对焦');
  dial(sD, '拍摄距离');
  dialStrip.append(drawerBtn);
  const syncDials = () => dials.forEach((f) => f());

  function stops() {
    const open = maxAp(st.lens, st.f);
    return [open, ...F_STOPS.filter((x) => x > open * 1.07 && x <= (st.lens.fMin || 22))];
  }

  function setLens(no) {
    st.lens = lensList.find((l) => l.no === no) || VIRTUAL;
    lensSel.value = st.lens.no;
    thumb.hidden = !st.lens.no;
    if (st.lens.no) setLensImg(thumb, st.lens.no);
    st.f = Math.min(st.lens.focalMax, Math.max(st.lens.focalMin, st.f));
    st.N = Math.max(st.N, maxAp(st.lens, st.f));
    toBench.disabled = !app.presc.has(st.lens.no);
  }

  function user() {
    if (lesson) stopLesson();
    sync();
  }

  function startLesson(i) {
    stopLesson();
    const L = LESSONS[i];
    setLens(0);
    const wasLoupe = st.loupe;
    L.setup();
    if (wasLoupe !== st.loupe) layout();
    lesson = { L, i, t0: performance.now() };
    lessonBtns[i].classList.add('on');
    lessonNote.innerHTML = L.text;
    lessonCap.hidden = false;
    L.anim(0);
    sync();
  }
  function stopLesson() {
    if (!lesson) return;
    lessonBtns[lesson.i].classList.remove('on');
    lesson = null;
  }

  // ---- derived quantities + UI sync
  const Q = {};
  const fwd = new THREE.Vector3();
  function sync() {
    const l = st.lens;
    const c = cam();
    st.f = Math.min(l.focalMax, Math.max(l.focalMin, st.f));
    const open = maxAp(l, st.f);
    st.N = Math.min(l.fMin || 22, Math.max(open, st.N));
    // camera pose: aim at the eyes when close, lower on the body when far; but never so low that a tight
    // (long-lens) frame cuts off the top of the head: keep the head top inside the upper 90 % of the frame.
    const shH = (st.aspect === '16:9' ? c.sensorWmm * (9 / 16) : c.sensorHmm) / st.crop;
    const halfH = st.D * (shH / 2 / st.f);
    const headTop = eye.y / 0.89 + 0.05;
    let aimY = st.D < 1.6 ? eye.y : eye.y - Math.min(0.42, (st.D - 1.6) * 0.25);
    aimY = Math.min(eye.y, Math.max(aimY, headTop - 0.9 * halfH));
    if (st.aimY != null) aimY = st.aimY; // test hook: fixed aim (level camera for dolly ground truth)
    shot.position.set(0, st.camH, st.D);
    shot.lookAt(0, aimY, eye.z);
    shot.updateMatrixWorld();
    bg.position.z = -st.bgDist;
    for (const cd of cards) cd.visible = cd.userData.d < st.bgDist - 0.4;
    shot.getWorldDirection(fwd);
    const eyeDist = eye.clone().sub(shot.position).dot(fwd);
    if (st.lock) st.focus = eyeDist;
    st.focus = Math.max(l.minFocusM || 0.2, st.focus);
    // sensor + field of view
    const sw = c.sensorWmm / st.crop;
    const sh = (st.aspect === '16:9' ? c.sensorWmm * (9 / 16) : c.sensorHmm) / st.crop;
    const vfov = 2 * Math.atan(sh / 2 / st.f);
    const hfov = 2 * Math.atan(sw / 2 / st.f);
    shot.fov = (vfov * 180) / Math.PI;
    shot.aspect = sw / sh;
    // exposure
    const ev = SCENES[st.sceneKey][1];
    const isoTop = c.isoExtMax || c.isoMax || 102400;
    if (st.autoIso) st.iso = Math.min(isoTop, Math.max(c.isoMin || 100, (100 * st.N * st.N) / (st.shutter * 2 ** ev)));
    const evSet = Math.log2((st.N * st.N) / st.shutter) - Math.log2(st.iso / 100);
    const dEv = ev - evSet;
    // depth of field (thin lens; CoC criterion scales with the sensor diagonal)
    const f = st.f / 1000;
    const cocMm = (0.03 * Math.hypot(c.sensorWmm, c.sensorHmm)) / 43.27 / st.crop;
    const s = st.focus;
    const H = (f * f) / (st.N * (cocMm / 1000)) + f;
    const near = (s * (H - f)) / (H + s - 2 * f);
    const far = s >= H ? Infinity : (s * (H - f)) / (H - s);
    const bgZ = eyeDist + st.bgDist;
    const bgCoc = ((f * f * Math.abs(bgZ - s)) / (st.N * bgZ * (s - f))) * 1000;
    Object.assign(Q, { sw, sh, vfov, hfov, H, near, far, bgCoc, eyeDist, dEv, open, cocMm });

    // 100% view: render only a window of the sensor, one render pixel per sensor pixel
    const fullW = Math.round(c.imageWpx / st.crop);
    const fullH = Math.round(fullW * (sh / sw));
    shot.clearViewOffset();
    shot.updateProjectionMatrix();
    const rw = U.res.value.x;
    const rh = U.res.value.y;
    if (st.loupe && rw < fullW) {
      const p = eye.clone().setX(eye.x + 0.031).project(shot); // centre on one eye
      const x = Math.min(fullW - rw, Math.max(0, ((p.x + 1) / 2) * fullW - rw / 2));
      const y = Math.min(fullH - rh, Math.max(0, ((1 - p.y) / 2) * fullH - rh / 2));
      shot.setViewOffset(fullW, fullH, Math.round(x), Math.round(y), rw, rh);
      shot.updateProjectionMatrix();
      U.pxPerM.value = fullH / (sh / 1000);
      U.maxCoc.value = rh * 0.5;
    } else {
      U.pxPerM.value = rh / (sh / 1000);
      U.maxCoc.value = rh * 0.14;
    }
    const pitchUm = (c.sensorWmm / c.imageWpx) * 1000;
    const area = c.sensorWmm * c.sensorHmm;
    // noise: whole-image view scales with sensor area; per-pixel view with pixel size (both approximate)
    U.noiseAmp.value = st.loupe ? 0.012 * Math.sqrt(st.iso / 100) * (8.4 / pitchUm) : 0.0045 * Math.sqrt(st.iso / 100) * Math.sqrt(847.3 / area) * st.crop;
    U.focusDist.value = s;
    U.focal.value = f;
    U.fno.value = st.N;
    U.blades.value = l.blades || 9;
    U.polyMix.value = Math.min(1, Math.max(0, (st.N / open - 1.15) * 2.5));
    U.exposure.value = 2 ** dEv;

    // sliders
    const eq = (c.format === 'FF' ? 1 : 43.27 / Math.hypot(c.sensorWmm, c.sensorHmm)) * st.crop;
    const lf = Math.log(l.focalMax) - Math.log(l.focalMin);
    sF.enable(lf > 0);
    sF.set(lf > 0 ? (Math.log(st.f) - Math.log(l.focalMin)) / lf : 0);
    sF.setLabel(`${st.f.toFixed(0)} mm${eq > 1.02 ? `（视角≈全画幅 ${(st.f * eq).toFixed(0)} mm）` : ''}`);
    const S = stops();
    sN.setRange(0, S.length - 1);
    let ni = 0;
    S.forEach((x, i) => Math.abs(Math.log(x / st.N)) < Math.abs(Math.log(S[ni] / st.N)) && (ni = i));
    sN.set(ni);
    sN.setLabel(`F${st.N.toFixed(st.N < 10 ? 1 : 0)}`);
    sD.set(Math.log(st.D));
    sD.setLabel(fmtM(st.D));
    sH.set(st.camH);
    sBg.set(Math.log(st.bgDist));
    sBg.setLabel(fmtM(st.bgDist));
    cLock.input.checked = st.lock;
    sFocus.enable(!st.lock);
    sFocus.set(Math.log(st.focus));
    sFocus.setLabel(fmtM(st.focus));
    sceneSeg.set(st.sceneKey);
    let ti = 0;
    SHUTTERS.forEach((x, i) => Math.abs(Math.log(x / st.shutter)) < Math.abs(Math.log(SHUTTERS[ti] / st.shutter)) && (ti = i));
    sT.set(ti);
    const shText = st.shutter >= 0.3 ? `${st.shutter.toFixed(1)} s` : `1/${Math.round(1 / st.shutter)} s`;
    sT.setLabel(shText);
    sIso.set(Math.log2(Math.min(102400, st.iso)));
    const isoR = st.iso >= 1000 ? Math.round(st.iso / 100) * 100 : Math.round(st.iso / 10) * 10;
    sIso.setLabel(`ISO ${isoR}`);
    cAuto.input.checked = st.autoIso;
    cLoupe.input.checked = st.loupe;
    cropSel.value = st.cropKey;
    meter.style.left = `${50 + Math.max(-3, Math.min(3, dEv)) * (50 / 3)}%`;
    meterText.textContent = Math.abs(dEv) < 0.17 ? '曝光正确' : `${dEv > 0 ? '过曝' : '欠曝'} ${Math.abs(dEv).toFixed(1)} 挡`;
    camNote.innerHTML = `<b>${c.name}</b>：${c.format === 'FF' ? '全画幅' : 'APS-C'}传感器 ${c.sensorWmm}×${c.sensorHmm} mm，${c.megapixels} MP（${c.imageWpx}×${c.imageHpx}），像素边长 ${pitchUm.toFixed(1)} µm。在右上角"机身"换一台，看视角、噪点和放大后的细节怎么变。`;

    const deg = (r) => `${((r * 180) / Math.PI).toFixed(1)}°`;
    kv.innerHTML = '';
    const row = (k, v) => kv.append(el('span', {}, k), el('b', {}, v));
    row('视角（水平 × 垂直）', `${deg(hfov)} × ${deg(vfov)}`);
    row('人物处的取景范围', `${(2 * Math.tan(hfov / 2) * eyeDist).toFixed(2)} × ${(2 * Math.tan(vfov / 2) * eyeDist).toFixed(2)} m`);
    row('光束直径（焦距 ÷ F）', `${(st.f / st.N).toFixed(1)} mm`);
    row('清晰范围（景深）', `${fmtM(near)} – ${fmtM(far)}`);
    row('景深总深度', fmtM(far - near));
    row('超焦距', fmtM(H));
    row('背景上一个点的圆斑', `${bgCoc.toFixed(2)} mm · 画面宽的 ${((bgCoc / sw) * 100).toFixed(1)}%`);
    row('输出分辨率', `${fullW} × ${fullH}`);

    vfInfo.innerHTML = `<span><b>${st.f.toFixed(0)}</b>mm</span><span>F<b>${st.N.toFixed(st.N < 10 ? 1 : 0)}</b></span><span><b>${shText}</b></span><span>ISO <b>${isoR}</b></span><span>对焦 <b>${fmtM(s)}</b></span>`;
    vfTag.textContent = `${c.name}${st.loupe ? ' · 100% 放大（对焦点附近）' : ''}`;
    rebuildHelpers();
  }

  // ---- overview helpers (layer 1: invisible to the shot camera)
  function rebuildHelpers() {
    for (const o of [...helpers.children]) {
      helpers.remove(o);
      o.traverse((m) => {
        m.geometry?.dispose();
        m.material?.dispose?.();
      });
    }
    const M = shot.matrixWorld;
    const th = Math.tan(Q.hfov / 2);
    const tv = Math.tan(Q.vfov / 2);
    const corner = (d, sx, sy) => new THREE.Vector3(sx * th * d, sy * tv * d, -d).applyMatrix4(M);
    const rect = (d) => [corner(d, -1, -1), corner(d, 1, -1), corner(d, 1, 1), corner(d, -1, 1)];
    const addObj = (o) => {
      o.layers.set(1);
      helpers.add(o);
    };
    const reach = Math.min(60, Q.eyeDist + st.bgDist + 0.5);
    const far4 = rect(reach);
    const pts = [];
    for (const p of far4) pts.push(shot.position.clone(), p);
    for (let i = 0; i < 4; i++) pts.push(far4[i], far4[(i + 1) % 4]);
    addObj(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.5 })));
    const plane = (d, color, fillOp) => {
      const r = rect(d);
      addObj(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(r), new THREE.LineBasicMaterial({ color })));
      if (fillOp) addObj(new THREE.Mesh(new THREE.BufferGeometry().setFromPoints([r[0], r[1], r[2], r[0], r[2], r[3]]), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: fillOp, side: THREE.DoubleSide, depthWrite: false })));
    };
    plane(st.focus, '#49e08a', 0.22);
    plane(Q.near, '#ff8a2a', 0.07);
    if (Number.isFinite(Q.far) && Q.far < reach) plane(Q.far, '#ff8a2a', 0.07);
    const farD = Math.min(Number.isFinite(Q.far) ? Q.far : reach, reach);
    const fl = (d, sx) => {
      const p = corner(d, sx, 0);
      p.y = 0.012;
      return p;
    };
    const a = fl(Q.near, -1), b = fl(Q.near, 1), c2 = fl(farD, 1), d2 = fl(farD, -1);
    addObj(new THREE.Mesh(new THREE.BufferGeometry().setFromPoints([a, b, c2, a, c2, d2]), new THREE.MeshBasicMaterial({ color: '#ff8a2a', transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false })));
    // camera rig, drawn 3× life size so it is visible
    const k = 3;
    const c = cam();
    const rig = new THREE.Group();
    const bd = ((c.depthMm || 54) / 1000) * k;
    const body = new THREE.Mesh(new THREE.BoxGeometry(((c.widthMm || 121) / 1000) * k, ((c.heightMm || 72) / 1000) * k, bd), new THREE.MeshStandardMaterial({ color: '#2a2c30', roughness: 0.5 }));
    const len = ((st.lens.lengthMm || 90) / 1000) * k;
    const rad = ((st.lens.diameterMm || 70) / 2000) * k;
    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad * 0.9, len, 24), new THREE.MeshStandardMaterial({ color: '#15161a', roughness: 0.4 }));
    barrel.rotation.x = Math.PI / 2;
    barrel.position.z = -(bd / 2 + len / 2);
    rig.add(body, barrel);
    rig.position.copy(shot.position);
    rig.quaternion.copy(shot.quaternion);
    rig.traverse((o) => o.layers.set(1));
    helpers.add(rig);
  }

  // ---- layout
  function layout() {
    const W = vfWrap.clientWidth;
    const Hh = vfWrap.clientHeight;
    if (!W || !Hh) return;
    const asp = st.aspect === '16:9' ? 16 / 9 : cam().sensorWmm / cam().sensorHmm;
    let w = W;
    let h = W / asp;
    if (h > Hh) {
      h = Hh;
      w = Hh * asp;
    }
    const pr = Math.min(window.devicePixelRatio, 1600 / w, 2);
    vf.setPixelRatio(pr);
    vf.setSize(Math.floor(w), Math.floor(h));
    const z = st.loupe ? LOUPE_Z : 1;
    const pw = Math.floor((w * pr) / z);
    const ph = Math.floor((h * pr) / z);
    rt?.dispose();
    rt2?.dispose();
    rt = new THREE.WebGLRenderTarget(pw, ph, { type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(pw, ph), samples: 4 });
    rt.depthTexture.type = THREE.UnsignedIntType;
    rt2 = new THREE.WebGLRenderTarget(pw, ph, { magFilter: THREE.NearestFilter, minFilter: THREE.NearestFilter });
    blitMat.map = rt2.texture;
    U.tColor.value = rt.texture;
    U.tDepth.value = rt.depthTexture;
    U.res.value.set(pw, ph);
    ov.setSize(ovWrap.clientWidth, ovWrap.clientHeight);
    ovCam.aspect = ovWrap.clientWidth / ovWrap.clientHeight;
    ovCam.updateProjectionMatrix();
  }
  new ResizeObserver(() => {
    layout();
    sync();
  }).observe(stage);

  // click to focus
  const ray = new THREE.Raycaster();
  vf.domElement.addEventListener('click', (e) => {
    const r = vf.domElement.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), shot);
    ray.layers.set(0);
    const hit = ray.intersectObjects(scene.children, true).find((h) => h.object.visible && h.object.layers.mask & 1);
    if (!hit) return;
    shot.getWorldDirection(fwd);
    st.focus = hit.point.clone().sub(shot.position).dot(fwd);
    st.lock = false;
    user();
  });

  // ---- loop
  let running = false;
  let lastT = 0;
  function tick(now) {
    if (!running) return;
    const dt = Math.min(0.05, (now - (lastT || now)) / 1000);
    lastT = now;
    people[st.person]?.userData.update?.(dt);
    if (lesson) {
      const t = Math.min(1, (now - lesson.t0) / 8000);
      const e = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      lesson.L.anim(e);
      sync();
      if (t >= 1) stopLesson();
    }
    syncDials();
    if (rt) {
      U.seed.value = (now % 1000) / 37;
      vf.setRenderTarget(rt);
      vf.render(scene, shot);
      if (st.loupe) {
        vf.setRenderTarget(rt2);
        vf.render(postScene, postCam);
        vf.setRenderTarget(null);
        vf.render(blitScene, postCam);
      } else {
        vf.setRenderTarget(null);
        vf.render(postScene, postCam);
      }
    }
    ovCtl.update();
    ov.render(scene, ovCam);
    requestAnimationFrame(tick);
  }

  buildCrops();
  setLens(0);
  setPerson(st.person);
  return {
    _st: st, // test hooks (scripts/refocal-truth.mjs)
    _sync: () => sync(),
    _canvas: vf.domElement,
    _eye: eye,
    // test hook: true z-depth (metres along the view axis) of the current shot, w×h, row 0 = top
    _truthDepth(w, h) {
      const t = new THREE.WebGLRenderTarget(w, h);
      const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
      const keep = scene.overrideMaterial, keepBg = scene.background;
      scene.overrideMaterial = mat;
      scene.background = null;
      vf.setRenderTarget(t);
      vf.setClearColor(0xffffff, 1);
      vf.clear();
      vf.render(scene, shot);
      const px = new Uint8Array(w * h * 4);
      vf.readRenderTargetPixels(t, 0, 0, w, h, px);
      vf.setRenderTarget(null);
      scene.overrideMaterial = keep;
      scene.background = keepBg;
      t.dispose();
      const out = new Float32Array(w * h), n = shot.near, f = shot.far;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = ((h - 1 - y) * w + x) * 4;
          const d = px[i] / 256 + px[i + 1] / 65536 + px[i + 2] / 16777216 + px[i + 3] / 255 / 16777216; // unpackRGBAToDepth
          out[y * w + x] = (n * f) / ((f - n) * d - f) * -1; // perspective depth → view distance
        }
      return Array.from(out);
    },
    _people: people,
    _setPerson: (k) => setPerson(k),
    show(opts) {
      layout();
      if (opts.lensNo) {
        stopLesson();
        setLens(opts.lensNo);
      }
      sync();
      if (!running) {
        running = true;
        requestAnimationFrame(tick);
      }
    },
    hide() {
      running = false;
    },
    onCamera() {
      buildCrops();
      layout();
      sync();
    },
    _state: () => ({ st, Q, people, scene, eye, sync }),
  };
}
