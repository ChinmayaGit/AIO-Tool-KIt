(() => {
  const wd = window.webdeck;
  const $ = (id) => document.getElementById(id);
  const esc = wd.ui.escape;
  const qCol = wd.db.collection('queue');
  const libCol = wd.db.collection('library');
  const REQUIRED = ['yt-dlp', 'ffmpeg'];
  const WORK = '_work';

  const DEFAULTS = { format: 'mp3', quality: '0', folders: 'artist-album', lyrics: 'lrc', country: 'us', conc: 2, cover: true, skipDupes: true, remote: false, tab: 'search' };
  const S = { ...DEFAULTS };
  let items = [];   // queue, newest first
  let library = [];
  let toolsReady = false, supported = true, baseDir = '';
  const running = new Map(); // _id -> taskId

  // ----------------------------------------------------------------- helpers
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const safe = (s, max = 100) => String(s || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/\s+/g, ' ').replace(/^[.\s-]+|[.\s]+$/g, '').slice(0, max) || 'Unknown';
  const pad = (n) => String(n).padStart(2, '0');
  const fmtDur = (s) => (s ? `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}` : '');
  const norm = (s) => String(s || '').toLowerCase().replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\bfeat\.?.*$|\bft\.?.*$/g, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const keyOf = (t) => `${norm(t.artist)}|${norm(t.title)}`;
  const art = (url, size = 600) => (url ? url.replace(/\/\d+x\d+bb\.(jpg|png)/, `/${size}x${size}bb.jpg`) : '');
  const saveSettings = () => wd.kv.set('settings', S).catch(() => {});

  async function getJson(url) {
    const r = await wd.net.fetch(url, { timeout: 20 });
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
    return r.json();
  }
  const itunes = (path, params) => getJson(`https://itunes.apple.com/${path}?${new URLSearchParams({ country: S.country, ...params })}`);

  // ------------------------------------------------------------------ tools
  async function checkTools() {
    let status;
    try { status = await wd.tools.status(); } catch (e) { $('setup').hidden = false; $('setupTools').innerHTML = `<div class="wd-error">${esc(e.message)}</div>`; return false; }
    supported = !!status.supported;
    if (!supported) { $('setup').hidden = true; renderRemote(); return false; }
    const missing = REQUIRED.filter((t) => !status[t].installed);
    if (REQUIRED.some((t) => status[t].installing)) setTimeout(checkTools, 1500);
    $('setup').hidden = !missing.length;
    $('setupTools').innerHTML = REQUIRED.map((t) => {
      const s = status[t];
      const right = s.installed ? '<span class="wd-badge wd-badge-green">Ready</span>'
        : s.installing ? `<span class="wd-badge wd-badge-blue">${s.installing.progress != null ? Math.round(s.installing.progress * 100) + '%' : 'Downloading…'}</span>`
          : `<button class="wd-btn wd-btn-primary wd-btn-sm" data-install="${t}">Install</button>`;
      return `<div class="setup-tool"><div class="wd-grow"><b>${esc(s.name)}</b><div class="wd-small wd-muted" id="msg-${t}">${t === 'yt-dlp' ? 'Finds and fetches the audio' : 'Converts and writes tags, cover art and lyrics'}</div></div>${right}</div>`;
    }).join('');
    toolsReady = !missing.length;
    if (toolsReady) pump();
    return toolsReady;
  }
  $('setupTools').addEventListener('click', async (e) => {
    const tool = e.target.dataset.install;
    if (!tool) return;
    e.target.disabled = true; e.target.textContent = 'Installing…';
    try { await wd.tools.install(tool, (p) => { const m = $('msg-' + tool); if (m) m.textContent = p.message; }); } catch (err) { wd.ui.toast(err.message, 'error'); }
    checkTools();
  });

  async function runTool(tool, args, opts = {}) {
    const task = await wd.call('tools.run', { tool, args, subdir: opts.subdir });
    if (opts.id) running.set(opts.id, task.id);
    let cursor = 0;
    const lines = [];
    for (;;) {
      const t = await wd.call('tasks.get', { id: task.id, since: cursor });
      cursor = t.cursor;
      for (const l of t.lines) { lines.push(l); if (opts.onLine) opts.onLine(l); }
      if (t.status !== 'running') { if (opts.id) running.delete(opts.id); t.lines = lines; return t; }
      await sleep(400);
    }
  }

  // --------------------------------------------------------------- catalog
  const fromItunes = (t) => ({
    title: t.trackName, artist: t.artistName, album: t.collectionName, albumArtist: t.collectionArtistName || t.artistName,
    track: t.trackNumber || null, trackCount: t.trackCount || null, disc: t.discNumber || null, discCount: t.discCount || null,
    year: t.releaseDate ? t.releaseDate.slice(0, 4) : '', genre: t.primaryGenreName || '', cover: art(t.artworkUrl100),
    duration: t.trackTimeMillis ? Math.round(t.trackTimeMillis / 1000) : null, explicit: t.trackExplicitness === 'explicit',
    preview: t.previewUrl || '',
  });

  async function search(q) {
    $('results').innerHTML = '<div class="wd-progress wd-indeterminate"><div></div></div>';
    try {
      const [songs, albums, artists] = await Promise.all([
        itunes('search', { term: q, media: 'music', entity: 'song', limit: 25 }),
        itunes('search', { term: q, media: 'music', entity: 'album', limit: 12 }),
        itunes('search', { term: q, media: 'music', entity: 'musicArtist', limit: 6 }),
      ]);
      const S1 = songs.results || [], A1 = albums.results || [], R1 = artists.results || [];
      if (!S1.length && !A1.length && !R1.length) { $('results').innerHTML = '<div class="empty">Nothing found. Try another spelling, or paste a link instead.</div>'; return; }
      lastSongs = S1.map(fromItunes);
      $('results').innerHTML = `
        ${R1.length ? `<div class="sec-h"><h2>Artists</h2></div><div class="grid">${R1.map((a) => `<div class="tile artist" data-artist="${a.artistId}"><div class="ph" style="aspect-ratio:1;border-radius:50%;background:var(--wd-surface-2);display:flex;align-items:center;justify-content:center;font-size:42px">🎤</div><div class="t">${esc(a.artistName)}</div><div class="s">${esc(a.primaryGenreName || 'Artist')}</div></div>`).join('')}</div>` : ''}
        ${A1.length ? `<div class="sec-h"><h2>Albums</h2></div><div class="grid">${A1.map((a) => `<div class="tile" data-album="${a.collectionId}"><img loading="lazy" src="${esc(art(a.artworkUrl100, 300))}" alt=""><div class="t">${esc(a.collectionName)}</div><div class="s">${esc(a.artistName)} · ${esc((a.releaseDate || '').slice(0, 4))}</div></div>`).join('')}</div>` : ''}
        ${S1.length ? `<div class="sec-h"><h2>Songs</h2><div class="wd-spacer"></div><button class="wd-btn wd-btn-sm" data-allsongs="1">Download all ${S1.length}</button></div><div class="rows">${lastSongs.map((t, i) => songRow(t, i)).join('')}</div>` : ''}`;
    } catch (e) { $('results').innerHTML = `<div class="wd-error">Search failed: ${esc(e.message)}</div>`; }
  }
  let lastSongs = [], lastList = [];

  const playBtn = (list, i) => `<button class="play" data-play="${list}:${i}" title="Play">▶</button>`;
  function songRow(t, i, numbered, list = 'songs') {
    const have = library.some((l) => keyOf(l) === keyOf(t));
    return `<div class="row" data-row="${list}:${i}">${playBtn(list, i)}${numbered ? `<span class="n">${t.track || i + 1}</span>` : t.cover ? `<img loading="lazy" src="${esc(art(t.cover, 100))}" alt="">` : '<div class="ph"></div>'}
      <div class="meta"><div class="t">${esc(t.title)}${t.explicit ? ' <span class="wd-badge">E</span>' : ''}</div><div class="s">${esc([t.artist, numbered ? '' : t.album, numbered ? '' : t.year].filter(Boolean).join(' · '))}</div></div>
      <span class="d">${fmtDur(t.duration)}</span>
      ${have ? '<span class="wd-badge wd-badge-green" title="Already in your library">In library</span>' : ''}
      <button class="wd-btn wd-btn-sm" data-song="${i}">Download</button></div>`;
  }

  async function openAlbum(id) {
    $('results').innerHTML = '<div class="wd-progress wd-indeterminate"><div></div></div>';
    try {
      const r = await itunes('lookup', { id, entity: 'song' });
      const col = (r.results || []).find((x) => x.wrapperType === 'collection');
      const tracks = (r.results || []).filter((x) => x.wrapperType === 'track' && x.kind === 'song').map(fromItunes).sort((a, b) => (a.disc - b.disc) || (a.track - b.track));
      if (!col) throw new Error('Album not found');
      lastList = tracks;
      const total = tracks.reduce((s, t) => s + (t.duration || 0), 0);
      $('results').innerHTML = `<button class="wd-btn wd-btn-sm wd-btn-ghost" data-back="1">← Back</button>
        <div class="hero"><img src="${esc(art(col.artworkUrl100))}" alt=""><div><div class="wd-small wd-muted">${esc(col.collectionType || 'Album')}</div><h2>${esc(col.collectionName)}</h2>
          <div class="wd-muted">${esc(col.artistName)} · ${esc((col.releaseDate || '').slice(0, 4))} · ${tracks.length} songs · ${Math.round(total / 60)} min</div>
          <div class="wd-row" style="margin-top:10px;gap:8px"><button class="wd-btn wd-btn-primary" data-alllist="1">Download album</button>${col.artistId ? `<button class="wd-btn" data-artist="${col.artistId}">More by ${esc(col.artistName)}</button>` : ''}</div></div></div>
        <div class="rows">${tracks.map((t, i) => songRow(t, i, true, 'list').replace(`data-song="${i}"`, `data-listsong="${i}"`)).join('')}</div>`;
    } catch (e) { $('results').innerHTML = `<div class="wd-error">${esc(e.message)}</div>`; }
  }

  let lastArtistAlbums = [];
  async function openArtist(id) {
    $('results').innerHTML = '<div class="wd-progress wd-indeterminate"><div></div></div>';
    try {
      const r = await itunes('lookup', { id, entity: 'album', limit: 200 });
      const artist = (r.results || []).find((x) => x.wrapperType === 'artist');
      const albums = (r.results || []).filter((x) => x.wrapperType === 'collection').sort((a, b) => String(b.releaseDate).localeCompare(String(a.releaseDate)));
      lastArtistAlbums = albums;
      const full = albums.filter((a) => (a.trackCount || 0) >= 5), singles = albums.filter((a) => (a.trackCount || 0) < 5);
      const grid = (list) => `<div class="grid">${list.map((a) => `<div class="tile" data-album="${a.collectionId}"><img loading="lazy" src="${esc(art(a.artworkUrl100, 300))}" alt=""><div class="t">${esc(a.collectionName)}</div><div class="s">${esc((a.releaseDate || '').slice(0, 4))} · ${a.trackCount || '?'} songs</div></div>`).join('')}</div>`;
      $('results').innerHTML = `<button class="wd-btn wd-btn-sm wd-btn-ghost" data-back="1">← Back</button>
        <div class="hero"><div><div class="wd-small wd-muted">Artist · ${esc(artist?.primaryGenreName || '')}</div><h2>${esc(artist?.artistName || 'Artist')}</h2>
          <div class="wd-row" style="margin-top:10px;gap:8px"><button class="wd-btn wd-btn-primary" data-disco="all">Download discography</button><button class="wd-btn" data-disco="albums">Albums only</button></div></div></div>
        ${full.length ? `<div class="sec-h"><h2>Albums</h2></div>${grid(full)}` : ''}${singles.length ? `<div class="sec-h"><h2>Singles &amp; EPs</h2></div>${grid(singles)}` : ''}`;
    } catch (e) { $('results').innerHTML = `<div class="wd-error">${esc(e.message)}</div>`; }
  }

  async function discography(mode) {
    const albums = mode === 'albums' ? lastArtistAlbums.filter((a) => (a.trackCount || 0) >= 5) : lastArtistAlbums;
    const count = albums.reduce((s, a) => s + (a.trackCount || 0), 0);
    if (!albums.length) return;
    if (!confirm(`Queue ${albums.length} releases (about ${count} songs)?`)) return;
    const seen = new Set();
    const all = [];
    for (const a of albums) {
      try {
        const r = await itunes('lookup', { id: a.collectionId, entity: 'song' });
        for (const t of (r.results || []).filter((x) => x.wrapperType === 'track' && x.kind === 'song').map(fromItunes)) {
          const k = keyOf(t);
          if (seen.has(k)) continue; // the same song on a single and the album
          seen.add(k); all.push(t);
        }
      } catch (_) { /* skip a release that fails */ }
    }
    await addToQueue(all.map((t) => ({ ...t, kind: 'catalog' })));
  }

  // ------------------------------------------------------------------ links
  async function readLink(url) {
    $('linkResult').innerHTML = '<div class="wd-progress wd-indeterminate"><div></div></div>';
    try {
      let res;
      let m;
      if ((m = url.match(/music\.apple\.com\/.*?\/(album|song)\/[^/]*\/?(\d+)(?:\?i=(\d+))?/))) {
        const r = await itunes('lookup', { id: m[3] || m[2], entity: 'song' });
        const tracks = (r.results || []).filter((x) => x.wrapperType === 'track').map(fromItunes);
        const col = (r.results || []).find((x) => x.wrapperType === 'collection');
        res = { name: col ? col.collectionName : tracks[0]?.title, by: col ? col.artistName : tracks[0]?.artist, cover: art(col?.artworkUrl100) || tracks[0]?.cover, tracks: m[3] ? tracks.filter((t, i) => i === 0) : tracks, kind: 'catalog' };
      } else if ((m = url.match(/deezer\.com\/(?:[a-z]{2}\/)?(album|playlist|track)\/(\d+)/))) {
        const d = await getJson(`https://api.deezer.com/${m[1]}/${m[2]}`);
        if (d.error) throw new Error(d.error.message || 'Deezer could not find this');
        const list = m[1] === 'track' ? [d] : (d.tracks?.data || []);
        res = {
          name: d.title, by: d.artist?.name || d.creator?.name || '', cover: d.cover_xl || d.picture_xl || d.album?.cover_xl,
          tracks: list.map((t, i) => ({ title: t.title, artist: t.artist?.name, album: t.album?.title || d.title, albumArtist: m[1] === 'album' ? d.artist?.name : t.artist?.name, track: m[1] === 'album' ? i + 1 : null, trackCount: m[1] === 'album' ? list.length : null, year: (d.release_date || '').slice(0, 4), cover: t.album?.cover_xl || d.cover_xl || '', duration: t.duration, preview: t.preview || '', enrich: m[1] !== 'album' })),
          kind: 'catalog',
        };
      } else if ((m = url.match(/open\.spotify\.com\/(?:intl-[a-z]+\/)?(album|playlist|track)\/([A-Za-z0-9]+)/))) {
        const r = await wd.net.fetch(`https://open.spotify.com/embed/${m[1]}/${m[2]}`, { timeout: 20 });
        const json = (r.text.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/) || [])[1];
        const ent = json && JSON.parse(json)?.props?.pageProps?.state?.data?.entity;
        if (!ent) throw new Error('Could not read this Spotify link. Try searching for the album instead.');
        const cover = (ent.coverArt?.sources || ent.visualIdentity?.image || []).slice(-1)[0]?.url || '';
        const list = ent.trackList || [{ title: ent.name, subtitle: ent.artists?.map((a) => a.name).join(', '), duration: ent.duration }];
        res = { name: ent.name, by: ent.subtitle || ent.artists?.map((a) => a.name).join(', ') || '', cover, kind: 'catalog',
          tracks: list.map((t, i) => ({ title: t.title, artist: String(t.subtitle || '').split(',')[0].trim(), album: m[1] === 'album' ? ent.name : '', albumArtist: m[1] === 'album' ? ent.subtitle : '', track: m[1] === 'album' ? i + 1 : null, trackCount: m[1] === 'album' ? list.length : null, cover: m[1] === 'album' ? cover : '', duration: t.duration ? Math.round(t.duration / 1000) : null, enrich: true })) };
      } else {
        if (!toolsReady) throw new Error(supported ? 'Finish the one-time setup first' : 'Links from this site need yt-dlp on another device. Search the catalog instead.');
        const task = await runTool('yt-dlp', ['-J', '--flat-playlist', '--no-warnings', '--', url]);
        const line = task.lines.find((l) => l.startsWith('{'));
        if (task.status !== 'done' || !line) throw new Error((task.lines.filter((l) => l.startsWith('ERROR')).pop() || 'Could not read this link').replace(/^ERROR:\s*/, ''));
        const info = JSON.parse(line);
        const entries = info._type === 'playlist' ? (info.entries || []).filter(Boolean) : [info];
        const artistOf = (e) => e.artist || e.creator || String(e.channel || e.uploader || info.uploader || '').replace(/ - Topic$/, '');
        res = {
          name: info.title, by: info.uploader || info.channel || '', cover: (info.thumbnails || []).slice(-1)[0]?.url || info.thumbnail || '', kind: 'url',
          tracks: entries.map((e, i) => ({
            title: e.track || e.title, artist: artistOf(e), album: e.album || (info._type === 'playlist' ? info.title : ''), albumArtist: info._type === 'playlist' ? String(info.uploader || info.channel || '').replace(/ - Topic$/, '') : '',
            track: info._type === 'playlist' ? i + 1 : null, trackCount: info._type === 'playlist' ? entries.length : null,
            cover: (e.thumbnails || []).slice(-1)[0]?.url || e.thumbnail || '', duration: e.duration || null,
            url: e.webpage_url || (e.url && /^https?:/.test(e.url) ? e.url : null) || (e.ie_key === 'Youtube' || /youtu/.test(url) ? `https://www.youtube.com/watch?v=${e.id}` : url),
          })),
        };
      }
      if (!res.tracks.length) throw new Error('No songs found at this link');
      lastList = res.tracks;
      const picked = new Set(res.tracks.map((_, i) => i));
      const draw = () => {
        $('linkResult').innerHTML = `<div class="wd-card"><div class="hero">${res.cover ? `<img src="${esc(res.cover)}" alt="" referrerpolicy="no-referrer">` : ''}<div><h2>${esc(res.name || 'Link')}</h2><div class="wd-muted">${esc(res.by || '')} · ${res.tracks.length} song${res.tracks.length === 1 ? '' : 's'}</div>
          <div class="wd-row" style="margin-top:10px;gap:8px"><button class="wd-btn wd-btn-primary" id="linkDl">Download ${picked.size}</button><button class="wd-btn wd-btn-sm" id="linkAll">All</button><button class="wd-btn wd-btn-sm" id="linkNone">None</button></div></div></div>
          <div class="rows">${res.tracks.map((t, i) => `<label class="row" data-row="list:${i}"><input type="checkbox" data-pick="${i}" ${picked.has(i) ? 'checked' : ''}>${playBtn('list', i)}<span class="n">${i + 1}</span><div class="meta"><div class="t">${esc(t.title)}</div><div class="s">${esc(t.artist || '')}</div></div><span class="d">${fmtDur(t.duration)}</span></label>`).join('')}</div></div>`;
        $('linkDl').onclick = async () => { await addToQueue(res.tracks.filter((_, i) => picked.has(i)).map((t) => ({ ...t, kind: res.kind }))); $('linkResult').innerHTML = ''; $('link').value = ''; };
        $('linkAll').onclick = () => { res.tracks.forEach((_, i) => picked.add(i)); draw(); };
        $('linkNone').onclick = () => { picked.clear(); draw(); };
        markPlaying();
        $('linkResult').querySelectorAll('[data-pick]').forEach((c) => { c.onchange = () => { c.checked ? picked.add(+c.dataset.pick) : picked.delete(+c.dataset.pick); $('linkDl').textContent = `Download ${picked.size}`; }; });
      };
      draw();
    } catch (e) { $('linkResult').innerHTML = `<div class="wd-error">${esc(e.message)}</div>`; }
  }

  // ---------------------------------------------------------- list import
  function parseCsv(text) {
    const rows = []; let row = [], cur = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c; }
      else if (c === '"') q = true;
      else if (c === ',' || c === ';' || c === '\t') { row.push(cur); cur = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); rows.push(row); row = []; cur = ''; }
      else cur += c;
    }
    if (cur || row.length) { row.push(cur); rows.push(row); }
    return rows.filter((r) => r.some((x) => x.trim()));
  }
  function parseList(name, text) {
    const out = [];
    const splitAT = (s) => { const m = s.match(/^(.+?)\s+[-–—]\s+(.+)$/); return m ? { artist: m[1].trim(), title: m[2].trim() } : { artist: '', title: s.trim() }; };
    if (/\.m3u8?$/i.test(name) || /^#EXTM3U/.test(text)) {
      for (const line of text.split(/\r?\n/)) {
        const m = line.match(/^#EXTINF:(-?\d+)[^,]*,(.+)$/);
        if (m) out.push({ ...splitAT(m[2]), duration: +m[1] > 0 ? +m[1] : null });
      }
      return out;
    }
    if (/\.csv$/i.test(name)) {
      const rows = parseCsv(text);
      const head = rows[0].map((h) => h.toLowerCase());
      const col = (re) => head.findIndex((h) => re.test(h));
      const ti = col(/track name|^title|song|^name/), ai = col(/artist/), ali = col(/album/), di = col(/duration|length/);
      if (ti < 0) return rows.map((r) => splitAT(r.join(' - ')));
      for (const r of rows.slice(1)) {
        if (!r[ti]) continue;
        let dur = di >= 0 ? Number(r[di]) : null;
        if (dur && dur > 10000) dur = Math.round(dur / 1000); // milliseconds
        out.push({ title: r[ti].trim(), artist: ai >= 0 ? String(r[ai]).split(/[,;]/)[0].trim() : '', album: ali >= 0 ? r[ali].trim() : '', duration: dur || null });
      }
      return out;
    }
    return text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map(splitAT);
  }

  // ------------------------------------------------------------------ queue
  async function addToQueue(list) {
    if (!list.length) return;
    let skipped = 0;
    const fresh = [];
    for (const t of list) {
      if (S.skipDupes && (library.some((l) => keyOf(l) === keyOf(t)) || items.some((q) => q.status !== 'failed' && keyOf(q) === keyOf(t)))) { skipped++; continue; }
      fresh.push(t);
    }
    if (!supported) return sendRemote(fresh, skipped);
    for (const t of fresh) {
      const doc = await qCol.insert({ ...t, status: 'queued', step: 'Waiting', progress: 0, addedAt: Date.now() });
      items.unshift(doc);
    }
    wd.ui.toast(`Added ${fresh.length} song${fresh.length === 1 ? '' : 's'} to the queue${skipped ? ` · ${skipped} already in your library` : ''}`, 'ok');
    renderQueue(); pump();
  }

  let pumping = false;
  async function pump() {
    if (pumping || !toolsReady) return;
    pumping = true;
    try {
      for (;;) {
        const active = items.filter((d) => ['matching', 'downloading', 'tagging'].includes(d.status)).length;
        if (active >= Number(S.conc || 2)) break;
        const next = items.filter((d) => d.status === 'queued').pop();
        if (!next) break;
        next.status = 'matching';
        process(next).catch(() => {}).finally(() => pump());
      }
    } finally { pumping = false; }
  }

  async function setItem(it, patch) {
    Object.assign(it, patch);
    renderQueue();
    try { Object.assign(it, await qCol.update(it._id, patch)); } catch (_) {}
  }

  /** Finds the recording on YouTube that best matches a catalog song. */
  async function findMatch(it) {
    const query = `${it.artist ? it.artist + ' - ' : ''}${it.title}`;
    const task = await runTool('yt-dlp', ['-J', '--flat-playlist', '--no-warnings', '--', `ytsearch8:${query}`], { id: it._id });
    const line = task.lines.find((l) => l.startsWith('{'));
    if (!line) throw new Error((task.lines.filter((l) => l.startsWith('ERROR')).pop() || 'Search failed').replace(/^ERROR:\s*/, ''));
    const entries = (JSON.parse(line).entries || []).filter(Boolean);
    const want = norm(it.title).split(' ').filter(Boolean), wantAll = norm(`${it.title} ${it.album}`);
    const artist = norm(it.artist);
    const BAD = ['live', 'cover', 'remix', 'karaoke', 'instrumental', 'sped up', 'slowed', 'nightcore', 'reaction', '8d', 'reverb', 'acoustic', 'tutorial', 'lesson', 'mashup', 'extended'];
    const scored = entries.map((e) => {
      const title = norm(e.title), channel = norm(e.channel || e.uploader);
      let s = 0;
      if (it.duration && e.duration) {
        const dd = Math.abs(e.duration - it.duration);
        s += dd <= 2 ? 40 : dd <= 5 ? 30 : dd <= 10 ? 15 : dd <= 20 ? 0 : -40;
      }
      s += want.length ? (want.filter((w) => title.includes(w)).length / want.length) * 30 : 0;
      if (artist && (title.includes(artist) || channel.includes(artist))) s += 15;
      if (/ - topic$/i.test(e.channel || e.uploader || '')) s += 20;
      if (/vevo/i.test(e.channel || '')) s += 10;
      if (/official (audio|music video|video)/i.test(e.title || '')) s += 8;
      for (const b of BAD) if (title.includes(b) && !wantAll.includes(b)) s -= 25;
      return { id: e.id, url: e.url && /^https?:/.test(e.url) ? e.url : `https://www.youtube.com/watch?v=${e.id}`, title: e.title, channel: e.channel || e.uploader || '', duration: e.duration, score: Math.round(s) };
    }).sort((a, b) => b.score - a.score);
    return scored;
  }

  async function lyricsFor(it) {
    try {
      const params = { artist_name: it.artist || '', track_name: it.title, ...(it.album ? { album_name: it.album } : {}), ...(it.duration ? { duration: String(it.duration) } : {}) };
      let r = await wd.net.fetch(`https://lrclib.net/api/get?${new URLSearchParams(params)}`, { timeout: 15 });
      let d = r.ok ? r.json() : null;
      if (!d || (!d.syncedLyrics && !d.plainLyrics)) {
        r = await wd.net.fetch(`https://lrclib.net/api/search?${new URLSearchParams({ track_name: it.title, artist_name: it.artist || '' })}`, { timeout: 15 });
        const list = r.ok ? r.json() : [];
        d = (Array.isArray(list) ? list : []).find((x) => x.syncedLyrics) || (Array.isArray(list) ? list[0] : null);
      }
      if (!d || d.instrumental) return null;
      return { synced: d.syncedLyrics || '', plain: d.plainLyrics || (d.syncedLyrics || '').replace(/^\[[^\]]*\]\s?/gm, '') };
    } catch (_) { return null; }
  }

  async function enrich(it) {
    try {
      const r = await itunes('search', { term: `${it.artist} ${it.title}`, media: 'music', entity: 'song', limit: 5 });
      const best = (r.results || []).map(fromItunes).find((t) => norm(t.title) === norm(it.title) || norm(t.title).startsWith(norm(it.title)));
      if (!best) return {};
      return Object.fromEntries(Object.entries(best).filter(([k, v]) => v && (!it[k] || (k === 'cover' && !it.cover))));
    } catch (_) { return {}; }
  }

  function placement(it) {
    const ext = S.format;
    const lead = it.track ? `${it.disc && it.discCount > 1 ? it.disc + '-' : ''}${pad(it.track)} - ` : '';
    if (S.folders === 'flat') return { folder: '', name: `${safe(it.artist || 'Unknown artist', 60)} - ${safe(it.title, 120)}.${ext}` };
    const album = safe(it.album || 'Singles', 80);
    const folder = S.folders === 'album' ? album : `${safe(it.albumArtist || it.artist || 'Unknown artist', 60)}/${album}`;
    return { folder, name: `${lead}${safe(it.title, 120)}.${ext}` };
  }

  async function process(it) {
    const workFiles = [];
    try {
      await setItem(it, { status: 'matching', step: 'Finding the song', progress: 0, error: null });
      if (it.enrich) await setItem(it, { ...(await enrich(it)), enrich: false });
      let url = it.url || it.matchUrl;
      if (!url) {
        const cands = await findMatch(it);
        const best = cands[0];
        if (!best || best.score < 10) {
          await setItem(it, { status: 'failed', step: '', error: 'Song not found. Choose a recording or retry later.', candidates: cands.slice(0, 8) });
          return;
        }
        url = best.url;
        await setItem(it, { matchUrl: url, matchTitle: best.title, candidates: cands.slice(0, 8) });
      }

      // 1. Download and convert the audio.
      await setItem(it, { status: 'downloading', step: 'Downloading', progress: 0 });
      const args = ['--newline', '--no-colors', '--no-playlist', '--no-mtime', '-f', 'ba/b', '-x', '--audio-format', S.format, '--audio-quality', S.format === 'flac' ? '0' : S.quality, '-o', `${it._id}.%(ext)s`, '--', url];
      let lastPct = 0;
      const dl = await runTool('yt-dlp', args, {
        subdir: WORK, id: it._id,
        onLine: (l) => {
          const m = l.match(/^\[download\]\s+([\d.]+)%/);
          if (m && +m[1] - lastPct >= 5) { lastPct = +m[1]; setItem(it, { progress: lastPct }); }
          if (/^\[ExtractAudio\]/.test(l)) setItem(it, { step: 'Converting' });
        },
      });
      if (dl.status !== 'done') throw new Error(dl.status === 'cancelled' ? 'Cancelled' : (dl.lines.filter((l) => l.startsWith('ERROR')).pop() || 'Download failed').replace(/^ERROR:\s*/, ''));
      const audio = (dl.outputFiles || []).find((f) => f.toLowerCase().endsWith('.' + S.format)) || `${baseDir}/${WORK}/${it._id}.${S.format}`;
      workFiles.push(audio);

      // 2. Cover art and lyrics.
      await setItem(it, { status: 'tagging', step: 'Adding tags', progress: 100 });
      let cover = null;
      if (S.cover && it.cover && S.format !== 'opus') {
        try {
          const r = await wd.net.download(it.cover, { name: `${it._id}-cover.jpg`, subdir: WORK });
          if (r.status === 'done' || r.path) { cover = r.path; workFiles.push(cover); }
        } catch (_) { /* tag without a cover */ }
      }
      const lyr = S.lyrics !== 'off' ? await lyricsFor(it) : null;

      // 3. Write tags into the final file.
      const { folder, name } = placement(it);
      const meta = [['title', it.title], ['artist', it.artist], ['album', it.album], ['album_artist', it.albumArtist], ['genre', it.genre], ['date', it.year],
        ['track', it.track ? `${it.track}${it.trackCount ? '/' + it.trackCount : ''}` : ''], ['disc', it.disc ? `${it.disc}${it.discCount ? '/' + it.discCount : ''}` : ''],
        ['lyrics', lyr ? lyr.plain : ''], ['comment', 'Downloaded with AIO Tool Kit']].filter(([, v]) => v);
      const ff = ['-y', '-hide_banner', '-loglevel', 'error', '-i', audio, ...(cover ? ['-i', cover] : []), '-map', '0:a',
        ...(cover ? ['-map', '1:v', '-c:v', 'mjpeg', '-disposition:v:0', 'attached_pic', '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)'] : []),
        '-c:a', 'copy', '-map_metadata', '-1', ...meta.flatMap(([k, v]) => ['-metadata', `${k}=${v}`]), ...(S.format === 'mp3' ? ['-id3v2_version', '3'] : []), name];
      const tag = await runTool('ffmpeg', ff, { subdir: folder || undefined, id: it._id });
      if (tag.status !== 'done') throw new Error('Tagging failed: ' + (tag.lines.slice(-1)[0] || tag.status));
      const path = [baseDir, folder, name].filter(Boolean).join('/');
      if (lyr && lyr.synced && S.lyrics === 'lrc') {
        await wd.files.save({ subdir: folder || undefined, name: name.replace(/\.[^.]+$/, '.lrc'), text: lyr.synced, overwrite: true }).catch(() => {});
      }
      const entry = await libCol.insert({ title: it.title, artist: it.artist, album: it.album || '', albumArtist: it.albumArtist || '', track: it.track || null, cover: it.cover || '', duration: it.duration || null, path, format: S.format, lyrics: lyr ? (lyr.synced ? 'synced' : 'plain') : '', addedAt: Date.now() });
      library.unshift(entry);
      await setItem(it, { status: 'done', step: lyr ? (lyr.synced ? 'Done · synced lyrics' : 'Done · lyrics') : 'Done', path });
      if (it.remote) {
        try {
          await wd.link.sendFile(it.remote.peer, path);
        } catch (err) { wd.ui.toast(`Could not send ${it.title} back: ${err.message}`, 'error'); }
      }
      if (!items.some((x) => ['queued', 'matching', 'downloading', 'tagging'].includes(x.status))) wd.notify('Downloads finished', `${items.filter((x) => x.status === 'done').length} songs ready`).catch(() => {});
    } catch (err) {
      await setItem(it, { status: 'failed', step: '', error: err.message });
    } finally {
      for (const f of workFiles) wd.files.remove(f).catch(() => {});
      if (!$('v-library').hidden) renderLibrary();
    }
  }

  function renderQueue() {
    const active = items.filter((d) => !['done', 'failed', 'remote'].includes(d.status)).length;
    $('qCount').hidden = !active; $('qCount').textContent = active;
    if ($('v-queue').hidden) return;
    const done = items.filter((d) => d.status === 'done').length, failed = items.filter((d) => d.status === 'failed').length;
    $('qSummary').textContent = items.length ? `${active} in progress · ${done} done${failed ? ` · ${failed} failed` : ''}` : '';
    $('queue').innerHTML = items.length ? items.map((it) => {
      const busy = ['matching', 'downloading', 'tagging'].includes(it.status);
      const badge = it.status === 'done' ? '<span class="wd-badge wd-badge-green">Done</span>' : it.status === 'failed' ? '<span class="wd-badge wd-badge-red">Failed</span>' : it.status === 'remote' ? '<span class="wd-badge wd-badge-blue">On other device</span>' : it.status === 'queued' ? '<span class="wd-badge">Waiting</span>' : '';
      return `<div class="row q">${it.cover ? `<img loading="lazy" src="${esc(art(it.cover, 100))}" alt="" referrerpolicy="no-referrer">` : '<div class="ph"></div>'}
        <div class="meta"><div class="t">${esc(it.title)}</div><div class="s">${esc([it.artist, it.album].filter(Boolean).join(' · '))}</div>
          ${busy ? `<div class="bar"><i style="width:${it.status === 'downloading' ? it.progress || 2 : it.status === 'tagging' ? 100 : 5}%"></i></div><div class="step">${esc(it.step || '')}</div>` : ''}
          ${it.status === 'failed' ? `<div class="step" style="color:var(--wd-red)">${esc(it.error || 'Failed')}</div>` : ''}
          ${it.status === 'done' && it.matchTitle ? `<div class="step">${esc(it.step)} · from "${esc(it.matchTitle)}"</div>` : it.status === 'done' ? `<div class="step">${esc(it.step)}</div>` : ''}</div>
        ${badge}
        ${it.status === 'done' ? `<button class="wd-btn wd-btn-sm" data-play="${it._id}">Play</button>` : ''}
        ${it.status === 'failed' && it.candidates && it.candidates.length ? `<button class="wd-btn wd-btn-sm" data-pickmatch="${it._id}">Choose…</button>` : ''}
        ${it.status === 'failed' ? `<button class="wd-btn wd-btn-sm" data-retry="${it._id}">Retry</button>` : ''}
        ${it.status === 'done' && it.candidates && it.candidates.length > 1 ? `<button class="wd-btn wd-btn-sm wd-btn-ghost" data-pickmatch="${it._id}" title="Wrong version? Pick another recording">Wrong song?</button>` : ''}
        <button class="wd-btn wd-btn-sm wd-btn-ghost" data-remove="${it._id}" title="${busy ? 'Cancel' : 'Remove'}">✕</button></div>`;
    }).join('') : '<div class="empty">Nothing in the queue. Search for music or paste a link.</div>';
  }

  $('queue').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const it = items.find((x) => x._id === (b.dataset.play || b.dataset.retry || b.dataset.remove || b.dataset.pickmatch));
    if (!it) return;
    if (b.dataset.play) return wd.files.open(it.path).catch((err) => wd.ui.toast(err.message, 'error'));
    if (b.dataset.retry) { await setItem(it, { status: 'queued', step: 'Waiting', error: null, matchUrl: null }); return pump(); }
    if (b.dataset.pickmatch) return chooseMatch(it);
    if (b.dataset.remove) {
      if (running.has(it._id)) await wd.tools.cancel(running.get(it._id)).catch(() => {});
      await qCol.remove(it._id).catch(() => {});
      items = items.filter((x) => x !== it);
      renderQueue();
    }
  });

  function chooseMatch(it) {
    $('mFor').textContent = `${it.artist ? it.artist + ' - ' : ''}${it.title}${it.duration ? ' · ' + fmtDur(it.duration) : ''}`;
    $('mList').innerHTML = (it.candidates || []).map((c, i) => `<div class="row"><div class="meta"><div class="t">${esc(c.title)}</div><div class="s">${esc(c.channel)} · ${fmtDur(c.duration)}${c.url === it.matchUrl ? ' · current' : ''}</div></div><button class="wd-btn wd-btn-sm" data-c="${i}">Use this</button></div>`).join('');
    $('mList').onclick = async (e) => {
      const i = e.target.dataset.c;
      if (i == null) return;
      const c = it.candidates[+i];
      $('dlgMatch').close();
      if (it.status === 'done' && it.path) {
        await wd.files.remove(it.path).catch(() => {});
        const l = library.find((x) => x.path === it.path);
        if (l) { await libCol.remove(l._id).catch(() => {}); library = library.filter((x) => x !== l); }
      }
      await setItem(it, { status: 'queued', step: 'Waiting', error: null, matchUrl: c.url, matchTitle: c.title });
      pump();
    };
    $('mCancel').onclick = () => $('dlgMatch').close();
    $('dlgMatch').showModal();
  }

  // ----------------------------------------------------------------- library
  function renderLibrary() {
    const q = $('libSearch').value.trim().toLowerCase();
    const list = library.filter((t) => !q || [t.title, t.artist, t.album].some((x) => String(x || '').toLowerCase().includes(q)));
    if (!list.length) { $('library').innerHTML = `<div class="empty">${q ? 'No songs match.' : 'Songs you download show up here.'}</div>`; return; }
    const by = $('libGroup').value;
    const row = (t) => `<div class="row">${t.cover ? `<img loading="lazy" src="${esc(art(t.cover, 100))}" alt="" referrerpolicy="no-referrer">` : '<div class="ph"></div>'}
      <div class="meta"><div class="t">${esc(t.title)}</div><div class="s">${esc([t.artist, t.album, (t.format || '').toUpperCase(), t.lyrics ? (t.lyrics === 'synced' ? 'synced lyrics' : 'lyrics') : ''].filter(Boolean).join(' · '))}</div></div>
      <span class="d">${fmtDur(t.duration)}</span>
      <button class="wd-btn wd-btn-sm" data-lplay="${t._id}">Play</button><button class="wd-btn wd-btn-sm wd-btn-ghost" data-lshow="${t._id}" title="Show in folder">📁</button><button class="wd-btn wd-btn-sm wd-btn-ghost" data-ldel="${t._id}" title="Delete file">🗑</button></div>`;
    if (by === 'recent') { $('library').innerHTML = `<div class="rows">${list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0)).map(row).join('')}</div>`; return; }
    const groups = new Map();
    for (const t of list) {
      const k = by === 'artist' ? (t.albumArtist || t.artist || 'Unknown artist') : `${t.album || 'Singles'}\u0000${t.albumArtist || t.artist || ''}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(t);
    }
    $('library').innerHTML = [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, ts]) => {
      const [name, sub] = k.split('\u0000');
      ts.sort((a, b) => (a.track || 999) - (b.track || 999) || String(a.title).localeCompare(b.title));
      return `<div class="sec-h"><h2>${esc(name)}</h2><span class="wd-small wd-muted">${esc(sub || '')} · ${ts.length} song${ts.length === 1 ? '' : 's'}</span></div><div class="rows">${ts.map(row).join('')}</div>`;
    }).join('');
  }
  $('library').addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    const t = library.find((x) => x._id === (b.dataset.lplay || b.dataset.lshow || b.dataset.ldel));
    if (!t) return;
    try {
      if (b.dataset.lplay) await wd.files.open(t.path);
      if (b.dataset.lshow) await wd.files.reveal(t.path);
      if (b.dataset.ldel) {
        if (!confirm(`Delete "${t.title}" from your device?`)) return;
        await wd.files.remove(t.path).catch(() => {});
        await wd.files.remove(t.path.replace(/\.[^.]+$/, '.lrc')).catch(() => {});
        await libCol.remove(t._id);
        library = library.filter((x) => x !== t);
        renderLibrary();
      }
    } catch (err) { wd.ui.toast(err.message, 'error'); }
  });
  $('libDupes').onclick = () => {
    const groups = new Map();
    for (const t of library) { const k = keyOf(t); groups.set(k, [...(groups.get(k) || []), t]); }
    const dupes = [...groups.values()].filter((g) => g.length > 1).flat();
    if (!dupes.length) return wd.ui.toast('No duplicates found', 'ok');
    $('libSearch').value = '';
    $('library').innerHTML = `<div class="wd-notice" style="margin-bottom:10px">${dupes.length} songs share a title and artist with another song. Delete the copies you don't want.</div>`
      + `<div class="rows">${dupes.map((t) => `<div class="row"><div class="meta"><div class="t">${esc(t.title)}</div><div class="s">${esc([t.artist, t.album, t.path.split('/').slice(-2).join('/')].filter(Boolean).join(' · '))}</div></div><button class="wd-btn wd-btn-sm" data-lplay="${t._id}">Play</button><button class="wd-btn wd-btn-sm wd-btn-ghost" data-ldel="${t._id}">🗑</button></div>`).join('')}</div>`;
  };
  $('libM3u').onclick = async () => {
    if (!library.length) return wd.ui.toast('Your library is empty');
    const lines = ['#EXTM3U', ...library.flatMap((t) => [`#EXTINF:${t.duration || -1},${t.artist ? t.artist + ' - ' : ''}${t.title}`, t.path.startsWith(baseDir + '/') ? t.path.slice(baseDir.length + 1) : t.path])];
    try { const r = await wd.files.save({ name: 'Library.m3u8', text: lines.join('\n') + '\n', overwrite: true }); wd.ui.toast(`Saved ${r.name}`, 'ok'); } catch (err) { wd.ui.toast(err.message, 'error'); }
  };
  $('libFolder').onclick = () => wd.files.openFolder().catch((err) => wd.ui.toast(err.message, 'error'));
  $('libSearch').oninput = renderLibrary;
  $('libGroup').onchange = renderLibrary;

  // ------------------------------------------------- other devices (Device Link)
  async function linkOn() { try { return (await wd.link.status()).enabled; } catch (_) { return false; } }
  async function renderRemote() {
    $('remote').hidden = false;
    if (!(await linkOn())) { $('remotePeers').innerHTML = '<div class="wd-notice">Turn on Device Link in Settings and pair a computer or Android phone first.</div>'; return; }
    const peers = (await wd.link.peers()).filter((p) => p.paired);
    $('remotePeers').innerHTML = peers.length ? `<label class="wd-label">Download on</label><select class="wd-select" id="remotePeer">${peers.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.online ? '' : ' (offline)'}</option>`).join('')}</select>` : '<div class="wd-notice">No paired devices yet.</div>';
  }
  async function sendRemote(list, skipped) {
    const peer = $('remotePeer') && $('remotePeer').value;
    if (!peer) return wd.ui.toast('Pair a device that can download first', 'error');
    try {
      await wd.link.send(peer, 'adl_req', { items: list.map(({ title, artist, album, albumArtist, track, trackCount, disc, discCount, year, genre, cover, duration, url, kind, enrich: en }) => ({ title, artist, album, albumArtist, track, trackCount, disc, discCount, year, genre, cover, duration, url, kind, enrich: en })) });
      for (const t of list) { const doc = await qCol.insert({ ...t, status: 'remote', step: '', addedAt: Date.now() }); items.unshift(doc); }
      wd.ui.toast(`Sent ${list.length} song${list.length === 1 ? '' : 's'} to ${$('remotePeer').selectedOptions[0].textContent}${skipped ? ` · ${skipped} already here` : ''}`, 'ok');
      renderQueue();
    } catch (err) { wd.ui.toast(err.message, 'error'); }
  }
  let handled = new Set();
  async function pollRemote() {
    if (!S.remote || !supported || !(await linkOn())) return;
    let msgs = [];
    try { msgs = await wd.link.inbox({ channel: 'adl_req' }); } catch (_) { return; }
    for (const m of msgs.filter((x) => !x.outgoing && !handled.has(x.id))) {
      handled.add(m.id);
      await wd.kv.set('handledReqs', [...handled].slice(-200));
      const list = (m.payload && Array.isArray(m.payload.items) ? m.payload.items : []).filter((t) => t && t.title).slice(0, 500);
      for (const t of list) {
        const doc = await qCol.insert({ ...t, url: /^https?:\/\//.test(t.url || '') ? t.url : null, status: 'queued', step: `For ${m.peerName}`, addedAt: Date.now(), remote: { peer: m.peerId, peerName: m.peerName } });
        items.unshift(doc);
      }
      if (list.length) { wd.ui.toast(`${m.peerName} sent ${list.length} song${list.length === 1 ? '' : 's'} to download`, 'ok'); renderQueue(); pump(); }
    }
  }

  // --------------------------------------------------------------- wiring
  function showTab(name) {
    S.tab = name; saveSettings();
    document.querySelectorAll('#tabs .wd-tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === name)));
    for (const v of ['search', 'link', 'queue', 'library']) $('v-' + v).hidden = v !== name;
    if (name === 'queue') renderQueue();
    if (name === 'library') renderLibrary();
  }
  document.querySelectorAll('#tabs .wd-tab').forEach((b) => { b.onclick = () => showTab(b.dataset.view); });

  let history = [];
  $('searchForm').onsubmit = (e) => { e.preventDefault(); const q = $('q').value.trim(); if (q) { history.push({ q }); search(q); } };
  $('results').addEventListener('click', async (e) => {
    if (onPlayClick(e)) return;
    const el = e.target.closest('[data-song],[data-listsong],[data-allsongs],[data-alllist],[data-album],[data-artist],[data-back],[data-disco]');
    if (!el) return;
    const d = el.dataset;
    if (d.song != null) return addToQueue([{ ...lastSongs[+d.song], kind: 'catalog' }]);
    if (d.listsong != null) return addToQueue([{ ...lastList[+d.listsong], kind: 'catalog' }]);
    if (d.allsongs) return addToQueue(lastSongs.map((t) => ({ ...t, kind: 'catalog' })));
    if (d.alllist) return addToQueue(lastList.map((t) => ({ ...t, kind: 'catalog' })));
    if (d.disco) return discography(d.disco);
    if (d.album) { history.push({ album: d.album }); return openAlbum(d.album); }
    if (d.artist) { history.push({ artist: d.artist }); return openArtist(d.artist); }
    if (d.back) {
      history.pop();
      const prev = history[history.length - 1];
      if (!prev) { $('results').innerHTML = ''; return; }
      if (prev.q) return search(prev.q);
      if (prev.album) return openAlbum(prev.album);
      if (prev.artist) return openArtist(prev.artist);
    }
  });
  $('linkResult').addEventListener('click', (e) => onPlayClick(e));
  $('linkForm').onsubmit = (e) => { e.preventDefault(); const u = $('link').value.trim(); if (/^https?:\/\//.test(u)) readLink(u); else wd.ui.toast('Paste a full link', 'error'); };
  $('btnImport').onclick = async () => {
    let files;
    try { files = await wd.files.pick({ extensions: ['csv', 'm3u', 'm3u8', 'txt'] }); } catch (err) { return wd.ui.toast(err.message, 'error'); }
    const f = files && files[0];
    if (!f) return;
    try {
      const text = await (await fetch(f.url)).text();
      const list = parseList(f.name, text).filter((t) => t.title);
      if (!list.length) return wd.ui.toast('No songs found in that file', 'error');
      lastList = list;
      $('linkResult').innerHTML = `<div class="wd-card"><div class="wd-row"><div class="wd-grow"><h2>${esc(f.name)}</h2><div class="wd-muted">${list.length} songs · tags and covers are looked up in the catalog</div></div><button class="wd-btn wd-btn-primary" id="impGo">Download all</button></div>
        <div class="rows" style="margin-top:10px">${list.slice(0, 200).map((t, i) => `<div class="row" data-row="list:${i}">${playBtn('list', i)}<span class="n">${i + 1}</span><div class="meta"><div class="t">${esc(t.title)}</div><div class="s">${esc(t.artist || '')}</div></div></div>`).join('')}${list.length > 200 ? `<div class="wd-small wd-muted">…and ${list.length - 200} more</div>` : ''}</div></div>`;
      $('impGo').onclick = async () => { await addToQueue(list.map((t) => ({ ...t, kind: 'catalog', enrich: true }))); $('linkResult').innerHTML = ''; };
    } catch (err) { wd.ui.toast(err.message, 'error'); }
  };
  $('qRetry').onclick = async () => { for (const it of items.filter((x) => x.status === 'failed')) await setItem(it, { status: 'queued', step: 'Waiting', error: null }); pump(); };
  $('qClear').onclick = async () => {
    for (const it of items.filter((x) => x.status === 'done' || x.status === 'remote')) await qCol.remove(it._id).catch(() => {});
    items = items.filter((x) => x.status !== 'done' && x.status !== 'remote');
    renderQueue();
  };

  $('btnSettings').onclick = () => {
    $('sFormat').value = S.format; $('sQuality').value = S.quality; $('sFolders').value = S.folders; $('sLyrics').value = S.lyrics; $('sCountry').value = S.country;
    $('sConc').value = String(S.conc); $('sCover').checked = !!S.cover; $('sSkipDupes').checked = !!S.skipDupes; $('sRemote').checked = !!S.remote;
    $('dlgSettings').showModal();
  };
  $('sDone').onclick = () => $('dlgSettings').close();
  for (const [id, key] of [['sFormat', 'format'], ['sQuality', 'quality'], ['sFolders', 'folders'], ['sLyrics', 'lyrics'], ['sCountry', 'country'], ['sConc', 'conc'], ['sCover', 'cover'], ['sSkipDupes', 'skipDupes'], ['sRemote', 'remote']]) {
    $(id).onchange = (e) => { S[key] = e.target.type === 'checkbox' ? e.target.checked : key === 'conc' ? Number(e.target.value) : e.target.value; saveSettings(); if (key === 'conc') pump(); };
  }


  // ------------------------------------------------------------ listen first
  // A song can be played before it is downloaded: the catalog's 30-second preview starts at
  // once, and "Full song" streams the exact recording yt-dlp would download (so a wrong match
  // shows up before it is saved). Downloading afterwards keeps that recording.
  const P = { track: null, mode: '', full: new Map() };
  const audio = $('pAudio');
  const listOf = (name) => (name === 'songs' ? lastSongs : lastList);
  function onPlayClick(e) {
    const b = e.target.closest('[data-play]');
    if (!b) return false;
    e.preventDefault(); e.stopPropagation();
    const [list, i] = b.dataset.play.split(':');
    const t = listOf(list)[+i];
    if (!t) return true;
    if (P.track === t) { audio.paused ? audio.play() : audio.pause(); return true; }
    playTrack(t, b.dataset.play);
    return true;
  }
  async function playTrack(t, ref) {
    P.track = t; P.ref = ref;
    $('player').hidden = false; document.body.classList.add('has-player');
    $('pArt').src = t.cover ? art(t.cover, 100) : '';
    $('pTitle').textContent = t.title || 'Untitled';
    $('pDl').disabled = false; $('pDl').textContent = 'Download';
    const cached = P.full.get(keyOf(t));
    if (cached) return startFull(t, cached);
    if (t.preview) return start(t.preview, 'preview', `${t.artist || ''} · 30-second preview`);
    await playFull();
  }
  function start(src, mode, sub) {
    P.mode = mode;
    $('pSub').textContent = sub;
    $('pFull').hidden = mode === 'full';
    audio.src = src;
    audio.play().catch((err) => { if (err.name !== 'AbortError') setSub(`Could not play: ${err.message}`); });
    markPlaying();
  }
  const setSub = (s) => ($('pSub').textContent = s);
  function startFull(t, r) { start(r.stream, 'full', `${t.artist || ''} · full song${r.title ? ` · ${r.title}` : ''}`); }
  async function playFull() {
    const t = P.track;
    if (!t) return;
    if (!toolsReady) {
      setSub(supported ? 'Full songs need the one-time setup (yt-dlp) first' : 'Only the preview can play on this device');
      $('pFull').hidden = true;
      if (!t.preview) { audio.removeAttribute('src'); markPlaying(); }
      return;
    }
    audio.pause();
    setSub('Finding the full song…');
    $('pFull').disabled = true;
    try {
      let url = t.url || t.matchUrl, title = '', candidates = null;
      if (!url) {
        candidates = await findMatch(t);
        if (!candidates[0] || candidates[0].score < 10) throw new Error('No matching recording found');
        url = candidates[0].url; title = candidates[0].title;
      }
      // m4a/AAC plays in every web view (Opus/WebM does not in Safari's).
      const task = await runTool('yt-dlp', ['-g', '--no-playlist', '--no-warnings', '-f', 'ba[ext=m4a]/ba[acodec^=mp4a]/ba/b', '--', url]);
      const stream = task.lines.find((l) => /^https?:\/\//.test(l.trim()));
      if (task.status !== 'done' || !stream) throw new Error((task.lines.filter((l) => l.startsWith('ERROR')).pop() || 'Could not stream this song').replace(/^ERROR:\s*/, ''));
      const r = { stream: stream.trim(), url, title, candidates };
      P.full.set(keyOf(t), r);
      if (P.track === t) startFull(t, r);
    } catch (err) {
      if (P.track === t) setSub(err.message);
    } finally { $('pFull').disabled = false; }
  }
  function markPlaying() {
    document.querySelectorAll('.row.playing').forEach((r) => r.classList.remove('playing'));
    document.querySelectorAll('.play.on:not(#pPlay)').forEach((b) => { b.classList.remove('on'); b.textContent = '▶'; });
    if (!P.ref || $('player').hidden) return;
    const [ln, li] = P.ref.split(':');
    if (listOf(ln)[+li] !== P.track) return; // the list was replaced by a new search
    document.querySelectorAll(`[data-row="${P.ref}"]`).forEach((r) => r.classList.add('playing'));
    const playing = !audio.paused;
    document.querySelectorAll(`[data-play="${P.ref}"]`).forEach((b) => { b.classList.toggle('on', playing); b.textContent = playing ? '⏸' : '▶'; });
  }
  const fmtT = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '0:00');
  audio.addEventListener('timeupdate', () => {
    $('pCur').textContent = fmtT(audio.currentTime);
    $('pDur').textContent = fmtT(audio.duration);
    if (!seeking && audio.duration) $('pSeek').value = String(Math.round((audio.currentTime / audio.duration) * 1000));
  });
  for (const ev of ['play', 'pause', 'ended']) audio.addEventListener(ev, () => { $('pPlay').textContent = audio.paused ? '▶' : '⏸'; $('pPlay').classList.toggle('on', !audio.paused); markPlaying(); });
  audio.addEventListener('ended', () => { if (P.mode === 'preview') setSub(`${P.track?.artist || ''} · preview ended · play the full song?`); });
  audio.addEventListener('error', () => {
    if (!P.track || !audio.getAttribute('src')) return;
    // A stream link can expire; fetch a fresh one once.
    if (P.mode === 'full' && !P.retried) { P.retried = true; P.full.delete(keyOf(P.track)); return playFull(); }
    setSub('This audio could not be played here');
  });
  let seeking = false;
  for (const id of ['results', 'linkResult']) new MutationObserver(markPlaying).observe($(id), { childList: true });
  $('pSeek').oninput = () => { seeking = true; if (audio.duration) $('pCur').textContent = fmtT((audio.duration * $('pSeek').value) / 1000); };
  $('pSeek').onchange = () => { if (audio.duration) audio.currentTime = (audio.duration * $('pSeek').value) / 1000; seeking = false; };
  $('pPlay').onclick = () => { if (!audio.getAttribute('src')) return playFull(); audio.paused ? audio.play() : audio.pause(); };
  $('pFull').onclick = () => { P.retried = false; playFull(); };
  $('pClose').onclick = () => { audio.pause(); audio.removeAttribute('src'); P.track = null; P.ref = null; $('player').hidden = true; document.body.classList.remove('has-player'); markPlaying(); };
  $('pDl').onclick = async () => {
    const t = P.track;
    if (!t) return;
    const r = P.full.get(keyOf(t));
    const kind = t.url ? 'url' : 'catalog';
    // Keep the recording that was listened to.
    await addToQueue([{ ...t, kind, ...(r && !t.url ? { matchUrl: r.url, matchTitle: r.title, candidates: (r.candidates || []).slice(0, 8) } : {}) }]);
    $('pDl').textContent = 'Added'; $('pDl').disabled = true;
  };
  document.addEventListener('keydown', (e) => {
    if ($('player').hidden || e.target.closest('input,textarea,select,button') || document.querySelector('dialog[open]')) return;
    if (e.code === 'Space') { e.preventDefault(); $('pPlay').click(); }
  });

  // ------------------------------------------------------------------ init
  (async () => {
    try { Object.assign(S, (await wd.kv.get('settings', {})) || {}); } catch (_) {}
    try { handled = new Set((await wd.kv.get('handledReqs', [])) || []); } catch (_) {}
    try { baseDir = String(await wd.files.downloadsDir()).replace(/[\\/]+$/, ''); } catch (_) {}
    items = (await qCol.find(null, { sort: '-_createdAt', limit: 500 })) || [];
    library = (await libCol.find(null, { sort: '-_createdAt', limit: 5000 })) || [];
    // Anything that was mid-way when the app closed starts again.
    for (const it of items.filter((x) => ['matching', 'downloading', 'tagging'].includes(x.status))) await setItem(it, { status: 'queued', step: 'Waiting' });
    showTab(S.tab || 'search');
    renderQueue();
    await checkTools();
    pollRemote();
    setInterval(pollRemote, 5000);
  })();
})();
