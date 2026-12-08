// Copied from the Document Scanner app (same project) for the Text Scanner, plus an
// adaptive "clean" binarisation for text recognition.
// Page processing for the Document Scanner: edge suggestion, perspective flattening
// and filters. Ported from LibreScan's lib/services/image_processing.dart
// (MIT, github.com/shubhambansal500/librescan). "Magic Color" and "High contrast"
// are this app's own filters.
(function () {
  'use strict';

  function canvas(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w));
    c.height = Math.max(1, Math.round(h));
    return c;
  }
  const ctx2d = (c) => c.getContext('2d', { willReadFrequently: true });

  /** Draws any image source into a canvas no larger than maxSide. */
  function toCanvas(src, maxSide) {
    const w = src.naturalWidth || src.videoWidth || src.width;
    const h = src.naturalHeight || src.videoHeight || src.height;
    const k = maxSide ? Math.min(1, maxSide / Math.max(w, h)) : 1;
    const c = canvas(w * k, h * k);
    const x = ctx2d(c);
    x.imageSmoothingQuality = 'high';
    x.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }

  /** Luminance as package:image computes it (0.299 R + 0.587 G + 0.114 B). */
  function grayOf(data, n) {
    const g = new Float32Array(n);
    for (let i = 0; i < n; i++) g[i] = 0.299 * data[i * 4] + 0.587 * data[i * 4 + 1] + 0.114 * data[i * 4 + 2];
    return g;
  }

  /** Four corners inset 4% from the image bounds: the safe default. */
  function defaultCorners(w, h) {
    const ix = w * 0.04, iy = h * 0.04;
    return [{ x: ix, y: iy }, { x: w - ix, y: iy }, { x: w - ix, y: h - iy }, { x: ix, y: h - iy }];
  }

  function median(v) {
    if (!v.length) return null;
    const s = [...v].sort((a, b) => a - b);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }

  /**
   * Best-effort page boundary (LibreScan's suggestCorners): scans 7 rows and 7 columns
   * in from each side for the first strong brightness step and takes the median per
   * side. Returns corners in src pixels, ordered TL, TR, BR, BL.
   */
  function suggestCorners(src) {
    const W = src.width, H = src.height;
    // Work on a copy of at most 1000 px; scale the result back.
    const k = Math.min(1, 1000 / Math.max(W, H));
    const c = k < 1 ? toCanvas(src, 1000) : src;
    const w = c.width, h = c.height;
    const gray = grayOf(ctx2d(c).getImageData(0, 0, w, h).data, w * h);
    const lum = (x, y) => gray[y * w + x];
    const T = 22, N = 7;

    const fromLeft = (y, maxX) => { for (let x = 2; x < maxX; x++) if (Math.abs(lum(x + 1, y) - lum(x - 1, y)) > T) return x; return null; };
    const fromRight = (y, minX) => { for (let x = w - 3; x > minX; x--) if (Math.abs(lum(x + 1, y) - lum(x - 1, y)) > T) return x; return null; };
    const fromTop = (x, maxY) => { for (let y = 2; y < maxY; y++) if (Math.abs(lum(x, y + 1) - lum(x, y - 1)) > T) return y; return null; };
    const fromBottom = (x, minY) => { for (let y = h - 3; y > minY; y--) if (Math.abs(lum(x, y + 1) - lum(x, y - 1)) > T) return y; return null; };

    const left = [], right = [], top = [], bottom = [];
    // Crossing points per side, kept with their scan position so a tilted edge can be fitted.
    const pl = [], pr = [], pt = [], pb = [];
    const M = 23; // extra scan lines for the line fit (LibreScan's own median uses N = 7)
    for (let i = 1; i <= M; i++) {
      const y = Math.min(h - 1, Math.max(0, Math.round((h * i) / (M + 1))));
      const l = fromLeft(y, Math.round(w * 0.4)); if (l != null) pl.push([y, l]);
      const r = fromRight(y, Math.round(w * 0.6)); if (r != null) pr.push([y, r]);
      const x = Math.min(w - 1, Math.max(0, Math.round((w * i) / (M + 1))));
      const t = fromTop(x, Math.round(h * 0.4)); if (t != null) pt.push([x, t]);
      const b = fromBottom(x, Math.round(h * 0.6)); if (b != null) pb.push([x, b]);
    }
    for (let i = 1; i <= N; i++) {
      const y = Math.min(h - 1, Math.max(0, Math.round((h * i) / (N + 1))));
      const l = fromLeft(y, Math.round(w * 0.4)); if (l != null) left.push(l);
      const r = fromRight(y, Math.round(w * 0.6)); if (r != null) right.push(r);
    }
    for (let i = 1; i <= N; i++) {
      const x = Math.min(w - 1, Math.max(0, Math.round((w * i) / (N + 1))));
      const t = fromTop(x, Math.round(h * 0.4)); if (t != null) top.push(t);
      const b = fromBottom(x, Math.round(h * 0.6)); if (b != null) bottom.push(b);
    }
    const fb = defaultCorners(w, h);
    const L = median(left) ?? fb[0].x, R = median(right) ?? fb[1].x;
    const Tp = median(top) ?? fb[0].y, B = median(bottom) ?? fb[2].y;
    let out = R - L < w * 0.3 || B - Tp < h * 0.3
      ? fb
      : [{ x: L, y: Tp }, { x: R, y: Tp }, { x: R, y: B }, { x: L, y: B }];
    // Our addition: fit a straight line to each side and intersect them, so a page shot
    // at an angle gets real corners. Keeps LibreScan's box when the fit isn't convincing.
    const quad = fitQuad(pl, pr, pt, pb, w, h);
    if (quad && out !== fb) out = quad;
    return out.map((p) => ({ x: p.x / k, y: p.y / k }));
  }

  /** Robust line v = a·u + b through [u, v] points: least squares, drop outliers, refit. */
  function fitLine(pts) {
    const ls = (P) => {
      const n = P.length;
      let su = 0, sv = 0, suu = 0, suv = 0;
      for (const [u, v] of P) { su += u; sv += v; suu += u * u; suv += u * v; }
      const den = n * suu - su * su;
      if (Math.abs(den) < 1e-9) return null;
      const a = (n * suv - su * sv) / den;
      return { a, b: (sv - a * su) / n };
    };
    if (pts.length < 5) return null;
    let f = ls(pts);
    for (let it = 0; it < 3 && f; it++) {
      const res = pts.map(([u, v]) => Math.abs(v - (f.a * u + f.b)));
      const tol = Math.max(3, 2.5 * median(res));
      const keep = pts.filter((_, i) => res[i] <= tol);
      if (keep.length < 5) return null;
      f = ls(keep);
      if (f) f.n = keep.length;
    }
    return f && f.n >= Math.max(5, pts.length * 0.5) ? f : null;
  }

  function fitQuad(pl, pr, pt, pb, w, h) {
    const Lf = fitLine(pl), Rf = fitLine(pr), Tf = fitLine(pt), Bf = fitLine(pb);
    if (!Lf || !Rf || !Tf || !Bf) return null;
    // Side lines: x = a·y + b (left/right), y = a·x + b (top/bottom).
    const cross = (V, H) => {
      const den = 1 - V.a * H.a;
      if (Math.abs(den) < 1e-6) return null;
      const x = (V.a * H.b + V.b) / den;
      return { x, y: H.a * x + H.b };
    };
    const q = [cross(Lf, Tf), cross(Rf, Tf), cross(Rf, Bf), cross(Lf, Bf)];
    if (q.some((p) => !p || p.x < -0.05 * w || p.x > 1.05 * w || p.y < -0.05 * h || p.y > 1.05 * h)) return null;
    // Must be convex (clockwise on screen) and reasonably large.
    let area = 0;
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
      if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) <= 0) return null;
      area += a.x * b.y - b.x * a.y;
    }
    if (Math.abs(area) / 2 < w * h * 0.09) return null;
    // The crossings sit on the edge itself; pull each corner 1% towards the centre so
    // no sliver of the background is left along the page border.
    const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
    return q.map((p) => {
      const x = p.x + (cx - p.x) * 0.01, y = p.y + (cy - p.y) * 0.01;
      return { x: Math.max(0, Math.min(w, x)), y: Math.max(0, Math.min(h, y)) };
    });
  }

  // ---------------------------------------------------------------- perspective

  /** Gaussian elimination with partial pivoting (small dense system). */
  function solve(a, b) {
    const n = b.length;
    const m = a.map((row, i) => [...row, b[i]]);
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
      [m[col], m[piv]] = [m[piv], m[col]];
      const pv = m[col][col];
      if (Math.abs(pv) < 1e-12) continue;
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = m[r][col] / pv;
        if (f === 0) continue;
        for (let k = col; k <= n; k++) m[r][k] -= f * m[col][k];
      }
    }
    return m.map((row, i) => (Math.abs(row[i]) < 1e-12 ? 0 : row[n] / row[i]));
  }

  /** Coefficients mapping the output rectangle back onto the source quad. */
  function destToSource(q, w, h) {
    const dst = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
    const A = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const b = new Array(8).fill(0);
    for (let i = 0; i < 4; i++) {
      const xd = dst[i].x, yd = dst[i].y, xs = q[i].x, ys = q[i].y;
      A[i * 2] = [xd, yd, 1, 0, 0, 0, -xd * xs, -yd * xs]; b[i * 2] = xs;
      A[i * 2 + 1] = [0, 0, 0, xd, yd, 1, -xd * ys, -yd * ys]; b[i * 2 + 1] = ys;
    }
    return solve(A, b);
  }

  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

  /**
   * Flattens the quad (TL, TR, BR, BL in src pixels) into an upright rectangle,
   * like OpenCV's getPerspectiveTransform + warpPerspective, with bilinear sampling.
   */
  function warp(src, q, maxSide = 3000) {
    const [tl, tr, br, bl] = q;
    let ow = Math.max(dist(tl, tr), dist(bl, br));
    let oh = Math.max(dist(tl, bl), dist(tr, br));
    const k = Math.min(1, maxSide / Math.max(ow, oh));
    ow = Math.max(1, Math.round(ow * k)); oh = Math.max(1, Math.round(oh * k));
    const [a, b, c, d, e, f, g, hh] = destToSource(q, ow / k, oh / k);
    const sw = src.width, sh = src.height;
    const s = ctx2d(src).getImageData(0, 0, sw, sh).data;
    const out = canvas(ow, oh);
    const oc = ctx2d(out);
    const img = oc.createImageData(ow, oh);
    const o = img.data;
    const mx = sw - 1, my = sh - 1;
    for (let yo = 0; yo < oh; yo++) {
      const yD = yo / k;
      for (let xo = 0; xo < ow; xo++) {
        const xD = xo / k;
        const den = g * xD + hh * yD + 1;
        let xs = (a * xD + b * yD + c) / den;
        let ys = (d * xD + e * yD + f) / den;
        xs = xs < 0 ? 0 : xs > mx ? mx : xs;
        ys = ys < 0 ? 0 : ys > my ? my : ys;
        const x0 = xs | 0, y0 = ys | 0;
        const x1 = x0 < mx ? x0 + 1 : mx, y1 = y0 < my ? y0 + 1 : my;
        const fx = xs - x0, fy = ys - y0;
        const p00 = (y0 * sw + x0) * 4, p10 = (y0 * sw + x1) * 4, p01 = (y1 * sw + x0) * 4, p11 = (y1 * sw + x1) * 4;
        const t = (yo * ow + xo) * 4;
        for (let ch = 0; ch < 3; ch++) {
          const top = s[p00 + ch] * (1 - fx) + s[p10 + ch] * fx;
          const bot = s[p01 + ch] * (1 - fx) + s[p11 + ch] * fx;
          o[t + ch] = top * (1 - fy) + bot * fy + 0.5;
        }
        o[t + 3] = 255;
      }
    }
    oc.putImageData(img, 0, 0);
    return out;
  }

  /** True when the corners are just the full image (no flattening needed). */
  function isFullFrame(q, w, h) {
    const full = [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }];
    return q.every((p, i) => Math.abs(p.x - full[i].x) < 1 && Math.abs(p.y - full[i].y) < 1);
  }

  function rotate(src, deg) {
    deg = ((deg % 360) + 360) % 360;
    if (!deg) return src;
    const swap = deg === 90 || deg === 270;
    const c = canvas(swap ? src.height : src.width, swap ? src.width : src.height);
    const x = ctx2d(c);
    x.translate(c.width / 2, c.height / 2);
    x.rotate((deg * Math.PI) / 180);
    x.drawImage(src, -src.width / 2, -src.height / 2);
    return c;
  }

  // -------------------------------------------------------------------- filters

  const FILTERS = [
    { id: 'original', label: 'Original' },
    { id: 'enhanced', label: 'Enhanced' },
    { id: 'magic', label: 'Magic Color' },
    { id: 'gray', label: 'Grayscale' },
    { id: 'bw', label: 'Black & white' },
    { id: 'contrast', label: 'High contrast' },
  ];

  /** Otsu's threshold over a luminance histogram (LibreScan's _binarize). */
  function otsu(gray) {
    const hist = new Array(256).fill(0);
    for (let i = 0; i < gray.length; i++) hist[Math.min(255, Math.max(0, Math.round(gray[i])))]++;
    const total = gray.length;
    let sumAll = 0;
    for (let i = 0; i < 256; i++) sumAll += i * hist[i];
    let sumB = 0, wB = 0, best = 127, bestVar = -1;
    for (let t = 0; t < 256; t++) {
      wB += hist[t];
      if (!wB) continue;
      const wF = total - wB;
      if (!wF) break;
      sumB += t * hist[t];
      const mB = sumB / wB, mF = (sumAll - sumB) / wF;
      const v = wB * wF * (mB - mF) ** 2;
      if (v > bestVar) { bestVar = v; best = t; }
    }
    return best;
  }

  /** Returns a new canvas with the filter applied (the source is left alone). */
  function filter(src, id) {
    const c = canvas(src.width, src.height);
    const x = ctx2d(c);
    x.drawImage(src, 0, 0);
    if (!id || id === 'original') return c;
    const img = x.getImageData(0, 0, c.width, c.height);
    const d = img.data, n = c.width * c.height;
    const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v);
    if (id === 'gray') {
      for (let i = 0; i < n * 4; i += 4) d[i] = d[i + 1] = d[i + 2] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    } else if (id === 'bw') {
      const gray = grayOf(d, n);
      const t = otsu(gray);
      for (let i = 0; i < n; i++) d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = gray[i] > t ? 255 : 0;
    } else if (id === 'enhanced') {
      // package:image adjustColor(contrast: 1.35, brightness: 1.08): brightness scales,
      // then contrast pulls away from mid-grey. Keeps colour.
      const C = 1.35, Bt = 1.08, off = 0.5 * (1 - C) * 255;
      for (let i = 0; i < n * 4; i += 4) for (let ch = 0; ch < 3; ch++) d[i + ch] = clamp(off + d[i + ch] * Bt * C);
    } else if (id === 'contrast') {
      const f = (259 * (128 + 255)) / (255 * (259 - 128));
      for (let i = 0; i < n * 4; i += 4) for (let ch = 0; ch < 3; ch++) d[i + ch] = clamp(f * (d[i + ch] - 128) + 128);
    } else if (id === 'clean') {
      // Adaptive threshold (local mean over a ~1/40-of-the-page window via an integral image):
      // copes with shadows and uneven light, which a single global threshold doesn't.
      const W = c.width, H = c.height, gray = grayOf(d, n);
      const ii = new Float64Array((W + 1) * (H + 1));
      for (let y = 1; y <= H; y++) { let row = 0; for (let x0 = 1; x0 <= W; x0++) { row += gray[(y - 1) * W + x0 - 1]; ii[y * (W + 1) + x0] = ii[(y - 1) * (W + 1) + x0] + row; } }
      const r = Math.max(8, Math.round(Math.max(W, H) / 40));
      for (let y = 0; y < H; y++) {
        const y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
        for (let x0 = 0; x0 < W; x0++) {
          const xa = Math.max(0, x0 - r), xb = Math.min(W, x0 + r + 1);
          const sum = ii[y1 * (W + 1) + xb] - ii[y0 * (W + 1) + xb] - ii[y1 * (W + 1) + xa] + ii[y0 * (W + 1) + xa];
          const mean = sum / ((y1 - y0) * (xb - xa));
          const v = gray[y * W + x0] < mean * 0.88 ? 0 : 255;
          const i = (y * W + x0) * 4;
          d[i] = d[i + 1] = d[i + 2] = v;
        }
      }
    } else if (id === 'magic') {
      // Lifts the paper towards white and deepens the ink, keeping colour.
      for (let i = 0; i < n * 4; i += 4) {
        const lum = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
        const boost = lum > 130 ? Math.min(255, lum * 1.25) : lum * 0.75;
        const k = boost / Math.max(1, lum);
        d[i] = clamp(d[i] * k); d[i + 1] = clamp(d[i + 1] * k); d[i + 2] = clamp(d[i + 2] * k);
      }
    }
    x.putImageData(img, 0, 0);
    return c;
  }

  window.Scan = { toCanvas, suggestCorners, defaultCorners, warp, rotate, filter, isFullFrame, otsu, FILTERS, _solve: solve, _destToSource: destToSource };
})();
