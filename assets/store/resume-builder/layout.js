// Resume Builder: a tiny typesetter. Turns a list of blocks into a real-text PDF with pdf-lib.
//
// Block types
//   { type:'para', segments:[{ left:[run], right:[run], after }], align, indent, label:[run],
//     before, after, lead, bg:{ color, padX, padY, bleed }, keepWithNext }
//   { type:'rule', thickness, color, before, after }
//   { type:'space', h }
//   { type:'pagebreak' }
//   { type:'skills', items:[{ name, level }], columns, size, color, dot, before, after }
// A run is { text, bold, italic, mono, size, color, link, underline }. Colours are '#rrggbb'.
(function () {
  const { PDFDocument, StandardFonts, rgb, PDFString } = window.PDFLib;

  const PAPER = { a4: [595.28, 841.89], letter: [612, 792] };
  const FAMILIES = {
    sans: [StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.HelveticaOblique, StandardFonts.HelveticaBoldOblique],
    serif: [StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.TimesRomanItalic, StandardFonts.TimesRomanBoldItalic],
    mono: [StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.CourierOblique, StandardFonts.CourierBoldOblique],
  };
  // Characters the standard PDF fonts can't draw, swapped for close equivalents.
  const SUBST = {
    '≤': '<=', '≥': '>=', '→': '->', '←': '<-', '↔': '<->', '⇒': '=>', '≈': '~', '≠': '!=', '∞': 'inf',
    '−': '-', '‐': '-', '‑': '-', '‒': '-', '★': '*', '☆': '*', '✓': 'v', '✔': 'v', '●': '•', '◦': '•', '▪': '•',
    ' ': ' ', ' ': ' ', ' ': ' ', '​': '', ' ': ' ', '\t': ' ',
  };

  function hex(c, fallback) {
    if (Array.isArray(c)) return rgb(c[0], c[1], c[2]);
    const m = /^#?([0-9a-f]{6})$/i.exec(c || '');
    if (!m) return fallback || rgb(0, 0, 0);
    const n = parseInt(m[1], 16);
    return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }

  async function render(blocks, opts = {}) {
    const [pw, ph] = PAPER[opts.paper] || PAPER.a4;
    const m = Object.assign({ top: 54, right: 54, bottom: 54, left: 54 }, opts.margins || {});
    const family = FAMILIES[opts.family] ? opts.family : 'sans';
    const baseSize = opts.size || 10.5;
    const baseColor = opts.color || '#111111';
    const doc = await PDFDocument.create();
    if (opts.title) doc.setTitle(opts.title);
    if (opts.author) doc.setAuthor(opts.author);
    doc.setCreator('Resume Builder');
    doc.setProducer('Resume Builder (pdf-lib)');

    const fontCache = {};
    const fontFor = async (r) => {
      const fam = r.mono ? 'mono' : family;
      const idx = (r.bold ? 1 : 0) + (r.italic ? 2 : 0);
      const key = fam + idx;
      return fontCache[key] || (fontCache[key] = await doc.embedFont(FAMILIES[fam][idx]));
    };
    const charset = new Set((await fontFor({})).getCharacterSet());
    const replaced = new Set();
    const clean = (s) => {
      let out = '';
      for (const ch of String(s ?? '')) {
        if (ch === '\n' || ch === '\r') { out += ' '; continue; }
        if (SUBST[ch] !== undefined) { out += SUBST[ch]; continue; }
        if (charset.has(ch.codePointAt(0))) { out += ch; continue; }
        const plain = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
        if (plain && [...plain].every((c) => charset.has(c.codePointAt(0)))) { out += plain; continue; }
        replaced.add(ch);
        out += '?';
      }
      return out;
    };

    // ---- pages and drawing ops -------------------------------------------
    const pages = [];
    let page, y;
    const newPage = () => { page = { ops: [] }; pages.push(page); y = ph - m.top; };
    newPage();
    const bottom = m.bottom;
    const width = pw - m.left - m.right;
    const ensure = (h) => { if (y - h < bottom && y < ph - m.top - 0.5) newPage(); };

    // Turns runs into words: each word is a list of fragments with no breakable space between them.
    async function words(runs) {
      const out = [];
      let cur = null, pendingSpace = null;
      for (const r of runs || []) {
        const st = Object.assign({ size: baseSize, color: baseColor }, r);
        const font = await fontFor(st);
        const parts = clean(r.text).split(/( +)/);
        for (const p of parts) {
          if (!p) continue;
          if (p[0] === ' ') {
            if (cur) { out.push(cur); cur = null; }
            pendingSpace = font.widthOfTextAtSize(' ', st.size);
            continue;
          }
          if (!cur) { cur = { frags: [], w: 0, space: out.length ? pendingSpace || 0 : 0 }; pendingSpace = null; }
          const w = font.widthOfTextAtSize(p, st.size);
          cur.frags.push({ text: p, st, font, w });
          cur.w += w;
        }
      }
      if (cur) out.push(cur);
      return out;
    }

    // Splits a word wider than the line into pieces that fit.
    function splitWide(word, max) {
      const pieces = [];
      let piece = { frags: [], w: 0, space: word.space };
      for (const f of word.frags) {
        for (const ch of f.text) {
          const w = f.font.widthOfTextAtSize(ch, f.st.size);
          if (piece.w + w > max && piece.w > 0) { pieces.push(piece); piece = { frags: [], w: 0, space: 0 }; }
          const last = piece.frags[piece.frags.length - 1];
          if (last && last.st === f.st) { last.text += ch; last.w += w; } else piece.frags.push({ text: ch, st: f.st, font: f.font, w });
          piece.w += w;
        }
      }
      if (piece.frags.length) pieces.push(piece);
      return pieces;
    }

    function wrap(ws, firstMax, max) {
      const lines = [];
      let line = { words: [], w: 0 };
      const lim = () => (lines.length ? max : firstMax);
      for (const w0 of ws) {
        const list = w0.w > max ? splitWide(w0, max) : [w0];
        for (const w of list) {
          const add = (line.words.length ? w.space : 0) + w.w;
          if (line.words.length && line.w + add > lim() + 0.01) {
            lines.push(line);
            line = { words: [], w: 0 };
            line.words.push(w); line.w = w.w;
          } else { line.words.push(w); line.w += add; }
        }
      }
      if (line.words.length || !lines.length) lines.push(line);
      return lines;
    }

    const maxSize = (ws, fallback) => ws.reduce((a, w) => Math.max(a, ...w.frags.map((f) => f.st.size)), fallback || 0);

    // Draws a laid-out line at (x, baseline). Collects links.
    function emitLine(line, x, base) {
      let cx = x;
      line.words.forEach((w, i) => {
        if (i) cx += w.space;
        for (const f of w.frags) {
          page.ops.push({ t: 'text', text: f.text, x: cx, y: base, font: f.font, size: f.st.size, color: f.st.color });
          if (f.st.underline) page.ops.push({ t: 'line', x1: cx, x2: cx + f.w, y: base - f.st.size * 0.14, th: Math.max(0.4, f.st.size / 22), color: f.st.color });
          if (f.st.link) page.ops.push({ t: 'link', url: f.st.link, rect: [cx, base - f.st.size * 0.25, cx + f.w, base + f.st.size * 0.85] });
          cx += f.w;
        }
      });
    }

    async function para(b) {
      const lead = b.lead || 1.25;
      const indent = b.indent || 0;
      const x0 = m.left + indent;
      const avail = width - indent;
      const label = b.label ? await words(b.label) : null;
      // Lay out all the lines first, so a background or keep-with-next can be measured.
      const laid = [];
      for (const seg of b.segments || []) {
        const lw = await words(seg.left);
        const rw = seg.right && seg.right.length ? await words(seg.right) : [];
        const rLine = rw.length ? wrap(rw, avail, avail)[0] : null;
        const rWidth = rLine ? rLine.w : 0;
        const lines = wrap(lw, rLine ? Math.max(40, avail - rWidth - 12) : avail, avail);
        lines.forEach((ln, i) => {
          const size = Math.max(maxSize(ln.words, 0), i === 0 && rLine ? maxSize(rLine.words, 0) : 0) || baseSize;
          laid.push({ ln, right: i === 0 ? rLine : null, h: size * lead, size, after: i === lines.length - 1 ? seg.after || 0 : 0 });
        });
      }
      if (!laid.length) return;
      const total = laid.reduce((a, l) => a + l.h + l.after, 0);
      const bg = b.bg;
      const padY = bg ? bg.padY ?? 10 : 0;
      y -= b.before || 0;
      const keep = b.keepWithNext ? baseSize * 3.2 : 0;
      const needFirst = bg ? total + padY * 2 : laid[0].h + keep;
      if (y - needFirst < bottom && y < ph - m.top - 0.5) newPage();
      if (bg) {
        const top = bg.bleed ? ph : y;
        if (bg.bleed && y === ph - m.top) y = ph - (bg.padTop ?? m.top * 0.6);
        const h = (bg.bleed ? top - y : 0) + total + padY * 2;
        const padX = bg.padX ?? 10;
        page.ops.push({ t: 'rect', x: bg.bleed ? 0 : m.left - padX, y: top - h, w: bg.bleed ? pw : width + padX * 2, h, color: bg.color });
        y -= padY;
      }
      laid.forEach((l, i) => {
        if (y - l.h < bottom && y < ph - m.top - 0.5) newPage();
        const base = y - l.size * (lead - 0.28) - (l.h - l.size * lead) / 2;
        let x = x0;
        if (b.align === 'center') x = x0 + (avail - l.ln.w) / 2;
        else if (b.align === 'right') x = x0 + avail - l.ln.w;
        if (i === 0 && label) {
          const lab = wrap(label, 200, 200)[0];
          emitLine(lab, x0 - lab.w - 5, base);
        }
        emitLine(l.ln, x, base);
        if (l.right) emitLine(l.right, x0 + avail - l.right.w, base);
        y -= l.h + l.after;
      });
      if (bg) y -= padY;
      y -= b.after || 0;
    }

    async function skills(b) {
      const cols = Math.max(1, b.columns || 2);
      const size = b.size || baseSize;
      const gap = 14;
      const cw = (width - gap * (cols - 1)) / cols;
      const font = await fontFor({});
      const rowH = size * 1.65;
      const dotR = size * 0.22;
      y -= b.before || 0;
      for (let i = 0; i < b.items.length; i += cols) {
        ensure(rowH);
        const base = y - size * 1.15;
        b.items.slice(i, i + cols).forEach((it, j) => {
          const x = m.left + j * (cw + gap);
          const lvl = Math.max(0, Math.min(5, Number(it.level) || 0));
          const dotsW = lvl ? 5 * dotR * 2 + 4 * dotR * 1.2 : 0;
          let name = clean(it.name);
          const room = cw - (dotsW ? dotsW + 8 : 0);
          while (name.length > 1 && font.widthOfTextAtSize(name, size) > room) name = name.slice(0, -2) + '…';
          page.ops.push({ t: 'text', text: name, x, y: base, font, size, color: b.color || baseColor });
          for (let d = 0; d < (lvl ? 5 : 0); d++) {
            const cx = x + cw - dotsW + dotR + d * dotR * 3.2;
            page.ops.push({ t: 'dot', x: cx, y: base + size * 0.32, r: dotR, color: d < lvl ? b.dot || '#2563EB' : '#D6DAE0' });
          }
        });
        y -= rowH;
      }
      y -= b.after || 0;
    }

    for (const b of blocks) {
      if (b.type === 'para') await para(b);
      else if (b.type === 'skills') await skills(b);
      else if (b.type === 'space') { y -= b.h || 0; if (y < bottom) newPage(); }
      else if (b.type === 'pagebreak') { if (y < ph - m.top - 0.5) newPage(); }
      else if (b.type === 'rule') {
        y -= b.before || 0;
        ensure((b.thickness || 0.5) + 2);
        page.ops.push({ t: 'line', x1: m.left, x2: m.left + width, y: y - (b.thickness || 0.5) / 2, th: b.thickness || 0.5, color: b.color || baseColor });
        y -= (b.thickness || 0.5) + (b.after || 0);
      }
    }

    // ---- write the PDF ----------------------------------------------------
    for (const p of pages) {
      const pg = doc.addPage([pw, ph]);
      const annots = [];
      for (const o of p.ops.filter((o) => o.t === 'rect')) pg.drawRectangle({ x: o.x, y: o.y, width: o.w, height: o.h, color: hex(o.color) });
      for (const o of p.ops) {
        if (o.t === 'text') pg.drawText(o.text, { x: o.x, y: o.y, size: o.size, font: o.font, color: hex(o.color) });
        else if (o.t === 'line') pg.drawLine({ start: { x: o.x1, y: o.y }, end: { x: o.x2, y: o.y }, thickness: o.th, color: hex(o.color) });
        else if (o.t === 'dot') pg.drawCircle({ x: o.x, y: o.y, size: o.r, color: hex(o.color) });
        else if (o.t === 'link') {
          // Merge with the previous rectangle when it's the same link on the same line.
          const prev = annots[annots.length - 1];
          if (prev && prev.url === o.url && Math.abs(prev.rect[1] - o.rect[1]) < 1 && o.rect[0] - prev.rect[2] < 8) prev.rect[2] = o.rect[2];
          else annots.push({ url: o.url, rect: o.rect.slice() });
        }
      }
      for (const a of annots) {
        const ref = doc.context.register(doc.context.obj({
          Type: 'Annot', Subtype: 'Link', Rect: a.rect, Border: [0, 0, 0],
          A: { Type: 'Action', S: 'URI', URI: PDFString.of(a.url) },
        }));
        pg.node.addAnnot(ref);
      }
    }
    const bytes = await doc.save();
    return { bytes, pages: pages.length, replaced: [...replaced] };
  }

  window.ResumeLayout = { render, PAPER };
})();
