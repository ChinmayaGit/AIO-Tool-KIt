// Playlist sources for Live TV: M3U/M3U8, Xtream Codes and XMLTV guides.
// Feature set follows IPTVnator (MIT, github.com/4gray/iptvnator).
(function () {
  'use strict';
  const wd = window.webdeck;

  // ------------------------------------------------------------------- M3U
  const attrRe = /([\w-]+)="([^"]*)"/g;

  /** Parses an M3U playlist. Returns { channels, epgUrls }. */
  function parseM3u(text) {
    const lines = text.replace(/^﻿/, '').split(/\r?\n/);
    const epgUrls = [];
    const channels = [];
    let cur = null, grp = '', opts = {};
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      if (line.startsWith('#EXTM3U')) {
        for (const [, k, v] of line.matchAll(attrRe)) if (/^(x-tvg-url|url-tvg|tvg-url)$/i.test(k)) epgUrls.push(...v.split(',').map((s) => s.trim()).filter(Boolean));
      } else if (line.startsWith('#EXTINF')) {
        const a = {};
        const head = line.slice(0, line.lastIndexOf(',') > 0 ? findNameComma(line) : line.length);
        for (const [, k, v] of head.matchAll(attrRe)) a[k.toLowerCase()] = v;
        const name = line.slice(findNameComma(line) + 1).trim() || a['tvg-name'] || 'Channel';
        cur = {
          name, tvgId: a['tvg-id'] || '', tvgName: a['tvg-name'] || '', logo: a['tvg-logo'] || '',
          group: a['group-title'] || '', chno: a['tvg-chno'] ? +a['tvg-chno'] || null : null,
          radio: a.radio === 'true', catchup: a.catchup || '',
        };
      } else if (line.startsWith('#EXTGRP:')) {
        grp = line.slice(8).trim();
      } else if (line.startsWith('#EXTVLCOPT:')) {
        const [k, ...v] = line.slice(11).split('=');
        if (/http-referr?er/i.test(k)) opts.ref = v.join('=').trim();
        if (/http-user-agent/i.test(k)) opts.ua = v.join('=').trim();
      } else if (!line.startsWith('#') && cur) {
        // Kodi style: url|User-Agent=…&Referer=…
        let url = line;
        const pipe = line.indexOf('|');
        if (pipe > 0) {
          url = line.slice(0, pipe);
          for (const kv of line.slice(pipe + 1).split('&')) {
            const [k, v = ''] = kv.split('=');
            if (/^user-agent$/i.test(k)) opts.ua = decodeURIComponent(v);
            if (/^referr?er$/i.test(k)) opts.ref = decodeURIComponent(v);
          }
        }
        if (!cur.group) cur.group = grp || 'Other';
        // The same address can appear under several names (or headers), so the name is part of the key.
        channels.push({ ...cur, url, ua: opts.ua || '', ref: opts.ref || '', key: `${url}#${cur.name}` });
        cur = null; grp = ''; opts = {};
      }
    }
    return { channels, epgUrls };
  }

  /** The comma before the channel name: the first one outside quotes. */
  function findNameComma(line) {
    let q = false;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '"') q = !q;
      else if (line[i] === ',' && !q) return i;
    }
    return line.length;
  }

  // ---------------------------------------------------------------- fetching
  async function fetchText(url, { ua, timeout = 60 } = {}) {
    const r = await wd.net.fetch(url, { timeout, as: 'base64', headers: ua ? { 'User-Agent': ua } : undefined });
    if (!r.ok) throw new Error(`The server answered ${r.status}${r.reason ? ' ' + r.reason : ''}`);
    const bytes = Uint8Array.from(atob(r.base64), (c) => c.charCodeAt(0));
    // Gzipped guides (.xml.gz) are common.
    if (bytes[0] === 0x1f && bytes[1] === 0x8b && 'DecompressionStream' in window) {
      const ds = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      return await new Response(ds).text();
    }
    return new TextDecoder().decode(bytes);
  }

  // ------------------------------------------------------------------ Xtream
  function xtream(src) {
    const base = src.server.replace(/\/+$/, '');
    const auth = `username=${encodeURIComponent(src.user)}&password=${encodeURIComponent(src.pass)}`;
    const api = async (action, extra = '') => {
      const r = await wd.net.fetch(`${base}/player_api.php?${auth}${action ? '&action=' + action : ''}${extra}`, { timeout: 60, headers: src.ua ? { 'User-Agent': src.ua } : undefined });
      if (!r.ok) throw new Error(`The server answered ${r.status}`);
      try { return JSON.parse(r.text); } catch (_) { throw new Error('The server did not answer like an Xtream Codes server.'); }
    };
    const path = (kind, id, ext) => `${base}/${kind}/${encodeURIComponent(src.user)}/${encodeURIComponent(src.pass)}/${id}.${ext}`;
    return {
      async account() {
        const r = await api('');
        if (!r?.user_info || r.user_info.auth === 0) throw new Error('The username or password was not accepted.');
        return r;
      },
      async live(fmt) {
        const [cats, streams] = await Promise.all([api('get_live_categories'), api('get_live_streams')]);
        const cat = Object.fromEntries((cats || []).map((c) => [String(c.category_id), c.category_name]));
        return (streams || []).map((s) => ({
          name: s.name, logo: s.stream_icon || '', group: cat[String(s.category_id)] || 'Other', chno: +s.num || null,
          tvgId: s.epg_channel_id || '', xid: s.stream_id, url: path('live', s.stream_id, fmt), key: `x:${src.id}:l:${s.stream_id}`, ua: src.ua || '',
          radio: s.stream_type === 'radio_streams',
        }));
      },
      async movies() {
        const [cats, streams] = await Promise.all([api('get_vod_categories'), api('get_vod_streams')]);
        const cat = Object.fromEntries((cats || []).map((c) => [String(c.category_id), c.category_name]));
        return (streams || []).map((s) => ({
          name: s.name, logo: s.stream_icon || '', group: cat[String(s.category_id)] || 'Other', rating: s.rating || '',
          url: path('movie', s.stream_id, s.container_extension || 'mp4'), key: `x:${src.id}:m:${s.stream_id}`, vod: true, ua: src.ua || '',
        }));
      },
      async series() {
        const [cats, list] = await Promise.all([api('get_series_categories'), api('get_series')]);
        const cat = Object.fromEntries((cats || []).map((c) => [String(c.category_id), c.category_name]));
        return (list || []).map((s) => ({ name: s.name, logo: s.cover || '', group: cat[String(s.category_id)] || 'Other', sid: s.series_id, plot: s.plot || '', key: `x:${src.id}:s:${s.series_id}` }));
      },
      async episodes(sid) {
        const r = await api('get_series_info', `&series_id=${encodeURIComponent(sid)}`);
        const out = [];
        for (const [season, eps] of Object.entries(r?.episodes || {})) {
          for (const e of eps) out.push({
            season: +season, ep: +e.episode_num, name: e.title || `Episode ${e.episode_num}`, logo: e.info?.movie_image || '',
            url: path('series', e.id, e.container_extension || 'mp4'), key: `x:${src.id}:e:${e.id}`, vod: true, ua: src.ua || '',
          });
        }
        return out.sort((a, b) => a.season - b.season || a.ep - b.ep);
      },
      /** Now and next for one channel. */
      async shortEpg(xid) {
        const r = await api('get_short_epg', `&stream_id=${encodeURIComponent(xid)}&limit=10`);
        const dec = (s) => { try { return decodeURIComponent(escape(atob(s || ''))); } catch (_) { return s || ''; } };
        return (r?.epg_listings || []).map((p) => ({
          start: (+p.start_timestamp || Date.parse(p.start + 'Z') / 1000) * 1000,
          stop: (+p.stop_timestamp || Date.parse(p.end + 'Z') / 1000) * 1000,
          title: dec(p.title), desc: dec(p.description),
        }));
      },
    };
  }

  // ------------------------------------------------------------------- XMLTV
  /** "20241208183000 +0100" → ms. */
  function xmltvTime(s) {
    const m = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})?\s*([+-]\d{4})?/.exec(s || '');
    if (!m) return NaN;
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
    if (!m[7]) return t;
    const sign = m[7][0] === '-' ? -1 : 1;
    return t - sign * ((+m[7].slice(1, 3)) * 60 + +m[7].slice(3, 5)) * 60000;
  }
  const unxml = (s) => (s || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&').trim();

  /**
   * Parses an XMLTV guide, keeping only programmes from 6 h ago to 36 h ahead.
   * Returns { byId: {channelId: [prog]}, names: {lowercased display name: channelId} }.
   */
  function parseXmltv(xml) {
    const names = {};
    for (const m of xml.matchAll(/<channel\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/channel>/g)) {
      for (const d of m[2].matchAll(/<display-name[^>]*>([\s\S]*?)<\/display-name>/g)) names[unxml(d[1]).toLowerCase()] = m[1];
    }
    const from = Date.now() - 6 * 3600e3, to = Date.now() + 36 * 3600e3;
    const byId = {};
    for (const m of xml.matchAll(/<programme\s+([^>]*)>([\s\S]*?)<\/programme>/g)) {
      const a = Object.fromEntries([...m[1].matchAll(attrRe)].map(([, k, v]) => [k, v]));
      const start = xmltvTime(a.start), stop = xmltvTime(a.stop);
      if (!(stop > from && start < to)) continue;
      const title = unxml((/<title[^>]*>([\s\S]*?)<\/title>/.exec(m[2]) || [])[1]);
      const desc = unxml((/<desc[^>]*>([\s\S]*?)<\/desc>/.exec(m[2]) || [])[1]);
      (byId[a.channel] ||= []).push({ start, stop, title, desc });
    }
    for (const k in byId) byId[k].sort((x, y) => x.start - y.start);
    return { byId, names };
  }

  window.TVSources = { parseM3u, fetchText, xtream, parseXmltv, xmltvTime };
})();
