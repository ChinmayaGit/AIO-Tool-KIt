(() => {
  const wd = window.webdeck;
  const MS = window.MusicServers;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);
  const toast = (m, k) => wd.ui.toast(m, k);
  const fail = (e) => toast(e.message || String(e), 'error');
  // Material icons as inline SVG (works offline).
  const ICON = {
    play: 'M8 5v14l11-7z', pause: 'M6 19h4V5H6v14zm8-14v14h4V5h-4z',
    next: 'M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z', prev: 'M6 6h2v12H6zm3.5 6 8.5 6V6z',
    shuffle: 'M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z',
    repeat: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z',
    repeatOne: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4zm-4-2V9h-1l-2 1v1h1.5v4H13z',
    heart: 'M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z',
    heartOutline: 'M16.5 3c-1.74 0-3.41.81-4.5 2.09C10.91 3.81 9.24 3 7.5 3 4.42 3 2 5.42 2 8.5c0 3.78 3.4 6.86 8.55 11.54L12 21.35l1.45-1.32C18.6 15.36 22 12.28 22 8.5 22 5.42 19.58 3 16.5 3zm-4.4 15.55-.1.1-.1-.1C7.14 14.24 4 11.39 4 8.5 4 6.5 5.5 5 7.5 5c1.54 0 3.04.99 3.57 2.36h1.87C13.46 5.99 14.96 5 16.5 5c2 0 3.5 1.5 3.5 3.5 0 2.89-3.14 5.74-7.9 10.05z',
    close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
    eq: 'M10 20h4V4h-4v16zm-6 0h4v-8H4v8zM16 9v11h4V9h-4z',
    more: 'M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z',
    note: 'M12 3v10.55A4 4 0 1 0 14 17V7h4V3h-6z',
  };
  const svg = (name) => `<svg class="i" viewBox="0 0 24 24"><path d="${ICON[name]}"/></svg>`;
  const HUES = [[350, 280], [200, 250], [160, 200], [25, 345], [45, 15], [265, 310], [190, 140]];
  function coverStyle(key) {
    let h = 0;
    for (const ch of String(key || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const [a, b] = HUES[h % HUES.length];
    return `background:linear-gradient(135deg,hsl(${a} 75% 52%),hsl(${b} 70% 38%))`;
  }
  const tracksDb = wd.db.collection('tracks');
  const AUDIO_EXT = ['mp3', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus', 'oga', 'alac', 'aif', 'aiff'];
  const fmtT = (s) => (!isFinite(s) || s < 0 ? '0:00' : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`);
  const fmtLong = (s) => (s < 60 ? `${Math.round(s)} s` : s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.round(s / 60)} min`);
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  function parseName(name) {
    const base = name.replace(/\.[^.]+$/, '').replace(/^\d{1,3}[\s.\-_]+/, '').replace(/_/g, ' ');
    const parts = base.split(' - ');
    return parts.length >= 2 ? { artist: parts[0].trim(), title: parts.slice(1).join(' - ').trim() } : { artist: '', title: base.trim() };
  }

  // ================================================================ state
  let settings = { crossfade: 0, gapless: true, format: 'raw', maxBitRate: 0, scrobble: true, lrclib: true };
  let servers = []; // configs
  const clients = new Map();
  let source = 'device'; // 'device' or a server id
  let tab = 'library';
  const client = () => (source === 'device' ? null : clients.get(source));
  const clientFor = (t) => (t && t.serverId ? clients.get(t.serverId) : null);

  async function saveServers() { await wd.kv.set('servers', [...clients.values()].map((c) => c.cfg)); }

  // ================================================================ source + tabs
  const DEVICE_TABS = [['library', 'My music'], ['favs', 'Favorites'], ['free', 'Discover']];
  const SERVER_TABS = [['home', 'Home'], ['albums', 'Albums'], ['artists', 'Artists'], ['genres', 'Genres'], ['playlists', 'Playlists'], ['starred', 'Favorites']];

  function renderSource() {
    $('source').innerHTML = `<option value="device">This device</option>${[...clients.values()].map((c) => `<option value="${c.cfg.id}">${esc(c.cfg.name)}</option>`).join('')}<option value="__add">＋ Connect a server…</option>`;
    $('source').value = source;
    const tabs = source === 'device' ? DEVICE_TABS : SERVER_TABS;
    if (!tabs.some(([k]) => k === tab)) tab = tabs[0][0];
    $('tabs').innerHTML = tabs.map(([k, l]) => `<button class="wd-tab" data-tab="${k}" aria-selected="${k === tab}">${l}</button>`).join('');
    showTab();
  }

  function showTab() {
    for (const b of $('tabs').children) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    const isDev = source === 'device';
    $('library').hidden = !(isDev && tab === 'library');
    $('favs').hidden = !(isDev && tab === 'favs');
    $('free').hidden = !(isDev && tab === 'free');
    $('server').hidden = isDev;
    if (isDev) {
      $('sub').textContent = `${plural(library.length, 'song')} on this device`;
      if (tab === 'favs') renderFavs();
      if (tab === 'library') renderLibrary();
    } else {
      const c = client();
      $('sub').textContent = c ? `${c.cfg.serverType || ''} ${c.cfg.serverVersion || ''} · ${c.cfg.user}`.trim() : '';
      nav = [];
      $('sq').value = '';
      openPage({ page: tab });
    }
  }

  $('source').onchange = () => {
    if ($('source').value === '__add') { $('source').value = source; openServerDialog(); return; }
    source = $('source').value;
    wd.kv.set('source', source).catch(() => {});
    tab = source === 'device' ? 'library' : 'home';
    renderSource();
  };
  $('tabs').onclick = (e) => { const b = e.target.closest('[data-tab]'); if (b) { tab = b.dataset.tab; showTab(); } };

  // ================================================================ device library (local files)
  let library = [];
  async function loadLibrary() {
    library = await tracksDb.find(null, { sort: 'title' });
    if (source === 'device') { renderLibrary(); $('sub').textContent = `${plural(library.length, 'song')} on this device`; }
  }
  async function addFiles(files, folder) {
    const known = new Set(library.map((t) => t.path));
    let added = 0;
    for (const f of files) {
      if (known.has(f.path) || !AUDIO_EXT.includes(f.ext)) continue;
      const { artist, title } = parseName(f.name);
      await tracksDb.insert({ path: f.path, name: f.name, title, artist, album: folder || '', size: f.size, fav: false });
      added++;
    }
    await loadLibrary();
    toast(added ? `Added ${plural(added, 'song')}` : 'No new songs found', added ? 'ok' : undefined);
  }
  $('addFolder').onclick = async () => {
    try { const r = await wd.files.pickFolder({ extensions: AUDIO_EXT }); if (r) await addFiles(r.files, r.name); } catch (e) { fail(e); }
  };
  $('addFiles').onclick = async () => {
    try { await addFiles(await wd.files.pick({ type: 'audio', multiple: true, remember: true })); } catch (e) { fail(e); }
  };
  $('filter').oninput = renderLibrary;

  const views = { lib: [], fav: [], free: [], srv: [] };
  const sameTrack = (a, b) => !!a && !!b && (a.serverId ? a.serverId === b.serverId && a.id === b.id : a.path ? a.path === b.path : a.url === b.url);

  function trackRow(t, i, listName) {
    const playing = sameTrack(current, t);
    return `<div class="track ${playing ? 'playing' : ''}" data-list="${listName}" data-i="${i}">
      <span class="n" style="${coverStyle(t.album || t.title)}">${playing && !engine.paused() ? svg('eq') : esc((t.title || '?').trim().charAt(0).toUpperCase())}</span>
      <div style="min-width:0"><div class="wd-ellipsis">${esc(t.title)}</div><div class="wd-small wd-muted wd-ellipsis">${esc([t.artist, t.album].filter(Boolean).join(' · '))}</div></div>
      ${t._id ? `<button class="icon-btn heart ${t.fav ? 'on' : ''}" data-fav="${t._id}" title="Favorite">${svg(t.fav ? 'heart' : 'heartOutline')}</button>` : '<span></span>'}
      ${t._id ? `<button class="icon-btn" data-more="${listName}:${i}" title="More">${svg('more')}</button>` : '<span></span>'}
    </div>`;
  }
  function renderLibrary() {
    const q = $('filter').value.toLowerCase();
    views.lib = library.filter((t) => !q || `${t.title} ${t.artist} ${t.album}`.toLowerCase().includes(q));
    $('tracks').innerHTML = views.lib.map((t, i) => trackRow(t, i, 'lib')).join('') ||
      '<div class="wd-empty"><div class="wd-empty-icon">💿</div>Add a music folder to get started, explore Discover, or connect your Navidrome / Jellyfin server from the menu above.</div>';
  }
  function renderFavs() {
    views.fav = library.filter((t) => t.fav);
    $('favTracks').innerHTML = views.fav.map((t, i) => trackRow(t, i, 'fav')).join('') || '<div class="wd-empty">Tap ♡ on any song to add it here.</div>';
  }
  $('playAll').onclick = () => views.lib.length && playList(views.lib, shuffle ? Math.floor(Math.random() * views.lib.length) : 0);

  // ================================================================ Internet Archive (free music)
  $('fForm').onsubmit = async (e) => {
    e.preventDefault();
    const q = $('fq').value.trim();
    if (!q) return;
    const col = $('fcol').value;
    const colQ = col === 'all' ? '(collection:(netlabels OR etree OR opensource_audio OR audio_music))' : `collection:(${col})`;
    $('freeOut').innerHTML = '<div class="wd-muted">Searching…</div>';
    try {
      const url = `https://archive.org/advancedsearch.php?q=${encodeURIComponent(`(${q}) AND mediatype:audio AND ${colQ}`)}&fl[]=identifier&fl[]=title&fl[]=creator&fl[]=year&fl[]=downloads&sort[]=downloads+desc&rows=40&output=json`;
      const d = (await wd.net.fetch(url, { timeout: 25 })).json();
      const docs = d.response.docs;
      $('freeOut').innerHTML = docs.length ? `<div class="albums">${docs.map((a) => `<div class="album" data-ia="${esc(a.identifier)}">
          <img src="https://archive.org/services/img/${esc(a.identifier)}" loading="lazy" alt="">
          <div class="t">${esc(Array.isArray(a.title) ? a.title[0] : a.title)}</div><div class="wd-small wd-muted wd-ellipsis">${esc([].concat(a.creator || []).join(', '))}${a.year ? ' · ' + esc(a.year) : ''}</div></div>`).join('')}</div>`
        : '<div class="wd-empty">Nothing found. Try another search.</div>';
    } catch (err) { $('freeOut').innerHTML = `<div class="wd-error">${esc(err.message)}</div>`; }
  };
  $('freeOut').addEventListener('click', async (e) => {
    const a = e.target.closest('[data-ia]');
    if (a) return openIa(a.dataset.ia);
    if (e.target.id === 'backFree') return $('fForm').requestSubmit();
    const dl = e.target.closest('[data-dl]');
    if (dl) {
      const t = views.free[+dl.dataset.dl];
      dl.disabled = true;
      try {
        const d = await wd.net.download(t.url, { name: t.file, subdir: `Music/${t.album.replace(/[\\/:*?"<>|]/g, '').slice(0, 80)}`, onProgress: (p) => (dl.textContent = p.total ? Math.round((p.received / p.total) * 100) + '%' : '…') });
        await tracksDb.insert({ path: d.path, name: d.name, title: t.title, artist: t.artist, album: t.album, fav: false });
        await loadLibrary();
        dl.textContent = '✓ Saved';
      } catch (err) { fail(err); dl.disabled = false; dl.textContent = 'Download'; }
      return;
    }
    if (e.target.id === 'dlAll') {
      e.target.disabled = true;
      for (const [i] of views.free.entries()) {
        const b = document.querySelector(`[data-dl="${i}"]`);
        if (b && !b.disabled) { b.click(); await new Promise((r) => setTimeout(r, 300)); }
      }
    }
  });
  async function openIa(id) {
    $('freeOut').innerHTML = '<div class="wd-muted">Loading tracks…</div>';
    try {
      const meta = (await wd.net.fetch(`https://archive.org/metadata/${encodeURIComponent(id)}`, { timeout: 25 })).json();
      const m = meta.metadata || {};
      const album = [].concat(m.title || id)[0];
      const artist = [].concat(m.creator || '')[0];
      let files = (meta.files || []).filter((f) => /\.mp3$/i.test(f.name) && !f.private);
      if (!files.length) files = (meta.files || []).filter((f) => /\.(m4a|ogg|flac|wav)$/i.test(f.name) && !f.private);
      const seen = new Set();
      files = files.filter((f) => { const k = f.name.replace(/\.[^.]+$/, '').replace(/_vbr$|_64kb$/i, ''); if (seen.has(k)) return false; seen.add(k); return true; });
      files.sort((a, b) => (parseInt(a.track, 10) || 0) - (parseInt(b.track, 10) || 0) || a.name.localeCompare(b.name));
      views.free = files.map((f) => ({
        title: f.title || parseName(f.name).title, artist: f.creator || artist || '', album,
        url: `https://archive.org/download/${encodeURIComponent(id)}/${f.name.split('/').map(encodeURIComponent).join('/')}`, file: f.name.split('/').pop(),
        duration: +f.length || 0, cover: `https://archive.org/services/img/${id}`,
      }));
      $('freeOut').innerHTML = `<div class="wd-row" style="margin-bottom:12px;align-items:flex-start">
          <img src="https://archive.org/services/img/${esc(id)}" style="width:140px;border-radius:10px" alt="">
          <div class="wd-grow"><h2>${esc(album)}</h2><div class="wd-muted">${esc(artist)}${m.date ? ' · ' + esc(String(m.date).slice(0, 10)) : ''}</div>
            <div class="wd-small wd-muted" style="margin-top:4px">${esc(m.licenseurl ? 'License: ' + m.licenseurl : 'Internet Archive')}</div>
            <div class="wd-row" style="margin-top:10px"><button class="wd-btn wd-btn-primary" id="playAlbum">▶ Play</button><button class="wd-btn" id="dlAll">Download all</button><button class="wd-btn wd-btn-ghost" id="backFree">← Results</button></div></div></div>
        ${views.free.map((t, i) => `<div class="track" data-list="free" data-i="${i}"><span class="n">${i + 1}</span><div style="min-width:0"><div class="wd-ellipsis">${esc(t.title)}</div><div class="wd-small wd-muted">${esc(t.artist)}${t.duration ? ' · ' + fmtT(t.duration) : ''}</div></div>
          <span></span><button class="wd-btn wd-btn-sm" data-dl="${i}">Download</button></div>`).join('') || '<div class="wd-empty">No playable tracks in this item.</div>'}`;
      $('playAlbum').onclick = () => views.free.length && playList(views.free, 0);
    } catch (err) { $('freeOut').innerHTML = `<div class="wd-error">${esc(err.message)}</div>`; }
  }

  // ================================================================ server pages
  let nav = []; // page stack
  let pageToken = 0;
  const out = () => $('sOut');

  const cardAlbum = (a, i, list) => `<div class="album" data-album="${esc(a.id)}" data-ctx="${list}:${i}">${a.cover ? `<img src="${esc(a.cover)}" loading="lazy" alt="" onerror="this.outerHTML='<div class=ph style=\\'${coverStyle(a.name)}\\'>💿</div>'">` : `<div class="ph" style="${coverStyle(a.name)}">💿</div>`}
    <div class="t">${esc(a.name)}</div><div class="s">${esc([a.artist, a.year || ''].filter(Boolean).join(' · '))}</div></div>`;
  const cardArtist = (a) => `<div class="album artist" data-artist="${esc(a.id)}">${a.cover ? `<img src="${esc(a.cover)}" loading="lazy" alt="" onerror="this.outerHTML='<div class=ph style=\\'${coverStyle(a.name)}\\'>🎤</div>'">` : `<div class="ph" style="${coverStyle(a.name)}">🎤</div>`}
    <div class="t">${esc(a.name)}</div><div class="s">${a.albumCount ? plural(a.albumCount, 'album') : ''}</div></div>`;

  function songRow(s, i, opts = {}) {
    const playing = sameTrack(current, s);
    const c = clientFor(s);
    return `<div class="track srv ${playing ? 'playing' : ''}" data-list="srv" data-i="${i}">
      ${s.cover ? `<img class="cv" src="${esc(s.cover)}" loading="lazy" alt="" onerror="this.outerHTML='<span class=n style=\\'${coverStyle(s.album)}\\'>♪</span>'">` : `<span class="n" style="${coverStyle(s.album || s.title)}">${opts.num ? s.track || i + 1 : '♪'}</span>`}
      <div style="min-width:0"><div class="wd-ellipsis">${playing && !engine.paused() ? '<span style="color:var(--m-primary)">▶ </span>' : ''}${esc(s.title)}</div><div class="wd-small wd-muted wd-ellipsis">${esc([s.artist, opts.noAlbum ? '' : s.album].filter(Boolean).join(' · '))}</div></div>
      ${c && c.kind === 'subsonic' && opts.rating !== false ? `<span class="stars hide-sm" data-rate="${i}">${[1, 2, 3, 4, 5].map((n) => `<button data-star="${n}" class="${n <= (s.rating || 0) ? 'on' : ''}">★</button>`).join('')}</span>` : '<span></span>'}
      <span class="d">${fmtT(s.duration)}</span>
      <span style="display:flex"><button class="icon-btn heart ${s.starred ? 'on' : ''}" data-sstar="${i}" title="Favorite">${svg(s.starred ? 'heart' : 'heartOutline')}</button><button class="icon-btn" data-more="srv:${i}" title="More">${svg('more')}</button></span>
    </div>`;
  }
  function songList(list, opts) {
    views.srv = list;
    return `<div>${list.map((s, i) => songRow(s, i, opts)).join('')}</div>`;
  }

  async function openPage(p, push = true) {
    const c = client();
    if (!c) return;
    if (!nav.length) nav = [p];
    else if (!push) nav[nav.length - 1] = p;
    else if (JSON.stringify(nav[nav.length - 1]) !== JSON.stringify(p)) nav.push(p);
    $('sBack').hidden = nav.length < 2;
    const token = ++pageToken;
    out().innerHTML = '<div class="wd-muted" style="padding:20px">Loading…</div>';
    const done = (html) => { if (token === pageToken) out().innerHTML = html; return token === pageToken; };
    try {
      if (p.page === 'home') {
        const [recent, newest, frequent, random] = await Promise.all([c.albums({ sort: 'recent', size: 15 }).catch(() => []), c.albums({ sort: 'newest', size: 15 }), c.albums({ sort: 'frequent', size: 15 }).catch(() => []), c.albums({ sort: 'random', size: 15 }).catch(() => [])]);
        pageData.home = { recent, newest, frequent, random };
        const shelf = (title, list, key) => (list.length ? `<div class="shelf"><h3>${title}</h3><div class="hscroll">${list.map((a, i) => cardAlbum(a, i, key)).join('')}</div></div>` : '');
        done(`<div class="page-h"><h2>Home</h2><button class="m-btn filled" id="mix">${svg('shuffle')}Shuffle mix</button></div>
          ${shelf('Recently played', recent, 'recent')}${shelf('Recently added', newest, 'newest')}${shelf('Most played', frequent, 'frequent')}${shelf('Explore', random, 'random')}
          ${!recent.length && !newest.length ? '<div class="wd-empty">This server has no albums yet.</div>' : ''}`);
      } else if (p.page === 'albums') {
        const sort = p.sort || 'newest';
        const list = await c.albums({ sort, size: 60, offset: 0, genre: p.genre });
        pageData.albums = list;
        done(`<div class="page-h"><h2>${p.genre ? esc(p.genre) : 'Albums'}</h2>${p.genre ? `<button class="m-btn" data-genremix="${esc(p.genre)}">${svg('shuffle')}Shuffle genre</button>` : `<select class="wd-select" id="alSort" style="width:auto;border-radius:999px">
            ${[['newest', 'Recently added'], ['name', 'Name'], ['artist', 'Artist'], ['year', 'Year'], ['frequent', 'Most played'], ['recent', 'Recently played'], ['random', 'Random'], ['starred', 'Favorites']].map(([k, l]) => `<option value="${k}" ${k === sort ? 'selected' : ''}>${l}</option>`).join('')}</select>`}</div>
          <div class="albums" id="alGrid">${list.map((a, i) => cardAlbum(a, i, 'albums')).join('')}</div>
          ${list.length >= 60 ? '<div class="wd-row" style="justify-content:center;margin:16px"><button class="m-btn" id="alMore">Load more</button></div>' : ''}${!list.length ? '<div class="wd-empty">No albums.</div>' : ''}`);
        if ($('alSort')) $('alSort').onchange = () => openPage({ page: 'albums', sort: $('alSort').value }, false);
        if ($('alMore')) $('alMore').onclick = async () => {
          $('alMore').disabled = true;
          const more = await c.albums({ sort, size: 60, offset: pageData.albums.length, genre: p.genre }).catch((e) => { fail(e); return []; });
          const start = pageData.albums.length;
          pageData.albums.push(...more);
          $('alGrid').insertAdjacentHTML('beforeend', more.map((a, i) => cardAlbum(a, start + i, 'albums')).join(''));
          if (more.length < 60) $('alMore').remove(); else $('alMore').disabled = false;
        };
      } else if (p.page === 'artists') {
        const list = await c.artists();
        pageData.artists = list;
        done(`<div class="page-h"><h2>Artists</h2><input class="wd-input" id="arFilter" placeholder="Filter" style="max-width:220px"></div><div class="albums" id="arGrid">${list.slice(0, 300).map(cardArtist).join('')}</div>`);
        $('arFilter').oninput = () => { const q = $('arFilter').value.toLowerCase(); $('arGrid').innerHTML = list.filter((a) => a.name.toLowerCase().includes(q)).slice(0, 300).map(cardArtist).join(''); };
      } else if (p.page === 'genres') {
        const list = await c.genres();
        done(`<div class="page-h"><h2>Genres</h2></div><div class="chips">${list.map((g) => `<button class="chip" data-genre="${esc(g.name)}">${esc(g.name)} <span class="wd-muted">${g.albumCount || g.songCount || ''}</span></button>`).join('') || '<div class="wd-empty">No genres.</div>'}</div>`);
      } else if (p.page === 'playlists') {
        const list = await c.playlists();
        pageData.playlists = list;
        done(`<div class="page-h"><h2>Playlists</h2><button class="m-btn" id="plNew">＋ New playlist</button>${c.cfg.navidrome ? '<button class="m-btn" id="plSmart">✨ New smart playlist</button>' : ''}</div>
          <div class="albums">${list.map((pl) => `<div class="album" data-playlist="${esc(pl.id)}">${pl.cover ? `<img src="${esc(pl.cover)}" loading="lazy" alt="" onerror="this.outerHTML='<div class=ph style=\\'${coverStyle(pl.name)}\\'>${pl.smart ? '✨' : '🎵'}</div>'">` : `<div class="ph" style="${coverStyle(pl.name)}">${pl.smart ? '✨' : '🎵'}</div>`}
            <div class="t">${pl.smart ? '✨ ' : ''}${esc(pl.name)}</div><div class="s">${plural(pl.songCount, 'song')}${pl.duration ? ' · ' + fmtLong(pl.duration) : ''}</div></div>`).join('') || '<div class="wd-empty">No playlists yet.</div>'}</div>`);
        $('plNew').onclick = async () => {
          const name = prompt('Playlist name');
          if (!name) return;
          try { await c.createPlaylist(name.trim(), []); toast('Playlist created', 'ok'); openPage({ page: 'playlists' }, false); } catch (e) { fail(e); }
        };
        if ($('plSmart')) $('plSmart').onclick = () => openSmart(null);
      } else if (p.page === 'starred') {
        const r = await c.starred();
        done(`<div class="page-h"><h2>Favorites</h2>${r.songs.length ? `<button class="m-btn filled" id="favPlay">${svg('play')}Play</button><button class="m-btn" id="favShuf">${svg('shuffle')}Shuffle</button>` : ''}</div>
          ${r.artists.length ? `<div class="shelf"><h3>Artists</h3><div class="hscroll">${r.artists.map(cardArtist).join('')}</div></div>` : ''}
          ${r.albums.length ? `<div class="shelf"><h3>Albums</h3><div class="hscroll">${r.albums.map((a, i) => cardAlbum(a, i, 'favAlbums')).join('')}</div></div>` : ''}
          <div class="shelf"><h3>Songs</h3>${songList(r.songs)}${r.songs.length ? '' : '<div class="wd-empty">Tap ♡ on songs, albums or artists.</div>'}</div>`);
        pageData.favAlbums = r.albums;
        const songs = r.songs;
        if ($('favPlay')) { $('favPlay').onclick = () => playList(songs, 0); $('favShuf').onclick = () => playList(shuffled(songs), 0); }
      } else if (p.page === 'album') {
        const a = await c.album_(p.id);
        const total = a.songs.reduce((s, x) => s + (x.duration || 0), 0);
        const discs = new Set(a.songs.map((s) => s.disc)).size > 1;
        done(`<div class="hero">${a.cover ? `<img src="${esc(a.cover.replace(/size=\d+/, 'size=600').replace(/maxHeight=\d+/, 'maxHeight=600'))}" alt="">` : `<div class="ph" style="${coverStyle(a.name)}">💿</div>`}
            <div style="min-width:0;flex:1"><div class="kind">Album</div><h1>${esc(a.name)}</h1><div class="wd-muted"><a href="#" data-artist="${esc(a.artistId)}" style="color:inherit">${esc(a.artist)}</a>${a.year ? ` · ${a.year}` : ''} · ${plural(a.songs.length, 'song')} · ${fmtLong(total)}${a.genre ? ` · ${esc(a.genre)}` : ''}</div>
            <div class="wd-row" style="margin-top:12px;gap:8px;flex-wrap:wrap"><button class="m-btn filled" id="aPlay">${svg('play')}Play</button><button class="m-btn" id="aShuf">${svg('shuffle')}Shuffle</button><button class="m-btn" id="aQueue">Add to queue</button>
              <button class="icon-btn heart ${a.starred ? 'on' : ''}" id="aStar" title="Favorite">${svg(a.starred ? 'heart' : 'heartOutline')}</button><button class="icon-btn" id="aMore" title="More">${svg('more')}</button></div></div></div>
          ${discs ? a.songs.map((s, i) => (i === 0 || a.songs[i - 1].disc !== s.disc ? `<h3 style="margin:14px 0 6px;font-size:14px" class="wd-muted">Disc ${s.disc}</h3>` : '') + songRow(s, i, { num: true, noAlbum: true })).join('') : songList(a.songs, { num: true, noAlbum: true })}`);
        views.srv = a.songs;
        $('aPlay').onclick = () => playList(a.songs, 0);
        $('aShuf').onclick = () => playList(shuffled(a.songs), 0);
        $('aQueue').onclick = () => enqueue(a.songs, false);
        $('aStar').onclick = async () => { try { await c.star('album', a.id, !a.starred); a.starred = !a.starred; $('aStar').classList.toggle('on', a.starred); $('aStar').innerHTML = svg(a.starred ? 'heart' : 'heartOutline'); } catch (e) { fail(e); } };
        $('aMore').onclick = () => songsMenu(a.name, a.songs);
      } else if (p.page === 'artist') {
        const a = await c.artist_(p.id);
        done(`<div class="hero round">${a.image || a.cover ? `<img src="${esc(a.image || a.cover)}" alt="" onerror="this.outerHTML='<div class=ph style=\\'${coverStyle(a.name)}\\'>🎤</div>'">` : `<div class="ph" style="${coverStyle(a.name)}">🎤</div>`}
            <div style="min-width:0;flex:1"><div class="kind">Artist</div><h1>${esc(a.name)}</h1><div class="wd-muted">${plural(a.albums.length, 'album')}</div>
            <div class="wd-row" style="margin-top:12px;gap:8px"><button class="m-btn filled" id="arPlay">${svg('play')}Play</button><button class="m-btn" id="arShuf">${svg('shuffle')}Shuffle all</button>
            <button class="icon-btn heart ${a.starred ? 'on' : ''}" id="arStar">${svg(a.starred ? 'heart' : 'heartOutline')}</button></div></div></div>
          ${a.bio ? `<div class="bio" id="arBio">${esc(a.bio.replace(/<[^>]+>/g, ''))}</div>` : ''}
          ${a.top.length ? `<div class="shelf" style="margin-top:14px"><h3>Popular</h3>${songList(a.top)}</div>` : ''}
          <div class="shelf"><h3>Albums</h3><div class="albums">${a.albums.map((x, i) => cardAlbum(x, i, 'artistAlbums')).join('')}</div></div>
          ${a.similar.length ? `<div class="shelf"><h3>Similar artists</h3><div class="hscroll">${a.similar.map(cardArtist).join('')}</div></div>` : ''}`);
        pageData.artistAlbums = a.albums;
        const allSongs = async () => (await Promise.all(a.albums.map((x) => c.album_(x.id).then((r) => r.songs).catch(() => [])))).flat();
        $('arPlay').onclick = async () => { if (a.top.length) playList(a.top, 0); else playList(await allSongs(), 0); };
        $('arShuf').onclick = async () => playList(shuffled(await allSongs()), 0);
        $('arStar').onclick = async () => { try { await c.star('artist', a.id, !a.starred); a.starred = !a.starred; $('arStar').classList.toggle('on', a.starred); $('arStar').innerHTML = svg(a.starred ? 'heart' : 'heartOutline'); } catch (e) { fail(e); } };
        if ($('arBio')) $('arBio').onclick = () => $('arBio').classList.toggle('open');
      } else if (p.page === 'playlist') {
        const pl = await c.playlist_(p.id);
        const meta = (pageData.playlists || []).find((x) => x.id === p.id) || {};
        done(`<div class="hero">${pl.cover ? `<img src="${esc(pl.cover)}" alt="" onerror="this.outerHTML='<div class=ph style=\\'${coverStyle(pl.name)}\\'>🎵</div>'">` : `<div class="ph" style="${coverStyle(pl.name)}">🎵</div>`}
            <div style="min-width:0;flex:1"><div class="kind">${meta.smart ? 'Smart playlist' : 'Playlist'}</div><h1>${esc(pl.name)}</h1><div class="wd-muted">${plural(pl.songs.length, 'song')} · ${fmtLong(pl.songs.reduce((s, x) => s + (x.duration || 0), 0))}${pl.comment ? ` · ${esc(pl.comment)}` : ''}</div>
            <div class="wd-row" style="margin-top:12px;gap:8px;flex-wrap:wrap"><button class="m-btn filled" id="pPlay">${svg('play')}Play</button><button class="m-btn" id="pShuf">${svg('shuffle')}Shuffle</button>
              ${meta.smart ? '<button class="m-btn" id="pEditSmart">✨ Edit rules</button>' : '<button class="m-btn" id="pRename">Rename</button>'}<button class="m-btn" id="pDel">Delete</button></div></div></div>
          ${songList(pl.songs, { playlist: true })}`);
        pageData.openPlaylist = pl;
        $('pPlay').onclick = () => playList(pl.songs, 0);
        $('pShuf').onclick = () => playList(shuffled(pl.songs), 0);
        if ($('pRename')) $('pRename').onclick = async () => { const n = prompt('New name', pl.name); if (n) { try { await c.renamePlaylist(pl.id, n.trim()); openPage(p, false); } catch (e) { fail(e); } } };
        if ($('pEditSmart')) $('pEditSmart').onclick = () => openSmart(pl.id);
        $('pDel').onclick = async () => { if (!confirm(`Delete the playlist "${pl.name}"?`)) return; try { await c.deletePlaylist(pl.id); toast('Playlist deleted'); goBack(); } catch (e) { fail(e); } };
      } else if (p.page === 'search') {
        const r = await c.search(p.q);
        pageData.searchAlbums = r.albums;
        done(`<div class="page-h"><h2>Results for “${esc(p.q)}”</h2></div>
          ${r.artists.length ? `<div class="shelf"><h3>Artists</h3><div class="hscroll">${r.artists.map(cardArtist).join('')}</div></div>` : ''}
          ${r.albums.length ? `<div class="shelf"><h3>Albums</h3><div class="hscroll">${r.albums.map((a, i) => cardAlbum(a, i, 'searchAlbums')).join('')}</div></div>` : ''}
          ${r.songs.length ? `<div class="shelf"><h3>Songs</h3>${songList(r.songs)}</div>` : ''}
          ${!r.artists.length && !r.albums.length && !r.songs.length ? '<div class="wd-empty">Nothing found.</div>' : ''}`);
      }
    } catch (e) {
      done(`<div class="wd-error">${esc(e.message)}</div>${e.status === 401 ? '<p class="wd-small wd-muted">Open ⚙︎ Settings to sign in to this server again.</p>' : ''}`);
    }
  }
  const pageData = {};
  function goBack() { if (nav.length > 1) { nav.pop(); openPage(nav[nav.length - 1], false); } }
  $('sBack').onclick = goBack;
  $('sForm').onsubmit = (e) => { e.preventDefault(); const q = $('sq').value.trim(); if (q) openPage({ page: 'search', q }); };
  const shuffled = (list) => { const a = list.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

  out().addEventListener('click', async (e) => {
    const c = client();
    const al = e.target.closest('[data-album]');
    if (al && !e.target.closest('button')) { e.preventDefault(); return openPage({ page: 'album', id: al.dataset.album }); }
    const ar = e.target.closest('[data-artist]');
    if (ar) { e.preventDefault(); if (ar.dataset.artist) openPage({ page: 'artist', id: ar.dataset.artist }); return; }
    const pl = e.target.closest('[data-playlist]');
    if (pl) return openPage({ page: 'playlist', id: pl.dataset.playlist });
    const g = e.target.closest('[data-genre]');
    if (g) return openPage({ page: 'albums', genre: g.dataset.genre });
    const gm = e.target.closest('[data-genremix]');
    if (gm) { try { playList(await c.randomSongs(60, gm.dataset.genremix), 0); } catch (err) { fail(err); } return; }
    if (e.target.closest('#mix')) { try { playList(await c.randomSongs(60), 0); } catch (err) { fail(err); } return; }
    const st = e.target.closest('[data-sstar]');
    if (st) {
      const s = views.srv[+st.dataset.sstar];
      try { await clientFor(s).star('song', s.id, !s.starred); s.starred = !s.starred; st.classList.toggle('on', s.starred); st.innerHTML = svg(s.starred ? 'heart' : 'heartOutline'); if (sameTrack(current, s)) { current.starred = s.starred; renderNowFav(); } } catch (err) { fail(err); }
      return;
    }
    const rate = e.target.closest('[data-star]');
    if (rate) {
      const s = views.srv[+rate.closest('[data-rate]').dataset.rate];
      const n = +rate.dataset.star === s.rating ? 0 : +rate.dataset.star;
      try { await clientFor(s).rate(s.id, n); s.rating = n; for (const b of rate.parentElement.children) b.classList.toggle('on', +b.dataset.star <= n); } catch (err) { fail(err); }
      return;
    }
  });

  // ================================================================ song menu
  function openMenu(title, items) {
    $('muTitle').textContent = title;
    $('muItems').innerHTML = items.map(([k, l], i) => `<button class="wd-btn" data-mi="${i}">${l}</button>`).join('');
    $('muItems').onclick = (e) => { const b = e.target.closest('[data-mi]'); if (!b) return; $('dlgMenu').close(); items[+b.dataset.mi][2](); };
    $('dlgMenu').showModal();
  }
  $('dlgMenu').addEventListener('click', (e) => { if (e.target === $('dlgMenu')) $('dlgMenu').close(); });

  function songsMenu(title, songs) {
    const c = clientFor(songs[0]);
    const items = [
      ['next', '⤵ Play next', () => enqueue(songs, true)],
      ['queue', '＋ Add to queue', () => enqueue(songs, false)],
    ];
    if (c) {
      items.push(['pl', '♫ Add to playlist…', () => addToPlaylist(songs)]);
      items.push(['dl', '⤓ Download to this device', () => downloadSongs(songs)]);
    }
    openMenu(title, items);
  }

  function trackMenu(list, i) {
    const t = list[i];
    const c = clientFor(t);
    const items = [
      ['next', '⤵ Play next', () => enqueue([t], true)],
      ['queue', '＋ Add to queue', () => enqueue([t], false)],
      ['lyrics', '♫ Lyrics', () => { if (!sameTrack(current, t)) playList(list, i); openLyrics(); }],
    ];
    if (c) {
      items.push(['pl', '♫ Add to playlist…', () => addToPlaylist([t])]);
      if (t.albumId) items.push(['al', '💿 Go to album', () => { if (source !== t.serverId) { source = t.serverId; renderSource(); } openPage({ page: 'album', id: t.albumId }); }]);
      if (t.artistId) items.push(['ar', '🎤 Go to artist', () => { if (source !== t.serverId) { source = t.serverId; renderSource(); } openPage({ page: 'artist', id: t.artistId }); }]);
      items.push(['dl', '⤓ Download to this device', () => downloadSongs([t])]);
      const opl = pageData.openPlaylist;
      if (opl && nav.length && nav[nav.length - 1].page === 'playlist' && list === views.srv) items.push(['rm', '✕ Remove from this playlist', async () => { try { await c.removeFromPlaylist(opl.id, [i], list); toast('Removed'); openPage(nav[nav.length - 1], false); } catch (e) { fail(e); } }]);
    } else if (t._id) {
      items.push(['rm', '✕ Remove from library', async () => { await tracksDb.remove(t._id); await loadLibrary(); renderFavs(); }]);
    }
    openMenu(t.title, items);
  }

  async function addToPlaylist(songs) {
    const c = clientFor(songs[0]);
    let lists;
    try { lists = (await c.playlists()).filter((p) => !p.smart); } catch (e) { return fail(e); }
    openMenu('Add to playlist', [
      ['new', '＋ New playlist…', async () => { const n = prompt('Playlist name'); if (!n) return; try { await c.createPlaylist(n.trim(), songs.map((s) => s.id)); toast(`Added to ${n}`, 'ok'); } catch (e) { fail(e); } }],
      ...lists.map((p) => [p.id, esc(p.name), async () => { try { await c.addToPlaylist(p.id, songs.map((s) => s.id)); toast(`Added to ${p.name}`, 'ok'); } catch (e) { fail(e); } }]),
    ]);
  }

  async function downloadSongs(songs) {
    let n = 0;
    toast(`Downloading ${plural(songs.length, 'song')}…`);
    for (const s of songs) {
      const c = clientFor(s);
      try {
        const safe = (x) => String(x || 'Unknown').replace(/[\\/:*?"<>|]/g, '_').slice(0, 80);
        const d = await wd.net.download(c.downloadUrl(s), { name: `${String(s.track || 0).padStart(2, '0')} - ${safe(s.title)}.${s.suffix || 'mp3'}`, subdir: `Music/${safe(s.artist)}/${safe(s.album)}` });
        await tracksDb.insert({ path: d.path, name: d.name, title: s.title, artist: s.artist, album: s.album, fav: false });
        n++;
      } catch (e) { fail(e); break; }
    }
    await loadLibrary();
    if (n) toast(`Saved ${plural(n, 'song')} to this device`, 'ok');
  }

  // ================================================================ device list clicks (shared)
  document.addEventListener('click', async (e) => {
    const more = e.target.closest('[data-more]');
    if (more) { const [l, i] = more.dataset.more.split(':'); return trackMenu(views[l], +i); }
    const fav = e.target.closest('[data-fav]');
    if (fav) {
      const t = library.find((x) => x._id === fav.dataset.fav);
      await tracksDb.update(t._id, { fav: !t.fav });
      t.fav = !t.fav;
      renderLibrary(); renderFavs();
      return;
    }
    if (e.target.closest('button, a, .stars')) return;
    const row = e.target.closest('.track[data-list]');
    if (row) playList(views[row.dataset.list], +row.dataset.i);
  });

  // ================================================================ playback engine (two elements for crossfade / gapless)
  const engine = (() => {
    const els = [$('audio'), $('audio2')];
    let a = 0; // active element index
    let vol = 0.8;
    let fading = null;
    let preloaded = null; // {track, src}
    const act = () => els[a];
    const other = () => els[1 - a];
    return {
      get el() { return act(); },
      paused: () => act().paused,
      setVolume(v) { vol = v; if (!fading) act().volume = v; },
      get volume() { return vol; },
      async load(src, { fade = 0, autoplay = true } = {}) {
        if (fading) { clearInterval(fading.iv); fading.from.pause(); fading = null; }
        if (fade > 0 && !act().paused) {
          const from = act();
          a = 1 - a;
          const to = act();
          if (to.src !== src) to.src = src;
          to.volume = 0;
          await to.play().catch(() => {});
          const t0 = Date.now();
          const iv = setInterval(() => {
            const k = Math.min(1, (Date.now() - t0) / (fade * 1000));
            to.volume = vol * k;
            from.volume = vol * (1 - k);
            if (k >= 1) { clearInterval(iv); from.pause(); from.removeAttribute('src'); from.load(); fading = null; }
          }, 100);
          fading = { iv, from };
          return;
        }
        const prev = act();
        if (preloaded && preloaded.src === src && other().src) {
          prev.pause();
          a = 1 - a;
        } else {
          act().src = src;
        }
        preloaded = null;
        act().volume = vol;
        if (prev !== act()) { prev.removeAttribute('src'); prev.load(); }
        if (autoplay) await act().play();
      },
      preload(src) {
        if (!src || (preloaded && preloaded.src === src)) return;
        other().preload = 'auto';
        other().src = src;
        other().load();
        preloaded = { src };
      },
      play: () => act().play(),
      pause: () => act().pause(),
      seek(t) { act().currentTime = t; },
      on(ev, fn) { for (const el of els) el.addEventListener(ev, (e) => { if (e.target === act()) fn(e); }); },
      get fading() { return !!fading; },
    };
  })();

  // ================================================================ queue + now playing
  let queue = [], index = -1, current = null, shuffle = false, repeat = 'off';
  let srcCache = new Map();
  async function srcOf(t) {
    if (!t) return null;
    if (t.serverId) { const c = clientFor(t); return c ? c.streamUrl(t, { format: settings.format, maxBitRate: settings.maxBitRate || 0 }) : null; }
    if (t.path) {
      if (!srcCache.has(t.path)) srcCache.set(t.path, (await wd.files.url(t.path)).url);
      return srcCache.get(t.path);
    }
    return t.url;
  }

  async function playList(list, i) {
    if (!list || !list.length) return;
    queue = list.slice();
    index = i;
    await playCurrent();
  }

  function enqueue(songs, next) {
    if (!queue.length || index < 0) { playList(songs, 0); return; }
    if (next) queue.splice(index + 1, 0, ...songs);
    else queue.push(...songs);
    toast(next ? `${plural(songs.length, 'song')} will play next` : `Added ${plural(songs.length, 'song')} to the queue`, 'ok');
    renderQueue();
    preloadNext();
  }

  let scrobbled = false, playedFor = 0, lastTick = 0, progressTimer = null;
  async function playCurrent({ fade = 0 } = {}) {
    const prev = current;
    current = queue[index];
    if (!current) return;
    if (prev && prev.serverId && settings.scrobble) { const c = clientFor(prev); if (c) c.stopped(prev, engine.el.currentTime || 0); }
    try {
      await engine.load(await srcOf(current), { fade });
    } catch (err) {
      if (err && err.name === 'NotAllowedError') toast('Tap play to start');
      else if (err && err.name !== 'AbortError') toast(`Can't play “${current.title}”: ${err.message}`, 'error');
    }
    scrobbled = false;
    playedFor = 0;
    lastTick = 0;
    const c = clientFor(current);
    if (c && settings.scrobble) c.nowPlaying(current);
    renderNow();
    preloadNext();
    if (!$('pLyrics').hidden) loadLyrics();
  }

  function renderNow() {
    if (!current) return;
    $('npTitle').textContent = current.title;
    $('npArt').setAttribute('style', coverStyle(current.album || current.title));
    $('npArt').innerHTML = current.cover ? `<img src="${esc(current.cover.replace(/size=\d+/, 'size=600').replace(/maxHeight=\d+/, 'maxHeight=600'))}" alt="" onerror="this.remove()">` : svg('note');
    $('npSub').textContent = [current.artist, current.album].filter(Boolean).join(' · ');
    document.title = `${current.title} · Music`;
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({ title: current.title, artist: current.artist || '', album: current.album || '', artwork: current.cover ? [{ src: current.cover, sizes: '300x300' }] : [] });
    }
    renderNowFav();
    refreshLists();
    renderQueue();
  }
  function renderNowFav() {
    const show = !!(current && (current.serverId || current._id));
    $('npFav').hidden = !show;
    if (!show) return;
    const on = current.serverId ? current.starred : current.fav;
    $('npFav').classList.toggle('on', !!on);
    $('npFav').innerHTML = svg(on ? 'heart' : 'heartOutline');
  }
  $('npFav').onclick = async () => {
    if (!current) return;
    try {
      if (current.serverId) { await clientFor(current).star('song', current.id, !current.starred); current.starred = !current.starred; }
      else if (current._id) { current.fav = !current.fav; await tracksDb.update(current._id, { fav: current.fav }); renderLibrary(); renderFavs(); }
      renderNowFav();
    } catch (e) { fail(e); }
  };

  function refreshLists() {
    if (source === 'device') { renderLibrary(); renderFavs(); }
    document.querySelectorAll('.track[data-list="srv"]').forEach((r) => r.classList.toggle('playing', sameTrack(current, views.srv[+r.dataset.i])));
    document.querySelectorAll('.track[data-list="free"]').forEach((r) => r.classList.toggle('playing', sameTrack(current, views.free[+r.dataset.i])));
  }

  function nextIndex() {
    if (!queue.length) return -1;
    if (repeat === 'one') return index;
    if (shuffle) return queue.length > 1 ? (index + 1 + Math.floor(Math.random() * (queue.length - 1))) % queue.length : index;
    if (index + 1 < queue.length) return index + 1;
    return repeat === 'all' ? 0 : -1;
  }
  let plannedNext = -1;
  async function preloadNext() {
    plannedNext = nextIndex();
    if (plannedNext < 0 || plannedNext === index || !settings.gapless || settings.crossfade > 0) return;
  }
  function step(dir) {
    if (!queue.length) return;
    if (dir > 0) { const n = plannedNext >= 0 && plannedNext !== index ? plannedNext : nextIndex(); if (n < 0) return; index = n; }
    else index = (index - 1 + queue.length) % queue.length;
    playCurrent();
  }

  engine.on('ended', () => {
    if (repeat === 'one') { engine.seek(0); engine.play(); return; }
    const n = plannedNext >= 0 ? plannedNext : nextIndex();
    if (n < 0) { reportStop(); return; }
    index = n;
    playCurrent();
  });
  engine.on('play', () => { $('play').innerHTML = svg('pause'); refreshLists(); });
  engine.on('pause', () => { $('play').innerHTML = svg('play'); refreshLists(); const c = clientFor(current); if (c && settings.scrobble) c.progress(current, engine.el.currentTime, true); });
  engine.on('error', () => { if (current && !engine.fading) toast(`This song can't be played here: ${current.title}`, 'error'); });
  let seeking = false;
  engine.on('timeupdate', async () => {
    const el = engine.el;
    $('cur').textContent = fmtT(el.currentTime);
    $('dur').textContent = fmtT(el.duration || (current && current.duration));
    const dur = el.duration && isFinite(el.duration) ? el.duration : (current && current.duration) || 0;
    if (!seeking) $('seek').value = dur ? (el.currentTime / dur) * 1000 : 0;
    // play time for scrobbling (only real listening counts, not seeking)
    const now = el.currentTime;
    if (lastTick && now > lastTick && now - lastTick < 2) playedFor += now - lastTick;
    lastTick = now;
    if (current && !scrobbled && settings.scrobble && dur && (playedFor >= dur / 2 || playedFor >= 240)) {
      scrobbled = true;
      const c = clientFor(current);
      if (c) c.scrobble(current, Date.now());
    }
    // gapless preload / crossfade
    if (dur && current) {
      const left = dur - now;
      const n = plannedNext;
      if (n >= 0 && n !== index && repeat !== 'one') {
        if (settings.crossfade > 0 && left <= settings.crossfade && !engine.fading && left > 0.3) {
          index = n;
          playCurrent({ fade: settings.crossfade });
        } else if (settings.crossfade === 0 && settings.gapless && left < 15) {
          engine.preload(await srcOf(queue[n]));
        }
      }
    }
    syncLyrics(now);
  });
  function reportStop() { const c = clientFor(current); if (c && settings.scrobble) c.stopped(current, engine.el.currentTime || 0); }
  setInterval(() => { if (current && !engine.paused() && settings.scrobble) { const c = clientFor(current); if (c) c.progress(current, engine.el.currentTime, false); } }, 10000);

  $('seek').oninput = () => { seeking = true; };
  $('seek').onchange = () => {
    const dur = engine.el.duration && isFinite(engine.el.duration) ? engine.el.duration : (current && current.duration) || 0;
    if (dur) { engine.seek(($('seek').value / 1000) * dur); lastTick = engine.el.currentTime; }
    seeking = false;
  };
  $('play').onclick = () => (current ? (engine.paused() ? engine.play() : engine.pause()) : source === 'device' ? $('playAll').click() : null);
  $('next').onclick = () => step(1);
  $('prev').onclick = () => (engine.el.currentTime > 3 ? engine.seek(0) : step(-1));
  $('shuffle').onclick = () => { shuffle = !shuffle; $('shuffle').classList.toggle('on', shuffle); preloadNext(); };
  $('repeat').onclick = () => {
    repeat = repeat === 'off' ? 'all' : repeat === 'all' ? 'one' : 'off';
    $('repeat').classList.toggle('on', repeat !== 'off');
    $('repeat').innerHTML = svg(repeat === 'one' ? 'repeatOne' : 'repeat');
    preloadNext();
  };
  $('play').innerHTML = svg('play');
  $('next').innerHTML = svg('next');
  $('prev').innerHTML = svg('prev');
  $('shuffle').innerHTML = svg('shuffle');
  $('repeat').innerHTML = svg('repeat');
  $('npInfo').onclick = () => $('player').classList.toggle('expanded');
  $('npClose').onclick = () => $('player').classList.remove('expanded');
  $('vol').oninput = () => { engine.setVolume($('vol').value / 100); wd.kv.set('volume', engine.volume); };
  if ('mediaSession' in navigator) {
    navigator.mediaSession.setActionHandler('play', () => engine.play());
    navigator.mediaSession.setActionHandler('pause', () => engine.pause());
    navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
    navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
    try { navigator.mediaSession.setActionHandler('seekto', (d) => engine.seek(d.seekTime)); } catch {}
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { $('player').classList.remove('expanded'); $('pQueue').hidden = true; $('pLyrics').hidden = true; }
    if (e.target.closest('input,textarea,select') || document.querySelector('dialog[open]')) return;
    if (e.code === 'Space') { e.preventDefault(); $('play').click(); }
    if (e.key === 'ArrowRight' && (e.ctrlKey || e.metaKey)) step(1);
    if (e.key === 'ArrowLeft' && (e.ctrlKey || e.metaKey)) step(-1);
    if (e.key === 'ArrowRight' && !e.ctrlKey && !e.metaKey && current) engine.seek(engine.el.currentTime + 10);
    if (e.key === 'ArrowLeft' && !e.ctrlKey && !e.metaKey && current) engine.seek(Math.max(0, engine.el.currentTime - 10));
    if (e.key === 'l') $('btnLyrics').click();
    if (e.key === 'q') $('btnQueue').click();
  });

  // ---- queue panel
  function renderQueue() {
    if ($('pQueue').hidden) return;
    $('qList').innerHTML = queue.length ? queue.map((t, i) => `<div class="qrow ${i === index ? 'cur' : ''}" data-q="${i}">
      <span class="n">${i === index ? '▶' : i + 1}</span>${t.cover ? `<img src="${esc(t.cover)}" alt="" loading="lazy">` : `<span class="ph" style="${coverStyle(t.album || t.title)}"></span>`}
      <div style="min-width:0"><div class="wd-ellipsis">${esc(t.title)}</div><div class="wd-small wd-muted wd-ellipsis">${esc(t.artist || '')}</div></div>
      <span style="display:flex"><button class="icon-btn" data-qup="${i}" title="Move up">↑</button><button class="icon-btn" data-qrm="${i}" title="Remove">${svg('close')}</button></span></div>`).join('') : '<div class="wd-empty">The queue is empty.</div>';
    const cur = $('qList').querySelector('.cur');
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  $('qList').addEventListener('click', (e) => {
    const up = e.target.closest('[data-qup]'), rm = e.target.closest('[data-qrm]'), row = e.target.closest('[data-q]');
    if (up) {
      const i = +up.dataset.qup;
      if (i > 0) { [queue[i - 1], queue[i]] = [queue[i], queue[i - 1]]; if (index === i) index--; else if (index === i - 1) index++; renderQueue(); preloadNext(); }
    } else if (rm) {
      const i = +rm.dataset.qrm;
      queue.splice(i, 1);
      if (i < index) index--;
      else if (i === index) { if (queue.length) { index = Math.min(index, queue.length - 1); playCurrent(); } else { engine.pause(); current = null; index = -1; } }
      renderQueue();
      preloadNext();
    } else if (row) { index = +row.dataset.q; playCurrent(); }
  });
  $('btnQueue').onclick = () => { $('pLyrics').hidden = true; $('pQueue').hidden = !$('pQueue').hidden; renderQueue(); };
  $('qClear').onclick = () => { const keep = current ? [current] : []; queue = keep; index = keep.length ? 0 : -1; renderQueue(); preloadNext(); };
  $('qSave').onclick = async () => {
    const srv = queue.filter((t) => t.serverId);
    if (!srv.length) return toast('Only songs from a server can be saved as a server playlist.');
    const c = clientFor(srv[0]);
    const name = prompt('Playlist name', `Queue ${new Date().toLocaleDateString()}`);
    if (!name) return;
    try { await c.createPlaylist(name.trim(), srv.filter((t) => t.serverId === c.cfg.id).map((t) => t.id)); toast(`Saved playlist "${name}" on ${c.cfg.name}`, 'ok'); } catch (e) { fail(e); }
  };
  document.addEventListener('click', (e) => { const x = e.target.closest('[data-close]'); if (x) $(x.dataset.close).hidden = true; });

  // ---- lyrics panel
  let lyrics = null, lyricsFor = null, lyIdx = -1;
  const lyricsCache = new Map();
  function openLyrics() { $('pQueue').hidden = true; $('pLyrics').hidden = false; loadLyrics(); }
  $('btnLyrics').onclick = () => { if ($('pLyrics').hidden) openLyrics(); else $('pLyrics').hidden = true; };
  async function loadLyrics() {
    if (!current) { $('lyBody').innerHTML = '<p>Nothing is playing.</p>'; return; }
    const key = current.serverId ? `${current.serverId}:${current.id}` : current.path || current.url;
    if (lyricsFor === key) return;
    lyricsFor = key;
    lyIdx = -1;
    $('lyTitle').textContent = current.title;
    $('lySrc').textContent = '';
    $('lyBody').className = 'lyrics plain';
    $('lyBody').innerHTML = '<p class="wd-muted">Looking for lyrics…</p>';
    let r = lyricsCache.get(key);
    if (r === undefined) {
      const c = clientFor(current);
      r = c ? await c.lyrics(current).catch(() => null) : null;
      if ((!r || (!r.synced && settings.lrclib)) && settings.lrclib) { const l = await MS.lrclib(current); if (l && (!r || l.synced)) r = l; }
      lyricsCache.set(key, r || null);
    }
    if (lyricsFor !== key) return;
    lyrics = r;
    if (!r || !r.lines.length) { $('lyBody').innerHTML = '<p class="wd-muted">No lyrics found for this song.</p>'; return; }
    $('lySrc').textContent = `${r.synced ? 'Synced · ' : ''}${r.source}`;
    $('lyBody').className = `lyrics ${r.synced ? '' : 'plain'}`;
    $('lyBody').innerHTML = r.lines.map((l, i) => `<p data-ly="${i}">${esc(l.text) || '♪'}</p>`).join('');
    syncLyrics(engine.el.currentTime);
  }
  function syncLyrics(t) {
    if (!lyrics || !lyrics.synced || $('pLyrics').hidden) return;
    let i = -1;
    for (let k = 0; k < lyrics.lines.length; k++) { if (lyrics.lines[k].t <= t + 0.25) i = k; else break; }
    if (i === lyIdx) return;
    lyIdx = i;
    $('lyBody').querySelectorAll('p.on').forEach((p) => p.classList.remove('on'));
    const p = $('lyBody').querySelector(`[data-ly="${i}"]`);
    if (p) { p.classList.add('on'); p.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
  }
  $('lyBody').addEventListener('click', (e) => { const p = e.target.closest('[data-ly]'); if (p && lyrics && lyrics.synced) { engine.seek(lyrics.lines[+p.dataset.ly].t); lastTick = engine.el.currentTime; } });

  // ================================================================ servers: connect + settings
  function openServerDialog() {
    $('svUrl').value = ''; $('svUser').value = ''; $('svPass').value = ''; $('svName').value = '';
    $('dlgServer').showModal();
  }
  $('svCancel').onclick = () => $('dlgServer').close();
  $('svOk').onclick = async () => {
    const url = $('svUrl').value.trim(), user = $('svUser').value.trim(), password = $('svPass').value;
    if (!url || !user) return toast('Enter the address and user name', 'error');
    $('svOk').disabled = true;
    $('svOk').textContent = 'Connecting…';
    try {
      const c = await MS.login($('svType').value, { url, user, password, name: $('svName').value.trim() });
      clients.set(c.cfg.id, c);
      await saveServers();
      $('dlgServer').close();
      source = c.cfg.id;
      tab = 'home';
      wd.kv.set('source', source).catch(() => {});
      renderSource();
      renderServerList();
      toast(`Connected to ${c.cfg.name}`, 'ok');
    } catch (e) { fail(e); }
    $('svOk').disabled = false;
    $('svOk').textContent = 'Connect';
  };

  function renderServerList() {
    $('stServers').innerHTML = clients.size ? [...clients.values()].map((c) => `<div class="wd-row" style="padding:6px 0;border-bottom:1px solid var(--wd-border)"><div class="wd-grow" style="min-width:0"><div class="wd-ellipsis"><b>${esc(c.cfg.name)}</b></div><div class="wd-small wd-muted wd-ellipsis">${esc(c.cfg.url)} · ${esc(c.cfg.user)}${c.cfg.navidrome ? ' · smart playlists' : ''}</div></div>
      <button class="wd-btn wd-btn-sm" data-relogin="${c.cfg.id}">Sign in again</button><button class="wd-btn wd-btn-sm wd-btn-ghost" data-forget="${c.cfg.id}">Remove</button></div>`).join('') : '<p class="wd-small wd-muted">No servers connected.</p>';
  }
  $('stServers').addEventListener('click', async (e) => {
    const f = e.target.closest('[data-forget]'), r = e.target.closest('[data-relogin]');
    if (f) {
      clients.delete(f.dataset.forget);
      await saveServers();
      if (source === f.dataset.forget) { source = 'device'; tab = 'library'; }
      renderServerList();
      renderSource();
    }
    if (r) {
      const c = clients.get(r.dataset.relogin);
      const pw = prompt(`Password for ${c.cfg.user} on ${c.cfg.name}`);
      if (pw == null) return;
      try {
        const n = await MS.login(c.cfg.type, { url: c.cfg.url, user: c.cfg.user, password: pw, name: c.cfg.name });
        n.cfg.id = c.cfg.id;
        clients.set(c.cfg.id, n);
        await saveServers();
        toast('Signed in', 'ok');
        renderServerList();
      } catch (err) { fail(err); }
    }
  });
  $('btnSettings').onclick = () => {
    $('stFade').value = settings.crossfade;
    $('stFadeV').textContent = settings.crossfade ? `${settings.crossfade} s` : 'off';
    $('stGapless').checked = settings.gapless;
    $('stFormat').value = settings.format;
    $('stRate').value = String(settings.maxBitRate || 0);
    $('stScrobble').checked = settings.scrobble;
    $('stLrclib').checked = settings.lrclib;
    renderServerList();
    $('dlgSettings').showModal();
  };
  $('stFade').oninput = () => { $('stFadeV').textContent = +$('stFade').value ? `${$('stFade').value} s` : 'off'; };
  $('stAdd').onclick = () => { $('dlgSettings').close(); openServerDialog(); };
  $('stDone').onclick = async () => {
    settings = { crossfade: +$('stFade').value, gapless: $('stGapless').checked, format: $('stFormat').value, maxBitRate: +$('stRate').value, scrobble: $('stScrobble').checked, lrclib: $('stLrclib').checked };
    await wd.kv.set('settings', settings);
    $('dlgSettings').close();
    preloadNext();
  };

  // ================================================================ Navidrome smart playlists
  const SM_FIELDS = [['title', 'Title', 'text'], ['album', 'Album', 'text'], ['artist', 'Artist', 'text'], ['albumartist', 'Album artist', 'text'], ['genre', 'Genre', 'text'], ['year', 'Year', 'num'], ['rating', 'Rating', 'num'], ['playcount', 'Play count', 'num'], ['loved', 'Loved', 'bool'], ['lastplayed', 'Last played', 'date'], ['dateadded', 'Date added', 'date'], ['duration', 'Duration (s)', 'num'], ['bitrate', 'Bitrate', 'num'], ['filetype', 'File type', 'text'], ['comment', 'Comment', 'text']];
  const SM_OPS = { text: [['is', 'is'], ['isNot', 'is not'], ['contains', 'contains'], ['notContains', 'does not contain'], ['startsWith', 'starts with'], ['endsWith', 'ends with']], num: [['is', '='], ['isNot', '≠'], ['gt', '>'], ['lt', '<'], ['inTheRange', 'between (a-b)']], bool: [['is', 'is']], date: [['inTheLast', 'in the last (days)'], ['notInTheLast', 'not in the last (days)'], ['after', 'after (YYYY-MM-DD)'], ['before', 'before (YYYY-MM-DD)']] };
  let smEditing = null;
  function ruleRow(r = { field: 'genre', op: 'contains', value: '' }) {
    const type = (SM_FIELDS.find((f) => f[0] === r.field) || SM_FIELDS[0])[2];
    return `<div class="rule"><select class="wd-select" data-sm="field">${SM_FIELDS.map(([k, l]) => `<option value="${k}" ${k === r.field ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <select class="wd-select" data-sm="op">${SM_OPS[type].map(([k, l]) => `<option value="${k}" ${k === r.op ? 'selected' : ''}>${l}</option>`).join('')}</select>
      ${type === 'bool' ? `<select class="wd-select" data-sm="value"><option value="true" ${String(r.value) !== 'false' ? 'selected' : ''}>yes</option><option value="false" ${String(r.value) === 'false' ? 'selected' : ''}>no</option></select>` : `<input class="wd-input" data-sm="value" value="${esc(Array.isArray(r.value) ? r.value.join('-') : r.value ?? '')}">`}
      <button class="icon-btn" data-smrm title="Remove rule">${svg('close')}</button></div>`;
  }
  function rulesFromNd(rules) {
    const group = rules.all ? 'all' : 'any';
    const list = (rules[group] || []).map((cond) => {
      const op = Object.keys(cond)[0];
      const field = Object.keys(cond[op] || {})[0];
      return { op, field, value: cond[op][field] };
    }).filter((r) => r.field);
    return { match: group, list, sort: rules.sort || 'title', order: rules.order || 'asc', limit: rules.limit || '' };
  }
  async function openSmart(id) {
    const c = client();
    smEditing = id;
    $('smTitle').textContent = id ? 'Edit smart playlist' : 'New smart playlist';
    $('smSort').innerHTML = [['title', 'Title'], ['artist', 'Artist'], ['album', 'Album'], ['year', 'Year'], ['rating', 'Rating'], ['playcount', 'Play count'], ['lastplayed', 'Last played'], ['dateadded', 'Date added'], ['random', 'Random']].map(([k, l]) => `<option value="${k}">${l}</option>`).join('');
    let data = { name: '', match: 'all', list: [{ field: 'loved', op: 'is', value: true }], sort: 'dateadded', order: 'desc', limit: 100, public: false };
    if (id) {
      try {
        const p = await c.smartPlaylist(id);
        data = { name: p.name, public: !!p.public, ...rulesFromNd(p.rules || {}) };
      } catch (e) { return fail(e); }
    }
    $('smName').value = data.name;
    $('smMatch').value = data.match;
    $('smRules').innerHTML = data.list.map(ruleRow).join('');
    $('smSort').value = data.sort;
    $('smOrder').value = data.order;
    $('smLimit').value = data.limit || '';
    $('smPublic').checked = data.public;
    $('dlgSmart').showModal();
  }
  $('smAddRule').onclick = () => $('smRules').insertAdjacentHTML('beforeend', ruleRow());
  $('smRules').addEventListener('click', (e) => { if (e.target.closest('[data-smrm]')) e.target.closest('.rule').remove(); });
  $('smRules').addEventListener('change', (e) => {
    if (e.target.dataset.sm !== 'field') return;
    const row = e.target.closest('.rule');
    row.outerHTML = ruleRow({ field: e.target.value, op: '', value: '' });
  });
  $('smCancel').onclick = () => $('dlgSmart').close();
  $('smSave').onclick = async () => {
    const c = client();
    const name = $('smName').value.trim();
    if (!name) return toast('Give the playlist a name', 'error');
    const conds = [...$('smRules').querySelectorAll('.rule')].map((row) => {
      const field = row.querySelector('[data-sm=field]').value;
      const op = row.querySelector('[data-sm=op]').value;
      const type = (SM_FIELDS.find((f) => f[0] === field) || SM_FIELDS[0])[2];
      let v = row.querySelector('[data-sm=value]').value.trim();
      if (type === 'bool') v = v === 'true';
      else if (op === 'inTheRange') v = v.split(/\s*-\s*/).map(Number);
      else if (type === 'num' || op === 'inTheLast' || op === 'notInTheLast') v = Number(v);
      return { [op]: { [field]: v } };
    });
    if (!conds.length) return toast('Add at least one rule', 'error');
    const rules = { [$('smMatch').value]: conds, sort: $('smSort').value, order: $('smOrder').value };
    if (+$('smLimit').value > 0) rules.limit = +$('smLimit').value;
    try {
      await c.saveSmartPlaylist({ id: smEditing, name, rules, isPublic: $('smPublic').checked });
      await saveServers();
      $('dlgSmart').close();
      toast('Smart playlist saved. Navidrome fills it from your library.', 'ok');
      if (smEditing) openPage(nav[nav.length - 1], false); else openPage({ page: 'playlists' }, false);
    } catch (e) { fail(e); }
  };

  // ================================================================ start
  (async () => {
    settings = Object.assign(settings, await wd.kv.get('settings', {}));
    engine.setVolume(await wd.kv.get('volume', 0.8));
    $('vol').value = Math.round(engine.volume * 100);
    for (const cfg of await wd.kv.get('servers', [])) clients.set(cfg.id, MS.make(cfg));
    const s = await wd.kv.get('source', 'device');
    source = s === 'device' || clients.has(s) ? s : 'device';
    tab = source === 'device' ? 'library' : 'home';
    library = await tracksDb.find(null, { sort: 'title' });
    renderSource();
  })();
})();
