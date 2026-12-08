// Text recognition for the Text Scanner: Tesseract (tesseract.js 5, Apache-2.0) running
// offline. English ships with the runtime; other languages are downloaded once
// (tessdata "best_int", ~1–3 MB each) and handed to the engine as bytes.
// Layouts follow Text Fairy's choice: one column, several columns, or scattered text.
// PDF output is the Document Scanner's (image + invisible word layer), plus a text-only PDF.
(function () {
  'use strict';
  const wd = window.webdeck;
  const BASE = '/__webdeck/vendor/tesseract/';
  const DATA = (code) => `https://cdn.jsdelivr.net/npm/@tesseract.js-data/${code}/4.0.0_best_int/${code}.traineddata.gz`;
  const LANGS = {
    eng: 'English', deu: 'German', fra: 'French', spa: 'Spanish', ita: 'Italian', por: 'Portuguese', nld: 'Dutch', swe: 'Swedish', dan: 'Danish', nor: 'Norwegian', fin: 'Finnish',
    pol: 'Polish', ces: 'Czech', slk: 'Slovak', hun: 'Hungarian', ron: 'Romanian', hrv: 'Croatian', slv: 'Slovenian', tur: 'Turkish', ell: 'Greek', rus: 'Russian', ukr: 'Ukrainian',
    bul: 'Bulgarian', srp: 'Serbian', ara: 'Arabic', heb: 'Hebrew', fas: 'Persian', urd: 'Urdu', hin: 'Hindi', ben: 'Bengali', mar: 'Marathi', tam: 'Tamil', tel: 'Telugu',
    kan: 'Kannada', mal: 'Malayalam', guj: 'Gujarati', pan: 'Punjabi', ori: 'Odia', nep: 'Nepali', tha: 'Thai', vie: 'Vietnamese', ind: 'Indonesian', msa: 'Malay', fil: 'Filipino',
    chi_sim: 'Chinese (Simplified)', chi_tra: 'Chinese (Traditional)', jpn: 'Japanese', kor: 'Korean', lat: 'Latin', cat: 'Catalan', eus: 'Basque', glg: 'Galician', isl: 'Icelandic',
    lit: 'Lithuanian', lav: 'Latvian', est: 'Estonian', afr: 'Afrikaans', swa: 'Swahili',
  };
  const RTL = new Set(['ara', 'heb', 'fas', 'urd']);
  const LAYOUTS = { single: { psm: '4', label: 'One column' }, multi: { psm: '3', label: 'Several columns' }, sparse: { psm: '11', label: 'Scattered text (signs, labels)' }, line: { psm: '7', label: 'A single line' } };

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the text-recognition engine'));
      document.head.appendChild(s);
    });
  }

  // ---- language files
  async function installed() { return wd.kv.get('ocrLangs', { eng: { bundled: true } }); }
  async function install(code, onProgress) {
    if (!LANGS[code]) throw new Error('Unknown language');
    const list = await installed();
    if (list[code]) return;
    const d = await wd.net.download(DATA(code), { name: `${code}.traineddata.gz`, subdir: 'Languages', onProgress: (p) => onProgress && onProgress(p.total ? p.received / p.total : 0) });
    list[code] = { path: d.path, size: d.size || 0 };
    await wd.kv.set('ocrLangs', list);
  }
  async function uninstall(code) {
    const list = await installed();
    if (!list[code] || list[code].bundled) return;
    await wd.files.remove(list[code].path).catch(() => {});
    delete list[code];
    await wd.kv.set('ocrLangs', list);
  }

  // ---- engine (one worker, re-created when the language set changes)
  let current = null; // {key, worker}
  let progressCb = null;
  async function engine(langs) {
    const key = langs.join('+');
    if (current && current.key === key) return current.worker;
    if (current) { try { await current.worker.terminate(); } catch {} current = null; }
    if (!window.Tesseract) await loadScript(BASE + 'tesseract.min.js');
    const list = await installed();
    const spec = [];
    for (const code of langs) {
      if (code === 'eng') { spec.push('eng'); continue; }
      const it = list[code];
      if (!it) throw new Error(`${LANGS[code] || code} is not installed yet.`);
      const buf = new Uint8Array(await (await fetch((await wd.files.url(it.path)).url)).arrayBuffer());
      spec.push({ code, data: buf });
    }
    const worker = await window.Tesseract.createWorker(spec, 1, {
      workerPath: BASE + 'worker.min.js', corePath: BASE, langPath: BASE.replace(/\/$/, ''), gzip: true, workerBlobURL: false, cacheMethod: 'none',
      logger: (m) => progressCb && progressCb(m),
      errorHandler: () => {}, // failures still reject the awaited call; without this the engine also throws them uncaught
    });
    current = { key, worker };
    return worker;
  }

  /**
   * Recognises a canvas. opts: {langs:['eng'], layout:'single'|'multi'|'sparse'|'line'}.
   * Returns {text, words:[{t,x0,y0,x1,y1,c}], lines, w, h, conf}.
   */
  async function recognize(canvas, opts = {}, onProgress) {
    const langs = opts.langs && opts.langs.length ? opts.langs : ['eng'];
    progressCb = (m) => {
      if (!onProgress) return;
      const label = /recogniz/.test(m.status) ? 'Reading text' : /language|traineddata/.test(m.status) ? 'Loading language data' : /load|init/.test(m.status) ? 'Starting the text engine' : m.status;
      onProgress(label, m.progress || 0);
    };
    try {
      const worker = await engine(langs);
      await worker.setParameters({ tessedit_pageseg_mode: (LAYOUTS[opts.layout] || LAYOUTS.single).psm, preserve_interword_spaces: '1' });
      const { data } = await worker.recognize(canvas);
      const words = (data.words || []).filter((w) => w.text && w.text.trim()).map((w) => ({ t: w.text.trim(), x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1, c: Math.round(w.confidence) }));
      // Paragraphs separated by blank lines, as Tesseract lays them out.
      const text = (data.paragraphs && data.paragraphs.length ? data.paragraphs.map((p) => p.text.trim()).join('\n\n') : data.text || '').replace(/[ \t]+\n/g, '\n').trim();
      return { text, words, w: canvas.width, h: canvas.height, conf: Math.round(data.confidence || 0), rtl: langs.some((l) => RTL.has(l)) };
    } finally {
      progressCb = null;
    }
  }

  // ---- PDF
  const DPI = 150;
  const SIZES = { a4: [595.28, 841.89], letter: [612, 792] };
  function encodable(font, s, cache) {
    let out = '';
    for (const ch of s) {
      if (!(ch in cache)) { try { font.encodeText(ch); cache[ch] = true; } catch (_) { cache[ch] = false; } }
      if (cache[ch]) out += ch;
    }
    return out;
  }
  /** Image pages with an invisible, searchable word layer. pages: [{jpeg:Uint8Array, w, h, ocr}] */
  async function searchablePdf(pages, title) {
    const L = window.PDFLib;
    const doc = await L.PDFDocument.create();
    doc.setTitle(title || 'Scan');
    doc.setCreator('AIO Tool Kit · Text Scanner');
    const font = await doc.embedFont(L.StandardFonts.Helvetica);
    const cache = {};
    for (const p of pages) {
      const img = await doc.embedJpg(p.jpeg);
      const pw = (p.w * 72) / DPI, ph = (p.h * 72) / DPI;
      const page = doc.addPage([pw, ph]);
      page.drawImage(img, { x: 0, y: 0, width: pw, height: ph });
      if (p.ocr && p.ocr.words && p.ocr.words.length) {
        const sx = pw / p.ocr.w, sy = ph / p.ocr.h;
        const key = page.node.newFontDictionary(font.name, font.ref);
        const ops = [L.pushGraphicsState(), L.beginText(), L.setTextRenderingMode(L.TextRenderingMode.Invisible)];
        for (const w of p.ocr.words) {
          const t = encodable(font, w.t, cache);
          if (!t) continue;
          const size = Math.max(1, (w.y1 - w.y0) * sy);
          const natural = font.widthOfTextAtSize(t, size);
          const target = (w.x1 - w.x0) * sx;
          ops.push(L.setFontAndSize(key, size), L.setCharacterSqueeze(natural > 0 ? Math.max(10, Math.min(500, (target / natural) * 100)) : 100), L.setTextMatrix(1, 0, 0, 1, w.x0 * sx, ph - w.y1 * sy + size * 0.2), L.showText(font.encodeText(t)));
        }
        ops.push(L.endText(), L.popGraphicsState());
        page.pushOperators(...ops);
      }
    }
    return doc.save();
  }
  /** Text only, A4, wrapped. Characters outside the built-in font are left out (use TXT for those). */
  async function textPdf(sections, title) {
    const L = window.PDFLib;
    const doc = await L.PDFDocument.create();
    doc.setTitle(title || 'Text');
    doc.setCreator('AIO Tool Kit · Text Scanner');
    const font = await doc.embedFont(L.StandardFonts.TimesRoman);
    const bold = await doc.embedFont(L.StandardFonts.TimesRomanBold);
    const cache = {};
    const [W, H] = SIZES.a4, M = 56, size = 11.5, lh = 15.5;
    let page = doc.addPage([W, H]), y = H - M;
    const line = (t, f = font, s = size) => { if (y < M) { page = doc.addPage([W, H]); y = H - M; } page.drawText(t, { x: M, y, size: s, font: f }); y -= s === size ? lh : s * 1.5; };
    let dropped = 0;
    for (const sec of sections) {
      if (sec.heading) { y -= 6; line(encodable(bold, sec.heading, cache), bold, 14); y -= 4; }
      for (const para of sec.text.split(/\n\s*\n/)) {
        const clean = encodable(font, para.replace(/\s+/g, ' ').trim(), cache);
        dropped += para.replace(/\s/g, '').length - clean.replace(/\s/g, '').length;
        let cur = '';
        for (const w of clean.split(' ')) {
          const t = cur ? cur + ' ' + w : w;
          if (font.widthOfTextAtSize(t, size) > W - 2 * M && cur) { line(cur); cur = w; } else cur = t;
        }
        if (cur) line(cur);
        y -= lh * 0.5;
      }
    }
    return { bytes: await doc.save(), dropped };
  }

  window.TextOCR = { LANGS, LAYOUTS, RTL, installed, install, uninstall, recognize, searchablePdf, textPdf };
})();
