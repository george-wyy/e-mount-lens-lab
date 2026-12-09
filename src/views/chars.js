// Original studio characters (mood board R2: 小鲸 / 镜头娘 / 咖啡师), built at load time from VRoid's CC0 sample
// avatars (public/models/vrm, from opengameart.org/content/vroid-studio-cc0-models). Each recipe recolours the
// base materials (hair colour is a material factor over a grey texture; clothes are recoloured through canvas
// filters) and adds small procedural accessories parented to humanoid bones. Nothing from any brand mascot.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { VRMLoaderPlugin, VRMUtils } from '@pixiv/three-vrm';
import { asset } from '../assets.js';
import { shrinkTextures } from './shrink.js';

const loader = new GLTFLoader();
loader.register((parser) => new VRMLoaderPlugin(parser));

// canvas-filter recolour of a material's map; `paint(g, w, h)` may draw extra detail on top
function recolor(mat, filter, paint) {
  const src = mat.map?.image;
  if (!src) return;
  const c = document.createElement('canvas');
  c.width = src.width;
  c.height = src.height;
  const g = c.getContext('2d');
  g.filter = filter;
  g.drawImage(src, 0, 0);
  g.filter = 'none';
  paint?.(g, c.width, c.height);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = mat.map.flipY;
  t.wrapS = mat.map.wrapS;
  t.wrapT = mat.map.wrapT;
  mat.map = t;
  if (mat.uniforms?.map) mat.uniforms.map.value = t;
  // MToon samples a separate shade texture in the dark half of the ramp; VRoid points it at the same image
  if ('shadeMultiplyTexture' in mat) mat.shadeMultiplyTexture = t;
  if (mat.uniforms?.shadeMultiplyTexture) mat.uniforms.shadeMultiplyTexture.value = t;
  mat.needsUpdate = true;
}

// vertical gradient baked into the grey hair texture (texture V runs root -> tip), material colour set to white
function hairGradient(mat, top, tip) {
  recolor(mat, 'none', (g, w, h) => {
    g.globalCompositeOperation = 'multiply';
    const gr = g.createLinearGradient(0, 0, 0, h);
    gr.addColorStop(0, top);
    gr.addColorStop(0.45, top);
    gr.addColorStop(1, tip);
    g.fillStyle = gr;
    g.fillRect(0, 0, w, h);
  });
  setCol(mat, '#ffffff', '#9fb6d6');
}

function setCol(mat, col, shade) {
  mat.color?.set(col);
  if (shade && mat.shadeColorFactor) mat.shadeColorFactor.set(shade);
}

const mats = (vrm) => {
  const m = new Map();
  vrm.scene.traverse((o) => o.isMesh && [].concat(o.material).forEach((x) => m.set(x.name, x)));
  return (key) => [...m.entries()].filter(([n]) => n.includes(key)).map(([, x]) => x);
};

const std = (color, rough = 0.6, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness: rough, ...extra });

function onBone(vrm, bone, obj, pos, rot = [0, 0, 0]) {
  const b = vrm.humanoid.getNormalizedBoneNode(bone);
  obj.position.set(...pos);
  obj.rotation.set(...rot);
  obj.traverse((o) => o.isMesh && (o.castShadow = true));
  b.add(obj);
  return obj;
}

// small whale-tail hair clip (two flukes)
function whaleClip() {
  const s = new THREE.Shape();
  s.moveTo(0, 0);
  s.quadraticCurveTo(0.012, 0.006, 0.026, 0.016);
  s.quadraticCurveTo(0.02, 0.004, 0.006, -0.006);
  s.quadraticCurveTo(0.003, -0.012, 0, -0.02);
  s.quadraticCurveTo(-0.003, -0.012, -0.006, -0.006);
  s.quadraticCurveTo(-0.02, 0.004, -0.026, 0.016);
  s.quadraticCurveTo(-0.012, 0.006, 0, 0);
  const geo = new THREE.ExtrudeGeometry(s, { depth: 0.004, bevelEnabled: true, bevelSize: 0.0015, bevelThickness: 0.0015, bevelSegments: 2 });
  return new THREE.Mesh(geo, std('#f4fbff', 0.35));
}

