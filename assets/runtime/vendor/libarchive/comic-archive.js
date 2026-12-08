// AIO Tool Kit helper (not part of libarchive.js): reads comic archives of any kind
// (CBR/RAR 4 and 5, CB7/7z, CBT/TAR, CBZ/ZIP) with libarchive.js and repacks their pages as a CBZ.
// Apps load it with <script src="/__webdeck/vendor/libarchive/comic-archive.js"> next to JSZip.
window.ComicArchive = (() => {
  const BASE = '/__webdeck/vendor/libarchive/';
  const IMAGE = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
  // macOS adds __MACOSX/ folders and ._name resource-fork files that only look like pictures.
  const junk = (path) => /(^|\/)(__MACOSX\/|\._)/.test(path);
  let lib = null;

  async function archiveLib() {
    if (!lib) {
      lib = import(BASE + 'libarchive.js').then((m) => {
        m.Archive.init({ workerUrl: BASE + 'worker-bundle.js' });
        return m.Archive;
      });
    }
    return lib;
  }

  const isZip = (u8) => u8[0] === 0x50 && u8[1] === 0x4b;

  /** Page images of an archive, in reading order: [{name, blob}]. */
  async function pages(blob) {
    const head = new Uint8Array(await blob.slice(0, 4).arrayBuffer());
    let out = [];
    if (isZip(head) && window.JSZip) {
      const zip = await JSZip.loadAsync(blob);
      for (const f of Object.values(zip.files)) {
        if (!f.dir && IMAGE.test(f.name) && !junk(f.name)) out.push({ name: f.name, blob: await f.async('blob') });
      }
    } else {
      const Archive = await archiveLib();
      const a = await Archive.open(new File([blob], 'comic'));
      try {
        if (await a.hasEncryptedData()) throw new Error('This comic archive is password-protected.');
        const walk = (node, prefix) => {
          for (const [k, v] of Object.entries(node || {})) {
            if (v instanceof File || v instanceof Blob) { if (IMAGE.test(k) && !junk(prefix + k)) out.push({ name: prefix + k, blob: v }); }
            else walk(v, `${prefix}${k}/`);
          }
        };
        walk(await a.extractFiles(), '');
      } finally {
        a.close().catch(() => {});
      }
    }
    out = out.sort((x, y) => x.name.localeCompare(y.name, undefined, { numeric: true }));
    if (!out.length) throw new Error('No pictures inside this comic archive.');
    return out;
  }

  /** Repacks an archive (or a list of page blobs) as CBZ bytes, returned as base64. */
  async function toCbz(input, onProgress) {
    const list = Array.isArray(input) ? input : await pages(input);
    const zip = new JSZip();
    const width = String(list.length).length;
    list.forEach((p, i) => {
      const ext = (p.name.match(IMAGE) || [, 'jpg'])[1].toLowerCase();
      zip.file(`${String(i + 1).padStart(width, '0')}.${ext}`, p.blob);
    });
    return zip.generateAsync({ type: 'base64', compression: 'STORE' }, (m) => onProgress && onProgress(m.percent / 100));
  }

  return { pages, toCbz, IMAGE };
})();
