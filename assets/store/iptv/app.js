// Live TV. Sources: the free iptv-org directory (only channels live right now), your own
// M3U playlists and Xtream Codes accounts. Playback, guide, favourites, recent and resume
// follow IPTVnator (MIT, github.com/4gray/iptvnator); streams play with hls.js / mpegts.js
// through the host's media proxy so servers without CORS (or needing a Referer) work.
(() => {
  'use strict';
  const wd = window.webdeck;
  const esc = wd.ui.escape;
  const $ = (id) => document.getElementById(id);
  const T = window.TVSources;
  const BASE = 'https://iptv-org.github.io';
  const RECHECK_MS = 6 * 3600e3;
  const REFRESH_MS = 24 * 3600e3;
  const MAX_ROWS = 600;
  const video = $('video');
  const db = { sources: wd.db.collection('sources'), favs: wd.db.collection('favorites') };

  const S = {
    src: 'free', kind: 'live', sources: [], items: [], series: null, current: null,
    favIds: new Set(), recent: [], resume: {}, guides: {}, countries: [], categories: [],
    player: null, numBuf: '', numTimer: null,
  };

  // ------------------------------------------------------------------ helpers
  const fmtTime = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  const ago = (t) => wd.ui.timeAgo(new Date(t).toISOString());
  const curSource = () => S.sources.find((s) => s._id === S.src);
  const proxify = (url, ch) => `/__webdeck/proxy?url=${encodeURIComponent(url)}${ch?.ua ? '&ua=' + encodeURIComponent(ch.ua) : ''}${ch?.ref ? '&ref=' + encodeURIComponent(ch.ref) : ''}`;

  function dialog(html, onSubmit) {
    const d = document.createElement('div');
    d.className = 'dlg';
    d.innerHTML = `<div class="wd-card" role="dialog" aria-modal="true">${html}</div>`;
    const close = () => d.remove();
    d.addEventListener('click', async (e) => {
      if (e.target === d || e.target.closest('[data-close]')) return close();
      const b = e.target.closest('[data-ok]');
      if (b && onSubmit) { b.disabled = true; try { if ((await onSubmit(d, b.dataset.ok)) !== false) close(); } finally { b.disabled = false; } }
    });
    document.body.appendChild(d);
    d.querySelector('input,select,button')?.focus();
    return d;
  }

  // ----------------------------------------------------------- free directory
  async function loadLists() {
    const cached = await wd.kv.get('lists', null);
    if (cached && Date.now() - cached.at < 7 * 86400e3) ({ countries: S.countries, categories: S.categories } = cached);
    else {
      S.countries = (await wd.net.fetch(`${BASE}/api/countries.json`)).json().map((c) => ({ code: c.code.toLowerCase(), name: c.name, flag: c.flag || '' })).sort((a, b) => a.name.localeCompare(b.name));
      S.categories = (await wd.net.fetch(`${BASE}/api/categories.json`)).json().map((c) => ({ id: c.id, name: c.name }));
      await wd.kv.set('lists', { at: Date.now(), countries: S.countries, categories: S.categories });
    }
  }
  function fillFreePick() {
    const kind = $('freeKind').value;
    $('freePick').innerHTML = kind === 'countries'
      ? S.countries.map((c) => `<option value="${c.code}">${esc(c.flag + ' ' + c.name)}</option>`).join('')
      : S.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
  }
  const scanKey = () => `scan:${$('freeKind').value}:${$('freePick').value}`;

  async function probe(ch) {
    try {
      const r = await wd.net.fetch(ch.url, { timeout: 8, maxBytes: 4096, headers: { ...(ch.ua ? { 'User-Agent': ch.ua } : {}), ...(ch.ref ? { Referer: ch.ref } : {}) } });
      if (!r.ok) return false;
      const t = (r.text || '').slice(0, 200);
      const type = (r.headers['content-type'] || '').toLowerCase();
      return t.startsWith('#EXTM3U') || /mpegurl|video\/|audio\/|mp2t|octet-stream/.test(type);
    } catch (_) { return false; }
  }

  async function scanFree() {
    const kind = $('freeKind').value, id = $('freePick').value;
    $('scan').disabled = true; $('bar').hidden = false;
    try {
      const { channels } = T.parseM3u((await wd.net.fetch(`${BASE}/iptv/${kind}/${id}.m3u`, { timeout: 30 })).text);
      const found = [];
      let done = 0;
      const queue = channels.slice();
      const worker = async () => {
        while (queue.length) {
          const ch = queue.shift();
          if (await probe(ch)) { found.push(ch); S.items = found.slice().sort((a, b) => a.name.localeCompare(b.name)); renderList(); }
          done++;
          $('bar').firstElementChild.style.width = `${(done / channels.length) * 100}%`;
          $('info').textContent = `Testing streams… ${done}/${channels.length} · ${found.length} live`;
        }
      };
      await Promise.all(Array.from({ length: 12 }, worker));
      await wd.kv.set(scanKey(), { at: Date.now(), total: channels.length, live: found });
    } catch (e) { wd.ui.toast(e.message, 'error'); }
    $('scan').disabled = false; $('bar').hidden = true;
    showFree();
  }

  async function showFree() {
    const saved = await wd.kv.get(scanKey(), null);
    S.items = saved ? saved.live : [];
    $('info').textContent = saved
      ? `${S.items.length} live of ${saved.total} channels · checked ${ago(saved.at)}${Date.now() - saved.at > RECHECK_MS ? ' · press “Find live channels” to refresh' : ''}`
      : 'Press “Find live channels” to test this list.';
    renderList();
  }

  // -------------------------------------------------------------- my sources
  async function loadSource(src, force) {
    if (src.type === 'xtream') return loadXtream(src, S.kind, force);
    const key = 'src:' + src._id;
    let data = await wd.kv.get(key, null);
    // Playlists from a link update themselves once a day (IPTVnator: "update on startup").
    if (!data || force || (src.url && Date.now() - data.at > REFRESH_MS)) {
      $('info').textContent = 'Loading playlist…'; $('bar').hidden = false; $('bar').classList.add('wd-indeterminate');
      try {
        const text = src.url ? await T.fetchText(src.url, { ua: src.ua }) : src.text;
        const parsed = T.parseM3u(text || '');
        if (!parsed.channels.length) throw new Error('No channels were found in this playlist.');
        parsed.channels.forEach((c) => { c.ua ||= src.ua || ''; c.ref ||= src.ref || ''; });
        data = { at: Date.now(), channels: parsed.channels, epgUrls: parsed.epgUrls };
        await wd.kv.set(key, data);
      } catch (e) {
        if (!data) throw e;
        wd.ui.toast('Could not update the playlist, showing the saved copy: ' + e.message, 'error');
      } finally { $('bar').hidden = true; $('bar').classList.remove('wd-indeterminate'); }
    }
    S.items = data.channels;
    $('info').textContent = `${data.channels.length} channels · updated ${ago(data.at)}`;
    loadGuide(src, data.epgUrls);
    return data;
  }

  async function loadXtream(src, kind, force) {
    const key = `xs:${src._id}:${kind}`;
    let data = await wd.kv.get(key, null);
    if (!data || force || Date.now() - data.at > REFRESH_MS) {
      $('info').textContent = `Loading ${kind === 'live' ? 'channels' : kind}…`; $('bar').hidden = false; $('bar').classList.add('wd-indeterminate');
      try {
        const x = T.xtream(src);
        const items = kind === 'live' ? await x.live(src.fmt || 'm3u8') : kind === 'movies' ? await x.movies() : await x.series();
        data = { at: Date.now(), items };
        await wd.kv.set(key, data);
      } catch (e) {
        if (!data) throw e;
        wd.ui.toast('Could not update, showing the saved list: ' + e.message, 'error');
      } finally { $('bar').hidden = true; $('bar').classList.remove('wd-indeterminate'); }
    }
    S.items = data.items;
    $('info').textContent = `${data.items.length} ${kind === 'live' ? 'channels' : kind} · updated ${ago(data.at)}`;
    return data;
  }

  /** XMLTV guide for an M3U source (from the playlist header or the source settings). */
  async function loadGuide(src, epgUrls) {
    const urls = [...new Set([...(src.epg ? [src.epg] : []), ...(epgUrls || [])])];
    if (!urls.length || S.guides[src._id]) return;
    S.guides[src._id] = { loading: true, byId: {}, names: {} };
    for (const u of urls.slice(0, 2)) {
      try {
        const g = T.parseXmltv(await T.fetchText(u, { timeout: 90 }));
        Object.assign(S.guides[src._id].byId, g.byId);
        Object.assign(S.guides[src._id].names, g.names);
      } catch (e) { console.warn('guide', u, e); }
    }
    S.guides[src._id].loading = false;
    renderList();
    if (S.current) renderGuide();
  }

  function programmesFor(ch) {
    const g = S.guides[ch.srcId || S.src];
    if (!g) return null;
    const id = (ch.tvgId && g.byId[ch.tvgId] && ch.tvgId) || g.names[(ch.tvgName || ch.name || '').toLowerCase()];
    return id ? g.byId[id] : null;
  }
  const nowOf = (progs) => progs?.find((p) => p.start <= Date.now() && p.stop > Date.now());

  // ------------------------------------------------------------------ views
  async function selectSource(id) {
    S.src = id; S.series = null; S.items = [];
    try { localStorage.setItem('tv-src', id); } catch (_) {}
    const src = curSource();
    $('freeBar').hidden = id !== 'free';
    $('kinds').hidden = src?.type !== 'xtream';
    $('refresh').hidden = !src;
    $('group').value = '';
    $('info').textContent = '';
    renderList();
    try {
      if (id === 'free') return await showFree();
      if (id === 'favs') { S.items = await db.favs.find(null, { sort: 'name' }); $('info').textContent = `${S.items.length} favourite${S.items.length === 1 ? '' : 's'} from all sources`; return renderList(); }
      if (id === 'recent') { S.items = S.recent.slice(); $('info').textContent = S.items.length ? 'Recently watched' : ''; return renderList(); }
      if (id === 'continue') { S.items = Object.values(S.resume).filter((r) => r.ch && r.t / r.d < 0.95).sort((a, b) => b.at - a.at).map((r) => r.ch); $('info').textContent = 'Movies and episodes you started'; return renderList(); }
      if (src) { await loadSource(src); renderList(); }
    } catch (e) {
      $('info').textContent = e.message;
      wd.ui.toast(e.message, 'error');
    }
  }

  function fillSources() {
    const opts = [['free', '🌍 Free channels (iptv-org)'], ['favs', '★ Favourites'], ['recent', '🕘 Recently watched']];
    if (Object.keys(S.resume).length) opts.push(['continue', '▶ Continue watching']);
    for (const s of S.sources) opts.push([s._id, (s.type === 'xtream' ? '🔑 ' : '📃 ') + s.name]);
    $('source').innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}" ${v === S.src ? 'selected' : ''}>${esc(l)}</option>`).join('');
  }

  function filtered() {
    const g = $('group').value, q = $('filter').value.trim().toLowerCase();
    return S.items.filter((c) => (!g || c.group === g) && (!q || c.name.toLowerCase().includes(q) || (c.group || '').toLowerCase().includes(q)));
  }

  function renderList() {
    const groups = [...new Set(S.items.map((c) => c.group).filter(Boolean))].sort();
    const g = $('group').value;
    $('group').innerHTML = '<option value="">All groups</option>' + groups.map((x) => `<option ${x === g ? 'selected' : ''}>${esc(x)}</option>`).join('');
    $('group').hidden = groups.length < 2;
    const shown = filtered();
    const posters = S.src !== 'favs' && S.src !== 'recent' && S.src !== 'continue' && curSource()?.type === 'xtream' && S.kind !== 'live' && !S.series;
    if (S.series) return renderEpisodes();
    if (!shown.length) {
      $('list').innerHTML = `<div class="wd-empty" style="padding:24px">${S.src === 'favs' ? 'Star channels or movies to keep them here.' : S.src === 'recent' ? 'Channels you watch show up here.' : S.items.length ? 'Nothing matches.' : S.src === 'free' ? 'No live channels yet.' : ''}</div>`;
      return;
    }
    const more = shown.length > MAX_ROWS ? `<div class="wd-small wd-muted" style="padding:8px">Showing ${MAX_ROWS} of ${shown.length}. Search or pick a group to narrow it down.</div>` : '';
    const rows = shown.slice(0, MAX_ROWS);
    if (posters) {
      $('list').innerHTML = `<div class="poster">${rows.map((c) => {
        const r = S.resume[c.key];
        return `<button class="item" data-key="${esc(c.key)}" title="${esc(c.name)}">${c.logo ? `<img src="${esc(c.logo)}" loading="lazy" referrerpolicy="no-referrer" alt="">` : '<span class="noimg"></span>'}${r ? `<span class="bar" style="display:block;width:${Math.min(100, (r.t / r.d) * 100)}%"></span>` : ''}<div>${esc(c.name)}</div></button>`;
      }).join('')}</div>${more}`;
      return;
    }
    const live = S.kind === 'live' || !curSource() || curSource()?.type !== 'xtream';
    $('list').innerHTML = rows.map((c, i) => {
      const now = nowOf(programmesFor(c));
      return `<div class="ch ${S.current?.key === c.key ? 'on' : ''}" data-key="${esc(c.key)}" role="button" tabindex="0">
        <span class="num">${c.chno || (S.src === 'free' || S.src === 'favs' || S.src === 'recent' ? '' : i + 1)}</span>
        ${c.logo ? `<img src="${esc(c.logo)}" loading="lazy" referrerpolicy="no-referrer" alt="">` : '<span class="noimg"></span>'}
        <div class="wd-grow" style="min-width:0"><div class="wd-ellipsis">${c.radio ? '📻 ' : ''}${esc(c.name)}</div>
          <div class="epg">${now ? '● ' + esc(now.title) : esc(c.srcName ? `${c.group || ''} · ${c.srcName}` : c.group || '')}</div></div>
        ${live || c.vod ? `<button class="star ${S.favIds.has(c.key) ? 'on' : ''}" data-star="${esc(c.key)}" aria-label="Favourite">${S.favIds.has(c.key) ? '★' : '☆'}</button>` : ''}</div>`;
    }).join('') + more;
  }

  async function openSeries(s) {
    S.series = { ...s, eps: null };
    renderList();
    try { S.series.eps = await T.xtream(curSource()).episodes(s.sid); }
    catch (e) { wd.ui.toast(e.message, 'error'); S.series.eps = []; }
    renderList();
  }

  function renderEpisodes() {
    const s = S.series;
    const head = `<div class="wd-row" style="margin-bottom:8px"><button class="wd-btn wd-btn-sm wd-btn-ghost" data-back="1">← Series</button><b class="wd-grow wd-ellipsis">${esc(s.name)}</b></div>${s.plot ? `<div class="wd-small wd-muted" style="margin-bottom:8px">${esc(s.plot)}</div>` : ''}`;
    if (!s.eps) { $('list').innerHTML = head + '<div class="wd-muted wd-small">Loading episodes…</div>'; return; }
    let season = null;
    $('list').innerHTML = head + s.eps.map((e) => {
      const r = S.resume[e.key];
      const h = e.season !== season ? `<div class="wd-small" style="margin:8px 0 2px;font-weight:700">Season ${e.season}</div>` : '';
      season = e.season;
      return `${h}<div class="ch ${S.current?.key === e.key ? 'on' : ''}" data-key="${esc(e.key)}" role="button" tabindex="0"><span class="num">${e.ep}</span>
        <div class="wd-grow" style="min-width:0"><div class="wd-ellipsis">${esc(e.name)}</div>${r ? `<div class="epg">${Math.round((r.t / r.d) * 100)}% watched</div>` : ''}</div></div>`;
    }).join('');
  }

  // ------------------------------------------------------------------ player
  function destroyPlayer() {
    if (S.player?.hls) S.player.hls.destroy();
    if (S.player?.ts) { try { S.player.ts.destroy(); } catch (_) {} }
    S.player = null;
    video.removeAttribute('src');
    video.load();
    $('quality').hidden = true; $('audioTrack').hidden = true;
  }

  const isTs = (url) => /\.ts(\?|$)/i.test(url) || /\/live\/[^/]+\/[^/]+\/\d+$/.test(url);
  const isHls = (url) => /\.m3u8?(\?|$)/i.test(url) || /mpegurl/i.test(url);

  async function play(ch) {
    if (!ch) return;
    destroyPlayer();
    S.current = { ...ch, srcId: ch.srcId || (curSource() ? S.src : ch.srcId), srcName: ch.srcName || curSource()?.name || '' };
    $('nowTitle').textContent = ch.name;
    $('nowMeta').textContent = [ch.group, S.current.srcName].filter(Boolean).join(' · ');
    $('liveDot').hidden = !!ch.vod;
    $('screenMsg').textContent = 'Connecting…';
    $('screenMsg').hidden = false;
    $('radio').hidden = !ch.radio;
    $('radioLogo').src = ch.logo || '';
    ['prevCh', 'nextCh'].forEach((id) => { $(id).hidden = !!ch.vod; });
    $('favNow').hidden = false; $('full').hidden = false;
    updateFavNow();
    video.hidden = false;
    renderList();
    addRecent(S.current);

    const url = ch.url;
    const Hls = window.Hls, mpegts = window.mpegts;
    if (!ch.vod && isTs(url) && !isHls(url) && mpegts?.isSupported()) {
      const ts = mpegts.createPlayer({ type: 'mpegts', isLive: true, url: new URL(proxify(url, ch), location.href).href }, { enableWorker: false, lazyLoad: false, liveBufferLatencyChasing: true });
      ts.attachMediaElement(video);
      ts.on(mpegts.Events.ERROR, () => fail());
      ts.load();
      S.player = { ts };
    } else if (!ch.vod && Hls?.isSupported() && (isHls(url) || !isTs(url))) {
      // Every request goes through the host proxy, but hls.js must still resolve relative
      // segment links against the stream's real address (after redirects), not the proxy's.
      const Base = Hls.DefaultConfig.loader;
      class ProxyLoader extends Base {
        load(context, config, callbacks) {
          const orig = context.url;
          context.url = proxify(orig, ch);
          const ok = callbacks.onSuccess;
          super.load(context, config, {
            ...callbacks,
            onSuccess: (response, stats, ctx, net) => {
              const real = this.loader?.getResponseHeader?.('x-final-url') || orig;
              response.url = real; ctx.url = orig;
              ok(response, stats, ctx, net);
            },
          });
        }
      }
      const hls = new Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30, loader: ProxyLoader });
      let recovered = 0;
      hls.on(Hls.Events.ERROR, (_, d) => {
        if (!d.fatal) return;
        if (d.type === Hls.ErrorTypes.MEDIA_ERROR && recovered++ < 2) return hls.recoverMediaError();
        if (d.type === Hls.ErrorTypes.NETWORK_ERROR && recovered++ < 2) return hls.startLoad();
        fail();
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => fillLevels(hls));
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => fillAudio(hls));
      hls.loadSource(url);
      hls.attachMedia(video);
      S.player = { hls };
    } else {
      // Native playback (Apple's HLS, MP4/MKV movies). Header-dependent streams use the proxy.
      video.src = ch.ua || ch.ref || ch.vod ? proxify(url, ch) : url;
      S.player = { native: true };
    }
    const r = ch.vod && S.resume[ch.key];
    if (r && r.t > 10 && r.t / r.d < 0.95) video.addEventListener('loadedmetadata', () => { video.currentTime = r.t; }, { once: true });
    try { await video.play(); $('screenMsg').hidden = true; }
    catch (err) { if (err.name !== 'AbortError') $('screenMsg').textContent = 'Press play to start'; }
    renderGuide();
  }

  function fail() {
    destroyPlayer();
    video.hidden = true;
    $('screenMsg').hidden = false;
    $('screenMsg').textContent = 'This stream is offline or can’t be played here. Try another one.';
  }
  video.addEventListener('playing', () => { $('screenMsg').hidden = true; });
  video.addEventListener('error', () => { if (S.player?.native) fail(); });

  function fillLevels(hls) {
    const lv = hls.levels || [];
    $('quality').hidden = lv.length < 2;
    $('quality').innerHTML = '<option value="-1">Auto quality</option>' + lv.map((l, i) => `<option value="${i}">${l.height ? l.height + 'p' : Math.round(l.bitrate / 1000) + ' kbps'}</option>`).join('');
  }
  function fillAudio(hls) {
    const t = hls.audioTracks || [];
    $('audioTrack').hidden = t.length < 2;
    $('audioTrack').innerHTML = t.map((a, i) => `<option value="${i}" ${i === hls.audioTrack ? 'selected' : ''}>${esc(a.name || a.lang || 'Track ' + (i + 1))}</option>`).join('');
  }
  $('quality').onchange = () => { if (S.player?.hls) S.player.hls.currentLevel = +$('quality').value; };
  $('audioTrack').onchange = () => { if (S.player?.hls) S.player.hls.audioTrack = +$('audioTrack').value; };

  // Resume positions for movies and episodes.
  let lastSave = 0;
  video.addEventListener('timeupdate', () => {
    const ch = S.current;
    if (!ch?.vod || !video.duration || !isFinite(video.duration) || Date.now() - lastSave < 5000) return;
    lastSave = Date.now();
    S.resume[ch.key] = { t: video.currentTime, d: video.duration, at: Date.now(), ch: { ...ch } };
    wd.kv.set('resume', S.resume).catch(() => {});
  });

  async function renderGuide() {
    const ch = S.current;
    if (!ch || ch.vod) { $('guide').hidden = true; return; }
    let progs = programmesFor(ch);
    const src = S.sources.find((s) => s._id === ch.srcId);
    if (!progs && src?.type === 'xtream' && ch.xid) {
      try { progs = await T.xtream(src).shortEpg(ch.xid); } catch (_) { progs = null; }
      if (S.current?.key !== ch.key) return;
    }
    const g = S.guides[ch.srcId];
    $('guide').hidden = !progs?.length && !g?.loading;
    $('guideNote').textContent = g?.loading ? 'Loading guide…' : '';
    if (!progs?.length) { $('guideList').innerHTML = ''; return; }
    const now = Date.now();
    const list = progs.filter((p) => p.stop > now - 2 * 3600e3 && p.start < now + 14 * 3600e3);
    $('guideList').innerHTML = list.map((p) => `<div class="prog ${p.start <= now && p.stop > now ? 'cur' : p.stop <= now ? 'past' : ''}">
      <span class="wd-muted">${fmtTime(p.start)}–${fmtTime(p.stop)}</span><div><b>${esc(p.title)}</b>${p.desc ? `<small>${esc(p.desc.slice(0, 220))}</small>` : ''}</div></div>`).join('');
    $('guideList').querySelector('.cur')?.scrollIntoView({ block: 'nearest' });
  }
  setInterval(() => { if (S.current && !S.current.vod) renderGuide(); }, 60000);

  // ---------------------------------------------------------- favourites etc
  async function toggleFav(ch) {
    const existing = (await db.favs.find({ key: ch.key }))[0];
    if (existing) { await db.favs.remove(existing._id); S.favIds.delete(ch.key); }
    else {
      const { _id, _createdAt, _updatedAt, ...rest } = ch;
      await db.favs.insert({ ...rest, srcId: ch.srcId || (curSource() ? S.src : ''), srcName: ch.srcName || curSource()?.name || '' });
      S.favIds.add(ch.key);
    }
    if (S.src === 'favs') await selectSource('favs'); else renderList();
    updateFavNow();
  }
  function updateFavNow() {
    const on = S.current && S.favIds.has(S.current.key);
    $('favNow').textContent = on ? '★ Favourite' : '☆ Favourite';
  }
  function addRecent(ch) {
    if (ch.vod) return;
    S.recent = [{ ...ch }, ...S.recent.filter((c) => c.key !== ch.key)].slice(0, 30);
    wd.kv.set('recent', S.recent).catch(() => {});
  }

  function step(d) {
    const list = S.series ? S.series.eps || [] : filtered();
    if (!list.length) return;
    const i = list.findIndex((c) => c.key === S.current?.key);
    play(list[(i + d + list.length) % list.length]);
  }

  // ------------------------------------------------------- manage sources
  function manage() {
    const rows = S.sources.map((s) => `<div class="wd-item"><div class="wd-grow"><b>${esc(s.name)}</b>
      <div class="wd-small wd-muted">${s.type === 'xtream' ? 'Xtream Codes · ' + esc(s.server) : s.url ? 'M3U link' : 'M3U file / text'}${s.ua ? ' · custom User-Agent' : ''}${s.epg ? ' · guide' : ''}</div></div>
      <button class="wd-btn wd-btn-sm" data-edit="${esc(s._id)}">Edit</button>
      <button class="wd-btn wd-btn-sm wd-btn-ghost" data-del="${esc(s._id)}" style="color:#f87171">Delete</button></div>`).join('');
    const d = dialog(`<h3 style="margin:0 0 10px">Playlists & accounts</h3>
      <div class="srcs wd-stack">${rows || '<div class="wd-small wd-muted">Nothing added yet.</div>'}</div>
      <div class="lbl wd-small" style="margin:16px 0 8px;font-weight:700">Add</div>
      <div class="wd-row" style="gap:8px;flex-wrap:wrap">
        <button class="wd-btn wd-btn-primary" data-ok="m3u-url">M3U link</button>
        <button class="wd-btn" data-ok="m3u-file">M3U file</button>
        <button class="wd-btn" data-ok="m3u-text">Paste M3U</button>
        <button class="wd-btn" data-ok="xtream">Xtream Codes login</button>
      </div>
      <div class="row-end"><button class="wd-btn wd-btn-ghost" data-close>Close</button></div>`, async (dlg, act) => { editSource(null, act); });
    d.addEventListener('click', async (e) => {
      const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
      if (ed) { d.remove(); editSource(S.sources.find((s) => s._id === ed.dataset.edit)); }
      if (del) {
        const s = S.sources.find((x) => x._id === del.dataset.del);
        if (!confirmInline(del, `Delete “${s.name}”?`)) return;
        await db.sources.remove(s._id);
        await wd.kv.remove('src:' + s._id); for (const k of ['live', 'movies', 'series']) await wd.kv.remove(`xs:${s._id}:${k}`);
        S.sources = S.sources.filter((x) => x._id !== s._id);
        d.remove(); fillSources(); if (S.src === s._id) selectSource('free'); manage();
      }
    });
  }
  /** Two-tap confirm on a button (no native dialogs in the app view). */
  function confirmInline(btn, label) {
    if (btn.dataset.armed) return true;
    btn.dataset.armed = '1'; const t = btn.textContent; btn.textContent = 'Tap again to delete';
    setTimeout(() => { delete btn.dataset.armed; btn.textContent = t; }, 3000);
    wd.ui.toast(label);
    return false;
  }

  async function editSource(src, kind) {
    const type = src?.type || (kind === 'xtream' ? 'xtream' : 'm3u');
    const mode = src ? (src.type === 'xtream' ? 'xtream' : src.url ? 'm3u-url' : 'm3u-text') : kind;
    if (mode === 'm3u-file') {
      let f;
      try { [f] = await wd.files.pick({ extensions: ['m3u', 'm3u8', 'txt'] }); } catch (e) { return wd.ui.toast(e.message, 'error'); }
      if (!f) return;
      const text = await (await fetch(f.url)).text();
      return saveSource({ type: 'm3u', name: f.name.replace(/\.[^.]+$/, ''), text });
    }
    const v = (k) => esc(src?.[k] || '');
    const fields = mode === 'xtream' ? `
      <label class="wd-label">Name</label><input class="wd-input" name="name" value="${v('name')}" placeholder="My provider">
      <label class="wd-label" style="margin-top:10px">Server address</label><input class="wd-input" name="server" value="${v('server')}" placeholder="http://example.com:8080" required>
      <div class="wd-row" style="gap:8px;margin-top:10px"><div class="wd-grow"><label class="wd-label">Username</label><input class="wd-input" name="user" value="${v('user')}" autocomplete="off"></div>
      <div class="wd-grow"><label class="wd-label">Password</label><input class="wd-input" name="pass" type="password" value="${v('pass')}" autocomplete="off"></div></div>
      <label class="wd-label" style="margin-top:10px">Stream format</label><select class="wd-select" name="fmt"><option value="m3u8">HLS (.m3u8)</option><option value="ts" ${src?.fmt === 'ts' ? 'selected' : ''}>MPEG-TS (.ts)</option></select>`
      : `<label class="wd-label">Name</label><input class="wd-input" name="name" value="${v('name')}" placeholder="My playlist">
      ${mode === 'm3u-url' ? `<label class="wd-label" style="margin-top:10px">Playlist link (M3U / M3U8)</label><input class="wd-input" name="url" value="${v('url')}" placeholder="https://…/playlist.m3u" required>`
        : `<label class="wd-label" style="margin-top:10px">Playlist text</label><textarea class="wd-input" name="text" rows="6" style="font-family:var(--wd-mono);font-size:12px" placeholder="#EXTM3U&#10;#EXTINF:-1,Channel&#10;https://…">${v('text')}</textarea>`}
      <label class="wd-label" style="margin-top:10px">TV guide link (XMLTV, optional)</label><input class="wd-input" name="epg" value="${v('epg')}" placeholder="Used in addition to the playlist’s own guide">
      <label class="wd-label" style="margin-top:10px">Referer (optional)</label><input class="wd-input" name="ref" value="${v('ref')}">`;
    dialog(`<h3 style="margin:0 0 10px">${src ? 'Edit' : 'Add'} ${type === 'xtream' ? 'Xtream Codes login' : 'playlist'}</h3>
      <form onsubmit="return false">${fields}
      <label class="wd-label" style="margin-top:10px">User-Agent (optional)</label><input class="wd-input" name="ua" value="${v('ua')}" placeholder="Some providers need a specific one"></form>
      <div class="wd-error" data-err hidden style="margin-top:10px"></div>
      <div class="row-end"><button class="wd-btn wd-btn-ghost" data-close>Cancel</button><button class="wd-btn wd-btn-primary" data-ok="save">${src ? 'Save' : 'Add'}</button></div>`,
    async (dlg) => {
      const f = Object.fromEntries(new FormData(dlg.querySelector('form')));
      const err = dlg.querySelector('[data-err]');
      const rec = { ...(src || {}), type, ...Object.fromEntries(Object.entries(f).map(([k, x]) => [k, String(x).trim()])) };
      try {
        if (type === 'xtream') {
          if (!/^https?:\/\//i.test(rec.server)) rec.server = 'http://' + rec.server;
          const acc = await T.xtream(rec).account();
          rec.name ||= new URL(rec.server).hostname;
          rec.expires = acc.user_info?.exp_date ? +acc.user_info.exp_date * 1000 : null;
        } else if (mode === 'm3u-url') {
          if (!/^https?:\/\//i.test(rec.url)) throw new Error('Enter an http(s) link.');
          rec.name ||= new URL(rec.url).hostname;
        } else {
          if (!T.parseM3u(rec.text).channels.length) throw new Error('No channels were found in this text.');
          rec.name ||= 'Pasted playlist';
        }
      } catch (e) { err.hidden = false; err.textContent = e.message; return false; }
      await saveSource(rec);
    });
  }

  async function saveSource(rec) {
    const { _id, _createdAt, _updatedAt, ...body } = rec;
    let saved;
    if (_id) { saved = await db.sources.update(_id, body); await wd.kv.remove('src:' + _id); for (const k of ['live', 'movies', 'series']) await wd.kv.remove(`xs:${_id}:${k}`); delete S.guides[_id]; }
    else saved = await db.sources.insert(body);
    S.sources = await db.sources.find(null, { sort: 'name' });
    S.src = saved._id;
    fillSources();
    await selectSource(saved._id);
    wd.ui.toast(`${saved.name} is ready`, 'ok');
  }

  // ------------------------------------------------------------------ events
  $('source').onchange = () => selectSource($('source').value);
  $('freeKind').onchange = () => { fillFreePick(); showFree(); };
  $('freePick').onchange = showFree;
  $('scan').onclick = scanFree;
  $('manage').onclick = manage;
  $('refresh').onclick = async () => { const s = curSource(); if (!s) return; delete S.guides[s._id]; try { await loadSource(s, true); renderList(); wd.ui.toast('Updated', 'ok'); } catch (e) { wd.ui.toast(e.message, 'error'); } };
  $('filter').oninput = renderList;
  $('group').onchange = renderList;
  $('kinds').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-kind]'); if (!b) return;
    S.kind = b.dataset.kind; S.series = null;
    document.querySelectorAll('[data-kind]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
    $('group').value = '';
    try { await loadXtream(curSource(), S.kind); } catch (err) { wd.ui.toast(err.message, 'error'); S.items = []; }
    renderList();
  });
  $('list').addEventListener('click', (e) => {
    if (e.target.closest('[data-back]')) { S.series = null; return renderList(); }
    const star = e.target.closest('[data-star]');
    const find = (k) => (S.series?.eps || []).find((c) => c.key === k) || S.items.find((c) => c.key === k);
    if (star) return toggleFav(find(star.dataset.star));
    const row = e.target.closest('[data-key]');
    if (!row) return;
    const it = find(row.dataset.key);
    if (it?.sid && !it.url) return openSeries(it);
    play(it);
  });
  $('list').addEventListener('keydown', (e) => { if (e.key === 'Enter') e.target.closest('[data-key]')?.click(); });
  $('prevCh').onclick = () => step(-1);
  $('nextCh').onclick = () => step(1);
  $('favNow').onclick = () => S.current && toggleFav(S.current);
  $('full').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : $('screen').requestFullscreen?.());
  $('credit').onclick = (e) => { e.preventDefault(); wd.openUrl('https://github.com/iptv-org/iptv'); };

  // Keyboard: ↑/↓ channel, digits jump to a channel number, F full screen, M mute.
  document.addEventListener('keydown', (e) => {
    if (e.target.closest('input, textarea, select, .dlg')) return;
    if (e.key === 'ArrowUp') { e.preventDefault(); step(-1); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); step(1); }
    else if (e.key === 'f' || e.key === 'F') $('full').click();
    else if (e.key === 'm' || e.key === 'M') video.muted = !video.muted;
    else if (/^\d$/.test(e.key)) {
      S.numBuf = (S.numBuf + e.key).slice(-4);
      $('numJump').hidden = false; $('numJump').textContent = S.numBuf;
      clearTimeout(S.numTimer);
      S.numTimer = setTimeout(() => {
        const n = +S.numBuf; S.numBuf = ''; $('numJump').hidden = true;
        const list = filtered();
        play(list.find((c) => c.chno === n) || list[n - 1]);
      }, 1200);
    }
  });

  (async () => {
    S.sources = await db.sources.find(null, { sort: 'name' }).catch(() => []);
    S.favIds = new Set((await db.favs.find().catch(() => [])).map((f) => f.key));
    S.recent = await wd.kv.get('recent', []).catch(() => []);
    S.resume = await wd.kv.get('resume', {}).catch(() => ({}));
    try { await loadLists(); } catch (e) { wd.ui.toast('Could not load the free channel directory: ' + e.message, 'error'); }
    fillFreePick();
    const guess = (navigator.language.split('-')[1] || 'us').toLowerCase();
    if (S.countries.some((c) => c.code === guess)) $('freePick').value = guess;
    let start = 'free';
    try { start = localStorage.getItem('tv-src') || 'free'; } catch (_) {}
    if (!['free', 'favs', 'recent', 'continue'].includes(start) && !S.sources.some((s) => s._id === start)) start = 'free';
    S.src = start;
    fillSources();
    selectSource(start);
    window.__tv = { S, play, selectSource, saveSource };
  })();
})();
