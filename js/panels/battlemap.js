// ============================================================
// BATTLE MAP PANEL
// ============================================================
// Image stored in memory only — never localStorage (avoids freeze/quota)
let _mapBgImage = null; // holds the Image object

// ─── The squares printed on a map picture ───────────────────────────────────
// An uploaded map kept the previous map's square size, so its printed grid and
// ours rarely lined up until the DM aligned them by hand. This looks for the
// printed grid: how strongly each column (and each row) of the picture holds a
// thin line, the spacing that repeats in both directions (squares are square),
// then the exact spacing and where the lines fall, by folding the line signal
// at fractional spacings round it. Measured on 120 of the adventures' maps
// with their known grids: when it answers (its thresholds below), the printed
// grid or a whole multiple of the listed one — some listings count three
// printed squares as one — far more often than not (61 answered of 120: 28
// the listed grid, 27 a multiple, 6 wrong); on maps with no printed grid it
// can find texture, so the caller shows what it found, with Undo.
// Returns { size, ox, oy } in the picture's own pixels, or null.
function sktDetectGrid(img){
  const W0 = img && img.naturalWidth, H0 = img && img.naturalHeight;
  if (!W0 || !H0) return null;
  // A big picture is looked at in a piece at its own size first: shrunk
  // whole to 2000 px, its printed lines thinned to nothing — AUD's Two
  // Plateaus (4096 px, a line a pixel or two wide every 95.5) gave no grid,
  // as did a 2048 px copy of it; a 1600 px piece of it gave 95.6. The piece
  // from the middle, where the map is; then, failing that, the whole shrunk.
  if (Math.max(W0, H0) > 2000){
    const sw = Math.min(W0, 2000), sh = Math.min(H0, 2000);
    const r = _sktDetectGridIn(img, Math.floor((W0 - sw) / 2), Math.floor((H0 - sh) / 2), sw, sh, 1);
    if (r) return r;
  }
  // Shrunk by a whole number (½, ⅓…), to no more than 2400 px: shrunk by
  // 2000/4032 instead, the resampling blurred some columns more than others,
  // in a beat every 125 px — and that was found as squares. A phone's photo
  // of anything (4032, 4080 and 8064 px wide, measured on bare noise) came
  // with a grid of 16 × 12. On 80 of the adventures' large maps the whole
  // shrink finds the same as before but for one found, one lost, and one
  // wrong grid not offered.
  return _sktDetectGridIn(img, 0, 0, W0, H0, 1 / Math.max(1, Math.ceil(Math.max(W0, H0) / 2400)));
}
// The search itself, on the part (sx, sy, sw, sh) of the picture drawn at k
// times its size; the grid it finds in the whole picture's own pixels.
function _sktDetectGridIn(img, sx, sy, sw, sh, k){
  const W = Math.max(1, Math.round(sw * k)), H = Math.max(1, Math.round(sh * k));
  if (Math.min(W, H) < 60) return null;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.drawImage(img, sx, sy, sw, sh, 0, 0, W, H);
  let d; try { d = g.getImageData(0, 0, W, H).data; } catch(e){ return null; }
  const L = new Float32Array(W * H);
  for (let i = 0, j = 0; i < L.length; i++, j += 4) L[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
  // A thin line, light or dark: how far a pixel stands out from its two
  // neighbours across the line, summed along it.
  const lineSig = (vertical, from, to) => {
    const len = vertical ? W : H, sig = new Float64Array(len), st = vertical ? 1 : W;
    for (let t = Math.max(1, from); t < Math.min(to, (vertical ? H : W) - 1); t++)
      for (let u = 1; u < len - 1; u++){ const i = vertical ? t * W + u : u * W + t; sig[u] += Math.abs(2 * L[i] - L[i - st] - L[i + st]); }
    return sig;
  };
  // Each value less its neighbourhood's mean: the lines, not the shading.
  const prep = s0 => {
    const n = s0.length, w = 15, s = new Float64Array(n), pre = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + s0[i];
    for (let i = 0; i < n; i++){ const a = Math.max(0, i - w), b = Math.min(n, i + w + 1); s[i] = Math.max(0, s0[i] - (pre[b] - pre[a]) / (b - a)); }
    let mean = 0; for (let i = 0; i < n; i++) mean += s[i]; mean /= n;
    return mean > 0 ? { s, mean, n } : null;
  };
  const acf = (s, maxP) => {
    const n = s.length, r = new Float64Array(maxP + 2);
    for (let q = 0; q <= maxP + 1; q++){ let acc = 0; for (let i = 0; i + q < n; i++) acc += s[i] * s[i + q]; r[q] = acc / (n - q); }
    return r;
  };
  const fold = (h, bl) => {
    const { s, mean, n } = h; let top = null;
    for (let P = bl - 1.5; P <= bl + 1.5; P += 0.02){
      if (P < minP) continue;
      const B = Math.max(8, Math.round(P * 4)), bins = new Float64Array(B), cnt = new Float64Array(B);
      for (let i = 0; i < n; i++){ const b = Math.floor((i % P) / P * B) % B; bins[b] += s[i]; cnt[b]++; }
      const span = Math.max(1, Math.round(B / P * 2.5));   // a line's width and then some, so a smeared one counts in full
      let mb = 0, mi = 0;
      for (let b = 0; b < B; b++){ let v = 0, c2 = 0; for (let t = 0; t < span; t++){ const q = (b + t) % B; v += bins[q]; c2 += cnt[q]; } const val = c2 ? v / c2 : 0; if (val > mb){ mb = val; mi = b + span / 2; } }
      if (!top || mb > top.mb) top = { mb, P, ph: (mi / B) * P, bins, cnt, B };
    }
    return top && { p: top.P, ph: top.ph % top.P, sharp: top.mb / mean, n: n / top.P, mb: top.mb, bins: top.bins, cnt: top.cnt, B: top.B };
  };
  // Do the found lines stand out in each sixth of the map, not just overall?
  // (Texture repeats in patches; a printed grid runs everywhere.)
  const bands = (vertical, P, ph) => {
    const nb = 6, span = vertical ? H : W, len = vertical ? W : H, out = [];
    for (let b = 0; b < nb; b++){
      const h = prep(lineSig(vertical, Math.floor(span * b / nb), Math.floor(span * (b + 1) / nb)));
      if (!h){ out.push(0); continue; }
      let on = 0, cn = 0;
      for (let x = ph; x < len; x += P) for (let dd = -1; dd <= 1; dd++){ const q = Math.round(x + dd); if (q >= 0 && q < len){ on += h.s[q]; cn++; } }
      out.push(cn ? (on / cn) / h.mean : 0);
    }
    return out.sort((p, q) => p - q)[2];
  };
  const minP = 8;
  const hx = prep(lineSig(true, 0, H)), hy = prep(lineSig(false, 0, W));
  if (!hx || !hy) return null;
  const maxP = Math.min(Math.floor(Math.min(W, H) / 3), 600);
  if (maxP <= minP) return null;
  const rx = acf(hx.s, maxP), ry = acf(hy.s, maxP), Rr = new Float64Array(maxP + 2);
  for (let i = 0; i < Rr.length; i++) Rr[i] = rx[i] / (rx[0] || 1) + ry[i] / (ry[0] || 1);
  let best = -1, bl = 0;
  for (let q = minP; q <= maxP; q++) if (Rr[q] > Rr[q - 1] && Rr[q] >= Rr[q + 1] && Rr[q] > best){ best = Rr[q]; bl = q; }
  if (!bl) return null;
  // The spacing itself, not a multiple of it. Folded at the strongest
  // repeat, a printed grid has a line at every one of its squares' places in
  // it; a fraction that isn't the grid puts some of those places on bare
  // floor. So: the smallest whole fraction with a line at every place. (A
  // line can be smeared, where the spacing isn't a whole number of pixels
  // after shrinking — 150 px squares on an 8000 px photo stood at a third of
  // the crisp ones — but bare floor stands at about nothing.)
  const fx = fold(hx, bl), fy = fold(hy, bl);
  if (!fx || !fy) return null;
  const at = (f, pos) => {
    const { bins, cnt, B, p } = f, c0 = Math.round(((pos % p) + p) % p / p * B), half = Math.max(1, Math.round(B / p * 1.25));
    let v = 0, c2 = 0; for (let t = -half; t <= half; t++){ const q = ((c0 + t) % B + B) % B; v += bins[q]; c2 += cnt[q]; }
    return c2 ? (v / c2) / f.mb : 0;
  };
  // Bare floor sits at about 1/sharpness of a line; a line well above it.
  const floorBar = Math.max(0.2, 2.5 / Math.min(fx.sharp, fy.sharp));
  let dvBest = 1;
  for (let dv = 12; dv >= 2; dv--){
    if (bl / dv < minP) continue;
    let worst = 1;
    for (const f of [fx, fy]) for (let j = 1; j < dv; j++) worst = Math.min(worst, at(f, f.ph + j * f.p / dv));
    if (worst >= floorBar){ dvBest = dv; break; }
  }
  const pick = dvBest === 1 ? { a: fx, b: fy } : { a: fold(hx, fx.p / dvBest), b: fold(hy, fy.p / dvBest) };
  if (!pick.a || !pick.b) return null;
  const ax = pick.a, ay = pick.b;
  if (Math.abs(ax.p - ay.p) / Math.max(ax.p, ay.p) >= 0.03) return null;
  const size = (ax.p * ax.n + ay.p * ay.n) / (ax.n + ay.n);
  // Sure enough to offer: sharp lines, in every part of the map, and at
  // least eight squares across its short side.
  if (Math.min(ax.sharp, ay.sharp) < 5) return null;
  if (Math.min(W, H) / size < 8) return null;
  if (Math.min(bands(true, ax.p, ax.ph), bands(false, ay.p, ay.ph)) < 3) return null;
  const S = size / k, md = v => ((v % S) + S) % S;
  return { size: S, ox: md(ax.ph / k + sx), oy: md(ay.ph / k + sy) };
}
// How well a hex grid lies on the hexes printed on a picture: how strongly
// the picture holds a thin line along its edges, over the same half a hex
// off (> 1: on the printed lines). Flat-topped, odd columns half a hex lower
// (_drawHexGrid); cs, offX, offY in the picture's own pixels. Read once per
// picture, shrunk by a whole number to at most 2400 px (see sktDetectGrid).
const _sktHexLum = new WeakMap();
function _sktLum(img){
  let m = _sktHexLum.get(img);
  if (!m){
    const W0 = img.naturalWidth, H0 = img.naturalHeight;
    if (!W0 || !H0) return null;
    const N = Math.max(1, Math.ceil(Math.max(W0, H0) / 2400)), W = Math.round(W0 / N), H = Math.round(H0 / N);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, W, H);
    let d; try { d = g.getImageData(0, 0, W, H).data; } catch(e){ _sktHexLum.set(img, m = { L: null }); return m; }
    const L = new Float32Array(W * H);
    for (let i = 0, j = 0; i < L.length; i++, j += 4) L[i] = 0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2];
    _sktHexLum.set(img, m = { L, W, H, N });
  }
  return m;
}
function sktHexScore(img, cs, offX, offY){
  const m = _sktLum(img);
  if (!m || !m.L) return 0;
  const { L, W, H, N } = m;
  const at = (x, y) => { const xi = x | 0, yi = y | 0; return (xi < 0 || yi < 0 || xi >= W || yi >= H) ? NaN : L[yi * W + xi]; };
  // (the middle of the picture: a map's frame and legend aren't hexes)
  const x0 = W * 0.12, x1 = W * 0.88, y0 = H * 0.12, y1 = H * 0.88;
  const sum = (c2, ox, oy) => {
    const s = c2 / 2, h = s * Math.sqrt(3), colStep = 1.5 * s;
    if (!(s > 2)) return 0;
    let on = 0, n = 0;
    for (let col = Math.ceil((x0 - ox) / colStep), c1 = Math.floor((x1 - ox) / colStep); col <= c1; col++){
      const cx = ox + col * colStep, ys = (col & 1) ? h / 2 : 0;
      for (let r = Math.ceil((y0 - oy - ys - h / 2) / h), r1 = Math.floor((y1 - oy - ys - h / 2) / h); r <= r1; r++){
        const cy = oy + ys + r * h + h / 2;
        for (const e of [4, 5, 0]){          // three edges a hex: the others are its neighbours'
          const a0 = e * Math.PI / 3, a1 = a0 + Math.PI / 3, na = a0 + Math.PI / 6, nx = Math.cos(na) * 2, ny = Math.sin(na) * 2;
          for (const t of [0.3, 0.5, 0.7]){
            const px = cx + s * ((1 - t) * Math.cos(a0) + t * Math.cos(a1)), py = cy + s * ((1 - t) * Math.sin(a0) + t * Math.sin(a1));
            const v = Math.abs(2 * at(px, py) - at(px + nx, py + ny) - at(px - nx, py - ny));
            if (v === v){ on += v; n++; }
          }
        }
      }
    }
    return n ? on / n : 0;
  };
  const c2 = cs / N, ox = offX / N, oy = offY / N, s = c2 / 2;
  const on = sum(c2, ox, oy), off = sum(c2, ox + s * 0.75, oy + s * Math.sqrt(3) / 4);
  return off > 0 ? on / off : 0;
}
// Is a square of cs (lines at offX, offY; the picture's own pixels) printed
// as k squares a side? The picture's line signal folded onto one square,
// both ways: how strong the lines at each 1/k of it are, between the main
// lines' strength (1) and the strength midway between them (0). null when
// the main lines themselves barely show (nothing to tell by). Measured on 64
// adventure maps whose squares were found: the listed square the printed one
// scored 0.16 or less, k of them 0.62 or more (see _advFit).
function sktSubLines(img, cs, offX, offY, k){
  const m = _sktLum(img);
  if (!m || !m.L || !(k >= 2)) return null;
  const { L, W, H, N } = m, c2 = cs / N, ox = offX / N, oy = offY / N;
  if (!(c2 / k >= 3)) return null;
  const BN = Math.max(8, Math.round(c2 * 2)), prof = new Float64Array(BN), cnt = new Float64Array(BN);
  const x0 = Math.max(1, Math.round(W * 0.08)), x1 = Math.min(W - 1, W * 0.92), y0 = Math.max(1, Math.round(H * 0.08)), y1 = Math.min(H - 1, H * 0.92);
  const bin = (v, o) => Math.floor((((v - o) / c2 % 1) + 1) % 1 * BN) % BN;
  for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x++){ const i = y * W + x, k2 = bin(x, ox); prof[k2] += Math.abs(2 * L[i] - L[i - 1] - L[i + 1]); cnt[k2]++; }
  for (let x = x0; x < x1; x += 2) for (let y = y0; y < y1; y++){ const i = y * W + x, k2 = bin(y, oy); prof[k2] += Math.abs(2 * L[i] - L[i - W] - L[i + W]); cnt[k2]++; }
  for (let i = 0; i < BN; i++) prof[i] = cnt[i] ? prof[i] / cnt[i] : 0;
  const w = Math.max(1, Math.round(BN / c2 * 1.5));
  const peak = f => { const c0 = Math.round(f * BN); let v = 0; for (let t = -w; t <= w; t++) v = Math.max(v, prof[((c0 + t) % BN + BN) % BN]); return v; };
  const main = peak(0); let sub = Infinity, mid = Infinity;
  for (let q = 1; q < k; q++) sub = Math.min(sub, peak(q / k));
  for (let q = 0; q < k; q++) mid = Math.min(mid, peak((q + 0.5) / k));
  if (!(main > mid * 1.15)) return null;
  return (sub - mid) / (main - mid);
}
// Storm King's Thunder's maps whose listed square is several of the printed
// ones, with no distance in the data — so a square stood for 5 ft where the
// picture's legend says 10 or 20 ft a printed square, and each held 2 or 3 of
// them: Svardborg's "1 square = 20 feet", read as 5 ft for three, put every
// ruler, reach and move at a twelfth. [printed squares a listed one is, the
// legend's feet a printed square]. Read on each picture: the printed lines
// at each half or third of the listed square (folded line strength, found
// squares, and by eye at 2×), and the legend. Maps where the three didn't
// agree (the Dragon Cult Airship, the Grand Dame, the Morkoth, the Old Tower,
// the Tower of Zephyros, Lyn Armaal's first level) are left as listed.
const SKT_ADV_PRINTED = {
  'adventure/SKT/006-skt01-02-1.webp': [2, 10], 'adventure/SKT/007-101.webp': [2, 10],                 // Nightstone
  'adventure/SKT/010-drippingcaves.webp': [2, 5], 'adventure/SKT/011-102.webp': [2, 5],                // Dripping Caves
  'adventure/SKT/056-skt04-eye.webp': [2, 20], 'adventure/SKT/057-401.webp': [2, 20],                  // Eye of the All-Father
  'adventure/SKT/064-skt05-gruddhaug.webp': [3, 10], 'adventure/SKT/065-501.webp': [3, 10],            // Grudd Haug
  'adventure/SKT/068-skt06-deadstone.webp': [3, 10], 'adventure/SKT/069-601.webp': [2, 10],            // Deadstone Cleft
  'adventure/SKT/073-skt07-svardborg.webp': [3, 20], 'adventure/SKT/074-701.webp': [3, 20],            // Svardborg
  'adventure/SKT/075-skt07-lodges.webp': [3, 10], 'adventure/SKT/076-799.webp': [3, 10],               // Svardborg Lodges
  'adventure/SKT/077-skt07-04.webp': [3, 5], 'adventure/SKT/078-702.webp': [3, 5],                     // Krigvind
  'adventure/SKT/080-skt08-ironslag1.webp': [3, 10], 'adventure/SKT/081-801.webp': [3, 10],            // Ironslag
  'adventure/SKT/082-skt08-ironslag2.webp': [3, 10], 'adventure/SKT/083-802.webp': [3, 10],            // Ironslag, Lower Level
  'adventure/SKT/089-skt09-lyn2.webp': [3, 10], 'adventure/SKT/090-902.webp': [3, 10],                 // Lyn Armaal, Levels 2–6
  'adventure/SKT/093-skt10-maelstrom1.webp': [3, 10], 'adventure/SKT/094-1001.webp': [3, 10],          // Maelstrom, Levels 1 and 2
  'adventure/SKT/096-skt10-maelstrom2.webp': [2, 10], 'adventure/SKT/097-1002.webp': [2, 10],          // Maelstrom, Level 3
  'adventure/SKT/108-skt12-lair.webp': [2, 10], 'adventure/SKT/109-1201.webp': [2, 10],                // Iymrith's Lair
};
// Maps whose listed square proved several printed ones (_advFit) and whose
// legend isn't 10 ft a printed square (_advFt).
const SKT_ADV_LEGEND_FT = {
  'adventure/LoX/035-map-11.001-vocaths-base.webp': 20, 'adventure/LoX/036-map-11.01-vocaths-base-player.webp': 20,   // "1 Square = 20 Feet"
  'adventure/RoT/028-map-17-1-well-of-dragons.webp': 20, 'adventure/RoT/029-map-17-1-well-of-dragons-player.webp': 20,  // "Equals 20 feet"
};
// Folders of adventure pictures that aren't one adventure's (see _advIdsOf).
const SKT_SHARED_ADV_FOLDERS = {
  DrDe: ['DrDe-DaS', 'DrDe-BD', 'DrDe-TWoO', 'DrDe-FWtVC', 'DrDe-TDoN', 'DrDe-TFV', 'DrDe-BtS', 'DrDe-SD', 'DrDe-ACfaS', 'DrDe-DotSC'],
  FRAiF: ['FRAiF-TLLoL'], MOT: ['MOT-NSS'], ToD: ['HotDQ', 'RoT'],
};
// The adventures whose maps are a book's pictures (see _advIdsOf).
const SKT_BOOK_ART_ADVS = { EGW: ['DD', 'FS', 'ToR', 'US'], SCC: ['SCC-CK', 'SCC-HfMT', 'SCC-TMM', 'SCC-ARiR'], VRGR: ['HoL'], GGR: ['AZfyT'] };
// ─── The walls drawn on a map picture ───────────────────────────────────────
// Walls for line of sight without drawing each one: Build → Find walls.
// Two ways to read a map, because maps are drawn two ways:
//   lines — walls drawn as thick dark strokes. The dark pixels, the distance
//     from each to the nearest light one, thinned to centre lines; kept where
//     as thick as this map's walls (its thickest long lines: a high
//     percentile of the centre lines' thickness), so grid lines, furniture
//     and hatching drop out; small pieces on their own (a letter, a compass)
//     go; the rest traced and straightened. A door or window drawn as a
//     light break in the wall stays a gap.
//   edges — walls where the floor stops: hatched rock, a dark void. The
//     picture smoothed so hatching reads as grey, the large light areas taken
//     as floor (furniture holes filled), and their outlines traced.
// Tried on adventure maps of each kind: a tavern drawn in black lines came
// out wall for wall by lines; Undermountain's hatched dungeon room for room
// by edges; painted maps less well — so the DM sees what was found first,
// can switch the way, and keeps it or not.
// Auto: both ways; drawn walls (lines) when they make up a fair share of
// what the floor's edges do — on a map drawn with thick black walls the
// lines came to 0.39 of the edges' length (the edges run both sides of each
// wall), on hatched and painted maps 0.04–0.08 — and lie beside the floor
// (the tavern's: all of them; a long-stroke hatch traced as "walls": 0.12).
function sktDetectWalls(img, cell, opt){
  opt = opt || {};
  if (opt.mode === 'line' || opt.mode === 'edge') return sktWallsByLine(img, cell, opt);
  const a = sktWallsByLine(img, cell, Object.assign({}, opt, { mode: 'line' }));
  const b = sktWallsByLine(img, cell, Object.assign({}, opt, { mode: 'edge' }));
  const len = r => r.segs.reduce((t, q) => t + Math.hypot(q[2] - q[0], q[3] - q[1]), 0);
  const la = len(a), lb = len(b);
  if (!lb) return a;
  // …and drawn walls have floor beside them: most of their length lies near
  // the floor's edges. Long parallel strokes in the rock (a hatch, planks,
  // water lines) traced as "walls" lie nowhere near a floor.
  const cell1 = cell > 4 ? cell : 50, reach = 0.6 * cell1, bk = Math.max(8, cell1), bucket = new Map();
  b.segs.forEach((s, i) => { for (let x = Math.floor(Math.min(s[0], s[2]) / bk) - 1; x <= Math.floor(Math.max(s[0], s[2]) / bk) + 1; x++) for (let y = Math.floor(Math.min(s[1], s[3]) / bk) - 1; y <= Math.floor(Math.max(s[1], s[3]) / bk) + 1; y++){ const k = x * 1048576 + y; let l = bucket.get(k); if (!l) bucket.set(k, l = []); l.push(i); } });
  const dist = (px, py, s) => { const dx = s[2] - s[0], dy = s[3] - s[1], L = dx * dx + dy * dy; const u = L ? Math.max(0, Math.min(1, ((px - s[0]) * dx + (py - s[1]) * dy) / L)) : 0; return Math.hypot(px - s[0] - u * dx, py - s[1] - u * dy); };
  let tot = 0, on = 0;
  for (const s of a.segs){ const L = Math.hypot(s[2] - s[0], s[3] - s[1]), n = Math.max(1, Math.ceil(L / (cell1 / 4)));
    for (let j = 0; j <= n; j++){ const px = s[0] + (s[2] - s[0]) * j / n, py = s[1] + (s[3] - s[1]) * j / n; tot++;
      const l = bucket.get(Math.floor(px / bk) * 1048576 + Math.floor(py / bk)); if (l && l.some(i => dist(px, py, b.segs[i]) <= reach)) on++; } }
  const agree = tot ? on / tot : 0;
  a.info.agree = +agree.toFixed(2); a.info.ratio = +(la / lb).toFixed(2); b.info.agree = a.info.agree; b.info.ratio = a.info.ratio;
  return la / lb >= 0.2 && agree >= 0.6 ? a : b;
}
function sktWallsByLine(img, cell, opt){
  opt = opt || {};
  const cr = opt.crop || { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
  const W0 = Math.max(1, Math.round(cr.w)), H0 = Math.max(1, Math.round(cr.h));
  cell = cell > 4 ? cell : 50;
  const ppc = opt.ppc || 28;                       // working pixels per square
  let k = Math.min(1, ppc / cell);
  if (Math.max(W0, H0) * k > 3000) k = 3000 / Math.max(W0, H0);
  const W = Math.max(1, Math.round(W0 * k)), H = Math.max(1, Math.round(H0 * k));
  const P = cell * k;                              // one square, in working px
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; g.fillRect(0, 0, W, H);    // transparent = floor, not wall
  g.drawImage(img, cr.x, cr.y, cr.w, cr.h, 0, 0, W, H);
  let d; try { d = g.getImageData(0, 0, W, H).data; } catch(e){ return { segs: [], info: { error: 'tainted' } }; }
  const N = W * H, L = new Uint8Array(N);
  for (let i = 0, j = 0; i < N; i++, j += 4) L[i] = (0.299 * d[j] + 0.587 * d[j + 1] + 0.114 * d[j + 2]) | 0;
  if (opt.mode === 'edge') return sktWallsFromFloorEdges(L, W, H, P, k, opt, cr);
  // Dark: below a threshold between the dark and light halves of the picture (Otsu), nudged by opt.dark.
  const hist = new Float64Array(256); for (let i = 0; i < N; i++) hist[L[i]]++;
  let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let wB = 0, sB = 0, best = 0, T = 100;
  for (let t = 0; t < 256; t++){ wB += hist[t]; if (!wB) continue; const wF = N - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF); if (v > best){ best = v; T = t; } }
  T = Math.min(T, opt.maxDark || 110) * (opt.dark || 1);
  const B = new Uint8Array(N);
  for (let i = 0; i < N; i++) B[i] = L[i] < T ? 1 : 0;
  // Distance to the nearest light pixel (chamfer 3-4, /3 = px)
  const D = new Float32Array(N);
  const INF = 1e9;
  for (let i = 0; i < N; i++) D[i] = B[i] ? INF : 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++){ const i = y * W + x; if (!B[i]) continue; let m = D[i];
    if (x > 0) m = Math.min(m, D[i - 1] + 3); if (y > 0){ m = Math.min(m, D[i - W] + 3); if (x > 0) m = Math.min(m, D[i - W - 1] + 4); if (x < W - 1) m = Math.min(m, D[i - W + 1] + 4); }
    if (x === 0 || y === 0 || x === W - 1 || y === H - 1) m = Math.min(m, 3);
    D[i] = m; }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--){ const i = y * W + x; if (!B[i]) continue; let m = D[i];
    if (x < W - 1) m = Math.min(m, D[i + 1] + 3); if (y < H - 1){ m = Math.min(m, D[i + W] + 3); if (x < W - 1) m = Math.min(m, D[i + W + 1] + 4); if (x > 0) m = Math.min(m, D[i + W - 1] + 4); }
    D[i] = m; }
  for (let i = 0; i < N; i++) D[i] /= 3;
  // Thin to centre lines (Zhang–Suen)
  const S = B.slice();
  const nb = (i) => { const x = i % W; return [S[i - W], S[i - W + 1], S[i + 1], S[i + W + 1], S[i + W], S[i + W - 1], S[i - 1], S[i - W - 1]]; };
  let changed = true, iter = 0;
  for (let y = 0; y < H; y++){ S[y * W] = 0; S[y * W + W - 1] = 0; } for (let x = 0; x < W; x++){ S[x] = 0; S[(H - 1) * W + x] = 0; }
  while (changed && iter++ < 200){
    changed = false;
    for (let pass = 0; pass < 2; pass++){
      const del = [];
      for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++){
        const i = y * W + x; if (!S[i]) continue;
        const p = nb(i); let bn = 0; for (const v of p) bn += v;
        if (bn < 2 || bn > 6) continue;
        let a = 0; for (let q = 0; q < 8; q++) if (!p[q] && p[(q + 1) % 8]) a++;
        if (a !== 1) continue;
        if (pass === 0){ if (p[0] * p[2] * p[4]) continue; if (p[2] * p[4] * p[6]) continue; }
        else { if (p[0] * p[2] * p[6]) continue; if (p[0] * p[4] * p[6]) continue; }
        del.push(i);
      }
      if (del.length){ changed = true; for (const i of del) S[i] = 0; }
    }
  }
  // Keep the centre line of what's as thick as this map's walls, and not a filled mass.
  // A map's walls are its thickest long lines: their half-thickness is taken
  // as a high percentile of the centre lines' (opt.wallPct), and anything much
  // thinner (grid lines, furniture, hatching) goes.
  const tMin0 = (opt.minThick || 0.05) * P / 2, tMax = (opt.maxThick || 0.75) * P / 2;
  const ds = []; for (let i = 0; i < N; i++) if (S[i] && D[i] >= tMin0 && D[i] <= tMax) ds.push(D[i]);
  ds.sort((a, b) => a - b);
  const Dw = ds.length ? ds[Math.min(ds.length - 1, Math.floor(ds.length * (opt.wallPct || 0.9)))] : tMin0;
  const tMin = Math.max(tMin0, Dw * (opt.thin || 0.6));
  for (let i = 0; i < N; i++) if (S[i] && (D[i] < tMin || D[i] > tMax)) S[i] = 0;
  // Small pieces on their own — a letter, a compass rose, a chair — aren't walls.
  { const lab = new Int32Array(N), minPix = (opt.minPiece || 2.5) * P; let cur = 0; const st = [];
    for (let i = 0; i < N; i++){ if (!S[i] || lab[i]) continue; cur++; const mem = [i]; lab[i] = cur; st.push(i);
      while (st.length){ const p = st.pop(); for (const o of [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1]){ const q = p + o; if (q >= 0 && q < N && S[q] && !lab[q] && Math.abs((q % W) - (p % W)) <= 1){ lab[q] = cur; st.push(q); mem.push(q); } } }
      if (mem.length < minPix) for (const p of mem) S[p] = 0; } }
  // Trace chains between ends and junctions
  const deg = i => { let n = 0; const x = i % W; for (const o of [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1]) if (S[i + o]) n++; return n; };
  const used = new Uint8Array(N), chains = [];
  const offs = [-W - 1, -W, -W + 1, -1, 1, W - 1, W, W + 1];
  const nexts = i => offs.map(o => i + o).filter(j => j >= 0 && j < N && S[j] && Math.abs((j % W) - (i % W)) <= 1);
  const isNode = i => deg(i) !== 2;
  const walk = (start, first) => {
    const pts = [start]; let prev = start, cur = first;
    for (let guard = 0; guard < N; guard++){
      pts.push(cur); used[cur] = 1;
      if (isNode(cur)) break;
      const nx = nexts(cur).filter(j => j !== prev && !(pts.length > 2 && j === pts[pts.length - 3]));
      if (!nx.length) break;
      // prefer an unvisited 4-neighbour
      nx.sort((a, b) => (used[a] - used[b]) || (Math.abs(a - cur) === 1 || Math.abs(a - cur) === W ? -1 : 1));
      if (used[nx[0]] && !isNode(nx[0])) break;
      prev = cur; cur = nx[0];
    }
    return pts;
  };
  for (let i = 0; i < N; i++){
    if (!S[i] || !isNode(i) || deg(i) === 0) continue;
    for (const j of nexts(i)) if (!used[j] || isNode(j)){ const ch = walk(i, j); if (ch.length > 1) chains.push(ch); }
    used[i] = 1;
  }
  for (let i = 0; i < N; i++) if (S[i] && !used[i]){ const nx = nexts(i); if (nx.length){ used[i] = 1; const ch = walk(i, nx[0]); if (ch.length > 1) chains.push(ch); } }
  // Each chain to straight pieces (Douglas–Peucker)
  const tol = (opt.tol || 0.12) * P;
  const dp = (pts, a, b, out) => {
    const ax = pts[a] % W, ay = (pts[a] / W) | 0, bx = pts[b] % W, by = (pts[b] / W) | 0;
    let md = -1, mi = -1; const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
    for (let q = a + 1; q < b; q++){ const px = pts[q] % W, py = (pts[q] / W) | 0; const dd = Math.abs(dy * px - dx * py + bx * ay - by * ax) / len; if (dd > md){ md = dd; mi = q; } }
    if (md > tol){ dp(pts, a, mi, out); dp(pts, mi, b, out); } else out.push([ax, ay, bx, by]);
  };
  let segs = [];
  for (const ch of chains){ const out = []; dp(ch, 0, ch.length - 1, out); segs.push(...out); }
  // Drop the crumbs
  const minLen = (opt.minLen || 0.35) * P;
  segs = segs.filter(s => Math.hypot(s[2] - s[0], s[3] - s[1]) >= minLen);
  // Square to the axes when nearly so
  segs.forEach(s => { const dx = s[2] - s[0], dy = s[3] - s[1]; const a = Math.abs(Math.atan2(dy, dx)) % Math.PI;
    if (Math.abs(dy) <= Math.abs(dx) * 0.06){ const m = (s[1] + s[3]) / 2; s[1] = s[3] = m; }
    else if (Math.abs(dx) <= Math.abs(dy) * 0.06){ const m = (s[0] + s[2]) / 2; s[0] = s[2] = m; } });
  // Ends that nearly meet, meet
  const snap = (opt.snap || 0.3) * P, ends = [];
  segs.forEach((s, i) => { ends.push([i, 0]); ends.push([i, 2]); });
  for (let a = 0; a < ends.length; a++) for (let b = a + 1; b < ends.length; b++){
    const [i, p] = ends[a], [j, q] = ends[b]; if (i === j) continue;
    const s = segs[i], t = segs[j];
    if (Math.hypot(s[p] - t[q], s[p + 1] - t[q + 1]) <= snap){ const mx = (s[p] + t[q]) / 2, my = (s[p + 1] + t[q + 1]) / 2; s[p] = t[q] = mx; s[p + 1] = t[q + 1] = my; }
  }
  return { segs: segs.map(s => [s[0] / k + cr.x, s[1] / k + cr.y, s[2] / k + cr.x, s[3] / k + cr.y]), info: { W, H, k, T, P, mode: 'line' } };
}

// Edge mode: walls are where the floor stops (hatched rock, a dark void).
// The picture smoothed (so hatching reads as grey), the large light areas
// taken as floor (furniture holes filled), and their outlines traced.
function sktWallsFromFloorEdges(L, W, H, P, k, opt, cr){
  const N = W * H;
  // box blur, radius ~0.15 square, twice
  const r = Math.max(1, Math.round((opt.blur || 0.15) * P));
  let A = Float32Array.from(L);
  const blur = (src) => {
    const tmp = new Float32Array(N), out = new Float32Array(N);
    for (let y = 0; y < H; y++){ let acc = 0, n = 0; const row = y * W;
      for (let x = -r; x < W; x++){ if (x + r < W){ acc += src[row + x + r]; n++; } if (x - r - 1 >= 0){ acc -= src[row + x - r - 1]; n--; } if (x >= 0) tmp[row + x] = acc / n; } }
    for (let x = 0; x < W; x++){ let acc = 0, n = 0;
      for (let y = -r; y < H; y++){ if (y + r < H){ acc += tmp[(y + r) * W + x]; n++; } if (y - r - 1 >= 0){ acc -= tmp[(y - r - 1) * W + x]; n--; } if (y >= 0) out[y * W + x] = acc / n; } }
    return out;
  };
  A = blur(blur(A));
  // floor: brighter than Otsu's split of the smoothed picture
  const hist = new Float64Array(256); for (let i = 0; i < N; i++) hist[Math.max(0, Math.min(255, A[i] | 0))]++;
  let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let wB = 0, sB = 0, best = 0, T = 128;
  for (let t = 0; t < 256; t++){ wB += hist[t]; if (!wB) continue; const wF = N - wB; if (!wF) break; sB += t * hist[t]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) * (mB - mF); if (v > best){ best = v; T = t; } }
  T = T * (opt.floor || 1);
  const F = new Uint8Array(N); for (let i = 0; i < N; i++) F[i] = A[i] > T ? 1 : 0;
  // components: small floor bits go; small non-floor holes (furniture, pillars under a square) are filled
  const comp = (val, minArea, setTo) => {
    const lab = new Int32Array(N); let cur = 0; const st = [];
    for (let i = 0; i < N; i++){ if (F[i] !== val || lab[i]) continue; cur++; const mem = [i]; lab[i] = cur; st.push(i); let edge = false;
      while (st.length){ const p = st.pop(); const x = p % W, y = (p / W) | 0; if (x === 0 || y === 0 || x === W - 1 || y === H - 1) edge = true;
        for (const q of [p - 1, p + 1, p - W, p + W]){ if (q < 0 || q >= N) continue; if (Math.abs((q % W) - x) > 1) continue; if (F[q] === val && !lab[q]){ lab[q] = cur; st.push(q); mem.push(q); } } }
      if (mem.length < minArea && !(val === 0 && edge)) for (const p of mem) F[p] = setTo; }
  };
  comp(1, (opt.minRoom || 2) * P * P, 0);
  comp(0, (opt.fillUnder || 0.8) * P * P, 1);
  // outline of the floor: floor pixels next to non-floor (not at the picture's edge)
  const E = new Uint8Array(N);
  for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++){ const i = y * W + x; if (F[i] && (!F[i - 1] || !F[i + 1] || !F[i - W] || !F[i + W])) E[i] = 1; }
  // trace the outlines as chains (8-connected walk), straighten, tidy
  const used = new Uint8Array(N), chains = [];
  const offs = [-W - 1, -W, -W + 1, 1, W + 1, W, W - 1, -1];
  for (let i = 0; i < N; i++){
    if (!E[i] || used[i]) continue;
    const ch = [i]; used[i] = 1; let cur = i;
    for (let guard = 0; guard < N; guard++){
      let nx = -1;
      for (const o of offs){ const q = cur + o; if (q >= 0 && q < N && E[q] && !used[q] && Math.abs((q % W) - (cur % W)) <= 1){ nx = q; break; } }
      if (nx < 0) break; used[nx] = 1; ch.push(nx); cur = nx;
    }
    if (ch.length > 2) chains.push(ch);
  }
  const tol = (opt.tol || 0.15) * P;
  const dp = (pts, a, b, out) => {
    const ax = pts[a] % W, ay = (pts[a] / W) | 0, bx = pts[b] % W, by = (pts[b] / W) | 0;
    let md = -1, mi = -1; const dx = bx - ax, dy = by - ay, len = Math.hypot(dx, dy) || 1;
    for (let q = a + 1; q < b; q++){ const px = pts[q] % W, py = (pts[q] / W) | 0; const dd = Math.abs(dy * px - dx * py + bx * ay - by * ax) / len; if (dd > md){ md = dd; mi = q; } }
    if (md > tol){ dp(pts, a, mi, out); dp(pts, mi, b, out); } else out.push([ax, ay, bx, by]);
  };
  let segs = [];
  for (const ch of chains){ const out = []; dp(ch, 0, ch.length - 1, out); segs.push(...out); }
  const minLen = (opt.minLen || 0.35) * P;
  segs = segs.filter(s => Math.hypot(s[2] - s[0], s[3] - s[1]) >= minLen);
  segs.forEach(s => { const dx = s[2] - s[0], dy = s[3] - s[1];
    if (Math.abs(dy) <= Math.abs(dx) * 0.06){ const m = (s[1] + s[3]) / 2; s[1] = s[3] = m; }
    else if (Math.abs(dx) <= Math.abs(dy) * 0.06){ const m = (s[0] + s[2]) / 2; s[0] = s[2] = m; } });
  return { segs: segs.map(s => [s[0] / k + cr.x, s[1] / k + cr.y, s[2] / k + cr.x, s[3] / k + cr.y]), info: { W, H, k, T, P, mode: 'edge' } };
}

// The gaps between wall ends that line up — a door's place, most often (on
// the Elfsong Tavern, 21 found, nearly all its doors; its windows, drawn as a
// row of panes, left no walls to line up). segs: [[x1,y1,x2,y2]], cell: a
// square, in the same units. Each end pairs once, nearest first; an end
// another wall shares (a corner) isn't a gap's.
function sktWallGaps(segs, cell, opt){
  opt = opt || {};
  const minG = (opt.min || 0.4) * cell, maxG = (opt.max || 1.6) * cell, tol = 0.06 * cell + 2;
  // ends shared by no other wall (a corner's end isn't a gap's)
  const ends = [];
  segs.forEach((s, i) => { for (const e of [0, 2]){ const x = s[e], y = s[e + 1];
    const shared = segs.some((t, j) => j !== i && (Math.hypot(t[0] - x, t[1] - y) <= tol || Math.hypot(t[2] - x, t[3] - y) <= tol));
    if (!shared) ends.push({ i, x, y, dx: e === 0 ? s[0] - s[2] : s[2] - s[0], dy: e === 0 ? s[1] - s[3] : s[3] - s[1] }); } });
  const cands = [];
  for (let a = 0; a < ends.length; a++) for (let b = a + 1; b < ends.length; b++){
    const A = ends[a], Bn = ends[b]; if (A.i === Bn.i) continue;
    const gx = Bn.x - A.x, gy = Bn.y - A.y, g = Math.hypot(gx, gy);
    if (g < minG || g > maxG) continue;
    const la = Math.hypot(A.dx, A.dy) || 1, lb = Math.hypot(Bn.dx, Bn.dy) || 1;
    // A's wall points out of A toward B; B's toward A; the gap runs the same way
    const ca = (A.dx * gx + A.dy * gy) / (la * g), cb = (-Bn.dx * gx - Bn.dy * gy) / (lb * g);
    if (ca < 0.97 || cb < 0.97) continue;
    cands.push({ a, b, g });
  }
  cands.sort((p, q) => p.g - q.g);
  const used = new Set(), out = [];
  for (const c of cands){ if (used.has(c.a) || used.has(c.b)) continue; used.add(c.a); used.add(c.b); out.push([ends[c.a].x, ends[c.a].y, ends[c.b].x, ends[c.b].y]); }
  return out;
}

// A map file often says its size in squares in its name — "Tavern 30x20.jpg",
// "[22x30]" — which settles the square size exactly. Width × height, or the
// other way round if that's the one the picture's shape agrees with.
function sktGridFromName(name, w, h){
  const m = String(name || '').match(/(?:^|[^0-9])(\d{1,3})\s*[x×X]\s*(\d{1,3})(?![0-9])/);
  if (!m || !w || !h) return null;
  const a = +m[1], b = +m[2];
  if (a < 4 || b < 4 || a > 200 || b > 200) return null;
  for (const [nx, ny] of [[a, b], [b, a]]){
    const sx = w / nx, sy = h / ny;
    if (Math.abs(sx - sy) / Math.max(sx, sy) < 0.04) return { size: (sx + sy) / 2, ox: 0, oy: 0, nx, ny };
  }
  return null;
}

// Cached average luminance of the map art, used to pick a grid colour that
// contrasts with it. Computing it means resampling the whole image (3000x1905
// on the current map) down to 4x4 and reading it back — measured at 0.887ms,
// a third of _drawGrid's total cost, and _drawGrid runs on every render, every
// remote update and every fog repaint. The value only depends on the image.
//
// Keyed on the Image OBJECT, not the path: every load path assigns a brand new
// Image, so a different map is automatically a cache miss and there is no
// invalidation to forget. `lum: null` means "couldn't sample" (tainted canvas)
// and is cached too, so a failure doesn't retry the expensive resample forever.
//
// A WeakMap rather than one slot, because there is now more than one image in
// play. The Turn View loads its OWN copy of the map (see _bgImage there) so it
// can draw a thumbnail without this panel ever being opened, and a single-slot
// cache would thrash between the two.
const _bgLumCache = new WeakMap();

// `img` defaults to this panel's background, but any image may be passed. It
// has to be: _mapBgImage is only assigned when the Battle Map panel loads a
// map, and the Turn View is the panel a DM actually keeps open. Reading the
// global unconditionally meant the Turn View's grid stayed on its white
// fallback — invisible on a pale map — until the Battle Map had been opened
// once, which is exactly how it was reported.
function _bgLuminance(img){
  const src = img || (typeof _mapBgImage !== 'undefined' ? _mapBgImage : null);
  if (!src) return null;
  if (_bgLumCache.has(src)) return _bgLumCache.get(src);
  let lum = null;
  try {
    const off = document.createElement('canvas'); off.width = 4; off.height = 4;
    const octx = off.getContext('2d');
    octx.drawImage(src, 0, 0, 4, 4);
    const d = octx.getImageData(0, 0, 4, 4).data;
    let t = 0;
    for (let i = 0; i < d.length; i += 4) t += (d[i]*299 + d[i+1]*587 + d[i+2]*114) / 1000;
    lum = t / 16;
  } catch(e){
    // Cross-origin image without CORS taints the canvas and getImageData
    // throws. Cache the failure so we stop paying for the resample.
    lum = null;
  }
  _bgLumCache.set(src, lum);
  return lum;
}

// How a grid line should be painted, in one place.
//
// The Turn View draws its own thumbnail of the same map and was computing this
// separately — badly. It honoured gridType, cellSize, the Align offsets and an
// explicit colour, but ignored the Opacity and Width sliders completely and
// applied a custom colour as raw hex with no alpha at all. So three of the
// grid controls did nothing to the panel a DM actually watches.
//
// Shared rather than copied, because a copy is how they drifted in the first
// place. Both callers pass their own scale factor `k` and their own luminance
// sample; everything else is the stored settings.
function sktGridPaint(opts){
  const o = opts || {};
  // Opacity ramps to FULLY opaque at 100% rather than capping at the base
  // alpha, so a grid can be made bold over busy art.
  const op = (o.gridOpacity != null ? o.gridOpacity : 60) / 100;
  const alphaFor = base => op <= 0.6
    ? base * op
    : base * 0.6 + (1 - base * 0.6) * ((op - 0.6) / 0.4);

  let color = 'rgba(255,255,255,' + alphaFor(0.18).toFixed(3) + ')';
  if (o.gridColor){
    // Base 0.3 — between the two adaptive bases — so switching to a custom
    // colour does not jump in weight.
    const h = String(o.gridColor).replace('#', '');
    const full = h.length === 3 ? h.split('').map(c => c + c).join('') : h;
    const n = parseInt(full, 16);
    if (full.length === 6 && !isNaN(n)){
      color = 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255)
            + ',' + alphaFor(0.3).toFixed(3) + ')';
    }
  } else if (o.artLum != null){
    // Sampled from the map ART. Heavier bases than the solid-colour branch
    // because a grid has to compete with detail.
    color = o.artLum > 128
      ? 'rgba(0,0,0,'       + alphaFor(0.35).toFixed(3) + ')'
      : 'rgba(255,255,255,' + alphaFor(0.25).toFixed(3) + ')';
  } else if (o.solidLum != null){
    // No art — brightness of the flat background colour instead.
    color = o.solidLum > 128
      ? 'rgba(0,0,0,'       + alphaFor(0.4).toFixed(3)  + ')'
      : 'rgba(255,255,255,' + alphaFor(0.18).toFixed(3) + ')';
  }

  // Width is authored in device pixels and converted back through k so it
  // survives the transform exactly.
  const k = o.k || 1;
  const w = Math.max(1, Math.min(4, o.gridWidth || 1));
  if (o.crisp !== false){
    // Battle map: a WHOLE number of backing pixels, because its pixel snapping
    // needs an integer width and the matching half-pixel offset — an odd width
    // straddles two rows without it.
    const wDev = Math.max(1, Math.round(w * k));
    return { color, wDev, lineWidth: wDev / k, half: (wDev % 2) ? 0.5 : 0 };
  }
  // Thumbnail: no snapping, so keep the width FRACTIONAL. Rounding here made
  // every setting identical — at the Turn View's k of ~0.35, widths 1 through
  // 4 all round to a single device pixel, so the Width slider appeared to do
  // nothing. Floored at one device pixel so a thin grid stays visible.
  const wDev = Math.max(1, w * k);
  return { color, wDev, lineWidth: wDev / k, half: 0 };
}

registerPanel('battlemap',{
  title:'Battle Map',icon:'🗺',

  // Items added to the window's ⋯ menu — secondary/destructive actions live
  // here so the toolbar can stay focused on tools the DM uses every turn.
  // Player view sees only the non-destructive "Sync tokens" entry.
  menuItems(){
    const isPlayer = document.body.classList.contains('player-mode');
    const syncItem = { label: 'Sync tokens from the Combat Tracker', icon: 'i-refresh', run: () => this._syncParty() };
    if (isPlayer) return [syncItem];
    return [
      { label: 'Open the player view in a new tab', icon: 'i-monitor', run: () => {
        const url = window.location.href.split('?')[0]+'?player=1';
        const w = window.open(url,'skt-player','width=1280,height=720');
        if (!w && typeof showToast==='function') showToast('Allow popups to open player view');
      } },
      syncItem,
      { label: 'Clear all drawings', icon: 'i-pencil', run: () => {
        if (!this._drawings.length) return;
        showConfirm('Erase every pencil annotation on this map?', {title:'Clear drawings', confirmLabel:'Clear', danger:true}).then(ok=>{
          if (!ok) return;
          this._drawings = this._drawings.filter(s => s && s.k === 'tpl');   // areas have their own clear
          this._saveMap();
          this._render();
        });
      } },
      { label: 'Clear all tokens', icon: 'i-trash', run: () => {
        showConfirm('Remove all tokens from the battle map?', {title:'Clear tokens', confirmLabel:'Remove', danger:true}).then(ok=>{
          if (!ok) return;
          this._tokens = []; this._selected = null;
          if (typeof this._closePanel === 'function') this._closePanel();
          this._saveMap(); this._render();
        });
      } },
    ];
  },

  _tokens:[], _tool:'', _selected:null,
  _cellSize:50, _cols:24, _rows:18,
  // Settings sidebar state — toggles persisted via _saveMap.
  _settingsOpen:false,
  _mapRotation:0,                // 0 / 90 / 180 / 270
  // How much ground one cell covers. Was INFERRED from the cell's pixel
  // size via {40:5,50:5,64:5,80:10} — a table that only matched the app's
  // own preset grids, so any map aligned with the Align tool (fractional
  // cell size, 38.46 on the current one) missed it and silently got 5 ft.
  // On an overland map that is not a rounding error, it is three orders of
  // magnitude: the footer read "390x250 ft" for a map of the North.
  _ftPerCell: 5,
  _diagRule: 'five',             // how a diagonal counts on squares: see sktGridFeet
  _fogHardness:50,               // 0–100 → blur on fog canvas
  _light:'bright',               // the map's own light: 'bright' | 'dim' | 'dark' (see sktSightSrc)
  _dmSight:false,                // the DM's "Sight" preview: shade the map as the party sees it
  _gridOpacity:60,               // 0–100 → grid line alpha
  // Grid line colour. null = Auto: sample the map art and pick black or white
  // for contrast (see _drawGrid). A '#rrggbb' string overrides that. Kept
  // nullable rather than defaulting to a hex so Auto stays a real state — a
  // stored '#ffffff' would silently disable adaptation on dark-then-light maps.
  _gridColor:null,
  _gridWidth:1,                  // 1–4 px grid line thickness (shared — syncs to player view)
  _tokensVisible:true, _namesVisible:true, _pcsVisible:true, _npcsVisible:true,
  _fogPaintMode:'reveal',        // 'reveal' | 'hide' — replaces the boolean _fogTool
  _fogBrushMode:'grid',          // 'grid' (snap to cells) | 'free' (pixel-level)
  _fogBrushShape:'square',       // 'square' | 'circle'
  _fogStrokes:[],                // free-mode strokes, cell-fraction coords
  // Grid alignment offset (image-pixel space at scale 1). Lets the overlay
  // grid line up with a printed grid on the loaded map. Two-click alignment
  // tool sets these.
  _gridOffsetX:0, _gridOffsetY:0,
  _alignFirstClick:null,   // {ix, iy} in natural image-pixel coords
  _bgColor:'#1a2a1a',
  _drag:null,
  // Fog of war: Set of "col,row" strings that are REVEALED
  _fog: null,        // null = fog disabled, Set = fog enabled
  _fogTool: false,   // true when in fog-paint mode
  _fogRadius: 1,     // brush radius in cells
  _isPainting: false,
  // Path of the currently chosen 5etools adventure map (relative to img/),
  // e.g. "adventure/DIP/004-map-phandalin.webp". Persisted; image is loaded
  // on mount.
  _bgMapPath: null,
  // An uploaded map that has been shared with the table. The path is a
  // reference into Firebase ("sktblob:<id>"), not an asset path and not a
  // filename — anything that treats it as either produces nonsense.
  _isSharedUpload(p){ return typeof p === 'string' && p.indexOf('sktblob:') === 0; },
  _blobIdOf(p){ return this._isSharedUpload(p) ? p.slice(8) : null; },

  // ONE download per upload per device. Map updates arrive on every token
  // nudge and fog tick, and until the image has loaded, applyMapState asks for
  // it again on each one. Measured: a share plus eight token moves during a
  // two-second phone download fetched the same map NINE times — each one the
  // full image, around 1.2 MB, against a 10 GB/month free download allowance.
  //
  // Requests already in flight are shared, and the last few answers kept.
  // "Gone" (null) is kept too, since an upload id is never reused. A REJECTED
  // request is not: that is a network error, and remembering it would hide a
  // map that is fine.
  _BLOB_CACHE_MAX: 3,
  _blobCache: new Map(),
  _blobInflight: new Map(),
  _blobRemember(id, v){
    this._blobCache.delete(id);
    this._blobCache.set(id, v);
    while (this._blobCache.size > this._BLOB_CACHE_MAX){
      this._blobCache.delete(this._blobCache.keys().next().value);
    }
  },
  _fetchBlob(id){
    if (this._blobCache.has(id)) return Promise.resolve(this._blobCache.get(id));
    if (this._blobInflight.has(id)) return this._blobInflight.get(id);
    const p = Promise.resolve().then(() => window.sktMapBlobGet(id))
      .then(v => { this._blobRemember(id, v || null); return v || null; })
      .finally(() => { this._blobInflight.delete(id); });
    this._blobInflight.set(id, p);
    return p;
  },

  // The uploads this device's saved maps point at.
  _localSavedBlobIds(){
    const ids = new Set();
    (this._savedMaps || []).forEach(m => {
      const id = this._blobIdOf(m && m.snapshot && m.snapshot.bgMapPath);
      if (id) ids.add(id);
    });
    // …and the floors waiting on this device
    this._floorList().forEach(f => { const id = this._blobIdOf(f.snap && f.snap.bgMapPath); if (id) ids.add(id); });
    return ids;
  },
  // ─── Floors ────────────────────────────────────────────────────────────────
  // A building of several maps — a tower's storeys, a ship's decks. The floor
  // on screen is the map itself, synced to everyone as always; the others
  // wait on the DM's device (like saved maps), each a whole snapshot: its
  // picture, grid, walls, fog, notes and tokens. Switching floors puts this
  // one away and brings that one out, on every screen. A token goes to
  // another floor from its panel (the stairs). Everyone's footer says which
  // floor it is.
  _floorsKey: 'skt-bm-floors-v1',
  _floorList(){
    if (this._floors === undefined){
      let d = null; try { d = JSON.parse(localStorage.getItem(this._floorsKey) || 'null'); } catch(e){}
      this._floors = d && Array.isArray(d.list) && d.list.length ? d : null;
    }
    return this._floors ? this._floors.list : [];
  },
  _saveFloors(gone){
    if (this._floors && this._floors.list.length > 1){ if (typeof saveJson === 'function') saveJson(this._floorsKey, this._floors, 'map floors'); else try { localStorage.setItem(this._floorsKey, JSON.stringify(this._floors)); } catch(e){} }
    else { this._floors = null; try { localStorage.removeItem(this._floorsKey); } catch(e){} }
    // Other DM devices' cleanup must see the uploads these floors stand on.
    if (typeof window.sktMapBlobRefs === 'function'){
      const want = {};
      this._floorList().forEach(f => { const id = this._blobIdOf(f.snap && f.snap.bgMapPath); if (id) want['fl_' + f.id] = id; });
      const drop = (gone || []).map(id => 'fl_' + id);
      if (Object.keys(want).length || drop.length) window.sktMapBlobRefs(m => { drop.forEach(k => { delete m[k]; }); Object.assign(m, want); });
    }
  },
  _onOtherFloor(name, id){
    if (!this._floors) return null;
    const f = this._floorList().find(x => x.id !== this._floors.active && x.snap && (x.snap.tokens || []).some(t => t && t.isPC && ((id && t.cid === id) || t.label === name)));
    return f || null;
  },
  // A new floor's empty map: this one's grid and scale, nothing on it.
  _blankFloorSnap(){
    const s = this._snapshotMap();
    Object.assign(s, { bgMapPath: null, bgMapSize: null, tokens: [], drawings: [], fog: null, fogStrokes: [], hadUploadedImage: false, gridOffsetX: 0, gridOffsetY: 0 });
    return s;
  },
  _addFloor(){
    if (document.body.classList.contains('player-mode')) return;
    const first = !this._floorList().length;
    const fields = [];
    if (first) fields.push({ id: 'here', label: 'This map is the', value: this._floorName || 'Ground floor' });
    fields.push({ id: 'name', label: first ? 'The new floor is the' : 'Name', value: first ? 'Upper floor' : 'Floor ' + (this._floorList().length + 1) });
    return showModal('Add a floor', fields, 'Add').then(r => {
      if (!r || !r.name) return;
      if (first){
        this._floors = { active: 'fl_' + uid(), list: [] };
        this._floors.list.push({ id: this._floors.active, name: (r.here || 'Ground floor').slice(0, 40), snap: null });
        this._floorName = this._floors.list[0].name;
      }
      const nf = { id: 'fl_' + uid(), name: r.name.slice(0, 40), snap: this._blankFloorSnap() };
      this._floors.list.push(nf);
      this._switchFloor(nf.id);
      // A new floor has no map yet: choose one.
      if (typeof showToast === 'function') showToast('On “' + nf.name + '” now: choose its map.');
      setTimeout(() => this._openMapPicker(), 250);
    });
  },
  _switchFloor(id){
    const F = this._floors; if (!F) return;
    const cur = F.list.find(f => f.id === F.active), next = F.list.find(f => f.id === id);
    if (!next || next === cur) return;
    if (cur) cur.snap = this._snapshotMap();
    const snap = next.snap || this._blankFloorSnap();
    next.snap = null; F.active = next.id;
    this._floorName = next.name;
    this._closePanel && this._closePanel();
    this._saveFloors();
    this._restoreMapSnapshot(snap);
    this._pullTokensOnto();
    this._render();
  },
  _renameFloor(){
    const F = this._floors; if (!F) return;
    const cur = F.list.find(f => f.id === F.active); if (!cur) return;
    showModal('Rename this floor', [{ id: 'name', label: 'Name', value: cur.name }], 'Rename').then(r => {
      if (!r || !r.name) return;
      cur.name = r.name.slice(0, 40); this._floorName = cur.name;
      this._saveFloors(); this._saveMap(); this._render();
    });
  },
  // This floor goes — its map, walls, notes and tokens — and the floor
  // before it comes up. With one left, it's a plain map again.
  _removeFloor(){
    const F = this._floors; if (!F || F.list.length < 2) return;
    const cur = F.list.find(f => f.id === F.active);
    return showConfirm('Remove “' + cur.name + '”? Its map, walls, notes and tokens go with it.', { title: 'Remove this floor', confirmLabel: 'Remove', danger: true }).then(ok => {
      if (!ok) return;
      const i = F.list.indexOf(cur), next = F.list[i > 0 ? i - 1 : 1];
      const snap = next.snap || this._blankFloorSnap();
      F.list.splice(i, 1); next.snap = null; F.active = next.id;
      this._floorName = F.list.length > 1 ? next.name : null;
      this._saveFloors([cur.id]);
      this._restoreMapSnapshot(snap);
      this._render();
    });
  },
  // ─── Find walls ────────────────────────────────────────────────────────────
  // Build → Find walls…: drag a box round the rooms (or Whole map) — a title,
  // a legend or a compass outside it isn't searched, and the walls' thickness
  // is judged from the rooms — see what was found, dashed, switch the way of
  // reading the map if it's wrong, and keep them or not. Kept, they're walls
  // like any other: Build → Wall, click one to change or remove it.
  _findWalls(){
    if (!_mapBgImage || document.body.classList.contains('player-mode')) return;
    const b = this._body, stage = b && b.querySelector('#map-stage'); if (!stage) return;
    this._endWallFind();
    const wf = this._wallFind = { box: null, segs: null, mode: 'auto' };
    const bar = document.createElement('div');
    bar.className = 'map-place-hint'; bar.dataset.wallFind = '1';
    bar.innerHTML = '<span>Drag a box around the rooms to look in</span><button class="btn small" data-wf="all">Whole map</button><button class="btn small" data-wf="cancel">Cancel</button>';
    (b.querySelector('.bm-main') || b).appendChild(bar);
    wf.bar = bar;
    bar.addEventListener('click', e => {
      const a = e.target.closest('[data-wf]'); if (!a) return;
      e.stopPropagation();
      const k = a.dataset.wf;
      if (k === 'cancel') this._endWallFind();
      else if (k === 'all') this._runWallFind(null, 'auto');
      else if (k === 'keep') this._keepFoundWalls();
    });
    bar.addEventListener('change', e => {
      const s = e.target.closest('[data-wf="mode"]'); if (s){ this._runWallFind(wf.box, s.value); return; }
      const d = e.target.closest('[data-wf="doors"]'); if (d){ wf.doors = d.checked; this._renderAreas(); }
    });
    // The box: pressed and dragged on the map. (A click, not a box: the whole map.)
    const offBox = this._boxOnMap(() => this._wallFind === wf && !wf.segs, (box, rect) => {
      wf.rect = rect;
      const cs = this._csScreen() || 50;
      this._runWallFind(box.x1 - box.x0 < cs || box.y1 - box.y0 < cs ? null : box, 'auto');
    });
    const onKey = e => { if (e.key === 'Escape' && this._wallFind){ e.stopPropagation(); this._endWallFind(); } };
    document.addEventListener('keydown', onKey, true);
    wf.off = () => { offBox(); document.removeEventListener('keydown', onKey, true); };
    const endWf = () => { if (this._wallFind === wf) this._endWallFind(); };
    wf.endMode = endWf;
    this._modeStart(endWf, bar);
  },
  // ─── A group of tokens ─────────────────────────────────────────────────────
  // The party walking down a corridor, a pack of wolves: Shift+click tokens
  // (or Shift+drag a box over them) and they move together — drag any one,
  // or the arrow keys. Esc, or a click on the bare map, lets them go. The
  // DM's, on this screen.
  _groupToggle(id){
    const g = this._group || (this._group = new Set());
    if (g.has(id)) g.delete(id); else g.add(id);
    this._renderTokens();
    if (this._groupPickPaint) this._groupPickPaint();
    else if (g.size === 2 && typeof showToast === 'function') showToast('Tokens together: drag one to move them all (Esc lets go).');
  },
  // A group without Shift — a tablet has none: the token panel's "Move with
  // others…" puts this one in, then a tap on each of the others puts it in
  // (or, again, takes it out). Done, Esc, the bare map or another tool ends
  // the picking; the group stays — drag one and they all go.
  _groupPickStart(t){
    const b = this._body; if (!b || document.body.classList.contains('player-mode')) return;
    this._endMode();
    const g = this._group || (this._group = new Set());
    if (t) g.add(t.id);
    this._groupPick = true;
    b.querySelector('.map-place-hint')?.remove();
    const hint = document.createElement('div');
    hint.className = 'map-place-hint'; hint.setAttribute('data-group-pick', '');
    hint.innerHTML = '<span></span><button class="btn small" data-group-done>Done</button>';
    (b.querySelector('.bm-main') || b).appendChild(hint);
    const paint = () => { const sp = hint.querySelector('span'); if (sp) sp.textContent = g.size > 1 ? g.size + ' together — tap more, or one again to leave it out' : 'Tap the tokens that move with ' + ((t && t.label) || 'it'); };
    this._groupPickPaint = paint; paint();
    const onKey = e => { if (e.key === 'Escape'){ e.stopPropagation(); this._endMode(); } };
    const done = () => {
      this._modeDone(done); this._groupPick = false; this._groupPickPaint = null; hint.remove();
      document.removeEventListener('keydown', onKey, true);
      if (g.size < 2) g.clear();
      else if (typeof showToast === 'function') showToast(g.size + ' tokens together: drag one to move them all.');
      this._renderTokens();
    };
    hint.querySelector('[data-group-done]').addEventListener('click', e => { e.stopPropagation(); this._endMode(); });
    document.addEventListener('keydown', onKey, true);
    this._modeStart(done, hint);
    this._selected = null; this._closePanel(); this._renderTokens();
  },
  _groupClear(){ if (!this._group || !this._group.size) return; this._group.clear(); this._renderTokens(); },
  _groupBox(box){
    const g = this._group || (this._group = new Set()), was = g.size;
    (this._tokens || []).forEach(t => { if (t && t.x != null && t.x >= box.x0 && t.x <= box.x1 && t.y >= box.y0 && t.y <= box.y1) g.add(t.id); });
    this._renderTokens();
    if (g.size > 1 && was < 2 && typeof showToast === 'function') showToast(g.size + ' tokens together: drag one to move them all (Esc lets go).');
  },
  // A box dragged on the map — mouse, pen or finger — while active() says
  // so: done(box in stage px, its outline on the map). Returns the off switch.
  _boxOnMap(active, done){
    const b = this._body;
    const onDown = e => {
      if (!active(e)) return;
      const st = b.querySelector('#map-stage');
      if (!st || !st.contains(e.target) || (e.button != null && e.button !== 0)) return;
      e.preventDefault(); e.stopPropagation();
      const p0 = this._stagePoint(e.clientX, e.clientY, st);
      const rect = document.createElement('div'); rect.className = 'map-wall-box'; st.appendChild(rect);
      const place = p => { const x = Math.min(p0.x, p.x), y = Math.min(p0.y, p.y); rect.style.cssText = 'left:' + x + 'px;top:' + y + 'px;width:' + Math.abs(p.x - p0.x) + 'px;height:' + Math.abs(p.y - p0.y) + 'px'; };
      place(p0);
      const mv = ev => place(this._stagePoint(ev.clientX, ev.clientY, st));
      const up = ev => {
        document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', up);
        const p = this._stagePoint(ev.clientX, ev.clientY, st);
        done({ x0: Math.min(p0.x, p.x), y0: Math.min(p0.y, p.y), x1: Math.max(p0.x, p.x), y1: Math.max(p0.y, p.y) }, rect);
      };
      document.addEventListener('pointermove', mv); document.addEventListener('pointerup', up);
    };
    b.addEventListener('pointerdown', onDown, true);
    return () => b.removeEventListener('pointerdown', onDown, true);
  },
  // A wall's menu → Remove walls and doors in an area: drag a box; every wall
  // and door whose middle is in it goes (Undo puts them back) — the stray
  // walls Find walls drew round a legend, all at once.
  _removeWallsInBox(){
    const b = this._body; if (!b) return;
    this._endWallFind();
    const bar = document.createElement('div');
    bar.className = 'map-place-hint'; bar.dataset.wallErase = '1';
    bar.innerHTML = '<span>Drag a box over the walls and doors to remove</span><button class="btn small" data-we="cancel">Cancel</button>';
    (b.querySelector('.bm-main') || b).appendChild(bar);
    let off = null;
    const key = e => { if (e.key === 'Escape'){ e.stopPropagation(); end(); } };
    const end = () => { this._modeDone(end); if (off) off(); off = null; bar.remove(); document.removeEventListener('keydown', key, true); this._wallErasing = false; };
    this._modeStart(end, bar);
    bar.addEventListener('click', e => { if (e.target.closest('[data-we="cancel"]')){ e.stopPropagation(); end(); } });
    this._wallErasing = true;
    off = this._boxOnMap(() => this._wallErasing, (box, rect) => {
      rect.remove(); end();
      const inside = w => { const p = w.pts, n = p.length, mx = (+p[0] + +p[n - 2]) / 2, my = (+p[1] + +p[n - 1]) / 2; return mx >= box.x0 && mx <= box.x1 && my >= box.y0 && my <= box.y1; };
      const gone = this._walls().filter(inside);
      if (!gone.length){ if (typeof showToast === 'function') showToast('No walls or doors in that box.'); return; }
      this._drawings = this._drawings.filter(s => !gone.includes(s));
      this._saveMap(); this._render();
      if (typeof showToast === 'function') showToast(gone.length + ' removed. Undo (Ctrl+Z) puts them back.');
    });
    document.addEventListener('keydown', key, true);
  },
  // Look (in the box, or everywhere), and show what was found.
  _runWallFind(box, mode){
    const wf = this._wallFind, img = _mapBgImage; if (!wf || !img) return;
    wf.box = box;
    const natW = this._bgMapNaturalW || img.naturalWidth, toImg = img.naturalWidth / natW, sc = this._bgMapScale || 1;
    const crop = box ? (() => {
      const x = Math.max(0, box.x0 / sc * toImg), y = Math.max(0, box.y0 / sc * toImg);
      return { x, y, w: Math.max(1, Math.min(img.naturalWidth, box.x1 / sc * toImg) - x), h: Math.max(1, Math.min(img.naturalHeight, box.y1 / sc * toImg) - y) };
    })() : null;
    wf.bar.innerHTML = '<span>Looking for walls…</span>';
    setTimeout(() => {
      if (this._wallFind !== wf) return;
      let R = null; try { R = sktDetectWalls(img, this._cellSize * toImg, { mode, crop }); } catch(e){ R = null; }
      const segs = R ? R.segs.map(s => s.map(v => v / toImg * sc)) : [];
      wf.segs = segs; wf.mode = R ? R.info.mode : mode;
      // Doors in the gaps between wall ends that line up — on by default
      // where the walls were drawn (their gaps are the doors drawn in them).
      wf.gaps = R && R.segs.length ? sktWallGaps(R.segs, this._cellSize * toImg).map(s => s.map(v => v / toImg * sc)) : [];
      if (wf.doors == null) wf.doors = wf.mode === 'line';
      const sel = '<select data-wf="mode" title="How this map draws its walls"><option value="line"' + (wf.mode === 'line' ? ' selected' : '') + '>Drawn walls (lines)</option><option value="edge"' + (wf.mode === 'edge' ? ' selected' : '') + '>Edges of the floor</option></select>';
      wf.bar.innerHTML = (segs.length ? '<span>Found ' + segs.length + ' wall' + (segs.length === 1 ? '' : 's') + '</span>' : '<span>No walls found here</span>')
        + sel + (wf.gaps.length ? '<label class="wf-doors" title="A door in each gap between wall ends that line up (closed: it blocks sight until opened)"><input type="checkbox" data-wf="doors"' + (wf.doors ? ' checked' : '') + '> Doors in the ' + wf.gaps.length + ' gap' + (wf.gaps.length === 1 ? '' : 's') + '</label>' : '')
        + (segs.length ? '<button class="btn small primary" data-wf="keep">Keep them</button>' : '') + '<button class="btn small" data-wf="cancel">Cancel</button>';
      if (wf.rect){ wf.rect.remove(); wf.rect = null; }
      this._renderAreas();
    }, 30);
  },
  _keepFoundWalls(){
    const wf = this._wallFind; if (!wf || !wf.segs || !wf.segs.length) return;
    const n = wf.segs.length, id = () => 'wall_' + (typeof uid === 'function' ? uid() : Math.random().toString(36).slice(2));
    wf.segs.forEach(s => this._drawings.push({ k: 'tpl', id: id(), shape: 'wall', pts: s.map(v => Math.round(v * 10) / 10) }));
    const nd = wf.doors && wf.gaps ? wf.gaps.length : 0;
    if (nd) wf.gaps.forEach(s => this._drawings.push({ k: 'tpl', id: id(), shape: 'wall', door: true, pts: s.map(v => Math.round(v * 10) / 10) }));
    this._endWallFind();
    this._saveMap(); this._render();
    if (typeof showToast === 'function') showToast(n + ' wall' + (n === 1 ? '' : 's') + (nd ? ' and ' + nd + ' door' + (nd === 1 ? '' : 's') : '') + ' added.' + (nd ? ' Click a door’s handle to open it; right-click it to lock it.' : ' Click one with Build → Wall up to change or remove it.'));
  },
  _endWallFind(){
    const wf = this._wallFind; if (!wf) return;
    this._wallFind = null;
    if (wf.endMode) this._modeDone(wf.endMode);
    if (wf.off) wf.off();
    if (wf.bar) wf.bar.remove();
    if (wf.rect) wf.rect.remove();
    this._renderAreas();
  },
  // Up or down the stairs: token t onto floor id, where it stands now.
  _tokenToFloor(t, id){
    const F = this._floors; if (!F || !t) return;
    const dest = F.list.find(f => f.id === id); if (!dest || id === F.active) return;
    if (!dest.snap) dest.snap = this._blankFloorSnap();
    dest.snap.tokens = (dest.snap.tokens || []).concat([JSON.parse(JSON.stringify(t))]);
    this._tokens = this._tokens.filter(x => x !== t);
    this._closePanel && this._closePanel();
    this._saveFloors(); this._saveMap(); this._render();
    if (typeof showToast === 'function') showToast((t.label || 'The token') + ' is on “' + dest.name + '” now.');
  },

  // Remove an uploaded map from the server if — and only if — nothing still
  // wants it: not the map on screen, not a saved map on this device, and not
  // a saved map on any other DM device (the shared refs). Anything uncertain
  // keeps it. A leaked upload costs storage; a deleted one costs a map.
  //
  // The one race left: another DM device saving this exact upload between
  // the refs read and the delete. For that, the other device must have been
  // showing it — and it is being retired because this device just replaced
  // it as the table's map. Accepted rather than locked against.
  async _retireBlob(path){
    const id = this._blobIdOf(path);
    if (!id) return false;
    if (id === this._blobIdOf(this._bgMapPath)) return false;
    if (id === this._blobIdOf(this._swapHeldPath)) return false;   // an undo would bring it back
    if (this._localSavedBlobIds().has(id)) return false;
    if (typeof window.sktMapBlobRefs !== 'function'
        || typeof window.sktMapBlobDelete !== 'function') return false;
    const refs = await window.sktMapBlobRefs(null);
    if (!refs) return false;
    if (Object.keys(refs).some(k => refs[k] === id)) return false;
    this._blobCache.delete(id);
    return window.sktMapBlobDelete(id);
  },

  // Record the upload a saved map depends on, forget the entries that were
  // replaced or dropped, then retire any upload nothing wants any more.
  async _updateSavedRefs(added, removed){
    if (typeof window.sktMapBlobRefs !== 'function') return;
    const addId = added ? this._blobIdOf(added.snapshot && added.snapshot.bgMapPath) : null;
    const gone  = (removed || []).filter(Boolean);
    if (!addId && !gone.length) return;
    const refs = await window.sktMapBlobRefs(m => {
      gone.forEach(g => { delete m[g.id]; });
      if (addId) m[added.id] = addId;
    });
    if (!refs) return;
    for (const g of gone) await this._retireBlob(g.snapshot && g.snapshot.bgMapPath);
  },

  // Saved maps made before the refs existed, or restored from a backup, are
  // not in them — so another device's cleanup could not see them and could
  // delete their uploads. Re-assert this device's entries. Never REMOVES
  // anything: an entry this device does not recognise may be another
  // device's saved map.
  _reconcileSavedRefs(){
    if (document.body.classList.contains('player-mode')) return;
    if (typeof window.sktMapBlobRefs !== 'function') return;
    const mine = (this._savedMaps || [])
      .map(m => [m.id, this._blobIdOf(m.snapshot && m.snapshot.bgMapPath)])
      .filter(p => p[0] && p[1]);
    if (!mine.length) return;
    window.sktMapBlobRefs(m => { mine.forEach(([sid, bid]) => { m[sid] = bid; }); });
  },
  // Whether to draw the grid overlay. Some 5etools maps already have a grid
  // baked into the image — the user can hide ours so the two don't clash.
  _showGrid: true,
  // Grid style: 'square' (classic) | 'hex' (flat-top hexagons) | 'none'.
  // Persisted; back-compat — loaded from `showGrid` when absent.
  _gridType: 'square',
  // Cell-highlight overlay: when true, paints a translucent fill on the cell
  // under the cursor (square or hex). Helps the DM call out the targeted
  // square in theater-of-the-mind moments. Persisted.
  _cellHighlight: false,
  // Runtime-only hover cell tracker (not persisted). For square grids this is
  // {col,row}; for hex grids it's {q,r} axial coords.
  _hoverCell: null,
  // WORLD scale. 1 = natural pixel size. Synced — and, crucially, it defines
  // the units that token x/y and drawing points are stored in (see
  // _scaleTokensTo). It is therefore FROZEN during normal use: only a map
  // swap or a saved-map restore may change it. Zooming does NOT touch it;
  // that's _viewScale below.
  _bgMapScale: 1,
  // VIEW scale — this device's own zoom, layered on top of _bgMapScale as a
  // CSS transform. Per-device and per-window-role, never synced, never
  // written by _saveMap. A phone can sit at 3x while a desktop sits at 0.5x
  // and their token coordinates still agree, because neither one rewrote
  // them. Effective on-screen scale = _bgMapScale * _viewScale.
  _viewScale: 1,
  // True until this device has fitted the CURRENT map. Set in mount() when
  // the stored view state is for a different map than the one now loaded.
  _pendingRefit: false,
  // Whether token drops snap to the cellSize grid. Default off — free movement
  // works better with maps that have their own printed grids. Persisted.
  _snapToGrid: false,
  // Bg scale that token positions are currently aligned to. Tracks _bgMapScale
  // at the moment of the last token-scale adjustment, so `_scaleTokensTo` can
  // compute the correct ratio even across multiple scale changes.
  _lastTokenScale: 1,
  // True when the current scale was set by Fit/auto-fit (vs. wheel/slider).
  // Used by the ResizeObserver to decide whether a panel resize should re-fit
  // the map: if the user manually zoomed, don't yank them back to fit.
  _isFitted: false,
  _resizeObserver: null,
  // Whether the toolbar is hidden to maximize map space. Persisted in localStorage.
  _toolbarHidden: (function(){ try { return localStorage.getItem('skt-bm-toolbar-hidden') === '1'; } catch(e){ return false; } })(),
  // Pencil annotations. Each entry is { c:color, s:size, p:[x1,y1,x2,y2,...], at }
  // (at: when it was begun, which names its sync entry and keeps the order;
  // strokes from before it existed have none)
  // — a flat int array keeps the JSON small for Firebase/localStorage.
  _drawings: [],
  _drawColor: '#ff4040',
  _drawSize: 4,
  // Pencil widths, in map pixels at the map's own scale. Remembered per
  // device: a player on a phone who wants a fat marker for circling things
  // shouldn't have to pick it again every visit.
  DRAW_SIZES: [2, 4, 8, 16],
  _setDrawSize(v){
    if (!this.DRAW_SIZES.includes(v)) return;
    this._drawSize = v;
    try { localStorage.setItem('skt-draw-size-v1', String(v)); } catch(e){}
  },
  _loadDrawSize(){
    let v = NaN; try { v = parseInt(localStorage.getItem('skt-draw-size-v1')); } catch(e){}
    if (this.DRAW_SIZES.includes(v)) this._drawSize = v;
  },
  // Natural dimensions of the loaded image — derived from the Image object,
  // not persisted (re-read on next load).
  _bgMapNaturalW: 0,
  // An uploaded map's ORIGINAL size. What other devices fetch is a shrunk
  // copy (it has to fit in Firebase), and sizing the map by that copy gave
  // them a smaller grid than the DM's — tokens and drawings, which are stored
  // in map pixels, landed in the wrong places on every phone. The copy is
  // drawn at this size instead, so the geometry is the same everywhere.
  _bgMapSize: null,
  _bgMapNaturalH: 0,
  // Picker caches — survive panel re-renders, populated lazily.
  _adventures: null,
  _mapsByAdv: {},
  // Saved-maps library: [{id, name, ts, snapshot:{...}}]. Lets the DM keep
  // multiple full map states (tokens, fog, drawings, grid offset, etc.) and
  // bounce between them — tavern → ambush → dungeon → boss room — without
  // rebuilding each one. Persisted under its own localStorage key so it
  // doesn't bloat the active-map blob.
  _savedMaps: [],
  // Set of 5etools map paths the user has starred. Lets the DM build a
  // personal quick-access list of favorite adventure maps without scrolling
  // through 100+ adventures every session. Persisted as an array under its
  // own localStorage key.
  _starredMaps: null,

  mount(body){
    this._body=body;
    try{
      const raw=localStorage.getItem('skt-battlemap-v1');
      if(raw){const d=JSON.parse(raw);this._tokens=d.tokens||[];this._cellSize=d.cellSize||50;this._cols=d.cols||24;this._rows=d.rows||18;this._bgColor=d.bgColor||'#1a2a1a';
        if(d.fog){this._fog=new Set(d.fog);}else{this._fog=null;}
        this._bgMapPath = d.bgMapPath || null;
        this._showGrid = d.showGrid !== false; // default on
        // gridType new in v3 — fall back to legacy showGrid (square or none).
        this._gridType = d.gridType || (this._showGrid ? 'square' : 'none');
        // Keep the two in sync — 'square' or 'hex' both imply showGrid=true.
        this._showGrid = this._gridType !== 'none';
        this._cellHighlight = !!d.cellHighlight;
        this._bgMapScale = d.bgMapScale || 1;
        this._floorName = d.floorName || null;
        this._exploreEpoch = d.exploreEpoch || 0;
        this._bgMapSize = d.bgMapSize || null;
        this._snapToGrid = !!d.snapToGrid;
        this._gridOffsetX = d.gridOffsetX || 0;
        this._gridOffsetY = d.gridOffsetY || 0;
        // Settings sidebar state (new in v2 — defaults preserve old look).
        this._mapRotation   = d.mapRotation   || 0;
        this._ftPerCell     = +d.ftPerCell > 0 ? +d.ftPerCell : 5;
        this._diagRule      = d.diagRule || 'five';
        this._fogHardness   = (d.fogHardness   != null) ? d.fogHardness   : 50;
        this._light         = d.light || 'bright';
        this._gridOpacity   = (d.gridOpacity   != null) ? d.gridOpacity   : 60;
        this._gridColor     = d.gridColor || null;
        this._gridWidth     = (d.gridWidth     != null) ? d.gridWidth     : 1;
        this._tokensVisible = d.tokensVisible !== false;
        this._namesVisible  = d.namesVisible  !== false;
        this._pcsVisible    = d.pcsVisible    !== false;
        this._npcsVisible   = d.npcsVisible   !== false;
        this._fogPaintMode  = d.fogPaintMode || 'reveal';
        // Brush behavior: 'grid' snaps to cells (existing); 'free' is pixel-level.
        // Shape applies to both modes — 'square' keeps the original block stamp.
        this._fogBrushMode  = d.fogBrushMode  || 'grid';
        this._fogBrushShape = d.fogBrushShape || 'square';
        // Free-mode strokes — stored in cell-fraction coords so they survive zoom.
        // {xc, yc, r, op:'reveal'|'hide', shape:'square'|'circle'}
        this._fogStrokes    = Array.isArray(d.fogStrokes) ? d.fogStrokes : [];
      }
      // Migrate any tokens that still use grid-cell coords (gx, gy) to pixel
      // coords (x, y). New code stores tokens in stage pixels; the cellSize
      // grid is now optional/decorative.
      const cs0 = this._cellSize;
      this._tokens.forEach(t => {
        if (t.x == null && t.gx != null){
          const sz = t.size || 1;
          t.x = (t.gx + sz/2) * cs0;
          t.y = (t.gy + sz/2) * cs0;
        }
        delete t.gx; delete t.gy;
      });
      // Track the bg scale tokens are currently aligned to so future scale
      // changes can move them proportionally.
      this._lastTokenScale = this._bgMapScale || 1;
      // Pencil annotations
      this._drawings = Array.isArray(d.drawings) ? d.drawings : [];
    }catch(e){}
    // Saved-maps library — separate key so it survives independent of the
    // active-map blob. Stays an empty array on first run / corrupt JSON.
    try {
      const raw = localStorage.getItem('skt-battlemap-saved-v1');
      if (raw){
        const d = JSON.parse(raw);
        if (Array.isArray(d.saved)) this._savedMaps = d.saved;
        if (d.gone && typeof d.gone === 'object') this._savedGone = d.gone;
      }
    } catch(e){}
    // After sign-in, not now: before it the rules answer permission_denied.
    if (typeof window.sktRealtimeReady === 'function'){
      window.sktRealtimeReady().then(() => this._reconcileSavedRefs());
    }
    // Starred adventure-map paths — separate key; stored as an array but
    // held as a Set in memory for O(1) lookup during render.
    try {
      const raw = localStorage.getItem('skt-battlemap-starred-v1');
      const arr = raw ? JSON.parse(raw) : [];
      this._starredMaps = new Set(Array.isArray(arr) ? arr : []);
    } catch(e){ this._starredMaps = new Set(); }
    // Restore THIS window's zoom. Read here rather than in the panel object
    // literal (the _toolbarHidden idiom) because body.player-mode is added by
    // initPlayerView() long after this file parses — reading at parse time
    // would always pick the DM key, so a player window would inherit the DM's
    // zoom on every load.
    const _vs = this._loadViewState();
    this._viewScale = (_vs && _vs.v > 0) ? _vs.v : 1;
    // Re-fit if the stored zoom was chosen for a different map — e.g. this
    // device was closed while the DM swapped maps. Otherwise a phone reopens
    // showing a corner of a map it has never fitted.
    //
    // ALSO re-fit whenever the stored zoom came from a Fit rather than from
    // the user, because a fit means "fill THIS viewport" and is worthless once
    // the viewport differs. Storing only the path let a fit computed against a
    // 1207x784 box be restored into a 373x555 phone: measured 0.402 where the
    // correct fit was 0.120, i.e. the map rendered 3.3x too big, and it stuck
    // because nothing ever invalidated it. `f` is absent on states written
    // before this, so treat missing as a fit — that repairs existing devices
    // on their next open. A MANUAL zoom is a deliberate choice and is kept.
    const _wasFit = !_vs || _vs.f !== false;
    this._pendingRefit = !_vs || _vs.p !== (this._bgMapPath || '') || _wasFit;
    // Undo baseline = the state as loaded. Set before the first _saveMap so
    // the first edit of a session has something to return to.
    this._undoStack.length = 0; this._redoStack.length = 0;
    this._lastCommitted = this._undoSnapshot();
    this._loadDrawSize();
    // Catch up on anyone added to the tracker while this panel was closed.
    // The save()-driven reconciler skips a fight whose map has never been
    // created — there is nowhere to put a token before a map exists — and
    // the roster signature then stops it retrying. Opening the map is that
    // moment, so it forces a pass regardless of the signature.
    if (typeof sktEnsureCombatTokens === 'function'){
      try { sktEnsureCombatTokens(true); } catch(e){}
    }
    this._render();
    if (this._bgMapPath) this._loadBgFromPath(this._bgMapPath, this._pendingRefit);
    this._startBroadcast();
    this._startUndoKeys();
    this._startMapKeys();
    // Watch the panel body for size changes (window resize). When the map is
    // currently in "fit" mode, re-fit on resize so it always fills the new
    // viewport. Doesn't interfere with manual wheel/slider zoom — _isFitted
    // is false in that case.
    if (typeof ResizeObserver === 'function'){
      if (this._resizeObserver) this._resizeObserver.disconnect();
      let _resizeTimer = null;
      this._resizeObserver = new ResizeObserver(() => {
        this._fitToolbar();
        if (!this._isFitted || !_mapBgImage) return;
        clearTimeout(_resizeTimer);
        _resizeTimer = setTimeout(() => this._fitMapToView(), 80);
      });
      this._resizeObserver.observe(body);
    }
  },
  unmount(){
    this._endMode();
    if (this._resizeObserver){ this._resizeObserver.disconnect(); this._resizeObserver = null; }
    if (this._docMouseUp){ document.removeEventListener('mouseup', this._docMouseUp); this._docMouseUp = null; }
    // Drop any queued repaint — its callback would run against a torn-down body.
    if (this._rafPending){
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._rafPending);
      else clearTimeout(this._rafPending);
      this._rafPending = null; this._dirty = {};
    }
    this._saveMap();
    this._stopBroadcast();
    this._stopUndoKeys();
    this._stopMapKeys();
    // Would otherwise fire against a torn-down body.
    clearTimeout(this._requalityTimer); this._requalityTimer = null;
    if (this._scrollRaf){
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this._scrollRaf);
      this._scrollRaf = null;
    }
    // The scroll listener is on #map-scroll, which dies with the body, but
    // drop the reference so a later mount rebinds cleanly.
    this._onScrollBound = null;
    this._body = null;
  },

  // `derived`: a change that only mirrors the tracker (a token's label, death
  // or conditions) — saved, but not an undo step of its own: the tracker's
  // undo puts it back, and an entry here would be undone in its place.
  _saveMap(derived){
    // Undo is captured HERE rather than at each mutation site. There are 20+
    // places that change tokens/fog/drawings, every one of them ends in
    // _saveMap(), and hooking them individually would guarantee a missed one.
    // Snapshotting on commit also gets the granularity right for free: a fog
    // drag, a token drag and a pencil stroke each save once, at the end.
    if (!document.body.classList.contains('player-mode') && (this._drawings || []).some(s => s && s.k === 'tpl' && s.shape === 'aura' && !(this._tokens || []).some(k => k.id === s.tok)))
      this._drawings = this._drawings.filter(s => !(s && s.k === 'tpl' && s.shape === 'aura' && !(this._tokens || []).some(k => k.id === s.tok)));
    // (a creature walked into a spell's area, or the area was moved onto it)
    if (!document.body.classList.contains('player-mode') && (this._drawings || []).some(s => s && s.zone) && typeof sktSweepSoon === 'function') sktSweepSoon(250);
    if (derived === true){ this._lastCommitted = this._undoSnapshot(); }
    else this._captureUndo();
    try{
      const fogArr=this._fog?Array.from(this._fog):null;
      localStorage.setItem('skt-battlemap-v1',JSON.stringify({tokens:this._tokens,cellSize:this._cellSize,cols:this._cols,rows:this._rows,bgColor:this._bgColor,fog:fogArr,bgMapPath:this._bgMapPath,showGrid:this._showGrid,gridType:this._gridType,cellHighlight:this._cellHighlight,bgMapScale:this._bgMapScale,bgMapSize:this._bgMapSize||null,snapToGrid:this._snapToGrid,floorName:this._floorName||null,exploreEpoch:this._exploreEpoch||0,drawings:this._drawings,gridOffsetX:this._gridOffsetX,gridOffsetY:this._gridOffsetY,mapRotation:this._mapRotation,ftPerCell:this._ftPerCell,diagRule:this._diagRule||'five',fogHardness:this._fogHardness,light:this._light||'bright',gridOpacity:this._gridOpacity,gridColor:this._gridColor,gridWidth:this._gridWidth,tokensVisible:this._tokensVisible,namesVisible:this._namesVisible,pcsVisible:this._pcsVisible,npcsVisible:this._npcsVisible,fogPaintMode:this._fogPaintMode,fogBrushMode:this._fogBrushMode,fogBrushShape:this._fogBrushShape,fogStrokes:this._fogStrokes}));
    }catch(e){
      // Fog sets and freehand strokes grow without bound on large maps — this
      // is a realistic place to hit the quota, and silently dropping the write
      // meant losing everything revealed this session.
      if (typeof warnStorageFailure === 'function') warnStorageFailure('battle map', e);
    }
    this._broadcast();
    this._notifyMapChanged();
  },

  // Tell the other panels the map moved.
  //
  // The Turn View only ever redrew off save() — the COMBAT save — and a token
  // move does not touch combat state, so dragging someone on the battle map
  // left the Turn View's picture stale until something else happened to
  // re-place it. Hovering to enlarge did, which is why it looked like the map
  // had to be expanded before it would update.
  //
  // BroadcastChannel cannot do this job: it never delivers to the context
  // that posted, and both panels live in the same tab. Same shape as the
  // _syncFromCombat dispatch in save() — panels opt in by defining the hook,
  // so nothing here needs a list of who is listening.
  // Hit points live in the tracker, the rings live here, and save() is the
  // one place every change to a combatant passes through. Signature-guarded
  // so the common save (nothing the map draws changed) costs one string
  // compare rather than a full token re-render.
  _syncFromCombat(){
    if (!this._body || this._drag) return;
    // A character's face is drawn from the party (_tokenFace), so a new
    // picture is a reason to redraw too.
    // So is a picture given a monster in the tracker (it's on its token too),
    // and whose turn it is (the ring).
    const face = p => { const f = String(p.portrait || p.icon || ''); return f.length + f.slice(-24); };
    const turn = '@' + (+state.combatRound || 0) + ':' + (state.activeCombatantId == null ? '' : state.activeCombatantId);
    // The turn moved on: the map goes to whose it is (see _followTurn). Not
    // the first look — opening the map mid-fight keeps its own view.
    if (turn !== this._turnSeen){
      const first = this._turnSeen === undefined;
      this._turnSeen = turn;
      if (!first) setTimeout(() => this._followTurn(), 0);
    }
    const sig = (state.combatants || [])
      .map(c => c.id + ':' + (c.hp || 0) + ':' + (c.hpMax || 0) + ':' + (c.dead ? 1 : 0) + ':' + face(c)).join('|')
      + '#' + (state.party || []).map(p => p.id + ':' + face(p)).join('|') + turn;
    if (sig === this._woundSig) return;
    this._woundSig = sig;
    // Only hit points moved (the same creatures, alive or dead as before, the
    // same faces): the wound tint and the tooltip, in place. Rebuilding every
    // token for one point of damage cost ~35 ms a hit in a big fight.
    const struct = (state.combatants || []).map(c => c.id + ':' + (c.dead ? 1 : 0) + ':' + face(c)).join('|')
      + '#' + (state.party || []).map(p => p.id + ':' + face(p)).join('|');
    const els = this._body.querySelectorAll('.map-token');
    if (struct === this._structSig && els.length){
      els.forEach(el => {
        const t = (this._tokens || []).find(x => x && x.id === el.dataset.tid); if (!t) return;
        el.classList.remove('wound-low', 'wound-half');
        const w = this._woundOf(t); if (w) el.classList.add(w);
        el.classList.toggle('turn', this._isTurn(t));
        el.title = this._tokenTitle(t) + (t.hidden ? ' · hidden from players' : '');
      });
      if ((+state.combatRound > 0 ? state.activeCombatantId : null) !== this._namesTurn) this._fitTokenNames();
      this._footMove();
      return;
    }
    this._structSig = struct;
    this._renderTokens();
  },
  _woundSig: null, _structSig: null,

  _notifyMapChanged(){
    if (typeof panelDefs === 'undefined') return;
    for (const id in panelDefs){
      const d = panelDefs[id];
      if (d && d !== this && typeof d._syncFromMap === 'function'){
        try { d._syncFromMap(); } catch(e){}
      }
    }
  },

  // ─── Undo / redo ───────────────────────────────────────────────────────────
  // Snapshot-based, not command-based: the undoable state is small (~20 KB
  // serialized) and inverse-operations for fog brushes and multi-cell drags
  // would be far more code and far easier to get subtly wrong.
  //
  // Deliberately covers CONTENT only — tokens, fog, fog strokes, drawings.
  // Grid size, alignment, rotation, zoom and the map image are excluded: Ctrl+Z
  // silently swapping the map back would be a worse surprise than not undoing.
  _undoStack: [],
  _redoStack: [],
  _lastCommitted: null,   // state as of the last save = the next undo target
  _undoRestoring: false,
  // A save that is part of a map swap settling in — the new map's grid fitted,
  // tokens past its edge pulled on — and so part of the swap's one Undo, not
  // a step of its own. As one, it sat on top: the first Undo only moved two
  // tokens back, and once a phone's update made it stale it refused, and the
  // swap under it couldn't be reached.
  _saveSettling(){
    const was = this._undoRestoring;
    this._undoRestoring = true;
    try { this._saveMap(); } finally { this._undoRestoring = was; }
  },
  _UNDO_MAX: 30,

  _undoSnapshot(){
    return JSON.stringify({
      tokens: this._tokens || [],
      fog: this._fog ? Array.from(this._fog) : null,
      fogStrokes: this._fogStrokes || [],
      drawings: this._drawings || [],
    });
  },

  // Called at the top of _saveMap. Pushes the PREVIOUS committed state, so the
  // stack holds states to return to rather than states just created.
  _captureUndo(){
    const cur = this._undoSnapshot();
    if (this._undoRestoring){ this._lastCommitted = cur; return; }
    // (a change the app's undo is already taking whole — the map with it)
    if (typeof sktUndoCovers === 'function' && sktUndoCovers('skt-battlemap-v1')){ this._lastCommitted = cur; return; }
    if (this._lastCommitted != null && this._lastCommitted !== cur){
      const prev = this._lastCommitted, epoch = this._undoEpoch;
      if (typeof sktUndoRecordCustom === 'function'){
        // Into the app's one history, quietly: a toast on every pencil
        // stroke would be noise. It is stale once another device has
        // changed the map (the epoch moves), and refuses rather than
        // reverting their work — the rule the map's own stack kept.
        sktUndoRecordCustom('Map change', () => this._restoreSnapshot(prev), () => this._restoreSnapshot(cur),
                            { quiet: true, valid: () => epoch === this._undoEpoch });
      } else {
        this._undoStack.push(prev);
        if (this._undoStack.length > this._UNDO_MAX) this._undoStack.shift();
        this._redoStack.length = 0;
      }
      this._updateUndoButtons();
    }
    this._lastCommitted = cur;
  },
  _undoEpoch: 0,
  // Put the map back to a snapshot and send it to the other devices. Works
  // with the window closed too: the state lives on the panel either way.
  _restoreSnapshot(s){
    this._undoRestoring = true;
    try {
      if (!this._applyUndoSnapshot(s)) return;
      this._saveMap();
    } finally { this._undoRestoring = false; }
    this._closePanel?.();
    this._lastTokenHash = null;
    if (this._body) this._repaintLayers({ drawings: true, tokens: this._tokens });
    this._updateUndoButtons();
  },

  _applyUndoSnapshot(s){
    let d; try { d = JSON.parse(s); } catch(e){ return false; }
    this._tokens     = d.tokens || [];
    this._fog        = d.fog ? new Set(d.fog) : null;
    this._fogStrokes = d.fogStrokes || [];
    this._drawings   = d.drawings || [];
    this._selected   = null;   // the selected token may no longer exist
    return true;
  },

  _undoRedo(back){
    const from = back ? this._undoStack : this._redoStack;
    const to   = back ? this._redoStack : this._undoStack;
    if (!from.length){
      if (typeof showToast === 'function') showToast(back ? 'Nothing to undo' : 'Nothing to redo');
      return;
    }
    const cur = this._undoSnapshot();
    const target = from[from.length - 1];
    // _undoRestoring keeps _captureUndo from treating this restore as a fresh
    // action — otherwise undo would push its own result and you could never
    // get further back than one step.
    this._undoRestoring = true;
    let ok = false;
    try {
      ok = this._applyUndoSnapshot(target);
      if (ok) this._saveMap();  // propagate: an undo should reach other devices
    } finally { this._undoRestoring = false; }
    // Move the stacks only once the restore has actually landed. This used to
    // pop `from` and push `to` up front and then bail on a parse failure,
    // which discarded the target step and left a bogus entry on the other
    // stack — the one state where undo history is worth being careful with.
    if (!ok) return;
    from.pop();
    to.push(cur);
    if (to.length > this._UNDO_MAX) to.shift();
    this._closePanel?.();
    // Force the token pass: _repaintLayers skips it when the hash matches, and
    // a restore must always redraw regardless of what the last hash was.
    this._lastTokenHash = null;
    this._repaintLayers({ drawings: true, tokens: this._tokens });
    this._updateUndoButtons();
  },
  // The toolbar's buttons are the app's undo now, the same as Ctrl+Z.
  _undo(){ if (typeof sktUndo === 'function') sktUndo(); else this._undoRedo(true); },
  _redo(){ if (typeof sktRedo === 'function') sktRedo(); else this._undoRedo(false); },

  // A remote change means the stack now describes a history that no longer
  // matches shared state — undoing across it would silently revert someone
  // else's work. Drop it and re-baseline instead.
  _resetUndoBaseline(){
    this._undoEpoch++;                 // map entries in the shared history go stale
    this._undoStack.length = 0;
    this._redoStack.length = 0;
    this._lastCommitted = this._undoSnapshot();
    this._updateUndoButtons();
  },

  // The toolbar on one row. At the window's usual 680px its buttons ran
  // past the edge and Undo, Redo and ⚙ sat on a second row of their own, a
  // strip of map gone for three icons. When the row would wrap, the tools
  // drop their words and keep their pictures (every one has its title); with
  // room again, the words come back.
  _fitToolbar(){
    const tb = this._body && this._body.querySelector('.map-toolbar'); if (!tb) return false;
    tb.classList.remove('compact');
    const kids = [...tb.children].filter(k => k.offsetParent && k.offsetWidth);
    if (!kids.length) return false;
    // (wrapped: starting below the first row's bottom — a slider sits lower
    // in its row than the buttons, and isn't on a row of its own for that)
    const wrapped = () => {
      const ks = [...tb.children].filter(k => k.offsetParent && k.offsetWidth);
      const top = Math.min(...ks.map(k => k.offsetTop));
      const row1 = Math.max(...ks.filter(k => k.offsetTop <= top + 4).map(k => k.offsetTop + k.offsetHeight));
      return ks.some(k => k.offsetTop >= row1);
    };
    // One word at a time, the least needed first, Fog's last: all of them
    // went at once, and at the usual 680 px Fog was a bare moon with room to
    // spare for its word (the tool DMs found hardest to find their way in).
    tb.querySelectorAll('.bt-drop').forEach(x => x.classList.remove('bt-drop'));
    if (!wrapped()) return false;
    const order = ['tool-erase', 'tool-ruler', 'tool-draw', 'map-menu', 'dm-sight', 'tool-area', 'tool-build', 'fog-toggle'];
    const rank = x => order.indexOf(x.dataset.mact);   // (+ PC / + NPC, not listed: to their short words first)
    const btns = [...tb.querySelectorAll('.btn')].filter(x => x.querySelector('.bt-l'))
      .sort((x, y) => rank(x) - rank(y));
    for (const x of btns){ x.classList.add('bt-drop'); if (!wrapped()) return true; }
    tb.querySelectorAll('.bt-drop').forEach(x => x.classList.remove('bt-drop'));
    tb.classList.add('compact');
    return true;
  },
  _updateUndoButtons(){
    const b = this._body; if (!b) return;
    const u = b.querySelector('[data-mact="undo"]'), r = b.querySelector('[data-mact="redo"]');
    // Named after what they would undo, which may not be on the map at all.
    const ul = typeof sktUndoLabel === 'function' ? sktUndoLabel() : null;
    const rl = typeof sktRedoLabel === 'function' ? sktRedoLabel() : null;
    if (u){ u.disabled = !ul; u.style.opacity = ul ? '' : '.4'; u.title = ul ? 'Undo: ' + ul + ' (Ctrl+Z)' : 'Nothing to undo'; }
    if (r){ r.disabled = !rl; r.style.opacity = rl ? '' : '.4'; r.title = rl ? 'Redo: ' + rl + ' (Ctrl+Shift+Z)' : 'Nothing to redo'; }
  },

  // Ctrl+Z / Ctrl+Shift+Z, scoped to the battle map window. Two guards matter:
  // the notes editor owns Ctrl+Z while you're typing in it, and several panels
  // have text inputs — so bail on any editable target, and require this
  // window to be the focused one (window-manager sets .focused on mousedown).
  _startUndoKeys(){
    // Ctrl+Z is the app's (js/core/undo.js) since there is one history.
    if (typeof sktUndo === 'function') return;
    this._stopUndoKeys();
    this._undoKeyHandler = (e) => {
      if (!(e.ctrlKey || e.metaKey) || (e.key !== 'z' && e.key !== 'Z')) return;
      const t = e.target;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || ''))) return;
      const win = this._body && this._body.closest('.window');
      if (!win || !win.classList.contains('focused')) return;
      e.preventDefault();
      if (e.shiftKey) this._redo(); else this._undo();
    };
    document.addEventListener('keydown', this._undoKeyHandler);
  },
  // The keyboard, on the map window when it's the focused one (or the phone
  // app's map tab): the arrows move the selected token a square at a time —
  // the turn's movement, the limit line and opportunity attacks counted as for
  // a drag; Delete removes it (the DM's, and Ctrl+Z brings it back); Escape
  // puts the tool down and lets go of the token.
  _startMapKeys(){
    this._stopMapKeys();
    this._mapKeyHandler = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === 'c' || e.key === 'C' || e.key === 'v' || e.key === 'V')){ this._clipKey(e); return; }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tg = e.target;
      if (tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName || ''))) return;
      if (document.querySelector('.modal-backdrop')) return;
      const isPlayer = document.body.classList.contains('player-mode');
      if (isPlayer){ if (typeof paTab === 'undefined' || paTab !== 'map') return; }
      else { const win = this._body && this._body.closest('.window'); if (!win || !win.classList.contains('focused')) return; }
      if (e.key === 'Escape' && this._group && this._group.size){ this._groupClear(); if (!this._tool && !this._selected) return; }
      // The arrows move a group together: the one furthest that way first,
      // so none is set beside another still to move.
      { const gd = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (gd && !isPlayer && this._group && this._group.size > 1){
          e.preventDefault();
          const mem = [...this._group].map(id => (this._tokens || []).find(x => x && x.id === id)).filter(m => m && m.x != null);
          mem.sort((p, q) => (q.x * gd[0] + q.y * gd[1]) - (p.x * gd[0] + p.y * gd[1]));
          mem.forEach(m => this._keyMove(m, gd[0], gd[1]));
          return;
        } }
      // (painting the fog: [ and ] make the brush smaller and bigger)
      if ((e.key === '[' || e.key === ']') && this._fogTool && !isPlayer && !this._fogBox){
        e.preventDefault();
        this._fogRadius = Math.max(1, Math.min(5, (this._fogRadius || 1) + (e.key === ']' ? 1 : -1)));
        const sl = this._body && this._body.querySelector('#fog-radius'), v = this._body && this._body.querySelector('#fog-radius-val');
        if (sl) sl.value = String(this._fogRadius); if (v) v.textContent = this._fogSizeWords(this._fogRadius);
        return;
      }
      if (e.key === 'Escape'){
        // (painting the fog: Esc is Done)
        if (this._fogTool && !isPlayer){ this._fogTool = false; this._render(); return; }
        if (!this._tool && !this._selected) return;
        if (this._tool){ this._tool = ''; this._measureHide(); }
        this._selected = null; this._closePanel();
        this._render();
        return;
      }
      const t = this._selected && (this._tokens || []).find(x => x && x.id === this._selected);
      if (!t) return;
      const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (dir){
        if (isPlayer && !sktMayDragToken(t)) return;
        e.preventDefault();
        this._keyMove(t, dir[0], dir[1]);
        return;
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !isPlayer){
        e.preventDefault();
        this._delTokens(this._withGroup(t));
      }
    };
    document.addEventListener('keydown', this._mapKeyHandler);
  },
  _stopMapKeys(){
    if (this._mapKeyHandler){ document.removeEventListener('keydown', this._mapKeyHandler); this._mapKeyHandler = null; }
  },
  // LIGHT AND SIGHT (rules in sktSightSrc / sktSeePoint, js/core/utils.js).
  // (A hidden token's torch isn't drawn: a lit patch in the dark showed the
  // players where the ambush waited. The rules — who sees whom in the Turn
  // View — still count it; it's there.)
  _sightSrc(){
    return sktSightSrc({ tokens: (this._tokens || []).filter(t => !(t && t.hidden)), drawings: this._drawings, cs: this._csScreen() || 50, ftPerCell: this._ftPerCell, gridType: this._gridType, light: this._light });
  },
  // ─── What the party has explored ──────────────────────────────────────────
  // On a player's screen, ground their creatures have seen stays faintly
  // there after they move on — the shape of the rooms behind them — though
  // nobody in it is shown until it's seen again. Kept on each device (each
  // player knows what they've seen), per map and floor, as a bit per sample
  // of the sight shade. The DM's Map ▾ → Forget clears every screen's (the
  // epoch, sent with the map).
  _exploredKey: 'skt-bm-explored-v1',
  _exploredFor(nx, ny){
    const key = [this._bgMapPath || '-', this._floorName || '', nx, ny, this._exploreEpoch || 0].join('|');
    if (this._explored && this._explored.key === key) return this._explored;
    let bits = new Uint8Array(nx * ny);
    try {
      const all = JSON.parse(localStorage.getItem(this._exploredKey) || '{}') || {};
      if (all[key]){ const raw = atob(all[key]); if (raw.length === bits.length) for (let i = 0; i < raw.length; i++) bits[i] = raw.charCodeAt(i); }
    } catch(e){}
    this._explored = { key, bits };
    return this._explored;
  },
  _saveExploredSoon(){
    clearTimeout(this._exploredT);
    this._exploredT = setTimeout(() => {
      const ex = this._explored; if (!ex) return;
      try {
        const all = JSON.parse(localStorage.getItem(this._exploredKey) || '{}') || {};
        delete all[ex.key];
        let s = ''; for (let i = 0; i < ex.bits.length; i += 8192) s += String.fromCharCode.apply(null, ex.bits.subarray(i, i + 8192));
        all[ex.key] = btoa(s);
        const keys = Object.keys(all); while (keys.length > 30) delete all[keys.shift()];   // the 30 maps seen last
        localStorage.setItem(this._exploredKey, JSON.stringify(all));
      } catch(e){}
    }, 800);
  },
  // Whose eyes a screen sees with: a player's own creatures (their character,
  // their companions), or the whole party's when none of theirs is on the
  // map; the DM's Sight preview, the party's.
  // (The DM's preview can look through one character's eyes — "See as" —
  // when the party has split up; the party's otherwise.)
  _sightViewers(){
    const pcs = (this._tokens || []).filter(t => t && t.isPC && t.x != null && !t.dead);
    if (!document.body.classList.contains('player-mode')){
      const one = this._seeAs && pcs.find(t => String(t.id) === String(this._seeAs));
      return one ? [one] : pcs;
    }
    const mine = (this._tokens || []).filter(t => t && t.x != null && !t.dead && typeof sktPlayerMayMoveToken === 'function' && sktPlayerMayMoveToken(t));
    return mine.length ? mine : pcs;
  },
  // Whether this player's eyes see token t (always, while the map has nothing
  // to hide behind). Their own side's tokens are always shown.
  _playerSees(t, S, eyes){
    if (!t || t.isPC) return true;
    S = S || this._sightSrc(); if (!S.on) return true;
    eyes = eyes || this._sightViewers();
    if (!eyes.length) return true;
    if (typeof sktPlayerMayMoveToken === 'function' && sktPlayerMayMoveToken(t)) return true;
    return eyes.some(v => sktCanSee(S, v, t));
  },
  _sightSoon(){
    if (this._sightRaf) return;
    const go = () => { this._sightRaf = null; try { this._renderSight(); } catch(e){} };
    this._sightRaf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(go) : setTimeout(go, 16);
  },
  // The shade: on a player's map, black where they see nothing, deep where
  // only darkvision reaches, light in dim light, none in bright; the DM's
  // preview the same, fainter. Sampled twice a square and stretched, which
  // softens its edges like a lantern's.
  _renderSight(){
    const b = this._body; if (!b) return;
    const stage = b.querySelector('#map-stage'); if (!stage) return;
    const pl = document.body.classList.contains('player-mode');
    const S = this._sightSrc();
    let cv = stage.querySelector('#sight-layer');
    if (!S.on || !(pl || this._dmSight)){ if (cv) cv.remove(); return; }
    if (!cv){ cv = document.createElement('canvas'); cv.id = 'sight-layer'; cv.style.cssText = 'position:absolute;top:0;left:0;z-index:8;pointer-events:none'; stage.appendChild(cv); }
    const cs = this._csScreen() || 50, W = this._cols * cs, H = this._rows * cs;
    const k = this._cols * this._rows > 4000 ? 1 : this._cols * this._rows > 1500 ? 2 : 3, nx = Math.max(1, Math.ceil(this._cols * k)), ny = Math.max(1, Math.ceil(this._rows * k));
    cv.width = nx; cv.height = ny; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    // Smoothed and softened: the samples stretched square-by-square read as
    // stair steps; light fades at its edge.
    cv.style.imageRendering = 'auto'; cv.style.filter = 'blur(' + (cs * 0.3).toFixed(1) + 'px)';
    const ctx = cv.getContext('2d'), img = ctx.createImageData(nx, ny);
    const eyes = this._sightViewers().map(t => ({ x: t.x, y: t.y, z: +t.elev || 0, senses: sktTokenSenses(t) }));
    const shade = [0.95, 0.66, 0.4, 0].map(a => a * (pl ? 1 : 0.55));
    // Explored but not seen now: dark, with the map showing through.
    const ex = pl && eyes.length ? this._exploredFor(nx, ny) : null, EXPLORED = 0.82;
    // Fog that's all that hides a place is drawn as fog, not as the dark.
    const clear = S.fogs.length ? Object.assign({}, S, { fogs: [] }) : null;
    let added = false;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++){
      const x = (i + 0.5) * cs / k, y = (j + 0.5) * cs / k, L = sktLightAt(S, x, y, 0);
      let best = eyes.length ? 0 : Math.max(0, L + 1);
      for (const v of eyes){ const s = sktSeePoint(S, v, x, y, 0, L); if (s > best){ best = s; if (best === 3) break; } }
      const n = j * nx + i, o = n * 4;
      if (clear && best === 0 && sktFogBetween(S, x, y, 0, x, y, 0) && (!eyes.length || eyes.some(v => sktSeePoint(clear, v, x, y, 0, L) > 0))){
        img.data[o] = 128; img.data[o + 1] = 136; img.data[o + 2] = 146; img.data[o + 3] = pl ? 235 : 150; continue;
      }
      if (ex && best >= 1 && !ex.bits[n]){ ex.bits[n] = 1; added = true; }
      img.data[o] = 4; img.data[o + 1] = 6; img.data[o + 2] = 14; img.data[o + 3] = Math.round((best === 0 && ex && ex.bits[n] ? EXPLORED : shade[best]) * 255);
    }
    ctx.putImageData(img, 0, 0);
    if (added) this._saveExploredSoon();
  },
  // A light carried: one of SKT_LIGHTS by key ('none' puts it out).
  _setTokenLight(t, key){
    const L = SKT_LIGHTS.find(l => l[0] === key);
    if (!L || !L[2]) delete t.lt; else t.lt = { b: L[2], d: L[3] };
    this._saveMap(); this._renderTokens();
  },
  // A token's height above (or below) the ground, in feet: "↑30 ft", "↓10 ft".
  _elevText(t){ const e = +(t && t.elev) || 0; return e ? (e > 0 ? '↑' : '↓') + Math.abs(e) + ' ft' : ''; },
  // Up or down: what it holds goes with it, on its turn it is movement (30 ft
  // up costs 30 ft), and everyone's distances and reach see it.
  _setElev(t, v){
    v = Math.max(-1000, Math.min(10000, Math.round(+v || 0)));
    const was = +t.elev || 0, dz = v - was; if (!dz) return;
    if (typeof sktMoveBackMark === 'function') sktMoveBackMark(this._tokens, t, t.x, t.y);
    if (v) t.elev = v; else delete t.elev;
    if (typeof sktDragHeld === 'function') sktDragHeld(this._tokens, t, 0, 0, dz);
    if (typeof sktNoteMove === 'function' && sktNoteMove(this._tokens, t, Math.abs(dz), 0)) panelDefs.turnview?._syncMoved?.();
    if (!document.body.classList.contains('player-mode') && panelDefs.combat?._releaseGrapples?.()){ panelDefs.combat._render?.(); }
    this._saveMap();
    this._renderTokens();
    panelDefs.turnview?._render?.();
    // Up or down out of someone's reach: their opportunity attack.
    const _tv = panelDefs.turnview;
    if (_tv && typeof _tv._checkProvoke === 'function'){ try { _tv._checkProvoke(t, { x: t.x, y: t.y, elev: was }); } catch(err){} }
  },
  // One square (one hex sideways on a hex map) in a direction, as a drop.
  // The arrow is the way it looks: on a map turned 90°, → moves the token
  // right across the screen, which is down the map.
  _keyMove(t, dx, dy){
    { const s = this._stageDelta(dx, dy); dx = s.x; dy = s.y; }
    const cs = this._csScreen() || 50, from = { x: t.x, y: t.y };
    const half = (t.size || 1) * this._tokenUnitScreen() / 2, W = this._cols * cs, H = this._rows * cs;
    // On hexes a step is to the next hex: ↑↓ along its column, ←→ to the
    // column beside (the same row number, which zigzags half a hex down and
    // up — no hex is straight across from another). A fixed square's width
    // across skipped hexes: four presses were charged 30 ft. ↑↓ did nothing.
    let tx = t.x + dx * cs, ty = t.y + dy * cs;
    if (this._gridType === 'hex' && typeof sktHexAt === 'function'){
      const sx = Math.abs(dx) >= Math.abs(dy) ? Math.sign(Math.round(dx * 10)) : 0, sy = sx ? 0 : Math.sign(Math.round(dy * 10));
      if (!sx && !sy) return;
      const o = this._gridOffPx(), c = sktHexAt(t.x, t.y, cs, o.x, o.y), a = this._hexAtQR(c.q, c.r), b = this._hexAtQR(c.q + sx, c.r + sy);
      tx = t.x + b[0] - a[0]; ty = t.y + b[1] - a[1];
    }
    const nx = Math.max(half, Math.min(W - half, tx)), ny = Math.max(half, Math.min(H - half, ty));
    if (nx === t.x && ny === t.y) return;
    const land = this._landing(t, nx, ny, from, false);
    if (this._fearBlocks(t, land, from)) return;
    if (this._wallStop(t, land, from, null)) return;   // a step into a wall isn't taken
    if (land.x === from.x && land.y === from.y) return;
    // The ruler shows this step against the turn's total before it's added.
    this._measureMove(t, from.x, from.y, land.x, land.y); this._measureLinger();
    t.x = land.x; t.y = land.y;
    if (land.moved) this._landingNote();
    this._noteTurnMove(t, from);
    this._saveMap();
    this._renderTokens();
    const _tv = (typeof panelDefs !== 'undefined') && panelDefs.turnview;
    if (_tv && typeof _tv._checkProvoke === 'function'){ try { _tv._checkProvoke(t, from); } catch(err){} }
  },
  _stopUndoKeys(){
    if (this._undoKeyHandler){
      document.removeEventListener('keydown', this._undoKeyHandler);
      this._undoKeyHandler = null;
    }
  },

  // Load an image at img/{path} into _mapBgImage and refresh the canvas.
  // When autoFit is true (called from the picker), also fit the loaded image
  // to the panel viewport so the user gets a sensible default zoom.
  //
  // Loads are SEQUENCED and RETRIED. Two rapid picks used to race: whichever
  // image decoded last won, which for a big map beaten by a small one meant the
  // wrong art. And a single onerror was terminal — "Could not load map image"
  // with no way to tell a 404 from a poisoned cache entry from a CORS problem.
  _bgLoadSeq: 0,
  // Attempt ladder, in order. Each one addresses a different cause, so the map
  // only stays broken if all three fail.
  //   1. Plain CORS load — the normal path.
  //   2. Same thing after evicting the URL from every Cache Storage bucket.
  //      A service worker serving a bad cached entry is cache-FIRST, so it
  //      would otherwise keep serving it forever, including across reloads.
  //   3. Cache-busted and WITHOUT crossOrigin. If CORS itself is the problem
  //      this still shows the DM their map; the only casualty is _bgLuminance,
  //      which already treats a tainted canvas as "couldn't sample" and falls
  //      back to the default grid colour. A visible map beats a correct grid.
  // A picture from this computer as the map: shown here at once, then
  // shared (_shareUploadedMap). From the map menu's Upload, or dropped on
  // the map.
  // The most a picture can be. Players only ever get a copy of it at most
  // 2560 px (_encodeForShare), so this is only this device's memory: what a
  // picture costs there is its pixels, not its file. 20 MB turned away the
  // big exports map-making programs write.
  _UPLOAD_MAX_MB: 100,
  _useImageFile(file, done){
    if (!file) return;
    if (file.size > this._UPLOAD_MAX_MB * 1048576){ showToast('That picture is ' + Math.round(file.size / 1048576) + ' MB: the most is ' + this._UPLOAD_MAX_MB + ' MB. Save it smaller (as a JPG or WebP) and upload that.'); return; }
    showToast('Loading image…');
    // Shown from the file itself (an object URL), not read into a data URL:
    // the picture as text went into the stage's style on every redraw — a
    // 10 MB upload made each one take 350 ms instead of 15, every token
    // moved, until the next map.
    const src = URL.createObjectURL(file);
    {
      const img = new Image();
      img.onload = () => {
        const before = this._snapshotMap();
        this._keepObjUrl(src, img);
        // Clear any stale stage background NOW so we don't see the old map
        // peek through while the new natural-size calculation runs. Without
        // this, replacing a 5etools map with an upload sometimes leaves the
        // old background painted because CSS backgroundImage was cached on
        // the existing stage element.
        const oldStage = this._body?.querySelector('#map-stage');
        if (oldStage){ oldStage.style.backgroundImage = 'none'; }
        _mapBgImage = img;
        this._bgMapNaturalW = img.naturalWidth;
        this._bgMapNaturalH = img.naturalHeight;
        // What this upload replaces, so the old one can be retired once the
        // new one is safely on the server — and not before.
        const replacedPath = this._bgMapPath;
        // Held here only until the shared copy lands. If it never does,
        // this is all there is and the map stays on this device.
        this._bgMapPath = null;
        this._bgMapSize = null;
        // Bake token rescale + clear stale drawings/fog BEFORE clobbering
        // scale fields. See _resetMapScene comment for the full rationale.
        this._resetMapScene();
        this._bgMapScale = 1;
        this._lastTokenScale = 1;
        this._gridOffsetX = 0;
        this._gridOffsetY = 0;
        this._fitGridToBg();
        this._saveMap();
        // Full re-render rebuilds the stage from scratch so the new image's
        // dimensions, the grid, and the bg URL are all consistent. Then a
        // fit-to-view call sizes it sensibly.
        this._render();
        this._fitMapToView();
        this._recordSwap(before, 'New map');
        if (done) done();
        // Show it here first, share it second. Encoding and uploading a
        // few megabytes takes a moment, and the DM should not be looking
        // at a spinner in the meantime.
        this._shareUploadedMap(img, replacedPath, file.name);
        // Then line our grid up with the squares printed on it (after a
        // paint, so the new map is on screen first).
        setTimeout(() => this._autoGrid(img, file.name), 60);
      };
      // An iPhone's photos are HEIC, which Chrome and Edge can't open.
      img.onerror = () => { URL.revokeObjectURL(src); showToast(/\.(heic|heif)$/i.test(file.name || '')
        ? 'This browser can’t open iPhone (HEIC) pictures: save it as a JPG or PNG first.'
        // (a phone can refuse a picture that big, where a computer opens it)
        : file.size > 20 * 1048576 ? 'Could not open that picture: it may be too big for this device. Save it smaller (as a JPG or WebP) and upload that.'
        : 'Could not open that picture: is it a PNG, JPG or WebP?'); };
      img.src = src;
    }
  },
  // Object URLs for the map's picture: the one on screen is kept, the ones
  // before it let go (each holds its whole file in memory until it is).
  _objUrls: [],
  _keepObjUrl(src, img){
    _mapBgImage = img;
    this._objUrls = this._objUrls.filter(u => { if (u === src) return false; try { URL.revokeObjectURL(u); } catch(e){} return false; });
    this._objUrls.push(src);
  },
  // A shared upload arrives as a data URL; shown from a Blob of it for the
  // same reason (3.6 MB of text in the style on each of a phone's redraws).
  _objUrlOfData(data){
    const s = String(data), i = s.indexOf(','), head = s.slice(5, i);
    if (i < 0 || !/;base64$/.test(head)) return s;
    try {
      const bin = atob(s.slice(i + 1)), a = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) a[k] = bin.charCodeAt(k);
      return URL.createObjectURL(new Blob([a], { type: head.replace(/;base64$/, '') || 'image/webp' }));
    } catch(e){ return s; }
  },
  // The new map's squares: from its file name, or found on the picture —
  // applied at once, so the DM sees whether they line up, with Undo. If
  // neither, it says so and offers Align (two clicks on a printed square).
  _autoGrid(img, name){
    if (_mapBgImage !== img) return;   // another map since
    const W = img.naturalWidth, H = img.naturalHeight;
    let found = sktGridFromName(name, W, H), how;
    if (found) how = 'from its name (' + found.nx + '×' + found.ny + ' squares)';
    else { try { found = sktDetectGrid(img); } catch(e){ found = null; } how = 'found on the picture'; }
    const align = { label: 'Align', run: () => { this._tool = 'align'; this._alignFirstClick = null; this._render(); showToast('Align: click two grid intersections. Span MULTIPLE cells for accuracy.'); } };
    if (!found){
      const n = this._pullTokensOnto(true);
      if (n){ this._saveSettling(); this._render(); }
      showToast('No squares found on this map. To line the grid up with it, use Align and click two corners of a printed square.' + this._movedNote(n), { action: align });
      return;
    }
    this._applyGrid(found, how, true);
  },
  // (Said in the grid's own message: a note of its own would be replaced by it at once.)
  _movedNote(n){ return n ? ' ' + (n === 1 ? 'A token past its edge is on it now.' : n + ' tokens past its edge are on it now.') : ''; },
  // Our squares on found's — { size, ox, oy } in the map's own pixels —
  // said, with Undo.
  _applyGrid(found, how, settling){
    const img = _mapBgImage, was = { cs: this._cellSize, ox: this._gridOffsetX, oy: this._gridOffsetY };
    const sz = Math.max(8, found.size);
    this._autoSquare();
    this._cellSize = sz; this._gridOffsetX = this._wrapOff(found.ox, sz); this._gridOffsetY = this._wrapOff(found.oy, sz);
    this._fitGridToBg(); const n = this._pullTokensOnto(true); if (settling) this._saveSettling(); else this._saveMap(); this._render();
    showToast('Grid matched to the map’s squares, ' + how + '.' + this._movedNote(n), { action: { label: 'Undo', run: () => {
      if (_mapBgImage !== img) return;
      this._cellSize = was.cs; this._gridOffsetX = was.ox; this._gridOffsetY = was.oy;
      this._fitGridToBg(); this._saveMap(); this._render();
    } } });
  },
  // Grid settings → Match: the map on screen's own squares, now — from the
  // adventure's data, or found on the picture. (A shared upload on screen
  // is its shrunk copy: what's found there is scaled up to the map's size.)
  _matchGrid(){
    const img = _mapBgImage; if (!img) return;
    const path = this._bgMapPath;
    this._advGrid(path).then(g => {
      if (_mapBgImage !== img) return;
      if (g && g.hex){ this._applyAdvHex(g); this._fitGridToBg(); this._saveMap(); this._render(); showToast('Hexes matched to the map’s, from the adventure’s map.'); return; }
      if (g){ const sc = g.w ? this._bgMapNaturalW / g.w : 1, fit = this._advFit(g, img); this._ftPerCell = this._advFt(g, fit); this._applyGrid({ size: fit.size * sc / (g.split || 1), ox: fit.ox * sc, oy: fit.oy * sc }, 'from the adventure’s map'); return; }
      let f = null; try { f = sktDetectGrid(img); } catch(e){}
      if (!f){ showToast('No squares found on this map. Use Align and click two corners of a printed square.'); return; }
      const k = img.naturalWidth ? (this._bgMapNaturalW || img.naturalWidth) / img.naturalWidth : 1;
      this._applyGrid({ size: f.size * k, ox: f.ox * k, oy: f.oy * k }, 'found on the picture');
    });
  },
  // The grid an adventure's own data gives one of its maps — { size, ox, oy,
  // w } in the listed picture's pixels — or null (no grid, or hexes).
  _advGrid(path){
    const ids = this._advIdsOf(path);
    if (!ids.length) return Promise.resolve(null);
    const cache = this._advGridCache || (this._advGridCache = {});
    const table = id => cache[id] || (cache[id] = fetch('data/adventure/adventure-' + id + '.json').then(r => r.ok ? r.json() : null).then(j => {
      const out = {};
      const walk = o => { if (Array.isArray(o)) return o.forEach(walk); if (o && typeof o === 'object'){ if (o.href && o.href.path && o.grid) out[o.href.path] = { grid: o.grid, w: o.width }; for (const k in o) walk(o[k]); } };
      walk(j);
      return out;
    }).catch(() => ({})));
    const find = i => i >= ids.length ? Promise.resolve(null) : table(ids[i].toLowerCase()).then(all => all && all[path] || find(i + 1));
    return find(0).then(e => {
      // (12 maps have no grid entry at all: none — reading on threw, and the
      // pick never brought the tokens onto the new map or fitted it)
      const g = e && e.grid;
      if (!g) return null;
      // `scale` (two in three of the adventures' square grids carry one):
      // read against the pictures' own printed lines, found on 22 maps of 20
      // adventures —
      //   the offsets are always in pixels of the picture drawn `scale` times
      //   over: AUD's Two Plateaus' offsetY 71 put every line midway between
      //   the printed ones, 35.5 is on them; Baldur's Gate, Saltmarsh,
      //   Rime of the Frostmaiden, Phandelver, the Carnival the same.
      //   the size is NOT consistent: most books give it in the picture's own
      //   pixels (BGDIA 2.4: 131, printed 131), some in the drawn-over ones
      //   (AUD, Bigby's PaBTSO: 191 for a printed 95.5).
      // So `size` is the first reading and `alt` (size ÷ scale) the other,
      // and the picture decides between them once it's in (_advSize).
      // …and how far a square is: Krezk's village map is 50 ft a square,
      // Saltmarsh's Abbey Isle 500 (48 maps aren't 5): the ruler and every
      // reach read a tenth or less. In feet, from yards or miles too.
      const per = { ft: 1, feet: 1, yd: 3, yard: 3, yards: 3, mi: 5280, mile: 5280, miles: 5280 }[String(g.units || 'ft').toLowerCase()];
      // A hex map in miles with no distance (14 pictures: Phandelver's Sword
      // Coast and the Icespire Peak books', Phandalin's region, the Snout of
      // Omgar) is 5 miles a hex — every one's legend
      // says "1 hex = 5 miles"; 5 ft made a day's ride read 120 ft.
      const hexMi = /^hex/.test(g && g.type) && per === 5280;
      const ft = +g.distance > 0 && per ? +g.distance * per : hexMi ? 5 * 5280 : 5;
      const gs = +g.scale > 0 ? +g.scale : 1;
      // Hexes in columns (flat-topped), as the battle map draws them: 37 of
      // the adventures' 43 hex maps (Barovia, the Sword Coast, Chult…). They
      // had no grid at all. Hexes in rows are pointy-topped, which it doesn't
      // draw: none, as before.
      if (g && /^hexCols(Odd|Even)$/.test(g.type) && +g.size > 0) return { hex: true, odd: g.type === 'hexColsOdd', size: +g.size, gs, ox: (+g.offsetX || 0) / gs, oy: (+g.offsetY || 0) / gs, w: +e.w || 0, ft };
      const pr = SKT_ADV_PRINTED[path];
      return g && g.type === 'square' && +g.size > 0 ? { size: +g.size, alt: gs !== 1 ? +g.size / gs : null, ox: (+g.offsetX || 0) / gs, oy: (+g.offsetY || 0) / gs, w: +e.w || 0, ft: pr ? pr[1] : ft, split: pr ? pr[0] : 1, dist: +g.distance > 0, path } : null;
    });
  },
  // The adventures a map's picture may be from, to read its grid and its
  // name in: its folder's (adventure/SKT/…), or — for the 62 that are a
  // book's art (the Wildemount one-shots' EGW pictures, Strixhaven's,
  // Ravenloft's, Ravnica's), which had no grid at all — the adventure whose
  // list has it, else the ones that borrow that book's.
  _advIdsOf(path){
    const p = String(path || ''), by = this._mapsByAdv || {};
    for (const id in by) if ((by[id] || []).some(x => x.path === p)) return [id];
    const m = /^(adventure|book)\/([^/]+)\//.exec(p);
    if (!m) return [];
    // (an anthology's adventures share one folder: Dragon Delves' ten keep
    // their 42 maps in adventure/DrDe/ — none had a grid either)
    if (m[1] === 'adventure') return SKT_SHARED_ADV_FOLDERS[m[2]] || [m[2]];
    return SKT_BOOK_ART_ADVS[m[2]] || [];
  },
  // Once the picked map's picture is in (its size is what the grid scales
  // by): our squares on its squares. Not if another map has been picked.
  // A map with no squares in its data (a city, a region) still brings the
  // tokens onto it: they kept the last map's places and hung off its edge.
  // Of an adventure grid's two readings of its size (see _advGrid), the one
  // the picture's printed squares are: found on it, the other if that's
  // nearer, the data's own `size` if nothing's found. In the data's pixels.
  _advSize(g, img){ return this._advFit(g, img).size; },
  // An adventure's hexes on its picture — { cs, ox, oy } as _drawHexGrid
  // takes them (cs corner to corner; the offset the first column's centre),
  // in the listed picture's pixels. Read against the printed hexes of 12
  // maps of 10 books:
  //   the size is mostly the hex's height, flat side to flat side (Barovia's
  //   69 is a hex 79.7 across), but some give it corner to corner (Phandelver's
  //   player Sword Coast: 143 across); with a `scale`, sometimes over it
  //   (Bigby's Phandalin region: 240 ÷ 3);
  //   the offset is the first hex's box's corner, and "odd" maps sit half a
  //   hex lower than ours (Barovia, Out of the Abyss, Princes of the
  //   Apocalypse), "even" ones as ours (Stormwreck Isle, Dragon Delve).
  // So each reading is tried on the picture and the one on its lines kept;
  // the first if the picture can't say.
  _hexFit(g, img){
    const k = img && img.naturalWidth && g.w ? img.naturalWidth / g.w : 1;
    const sizes = [g.size * 2 / Math.sqrt(3), g.size];
    if (g.gs && g.gs !== 1) sizes.push(sizes[0] / g.gs, sizes[1] / g.gs);
    let best = null;
    for (const cs of sizes){
      const s = cs / 2, h = s * Math.sqrt(3);
      const c = { cs, ox: g.ox + s, oy: g.oy + (g.odd ? h / 2 : 0) };
      let v = 0; try { v = img ? sktHexScore(img, cs * k, c.ox * k, c.oy * k) : 0; } catch(e){}
      if (!best || v > best.v + 0.02) best = Object.assign(c, { v });
    }
    return best;
  },
  // A hex offset into the first column step (and the first row): the grid
  // wraps its offsets into one hex's width, and hexes repeat every TWO
  // columns — a column over is the same grid half a hex lower.
  _hexNormOff(ox, oy, cs){
    const colStep = cs * 0.75, h = cs / 2 * Math.sqrt(3), n = Math.floor(ox / colStep);
    ox -= n * colStep; if (n & 1) oy += h / 2;
    return { x: ox, y: ((oy % h) + h) % h };
  },
  // The adventure's hexes, put on: the hex grid, its size and place, and how
  // far a hex is (Barovia's a quarter mile).
  _applyAdvHex(g){
    const f = this._hexFit(g, _mapBgImage), sc = g.w ? this._bgMapNaturalW / g.w : 1;
    const cs = Math.max(8, f.cs * sc), o = this._hexNormOff(f.ox * sc, f.oy * sc, cs);
    this._cellSize = cs; this._gridOffsetX = o.x; this._gridOffsetY = o.y;
    this._ftPerCell = g.ft || 5;
    if (this._gridType !== 'none'){ this._gridType = 'hex'; this._showGrid = true; }
    this._gridAuto = 'hex';
  },
  // Squares again where hexes were only an adventure map's own (not the
  // DM's choice): the next map's squares, found or in its data.
  _gridAuto: null,
  _autoSquare(){
    if (this._gridType === 'hex' && this._gridAuto === 'hex'){ this._gridType = 'square'; this._showGrid = true; }
    this._gridAuto = null;
  },
  // …and where its lines are: the picture's own when what's found there
  // agrees with the size chosen (a few books' offsets are simply off — a
  // Curse of Strahd map's lines fell mid-square across the page), the data's
  // otherwise. { size, ox, oy } in the data's pixels.
  _advFit(g, img){
    if (!g) return { size: 0, ox: 0, oy: 0 };
    const data = { size: g.size, ox: g.ox, oy: g.oy };
    if (!img) return data;
    let f = null; try { f = sktDetectGrid(img); } catch(e){}
    const sc = g.w && img.naturalWidth ? img.naturalWidth / g.w : 1;
    if (!f){
      // No squares found (painted art, faint lines): whether the picture's
      // lines also fall at each 1/scale of the listed square. 45 of 107
      // scaled maps sampled weren't found; the Doomvault, Stahlmast's Lair,
      // Fort Venture, A Zib for Your Thoughts read as the smaller squares
      // and are; Kollema Hall, Curse of Strahd as the listed ones, and are.
      const k = g.alt ? g.size / g.alt : 0;
      if (k >= 1.98 && Math.abs(k - Math.round(k)) < 0.02){
        let c = null; try { c = sktSubLines(img, g.size * sc, g.ox * sc, g.oy * sc, Math.round(k)); } catch(e){}
        if (c != null && c >= 0.4) return { size: g.alt, ox: g.ox, oy: g.oy };
      }
      return data;
    }
    const found = f.size / sc;
    const size = g.alt && Math.abs(found - g.alt) < Math.abs(found - g.size) && Math.abs(found - g.alt) / g.alt < 0.06 ? g.alt : g.size;
    if (Math.abs(found - size) / size < 0.04) return { size: found, ox: f.ox / sc, oy: f.oy / sc };
    // The printed squares a half, third or quarter of the listed one, and
    // the picture's lines at each of those parts of it too: the listed
    // square is several printed ones (Dungeon of the Mad Mage's levels,
    // Quests from the Infinite Staircase, ~50 maps of 1,267 swept — every
    // one confirmed by its lines; their legends say 10 ft a printed square).
    // Not where SKT_ADV_PRINTED already says so (split).
    if (!(g.split > 1)) for (const m of [2, 3, 4]){
      if (Math.abs(found * m - g.size) / g.size >= 0.04) continue;
      let c = null; try { c = sktSubLines(img, g.size * sc, g.ox * sc, g.oy * sc, m); } catch(e){}
      if (c != null && c >= 0.4) return { size: found, ox: f.ox / sc, oy: f.oy / sc, parts: m };
    }
    return { size, ox: g.ox, oy: g.oy };
  },
  // How far a square is, once the fit's chosen: the data's distance — or,
  // where the listed square proved several printed ones (fit.parts), the
  // legend's: a distance given is the listed square's, shared out; none
  // given, 10 ft (49 of the 51 legends read), 20 for the two that say so.
  _advFt(g, fit){
    if (!(fit && fit.parts > 1)) return g.ft || 5;
    if (g.dist) return g.ft / fit.parts;
    return SKT_ADV_LEGEND_FT[g.path] || 10;
  },
  _useAdvGrid(path, g, tries){
    if (this._bgMapPath !== path) return;
    if (this._bgLoadedPath !== path || !this._bgMapNaturalW){
      if (tries < 150) setTimeout(() => this._useAdvGrid(path, g, tries + 1), 200);
      return;
    }
    if (g && g.hex) this._applyAdvHex(g);
    else this._autoSquare();
    if (g && !g.hex){
      const fit = this._advFit(g, _mapBgImage);
      // (the printed squares, where the listed one is several: SKT_ADV_PRINTED)
      const sc = g.w ? this._bgMapNaturalW / g.w : 1, sz = Math.max(8, fit.size * sc / (g.split || 1));
      this._cellSize = sz; this._gridOffsetX = this._wrapOff(fit.ox * sc, sz); this._gridOffsetY = this._wrapOff(fit.oy * sc, sz);
      this._ftPerCell = this._advFt(g, fit);
    }
    this._fitGridToBg(); this._pullTokensOnto(); this._saveSettling(); this._render(); if (g) this._fitMapToView();
  },
  // A new map smaller than the last left tokens past its edge — drawn
  // nowhere, and no way to reach them. Each comes onto the map at the
  // nearest free square inside it. The DM's map only (a player's screen
  // never moves anyone).
  _pullTokensOnto(quiet){
    if (document.body.classList.contains('player-mode')) return 0;
    const cs = this._csScreen() || 50, W = this._cols * cs, H = this._rows * cs;
    let n = 0;
    (this._tokens || []).forEach(t => {
      if (!t || t.x == null) return;
      const half = Math.max(1, +t.size || 1) * cs / 2;
      if (t.x >= half - 1 && t.x <= W - half + 1 && t.y >= half - 1 && t.y <= H - half + 1) return;
      let x = Math.max(half, Math.min(W - half, t.x)), y = Math.max(half, Math.min(H - half, t.y));
      if (this._tokens.some(o => o !== t && Math.abs((o.x || 0) - x) < cs / 2 && Math.abs((o.y || 0) - y) < cs / 2)){
        const spot = this._freeCellNear(x, y); if (spot){ x = spot.x; y = spot.y; }
      }
      t.x = x; t.y = y; n++;
    });
    if (n && !quiet && typeof showToast === 'function') showToast(n === 1 ? 'A token was off the new map: it’s on its edge now.' : n + ' tokens were off the new map: they’re on its edge now.');
    return n;
  },
  // Re-encode an uploaded image small enough to share.
  //
  // The file the DM picks can be 100MB, and it has to travel as a base64
  // string, which is a third bigger again. A battle map is looked at from
  // across the table at a fraction of its native size, so the resolution is
  // not doing any work — 2560px on the long edge is still more than a 4K
  // screen shows at fit-to-view.
  //
  // Quality steps down rather than the size stepping down first, because
  // losing pixels blurs the printed grid lines a map is aligned against
  // while heavier compression mostly costs smooth gradients nobody is
  // reading. Only if quality alone cannot get under the cap does it shrink.
  _MAP_SHARE_MAX_EDGE: 2560,
  // Comfortably inside the 4,000,000-character ceiling in firebase-rules.json.
  _MAP_SHARE_CAP: 3600000,
  _encodeForShare(img){
    const draw = (w, h) => {
      const c = document.createElement('canvas');
      c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      return c;
    };
    let w = img.naturalWidth, h = img.naturalHeight;
    const fit = Math.min(1, this._MAP_SHARE_MAX_EDGE / Math.max(w, h));
    w = Math.max(1, Math.round(w * fit));
    h = Math.max(1, Math.round(h * fit));
    for (let pass = 0; pass < 4; pass++){
      const c = draw(w, h);
      for (const q of [0.85, 0.7, 0.55, 0.4]){
        let u = c.toDataURL('image/webp', q);
        // Safari has only recently supported WebP encoding; without it
        // toDataURL silently returns a PNG, which for a photo-like map is
        // several times larger than the original file.
        if (u.indexOf('data:image/webp') !== 0) u = c.toDataURL('image/jpeg', q);
        if (u.length <= this._MAP_SHARE_CAP) return u;
      }
      w = Math.max(1, Math.round(w * 0.75));
      h = Math.max(1, Math.round(h * 0.75));
    }
    return null;
  },
  _BG_ATTEMPTS: [
    { cors: true,  evict: false, bust: false },
    { cors: true,  evict: true,  bust: false },
    { cors: false, evict: false, bust: true  },
  ],
  // URL of the last load that exhausted the whole ladder. See fromSync below.
  _bgFailedUrl: null,
  // fromSync marks a reload triggered by an incoming Firebase/BroadcastChannel
  // update rather than by the DM. Those arrive on EVERY battlemap write — a fog
  // tick, a token nudge — and the tier that dispatches them re-enters on
  // `!this._bgMapNaturalW`, which a failed load never sets. So one unreachable
  // image turned into an unbounded reload loop: five identical ERR_FAILEDs in
  // the reported console, and 3× that once retries existed. A sync update for
  // the URL we just gave up on is therefore ignored. Any user action still
  // retries, because picking the same map again doesn't come through here, and
  // picking a different one has a different URL.
  _loadBgFromPath(path, autoFit, fromSync){
    // An uploaded map is stored in its own Firebase node rather than in a
    // file anyone can fetch by URL, so it needs resolving before assetUrl,
    // which would otherwise treat "sktblob:abc" as a relative image path.
    const sb = String(path || '');
    if (sb.indexOf('sktblob:') === 0){
      // Already found missing: a sync update is not a reason to look again,
      // nor to say so again. Every map update used to fetch it once more and
      // pop the same toast — eleven of each for eleven updates, measured. The
      // URL branch below has always had this guard; this kind never did.
      if (fromSync && sb === this._bgFailedUrl) return;
      const seq = ++this._bgLoadSeq;
      const id = sb.slice(8);
      if (typeof window.sktMapBlobGet !== 'function'){
        this._reportBgFailure(sb); return;
      }
      this._fetchBlob(id).then(data => {
        if (seq !== this._bgLoadSeq) return;
        // Not an error worth a ladder of retries: the DM has uploaded a
        // different map since, and a fresh bgMapPath is already on its way.
        if (!data){
          this._bgFailedUrl = sb;
          // The DM is the one who can fix it, so the DM is told how rather
          // than being told to ask themselves.
          showToast(document.body.classList.contains('player-mode')
            ? 'That uploaded map is no longer on the server — ask the DM to re-upload'
            : 'That uploaded map is no longer on the server — re-upload it from Choose map');
          return;
        }
        this._bgAttempt(data, autoFit, seq, 0);
      }, () => { if (seq === this._bgLoadSeq) this._reportBgFailure(sb); });
      return;
    }
    const url = assetUrl(path);
    if (fromSync && url && url === this._bgFailedUrl) return;
    const seq = ++this._bgLoadSeq;
    this._bgAttempt(url, autoFit, seq, 0);
  },
  _bgAttempt(url, autoFit, seq, n){
    // A data: URL is the payload, not a reference to one. Evicting it from
    // the cache is meaningless and appending "?cb=" to it corrupts it, so
    // the retry ladder collapses to a single plain attempt.
    const inline = String(url || '').indexOf('data:') === 0;
    const plan = inline ? { cors: false, evict: false, bust: false }
                        : this._BG_ATTEMPTS[n];
    const objUrl = inline ? this._objUrlOfData(url) : null, own = objUrl && objUrl.indexOf('blob:') === 0;
    const img = new Image();
    img.onload = () => {
      // A newer pick started while this one was in flight — drop it on the
      // floor rather than overwriting the map the DM actually chose.
      if (seq !== this._bgLoadSeq){ if (own) URL.revokeObjectURL(objUrl); return; }
      this._bgFailedUrl = null;
      if (own) this._keepObjUrl(objUrl, img);
      _mapBgImage = img;
      this._bgLoadedPath = this._bgMapPath;
      // A shared upload is a shrunk copy: lay it out at the original's size.
      const orig = this._isSharedUpload(this._bgMapPath) && this._bgMapSize && this._bgMapSize.w > 0 ? this._bgMapSize : null;
      this._bgMapNaturalW = orig ? orig.w : img.naturalWidth;
      this._bgMapNaturalH = orig ? orig.h : img.naturalHeight;
      // Pick the cell count / view scale for the new art…
      if (autoFit) this._fitMapToView();   // also runs _fitGridToBg internally
      else         this._fitGridToBg();
      // …then paint it. BOTH branches must do this.
      //
      // The autoFit branch used to skip it and lean on _fitMapToView, which
      // was fine while that ended in _applyZoomTransform — the old zoom
      // resized the stage in pixels, so it called _applyBg on the way past.
      // Per-device zoom replaced it with _applyViewScale, which only sets a
      // CSS transform and therefore has no reason to touch the background.
      // The repaint went with it, so choosing a map re-fitted the grid to the
      // new image's dimensions while leaving the PREVIOUS map's art on the
      // stage — an oversized grid hanging off the old picture, until the
      // window was closed and reopened (mount() re-renders from scratch).
      //
      // Only the DM's own window showed it: every other view receives the
      // change over BroadcastChannel or Firebase and re-renders on that path.
      const b = this._body;
      const stage = b && b.querySelector('#map-stage');
      if (stage){
        const cs = this._csScreen();
        this._applyBg(stage, this._cols*cs, this._rows*cs);
      }
      this._render();
    };
    img.onerror = () => {
      if (own) URL.revokeObjectURL(objUrl);
      if (seq !== this._bgLoadSeq) return;
      if (!inline && n + 1 < this._BG_ATTEMPTS.length){
        this._bgAttempt(url, autoFit, seq, n + 1);
      } else {
        this._bgFailedUrl = url;
        this._reportBgFailure(url);
      }
    };
    // crossOrigin MUST be set before .src. While images are served
    // cross-origin it is also what keeps the response non-opaque, so
    // _bgLuminance can sample the art with getImageData() to pick a grid
    // colour that contrasts with the map, and so the service worker's
    // res.ok check passes and the map gets cached at all. Only the last-ditch
    // attempt drops it, and only because a tainted canvas degrades cleanly.
    if (plan.cors) img.crossOrigin = 'anonymous';
    const go = () => {
      if (seq !== this._bgLoadSeq) return;
      img.src = inline ? objUrl : plan.bust ? url + (url.indexOf('?') === -1 ? '?' : '&') + 'cb=' + seq : url;
    };
    if (plan.evict) this._evictCached(url).then(go, go);
    else go();
  },

  // Drop one URL from every Cache Storage bucket we own. ignoreVary matters:
  // R2 answers with `Vary: Origin`, so a Request built from a bare URL string
  // does not match the stored one and the delete silently does nothing.
  async _evictCached(url){
    try {
      const names = await caches.keys();
      await Promise.all(names
        .filter(n => /^skt-/.test(n))
        .map(async n => { try { await (await caches.open(n)).delete(url, {ignoreVary:true}); } catch(e){} }));
    } catch(e){ /* no Cache Storage (private mode, old browser) — fine */ }
  },

  // Every attempt failed. An <img> error event carries no reason at all, so
  // probe the same URL with fetch(), which does, and put the answer somewhere
  // a report can quote instead of "it doesn't work".
  async _reportBgFailure(url){
    const bits = [];
    if (!navigator.onLine) bits.push('browser reports offline');
    try {
      const r = await fetch(url, { mode: 'cors', cache: 'no-store' });
      // statusText matters: the service worker converts a rejected fetch into a
      // synthetic 504 (so it doesn't log an unhandled rejection) and puts the
      // real reason there. Without this the toast would just say "HTTP 504".
      bits.push('HTTP ' + r.status + (r.statusText ? ' ' + r.statusText : '') + ' ' + r.type);
      // A fetch that succeeds where the <img> failed narrows it to the image
      // pipeline — decode, or a CORS check the fetch didn't have to satisfy.
      if (r.ok) bits.push('fetch OK but image decode failed');
    } catch (e){
      bits.push('fetch threw ' + ((e && e.name) || 'Error') + ': ' + ((e && e.message) || ''));
    }
    if (navigator.serviceWorker && !navigator.serviceWorker.controller) bits.push('no SW controller');
    const why = bits.join('; ');
    console.warn('[battlemap] map image failed after ' + this._BG_ATTEMPTS.length + ' attempts', url, why);
    showToast('Could not load map image — ' + why);
  },

  // Put an uploaded map somewhere the other devices can fetch it, then point
  // bgMapPath at it so the change travels like any other map swap.
  //
  // Every failure below degrades to exactly the old behaviour — the map is
  // already on screen locally by this point — and says so out loud, because
  // the players not being able to see it is not something to find out
  // halfway through a session.
  async _shareUploadedMap(img, replacedPath, fileName){
    // sktMapBlobPut answers false when there is no database handle, so there
    // is nothing to test separately; asking realtimeLive whether it is
    // connected would just be a second, drifting answer to one question.
    if (typeof window.sktMapBlobPut !== 'function'){
      showToast('Map loaded on this device only — the players will not see it');
      return;
    }
    showToast('Sharing map with the table…');
    // Yield a frame first. _encodeForShare is synchronous canvas work — two
    // seconds on a 12 megapixel image — and without this the toast above is
    // queued behind it, so the DM sees nothing at all until it finishes.
    await new Promise(r => requestAnimationFrame(() => r()));
    let data = null;
    try { data = this._encodeForShare(img); }
    catch(e){ console.warn('[battlemap] encode failed', e); }
    if (!data){
      showToast('Could not shrink that image enough to share — it stays on this device only');
      return;
    }
    const id = 'u' + Date.now().toString(36);
    const stored = await window.sktMapBlobPut(id, data);
    // Another map since (picked while this one was on its way up, or the
    // upload undone): the players' map is that one, not this. It used to
    // land anyway — the players got the upload, the DM's screen showed the
    // other map.
    if (_mapBgImage !== img || this._bgMapPath){
      if (stored && typeof window.sktMapBlobDelete === 'function') window.sktMapBlobDelete(id);
      return;
    }
    if (!stored){
      // A dropped connection shouldn't cost the players the map: one press
      // tries again (while it's still the map on screen).
      showToast('Could not send the map to the players — it’s only on this device for now.', { alert: true, action: { label: 'Try again', run: () => {
        if (_mapBgImage === img && !this._bgMapPath) this._shareUploadedMap(img, replacedPath, fileName);
      } } });
      return;
    }
    // Only now the bytes are actually there. Pointing bgMapPath at an id
    // before the write lands would send every player to fetch a node that
    // does not exist yet.
    // The DM already holds these bytes; downloading them straight back out of
    // the database the next time the map loads would be a wasted 1–3 MB.
    this._blobRemember(id, data);
    this._bgMapPath = 'sktblob:' + id;
    this._bgMapSize = { w: img.naturalWidth, h: img.naturalHeight };
    this._saveMap();
    if (fileName) this._uploadNames[id] = String(fileName);
    // An upload not kept is let go when the next map replaces it — keeping it
    // was two menus deep (Map ▾ → Choose a map… → Save current as…), and
    // nothing said it would go. One press here, or Map ▾ → Keep this map.
    showToast('Map shared — the players have it now. Keep it to come back to it later.', { aside: true, action: { label: 'Keep it', run: () => this._saveCurrentAs() } });
    // Only a throwaway upload goes: _retireBlob keeps anything a saved map
    // still points at, on this device or any other.
    this._retireBlob(replacedPath);
  },
  // Grow/shrink _cols and _rows so the grid covers the map at its current
  // displayed size. Called whenever a map is picked, the scale changes, or
  // the cell size changes. No-op when there's no map.
  // Cell count is anchored to the NATURAL image size — independent of zoom.
  // That way each grid cell continues to represent the same patch of map at
  // any scale; it just gets bigger or smaller on screen with the image.
  _fitGridToBg(){
    if (!_mapBgImage || !this._bgMapNaturalW) return;
    const cs = this._cellSize;
    // (less a hair: a found square of 99.9999 on a picture 40 squares wide
    // is 40 columns, not 41 — the 41st was a phantom past the picture's edge)
    this._cols = Math.max(8, Math.ceil(this._bgMapNaturalW / cs - 0.02));
    this._rows = Math.max(6, Math.ceil(this._bgMapNaturalH / cs - 0.02));
  },
  // A grid offset, wrapped into one square — and a hair short of a whole
  // square is none. A map printed with a line on its edge is found at -0.5 or
  // so, which wrapped to 99.5 of 100: the squares then began one in, so the
  // picture's first column was no square at all (fog there could never be
  // cleared) and a phantom column hung past its other edge.
  _wrapOff(v, sz){
    const m = (((+v || 0) % sz) + sz) % sz, tol = Math.max(1, Math.min(4, sz * 0.03));
    return (m < tol || sz - m < tol) ? 0 : m;
  },

  // ─── Per-device view zoom ──────────────────────────────────────────────────
  // Which localStorage key this window's zoom lives under. A DM workspace and
  // a ?player=1 window in the SAME browser share localStorage, so one key
  // would mean zooming your working view also moves the TV. Scope by role.
  // NOTE: must be called at runtime, not from the panel object literal —
  // body.player-mode is added by initPlayerView() long after this file parses.
  _viewKey(){
    return document.body.classList.contains('player-mode')
      ? 'skt-bm-view-player-v1' : 'skt-bm-view-v1';
  },
  // Stored as {p, v}: the map path the zoom was chosen for, and the zoom.
  // Keeping the path is what makes "re-fit when the map changes" work across
  // devices with no extra sync channel — each device notices the path it
  // saved against no longer matches and re-fits to its own screen.
  _loadViewState(){
    try {
      const raw = localStorage.getItem(this._viewKey());
      if (!raw) return null;
      const d = JSON.parse(raw);
      return (d && typeof d === 'object') ? d : null;
    } catch(e){ return null; }
  },
  _saveViewState(){
    // Silent on failure — this is a display preference. A quota error here
    // must never interrupt play with a toast.
    try {
      localStorage.setItem(this._viewKey(), JSON.stringify({
        p: this._bgMapPath || '', v: this._viewScale || 1,
        // Did this value come from a Fit, or did the user choose it? Only a
        // user's choice is worth restoring verbatim — see mount().
        f: !!this._isFitted,
      }));
    } catch(e){}
  },
  // Total screen pixels per stage pixel: the workspace's CSS scale() times
  // this device's map zoom. Every screen→stage conversion divides by this.
  // Screen px per #map-scroll px: the workspace zoom and the page's text size
  // (the map's own zoom is inside the scroll box, so not this).
  _panZoom(){
    return (((typeof getZoom === 'function') ? (getZoom() || 1) : 1) * (typeof sktPageZoom === 'function' ? sktPageZoom() : 1)) || 1;
  },
  _screenScale(){
    const z = (typeof getZoom === 'function') ? (getZoom() || 1) : 1;
    const s = z * (this._viewScale || 1);
    // A third scale: Settings → Text size zooms the whole page (body zoom).
    // Not counted, a drag at 150% put a token half as far again as the
    // pointer went, and the ruler, pencil and eraser missed the same way.
    // (sktPageZoom, utils.js: measured once per text size.)
    return s * (typeof sktPageZoom === 'function' ? sktPageZoom() : 1);
  },
  // Max EFFECTIVE zoom. Touch devices get more headroom because the whole
  // point of this feature is a phone being able to read a token label on a
  // map that a desktop is happy viewing whole.
  _maxEff(){
    try {
      if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return 6;
    } catch(e){}
    return 3;
  },
  // Clamp a candidate _viewScale so the EFFECTIVE scale stays in range.
  // Clamping the view scale directly would give different limits depending on
  // what the frozen world scale happens to be for this map.
  _clampView(v){
    const bg = this._bgMapScale || 1;
    const lo = 0.1 / bg, hi = this._maxEff() / bg;
    return Math.max(lo, Math.min(hi, v || 1));
  },

  // On-screen pixel size of one grid cell — in STAGE pixels, i.e. before this
  // device's _viewScale is applied by the CSS transform. Deliberately unchanged
  // by the per-device zoom work: everything that reads it (grid drawing, fog,
  // cell hit-testing, the Align tool) operates in stage space, which is the
  // space stored coordinates live in.
  _csScreen(){
    return this._cellSize * (_mapBgImage ? (this._bgMapScale || 1) : 1);
  },

  // Screen → stage-pixel conversion that accounts for BOTH the workspace CSS
  // scale() and the stage's rotate() transform. getBoundingClientRect() on a
  // rotated element returns the axis-aligned bounding box, so plain
  // `clientX - rect.left` math swaps/flips axes at 90/180/270° — tokens
  // dragged right moved down, fog painted perpendicular cells, Align broke.
  // The bbox CENTER is rotation-invariant (transform-origin is 50% 50%), so
  // we measure from it, un-rotate, then shift back to top-left origin using
  // the element's UNROTATED size (canvas.width/height = stage pixels).
  // The per-device _viewScale is a uniform scale() on an ancestor, so it
  // changes exactly one thing here: the screen-px-per-stage-px factor. It
  // cannot affect the `+ W/2` shift, because el.width (canvas backing store)
  // and el.offsetWidth (layout size) are both UNTRANSFORMED. That is why this
  // single divisor is the whole coordinate change — see _screenScale().
  _stagePoint(clientX, clientY, el){
    // Always measure from #map-stage, whatever the caller passed. Nine of the
    // ten call sites hand in a CANVAS, which works only while every canvas is
    // exactly the stage's box — an invariant nothing enforces and which any
    // change to how layers are sized would silently break, taking draw, erase,
    // fog paint, token placement, Align and hover with it in one go. The
    // stage is the coordinate system these points are expressed in, so resolve
    // it here rather than trusting the argument. `el` remains the fallback for
    // a caller with no mounted body.
    const stage = (this._body && this._body.querySelector('#map-stage')) || el;
    const rect = stage.getBoundingClientRect();
    const z = this._screenScale();
    const cx = (clientX - (rect.left + rect.width  / 2)) / z;
    const cy = (clientY - (rect.top  + rect.height / 2)) / z;
    const d = this._stageDelta(cx, cy);
    // Stage dimensions come from STATE, never from the element. This used to
    // read el.width, which for a canvas is the BACKING STORE — fine while that
    // equalled the stage size, wrong the moment _sizeLayer started allocating
    // it at k× for high-zoom sharpness. Every element passed here (the grid
    // canvas, the draw canvas, the stage div) is exactly cols×cs by rows×cs,
    // so computing it is both exact and immune to how the layer is rasterised.
    const cs = this._csScreen();
    const W = this._cols * cs, H = this._rows * cs;
    return { x: d.x + W / 2, y: d.y + H / 2 };
  },
  // Rotate a screen-space delta into stage space (inverse of _mapRotation).
  // Used for both point conversion above and drag deltas.
  // The other way: a map offset as it shows on screen.
  _screenVec(x, y){
    const rot = (((this._mapRotation || 0) % 360) + 360) % 360;
    if (rot === 90)  return { x: -y, y: x };
    if (rot === 180) return { x: -x, y: -y };
    if (rot === 270) return { x: y,  y: -x };
    return { x, y };
  },
  // A turned map turned its tokens' pictures and its names with it: a name
  // read sideways at 90 degrees. They're drawn upright: each label sits at
  // the offset that is "below" (or "above", "right of") its token ON SCREEN,
  // and is turned back by the map's turn. `t`: its CSS translate, kept.
  _rotDeg(){ return (((this._mapRotation || 0) % 360) + 360) % 360; },
  _uprightTf(t){ const r = this._rotDeg(); return r ? 'transform-origin:0 0;transform:rotate(' + (-r) + 'deg) ' + t : 'transform:' + t; },
  _stageDelta(dx, dy){
    const rot = (((this._mapRotation || 0) % 360) + 360) % 360;
    if (rot === 90)  return { x: dy,  y: -dx };
    if (rot === 180) return { x: -dx, y: -dy };
    if (rot === 270) return { x: -dy, y: dx  };
    return { x: dx, y: dy };
  },

  // ─── Canvas backing-store resolution ───────────────────────────────────────
  // The three map layers (grid, drawings, fog) are bitmaps sized in STAGE
  // pixels, and the per-device zoom is a CSS transform — so zooming past 100%
  // magnifies those bitmaps and the grid goes soft. Fix: allocate the backing
  // store at k× the stage size and scale the drawing context by k, so the
  // layers rasterise at display resolution. Coordinates are untouched; only
  // the resolution they're rasterised at changes.
  //
  // k is CAPPED, and the cap is the whole reason this is safe. Uncapped, a
  // 1617×1036 stage at 3× zoom on a 2× phone asks for k=6 — 60 MP per canvas,
  // ~240 MB each, ~720 MB across three. Browsers either refuse the allocation
  // or the tab dies. The budget below keeps the worst case at ~32 MB a layer.
  _CANVAS_MAX_PIXELS: 8e6,   // per layer (~32 MB at 4 bytes/px)
  _CANVAS_MAX_SIDE: 16384,   // hard browser limit on either dimension
  // Floor on the backing-store scale. Zoomed right out the canvas only needs
  // as many pixels as it occupies on screen; this just stops a pathological
  // zoom from allocating a buffer so small that the settle-time redraw has
  // nothing useful to show.
  _CANVAS_MIN_K: 0.2,
  _appliedK: 1,

  // Backing-store scale. The goal is ONE backing pixel per device pixel:
  // the canvas is CSS-sized in stage px and an ancestor applies
  // scale(viewScale), so the on-screen size is stage x viewScale x dpr.
  //
  // This used to clamp at >= 1 — "only ever add detail" — on the assumption
  // that extra resolution can't hurt. For thin line art it hurts a lot. At
  // 40% zoom the grid was drawn 3003px wide and downscaled by the browser to
  // ~1200, and resampling a 1px line by 0.4 spreads it across pixel
  // boundaries by an amount that differs per line. Measured over one row at
  // 40%: peak ink ranged from 14 to 230 out of 255, widths split evenly
  // between 1px and 2px, and one line of 39 disappeared altogether. Which
  // lines were faint changed as the zoom changed — the "haywire" grid.
  // Rendering at display resolution instead: 39/39 lines, every one exactly
  // 1px at full 255.
  //
  // Safe for every layer because all three are re-rasterised from state, not
  // resampled from a bitmap — the grid from _cols/_rows, pencil strokes from
  // their stored point arrays, fog from its cell grid. Dropping resolution
  // loses nothing recoverable; _requalityCanvases redraws on the way back up.
  _canvasK(W, H){
    if (!(W > 0 && H > 0)) return 1;
    const dpr = window.devicePixelRatio || 1;
    const want = (this._viewScale || 1) * dpr;
    return Math.max(this._CANVAS_MIN_K, Math.min(
      want,
      this._CANVAS_MAX_SIDE / Math.max(W, H),
      Math.sqrt(this._CANVAS_MAX_PIXELS / (W * H))
    ));
  },

  // Centre of what this device is currently LOOKING AT, in stage coordinates.
  //
  // Deliberately routed through _stagePoint rather than doing the arithmetic
  // here: that one function already accounts for the workspace zoom, the
  // per-device view scale and the stage's rotation, and it is the conversion
  // every pointer interaction uses. Reimplementing it would mean a second
  // copy of the rotation maths to keep in step — and the rotated cases are
  // exactly the ones that get silently wrong.
  //
  // Returns null when there's nothing sensible to measure.
  _viewCenterStage(){
    const b = this._body; if (!b) return null;
    const scroll = b.querySelector('#map-scroll'); if (!scroll) return null;
    const stage  = b.querySelector('#map-stage');  if (!stage)  return null;
    const r = scroll.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return null;
    const p = this._stagePoint(r.left + r.width / 2, r.top + r.height / 2, stage);
    if (!p || !isFinite(p.x) || !isFinite(p.y)) return null;
    return p;
  },

  // Pick a free cell centre at or near a stage point, spiralling outward so
  // adding the whole party doesn't stack everyone on one square. Clamped to
  // the map, so a view centre that sits off the edge still lands on it.
  //
  // The spiral itself is sktFreeCell() below, because the auto-token
  // reconciler has to place tokens with this panel CLOSED — at which point
  // there is no `this._tokens` to read, only the stored JSON. One copy of the
  // search, two callers.
  _freeCellNear(px, py, size){
    return sktFreeCell(this._tokens, this._cols, this._rows, this._csScreen(), px, py, size);
  },

  // The part of the stage currently on screen, in STAGE coordinates, or null
  // when the whole stage should be rasterised instead.
  //
  // Why this exists: the pixel budget is per layer, and a layer covering the
  // whole map burns it on area nobody is looking at. A 3003x1925 stage is
  // 5.8 MP, so the 8 MP budget caps k at 1.18 — meaning zooming to 275% just
  // upscales a 1.18x bitmap and the grid, strokes and fog all go soft. At that
  // zoom the viewport shows roughly 440x290 stage px, about 4% of the map, so
  // ~96% of those pixels were never visible. Sizing the layer to the viewport
  // instead lets k reach the full viewScale x dpr and stay well inside budget.
  //
  // Rotation is handled by mapping the viewport's four corners into stage
  // space and taking their bounding box. #map-stage rotates about its own
  // centre, so a corner at (zx, zy) in the un-scaled #map-zoom space becomes
  // _stageDelta(zx - W/2, zy - H/2) + (W/2, H/2) — the same conversion
  // _stagePoint uses, reused rather than re-derived. For the rotations this
  // panel supports (0/90/180/270, all _stageDelta implements) the rotated
  // viewport is still axis-aligned in stage space, so the bounding box is
  // exact rather than conservative.
  //
  // Returns null (⇒ keep the old full-stage behaviour) when:
  //   • the scroll container isn't measurable yet;
  //   • the whole stage already fits, where the two are equivalent anyway.
  // Whether what's on screen now lies inside what each canvas layer last
  // painted (its _covers, set by _sizeLayer). A turned map: not worked out,
  // so always repainted, as before.
  _viewInsidePainted(){
    const b = this._body; if (!b || this._mapRotation) return false;
    const scroll = b.querySelector('#map-scroll'); if (!scroll) return false;
    const vs = this._viewScale || 1;
    const x = scroll.scrollLeft / vs, y = scroll.scrollTop / vs, w = scroll.clientWidth / vs, h = scroll.clientHeight / vs;
    const layers = ['#map-canvas', '#draw-canvas'].concat(this._fog !== null ? ['#fog-canvas'] : []).map(s => b.querySelector(s)).filter(Boolean);
    return layers.length > 0 && layers.every(c => { const r = c._covers; return !!r && x >= r.x - 0.5 && y >= r.y - 0.5 && x + w <= r.x + r.w + 0.5 && y + h <= r.y + r.h + 0.5; });
  },
  _visibleStageRect(){
    const b = this._body; if (!b) return null;
    const scroll = b.querySelector('#map-scroll'); if (!scroll) return null;
    const vs = this._viewScale || 1;
    const cs = this._csScreen();
    const W = this._cols * cs, H = this._rows * cs;
    if (!(W > 0 && H > 0)) return null;
    const vw = scroll.clientWidth, vh = scroll.clientHeight;
    if (!(vw > 0 && vh > 0)) return null;

    if (this._mapRotation){
      // Viewport box in un-scaled #map-zoom coordinates.
      const so = this._sizerOff(scroll);
      const zx0 = (scroll.scrollLeft - so.x) / vs,      zy0 = (scroll.scrollTop - so.y) / vs;
      const zx1 = (scroll.scrollLeft - so.x + vw) / vs, zy1 = (scroll.scrollTop - so.y + vh) / vs;
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      // (the turned map's middle, in the box: its width and height swap on a quarter turn)
      const q = this._rotQuarter(), BW = q ? H : W, BH = q ? W : H;
      for (const [zx, zy] of [[zx0,zy0],[zx1,zy0],[zx0,zy1],[zx1,zy1]]){
        const d = this._stageDelta(zx - BW / 2, zy - BH / 2);
        const px = d.x + W / 2, py = d.y + H / 2;
        if (px < minX) minX = px; if (px > maxX) maxX = px;
        if (py < minY) minY = py; if (py > maxY) maxY = py;
      }
      const padR = Math.max(cs, 64 / vs);
      let rx = Math.max(0, minX - padR), ry = Math.max(0, minY - padR);
      let rw = Math.min(W, maxX + padR) - rx, rh = Math.min(H, maxY + padR) - ry;
      if (!(rw > 0 && rh > 0)) return null;
      if (rx <= 0 && ry <= 0 && rw >= W && rh >= H) return null;   // covers it all
      return { x: rx, y: ry, w: rw, h: rh };
    }
    // scrollLeft/clientWidth are in SIZER units, which are stage x viewScale
    // (#map-scroll sits outside the map's transform). Divide to get stage px.
    const w = vw / vs, h = vh / vs;
    if (w >= W && h >= H) return null;          // whole stage visible
    // A margin either side so a scroll doesn't expose unpainted canvas —
    // a quarter of the screen: panning stays inside what's painted for a
    // while (_onMapScroll skips repainting until it leaves). It was 64 px,
    // and every pan step repainted the grid, the fog and the drawings: 50 ms
    // a frame on a phone (measured), the pan stuttered. The layers' pixel
    // budget (_canvasK) keeps the memory in hand.
    const padX = Math.max(cs, 64 / vs, w * 0.25), padY = Math.max(cs, 64 / vs, h * 0.25);
    let x = scroll.scrollLeft / vs - padX;
    let y = scroll.scrollTop  / vs - padY;
    let rw = w + padX * 2, rh = h + padY * 2;
    x = Math.max(0, Math.min(x, Math.max(0, W - rw)));
    y = Math.max(0, Math.min(y, Math.max(0, H - rh)));
    rw = Math.min(rw, W - x);
    rh = Math.min(rh, H - y);
    return { x, y, w: rw, h: rh };
  },

  // Size one layer and hand back a context already scaled by k, so every
  // existing draw call keeps working in stage coordinates unchanged.
  // `force` re-sizes even when dimensions match — needed after a k change,
  // since the backing store must be reallocated to change resolution.
  _sizeLayer(canvas, W, H, force){
    // Cover only what's on screen when that's a win (see _visibleStageRect),
    // otherwise the whole stage exactly as before.
    const vis = this._visibleStageRect();
    const cw = vis ? vis.w : W, ch = vis ? vis.h : H;
    const ox = vis ? vis.x : 0,  oy = vis ? vis.y : 0;
    const k = this._canvasK(cw, ch);
    const bw = Math.max(1, Math.round(cw * k)), bh = Math.max(1, Math.round(ch * k));
    if (force || canvas.width !== bw || canvas.height !== bh){
      // Assigning width/height reallocates AND resets all context state,
      // including the transform — so it has to be re-applied below.
      canvas.width = bw; canvas.height = bh;
    }
    // CSS size stays in stage px; the extra backing pixels are what buy the
    // sharpness. Without this the canvas would render k× too large.
    canvas.style.width = cw + 'px';
    canvas.style.height = ch + 'px';
    canvas.style.left = ox + 'px';
    canvas.style.top  = oy + 'px';
    canvas._covers = vis ? { x: ox, y: oy, w: cw, h: ch, k } : null;   // (see _onMapScroll)
    const ctx = canvas.getContext('2d');
    // The translate is what keeps EVERY existing draw call correct without
    // touching it: callers still work in stage coordinates and still clear
    // with (0, 0, stageW, stageH); anything outside the covered rect simply
    // falls off the canvas and is clipped, which is exactly what we want.
    ctx.setTransform(k, 0, 0, k, -ox * k, -oy * k);
    return ctx;
  },

  // Repaint the layers when the viewport moves over the map. Only meaningful
  // while the layers are viewport-sized; a full-stage layer already covers
  // wherever the user scrolled to. rAF-throttled — scroll fires far faster
  // than there is any point redrawing.
  _onMapScroll(){
    if (this._scrollRaf) return;
    this._scrollRaf = requestAnimationFrame(() => {
      this._scrollRaf = null;
      if (!this._body || !this._visibleStageRect()) return;
      // Still inside what every layer has painted: nothing to do.
      if (this._viewInsidePainted()) return;
      // All three layers size and position themselves, so moving the viewport
      // just means asking each to repaint.
      const gridC = this._body.querySelector('#map-canvas');
      if (gridC) this._drawGrid(gridC, this._csScreen());
      this._drawAllStrokes();
      if (this._fog !== null) this._drawFog();
    });
  },

  // Re-rasterise every layer at the current zoom. Debounced by its callers:
  // reallocating three backing stores on each wheel tick would be far worse
  // than the moment of softness while the zoom settles.
  _requalityCanvases(){
    const b = this._body; if (!b) return;
    const k = this._canvasK(this._cols * this._csScreen(), this._rows * this._csScreen());
    // Ratio, not absolute difference. k now ranges roughly 0.2–3, and a fixed
    // 0.05 gap means "20% of the resolution" down at 0.2 but under 2% up at 3
    // — so the low end would sit at a stale resolution indefinitely.
    if (Math.abs(k - this._appliedK) / Math.max(k, this._appliedK) < 0.05) return;
    this._appliedK = k;
    const canvas = b.querySelector('#map-canvas');
    if (canvas) this._drawGrid(canvas, this._csScreen());
    const drawC = b.querySelector('#draw-canvas');
    if (drawC){
      this._sizeLayer(drawC, this._cols * this._csScreen(), this._rows * this._csScreen(), true);
      this._drawAllStrokes();
    }
    if (this._fog !== null) this._drawFog(true);
  },
  _scheduleRequality(){
    // The grid is redrawn IMMEDIATELY, not on the debounce. Now that k tracks
    // the zoom downwards as well as up, waiting would leave a canvas rendered
    // for the old scale stretched over the new one — and the grid is the one
    // layer where that reads as an obvious defect rather than mild softness.
    // It costs ~1 ms (measured) because it is only strokes, so there is no
    // reason to make it wait behind the two expensive layers.
    const b = this._body;
    const gridC = b && b.querySelector('#map-canvas');
    if (gridC) this._drawGrid(gridC, this._csScreen());
    clearTimeout(this._requalityTimer);
    this._requalityTimer = setTimeout(() => {
      // (settled: the picture drawn sharp at the new zoom, once)
      const z = this._body && this._body.querySelector('#map-zoom'); if (z) z.style.willChange = '';
      this._swapBgLevel();
      this._requalityCanvases();
    }, 180);
  },

  _drawAllStrokes(){
    const b = this._body; if (!b) return;
    const canvas = b.querySelector('#draw-canvas'); if (!canvas) return;
    const cs = this._csScreen();
    // Size the layer HERE rather than trusting whatever transform was left on
    // it, matching _drawGrid and _drawFog which have always been
    // self-sufficient. This used to read the context directly, which was safe
    // only while the canvas always covered the whole stage — a stale transform
    // was still the right transform. Now that layers track the viewport, a
    // redraw after the view moved would paint every stroke at the previous
    // scroll offset. Four callers (the eraser, the remote-update repaint, the
    // live-stroke preview and the rAF flush) reach here without sizing first,
    // so the guarantee belongs in one place, not at each of them.
    //
    // Cheap to call repeatedly: _sizeLayer only reallocates when the backing
    // dimensions actually change, which is the same reason _drawFog can do it
    // on every fog-paint mousemove.
    const ctx = this._sizeLayer(canvas, this._cols * cs, this._rows * cs);
    // Clearing uses STAGE dimensions — canvas.width is k× larger and would be
    // scaled by k again, clearing k² the area.
    ctx.clearRect(0, 0, this._cols * cs, this._rows * cs);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const scale = this._bgMapScale || 1;
    (this._drawings||[]).forEach(s => {
      if (!s.p || s.p.length < 2) return;
      ctx.strokeStyle = s.c || '#ff4040';
      ctx.lineWidth = (s.s || 4) * scale;
      ctx.beginPath();
      ctx.moveTo(s.p[0], s.p[1]);
      for (let i = 2; i < s.p.length; i += 2) ctx.lineTo(s.p[i], s.p[i+1]);
      ctx.stroke();
    });
    this._renderAreas();
  },
  _drawStrokeIncremental(canvas, stroke){
    const ctx = canvas.getContext('2d');
    const p = stroke.p;
    if (p.length < 4) return;
    ctx.strokeStyle = stroke.c || '#ff4040';
    ctx.lineWidth = (stroke.s || 4) * (this._bgMapScale || 1);
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(p[p.length-4], p[p.length-3]);
    ctx.lineTo(p[p.length-2], p[p.length-1]);
    ctx.stroke();
  },

  // Distance from point (px,py) to the line segment (x1,y1)→(x2,y2).
  _distToSegment(px, py, x1, y1, x2, y2){
    const dx = x2 - x1, dy = y2 - y1;
    const len2 = dx*dx + dy*dy;
    if (len2 === 0) return Math.hypot(px - x1, py - y1);
    let t = ((px - x1) * dx + (py - y1) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const cx = x1 + t * dx, cy = y1 + t * dy;
    return Math.hypot(px - cx, py - cy);
  },

  // Eraser hit-test: walk every stored stroke, check the cursor against each
  // segment. The first stroke whose closest segment is within the brush
  // radius gets removed and the canvas is repainted. Returns true on a hit.
  // The eraser from one pointer event to the next (screen points): every
  // 6 px of the way, inside the 8 px it grabs at. Only the points the events
  // landed on were tried — a quick swipe across a line jumped it.
  _eraseAlong(x0, y0, x1, y1, el){
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 6));
    let hit = false;
    for (let i = 1; i <= n; i++){
      const p = this._stagePoint(x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n, el);
      if (this._eraseStrokeAt(Math.round(p.x), Math.round(p.y))) hit = true;
    }
    return hit;
  },
  _eraseStrokeAt(x, y){
    if (!this._drawings || !this._drawings.length) return false;
    // Hit radius scales with the stroke width so thicker lines are also easier
    // to grab, plus a fixed grab affordance around it.
    //
    // The affordance has to be in SCREEN pixels, which is what the old comment
    // claimed ("8 screen-pixels regardless of zoom") and what the arithmetic
    // did not deliver: x/y arrive from _stagePoint in STAGE pixels, so a bare
    // 8 was 8 stage px and the on-screen slop moved with the zoom. Zoomed out
    // to 0.4 it shrank to ~3 screen px and erasing a thin line became a game
    // of pixel-hunting; zoomed in to 2.5 it grew to ~20 and grabbed lines the
    // cursor wasn't near. Dividing by the stage→screen factor holds it at a
    // constant on-screen size. (Listed as an optional one-liner in the
    // per-device zoom plan and never actually done.)
    //
    // The stroke's own half-width stays in world units on purpose — a thick
    // line really is thicker on the map.
    const scr = this._screenScale() || 1;
    for (let i = this._drawings.length - 1; i >= 0; i--){
      const s = this._drawings[i];
      const p = s.p; if (!p || p.length < 2) continue;
      const halfW = ((s.s || 4) * (this._bgMapScale || 1)) / 2;
      const radius = Math.max(8 / scr, halfW + 6 / scr);
      let hit = false;
      if (p.length === 2){
        // Single-point stroke (a dot).
        hit = Math.hypot(p[0] - x, p[1] - y) <= radius;
      } else {
        for (let j = 2; j < p.length; j += 2){
          if (this._distToSegment(x, y, p[j-2], p[j-1], p[j], p[j+1]) <= radius){
            hit = true; break;
          }
        }
      }
      if (hit){
        this._drawings.splice(i, 1);
        this._drawAllStrokes();
        return true;
      }
    }
    return false;
  },

  // Multiply every token's pixel position by (newScale / _lastTokenScale).
  // Keeps tokens in the same map-relative position when the bg image is
  // resized. _lastTokenScale tracks the scale tokens are currently aligned
  // to, so repeated calls compose correctly.
  // Display label for a token — strips multi-word PC names down to the
  // first name so "Zindle \"Deathwhistle\" Farrago" reads as just "Zindle"
  // on the map. The full label stays on t.label for party↔token matching
  // and the rename input in the token options panel.
  // The fighter this token stands for: linked by id when the tracker placed
  // it, by name otherwise — the same two-step the areas menu uses, because a
  // token dropped by hand and a combatant typed in by hand only ever agree
  // on the name.
  // Frightened: "can't willingly move closer to the source of its fear". A
  // player's drag closer is refused (→ true); the DM's is allowed, with a
  // warning — the DM may be setting things right.
  _fearBlocks(t, to, from){
    if (!sktRuleOn('fear')) return false;
    const c = this._combatantFor(t);
    const by = c && c.frightenedBy;
    if (!by || !(c.conditions || []).some(k => String(k).toLowerCase() === 'frightened') || !to || !from) return false;
    const st = sktTokenForCombatant(this._tokens || [], { id: by.id, name: by.name });
    if (!st || st.x == null || st === t) return false;
    const before = Math.hypot(from.x - st.x, from.y - st.y), after = Math.hypot(to.x - st.x, to.y - st.y);
    if (after >= before - 1) return false;
    const player = document.body.classList.contains('player-mode');
    if (typeof showToast === 'function') showToast(c.name + ' is frightened of ' + by.name + (player ? ' — it can’t move closer' : ' — it can’t willingly move closer (moved anyway)'), { alert: true });
    return player;
  },
  // Walls: a player's creature can't walk through one (nor a closed door).
  // The way the drag went, square by square: at the first step that crosses
  // a wall it stops, on the square before — and the turn's count stops there
  // too. The DM's moves are their own. → where it stops, or null (clear).
  _wallStop(t, to, from, path, ev){
    // (Table rules: walls for players; for the DM too when that's on — Alt
    // held is the DM's way through: a creature that can phase, a door the
    // map hasn't been told is open.)
    const pl = document.body.classList.contains('player-mode');
    if (!to || !from || !sktRuleOn('walls') || (!pl && (!sktRuleOn('wallsDM') || (ev && ev.altKey)))) return null;
    const S = sktSightSrc({ drawings: this._drawings, cs: this._csScreen() || 50, ftPerCell: this._ftPerCell, gridType: this._gridType, light: 'bright' });
    if (!S.walls.length) return null;
    const cs = this._csScreen() || 50, pts = [[from.x, from.y]];
    const cells = path && Array.isArray(path.cells) ? path.cells : null;
    if (cells && cells.length > 1){
      const ctr = c => path.hex ? this._hexCentre(c) : [path.ox + c[0] * cs, path.oy + c[1] * cs];
      cells.slice(1).forEach(c => pts.push(ctr(c)));
    }
    pts.push([to.x, to.y]);
    for (let i = 1; i < pts.length; i++){
      if (!this._stepBlocked(S, pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1])) continue;
      if (cells && i < cells.length) cells.length = i;
      if (typeof showToast === 'function') showToast('A wall’s in the way.');
      return { x: pts[i - 1][0], y: pts[i - 1][1] };
    }
    return null;
  },
  // A step from (ax, ay) to (bx, by) that meets a wall — crossing it, or
  // ending on it. The line test counts only a crossing, so a step onto a
  // wall's line and the next off it went through it (measured on the real
  // map: a found wall through a square's middle, a token off the grid).
  // Stretched a pixel past each end, a step that reaches the wall crosses it.
  _stepBlocked(S, ax, ay, bx, by){
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    if (!L) return false;
    const ux = dx / L, uy = dy / L;
    return sktWallBetween(S, ax - ux, ay - uy, bx + ux, by + uy);
  },
  _combatantFor(t){
    if (!t || typeof state === 'undefined' || !Array.isArray(state.combatants)) return null;
    if (t.cid != null){
      const byId = state.combatants.find(c => c.id === t.cid);
      if (byId) return byId;
    }
    if (typeof sktNormName !== 'function') return null;
    const n = sktNormName(t.label || '');
    // By name — but not a fighter linked to a token of its own: a second
    // "Ogre" put down by hand beside the one in the fight showed that ogre's
    // hit points and wore its turn ring.
    const own = c => (this._tokens || []).some(k => k && k !== t && k.cid != null && k.cid === c.id);
    return n ? state.combatants.find(c => sktNormName(c.name) === n && !own(c)) || null : null;
  },
  // ─── Into the fight, from the map ─────────────────────────────────────────
  // A marker put down with + NPC (or a character's token) not in the fight:
  // the token panel's Add to the fight puts it in the Combat Tracker as THIS
  // token — where it stands, hidden or not. The marker's name finds its stat
  // block in the books in use; with none, or more than one printing, the
  // monster picker opens on that name. A group (Shift+click) goes in together.
  _joinable(t){
    if (!t || document.body.classList.contains('player-mode') || typeof panelDefs === 'undefined' || !panelDefs.combat) return [];
    const g = this._group && this._group.size > 1 && this._group.has(t.id)
      ? [...this._group].map(id => (this._tokens || []).find(k => k && k.id === id)).filter(Boolean) : [t];
    const inFight = new Set((state.combatants || []).map(c => c.id));
    return g.filter(k => !k.dead && !this._combatantFor(k) && (!k.isPC || !!this._joinPc(k, inFight)));
  },
  _joinPc(t, inFight){
    const n = sktNormName(t.label || ''), pi = (state.party || []).findIndex(p => p && (p.id === t.cid || sktNormName(p.name) === n));
    return pi >= 0 && !(inFight || new Set((state.combatants || []).map(c => c.id))).has(state.party[pi].id) ? { pi } : null;
  },
  _joinFight(list){
    const C = (typeof panelDefs !== 'undefined') && panelDefs.combat;
    if (!C || !Array.isArray(list) || !list.length) return 0;
    const KEEP = ['label', 'baseName', 'cid', 'portrait', 'icon', 'size', 'color'];
    const before = new Map((this._tokens || []).map(k => [k.id, Object.fromEntries(KEEP.map(f => [f, k[f]]))]));
    let added = 0;
    // The fighter just added is THIS token: whatever the tracker's own
    // placing did with it (took another marker of that name, or put down a
    // new token) is undone.
    const link = (t, c) => {
      if (!c) return;
      for (let i = this._tokens.length - 1; i >= 0; i--){
        const k = this._tokens[i];
        if (!k || k === t || k.cid !== c.id) continue;
        const w = before.get(k.id);
        if (!w){ this._tokens.splice(i, 1); continue; }
        KEEP.forEach(f => { if (w[f] != null) k[f] = w[f]; else delete k[f]; });
      }
      t.cid = c.id; t.label = c.name;
      if (c.baseName) t.baseName = c.baseName; else delete t.baseName;
      sktDressToken(t, c);
      added++;
    };
    const one = (t, d) => {
      if (d.pi != null){ C._addPartyToCombat(d.pi); link(t, (state.combatants || []).find(c => c.id === state.party[d.pi].id)); }
      else link(t, C.addMonster(d, { quiet: true }));
    };
    const done = () => {
      this._saveMap(); this._renderTokens();
      try { C._render && C._render(); } catch(e){}
      if (this._selected){ const s = this._tokens.find(k => k.id === this._selected); if (s) this._showPanel(s); }
    };
    const pool = typeof sktMonsterPool === 'function' ? sktMonsterPool('encounter') : [];
    const ask = new Map();   // name → its markers, for the picker
    list.forEach(t => {
      if (t.isPC){ const p = this._joinPc(t); if (p) one(t, p); return; }
      const name = String(t.baseName || t.label || '').replace(/\s+\d+$/, '').trim();
      const hits = pool.filter(d => String(d.name).toLowerCase() === name.toLowerCase());
      if (hits.length === 1) one(t, hits[0]);
      else { if (!ask.has(name)) ask.set(name, []); ask.get(name).push(t); }
    });
    if (added) done();
    if (added && typeof showToast === 'function') showToast(added === 1 ? list[0].label + ' is in the fight' : added + ' are in the fight');
    // The rest, a name at a time.
    const next = () => {
      const e = ask.entries().next(); if (e.done) return;
      const [name, toks] = e.value; ask.delete(name);
      if (typeof sktPickMonster !== 'function'){ next(); return; }
      sktPickMonster({ title: 'Which monster is “' + name + '”?', action: 'Add to the fight', scope: 'encounter', query: name,
        onPick: d => { toks.forEach(t => one(t, d)); done();
          // (one pick is these markers' — the picker would take more: it closes)
          setTimeout(() => { const x = document.querySelector('#mp-back [data-mp="close"]'); if (x) x.click(); next(); }, 0); return (toks.length > 1 ? toks.length + ' × ' : '') + d.name + ' in the fight'; } });
    };
    next();
    return added;
  },
  // ─── Another one, beside it ───────────────────────────────────────────────
  // Five more goblins: the token panel's Copy puts another beside this one,
  // looking the same (its picture, size, colour, height, light; hidden if it
  // is). One in the fight goes into the tracker too, as the tracker's own
  // Duplicate does it — "Goblin 1", "Goblin 2", full hit points, none of the
  // first one's conditions. A marker not in the fight is copied, numbered the
  // same way. Not a character's: there is one of each.
  // Copies made as one Undo: the fighter the tracker gained and the token
  // together. Two separate entries left a "Goblin 2" in the fight with no
  // token when only the map's was taken back.
  _copyAsOne(fn){
    if (typeof sktUndoable !== 'function') return fn();
    let out;
    sktUndoable('Copy', () => { out = fn(); }, { keys: ['skt-combat-v1', 'skt-party-v1', 'skt-battlemap-v1'], quiet: true });
    return out;
  },
  _copyUndoToast(msg){
    if (typeof showToast !== 'function') return;
    showToast(msg, typeof sktUndo === 'function' ? { action: { label: 'Undo', run: () => sktUndo() } } : undefined);
  },
  _copyable(t){
    return !!t && !t.isPC && !document.body.classList.contains('player-mode');
  },
  // Ctrl+C on the selected token (or its group), Ctrl+V: another set where
  // the pointer is on the map, spaced as they were — or beside them, with the
  // pointer off it. Again for more. The DM's, on the focused map window; text
  // being typed or selected keeps its own Ctrl+C.
  _hoverStage(){ return this._hoverAt ? this._stagePoint(this._hoverAt.cx, this._hoverAt.cy) : null; },
  _clipKey(e){
    if (document.body.classList.contains('player-mode')) return;
    const tg = e.target;
    if (tg && (tg.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(tg.tagName || ''))) return;
    if (document.querySelector('.modal-backdrop')) return;
    const win = this._body && this._body.closest('.window'); if (!win || !win.classList.contains('focused')) return;
    const k = String(e.key).toLowerCase();
    if (k === 'c'){
      const sel = typeof getSelection === 'function' ? String(getSelection() || '') : '';
      const t = !sel && this._selected && (this._tokens || []).find(x => x && x.id === this._selected);
      const set = t ? this._copySet(t) : [];
      if (!set.length) return;
      e.preventDefault();
      this._clip = set.map(x => x.id);
      if (typeof showToast === 'function') showToast((set.length > 1 ? set.length + ' tokens' : set[0].label) + ' copied — Ctrl+V puts ' + (set.length > 1 ? 'them' : 'another') + ' where the pointer is');
      return;
    }
    const src = (this._clip || []).map(id => (this._tokens || []).find(x => x && x.id === id)).filter(x => this._copyable(x));
    if (!src.length) return;
    e.preventDefault();
    const h = this._hoverStage();
    // (spaced as they were: each keeps its place from the set's middle)
    const mx = src.reduce((s, x) => s + x.x, 0) / src.length, my = src.reduce((s, x) => s + x.y, 0) / src.length;
    const made = this._copyAsOne(() => src.map(x => this._copyToken(x, h ? { x: h.x + x.x - mx, y: h.y + x.y - my } : null)).filter(Boolean)) || [];
    if (!made.length) return;
    this._copyUndoToast(made.length > 1 ? made.length + ' placed' : made[0].label + ' placed');
    if (made.length > 1){ this._group = new Set(made.map(x => x.id)); this._renderTokens(); }
    else { this._selected = made[0].id; this._showPanel(made[0]); this._renderTokens(); }
  },
  // What Copy copies: this token, or the group it's in (Shift+click) — three
  // goblins, three more. A group's characters stay one of each.
  _copySet(t){
    if (!this._copyable(t)) return [];
    return this._withGroup(t).filter(k => this._copyable(k));
  },
  // This token, or — when it's one of a group (Shift+click) — the group.
  // Copy, Hide and Del (and the Delete key) take the lot: the ambush hidden
  // in one press, the fallen cleared away together.
  _withGroup(t){
    if (!t) return [];
    return this._group && this._group.size > 1 && this._group.has(t.id)
      ? [...this._group].map(id => (this._tokens || []).find(k => k && k.id === id)).filter(Boolean) : [t];
  },
  _delTokens(list){
    const gone = new Set(list);
    const wasPC = list.some(x => x && x.isPC);
    this._tokens = (this._tokens || []).filter(x => !gone.has(x));
    if (this._group) list.forEach(x => x && this._group.delete(x.id));
    this._selected = null; this._closePanel(); this._saveMap();
    if (wasPC) this._render(); else this._renderTokens();
  },
  _copyToken(t, at){
    if (!this._copyable(t)) return null;
    const LOOK = ['size', 'color', 'portrait', 'picOwn', 'icon', 'hidden', 'elev', 'rotation', 'lt', 'dv'];
    const look = Object.fromEntries(LOOK.filter(f => t[f] != null).map(f => [f, t[f]]));
    const spot = this._freeCellNear(at ? at.x : t.x, at ? at.y : t.y, t.size) || { x: t.x, y: t.y };
    const C = (typeof panelDefs !== 'undefined') && panelDefs.combat;
    const c = this._combatantFor(t);
    let k;
    if (c && !c.isPC && C && typeof C._duplicate === 'function'){
      const ids = new Set((state.combatants || []).map(x => x.id));
      const toks = new Set((this._tokens || []).map(x => x.id));
      C._duplicate(state.combatants.findIndex(x => x.id === c.id));
      const nc = (state.combatants || []).find(x => !ids.has(x.id));
      if (!nc) return null;
      // (the tracker may have put a token down for it already — wherever the
      // view's middle was: that one is it, moved here)
      k = (this._tokens || []).find(x => x && !toks.has(x.id) && x.cid === nc.id);
      if (!k){ k = _sktTokenForNewCombatant(nc, spot.x, spot.y); this._tokens.push(k); }
      Object.assign(k, look, { x: spot.x, y: spot.y, label: nc.name, cid: nc.id, dead: false });
      if (nc.baseName) k.baseName = nc.baseName;
      // (the first one's token turns "Goblin 1" as its fighter does: the
      // map follows a rename by cid)
      try { C._render && C._render(); } catch(e){}
    } else {
      const base = String(t.baseName || t.label || '').replace(/\s+\d+$/, '').trim() || 'Token';
      const same = (this._tokens || []).filter(x => x && !x.isPC && String(x.baseName || x.label || '').replace(/\s+\d+$/, '').trim() === base);
      const taken = new Set(same.map(x => { const m = String(x.label || '').match(/\s(\d+)$/); return m ? +m[1] : 1; }));
      if (t.label === base){ t.label = base + ' 1'; }
      t.baseName = base;
      let n = 1; while (taken.has(n)) n++;
      k = Object.assign({ id: uid(), label: base + ' ' + n, baseName: base, x: spot.x, y: spot.y, isPC: false, dead: false }, look);
      this._tokens.push(k);
    }
    this._saveMap(); this._renderTokens();
    return k;
  },
  // Hurt things look hurt: a ring at half HP and a brighter one near the end.
  // Two bands, not six — the point is to read the state of a fight off the
  // board in one glance, and the tracker is where exact numbers live.
  //
  // Players see it for monsters unless the DM has monster stats on "hide",
  // which is the same setting that decides whether they see a tier at all.
  _woundOf(t){
    const c = this._combatantFor(t);
    if (!c || c.dead) return '';
    const max = +c.hpMax || 0, hp = +c.hp || 0;
    if (max <= 0 || hp <= 0) return '';
    if (!c.isPC && document.body.classList.contains('player-mode')){
      const C = (typeof panelDefs !== 'undefined') && panelDefs.combat;
      if (C && typeof C._statsMode === 'function' && C._statsMode() === 'hide') return '';
    }
    const pct = (hp / max) * 100;
    return pct <= 25 ? 'wound-low' : pct <= 50 ? 'wound-half' : '';
  },
  // ─── Moved this turn, and Take back ───────────────────────────────────────
  // The creature whose turn it is, when this screen moves it: the DM's any
  // creature's, a phone only its own (the TV none).
  _myTurnTok(){
    if (typeof state === 'undefined' || !(+state.combatRound > 0) || state.activeCombatantId == null) return null;
    const c = (state.combatants || []).find(x => x && x.id === state.activeCombatantId);
    const t = c && typeof sktTokenForCombatant === 'function' ? sktTokenForCombatant(this._tokens || [], c) : null;
    if (!t) return null;
    // (a player's phone counts its own creature's moves; the TV, which has no
    // creature of its own, whoever's turn it is when anyone may move anyone —
    // a goblin's count on Zoey's phone was only clutter)
    if (document.body.classList.contains('player-mode') && !(typeof paPc === 'function' && paPc() ? sktPlayerMayMoveToken(t) : sktMayDragToken(t))) return null;
    return t;
  },
  // Under the map: "Moved 15 / 30 ft", red past it, and Take back while
  // there is a move this turn to take back. A phone showed the count only
  // while a finger was dragging.
  _footMove(){
    const f = this._body && this._body.querySelector('.map-foot'), el = f && f.querySelector('.map-foot-move');
    if (!el) return;
    const t = this._myTurnTok(), mi = t && this._moveInfo(t);
    f.classList.toggle('has-move', !!mi);
    if (!mi){ el.hidden = true; el.dataset.k = ''; el.innerHTML = ''; return; }
    el.hidden = false;
    const back = typeof sktMoveBackable === 'function' && sktMoveBackable(this._tokens, t);
    const key = [t.id, mi.moved, mi.budget, back].join('|');
    if (el.dataset.k === key) return;
    el.dataset.k = key;
    const c = this._combatantFor(t), nm = (c && c.name) || t.label || '';
    el.classList.toggle('over', mi.budget != null && mi.moved > mi.budget);
    el.innerHTML = '<span title="' + esc(nm) + '’s movement this turn">Moved <strong>' + mi.moved + '</strong>' + (mi.budget != null ? ' / ' + mi.budget : '') + ' ft</span>'
      + (back ? '<button class="btn small map-foot-back" type="button" title="' + esc(nm) + ' back where it stood before its last move, and those feet back">Take back</button>' : '');
    const b = el.querySelector('.map-foot-back');
    if (b) b.addEventListener('click', e => { e.stopPropagation(); this._takeBack(); });
  },
  // The last move of the creature whose turn it is, undone: where it stood,
  // what it holds, the feet. An opportunity attack it drew and nobody has
  // answered goes with it (one answered fixes the move: see the Turn View).
  _takeBack(){
    const t = this._myTurnTok();
    if (!t || typeof sktMoveBack !== 'function' || !sktMoveBack(this._tokens, t)) return false;
    const T = (typeof panelDefs !== 'undefined') && panelDefs.turnview;
    if (T && typeof T._moveTakenBack === 'function') T._moveTakenBack(t);
    this._measureHide();
    this._saveMap();
    this._renderTokens();
    if (T && typeof T._syncMoved === 'function') T._syncMoved();
    return true;
  },
  // A move made on another screen (a player's phone): the DM's Turn View
  // asks about opportunity attacks as it does for one made here. Measured:
  // walking Zoey away from an ogre on her phone asked nothing at all.
  // _turnTokAt before the tokens are replaced, _turnTokMoved after. A move
  // taken back (fewer feet walked than before) withdraws the question.
  _turnTokAt(){
    if (document.body.classList.contains('player-mode') || typeof sktTurnMoved !== 'function') return null;
    if (typeof state === 'undefined' || !(+state.combatRound > 0) || state.activeCombatantId == null) return null;
    const c = (state.combatants || []).find(x => x && x.id === state.activeCombatantId);
    const t = c && sktTokenForCombatant(this._tokens || [], c);
    return t && t.id != null ? { id: t.id, x: t.x, y: t.y, elev: +t.elev || 0, ft: sktTurnMoved(t) } : null;
  },
  _turnTokMoved(was){
    if (!was) return;
    const t = (this._tokens || []).find(k => k && k.id === was.id);
    if (!t || (t.x === was.x && t.y === was.y && (+t.elev || 0) === was.elev)) return;
    const T = (typeof panelDefs !== 'undefined') && panelDefs.turnview;
    if (!T || !T._body) return;
    T._mapCache = null;
    try {
      if (sktTurnMoved(t) < was.ft){ if (typeof T._moveTakenBack === 'function') T._moveTakenBack(t); }
      else if (typeof T._checkProvoke === 'function') T._checkProvoke(t, { x: was.x, y: was.y, elev: was.elev });
    } catch(e){}
  },
  // ─── What a player can see of a creature ──────────────────────────────────
  // A tap on someone else's token on a phone did nothing: its name and how
  // hurt it looks were in a tooltip, which a finger never shows. A short tap
  // (not a drag, not a hold — that pings) shows a card over it: the name,
  // what the DM lets players see of its hit points (the tracker's setting),
  // its conditions, and how far it is from your own creature, edge to edge
  // as an attack's reach is counted. Gone at the next touch, or in 6 s.
  _tapCard(t, x0, y0, endEv){
    const t0 = Date.now();
    const end = ev => {
      document.removeEventListener(endEv, end, true);
      const p = (ev.changedTouches && ev.changedTouches[0]) || ev;
      if (p && p.clientX != null && Math.hypot(p.clientX - x0, p.clientY - y0) < 10 && Date.now() - t0 < 500) this._tokCard(t);
    };
    document.addEventListener(endEv, end, true);
  },
  _tokCard(t){
    const b = this._body; if (!b || !t) return null;
    this._tokCardOff();
    const el = b.querySelector('#map-stage .map-token[data-tid="' + CSS.escape(String(t.id)) + '"]'), host = b.querySelector('.bm-main');
    if (!el || !host) return null;
    const title = this._tokenTitle(t), cut = title.indexOf(' — ');
    const name = cut >= 0 ? title.slice(0, cut) : title, health = cut >= 0 ? title.slice(cut + 3) : '';
    const c = this._combatantFor(t);
    const conds = ((c && c.conditions) || t.conds || []).filter(Boolean);
    let dist = '';
    const me = typeof paPc === 'function' ? paPc() : null;
    const mt = me && ((this._tokens || []).find(k => k && k.cid != null && k.cid === me.id) || (this._tokens || []).find(k => k && k.isPC && k.label === me.name));
    const T = (typeof panelDefs !== 'undefined') && panelDefs.turnview;
    if (mt && mt !== t && mt.x != null && T && typeof T._edgeFeet === 'function'){
      T._mapCache = null;
      try { const ft = T._edgeFeet(mt, t); if (ft != null) dist = ft + ' ft from you'; } catch(e){}
    }
    const card = document.createElement('div');
    card.className = 'bm-tok-card';
    card.innerHTML = '<b>' + esc(name) + '</b>' + [health, conds.join(', '), dist].filter(Boolean).map(s => '<span>' + esc(s) + '</span>').join('');
    host.appendChild(card);
    const hr = host.getBoundingClientRect(), r = el.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight;
    let left = r.left + r.width / 2 - hr.left - w / 2, top = r.top - hr.top - h - 8;
    if (top < 4) top = r.bottom - hr.top + 8;
    left = Math.max(4, Math.min(hr.width - w - 4, left));
    card.style.left = Math.round(left) + 'px'; card.style.top = Math.round(top) + 'px';
    this._tokCardT = setTimeout(() => this._tokCardOff(), 6000);
    // the next touch anywhere puts it away (after this one has finished)
    setTimeout(() => {
      if (!card.isConnected) return;
      this._tokCardAway = () => this._tokCardOff();
      document.addEventListener('pointerdown', this._tokCardAway, true);
    }, 0);
    return card;
  },
  _tokCardOff(){
    clearTimeout(this._tokCardT);
    if (this._tokCardAway){ document.removeEventListener('pointerdown', this._tokCardAway, true); this._tokCardAway = null; }
    this._body && this._body.querySelectorAll('.bm-tok-card').forEach(x => x.remove());
  },
  // ─── The map goes to whose turn it is ─────────────────────────────────────
  // On a big map the creature whose turn came up was often off the screen,
  // and the DM went looking for it. When the turn moves on and its token is
  // out of view (or at the very edge), the view slides over to put it in the
  // middle; one already in view stays where it is. A player's phone does it
  // for their own turn only — the DM's map, and the TV's, for every turn. A
  // token this screen doesn't draw (hidden from the players, on another
  // floor) isn't gone to.
  _followTurn(){
    const b = this._body; if (!b || this._drag || this._panning) return false;
    if (typeof state === 'undefined' || !(+state.combatRound > 0) || state.activeCombatantId == null) return false;
    if (document.body.classList.contains('player-mode') && typeof paPc === 'function'){
      const me = paPc();
      if (me && me.id !== state.activeCombatantId) return false;
    }
    const c = (state.combatants || []).find(x => x && x.id === state.activeCombatantId);
    const t = c && sktTokenForCombatant(this._tokens || [], c);
    const el = t && b.querySelector('#map-stage .map-token[data-tid="' + CSS.escape(String(t.id)) + '"]');
    const sc = b.querySelector('#map-scroll');
    if (!el || !sc || !el.offsetParent) return false;
    const r = el.getBoundingClientRect(), v = sc.getBoundingClientRect();
    if (!v.width || !v.height) return false;
    const m = Math.min(40, v.width / 6, v.height / 6);
    if (r.left >= v.left + m && r.right <= v.right - m && r.top >= v.top + m && r.bottom <= v.bottom - m) return false;
    const dx = (r.left + r.width / 2) - (v.left + v.width / 2), dy = (r.top + r.height / 2) - (v.top + v.height / 2);
    const reduce = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    sc.scrollBy({ left: Math.round(dx), top: Math.round(dy), behavior: reduce ? 'auto' : 'smooth' });
    return true;
  },
  // Whose turn it is, in a fight that's under way: their token wears a ring.
  _isTurn(t){
    if (!t || typeof state === 'undefined' || !(+state.combatRound > 0) || state.activeCombatantId == null) return false;
    const c = this._combatantFor(t);
    return !!c && c.id === state.activeCombatantId;
  },
  _tokenTitle(t){
    const c = this._combatantFor(t);
    if (!c) return t.label || '';
    const player = document.body.classList.contains('player-mode');
    const C = (typeof panelDefs !== 'undefined') && panelDefs.combat;
    const tier = (C && typeof C._hpTier === 'function') ? C._hpTier(c) : '';
    const mode = (C && typeof C._statsMode === 'function') ? C._statsMode() : 'show';
    // "Hide" means hide: the tracker shows players a "?" in that mode, and a
    // tooltip quietly naming the tier would undo it.
    if (player && !c.isPC && mode === 'hide') return c.name;
    const showNumbers = c.isPC || !player || mode === 'show';
    return c.name + (showNumbers ? ' — ' + (c.hp || 0) + '/' + (c.hpMax || 0) + ' HP' : (tier ? ' — ' + tier : ''));
  },

  // What a token shows. A character's token follows the character as they
  // are now — the picture they uploaded, else their own emoji — not the icon
  // copied when the token was made, so a picture uploaded later reaches the
  // map. Not the species portrait the sheet falls back to: on the map Aaron
  // wants a character without a picture to stay their emoji.
  // A picture of the DM's own on a monster's or NPC's token (the panel's
  // Picture…, or a picture file dropped on the token): squared off round its
  // middle and made small (128 px) so it rides along with the token. WebP,
  // which keeps the clear corners token art comes with (PNG where WebP can't
  // be written). ✕ puts back the one it had. Not a character's: theirs is
  // the one on their sheet.
  _setTokenPicture(t, file, frame){
    if (!t || t.isPC) return Promise.resolve(false);
    const done = () => { this._saveMap(); this._renderTokens(); if (this._selected === t.id){ const tp = this._body && this._body.querySelector('#token-panel'); if (tp && tp.style.display !== 'none') this._showPanel(t); } };
    if (!file){
      if (!t.picOwn) return Promise.resolve(false);
      if (t.picWas) t.portrait = t.picWas; else delete t.portrait;
      delete t.picWas; delete t.picOwn; done();
      return Promise.resolve(true);
    }
    if (!/^image\//.test(file.type || '')){ if (typeof showToast === 'function') showToast('That isn’t a picture: use a PNG, JPG or WebP.'); return Promise.resolve(false); }
    const put = u => {
      if (!t.picOwn){ if (t.portrait) t.picWas = t.portrait; else delete t.picWas; }
      t.portrait = u; t.picOwn = true; done();
      if (typeof showToast === 'function') showToast('A new picture on ' + (t.label || 'the token') + '.');
      return true;
    };
    // Picture…: framed by the DM, as a character's portrait is (a dropped
    // file goes straight on, round its middle).
    if (frame && typeof showCropModal === 'function')
      return showCropModal(file, { size: 128, shape: 'circle', title: 'Frame the token’s picture', type: 'image/webp' }).then(u => u ? put(u) : false);
    return new Promise(res => {
      const url = URL.createObjectURL(file), img = new Image();
      img.onerror = () => { URL.revokeObjectURL(url); if (typeof showToast === 'function') showToast('That picture couldn’t be read.'); res(false); };
      img.onload = () => {
        URL.revokeObjectURL(url);
        const N = 128, c = document.createElement('canvas'); c.width = c.height = N;
        const k = Math.max(N / img.width, N / img.height), w = img.width * k, h = img.height * k;
        c.getContext('2d').drawImage(img, (N - w) / 2, (N - h) / 2, w, h);
        let u = c.toDataURL('image/webp', 0.85);
        if (u.indexOf('data:image/webp') !== 0) u = c.toDataURL('image/png');
        res(put(u));
      };
      img.src = url;
    });
  },
  _tokenFace(t){
    if (t && t.isPC){
      const party = (typeof state !== 'undefined' && state.party) || [];
      const pm = party.find(p => p.id === t.cid) || party.find(p => p.name === t.label);
      if (pm) return pm.portrait || pm.icon || t.icon || '⚔';
    }
    // A monster given a picture in the Combat Tracker shows it here too —
    // unless the DM gave the token one of its own.
    if (t && !t.picOwn && t.cid != null){
      const c = ((typeof state !== 'undefined' && state.combatants) || []).find(k => k && k.id === t.cid);
      if (c && typeof c.portrait === 'string' && c.portrait.indexOf('data:image/') === 0) return c.portrait;
    }
    return t ? (t.portrait || t.icon) : '';
  },

  _tokenDisplayLabel(t){
    if (!t || t.label == null) return '';
    if (!t.isPC) return t.label;
    // Split on whitespace, drop empties, take the first chunk. Names like
    // "Sir Brody" still show "Sir" (the player's first word of choice);
    // if they want "Brody" they can rename via the token options panel.
    const first = String(t.label).trim().split(/\s+/)[0];
    return first || t.label;
  },

  _saveStarredMaps(){
    saveJson('skt-battlemap-starred-v1', [...(this._starredMaps || [])], 'starred maps');
  },

  // Toggle the starred state of a 5etools map path. Returns the new state
  // (true = now starred). Caller is responsible for updating the visual.
  _toggleStarredMap(path){
    if (!this._starredMaps) this._starredMaps = new Set();
    let nowStarred;
    if (this._starredMaps.has(path)){ this._starredMaps.delete(path); nowStarred = false; }
    else { this._starredMaps.add(path); nowStarred = true; }
    this._saveStarredMaps();
    return nowStarred;
  },

  // Render the "Starred" quick-access section in the map picker. Pulls map
  // metadata from `_allMaps` if it's already been indexed; otherwise renders
  // just the paths (title falls back to the filename slug). Returns '' when
  // nothing is starred yet so the modal stays compact for first-time users.
  _renderStarredMapsSection(){
    const set = this._starredMaps;
    if (!set || !set.size) return '';
    // Resolve each starred path to its full metadata if possible.
    const meta = new Map();
    if (Array.isArray(this._allMaps)){
      this._allMaps.forEach(m => meta.set(m.path, m));
    } else {
      // Fall back to whatever per-adventure caches happen to be populated.
      Object.values(this._mapsByAdv || {}).forEach(list => {
        (list || []).forEach(m => { if (!meta.has(m.path)) meta.set(m.path, m); });
      });
    }
    const cards = [...set].map(path => {
      const m = meta.get(path) || { path, title: path.split('/').pop().replace(/\.[^.]+$/, ''), type:'map' };
      // Thumbnail with full-map fallback — same reasoning as the main grid.
      const tokenSrc = assetThumbUrl(m.path);
      const fullSrc  = assetUrl(m.path);
      return `<div class="mapsel-card starred" data-path="${esc(m.path)}" title="${esc(m.title)}${m.advName?' — '+esc(m.advName):''}">
        <button class="mapsel-star on" data-mapsel-star="${esc(m.path)}" title="Unstar">★</button>
        <img crossorigin="anonymous" src="${esc(tokenSrc)}" data-fb="${esc(fullSrc)}" loading="lazy" decoding="async" alt="${esc(m.title)}" onerror="if(this.dataset.fb){this.src=this.dataset.fb;this.removeAttribute('data-fb');}else{this.style.opacity=.3;}">
        <div class="mapsel-title">${esc(m.title)}</div>
        ${m.advName ? `<div class="mapsel-sub">${esc(m.advName)}</div>` : ''}
        <span class="mapsel-badge ${esc(m.type || 'map')}">${m.type==='mapPlayer'?'Player':'DM'}</span>
      </div>`;
    }).join('');
    return `<div id="mapsel-starred-host" style="margin-bottom:14px">
      <div style="font-size:var(--fs-xs);color:var(--text-muted);text-transform:uppercase;letter-spacing:.06em;font-weight:600;margin-bottom:6px;display:flex;align-items:center;gap:6px">
        <span>★ Starred maps</span>
        <span style="color:var(--text-dim);text-transform:none;letter-spacing:0;font-weight:400">${set.size}</span>
      </div>
      <div class="mapsel-grid mapsel-starred-grid">${cards}</div>
    </div>`;
  },

  // Render the "Saved maps" section that sits at the top of the picker
  // modal. Returns empty string when the library is empty so the section
  // doesn't take up vertical space for first-time users.
  _renderSavedMapsSection(){
    if (!this._savedMaps || !this._savedMaps.length) return '';
    const rows = this._savedMaps.map(s => {
      const tokenN = (s.snapshot?.tokens || []).length;
      const fogN   = (s.snapshot?.fog || []).length;
      const drawingN = (s.snapshot?.drawings || []).length;
      // (the map by its name, and what's on it in words: "009-hc2oz-map-1-2-player",
      // "10 tok · 2 drw" read like a file listing)
      const bgLabel = s.snapshot?.bgMapPath
        ? this._mapTitle(s.snapshot.bgMapPath)
        : (s.snapshot?.hadUploadedImage ? '⚠ Upload (no bg)' : 'No background');
      const pl = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
      const stats = [
        tokenN   ? pl(tokenN, 'token') : null,
        drawingN ? pl(drawingN, 'drawing') : null,
        fogN     ? 'fog' : null,
      ].filter(Boolean).join(' · ');
      return `<div class="mapsel-saved-row" style="display:flex;align-items:center;gap:6px;background:var(--panel-2);border:1px solid var(--border);border-radius:4px;padding:5px 8px;margin-bottom:4px;font-size:var(--fs-md)">
        <button data-savedmap-load="${esc(s.id)}" style="flex:1;background:transparent;border:none;color:var(--text);font-family:inherit;font-size:var(--fs-md);cursor:pointer;text-align:left;padding:2px 4px;display:flex;flex-direction:column;gap:1px" title="Load this saved map">
          <span style="font-weight:600">${esc(s.name)}</span>
          <span style="font-size:var(--fs-xs);color:var(--text-dim)">${esc(bgLabel)}${stats ? ' · ' + esc(stats) : ''}</span>
        </button>
        <button class="btn icon-btn danger" data-savedmap-del="${esc(s.id)}" title="Delete this saved map" style="padding:2px 6px;font-size:var(--fs-sm)">×</button>
      </div>`;
    }).join('');
    return `<div id="mapsel-saved-host" style="margin-bottom:14px">
      <div style="font-size:var(--fs-xs);color:var(--text-muted);text-transform:uppercase;letter-spacing:.06em;font-weight:600;margin-bottom:6px">Saved maps</div>
      <div style="max-height:200px;overflow-y:auto">${rows}</div>
    </div>`;
  },

  // ─── Saved-maps library ──────────────────────────────────────────────────
  // Persist the saved-map list under its own key. Same try/catch shape as
  // the active-map save — quota errors are swallowed (rare for this list
  // since each entry is small, just metadata + token/fog state).
  _saveSavedMaps(){
    saveJson('skt-battlemap-saved-v1', {saved:this._savedMaps, gone:this._savedGone || {}}, 'saved maps');
  },
  // An upload's file name, for the name a kept map is offered ("Cloud Giant
  // Castle", not "Uploaded map"). This device's uploads only, for the session.
  _uploadNames: {},
  _uploadName(path){
    const id = this._blobIdOf(path), n = id && this._uploadNames[id];
    return n ? n.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_-]+/g, ' ').trim() : null;
  },
  // The map on screen is an upload no saved map keeps: it goes when the next
  // map replaces it.
  _uploadUnkept(){
    if (!this._isSharedUpload(this._bgMapPath)) return false;
    return !(this._savedMaps || []).some(m => m && m.snapshot && m.snapshot.bgMapPath === this._bgMapPath);
  },
  // Save the map on screen to the library (Map ▾ → Choose a map… → Save
  // current as…, Map ▾ → Keep this map, and an upload's Keep it). onDone
  // runs once it's saved (the picker closes itself).
  _saveCurrentAs(onDone){
    // A shared upload has no filename to borrow — splitting "sktblob:u1abc"
    // on "/" just hands the id straight back as the suggested name.
    // (its name from the adventure, once that's read: it suggested the file's)
    const named = this._bgMapPath && !this._isSharedUpload(this._bgMapPath) ? this._mapTitleAsync(this._bgMapPath) : Promise.resolve(null);
    named.then(title => {
    const suggested = title
      ? (title + ((this._tokens||[]).length ? ' — saved' : ''))
      : (_mapBgImage ? (this._uploadName(this._bgMapPath) || 'Uploaded map') : 'Map ' + (this._savedMaps.length + 1));
    showModal('Save map', [
      { id:'name', label:'Map name', type:'text', value: suggested }
    ], 'Save').then(r => {
      if (!r) return;
      const name = (r.name || '').trim();
      if (!name){ if (typeof showToast==='function') showToast('Name required'); return; }
      const lc = name.toLowerCase();
      const clash = this._savedMaps.find(s => (s.name||'').toLowerCase() === lc);
      const commit = () => {
        // Replace any existing entry with the same case-insensitive name so
        // re-saving overwrites instead of cluttering the list.
        const replaced = this._savedMaps.filter(s => (s.name||'').toLowerCase() === lc);
        this._savedMaps = this._savedMaps.filter(s => (s.name||'').toLowerCase() !== lc);
        const entry = {
          id: 'map_' + (typeof uid === 'function' ? uid() : Date.now().toString(36)),
          name,
          ts: Date.now(),
          snapshot: this._snapshotMap(),
        };
        this._savedMaps.unshift(entry);
        // Cap library so quota doesn't creep over time. Saved-map snapshots
        // can be 20-50 KB each with lots of tokens/fog; 40 caps the list at
        // about 1-2 MB worst case. Say WHICH ones went: new entries unshift
        // to the front, so this drops the oldest saves, and doing it in
        // silence meant a full library quietly ate them.
        let dropped = [], droppedEntries = [];
        if (this._savedMaps.length > 40){
          droppedEntries = this._savedMaps.slice(40);
          dropped = droppedEntries.map(s => s.name || 'untitled');
          this._savedMaps.length = 40;
        }
        this._forgetSaved(replaced.concat(droppedEntries));
        this._saveSavedMaps();
        this._updateSavedRefs(entry, replaced.concat(droppedEntries));
        if (onDone) onDone();
        if (typeof showToast === 'function'){
          // An upload whose share failed never reached the server, so there
          // is nothing for the saved map to point at. Say so now, while the
          // image is still on screen to re-upload — not on the day the map
          // is loaded and comes back blank.
          const noArt = entry.snapshot && entry.snapshot.hadUploadedImage;
          showToast('Saved "' + name + '"'
            + (noArt ? ' · its background was never shared, so it will not come back — re-upload it and save again to keep it' : '')
            + (dropped.length ? ` · library full, dropped oldest: ${dropped.join(', ')}` : ''));
        }
      };
      // Overwriting is as destructive as deleting, and the delete button
      // asks first — this didn't, so re-saving under a suggested name (which
      // is derived from the map file, and so collides by default on the same
      // map) silently replaced the earlier save with no way back.
      if (clash && typeof showConfirm === 'function'){
        showConfirm('A saved map named "' + clash.name + '" already exists. Overwrite it?',
          {title:'Overwrite saved map', confirmLabel:'Overwrite', danger:true})
          .then(ok => { if (ok) commit(); });
      } else {
        commit();
      }
    });
    });
  },
  // Saved maps deleted (or overwritten, or past the cap) are remembered as
  // gone, so another DM screen that still has them doesn't bring them back
  // when the lists are merged (sktMergeSavedMaps).
  _savedGone: null,
  _forgetSaved(entries){
    const g = this._savedGone || (this._savedGone = {}), now = Date.now();
    (entries || []).forEach(e => { if (e && e.id) g[e.id] = now; });
  },
  // Another DM screen's saved maps arrived (merged with ours): read them back.
  _reloadSavedMaps(){
    try {
      const d = JSON.parse(localStorage.getItem('skt-battlemap-saved-v1') || '{}');
      this._savedMaps = Array.isArray(d.saved) ? d.saved : [];
      this._savedGone = d.gone && typeof d.gone === 'object' ? d.gone : {};
    } catch(e){}
    this._reconcileSavedRefs();
  },

  // Snapshot the full per-map state into a plain JSON object suitable for
  // long-term storage. Deliberately omits the uploaded-image data URL (too
  // big for localStorage) and any session-only flags (visibility toggles).
  // A map swap, undone as one step: the whole map before it back — its
  // picture, grid, tokens, walls, doors, areas, drawings and fog. Picking a
  // map from the list (or uploading one there, or loading a saved one, or
  // removing the picture) cleared all of that without a word, and nothing
  // brought it back; only a dropped picture asked first. Good until the next
  // swap, here or on another DM screen (a player's token moved since is on
  // the map being undone, so it doesn't stop it).
  _swapSeq: 0,
  _swapHeldPath: null,
  _recordSwap(before, label){
    let mine = ++this._swapSeq, after = null;
    this._holdSwapBlob(before && before.bgMapPath);
    if (typeof sktUndoRecordCustom !== 'function') return;
    sktUndoRecordCustom(label, () => {
      after = this._snapshotMap();
      this._restoreMapSnapshot(before);
      mine = ++this._swapSeq;
      this._holdSwapBlob(after.bgMapPath);
    }, () => {
      this._restoreMapSnapshot(after);
      mine = ++this._swapSeq;
      this._holdSwapBlob(before.bgMapPath);
    }, { valid: () => this._swapSeq === mine });
  },
  // The upload the latest swap's undo (or redo) would bring back is kept on
  // the server, not retired; the one it held before is let go now, if
  // nothing else wants it (_retireBlob says).
  _holdSwapBlob(path){
    const was = this._swapHeldPath;
    this._swapHeldPath = this._isSharedUpload(path) ? path : null;
    if (was && was !== this._swapHeldPath) this._retireBlob(was);
  },
  // An adventure's map, picked from the list (its grid or its starred strip).
  _pickAdvMap(path){
    const before = this._snapshotMap();
    this._bgMapPath = path;
    // Bake token rescale + clear stale drawings/fog BEFORE clobbering
    // scale fields. See _resetMapScene comment for the full rationale.
    this._resetMapScene();
    this._bgMapScale = 1;
    this._lastTokenScale = 1;
    // Different maps have different printed grids — reset any previous
    // alignment so the new map starts at the canonical origin.
    this._gridOffsetX = 0;
    this._gridOffsetY = 0;
    this._saveMap();
    this._loadBgFromPath(path, /*autoFit=*/true);
    // The adventure's own data says where its map's squares are; the
    // previous map's grid stayed, and the DM lined it up by hand.
    this._advGrid(path).then(g => this._useAdvGrid(path, g, 0));
    this._recordSwap(before, 'Changed the map');
  },
  _snapshotMap(){
    return {
      bgMapPath:    this._bgMapPath || null,
      bgMapScale:   this._bgMapScale || 1,
      bgMapSize:    this._bgMapSize || null,
      mapRotation:  this._mapRotation || 0,
      ftPerCell:    this._ftPerCell || 5,
      diagRule:     this._diagRule || 'five',
      gridOffsetX:  this._gridOffsetX || 0,
      gridOffsetY:  this._gridOffsetY || 0,
      cellSize:     this._cellSize,
      cols:         this._cols,
      rows:         this._rows,
      bgColor:      this._bgColor,
      showGrid:     this._showGrid !== false,
      gridType:     this._gridType || 'square',
      cellHighlight:!!this._cellHighlight,
      snapToGrid:   !!this._snapToGrid,
      tokens:       JSON.parse(JSON.stringify(this._tokens || [])),
      fog:          this._fog ? Array.from(this._fog) : null,
      fogStrokes:   JSON.parse(JSON.stringify(this._fogStrokes || [])),
      fogPaintMode: this._fogPaintMode || 'reveal',
      fogBrushMode: this._fogBrushMode || 'grid',
      fogBrushShape:this._fogBrushShape || 'square',
      fogHardness:  this._fogHardness,
      light:        this._light || 'bright',
      gridOpacity:  this._gridOpacity,
      gridColor:    this._gridColor || null,
      gridWidth:    this._gridWidth,
      drawings:     JSON.parse(JSON.stringify(this._drawings || [])),
      // Flag uploaded-image state — restore-time we can warn the user that
      // the background needs re-uploading. The path field stays null.
      hadUploadedImage: !this._bgMapPath && !!_mapBgImage,
    };
  },

  // Apply a saved snapshot to the panel. Replaces every per-map field, then
  // either re-fetches the bg image (5etools path) or clears the in-memory
  // image (upload — can't restore without re-upload). Triggers a re-render.
  _restoreMapSnapshot(snap){
    if (!snap) return;
    this._bgMapPath    = snap.bgMapPath || null;
    this._bgMapScale   = snap.bgMapScale || 1;
    this._bgMapSize    = snap.bgMapSize || null;
    this._mapRotation  = snap.mapRotation || 0;
    this._ftPerCell    = +snap.ftPerCell > 0 ? +snap.ftPerCell : 5;
    this._diagRule     = snap.diagRule || 'five';
    this._gridOffsetX  = snap.gridOffsetX || 0;
    this._gridOffsetY  = snap.gridOffsetY || 0;
    this._cellSize     = snap.cellSize || this._cellSize;
    this._cols         = snap.cols || this._cols;
    this._rows         = snap.rows || this._rows;
    this._bgColor      = snap.bgColor || this._bgColor;
    this._showGrid     = snap.showGrid !== false;
    this._gridType     = snap.gridType || (this._showGrid ? 'square' : 'none');
    this._showGrid     = this._gridType !== 'none';
    this._cellHighlight= !!snap.cellHighlight;
    this._snapToGrid   = !!snap.snapToGrid;
    this._tokens       = Array.isArray(snap.tokens) ? JSON.parse(JSON.stringify(snap.tokens)) : [];
    this._fog          = Array.isArray(snap.fog) ? new Set(snap.fog) : null;
    this._fogStrokes   = Array.isArray(snap.fogStrokes) ? JSON.parse(JSON.stringify(snap.fogStrokes)) : [];
    this._fogPaintMode = snap.fogPaintMode || 'reveal';
    this._fogBrushMode = snap.fogBrushMode || 'grid';
    this._fogBrushShape= snap.fogBrushShape || 'square';
    if (snap.fogHardness != null) this._fogHardness = snap.fogHardness;
    this._light = snap.light || 'bright';
    if (snap.gridOpacity != null) this._gridOpacity = snap.gridOpacity;
    this._gridColor = snap.gridColor || null;
    if (snap.gridWidth   != null) this._gridWidth   = snap.gridWidth;
    this._drawings     = Array.isArray(snap.drawings) ? JSON.parse(JSON.stringify(snap.drawings)) : [];
    this._lastTokenScale = this._bgMapScale;
    // Bg image: either reload via 5etools path, or drop any stale in-memory
    // image (uploads can't survive). The user gets a one-shot toast warning
    // when an upload state is restored without its image.
    if (this._bgMapPath){
      _mapBgImage = null;
      // autoFit: a restored snapshot carries its own world scale and its own
      // image, so this device should fit it fresh rather than keep a zoom
      // chosen for whatever was on screen before.
      this._loadBgFromPath(this._bgMapPath, /*autoFit=*/true);
    } else {
      _mapBgImage = null;
      this._render();
      if (snap.hadUploadedImage && typeof showToast === 'function'){
        showToast('Loaded — this map\u2019s background was never shared, so re-upload it');
      }
    }
    // Same reasoning as _resetMapScene: a restored snapshot is a different
    // scene, so the history that led here no longer applies to it. This path
    // doesn't go through _resetMapScene, so it needs its own reset.
    this._resetUndoBaseline();
    this._saveMap();
    this._broadcast();
  },

  // Reset the scene cleanly when swapping in a NEW map. Three things have
  // to happen, in this order:
  //   1. Bake any in-flight token rescale into canonical pixels by calling
  //      _scaleTokensTo(1) BEFORE clobbering _lastTokenScale. Otherwise
  //      tokens stay at the previous map's scaled coords and appear at
  //      ~40% of their intended positions on the new map.
  //   2. Clear _drawings — they were drawn in the OLD map's coordinate
  //      space (and on top of an image that no longer exists). Keeping
  //      them paints onto whatever pixels happen to land at those coords
  //      in the new image; almost never useful.
  //   3. Clear _fog — fog cells are keyed by "row,col" strings. A new map
  //      has different _cols/_rows (set by _fitGridToBg after this returns),
  //      so old fog cells either disappear silently (outside new bounds)
  //      or paint onto unrelated cells. Cleaner to start fresh.
  // Called by every map-swap path (upload, map-card click, starred-strip
  // map-card click) so the bug doesn't reappear when a fourth call site
  // is added later.
  _resetMapScene(){
    this._scaleTokensTo(1);
    this._drawings = [];
    this._fog = null;
    //   4. Drop the undo history. It describes the OLD map's content, and the
    //      snapshot deliberately excludes the map image — so a single Ctrl+Z
    //      after a swap pasted the previous map's tokens, drawings and fog
    //      cells onto the new one. Measured: switch from a map with two
    //      tokens, a stroke and two fog cells to an empty map, press undo
    //      once, and all of it reappears. Resetting HERE rather than at the
    //      callers means the swap itself also stops being undoable, because
    //      the _saveMap() that follows sees a baseline equal to the state it
    //      is about to write and pushes nothing.
    this._resetUndoBaseline();
  },

  _scaleTokensTo(newScale){
    const old = this._lastTokenScale != null ? this._lastTokenScale : (this._bgMapScale || 1);
    if (!newScale || !old || newScale === old) { this._lastTokenScale = newScale || old; return; }
    const ratio = newScale / old;
    this._tokens.forEach(t => {
      if (t.x != null) t.x *= ratio;
      if (t.y != null) t.y *= ratio;
    });
    // If a token drag is in progress, the drag's anchor (this._drag.startPx /
    // startPy) was captured in pre-zoom stage pixels. Scale it in lockstep
    // with t.x/t.y so the next mousemove computes against the new
    // coordinate system instead of teleporting the token to its pre-zoom
    // location.
    if (this._drag && this._drag.startPx != null){
      this._drag.startPx *= ratio;
      this._drag.startPy *= ratio;
    }
    // Drawings live in stage pixels too — scale them in lockstep.
    (this._drawings||[]).forEach(s => {
      // Areas: origin only, size in feet; terrain: both corners (a hex
      // terrain's cells are grid cells, which scale with the grid); walls and
      // doors: every point — they stayed put while the picture under them
      // grew or shrank, and stopped lining up with the walls drawn on it.
      if (s && s.k === 'tpl'){
        if (s.x != null){ s.x *= ratio; s.y *= ratio; }
        if (s.x2 != null){ s.x2 *= ratio; s.y2 *= ratio; }
        if (Array.isArray(s.pts)) s.pts = s.pts.map(v => +v * ratio);
        return;
      }
      if (!s.p) return;
      for (let i = 0; i < s.p.length; i++) s.p[i] *= ratio;
    });
    this._lastTokenScale = newScale;
  },

  // Apply this device's view zoom. Purely a display operation: it sets one
  // CSS transform and the layout size that drives the scrollbars. It NEVER
  // touches token coordinates, drawing points, or any synced state — which is
  // the whole reason zoom can safely differ per device.
  //
  // Replaces the old _applyZoomTransform, which resized every canvas and
  // rebaked token coords because zoom used to BE the world scale.
  // A map smaller than its window sits in the middle of it (#map-sizer's
  // auto margins in a grid, main.css): the gap before the map, in scroll
  // units. Zero once the map is bigger than the window, so scrolling is as
  // it was. The zoom and pinch anchors measure from the map, not the corner.
  // A quarter or three-quarter turn swaps the map's width and height. The
  // stage was turned about its middle inside a box the size of the unturned
  // map, so its turned outline stuck out past the box's top (and left) —
  // that part of the map couldn't be scrolled to — and the box was the wrong
  // shape for the rest. Turned about its corner and moved back onto the box
  // instead, it fills exactly the turned size the box now has.
  _rotQuarter(){ const r = (((this._mapRotation || 0) % 360) + 360) % 360; return r === 90 || r === 270; },
  _rotTransform(){
    const r = (((this._mapRotation || 0) % 360) + 360) % 360, cs = this._csScreen(), W = this._cols * cs, H = this._rows * cs;
    const t = r === 90 ? [H, 0] : r === 180 ? [W, H] : r === 270 ? [0, W] : [0, 0];
    return 'translate(' + t[0] + 'px,' + t[1] + 'px) rotate(' + r + 'deg)';
  },
  _sizerOff(scrollEl){
    const sizer = scrollEl && scrollEl.querySelector('#map-sizer');
    return { x: sizer ? sizer.offsetLeft : 0, y: sizer ? sizer.offsetTop : 0 };
  },
  _applyViewScale(v){
    if (v != null) this._viewScale = this._clampView(v);
    const b = this._body; if (!b) return;
    const stage = b.querySelector('#map-stage'); if (!stage) return;
    const sizer = b.querySelector('#map-sizer');
    const zoomEl = b.querySelector('#map-zoom');
    const vs  = this._viewScale || 1;
    const cs  = this._csScreen();
    // (turned a quarter: the box is the turned map's shape)
    const q = this._rotQuarter(), W = (q ? this._rows : this._cols) * cs, H = (q ? this._cols : this._rows) * cs;
    if (this._mapRotation) stage.style.transform = this._rotTransform();

    if (zoomEl){
      // While the zoom moves, the map as drawn is scaled by the graphics card
      // (will-change) instead of the whole picture drawn again at each step —
      // a 6105×4000 map was 60 ms of drawing a wheel step (measured), and the
      // zoom stuttered. It's drawn sharp once the zoom settles
      // (_requalityCanvases, below).
      if (this._vsDrawn != null && this._vsDrawn !== vs) zoomEl.style.willChange = 'transform';
      this._vsDrawn = vs;
      zoomEl.style.transformOrigin = '0 0';
      zoomEl.style.transform = 'scale(' + vs + ')';
      zoomEl.style.width  = W + 'px';
      zoomEl.style.height = H + 'px';
    }
    // The sizer carries the SCALED size so #map-scroll can scroll the whole
    // zoomed map. A transform alone leaves layout size unchanged, so without
    // this you'd zoom in and be unable to reach the rest of the map.
    if (sizer){
      sizer.style.width  = (W * vs) + 'px';
      sizer.style.height = (H * vs) + 'px';
    }
    // Consumed by CSS for anything that must stay a fixed SCREEN size despite
    // the transform (mobile token tap targets — see styles/main.css).
    stage.style.setProperty('--bm-vs', String(vs));
    this._counterScaleLabels(vs, true);

    // Re-rasterise the canvas layers at the new zoom, once the zoom settles.
    // Deliberately debounced rather than immediate: reallocating three backing
    // stores per wheel tick would stutter far worse than the brief softness
    // while zooming.
    this._scheduleRequality();

    const slider = b.querySelector('#map-bg-scale'); if (slider) slider.value = vs;
    const pct = b.querySelector('#map-bg-scale-pct');
    // Show the EFFECTIVE zoom — what the user actually perceives — not the
    // bare view multiplier, which is meaningless without the world scale.
    if (pct) pct.textContent = Math.round(vs * (this._bgMapScale || 1) * 100) + '%';
  },

  // Diameter of a size-1 token, in NATURAL (pre-bgMapScale) pixels.
  //
  // On a square grid that's the cell size. On a hex grid it is NOT: _cellSize
  // is the hex's corner-to-corner width (see _drawHexGrid), so the hex is only
  // cs·√3/2 ≈ 0.866·cs from flat to flat, and columns sit 0.75·cs apart. A
  // token drawn at cs was therefore ~15% taller than the hex holding it and
  // spilled into its neighbours on every side. The inscribed circle — the
  // flat-to-flat height — is the largest circle that actually fits.
  // '#rgb' or '#rrggbb' → {r,g,b}, or null. Tolerates the short form because
  // a hand-edited backup or a synced value from another client can carry it;
  // <input type="color"> itself always emits the long form.
  _hexToRgb(hex){
    if (typeof hex !== 'string') return null;
    let h = hex.trim().replace(/^#/, '');
    if (h.length === 3) h = h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
    if (!/^[0-9a-f]{6}$/i.test(h)) return null;
    return { r: parseInt(h.slice(0,2),16), g: parseInt(h.slice(2,4),16), b: parseInt(h.slice(4,6),16) };
  },

  // What Auto currently resolves to, as a hex — seeds the colour input so
  // opening the picker starts from what's on screen rather than from black.
  _autoGridHex(){
    let lum = null;
    if (_mapBgImage){ lum = _bgLuminance(); }
    else {
      const c = this._hexToRgb(this._bgColor);
      if (c) lum = (c.r*299 + c.g*587 + c.b*114) / 1000;
    }
    return (lum != null && lum > 128) ? '#000000' : '#ffffff';
  },

  // ── Measuring ──────────────────────────────────────────────────────────
  // Feet between two map points, the way the rest of the app counts them: on
  // squares the larger of the two cell deltas (5e's "every square is 5 ft",
  // diagonals included — the Turn View's reach and opportunity attacks use the
  // same), on hexes the straight-line distance in hex steps.
  // prevDiag: diagonals already moved this turn (5-10-5 counts on from them).
  _feetBetweenPts(x0, y0, x1, y1, prevDiag){
    const ft = this._ftPerCell || 5;
    if (this._gridType === 'hex'){
      const cs = this._csScreen() || 50, o = this._gridOffPx();
      return sktHexSteps(x0, y0, x1, y1, cs, o.x, o.y) * ft;
    }
    const cs = this._csScreen() || 50;
    return sktGridFeet((x1 - x0) / cs, (y1 - y0) / cs, this._diagRule, ft, prevDiag);
  },
  // Diagonal squares in a move between two points (none on a hex grid).
  _diagBetweenPts(x0, y0, x1, y1){
    if (this._gridType === 'hex') return 0;
    const cs = this._csScreen() || 50;
    return sktGridDiag((x1 - x0) / cs, (y1 - y0) / cs);
  },
  // A token's speed in feet, when it's known: the character's, or the
  // monster's stat block. Null when it isn't. A flyer's is the better of its
  // walking and flying speeds — on a flat map a move doesn't say which it
  // used, and a giant eagle (walk 10, fly 80) went red after two squares
  // while a ghost (walk 0, fly 40) had no limit at all. Swimming, climbing
  // and burrowing need the ground for it, so they stay the table's call.
  _tokenSpeed(t){
    if (!t) return null;
    const pc = (state.party || []).find(p => p && (p.id === t.cid || (t.isPC && p.name === t.label)));
    // As it stands: a grappled or exhausted character's, which can be 0.
    if (pc){
      // (in Wild Shape, the beast's: a dire wolf runs 50, a giant eagle flies 80)
      const W = typeof sktWildStats === 'function' ? sktWildStats(pc) : null;
      const v = W ? +W.speeds.walk || 0 : +(pc.speeds && pc.speeds.walk) || +pc.spd, co = (state.combatants || []).find(x => x && x.id === pc.id),
        fly = Math.max(W ? +W.speeds.fly || 0 : +(pc.speeds && pc.speeds.fly) || 0, sktInState(co, 'Flying') ? 60 : 0);
      if (!(v > 0) && !(fly > 0)) return null;
      const walkNow = v > 0 ? (typeof sktSpeedNow === 'function' ? sktSpeedNow(Object.assign({}, pc, { spd: v })).ft : v) : 0;
      const flyNow = fly > 0 ? (typeof sktSpeedNow === 'function' ? sktSpeedNow(pc, 'fly').ft : fly) : 0;
      const now = Math.max(walkNow, flyNow);
      // A Gloom Stalker's Dread Ambusher: 10 ft more on its first turn of a
      // fight ("at the start of your first turn of each combat").
      const leap = now > 0 && (state.combatRound || 0) === 1 && state.activeCombatantId === pc.id
        && (((pc.sheet || {}).featureList) || []).some(f => f && f.name === 'Dread Ambusher' && !f.info);
      return leap ? now + 10 : now;
    }
    const c = (state.combatants || []).find(x => x && x.id === t.cid);
    const m = c && c._slug && typeof _5eData !== 'undefined' ? _5eData.find(r => r && r.cat === 'monster' && r._slug === c._slug) : null;
    const sp0 = m && m._raw && m._raw.speed, num = x => parseInt(String(x && typeof x === 'object' ? (x.number ?? '') : (x ?? '')).match(/\d+/) || '', 10);
    const walkV = m ? (sp0 && typeof sp0 === 'object' ? num(sp0.walk) : num(m.speed)) : NaN;
    const flyV = m ? (sp0 && typeof sp0 === 'object' ? num(sp0.fly) : num((String(m.speed || '').match(/fly\s*(\d+)/i) || [])[1])) : NaN;
    let v = Math.max(walkV > 0 ? walkV : 0, flyV > 0 ? flyV : 0, sktInState(c, 'Flying') ? 60 : 0);
    // Nothing on land or in the air: a creature that only swims (a giant
    // eel) is in its water, and one with no movement at all (a guardian
    // portrait, a tentacle) has 0 — both had no limit.
    if (!(v > 0) && sp0 && typeof sp0 === 'object'){
      v = Math.max(0, ...['swim', 'climb', 'burrow'].map(k => num(sp0[k]) || 0));
      if (!(v > 0) && Object.keys(sp0).length) v = 0;
      else if (!(v > 0)) return null;
    } else if (!(v > 0)) return null;
    // As it stands, like a character's: 0 grappled, restrained… (2014: stunned too), 10 less slowed.
    const conds = ((c && c.conditions) || []).map(x => String(x).toLowerCase());
    const ed = (state.settings && state.settings.builderEdition) || '2024';
    const cOn = sktRuleOn('speedConds');
    if (cOn && typeof SKT_SPEED_ZERO !== 'undefined' && SKT_SPEED_ZERO.concat(ed === '2014' ? ['stunned'] : []).some(z => conds.some(x => x === z || x.startsWith(z + ' ')))) return 0;
    // Its exhaustion: 2024, 5 ft less a level; 2014, halved from level 2, 0 at 5.
    const ex = typeof sktMonsterExh === 'function' ? sktMonsterExh(c, 'speed') : { lvl: 0 };
    const tg = sktTagsOf(c && c.conditions); if (cOn && tg.zero) return 0;
    let sp = Math.max(0, v - (cOn ? Math.max(c && c.slowed ? (+c.slowed.ft || 10) : 0, tg.less) : 0));
    if (ex.lvl){ sp = ed === '2014' ? (ex.lvl >= 5 ? 0 : ex.lvl >= 2 ? Math.floor(sp / 2) : sp) : Math.max(0, sp - 5 * ex.lvl); }
    if (conds.includes('hasted')) sp *= 2;
    if (cOn && (conds.includes('slowed') || tg.half)) sp = Math.floor(sp / 2);   // (the spell)
    return sp;
  },
  // On its own turn, a creature's move this turn and how far it may go: its
  // Speed, doubled by a Dash. Null for anyone else's token, or outside a fight.
  _moveInfo(t){
    const c = typeof sktMoverOf === 'function' ? sktMoverOf(this._tokens, t) : null;
    if (!c) return null;
    // (+ what standing up from prone cost, kept on the creature)
    return { c, moved: sktTurnMoved(t) + (+c.stood || 0), budget: sktMoveBudget(this._tokenSpeed(t), c), cost: sktMoveCost(c) };
  },
  // THE WAY WALKED. A drag around a pillar or down a corridor and back was
  // counted as the straight line from where it started to where it ended —
  // 10 ft for a walk of 30. While a token is dragged on a square grid the
  // squares it passes through are kept, a step at a time:
  //   - back onto a square already on the way, the loop is dropped (wiggling
  //     the token costs nothing);
  //   - a square that is one step from the one before last replaces the last
  //     (a diagonal drag clips the corner of the square beside it, which is
  //     not a two-square detour).
  // Costed step by step, 5-10-5 diagonals and difficult terrain included.
  // Squares counted from where the drag started (path.ox, oy), not from the
  // grid lines: a token sitting between squares on an unsnapped map moved
  // 1.4 squares is one square, as the straight-line measure says — rounding
  // each end to the grid made it two.
  // On a hex map (path.hex) a step is a hex: cells are cube coordinates of
  // the hex the token's middle is in, the same hexes the straight measure
  // (sktHexSteps) counts.
  _pathCell(path, x, y){
    if (path.hex){
      const cs = this._csScreen() || 50, o = this._gridOffPx(), c = sktHexAt(x, y, cs, o.x, o.y);
      const X = c.q, Z = c.r - (c.q - (c.q & 1)) / 2;
      return [X, -X - Z, Z];
    }
    const cs = this._csScreen() || 50;
    return [Math.round((x - path.ox) / cs), Math.round((y - path.oy) / cs)];
  },
  // SNAPPING, one rule for every drop, drag and placement. It was square
  // arithmetic from the stage's corner everywhere: on a hex map a token
  // snapped to squares that aren't drawn (between hexes, a step charged as
  // two), and on a map whose grid was lined up with its art (an offset) it
  // snapped a sixth and a third of a square off the drawn ones, across the
  // lines. Now: the middle of the hex, or of the drawn square(s) — a Large
  // token's middle on a grid corner, as before, the offset's corner.
  _snapPt(x, y, size){
    const cs = this._csScreen() || 50, o = this._gridOffPx(), n = size || 1;
    if (this._gridType === 'hex' && typeof sktHexAt === 'function'){
      const c = sktHexAt(x, y, cs, o.x, o.y), p = this._hexAtQR(c.q, c.r);
      return { x: p[0], y: p[1] };
    }
    return { x: o.x + Math.round((x - o.x) / cs - n / 2) * cs + n * cs / 2, y: o.y + Math.round((y - o.y) / cs - n / 2) * cs + n * cs / 2 };
  },
  _hexCentre(cu){
    const cs = this._csScreen() || 50, o = this._gridOffPx(), s = cs / 2, h = s * Math.sqrt(3), q = cu[0], r = cu[2] + (q - (q & 1)) / 2;
    return [q * s * 1.5 + o.x, ((q & 1) ? h / 2 : 0) + r * h + h / 2 + o.y];
  },
  _pathTo(path, t, x, y){
    if (!path) return;
    const to = this._pathCell(path, x, y), cells = path.cells;
    const same = (a, b) => a.every((v, i) => v === b[i]);
    const apart = (a, b) => Math.max(...a.map((v, i) => Math.abs(v - b[i])));   // squares: Chebyshev; hexes: cube distance
    const step = cur => {
      if (!path.hex) return [cur[0] + Math.sign(to[0] - cur[0]), cur[1] + Math.sign(to[1] - cur[1])];
      // One hex along the line toward it (cube lerp, rounded back to a hex).
      const n = apart(cur, to), f = cur.map((v, i) => v + (to[i] - v) / n);
      const r = f.map(Math.round), d = f.map((v, i) => Math.abs(r[i] - v));
      if (d[0] > d[1] && d[0] > d[2]) r[0] = -r[1] - r[2]; else if (d[1] > d[2]) r[1] = -r[0] - r[2]; else r[2] = -r[0] - r[1];
      return r;
    };
    // A player's path doesn't go through a wall (or a closed door): a square
    // that would is refused — a diagonal tries its two sides first — and the
    // path waits at the wall till the finger goes somewhere it can follow.
    // So the ruler shows the way the creature can actually walk.
    const pl = sktRuleOn('walls') && (document.body.classList.contains('player-mode') || sktRuleOn('wallsDM'));
    if (pl && !path.walls) path.walls = sktSightSrc({ drawings: this._drawings, cs: this._csScreen() || 50, ftPerCell: this._ftPerCell, gridType: this._gridType, light: 'bright' });
    const W = pl && path.walls.walls.length ? path.walls : null, cs0 = this._csScreen() || 50;
    const ctr = c => path.hex ? this._hexCentre(c) : [path.ox + c[0] * cs0, path.oy + c[1] * cs0];
    const blocked = (a, b) => { if (!W) return false; const p = ctr(a), q = ctr(b); return this._stepBlocked(W, p[0], p[1], q[0], q[1]); };
    let guard = 0;
    for (let cur = cells[cells.length - 1]; !same(cur, to) && guard++ < 2000; cur = cells[cells.length - 1]){
      let nx = step(cur);
      if (blocked(cur, nx)){
        const alt = path.hex ? [] : [[nx[0], cur[1]], [cur[0], nx[1]]].filter(c => !same(c, cur) && !blocked(cur, c));
        if (!alt.length) break;
        // (nearer as the crow flies: a step along the wall may not shorten the count of squares)
        const d2 = c => c.reduce((s, v, i) => s + (v - to[i]) * (v - to[i]), 0);
        alt.sort((p, q) => d2(p) - d2(q));
        nx = alt[0];
        if (d2(nx) >= d2(cur)) break;   // no nearer that way: wait here
      }
      const back = cells.findIndex(c => same(c, nx));
      if (back >= 0){ cells.length = back + 1; continue; }
      // (as often as it holds: set down beside someone in the way, the last
      // hop can bend back past more than one square)
      while (cells.length >= 2 && apart(cells[cells.length - 2], nx) <= 1) cells.pop();
      cells.push(nx);
    }
  },
  // What the walk cost: {ft, dg, rough, pts} — pts in stage px for the line.
  _pathCost(t, path, prevDiag){
    const cs = this._csScreen() || 50, per = this._ftPerCell || 5;
    const ctr = c => path.hex ? this._hexCentre(c) : [path.ox + c[0] * cs, path.oy + c[1] * cs];   // the token's middle at that step
    let ft = 0, dg = 0, rough = 0, eu = 0, p = Math.max(0, Math.round(+prevDiag || 0));
    const cells = path.cells;
    for (let i = 1; i < cells.length; i++){
      const a = cells[i - 1], b = cells[i], diag = !path.hex && a[0] !== b[0] && a[1] !== b[1];
      if (diag){ ft += this._diagRule === 'alt' && p % 2 === 1 ? 2 * per : per; p++; dg++; eu += Math.SQRT2; }
      else { ft += per; eu += 1; }
      const [cx, cy] = ctr(b);
      rough += this._terrainExtra(t, cx, cy, cx, cy, true);
    }
    if (this._diagRule === 'euclid' && !path.hex) ft = Math.round(eu) * per;
    return { ft, dg, rough, pts: cells.map(ctr) };
  },
  // The ruler on a token being dragged: this drag, and on its turn the whole
  // turn's movement against what it has.
  // The way a dragged token walks, square by square, kept up with every
  // pointer event — the ruler that shows it is drawn once a frame, but the
  // way can't wait for it: a finger round a wall's end inside one frame (a
  // slow phone's frame is long) went straight at the wall and stopped there.
  _pathFollow(t, x0, y0, x1, y1){
    const d = this._drag; if (!d) return;
    if (!d.path){ const hex = this._gridType === 'hex'; d.path = { ox: x0, oy: y0, hex, cells: [] }; d.path.cells.push(this._pathCell(d.path, x0, y0)); }
    this._pathTo(d.path, t, x1, y1);
  },
  _measureMove(t, x0, y0, x1, y1){
    const mi = this._moveInfo(t);
    const prev = mi && typeof sktTurnDiag === 'function' ? sktTurnDiag(t) : 0;
    // Dragged: along the way walked, square by square or hex by hex.
    const d = this._drag;
    if (d){
      this._pathFollow(t, x0, y0, x1, y1);
      const pc = this._pathCost(t, d.path, prev);
      return this._measureShow(x0, y0, x1, y1, mi ? mi.budget : this._tokenSpeed(t), mi ? mi.moved : 0, mi && mi.cost, prev, pc.rough, pc);
    }
    return this._measureShow(x0, y0, x1, y1, mi ? mi.budget : this._tokenSpeed(t), mi ? mi.moved : 0, mi && mi.cost, prev, this._terrainExtra(t, x0, y0, x1, y1));
  },
  // A drop: the feet walked go on the turn's count.
  // A grappler brings what it holds along.
  _noteTurnMove(t, from, path){
    if (!from || (t.x === from.x && t.y === from.y)) return;
    if (typeof sktMoveBackMark === 'function') sktMoveBackMark(this._tokens, t, from.x, from.y);
    const held = typeof sktDragHeld === 'function' ? sktDragHeld(this._tokens, t, t.x - from.x, t.y - from.y) : [];
    // A held creature moved out of its grappler's reach is free.
    if (!document.body.classList.contains('player-mode') && panelDefs.combat?._releaseGrapples?.()){ panelDefs.combat._render?.(); panelDefs.turnview?._render?.(); }
    if (typeof sktNoteMove !== 'function') return;
    const prev = typeof sktTurnDiag === 'function' ? sktTurnDiag(t) : 0;
    // The way it was dragged, to where it landed (snapped or set beside).
    if (path && path.cells){
      this._pathTo(path, t, t.x, t.y);
      const pc = this._pathCost(t, path, prev);
      if (pc.ft > 0 && sktNoteMove(this._tokens, t, pc.ft, pc.dg, pc.rough, this._thornsWith(t, pc.pts, held))) panelDefs.turnview?._syncMoved?.();
      return;
    }
    if (sktNoteMove(this._tokens, t, this._feetBetweenPts(from.x, from.y, t.x, t.y, prev), this._diagBetweenPts(from.x, from.y, t.x, t.y), this._terrainExtra(t, from.x, from.y, t.x, t.y), this._thornsWith(t, this._walkPts(from.x, from.y, t.x, t.y), held))) panelDefs.turnview?._syncMoved?.();
  },
  // The measuring line: dashed, from (x0,y0) to (x1,y1) in stage pixels, the
  // distance on a pill at the far end. Sized in screen pixels, so it reads
  // the same at any zoom. `speed` adds "of N ft" and turns red past it.
  _measureShow(x0, y0, x1, y1, speed, moved, extra, prevDiag, rough, walked){
    const stage = this._body && this._body.querySelector('#map-stage'); if (!stage) return;
    let m = stage.querySelector('.bm-measure:not(.remote)');   // (not someone else's)
    if (!m){ m = document.createElement('div'); m.className = 'bm-measure'; m.innerHTML = '<svg><line class="bm-measure-line"/><polyline class="bm-measure-line bm-measure-path" fill="none"/><circle class="bm-measure-a"/><circle class="bm-measure-b"/></svg><span class="bm-measure-l"></span>'; stage.appendChild(m); }
    clearTimeout(this._measureT); m.classList.remove('fading');
    const k = 1 / (this._screenScale() || 1);
    const W = this._cols * this._csScreen(), H = this._rows * this._csScreen();
    const svg = m.querySelector('svg'); svg.setAttribute('width', W); svg.setAttribute('height', H); svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    const ln = m.querySelector('line');
    ln.setAttribute('x1', x0); ln.setAttribute('y1', y0); ln.setAttribute('x2', x1); ln.setAttribute('y2', y1);
    ln.setAttribute('stroke-width', 2.5 * k); ln.setAttribute('stroke-dasharray', (8 * k) + ' ' + (5 * k));
    [['.bm-measure-a', x0, y0], ['.bm-measure-b', x1, y1]].forEach(([sel, x, y]) => { const c = m.querySelector(sel); c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', 4 * k); });
    // A walked way (a token dragged around something): through its squares.
    const pl = m.querySelector('.bm-measure-path');
    const bent = !!(walked && walked.pts && walked.pts.length > 2);
    if (pl){ pl.setAttribute('points', bent ? walked.pts.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ') : ''); pl.setAttribute('stroke-width', 2.5 * k); pl.setAttribute('stroke-dasharray', (8 * k) + ' ' + (5 * k)); pl.style.display = bent ? '' : 'none'; }
    ln.style.display = bent ? 'none' : '';
    const ft = walked ? walked.ft : this._feetBetweenPts(x0, y0, x1, y1, prevDiag);
    // `moved`: already walked this turn, so the limit is on the sum.
    const before = moved > 0 ? moved : 0;
    // `extra`: crawling, or dragging a creature — each foot costs more.
    // `rough`: the extra feet difficult terrain costs on the way.
    const dt = +rough > 0 ? +rough : 0;
    const mult = (extra && extra.mult) || 1, cost = ft * mult + dt;
    const over = speed != null && cost + before > speed;
    const l = m.querySelector('.bm-measure-l');
    const unit = (this._ftPerCell || 5) >= 5280 ? ' mi' : ' ft';
    const show = n => unit === ' mi' ? +(n / 5280).toFixed(1) : n;
    const crawlNote = (extra && extra.why ? ' ' + extra.why : '') + (dt ? (extra && extra.why ? ',' : '') + ' through difficult terrain' : '')
      + ((extra && extra.why && mult > 1) || dt ? ' (costs ' + show(cost) + ')' : '');
    l.textContent = before || crawlNote ? show(ft) + unit + crawlNote + ' · ' + show(cost + before) + (speed != null ? ' / ' + show(speed) : '') + unit + ' this turn'
      : show(ft) + (speed != null ? ' / ' + show(speed) : '') + unit;
    if (walked && walked.legs && walked.legs.length > 1) l.textContent += ' (' + walked.legs.map(show).join(' + ') + ')';
    l.classList.toggle('over', !!over);
    l.style.left = x1 + 'px'; l.style.top = y1 + 'px'; l.style.fontSize = (13 * k).toFixed(2) + 'px';
    l.style.transformOrigin = this._rotDeg() ? '0 0' : ''; l.style.transform = (this._rotDeg() ? 'rotate(' + (-this._rotDeg()) + 'deg) ' : '') + 'translate(' + (14 * k) + 'px, ' + (-30 * k) + 'px)';   // (upright on a turned map)
    m.classList.toggle('over', !!over);
    this._measureFt = ft;
    if (this._tool === 'ruler'){ this._rulerLast = [x0, y0, x1, y1]; this._rulerSend(bent ? walked.pts : [[x0, y0], [x1, y1]], l.textContent); }
    // A player dragging their creature: the way and the feet go to the DM's
    // screen too, as a ruler does (the token itself already streams). Not the
    // DM's drags: a monster's way may run under the fog.
    else if (this._drag && document.body.classList.contains('player-mode')) this._rulerSend(bent ? walked.pts : [[x0, y0], [x1, y1]], l.textContent);
    return ft;
  },
  _measureLinger(){ clearTimeout(this._measureT); const m = this._body?.querySelector('#map-stage .bm-measure:not(.remote)'); if (m) m.classList.add('fading'); this._measureT = setTimeout(() => { if (this._tool !== 'ruler') this._measureHide(); }, 1500); },
  _measureHide(){ this._body?.querySelector('#map-stage .bm-measure:not(.remote)')?.remove(); this._measureFt = null; this._rulerSend(null); if (this._tool !== 'ruler'){ this._rulerLast = null; this._rulerLegs = null; } },
  // ─── Rulers everyone sees ─────────────────────────────────────────────────
  // A measurement used to stay on the screen that made it: a player working
  // out whether the goblin is in reach did it where neither the DM nor the
  // TV could see. The ruler tool's line now goes out on its own live channel,
  // as a ping does (ruler_<device>; tabs on this machine by the broadcast
  // channel), in the measurer's colour with their name on the label.
  // A player's always does. The DM's only with "Show players" ticked: a DM
  // measures from creatures the players haven't found.
  _rulerShareOn(){
    if (document.body.classList.contains('player-mode')) return true;
    try { return localStorage.getItem('skt-bm-ruler-share-v1') === '1'; } catch(e){ return false; }
  },
  _rulerSend(pts, label){
    if (pts && !this._rulerShareOn()) pts = null;
    if (!pts && !this._rulerSent && !this._rulerSendT) return;
    this._rulerNext = pts ? { p: [].concat(...pts.slice(0, 64).map(q => [Math.round(q[0]), Math.round(q[1])])), t: String(label || '').slice(0, 120) } : null;
    const go = () => {
      clearTimeout(this._rulerSendT); this._rulerSendT = null;
      const v = this._rulerNext, w = this._pingWho(), dev = this._pingDev();
      const msg = v ? { p: v.p, t: v.t, c: w.c, by: w.by.slice(0, 40) } : null;
      try { if (this._bc) this._bc.postMessage({ kind: 'ruler', dev, v: msg }); } catch(e){}
      const L = window.realtimeLive;
      try { if (L){ if (msg) L.push('ruler_' + dev, msg); else L.clear('ruler_' + dev); } } catch(e){}
      this._rulerSent = !!msg;
    };
    if (!pts){ go(); return; }
    if (!this._rulerSendT) this._rulerSendT = setTimeout(go, 100);   // ten a second, the last one always sent
  },
  // Someone else's ruler (key: their device), or null for gone.
  _showRemoteRuler(key, v){
    const R = this._remoteRulers || (this._remoteRulers = {});
    if (v && Array.isArray(v.p) && v.p.length >= 4 && v.p.every(n => isFinite(+n))) R[key] = { p: v.p.map(Number), t: String(v.t || ''), c: v.c, by: String(v.by || ''), at: Date.now() };
    else delete R[key];
    this._drawRemoteRulers();
  },
  // Drawn like this screen's own, in their colour, their name first; one
  // left untouched for a minute goes (a phone that slept with it out).
  _drawRemoteRulers(){
    const stage = this._body && this._body.querySelector('#map-stage'); if (!stage) return;
    const R = this._remoteRulers || {}, now = Date.now();
    Object.keys(R).forEach(k => { if (now - R[k].at > 60000) delete R[k]; });
    stage.querySelectorAll('.bm-measure.remote').forEach(e => { if (!R[e.dataset.dev]) e.remove(); });
    const k = 1 / (this._screenScale() || 1), W = this._cols * this._csScreen(), H = this._rows * this._csScreen();
    Object.keys(R).forEach(key => {
      const v = R[key];
      let m = [...stage.querySelectorAll('.bm-measure.remote')].find(e => e.dataset.dev === key);
      if (!m){ m = document.createElement('div'); m.className = 'bm-measure remote'; m.dataset.dev = key; m.innerHTML = '<svg><polyline class="bm-measure-line" fill="none"/><circle class="bm-measure-a"/><circle class="bm-measure-b"/></svg><span class="bm-measure-l"></span>'; stage.appendChild(m); }
      m.style.setProperty('--rc', /^#[0-9a-f]{3,8}$/i.test(v.c || '') ? v.c : '#ffd36b');
      const svg = m.querySelector('svg'); svg.setAttribute('width', W); svg.setAttribute('height', H); svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      const P = v.p, n = P.length >> 1, pl = m.querySelector('polyline');
      const pts = []; for (let i = 0; i < n; i++) pts.push(P[2 * i] + ',' + P[2 * i + 1]);
      pl.setAttribute('points', pts.join(' ')); pl.setAttribute('stroke-width', 2.5 * k); pl.setAttribute('stroke-dasharray', (8 * k) + ' ' + (5 * k));
      [['.bm-measure-a', P[0], P[1]], ['.bm-measure-b', P[2 * n - 2], P[2 * n - 1]]].forEach(([sel, x, y]) => { const c = m.querySelector(sel); c.setAttribute('cx', x); c.setAttribute('cy', y); c.setAttribute('r', 4 * k); });
      const l = m.querySelector('.bm-measure-l');
      l.textContent = (v.by ? v.by + ': ' : '') + v.t;
      l.style.left = P[2 * n - 2] + 'px'; l.style.top = P[2 * n - 1] + 'px'; l.style.fontSize = (13 * k).toFixed(2) + 'px';
      l.style.transformOrigin = this._rotDeg() ? '0 0' : ''; l.style.transform = (this._rotDeg() ? 'rotate(' + (-this._rotDeg()) + 'deg) ' : '') + 'translate(' + (14 * k) + 'px, ' + (-30 * k) + 'px)';   // (upright on a turned map)
    });
    clearTimeout(this._remoteRulerT);
    if (Object.keys(R).length) this._remoteRulerT = setTimeout(() => this._drawRemoteRulers(), 61000);
  },
  // Measure from (ax, ay) to wherever the pointer goes, until it's let go.
  // Shared by a press on the map and a press on a token (with the ruler out,
  // pressing a token measures from it instead of moving it).
  // `from`: the token it started on. Brought onto another creature, the
  // ruler snaps to it and reads what reach and range are measured by — from
  // the edge of one's space to the edge of the other's, height included (the
  // Turn View's measure, the one its attacks use). Middle to middle put a
  // Large ogre beside the fighter at 10 ft and ignored the eagle overhead.
  //
  // Waypoints: the measurement stays after it's let go, and pressing again
  // on its end carries on from there — another leg, as many as wanted (the
  // way round a pillar, a route through two doors) — with the whole length
  // and each leg's on the label. Pressed anywhere else, it starts afresh.
  // Mouse or finger alike: no key to hold. (px, py: where it was pressed.)
  _rulerDrag(ax, ay, touch, from, px, py){
    const ref = this._body && (this._body.querySelector('#draw-canvas') || this._body.querySelector('#map-stage')); if (!ref) return;
    const cs = this._csScreen() || 50, legs = this._rulerLegs;
    const last = legs && legs.length ? legs[legs.length - 1] : null;
    const goOn = !from && last && px != null && Math.hypot(px - last[0], py - last[1]) <= cs * 0.6;
    const pts = goOn ? legs.slice() : [[ax, ay]];
    if (goOn){ ax = last[0]; ay = last[1]; }
    this._rulerLegs = null;
    const showLegs = (bx, by) => {
      if (pts.length < 2){ this._measureShow(ax, ay, bx, by); return [bx, by]; }
      const all = pts.concat([[bx, by]]), each = [];
      for (let i = 1; i < all.length; i++) each.push(this._feetBetweenPts(all[i - 1][0], all[i - 1][1], all[i][0], all[i][1], 0));
      this._measureShow(pts[0][0], pts[0][1], bx, by, null, 0, null, 0, 0, { ft: each.reduce((a, b) => a + b, 0), pts: all, legs: each });
      return [bx, by];
    };
    let end = showLegs(ax, ay);
    const T = panelDefs.turnview;
    if (from && T) T._mapCache = null;
    const to = (cx, cy) => {
      const p = this._stagePoint(cx, cy, ref);
      const on = from && T && typeof T._edgeFeet === 'function' ? this._tokenAt(p.x, p.y, from) : null;
      if (on){ this._measureShow(ax, ay, on.x, on.y, null, 0, null, 0, 0, { ft: T._edgeFeet(from, on), pts: [] }); end = null; return; }
      const b = this._rulerPoint(p.x, p.y); end = showLegs(b.x, b.y);
    };
    const done = () => { if (!from && end) this._rulerLegs = pts.concat([end]); };
    if (touch){
      const onMove = ev => { if (ev.touches.length !== 1) return; ev.preventDefault(); to(ev.touches[0].clientX, ev.touches[0].clientY); };
      const onEnd = () => { done(); document.removeEventListener('touchmove', onMove); document.removeEventListener('touchend', onEnd); document.removeEventListener('touchcancel', onEnd); };
      document.addEventListener('touchmove', onMove, { passive:false }); document.addEventListener('touchend', onEnd); document.addEventListener('touchcancel', onEnd);
    } else {
      const onMove = ev => to(ev.clientX, ev.clientY);
      const onUp = () => { done(); document.removeEventListener('mousemove', onMove); document.removeEventListener('mouseup', onUp); };
      document.addEventListener('mousemove', onMove); document.addEventListener('mouseup', onUp);
    }
  },
  // The creature whose space (x, y) is in, other than `not` — one this screen
  // shows (a player's ruler doesn't find the hidden ones).
  _tokenAt(x, y, not){
    const pl = document.body.classList.contains('player-mode'), u = this._tokenUnitScreen() || this._csScreen() || 50;
    return (this._tokens || []).slice().reverse().find(t => t && t !== not && t.id !== (not && not.id) && t.x != null
      && (!pl || this._shownToPlayers(t))
      && Math.abs(x - t.x) <= Math.max(1, +t.size || 1) * u / 2 && Math.abs(y - t.y) <= Math.max(1, +t.size || 1) * u / 2) || null;
  },
  // A ruler point snapped to the middle of its square when snap is on.
  _rulerPoint(x, y){
    if (!this._snapToGrid || this._gridType === 'hex') return { x, y };
    const cs = this._csScreen() || 50;
    return { x: (Math.floor(x / cs) + 0.5) * cs, y: (Math.floor(y / cs) + 0.5) * cs };
  },

  _tokenUnit(){
    return (this._gridType === 'hex') ? this._cellSize * Math.sqrt(3) / 2 : this._cellSize;
  },
  // Same thing in STAGE pixels — what the edge clamps compare against, since
  // they work in the same space as _csScreen().
  _tokenUnitScreen(){ return this._tokenUnit() * (this._bgMapScale || 1); },

  // Where a dropped token actually lands. You can't end a move in another
  // creature's space, so a token let go on top of someone slides to the
  // nearest free square, on the side it came from when there's a choice.
  // A body (a dead token) and a Tiny creature can share a square, as in the
  // rules; the DM can stack on purpose (a mount, a swarm, a grapple) by
  // holding Alt. (x, y) is already snapped and clamped; so is the answer.
  // Forced movement (a weapon's Push): token `id` moved `ft` feet straight
  // away from point `from`, square by square as the grid counts them, onto a
  // free cell. Not the creature moving, so nothing provokes. → feet moved.
  // (`ft` under 0: pulled toward it instead, as far as its side: `from.size`)
  // (`whole`: part of a roll the Turn View's Undo takes back whole, token and all)
  pushToken(id, from, ft, whole){
    const t = (this._tokens || []).find(x => x && x.id === id);
    if (!t || !from || t.x == null) return 0;
    const cs = this._csScreen(), per = +this._ftPerCell || 5, size = t.size || 1;
    // (a hex is as wide whichever way; a square's diagonal counts as one)
    const hex = this._gridType === 'hex' && typeof sktHexSteps === 'function', dx = t.x - from.x, dy = t.y - from.y, m = hex ? Math.hypot(dx, dy) : Math.max(Math.abs(dx), Math.abs(dy));
    if (!m) return 0;
    let step = (ft / per) * (hex ? this._tokenUnitScreen() : cs); const ox = t.x, oy = t.y;
    if (ft < 0) step = -Math.min(-step, Math.max(0, m - ((from.size || 1) + size) / 2 * this._tokenUnitScreen()));
    let nx = t.x + dx / m * step, ny = t.y + dy / m * step;
    // (onto the grid as it's laid, its offset too, as a drop is: it was
    // counted from the map's corner, and on a shifted grid missed its square)
    if (this._snapToGrid){ const q = this._snapPt(nx, ny, size); nx = q.x; ny = q.y; }
    const half = size * this._tokenUnitScreen() / 2, W = this._cols * cs, H = this._rows * cs;
    const land = this._landing(t, Math.max(half, Math.min(W - half, nx)), Math.max(half, Math.min(H - half, ny)), { x: ox, y: oy }, false);
    t.x = land.x; t.y = land.y;
    // (for the Turn View's Undo: where it stood, and where it was put)
    if (whole && (t.x !== ox || t.y !== oy)) (this._pushes = (this._pushes || []).slice(-60)).push({ n: this._pushN = (this._pushN || 0) + 1, id: t.id, x: ox, y: oy, tx: t.x, ty: t.y });
    if (whole) this._saveSettling(); else this._saveMap();
    this._renderTokens();
    if (t.x !== ox || t.y !== oy) panelDefs.combat?._zonePushed?.(t, this._thornFeet(t, this._walkPts(ox, oy, t.x, t.y)));
    if (hex){ const o = this._gridOffPx(); return sktHexSteps(ox, oy, t.x, t.y, cs, o.x, o.y) * per; }
    return Math.round(Math.max(Math.abs(t.x - ox), Math.abs(t.y - oy)) / cs) * per;
  },
  _landing(t, x, y, from, stack){
    const unit = this._tokenUnitScreen(), cs = this._csScreen(), size = t.size || 1;
    const stageW = this._cols * cs, stageH = this._rows * cs, half = size * unit / 2;
    const others = (this._tokens || []).filter(o => o && o !== t && o.id !== t.id && !o.dead && (o.size || 1) >= 1 && o.x != null);
    if (stack || t.dead || size < 1 || !others.length || !sktRuleOn('spaces')) return { x, y, moved: false };
    const clash = (px, py) => others.some(o => Math.hypot(o.x - px, o.y - py) < (size + (o.size || 1)) / 2 * unit * 0.75);
    if (!clash(x, y)) return { x, y, moved: false };
    const inside = (px, py) => px >= half - 0.5 && px <= stageW - half + 0.5 && py >= half - 0.5 && py <= stageH - half + 0.5;
    // The places a ring out: the squares round it, or on a hex map the hexes
    // (square steps set it down between hexes).
    let around = ring => { const r = []; for (let dx = -ring; dx <= ring; dx++) for (let dy = -ring; dy <= ring; dy++) if (Math.max(Math.abs(dx), Math.abs(dy)) === ring) r.push([x + dx * cs, y + dy * cs]); return r; };
    if (this._gridType === 'hex' && typeof sktHexAt === 'function'){
      const o = this._gridOffPx(), c0 = sktHexAt(x, y, cs, o.x, o.y), b0 = this._hexAtQR(c0.q, c0.r), ex = x - b0[0], ey = y - b0[1];
      const cube = (q, r) => { const z = r - (q - (q & 1)) / 2; return [q, -q - z, z]; }, k0 = cube(c0.q, c0.r);
      around = ring => { const r = []; for (let q = c0.q - ring; q <= c0.q + ring; q++) for (let rr = c0.r - ring - 1; rr <= c0.r + ring + 1; rr++){
        const k = cube(q, rr); if (Math.max(Math.abs(k[0] - k0[0]), Math.abs(k[1] - k0[1]), Math.abs(k[2] - k0[2])) !== ring) continue;
        const p = this._hexAtQR(q, rr); r.push([p[0] + ex, p[1] + ey]); } return r; };
    }
    for (let ring = 1; ring <= 8; ring++){
      const spots = around(ring).filter(p => inside(p[0], p[1]) && !clash(p[0], p[1]));
      if (spots.length){
        const d = (p, q) => Math.hypot(p[0] - q.x, p[1] - q.y);
        spots.sort((a, b) => (d(a, { x, y }) - d(b, { x, y })) || (from ? d(a, from) - d(b, from) : 0));
        return { x: spots[0][0], y: spots[0][1], moved: true };
      }
    }
    return { x, y, moved: false };
  },
  // Said once a session, the first time a drop is moved aside.
  _landingNote(){
    if (this._landingTold) return;
    this._landingTold = true;
    const dm = !document.body.classList.contains('player-mode');
    if (typeof showToast === 'function') showToast('Someone is already there, so it was set down beside them' + (dm ? '. Hold Alt to stack tokens.' : '.'));
  },

  // Font sizes with a minimum are minimums in SCREEN pixels by intent, but the
  // CSS transform silently reinterprets them as stage pixels. Divide the floor
  // by the view scale so "at least 11px" keeps meaning 11px on the display.
  // Names are drawn at a readable 11 screen px however far out the map is
  // zoomed, so zoomed out a label is several cells wide and neighbouring
  // names ran into each other ("Na Creambak"). Each label is capped at the
  // gap to the nearest token beside it on the same line, ending in "…", and
  // hovering the token shows the whole name (no room at all: hidden until
  // hovered). A token with nobody beside it
  // keeps its full name. Measured against the labels actually drawn, so a
  // token hidden from this viewer never shortens a visible one.
  _fitTokenNames(){
    const b = this._body; if (!b) return;
    const vs = this._viewScale || 1;
    const els = [...b.querySelectorAll('.map-token-name')];
    const byId = new Map((this._tokens || []).map(t => [String(t.id), t]));
    // (where each token shows on screen: on a turned map "beside" and
    // "below" are the screen's, not the map's)
    const drawn = els.map(el => ({ el, t: byId.get(el.dataset.tid) })).filter(d => d.t)
      .map(d => Object.assign(d, { s: this._screenVec(d.t.x || 0, d.t.y || 0) }));
    // Every size read first, then every change written: reading a height
    // after writing the last name's place made the browser lay the map out
    // again for each token — 21 ms a wheel step with ten tokens, more with
    // more (measured), and the zoom stuttered.
    const tokEls = new Map([...b.querySelectorAll('.map-token')].map(e => [String(e.dataset.tid), e]));
    const hs = drawn.map(d => d.el.offsetHeight || 16 / vs);
    const dims = drawn.map(d => { const te = tokEls.get(String(d.t.id)); return (te && te.offsetHeight) || 40; });
    const turns = drawn.map(d => this._isTurn(d.t));
    const wds = drawn.map((d, i) => turns[i] ? d.el.scrollWidth : 0);   // (the whole name, however it was cut)
    drawn.forEach(({ el, t, s }, di) => {
      const h = hs[di];
      let near = Infinity;
      for (const d of drawn){
        const o = d.s;
        if (d.t === t) continue;
        if (Math.abs(o.y - s.y) >= h) continue;   // the two label lines don't meet
        near = Math.min(near, Math.abs(o.x - s.x));
      }
      // Too little room for even a few letters: a stub reading '…' says
      // nothing, so hide the name until the token is hovered — what most
      // map tools do when zoomed out.
      const room = isFinite(near) ? near - 6 / vs : Infinity;
      el.style.maxWidth = isFinite(room) ? room.toFixed(1) + 'px' : '';
      // A token standing right below this one: the name goes above instead,
      // or it lay across the other token (Creambak's name over the
      // Doppelganger beneath him). Below and above both taken: shown on
      // hover, like a name with no room beside it.
      const dim = dims[di], turn = turns[di];
      // (whose turn it is: its whole name is shown, so anything under the
      // name's width counts — Zoey a step down and aside hid Creambak's)
      const reach = turn ? Math.max(dim * 0.9, wds[di] / 2 + dim / 2) : dim * 0.9;
      const blocked = dir => drawn.some(d => d.t !== t && Math.abs(d.s.x - s.x) < reach
        && dir * (d.s.y - s.y) > 0 && dir * (d.s.y - s.y) < dim * 1.6);
      const below = blocked(1), above = below && blocked(-1);
      let up = below && !above;
      // Whose turn it is, with someone above and below: it's shown anyway, so
      // on the side where it covers less of them (Creambak's name lay across
      // Zoey's face below him, when above it only grazed Zindle's corner).
      if (turn && below && above){
        const w = wds[di], cover = dir => {
          const y0 = dir > 0 ? s.y + dim / 2 + 4 : s.y - dim / 2 - 4 - h, y1 = y0 + h, x0 = s.x - w / 2, x1 = s.x + w / 2;
          let a = 0;
          drawn.forEach((d, i) => { if (d.t === t) return; const r = dims[i] * 0.4;   // (the round token, near enough)
            const ox = Math.min(x1, d.s.x + r) - Math.max(x0, d.s.x - r), oy = Math.min(y1, d.s.y + r) - Math.max(y0, d.s.y - r);
            if (ox > 0 && oy > 0) a += ox * oy; });
          return a;
        };
        up = cover(-1) < cover(1);
      }
      const dy = up ? -(dim / 2 + 4 + h) : dim / 2 + 4;
      const off = this._stageDelta(0, dy);
      el.style.left = ((t.x || 0) + off.x).toFixed(1) + 'px';
      el.style.top = ((t.y || 0) + off.y).toFixed(1) + 'px';
      el.dataset.dx = off.x.toFixed(1); el.dataset.dy = off.y.toFixed(1);
      el.classList.toggle('above', up);
      // Whose turn it is: named in full whatever's beside it — the creature
      // the whole table is looking for. In a fight's huddle every name was
      // hidden till hovered, and the TV has nothing to hover with (Creambak's
      // turn, and no name on him). Above its neighbours', on a dark pill.
      el.classList.toggle('turn-name', turn);
      if (turn) el.style.maxWidth = '';
      el.classList.toggle('tight', !turn && (room < 40 / vs || (below && above)));
    });
    this._namesTurn = typeof state !== 'undefined' && +state.combatRound > 0 ? state.activeCombatantId : null;
  },

  // ─── Areas of effect ────────────────────────────────────────────────────────
  // Sphere / cone / line / cube templates. Stored IN the drawings list, as
  // {k:'tpl', id, shape, x, y, ang, ft, c}: that node already syncs to every
  // screen, players may write it (they cast Fireball too), and the list merge
  // keeps two people's additions — a node of their own would need a database
  // rules change. Every stroke reader skips entries without points, so the
  // pencil, eraser and Turn View thumbnail never see them.
  //
  // Geometry follows the PHB: a cone is as wide as it is long at its far end
  // (half-angle atan ½), a line is 5 ft wide, a cube's point of origin is the
  // middle of one face. Sizes are FEET, converted with the map's own
  // ft-per-cell and cell spacing, so a 20 ft sphere is 4 squares on any map.
  _tplShape: 'circle', _tplSize: 20, _tplWidth: 5, _tplHeight: 40, _tplColor: '#ff7a3d', _tplLamp: 'torch',
  // The Area tool measures what a spell or ability covers; the DM's Build
  // tool lays the map's own fittings — walls, doors, lights, rough ground.
  // Both run on the same machinery (tool 'area'); which one is up is which
  // kind of shape is chosen, and each remembers its last choice.
  _aoeShape: 'circle', _bldShape: 'wall',
  _isBuildShape(s){ return /^(terrain|wall|door|lamp|note)$/.test(s || ''); },
  _areaBuild(){ return this._tool === 'area' && this._isBuildShape(this._tplShape); },
  // A CYLINDER (Moonbeam, Flame Strike, Ice Storm) is a circle on the map, as
  // a sphere is, but a column in the air: {shape:'cyl', ft: radius, h: height}
  // from its base up. With heights on the map the difference is who is in it —
  // the wyvern 30 ft up in a 40 ft column of moonlight is; a sphere of 5 ft
  // radius would have missed it.
  _isRound(shape){ return shape === 'circle' || shape === 'cyl' || shape === 'darkness'; },
  // An EMANATION (2024: Spirit Guardians, a paladin's aura) is tied to a
  // creature: {shape:'aura', tok, ft}. It reaches ft feet out from the edge of
  // that creature's space in every direction and moves when the creature does,
  // so its outline is that space grown by ft — a square with rounded corners.
  // The creature itself isn't in it unless whoever laid it says so (t.self).
  _auraTok(t){
    if (!t || t.shape !== 'aura') return null;
    const k = (this._tokens || []).find(k => k.id === t.tok);
    if (!k) return null;
    const live = this._liveTok && this._liveTok.id === k.id ? this._liveTok : null;
    return { tok: k, x: live ? live.x : k.x, y: live ? live.y : k.y, h: Math.max(1, Math.round(+k.size || 1)) * (this._tokenUnitScreen() || this._csScreen() || 50) / 2 };
  },
  _ppf(){ return (this._tokenUnitScreen() || this._csScreen() || 50) / (this._ftPerCell || 5); },
  // A player's screen leaves out what the DM keeps to themselves (t.dm).
  // …and an emanation whose creature the players can't see (hidden by the
  // DM, or a monster under the fog): the glow would give away where it is.
  _isFixture(s){ return !!s && (s.shape === 'terrain' || s.shape === 'wall' || s.shape === 'lamp' || s.shape === 'note'); },
  _mapNotes(){ return (this._drawings || []).filter(s => s && s.k === 'tpl' && s.shape === 'note'); },
  _walls(){ return (this._drawings || []).filter(s => s && s.k === 'tpl' && s.shape === 'wall' && Array.isArray(s.pts)); },
  _lamps(){ return (this._drawings || []).filter(s => s && s.k === 'tpl' && s.shape === 'lamp'); },
  _areas(){ const pl = document.body.classList.contains('player-mode'); return (this._drawings || []).filter(s => s && s.k === 'tpl' && !this._isFixture(s) && !(pl && s.dm)
    && !(pl && s.shape === 'aura' && !this._shownToPlayers((this._tokens || []).find(k => k.id === s.tok)))); },
  // Whether a player's screen draws this token (the rule _renderTokens keeps).
  _shownToPlayers(t){ return !!t && !t.hidden && (t.isPC || !this._tokenFogged(t)) && this._playerSees(t); },
  // DIFFICULT TERRAIN: rectangles on the grid ({shape:'terrain', x, y, x2, y2},
  // stage px, on grid lines), laid by the DM with the Area tool. Kept with the
  // areas so they sync, undo and save with the map, but not one of them: no
  // saves to roll, and "Clear areas" leaves the rubble where it is. Every
  // square entered whose middle is in one costs 1 extra foot a foot — on the
  // limit line while dragging and on the turn's movement. Not for a creature
  // in the air (its height above 0).
  _terrain(){ return (this._drawings || []).filter(s => s && s.k === 'tpl' && s.shape === 'terrain'); },
  _inTerrain(x, y, R){ return this._terrain().some(r => this._terrainHas(r, x, y)) || (!!R && R.list.some(a => this._inArea(a, x, y, 0) && this._areaReaches(a, x, y, R.S))); },
  // The spells' areas that are rough ground for this token (Web, Entangle;
  // Spirit Guardians for the other side only), and the walls they stop at.
  _roughAreas(tok){
    const side = id => { const c = (state.combatants || []).find(x => x && x.id === id); return c ? sktSideOf(c) : (state.party || []).some(p => p && p.id === id && !p.foe) ? 'party' : 'foe'; };
    const list = this._areas().filter(a => a.rough && (a.rough !== 'foes' || !a.cast || side(a.cast) !== (tok.cid != null ? side(tok.cid) : tok.isPC ? 'party' : 'foe')));
    return list.length ? { list, S: this._areaWalls() } : null;
  },
  _areaReaches(a, x, y, S){
    if (!S || this._roundsCorners(a)) return true;
    const o = a.shape === 'aura' ? this._auraTok(a) : null;
    return !sktWallBetween(S, o ? o.x : +a.x, o ? o.y : +a.y, x, y);
  },
  // One stretch of terrain: on squares a block of them; on a hex map the
  // hexes themselves (r.hexes, [q, r] each) — a block of squares laid over
  // hexes cut them in half and matched neither the grid nor the way a token
  // moves across it.
  _terrainHas(r, x, y){
    if (Array.isArray(r.hexes)){
      const cs = this._csScreen() || 50, o = this._gridOffPx(), h = sktHexAt(x, y, cs, o.x, o.y);
      return r.hexes.some(c => c[0] === h.q && c[1] === h.r);
    }
    return x >= Math.min(r.x, r.x2) && x <= Math.max(r.x, r.x2) && y >= Math.min(r.y, r.y2) && y <= Math.max(r.y, r.y2);
  },
  // The middle of hex (q, r), and its outline.
  _hexAtQR(q, r){
    const cs = this._csScreen() || 50, o = this._gridOffPx(), s = cs / 2, h = s * Math.sqrt(3);
    return [q * s * 1.5 + o.x, ((q & 1) ? h / 2 : 0) + r * h + h / 2 + o.y];
  },
  _hexPoints(q, r){
    const [cx, cy] = this._hexAtQR(q, r), s = (this._csScreen() || 50) / 2;
    return [0, 1, 2, 3, 4, 5].map(i => (cx + s * Math.cos(i * Math.PI / 3)).toFixed(1) + ',' + (cy + s * Math.sin(i * Math.PI / 3)).toFixed(1)).join(' ');
  },
  // A drag on a hex map: the hexes whose middles are inside it, and the one
  // pressed on at least.
  _terrainHexes(x0, y0, x1, y1){
    const cs = this._csScreen() || 50, o = this._gridOffPx();
    const a = sktHexAt(x0, y0, cs, o.x, o.y), out = [[a.q, a.r]];
    const lx = Math.min(x0, x1), hx = Math.max(x0, x1), ly = Math.min(y0, y1), hy = Math.max(y0, y1);
    const q0 = sktHexAt(lx, ly, cs, o.x, o.y), q1 = sktHexAt(hx, hy, cs, o.x, o.y);
    for (let q = Math.min(q0.q, q1.q) - 1; q <= Math.max(q0.q, q1.q) + 1; q++)
      for (let r = Math.min(q0.r, q1.r) - 1; r <= Math.max(q0.r, q1.r) + 1; r++){
        const [cx, cy] = this._hexAtQR(q, r);
        if (cx >= lx && cx <= hx && cy >= ly && cy <= hy && !out.some(c => c[0] === q && c[1] === r)) out.push([q, r]);
      }
    return out;
  },
  // The extra feet a move from (x0,y0) to (x1,y1) costs `tok` in difficult
  // terrain: a square at a time along the way, its whole space at each.
  // A straight way from here to there, a point for each step on it.
  _walkPts(x0, y0, x1, y1){
    const cs = this._csScreen() || 50, n = Math.max(1, this._gridType === 'hex' ? sktHexSteps(x0, y0, x1, y1, cs, this._gridOffPx().x, this._gridOffPx().y) : Math.round(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / cs));
    return Array.from({ length: n + 1 }, (_, i) => [x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n]);
  },
  // The feet of a walk spent in areas that hurt by the foot (Spike Growth):
  // { area's id: feet }, or null. In the air, none.
  _thornFeet(tok, pts){
    const list = tok && !(+tok.elev > 0) ? this._areas().filter(a => a.zone && a.zone.walk) : []; if (!list.length) return null;
    const S = this._areaWalls(), per = this._ftPerCell || 5, s = Math.max(1, Math.round(+tok.size || 1)), u = this._tokenUnitScreen() || this._csScreen() || 50, out = {};
    list.forEach(a => pts.slice(1).forEach(([x, y]) => {
      for (let i = 0; i < s * s; i++){ const px = x + (i % s - (s - 1) / 2) * u, py = y + (Math.floor(i / s) - (s - 1) / 2) * u; if (this._inArea(a, px, py, 0) && this._areaReaches(a, px, py, S)){ out[a.id] = (out[a.id] || 0) + per; break; } }
    }));
    return Object.keys(out).length ? out : null;
  },
  // …its own, and under "area~creature" those of whoever it drags along,
  // beside it all the way.
  _thornsWith(tok, pts, held){
    const out = this._thornFeet(tok, pts) || {}, z = pts[pts.length - 1];
    (held || []).forEach(o => {
      const c = (state.combatants || []).find(x => x && sktTokenForCombatant(this._tokens, x) === o), f = c && this._thornFeet(o, pts.map(p => [p[0] + o.x - z[0], p[1] + o.y - z[1]]));
      Object.keys(f || {}).forEach(k => { out[k + '~' + c.id] = f[k]; });
    });
    return Object.keys(out).length ? out : null;
  },
  _terrainExtra(tok, x0, y0, x1, y1, one){
    if (!tok || +tok.elev > 0 || !sktRuleOn('terrain')) return 0;
    const R = this._roughAreas(tok); if (!R && !this._terrain().length) return 0;
    // (Freedom of Movement: "unaffected by Difficult Terrain")
    if (sktInState((state.combatants || []).find(x => x && x.id === tok.cid), 'Unhindered')) return 0;
    if (one){ const s = Math.max(1, Math.round(+tok.size || 1)), u = this._tokenUnitScreen() || this._csScreen() || 50;
      for (let a = 0; a < s; a++) for (let b = 0; b < s; b++) if (this._inTerrain(x1 + (a - (s - 1) / 2) * u, y1 + (b - (s - 1) / 2) * u, R)) return this._ftPerCell || 5;
      return 0; }
    const cs = this._csScreen() || 50, per = this._ftPerCell || 5;
    const n = this._gridType === 'hex' ? sktHexSteps(x0, y0, x1, y1, cs, this._gridOffPx().x, this._gridOffPx().y)
      : Math.round(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / cs);
    const s = Math.max(1, Math.round(+tok.size || 1)), u = this._tokenUnitScreen() || cs;
    let extra = 0;
    for (let i = 1; i <= n; i++){
      const px = x0 + (x1 - x0) * i / n, py = y0 + (y1 - y0) * i / n;
      let rough = false;
      for (let a = 0; a < s && !rough; a++) for (let b = 0; b < s && !rough; b++)
        if (this._inTerrain(px + (a - (s - 1) / 2) * u, py + (b - (s - 1) / 2) * u, R)) rough = true;
      if (rough) extra += per;
    }
    return extra;
  },
  // A drag from corner to corner, onto the grid lines around it.
  _terrainRect(x0, y0, x1, y1){
    const cs = this._csScreen() || 50, o = this._gridOffPx();
    const lo = (v, off) => Math.floor((v - off) / cs) * cs + off, hi = (v, off) => Math.ceil((v - off) / cs) * cs + off;
    let ax = lo(Math.min(x0, x1), o.x), ay = lo(Math.min(y0, y1), o.y), bx = hi(Math.max(x0, x1), o.x), by = hi(Math.max(y0, y1), o.y);
    if (bx - ax < cs) bx = ax + cs;
    if (by - ay < cs) by = ay + cs;
    return { x: ax, y: ay, x2: bx, y2: by };
  },
  // A spell just cast, its area ready to lay (sktSpellArea): an emanation goes
  // straight on its caster; the rest wait for one press, where it goes, or for
  // one that starts from the caster, where it points. `by`: who cast it.
  _casterTok(id){
    const p = (state.party || []).find(x => x && x.id === id) || (state.combatants || []).find(x => x && x.id === id);
    return (this._tokens || []).find(t => t.cid != null && t.cid === id) || (p && (this._tokens || []).find(t => t.isPC && sktNormName(t.label) === sktNormName(p.name))) || null;
  },
  _spellAreaStart(a, by){
    const isP = document.body.classList.contains('player-mode'), tok = this._casterTok(by);
    if (a.self && !tok){ if (typeof showToast === 'function') showToast('No token on the map for its caster: use the Area tool.'); return false; }
    this._pendArea = Object.assign({}, a, { by });
    if (a.shape === 'aura'){
      const d = { k: 'tpl', id: 'tpl_' + (typeof uid === 'function' ? uid() : Date.now().toString(36)), shape: 'aura', ang: 0, ft: a.ft, c: a.color, tok: tok.id, x: tok.x, y: tok.y };
      if (isP && typeof paPc === 'function' && paPc()) d.by = paPc().id;
      this._spellAreaTag(d); this._drawings.push(d); this._saveMap(); this._renderAreas(); this._spellAreaDone();
      return true;
    }
    this._tplShape = a.shape; this._tplSize = a.ft; if (a.w) this._tplWidth = a.w; if (a.h) this._tplHeight = a.h; this._tplColor = a.color;
    this._measureHide(); this._tool = 'area'; this._fogTool = false; this._render();
    if (typeof showToast === 'function') showToast(a.spell + ': ' + (a.self ? 'press where it points' : 'press where it goes'));
    return true;
  },
  // What the area laid is, and how long it stays.
  _spellAreaTag(d){
    const a = this._pendArea; if (!a) return;
    d.spell = a.spell; d.cast = a.by; d.c = a.color; if (a.round) d.round = true; if (a.fog) d.fog = true; if (a.rough) d.rough = a.rough; if (a.next) d.next = true; if (a.zone) d.zone = a.zone; if (a.pack) d.pack = true;
    if (a.conc) d.conc = true;
    // (broken ground an instant spell leaves stays until someone clears it)
    else if (a.instant && state.activeCombatantId && (!a.rough || a.next)) d.turn = (+state.combatRound || 1) + '|' + state.activeCombatantId;
  },
  _spellAreaDone(){
    this._pendArea = null; this._tool = ''; this._render();
    if (document.body.classList.contains('player-mode') && typeof paDrawBarAgain === 'function') paDrawBarAgain();
  },
  // What an area is, in words: "20 ft sphere", "60 ft line, 10 ft wide".
  _areaName(t){
    if (t.pack && t.shape === 'cube') return (t.spell ? t.spell + ', ' : '') + 'the sphere and 5 ft around it';
    if (t.pack && +t.ft === 15) return (t.spell ? t.spell + ', ' : '') + 'the pack and 10 ft around it';
    const nm = { circle: 'sphere', aura: 'emanation', cyl: 'cylinder', darkness: 'magical darkness' }[t.shape] || t.shape;
    return (t.spell ? t.spell + ', ' : '') + (+t.ft || 0) + ' ft ' + nm + (t.shape === 'line' && +t.w > 5 ? ', ' + t.w + ' ft wide' : '') + (t.shape === 'cyl' ? ', ' + (+t.h || 40) + ' ft high' : '');
  },
  // Where its label sits: the middle of it (above an emanation's creature).
  _areaMid(t){
    const g = this._areaGeom(t); if (!g) return null;
    if (g.circle) return { x: g.circle.x, y: g.circle.y };
    if (g.aura) return { x: g.aura.x, y: g.aura.y - g.aura.h - g.aura.r * 0.55 };
    return { x: g.poly.reduce((s, p) => s + p[0], 0) / g.poly.length, y: g.poly.reduce((s, p) => s + p[1], 0) / g.poly.length };
  },
  // With snap on, an area's point of origin goes to the nearest grid
  // intersection, as the DMG lays templates on a grid — a 20 ft sphere then
  // covers the same squares wherever it's dropped. (Squares only.)
  _areaSnap(x, y){
    if (!this._snapToGrid || this._gridType === 'hex') return { x, y };
    const cs = this._csScreen() || 50, o = this._gridOffPx();
    return { x: Math.round((x - o.x) / cs) * cs + o.x, y: Math.round((y - o.y) / cs) * cs + o.y };
  },
  // …moving one: a cube lying square to the grid by its corner. Its point of
  // origin is the middle of a side, so one 15 feet across (Flaming Sphere)
  // came down half a square off.
  _areaSnapFor(t, x, y){
    if (!t || t.shape !== 'cube' || Math.abs(Math.sin(t.ang || 0)) > 0.01 || Math.cos(t.ang || 0) < 0) return this._areaSnap(x, y);
    const h = (+t.ft || 0) * this._ppf() / 2, s = this._areaSnap(x, y - h); return { x: s.x, y: s.y + h };
  },
  // Which of the Area tool's boxes a shape uses: a wall, a door, a light or
  // rough ground has no size in feet and no colour of its own (magical
  // darkness is always dark) — the boxes sat there doing nothing.
  _tplHas(shape, what){
    if (what === 'size') return !/^(terrain|wall|door|lamp|note)$/.test(shape);
    if (what === 'colour') return !/^(terrain|wall|door|lamp|darkness|note)$/.test(shape);
    return true;
  },
  _areaControlsHtml(){
    const opt = (v, l) => '<option value="' + v + '"' + (this._tplShape === v ? ' selected' : '') + '>' + l + '</option>';
    const build = this._isBuildShape(this._tplShape) && !document.body.classList.contains('player-mode');
    return '<select id="tpl-shape" title="' + (build ? 'What to build' : 'Shape') + '" style="width:' + (build ? 'auto' : '78px') + ';font-size:var(--fs-sm);padding:2px 4px;flex:0 0 auto">'
        + (build
          ? opt('wall', 'Wall') + opt('door', 'Door') + opt('lamp', 'Light source') + opt('terrain', 'Difficult terrain') + opt('note', 'Note (only you see it)')
          : opt('circle', 'Sphere') + opt('cyl', 'Cylinder') + opt('cone', 'Cone') + opt('line', 'Line') + opt('cube', 'Cube') + opt('aura', 'Emanation')
            + opt('darkness', 'Magical darkness')) + '</select>'
      + '<span id="tpl-wrap-s" style="display:' + (this._tplHas(this._tplShape, 'size') ? 'inline-flex' : 'none') + ';align-items:center;gap:3px;flex-shrink:0">'
      + '<input type="number" id="tpl-size" min="5" step="5" value="' + this._tplSize + '" style="width:52px;font-size:var(--fs-sm);padding:2px 4px;flex-shrink:0" title="Size in feet (radius for a sphere or cylinder, length for a cone or line, side for a cube, how far an emanation reaches from its creature)">'
      + '<span class="bt-l" style="font-size:var(--fs-xs);color:var(--text-muted)">ft</span></span>'
      // A line is 5 ft wide unless the spell says otherwise (Gust of Wind: 10).
      + '<span id="tpl-wrap-w" style="display:' + (this._tplShape === 'line' ? 'inline-flex' : 'none') + ';align-items:center;gap:3px;flex-shrink:0">'
      +   '<span style="font-size:var(--fs-xs);color:var(--text-muted)">width</span>'
      +   '<input type="number" id="tpl-width" min="5" step="5" value="' + this._tplWidth + '" style="width:46px;font-size:var(--fs-sm);padding:2px 4px" title="How wide the line is, in feet">'
      +   '<span style="font-size:var(--fs-xs);color:var(--text-muted)">ft</span>'
      + '</span>'
      // A light on the map: a brazier, a lantern on a hook, a Daylight spell.
      + '<span id="tpl-wrap-l" style="display:' + (this._tplShape === 'lamp' ? 'inline-flex' : 'none') + ';align-items:center;gap:3px;flex-shrink:0">'
      +   '<select id="tpl-lamp" title="What light it gives" style="font-size:var(--fs-sm);padding:2px 4px">'
      +     SKT_LIGHTS.filter(l => l[0] !== 'none').map(l => '<option value="' + l[0] + '"' + (this._tplLamp === l[0] ? ' selected' : '') + '>' + l[1] + ' (' + l[2] + '/' + l[3] + ' ft)</option>').join('')
      +   '</select>'
      + '</span>'
      // A cylinder is as high as the spell says (Moonbeam, Flame Strike: 40).
      + '<span id="tpl-wrap-h" style="display:' + (this._tplShape === 'cyl' ? 'inline-flex' : 'none') + ';align-items:center;gap:3px;flex-shrink:0">'
      +   '<span style="font-size:var(--fs-xs);color:var(--text-muted)">high</span>'
      +   '<input type="number" id="tpl-height" min="5" step="5" value="' + this._tplHeight + '" style="width:46px;font-size:var(--fs-sm);padding:2px 4px" title="How high the cylinder is, in feet">'
      +   '<span style="font-size:var(--fs-xs);color:var(--text-muted)">ft</span>'
      + '</span>'
      + '<input type="color" id="tpl-color" value="' + this._tplColor + '" style="width:24px;height:22px;padding:1px;border-radius:3px;flex-shrink:0;cursor:pointer;display:' + (this._tplHas(this._tplShape, 'colour') ? '' : 'none') + '" title="Colour">'
      + (build && _mapBgImage ? '<button class="btn" data-mact="find-walls" style="flex-shrink:0" title="Look for the walls drawn on the map, see them, and keep them if they’re right">Find walls…</button>' : '')
      + (!build && this._areas().length ? '<button class="btn" data-mact="clear-areas" style="flex-shrink:0" title="Remove every area from the map">Clear areas</button>' : '');
  },
  // Outline in stage px: {circle:{x,y,r}} or {poly:[[x,y]…]}.
  _areaGeom(t){
    const L = (+t.ft || 0) * this._ppf();
    if (t.shape === 'aura'){ const o = this._auraTok(t); return o ? { aura: { x: o.x, y: o.y, h: o.h, r: L } } : null; }
    if (this._isRound(t.shape)) return { circle: { x: t.x, y: t.y, r: L } };
    const a = +t.ang || 0, cos = Math.cos(a), sin = Math.sin(a);
    if (t.shape === 'cone'){
      const h = Math.atan(0.5);
      return { poly: [[t.x, t.y],
        [t.x + L * Math.cos(a - h) / Math.cos(h), t.y + L * Math.sin(a - h) / Math.cos(h)],
        [t.x + L * Math.cos(a + h) / Math.cos(h), t.y + L * Math.sin(a + h) / Math.cos(h)]] };
    }
    const w = (t.shape === 'cube' ? L : Math.max(1, +t.w || 5) * this._ppf()) / 2;   // half width
    const px = -sin * w, py = cos * w;                        // perpendicular
    return { poly: [[t.x + px, t.y + py], [t.x - px, t.y - py],
                    [t.x - px + cos * L, t.y - py + sin * L], [t.x + px + cos * L, t.y + py + sin * L]] };
  },
  // The far end of a directional area, where its turn handle sits. A sphere
  // has no direction, so it has no handle — you move it and that is all.
  _areaHandle(t){
    if (!t || this._isRound(t.shape) || t.shape === 'aura') return null;
    const L = (+t.ft || 0) * this._ppf(), a = +t.ang || 0;
    return { x: t.x + Math.cos(a) * L, y: t.y + Math.sin(a) * L };
  },
  _nearHandle(t, x, y){
    const h = this._areaHandle(t); if (!h) return false;
    const r = Math.max(11, 15 / (this._screenScale ? (this._screenScale() || 1) : 1));
    return Math.hypot(x - h.x, y - h.y) <= r;
  },
  // `z`: how far above the area's point of origin the point is, in feet
  // (a creature's height less the area's). A sphere and an emanation reach up
  // as far as across; a line is as tall as it is wide; a cone as tall as it is
  // wide at that point; a cube is its own height, standing on the ground or
  // centred on a point in the air.
  _inArea(t, x, y, z){
    const g = this._areaGeom(t);
    if (!g) return false;
    const zp = (+z || 0) * this._ppf();
    if (g.circle && t.shape === 'cyl'){
      // Its base at the origin's height, up as high as it is.
      const top = Math.max(1, +t.h || 40) * this._ppf();
      return Math.hypot(x - g.circle.x, y - g.circle.y) <= g.circle.r && zp >= -0.5 && zp <= top + 0.5;
    }
    if (g.circle) return Math.hypot(x - g.circle.x, y - g.circle.y, zp) <= g.circle.r;
    if (g.aura) return Math.hypot(Math.max(0, Math.abs(x - g.aura.x) - g.aura.h), Math.max(0, Math.abs(y - g.aura.y) - g.aura.h), zp) <= g.aura.r + 0.5;
    if (zp){
      const L = (+t.ft || 0) * this._ppf();
      if (t.shape === 'line' && Math.abs(zp) > Math.max(1, +t.w || 5) * this._ppf() / 2 + 0.5) return false;
      if (t.shape === 'cube'){ const lo = (+t.z || 0) > 0 ? -L / 2 : 0; if (zp < lo - 0.5 || zp > lo + L + 0.5) return false; }
      if (t.shape === 'cone'){ const a = +t.ang || 0, s = (x - t.x) * Math.cos(a) + (y - t.y) * Math.sin(a); if (Math.abs(zp) > s / 2 + 0.5) return false; }
    }
    let inside = false;
    for (let i = 0, j = g.poly.length - 1; i < g.poly.length; j = i++){
      const [xi, yi] = g.poly[i], [xj, yj] = g.poly[j];
      if (((yi > y) !== (yj > y)) && (x < (xj - xi) * (y - yi) / (yj - yi) + xi)) inside = !inside;
    }
    return inside;
  },
  _areaSvg(t, extra){
    const g = this._areaGeom(t), dk = t.shape === 'darkness', c = dk ? '#05060a' : (t.c || '#ff7a3d');
    if (!g) return '';
    // (rough ground: hatched as the DM's own is)
    if (t.rough){ const plain = this._areaSvg(Object.assign({}, t, { rough: null }), extra); return plain + plain.replace(/ (?:fill|stroke|stroke-width|fill-opacity|stroke-dasharray|data-tpl)="[^"]*"/g, '').replace(/\s*\/>$/, ' fill="url(#bm-dt-hatch)" data-tplrough="1"/>'); }
    const style = 'fill="' + c + '" fill-opacity="' + (dk ? '.62' : t.fog ? '.5' : '.22') + '" stroke="' + c + '" stroke-width="' + Math.max(1.5, 2 / (this._screenScale ? (this._screenScale() || 1) : 1)) + '" ' + (extra || '');
    if (g.aura){
      const a = g.aura, e = a.h + a.r;
      return '<rect x="' + (a.x - e).toFixed(1) + '" y="' + (a.y - e).toFixed(1) + '" width="' + (2 * e).toFixed(1) + '" height="' + (2 * e).toFixed(1) + '" rx="' + a.r.toFixed(1) + '" ' + style + '/>';
    }
    return g.circle
      ? '<circle cx="' + g.circle.x + '" cy="' + g.circle.y + '" r="' + g.circle.r + '" ' + style + '/>'
      : '<polygon points="' + g.poly.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ') + '" ' + style + '/>';
  },
  _renderAreas(preview){
    const b = this._body; if (!b) return;
    const stage = b.querySelector('#map-stage'); if (!stage) return;
    let svg = stage.querySelector('#tpl-layer');
    if (!svg){
      svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.id = 'tpl-layer';
      svg.style.cssText = 'position:absolute;top:0;left:0;z-index:1;pointer-events:none;overflow:visible';
      stage.appendChild(svg);
    }
    const cs = this._csScreen();
    svg.setAttribute('width', this._cols * cs); svg.setAttribute('height', this._rows * cs);
    // Handles only while the Area tool is up: the rest of the time an area
    // is scenery, and a row of dots over the battlefield is noise.
    const vs = this._screenScale ? (this._screenScale() || 1) : 1;
    const handles = this._tool === 'area' && !this._areaBuild() ? this._areas().map(t => {
      const h = this._areaHandle(t); if (!h) return '';
      return '<circle cx="' + h.x.toFixed(1) + '" cy="' + h.y.toFixed(1) + '" r="' + (7 / vs).toFixed(1) + '"'
        + ' fill="' + (t.c || '#ff7a3d') + '" fill-opacity=".9" stroke="#fff" stroke-width="' + (1.5 / vs).toFixed(2) + '"'
        + ' data-tplrot="' + t.id + '"><title>Drag to turn it</title></circle>';
    }).join('') : '';
    // Each area says what it is, at a size that reads at any zoom.
    const labels = this._areas().map(t => {
      const p = this._areaMid(t); if (!p) return '';
      const txt = (t.spell || this._areaName(t)) + (t.dm ? ' · hidden' : '');
      return '<text x="' + p.x.toFixed(1) + '" y="' + p.y.toFixed(1) + '" text-anchor="middle" dominant-baseline="middle" font-size="' + (11 / vs).toFixed(1) + '"'
        + (this._rotDeg() ? ' transform="rotate(' + (-this._rotDeg()) + ' ' + p.x.toFixed(1) + ' ' + p.y.toFixed(1) + ')"' : '')
        + ' fill="#fff" stroke="rgba(0,0,0,.65)" stroke-width="' + (3 / vs).toFixed(2) + '" paint-order="stroke" font-weight="600" data-tpll="' + t.id + '">'
        + txt.replace(/&/g, '&amp;').replace(/</g, '&lt;') + '</text>';
    }).join('');
    const hatch = '<defs><pattern id="bm-dt-hatch" patternUnits="userSpaceOnUse" width="' + (cs / 3).toFixed(1) + '" height="' + (cs / 3).toFixed(1) + '" patternTransform="rotate(45)">'
      + '<line x1="0" y1="0" x2="0" y2="' + (cs / 3).toFixed(1) + '" stroke="#7a5230" stroke-opacity=".55" stroke-width="' + Math.max(1.5, cs / 18).toFixed(1) + '"/></pattern></defs>';
    const hexSvg = (r, extra) => r.hexes.map(c => '<polygon points="' + this._hexPoints(c[0], c[1]) + '" fill="url(#bm-dt-hatch)" stroke="#7a5230" stroke-opacity=".7" stroke-width="' + (1.5 / vs).toFixed(2) + '" ' + extra + '/>').join('');
    const rough = this._terrain().map(r => {
      if (Array.isArray(r.hexes)) return '<g data-dt="' + r.id + '"><title>Difficult terrain</title>' + hexSvg(r, '') + '</g>';
      const x = Math.min(r.x, r.x2), y = Math.min(r.y, r.y2), w = Math.abs(r.x2 - r.x), h = Math.abs(r.y2 - r.y);
      return '<rect x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + w.toFixed(1) + '" height="' + h.toFixed(1) + '" fill="url(#bm-dt-hatch)" stroke="#7a5230" stroke-opacity=".7" stroke-width="' + (1.5 / vs).toFixed(2) + '" data-dt="' + r.id + '"><title>Difficult terrain</title></rect>';
    }).join('') + (preview && preview.shape === 'terrain' ? (() => { if (Array.isArray(preview.hexes)) return hexSvg(preview, 'stroke-dasharray="6 4"'); const x = Math.min(preview.x, preview.x2), y = Math.min(preview.y, preview.y2);
      return '<rect x="' + x + '" y="' + y + '" width="' + Math.abs(preview.x2 - preview.x) + '" height="' + Math.abs(preview.y2 - preview.y) + '" fill="url(#bm-dt-hatch)" stroke="#7a5230" stroke-dasharray="6 4" stroke-width="' + (1.5 / vs).toFixed(2) + '"/>'; })() : '');
    const SW = this._areaWalls();
    svg.innerHTML = hatch + rough + this._areas().map(t => this._clipArea(t, this._areaSvg(t, 'data-tpl="' + t.id + '"' + (t.dm ? ' stroke-dasharray="' + (6 / vs).toFixed(1) + ' ' + (4 / vs).toFixed(1) + '"' : '')), SW)).join('')
      + this._areas().filter(t => t.pack && t.shape === 'cube').map(t => { const m = this._areaMid(t), r = this._ppf() * 2.5; return m ? '<circle class="bm-ball" cx="' + m.x.toFixed(1) + '" cy="' + m.y.toFixed(1) + '" r="' + r.toFixed(1) + '" fill="' + (t.c || '#ff7a3d') + '" fill-opacity=".75" stroke="#fff" stroke-opacity=".6"/>' : ''; }).join('')
      + labels
      + handles
      + (preview && !this._isFixture(preview) ? this._areaSvg(preview, 'stroke-dasharray="6 4"') : '')
      + this._fixturesSvg(preview, vs);
    // The DM's notes over the tokens (an ogre standing on one hid it), under
    // the sight shade. A pin catches a click while no tool is up — it reads
    // the note, not the token under it; with a tool up the press goes
    // through to the map, and Build finds the note there.
    let nl = stage.querySelector('#note-layer');
    const notes = document.body.classList.contains('player-mode') ? [] : this._mapNotes();
    if (!notes.length){ if (nl) nl.remove(); }
    else {
      if (!nl){
        nl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        nl.id = 'note-layer';
        nl.style.cssText = 'position:absolute;top:0;left:0;z-index:5;pointer-events:none;overflow:visible';
        stage.appendChild(nl);
      }
      nl.setAttribute('width', this._cols * cs); nl.setAttribute('height', this._rows * cs);
      nl.innerHTML = notes.map(n => this._noteSvg(n, vs)).join('');
      const live = !this._tool && !this._fogTool;
      nl.querySelectorAll('[data-note]').forEach(g => { g.style.pointerEvents = live ? 'auto' : 'none'; g.style.cursor = live ? 'pointer' : ''; });
    }
    this._sightSoon();
    this._markTokensInAreas(preview);
  },
  // Whether a creature is in an area: any square of its space whose centre
  // the area covers — the Dungeon Master's Guide's "an area covers at least
  // half a square". Only the token's centre was tested, so a Large or Huge
  // creature with half its space in a fireball was left out of the saves.
  //
  // Walls: "a spell's effect expands in straight lines from the point of
  // origin; if no unblocked straight line extends from the point of origin
  // to a location within the area, that location isn't included" (PHB). A
  // fireball in one room caught the goblins through the wall in the next.
  // A square counts only if a line from the origin — a sphere's centre, a
  // cone's or line's start, a cube's face, an emanation's creature — reaches
  // it without crossing a wall or a closed door. (S: the walls, gathered
  // once by a caller testing many.)
  _tokenInArea(a, tok, S){
    if (!tok || tok.x == null) return false;
    if (a.shape === 'aura' && tok.id === a.tok && !a.self) return false;   // its own creature, unless chosen
    // Height above the area's origin: an emanation's is its creature's.
    const o = a.shape === 'aura' ? this._auraTok(a) : null;
    const z = (+tok.elev || 0) - (o ? (+o.tok.elev || 0) : (+a.z || 0));
    if (S === undefined) S = this._areaWalls();
    if (this._roundsCorners(a)) S = null;
    const ox = o ? o.x : +a.x, oy = o ? o.y : +a.y;
    const reach = (px, py) => !S || !sktWallBetween(S, ox, oy, px, py);
    const s = Math.max(1, Math.round(+tok.size || 1));
    if (s === 1) return this._inArea(a, tok.x, tok.y, z) && reach(tok.x, tok.y);
    const u = this._tokenUnitScreen() || this._csScreen() || 50, per = this._ftPerCell || 5;
    // A big creature is as tall as it is wide: any of its cubes will do.
    for (let k = 0; k < s; k++) for (let i = 0; i < s; i++) for (let j = 0; j < s; j++){
      const px = tok.x + (i - (s - 1) / 2) * u, py = tok.y + (j - (s - 1) / 2) * u;
      if (this._inArea(a, px, py, z + k * per) && reach(px, py)) return true;
    }
    return false;
  },
  // The walls an area's lines can't cross (null: none on the map).
  _areaWalls(){
    const S = sktSightSrc({ drawings: this._drawings, cs: this._csScreen() || 50, ftPerCell: this._ftPerCell, gridType: this._gridType, light: 'bright' });
    return S.walls.length ? S : null;
  },
  // Some spells say they spread around corners (Darkness; the 2014
  // Fireball): the area's menu says which, and darkness always does.
  _roundsCorners(a){ return !!a && (a.round || a.shape === 'darkness'); },
  // Where an area can reach from its origin within R: the shape a light
  // there would light, walls and closed doors stopping it — rays to every
  // wall end (and just either side), nearest wall hit on each, in turn.
  _reachPoly(S, ox, oy, R){
    const segD = (w) => { const dx = w[2] - w[0], dy = w[3] - w[1], L = dx * dx + dy * dy; const u = L ? Math.max(0, Math.min(1, ((ox - w[0]) * dx + (oy - w[1]) * dy) / L)) : 0; return Math.hypot(ox - w[0] - u * dx, oy - w[1] - u * dy); };
    const near = S.walls.filter(w => segD(w) < R);
    if (!near.length) return null;
    const box = [[ox - R, oy - R, ox + R, oy - R], [ox + R, oy - R, ox + R, oy + R], [ox + R, oy + R, ox - R, oy + R], [ox - R, oy + R, ox - R, oy - R]];
    const all = near.concat(box), angs = [];
    for (const w of all) for (const [px, py] of [[w[0], w[1]], [w[2], w[3]]]){ const a = Math.atan2(py - oy, px - ox); angs.push(a - 1e-4, a, a + 1e-4); }
    angs.sort((p, q) => p - q);
    const pts = [];
    for (const a of angs){
      const dx = Math.cos(a), dy = Math.sin(a); let best = Infinity;
      for (const w of all){
        const ex = w[2] - w[0], ey = w[3] - w[1], den = dx * ey - dy * ex;
        if (Math.abs(den) < 1e-12) continue;
        const t = ((w[0] - ox) * ey - (w[1] - oy) * ex) / den, u = ((w[0] - ox) * dy - (w[1] - oy) * dx) / den;
        if (t > 0 && u >= 0 && u <= 1 && t < best) best = t;
      }
      if (best < Infinity) pts.push([ox + dx * best, oy + dy * best]);
    }
    return pts.length > 2 ? pts : null;
  },
  // An area's drawing, cut to where it reaches (S: the walls, or null).
  _clipArea(t, html, S){
    if (!S || !html || this._roundsCorners(t)) return html;
    const g = this._areaGeom(t); if (!g) return html;
    let ox, oy, R;
    if (g.aura){ ox = g.aura.x; oy = g.aura.y; R = (g.aura.h + g.aura.r) * 1.5; }
    else if (g.circle){ ox = g.circle.x; oy = g.circle.y; R = g.circle.r * 1.05; }
    else { ox = +t.x; oy = +t.y; R = Math.max(...g.poly.map(p => Math.hypot(p[0] - ox, p[1] - oy))) * 1.05; }
    const poly = this._reachPoly(S, ox, oy, R); if (!poly) return html;
    const id = 'ac-' + String(t.id).replace(/[^\w-]/g, '');
    return '<clipPath id="' + id + '"><polygon points="' + poly.map(p => p[0].toFixed(1) + ',' + p[1].toFixed(1)).join(' ') + '"/></clipPath><g clip-path="url(#' + id + ')">' + html + '</g>';
  },
  _tokensInArea(t){
    const S = this._areaWalls();
    return (this._tokens || []).filter(tok => this._tokenInArea(t, tok, S));
  },
  _markTokensInAreas(preview){
    const b = this._body; if (!b) return;
    const areas = this._areas().concat(preview && !this._isFixture(preview) ? [preview] : []);
    const S = areas.length ? this._areaWalls() : null;
    b.querySelectorAll('.map-token').forEach(el => {
      const tok = (this._tokens || []).find(t => String(t.id) === el.dataset.tid);
      el.classList.toggle('in-area', !!tok && areas.some(a => this._tokenInArea(a, tok, S)));
    });
  },
  // Press on an area and drag: the area MOVES. Press its handle and drag:
  // it turns. Press empty ground: a new one is placed, a sphere where you
  // press and the others aimed along the drag. A press that doesn't move
  // opens the area's menu.
  //
  // Dragging used to drop a SECOND area on top of the first, which is not
  // something anyone wants — a template is a thing you shuffle around the
  // board looking for the best angle, so shuffling it is the common case and
  // adding another is the rare one.
  // `from` is the token pressed, when the press landed on one: with the Area
  // tool up a creature is where an area STARTS (Burning Hands from the
  // wizard, a Fireball on the ogre), the way it is where the ruler starts —
  // it used to be dragged off instead. A cone, line or cube leaves from the
  // edge of its space, toward the drag; a sphere is centred on it; an
  // emanation is tied to it.
  _areaPointerDown(x, y, cx, cy, touch, from){
    // A player handles only the areas they laid (t.by), never the DM's.
    const isPlayer = document.body.classList.contains('player-mode');
    const me = isPlayer && typeof paPc === 'function' ? paPc() : null;
    const shape = (this._body.querySelector('#tpl-shape') || {}).value || this._tplShape;
    const ft = Math.max(5, parseInt((this._body.querySelector('#tpl-size') || {}).value, 10) || this._tplSize);
    const wd = Math.max(5, parseInt((this._body.querySelector('#tpl-width') || {}).value, 10) || this._tplWidth || 5);
    const hi = Math.max(5, parseInt((this._body.querySelector('#tpl-height') || {}).value, 10) || this._tplHeight || 40);
    this._tplHeight = hi;
    const col = (this._body.querySelector('#tpl-color') || {}).value || this._tplColor;
    this._tplShape = shape; this._tplSize = ft; this._tplWidth = wd; this._tplColor = col;
    // An emanation goes with its creature and isn't dragged on its own, so it
    // only catches a press while emanations are what's being laid — otherwise
    // a fireball dropped inside a paladin's aura would open the aura's menu.
    const stack = this._areas().slice().reverse().filter(t => (!isPlayer || (me && t.by === me.id)) && (t.shape !== 'aura' || shape === 'aura'));
    const turning = stack.find(t => this._nearHandle(t, x, y));
    // A creature pressed starts a new area from it, even inside another one
    // (a second Fireball on the ogre); its own emanation of that size again
    // opens that emanation's menu. Ground pressed inside an area moves it.
    let hit = turning || (from
      ? (shape === 'aura' ? stack.find(t => t.shape === 'aura' && t.tok === from.id && +t.ft === ft) : null)
      : stack.find(t => this._inArea(t, x, y)));
    const draft = { k: 'tpl', id: 'tpl_' + (typeof uid === 'function' ? uid() : Date.now().toString(36)), shape, x, y, ang: 0, ft, c: col };
    // (the spell just cast, unless another shape or size was picked since:
    // always a new area, and from its caster where that's where it starts)
    const pend = this._pendArea && this._pendArea.shape === shape && this._pendArea.ft === ft ? this._pendArea : null;
    if (!pend) this._pendArea = null;
    else { hit = null; this._spellAreaTag(draft); if (pend.self) from = this._casterTok(pend.by) || from; }
    if (shape === 'line' && wd !== 5) draft.w = wd;
    if (shape === 'cyl') draft.h = hi;
    if (from && +from.elev) draft.z = +from.elev;
    if (me) draft.by = me.id;
    // A note: pressed on one, its menu; anywhere else, a new one there.
    if (shape === 'note'){
      if (isPlayer) return;
      const nt = this._noteAt(x, y);
      if (nt){ this._renderAreas(); this._fixtureMenu(nt, cx, cy, x, y); return; }
      this._editNote(null, x, y);
      return;
    }
    if (shape === 'wall' || shape === 'door' || shape === 'lamp'){
      if (isPlayer) return;
      const stage = this._body.querySelector('#map-stage');
      const vs = this._screenScale ? (this._screenScale() || 1) : 1;
      const lamp = shape === 'lamp' ? this._lamps().slice().reverse().find(l => Math.hypot(x - l.x, y - l.y) <= 14 / vs) : null;
      const wall = shape !== 'lamp' ? this._wallNear(x, y) : null;
      const a0 = this._areaSnap(x, y);
      const box = shape !== 'lamp' ? { k: 'tpl', id: draft.id, shape: 'wall', pts: [a0.x, a0.y, a0.x, a0.y] } : null;
      if (box && shape === 'door') box.door = true;
      const was = lamp ? { x: lamp.x, y: lamp.y } : null;
      let movedF = false;
      const mv = ev => {
        const p = ev.touches ? ev.touches[0] : ev;
        if (Math.hypot(p.clientX - cx, p.clientY - cy) > 6) movedF = true;
        if (!movedF) return;
        if (ev.cancelable) ev.preventDefault();
        const q = this._stagePoint(p.clientX, p.clientY, stage);
        if (lamp){ const s1 = this._areaSnap(was.x + q.x - x, was.y + q.y - y); lamp.x = s1.x; lamp.y = s1.y; this._renderAreas(); return; }
        if (box){ const b1 = this._areaSnap(q.x, q.y); box.pts[2] = b1.x; box.pts[3] = b1.y; this._renderAreas(box); }
      };
      const upF = () => {
        document.removeEventListener(touch ? 'touchmove' : 'mousemove', mv);
        document.removeEventListener(touch ? 'touchend' : 'mouseup', upF);
        if (touch) document.removeEventListener('touchcancel', upF);
        if (!movedF){
          if (lamp){ this._renderAreas(); this._fixtureMenu(lamp, cx, cy, x, y); return; }
          if (wall){ this._renderAreas(); this._fixtureMenu(wall, cx, cy, x, y); return; }
          if (shape === 'lamp'){
            const L = SKT_LIGHTS.find(l => l[0] === ((this._body.querySelector('#tpl-lamp') || {}).value || this._tplLamp)) || SKT_LIGHTS[2];
            this._tplLamp = L[0];
            this._drawings.push({ k: 'tpl', id: draft.id, shape: 'lamp', x: a0.x, y: a0.y, ft: L[2], w: L[3], kind: L[0] });
            this._saveMap(); this._render(); return;
          }
          this._renderAreas(); return;
        }
        if (box && Math.hypot(box.pts[2] - box.pts[0], box.pts[3] - box.pts[1]) > 2){ this._drawings.push(box); this._saveMap(); this._render(); return; }
        if (lamp){ this._saveMap(); this._render(); return; }
        this._renderAreas();
      };
      document.addEventListener(touch ? 'touchmove' : 'mousemove', mv, { passive: false });
      document.addEventListener(touch ? 'touchend' : 'mouseup', upF);
      if (touch) document.addEventListener('touchcancel', upF);
      return;
    }
    if (shape === 'terrain'){
      if (isPlayer) return;
      const on = this._terrain().slice().reverse().find(r => this._terrainHas(r, x, y));
      const hexy = this._gridType === 'hex';
      const stage = this._body.querySelector('#map-stage');
      const box = Object.assign({ k: 'tpl', id: draft.id, shape: 'terrain' }, this._terrainRect(x, y, x, y));
      if (hexy) box.hexes = this._terrainHexes(x, y, x, y);
      let movedT = false;
      const mv = ev => {
        const p = ev.touches ? ev.touches[0] : ev;
        if (Math.hypot(p.clientX - cx, p.clientY - cy) > 6) movedT = true;
        if (!movedT) return;
        if (ev.cancelable) ev.preventDefault();
        const q = this._stagePoint(p.clientX, p.clientY, stage);
        Object.assign(box, this._terrainRect(x, y, q.x, q.y));
        if (hexy) box.hexes = this._terrainHexes(x, y, q.x, q.y);
        this._renderAreas(box);
      };
      const upT = () => {
        document.removeEventListener(touch ? 'touchmove' : 'mousemove', mv);
        document.removeEventListener(touch ? 'touchend' : 'mouseup', upT);
        if (touch) document.removeEventListener('touchcancel', upT);
        if (on && !movedT){ this._renderAreas(); this._terrainMenu(on, cx, cy, x, y); return; }
        this._drawings.push(box);
        this._saveMap();
        this._renderAreas();
      };
      document.addEventListener(touch ? 'touchmove' : 'mousemove', mv, { passive: false });
      document.addEventListener(touch ? 'touchend' : 'mouseup', upT);
      if (touch) document.addEventListener('touchcancel', upT);
      return;
    }
    if (shape === 'aura' && !hit){
      // On a creature: tied to it (a player, to their own or their companion's).
      if (!from || (isPlayer && !(typeof sktPlayerMayMoveToken === 'function' && sktPlayerMayMoveToken(from)))){
        if (!from && typeof showToast === 'function') showToast('An emanation comes from a creature: press its token.');
        return;
      }
      draft.tok = from.id; draft.x = from.x; draft.y = from.y;
      this._drawings.push(draft);
      this._saveMap();
      this._renderAreas();
      return;
    }
    // From a creature's space: where its edge meets the line toward (qx, qy).
    const edge = from && !this._isRound(shape) ? (qx, qy) => {
      const h = Math.max(1, Math.round(+from.size || 1)) * (this._tokenUnitScreen() || this._csScreen() || 50) / 2;
      const a = Math.atan2(qy - from.y, qx - from.x), c = Math.cos(a), s = Math.sin(a);
      const d = h / Math.max(Math.abs(c), Math.abs(s), 1e-6);
      return { x: from.x + c * d, y: from.y + s * d, ang: a };
    } : null;
    if (from && !hit){
      if (edge){ const e0 = pend && pend.self ? edge(x, y) : edge(from.x + 1, from.y); draft.x = e0.x; draft.y = e0.y; if (pend && pend.self) draft.ang = e0.ang; }
      else { draft.x = from.x; draft.y = from.y; }
    } else if (!hit){ const s0 = this._areaSnap(x, y); draft.x = s0.x; draft.y = s0.y; }
    // A spell's cube goes where it's pressed, its middle there, and follows the
    // finger as a sphere does (a cube drawn by hand starts at the press).
    const mid = pend && !pend.self && shape === 'cube' ? (qx, qy) => { const h = ft * this._ppf() / 2, s3 = this._areaSnap(qx - h, qy - h); draft.x = s3.x; draft.y = s3.y + h; draft.ang = 0; } : null;
    if (mid) mid(x, y);
    const stage = this._body.querySelector('#map-stage');
    // Where the pressed area sat when the press landed, so a move follows the
    // finger instead of jumping the shape's origin under it.
    const was = hit ? { x: hit.x, y: hit.y, ang: hit.ang || 0 } : null;
    let moved = false;
    this._areaDragging = true;
    const at = (ex, ey) => this._stagePoint(ex, ey, stage);
    const move = ev => {
      const p = ev.touches ? ev.touches[0] : ev;
      const q = at(p.clientX, p.clientY);
      if (Math.hypot(p.clientX - cx, p.clientY - cy) > 6) moved = true;
      if (ev.cancelable) ev.preventDefault();
      if (hit && moved){
        if (hit.shape === 'aura') return;   // it goes where its creature goes
        if (turning) hit.ang = Math.atan2(q.y - hit.y, q.x - hit.x);
        else { const s1 = this._areaSnapFor(hit, was.x + (q.x - x), was.y + (q.y - y)); hit.x = s1.x; hit.y = s1.y; }
        this._renderAreas();
        return;
      }
      if (hit) return;
      if (mid) mid(q.x, q.y);
      else if (edge){ const e1 = edge(q.x, q.y); draft.x = e1.x; draft.y = e1.y; draft.ang = e1.ang; }
      else if (!this._isRound(shape)) draft.ang = Math.atan2(q.y - draft.y, q.x - draft.x);
      else if (from){ draft.x = q.x; draft.y = q.y; }
      else { const s2 = this._areaSnap(q.x, q.y); draft.x = s2.x; draft.y = s2.y; }
      this._renderAreas(draft);
    };
    const up = ev => {
      document.removeEventListener(touch ? 'touchmove' : 'mousemove', move);
      document.removeEventListener(touch ? 'touchend' : 'mouseup', up);
      if (touch) document.removeEventListener('touchcancel', up);
      this._areaDragging = false;
      if (hit){
        if (!moved || hit.shape === 'aura'){ this._renderAreas(); this._areaMenu(hit, cx, cy, x, y); return; }
        this._saveMap();
        this._renderAreas();
        return;
      }
      this._drawings.push(draft);
      this._saveMap();
      this._renderAreas();
      if (pend) this._spellAreaDone();
    };
    document.addEventListener(touch ? 'touchmove' : 'mousemove', move, { passive: false });
    document.addEventListener(touch ? 'touchend' : 'mouseup', up);
    if (touch) document.addEventListener('touchcancel', up);
    if (!hit) this._renderAreas(draft);
  },
  // A wall within a few pixels of (x, y) — its line, not just its ends.
  _wallNear(x, y){
    const vs = this._screenScale ? (this._screenScale() || 1) : 1, tol = 9 / vs;
    const segD = (px, py, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy; const u = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0; return Math.hypot(px - ax - u * dx, py - ay - u * dy); };
    return this._walls().slice().reverse().find(w => { for (let i = 0; i + 3 < w.pts.length; i += 2) if (segD(x, y, w.pts[i], w.pts[i + 1], w.pts[i + 2], w.pts[i + 3]) <= tol) return true; return false; }) || null;
  },
  _fixtureMenu(f, cx, cy, x, y){
    const kind = f.shape === 'wall' ? (f.door ? 'door' : 'wall') : f.shape === 'note' ? 'note' : 'light';
    const same = s => s && s.k === 'tpl' && s.shape === f.shape && !!s.door === !!f.door;
    const redo = () => { this._saveMap(); this._render(); };
    const items = [];
    // A door: open it (light and sight go through), close it; a wall made a door or back.
    if (f.shape === 'note') items.push(
      { label: '📄 Read the note', onClick: () => this._showNoteCard(f, cx, cy) },
      { label: '✎ Edit the note', onClick: () => this._editNote(f) });
    if (f.door) items.push({ label: f.open ? '🚪 Close the door' : '🚪 Open the door', onClick: () => { if (f.open) delete f.open; else { f.open = true; delete f.locked; } redo(); } });
    // Locked: the players can't open it from their phones (the DM still can).
    // Locking a door shuts it.
    if (f.door) items.push({ label: f.locked ? '🔓 Unlock the door' : '🔒 Lock the door', onClick: () => { if (f.locked) delete f.locked; else { f.locked = true; delete f.open; } redo(); } });
    if (f.shape === 'wall') items.push({ label: f.door ? '▬ Make it a wall' : '🚪 Make it a door', onClick: () => { if (f.door){ delete f.door; delete f.open; delete f.locked; } else f.door = true; redo(); } });
    items.push(
      { label: '✥ Move this ' + kind, onClick: () => this._moveEntry(f, x, y) },
      { label: '✕ Remove this ' + kind, onClick: () => { this._drawings = this._drawings.filter(s => s !== f); redo(); } },
      { label: '✕ Remove all ' + kind + 's', onClick: () => { this._drawings = this._drawings.filter(s => !same(s)); redo(); } },
    );
    if (f.shape === 'wall') items.push({ label: '✕ Remove walls and doors in an area…', onClick: () => this._removeWallsInBox() });
    if (typeof showContextMenu === 'function') showContextMenu(cx, cy, items);
  },
  // Walls and lights, drawn on the DM's map (a player sees the light they
  // give, not the fittings): a wall a thick line, a light a small sun with
  // its bright and dim reach dotted round it while the Build tool is up.
  _fixturesSvg(preview, vs){
    // A player sees no walls or lights, only the handles of the doors they
    // can see — the sight shade (above this layer) covers any in the dark,
    // and fog hides the rest.
    if (document.body.classList.contains('player-mode')) return this._doors().filter(d => !this._isFogged(this._doorMid(d).x, this._doorMid(d).y)).map(d => this._doorHandleSvg(d, vs)).join('');
    const up = this._areaBuild(), ppf = this._ppf();
    // A wall orange; a door wood-brown, and dashed and faint while it stands open.
    const line = (p, extra, door) => { let o = ''; for (let i = 0; i + 3 < p.length; i += 2) o += '<line x1="' + (+p[i]).toFixed(1) + '" y1="' + (+p[i + 1]).toFixed(1) + '" x2="' + (+p[i + 2]).toFixed(1) + '" y2="' + (+p[i + 3]).toFixed(1) + '" stroke="' + (door ? '#b07a3a' : '#e8643c') + '" stroke-linecap="round" stroke-width="' + ((up ? 5 : 3) * (door ? 1.4 : 1) / vs).toFixed(2) + '" stroke-opacity="' + (door === 'open' ? '.45' : up ? '.95' : '.6') + '" ' + (extra || '') + '/>'; return o; };
    const dash = 'stroke-dasharray="' + (6 / vs) + ' ' + (4 / vs) + '"';
    const walls = this._walls().map(w => w.door
        ? '<g data-door="' + w.id + '"><title>Door (' + (w.open ? 'open' : 'closed') + ')</title>' + line(w.pts, w.open ? dash : '', w.open ? 'open' : true) + '</g>'
        : line(w.pts, 'data-wall="' + w.id + '"')).join('')
      + (preview && preview.shape === 'wall' ? line(preview.pts, dash, !!preview.door) : '');
    const lamps = this._lamps().map(l => '<g data-lamp="' + l.id + '">'
      + (up ? '<circle cx="' + l.x + '" cy="' + l.y + '" r="' + ((+l.ft || 0) * ppf).toFixed(1) + '" fill="none" stroke="#ffd36b" stroke-opacity=".7" stroke-dasharray="' + (5 / vs) + ' ' + (4 / vs) + '" stroke-width="' + (1.5 / vs) + '"/>'
            + '<circle cx="' + l.x + '" cy="' + l.y + '" r="' + (((+l.ft || 0) + (+l.w || 0)) * ppf).toFixed(1) + '" fill="none" stroke="#ffd36b" stroke-opacity=".4" stroke-dasharray="' + (3 / vs) + ' ' + (5 / vs) + '" stroke-width="' + (1.5 / vs) + '"/>' : '')
      + '<circle cx="' + l.x + '" cy="' + l.y + '" r="' + (7 / vs).toFixed(1) + '" fill="#ffd36b" stroke="#7a4a00" stroke-width="' + (1.5 / vs) + '"><title>Light: ' + (+l.ft || 0) + ' ft bright, ' + (+l.w || 0) + ' ft dim</title></circle></g>').join('');
    const wf = this._wallFind, fl = (s, attr, col, w) => '<line ' + attr + ' x1="' + s[0].toFixed(1) + '" y1="' + s[1].toFixed(1) + '" x2="' + s[2].toFixed(1) + '" y2="' + s[3].toFixed(1) + '" stroke="' + col + '" stroke-width="' + (w / vs).toFixed(2) + '" stroke-linecap="round" stroke-dasharray="' + (7 / vs).toFixed(1) + ' ' + (4 / vs).toFixed(1) + '"/>';
    const found = wf && wf.segs ? wf.segs.map(s => fl(s, 'data-wall-found', '#2ec4ff', 4)).join('') + (wf.doors && wf.gaps ? wf.gaps.map(s => fl(s, 'data-door-found', '#b07a3a', 6)).join('') : '') : '';
    return walls + lamps + this._doors().map(d => this._doorHandleSvg(d, vs)).join('') + found;   // (notes: their own layer, over the tokens — _renderAreas)
  },
  // ─── Notes on the map ──────────────────────────────────────────────────────
  // The DM's own: what's in room 3, who waits behind the bar. A pin with its
  // title beside it, on the DM's map only (a player's screen draws no
  // fittings at all). Click it (no tool up) to read it; Build → Note to add,
  // edit, move or remove one. It can open a page of the DM's notes.
  _noteSvg(n, vs){
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const r = (coarse ? 11 : 8) / vs, x = +n.x, y = +n.y, sw = (1.5 / vs).toFixed(2);
    const e = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
    const pw = r * 0.9, ph = r * 1.15;
    return '<g data-note="' + e(n.id) + '"><title>' + e(n.title || 'Note') + '</title>'
      + '<circle cx="' + x.toFixed(1) + '" cy="' + y.toFixed(1) + '" r="' + r.toFixed(1) + '" fill="#2f5d8a" fill-opacity=".95" stroke="#fff" stroke-width="' + sw + '"/>'
      // a page with a turned corner
      + '<path d="M' + (x - pw / 2).toFixed(1) + ' ' + (y - ph / 2).toFixed(1) + 'h' + (pw * .65).toFixed(1) + 'l' + (pw * .35).toFixed(1) + ' ' + (pw * .35).toFixed(1) + 'v' + (ph - pw * .35).toFixed(1) + 'h' + (-pw).toFixed(1) + 'z" fill="#fff"/>'
      + (n.title ? '<text x="' + (x + r * 1.3).toFixed(1) + '" y="' + y.toFixed(1) + '"' + (this._rotDeg() ? ' transform="rotate(' + (-this._rotDeg()) + ' ' + x.toFixed(1) + ' ' + y.toFixed(1) + ')"' : '') + ' dominant-baseline="middle" font-size="' + (11 / vs).toFixed(1) + '" font-weight="600" fill="#fff" stroke="rgba(0,0,0,.7)" stroke-width="' + (3 / vs).toFixed(2) + '" paint-order="stroke">' + e(String(n.title).slice(0, 40)) + '</text>' : '')
      + '</g>';
  },
  // The note whose pin is at (x, y) — the DM's map only.
  _noteAt(x, y){
    if (document.body.classList.contains('player-mode')) return null;
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const vs = this._screenScale ? (this._screenScale() || 1) : 1, tol = (coarse ? 22 : 13) / vs;
    return this._mapNotes().slice().reverse().find(n => Math.hypot(x - n.x, y - n.y) <= tol) || null;
  },
  // The pages of the DM's notes, for a note to open: "Folder / Page".
  _notePages(){
    let items = [];
    try { const d = JSON.parse(localStorage.getItem('skt-notes-v2') || '{}'); items = Array.isArray(d.items) ? d.items : []; } catch(e){}
    const byId = {}; items.forEach(i => { if (i && i.id) byId[i.id] = i; });
    return items.filter(i => i && i.type === 'file' && !i.owner).slice(0, 400).map(i => ({ value: i.id, label: (byId[i.parent] && byId[i.parent].name ? byId[i.parent].name + ' / ' : '') + (i.name || 'Untitled') }));
  },
  // Add a note at (x, y), or change note n.
  _editNote(n, x, y){
    const pages = this._notePages();
    const fields = [
      { id: 'title', label: 'Title', value: n ? n.title || '' : '', placeholder: 'Room 3: the bar' },
      { id: 'text', label: 'Note (only you see it)', type: 'textarea', rows: 5, value: n ? n.text || '' : '' },
    ];
    if (pages.length) fields.push({ id: 'link', label: 'Opens a page of your notes', type: 'select', value: n ? n.link || '' : '', options: [{ value: '', label: '— none —' }].concat(pages) });
    showModal(n ? 'Map note' : 'New map note', fields, n ? 'Save' : 'Add').then(r => {
      if (!r) return;
      const title = String(r.title || '').slice(0, 120), text = String(r.text || '').slice(0, 20000), link = r.link || '';
      if (!title && !text && !link) return;
      if (n){ n.title = title; n.text = text; if (link) n.link = link; else delete n.link; }
      else { const nt = { k: 'tpl', id: 'note_' + (typeof uid === 'function' ? uid() : Date.now().toString(36)), shape: 'note', x, y, title, text }; if (link) nt.link = link; this._drawings.push(nt); }
      this._saveMap(); this._render();
    });
  },
  // A note read on the map: its title and words, in a card by the pin.
  _showNoteCard(n, cx, cy){
    document.querySelectorAll('.map-note-card').forEach(e => e.remove());
    const e = s => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const page = n.link ? this._notePages().find(p => p.value === n.link) : null;
    const card = document.createElement('div');
    card.className = 'map-note-card';
    card.setAttribute('role', 'dialog');
    card.innerHTML = '<div class="mnc-h">' + e(n.title || 'Note') + '</div>'
      + (n.text ? '<div class="mnc-t">' + e(n.text) + '</div>' : '')
      + '<div class="mnc-a">'
      + (page ? '<button class="btn small primary" data-mnc="open">Open “' + e(page.label.split(' / ').pop()) + '”</button>' : n.link ? '<span class="mnc-gone">Its page isn’t in your notes any more</span>' : '')
      + '<button class="btn small" data-mnc="edit">Edit</button><button class="btn small" data-mnc="close">Close</button></div>';
    document.body.appendChild(card);
    const w = card.offsetWidth, h = card.offsetHeight;
    card.style.left = Math.max(8, Math.min(innerWidth - w - 8, (cx || innerWidth / 2) + 12)) + 'px';
    card.style.top = Math.max(8, Math.min(innerHeight - h - 8, (cy || innerHeight / 2) - 12)) + 'px';
    const close = () => { card.remove(); document.removeEventListener('pointerdown', away, true); document.removeEventListener('keydown', esc); };
    const away = ev => { if (!card.contains(ev.target)) close(); };
    const esc = ev => { if (ev.key === 'Escape') close(); };
    setTimeout(() => { document.addEventListener('pointerdown', away, true); document.addEventListener('keydown', esc); }, 0);
    card.addEventListener('click', ev => {
      const a = ev.target.closest('[data-mnc]'); if (!a) return;
      close();
      if (a.dataset.mnc === 'edit') this._editNote(n);
      if (a.dataset.mnc === 'open') this._openNotePage(n.link);
    });
    return card;
  },
  // Open a page of the DM's notes in the Notes panel.
  _openNotePage(id){
    if (typeof openPanel === 'function') openPanel('notes');
    const N = typeof panelDefs !== 'undefined' && panelDefs.notes;
    setTimeout(() => {
      if (!N || !N._data || !N._data.items.some(i => i.id === id && i.type === 'file')){ if (typeof showToast === 'function') showToast('That page isn’t in your notes any more.'); return; }
      try { N._commitEditing && N._commitEditing(); } catch(e){}
      N._data.selectedId = id; N._save();
      try { N._render(); } catch(e){}
    }, 120);
  },
  // ─── Doors ─────────────────────────────────────────────────────────────────
  // A handle in the middle of each door, the same size on screen at any
  // zoom: tap it (no tool up) to open or close the door. A player opens one
  // their own creature stands next to, unless the DM has locked it.
  _doors(){ return this._walls().filter(w => w.door); },
  _doorMid(d){ const p = d.pts, n = p.length; return { x: (+p[0] + +p[n - 2]) / 2, y: (+p[1] + +p[n - 1]) / 2 }; },
  _doorHandleSvg(d, vs){
    // (bigger under a finger than under a mouse pointer)
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const m = this._doorMid(d), r = (coarse ? 12 : 9) / vs, sw = (1.5 / vs).toFixed(2), wood = '#b07a3a';
    const bw = r * 0.8, bh = r * 1.1, bx = m.x - bw / 2, by = m.y - bh / 2;
    const glyph = d.locked
      // a padlock: its shackle and body
      ? '<path d="M' + (m.x - r * .3).toFixed(1) + ' ' + (m.y - r * .05).toFixed(1) + 'v' + (-r * .25).toFixed(1) + 'a' + (r * .3).toFixed(1) + ' ' + (r * .3).toFixed(1) + ' 0 0 1 ' + (r * .6).toFixed(1) + ' 0v' + (r * .25).toFixed(1) + '" fill="none" stroke="#e8d9a8" stroke-width="' + sw + '"/>'
        + '<rect x="' + (m.x - r * .45).toFixed(1) + '" y="' + (m.y - r * .05).toFixed(1) + '" width="' + (r * .9).toFixed(1) + '" height="' + (r * .6).toFixed(1) + '" rx="' + (r * .1).toFixed(1) + '" fill="#e8d9a8"/>'
      // a door: solid when shut, an empty frame when open
      : '<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + bw.toFixed(1) + '" height="' + bh.toFixed(1) + '" fill="' + (d.open ? 'none' : wood) + '" stroke="' + wood + '" stroke-width="' + sw + '"/>';
    const what = d.locked ? 'locked' : d.open ? 'open' : 'closed';
    // (what it does, said on it: the lock was only in Build's menu on the
    // door's line, and a DM looking for it didn't find it)
    const how = document.body.classList.contains('player-mode')
      ? (d.locked ? '' : ' — tap to ' + (d.open ? 'close' : 'open') + ' it when you’re next to it')
      : ' — click to ' + (d.open ? 'close' : 'open') + ', right-click (or hold) to ' + (d.locked ? 'unlock' : 'lock');
    return '<g data-door-h="' + d.id + '" data-state="' + what + '"><title>Door, ' + what + how + '</title>'
      + '<circle cx="' + m.x.toFixed(1) + '" cy="' + m.y.toFixed(1) + '" r="' + r.toFixed(1) + '" fill="#211a14" fill-opacity=".88" stroke="' + wood + '" stroke-width="' + sw + '"/>'
      + glyph + '</g>';
  },
  // The door whose handle is at (x, y) — one this screen can see.
  _doorAt(x, y){
    const coarse = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const vs = this._screenScale ? (this._screenScale() || 1) : 1, tol = (coarse ? 22 : 14) / vs;
    const pl = document.body.classList.contains('player-mode');
    return this._doors().slice().reverse().find(d => {
      const m = this._doorMid(d);
      return Math.hypot(x - m.x, y - m.y) <= tol && !(pl && this._isFogged(m.x, m.y));
    }) || null;
  },
  // Whether one of this player's own creatures is next to door d: its edge
  // within 5 ft of the door.
  _reachesDoor(d){
    const cs = this._csScreen() || 50, unit = (this._tokenUnitScreen && this._tokenUnitScreen()) || cs;
    const seg = (px, py, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy; const u = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0; return Math.hypot(px - ax - u * dx, py - ay - u * dy); };
    return (this._tokens || []).some(t => {
      if (!t || t.x == null || t.dead || !(typeof sktPlayerMayMoveToken === 'function' && sktPlayerMayMoveToken(t))) return false;
      const reach = Math.max(1, +t.size || 1) * unit / 2 + cs * 1.05;
      for (let i = 0; i + 3 < d.pts.length; i += 2) if (seg(t.x, t.y, +d.pts[i], +d.pts[i + 1], +d.pts[i + 2], +d.pts[i + 3]) <= reach) return true;
      return false;
    });
  },
  // ─── One map mode at a time ────────────────────────────────────────────────
  // Placing creatures, removing walls in a box, moving a wall or light,
  // finding walls: each listens on the map and the document until done. A
  // second one started left the first listening too (one click placed both
  // groups), a redraw wiped its hint but left it armed (the next click
  // teleported them, and was eaten), and closing the map left its Escape
  // swallowing the next one anywhere. Now: starting one ends the last, a
  // redraw puts its hint back, closing the map ends it.
  _modeStart(end, hint){ this._endMode(); this._modeEnd = end; this._modeHint = hint || null; },
  _modeDone(end){ if (this._modeEnd === end){ this._modeEnd = null; this._modeHint = null; } },
  _endMode(){ const f = this._modeEnd; this._modeEnd = null; this._modeHint = null; if (f) try { f(); } catch(e){ console.warn('[SKT] map mode', e); } },
  // A tip shown once on this device (localStorage), the first time it's
  // wanted — what a gesture does, where nothing on screen says so.
  _tipOnce(key, text){
    const k = 'skt-tip-' + key + '-v1';
    try { if (localStorage.getItem(k)) return false; localStorage.setItem(k, '1'); } catch(e){ return false; }
    if (typeof showToast === 'function') showToast(text, { aside: true });
    return true;
  },
  // The grid back to 0,0: undoable (the map's own history keeps its tokens,
  // fog and drawings, not where the grid lies — a map lined up by hand was
  // lined up again by hand).
  _resetAlign(){
    const ox = this._gridOffsetX || 0, oy = this._gridOffsetY || 0;
    const put = (x, y) => { this._gridOffsetX = x; this._gridOffsetY = y; this._alignFirstClick = null; this._saveSettling(); this._render(); };
    put(0, 0);
    if ((ox || oy) && typeof sktUndoRecordCustom === 'function') sktUndoRecordCustom('Reset the grid alignment', () => put(ox, oy), () => put(0, 0));
  },
  // The menu of the door whose handle is under the screen point (cx, cy):
  // open or close, lock or unlock, make it a wall, remove it. The DM's
  // (a player's right-click or hold stays a ping). → whether there was one.
  _doorMenuAt(cx, cy){
    if (document.body.classList.contains('player-mode') || this._wallFind || this._wallErasing || this._movingEntry) return false;
    const st = this._body && this._body.querySelector('#map-stage'); if (!st) return false;
    const p = this._stagePoint(cx, cy, st), d = p && this._doorAt(p.x, p.y);
    if (!d) return false;
    this._fixtureMenu(d, cx, cy, p.x, p.y);
    return true;
  },
  // A tap on the map with no tool up. Only a door's handle answers it.
  _tapMap(x, y, cx, cy){
    if (this._groupPick){ this._endMode(); return true; }
    if (this._group && this._group.size) this._groupClear();
    const nt = this._noteAt(x, y);
    if (nt){ this._showNoteCard(nt, cx, cy); return true; }
    const d = this._doorAt(x, y); if (!d) return false;
    if (document.body.classList.contains('player-mode')){
      if (d.locked){ if (typeof showToast === 'function') showToast('The door is locked.'); return true; }
      if (!this._reachesDoor(d)){ if (typeof showToast === 'function') showToast('Get next to the door to ' + (d.open ? 'close' : 'open') + ' it.'); return true; }
    }
    if (d.open) delete d.open; else { d.open = true; delete d.locked; }
    this._saveMap(); this._render();
    return true;
  },
  _terrainMenu(r, cx, cy, x, y){
    const items = [
      { label: '✥ Move this difficult terrain', onClick: () => this._moveEntry(r, x, y) },
      { label: '✕ Remove this difficult terrain', onClick: () => { this._drawings = this._drawings.filter(s => s !== r); this._saveMap(); this._renderAreas(); } },
      { label: '✕ Remove all difficult terrain', onClick: () => { this._drawings = this._drawings.filter(s => !(s && s.k === 'tpl' && s.shape === 'terrain')); this._saveMap(); this._renderAreas(); } },
    ];
    if (typeof showContextMenu === 'function') showContextMenu(cx, cy, items);
  },
  // The fighters an area holds: its tokens, matched to the fight by cid or by
  // name like the rest of the map. Its menu and the save dialog's "In the …"
  // buttons both ask this.
  // (By _combatantFor: a marker put down by hand with a fighter's name — an
  // Ogre beside the Ogre in the fight — isn't that fighter, who may be
  // standing outside the area. Each fighter once.)
  _areaTargets(t){
    return [...new Set(this._tokensInArea(t).map(tok => {
      const c = this._combatantFor(tok);
      return c ? c.id : null;
    }).filter(Boolean))];
  },
  _areaMenu(t, cx, cy, x, y){
    const isPlayer = document.body.classList.contains('player-mode');
    const items = [];
    if (!isPlayer && panelDefs.combat && typeof panelDefs.combat.openAreaSave === 'function'){
      const ids = this._areaTargets(t);
      items.push({ label: '💥 Roll saves for the ' + ids.length + ' creature' + (ids.length === 1 ? '' : 's') + ' inside', disabled: !ids.length,
        onClick: () => panelDefs.combat.openAreaSave({ targets: ids, name: this._areaName(t) }) });
    }
    // (An emanation goes where its creature goes.)
    if (t.shape !== 'aura') items.push({ label: '✥ Move this area', onClick: () => this._moveEntry(t, x, y) });
    const o = this._auraTok(t);
    if (o){
      const nm = o.tok.label || 'the creature';
      items.push({ label: t.self ? '◌ Leave ' + nm + ' out of it' : '◉ Count ' + nm + ' in it too', onClick: () => {
        if (t.self) delete t.self; else t.self = true;
        this._saveMap(); this._renderAreas();
      }});
    }
    if (t.shape !== 'darkness') items.push({ label: 'Spreads around corners', checked: !!t.round, onClick: () => {
      if (t.round) delete t.round; else t.round = true;
      this._saveMap(); this._renderAreas();
    }});
    if (t.shape === 'circle' || t.shape === 'cyl') items.push({ label: 'Fog: nobody sees through it', checked: !!t.fog, onClick: () => {
      if (t.fog) delete t.fog; else t.fog = true;
      this._saveMap(); this._render();
    }});
    if (/^(circle|cyl|cube)$/.test(t.shape)) items.push({ label: 'Difficult terrain', checked: !!t.rough, onClick: () => {
      if (t.rough) delete t.rough; else t.rough = 'all';
      this._saveMap(); this._renderAreas();
    }});
    if (!isPlayer) items.push({ label: t.dm ? '👁 Show it to the players' : '🙈 Hide it from the players', onClick: () => {
      if (t.dm) delete t.dm; else t.dm = true;
      this._saveMap(); this._renderAreas();
    }});
    items.push({ label: '✕ Remove this area', onClick: () => {
      this._drawings = this._drawings.filter(s => s !== t && !(s && s.k === 'tpl' && s.id === t.id));
      this._saveMap(); this._renderAreas();
    }});
    if (!isPlayer) items.push({ label: '✕ Remove all areas', onClick: () => {
      this._drawings = this._drawings.filter(s => !(s && s.k === 'tpl' && !this._isFixture(s)));
      this._saveMap(); this._render();
    }});
    if (typeof showContextMenu === 'function') showContextMenu(cx, cy, items);
  },

  // "Move" from an area's menu — or a wall's, a light's, a stretch of rough
  // ground's: it goes where the next press lands, following the pointer (or
  // the finger dragged from there) until it's let go. A drag with the Area
  // tool already moved a spell's area, but only from bare ground inside it:
  // a Fireball dropped on a knot of goblins was mostly goblin, and a press on
  // one starts a new area, so the menu (which offered only Remove) was all
  // anyone found. (x, y): where it was pressed to open the menu; that spot of
  // it stays under the pointer.
  _moveEntry(t, x, y){
    const b = this._body; if (!b || !t || x == null) return;
    const stage = b.querySelector('#map-stage'); if (!stage) return;
    const orig = JSON.parse(JSON.stringify(t));
    b.querySelector('.map-place-hint')?.remove();
    const what = t.shape === 'wall' ? (t.door ? 'door' : 'wall') : t.shape === 'lamp' ? 'light' : t.shape === 'terrain' ? 'difficult terrain' : t.shape === 'note' ? 'note' : 'area';
    const tap = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
    const hint = document.createElement('div');
    hint.className = 'map-place-hint';
    hint.innerHTML = '<span>' + (tap ? 'Tap' : 'Click') + ' where the ' + what + ' goes</span><button class="btn small" data-move-cancel>Cancel</button>';
    (b.querySelector('.bm-main') || b).appendChild(hint);
    this._movingEntry = t;
    let down = false;
    const follow = (ex, ey) => {
      const q = this._stagePoint(ex, ey, stage); if (!q) return;
      this._shiftEntry(t, orig, x, y, q.x - x, q.y - y);
      this._renderAreas();
    };
    const onMove = e => {
      const p = e.touches ? e.touches[0] : e; if (!p) return;
      if (e.touches && !down) return;
      if (down && e.cancelable) e.preventDefault();
      follow(p.clientX, p.clientY);
    };
    const onUp = () => { if (down) done(true); };
    const onKey = e => { if (e.key === 'Escape'){ e.preventDefault(); e.stopPropagation(); done(false); } };
    const onDown = e => {
      if (e.touches && e.touches.length > 1) return;   // a pinch still zooms
      if (e.target.closest && e.target.closest('[data-move-cancel]')){ e.preventDefault(); e.stopPropagation(); done(false); return; }
      if (!stage.contains(e.target)){ done(false); return; }   // the toolbar, a panel: put it back
      e.preventDefault(); e.stopPropagation();
      const p = e.touches ? e.touches[0] : e;
      down = true;
      follow(p.clientX, p.clientY);
    };
    const done = keep => {
      this._modeDone(done);
      this._movingEntry = null;
      hint.remove();
      b.removeEventListener('mousedown', onDown, true);
      b.removeEventListener('touchstart', onDown, true);
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('touchmove', onMove);
      document.removeEventListener('mouseup', onUp);
      document.removeEventListener('touchend', onUp);
      document.removeEventListener('touchcancel', onUp);
      document.removeEventListener('keydown', onKey, true);
      if (!keep){ Object.keys(t).forEach(k => delete t[k]); Object.assign(t, orig); }
      else this._saveMap();
      this._renderAreas();
    };
    this._modeStart(done, hint);
    b.addEventListener('mousedown', onDown, true);
    b.addEventListener('touchstart', onDown, { capture: true, passive: false });
    document.addEventListener('mousemove', onMove);
    document.addEventListener('touchmove', onMove, { passive: false });
    document.addEventListener('mouseup', onUp);
    document.addEventListener('touchend', onUp);
    document.addEventListener('touchcancel', onUp);
    document.addEventListener('keydown', onKey, true);
  },
  // An entry moved by (dx, dy) from where it was (o), pressed at (ax, ay):
  // a spell's area or a light by its point of origin, snapped as when laid;
  // a wall whole; rough ground by whole squares, or on a hex map hex by hex.
  _shiftEntry(t, o, ax, ay, dx, dy){
    if (t.shape === 'note'){ t.x = o.x + dx; t.y = o.y + dy; return; }   // where it's put, not on a grid corner
    if (t.shape === 'wall' && Array.isArray(o.pts)){
      const s = this._areaSnap(o.pts[0] + dx, o.pts[1] + dy), ex = s.x - o.pts[0], ey = s.y - o.pts[1];
      t.pts = o.pts.map((v, i) => v + (i % 2 ? ey : ex));
      return;
    }
    if (t.shape === 'terrain'){
      const cs = this._csScreen() || 50;
      let ex = Math.round(dx / cs) * cs, ey = Math.round(dy / cs) * cs;
      if (Array.isArray(o.hexes)){
        // Hexes in odd-q rows (odd columns half a hex lower) move as cube
        // coordinates do, or a shift across an odd column would zig-zag them.
        const off = this._gridOffPx(), h0 = sktHexAt(ax, ay, cs, off.x, off.y), h1 = sktHexAt(ax + dx, ay + dy, cs, off.x, off.y);
        const cube = (q, r) => [q, r - (q - (q & 1)) / 2];
        const c0 = cube(h0.q, h0.r), c1 = cube(h1.q, h1.r), dq = c1[0] - c0[0], dz = c1[1] - c0[1];
        t.hexes = o.hexes.map(c => { const k = cube(c[0], c[1]), q = k[0] + dq; return [q, k[1] + dz + (q - (q & 1)) / 2]; });
        const p0 = this._hexAtQR(h0.q, h0.r), p1 = this._hexAtQR(h1.q, h1.r);
        ex = p1[0] - p0[0]; ey = p1[1] - p0[1];
      }
      t.x = o.x + ex; t.y = o.y + ey; t.x2 = o.x2 + ex; t.y2 = o.y2 + ey;
      return;
    }
    const s = this._areaSnapFor(t, o.x + dx, o.y + dy);
    t.x = s.x; t.y = s.y;
  },

  _counterScaleLabels(vs, zooming){
    const b = this._body; if (!b) return;
    const bg = this._bgMapScale || 1;
    b.querySelectorAll('.map-token-name').forEach(el => {
      el.style.fontSize = Math.max(11 / vs, 10 * bg).toFixed(1) + 'px';
    });
    b.querySelectorAll('.map-token-conds').forEach(el => {
      el.style.fontSize = (0.8 * Math.max(11 / vs, 10 * bg)).toFixed(1) + 'px';
    });
    b.querySelectorAll('.map-token').forEach(el => {
      const t = this._tokens.find(x => x.id === el.dataset.tid); if (!t) return;
      const iconSource = this._tokenFace(t);
      const isImgIcon = typeof iconSource === 'string' && (iconSource.startsWith('data:image/') || iconSource.startsWith('img/') || /^https?:\/\//.test(iconSource));
      const isSvgIcon = typeof iconSource === 'string' && iconSource.startsWith('<svg');
      if (!(!!iconSource && !isImgIcon && !isSvgIcon)) return;   // glyph icons only
      const dim = ((t.size || 1) * this._tokenUnit() - 4) * bg;
      el.style.fontSize = Math.max(14 / vs, dim * 0.6).toFixed(1) + 'px';
    });
    // While a zoom moves (the wheel, a pinch), the names find their places
    // once it settles: placing them reads every name's size and compares
    // each with every other — 16 ms a step on a phone (measured), and a
    // pinch fires several a frame.
    clearTimeout(this._namesT);
    if (zooming) this._namesT = setTimeout(() => { if (this._body) this._fitTokenNames(); }, 160);
    else this._fitTokenNames();
  },

  // A device still running the OLD code writes _bgMapScale when it zooms, and
  // pushes it together with the tokens it rescaled — so the payload is
  // internally consistent and accepting it can't corrupt anything. But the
  // effective scale here would visibly lurch. Absorb the world-scale change
  // into this device's view scale so the on-screen size is unchanged.
  // Also covers a saved-map restore that lands on the same map path.
  _absorbWorldScaleChange(oldBg, newBg){
    if (!oldBg || !newBg || oldBg === newBg) return;
    const eff = (this._viewScale || 1) * oldBg;   // on-screen size to preserve
    this._viewScale = this._clampView(eff / newBg);
  },

  // Fit-to-view — now a per-device operation. Computes the effective on-screen
  // scale that fits this viewport, then divides out the frozen world scale to
  // get THIS device's view multiplier. Writes nothing synced: fitting on a
  // phone must not move anyone else's view.
  _fitMapToView(){
    if (!_mapBgImage || !this._bgMapNaturalW) return;
    const scrollEl = this._body?.querySelector('#map-scroll');
    if (!scrollEl) return;
    const vw = scrollEl.clientWidth - 4;   // small margin so edges aren't flush
    const vh = scrollEl.clientHeight - 4;
    if (vw <= 0 || vh <= 0) return;
    // Fit the GRID extent, not the raw image. _cols/_rows round UP to whole
    // cells, so the stage is up to a cell wider/taller than the art — and the
    // stage is what gets laid out. Fitting the image instead (what this used
    // to do) left the last row overflowing, which raised a scrollbar, which
    // shrank clientHeight, which meant "Fit" reliably failed to fit.
    // …the grid of THIS picture: fitted to the cells it had, a map just
    // swapped was framed for the one before (the Elfsong Tavern's 37×25
    // squares for Baldur's Gate's 16×10 — drawn at a third of the window).
    this._fitGridToBg();
    // (turned a quarter, the map on screen is as tall as it was wide)
    const q = this._rotQuarter();
    const gw = (q ? this._rows : this._cols) * this._cellSize, gh = (q ? this._cols : this._rows) * this._cellSize;
    if (!gw || !gh) return;
    // Displayed size is grid × bgMapScale × viewScale (_applyBg/_setupMap
    // apply the first, the CSS transform the second), so viewScale = eff / bg.
    const eff = Math.max(0.1, Math.min(this._maxEff(), Math.min(vw / gw, vh / gh)));
    this._isFitted = true; // panel resize will re-fit until the user manually zooms
    this._pendingRefit = false;
    this._applyViewScale(eff / (this._bgMapScale || 1));
    // All of it is in view now: a scroll left from before (zoomed in, at the
    // far corner) hid a strip of it.
    scrollEl.scrollLeft = 0; scrollEl.scrollTop = 0;
    this._saveViewState();
  },

  // BroadcastChannel — lets a player view tab receive live updates from the
  // DM tab in the same browser. Faster than the Firebase localStorage path
  // (which only fires on _saveMap, i.e. fog mouseup), so fog reveals while
  // dragging show up frame-by-frame in the player view.
  _bc: null,
  _startBroadcast(){
    try{
      this._bc=new BroadcastChannel('skt-battlemap');
      const isPlayer = document.body.classList.contains('player-mode');
      // Every device subscribes to the cross-device live-stroke channel, so a
      // stroke in progress shows up as it is drawn. Same-browser tabs already
      // get that from the BroadcastChannel above; this matters across devices.
      //
      // This used to be players only, on the reasoning that "only the DM
      // draws". Players draw now — there is a draw bar in their shell and the
      // sync layer explicitly permits them the drawings node — so the DM was
      // the one person at the table who could not see a stroke being made.
      if (window.realtimeLive){
        try { if (this._unsubLive) this._unsubLive(); } catch(e){}
        // Each page's own channel (see _broadcastStrokeTick), one preview per
        // person drawing; our own channel is skipped, since Firebase echoes a
        // write back to whoever made it and a preview over the line we are
        // drawing would double it. The old shared channel is still heard, for
        // a phone that has not reloaded since the change.
        const unLegacy = window.realtimeLive.listen('skt_battlemap_live_v1', (val) => {
          if (this._drawingNow) return;
          if (!val || !val.stroke){ this._clearPreviewStroke('legacy'); return; }
          this._applyPreviewStroke(val.stroke, 'legacy');
        });
        const onLive = all => {
          clearTimeout(this._liveQuiet);
          const mine = this._liveChanName ? this._liveChanName.slice('stroke_'.length) : null;
          const next = {};
          Object.keys(all || {}).forEach(k => {
            if (k === mine || window.realtimeLive.isStale(all[k])) return;
            const s = this._liveToStroke(all[k]); if (s) next['live:' + k] = s;
          });
          const prev = this._previews || {};
          Object.keys(prev).forEach(k => { if (!k.startsWith('live:')) next[k] = prev[k]; });
          this._previews = next;
          // A finished stroke whose channel is not cleared yet is already drawn.
          this._dropCommittedPreviews();
          this._renderPreview();
          // A sender that went quiet without clearing (phone locked mid-line):
          // look again once its entry has gone stale.
          if (Object.keys(next).some(k => k.startsWith('live:'))) this._liveQuiet = setTimeout(() => onLive(this._liveAll), window.realtimeLive.LIVE_STALE_MS + 500);
        };
        const unPrefix = window.realtimeLive.watchPrefix('stroke_', all => { this._liveAll = all; onLive(all); });
        // Pings from other screens: each device's own channel, shown once
        // each (n), and not one that's old by the time it's heard (a page
        // just opened shouldn't flash a ping from a minute ago).
        const seenPing = this._seenPing || (this._seenPing = {});
        const unPing = window.realtimeLive.watchPrefix('ping_', all => {
          Object.keys(all || {}).forEach(k => {
            const v = all[k];
            if (!v || k === this._pingDev() || seenPing[k] === v.n) return;
            seenPing[k] = v.n;
            if (typeof v.ts === 'number' && window.realtimeLive.serverNow() - v.ts > 4000) return;
            this._showPing(+v.x, +v.y, v.c, v.by);
          });
        });
        // Rulers from other screens (see _rulerSend): ours skipped, and one
        // a minute old by the time it's heard left out.
        const unRuler = window.realtimeLive.watchPrefix('ruler_', all => {
          const R = this._remoteRulers || (this._remoteRulers = {}), me = this._pingDev();
          all = all || {};
          Object.keys(R).forEach(k => { if (k !== me && !all[k]) delete R[k]; });
          Object.keys(all).forEach(k => {
            const v = all[k]; if (k === me || !v) return;
            if (typeof v.ts === 'number' && window.realtimeLive.serverNow() - v.ts > 60000){ delete R[k]; return; }
            if (!R[k] || R[k].ts !== v.ts){ this._showRemoteRuler(k, v); if (R[k]) R[k].ts = v.ts; }
          });
          this._drawRemoteRulers();
        });
        this._unsubLive = () => { try { unLegacy(); } catch(e){} try { unPrefix && unPrefix(); } catch(e){} try { unPing && unPing(); } catch(e){} try { unRuler && unRuler(); } catch(e){} clearTimeout(this._liveQuiet); };
      }
      // Token movement streams to EVERY device, both roles. Strokes only ever
      // travelled DM to player because only the DM draws; a token can be
      // dragged by either, and a DM watching a player reposition themselves is
      // as useful as the reverse. Firebase does echo a write back to its
      // sender, so a tick naming a token we are currently dragging is dropped
      // by _applyLiveToken's own _drag guard.
      if (window.realtimeLive){
        try { if (this._unsubTok) this._unsubTok(); } catch(e){}
        this._unsubTok = window.realtimeLive.listen(this._LIVE_TOKEN_PATH, (val, meta) => {
          // A dragger that vanished mid-drag left the token wherever the last
          // tick put it. Redraw from saved state. Not on a NORMAL end: the
          // real position is still ~300ms away and the token would jump back.
          if (!val && meta && meta.stale){ if (!this._drag && this._body) this._renderTokens(); return; }
          if (!val || val.id == null) return;
          this._applyLiveToken(val.id, val.x, val.y);
        });
      }
      this._bc.onmessage = ev => {
        const msg = ev.data; if (!msg) return;
        if (msg.kind === 'ping'){ this._showPing(+msg.x, +msg.y, msg.c, msg.by); return; }
        if (msg.kind === 'ruler'){ this._showRemoteRuler(String(msg.dev || 'tab'), msg.v); return; }
        if (!isPlayer){
          // The DM tab used to drop EVERY inbound message, on the stated
          // grounds that it was ignoring its own echoes. It has none to
          // ignore: BroadcastChannel never delivers a message back to the
          // context that posted it. What the guard actually blocked was other
          // tabs — so a player drawing in a second tab of the same browser
          // never reached the DM window, and only turned up later via the
          // Firebase round trip, or not at all when offline.
          //
          // Take exactly two things from a player: pencil annotations, and
          // where an EXISTING token sits. A player's payload carries the whole
          // map state, and applying all of it would let a stale player tab push
          // its fog, its map, or a deleted token back over the DM's.
          //
          // Taking drawings alone was worse than incomplete, because the
          // _saveMap() below broadcasts the DM's FULL state straight back. A
          // player who dragged a token saw it snap home ~200ms later: the move
          // wasn't merely dropped, the echo actively undid it, on this device
          // and on every other one the DM then pushed to.
          //
          // Last-write-wins, as everywhere else on this map: if the DM moves
          // the same token in the same instant, whichever lands second wins.
          // Live ticks first: they carry no state, only where a token is at
          // this instant, so the role gate below — which exists to stop a
          // stale player payload overwriting fog or the map — does not apply.
          if (msg.kind === 'tokenTick'){ this._applyLiveToken(msg.id, msg.x, msg.y); return; }
          if (msg.kind === 'tokenEnd'){ this._liveTok = null; return; }
          if (msg.kind === 'strokeTick' || msg.kind === 'strokeEnd') return;
          if (msg.role !== 'player') return;
          let touched = false;
          if (Array.isArray(msg.drawings)){
            this._drawings = msg.drawings;
            this._dropCommittedPreviews();
            this._renderPreview();
            touched = true;
          }
          if (this._mergeTokenPositions(msg.tokens)){
            this._renderTokens();
            touched = true;
          }
          // Persist so it reaches Firebase and every other device — without
          // this the DM would see the change but never pass it on.
          if (touched) this._saveMap();
          return;
        }
        // Live-drawing messages — applied to a transient preview that doesn't
        // touch _drawings. Once the DM finishes the stroke, a full state push
        // arrives (with the stroke now in _drawings) and the preview is
        // cleared.
        if (msg.kind === 'strokeTick'){ this._applyPreviewStroke(msg.stroke, 'tab'); return; }
        if (msg.kind === 'strokeEnd'){ this._clearPreviewStroke('tab'); return; }
        if (msg.kind === 'tokenTick'){ this._applyLiveToken(msg.id, msg.x, msg.y); return; }
        if (msg.kind === 'tokenEnd'){ this._liveTok = null; return; }   // the real position follows
        // Everything else is a full state snapshot. Hand it to the one
        // applier so this route can't drift from the Firebase one again.
        this.applyMapState(msg, { source: 'bc' });
      };
    }catch(e){}
  },

  // Merge ONLY x/y, matched by token id, from a payload we don't fully trust.
  // Unknown ids are dropped, so this can never add a token; tokens absent from
  // the payload are left alone, so it can never remove one; and no other field
  // is read, so a stale sender can't rename, resize, revive or recolour
  // anything. That is what makes it safe to accept from a player when
  // applyMapState (which takes the lot) is not.
  //
  // Returns whether anything actually moved, so the caller can skip a
  // re-render and a sync push for a payload that changed nothing — every
  // player broadcast carries tokens, most of them identical.
  _mergeTokenPositions(incoming){
    if (!Array.isArray(incoming) || !Array.isArray(this._tokens)) return false;
    // Mid-drag, skip entirely. Same reasoning as applyMapState's guard: the
    // DM's own drag is authoritative until mouseup, and rewriting coordinates
    // underneath it would fight the pointer.
    if (this._drag) return false;
    const byId = new Map();
    incoming.forEach(t => { if (t && t.id != null) byId.set(t.id, t); });
    let moved = false;
    const turnWas = this._turnTokAt();
    this._tokens.forEach(t => {
      const src = (t && t.id != null) ? byId.get(t.id) : null;
      if (!src) return;
      const was = moved;
      if (typeof src.x === 'number' && src.x !== t.x){ t.x = src.x; moved = true; }
      if (typeof src.y === 'number' && src.y !== t.y){ t.y = src.y; moved = true; }
      // The feet walked come with the move that walked them (as on Firebase).
      if (moved && !was){
        if (src.mv && typeof src.mv === 'object') t.mv = src.mv; else delete t.mv;
        if (src.mvBack && typeof src.mvBack === 'object') t.mvBack = src.mvBack; else delete t.mvBack;
      }
    });
    if (moved) this._turnTokMoved(turnWas);
    return moved;
  },

  // ─── The single way an incoming map update is applied ──────────────────────
  // Every live update arrives on one of three routes: the DM's own window, a
  // same-browser BroadcastChannel message, or a cross-device Firebase apply.
  // Those used to be three separate blocks doing the same job, and they drifted
  // apart repeatedly — a repaint missing from one, a geometry check present in
  // one and not the other, an inbound guard that silently blocked a whole role.
  // Three bugs in one session all had the shape "make path B do what path A
  // already does". This is now the one place that knows how to take a map
  // snapshot and put it on screen; the transports only decide WHAT to hand it.
  //
  // `src` is a plain object using the same field names the stored map JSON and
  // the broadcast payload both already use, so either can be passed unchanged.
  // True while this device is in the middle of changing the map: dragging a
  // token, drawing a stroke, erasing, or painting fog. Applying a remote snapshot then
  // replaces the very array or set the gesture is writing into, and the
  // gesture is lost when it ends. The sync layer holds incoming snapshots
  // while this is true and applies them the moment it is not.
  // The Turn View's token drag counts: it moves this panel's tokens too.
  _gestureBusy(){
    const tv = (typeof panelDefs !== 'undefined') && panelDefs.turnview;
    return !!(this._drag || this._drawingNow || this._isPainting || this._erasingNow || this._areaDragging || (tv && tv._body && tv._drag));
  },

  applyMapState(src, opts){
    if (!src || !this._body) return;
    opts = opts || {};
    // A token drag is in flight — replacing _tokens and re-rendering now would
    // destroy the dragged element and orphan the drag's object, so the move
    // would be silently discarded on mouseup. The map is last-write-wins and
    // the drag-end _saveMap() makes this device canonical moments later. This
    // guard existed only on the Firebase route; BroadcastChannel could still
    // yank the map out from under a drag. A stroke or a fog brush has the same
    // problem (the in-progress stroke lives in the array being replaced), so
    // the guard covers every gesture. Firebase's held snapshot reconciles.
    if (this._gestureBusy()) return;

    const prevPath = this._bgMapPath || null;
    const nextPath = src.bgMapPath !== undefined ? (src.bgMapPath || null) : prevPath;
    // Everything that determines the STAGE's pixel size. Only _setupMap resizes
    // the stage and re-tiles the background, so any change here has to fall
    // through to a full _render() rather than the cheap repaint.
    // (and the floor's name, which the footer shows)
    const struct = () => [this._cols, this._rows, this._cellSize, this._gridType,
      this._bgMapScale, this._mapRotation, this._gridOffsetX, this._gridOffsetY, this._floorName || '', this._exploreEpoch || 0].join('|');
    const structBefore = struct();

    const turnWas = src.tokens ? this._turnTokAt() : null;
    if (src.tokens)   this._tokens   = src.tokens;
    if (src.cellSize) this._cellSize = src.cellSize;
    if (src.cols)     this._cols     = src.cols;
    if (src.rows)     this._rows     = src.rows;
    if (src.bgColor)  this._bgColor  = src.bgColor;
    // showGrid fallback keeps legacy payloads (written before gridType existed)
    // readable.
    this._gridType = src.gridType || (src.showGrid !== false ? 'square' : 'none');
    this._showGrid = this._gridType !== 'none';
    this._fog        = src.fog ? new Set(src.fog) : null;
    if (Array.isArray(src.drawings))   this._drawings   = src.drawings;
    if (Array.isArray(src.fogStrokes)) this._fogStrokes = src.fogStrokes;
    if (src.gridOffsetX != null) this._gridOffsetX = src.gridOffsetX;
    if (src.gridOffsetY != null) this._gridOffsetY = src.gridOffsetY;
    if (src.bgMapScale  != null){
      // Same map, different world scale — an old-code tab zooming, or a
      // saved-map restore. Absorb it into this device's view scale so the
      // on-screen size doesn't lurch. A genuine map change re-fits below.
      if (nextPath === prevPath) this._absorbWorldScaleChange?.(this._bgMapScale || 1, src.bgMapScale);
      this._bgMapScale = src.bgMapScale;
      this._lastTokenScale = src.bgMapScale;
    }
    if (src.mapRotation != null) this._mapRotation = src.mapRotation;
    if ('floorName' in src) this._floorName = src.floorName || null;
    if ('exploreEpoch' in src) this._exploreEpoch = src.exploreEpoch || 0;
    if ('bgMapSize' in src) this._bgMapSize = src.bgMapSize || null;
    if (src.gridOpacity != null) this._gridOpacity = src.gridOpacity;
    if ('gridColor' in src) this._gridColor = src.gridColor || null;
    if (src.gridWidth   != null) this._gridWidth   = src.gridWidth;
    // The scale and the diagonal rule are the table's: a phone's ruler counts
    // the way the DM's does.
    if (+src.ftPerCell > 0) this._ftPerCell = +src.ftPerCell;
    if (src.diagRule) this._diagRule = src.diagRule;
    // The rest of what _saveMap keeps: the fog's softness, snapping, and
    // which tokens and names show. They reached a player's map only when it
    // was reloaded (mount reads them), never as they changed, and an undo
    // of one changed nothing on screen.
    const looks = () => [this._fogHardness, this._snapToGrid, this._tokensVisible, this._namesVisible, this._pcsVisible, this._npcsVisible, this._light].join('|');
    const looksBefore = looks();
    if (src.fogHardness != null) this._fogHardness = +src.fogHardness;
    if ('light' in src) this._light = src.light || 'bright';
    if ('snapToGrid' in src) this._snapToGrid = !!src.snapToGrid;
    if ('tokensVisible' in src) this._tokensVisible = src.tokensVisible !== false;
    if ('namesVisible' in src)  this._namesVisible  = src.namesVisible  !== false;
    if ('pcsVisible' in src)    this._pcsVisible    = src.pcsVisible    !== false;
    if ('npcsVisible' in src)   this._npcsVisible   = src.npcsVisible   !== false;
    const looksChanged = looks() !== looksBefore;
    if (nextPath !== prevPath) this._swapSeq++;
    this._bgMapPath = nextPath;

    this._turnTokMoved(turnWas);
    // Three tiers, most expensive first. Only the last one is common.
    if (nextPath && (nextPath !== prevPath || !this._bgMapNaturalW)){
      // A different map, or one whose image this device hasn't loaded yet.
      // autoFit only when the map actually changed, so each device re-fits to
      // its own screen rather than inheriting the sender's zoom.
      // _loadBgFromPath renders on image load.
      this._loadBgFromPath?.(nextPath, nextPath !== prevPath, /*fromSync=*/true);
      return;
    }
    if (struct() !== structBefore || (!nextPath && prevPath) || looksChanged){
      // Stage geometry moved, or the map was cleared — the canvases have to be
      // rebuilt. Re-baseline undo too: the stack would otherwise describe a
      // history that no longer matches shared state.
      if (!nextPath && prevPath) _mapBgImage = null;
      this._resetUndoBaseline?.();
      this._render();
      return;
    }
    // The common case by far: a token moved or fog changed. Repaint the canvas
    // layers only, no innerHTML teardown.
    this._repaintRemote({ drawings: Array.isArray(src.drawings), tokens: src.tokens });
  },

  // Repaint the canvas layers for an incoming REMOTE update, without the
  // innerHTML teardown a full _render() does.
  //
  // Shared by both live paths on purpose. The same-browser BroadcastChannel
  // handler has always used this cheap path; the cross-device Firebase apply
  // in realtime.js used to call _render() for the identical events — a full
  // rebuild of the toolbar, sidebar, stage and every token node, measured at
  // ~10ms here and several times that on a phone. Players on their own
  // devices were paying 10x what a player in a second tab paid, for the same
  // fog reveal. Callers must still fall back to _render() when the map's
  // GEOMETRY changes (cols/rows/cellSize/scale/rotation), since that resizes
  // the stage and the canvases.
  // Remote wrapper: a change arriving from another device invalidates the
  // undo history (see _resetUndoBaseline) before the same painting runs.
  // Undo/redo call _repaintLayers directly — going through here would make
  // undo erase its own stack, which is exactly the bug this split fixes.
  _repaintRemote(opts){
    if (!this._body) return;
    this._resetUndoBaseline();
    this._repaintLayers(opts);
  },

  _repaintLayers(opts){
    const b = this._body; if (!b) return;
    opts = opts || {};
    // Redraw the grid canvas so gridType changes (square/hex/none) reflect
    // without waiting for a full re-render.
    const gridC = b.querySelector('#map-canvas');
    if (gridC) this._drawGrid(gridC, this._csScreen());
    this._drawFog();
    if (opts.drawings){
      // A stroke now committed → drop its live preview, and only its: someone
      // else may still be mid-line. Then redraw from canonical state.
      this._dropCommittedPreviews();
      this._renderPreview();
    }
    // Only re-render tokens when the token payload ACTUALLY changed. DM
    // fog-paint broadcasts the entire state every tick, so during a stroke
    // the token array is identical hundreds of times in a row. Re-rendering
    // each time = remove+recreate every token DOM element = paint storm and
    // visible flicker. A cheap JSON hash skips the work entirely.
    const tokenHash = opts.tokens ? JSON.stringify(opts.tokens) : '';
    if (tokenHash !== this._lastTokenHash){
      this._lastTokenHash = tokenHash;
      this._renderTokens();
      // A map arriving from another device or another tab has to reach the
      // other panels too — this path does not go through _saveMap.
      this._notifyMapChanged();
    }
  },
  _stopBroadcast(){
    try { this._rulerSend(null); } catch(e){}   // our ruler off the other screens
    try { this._bc?.close(); } catch(e){}
    try { if (this._unsubLive) this._unsubLive(); } catch(e){}
    try { if (this._unsubTok) this._unsubTok(); } catch(e){}
    this._unsubLive = null; this._unsubTok = null;
  },

  // Tiny circular marker shown at the first click during grid-align mode so
  // the user can see what they anchored to before placing the second click.
  _showAlignMarker(x, y){
    const stage = this._body?.querySelector('#map-stage'); if (!stage) return;
    this._removeAlignMarker();
    const m = document.createElement('div');
    m.id = 'align-marker';
    m.style.cssText = 'position:absolute;left:'+x+'px;top:'+y+'px;width:14px;height:14px;'
      + 'border:2px solid var(--accent);border-radius:50%;background:rgba(212,165,116,.25);'
      + 'transform:translate(-50%,-50%);z-index:25;pointer-events:none;'
      + 'box-shadow:0 0 8px rgba(212,165,116,.6)';
    stage.appendChild(m);
  },
  _removeAlignMarker(){
    const m = this._body?.querySelector('#align-marker');
    if (m) m.remove();
  },

  _broadcast(){
    try{
      if(!this._bc)return;
      const fogArr=this._fog?Array.from(this._fog):null;
      this._bc.postMessage({
        tokens:this._tokens, cellSize:this._cellSize,
        cols:this._cols, rows:this._rows,
        bgColor:this._bgColor, fog:fogArr,
        gridType: this._gridType || 'square',
        gridOffsetX: this._gridOffsetX || 0,
        gridOffsetY: this._gridOffsetY || 0,
        bgMapScale: this._bgMapScale || 1,
        bgMapSize: this._bgMapSize || null,
        mapRotation: this._mapRotation || 0,
        // Grid look is shared state — the DM dials in opacity/width and the
        // player view renders the same grid.
        gridOpacity: this._gridOpacity != null ? this._gridOpacity : 60,
        gridColor: this._gridColor || null,
        gridWidth: this._gridWidth || 1,
        ftPerCell: this._ftPerCell || 5,
        diagRule: this._diagRule || 'five',
        bgImageData: _mapBgImage?'present':null,
        bgMapPath: this._bgMapPath,
        // Pencil annotations — players see strokes as the DM commits them
        // (mouseup) and as the eraser removes them.
        drawings: this._drawings || [],
        // Free-mode fog strokes (pixel-level, cell-fraction coords).
        fogStrokes: this._fogStrokes || [],
        // The fog's softness, snapping and token visibility, as _saveMap keeps them.
        fogHardness: this._fogHardness, snapToGrid: !!this._snapToGrid, light: this._light || 'bright',
        tokensVisible: this._tokensVisible !== false, namesVisible: this._namesVisible !== false,
        pcsVisible: this._pcsVisible !== false, npcsVisible: this._npcsVisible !== false,
        // Who sent this. The DM tab needs it to tell a PLAYER tab's message
        // apart from another DM window's, because it accepts different things
        // from each (see the handler in _startBroadcast).
        role: document.body.classList.contains('player-mode') ? 'player' : 'dm',
      });
    }catch(e){}
  },

  // Throttled broadcast for high-frequency events (grid-mode fog paint).
  // Coalesces multiple calls within ~80ms into a single broadcast so the
  // player tab doesn't get hammered with 30+ full-state messages per second
  // (which causes a render storm: full grid redraw + full fog redraw + full
  // token DOM rebuild on the receiving side per message). At 80ms we still
  // get ~12fps player-side updates — visually real-time but stable.
  _broadcastThrottled(){
    if (!this._bc) return;
    const now = Date.now();
    if (!this._lastBroadcastTs) this._lastBroadcastTs = 0;
    const elapsed = now - this._lastBroadcastTs;
    if (elapsed >= 80){
      this._lastBroadcastTs = now;
      this._broadcast();
      return;
    }
    // Schedule a trailing broadcast so the LAST change in a burst always
    // ships (without this, releasing the brush right after a 79ms-spaced
    // change would lose that final tick on the player side).
    if (this._broadcastTrailTimer) return;
    this._broadcastTrailTimer = setTimeout(() => {
      this._broadcastTrailTimer = null;
      this._lastBroadcastTs = Date.now();
      this._broadcast();
    }, 80 - elapsed);
  },

  // Live-stroke broadcast — emits the active stroke to (a) the BroadcastChannel
  // for same-browser tabs and (b) Firebase via realtimeLive for cross-device
  // players. Throttled by the caller (10 fps in the draw mousemove handler) to
  // keep Firebase write traffic reasonable.
  // True from the first point of a local stroke until it is committed. Set
  // here rather than in the draw handler because the handler keeps the
  // stroke in a closure, and the live listener — which is what needs to know
  // — has no way to reach it.
  _drawingNow: false,
  // A stroke being drawn, to the other screens. It went out whole, ten times
  // a second, on one channel the whole table shared: a long line grew heavier
  // with every tick, and two people drawing at once overwrote each other's
  // preview — whoever finished first wiped the other's. Now each page has its
  // own channel (stroke_<device>_<page>), the first tick sends the colour,
  // size and opening point, and each tick after sends only the points added
  // since, as one more child (p0000, p0001…).
  _liveChan(){
    if (!this._liveChanName){
      const dev = typeof sktDeviceId === 'function' ? sktDeviceId() : 'd';
      this._liveChanName = 'stroke_' + String(dev).replace(/[.#$\[\]\/]/g, '') + '_' + Math.random().toString(36).slice(2, 7);
    }
    return this._liveChanName;
  },
  _broadcastStrokeTick(stroke){
    this._drawingNow = true;
    try { if (this._bc) this._bc.postMessage({ kind:'strokeTick', stroke }); } catch(e){}
    const L = window.realtimeLive; if (!L || !stroke || !Array.isArray(stroke.p)) return;
    try {
      const chan = this._liveChan();
      if (this._liveStroke !== stroke){
        this._liveStroke = stroke; this._liveSent = stroke.p.length; this._liveChunk = 1;
        L.push(chan, { c: stroke.c || '', s: stroke.s || 4, at: stroke.at || 0, p0000: stroke.p.slice() });
      } else if (stroke.p.length > this._liveSent){
        const add = stroke.p.slice(this._liveSent);
        this._liveSent = stroke.p.length;
        L.patch(chan, { ['p' + String(this._liveChunk++).padStart(4, '0')]: add });
      }
    } catch(e){}
  },
  // The other screens drop a live preview the moment the finished stroke
  // reaches them (_dropCommittedPreviews), so the channel is cleared a little
  // later rather than first: cleared first, the line vanished for the moment
  // before the saved stroke arrived. Not if a new stroke has begun on this
  // channel by then — its opening tick has already replaced the node.
  _broadcastStrokeEnd(){
    this._drawingNow = false;
    this._liveStroke = null;
    try { if (this._bc) this._bc.postMessage({ kind:'strokeEnd' }); } catch(e){}
    clearTimeout(this._liveClearT);
    this._liveClearT = setTimeout(() => {
      if (this._liveStroke) return;
      try { if (window.realtimeLive) window.realtimeLive.clear(this._liveChan()); } catch(e){}
    }, 1500);
  },
  // ─── Pings ─────────────────────────────────────────────────────────────────
  // Who's pinging, and in what colour: the DM gold, each player their own
  // (from their name, so it's the same on every screen).
  _pingWho(){
    const me = document.body.classList.contains('player-mode') && typeof paPc === 'function' ? paPc() : null;
    if (!me) return { by: 'DM', c: '#ffd36b' };
    const pal = ['#5ec8ff', '#7ee08a', '#ff8fb1', '#c49bff', '#ffb35c', '#4fe0c8'];
    let h = 0; for (const ch of String(me.name || me.id || '')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return { by: String(me.name || 'Player'), c: pal[h % pal.length] };
  },
  _pingDev(){ return String(typeof sktDeviceId === 'function' ? sktDeviceId() : 'd').replace(/[.#$\[\]\/]/g, ''); },
  _ping(x, y){
    const w = this._pingWho(), n = Math.random().toString(36).slice(2, 8);
    this._showPing(x, y, w.c, w.by);
    try { if (this._bc) this._bc.postMessage({ kind: 'ping', x, y, c: w.c, by: w.by, n }); } catch(e){}
    const L = window.realtimeLive; if (!L) return;
    try {
      const chan = 'ping_' + this._pingDev();
      L.push(chan, { x: Math.round(x), y: Math.round(y), c: w.c, by: w.by.slice(0, 40), n });
      clearTimeout(this._pingClearT);
      this._pingClearT = setTimeout(() => { try { L.clear(chan); } catch(e){} }, 4000);
    } catch(e){}
  },
  // Two rings spreading from the spot and the name under them, the same size
  // on screen at any zoom; gone after a few seconds.
  _showPing(x, y, c, by){
    const stage = this._body && this._body.querySelector('#map-stage');
    if (!stage || !isFinite(x) || !isFinite(y)) return;
    const vs = this._screenScale ? (this._screenScale() || 1) : 1, r = 28 / vs;
    const el = document.createElement('div');
    el.className = 'map-ping';
    el.style.cssText = 'left:' + (x - r).toFixed(1) + 'px;top:' + (y - r).toFixed(1) + 'px;width:' + (2 * r).toFixed(1) + 'px;height:' + (2 * r).toFixed(1) + 'px;--ping:' + (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : '#ffd36b')
      // (turned back with a turned map: its name under it, level)
      + (this._rotDeg && this._rotDeg() ? ';transform:rotate(' + (-this._rotDeg()) + 'deg)' : '');
    el.innerHTML = '<i></i><i></i><b style="font-size:' + (11 / vs).toFixed(1) + 'px">' + String(by || '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]) + '</b>';
    stage.appendChild(el);
    setTimeout(() => el.remove(), 3000);
  },
  // A live stroke node back into a stroke: its chunks in order.
  _liveToStroke(v){
    if (!v || typeof v !== 'object') return null;
    const p = [];
    Object.keys(v).filter(k => /^p\d{4}$/.test(k)).sort().forEach(k => { if (Array.isArray(v[k])) p.push(...v[k]); });
    return p.length ? { c: v.c, s: v.s, at: v.at, p } : null;
  },

  // ─── Live token movement ──────────────────────────────────────────────────
  // A drag used to be invisible to everyone else until it was released: the
  // handler moved the local element and nothing left the tab until _saveMap
  // on mouseup. So a player watching the shared screen saw creatures teleport
  // rather than move, and lost the one thing the movement itself tells you —
  // which way round something is going, and how far it is getting.
  //
  // This is the pencil's live-stroke path with a different payload, because
  // that path is already proven: same 10fps throttle, same BroadcastChannel
  // for tabs on this machine and the same realtimeLive node for other
  // devices, same explicit "ended" message so nothing is left stranded.
  //
  // EPHEMERAL by construction. A tick carries an id and a position and is
  // never written to state or to localStorage — the authoritative move is
  // still the _saveMap at the end of the drag. If a tab dies mid-drag the
  // worst case is a token drawn a few pixels out until the next real update
  // repaints it, rather than a wrong position persisted to everyone.
  _LIVE_TOKEN_PATH: 'skt_battlemap_tokmove_v1',
  _broadcastTokenTick(id, x, y){
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (now - (this._lastTokTick || 0) < 100) return;      // 10fps, as strokes
    this._lastTokTick = now;
    const msg = { kind:'tokenTick', id, x, y };
    try { if (this._bc) this._bc.postMessage(msg); } catch(e){}
    try { if (window.realtimeLive) window.realtimeLive.push(this._LIVE_TOKEN_PATH, { id, x, y, ts: Date.now() }); } catch(e){}
  },
  _broadcastTokenEnd(){
    this._lastTokTick = 0;
    try { if (this._bc) this._bc.postMessage({ kind:'tokenEnd' }); } catch(e){}
    try { if (window.realtimeLive) window.realtimeLive.clear(this._LIVE_TOKEN_PATH); } catch(e){}
  },

  // Move the drawn element only. Deliberately does NOT touch this._tokens:
  // a live tick is somebody else's in-progress gesture, not a fact about the
  // map, and writing it to state would let a half-finished drag be saved or
  // synced onward by anything else that happens to fire.
  _applyLiveToken(id, x, y){
    const b = this._body; if (!b || x == null || y == null) return;
    if (this._drag) return;                      // our own drag wins locally
    // Glided between ticks, not jumped: they come ten times a second, and a
    // token the DM dragged across the map hopped over the TV a square at a
    // time. (Only while ticks come: a drag of your own, or a move from a
    // saved map, goes where it goes at once.)
    this._glideOn(id);
    const el = b.querySelector('.map-token[data-tid="' + CSS.escape(String(id)) + '"]');
    if (el){ el.style.left = x + 'px'; el.style.top = y + 'px'; }
    const nm = b.querySelector('.map-token-name[data-tid="' + CSS.escape(String(id)) + '"]');
    if (nm){ nm.style.left = (x + (+nm.dataset.dx || 0)) + 'px'; nm.style.top = (y + (+nm.dataset.dy || 0)) + 'px'; }
    const cd = b.querySelector('.map-token-conds[data-tid="' + CSS.escape(String(id)) + '"]');
    if (cd){ cd.style.left = (x + (+cd.dataset.dx || 0)) + 'px'; cd.style.top = (y + (+cd.dataset.dy || 0)) + 'px'; }
    const ev = b.querySelector('.map-token-elev[data-tid="' + CSS.escape(String(id)) + '"]');
    if (ev){ ev.style.left = (x + (+ev.dataset.dx || 0)) + 'px'; ev.style.top = (y + (+ev.dataset.dy || 0)) + 'px'; }
    // Its emanation, if it has one, comes along.
    const tk = (this._tokens || []).find(t => t && t.id === id);
    if (tk) this._auraFollow(tk, x, y);
    // The Turn View draws the same creature; let it follow too.
    const T = (typeof panelDefs !== 'undefined') && panelDefs.turnview;
    if (T && T._body && typeof T._syncFromMap === 'function'){
      const tok = (this._tokens || []).find(t => t && t.id === id);
      if (tok){ const ox = tok.x, oy = tok.y; tok.x = x; tok.y = y;
                try { T._syncFromMap(); } finally { tok.x = ox; tok.y = oy; } }
    }
  },

  _GLIDE_SEL: ['.map-token', '.map-token-name', '.map-token-conds', '.map-token-elev'],
  _glideEls(id){
    const b = this._body, q = '[data-tid="' + CSS.escape(String(id)) + '"]';
    return b ? this._GLIDE_SEL.map(s => b.querySelector(s + q)).filter(Boolean) : [];
  },
  _glideOn(id){
    this._glideEls(id).forEach(e => e.classList.add('live-move'));
    const T = this._glideT = this._glideT || {};
    clearTimeout(T[id]); T[id] = setTimeout(() => this._glideStop(id), 400);
  },
  _glideStop(id){
    const T = this._glideT || {}; clearTimeout(T[id]); delete T[id];
    this._glideEls(id).forEach(e => e.classList.remove('live-move'));
  },

  // Preview-stroke layer (player view only). Lives on the existing draw-canvas
  // — we repaint the committed strokes plus the in-progress one on top.
  // One preview per source: 'live:<channel>' for each person drawing on
  // another device, 'tab' for another tab of this browser, 'legacy' for the
  // old shared channel.
  _applyPreviewStroke(stroke, key){
    if (!stroke) return;
    (this._previews = this._previews || {})[key || 'tab'] = stroke;
    this._renderPreview();
  },
  _clearPreviewStroke(key){
    const pv = this._previews || {};
    if (key == null){ if (!Object.keys(pv).length) return; this._previews = {}; }
    else { if (!pv[key]) return; delete pv[key]; }
    this._renderPreview();
  },
  // Previews of strokes that have arrived for real. A live preview carries
  // the stroke's start time, so it goes when that stroke is in _drawings; the
  // others (another tab, the old channel) carry none, and go with any commit.
  _dropCommittedPreviews(){
    const pv = this._previews || {}; if (!Object.keys(pv).length) return;
    const have = new Set((this._drawings || []).map(d => d && d.at ? d.at + '|' + (d.c || '') : '').filter(Boolean));
    Object.keys(pv).forEach(k => { const s = pv[k]; if (!s.at || have.has(s.at + '|' + (s.c || ''))) delete pv[k]; });
  },
  _renderPreview(){
    const b = this._body; if (!b) return;
    const drawC = b.querySelector('#draw-canvas'); if (!drawC) return;
    // Repaint committed drawings, then layer the strokes in progress on top.
    this._drawAllStrokes();
    const ctx = drawC.getContext('2d');
    Object.values(this._previews || {}).forEach(s => {
      if (!s || !s.p || s.p.length < 2) return;
      ctx.strokeStyle = s.c || '#ff4040';
      ctx.lineWidth = (s.s || 4) * (this._bgMapScale || 1);
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(s.p[0], s.p[1]);
      for (let i = 2; i < s.p.length; i += 2) ctx.lineTo(s.p[i], s.p[i+1]);
      ctx.stroke();
    });
  },

  _render(){
    const b=this._body;if(!b)return;
    if (this._tool !== 'area') this._pendArea = null;   // (the tool put down: that spell isn't being laid)
    // Snapshot scroll before innerHTML reset so wheel-zoom / slider release /
    // any other re-render doesn't snap the view back to the top-left.
    const oldScroll = b.querySelector('#map-scroll');
    const savedSx = oldScroll ? oldScroll.scrollLeft : 0;
    const savedSy = oldScroll ? oldScroll.scrollTop  : 0;
    // …and where the map's view sat on screen: a tool's own controls can put
    // the toolbar on a second row (Draw's colour, Build's fittings), and the
    // map jumped down a row as it was picked and up as it was put down.
    const oldViewTop = oldScroll && oldScroll.isConnected ? oldScroll.getBoundingClientRect().top : null;
    // Same trick for the settings drawer — clicking a tile (grid/fog/etc.)
    // forces a full re-render of the panel, which otherwise yanks the
    // drawer's scrollTop back to 0 every time. Snapshot + restore below.
    const oldSettings = b.querySelector('.bm-settings');
    const savedSettingsScroll = oldSettings ? oldSettings.scrollTop : 0;
    // Player-view detection — used to hide DM-only toolbar controls (fog,
    // open-player) since players receive fog state via the broadcast and
    // shouldn't be able to toggle/paint it.
    const _isPlayer = document.body.classList.contains('player-mode');
    const cs=this._cellSize;
    const ft = this._ftPerCell || 5;
    this._tool=this._tool==='move'?'add-pc':this._tool; // default to add-pc if somehow move
    // Always allow dragging regardless of tool — move is always active
    b.style.cssText='display:flex;flex-direction:column;height:100%;overflow:hidden;position:relative';

    // A player places only their own character: sync accepts no other new
    // token from a phone, so a button for anyone else made a token that only
    // that phone ever saw.
    const _mine = _isPlayer && typeof paPc === 'function' ? paPc() : null;
    const partyBtns=state.party.map((p,pi)=>{
      if (_isPlayer && (!_mine || _mine.id !== p.id)) return '';
      // (by who it stands for first: a label can lag a rename, and the bar
      // then offered someone already on the map)
      const onMap=this._tokens.find(t=>t&&t.isPC&&(t.cid===p.id||t.label===p.name));
      if(onMap || this._onOtherFloor(p.name, p.id))return '';
      // renderIcon handles emoji vs uploaded images (data: URLs / img/ paths) vs SVG.
      const iconHtml = renderIcon(sktPcIcon(p), p.name);
      return '<button class="btn small" data-mact="add-party" data-pi="'+pi+'" draggable="true" title="Click to add at the centre of your current view, or drag onto the map for precise placement" style="font-size:var(--fs-xs);display:inline-flex;align-items:center;gap:4px;cursor:grab">'
        +'<span class="map-party-icon">'+iconHtml+'</span>'
        // (on a player's phone, what it does: their name alone was a button
        // nobody knew to press, its title unseen under a finger)
        +'<span>'+(_isPlayer ? 'Put '+esc(String(p.name).split(/\s+/)[0])+' on the map' : esc(p.name))+'</span>'
      +'</button>';
    }).join('');

    let html='';
    if (this._toolbarHidden){
      // Wrap the toggle in a small chip with pointer-events:none on the wrapper
      // so right-click pan / token interactions on the map underneath aren't
      // captured by the overlay. Only the button itself receives clicks.
      html += '<div style="position:absolute;top:6px;left:6px;z-index:30;pointer-events:none">'
        + '<button class="btn small" data-mact="toggle-toolbar" style="pointer-events:auto;padding:2px 8px;font-size:var(--fs-xs);opacity:.85" title="Show toolbar">▾ Tools</button>'
        + '</div>';
    } else if (_isPlayer) {
    // Player-view toolbar — minimal: Draw + Erase tools, zoom, Clear
    // (tokens) and Drawings (clear all pencil). Everything DM-only is
    // omitted entirely.
    html+='<div class="map-toolbar">'
      +'<button class="btn icon-btn" data-mact="toggle-toolbar" style="flex-shrink:0;padding:2px 5px" title="Hide toolbar (more map space)">▲</button>'
      +'<button class="btn '+(this._tool==='draw'?'active':'')+'" data-mact="tool-draw" title="Pencil — draw on the map">'+ICO('i-pencil')+'<span class="bt-l">Draw</span></button>'
      +(this._tool==='draw' ? '<input type="color" id="draw-color" value="'+this._drawColor+'" style="width:24px;height:22px;padding:1px;border-radius:3px;flex-shrink:0;cursor:pointer" title="Brush color">' : '')
      +(this._tool==='draw' ? '<select id="draw-size" style="width:64px;font-size:var(--fs-sm);padding:2px 4px;flex-shrink:0">'
        +'<option value="2"'+(this._drawSize===2?' selected':'')+'>Thin</option>'
        +'<option value="4"'+(this._drawSize===4?' selected':'')+'>Med</option>'
        +'<option value="8"'+(this._drawSize===8?' selected':'')+'>Thick</option>'
        +'<option value="16"'+(this._drawSize===16?' selected':'')+'>Huge</option>'
      +'</select>' : '')
      +'<button class="btn '+(this._tool==='erase'?'active':'')+'" data-mact="tool-erase" title="Erase drawings">'+ICO('i-trash')+'<span class="bt-l">Erase</span></button>'
      +'<button class="btn '+(this._tool==='area'&&!this._areaBuild()?'active':'')+'" data-mact="tool-area" title="Area of effect — drop a sphere, cone, line or cube on the map, or press a creature to start it there; an emanation goes round a creature and moves with it. Drag an area to move it, drag its dot to turn it.">◎<span class="bt-l">Area</span></button>'
      +'<button class="btn '+(this._tool==='ruler'?'active':'')+'" data-mact="tool-ruler" title="Ruler — drag across the map to measure a distance">'+ICO('i-ruler')+'<span class="bt-l">Ruler</span></button>'
      +(this._tool==='area' ? this._areaControlsHtml() : '')
      // Zoom — the bg-scale slider + % display + Fit, only when a map is loaded.
      +(_mapBgImage?'<div class="bm-div" style="width:1px;background:var(--border);height:18px;margin:0 4px;flex-shrink:0"></div>':'')
      +(_mapBgImage?'<input type="range" id="map-bg-scale" min="0.1" max="3" step="0.05" value="'+(this._bgMapScale||1)+'" style="width:80px;flex-shrink:0" title="Zoom">':'')
      +(_mapBgImage?'<span id="map-bg-scale-pct" style="font-size:var(--fs-xs);color:var(--text-muted);width:34px;text-align:right;flex-shrink:0">'+Math.round((this._bgMapScale||1)*100)+'%</span>':'')
      +(_mapBgImage?'<button class="btn" data-mact="fit-map" style="flex-shrink:0" title="Fit map to panel">⊙ Fit</button>':'')
      +'<div class="bm-spacer" style="flex:1"></div>'
      // Undo/redo sit next to the destructive buttons on purpose — that's
      // where you look after a misclick.
      +'<button class="btn icon-btn" data-mact="undo" style="flex-shrink:0;padding:2px 6px" title="Undo (Ctrl+Z)">'+ICO('i-undo')+'</button>'
      +'<button class="btn icon-btn" data-mact="redo" style="flex-shrink:0;padding:2px 6px" title="Redo (Ctrl+Shift+Z)">'+ICO('i-redo')+'</button>'
      +'<button class="btn" data-mact="clear-draw" style="flex-shrink:0" title="Clear all drawings">'+ICO('i-trash')+'<span class="bt-l">Drawings</span></button>'
      +'<button class="btn danger" data-mact="clear-tokens" style="flex-shrink:0">Clear</button>'
    +'</div>';
    } else {
    html+='<div class="map-toolbar">'
      +'<button class="btn icon-btn" data-mact="toggle-toolbar" style="flex-shrink:0;padding:2px 5px" title="Hide toolbar (more map space)">▲</button>'
      +'<button class="btn '+(this._tool==='add-pc'?'active':'')+'" data-mact="tool-add-pc" title="Place a party member"><span class="bt-l">+ PC</span><span class="bt-s">PC</span></button>'
      +'<button class="btn '+(this._tool==='add-npc'?'active':'')+'" data-mact="tool-add-npc" title="Place an NPC or monster"><span class="bt-l">+ NPC</span><span class="bt-s">NPC</span></button>'
      +'<button class="btn '+(this._tool==='erase'?'active':'')+'" data-mact="tool-erase" title="Erase tokens and drawings">'+ICO('i-trash')+'<span class="bt-l">Erase</span></button>'
      +'<button class="btn '+(this._tool==='draw'?'active':'')+'" data-mact="tool-draw" title="Pencil — draw on the map">'+ICO('i-pencil')+'<span class="bt-l">Draw</span></button>'
      +(this._tool==='draw' ? '<input type="color" id="draw-color" value="'+this._drawColor+'" style="width:24px;height:22px;padding:1px;border-radius:3px;flex-shrink:0;cursor:pointer" title="Brush color">' : '')
      +(this._tool==='draw' ? '<select id="draw-size" style="width:64px;font-size:var(--fs-sm);padding:2px 4px;flex-shrink:0">'
        +'<option value="2"'+(this._drawSize===2?' selected':'')+'>Thin</option>'
        +'<option value="4"'+(this._drawSize===4?' selected':'')+'>Med</option>'
        +'<option value="8"'+(this._drawSize===8?' selected':'')+'>Thick</option>'
        +'<option value="16"'+(this._drawSize===16?' selected':'')+'>Huge</option>'
      +'</select>' : '')
      +'<button class="btn '+(this._tool==='area'&&!this._areaBuild()?'active':'')+'" data-mact="tool-area" title="Area of effect — drop a sphere, cone, line or cube on the map, or press a creature to start it there; an emanation goes round a creature and moves with it. Drag an area to move it, drag its dot to turn it.">◎<span class="bt-l">Area</span></button>'
      +'<button class="btn '+(this._areaBuild()?'active':'')+'" data-mact="tool-build" title="Build the map — walls and doors that block light and sight, light sources, difficult terrain. Only you see the walls and doors; the players see what they do.">▦<span class="bt-l">Build</span></button>'
      +'<button class="btn '+(this._tool==='ruler'?'active':'')+'" data-mact="tool-ruler" title="Ruler — drag across the map to measure a distance">'+ICO('i-ruler')+'<span class="bt-l">Ruler</span></button>'
      +(this._tool==='ruler' ? '<label class="bm-ruler-share" title="Your ruler shows on the players’ screens and the TV as you measure"><input type="checkbox" id="ruler-share"'+(this._rulerShareOn()?' checked':'')+'> Show players</label>' : '')
      +(this._tool==='area' ? this._areaControlsHtml() : '')
      // Fog: one button. The first press covers the map and starts painting;
      // after that it starts and stops painting, and the fog's own row (below)
      // holds the rest. It used to switch the fog off — every reveal thrown
      // away by the press a DM made to start painting — beside an unlabelled
      // pencil, a slider, and two eyes next to Sight's eye.
      +'<button class="btn '+(this._fogTool?'active':'')+'" data-mact="fog-toggle" style="flex-shrink:0" title="'+(this._fog===null?'Fog of war: cover the map, then reveal it as the party explores':this._fogTool?'Stop painting the fog':'Paint the fog: reveal or hide parts of the map')+'">'+ICO('i-cloud')+'<span class="bt-l">Fog</span></button>'
      +(this._sightSrc().on ? '<button class="btn '+(this._dmSight?'active':'')+'" data-mact="dm-sight" style="flex-shrink:0" title="Shade the map as the party sees it: light, darkvision and walls">'+ICO('i-eye')+'<span class="bt-l">Sight</span></button>' : '')
      +(this._sightSrc().on && this._dmSight ? (() => { const pcs = (this._tokens || []).filter(t => t && t.isPC && t.x != null && !t.dead); return pcs.length > 1 ? '<select id="bm-seeas" title="Whose eyes the shade is for" style="flex-shrink:0;max-width:130px;font-size:var(--fs-sm);padding:2px 4px"><option value="">The party</option>' + pcs.map(t => '<option value="' + esc(String(t.id)) + '"' + (String(this._seeAs) === String(t.id) ? ' selected' : '') + '>' + esc(this._tokenDisplayLabel ? this._tokenDisplayLabel(t) : t.label) + '</option>').join('') + '</select>' : ''; })() : '')
      // Setting the map up — the grid's size, style and alignment, snapping,
      // the background colour — is in ⚙. This row is what a fight needs.
      // There were twenty controls here, half of them setup, and the cell
      // size showed as a raw "38.46473".
      +'<div class="bm-div" style="width:1px;background:var(--border);height:18px;margin:0 4px;flex-shrink:0"></div>'
      +'<button class="btn" data-mact="map-menu" style="flex-shrink:0" title="Choose a map, or remove this one">'+ICO('i-map')+'<span class="bt-l">Map ▾</span></button>'
      +(this._floorList().length > 1 ? '<select id="bm-floor" title="Which floor is on everyone’s screen" style="flex-shrink:0;max-width:140px;font-size:var(--fs-sm);padding:2px 4px">'+this._floorList().map(f => '<option value="'+esc(f.id)+'"'+(f.id===this._floors.active?' selected':'')+'>'+esc(f.name)+'</option>').join('')+'</select>' : '')
      // (A bare slider and "⊙ 45%": what they did was on hover alone — a
      // tablet has none. They say "Zoom" and "Fit" now, while there's room.)
      +(_mapBgImage?'<label class="bm-zoom" title="Zoom" style="display:inline-flex;align-items:center;gap:4px;flex-shrink:0;font-size:var(--fs-sm);color:var(--text-muted)"><span class="bt-l">Zoom</span><input type="range" id="map-bg-scale" min="0.1" max="3" step="0.05" value="'+(this._bgMapScale||1)+'" style="width:56px;flex-shrink:0" aria-label="Zoom"></label>':'')
      // The zoom reads out on the Fit button, which is where you go to undo it.
      +(_mapBgImage?'<button class="btn" data-mact="fit-map" style="flex-shrink:0" title="Fit the map to the panel"><span class="bt-l">Fit</span> <span id="map-bg-scale-pct">'+Math.round((this._bgMapScale||1)*100)+'%</span></button>':'')
      +(this._tool==='align'?'<span class="bm-align-note">Align: click two corners of one printed cell</span>':'')
      +'<div class="bm-spacer" style="flex:1"></div>'
      // Undo/redo for fog, drawings and tokens. Fog is the one that matters:
      // a stray reveal shows the party a room you hadn't got to yet.
      +'<button class="btn icon-btn" data-mact="undo" style="flex-shrink:0" title="Undo (Ctrl+Z)">'+ICO('i-undo')+'</button>'
      +'<button class="btn icon-btn" data-mact="redo" style="flex-shrink:0" title="Redo (Ctrl+Shift+Z)">'+ICO('i-redo')+'</button>'
      +'<button class="btn icon-btn '+(this._settingsOpen?'active':'')+'" data-mact="toggle-settings" style="flex-shrink:0" title="Map settings">'+ICO('i-gear')+'</button>'
    +'</div>';

    } // end !_toolbarHidden
    if (!this._toolbarHidden && this._fogTool && this._fog !== null && !document.body.classList.contains('player-mode')) html += this._fogBarHtml();
    // Party bar — list of party members not yet placed on the map. Visible
    // in both DM and player toolbars (when the toolbar isn't collapsed) so
    // players can see their party-icon row mirrored from the DM view.
    if (partyBtns && !this._toolbarHidden){
      // flex-wrap lives in the stylesheet (.map-party-bar), not inline: an
      // inline style beats any selector without !important, so with it here
      // the phone layout could not switch this row to a single scroller.
      html+='<div class="map-party-bar" style="display:flex;gap:4px;padding:4px 8px;border-bottom:1px solid var(--border);background:var(--panel-2);align-items:center">'
        +'<span class="bt-l" style="font-size:var(--fs-xs);color:var(--text-muted)">Party:</span>'+partyBtns+'</div>';
    }

    // Map area + settings sidebar side-by-side. Settings sidebar is rendered
    // outside the scrollable map area so the map keeps panning/zooming without
    // affecting the controls.
    html+='<div class="bm-main" style="flex:1;display:flex;min-height:0;overflow:hidden;position:relative">'
      // No map yet (a new campaign, a map removed): say where one comes from.
      // It was a blank grid and an icon-only button among fifteen. The DM's;
      // gone once a map is on, or for this visit once they'd rather the grid.
      + (!this._bgMapPath && !_mapBgImage && !document.body.classList.contains('player-mode') && !this._noMapHintOff
        ? '<div class="bm-nomap" role="note"><strong>No map yet</strong><span>An adventure’s map, one you’ve saved, or a picture of your own.</span>'
          + '<div class="bm-nomap-acts"><button class="btn primary" data-mact="pick-map">Choose a map…</button><button class="btn" data-nomap-off>Play on the grid</button></div></div>'
        : '')
      +'<div id="map-scroll" style="flex:1;overflow:auto;background:#111;position:relative;'
        + (this._tokensVisible?'':'--bm-hide-tokens:1;')+'">'
      // Two wrappers, deliberately. #map-sizer carries the SCALED layout size
      // so #map-scroll gets correct scrollbars (a CSS transform doesn't affect
      // layout, so without this you could zoom in but not scroll to the rest
      // of the map). #map-zoom carries the scale at origin 0 0. They stay
      // separate from #map-stage because that element already owns rotate()
      // at origin 50% 50% — compositing the two on one element would need a
      // hand-written translate sandwich recomputed on every resize, and every
      // existing querySelector('#map-stage') would still have to keep working.
      +'<div id="map-sizer" style="position:relative">'
      +'<div id="map-zoom" style="position:absolute;top:0;left:0;transform-origin:0 0">'
      +'<div id="map-stage" class="'
        + (this._tokensVisible?'':'hide-tokens ')
        + (this._namesVisible?'':'hide-names ')
        + (this._pcsVisible?'':'hide-pcs ')
        + (this._npcsVisible?'':'hide-npcs ')
        + '" style="position:relative;display:inline-block'
        + (this._mapRotation ? ';transform-origin:0 0;transform:' + this._rotTransform() : '')
        + '">'
        +'<canvas id="map-canvas" style="display:block;position:absolute;left:0;top:0;z-index:1"></canvas>'
      +'</div>'   // #map-stage
      +'</div>'   // #map-zoom
      +'</div>'   // #map-sizer
      +'</div>'   // #map-scroll
      + (this._settingsOpen ? this._renderSettingsSidebar() : '')
    +'</div>';

    html+='<div class="map-foot" style="padding:3px 10px;border-top:1px solid var(--border);background:var(--panel-2);font-size:var(--fs-xs);color:var(--text-muted);display:flex;align-items:center;gap:10px;flex-shrink:0">'
      +(this._floorName ? '<span class="map-floor" title="Which floor of the building this is">'+esc(this._floorName)+'</span>' : '')
      +'<span>1 '+(this._gridType==='hex'?'hex':'sq')+' = <strong>'+_bmDist(ft)+'</strong></span>'
      +'<span class="bt-l" style="color:var(--text-dim)">'+this._cols+'×'+this._rows+' '+(this._gridType==='hex'?'hexes':'squares')+' ('+_bmDist(this._cols*ft)+' × '+_bmDist(this._rows*ft)+')</span>'
      +'<span style="flex:1"></span>'
      // Tokens switched off in Settings: said here, with the way back. They
      // vanished from the map (everyone's) and nothing on it said why.
      +(!document.body.classList.contains('player-mode') && this._hiddenTokensWords() ? '<button class="map-foot-hidden" data-mact="show-tokens" title="Hidden in the map settings, for everyone — show them again">'+esc(this._hiddenTokensWords())+' hidden · Show</button>' : '')
      // In a fight: how far the creature whose turn it is has moved, and
      // Take back (see _footMove).
      +'<span class="map-foot-move" hidden></span>'
      // Hidden on touch by CSS: there is no right-click on a phone, so this
      // hint spent a row of a 390px screen telling you to do something you
      // can't.
      // What THIS screen can do: right-click options are the DM's (a
      // player's right-click does nothing), and the TV moves no one.
      +'<span class="map-foot-hint" style="font-size:var(--fs-2xs);color:var(--text-dim)">'+(!document.body.classList.contains('player-mode') ? this._toolHint()
          : (typeof paPc === 'function' && paPc()) ? 'Drag your token · Click a token to see it · Hold to ping' : 'Hold to ping')+'</span>'
      // …and the one a phone can do, which nobody would find on their own.
      +'<span class="map-foot-touch" style="font-size:var(--fs-2xs);color:var(--text-dim)">'+(!document.body.classList.contains('player-mode') ? 'Hold a token for its options · the map to ping' : 'Hold a finger on the map to ping')+'</span>'
    +'</div>';

    html+='<div id="token-panel" style="position:absolute;right:8px;top:52px;width:196px;background:var(--panel);border:1px solid var(--border);border-radius:5px;padding:10px;font-size:var(--fs-sm);z-index:20;display:none;box-shadow:0 4px 16px rgba(0,0,0,.5)">'
      +'<div style="font-weight:500;margin-bottom:8px;display:flex;justify-content:space-between;align-items:center">'
        +'<span id="tp-name" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0">Token</span>'
        +'<button class="btn icon-btn" id="tp-close" style="padding:0 4px;font-size:var(--fs-lg);flex-shrink:0">'+ICO('i-close')+'</button>'
      +'</div>'
      // What a DM opens a token's panel for, mid-fight, first: its hit points,
      // conditions, hide, Copy and Del. They were under eight settings of how
      // it looks, and the panel had to be scrolled to them on every hit.
      // Damage, healing and conditions where the creature IS, instead of
      // hunting for its card in the tracker. Shown only for a token that
      // stands for someone in the fight; _showPanel fills it in.
      +'<div id="tp-hp" style="display:none;margin:0">'
        +'<div id="tp-hp-line" style="font-size:var(--fs-sm);margin-bottom:4px"></div>'
        +'<div style="display:flex;gap:4px;align-items:center;margin-bottom:6px">'
          +'<button class="btn small" id="tp-dmg" style="flex:1" title="Damage">−</button>'
          +'<input type="number" id="tp-amt" value="5" min="0" max="999" style="width:48px;font-size:var(--fs-sm);padding:2px 4px;text-align:center">'
          +'<button class="btn small" id="tp-heal" style="flex:1" title="Heal">+</button>'
        +'</div>'
        +'<button class="btn small" id="tp-cond" style="width:100%">⚑ Conditions…</button>'
      +'</div>'
      +'<button class="btn small" id="tp-join" style="width:100%;margin-top:6px;display:none" title="Into the Combat Tracker as this token, with its stat block">⚔ Add to the fight</button>'
      +'<button class="btn small" id="tp-hide" style="width:100%;margin-top:6px"></button>'
      +'<button class="btn small" id="tp-floor" style="width:100%;margin-top:6px;display:none" title="Up or down the stairs: onto another floor of the building">⇅ To another floor…</button>'
      +'<button class="btn small" id="tp-group" style="width:100%;margin-top:6px"></button>'
      +'<div style="display:flex;gap:4px;margin-top:6px">'
        +'<button class="btn small" id="tp-kill" style="flex:1">☠</button>'
        +'<button class="btn small" id="tp-copy" style="flex:1.4" title="Another one beside it — in the fight too, with its own hit points. Or Ctrl+C, then Ctrl+V where you want it">⎘ Copy</button>'
        +'<button class="btn small danger" id="tp-del" style="flex:1">Del</button>'
      +'</div>'
      // …then how it looks.
      +'<div class="tp-looks" style="border-top:1px solid var(--border);margin-top:8px;padding-top:6px">'
        +'<label class="field-label">Label</label>'
        +'<input type="text" id="tp-label" style="margin-bottom:6px;font-size:var(--fs-sm)">'
        +'<label class="field-label">Color</label>'
        +'<input type="color" id="tp-color" style="width:100%;height:26px;margin-bottom:6px;cursor:pointer">'
        +'<div id="tp-pic-row" style="display:flex;gap:4px;margin-bottom:6px;align-items:center">'
          +'<button class="btn small" id="tp-pic" style="flex:1" title="A picture of your own on this token — a named NPC, art you found. Or drop a picture file onto the token.">Picture…</button>'
          +'<button class="btn icon-btn" id="tp-pic-x" title="Back to its own picture" style="padding:1px 6px">'+ICO('i-close')+'</button>'
        +'</div>'
        +'<label class="field-label">Size (cells)</label>'
        +'<div style="display:flex;gap:4px;margin-bottom:8px;align-items:center">'
          +'<button class="btn icon-btn" id="tp-size-down" title="Smaller (¼ cell)" style="padding:1px 6px;font-size:var(--fs-lg)">−</button>'
          +'<input type="range" id="tp-size" min="0.25" max="6" step="0.25" value="1" style="flex:1">'
          +'<button class="btn icon-btn" id="tp-size-up" title="Bigger (¼ cell)" style="padding:1px 6px;font-size:var(--fs-lg)">+</button>'
          +'<span id="tp-size-val" style="font-size:var(--fs-sm);color:var(--text-muted);min-width:40px;text-align:right;white-space:nowrap">1.00 cells</span>'
        +'</div>'
        +'<label class="field-label">Height (flying, or below ground)</label>'
        +'<div style="display:flex;gap:4px;margin-bottom:6px;align-items:center">'
          +'<button class="btn icon-btn" id="tp-elev-down" title="5 ft lower" style="padding:1px 6px;font-size:var(--fs-lg)">−</button>'
          +'<span id="tp-elev-val" style="flex:1;text-align:center;font-size:var(--fs-sm)">0 ft</span>'
          +'<button class="btn icon-btn" id="tp-elev-up" title="5 ft higher" style="padding:1px 6px;font-size:var(--fs-lg)">+</button>'
        +'</div>'
        +'<label class="field-label">Light it carries</label>'
        +'<select id="tp-light" style="width:100%;margin-bottom:6px;font-size:var(--fs-sm)">'
          + SKT_LIGHTS.map(l => '<option value="' + l[0] + '">' + l[1] + (l[2] ? ' (' + l[2] + '/' + l[3] + ' ft)' : '') + '</option>').join('')
        +'</select>'
        +'<label class="field-label">Darkvision (ft)</label>'
        +'<input type="number" id="tp-dv" min="0" step="5" placeholder="from its sheet" style="width:100%;margin-bottom:6px;font-size:var(--fs-sm)">'
        +'<label class="field-label">Facing</label>'
        +'<div style="display:flex;gap:3px;margin-bottom:6px;align-items:center">'
          +'<button class="btn icon-btn" id="tp-rot-left" title="Rotate -45°" style="padding:1px 6px;font-size:var(--fs-sm)">↺</button>'
          +'<input type="range" id="tp-rot" min="0" max="359" step="5" value="0" style="flex:1">'
          +'<button class="btn icon-btn" id="tp-rot-right" title="Rotate +45°" style="padding:1px 6px;font-size:var(--fs-sm)">↻</button>'
          +'<span id="tp-rot-val" style="font-size:var(--fs-xs);color:var(--text-muted);min-width:30px;text-align:right">0°</span>'
        +'</div>'
      +'</div>'
    +'</div>';

    b.innerHTML=html;
    if (this._modeHint && !this._modeHint.isConnected) (b.querySelector('.bm-main') || b).appendChild(this._modeHint);
    this._setupMap();
    this._fitToolbar();
    // And again when the row itself wraps with the window the same width:
    // the zoom going from 22% to 160% widened it after the fit above, and
    // with the words now dropped one at a time there's little to spare.
    // Height only (a row more or less); the window's width has its own.
    if (typeof ResizeObserver === 'function'){
      if (this._tbObs) this._tbObs.disconnect();
      const tbEl = b.querySelector('.map-toolbar');
      if (tbEl){ let last = tbEl.offsetHeight; this._tbObs = new ResizeObserver(() => { if (tbEl.offsetHeight === last) return; this._fitToolbar(); last = tbEl.offsetHeight; }); this._tbObs.observe(tbEl); }
    }
    // Restore scroll on the freshly-mounted #map-scroll so cursor-centered
    // wheel-zoom doesn't reset to top-left when the debounced re-render fires.
    const newScroll = b.querySelector('#map-scroll');
    if (newScroll){
      newScroll.scrollLeft = savedSx; newScroll.scrollTop = savedSy;
      // (the view's top moved by d: scrolled by d too, the picture stays put)
      const d = oldViewTop == null ? 0 : newScroll.getBoundingClientRect().top - oldViewTop;
      if (d && Math.abs(d) < 200) newScroll.scrollTop = savedSy + d;
    }
    // Restore the settings drawer scroll position after the rebuild so
    // clicking tiles deep in the drawer doesn't fling the user back to the
    // MAP section every time.
    const newSettings = b.querySelector('.bm-settings');
    if (newSettings && savedSettingsScroll) newSettings.scrollTop = savedSettingsScroll;
  },

  _setupMap(){
    const b=this._body;if(!b)return;
    const canvas=b.querySelector('#map-canvas');
    const stage=b.querySelector('#map-stage');
    // Use the on-screen cell size (scales with zoom) so the canvas, grid, and
    // bg image always line up in the same coordinate space.
    const cs=this._csScreen();
    const W=this._cols*cs, H=this._rows*cs;

    stage.style.width=W+'px'; stage.style.height=H+'px';

    this._applyBg(stage,W,H);
    this._drawGrid(canvas,cs);
    // Drawing canvas — sits between grid and tokens. pointer-events disabled
    // unless the pencil tool is active so clicks pass through to the main
    // canvas (placement) or tokens.
    let drawCanvas = stage.querySelector('#draw-canvas');
    if (!drawCanvas){
      drawCanvas = document.createElement('canvas');
      drawCanvas.id = 'draw-canvas';
      // z-index 1 puts drawings between the bg/grid (default stacking) and
      // tokens (which use inline z-index:2). Tokens always render on top.
      drawCanvas.style.cssText = 'position:absolute;top:0;left:0;z-index:1';
      stage.appendChild(drawCanvas);
    }
    // Backing store sized by _sizeLayer (k× for sharpness); _drawAllStrokes
    // below inherits the scaled context it leaves on the canvas.
    this._sizeLayer(drawCanvas, W, H);
    // Draw canvas needs to receive clicks for the pencil AND for the eraser
    // (to remove strokes). Other tools/no-tool let clicks pass through.
    drawCanvas.style.pointerEvents = (this._tool === 'draw' || this._tool === 'erase' || this._tool === 'area' || this._tool === 'ruler') ? 'auto' : 'none';
    const saSel = this._body.querySelector('#bm-seeas');
    if (saSel) saSel.onchange = () => { this._seeAs = saSel.value || null; this._renderSight(); };
    const rsBox = this._body.querySelector('#ruler-share');
    if (rsBox) rsBox.onchange = () => {
      try { localStorage.setItem('skt-bm-ruler-share-v1', rsBox.checked ? '1' : '0'); } catch(e){}
      if (!rsBox.checked) this._rulerSend(null);
      else if (this._rulerLast){ const L = this._rulerLegs; this._rulerSend(L && L.length > 1 ? L : [[this._rulerLast[0], this._rulerLast[1]], [this._rulerLast[2], this._rulerLast[3]]], (this._body.querySelector('.bm-measure:not(.remote) .bm-measure-l') || {}).textContent); }
    };
    const flSel = this._body.querySelector('#bm-floor');
    if (flSel) flSel.onchange = () => this._switchFloor(flSel.value);
    const tplSel = this._body.querySelector('#tpl-shape');
    if (tplSel) tplSel.onchange = () => {
      this._tplShape = tplSel.value;
      const w = this._body.querySelector('#tpl-wrap-w'); if (w) w.style.display = tplSel.value === 'line' ? 'inline-flex' : 'none';
      const h = this._body.querySelector('#tpl-wrap-h'); if (h) h.style.display = tplSel.value === 'cyl' ? 'inline-flex' : 'none';
      const l = this._body.querySelector('#tpl-wrap-l'); if (l) l.style.display = tplSel.value === 'lamp' ? 'inline-flex' : 'none';
      const s = this._body.querySelector('#tpl-wrap-s'); if (s) s.style.display = this._tplHas(tplSel.value, 'size') ? 'inline-flex' : 'none';
      const c = this._body.querySelector('#tpl-color'); if (c) c.style.display = this._tplHas(tplSel.value, 'colour') ? '' : 'none';
      this._renderAreas();
      const hn = this._body.querySelector('.map-foot-hint'); if (hn && !document.body.classList.contains('player-mode')) hn.textContent = this._toolHint();
    };
    // A redraw (another device moved a token) rebuilds the stage: the ruler's
    // line comes back rather than vanishing under the player's finger.
    if (this._tool === 'ruler' && this._rulerLast) setTimeout(() => {
      if (this._tool !== 'ruler' || !this._rulerLast) return;
      // (every leg, not the straight line from first to last)
      const L = this._rulerLegs;
      if (L && L.length > 2){ const each = []; for (let i = 1; i < L.length; i++) each.push(this._feetBetweenPts(L[i - 1][0], L[i - 1][1], L[i][0], L[i][1], 0)); this._measureShow(L[0][0], L[0][1], L[L.length - 1][0], L[L.length - 1][1], null, 0, null, 0, 0, { ft: each.reduce((a, b) => a + b, 0), pts: L, legs: each }); }
      else this._measureShow(...this._rulerLast);
    }, 0);
    this._drawRemoteRulers();
    this._drawAllStrokes();
    this._renderTokens();
    // Size the zoom wrappers to match the stage we just built. Must happen
    // BEFORE _render() restores scrollLeft/scrollTop — if the sizer is still
    // 0×0 the browser clamps the restored scroll to 0 and the view jumps to
    // the top-left corner on every re-render.
    this._applyViewScale(null);
    // Viewport-sized layers have to repaint as the viewport moves. Bound once
    // and swapped on re-render, mirroring the _docMouseUp pattern — _setupMap
    // runs on every _render(), so an anonymous handler here would leak one
    // listener per render (the bug npc-library had).
    const scrollHost = b.querySelector('#map-scroll');
    if (scrollHost){
      if (this._onScrollBound) scrollHost.removeEventListener('scroll', this._onScrollBound);
      this._onScrollBound = () => this._onMapScroll();
      scrollHost.addEventListener('scroll', this._onScrollBound, { passive: true });
    }
    // _render() rebuilds the toolbar, so the buttons come back enabled —
    // re-sync them to the actual stack depth.
    this._updateUndoButtons();

    // Default tool is now empty string — tokens are always draggable
    // Tool only controls what happens on canvas click (place PC/NPC or erase)
    if(this._tool==='move') this._tool='';

    // Toolbar actions
    // (the no-map note's "Play on the grid": gone for this visit)
    const nmo = b.querySelector('[data-nomap-off]'); if (nmo) nmo.addEventListener('click', () => { this._noMapHintOff = true; this._render(); });
    b.querySelectorAll('[data-mact]').forEach(btn=>btn.addEventListener('click',e=>{
      e.stopPropagation();
      const act=btn.dataset.mact;
      // Area and Build share the tool: each turns it off if it's the one up,
      // and otherwise brings back its own last shape.
      if(act==='tool-area' || act==='tool-build'){
        const toBuild = act==='tool-build', was = this._tool==='area' ? this._isBuildShape(this._tplShape) : null;
        if (was !== null) this[was ? '_bldShape' : '_aoeShape'] = this._tplShape;
        if (was === toBuild) this._tool = '';
        else {
          this._measureHide();
          this._alignFirstClick = null; this._removeAlignMarker();
          this._tool = 'area'; this._fogTool = false;
          const cur = this._tplShape, isB = s => this._isBuildShape(s);
          this._tplShape = toBuild ? (isB(cur) ? cur : isB(this._bldShape) ? this._bldShape : 'wall')
                                   : (!isB(cur) && cur ? cur : (!isB(this._aoeShape) && this._aoeShape) || 'circle');
        }
        this._render();
      }
      else if(act.startsWith('tool-')){
        const t=act.slice(5);
        // Toggle off if already active
        this._tool=this._tool===t?'':t;
        // (another tool picked: the fog brush is put down, or a press both
        // painted fog and drew)
        if (this._tool) this._fogTool = false;
        if (this._tool !== 'ruler') this._measureHide();
        // Reset alignment-tool transient state when leaving the mode.
        if (this._tool !== 'align'){
          this._alignFirstClick = null;
          this._removeAlignMarker();
        } else if (typeof showToast === 'function') {
          showToast('Align: click two grid intersections. Span MULTIPLE cells for accuracy.');
        }
        // Full re-render so the toolbar reveals/hides tool-specific controls
        // (e.g. the draw color/size pickers) AND the draw canvas's
        // pointer-events flag flips with the new tool state. Without this the
        // pencil tool can't catch clicks because the canvas above it stays
        // pointer-events:none.
        this._render();
      }
      else if(act==='find-walls') this._findWalls();
      else if(act==='sync-combat') this._syncParty();
      else if(act==='dm-sight'){ this._dmSight = !this._dmSight; this._render(); }
      else if(act==='clear-areas'){
        if (!this._areas().length) return;
        this._drawings = this._drawings.filter(s => !(s && s.k === 'tpl' && !this._isFixture(s)));
        this._saveMap(); this._render();
      }
      else if(act==='show-tokens'){
        this._tokensVisible = this._namesVisible = this._pcsVisible = this._npcsVisible = true;
        this._saveMap(); this._render();
      }
      else if(act==='toggle-settings'){
        this._settingsOpen = !this._settingsOpen;
        this._render();
      }
      else if(act==='clear-tokens'){
        showConfirm('Remove all tokens from the battle map?', {title:'Clear tokens', confirmLabel:'Remove', danger:true}).then(ok=>{
          if(!ok) return;
          this._tokens=[]; this._selected=null; this._closePanel(); this._saveMap(); this._render();
        });
      }
      else if(act==='clear-img'){const before=this._snapshotMap();_mapBgImage=null;this._bgMapPath=null;this._saveMap();this._applyBg(stage,W,H);this._render();this._recordSwap(before,'Removed the map picture');}
      else if(act==='pick-map'){this._openMapPicker();}
      else if(act==='map-menu'){
        const r = btn.getBoundingClientRect();
        const items = [{ label: 'Choose a map…', onClick: () => this._openMapPicker() }];
        if (this._uploadUnkept()) items.push({ label: 'Keep this map…', onClick: () => this._saveCurrentAs() });
        if (_mapBgImage) items.push({ label: 'Remove this map image', onClick: () => { const before = this._snapshotMap(); _mapBgImage = null; this._bgMapPath = null; this._saveMap(); this._render(); this._recordSwap(before, 'Removed the map picture'); } });
        items.push({ label: 'Grid, snapping and alignment…', onClick: () => { this._settingsOpen = true; this._render(); } });
        // Floors: a tower's storeys, a ship's decks — one map each, one on
        // everyone's screen at a time.
        const fl = this._floorList();
        items.push({ label: 'Floors ─────', disabled: true });
        if (fl.length > 1) fl.forEach(f => items.push({ label: f.name, checked: f.id === this._floors.active, onClick: () => this._switchFloor(f.id) }));
        items.push({ label: fl.length > 1 ? '+ Add a floor…' : '+ Add a floor (a building of several maps)…', onClick: () => this._addFloor() });
        if (fl.length > 1){
          items.push({ label: 'Rename this floor…', onClick: () => this._renameFloor() });
          items.push({ label: 'Remove this floor…', danger: true, onClick: () => this._removeFloor() });
        }
        // What the players' screens remember of where they've been (sight on).
        if (this._sightSrc().on) items.push({ label: 'Forget what the players have explored…', onClick: async () => {
          // (for good, on every screen: asked first)
          if (typeof showConfirm === 'function' && !(await showConfirm('Every player’s map forgets where they’ve been, and goes dark outside what they see now. This can’t be undone.', { title: 'Forget what they’ve explored', confirmLabel: 'Forget', danger: true }))) return;
          this._exploreEpoch = Date.now(); this._saveMap(); this._render();
          if (typeof showToast === 'function') showToast('The players’ maps forget where they’ve been.');
        } });
        // The ambush sprung: every hidden token onto the players' map at once.
        const hid = (this._tokens || []).filter(t => t && t.hidden);
        if (hid.length) items.push({ label: '👁 Reveal all hidden tokens (' + hid.length + ')', onClick: () => {
          hid.forEach(t => { delete t.hidden; }); this._saveMap(); this._render();
          if (typeof showToast === 'function') showToast(hid.length === 1 ? hid[0].label + ' is on the players’ map' : hid.length + ' tokens are on the players’ map');
        } });
        if (typeof showContextMenu === 'function') showContextMenu(r.left, r.bottom + 4, items);
      }
      else if(act==='toggle-toolbar'){
        this._toolbarHidden = !this._toolbarHidden;
        try { localStorage.setItem('skt-bm-toolbar-hidden', this._toolbarHidden ? '1' : '0'); } catch(e){}
        // Don't auto-refit on the resulting size change — the user wants the
        // current view preserved, not snapped back to fit-from-top-left.
        this._isFitted = false;
        this._render();
      }
      else if(act==='toggle-grid'){
        // Cycle square → hex → none → square
        const next = this._gridType === 'square' ? 'hex' : (this._gridType === 'hex' ? 'none' : 'square');
        this._gridType = next; this._showGrid = next !== 'none'; this._gridAuto = null;
        this._saveMap(); this._render();
      }
      else if(act==='toggle-snap'){this._snapToGrid=!this._snapToGrid;this._saveMap();this._render();}
      else if(act==='reset-align'){
        this._resetAlign();
      }
      else if(act==='clear-draw'){
        if (!this._drawings.length) return;
        showConfirm('Erase every pencil annotation on this map?', {title:'Clear drawings', confirmLabel:'Clear', danger:true}).then(ok=>{
          if(!ok) return;
          this._drawings = this._drawings.filter(s => s && s.k === 'tpl');   // areas have their own clear
          this._saveMap();
          this._render();
        });
      }
      else if(act==='undo'){this._undo();}
      else if(act==='redo'){this._redo();}
      else if(act==='fit-map'){this._fitMapToView();}
      // No fog yet: the map covered, and painting. Fog on: painting started
      // or stopped, the fog kept. (Taking the fog off the map is ⚙'s Fog of
      // War tile.)
      else if(act==='fog-toggle'){
        if (this._fog === null){ this._fog = new Set(); this._fogStrokes = []; this._fogTool = true; this._saveMap(); }
        else this._fogTool = !this._fogTool;
        if (this._fogTool){ this._tool = ''; this._measureHide(); }
        this._render();
      }
      else if(act==='fog-paint'){this._fogTool=!this._fogTool;if(this._fogTool){this._tool='';this._measureHide();}this._render();}
      else if(act==='fog-do-reveal' || act==='fog-do-hide'){ this._fogPaintMode = act==='fog-do-hide' ? 'hide' : 'reveal'; this._saveMap(); this._render(); }
      else if(act==='fog-brush' || act==='fog-box'){ this._fogBox = act==='fog-box'; this._render(); }
      else if(act==='fog-preview'){ this._fogPreview = !this._fogPreview; this._render(); }
      else if(act==='fog-hide-all'){this._fogAll(false);}
      else if(act==='fog-show-all'){this._fogAll(true);}
      else if(act==='open-player'){
        const url=window.location.href.split('?')[0]+'?player=1';
        const w=window.open(url,'skt-player','width=1280,height=720');
        if(!w)showToast('Allow popups to open player view');
      }
      else if(act==='add-party'){
        const pi=+btn.dataset.pi;
        const p=state.party[pi];
        if(!p)return;
        // Drop the token where the DM is LOOKING, not at the top-left corner
        // and not at the middle of the whole map. Zoomed into one room, the
        // token should land in that room — otherwise every add means hunting
        // for the token and dragging it back across the map.
        //
        // _viewCenterStage handles the workspace zoom, the per-device view
        // scale and rotation because it goes through _stagePoint. Falling back
        // to the middle of the map keeps this sane if the view can't be
        // measured (panel not laid out yet).
        const cs2=this._csScreen();
        const centre = this._viewCenterStage()
          || { x: this._cols*cs2/2, y: this._rows*cs2/2 };
        // Spiral out from there so adding the whole party doesn't pile every
        // member onto one square.
        const spot = this._freeCellNear(centre.x, centre.y);
        // (with who it stands for: a character's token placed by hand had no
        // cid, so a rename lost it — the tracker's own always did)
        this._tokens.push({id:uid(),cid:p.id,label:p.name,x:spot.x,y:spot.y,isPC:true,color:'#696969',size:1,dead:false,icon:p.icon||'⚔',portrait:p.portrait||null});
        this._renderTokens();this._saveMap();
        this._render(); // refresh party quick-add row
      }
    }));


    // Map size slider — only present when an image is loaded.
    // `input` fires continuously while dragging; `change` fires on release.
    // Both run the same comprehensive in-place update — no innerHTML thrash,
    // so the slider drag stays smooth and there's no settle-flicker.
    b.querySelector('#map-bg-scale')?.addEventListener('input',e=>{
      this._isFitted = false;
      // Drives _viewScale only. No _scaleTokensTo, no _bgMapScale write —
      // dragging this slider must not move anybody else's tokens.
      this._applyViewScale(parseFloat(e.target.value));
    });
    b.querySelector('#map-bg-scale')?.addEventListener('change',()=>{
      // Persist to the per-device key on release, NOT _saveMap(). Zoom is no
      // longer campaign state.
      this._saveViewState();
    });
    b.querySelector('#fog-radius')?.addEventListener('input',e=>{this._fogRadius=parseInt(e.target.value)||1;const v=b.querySelector('#fog-radius-val');if(v)v.textContent=this._fogSizeWords(this._fogRadius);});
    b.querySelector('#draw-color')?.addEventListener('input',e=>{this._drawColor=e.target.value;});
    b.querySelector('#draw-size')?.addEventListener('change',e=>{this._setDrawSize(parseInt(e.target.value));});

    // Pencil + eraser — mousedown starts an action; subsequent mousemoves
    // continue it. Only active when draw/erase is selected (otherwise
    // pointer-events:none on draw-canvas means we never see events).
    let _curStroke = null;
    drawCanvas.addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      // _stagePoint handles the workspace zoom (CSS scale) AND the stage
      // rotation — plain rect math misplaced draw/erase whenever zoom != 1
      // or the map was rotated.
      const p0 = this._stagePoint(e.clientX, e.clientY, drawCanvas);
      const x = Math.round(p0.x);
      const y = Math.round(p0.y);

      if (this._tool === 'erase'){
        e.preventDefault(); e.stopPropagation();
        // Erase any stroke under the click. If nothing is hit, fall through
        // (return) — token erasing is handled by token mousedown handlers.
        let removed = this._eraseStrokeAt(x, y);
        this._erasingNow = true;   // a gesture: see _gestureBusy
        // Drag-to-erase: keep removing strokes the cursor passes over —
        // along the way between events, not only at them (_eraseAlong).
        let lastE = [e.clientX, e.clientY];
        const onMove = ev => {
          if (this._eraseAlong(lastE[0], lastE[1], ev.clientX, ev.clientY, drawCanvas)) removed = true;
          lastE = [ev.clientX, ev.clientY];
        };
        const onUp = () => {
          document.removeEventListener('mousemove', onMove);
          document.removeEventListener('mouseup', onUp);
          this._erasingNow = false;
          if (removed) this._saveMap();
        };
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
        return;
      }

      if (this._tool === 'area'){
        e.preventDefault(); e.stopPropagation();
        this._areaPointerDown(x, y, e.clientX, e.clientY, false);
        return;
      }
      // Ruler: drag to measure. The line stays until the next measurement or
      // until the tool is put down; it's this screen's alone, nothing syncs.
      if (this._tool === 'ruler'){
        e.preventDefault(); e.stopPropagation();
        const a = this._rulerPoint(x, y);
        this._rulerDrag(a.x, a.y, false, null, x, y);
        return;
      }
      if (this._tool !== 'draw') return;
      e.preventDefault(); e.stopPropagation();
      _curStroke = { c: this._drawColor, s: this._drawSize, p: [x, y], at: Date.now() };
      this._drawings.push(_curStroke);
      // Live broadcast throttle — push a stroke-tick to player tabs at most
      // 10 fps. Keeps Firebase write traffic minimal while still feeling live.
      let _lastTick = 0;
      const tickIfDue = () => {
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        if (now - _lastTick < 100) return;
        _lastTick = now;
        this._broadcastStrokeTick(_curStroke);
      };
      // Send the initial point so a freshly-joined player sees the dot.
      this._broadcastStrokeTick(_curStroke);
      const onMove = ev => {
        if (!_curStroke) return;
        const mp = this._stagePoint(ev.clientX, ev.clientY, drawCanvas);
        const x2 = Math.round(mp.x);
        const y2 = Math.round(mp.y);
        const lp = _curStroke.p;
        const lx = lp[lp.length-2], ly = lp[lp.length-1];
        if (Math.abs(x2 - lx) + Math.abs(y2 - ly) < 3) return; // sample-down
        lp.push(x2, y2);
        this._drawStrokeIncremental(drawCanvas, _curStroke);
        tickIfDue();
      };
      const onUp = () => {
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
        _curStroke = null;
        // Clear the live preview slot, then push the canonical state with
        // the new stroke now in _drawings.
        this._broadcastStrokeEnd();
        this._saveMap();
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
    });

    // Touch parity — phones/tablets don't fire mouse events on canvas, so the
    // draw/erase tools were silently dead. Wire the same start/move/end flow
    // off touchstart/touchmove/touchend. Single-finger only — multi-touch
    // pinch/pan is handled at the workspace level above.
    drawCanvas.addEventListener('touchstart', e => {
      if (e.touches.length !== 1) return;
      const touch = e.touches[0];
      // Same zoom+rotation-aware conversion as the mouse path above.
      const p0 = this._stagePoint(touch.clientX, touch.clientY, drawCanvas);
      const x = Math.round(p0.x);
      const y = Math.round(p0.y);

      if (this._tool === 'erase'){
        e.preventDefault(); e.stopPropagation();
        let removed = this._eraseStrokeAt(x, y);
        this._erasingNow = true;   // a gesture: see _gestureBusy
        let lastE = [touch.clientX, touch.clientY];
        const onMove = ev => {
          if (ev.touches.length !== 1) return;
          ev.preventDefault();
          const t2 = ev.touches[0];
          if (this._eraseAlong(lastE[0], lastE[1], t2.clientX, t2.clientY, drawCanvas)) removed = true;
          lastE = [t2.clientX, t2.clientY];
        };
        const onEnd = () => {
          document.removeEventListener('touchmove', onMove);
          document.removeEventListener('touchend', onEnd);
          document.removeEventListener('touchcancel', onEnd);
          this._erasingNow = false;
          if (removed) this._saveMap();
        };
        document.addEventListener('touchmove', onMove, { passive:false });
        document.addEventListener('touchend', onEnd);
        document.addEventListener('touchcancel', onEnd);
        return;
      }

      if (this._tool === 'area'){
        e.preventDefault(); e.stopPropagation();
        this._areaPointerDown(x, y, touch.clientX, touch.clientY, true);
        return;
      }
      if (this._tool === 'ruler'){
        e.preventDefault(); e.stopPropagation();
        const a = this._rulerPoint(x, y);
        this._rulerDrag(a.x, a.y, true, null, x, y);
        return;
      }
      if (this._tool !== 'draw') return;
      e.preventDefault(); e.stopPropagation();
      _curStroke = { c: this._drawColor, s: this._drawSize, p: [x, y], at: Date.now() };
      this._drawings.push(_curStroke);
      let _lastTick = 0;
      const tickIfDue = () => {
        const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
        if (now - _lastTick < 100) return;
        _lastTick = now;
        this._broadcastStrokeTick(_curStroke);
      };
      this._broadcastStrokeTick(_curStroke);
      const onMove = ev => {
        if (!_curStroke || ev.touches.length !== 1) return;
        ev.preventDefault();
        const t2 = ev.touches[0];
        const mp = this._stagePoint(t2.clientX, t2.clientY, drawCanvas);
        const x2 = Math.round(mp.x);
        const y2 = Math.round(mp.y);
        const lp = _curStroke.p;
        const lx = lp[lp.length-2], ly = lp[lp.length-1];
        if (Math.abs(x2 - lx) + Math.abs(y2 - ly) < 3) return;
        lp.push(x2, y2);
        this._drawStrokeIncremental(drawCanvas, _curStroke);
        tickIfDue();
      };
      const onEnd = () => {
        document.removeEventListener('touchmove', onMove);
        document.removeEventListener('touchend', onEnd);
        document.removeEventListener('touchcancel', onEnd);
        _curStroke = null;
        this._broadcastStrokeEnd();
        this._saveMap();
      };
      document.addEventListener('touchmove', onMove, { passive:false });
      document.addEventListener('touchend', onEnd);
      document.addEventListener('touchcancel', onEnd);
    }, { passive:false });


    // Update stage cursor when fog tool active
    if(this._fogTool || this._tool==='align') stage.style.cursor='crosshair';
    else stage.style.cursor='default';

    // Canvas click = place token when in add-pc/add-npc mode
    canvas.addEventListener('click',e=>{
      if(this._drag?.moved) return;
      // Zoom + rotation-aware conversion (see _stagePoint).
      const _cp = this._stagePoint(e.clientX, e.clientY, canvas);
      let cx=_cp.x, cy=_cp.y;
      // Two-click grid alignment mode — click two opposite corners of one
      // cell on the printed map grid; we infer cell size + offset from that.
      if (this._tool === 'align' && _mapBgImage){
        const scale = this._bgMapScale || 1;
        const ix = cx / scale, iy = cy / scale; // image-pixel space
        if (!this._alignFirstClick){
          this._alignFirstClick = { ix, iy, cx, cy };
          this._showAlignMarker(cx, cy);
          if (typeof showToast === 'function') showToast('Now click another intersection. Spanning multiple cells = more accurate.');
          return;
        }
        const a = this._alignFirstClick;
        const dxImg = Math.abs(ix - a.ix), dyImg = Math.abs(iy - a.iy);
        // Estimate how many cells the user spanned on each axis using the
        // CURRENT cellSize as a hint. Then ask them to confirm/correct via
        // a small prompt — this is what fixes the "drifts further out"
        // bug: measuring N cells instead of 1 divides the alignment error
        // by N. Decimal cellSize (no rounding) eliminates the rest.
        const cur = this._cellSize || 50;
        const guessNx = Math.max(1, Math.round(dxImg / cur));
        const guessNy = Math.max(1, Math.round(dyImg / cur));
        const askAndApply = (nx, ny) => {
          // Don't round — the renderer takes a fractional cellSize, so honor a
          // fractional span (e.g. the user measured 2.5 cells). Rounding here
          // threw away the precision the multi-cell measurement was meant to buy.
          nx = Math.max(0.1, parseFloat(nx) || 1);
          ny = Math.max(0.1, parseFloat(ny) || 1);
          // Cell size on each axis. They SHOULD be equal for a square grid;
          // averaging cancels any small click error. Keep as a float — the
          // canvas renderer accepts fractional values just fine.
          const csX = dxImg / nx;
          const csY = dyImg / ny;
          const newCs = Math.max(8, (csX + csY) / 2);
          const minIx = Math.min(ix, a.ix), minIy = Math.min(iy, a.iy);
          this._cellSize = newCs;
          this._gridOffsetX = this._wrapOff(minIx, newCs);
          this._gridOffsetY = this._wrapOff(minIy, newCs);
          this._alignFirstClick = null;
          this._tool = '';
          this._removeAlignMarker();
          this._fitGridToBg();
          this._saveMap();
          this._render();
          if (typeof showToast === 'function') showToast('Grid aligned: ' + newCs.toFixed(2) + 'px cells');
        };
        // Skip the prompt only when the user picked two corners of a
        // single cell (the original UX). For multi-cell spans, confirm
        // the count so we compute cellSize correctly.
        if (guessNx <= 1 && guessNy <= 1){
          askAndApply(1, 1);
        } else if (typeof showModal === 'function'){
          showModal('Align grid', [
            { id: 'nx', label: 'Cells spanned horizontally', type: 'number', value: guessNx, min: 1, max: 200 },
            { id: 'ny', label: 'Cells spanned vertically',   type: 'number', value: guessNy, min: 1, max: 200 },
          ], 'Align').then(res => {
            if (!res){
              // User cancelled — reset transient state without applying.
              this._alignFirstClick = null;
              this._tool = '';
              this._removeAlignMarker();
              this._render();
              return;
            }
            askAndApply(parseFloat(res.nx), parseFloat(res.ny));
          });
        } else {
          askAndApply(guessNx, guessNy);
        }
        return;
      }
      if(!this._tool||this._tool==='erase') return;
      const csClick = this._csScreen();
      if(cx<0||cy<0||cx>this._cols*csClick||cy>this._rows*csClick) return;
      // Snap to grid cell center if snap is on (Shift inverts).
      const wantSnap = e.shiftKey ? !this._snapToGrid : this._snapToGrid;
      if (wantSnap){ const sp = this._snapPt(cx, cy, 1); cx = sp.x; cy = sp.y; }
      // Dedupe: don't place a new token directly on top of an existing one.
      if(this._tokens.find(t => Math.abs((t.x||0)-cx) < csClick/2 && Math.abs((t.y||0)-cy) < csClick/2)) return;
      const isPC=this._tool==='add-pc';
      // An NPC can go down already hidden: the ambush the players haven't seen.
      // The monsters of the books in use, offered as the name is typed: a
      // name that's a stat block's goes into the fight with it (Add to the
      // fight), and "Orge" typed by hand found nothing. The party's names
      // for + PC.
      const names = isPC ? (state.party || []).filter(p => p && !p.foe).map(p => p.name)
        : [...new Set((typeof sktMonsterPool === 'function' ? sktMonsterPool('encounter') : []).map(d => d && d.name).filter(Boolean))].sort();
      showModal((isPC?'Place PC':'Place NPC'),[
        {id:'label',label:'Name',type:'text',value:'',placeholder:isPC?'PC name':'Enemy name — a monster’s, or anyone’s',list:names}
      ].concat(isPC ? [] : [{id:'hid',label:'Hidden from the players',type:'checkbox',value:false}]),'Place').then(r2=>{
        if(!r2||!r2.label)return;
        const tk = {id:uid(),label:r2.label,x:cx,y:cy,isPC,color:'#696969',size:1,dead:false};
        if (r2.hid) tk.hidden = true;
        // Named for a monster in the books ("Goblin", "Ogre 2"): it looks like
        // one from the start — its picture, its size, the enemy's colour —
        // not a grey disc until it joins the fight. Large is set on a grid
        // corner, as a dragged one is.
        if (!isPC && typeof sktMonsterPool === 'function'){
          const nm = String(r2.label).trim().replace(/\s+\d+$/, '').toLowerCase();
          const m = sktMonsterPool('encounter').find(d => String(d.name).toLowerCase() === nm);
          if (m){
            sktDressToken(tk, { name: m.name, isPC: false, cls: 'enemy', portrait: sktMonsterPortrait(m), size: m._raw && m._raw.size ? String(m._raw.size) : undefined });
            if (wantSnap && +tk.size !== 1){ const sp = this._snapPt(tk.x, tk.y, tk.size); tk.x = sp.x; tk.y = sp.y; }
          }
        }
        this._tokens.push(tk);
        this._renderTokens();this._saveMap();
      });
    });

    // Fog painting — mousedown + drag. _fog holds REVEALED cells. Reveal
    // mode adds to the set (clears fog), Hide mode removes from the set
    // (re-fogs cells the player had seen).
    const fogPaint=(e, start)=>{
      if(!this._fogTool||this._fog===null)return;
      // Zoom + rotation-aware conversion (see _stagePoint) — plain rect math
      // painted the wrong cells whenever zoom != 1 or the map was rotated.
      const _sp = this._stagePoint(e.clientX, e.clientY, canvas);
      const ex = _sp.x;
      const ey = _sp.y;
      // Recompute `cs` per event rather than trusting the closure's copy,
      // captured once at _setupMap time. A map swap or an Align adjustment
      // changes _cellSize/_bgMapScale without re-running _setupMap, and a
      // stale cs makes every `(e.clientX-r.left)/cs` division land on the
      // wrong cell (and the brush cover a wrong-sized area).
      const cs = this._csScreen();
      const radius=this._fogRadius||1;
      // Alt does the opposite for as long as it's held: a stray reveal
      // covered again without going back to Hide and then to Reveal.
      const mode  = (this._fogPaintMode === 'hide') !== !!e.altKey ? 'hide' : 'reveal';
      // A box: the corner pressed, and the box drawn as it's dragged; the
      // squares change as it's let go (_docMouseUp).
      if (this._fogBox){
        if (start) this._fogBoxDrag = { a: { x: ex, y: ey }, b: { x: ex, y: ey }, mode };
        else if (this._fogBoxDrag) this._fogBoxDrag.b = { x: ex, y: ey };
        if (this._fogBoxDrag) this._fogBoxShow(this._fogBoxDrag.a, this._fogBoxDrag.b);
        return;
      }
      const shape = this._fogBrushShape || 'square';
      const free = (this._fogBrushMode || 'grid') === 'free';
      // Free brush radius (in cells): matches grid coverage roughly —
      // radius=1 → 0.5 cell radius (1-cell diameter), radius=5 → 4.5 cell radius.
      const rCells = Math.max(0.25, radius - 0.5);
      // The way from the last point painted, not only the points the mouse
      // reports: a quick sweep sends a few events far apart, and only those
      // were painted — a flick across 12 squares revealed 4, a dotted line of
      // fog left between (measured). Stamps three quarters of a brush apart (the
      // line's edge waves by 7%; half a square on the grid). A free stamp nearer the last than that adds nothing new:
      // skipped — every mouse event was a stroke, saved and sent to every
      // screen (3000 of them, 256 KB, a 25 ms redraw, from one long sweep).
      const step = (free ? Math.max(0.2, rCells * 0.75) : 0.5) * cs;
      const last = start ? null : this._fogLast;
      if (free && last && Math.hypot(ex - last.x, ey - last.y) < step) return;
      const pts = [];
      if (last && free){
        // a stamp each step from the last, the rest carried to the next move
        const d = Math.hypot(ex - last.x, ey - last.y), ux = (ex - last.x) / d, uy = (ey - last.y) / d;
        for (let k = 1; k * step <= d + 0.01; k++) pts.push([last.x + ux * step * k, last.y + uy * step * k]);
      } else if (last){ const d = Math.hypot(ex - last.x, ey - last.y), n = Math.max(1, Math.ceil(d / step)); for (let i = 1; i <= n; i++) pts.push([last.x + (ex - last.x) * i / n, last.y + (ey - last.y) * i / n]); }
      else pts.push([ex, ey]);
      this._fogLast = free && pts.length ? { x: pts[pts.length - 1][0], y: pts[pts.length - 1][1] } : { x: ex, y: ey };
      // Free mode — record a pixel-level stroke in cell-fraction coords so it
      // survives zoom. The fog canvas redraw paints these on top of the
      // cell-based reveal pass.
      if (free){
        pts.forEach(([px, py]) => this._fogStrokes.push({ xc: px / cs, yc: py / cs, r: rCells, op: mode, shape }));
        // Repaint locally every move so the DM gets immediate feedback —
        // batched to one redraw per frame. Defer the broadcast until mouseup
        // (handled below) to avoid hammering BroadcastChannel/Firebase.
        this._invalidate({fog:true});
        this._fogStrokeDirty = true;
        return;
      }
      // Grid mode — snap to cells. Optional circle shape skips corner cells
      // outside (radius - 0.5)² distance from the brush center.
      // Honor the Align-tool grid offset so revealed cells land on the DRAWN
      // grid squares, not the raw 0,0 origin. _drawGrid offsets its lines the
      // same way and _drawFog mirrors this when rendering — without it, an
      // aligned grid (non-zero offset) reveals shifted off the squares.
      const _fpScale = _mapBgImage ? (this._bgMapScale || 1) : 1;
      const offX = (((this._gridOffsetX || 0) * _fpScale) % cs + cs) % cs;
      const offY = (((this._gridOffsetY || 0) * _fpScale) % cs + cs) % cs;
      const r2 = (radius - 0.5) * (radius - 0.5);
      let changed=false;
      for (const [px, py] of pts){
      const gx=Math.floor((px-offX)/cs);
      const gy=Math.floor((py-offY)/cs);
      for(let dx=-radius+1;dx<radius;dx++){
        for(let dy=-radius+1;dy<radius;dy++){
          if (shape === 'circle' && (dx*dx + dy*dy) > r2) continue;
          const nx=gx+dx, ny=gy+dy;
          if(nx>=0&&ny>=0&&nx<this._cols&&ny<this._rows){
            const key=nx+','+ny;
            if (mode === 'hide'){
              if (this._fog.has(key)){ this._fog.delete(key); changed=true; }
            } else {
              if (!this._fog.has(key)){ this._fog.add(key); changed=true; }
            }
          }
        }
      }
      }
      if(changed){this._invalidate({fog:true});this._broadcastThrottled();}
    };
    canvas.addEventListener('mousedown',e=>{
      if (e.button !== 0) return; // middle/right click handled by pan logic below
      if(!this._fogTool||this._tool==='add-pc'||this._tool==='add-npc')return;
      e.stopPropagation();e.preventDefault();
      this._isPainting=true;
      fogPaint(e, true);
    });
    canvas.addEventListener('mousemove',e=>{
      if(this._isPainting&&this._fogTool)fogPaint(e);
      if(this._fogTool&&this._fog!==null)this._fogCursorAt(e, canvas);
      // Cell-highlight hover tracking. Cheap: only updates when the cell
      // under the cursor actually changes, then repaints the grid canvas.
      if (this._cellHighlight){
        const _hp = this._stagePoint(e.clientX, e.clientY, canvas);
        const cell = this._cellAtPx(_hp.x, _hp.y);
        const prev = this._hoverCell;
        const same = prev && cell && (
          (cell.col!=null && prev.col===cell.col && prev.row===cell.row) ||
          (cell.q!=null   && prev.q===cell.q     && prev.r===cell.r)
        );
        if (!same){
          this._hoverCell = cell;
          this._invalidate({grid:true});
        }
      }
    });
    canvas.addEventListener('mouseleave',()=>{
      this._fogCursorAt(null);
      if (this._cellHighlight && this._hoverCell){
        this._hoverCell = null;
        this._invalidate({grid:true});
      }
    });
    // One document-level mouseup total — _setupMap() runs on every _render(),
    // so an anonymous listener here accumulated one copy per render and was
    // never removed on unmount. Swap the old one out before re-adding.
    if (this._docMouseUp) document.removeEventListener('mouseup', this._docMouseUp);
    this._docMouseUp = ()=>{
      if(this._isPainting){
        this._isPainting=false;
        const bx = this._fogBoxDrag; this._fogBoxDrag = null; this._fogBoxShow(null);
        if (bx && this._fogBoxApply(bx.a, bx.b, bx.mode)){ this._drawFog(); this._saveMap(); this._broadcast(); return; }
        this._saveMap();
        // Free-mode painting deferred broadcast for performance — flush
        // a single payload now so players see the completed stroke.
        if (this._fogStrokeDirty){
          this._fogStrokeDirty = false;
          this._broadcast();
        }
      }
    };
    document.addEventListener('mouseup', this._docMouseUp);

    // Touch fog painting — mirror the mouse handlers so mobile/tablet DMs can
    // reveal/hide fog with a finger. fogPaint() reads clientX/clientY, which a
    // Touch object carries too, so we forward e.touches[0] straight through.
    // Single-finger only: 2-finger gestures fall through (pinch-zoom is gated
    // off while a fog tool is active, but we leave the door open for it).
    canvas.addEventListener('touchstart',e=>{
      if(!this._fogTool||this._tool==='add-pc'||this._tool==='add-npc')return;
      if(e.touches.length!==1)return;
      e.stopPropagation();e.preventDefault();
      this._isPainting=true;
      fogPaint(e.touches[0], true);
    },{ passive:false });
    canvas.addEventListener('touchmove',e=>{
      if(!this._isPainting||!this._fogTool)return;
      if(e.touches.length!==1)return;
      e.preventDefault();
      fogPaint(e.touches[0]);
    },{ passive:false });
    const endFogTouch=()=>{
      if(this._isPainting){
        this._isPainting=false;
        const bx = this._fogBoxDrag; this._fogBoxDrag = null; this._fogBoxShow(null);
        if (bx && this._fogBoxApply(bx.a, bx.b, bx.mode)){ this._drawFog(); this._saveMap(); this._broadcast(); return; }
        this._saveMap();
        if(this._fogStrokeDirty){this._fogStrokeDirty=false;this._broadcast();}
      }
    };
    canvas.addEventListener('touchend',endFogTouch);
    canvas.addEventListener('touchcancel',endFogTouch);

    // Click empty stage = deselect
    stage.addEventListener('click',e=>{
      if(e.target!==canvas&&e.target!==stage) return;
      if(this._drag?.moved) return;
      this._selected=null;this._closePanel();this._renderTokens();
    });

    // ─── Map zoom/pan inside the panel ──────────────────────────────────────
    const scrollEl = b.querySelector('#map-scroll');
    // Wheel = zoom map content (cursor-centered). Ctrl+wheel still bubbles
    // up to zoom-pan.js for whole-workspace zoom.
    let _wheelTimer = null;
    scrollEl.addEventListener('wheel', e => {
      if (e.ctrlKey) return; // hand off to workspace zoom
      if (!_mapBgImage) return; // nothing to zoom without a map
      e.preventDefault();
      const oldScale = this._viewScale || 1;
      const factor = e.deltaY < 0 ? 1.1 : (1/1.1);
      const newScale = this._clampView(oldScale * factor);
      if (newScale === oldScale) return;

      const rect = scrollEl.getBoundingClientRect();
      // scrollLeft/scrollTop are in #map-sizer units — stage px × viewScale —
      // while clientX is screen space. Divide by the WORKSPACE zoom only:
      // #map-scroll sits inside the workspace transform but outside the map
      // one, so _viewScale must not appear here. It is already carried by
      // oldScale/newScale below, which is what makes the anchor math work.
      const _wz = ((typeof getZoom === 'function') ? (getZoom() || 1) : 1) * (typeof sktPageZoom === 'function' ? sktPageZoom() : 1);
      const cx = (e.clientX - rect.left)/_wz, cy = (e.clientY - rect.top)/_wz;
      // Stage-space point under the cursor before the zoom.
      const off0 = this._sizerOff(scrollEl);
      const imgX = (scrollEl.scrollLeft + cx - off0.x) / oldScale;
      const imgY = (scrollEl.scrollTop  + cy - off0.y) / oldScale;

      this._isFitted = false; // manual zoom — panel resize should not re-fit
      // Display-only. No _scaleTokensTo: token coordinates are in stage space
      // and stage space does not move when this device zooms.
      this._applyViewScale(newScale);
      const off1 = this._sizerOff(scrollEl);
      scrollEl.scrollLeft = imgX * newScale - cx + off1.x;
      scrollEl.scrollTop  = imgY * newScale - cy + off1.y;

      // Persist to the per-device key on settle. Note what is NOT here any
      // more: _saveMap(), which used to ship the whole battlemap blob
      // (tokens + fog + strokes + drawings) to Firebase on every wheel spin.
      clearTimeout(_wheelTimer);
      _wheelTimer = setTimeout(() => { this._saveViewState(); }, 180);
    }, { passive:false });

    // Pan: middle-click drag, right-click drag, or left-click drag on empty
    // stage when no placement/draw/erase tool is active. Tokens stop event
    // propagation themselves so they keep owning their own clicks.
    const panStart = (e) => {
      // Skip clicks on tokens (they have their own mousedown that calls
      // stopPropagation, but defensive in case anything bubbles).
      if (e.target.closest('.map-token')) return false;
      // Skip clicks on overlay buttons (e.g. the floating "Show toolbar" toggle).
      if (e.target.closest('button')) return false;
      e.preventDefault();
      // Once the user starts panning by hand, stop the resize observer from
      // auto-refitting on subsequent layout changes (panel resize, click-back,
      // toolbar toggle). The user clearly has a preferred view now.
      this._isFitted = false;
      const startX = e.clientX, startY = e.clientY;
      const startScrollX = scrollEl.scrollLeft, startScrollY = scrollEl.scrollTop;
      let didMove = false;
      scrollEl.style.cursor = 'grabbing';
      // (a pan in hand: the map doesn't slide off to whose turn came up)
      this._panning = true;
      // (the scroll box's pixels are the workspace's and the page's, unzoomed:
      // a screen pixel of pointer is 1 / both of them — the wheel's rule)
      const pz = this._panZoom();
      const onMove = ev => {
        const dx = ev.clientX - startX, dy = ev.clientY - startY;
        if (!didMove && Math.abs(dx)+Math.abs(dy) < 3) return;
        didMove = true;
        scrollEl.scrollLeft = startScrollX - dx / pz;
        scrollEl.scrollTop  = startScrollY - dy / pz;
      };
      const onUp = () => {
        scrollEl.style.cursor = '';
        this._panning = false;
        document.removeEventListener('mousemove', onMove);
        document.removeEventListener('mouseup', onUp);
      };
      document.addEventListener('mousemove', onMove);
      document.addEventListener('mouseup', onUp);
      return true;
    };
    scrollEl.addEventListener('mousedown', e => {
      // Middle/right always pan
      if (e.button === 1 || e.button === 2){ panStart(e); return; }
      // Left-click pan only when no other tool wants the click
      if (e.button === 0 && !this._tool && !this._fogTool){ panStart(e); }
    });
    // Suppress browser context menu so right-click drag is usable — but a
    // right-click on a door's handle (not a drag) is the door's menu, with
    // its lock, whatever tool is up. The DM's.
    scrollEl.addEventListener('mousedown', e => { if (e.button === 2) this._rcAt = { x: e.clientX, y: e.clientY }; }, true);
    scrollEl.addEventListener('contextmenu', e => {
      e.preventDefault();
      const r0 = this._rcAt; this._rcAt = null;
      if (r0 && Math.hypot(e.clientX - r0.x, e.clientY - r0.y) > 6) return;
      this._doorMenuAt(e.clientX, e.clientY);
    });
    // Where the pointer is on the map, for Ctrl+V (none once it's left).
    // (kept on screen and turned into the map's place when it's wanted, so a
    // scroll under a still pointer doesn't leave it stale)
    scrollEl.addEventListener('mousemove', e => { this._hoverAt = { cx: e.clientX, cy: e.clientY }; });
    scrollEl.addEventListener('mouseleave', () => { this._hoverAt = null; });
    // Hold still on the map with no tool up — the mouse button or a finger,
    // half a second — and it pings: a pulse there on every screen for a few
    // seconds, with who made it. "Here", the way a finger on the table says
    // it: where the trap is, where I'm going. (A token held opens its panel;
    // tokens keep their own presses, so they never get here.)
    const holdStart = (cx, cy, target, touch) => {
      if (this._tool || this._fogTool || this._movingEntry || this._wallFind || this._wallErasing) return;
      if (target && target.closest && (target.closest('.map-token') || target.closest('button'))) return;
      clearTimeout(this._holdT);
      // The spot pressed, read now: where the finger went down, even if the
      // view is still settling from a zoom when the half second is up.
      const stage0 = b.querySelector('#map-stage'), at = stage0 && this._stagePoint(cx, cy, stage0);
      if (!at) return;
      const mvEv = touch ? 'touchmove' : 'mousemove', upEv = touch ? 'touchend' : 'mouseup';
      // Let go before the half second, without moving: a tap — on a door's
      // handle, that opens or closes it.
      let live = true;
      const stop = () => {
        live = false;
        clearTimeout(this._holdT);
        document.removeEventListener(mvEv, mv); document.removeEventListener(upEv, up);
        if (touch) document.removeEventListener('touchcancel', stop);
      };
      const up = () => { const tap = live; stop(); if (tap) this._tapMap(at.x, at.y, cx, cy); };
      const mv = ev => {
        const p = ev.touches ? ev.touches[0] : ev;
        if (!p || (ev.touches && ev.touches.length > 1) || Math.hypot(p.clientX - cx, p.clientY - cy) > 8) stop();
      };
      document.addEventListener(mvEv, mv, { passive: true });
      document.addEventListener(upEv, up);
      if (touch) document.addEventListener('touchcancel', stop);
      this._holdT = setTimeout(() => {
        stop();
        if (this._doorMenuAt(cx, cy)) return;
        this._ping(at.x, at.y);
      }, 550);
    };
    // (A phone follows a tap with a made-up mouse press at the same spot; it
    // would be a second tap, and the door it opened would shut again.)
    scrollEl.addEventListener('mousedown', e => { if (e.button === 0 && Date.now() - (this._touchAt || 0) > 800) holdStart(e.clientX, e.clientY, e.target, false); });
    // Shift+drag on the bare map (the DM's, no tool up): a box, and the tokens in it join the group.
    if (!b._groupBoxWired && !document.body.classList.contains('player-mode')){
      b._groupBoxWired = true;
      this._boxOnMap(e => !!(e && e.shiftKey) && !this._tool && !this._fogTool && !this._wallFind && !this._wallErasing && !(e.target && e.target.closest && e.target.closest('.map-token')),
        (box, rect) => { rect.remove(); this._groupBox(box); });
    }
    scrollEl.addEventListener('touchstart', e => {
      this._touchAt = Date.now();
      if (e.touches.length === 1) holdStart(e.touches[0].clientX, e.touches[0].clientY, e.target, true);
      else clearTimeout(this._holdT);   // a pinch
    }, { passive: true });

    // ─── Touch support: 1-finger pan, 2-finger pinch-zoom ──────────────────
    // Only fires if the touch began on the map background (not a token —
    // those have their own touchstart that calls stopPropagation).
    let _touchPan = null;     // { startX, startY, startScrollX, startScrollY }
    let _touchPinch = null;   // { startDist, startScale, anchorX, anchorY }
    const touchDistance = (a, b) => Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
    const touchMidpoint = (a, b, rect) => ({
      x: (a.clientX + b.clientX)/2 - rect.left,
      y: (a.clientY + b.clientY)/2 - rect.top,
    });
    scrollEl.addEventListener('touchstart', e => {
      // Skip if a tool is engaged (draw/erase/fog) — those need direct touches.
      if (this._tool || this._fogTool) return;
      if (e.touches.length === 1){
        const t = e.touches[0];
        _touchPan = {
          startX: t.clientX, startY: t.clientY,
          startScrollX: scrollEl.scrollLeft, startScrollY: scrollEl.scrollTop,
          didMove: false, pz: this._panZoom(),
        };
      } else if (e.touches.length === 2){
        e.preventDefault();
        const rect = scrollEl.getBoundingClientRect(), pz = this._panZoom();
        const mid0 = touchMidpoint(e.touches[0], e.touches[1], rect), mid = { x: mid0.x / pz, y: mid0.y / pz };
        _touchPan = null; // pinch supersedes pan
        _touchPinch = {
          startDist: touchDistance(e.touches[0], e.touches[1]),
          startScale: this._viewScale || 1,
          anchorX: mid.x, anchorY: mid.y,
          // Stage-space point under the pinch center, captured at the start.
          imgX: (scrollEl.scrollLeft + mid.x - this._sizerOff(scrollEl).x) / (this._viewScale || 1),
          imgY: (scrollEl.scrollTop  + mid.y - this._sizerOff(scrollEl).y) / (this._viewScale || 1),
        };
        this._isFitted = false;
      }
    }, { passive: false });
    scrollEl.addEventListener('touchmove', e => {
      if (_touchPinch && e.touches.length === 2){
        e.preventDefault();
        const dist = touchDistance(e.touches[0], e.touches[1]);
        if (!_mapBgImage) return;
        // One zoom a frame: a finger reports two or more moves a frame (120 Hz
        // screens), and each laid the map out again.
        _touchPinch.ratio = dist / _touchPinch.startDist;
        if (_touchPinch.raf) return;
        const pin = _touchPinch;
        pin.apply = () => {
          pin.raf = 0;
          const newScale = this._clampView(pin.startScale * pin.ratio);
          // Display-only, exactly like the wheel path — a player pinching their
          // phone must not rescale the DM's tokens.
          this._applyViewScale(newScale);
          const po = this._sizerOff(scrollEl);
          scrollEl.scrollLeft = pin.imgX * newScale - pin.anchorX + po.x;
          scrollEl.scrollTop  = pin.imgY * newScale - pin.anchorY + po.y;
        };
        pin.raf = requestAnimationFrame(() => { if (_touchPinch === pin) pin.apply(); });
      } else if (_touchPan && e.touches.length === 1){
        const t = e.touches[0];
        const dx = t.clientX - _touchPan.startX, dy = t.clientY - _touchPan.startY;
        if (!_touchPan.didMove && Math.abs(dx)+Math.abs(dy) < 6) return;
        _touchPan.didMove = true;
        this._isFitted = false;
        e.preventDefault();
        scrollEl.scrollLeft = _touchPan.startScrollX - dx / _touchPan.pz;
        scrollEl.scrollTop  = _touchPan.startScrollY - dy / _touchPan.pz;
      }
    }, { passive: false });
    const endTouch = () => {
      // (the last step of the pinch, if it hasn't been drawn yet)
      if (_touchPinch && _touchPinch.raf){ cancelAnimationFrame(_touchPinch.raf); _touchPinch.apply(); }
      if (_touchPinch){
        // Per-device key, not _saveMap(). Nothing synced changed.
        this._saveViewState();
      }
      _touchPan = null;
      _touchPinch = null;
    };
    scrollEl.addEventListener('touchend', endTouch);
    scrollEl.addEventListener('touchcancel', endTouch);

    // ─── Drop zone: drop a Party member, Bestiary monster, or quick-add ─────
    // ─── button anywhere on the map to place a token at the cursor. ────────
    const dropTypes = ['application/x-skt-party-pi', 'application/x-skt-bestiary-mid'];
    const hasTokenDrop = (e) => dropTypes.some(t => e.dataTransfer.types.includes(t));
    // A picture dragged from the computer: the DM's new map. (Unhandled, the
    // browser opened the picture in place of the whole site.)
    const hasFileDrop = (e) => !document.body.classList.contains('player-mode') && [...(e.dataTransfer.types || [])].includes('Files');
    scrollEl.addEventListener('dragover', e => {
      if (hasFileDrop(e)){ e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; scrollEl.classList.add('map-drop-active'); return; }
      if (!hasTokenDrop(e)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      scrollEl.classList.add('map-drop-active');
    });
    scrollEl.addEventListener('dragleave', e => {
      if (e.target === scrollEl) scrollEl.classList.remove('map-drop-active');
    });
    scrollEl.addEventListener('drop', e => {
      scrollEl.classList.remove('map-drop-active');
      if (hasFileDrop(e)){
        e.preventDefault(); e.stopPropagation();
        const file = [...(e.dataTransfer.files || [])][0];
        if (!file) return;
        // Dropped on a creature: its picture, not a new map.
        const onTok = e.target && e.target.closest && e.target.closest('.map-token');
        const dropT = onTok && (this._tokens || []).find(k => String(k.id) === onTok.dataset.tid);
        if (dropT){
          if (dropT.isPC){ showToast('A character’s picture is the one on their sheet: change it there.'); return; }
          this._setTokenPicture(dropT, file); return;
        }
        if (!/^image\//.test(file.type || '')){ showToast('That isn’t a picture: drop a PNG, JPG or WebP map.'); return; }
        // A new map clears this one's walls, doors, drawings and fog, and
        // that can't be undone: ask, when there's something to lose.
        const lose = (this._drawings || []).length || this._fog;
        const go = () => this._useImageFile(file);
        if (!lose || typeof showConfirm !== 'function'){ go(); return; }
        showConfirm('Use “' + file.name + '” as the map? The walls, doors, areas, drawings and fog on this one are cleared. To keep a copy, save it first: Map ▾ → Keep this map (or Choose a map… → Save current as…).', { title: 'New map', confirmLabel: 'Use it' })
          .then(ok => { if (ok) go(); });
        return;
      }
      if (!hasTokenDrop(e)) return;
      e.preventDefault(); e.stopPropagation();
      // Compute drop position in stage coordinates (zoom + rotation aware).
      const stageEl = b.querySelector('#map-stage');
      // On-screen cell size — scales with zoom so snap and bounds match the
      // visible grid.
      const cs2 = this._csScreen();
      const _dp = this._stagePoint(e.clientX, e.clientY, stageEl);
      let x = _dp.x;
      let y = _dp.y;
      const wantSnap = e.shiftKey ? !this._snapToGrid : this._snapToGrid;
      if (wantSnap){ const sp = this._snapPt(x, y, 1); x = sp.x; y = sp.y; }
      // Clamp to stage bounds so a token can't be dropped off the map.
      const stageW = this._cols*cs2, stageH = this._rows*cs2;
      const half = cs2/2;
      x = Math.max(half, Math.min(stageW - half, x));
      y = Math.max(half, Math.min(stageH - half, y));
      // Dropped onto a square someone already holds: take the nearest free
      // one instead of stacking two tokens where only one can be seen or
      // grabbed. Every other way of adding tokens already did this.
      if (this._tokens.some(t => Math.abs((t.x||0) - x) < half && Math.abs((t.y||0) - y) < half)){
        const spot = this._freeCellNear(x, y);
        if (spot){ x = spot.x; y = spot.y; }
      }

      const pi  = e.dataTransfer.getData('application/x-skt-party-pi');
      const mid = e.dataTransfer.getData('application/x-skt-bestiary-mid');
      if (pi !== ''){
        const p = state.party[parseInt(pi)];
        if (!p) return;
        if (this._tokens.find(t => t && t.isPC && (t.cid === p.id || t.label === p.name))){ showToast(p.name+' already on map'); return; }
        this._tokens.push({id:uid(), cid:p.id, label:p.name, x, y, isPC:true, color:'#696969', size:1, dead:false, icon:p.icon||'⚔', portrait:p.portrait||null});
        this._renderTokens(); this._saveMap();
        this._render(); // refresh quick-add row (the dropped member disappears from it)
      } else if (mid){
        const bData = panelDefs.bestiary?._data;
        const m = bData?.monsters.find(x=>x.id===mid);
        if (!m){ showToast('Monster not found'); return; }
        // Use the monster name; auto-number duplicates (Goblin → Goblin 2…).
        const existing = this._tokens.filter(t => t.baseName === m.name || t.label === m.name).length;
        const displayName = existing ? `${m.name} ${existing+1}` : m.name;
        if (existing === 1){
          const oi = this._tokens.findIndex(t => t.label === m.name);
          if (oi >= 0) this._tokens[oi] = {...this._tokens[oi], label: m.name+' 1', baseName: m.name};
        }
        const npcIcon = (typeof CLASS_ICONS !== 'undefined' ? (CLASS_ICONS[m.cls] || CLASS_ICONS.enemy) : null) || '🐲';
        // Use the bestiary's token-cropped head-shot if the monster has one,
        // so monsters get the same visual treatment as PCs (round portrait
        // inside the token ring) instead of a generic class-icon emoji.
        // 5etools ships images under bestiary/<source>/ with token-cropped
        // versions under bestiary/tokens/<source>/ — bestiaryPortraitPath
        // picks whichever exists (10% have no crop). Falls back to the
        // existing portrait field, then to the class-icon glyph.
        // NOTE: deliberately NOT assetUrl() — this value is STORED on the
        // token and synced to Firebase. Persisting an absolute CDN URL would
        // bake the current host into saved state (and break if it changes).
        // renderIcon() re-bases it through assetUrl() at render time.
        const tokenImg = m.img ? 'img/' + bestiaryPortraitPath(m.img) : null;
        const portrait = m.portrait || tokenImg || null;
        // Its space from the stat block the folder entry points at.
        const sb = typeof _5eData !== 'undefined' && Array.isArray(_5eData) ? _5eData.find(r => r.cat === 'monster' && r.name === m.name && (!m.source || r._source === m.source)) : null;
        this._tokens.push({id:uid(), label:displayName, baseName:m.name, x, y, isPC:false, color:'#993333', size:sktTokenCellsForSize(m.size || (sb && sb._raw && sb._raw.size)), dead:false, icon:npcIcon, portrait});
        this._renderTokens(); this._saveMap();
      }
    });

    // Quick-party-add buttons in the toolbar are now also drag sources —
    // drag onto the map for precise placement; the click handler still adds
    // them at the top-left as a quick fallback.
    b.querySelectorAll('[data-mact="add-party"]').forEach(btn => {
      btn.addEventListener('dragstart', e => {
        e.dataTransfer.effectAllowed = 'copy';
        e.dataTransfer.setData('application/x-skt-party-pi', btn.dataset.pi);
      });
    });

    // Settings sidebar wiring.
    this._wireSettingsSidebar();
  },

  // Surgical sidebar update for settings-only changes (paint mode, brush
  // shape, grid style, token visibility). A full _render() here rebuilt the
  // whole stage — toolbar, canvas handlers, tokens — for a change that only
  // re-tints a few tiles. _saveMap() (called by every handler) still
  // broadcasts, so players stay in sync either way.
  _refreshSettings(){
    const b = this._body; if (!b) return;
    const aside = b.querySelector('.bm-settings');
    if (!aside){ this._render(); return; }
    // Keep the drawer where it was. Replacing it reset scrollTop to 0, so
    // every tile below the fold — brush mode, grid style, tokens — threw
    // you back to MAP at the top after one click.
    const y = aside.scrollTop;
    aside.outerHTML = this._renderSettingsSidebar();
    const fresh = b.querySelector('.bm-settings'); if (fresh) fresh.scrollTop = y;
    this._wireSettingsSidebar();
  },

  _wireSettingsSidebar(){
    const b = this._body; if (!b) return;
    b.querySelector('#bm-set-bgcolor')?.addEventListener('change', e => { this._bgColor = e.target.value; this._saveMap(); this._render(); });
    // Tile buttons
    b.querySelectorAll('[data-bmset]').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      if (btn.disabled) return;
      const k = btn.dataset.bmset;
      if (k === 'close'){ this._settingsOpen = false; this._render(); return; }
      if (k === 'pick-map'){ this._openMapPicker(); return; }
      if (k === 'snap'){ this._snapToGrid = !this._snapToGrid; this._saveMap(); this._refreshSettings(); return; }
      if (k === 'align'){
        this._tool = this._tool === 'align' ? '' : 'align';
        this._alignFirstClick = null;
        if (this._tool !== 'align') this._removeAlignMarker();
        else if (typeof showToast === 'function') showToast('Align: click two grid intersections. Span MULTIPLE cells for accuracy.');
        this._render(); return;
      }
      if (k === 'reset-align'){ this._resetAlign(); return; }
      if (k === 'match-grid'){ this._matchGrid(); return; }
      // The drawer's Fog of War switch. Off threw away every square revealed,
      // and on again started from a map all in fog — the old toolbar Fog's
      // trap, left here. Now what was revealed is kept (on this device, for
      // this map) and comes back with the fog.
      if (k === 'fog-toggle'){
        const KK = 'skt-fog-kept-v1', mapKey = this._bgMapPath || '';
        if (this._fog !== null){
          try { localStorage.setItem(KK, JSON.stringify({ map: mapKey, cells: [...this._fog], strokes: this._fogStrokes || [] })); } catch(e){}
          this._fog = null; this._fogTool = false;
          if (typeof showToast === 'function') showToast('Fog off: the players see the whole map. What you revealed comes back when you turn it on again');
        } else {
          let kept = null; try { kept = JSON.parse(localStorage.getItem(KK) || 'null'); } catch(e){}
          const same = kept && kept.map === mapKey && Array.isArray(kept.cells);
          this._fog = new Set(same ? kept.cells : []);
          if (same && Array.isArray(kept.strokes)) this._fogStrokes = kept.strokes;
          this._fogTool = true;
        }
        this._saveMap(); this._render(); this._broadcast && this._broadcast(); return;
      }
      if (k === 'rotate'){
        this._mapRotation = ((this._mapRotation || 0) + 90) % 360;
        // (a fitted view is fitted again: the map is the other shape now)
        this._saveMap(); this._render(); if (this._isFitted) this._fitMapToView(); return;
      }
      if (k === 'fog-reveal' || k === 'fog-hide'){
        this._fogPaintMode = k === 'fog-hide' ? 'hide' : 'reveal';
        const wasOn = this._fogTool;
        this._fogTool = true;
        this._saveMap();
        // Turning the fog tool ON changes the top toolbar (paint button state,
        // brush slider) → full render. A reveal↔hide swap while already
        // painting only re-tints sidebar tiles.
        if (wasOn) this._refreshSettings(); else this._render();
        return;
      }
      if (k === 'fog-clear'){
        this._fogAll(true); return;
      }
      if (k === 'fog-fill'){
        this._fogAll(false); return;
      }
      // Before the grid-TYPE branch below, which slices k at 5 chars.
      // 'grid-color-auto' doesn't match any of its three exact keys, but
      // keeping this first makes that independent of how that check evolves.
      if (k === 'grid-color-auto'){
        this._gridColor = null;      // back to sampling the map art
        this._saveMap();
        const c = b.querySelector('#map-canvas');
        if (c) this._drawGrid(c, this._csScreen());
        this._refreshSettings();
        this._broadcast();
        return;
      }
      if (k === 'light-bright' || k === 'light-dim' || k === 'light-dark'){
        this._light = k.slice(6);
        this._saveMap(); this._render(); this._refreshSettings();
        return;
      }
      if (k === 'grid-square' || k === 'grid-hex' || k === 'grid-none'){
        this._gridType = k.slice(5); this._showGrid = this._gridType !== 'none'; this._gridAuto = null;
        this._saveMap();
        // Same lightweight repaint the remote-update path uses — the grid
        // canvas redraws in place; nothing else on the stage changes.
        const c = b.querySelector('#map-canvas');
        if (c) this._drawGrid(c, this._csScreen());
        this._refreshSettings();
        return;
      }
      if (k === 'grid-cell'){
        this._cellHighlight = !this._cellHighlight;
        if (!this._cellHighlight) this._hoverCell = null;
        this._saveMap();
        const c = b.querySelector('#map-canvas');
        if (c) this._drawGrid(c, this._csScreen());
        this._refreshSettings();
        return;
      }
      if (k === 'fog-mode-grid' || k === 'fog-mode-free'){
        this._fogBrushMode = k === 'fog-mode-free' ? 'free' : 'grid';
        this._saveMap(); this._refreshSettings(); return;
      }
      if (k === 'fog-shape-square' || k === 'fog-shape-circle'){
        this._fogBrushShape = k === 'fog-shape-circle' ? 'circle' : 'square';
        this._saveMap(); this._refreshSettings(); return;
      }
      // Token visibility is pure CSS classes on the stage — toggle in place.
      if (k === 'tok-all' || k === 'tok-names' || k === 'tok-pcs' || k === 'tok-npcs'){
        if (k === 'tok-all')   this._tokensVisible = !this._tokensVisible;
        if (k === 'tok-names') this._namesVisible  = !this._namesVisible;
        if (k === 'tok-pcs')   this._pcsVisible    = !this._pcsVisible;
        if (k === 'tok-npcs')  this._npcsVisible   = !this._npcsVisible;
        this._saveMap();
        const stage = b.querySelector('#map-stage');
        if (stage){
          stage.classList.toggle('hide-tokens', !this._tokensVisible);
          stage.classList.toggle('hide-names',  !this._namesVisible);
          stage.classList.toggle('hide-pcs',    !this._pcsVisible);
          stage.classList.toggle('hide-npcs',   !this._npcsVisible);
        }
        const scroll = b.querySelector('#map-scroll');
        if (scroll){
          if (this._tokensVisible) scroll.style.removeProperty('--bm-hide-tokens');
          else scroll.style.setProperty('--bm-hide-tokens', '1');
        }
        // (and the line under the map says what's hidden)
        const foot = b.querySelector('.map-foot'), w = this._hiddenTokensWords();
        let note = foot && foot.querySelector('.map-foot-hidden');
        if (foot && w && !note){ note = document.createElement('button'); note.className = 'map-foot-hidden'; note.dataset.mact = 'show-tokens'; note.title = 'Hidden in the map settings, for everyone — show them again'; note.addEventListener('click', () => { this._tokensVisible = this._namesVisible = this._pcsVisible = this._npcsVisible = true; this._saveMap(); this._render(); }); const sp = foot.querySelector('.map-foot-move'); foot.insertBefore(note, sp || null); }
        if (note){ if (w) note.textContent = w + ' hidden · Show'; else note.remove(); }
        this._refreshSettings();
        return;
      }
      if (k === 'load-init'){ this._syncParty(); return; }
    }));
    // Sliders
    const brushEl = b.querySelector('#bm-set-brush');
    if (brushEl){
      brushEl.addEventListener('input', e => {
        // Map 0-100% → 1-5 cells.
        const r = Math.max(1, Math.min(5, Math.round(1 + (parseInt(e.target.value)/100) * 4)));
        this._fogRadius = r;
        const out = b.querySelector('#bm-set-brush-val');
        if (out) out.textContent = e.target.value + '%';
      });
      brushEl.addEventListener('change', () => this._saveMap());
    }
    const hardEl = b.querySelector('#bm-set-hardness');
    if (hardEl){
      hardEl.addEventListener('input', e => {
        this._fogHardness = parseInt(e.target.value) || 0;
        const out = b.querySelector('#bm-set-hardness-val');
        if (out) out.textContent = this._fogHardness + '%';
        this._applyFogBlur();
      });
      hardEl.addEventListener('change', () => this._saveMap());
    }
    const csEl = b.querySelector('#bm-set-cellsize');
    if (csEl){
      csEl.addEventListener('input', e => {
        const out = b.querySelector('#bm-set-cellsize-val');
        if (out) out.textContent = e.target.value + 'px';
      });
      csEl.addEventListener('change', e => {
        const n = Math.max(8, Math.min(400, parseInt(e.target.value)||50));
        this._cellSize = n;
        if (_mapBgImage) this._fitGridToBg();
        this._saveMap(); this._render();
      });
    }
    // Scale. Stored in FEET whatever the unit box says — one canonical unit
    // downstream, so nothing that measures a distance has to ask which it is.
    const ftEl = b.querySelector('#bm-set-ftper'), unEl = b.querySelector('#bm-set-ftunit');
    if (ftEl && unEl){
      const commit = () => {
        const n = parseFloat(ftEl.value);
        if (!(n > 0)) { ftEl.value = this._ftPerCell || 5; return; }
        this._ftPerCell = unEl.value === 'mi' ? n * 5280 : n;
        this._saveMap(); this._render();
      };
      ftEl.addEventListener('change', commit);
      const dgEl = b.querySelector('#bm-set-diag');
      if (dgEl) dgEl.addEventListener('change', () => {
        this._diagRule = SKT_DIAG_RULES.some(r => r[0] === dgEl.value) ? dgEl.value : 'five';
        this._saveMap(); this._render();
        panelDefs.turnview?._render?.();
      });
      unEl.addEventListener('change', () => {
        // Switching the unit re-reads the SAME number in the new unit, which
        // is what someone means by picking "miles" next to a 5 — not a
        // conversion of 5 ft into 0.00095 miles.
        commit();
      });
    }
    const opEl = b.querySelector('#bm-set-opacity');
    if (opEl){
      opEl.addEventListener('input', e => {
        this._gridOpacity = parseInt(e.target.value) || 0;
        const out = b.querySelector('#bm-set-opacity-val');
        if (out) out.textContent = this._gridOpacity + '%';
        const grid = b.querySelector('#map-canvas');
        if (grid) this._drawGrid(grid, this._csScreen());
      });
      opEl.addEventListener('change', () => this._saveMap());
    }
    const gwEl = b.querySelector('#bm-set-gridwidth');
    if (gwEl){
      gwEl.addEventListener('input', e => {
        this._gridWidth = Math.max(1, Math.min(4, parseInt(e.target.value) || 1));
        const out = b.querySelector('#bm-set-gridwidth-val');
        if (out) out.textContent = this._gridWidth + 'px';
        const grid = b.querySelector('#map-canvas');
        if (grid) this._drawGrid(grid, this._csScreen());
      });
      gwEl.addEventListener('change', () => this._saveMap());
    }
    const gcEl = b.querySelector('#bm-set-gridcolor');
    if (gcEl){
      // Repaint live on drag (same as the sliders), persist on release. A
      // colour input fires `input` continuously while the picker is open, and
      // _saveMap on each would push a Firebase write per mouse-move.
      gcEl.addEventListener('input', e => {
        this._gridColor = e.target.value;
        const row = gcEl.closest('.bm-set-slider');
        const out = row && row.querySelector('.bm-set-slider-val');
        if (out) out.textContent = this._gridColor;
        const auto = b.querySelector('[data-bmset="grid-color-auto"]');
        if (auto) auto.classList.remove('active');
        const grid = b.querySelector('#map-canvas');
        if (grid) this._drawGrid(grid, this._csScreen());
      });
      gcEl.addEventListener('change', () => { this._saveMap(); this._broadcast(); });
    }
  },

  // Apply CSS blur to the fog canvas based on _fogHardness (0% = sharp,
  // 100% = soft feathered edges). Cheap visual effect; nothing else changes.
  _applyFogBlur(){
    const b = this._body; if (!b) return;
    const fogCanvas = b.querySelector('#fog-canvas');
    if (!fogCanvas) return;
    const px = (this._fogHardness / 100) * 12; // 0–12 px blur
    fogCanvas.style.filter = px > 0.1 ? 'blur(' + px.toFixed(1) + 'px)' : '';
  },

  // Map picker — adventures from data/adventures.json, maps extracted from
  // each adventure's JSON by walking for {type:'image', imageType:'map'|'mapPlayer'}.
  // Per-adventure JSON is fetched lazily on first selection and cached.
  async _openMapPicker(){
    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = `<div class="modal" role="dialog" aria-modal="true" style="width:680px;max-width:92vw;max-height:90vh;display:flex;flex-direction:column">
      <h3 style="margin:0 0 10px">Choose a Map</h3>
      <div style="flex:1;overflow-y:auto;padding-right:4px">
        ${this._renderSavedMapsSection()}
        ${this._renderStarredMapsSection()}
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:8px">
          <input id="mapsel-search" type="search" autocomplete="off" placeholder="Search maps across every adventure…"
            style="flex:1;background:var(--panel-2);border:1px solid var(--border);color:var(--text);padding:7px 9px;border-radius:5px;font-size:var(--fs-md)">
        </div>
        <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px">
          <input id="mapsel-adv-filter" type="search" autocomplete="off" placeholder="Filter adventures…"
            style="width:170px;background:var(--panel-2);border:1px solid var(--border);color:var(--text);padding:7px 9px;border-radius:5px;font-size:var(--fs-md)">
          <select id="mapsel-adv" disabled
            style="flex:1;background:var(--panel-2);border:1px solid var(--border);color:var(--text);padding:7px 9px;border-radius:5px;font-size:var(--fs-md)">
            <option value="">Loading adventures…</option>
          </select>
        </div>
        <div id="mapsel-grid" class="mapsel-grid"></div>
      </div>
      <div class="modal-actions" style="margin-top:10px">
        ${(this._bgMapPath || _mapBgImage || (this._tokens||[]).length) ? '<button class="btn" id="mapsel-save">'+ICO('i-save')+' Save current as…</button>' : ''}
        ${this._bgMapPath ? '<button class="btn danger" id="mapsel-clear">Clear current map</button>' : ''}
        <button class="btn" id="mapsel-upload-btn">📷 Upload image…</button>
        <span class="mapsel-upload-note" title="The image is shrunk to at most 2560px on its long edge, re-encoded, and stored in the campaign database so the other devices can load it. It replaces any previously uploaded map.">shared with the table · resized to fit</span>
        <input type="file" id="mapsel-upload-input" accept="image/*" style="display:none">
        <button class="btn" id="mapsel-close">Close</button>
      </div>
    </div>`;
    document.body.appendChild(backdrop);

    // Wire saved-maps load/delete clicks (rendered above the adventure section)
    backdrop.querySelectorAll('[data-savedmap-load]').forEach(btn => btn.addEventListener('click', () => {
      const id = btn.dataset.savedmapLoad;
      const entry = this._savedMaps.find(s => s.id === id);
      if (!entry) return;
      const before = this._snapshotMap();
      this._restoreMapSnapshot(entry.snapshot);
      this._recordSwap(before, 'Loaded “' + entry.name + '”');
      close();
    }));
    backdrop.querySelectorAll('[data-savedmap-del]').forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const id = btn.dataset.savedmapDel;
      const entry = this._savedMaps.find(s => s.id === id);
      if (!entry) return;
      const doDelete = () => {
        this._savedMaps = this._savedMaps.filter(s => s.id !== id);
        this._forgetSaved([entry]);
        this._saveSavedMaps();
        this._updateSavedRefs(null, [entry]);
        // Remove the row from the DOM in place. If the list is now empty,
        // also remove the section header so the picker doesn't show a stale
        // "Saved maps" with nothing under it.
        const row = btn.closest('.mapsel-saved-row');
        if (row) row.remove();
        if (!this._savedMaps.length){
          backdrop.querySelector('#mapsel-saved-host')?.remove();
        }
      };
      if (typeof showConfirm === 'function'){
        showConfirm('Delete saved map "' + entry.name + '"?', {title:'Delete map', confirmLabel:'Delete', danger:true}).then(ok => {
          if (ok) doDelete();
        });
      } else { doDelete(); }
    }));
    backdrop.querySelector('#mapsel-save')?.addEventListener('click', () => this._saveCurrentAs(close));

    const searchInput = backdrop.querySelector('#mapsel-search');
    const sel = backdrop.querySelector('#mapsel-adv');
    const grid = backdrop.querySelector('#mapsel-grid');
    const close = ()=>backdrop.remove();
    backdrop.querySelector('#mapsel-close').addEventListener('click', close);

    // Upload a custom image as the battlemap background. Session-only —
    // the image lives in `_mapBgImage` and is intentionally never persisted
    // to localStorage (a picture of up to 100 MB would blow the quota).
    const uploadBtn = backdrop.querySelector('#mapsel-upload-btn');
    const uploadInput = backdrop.querySelector('#mapsel-upload-input');
    uploadBtn.addEventListener('click', ()=>uploadInput.click());
    uploadInput.addEventListener('change', e=>{
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      e.target.value = '';
      this._useImageFile(file, close);
    });

    backdrop.querySelector('#mapsel-clear')?.addEventListener('click', ()=>{
      const before = this._snapshotMap();
      _mapBgImage = null;
      this._bgMapPath = null;
      this._saveMap();
      const stage = this._body?.querySelector('#map-stage');
      if (stage){ const cs=this._csScreen(); this._applyBg(stage, this._cols*cs, this._rows*cs); }
      this._render();
      this._recordSwap(before, 'Removed the map picture');
      close();
    });
    backdrop.addEventListener('mousedown', e=>{ if (e.target===backdrop) close(); });
    backdrop.addEventListener('keydown', e=>{ if (e.key==='Escape') close(); });

    // Load the adventure manifest once, sort, populate the <select>.
    if (!this._adventures){
      try {
        const res = await fetch('data/adventures.json');
        const j = await res.json();
        this._adventures = (j.adventure || []).slice().sort((a,b)=>a.name.localeCompare(b.name));
      } catch(e) {
        sel.innerHTML = '<option value="">Failed to load adventures</option>';
        return;
      }
    }
    // Render the <select> options. Helper takes an optional filter substring
    // so the side input can narrow the visible adventures without nuking the
    // current selection (we just hide non-matches via the hidden attribute).
    const renderAdvOptions = (filterStr) => {
      const q = String(filterStr||'').trim().toLowerCase();
      const visible = q
        ? this._adventures.filter(a =>
            (a.name||'').toLowerCase().includes(q) ||
            (a.id||'').toLowerCase().includes(q) ||
            (a.storyline||'').toLowerCase().includes(q))
        : this._adventures;
      const placeholder = q
        ? `<option value="">— ${visible.length} match${visible.length===1?'':'es'} —</option>`
        : '<option value="">— Pick an adventure —</option>';
      sel.innerHTML = placeholder
        + visible.map(a => `<option value="${esc(a.id)}">${esc(a.name)} (${esc(a.id)})</option>`).join('');
    };
    renderAdvOptions('');
    sel.disabled = false;

    // Filter input — repaints the options list on every keystroke. If the
    // narrowed list still contains the currently picked adventure, leave the
    // pick alone; otherwise reset to the placeholder so the user notices.
    const advFilter = backdrop.querySelector('#mapsel-adv-filter');
    if (advFilter){
      advFilter.addEventListener('input', e => {
        const prev = sel.value;
        renderAdvOptions(e.target.value);
        if (prev && Array.from(sel.options).some(o => o.value === prev)) sel.value = prev;
      });
      // Enter in the filter input auto-picks the first match (if any) — quick
      // keyboard-only flow.
      advFilter.addEventListener('keydown', e => {
        if (e.key !== 'Enter') return;
        const first = Array.from(sel.options).find(o => o.value);
        if (first){ sel.value = first.value; sel.dispatchEvent(new Event('change')); }
      });
    }

    searchInput.focus();

    // Resolve a select value (= adventure id) to the manifest entry.
    const resolveAdv = (typed) => {
      const id = (typed || '').trim();
      if (!id) return null;
      return this._adventures.find(a => a.id === id) || null;
    };

    // Walk an adventure JSON tree and collect every {type:'image', imageType:'map'|'mapPlayer'} entry.
    // Captures `id` (for parent linking) and `mapParent.id` so we can backfill
    // player-version titles from their DM counterparts — 5etools data sets the
    // player map's `title` to "Player Version" rather than the actual map name.
    const extractMaps = (node, out) => this._extractMaps(node, out);
    const linkPlayerTitles = maps => this._linkPlayerTitles(maps);

    // Fetch + extract maps for one adventure, cached.
    const loadOneAdvMaps = async (advId)=>{
      if (this._mapsByAdv[advId]) return this._mapsByAdv[advId];
      try {
        const res = await fetch('data/adventure/adventure-' + advId.toLowerCase() + '.json');
        const j = await res.json();
        const found = [];
        extractMaps(j, found);
        this._mapsByAdv[advId] = linkPlayerTitles(found);
      } catch(err){
        this._mapsByAdv[advId] = [];
      }
      return this._mapsByAdv[advId];
    };

    const renderCards = (cards, opts={})=>{
      if (!cards.length){
        grid.innerHTML = '<div style="grid-column:1/-1;padding:20px;text-align:center;color:var(--text-muted);font-size:var(--fs-md)">'+(opts.emptyMsg||'No maps.')+'</div>';
        return;
      }
      const starred = this._starredMaps || new Set();
      grid.innerHTML = cards.map(m=>{
        // Browse-sized thumbnail (tools/make-thumbs.py), falling back to the
        // full map if one wasn't generated. Cards render at ~180px; the full
        // maps average 498 KB and peak at 15.7 MB, so a 200-result search
        // used to pull ~100 MB just to draw the grid.
        const tokenSrc = assetThumbUrl(m.path);
        const fullSrc  = assetUrl(m.path);
        const subtitle = opts.showAdv && m.advName ? `<div class="mapsel-sub">${esc(m.advName)}</div>` : '';
        const isStarred = starred.has(m.path);
        return `<div class="mapsel-card${isStarred?' starred':''}" data-path="${esc(m.path)}" title="${esc(m.title)}${m.advName?' — '+esc(m.advName):''}">
          <button class="mapsel-star ${isStarred?'on':''}" data-mapsel-star="${esc(m.path)}" title="${isStarred?'Unstar':'Star (quick-access)'}">${isStarred?'★':'☆'}</button>
          <img crossorigin="anonymous" src="${esc(tokenSrc)}" data-fb="${esc(fullSrc)}" loading="lazy" decoding="async" alt="${esc(m.title)}" onerror="if(this.dataset.fb){this.src=this.dataset.fb;this.removeAttribute('data-fb');}else{this.style.opacity=.3;}">
          <div class="mapsel-title">${esc(m.title)}</div>
          ${subtitle}
          <span class="mapsel-badge ${esc(m.type)}">${m.type==='mapPlayer'?'Player':'DM'}</span>
        </div>`;
      }).join('');
      grid.querySelectorAll('.mapsel-card').forEach(card=>{
        card.addEventListener('click', e => {
          // Star toggle has its own click handler that stops propagation;
          // anything else on the card opens the map.
          if (e.target.closest('.mapsel-star')) return;
          this._pickAdvMap(card.dataset.path);
          close();
        });
      });
      // Star toggles — works both for cards in the main grid AND for the
      // starred-strip render at the top of the modal (same data attribute).
      // Wires once at the modal root so re-renders pick up new buttons.
      grid.querySelectorAll('[data-mapsel-star]').forEach(btn => btn.addEventListener('click', e => {
        e.stopPropagation();
        const path = btn.dataset.mapselStar;
        const nowStarred = this._toggleStarredMap(path);
        // Update the local card's visual without a full re-render so the
        // user's scroll position / typed search stays put.
        btn.textContent = nowStarred ? '★' : '☆';
        btn.classList.toggle('on', nowStarred);
        btn.title = nowStarred ? 'Unstar' : 'Star (quick-access)';
        btn.closest('.mapsel-card')?.classList.toggle('starred', nowStarred);
        // Refresh the starred strip at the top so it reflects the new state
        // (added/removed). Re-rendering only that host keeps everything else
        // intact.
        const oldHost = backdrop.querySelector('#mapsel-starred-host');
        const newHtml = this._renderStarredMapsSection();
        if (oldHost && newHtml){
          // Replace in place.
          const wrap = document.createElement('div');
          wrap.innerHTML = newHtml;
          oldHost.replaceWith(wrap.firstElementChild);
          wireStarredStrip();
        } else if (oldHost && !newHtml){
          oldHost.remove();
        } else if (!oldHost && newHtml){
          // Insert before the search row (first sibling of the scroll wrapper)
          const scroller = backdrop.querySelector('.modal > div[style*="overflow-y"]');
          const savedHost = backdrop.querySelector('#mapsel-saved-host');
          const wrap = document.createElement('div');
          wrap.innerHTML = newHtml;
          const newHost = wrap.firstElementChild;
          if (savedHost) savedHost.after(newHost);
          else scroller?.prepend(newHost);
          wireStarredStrip();
        }
      }));
    };

    // Wire click handlers for the starred-maps strip cards (separate from
    // renderCards because the strip lives outside the main grid). Called
    // once after the initial modal render and again whenever the strip is
    // rebuilt in response to a star toggle.
    const wireStarredStrip = () => {
      backdrop.querySelectorAll('#mapsel-starred-host .mapsel-card').forEach(card => {
        card.addEventListener('click', e => {
          if (e.target.closest('.mapsel-star')) return;
          this._pickAdvMap(card.dataset.path);
          close();
        });
      });
      backdrop.querySelectorAll('#mapsel-starred-host [data-mapsel-star]').forEach(btn => btn.addEventListener('click', e => {
        e.stopPropagation();
        const path = btn.dataset.mapselStar;
        this._toggleStarredMap(path);
        // Always unstars (the strip only shows starred items), so the row
        // should vanish from the strip and re-sync the main grid card too.
        const oldHost = backdrop.querySelector('#mapsel-starred-host');
        const newHtml = this._renderStarredMapsSection();
        if (oldHost && newHtml){
          const wrap = document.createElement('div');
          wrap.innerHTML = newHtml;
          oldHost.replaceWith(wrap.firstElementChild);
          wireStarredStrip();
        } else if (oldHost){
          oldHost.remove();
        }
        // Sync the main-grid card visual if it's showing.
        const gridBtn = backdrop.querySelector(`#mapsel-grid [data-mapsel-star="${esc(path)}"]`);
        if (gridBtn){
          gridBtn.textContent = '☆';
          gridBtn.classList.remove('on');
          gridBtn.title = 'Star (quick-access)';
          gridBtn.closest('.mapsel-card')?.classList.remove('starred');
        }
      }));
    };
    // Initial wire for any starred-strip cards rendered with the modal.
    wireStarredStrip();

    // Eager fetch all adventures' maps for global search. Concurrency-limited
    // (8 in flight) so parsing 100+ large 5etools JSON files doesn't block the
    // UI thread or hammer the network. Cached on the panel so reopen is instant.
    let allMapsPromise = null;
    const ensureAllMaps = ()=>{
      if (this._allMaps) return Promise.resolve(this._allMaps);
      if (allMapsPromise) return allMapsPromise;
      const advs = this._adventures;
      const results = new Array(advs.length);
      const CONCURRENCY = 8;
      let cursor = 0;
      const worker = async () => {
        while (true){
          const i = cursor++;
          if (i >= advs.length) return;
          const a = advs[i];
          const list = await loadOneAdvMaps(a.id);
          results[i] = list.map(m => ({...m, advId: a.id, advName: a.name}));
        }
      };
      const workers = Array.from({length: Math.min(CONCURRENCY, advs.length)}, worker);
      allMapsPromise = Promise.all(workers).then(() => {
        this._allMaps = results.flat();
        return this._allMaps;
      });
      return allMapsPromise;
    };

    // Load + render maps for whatever adventure is currently typed/picked.
    // Always prefers an explicit adventure pick over a stale search query.
    const loadPickedAdventure = async () => {
      const adv = resolveAdv(sel.value.trim());
      if (!adv){ grid.innerHTML = ''; return; }
      // An explicit adventure pick should win over a leftover search query —
      // clear the search box so the user sees that adventure's maps directly.
      if (searchInput.value) searchInput.value = '';
      const advId = adv.id;
      if (!this._mapsByAdv[advId]){
        grid.innerHTML = '<div style="grid-column:1/-1;padding:20px;text-align:center;color:var(--text-muted);font-size:var(--fs-md)">Loading maps…</div>';
        await loadOneAdvMaps(advId);
      }
      renderCards(this._mapsByAdv[advId] || [], { emptyMsg: 'No maps in this adventure.' });
    };
    // Convenience wrapper used by the adventure-input listeners. Older code
    // routed through handlePick which had a search-priority bail; we want
    // explicit adventure picks to always work.
    const handlePick = loadPickedAdventure;

    const runSearch = async (q) => {
      const qn = (q||'').toLowerCase().trim();
      if (!qn){ handlePick(); return; }
      if (!this._allMaps){
        grid.innerHTML = '<div style="grid-column:1/-1;padding:20px;text-align:center;color:var(--text-muted);font-size:var(--fs-md)">Indexing every adventure for search…</div>';
        await ensureAllMaps();
        // Bail if the user has typed a different query while we were loading.
        if (searchInput.value.trim().toLowerCase() !== qn) return;
      }
      const matches = this._allMaps.filter(m =>
        m.title.toLowerCase().includes(qn) ||
        (m.searchTitle && m.searchTitle.toLowerCase().includes(qn)) ||
        (m.advName && m.advName.toLowerCase().includes(qn)) ||
        (m.advId && m.advId.toLowerCase().includes(qn))
      ).slice(0, 200);
      renderCards(matches, { showAdv: true, emptyMsg: 'No maps match "'+esc(q)+'".' });
    };
    searchInput.addEventListener('input', e => runSearch(e.target.value));
    // <select> reliably emits 'change' the moment the user picks an option.
    sel.addEventListener('change', handlePick);
    // Open on the adventure the map on screen comes from: its other maps are
    // the likeliest next pick (the tavern's upstairs, the next room). The
    // grid was empty until an adventure was chosen.
    const curAdv = (/^adventure\/([^/]+)\//.exec(this._bgMapPath || '') || [])[1];
    if (curAdv && Array.from(sel.options).some(o => o.value === curAdv)){ sel.value = curAdv; handlePick(); }
  },

  // ─── A big map picture, shown small ───────────────────────────────────────
  // A 6105×4000 picture (24 MP: Baldur's Gate's tavern) froze the zoom for
  // 200–300 ms at a time while the browser decoded the whole picture afresh
  // at the new size — measured on a real graphics card. Shown at a sixth of
  // its size it was decoding 24 MP to draw 1 MP. So once it's on, two
  // smaller copies are made (2048 and 4096 px across), and the map shows the
  // smallest that is still sharp at the zoom it settles on — the whole
  // picture only when zoomed in close. Only what's drawn changes:
  // _mapBgImage, which finding walls and squares reads, is the picture itself.
  _bgLevels: null,   // { img, list: [{ w, url }] } — of _mapBgImage
  _bgLevelUrl(dispW){
    const L = this._bgLevels, img = typeof _mapBgImage !== 'undefined' ? _mapBgImage : null;
    if (!L || !img || L.img !== img || !L.list.length) return null;
    const shown = dispW * (this._viewScale || 1) * (window.devicePixelRatio || 1) * (typeof getZoom === 'function' ? (getZoom() || 1) : 1);
    const ok = L.list.find(x => x.w * 0.9 >= shown);
    return ok ? ok.url : null;
  },
  _makeBgLevels(){
    const img = typeof _mapBgImage !== 'undefined' ? _mapBgImage : null;
    if (!img || typeof createImageBitmap !== 'function' || this._bgLevelsJob === img) return;
    if (this._bgLevels && this._bgLevels.img === img) return;
    // (the last map's copies let go)
    if (this._bgLevels){ this._bgLevels.list.forEach(x => { try { URL.revokeObjectURL(x.url); } catch(e){} }); this._bgLevels = null; }
    const W0 = img.naturalWidth, H0 = img.naturalHeight;
    if (!(W0 * H0 > 9e6)) return;                 // a picture this size draws quickly as it is
    this._bgLevelsJob = img;
    const sizes = [2048, 4096].filter(w => w < Math.max(W0, H0) * 0.8);
    const make = w => {
      const k = w / Math.max(W0, H0), cw = Math.round(W0 * k), ch = Math.round(H0 * k);
      return createImageBitmap(img, { resizeWidth: cw, resizeHeight: ch, resizeQuality: 'high' }).then(bmp => new Promise(res => {
        const c = document.createElement('canvas'); c.width = cw; c.height = ch;
        c.getContext('2d').drawImage(bmp, 0, 0); if (bmp.close) bmp.close();
        // (webp keeps a transparent map's transparency; a browser that can't
        // write it gives png)
        c.toBlob(bl => res(bl ? { cw, url: URL.createObjectURL(bl) } : null), 'image/webp', 0.9);
      }));
    };
    Promise.all(sizes.map(make)).then(list => {
      this._bgLevelsJob = null;
      const got = list.filter(Boolean);
      if (_mapBgImage !== img){ got.forEach(x => { try { URL.revokeObjectURL(x.url); } catch(e){} }); return; }
      // (compared by width across, as the map is laid out)
      this._bgLevels = { img, list: got.map(x => ({ w: x.cw, url: x.url })).sort((a, b) => a.w - b.w) };
      this._swapBgLevel();
    }).catch(() => { this._bgLevelsJob = null; });
  },
  // The copy for the zoom it's settled on (or the picture itself).
  _swapBgLevel(){
    const st = this._body && this._body.querySelector('#map-stage');
    if (st && typeof _mapBgImage !== 'undefined' && _mapBgImage) this._applyBg(st);
  },
  _applyBg(stage,W,H){
    if (_mapBgImage){
      // Render the image at natural × scale — never stretch. The grid was
      // already grown to cover this size in _fitGridToBg. URL source is the
      // 5etools relative path when available; otherwise the in-memory data
      // URL (for custom uploads, which don't have a path).
      const scale = this._bgMapScale || 1;
      const dispW = (this._bgMapNaturalW || _mapBgImage.naturalWidth) * scale;
      const dispH = (this._bgMapNaturalH || _mapBgImage.naturalHeight) * scale;
      // A "sktblob:" path is a HANDLE for an image already fetched out of
      // Firebase and sitting in _mapBgImage — not something assetUrl can
      // resolve. Handing it over anyway painted the stage with
      // <cdn>/sktblob%3Au1abc, a URL that cannot exist, so a shared upload
      // showed nothing at all.
      //
      // The DM was the last to find out: _bgMapPath is still null at the
      // moment of upload, so their stage kept the in-memory data URL and
      // looked right. Only the players — and the DM's next reload — got the
      // dead one. The comment this replaces said uploads "don't have a path",
      // which stopped being true the day uploads started being shared.
      const url = this._bgLevelUrl(dispW) || ((this._bgMapPath && !this._isSharedUpload(this._bgMapPath))
        ? assetUrl(this._bgMapPath)
        : _mapBgImage.src);
      stage.style.backgroundImage = `url("${url}")`;
      // (a big picture: its smaller copies made once it's on, for zooming out)
      if (!this._bgLevels || this._bgLevels.img !== _mapBgImage){ clearTimeout(this._bgLevelsT); this._bgLevelsT = setTimeout(() => this._makeBgLevels(), 600); }
      stage.style.backgroundSize = `${dispW}px ${dispH}px`;
      stage.style.backgroundRepeat = 'no-repeat';
      stage.style.backgroundPosition = '0 0';
      stage.style.backgroundColor = '';
    } else {
      stage.style.backgroundImage = 'none';
      stage.style.backgroundRepeat = '';
      stage.style.backgroundPosition = '';
      stage.style.backgroundColor = this._bgColor;
    }
  },

  // Drawn once for however many calls one piece of work makes — mounting the
  // map called this seven times, ~26 ms each (most of 200 ms on a phone's
  // switch to the Map tab). The draw runs before the next paint, with the
  // last call's canvas and cell size.
  _drawGrid(canvas, cs){
    this._gridPend = { canvas, cs };
    if (this._gridQueued) return;
    this._gridQueued = true;
    const run = () => { this._gridQueued = false; const p = this._gridPend; this._gridPend = null; if (p && p.canvas) this._drawGridNow(p.canvas, p.cs); };
    if (typeof queueMicrotask === 'function') queueMicrotask(run); else Promise.resolve().then(run);
  },
  _drawGridNow(canvas,cs){
    const W=this._cols*cs, H=this._rows*cs;
    // Sizes the backing store (at k× for sharpness — see _sizeLayer) and
    // returns a context pre-scaled by k, so everything below stays in stage
    // coordinates exactly as it was.
    const ctx=this._sizeLayer(canvas,W,H);
    ctx.clearRect(0,0,W,H);

    const gt = this._gridType || (this._showGrid ? 'square' : 'none');

    // Grid hidden — still keep the canvas sized, paint the optional hover
    // highlight, then let fog draw on top.
    if (gt === 'none' || !this._showGrid){
      if (this._cellHighlight) this._drawCellHighlight(ctx, cs, gt);
      this._drawFog();
      return;
    }

    // Grid opacity (0–100 from the sidebar; shared — the DM's setting syncs
    // to the player view via broadcast/Firebase). Below 60% (the default)
    // this scales the adaptive base alpha exactly as it always did; above 60%
    // it ramps from that point up to FULLY opaque at 100%. The old mapping
    // capped at the base alpha (0.25–0.4) even with the slider maxed, so the
    // grid could never be made properly bold on busy map art.
    // Pixel snapping has to happen in BACKING-STORE space, not stage space.
    //
    // _sizeLayer leaves a setTransform(k,0,0,k,0,0) on the context, so a stage
    // coordinate is multiplied by k before it rasterises. The old
    // `Math.round(x) + .5` snapped in stage space, which only lands on a
    // device half-pixel when k is exactly 1. At k = viewScale x dpr — routinely
    // fractional (1.25 on Windows display scaling, 2.75 zoomed in) — it broke
    // two ways at once:
    //   • consecutive lines landed on DIFFERENT subpixel offsets (.625, .125,
    //     .625, .875 …) so some drew crisp and others smeared over two pixels,
    //     which is the shimmer you see while zooming;
    //   • rounding to whole STAGE pixels quantised a fractional cell size
    //     (77 x 0.44 = 33.88) into gaps of 34,34,34,34,33 — an error the CSS
    //     scale then magnified to 2.75 device px at k=2.75, i.e. one line
    //     visibly out of place.
    //
    // Snapping in device space fixes both: every line lands on the backing
    // pixel grid at any k, and the residual spacing error is bounded at ONE
    // device pixel, which is the floor for a non-integer cell size.
    const k = this._canvasK(W, H);
    // One definition of how a grid line looks, shared with the Turn View's
    // thumbnail — see sktGridPaint. It used to live only here, which is how
    // the Turn View ended up ignoring Opacity and Width entirely.
    let _solidLum = null;
    if (!this._gridColor && !_mapBgImage){
      const hex = String(this._bgColor || '').replace('#','');
      if (hex.length === 6){
        const r=parseInt(hex.slice(0,2),16), g=parseInt(hex.slice(2,4),16), bv=parseInt(hex.slice(4,6),16);
        _solidLum = (r*299 + g*587 + bv*114) / 1000;
      }
    }
    const _paint = sktGridPaint({
      gridColor: this._gridColor, gridOpacity: this._gridOpacity,
      gridWidth: this._gridWidth, k,
      artLum: _mapBgImage ? _bgLuminance() : null,
      solidLum: _solidLum,
    });
    const gridColor = _paint.color;

    ctx.strokeStyle = _paint.color;
    // Pick a whole number of backing pixels for the stroke, then express it
    // back in stage units so it survives the k transform exactly. The
    // half-pixel offset applies only to odd widths — an even-width stroke
    // straddles an integer boundary cleanly.
    const wDev = _paint.wDev;
    const half = _paint.half;
    const snap = v => (Math.round(v * k - half) + half) / k;
    ctx.lineWidth = wDev / k;
    // Offsets are stored in image-pixel space; convert to on-screen pixels.
    const scale = _mapBgImage ? (this._bgMapScale || 1) : 1;
    const offX = (((this._gridOffsetX || 0) * scale) % cs + cs) % cs;
    const offY = (((this._gridOffsetY || 0) * scale) % cs + cs) % cs;

    if (gt === 'hex'){
      this._drawHexGrid(ctx, cs, W, H, offX, offY);
    } else {
      for (let x = offX; x <= W + .01; x += cs){
        const sx = snap(x);
        ctx.beginPath(); ctx.moveTo(sx, 0); ctx.lineTo(sx, H); ctx.stroke();
      }
      for (let y = offY; y <= H + .01; y += cs){
        const sy = snap(y);
        ctx.beginPath(); ctx.moveTo(0, sy); ctx.lineTo(W, sy); ctx.stroke();
      }
    }

    // Cell-highlight overlay (above grid lines, below fog).
    if (this._cellHighlight) this._drawCellHighlight(ctx, cs, gt);

    // Draw fog on top of grid
    this._drawFog();
  },

  // Flat-top hex tiling. `cs` is the cell size (also the hex's corner-to-corner
  // width). Columns are spaced by 3/4·cs horizontally; even columns are offset
  // by half a hex height vertically. Honors gridOffsetX/Y the same way the
  // square grid does so the two-click align tool keeps working on hex maps.
  _drawHexGrid(ctx, cs, W, H, offX, offY){
    const s = cs / 2;                   // corner radius
    const h = s * Math.sqrt(3);          // flat-to-flat height
    const colStep = s * 1.5;             // horizontal spacing between columns
    // Build the six corner deltas once.
    const corners = [];
    for (let i=0;i<6;i++){
      const a = i * Math.PI/3;           // 0, 60, 120, …
      corners.push([Math.cos(a)*s, Math.sin(a)*s]);
    }
    // Start one column / one row off-canvas so partial hexes on the edges
    // still draw. The offset wrap keeps the pattern aligned with the square
    // grid the alignment tool produced.
    const startCol = Math.floor(-offX / colStep) - 1;
    const endCol   = Math.ceil((W - offX) / colStep) + 1;
    for (let c = startCol; c <= endCol; c++){
      const cx = offX + c * colStep;
      const yShift = (c & 1) ? h/2 : 0;  // odd columns offset
      const startRow = Math.floor((-offY - yShift) / h) - 1;
      const endRow   = Math.ceil((H - offY - yShift) / h) + 1;
      for (let r = startRow; r <= endRow; r++){
        const cy = offY + yShift + r * h + h/2;
        ctx.beginPath();
        ctx.moveTo(cx + corners[0][0], cy + corners[0][1]);
        for (let i=1;i<6;i++) ctx.lineTo(cx + corners[i][0], cy + corners[i][1]);
        ctx.closePath();
        ctx.stroke();
      }
    }
  },

  // Paint a translucent fill on the cell currently under the cursor. Works
  // for square and hex; no-op when no hover or when the cursor is outside
  // the stage.
  _drawCellHighlight(ctx, cs, gt){
    const hc = this._hoverCell;
    if (!hc) return;
    ctx.save();
    ctx.fillStyle = 'rgba(212,165,116,0.22)';      // soft accent tint
    ctx.strokeStyle = 'rgba(212,165,116,0.85)';
    ctx.lineWidth = 2;
    const scale = _mapBgImage ? (this._bgMapScale || 1) : 1;
    const offX = (((this._gridOffsetX || 0) * scale) % cs + cs) % cs;
    const offY = (((this._gridOffsetY || 0) * scale) % cs + cs) % cs;
    if (gt === 'hex'){
      const s = cs / 2;
      const h = s * Math.sqrt(3);
      const colStep = s * 1.5;
      const cx = offX + hc.q * colStep;
      const cy = offY + ((hc.q & 1) ? h/2 : 0) + hc.r * h + h/2;
      ctx.beginPath();
      for (let i=0;i<6;i++){
        const a = i * Math.PI/3;
        const x = cx + Math.cos(a)*s, y = cy + Math.sin(a)*s;
        if (i===0) ctx.moveTo(x,y); else ctx.lineTo(x,y);
      }
      ctx.closePath();
    } else {
      // square (or grid-less — still uses the cellSize box).
      const x = offX + hc.col * cs, y = offY + hc.row * cs;
      ctx.beginPath();
      ctx.rect(x, y, cs, cs);
    }
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  },

  // Convert stage-pixel coordinates to the hovered cell. Returns null when
  // outside the cols×rows envelope. Square → {col,row}; hex → {q,r}.
  // The Align offset in stage pixels, wrapped into one cell.
  _gridOffPx(){
    const cs = this._csScreen();
    const scale = _mapBgImage ? (this._bgMapScale || 1) : 1;
    return { x: (((this._gridOffsetX || 0) * scale) % cs + cs) % cs, y: (((this._gridOffsetY || 0) * scale) % cs + cs) % cs };
  },
  _cellAtPx(px, py){
    const cs = this._csScreen();
    const gt = this._gridType || 'square';
    const { x: offX, y: offY } = this._gridOffPx();
    if (gt === 'hex') return sktHexAt(px, py, cs, offX, offY);
    const col = Math.floor((px - offX) / cs);
    const row = Math.floor((py - offY) / cs);
    if (col < 0 || row < 0 || col >= this._cols || row >= this._rows) return null;
    return {col, row};
  },

  // Coalesce canvas repaints into one per animation frame. Fog painting and
  // cell-hover both fire on mousemove (up to ~120/s on a high-rate mouse) and
  // each used to trigger a synchronous full redraw — clearing and refilling
  // the whole stage, then re-walking every revealed cell and every stroke.
  // Batching means at most one redraw per displayed frame, which is all the
  // screen can show anyway. Network broadcast is throttled separately
  // (_broadcastThrottled, ~80ms) — this is purely about paint cost.
  _invalidate(what){
    this._dirty = Object.assign(this._dirty || {}, what || {});
    if (this._rafPending) return;
    const run = () => {
      this._rafPending = null;
      const d = this._dirty || {}; this._dirty = {};
      if (!this._body) return;
      if (d.grid){
        const c = this._body.querySelector('#map-canvas');
        // _drawGrid finishes by calling _drawFog itself, so a pending fog
        // repaint is already covered by this path.
        if (c){ this._drawGrid(c, this._csScreen()); d.fog = false; }
      }
      if (d.fog)     this._drawFog();
      if (d.strokes) this._drawAllStrokes();
      if (d.tokens)  this._renderTokens();
    };
    this._rafPending = (typeof requestAnimationFrame === 'function')
      ? requestAnimationFrame(run)
      : setTimeout(run, 16);
  },

  // Is this stage point under fog right now? Mirrors exactly how _drawFog
  // composites: everything starts fogged, cells in _fog are revealed, then
  // free-brush strokes apply in the order they were painted, last one wins.
  //
  // _renderTokens used to answer this itself with `_fog.has(floor(x/cs))`,
  // which was wrong twice over. It ignored _fogStrokes, so a DM using the free
  // brush revealed the room to the players but every monster standing in it
  // stayed invisible — and, in the other direction, a free-brush HIDE over a
  // cell-revealed square left the token showing. It also dropped the Align
  // offset that fogPaint applies when building the cell key, so on any map
  // whose grid has been aligned the lookup was a cell off.
  // A creature is hidden by the fog only when all of its space is: a Large
  // one at the edge of the lit room, three of its four squares in view, was
  // hidden whole because the square under its centre was still dark.
  _tokenFogged(t){
    if (!t || t.x == null) return false;
    const s = Math.max(1, Math.round(+t.size || 1));
    if (s === 1) return this._isFogged(t.x, t.y);
    const u = this._tokenUnitScreen() || this._csScreen() || 50;
    for (let i = 0; i < s; i++) for (let j = 0; j < s; j++)
      if (!this._isFogged(t.x + (i - (s - 1) / 2) * u, t.y + (j - (s - 1) / 2) * u)) return false;
    return true;
  },
  // The fog's row, while painting: what a drag does (Reveal or Hide), how
  // (a brush, or a box for a whole room), the brush's size in squares, the
  // whole map at once, and Done. The rest (grid or free brush, its shape, soft
  // edges) stays in ⚙.
  _fogBarHtml(){
    const hide = this._fogPaintMode === 'hide', box = !!this._fogBox, r = this._fogRadius || 1;
    const b = (act, on, label, title) => '<button class="btn' + (on ? ' active' : '') + '" data-mact="' + act + '" title="' + esc(title) + '">' + label + '</button>';
    return '<div class="map-fog-bar">'
      + '<span class="map-fog-lab">Fog</span>'
      + '<span class="map-fog-seg">' + b('fog-do-reveal', !hide, 'Reveal', 'A drag clears the fog: the players see what’s under it')
      +   b('fog-do-hide', hide, 'Hide', 'A drag puts the fog back') + '</span>'
      + '<span class="map-fog-seg">' + b('fog-brush', !box, 'Brush', 'Paint over the map')
      +   b('fog-box', box, 'Box', 'Drag a box: a whole room at once') + '</span>'
      + (box ? '' : '<label class="map-fog-size" title="Brush size ( [ and ] )">Size <input type="range" id="fog-radius" min="1" max="5" value="' + r + '"><span id="fog-radius-val">' + this._fogSizeWords(r) + '</span></label>')
      + '<span class="map-fog-hint">' + (box ? 'Drag a box over the map to ' : 'Drag over the map to ') + (hide ? 'hide it' : 'reveal it') + '<span class="map-fog-alt"> · Alt-drag to ' + (hide ? 'reveal' : 'hide') + '</span></span>'
      + '<span class="map-fog-gap"></span>'
      + b('fog-preview', !!this._fogPreview, 'Players’ view', 'The fog as black as on the players’ screens, to check what they can see')
      + b('fog-show-all', false, 'Reveal all', 'The players see the whole map')
      + b('fog-hide-all', false, 'Hide all', 'Cover the whole map again')
      + '<button class="btn primary" data-mact="fog-toggle" title="Stop painting (Esc)">Done</button>'
      + '</div>';
  },
  // The DM's line under the map: what a press or a drag does with the tool
  // that's out, and the way out. It said "Drag tokens · Right-click for
  // options" whatever was out, under a pencil or a wall.
  _toolHint(){
    if (this._fogTool && this._fog !== null) return 'Painting the fog · Esc or Done to move tokens again';
    const sh = this._tplShape;   // (not the menu: this runs while the toolbar is redrawn, the old menu still up)
    switch (this._tool){
      case 'draw':  return 'Drawing: drag on the map · Esc to stop';
      case 'erase': return 'Erasing: swipe across a drawing or a token · Esc to stop';
      case 'ruler': return 'Measuring: drag from one point to another · Esc to stop';
      case 'align': return 'Align: click two corners of one printed square · Esc to stop';
      case 'area':
        if (this._pendArea) return this._pendArea.spell + ': click where it ' + (this._pendArea.self ? 'points' : 'goes') + ' · Esc to stop';
        if (sh === 'wall' || sh === 'door') return 'Building: drag from one end of the ' + sh + ' to the other · click one for its options · Esc to stop';
        if (sh === 'lamp')    return 'Building: click to place a light · drag one to move it · Esc to stop';
        if (sh === 'terrain') return 'Building: drag a box over the rough ground · click one for its options · Esc to stop';
        if (sh === 'note')    return 'Building: click to leave a note only you see · Esc to stop';
        return 'Area: click the map, or press a creature, to drop it · drag it to move, its dot to turn · Esc to stop';
    }
    return 'Drag tokens · Right-click for options · Hold to ping';
  },
  // What the map settings hide: "Tokens", "NPC tokens", "Names"… or ''.
  _hiddenTokensWords(){
    if (this._tokensVisible === false) return 'Tokens';
    const w = [];
    if (this._pcsVisible === false) w.push('PC tokens');
    if (this._npcsVisible === false) w.push('NPC tokens');
    if (this._namesVisible === false) w.push('Names');
    return w.join(', ');
  },
  // A brush of radius r covers a (2r−1)-square block: "3×3".
  _fogSizeWords(r){ const n = 2 * (r || 1) - 1; return n + '×' + n; },
  // The whole map revealed, or covered again: free-brush strokes go too, or
  // a stroke painted before would still show through (or still cover).
  _fogAll(reveal){
    const all = new Set();
    if (reveal) for (let x = 0; x < this._cols; x++) for (let y = 0; y < this._rows; y++) all.add(x + ',' + y);
    this._fog = all; this._fogStrokes = [];
    this._saveMap(); this._drawFog(); this._broadcast();
  },
  // A box's squares (or, with the free brush, the box itself) revealed or
  // hidden. a and b are corners in stage pixels.
  _fogBoxApply(a, b, mode){
    if (this._fog === null || !a || !b) return false;
    const cs = this._csScreen();
    const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x), y0 = Math.min(a.y, b.y), y1 = Math.max(a.y, b.y);
    if ((this._fogBrushMode || 'grid') === 'free'){
      if (x1 - x0 < 2 || y1 - y0 < 2) return false;
      this._fogStrokes.push({ xc: (x0 + x1) / 2 / cs, yc: (y0 + y1) / 2 / cs, r: 0, rw: (x1 - x0) / 2 / cs, rh: (y1 - y0) / 2 / cs, op: mode, shape: 'rect' });
      return true;
    }
    const sc = _mapBgImage ? (this._bgMapScale || 1) : 1;
    const offX = (((this._gridOffsetX || 0) * sc) % cs + cs) % cs, offY = (((this._gridOffsetY || 0) * sc) % cs + cs) % cs;
    const gx0 = Math.max(0, Math.floor((x0 - offX) / cs)), gx1 = Math.min(this._cols - 1, Math.floor((x1 - offX) / cs));
    const gy0 = Math.max(0, Math.floor((y0 - offY) / cs)), gy1 = Math.min(this._rows - 1, Math.floor((y1 - offY) / cs));
    let changed = false;
    for (let x = gx0; x <= gx1; x++) for (let y = gy0; y <= gy1; y++){
      const k = x + ',' + y;
      if (mode === 'hide' ? this._fog.delete(k) : (!this._fog.has(k) && (this._fog.add(k), true))) changed = true;
    }
    return changed;
  },
  // The box being dragged, drawn on the stage (a dashed outline).
  _fogBoxShow(a, b){
    const stage = this._body && this._body.querySelector('#map-stage'); if (!stage) return;
    let el = stage.querySelector('.map-fog-box');
    if (!a){ if (el) el.remove(); return; }
    if (!el){ el = document.createElement('div'); el.className = 'map-fog-box'; stage.appendChild(el); }
    el.classList.toggle('hide', this._fogBoxDrag && this._fogBoxDrag.mode === 'hide');
    // (the outline the same on screen at any zoom: the stage is scaled)
    const z = (typeof this._screenScale === 'function' && this._screenScale()) || 1;
    Object.assign(el.style, { left: Math.min(a.x, b.x) + 'px', top: Math.min(a.y, b.y) + 'px', width: Math.abs(b.x - a.x) + 'px', height: Math.abs(b.y - a.y) + 'px', borderWidth: (3 / z).toFixed(2) + 'px' });
  },
  // The brush under the pointer, before a press: the squares a click will
  // reveal (or hide, Alt held), or the free brush's mark. Not for a box
  // (its corner is the pointer) or a finger (no hover).
  _fogCursorAt(e, canvas){
    const stage = this._body && this._body.querySelector('#map-stage'); if (!stage) return;
    let el = stage.querySelector('.map-fog-cursor');
    if (!e || !this._fogTool || this._fog === null || this._fogBox){ if (el) el.remove(); return; }
    const p = this._stagePoint(e.clientX, e.clientY, canvas), cs = this._csScreen(), r = this._fogRadius || 1;
    const hide = (this._fogPaintMode === 'hide') !== !!e.altKey, circle = (this._fogBrushShape || 'square') === 'circle';
    let x, y, w;
    if ((this._fogBrushMode || 'grid') === 'free'){ const rc = Math.max(0.25, r - 0.5) * cs; x = p.x - rc; y = p.y - rc; w = rc * 2; }
    else {
      const sc = _mapBgImage ? (this._bgMapScale || 1) : 1;
      const offX = (((this._gridOffsetX || 0) * sc) % cs + cs) % cs, offY = (((this._gridOffsetY || 0) * sc) % cs + cs) % cs;
      const gx = Math.floor((p.x - offX) / cs), gy = Math.floor((p.y - offY) / cs);
      x = offX + (gx - r + 1) * cs; y = offY + (gy - r + 1) * cs; w = (2 * r - 1) * cs;
    }
    if (!el){ el = document.createElement('div'); el.className = 'map-fog-cursor'; stage.appendChild(el); }
    el.classList.toggle('hide', hide);
    const z = (typeof this._screenScale === 'function' && this._screenScale()) || 1;
    Object.assign(el.style, { left: x + 'px', top: y + 'px', width: w + 'px', height: w + 'px', borderRadius: circle && r > 1 ? '50%' : '0', borderWidth: (2 / z).toFixed(2) + 'px' });
  },
  _isFogged(px, py){
    if (!this._fog) return false;               // fog disabled entirely
    const cs = this._csScreen();
    const sc = _mapBgImage ? (this._bgMapScale || 1) : 1;
    const offX = (((this._gridOffsetX || 0) * sc) % cs + cs) % cs;
    const offY = (((this._gridOffsetY || 0) * sc) % cs + cs) % cs;
    const gx = Math.floor((px - offX) / cs), gy = Math.floor((py - offY) / cs);
    let fogged = !this._fog.has(gx + ',' + gy);
    for (const s of (this._fogStrokes || [])){
      const x = s.xc * cs, y = s.yc * cs, r = s.r * cs;
      const inside = s.shape === 'circle'
        ? ((px - x) * (px - x) + (py - y) * (py - y)) <= r * r
        // (a box: its own width and height)
        : s.shape === 'rect' ? (Math.abs(px - x) <= s.rw * cs && Math.abs(py - y) <= s.rh * cs)
        : (Math.abs(px - x) <= r && Math.abs(py - y) <= r);
      if (inside) fogged = (s.op === 'hide');
    }
    return fogged;
  },

  _drawFog(forceResize){
    const b=this._body;if(!b)return;
    // Use a dedicated fog canvas layered above the grid canvas
    const stage=b.querySelector('#map-stage');if(!stage)return;
    let fogCanvas=stage.querySelector('#fog-canvas');
    // Fog canvas matches the on-screen stage so cells overlay the visible grid.
    const cs=this._csScreen();
    const W=this._cols*cs, H=this._rows*cs;
    if(!fogCanvas){
      fogCanvas=document.createElement('canvas');
      fogCanvas.id='fog-canvas';
      fogCanvas.style.cssText='position:absolute;top:0;left:0;z-index:10;pointer-events:none';
      stage.appendChild(fogCanvas);
    }
    // _sizeLayer only reallocates when the backing dimensions actually change,
    // which matters because this runs on every fog-paint mousemove — assigning
    // width/height reallocates even when the value is identical. `forceResize`
    // is passed only by the requality pass, where k itself changed.
    const ctx=this._sizeLayer(fogCanvas,W,H,forceResize);
    ctx.clearRect(0,0,W,H);
    if(this._fog===null)return; // fog disabled
    // DM view: translucent so the DM can still see the map through the fog.
    // Player view: fully opaque — players shouldn't see anything in unrevealed
    // cells. Detected via the body class set by initPlayerView().
    const isPlayer = document.body.classList.contains('player-mode');
    // (the DM's Players' view, while painting: as black as theirs)
    const alpha = isPlayer || (this._fogTool && this._fogPreview) ? 1 : 0.55;

    // Fog coverage is built as an OPAQUE mask on a scratch layer and stamped
    // once at the display opacity. Painting straight onto the visible canvas
    // at 0.55 had two failures, both measured:
    //
    //  1. Reveals and hides were drawn in two passes grouped BY OPERATION —
    //     every reveal, then every hide — which threw away the order they
    //     were painted in. "Reveal, hide, re-reveal" over one spot rendered
    //     the re-reveal first and the hide last, so the spot stayed fogged
    //     and the reveal brush looked broken. Chronological order is the only
    //     thing that makes a two-way brush behave.
    //  2. Overlapping hide strokes compounded: 0.55 over 0.55 is 0.80, then
    //     0.91. Brushing back and forth turned the DM's see-through fog
    //     effectively opaque, though the code comment said it was repainting
    //     "at the same opacity as the base layer".
    //
    // Working in binary coverage fixes both: order is preserved, and fog is
    // exactly one opacity everywhere it exists.
    //
    // The scratch canvas is cached and resized on the same terms as
    // _sizeLayer, because this runs on every fog-paint mousemove and
    // allocating a full-size canvas per frame is exactly what that guards
    // against.
    let mask = this._fogMask;
    if (!mask){ mask = this._fogMask = document.createElement('canvas'); }
    if (mask.width !== fogCanvas.width || mask.height !== fogCanvas.height){
      mask.width = fogCanvas.width; mask.height = fogCanvas.height;
    }
    const mctx = mask.getContext('2d');
    // Match the k-scale/offset transform _sizeLayer applied, so everything
    // below stays in stage coordinates.
    const t = ctx.getTransform();
    mctx.setTransform(t.a, t.b, t.c, t.d, t.e, t.f);
    // Reset the composite op FIRST. The mask context is cached across repaints
    // and the loops below leave it on 'destination-out', so without this the
    // next repaint's base fill runs as an erase and the whole map comes back
    // unfogged except wherever a hide stroke happened to paint. A single call
    // looks perfect — it only shows up from the second repaint onward.
    mctx.globalCompositeOperation = 'source-over';
    mctx.clearRect(0, 0, W, H);
    mctx.fillStyle = '#000';
    mctx.fillRect(0, 0, W, H);

    // Cut out revealed cells fully
    mctx.globalCompositeOperation='destination-out';
    // Offset cells to match the drawn grid (Align-tool offset) — same formula
    // as _drawGrid + fogPaint, so painted cells render on the squares.
    const _fScale = _mapBgImage ? (this._bgMapScale || 1) : 1;
    const _offX = (((this._gridOffsetX || 0) * _fScale) % cs + cs) % cs;
    const _offY = (((this._gridOffsetY || 0) * _fScale) % cs + cs) % cs;
    this._fog.forEach(key=>{
      const [gx,gy]=key.split(',').map(Number);
      mctx.fillRect(_offX + gx*cs, _offY + gy*cs, cs, cs);
    });
    // Free-mode strokes, in the order they were painted. Coords are cell
    // fractions, scaled to the current cs so they survive zoom.
    const strokes = this._fogStrokes || [];
    const stamp = (s) => {
      const x = s.xc * cs, y = s.yc * cs, rad = s.r * cs;
      if (s.shape === 'circle'){
        mctx.beginPath(); mctx.arc(x, y, rad, 0, Math.PI*2); mctx.fill();
      } else if (s.shape === 'rect'){
        mctx.fillRect(x - s.rw * cs, y - s.rh * cs, s.rw * cs * 2, s.rh * cs * 2);
      } else {
        mctx.fillRect(x - rad, y - rad, rad*2, rad*2);
      }
    };
    strokes.forEach(s => {
      mctx.globalCompositeOperation = (s.op === 'hide') ? 'source-over' : 'destination-out';
      stamp(s);
    });

    // Stamp the finished mask once, at identity, so the already-baked
    // transform isn't applied a second time.
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha;
    ctx.drawImage(mask, 0, 0);
    ctx.restore();
    // Apply per-user hardness (0% = sharp cells, 100% = blurred fog edges).
    this._applyFogBlur();
  },

  // Every map in an adventure's data (extracted from the map picker, which
  // uses them as well): {type:'image', imageType:'map'|'mapPlayer'}, with
  // the id and parent that let a player version borrow its DM map's title.
  _extractMaps(node, out){
    if (!node) return;
    if (Array.isArray(node)){ node.forEach(n => this._extractMaps(n, out)); return; }
    if (typeof node !== 'object') return;
    if (node.type === 'image' && (node.imageType === 'map' || node.imageType === 'mapPlayer') && node.href?.path){
      const path = node.href.path;
      const fallback = path.split('/').pop().replace(/\.[^.]+$/, '');
      out.push({
        path,
        title: node.title || fallback,
        type: node.imageType,
        id: node.id,
        parentId: node.mapParent?.id,
      });
    }
    for (const k in node) this._extractMaps(node[k], out);
  },

  // Backfill player-map titles from their parent DM map so search by name finds both.
  _linkPlayerTitles(maps){
    const byId = {};
    maps.forEach(m => { if (m.id) byId[m.id] = m; });
    maps.forEach(m => {
      if (m.type === 'mapPlayer' && m.parentId && byId[m.parentId]){
        const parentTitle = byId[m.parentId].title;
        if (parentTitle && m.title === 'Player Version') m.title = parentTitle;
        // Stash searchable parent title even if the player map already had a unique name.
        m.searchTitle = parentTitle;
      }
    });
    return maps;
  },
  // A map's name as its adventure gives it ("Elfsong Tavern"), for the
  // Settings tile, which showed the file name ("009-hc2oz-map-1-2-player").
  // The adventure is read once (the picker's cache), then drawn again.
  _mapTitle(path){
    if (this._isSharedUpload(path)) return 'Uploaded map';
    const file = String(path || '').split('/').pop().replace(/\.(webp|jpg|jpeg|png)$/i, '');
    const by = this._mapsByAdv || {};
    for (const id of this._advIdsOf(path)){
      const have = by[id];
      if (!have){ this._advMapsFor(id).then(() => { if (this._settingsOpen && this._body) this._render(); }); return file; }
      const hit = have.find(x => x.path === path);
      if (hit) return hit.title ? hit.title + (hit.type === 'mapPlayer' ? ' (players\u2019)' : '') : file;
    }
    return file;
  },
  // An adventure's maps, read once (the picker shares the cache).
  _advMapsFor(id){
    this._mapsByAdv = this._mapsByAdv || {};
    if (this._mapsByAdv[id]) return Promise.resolve(this._mapsByAdv[id]);
    const L = this._advMapsLoading || (this._advMapsLoading = {});
    if (!L[id]) L[id] = fetch('data/adventure/adventure-' + id.toLowerCase() + '.json').then(r => r.ok ? r.json() : null).then(j => {
      const found = []; if (j) this._extractMaps(j, found);
      return (this._mapsByAdv[id] = this._linkPlayerTitles(found));
    }).catch(() => (this._mapsByAdv[id] = [])).finally(() => { delete L[id]; });
    return L[id];
  },
  // …and once it's there: for what's asked for straight away (the name a
  // save suggests), not just what's drawn again when it comes.
  _mapTitleAsync(path){
    return Promise.all(this._advIdsOf(path).map(id => this._advMapsFor(id))).then(() => this._mapTitle(path), () => this._mapTitle(path));
  },

  // Right-side Settings drawer. Renders only when this._settingsOpen.
  // Wires up in _wire alongside the toolbar buttons.
  _renderSettingsSidebar(){
    const mapName = !this._bgMapPath ? 'No map'
      : this._isSharedUpload(this._bgMapPath) ? 'Uploaded map'
      : this._mapTitle(this._bgMapPath);
    const fogOn = this._fog !== null;
    const paint = this._fogPaintMode;
    // Brush size slider in screenshot is 0–100; map to internal 1–5 cells.
    const brushPct = Math.round(((this._fogRadius||1) - 1) / 4 * 100);
    const tile = (key, label, sub, on, extra) => {
      const cls = 'bm-set-tile' + (on?' active':'') + (extra && extra.disabled ? ' disabled' : '');
      const dis = extra && extra.disabled ? ' disabled' : '';
      const title = extra && extra.title ? ' title="' + esc(extra.title) + '"' : '';
      return '<button class="' + cls + '" data-bmset="' + key + '"' + dis + title + '>'
        + '<span class="bm-set-tile-label">' + esc(label) + '</span>'
        + (sub ? '<span class="bm-set-tile-sub">' + esc(sub) + '</span>' : '')
        + '</button>';
    };
    const slider = (key, label, value, suffix, min, max) => {
      min = min!=null?min:0; max = max!=null?max:100;
      return '<div class="bm-set-slider">'
        + '<div class="bm-set-slider-row"><span>' + esc(label) + '</span>'
        // Whole numbers on screen: a grid fitted to a map comes out as 38.46473.
        + '<span class="bm-set-slider-val" id="bm-set-' + key + '-val">' + esc((typeof value === 'number' ? Math.round(value) : value) + suffix) + '</span></div>'
        + '<input type="range" id="bm-set-' + key + '" min="' + min + '" max="' + max + '" value="' + value + '">'
        + '</div>';
    };
    return ''
      + '<aside class="bm-settings">'
      + '<div class="bm-set-head"><span>Settings</span><button class="btn icon-btn" data-bmset="close" title="Close">×</button></div>'

      + '<div class="bm-set-section-head">MAP</div>'
      + '<div class="bm-set-tiles">'
      +   tile('pick-map',    'Battlemap',  mapName,          !!this._bgMapPath, {})
      +   tile('fog-toggle',  'Fog of War', fogOn?'On':'Off', fogOn,             {})
      +   tile('rotate',      'Rotate',     (this._mapRotation||0)+'°', !!this._mapRotation, {})
      + '</div>'
      + '<div class="bm-set-slider">'
      +   '<div class="bm-set-slider-row"><span>Background</span><span class="bm-set-slider-val">around the map</span></div>'
      +   '<input type="color" id="bm-set-bgcolor" value="' + esc(this._bgColor || '#1a1a1a') + '"'
      +     ' style="width:100%;height:26px;padding:1px;border:1px solid var(--border);border-radius:4px;background:var(--panel-2);cursor:pointer" title="Background colour">'
      + '</div>'

      + '<div class="bm-set-section-head">LIGHT</div>'
      + '<div class="bm-set-tiles three">'
      +   tile('light-bright', 'Bright', 'day, a lit hall', (this._light || 'bright') === 'bright', {title:'Everyone sees everything (but walls)'})
      +   tile('light-dim',    'Dim',    'dusk, moonlight', this._light === 'dim', {title:'Lightly obscured: everyone still sees'})
      +   tile('light-dark',   'Dark',   'a cave, no moon', this._light === 'dark', {title:'Only what light or darkvision reaches is seen'})
      + '</div>'
      // (Reveal, Hide, Reveal all and Hide all are on the fog bar, under the
      // toolbar's Fog: two sets of the same buttons was the old fog's muddle.
      // Here, only how the brush paints.)
      + '<div class="bm-set-section-head">FOG BRUSH</div>'
      + '<div class="bm-set-note">Paint with the toolbar’s Fog. These set how its brush lands.</div>'
      + '<div class="bm-set-section-head">BRUSH MODE</div>'
      + '<div class="bm-set-tiles two">'
      +   tile('fog-mode-grid', 'Grid', 'Snap to cells', this._fogBrushMode==='grid', {disabled:!fogOn,title:fogOn?'':'Enable Fog of War first'})
      +   tile('fog-mode-free', 'Free', 'Pixel-level',   this._fogBrushMode==='free', {disabled:!fogOn,title:fogOn?'':'Enable Fog of War first'})
      + '</div>'

      + '<div class="bm-set-section-head">BRUSH SHAPE</div>'
      + '<div class="bm-set-tiles two">'
      +   tile('fog-shape-square', 'Square', '', this._fogBrushShape==='square', {disabled:!fogOn,title:fogOn?'':'Enable Fog of War first'})
      +   tile('fog-shape-circle', 'Circle', '', this._fogBrushShape==='circle', {disabled:!fogOn,title:fogOn?'':'Enable Fog of War first'})
      + '</div>'

      + slider('hardness', 'Edge hardness', this._fogHardness, '%', 0, 100)

      + '<div class="bm-set-section-head">GRID</div>'
      + '<div class="bm-set-tiles four">'
      +   tile('grid-square', 'Square', '', this._gridType === 'square', {})
      +   tile('grid-hex',    'Hex',    '', this._gridType === 'hex',    {})
      +   tile('grid-none',   'None',   '', this._gridType === 'none',   {})
      +   tile('grid-cell',   'Cell',   '', !!this._cellHighlight, {title:'Hover highlight'})
      + '</div>'
      + '<div class="bm-set-tiles">'
      +   tile('snap',  'Snap', 'tokens to cells', !!this._snapToGrid, {title:'Snap tokens to the grid when dropped (Shift inverts)'})
      +   tile('match-grid', 'Match', 'its squares', false, {disabled: !_mapBgImage, title: _mapBgImage ? 'Line the grid up with the map’s own squares: from the adventure’s data, or found on the picture' : 'Choose a map first'})
      +   tile('align', 'Align', 'to a printed grid', this._tool === 'align', {disabled: !(this._bgMapPath || _mapBgImage), title: (this._bgMapPath || _mapBgImage) ? 'Click two opposite corners of one printed cell' : 'Choose a map first'})
      +   tile('reset-align', 'Reset', 'alignment', false, {disabled: !(this._gridOffsetX || this._gridOffsetY), title:'Put the grid offset back to 0,0'})
      + '</div>'
      + slider('cellsize', 'Cell Size', this._cellSize,   'px', 16, 200)
      // Scale is a PROPERTY OF THE MAP, not something to infer from how many
      // pixels a cell happens to be. A dungeon square is 5 ft, a city block
      // map might be 20, and an overland hex is miles — nothing about the
      // pixel size distinguishes them.
      + '<div class="bm-set-slider">'
      +   '<div class="bm-set-slider-row"><span>Scale</span>'
      +   '<span class="bm-set-slider-val">per ' + (this._gridType === 'hex' ? 'hex' : 'square') + '</span></div>'
      +   '<div class="bm-set-scale">'
      +     '<input type="number" id="bm-set-ftper" min="0" step="any" value="' + (this._ftPerCell || 5) + '" aria-label="Distance per cell">'
      +     '<select id="bm-set-ftunit" aria-label="Unit">'
      +       '<option value="ft"' + ((this._ftPerCell||5) < 5280 ? ' selected' : '') + '>ft</option>'
      +       '<option value="mi">miles</option>'
      +     '</select>'
      +   '</div>'
      + '</div>'
      // How a diagonal counts. The Player's Handbook's 5 ft a square is the
      // default; the DMG's 5-10-5 and the true distance are the table's call.
      + (this._gridType === 'hex' ? '' : '<div class="bm-set-slider">'
      +   '<div class="bm-set-slider-row"><span>Diagonals</span></div>'
      +   '<select id="bm-set-diag" aria-label="How diagonals are counted" style="width:100%">'
      +     SKT_DIAG_RULES.map(r => '<option value="' + r[0] + '"' + ((this._diagRule || 'five') === r[0] ? ' selected' : '') + ' title="' + esc(r[2]) + '">' + esc(r[1]) + '</option>').join('')
      +   '</select>'
      +   '<div style="font-size:var(--fs-xs);color:var(--text-muted);margin-top:4px">' + esc(((SKT_DIAG_RULES.find(r => r[0] === (this._diagRule || 'five')) || SKT_DIAG_RULES[0])[2])) + '</div>'
      + '</div>')
      + slider('opacity',  'Opacity',   this._gridOpacity, '%', 0, 100)
      + slider('gridwidth','Line Width', this._gridWidth || 1, 'px', 1, 4)
      // Colour. Auto samples the map art for contrast; the swatch overrides it.
      // Auto is shown as a pressed state rather than a separate "reset" button
      // so it reads as the two-way choice it is.
      + '<div class="bm-set-slider">'
      +   '<div class="bm-set-slider-row"><span>Line Colour</span>'
      +     '<span class="bm-set-slider-val">' + (this._gridColor ? esc(this._gridColor) : 'Auto') + '</span></div>'
      +   '<div style="display:flex;gap:6px;align-items:center">'
      +     '<input type="color" id="bm-set-gridcolor" value="' + esc(this._gridColor || this._autoGridHex()) + '"'
      +       ' style="flex:1;height:26px;padding:1px;border:1px solid var(--border);border-radius:4px;background:var(--panel-2);cursor:pointer"'
      +       ' title="Pick a grid line colour">'
      +     '<button class="bm-set-tile' + (this._gridColor ? '' : ' active') + '" data-bmset="grid-color-auto"'
      +       ' style="flex:0 0 auto;padding:4px 10px" title="Match the map automatically">'
      +       '<span class="bm-set-tile-label">Auto</span></button>'
      +   '</div>'
      + '</div>'

      + '<div class="bm-set-section-head">TOKENS</div>'
      + '<div class="bm-set-tiles four">'
      +   tile('tok-all',   'Tokens', '', this._tokensVisible, {})
      +   tile('tok-names', 'Names',  '', this._namesVisible,  {})
      +   tile('tok-pcs',   'PCs',    '', this._pcsVisible,    {})
      +   tile('tok-npcs',  'NPCs',   '', this._npcsVisible,   {})
      + '</div>'

      + '<button class="btn primary bm-set-load-init" data-bmset="load-init" title="Put every party member’s token on the map, around the middle of your view (in a fight, the ones in it)">Place the whole party</button>'
      + '</aside>';
  },

  _renderTokens(){
    const b=this._body;if(!b)return;
    const stage=b.querySelector('#map-stage');if(!stage)return;
    this._footMove();
    // For fog-cell mapping and default placement we want the on-screen cell
    // size (tokens are stored in stage-pixel coords). Visual diameter still
    // uses the natural cellSize × scale via tokScale below.
    const cs=this._csScreen();
    // Sweep ALL token layers including the rotated facing-arrow overlays.
    // Facing divs (.map-token-facing) are appended per rotated token below;
    // if they aren't cleared here they accumulate every _renderTokens() call
    // (fog paint, drag, zoom all re-render) and pile up as z-fighting clones.
    stage.querySelectorAll('.map-token, .map-token-name, .map-token-facing, .map-token-conds, .map-token-elev').forEach(el=>el.remove());

    const tokScale = this._bgMapScale || 1;
    // Player view: hide non-PC tokens that sit in unrevealed cells. The DM
    // sees everything regardless. Fog set is keyed by "gx,gy" — derive cell
    // from the token's pixel center.
    const isPlayer = document.body.classList.contains('player-mode');
    const _sS = isPlayer ? this._sightSrc() : null, _sE = _sS && _sS.on ? this._sightViewers() : null;
    // Batch all token/name/facing nodes into one fragment so the browser does
    // a single layout pass instead of one per appendChild (3 nodes × N tokens).
    const frag = document.createDocumentFragment();
    this._tokens.forEach(t=>{
      const size=t.size||1;
      // Tokens store pixel coordinates (center). Default to middle of stage
      // for any token that's somehow missing them (shouldn't happen post-migration).
      if (t.x == null) t.x = cs * size / 2;
      if (t.y == null) t.y = cs * size / 2;
      // Still fogged where this token stands → hide it from players. See
      // _isFogged: it accounts for free-brush strokes and the Align offset,
      // which the inline cell lookup here did not.
      if (isPlayer && !t.isPC && this._tokenFogged(t)) return;
      // Put on the board but not revealed yet: the ambush in the rafters,
      // the invisible stalker. The DM sees it ghosted; a player's screen is
      // never told it exists.
      if (isPlayer && t.hidden) return;
      // In the dark, behind a wall, out of their darkvision's reach: unseen.
      if (isPlayer && !t.isPC && !this._playerSees(t, _sS, _sE)) return;
      const px=t.x;
      // The player's OWN token above the fog on their screen (the fog is
      // opaque there, at 10): walked into it, it was under the black and
      // couldn't be found to move again. Anyone else in the fog stays under
      // it, hidden (a monster there isn't drawn at all). Theirs: their
      // character, and what they move (a summon, a companion).
      const zT = isPlayer && typeof sktPlayerMayMoveToken === 'function' && sktPlayerMayMoveToken(t) ? 11 : 2;
      const py=t.y;
      // Visual diameter scales with the bg image so tokens stay proportional
      // to the map at any zoom level.
      const dim=(size*this._tokenUnit()-4) * tokScale;

      const el=document.createElement('div');
      const hasIcon = !!this._tokenFace(t);
      // PCs only show their first name on the map ("Zindle" instead of the
      // full "Zindle \"Deathwhistle\" Farrago"). NPCs keep their full label.
      const displayLabel = this._tokenDisplayLabel(t);
      el.className=`map-token ${t.isPC?'pc':'npc-t'} ${t.dead?'dead':''} ${this._selected===t.id?'selected':''}${hasIcon?' has-icon':''}${this._group && this._group.has(t.id) ? ' grouped' : ''}`
        + (t.hidden ? ' tok-hidden' : '') + (this._woundOf(t) ? ' ' + this._woundOf(t) : '') + (this._isTurn(t) ? ' turn' : '');
      el.dataset.tid=t.id;
      el.title = this._tokenTitle(t) + (t.hidden ? ' · hidden from players' : '');
      // Two font-size regimes:
      //  - When the token shows a single-character/emoji icon (🎵 ⚔ 🐲),
      //    we want it to FILL the circle — scale font-size to roughly 60%
      //    of the token's actual pixel diameter so the glyph is unmistakable
      //    at every zoom level. The previous 11px-text-in-a-50px-circle made
      //    emojis read as tiny specks.
      //  - When the token has only initials text (no icon set), keep the
      //    smaller readable size so two letters fit side-by-side.
      const iconSource = this._tokenFace(t);
      const isImgIcon = typeof iconSource === 'string' && (iconSource.startsWith('data:image/') || iconSource.startsWith('img/') || /^https?:\/\//.test(iconSource));
      const isSvgIcon = typeof iconSource === 'string' && iconSource.startsWith('<svg');
      const isGlyphIcon = hasIcon && !isImgIcon && !isSvgIcon;
      let fontSize;
      if (isGlyphIcon){
        // ~60% of dim — leaves a small ring of the token color around the glyph.
        // Floor at 14px so the glyph stays readable when the map is zoomed far
        // out. The floor is in SCREEN px by intent, but everything here is in
        // stage px and the view transform scales it, so divide the floor by
        // _viewScale to keep its real-world meaning. (_counterScaleLabels
        // reapplies the same expression when only the zoom changes.)
        fontSize = Math.max(14 / (this._viewScale || 1), dim * 0.6);
      } else {
        fontSize = (size > 1 ? 13 : Math.max(8, 11 - (displayLabel.length > 5 ? 2 : 0))) * tokScale;
      }
      // overflow:visible, and it has to be set HERE rather than in the
      // stylesheet — this inline cssText overrides .map-token entirely, which
      // is why setting it in CSS looked right and computed to hidden.
      // Visible is what lets .map-token::after extend past the circle to give
      // touch a 32px tap target without drawing the token any bigger. Nothing
      // is actually clipped by it: portraits carry their own border-radius,
      // icon SVGs sit at 90%, and the name label is a sibling.
      // Lettering that reads on the token's colour: dark on a light token
      // (a yellow PC had white text at 1.2:1), light on a dark one.
      const ink = (typeof _bmInk === 'function') ? _bmInk(t.color) : '#fff';
      el.style.cssText=`left:${px}px;top:${py}px;width:${dim}px;height:${dim}px;background:${t.color};font-size:${fontSize.toFixed(1)}px;position:absolute;transform:translate(-50%,-50%)${this._rotDeg() ? ' rotate(' + (-this._rotDeg()) + 'deg)' : ''};z-index:${zT};border-radius:50%;border:2px solid rgba(212,165,116,0.8);display:flex;align-items:center;justify-content:center;cursor:pointer;user-select:none;font-weight:600;color:${ink};text-shadow:${ink === '#fff' ? '0 1px 2px rgba(0,0,0,.7)' : 'none'};text-align:center;line-height:1.1;overflow:visible;box-sizing:border-box`;
      if (hasIcon){
        // A picture sits in a round clip of its own. The token can't clip it
        // (it overflows on purpose, for the touch target), and a species
        // portrait is zoomed onto the face, so unclipped it spilled the whole
        // figure across the map.
        el.innerHTML = (typeof renderIcon === 'function')
          ? (isImgIcon ? '<span class="map-token-pic">' + renderIcon(iconSource, displayLabel) + '</span>' : renderIcon(iconSource, displayLabel))
          : esc(displayLabel.slice(0,2));
      } else {
        el.textContent = displayLabel.length>7?displayLabel.slice(0,6)+'…':displayLabel;
      }
      // Facing indicator — only rendered when t.rotation is set and non-zero
      // so unrotated tokens don't grow a permanent "pointing north" arrow.
      // 0° = north, increases clockwise. Drawn as a sibling so the token's
      // overflow:hidden doesn't clip it and the portrait inside stays
      // upright while the indicator rotates.
      if (t.rotation){
        const facing = document.createElement('div');
        facing.className = 'map-token-facing' + (t.isPC ? ' pc' : ' npc-t');
        facing.dataset.tid = t.id;
        facing.style.cssText = `left:${px}px;top:${py}px;width:${dim}px;height:${dim}px;position:absolute;transform:translate(-50%,-50%) rotate(${t.rotation}deg);pointer-events:none;z-index:${zT}`;
        frag.appendChild(facing);
      }
      // Name label rendered as a sibling so it sits BELOW the token circle
      // (the circle has overflow:hidden which would clip an inner label).
      const nameEl = document.createElement('div');
      nameEl.className = 'map-token-name' + (t.isPC ? ' pc' : ' npc-t');
      nameEl.dataset.tid = t.id;
      // Floor the label font size at 11px so it stays legible when the map
      // is zoomed out. Soft pill background gives constant contrast against
      // light or dark map art (the previous text-shadow alone wasn't enough
      // on busy backgrounds).
      // Floor divided by _viewScale for the same reason as the glyph floor
      // above — it must stay 11 SCREEN px, not 11 stage px.
      const nameFs = Math.max(11 / (this._viewScale || 1), 10 * tokScale);
      const nOff = this._stageDelta(0, dim / 2 + 4);
      nameEl.dataset.dx = nOff.x.toFixed(1); nameEl.dataset.dy = nOff.y.toFixed(1);
      nameEl.style.cssText = `left:${px + nOff.x}px;top:${py + nOff.y}px;font-size:${nameFs.toFixed(1)}px;position:absolute;${this._uprightTf('translateX(-50%)')};z-index:${zT};pointer-events:none;color:#fff;background:rgba(0,0,0,.6);padding:1px 6px;border-radius:8px;text-shadow:0 1px 2px rgba(0,0,0,0.9);white-space:nowrap;font-weight:600;line-height:1.25;box-sizing:border-box;overflow:hidden;text-overflow:ellipsis`;
      nameEl.textContent = displayLabel;
      frag.appendChild(nameEl);
      // Its conditions, a small pill at the token's top right: "Prone",
      // "Stunned +1" — every one of them on hover.
      if (Array.isArray(t.conds) && t.conds.length && !t.dead){
        const ce = document.createElement('div');
        ce.className = 'map-token-conds';
        ce.dataset.tid = t.id;
        const cOff = this._stageDelta(0, -dim / 2);
        ce.dataset.dx = cOff.x.toFixed(1); ce.dataset.dy = cOff.y.toFixed(1);
        const cap = k => String(k).charAt(0).toUpperCase() + String(k).slice(1);
        ce.title = t.conds.map(cap).join(', ');
        ce.textContent = cap(t.conds[0]) + (t.conds.length > 1 ? ' +' + (t.conds.length - 1) : '');
        // Centred on the top edge and no wider than the token (zoomed far out:
        // wide enough to read), so two side by side don't overlap.
        ce.style.cssText = `left:${px + cOff.x}px;top:${py + cOff.y}px;font-size:${(nameFs * 0.8).toFixed(1)}px;max-width:${Math.max(dim, 56 / (this._viewScale || 1)).toFixed(0)}px;position:absolute;${this._uprightTf('translate(-50%,-50%)')};z-index:${zT + 1};pointer-events:none;overflow:hidden;text-overflow:ellipsis`;
        frag.appendChild(ce);
      }
      // Its height, a pill at the token's right edge: "↑30 ft".
      if (+t.elev){
        const ev = document.createElement('div');
        ev.className = 'map-token-elev';
        ev.dataset.tid = t.id;
        const eOff = this._stageDelta(dim / 2, 0);
        ev.dataset.dx = eOff.x.toFixed(1); ev.dataset.dy = eOff.y.toFixed(1);
        ev.textContent = this._elevText(t);
        ev.title = (t.elev > 0 ? 'Flying ' + t.elev + ' ft up' : t.elev * -1 + ' ft below the ground');
        ev.style.cssText = `left:${px + eOff.x}px;top:${py + eOff.y}px;font-size:${(nameFs * 0.8).toFixed(1)}px;position:absolute;${this._uprightTf('translate(-25%,-50%)')};z-index:${zT + 1};pointer-events:none;white-space:nowrap`;
        frag.appendChild(ev);
      }
      // _fitTokenNames may have shortened it to fit beside a neighbour.
      el.addEventListener('mouseenter', () => nameEl.classList.add('full'));
      el.addEventListener('mouseleave', () => nameEl.classList.remove('full'));

      // Right-click on a token opens the options panel (drag/select are left-click only).
      el.addEventListener('contextmenu', e => {
        e.preventDefault(); e.stopPropagation();
        // The token panel (hit points, hide, delete) is the DM's.
        if (isPlayer) return;
        stage.querySelectorAll('.map-token').forEach(tok=>tok.classList.remove('selected'));
        el.classList.add('selected');
        this._selected = t.id;
        this._showPanel(t);
      });

      el.addEventListener('mousedown',e=>{
        // Right-click is handled by the contextmenu listener above. Don't
        // start a drag, but stop propagation so the map's pan handler doesn't
        // grab right-click here.
        if (e.button === 2){ e.stopPropagation(); return; }
        // Only left-click drives drag/select.
        if (e.button !== 0) return;
        e.stopPropagation();e.preventDefault();

        // With the ruler out, a token is where a measurement starts, not
        // something to move.
        if (this._tool === 'ruler'){ this._rulerDrag(t.x, t.y, false, t); return; }
        if (this._tool === 'area'){ const p = this._stagePoint(e.clientX, e.clientY, stage); this._areaPointerDown(p.x, p.y, e.clientX, e.clientY, false, t); return; }
        // Shift+click (the DM's, no tool up): this token into the group, or out.
        if (!isPlayer && (e.shiftKey || this._groupPick) && !this._tool){ this._groupToggle(t.id); return; }
        if (this._group && this._group.size && !this._group.has(t.id)) this._groupClear();
        // A player moves (or rubs out) only what is theirs. Someone else's:
        // a click shows what they can see of it (see _tokCard).
        if (isPlayer && !sktMayDragToken(t)){ this._tapCard(t, e.clientX, e.clientY, 'mouseup'); return; }

        if(this._tool==='erase'){
          // (a phone rubs out only its own: moving anyone is the table's
          // rule, removing a monster from a player's screen alone isn't)
          if (isPlayer && !sktPlayerMayMoveToken(t)) return;
          const i=this._tokens.findIndex(x=>x.id===t.id);
          if(i>=0){
            const wasPC = !!this._tokens[i].isPC;
            this._tokens.splice(i,1);
            this._selected=null;
            this._closePanel();
            this._saveMap();
            // PCs come back to the party-quick-bar on removal → full render.
            if (wasPC) this._render(); else this._renderTokens();
          }
          return;
        }

        // Highlight + select immediately (no panel — that's right-click only).
        stage.querySelectorAll('.map-token').forEach(tok=>tok.classList.remove('selected'));
        el.classList.add('selected');
        this._selected=t.id;

        const startX=e.clientX, startY=e.clientY;
        let curPx=t.x, curPy=t.y;
        let moved=false;
        // Drag anchor lives on this._drag (not in the closure) so a remote
        // world-scale change can rescale it in lockstep with t.x/t.y. A
        // pure-closure copy would go stale and teleport the token on the next
        // mousemove. (Local zoom no longer rescales anything — see
        // _applyViewScale — but a saved-map restore mid-drag still can.)
        const drag = this._drag = { moved:false, startPx:t.x, startPy:t.y };
        this._glideStop(t.id);   // (picked up while someone's ticks still glided it: it follows the hand)
        const _oaFrom = { x:t.x, y:t.y };   // origin for the opportunity-attack check
        // What follows the token — the measuring line and its feet, an
        // emanation, the other screens' ghost — once a frame, not once a
        // pointer event: a fast mouse sends 8-16 a frame, and each measured
        // the way walked (most of a frame's time in a drag, measured). The
        // last is done as the button or finger lifts (flush), before the drop.
        let _fRaf = 0;
        const _fPaint = () => { _fRaf = 0; this._auraFollow(t, curPx, curPy); this._measureMove(t, drag.startPx, drag.startPy, curPx, curPy); this._broadcastTokenTick(t.id, curPx, curPy); };
        const frameSoon = () => { if (!_fRaf) _fRaf = requestAnimationFrame(_fPaint); };
        const flush = () => { if (_fRaf){ cancelAnimationFrame(_fRaf); _fPaint(); } };
        // Dragging one of a group moves the rest with it, as they stand.
        const grp = !isPlayer && this._group && this._group.size > 1 && this._group.has(t.id)
          ? [...this._group].filter(id => id !== t.id).map(id => { const m = (this._tokens || []).find(x => x && x.id === id); return m && m.x != null ? { t: m, el: stage.querySelector('.map-token[data-tid="' + CSS.escape(String(id)) + '"]'), sx: m.x, sy: m.y } : null; }).filter(Boolean)
          : null;

        const onMove=ev=>{
          // Token positions are stored in stage-pixel coords, but the cursor
          // delta comes back in screen pixels. TWO CSS scales sit in between:
          // the workspace canvas and this device's map zoom. _screenScale()
          // is their product. Divide the delta by it, then un-rotate into
          // stage space (_stageDelta) so drags track the cursor on rotated maps.
          const z = this._screenScale();
          const _sd = this._stageDelta((ev.clientX-startX)/z, (ev.clientY-startY)/z);
          const dx=_sd.x, dy=_sd.y;
          if(!moved&&Math.abs(dx)<4&&Math.abs(dy)<4) return;
          moved=true;drag.moved=true;
          el.style.cursor='grabbing';
          curPx = drag.startPx + dx;
          curPy = drag.startPy + dy;
          el.style.left=curPx+'px';
          el.style.top=curPy+'px';
          if (grp) grp.forEach(m => { if (m.el){ m.el.style.left = (m.sx + curPx - this._drag.startPx) + 'px'; m.el.style.top = (m.sy + curPy - this._drag.startPy) + 'px'; } });
          this._pathFollow(t, drag.startPx, drag.startPy, curPx, curPy);
          frameSoon();
        };

        const onUp=ev=>{
          document.removeEventListener('mousemove',onMove);
          document.removeEventListener('mouseup',onUp);
          flush();
          this._liveTok = null;
          if (moved) this._broadcastTokenEnd();
          if (moved && this._tool !== 'ruler') this._measureLinger();
          if(moved){
            let nx = curPx, ny = curPy;
            const wantSnap = ev && ev.shiftKey ? !this._snapToGrid : this._snapToGrid;
            if (wantSnap){ const sp = this._snapPt(nx, ny, size); nx = sp.x; ny = sp.y; }
            const stageW = this._cols * cs, stageH = this._rows * cs;
            // `cs` (from _csScreen) already incorporates _bgMapScale, so the
            // half-extent is just size*cs/2. Multiplying by _bgMapScale again
            // double-scaled the clamp — at 2x zoom, tokens released near the
            // right/bottom edge jumped inward by an extra full natural-cell.
            const half = size * this._tokenUnitScreen() / 2;
            const land = this._landing(t, Math.max(half, Math.min(stageW - half, nx)), Math.max(half, Math.min(stageH - half, ny)), _oaFrom, !!(ev && ev.altKey) && !document.body.classList.contains('player-mode'));
            if (this._fearBlocks(t, land, _oaFrom)){ land.x = _oaFrom.x; land.y = _oaFrom.y; land.moved = false; }
            { const ws = this._wallStop(t, land, _oaFrom, this._drag && this._drag.path, ev); if (ws){ land.x = ws.x; land.y = ws.y; land.moved = false; } }
            t.x = land.x; t.y = land.y;
            // The group: each where it stood, moved as far as this one went (on the map).
            if (grp){ const ddx = t.x - _oaFrom.x, ddy = t.y - _oaFrom.y; grp.forEach(m => { const mh = (m.t.size || 1) * this._tokenUnitScreen() / 2; m.t.x = Math.max(mh, Math.min(stageW - mh, m.sx + ddx)); m.t.y = Math.max(mh, Math.min(stageH - mh, m.sy + ddy)); }); }
            if (land.moved) this._landingNote();
            this._noteTurnMove(t, _oaFrom, this._drag && this._drag.path);
            this._saveMap();
            this._renderTokens();
            // Opportunity attacks. The prompt lives in the Turn View — it owns
            // the initiative order and the reaction bookkeeping — so hand it
            // the move and let it decide. It no-ops when that panel is closed,
            // which is the honest outcome: there is nowhere to show a prompt.
            const _tv = (typeof panelDefs !== 'undefined') && panelDefs.turnview;
            if (_tv && typeof _tv._checkProvoke === 'function'){
              try { _tv._checkProvoke(t, { x: _oaFrom.x, y: _oaFrom.y }); } catch(err){}
            }
          }
          // Left-click no longer opens the options panel — right-click does.
          // The DM's first click on a token on this computer says so, once:
          // the footer's hint is gone in a fight (the move readout takes its
          // place), and a click that only selects looks like nothing works.
          if (!moved && !isPlayer) this._tipOnce('token-menu', (matchMedia('(pointer: coarse)').matches ? 'Hold' : 'Right-click') + ' a token for its hit points, conditions and more.');
          // A player's (or the TV's) click on someone else's token that it
          // may drag (Anyone can move any token): its card, as before the
          // rule — a click that doesn't move it showed nothing.
          if (!moved && isPlayer && !sktPlayerMayMoveToken(t)) this._tokCard(t);
          // Clear the drag flag AFTER the synthesized click event has had its
          // turn to fire, so canvas-click bail logic still works for the
          // immediate drag-release click. Without this defer, every future
          // canvas click silently bails on `if (this._drag?.moved) return`
          // — that's what broke the align tool after any token drag.
          setTimeout(() => { if (this._drag === drag) this._drag = null; }, 0);
        };

        document.addEventListener('mousemove',onMove);
        document.addEventListener('mouseup',onUp);
      });

      // ── Touch support for mobile ─────────────────────────────────────────
      // Tap-and-drag = move the token. Long-press (500ms without movement) =
      // open the options panel (mobile substitute for right-click).
      el.addEventListener('touchstart', e => {
        if (e.touches.length !== 1) return; // pinch / multi-touch handled at map level
        e.stopPropagation(); e.preventDefault();
        const touch = e.touches[0];

        if (this._tool === 'ruler'){ this._rulerDrag(t.x, t.y, true, t); return; }
        if (this._tool === 'area'){ const p = this._stagePoint(touch.clientX, touch.clientY, stage); this._areaPointerDown(p.x, p.y, touch.clientX, touch.clientY, true, t); return; }
        if (isPlayer && !sktMayDragToken(t)){ this._tapCard(t, touch.clientX, touch.clientY, 'touchend'); return; }
        // Picking a group (the token panel's Move with others…): a tap puts it in or out.
        if (!isPlayer && this._groupPick && !this._tool){ this._groupToggle(t.id); return; }
        // A press on one outside the group lets the group go, as a click does.
        // (Not redrawn: this token's element is the one being dragged.)
        if (this._group && this._group.size && !this._group.has(t.id)){ this._group.clear(); stage.querySelectorAll('.map-token.grouped').forEach(x => x.classList.remove('grouped')); }

        if(this._tool==='erase'){
          // (a phone rubs out only its own: moving anyone is the table's
          // rule, removing a monster from a player's screen alone isn't)
          if (isPlayer && !sktPlayerMayMoveToken(t)) return;
          const i=this._tokens.findIndex(x=>x.id===t.id);
          if(i>=0){
            const wasPC = !!this._tokens[i].isPC;
            this._tokens.splice(i,1);
            this._selected=null;
            this._closePanel();
            this._saveMap();
            if (wasPC) this._render(); else this._renderTokens();
          }
          return;
        }

        stage.querySelectorAll('.map-token').forEach(tok=>tok.classList.remove('selected'));
        el.classList.add('selected');
        this._selected=t.id;

        const startX=touch.clientX, startY=touch.clientY;
        let curPx=t.x, curPy=t.y;
        let moved=false;
        let longPressFired=false;
        // Drag anchor lives on this._drag so _scaleTokensTo can rescale it
        // when the user pinch-zooms mid-drag. See mouse handler above for
        // full rationale.
        const drag = this._drag = { moved:false, startPx:t.x, startPy:t.y };
        this._glideStop(t.id);   // (picked up while someone's ticks still glided it: it follows the hand)
        const _oaFrom = { x:t.x, y:t.y };   // origin for the opportunity-attack check
        // A finger drags a group too: the rest come, as they stand. (Only the
        // mouse's path did — a copied group said "drag one to move them all"
        // and on a tablet one went.)
        const grp = !isPlayer && this._group && this._group.size > 1 && this._group.has(t.id)
          ? [...this._group].filter(id => id !== t.id).map(id => { const m = (this._tokens || []).find(x => x && x.id === id); return m && m.x != null ? { t: m, el: stage.querySelector('.map-token[data-tid="' + CSS.escape(String(id)) + '"]'), sx: m.x, sy: m.y } : null; }).filter(Boolean)
          : null;
        // What follows the token — the measuring line and its feet, an
        // emanation, the other screens' ghost — once a frame, not once a
        // pointer event: a fast mouse sends 8-16 a frame, and each measured
        // the way walked (most of a frame's time in a drag, measured). The
        // last is done as the button or finger lifts (flush), before the drop.
        let _fRaf = 0;
        const _fPaint = () => { _fRaf = 0; this._auraFollow(t, curPx, curPy); this._measureMove(t, drag.startPx, drag.startPy, curPx, curPy); this._broadcastTokenTick(t.id, curPx, curPy); };
        const frameSoon = () => { if (!_fRaf) _fRaf = requestAnimationFrame(_fPaint); };
        const flush = () => { if (_fRaf){ cancelAnimationFrame(_fRaf); _fPaint(); } };
        const longPressTimer = setTimeout(() => {
          if (moved) return;
          longPressFired = true;
          // The token panel (hit points, hide, delete) is the DM's, as a
          // right-click is: a finger held on any token on a phone opened it
          // — Delete and Hide from players included. A phone: its card.
          if (isPlayer) this._tokCard(t); else this._showPanel(t);
        }, 500);

        const onMove = ev => {
          if (ev.touches.length !== 1) return;
          const tt = ev.touches[0];
          // Same zoom + rotation correction as the mouse drag handler above.
          // This is the touch path — the one the per-device zoom feature
          // exists for, so getting _screenScale() here is not optional.
          const z = this._screenScale();
          const _sd = this._stageDelta((tt.clientX-startX)/z, (tt.clientY-startY)/z);
          const dx = _sd.x, dy = _sd.y;
          if (!moved && Math.abs(dx)<6 && Math.abs(dy)<6) return;
          moved = true; drag.moved = true;
          clearTimeout(longPressTimer);
          if (longPressFired) return; // already opened panel; ignore drag
          ev.preventDefault();
          curPx = drag.startPx + dx;
          curPy = drag.startPy + dy;
          el.style.left = curPx+'px';
          el.style.top  = curPy+'px';
          if (grp) grp.forEach(m => { if (m.el){ m.el.style.left = (m.sx + curPx - drag.startPx) + 'px'; m.el.style.top = (m.sy + curPy - drag.startPy) + 'px'; } });
          this._pathFollow(t, drag.startPx, drag.startPy, curPx, curPy);
          frameSoon();
        };
        const onEnd = ev => {
          clearTimeout(longPressTimer);
          flush();
          this._liveTok = null;
          document.removeEventListener('touchmove', onMove);
          document.removeEventListener('touchend', onEnd);
          document.removeEventListener('touchcancel', onEnd);
          // touchcancel lands here too, which is the case that matters: a
          // gesture interrupted by a call or a notification must still tell
          // everyone the drag is over, or the last tick sits there forever.
          if (moved) this._broadcastTokenEnd();
          if (moved && this._tool !== 'ruler') this._measureLinger();
          // Same defer-clear as the mouse path — prevents the drag's "moved"
          // state from poisoning the next tap on the canvas.
          setTimeout(() => { if (this._drag === drag) this._drag = null; }, 0);
          if (longPressFired) return;
          // A tap on someone else's token (one it may drag): its card.
          if (!moved && isPlayer && !sktPlayerMayMoveToken(t)) this._tokCard(t);
          if (moved){
            let nx = curPx, ny = curPy;
            if (this._snapToGrid){ const sp = this._snapPt(nx, ny, size); nx = sp.x; ny = sp.y; }
            const stageW = this._cols * cs, stageH = this._rows * cs;
            // Same double-scale fix as the mouse handler above. `cs` already
            // includes _bgMapScale via _csScreen() — don't apply it twice.
            const half = size * this._tokenUnitScreen() / 2;
            const land = this._landing(t, Math.max(half, Math.min(stageW - half, nx)), Math.max(half, Math.min(stageH - half, ny)), _oaFrom, false);
            if (this._fearBlocks(t, land, _oaFrom)){ land.x = _oaFrom.x; land.y = _oaFrom.y; land.moved = false; }
            { const ws = this._wallStop(t, land, _oaFrom, this._drag && this._drag.path); if (ws){ land.x = ws.x; land.y = ws.y; land.moved = false; } }
            t.x = land.x; t.y = land.y;
            if (grp){ const ddx = t.x - _oaFrom.x, ddy = t.y - _oaFrom.y; grp.forEach(m => { const mh = (m.t.size || 1) * this._tokenUnitScreen() / 2; m.t.x = Math.max(mh, Math.min(stageW - mh, m.sx + ddx)); m.t.y = Math.max(mh, Math.min(stageH - mh, m.sy + ddy)); }); }
            if (land.moved) this._landingNote();
            this._noteTurnMove(t, _oaFrom, this._drag && this._drag.path);
            this._saveMap();
            this._renderTokens();
            // Opportunity attacks. The prompt lives in the Turn View — it owns
            // the initiative order and the reaction bookkeeping — so hand it
            // the move and let it decide. It no-ops when that panel is closed,
            // which is the honest outcome: there is nowhere to show a prompt.
            const _tv = (typeof panelDefs !== 'undefined') && panelDefs.turnview;
            if (_tv && typeof _tv._checkProvoke === 'function'){
              try { _tv._checkProvoke(t, { x: _oaFrom.x, y: _oaFrom.y }); } catch(err){}
            }
          }
        };
        document.addEventListener('touchmove', onMove, { passive: false });
        document.addEventListener('touchend', onEnd);
        document.addEventListener('touchcancel', onEnd);
      }, { passive: false });

      frag.appendChild(el);
    });
    stage.appendChild(frag);
    this._fitTokenNames();
    // Emanations are drawn round their tokens, so they are redrawn with them.
    if (this._areas().some(a => a.shape === 'aura')) this._renderAreas(); else this._markTokensInAreas();
    // A light carried moved, or eyes did: the shade follows.
    this._sightSoon();
  },
  // Mid-drag, before the token's position is saved: its emanation keeps up.
  _auraFollow(t, x, y){
    if (!this._areas().some(a => a.shape === 'aura' && a.tok === t.id)) return;
    this._liveTok = { id: t.id, x, y };
    this._renderAreas();
  },

  _showPanel(t){
    const b=this._body;if(!b)return;
    const tp=b.querySelector('#token-panel');if(!tp)return;
    tp.style.display='block';
    b.querySelector('#tp-name').textContent=t.label; b.querySelector('#tp-name').title=t.label||'';
    const rewire=(sel,ev,fn)=>{
      const el=b.querySelector(sel);if(!el)return;
      const fresh=el.cloneNode(true);
      el.parentNode.replaceChild(fresh,el);
      fresh.addEventListener(ev,fn);
    };
    b.querySelector('#tp-label').value=t.label;
    b.querySelector('#tp-color').value=t.color;
    b.querySelector('#tp-size').value=t.size||1;
    const sizeValEl = b.querySelector('#tp-size-val');
    // Tokens can now go sub-cell (¼ cell minimum) for familiars/imps/swarms
    // and up to 6 cells for gargantuans. Label formats as decimal cells.
    const fmtSize = (n) => {
      const r = Math.round(n * 100) / 100;
      return r.toFixed(2).replace(/\.?0+$/, '') + (Math.abs(r - 1) < .01 ? ' cell' : ' cells');
    };
    const setSizeLabel = (n) => { if (sizeValEl) sizeValEl.textContent = fmtSize(n); };
    setSizeLabel(t.size || 1);
    const clampSize = n => Math.max(0.25, Math.min(6, Math.round(n * 4) / 4));
    const stepSize = (delta) => {
      const cur = parseFloat(b.querySelector('#tp-size').value) || 1;
      const next = clampSize(cur + delta);
      if (Math.abs(next - cur) < 0.01) return;
      t.size = next;
      b.querySelector('#tp-size').value = next;
      setSizeLabel(next);
      this._saveMap();
      this._renderTokens();
    };
    rewire('#tp-size-down','click', () => stepSize(-0.25));
    rewire('#tp-size-up',  'click', () => stepSize(+0.25));
    // Sync rotation controls — slider + label show the current angle, with
    // ↺ / ↻ buttons stepping by 45° for quick cardinal/diagonal directions.
    const rot0 = t.rotation || 0;
    b.querySelector('#tp-rot').value = rot0;
    b.querySelector('#tp-rot-val').textContent = rot0 + '°';
    const applyRot = (deg) => {
      const norm = ((deg % 360) + 360) % 360;
      t.rotation = norm;
      b.querySelector('#tp-rot').value = norm;
      b.querySelector('#tp-rot-val').textContent = norm + '°';
      this._saveMap();
      this._renderTokens();
    };
    rewire('#tp-label','change',e=>{t.label=e.target.value;b.querySelector('#tp-name').textContent=t.label;b.querySelector('#tp-name').title=t.label;this._saveMap();this._renderTokens();});
    rewire('#tp-color','change',e=>{t.color=e.target.value;this._saveMap();this._renderTokens();});
    // (a character's picture is their sheet's)
    const picRow = b.querySelector('#tp-pic-row'); if (picRow) picRow.style.display = t.isPC ? 'none' : 'flex';
    rewire('#tp-pic','click', () => {
      const inp = document.createElement('input'); inp.type = 'file'; inp.accept = 'image/*';
      inp.onchange = () => { const f = inp.files && inp.files[0]; if (f) this._setTokenPicture(t, f, true); };
      inp.click();
    });
    rewire('#tp-pic-x','click', () => this._setTokenPicture(t, null));
    { const px = b.querySelector('#tp-pic-x'); if (px) px.style.display = t.picOwn ? '' : 'none'; }
    // Slider live-updates the readout on input; commits + re-renders on release.
    rewire('#tp-size','input', e => { setSizeLabel(clampSize(parseFloat(e.target.value)||1)); });
    rewire('#tp-size','change',e=>{t.size=clampSize(parseFloat(e.target.value)||1);setSizeLabel(t.size);this._saveMap();this._renderTokens();});
    rewire('#tp-rot','input',e=>applyRot(parseInt(e.target.value)||0));
    rewire('#tp-rot-left','click',()=>applyRot((t.rotation || 0) - 45));
    rewire('#tp-rot-right','click',()=>applyRot((t.rotation || 0) + 45));
    // Hidden from the players' screens. Their map is simply not told the
    // token is there, so this is a reveal switch as much as a hide one.
    // Re-queried each time: rewire() swaps the button for a fresh clone, so
    // a reference taken now points at a node that is no longer on screen.
    const paintHide = () => {
      const el = b.querySelector('#tp-hide'), g = this._withGroup(t), n = g.length;
      // (a group: all hidden → Reveal them; otherwise Hide the lot)
      const shown = n > 1 ? !g.every(x => x.hidden) : !t.hidden;
      if (el) el.textContent = '\u{1F441} ' + (shown ? 'Hide ' + (n > 1 ? 'these ' + n + ' ' : '') + 'from players' : 'Reveal ' + (n > 1 ? 'these ' + n + ' ' : '') + 'to players');
      const db = b.querySelector('#tp-del'); if (db) db.textContent = n > 1 ? 'Del ' + n : 'Del';
    };
    paintHide();
    // Another floor of the building (the DM's, with floors).
    const otherFloors = () => document.body.classList.contains('player-mode') || !this._floors ? [] : this._floorList().filter(f => f.id !== this._floors.active);
    { const fb = b.querySelector('#tp-floor'); if (fb) fb.style.display = otherFloors().length ? '' : 'none'; }
    // Move with others: pick the tokens that go with this one (Shift+click on a
    // mouse; this is the way on a tablet). One of a group: let them go.
    { const gb = b.querySelector('#tp-group'), n = this._withGroup(t).length;
      if (gb){ gb.textContent = n > 1 ? '⛓ Let the ' + n + ' go apart' : '⛓ Move with others…'; gb.title = n > 1 ? 'They move one at a time again' : 'Pick the tokens that move with this one — drag one and they all go (or Shift+click them)'; } }
    rewire('#tp-group','click', () => {
      if (this._withGroup(t).length > 1){ this._groupClear(); this._showPanel(t); }
      else this._groupPickStart(t);
    });
    rewire('#tp-floor','click', ev => {
      const r = ev.currentTarget.getBoundingClientRect();
      if (typeof showContextMenu === 'function') showContextMenu(r.left, r.bottom + 4, otherFloors().map(f => ({ label: f.name, onClick: () => this._tokenToFloor(t, f.id) })));
    });
    rewire('#tp-hide','click',()=>{
      const g = this._withGroup(t), hide = g.length > 1 ? !g.every(x => x.hidden) : !t.hidden;
      g.forEach(x => { if (hide) x.hidden = true; else delete x.hidden; });
      this._saveMap(); this._renderTokens(); paintHide();
      const who = g.length > 1 ? g.length + ' tokens are' : t.label + ' is';
      if (typeof showToast === 'function') showToast(hide ? who + ' hidden from the players' : who + ' on the players\u2019 map');
    });

    // The fight, from the token. Everything goes through the tracker's own
    // _applyHpDelta, so resistances, temp HP, concentration checks and the
    // round log all behave exactly as they do on the card.
    const C = (typeof panelDefs !== 'undefined') && panelDefs.combat;
    const hpBox = b.querySelector('#tp-hp');
    const idxOf = () => {
      const c = this._combatantFor(t);
      return c ? state.combatants.findIndex(x => x.id === c.id) : -1;
    };
    const paintHp = () => {
      if (!hpBox) return;
      const i = idxOf();
      if (i < 0 || !C){ hpBox.style.display = 'none'; return; }
      const c = state.combatants[i];
      hpBox.style.display = 'block';
      const line = b.querySelector('#tp-hp-line');
      // (its name is the panel's heading, just above)
      if (line) line.textContent = (c.hp || 0) + '/' + (c.hpMax || 0) + ' HP'
        + ((c.conditions || []).length ? ' \u00b7 ' + c.conditions.join(', ') : '');
    };
    paintHp();
    const joinBtn = b.querySelector('#tp-join');
    if (joinBtn){
      const jl = this._joinable(t);
      joinBtn.style.display = jl.length ? 'block' : 'none';
      joinBtn.textContent = jl.length > 1 ? '⚔ Add these ' + jl.length + ' to the fight' : '⚔ Add to the fight';
    }
    rewire('#tp-join','click',()=>{ this._joinFight(this._joinable(t)); });
    const hit = sign => {
      const i = idxOf(); if (i < 0 || !C) return;
      const amt = Math.max(0, parseInt((b.querySelector('#tp-amt') || {}).value, 10) || 0);
      if (!amt) return;
      const c = state.combatants[i];
      const label = c.name + (sign < 0 ? ' took ' + amt + ' damage' : ' healed ' + amt);
      const go = () => { C._applyHpDelta(i, sign * amt); };
      if (typeof sktUndoable === 'function') sktUndoable(label, go); else go();
      paintHp(); this._renderTokens();
    };
    rewire('#tp-dmg','click',()=>hit(-1));
    rewire('#tp-heal','click',()=>hit(+1));
    rewire('#tp-cond','click',e=>{
      const i = idxOf(); if (i < 0 || !C || typeof showContextMenu !== 'function') return;
      const c = state.combatants[i];
      const have = new Set(c.conditions || []);
      // Exhaustion is a level, not a tag: its own item, as on the tracker's
      // card. Listed with the others it put a bare "Exhaustion" on the
      // creature that changed nothing.
      const exhLvl = (C._exhLevel ? C._exhLevel(c) : 0);
      const items = [{ label: '😩 Exhaustion…' + (exhLvl ? ' (level ' + exhLvl + ')' : ''), onClick: () => { const k = idxOf(); if (k >= 0 && C._promptExhaustion) C._promptExhaustion(k); } }, { label: '─────', disabled: true }]
        .concat((typeof SEARCH_DATA !== 'undefined' ? SEARCH_DATA : [])
        .filter(d => d.cat === 'condition' && d.name !== 'Exhaustion')
        .map(d => ({ label: d.name, checked: have.has(d.name), onClick: () => {
          const k = idxOf(); if (k < 0) return;
          const nm = state.combatants[k].name;
          const act = () => C._toggleCondAtIdx(k, d.name);
          if (typeof sktUndoable === 'function') sktUndoable(nm + ' \u2014 ' + d.name + (have.has(d.name) ? ' removed' : ' added'), act, { quiet: true });
          else act();
          paintHp(); this._renderTokens();
        }})));
      if (items.length < 3) items.push({ label: 'The rules are still loading\u2026', disabled: true });
      const r = e.currentTarget.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 4, items);
    });

    { const ls = b.querySelector('#tp-light'), cur = SKT_LIGHTS.find(l => t.lt && l[2] === +t.lt.b && l[3] === +t.lt.d);
      if (ls) ls.value = t.lt ? (cur ? cur[0] : 'torch') : 'none';
      const dv = b.querySelector('#tp-dv'), auto = sktTokenSenses(Object.assign({}, t, { dv: null }));
      if (dv){ dv.value = t.dv != null ? t.dv : ''; dv.placeholder = auto.darkvision ? auto.darkvision + ' (its sheet)' : 'none (its sheet)'; } }
    rewire('#tp-light', 'change', e => { this._setTokenLight(t, e.target.value); });
    rewire('#tp-dv', 'change', e => { const v = e.target.value.trim(); if (v === '') delete t.dv; else t.dv = Math.max(0, parseInt(v, 10) || 0); this._saveMap(); this._renderTokens(); });
    const elevShow = () => { const v = b.querySelector('#tp-elev-val'); if (v) v.textContent = this._elevText(t) || '0 ft (on the ground)'; };
    elevShow();
    rewire('#tp-elev-down','click',()=>{ this._setElev(t, (+t.elev || 0) - 5); elevShow(); });
    rewire('#tp-elev-up','click',()=>{ this._setElev(t, (+t.elev || 0) + 5); elevShow(); });
    rewire('#tp-kill','click',()=>{t.dead=!t.dead;this._saveMap();this._renderTokens();});
    { const cb = b.querySelector('#tp-copy'), n = this._copySet(t).length;
      if (cb){ cb.style.display = n ? '' : 'none'; cb.textContent = n > 1 ? '⎘ Copy ' + n : '⎘ Copy'; } }
    rewire('#tp-copy','click',()=>{
      const set = this._copySet(t);
      const made = this._copyAsOne(() => set.map(k => this._copyToken(k)).filter(Boolean)) || []; if (!made.length) return;
      // A group's copies are the group now: drag one and they all go.
      if (set.length > 1){ this._group = new Set(made.map(k => k.id)); this._renderTokens(); }
      this._showPanel(t);
      const k = made[0];
      this._copyUndoToast((made.length > 1 ? made.length + ' more beside them' + (made.some(x => x.cid) ? ', in the fight' : '') + ' — drag one to move them all'
        : k.label + ' is beside ' + t.label + (k.cid ? ', in the fight' : '')) + (made.some(x => x.hidden) ? ' (hidden from the players)' : ''));
    });
    rewire('#tp-del','click',()=>{ this._delTokens(this._withGroup(t)); });
    rewire('#tp-close','click',()=>{this._selected=null;this._closePanel();this._renderTokens();});
  },

  _closePanel(){const tp=this._body?.querySelector('#token-panel');if(tp)tp.style.display='none';},

  // Placing a group of new creatures where the DM clicks: the encounter
  // builder's "Push and place on map". The tracker's tokens appear in the
  // middle of the view as always; the next click on the map moves them to a
  // cluster around it, clear of anyone already standing there. Esc keeps
  // them where they are.
  _placeCombatants(cids){
    const b = this._body; if (!b || !Array.isArray(cids) || !cids.length) return false;
    this._endMode();   // (first: the last placing's end clears _placing)
    this._placing = cids.slice();
    b.querySelector('.map-place-hint')?.remove();
    const hint = document.createElement('div');
    hint.className = 'map-place-hint';
    hint.innerHTML = '<span>Click where they stand — ' + cids.length + ' creature' + (cids.length === 1 ? '' : 's') + '</span><button class="btn small" data-place-cancel>Keep them here</button>';
    (b.querySelector('.bm-main') || b).appendChild(hint);
    const done = () => { this._modeDone(done); this._placing = null; hint.remove(); b.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey, true); };
    this._modeStart(done, hint);
    const onKey = e => { if (e.key === 'Escape'){ e.stopPropagation(); done(); } };
    const onDown = e => {
      if (e.target.closest && e.target.closest('[data-place-cancel]')){ e.preventDefault(); done(); return; }
      const stage = b.querySelector('#map-stage');
      if (!stage || !stage.contains(e.target)) return;
      e.preventDefault(); e.stopPropagation();
      const pt = this._stagePoint(e.clientX, e.clientY, stage); if (!pt) return;
      const want = new Set(this._placing || []);
      const moving = (this._tokens || []).filter(t => t && t.cid != null && want.has(t.cid));
      const others = (this._tokens || []).filter(t => !moving.includes(t));
      moving.forEach(t => { const spot = sktFreeCell(others, this._cols, this._rows, this._csScreen(), pt.x, pt.y, t.size); t.x = spot.x; t.y = spot.y; others.push(t); });
      done();
      if (moving.length){ this._renderTokens(); this._saveMap(); }
    };
    b.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return true;
  },
  _syncParty(){
    let placed=0;
    // Layout positions are in stage pixels — use the on-screen cell size so
    // newly placed tokens land at the visible grid spacing.
    const cs=this._csScreen();
    const source=state.combatants.filter(c=>c.isPC).length?state.combatants.filter(c=>c.isPC):state.party;
    // Place where the DM is LOOKING and spiral out, exactly like the
    // one-at-a-time "add party member" button. That button was fixed to stop
    // dropping tokens in the top-left corner; this bulk path kept the old
    // top-row layout, so syncing the whole party still dumped everyone in the
    // corner of the map and left the DM dragging them back one by one.
    const centre = this._viewCenterStage()
      || { x: this._cols*cs/2, y: this._rows*cs/2 };
    source.forEach((c)=>{
      const name=c.name||c.label;
      const cid=c.id||null;
      if(!this._tokens.find(t=>t&&t.isPC&&((cid&&t.cid===cid)||t.label===name)) && !this._onOtherFloor(name, cid)){
        // _freeCellNear reads this._tokens, and we push as we go, so each
        // member takes the next free ring rather than stacking on the first.
        const {x, y} = this._freeCellNear(centre.x, centre.y);
        // Pull the icon from the matching party member so tokens carry the
        // same glyph the user picked in the Party Tracker.
        const partyMatch = state.party.find(p => p.name === name);
        const icon = (c.icon || (partyMatch && sktPcIcon(partyMatch)) || '⚔');
        const portrait = c.portrait || (partyMatch && partyMatch.portrait) || null;
        this._tokens.push({id:uid(),cid:cid||undefined,label:name,x,y,isPC:true,color:'#696969',size:1,dead:(c.hp||0)<=0,icon,portrait});
        placed++;
      }
    });
    this._renderTokens();this._saveMap();
    if (!placed) showToast('Party already placed');
  },
});

// ─── Free-cell search ────────────────────────────────────────────────────────
// Pure, so the auto-token reconciler below can place tokens with the panel
// CLOSED, where `this._tokens` does not exist. Callers mutate `tokens`
// between calls, which is the point: placing five creatures walks five
// different cells instead of stacking them all on the first free one.
// `size` (cells, default 1): a 2×2 ogre or 3×3 giant needs its whole
// footprint clear, and its centre on a grid corner when it is an even size,
// or it overlapped the creature beside it and straddled the grid lines.
function sktFreeCell(tokens, cols, rows, cs, px, py, size){
  const list = Array.isArray(tokens) ? tokens : [];
  const n = Math.max(1, Math.ceil(+size || 1));
  const maxCol = Math.max(0, (cols || 1) - n), maxRow = Math.max(0, (rows || 1) - n);
  const col0 = Math.max(0, Math.min(maxCol, Math.floor(px / cs - (n - 1) / 2)));
  const row0 = Math.max(0, Math.min(maxRow, Math.floor(py / cs - (n - 1) / 2)));
  const at = (c, r) => ({ x: (c + n / 2) * cs, y: (r + n / 2) * cs });
  const taken = (c, r) => {
    const { x, y } = at(c, r);
    return list.some(t => {
      if (t.x == null) return false;
      const reach = (n + Math.max(1, +t.size || 1)) / 2 * cs - 1;
      return Math.abs(t.x - x) < reach && Math.abs(t.y - y) < reach;
    });
  };
  if (!taken(col0, row0)) return at(col0, row0);
  // Rings outward from the centre cell. Bounded by the map, so this always
  // terminates; if every cell is occupied we fall back to the centre.
  const maxRing = Math.max(cols || 1, rows || 1);
  for (let ring = 1; ring <= maxRing; ring++){
    for (let dc = -ring; dc <= ring; dc++){
      for (let dr = -ring; dr <= ring; dr++){
        if (Math.max(Math.abs(dc), Math.abs(dr)) !== ring) continue;   // ring edge only
        const c = col0 + dc, r = row0 + dr;
        if (c < 0 || r < 0 || c > maxCol || r > maxRow) continue;
        if (!taken(c, r)) return at(c, r);
      }
    }
  }
  return at(col0, row0);
}

// ─── Auto-tokens: the tracker is the roster, the map is the picture ──────────
// Adding a creature to the Combat Tracker drops a token for it on the map.
// Before this the two lists were maintained by hand and drifted immediately —
// a live campaign was found with five PC tokens and three monsters that
// existed only in the tracker, which leaves the Turn View with no square to
// centre on, no reach ring and no opportunity attacks on a monster's turn.
//
// RECONCILIATION, not an add-hook. Six places across four files push a
// combatant, and hooking each one guarantees the seventh gets missed. This
// derives the tokens the map SHOULD have from the roster, and runs off save().
//
// Only tokens it created carry `auto: true`, and only those are removed again:
// a token the DM placed by hand is theirs and outlives the fight.

// A creature's space in cells (5 ft each): Large 2×2, Huge 3×3,
// Gargantuan 4×4, Tiny half a cell. Every monster token was 1×1, so a hill
// giant stood in one square and reach and flanking read off a token a third
// of its size. "Medium or Small" takes the first.
function sktTokenCellsForSize(size){
  const s = String(size || '').trim().toLowerCase().split(/[\s,/]+/)[0];
  return { tiny: 0.5, small: 1, medium: 1, large: 2, huge: 3, gargantuan: 4 }[s] || 1;
}
function _sktCombatantSize(c){
  if (!c || c.isPC) return '';
  if (c.size) return c.size;
  try {
    const e = typeof panelDefs !== 'undefined' && panelDefs.combat && panelDefs.combat.statBlockFor ? panelDefs.combat.statBlockFor(c) : null;
    const raw = e && (e._raw || e);
    return (raw && raw.size) || '';
  } catch(e){ return ''; }
}
// A marker the DM put down by hand, joining the fight as creature `c`: it
// takes what a token the tracker places would have — the stat block's
// picture, its size (an ogre is Large), its side's colour — where the DM
// hasn't chosen one: a picture of their own, a size they changed, a colour
// other than the plain grey + NPC gives. An ogre marker stayed one square,
// grey and faceless in the fight. Not a character's (theirs is the sheet's).
function sktDressToken(t, c){
  if (!t || !c || c.isPC || t.isPC) return;
  const f = _sktTokenForNewCombatant(c, 0, 0);
  if (!t.picOwn && !t.portrait && f.portrait) t.portrait = f.portrait;
  if (!t.icon && f.icon) t.icon = f.icon;
  if ((t.size == null || +t.size === 1) && f.size) t.size = f.size;
  if (!t.color || t.color === '#696969') t.color = f.color;
}
function _sktTokenForNewCombatant(c, x, y){
  const isPC = !!c.isPC;
  const glyph = (typeof CLASS_ICONS !== 'undefined'
    ? (CLASS_ICONS[c.cls] || (isPC ? CLASS_ICONS.fighter : CLASS_ICONS.enemy)) : null)
    || (isPC ? '⚔' : '🐲');
  // A combatant carries a portrait when it came from the bestiary. For PCs
  // fall back to the party slot, so an auto-placed PC token looks the same as
  // a hand-placed one.
  const mate = isPC && typeof state !== 'undefined'
    ? (state.party || []).find(p => sktNormName(p.name) === sktNormName(c.name)) : null;
  const tok = {
    id: (typeof uid === 'function' ? uid() : String(Math.random()).slice(2)),
    // The link back to the combatant. Everything else here can be edited by
    // the DM; this is what survives a rename on either side.
    cid: c.id,
    label: c.name,
    x, y,
    isPC,
    // An ally (a summoned spirit, a griffon, Harshnag) isn't drawn as an enemy.
    color: isPC ? '#696969' : (typeof sktSideOf === 'function' && sktSideOf(c) === 'party') ? '#4a7a55' : '#993333',
    size: sktTokenCellsForSize(_sktCombatantSize(c)),
    dead: (c.hp || 0) <= 0,
    icon: c.icon || (mate && mate.icon) || glyph,
    portrait: c.portrait || (mate && mate.portrait) || null,
    auto: true,
  };
  if (c.baseName) tok.baseName = c.baseName;
  return tok;
}

// The reconciliation, over a plain view of the map. Mutates `tokens`.
//
// opts.hold  — combatant ids not to place a token for yet (see below)
// opts.spare — t => true keeps an orphaned auto token for now
function sktReconcileTokens(tokens, combatants, cols, rows, cs, centre, opts){
  const list = Array.isArray(combatants) ? combatants : [];
  opts = opts || {};
  let added = 0, removed = 0, renamed = 0;

  // Drop auto tokens whose combatant has left the fight, and any duplicate
  // that shares a `cid` with an earlier one.
  //
  // The duplicate case is a two-DM-device race: device A adds a monster and
  // pushes combat and battlemap as separate keys, so B can see the new
  // combatant before the token that came with it. A local save() on B in that
  // window places a second token for the same creature. Both then merge by
  // token id and the map keeps both. Cheaper to make it self-healing here
  // than to try to order two independent Firebase keys.
  const seenCid = new Set();
  for (let i = 0; i < tokens.length; i++){
    const t = tokens[i];
    if (!t || t.cid == null) continue;
    if (seenCid.has(t.cid)){ tokens.splice(i, 1); i--; removed++; continue; }
    seenCid.add(t.cid);
  }
  for (let i = tokens.length - 1; i >= 0; i--){
    const t = tokens[i];
    if (!t || !t.auto) continue;
    // A token that says whose it is (cid) is theirs only: by name, a copy
    // whose fighter was taken back ("Goblin 2", undone) passed for the first
    // goblin — renamed "Goblin" again, the copy's group name — and stayed.
    if (t.cid != null ? list.some(c => c && c.id === t.cid) : list.some(c => sktTokenForCombatant([t], c))) continue;
    // A character is still standing there when the fight ends. Removing PCs
    // with the monsters meant the next fight put every one of them back in
    // the middle of the map, wherever the party had walked to — the token
    // "jumped to the centre". It keeps its cid, so the next fight finds it.
    if (t.isPC) continue;
    if (opts.spare && opts.spare(t)) continue;
    tokens.splice(i, 1); removed++;
  }

  // A creature without a token of its own (by cid) takes one the DM put down
  // by hand under its name — the four goblins placed hidden for an ambush,
  // then added to the tracker. Each takes its own: the name match alone gave
  // every "Goblin n" the first goblin on the map, so Goblin 2 had no token
  // (no ring on its turn, no hit points on its panel, moves counted to the
  // wrong one) and neither marker knew which goblin it was. A token another
  // fighter has (its cid) is not to be had — two bandits both called
  // "Bandit" take one each; with none left, a new one is placed as before.
  // (Its label follows the tracker below, as a linked token's does.)
  const nm = s => sktNormName(s);
  const named = (k, c) => k.label === c.name || nm(k.label) === nm(c.name)
    || (c.baseName && nm(k.label) === nm(c.baseName)) || (k.baseName && nm(k.baseName) === nm(c.name));
  const othersOf = (k, c) => k.cid != null && k.cid !== c.id && list.some(o => o && o.id === k.cid);
  list.forEach(c => {
    let t = sktTokenForCombatant(tokens, c);
    if (t && c.id != null && t.cid !== c.id){
      if (othersOf(t, c)) t = tokens.find(k => k && k.x != null && !othersOf(k, c) && !k.dead && named(k, c)) || null;
      if (t){ t.cid = c.id; sktDressToken(t, c); renamed++; }
    }
    if (t){
      // A linked token follows its combatant's name — the tracker is the
      // roster. Renaming IN PLACE is the point: culling and re-placing would
      // move the creature, which is what the `cid` link exists to prevent.
      if (t.cid != null && t.cid === c.id){
        if (t.label !== c.name){
          t.label = c.name;
          if (c.baseName) t.baseName = c.baseName; else delete t.baseName;
          renamed++;
        }
        // Death follows the tracker too. Nothing propagated it before, so a
        // monster killed in the tracker went on standing upright on the map
        // until the DM remembered to hit the skull button on its token.
        const isDead = !!c.dead || (c.hp || 0) <= 0;
        if (!!t.dead !== isDead){ t.dead = isDead; renamed++; }
        // And its conditions, shown on the token (prone, stunned…) — on the
        // players' maps too, as they would see it at the table.
        const cn = (c.conditions || []).filter(Boolean);
        if ((t.conds || []).join('|') !== cn.join('|')){ if (cn.length) t.conds = cn.slice(); else delete t.conds; renamed++; }
      }
      return;
    }
    if (opts.hold && c.id != null && opts.hold.has(c.id)) return;
    const tok = _sktTokenForNewCombatant(c, 0, 0);
    // A summon or a companion appears beside whoever brought it.
    const ownerId = (c.summonedBy && c.summonedBy.id) || (c.extraOf && c.extraOf.pc) || null;
    const owner = ownerId != null ? list.find(o => o.id === ownerId) : null;
    const ot = owner ? sktTokenForCombatant(tokens, owner) : null;
    const near = ot && ot.x != null ? { x: ot.x, y: ot.y } : centre;
    const { x, y } = sktFreeCell(tokens, cols, rows, cs, near.x, near.y, tok.size);
    tok.x = x; tok.y = y;
    tokens.push(tok);
    added++;
  });

  // Wild Shape: a character's token takes the beast's space (a dire wolf is
  // Large, twice a Medium character across) — in a fight or out of one — and
  // gives it back when the form ends. Measured against the party's tokens on
  // this map (the middle of the other characters' sizes): on a book map with a
  // finer grid the characters stand at ¾ of a square, so the wolf is 1½. Its
  // own size waits on the token meanwhile, so one the DM set by hand comes
  // back too; resized by hand during the form, it stays as set.
  const ownSize = o => o.sizeOwn != null ? +o.sizeOwn : +o.size || 1;
  tokens.forEach(t => {
    if (!t || !t.isPC) return;
    const p = (typeof state !== 'undefined' && state.party || []).find(x => x && ((t.cid != null && x.id === t.cid) || sktNormName(x.name) === sktNormName(t.label)));
    const W = p && typeof sktWildStats === 'function' ? sktWildStats(p) : null;
    let want = null;
    if (W && W.size){
      const mates = tokens.filter(o => o && o !== t && o.isPC && o.x != null).map(ownSize).sort((x, y) => x - y);
      const ref = mates.length ? mates[(mates.length - 1) >> 1] : ownSize(t);
      want = ref * sktTokenCellsForSize(W.size);
    }
    if (want != null){
      if (t.wsSize !== want){ if (t.sizeOwn == null) t.sizeOwn = t.size || 1; t.size = want; t.wsSize = want; renamed++; }
    } else if (t.sizeOwn != null){ t.size = t.sizeOwn; delete t.sizeOwn; delete t.wsSize; renamed++; }
  });
  // A creature Polymorphed: the beast's space (against its own, whatever the
  // grid) and its picture, and its own back when the spell ends.
  tokens.forEach(t => {
    if (!t || t.isPC || t.cid == null) return;
    const c = list.find(o => o && o.id === t.cid); if (!c) return;
    const key = c.poly ? c.poly.spell + ':' + c._slug : null;
    if ((t.polyKey || null) === key) return;
    if (t.polyKey){
      if (t.size === t.polySize) t.size = t.polyWas.size;   // (resized by hand meanwhile: as set)
      if (!t.picOwn){ if (t.polyWas.portrait) t.portrait = t.polyWas.portrait; else delete t.portrait; }
      delete t.polyKey; delete t.polyWas; delete t.polySize;
    }
    if (key){
      const cells = o => sktTokenCellsForSize(_sktCombatantSize(o)) || 1;
      t.polyWas = { size: +t.size || 1, portrait: t.portrait || null }; t.polyKey = key;
      t.size = t.polySize = t.polyWas.size * cells(c) / cells(Object.assign({}, c, { size: undefined, _slug: undefined, _source: undefined }, c.poly.was));
      if (!t.picOwn && c.portrait) t.portrait = c.portrait;
    }
    renamed++;
  });
  // Enlarged or Reduced: a size up or down, against its own, and back when
  // the spell ends (or the fight does).
  tokens.forEach(t => {
    if (!t) return;
    const c = list.find(o => o && (t.cid != null ? o.id === t.cid : t.isPC && o.isPC && sktNormName(o.name) === sktNormName(t.label)));
    const k = c ? sktGrown(c) : 0; if ((t.grown || 0) === k) return;
    if (t.grown){
      // (its own size may be waiting, under a Wild Shape or a Polymorph)
      if (t.size === t.grownSize) t.size = t.grownWas;
      if (t.sizeOwn === t.grownSize) t.sizeOwn = t.grownWas;
      if (t.polyWas && t.polyWas.size === t.grownSize) t.polyWas.size = t.grownWas;
      delete t.grown; delete t.grownWas; delete t.grownSize;
    }
    if (k){
      const cells = [0.5, 1, 1, 2, 3, 4], to = sktSizeRank(c), from = Math.max(0, Math.min(5, to - k));
      t.grown = k; t.grownWas = +t.size || 1; t.size = t.grownSize = t.grownWas * cells[to] / cells[from];
    }
    renamed++;
  });

  return { added, removed, renamed };
}

// Roster signature. Cheap enough to run on every save(), and it means an
// ordinary HP tick — the highest-frequency save there is — reconciles
// nothing. Liveness is in the signature because a token's `dead` mark follows
// the tracker, and dying is the one HP change the map has to notice.
function _sktRosterSig(){
  if (typeof state === 'undefined' || !Array.isArray(state.combatants)) return '';
  return state.combatants
    .map(c => sktNormName(c.name) + ((c.dead || (c.hp || 0) <= 0) ? '†' : '') + ((c.conditions || []).length ? '[' + c.conditions.join(',') + ']' : ''))
    .join('|')
    // (a character's Wild Shape resizes their token)
    + (state.party || []).filter(p => p && p.wildshape && p.wildshape.name).map(p => '|ws:' + p.id + ':' + p.wildshape.name).join('')
    + state.combatants.filter(c => c.poly).map(c => '|poly:' + c.id + ':' + c._slug).join('');
}
let _sktLastRosterSig = null;

// Combatants that came from ANOTHER DM screen (a second device, a second tab)
// get their token from that screen. This one used to place its own the moment
// it saw the new combatant, which is usually before the token that came with
// it has synced — so it dropped a second token in the middle of the map, and
// the de-duplication then kept whichever came first in the list, often this
// one. The creature the DM had just placed jumped to the centre. Now a
// combatant from elsewhere waits a few seconds for its token, and an auto
// token for a combatant this screen has never had waits for its combatant,
// before either is placed or removed here.
const SKT_TOKEN_WAIT_MS = 4000;
const _sktRosterSeen = new Set();     // combatant ids this screen has had
const _sktArrived = new Map();        // combatant id → when it came from elsewhere
const _sktOrphanSince = new Map();    // token id → when it was first found orphaned
let _sktTokenTimer = null;
function _sktRetryTokensSoon(){
  clearTimeout(_sktTokenTimer);
  _sktTokenTimer = setTimeout(() => { _sktTokenTimer = null; sktEnsureCombatTokens(true); }, SKT_TOKEN_WAIT_MS + 250);
}
// Called by the sync layer after it loads a combat update from elsewhere.
function sktNoteRemoteCombat(){
  if (typeof state === 'undefined' || !Array.isArray(state.combatants)) return;
  const now = Date.now(); let any = false;
  state.combatants.forEach(c => {
    if (c && c.id != null && !_sktRosterSeen.has(c.id) && !_sktArrived.has(c.id)){ _sktArrived.set(c.id, now); any = true; }
  });
  if (any) _sktRetryTokensSoon();
}
// The hold and spare rules for one pass, and the bookkeeping after it.
function _sktTokenRules(){
  const now = Date.now();
  const hold = new Set();
  _sktArrived.forEach((at, id) => { if (now - at < SKT_TOKEN_WAIT_MS) hold.add(id); });
  let waiting = hold.size > 0;
  const spare = t => {
    if (t.cid == null || _sktRosterSeen.has(t.cid)) return false;   // ours, and it left
    if (!_sktOrphanSince.has(t.id)) _sktOrphanSince.set(t.id, now);
    if (now - _sktOrphanSince.get(t.id) < SKT_TOKEN_WAIT_MS){ waiting = true; return true; }
    return false;
  };
  const done = tokens => {
    state.combatants.forEach(c => { if (c && c.id != null){ _sktRosterSeen.add(c.id); if (!hold.has(c.id)) _sktArrived.delete(c.id); } });
    const live = new Set((tokens || []).map(t => t && t.id));
    _sktOrphanSince.forEach((at, id) => { if (!live.has(id)) _sktOrphanSince.delete(id); });
    if (waiting) _sktRetryTokensSoon();
  };
  return { hold, spare, done };
}

// What a player's phone may move: their own character, and a companion or
// summon of theirs (the sheet's Extras, a spell's creature). With opts.sync,
// also a creature they hold grappled — it comes along when they move
// (sktDragHeld), so its new place has to be written too. Everything else on
// the map is the DM's. A phone could drag any monster about, and open its
// token panel to hide it, rename it or take it off the map.
// Whether THIS screen may drag token t: the DM's any; a phone's or the TV's
// any it can see while the table's rule says so (Aaron's: "anybody can move
// anything" — the TV moved no one, and a phone only its own), else only its
// own (sktPlayerMayMoveToken). Only moving: whose eyes a phone sees with stay
// its own character's.
function sktMayDragToken(t, opts){
  if (!t) return false;
  // (what a phone may SEND is the phone's rule, wherever it's asked)
  if (!(opts && opts.sync) && !document.body.classList.contains('player-mode')) return true;
  if (typeof sktRuleOn === 'function' && sktRuleOn('anyoneMoves')) return true;
  return sktPlayerMayMoveToken(t, opts);
}
function sktPlayerMayMoveToken(t, opts){
  const me = typeof paPc === 'function' ? paPc() : null;
  if (!me || !t) return false;
  if ((t.cid != null && t.cid === me.id) || (t.isPC && t.label === me.name)) return true;
  const c = t.cid != null ? (state.combatants || []).find(x => x && x.id === t.cid) : null;
  if (!c) return false;
  if ((c.extraOf && c.extraOf.pc === me.id) || (c.summonedBy && c.summonedBy.id === me.id)) return true;
  return !!(opts && opts.sync && c.grappledBy && c.grappledBy.id === me.id);
}

// Entry point, called from save(). Works whether or not the panel is mounted:
// with it closed the STORED JSON is edited directly, because the panel's
// in-memory _tokens is an empty array until mount() and writing that back
// would erase the map.
function sktEnsureCombatTokens(force){
  try {
    // Players never create tokens. The battle map drops unknown token ids
    // arriving from a player for the same reason, and the Firebase rules
    // cannot tell the two apart — so the check has to be here.
    if (document.body.classList.contains('player-mode')) return;
    if (typeof state === 'undefined' || !Array.isArray(state.combatants)) return;

    const sig = _sktRosterSig();
    if (!force && sig === _sktLastRosterSig) return;
    _sktLastRosterSig = sig;
    // No early return on an empty roster. Ending combat clears every
    // combatant at once, and skipping the pass there meant removing seven of
    // eight creatures took seven tokens with them while removing the eighth
    // took none — the map kept a full set of dead monsters after every fight.
    // Hand-placed tokens are untouched either way.

    const def = (typeof panelDefs !== 'undefined') && panelDefs.battlemap;
    if (def && def._body){
      const centre = def._viewCenterStage()
        || { x: def._cols * def._csScreen() / 2, y: def._rows * def._csScreen() / 2 };
      const rules = _sktTokenRules();
      const r = sktReconcileTokens(def._tokens, state.combatants,
                                   def._cols, def._rows, def._csScreen(), centre, rules);
      rules.done(def._tokens);
      if (r.added || r.removed || r.renamed){ def._renderTokens(); def._saveMap(!r.added && !r.removed); }
      return r;
    }

    const raw = localStorage.getItem('skt-battlemap-v1');
    if (!raw) return;                     // no map yet — nothing to place onto
    const d = JSON.parse(raw);
    if (!d || !Array.isArray(d.tokens)) return;
    const cs   = (d.cellSize || 50) * (d.bgMapPath ? (d.bgMapScale || 1) : 1);
    const cols = d.cols || 24, rows = d.rows || 18;
    // No viewport to read with the panel closed, so aim at the middle of what
    // is already placed — beside the party, not in a far corner.
    const placed = d.tokens.filter(t => t.x != null);
    const centre = placed.length
      ? { x: placed.reduce((s, t) => s + t.x, 0) / placed.length,
          y: placed.reduce((s, t) => s + t.y, 0) / placed.length }
      : { x: cols * cs / 2, y: rows * cs / 2 };
    const rules = _sktTokenRules();
    const r = sktReconcileTokens(d.tokens, state.combatants, cols, rows, cs, centre, rules);
    rules.done(d.tokens);
    if (r.added || r.removed || r.renamed){
      // setItem is enough to sync: realtime.js patches Storage.prototype and
      // pushes any dirtied SKT_SYNC_KEYS key. Deliberately NOT broadcast on
      // the 'skt-battlemap' channel — a listener there treats any message
      // without a `kind` as a full state snapshot and hands it to
      // applyMapState(), so a partial payload would blank a player's map.
      localStorage.setItem('skt-battlemap-v1', JSON.stringify(d));
    }
    return r;
  } catch(e){
    // A token that failed to place must never take down the save() that
    // triggered it.
    console.warn('[SKT] auto-token', e);
  }
}

// Feet, or miles once feet stop being readable. 390 ft is a room; 2,059,200 ft
// is a map of the North and nobody can see that it means 390 miles.
function _bmDist(ft){
  if (!(ft > 0)) return '0 ft';
  if (ft >= 5280){
    const mi = ft / 5280;
    return (mi >= 10 ? Math.round(mi) : Math.round(mi * 10) / 10) + ' mi';
  }
  return (Math.round(ft * 10) / 10) + ' ft';
}

// Dark or light lettering for a token's colour (hex), whichever reads
// better; white when the colour isn't a hex.
function _bmInk(color){
  let h = String(color || '').trim().replace('#', '');
  if (h.length === 3) h = h.split('').map(c => c + c).join('');
  if (!/^[0-9a-f]{6}$/i.test(h)) return '#fff';
  const lin = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  const L = 0.2126 * lin(parseInt(h.slice(0, 2), 16)) + 0.7152 * lin(parseInt(h.slice(2, 4), 16)) + 0.0722 * lin(parseInt(h.slice(4, 6), 16));
  return (1.05 / (L + 0.05)) >= ((L + 0.05) / 0.0603) ? '#fff' : '#1a1a1a';
}

// Another DM screen saved or deleted a map (realtime.js, after merging).
function sktSavedMapsChanged(){
  const B = (typeof panelDefs !== 'undefined') && panelDefs.battlemap;
  if (B && typeof B._reloadSavedMaps === 'function') B._reloadSavedMaps();
}
