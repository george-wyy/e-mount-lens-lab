import { el, seg, seriesColor } from '../ui.js';
import { setLensImg, setCameraImg } from '../assets.js';
import { LensSystem } from '../optics/system.js';
import { drawSketch, GLASS } from '../optics/profile.js';

const SERIES = [['all', '全部'], ['GM', 'GM 大师'], ['G', 'G'], ['ZA', '蔡司 ZA'], ['standard', '标准']];
const KINDS = [['all', '全部'], ['prime', '定焦'], ['zoom', '变焦']];
const SORTS = {
  focal: ['按焦段', (a, b) => a.focalMin - b.focalMin || a.focalMax - b.focalMax || a.fMaxWide - b.fMaxWide],
  date: ['按发布时间', (a, b) => a.releaseYM.localeCompare(b.releaseYM) || a.no - b.no],
  weight: ['按重量', (a, b) => a.weightG - b.weightG],
  price: ['按首发价', (a, b) => a.launchPriceCNY - b.launchPriceCNY],
  aperture: ['按最大光圈', (a, b) => a.fMaxWide - b.fMaxWide || a.focalMin - b.focalMin],
};

const fName = (l) => (l.fMaxWide === l.fMaxTele ? `F${l.fMaxWide}` : `F${l.fMaxWide}-${l.fMaxTele}`);
const dash = (v, unit = '') => (v === null || v === undefined || v === '' ? '—' : `${v}${unit}`);

