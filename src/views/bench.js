// Optical bench: 3D lens elements from the patent prescription + real ray tracing.
// Two modes: a guided "讲解" mode that asks one question at a time, and a "专业" mode
// with every control.
// Scene mapping: three.x = optical axis (z), three.y = optics y, three.z = optics x. Units mm.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { el, slider, check, seg, F_STOPS, fmtDist } from '../ui.js';
import { setLensImg } from '../assets.js';
import { LensSystem } from '../optics/system.js';
import { elements, GLASS } from '../optics/profile.js';

const COL_AXIS = new THREE.Color('#ffd08a');
const COL_FIELD = new THREE.Color('#4fd1c5');

const TOPICS = [
  { k: 'focal', t: '① 焦距', s: '镜头能"看"多宽' },
  { k: 'aperture', t: '② 光圈', s: '一次放进多少光' },
  { k: 'focus', t: '③ 对焦', s: '把哪个距离拍清楚' },
  { k: 'blur', t: '④ 虚化', s: '没对上焦的东西为什么糊' },
  { k: 'glass', t: '⑤ 镜片', s: '为什么要这么多片玻璃' },
];

export function create(root, app) {
  // UI direction A「取景器」(same language as the studio): the 3D bench is the hero; topics in a slim left rail;
  // the topic text is a caption over the picture, the result a picture-in-picture; controls are a dial strip;
  // professional readouts live in a drawer.
  root.classList.add('vfx');
  const stage = el('div', { class: 'stage' });
  const side = el('div', { class: 'side' });
  const rail = el('div', { class: 'rail' });
  const view = el('div', { class: 'b3d' }); // the 3D picture; everything 3D-sized is measured from this
  const vfRow = el('div', { class: 'vf-row' }, view);
  const dialStrip = el('div', { class: 'dials' });
  const hud = el('div', { class: 'hud' });
  const legend = el('div', { class: 'legend' });
  const labels = el('div', { class: 'labels3d' });
  for (const g of Object.values(GLASS)) legend.append(el('span', {}, el('i', { style: `background:${g.color}` }), g.label));
  view.append(labels, hud, legend);
  stage.append(vfRow, dialStrip);
  root.append(rail, stage, side);

  // ---- three setup
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.localClippingEnabled = true;
  renderer.setClearColor('#090a0c');
  view.prepend(renderer.domElement);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 1, 20000);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  scene.add(new THREE.HemisphereLight('#ffffff', '#30343c', 1.6));
  const key = new THREE.DirectionalLight('#ffffff', 1.6);
  key.position.set(-80, 120, 160);
  scene.add(key);
  const clip = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  const lensGroup = new THREE.Group();
  const rayGroup = new THREE.Group();
  const fixedGroup = new THREE.Group();
  scene.add(lensGroup, rayGroup, fixedGroup);

  // ---- state
  const rxLenses = app.catalog.filter((l) => l.hasPrescription);
  const st = {
    no: 47, fno: null, fieldFrac: 0.6, nRays: 11, cut: true, barrel: true, bundle: false, body: true, onPlane: true, objDist: 2000,
    spotField: 'axis', last: 'aperture', mode: 'guide', topic: 'focal', showLabels: true,
  };
  let sys = null;
  let lens = null;
  let stops = [];
  let moving = new Set(); // element indices that move when focusing
  let labelItems = [];
  const cam = () => app.camera;
  const pixelUm = () => (cam().sensorWmm / cam().imageWpx) * 1000;
  const halfDiag = () => Math.hypot(cam().sensorWmm, cam().sensorHmm) / 2;

  // sensor + body follow the selected camera
  function rebuildFixed() {
    for (const o of [...fixedGroup.children]) {
      fixedGroup.remove(o);
      o.geometry?.dispose();
      o.material?.dispose();
    }
    const c = cam();
    const planes = st.cut ? [clip] : [];
    const axis = new THREE.Line(
      new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-3000, 0, 0), new THREE.Vector3(60, 0, 0)]),
      new THREE.LineBasicMaterial({ color: '#2f3540' })
    );
    const sg = new THREE.PlaneGeometry(c.sensorWmm, c.sensorHmm);
    const sensor = new THREE.Mesh(sg, new THREE.MeshBasicMaterial({ color: '#4fd1c5', transparent: true, opacity: 0.35, side: THREE.DoubleSide }));
    sensor.rotation.y = Math.PI / 2;
    const frame = new THREE.LineSegments(new THREE.EdgesGeometry(sg), new THREE.LineBasicMaterial({ color: '#4fd1c5' }));
    frame.rotation.y = Math.PI / 2;
    const mount = new THREE.Mesh(new THREE.TorusGeometry(24.5, 1.6, 12, 64), new THREE.MeshStandardMaterial({ color: '#b9bec8', metalness: 0.9, roughness: 0.3, clippingPlanes: planes }));
    mount.rotation.y = Math.PI / 2;
    mount.position.x = -18;
    fixedGroup.add(axis, sensor, frame, mount);
    if (st.body) {
      const depth = Math.min(c.depthMm || 50, 60);
      const body = new THREE.Mesh(
        new THREE.BoxGeometry(depth, c.heightMm || 72, c.widthMm || 121),
        new THREE.MeshStandardMaterial({ color: '#23262c', transparent: true, opacity: 0.55, roughness: 0.7, clippingPlanes: planes })
      );
      body.position.set(-18 + depth / 2 + 0.5, 0, 0);
      fixedGroup.add(body);
    }
  }

  // ---- controls (shared by both modes; moved between containers)
  const sel = el('select', { class: 'full', 'aria-label': '镜头' });
  for (const l of rxLenses) sel.append(el('option', { value: l.no }, l.name));
  sel.addEventListener('change', () => loadLens(Number(sel.value)));
  const thumb = el('img', { class: 'lens-thumb', alt: '' });

  const sZoom = slider({ label: '变焦环（改变焦距）', min: 0, max: 1, value: 0, fmt: () => '', onInput: () => touch('zoom') });
  const sStop = slider({ label: '光圈', min: 0, max: 1, step: 1, value: 0, fmt: () => '', onInput: () => touch('aperture') });
  const sFocus = slider({ label: '对焦到多远', min: 0, max: 1, value: 0, fmt: () => '', onInput: () => touch('focus') });
  const sField = slider({ label: '青色光束来自画面的哪里', min: 0, max: 1, step: 0.01, value: st.fieldFrac, fmt: () => '', onInput: (v) => ((st.fieldFrac = v), touch('field')) });
  const sObj = slider({ label: '被拍的那个点离镜头多远', min: Math.log(100), max: Math.log(100000), value: Math.log(st.objDist), fmt: () => '', onInput: (v) => ((st.objDist = Math.exp(v)), touch('object')) });
  const sRays = slider({ label: '画多少条光线', min: 3, max: 31, step: 2, value: st.nRays, fmt: (v) => `${v}`, onInput: (v) => ((st.nRays = v), update()) });
  const cOn = check('被拍的点正好在对焦平面上', st.onPlane, (v) => ((st.onPlane = v), touch('object')));
  const cCut = check('剖开', st.cut, (v) => ((st.cut = v), rebuildFixed(), rebuildLens(), update()));
  const cBarrel = check('镜筒', st.barrel, (v) => ((st.barrel = v), rebuildLens()));
  const cBody = check('机身', st.body, (v) => ((st.body = v), rebuildFixed()));
  const cBundle = check('立体光束', st.bundle, (v) => ((st.bundle = v), update()));
  const cLabels = check('部件标注', st.showLabels, (v) => ((st.showLabels = v), (labels.hidden = !v)));
  const spotSeg = seg([['axis', '画面中心'], ['field', '画面边上']], st.spotField, (v) => ((st.spotField = v), update()));

  const modeSeg = seg([['guide', '讲解模式'], ['pro', '专业模式']], st.mode, (v) => {
    st.mode = v;
    setDrawer(v === 'pro'); // pro readouts live in the drawer: open it when switching to pro
    place();
    enterTopic(st.topic, false);
  });
  const warn = el('div', { class: 'note warn b-warn', hidden: true });
  const topicBox = el('div', { class: 'lessons' });
  const topicBtns = TOPICS.map((T) => {
    const [num, name] = T.t.split(' ');
    const b = el('button', { class: 'lesson', type: 'button', title: `${T.t} — ${T.s}` }, el('i', {}, num), el('b', {}, name), el('span', {}, T.s));
    b.addEventListener('click', () => enterTopic(T.k, true));
    topicBox.append(b);
    return b;
  });
  const intro = el('div', { class: 'note' });
  const slot = el('div'); // guide mode: the spot diagram for ⑤ goes here (inside the result picture-in-picture)
  const resultCanvas = el('canvas', { class: 'result' });
  const resultText = el('div', { class: 'result-text' });
  const guideBox = el('div', {}, el('div', { class: 'rail-h' }, '想弄明白'), topicBox);
  // topic caption over the picture (click to fold / unfold) and the result picture-in-picture
  const cap = el('div', { class: 'lesson-cap', title: '点击收起 / 展开' }, intro);
  cap.addEventListener('click', () => cap.classList.toggle('min'));
  const pip = el('div', { class: 'b-pip' }, el('div', { class: 'pip-h' }, '结果'), slot, resultCanvas, resultText);
  vfRow.append(cap, pip, warn); // children of the row, not the 3D view: phones stack them under the picture

  const note = el('div', { class: 'note' });
  const kv = el('div', { class: 'kv' });
  const spotCanvas = el('canvas', { class: 'spot' });
  const spotCap = el('div', { class: 'spot-cap' });
  const proCtl = el('div');
  const spotBox = el('div', {}, spotSeg.root, el('div', { style: 'height:8px' }), spotCanvas, spotCap);
  const spotHome = el('div');
  const proBox = el(
    'div',
    {},
    el('h3', {}, '操作'),
    proCtl,
    note,
    el('h3', {}, '一个点在传感器上拍成什么样（弥散斑图）'),
    spotHome,
    el('h3', {}, '由光线追迹算出的量'),
    kv
  );
  // drawer: pro readouts (pro mode) + display switches (both modes)
  side.append(
    proBox,
    el('h3', {}, '显示'),
    el('div', { class: 'checks' }, cCut.root, cBarrel.root, cBody.root, cBundle.root, cLabels.root),
    sRays.root
  );
  const toStudio = el('button', { class: 'b-go', type: 'button', title: '带这支镜头进拍摄棚，看拍出来的效果' }, '带这支镜头', el('br'), '进拍摄棚 →');
  toStudio.addEventListener('click', () => app.go('studio', { lensNo: st.no }));
  rail.append(el('div', { class: 'rail-h' }, '模式'), modeSeg.root, guideBox);

  // ---- dial strip: each cell drives one of the sliders above (drag sideways, scroll or arrow keys), like the studio
  const drawerBtn = el('button', { class: 'drawer-btn', type: 'button' }, '更多设置');
  function setDrawer(on) {
    root.classList.toggle('drawer-open', on);
    drawerBtn.classList.toggle('on', on);
  }
  drawerBtn.addEventListener('click', () => setDrawer(!root.classList.contains('drawer-open')));
  const sheetX = el('button', { class: 'sheet-x', type: 'button' }, '完成');
  sheetX.addEventListener('click', () => setDrawer(false));
  side.prepend(sheetX); // phones: the drawer is a bottom sheet and needs its own close button
  const dials = [];
  function dial(s, label, short = (t) => t) {
    const val = el('b');
    const ticks = el('i', { class: 'ticks' });
    const cell = el('div', { class: 'dial', tabindex: 0, role: 'slider', 'aria-label': label, title: `${label}：左右拖动、滚轮或方向键` }, el('span', {}, label), val, ticks);
    const inp = s.input;
    const range = () => +inp.max - +inp.min;
    const stepOf = () => (+inp.step > 0.01 ? +inp.step : range() / 60);
    const put = (v) => {
      const sp = +inp.step || 0.001;
      v = Math.min(+inp.max, Math.max(+inp.min, Math.round((v - +inp.min) / sp) * sp + +inp.min));
      if (v === +inp.value) return;
      inp.value = v;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
    };
    let x0 = 0;
    let v0 = 0;
    let acc = 0;
    cell.addEventListener('pointerdown', (e) => {
      cell.setPointerCapture(e.pointerId);
      x0 = e.clientX;
      v0 = +inp.value;
      cell.classList.add('drag');
    });
    cell.addEventListener('pointermove', (e) => cell.classList.contains('drag') && put(v0 - ((e.clientX - x0) / 320) * range()));
    const end = () => cell.classList.remove('drag');
    cell.addEventListener('pointerup', end);
    cell.addEventListener('pointercancel', end);
    cell.addEventListener('wheel', (e) => {
      e.preventDefault();
      acc += e.deltaY + e.deltaX;
      while (Math.abs(acc) >= 40) {
        put(+inp.value + Math.sign(acc) * stepOf());
        acc -= Math.sign(acc) * 40;
      }
    }, { passive: false });
    cell.addEventListener('keydown', (e) => {
      const d = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
      if (!d) return;
      e.preventDefault();
      put(+inp.value + d * stepOf());
    });
    const api = {
      s,
      cell,
      sync() {
        const t = short(s.root.querySelector('.row b').textContent);
        val.textContent = t;
        val.title = t;
        const fr = (+inp.value - +inp.min) / (range() || 1);
        ticks.style.backgroundPositionX = `${-fr * 320}px`;
        cell.classList.toggle('off', s.root.classList.contains('disabled'));
      },
    };
    dials.push(api);
    return api;
  }
  const dZoom = dial(sZoom, '焦距', (t) => t.replace('定焦 ', ''));
  const dStop = dial(sStop, '光圈');
  const dFocus = dial(sFocus, '对焦', (t) => (t.startsWith('这份') ? '∞' : t));
  const dObj = dial(sObj, '物点距离');
  const dField = dial(sField, '青色光束', (t) => (t === '正中心' ? '中心' : (t.match(/\d+%/) || [t])[0]));
  const syncDials = () => dials.forEach((d) => d.sync());
  const lensCell = el('div', { class: 'b-lens' }, thumb, el('div', {}, el('span', {}, `镜头 · 有光路的 ${rxLenses.length} 支`), sel));

  const cOnRow = el('div', { class: 'checks', style: 'margin:10px 0 2px' }, cOn.root);
  function place() {
    const guide = st.mode === 'guide';
    guideBox.hidden = !guide;
    proBox.hidden = guide;
    cap.hidden = !guide;
    pip.hidden = !guide;
    legend.hidden = guide && st.topic !== 'glass';
    // which dials are on the strip; in guide mode the ones this topic is about are marked amber
    const hot = { focal: [dZoom], aperture: [dStop], focus: [dFocus], blur: [dObj, dStop, dFocus], glass: [dStop] }[st.topic];
    const shown = guide ? (st.topic === 'blur' ? [dZoom, dStop, dFocus, dObj] : [dZoom, dStop, dFocus]) : [dZoom, dStop, dFocus, dObj, dField];
    for (const d of dials) d.cell.classList.toggle('hot', guide && hot.includes(d));
    dialStrip.replaceChildren(lensCell, ...shown.map((d) => d.cell), toStudio, drawerBtn);
    if (guide) {
      slot.replaceChildren(...(st.topic === 'glass' ? [spotBox] : []));
    } else {
      proCtl.replaceChildren(cOnRow);
      spotHome.replaceChildren(spotBox);
    }
    syncDials();
  }

  function enterTopic(k, fromClick) {
    st.topic = k;
    TOPICS.forEach((T, i) => topicBtns[i].classList.toggle('on', T.k === k));
    if (st.mode === 'guide' && sys) {
      // each topic sets the scene up so that only its own idea is visible
      st.bundle = false;
      cBundle.input.checked = false;
      if (k === 'focal') Object.assign(st, { onPlane: true, fieldFrac: 0.7 }), sFocus.set(0), sStop.set(0);
      if (k === 'aperture') Object.assign(st, { onPlane: true, fieldFrac: 0, bundle: true }), sFocus.set(0);
      if (k === 'focus') Object.assign(st, { onPlane: true, fieldFrac: 0 }), fromClick && sFocus.set(sys.canFocus ? 0.6 : 0);
      if (k === 'blur') {
        Object.assign(st, { onPlane: false, fieldFrac: 0 });
        if (fromClick) {
          sFocus.set(sys.canFocus ? 0.35 : 0);
          sStop.set(0);
          applyState();
          const d = sys.objectDistance === Infinity ? 3000 : sys.objectDistance * 2.5;
          st.objDist = Math.min(100000, Math.max(100, d));
          sObj.set(Math.log(st.objDist));
        }
      }
      if (k === 'glass') Object.assign(st, { onPlane: true, fieldFrac: 0.6, spotField: 'axis' }), sFocus.set(0), spotSeg.set('axis');
      sField.set(st.fieldFrac);
      cOn.input.checked = st.onPlane;
    }
    place();
    if (sys) {
      applyState();
      rebuildLens();
      update();
    }
  }

  function touch(what) {
    st.last = what;
    applyState();
    rebuildLens();
    update();
  }

  function loadLens(no) {
    st.no = no;
    lens = app.lens(no);
    sys = new LensSystem(app.presc.get(no));
    sel.value = no;
    setLensImg(thumb, no);
    sZoom.set(0);
    sFocus.set(0);
    sStop.set(0);
    sZoom.enable(sys.isZoom);
    sFocus.enable(sys.canFocus);
    sys.setState({ zoomT: 0, focusT: 0 });
    let worst = 0;
    for (const zt of sys.isZoom ? [0, 0.5, 1] : [0]) {
      sys.setState({ zoomT: zt, focusT: 0 });
      worst = Math.max(worst, sys.spot({ angleDeg: 0 }, 0, 13).rms * 1000);
    }
    warn.hidden = worst < 30;
    warn.textContent = `提醒：这支镜头的专利数据有瑕疵，光圈全开时边缘的光线汇聚不到一点（算出的光斑约 ${worst.toFixed(0)} µm，真镜头远小于此）。把光圈收小一两挡再看就正常了。`;
    st.fno = null;
    rebuildFixed();
    enterTopic(st.topic, true);
    frame();
  }

  function applyState() {
    sys.setState({ zoomT: sys.isZoom ? sZoom.get() : 0, focusT: sys.canFocus ? sFocus.get() : 0 });
    const open = sys.fnoOpen;
    stops = [open, ...F_STOPS.filter((f) => f > open * 1.07 && f <= (lens.fMin || 22))];
    sStop.setRange(0, stops.length - 1);
    const idx = Math.min(stops.length - 1, sStop.get());
    sStop.set(idx);
    st.fno = stops[idx];
    // which elements move when focusing (compare with infinity focus at this zoom)
    moving = new Set();
    if (sys.canFocus) {
      const zNow = sys.S.map((s) => s.z);
      const tNow = sys.focusT;
      sys.setState({ zoomT: sys.zoomT, focusT: tNow > 0.5 ? 0 : 1 });
      sys.S.forEach((s, i) => Math.abs(s.z - zNow[i]) > 0.05 && s.nd > 1 && moving.add(i));
      st.focusShift = Math.max(0, ...sys.S.map((s, i) => Math.abs(s.z - zNow[i])));
      sys.setState({ zoomT: sys.zoomT, focusT: tNow });
    }
    sys.setState({ zoomT: sys.zoomT, focusT: sys.focusT, fNumber: st.fno });
  }

  const sensorDist = () => (sys.objectDistance === Infinity ? Infinity : sys.objectDistance + sys.totalLength);

  // ---- lens geometry
  function clear(group) {
    for (const o of [...group.children]) {
      group.remove(o);
      o.geometry?.dispose();
      (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m?.dispose());
    }
  }

  function rebuildLens() {
    clear(lensGroup);
    const planes = st.cut ? [clip] : [];
    const els = elements(sys);
    const hiFocus = st.mode === 'guide' && st.topic === 'focus' && moving.size && moving.size < els.length - 1;
    let maxH = 0;
    let mvMin = Infinity;
    let mvMax = -Infinity;
    let mvH = 0;
    for (const e of els) {
      maxH = Math.max(maxH, e.H);
      const isMv = hiFocus && moving.has(e.index);
      if (isMv) {
        mvMin = Math.min(mvMin, e.pts[0][0]);
        mvMax = Math.max(mvMax, e.pts[e.pts.length - 1][0]);
        mvH = Math.max(mvH, e.H);
      }
      const color = hiFocus ? (isMv ? '#ffe04d' : '#6b7483') : GLASS[e.cls].color;
      const geo = new THREE.LatheGeometry(e.pts.map(([z, r]) => new THREE.Vector2(Math.max(r, 1e-4), z)), 56);
      geo.rotateZ(-Math.PI / 2);
      lensGroup.add(
        new THREE.Mesh(
          geo,
          new THREE.MeshPhysicalMaterial({ color, transparent: true, opacity: st.cut ? 0.34 : 0.22, roughness: 0.08, clearcoat: 1, side: THREE.DoubleSide, depthWrite: false, clippingPlanes: planes })
        )
      );
      const shape = new THREE.Shape();
      e.pts.forEach(([z, r], i) => (i ? shape.lineTo(z, r) : shape.moveTo(z, r)));
      for (let i = e.pts.length - 1; i >= 0; i--) shape.lineTo(e.pts[i][0], -e.pts[i][1]);
      const fill = new THREE.Mesh(new THREE.ShapeGeometry(shape), new THREE.MeshBasicMaterial({ color, transparent: true, opacity: st.cut ? (isMv ? 0.7 : 0.42) : 0.1, side: THREE.DoubleSide, depthWrite: false }));
      const outline = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints([...e.pts.map(([z, r]) => new THREE.Vector3(z, r, 0)), ...[...e.pts].reverse().map(([z, r]) => new THREE.Vector3(z, -r, 0))]),
        new THREE.LineBasicMaterial({ color, transparent: true, opacity: st.cut ? 1 : 0.35 })
      );
      lensGroup.add(fill, outline);
    }
    const barrelR = Math.max(maxH + 4, (lens.diameterMm || 0) / 2);
    labelItems = [
      { text: '传感器（成像的地方）', p: new THREE.Vector3(0, cam().sensorHmm / 2 + 3, 0) },
      { text: '前镜片（光从这里进）', p: new THREE.Vector3(sys.zFront, els[0].H + 5, 0) },
      { text: '卡口', p: new THREE.Vector3(-18, -30, 0) },
    ];
    if (hiFocus) labelItems.push({ text: '对焦组（黄色，前后滑动）', p: new THREE.Vector3((mvMin + mvMax) / 2, -(mvH + 6), 0), hot: true });
    if (sys.stopIndex >= 0) {
      const zs = sys.S[sys.stopIndex].z;
      const outer = Math.min(barrelR - 1, Math.max(sys.stopOpen * 1.9, sys.stopOpen + 6));
      const shape = new THREE.Shape();
      shape.absarc(0, 0, outer, 0, Math.PI * 2);
      const hole = new THREE.Path();
      const n = lens.blades || 9;
      const wide = sys.fStopScale > 0.97;
      const m = wide ? 64 : n;
      for (let k = 0; k <= m; k++) {
        const a = (k / m) * Math.PI * 2 + 0.3;
        const rr = wide ? sys.stopRadius : sys.stopRadius / Math.cos(Math.PI / n);
        (k ? hole.lineTo : hole.moveTo).call(hole, rr * Math.cos(a), rr * Math.sin(a));
      }
      shape.holes.push(hole);
      const iris = new THREE.Mesh(new THREE.ShapeGeometry(shape, 48), new THREE.MeshStandardMaterial({ color: st.topic === 'aperture' && st.mode === 'guide' ? '#7a3d10' : '#1c1e22', roughness: 0.5, metalness: 0.6, side: THREE.DoubleSide, clippingPlanes: planes }));
      iris.rotation.y = Math.PI / 2;
      iris.position.x = zs;
      lensGroup.add(iris);
      lensGroup.add(
        new THREE.LineSegments(
          new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(zs, sys.stopRadius, 0), new THREE.Vector3(zs, outer, 0),
            new THREE.Vector3(zs, -sys.stopRadius, 0), new THREE.Vector3(zs, -outer, 0),
          ]),
          new THREE.LineBasicMaterial({ color: '#ffffff' })
        )
      );
      labelItems.push({ text: '光圈（可开合的挡板）', p: new THREE.Vector3(zs, outer + 4, 0), hot: st.topic === 'aperture' });
    }
    if (st.barrel) {
      const len = -18 - (sys.zFront - 4);
      const geo = new THREE.CylinderGeometry(barrelR, Math.max(31, barrelR * 0.8), len, 64, 1, true);
      geo.rotateZ(-Math.PI / 2);
      const barrel = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: '#2b2e35', transparent: true, opacity: st.cut ? 0.5 : 0.16, roughness: 0.6, side: THREE.DoubleSide, depthWrite: false, clippingPlanes: planes }));
      barrel.position.x = sys.zFront - 4 + len / 2;
      lensGroup.add(barrel);
    }
    labels.replaceChildren(...labelItems.map((it) => (it.el = el('span', { class: it.hot ? 'hot' : '' }, it.text))));
  }

  function frame() {
    const L = -sys.zFront;
    const cx = (sys.zFront + 30) / 2;
    controls.target.set(cx, 0, 0);
    const vF = (camera.fov * Math.PI) / 360;
    const hF = Math.atan(Math.tan(vF) * camera.aspect);
    const d = Math.max(((L + 60) / 2 / Math.tan(hF)) * 1.08, (60 / Math.tan(vF)) * 1.2);
    camera.position.set(cx - d * 0.22, d * 0.26, d * 0.94);
    camera.near = 1;
    camera.far = d * 60;
    camera.updateProjectionMatrix();
  }

  // ---- rays + numbers
  function fields() {
    const half = (Math.atan(halfDiag() / sys.efl) * 180) / Math.PI;
    const ang = half * st.fieldFrac;
    const objD = st.onPlane ? sys.objectDistance : st.objDist;
    const mk = (a) => (objD === Infinity ? { angleDeg: a } : { dist: objD, height: -objD * Math.tan((a * Math.PI) / 180) });
    return { half, ang, objD, axis: mk(0), off: mk(ang) };
  }

  function addRays(rays, color, opacity) {
    const pos = [];
    for (const r of rays) {
      const p = r.path;
      if (!p) continue;
      for (let i = 0; i + 5 < p.length; i += 3) pos.push(p[i + 2], p[i + 1], p[i], p[i + 5], p[i + 4], p[i + 3]);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    rayGroup.add(new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false })));
  }

  const fStr = (f) => `F${f.toFixed(f < 10 ? 1 : 0)}`;

  function update() {
    if (!sys) return;
    clear(rayGroup);
    const F = fields();
    addRays(sys.fan(F.axis, st.nRays), COL_AXIS, 0.9);
    if (F.ang > 0.2) addRays(sys.fan(F.off, st.nRays), COL_FIELD, 0.8);
    if (st.bundle) addRays(sys.bundle(F.axis, 3), COL_AXIS, 0.28);

    sZoom.setLabel(sys.isZoom ? `${sys.efl.toFixed(0)} mm` : `定焦 ${sys.efl.toFixed(0)} mm`);
    sStop.setLabel(fStr(st.fno));
    sFocus.setLabel(sys.canFocus ? fmtDist(sensorDist()) : '这份数据只有无穷远');
    sField.setLabel(st.fieldFrac < 0.02 ? '正中心' : `离中心 ${Math.round(st.fieldFrac * 100)}%（${F.ang.toFixed(1)}°）`);
    sObj.enable(!st.onPlane);
    sObj.setLabel(st.onPlane ? fmtDist(sys.objectDistance) : fmtDist(st.objDist));
    syncDials();

    const fld = st.spotField === 'axis' ? F.axis : F.off;
    const sp = sys.spot(fld, 0, 27);
    drawSpot(sp);
    const pass = sp.total ? sp.n / sp.total : 0;
    const half = F.half;
    const ep = 2 * sys.epRadius;
    const p = app.presc.get(st.no);
    hud.textContent = `${lens.name}  ·  装在 ${cam().name} 上\n${lens.groups ?? '?'} 组 ${lens.elements ?? '?'} 片 · 数据来自专利 ${p.patent}`;

    if (st.mode === 'guide') {
      guide(F, sp);
      return;
    }

    kv.innerHTML = '';
    const row = (k, v) => kv.append(el('span', {}, k), el('b', {}, v));
    row('有效焦距 EFL', `${sys.efl.toFixed(2)} mm`);
    row('光圈值', `F${sys.fno.toFixed(2)}`);
    row('入瞳直径', `${ep.toFixed(1)} mm`);
    row('光阑孔径（实物）', `${(2 * sys.stopRadius).toFixed(1)} mm`);
    row('对角线视角', `${(2 * half).toFixed(1)}°`);
    row('光学总长（前镜面→传感器）', `${sys.totalLength.toFixed(1)} mm`);
    row('合焦物距（距传感器）', fmtDist(sensorDist()));
    row('放大倍率', sys.magnification ? `${Math.abs(sys.magnification).toFixed(3)}×` : '0');
    row('镜片', `${elements(sys).filter((e) => !e.cover).length} 片`);
    const texts = {
      aperture: `<b>光圈就是这块可变的挡板。</b>它把通过的光束直径限制在 ${ep.toFixed(1)} mm（焦距 ${sys.efl.toFixed(0)} ÷ F 值 ${sys.fno.toFixed(1)}）。每收一挡通光面积减半，同时最容易出像差的边缘光线被挡掉，所以光斑变小。`,
      focus: sys.canFocus ? `<b>对焦是在移动镜筒内部的对焦组。</b>现在合焦在距传感器 ${fmtDist(sensorDist())} 处，放大倍率 ${Math.abs(sys.magnification).toFixed(3)}×。` : '这份专利实施例只给了无穷远状态，没有近摄时的镜组位置。',
      zoom: `<b>变焦是在改变各镜组之间的间隔。</b>现在焦距 ${sys.efl.toFixed(1)} mm，对角线视角 ${(2 * half).toFixed(1)}°。`,
      field: `<b>斜着进来的光束被镜片边缘切掉一部分。</b>这一束约 ${Math.round(pass * 100)}% 的取样光线能到传感器，这就是暗角和"猫眼"光斑的来源。`,
      object: st.onPlane ? '<b>物体在对焦平面上：</b>光锥正好在传感器上收成一点。' : `<b>物体不在对焦平面上。</b>这一点在传感器上摊成直径约 ${(sp.geoR * 2000).toFixed(0)} µm 的弥散圆。`,
    };
    note.innerHTML = texts[st.last] || texts.aperture;
  }

  // ---- guided mode: plain-language text + one picture per topic
  function guide(F, sp) {
    const half = F.half;
    const c = cam();
    const hfov = 2 * Math.atan(c.sensorWmm / 2 / sys.efl);
    const g = prep(resultCanvas);
    const W = resultCanvas.clientWidth;
    const H = resultCanvas.clientHeight;
    if ((W < 20 || H < 20) && st.topic !== 'glass') return; // hidden (another tab is showing): nothing to draw (⑤ hides the canvas itself but still needs its text)
    const k = st.topic;
    if (k === 'focal') {
      intro.innerHTML = `<b>看金色的光线：</b>远处来的平行光穿过所有镜片后，汇聚到传感器上的一个点。镜头把光"折弯"的能力用<b>焦距</b>表示。<br>焦距短 → 光折得狠 → 能把很宽的景象塞进传感器（广角）。<br>焦距长 → 只有正前方一小块能落到传感器上（长焦，像望远镜）。<br><b>青色光线</b>来自画面边缘，看它进镜头时有多斜，那就是这支镜头能"看"的角度。`;
      const wide = 2 * Math.tan(hfov / 2) * 3;
      // top-down picture: camera at the bottom, 3 m line with a person
      const cx = W / 2;
      const cy = H - 22;
      const R = H - 50;
      const a = Math.min(hfov / 2, 1.45);
      g.fillStyle = 'rgba(255,138,42,.18)';
      g.strokeStyle = '#ff8a2a';
      g.beginPath();
      g.moveTo(cx, cy);
      g.lineTo(cx - Math.tan(a) * R, cy - R);
      g.lineTo(cx + Math.tan(a) * R, cy - R);
      g.closePath();
      g.fill();
      g.stroke();
      g.fillStyle = '#e7e9ee';
      g.fillRect(cx - 9, cy - 3, 18, 12);
      g.fillRect(cx - 4, cy - 9, 8, 7);
      // people every 0.5 m across the 3 m line: who is inside the frame?
      const pxPerM = R / 3;
      for (let x = -6; x <= 6; x += 1) {
        const px = cx + x * pxPerM;
        if (px < 6 || px > W - 6) continue;
        const inside = Math.abs(x) <= wide / 2;
        g.fillStyle = inside ? '#4fd1c5' : '#3a404b';
        g.beginPath();
        g.arc(px, cy - R - 2, 5, 0, 7);
        g.fill();
        g.fillRect(px - 5, cy - R + 4, 10, 9);
      }
      g.fillStyle = '#8d95a3';
      g.font = '11px sans-serif';
      g.fillText('俯视图：相机在下方，人站在 3 米外，每隔 1 米一个', 8, 14);
      resultText.innerHTML = `现在焦距 <b>${sys.efl.toFixed(0)} mm</b>，横向能看 <b>${((hfov * 180) / Math.PI).toFixed(0)}°</b>。<br>站在 3 米外拍，画面能装下 <b>${wide.toFixed(1)} 米</b>宽的东西${wide > 3 ? '（一排人都拍得进）' : wide > 1 ? '（一两个人）' : '（只够拍一张脸到半身）'}。${sys.isZoom ? '' : '<br><span class="dim">这是定焦镜头，焦距不能变。换一支变焦镜头（比如 24-70mm F2.8 GM II）可以拖动变焦环看镜片怎么动。</span>'}`;
    } else if (k === 'aperture') {
      const stopsDown = 2 * Math.log2(st.fno / sys.fnoOpen);
      const frac = 1 / 2 ** stopsDown;
      intro.innerHTML = `<b>看镜头中间那块橙色的挡板：</b>它就是光圈，由几片叶片围成一个可大可小的孔。<br>孔越大（F 值越<b>小</b>，如 F1.4），进来的光束越粗、越亮；孔越小（F 值越<b>大</b>，如 F16），光束越细、越暗。<br>F 值 = 焦距 ÷ 光束直径，所以数字每乘 1.4，进光量减半（叫"一挡"）。`;
      // front view of the iris
      const cx = W * 0.28;
      const cy = H / 2;
      const R = Math.min(W * 0.24, H / 2 - 10);
      g.fillStyle = '#2b1a0c';
      g.strokeStyle = '#ff8a2a';
      g.beginPath();
      g.arc(cx, cy, R, 0, 7);
      g.fill();
      g.stroke();
      const n = lens.blades || 9;
      const r = R * 0.92 * sys.fStopScale;
      g.fillStyle = '#ffe9c8';
      g.beginPath();
      if (sys.fStopScale > 0.97) g.arc(cx, cy, r, 0, 7);
      else for (let i = 0; i <= n; i++) (i ? g.lineTo : g.moveTo).call(g, cx + (r / Math.cos(Math.PI / n)) * Math.cos((i / n) * 6.283 + 0.3), cy + (r / Math.cos(Math.PI / n)) * Math.sin((i / n) * 6.283 + 0.3));
      g.fill();
      // light amount bar
      const bx = W * 0.6;
      const bw = W * 0.34;
      g.fillStyle = '#8d95a3';
      g.font = '11px sans-serif';
      g.fillText('从正面看光圈', cx - 36, H - 4);
      g.fillText('进光量（相对全开）', bx, cy - 22);
      g.fillStyle = '#23272f';
      g.fillRect(bx, cy - 12, bw, 20);
      g.fillStyle = '#ffd08a';
      g.fillRect(bx, cy - 12, Math.max(2, bw * frac), 20);
      g.fillStyle = '#e7e9ee';
      g.font = '13px ui-monospace, Menlo, monospace';
      g.fillText(`${frac >= 0.1 ? (frac * 100).toFixed(0) : (frac * 100).toFixed(1)}%`, bx, cy + 28);
      resultText.innerHTML = `现在 <b>${fStr(st.fno)}</b>：光束直径 <b>${(2 * sys.epRadius).toFixed(1)} mm</b>（${sys.efl.toFixed(0)} ÷ ${st.fno.toFixed(1)}），${stopsDown < 0.2 ? '这是这支镜头的最大光圈。' : `比全开收了 <b>${stopsDown.toFixed(1)} 挡</b>，进光只剩 ${(frac * 100).toFixed(frac >= 0.1 ? 0 : 1)}%。要保持照片一样亮，就得把快门放慢或把 ISO 调高同样的挡数。`}<br><span class="dim">光圈还决定背景虚化程度，见第 ④ 课。</span>`;
    } else if (k === 'focus') {
      intro.innerHTML = sys.canFocus
        ? `<b>看黄色的那组镜片：</b>拖动滑块，它们在镜筒里前后滑动，其他镜片不动。这就是"对焦"。<br>镜头一次只能让<b>一个距离</b>上的东西在传感器上汇聚成清晰的点。对焦组往前或往后挪一点，这个"清晰的距离"就从远处移到近处。相机的自动对焦马达推的就是这一小组镜片，所以它越轻，对焦越快。`
        : '这支镜头的专利数据只记录了对焦在无穷远时的状态，没有近距离时镜片的位置，所以这里动不了。换一支试试，比如 55mm F1.8 ZA 或 24-70mm F2.8 GM II。';
      // distance ruler
      const d = sensorDist();
      const lo = Math.log(Math.max(0.1, (lens.minFocusM || 0.2) * 0.9));
      const hi = Math.log(30);
      const X = (m) => 14 + ((Math.log(m) - lo) / (hi - lo)) * (W - 60);
      g.strokeStyle = '#3a404b';
      g.beginPath();
      g.moveTo(14, H / 2);
      g.lineTo(W - 10, H / 2);
      g.stroke();
      g.fillStyle = '#8d95a3';
      g.font = '11px ui-monospace, Menlo, monospace';
      for (const m of [0.2, 0.5, 1, 2, 5, 10, 30]) {
        if (Math.log(m) < lo) continue;
        g.fillRect(X(m), H / 2 - 4, 1, 8);
        g.fillText(m >= 30 ? '30m…∞' : `${m}m`, X(m) - 8, H / 2 + 22);
      }
      const px = d === Infinity ? W - 14 : X(Math.min(30, d / 1000));
      g.fillStyle = '#49e08a';
      g.beginPath();
      g.moveTo(px, H / 2 - 8);
      g.lineTo(px - 7, H / 2 - 24);
      g.lineTo(px + 7, H / 2 - 24);
      g.fill();
      g.fillText('清晰的距离', Math.min(W - 70, Math.max(4, px - 28)), H / 2 - 30);
      resultText.innerHTML = sys.canFocus
        ? `现在对焦在 <b>${fmtDist(d)}</b>${d === Infinity ? '（无穷远，拍风景）' : ''}。${moving.size ? `对焦组一共 <b>${moving.size} 片</b>镜片，从无穷远到最近只需移动约 <b>${st.focusShift.toFixed(1)} mm</b>。` : ''}<br><span class="dim">这支镜头最近能对到 ${lens.minFocusM} m（官方规格）。</span>`
        : '';
    } else if (k === 'blur') {
      const dia = sp.geoR * 2; // mm
      const pct = (dia / c.sensorWmm) * 100;
      const px = (dia * 1000) / pixelUm();
      const fd = sensorDist();
      intro.innerHTML = `<b>看光线在传感器附近的样子：</b>镜头对焦在 ${fmtDist(fd)}，但被拍的那个点在 ${fmtDist(st.objDist)}。它发出的光汇聚的位置就不在传感器上，而是在传感器${st.objDist > (fd === Infinity ? 1e12 : fd) ? '前面' : '后面'}。于是到达传感器时，光还是（或又成了）一个<b>圆斑</b>而不是一个点。<br>照片上每个没对上焦的点都变成这样一个圆斑，叠在一起就是"虚化"。<br>把光圈收小试试：光束变细，圆斑跟着变小，这就是"小光圈景深大"。`;
      // the blur disc drawn to scale on the frame
      const fw = W - 24;
      const fh = (fw * c.sensorHmm) / c.sensorWmm;
      const fy = Math.max(18, (H - fh) / 2 + 6);
      g.strokeStyle = '#4fd1c5';
      g.strokeRect(12, fy, fw, Math.min(fh, H - fy - 4));
      g.fillStyle = '#8d95a3';
      g.font = '11px sans-serif';
      g.fillText(`整张画面（${c.name} 传感器 ${c.sensorWmm}×${c.sensorHmm} mm），圆斑按比例画出`, 12, 13);
      g.fillStyle = 'rgba(255,208,138,.85)';
      g.beginPath();
      g.arc(12 + fw / 2, fy + Math.min(fh, H - fy - 4) / 2, Math.max(1.2, ((dia / c.sensorWmm) * fw) / 2), 0, 7);
      g.fill();
      resultText.innerHTML = `这个点在照片上是直径 <b>${dia < 0.1 ? `${(dia * 1000).toFixed(0)} µm` : `${dia.toFixed(2)} mm`}</b> 的圆斑，相当于画面宽度的 <b>${pct.toFixed(pct < 1 ? 2 : 1)}%</b>、约 <b>${px.toFixed(0)}</b> 个像素。${px < 2.5 ? '小到看不出来，算"清晰"。' : pct > 2 ? '已经是很明显的大光斑了。' : '看得出发虚。'}`;
    } else if (k === 'glass') {
      const els = elements(sys).filter((e) => !e.cover);
      const cnt = (cls) => els.filter((e) => e.cls === cls).length;
      intro.innerHTML = `<b>一片玻璃也能成像，但成的像很烂。</b>单片透镜有两个毛病：<br>1. 边缘的光比中心的光折得更狠，汇聚不到同一点（发虚）；<br>2. 蓝光比红光折得更狠，汇聚不到同一点（紫边、彩色镶边）。<br>所以镜头里塞了十几二十片，互相抵消对方的毛病。这支镜头有 <b>${els.length}</b> 片：<br><span style="color:${GLASS.asph.color}">■ 非球面 ${cnt('asph')} 片</span>：表面不是球面，专治毛病 1，一片顶好几片。<br><span style="color:${GLASS.ed.color}">■ 低色散 ${cnt('ed')} 片</span>：各种颜色折得差不多，专治毛病 2（索尼叫 ED / Super ED）。<br><span style="color:${GLASS.hi.color}">■ 高折射 ${cnt('hi')} 片</span>：折光能力强，同样效果可以做得更薄，镜头更小。<br><span style="color:${GLASS.std.color}">■ 普通玻璃 ${cnt('std')} 片</span>。`;
      resultCanvas.hidden = true;
      const rms = sp.rms * 1000;
      resultText.innerHTML = `上面的小图是<b>一个点光源被这支镜头拍成的样子</b>（放大很多倍，灰格 = ${c.name} 的一个像素，${pixelUm().toFixed(1)} µm）。理想是一个点；现在这团的平均半径是 <b>${rms.toFixed(1)} µm ≈ ${(rms / pixelUm()).toFixed(1)} 个像素</b>${rms < pixelUm() ? '，比一个像素还小，说明在这台机身上镜头不是清晰度的瓶颈。' : '。'}<br>红绿蓝三色的点没完全重合，就是残留的色散。把光圈收小，看这团怎么缩小。`;
      return;
    }
    resultCanvas.hidden = false;
  }

  function prep(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth || 300;
    const H = canvas.clientHeight || 150;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    const g = canvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, H);
    return g;
  }

  function drawSpot(sp) {
    const W = spotCanvas.clientWidth;
    if (!W) return;
    const dpr = window.devicePixelRatio || 1;
    spotCanvas.width = spotCanvas.height = W * dpr;
    const g = spotCanvas.getContext('2d');
    g.scale(dpr, dpr);
    g.clearRect(0, 0, W, W);
    if (!sp.n) {
      spotCap.textContent = '这个位置没有光线到达传感器。';
      return;
    }
    const PIX = pixelUm();
    const need = sp.geoR * 1000 * 1.25;
    const steps = [25, 50, 100, 200, 400, 800, 1600, 3200, 6400];
    const halfUm = steps.find((s) => s >= need) || need;
    const k = W / 2 / halfUm;
    const cells = halfUm / PIX;
    if (cells <= 30) {
      g.strokeStyle = '#1c2027';
      g.lineWidth = 1;
      for (let i = -Math.ceil(cells); i <= cells; i++) {
        const p = W / 2 + (i + 0.5) * PIX * k;
        g.beginPath();
        g.moveTo(p, 0);
        g.lineTo(p, W);
        g.moveTo(0, p);
        g.lineTo(W, p);
        g.stroke();
      }
    }
    g.globalCompositeOperation = 'lighter';
    const cols = { C: 'rgba(255,60,50,.8)', d: 'rgba(60,230,90,.8)', F: 'rgba(70,110,255,.9)' };
    const dot = Math.max(1.1, Math.min(2.4, W / 160));
    for (const key of ['C', 'd', 'F']) {
      g.fillStyle = cols[key];
      const P = sp.pts[key];
      for (let i = 0; i < P.length; i += 2) g.fillRect(W / 2 + (P[i] - sp.cx) * 1000 * k - dot / 2, W / 2 - (P[i + 1] - sp.cy) * 1000 * k - dot / 2, dot, dot);
    }
    g.globalCompositeOperation = 'source-over';
    g.strokeStyle = '#8d95a3';
    g.fillStyle = '#8d95a3';
    g.font = '11px ui-monospace, Menlo, monospace';
    const barUm = halfUm / 2.5;
    g.beginPath();
    g.moveTo(10, W - 12);
    g.lineTo(10 + barUm * k, W - 12);
    g.stroke();
    g.fillText(`${barUm.toFixed(0)} µm`, 10, W - 18);
    const rmsUm = sp.rms * 1000;
    spotCap.textContent = `平均半径 ${rmsUm.toFixed(1)} µm ≈ ${(rmsUm / PIX).toFixed(2)} 个 ${cam().name} 像素（${PIX.toFixed(1)} µm${cells <= 30 ? '，灰格' : ''}）。红/绿/蓝 = 三种颜色的光。`;
  }

  // ---- loop
  let running = false;
  function resize() {
    const w = view.clientWidth;
    const h = view.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(() => {
    resize();
    if (sys) update();
  }).observe(view);
  const v = new THREE.Vector3();
  function tick() {
    if (!running) return;
    controls.update();
    renderer.render(scene, camera);
    if (st.showLabels) {
      const w = view.clientWidth;
      const h = view.clientHeight;
      for (const it of labelItems) {
        if (!it.el) continue;
        v.copy(it.p).project(camera);
        it.el.style.transform = `translate(-50%, -50%) translate(${((v.x + 1) / 2) * w}px, ${((1 - v.y) / 2) * h}px)`;
        it.el.style.display = v.z < 1 ? '' : 'none';
      }
    }
    requestAnimationFrame(tick);
  }

  loadLens(st.no);
  return {
    show(opts) {
      resize();
      if (opts.lensNo && app.presc.has(opts.lensNo) && opts.lensNo !== st.no) loadLens(opts.lensNo);
      else frame();
      update();
      if (!running) {
        running = true;
        tick();
      }
    },
    hide() {
      running = false;
    },
    onCamera() {
      rebuildFixed();
      if (sys) {
        rebuildLens();
        update();
      }
    },
    _state: () => ({ st, sys }),
  };
}
