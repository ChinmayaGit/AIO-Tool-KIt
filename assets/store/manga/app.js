(() => {
  const wd = window.webdeck;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);
  const toast = (m, k) => wd.ui.toast(m, k);
  const fail = (e) => toast(e.message || String(e), 'error');
  const S = window.MangaSources;
  const mangaDb = wd.db.collection('manga');
  const chDb = wd.db.collection('chapters');
  const serversDb = wd.db.collection('servers');
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const numF = (c) => { const n = parseFloat(c.num); return isNaN(n) ? 1e9 : n; };
  const chLabel = (c) => `${c.vol ? `Vol. ${c.vol} ` : ''}${c.num ? `Ch. ${c.num}` : 'Oneshot'}${c.title ? ` — ${c.title}` : ''}`;
  const ago = (d) => { const s = (Date.now() - Date.parse(d)) / 1000; return s < 3600 ? `${Math.max(1, Math.round(s / 60))} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : s < 86400 * 30 ? `${Math.round(s / 86400)} d ago` : new Date(d).toLocaleDateString(); };
  const LANGS = { en: 'English', es: 'Spanish', 'es-la': 'Spanish (LatAm)', 'pt-br': 'Portuguese (BR)', fr: 'French', de: 'German', it: 'Italian', ru: 'Russian', id: 'Indonesian', vi: 'Vietnamese', tr: 'Turkish', pl: 'Polish', ar: 'Arabic', th: 'Thai', ja: 'Japanese', ko: 'Korean', zh: 'Chinese', uk: 'Ukrainian' };
  const DEFAULTS = { lang: 'en', ratings: ['safe', 'suggestive'], dataSaver: false, autoCheck: true, delAfterRead: false, reader: { mode: 'rtl', double: false, fit: 'screen', bg: '#000000', gaps: false, width: 800, preload: 4 } };
  let settings = JSON.parse(JSON.stringify(DEFAULTS));
  let servers = [];
  let suwaSrc = {}; // Suwayomi server id → its installed extension sources (cached so lookups stay synchronous)
  let cats = [];
  let tab = 'library';

  // ======================================================================= sources
  function sourceOf(id) {
    if (id === 'mangadex') return S.mangadex;
    if (id === 'local') return S.local;
    if (id === 'archive') return S.archive;
    if (id && id.startsWith('komga:')) { const s = servers.find((x) => 'komga:' + x._id === id); if (s) return S.komga(s); }
    if (id && id.startsWith('suwa:')) {
      const rest = id.slice(5), cut = rest.lastIndexOf(':');
      const sv = rest.slice(0, cut), srcId = rest.slice(cut + 1);
      const s = servers.find((x) => x._id === sv);
      if (s) return S.suwayomi(s).source(srcId, (suwaSrc[sv] || []).find((x) => String(x.id) === srcId) || {});
    }
    throw new Error('That source is no longer set up.');
  }
  const sourceName = (id) => { try { return sourceOf(id).name; } catch { return 'Removed source'; } };
  // Covers that need sign-in (Komga) are fetched once and kept as data URLs.
  const coverCache = new Map();
  async function coverSrc(m) {
    if (!m.cover) return null;
    if (typeof m.cover === 'string') return m.cover;
    const path = m.cover.komga || m.cover.path;
    if (path) {
      const key = m.source + path;
      if (!coverCache.has(key)) coverCache.set(key, Promise.resolve().then(() => sourceOf(m.source).img(path)).catch(() => null));
      return coverCache.get(key);
    }
    return null;
  }
  const coverTag = (m, attrs = '') => (typeof m.cover === 'string' ? `<img src="${esc(m.cover)}" loading="lazy" referrerpolicy="no-referrer" alt="" ${attrs}>` : m.cover ? `<img data-lazycover="${esc(JSON.stringify({ s: m.source, c: m.cover }))}" alt="" ${attrs}>` : '📖');
  function hydrateCovers(root) {
    root.querySelectorAll('img[data-lazycover]').forEach(async (im) => { const d = JSON.parse(im.dataset.lazycover); im.removeAttribute('data-lazycover'); const u = await coverSrc({ source: d.s, cover: d.c }); if (u) im.src = u; });
  }

  // ======================================================================= tabs
  $('tabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) showTab(b.dataset.tab); };
  function showTab(t) {
    tab = t;
    document.querySelectorAll('#tabs [data-tab]').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.tab === t)));
    for (const id of ['library', 'updates', 'history', 'browse', 'more']) $(id).hidden = id !== t;
    if (t === 'library') renderLibrary();
    if (t === 'updates') renderUpdates();
    if (t === 'history') renderHistory();
    if (t === 'browse') initBrowse();
    if (t === 'more') renderMore();
  }

  // ======================================================================= data helpers
  async function getManga(source, sid, base = {}) {
    const ex = (await mangaDb.find({ source, sid }))[0];
    if (ex) return ex;
    return mangaDb.insert({ source, sid, title: base.title || 'Untitled', cover: base.cover || null, author: base.author || '', status: base.status || '', inLibrary: false, categories: [] });
  }
  async function chaptersOf(m) { return (await chDb.find({ mangaId: m._id })).sort((a, b) => numF(a) - numF(b) || String(a.vol).localeCompare(String(b.vol), undefined, { numeric: true }) || (a.date || '').localeCompare(b.date || '')); }
  /** Pulls the chapter list from the source and merges it with what we store (read marks, downloads). */
  async function syncChapters(m, { quiet } = {}) {
    if (m.source === 'local') return 0;
    const src = sourceOf(m.source);
    const remote = await src.chapters(m.sid, settings);
    const have = new Map((await chDb.find({ mangaId: m._id })).map((c) => [c.sid, c]));
    const first = !m.lastChecked;
    let added = 0;
    const now = new Date().toISOString();
    for (const c of remote) {
      const ex = have.get(c.sid);
      if (ex) {
        const patch = {};
        for (const k of ['num', 'vol', 'title', 'group', 'pages', 'external']) if (c[k] !== undefined && c[k] !== ex[k]) patch[k] = c[k];
        if (c.remoteRead && c.remoteRead.completed && !ex.read) patch.read = true;
        if (Object.keys(patch).length) await chDb.update(ex._id, patch);
        have.delete(c.sid);
      } else {
        await chDb.insert({ mangaId: m._id, ...c, read: !!(c.remoteRead && c.remoteRead.completed), lastPage: c.remoteRead ? c.remoteRead.page - 1 : 0, bookmark: false, isNew: !first, fetchedAt: now });
        added++;
      }
    }
    // Chapters removed at the source disappear unless downloaded.
    for (const c of have.values()) if (!c.downloaded) await chDb.remove(c._id);
    const latest = remote.reduce((a, c) => (c.date && c.date > a ? c.date : a), m.latestAt || '');
    await mangaDb.update(m._id, { lastChecked: now, latestAt: latest });
    m.lastChecked = now; m.latestAt = latest;
    if (!quiet && added && !first) toast(`${added} new chapter${added === 1 ? '' : 's'}`, 'ok');
    return first ? 0 : added;
  }

  // ======================================================================= library
  let catSel = 'all';
  async function renderLibrary() {
    const [list, chs] = await Promise.all([mangaDb.find({ inLibrary: true }), chDb.find()]);
    const by = {};
    for (const c of chs) (by[c.mangaId] ||= []).push(c);
    const stat = (m) => { const cs = by[m._id] || []; return { unread: cs.filter((c) => !c.read && !c.external).length, dl: cs.filter((c) => c.downloaded).length, started: cs.some((c) => c.read || c.lastPage), total: cs.length }; };
    const inCat = (m) => catSel === 'all' || (catSel === 'none' ? !(m.categories || []).length : (m.categories || []).includes(catSel));
    $('cats').innerHTML = [['all', 'All', list.length], ...cats.map((c) => [c.id, c.name, list.filter((m) => (m.categories || []).includes(c.id)).length]), ...(cats.length ? [['none', 'Uncategorized', list.filter((m) => !(m.categories || []).length).length]] : [])].map(([id, n, k]) => `<button class="chip ${catSel === id ? 'on' : ''}" data-cat="${esc(id)}">${esc(n)}<span class="n">${k}</span></button>`).join('') + '<button class="chip" id="editCats" title="Edit categories">✎</button>';
    const q = $('libQ').value.toLowerCase();
    const f = $('libFilter').value;
    let items = list.filter((m) => inCat(m) && (!q || `${m.title} ${m.author}`.toLowerCase().includes(q)));
    items = items.filter((m) => { const s = stat(m); return !f || (f === 'unread' && s.unread) || (f === 'downloaded' && s.dl) || (f === 'started' && s.started) || (f === 'completed' && m.status === 'completed') || (f === 'tracked' && m.track); });
    const sort = $('libSort').value;
    items.sort((a, b) => sort === 'title' ? a.title.localeCompare(b.title) : sort === 'unread' ? stat(b).unread - stat(a).unread : sort === 'updated' ? (b.latestAt || '').localeCompare(a.latestAt || '') : sort === 'added' ? (b.addedAt || '').localeCompare(a.addedAt || '') : (b.lastRead || '').localeCompare(a.lastRead || ''));
    const unreadTotal = list.reduce((s, m) => s + stat(m).unread, 0);
    $('sub').textContent = list.length ? `${list.length} in library · ${unreadTotal} unread chapters` : 'Read manga and comics online and offline';
    const view = $('libView').value;
    if (!items.length) { $('libBody').innerHTML = `<div class="wd-empty"><div class="wd-empty-icon">📚</div>${list.length ? 'Nothing matches.' : 'Your library is empty. Find series in Browse, or import CBZ files and folders from More.'}</div>`; return; }
    if (view === 'list') $('libBody').innerHTML = items.map((m) => { const s = stat(m); return `<div class="row" data-m="${m._id}">${coverTag(m)}<div style="flex:1;min-width:0"><div class="wd-ellipsis"><b>${esc(m.title)}</b></div><div class="wd-small wd-muted">${esc(sourceName(m.source))}${m.author ? ' · ' + esc(m.author) : ''}${m.track ? ' · ✓ tracked' : ''}</div></div>${s.dl ? `<span class="wd-badge wd-badge-blue">${s.dl} ⤓</span>` : ''}${s.unread ? `<span class="wd-badge" style="background:var(--wd-accent);color:#fff">${s.unread}</span>` : ''}</div>`; }).join('');
    else $('libBody').innerHTML = `<div class="grid ${view === 'compact' ? 'compact' : ''}">${items.map((m) => { const s = stat(m); return `<div class="card" data-m="${m._id}"><div class="cv">${coverTag(m)}</div><div class="badges">${s.unread ? `<span>${s.unread}</span>` : ''}${s.dl ? `<span class="dl">${s.dl}</span>` : ''}${m.source === 'local' ? '<span class="in">local</span>' : ''}</div><div class="t">${esc(m.title)}</div></div>`; }).join('')}</div>`;
    hydrateCovers($('libBody'));
  }
  $('cats').onclick = (e) => { if (e.target.closest('#editCats')) return editCats(); const b = e.target.closest('[data-cat]'); if (b) { catSel = b.dataset.cat; renderLibrary(); } };
  $('libQ').oninput = renderLibrary;
  for (const id of ['libFilter', 'libSort', 'libView']) $(id).onchange = () => { wd.kv.set(id, $(id).value); renderLibrary(); };
  $('libBody').addEventListener('click', async (e) => { const c = e.target.closest('[data-m]'); if (c) openDetails(await mangaDb.get(c.dataset.m)); });
  $('libBody').addEventListener('contextmenu', async (e) => {
    const c = e.target.closest('[data-m]');
    if (!c) return;
    e.preventDefault();
    const m = await mangaDb.get(c.dataset.m);
    menu([
      ['Open', () => openDetails(m)],
      ['Categories…', () => pickCats(m)],
      ['Mark all chapters read', async () => { for (const ch of await chDb.find({ mangaId: m._id, read: false })) await chDb.update(ch._id, { read: true }); renderLibrary(); }],
      ['Remove from library', async () => { await mangaDb.update(m._id, { inLibrary: false }); renderLibrary(); }],
    ], { left: e.clientX, bottom: e.clientY });
  });
  $('libUpdate').onclick = () => checkUpdates(true);

  function menu(items, rect) {
    document.querySelector('.menu')?.remove();
    const el = document.createElement('div');
    el.className = 'menu';
    el.innerHTML = items.map((it, i) => `<button data-i="${i}">${esc(it[0])}</button>`).join('');
    document.body.appendChild(el);
    el.style.left = `${Math.min(innerWidth - el.offsetWidth - 8, rect.left)}px`;
    el.style.top = `${Math.min(innerHeight - el.offsetHeight - 8, rect.bottom + 4)}px`;
    el.onclick = (e) => { const b = e.target.closest('[data-i]'); if (!b) return; el.remove(); items[+b.dataset.i][1](); };
    setTimeout(() => document.addEventListener('click', function off(ev) { if (!el.contains(ev.target)) { el.remove(); document.removeEventListener('click', off); } }), 0);
  }

  // ---- categories
  async function saveCats() { await wd.kv.set('categories', cats); }
  function editCats() {
    const draw = () => {
      $('ctList').innerHTML = cats.map((c, i) => `<div class="wd-row" style="gap:6px;margin-bottom:6px"><input class="wd-input" data-ci="${i}" value="${esc(c.name)}"><button class="wd-btn wd-btn-sm" data-up="${i}" ${i ? '' : 'disabled'}>↑</button><button class="wd-btn wd-btn-sm wd-btn-ghost" data-del="${i}">✕</button></div>`).join('') + '<form id="ctNew" class="wd-row" style="gap:6px;margin-top:8px"><input class="wd-input" id="ctName" placeholder="New category"><button class="wd-btn">Add</button></form>';
      $('ctNew').onsubmit = (e) => { e.preventDefault(); const n = $('ctName').value.trim(); if (n) { cats.push({ id: 'c' + Date.now().toString(36), name: n }); saveCats(); draw(); } };
    };
    $('ctList').oninput = (e) => { const i = e.target.dataset.ci; if (i != null) { cats[+i].name = e.target.value; saveCats(); } };
    $('ctList').onclick = (e) => {
      const u = e.target.closest('[data-up]'), d = e.target.closest('[data-del]');
      if (u) { const i = +u.dataset.up; [cats[i - 1], cats[i]] = [cats[i], cats[i - 1]]; saveCats(); draw(); }
      if (d && confirm(`Delete the category “${cats[+d.dataset.del].name}”? Series stay in your library.`)) { cats.splice(+d.dataset.del, 1); saveCats(); draw(); }
    };
    draw();
    $('dlgCats').showModal();
  }
  $('ctClose').onclick = () => { $('dlgCats').close(); renderLibrary(); };
  function pickCats(m) {
    if (!cats.length) return toast('Make a category first (✎ next to the category chips).');
    menu(cats.map((c) => [`${(m.categories || []).includes(c.id) ? '☑' : '☐'} ${c.name}`, async () => {
      const set = new Set(m.categories || []);
      set.has(c.id) ? set.delete(c.id) : set.add(c.id);
      m.categories = [...set];
      await mangaDb.update(m._id, { categories: m.categories });
      if (tab === 'library') renderLibrary();
    }]), $('dFav').getBoundingClientRect());
  }

  // ======================================================================= updates
  let checking = false;
  async function checkUpdates(manual) {
    if (checking) return;
    checking = true;
    const list = (await mangaDb.find({ inLibrary: true })).filter((m) => m.source !== 'local');
    let total = 0, done = 0, failed = 0;
    const btns = [$('libUpdate'), $('updCheck')];
    btns.forEach((b) => (b.disabled = true));
    const queue = list.slice();
    const worker = async () => {
      while (queue.length) {
        const m = queue.shift();
        try { total += await syncChapters(m, { quiet: true }); } catch { failed++; }
        done++;
        $('updInfo').textContent = `Checking ${done} of ${list.length}…`;
        if (tab === 'library') $('sub').textContent = `Checking for new chapters ${done}/${list.length}…`;
      }
    };
    await Promise.all([worker(), worker(), worker()]);
    btns.forEach((b) => (b.disabled = false));
    checking = false;
    await wd.kv.set('lastUpdate', new Date().toISOString());
    if (manual || total) toast(total ? `${total} new chapter${total === 1 ? '' : 's'}` : 'No new chapters', total ? 'ok' : undefined);
    if (total && !manual) wd.notify(`${total} new manga chapter${total === 1 ? '' : 's'}`, 'Open Manga to read them.').catch(() => {});
    if (failed) toast(`${failed} series could not be checked`, 'error');
    if (tab === 'library') renderLibrary();
    if (tab === 'updates') renderUpdates();
  }
  async function renderUpdates() {
    const last = await wd.kv.get('lastUpdate', null);
    $('updInfo').textContent = last ? `Last checked ${ago(last)}` : 'New chapters for series in your library show up here.';
    const lib = new Map((await mangaDb.find({ inLibrary: true })).map((m) => [m._id, m]));
    const chs = (await chDb.find({ isNew: true })).filter((c) => lib.has(c.mangaId)).sort((a, b) => (b.fetchedAt || '').localeCompare(a.fetchedAt || '') || (b.date || '').localeCompare(a.date || ''));
    let day = '';
    $('updBody').innerHTML = chs.slice(0, 400).map((c) => {
      const m = lib.get(c.mangaId);
      const d = new Date(c.date || c.fetchedAt).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
      return `${d !== day ? `<div class="day">${(day = d)}</div>` : ''}<div class="row" data-ch="${c._id}" style="${c.read ? 'opacity:.55' : ''}">${coverTag(m)}<div style="flex:1;min-width:0"><div class="wd-ellipsis"><b>${esc(m.title)}</b></div><div class="wd-small wd-muted wd-ellipsis">${esc(chLabel(c))}${c.group ? ' · ' + esc(c.group) : ''}</div></div>${c.downloaded ? '<span title="Downloaded">✓⤓</span>' : `<button class="wd-btn wd-btn-sm wd-btn-ghost" data-dl="${c._id}" title="Download">⤓</button>`}</div>`;
    }).join('') || '<div class="wd-empty"><div class="wd-empty-icon">🔔</div>No new chapters yet.</div>';
    hydrateCovers($('updBody'));
  }
  $('updCheck').onclick = () => checkUpdates(true);
  $('updBody').addEventListener('click', async (e) => {
    const d = e.target.closest('[data-dl]');
    if (d) { e.stopPropagation(); const c = await chDb.get(d.dataset.dl); enqueue([c]); d.textContent = '…'; return; }
    const r = e.target.closest('[data-ch]');
    if (!r) return;
    const c = await chDb.get(r.dataset.ch);
    openReader(await mangaDb.get(c.mangaId), c);
  });

  // ======================================================================= history
  async function renderHistory() {
    const read = (await chDb.find()).filter((c) => c.readAt);
    const latest = {};
    for (const c of read) if (!latest[c.mangaId] || c.readAt > latest[c.mangaId].readAt) latest[c.mangaId] = c;
    const q = $('hisQ').value.toLowerCase();
    const rows = [];
    for (const c of Object.values(latest).sort((a, b) => b.readAt.localeCompare(a.readAt))) {
      const m = await mangaDb.get(c.mangaId);
      if (!m || (q && !m.title.toLowerCase().includes(q))) continue;
      rows.push({ m, c });
    }
    let day = '';
    $('hisBody').innerHTML = rows.map(({ m, c }) => {
      const d = new Date(c.readAt).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
      return `${d !== day ? `<div class="day">${(day = d)}</div>` : ''}<div class="row" data-hm="${m._id}" data-hc="${c._id}">${coverTag(m)}<div style="flex:1;min-width:0"><div class="wd-ellipsis"><b>${esc(m.title)}</b></div><div class="wd-small wd-muted">${esc(chLabel(c))}${!c.read && c.lastPage ? ` · page ${c.lastPage + 1}` : ''} · ${new Date(c.readAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</div></div><button class="wd-btn wd-btn-sm wd-btn-primary" data-resume>Resume</button><button class="wd-btn wd-btn-sm wd-btn-ghost" data-hdel title="Remove from history">✕</button></div>`;
    }).join('') || '<div class="wd-empty"><div class="wd-empty-icon">🕘</div>Chapters you read appear here.</div>';
    hydrateCovers($('hisBody'));
  }
  $('hisQ').oninput = renderHistory;
  $('hisClear').onclick = async () => { if (!confirm('Clear your reading history? Read marks are kept.')) return; for (const c of (await chDb.find()).filter((x) => x.readAt)) await chDb.update(c._id, { readAt: null }); renderHistory(); };
  $('hisBody').addEventListener('click', async (e) => {
    const r = e.target.closest('[data-hm]');
    if (!r) return;
    const m = await mangaDb.get(r.dataset.hm);
    if (e.target.closest('[data-hdel]')) { for (const c of (await chDb.find({ mangaId: m._id })).filter((x) => x.readAt)) await chDb.update(c._id, { readAt: null }); return renderHistory(); }
    if (e.target.closest('[data-resume]')) return resume(m);
    openDetails(m);
  });
  async function resume(m) {
    const chs = await chaptersOf(m);
    const readable = chs.filter((c) => !c.external);
    const last = readable.filter((c) => c.readAt).sort((a, b) => b.readAt.localeCompare(a.readAt))[0];
    const next = last && !last.read ? last : readable.find((c) => !c.read && (!last || numF(c) > numF(last))) || readable.find((c) => !c.read) || readable[0];
    if (!next) return toast('No readable chapters.', 'error');
    openReader(m, next);
  }

  // ======================================================================= browse
  let bState = { src: 'mangadex', mode: 'popular', query: '', page: 0, items: [], filters: { tags: [], exclude: [], status: '', demo: '' } };
  function initBrowse() {
    const nsfwOk = settings.ratings.some((r) => r === 'erotica' || r === 'pornographic');
    const groups = [['Built in', [['mangadex', 'MangaDex (manga)'], ['archive', 'Internet Archive (comics)']]]];
    const komgas = servers.filter((s) => s.type !== 'suwayomi');
    if (komgas.length) groups.push(['Komga', komgas.map((s) => ['komga:' + s._id, `${s.name} (Komga)`])]);
    for (const s of servers.filter((x) => x.type === 'suwayomi')) {
      const list = (suwaSrc[s._id] || []).filter((x) => nsfwOk || !x.isNsfw);
      if (list.length) groups.push([`Extensions · ${s.name}`, list.map((x) => [`suwa:${s._id}:${x.id}`, x.displayName])]);
    }
    if (!groups.some(([, o]) => o.some(([v]) => v === bState.src))) { bState.src = 'mangadex'; bState.items = []; }
    $('srcSel').innerHTML = groups.map(([g, o]) => `<optgroup label="${esc(g)}">${o.map(([v, l]) => `<option value="${esc(v)}" ${v === bState.src ? 'selected' : ''}>${esc(l)}</option>`).join('')}</optgroup>`).join('');
    $('bFilters').hidden = bState.src !== 'mangadex';
    if (!bState.items.length) loadBrowse(true);
  }
  $('srcSel').onchange = () => { bState.src = $('srcSel').value; bState.mode = 'popular'; bState.query = ''; $('bQ').value = ''; setModeTabs(); $('bFilters').hidden = bState.src !== 'mangadex'; loadBrowse(true); };
  function setModeTabs() { document.querySelectorAll('#modeTabs [data-mode]').forEach((x) => x.setAttribute('aria-selected', String(x.dataset.mode === bState.mode))); }
  $('modeTabs').onclick = (e) => { const b = e.target.closest('[data-mode]'); if (!b) return; bState.mode = b.dataset.mode; bState.query = ''; $('bQ').value = ''; setModeTabs(); loadBrowse(true); };
  $('bForm').onsubmit = (e) => { e.preventDefault(); const q = $('bQ').value.trim(); bState.mode = q ? 'search' : 'popular'; bState.query = q; setModeTabs(); loadBrowse(true); };
  $('bMore').onclick = () => loadBrowse(false);
  let browseSeq = 0;
  async function loadBrowse(reset) {
    if (reset) { bState.page = 0; bState.items = []; $('bBody').innerHTML = '<div class="wd-muted">Loading…</div>'; }
    const seq = ++browseSeq, src = bState.src; // a newer load (other source or query) wins
    $('bMoreWrap').hidden = true;
    const f = bState.filters;
    $('bInfo').textContent = bState.src === 'mangadex' ? `Language: ${LANGS[settings.lang] || settings.lang} · ${settings.ratings.join(', ')}${f.tags.length || f.exclude.length || f.status || f.demo ? ' · filters on' : ''}` : '';
    try {
      const r = await sourceOf(src).browse({ mode: bState.mode, query: bState.query, page: bState.page, filters: f, settings });
      if (seq !== browseSeq) return;
      bState.items.push(...r.items);
      bState.page++;
      const lib = new Set((await mangaDb.find({ source: bState.src, inLibrary: true })).map((m) => m.sid));
      $('bBody').innerHTML = bState.items.length ? `<div class="grid">${bState.items.map((m, i) => `<div class="card" data-b="${i}"><div class="cv">${coverTag({ ...m, source: bState.src })}</div>${lib.has(m.sid) ? '<div class="badges"><span class="in">In library</span></div>' : ''}<div class="t">${esc(m.title)}</div><div class="wd-small wd-muted wd-ellipsis">${esc(m.author || m.status || '')}</div></div>`).join('')}</div>` : '<div class="wd-empty">Nothing found.</div>';
      hydrateCovers($('bBody'));
      $('bMoreWrap').hidden = !r.hasMore;
    } catch (err) { if (seq === browseSeq) $('bBody').innerHTML = `<div class="wd-error">${esc(err.message)}</div>`; }
  }
  $('bBody').addEventListener('click', async (e) => {
    const c = e.target.closest('[data-b]');
    if (!c) return;
    const it = bState.items[+c.dataset.b];
    openDetails(await getManga(bState.src, it.sid, it));
  });
  // filters (MangaDex tags)
  $('bFilters').onclick = async () => {
    $('fStatus').value = bState.filters.status; $('fDemo').value = bState.filters.demo;
    $('fTags').innerHTML = '<span class="wd-muted wd-small">Loading tags…</span>';
    $('dlgFilters').showModal();
    try {
      const tags = await S.mangadex.tags();
      const draw = () => ($('fTags').innerHTML = tags.map((t) => `<button data-tag="${t.id}" class="${bState.filters.tags.includes(t.id) ? 'inc' : bState.filters.exclude.includes(t.id) ? 'exc' : ''}">${esc(t.name)}</button>`).join(''));
      draw();
      $('fTags').onclick = (e) => {
        const b = e.target.closest('[data-tag]');
        if (!b) return;
        const id = b.dataset.tag, f = bState.filters;
        if (f.tags.includes(id)) { f.tags = f.tags.filter((x) => x !== id); f.exclude.push(id); } else if (f.exclude.includes(id)) f.exclude = f.exclude.filter((x) => x !== id); else f.tags.push(id);
        draw();
      };
    } catch (err) { $('fTags').innerHTML = `<span class="wd-error">${esc(err.message)}</span>`; }
  };
  $('fReset').onclick = () => { bState.filters = { tags: [], exclude: [], status: '', demo: '' }; $('fStatus').value = ''; $('fDemo').value = ''; $('fTags').querySelectorAll('button').forEach((b) => (b.className = '')); };
  $('fApply').onclick = () => { bState.filters.status = $('fStatus').value; bState.filters.demo = $('fDemo').value; $('dlgFilters').close(); if (bState.mode === 'search' && !bState.query) bState.mode = 'popular'; loadBrowse(true); };

  // ======================================================================= details
  let cur = null; // {m, chs}
  let chAsc = false, selecting = false, selected = new Set();
  async function openDetails(m) {
    if (!m) return;
    cur = { m, chs: [] };
    selecting = false; selected.clear();
    $('details').hidden = false;
    $('details').scrollTop = 0;
    $('dTitle').textContent = m.title;
    $('dMeta').textContent = [m.author, m.status, sourceName(m.source)].filter(Boolean).join(' · ');
    $('dDesc').textContent = m.description || '';
    $('dTags').innerHTML = (m.tags || []).map((t) => `<span>${esc(t)}</span>`).join('');
    $('dRelated').innerHTML = '';
    paintCover(m);
    paintButtons();
    cur.chs = await chaptersOf(m);
    renderChapters();
    if (m.source === 'local') return;
    // Refresh details + chapters in the background.
    try {
      const src = sourceOf(m.source);
      const [d] = await Promise.all([src.details(m.sid), (cur.chs.length && m.lastChecked && Date.now() - Date.parse(m.lastChecked) < 3600000) ? null : syncChapters(m)]);
      if (!cur || cur.m._id !== m._id) return;
      const patch = { title: d.title, cover: d.cover && typeof d.cover === 'string' ? d.cover.replace('.512.jpg', '.256.jpg') : d.cover, author: d.author, artist: d.artist, description: d.description, status: d.status, tags: d.tags, url: d.url };
      Object.assign(m, patch);
      await mangaDb.update(m._id, patch);
      $('dTitle').textContent = m.title;
      $('dMeta').textContent = [m.author && m.artist && m.artist !== m.author ? `${m.author} · art ${m.artist}` : m.author, m.status, d.year, d.rating ? `★ ${d.rating.toFixed(2)}` : '', d.follows ? `${d.follows.toLocaleString()} follows` : '', sourceName(m.source)].filter(Boolean).join(' · ');
      $('dDesc').textContent = m.description || '';
      $('dTags').innerHTML = (m.tags || []).map((t) => `<span>${esc(t)}</span>`).join('');
      paintCover(m, d.cover);
      if (d.related && d.related.length) {
        cur.related = d.related;
        $('dRelated').innerHTML = `<div class="day">Related titles</div><div class="grid compact">${d.related.map((r, i) => `<div class="card" data-rel="${i}"><div class="cv">${coverTag({ ...r, source: m.source })}</div><div class="t">${esc(r.title)}</div><div class="wd-small wd-muted">${esc((r.relation || '').replace(/_/g, ' '))}</div></div>`).join('')}</div>`;
        hydrateCovers($('dRelated'));
      }
      cur.chs = await chaptersOf(m);
      renderChapters();
    } catch (err) { fail(err); }
  }
  async function paintCover(m, big) {
    const u = big && typeof big === 'string' ? big : await coverSrc(m);
    $('dCover').innerHTML = u ? `<img src="${esc(u)}" referrerpolicy="no-referrer" style="width:100%;height:100%;object-fit:cover;border-radius:10px" alt="">` : '';
    $('dBg').style.backgroundImage = u ? `url("${u}")` : '';
  }
  function paintButtons() {
    const m = cur.m;
    $('dFav').textContent = m.inLibrary ? '♥ In library' : '＋ Add to library';
    $('dTrack').textContent = m.track ? `✓ AniList ${m.track.progress || 0}` : 'Track';
    $('dTrack').hidden = m.source === 'local';
    $('dWeb').hidden = !m.url;
    const anyRead = cur.chs.some((c) => c.read || c.lastPage);
    $('dRead').textContent = anyRead ? 'Continue reading' : 'Start reading';
  }
  function renderChapters() {
    const f = $('dChFilter').value;
    let list = cur.chs.filter((c) => !f || (f === 'unread' && !c.read) || (f === 'downloaded' && c.downloaded) || (f === 'bookmarked' && c.bookmark));
    if (!chAsc) list = list.slice().reverse();
    const unread = cur.chs.filter((c) => !c.read).length;
    $('dChCount').textContent = cur.chs.length ? `${cur.chs.length} chapters${unread ? ` · ${unread} unread` : ''}` : (cur.m.source === 'local' ? 'No chapters' : 'Loading chapters…');
    $('dChapters').innerHTML = list.map((c) => `<div class="ch ${c.read ? 'read' : ''} ${selected.has(c._id) ? 'sel' : ''}" data-c="${c._id}">
      ${selecting ? `<input type="checkbox" ${selected.has(c._id) ? 'checked' : ''} style="pointer-events:none">` : ''}
      <div style="flex:1;min-width:0"><div class="ct wd-ellipsis">${c.bookmark ? '🔖 ' : ''}${esc(chLabel(c))}</div><div class="cm">${c.date ? new Date(c.date).toLocaleDateString() : ''}${c.group ? ' · ' + esc(c.group) : ''}${!c.read && c.lastPage ? ` · page ${c.lastPage + 1}` : ''}${c.external ? ' · on publisher site ↗' : ''}${c.isNew && !c.read ? ' · <b style="color:var(--wd-accent)">NEW</b>' : ''}</div></div>
      ${selecting ? '' : `<button class="ic" data-bm="${c._id}" title="Bookmark">${c.bookmark ? '🔖' : '🏷'}</button>${c.external || cur.m.source === 'local' ? '' : c.downloaded ? `<button class="ic" data-undl="${c._id}" title="Downloaded — click to delete">✅</button>` : queue.some((q) => q.ch._id === c._id) ? '<span class="ic">⏳</span>' : `<button class="ic" data-dl="${c._id}" title="Download">⤓</button>`}<button class="ic" data-more="${c._id}" title="More">⋯</button>`}</div>`).join('');
    $('selBar').hidden = !selecting;
    $('selN').textContent = `${selected.size} selected`;
    paintButtons();
  }
  $('dChFilter').onchange = renderChapters;
  $('dChSort').onclick = () => { chAsc = !chAsc; renderChapters(); };
  $('dChSelect').onclick = () => { selecting = !selecting; selected.clear(); renderChapters(); };
  $('dRefresh').onclick = async () => { try { $('dRefresh').disabled = true; await syncChapters(cur.m); cur.chs = await chaptersOf(cur.m); renderChapters(); } catch (e) { fail(e); } $('dRefresh').disabled = false; };
  $('dDesc').onclick = () => $('dDesc').classList.toggle('open');
  $('dBack').onclick = () => { $('details').hidden = true; cur = null; if (tab === 'library') renderLibrary(); if (tab === 'browse') loadBrowse(true); };
  $('dWeb').onclick = () => cur.m.url && wd.openUrl(cur.m.url);
  $('dFav').onclick = async () => {
    const m = cur.m;
    if (m.inLibrary) {
      menu([['Categories…', () => pickCats(m)], ['Remove from library', async () => { m.inLibrary = false; await mangaDb.update(m._id, { inLibrary: false }); paintButtons(); }]], $('dFav').getBoundingClientRect());
      return;
    }
    m.inLibrary = true;
    m.addedAt = new Date().toISOString();
    await mangaDb.update(m._id, { inLibrary: true, addedAt: m.addedAt, categories: m.categories || [] });
    paintButtons();
    toast('Added to library', 'ok');
    if (cats.length) pickCats(m);
  };
  $('dRead').onclick = () => resume(cur.m);
  $('dDownload').onclick = () => {
    const chs = cur.chs.filter((c) => !c.external && !c.downloaded && cur.m.source !== 'local');
    if (cur.m.source === 'local') return toast('These files are already on this device.');
    const unread = chs.filter((c) => !c.read);
    menu([
      ['Next chapter', () => enqueue(unread.slice(0, 1))], ['Next 5 chapters', () => enqueue(unread.slice(0, 5))], ['Next 10 chapters', () => enqueue(unread.slice(0, 10))],
      [`All unread (${unread.length})`, () => enqueue(unread)], [`All (${chs.length})`, () => enqueue(chs)],
    ], $('dDownload').getBoundingClientRect());
  };
  $('dRelated').addEventListener('click', async (e) => { const c = e.target.closest('[data-rel]'); if (!c) return; const r = cur.related[+c.dataset.rel]; openDetails(await getManga(cur.m.source, r.sid, r)); });
  $('dChapters').addEventListener('click', async (e) => {
    const row = e.target.closest('[data-c]');
    if (!row) return;
    const c = cur.chs.find((x) => x._id === row.dataset.c);
    if (selecting) { selected.has(c._id) ? selected.delete(c._id) : selected.add(c._id); return renderChapters(); }
    if (e.target.closest('[data-bm]')) { c.bookmark = !c.bookmark; await chDb.update(c._id, { bookmark: c.bookmark }); return renderChapters(); }
    if (e.target.closest('[data-dl]')) return enqueue([c]);
    if (e.target.closest('[data-undl]')) { if (confirm('Delete this downloaded chapter?')) { await deleteDownload(c); renderChapters(); } return; }
    if (e.target.closest('[data-more]')) {
      const idx = cur.chs.indexOf(c);
      return menu([
        [c.read ? 'Mark unread' : 'Mark read', async () => { await setRead([c], !c.read); renderChapters(); }],
        ['Mark previous as read', async () => { await setRead(cur.chs.slice(0, idx), true); renderChapters(); }],
        ['Mark previous as unread', async () => { await setRead(cur.chs.slice(0, idx), false); renderChapters(); }],
        ...(c.external ? [['Open on publisher site', () => wd.openUrl(c.external)]] : []),
      ], e.target.getBoundingClientRect());
    }
    if (c.external) return wd.openUrl(c.external);
    openReader(cur.m, c);
  });
  $('selBar').onclick = async (e) => {
    const a = e.target.closest('[data-sel]');
    if (!a) return;
    const list = cur.chs.filter((c) => selected.has(c._id));
    const act = a.dataset.sel;
    if (act === 'all') { cur.chs.forEach((c) => selected.add(c._id)); }
    if (act === 'read' || act === 'unread') await setRead(list, act === 'read');
    if (act === 'download') enqueue(list.filter((c) => !c.downloaded && !c.external));
    if (act === 'delete') for (const c of list) if (c.downloaded) await deleteDownload(c);
    if (act === 'done' || act === 'read' || act === 'unread' || act === 'download' || act === 'delete') { selecting = false; selected.clear(); }
    renderChapters();
  };
  async function setRead(list, read) {
    for (const c of list) { c.read = read; if (!read) c.lastPage = 0; await chDb.update(c._id, { read, ...(read ? { isNew: false } : { lastPage: 0 }) }); }
    if (read && cur && cur.m.track) syncTrack(cur.m).catch(() => {});
  }

  // ======================================================================= downloads (chapters saved as CBZ)
  const queue = [];
  let dlRunning = false, dlPaused = false;
  function enqueue(list) {
    let n = 0;
    for (const c of list) { if (c && !c.downloaded && !c.external && !queue.some((q) => q.ch._id === c._id)) { queue.push({ ch: c }); n++; } }
    if (!n) return toast('Nothing to download');
    toast(`Downloading ${n} chapter${n === 1 ? '' : 's'}`, 'ok');
    if (cur) renderChapters();
    runQueue();
  }
  function dlStatus(text) { $('dlBar').hidden = !queue.length && !text; $('dlText').textContent = text || ''; }
  async function runQueue() {
    if (dlRunning) return;
    dlRunning = true;
    while (queue.length && !dlPaused) {
      const { ch } = queue[0];
      try {
        const m = await mangaDb.get(ch.mangaId);
        const src = sourceOf(m.source);
        const pages = await src.pages(ch, { ...settings, dataSaver: false });
        const zip = new JSZip();
        for (let i = 0; i < pages.length; i++) {
          if (dlPaused) throw Object.assign(new Error('paused'), { paused: true });
          dlStatus(`⤓ ${m.title} · ${chLabel(ch)} · page ${i + 1}/${pages.length}${queue.length > 1 ? ` · ${queue.length - 1} more` : ''}`);
          let bytes, type = 'image/jpeg';
          for (let attempt = 0; attempt < 3; attempt++) {
            try {
              if (pages[i].url) { const r = await wd.net.fetch(pages[i].url, { as: 'base64', timeout: 60, headers: pages[i].headers }); if (!r.ok) throw new Error(`HTTP ${r.status}`); bytes = r.base64; type = (r.headers || {})['content-type'] || type; }
              else { const u = await pages[i].fetch(); const b = await (await fetch(u)).blob(); type = b.type || type; bytes = await b.arrayBuffer(); URL.revokeObjectURL(u); }
              break;
            } catch (err) { if (attempt === 2) throw err; await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); }
          }
          const ext = /png/.test(type) ? 'png' : /webp/.test(type) ? 'webp' : /gif/.test(type) ? 'gif' : 'jpg';
          zip.file(`${String(i + 1).padStart(3, '0')}.${ext}`, bytes, { base64: typeof bytes === 'string' });
        }
        zip.file('ComicInfo.xml', `<?xml version="1.0"?><ComicInfo><Series>${esc(m.title)}</Series><Number>${esc(ch.num)}</Number><Title>${esc(ch.title || '')}</Title><Writer>${esc(m.author || '')}</Writer><PageCount>${pages.length}</PageCount></ComicInfo>`);
        const b64 = await zip.generateAsync({ type: 'base64', compression: 'STORE' });
        const safe = (s) => String(s).replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
        const saved = await wd.files.save({ name: `${safe(chLabel(ch))}.cbz`, base64: b64, subdir: `Manga/${safe(m.title)}`, overwrite: true });
        ch.downloaded = saved.path;
        await chDb.update(ch._id, { downloaded: saved.path });
      } catch (err) {
        if (err.paused) break;
        toast(`Download failed: ${chLabel(ch)} — ${err.message}`, 'error');
      }
      queue.shift();
      if (cur && cur.m._id === ch.mangaId) { cur.chs = await chaptersOf(cur.m); renderChapters(); }
    }
    dlRunning = false;
    dlStatus(dlPaused && queue.length ? `Paused · ${queue.length} chapter${queue.length === 1 ? '' : 's'} waiting` : '');
    if (!queue.length && tab === 'library') renderLibrary();
  }
  $('dlPause').onclick = () => { dlPaused = !dlPaused; $('dlPause').textContent = dlPaused ? 'Resume' : 'Pause'; if (!dlPaused) runQueue(); };
  $('dlClear').onclick = () => { queue.length = 0; dlPaused = false; $('dlPause').textContent = 'Pause'; dlStatus(''); if (cur) renderChapters(); };
  async function deleteDownload(c) {
    if (!c.downloaded) return;
    await wd.files.remove(c.downloaded).catch(() => {});
    c.downloaded = null;
    await chDb.update(c._id, { downloaded: null });
  }

  // ======================================================================= reader
  const R = { m: null, chs: [], idx: 0, pages: [], urls: [], page: 0, opts: null, uiTimer: null };
  const stage = $('rStage');
  function readerOpts() { return { ...settings.reader, ...(R.m && R.m.readerMode ? R.m.readerMode : {}) }; }
  async function openReader(m, ch) {
    R.m = m;
    R.chs = (await chaptersOf(m)).filter((c) => !c.external);
    R.idx = Math.max(0, R.chs.findIndex((c) => c._id === ch._id));
    $('reader').hidden = false;
    $('reader').classList.remove('hideui');
    // A focused select/input would swallow the arrow keys.
    if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    $('rTitle').textContent = m.title;
    await mangaDb.update(m._id, { lastRead: new Date().toISOString() });
    loadChapter(R.idx, ch.read ? 0 : ch.lastPage || 0);
  }
  async function loadChapter(idx, startPage = 0) {
    R.urls.forEach((u) => u && u.startsWith('blob:') && URL.revokeObjectURL(u));
    R.idx = idx;
    const ch = R.chs[idx];
    R.ch = ch;
    R.urls = [];
    R.opts = readerOpts();
    $('rChap').textContent = chLabel(ch);
    $('rPrevCh').disabled = idx <= 0;
    $('rNextCh').disabled = idx >= R.chs.length - 1;
    $('rBm').style.opacity = ch.bookmark ? 1 : 0.45;
    stage.innerHTML = '<div class="rtrans">Loading…</div>';
    try {
      R.pages = ch.downloaded ? await S.local.pages({ downloaded: ch.downloaded }) : await sourceOf(R.m.source).pages(ch, settings);
    } catch (err) {
      if (err.external) { stage.innerHTML = `<div class="rtrans"><div>This chapter is only available on the publisher’s site.<br><br><button class="rb" onclick="webdeck.openUrl('${esc(err.external)}')">Open it there ↗</button></div></div>`; return; }
      stage.innerHTML = `<div class="rtrans"><div>Could not load this chapter.<br><small>${esc(err.message)}</small><br><br><button class="rb" id="rRetry">Try again</button></div></div>`;
      $('rRetry').onclick = () => loadChapter(idx, startPage);
      return;
    }
    if (!R.pages.length) { stage.innerHTML = '<div class="rtrans">This chapter has no pages.</div>'; return; }
    $('rSlider').max = R.pages.length;
    R.page = Math.min(startPage, R.pages.length - 1);
    await chDb.update(ch._id, { readAt: new Date().toISOString(), isNew: false });
    layout();
  }
  async function urlOf(i) {
    if (i < 0 || i >= R.pages.length) return null;
    if (R.urls[i]) return R.urls[i];
    const p = R.pages[i];
    R.urls[i] = p.url || (await p.fetch());
    return R.urls[i];
  }
  function preload(from) { for (let i = from; i < Math.min(R.pages.length, from + R.opts.preload); i++) urlOf(i).then((u) => { if (u) { const im = new Image(); im.referrerPolicy = 'no-referrer'; im.src = u; } }).catch(() => {}); }
  let io = null;
  function layout() {
    const o = R.opts;
    $('reader').style.setProperty('--rbg', o.bg);
    stage.className = '';
    if (io) { io.disconnect(); io = null; }
    if (o.mode === 'webtoon') {
      stage.classList.add('strip');
      if (o.gaps) stage.classList.add('gaps');
      stage.style.setProperty('--sw', `${o.width}px`);
      stage.innerHTML = R.pages.map((_, i) => `<img data-i="${i}" alt="" referrerpolicy="no-referrer">`).join('') + transition();
      io = new IntersectionObserver((ents) => ents.forEach(async (e) => { if (e.isIntersecting && !e.target.src) { const u = await urlOf(+e.target.dataset.i).catch(() => null); if (u) e.target.src = u; } }), { root: stage, rootMargin: '2000px 0px' });
      stage.querySelectorAll('img').forEach((im) => io.observe(im));
      requestAnimationFrame(() => { const t = stage.querySelector(`[data-i="${R.page}"]`); if (t && R.page) t.scrollIntoView(); else stage.scrollTop = 0; });
      bindTransition();
    } else {
      stage.classList.add('paged', `fit-${o.fit}`);
      if (o.mode === 'rtl') stage.classList.add('rtl');
      showPage(R.page);
    }
    updateUi();
  }
  function transition() {
    const next = R.chs[R.idx + 1];
    return `<div class="rtrans" id="rTrans"><div><div style="opacity:.7">Finished</div><b>${esc(chLabel(R.ch))}</b><br><br>${next ? `<div style="opacity:.7">Next</div><b>${esc(chLabel(next))}</b><br><br><button class="rb" id="rGoNext">Read next chapter</button>` : '<div>No more chapters.</div><br><button class="rb" id="rDone">Back to details</button>'}</div></div>`;
  }
  function bindTransition() {
    if ($('rGoNext')) $('rGoNext').onclick = (e) => { e.stopPropagation(); loadChapter(R.idx + 1, 0); };
    if ($('rDone')) $('rDone').onclick = (e) => { e.stopPropagation(); closeReader(); };
  }
  const isSpread = () => R.opts.double && R.opts.mode !== 'vertical' && R.page > 0;
  async function showPage(p) {
    // p === pages.length means "end of chapter" (transition screen).
    R.page = Math.max(0, Math.min(R.pages.length, p));
    if (R.page >= R.pages.length) { stage.innerHTML = transition(); bindTransition(); markRead(); updateUi(); return; }
    const two = isSpread() && R.page + 1 < R.pages.length;
    const [a, b] = await Promise.all([urlOf(R.page), two ? urlOf(R.page + 1) : null]);
    stage.innerHTML = `<div class="spread ${two ? 'two' : ''}"><img src="${esc(a)}" alt="" referrerpolicy="no-referrer">${two ? `<img src="${esc(b)}" alt="" referrerpolicy="no-referrer">` : ''}</div>`;
    stage.scrollTop = 0;
    if (R.page + (two ? 2 : 1) >= R.pages.length) markRead();
    preload(R.page + 1);
    updateUi();
    saveProgress();
  }
  const step = () => (isSpread() && R.page + 1 < R.pages.length ? 2 : 1);
  function next() {
    if (R.opts.mode === 'webtoon') return stage.scrollBy({ top: stage.clientHeight * 0.85, behavior: 'smooth' });
    if (R.page >= R.pages.length) { if (R.idx < R.chs.length - 1) loadChapter(R.idx + 1, 0); return; }
    showPage(R.page + step());
  }
  function prev() {
    if (R.opts.mode === 'webtoon') return stage.scrollBy({ top: -stage.clientHeight * 0.85, behavior: 'smooth' });
    if (R.page <= 0) { if (R.idx > 0) loadPrevEnd(); return; }
    showPage(R.page - (R.opts.double && R.page > 1 ? 2 : 1));
  }
  async function loadPrevEnd() { await loadChapter(R.idx - 1, 0); if (R.pages.length && R.opts.mode !== 'webtoon') showPage(R.pages.length - 1); }
  const onStripScroll = debounce(() => {
    if (R.opts.mode !== 'webtoon' || $('reader').hidden) return;
    const mid = stage.getBoundingClientRect().top + stage.clientHeight / 2;
    const im = [...stage.querySelectorAll('img')].find((x) => { const r = x.getBoundingClientRect(); return r.top <= mid && r.bottom >= mid; });
    if (im) { R.page = +im.dataset.i; updateUi(); saveProgress(); }
    const t = $('rTrans');
    if (t && t.getBoundingClientRect().top < stage.getBoundingClientRect().bottom) markRead();
  }, 150);
  stage.addEventListener('scroll', onStripScroll);
  function updateUi() {
    const n = R.pages.length;
    const shown = Math.min(n, R.page + 1);
    $('rPageL').textContent = R.page >= n ? 'End' : `${shown} / ${n}`;
    $('rPageNum').textContent = R.page >= n ? '' : `${shown} / ${n}`;
    $('rSlider').value = shown;
    $('rSlider').style.direction = R.opts && R.opts.mode === 'rtl' ? 'rtl' : 'ltr';
  }
  const saveProgress = debounce(async () => {
    const ch = R.ch;
    if (!ch || R.page >= R.pages.length) return;
    ch.lastPage = R.page;
    await chDb.update(ch._id, { lastPage: R.page, readAt: new Date().toISOString() });
    const src = sourceOf(R.m.source);
    if (src.progress) src.progress(ch, R.page + 1, false);
  }, 600);
  async function markRead() {
    const ch = R.ch;
    if (!ch || ch.read) return;
    ch.read = true;
    await chDb.update(ch._id, { read: true, lastPage: 0, isNew: false, readAt: new Date().toISOString() });
    const src = sourceOf(R.m.source);
    if (src.progress) src.progress(ch, R.pages.length, true);
    if (R.m.track) syncTrack(R.m).catch(() => {});
    if (settings.delAfterRead && ch.downloaded) {
      // Keep the file until we leave this chapter.
      const done = ch;
      setTimeout(() => { if (R.ch !== done) deleteDownload(done); }, 60000);
    }
  }
  function closeReader() {
    saveProgress();
    if (io) { io.disconnect(); io = null; }
    R.urls.forEach((u) => u && u.startsWith('blob:') && URL.revokeObjectURL(u));
    R.urls = [];
    $('reader').hidden = true;
    stage.innerHTML = '';
    $('rSettings').hidden = true;
    if (cur && cur.m._id === R.m._id) chaptersOf(cur.m).then((c) => { cur.chs = c; renderChapters(); });
    if (tab === 'history') renderHistory();
    if (tab === 'library') renderLibrary();
    if (tab === 'updates') renderUpdates();
  }
  // taps: left/right thirds turn pages (direction-aware), middle toggles the bars
  stage.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    $('rSettings').hidden = true;
    const o = R.opts;
    if (o.mode === 'webtoon') { $('reader').classList.toggle('hideui'); return; }
    const r = stage.getBoundingClientRect();
    if (o.mode === 'vertical') {
      const y = (e.clientY - r.top) / r.height;
      return y < 0.3 ? prev() : y > 0.7 ? next() : $('reader').classList.toggle('hideui');
    }
    const x = (e.clientX - r.left) / r.width;
    if (x < 0.3) o.mode === 'rtl' ? next() : prev();
    else if (x > 0.7) o.mode === 'rtl' ? prev() : next();
    else $('reader').classList.toggle('hideui');
  });
  document.addEventListener('keydown', (e) => {
    if ($('reader').hidden || e.target.closest('input,select,textarea')) return;
    const o = R.opts || {};
    const k = e.key;
    if (k === 'Escape') { if (!$('rSettings').hidden) $('rSettings').hidden = true; else closeReader(); }
    else if (k === 'ArrowRight') o.mode === 'rtl' ? prev() : next();
    else if (k === 'ArrowLeft') o.mode === 'rtl' ? next() : prev();
    else if (k === 'ArrowDown' || k === 'PageDown' || k === ' ') { e.preventDefault(); next(); }
    else if (k === 'ArrowUp' || k === 'PageUp') { e.preventDefault(); prev(); }
    else if (k === 'n') !$('rNextCh').disabled && loadChapter(R.idx + 1, 0);
    else if (k === 'p') !$('rPrevCh').disabled && loadChapter(R.idx - 1, 0);
    else if (k === 'm') $('reader').classList.toggle('hideui');
  });
  $('rBack').onclick = closeReader;
  $('rPrevCh').onclick = () => loadChapter(R.idx - 1, 0);
  $('rNextCh').onclick = () => loadChapter(R.idx + 1, 0);
  $('rSlider').oninput = () => { const p = +$('rSlider').value - 1; if (R.opts.mode === 'webtoon') stage.querySelector(`[data-i="${p}"]`)?.scrollIntoView(); else showPage(p); };
  $('rBm').onclick = async () => { R.ch.bookmark = !R.ch.bookmark; await chDb.update(R.ch._id, { bookmark: R.ch.bookmark }); $('rBm').style.opacity = R.ch.bookmark ? 1 : 0.45; toast(R.ch.bookmark ? 'Chapter bookmarked' : 'Bookmark removed'); };
  // reader settings (global, or just this series)
  function renderRSettings() {
    const o = readerOpts();
    const own = !!(R.m && R.m.readerMode);
    const seg = (k, opts) => `<div class="seg">${opts.map(([v, l]) => `<button data-k="${k}" data-v="${v}" class="${String(o[k]) === String(v) ? 'on' : ''}">${l}</button>`).join('')}</div>`;
    $('rSettings').innerHTML = `<div class="r"><span>Mode</span>${seg('mode', [['rtl', 'Right to left'], ['ltr', 'Left to right'], ['vertical', 'Vertical'], ['webtoon', 'Webtoon']])}</div>
      ${o.mode === 'webtoon' ? `<div class="r"><span>Gaps</span>${seg('gaps', [[false, 'None'], [true, 'Small']])}</div><div class="r"><span>Width</span><input type="range" data-r="width" min="360" max="1600" step="40" value="${o.width}" style="flex:1"></div>`
        : `<div class="r"><span>Two pages</span>${seg('double', [[false, 'Off'], [true, 'On']])}</div><div class="r"><span>Fit</span>${seg('fit', [['screen', 'Screen'], ['width', 'Width'], ['height', 'Height']])}</div>`}
      <div class="r"><span>Background</span>${seg('bg', [['#000000', 'Black'], ['#2b2b2b', 'Gray'], ['#ffffff', 'White']])}</div>
      <div class="r"><span>Preload</span>${seg('preload', [[2, '2'], [4, '4'], [8, '8']])}</div>
      <label class="r" style="cursor:pointer"><input type="checkbox" id="rsOwn" ${own ? 'checked' : ''}> Only for this series</label>`;
  }
  $('rSet').onclick = (e) => { e.stopPropagation(); $('rSettings').hidden = !$('rSettings').hidden; if (!$('rSettings').hidden) renderRSettings(); };
  async function setReaderOpt(k, v) {
    if (k === 'double' || k === 'gaps') v = v === true || v === 'true';
    if (k === 'width' || k === 'preload') v = +v;
    if (R.m.readerMode) { R.m.readerMode[k] = v; await mangaDb.update(R.m._id, { readerMode: R.m.readerMode }); }
    else { settings.reader[k] = v; await wd.kv.set('settings', settings); }
    R.opts = readerOpts();
    layout();
    renderRSettings();
  }
  $('rSettings').addEventListener('click', async (e) => {
    e.stopPropagation();
    const b = e.target.closest('[data-k]');
    if (b) return setReaderOpt(b.dataset.k, b.dataset.v);
    if (e.target.id === 'rsOwn') {
      R.m.readerMode = e.target.checked ? { ...settings.reader } : null;
      await mangaDb.update(R.m._id, { readerMode: R.m.readerMode });
      R.opts = readerOpts();
      renderRSettings();
    }
  });
  $('rSettings').addEventListener('change', (e) => { if (e.target.dataset.r) setReaderOpt(e.target.dataset.r, e.target.value); });

  // ======================================================================= AniList tracking
  const AL = 'https://graphql.anilist.co';
  async function al(query, variables, needAuth) {
    const a = await wd.kv.get('anilist', {});
    if (needAuth && !a.token) throw new Error('Sign in to AniList first (More → Tracking).');
    const r = await wd.net.fetch(AL, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(a.token && needAuth ? { Authorization: `Bearer ${a.token}` } : {}) }, body: JSON.stringify({ query, variables }), timeout: 25 });
    const j = JSON.parse(r.text || '{}');
    if (j.errors && j.errors.length) throw new Error(`AniList: ${j.errors[0].message}`);
    return j.data;
  }
  async function syncTrack(m) {
    if (!m.track) return;
    const chs = await chaptersOf(m);
    const progress = Math.floor(Math.max(0, ...chs.filter((c) => c.read).map((c) => numF(c)).filter((n) => n < 1e9)));
    if (progress <= (m.track.progress || 0)) return;
    const status = m.track.total && progress >= m.track.total ? 'COMPLETED' : 'CURRENT';
    const d = await al('mutation($m:Int,$p:Int,$s:MediaListStatus){SaveMediaListEntry(mediaId:$m,progress:$p,status:$s){id progress status}}', { m: m.track.id, p: progress, s: status }, true);
    m.track = { ...m.track, entryId: d.SaveMediaListEntry.id, progress: d.SaveMediaListEntry.progress, status: d.SaveMediaListEntry.status };
    await mangaDb.update(m._id, { track: m.track });
    if (cur && cur.m._id === m._id) paintButtons();
  }
  async function trackDialog(m) {
    const a = await wd.kv.get('anilist', {});
    $('dlgTrack').showModal();
    if (!a.token) { $('trBody').innerHTML = '<p>Sign in to AniList first.</p><button class="wd-btn wd-btn-primary" id="trGo">Set up AniList</button>'; $('trGo').onclick = () => { $('dlgTrack').close(); showTab('more'); $('details').hidden = true; }; return; }
    if (m.track) {
      $('trBody').innerHTML = `<div class="wd-row" style="gap:12px">${m.track.cover ? `<img src="${esc(m.track.cover)}" style="width:60px;border-radius:6px" referrerpolicy="no-referrer" alt="">` : ''}<div style="flex:1"><b>${esc(m.track.title)}</b><div class="wd-small wd-muted">${m.track.total ? `${m.track.total} chapters` : 'Ongoing'}</div></div></div>
        <label>Status</label><select class="wd-select" id="trStatus">${['CURRENT', 'PLANNING', 'COMPLETED', 'PAUSED', 'DROPPED', 'REPEATING'].map((s) => `<option ${m.track.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
        <div class="wd-row" style="gap:8px"><div style="flex:1"><label>Chapters read</label><input class="wd-input" id="trProg" type="number" min="0" value="${m.track.progress || 0}"></div><div style="flex:1"><label>Score (0–10)</label><input class="wd-input" id="trScore" type="number" min="0" max="10" step="0.5" value="${m.track.score || 0}"></div></div>
        <div class="wd-row" style="gap:6px;margin-top:12px"><button class="wd-btn wd-btn-primary" id="trSave">Save</button><button class="wd-btn" id="trOpen">Open on AniList</button><div class="wd-spacer"></div><button class="wd-btn wd-btn-danger wd-btn-sm" id="trRemove">Stop tracking</button></div>`;
      $('trSave').onclick = async () => {
        try {
          const d = await al('mutation($m:Int,$p:Int,$s:MediaListStatus,$sc:Float){SaveMediaListEntry(mediaId:$m,progress:$p,status:$s,score:$sc){id progress status score}}', { m: m.track.id, p: +$('trProg').value, s: $('trStatus').value, sc: +$('trScore').value }, true);
          m.track = { ...m.track, entryId: d.SaveMediaListEntry.id, progress: d.SaveMediaListEntry.progress, status: d.SaveMediaListEntry.status, score: d.SaveMediaListEntry.score };
          await mangaDb.update(m._id, { track: m.track });
          toast('Saved to AniList', 'ok');
          $('dlgTrack').close();
          paintButtons();
        } catch (err) { fail(err); }
      };
      $('trOpen').onclick = () => wd.openUrl(m.track.url || `https://anilist.co/manga/${m.track.id}`);
      $('trRemove').onclick = async () => {
        try { if (m.track.entryId) await al('mutation($id:Int){DeleteMediaListEntry(id:$id){deleted}}', { id: m.track.entryId }, true); } catch (err) { fail(err); }
        m.track = null; await mangaDb.update(m._id, { track: null }); $('dlgTrack').close(); paintButtons();
      };
      return;
    }
    $('trBody').innerHTML = `<form id="trForm" class="wd-row" style="gap:6px"><input class="wd-input" id="trQ" value="${esc(m.title)}" style="flex:1"><button class="wd-btn">Search</button></form><div id="trRes" style="max-height:50vh;overflow:auto;margin-top:10px"></div>`;
    const search = async () => {
      $('trRes').innerHTML = '<span class="wd-muted">Searching…</span>';
      try {
        const d = await al('query($s:String){Page(perPage:12){media(search:$s,type:MANGA){id title{romaji english} coverImage{medium} chapters format status siteUrl startDate{year}}}}', { s: $('trQ').value });
        const res = d.Page.media;
        $('trRes').innerHTML = res.map((x, i) => `<div class="row" data-tr="${i}"><img src="${esc(x.coverImage.medium)}" referrerpolicy="no-referrer" alt=""><div style="flex:1;min-width:0"><b>${esc(x.title.english || x.title.romaji)}</b><div class="wd-small wd-muted">${esc(x.format || '')} · ${esc((x.status || '').toLowerCase())}${x.startDate.year ? ' · ' + x.startDate.year : ''}${x.chapters ? ` · ${x.chapters} ch.` : ''}</div></div><button class="wd-btn wd-btn-sm wd-btn-primary">Track</button></div>`).join('') || '<span class="wd-muted">No matches.</span>';
        $('trRes').onclick = async (e) => {
          const r = e.target.closest('[data-tr]');
          if (!r) return;
          const x = res[+r.dataset.tr];
          m.track = { id: x.id, title: x.title.english || x.title.romaji, cover: x.coverImage.medium, total: x.chapters, url: x.siteUrl, progress: 0 };
          try {
            const viewer = (await wd.kv.get('anilist', {})).user;
            const e2 = await al('query($m:Int,$u:Int){MediaList(mediaId:$m,userId:$u){id progress status score}}', { m: x.id, u: viewer && viewer.id }, true).catch(() => null);
            if (e2 && e2.MediaList) Object.assign(m.track, { entryId: e2.MediaList.id, progress: e2.MediaList.progress, status: e2.MediaList.status, score: e2.MediaList.score });
            await mangaDb.update(m._id, { track: m.track });
            await syncTrack(m);
            if (!m.track.entryId) { const d2 = await al('mutation($m:Int,$s:MediaListStatus){SaveMediaListEntry(mediaId:$m,status:$s){id progress status}}', { m: x.id, s: 'CURRENT' }, true); m.track.entryId = d2.SaveMediaListEntry.id; m.track.status = 'CURRENT'; await mangaDb.update(m._id, { track: m.track }); }
            toast(`Tracking on AniList: ${m.track.title}`, 'ok');
            $('dlgTrack').close();
            paintButtons();
          } catch (err) { fail(err); }
        };
      } catch (err) { $('trRes').innerHTML = `<div class="wd-error">${esc(err.message)}</div>`; }
    };
    $('trForm').onsubmit = (e) => { e.preventDefault(); search(); };
    search();
  }
  $('dTrack').onclick = () => trackDialog(cur.m);
  $('trClose').onclick = () => $('dlgTrack').close();

  // ======================================================================= more: settings, sources, local import, tracking, backup
  async function renderMore() {
    const a = await wd.kv.get('anilist', {});
    const chs = await chDb.find();
    const dls = chs.filter((c) => c.downloaded).length;
    $('more').innerHTML = `
      <div class="wd-card" style="margin-bottom:14px"><h3 style="margin:0 0 10px">Reading</h3>
        <div class="wd-row" style="gap:10px;flex-wrap:wrap"><label class="wd-small">Chapter language <select class="wd-select" id="stLang" style="width:auto">${Object.entries(LANGS).map(([k, l]) => `<option value="${k}" ${settings.lang === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
          <span class="wd-small">Content: ${['safe', 'suggestive', 'erotica', 'pornographic'].map((r) => `<label style="margin-right:8px"><input type="checkbox" data-rating="${r}" ${settings.ratings.includes(r) ? 'checked' : ''}> ${r}</label>`).join('')}</span></div>
        <div style="margin-top:8px" class="wd-small"><label><input type="checkbox" id="stSaver" ${settings.dataSaver ? 'checked' : ''}> Data saver (smaller pages from MangaDex)</label><br>
          <label><input type="checkbox" id="stAuto" ${settings.autoCheck ? 'checked' : ''}> Check the library for new chapters when the app opens (every 6 hours at most)</label><br>
          <label><input type="checkbox" id="stDel" ${settings.delAfterRead ? 'checked' : ''}> Delete downloaded chapters after reading them</label></div></div>
      <div class="wd-card" style="margin-bottom:14px"><h3 style="margin:0 0 10px">Sources</h3>
        <div class="wd-small wd-muted" style="margin-bottom:8px">MangaDex (manga) and the Internet Archive comics collection are built in. Add your own Komga server, a Suwayomi server to use Mihon extensions such as the keiyoushi repository (hundreds of manga, manhwa and comic sites), or import files from this device.</div>
        ${servers.filter((s) => !s.managed).map((s) => `<div class="wd-row" style="gap:8px;margin-bottom:6px;flex-wrap:wrap"><b style="flex:1">${esc(s.name)}</b><span class="wd-small wd-muted">${s.type === 'suwayomi' ? `Suwayomi · ${(suwaSrc[s._id] || []).length} sources · ` : 'Komga · '}${esc(s.url)}</span>${s.type === 'suwayomi' ? `<button class="wd-btn wd-btn-sm" data-ext="${s._id}">Extensions</button>` : ''}<button class="wd-btn wd-btn-sm wd-btn-ghost" data-rmsrv="${s._id}">Remove</button></div>`).join('')}
        <div id="suwaBox"></div>
        <div class="wd-row" style="gap:8px;flex-wrap:wrap"><button class="wd-btn" id="addKomga">＋ Komga server</button><button class="wd-btn" id="addSuwa">＋ Suwayomi server (extensions)</button><button class="wd-btn" id="impLocal">Import a folder (CBZ / ZIP / images)</button><button class="wd-btn" id="impFiles">Import CBZ files</button></div></div>
      <div class="wd-card" style="margin-bottom:14px"><h3 style="margin:0 0 10px">Tracking — AniList</h3>
        ${a.token ? `<div class="wd-row" style="gap:8px"><span style="flex:1">Signed in as <b>${esc((a.user || {}).name || '?')}</b>. Progress is sent when you finish chapters of tracked series.</span><button class="wd-btn wd-btn-sm" id="alOut">Sign out</button></div>`
          : `<ol class="wd-small" style="margin:0 0 8px 18px;padding:0;line-height:1.6"><li>On AniList open <a href="#" id="alDev">Settings → Developer</a> and create a client with redirect URL <code>https://anilist.co/api/v2/oauth/pin</code>.</li><li>Paste its client ID here and press Sign in.</li><li>Copy the token AniList shows and paste it below.</li></ol>
             <div class="wd-row" style="gap:6px;flex-wrap:wrap"><input class="wd-input" id="alId" placeholder="Client ID" value="${esc(a.clientId || '')}" style="width:140px"><button class="wd-btn" id="alSign">Sign in</button><input class="wd-input" id="alTok" placeholder="Paste the token" style="flex:1;min-width:160px"><button class="wd-btn wd-btn-primary" id="alSave">Save</button></div>`}</div>
      <div class="wd-card" style="margin-bottom:14px"><h3 style="margin:0 0 10px">Downloads</h3>
        <div class="wd-row" style="gap:8px"><span style="flex:1">${dls} chapter${dls === 1 ? '' : 's'} saved as CBZ in the app’s Manga folder.</span>${dls ? '<button class="wd-btn wd-btn-sm" id="dlOpen">Show folder</button><button class="wd-btn wd-btn-sm wd-btn-danger" id="dlWipe">Delete all</button>' : ''}</div></div>
      <div class="wd-card"><h3 style="margin:0 0 10px">Backup</h3>
        <div class="wd-small wd-muted" style="margin-bottom:8px">Library, categories, read marks, bookmarks, tracking and settings (not the downloaded files).</div>
        <div class="wd-row" style="gap:8px"><button class="wd-btn" id="bkExport">Create backup</button><button class="wd-btn" id="bkImport">Restore backup</button></div></div>`;
    drawSuwa();
  }

  // ======================================================================= Suwayomi run by Toolkit
  // On a computer Toolkit can download Suwayomi-Server itself and run it on 127.0.0.1, so the
  // keiyoushi extensions work without setting anything up by hand.
  const SW = { busy: '', status: null };
  const swApi = () => wd.suwayomi;
  const managedServer = () => servers.find((s) => s.type === 'suwayomi' && s.managed);
  async function suwaStatus() {
    if (!swApi()) return { supported: false };
    try { return (SW.status = await swApi().status()); } catch { return { supported: false }; }
  }
  async function drawSuwa() {
    const box = $('suwaBox');
    if (!box) return;
    const st = await suwaStatus();
    if (!st.supported) { box.innerHTML = ''; return; }
    const mb = st.size ? ` · ${Math.round(st.size / 1048576)} MB` : '';
    let body;
    if (SW.busy) body = `<span class="wd-small" style="flex:1">${esc(SW.busy)}</span>`;
    else if (st.installing) body = `<span class="wd-small" style="flex:1">${esc(st.installing.message)}</span>`;
    else if (!st.installed) body = `<span class="wd-small wd-muted" style="flex:1">Toolkit can download Suwayomi (about 330 MB, Java included) and run it on this computer, so extensions work without any setup.</span><button class="wd-btn wd-btn-primary" id="swInstall">Install and start</button>`;
    else if (st.running) body = `<span class="wd-small" style="flex:1">● Running ${esc(st.version || '')} at ${esc(st.url)}${mb}</span>${managedServer() ? `<button class="wd-btn wd-btn-sm" data-ext="${managedServer()._id}">Extensions</button>` : '<button class="wd-btn wd-btn-sm" id="swConnect">Use it</button>'}${st.managed ? '<button class="wd-btn wd-btn-sm" id="swStop">Stop</button>' : ''}`;
    else body = `<span class="wd-small" style="flex:1">Suwayomi ${esc(st.version || '')} is installed${mb}, not running.${st.error ? ` <span style="color:var(--wd-red)">${esc(st.error)}</span>` : ''}</span><button class="wd-btn wd-btn-sm wd-btn-primary" id="swStart">Start</button><button class="wd-btn wd-btn-sm wd-btn-ghost" id="swRemove">Remove</button>`;
    box.innerHTML = `<div class="wd-card" style="margin:6px 0 10px;padding:10px 12px"><div class="wd-row" style="gap:8px;flex-wrap:wrap"><b>Suwayomi in Toolkit</b>${body}</div>
      ${st.installed ? `<label class="wd-small" style="display:block;margin-top:6px"><input type="checkbox" id="swAuto" ${settings.suwaAuto !== false ? 'checked' : ''}> Start it when this app opens</label>` : ''}</div>`;
    if (st.installing || SW.busy) setTimeout(() => { if (tab === 'more') drawSuwa(); }, 1000);
  }
  /** Starts the Toolkit-run server and makes sure it is in the source list. */
  async function startManaged({ open } = {}) {
    SW.busy = 'Starting Suwayomi… the first start takes a minute.';
    drawSuwa();
    try {
      const st = await swApi().start();
      let s = managedServer();
      if (!s) { s = await serversDb.insert({ type: 'suwayomi', managed: true, name: 'Suwayomi (Toolkit)', url: st.url, user: '', pass: '' }); servers = await serversDb.find(); }
      else if (s.url !== st.url) { await serversDb.update(s._id, { url: st.url }); servers = await serversDb.find(); s = managedServer(); }
      await refreshSuwa(s).catch(() => {});
      if (open) openExtensions(s);
      return s;
    } finally { SW.busy = ''; if (tab === 'more') renderMore(); }
  }
  $('more').addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t || !swApi()) return;
    try {
      if (t.id === 'swInstall') {
        await swApi().install((p) => { SW.busy = p.message + (p.progress != null ? ` (${Math.round(p.progress * 100)}%)` : ''); const b = $('suwaBox'); if (b && tab === 'more') drawSuwa(); });
        SW.busy = '';
        await startManaged({ open: true });
      }
      if (t.id === 'swStart' || t.id === 'swConnect') await startManaged({ open: t.id === 'swConnect' });
      if (t.id === 'swStop') { await swApi().stop(); drawSuwa(); }
      if (t.id === 'swRemove') { await swApi().uninstall(true); drawSuwa(); }
    } catch (err) { SW.busy = ''; drawSuwa(); if (err.code !== 'cancelled') fail(err); }
  });
  $('more').addEventListener('change', async (e) => {
    if (e.target.id === 'swAuto') { settings.suwaAuto = e.target.checked; await wd.kv.set('settings', settings); }
  });
  $('more').addEventListener('change', async (e) => {
    const t = e.target;
    if (t.id === 'stLang') settings.lang = t.value;
    if (t.dataset.rating) settings.ratings = [...document.querySelectorAll('[data-rating]:checked')].map((x) => x.dataset.rating);
    if (t.id === 'stSaver') settings.dataSaver = t.checked;
    if (t.id === 'stAuto') settings.autoCheck = t.checked;
    if (t.id === 'stDel') settings.delAfterRead = t.checked;
    if (!settings.ratings.length) settings.ratings = ['safe'];
    await wd.kv.set('settings', settings);
    bState.items = [];
  });
  $('more').addEventListener('click', async (e) => {
    const t = e.target.closest('button,a');
    if (!t) return;
    if (t.id === 'addKomga') serverDialog('komga');
    if (t.id === 'addSuwa') serverDialog('suwayomi');
    if (t.dataset.ext) openExtensions(servers.find((s) => s._id === t.dataset.ext));
    if (t.dataset.rmsrv) { if (confirm('Remove this server? Series from it stay in your library but can’t be opened until you add it again.')) { await serversDb.remove(t.dataset.rmsrv); delete suwaSrc[t.dataset.rmsrv]; await wd.kv.set('suwaSources', suwaSrc); servers = await serversDb.find(); renderMore(); } }
    if (t.id === 'impLocal') importFolder();
    if (t.id === 'impFiles') importFiles();
    if (t.id === 'alDev') { e.preventDefault(); wd.openUrl('https://anilist.co/settings/developer'); }
    if (t.id === 'alSign') { const id = $('alId').value.trim(); if (!/^\d+$/.test(id)) return toast('Enter the numeric client ID first', 'error'); await wd.kv.set('anilist', { clientId: id }); wd.openUrl(`https://anilist.co/api/v2/oauth/authorize?client_id=${id}&response_type=token`); }
    if (t.id === 'alSave') {
      const token = $('alTok').value.trim();
      if (!token) return;
      await wd.kv.set('anilist', { clientId: $('alId').value.trim(), token });
      try { const d = await al('{Viewer{id name}}', {}, true); await wd.kv.set('anilist', { clientId: $('alId').value.trim(), token, user: d.Viewer }); toast(`Signed in as ${d.Viewer.name}`, 'ok'); }
      catch (err) { await wd.kv.set('anilist', { clientId: $('alId').value.trim() }); fail(err); }
      renderMore();
    }
    if (t.id === 'alOut') { await wd.kv.set('anilist', {}); renderMore(); }
    if (t.id === 'dlOpen') wd.files.openFolder((await wd.files.downloadsDir()) + '/Manga').catch(fail);
    if (t.id === 'dlWipe') { if (confirm('Delete every downloaded chapter?')) { for (const c of (await chDb.find()).filter((x) => x.downloaded)) await deleteDownload(c); renderMore(); } }
    if (t.id === 'bkExport') backup();
    if (t.id === 'bkImport') restore();
  });
  let kmType = 'komga';
  function serverDialog(type) {
    kmType = type;
    const suwa = type === 'suwayomi';
    $('kmForm').reset(); $('kmErr').textContent = '';
    $('kmTitle').textContent = suwa ? 'Add a Suwayomi server' : 'Add a Komga server';
    $('kmHelp').innerHTML = suwa
      ? 'Suwayomi-Server runs Mihon extensions on a computer, so every site of the <a href="#" data-open="https://github.com/keiyoushi/extensions">keiyoushi repository</a> can be browsed here. <a href="#" data-open="https://github.com/Suwayomi/Suwayomi-Server/releases/latest">Download Suwayomi</a>, start it, then add its address (port 4567 by default). User and password only if you turned on its sign-in.'
      : 'Your own Komga library becomes a source you can browse, read and sync progress with. Sign-in details stay on this device.';
    $('kmUrl').placeholder = suwa ? 'http://127.0.0.1:4567' : 'http://192.168.1.10:25600';
    if (suwa) $('kmUrl').value = 'http://127.0.0.1:4567';
    $('kmName').placeholder = suwa ? 'Suwayomi' : 'My Komga';
    $('kmUserL').textContent = suwa ? 'User (optional)' : 'Email / user';
    $('kmUser').required = !suwa;
    $('dlgKomga').showModal();
  }
  $('kmHelp').onclick = (e) => { const a = e.target.closest('[data-open]'); if (a) { e.preventDefault(); wd.openUrl(a.dataset.open); } };
  $('kmCancel').onclick = () => $('dlgKomga').close();
  $('kmForm').onsubmit = async (e) => {
    e.preventDefault();
    const suwa = kmType === 'suwayomi';
    const s = { type: kmType, url: $('kmUrl').value.trim().replace(/\/+$/, ''), name: $('kmName').value.trim() || (suwa ? 'Suwayomi' : 'Komga'), user: $('kmUser').value.trim(), pass: $('kmPass').value };
    if (!/^https?:\/\//.test(s.url)) s.url = 'http://' + s.url;
    $('kmErr').textContent = 'Connecting…';
    try {
      await (suwa ? S.suwayomi({ ...s, _id: 'test' }) : S.komga({ ...s, _id: 'test' })).test();
      const saved = await serversDb.insert(s);
      servers = await serversDb.find();
      $('dlgKomga').close();
      toast(`Added ${s.name}`, 'ok');
      renderMore();
      if (suwa) { await refreshSuwa(saved); openExtensions(servers.find((x) => x._id === saved._id) || saved); }
    } catch (err) { $('kmErr').textContent = err.code === 'auth' ? 'Wrong user or password.' : err.message; }
  };

  // ======================================================================= Suwayomi extensions
  async function refreshSuwa(server) {
    try { suwaSrc[server._id] = await S.suwayomi(server).sources(); await wd.kv.set('suwaSources', suwaSrc); }
    catch (err) { if (!suwaSrc[server._id]) suwaSrc[server._id] = []; throw err; }
  }
  const EXT = { server: null, list: [], busy: new Set() };
  async function openExtensions(server, refresh = false) {
    if (!server) return;
    EXT.server = server;
    const api = S.suwayomi(server);
    if (!$('dlgExt').open) $('dlgExt').showModal();
    $('exInfo').textContent = refresh ? 'Downloading the extension list…' : 'Loading…';
    $('exBody').innerHTML = '';
    try {
      EXT.list = await api.extensions(refresh);
      if (!EXT.list.length && !refresh) EXT.list = await api.extensions(true);
    } catch (err) { $('exInfo').textContent = err.message; return; }
    const langs = [...new Set(EXT.list.map((x) => x.lang))].sort();
    const keep = $('exLang').value;
    $('exLang').innerHTML = `<option value="mine">My language (${esc(settings.lang)} + all)</option><option value="">Every language</option>${langs.map((l) => `<option value="${esc(l)}">${esc(LANGS[l] || l)}</option>`).join('')}`;
    if (keep && [...$('exLang').options].some((o) => o.value === keep)) $('exLang').value = keep;
    drawExtensions();
  }
  function drawExtensions() {
    const nsfwOk = settings.ratings.some((r) => r === 'erotica' || r === 'pornographic');
    const q = $('exQ').value.trim().toLowerCase(), lang = $('exLang').value, show = $('exShow').value;
    const base = settings.lang.split('-')[0];
    const all = EXT.list;
    let list = all.filter((x) => (nsfwOk || !x.isNsfw)
      && (!q || x.name.toLowerCase().includes(q) || x.pkgName.toLowerCase().includes(q))
      && (lang === '' || (lang === 'mine' ? x.isInstalled || ['all', 'multi', settings.lang, base].includes(x.lang) : x.lang === lang))
      && (show === 'all' || (show === 'installed' ? x.isInstalled : x.hasUpdate)));
    list.sort((a, b) => (b.hasUpdate - a.hasUpdate) || (b.isInstalled - a.isInstalled) || a.name.localeCompare(b.name));
    const inst = all.filter((x) => x.isInstalled).length;
    $('exInfo').innerHTML = all.length
      ? `${all.length} extensions available · ${inst} installed. Installed ones show up as sources in Browse.${nsfwOk ? '' : ' Adult extensions are hidden (turn on erotica in Reading → Content to see them).'}`
      : `No extension repository on this server yet. <button class="wd-btn wd-btn-sm wd-btn-primary" id="exKeiyoushi">Add the keiyoushi repository</button>`;
    const shown = list.slice(0, 300);
    const icon = (x) => (x.iconUrl && !EXT.server.user ? `<img src="${esc(/^https?:/.test(x.iconUrl) ? x.iconUrl : EXT.server.url + x.iconUrl)}" alt="" loading="lazy" style="width:32px;height:32px;border-radius:6px;flex:none">` : '<span style="width:32px;text-align:center;flex:none">🧩</span>');
    $('exBody').innerHTML = (all.length && !list.length ? '<div class="wd-empty">No extension matches.</div>' : '')
      + shown.map((x) => `<div class="wd-row" style="gap:10px;padding:6px 0;border-bottom:1px solid var(--wd-border)">${icon(x)}<div style="flex:1;min-width:0"><div class="wd-ellipsis"><b>${esc(x.name)}</b>${x.isNsfw ? ' <span class="wd-badge wd-badge-red">18+</span>' : ''}</div><div class="wd-small wd-muted">${esc(LANGS[x.lang] || x.lang)} · v${esc(x.versionName)}</div></div>${EXT.busy.has(x.pkgName) ? '<span class="wd-small wd-muted">Working…</span>' : x.hasUpdate ? `<button class="wd-btn wd-btn-sm wd-btn-primary" data-exop="update" data-pkg="${esc(x.pkgName)}">Update</button>` : ''}${EXT.busy.has(x.pkgName) ? '' : x.isInstalled ? `<button class="wd-btn wd-btn-sm wd-btn-ghost" data-exop="uninstall" data-pkg="${esc(x.pkgName)}">Uninstall</button>` : `<button class="wd-btn wd-btn-sm" data-exop="install" data-pkg="${esc(x.pkgName)}">Install</button>`}</div>`).join('')
      + (list.length > shown.length ? `<div class="wd-small wd-muted" style="padding:8px 0">${list.length - shown.length} more; search to narrow the list.</div>` : '');
  }
  $('exClose').onclick = () => { $('dlgExt').close(); if (tab === 'more') renderMore(); };
  $('exRefresh').onclick = () => openExtensions(EXT.server, true);
  $('exQ').oninput = debounce(drawExtensions, 200);
  $('exLang').onchange = drawExtensions;
  $('exShow').onchange = drawExtensions;
  $('dlgExt').addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    const api = S.suwayomi(EXT.server);
    if (t.id === 'exKeiyoushi') {
      $('exInfo').textContent = 'Adding the keiyoushi repository and downloading its list…';
      try {
        const how = await api.addKeiyoushi();
        toast(how === 'store' ? 'Added the keiyoushi repository' : 'Added the keiyoushi repository (older Suwayomi: if no extensions appear, update Suwayomi)', 'ok');
        await openExtensions(EXT.server, true);
      } catch (err) { $('exInfo').textContent = err.message; }
      return;
    }
    const pkg = t.dataset.pkg, op = t.dataset.exop;
    if (!pkg || !op) return;
    EXT.busy.add(pkg); drawExtensions();
    try {
      const r = await api.setExtension(pkg, { [op]: true });
      const x = EXT.list.find((y) => y.pkgName === pkg);
      if (x) Object.assign(x, r);
      await refreshSuwa(EXT.server).catch(() => {});
      bState.items = [];
      toast(`${x ? x.name : pkg}: ${op === 'uninstall' ? 'removed' : op === 'update' ? 'updated' : 'installed'}`, 'ok');
    } catch (err) { fail(err); }
    EXT.busy.delete(pkg); drawExtensions();
  });
  async function addLocalSeries(groups) {
    let nS = 0, nC = 0;
    for (const g of groups) {
      const m = await getManga('local', g.path, { title: g.title });
      if (!m.inLibrary) await mangaDb.update(m._id, { inLibrary: true, addedAt: new Date().toISOString(), lastChecked: new Date().toISOString() });
      const have = new Set((await chDb.find({ mangaId: m._id })).map((c) => c.sid));
      for (const c of g.chapters) {
        const sid = c.path || c.images[0];
        if (have.has(sid)) continue;
        await chDb.insert({ mangaId: m._id, sid, num: c.num, vol: '', title: c.name, path: c.path || null, images: c.images || null, pages: c.images ? c.images.length : null, read: false, lastPage: 0, date: new Date().toISOString() });
        nC++;
      }
      if (!m.cover) {
        // Cover: first page of the first chapter.
        try {
          const ps = await S.local.pages(g.chapters[0]);
          const u = ps[0].url || (await ps[0].fetch());
          const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = u; });
          const c = document.createElement('canvas'); c.width = 240; c.height = Math.round((240 * im.height) / im.width);
          c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
          await mangaDb.update(m._id, { cover: c.toDataURL('image/jpeg', 0.78) });
        } catch {}
      }
      nS++;
    }
    toast(`Imported ${nS} series · ${nC} new chapters`, 'ok');
  }
  async function importFolder() {
    try {
      const r = await wd.files.pickFolder({ extensions: ['cbz', 'zip', 'jpg', 'jpeg', 'png', 'webp', 'gif', 'avif', 'cbr', 'rar'] });
      if (!r) return;
      const rar = r.files.filter((f) => /\.(cbr|rar)$/i.test(f.name)).length;
      await addLocalSeries(S.local.group(r.path, r.files));
      if (rar) toast(`${rar} CBR/RAR file${rar === 1 ? ' was' : 's were'} skipped — convert them to CBZ first.`, 'error');
    } catch (err) { fail(err); }
  }
  async function importFiles() {
    try {
      const fs = await wd.files.pick({ extensions: ['cbz', 'zip'], multiple: true, remember: true });
      if (!fs || !fs.length) return;
      const root = fs[0].path.replace(/[\\/][^\\/]*$/, '');
      await addLocalSeries(S.local.group(root, fs));
    } catch (err) { fail(err); }
  }
  async function backup() {
    const lib = await mangaDb.find({ inLibrary: true });
    const ids = new Set(lib.map((m) => m._id));
    const chs = (await chDb.find()).filter((c) => ids.has(c.mangaId) && (c.read || c.bookmark || c.lastPage));
    const data = { app: 'AIOToolKit Manga', version: 1, created: new Date().toISOString(), settings, categories: cats, manga: lib.map(({ _id, source, sid, title, cover, author, status, categories, track, readerMode, addedAt }) => ({ _id, source, sid, title, cover: typeof cover === 'string' && cover.length < 400 ? cover : null, author, status, categories, track, readerMode, addedAt })), chapters: chs.map(({ mangaId, sid, num, read, bookmark, lastPage, readAt }) => ({ mangaId, sid, num, read, bookmark, lastPage, readAt })) };
    const r = await wd.files.save({ name: `manga-backup-${new Date().toLocaleDateString('en-CA')}.json`, text: JSON.stringify(data, null, 1), subdir: 'Backups' });
    toast(`Backup saved: ${r.name}`, 'ok');
  }
  async function restore() {
    try {
      const [f] = await wd.files.pick({ extensions: ['json'] });
      if (!f) return;
      const data = JSON.parse(await (await fetch((await wd.files.url(f.path)).url)).text());
      if (!data.manga) throw new Error('That is not a manga backup.');
      if (data.categories) { for (const c of data.categories) if (!cats.some((x) => x.id === c.id)) cats.push(c); await saveCats(); }
      let n = 0;
      for (const bm of data.manga) {
        try { sourceOf(bm.source); } catch { continue; }
        const m = await getManga(bm.source, bm.sid, bm);
        await mangaDb.update(m._id, { inLibrary: true, categories: bm.categories || [], track: bm.track || null, readerMode: bm.readerMode || null, addedAt: bm.addedAt || new Date().toISOString() });
        const marks = data.chapters.filter((c) => c.mangaId === bm._id);
        if (marks.length && m.source !== 'local') { try { await syncChapters(m, { quiet: true }); } catch {} }
        const mine = await chDb.find({ mangaId: m._id });
        for (const mk of marks) { const c = mine.find((x) => x.sid === mk.sid); if (c) await chDb.update(c._id, { read: mk.read, bookmark: mk.bookmark, lastPage: mk.lastPage || 0, readAt: mk.readAt || null }); }
        n++;
      }
      toast(`Restored ${n} series`, 'ok');
      showTab('library');
    } catch (err) { fail(err); }
  }

  // ======================================================================= start
  (async () => {
    settings = { ...DEFAULTS, ...(await wd.kv.get('settings', {})) };
    settings.reader = { ...DEFAULTS.reader, ...(settings.reader || {}) };
    cats = await wd.kv.get('categories', []);
    servers = await serversDb.find();
    suwaSrc = await wd.kv.get('suwaSources', {});
    for (const s of servers.filter((x) => x.type === 'suwayomi' && !x.managed)) refreshSuwa(s).then(() => { if (tab === 'browse') initBrowse(); }).catch(() => {});
    if (managedServer() && settings.suwaAuto !== false) {
      suwaStatus().then((st) => (st.installed && !st.installing ? startManaged() : null)).then(() => { if (tab === 'browse') initBrowse(); }).catch(() => {});
    }
    for (const id of ['libFilter', 'libSort', 'libView']) $(id).value = await wd.kv.get(id, $(id).value);
    const lib = await mangaDb.find({ inLibrary: true });
    showTab(lib.length ? 'library' : 'browse');
    const last = await wd.kv.get('lastUpdate', null);
    if (settings.autoCheck && lib.some((m) => m.source !== 'local') && (!last || Date.now() - Date.parse(last) > 6 * 3600000)) checkUpdates(false);
  })();
})();
