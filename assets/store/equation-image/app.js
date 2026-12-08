(() => {
  const wd = window.webdeck;
  const $ = (id) => document.getElementById(id);
  const esc = wd.ui.escape;

  const EXAMPLES = [
    ['Quadratic formula', 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}'],
    ['Gaussian integral', '\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}'],
    ['Euler identity', 'e^{i\\pi} + 1 = 0'],
    ['Matrix', 'A = \\begin{bmatrix} a & b \\\\ c & d \\end{bmatrix}'],
    ['Series', '\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}'],
    ['Bayes’ theorem', 'P(A \\mid B) = \\frac{P(B \\mid A)\\,P(A)}{P(B)}'],
    ['Derivative', "f'(x) = \\lim_{h \\to 0} \\frac{f(x+h) - f(x)}{h}"],
    ['Piecewise', '|x| = \\begin{cases} x & x \\ge 0 \\\\ -x & x < 0 \\end{cases}'],
    ['Maxwell (Gauss)', '\\nabla \\cdot \\mathbf{E} = \\frac{\\rho}{\\varepsilon_0}'],
    ['Schrödinger', 'i\\hbar \\frac{\\partial}{\\partial t}\\Psi = \\hat{H}\\Psi'],
    ['Chemistry', '\\ce{6CO2 + 6H2O -> C6H12O6 + 6O2}'],
    ['Aligned steps', '\\begin{aligned} (a+b)^2 &= (a+b)(a+b) \\\\ &= a^2 + 2ab + b^2 \\end{aligned}'],
  ];

  const PALETTE = [
    ['Structure', [['a⁄b', '\\frac{a}{b}'], ['√', '\\sqrt{x}'], ['ⁿ√', '\\sqrt[n]{x}'], ['xⁿ', 'x^{n}'], ['xₙ', 'x_{n}'], ['∑', '\\sum_{i=1}^{n}'], ['∏', '\\prod_{i=1}^{n}'], ['∫', '\\int_{a}^{b}'], ['∮', '\\oint'], ['lim', '\\lim_{x \\to 0}'], ['( )', '\\left( x \\right)'], ['matrix', '\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}'], ['cases', '\\begin{cases} a & x>0 \\\\ b & x \\le 0 \\end{cases}'], ['bar', '\\bar{x}'], ['vec', '\\vec{x}'], ['hat', '\\hat{x}']]],
    ['Greek', [['α', '\\alpha'], ['β', '\\beta'], ['γ', '\\gamma'], ['δ', '\\delta'], ['ε', '\\varepsilon'], ['θ', '\\theta'], ['λ', '\\lambda'], ['μ', '\\mu'], ['π', '\\pi'], ['ρ', '\\rho'], ['σ', '\\sigma'], ['φ', '\\phi'], ['ω', '\\omega'], ['Δ', '\\Delta'], ['Σ', '\\Sigma'], ['Ω', '\\Omega']]],
    ['Relations', [['≤', '\\le'], ['≥', '\\ge'], ['≠', '\\neq'], ['≈', '\\approx'], ['≡', '\\equiv'], ['∝', '\\propto'], ['→', '\\to'], ['⇒', '\\Rightarrow'], ['⇔', '\\iff'], ['∈', '\\in'], ['⊂', '\\subset'], ['∪', '\\cup'], ['∩', '\\cap'], ['∞', '\\infty'], ['±', '\\pm'], ['×', '\\times'], ['·', '\\cdot'], ['∂', '\\partial'], ['∇', '\\nabla'], ['∀', '\\forall'], ['∃', '\\exists']]],
  ];

  // ------------------------------------------------------------------ ui
  $('examples').innerHTML += EXAMPLES.map(([label], i) => `<option value="${i}">${esc(label)}</option>`).join('');
  $('examples').onchange = (e) => {
    if (e.target.value === '') return;
    $('src').value = EXAMPLES[+e.target.value][1];
    e.target.value = '';
    update();
  };
  $('palette').innerHTML = PALETTE.map(([group, items]) => `<div class="pal-group"><b>${esc(group)}</b>${items.map(([label, tex]) => `<button class="sym" data-tex="${esc(tex)}" title="${esc(tex)}">${esc(label)}</button>`).join('')}</div>`).join('');
  $('palette').onclick = (e) => {
    const tex = e.target.closest('[data-tex]')?.dataset.tex;
    if (!tex) return;
    const ta = $('src');
    const [a, b] = [ta.selectionStart, ta.selectionEnd];
    ta.setRangeText(tex, a, b, 'end');
    ta.focus();
    update();
  };

  function opts() {
    const format = $('format').value;
    let bg = $('bg').value === 'white' ? '#FFFFFF' : $('bg').value === 'custom' ? $('bgColor').value : null;
    if (format === 'jpg' && !bg) bg = '#FFFFFF';
    return {
      format,
      size: +$('size').value,
      scale: +$('scale').value,
      pad: +$('pad').value,
      color: $('color').value,
      bg,
      display: $('display').checked,
    };
  }

  const FIELDS = ['format', 'size', 'scale', 'pad', 'color', 'bg', 'bgColor', 'display'];
  function syncControls() {
    const o = opts();
    $('sizeVal').textContent = o.size;
    $('scaleVal').textContent = o.scale;
    $('padVal').textContent = o.pad;
    $('scaleRow').hidden = o.format === 'svg';
    $('bgColor').hidden = $('bg').value !== 'custom';
    $('jpgNote').hidden = !(o.format === 'jpg' && $('bg').value === 'transparent');
    $('save').textContent = `Save ${o.format.toUpperCase()}`;
    try {
      localStorage.setItem('eq-opts', JSON.stringify({ ...Object.fromEntries(FIELDS.map((id) => [id, $(id).type === 'checkbox' ? $(id).checked : $(id).value])), src: $('src').value }));
    } catch (_) {}
  }
  function restore() {
    try {
      const saved = JSON.parse(localStorage.getItem('eq-opts') || 'null');
      if (!saved) return;
      for (const id of FIELDS) if (saved[id] !== undefined) { if ($(id).type === 'checkbox') $(id).checked = saved[id]; else $(id).value = saved[id]; }
      if (saved.src) $('src').value = saved.src;
    } catch (_) {}
  }

  // ------------------------------------------------------------ rendering
  let current = null; // { svg: string (standalone, px size), w, h } at scale 1

  /** Renders the LaTeX to a standalone SVG string sized in CSS pixels. */
  function buildSvg(tex, o) {
    const node = window.MathJax.tex2svg(tex, { display: o.display });
    const svg = node.querySelector('svg');
    const err = svg.querySelector('[data-mjx-error]');
    if (err) throw new Error(err.getAttribute('data-mjx-error'));
    // Measure at the chosen size: MathJax sizes the SVG in ex units.
    const probe = document.createElement('div');
    probe.style.cssText = `position:fixed;left:-10000px;top:0;font-size:${o.size}px;line-height:normal;`;
    probe.appendChild(svg);
    document.body.appendChild(probe);
    const box = svg.getBoundingClientRect();
    probe.remove();
    const [vx, vy, vw, vh] = svg.getAttribute('viewBox').split(/\s+/).map(Number);
    const perPx = vw / Math.max(1, box.width);
    const padV = o.pad * perPx;
    const w = box.width + o.pad * 2, h = box.height + o.pad * 2;
    svg.setAttribute('viewBox', `${vx - padV} ${vy - padV} ${vw + padV * 2} ${vh + padV * 2}`);
    svg.setAttribute('width', String(w));
    svg.setAttribute('height', String(h));
    svg.removeAttribute('style');
    svg.setAttribute('color', o.color);
    svg.style.color = o.color;
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    svg.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    if (o.bg) {
      const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
      rect.setAttribute('x', String(vx - padV)); rect.setAttribute('y', String(vy - padV));
      rect.setAttribute('width', String(vw + padV * 2)); rect.setAttribute('height', String(vh + padV * 2));
      rect.setAttribute('fill', o.bg);
      svg.insertBefore(rect, svg.firstChild);
    }
    const text = new XMLSerializer().serializeToString(svg).replace(/currentColor/g, o.color);
    return { svg: text, w, h };
  }

  let timer = null;
  function update() {
    clearTimeout(timer);
    timer = setTimeout(render, 120);
    syncControls();
  }

  function render() {
    const o = opts();
    const tex = $('src').value.trim();
    $('result').innerHTML = '';
    if (!tex) {
      current = null;
      $('stage').innerHTML = '<div class="wd-muted wd-small">Type an equation above.</div>';
      $('err').hidden = true; $('dims').textContent = '';
      return;
    }
    try {
      current = buildSvg(tex, o);
      $('stage').innerHTML = current.svg;
      $('stage').classList.toggle('checker', !o.bg);
      $('stage').style.background = o.bg || '';
      $('err').hidden = true;
      $('dims').textContent = o.format === 'svg'
        ? `${Math.round(current.w)} × ${Math.round(current.h)} (vector)`
        : `${Math.ceil(current.w * o.scale)} × ${Math.ceil(current.h * o.scale)} px`;
    } catch (e) {
      current = null;
      $('err').hidden = false;
      $('err').textContent = e.message;
    }
    $('save').disabled = $('copy').disabled = !current;
  }

  async function rasterize(o) {
    const img = new Image();
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(current.svg);
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(current.w * o.scale);
    canvas.height = Math.ceil(current.h * o.scale);
    const ctx = canvas.getContext('2d');
    if (o.bg) { ctx.fillStyle = o.bg; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const mime = o.format === 'jpg' ? 'image/jpeg' : 'image/png';
    return new Promise((r) => canvas.toBlob(r, mime, 0.95));
  }

  async function makeBlob(o) {
    if (o.format === 'svg') return new Blob([`<?xml version="1.0" encoding="UTF-8"?>\n${current.svg}`], { type: 'image/svg+xml' });
    return rasterize(o);
  }

  function fileName(o) {
    const words = $('src').value.replace(/\\[a-zA-Z]+/g, ' ').replace(/[^a-zA-Z0-9]+/g, ' ').trim().split(/\s+/).slice(0, 4).join('-');
    return `equation-${words || 'image'}-${Date.now().toString(36).slice(-4)}.${o.format}`;
  }

  $('save').onclick = async () => {
    if (!current) return;
    const o = opts();
    $('save').disabled = true;
    try {
      const blob = await makeBlob(o);
      const saved = await wd.files.save({ name: fileName(o), blob });
      remember($('src').value.trim());
      $('result').innerHTML = `<div class="wd-item"><div class="wd-grow"><div class="wd-ellipsis">✅ ${esc(saved.name)}</div><div class="wd-small wd-muted">${wd.ui.formatBytes(saved.size)}</div></div>
        <button class="wd-btn wd-btn-sm" data-open="${esc(saved.path)}">Open</button><button class="wd-btn wd-btn-sm" data-reveal="${esc(saved.path)}">Show</button></div>`;
    } catch (e) {
      wd.ui.toast(e.message, 'error');
    }
    $('save').disabled = false;
  };

  $('copy').onclick = async () => {
    if (!current) return;
    try {
      const o = { ...opts(), format: 'png' };
      const blob = await rasterize(o);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      remember($('src').value.trim());
      wd.ui.toast('Image copied', 'ok');
    } catch (e) {
      wd.ui.toast('Copying images isn’t available here. Use Save instead.', 'error');
    }
  };

  $('result').onclick = (e) => {
    const b = e.target.closest('button');
    if (b?.dataset.open) wd.files.open(b.dataset.open).catch((err) => wd.ui.toast(err.message, 'error'));
    if (b?.dataset.reveal) wd.files.reveal(b.dataset.reveal).catch((err) => wd.ui.toast(err.message, 'error'));
  };
  $('openFolder').onclick = () => wd.files.openFolder().catch((e) => wd.ui.toast(e.message, 'error'));

  // --------------------------------------------------------------- recent
  function recentList() { try { return JSON.parse(localStorage.getItem('eq-recent') || '[]'); } catch (_) { return []; } }
  function remember(tex) {
    const list = [tex, ...recentList().filter((t) => t !== tex)].slice(0, 8);
    try { localStorage.setItem('eq-recent', JSON.stringify(list)); } catch (_) {}
    showRecent();
  }
  function showRecent() {
    const list = recentList();
    $('recentBox').hidden = !list.length;
    $('recent').innerHTML = list.map((t, i) => `<button data-recent="${i}" title="${esc(t)}">${esc(t)}</button>`).join('');
  }
  $('recent').onclick = (e) => {
    const i = e.target.closest('[data-recent]')?.dataset.recent;
    if (i == null) return;
    $('src').value = recentList()[+i];
    update();
  };

  $('src').addEventListener('input', update);
  FIELDS.forEach((id) => $(id).addEventListener('input', update));

  restore();
  showRecent();
  window.MathJax.startup.promise.then(() => { syncControls(); render(); }).catch((e) => {
    $('err').hidden = false;
    $('err').textContent = 'Could not start the math renderer: ' + e.message;
  });
})();
