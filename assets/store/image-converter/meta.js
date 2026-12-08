// Image metadata: read what's inside JPEG / PNG / WebP files, and make a clean copy
// without re-encoding the pixels (EXIF, GPS, XMP, IPTC, comments and text chunks removed).
(function () {
  const td = new TextDecoder('latin1');
  const str = (b, s, n) => td.decode(b.subarray(s, s + n));

  function kind(b) {
    if (b[0] === 0xff && b[1] === 0xd8) return 'jpeg';
    if (b[0] === 0x89 && str(b, 1, 3) === 'PNG') return 'png';
    if (str(b, 0, 4) === 'RIFF' && str(b, 8, 4) === 'WEBP') return 'webp';
    if (str(b, 4, 4) === 'ftyp') return /avif|avis/.test(str(b, 8, 4)) ? 'avif' : /hei|mif1/.test(str(b, 8, 4)) ? 'heic' : 'isobmff';
    if (str(b, 0, 3) === 'GIF') return 'gif';
    if (b[0] === 0x42 && b[1] === 0x4d) return 'bmp';
    if (/^\s*(<\?xml|<svg)/i.test(str(b, 0, 64))) return 'svg';
    return 'unknown';
  }

  // ---- EXIF (TIFF) ----------------------------------------------------------
  const TAGS = {
    0x010f: 'Camera make', 0x0110: 'Camera model', 0x0112: 'Orientation', 0x0131: 'Software', 0x0132: 'Modified',
    0x013b: 'Artist', 0x8298: 'Copyright', 0x010e: 'Description',
    0x9003: 'Taken', 0x829a: 'Exposure', 0x829d: 'F-number', 0x8827: 'ISO', 0x920a: 'Focal length',
    0xa434: 'Lens', 0xa002: 'Pixel width', 0xa003: 'Pixel height', 0x9209: 'Flash', 0xa430: 'Owner', 0xa431: 'Body serial',
  };
  const ORIENT = ['', 'Normal', 'Mirrored', 'Rotated 180°', 'Flipped', 'Mirrored, rotated 90°', 'Rotated 90°', 'Mirrored, rotated 270°', 'Rotated 270°'];

  function parseExif(b, start, len) {
    const v = new DataView(b.buffer, b.byteOffset + start, len);
    const le = v.getUint16(0) === 0x4949;
    const u16 = (o) => v.getUint16(o, le), u32 = (o) => v.getUint32(o, le);
    const out = [];
    let gps = null;
    const val = (type, count, off) => {
      const sz = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 }[type] || 1;
      const at = sz * count > 4 ? u32(off) : off;
      if (at + sz * count > len) return null;
      if (type === 2) return str(new Uint8Array(v.buffer, v.byteOffset + at, count), 0, count).replace(/\0+$/, '').trim();
      const one = (k) => {
        const o = at + k * sz;
        if (type === 3) return u16(o);
        if (type === 4) return u32(o);
        if (type === 9) return v.getInt32(o, le);
        if (type === 5) return u32(o) / (u32(o + 4) || 1);
        if (type === 10) return v.getInt32(o, le) / (v.getInt32(o + 4, le) || 1);
        return v.getUint8(o);
      };
      return count === 1 ? one(0) : Array.from({ length: Math.min(count, 8) }, (_, k) => one(k));
    };
    const ifd = (off, which, seen = new Set()) => {
      if (!off || off + 2 > len || seen.has(off)) return;
      seen.add(off);
      const n = u16(off);
      for (let i = 0; i < n; i++) {
        const e = off + 2 + i * 12;
        if (e + 12 > len) break;
        const tag = u16(e), type = u16(e + 2), count = u32(e + 4);
        if (which === 'gps') { gps = gps || {}; gps[tag] = val(type, count, e + 8); continue; }
        if (tag === 0x8769) { ifd(u32(e + 8), 'exif', seen); continue; }
        if (tag === 0x8825) { ifd(u32(e + 8), 'gps', seen); continue; }
        const name = TAGS[tag];
        if (!name) continue;
        let x = val(type, count, e + 8);
        if (x == null || x === '') continue;
        if (tag === 0x0112) x = ORIENT[x] || x;
        if (tag === 0x829a && typeof x === 'number') x = x < 1 ? `1/${Math.round(1 / x)} s` : `${x} s`;
        if (tag === 0x829d && typeof x === 'number') x = `f/${x.toFixed(1)}`;
        if (tag === 0x920a && typeof x === 'number') x = `${Math.round(x)} mm`;
        out.push([name, String(x)]);
      }
    };
    if (u16(2) === 42) ifd(u32(4), 'ifd0');
    if (gps && gps[2] && gps[4]) {
      const dms = (a) => (Array.isArray(a) ? a[0] + a[1] / 60 + a[2] / 3600 : a);
      const lat = dms(gps[2]) * (gps[1] === 'S' ? -1 : 1), lon = dms(gps[4]) * (gps[3] === 'W' ? -1 : 1);
      if (isFinite(lat) && isFinite(lon)) out.push(['GPS location', `${lat.toFixed(5)}, ${lon.toFixed(5)}`]);
    }
    return { fields: out, gps: !!gps };
  }

  // ---- readers ----------------------------------------------------------------
  function readJpeg(b) {
    const groups = [];
    let i = 2, orientation = 1;
    while (i + 4 <= b.length && b[i] === 0xff) {
      const m = b[i + 1];
      if (m === 0xda || m === 0xd9) break;
      if (m >= 0xd0 && m <= 0xd7) { i += 2; continue; }
      const len = (b[i + 2] << 8) | b[i + 3];
      const s = i + 4;
      if (m === 0xe1 && str(b, s, 6) === 'Exif\0\0') {
        const ex = parseExif(b, s + 6, len - 8);
        const o = ex.fields.find((f) => f[0] === 'Orientation');
        if (o) orientation = ORIENT.indexOf(o[1]) || 1;
        groups.push({ name: 'EXIF', bytes: len, removable: true, fields: ex.fields, gps: ex.gps });
      } else if (m === 0xe1 && str(b, s, 28).startsWith('http://ns.adobe.com/xap/1.0/')) {
        const xml = str(b, s + 29, len - 31);
        const pick = (tag) => (new RegExp(`<?${tag}[^>]*>([^<]{1,200})<`).exec(xml) || new RegExp(`${tag}="([^"]{1,200})"`).exec(xml) || [])[1];
        const fields = [['Creator tool', pick('xmp:CreatorTool')], ['Rating', pick('xmp:Rating')], ['Title', pick('rdf:li')]].filter((f) => f[1]);
        groups.push({ name: 'XMP', bytes: len, removable: true, fields });
      } else if (m === 0xe2 && str(b, s, 11) === 'ICC_PROFILE') {
        const desc = /desc[\s\S]{8,12}([ -~]{4,60})/.exec(str(b, s + 14, Math.min(len, 600)));
        groups.push({ name: 'Colour profile (ICC)', bytes: len, removable: false, fields: desc ? [['Profile', desc[1].trim()]] : [] });
      } else if (m === 0xed) {
        groups.push({ name: 'IPTC / Photoshop', bytes: len, removable: true, fields: [] });
      } else if (m === 0xfe) {
        groups.push({ name: 'Comment', bytes: len, removable: true, fields: [['Text', str(b, s, Math.min(len - 2, 200))]] });
      } else if (m === 0xe0 && str(b, s, 4) === 'JFIF') {
        groups.push({ name: 'JFIF header', bytes: len, removable: false, fields: [['Density', `${(b[s + 8] << 8) | b[s + 9]} × ${(b[s + 10] << 8) | b[s + 11]} ${['', 'dpi', 'dpcm'][b[s + 7]] || ''}`.trim()]] });
      }
      i += 2 + len;
    }
    return { groups, orientation };
  }

  function readPng(b) {
    const groups = [];
    let i = 8;
    while (i + 12 <= b.length) {
      const len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
      const type = str(b, i + 4, 4);
      const s = i + 8;
      if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
        const key = str(b, s, Math.min(len, 80)).split('\0')[0];
        const text = type === 'tEXt' ? str(b, s + key.length + 1, Math.min(len - key.length - 1, 200)) : '(compressed)';
        groups.push({ name: `Text: ${key}`, bytes: len, removable: true, fields: [[key, text]] });
      } else if (type === 'eXIf') {
        const ex = parseExif(b, s, len);
        groups.push({ name: 'EXIF', bytes: len, removable: true, fields: ex.fields, gps: ex.gps });
      } else if (type === 'tIME') {
        groups.push({ name: 'Modified time', bytes: len, removable: true, fields: [['Time', `${(b[s] << 8) | b[s + 1]}-${b[s + 2]}-${b[s + 3]} ${b[s + 4]}:${b[s + 5]}`]] });
      } else if (type === 'iCCP') {
        groups.push({ name: 'Colour profile (ICC)', bytes: len, removable: false, fields: [['Profile', str(b, s, Math.min(len, 80)).split('\0')[0]]] });
      } else if (type === 'pHYs') {
        const ppu = ((b[s] << 24) | (b[s + 1] << 16) | (b[s + 2] << 8) | b[s + 3]) >>> 0;
        groups.push({ name: 'Density', bytes: len, removable: false, fields: [['DPI', b[s + 8] === 1 ? String(Math.round(ppu * 0.0254)) : 'unspecified']] });
      }
      if (type === 'IEND') break;
      i += 12 + len;
    }
    return { groups, orientation: 1 };
  }

  function readWebp(b) {
    const groups = [];
    let i = 12;
    while (i + 8 <= b.length) {
      const type = str(b, i, 4);
      const len = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0;
      if (type === 'EXIF') {
        const off = str(b, i + 8, 6) === 'Exif\0\0' ? 6 : 0;
        const ex = parseExif(b, i + 8 + off, len - off);
        groups.push({ name: 'EXIF', bytes: len, removable: true, fields: ex.fields, gps: ex.gps });
      } else if (type === 'XMP ') groups.push({ name: 'XMP', bytes: len, removable: true, fields: [] });
      else if (type === 'ICCP') groups.push({ name: 'Colour profile (ICC)', bytes: len, removable: false, fields: [] });
      i += 8 + len + (len & 1);
    }
    return { groups, orientation: 1 };
  }

  function read(bytes) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const k = kind(b);
    let r = { groups: [], orientation: 1 };
    try {
      if (k === 'jpeg') r = readJpeg(b);
      else if (k === 'png') r = readPng(b);
      else if (k === 'webp') r = readWebp(b);
    } catch (_) { /* damaged metadata: show what we have */ }
    const removable = r.groups.filter((g) => g.removable);
    return {
      kind: k,
      groups: r.groups,
      orientation: r.orientation,
      gps: r.groups.some((g) => g.gps || g.fields.some((f) => f[0] === 'GPS location')),
      removableBytes: removable.reduce((s, g) => s + g.bytes, 0),
      canClean: ['jpeg', 'png', 'webp'].includes(k),
    };
  }

  // ---- lossless cleaning -------------------------------------------------------
  function cleanJpeg(b, keepIcc) {
    const parts = [b.subarray(0, 2)];
    let i = 2;
    while (i + 4 <= b.length && b[i] === 0xff) {
      const m = b[i + 1];
      if (m === 0xda) break;
      if (m >= 0xd0 && m <= 0xd7) { parts.push(b.subarray(i, i + 2)); i += 2; continue; }
      const len = (b[i + 2] << 8) | b[i + 3];
      const s = i + 4;
      const drop = (m === 0xe1) || m === 0xed || m === 0xfe || (m >= 0xe3 && m <= 0xef && m !== 0xee) || (m === 0xe2 && !(keepIcc && str(b, s, 11) === 'ICC_PROFILE'));
      if (!drop) parts.push(b.subarray(i, i + 2 + len));
      i += 2 + len;
    }
    parts.push(b.subarray(i));
    return concat(parts);
  }
  function cleanPng(b, keepIcc) {
    const parts = [b.subarray(0, 8)];
    let i = 8;
    while (i + 12 <= b.length) {
      const len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
      const type = str(b, i + 4, 4);
      const drop = ['tEXt', 'iTXt', 'zTXt', 'eXIf', 'tIME'].includes(type) || (type === 'iCCP' && !keepIcc);
      if (!drop) parts.push(b.subarray(i, i + 12 + len));
      i += 12 + len;
      if (type === 'IEND') break;
    }
    return concat(parts);
  }
  function cleanWebp(b, keepIcc) {
    const chunks = [];
    let i = 12;
    while (i + 8 <= b.length) {
      const type = str(b, i, 4);
      const len = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0;
      const total = 8 + len + (len & 1);
      if (!(type === 'EXIF' || type === 'XMP ' || (type === 'ICCP' && !keepIcc))) chunks.push(b.slice(i, i + total));
      i += total;
    }
    // VP8X flags: clear EXIF (0x08), XMP (0x04) and, if dropped, ICC (0x20).
    for (const c of chunks) if (str(c, 0, 4) === 'VP8X') c[8] &= ~(0x08 | 0x04 | (keepIcc ? 0 : 0x20));
    const body = concat(chunks);
    const out = new Uint8Array(12 + body.length);
    out.set(b.subarray(0, 12));
    new DataView(out.buffer).setUint32(4, 4 + body.length, true);
    out.set(body, 12);
    return out;
  }
  function concat(parts) {
    const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }

  /** Returns a copy without personal metadata; pixels untouched. */
  function clean(bytes, { keepIcc = true } = {}) {
    const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const k = kind(b);
    if (k === 'jpeg') return cleanJpeg(b, keepIcc);
    if (k === 'png') return cleanPng(b, keepIcc);
    if (k === 'webp') return cleanWebp(b, keepIcc);
    throw new Error('Metadata cleaning works for JPEG, PNG and WebP.');
  }

  window.ICMeta = { read, clean, kind };
})();
