/*
 * Password protection for PDFs (ISO 32000-1 §7.6, Standard Security Handler,
 * V4 / R4, AES-128 "AESV2"). pdf-lib reads and writes PDFs but cannot encrypt
 * them, so this adds the encryption pass on top of it. Readable by every
 * mainstream viewer (Acrobat, Preview, Chrome, Firefox, pdf.js, …).
 *
 *   const bytes = await PdfEncrypt.encrypt(pdfBytes, {
 *     userPassword: 'open me',      // needed to open the file
 *     ownerPassword: 'admin',       // optional: lifts the restrictions below
 *     allow: { print: true, copy: false, modify: false, annotate: false },
 *   });
 */
(() => {
  const PAD = new Uint8Array([
    0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
    0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
  ]);

  // ---------------------------------------------------------------- MD5
  const S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    5, 9, 14, 20, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  const K = Array.from({ length: 64 }, (_, i) => Math.floor(Math.abs(Math.sin(i + 1)) * 2 ** 32) >>> 0);

  function md5(data) {
    const len = data.length;
    const total = (((len + 8) >> 6) + 1) << 6;
    const buf = new Uint8Array(total);
    buf.set(data);
    buf[len] = 0x80;
    const bits = len * 8;
    const dv = new DataView(buf.buffer);
    dv.setUint32(total - 8, bits >>> 0, true);
    dv.setUint32(total - 4, Math.floor(bits / 2 ** 32), true);
    let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
    const M = new Uint32Array(16);
    for (let off = 0; off < total; off += 64) {
      for (let i = 0; i < 16; i++) M[i] = dv.getUint32(off + i * 4, true);
      let A = a0, B = b0, C = c0, D = d0;
      for (let i = 0; i < 64; i++) {
        let F, g;
        if (i < 16) { F = (B & C) | (~B & D); g = i; }
        else if (i < 32) { F = (D & B) | (~D & C); g = (5 * i + 1) % 16; }
        else if (i < 48) { F = B ^ C ^ D; g = (3 * i + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * i) % 16; }
        F = (F + A + K[i] + M[g]) >>> 0;
        A = D; D = C; C = B;
        B = (B + ((F << S[i]) | (F >>> (32 - S[i])))) >>> 0;
      }
      a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
    }
    const out = new Uint8Array(16);
    const ov = new DataView(out.buffer);
    [a0, b0, c0, d0].forEach((v, i) => ov.setUint32(i * 4, v, true));
    return out;
  }

  // ---------------------------------------------------------------- RC4
  function rc4(key, data) {
    const s = new Uint8Array(256);
    for (let i = 0; i < 256; i++) s[i] = i;
    for (let i = 0, j = 0; i < 256; i++) {
      j = (j + s[i] + key[i % key.length]) & 255;
      [s[i], s[j]] = [s[j], s[i]];
    }
    const out = new Uint8Array(data.length);
    for (let n = 0, i = 0, j = 0; n < data.length; n++) {
      i = (i + 1) & 255;
      j = (j + s[i]) & 255;
      [s[i], s[j]] = [s[j], s[i]];
      out[n] = data[n] ^ s[(s[i] + s[j]) & 255];
    }
    return out;
  }

  // ------------------------------------------------------------- helpers
  const concat = (...parts) => {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  };
  const random = (n) => crypto.getRandomValues(new Uint8Array(n));
  const toHex = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

  /** Passwords are PDFDocEncoding (Latin-1 for our purposes), at most 32 bytes. */
  function padPassword(pw) {
    const bytes = [];
    for (const ch of String(pw || '')) {
      const c = ch.codePointAt(0);
      if (c > 255) throw new Error('Passwords can only use Latin letters, digits and common symbols.');
      bytes.push(c);
    }
    return concat(new Uint8Array(bytes.slice(0, 32)), PAD.slice(0, Math.max(0, 32 - bytes.length)));
  }

  // Algorithm 3: the owner key (O).
  function ownerKey(owner, user) {
    let h = md5(padPassword(owner));
    for (let i = 0; i < 50; i++) h = md5(h);
    const key = h.slice(0, 16);
    let o = rc4(key, padPassword(user));
    for (let i = 1; i <= 19; i++) o = rc4(key.map((b) => b ^ i), o);
    return o;
  }

  // Algorithm 2: the file encryption key.
  function fileKey(user, O, P, id0) {
    const p = new Uint8Array([P & 255, (P >> 8) & 255, (P >> 16) & 255, (P >>> 24) & 255]);
    let h = md5(concat(padPassword(user), O, p, id0));
    for (let i = 0; i < 50; i++) h = md5(h.slice(0, 16));
    return h.slice(0, 16);
  }

  // Algorithm 5: the user key (U).
  function userKey(key, id0) {
    let u = rc4(key, md5(concat(PAD, id0)));
    for (let i = 1; i <= 19; i++) u = rc4(key.map((b) => b ^ i), u);
    return concat(u, new Uint8Array(16));
  }

  // Algorithm 1 (AES variant): per-object key.
  function objectKey(key, num, gen) {
    return md5(concat(
      key,
      new Uint8Array([num & 255, (num >> 8) & 255, (num >> 16) & 255, gen & 255, (gen >> 8) & 255]),
      new Uint8Array([0x73, 0x41, 0x6c, 0x54]), // "sAlT"
    )).slice(0, 16);
  }

  async function aes(key, data) {
    const iv = random(16);
    const k = await crypto.subtle.importKey('raw', key, 'AES-CBC', false, ['encrypt']);
    // WebCrypto applies the PKCS#7 padding the spec asks for.
    const enc = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-CBC', iv }, k, data));
    return concat(iv, enc);
  }

  /** Permission bits (Table 22). Bits 7-8 and 13-32 must be 1, bits 1-2 must be 0. */
  function permissions(allow = {}) {
    let p = 0xfffff0c0;
    if (allow.print) p |= 4 | 2048;      // print, high-quality print
    if (allow.modify) p |= 8 | 1024;     // edit, assemble
    if (allow.copy) p |= 16 | 512;       // copy text/images, accessibility
    if (allow.annotate) p |= 32 | 256;   // comments, fill forms
    return p | 0;
  }

  async function encrypt(pdfBytes, opts = {}) {
    const L = window.PDFLib;
    const { PDFDocument, PDFDict, PDFArray, PDFString, PDFHexString, PDFRawStream, PDFName, PDFNumber } = L;
    const user = String(opts.userPassword || '');
    if (!user) throw new Error('Enter a password.');
    const owner = String(opts.ownerPassword || '') || toHex(random(16));
    padPassword(user); padPassword(owner); // validate early

    // Re-save without object streams so every object is encrypted on its own,
    // then reload: all streams are now raw (already-encoded) bytes.
    const first = await PDFDocument.load(pdfBytes, { updateMetadata: false });
    const flat = await first.save({ useObjectStreams: false });
    const doc = await PDFDocument.load(flat, { updateMetadata: false });
    const ctx = doc.context;

    const existingId = ctx.trailerInfo.ID instanceof PDFArray ? ctx.trailerInfo.ID.get(0) : null;
    const id0 = existingId && existingId.asBytes ? existingId.asBytes() : random(16);
    const id1 = random(16);
    const P = permissions(opts.allow);
    const O = ownerKey(owner, user);
    const key = fileKey(user, O, P, id0);
    const U = userKey(key, id0);

    async function walk(obj, k) {
      if (obj instanceof PDFString || obj instanceof PDFHexString) return PDFHexString.of(toHex(await aes(k, obj.asBytes())));
      if (obj instanceof PDFDict) {
        for (const [name, value] of obj.entries()) {
          const next = await walk(value, k);
          if (next !== value) obj.set(name, next);
        }
        return obj;
      }
      if (obj instanceof PDFArray) {
        for (let i = 0; i < obj.size(); i++) {
          const value = obj.get(i);
          const next = await walk(value, k);
          if (next !== value) obj.set(i, next);
        }
      }
      return obj;
    }

    for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
      const k = objectKey(key, ref.objectNumber, ref.generationNumber);
      if (obj instanceof PDFRawStream) {
        const type = obj.dict.get(PDFName.of('Type'));
        if (type === PDFName.of('XRef')) continue;
        await walk(obj.dict, k);
        const data = await aes(k, obj.contents);
        obj.dict.set(PDFName.of('Length'), PDFNumber.of(data.length));
        ctx.assign(ref, PDFRawStream.of(obj.dict, data));
      } else {
        await walk(obj, k);
      }
    }

    const stdCF = ctx.obj({ AuthEvent: 'DocOpen', CFM: 'AESV2', Length: 16 });
    const encryptDict = ctx.obj({
      Filter: 'Standard',
      V: 4,
      R: 4,
      Length: 128,
      CF: ctx.obj({ StdCF: stdCF }),
      StmF: 'StdCF',
      StrF: 'StdCF',
      P,
      O: PDFHexString.of(toHex(O)),
      U: PDFHexString.of(toHex(U)),
      EncryptMetadata: true,
    });
    ctx.trailerInfo.Encrypt = ctx.register(encryptDict);
    ctx.trailerInfo.ID = ctx.obj([PDFHexString.of(toHex(id0)), PDFHexString.of(toHex(id1))]);
    return doc.save({ useObjectStreams: false, updateFieldAppearances: false });
  }

  window.PdfEncrypt = { encrypt, _md5: md5, _rc4: rc4 };
})();