function beret(color) {
  const g = new THREE.Group();
  const cap = new THREE.Mesh(new THREE.SphereGeometry(0.115, 32, 16), std(color, 0.9));
  cap.scale.set(1, 0.32, 1);
  const band = new THREE.Mesh(new THREE.TorusGeometry(0.088, 0.008, 8, 40), std(color, 0.9));
  band.rotation.x = Math.PI / 2;
  band.position.y = -0.018;
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.004, 0.006, 0.018, 8), std(color, 0.9));
  stem.position.y = 0.04;
  g.add(cap, band, stem);
  return g;
}

function glasses() {
  const g = new THREE.Group();
  const m = std('#3a2a20', 0.35, { metalness: 0.6 });
  for (const sx of [-1, 1]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.019, 0.0013, 8, 40), m);
    ring.position.x = sx * 0.031;
    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.019, 32), new THREE.MeshPhysicalMaterial({ color: '#ffffff', transparent: true, opacity: 0.12, roughness: 0.05, metalness: 0 }));
    lens.position.x = sx * 0.031;
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.0011, 0.0011, 0.1, 6), m);
    arm.rotation.x = Math.PI / 2;
    arm.position.set(sx * 0.05, 0, -0.05);
    g.add(ring, lens, arm);
  }
  const bridge = new THREE.Mesh(new THREE.TorusGeometry(0.008, 0.0012, 6, 16, Math.PI), m);
  bridge.position.y = 0.004;
  g.add(bridge);
  return g;
}

// compact camera body + lens, hanging on the chest
function camera() {
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.07, 0.04), std('#1d1d1f', 0.45));
  const top = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.012, 0.04), std('#b9b6ae', 0.3, { metalness: 0.8 }));
  top.position.y = 0.041;
  const lens = new THREE.Mesh(new THREE.CylinderGeometry(0.022, 0.024, 0.035, 32), std('#151515', 0.35));
  lens.rotation.x = Math.PI / 2;
  lens.position.z = 0.035;
  const glass = new THREE.Mesh(new THREE.CircleGeometry(0.016, 32), std('#1b2a3a', 0.05, { metalness: 0.9 }));
  glass.position.z = 0.0526;
  g.add(body, top, lens, glass);
  return g;
}

// apron: bib on the chest + skirt from the hips, flat panels slightly curved
function apron(color) {
  const m = std(color, 0.85, { side: THREE.DoubleSide });
  const panel = (w, h, bend) => {
    const geo = new THREE.PlaneGeometry(w, h, 12, 4);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) p.setZ(i, -bend * (p.getX(i) / (w / 2)) ** 2);
    geo.computeVertexNormals();
    return new THREE.Mesh(geo, m);
  };
  return { bib: panel(0.24, 0.2, 0.05), skirt: panel(0.4, 0.46, 0.09), m };
}

