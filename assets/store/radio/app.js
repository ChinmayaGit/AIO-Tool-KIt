(() => {
  const wd = window.webdeck;
  const R = window.RadioResolver;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);
  const toast = (m, k) => wd.ui.toast(m, k);
  const fail = (e) => toast(e.message || String(e), 'error');
  const stationsDb = wd.db.collection('stations');
  const songsDb = wd.db.collection('songs');
  const recsDb = wd.db.collection('recordings');
  const audio = $('audio');

  const STARTER = [
    { name: 'Radio Paradise Mellow', url: 'https://stream.radioparadise.com/mellow-320', homepage: 'https://radioparadise.com', icon: '🌙', tags: ['chill', 'mellow'] },
    { name: 'Radio Paradise', url: 'https://stream.radioparadise.com/aac-320', homepage: 'https://radioparadise.com', icon: '🌴', tags: ['eclectic', 'rock'] },
    { name: 'FIP', url: 'https://icecast.radiofrance.fr/fip-hifi.aac', homepage: 'https://www.radiofrance.fr/fip', icon: '🎶', tags: ['eclectic', 'jazz'] },
    { name: 'KEXP 90.3 Seattle', url: 'https://kexp.streamguys1.com/kexp160.aac', homepage: 'https://www.kexp.org', icon: '🎸', tags: ['indie', 'alternative'] },
    { name: 'Radio Swiss Jazz', url: 'https://stream.srg-ssr.ch/m/rsj/mp3_128', homepage: 'https://www.radioswissjazz.ch', icon: '🎷', tags: ['jazz'] },
    { name: 'Radio Swiss Classic', url: 'https://stream.srg-ssr.ch/m/rsc_de/mp3_128', homepage: 'https://www.radioswissclassic.ch', icon: '🎻', tags: ['classical'] },
    { name: 'FIP Jazz', url: 'https://icecast.radiofrance.fr/fipjazz-hifi.aac', homepage: 'https://www.radiofrance.fr/fip/radio-jazz', icon: '🎺', tags: ['jazz'] },
    { name: 'NPR News', url: 'https://npr-ice.streamguys1.com/live.mp3', homepage: 'https://www.npr.org', icon: '📰', tags: ['news', 'talk'] },
  ];

  let view = 'library';
  let stations = [];
  let layout = 'list';
  let current = null; // station being played
  let wantPlay = false;
  let hls = null;
  let retry = 0;
  let retryTimer = null;
  let nowTitle = '';
  let metaTimer = null;
  let recording = null; // {id, path, started, station}
  let sleepAt = null, sleepMode = null, sleepTimer = null;
  let alarms = [];
  let tagsCache = null;
  let volume = 0.8;

  // ------------------------------------------------------------------ library
  async function load() {
    stations = (await stationsDb.find(null, { sort: 'order' }).catch(() => [])) || [];
    if (!stations.length && !(await wd.kv.get('seeded', false))) {
      for (const [i, s] of STARTER.entries()) await stationsDb.insert({ ...s, order: i, hls: false, plays: 0 });
      await wd.kv.set('seeded', true);
      stations = await stationsDb.find(null, { sort: 'order' });
    }
  }

  const icoHtml = (s, big) => (/^https?:/i.test(s.icon || '') ? `<img src="${esc(s.icon)}" alt="" loading="lazy" onerror="this.replaceWith(document.createTextNode('${big ? '📻' : '📻'}'))">` : esc(s.icon || '📻'));

  function renderLibrary() {
    const q = $('libFilter').value.trim().toLowerCase();
    const list = stations.filter((s) => !q || s.name.toLowerCase().includes(q) || (s.tags || []).some((t) => t.toLowerCase().includes(q)));
    $('btnLayout').textContent = layout === 'grid' ? 'List' : 'Grid';
    if (!list.length) {
      $('library').innerHTML = `<div class="empty">${stations.length ? 'No stations match.' : 'No stations yet. Add one by pasting its website, or find one in Discover.'}</div>`;
      return;
    }
    const playingId = current && current._id;
    if (layout === 'grid') {
      $('library').innerHTML = `<div class="grid">${list.map((s) => `<div class="gt ${s._id === playingId ? 'playing' : ''}" data-play="${s._id}" data-menu-long="${s._id}" title="${esc(s.name)}">
        <div class="ico">${icoHtml(s, true)}</div><div class="t">${s._id === playingId && wantPlay ? '<span class="eq"><i></i><i></i><i></i></span>' : ''}${esc(s.name)}</div>
        <button class="iconbtn" data-menu="${s._id}" style="position:absolute;top:2px;right:2px" aria-label="More">⋯</button></div>`).join('')}</div>`;
    } else {
      $('library').innerHTML = `<div class="list">${list.map((s) => `<div class="st ${s._id === playingId ? 'playing' : ''}" draggable="${q ? 'false' : 'true'}" data-id="${s._id}" data-play="${s._id}">
        <span class="handle hide-sm" title="Drag to reorder">⋮⋮</span>
        <div class="ico">${icoHtml(s)}</div>
        <div class="meta"><div class="t">${s._id === playingId && wantPlay ? '<span class="eq"><i></i><i></i><i></i></span>' : ''}${esc(s.name)}</div>
          <div class="s">${esc([(s.tags || []).slice(0, 3).join(', '), s.country, s.bitrate ? `${s.bitrate} kbps` : '', s.hls ? 'HLS' : ''].filter(Boolean).join(' · ') || R.hostOf(s.homepage || s.url))}</div></div>
        <button class="iconbtn" data-move="${s._id}" data-dir="-1" title="Move up">↑</button>
        <button class="iconbtn" data-menu="${s._id}" aria-label="More">⋯</button></div>`).join('')}</div>`;
    }
  }

  async function saveOrder(ids) {
    const byId = new Map(stations.map((s) => [s._id, s]));
    stations = ids.map((id) => byId.get(id)).filter(Boolean);
    await Promise.all(stations.map((s, i) => (s.order !== i ? stationsDb.update(s._id, { order: i }).then(() => { s.order = i; }) : null)));
    renderLibrary();
  }

  async function addStation(s, { play } = {}) {
    const dup = stations.find((x) => x.url === s.url || (s.rbId && x.rbId === s.rbId));
    if (dup) { toast(`${dup.name} is already in your stations`); if (play) playStation(dup); return dup; }
    const doc = await stationsDb.insert({
      name: s.name || R.hostOf(s.url), url: s.url, homepage: s.homepage || '', icon: s.icon || '📻', tags: s.tags || [], hls: !!s.hls,
      country: s.country || '', bitrate: s.bitrate || 0, codec: s.codec || '', rbId: s.rbId || null, order: stations.length, plays: 0,
    });
    stations.push(doc);
    toast(`Added ${doc.name}`, 'ok');
    renderLibrary();
    if (play) playStation(doc);
    return doc;
  }

  // ------------------------------------------------------------------ player
  function stopEngine() {
    if (hls) { hls.destroy(); hls = null; }
    audio.removeAttribute('src');
    audio.load();
  }

  function startEngine(s) {
    stopEngine();
    audio.volume = volume;
    const isHls = s.hls || /\.m3u8(\?|$)/i.test(s.url);
    if (isHls && !audio.canPlayType('application/vnd.apple.mpegurl') && window.Hls && window.Hls.isSupported()) {
      hls = new window.Hls({ liveSyncDurationCount: 3, manifestLoadingMaxRetry: 4 });
      hls.on(window.Hls.Events.ERROR, (_, d) => { if (d.fatal) onStreamError(); });
      hls.loadSource(s.url);
      hls.attachMedia(audio);
    } else {
      audio.src = s.url;
    }
    audio.play().catch((e) => { if (e && e.name === 'NotAllowedError') { wantPlay = false; renderPlayer(); toast('Tap play to start'); } });
  }

  async function playStation(s) {
    if (current && current._id === s._id && wantPlay) return togglePlay();
    if (recording) await stopRecording();
    current = s;
    wantPlay = true;
    retry = 0;
    nowTitle = '';
    startEngine(s);
    renderPlayer('Connecting…');
    renderLibrary();
    stationsDb.update(s._id, { plays: (s.plays || 0) + 1, lastPlayed: new Date().toISOString() }).catch(() => {});
    if (s.rbId) R.rb(`url/${s.rbId}`).catch(() => {}); // counts a listen in the directory
    wd.kv.set('last', s._id).catch(() => {});
    startMeta();
    setMediaSession();
  }

  function togglePlay() {
    if (!current) { if (stations[0]) playStation(stations[0]); return; }
    if (wantPlay) {
      wantPlay = false;
      clearTimeout(retryTimer);
      stopEngine(); // live radio: stop rather than pause, so resuming is live again
      stopMeta();
      renderPlayer();
    } else {
      wantPlay = true;
      retry = 0;
      startEngine(current);
      startMeta();
      renderPlayer('Connecting…');
    }
    renderLibrary();
  }

  function onStreamError() {
    if (!wantPlay || !current) return;
    clearTimeout(retryTimer);
    retry++;
    if (retry > 8) { wantPlay = false; renderPlayer(); toast(`${current.name} is not responding`, 'error'); renderLibrary(); return; }
    const wait = Math.min(30, 2 ** retry);
    renderPlayer(`Connection lost. Reconnecting in ${wait}s… (try ${retry})`);
    retryTimer = setTimeout(() => { if (wantPlay) { startEngine(current); renderPlayer('Reconnecting…'); } }, wait * 1000);
  }

  let stallTimer = null;
  audio.addEventListener('playing', () => { retry = 0; clearTimeout(stallTimer); renderPlayer(); });
  audio.addEventListener('waiting', () => { renderPlayer('Buffering…'); clearTimeout(stallTimer); stallTimer = setTimeout(onStreamError, 12000); });
  audio.addEventListener('stalled', () => { clearTimeout(stallTimer); stallTimer = setTimeout(onStreamError, 12000); });
  audio.addEventListener('error', () => { if (audio.getAttribute('src') || hls) onStreamError(); });
  audio.addEventListener('ended', onStreamError); // a live stream never ends on purpose
  window.addEventListener('online', () => { if (wantPlay && current && audio.paused) { retry = 0; startEngine(current); } });

  function renderPlayer(statusText) {
    $('player').hidden = !current;
    if (!current) return;
    $('pIco').innerHTML = icoHtml(current, true);
    $('pName').textContent = current.name;
    const bits = [];
    if (statusText) bits.push(statusText);
    else if (wantPlay) bits.push(nowTitle || 'Live');
    else bits.push('Stopped');
    if (recording) bits.push(`● REC ${fmtDur((Date.now() - recording.started) / 1000)}`);
    if (sleepAt) bits.push(`😴 ${Math.max(0, Math.ceil((sleepAt - Date.now()) / 60000))} min`);
    if (sleepMode === 'end') bits.push('😴 after this song');
    $('pNow').textContent = bits.join(' · ');
    $('pPlay').textContent = wantPlay ? '■' : '▶';
    $('pPlay').title = wantPlay ? 'Stop' : 'Play';
    $('pRec').classList.toggle('rec', !!recording);
    $('pRec').title = recording ? 'Stop recording' : 'Record';
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = wantPlay ? 'playing' : 'paused';
  }
  const fmtDur = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

  function setMediaSession() {
    if (!('mediaSession' in navigator) || !current) return;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({ title: nowTitle || current.name, artist: nowTitle ? current.name : 'Live radio', artwork: /^https?:/.test(current.icon || '') ? [{ src: current.icon, sizes: '512x512' }] : [] });
      navigator.mediaSession.setActionHandler('play', () => { if (!wantPlay) togglePlay(); });
      navigator.mediaSession.setActionHandler('pause', () => { if (wantPlay) togglePlay(); });
      navigator.mediaSession.setActionHandler('stop', () => { if (wantPlay) togglePlay(); });
      navigator.mediaSession.setActionHandler('nexttrack', () => step(1));
      navigator.mediaSession.setActionHandler('previoustrack', () => step(-1));
    } catch {}
  }
  function step(d) {
    if (!stations.length) return;
    const i = current ? stations.findIndex((s) => s._id === current._id) : -1;
    playStation(stations[(i + d + stations.length) % stations.length]);
  }

  // ---- now playing (ICY metadata)
  function stopMeta() { clearTimeout(metaTimer); metaTimer = null; }
  function startMeta() {
    stopMeta();
    const s = current;
    if (!s || s.hls) return;
    let misses = 0;
    const tick = async () => {
      if (!wantPlay || current !== s) return;
      const t = await R.nowPlaying(s.url);
      if (current !== s) return;
      if (t === null) misses++;
      if (t && t !== nowTitle && !/^\s*-?\s*$/.test(t)) {
        const prev = nowTitle;
        nowTitle = t;
        renderPlayer();
        setMediaSession();
        songsDb.insert({ title: t, station: s.name, stationId: s._id, at: new Date().toISOString() }).catch(() => {});
        if (prev && sleepMode === 'end') { sleepMode = null; fadeOutAndStop(8); }
      }
      if (misses < 3) metaTimer = setTimeout(tick, 20000);
    };
    metaTimer = setTimeout(tick, 1500);
  }

  // ---- recording
  async function startRecording() {
    if (!current || !wantPlay) return toast('Play a station first');
    if (current.hls || /\.m3u8/i.test(current.url)) return toast('This station streams in segments (HLS) and can\'t be recorded.', 'error');
    const ext = /aac|aacp|mp4/i.test(current.codec || current.url) ? 'aac' : /ogg|opus/i.test(current.codec || current.url) ? 'ogg' : 'mp3';
    const d0 = new Date(), p2 = (n) => String(n).padStart(2, '0');
    const stamp = `${d0.getFullYear()}-${p2(d0.getMonth() + 1)}-${p2(d0.getDate())} ${p2(d0.getHours())}.${p2(d0.getMinutes())}`;
    const name = `${current.name.replace(/[\\/:*?"<>|]/g, '_')} ${stamp}.${ext}`;
    const st = current;
    recording = { id: null, started: Date.now(), station: st.name, name };
    renderPlayer();
    const tickRec = setInterval(() => (recording ? renderPlayer() : clearInterval(tickRec)), 1000);
    try {
      const d = await wd.net.download(st.url, { name, subdir: 'Recordings', onStart: (x) => { if (recording) recording.id = x.id; } });
      await recsDb.insert({ path: d.path, name: d.name, station: st.name, seconds: Math.round((Date.now() - (recording ? recording.started : Date.now())) / 1000), at: new Date().toISOString() });
      toast(`Saved recording: ${d.name}`, 'ok');
    } catch (e) {
      if (e.code !== 'cancelled') fail(e);
    }
    recording = null;
    clearInterval(tickRec);
    renderPlayer();
    if (view === 'songs') renderSongs();
  }
  async function stopRecording() {
    if (!recording || !recording.id) { recording = null; return; }
    await wd.net.cancelDownload(recording.id, { keep: true }).catch(fail);
  }

  // ---- sleep timer
  function setSleep(v) {
    clearTimeout(sleepTimer);
    sleepAt = null;
    sleepMode = null;
    if (v === 'end') sleepMode = 'end';
    else if (+v > 0) {
      sleepAt = Date.now() + v * 60000;
      sleepTimer = setTimeout(() => fadeOutAndStop(60), Math.max(0, v * 60000 - 60000));
    }
    for (const b of $('sleepChips').children) b.classList.toggle('on', String(b.dataset.sleep) === String(v));
    $('sleepInfo').textContent = sleepMode === 'end' ? 'Stops when the current song changes (stations that send song titles only).' : sleepAt ? `Stops at ${new Date(sleepAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}. The volume fades out over the last minute.` : 'The volume fades out over the last minute.';
    renderPlayer();
  }
  function fadeOutAndStop(seconds) {
    const start = audio.volume, t0 = Date.now();
    const iv = setInterval(() => {
      const k = (Date.now() - t0) / (seconds * 1000);
      if (k >= 1 || !wantPlay) {
        clearInterval(iv);
        if (wantPlay) togglePlay();
        audio.volume = volume;
        sleepAt = null;
        setSleep(0);
        return;
      }
      audio.volume = Math.max(0, start * (1 - k));
    }, 500);
  }

  // ------------------------------------------------------------------ add station
  const STAGES = [['link', 'Checking the link'], ['directory', 'Looking it up in Radio Browser'], ['page', 'Scanning the website'], ['deep', 'Checking the site\'s player scripts and embeds'], ['panel', 'Asking the stream server (AzuraCast / Icecast)']];
  async function runAdd() {
    const input = $('aUrl').value.trim();
    if (!input) return;
    $('aGo').disabled = true;
    $('aResult').innerHTML = '';
    const state = {};
    const draw = () => { $('aStages').innerHTML = STAGES.filter(([k]) => state[k]).map(([k, label]) => `<div class="${state[k] === 'on' ? 'on' : state[k] === 'ok' ? 'ok' : ''}">${state[k] === 'ok' ? '✓' : state[k] === 'on' ? '…' : '–'} ${label}</div>`).join(''); };
    let res;
    try { res = await R.resolve(input, (k, s) => { state[k] = s; draw(); }); } catch (e) { res = { error: e.message }; }
    $('aGo').disabled = false;
    if (res.station) {
      const s = res.station;
      $('aResult').innerHTML = `<div class="st"><div class="ico">${icoHtml(s)}</div><div class="meta"><div class="t">${esc(s.name)}</div><div class="s">${esc(s.url)}</div></div>
        <button class="wd-btn wd-btn-sm" id="aEdit">Edit</button><button class="wd-btn wd-btn-sm wd-btn-primary" id="aSave">Add &amp; play</button></div>`;
      $('aSave').onclick = async () => { $('dlgAdd').close(); await addStation(s, { play: true }); };
      $('aEdit').onclick = () => { $('dlgAdd').close(); openEdit(null, s); };
    } else if (res.ambiguous) {
      $('aResult').innerHTML = `<p class="wd-small" style="margin-bottom:8px">Several stations use this website. Which one?</p><div class="list">${res.ambiguous.map((s, i) => `<div class="st" data-amb="${i}"><div class="ico">${icoHtml(s)}</div><div class="meta"><div class="t">${esc(s.name)}</div><div class="s">${esc([s.country, s.codec, s.bitrate ? s.bitrate + ' kbps' : ''].filter(Boolean).join(' · '))}</div></div><button class="wd-btn wd-btn-sm wd-btn-primary">Add</button></div>`).join('')}</div>`;
      $('aResult').onclick = async (e) => {
        const row = e.target.closest('[data-amb]');
        if (!row) return;
        const s = res.ambiguous[+row.dataset.amb];
        const p = await R.probe(s.url);
        if (!p.ok) return toast(`That stream isn't responding (${p.error || 'no audio'})`, 'error');
        $('dlgAdd').close();
        addStation({ ...s, url: p.url, hls: p.hls }, { play: true });
      };
    } else {
      $('aResult').innerHTML = `<div class="wd-notice">${esc(res.error || 'Nothing found')}</div>`;
      if (res.meta) $('aManual').onclick = () => { $('dlgAdd').close(); openEdit(null, { name: res.meta.name, homepage: res.meta.homepage, icon: res.meta.icon, url: '' }); };
    }
  }

  // ------------------------------------------------------------------ edit / menu
  let editing = null;
  function openEdit(st, draft) {
    editing = st;
    const s = st || draft || {};
    $('eTitle').textContent = st ? 'Edit station' : 'New station';
    $('eName').value = s.name || '';
    $('eUrl').value = s.url || '';
    $('eHome').value = s.homepage || '';
    $('eIcon').value = s.icon || '';
    $('eTags').value = (s.tags || []).join(', ');
    $('eTestOut').textContent = '';
    $('dlgEdit').showModal();
  }
  async function saveEdit() {
    const url = $('eUrl').value.trim();
    if (!/^https?:\/\//i.test(url)) return toast('Enter the stream URL (starting with http)', 'error');
    const patch = { name: $('eName').value.trim() || R.hostOf(url), url, homepage: $('eHome').value.trim(), icon: $('eIcon').value.trim() || '📻', tags: $('eTags').value.split(',').map((t) => t.trim()).filter(Boolean), hls: /\.m3u8(\?|$)/i.test(url) };
    if (editing) {
      const doc = await stationsDb.update(editing._id, patch);
      Object.assign(editing, doc || patch);
      if (current && current._id === editing._id) { current = editing; renderPlayer(); }
      renderLibrary();
    } else await addStation(patch);
    $('dlgEdit').close();
  }

  function menu(s) {
    $('mTitle').textContent = s.name;
    const items = [
      ['play', current && current._id === s._id && wantPlay ? '■ Stop' : '▶ Play'],
      ['edit', '✎ Edit'],
      ['share', '🔗 Copy stream link'],
      ['m3u', '⤓ Save as playlist file (.m3u)'],
      s.homepage ? ['site', '🌐 Open website'] : null,
      ['top', '⇡ Move to top'],
      ['del', '🗑 Delete'],
    ].filter(Boolean);
    $('mItems').innerHTML = items.map(([k, l]) => `<button class="wd-btn" style="justify-content:flex-start" data-act="${k}">${l}</button>`).join('');
    $('mItems').onclick = async (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      $('dlgMenu').close();
      const a = b.dataset.act;
      if (a === 'play') playStation(s);
      if (a === 'edit') openEdit(s);
      if (a === 'share') copy(`${s.name}\n${s.url}`);
      if (a === 'm3u') save(`${s.name}.m3u`, toM3u([s]));
      if (a === 'site') wd.openUrl(s.homepage).catch(fail);
      if (a === 'top') saveOrder([s._id, ...stations.filter((x) => x._id !== s._id).map((x) => x._id)]);
      if (a === 'del') {
        if (!confirm(`Delete ${s.name}?`)) return;
        await stationsDb.remove(s._id);
        stations = stations.filter((x) => x._id !== s._id);
        if (current && current._id === s._id) { if (wantPlay) togglePlay(); current = null; renderPlayer(); }
        renderLibrary();
        toast(`Deleted ${s.name}`);
      }
    };
    $('dlgMenu').showModal();
  }
  $('dlgMenu').addEventListener('click', (e) => { if (e.target === $('dlgMenu')) $('dlgMenu').close(); });

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); toast('Copied', 'ok'); } catch { toast(text); }
  }
  async function save(name, text) {
    try { const r = await wd.files.save({ name, text }); toast(`Saved ${r.name || name}`, 'ok'); } catch (e) { fail(e); }
  }

  // ------------------------------------------------------------------ import / export
  function toM3u(list) { return '#EXTM3U\n' + list.map((s) => `#EXTINF:-1${/^https?:/.test(s.icon || '') ? ` tvg-logo="${s.icon}"` : ''},${s.name}\n${s.url}`).join('\n') + '\n'; }
  function toPls(list) { return `[playlist]\n${list.map((s, i) => `File${i + 1}=${s.url}\nTitle${i + 1}=${s.name}\nLength${i + 1}=-1`).join('\n')}\nNumberOfEntries=${list.length}\nVersion=2\n`; }
  function toOpml(list) {
    const x = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
    return `<?xml version="1.0" encoding="UTF-8"?>\n<opml version="2.0"><head><title>Radio stations</title></head><body>\n${list.map((s) => `  <outline type="audio" text="${x(s.name)}" URL="${x(s.url)}" htmlUrl="${x(s.homepage)}" icon="${x(s.icon)}" tags="${x((s.tags || []).join(','))}"/>`).join('\n')}\n</body></opml>\n`;
  }
  const clean = (s) => ({ name: s.name, url: s.url, homepage: s.homepage || '', icon: s.icon || '', tags: s.tags || [], hls: !!s.hls, country: s.country || '', bitrate: s.bitrate || 0 });

  function parseImport(text, name) {
    const out = [];
    const t = text.trim();
    if (/^\s*\[playlist\]/i.test(t) || /\.pls$/i.test(name)) {
      const files = {}, titles = {};
      for (const m of t.matchAll(/^File(\d+)\s*=\s*(.+)$/gim)) files[m[1]] = m[2].trim();
      for (const m of t.matchAll(/^Title(\d+)\s*=\s*(.+)$/gim)) titles[m[1]] = m[2].trim();
      for (const k of Object.keys(files)) out.push({ name: titles[k] || R.hostOf(files[k]), url: files[k] });
    } else if (/^[[{]/.test(t)) {
      const j = JSON.parse(t);
      const arr = Array.isArray(j) ? j : j.stations || [];
      for (const s of arr) {
        const url = s.url || s.url_resolved || s.streamUrl || s.stream;
        if (url) out.push({ name: s.name || s.title || R.hostOf(url), url, homepage: s.homepage || s.website || '', icon: s.icon || s.favicon || s.logo || '', tags: Array.isArray(s.tags) ? s.tags : String(s.tags || '').split(',').map((x) => x.trim()).filter(Boolean) });
      }
    } else if (/<opml/i.test(t)) {
      const doc = new DOMParser().parseFromString(t, 'text/xml');
      for (const o of doc.querySelectorAll('outline')) {
        const url = o.getAttribute('URL') || o.getAttribute('url') || o.getAttribute('xmlUrl');
        if (url) out.push({ name: o.getAttribute('text') || o.getAttribute('title') || R.hostOf(url), url, homepage: o.getAttribute('htmlUrl') || '', icon: o.getAttribute('icon') || '', tags: (o.getAttribute('tags') || '').split(',').filter(Boolean) });
      }
    } else {
      let title = null, logo = null;
      for (const line of t.split(/\r?\n/)) {
        const l = line.trim();
        if (l.startsWith('#EXTINF')) { title = l.slice(l.lastIndexOf(',') + 1).trim(); logo = (l.match(/tvg-logo="([^"]+)"/) || [])[1] || null; }
        else if (/^https?:\/\//i.test(l)) { out.push({ name: title || R.hostOf(l), url: l, icon: logo || '' }); title = logo = null; }
      }
    }
    return out.filter((s) => /^https?:\/\//i.test(s.url)).map((s) => ({ ...s, hls: /\.m3u8(\?|$)/i.test(s.url) }));
  }

  async function doImport() {
    let files;
    try { files = await wd.files.pick({ extensions: ['json', 'opml', 'xml', 'm3u', 'm3u8', 'pls', 'txt'] }); } catch (e) { return fail(e); }
    if (!files || !files.length) return;
    try {
      const text = await (await fetch(await wd.files.url(files[0].path))).text();
      const list = parseImport(text, files[0].name);
      if (!list.length) return toast('No stations found in that file', 'error');
      let n = 0;
      for (const s of list) {
        if (stations.some((x) => x.url === s.url)) continue;
        stations.push(await stationsDb.insert({ ...s, icon: s.icon || '📻', tags: s.tags || [], order: stations.length, plays: 0 }));
        n++;
      }
      toast(`Imported ${n} station${n === 1 ? '' : 's'}${list.length - n ? ` (${list.length - n} already there)` : ''}`, 'ok');
      renderLibrary();
    } catch (e) { fail(e); }
  }

  function doExport() {
    $('mTitle').textContent = 'Export stations';
    const fmts = [['json', 'JSON (this app, keeps everything)'], ['opml', 'OPML (most radio apps)'], ['m3u', 'M3U playlist (VLC, media players)'], ['pls', 'PLS playlist (Winamp, older players)']];
    $('mItems').innerHTML = fmts.map(([k, l]) => `<button class="wd-btn" style="justify-content:flex-start" data-fmt="${k}">${l}</button>`).join('');
    $('mItems').onclick = (e) => {
      const b = e.target.closest('[data-fmt]');
      if (!b) return;
      $('dlgMenu').close();
      const list = stations.map(clean);
      const f = b.dataset.fmt;
      if (f === 'json') save('radio-stations.json', JSON.stringify({ app: 'AIO Tool Kit Radio', version: 1, stations: list }, null, 2));
      if (f === 'opml') save('radio-stations.opml', toOpml(list));
      if (f === 'm3u') save('radio-stations.m3u', toM3u(list));
      if (f === 'pls') save('radio-stations.pls', toPls(list));
    };
    $('dlgMenu').showModal();
  }

  // ------------------------------------------------------------------ discover
  function countryGuess() {
    const loc = (navigator.languages || [navigator.language || 'en-US']).map((l) => l.split('-')[1]).find(Boolean);
    if (loc) return loc.toUpperCase();
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const map = { 'Asia/Kolkata': 'IN', 'Asia/Calcutta': 'IN', 'Europe/London': 'GB', 'Europe/Berlin': 'DE', 'Europe/Paris': 'FR', 'Asia/Tokyo': 'JP', 'Australia/Sydney': 'AU', 'America/Sao_Paulo': 'BR', 'America/Mexico_City': 'MX', 'Europe/Madrid': 'ES', 'Asia/Seoul': 'KR' };
    return map[tz] || (tz.startsWith('America/') ? 'US' : '');
  }

  async function discover(by, q) {
    $('dResults').innerHTML = '<div class="empty">Searching…</div>';
    try {
      let list;
      const base = { limit: 60, hidebroken: 'true', order: 'clickcount', reverse: 'true' };
      if (by === 'near') list = await R.rb('stations/search', { ...base, countrycode: q });
      else if (by === 'country' && /^[A-Za-z]{2}$/.test(q)) list = await R.rb('stations/search', { ...base, countrycode: q.toUpperCase() });
      else if (by === 'country') list = await R.rb('stations/search', { ...base, country: q });
      else if (by === 'tag') list = await R.rb('stations/search', { ...base, tag: q.toLowerCase(), tagExact: 'false' });
      else if (by === 'language') list = await R.rb('stations/search', { ...base, language: q.toLowerCase() });
      else list = await R.rb('stations/search', { ...base, name: q, order: 'votes' });
      const seen = new Set();
      const items = list.map(R.fromRb).filter((s) => s.url && !seen.has(s.name.toLowerCase() + s.country) && seen.add(s.name.toLowerCase() + s.country));
      if (!items.length) { $('dResults').innerHTML = '<div class="empty">No stations found.</div>'; return; }
      $('dResults').innerHTML = `<div class="list">${items.map((s, i) => `<div class="st" data-d="${i}"><div class="ico">${icoHtml(s)}</div>
        <div class="meta"><div class="t">${esc(s.name)}</div><div class="s">${esc([s.country, s.tags.slice(0, 3).join(', '), s.codec, s.bitrate ? s.bitrate + ' kbps' : ''].filter(Boolean).join(' · '))}</div></div>
        <button class="iconbtn" data-dplay="${i}" title="Listen">▶</button>
        <button class="wd-btn wd-btn-sm ${stations.some((x) => x.url === s.url || (s.rbId && x.rbId === s.rbId)) ? '' : 'wd-btn-primary'}" data-dadd="${i}">${stations.some((x) => x.url === s.url || (s.rbId && x.rbId === s.rbId)) ? 'Added' : 'Add'}</button></div>`).join('')}</div>`;
      $('dResults').onclick = async (e) => {
        const a = e.target.closest('[data-dadd]'), p = e.target.closest('[data-dplay]');
        if (a) { await addStation(items[+a.dataset.dadd]); a.textContent = 'Added'; a.classList.remove('wd-btn-primary'); }
        else if (p) {
          const s = items[+p.dataset.dplay];
          current = null;
          playStation({ ...s, _id: 'preview:' + (s.rbId || s.url) });
        }
      };
    } catch (e) {
      $('dResults').innerHTML = `<div class="wd-notice">${esc(e.message)}</div>`;
    }
  }

  async function loadTags() {
    if (tagsCache) return tagsCache;
    try {
      const tags = await R.rb('tags', { order: 'stationcount', reverse: 'true', limit: 400, hidebroken: 'true' });
      tagsCache = tags.filter((t) => t.name && t.name.length < 24).map((t) => t.name);
    } catch { tagsCache = ['pop', 'rock', 'news', 'jazz', 'classical', 'dance', 'talk', 'electronic', 'hits', 'chillout', 'lofi', 'country']; }
    return tagsCache;
  }
  async function fillSuggest() {
    const by = $('dBy').value;
    let opts = [];
    if (by === 'tag') opts = await loadTags();
    if (by === 'country') { try { opts = (await R.rb('countries', { order: 'stationcount', reverse: 'true' })).map((c) => c.name); } catch {} }
    if (by === 'language') { try { opts = (await R.rb('languages', { order: 'stationcount', reverse: 'true', limit: 120 })).map((c) => c.name); } catch {} }
    $('dList').innerHTML = opts.slice(0, 400).map((o) => `<option value="${esc(o)}">`).join('');
    $('dQ').placeholder = { name: 'Station name…', tag: 'Genre, e.g. jazz, lofi, news…', country: 'Country, e.g. India or IN', language: 'Language, e.g. hindi, spanish' }[by];
  }

  // ------------------------------------------------------------------ alarms
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  let alarmEditing = null;
  function renderAlarms() {
    $('alarms').innerHTML = alarms.length ? `<div class="list">${alarms.map((a) => {
      const st = stations.find((s) => s._id === a.stationId);
      return `<div class="st" style="cursor:default"><div style="font:700 24px var(--wd-mono);width:86px">${esc(a.time)}</div>
        <div class="meta"><div class="t">${esc(st ? st.name : 'Station removed')}</div><div class="s">${a.days.length ? (a.days.length === 7 ? 'Every day' : a.days.map((d) => DAYS[d]).join(', ')) : 'Once'} · volume ${Math.round(a.vol * 100)}%${a.ramp ? ', rising' : ''}</div></div>
        <label class="wd-row wd-small"><input type="checkbox" data-alon="${a.id}" ${a.on ? 'checked' : ''}> On</label>
        <button class="iconbtn" data-aledit="${a.id}">✎</button><button class="iconbtn" data-aldel="${a.id}">🗑</button></div>`;
    }).join('')}</div>` : '<div class="empty">No alarms. Wake up to your favorite station.</div>';
  }
  function openAlarm(a) {
    if (!stations.length) return toast('Add a station first');
    alarmEditing = a || null;
    $('alTime').value = a ? a.time : '07:00';
    $('alStation').innerHTML = stations.map((s) => `<option value="${s._id}" ${a && a.stationId === s._id ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
    $('alDays').innerHTML = DAYS.map((d, i) => `<label><input type="checkbox" value="${i}" ${a ? (a.days.includes(i) ? 'checked' : '') : i > 0 && i < 6 ? 'checked' : ''}>${d}</label>`).join('');
    $('alVol').value = a ? a.vol : 0.6;
    $('alVolV').textContent = `${Math.round($('alVol').value * 100)}%`;
    $('alRamp').checked = a ? a.ramp : true;
    $('dlgAlarm').showModal();
  }
  async function saveAlarm() {
    const a = { id: alarmEditing ? alarmEditing.id : Math.random().toString(36).slice(2), time: $('alTime').value || '07:00', stationId: $('alStation').value, days: [...$('alDays').querySelectorAll('input:checked')].map((x) => +x.value), vol: +$('alVol').value, ramp: $('alRamp').checked, on: true };
    alarms = alarmEditing ? alarms.map((x) => (x.id === a.id ? a : x)) : [...alarms, a];
    alarms.sort((x, y) => x.time.localeCompare(y.time));
    await wd.kv.set('alarms', alarms);
    $('dlgAlarm').close();
    renderAlarms();
    toast(`Alarm set for ${a.time}`, 'ok');
  }
  const fired = new Set();
  function checkAlarms() {
    const now = new Date();
    const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    for (const a of alarms) {
      if (!a.on || a.time !== hm) continue;
      if (a.days.length && !a.days.includes(now.getDay())) continue;
      const key = `${a.id}-${now.toDateString()}-${hm}`;
      if (fired.has(key)) continue;
      fired.add(key);
      const st = stations.find((s) => s._id === a.stationId);
      if (!st) continue;
      if (!a.days.length) { a.on = false; wd.kv.set('alarms', alarms).catch(() => {}); renderAlarms(); }
      wd.notify(`⏰ ${a.time}: ${st.name}`, 'Good morning! Your radio alarm is playing.').catch(() => {});
      const target = a.vol;
      volume = a.ramp ? 0.05 : target;
      playStation(st);
      if (a.ramp) {
        const t0 = Date.now();
        const iv = setInterval(() => {
          const k = Math.min(1, (Date.now() - t0) / 60000);
          volume = 0.05 + (target - 0.05) * k;
          audio.volume = volume;
          $('pVol').value = volume;
          if (k >= 1) clearInterval(iv);
        }, 1000);
      }
    }
  }

  // ------------------------------------------------------------------ songs
  async function renderSongs() {
    const songs = (await songsDb.find(null, { sort: '-at', limit: 200 }).catch(() => [])) || [];
    $('songs').innerHTML = songs.length ? `<div class="np">${songs.slice(0, 200).map((s) => `<div><span>${new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span><span style="flex:1;min-width:0">${esc(s.title)} <span class="wd-muted">· ${esc(s.station)}</span></span>
        <button class="iconbtn" data-copy="${esc(s.title)}" title="Copy">⧉</button><button class="iconbtn" data-find="${esc(s.title)}" title="Search the web">🔎</button></div>`).join('')}</div>` : '<div class="empty">Song titles that stations send appear here while you listen.</div>';
    const recs = (await recsDb.find(null, { sort: '-at' }).catch(() => [])) || [];
    $('recs').innerHTML = recs.length ? `<div class="list">${recs.map((r) => `<div class="st" style="cursor:default"><div class="ico">🎙️</div><div class="meta"><div class="t">${esc(r.name)}</div><div class="s">${esc(r.station)} · ${fmtDur(r.seconds || 0)} · ${wd.ui.timeAgo(r.at)}</div></div>
      <button class="wd-btn wd-btn-sm" data-ropen="${esc(r.path)}">Play</button><button class="wd-btn wd-btn-sm wd-btn-ghost" data-rshow="${esc(r.path)}">Show</button><button class="iconbtn" data-rdel="${r._id}">🗑</button></div>`).join('')}</div>` : '<div class="empty">Press ⏺ in the player to record what you\'re listening to.</div>';
  }

  // ------------------------------------------------------------------ events
  function setView(v) {
    view = v;
    for (const b of $('tabs').children) b.setAttribute('aria-selected', String(b.dataset.view === v));
    for (const s of document.querySelectorAll('.view')) s.hidden = s.id !== `v-${v}`;
    if (v === 'library') renderLibrary();
    if (v === 'alarms') renderAlarms();
    if (v === 'songs') renderSongs();
    if (v === 'discover' && !$('dTags').children.length) loadTags().then((t) => { $('dTags').innerHTML = t.slice(0, 18).map((x) => `<button class="chip" data-tag="${esc(x)}">${esc(x)}</button>`).join(''); });
  }
  $('tabs').onclick = (e) => { const b = e.target.closest('[data-view]'); if (b) setView(b.dataset.view); };

  $('library').addEventListener('click', (e) => {
    const m = e.target.closest('[data-menu]');
    if (m) { e.stopPropagation(); const s = stations.find((x) => x._id === m.dataset.menu); if (s) menu(s); return; }
    const mv = e.target.closest('[data-move]');
    if (mv) {
      e.stopPropagation();
      const ids = stations.map((s) => s._id);
      const i = ids.indexOf(mv.dataset.move);
      if (i > 0) { [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]]; saveOrder(ids); }
      return;
    }
    const p = e.target.closest('[data-play]');
    if (p) { const s = stations.find((x) => x._id === p.dataset.play); if (s) playStation(s); }
  });
  // Long-press (grid) or right-click opens the menu.
  let pressT = null;
  $('library').addEventListener('contextmenu', (e) => { const t = e.target.closest('[data-play]'); if (t) { e.preventDefault(); const s = stations.find((x) => x._id === t.dataset.play); if (s) menu(s); } });
  $('library').addEventListener('touchstart', (e) => { const t = e.target.closest('[data-play]'); if (t) pressT = setTimeout(() => { const s = stations.find((x) => x._id === t.dataset.play); if (s) menu(s); }, 600); }, { passive: true });
  $('library').addEventListener('touchend', () => clearTimeout(pressT));
  // Drag to reorder (list view).
  let dragId = null;
  $('library').addEventListener('dragstart', (e) => { const r = e.target.closest('.st[data-id]'); if (!r) return; dragId = r.dataset.id; r.classList.add('drag'); e.dataTransfer.effectAllowed = 'move'; });
  $('library').addEventListener('dragover', (e) => { const r = e.target.closest('.st[data-id]'); if (!r || !dragId) return; e.preventDefault(); for (const x of document.querySelectorAll('.st.over')) x.classList.remove('over'); r.classList.add('over'); });
  $('library').addEventListener('drop', (e) => {
    const r = e.target.closest('.st[data-id]');
    if (!r || !dragId) return;
    e.preventDefault();
    const ids = stations.map((s) => s._id).filter((id) => id !== dragId);
    ids.splice(ids.indexOf(r.dataset.id), 0, dragId);
    dragId = null;
    saveOrder(ids);
  });
  $('library').addEventListener('dragend', () => { dragId = null; for (const x of document.querySelectorAll('.st.drag,.st.over')) x.classList.remove('drag', 'over'); });

  $('libFilter').oninput = renderLibrary;
  $('btnLayout').onclick = () => { layout = layout === 'grid' ? 'list' : 'grid'; wd.kv.set('layout', layout).catch(() => {}); renderLibrary(); };
  $('btnImport').onclick = doImport;
  $('btnExport').onclick = doExport;
  $('btnAdd').onclick = () => { $('aUrl').value = ''; $('aStages').innerHTML = ''; $('aResult').innerHTML = ''; $('aManual').onclick = () => { $('dlgAdd').close(); openEdit(null, {}); }; $('dlgAdd').showModal(); setTimeout(() => $('aUrl').focus(), 50); };
  $('addForm').onsubmit = (e) => { e.preventDefault(); runAdd(); };
  $('aClose').onclick = () => $('dlgAdd').close();
  $('eCancel').onclick = () => $('dlgEdit').close();
  $('eSave').onclick = saveEdit;
  $('eTest').onclick = async () => {
    $('eTestOut').textContent = 'Testing…';
    const p = await R.probe($('eUrl').value.trim());
    $('eTestOut').textContent = p.ok ? `✓ Plays (${p.hls ? 'HLS' : p.type}${p.bitrate ? `, ${p.bitrate} kbps` : ''})` : `✕ ${p.error || 'Not a stream'}`;
    if (p.ok && p.url !== $('eUrl').value.trim()) $('eUrl').value = p.url;
    if (p.ok && p.name && !$('eName').value) $('eName').value = p.name;
  };

  $('pPlay').onclick = togglePlay;
  $('pRec').onclick = () => (recording ? stopRecording() : startRecording());
  $('pSongs').onclick = () => setView('songs');
  $('pVol').oninput = () => { volume = +$('pVol').value; audio.volume = volume; wd.kv.set('volume', volume).catch(() => {}); };

  $('dForm').onsubmit = (e) => { e.preventDefault(); const q = $('dQ').value.trim(); if (q) discover($('dBy').value, q); };
  $('dBy').onchange = fillSuggest;
  $('dNear').onclick = () => { const c = countryGuess(); if (!c) return toast('Could not tell your country. Search by country instead.'); discover('near', c); };
  $('dTags').onclick = (e) => { const b = e.target.closest('[data-tag]'); if (!b) return; $('dBy').value = 'tag'; $('dQ').value = b.dataset.tag; discover('tag', b.dataset.tag); };

  $('sleepChips').onclick = (e) => { const b = e.target.closest('[data-sleep]'); if (b) setSleep(b.dataset.sleep); };
  $('btnAlarm').onclick = () => openAlarm(null);
  $('alCancel').onclick = () => $('dlgAlarm').close();
  $('alSave').onclick = saveAlarm;
  $('alVol').oninput = () => { $('alVolV').textContent = `${Math.round($('alVol').value * 100)}%`; };
  $('alarms').addEventListener('click', async (e) => {
    const on = e.target.closest('[data-alon]'), ed = e.target.closest('[data-aledit]'), del = e.target.closest('[data-aldel]');
    if (on) { const a = alarms.find((x) => x.id === on.dataset.alon); a.on = on.checked; await wd.kv.set('alarms', alarms); }
    if (ed) openAlarm(alarms.find((x) => x.id === ed.dataset.aledit));
    if (del) { alarms = alarms.filter((x) => x.id !== del.dataset.aldel); await wd.kv.set('alarms', alarms); renderAlarms(); }
  });

  $('songsClear').onclick = async () => { await songsDb.clear().catch(fail); renderSongs(); };
  $('recFolder').onclick = () => wd.files.openFolder().catch(fail);
  document.body.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.copy) copy(b.dataset.copy);
    if (b.dataset.find) wd.openUrl(`https://duckduckgo.com/?q=${encodeURIComponent(b.dataset.find)}`).catch(fail);
    if (b.dataset.ropen) wd.files.open(b.dataset.ropen).catch(fail);
    if (b.dataset.rshow) wd.files.reveal(b.dataset.rshow).catch(fail);
    if (b.dataset.rdel) {
      const r = await recsDb.get(b.dataset.rdel);
      if (r) { await wd.files.remove(r.path).catch(() => {}); await recsDb.remove(r._id); }
      renderSongs();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input,textarea,select') || document.querySelector('dialog[open]')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    if (e.key === 'ArrowRight' && e.altKey) step(1);
    if (e.key === 'ArrowLeft' && e.altKey) step(-1);
  });

  // ------------------------------------------------------------------ start
  (async () => {
    layout = await wd.kv.get('layout', 'list');
    volume = await wd.kv.get('volume', 0.8);
    alarms = await wd.kv.get('alarms', []);
    $('pVol').value = volume;
    await load();
    renderLibrary();
    const last = await wd.kv.get('last', null);
    const s = stations.find((x) => x._id === last);
    if (s) { current = s; renderPlayer(); }
    fillSuggest();
    setInterval(checkAlarms, 15000);
    checkAlarms();
  })();
})();
