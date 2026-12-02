/* =========================================================================
   FranConnect Brand Checker — runs entirely in the browser; files never leave the device.
   Checks: palette compliance (CIEDE2000), logo detection (edge template matching),
   proportions, rotation, logo colors, background contrast / tone, busy background, minimum size.
   Thresholds live in CFG so they are easy to tune.
   ========================================================================= */
(function () {
  'use strict';
  const CFG = {
    analysisMax: 1400,    // longest side used for region analysis
    coarseMax: 480,       // longest side used for logo search
    matchDE: 2.5,         // ΔE00 ≤ this → on-palette
    nearDE: 6,            // ΔE00 ≤ this → close shade (review)
    minShare: 0.008,      // ignore colors below 0.8% of the image
    offFailShare: 0.03,   // off-palette color ≥ 3% → fail
    detectMin: 0.34,      // NCC needed to accept an automatic detection
    fgDE: 12,             // ΔE76 from background to count a pixel as logo
    aspectTol: 0.05,      // ±5% proportion tolerance
    rotTol: 3,            // degrees
    logoColorDE: 8,       // ΔE00 tolerance for logo colors
    contrastPass: 3, contrastReview: 2,
    busyStd: 0.11, busyEdge: 0.085,
    minWidth: { full: 60, mark: 45, word: 60 }
  };
  const $ = (s, r = document) => r.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const tick = () => new Promise((r) => setTimeout(r, 0));

  /* ---------- color math ---------- */
  const hex2rgb = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const rgb2hex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, '0')).join('').toUpperCase();
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  function lab(r, g, b) {
    const R = lin(r), G = lin(g), B = lin(b);
    let x = (0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047, y = 0.2126729 * R + 0.7151522 * G + 0.072175 * B, z = (0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883;
    const f = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
    x = f(x); y = f(y); z = f(z);
    return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
  }
  const de76 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  function de00(l1, l2) {
    const [L1, a1, b1] = l1, [L2, a2, b2] = l2, rad = Math.PI / 180;
    const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2), Cm = (C1 + C2) / 2;
    const G = 0.5 * (1 - Math.sqrt(Cm ** 7 / (Cm ** 7 + 25 ** 7)));
    const a1p = a1 * (1 + G), a2p = a2 * (1 + G);
    const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2);
    const h = (a, b) => { if (a === 0 && b === 0) return 0; const v = Math.atan2(b, a) / rad; return v < 0 ? v + 360 : v; };
    const h1p = h(a1p, b1), h2p = h(a2p, b2);
    const dL = L2 - L1, dC = C2p - C1p;
    let dh = 0; if (C1p * C2p) { dh = h2p - h1p; if (dh > 180) dh -= 360; else if (dh < -180) dh += 360; }
    const dH = 2 * Math.sqrt(C1p * C2p) * Math.sin(dh * rad / 2);
    const Lm = (L1 + L2) / 2, Cmp = (C1p + C2p) / 2;
    let hm = h1p + h2p; if (C1p * C2p) { if (Math.abs(h1p - h2p) > 180) hm += hm < 360 ? 360 : -360; hm /= 2; }
    const T = 1 - 0.17 * Math.cos((hm - 30) * rad) + 0.24 * Math.cos(2 * hm * rad) + 0.32 * Math.cos((3 * hm + 6) * rad) - 0.2 * Math.cos((4 * hm - 63) * rad);
    const Sl = 1 + 0.015 * (Lm - 50) ** 2 / Math.sqrt(20 + (Lm - 50) ** 2), Sc = 1 + 0.045 * Cmp, Sh = 1 + 0.015 * Cmp * T;
    const Rt = -2 * Math.sqrt(Cmp ** 7 / (Cmp ** 7 + 25 ** 7)) * Math.sin(60 * Math.exp(-(((hm - 275) / 25) ** 2)) * rad);
    return Math.sqrt((dL / Sl) ** 2 + (dC / Sc) ** 2 + (dH / Sh) ** 2 + Rt * (dC / Sc) * (dH / Sh));
  }
  const relLum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  const contrast = (a, b) => { const x = relLum(a), y = relLum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

  /* ---------- brand palette (from content.js) ---------- */
  function buildPalette() {
    const list = [];
    const add = (hex, name, group) => { if (!list.some((p) => p.hex === hex)) list.push({ hex, name, group, lab: lab(...hex2rgb(hex)) }); };
    add('#FFFFFF', 'White', 'neutral');
    FC.values.core.forEach((c) => add(c.hex, c.name, 'core'));
    FC.values.supporting.forEach((c) => add(c.hex, c.name, 'supporting'));
    FC.palette.core.forEach((c) => c.tints.forEach((h, i) => add(h, `${c.name} tint ${i + 1}`, 'core')));
    FC.palette.supporting.forEach((c) => c.tints.forEach((h, i) => add(h, `${c.name} tint ${i + 1}`, 'supporting')));
    FC.palette.accent.forEach((h, i) => add(h, `Accent ${i + 1}`, 'accent'));
    return list;
  }
  const LOGO_SETS = {
    primary: ['#E07300', '#CFCDC9', '#717171', '#134564'].map((h) => ({ hex: h, lab: lab(...hex2rgb(h)) })),
    white: ['#FFFFFF', '#CFCDC9'].map((h) => ({ hex: h, lab: lab(...hex2rgb(h)) }))
  };

  /* ---------- k-means in Lab ---------- */
  function kmeans(pts, n, k, seed = 7) {
    let s = seed; const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
    const C = []; C.push(Math.floor(rnd() * n));
    const cen = [[pts[C[0] * 3], pts[C[0] * 3 + 1], pts[C[0] * 3 + 2]]];
    const d = new Float32Array(n).fill(1e9);
    while (cen.length < Math.min(k, n)) {
      const c = cen[cen.length - 1]; let sum = 0;
      for (let i = 0; i < n; i++) { const v = (pts[i * 3] - c[0]) ** 2 + (pts[i * 3 + 1] - c[1]) ** 2 + (pts[i * 3 + 2] - c[2]) ** 2; if (v < d[i]) d[i] = v; sum += d[i]; }
      let r = rnd() * sum, j = 0; for (; j < n - 1; j++) { r -= d[j]; if (r <= 0) break; }
      cen.push([pts[j * 3], pts[j * 3 + 1], pts[j * 3 + 2]]);
    }
    const as = new Int32Array(n);
    for (let it = 0; it < 12; it++) {
      const acc = cen.map(() => [0, 0, 0, 0]);
      for (let i = 0; i < n; i++) {
        let b = 0, bd = 1e9;
        for (let c = 0; c < cen.length; c++) { const v = (pts[i * 3] - cen[c][0]) ** 2 + (pts[i * 3 + 1] - cen[c][1]) ** 2 + (pts[i * 3 + 2] - cen[c][2]) ** 2; if (v < bd) { bd = v; b = c; } }
        as[i] = b; const a = acc[b]; a[0] += pts[i * 3]; a[1] += pts[i * 3 + 1]; a[2] += pts[i * 3 + 2]; a[3]++;
      }
      acc.forEach((a, c) => { if (a[3]) cen[c] = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; });
    }
    return { cen, as };
  }
  /* cluster representative RGB = mean of member RGB */
  function clusterColors(rgb, labs, n, k) {
    const { cen, as } = kmeans(labs, n, k);
    const acc = cen.map(() => [0, 0, 0, 0]);
    for (let i = 0; i < n; i++) { const a = acc[as[i]]; a[0] += rgb[i * 3]; a[1] += rgb[i * 3 + 1]; a[2] += rgb[i * 3 + 2]; a[3]++; }
    let out = acc.filter((a) => a[3]).map((a) => { const c = [a[0] / a[3], a[1] / a[3], a[2] / a[3]]; return { rgb: c, hex: rgb2hex(...c), lab: lab(...c), share: a[3] / n }; });
    // merge near-identical clusters
    out.sort((a, b) => b.share - a.share);
    const merged = [];
    out.forEach((c) => { const m = merged.find((x) => de00(x.lab, c.lab) < 2); if (m) m.share += c.share; else merged.push(c); });
    return merged;
  }

  /* ---------- image helpers ---------- */
  function toCanvas(img, max) {
    const w0 = img.naturalWidth || img.width || 1200, h0 = img.naturalHeight || img.height || 800;
    const k = Math.min(1, max / Math.max(w0, h0));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w0 * k)); c.height = Math.max(1, Math.round(h0 * k));
    const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#FFFFFF'; g.fillRect(0, 0, c.width, c.height); // transparent → treated as white page
    let transparent = false;
    try { const t = document.createElement('canvas'); t.width = Math.min(64, c.width); t.height = Math.min(64, c.height); const tg = t.getContext('2d', { willReadFrequently: true }); tg.drawImage(img, 0, 0, t.width, t.height); const d = tg.getImageData(0, 0, t.width, t.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] < 128) n++; transparent = n / (d.length / 4) > 0.05; } catch (e) { transparent = false; }
    g.drawImage(img, 0, 0, c.width, c.height);
    return { transparent, c, g, data: g.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height, k };
  }
  function edgeMap(data, w, h, br = 1) { // max-channel Sobel, blurred, normalized
    const E = new Float32Array(w * h); let mx = 1e-6;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      let m = 0;
      for (let ch = 0; ch < 3; ch++) {
        const p = (yy, xx) => data[(yy * w + xx) * 4 + ch];
        const gx = -p(y - 1, x - 1) - 2 * p(y, x - 1) - p(y + 1, x - 1) + p(y - 1, x + 1) + 2 * p(y, x + 1) + p(y + 1, x + 1);
        const gy = -p(y - 1, x - 1) - 2 * p(y - 1, x) - p(y - 1, x + 1) + p(y + 1, x - 1) + 2 * p(y + 1, x) + p(y + 1, x + 1);
        const v = gx * gx + gy * gy; if (v > m) m = v;
      }
      m = Math.sqrt(m); E[y * w + x] = m; if (m > mx) mx = m;
    }
    return blur(E, w, h, br).map((v) => Math.min(1, v / (mx * 0.5)));
  }
  function blur(A, w, h, r) {
    const T = new Float32Array(w * h), O = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, c = 0; for (let d = -r; d <= r; d++) { const xx = x + d; if (xx >= 0 && xx < w) { s += A[y * w + xx]; c++; } } T[y * w + x] = s / c; }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { let s = 0, c = 0; for (let d = -r; d <= r; d++) { const yy = y + d; if (yy >= 0 && yy < h) { s += T[yy * w + x]; c++; } } O[y * w + x] = s / c; }
    return O;
  }
  function loadSVG(svg) {
    return new Promise((res, rej) => { const u = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })); const i = new Image(); i.onload = () => { res(i); setTimeout(() => URL.revokeObjectURL(u), 1000); }; i.onerror = rej; i.src = u; });
  }

  /* ---------- logo templates ---------- */
  let TPL = null;
  async function templates() {
    if (TPL) return TPL;
    const src = FC_ASSETS.logos['logo-primary'];
    const paths = src.match(/<path[^>]*\/>/g) || [];
    const word = src.replace(/<path[^>]*\/>/g, (m) => (paths.indexOf(m) < 4 ? '' : m));
    const defs = { full: src, mark: FC_ASSETS.logos.mark, word };
    TPL = {};
    for (const [key, s] of Object.entries(defs)) {
      const img = await loadSVG(s);
      const vb = s.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/); const W = 600, H = Math.round(600 * vb[2] / vb[1]);
      const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
      g.drawImage(img, 0, 0, W, H);
      const d = g.getImageData(0, 0, W, H).data;
      let x0 = W, y0 = H, x1 = 0, y1 = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      const tw = x1 - x0 + 1, th = y1 - y0 + 1, A = new Float32Array(tw * th);
      for (let y = 0; y < th; y++) for (let x = 0; x < tw; x++) A[y * tw + x] = d[((y + y0) * W + x + x0) * 4 + 3] / 255;
      // edge samples of the silhouette
      const E = new Float32Array(tw * th);
      for (let y = 1; y < th - 1; y++) for (let x = 1; x < tw - 1; x++) { const gx = A[y * tw + x + 1] - A[y * tw + x - 1], gy = A[(y + 1) * tw + x] - A[(y - 1) * tw + x]; E[y * tw + x] = Math.hypot(gx, gy); }
      const Eb = blur(E, tw, th, 3);
      let s1 = 11; const rnd = () => (s1 = (s1 * 16807) % 2147483647) / 2147483647;
      const pts = []; let guard = 0;
      while (pts.length < 200 && guard++ < 200000) { const x = Math.floor(rnd() * tw), y = Math.floor(rnd() * th); if (Eb[y * tw + x] > 0.12) pts.push([x / tw, y / th, Eb[y * tw + x]]); }
      for (let i = 0; i < 90; i++) { const x = Math.floor(rnd() * tw), y = Math.floor(rnd() * th); pts.push([x / tw, y / th, Eb[y * tw + x]]); }
      const m = pts.reduce((a, p) => a + p[2], 0) / pts.length; const sd = Math.sqrt(pts.reduce((a, p) => a + (p[2] - m) ** 2, 0) / pts.length) || 1;
      // canonical mask for IoU (width 200)
      const cw = key === 'mark' ? 100 : 200, ch = Math.max(8, Math.round(cw * th / tw)), M = new Uint8Array(cw * ch);
      for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) M[y * cw + x] = A[Math.floor(y / ch * th) * tw + Math.floor(x / cw * tw)] > 0.5 ? 1 : 0;
      for (let i = pts.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [pts[i], pts[j]] = [pts[j], pts[i]]; }
      TPL[key] = { key, aspect: tw / th, pts: pts.map((p) => [p[0], p[1], (p[2] - m) / sd]), mask: { w: cw, h: ch, M } };
    }
    return TPL;
  }

  /* ---------- automatic logo search (coarse) ---------- */
  async function detect(C, onProgress, C2) {
    const T = await templates();
    const E = edgeMap(C.data, C.w, C.h), W = C.w, H = C.h;
    const E2 = edgeMap(C2.data, C2.w, C2.h), W2 = C2.w, H2 = C2.h, K = W / W2;
    const plans = [
      { t: T.full, aspects: [0.75, 0.87, 1, 1.15, 1.32, 1.5], hmin: 5, rots: [-20, -15, -10, -5, 5, 10, 15, 20] },
      { t: T.mark, aspects: [0.8, 1, 1.25], hmin: 9 },
      { t: T.word, aspects: [0.85, 1, 1.18], hmin: 4 }
    ];
    const best = {}; let done = 0; const total = plans.length * 2;
    for (const pl of plans) {
      const P = pl.t.pts, Pc = P; const cands = [];
      const keep = (r, a) => {
        if (r.s <= 0) return;
        for (const c of cands) if (Math.abs(c.x - r.x) < c.w * 0.3 && Math.abs(c.y - r.y) < c.h * 0.5 && Math.abs(c.h - r.h) < c.h * 0.3) { if (r.s > c.s) Object.assign(c, r, { a }); return; }
        cands.push({ ...r, a }); cands.sort((x, y) => y.s - x.s); if (cands.length > 8) cands.pop();
      };
      // 1) coarse pass on the small image
      for (const a of pl.aspects) {
        const ar = pl.t.aspect * a, hmax = Math.min(H2 * 0.95, (W2 * 0.97) / ar);
        for (let h = pl.hmin; h <= hmax; h *= 1.12) {
          const w = h * ar, st = Math.max(1, Math.round(Math.min(w, h) / 8));
          keep(score(E2, W2, H2, Pc, w, h, 0, 0, W2 - w, H2 - h, st), a);
          if (a === 1 && pl.rots) for (const ro of pl.rots) keep(score(E2, W2, H2, Pc, w, h, 0, 0, W2, H2, st, ro), a);
        }
      }
      done++; onProgress && onProgress(done / total); await tick();
      // 2) refine each candidate on the larger image
      let b = { s: -1 };
      for (const c of cands) {
        const x = c.x * K, y = c.y * K, w0 = c.w * K, h0 = c.h * K, m = Math.max(3, Math.round(Math.min(w0, h0) / 4));
        for (const f of [0.92, 1, 1.08]) for (const fa of [0.95, 1, 1.05]) for (const dr of (c.rot ? [-3, 0, 3] : [0])) {
          const h = h0 * f, w = w0 * f * fa;
          const r = score(E, W, H, P, w, h, x + (w0 - w) / 2 - m, y + (h0 - h) / 2 - m, x + (w0 - w) / 2 + m, y + (h0 - h) / 2 + m, 1, (c.rot || 0) + dr);
          if (r.s > b.s) b = { ...r, a: c.a * fa };
        }
      }
      best[pl.t.key] = b;
      done++; onProgress && onProgress(done / total); await tick();
    }
    return best;
  }

  function score(E, W, H, P, w, h, xa, ya, xb, yb, st, rot = 0) {
    const n = P.length, n0 = Math.min(n, 72), off = new Int32Array(n), tv = new Float32Array(n), c = Math.cos(rot * Math.PI / 180), sn = Math.sin(rot * Math.PI / 180);
    let mnx = 0, mny = 0, mxx = w, mxy = h;
    const ox = new Int32Array(n), oy = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      const px = P[i][0] * w - w / 2, py = P[i][1] * h - h / 2;
      ox[i] = Math.round(w / 2 + px * c - py * sn); oy[i] = Math.round(h / 2 + px * sn + py * c);
      if (ox[i] < mnx) mnx = ox[i]; if (oy[i] < mny) mny = oy[i]; if (ox[i] > mxx) mxx = ox[i]; if (oy[i] > mxy) mxy = oy[i];
    }
    for (let i = 0; i < n; i++) { off[i] = oy[i] * W + ox[i]; tv[i] = P[i][2]; }
    xa = Math.max(-mnx, Math.round(xa)); ya = Math.max(-mny, Math.round(ya)); xb = Math.min(W - mxx - 1, xb); yb = Math.min(H - mxy - 1, yb);
    let b = { s: -1 };
    for (let y = ya; y <= yb; y += st) for (let x = xa; x <= xb; x += st) {
      const base = y * W + x; let se = 0, see = 0, ste = 0;
      for (let i = 0; i < n0; i++) { const e = E[base + off[i]]; se += e; see += e * e; ste += e * tv[i]; }
      if (b.s > 0) { const m0 = se / n0, v0 = see / n0 - m0 * m0; if (v0 < 1e-4 || ste / n0 / Math.sqrt(v0) < b.s - 0.22) continue; }
      for (let i = n0; i < n; i++) { const e = E[base + off[i]]; se += e; see += e * e; ste += e * tv[i]; }
      const me = se / n, vd = see / n - me * me; if (vd < 1e-4) continue;
      const s = ste / n / Math.sqrt(vd);
      if (s > b.s) b = { s, x, y, w, h, rot };
    }
    return b;
  }

  /* ---------- region analysis (fine) ---------- */
  const WHITE_LAB = lab(255, 255, 255), LGRAY_LAB = lab(207, 205, 201);
  function analyzeRegion(A, box, opts = {}) {
    const { data, w: W, h: H } = A;
    const px = (x, y) => { const i = (y * W + x) * 4; return [data[i], data[i + 1], data[i + 2]]; };
    const LH = box.hh || box.h, pad = Math.round(Math.max(4, LH * 0.3));
    const bx0 = Math.max(0, Math.floor(box.x - pad)), by0 = Math.max(0, Math.floor(box.y - pad)), bx1 = Math.min(W - 1, Math.ceil(box.x + box.w + pad)), by1 = Math.min(H - 1, Math.ceil(box.y + box.h + pad));
    // local background = median of the ring around the candidate
    const ring = [];
    for (let x = bx0; x <= bx1; x++) ring.push(px(x, by0), px(x, by1));
    for (let y = by0; y <= by1; y++) ring.push(px(bx0, y), px(bx1, y));
    const med = (i) => { const v = ring.map((p) => p[i]).sort((a, b) => a - b); return v[v.length >> 1]; };
    const bg = [med(0), med(1), med(2)], bgLab = lab(...bg);
    // wider window so a rotated logo or the companion mark/wordmark is included
    const padX = Math.round(Math.max(box.h * 1.4, box.w * 0.35)), padY = Math.round(Math.max(box.h * 1.1, box.w * 0.3));
    const X0 = Math.max(0, Math.floor(box.x - padX)), Y0 = Math.max(0, Math.floor(box.y - padY)), X1 = Math.min(W - 1, Math.ceil(box.x + box.w + padX)), Y1 = Math.min(H - 1, Math.ceil(box.y + box.h + padY));
    const bw = X1 - X0 + 1, bh = Y1 - Y0 + 1, F = new Uint8Array(bw * bh), D = new Float32Array(bw * bh);
    let inMax = 0;
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const d = de76(lab(...px(X0 + x, Y0 + y)), bgLab); D[y * bw + x] = d;
      const gx = X0 + x, gy = Y0 + y; if (gx >= box.x && gx <= box.x + box.w && gy >= box.y && gy <= box.y + box.h && d > inMax) inMax = d;
    }
    const thr = inMax < 24 ? Math.max(3, inMax * 0.3) : CFG.fgDE;
    if (opts.faint) { for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) { const l = lab(...px(X0 + x, Y0 + y)); F[y * bw + x] = (de76(l, WHITE_LAB) < 2.2 && de76(bgLab, WHITE_LAB) > 1.6) || de76(l, LGRAY_LAB) < 7 ? 1 : 0; } }
    else for (let i = 0; i < F.length; i++) F[i] = D[i] > thr ? 1 : 0;
    // dilate, then keep the connected component(s) that touch the candidate box
    const r = Math.max(1, Math.round(LH * 0.16));
    const Dl = new Uint8Array(bw * bh), Tm = new Uint8Array(bw * bh);
    for (let y = 0; y < bh; y++) { let run = -1e9; for (let x = 0; x < bw; x++) { if (F[y * bw + x]) run = x; Tm[y * bw + x] = x - run <= r ? 1 : 0; } run = 1e9; for (let x = bw - 1; x >= 0; x--) { if (F[y * bw + x]) run = x; if (run - x <= r) Tm[y * bw + x] = 1; } }
    for (let x = 0; x < bw; x++) { let run = -1e9; for (let y = 0; y < bh; y++) { if (Tm[y * bw + x]) run = y; Dl[y * bw + x] = y - run <= r ? 1 : 0; } run = 1e9; for (let y = bh - 1; y >= 0; y--) { if (Tm[y * bw + x]) run = y; if (run - y <= r) Dl[y * bw + x] = 1; } }
    const comp = new Uint8Array(bw * bh), q = [];
    const sx0 = Math.max(0, Math.round(box.x - X0)), sy0 = Math.max(0, Math.round(box.y - Y0)), sx1 = Math.min(bw - 1, Math.round(box.x + box.w - X0)), sy1 = Math.min(bh - 1, Math.round(box.y + box.h - Y0));
    for (let y = sy0; y <= sy1; y++) for (let x = sx0; x <= sx1; x++) { const i = y * bw + x; if (F[i] && !comp[i]) { comp[i] = 1; q.push(i); } }
    let touches = false;
    while (q.length) { const i = q.pop(), x = i % bw, y = (i / bw) | 0; if (x === 0 || y === 0 || x === bw - 1 || y === bh - 1) touches = true; for (const j of [i - 1, i + 1, i - bw, i + bw]) if (j >= 0 && j < bw * bh && Dl[j] && !comp[j] && Math.abs((j % bw) - x) <= 1) { comp[j] = 1; q.push(j); } }
    if (touches) { // leaked into the surroundings (busy area or touching shapes): fall back to the candidate box
      comp.fill(0); for (let y = Math.max(0, sy0 - pad); y <= Math.min(bh - 1, sy1 + pad); y++) for (let x = Math.max(0, sx0 - pad); x <= Math.min(bw - 1, sx1 + pad); x++) comp[y * bw + x] = 1;
    }
    for (let i = 0; i < F.length; i++) F[i] = F[i] & comp[i];
    let fx0 = 1e9, fy0 = 1e9, fx1 = -1, fy1 = -1, fgCount = 0;
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) if (F[y * bw + x]) { fgCount++; if (x < fx0) fx0 = x; if (x > fx1) fx1 = x; if (y < fy0) fy0 = y; if (y > fy1) fy1 = y; }
    const res = { bg, bgHex: rgb2hex(...bg), outer: { x: X0, y: Y0, w: bw, h: bh }, leaked: touches, lowContrast: inMax < 24 };
    if (fgCount < 30 || fx1 - fx0 < 6 || fy1 - fy0 < 4) { res.empty = true; return res; }
    const lb = { x: fx0, y: fy0, w: fx1 - fx0 + 1, h: fy1 - fy0 + 1 };
    res.logoBox = { x: X0 + lb.x, y: Y0 + lb.y, w: lb.w, h: lb.h };
    // shape comparison
    const pts = []; for (let y = lb.y; y < lb.y + lb.h; y++) for (let x = lb.x; x < lb.x + lb.w; x++) if (F[y * bw + x]) pts.push([x, y]);
    const iou = (P, tpl) => {
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; P.forEach(([x, y]) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; });
      const { w: cw, h: ch, M } = tpl.mask, G = new Uint8Array(cw * ch), sx = (x1 - x0 + 1) / cw, sy = (y1 - y0 + 1) / ch;
      P.forEach(([x, y]) => { const gx = Math.min(cw - 1, Math.floor((x - x0) / sx)), gy = Math.min(ch - 1, Math.floor((y - y0) / sy)); G[gy * cw + gx] = 1; });
      // close tiny holes caused by downsampling when the region is smaller than the canonical mask
      let inter = 0, uni = 0; for (let i = 0; i < M.length; i++) { const g = G[i] || (sx < 1 && (G[i - 1] || G[i + 1])) ? 1 : 0; inter += g & M[i]; uni += g | M[i]; }
      return { v: uni ? inter / uni : 0, aspect: (x1 - x0 + 1) / (y1 - y0 + 1) };
    };
    const T = TPL, cand = ['full', 'mark', 'word'].map((k) => ({ k, ...iou(pts, T[k]) })).sort((a, b) => b.v - a.v);
    let best = cand[0], rot = 0;
    if (best.v < 0.62) { // try rotations
      const cx = lb.x + lb.w / 2, cy = lb.y + lb.h / 2; let top = best;
      for (let a = -40; a <= 40; a += 2) {
        if (!a) continue; const r = a * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
        const R = pts.map(([x, y]) => [(x - cx) * c - (y - cy) * s, (x - cx) * s + (y - cy) * c]);
        ['full', 'mark', 'word'].forEach((k) => { const q = iou(R, T[k]); if (q.v > top.v) top = { k, ...q, ang: a }; });
      }
      if (top.ang && top.v > best.v + 0.1 && top.v > 0.5) { best = top; rot = -top.ang; }
    }
    res.version = best.k; res.shape = best.v; res.rotation = rot;
    res.aspectRatio = best.aspect / T[best.k].aspect;
    // logo colors
    const core = [], coreRgb = [];
    const inner = (x, y) => F[y * bw + x] && F[y * bw + x - 1] && F[y * bw + x + 1] && F[(y - 1) * bw + x] && F[(y + 1) * bw + x] && F[y * bw + x - 2] && F[y * bw + x + 2] && F[(y - 2) * bw + x] && F[(y + 2) * bw + x];
    for (let i = 0; i < pts.length; i += Math.max(1, Math.floor(pts.length / 6000))) { const [x, y] = pts[i]; if (x > 1 && y > 1 && x < bw - 2 && y < bh - 2 && inner(x, y)) { const p = px(X0 + x, Y0 + y); coreRgb.push(...p); core.push(...lab(...p)); } }
    if (core.length >= 30) {
      const cl = clusterColors(coreRgb, core, core.length / 3, 5).filter((c) => c.share > 0.05);
      const score = (set) => cl.reduce((a, c) => a + c.share * Math.min(...set.map((e) => de00(c.lab, e.lab))), 0);
      const darkPart = cl.some((c) => ['#E07300', '#717171', '#134564'].some((h) => de00(c.lab, lab(...hex2rgb(h))) < 10));
      const tone = !darkPart || score(LOGO_SETS.white) < score(LOGO_SETS.primary) ? 'white' : 'primary';
      const set = LOGO_SETS[tone];
      res.tone = tone;
      res.logoColors = cl.map((c) => { const near = set.map((e) => ({ e, d: de00(c.lab, e.lab) })).sort((a, b) => a.d - b.d)[0]; return { hex: c.hex, share: c.share, expected: near.e.hex, de: near.d, ok: near.d <= CFG.logoColorDE }; });
      // contrast: wordmark ink vs background
      const inks = tone === 'white' ? ['#FFFFFF'] : ['#134564', '#717171'];
      const measured = inks.map((h) => { const m = res.logoColors.filter((c) => c.expected === h).sort((a, b) => b.share - a.share)[0]; return m ? m.hex : null; }).filter(Boolean);
      const use = measured.length ? measured : res.logoColors.slice(0, 1).map((c) => c.hex);
      res.contrast = Math.min(...use.map((h) => contrast(hex2rgb(h), bg)));
      res.inkHex = use[0];
    }
    res.bgLum = relLum(bg);
    // busy background: ring around the logo, outside the logo box
    const L = res.logoBox, trueH = Math.min(L.h, L.w / T[res.version].aspect * (res.version === 'word' ? 2.3 : 1)), m2 = Math.max(3, Math.round(trueH * 0.6));
    res.trueH = trueH;
    // clear space: anything that differs from the background within X (= symbol height) around the logo
    { const X = Math.round(trueH), cx0 = Math.max(0, L.x - X), cy0 = Math.max(0, L.y - X), cx1 = Math.min(W - 1, L.x + L.w + X), cy1 = Math.min(H - 1, L.y + L.h + X);
      let tot = 0, hit = 0;
      for (let y = cy0; y <= cy1; y += 2) for (let x = cx0; x <= cx1; x += 2) { if (x >= L.x - 3 && x <= L.x + L.w + 3 && y >= L.y - 3 && y <= L.y + L.h + 3) continue; tot++; if (de76(lab(...px(x, y)), bgLab) > CFG.fgDE) hit++; }
      res.clearHit = tot ? hit / tot : 0; res.clearEdge = { x0: cx0 > 0, y0: cy0 > 0, x1: cx1 < W - 1, y1: cy1 < H - 1 }; res.clearBox = { x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 }; }
    const RX0 = Math.max(0, L.x - m2), RY0 = Math.max(0, L.y - m2), RX1 = Math.min(W - 2, L.x + L.w + m2), RY1 = Math.min(H - 2, L.y + L.h + m2);
    let n = 0, s = 0, ss = 0, eg = 0;
    for (let y = RY0 + 1; y < RY1; y += 2) for (let x = RX0 + 1; x < RX1; x += 2) {
      if (x >= L.x - 2 && x <= L.x + L.w + 2 && y >= L.y - 2 && y <= L.y + L.h + 2) continue;
      const l = relLum(px(x, y)); s += l; ss += l * l; n++;
      const l2 = relLum(px(x + 1, y)), l3 = relLum(px(x, y + 1)); eg += Math.abs(l2 - l) + Math.abs(l3 - l);
    }
    res.busyStd = n ? Math.sqrt(Math.max(0, ss / n - (s / n) ** 2)) : 0; res.busyEdge = n ? eg / n : 0;
    return res;
  }

  /* tones between two stops of an official gradient, or between tints of one color family, are brand tones */
  let BLENDS = null;
  function onBrandBlend(l) {
    if (!BLENDS) {
      BLENDS = [];
      const pair = (a, b) => BLENDS.push([lab(...hex2rgb(a)), lab(...hex2rgb(b))]);
      FC.palette.gradients.forEach((g) => g.items.forEach((css) => { const st = css.match(/#[0-9A-F]{6}/gi) || []; for (let i = 1; i < st.length; i++) pair(st[i - 1], st[i]); }));
      FC.palette.core.concat(FC.palette.supporting).forEach((f) => { for (let i = 1; i < f.tints.length; i++) pair(f.tints[i - 1], f.tints[i]); });
      const main = [...new Set([...FC.values.core.map((c) => c.hex), ...FC.values.supporting.map((c) => c.hex), ...FC.palette.accent, '#FFFFFF', '#F9F9F9', '#E6EBEF', '#C1DBEA', '#CFCDC9', '#E7E6E4'])];
      for (let i = 0; i < main.length; i++) for (let j = i + 1; j < main.length; j++) pair(main[i], main[j]); // edge blends between two brand colors
    }
    return BLENDS.some(([a, b]) => { const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], al = [l[0] - a[0], l[1] - a[1], l[2] - a[2]], L2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1; const t = Math.max(0, Math.min(1, (al[0] * ab[0] + al[1] * ab[1] + al[2] * ab[2]) / L2)); return Math.hypot(l[0] - a[0] - t * ab[0], l[1] - a[1] - t * ab[1], l[2] - a[2] - t * ab[2]) < 4; });
  }

  /* ---------- whole-image color audit ---------- */
  function colorAudit(A, PAL, mask) {
    const { data, w, h } = A, step = Math.max(1, Math.floor(Math.sqrt((w * h) / 45000)));
    const rgb = [], labs = [], bins = new Set();
    const inMask = (x, y) => mask && mask.some((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
    for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
      if (inMask(x, y)) continue;
      const i = (y * w + x) * 4; const r = data[i], g = data[i + 1], b = data[i + 2];
      rgb.push(r, g, b); labs.push(...lab(r, g, b)); bins.add((r >> 3) << 10 | (g >> 3) << 5 | (b >> 3));
    }
    const n = rgb.length / 3;
    const photo = bins.size > 900;
    const cl = clusterColors(rgb, labs, n, 12).filter((c) => c.share >= CFG.minShare);
    const rows = cl.map((c) => {
      const near = PAL.map((p) => ({ p, d: de00(c.lab, p.lab) })).sort((a, b) => a.d - b.d)[0];
      let status = near.d <= CFG.matchDE ? 'ok' : near.d <= CFG.nearDE ? 'near' : 'off';
      if (status !== 'ok' && onBrandBlend(c.lab)) status = 'ok';
      return { hex: c.hex, share: c.share, near: near.p, de: near.d, status };
    });
    const brand = rows.filter((r) => r.status === 'ok' && r.near.group !== 'neutral');
    const tot = brand.reduce((a, r) => a + r.share, 0) || 1;
    const mix = { core: 0, supporting: 0, accent: 0 }; brand.forEach((r) => { mix[r.near.group] += r.share / tot; });
    return { rows, photo, mix, distinct: bins.size };
  }

  /* ---------- verdicts ---------- */
  const G = { variations: '#/logo/variations', clear: '#/logo/clear-space', bg: '#/logo/backgrounds', bad: '#/logo/incorrect-usage', pal: '#/color/palette', app: '#/color/application', combo: '#/color/combinations' };
  const NAMES = { full: 'Full logo', mark: 'Brand mark', word: 'Wordmark only' };
  function verdicts(R, audit, naturalK, detected) {
    const out = [];
    const add = (status, title, text, link, linkText) => out.push({ status, title, text, link, linkText });
    if (!R || R.empty) {
      add('review', 'Logo', detected === false ? 'No FranConnect logo was found automatically. If the design has one, use “Select logo manually” and drag a box around it.' : 'Nothing was found in the selected area. Try drawing the box closer around the logo.', G.variations, '1.1 Logo variations');
    } else {
      const ver = R.version, tone = R.tone === 'white' ? 'white' : 'full-color';
      const busyBg = R.busyStd > CFG.busyStd || R.busyEdge > CFG.busyEdge;
      const blends = R.lowContrast && ((R.tone === 'white' && R.bgLum > 0.4) || (R.tone !== 'white' && R.bgLum < 0.18));
      if (R.leaked && busyBg) {
        add('review', 'Logo version', 'A logo-like shape was found, but the busy background around it makes it impossible to isolate, so shape and color checks were skipped.', G.variations, '1.1 Logo variations');
        add('fail', 'Busy background', 'The logo sits on a busy, high-detail background. Place it on a calm, high-contrast area — or use a solid background.', G.bad, '1.5 Incorrect usage');
        return finishColors(out, add, audit);
      }
      if (blends) {
        add('review', 'Logo version', 'A logo appears to be here, but it blends into the background, so its shape can’t be fully verified.', G.variations, '1.1 Logo variations');
        add('fail', 'Background & contrast', R.tone === 'white' ? `White logo on a light background (${R.bgHex}). Use the full-color logo on white or light backgrounds.` : `Full-color logo on a dark background (${R.bgHex}). Use the white logo on dark backgrounds.`, G.bg, '1.4 Background usage');
        return finishColors(out, add, audit);
      }
      if (ver === 'word') add('fail', 'Logo version', 'The wordmark appears without the brand mark. Always use the text together with the icon.', G.bad, '1.5 Incorrect usage');
      else if (R.shape < 0.45) add('fail', 'Logo version', 'The shape in this area does not match an approved FranConnect logo. It may be altered, cropped or not the official artwork.', G.variations, '1.1 Logo variations');
      else add('pass', 'Logo version', `${NAMES[ver]} detected (${tone} version), shape match ${Math.round(R.shape * 100)}%.`, G.variations, '1.1 Logo variations');
      if (ver !== 'word' && R.shape >= 0.45) {
        const dev = R.aspectRatio - 1;
        if (Math.abs(R.rotation) > CFG.rotTol) add('fail', 'Rotation', `The logo appears rotated by about ${Math.abs(R.rotation)}°. Keep it level.`, G.bad, '1.5 Incorrect usage');
        else add('pass', 'Rotation', 'The logo is level.', G.bad, '1.5 Incorrect usage');
        if (Math.abs(dev) > CFG.aspectTol) add('fail', 'Proportions', `The logo is ${dev > 0 ? 'stretched horizontally' : 'squashed horizontally'} by about ${Math.round(Math.abs(dev) * 100)}%. Scale it proportionally.`, G.bad, '1.5 Incorrect usage');
        else add('pass', 'Proportions', `Proportions are within ${Math.round(CFG.aspectTol * 100)}% of the original (${dev >= 0 ? '+' : ''}${(dev * 100).toFixed(1)}%).`, G.bad, '1.5 Incorrect usage');
      }
      if (R.logoColors) {
        const bad = R.logoColors.filter((c) => !c.ok);
        if (bad.length) add('fail', 'Logo colors', `Colors in the logo don’t match the ${tone} version: ${bad.map((c) => `${c.hex} (expected ${c.expected}, ΔE ${c.de.toFixed(1)})`).join(', ')}.`, G.bad, '1.5 Incorrect usage');
        else add('pass', 'Logo colors', `All logo colors match the official ${tone} version.`, G.variations, '1.1 Logo variations');
        const light = R.bgLum > 0.4, dark = R.bgLum < 0.18;
        const ratio = R.contrast;
        if (R.tone === 'white' && light) add('fail', 'Background & contrast', `White logo on a light background (${R.bgHex}). Use the full-color logo on white or light backgrounds. Contrast ${ratio.toFixed(1)}:1.`, G.bg, '1.4 Background usage');
        else if (R.tone !== 'white' && dark) add('fail', 'Background & contrast', `Full-color logo on a dark background (${R.bgHex}). Use the white logo on dark backgrounds. Contrast ${ratio.toFixed(1)}:1.`, G.bg, '1.4 Background usage');
        else if (ratio < CFG.contrastReview) add('fail', 'Background & contrast', `Contrast between the logo and its background (${R.bgHex}) is only ${ratio.toFixed(1)}:1.`, G.bg, '1.4 Background usage');
        else if (ratio < CFG.contrastPass) add('review', 'Background & contrast', `Contrast is ${ratio.toFixed(1)}:1 against ${R.bgHex}. Aim for at least ${CFG.contrastPass}:1 for clear visibility.`, G.bg, '1.4 Background usage');
        else add('pass', 'Background & contrast', `Contrast ${ratio.toFixed(1)}:1 against ${R.bgHex} — correct version for this background.`, G.bg, '1.4 Background usage');
      }
      const busy = R.busyStd > CFG.busyStd || R.busyEdge > CFG.busyEdge;
      if (busy) add(R.busyStd > CFG.busyStd * 1.6 ? 'fail' : 'review', 'Busy background', 'The area around the logo is visually busy. Place the logo on a calm, high-contrast area.', G.bad, '1.5 Incorrect usage');
      else add('pass', 'Busy background', 'The area around the logo is calm.', G.bg, '1.4 Background usage');
      if (!busy && R.clearHit !== undefined) {
        if (R.clearHit > 0.02) add('review', 'Clear space', `Other elements sit within the logo’s clear space (X = the height of the symbol, about ${Math.round(R.trueH / naturalK)}px here). Keep that space free on all sides.`, G.clear, '1.2 Clear space & minimum size');
        else add('pass', 'Clear space', 'Nothing intrudes on the clear space around the logo.', G.clear, '1.2 Clear space & minimum size');
      }
      if (ver !== 'word' && R.shape >= 0.45) {
        const pxW = Math.round(R.logoBox.w / naturalK), min = CFG.minWidth[ver];
        if (pxW < min) add('review', 'Minimum size', `The logo is about ${pxW}px wide at this file’s size; the minimum is ${min}px.`, G.clear, '1.2 Clear space & minimum size');
        else add('pass', 'Minimum size', `About ${pxW}px wide — above the ${min}px minimum.`, G.clear, '1.2 Clear space & minimum size');
      }
    }
    return finishColors(out, add, audit);
  }
  function finishColors(out, add, audit) {
    const off = audit.rows.filter((r) => r.status === 'off'), near = audit.rows.filter((r) => r.status === 'near');
    const offShare = off.reduce((a, r) => a + r.share, 0);
    if (audit.photo) add('review', 'Brand colors', `Photographic content detected, so many colors come from the photo. ${off.length} off-palette color group(s) found — check that graphic elements (shapes, type, buttons) use palette colors.`, G.pal, '2.1 Color palette');
    else if (off.some((r) => r.share >= CFG.offFailShare)) add('fail', 'Brand colors', `${off.slice(0, 4).map((r) => `${r.hex} (${Math.round(r.share * 100)}%)`).join(', ')} ${off.length > 1 ? `aren’t palette colors — ${Math.round(offShare * 100)}% of the design together.` : 'isn’t a palette color.'}`, G.pal, '2.1 Color palette');
    else if (off.length || near.length) add('review', 'Brand colors', [near.length ? `${near.map((r) => `${r.hex} is close to ${r.near.hex} ${r.near.name}`).slice(0, 3).join('; ')}` : '', off.length ? `small areas use ${off.map((r) => `${r.hex} (${(r.share * 100).toFixed(1)}%)`).slice(0, 3).join(', ')}` : ''].filter(Boolean).join('; ').replace(/^./, (c) => c.toUpperCase()) + '. See the color table below.', G.pal, '2.1 Color palette');
    else add('pass', 'Brand colors', 'All main colors match the official palette.', G.pal, '2.1 Color palette');
    return out;
  }

  /* ---------- samples (generated from the official vector logo) ---------- */
  const SAMPLES = [
    { id: 'correct', label: 'Correct usage' },
    { id: 'stretch', label: 'Stretched logo' },
    { id: 'recolor', label: 'Recolored logo' },
    { id: 'rotate', label: 'Rotated logo' },
    { id: 'text', label: 'Text without icon' },
    { id: 'white-light', label: 'White logo on light' },
    { id: 'busy', label: 'Busy background' },
    { id: 'offpalette', label: 'Off-palette colors' }
  ];
  async function makeSample(id) {
    const W = 1200, H = 630, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
    const prim = FC_ASSETS.logos['logo-primary'], white = FC_ASSETS.logos['logo-white'];
    let bg = '#FFFFFF', logoSvg = prim, lw = 360, lx = 80, ly = 70, rot = 0, sx = 1, headline = '#021A38', btn = '#FF7F0B', band = '#021A38';
    if (id === 'stretch') sx = 1.35;
    if (id === 'recolor') logoSvg = prim.replace(/#134564/g, '#0093EE').replace(/#E07300/g, '#E07300').replace(/#717171/g, '#0093EE');
    if (id === 'rotate') rot = -12;
    if (id === 'text') { const ps = prim.match(/<path[^>]*\/>/g); logoSvg = prim.replace(/<path[^>]*\/>/g, (m) => (ps.indexOf(m) < 4 ? '' : m)); }
    if (id === 'white-light') { bg = '#F9F9F9'; logoSvg = white; }
    if (id === 'offpalette') { headline = '#6B2FA3'; btn = '#2EC4B6'; band = '#3D2C8D'; }
    g.fillStyle = bg; g.fillRect(0, 0, W, H);
    if (id === 'busy') {
      const ph = await new Promise((r) => { const i = new Image(); i.onload = () => r(i); i.onerror = () => r(null); i.src = window.FC_SAMPLE_PHOTO || 'assets/images/photos/photo-busy-office.jpg'; });
      if (ph) { const k = Math.max(W / ph.width, H / ph.height); g.drawImage(ph, (W - ph.width * k) / 2, (H - ph.height * k) / 2, ph.width * k, ph.height * k); }
      logoSvg = white; lw = 520; lx = 340; ly = 260;
    } else {
      g.fillStyle = band; g.fillRect(0, H - 170, W, 170);
      try { await document.fonts.load('700 56px Poppins'); } catch (e) { /* ignore */ }
      g.fillStyle = headline; g.font = '700 58px Poppins, sans-serif'; g.fillText('Franchise growth', 80, 300); g.fillText('made easier.', 80, 370);
      g.fillStyle = btn; g.fillRect(80, H - 115, 250, 60);
      g.fillStyle = '#FFFFFF'; g.font = '600 24px Poppins, sans-serif'; g.fillText('Request a Demo', 105, H - 76);
    }
    const img = await loadSVG(logoSvg);
    const vb = logoSvg.match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/), lh = lw * vb[2] / vb[1];
    g.save(); g.translate(lx + lw / 2, ly + lh / 2); g.rotate(rot * Math.PI / 180); g.scale(sx, 1); g.drawImage(img, -lw / 2, -lh / 2, lw, lh); g.restore();
    return c;
  }

  /* ---------- UI ---------- */
  const STATUS = { pass: 'Pass', review: 'Review', fail: 'Fail' };
  const ICON = {
    pass: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6.5 12.5 3.5 3.5 7.5-8"/></svg>',
    review: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 7v6M12 16.5v.5"/></svg>',
    fail: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 8l8 8M16 8l-8 8"/></svg>'
  };
  let PAL = null, state = null, pasteBound = false;
  const worstOf = (list) => (list.some((c) => c.status === 'fail') ? 'fail' : list.some((c) => c.status === 'review') ? 'review' : 'pass');
  function matchColor(h) {
    PAL = PAL || buildPalette();
    const l = lab(...hex2rgb(h)), near = PAL.map((p) => ({ p, d: de00(l, p.lab) })).sort((a, b) => a.d - b.d)[0];
    return { near: near.p, de: near.d, status: near.d <= 0.5 ? 'ok' : near.d <= CFG.nearDE ? 'near' : 'off' };
  }

  function mount() {
    PAL = PAL || buildPalette();
    const root = $('#checker'); if (!root) return;
    const file = $('#ck-file'), drop = $('#ck-drop');
    file.addEventListener('change', () => { if (file.files[0]) fromFile(file.files[0]); file.value = ''; });
    ['dragenter', 'dragover'].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((e) => drop.addEventListener(e, (ev) => { ev.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (ev) => {
      const f = ev.dataTransfer.files && ev.dataTransfer.files[0]; if (f) return fromFile(f);
      const u = ev.dataTransfer.getData('text/uri-list') || ev.dataTransfer.getData('text/plain'); if (u && /^https?:/i.test(u.trim())) { $('#ck-url').value = u.trim(); fromLink(u); }
    });
    root.querySelectorAll('[data-sample]').forEach((b) => b.addEventListener('click', () => fromSample(b.dataset.sample)));
    $('#ck-link').addEventListener('submit', (e) => { e.preventDefault(); fromLink($('#ck-url').value); });
    $('#ck-manual').addEventListener('click', () => toggleManual());
    $('#ck-auto').addEventListener('click', () => state && state.pages[state.cur] && reanalyze(state.cur));
    if (!pasteBound) {
      pasteBound = true;
      document.addEventListener('paste', (e) => {
        if (!$('#checker')) return; const t = e.target; if (t && t.id === 'ck-url') return;
        const items = Array.from((e.clipboardData && e.clipboardData.items) || []);
        const img = items.find((i) => i.kind === 'file' && /^image\//.test(i.type));
        if (img) { e.preventDefault(); const f = img.getAsFile(); fromFile(new File([f], 'Pasted image.png', { type: f.type })); return; }
        const txt = e.clipboardData && e.clipboardData.getData('text/plain'); if (txt && /^https?:\/\/\S+$/i.test(txt.trim())) { e.preventDefault(); $('#ck-url').value = txt.trim(); fromLink(txt); }
      });
    }
    setupDraw();
    fromSample('correct');
  }

  function setBusy(msg) { const s = $('#ck-status'); if (!s) return; s.textContent = msg || ''; $('#checker').classList.toggle('is-busy', !!msg); }
  function showMessage(kind, title, html) {
    $('#ck-summary').innerHTML = `<div class="ck-verdict ck-v-${kind}"><span class="ck-badge">${ICON[kind === 'info' ? 'review' : kind]}</span><div><strong>${esc(title)}</strong><p>${html}</p></div></div>`;
    $('#ck-pages').innerHTML = ''; $('#ck-pages').hidden = true; $('#ck-preview').hidden = true;
    if (state) { state.run++; state.A = null; state.R = null; state.pages = []; state.doc = []; state.done = true; }
    setBusy('');
  }
  function showError(msg) { showMessage('fail', 'Can’t check this file', esc(msg)); }

  async function fromFile(f) {
    markSample(null);
    const isImg = /^image\/(png|jpe?g|webp|svg\+xml|gif|bmp)$/.test(f.type);
    if (!isImg) {
      setBusy('Opening the file…');
      let res;
      try { res = await FC.checkerDocs.read(f, (m) => setBusy(m)); }
      catch (e) { return showError(`The file couldn’t be read (${e.message || e}). If it’s password-protected or damaged, export it again as PDF and try once more.`); }
      if (res && res.error) return showMessage('review', 'This format needs one extra step', res.error);
      if (res) {
        if (!res.key) res.key = res.kind === 'PDF' ? 'pdf' : res.key;
        return runPages(f.name, res.pages, res.doc, res.kind, res);
      }
      return showError('This file type isn’t supported. Use an image (PNG, JPG, WebP, SVG), a PDF, a PowerPoint (.pptx) or a Word (.docx) file — or paste a link.');
    }
    const u = URL.createObjectURL(f), img = new Image();
    img.onload = () => runPages(f.name, [{ label: 'Image', source: img, extra: [] }], [], 'Image', { key: 'image', type: f.type });
    img.onerror = () => showError('The file could not be read as an image.');
    img.src = u;
  }
  function linkMsg(kind, html) { const m = $('#ck-link-msg'); if (!m) return; m.className = 'ck-link-msg ' + (kind || ''); m.innerHTML = html || ''; m.hidden = !html; }
  async function fromLink(url) {
    markSample(null);
    if (!url || !url.trim()) { linkMsg('warn', 'Paste a link first.'); return; }
    const btn = $('#ck-link button'); btn.disabled = true; btn.textContent = 'Checking…';
    linkMsg('info', `${ICON.review}<span>Opening the link…</span>`);
    try {
      const r = await FC.checkerDocs.readLink(url, (m) => linkMsg('info', `${ICON.review}<span>${esc(m)}</span>`));
      if (r.error) { linkMsg('warn', `${ICON.review}<span>${esc(r.error)}</span>`); return; }
      if (r.file) { linkMsg('ok', `${ICON.pass}<span>File found — results below.</span>`); await fromFile(r.file); $('#ck-summary').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      if (r.shot) { linkMsg('ok', `${ICON.pass}<span>Page captured — results below.</span>`); await runPages(r.name, [{ label: 'Page', source: r.shot, extra: [] }], [], 'Image', { key: 'image', type: 'image/png' }); $('#ck-summary').scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      linkMsg('warn', `${ICON.review}<span><b>${esc(r.why || 'This link can’t be read from here.')}</b> ${r.advice}</span>`);
    } finally { btn.disabled = false; btn.textContent = 'Check link'; }
  }
  async function fromSample(id) {
    markSample(id); setBusy('Preparing example…');
    const c = await makeSample(id);
    runPages((SAMPLES.find((s) => s.id === id) || {}).label + ' (example)', [{ label: 'Image', source: c, extra: [] }], [], 'Image', { key: 'image', type: 'image/png' });
  }
  function markSample(id) { document.querySelectorAll('[data-sample]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.sample === id))); }

  /* one page → detection + checks */
  async function analyzePage(img, auto, step, opts = {}) {
    const A = toCanvas(img, CFG.analysisMax), C = toCanvas(img, CFG.coarseMax), C2 = toCanvas(img, Math.round(CFG.coarseMax * 0.65));
    const mask = (opts.imgRects || []).map((r) => ({ x: r.x * A.k - 2, y: r.y * A.k - 2, w: r.w * A.k + 4, h: r.h * A.k + 4 }));
    const pg = { img, A, naturalK: A.k, audit: colorAudit(A, PAL, mask), R: null, detected: false, mask };
    if (auto) {
      const best = await detect(C, step, C2);
      const k = A.w / C.w; let top = null, all = null;
      for (const key of ['full', 'mark', 'word']) {
        const c = best[key]; if (!c || c.s < CFG.detectMin * 0.85) continue;
        let bx = { x: c.x * k, y: c.y * k, w: c.w * k, h: c.h * k };
        if (c.rot) { const t = Math.abs(c.rot) * Math.PI / 180, nw = bx.w * Math.cos(t) + bx.h * Math.sin(t), nh = bx.w * Math.sin(t) + bx.h * Math.cos(t); bx = { x: bx.x + (bx.w - nw) / 2, y: bx.y + (bx.h - nh) / 2, w: nw, h: nh, hh: bx.h }; }
        const Rc = analyzeRegion(A, bx);
        if (Rc.empty) continue;
        let fit = c.s * (0.3 + Rc.shape) + (Rc.version === key ? 0.05 : 0) + (key === 'full' && Rc.version === 'full' ? 0.06 : 0);
        if (Math.abs(Rc.aspectRatio - 1) > 0.35) fit *= 0.4;          // implausible proportions → likely not a logo
        if (Rc.lowContrast) fit = Math.max(fit, c.s * 0.95);          // faint logo: trust the edge match
        (all = all || []).push({ fit, R: Rc, s: c.s, bx });
        if (!top || fit > top.fit) top = { fit, R: Rc, s: c.s, bx };
      }
      if (top && top.R.version !== 'full' && all) { // a well-fitting full logo that contains the smaller hit wins
        const b = top.R.logoBox, cx = b.x + b.w / 2, cy = b.y + b.h / 2;
        const big = all.filter((o) => o.R.version === 'full' && o.R.shape >= 0.6 && !o.R.leaked && cx >= o.R.logoBox.x && cx <= o.R.logoBox.x + o.R.logoBox.w && cy >= o.R.logoBox.y && cy <= o.R.logoBox.y + o.R.logoBox.h).sort((x, y) => y.fit - x.fit)[0];
        if (big) top = big;
      }
      let faint = null;
      if (top && top.R.lowContrast && top.R.shape < 0.58 && top.s >= 0.36) { // a white logo on a light background barely shows: verify its shape from the logo's own whites/grays
        const Rf = analyzeRegion(A, top.bx, { faint: true });
        if (!Rf.empty && Rf.shape >= 0.55 && Rf.version !== 'word') { Rf.lowContrast = true; Rf.tone = 'white'; faint = Rf; }
      }
      if (faint) top = { ...top, R: faint };
      const colorsMatch = (R) => { const lc = R.logoColors || []; const okShare = lc.filter((c) => c.ok).reduce((t, c) => t + c.share, 0); return lc.length && okShare >= 0.5; };
      const plain = top && !top.R.leaked && top.R.shape >= 0.58 && top.s >= 0.4 && (top.R.version !== 'mark' || top.R.shape >= 0.75 || colorsMatch(top.R));
      const busyOk = top && top.R.leaked && top.s >= 0.58 && top.R.shape >= 0.62;
      const ok = top && (plain || faint || busyOk);
      if (ok) { pg.R = top.R; pg.detected = true; pg.score = top.s; }
    }
    return pg;
  }
  /* exact numbers from the file override pixel estimates when the logo is a picture */
  function checksFor(pg) {
    let list = verdicts(pg.R, pg.audit, pg.naturalK, pg.detected);
    let extra = (pg.extra || []).slice();
    const R = pg.R;
    if (R && R.logoBox && pg.pics && pg.pics.length && !R.empty) {
      const cx = (R.logoBox.x + R.logoBox.w / 2) / pg.A.k, cy = (R.logoBox.y + R.logoBox.h / 2) / pg.A.k;
      const pic = pg.pics.find((p) => cx >= p.x && cx <= p.x + p.w && cy >= p.y && cy <= p.y + p.h);
      if (pic) {
        extra = extra.filter((e) => e.pic !== pic && !(e.title === 'Stretched picture' && pg.pics.length === 1));
        const set = (title, item) => { const i = list.findIndex((c) => c.title === title); if (i >= 0) list[i] = item; else list.splice(1, 0, item); };
        if (Math.abs(pic.dev) > CFG.aspectTol) set('Proportions', { status: 'fail', title: 'Proportions', text: `The logo picture is scaled ${Math.round(Math.abs(pic.dev) * 100)}% ${pic.dev > 0 ? 'wider' : 'narrower'} than its original proportions (measured in the file). Scale it proportionally.`, link: '#/logo/incorrect-usage', linkText: '1.5 Incorrect usage' });
        const rot = ((pic.rot % 360) + 360) % 360, r = rot > 180 ? rot - 360 : rot;
        if (Math.abs(r) > CFG.rotTol) set('Rotation', { status: 'fail', title: 'Rotation', text: `The logo picture is rotated ${Math.round(Math.abs(r))}° (measured in the file). Keep it level.`, link: '#/logo/incorrect-usage', linkText: '1.5 Incorrect usage' });
        if (pic.flip) list.push({ status: 'fail', title: 'Mirrored logo', text: 'The logo picture is flipped (mirrored) in the file. Use it as supplied.', link: '#/logo/incorrect-usage', linkText: '1.5 Incorrect usage' });
      }
    }
    return list.concat(extra);
  }

  async function runPages(name, pages, doc, kind, res, fixedFrom) {
    const run = (state && state.run || 0) + 1;
    state = { name, kind, pages: [], cur: 0, doc: doc || [], run, done: false, t0: performance.now(), total: pages.length, res: res || {}, ignored: new Set(), fixed: fixedFrom || null };
    if (!pages.length) { state.A = null; state.R = null; renderSummary(); renderStrip(); drawPreview(); setBusy(''); state.done = true; return; }
    for (let i = 0; i < pages.length; i++) {
      if (!state || state.run !== run) return; // a newer check started
      const lbl = pages.length > 1 ? `${pages[i].label} (${i + 1} of ${pages.length})` : '';
      setBusy(lbl ? `Checking ${lbl}…` : 'Looking for the logo…');
      const pg = await analyzePage(pages[i].source, true, (p) => setBusy(`${lbl ? 'Checking ' + lbl + ' — ' : ''}looking for the logo… ${Math.round(p * 100)}%`), { imgRects: pages[i].imgRects });
      if (!state || state.run !== run) return;
      Object.assign(pg, { label: pages[i].label, extra: pages[i].extra || [], pics: pages[i].pics || null, shapes: pages[i].shapes || null, pxToEmu: pages[i].pxToEmu || 0, note: pages[i].note || '', imgRects: pages[i].imgRects || null });
      pg.list = checksFor(pg);
      state.pages.push(pg);
      if (i === 0) select(0); else { renderSummary(); renderStrip(); }
      await tick();
    }
    setBusy(''); state.done = true; state.ms = Math.round(performance.now() - state.t0);
    renderSummary(); renderStrip();
  }
  async function reanalyze(i) {
    const pg = state.pages[i]; setBusy('Looking for the logo…');
    const n = await analyzePage(pg.img, true, (p) => setBusy(`Looking for the logo… ${Math.round(p * 100)}%`), { imgRects: pg.imgRects });
    Object.assign(pg, { R: n.R, detected: n.detected, audit: n.audit }); pg.list = checksFor(pg);
    select(i); setBusy('');
  }
  function select(i) {
    const pg = state.pages[i]; if (!pg) return;
    state.cur = i; Object.assign(state, { A: pg.A, R: pg.R, audit: pg.audit, naturalK: pg.naturalK, img: pg.img });
    render(pg.list);
  }
  function analyzeManual(box) {
    const pg = state.pages[state.cur]; if (!pg) return;
    pg.R = analyzeRegion(pg.A, box); pg.detected = true; pg.list = checksFor(pg);
    select(state.cur);
  }

  /* ---------- results: two notes only — logo and colors ---------- */
  const UNIT = () => (state.kind === 'PowerPoint' ? 'Slide' : state.kind === 'Word' ? 'Picture' : state.kind === 'PDF' ? 'Page' : '');
  /* what is wrong with the logo on one page, in a few words */
  function logoProblems(pg) {
    const out = [];
    pg.list.forEach((c) => {
      if (c.status !== 'fail') return;
      if (c.title === 'Proportions') out.push({ k: 'geom', t: `stretched ${(c.text.match(/(\d+)%/) || [])[1] || ''}%` });
      else if (c.title === 'Rotation') out.push({ k: 'geom', t: `rotated ${(c.text.match(/(\d+)°/) || [])[1] || ''}°` });
      else if (c.title === 'Mirrored logo') out.push({ k: 'geom', t: 'mirrored' });
      else if (c.title === 'Logo colors') out.push({ k: 'art', t: 'colors changed' });
      else if (c.title === 'Background & contrast') out.push({ k: 'art', t: /White logo on a light/.test(c.text) ? 'white logo on a light background' : /Full-color logo on a dark/.test(c.text) ? 'full-color logo on a dark background' : 'low contrast with the background' });
      else if (c.title === 'Logo version') out.push({ k: 'art', t: /wordmark/i.test(c.text) ? 'text without the icon' : 'not the official artwork' });
      else if (c.title === 'Busy background') out.push({ k: 'bg', t: 'on a busy background' });
    });
    return out;
  }
  /* colors that aren’t brand colors: from the file itself for PowerPoint/Word (own shapes, text, backgrounds — not pasted pictures), from the pixels otherwise */
  function colorProblems() {
    const map = new Map();
    const add = (hex, near, where, idx, share) => { const e = map.get(hex) || { hex, near, where: [], idx: [], share: 0 }; if (!e.where.includes(where)) { e.where.push(where); e.idx.push(idx); } e.share = Math.max(e.share, share || 0); map.set(hex, e); };
    const r = state.res;
    if (r && (r.key === 'pptx' || r.key === 'docx')) {
      (r.refs || []).forEach((ref) => {
        const m = matchColor(ref.hex); if (m.status === 'ok') return;
        const sm = /^slide (\d+)$/.exec(ref.where || ''), idx = sm ? +sm[1] - 1 : null;
        if (idx !== null && state.ignored.has(idx)) return;
        add(ref.hex, m.near, sm ? `Slide ${sm[1]}` : (ref.where || 'Document'), idx);
      });
    } else {
      state.pages.forEach((pg, i) => {
        if (state.ignored.has(i) || pg.audit.photo) return;
        pg.audit.rows.filter((x) => x.status === 'off' && x.share >= 0.012).forEach((x) => add(x.hex, x.near, state.total > 1 ? pg.label : '', i, x.share));
      });
    }
    return [...map.values()];
  }
  function logoList() {
    return state.pages.map((pg, i) => ({ pg, i, probs: state.ignored.has(i) ? [] : logoProblems(pg) })).filter((x) => x.probs.length);
  }
  function renderSummary() {
    const L = logoList(), C = colorProblems(), anyLogo = state.pages.some((p, i) => !state.ignored.has(i) && p.detected);
    const bad = (L.length ? 1 : 0) + (C.length ? 1 : 0), multi = state.total > 1;
    const verdict = bad ? 'fail' : 'pass';
    const head = state.fixed ? (bad ? 'Corrected — some issues need a manual fix' : 'Corrected — the file is on brand') : bad ? `${bad} problem${bad > 1 ? 's' : ''} found` : 'On brand';
    const busyMsg = !state.done ? `<p class="ck-busy-n">Checking ${state.pages.length} of ${state.total}…</p>` : '';
    const go = (i, label) => (i === null || i === undefined ? `<span class="ck-where">${esc(label)}</span>` : `<button class="ck-where${i === state.cur ? ' on' : ''}" data-go="${i}">${esc(label)}</button>`);
    const logoCard = L.length ? `<div class="ck-note2 bad"><span class="ck-ic">${ICON.fail}</span><div><strong>The logo isn’t correct</strong>
        <ul>${L.map((x) => `<li>${multi ? go(x.i, x.pg.label) : ''}<span>${esc(x.probs.map((p) => p.t).join(' · '))}</span></li>`).join('')}</ul></div></div>`
      : `<div class="ck-note2 ok"><span class="ck-ic">${ICON.pass}</span><div><strong>${anyLogo ? 'Logo is correct' : 'No FranConnect logo found'}</strong></div></div>`;
    const colorCard = C.length ? `<div class="ck-note2 bad"><span class="ck-ic">${ICON.fail}</span><div><strong>Some colors aren’t brand colors</strong>
        <ul class="ck-swaps">${C.slice(0, 6).map((c) => `<li><span class="ck-swp"><i style="background:${c.hex}"></i><code>${c.hex}</code></span><span class="ck-arrow">→</span><span class="ck-swp"><i style="background:${c.near.hex}"></i><code>${c.near.hex}</code></span>${c.where.filter(Boolean).length ? `<span class="ck-wh">${c.where.slice(0, 4).map((w, k) => go(c.idx[k], w)).join('')}${c.where.length > 4 ? `<span class="ck-where">+${c.where.length - 4}</span>` : ''}</span>` : ''}</li>`).join('')}${C.length > 6 ? `<li class="muted">+ ${C.length - 6} more</li>` : ''}</ul></div></div>`
      : `<div class="ck-note2 ok"><span class="ck-ic">${ICON.pass}</span><div><strong>Colors are brand colors</strong></div></div>`;
    const fixable = bad && state.done && !state.fixed && !state.fixNote && state.res && ['pptx', 'docx', 'image', 'pdf'].includes(state.res.key || (state.kind === 'PDF' ? 'pdf' : ''));
    const actions = state.fixed ? `<div class="ck-actions"><button class="btn btn--primary" id="ck-dl">${FC.ui.I.dl} Download corrected file</button><span class="muted">${esc(state.fixed.name)}</span></div>`
      : fixable ? `<div class="ck-actions"><button class="btn btn--primary" id="ck-fix-btn">Fix automatically</button><span class="muted">Replaces the logo with the official one and off-brand colors with the nearest brand color.</span></div>` : '';
    $('#ck-summary').innerHTML = `<div class="ck-verdict ck-v-${verdict}"><span class="ck-badge">${ICON[verdict]}</span><div><strong>${head}</strong><p>${esc(state.name)}${multi ? ` · ${state.total} ${UNIT().toLowerCase()}s${state.ignored.size ? ` · ${state.ignored.size} ignored` : ''}` : ''}</p></div></div>${busyMsg}<div class="ck-notes2">${logoCard}${colorCard}</div>${actions}${state.fixed && state.fixed.log ? `<p class="ck-fixlog">${esc(state.fixed.log)}</p>` : ''}${state.fixNote ? `<p class="ck-fixnote">${ICON.review}<span>${esc(state.fixNote)}</span></p>` : ''}`;
    $('#ck-summary').querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => select(+b.dataset.go)));
    const fb = $('#ck-fix-btn'); if (fb) fb.addEventListener('click', () => fixNow());
    const db = $('#ck-dl'); if (db) db.addEventListener('click', () => saveBlob(state.fixed.blob, state.fixed.name));
  }
  function renderStrip() {
    const el = $('#ck-pages'); if (!el) return;
    if (!state || state.total < 2) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    const cur = state.pages[state.cur];
    const stat = (p, i) => (state.ignored.has(i) ? 'ign' : logoProblems(p).length || (colorProblems().some((c) => c.idx.includes(i))) ? 'fail' : 'pass');
    const btns = state.pages.map((p, i) => { const w = stat(p, i); return `<button class="ck-pg ck-pg-${w}${i === state.cur ? ' on' : ''}" data-pg="${i}" aria-pressed="${i === state.cur}" title="${esc(p.label)}"><span class="ck-pg-dot">${w === 'ign' ? '' : ICON[w]}</span>${i + 1}</button>`; });
    for (let i = state.pages.length; i < state.total; i++) btns.push(`<span class="ck-pg ck-pg-wait" aria-hidden="true"><span class="ck-pg-dot"></span>${i + 1}</span>`);
    el.innerHTML = `<div class="ck-pg-nav"><button class="tb-btn" data-step="-1" aria-label="Previous"${state.cur ? '' : ' disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14 6-6 6 6 6"/></svg></button><p><strong>${cur ? esc(cur.label) : ''}</strong> <span class="muted">of ${state.total}</span></p><button class="tb-btn" data-step="1" aria-label="Next"${state.cur < state.pages.length - 1 ? '' : ' disabled'}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m10 6 6 6-6 6"/></svg></button></div><div class="ck-pg-row">${btns.join('')}</div>
      ${cur ? `<label class="ck-ign"><input type="checkbox" id="ck-ign"${state.ignored.has(state.cur) ? ' checked' : ''}> This ${UNIT().toLowerCase()} shows another brand — don’t check it</label>` : ''}`;
    el.querySelectorAll('[data-pg]').forEach((b) => b.addEventListener('click', () => select(+b.dataset.pg)));
    el.querySelectorAll('[data-step]').forEach((b) => b.addEventListener('click', () => select(Math.max(0, Math.min(state.pages.length - 1, state.cur + +b.dataset.step)))));
    const ig = $('#ck-ign'); if (ig) ig.addEventListener('change', () => { if (ig.checked) state.ignored.add(state.cur); else state.ignored.delete(state.cur); renderSummary(); renderStrip(); drawPreview(); });
  }
  function renderDoc() {}
  function render() { renderSummary(); renderStrip(); drawPreview(); }

  /* ---------- automatic fix ---------- */
  function saveBlob(blob, name) {
    const u = URL.createObjectURL(blob), a = document.createElement('a'); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000);
  }
  function picForLogo(pg) {
    const R = pg.R; if (!R || !R.logoBox || !pg.pics) return null;
    const cx = (R.logoBox.x + R.logoBox.w / 2) / pg.A.k, cy = (R.logoBox.y + R.logoBox.h / 2) / pg.A.k;
    const la = (R.logoBox.w / pg.A.k) * (R.logoBox.h / pg.A.k);
    return pg.pics.filter((p) => cx >= p.x && cx <= p.x + p.w && cy >= p.y && cy <= p.y + p.h && p.w * p.h <= la * 5).sort((a, b) => a.w * a.h - b.w * b.h)[0] || null;
  }
  /* a logo drawn with vector shapes (pasted from Illustrator): the smallest group/shape that holds it */
  function vectorForLogo(pg) {
    const R = pg.R; if (!R || !R.logoBox || !pg.shapes || !pg.pxToEmu) return null;
    const k = pg.A.k, L = { x: R.logoBox.x / k, y: R.logoBox.y / k, w: R.logoBox.w / k, h: R.logoBox.h / k }, tol = Math.max(L.h * 0.25, 6);
    const c = pg.shapes.filter((s) => s.x <= L.x + tol && s.y <= L.y + tol && s.x + s.w >= L.x + L.w - tol && s.y + s.h >= L.y + L.h - tol && s.w * s.h <= L.w * L.h * 4);
    const pick = c.filter((s) => s.kind === 'group').sort((a, b) => a.w * a.h - b.w * b.h)[0] || c.sort((a, b) => a.w * a.h - b.w * b.h)[0];
    if (!pick) return null;
    const e = pg.pxToEmu;
    return { el: pick.el, part: pick.part, emu: { x: L.x * e, y: L.y * e, w: L.w * e, h: L.h * e } };
  }
  const toneFor = (R) => (R && R.bgLum < 0.4 ? 'white' : 'primary');
  async function svgImg(key) { return loadSVG(FC_ASSETS.logos[key]); }
  /* raster fix: official logo redrawn in place; flat off-brand colors swapped for the nearest brand color */
  async function fixRaster(pg) {
    const src = pg.img, W = src.naturalWidth || src.width, H = src.naturalHeight || src.height, k = pg.A.k;
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.drawImage(src, 0, 0, W, H);
    const R = pg.R, probs = logoProblems(pg), logoBox = R && R.logoBox ? { x: R.logoBox.x / k, y: R.logoBox.y / k, w: R.logoBox.w / k, h: R.logoBox.h / k } : null;
    let changed = 0;
    if (!pg.audit.photo) {
      const swaps = pg.audit.rows.filter((x) => x.status === 'off' && x.share >= 0.012).map((x) => ({ lab: lab(...hex2rgb(x.hex)), to: hex2rgb(x.near.hex) }));
      if (swaps.length) {
        const d = g.getImageData(0, 0, W, H), D = d.data, cache = new Map(), mask = (pg.mask || []).map((r) => ({ x: r.x / k, y: r.y / k, w: r.w / k, h: r.h / k }));
        const skip = (x, y) => (logoBox && x >= logoBox.x - 4 && x <= logoBox.x + logoBox.w + 4 && y >= logoBox.y - 4 && y <= logoBox.y + logoBox.h + 4) || mask.some((r) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h);
        for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
          const i = (y * W + x) * 4, key = (D[i] << 16) | (D[i + 1] << 8) | D[i + 2];
          let t = cache.get(key);
          if (t === undefined) { const l = lab(D[i], D[i + 1], D[i + 2]); t = null; for (const sw of swaps) if (de76(l, sw.lab) < 9) { t = sw.to; break; } cache.set(key, t); }
          if (t && !skip(x, y)) { D[i] = t[0]; D[i + 1] = t[1]; D[i + 2] = t[2]; changed++; }
        }
        g.putImageData(d, 0, 0);
      }
    }
    let logoFixed = false;
    if (logoBox && probs.length && !probs.some((p) => p.k === 'bg')) {
      const key = toneFor(R) === 'white' ? 'logo-white' : 'logo-primary', im = await svgImg(key), ar = FC.checkerDocs.logoRatio(key);
      const hh = (R.trueH || R.logoBox.h) / k, ww = hh * ar, cx = logoBox.x + logoBox.w / 2, cy = logoBox.y + logoBox.h / 2, pad = Math.max(4, hh * 0.12);
      g.fillStyle = R.bgHex; g.fillRect(logoBox.x - pad, logoBox.y - pad, logoBox.w + 2 * pad, logoBox.h + 2 * pad);
      g.drawImage(im, cx - ww / 2, cy - hh / 2, ww, hh); logoFixed = true;
    }
    return { canvas: c, colors: changed > 0, logo: logoFixed };
  }
  async function fixNow() {
    const btn = $('#ck-fix-btn'); if (btn) { btn.disabled = true; btn.textContent = 'Fixing…'; }
    const r = state.res, base = state.name.replace(/\.[^.]+$/, ''), notes = [];
    try {
      if (r.key === 'pptx' || r.key === 'docx') {
        const colors = (r.refs || []).filter((ref) => { const sm = /^slide (\d+)$/.exec(ref.where || ''); return !(sm && state.ignored.has(+sm[1] - 1)) && matchColor(ref.hex).status !== 'ok'; }).map((ref) => ({ ref, to: matchColor(ref.hex).near.hex }));
        const logos = [], vectors = [], seen = new Set(), manualWhy = [];
        state.pages.forEach((pg, i) => {
          if (state.ignored.has(i)) return; const probs = logoProblems(pg); if (!probs.length) return;
          if (probs.every((p) => p.k === 'bg')) { manualWhy.push(`${pg.label}: move the logo to a calm area`); return; }
          const pic = picForLogo(pg);
          if (pic) { if (seen.has(pic.el)) return; seen.add(pic.el); logos.push({ pic, version: probs.some((p) => p.k === 'art') ? toneFor(pg.R) : null }); return; }
          const vec = r.key === 'pptx' && vectorForLogo(pg);
          if (vec) { if (seen.has(vec.el)) return; seen.add(vec.el); vectors.push({ ...vec, version: toneFor(pg.R) }); return; }
          manualWhy.push(`${pg.label}: the logo is part of a larger image`);
        });
        if (!colors.length && !logos.length && !vectors.length) {
          state.fixNote = `Nothing could be corrected automatically${manualWhy.length ? ' — ' + manualWhy.join('; ') : ''}. Please fix it in ${r.key === 'pptx' ? 'PowerPoint' : 'Word'}.`;
          setBusy(''); renderSummary(); return;
        }
        const out = await FC.checkerDocs.fixFile(r, { colors, logos, vectors });
        const manual = manualWhy.length;
        const name = `${base} (brand-corrected).${r.key}`;
        notes.push(`${out.log.colors} color${out.log.colors === 1 ? '' : 's'} replaced`, `${logos.length + vectors.length} logo${logos.length + vectors.length === 1 ? '' : 's'} corrected`);
        if (manual) notes.push(`still to fix by hand — ${manualWhy.join('; ')}`);
        const file = new File([out.bytes], name, { type: r.key === 'pptx' ? 'application/vnd.openxmlformats-officedocument.presentationml.presentation' : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
        const res2 = await FC.checkerDocs.read(file, (m) => setBusy('Re-checking the corrected file… ' + m));
        return runPages(name, res2.pages, res2.doc, res2.kind, res2, { blob: file, name, log: 'Fixed: ' + notes.join(' · ') + '.' });
      }
      // images and PDF pages → corrected PNGs (PDF: one PNG per page, zipped)
      const fixedPages = []; let nLogo = 0, nCol = 0;
      for (let i = 0; i < state.pages.length; i++) {
        const pg = state.pages[i]; setBusy(`Fixing ${pg.label || 'image'}…`); await tick();
        if (state.ignored.has(i)) { fixedPages.push({ label: pg.label, source: pg.img, extra: [], imgRects: pg.imgRects }); continue; }
        const fx = await fixRaster(pg); if (fx.logo) nLogo++; if (fx.colors) nCol++;
        fixedPages.push({ label: pg.label, source: fx.canvas, extra: [], imgRects: pg.imgRects });
      }
      const toPng = (cv) => new Promise((res) => cv.toBlob((b) => res(b), 'image/png'));
      let blob, name;
      if (fixedPages.length === 1) { blob = await toPng(fixedPages[0].source.getContext ? fixedPages[0].source : await rasterOf(fixedPages[0].source)); name = `${base} (brand-corrected).png`; }
      else { const files = {}; for (let i = 0; i < fixedPages.length; i++) { const cv = fixedPages[i].source.getContext ? fixedPages[i].source : await rasterOf(fixedPages[i].source); files[`${base}-page-${String(i + 1).padStart(2, '0')}.png`] = new Uint8Array(await (await toPng(cv)).arrayBuffer()); } blob = new Blob([await FC.checkerDocs.zip(files)], { type: 'application/zip' }); name = `${base} (brand-corrected pages).zip`; }
      if (!nLogo && !nCol) { state.fixNote = 'Nothing could be corrected automatically here (for example, a logo on a busy background has to be moved by hand).'; setBusy(''); renderSummary(); return; }
      notes.push(nLogo ? `logo corrected on ${nLogo} ${nLogo === 1 ? 'page' : 'pages'}` : '', nCol ? `colors corrected on ${nCol} ${nCol === 1 ? 'page' : 'pages'}` : ''); for (let q = notes.length - 1; q >= 0; q--) if (!notes[q]) notes.splice(q, 1);
      if (state.kind === 'PDF') notes.push('a PDF can’t be edited here, so corrected pages are delivered as images — correct the source file for a new PDF');
      return runPages(name, fixedPages, [], state.kind, { key: state.res.key }, { blob, name, log: 'Fixed: ' + notes.join(' · ') + '.' });
    } catch (e) {
      setBusy(''); if (btn) { btn.disabled = false; btn.textContent = 'Fix automatically'; }
      showMessage('fail', 'The file couldn’t be corrected', esc(String(e.message || e)));
    }
  }
  function rasterOf(img) { const c = document.createElement('canvas'); c.width = img.naturalWidth || img.width; c.height = img.naturalHeight || img.height; c.getContext('2d').drawImage(img, 0, 0); return c; }

  /* preview + overlay */
  function drawPreview() {
    const cv = $('#ck-canvas'), wrap = $('#ck-stage'); if (!state || !cv) return;
    $('#ck-preview').hidden = !state.A;
    if (!state.A) return;
    const A = state.A, maxW = wrap.clientWidth || 640, k = Math.min(1, maxW / A.w);
    cv.width = Math.round(A.w * k * devicePixelRatio); cv.height = Math.round(A.h * k * devicePixelRatio);
    cv.style.width = Math.round(A.w * k) + 'px'; cv.style.height = Math.round(A.h * k) + 'px';
    const g = cv.getContext('2d'); const s = k * devicePixelRatio;
    g.setTransform(1, 0, 0, 1, 0, 0); g.drawImage(A.c, 0, 0, cv.width, cv.height);
    state.view = k;
    const R = state.R;
    const curPg = state.pages && state.pages[state.cur], curBad = curPg && !state.ignored.has(state.cur) && logoProblems(curPg).length;
    if (R && R.logoBox && !(state.ignored && state.ignored.has(state.cur))) {
      const worst = curBad ? '#AC3446' : '#3E8E72';
      const b = R.logoBox; g.lineWidth = 3 * devicePixelRatio; g.strokeStyle = worst; g.setLineDash([]);
      g.strokeRect((b.x - 4) * s, (b.y - 4) * s, (b.w + 8) * s, (b.h + 8) * s);
      g.fillStyle = worst; g.font = `600 ${12 * devicePixelRatio}px Poppins, sans-serif`;
      const label = curBad ? 'Logo not correct' : 'Logo OK'; const tw = g.measureText(label).width + 14 * devicePixelRatio;
      const ly = Math.max(0, (b.y - 4) * s - 22 * devicePixelRatio);
      g.fillRect((b.x - 4) * s, ly, tw, 20 * devicePixelRatio); g.fillStyle = '#fff'; g.fillText(label, (b.x - 4) * s + 7 * devicePixelRatio, ly + 14 * devicePixelRatio);
    }
    if (false && R && R.clearBox) { const c = R.clearBox; g.setLineDash([5 * devicePixelRatio, 4 * devicePixelRatio]); g.lineWidth = 1.5 * devicePixelRatio; g.strokeStyle = '#FF921E'; g.strokeRect(c.x * s, c.y * s, c.w * s, c.h * s); g.setLineDash([]); }
    if (state.drag) { const d = state.drag; g.setLineDash([6 * devicePixelRatio, 4 * devicePixelRatio]); g.strokeStyle = '#0093EE'; g.lineWidth = 2 * devicePixelRatio; g.strokeRect(d.x * s, d.y * s, d.w * s, d.h * s); }
  }
  function toggleManual(on) {
    const r = $('#checker'), v = on !== undefined ? on : !r.classList.contains('is-manual');
    r.classList.toggle('is-manual', v); $('#ck-manual').setAttribute('aria-pressed', String(v));
    $('#ck-manual-hint').hidden = !v;
  }
  function setupDraw() {
    const cv = $('#ck-canvas'); let start = null;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left) / state.view, y: (e.clientY - r.top) / state.view }; };
    cv.addEventListener('pointerdown', (e) => { if (!state || !state.A || !$('#checker').classList.contains('is-manual')) return; start = pos(e); cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', (e) => { if (!start) return; const p = pos(e); state.drag = { x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(p.x - start.x), h: Math.abs(p.y - start.y) }; drawPreview(); });
    cv.addEventListener('pointerup', () => {
      if (!start) return; start = null; const d = state.drag; state.drag = null;
      if (d && d.w > 8 && d.h > 6) { const pad = d.h * 0.3; analyzeManual({ x: d.x + pad, y: d.y + pad, w: Math.max(4, d.w - 2 * pad), h: Math.max(4, d.h - 2 * pad) }); toggleManual(false); }
      drawPreview();
    });
    window.addEventListener('resize', () => drawPreview());
  }

  FC.checker = { mount, SAMPLES, CFG, matchColor, _debug: () => state };
})();
