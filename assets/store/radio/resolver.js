/* Station resolution: turns a pasted website or stream link into a playable stream.
 * Stages: direct link → Radio Browser directory → page HTML → scripts and iframes →
 * AzuraCast / Icecast status endpoints. Every candidate is validated before use. */
window.RadioResolver = (() => {
  const wd = window.webdeck;
  const RB = 'https://all.api.radio-browser.info/json';

  const AUDIO_TYPES = /^(audio\/|application\/ogg|application\/(x-)?mpegurl|application\/vnd\.apple\.mpegurl|video\/mp2t|audio\/x-scpls|application\/pls)/i;

  function b64bytes(b64, n) {
    const s = atob(b64 || '');
    const out = new Uint8Array(Math.min(n || s.length, s.length));
    for (let i = 0; i < out.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  function looksLikeAudio(bytes) {
    if (bytes.length < 4) return false;
    if (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) return true; // ID3
    if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) return true; // OggS
    if (bytes[0] === 0x47 && bytes.length > 188 && bytes[188] === 0x47) return true; // MPEG-TS
    for (let i = 0; i < Math.min(bytes.length - 1, 4096); i++) {
      if (bytes[i] === 0xff && (bytes[i + 1] & 0xe0) === 0xe0) return true; // MPEG / ADTS frame sync
    }
    return false;
  }

  const absolute = (u, base) => { try { return new URL(u.replace(/&amp;/g, '&').replace(/\\\//g, '/'), base).href; } catch { return null; } };
  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, '').toLowerCase(); } catch { return ''; } };
  const isHls = (u, type) => /\.m3u8(\?|$)/i.test(u) || /mpegurl/i.test(type || '') && !/\.m3u(\?|$)/i.test(u);

  function parsePls(text) {
    const m = text.match(/^\s*File\d+\s*=\s*(\S+)/im);
    return m ? m[1].trim() : null;
  }
  function parseM3u(text, base) {
    for (const line of text.split(/\r?\n/)) {
      const l = line.trim();
      if (l && !l.startsWith('#')) return absolute(l, base);
    }
    return null;
  }

  /** Probes a URL. Resolves {ok, url, hls, type, name?, bitrate?, codec?} or {ok:false, page:true, text} for HTML. */
  async function probe(url, depth = 0) {
    let r;
    try {
      r = await wd.net.fetch(url, { maxBytes: 16384, timeout: 12, as: 'base64', headers: { 'Icy-MetaData': '0' } });
    } catch (e) {
      return { ok: false, error: e.message };
    }
    const headers = r.headers || {};
    const type = (headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    const finalUrl = r.url || url;
    if (r.status >= 400) return { ok: false, error: `HTTP ${r.status}` };
    const text = () => { try { return new TextDecoder().decode(b64bytes(r.base64)); } catch { return ''; } };
    // Playlists that point at the real stream.
    if (depth < 2 && (/scpls|pls/.test(type) || /\.pls(\?|$)/i.test(finalUrl))) {
      const inner = parsePls(text());
      return inner ? probe(absolute(inner, finalUrl), depth + 1) : { ok: false, error: 'Empty playlist' };
    }
    if (/mpegurl/.test(type) || /\.m3u8?(\?|$)/i.test(finalUrl)) {
      const t = text();
      if (/#EXT-X-(STREAM-INF|TARGETDURATION|MEDIA-SEQUENCE)/.test(t)) return { ok: true, url: finalUrl, hls: true, type: 'hls' };
      if (depth < 2) {
        const inner = parseM3u(t, finalUrl);
        if (inner) return probe(inner, depth + 1);
      }
    }
    const info = {
      name: headers['icy-name'] || null,
      bitrate: parseInt(headers['icy-br'] || '', 10) || null,
      genre: headers['icy-genre'] || null,
      homepage: headers['icy-url'] || null,
    };
    if (AUDIO_TYPES.test(type)) return { ok: true, url: finalUrl, hls: false, type, ...info };
    if (/text\/html|application\/xhtml/.test(type)) return { ok: false, page: true, url: finalUrl, text: '' };
    if (looksLikeAudio(b64bytes(r.base64, 8192))) return { ok: true, url: finalUrl, hls: false, type: type || 'audio/mpeg', ...info };
    return { ok: false, error: `Not an audio stream (${type || 'unknown type'})` };
  }

  async function pageText(url) {
    try {
      const r = await wd.net.fetch(url, { timeout: 15 });
      if (!r.ok) return null;
      return { text: r.text || "", url: r.url || url };
    } catch { return null; }
  }

  // ---------------------------------------------------------------- page scanning
  const STREAM_HINT = /(stream|listen|live|radio|icecast|shoutcast|mount|\.mp3|\.aac|\.ogg|\.opus|\.m3u8?|\.pls|;\s*$)/i;
  const NOT_STREAM = /\.(js|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|html?|php|json|xml)(\?|$)|youtube\.com|facebook\.com|twitter\.com|instagram\.com|google|doubleclick|gstatic|cloudflare|jquery|fonts\./i;
  const KNOWN_HOSTS = /(zeno\.fm|streamtheworld\.com|radio\.co|radioking|streamguys|securenetsystems|ice\d*\.|icecast|shoutcast|live365|laut\.fm|radiojar|mixlr|stream\.|streaming\.|listen\.|audio\.|cdnstream|tritondigital|revma|liveradio|radionomy|infomaniak|rcs\.revma|playerservices|akamaized\.net\/hls\/live)/i;

  function scanText(text, base) {
    const found = [];
    const add = (u, why) => {
      const abs = absolute(u, base);
      if (!abs || !/^https?:/i.test(abs) || NOT_STREAM.test(abs)) return;
      if (!found.some((f) => f.url === abs)) found.push({ url: abs, why });
    };
    const un = text.replace(/\\u002F/gi, '/').replace(/\\\//g, '/').replace(/&amp;/g, '&');
    for (const m of un.matchAll(/<(?:audio|source)\b[^>]*\bsrc=["']([^"']+)["']/gi)) add(m[1], 'audio tag');
    for (const m of un.matchAll(/["'(\s]((?:https?:)?\/\/[^"'()\s<>]+?\.(?:pls|m3u8?))(?:[?#][^"'()\s<>]*)?["')\s]/gi)) add(m[1], 'playlist');
    for (const m of un.matchAll(/["'](https?:\/\/[^"'\s<>]+)["']/gi)) {
      const u = m[1];
      if (/\.(mp3|aac|aacp|ogg|opus|flac)(\?|$)/i.test(u) || /:(8000|8001|8002|8080|8443|8888|9000|7000)\//.test(u) || (/\/(stream|live|listen|radio|;)(\/|$|\?|\.|;)/i.test(u) && KNOWN_HOSTS.test(u)) || /\/;$/.test(u)) add(u, 'link');
      else if (KNOWN_HOSTS.test(u) && STREAM_HINT.test(new URL(u).pathname)) add(u, 'stream host');
    }
    // JSON player configs: "stream_url": "...", "streamUrl": "...", "file": "..."
    for (const m of un.matchAll(/["'](?:stream_?url|streamUrl|stream|file|src|url|listen_?url|mp3|aac|hls)["']\s*:\s*["']([^"']+)["']/gi)) {
      if (STREAM_HINT.test(m[1])) add(m[1], 'player config');
    }
    return found;
  }

  function rank(list) {
    const score = (c) => {
      const u = c.url.toLowerCase();
      let s = 0;
      if (c.why === 'audio tag') s += 6;
      if (c.why === 'player config') s += 4;
      if (/\.(mp3|aac|aacp)(\?|$)|;$|\/stream(\/|$|\?)/.test(u)) s += 3;
      if (/\.m3u8/.test(u)) s += 2;
      if (/\.(pls|m3u)(\?|$)/.test(u)) s += 1;
      if (/(320|256|192)/.test(u)) s += 1;
      if (/(64|48|32)k/.test(u)) s -= 1;
      if (KNOWN_HOSTS.test(u)) s += 2;
      if (/podcast|episode|archive|ondemand|jingle|preview|sample/.test(u)) s -= 6;
      return s;
    };
    return list.map((c) => ({ ...c, score: score(c) })).sort((a, b) => b.score - a.score);
  }

  function extractTitle(html) {
    const og = html.match(/<meta[^>]+property=["']og:(?:site_name|title)["'][^>]*content=["']([^"']+)["']/i);
    const t = og ? og[1] : (html.match(/<title\b[^>]*>([^<]+)<\/title>/i) || [])[1];
    if (!t) return null;
    const d = document.createElement('textarea');
    d.innerHTML = t;
    return d.value.split(/\s+[|\-–—·:]\s+/)[0].trim().slice(0, 80) || null;
  }
  function extractIcon(html, base) {
    const links = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).filter((l) => /rel=["'][^"']*(apple-touch-icon|icon)[^"']*["']/i.test(l));
    const sized = links.map((l) => ({ href: (l.match(/href=["']([^"']+)["']/i) || [])[1], size: parseInt((l.match(/sizes=["'](\d+)/i) || [])[1] || (/apple-touch/i.test(l) ? '180' : '16'), 10) })).filter((x) => x.href);
    sized.sort((a, b) => b.size - a.size);
    const og = html.match(/<meta[^>]+property=["']og:image["'][^>]*content=["']([^"']+)["']/i);
    return sized[0] ? absolute(sized[0].href, base) : og ? absolute(og[1], base) : null;
  }

  async function panelProbe(origin) {
    // AzuraCast
    try {
      const r = await wd.net.fetch(`${origin}/api/nowplaying`, { timeout: 8 });
      if (r.ok) {
        const j = await r.json();
        const arr = Array.isArray(j) ? j : [j];
        const url = arr.map((x) => x && x.station && (x.station.listen_url || (x.station.mounts && x.station.mounts[0] && x.station.mounts[0].url))).find(Boolean);
        if (url) return { url: absolute(url, origin), why: 'AzuraCast', name: arr[0].station.name };
      }
    } catch {}
    // Icecast
    try {
      const r = await wd.net.fetch(`${origin}/status-json.xsl`, { timeout: 8 });
      if (r.ok) {
        const j = await r.json();
        let src = j && j.icestats && j.icestats.source;
        if (src && !Array.isArray(src)) src = [src];
        if (src && src.length) {
          src.sort((a, b) => (b.listeners || 0) - (a.listeners || 0));
          const s = src.find((x) => x.listenurl) || src[0];
          if (s && s.listenurl) return { url: absolute(s.listenurl.replace(/^http:\/\/localhost(:\d+)?/, origin), origin), why: 'Icecast', name: s.server_name };
        }
      }
    } catch {}
    return null;
  }

  // ---------------------------------------------------------------- Radio Browser
  async function rb(path, params) {
    const qs = new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString();
    const r = await wd.net.fetch(`${RB}/${path}${qs ? '?' + qs : ''}`, { timeout: 20, headers: { 'User-Agent': 'AIO-Tool-Kit-Radio/2.0' } });
    if (!r.ok) throw new Error(`Radio Browser answered ${r.status}`);
    return r.json();
  }

  function fromRb(s) {
    return {
      name: (s.name || '').trim(),
      url: s.url_resolved || s.url,
      homepage: s.homepage || '',
      icon: s.favicon || '',
      tags: (s.tags || '').split(',').map((t) => t.trim()).filter(Boolean).slice(0, 6),
      country: s.countrycode || '',
      codec: s.codec || '',
      bitrate: s.bitrate || 0,
      hls: !!s.hls,
      rbId: s.stationuuid,
      votes: s.votes || 0,
    };
  }

  async function directory(homepage) {
    const host = hostOf(homepage);
    if (!host) return { matches: [] };
    const parts = host.split('.');
    const generic = /^(radio|live|stream|listen|player|online|fm|am|www|web|the|my|go|play)$/;
    const keyword = parts.slice(0, -1).reverse().find((p) => p.length > 2 && !generic.test(p)) || parts[0];
    let list = [];
    try { list = await rb('stations/search', { name: keyword, limit: 60, hidebroken: 'true', order: 'votes', reverse: 'true' }); } catch { return { matches: [] }; }
    const matches = list.filter((s) => hostOf(s.homepage) === host).map(fromRb);
    // Same station listed several times (different bitrates): keep one per name.
    const byName = new Map();
    for (const m of matches) if (!byName.has(m.name.toLowerCase())) byName.set(m.name.toLowerCase(), m);
    return { matches: [...byName.values()] };
  }

  // ---------------------------------------------------------------- main entry
  /**
   * resolve(input, onStage) → {station} | {ambiguous:[stations]} | {error}
   * onStage(key, state) where key ∈ link, directory, page, deep, panel and state ∈ on|ok|skip.
   */
  async function resolve(input, onStage = () => {}) {
    let url = input.trim();
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    try { new URL(url); } catch { return { error: 'That does not look like a web address.' }; }

    onStage('link', 'on');
    const direct = await probe(url);
    if (direct.ok) {
      onStage('link', 'ok');
      return { station: { name: direct.name || hostOf(url), url: direct.url, hls: direct.hls, homepage: direct.homepage || '', icon: '', tags: direct.genre ? direct.genre.split(/[,/]/).map((t) => t.trim()).filter(Boolean).slice(0, 4) : [], bitrate: direct.bitrate || 0, codec: direct.type } };
    }
    onStage('link', 'skip');

    onStage('directory', 'on');
    const dir = await directory(url);
    if (dir.matches.length > 1) { onStage('directory', 'ok'); return { ambiguous: dir.matches.slice(0, 12) }; }
    if (dir.matches.length === 1) {
      const p = await probe(dir.matches[0].url);
      if (p.ok) { onStage('directory', 'ok'); return { station: { ...dir.matches[0], url: p.url, hls: p.hls } }; }
    }
    onStage('directory', 'skip');

    onStage('page', 'on');
    const page = await pageText(url);
    if (!page) { onStage('page', 'skip'); return { error: direct.error ? `Could not open the page (${direct.error}).` : 'Could not open that page.' }; }
    const meta = { name: extractTitle(page.text) || hostOf(page.url), icon: extractIcon(page.text, page.url) || '', homepage: page.url };
    const tried = new Set();
    const tryList = async (cands) => {
      for (const c of rank(cands).slice(0, 8)) {
        if (tried.has(c.url)) continue;
        tried.add(c.url);
        const p = await probe(c.url);
        if (p.ok) return { ...meta, name: meta.name || p.name, url: p.url, hls: p.hls, bitrate: p.bitrate || 0, tags: p.genre ? [p.genre] : [] };
      }
      return null;
    };
    let st = await tryList(scanText(page.text, page.url));
    if (st) { onStage('page', 'ok'); return { station: st }; }
    onStage('page', 'skip');

    onStage('deep', 'on');
    const origin = new URL(page.url).origin;
    const scripts = [...page.text.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((m) => absolute(m[1], page.url)).filter((u) => u && hostOf(u).endsWith(hostOf(page.url).split('.').slice(-2).join('.'))).slice(0, 6);
    const frames = [...page.text.matchAll(/<iframe\b[^>]*\bsrc=["']([^"']+)["']/gi)].map((m) => absolute(m[1], page.url)).filter((u) => u && !/youtube|facebook|twitter|google|vimeo|recaptcha|maps|doubleclick|instagram|spotify\.com\/embed/i.test(u)).slice(0, 4);
    const extraHosts = new Set();
    for (const s of scripts) {
      const t = await pageText(s);
      if (!t) continue;
      for (const m of t.text.matchAll(/https?:\/\/([\w-]+\.)+[\w-]+(:\d+)?/g)) if (hostOf(m[0]).endsWith(hostOf(page.url).split('.').slice(-2).join('.')) && new URL(m[0]).origin !== origin) extraHosts.add(new URL(m[0]).origin);
      st = await tryList(scanText(t.text, t.url));
      if (st) { onStage('deep', 'ok'); return { station: st }; }
    }
    for (const f of frames) {
      const t = await pageText(f);
      if (!t) continue;
      st = await tryList(scanText(t.text, t.url));
      if (st) { onStage('deep', 'ok'); return { station: st }; }
      extraHosts.add(new URL(t.url).origin);
    }
    onStage('deep', 'skip');

    onStage('panel', 'on');
    for (const o of [origin, ...[...extraHosts].slice(0, 4)]) {
      const c = await panelProbe(o);
      if (c) {
        const p = await probe(c.url);
        if (p.ok) { onStage('panel', 'ok'); return { station: { ...meta, name: meta.name || c.name, url: p.url, hls: p.hls } }; }
      }
    }
    onStage('panel', 'skip');
    return { error: 'No playable stream was found on that page. Some sites only start their stream with JavaScript: find the stream link (often under "Listen" or "Player") and paste that instead.', meta };
  }

  /** Reads the current song from a SHOUTcast/Icecast stream's in-band ICY metadata. */
  async function nowPlaying(url) {
    try {
      // Most servers use a metadata interval of 8 or 16 KB: one request usually covers it.
      let r = await wd.net.fetch(url, { maxBytes: 16000 + 4081, timeout: 12, as: 'base64', headers: { 'Icy-MetaData': '1' } });
      const metaint = parseInt((r.headers || {})['icy-metaint'] || '', 10);
      if (!metaint || metaint > 65536) return null;
      if (metaint > 16000) r = await wd.net.fetch(url, { maxBytes: metaint + 4081, timeout: 12, as: 'base64', headers: { 'Icy-MetaData': '1' } });
      const bytes = b64bytes(r.base64);
      if (bytes.length <= metaint) return null;
      const len = bytes[metaint] * 16;
      if (!len) return '';
      const raw = new TextDecoder('utf-8').decode(bytes.slice(metaint + 1, metaint + 1 + len)).replace(/\0+$/, '');
      const m = raw.match(/StreamTitle='(.*?)';/s);
      return m ? m[1].trim() : '';
    } catch { return null; }
  }

  return { resolve, probe, rb, fromRb, nowPlaying, hostOf, parsePls, parseM3u };
})();
