/* Geodesy helpers for Compass: distances, bearings, coordinate formats, track statistics and GPX.
   window.Geo */
(() => {
  const R = 6371008.8; // mean Earth radius, metres
  const rad = Math.PI / 180, deg = 180 / Math.PI;
  const norm360 = (d) => ((d % 360) + 360) % 360;

  function distance(a, b) {
    const p1 = a.lat * rad, p2 = b.lat * rad;
    const dp = (b.lat - a.lat) * rad, dl = (b.lon - a.lon) * rad;
    const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
  }

  function bearing(a, b) {
    const p1 = a.lat * rad, p2 = b.lat * rad, dl = (b.lon - a.lon) * rad;
    const y = Math.sin(dl) * Math.cos(p2);
    const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    return norm360(Math.atan2(y, x) * deg);
  }

  const POINTS16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const cardinal16 = (d) => POINTS16[Math.round(norm360(d) / 22.5) % 16];
  const NAMES8 = ['North', 'North-east', 'East', 'South-east', 'South', 'South-west', 'West', 'North-west'];
  const cardinalName = (d) => NAMES8[Math.round(norm360(d) / 45) % 8];

  // ---- coordinate formats ----
  function dms(v, pos, neg) {
    const h = v >= 0 ? pos : neg;
    v = Math.abs(v);
    let d = Math.floor(v), m = Math.floor((v - d) * 60), s = ((v - d) * 60 - m) * 60;
    if (s >= 59.995) { s = 0; m++; }
    if (m >= 60) { m = 0; d++; }
    return `${d}°${String(m).padStart(2, '0')}′${s.toFixed(2).padStart(5, '0')}″${h}`;
  }
  function ddm(v, pos, neg) {
    const h = v >= 0 ? pos : neg;
    v = Math.abs(v);
    const d = Math.floor(v);
    return `${d}°${((v - d) * 60).toFixed(4).padStart(7, '0')}′${h}`;
  }

  function utm(lat, lon) {
    if (lat < -80 || lat > 84) return null;
    let zone = Math.floor((lon + 180) / 6) + 1;
    if (lat >= 56 && lat < 64 && lon >= 3 && lon < 12) zone = 32;
    if (lat >= 72) {
      if (lon >= 0 && lon < 9) zone = 31; else if (lon >= 9 && lon < 21) zone = 33;
      else if (lon >= 21 && lon < 33) zone = 35; else if (lon >= 33 && lon < 42) zone = 37;
    }
    const a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f), ep2 = e2 / (1 - e2), k0 = 0.9996;
    const phi = lat * rad, lam = lon * rad, lam0 = ((zone - 1) * 6 - 180 + 3) * rad;
    const N = a / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
    const T = Math.tan(phi) ** 2, C = ep2 * Math.cos(phi) ** 2, A = Math.cos(phi) * (lam - lam0);
    const e4 = e2 * e2, e6 = e4 * e2;
    const M = a * ((1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256) * phi
      - (3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024) * Math.sin(2 * phi)
      + (15 * e4 / 256 + 45 * e6 / 1024) * Math.sin(4 * phi)
      - (35 * e6 / 3072) * Math.sin(6 * phi));
    const E = k0 * N * (A + (1 - T + C) * A ** 3 / 6 + (5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5 / 120) + 500000;
    let Nn = k0 * (M + N * Math.tan(phi) * (A * A / 2 + (5 - T + 9 * C + 4 * C * C) * A ** 4 / 24
      + (61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6 / 720));
    if (lat < 0) Nn += 10000000;
    const band = 'CDEFGHJKLMNPQRSTUVWXX'[Math.floor((lat + 80) / 8)];
    return { zone, band, easting: E, northing: Nn };
  }

  // Open Location Code (plus code), full 10-digit form, per the published specification.
  const OLC = '23456789CFGHJMPQRVWX';
  function plusCode(lat, lon) {
    lat = Math.min(89.9999999, Math.max(-90, lat)) + 90;
    lon = norm360(lon + 180);
    let code = '', res = 20;
    for (let i = 0; i < 5; i++) {
      const la = Math.floor(lat / res), lo = Math.floor(lon / res);
      lat -= la * res; lon -= lo * res;
      code += OLC[la] + OLC[lo];
      if (i === 3) code += '+';
      res /= 20;
    }
    return code;
  }

  function format(lat, lon, kind) {
    switch (kind) {
      case 'dms': return `${dms(lat, 'N', 'S')} ${dms(lon, 'E', 'W')}`;
      case 'ddm': return `${ddm(lat, 'N', 'S')} ${ddm(lon, 'E', 'W')}`;
      case 'utm': {
        const u = utm(lat, lon);
        return u ? `${u.zone}${u.band} ${Math.round(u.easting)}E ${Math.round(u.northing)}N` : 'Outside UTM range';
      }
      case 'olc': return plusCode(lat, lon);
      default: return `${lat.toFixed(6)}, ${lon.toFixed(6)}`;
    }
  }

  // Accepts "12.34, 56.78", "12.34 56.78", DMS like 51°30'26"N 0°7'39"W, or a plus code is not parsed.
  function parse(text) {
    const t = String(text || '').trim().toUpperCase();
    const plain = t.match(/^(-?\d+(?:\.\d+)?)\s*[,; ]\s*(-?\d+(?:\.\d+)?)$/);
    if (plain) return check(+plain[1], +plain[2]);
    const re = /(\d+(?:\.\d+)?)\s*[°D ]\s*(?:(\d+(?:\.\d+)?)\s*['′M ]?\s*)?(?:(\d+(?:\.\d+)?)\s*["″S]?\s*)?([NSEW])/g;
    const parts = [...t.matchAll(re)];
    if (parts.length === 2) {
      const val = (m) => (+m[1] + (+m[2] || 0) / 60 + (+m[3] || 0) / 3600) * (m[4] === 'S' || m[4] === 'W' ? -1 : 1);
      let lat, lon;
      for (const m of parts) { if (m[4] === 'N' || m[4] === 'S') lat = val(m); else lon = val(m); }
      if (lat != null && lon != null) return check(lat, lon);
    }
    return null;
  }
  const check = (lat, lon) => (Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? { lat, lon } : null);

  // ---- units ----
  function fmtDist(m, units) {
    if (m == null || isNaN(m)) return '—';
    if (units === 'imperial') {
      const ft = m * 3.28084;
      return ft < 1000 ? `${Math.round(ft)} ft` : `${(m / 1609.344).toFixed(m < 16093 ? 2 : 1)} mi`;
    }
    return m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 10000 ? 2 : 1)} km`;
  }
  const fmtAlt = (m, units) => (m == null || isNaN(m) ? '—' : units === 'imperial' ? `${Math.round(m * 3.28084)} ft` : `${Math.round(m)} m`);
  const fmtSpeed = (ms, units) => (ms == null || isNaN(ms) ? '—' : units === 'imperial' ? `${(ms * 2.236936).toFixed(1)} mph` : `${(ms * 3.6).toFixed(1)} km/h`);
  function fmtPace(ms, units) {
    if (!ms || ms < 0.3) return '—';
    const sec = (units === 'imperial' ? 1609.344 : 1000) / ms;
    return `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')} /${units === 'imperial' ? 'mi' : 'km'}`;
  }
  function fmtDuration(ms) {
    if (!ms || ms < 0) ms = 0;
    const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    return h ? `${h}:${String(m).padStart(2, '0')}:${String(ss).padStart(2, '0')}` : `${m}:${String(ss).padStart(2, '0')}`;
  }

  // ---- track statistics ----
  // A track is { segments: [[{lat, lon, ele?, t?, spd?}]] }.
  function stats(segments) {
    let dist = 0, moving = 0, total = 0, maxSpeed = 0, gain = 0, loss = 0;
    let minEle = Infinity, maxEle = -Infinity, count = 0, start = null, end = null;
    const profile = []; // [{d, ele, lat, lon}] for the elevation chart
    for (const seg of segments || []) {
      let ref = null; // elevation reference for hysteresis
      for (let i = 0; i < seg.length; i++) {
        const p = seg[i];
        count++;
        if (p.t != null) { if (start == null || p.t < start) start = p.t; if (end == null || p.t > end) end = p.t; }
        if (p.ele != null && !isNaN(p.ele)) {
          minEle = Math.min(minEle, p.ele); maxEle = Math.max(maxEle, p.ele);
          if (ref == null) ref = p.ele;
          else if (Math.abs(p.ele - ref) >= 3) { if (p.ele > ref) gain += p.ele - ref; else loss += ref - p.ele; ref = p.ele; }
        }
        if (typeof p.spd === 'number' && p.spd > maxSpeed && p.spd < 150) maxSpeed = p.spd;
        if (i > 0) {
          const q = seg[i - 1];
          const d = distance(q, p);
          dist += d;
          if (p.t != null && q.t != null) {
            const dt = p.t - q.t;
            if (dt > 0) {
              total += dt;
              const v = d / (dt / 1000);
              if (v > 0.4 && v < 150) moving += dt;
              if (p.spd == null && dt >= 2000 && v > maxSpeed && v < 150) maxSpeed = v;
            }
          }
        }
        if (p.ele != null && !isNaN(p.ele)) profile.push({ d: dist, ele: p.ele, lat: p.lat, lon: p.lon });
      }
    }
    return {
      distance: dist, total, moving, maxSpeed,
      avgSpeed: total ? dist / (total / 1000) : 0,
      movingSpeed: moving ? dist / (moving / 1000) : 0,
      gain, loss, count, start, end,
      minEle: isFinite(minEle) ? minEle : null, maxEle: isFinite(maxEle) ? maxEle : null,
      profile,
    };
  }

  // ---- GPX ----
  const xmlEsc = (s) => String(s ?? '').replace(/[<>&"']/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
  const iso = (t) => new Date(t).toISOString();
  function pt(tag, p, name) {
    let s = `<${tag} lat="${p.lat.toFixed(7)}" lon="${p.lon.toFixed(7)}">`;
    if (p.ele != null && !isNaN(p.ele)) s += `<ele>${p.ele.toFixed(1)}</ele>`;
    if (p.t != null) s += `<time>${iso(p.t)}</time>`;
    if (name) s += `<name>${xmlEsc(name)}</name>`;
    if (p.desc) s += `<desc>${xmlEsc(p.desc)}</desc>`;
    return s + `</${tag}>`;
  }
  function toGpx({ name, tracks = [], waypoints = [] }) {
    const out = ['<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="AIO Tool Kit Compass" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">',
      `<metadata><name>${xmlEsc(name || 'Compass export')}</name><time>${iso(Date.now())}</time></metadata>`];
    for (const w of waypoints) out.push(pt('wpt', w, w.name));
    for (const t of tracks) {
      out.push(`<trk><name>${xmlEsc(t.name)}</name>${t.notes ? `<desc>${xmlEsc(t.notes)}</desc>` : ''}`);
      for (const seg of t.segments || []) {
        if (!seg.length) continue;
        out.push('<trkseg>' + seg.map((p) => pt('trkpt', p)).join('') + '</trkseg>');
      }
      out.push('</trk>');
    }
    out.push('</gpx>');
    return out.join('\n');
  }

  function parseGpx(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.getElementsByTagName('parsererror').length) throw new Error('Not a valid GPX file');
    const all = (el, tag) => Array.from(el.getElementsByTagNameNS('*', tag));
    const child = (el, tag) => all(el, tag).find((c) => c.parentNode === el);
    const txt = (el, tag) => { const c = child(el, tag); return c ? c.textContent.trim() : ''; };
    const readPt = (el) => {
      const p = { lat: parseFloat(el.getAttribute('lat')), lon: parseFloat(el.getAttribute('lon')) };
      if (isNaN(p.lat) || isNaN(p.lon)) return null;
      const e = parseFloat(txt(el, 'ele')); if (!isNaN(e)) p.ele = e;
      const t = Date.parse(txt(el, 'time')); if (!isNaN(t)) p.t = t;
      return p;
    };
    const root = doc.documentElement;
    if (!root || root.localName !== 'gpx') throw new Error('Not a GPX file');
    const fileName = (() => { const md = child(root, 'metadata'); return md ? txt(md, 'name') : ''; })();
    const tracks = [];
    for (const trk of all(root, 'trk')) {
      const segments = all(trk, 'trkseg').map((s) => all(s, 'trkpt').map(readPt).filter(Boolean)).filter((s) => s.length);
      if (segments.length) tracks.push({ name: txt(trk, 'name') || fileName || 'Imported track', notes: txt(trk, 'desc'), segments });
    }
    for (const rte of all(root, 'rte')) {
      const seg = all(rte, 'rtept').map(readPt).filter(Boolean);
      if (seg.length) tracks.push({ name: txt(rte, 'name') || 'Imported route', notes: txt(rte, 'desc'), segments: [seg] });
    }
    const waypoints = all(root, 'wpt').map((w) => { const p = readPt(w); if (p) { p.name = txt(w, 'name') || 'Waypoint'; p.desc = txt(w, 'desc'); } return p; }).filter(Boolean);
    return { name: fileName, tracks, waypoints };
  }

  window.Geo = { distance, bearing, cardinal16, cardinalName, norm360, format, parse, utm, plusCode, fmtDist, fmtAlt, fmtSpeed, fmtPace, fmtDuration, stats, toGpx, parseGpx };
})();
