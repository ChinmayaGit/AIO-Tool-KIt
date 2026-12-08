(() => {
  const wd = window.webdeck;
  const G = window.Geo;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const toast = (m, k) => { try { wd.ui.toast(m, k); } catch (_) { /* outside the host */ } };
  const tracksCol = wd.db.collection('tracks');
  const wptCol = wd.db.collection('waypoints');

  // ---------------------------------------------------------------- settings
  const DEFAULTS = { north: 'true', coord: 'dd', units: 'metric', theme: 'default', smooth: '0.25', minDist: '5', awake: true, layer: 'osm', tab: 'compass' };
  const S = { ...DEFAULTS };
  const saveSettings = () => wd.kv.set('settings', S).catch(() => {});
  const FMT_NAMES = { dd: 'Decimal degrees', dms: 'Degrees, minutes, seconds', ddm: 'Degrees, decimal minutes', utm: 'UTM', olc: 'Plus code' };
  const FMT_ORDER = ['dd', 'dms', 'ddm', 'utm', 'olc'];

  // ---------------------------------------------------------------- state
  const st = {
    mag: null,          // magnetic heading from the sensor, degrees
    shown: null,        // unwrapped, smoothed dial angle
    pitch: 0, roll: 0, pitchOff: 0, rollOff: 0,
    hasSensor: false, usingAbsolute: false, accuracy: null, locked: false,
    fix: null,          // latest GPS fix
    lastKnown: null,    // last fix from a previous session (for declination)
    decl: null, wmm: null, wmmAt: 0,
    liveField: null,
    target: null,       // {lat, lon, name, _id?}
    arrived: false,
    tracks: [], waypoints: [], selTrack: null, viewTrack: null,
  };
  let rec = { status: 'idle', segments: [], started: 0, pausedMs: 0, pausedAt: 0 };

  // ---------------------------------------------------------------- dial
  function buildRose() {
    const svg = $('rose');
    const ns = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs, text) => { const e = document.createElementNS(ns, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (text != null) e.textContent = text; return e; };
    svg.appendChild(el('circle', { r: 166, fill: 'var(--wd-surface)', stroke: 'var(--wd-border)', 'stroke-width': 3 }));
    svg.appendChild(el('circle', { r: 104, fill: 'none', stroke: 'var(--wd-border)', 'stroke-width': 1 }));
    for (let d = 0; d < 360; d += 2) {
      const major = d % 30 === 0, mid = d % 10 === 0;
      if (!major && !mid && d % 5 !== 0 && d % 2 !== 0) continue;
      const len = major ? 16 : mid ? 11 : d % 5 === 0 ? 7 : 4;
      const a = d * Math.PI / 180, r1 = 160, r2 = r1 - len;
      svg.appendChild(el('line', {
        x1: Math.sin(a) * r1, y1: -Math.cos(a) * r1, x2: Math.sin(a) * r2, y2: -Math.cos(a) * r2,
        stroke: d === 0 ? '#ef4444' : 'var(--wd-text)', 'stroke-opacity': major || mid ? 0.9 : 0.4, 'stroke-width': major ? 2.5 : mid ? 1.6 : 1,
      }));
    }
    const cards = { 0: 'N', 90: 'E', 180: 'S', 270: 'W', 45: 'NE', 135: 'SE', 225: 'SW', 315: 'NW' };
    for (const [d, t] of Object.entries(cards)) {
      const big = t.length === 1;
      svg.appendChild(el('text', {
        x: 0, y: big ? -120 : -122, transform: `rotate(${d})`, 'text-anchor': 'middle', 'dominant-baseline': 'middle',
        fill: t === 'N' ? '#ef4444' : big ? 'var(--wd-text)' : 'var(--wd-muted)', 'font-weight': big ? 800 : 700, 'font-size': big ? 24 : 13, 'font-family': 'Inter, system-ui, sans-serif',
      }, t));
    }
    for (let d = 30; d < 360; d += 30) {
      if (d % 90 === 0) continue;
      svg.appendChild(el('text', {
        x: 0, y: -136, transform: `rotate(${d})`, 'text-anchor': 'middle', 'dominant-baseline': 'middle',
        fill: 'var(--wd-muted)', 'font-size': 11, 'font-family': 'ui-monospace, Menlo, monospace',
      }, String(d)));
    }
    // North triangle on the rose
    svg.appendChild(el('path', { d: 'M0 -104 L7 -90 L-7 -90 Z', fill: '#ef4444' }));
    // Destination marker
    const tgt = el('g', { id: 'roseTarget', visibility: 'hidden' });
    tgt.appendChild(el('path', { d: 'M0 -168 L10 -150 L-10 -150 Z', fill: '#fbbf24', stroke: '#111', 'stroke-width': 1.5 }));
    tgt.appendChild(el('circle', { cx: 0, cy: -142, r: 3, fill: '#fbbf24' }));
    svg.appendChild(tgt);
  }

  const norm = G.norm360;
  function screenAngle() {
    const a = screen.orientation && typeof screen.orientation.angle === 'number' ? screen.orientation.angle : (typeof window.orientation === 'number' ? window.orientation : 0);
    return a || 0;
  }
  const useTrue = () => S.north === 'true' && st.decl != null;
  // Heading in the chosen reference, or null when we have nothing.
  function currentHeading() {
    if (st.mag != null) return norm(st.mag + (useTrue() ? st.decl : 0));
    const f = st.fix;
    if (f && f.course != null && f.spd != null && f.spd > 1) return S.north === 'true' || st.decl == null ? f.course : norm(f.course - st.decl);
    return null;
  }
  // True heading, if known (for navigation).
  function trueHeading() {
    if (st.mag != null) return st.decl != null ? norm(st.mag + st.decl) : st.mag;
    const f = st.fix;
    if (f && f.course != null && f.spd != null && f.spd > 1) return f.course;
    return null;
  }

  let heldHeading = null;
  function renderDial() {
    const h = st.locked ? heldHeading : currentHeading();
    if (h != null) {
      const target = -h;
      if (st.shown == null || st.locked) st.shown = target;
      else {
        let delta = norm(target - st.shown);
        if (delta > 180) delta -= 360;
        st.shown += delta * Number(S.smooth || 0.25);
      }
      $('rose').style.transform = `rotate(${st.shown.toFixed(2)}deg)`;
      const d = Math.round(norm(h)) % 360;
      $('hDeg').textContent = `${String(d).padStart(3, '0')}°`;
      $('hCard').textContent = (st.mag == null ? 'GPS · ' : '') + G.cardinal16(h);
    }
    const ref = $('hRef');
    ref.textContent = st.locked ? 'HELD' : S.north === 'true' ? (st.decl == null ? 'MAGNETIC · no fix for true' : 'TRUE NORTH') : 'MAGNETIC';
    ref.className = 'wd-chip ref' + (st.locked ? ' wd-badge-amber' : '');
    // Destination marker on the rose
    const tg = $('roseTarget');
    if (st.target && st.fix) {
      const b = G.bearing(st.fix, st.target);
      const shown = useTrue() || st.decl == null ? b : norm(b - st.decl);
      tg.setAttribute('transform', `rotate(${shown})`);
      tg.setAttribute('visibility', 'visible');
    } else tg.setAttribute('visibility', 'hidden');
  }

  // ---------------------------------------------------------------- sensors
  function onOrientation(e, absolute) {
    if (e.beta != null) st.pitch = e.beta;
    if (e.gamma != null) st.roll = e.gamma;
    let h = null;
    if (typeof e.webkitCompassHeading === 'number' && !isNaN(e.webkitCompassHeading) && e.webkitCompassHeading >= 0) {
      h = norm(e.webkitCompassHeading + screenAngle()); // iOS: magnetic heading of the device top
      if (typeof e.webkitCompassAccuracy === 'number') st.accuracy = e.webkitCompassAccuracy;
    } else if (e.alpha != null && (absolute || e.absolute === true)) {
      h = norm(360 - e.alpha + screenAngle());
    }
    if (h != null) {
      if (absolute) st.usingAbsolute = true;
      if (!absolute && st.usingAbsolute && e.webkitCompassHeading == null) return;
      st.mag = h;
      if (!st.hasSensor) { st.hasSensor = true; $('dialWrap').classList.remove('unsupported'); $('unsupported').hidden = true; }
    }
    renderLevel();
  }

  let attached = false;
  function attachOrientation() {
    if (attached) return;
    attached = true;
    window.addEventListener('deviceorientationabsolute', (e) => onOrientation(e, true));
    window.addEventListener('deviceorientation', (e) => onOrientation(e, false));
  }

  function initOrientation() {
    const hasApi = ('ondeviceorientationabsolute' in window) || ('DeviceOrientationEvent' in window);
    if (hasApi) attachOrientation();
    // iOS (and some newer browsers) only send events after a permission request from a tap.
    if (hasApi && typeof DeviceOrientationEvent.requestPermission === 'function') {
      const ask = () => {
        document.removeEventListener('click', ask);
        DeviceOrientationEvent.requestPermission().then(() => { if (st.hasSensor) $('hUnder').textContent = ''; }).catch(() => {});
      };
      document.addEventListener('click', ask);
      setTimeout(() => { if (!st.hasSensor) $('hUnder').textContent = 'Tap anywhere to turn on the compass.'; }, 1200);
    }
    setTimeout(() => {
      if (st.hasSensor) return;
      $('dialWrap').classList.add('unsupported');
      $('unsupported').hidden = false;
      if (currentHeading() == null) { $('hDeg').textContent = '---°'; $('hCard').textContent = 'NO SENSOR'; }
      $('lNote').textContent = 'No tilt sensor detected on this device.';
    }, 3000);

    // Raw magnetometer (Chrome's Generic Sensor API) for the field-strength indicator.
    try {
      if ('Magnetometer' in window) {
        const m = new window.Magnetometer({ frequency: 5 });
        m.addEventListener('reading', () => { st.liveField = Math.hypot(m.x, m.y, m.z); renderMag(); });
        m.addEventListener('error', () => { st.liveField = null; });
        m.start();
      }
    } catch (_) { /* not available */ }
  }

  // ---------------------------------------------------------------- GPS
  let watchId = null;
  function startGps() {
    $('btnRetry').hidden = true;
    if (!navigator.geolocation) { setGpsBadge('No GPS', 'red'); $('coords').textContent = 'Location is not available on this device.'; return; }
    setGpsBadge('Searching…', 'amber');
    if (watchId != null) navigator.geolocation.clearWatch(watchId);
    watchId = navigator.geolocation.watchPosition(onFix, onGpsError, { enableHighAccuracy: true, maximumAge: 1000, timeout: 30000 });
  }
  function setGpsBadge(text, color) { const b = $('gpsBadge'); b.textContent = text; b.className = 'wd-badge' + (color ? ' wd-badge-' + color : ''); }
  function onGpsError(err) {
    if (err.code === 1) {
      setGpsBadge('Blocked', 'red');
      $('coords').textContent = 'Location permission was denied.';
      $('btnRetry').hidden = false;
    } else if (!st.fix) {
      setGpsBadge('No signal', 'amber');
      $('coords').textContent = 'Still looking for a GPS signal… go outside or near a window.';
      $('btnRetry').hidden = false;
    }
  }
  let lastKnownSaved = 0;
  function onFix(pos) {
    const c = pos.coords;
    const f = {
      lat: c.latitude, lon: c.longitude, acc: c.accuracy,
      alt: c.altitude != null && !isNaN(c.altitude) ? c.altitude : null,
      spd: c.speed != null && !isNaN(c.speed) ? c.speed : null,
      course: c.heading != null && !isNaN(c.heading) ? c.heading : null,
      t: pos.timestamp || Date.now(),
    };
    st.fix = f;
    setGpsBadge(f.acc <= 15 ? 'GPS good' : f.acc <= 50 ? 'GPS fair' : 'GPS weak', f.acc <= 15 ? 'green' : f.acc <= 50 ? 'amber' : 'red');
    updateWmm(f);
    if (Date.now() - lastKnownSaved > 60000) { lastKnownSaved = Date.now(); wd.kv.set('lastFix', { lat: f.lat, lon: f.lon, alt: f.alt, t: f.t }).catch(() => {}); }
    recordPoint(f);
    renderLocation();
    renderNav();
    updateMapLive();
  }

  function updateWmm(p) {
    if (!p || !window.WMM) return;
    if (st.wmm && Date.now() - st.wmmAt < 60000 && st.wmmPos && G.distance(st.wmmPos, p) < 5000) return;
    st.wmm = window.WMM.field(p.lat, p.lon, p.alt || 0, new Date());
    st.wmmAt = Date.now(); st.wmmPos = { lat: p.lat, lon: p.lon };
    st.decl = st.wmm.decl;
    renderMag();
  }

  function renderLocation() {
    const f = st.fix;
    if (!f) return;
    $('coords').textContent = G.format(f.lat, f.lon, S.coord);
    $('coordFmt').textContent = `${FMT_NAMES[S.coord]} · click to change`;
    $('gAcc').textContent = f.acc != null ? '±' + G.fmtDist(f.acc, S.units) : '—';
    $('gAlt').textContent = G.fmtAlt(f.alt, S.units);
    $('gSpd').textContent = f.spd != null ? G.fmtSpeed(f.spd, S.units) : '—';
    $('gCourse').textContent = f.course != null && f.spd > 0.5 ? `${Math.round(f.course)}° ${G.cardinal16(f.course)}` : '—';
  }

  function renderMag() {
    const w = st.wmm;
    if (w) {
      const d = w.decl;
      $('mDecl').textContent = `${Math.abs(d).toFixed(1)}° ${d >= 0 ? 'E' : 'W'}`;
      $('mIncl').textContent = `${w.incl.toFixed(1)}°`;
      $('mExp').textContent = `${(w.F / 1000).toFixed(1)} µT`;
      $('mNote').textContent = (w.valid ? '' : 'The magnetic model is past its 2030 end date, so values may drift. ')
        + `Declination from the World Magnetic Model (${window.WMM.model}) for ${st.fix ? 'your location' : 'your last known location'}. True north = magnetic + declination.`;
    }
    const live = st.liveField;
    $('mLive').textContent = live != null ? `${live.toFixed(1)} µT` : 'n/a';
    const badge = $('magBadge'), bar = $('mBar');
    if (live != null && w) {
      const ratio = live / (w.F / 1000);
      const off = Math.abs(1 - ratio);
      bar.style.width = `${Math.min(100, ratio * 50)}%`;
      bar.style.background = off < 0.2 ? 'var(--wd-green)' : off < 0.45 ? 'var(--wd-amber)' : 'var(--wd-red)';
      badge.textContent = off < 0.2 ? 'Clean' : off < 0.45 ? 'Some interference' : 'Strong interference';
      badge.className = 'wd-badge wd-badge-' + (off < 0.2 ? 'green' : off < 0.45 ? 'amber' : 'red');
    } else if (st.accuracy != null) {
      const a = st.accuracy;
      bar.style.width = a < 0 ? '5%' : `${Math.max(5, 100 - a * 2)}%`;
      bar.style.background = a >= 0 && a <= 15 ? 'var(--wd-green)' : a >= 0 && a <= 30 ? 'var(--wd-amber)' : 'var(--wd-red)';
      badge.textContent = a < 0 ? 'Needs calibration' : `±${Math.round(a)}°`;
      badge.className = 'wd-badge wd-badge-' + (a >= 0 && a <= 15 ? 'green' : a >= 0 && a <= 30 ? 'amber' : 'red');
    } else {
      badge.textContent = w ? 'Model only' : '—';
      badge.className = 'wd-badge';
    }
  }

  // ---------------------------------------------------------------- navigation
  function renderNav() {
    const box = $('navBox');
    if (!st.target) { box.hidden = true; return; }
    box.hidden = false;
    const f = st.fix;
    if (!f) { $('nDist').textContent = 'No fix'; $('nBear').textContent = '—'; $('nTurn').textContent = '—'; $('nEta').textContent = '—'; return; }
    const dist = G.distance(f, st.target);
    const bTrue = G.bearing(f, st.target);
    const bShown = useTrue() || st.decl == null ? bTrue : norm(bTrue - st.decl);
    $('nDist').textContent = G.fmtDist(dist, S.units);
    $('nBear').textContent = `${Math.round(bShown)}° ${G.cardinal16(bShown)}${S.north === 'mag' ? ' M' : ''}`;
    const h = trueHeading();
    if (h != null) {
      let turn = norm(bTrue - h); if (turn > 180) turn -= 360;
      $('navArrow').style.transform = `rotate(${turn}deg)`;
      $('nTurn').textContent = Math.abs(turn) < 5 ? 'Straight ahead' : `${Math.round(Math.abs(turn))}° ${turn > 0 ? 'right' : 'left'}`;
    } else { $('nTurn').textContent = 'Need heading'; $('navArrow').style.transform = `rotate(${bTrue}deg)`; }
    $('nEta').textContent = f.spd && f.spd > 0.5 ? G.fmtDuration(dist / f.spd * 1000) : '—';
    if (dist < Math.max(15, (f.acc || 0) * 0.8)) {
      if (!st.arrived) { st.arrived = true; toast(`You have arrived at ${st.target.name || 'your destination'}`, 'ok'); try { navigator.vibrate && navigator.vibrate([120, 80, 120]); } catch (_) {} }
    } else if (dist > 40) st.arrived = false;
  }

  function setTarget(t) {
    st.target = t; st.arrived = false;
    const sel = $('navSel');
    if (!t) sel.value = '';
    else if (t._id) sel.value = t._id;
    else {
      let o = sel.querySelector('option[value="__typed"]');
      if (!o) { o = document.createElement('option'); o.value = '__typed'; sel.appendChild(o); }
      o.textContent = `📌 ${t.name || G.format(t.lat, t.lon, 'dd')}`;
      sel.value = '__typed';
    }
    renderNav(); updateMapStatic();
  }

  function fillNavSelect() {
    const sel = $('navSel');
    const typed = st.target && !st.target._id ? st.target : null;
    sel.innerHTML = '<option value="">No destination</option>' + st.waypoints.map((w) => `<option value="${esc(w._id)}">📍 ${esc(w.name)}</option>`).join('');
    if (typed) setTarget(typed);
    else if (st.target) {
      const w = st.waypoints.find((x) => x._id === st.target._id);
      if (w) { st.target = w; sel.value = w._id; } else setTarget(null);
    }
  }

  // ---------------------------------------------------------------- level
  function levelAngles() {
    let p = st.pitch, r = st.roll;
    const a = screenAngle();
    if (a === 90) [p, r] = [-st.roll, st.pitch];
    else if (a === 270 || a === -90) [p, r] = [st.roll, -st.pitch];
    else if (a === 180) [p, r] = [-st.pitch, -st.roll];
    return { p: p - st.pitchOff, r: r - st.rollOff };
  }
  let levelRaf = 0;
  function renderLevel() {
    if (levelRaf || $('v-level').hidden) return;
    levelRaf = requestAnimationFrame(() => {
      levelRaf = 0;
      const { p, r } = levelAngles();
      const tilt = Math.sqrt(p * p + r * r);
      const bull = $('bull');
      const R = bull.clientWidth / 2 - 26;
      let x = -r / 15 * R, y = -p / 15 * R;
      const m = Math.hypot(x, y);
      if (m > R) { x = x / m * R; y = y / m * R; }
      $('bubble2').style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
      bull.classList.toggle('level', tilt < 0.5);
      $('lPitch').textContent = `${p.toFixed(1)}°`;
      $('lRoll').textContent = `${r.toFixed(1)}°`;
      $('lTilt').textContent = `${tilt.toFixed(1)}°`;
      const bar = $('barB'), W = bar.parentElement.clientWidth / 2 - 27;
      bar.style.left = `calc(50% - 23px + ${Math.max(-W, Math.min(W, -r / 30 * W)).toFixed(1)}px)`;
      bar.style.background = Math.abs(r) < 0.5 ? '#4ade80' : '#22c55e';
    });
  }

  // ---------------------------------------------------------------- map
  let map = null, follow = true;
  function ensureMap() {
    if (map) { map.resize(); return map; }
    map = new window.TrackMap($('mapWrap'), {
      onMove: (user) => { if (user && follow) { follow = false; $('mFollow').classList.remove('on'); } $('tapBar').hidden = true; },
      onTapPoint: (ll) => { tapPoint = ll; $('tapTxt').textContent = G.format(ll.lat, ll.lon, S.coord === 'olc' || S.coord === 'utm' ? S.coord : 'dd'); $('tapBar').hidden = false; },
    });
    map.canvas.style.position = 'absolute';
    map.canvas.style.inset = '0';
    map.setLayer(S.layer);
    applyMapTheme();
    $('credit').textContent = map.credit();
    const start = st.fix || st.lastKnown;
    if (start) map.setView(start.lat, start.lon, st.fix ? 16 : 12);
    updateMapStatic(); updateMapLive();
    return map;
  }
  let tapPoint = null;
  function applyMapTheme() { if (map) { map.dark = S.theme !== 'light'; map.units = S.units; map.redraw(); } }
  function updateMapStatic() {
    if (!map) return;
    map.waypoints = st.waypoints.map((w) => ({ lat: w.lat, lon: w.lon, name: w.name, active: st.target && st.target._id === w._id }));
    if (st.target && !st.target._id) map.waypoints.push({ lat: st.target.lat, lon: st.target.lon, name: st.target.name || 'Destination', active: true });
    map.target = st.target;
    const list = [];
    if (st.viewTrack) list.push({ segments: st.viewTrack.segments, color: '#60a5fa', width: 4 });
    if (rec.status !== 'idle') list.push({ segments: rec.segments, color: '#ff6b2c', width: 4, live: true });
    map.tracks = list;
    map.redraw();
  }
  function updateMapLive() {
    if (!map) return;
    const f = st.fix;
    if (f) {
      map.me = { lat: f.lat, lon: f.lon, acc: f.acc, heading: trueHeading() };
      if (follow) map.setView(f.lat, f.lon, map.zoom < 13 ? 16 : map.zoom);
    }
    map.redraw();
  }

  // ---------------------------------------------------------------- recording
  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && S.awake && 'wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); }
      if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (_) { wakeLock = null; }
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && rec.status === 'rec') keepAwake(true); });

  let recSavedAt = 0;
  const persistRec = (force) => {
    if (!force && Date.now() - recSavedAt < 8000) return;
    recSavedAt = Date.now();
    wd.kv.set('rec', rec.status === 'idle' ? null : rec).catch(() => {});
  };
  function recordPoint(f) {
    if (rec.status !== 'rec') return;
    if (f.acc != null && f.acc > 50) return;
    const seg = rec.segments[rec.segments.length - 1];
    const last = seg[seg.length - 1];
    const p = { lat: +f.lat.toFixed(7), lon: +f.lon.toFixed(7), t: f.t };
    if (f.alt != null) p.ele = +f.alt.toFixed(1);
    if (f.spd != null) p.spd = +f.spd.toFixed(2);
    if (last) {
      const d = G.distance(last, p);
      if (d < Number(S.minDist) && f.t - last.t < 60000) return;
      if (d < 1) return;
    }
    seg.push(p);
    persistRec(false);
    renderRec();
    updateMapStatic();
  }
  function recElapsed() {
    if (rec.status === 'idle') return 0;
    const now = rec.status === 'paused' ? rec.pausedAt : Date.now();
    return now - rec.started - rec.pausedMs;
  }
  function renderRec() {
    const s = rec.status;
    $('rStart').hidden = s !== 'idle';
    $('rPause').hidden = s !== 'rec';
    $('rResume').hidden = s !== 'paused';
    $('rStop').hidden = s === 'idle';
    $('recDot').hidden = s !== 'rec';
    $('rStatus').textContent = s === 'rec' ? 'Recording' : s === 'paused' ? 'Paused' : 'Not recording';
    $('rTime').textContent = G.fmtDuration(recElapsed());
    if (s === 'idle') { for (const id of ['rDist', 'rSpd', 'rAvg', 'rGain']) $(id).textContent = '—'; return; }
    const stt = G.stats(rec.segments);
    const el = recElapsed();
    $('rDist').textContent = G.fmtDist(stt.distance, S.units);
    $('rSpd').textContent = st.fix && st.fix.spd != null && s === 'rec' ? G.fmtSpeed(st.fix.spd, S.units) : '—';
    $('rAvg').textContent = el > 0 ? G.fmtSpeed(stt.distance / (el / 1000), S.units) : '—';
    $('rGain').textContent = stt.gain ? '+' + G.fmtAlt(stt.gain, S.units) : '—';
  }
  function startRec() {
    rec = { status: 'rec', segments: [[]], started: Date.now(), pausedMs: 0, pausedAt: 0 };
    if (!st.fix) toast('Recording — waiting for a GPS fix', 'info'); else recordPoint({ ...st.fix, t: Date.now() });
    keepAwake(true); persistRec(true); renderRec(); updateMapStatic();
  }
  function pauseRec() { rec.status = 'paused'; rec.pausedAt = Date.now(); keepAwake(false); persistRec(true); renderRec(); }
  function resumeRec() {
    rec.pausedMs += Date.now() - rec.pausedAt; rec.pausedAt = 0; rec.status = 'rec';
    if (rec.segments[rec.segments.length - 1].length) rec.segments.push([]);
    if (st.fix) recordPoint({ ...st.fix, t: Date.now() });
    keepAwake(true); persistRec(true); renderRec();
  }
  async function finishRec() {
    if (rec.status === 'rec') pauseRec();
    const segments = rec.segments.filter((s) => s.length);
    const points = segments.reduce((n, s) => n + s.length, 0);
    const name = `Track ${new Date(rec.started).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
    const res = await askName({ title: 'Save track', name, notes: '', coords: false, discard: true, okText: points < 2 ? 'Save anyway' : 'Save' });
    if (!res) return; // keep paused
    if (res.action === 'save') {
      const stt = G.stats(segments);
      const doc = await tracksCol.insert({ name: res.name || name, notes: res.notes || '', created: rec.started, segments, summary: summaryOf(stt), source: 'recorded' });
      toast('Track saved', 'ok');
      rec = { status: 'idle', segments: [], started: 0, pausedMs: 0, pausedAt: 0 };
      persistRec(true); renderRec(); updateMapStatic();
      await loadData();
      selectTrack(doc._id);
      showTab('tracks');
      return;
    }
    rec = { status: 'idle', segments: [], started: 0, pausedMs: 0, pausedAt: 0 };
    keepAwake(false); persistRec(true); renderRec(); updateMapStatic();
    toast('Recording discarded');
  }
  const summaryOf = (s) => ({ distance: s.distance, total: s.total, moving: s.moving, gain: s.gain, loss: s.loss, maxSpeed: s.maxSpeed, points: s.count });

  // ---------------------------------------------------------------- tracks & places
  async function loadData() {
    try { st.tracks = (await tracksCol.find()) || []; } catch (_) { st.tracks = []; }
    try { st.waypoints = (await wptCol.find()) || []; } catch (_) { st.waypoints = []; }
    st.tracks.sort((a, b) => (b.created || 0) - (a.created || 0));
    st.waypoints.sort((a, b) => String(a.name).localeCompare(String(b.name)));
    fillNavSelect(); renderLists(); updateMapStatic();
  }

  function renderLists() {
    const tl = $('trackList');
    tl.innerHTML = st.tracks.length ? st.tracks.map((t) => {
      const s = t.summary || {};
      return `<div class="titem${st.selTrack === t._id ? ' sel' : ''}" data-id="${esc(t._id)}">
        <div class="n">${esc(t.name)}</div>
        <div class="m">${new Date(t.created || Date.now()).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })} · ${G.fmtDist(s.distance, S.units)}${s.total ? ' · ' + G.fmtDuration(s.total) : ''}${t.source === 'imported' ? ' · imported' : ''}</div>
      </div>`;
    }).join('') : '<div class="empty" style="padding:12px">No tracks yet.</div>';
    tl.querySelectorAll('.titem').forEach((el) => { el.onclick = () => selectTrack(el.dataset.id); });

    const wl = $('wptList');
    wl.innerHTML = st.waypoints.length ? st.waypoints.map((w) => `<div class="titem" data-id="${esc(w._id)}">
        <div class="wd-row" style="gap:6px"><div class="n wd-grow">📍 ${esc(w.name)}</div>
          <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="nav" title="Navigate here">🎯</button>
          <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="map" title="Show on map">🗺</button>
          <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="edit" title="Edit">✎</button>
          <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="del" title="Delete">🗑</button></div>
        <div class="m">${esc(G.format(w.lat, w.lon, S.coord))}${st.fix ? ' · ' + G.fmtDist(G.distance(st.fix, w), S.units) + ' away' : ''}${w.desc ? ' · ' + esc(w.desc) : ''}</div>
      </div>`).join('') : '<div class="empty" style="padding:12px">Save places from the Compass or Map tab.</div>';
    wl.querySelectorAll('.titem').forEach((el) => {
      const w = st.waypoints.find((x) => x._id === el.dataset.id);
      el.querySelectorAll('button').forEach((b) => {
        b.onclick = async (e) => {
          e.stopPropagation();
          const act = b.dataset.act;
          if (act === 'nav') { setTarget(w); showTab('compass'); }
          else if (act === 'map') { showTab('map'); follow = false; $('mFollow').classList.remove('on'); map.setView(w.lat, w.lon, 16); }
          else if (act === 'edit') {
            const r = await askName({ title: 'Edit place', name: w.name, coords: G.format(w.lat, w.lon, 'dd'), notes: w.desc || '' });
            if (r && r.action === 'save') {
              const ll = G.parse(r.coords);
              if (!ll) return toast('Could not read those coordinates', 'error');
              await wptCol.update(w._id, { name: r.name || w.name, lat: ll.lat, lon: ll.lon, desc: r.notes || '' });
              await loadData();
            }
          } else if (act === 'del') {
            if (!confirm(`Delete "${w.name}"?`)) return;
            await wptCol.remove(w._id);
            if (st.target && st.target._id === w._id) setTarget(null);
            await loadData();
          }
        };
      });
    });
  }

  let detailMap = null;
  function selectTrack(id) {
    st.selTrack = id;
    renderLists();
    const t = st.tracks.find((x) => x._id === id);
    const box = $('trackDetail');
    if (detailMap) { detailMap.destroy(); detailMap = null; }
    if (!t) { box.innerHTML = '<div class="empty">Record a track on the Map tab, or import a GPX file.</div>'; return; }
    const s = G.stats(t.segments);
    const u = S.units;
    box.innerHTML = `
      <div class="card-h" style="align-items:flex-start"><div><div style="font-size:18px">${esc(t.name)}</div>
        <div class="wd-small wd-muted" style="font-weight:400">${new Date(t.created || s.start || Date.now()).toLocaleString()}${t.notes ? ' · ' + esc(t.notes) : ''}</div></div></div>
      <div class="kv">
        <div><small>Distance</small><b>${G.fmtDist(s.distance, u)}</b></div>
        <div><small>Total time</small><b>${s.total ? G.fmtDuration(s.total) : '—'}</b></div>
        <div><small>Moving time</small><b>${s.moving ? G.fmtDuration(s.moving) : '—'}</b></div>
        <div><small>Avg speed</small><b>${s.total ? G.fmtSpeed(s.avgSpeed, u) : '—'}</b></div>
        <div><small>Moving speed</small><b>${s.moving ? G.fmtSpeed(s.movingSpeed, u) : '—'}</b></div>
        <div><small>Max speed</small><b>${s.maxSpeed ? G.fmtSpeed(s.maxSpeed, u) : '—'}</b></div>
        <div><small>Pace</small><b>${G.fmtPace(s.movingSpeed, u)}</b></div>
        <div><small>Climb / descent</small><b>${s.minEle != null ? `+${G.fmtAlt(s.gain, u)} / −${G.fmtAlt(s.loss, u)}` : '—'}</b></div>
        <div><small>Lowest / highest</small><b>${s.minEle != null ? `${G.fmtAlt(s.minEle, u)} / ${G.fmtAlt(s.maxEle, u)}` : '—'}</b></div>
        <div><small>Points</small><b>${s.count}</b></div>
      </div>
      <div style="margin-top:14px;font-weight:650">Elevation</div>
      ${s.profile.length > 1 ? `<svg class="chart" id="chart" viewBox="0 0 600 170" preserveAspectRatio="none"></svg><div class="chart-tip" id="chartTip">Move over the chart to read the elevation.</div>` : '<div class="wd-small wd-muted">This track has no elevation data.</div>'}
      <div class="minimap" id="miniMap"></div>
      <div class="btnrow">
        <button class="wd-btn wd-btn-sm wd-btn-primary" id="tShow">Show on map</button>
        <button class="wd-btn wd-btn-sm" id="tGpx">Export GPX</button>
        <button class="wd-btn wd-btn-sm" id="tRename">Rename</button>
        <button class="wd-btn wd-btn-sm wd-btn-danger" id="tDel">Delete</button>
      </div>`;
    const pts = t.segments.flat();
    detailMap = new window.TrackMap($('miniMap'), {});
    detailMap.canvas.style.position = 'absolute'; detailMap.canvas.style.inset = '0';
    detailMap.setLayer(S.layer); detailMap.dark = S.theme !== 'light'; detailMap.units = S.units;
    detailMap.tracks = [{ segments: t.segments, color: '#60a5fa', width: 4 }];
    requestAnimationFrame(() => { detailMap && (detailMap.resize(), detailMap.fit(pts)); });
    if (s.profile.length > 1) drawChart(s.profile);
    $('tShow').onclick = () => { st.viewTrack = t; showTab('map'); follow = false; $('mFollow').classList.remove('on'); updateMapStatic(); map.fit(pts); };
    $('tGpx').onclick = () => saveGpx(t.name, [t], []);
    $('tRename').onclick = async () => {
      const r = await askName({ title: 'Rename track', name: t.name, notes: t.notes || '', coords: false });
      if (r && r.action === 'save') { await tracksCol.update(t._id, { name: r.name || t.name, notes: r.notes || '' }); await loadData(); selectTrack(t._id); }
    };
    $('tDel').onclick = async () => {
      if (!confirm(`Delete track "${t.name}"? This cannot be undone.`)) return;
      await tracksCol.remove(t._id);
      if (st.viewTrack && st.viewTrack._id === t._id) st.viewTrack = null;
      st.selTrack = null; await loadData(); selectTrack(null);
    };
  }

  function drawChart(profile) {
    const svg = $('chart'), W = 600, H = 170, pad = { l: 44, r: 8, t: 10, b: 22 };
    const maxD = profile[profile.length - 1].d || 1;
    let lo = Math.min(...profile.map((p) => p.ele)), hi = Math.max(...profile.map((p) => p.ele));
    if (hi - lo < 10) { const m = (hi + lo) / 2; lo = m - 5; hi = m + 5; }
    const x = (d) => pad.l + d / maxD * (W - pad.l - pad.r);
    const y = (e) => pad.t + (1 - (e - lo) / (hi - lo)) * (H - pad.t - pad.b);
    // Thin to ~600 points for drawing.
    const step = Math.max(1, Math.floor(profile.length / 600));
    const pts = profile.filter((_, i) => i % step === 0 || i === profile.length - 1);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${x(p.d).toFixed(1)} ${y(p.ele).toFixed(1)}`).join(' ');
    const u = S.units;
    svg.innerHTML = `
      <defs><linearGradient id="eg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ff6b2c" stop-opacity=".45"/><stop offset="1" stop-color="#ff6b2c" stop-opacity="0"/></linearGradient></defs>
      <line x1="${pad.l}" y1="${y(hi)}" x2="${W - pad.r}" y2="${y(hi)}" stroke="currentColor" stroke-opacity=".12"/>
      <line x1="${pad.l}" y1="${y(lo)}" x2="${W - pad.r}" y2="${y(lo)}" stroke="currentColor" stroke-opacity=".12"/>
      <text x="${pad.l - 6}" y="${y(hi) + 4}" text-anchor="end" font-size="11" fill="var(--wd-muted)">${G.fmtAlt(hi, u)}</text>
      <text x="${pad.l - 6}" y="${y(lo) + 4}" text-anchor="end" font-size="11" fill="var(--wd-muted)">${G.fmtAlt(lo, u)}</text>
      <text x="${pad.l}" y="${H - 6}" font-size="11" fill="var(--wd-muted)">0</text>
      <text x="${W - pad.r}" y="${H - 6}" text-anchor="end" font-size="11" fill="var(--wd-muted)">${G.fmtDist(maxD, u)}</text>
      <path d="${line} L${x(maxD)} ${H - pad.b} L${pad.l} ${H - pad.b} Z" fill="url(#eg)"/>
      <path d="${line}" fill="none" stroke="#ff6b2c" stroke-width="2" vector-effect="non-scaling-stroke"/>
      <line id="cur" x1="0" x2="0" y1="${pad.t}" y2="${H - pad.b}" stroke="var(--wd-text)" stroke-opacity=".6" visibility="hidden" vector-effect="non-scaling-stroke"/>`;
    const cur = svg.querySelector('#cur');
    const move = (e) => {
      const r = svg.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width * W;
      const d = Math.max(0, Math.min(maxD, (px - pad.l) / (W - pad.l - pad.r) * maxD));
      let best = profile[0];
      for (const p of profile) { if (Math.abs(p.d - d) < Math.abs(best.d - d)) best = p; }
      cur.setAttribute('x1', x(best.d)); cur.setAttribute('x2', x(best.d)); cur.setAttribute('visibility', 'visible');
      $('chartTip').textContent = `${G.fmtDist(best.d, u)} · ${G.fmtAlt(best.ele, u)}`;
      if (detailMap) { detailMap.me = { lat: best.lat, lon: best.lon }; detailMap.redraw(); }
    };
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerdown', move);
    svg.addEventListener('pointerleave', () => { cur.setAttribute('visibility', 'hidden'); if (detailMap) { detailMap.me = null; detailMap.redraw(); } });
  }

  const safeName = (s) => String(s || 'track').replace(/[\\/:*?"<>|]+/g, '-').trim().slice(0, 80) || 'track';
  async function saveGpx(name, tracks, waypoints) {
    const text = G.toGpx({ name, tracks, waypoints });
    try {
      const r = await wd.files.save({ name: safeName(name) + '.gpx', text });
      toast(`Saved ${r?.name || safeName(name) + '.gpx'} to Downloads`, 'ok');
    } catch (e) { toast('Could not save: ' + e.message, 'error'); }
  }

  async function importGpx() {
    let files;
    try { files = await wd.files.pick({ multiple: true, extensions: ['gpx'] }); } catch (e) { return toast(e.message, 'error'); }
    if (!files || !files.length) return;
    let nt = 0, nw = 0, lastId = null;
    for (const f of files) {
      try {
        const text = await (await fetch(f.url)).text();
        const g = G.parseGpx(text);
        for (const t of g.tracks) {
          const s = G.stats(t.segments);
          const doc = await tracksCol.insert({ name: t.name, notes: t.notes || '', created: s.start || Date.now(), segments: t.segments, summary: summaryOf(s), source: 'imported' });
          lastId = doc._id; nt++;
        }
        for (const w of g.waypoints) { await wptCol.insert({ name: w.name, lat: w.lat, lon: w.lon, ele: w.ele ?? null, desc: w.desc || '', t: w.t || Date.now() }); nw++; }
      } catch (e) { toast(`${f.name}: ${e.message}`, 'error'); }
    }
    await loadData();
    if (lastId) selectTrack(lastId);
    if (nt || nw) toast(`Imported ${nt} track${nt === 1 ? '' : 's'} and ${nw} place${nw === 1 ? '' : 's'}`, 'ok');
  }

  async function savePlace(ll, defName) {
    const r = await askName({ title: 'Save place', name: defName, coords: G.format(ll.lat, ll.lon, 'dd'), notes: '' });
    if (!r || r.action !== 'save') return null;
    const p = G.parse(r.coords);
    if (!p) { toast('Could not read those coordinates', 'error'); return null; }
    const doc = await wptCol.insert({ name: r.name || defName, lat: p.lat, lon: p.lon, ele: ll.alt ?? ll.ele ?? null, desc: r.notes || '', t: Date.now() });
    toast('Place saved', 'ok');
    await loadData();
    return doc;
  }

  // ---------------------------------------------------------------- dialogs
  function askName({ title, name, coords, notes, discard, okText }) {
    return new Promise((resolve) => {
      const d = $('dlgName');
      $('nTitle').textContent = title;
      $('nName').value = name || '';
      $('nCoordsF').hidden = coords === false;
      $('nCoords').value = coords || '';
      $('nNotesF').hidden = notes === undefined;
      $('nNotes').value = notes || '';
      $('nDiscard').hidden = !discard;
      $('nOk').textContent = okText || 'Save';
      const done = (v) => { d.close(); resolve(v); };
      $('nCancel').onclick = () => done(null);
      $('nDiscard').onclick = () => done({ action: 'discard' });
      $('nOk').onclick = () => done({ action: 'save', name: $('nName').value.trim(), coords: $('nCoords').value.trim(), notes: $('nNotes').value.trim() });
      d.onkeydown = (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); $('nOk').click(); } };
      d.oncancel = (e) => { e.preventDefault(); done(null); };
      d.showModal();
      setTimeout(() => $(coords !== false && !name ? 'nCoords' : 'nName').focus(), 30);
    });
  }

  function openSettings() {
    $('sNorth').value = S.north; $('sCoord').value = S.coord; $('sUnits').value = S.units; $('sTheme').value = S.theme;
    $('sSmooth').value = S.smooth; $('sMinDist').value = S.minDist; $('sAwake').checked = !!S.awake;
    $('dlgSettings').showModal();
  }
  function applySettings() {
    $('layerSel').value = S.layer;
    document.body.classList.toggle('theme-amoled', S.theme === 'amoled');
    document.body.classList.toggle('theme-light', S.theme === 'light');
    document.documentElement.classList.toggle('night', S.theme === 'night');
    applyMapTheme();
    renderLocation(); renderNav(); renderRec(); renderLists();
    if (st.selTrack && !$('v-tracks').hidden) selectTrack(st.selTrack);
  }

  // ---------------------------------------------------------------- tabs
  function showTab(name) {
    S.tab = name; saveSettings();
    document.querySelectorAll('#tabs .wd-tab').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === name)));
    for (const v of ['compass', 'map', 'tracks', 'level']) $('v-' + v).hidden = v !== name;
    if (name === 'map') ensureMap();
    if (name === 'level') renderLevel();
    if (name === 'tracks') { renderLists(); if (st.selTrack && !detailMap) selectTrack(st.selTrack); }
  }

  // ---------------------------------------------------------------- wiring
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } finally { ta.remove(); }
    return Promise.resolve();
  }

  function wire() {
    document.querySelectorAll('#tabs .wd-tab').forEach((b) => { b.onclick = () => showTab(b.dataset.view); });
    $('btnSettings').onclick = openSettings;
    $('sDone').onclick = () => $('dlgSettings').close();
    const bindSel = (id, key, after) => { $(id).onchange = (e) => { S[key] = e.target.type === 'checkbox' ? e.target.checked : e.target.value; saveSettings(); applySettings(); after && after(); }; };
    bindSel('sNorth', 'north'); bindSel('sCoord', 'coord'); bindSel('sUnits', 'units'); bindSel('sTheme', 'theme');
    bindSel('sSmooth', 'smooth'); bindSel('sMinDist', 'minDist'); bindSel('sAwake', 'awake', () => keepAwake(rec.status === 'rec'));

    $('hRef').onclick = () => {
      if (st.locked) return;
      S.north = S.north === 'true' ? 'mag' : 'true'; saveSettings(); renderNav();
      toast(S.north === 'true' ? (st.decl == null ? 'True north needs a location fix' : 'Showing true north') : 'Showing magnetic north');
    };
    $('btnLock').onclick = () => {
      st.locked = !st.locked;
      heldHeading = st.locked ? currentHeading() : null;
      if (st.locked && heldHeading == null) { st.locked = false; return toast('No heading to hold yet'); }
      $('btnLock').textContent = st.locked ? 'Release' : 'Hold reading';
      $('hUnder').textContent = st.locked ? 'Reading held. Tap Release to follow the sensor again.' : '';
    };
    $('btnCal').onclick = () => {
      $('hUnder').textContent = 'Move the device slowly in a figure-8 a few times, away from metal, magnets and electronics.';
      st.shown = null;
      setTimeout(() => { if (!st.locked) $('hUnder').textContent = ''; }, 9000);
    };
    $('coords').onclick = () => { S.coord = FMT_ORDER[(FMT_ORDER.indexOf(S.coord) + 1) % FMT_ORDER.length]; saveSettings(); renderLocation(); renderLists(); };
    $('btnCopy').onclick = () => {
      if (!st.fix) return toast('No location yet');
      copyText(G.format(st.fix.lat, st.fix.lon, S.coord)).then(() => toast('Coordinates copied', 'ok'), () => toast('Could not copy', 'error'));
    };
    $('btnOpenMap').onclick = () => {
      const f = st.fix || st.lastKnown;
      if (!f) return toast('No location yet');
      const url = `https://www.openstreetmap.org/?mlat=${f.lat.toFixed(6)}&mlon=${f.lon.toFixed(6)}#map=17/${f.lat.toFixed(6)}/${f.lon.toFixed(6)}`;
      try { wd.openUrl(url); } catch (_) { window.open(url, '_blank'); }
    };
    $('btnMark').onclick = () => { if (!st.fix) return toast('Waiting for a GPS fix'); savePlace(st.fix, `Place ${st.waypoints.length + 1}`); };
    $('btnRetry').onclick = startGps;
    $('navSel').onchange = (e) => {
      const v = e.target.value;
      if (!v) return setTarget(null);
      if (v === '__typed') return;
      setTarget(st.waypoints.find((w) => w._id === v) || null);
    };
    $('btnGoto').onclick = async () => {
      const r = await askName({ title: 'Navigate to coordinates', name: 'Destination', coords: '', notes: undefined, okText: 'Navigate' });
      if (!r || r.action !== 'save') return;
      const ll = G.parse(r.coords);
      if (!ll) return toast('Could not read those coordinates', 'error');
      setTarget({ lat: ll.lat, lon: ll.lon, name: r.name || 'Destination' });
    };

    // Map
    $('layerSel').onchange = (e) => { S.layer = e.target.value; saveSettings(); if (map) { map.setLayer(S.layer); $('credit').textContent = map.credit(); } };
    $('mZoomIn').onclick = () => map && map.zoomAt(1);
    $('mZoomOut').onclick = () => map && map.zoomAt(-1);
    $('mFollow').onclick = () => {
      follow = !follow; $('mFollow').classList.toggle('on', follow);
      if (follow && st.fix) map.setView(st.fix.lat, st.fix.lon, Math.max(map.zoom, 15));
      else if (follow) toast('Waiting for a GPS fix');
    };
    $('mFit').onclick = () => {
      const pts = [...(rec.status !== 'idle' ? rec.segments.flat() : []), ...(st.viewTrack ? st.viewTrack.segments.flat() : [])];
      if (!pts.length) return toast('No track to show');
      follow = false; $('mFollow').classList.remove('on'); map.fit(pts);
    };
    $('tapClose').onclick = () => { $('tapBar').hidden = true; };
    $('tapSave').onclick = async () => { $('tapBar').hidden = true; if (tapPoint) await savePlace(tapPoint, `Place ${st.waypoints.length + 1}`); };
    $('tapNav').onclick = () => { $('tapBar').hidden = true; if (tapPoint) { setTarget({ lat: tapPoint.lat, lon: tapPoint.lon, name: 'Map point' }); toast('Navigating to the map point', 'ok'); } };
    $('rStart').onclick = startRec;
    $('rPause').onclick = pauseRec;
    $('rResume').onclick = resumeRec;
    $('rStop').onclick = finishRec;

    // Tracks
    $('btnImport').onclick = importGpx;
    $('btnExportAll').onclick = () => {
      if (!st.tracks.length && !st.waypoints.length) return toast('Nothing to export yet');
      saveGpx(`Compass export ${new Date().toISOString().slice(0, 10)}`, st.tracks, st.waypoints);
    };

    // Level
    $('lCal').onclick = () => {
      const { p, r } = levelAngles();
      st.pitchOff += p; st.rollOff += r;
      wd.kv.set('levelOffset', { p: st.pitchOff, r: st.rollOff }).catch(() => {});
      renderLevel(); toast('Level zeroed on this surface', 'ok');
    };
    $('lReset').onclick = () => { st.pitchOff = 0; st.rollOff = 0; wd.kv.set('levelOffset', null).catch(() => {}); renderLevel(); };

    window.addEventListener('resize', () => { renderLevel(); });
    setInterval(() => { if (rec.status !== 'idle') renderRec(); }, 1000);
  }

  function loop() {
    renderDial();
    requestAnimationFrame(loop);
  }

  // ---------------------------------------------------------------- start
  async function init() {
    buildRose();
    wire();
    try { Object.assign(S, (await wd.kv.get('settings', {})) || {}); } catch (_) {}
    try {
      const lf = await wd.kv.get('lastFix', null);
      if (lf && typeof lf.lat === 'number') { st.lastKnown = lf; updateWmm(lf); }
    } catch (_) {}
    try { const lo = await wd.kv.get('levelOffset', null); if (lo) { st.pitchOff = lo.p || 0; st.rollOff = lo.r || 0; } } catch (_) {}
    try {
      const saved = await wd.kv.get('rec', null);
      if (saved && saved.status && saved.status !== 'idle' && Array.isArray(saved.segments)) {
        rec = saved;
        if (rec.status === 'rec') {
          // The app was closed while recording: count the gap as a pause and start a new segment.
          const lastT = Math.max(rec.started, ...rec.segments.flat().map((p) => p.t || 0));
          rec.pausedMs += Math.max(0, Date.now() - lastT - 5000);
          if (rec.segments[rec.segments.length - 1].length) rec.segments.push([]);
          keepAwake(true);
          toast('Recording resumed', 'ok');
        }
      }
    } catch (_) {}
    applySettings();
    renderMag();
    renderRec();
    await loadData();
    showTab(S.tab || 'compass');
    initOrientation();
    startGps();
    requestAnimationFrame(loop);
  }
  init();
})();
