// Offline OCR and PDF export for the Document Scanner.
// OCR: Tesseract (tesseract.js 5, Apache-2.0) with English tessdata_fast, both bundled
// with the runtime at /__webdeck/vendor/tesseract/. Nothing is uploaded.
// PDF: image pages sized at 150 DPI as in LibreScan's PdfExporter, plus an optional
// invisible text layer (one run per recognised word) so the PDF is searchable.
(function () {
  'use strict';
  const BASE = '/__webdeck/vendor/tesseract/';
  let enginePromise = null;
  let progressCb = null;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.onload = resolve;
      s.onerror = () => reject(new Error('Could not load the text-recognition engine'));
      document.head.appendChild(s);
    });
  }

  function engine() {
    return (enginePromise ||= (async () => {
      if (!window.Tesseract) await loadScript(BASE + 'tesseract.min.js');
      return window.Tesseract.createWorker('eng', 1, {
        workerPath: BASE + 'worker.min.js',
        corePath: BASE,
        langPath: BASE.replace(/\/$/, ''),
        gzip: true,
        workerBlobURL: false,
        cacheMethod: 'none',
        logger: (m) => progressCb?.(m),
      });
    })().catch((e) => { enginePromise = null; throw e; }));
  }

  /**
   * Recognises the text on a canvas.
   * Returns { text, words: [{t, x0, y0, x1, y1, c}], w, h, conf } in canvas pixels.
   */
  async function recognize(canvas, onProgress) {
    progressCb = (m) => {
      if (!onProgress) return;
      const label = /recogniz/.test(m.status) ? 'Reading text' : /load|init/.test(m.status) ? 'Starting the text engine' : m.status;
      onProgress(label, m.progress || 0);
    };
    try {
      const worker = await engine();
      const { data } = await worker.recognize(canvas);
      const words = (data.words || [])
        .filter((w) => w.text && w.text.trim() && w.confidence > 20)
        .map((w) => ({ t: w.text.trim(), x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1, c: Math.round(w.confidence) }));
      return { text: (data.text || '').trim(), words, w: canvas.width, h: canvas.height, conf: Math.round(data.confidence || 0) };
    } finally {
      progressCb = null;
    }
  }

  // ------------------------------------------------------------------------ PDF

  const DPI = 150; // LibreScan's assumed capture density
  const SIZES = { a4: [595.28, 841.89], letter: [612, 792], legal: [612, 1008] };

  /** Keeps only characters Helvetica (WinAnsi) can encode. */
  function encodable(font, s, cache) {
    let out = '';
    for (const ch of s) {
      if (!(ch in cache)) { try { font.encodeText(ch); cache[ch] = true; } catch (_) { cache[ch] = false; } }
      if (cache[ch]) out += ch;
    }
    return out;
  }

  /**
   * pages: [{ jpeg: Uint8Array, w, h, ocr? }]. opts: { size: 'image'|'a4'|'letter'|'legal', margin (pt), textLayer, title }.
   * Returns PDF bytes.
   */
  async function buildPdf(pages, opts = {}) {
    const L = window.PDFLib;
    const doc = await L.PDFDocument.create();
    doc.setTitle(opts.title || 'Scan');
    doc.setCreator('AIO Tool Kit · Document Scanner');
    doc.setProducer('AIO Tool Kit');
    const font = opts.textLayer ? await doc.embedFont(L.StandardFonts.Helvetica) : null;
    const cache = {};
    for (const p of pages) {
      const img = await doc.embedJpg(p.jpeg);
      let pw, ph, dw, dh, dx, dy;
      if (!opts.size || opts.size === 'image') {
        pw = dw = (p.w * 72) / DPI; ph = dh = (p.h * 72) / DPI; dx = dy = 0;
      } else {
        [pw, ph] = SIZES[opts.size] || SIZES.a4;
        if (p.w > p.h && pw < ph) [pw, ph] = [ph, pw]; // landscape pages stay landscape
        const m = opts.margin ?? 0;
        const k = Math.min((pw - 2 * m) / p.w, (ph - 2 * m) / p.h);
        dw = p.w * k; dh = p.h * k; dx = (pw - dw) / 2; dy = (ph - dh) / 2;
      }
      const page = doc.addPage([pw, ph]);
      page.drawImage(img, { x: dx, y: dy, width: dw, height: dh });
      if (font && p.ocr && p.ocr.words?.length) {
        const sx = dw / p.ocr.w, sy = dh / p.ocr.h;
        const key = page.node.newFontDictionary(font.name, font.ref);
        const ops = [L.pushGraphicsState(), L.beginText(), L.setTextRenderingMode(L.TextRenderingMode.Invisible)];
        for (const w of p.ocr.words) {
          const t = encodable(font, w.t, cache);
          if (!t) continue;
          const size = Math.max(1, (w.y1 - w.y0) * sy);
          const natural = font.widthOfTextAtSize(t, size);
          const target = (w.x1 - w.x0) * sx;
          ops.push(
            L.setFontAndSize(key, size),
            L.setCharacterSqueeze(natural > 0 ? Math.max(10, Math.min(500, (target / natural) * 100)) : 100),
            L.setTextMatrix(1, 0, 0, 1, dx + w.x0 * sx, dy + dh - w.y1 * sy + size * 0.2),
            L.showText(font.encodeText(t)),
          );
        }
        ops.push(L.endText(), L.popGraphicsState());
        page.pushOperators(...ops);
      }
    }
    return doc.save();
  }

  window.ScanOCR = { recognize, buildPdf, SIZES, ready: () => !!enginePromise };
})();
