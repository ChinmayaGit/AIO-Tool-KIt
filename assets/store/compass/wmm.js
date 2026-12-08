/* World Magnetic Model 2025 (valid 2025.0 to 2030.0).
   Coefficients: NOAA NCEI / British Geological Survey, public domain.
   Our own implementation of the spherical-harmonic synthesis described in the WMM technical report.
   window.WMM.field(latDeg, lonDeg, altMeters, date) -> { decl, incl, F, H, X, Y, Z, valid } (degrees, nT). */
(() => {
  const EPOCH = 2025.0, NMAX = 12, RE = 6371.2;
  const A = 6378.137, FL = 1 / 298.257223563, E2 = FL * (2 - FL);
  // g, h, g-dot, h-dot for n = 1..12, m = 0..n.
  const RAW = [-29351.8,0,12,0,-1410.8,4545.4,9.7,-21.5,-2556.6,0,-11.6,0,2951.1,-3133.6,-5.2,-27.7,1649.3,-815.1,-8,-12.1,1361,0,-1.3,0,-2404.1,-56.6,-4.2,4,1243.8,237.5,0.4,-0.3,453.6,-549.5,-15.6,-4.1,895,0,-1.6,0,799.5,278.6,-2.4,-1.1,55.7,-133.9,-6,4.1,-281.1,212,5.6,1.6,12.1,-375.6,-7,-4.4,-233.2,0,0.6,0,368.9,45.4,1.4,-0.5,187.2,220.2,0,2.2,-138.7,-122.9,0.6,0.4,-142,43,2.2,1.7,20.9,106.1,0.9,1.9,64.4,0,-0.2,0,63.8,-18.4,-0.4,0.3,76.9,16.8,0.9,-1.6,-115.7,48.8,1.2,-0.4,-40.9,-59.8,-0.9,0.9,14.9,10.9,0.3,0.7,-60.7,72.7,0.9,0.9,79.5,0,-0,0,-77,-48.9,-0.1,0.6,-8.8,-14.4,-0.1,0.5,59.3,-1,0.5,-0.8,15.8,23.4,-0.1,0,2.5,-7.4,-0.8,-1,-11.1,-25.1,-0.8,0.6,14.2,-2.3,0.8,-0.2,23.2,0,-0.1,0,10.8,7.1,0.2,-0.2,-17.5,-12.6,0,0.5,2,11.4,0.5,-0.4,-21.7,-9.7,-0.1,0.4,16.9,12.7,0.3,-0.5,15,0.7,0.2,-0.6,-16.8,-5.2,-0,0.3,0.9,3.9,0.2,0.2,4.6,0,-0,0,7.8,-24.8,-0.1,-0.3,3,12.2,0.1,0.3,-0.2,8.3,0.3,-0.3,-2.5,-3.3,-0.3,0.3,-13.1,-5.2,0,0.2,2.4,7.2,0.3,-0.1,8.6,-0.6,-0.1,-0.2,-8.7,0.8,0.1,0.4,-12.9,10,-0.1,0.1,-1.3,0,0.1,0,-6.4,3.3,0,0,0.2,0,0.1,-0,2,2.4,0.1,-0.2,-1,5.3,-0,0.1,-0.6,-9.1,-0.3,-0.1,-0.9,0.4,0,0.1,1.5,-4.2,-0.1,0,0.9,-3.8,-0.1,-0.1,-2.7,0.9,-0,0.2,-3.9,-9.1,-0,-0,2.9,0,0,0,-1.5,0,-0,-0,-2.5,2.9,0,0.1,2.4,-0.6,0,-0,-0.6,0.2,0,0.1,-0.1,0.5,-0.1,-0,-0.6,-0.3,0,-0,-0.1,-1.2,-0,0.1,1.1,-1.7,-0.1,-0,-1,-2.9,-0.1,0,-0.2,-1.8,-0.1,0,2.6,-2.3,-0.1,0,-2,0,0,0,-0.2,-1.3,0,-0,0.3,0.7,-0,0,1.2,1,-0,-0.1,-1.3,-1.4,-0,0.1,0.6,-0,-0,-0,0.6,0.6,0.1,-0,0.5,-0.1,-0,-0,-0.1,0.8,0,0,-0.4,0.1,0,-0,-0.2,-1,-0.1,-0,-1.3,0.1,-0,0,-0.7,0.2,-0.1,-0.1];
  const g = [], h = [], gd = [], hd = [];
  for (let n = 0; n <= NMAX; n++) { g.push(new Float64Array(n + 1)); h.push(new Float64Array(n + 1)); gd.push(new Float64Array(n + 1)); hd.push(new Float64Array(n + 1)); }
  let i = 0;
  for (let n = 1; n <= NMAX; n++) for (let m = 0; m <= n; m++) { g[n][m] = RAW[i++]; h[n][m] = RAW[i++]; gd[n][m] = RAW[i++]; hd[n][m] = RAW[i++]; }

  const rad = Math.PI / 180;
  function decimalYear(date) {
    const d = date instanceof Date ? date : new Date(date == null ? Date.now() : date);
    const y = d.getUTCFullYear();
    const start = Date.UTC(y, 0, 1), end = Date.UTC(y + 1, 0, 1);
    return y + (d.getTime() - start) / (end - start);
  }

  function field(lat, lon, altMeters, date) {
    const yr = typeof date === 'number' && date < 3000 ? date : decimalYear(date);
    const t = yr - EPOCH;
    lat = Math.max(-89.99999, Math.min(89.99999, lat));
    const hKm = (altMeters || 0) / 1000;
    const phi = lat * rad, lam = lon * rad;
    // Geodetic -> geocentric spherical.
    const sp = Math.sin(phi), cp = Math.cos(phi);
    const Rc = A / Math.sqrt(1 - E2 * sp * sp);
    const p = (Rc + hKm) * cp, z = (Rc * (1 - E2) + hKm) * sp;
    const r = Math.sqrt(p * p + z * z);
    const phic = Math.asin(z / r);
    // Colatitude theta: c = cos(theta), s = sin(theta).
    const c = Math.sin(phic), s = Math.cos(phic);

    // Schmidt semi-normalised associated Legendre functions and their theta derivatives.
    const P = [], dP = [];
    for (let n = 0; n <= NMAX; n++) { P.push(new Float64Array(n + 1)); dP.push(new Float64Array(n + 1)); }
    P[0][0] = 1;
    P[1][1] = s; dP[1][1] = c;
    for (let n = 2; n <= NMAX; n++) {
      const k = Math.sqrt((2 * n - 1) / (2 * n));
      P[n][n] = k * s * P[n - 1][n - 1];
      dP[n][n] = k * (c * P[n - 1][n - 1] + s * dP[n - 1][n - 1]);
    }
    for (let m = 0; m <= NMAX; m++) {
      for (let n = m + 1; n <= NMAX; n++) {
        const k1 = 2 * n - 1, den = Math.sqrt(n * n - m * m);
        const two = n - 2 >= m;
        const k2 = two ? Math.sqrt((n - 1) * (n - 1) - m * m) : 0;
        P[n][m] = (k1 * c * P[n - 1][m] - (two ? k2 * P[n - 2][m] : 0)) / den;
        dP[n][m] = (k1 * (c * dP[n - 1][m] - s * P[n - 1][m]) - (two ? k2 * dP[n - 2][m] : 0)) / den;
      }
    }

    let Xp = 0, Yp = 0, Zp = 0;
    const ar = RE / r;
    let arn = ar * ar; // becomes (a/r)^(n+2)
    for (let n = 1; n <= NMAX; n++) {
      arn *= ar;
      for (let m = 0; m <= n; m++) {
        const gg = g[n][m] + t * gd[n][m], hh = h[n][m] + t * hd[n][m];
        const cm = Math.cos(m * lam), sm = Math.sin(m * lam);
        const gc = gg * cm + hh * sm;
        Xp += arn * gc * dP[n][m];
        Yp += arn * m * (gg * sm - hh * cm) * P[n][m];
        Zp -= arn * (n + 1) * gc * P[n][m];
      }
    }
    Yp /= s;
    // Rotate back to the geodetic frame.
    const psi = phic - phi;
    const X = Xp * Math.cos(psi) - Zp * Math.sin(psi);
    const Z = Xp * Math.sin(psi) + Zp * Math.cos(psi);
    const Y = Yp;
    const H = Math.hypot(X, Y), F = Math.hypot(H, Z);
    return { decl: Math.atan2(Y, X) / rad, incl: Math.atan2(Z, H) / rad, F, H, X, Y, Z, valid: t >= 0 && t <= 5 };
  }

  window.WMM = { field, model: 'WMM-2025', epoch: EPOCH, decimalYear };
})();
