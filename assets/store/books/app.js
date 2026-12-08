(() => {
  const wd = window.webdeck;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);
  const toast = (m, k) => wd.ui.toast(m, k);
  const fail = (e) => toast(e.message || String(e), 'error');
  const { sources, front } = window.BookSources;
  const R = window.BookReader;
  const books = wd.db.collection('books');
  const shelvesDb = wd.db.collection('shelves');
  const annots = wd.db.collection('annotations');
  const vocab = wd.db.collection('vocab');
  const feedsDb = wd.db.collection('feeds');
  const arts = wd.db.collection('articles');
  const catalogsDb = wd.db.collection('catalogs');
  const FORMATS = ['epub', 'pdf', 'txt', 'fb2', 'cbz', 'html', 'htm', 'md'];
  const UNSUPPORTED = { mobi: 'MOBI', azw: 'AZW', azw3: 'AZW3', djvu: 'DjVu', kfx: 'KFX' };
  // Comic archives other than ZIP are unpacked once and kept as CBZ, which the reader opens.
  const COMIC_ARCHIVES = ['cbr', 'cb7', 'cbt', 'rar'];
  const today = () => new Date().toLocaleDateString('en-CA');
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const fmtDur = (s) => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return h ? `${h} h ${m} min` : `${m} min`; };
  const stars = (n) => '★'.repeat(n || 0) + '☆'.repeat(5 - (n || 0));
  const hue = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
  const coverHtml = (b, cls = 'cover') => (b.cover ? `<img class="${cls}" src="${esc(b.cover)}" loading="lazy" referrerpolicy="no-referrer" alt="">` : `<div class="${cls} gen" style="--c1:hsl(${hue(b.title)} 45% 32%);--c2:hsl(${(hue(b.title) + 40) % 360} 35% 14%)">${esc((b.title || '').slice(0, 60))}</div>`);

  let all = [];
  let shelves = [];
  let tab = 'library';

  // ======================================================================= tabs
  $('tabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); };
  function showTab(t) {
    tab = t;
    document.querySelectorAll('#tabs [data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.tab === t)));
    for (const id of ['library', 'discover', 'feeds', 'workbench', 'stats']) $(id).hidden = id !== t;
    if (t === 'library') renderLibrary();
    if (t === 'discover') renderDiscover();
    if (t === 'feeds') renderFeeds(true);
    if (t === 'workbench') renderWorkbench();
    if (t === 'stats') renderStats();
  }

  // ======================================================================= library
  let shelfSel = 'all';
  const STATUS = (b) => (b.status === 'finished' ? 'finished' : b.progress > 0.005 ? 'reading' : 'unread');
  const RULE_FIELDS = { author: 'Author', title: 'Title', series: 'Series', tag: 'Tag', format: 'Format', status: 'Status', favorite: 'Favorite', rating: 'Rating ≥' };
  function ruleMatch(b, r) {
    const v = String(r.value || '').toLowerCase();
    let field;
    if (r.field === 'tag') field = (b.tags || []).map((x) => x.toLowerCase());
    else if (r.field === 'status') field = STATUS(b);
    else if (r.field === 'favorite') return !!b.favorite === (v !== 'no');
    else if (r.field === 'rating') return (b.rating || 0) >= +v;
    else field = String(b[r.field] || '').toLowerCase();
    const has = Array.isArray(field) ? field.some((x) => (r.op === 'is' ? x === v : x.includes(v))) : r.op === 'is' ? field === v : field.includes(v);
    return r.op === 'not' ? !has : has;
  }
  const inShelf = (b, s) => (s.smart ? (s.match === 'any' ? s.rules.some((r) => ruleMatch(b, r)) : s.rules.every((r) => ruleMatch(b, r))) : (b.shelves || []).includes(s._id));
  function filtered() {
    const q = norm($('libQ').value);
    let list = all.filter((b) => {
      if (shelfSel === 'reading' && STATUS(b) !== 'reading') return false;
      if (shelfSel === 'unread' && STATUS(b) !== 'unread') return false;
      if (shelfSel === 'finished' && STATUS(b) !== 'finished') return false;
      if (shelfSel === 'fav' && !b.favorite) return false;
      if (shelfSel.startsWith('s:')) { const s = shelves.find((x) => x._id === shelfSel.slice(2)); if (!s || !inShelf(b, s)) return false; }
      return !q || norm(`${b.title} ${b.author} ${b.series || ''} ${(b.tags || []).join(' ')}`).includes(q);
    });
    const sort = $('libSort').value;
    const by = {
      read: (a, b) => (b.lastOpened || b._createdAt).localeCompare(a.lastOpened || a._createdAt),
      added: (a, b) => b._createdAt.localeCompare(a._createdAt),
      title: (a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }),
      author: (a, b) => (a.author || '').split(/,| and /)[0].trim().split(' ').pop().localeCompare((b.author || '').split(/,| and /)[0].trim().split(' ').pop()) || a.title.localeCompare(b.title),
      progress: (a, b) => (b.progress || 0) - (a.progress || 0),
      rating: (a, b) => (b.rating || 0) - (a.rating || 0),
      series: (a, b) => (a.series || '￿').localeCompare(b.series || '￿') || (+a.seriesIndex || 0) - (+b.seriesIndex || 0) || a.title.localeCompare(b.title),
    }[sort];
    return list.sort(by);
  }
  async function loadAll() { [all, shelves] = await Promise.all([books.find(), shelvesDb.find()]); }
  async function renderLibrary() {
    await loadAll();
    const count = (fn) => all.filter(fn).length;
    const item = (id, label, n, icon = '') => `<button data-shelf="${id}" class="${shelfSel === id ? 'on' : ''}">${icon} ${esc(label)}<span class="n">${n}</span></button>`;
    $('shelves').innerHTML = item('all', 'All books', all.length, '📚') + item('reading', 'Reading', count((b) => STATUS(b) === 'reading'), '📖') + item('unread', 'Not started', count((b) => STATUS(b) === 'unread'), '🆕') + item('finished', 'Finished', count((b) => STATUS(b) === 'finished'), '✓') + item('fav', 'Favorites', count((b) => b.favorite), '♥')
      + `<div class="h">Shelves</div>` + shelves.map((s) => `${item('s:' + s._id, s.name, count((b) => inShelf(b, s)), s.smart ? '⚡' : '▤')}`).join('') + `<button data-newshelf>＋ New shelf</button>`;
    const list = filtered();
    $('sub').textContent = all.length ? `${all.length} book${all.length === 1 ? '' : 's'} · ${count((b) => STATUS(b) === 'reading')} in progress` : 'Read, highlight and keep your notes';
    const view = $('libView').value;
    const meta = (b) => `${b.series ? `<div class="wd-small wd-muted wd-ellipsis">${esc(b.series)}${b.seriesIndex ? ' #' + esc(b.seriesIndex) : ''}</div>` : ''}`;
    if (!list.length) {
      $('shelf').innerHTML = `<div class="wd-empty"><div class="wd-empty-icon">📚</div>${all.length ? 'No books match.' : 'Your library is empty. Add EPUB, PDF, comics (CBZ, CBR, CB7), FB2 or text files, or find free books in Discover.'}</div>`;
      return;
    }
    if (view === 'list') {
      $('shelf').innerHTML = list.map((b) => `<div class="lrow" data-open="${b._id}">${coverHtml(b)}
        <div style="flex:1;min-width:0"><div class="wd-ellipsis"><b>${esc(b.title)}</b></div><div class="wd-small wd-muted wd-ellipsis">${esc(b.author || 'Unknown author')}${b.series ? ` · ${esc(b.series)}${b.seriesIndex ? ' #' + esc(b.seriesIndex) : ''}` : ''}</div>
          <div class="pbar" style="max-width:240px"><div style="width:${Math.round((b.progress || 0) * 100)}%"></div></div></div>
        <span class="stars hide-sm">${stars(b.rating)}</span><span class="wd-badge">${esc(b.format.toUpperCase())}</span><span class="wd-small wd-muted hide-sm" style="width:52px;text-align:right">${STATUS(b) === 'finished' ? '✓' : Math.round((b.progress || 0) * 100) + '%'}</span>
        <button class="wd-btn wd-btn-sm wd-btn-ghost" data-menu="${b._id}">⋯</button></div>`).join('');
      return;
    }
    $('shelf').innerHTML = `<div class="shelf ${view === 'compact' ? 'compact' : ''}">${list.map((b) => `<div class="item" data-open="${b._id}" title="${esc(b.title)}">
      ${coverHtml(b)}${b.favorite ? '<span class="fav">♥</span>' : ''}<button class="more" data-menu="${b._id}">⋯</button>
      <div class="t">${esc(b.title)}</div><div class="a wd-small wd-muted wd-ellipsis">${esc(b.author || '')}</div>${view === 'compact' ? '' : meta(b)}
      <div class="pbar"><div style="width:${STATUS(b) === 'finished' ? 100 : Math.round((b.progress || 0) * 100)}%"></div></div></div>`).join('')}</div>`;
  }
  $('libQ').oninput = renderLibrary;
  $('libSort').onchange = () => { wd.kv.set('libSort', $('libSort').value); renderLibrary(); };
  $('libView').onchange = () => { wd.kv.set('libView', $('libView').value); renderLibrary(); };
  $('shelves').onclick = (e) => {
    if (e.target.closest('[data-newshelf]')) return editShelf(null);
    const b = e.target.closest('[data-shelf]');
    if (!b) return;
    if (shelfSel === b.dataset.shelf && b.dataset.shelf.startsWith('s:')) return editShelf(shelves.find((s) => s._id === b.dataset.shelf.slice(2)));
    shelfSel = b.dataset.shelf;
    renderLibrary();
  };
  $('shelf').addEventListener('click', async (e) => {
    const m = e.target.closest('[data-menu]');
    if (m) { e.stopPropagation(); return bookMenu(all.find((b) => b._id === m.dataset.menu), m.getBoundingClientRect()); }
    const it = e.target.closest('[data-open]');
    if (it) openBook(all.find((b) => b._id === it.dataset.open));
  });
  $('shelf').addEventListener('contextmenu', (e) => { const it = e.target.closest('[data-open]'); if (!it) return; e.preventDefault(); bookMenu(all.find((b) => b._id === it.dataset.open), { left: e.clientX, bottom: e.clientY, top: e.clientY }); });

  // ---- context menu
  function menu(items, rect) {
    document.querySelector('.menu')?.remove();
    const el = document.createElement('div');
    el.className = 'menu';
    el.innerHTML = items.filter(Boolean).map((it, i) => (it === '-' ? '<hr style="border:0;border-top:1px solid var(--wd-border);margin:4px 0">' : `<button data-i="${i}">${it[0]}</button>`)).join('');
    document.body.appendChild(el);
    const list = items.filter(Boolean);
    el.style.left = `${Math.min(innerWidth - el.offsetWidth - 8, rect.left)}px`;
    el.style.top = `${Math.min(innerHeight - el.offsetHeight - 8, rect.bottom + 4)}px`;
    el.onclick = (e) => { const b = e.target.closest('[data-i]'); if (!b) return; el.remove(); list[+b.dataset.i][1](); };
    setTimeout(() => document.addEventListener('click', function off(ev) { if (!el.contains(ev.target)) { el.remove(); document.removeEventListener('click', off); } }), 0);
  }
  function bookMenu(b, rect) {
    if (!b) return;
    menu([
      ['📖 Open', () => openBook(b)],
      ['✎ Details, series and shelves…', () => editBook(b)],
      [b.favorite ? '♡ Remove from favorites' : '♥ Add to favorites', async () => { await books.update(b._id, { favorite: !b.favorite }); renderLibrary(); }],
      [`★ Rate: ${stars(b.rating)}`, () => rateMenu(b, rect)],
      [STATUS(b) === 'finished' ? '↺ Mark as unread' : '✓ Mark as finished', async () => { await books.update(b._id, STATUS(b) === 'finished' ? { status: 'reading', progress: 0, cfi: null, page: 1, pos: null, finishedAt: null } : { status: 'finished', finishedAt: new Date().toISOString() }); renderLibrary(); }],
      ['⤓ Export highlights (Markdown)', () => exportMarkdown([b._id])],
      b.path ? ['📂 Show file', () => wd.files.reveal(b.path).catch(fail)] : null,
      '-',
      ['🗑 Remove from library', () => removeBook(b)],
    ], rect);
  }
  function rateMenu(b, rect) {
    menu([1, 2, 3, 4, 5].map((n) => [`${stars(n)}`, async () => { await books.update(b._id, { rating: n }); renderLibrary(); }]).concat([['Clear rating', async () => { await books.update(b._id, { rating: 0 }); renderLibrary(); }]]), rect);
  }
  async function removeBook(b) {
    if (!confirm(`Remove “${b.title}” from your library? Its highlights and notes are deleted too. The file stays on disk.`)) return;
    await books.remove(b._id);
    await annots.removeWhere({ bookId: b._id }).catch(() => {});
    renderLibrary();
  }

  // ---- book details dialog
  let editing = null;
  function editBook(b) {
    editing = b;
    $('bkTitle').value = b.title || '';
    $('bkAuthor').value = b.author || '';
    $('bkSeries').value = b.series || '';
    $('bkIdx').value = b.seriesIndex || '';
    $('bkTags').value = (b.tags || []).join(', ');
    const manual = shelves.filter((s) => !s.smart);
    $('bkShelves').innerHTML = manual.map((s) => `<label class="wd-row" style="gap:4px;margin:0;color:var(--wd-text);font-size:13px"><input type="checkbox" value="${s._id}" ${(b.shelves || []).includes(s._id) ? 'checked' : ''}> ${esc(s.name)}</label>`).join('') || '<span class="wd-small wd-muted">No shelves yet — make one in the library sidebar.</span>';
    $('dlgBook').showModal();
  }
  $('dlgBook').addEventListener('close', async () => {
    const v = $('dlgBook').returnValue;
    if (!editing) return;
    if (v === 'save') {
      await books.update(editing._id, {
        title: $('bkTitle').value.trim() || editing.title, author: $('bkAuthor').value.trim(), series: $('bkSeries').value.trim(), seriesIndex: $('bkIdx').value.trim(),
        tags: $('bkTags').value.split(',').map((t) => t.trim()).filter(Boolean), shelves: [...$('bkShelves').querySelectorAll('input:checked')].map((i) => i.value),
      });
    } else if (v === 'delete') await removeBook(editing);
    editing = null;
    renderLibrary();
  });

  // ---- shelves (manual and smart)
  let shelfEditing = null;
  function ruleRow(r = { field: 'author', op: 'contains', value: '' }) {
    return `<div class="wd-row rule" style="gap:4px;margin-bottom:6px"><select class="wd-select" data-k="field" style="width:auto">${Object.entries(RULE_FIELDS).map(([k, l]) => `<option value="${k}" ${r.field === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select class="wd-select" data-k="op" style="width:auto"><option value="contains" ${r.op === 'contains' ? 'selected' : ''}>contains</option><option value="is" ${r.op === 'is' ? 'selected' : ''}>is</option><option value="not" ${r.op === 'not' ? 'selected' : ''}>is not / doesn't contain</option></select>
      <input class="wd-input" data-k="value" value="${esc(r.value)}" placeholder="${r.field === 'status' ? 'reading, unread, finished' : r.field === 'format' ? 'epub, pdf…' : r.field === 'favorite' ? 'yes / no' : ''}" style="flex:1"><button type="button" class="wd-btn wd-btn-sm wd-btn-ghost" data-rmrule>✕</button></div>`;
  }
  function editShelf(s) {
    shelfEditing = s;
    $('shTitle').textContent = s ? 'Edit shelf' : 'New shelf';
    $('shName').value = s ? s.name : '';
    $('shSmart').checked = !!(s && s.smart);
    $('shRulesBox').hidden = !$('shSmart').checked;
    $('shMatch').value = (s && s.match) || 'all';
    $('shRules').innerHTML = ((s && s.rules) || [undefined]).map(ruleRow).join('');
    $('shDelete').hidden = !s;
    $('dlgShelf').showModal();
  }
  $('shSmart').onchange = () => ($('shRulesBox').hidden = !$('shSmart').checked);
  $('shAddRule').onclick = () => $('shRules').insertAdjacentHTML('beforeend', ruleRow());
  $('shRules').onclick = (e) => { if (e.target.closest('[data-rmrule]')) e.target.closest('.rule').remove(); };
  $('dlgShelf').addEventListener('close', async () => {
    const v = $('dlgShelf').returnValue;
    if (v === 'save' && $('shName').value.trim()) {
      const doc = { name: $('shName').value.trim(), smart: $('shSmart').checked, match: $('shMatch').value, rules: [...$('shRules').querySelectorAll('.rule')].map((r) => ({ field: r.querySelector('[data-k=field]').value, op: r.querySelector('[data-k=op]').value, value: r.querySelector('[data-k=value]').value.trim() })).filter((r) => r.value) };
      if (shelfEditing) await shelvesDb.update(shelfEditing._id, doc); else { const n = await shelvesDb.insert(doc); shelfSel = 's:' + n._id; }
    } else if (v === 'delete' && shelfEditing && confirm(`Delete the shelf “${shelfEditing.name}”? The books stay in your library.`)) {
      await shelvesDb.remove(shelfEditing._id);
      shelfSel = 'all';
    }
    shelfEditing = null;
    renderLibrary();
  });

  // ---- import
  async function sha256(url) {
    try { const buf = await (await fetch(url)).arrayBuffer(); const h = await crypto.subtle.digest('SHA-256', buf); return { hash: [...new Uint8Array(h)].map((x) => x.toString(16).padStart(2, '0')).join(''), buf }; } catch { return { hash: null, buf: null }; }
  }
  const thumb = (src, w = 300) => new Promise((res) => {
    const im = new Image();
    im.onload = () => { const c = document.createElement('canvas'); c.width = w; c.height = Math.round((w * im.height) / im.width); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); res(c.toDataURL('image/jpeg', 0.78)); };
    im.onerror = () => res(null);
    im.src = src;
  });
  async function metaFor(f, buf) {
    const m = { title: f.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' '), author: '', cover: null, series: '', seriesIndex: '' };
    try {
      if (f.ext === 'epub') {
        const zip = await JSZip.loadAsync(buf);
        const container = await zip.file('META-INF/container.xml').async('string');
        const opfPath = container.match(/full-path="([^"]+)"/)[1];
        const opf = new DOMParser().parseFromString(await zip.file(opfPath).async('string'), 'application/xml');
        const dc = (n) => [...opf.getElementsByTagName('*')].filter((x) => x.localName === n).map((x) => x.textContent.trim());
        m.title = dc('title')[0] || m.title;
        m.author = dc('creator').join(', ');
        const metas = [...opf.getElementsByTagName('meta')];
        const cal = (n) => (metas.find((x) => x.getAttribute('name') === n) || {}).getAttribute?.('content');
        // EPUB 3 collections: only "series" ones (reading lists like "100 greatest novels" are type "set").
        const coll = metas.find((x) => x.getAttribute('property') === 'belongs-to-collection' && metas.some((y) => y.getAttribute('property') === 'collection-type' && y.getAttribute('refines') === '#' + x.getAttribute('id') && y.textContent.trim() === 'series'));
        m.series = cal('calibre:series') || (coll ? coll.textContent.trim() : '');
        m.seriesIndex = cal('calibre:series_index') || (coll ? (metas.find((x) => x.getAttribute('property') === 'group-position' && x.getAttribute('refines') === '#' + coll.getAttribute('id')) || {}).textContent : '') || '';
        const items = [...opf.getElementsByTagName('item')];
        const coverId = cal('cover');
        const ci = items.find((x) => /cover-image/.test(x.getAttribute('properties') || '')) || items.find((x) => x.getAttribute('id') === coverId) || items.find((x) => /cover/i.test(x.getAttribute('id') || '') && /image/.test(x.getAttribute('media-type') || ''));
        if (ci) {
          const base = opfPath.includes('/') ? opfPath.replace(/[^/]+$/, '') : '';
          const p = decodeURIComponent(base + ci.getAttribute('href')).replace(/[^/]+\/\.\.\//g, '');
          const file = zip.file(p);
          if (file) { const u = URL.createObjectURL(await file.async('blob')); m.cover = await thumb(u); URL.revokeObjectURL(u); }
        }
      } else if (f.ext === 'cbz') {
        const zip = await JSZip.loadAsync(buf);
        const ci = zip.file(/ComicInfo\.xml$/i)[0];
        if (ci) {
          const x = new DOMParser().parseFromString(await ci.async('string'), 'application/xml');
          const g = (n) => (x.getElementsByTagName(n)[0] || {}).textContent || '';
          m.series = g('Series'); m.seriesIndex = g('Number'); m.author = g('Writer');
          if (g('Title')) m.title = g('Title'); else if (m.series) m.title = `${m.series}${m.seriesIndex ? ' #' + m.seriesIndex : ''}`;
        }
        const img = Object.values(zip.files).filter((z) => !z.dir && /\.(jpe?g|png|webp|gif)$/i.test(z.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))[0];
        if (img) { const u = URL.createObjectURL(await img.async('blob')); m.cover = await thumb(u); URL.revokeObjectURL(u); }
      } else if (f.ext === 'fb2') {
        const { meta } = R.fb2ToHtml(new TextDecoder().decode(buf));
        if (meta.title) m.title = meta.title;
        m.author = meta.author;
        if (meta.cover) m.cover = await thumb(meta.cover);
      } else if (f.ext === 'pdf' && window.pdfjsLib) {
        const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
        const info = (await pdf.getMetadata().catch(() => ({}))).info || {};
        // Many PDFs carry junk titles ("about:blank", "Microsoft Word - x.docx", "untitled"): keep the file name then.
        const t = String(info.Title || '').replace(/^Microsoft (Word|PowerPoint) - /i, '').replace(/\.(docx?|pptx?|odt|indd)$/i, '').trim();
        if (t.length > 2 && !/^(about:|untitled|document\d*$|title$|data:|file:|https?:)/i.test(t)) m.title = t;
        if (info.Author) m.author = info.Author.trim();
        const p = await pdf.getPage(1);
        const vp = p.getViewport({ scale: 300 / p.getViewport({ scale: 1 }).width });
        const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
        await p.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
        m.cover = c.toDataURL('image/jpeg', 0.75);
        pdf.destroy();
      }
    } catch (e) { console.warn('metadata', f.name, e); }
    return m;
  }
  async function importFiles(files, opts = {}) {
    const skipped = [];
    let added = 0, dup = 0;
    const known = new Set(all.flatMap((b) => [b.path, b.originalPath]).filter(Boolean));
    const hashes = new Set(all.map((b) => b.hash).filter(Boolean));
    const folderShelves = {};
    const failed = [];
    for (let [i, f] of files.entries()) {
      if (UNSUPPORTED[f.ext]) { skipped.push(`${f.name} (${UNSUPPORTED[f.ext]})`); continue; }
      if (COMIC_ARCHIVES.includes(f.ext)) {
        if (known.has(f.path)) { dup++; continue; }
        $('sub').textContent = `Unpacking ${i + 1} of ${files.length}: ${f.name}`;
        try {
          const saved = await comicToCbz((await wd.files.url(f.path)).url, f.name, (k) => ($('sub').textContent = `Unpacking ${f.name}: ${Math.round(k * 100)}%`));
          f = { name: saved.name, ext: 'cbz', path: saved.path, size: saved.size, originalPath: f.path, dir: f.dir };
        } catch (e) { failed.push(`${f.name}: ${e.message}`); continue; }
      }
      if (!FORMATS.includes(f.ext)) continue;
      if (known.has(f.path)) { dup++; continue; }
      $('sub').textContent = `Adding ${i + 1} of ${files.length}: ${f.name}`;
      const url = (await wd.files.url(f.path)).url;
      const { hash, buf } = f.size < 300 * 1048576 ? await sha256(url) : { hash: null, buf: null };
      if (hash && hashes.has(hash)) { dup++; continue; }
      const m = buf ? await metaFor(f, buf) : { title: f.name.replace(/\.[^.]+$/, '') };
      const doc = { ...m, format: f.ext === 'htm' ? 'html' : f.ext, path: f.path, ...(f.originalPath ? { originalPath: f.originalPath } : {}), size: f.size, hash, source: 'local', progress: 0, status: 'unread', shelves: [], tags: [] };
      if (opts.root && opts.keepFolders) {
        const rel = f.path.slice(opts.root.length + 1).split(/[\\/]/).slice(0, -1);
        if (rel.length) {
          const name = rel.join(' / ');
          if (!folderShelves[name]) folderShelves[name] = (shelves.find((s) => s.name === name && !s.smart) || (await shelvesDb.insert({ name, smart: false, rules: [] })))._id;
          doc.shelves = [folderShelves[name]];
        }
      }
      await books.insert(doc);
      if (hash) hashes.add(hash);
      added++;
    }
    await renderLibrary();
    toast(`${added ? `Added ${added} book${added === 1 ? '' : 's'}` : 'No new books'}${dup ? ` · ${dup} already in your library` : ''}`, added ? 'ok' : undefined);
    if (failed.length) toast(`Could not open ${failed.slice(0, 3).join(' · ')}`, 'error');
    if (skipped.length) toast(`Not supported yet — convert these to EPUB first (for example with Calibre): ${skipped.slice(0, 4).join(', ')}${skipped.length > 4 ? '…' : ''}`, 'error');
  }
  $('addLocal').onclick = async () => { try { const fs = await wd.files.pick({ extensions: [...FORMATS, ...COMIC_ARCHIVES, ...Object.keys(UNSUPPORTED)], multiple: true, remember: true }); if (fs && fs.length) await importFiles(fs); } catch (e) { fail(e); } };
  $('addFolder').onclick = async () => {
    try {
      const r = await wd.files.pickFolder({ extensions: [...FORMATS, ...COMIC_ARCHIVES, ...Object.keys(UNSUPPORTED)] });
      if (!r) return;
      const nested = r.files.some((f) => f.path.slice(r.path.length + 1).split(/[\\/]/).length > 1);
      const keepFolders = nested && confirm('Make a shelf for each sub-folder?\n\nOK keeps the folder structure as shelves; Cancel adds everything to one list.');
      await importFiles(r.files, { root: r.path, keepFolders });
    } catch (e) { fail(e); }
  };

  // ======================================================================= reading
  async function openBook(b, at) {
    if (!b) return;
    await books.update(b._id, { lastOpened: new Date().toISOString() });
    R.open(b, at);
  }
  const pending = {};
  const flush = async (id) => { const p = pending[id]; if (!p) return; delete pending[id]; await books.update(id, p).catch(() => {}); };
  R.init({
    onClose: async (b) => {
      if (b && pending[b._id]) await flush(b._id);
      if (b && b.format === 'article') { renderFeeds(); return; }
      if (tab === 'library') renderLibrary();
      if (tab === 'workbench') renderWorkbench();
    },
    onProgress: (b, p) => {
      if (b.format === 'article') { if (!b.read) { b.read = true; arts.update(b.artId, { read: true }).catch(() => {}); } return; }
      const patch = { progress: p.progress };
      if (p.cfi) patch.cfi = p.cfi;
      if (p.page) patch.page = p.page;
      if (p.pos != null) patch.pos = p.pos;
      if (b.status !== 'finished') patch.status = 'reading';
      if ((p.atEnd || p.progress >= 0.995) && b.status !== 'finished') {
        patch.status = 'finished';
        patch.finishedAt = new Date().toISOString();
        b.status = 'finished';
        finished(b);
      }
      Object.assign(b, patch);
      pending[b._id] = { ...(pending[b._id] || {}), ...patch };
      clearTimeout(pending['t' + b._id]);
      pending['t' + b._id] = setTimeout(() => flush(b._id), 1200);
    },
    onTick: async (b, sec) => {
      const daily = await wd.kv.get('daily', {});
      daily[today()] = (daily[today()] || 0) + sec;
      await wd.kv.set('daily', daily);
      if (b.format !== 'article') { b.readSeconds = (b.readSeconds || 0) + sec; books.update(b._id, { readSeconds: b.readSeconds }).catch(() => {}); }
      const goals = await wd.kv.get('goals', { daily: 20, year: 12 });
      if (goals.daily && daily[today()] >= goals.daily * 60 && daily[today()] - sec < goals.daily * 60) toast(`🎯 Daily goal reached: ${goals.daily} minutes`, 'ok');
    },
    onCover: async (b, url) => { if (b.format === 'article') return; const t = url.startsWith('data:') ? url : await (async () => { const r = await fetch(url); const bl = await r.blob(); return new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(bl); }); })(); b.cover = t; books.update(b._id, { cover: t }).catch(() => {}); },
    onCard: (c) => openCard(c),
  });
  async function finished(b) {
    toast(`🎉 Finished “${b.title}”`, 'ok');
    if (!b.series) return;
    await loadAll();
    const next = all.filter((x) => x.series === b.series && x._id !== b._id && STATUS(x) !== 'finished' && (+x.seriesIndex || 0) > (+b.seriesIndex || 0)).sort((x, y) => (+x.seriesIndex || 0) - (+y.seriesIndex || 0))[0];
    if (next) setTimeout(() => toast(`Next in ${b.series}: “${next.title}” is in your library`, 'ok'), 1500);
  }

  // ======================================================================= discover
  let catSel = 'free';
  let results = [];
  let enabled = new Set(Object.keys(sources));
  $('srcs').innerHTML = Object.entries(sources).map(([k, s]) => `<label class="wd-row" style="gap:4px"><input type="checkbox" data-src="${k}" checked> ${esc(s.label)}</label>`).join('');
  $('srcs').onchange = (e) => { const k = e.target.dataset.src; if (k) e.target.checked ? enabled.add(k) : enabled.delete(k); };
  async function renderDiscover() {
    const cats = await catalogsDb.find();
    $('catTabs').innerHTML = `<div class="wd-tabs"><button class="wd-tab" data-cat="free" aria-selected="${catSel === 'free'}">Free books</button>${cats.map((c) => `<button class="wd-tab" data-cat="${c._id}" aria-selected="${catSel === c._id}">${esc(c.name)}</button>`).join('')}</div><button class="wd-btn wd-btn-sm" id="addCat">＋ Add catalog</button>`;
    $('discFree').hidden = catSel !== 'free';
    $('discOpds').hidden = catSel === 'free';
    if (catSel === 'free') { if (!$('front').dataset.loaded) loadFront(); }
    else { const c = cats.find((x) => x._id === catSel); if (c && (!opdsState || opdsState.cat._id !== c._id)) openCatalog(c, c.url, true); }
  }
  $('catTabs').onclick = (e) => {
    if (e.target.closest('#addCat')) { $('odErr').textContent = ''; $('odForm').reset(); $('dlgOpds').showModal(); return; }
    const b = e.target.closest('[data-cat]');
    if (b) { catSel = b.dataset.cat; renderDiscover(); }
  };
  const TOPICS = ['Science fiction', 'Detective', 'Adventure', 'Philosophy', 'Poetry', 'Horror', 'Romance', 'History', 'Children', 'Humor', 'Mythology', 'Travel'];
  const shelfStore = {};
  async function loadFront() {
    $('front').dataset.loaded = '1';
    $('front').innerHTML = `<div class="h2">Newest from Standard Ebooks</div><div class="strip" id="fNew"><span class="wd-muted wd-small">Loading…</span></div>
      <div class="h2">Browse subjects</div><div class="wd-row" style="gap:6px;flex-wrap:wrap" id="fTopics">${TOPICS.map((t) => `<button class="wd-chip" data-topic="${esc(t)}">${esc(t)}</button>`).join('')}</div>
      <div id="fTopic"></div><div class="h2">Recent searches</div><div class="wd-row" style="gap:6px;flex-wrap:wrap" id="fRecent"></div>`;
    renderRecent();
    try { shelfStore.new = await front.newest(); $('fNew').innerHTML = strip(shelfStore.new, 'new'); } catch { $('fNew').innerHTML = '<span class="wd-muted wd-small">Could not reach Standard Ebooks.</span>'; }
  }
  async function renderRecent() { const r = await wd.kv.get('recentSearches', []); $('fRecent').innerHTML = r.map((q) => `<button class="wd-chip" data-recent="${esc(q)}">${esc(q)}</button>`).join('') || '<span class="wd-muted wd-small">Nothing yet.</span>'; }
  const strip = (list, key) => list.map((b, i) => `<div class="card" data-shelfbook="${key}:${i}" title="${esc(b.summary || b.title)}">${b.cover ? `<img class="cover" src="${esc(b.cover)}" loading="lazy" referrerpolicy="no-referrer" alt="">` : coverHtml(b)}<div class="t">${esc(b.title)}</div><div class="wd-small wd-muted wd-ellipsis">${esc(b.author || '')}</div></div>`).join('');
  $('front').addEventListener('click', async (e) => {
    const t = e.target.closest('[data-topic]');
    if (t) {
      document.querySelectorAll('#fTopics .wd-chip').forEach((x) => x.classList.toggle('on', x === t));
      $('fTopic').innerHTML = `<div class="h2">${esc(t.dataset.topic)} on Project Gutenberg</div><div class="strip" id="fT"><span class="wd-muted wd-small">Loading…</span></div>`;
      try { shelfStore.topic = await front.topic(t.dataset.topic); $('fT').innerHTML = strip(shelfStore.topic, 'topic'); } catch { $('fT').innerHTML = '<span class="wd-muted wd-small">Could not reach Project Gutenberg.</span>'; }
      return;
    }
    const r = e.target.closest('[data-recent]');
    if (r) { $('q').value = r.dataset.recent; $('sForm').requestSubmit(); return; }
    const c = e.target.closest('[data-shelfbook]');
    if (c) {
      const [k, i] = c.dataset.shelfbook.split(':');
      const b = shelfStore[k][+i];
      c.style.opacity = 0.5;
      try { const book = await download({ main: b, alts: [] }, (m) => (c.querySelector('.t').textContent = m)); toast(`“${book.title}” added to your library`, 'ok'); openBook(book); } catch (err) { fail(err); }
      c.style.opacity = 1;
      c.querySelector('.t').textContent = b.title;
    }
  });
  const RANK = { standard: 0, gutenberg: 1, openlibrary: 2, archive: 3 };
  const sortedResults = () => results.slice().sort((a, b) => b.alts.length - a.alts.length || RANK[a.main.source] - RANK[b.main.source]);
  $('sForm').onsubmit = async (e) => {
    e.preventDefault();
    const q = $('q').value.trim();
    if (!q) return;
    const recent = (await wd.kv.get('recentSearches', [])).filter((x) => x !== q);
    wd.kv.set('recentSearches', [q, ...recent].slice(0, 10)).then(() => $('fRecent') && renderRecent());
    $('front').hidden = true;
    results = [];
    const status = {};
    const draw = () => { $('results').innerHTML = `<div class="wd-row wd-small wd-muted" style="margin-bottom:6px"><span class="wd-grow">${Object.entries(status).map(([k, v]) => `${esc(sources[k].label)}: ${esc(v)}`).join(' · ')}</span><a href="#" id="backFront">Back to Discover</a></div>` + renderResults(); };
    await Promise.all([...enabled].map(async (k) => {
      status[k] = 'searching…';
      draw();
      try {
        const list = await sources[k].search(q);
        status[k] = `${list.length} found`;
        for (const b of list) {
          const key = norm(b.title).slice(0, 60) + '|' + norm((b.author || '').split(',')[0]).split(' ').pop();
          const ex = results.find((r) => r.key === key);
          if (ex) ex.alts.push(b); else results.push({ key, main: b, alts: [] });
        }
      } catch { status[k] = 'unavailable'; }
      draw();
    }));
  };
  const SRC_BADGE = { gutenberg: 'wd-badge-blue', standard: 'wd-badge-green', openlibrary: 'wd-badge-amber', archive: '' };
  function renderResults() {
    if (!results.length) return '<div class="wd-empty">No books yet…</div>';
    return sortedResults().map((r, i) => {
      const b = r.main;
      const owned = all.find((x) => [b, ...r.alts].some((c) => c.id === x.sourceId));
      return `<div class="book">${b.cover ? `<img class="cover" src="${esc(b.cover)}" loading="lazy" referrerpolicy="no-referrer" alt="">` : coverHtml(b)}
        <div class="wd-grow" style="min-width:0"><b>${esc(b.title)}</b><div class="wd-small wd-muted">${esc(b.author || 'Unknown author')}${b.year ? ' · ' + esc(b.year) : ''}${b.extra ? ' · ' + esc(b.extra) : ''}</div>
          <div class="wd-row" style="gap:4px;margin-top:4px;flex-wrap:wrap">${[b, ...r.alts].map((x) => `<span class="wd-badge src ${SRC_BADGE[x.source]}">${esc(sources[x.source].label)}</span>`).join('')}</div></div>
        <div class="wd-row" style="flex-direction:column;align-items:stretch;gap:6px">
          <button class="wd-btn wd-btn-primary wd-btn-sm" data-get="${i}" data-read="1">${owned ? 'Open' : 'Read'}</button>
          ${owned ? '' : `<button class="wd-btn wd-btn-sm" data-get="${i}">Download</button>`}
          ${b.page ? `<button class="wd-btn wd-btn-sm wd-btn-ghost" data-page="${esc(b.page)}">Website</button>` : ''}</div></div>`;
    }).join('');
  }
  $('results').addEventListener('click', async (e) => {
    if (e.target.id === 'backFront') { e.preventDefault(); results = []; $('results').innerHTML = ''; $('front').hidden = false; return; }
    const page = e.target.closest('[data-page]');
    if (page) return wd.openUrl(page.dataset.page);
    const btn = e.target.closest('[data-get]');
    if (!btn) return;
    const r = sortedResults()[+btn.dataset.get];
    btn.disabled = true;
    const label = btn.textContent;
    try {
      const book = await download(r, (msg) => (btn.textContent = msg));
      if (btn.dataset.read) openBook(book); else toast(`“${book.title}” added to your library`, 'ok');
    } catch (err) { fail(err); }
    btn.disabled = false;
    btn.textContent = label;
  });
  /** Unpacks a CBR/CB7/CBT (any archive libarchive reads) and saves its pages as a CBZ in Comics/. */
  async function comicToCbz(url, name, onProgress) {
    const blob = await (await fetch(url)).blob();
    const base64 = await ComicArchive.toCbz(blob, onProgress);
    return wd.files.save({ name: name.replace(/\.[^.]+$/, '') + '.cbz', base64, subdir: 'Comics' });
  }

  /** Downloads loose comic pages (or pages inside a CBR on archive.org) and saves them as one CBZ. */
  async function packComic(pages, name, progress) {
    const zip = new JSZip();
    const width = String(pages.length).length;
    let done = 0, next = 0;
    const worker = async () => {
      while (next < pages.length) {
        const i = next++;
        const r = await wd.net.fetch(pages[i], { as: 'base64', maxBytes: 40 * 1024 * 1024, timeout: 90 });
        if (!r.ok || !r.base64) throw new Error(`Page ${i + 1} did not download (HTTP ${r.status})`);
        const ext = (decodeURIComponent(pages[i]).match(/\.(jpe?g|png|webp|gif)$/i) || [, 'jpg'])[1].toLowerCase();
        zip.file(`${String(i + 1).padStart(width, '0')}.${ext}`, r.base64, { base64: true });
        progress(`Page ${++done} of ${pages.length}`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, pages.length) }, worker));
    progress('Saving…');
    const base64 = await zip.generateAsync({ type: 'base64', compression: 'STORE' });
    return wd.files.save({ name, base64, subdir: 'Books' });
  }

  /** Tries each source of a merged result until one yields a downloadable file (EPUB > PDF > TXT). */
  async function download(r, progress, headers) {
    const cands = [r.main, ...r.alts].sort((a, b) => (RANK[a.source] ?? 9) - (RANK[b.source] ?? 9));
    await loadAll();
    const existing = all.find((x) => cands.some((c) => c.id && c.id === x.sourceId));
    if (existing) return existing;
    let lastErr;
    for (const c of cands) {
      try {
        progress('Finding file…');
        const formats = c.formats && c.formats.length ? c.formats : await c.resolve();
        const f = ['epub', 'cbz', 'pdf', 'cbr', 'fb2', 'txt'].map((t) => formats.find((x) => x.type === t)).find(Boolean);
        if (!f) throw new Error('No readable format offered.');
        const safe = `${c.title}${c.author ? ' - ' + c.author.split(',')[0] : ''}`.replace(/[\\/:*?"<>|]/g, '').slice(0, 120);
        const d = f.type === 'cbr'
          ? await (async () => {
            const raw = await wd.net.download(f.url, { name: `${safe}.cbr`, subdir: 'Comics', onProgress: (p) => progress(p.total ? `${Math.round((p.received / p.total) * 100)}%` : wd.ui.formatBytes(p.received)) });
            progress('Unpacking…');
            try { return await comicToCbz((await wd.files.url(raw.path)).url, `${safe}.cbr`, (k) => progress(`Unpacking ${Math.round(k * 100)}%`)); } finally { wd.files.remove(raw.path).catch(() => {}); }
          })()
          : f.pages
          ? await packComic(typeof f.pages === 'function' ? await f.pages() : f.pages, `${safe}.cbz`, progress)
          : await wd.net.download(f.url, { name: `${safe}.${f.type}`, subdir: 'Books', headers, onProgress: (p) => progress(p.total ? `${Math.round((p.received / p.total) * 100)}%` : wd.ui.formatBytes(p.received)) });
        const ext = f.type === 'cbr' ? 'cbz' : f.type;
        const fileInfo = { name: d.name || `${safe}.${ext}`, ext, path: d.path, size: d.size || 0 };
        let m = {};
        try { const url = (await wd.files.url(d.path)).url; const { hash, buf } = await sha256(url); m = buf ? await metaFor(fileInfo, buf) : {}; m.hash = hash; } catch {}
        return books.insert({ ...m, title: c.title || m.title, author: c.author || m.author || '', year: c.year, cover: m.cover || c.cover || null, format: ext, path: d.path, source: c.source, sourceId: c.id, progress: 0, status: 'unread', shelves: [], tags: [], series: c.series || m.series || '', seriesIndex: c.seriesIndex || m.seriesIndex || '' });
      } catch (err) { lastErr = err; }
    }
    throw lastErr || new Error('Could not download this book');
  }

  // ---- OPDS catalogs
  let opdsState = null; // {cat, stack:[url], feed}
  $('odForm').onsubmit = async (e) => {
    e.preventDefault();
    const url = $('odUrl').value.trim();
    const auth = $('odUser').value.trim() ? { user: $('odUser').value.trim(), pass: $('odPass').value } : null;
    $('odOk').disabled = true;
    $('odErr').textContent = 'Checking…';
    try {
      const feed = await Opds.load(url, auth);
      const c = await catalogsDb.insert({ url: feed.url, name: $('odName').value.trim() || feed.title, auth });
      $('dlgOpds').close();
      catSel = c._id;
      opdsState = null;
      renderDiscover();
    } catch (err) { $('odErr').textContent = err.message; }
    $('odOk').disabled = false;
  };
  $('odForm').addEventListener('click', (e) => { if (e.target.value === 'cancel') { e.preventDefault(); $('dlgOpds').close(); } });
  async function openCatalog(cat, url, reset) {
    if (reset || !opdsState || opdsState.cat._id !== cat._id) opdsState = { cat, stack: [], feed: null, items: [] };
    $('opBody').innerHTML = '<div class="wd-muted">Loading…</div>';
    try {
      const feed = await Opds.load(url, cat.auth);
      if (opdsState.feed) opdsState.stack.push(opdsState.feed.url);
      // Sub-pages rarely repeat the search link, so keep the catalog's own.
      if (feed.searchLink) opdsState.search = feed.searchLink; else if (opdsState.search) feed.searchLink = opdsState.search;
      opdsState.feed = feed;
      opdsState.items = feed.entries.slice();
      drawCatalog();
    } catch (err) { $('opBody').innerHTML = `<div class="wd-error">${esc(err.message)}</div>`; }
  }
  function drawCatalog() {
    const { feed, items, cat } = opdsState;
    $('opTitle').textContent = feed.title;
    $('opBack').hidden = !opdsState.stack.length;
    $('opSearch').hidden = !feed.searchLink;
    const nav = items.filter((x) => x.kind === 'nav'), bks = items.filter((x) => x.kind === 'book');
    const bookRow = (b, i) => {
      const acq = b.acquire.filter((a) => a.ext && !a.restricted);
      const why = !acq.length ? (b.acquire.some((a) => a.restricted) ? 'Loan or purchase only' : 'No supported format (EPUB, PDF, CBZ, FB2)') : '';
      return `<div class="book"><div class="cover" data-ocover="${i}">${b.cover && !cat.auth ? `<img class="cover" src="${esc(b.cover)}" loading="lazy" referrerpolicy="no-referrer" style="width:54px;height:80px" alt="">` : '📖'}</div>
        <div class="wd-grow" style="min-width:0"><b>${esc(b.title)}</b><div class="wd-small wd-muted">${esc(b.author || '')}${b.issued ? ' · ' + esc(b.issued) : ''}${b.series ? ` · ${esc(b.series)}${b.seriesIndex ? ' #' + esc(b.seriesIndex) : ''}` : ''}</div>
          ${b.summary ? `<div class="wd-small wd-muted" style="margin-top:4px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(b.summary)}</div>` : ''}
          <div class="wd-row" style="gap:4px;margin-top:4px">${acq.map((a) => `<span class="wd-badge">${esc(a.ext.toUpperCase())}</span>`).join('')}${why ? `<span class="wd-small wd-muted">${why}</span>` : ''}</div></div>
        ${acq.length ? `<button class="wd-btn wd-btn-primary wd-btn-sm" data-oget="${i}">Get</button>` : ''}</div>`;
    };
    $('opBody').innerHTML = `${(feed.groups || []).map((g) => `<div class="h2">${esc(g.title)}${g.more ? ` <a href="#" data-onav="${esc(g.more)}" class="wd-small">more</a>` : ''}</div><div class="results">${g.entries.map((b) => (b.kind === 'nav' ? `<button class="wd-btn" data-onav="${esc(b.href)}">${esc(b.title)}</button>` : bookRow(b, items.push(b) - 1))).join('')}</div>`).join('')}
      ${feed.facets.length ? `<div class="wd-row" style="gap:6px;flex-wrap:wrap;margin-bottom:10px">${feed.facets.map((f) => `<button class="wd-chip" data-onav="${esc(f.href)}">${esc(f.title)}</button>`).join('')}</div>` : ''}
      ${nav.length ? `<div class="results">${nav.map((n) => `<div class="book" data-onav="${esc(n.href)}" style="cursor:pointer"><div class="wd-grow"><b>${esc(n.title)}</b>${n.summary ? `<div class="wd-small wd-muted">${esc(n.summary)}</div>` : ''}</div>${n.count ? `<span class="wd-badge">${esc(n.count)}</span>` : ''}<span>›</span></div>`).join('')}</div>` : ''}
      <div class="results" style="margin-top:8px">${bks.map((b) => bookRow(b, items.indexOf(b))).join('')}</div>
      ${feed.next ? '<div style="text-align:center;margin:14px"><button class="wd-btn" id="opMore">Load more</button></div>' : ''}
      ${!items.length && !(feed.groups || []).length ? '<div class="wd-empty">This section is empty.</div>' : ''}`;
    if (cat.auth) loadAuthCovers();
  }
  async function loadAuthCovers() {
    for (const el of [...document.querySelectorAll('[data-ocover]')].slice(0, 40)) {
      const b = opdsState.items[+el.dataset.ocover];
      if (!b || !b.cover) continue;
      try { const r = await wd.net.fetch(b.cover, { as: 'base64', headers: Opds.authHeader(opdsState.cat.auth), timeout: 20 }); if (r.ok) el.innerHTML = `<img class="cover" src="data:${(r.headers || {})['content-type'] || 'image/jpeg'};base64,${r.base64}" style="width:54px;height:80px" alt="">`; } catch {}
    }
  }
  $('opBody').addEventListener('click', async (e) => {
    const n = e.target.closest('[data-onav]');
    if (n) { e.preventDefault(); return openCatalog(opdsState.cat, n.dataset.onav); }
    if (e.target.id === 'opMore') {
      e.target.disabled = true;
      try { const f = await Opds.load(opdsState.feed.next, opdsState.cat.auth); opdsState.items.push(...f.entries); opdsState.feed.next = f.next; drawCatalog(); } catch (err) { fail(err); }
      return;
    }
    const g = e.target.closest('[data-oget]');
    if (!g) return;
    const b = opdsState.items[+g.dataset.oget];
    const order = ['epub', 'pdf', 'cbz', 'fb2', 'txt', 'html'];
    const acq = b.acquire.filter((a) => a.ext && !a.restricted).sort((x, y) => order.indexOf(x.ext) - order.indexOf(y.ext));
    g.disabled = true;
    try {
      const book = await download({ main: { source: 'opds', id: 'opds:' + (b.id || acq[0].href), title: b.title, author: b.author, year: b.issued, cover: opdsState.cat.auth ? null : b.cover, series: b.series, seriesIndex: b.seriesIndex, formats: acq.map((a) => ({ type: a.ext, url: a.href })) }, alts: [] }, (m) => (g.textContent = m), Opds.authHeader(opdsState.cat.auth));
      toast(`“${book.title}” added to your library`, 'ok');
      g.textContent = 'Open';
      g.disabled = false;
      g.onclick = (ev) => { ev.stopPropagation(); openBook(book); };
      g.removeAttribute('data-oget');
    } catch (err) { fail(err); g.disabled = false; g.textContent = 'Get'; }
  });
  $('opBack').onclick = async () => { const u = opdsState.stack.pop(); if (!u) return; opdsState.feed = null; await openCatalog(opdsState.cat, u); opdsState.stack.pop(); };
  $('opSearch').onsubmit = async (e) => { e.preventDefault(); const q = $('opQ').value.trim(); if (!q) return; try { const u = await Opds.searchUrl(opdsState.feed, q, opdsState.cat.auth); if (u) openCatalog(opdsState.cat, u); } catch (err) { fail(err); } };
  $('opRemove').onclick = async () => { if (!confirm(`Remove the catalog “${opdsState.cat.name}”?`)) return; await catalogsDb.remove(opdsState.cat._id); catSel = 'free'; opdsState = null; renderDiscover(); };

  // ======================================================================= feeds (RSS / Atom / JSON Feed)
  let feedSel = 'all';
  function parseFeed(text, url) {
    const t = text.trim();
    if (t.startsWith('{')) {
      const j = JSON.parse(t);
      if (!j.items) return null;
      return { title: j.title || url, site: j.home_page_url || url, items: j.items.map((i) => ({ guid: String(i.id || i.url), title: i.title || (i.content_text || '').slice(0, 80), link: i.url || i.external_url, date: i.date_published || i.date_modified || '', summary: (i.summary || i.content_text || '').slice(0, 400), content: i.content_html || (i.content_text ? `<p>${esc(i.content_text)}</p>` : ''), image: i.image || i.banner_image || null, author: (i.authors || [i.author || {}])[0]?.name || '' })) };
    }
    const doc = new DOMParser().parseFromString(t, 'application/xml');
    if (doc.querySelector('parsererror')) return null;
    const root = doc.documentElement.localName;
    const kid = (el, n) => [...el.children].find((c) => c.localName === n);
    const kt = (el, n) => (kid(el, n) || {}).textContent || '';
    const strip = (h) => { const d = new DOMParser().parseFromString(h, 'text/html'); return d.body.textContent.replace(/\s+/g, ' ').trim(); };
    const imgOf = (el, html) => {
      const media = [...el.getElementsByTagName('*')].find((x) => (x.localName === 'thumbnail' || x.localName === 'content') && /image|jpe?g|png|webp/.test((x.getAttribute('type') || x.getAttribute('medium') || x.getAttribute('url') || '')));
      if (media) return media.getAttribute('url');
      const enc = kid(el, 'enclosure');
      if (enc && /image/.test(enc.getAttribute('type') || '')) return enc.getAttribute('url');
      const m = (html || '').match(/<img[^>]+src="([^"]+)"/);
      return m ? m[1] : null;
    };
    if (root === 'rss' || root === 'RDF') {
      const ch = doc.getElementsByTagName('channel')[0];
      return { title: kt(ch, 'title'), site: kt(ch, 'link') || url, items: [...doc.getElementsByTagName('item')].map((i) => { const content = kt(i, 'encoded') || kt(i, 'description'); return { guid: kt(i, 'guid') || kt(i, 'link'), title: strip(kt(i, 'title')), link: kt(i, 'link'), date: kt(i, 'pubDate') || kt(i, 'date'), summary: strip(kt(i, 'description')).slice(0, 400), content, image: imgOf(i, content), author: kt(i, 'creator') || kt(i, 'author') }; }) };
    }
    if (root === 'feed') {
      const lk = (el) => { const ls = [...el.children].filter((c) => c.localName === 'link'); return (ls.find((l) => (l.getAttribute('rel') || 'alternate') === 'alternate') || ls[0] || { getAttribute: () => '' }).getAttribute('href'); };
      return { title: kt(doc.documentElement, 'title'), site: lk(doc.documentElement) || url, items: [...doc.getElementsByTagName('entry')].map((e) => { const content = kt(e, 'content') || kt(e, 'summary'); return { guid: kt(e, 'id') || lk(e), title: strip(kt(e, 'title')), link: lk(e), date: kt(e, 'published') || kt(e, 'updated'), summary: strip(kt(e, 'summary') || content).slice(0, 400), content, image: imgOf(e, content), author: kid(e, 'author') ? kt(kid(e, 'author'), 'name') : '' }; }) };
    }
    return null;
  }
  async function discoverFeed(url) {
    if (!/^https?:\/\//.test(url)) url = 'https://' + url;
    const r = await wd.net.fetch(url, { timeout: 25, headers: { Accept: 'application/rss+xml, application/atom+xml, application/feed+json, application/xml, text/html;q=0.8' } });
    if (!r.ok) throw new Error(`The site answered HTTP ${r.status}`);
    const f = parseFeed(r.text, r.url || url);
    if (f) return { url: r.url || url, feed: f };
    const doc = new DOMParser().parseFromString(r.text, 'text/html');
    const l = [...doc.querySelectorAll('link[rel=alternate]')].find((x) => /rss|atom|feed\+json/.test(x.getAttribute('type') || ''));
    if (l) { const u = new URL(l.getAttribute('href'), r.url || url).href; const r2 = await wd.net.fetch(u, { timeout: 25 }); const f2 = r2.ok && parseFeed(r2.text, u); if (f2) return { url: u, feed: f2 }; }
    for (const guess of ['/feed', '/rss', '/feed.xml', '/atom.xml', '/rss.xml', '/index.xml']) {
      try { const u = new URL(guess, r.url || url).href; const r3 = await wd.net.fetch(u, { timeout: 15 }); const f3 = r3.ok && parseFeed(r3.text, u); if (f3) return { url: u, feed: f3 }; } catch {}
    }
    throw new Error('No feed found at that address.');
  }
  async function storeItems(feedId, feedTitle, items) {
    const have = new Set((await arts.find({ feedId })).map((a) => a.guid));
    let n = 0;
    for (const it of items.slice(0, 100)) {
      if (!it.guid || have.has(it.guid)) continue;
      const d = Date.parse(it.date);
      await arts.insert({ feedId, feedTitle, ...it, date: isNaN(d) ? new Date().toISOString() : new Date(d).toISOString(), read: false, fav: false });
      n++;
    }
    return n;
  }
  $('feedForm').onsubmit = async (e) => {
    e.preventDefault();
    const u = $('feedUrl').value.trim();
    if (!u) return;
    const btn = e.submitter || $('feedForm').querySelector('button');
    btn.disabled = true;
    try {
      const { url, feed } = await discoverFeed(u);
      if ((await feedsDb.find({ url })).length) throw new Error('You already follow this feed.');
      const f = await feedsDb.insert({ url, title: feed.title || url, site: feed.site, lastFetched: new Date().toISOString() });
      const n = await storeItems(f._id, f.title, feed.items);
      $('feedUrl').value = '';
      feedSel = f._id;
      toast(`Following ${f.title} · ${n} articles`, 'ok');
      renderFeeds();
    } catch (err) { fail(err); }
    btn.disabled = false;
  };
  async function refreshFeeds(force) {
    const fs = await feedsDb.find();
    const keep = +(await wd.kv.get('feedKeep', '30'));
    let added = 0;
    await Promise.all(fs.map(async (f) => {
      if (!force && f.lastFetched && Date.now() - Date.parse(f.lastFetched) < 30 * 60000) return;
      try {
        const r = await wd.net.fetch(f.url, { timeout: 25 });
        const feed = r.ok && parseFeed(r.text, f.url);
        if (!feed) throw new Error(`HTTP ${r.status}`);
        added += await storeItems(f._id, f.title, feed.items);
        await feedsDb.update(f._id, { lastFetched: new Date().toISOString(), error: null });
      } catch (err) { await feedsDb.update(f._id, { error: err.message, lastFetched: new Date().toISOString() }); }
    }));
    if (keep) {
      // Retention: old articles go, but unread and favourite ones are kept.
      const cutoff = Date.now() - keep * 86400000;
      for (const a of await arts.find({ read: true, fav: false })) if (Date.parse(a.date) < cutoff) await arts.remove(a._id);
    }
    return added;
  }
  async function renderFeeds(refresh) {
    const fs = await feedsDb.find();
    let list = await arts.find();
    const unread = (id) => list.filter((a) => !a.read && (id === 'all' || a.feedId === id)).length;
    $('feedList').innerHTML = `<button data-feed="all" class="${feedSel === 'all' ? 'on' : ''}">📰 All articles<span class="n">${unread('all') || ''}</span></button>` + fs.map((f) => `<button data-feed="${f._id}" class="${feedSel === f._id ? 'on' : ''}" title="${esc(f.error ? 'Last refresh failed: ' + f.error : f.url)}">${f.error ? '⚠️' : '◉'} <span class="wd-ellipsis">${esc(f.title)}</span><span class="n">${unread(f._id) || ''}</span></button>`).join('')
      + (feedSel !== 'all' ? `<button data-unfollow="${feedSel}" style="color:var(--wd-red)">Unfollow this feed</button>` : '');
    const q = norm($('artQ').value);
    const flt = $('artFilter').value;
    list = list.filter((a) => (feedSel === 'all' || a.feedId === feedSel) && (flt !== 'unread' || !a.read) && (flt !== 'fav' || a.fav) && (!q || norm(`${a.title} ${a.summary}`).includes(q))).sort((a, b) => b.date.localeCompare(a.date));
    $('articles').innerHTML = list.slice(0, 300).map((a) => `<div class="art ${a.read ? 'read' : ''}" data-art="${a._id}">${a.image ? `<img src="${esc(a.image)}" loading="lazy" referrerpolicy="no-referrer" alt="" onerror="this.remove()">` : ''}
      <div style="flex:1;min-width:0"><div class="t">${esc(a.title)}</div><div class="wd-small wd-muted">${esc(a.feedTitle || '')} · ${new Date(a.date).toLocaleDateString()}${a.author ? ' · ' + esc(a.author) : ''}</div><div class="wd-small wd-muted" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(a.summary)}</div></div>
      <button class="wd-btn wd-btn-sm wd-btn-ghost" data-fav="${a._id}" title="Favorite">${a.fav ? '♥' : '♡'}</button></div>`).join('') || `<div class="wd-empty"><div class="wd-empty-icon">📰</div>${fs.length ? 'No articles here.' : 'Follow blogs, newsletters and news sites. Paste a site address and the feed is found for you.'}</div>`;
    if (refresh && fs.length) { const n = await refreshFeeds(false); if (n) renderFeeds(); }
  }
  $('feedList').onclick = async (e) => {
    const u = e.target.closest('[data-unfollow]');
    if (u) { if (!confirm('Unfollow this feed and delete its articles (favorites too)?')) return; await feedsDb.remove(u.dataset.unfollow); await arts.removeWhere({ feedId: u.dataset.unfollow }); feedSel = 'all'; return renderFeeds(); }
    const b = e.target.closest('[data-feed]');
    if (b) { feedSel = b.dataset.feed; renderFeeds(); }
  };
  $('artQ').oninput = () => renderFeeds();
  $('artFilter').onchange = () => renderFeeds();
  $('feedRefresh').onclick = async () => { $('feedRefresh').disabled = true; const n = await refreshFeeds(true); $('feedRefresh').disabled = false; toast(`${n} new article${n === 1 ? '' : 's'}`, 'ok'); renderFeeds(); };
  $('markAll').onclick = async () => { for (const a of await arts.find({ read: false })) if (feedSel === 'all' || a.feedId === feedSel) await arts.update(a._id, { read: true }); renderFeeds(); };
  $('feedKeep').onchange = () => wd.kv.set('feedKeep', $('feedKeep').value);
  $('feedOpml').onclick = async () => {
    try {
      const [f] = await wd.files.pick({ extensions: ['opml', 'xml'] });
      if (!f) return;
      const doc = new DOMParser().parseFromString(await (await fetch((await wd.files.url(f.path)).url)).text(), 'application/xml');
      const outs = [...doc.getElementsByTagName('outline')].filter((o) => o.getAttribute('xmlUrl'));
      let n = 0;
      for (const o of outs) {
        const url = o.getAttribute('xmlUrl');
        if ((await feedsDb.find({ url })).length) continue;
        await feedsDb.insert({ url, title: o.getAttribute('title') || o.getAttribute('text') || url, site: o.getAttribute('htmlUrl') || url, lastFetched: null });
        n++;
      }
      toast(`Imported ${n} feeds — fetching articles…`, 'ok');
      await refreshFeeds(true);
      renderFeeds();
    } catch (err) { fail(err); }
  };
  /** Readability-lite: the element holding the most paragraph text. */
  function extractArticle(html, base) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style,nav,header,footer,aside,form,iframe,noscript,[role=navigation],[aria-hidden=true],.comments,#comments,.share,.social,.newsletter,.related,.advert,.ad').forEach((x) => x.remove());
    const cand = doc.querySelector('article') || doc.querySelector('[itemprop=articleBody]') || doc.querySelector('main');
    let best = cand, bestScore = cand ? cand.querySelectorAll('p').length * 40 + cand.textContent.length / 50 : 0;
    for (const el of doc.querySelectorAll('div,section')) {
      const ps = [...el.children].filter((c) => c.tagName === 'P');
      const score = ps.reduce((s, p) => s + Math.min(p.textContent.length, 600), 0);
      if (score > bestScore) { best = el; bestScore = score; }
    }
    const og = (p) => (doc.querySelector(`meta[property="${p}"]`) || {}).content;
    return { html: best ? best.innerHTML : '', image: og && og('og:image') };
  }
  $('articles').addEventListener('click', async (e) => {
    const f = e.target.closest('[data-fav]');
    if (f) { e.stopPropagation(); const a = await arts.get(f.dataset.fav); await arts.update(a._id, { fav: !a.fav }); return renderFeeds(); }
    const row = e.target.closest('[data-art]');
    if (!row) return;
    let a = await arts.get(row.dataset.art);
    const textLen = (a.content || '').replace(/<[^>]+>/g, '').length;
    if (textLen < 1200 && a.link) {
      row.style.opacity = 0.5;
      try {
        const r = await wd.net.fetch(a.link, { timeout: 25 });
        if (r.ok) { const x = extractArticle(r.text, a.link); if (x.html.replace(/<[^>]+>/g, '').length > textLen) { a.content = x.html; await arts.update(a._id, { content: a.content, image: a.image || x.image || null }); } }
      } catch {}
      row.style.opacity = 1;
    }
    await arts.update(a._id, { read: true });
    R.open({ _id: 'art:' + a._id, artId: a._id, format: 'article', title: a.title, author: a.feedTitle, link: a.link, content: `<h1>${esc(a.title)}</h1><p style="opacity:.7;font-size:.85em">${esc(a.feedTitle || '')} · ${new Date(a.date).toLocaleString()}${a.link ? ` · <a href="${esc(a.link)}">Original</a>` : ''}</p>${a.content || `<p>${esc(a.summary)}</p>`}`, progress: 0, read: true });
  });

  // ======================================================================= workbench
  let wbType = 'highlight', wbColor = '';
  $('wbTabs').onclick = (e) => { const b = e.target.closest('[data-wb]'); if (!b) return; wbType = b.dataset.wb; document.querySelectorAll('#wbTabs [data-wb]').forEach((x) => x.setAttribute('aria-selected', String(x === b))); renderWorkbench(); };
  $('wbColors').innerHTML = `<span class="dot on" data-wbc="" title="All colours" style="background:conic-gradient(${Object.values(R.COLORS).join(',')})"></span>` + Object.entries(R.COLORS).map(([k, c]) => `<span class="dot" data-wbc="${k}" title="${k}" style="background:${c}"></span>`).join('');
  $('wbColors').onclick = (e) => { const d = e.target.closest('[data-wbc]'); if (!d) return; wbColor = d.dataset.wbc; $('wbColors').querySelectorAll('.dot').forEach((x) => x.classList.toggle('on', x === d)); renderWorkbench(); };
  $('wbQ').oninput = () => renderWorkbench();
  $('wbBook').onchange = () => renderWorkbench();
  async function renderWorkbench() {
    await loadAll();
    const list = await annots.find();
    const bookIds = [...new Set(list.map((a) => a.bookId))];
    const cur = $('wbBook').value;
    $('wbBook').innerHTML = `<option value="">All books</option>${bookIds.map((id) => { const a = list.find((x) => x.bookId === id); return `<option value="${esc(id)}" ${id === cur ? 'selected' : ''}>${esc(a.bookTitle || 'Untitled')}</option>`; }).join('')}`;
    $('wbColors').hidden = wbType === 'vocab' || wbType === 'bookmark';
    $('wbExport').textContent = wbType === 'vocab' ? 'Export vocabulary' : 'Export Markdown';
    const q = norm($('wbQ').value);
    if (wbType === 'vocab') {
      const words = (await vocab.find()).filter((w) => !q || norm(`${w.word} ${w.definition}`).includes(q)).sort((a, b) => a.word.localeCompare(b.word));
      const due = words.filter((w) => !w.due || Date.parse(w.due) <= Date.now());
      $('wbList').innerHTML = `${words.length ? `<div class="wd-row" style="margin-bottom:10px"><span class="wd-muted wd-small wd-grow">${words.length} words · ${due.length} due for review</span>${due.length ? '<button class="wd-btn wd-btn-primary wd-btn-sm" id="review">Review now</button>' : ''}</div>` : ''}`
        + words.map((w) => `<div class="hl-card" style="--c:var(--wd-accent)"><b>${esc(w.word)}</b> <span class="wd-muted">${esc(w.phonetic || '')}</span><div style="margin-top:4px">${esc(w.definition)}</div><div class="meta">${esc(w.bookTitle || '')}${w.reps ? ` · reviewed ${w.reps}× · next ${new Date(w.due).toLocaleDateString()}` : ''}<span class="wd-spacer"></span><a href="#" data-vdel="${w._id}">Delete</a></div></div>`).join('')
        || '<div class="wd-empty"><div class="wd-empty-icon">🔤</div>Select a word while reading and choose Define → Save word.</div>';
      return;
    }
    const items = list.filter((a) => (wbType === 'note' ? a.type === 'highlight' && a.note : a.type === wbType) && (!$('wbBook').value || a.bookId === $('wbBook').value) && (!wbColor || wbType !== 'highlight' && wbType !== 'note' || a.color === wbColor) && (!q || norm(`${a.text} ${a.note} ${a.bookTitle}`).includes(q))).sort((a, b) => b._createdAt.localeCompare(a._createdAt));
    $('wbList').innerHTML = items.map((a) => `<div class="hl-card" style="--c:${a.type === 'bookmark' ? 'var(--wd-accent)' : R.COLORS[a.color] || R.COLORS.yellow}">
        ${a.type === 'bookmark' ? `<b>🔖 ${esc(a.chapter || 'Bookmark')}</b>${a.text ? `<div class="wd-small wd-muted" style="margin-top:4px">${esc(a.text)}</div>` : ''}` : `<q>${esc(a.text)}</q>`}
        ${a.note ? `<div class="note">${esc(a.note)}</div>` : ''}
        <div class="meta"><b>${esc(a.bookTitle || '')}</b>${a.chapter && a.type !== 'bookmark' ? ` · ${esc(a.chapter)}` : ''} · ${new Date(a._createdAt).toLocaleDateString()}<span class="wd-spacer"></span>
          <a href="#" data-wgo="${a._id}">Open</a>${a.type === 'highlight' ? ` · <a href="#" data-wnote="${a._id}">${a.note ? 'Edit note' : 'Add note'}</a> · <a href="#" data-wcard="${a._id}">Card</a>` : ''} · <a href="#" data-wdel="${a._id}">Delete</a></div></div>`).join('')
      || `<div class="wd-empty"><div class="wd-empty-icon">✎</div>${wbType === 'bookmark' ? 'Bookmarks you add while reading appear here.' : 'Highlights and notes from all your books gather here. Select text while reading to start.'}</div>`;
  }
  let wbNote = null;
  $('wbList').addEventListener('click', async (e) => {
    const t = e.target.closest('a,button');
    if (!t) return;
    e.preventDefault();
    if (t.id === 'review') return review();
    if (t.dataset.vdel) { await vocab.remove(t.dataset.vdel); return renderWorkbench(); }
    const id = t.dataset.wgo || t.dataset.wnote || t.dataset.wcard || t.dataset.wdel;
    const a = id && (await annots.get(id));
    if (!a) return;
    if (t.dataset.wdel) { if (confirm('Delete this?')) { await annots.remove(a._id); renderWorkbench(); } return; }
    if (t.dataset.wcard) return openCard({ text: a.text, book: { title: a.bookTitle, author: a.author }, chapter: a.chapter, color: a.color });
    if (t.dataset.wnote) { wbNote = a; $('ntQuote').textContent = a.text.slice(0, 300); $('ntText').value = a.note || ''; $('ntDelete').hidden = true; $('dlgNote').showModal(); return; }
    if (t.dataset.wgo) {
      if (a.bookId.startsWith('art:')) { const art = await arts.get(a.bookId.slice(4)); if (!art) return toast('That article is no longer stored.', 'error'); $('articles').innerHTML = `<div data-art="${art._id}"></div>`; return $('articles').firstChild.click(); }
      const b = all.find((x) => x._id === a.bookId);
      if (!b) return toast('That book is no longer in your library.', 'error');
      openBook(b, a.loc);
    }
  });
  // Notes edited from the workbench (the reader handles its own).
  $('ntSave').addEventListener('click', async () => { if (!wbNote || !$('reader').hidden) return; await annots.update(wbNote._id, { note: $('ntText').value.trim() }); wbNote = null; $('dlgNote').close(); renderWorkbench(); }, true);
  $('ntCancel').addEventListener('click', () => { wbNote = null; }, true);

  // ---- vocabulary review (SM-2)
  async function review() {
    const due = (await vocab.find()).filter((w) => !w.due || Date.parse(w.due) <= Date.now()).sort(() => Math.random() - 0.5);
    let i = 0;
    const card = () => {
      const w = due[i];
      if (!w) { $('wbList').innerHTML = '<div class="wd-empty"><div class="wd-empty-icon">🎉</div>All caught up.</div>'; setTimeout(renderWorkbench, 1500); return; }
      $('wbList').innerHTML = `<div class="wd-card" style="max-width:520px;margin:20px auto;text-align:center;padding:28px"><div class="wd-small wd-muted">${i + 1} / ${due.length}</div><div style="font:600 30px Georgia,serif;margin:16px 0">${esc(w.word)}</div><div id="ans" hidden><div class="wd-muted">${esc(w.phonetic || '')}</div>${(w.meanings || [{ pos: '', defs: [w.definition] }]).map((m) => `<p><i class="wd-muted">${esc(m.pos || '')}</i> ${esc(m.defs.join('; '))}</p>`).join('')}</div>
        <div id="revBtns" style="margin-top:16px"><button class="wd-btn wd-btn-primary" id="show">Show meaning</button></div></div>`;
      $('show').onclick = () => {
        $('ans').hidden = false;
        $('revBtns').innerHTML = [['Again', 0], ['Hard', 3], ['Good', 4], ['Easy', 5]].map(([l, g]) => `<button class="wd-btn" data-g="${g}">${l}</button>`).join(' ');
        $('revBtns').onclick = async (e) => {
          const g = +e.target.dataset.g;
          if (isNaN(g)) return;
          let { interval = 0, ease = 2.5, reps = 0 } = w;
          if (g < 3) { reps = 0; interval = 1; } else { reps++; interval = reps === 1 ? 1 : reps === 2 ? 6 : Math.round(interval * ease); }
          ease = Math.max(1.3, ease + (0.1 - (5 - g) * (0.08 + (5 - g) * 0.02)));
          await vocab.update(w._id, { interval, ease, reps, due: new Date(Date.now() + interval * 86400000).toISOString() });
          i++;
          card();
        };
      };
    };
    card();
  }

  // ---- Markdown export (Obsidian / Logseq style: YAML front matter, grouped by chapter)
  async function exportMarkdown(ids) {
    const list = await annots.find();
    await loadAll();
    const style = await wd.kv.get('mdStyle', 'obsidian');
    ids = ids || [...new Set(list.map((a) => a.bookId))];
    let n = 0;
    for (const id of ids) {
      const notes = list.filter((a) => a.bookId === id && a.type !== 'bookmark').sort((a, b) => (a.pct || 0) - (b.pct || 0));
      if (!notes.length) continue;
      const b = all.find((x) => x._id === id) || { title: notes[0].bookTitle, author: notes[0].author };
      const yaml = ['---', `title: "${(b.title || '').replace(/"/g, '\\"')}"`, `author: "${(b.author || '').replace(/"/g, '\\"')}"`, b.series ? `series: "${b.series}"` : null, `highlights: ${notes.length}`, `exported: ${today()}`, `tags: [books${(b.tags || []).map((t) => ', ' + t.replace(/\s+/g, '-')).join('')}]`, '---', ''].filter((x) => x != null).join('\n');
      let md = `${yaml}# ${b.title}\n${b.author ? `*${b.author}*\n` : ''}\n`;
      let chap = null;
      for (const a of notes) {
        if ((a.chapter || '') !== chap) { chap = a.chapter || ''; if (chap) md += `\n## ${chap}\n\n`; }
        if (style === 'logseq') md += `- ${a.text.replace(/\n+/g, ' ')} #${a.color || 'yellow'}\n${a.note ? `  - ${a.note.replace(/\n/g, '\n    ')}\n` : ''}`;
        else md += `> ${a.text.replace(/\n+/g, '\n> ')}\n${a.note ? `\n${a.note}\n` : ''}\n<small>${a.color || 'yellow'}${a.pct != null ? ` · ${Math.round(a.pct * 100)}%` : ''}</small>\n\n`;
      }
      await wd.files.save({ name: `${(b.title || 'Book').replace(/[\\/:*?"<>|]/g, '').slice(0, 100)}.md`, text: md, subdir: 'Highlights', overwrite: true });
      n++;
    }
    toast(n ? `Exported ${n} book${n === 1 ? '' : 's'} to Highlights/ as Markdown` : 'Nothing to export yet', n ? 'ok' : undefined);
  }
  async function exportVocab() {
    const words = (await vocab.find()).sort((a, b) => a.word.localeCompare(b.word));
    if (!words.length) return toast('No saved words yet');
    const md = `---\ntitle: Vocabulary\nexported: ${today()}\ntags: [vocabulary, flashcards]\n---\n# Vocabulary\n\n${words.map((w) => `${w.word}${w.phonetic ? ` (${w.phonetic})` : ''}::${w.definition.replace(/\n/g, ' ')}${w.bookTitle ? ` — *${w.bookTitle}*` : ''}`).join('\n')}\n`;
    await wd.files.save({ name: 'Vocabulary.md', text: md, subdir: 'Highlights', overwrite: true });
    toast('Exported vocabulary (word::definition flashcards) to Highlights/', 'ok');
  }
  $('wbExport').onclick = (e) => {
    if (wbType === 'vocab') return exportVocab();
    const r = e.target.getBoundingClientRect();
    menu([
      [$('wbBook').value ? 'Export this book' : 'Export all books', () => exportMarkdown($('wbBook').value ? [$('wbBook').value] : null)],
      ['Style: Obsidian (quotes)', () => wd.kv.set('mdStyle', 'obsidian').then(() => toast('Markdown style: Obsidian'))],
      ['Style: Logseq (outline)', () => wd.kv.set('mdStyle', 'logseq').then(() => toast('Markdown style: Logseq'))],
      ['Open the Highlights folder', async () => wd.files.openFolder ? wd.files.openFolder((await wd.files.downloadsDir()) + '/Highlights').catch(fail) : null],
    ], r);
  };

  // ---- share card
  let cardData = null;
  function openCard(c) { cardData = c; drawCard(); $('dlgCard').showModal(); }
  function drawCard() {
    const c = $('cdCanvas');
    const story = $('cdSize').value === 'story';
    c.width = 1080; c.height = story ? 1920 : 1080;
    const g = c.getContext('2d');
    const accent = R.COLORS[cardData.color] || R.COLORS.yellow;
    const th = { dark: ['#141414', '#f2efe9', '#9a958d'], sepia: ['#f4ecd8', '#4a3a2c', '#8b7660'], light: ['#ffffff', '#1c1c1c', '#777'], tinted: [accent, '#1b1b1b', 'rgba(0,0,0,.6)'] }[$('cdTheme').value];
    g.fillStyle = th[0]; g.fillRect(0, 0, c.width, c.height);
    if ($('cdTheme').value !== 'tinted') { g.fillStyle = accent; g.fillRect(90, 120, 14, 120); }
    g.fillStyle = th[1];
    g.font = '160px Georgia, serif';
    g.fillText('“', 120, story ? 420 : 300);
    let size = 54;
    const text = cardData.text.length > 600 ? cardData.text.slice(0, 600) + '…' : cardData.text;
    const maxH = (story ? 1300 : 640), W = c.width - 240;
    const wrapLines = (s) => { g.font = `${size}px Georgia, serif`; const out = []; let line = ''; for (const w of s.split(/\s+/)) { const t = line ? line + ' ' + w : w; if (g.measureText(t).width > W && line) { out.push(line); line = w; } else line = t; } if (line) out.push(line); return out; };
    let lines = wrapLines(text);
    while (lines.length * size * 1.4 > maxH && size > 24) { size -= 3; lines = wrapLines(text); }
    let y = (story ? 520 : 360) + Math.max(0, (maxH - lines.length * size * 1.4) / 2);
    g.fillStyle = th[1];
    for (const l of lines) { g.fillText(l, 120, y); y += size * 1.4; }
    g.fillStyle = th[2];
    g.font = '600 34px -apple-system, Segoe UI, sans-serif';
    g.fillText((cardData.book.title || '').slice(0, 48), 120, c.height - 150);
    g.font = '30px -apple-system, Segoe UI, sans-serif';
    g.fillText([cardData.book.author, cardData.chapter].filter(Boolean).join(' · ').slice(0, 60), 120, c.height - 100);
  }
  $('cdSize').onchange = drawCard;
  $('cdTheme').onchange = drawCard;
  $('cdClose').onclick = () => $('dlgCard').close();
  $('cdSave').onclick = async () => {
    const blob = await new Promise((r) => $('cdCanvas').toBlob(r, 'image/png'));
    try { const r = await wd.files.save({ name: `${(cardData.book.title || 'Quote').replace(/[\\/:*?"<>|]/g, '').slice(0, 60)} quote.png`, blob, subdir: 'Cards' }); toast(`Saved ${r.name}`, 'ok'); } catch (e) { fail(e); }
  };
  $('cdCopy').onclick = async () => {
    try { const blob = await new Promise((r) => $('cdCanvas').toBlob(r, 'image/png')); await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); toast('Image copied', 'ok'); } catch { toast('Copying images is not available here — use Save PNG.', 'error'); }
  };

  // ======================================================================= stats
  async function renderStats() {
    await loadAll();
    const daily = await wd.kv.get('daily', {});
    const goals = await wd.kv.get('goals', { daily: 20, year: 12, remind: false });
    const list = await annots.find();
    const words = await vocab.find();
    const days = Object.keys(daily).filter((d) => daily[d] >= 60).sort();
    // streaks
    const dayMs = 86400000;
    const key = (t) => new Date(t).toLocaleDateString('en-CA');
    // Today counts once you've read a minute; until then the streak runs to yesterday.
    let cur = 0, t = Date.now();
    if (!(daily[key(t)] >= 60)) t -= dayMs;
    while (daily[key(t)] >= 60) { cur++; t -= dayMs; }
    let longest = 0, run = 0, prev = null;
    for (const d of days) { run = prev && Date.parse(d) - Date.parse(prev) <= dayMs * 1.5 ? run + 1 : 1; longest = Math.max(longest, run); prev = d; }
    const total = Object.values(daily).reduce((a, b) => a + b, 0);
    const year = new Date().getFullYear();
    const finishedYear = all.filter((b) => b.finishedAt && new Date(b.finishedAt).getFullYear() === year).length;
    const todaySec = daily[today()] || 0;
    // 12-week heatmap (columns = weeks, rows = weekday)
    const start = new Date(); start.setDate(start.getDate() - 83 - start.getDay());
    const cells = [];
    for (let i = 0; i < 84 + new Date().getDay() + 1; i++) { const d = new Date(start.getTime() + i * dayMs); const s = daily[key(d)] || 0; const lvl = s === 0 ? 0 : s < 600 ? 1 : s < 1800 ? 2 : s < 3600 ? 3 : 4; cells.push(`<i title="${key(d)}: ${fmtDur(s)}" style="${lvl ? `background:rgba(74,222,128,${0.2 + lvl * 0.2})` : ''}"></i>`); }
    const top = all.filter((b) => b.readSeconds).sort((a, b) => b.readSeconds - a.readSeconds).slice(0, 6);
    const achievements = [
      [total >= 3600, '⏱ First hour'], [total >= 36000, '📚 Ten hours'], [all.some((b) => b.status === 'finished'), '🏁 First book finished'],
      [finishedYear >= 5, '🔥 Five this year'], [longest >= 7, '📅 Week-long streak'], [longest >= 30, '🗓 Month-long streak'],
      [list.filter((a) => a.type === 'highlight').length >= 50, '✎ 50 highlights'], [words.length >= 25, '🔤 25 words saved'],
    ];
    $('stats').innerHTML = `<div class="stat-tiles">
        <div class="tile"><b>${fmtDur(todaySec)}</b><span>today${goals.daily ? ` of ${goals.daily} min` : ''}</span>${goals.daily ? `<div class="goal"><div style="width:${Math.min(100, (todaySec / 60 / goals.daily) * 100)}%"></div></div>` : ''}</div>
        <div class="tile"><b>${finishedYear}${goals.year ? ` / ${goals.year}` : ''}</b><span>books finished in ${year}</span>${goals.year ? `<div class="goal"><div style="width:${Math.min(100, (finishedYear / goals.year) * 100)}%"></div></div>` : ''}</div>
        <div class="tile"><b>${cur} day${cur === 1 ? '' : 's'}</b><span>current streak · longest ${longest}</span></div>
        <div class="tile"><b>${fmtDur(total)}</b><span>total reading time</span></div>
        <div class="tile"><b>${all.filter((b) => b.status === 'finished').length}</b><span>books finished, all time</span></div>
        <div class="tile"><b>${list.filter((a) => a.type === 'highlight').length}</b><span>highlights · ${words.length} words saved</span></div>
      </div>
      <div class="wd-row" style="align-items:flex-start;gap:24px;flex-wrap:wrap">
        <div><div class="h2">Last 12 weeks</div><div class="heat">${cells.join('')}</div></div>
        <div style="flex:1;min-width:240px"><div class="h2">Most read</div>${top.map((b) => `<div class="wd-row" style="gap:8px;margin-bottom:6px"><span class="wd-grow wd-ellipsis">${esc(b.title)}</span><span class="wd-small wd-muted">${fmtDur(b.readSeconds)}</span></div>`).join('') || '<span class="wd-muted wd-small">Reading time is counted while a book is open and you are active.</span>'}</div>
      </div>
      <div class="h2">Achievements</div><div class="wd-row" style="gap:6px;flex-wrap:wrap">${achievements.map(([ok, l]) => `<span class="wd-chip" style="${ok ? '' : 'opacity:.35'}">${l}</span>`).join('')}</div>
      <div style="margin-top:18px" class="wd-row"><button class="wd-btn" id="goalsBtn">Reading goals…</button></div>`;
    $('goalsBtn').onclick = () => { $('glDaily').value = goals.daily || 0; $('glYear').value = goals.year || 0; $('glRemind').checked = !!goals.remind; $('dlgGoals').showModal(); };
  }
  $('glCancel').onclick = () => $('dlgGoals').close();
  $('glSave').onclick = async () => { await wd.kv.set('goals', { daily: +$('glDaily').value || 0, year: +$('glYear').value || 0, remind: $('glRemind').checked }); $('dlgGoals').close(); renderStats(); };
  async function reminder() {
    const goals = await wd.kv.get('goals', {});
    if (!goals.remind || new Date().getHours() < 20) return;
    const daily = await wd.kv.get('daily', {});
    if ((daily[today()] || 0) >= 60 || (await wd.kv.get('remindedOn', '')) === today()) return;
    await wd.kv.set('remindedOn', today());
    wd.notify && wd.notify('Time to read', goals.daily ? `${goals.daily} minutes keeps your streak going.` : 'A few pages keep your streak going.').catch(() => {});
  }

  // ======================================================================= start
  (async () => {
    $('libSort').value = await wd.kv.get('libSort', 'read');
    $('libView').value = await wd.kv.get('libView', 'grid');
    $('feedKeep').value = await wd.kv.get('feedKeep', '30');
    await loadAll();
    showTab(all.length ? 'library' : 'discover');
    reminder();
    setInterval(reminder, 15 * 60000);
  })();
})();
