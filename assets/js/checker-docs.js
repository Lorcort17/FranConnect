/* =========================================================================
   FranConnect Brand Checker — document readers
   Turns PDF, PowerPoint (.pptx), Word (.docx) and links into "pages" (canvases)
   for the image checks, plus file-level checks read straight from the file:
   fonts, exact color values, stretched or rotated pictures.
   Libraries (local, loaded on demand): pdf.js 3.11 (Apache-2.0), fflate 0.8 (MIT).
   ========================================================================= */
(function () {
  'use strict';
  const MAX_PAGES = 25, PAGE_PX = 1600;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const G = { pal: '#/color/palette', type: '#/typography/typefaces', hier: '#/typography/hierarchy', bad: '#/logo/incorrect-usage' };

  /* ---------- lazy script loader (works from file://) ---------- */
  const loaded = {};
  function script(src) {
    if (loaded[src]) return loaded[src];
    loaded[src] = new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('Could not load ' + src)); document.head.appendChild(s); });
    return loaded[src];
  }
  async function pdfjs() {
    await script('assets/vendor/pdf.worker.min.js'); // defines globalThis.pdfjsWorker → pdf.js runs without a separate worker (needed for file://)
    await script('assets/vendor/pdf.min.js');
    return window.pdfjsLib;
  }
  async function unzip(buf) { await script('assets/vendor/fflate.min.js'); return window.fflate.unzipSync(new Uint8Array(buf)); }

  /* ---------- small helpers ---------- */
  const dec = new TextDecoder();
  const xml = (bytes) => (bytes ? new DOMParser().parseFromString(dec.decode(bytes), 'application/xml') : null);
  let DOCS = new Map(), PATHS = new Map();
  const part = (files, path) => { if (!DOCS.has(path)) { const d = xml(files[path]); DOCS.set(path, d); if (d) PATHS.set(d, path); } return DOCS.get(path); };
  const all = (el, name) => (el ? Array.from(el.getElementsByTagNameNS('*', name)) : []);
  const one = (el, name) => all(el, name)[0] || null;
  const kids = (el, name) => (el ? Array.from(el.children).filter((c) => !name || c.localName === name) : []);
  const kid = (el, name) => kids(el, name)[0] || null;
  const attr = (el, n) => (el ? el.getAttribute(n) : null);
  const rAttr = (el, n) => (el ? (el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', n) || el.getAttribute('r:' + n)) : null);
  const dirOf = (p) => p.slice(0, p.lastIndexOf('/') + 1);
  function resolve(base, target) { const parts = (dirOf(base) + target).split('/'); const out = []; parts.forEach((p) => { if (p === '..') out.pop(); else if (p !== '.' && p !== '') out.push(p); }); return out.join('/'); }
  const relsPath = (p) => dirOf(p) + '_rels/' + p.slice(p.lastIndexOf('/') + 1) + '.rels';
  const partDoc = (files, p) => part(files, p);
  function rels(files, part) {
    const r = partDoc(files, relsPath(part)), map = {};
    all(r, 'Relationship').forEach((x) => { map[x.getAttribute('Id')] = { target: x.getAttribute('TargetMode') === 'External' ? null : resolve(part, x.getAttribute('Target')), type: x.getAttribute('Type') || '' }; });
    return map;
  }
  const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', bmp: 'image/bmp', webp: 'image/webp' };
  const imgCache = new Map();
  function loadImg(files, path) {
    if (imgCache.has(path)) return imgCache.get(path);
    const ext = path.split('.').pop().toLowerCase(), bytes = files[path];
    const p = new Promise((res) => {
      if (!bytes || !MIME[ext]) return res(null);
      const u = URL.createObjectURL(new Blob([bytes], { type: MIME[ext] })), i = new Image();
      i.onload = () => res(i); i.onerror = () => res(null); i.src = u;
    });
    imgCache.set(path, p); return p;
  }
  const hex = (v) => '#' + String(v).toUpperCase();
  const familyOf = (name) => {
    let n = String(name || '').replace(/^[A-Z]{6}\+/, '').replace(/^["']|["']$/g, '').trim();
    n = n.replace(/[-,](Bold|Semi ?Bold|SemiBold|Medium|Light|ExtraLight|Thin|Black|Regular|Italic|BoldItalic|MT|PSMT|Oblique|Book|Heavy|ExtraBold).*$/i, '');
    n = n.replace(/\s+(Bold|SemiBold|Semibold|Medium|Light|ExtraLight|Thin|Black|Regular|Italic|ExtraBold)(\s+Italic)?$/i, '');
    return n.replace(/MT$/, '').trim();
  };
  const IGNORE_FONTS = /^(symbol|wingdings.*|webdings|zapfdingbats|marlett|mt extra|cambria math)$/i;

  /* ---------- color helpers (OOXML) ---------- */
  function hsl(r, g, b) { r /= 255; g /= 255; b /= 255; const mx = Math.max(r, g, b), mn = Math.min(r, g, b); let h = 0, s = 0; const l = (mx + mn) / 2; if (mx !== mn) { const d = mx - mn; s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn); h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h /= 6; } return [h, s, l]; }
  function rgbFromHsl(h, s, l) { if (!s) return [l, l, l].map((v) => Math.round(v * 255)); const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q; const f = (t) => { if (t < 0) t += 1; if (t > 1) t -= 1; return t < 1 / 6 ? p + (q - p) * 6 * t : t < 1 / 2 ? q : t < 2 / 3 ? p + (q - p) * (2 / 3 - t) * 6 : p; }; return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(v * 255)); }
  function colorOf(node, theme) {
    if (!node) return null;
    const c = kids(node).find((x) => ['srgbClr', 'schemeClr', 'prstClr', 'sysClr'].includes(x.localName));
    if (!c) return null;
    let h = null;
    if (c.localName === 'srgbClr') h = hex(attr(c, 'val'));
    else if (c.localName === 'sysClr') h = hex(attr(c, 'lastClr') || '000000');
    else if (c.localName === 'prstClr') h = { white: '#FFFFFF', black: '#000000' }[attr(c, 'val')] || '#000000';
    else { const map = { bg1: 'lt1', tx1: 'dk1', bg2: 'lt2', tx2: 'dk2' }; const k = map[attr(c, 'val')] || attr(c, 'val'); h = theme.colors[k] || null; }
    if (!h) return null;
    const mod = kids(c, 'lumMod')[0], off = kids(c, 'lumOff')[0], tint = kids(c, 'tint')[0], shade = kids(c, 'shade')[0];
    const explicit = c.localName === 'srgbClr' && !mod && !off && !tint && !shade;
    if (mod || off || tint || shade) {
      const n = parseInt(h.slice(1), 16); let [H, S, L] = hsl((n >> 16) & 255, (n >> 8) & 255, n & 255);
      if (mod) L *= +attr(mod, 'val') / 100000; if (off) L += +attr(off, 'val') / 100000;
      if (tint) L = L + (1 - L) * (1 - +attr(tint, 'val') / 100000); if (shade) L *= +attr(shade, 'val') / 100000;
      const rgb = rgbFromHsl(H, S, Math.max(0, Math.min(1, L))); h = '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase();
    }
    return { hex: h, explicit, el: c };
  }
  function readTheme(files, path) {
    const t = xml(files[path]), colors = {}, fonts = {};
    const cs = one(t, 'clrScheme');
    kids(cs).forEach((k) => { const c = colorOf(k, { colors: {} }); if (c) colors[k.localName] = c.hex; });
    const major = one(one(t, 'majorFont'), 'latin'), minor = one(one(t, 'minorFont'), 'latin');
    fonts.major = attr(major, 'typeface'); fonts.minor = attr(minor, 'typeface');
    return { colors, fonts };
  }

  /* ---------- shared tallies → file-level checks ---------- */
  function tally() { return { fonts: new Map(), colors: new Map(), skipped: new Set(), pictures: 0, refs: [] }; }
  const addFont = (T, f, where) => { const fam = familyOf(f); if (!fam || IGNORE_FONTS.test(fam)) return; const e = T.fonts.get(fam) || { n: 0, where: new Set() }; e.n++; if (where) e.where.add(where); T.fonts.set(fam, e); };
  const addColor = (T, h, where, ref) => { if (!/^#[0-9A-F]{6}$/.test(h)) return; const e = T.colors.get(h) || { n: 0, where: new Set() }; e.n++; if (where) e.where.add(where); T.colors.set(h, e); if (ref && ref.el) T.refs.push({ ...ref, hex: h, where }); };
  function fileChecks(T, kind) {
    const out = [], add = (status, title, text, link, linkText) => out.push({ status, title, text, link, linkText });
    const fams = [...T.fonts.entries()].sort((a, b) => b[1].n - a[1].n);
    if (fams.length) {
      const bad = fams.filter(([f]) => !/^(poppins|montserrat)$/i.test(f)), mont = fams.filter(([f]) => /^montserrat$/i.test(f));
      const list = (arr) => arr.map(([f, e]) => `${f}${e.where.size ? ` (${[...e.where].slice(0, 4).join(', ')}${e.where.size > 4 ? '…' : ''})` : ''}`).join('; ');
      if (bad.length) add('fail', 'Typefaces', `Fonts outside the brand typefaces are used: ${list(bad)}. Use Poppins for brand communications.${mont.length ? ` Montserrat is also used${mont[0][1].where.size ? ` on ${[...mont[0][1].where].slice(0, 4).join(', ')}` : ''}; it’s reserved for the platform interface.` : ''}`, G.type, '3.1 Typography');
      else if (mont.length) add('review', 'Typefaces', `Montserrat is used (${list(mont)}). Montserrat is reserved for the FranConnect platform interface; brand communications use Poppins.`, G.type, '3.1 Typography');
      else add('pass', 'Typefaces', `Only Poppins is used${kind === 'pdf' ? ' (fonts embedded in the PDF)' : ''}.`, G.type, '3.1 Typography');
    }
    if (!fams.length && kind === 'pdf') add('review', 'Typefaces', 'No embedded text fonts were found (the PDF may contain outlined text or only images), so typefaces could not be checked.', G.type, '3.1 Typography');
    if (T.colors.size && FC.checker && FC.checker.matchColor) {
      const rows = [...T.colors.entries()].map(([h, e]) => ({ h, e, m: FC.checker.matchColor(h) }));
      const off = rows.filter((r) => r.m.status === 'off'), near = rows.filter((r) => r.m.status === 'near');
      const fmt = (arr) => arr.slice(0, 6).map((r) => `${r.h}${r.m.status === 'near' ? ` (close to ${r.m.near.hex} ${r.m.near.name})` : ''}${r.e.where.size ? ` in ${[...r.e.where].slice(0, 3).join(', ')}` : ''}`).join('; ') + (arr.length > 6 ? ` and ${arr.length - 6} more` : '');
      if (off.length) add('fail', 'Color values in the file', `${off.length} of ${rows.length} color values defined in the file are not in the palette: ${fmt(off)}.`, G.pal, '2.1 Color palette');
      else if (near.length) add('review', 'Color values in the file', `${near.length} of ${rows.length} color values are close to, but not exactly, a palette color: ${fmt(near)}.`, G.pal, '2.1 Color palette');
      else add('pass', 'Color values in the file', `All ${rows.length} color values defined in the file are exact palette colors.`, G.pal, '2.1 Color palette');
    }
    if (T.skipped.size) add('review', 'Not fully checked', `Some content couldn’t be drawn here and was skipped: ${[...T.skipped].join(', ')}. For a complete visual check, export the file as PDF and check that too.`, null, null);
    return out;
  }

  /* ======================= PDF ======================= */
  async function readPDF(buf, onStep) {
    const lib = await pdfjs();
    const doc = await lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, useSystemFonts: false }).promise;
    const n = Math.min(doc.numPages, MAX_PAGES), pages = [], T = tally();
    for (let i = 1; i <= n; i++) {
      onStep && onStep(`Reading page ${i} of ${n}…`);
      const page = await doc.getPage(i), vp0 = page.getViewport({ scale: 1 });
      const sc = PAGE_PX / Math.max(vp0.width, vp0.height), vp = page.getViewport({ scale: sc });
      const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: g, viewport: vp }).promise;
      try {
        const tc = await page.getTextContent();
        const ids = new Set(tc.items.filter((it) => it.str && it.str.trim()).map((it) => it.fontName));
        ids.forEach((id) => { let nm = null; try { const o = page.commonObjs.get(id); nm = o && (o.name || o.loadedName); } catch (e) { nm = tc.styles[id] && tc.styles[id].fontFamily; } if (nm) addFont(T, nm, `p. ${i}`); });
      } catch (e) { /* text layer unavailable */ }
      let imgRects = [];
      try {
        const ops = await page.getOperatorList(), O = lib.OPS, st = []; let m = [1, 0, 0, 1, 0, 0];
        const mul = (a, b) => [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3], a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]];
        for (let j = 0; j < ops.fnArray.length; j++) {
          const fn = ops.fnArray[j], a = ops.argsArray[j];
          if (fn === O.save) st.push(m); else if (fn === O.restore) m = st.pop() || m;
          else if (fn === O.transform) m = mul(m, a);
          else if (fn === O.paintFormXObjectBegin) { st.push(m); if (a && a[0]) m = mul(m, a[0]); } else if (fn === O.paintFormXObjectEnd) m = st.pop() || m;
          else if (fn === O.paintImageXObject || fn === O.paintInlineImageXObject || fn === O.paintImageXObjectRepeat) {
            const M = mul(vp.transform, m), P = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([x, y]) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]]);
            const xs = P.map((q) => q[0]), ys = P.map((q) => q[1]);
            const r = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
            if (r.w > 4 && r.h > 4) imgRects.push(r);
          }
        }
      } catch (e) { imgRects = []; }
      pages.push({ label: `Page ${i}`, source: c, extra: [], imgRects });
    }
    const doc_ = fileChecks(T, 'pdf');
    if (doc.numPages > MAX_PAGES) doc_.push({ status: 'review', title: 'Pages checked', text: `Only the first ${MAX_PAGES} of ${doc.numPages} pages were checked.` });
    return { kind: 'PDF', pages, doc: doc_ };
  }

  /* ======================= PowerPoint (.pptx) ======================= */
  async function readPPTX(buf, onStep) {
    const files = await unzip(buf), T = tally();
    const pres = xml(files['ppt/presentation.xml']);
    if (!pres) throw new Error('This doesn’t look like a PowerPoint file.');
    const sz = one(pres, 'sldSz'), CX = +attr(sz, 'cx') || 12192000, CY = +attr(sz, 'cy') || 6858000;
    const W = PAGE_PX, H = Math.round(PAGE_PX * CY / CX), k = W / CX;
    const prel = rels(files, 'ppt/presentation.xml');
    const themePath = Object.values(prel).find((r) => /theme$/.test(r.type));
    const theme = readTheme(files, themePath ? themePath.target : 'ppt/theme/theme1.xml');
    const defText = one(pres, 'defaultTextStyle');
    const ids = all(pres, 'sldId').map((s) => prel[rAttr(s, 'id')]).filter(Boolean).map((r) => r.target);
    const pages = [], n = Math.min(ids.length, MAX_PAGES);
    for (let i = 0; i < n; i++) {
      onStep && onStep(`Reading slide ${i + 1} of ${n}…`);
      const sPath = ids[i], sRel = rels(files, sPath), sXml = part(files, sPath);
      const lPath = Object.values(sRel).find((r) => /slideLayout$/.test(r.type)); const layout = lPath ? { path: lPath.target, x: part(files, lPath.target), rel: rels(files, lPath.target) } : null;
      const mPath = layout && Object.values(layout.rel).find((r) => /slideMaster$/.test(r.type)); const master = mPath ? { path: mPath.target, x: part(files, mPath.target), rel: rels(files, mPath.target) } : null;
      const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
      const where = `slide ${i + 1}`, pics = [];
      // background: slide → layout → master
      let bgDone = false;
      for (const prt of [{ x: sXml, rel: sRel }, layout, master]) {
        if (!prt || bgDone) continue;
        const bg = one(prt.x, 'bg'); if (!bg) continue;
        const pr = kid(bg, 'bgPr'), ref = kid(bg, 'bgRef');
        const fill = pr && kids(pr).find((x) => /Fill$/.test(x.localName));
        if (fill && fill.localName === 'solidFill') { const col = colorOf(fill, theme); if (col) { g.fillStyle = col.hex; g.fillRect(0, 0, W, H); addColor(T, col.hex, where, { el: col.el }); bgDone = true; } }
        else if (fill && fill.localName === 'gradFill') { const gs = all(fill, 'gs'); const gr = g.createLinearGradient(0, 0, W, H); gs.forEach((s) => { const col = colorOf(s, theme); if (col) { gr.addColorStop(Math.min(1, +attr(s, 'pos') / 100000), col.hex); addColor(T, col.hex, where, { el: col.el }); } }); g.fillStyle = gr; g.fillRect(0, 0, W, H); bgDone = true; }
        else if (fill && fill.localName === 'blipFill') { const id = rAttr(one(fill, 'blip'), 'embed'); const t = id && prt.rel[id]; const im = t && await loadImg(files, t.target); if (im) { g.drawImage(im, 0, 0, W, H); bgDone = true; } }
        else if (ref) { const col = colorOf(ref, theme); if (col) { g.fillStyle = col.hex; g.fillRect(0, 0, W, H); bgDone = true; } }
      }
      if (!bgDone) { g.fillStyle = theme.colors.lt1 || '#FFFFFF'; g.fillRect(0, 0, W, H); }
      // placeholder geometry inherited from layout/master
      const phLayout = phIndex(layout && layout.x), phMaster = phIndex(master && master.x);
      const masterTx = one(master && master.x, 'txStyles');
      const showMaster = attr(one(sXml, 'sld'), 'showMasterSp') !== '0' && attr(one(layout && layout.x, 'sldLayout'), 'showMasterSp') !== '0';
      const shapes = [];
      const ctx = { g, k, theme, files, T, where, pics, shapes, phLayout, phMaster, masterTx, defText };
      if (master && showMaster) await drawTree(one(master.x, 'spTree'), { ...ctx, rel: master.rel, partPath: master.path, skipPh: true }, null);
      if (layout) await drawTree(one(layout.x, 'spTree'), { ...ctx, rel: layout.rel, partPath: layout.path, skipPh: true }, null);
      await drawTree(one(sXml, 'spTree'), { ...ctx, rel: sRel, partPath: sPath, skipPh: false }, null);
      // pictures scaled out of proportion / rotated
      const extra = [];
      pics.forEach((p) => { if (Math.abs(p.dev) > 0.05) extra.push({ status: 'review', title: 'Stretched picture', text: `A picture on this slide (${p.name}) is scaled out of proportion by ${Math.round(Math.abs(p.dev) * 100)}% ${p.dev > 0 ? 'wider' : 'narrower'} than the original. If it’s the logo, scale it proportionally.`, link: G.bad, linkText: '1.5 Incorrect usage', pic: p }); });
      pages.push({ label: `Slide ${i + 1}`, source: c, extra, pics, shapes, slidePath: sPath, pxToEmu: 1 / k });
    }
    const doc = fileChecks(T, 'pptx');
    if (ids.length > MAX_PAGES) doc.push({ status: 'review', title: 'Slides checked', text: `Only the first ${MAX_PAGES} of ${ids.length} slides were checked.` });
    doc.push({ status: 'note', title: 'How slides are checked', text: 'Slides are drawn from the file’s backgrounds, shapes, pictures and text to check them. Charts, tables, SmartArt and effects aren’t drawn, and text layout is approximate. Export to PDF for the most accurate visual check.' });
    return { kind: 'PowerPoint', key: 'pptx', pages, doc, files, refs: T.refs, colors: T.colors };
  }

  /* placeholders: slide → layout (by idx, then type) → master (by type) */
  const phType = (ph) => attr(ph, 'type') || 'body';
  function phIndex(x) {
    const m = { idx: {}, type: {} };
    all(x, 'sp').forEach((sp) => { const ph = one(kid(sp, 'nvSpPr'), 'ph'); if (!ph) return; const i = attr(ph, 'idx'); if (i && !m.idx[i]) m.idx[i] = sp; if (!m.type[phType(ph)]) m.type[phType(ph)] = sp; });
    return m;
  }
  function phLayoutSp(ctx, ph) { if (!ph) return null; const i = attr(ph, 'idx'); return (i && ctx.phLayout.idx[i]) || ctx.phLayout.type[phType(ph)] || null; }
  function phMasterSp(ctx, ph) { if (!ph) return null; const t = phType(ph), mt = t === 'ctrTitle' ? 'title' : ['subTitle', 'obj', 'body'].includes(t) ? 'body' : t; return ctx.phMaster.type[mt] || ctx.phMaster.type[t] || null; }

  function xfrmOf(xf, tr, k) {
    const off = kid(xf, 'off'), ext = kid(xf, 'ext');
    if (!off || !ext) return null;
    let x = +attr(off, 'x'), y = +attr(off, 'y'), w = +attr(ext, 'cx'), h = +attr(ext, 'cy');
    if (tr) { x = tr.ox + (x - tr.cx) * tr.sx; y = tr.oy + (y - tr.cy) * tr.sy; w *= tr.sx; h *= tr.sy; }
    return { x: x * k, y: y * k, w: w * k, h: h * k, rot: (+attr(xf, 'rot') || 0) / 60000, flipH: attr(xf, 'flipH') === '1', flipV: attr(xf, 'flipV') === '1' };
  }
  async function drawTree(tree, ctx, tr) {
    if (!tree) return;
    for (const el of kids(tree)) {
      const ln = el.localName;
      if (ln === 'grpSp') {
        const xf = one(kid(el, 'grpSpPr'), 'xfrm'); let t2 = tr;
        if (xf) { const off = kid(xf, 'off'), ext = kid(xf, 'ext'), co = kid(xf, 'chOff'), ce = kid(xf, 'chExt');
          if (off && ext && co && ce && +attr(ext, 'cx') && +attr(ce, 'cx') && +attr(ext, 'cy') && +attr(ce, 'cy')) { const sx = (+attr(ext, 'cx') / (+attr(ce, 'cx') || 1)), sy = (+attr(ext, 'cy') / (+attr(ce, 'cy') || 1)); const base = { ox: +attr(off, 'x'), oy: +attr(off, 'y'), cx: +attr(co, 'x'), cy: +attr(co, 'y'), sx, sy };
            t2 = tr ? { ox: tr.ox + (base.ox - tr.cx) * tr.sx, oy: tr.oy + (base.oy - tr.cy) * tr.sy, cx: base.cx, cy: base.cy, sx: sx * tr.sx, sy: sy * tr.sy } : base; } }
        const g0 = ctx.shapes.length;
        await drawTree(el, ctx, t2);
        let gb = xf && xfrmOf(xf, tr, ctx.k);
        if (!gb || !gb.w || !gb.h) { const ch = ctx.shapes.slice(g0); if (ch.length) { const x0 = Math.min(...ch.map((q) => q.x)), y0 = Math.min(...ch.map((q) => q.y)), x1 = Math.max(...ch.map((q) => q.x + q.w)), y1 = Math.max(...ch.map((q) => q.y + q.h)); gb = { x: x0, y: y0, w: x1 - x0, h: y1 - y0, rot: 0 }; } }
        if (gb && gb.w && gb.h) ctx.shapes.push({ el, kind: 'group', part: ctx.partPath, ...gb });
      } else if (ln === 'sp' || ln === 'cxnSp') await drawShape(el, ctx, tr);
      else if (ln === 'pic') await drawPic(el, ctx, tr);
      else if (ln === 'graphicFrame') ctx.T.skipped.add('charts or tables');
      else if (ln === 'AlternateContent') { const ch = kid(el, 'Choice') || kid(el, 'Fallback'); if (ch) await drawTree(ch, ctx, tr); }
    }
  }
  function withXfrm(g, b, fn) {
    g.save(); g.translate(b.x + b.w / 2, b.y + b.h / 2); if (b.rot) g.rotate(b.rot * Math.PI / 180); g.scale(b.flipH ? -1 : 1, b.flipV ? -1 : 1);
    fn(-b.w / 2, -b.h / 2); g.restore();
  }
  async function drawShape(sp, ctx, tr) {
    const { g, theme, T, where, k } = ctx;
    const ph = one(kid(sp, 'nvSpPr'), 'ph');
    if (ph && ctx.skipPh) return;
    const spPr = kid(sp, 'spPr');
    let xf = one(spPr, 'xfrm');
    const lSp = phLayoutSp(ctx, ph), mSp = phMasterSp(ctx, ph);
    if (!xf && ph) xf = one(kid(lSp, 'spPr'), 'xfrm') || one(kid(mSp, 'spPr'), 'xfrm');
    const b = xf && xfrmOf(xf, tr, k); if (!b) return;
    ctx.shapes.push({ el: sp, kind: 'shape', part: ctx.partPath, ...b });
    const geom = attr(one(spPr, 'prstGeom'), 'prst') || (one(spPr, 'custGeom') ? 'custom' : 'rect');
    const fillEl = kids(spPr).find((x) => ['solidFill', 'gradFill', 'noFill', 'blipFill'].includes(x.localName));
    let fill = null;
    if (fillEl && fillEl.localName === 'solidFill') fill = colorOf(fillEl, theme);
    else if (fillEl && fillEl.localName === 'gradFill') fill = colorOf(one(fillEl, 'gs'), theme);
    else if (!fillEl) { const fr = one(kid(sp, 'style'), 'fillRef'); if (fr && attr(fr, 'idx') !== '0') fill = colorOf(fr, theme); }
    const lnEl = kid(spPr, 'ln'); let stroke = lnEl && !kid(lnEl, 'noFill') ? colorOf(kid(lnEl, 'solidFill'), theme) : null;
    if (fill) addColor(T, fill.hex, where, { el: fill.el }); if (stroke) addColor(T, stroke.hex, where, { el: stroke.el });
    const cust = geom === 'custom' ? one(spPr, 'custGeom') : null;
    withXfrm(g, b, (x, y) => {
      if (cust) { all(cust, 'path').forEach((pth) => { g.beginPath(); custPath(g, pth, x, y, b.w, b.h); if (fill && attr(pth, 'fill') !== 'none') { g.fillStyle = fill.hex; g.fill(); } if (stroke && attr(pth, 'stroke') !== '0') { g.strokeStyle = stroke.hex; g.lineWidth = Math.max(1, (+attr(lnEl, 'w') || 12700) * k); g.stroke(); } }); return; }
      if (fill) { g.fillStyle = fill.hex; g.beginPath(); shapePath(g, geom, x, y, b.w, b.h); g.fill(); }
      if (stroke) { g.strokeStyle = stroke.hex; g.lineWidth = Math.max(1, (+attr(lnEl, 'w') || 12700) * k); g.beginPath(); shapePath(g, geom, x, y, b.w, b.h); g.stroke(); }
    });
    const body = kid(sp, 'txBody'); if (body) drawText(body, b, ctx, ph, lSp, mSp);
  }
  function custPath(g, pth, x, y, w, h) {
    const pw = +attr(pth, 'w') || 1, ph = +attr(pth, 'h') || 1, sx = w / pw, sy = h / ph;
    let cx = 0, cy = 0;
    const P = (pt) => [x + (+attr(pt, 'x')) * sx, y + (+attr(pt, 'y')) * sy];
    for (const c of kids(pth)) {
      const pts = kids(c, 'pt');
      if (c.localName === 'moveTo') { const [a, b] = P(pts[0]); g.moveTo(a, b); cx = a; cy = b; }
      else if (c.localName === 'lnTo') { const [a, b] = P(pts[0]); g.lineTo(a, b); cx = a; cy = b; }
      else if (c.localName === 'cubicBezTo') { const [a, b] = P(pts[0]), [c2, d] = P(pts[1]), [e, f] = P(pts[2]); g.bezierCurveTo(a, b, c2, d, e, f); cx = e; cy = f; }
      else if (c.localName === 'quadBezTo') { const [a, b] = P(pts[0]), [e, f] = P(pts[1]); g.quadraticCurveTo(a, b, e, f); cx = e; cy = f; }
      else if (c.localName === 'arcTo') {
        const wR = (+attr(c, 'wR')) * sx, hR = (+attr(c, 'hR')) * sy, st = (+attr(c, 'stAng')) / 60000 * Math.PI / 180, sw = (+attr(c, 'swAng')) / 60000 * Math.PI / 180;
        const ox = cx - wR * Math.cos(st), oy = cy - hR * Math.sin(st);
        g.ellipse(ox, oy, Math.max(0, wR), Math.max(0, hR), 0, st, st + sw, sw < 0);
        cx = ox + wR * Math.cos(st + sw); cy = oy + hR * Math.sin(st + sw);
      } else if (c.localName === 'close') g.closePath();
    }
  }
  function shapePath(g, geom, x, y, w, h) {
    if (geom === 'ellipse') g.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
    else if (geom === 'roundRect') { const r = Math.min(w, h) * 0.16; g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); }
    else if (geom === 'line' || geom.startsWith('straightConnector')) { g.moveTo(x, y); g.lineTo(x + w, y + h); }
    else g.rect(x, y, w, h);
  }
  function drawText(body, b, ctx, ph, lSp, mSp) {
    const { g, theme, T, where, k } = ctx;
    const t = ph ? phType(ph) : null, titleLike = t === 'title' || t === 'ctrTitle';
    const mStyle = !ph ? kid(ctx.masterTx, 'otherStyle') : titleLike ? kid(ctx.masterTx, 'titleStyle') : ['body', 'subTitle', 'obj'].includes(t) ? kid(ctx.masterTx, 'bodyStyle') : kid(ctx.masterTx, 'otherStyle');
    const chain = [kid(body, 'lstStyle'), kid(kid(lSp, 'txBody'), 'lstStyle'), kid(kid(mSp, 'txBody'), 'lstStyle'), mStyle, ctx.defText].filter(Boolean);
    const inherit = (rp, lvl, get) => { let v = rp ? get(rp) : null; if (v) return v; for (const lst of chain) { const lp = kid(lst, `lvl${lvl}pPr`), d = lp && kid(lp, 'defRPr'); v = d ? get(d) : null; if (v) return v; } return null; };
    const getLatin = (e) => attr(kid(e, 'latin'), 'typeface'), getSz = (e) => attr(e, 'sz'), getB = (e) => attr(e, 'b'), getFill = (e) => kid(e, 'solidFill');
    const bp = kid(body, 'bodyPr'), lI = (+attr(bp, 'lIns') || 91440) * k, tI = (+attr(bp, 'tIns') || 45720) * k, rI = (+attr(bp, 'rIns') || 91440) * k;
    const anchor = attr(bp, 'anchor') || 't';
    const isTitle = titleLike;
    const lines = [];
    for (const p of kids(body, 'p')) {
      const algn = attr(kid(p, 'pPr'), 'algn') || 'l', lvl = (+attr(kid(p, 'pPr'), 'lvl') || 0) + 1;
      const runs = kids(p).filter((x) => x.localName === 'r' || x.localName === 'fld');
      if (!runs.length) { lines.push({ gap: (isTitle ? 40 : 18) * 1.2 * k * 12700 }); continue; }
      let line = { algn, segs: [], size: 0 };
      for (const r of runs) {
        const rp = kid(r, 'rPr'), txt = (kid(r, 't') || {}).textContent || '';
        const size = (+inherit(rp, lvl, getSz) || (isTitle ? 4400 : 1800)) / 100 * 12700 * k;
        const latin = inherit(rp, lvl, getLatin);
        const face = latin === '+mj-lt' ? theme.fonts.major : latin === '+mn-lt' ? theme.fonts.minor : latin || (isTitle ? theme.fonts.major : theme.fonts.minor);
        if (face && txt.trim()) addFont(T, face, where);   // only fonts of text that is actually on the slide
        const ownFill = (rp && getFill(rp)) || (() => { const l0 = kid(body, 'lstStyle'), lp = l0 && kid(l0, `lvl${lvl}pPr`), d0 = lp && kid(lp, 'defRPr'); return d0 && getFill(d0); })();
        const col = colorOf(inherit(rp, lvl, getFill), theme); if (col && ownFill && txt.trim()) addColor(T, col.hex, where, { el: col.el }); // only colors set on the content itself, not inherited from the template
        const fam = familyOf(face || 'Poppins'), bold = inherit(rp, lvl, getB) === '1';
        const font = `${attr(rp, 'i') === '1' ? 'italic ' : ''}${bold ? 700 : 400} ${size}px "${fam}", Poppins, sans-serif`;
        // word wrap inside the shape
        const words = txt.split(/(\s+)/);
        for (const wd of words) {
          g.font = font; const w = g.measureText(wd).width, used = line.segs.reduce((a, s) => a + s.w, 0);
          if (used + w > b.w - lI - rI && line.segs.length && wd.trim()) { lines.push(line); line = { algn, segs: [], size: 0 }; }
          if (!line.segs.length && !wd.trim()) continue;
          line.segs.push({ t: wd, font, w, color: (col && col.hex) || theme.colors.dk1 || '#000000' }); line.size = Math.max(line.size, size);
        }
      }
      lines.push(line);
    }
    const total = lines.reduce((a, l) => a + (l.gap || l.size * 1.2), 0);
    let y = b.y + tI + (anchor === 'ctr' ? Math.max(0, (b.h - total) / 2 - tI) : anchor === 'b' ? Math.max(0, b.h - total - 2 * tI) : 0);
    g.save(); g.textBaseline = 'alphabetic';
    for (const l of lines) {
      if (l.gap) { y += l.gap; continue; }
      y += l.size;
      const width = l.segs.reduce((a, s) => a + s.w, 0);
      let x = l.algn === 'ctr' ? b.x + (b.w - width) / 2 : l.algn === 'r' ? b.x + b.w - rI - width : b.x + lI;
      for (const s of l.segs) { g.font = s.font; g.fillStyle = s.color; g.fillText(s.t, x, y); x += s.w; }
      y += l.size * 0.2;
    }
    g.restore();
  }
  async function drawPic(pic, ctx, tr) {
    const { g, files, T, k, pics } = ctx;
    const blip = one(kid(pic, 'blipFill'), 'blip'), id = rAttr(blip, 'embed'), t = id && ctx.rel[id];
    const b = xfrmOf(one(kid(pic, 'spPr'), 'xfrm'), tr, k);
    if (!t || !b) return;
    const ext = t.target.split('.').pop().toLowerCase();
    if (!MIME[ext]) { T.skipped.add(`${ext.toUpperCase()} images`); return; }
    const im = await loadImg(files, t.target); if (!im) return;
    T.pictures++;
    const sr = one(kid(pic, 'blipFill'), 'srcRect'), cr = (n) => (+attr(sr, n) || 0) / 100000;
    const sx = im.naturalWidth * cr('l'), sy = im.naturalHeight * cr('t'), sw = im.naturalWidth * (1 - cr('l') - cr('r')), sh = im.naturalHeight * (1 - cr('t') - cr('b'));
    withXfrm(g, b, (x, y) => { g.drawImage(im, sx, sy, sw, sh, x, y, b.w, b.h); });
    const name = attr(one(kid(pic, 'nvPicPr'), 'cNvPr'), 'name') || 'picture';
    pics.push({ x: b.x, y: b.y, w: b.w, h: b.h, rot: b.rot, dev: (b.w / b.h) / (sw / sh) - 1, name, flip: b.flipH || b.flipV, el: pic, part: ctx.partPath, media: t.target, ratio: sw / sh, fmt: 'pptx' });
  }

  /* ======================= Word (.docx) ======================= */
  async function readDOCX(buf, onStep) {
    const files = await unzip(buf), T = tally();
    const main = 'word/document.xml', d = part(files, main);
    if (!d) throw new Error('This doesn’t look like a Word file.');
    const themeRel = Object.values(rels(files, main)).find((r) => /theme$/.test(r.type));
    const theme = themeRel ? readTheme(files, themeRel.target) : { colors: {}, fonts: {} };
    const themeFont = (v) => (/major/i.test(v) ? theme.fonts.major : theme.fonts.minor);
    const pageBg = attr(one(d, 'background'), 'w:color');
    const bgHex = pageBg && pageBg !== 'auto' ? hex(pageBg) : '#FFFFFF';
    const parts = [{ path: main, label: 'body' }];
    Object.values(rels(files, main)).forEach((r) => { if (/header$/.test(r.type)) parts.push({ path: r.target, label: 'header' }); if (/footer$/.test(r.type)) parts.push({ path: r.target, label: 'footer' }); });
    // fonts: resolved per run of visible text (run → character style → paragraph style → document defaults → theme)
    const styles = xml(files['word/styles.xml']), smap = {};
    all(styles, 'style').forEach((st) => { smap[attr(st, 'w:styleId')] = st; });
    const defPara = all(styles, 'style').find((st) => attr(st, 'w:type') === 'paragraph' && attr(st, 'w:default') === '1');
    const rf = (el) => { if (!el) return null; const a = attr(el, 'w:ascii') || attr(el, 'w:hAnsi'); if (a) return a; const th = attr(el, 'w:asciiTheme') || attr(el, 'w:hAnsiTheme'); return th ? themeFont(th) : null; };
    const styleFont = (id, depth = 0) => { const st = id && smap[id]; if (!st || depth > 12) return null; return rf(kid(kid(st, 'rPr'), 'rFonts')) || styleFont(attr(kid(st, 'basedOn'), 'w:val'), depth + 1); };
    const docDefault = rf(one(one(one(styles, 'docDefaults'), 'rPrDefault'), 'rFonts')) || theme.fonts.minor;
    const paraOf = (r) => { let e = r.parentNode; while (e && e.localName !== 'p') e = e.parentNode; return e; };
    const fontsFrom = (x, where) => all(x, 'r').forEach((r) => {
      if (r.parentNode && r.parentNode.namespaceURI && /drawingml/.test(r.parentNode.namespaceURI)) return;
      const txt = kids(r, 't').map((t) => t.textContent).join(''); if (!txt.trim()) return;
      const rp = kid(r, 'rPr'), p = paraOf(r), pStyle = attr(kid(kid(p, 'pPr'), 'pStyle'), 'w:val') || attr(defPara, 'w:styleId');
      const f = rf(kid(rp, 'rFonts')) || styleFont(attr(kid(rp, 'rStyle'), 'w:val')) || styleFont(pStyle) || docDefault;
      if (f) addFont(T, f, where);
      const ce = kid(rp, 'color'), c = attr(ce, 'w:val'); if (c && c !== 'auto' && /^[0-9A-Fa-f]{6}$/.test(c)) addColor(T, hex(c), where, { el: ce, attr: 'w:val', word: true });
    });
    const colorsFrom = (x, where) => { all(x, 'shd').forEach((c) => { const v = attr(c, 'w:fill'); if (v && v !== 'auto' && /^[0-9A-Fa-f]{6}$/.test(v)) addColor(T, hex(v), where, { el: c, attr: 'w:fill', word: true }); }); all(x, 'srgbClr').forEach((c) => { if (c.closest && c.closest('pic, blipFill')) return; addColor(T, hex(attr(c, 'val')), where, { el: c }); }); };
    const pages = []; let n = 0;
    for (const prt of parts) {
      const x = prt.path === main ? d : part(files, prt.path); if (!x) continue;
      fontsFrom(x, prt.label); colorsFrom(x, prt.label);
      const rel = rels(files, prt.path);
      for (const dr of all(x, 'drawing')) {
        const blip = one(dr, 'blip'), id = rAttr(blip, 'embed'), t = id && rel[id]; if (!t) continue;
        const ext = t.target.split('.').pop().toLowerCase(); if (!MIME[ext]) { T.skipped.add(`${ext.toUpperCase()} images`); continue; }
        const im = await loadImg(files, t.target); if (!im) continue;
        if (++n > MAX_PAGES) break;
        onStep && onStep(`Reading image ${n}…`);
        const e = one(dr, 'extent'), cx = +attr(e, 'cx') || im.naturalWidth * 9525, cy = +attr(e, 'cy') || im.naturalHeight * 9525;
        const sr = one(dr, 'srcRect'), cr = (k) => (+attr(sr, k) || 0) / 100000;
        const sw = im.naturalWidth * (1 - cr('l') - cr('r')), sh = im.naturalHeight * (1 - cr('t') - cr('b'));
        const rot = (+attr(one(dr, 'xfrm'), 'rot') || 0) / 60000;
        // place the image as it appears (its size on the page) on the page color, with room around it
        const pw = Math.min(1400, Math.max(400, cx / 9525 * 1.6)), sc = pw / (cx / 9525 * 1.6), w = cx / 9525 * sc, h = cy / 9525 * sc;
        const pad = Math.max(h * 0.9, 40);
        const c = document.createElement('canvas'); c.width = Math.round(w + 2 * pad); c.height = Math.round(h + 2 * pad);
        const g = c.getContext('2d'); g.fillStyle = bgHex; g.fillRect(0, 0, c.width, c.height);
        g.save(); g.translate(c.width / 2, c.height / 2); g.rotate(rot * Math.PI / 180); g.drawImage(im, im.naturalWidth * cr('l'), im.naturalHeight * cr('t'), sw, sh, -w / 2, -h / 2, w, h); g.restore();
        const dev = (cx / cy) / (sw / sh) - 1, name = attr(one(dr, 'docPr'), 'name') || `Image ${n}`;
        const extra = []; if (Math.abs(dev) > 0.05) extra.push({ status: 'review', title: 'Stretched picture', text: `This picture (${name}) is scaled out of proportion by ${Math.round(Math.abs(dev) * 100)}% ${dev > 0 ? 'wider' : 'narrower'} than the original. If it’s the logo, scale it proportionally.`, link: G.bad, linkText: '1.5 Incorrect usage' });
        pages.push({ label: `Image ${n} · ${prt.label}`, source: c, extra, pics: [{ x: pad, y: pad, w, h, rot, dev, name, el: dr, part: prt.path, media: t.target, ratio: sw / sh, fmt: 'docx' }], note: 'Word pages are checked image by image, placed on the page color at their size in the document.' });
        T.pictures++;
      }
      if (all(x, 'pict').length || all(x, 'imagedata').length) T.skipped.add('older (VML) pictures');
    }
    const doc = fileChecks(T, 'docx');
    if (!pages.length) doc.push({ status: 'review', title: 'Logo', text: 'No pictures were found in this document, so there was no logo to check. Fonts and colors were still checked.' });
    doc.push({ status: 'note', title: 'How Word files are checked', text: 'Fonts and colors are read directly from the document. Each picture (body, headers and footers) is checked on the page color at the size it has in the document. Export to PDF to check whole pages.' });
    return { kind: 'Word', key: 'docx', pages, doc, files, refs: T.refs, colors: T.colors };
  }

  /* ======================= Fix .pptx / .docx ======================= */
  const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main', NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', NS_PR = 'http://schemas.openxmlformats.org/package/2006/relationships', NS_CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
  const logoRatio = (key) => { const m = FC_ASSETS.logos[key].match(/viewBox="0 0 ([\d.]+) ([\d.]+)"/); return m[1] / m[2]; };
  async function logoPng(key) {
    const src = FC_ASSETS.logos[key], r = logoRatio(key), W = 1600, H = Math.round(W / r);
    const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(new Blob([src], { type: 'image/svg+xml' })); });
    const c = document.createElement('canvas'); c.width = W; c.height = H; c.getContext('2d').drawImage(im, 0, 0, W, H);
    const blob = await new Promise((res) => c.toBlob(res, 'image/png'));
    return new Uint8Array(await blob.arrayBuffer());
  }
  function relTarget(fromPart, to) { const a = dirOf(fromPart).split('/').filter(Boolean), b = to.split('/'); let i = 0; while (i < a.length && a[i] === b[i]) i++; return '../'.repeat(a.length - i) + b.slice(i).join('/'); }
  async function fixFile(res, plan) {
    const files = res.files, dirty = new Set(), enc = new TextEncoder(), log = { colors: 0, logos: 0, geometry: 0 };
    // colors → nearest official color
    const done = new Set();
    for (const c of plan.colors) {
      const el = c.ref.el; if (done.has(el) || !el.parentNode) continue; done.add(el);
      const d = el.ownerDocument;
      if (c.ref.word) { el.setAttribute(c.ref.attr, c.to.slice(1)); ['w:themeColor', 'w:themeShade', 'w:themeTint', 'w:themeFill', 'w:themeFillShade', 'w:themeFillTint'].forEach((a) => el.removeAttribute(a)); }
      else if (el.localName === 'srgbClr' && !el.children.length) el.setAttribute('val', c.to.slice(1));
      else { const n = d.createElementNS(NS_A, (el.prefix ? el.prefix + ':' : 'a:') + 'srgbClr'); n.setAttribute('val', c.to.slice(1)); const alpha = kids(el, 'alpha')[0]; if (alpha) n.appendChild(alpha.cloneNode(true)); el.parentNode.replaceChild(n, el); }
      dirty.add(PATHS.get(d)); log.colors++;
    }
    // logos → official artwork, original proportions, level
    const media = {}; let rid = 0;
    for (const V of plan.vectors || []) {   // logo drawn with shapes → official picture in the same place
      const el = V.el, d = el.ownerDocument, partPath = V.part; if (!el.parentNode) continue;
      const key = V.version === 'white' ? 'logo-white' : 'logo-primary', mp = `ppt/media/franconnect-${key}-official.png`;
      if (!media[mp]) { files[mp] = await logoPng(key); media[mp] = true; }
      const rp = relsPath(partPath); let rd = part(files, rp);
      if (!rd) { rd = new DOMParser().parseFromString('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="' + NS_PR + '"/>', 'application/xml'); DOCS.set(rp, rd); PATHS.set(rd, rp); }
      const id = 'rIdFC' + (++rid) + Date.now().toString(36);
      const rel = rd.createElementNS(NS_PR, 'Relationship'); rel.setAttribute('Id', id); rel.setAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'); rel.setAttribute('Target', relTarget(partPath, mp)); rd.documentElement.appendChild(rel); dirty.add(rp);
      const ids = all(d, 'cNvPr').map((x) => +attr(x, 'id') || 0), nid = Math.max(1, ...ids) + 1, ratio = logoRatio(key);
      const cy = Math.round(V.emu.h), cx = Math.round(cy * ratio), x = Math.round(V.emu.x + (V.emu.w - cx) / 2), y = Math.round(V.emu.y);
      const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
      const frag = new DOMParser().parseFromString(`<p:pic xmlns:p="${NS_P}" xmlns:a="${NS_A}" xmlns:r="${NS_R}"><p:nvPicPr><p:cNvPr id="${nid}" name="FranConnect logo (official)"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr><a:xfrm><a:off x="${x}" y="${y}"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`, 'application/xml').documentElement;
      const tree = one(d, 'spTree'); tree.appendChild(d.importNode(frag, true)); el.remove();
      dirty.add(PATHS.get(d)); log.logos++;
    }
    for (const L of plan.logos) {
      const pic = L.pic, el = pic.el, d = el.ownerDocument, partPath = pic.part; if (!el.parentNode) continue;
      let ratio = pic.ratio;
      if (L.version) {
        const key = L.version === 'white' ? 'logo-white' : 'logo-primary';
        const mp = (res.key === 'pptx' ? 'ppt/media/' : 'word/media/') + `franconnect-${key}-official.png`;
        if (!media[mp]) { files[mp] = await logoPng(key); media[mp] = true; }
        const rp = relsPath(partPath); let rd = part(files, rp);
        if (!rd) { rd = new DOMParser().parseFromString('<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="' + NS_PR + '"/>', 'application/xml'); DOCS.set(rp, rd); PATHS.set(rd, rp); }
        const id = 'rIdFC' + (++rid) + Date.now().toString(36);
        const rel = rd.createElementNS(NS_PR, 'Relationship'); rel.setAttribute('Id', id); rel.setAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'); rel.setAttribute('Target', relTarget(partPath, mp));
        rd.documentElement.appendChild(rel); dirty.add(rp);
        const blip = one(el, 'blip'); blip.setAttributeNS(NS_R, 'r:embed', id); kids(blip, 'extLst').forEach((x) => x.remove());
        all(el, 'srcRect').forEach((x) => x.remove());
        ratio = logoRatio(key); log.logos++;
      }
      // geometry: keep height and center, restore proportions, remove rotation / mirroring
      const xf = res.key === 'pptx' ? one(kid(el, 'spPr'), 'xfrm') : one(el, 'xfrm');
      const ext = xf && kid(xf, 'ext'), off = xf && kid(xf, 'off');
      if (ext) {
        const cx = +attr(ext, 'cx'), cy = +attr(ext, 'cy'), ncx = Math.round(cy * ratio);
        ext.setAttribute('cx', ncx); if (off && res.key === 'pptx') off.setAttribute('x', Math.round(+attr(off, 'x') + (cx - ncx) / 2));
        if (res.key === 'docx') { const we = one(el, 'extent'); if (we) we.setAttribute('cx', ncx); }
        ['rot', 'flipH', 'flipV'].forEach((a) => xf.removeAttribute(a)); log.geometry++;
      }
      dirty.add(PATHS.get(d));
    }
    if (Object.keys(media).length) { // make sure PNG is a known content type
      const ct = part(files, '[Content_Types].xml');
      if (ct && !all(ct, 'Default').some((x) => (attr(x, 'Extension') || '').toLowerCase() === 'png')) { const e = ct.createElementNS(NS_CT, 'Default'); e.setAttribute('Extension', 'png'); e.setAttribute('ContentType', 'image/png'); ct.documentElement.insertBefore(e, ct.documentElement.firstChild); dirty.add('[Content_Types].xml'); }
    }
    const ser = new XMLSerializer();
    dirty.forEach((pth) => { const d = DOCS.get(pth); if (d) files[pth] = enc.encode(ser.serializeToString(d)); });
    await script('assets/vendor/fflate.min.js');
    const out = window.fflate.zipSync(files, { level: 6 });
    return { bytes: out, log };
  }

  /* ======================= Links ======================= */
  function linkAdvice(url) {
    let host = ''; try { host = new URL(url).hostname; } catch (e) { host = ''; }
    if (/docs\.google\.com|drive\.google\.com/.test(host)) return 'For Google Slides or Docs, open the file and use <b>File → Download → PDF document</b> (or .pptx / .docx), then add the downloaded file here.';
    if (/canva\.com/.test(host)) return 'In Canva, use <b>Share → Download</b> and choose PDF or PNG, then add the file here.';
    if (/figma\.com/.test(host)) return 'In Figma, select the frame and use <b>Export</b> (PNG or PDF), then add the file here.';
    if (/sharepoint\.com|onedrive|1drv\.ms|office\.com/.test(host)) return 'For PowerPoint or Word online, use <b>File → Download a copy</b> (or Export → PDF), then add the file here.';
    return 'For a web page, take a screenshot (<b>Windows:</b> Win + Shift + S · <b>Mac:</b> ⌘ + Shift + 4) and paste it here with <b>Ctrl/⌘ + V</b>, or save it as an image and add it.';
  }
  /* public web pages: a screenshot from a free service (the link is sent to it); only usable if the service allows reading the pixels */
  const SHOTS = [
    (u, n) => `https://s0.wp.com/mshots/v1/${encodeURIComponent(u)}?w=1440&h=900&r=${n}`,
    (u, n) => `https://image.thum.io/get/width/1440/crop/900/noanimate/${u}${n ? '#' + n : ''}`
  ];
  function corsImage(src, ms) {
    return new Promise((res) => {
      const i = new Image(); let done = false; const end = (v) => { if (!done) { done = true; res(v); } };
      i.crossOrigin = 'anonymous'; i.referrerPolicy = 'no-referrer';
      i.onload = () => { try { const c = document.createElement('canvas'); c.width = 4; c.height = 4; const g = c.getContext('2d'); g.drawImage(i, 0, 0, 4, 4); g.getImageData(0, 0, 1, 1); end(i); } catch (e) { end(null); } };
      i.onerror = () => end(null); setTimeout(() => end(null), ms); i.src = src;
    });
  }
  async function screenshot(url, onStep) {
    for (const mk of SHOTS) {
      for (let n = 0; n < 6; n++) {
        onStep && onStep(`Taking a screenshot of the page… ${n ? '(the service is still preparing it)' : ''}`);
        const im = await corsImage(mk(url, n), 15000);
        if (!im) break;                                  // blocked or failed → try the next service
        if (im.naturalWidth >= 1000) return im;          // real capture (placeholders are small)
        await new Promise((r) => setTimeout(r, 3500));   // placeholder while the service renders the page
      }
    }
    return null;
  }
  async function readLink(url, onStep) {
    let u; try { u = new URL(url.trim()); } catch (e) { return { error: 'That doesn’t look like a valid link. It should start with https://' }; }
    if (!/^https?:$/.test(u.protocol)) return { error: 'Only http and https links can be checked.' };
    try {
      const ctl = new AbortController(), to = setTimeout(() => ctl.abort(), 9000);
      const r = await fetch(u.href, { mode: 'cors', signal: ctl.signal }); clearTimeout(to);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const type = (r.headers.get('content-type') || '').split(';')[0].trim();
      const blob = await r.blob(), name = decodeURIComponent(u.pathname.split('/').pop() || u.hostname);
      if (/^image\/|application\/pdf|presentationml|wordprocessingml/.test(type) || /\.(png|jpe?g|webp|svg|pdf|pptx|docx)$/i.test(name)) return { file: new File([blob], name, { type: type || blob.type }) };
    } catch (e) { /* not readable directly — fall through to a screenshot */ }
    if (/docs\.google\.com|drive\.google\.com|sharepoint\.com|onedrive|1drv\.ms|canva\.com|figma\.com/.test(u.hostname)) return { blocked: true, advice: linkAdvice(u.href), why: 'This link needs a sign-in, so it can’t be captured from here.' };
    const shot = await screenshot(u.href, onStep);
    if (shot) return { shot, name: u.hostname + u.pathname.replace(/\/$/, '') };
    return { blocked: true, page: true, advice: linkAdvice(u.href), why: 'The page couldn’t be captured from this browser (the site or the screenshot service doesn’t allow it, or you’re offline).' };
  }

  /* ---------- entry point ---------- */
  async function read(file, onStep) {
    const name = file.name || 'file', ext = name.split('.').pop().toLowerCase(), type = file.type || '';
    if (ext === 'ppt' || ext === 'doc' || type === 'application/vnd.ms-powerpoint' || type === 'application/msword')
      return { error: `Older .${ext === 'ppt' || /powerpoint/.test(type) ? 'ppt' : 'doc'} files can’t be read in the browser. Open it in ${ext === 'ppt' ? 'PowerPoint' : 'Word'} and use <b>File → Save As</b> to save it as .${ext}x — or <b>File → Export → PDF</b> — then add that file here.` };
    const buf = await file.arrayBuffer();
    imgCache.clear(); DOCS = new Map(); PATHS = new Map();
    if (ext === 'pdf' || type === 'application/pdf') return readPDF(buf, onStep);
    if (ext === 'pptx' || /presentationml/.test(type)) return readPPTX(buf, onStep);
    if (ext === 'docx' || /wordprocessingml/.test(type)) return readDOCX(buf, onStep);
    return null; // not a document → caller treats it as an image
  }

  FC.checkerDocs = { read, readLink, linkAdvice, esc, fixFile, logoRatio, zip: async (f) => { await script('assets/vendor/fflate.min.js'); return window.fflate.zipSync(f, { level: 0 }); } };
})();