const RECIPES = {
  whale: {
    base: 'girl_bob',
    name: '小鲸',
    apply(vrm, M) {
      for (const h of M('HAIR')) {
        if (h.name.includes('HAIR_02')) setCol(h, '#f2faff', '#cfe3f0'); // the clip piece -> pearl white
        else hairGradient(h, '#1b2f6b', '#3fc7c9');
      }
      for (const i of M('EyeIris')) recolor(i, 'hue-rotate(185deg) saturate(1.3)');
      for (const t of M('Tops')) recolor(t, 'grayscale(1) brightness(2.3) contrast(0.85) sepia(0.12)', (g, w, h) => {
        // faint wave line across the chest
        g.strokeStyle = 'rgba(120,180,215,0.45)';
        g.lineWidth = w * 0.012;
        g.beginPath();
        for (let x = 0; x <= w; x += w / 60) g.lineTo(x, h * 0.62 + Math.sin((x / w) * Math.PI * 6) * h * 0.012);
        g.stroke();
      });
      for (const b of M('Bottoms')) recolor(b, 'hue-rotate(10deg) brightness(1.1)');
      for (const a of M('Accessory')) setCol(a, '#3fc7c9');
      onBone(vrm, 'head', whaleClip(), [0.07, 0.12, -0.05], [0.1, Math.PI + 0.5, 0.5]);
    },
    expr: { relaxed: 0.45 },
  },
  lens: {
    base: 'girl_bob',
    name: '镜头娘',
    apply(vrm, M) {
      for (const h of M('HAIR')) {
        if (h.name.includes('HAIR_02')) h.visible = false;
        else hairGradient(h, '#5a3020', '#8a4a2e');
      }
      for (const i of M('EyeIris')) recolor(i, 'hue-rotate(-10deg) saturate(0.7) brightness(0.9)');
      for (const t of M('Tops')) recolor(t, 'grayscale(1) brightness(1.9) sepia(0.55) saturate(1.6) hue-rotate(-12deg)');
      for (const b of M('Bottoms')) recolor(b, 'grayscale(1) brightness(1.4) sepia(1) saturate(2.4) hue-rotate(-25deg)');
      for (const a of M('Accessory')) setCol(a, '#b0532e');
      onBone(vrm, 'head', beret('#a3452a'), [-0.01, 0.175, 0.01], [-0.12, 0, 0.18]);
      onBone(vrm, 'head', glasses(), [0, 0.062, -0.085], [0, Math.PI, 0]);
      onBone(vrm, 'upperChest', camera(), [-0.02, -0.14, -0.13], [-0.15, Math.PI, 0]);
      // strap: diagonal band from the right shoulder to the left hip
      const strap = new THREE.Mesh(new THREE.BoxGeometry(0.028, 0.5, 0.006), std('#7a4a2c', 0.8));
      onBone(vrm, 'upperChest', strap, [0, -0.06, -0.135], [0.05, 0, 0.62]);
    },
    expr: { relaxed: 0.5 },
  },
  barista: {
    base: 'boy',
    name: '咖啡师',
    apply(vrm, M) {
      for (const h of M('HAIR')) setCol(h, '#4a3426', '#2a1d16');
      for (const t of M('Tops')) recolor(t, 'grayscale(1) brightness(0.95) sepia(0.4) hue-rotate(175deg) saturate(1.8)');
      for (const b of M('Bottoms')) recolor(b, 'brightness(0.8)');
      for (const i of M('EyeIris')) recolor(i, 'hue-rotate(160deg) saturate(0.5) brightness(0.8)');
      const { bib, skirt } = apron('#5b3a26');
      onBone(vrm, 'upperChest', bib, [0, -0.02, -0.125], [0.08, Math.PI, 0]);
      onBone(vrm, 'hips', skirt, [0, -0.17, -0.125], [-0.02, Math.PI, 0]);
      onBone(vrm, 'upperChest', camera(), [-0.07, -0.2, -0.17], [-0.1, Math.PI - 0.2, 0]);
    },
    expr: { relaxed: 0.35 },
  },
};

export const CHARS = Object.fromEntries(Object.entries(RECIPES).map(([k, r]) => [k, r.name]));

export async function loadChar(key) {
  const r = RECIPES[key];
  const gltf = await loader.loadAsync(asset(`models/vrm/${r.base}.vrm`));
  const vrm = gltf.userData.vrm;
  VRMUtils.removeUnnecessaryVertices(gltf.scene);
  VRMUtils.rotateVRM0(vrm);
  r.apply(vrm, mats(vrm));
  // arms down from the T-pose: try both signs, keep the one that lowers the hand
  const tmp = new THREE.Vector3();
  for (const sd of ['left', 'right']) {
    const up = vrm.humanoid.getNormalizedBoneNode(`${sd}UpperArm`);
    const lo = vrm.humanoid.getNormalizedBoneNode(`${sd}LowerArm`);
    const hand = vrm.humanoid.getNormalizedBoneNode(`${sd}Hand`);
    let best = null;
    for (const s of [1, -1]) {
      up.rotation.set(0, 0, s * 1.22);
      vrm.update(0);
      vrm.scene.updateMatrixWorld(true);
      const y = hand.getWorldPosition(tmp).y;
      if (!best || y < best.y) best = { y, s };
    }
    up.rotation.set(0.05, 0, best.s * 1.22);
    lo.rotation.set(0, best.s * -0.25, 0);
  }
  for (const [k, v] of Object.entries(r.expr || {})) vrm.expressionManager?.setValue(k, v);
  vrm.update(0);
  const o = vrm.scene;
  o.traverse((m) => {
    if (!m.isMesh) return;
    m.castShadow = true;
    m.frustumCulled = false;
  });
  o.userData.vrm = vrm;
  // blink every few seconds; spring bones settle
  let tb = 0;
  o.userData.update = (dt) => {
    tb += dt;
    const ph = tb % 4.2;
    vrm.expressionManager?.setValue('blink', ph < 0.12 ? Math.sin((ph / 0.12) * Math.PI) : 0);
    vrm.update(dt);
  };
  o.userData.measureEye = () => {
    o.updateMatrixWorld(true);
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    vrm.humanoid.getRawBoneNode('leftEye')?.getWorldPosition(a);
    vrm.humanoid.getRawBoneNode('rightEye')?.getWorldPosition(b);
    o.userData.eye = a.add(b).multiplyScalar(0.5);
    o.userData.eye.z += 0.02;
  };
  o.userData.measureEye();
  return o;
}

