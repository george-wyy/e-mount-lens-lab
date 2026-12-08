// Small DOM helpers shared by the views.
export function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (v !== false && v !== null && v !== undefined) e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid !== null && kid !== undefined) e.append(kid);
  return e;
}

// Labeled range slider. Returns { root, set(v), get(), setRange(min,max), setLabel(text), enable(bool) }
export function slider({ label, min, max, step = 0.001, value, fmt = (v) => v, onInput }) {
  const out = el('b');
  const input = el('input', { type: 'range', min, max, step, value, 'aria-label': label });
  const root = el('div', { class: 'ctl' }, el('div', { class: 'row' }, el('span', {}, label), out), input);
  const show = () => (out.textContent = fmt(Number(input.value)));
  input.addEventListener('input', () => {
    show();
    onInput?.(Number(input.value));
  });
  show();
  return {
    root,
    input,
    get: () => Number(input.value),
    set(v) {
      input.value = v;
      show();
    },
    setRange(a, b) {
      input.min = a;
      input.max = b;
      show();
    },
    setLabel(t) {
      out.textContent = t;
    },
    enable(on) {
      root.classList.toggle('disabled', !on);
    },
  };
}

export function check(label, checked, onChange) {
  const input = el('input', { type: 'checkbox' });
  input.checked = checked;
  input.addEventListener('change', () => onChange(input.checked));
  return { root: el('label', {}, input, label), input };
}

export function seg(options, value, onChange) {
  const root = el('div', { class: 'seg' });
  const btns = options.map(([v, text]) => {
    const b = el('button', { type: 'button' }, text);
    b.addEventListener('click', () => {
      api.set(v);
      onChange(v);
    });
    root.append(b);
    return [v, b];
  });
  const api = {
    root,
    value,
    set(v) {
      api.value = v;
      for (const [bv, b] of btns) b.classList.toggle('on', bv === v);
    },
  };
  api.set(value);
  return api;
}

export const F_STOPS = [1.2, 1.4, 1.8, 2, 2.5, 2.8, 3.5, 4, 4.5, 5.6, 6.3, 8, 11, 16, 22];
export const fmtDist = (mm) =>
  !Number.isFinite(mm) ? '∞' : mm >= 1000 ? `${(mm / 1000).toFixed(mm >= 10000 ? 1 : 2)} m` : `${mm.toFixed(0)} mm`;
export const fmtM = (m) => (!Number.isFinite(m) || m > 9999 ? '∞' : m >= 10 ? `${m.toFixed(1)} m` : m >= 1 ? `${m.toFixed(2)} m` : `${(m * 100).toFixed(1)} cm`);
export const seriesColor = { GM: '#ff5a3c', G: '#c9ced8', ZA: '#5aa2ff', standard: '#7c8494', converter: '#5d6470' };
