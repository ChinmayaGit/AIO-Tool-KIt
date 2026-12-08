/* A small slippy map on <canvas>: Web Mercator tiles, pan / wheel / pinch zoom, track lines,
   waypoint pins, the current position with accuracy circle and heading cone.
   new TrackMap(container, { onMove, onTapPoint }) */
(() => {
  const TILE = 256;
  const LAYERS = {
    osm: { url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png', max: 19, credit: '© OpenStreetMap contributors' },
    topo: { url: 'https://tile.opentopomap.org/{z}/{x}/{y}.png', max: 17, credit: '© OpenStreetMap contributors, SRTM · © OpenTopoMap (CC-BY-SA)' },
    none: { url: '', max: 20, credit: 'Offline grid' },
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  // World pixel coordinates at zoom 0 (0..256).
  const project = (lat, lon) => {
    const s = Math.sin(clamp(lat, -85.05112878, 85.05112878) * Math.PI / 180);
    return { x: (lon + 180) / 360 * TILE, y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE };
  };
  const unproject = (x, y) => {
    const n = Math.PI - 2 * Math.PI * y / TILE;
    return { lat: 180 / Math.PI * Math.atan(Math.sinh(n)), lon: x / TILE * 360 - 180 };
  };

  class TrackMap {
    constructor(el, opts = {}) {
      this.el = el;
      this.opts = opts;
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'map-canvas';
      el.appendChild(this.canvas);
      this.ctx = this.canvas.getContext('2d');
      this.center = { lat: 20, lon: 0 };
      this.zoom = 2;
      this.layer = 'osm';
      this.tiles = new Map();
      this.tracks = [];      // [{segments, color, width}]
      this.waypoints = [];   // [{lat, lon, name, active}]
      this.me = null;        // {lat, lon, acc, heading}
      this.target = null;    // {lat, lon}
      this.pointers = new Map();
      this.dark = true;
      this._bind();
      this._ro = new ResizeObserver(() => this.resize());
      this._ro.observe(el);
      this.resize();
    }

    setLayer(name) { if (LAYERS[name]) { this.layer = name; this.redraw(); } }
    credit() { return LAYERS[this.layer].credit; }
    maxZoom() { return LAYERS[this.layer].max; }

    resize() {
      const r = this.el.getBoundingClientRect();
      const dpr = window.devicePixelRatio || 1;
      this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
      this.canvas.width = Math.round(this.w * dpr); this.canvas.height = Math.round(this.h * dpr);
      this.canvas.style.width = this.w + 'px'; this.canvas.style.height = this.h + 'px';
      this.dpr = dpr;
      this.redraw();
    }

    // Screen position of a lat/lon at the current view.
    toScreen(lat, lon) {
      const s = 2 ** this.zoom, c = project(this.center.lat, this.center.lon), p = project(lat, lon);
      return { x: this.w / 2 + (p.x - c.x) * s, y: this.h / 2 + (p.y - c.y) * s };
    }
    fromScreen(x, y) {
      const s = 2 ** this.zoom, c = project(this.center.lat, this.center.lon);
      const wx = c.x + (x - this.w / 2) / s, wy = c.y + (y - this.h / 2) / s;
      return unproject(((wx % TILE) + TILE) % TILE, clamp(wy, 0, TILE));
    }

    setView(lat, lon, zoom) {
      this.center = { lat, lon };
      if (zoom != null) this.zoom = clamp(zoom, 1, this.maxZoom());
      this.redraw();
    }

    zoomAt(delta, x = this.w / 2, y = this.h / 2) {
      const before = this.fromScreen(x, y);
      this.zoom = clamp(this.zoom + delta, 1, this.maxZoom());
      const after = this.fromScreen(x, y);
      this.center = { lat: clamp(this.center.lat + before.lat - after.lat, -85, 85), lon: this.center.lon + before.lon - after.lon };
      this._moved(true);
    }

    fit(points, maxZoom = 17) {
      if (!points.length) return;
      if (points.length === 1) return this.setView(points[0].lat, points[0].lon, Math.min(16, maxZoom));
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of points) {
        const q = project(p.lat, p.lon);
        minX = Math.min(minX, q.x); maxX = Math.max(maxX, q.x); minY = Math.min(minY, q.y); maxY = Math.max(maxY, q.y);
      }
      const pad = 48;
      const zx = Math.log2((this.w - pad * 2) / Math.max(1e-9, maxX - minX));
      const zy = Math.log2((this.h - pad * 2) / Math.max(1e-9, maxY - minY));
      const z = clamp(Math.min(zx, zy, maxZoom), 1, this.maxZoom());
      const c = unproject((minX + maxX) / 2, (minY + maxY) / 2);
      this.setView(c.lat, c.lon, z);
    }

    _moved(user) {
      this.redraw();
      if (this.opts.onMove) this.opts.onMove(user);
    }

    _bind() {
      const cv = this.canvas;
      cv.style.touchAction = 'none';
      let last = null, pinch = null, downAt = null;
      const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
      cv.addEventListener('pointerdown', (e) => {
        cv.setPointerCapture(e.pointerId);
        this.pointers.set(e.pointerId, pos(e));
        if (this.pointers.size === 1) { last = pos(e); downAt = { ...last, t: Date.now() }; }
        if (this.pointers.size === 2) {
          const [a, b] = [...this.pointers.values()];
          pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: this.zoom };
          downAt = null;
        }
      });
      cv.addEventListener('pointermove', (e) => {
        if (!this.pointers.has(e.pointerId)) return;
        const p = pos(e);
        this.pointers.set(e.pointerId, p);
        if (this.pointers.size === 2 && pinch) {
          const [a, b] = [...this.pointers.values()];
          const d = Math.hypot(a.x - b.x, a.y - b.y);
          const target = pinch.z + Math.log2(d / Math.max(1, pinch.d));
          this.zoomAt(target - this.zoom, (a.x + b.x) / 2, (a.y + b.y) / 2);
        } else if (this.pointers.size === 1 && last) {
          const dx = p.x - last.x, dy = p.y - last.y;
          if (downAt && Math.hypot(p.x - downAt.x, p.y - downAt.y) > 6) downAt = null;
          const s = 2 ** this.zoom, c = project(this.center.lat, this.center.lon);
          const n = unproject(c.x - dx / s, clamp(c.y - dy / s, 0, TILE));
          this.center = n;
          last = p;
          this._moved(true);
        }
      });
      const up = (e) => {
        if (downAt && this.pointers.size === 1 && Date.now() - downAt.t < 400 && this.opts.onTapPoint) {
          const ll = this.fromScreen(downAt.x, downAt.y);
          this.opts.onTapPoint(ll, downAt);
        }
        this.pointers.delete(e.pointerId);
        if (this.pointers.size < 2) pinch = null;
        last = this.pointers.size === 1 ? [...this.pointers.values()][0] : null;
        downAt = null;
      };
      cv.addEventListener('pointerup', up);
      cv.addEventListener('pointercancel', up);
      cv.addEventListener('wheel', (e) => {
        e.preventDefault();
        const p = pos(e);
        this.zoomAt(-Math.sign(e.deltaY) * (e.ctrlKey ? 0.25 : 0.5), p.x, p.y);
      }, { passive: false });
      cv.addEventListener('dblclick', (e) => { const p = pos(e); this.zoomAt(1, p.x, p.y); });
    }

    _tile(z, x, y) {
      const L = LAYERS[this.layer];
      if (!L.url) return null;
      const key = `${this.layer}/${z}/${x}/${y}`;
      let t = this.tiles.get(key);
      if (!t) {
        const img = new Image();
        t = { img, ok: false, err: false };
        img.onload = () => { t.ok = true; this.redraw(); };
        img.onerror = () => { t.err = true; };
        img.referrerPolicy = 'strict-origin-when-cross-origin';
        img.src = L.url.replace('{z}', z).replace('{x}', x).replace('{y}', y);
        this.tiles.set(key, t);
        if (this.tiles.size > 400) {
          // Drop the oldest entries; the browser cache keeps them for a quick reload.
          const drop = [...this.tiles.keys()].slice(0, 100);
          for (const k of drop) this.tiles.delete(k);
        }
      }
      return t;
    }

    redraw() {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => { this._raf = 0; this._draw(); });
    }

    _draw() {
      const ctx = this.ctx, dpr = this.dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = this.dark ? '#1b1916' : '#e8e4dc';
      ctx.fillRect(0, 0, this.w, this.h);

      const z = clamp(Math.round(this.zoom), 0, this.maxZoom());
      const scale = 2 ** (this.zoom - z);
      const n = 2 ** z;
      const c = project(this.center.lat, this.center.lon);
      const cx = c.x * n, cy = c.y * n; // centre in tile-zoom pixels
      const size = TILE * scale;
      const x0 = Math.floor((cx - this.w / 2 / scale) / TILE), x1 = Math.floor((cx + this.w / 2 / scale) / TILE);
      const y0 = Math.max(0, Math.floor((cy - this.h / 2 / scale) / TILE)), y1 = Math.min(n - 1, Math.floor((cy + this.h / 2 / scale) / TILE));
      ctx.imageSmoothingEnabled = true;
      for (let ty = y0; ty <= y1; ty++) {
        for (let tx = x0; tx <= x1; tx++) {
          const sx = this.w / 2 + (tx * TILE - cx) * scale, sy = this.h / 2 + (ty * TILE - cy) * scale;
          const wx = ((tx % n) + n) % n;
          const t = this._tile(z, wx, ty);
          if (t && t.ok) {
            if (this.dark && this.layer !== 'none') ctx.filter = 'invert(1) hue-rotate(180deg) brightness(.95) contrast(.9)';
            ctx.drawImage(t.img, sx, sy, size + 0.5, size + 0.5);
            ctx.filter = 'none';
          } else {
            // Fall back to a parent tile while loading, then a grid.
            let drawn = false;
            if (t && z > 0) {
              const pt = this.tiles.get(`${this.layer}/${z - 1}/${wx >> 1}/${ty >> 1}`);
              if (pt && pt.ok) {
                if (this.dark) ctx.filter = 'invert(1) hue-rotate(180deg) brightness(.95) contrast(.9)';
                ctx.drawImage(pt.img, (wx & 1) * 128, (ty & 1) * 128, 128, 128, sx, sy, size + 0.5, size + 0.5);
                ctx.filter = 'none';
                drawn = true;
              }
            }
            if (!drawn) {
              ctx.strokeStyle = this.dark ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.08)';
              ctx.strokeRect(sx + 0.5, sy + 0.5, size, size);
            }
          }
        }
      }

      // Tracks
      for (const tr of this.tracks) {
        ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        for (const seg of tr.segments || []) {
          if (seg.length < 2) continue;
          ctx.beginPath();
          seg.forEach((p, i) => { const s = this.toScreen(p.lat, p.lon); i ? ctx.lineTo(s.x, s.y) : ctx.moveTo(s.x, s.y); });
          ctx.strokeStyle = 'rgba(0,0,0,.45)'; ctx.lineWidth = (tr.width || 4) + 3; ctx.stroke();
          ctx.strokeStyle = tr.color || '#ff6b2c'; ctx.lineWidth = tr.width || 4; ctx.stroke();
        }
        const first = tr.segments?.find((s) => s.length)?.[0];
        const lastSeg = [...(tr.segments || [])].reverse().find((s) => s.length);
        if (first && tr.ends !== false) this._dot(first, '#4ade80', 5);
        if (lastSeg && tr.ends !== false && !tr.live) this._dot(lastSeg[lastSeg.length - 1], '#f87171', 5);
      }

      // Line to target
      if (this.target && this.me) {
        const a = this.toScreen(this.me.lat, this.me.lon), b = this.toScreen(this.target.lat, this.target.lon);
        ctx.setLineDash([8, 8]); ctx.strokeStyle = '#fbbf24'; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.setLineDash([]);
      }

      // Waypoints
      for (const w of this.waypoints) {
        const s = this.toScreen(w.lat, w.lon);
        if (s.x < -40 || s.y < -40 || s.x > this.w + 40 || s.y > this.h + 40) continue;
        ctx.fillStyle = w.active ? '#fbbf24' : '#60a5fa';
        ctx.strokeStyle = '#111'; ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(s.x, s.y);
        ctx.bezierCurveTo(s.x - 10, s.y - 12, s.x - 9, s.y - 24, s.x, s.y - 24);
        ctx.bezierCurveTo(s.x + 9, s.y - 24, s.x + 10, s.y - 12, s.x, s.y);
        ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(s.x, s.y - 16, 3, 0, Math.PI * 2); ctx.fill();
        if (w.name && this.zoom >= 12) {
          ctx.font = '600 11px Inter, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.lineWidth = 3; ctx.strokeStyle = this.dark ? '#000' : '#fff'; ctx.strokeText(w.name, s.x, s.y + 13);
          ctx.fillStyle = this.dark ? '#fff' : '#111'; ctx.fillText(w.name, s.x, s.y + 13);
        }
      }

      // Me
      if (this.me) {
        const s = this.toScreen(this.me.lat, this.me.lon);
        if (this.me.acc) {
          const mPerPx = 156543.03392 * Math.cos(this.me.lat * Math.PI / 180) / 2 ** this.zoom;
          const r = this.me.acc / mPerPx;
          if (r > 8) {
            ctx.fillStyle = 'rgba(96,165,250,.15)'; ctx.strokeStyle = 'rgba(96,165,250,.5)'; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
          }
        }
        if (this.me.heading != null) {
          const a = (this.me.heading - 90) * Math.PI / 180;
          const g = ctx.createRadialGradient(s.x, s.y, 4, s.x, s.y, 46);
          g.addColorStop(0, 'rgba(96,165,250,.55)'); g.addColorStop(1, 'rgba(96,165,250,0)');
          ctx.fillStyle = g;
          ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.arc(s.x, s.y, 46, a - 0.45, a + 0.45); ctx.closePath(); ctx.fill();
        }
        ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(s.x, s.y, 9, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#3b82f6'; ctx.beginPath(); ctx.arc(s.x, s.y, 6.5, 0, Math.PI * 2); ctx.fill();
      }

      // Scale bar
      const lat = this.center.lat;
      const mPerPx = 156543.03392 * Math.cos(lat * Math.PI / 180) / 2 ** this.zoom;
      const imperial = this.units === 'imperial';
      const unit = imperial ? 0.3048 : 1;
      let len = 1;
      const want = 90 * mPerPx / unit;
      for (const step of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000, 200000, 500000, 1000000, 2000000]) if (step <= want) len = step;
      const px = len * unit / mPerPx;
      const label = imperial ? (len >= 5280 ? `${+(len / 5280).toFixed(1)} mi` : `${len} ft`) : (len >= 1000 ? `${len / 1000} km` : `${len} m`);
      ctx.fillStyle = this.dark ? 'rgba(0,0,0,.55)' : 'rgba(255,255,255,.75)';
      ctx.fillRect(8, this.h - 26, px + 12, 20);
      ctx.strokeStyle = this.dark ? '#fff' : '#111'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(14, this.h - 14); ctx.lineTo(14, this.h - 10); ctx.lineTo(14 + px, this.h - 10); ctx.lineTo(14 + px, this.h - 14); ctx.stroke();
      ctx.fillStyle = this.dark ? '#fff' : '#111'; ctx.font = '600 10px Inter, system-ui, sans-serif'; ctx.textAlign = 'left';
      ctx.fillText(label, 18, this.h - 14);
    }

    _dot(p, color, r) {
      const s = this.toScreen(p.lat, p.lon), ctx = this.ctx;
      ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(s.x, s.y, r + 2, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = color; ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.fill();
    }

    destroy() { this._ro.disconnect(); this.canvas.remove(); }
  }

  window.TrackMap = TrackMap;
})();