// ---- static characters generated from the R2 model sheets with an image-to-3D tool (public/models/chars/<key>.glb).
// They only need to stand still in the studio, so no rig: scale to a real height, stand on the floor, eye line
// from the head's bounding box.
export const STATIC = { t_pixar: ['女生', 1.62], t_whale: ['小鲸', 1.6], t_lens: ['镜头娘', 1.6], t_guy: ['咖啡师', 1.76] };

export async function loadStatic(key) {
  const [, height] = STATIC[key];
  const g = await new GLTFLoader().loadAsync(asset(`models/chars/${key}.glb`));
  const o = new THREE.Group();
  const m = shrinkTextures(g.scene, 1024);
  m.traverse((x) => {
    if (!x.isMesh) return;
    x.castShadow = true;
    x.receiveShadow = true;
    for (const mt of [].concat(x.material)) {
      if (mt.map) mt.map.anisotropy = 8;
      mt.envMapIntensity = 1;
    }
  });
  let box = new THREE.Box3().setFromObject(m);
  m.scale.setScalar(height / (box.max.y - box.min.y));
  box = new THREE.Box3().setFromObject(m);
  const c = box.getCenter(new THREE.Vector3());
  m.position.set(-c.x, -box.min.y, -c.z);
  o.add(m);
  o.userData.measureEye = () => {
    // stylized heads are big: eyes sit ~ 0.89 of the height in these sheets; front surface of the bbox at eye level
    o.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(o);
    o.userData.eye = new THREE.Vector3(0, b.min.y + (b.max.y - b.min.y) * 0.89, b.max.z * 0.5);
  };
  o.userData.measureEye();
  return o;
}

// A scanned real head (Lee Perry-Smith, Infinite Realities, CC BY 3.0) on a plain dark bust: stylised characters hide
// perspective changes, a real face doesn't. Used for 换焦段 ground truth and its demo, not offered as a studio model.
export async function loadScanHead() {
  const base = asset('models/head/');
  const g = await new GLTFLoader().loadAsync(`${base}LeePerrySmith.glb`);
  const tl = new THREE.TextureLoader();
  const [map, nor] = await Promise.all([tl.loadAsync(`${base}Map-COL.jpg`), tl.loadAsync(`${base}Infinite-Level_02_Tangent_SmoothUV.jpg`)]);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  const head = g.scene.children[0];
  head.material = new THREE.MeshStandardMaterial({ map, normalMap: nor, roughness: 0.55, metalness: 0 });
  head.castShadow = true;
  head.receiveShadow = true;
  const o = new THREE.Group();
  let box = new THREE.Box3().setFromObject(head);
  const BUST_H = 0.43; // the scan runs from the top of the skull down to the shoulders
  head.scale.multiplyScalar(BUST_H / (box.max.y - box.min.y));
  box = new THREE.Box3().setFromObject(head);
  const c = box.getCenter(new THREE.Vector3());
  const TOP = 1.74;
  head.position.add(new THREE.Vector3(-c.x, TOP - box.max.y, -c.z));
  o.add(head);
  const cloth = new THREE.MeshStandardMaterial({ color: 0x1d2026, roughness: 0.9 });
  const torso = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.17, 0.6, 48), cloth);
  torso.scale.z = 0.55;
  torso.position.set(0, TOP - BUST_H - 0.26, -0.02);
  torso.castShadow = true;
  o.add(torso);
  o.updateMatrixWorld(true);
  box = new THREE.Box3().setFromObject(head);
  o.userData.eye = new THREE.Vector3(0, TOP - 0.115, box.max.z - 0.03);
  o.userData.measureEye = () => {};
  return o;
}
