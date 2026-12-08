(() => {
  const wd = window.webdeck;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);
  const { PDFDocument, StandardFonts, degrees, rgb } = window.PDFLib;
  if (window.pdfjsLib) window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/__webdeck/vendor/pdf.worker.min.js';

  // --------------------------------------------------------------- helpers
  const stem = (n) => n.replace(/\.[^.]+$/, '') || 'document';
  const fmtBytes = (n) => wd.ui.formatBytes(n || 0);
  const bytesOf = async (f) => new Uint8Array(await (await fetch(f.url)).arrayBuffer());

  async function loadPdf(f) {
    try {
      return await PDFDocument.load(await bytesOf(f), { updateMetadata: false });
    } catch (e) {
      if (/encrypt/i.test(e.message)) throw new Error(`“${f.name}” is password-protected. Unlock it first.`);
      throw new Error(`“${f.name}” could not be read as a PDF (${e.message})`);
    }
  }

  /** "1-3, 5, 8-" -> [0,1,2,4,7,...] (0-based, in order, unique) */
  function parseRanges(text, count) {
    const out = [];
    for (const part of String(text || '').split(',').map((s) => s.trim()).filter(Boolean)) {
      const m = /^(\d+)?\s*(-)?\s*(\d+)?$/.exec(part);
      if (!m || (!m[1] && !m[3])) throw new Error(`“${part}” is not a page or range`);
      const a = m[1] ? +m[1] : 1;
      const b = m[2] ? (m[3] ? +m[3] : count) : a;
      if (a < 1 || b > count || a > b) throw new Error(`Pages must be between 1 and ${count} (got “${part}”)`);
      for (let i = a; i <= b; i++) if (!out.includes(i - 1)) out.push(i - 1);
    }
    if (!out.length) throw new Error('Enter at least one page, e.g. 1-3, 5');
    return out;
  }
  const pagesOrAll = (text, count) => (String(text || '').trim() ? parseRanges(text, count) : [...Array(count).keys()]);

  /** Splits "1-3, 4-6" into separate groups for Split. */
  function parseGroups(text, count) {
    return String(text).split(',').map((s) => s.trim()).filter(Boolean).map((g) => parseRanges(g, count));
  }

  async function save(name, bytes, subdir, type = 'application/pdf') {
    return wd.files.save({ name, blob: new Blob([bytes], { type }), subdir });
  }

  async function copyInto(out, src, indices) {
    const pages = await out.copyPages(src, indices);
    pages.forEach((p) => out.addPage(p));
  }

  function hexToRgb(hex) {
    const n = parseInt(String(hex).slice(1), 16) || 0;
    return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
  }

  async function renderPage(pdfjsDoc, index, scale) {
    const page = await pdfjsDoc.getPage(index + 1);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(vp.width);
    canvas.height = Math.ceil(vp.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: vp }).promise;
    return canvas;
  }
  const pdfjsCache = new Map();
  function openWithPdfjs(f) {
    if (!pdfjsCache.has(f.url)) {
      pdfjsCache.set(f.url, bytesOf(f).then((data) => window.pdfjsLib.getDocument({ data }).promise));
      pdfjsCache.get(f.url).catch(() => pdfjsCache.delete(f.url));
    }
    return pdfjsCache.get(f.url);
  }
  const canvasBlob = (canvas, type, q) => new Promise((r) => canvas.toBlob(r, type, q));
  const webpSupported = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 2;
    return String(c.toDataURL('image/webp')).startsWith('data:image/webp');
  })();

  // Helvetica-Bold metrics for watermark sizing, shared by the preview and the output.
  let boldFont = null;
  const getBoldFont = async () => boldFont || (boldFont = await (await PDFDocument.create()).embedFont(StandardFonts.HelveticaBold));

  // ---------------------------------------------------------------- tools
  const RANGE_HINT = 'Examples: 1-3, 5, 8-  (8- means 8 to the end)';
  const tools = [
    {
      id: 'merge', group: 'Organize', name: 'Merge PDFs', input: 'many',
      desc: 'Combine several PDFs into one, in the order listed.',
      async run(c) {
        const out = await PDFDocument.create();
        for (const f of c.files) { const src = await loadPdf(f); await copyInto(out, src, src.getPageIndices()); }
        return [await save(`${stem(c.files[0].name)} (merged).pdf`, await out.save())];
      },
    },
    {
      id: 'split', group: 'Organize', name: 'Split PDF',
      desc: 'Break a PDF into several files: one per page, or by ranges you choose.',
      fields: [
        { id: 'mode', label: 'Split into', type: 'select', options: [['each', 'One file per page'], ['ranges', 'Custom ranges']] },
        { id: 'ranges', label: 'Ranges (each becomes a file)', type: 'text', value: '', placeholder: '1-3, 4-6, 7-', hint: 'Each comma-separated range becomes its own PDF.', show: (v) => v.mode === 'ranges' },
      ],
      async run(c) {
        const src = await loadPdf(c.file);
        const n = src.getPageCount();
        const groups = c.v.mode === 'each' ? src.getPageIndices().map((i) => [i]) : parseGroups(c.v.ranges, n);
        const dir = `${stem(c.file.name)} split`;
        const saved = [];
        for (const g of groups) {
          const out = await PDFDocument.create();
          await copyInto(out, src, g);
          const label = g.length === 1 ? `page ${g[0] + 1}` : `pages ${g[0] + 1}-${g[g.length - 1] + 1}`;
          saved.push(await save(`${stem(c.file.name)} (${label}).pdf`, await out.save(), dir));
        }
        return saved;
      },
    },
    {
      id: 'extract', group: 'Organize', name: 'Extract pages',
      desc: 'Copy selected pages into a new PDF.',
      fields: [{ id: 'pages', label: 'Pages to keep', type: 'text', value: '', placeholder: '1-3, 5', hint: RANGE_HINT }],
      async run(c) {
        const src = await loadPdf(c.file);
        const out = await PDFDocument.create();
        await copyInto(out, src, parseRanges(c.v.pages, src.getPageCount()));
        return [await save(`${stem(c.file.name)} (extracted).pdf`, await out.save())];
      },
    },
    {
      id: 'remove', group: 'Organize', name: 'Remove pages',
      desc: 'Delete selected pages.',
      fields: [{ id: 'pages', label: 'Pages to delete', type: 'text', value: '', placeholder: '2, 4-5', hint: RANGE_HINT }],
      async run(c) {
        const doc = await loadPdf(c.file);
        const drop = parseRanges(c.v.pages, doc.getPageCount());
        if (drop.length >= doc.getPageCount()) throw new Error('That would remove every page.');
        drop.sort((a, b) => b - a).forEach((i) => doc.removePage(i));
        return [await save(`${stem(c.file.name)} (pages removed).pdf`, await doc.save())];
      },
    },
    {
      id: 'organize', group: 'Organize', name: 'Organize pages', custom: 'organize',
      desc: 'See every page, then reorder, rotate or delete them visually.',
    },
    {
      id: 'rotate', group: 'Organize', name: 'Rotate PDF',
      desc: 'Rotate all pages or just some of them.',
      fields: [
        { id: 'angle', label: 'Rotate by', type: 'select', options: [['90', '90° clockwise'], ['270', '90° counter-clockwise'], ['180', '180°']] },
        { id: 'pages', label: 'Pages (empty = all)', type: 'text', value: '', placeholder: 'all', hint: RANGE_HINT },
      ],
      async run(c) {
        const doc = await loadPdf(c.file);
        pagesOrAll(c.v.pages, doc.getPageCount()).forEach((i) => { const p = doc.getPage(i); p.setRotation(degrees((p.getRotation().angle + +c.v.angle) % 360)); });
        return [await save(`${stem(c.file.name)} (rotated).pdf`, await doc.save())];
      },
    },
    {
      id: 'numbers', group: 'Edit', name: 'Add page numbers',
      desc: 'Stamp page numbers on every page.',
      fields: [
        { id: 'pos', label: 'Position', type: 'select', options: [['bc', 'Bottom center'], ['br', 'Bottom right'], ['bl', 'Bottom left'], ['tc', 'Top center'], ['tr', 'Top right']] },
        { id: 'fmt', label: 'Format', type: 'select', options: [['n', '1'], ['page', 'Page 1'], ['of', 'Page 1 of 10'], ['slash', '1 / 10']] },
        { id: 'start', label: 'First number', type: 'number', value: '1', min: 0 },
        { id: 'size', label: 'Font size', type: 'select', options: [['9', 'Small'], ['11', 'Medium'], ['14', 'Large']], value: '11' },
      ],
      async run(c) {
        const doc = await loadPdf(c.file);
        const font = await doc.embedFont(StandardFonts.Helvetica);
        const total = doc.getPageCount();
        const size = +c.v.size;
        doc.getPages().forEach((page, i) => {
          const n = i + (+c.v.start || 0);
          const last = total - 1 + (+c.v.start || 0);
          const text = { n: `${n}`, page: `Page ${n}`, of: `Page ${n} of ${last}`, slash: `${n} / ${last}` }[c.v.fmt];
          const { width, height } = page.getSize();
          const tw = font.widthOfTextAtSize(text, size);
          const x = c.v.pos.endsWith('c') ? (width - tw) / 2 : c.v.pos.endsWith('r') ? width - tw - 36 : 36;
          const y = c.v.pos.startsWith('b') ? 24 : height - 24 - size;
          page.drawText(text, { x, y, size, font, color: rgb(0.2, 0.2, 0.2) });
        });
        return [await save(`${stem(c.file.name)} (numbered).pdf`, await doc.save())];
      },
    },
    {
      id: 'watermark', group: 'Edit', name: 'Add watermark',
      desc: 'Stamp text such as CONFIDENTIAL or DRAFT on your pages. The preview shows the first chosen page.',
      fields: [
        { id: 'text', label: 'Watermark text', type: 'text', value: 'CONFIDENTIAL' },
        { id: 'layout', label: 'Layout', type: 'select', options: [['center', 'Once, in the center'], ['tile', 'Repeated across the page'], ['top', 'Top'], ['bottom', 'Bottom']] },
        { id: 'size', label: 'Text size', type: 'range', min: 0, max: 160, step: 2, value: '0', unit: (v) => (+v ? `${v} pt` : 'Auto') },
        { id: 'rotate', label: 'Rotation', type: 'range', min: -90, max: 90, step: 5, value: '45', unit: (v) => `${v}°` },
        { id: 'opacity', label: 'Opacity', type: 'range', min: 5, max: 100, step: 5, value: '25', unit: (v) => `${v}%` },
        { id: 'color', label: 'Color', type: 'color', value: '#DC2626' },
        { id: 'pages', label: 'Pages (empty = all)', type: 'text', value: '', placeholder: 'all', hint: RANGE_HINT },
      ],
      async preview(c, view) {
        const pdf = await openWithPdfjs(c.file);
        const index = pagesOrAll(c.v.pages, pdf.numPages)[0];
        const base = await cachedPage(c.file, index, 1.2);
        const canvas = cloneCanvas(base);
        const page = await pdf.getPage(index + 1);
        const { width, height } = page.getViewport({ scale: 1 });
        const ctx = canvas.getContext('2d');
        const k = canvas.width / width;
        const font = await getBoldFont();
        const spec = watermarkSpec(c.v);
        ctx.fillStyle = spec.color;
        ctx.globalAlpha = spec.opacity;
        for (const s of watermarkStamps(spec, font, width, height)) {
          ctx.save();
          ctx.translate(s.cx * k, (height - s.cy) * k);
          ctx.rotate((-spec.angle * Math.PI) / 180);
          ctx.font = `bold ${s.size * k}px Helvetica, Arial, sans-serif`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(spec.text, 0, 0);
          ctx.restore();
        }
        view.show(canvas, `Page ${index + 1}`);
      },
      async run(c) {
        const spec = watermarkSpec(c.v);
        if (!spec.text) throw new Error('Enter the watermark text.');
        const doc = await loadPdf(c.file);
        const font = await doc.embedFont(StandardFonts.HelveticaBold);
        const pages = doc.getPages();
        for (const i of pagesOrAll(c.v.pages, pages.length)) {
          const page = pages[i];
          const { width, height } = page.getSize();
          const a = (spec.angle * Math.PI) / 180;
          for (const s of watermarkStamps(spec, font, width, height)) {
            // drawText rotates around the baseline start, so shift it to put the text's center at (cx, cy).
            const tw = font.widthOfTextAtSize(spec.text, s.size), th = s.size * 0.36;
            page.drawText(spec.text, {
              x: s.cx - ((tw / 2) * Math.cos(a) - th * Math.sin(a)),
              y: s.cy - ((tw / 2) * Math.sin(a) + th * Math.cos(a)),
              size: s.size, font, color: hexToRgb(spec.color), opacity: spec.opacity, rotate: degrees(spec.angle),
            });
          }
        }
        return [await save(`${stem(c.file.name)} (watermarked).pdf`, await doc.save())];
      },
    },
    {
      id: 'sign', group: 'Edit', name: 'Sign PDF', custom: 'sign',
      desc: 'Draw your signature, then drag it to the right spot on any page. Add it to as many pages as you need.',
      async run(c) {
        if (!sign.trimmed) throw new Error('Draw your signature first.');
        if (!sign.placements.length) throw new Error('Place your signature on at least one page.');
        const doc = await loadPdf(c.file);
        const png = await doc.embedPng(await (await canvasBlob(sign.trimmed, 'image/png')).arrayBuffer());
        const pages = doc.getPages();
        for (const p of sign.placements) {
          const page = pages[p.page];
          if (!page) continue;
          const { width, height } = page.getSize();
          const w = p.w * width, h = w * (png.height / png.width);
          page.drawImage(png, { x: p.x * width, y: height - p.y * height - h, width: w, height: h });
        }
        return [await save(`${stem(c.file.name)} (signed).pdf`, await doc.save())];
      },
    },
    {
      id: 'addimage', group: 'Edit', name: 'Add image to PDF', custom: 'image',
      desc: 'Put a logo, stamp, photo or any picture onto your PDF. Drag it where you want it, resize it, and add it to one page or every page.',
      fields: [
        { id: 'opacity', label: 'Opacity', type: 'range', min: 10, max: 100, step: 5, value: '100', unit: (v) => `${v}%` },
      ],
      async run(c) {
        if (!stamp.trimmed) throw new Error('Choose an image first.');
        if (!stamp.placements.length) throw new Error('Place the image on at least one page.');
        const doc = await loadPdf(c.file);
        // JPEGs go in as-is (smaller, no quality loss); everything else as PNG to keep transparency.
        const image = stamp.jpegBytes
          ? await doc.embedJpg(stamp.jpegBytes)
          : await doc.embedPng(await (await canvasBlob(stamp.trimmed, 'image/png')).arrayBuffer());
        const pages = doc.getPages();
        const opacity = Math.max(0.1, Math.min(1, (+c.v.opacity || 100) / 100));
        for (const p of stamp.placements) {
          const page = pages[p.page];
          if (!page) continue;
          const { width, height } = page.getSize();
          const w = p.w * width, h = w * (image.height / image.width);
          page.drawImage(image, { x: p.x * width, y: height - p.y * height - h, width: w, height: h, opacity });
        }
        return [await save(`${stem(c.file.name)} (with image).pdf`, await doc.save())];
      },
    },
    {
      id: 'metadata', group: 'Edit', name: 'Edit document info',
      desc: 'Change the title, author, subject and keywords stored inside the PDF.',
      fields: [
        { id: 'title', label: 'Title', type: 'text', value: '' },
        { id: 'author', label: 'Author', type: 'text', value: '' },
        { id: 'subject', label: 'Subject', type: 'text', value: '' },
        { id: 'keywords', label: 'Keywords (comma separated)', type: 'text', value: '' },
      ],
      async run(c) {
        const doc = await loadPdf(c.file);
        doc.setTitle(c.v.title || '');
        doc.setAuthor(c.v.author || '');
        doc.setSubject(c.v.subject || '');
        doc.setKeywords(String(c.v.keywords || '').split(',').map((s) => s.trim()).filter(Boolean));
        doc.setProducer('WebDeck PDF Toolkit');
        doc.setModificationDate(new Date());
        return [await save(`${stem(c.file.name)} (info).pdf`, await doc.save())];
      },
    },
    {
      id: 'protect', group: 'Security', name: 'Password-protect PDF',
      desc: 'Lock a PDF with a password (AES-128 encryption). It can only be opened with the password, in any PDF app.',
      note: 'Keep the password safe: there is no way to recover a forgotten one.',
      fields: [
        { id: 'pw', label: 'Password to open', type: 'password', value: '' },
        { id: 'pw2', label: 'Repeat password', type: 'password', value: '' },
        { id: 'print', label: '', text: 'Allow printing', type: 'check', value: true },
        { id: 'copy', label: '', text: 'Allow copying text and images', type: 'check', value: false },
        { id: 'modify', label: '', text: 'Allow editing and comments', type: 'check', value: false },
        { id: 'owner', label: 'Owner password (optional)', type: 'password', value: '', hint: 'Unlocks everything above. Leave empty to make it impossible to lift the restrictions.' },
        { id: 'strip', label: '', text: 'Remove author, title and other document info', type: 'check', value: false },
      ],
      async run(c) {
        if (!c.v.pw) throw new Error('Enter a password.');
        if (c.v.pw !== c.v.pw2) throw new Error('The two passwords do not match.');
        const doc = await loadPdf(c.file);
        if (c.v.strip) stripInfo(doc);
        const bytes = await window.PdfEncrypt.encrypt(await doc.save(), {
          userPassword: c.v.pw,
          ownerPassword: c.v.owner,
          allow: { print: !!c.v.print, copy: !!c.v.copy, modify: !!c.v.modify, annotate: !!c.v.modify },
        });
        const r = await save(`${stem(c.file.name)} (protected).pdf`, bytes);
        r.detail = `${fmtBytes(bytes.length)} · opens with your password`;
        return [r];
      },
    },
    {
      id: 'img2pdf', group: 'Convert', name: 'Images to PDF', input: 'many', pick: 'image',
      desc: 'Turn JPG, PNG, HEIC, WebP and other images into a single PDF, one image per page.',
      fields: [
        { id: 'size', label: 'Page size', type: 'select', options: [['fit', 'Same as image'], ['a4', 'A4'], ['letter', 'US Letter']] },
        { id: 'margin', label: 'Margin', type: 'select', options: [['0', 'None'], ['24', 'Small'], ['48', 'Large']], value: '0' },
      ],
      async run(c) {
        const out = await PDFDocument.create();
        for (const f of c.files) {
          let img;
          if (/^(jpe?g)$/i.test(f.ext)) img = await out.embedJpg(await bytesOf(f));
          else if (/^png$/i.test(f.ext)) img = await out.embedPng(await bytesOf(f));
          else {
            // Anything else the WebView can display is re-encoded to JPEG first.
            const el = await loadImage(f.url, f.name);
            const cv = document.createElement('canvas');
            cv.width = el.naturalWidth; cv.height = el.naturalHeight;
            const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height); ctx.drawImage(el, 0, 0);
            img = await out.embedJpg(await (await canvasBlob(cv, 'image/jpeg', 0.92)).arrayBuffer());
          }
          const m = +c.v.margin;
          const [pw, ph] = c.v.size === 'a4' ? [595.28, 841.89] : c.v.size === 'letter' ? [612, 792] : [img.width + 2 * m, img.height + 2 * m];
          const landscape = c.v.size !== 'fit' && img.width > img.height;
          const [W, H] = landscape ? [ph, pw] : [pw, ph];
          const s = Math.min((W - 2 * m) / img.width, (H - 2 * m) / img.height);
          const page = out.addPage([W, H]);
          page.drawImage(img, { x: (W - img.width * s) / 2, y: (H - img.height * s) / 2, width: img.width * s, height: img.height * s });
        }
        return [await save(`${stem(c.files[0].name)} (images).pdf`, await out.save())];
      },
    },
    {
      id: 'pdf2img', group: 'Convert', name: 'PDF to images',
      desc: 'Save every page (or chosen pages) as JPG, PNG or WebP.',
      fields: [
        { id: 'fmt', label: 'Format', type: 'select', options: [['jpg', 'JPG'], ['png', 'PNG'], ...(webpSupported ? [['webp', 'WebP']] : [])] },
        { id: 'dpi', label: 'Resolution', type: 'range', min: 36, max: 600, step: 12, value: '144', unit: (v) => `${v} dpi` },
        { id: 'q', label: 'Quality', type: 'range', min: 30, max: 100, step: 5, value: '90', unit: (v) => `${v}%`, show: (v) => v.fmt !== 'png' },
        { id: 'pages', label: 'Pages (empty = all)', type: 'text', value: '', placeholder: 'all', hint: RANGE_HINT },
      ],
      async run(c, progress) {
        const pdf = await openWithPdfjs(c.file);
        const idx = pagesOrAll(c.v.pages, pdf.numPages);
        const dir = `${stem(c.file.name)} pages`;
        const mime = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[c.v.fmt];
        const saved = [];
        for (const [k, i] of idx.entries()) {
          progress((k / idx.length) * 100);
          const canvas = await renderPage(pdf, i, +c.v.dpi / 72);
          const blob = await canvasBlob(canvas, mime, +c.v.q / 100);
          saved.push(await wd.files.save({ name: `page-${String(i + 1).padStart(3, '0')}.${c.v.fmt}`, blob, subdir: dir }));
        }
        return saved;
      },
    },
    {
      id: 'compress', group: 'Convert', name: 'Compress PDF',
      desc: 'Make a PDF smaller. The preview shows the first page at the chosen setting and the expected file size.',
      fields: [
        { id: 'mode', label: 'Method', type: 'select', options: [['images', 'Smallest: re-save pages as images'], ['clean', 'Keep text: lossless clean-up']] },
        { id: 'target', label: 'Target size (optional)', type: 'text', value: '', placeholder: 'e.g. 500 KB or 2 MB', hint: 'Picks the best quality that fits. Very small targets may be impossible.', show: (v) => v.mode === 'images' },
        { id: 'dpi', label: 'Resolution', type: 'range', min: 50, max: 200, step: 10, value: '110', unit: (v) => `${v} dpi`, show: (v) => v.mode === 'images' && !parseSize(v.target) },
        { id: 'q', label: 'Image quality', type: 'range', min: 20, max: 95, step: 5, value: '65', unit: (v) => `${v}%`, show: (v) => v.mode === 'images' && !parseSize(v.target) },
        { id: 'strip', label: '', text: 'Remove author, title and other document info', type: 'check', value: true },
      ],
      async preview(c, view) {
        if (c.v.mode === 'clean') {
          view.show(cloneCanvas(await cachedPage(c.file, 0, 1.2)), 'Text, fonts and images stay exactly as they are.');
          return;
        }
        const pdf = await openWithPdfjs(c.file);
        const target = parseSize(c.v.target);
        let level = { dpi: +c.v.dpi, q: +c.v.q / 100 };
        let estimate = await estimateRaster(pdf, level);
        if (target) {
          const fit = await levelForTarget(pdf, target);
          level = fit.level; estimate = fit.estimate;
        }
        const canvas = await renderPage(pdf, 0, level.dpi / 72);
        const blob = await canvasBlob(canvas, 'image/jpeg', level.q);
        const img = await loadImage(URL.createObjectURL(blob));
        const note = `${level.dpi} dpi · ${Math.round(level.q * 100)}% quality · about ${fmtBytes(estimate)} (now ${fmtBytes(c.file.size)})`
          + (target && estimate > target ? ' · can’t reach the target, this is the smallest setting' : '');
        view.show(img, note);
      },
      async run(c, progress) {
        const src = await loadPdf(c.file);
        if (c.v.strip) stripInfo(src);
        const clean = await src.save({ useObjectStreams: true });
        let bytes = clean, how = 'lossless clean-up';
        if (c.v.mode === 'images') {
          const pdf = await openWithPdfjs(c.file);
          const target = parseSize(c.v.target);
          let level = target ? (await levelForTarget(pdf, target)).level : { dpi: +c.v.dpi, q: +c.v.q / 100 };
          let raster = await rasterize(pdf, level, progress, c.v.strip);
          // The estimate comes from a few sample pages; step down if the real file missed the target.
          for (let tries = 0; target && raster.length > target && tries < 3; tries++) {
            const next = LEVELS[LEVELS.findIndex((l) => l.dpi <= level.dpi && l.q <= level.q) + 1];
            if (!next) break;
            level = next;
            raster = await rasterize(pdf, level, progress, c.v.strip);
          }
          if (raster.length < clean.length) { bytes = raster; how = `${level.dpi} dpi, ${Math.round(level.q * 100)}% quality`; }
          else how = 'lossless clean-up (smaller than the image version)';
        }
        const smaller = bytes.length < c.file.size;
        const r = await save(`${stem(c.file.name)} (compressed).pdf`, bytes);
        r.detail = `${fmtBytes(c.file.size)} → ${fmtBytes(bytes.length)}${smaller ? ` (−${Math.round((1 - bytes.length / c.file.size) * 100)}%)` : ' · this PDF is already well compressed'} · ${how}`;
        return [r];
      },
    },
  ];

  function stripInfo(doc) {
    doc.setTitle(''); doc.setAuthor(''); doc.setSubject(''); doc.setKeywords([]);
    doc.setCreator(''); doc.setProducer('');
  }

  const loadImage = (url, name = 'image') => new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error(`Cannot read ${name}`));
    i.src = url;
  });

  // ------------------------------------------------------------ watermark
  function watermarkSpec(v) {
    return {
      text: String(v.text || '').trim(),
      layout: v.layout,
      size: +v.size || 0,
      angle: +v.rotate || 0,
      opacity: (+v.opacity || 25) / 100,
      color: v.color || '#DC2626',
    };
  }

  /** Where each copy of the watermark goes (centers in PDF points, y up). */
  function watermarkStamps(spec, font, width, height) {
    if (!spec.text) return [];
    const a = (Math.abs(spec.angle) * Math.PI) / 180;
    const unit = font.widthOfTextAtSize(spec.text, 1);
    let size = spec.size;
    if (!size) {
      // Auto: as large as fits the page along the chosen angle.
      const along = Math.min(Math.cos(a) > 0.01 ? width / Math.cos(a) : Infinity, Math.sin(a) > 0.01 ? height / Math.sin(a) : Infinity);
      size = spec.layout === 'tile' ? Math.min(36, width / 6 / Math.max(unit, 0.1)) : Math.min(140, (0.75 * along) / unit);
      if (spec.layout === 'top' || spec.layout === 'bottom') size = Math.min(size, 28);
    }
    size = Math.max(6, size);
    const tw = unit * size;
    const ext = { w: tw * Math.cos(a) + size * Math.sin(a), h: tw * Math.sin(a) + size * Math.cos(a) };
    if (spec.layout === 'top') return [{ cx: width / 2, cy: height - 24 - ext.h / 2, size }];
    if (spec.layout === 'bottom') return [{ cx: width / 2, cy: 24 + ext.h / 2, size }];
    if (spec.layout === 'tile') {
      const out = [];
      const dx = ext.w + size * 2.5, dy = ext.h + size * 2.5;
      for (let row = 0, y = dy / 2; y < height + dy; row++, y += dy) {
        for (let x = (row % 2 ? dx / 2 : 0); x < width + dx; x += dx) out.push({ cx: x, cy: y, size });
      }
      return out;
    }
    return [{ cx: width / 2, cy: height / 2, size }];
  }

  // ------------------------------------------------------------- compress
  /** "500 KB", "2mb", "750" (KB) -> bytes, or 0. */
  function parseSize(text) {
    const m = /^\s*([\d.]+)\s*(kb|k|mb|m)?\s*$/i.exec(String(text || ''));
    if (!m) return 0;
    const n = parseFloat(m[1]);
    return Math.round(n * (/^m/i.test(m[2] || '') ? 1024 * 1024 : 1024));
  }

  // From best to smallest.
  const LEVELS = [
    { dpi: 200, q: 0.85 }, { dpi: 170, q: 0.8 }, { dpi: 150, q: 0.75 }, { dpi: 130, q: 0.7 }, { dpi: 110, q: 0.65 },
    { dpi: 96, q: 0.6 }, { dpi: 85, q: 0.55 }, { dpi: 72, q: 0.5 }, { dpi: 64, q: 0.45 }, { dpi: 56, q: 0.4 }, { dpi: 50, q: 0.32 },
  ];

  const estimates = new Map();
  /** Expected output size: a few sample pages, scaled to the whole document. */
  async function estimateRaster(pdf, level) {
    const key = `${pdf.fingerprints?.[0] || pdf.numPages}:${level.dpi}:${level.q}`;
    if (estimates.has(key)) return estimates.get(key);
    const samples = [...new Set([0, Math.floor(pdf.numPages / 2), pdf.numPages - 1])];
    let total = 0;
    for (const i of samples) {
      const canvas = await renderPage(pdf, i, level.dpi / 72);
      total += (await canvasBlob(canvas, 'image/jpeg', level.q)).size;
    }
    const est = Math.round((total / samples.length) * pdf.numPages + 1500 + pdf.numPages * 250);
    estimates.set(key, est);
    return est;
  }

  async function levelForTarget(pdf, target) {
    let lo = 0, hi = LEVELS.length - 1, best = LEVELS.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (await estimateRaster(pdf, LEVELS[mid]) <= target) { best = mid; hi = mid - 1; } else lo = mid + 1;
    }
    return { level: LEVELS[best], estimate: await estimateRaster(pdf, LEVELS[best]) };
  }

  async function rasterize(pdf, level, progress, strip) {
    const out = await PDFDocument.create();
    if (strip) stripInfo(out); else out.setProducer('WebDeck PDF Toolkit');
    for (let i = 0; i < pdf.numPages; i++) {
      progress((i / pdf.numPages) * 100);
      const page = await pdf.getPage(i + 1);
      const base = page.getViewport({ scale: 1 });
      const canvas = await renderPage(pdf, i, level.dpi / 72);
      const jpg = await out.embedJpg(await (await canvasBlob(canvas, 'image/jpeg', level.q)).arrayBuffer());
      out.addPage([base.width, base.height]).drawImage(jpg, { x: 0, y: 0, width: base.width, height: base.height });
    }
    return out.save({ useObjectStreams: true });
  }

  // --------------------------------------------------------------- preview
  const pageCache = new Map();
  async function cachedPage(file, index, scale) {
    const key = `${file.url}#${index}@${scale}`;
    if (!pageCache.has(key)) pageCache.set(key, openWithPdfjs(file).then((pdf) => renderPage(pdf, index, scale)));
    return pageCache.get(key);
  }
  function cloneCanvas(src) {
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    c.getContext('2d').drawImage(src, 0, 0);
    return c;
  }

  let previewTimer = null, previewToken = 0;
  function schedulePreview() {
    clearTimeout(previewTimer);
    previewTimer = setTimeout(runPreview, 250);
  }
  async function runPreview() {
    const t = state.tool;
    const box = $('preview');
    if (!t?.preview || !box || !state.files[0]) return;
    const token = ++previewToken;
    $('previewInfo').textContent = 'Updating preview…';
    const view = {
      show(el, info) {
        if (token !== previewToken) return;
        el.classList.add('pv-img');
        box.replaceChildren(el);
        $('previewInfo').textContent = info || '';
      },
    };
    try {
      await t.preview({ file: state.files[0], files: state.files, v: state.values }, view);
    } catch (e) {
      if (token === previewToken) $('previewInfo').textContent = e.message;
    }
  }

  // -------------------------------------------------------------- thumbnails
  const thumbCache = new Map();
  function thumbFor(f) {
    if (!thumbCache.has(f.url)) {
      thumbCache.set(f.url, (async () => {
        if (f.ext !== 'pdf') return f.url;
        const pdf = await openWithPdfjs(f);
        const canvas = await renderPage(pdf, 0, 0.25);
        return { url: canvas.toDataURL('image/jpeg', 0.8), pages: pdf.numPages };
      })().catch(() => null));
    }
    return thumbCache.get(f.url);
  }
  async function attachFileThumbs() {
    for (const f of state.files) {
      const r = await thumbFor(f);
      const slot = document.querySelector(`[data-fthumb="${CSS.escape(f.url)}"]`);
      if (!slot || !r) continue;
      slot.innerHTML = `<img src="${esc(typeof r === 'string' ? r : r.url)}" alt="">`;
      const pages = typeof r === 'string' ? null : r.pages;
      const meta = document.querySelector(`[data-fpages="${CSS.escape(f.url)}"]`);
      if (meta && pages) meta.textContent = ` · ${pages} page${pages === 1 ? '' : 's'}`;
    }
  }

  // ------------------------------------------------------------ signature
  function setupSignaturePad(canvas) {
    const ratio = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.max(1, rect.width * ratio);
    canvas.height = Math.max(1, rect.height * ratio);
    const ctx = canvas.getContext('2d');
    ctx.scale(ratio, ratio);
    ctx.lineWidth = 2.6; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = sign.ink;
    let drawing = false;
    const pos = (e) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    canvas.onpointerdown = (e) => { drawing = true; canvas.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...pos(e)); };
    let inked = false;
    canvas.onpointermove = (e) => { if (!drawing) return; ctx.lineTo(...pos(e)); ctx.stroke(); inked = true; };
    canvas.onpointerup = () => {
      drawing = false;
      if (!inked) return;
      inked = false;
      rememberSignature();
      renderSignStage();
    };
  }
  /** Keeps the drawing outside the pad, which is rebuilt on every render. */
  function rememberSignature() {
    sign.raw = $('sigpad').toDataURL();
    sign.trimmed = trimmedSignature();
  }

  /** Crops the pad to the drawn strokes so the signature is placed tightly. */
  function trimmedSignature() {
    const src = $('sigpad');
    const ctx = src.getContext('2d');
    const { width, height } = src;
    const data = ctx.getImageData(0, 0, width, height).data;
    let x0 = width, y0 = height, x1 = 0, y1 = 0;
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] > 0) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    const pad = 6;
    const out = document.createElement('canvas');
    out.width = Math.max(1, x1 - x0 + pad * 2); out.height = Math.max(1, y1 - y0 + pad * 2);
    out.getContext('2d').drawImage(src, x0 - pad, y0 - pad, out.width, out.height, 0, 0, out.width, out.height);
    return out;
  }

  // Placements are fractions of the page: x/y of the top-left corner, w of the page width.
  // raw: the whole pad as drawn; trimmed: a canvas cropped to the strokes.
  const sign = { page: 0, pages: 0, placements: [], ink: '#0b2a6f', file: null, raw: null, trimmed: null, noun: 'signature' };
  // Same model for "Add image": trimmed is the picture itself; jpegBytes keeps a JPEG's original bytes.
  const stamp = { page: 0, pages: 0, placements: [], file: null, trimmed: null, jpegBytes: null, name: '', noun: 'image' };
  const P = () => (state.tool?.custom === 'image' ? stamp : sign);
  /** A centred spot, 40% of the page wide (narrower for tall images). */
  function defaultSpot() {
    const ar = stamp.trimmed ? stamp.trimmed.height / Math.max(1, stamp.trimmed.width) : 1;
    const w = Math.min(0.4, 0.4 / Math.max(1, ar));
    return { page: stamp.page, x: (1 - w) / 2, y: 0.3, w };
  }

  async function loadStampImage(f) {
    const img = new Image();
    img.src = f.url;
    try { await img.decode(); } catch (_) { throw new Error(`“${f.name}” could not be opened as an image.`); }
    const max = 2400;
    const k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(img.naturalWidth * k));
    cv.height = Math.max(1, Math.round(img.naturalHeight * k));
    cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
    const ext = (f.ext || f.name.split('.').pop() || '').toLowerCase();
    stamp.jpegBytes = (ext === 'jpg' || ext === 'jpeg') && k === 1 ? await bytesOf(f) : null;
    stamp.trimmed = cv;
    stamp.name = f.name;
    stamp.size = f.size;
  }

  function imageHtml() {
    return `
      <div class="wd-card wd-stack">
        <div class="wd-row"><b class="wd-grow">1. Choose an image</b>
          <button class="wd-btn wd-btn-sm" data-act="pickimg">${stamp.trimmed ? 'Change image' : 'Choose image'}</button></div>
        ${stamp.trimmed
          ? `<div class="wd-item"><img class="stamp-thumb" src="${stamp.trimmed.toDataURL('image/png')}" alt=""><div class="wd-grow wd-ellipsis">${esc(stamp.name)} <span class="wd-small wd-muted">${stamp.trimmed.width}×${stamp.trimmed.height}</span></div></div>`
          : '<div class="wd-drop drop-mini">PNG, JPG, WebP, GIF or SVG. PNGs keep their transparent background. You can also drop an image here.</div>'}
      </div>
      <div class="wd-card wd-stack">
        <div class="wd-row"><b class="wd-grow">2. Place it</b>
          <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="pgprev" title="Previous page">◀</button>
          <span class="wd-small" id="sigPageLabel"></span>
          <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="pgnext" title="Next page">▶</button>
          <button class="wd-btn wd-btn-sm" data-act="placeall" title="Put the image in the same spot on every page">Same spot on all pages</button>
          <button class="wd-btn wd-btn-sm wd-btn-primary" data-act="place">Add to this page</button></div>
        <div class="wd-small wd-muted">Drag the image to move it, drag its corner to resize. ✕ removes it.</div>
        <div class="sign-stage" id="signStage"><div class="wd-small wd-muted" style="padding:20px">Choose a PDF first.</div></div>
        <div class="wd-small wd-muted" id="sigCount"></div>
      </div>`;
  }

  function signHtml() {
    return `
      <div class="wd-card wd-stack">
        <div class="wd-row"><b class="wd-grow">1. Draw your signature</b>
          <label class="wd-small wd-muted">Ink <input type="color" id="sigInk" value="${sign.ink}"></label>
          <button class="wd-btn wd-btn-sm" data-act="clearsig">Clear</button></div>
        <canvas id="sigpad" class="sigpad"></canvas>
      </div>
      <div class="wd-card wd-stack">
        <div class="wd-row"><b class="wd-grow">2. Place it</b>
          <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="pgprev" title="Previous page">◀</button>
          <span class="wd-small" id="sigPageLabel"></span>
          <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="pgnext" title="Next page">▶</button>
          <button class="wd-btn wd-btn-sm wd-btn-primary" data-act="place">Add to this page</button></div>
        <div class="wd-small wd-muted">Drag a signature to move it, drag its corner to resize. ✕ removes it.</div>
        <div class="sign-stage" id="signStage"><div class="wd-small wd-muted" style="padding:20px">Choose a PDF first.</div></div>
        <div class="wd-small wd-muted" id="sigCount"></div>
      </div>`;
  }

  async function renderSignStage() {
    const stage = $('signStage');
    const file = state.files[0];
    const sign = P();
    if (!stage || !file) return;
    if (sign.file !== file.url) { sign.file = file.url; sign.page = 0; sign.placements = []; }
    const pdf = await openWithPdfjs(file);
    sign.pages = pdf.numPages;
    sign.page = Math.min(sign.page, pdf.numPages - 1);
    if (sign === stamp && stamp.trimmed && !stamp.placements.length) stamp.placements.push(defaultSpot());
    const canvas = await cachedPage(file, sign.page, 1.4);
    if (!$('signStage')) return;
    const trimmed = sign.trimmed;
    const img = trimmed ? (sign.dataUrl && sign.dataUrlOf === trimmed ? sign.dataUrl : (sign.dataUrlOf = trimmed, sign.dataUrl = trimmed.toDataURL())) : null;
    const ar = trimmed ? trimmed.height / Math.max(1, trimmed.width) : 0.35;
    stage.innerHTML = '';
    const pageEl = cloneCanvas(canvas);
    pageEl.className = 'sign-page';
    stage.appendChild(pageEl);
    const pageAspect = canvas.width / canvas.height;
    // Box height in % of the page height for a given width fraction.
    stage.dataset.hfactor = String(ar * pageAspect);
    sign.placements.forEach((p, i) => {
      if (p.page !== sign.page) return;
      const box = document.createElement('div');
      box.className = 'sig-box';
      box.dataset.i = i;
      Object.assign(box.style, { left: `${p.x * 100}%`, top: `${p.y * 100}%`, width: `${p.w * 100}%`, height: `${p.w * ar * pageAspect * 100}%` });
      box.innerHTML = `${img ? `<img src="${img}" alt="">` : ''}<button class="sig-x" data-sigrm="${i}" title="Remove">✕</button><span class="sig-handle" data-sigresize="${i}"></span>`;
      if (sign === stamp && box.firstElementChild) box.firstElementChild.style.opacity = String((+state.values.opacity || 100) / 100);
      stage.appendChild(box);
    });
    $('sigPageLabel').textContent = `Page ${sign.page + 1} of ${sign.pages}`;
    const n = sign.placements.length;
    $('sigCount').textContent = n ? `${n} ${sign.noun}${n === 1 ? '' : 's'} placed on page${new Set(sign.placements.map((p) => p.page)).size > 1 ? 's' : ''} ${[...new Set(sign.placements.map((p) => p.page + 1))].join(', ')}` : `No ${sign.noun}s placed yet.`;
  }

  // Drag to move, drag the corner to resize.
  document.addEventListener('pointerdown', (e) => {
    const stage = $('signStage');
    const box = e.target.closest?.('.sig-box');
    if (!stage || !box || e.target.closest('.sig-x')) return;
    e.preventDefault();
    const p = P().placements[+box.dataset.i];
    const rect = stage.getBoundingClientRect();
    const resizing = !!e.target.dataset.sigresize;
    const start = { x: e.clientX, y: e.clientY, px: p.x, py: p.y, pw: p.w };
    const move = (ev) => {
      const dx = (ev.clientX - start.x) / rect.width, dy = (ev.clientY - start.y) / rect.height;
      if (resizing) {
        p.w = Math.min(1 - p.x, Math.max(0.05, start.pw + dx));
        box.style.width = `${p.w * 100}%`;
        box.style.height = `${p.w * (+stage.dataset.hfactor || 0.35) * 100}%`;
      } else {
        p.x = Math.min(1 - p.w, Math.max(0, start.px + dx));
        p.y = Math.min(0.98, Math.max(0, start.py + dy));
        box.style.left = `${p.x * 100}%`;
        box.style.top = `${p.y * 100}%`;
      }
    };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); renderSignStage(); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  });

  // ------------------------------------------------------------- organize
  let org = null; // { file, pdfjs, pages: [{src, rot, del}] }
  async function loadOrganizer(file) {
    org = { file, pdfjs: await openWithPdfjs(file), pages: [] };
    for (let i = 0; i < org.pdfjs.numPages; i++) org.pages.push({ src: i, rot: 0, del: false, canvas: null });
    render();
    for (const p of org.pages) {
      p.canvas = await renderPage(org.pdfjs, p.src, 0.35);
      const slot = document.querySelector(`[data-thumb="${p.src}"]`);
      if (slot) { slot.replaceChildren(p.canvas); p.canvas.style.transform = `rotate(${p.rot}deg)`; }
    }
  }
  function organizerHtml() {
    if (!org) return '';
    return `<div class="thumbs">${org.pages.map((p, i) => `
      <div class="thumb ${p.del ? 'deleted' : ''}">
        <div data-thumb="${p.src}"></div>
        <div class="wd-small wd-muted">Page ${p.src + 1}</div>
        <div class="bar">
          <button class="wd-btn wd-btn-ghost" data-org="left" data-i="${i}" title="Move earlier">←</button>
          <button class="wd-btn wd-btn-ghost" data-org="rot" data-i="${i}" title="Rotate">⟳</button>
          <button class="wd-btn wd-btn-ghost" data-org="del" data-i="${i}" title="${p.del ? 'Restore' : 'Delete'}">${p.del ? '↺' : '✕'}</button>
          <button class="wd-btn wd-btn-ghost" data-org="right" data-i="${i}" title="Move later">→</button>
        </div>
      </div>`).join('')}</div>`;
  }
  function attachThumbs() {
    if (!org) return;
    for (const p of org.pages) {
      const slot = document.querySelector(`[data-thumb="${p.src}"]`);
      if (slot && p.canvas) { slot.replaceChildren(p.canvas); p.canvas.style.transform = `rotate(${p.rot}deg)`; }
    }
  }
  tools.find((t) => t.id === 'organize').run = async () => {
    const kept = org.pages.filter((p) => !p.del);
    if (!kept.length) throw new Error('All pages are deleted.');
    const src = await loadPdf(org.file);
    const out = await PDFDocument.create();
    const copied = await out.copyPages(src, kept.map((p) => p.src));
    copied.forEach((page, i) => {
      if (kept[i].rot) page.setRotation(degrees((page.getRotation().angle + kept[i].rot) % 360));
      out.addPage(page);
    });
    return [await save(`${stem(org.file.name)} (organized).pdf`, await out.save())];
  };

  // ----------------------------------------------------------------- shell
  const state = { tool: null, files: [], values: {}, busy: false, pct: null, results: [] };
  const groups = [...new Set(tools.map((t) => t.group))];
  $('list').innerHTML = groups.map((g) => `<div class="wd-group">${g}</div>` +
    tools.filter((t) => t.group === g).map((t) => `<button data-tool="${t.id}">${esc(t.name)}</button>`).join('')).join('');
  $('list').onclick = (e) => { const id = e.target.closest('[data-tool]')?.dataset.tool; if (id && !state.busy) select(id); };
  $('folder').onclick = () => wd.files.openFolder().catch((err) => wd.ui.toast(err.message, 'error'));

  function select(id) {
    state.tool = tools.find((t) => t.id === id);
    state.values = Object.fromEntries((state.tool.fields || []).map((f) => [f.id, f.value ?? f.options?.[0]?.[0] ?? '']));
    state.results = [];
    // Files carry over between tools when they fit (PDFs stay for PDF tools).
    if (state.tool.pick === 'image' || state.files.some((f) => f.ext !== 'pdf')) state.files = [];
    if (state.tool.input !== 'many') state.files = state.files.slice(0, 1);
    org = null;
    document.querySelectorAll('[data-tool]').forEach((b) => b.setAttribute('aria-current', String(b.dataset.tool === id)));
    render();
    if (state.tool.custom === 'organize' && state.files[0]) loadOrganizer(state.files[0]).catch((e) => wd.ui.toast(e.message, 'error'));
  }

  function field(f) {
    if (f.show && !f.show(state.values)) return '';
    const v = state.values[f.id];
    let input;
    if (f.type === 'select') {
      input = `<select class="wd-select" data-field="${f.id}">${f.options.map(([val, l]) => `<option value="${esc(val)}" ${String(val) === String(v) ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>`;
    } else if (f.type === 'range') {
      input = `<div class="wd-row"><input type="range" class="wd-grow" data-field="${f.id}" min="${f.min}" max="${f.max}" step="${f.step || 1}" value="${esc(v)}"><span class="wd-small range-out" data-out="${f.id}">${esc(f.unit ? f.unit(v) : v)}</span></div>`;
    } else if (f.type === 'color') {
      input = `<input type="color" class="color-in" data-field="${f.id}" value="${esc(v)}">`;
    } else if (f.type === 'check') {
      input = `<label class="wd-row wd-small check"><input type="checkbox" data-field="${f.id}" ${v ? 'checked' : ''}> ${esc(f.text)}</label>`;
    } else {
      const type = f.type === 'number' ? 'number' : f.type === 'password' ? 'password' : 'text';
      input = `<input class="wd-input" data-field="${f.id}" type="${type}" placeholder="${esc(f.placeholder || '')}" value="${esc(v)}"${type === 'password' ? ' autocomplete="new-password"' : ''}>`;
    }
    return `<div class="wd-field">${f.label ? `<label class="wd-label">${esc(f.label)}</label>` : ''}${input}${f.hint ? `<div class="wd-small wd-muted" style="margin-top:4px">${esc(f.hint)}</div>` : ''}</div>`;
  }

  function accepts(t) { return t.pick === 'image' ? 'images' : t.input === 'many' ? 'PDFs' : 'PDF'; }

  function render() {
    const t = state.tool;
    const many = t.input === 'many';
    const what = accepts(t);
    const ready = state.files.length >= (t.id === 'merge' ? 2 : 1);
    const runLabel = t.id === 'pdf2img' ? 'Export images' : t.id === 'protect' ? 'Protect PDF' : t.id === 'compress' ? 'Compress PDF' : 'Create PDF';
    $('main').innerHTML = `
      <div class="wd-card"><h2>${esc(t.name)}</h2><p class="wd-muted" style="margin-top:4px">${esc(t.desc)}</p>
        ${t.note ? `<div class="wd-notice" style="margin-top:10px">${esc(t.note)}</div>` : ''}</div>
      <div class="wd-card wd-stack file-card" id="filecard">
        <div class="wd-row"><b class="wd-grow">${many ? 'Files (in order)' : 'File'}</b>
          <button class="wd-btn wd-btn-sm" data-act="pick">${many ? 'Add ' + what : state.files.length ? 'Change' : 'Choose ' + what}</button></div>
        ${state.files.map((f, i) => `<div class="wd-item">
            <div class="fthumb" data-fthumb="${esc(f.url)}"></div>
            <div class="wd-grow wd-ellipsis">${esc(f.name)} <span class="wd-small wd-muted">${fmtBytes(f.size)}<span data-fpages="${esc(f.url)}"></span></span></div>
          ${many ? `<button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="up" data-i="${i}" title="Move up">↑</button>` : ''}
          <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="rm" data-i="${i}" title="Remove">✕</button></div>`).join('')
          || `<div class="wd-drop drop-mini">Drop ${what} here, or use the button above.</div>`}
      </div>
      ${t.custom === 'sign' ? signHtml() : ''}
      ${t.custom === 'image' ? imageHtml() : ''}
      ${t.custom === 'organize' && org ? `<div class="wd-card">${organizerHtml()}</div>` : ''}
      ${(t.fields || []).length ? `<div class="wd-card"><div class="wd-fields">${t.fields.map(field).join('')}</div></div>` : ''}
      ${t.preview && state.files[0] ? `<div class="wd-card wd-stack"><b>Preview</b><div class="pv" id="preview"></div><div class="wd-small wd-muted" id="previewInfo"></div></div>` : ''}
      <div class="wd-card wd-stack">
        <div class="wd-row"><button class="wd-btn wd-btn-primary" data-act="run" ${!ready || state.busy ? 'disabled' : ''}>${state.busy ? 'Working…' : runLabel}</button></div>
        ${state.busy ? `<div class="wd-progress ${state.pct == null ? 'wd-indeterminate' : ''}"><div style="width:${state.pct || 0}%"></div></div>` : ''}
        ${state.results.map((r) => r.error ? `<div class="wd-error">${esc(r.error)}</div>` : `<div class="wd-item"><div class="wd-grow"><div class="wd-ellipsis">✅ ${esc(r.name)}</div><div class="wd-small wd-muted">${esc(r.detail || fmtBytes(r.size))}</div></div>
          <button class="wd-btn wd-btn-sm" data-open="${esc(r.path)}">Open</button><button class="wd-btn wd-btn-sm" data-reveal="${esc(r.path)}">Show</button></div>`).join('')}
      </div>`;
    if (t.custom === 'sign') {
      setupSignaturePad($('sigpad'));
      if (sign.raw) {
        const img = new Image();
        img.onload = () => $('sigpad')?.getContext('2d').drawImage(img, 0, 0, $('sigpad').clientWidth, $('sigpad').clientHeight);
        img.src = sign.raw;
      }
      renderSignStage().catch((e) => wd.ui.toast(e.message, 'error'));
      // Changing the ink recolors what's already drawn.
      $('sigInk').oninput = (e) => {
        sign.ink = e.target.value;
        const pad = $('sigpad'), ctx = pad.getContext('2d');
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = 'source-in';
        ctx.fillStyle = sign.ink;
        ctx.fillRect(0, 0, pad.width, pad.height);
        ctx.restore();
        ctx.strokeStyle = sign.ink;
        if (sign.raw) { rememberSignature(); renderSignStage(); }
      };
    }
    if (t.custom === 'image') renderSignStage().catch((e) => wd.ui.toast(e.message, 'error'));
    attachThumbs();
    attachFileThumbs();
    if (t.preview) schedulePreview();
  }

  $('main').addEventListener('input', (e) => {
    const id = e.target.dataset.field;
    if (!id) return;
    const f = state.tool.fields.find((x) => x.id === id);
    state.values[id] = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    const out = document.querySelector(`[data-out="${id}"]`);
    if (out && f?.unit) out.textContent = f.unit(e.target.value);
    // Selects and ticks can show or hide other fields; typing and sliders only refresh the preview.
    if (e.target.tagName === 'SELECT' || e.target.type === 'checkbox') { render(); return; }
    if (state.tool.preview) schedulePreview();
    if (state.tool.custom === 'image' && id === 'opacity') document.querySelectorAll('.sig-box img').forEach((im) => { im.style.opacity = String(+e.target.value / 100); });
  });
  // A finished text entry (e.g. a target size) can also show or hide fields.
  $('main').addEventListener('change', (e) => {
    if (e.target.dataset.field && e.target.type === 'text' && state.tool.fields.some((x) => x.show)) render();
  });

  async function addFiles(picked) {
    const t = state.tool;
    if (t.custom === 'image') {
      const img = picked.find((f) => f.ext !== 'pdf');
      const pdf = picked.find((f) => f.ext === 'pdf');
      if (img) {
        try { await loadStampImage(img); } catch (e) { wd.ui.toast(e.message, 'error'); }
        // First image: drop it in the middle of the page being shown.
        if (state.files[0] && !stamp.placements.some((p) => p.page === stamp.page)) stamp.placements.push(defaultSpot());
      }
      if (pdf) { state.files = [pdf]; state.results = []; }
      if (!img && !pdf) { wd.ui.toast('Drop a PDF or an image.', 'error'); return; }
      render();
      return;
    }
    const ok = picked.filter((f) => (t.pick === 'image' ? f.ext !== 'pdf' : f.ext === 'pdf'));
    if (!ok.length) { wd.ui.toast(`This tool needs ${accepts(t)}.`, 'error'); return; }
    state.files = t.input === 'many' ? [...state.files, ...ok] : [ok[0]];
    state.results = [];
    render();
    if (t.custom === 'organize') await loadOrganizer(state.files[0]);
  }

  $('main').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const act = b.dataset.act;
    if (b.dataset.open) return wd.files.open(b.dataset.open).catch((err) => wd.ui.toast(err.message, 'error'));
    if (b.dataset.reveal) return wd.files.reveal(b.dataset.reveal).catch((err) => wd.ui.toast(err.message, 'error'));
    if (b.dataset.sigrm) { P().placements.splice(+b.dataset.sigrm, 1); return renderSignStage(); }
    if (b.dataset.org && org) {
      const i = +b.dataset.i, p = org.pages;
      if (b.dataset.org === 'rot') p[i].rot = (p[i].rot + 90) % 360;
      if (b.dataset.org === 'del') p[i].del = !p[i].del;
      if (b.dataset.org === 'left' && i > 0) [p[i - 1], p[i]] = [p[i], p[i - 1]];
      if (b.dataset.org === 'right' && i < p.length - 1) [p[i + 1], p[i]] = [p[i], p[i + 1]];
      return render();
    }
    if (act === 'clearsig') { sign.raw = null; sign.trimmed = null; return render(); }
    if (act === 'pgprev' || act === 'pgnext') {
      const S = P();
      S.page = Math.max(0, Math.min(S.pages - 1, S.page + (act === 'pgnext' ? 1 : -1)));
      return renderSignStage();
    }
    if (act === 'place') {
      if (!state.files[0]) return wd.ui.toast('Choose a PDF first.', 'error');
      const S = P();
      if (!S.trimmed) return wd.ui.toast(S === stamp ? 'Choose an image first.' : 'Draw your signature first.', 'error');
      S.placements.push(S === stamp ? defaultSpot() : { page: S.page, x: 0.6, y: 0.82, w: 0.28 });
      return renderSignStage();
    }
    if (act === 'placeall') {
      if (!state.files[0]) return wd.ui.toast('Choose a PDF first.', 'error');
      if (!stamp.trimmed) return wd.ui.toast('Choose an image first.', 'error');
      // Copy this page's images (or a centred one) to every page.
      const here = stamp.placements.filter((p) => p.page === stamp.page);
      const model = here.length ? here : [defaultSpot()];
      stamp.placements = [];
      for (let pg = 0; pg < stamp.pages; pg++) for (const m of model) stamp.placements.push({ ...m, page: pg });
      wd.ui.toast(`Image placed on all ${stamp.pages} page${stamp.pages === 1 ? '' : 's'}`, 'ok');
      return renderSignStage();
    }
    if (act === 'pickimg') {
      try {
        const picked = await wd.files.pick({ type: 'image', multiple: false });
        if (picked.length) await addFiles([{ ...picked[0], ext: picked[0].ext === 'pdf' ? 'png' : picked[0].ext }]);
      } catch (err) { wd.ui.toast(err.message, 'error'); }
      return;
    }
    if (act === 'rm') { state.files.splice(+b.dataset.i, 1); state.results = []; return render(); }
    if (act === 'up') { const i = +b.dataset.i; if (i > 0) [state.files[i - 1], state.files[i]] = [state.files[i], state.files[i - 1]]; return render(); }
    if (act === 'pick') {
      try {
        const t = state.tool;
        const picked = await wd.files.pick(t.pick === 'image' ? { type: 'image', multiple: true } : { extensions: ['pdf'], multiple: t.input === 'many' });
        if (picked.length) await addFiles(picked);
      } catch (err) { wd.ui.toast(err.message, 'error'); }
      return;
    }
    if (act === 'run') {
      state.busy = true; state.pct = null; state.results = []; render();
      try {
        const c = { file: state.files[0], files: state.files, v: state.values };
        const results = await state.tool.run(c, (p) => { state.pct = p; const bar = document.querySelector('.wd-progress'); if (bar) { bar.classList.remove('wd-indeterminate'); bar.firstElementChild.style.width = p + '%'; } });
        state.results = results.length > 4
          ? [{ ...results[0], name: `${results.length} files saved`, detail: results[0].path.split(/[\\/]/).slice(-2, -1)[0] }]
          : results;
        wd.notify(`${state.tool.name} finished`, state.results.map((r) => r.name).join(', ')).catch(() => {});
      } catch (err) {
        state.results = [{ error: err.message }];
      }
      state.busy = false;
      render();
    }
  });

  // Drop files anywhere on the page.
  document.addEventListener('dragover', (e) => { e.preventDefault(); $('filecard')?.classList.add('drag-over'); });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('filecard')?.classList.remove('drag-over'); });
  document.addEventListener('drop', async (e) => {
    e.preventDefault();
    $('filecard')?.classList.remove('drag-over');
    if (state.busy) return;
    const files = [...(e.dataTransfer?.files || [])];
    if (!files.length) return;
    try {
      const uploaded = [];
      for (const f of files) {
        const r = await wd.files.upload(f);
        uploaded.push({ ...r, ext: r.ext || (f.name.split('.').pop() || '').toLowerCase() });
      }
      await addFiles(uploaded);
    } catch (err) {
      wd.ui.toast(err.message, 'error');
    }
  });

  select('merge');
})();