export function create(root, app) {
  const state = { series: 'all', kind: 'all', rxOnly: false, sort: 'focal', sel: 47, view: 'grid', what: 'lens', body: null };
  const lenses = app.catalog.filter((l) => l.kind !== 'converter');
  const converters = app.catalog.filter((l) => l.kind === 'converter');

  // UI direction A「取景器」: flat toolbar, hairline grid, full-height detail drawer, readout strip at the bottom.
  root.classList.add('vfx');
  const head = el('div', { class: 'cat-head' });
  const mapBox = el('div', { class: 'map' });
  const detail = el('div', { class: 'detail' });
  const count = el('span', { class: 'count keep' });
  const title = el('h2', { class: 'cat-title keep' }, '镜头库');
  const strip = el('div', { class: 'vf-strip' });
  const main = el('div', { class: 'cat-main' }, mapBox, el('div', { class: 'foot' }));
  const sheetBg = el('div', { class: 'sheet-bg' });
  const sheetX = el('button', { class: 'sheet-x', type: 'button', 'aria-label': '关闭详情' }, '关闭');
  const closeSheet = () => root.classList.remove('sheet');
  const openSheet = () => root.classList.add('sheet');
  sheetBg.addEventListener('click', closeSheet);
  sheetX.addEventListener('click', closeSheet);
  root.append(head, el('div', { class: 'cat-body' }, main, detail, sheetBg, sheetX), strip);
  const cell = (label, value, cls = '') => el('div', { class: `vf-cell ${cls}` }, el('span', {}, label), el('b', { title: value }, value));
  const photo = (img) => el('div', { class: 'ph' }, img);
  // log focal ruler (same scale as the 焦段图) with the selected range marked in amber
  const RULER = [12, 16, 24, 35, 50, 85, 135, 200, 400, 800];
  const ruler = (fMin, fMax) => {
    const P = (f) => ((Math.log(f) - Math.log(10)) / (Math.log(900) - Math.log(10))) * 100;
    const r = el('div', { class: 'vf-ruler' });
    for (const t of RULER) r.append(el('i', { style: `left:${P(t)}%` }, t === 16 ? null : el('em', {}, t)));
    if (fMax > fMin) r.append(el('div', { class: 'band', style: `left:${P(fMin)}%;width:${P(fMax) - P(fMin)}%` }));
    else r.append(el('div', { class: 'mk', style: `left:${P(fMin)}%` }));
    return r;
  };

  const chipGroup = (opts, key) => {
    const box = el('div', { class: 'chips' });
    for (const [v, text] of opts) {
      const b = el('button', { class: 'chip', type: 'button' }, text);
      b.addEventListener('click', () => {
        state[key] = v;
        render();
      });
      b.dataset.v = v;
      b.dataset.key = key;
      box.append(b);
    }
    return box;
  };
  const rx = el('input', { type: 'checkbox' });
  rx.addEventListener('change', () => {
    state.rxOnly = rx.checked;
    render();
  });
  const sortSel = el('select', { class: 'full sort', style: 'width:auto', 'aria-label': '排序' });
  for (const [k, [text]] of Object.entries(SORTS)) sortSel.append(el('option', { value: k }, text));
  sortSel.addEventListener('change', () => {
    state.sort = sortSel.value;
    render();
  });
  const viewSeg = seg([['grid', '图鉴'], ['map', '焦段图']], state.view, (v) => ((state.view = v), render()));
  const whatSeg = seg([['lens', `镜头 ${app.catalog.length}`], ['body', `机身 ${app.cameras.length}`]], state.what, (v) => ((state.what = v), render()));
  whatSeg.root.classList.add('keep');
  const why = el('details', { class: 'why' });
  why.innerHTML = `<summary>为什么只有 23 支镜头能看光路？没有光路的镜头，进拍摄棚能看出什么？</summary>
    <p><b>光路数据不是厂商公布的。</b>索尼只公布"几组几片"和一张示意图，不公布每片镜片的曲率、厚度、玻璃型号。能拿到的真实数据只有一个来源：
    镜头对应的<b>专利文件</b>里的实施例，而且要有人把专利和量产镜头对上号、把数据表录出来。目前公开整理好的索尼 FE 镜头就是这 23 支；
    其余的要么专利还没人对上，要么（2025–2026 年的新镜头）专利还没公开。</p>
    <p><b>没有光路的镜头照样能进拍摄棚，</b>因为一张照片的"大样子"只由四个数决定：焦距、光圈、对焦距离、传感器大小。
    这四个数规格表里都有，所以下面这些都能准确仿真：</p>
    <ul><li>能拍进多宽的画面（视角）、人物在画面里多大</li><li>背景虚化的程度、景深有多深</li><li>能靠多近（最近对焦距离）</li>
    <li>同样亮度下要用多高的 ISO、噪点多少</li><li>挂在机身上有多大多重</li></ul>
    <p><b>需要光路才知道、所以这 39 支看不出的：</b>锐度、暗角、焦外光斑的质感（洋葱圈、猫眼）、色散紫边、呼吸效应。
    这些属于"同样参数下，这支比那支好在哪"，要靠实拍评测，规格表推不出来。</p>`;
  main.prepend(why);
  const sep = (keep) => el('i', { class: `sep${keep ? ' keep' : ''}` });
  head.append(
    title,
    count,
    sep(true),
    whatSeg.root,
    sep(),
    viewSeg.root,
    sep(),
    chipGroup(SERIES, 'series'),
    sep(),
    chipGroup(KINDS, 'kind'),
    sep(),
    el('label', { class: 'checks' }, el('label', {}, rx, '只看有真实光路数据的')),
    sortSel
  );

  root.querySelector('.foot').innerHTML = `
    清单起点是小红书笔记《索尼全画幅镜头全图鉴》（无恙ヾ，66 款，2013.10–2026.09）；规格按索尼日本官网规格页与 Wikipedia E 卡口镜头列表核对，
    与原图不一致处记在每支镜头的"备注"里。首发价照录原图，未另行核实。<br>
    带 <span class="badge rx">光路</span> 的 23 支有专利处方（各面曲率、间距、玻璃），可在"光学台"做真实光线追迹；处方数据整理自
    Bill Claff 的 Optical Bench（photonstophotos.net），来源为各镜头对应的公开专利实施例，与量产镜头可能有细微出入。
    <br>另有 ${converters.length} 件转换器/增距镜未画入焦段图：${converters.map((c) => c.name).join('、')}。`;

  const LOG = (f) => Math.log(f);
  const F0 = 8;
  const F1 = 900;

  function renderBodies() {
    for (const n of head.children) if (!n.classList.contains('keep')) n.style.display = 'none';
    const cams = app.cameras;
    state.body = state.body || app.camera.id;
    title.textContent = '机身';
    count.textContent = `${cams.length} 台`;
    mapBox.innerHTML = '';
    mapBox.className = 'grid';
    const img = (c, cls) => {
      return setCameraImg(el('img', { alt: c.name, loading: 'lazy', class: cls || '' }), c.id);
    };
    for (const c of cams) {
      const card = el(
        'button',
        { class: `card${c.id === state.body ? ' sel' : ''}`, type: 'button' },
        photo(img(c)),
        el('div', { class: 'cname' }, c.name, c.id === app.camera.id ? el('span', { class: 'badge rx', style: 'margin-left:6px' }, '当前') : ''),
        el('div', { class: 'cmeta' }, `${c.format === 'FF' ? '全画幅' : 'APS-C'} · ${Math.round(c.megapixels)}MP`, el('span', { class: 'w' }, `${c.weightG ?? '?'}g`))
      );
      card.addEventListener('click', () => {
        state.body = c.id;
        render();
        openSheet();
      });
      mapBox.append(card);
    }
    const c = cams.find((x) => x.id === state.body) || cams[0];
    const pitch = (c.sensorWmm / c.imageWpx) * 1000;
    const kv = el('div', { class: 'kv' });
    const row = (k, v) => kv.append(el('span', {}, k), el('b', {}, v));
    row('传感器', `${c.format === 'FF' ? '全画幅' : 'APS-C'} ${c.sensorWmm} × ${c.sensorHmm} mm`);
    row('类型', dash(c.sensorType));
    row('有效像素', `${c.megapixels} MP（${c.imageWpx} × ${c.imageHpx}）`);
    row('单个像素边长', `${pitch.toFixed(1)} µm`);
    row('ISO（标准）', `${c.isoMin}–${c.isoMax}`);
    row('ISO 扩展上限', dash(c.isoExtMax));
    row('双原生 ISO', dash(c.dualBaseIso));
    row('机身防抖', c.ibis ? `有${c.ibisStops ? `，${c.ibisStops} 挡` : ''}` : '无');
    row('视频防抖模式', (c.stabilizationModes || []).join(' / ') || '—');
    row('机械快门', c.mechanicalShutter ? '有' : '无（纯电子）');
    row('最高快门', dash(c.shutterMin && `${c.shutterMin} s`));
    row('取景器', c.evf ? '有' : '无');
    row('尺寸', `${dash(c.widthMm)} × ${dash(c.heightMm)} × ${dash(c.depthMm)} mm`);
    row('重量（含电池卡）', dash(c.weightG, ' g'));
    row('发布', dash(c.releaseYM));
    const vids = (c.video || []).map((v) => `${v.mode}${v.crop ? (v.crop > 1.01 ? `（裁切 ${v.crop}×）` : '（不裁切）') : '（裁切未确认）'}`).join('、');
    const use = el('button', { class: 'btn primary', type: 'button', disabled: c.id === app.camera.id }, c.id === app.camera.id ? '已是当前机身' : '设为当前机身');
    use.addEventListener('click', () => {
      app.setCamera(c.id);
      render();
    });
    const go = el('button', { class: 'btn', type: 'button' }, '装上它去拍摄棚');
    go.addEventListener('click', () => {
      app.setCamera(c.id);
      app.go('studio');
    });
    detail.innerHTML = '';
    detail.append(
      ...[
        el('div', { class: 'dh' }, '机身详情', el('span', { class: 'badge G' }, c.line === 'vlog' ? 'Vlog' : c.line === 'cinema' ? 'Cinema Line' : 'α'), el('span', { class: 'badge rx' }, c.format === 'FF' ? '全画幅' : 'APS-C')),
        photo(img(c, 'hero')),
        el('div', { class: 'big' }, el('b', {}, `${Math.round(c.megapixels)}MP`), el('span', {}, c.format === 'FF' ? '全画幅' : 'APS-C')),
        el('h2', { style: 'margin-top:6px' }, c.name),
        el('div', { class: 'sub' }, c.model),
        kv,
        vids ? el('div', { class: 'note' }, `视频模式：${vids}`) : null,
        el('div', { class: 'note' }, el('b', {}, '换机身会改变什么：'), '传感器大小决定同一支镜头的视角和虚化；像素数决定能放大裁切多少；像素越大，同样 ISO 下单个像素越干净；防抖和高帧率模式会额外裁切画面。在拍摄棚里都能直接看到。'),
        c.notes ? el('div', { class: 'src' }, `备注：${c.notes}`) : null,
        c.sourceUrl ? el('div', { class: 'src' }, '来源：', el('a', { href: c.sourceUrl, target: '_blank', rel: 'noreferrer' }, c.sourceUrl)) : null,
        el('div', { class: 'actions' }, use, go),
      ].filter(Boolean)
    );
    strip.replaceChildren(
      cell('机身', `${cams.length} 台`),
      cell('已选', c.name, 'acc'),
      cell('传感器', `${c.format === 'FF' ? '全画幅' : 'APS-C'} ${c.sensorWmm}×${c.sensorHmm}`),
      cell('像素', `${c.megapixels} MP`),
      cell('重量', dash(c.weightG, ' g')),
      cell('当前机身', app.camera.name, 'wide')
    );
  }

  function render() {
    whatSeg.set(state.what);
    if (state.what === 'body') return renderBodies();
    for (const n of head.children) n.style.display = '';
    title.textContent = '镜头库';
    for (const b of head.querySelectorAll('.chip')) b.classList.toggle('on', state[b.dataset.key] === b.dataset.v);
    const match = (l) =>
      (state.series === 'all' || l.series === state.series) && (state.kind === 'all' || l.kind === state.kind) && (!state.rxOnly || l.hasPrescription);
    const list = [...lenses].sort(SORTS[state.sort][1]);
    const shown = list.filter(match);
    count.textContent = `${shown.length} / ${lenses.length} 支`;

    if (state.view === 'grid') {
      mapBox.innerHTML = '';
      mapBox.className = 'grid';
      for (const l of shown) {
        const card = el(
          'button',
          { class: `card${l.no === state.sel ? ' sel' : ''}`, type: 'button' },
          photo(setLensImg(el('img', { alt: l.name, loading: 'lazy' }), l.no)),
          el('div', { class: 'cname' }, l.name.replace(/^FE /, '')),
          el('div', { class: 'cmeta' }, el('span', { class: `badge ${l.series}` }, l.series === 'standard' ? '标准' : l.series), l.hasPrescription ? el('span', { class: 'badge rx' }, '光路') : '', el('span', { class: 'w' }, `${l.weightG}g`))
        );
        card.addEventListener('click', () => {
          state.sel = l.no;
          render();
          openSheet();
        });
        mapBox.append(card);
      }
      renderDetail();
      return;
    }
    mapBox.className = 'map';
    const rowH = 21;
    const W = 900;
    const left = 250;
    const right = 14;
    const top = 26;
    const Hh = top + shown.length * rowH + 8;
    const X = (f) => left + ((LOG(f) - LOG(F0)) / (LOG(F1) - LOG(F0))) * (W - left - right);
    const ticks = [12, 16, 24, 35, 50, 85, 135, 200, 400, 800];
    let svg = `<svg viewBox="0 0 ${W} ${Hh}" role="img" aria-label="焦段分布图">`;
    for (const t of ticks) {
      svg += `<line x1="${X(t)}" x2="${X(t)}" y1="${top - 6}" y2="${Hh}" stroke="#23272f"/><text x="${X(t)}" y="12" text-anchor="middle">${t}</text>`;
    }
    svg += `<text x="${left - 8}" y="12" text-anchor="end">焦距 mm（对数）</text>`;
    shown.forEach((l, i) => {
      const y = top + i * rowH + rowH / 2;
      const col = seriesColor[l.series];
      const x0 = X(l.focalMin);
      const x1 = X(l.focalMax);
      // bar thickness encodes max aperture: faster lens = thicker
      const th = Math.max(3, Math.min(13, 15 - 2.6 * Math.log2(l.fMaxWide) * 1.6));
      const shape =
        l.kind === 'prime'
          ? `<circle cx="${x0}" cy="${y}" r="${th / 2 + 1}" fill="${col}"/>`
          : `<rect x="${x0}" y="${y - th / 2}" width="${Math.max(4, x1 - x0)}" height="${th}" rx="${th / 2}" fill="${col}"/>`;
      svg += `<g class="bar${l.no === state.sel ? ' sel' : ''}" data-no="${l.no}" tabindex="0">
        <rect x="0" y="${y - rowH / 2}" width="${W}" height="${rowH}" fill="${l.no === state.sel ? 'rgba(255,178,58,.12)' : 'transparent'}"/>
        <text x="${left - 8}" y="${y + 4}" text-anchor="end">${l.hasPrescription ? '<tspan fill="#4fd1c5">◉ </tspan>' : ''}${l.name.replace(/&/g, '&amp;')}</text>
        ${shape}
        <text x="${Math.max(x1, x0) + th / 2 + 7}" y="${y + 4}" style="fill:#8d95a3;font-family:var(--mono);font-size:10.5px">${fName(l)} · ${l.weightG}g</text>
      </g>`;
    });
    svg += '</svg>';
    mapBox.innerHTML = svg;
    for (const g of mapBox.querySelectorAll('.bar')) {
      const pick = () => {
        state.sel = Number(g.dataset.no);
        render();
        openSheet();
      };
      g.addEventListener('click', pick);
      g.addEventListener('keydown', (e) => e.key === 'Enter' && pick());
    }
    renderDetail();
  }

  function renderDetail() {
    const l = app.lens(state.sel);
    detail.innerHTML = '';
    if (!l) return;
    const p = app.presc.get(l.no);
    const canvas = el('canvas', { class: 'mini' });
    const kv = el('div', { class: 'kv' });
    const row = (k, v) => kv.append(el('span', {}, k), el('b', {}, v));
    row('焦距', l.focalMin === l.focalMax ? `${l.focalMin} mm` : `${l.focalMin}–${l.focalMax} mm`);
    row('最大光圈', fName(l));
    row('最小光圈', dash(l.fMin && `F${l.fMin}`));
    row('对角视角', dash(l.angleOfViewDeg, '°'));
    row('镜片结构', l.elements ? `${l.groups} 组 ${l.elements} 片` : '—');
    row('光圈叶片', l.blades ? `${l.blades} 片${l.circularAperture ? '（圆形）' : ''}` : '—');
    row('最近对焦', dash(l.minFocusM, ' m'));
    row('最大放大倍率', dash(l.maxMag, '×'));
    row('滤镜口径', l.filterMm ? `${l.filterMm} mm` : '无');
    row('直径 × 长度', `${dash(l.diameterMm)} × ${dash(l.lengthMm)} mm`);
    row('重量', `${l.weightG} g`);
    row('光学防抖 OSS', l.oss ? '有' : '无');
    row('对焦马达', dash(l.afMotor));
    row('发布', l.releaseYM);
    row('首发价（原图）', `¥${l.launchPriceCNY.toLocaleString()}`);

    const toBench = el('button', { class: 'btn', type: 'button', disabled: !p, title: p ? '' : '这支镜头没有公开的光路数据' }, '在光学台打开');
    toBench.addEventListener('click', () => app.go('bench', { lensNo: l.no }));
    const toStudio = el('button', { class: 'btn primary', type: 'button' }, '带进拍摄棚');
    toStudio.addEventListener('click', () => app.go('studio', { lensNo: l.no }));

    const focalTxt = l.focalMin === l.focalMax ? `${l.focalMin}mm` : `${l.focalMin}–${l.focalMax}mm`;
    const parts = [
      el('div', { class: 'dh' }, '镜头详情', el('span', { class: `badge ${l.series}` }, l.series === 'standard' ? '标准' : l.series), p ? el('span', { class: 'badge rx' }, '光路') : null),
      photo(setLensImg(el('img', { class: 'hero', alt: l.name }), l.no)),
      el('div', { class: 'big' }, el('b', {}, focalTxt), el('b', {}, fName(l)), el('span', {}, l.kind === 'zoom' ? '变焦' : '定焦')),
      el('h2', { style: 'margin-top:6px' }, l.name),
      el('div', { class: 'sub' }, [l.model, l.nameZh].filter(Boolean).join(' · ')),
      el('div', { class: 'rlab' }, '焦距'),
      ruler(l.focalMin, l.focalMax),
      p ? canvas : null,
      p
        ? el('div', { class: 'spot-cap' }, `专利实施例剖面（${p.patent}）· `, ...Object.entries(GLASS).slice(0, 4).map(([, g]) => el('span', { style: `color:${g.color};margin-right:8px` }, g.label)))
        : el('div', { class: 'note warn' }, '这支镜头没有公开的光路数据（原因见页面顶部说明）。带进拍摄棚可以看它的视角、虚化程度、景深、最近对焦和曝光，这些只取决于焦距和光圈，规格表里都有。'),
      el('div', { style: 'height:10px' }),
      kv,
      l.specialElements ? el('div', { class: 'note' }, `特殊镜片：${l.specialElements}`) : null,
      !l.verified ? el('div', { class: 'note warn' }, '部分规格未能从可靠来源确认，见备注。') : null,
      l.notes ? el('div', { class: 'src' }, `备注：${l.notes}`) : null,
      el('div', { class: 'src' }, '来源：', el('a', { href: l.sourceUrl, target: '_blank', rel: 'noreferrer' }, l.sourceUrl)),
      el('div', { class: 'actions' }, toBench, toStudio),
    ];
    detail.append(...parts.filter(Boolean));
    strip.replaceChildren(
      cell('镜头', count.textContent),
      cell('已选', l.name.replace(/^FE /, ''), 'acc wide'),
      cell('焦距', focalTxt.replace('mm', ' mm')),
      cell('最大光圈', fName(l)),
      cell('重量', `${l.weightG} g`),
      cell('光路数据', p ? `${l.groups ?? '?'}组${l.elements ?? '?'}片` : '无', p ? '' : 'off')
    );
    if (p) {
      const sys = new LensSystem(p);
      sys.setState({ zoomT: 0, focusT: 0 });
      requestAnimationFrame(() => drawSketch(canvas, sys));
    }
  }

  render();
  return {
    show(opts) {
      if (opts.lensNo) {
        state.sel = opts.lensNo;
        state.what = 'lens';
      }
      render();
    },
    onCamera() {
      if (state.what === 'body') render();
    },
  };
}
