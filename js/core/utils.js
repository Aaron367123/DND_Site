// ============================================================
// UTILITIES
// ============================================================
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}
function uid(){return Math.random().toString(36).slice(2,9)}

// Report a localStorage write failure ONCE per minute per subsystem.
// Nearly every setItem in this app sits inside a bare try/catch, so a full
// quota (easy to hit — notes with pasted images, portraits, big fog maps)
// silently discarded the write and the user kept playing, believing their
// campaign was saved. Throttled because these fire from save loops.
var _sktStoreWarnAt = {};
function warnStorageFailure(what, err){
  var isQuota = err && (err.name === 'QuotaExceededError'
    || err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22);
  console.warn('[SKT] localStorage write failed for ' + what + ':', err);
  var now = Date.now();
  if (_sktStoreWarnAt[what] && now - _sktStoreWarnAt[what] < 60000) return;
  _sktStoreWarnAt[what] = now;
  if (typeof showToast === 'function'){
    showToast(isQuota
      ? 'Browser storage is full — "' + what + '" did NOT save. Free space (clear old notes/images) to avoid losing work.'
      : 'Couldn’t save "' + what + '" locally — changes may be lost on reload.');
  }
}

// Persist a value, and SAY SO when it fails. The bare
// `try { localStorage.setItem(...) } catch(e){}` idiom this replaces appeared
// at 64 of the app's 68 write sites: when the browser's ~5 MB quota is
// reached the write silently evaporates and the user finds out next session,
// when their work isn't there. Returns true on success so callers can react.
function saveJson(key, value, label){
  try {
    localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
    return true;
  } catch(e){
    warnStorageFailure(label || key, e);
    return false;
  }
}

// Downsize an image blob to fit inside maxSide, preserving aspect ratio, and
// return a data URL. Unlike fileToIconDataUrl this does NOT crop to a square —
// it's for images pasted into notes, where the whole picture matters.
//
// Exists because a pasted screenshot is otherwise stored verbatim: a 4K PNG
// becomes ~8 MB of base64 in localStorage (quota is ~5 MB) AND is pushed to
// Firebase, since the NPC library is a sync key. One paste could take out both.
function imageToBoundedDataUrl(blob, maxSide, quality){
  maxSide = maxSide || 1000;
  quality = quality == null ? 0.8 : quality;
  return new Promise((resolve, reject) => {
    if (!blob || !blob.type || !/^image\//.test(blob.type)) return reject(new Error('Not an image'));
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Image decode failed'));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        // JPEG rather than PNG: a photo or screenshot as PNG stays enormous,
        // and these are illustrations in a notes field, not archival masters.
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(blob);
  });
}

// Sanitize rich-text HTML before it goes into innerHTML. For fields that
// legitimately store markup (contenteditable notes) but whose content arrives
// through shared sync (Dropbox/Firebase) — so another connected browser could
// have written anything into it. Strips script/style/embed-type elements,
// on* event-handler attributes, and javascript: URLs; keeps formatting tags.
function sanitizeHtml(html) {
  if (!html) return '';
  var tpl = document.createElement('template');
  tpl.innerHTML = String(html);
  var bad = tpl.content.querySelectorAll('script,style,iframe,object,embed,link,meta,base,form');
  bad.forEach(function(el){ el.remove(); });
  var walker = document.createTreeWalker(tpl.content, NodeFilter.SHOW_ELEMENT);
  var el;
  while ((el = walker.nextNode())) {
    for (var i = el.attributes.length - 1; i >= 0; i--) {
      var a = el.attributes[i];
      var n = a.name.toLowerCase();
      if (n.indexOf('on') === 0) { el.removeAttribute(a.name); continue; }
      // Navigational attributes: no script-ish or data: URLs at all.
      if ((n === 'href' || n === 'formaction')
          && /^\s*(javascript|data|vbscript):/i.test(a.value)) { el.removeAttribute(a.name); continue; }
      // Embed attributes: data:image/* is legitimate (pasted screenshots /
      // portraits live as base64 <img> in contenteditable) — allow it, block
      // every other data: flavor plus script URLs.
      if (n === 'src' || n === 'xlink:href'){
        if (/^\s*(javascript|vbscript):/i.test(a.value)) { el.removeAttribute(a.name); continue; }
        if (/^\s*data:/i.test(a.value) && !/^\s*data:image\//i.test(a.value)) el.removeAttribute(a.name);
      }
    }
  }
  return tpl.innerHTML;
}

// Rich text pasted from somewhere else, made to look like it belongs here.
// A paste from a web page or a document carries that page's look in inline
// styles — its text colour, a white background, its font and size — so a
// bit of D&D Beyond pasted into an NPC's notes sat there as a white block of
// dark serif text. Keep what the text IS (bold, italics, links, lists,
// tables, pictures); drop how the other page dressed it.
function sktCleanPastedHtml(html){
  var tpl = document.createElement('template');
  tpl.innerHTML = sanitizeHtml(html || '');
  Array.prototype.forEach.call(tpl.content.querySelectorAll('*'), function(el){ if (/^(meta|title|xml|o:p)$/i.test(el.tagName)) el.remove(); });
  var all = tpl.content.querySelectorAll('*');
  for (var i = 0; i < all.length; i++){
    var el = all[i];
    // Bold and italics written as styling (as web pages usually do) are
    // kept as bold and italics.
    var fw = el.style && el.style.fontWeight, fs = el.style && el.style.fontStyle;
    var wrap = function(tag){ var w = document.createElement(tag); while (el.firstChild) w.appendChild(el.firstChild); el.appendChild(w); };
    if (!/^(B|STRONG|H[1-6]|TH)$/.test(el.tagName) && (fw === 'bold' || fw === 'bolder' || +fw >= 600)) wrap('b');
    if (!/^(I|EM)$/.test(el.tagName) && fs === 'italic') wrap('i');
    ['style', 'class', 'id', 'color', 'face', 'size', 'bgcolor', 'background', 'align', 'dir', 'lang'].forEach(function(a){ el.removeAttribute(a); });
    if (el.tagName === 'IMG'){ el.removeAttribute('width'); el.removeAttribute('height'); el.setAttribute('style', 'max-width:100%'); }
  }
  // <font> and bare <span>s are only ever there to carry the styling just
  // removed: keep their text, lose the wrapper.
  tpl.content.querySelectorAll('font, span').forEach(function(el){
    if (el.attributes.length) return;
    while (el.firstChild) el.parentNode.insertBefore(el.firstChild, el);
    el.remove();
  });
  return tpl.innerHTML;
}

// Local-only per-browser identity used by the Notes panel for per-line author
// coloring. Stored under skt-me-v1, intentionally NOT in SKT_SYNC_KEYS — same
// pattern as skt-layout-v1 (each browser stays its own user).
// One sprite icon, as markup. The ONLY place JS builds one, so the viewBox and
// the class can't drift between call sites — and the viewBox has to be here
// because it is an SVG attribute, not something CSS can set. Sprite lives at
// the top of skt-workspace.html; `id` is a symbol name without the leading #.
function ICO(id, cls){
  return '<svg class="ico' + (cls ? ' ' + cls : '') + '" viewBox="0 0 24 24" aria-hidden="true">'
       + '<use href="#' + id + '"/></svg>';
}

// Shared empty state. Panels each grew their own — a big colour emoji, a
// sentence, and whatever inline padding looked right at the time — so no two
// matched. One shape, built here:
//
//   emptyState({ icon:'i-combat', title:'No combatants yet',
//                hint:'Drag a party member here, or use + above.' })
//
// `icon` is a sprite id, not an emoji, so it follows the theme. `hint` is
// optional and renders dimmer and narrower; `action` takes raw HTML for a
// button when there is one obvious next step. Everything is escaped by the
// caller as usual — title and hint are inserted as HTML so they can carry
// <strong> and the like. `roomy` is for a whole window that is empty: it
// sits lower, nearer the middle, rather than as a line under the toolbar.
function emptyState(opts){
  const o = opts || {};
  return '<div class="empty-state' + (o.roomy ? ' empty-state-roomy' : '') + '">'
    + (o.icon  ? '<div class="empty-state-icon">' + ICO(o.icon) + '</div>' : '')
    + (o.title ? '<div class="empty-state-title">' + o.title + '</div>' : '')
    + (o.hint  ? '<div class="empty-state-hint">' + o.hint + '</div>' : '')
    + (o.action ? '<div class="empty-state-action">' + o.action + '</div>' : '')
    + '</div>';
}

function _getMe() {
  try {
    const raw = localStorage.getItem('skt-me-v1');
    if (raw) {
      const m = JSON.parse(raw);
      if (m && m.id) return m;
    }
  } catch(e) {}
  const fresh = { id: 'u_' + uid(), name: 'Player', color: '#d4a574' };
  try { localStorage.setItem('skt-me-v1', JSON.stringify(fresh)); } catch(e) {}
  return fresh;
}
// ─── Image asset URLs ────────────────────────────────────────────────────────
// Single place that turns a 5etools-relative image path into a loadable URL.
// Every image in the app goes through here so the art can be served from
// local files or from object storage by flipping ASSET_CONFIG.imgBase — see
// js/core/asset-config.js.
//
// Input tolerance matters, because callers disagree about the prefix:
//   • data-loader stores monster art PREFIX-LESS ('bestiary/MM/Goblin.webp')
//     but non-monster art WITH the prefix ('img/covers/LMoP.webp') — both
//     end up in the same `_img` field.
//   • Persisted state (_bgMapPath, starred maps in skt-battlemap-v1, synced
//     to Firebase) stores prefix-less paths and must keep working untouched.
// So: accept either form, normalize, and never rewrite what gets SAVED.
// An adventure or book file's contents. 5etools 2.29+ wraps them —
// {"adventureData":[{id, source, data}]} / {"bookData":[…]} — where older
// files had {"data": […]} at the top; either way the chapters come back as .data.
function sktDocData(j) {
  if (j && !Array.isArray(j.data)) {
    const w = (j.adventureData || j.bookData || [])[0];
    if (w && Array.isArray(w.data)) return Object.assign({}, j, { data: w.data });
  }
  return j;
}

function assetUrl(path) {
  if (!path) return '';
  const s = String(path);
  // Already a complete URL or inline payload — hand back unchanged.
  if (/^(data:|blob:|https?:\/\/|\/\/)/i.test(s) || s.startsWith('<svg')) return s;
  const rel  = s.replace(/^\/+/, '').replace(/^img\//i, '');
  const base = (window.ASSET_CONFIG && window.ASSET_CONFIG.imgBase) || '';
  return (base ? base.replace(/\/+$/, '') + '/' : 'img/') + _encPath(rel);
}

// Percent-encode each path SEGMENT (never the slashes). 5,870 of the art
// filenames contain spaces, 256 parentheses and 106 apostrophes. Browsers
// silently encode those for RELATIVE urls, which is why the local build works
// without this — but a hand-built ABSOLUTE cdn url must encode them itself or
// thousands of images 404 with no obvious pattern. The tree contains no
// #/?/%/&/+ or non-ASCII characters, so this is a lossless round trip.
function _encPath(rel) {
  return String(rel).split('/').map(seg => {
    // Don't double-encode a segment that already looks encoded.
    try { if (decodeURIComponent(seg) !== seg) return seg; } catch(e){}
    return encodeURIComponent(seg);
  }).join('/');
}

// Small pre-generated preview of the same image (see tools/make-thumbs.py).
// Used by grid/browse UIs so picking a map doesn't decode a 16 MB poster.
// Callers should keep an onerror fallback to assetUrl() — thumbnails are
// generated for a subset of images, and a missing one must degrade, not break.
function assetThumbUrl(path) {
  if (!path) return '';
  const s = String(path);
  if (/^(data:|blob:|https?:\/\/|\/\/)/i.test(s) || s.startsWith('<svg')) return s;
  const rel  = s.replace(/^\/+/, '').replace(/^img\//i, '');
  const base = (window.ASSET_CONFIG && window.ASSET_CONFIG.imgBase) || '';
  return (base ? base.replace(/\/+$/, '') + '/' : '') + 'thumbs/' + _encPath(rel);
}

// ─── Bestiary portraits: token crop vs full art ──────────────────────────────
// 5etools ships a cropped head-shot for most monsters at
// bestiary/tokens/<SRC>/<name>.webp, alongside the full art at
// bestiary/<SRC>/<name>.webp. The token path is DERIVED, not declared — and
// for 327 art paths (10% of the set) no token was ever produced, so deriving
// it blind means a guaranteed 404 before the fallback kicks in.
//
// The bestiary data's own `hasToken` flag can't be used to tell them apart:
// it is true on all 4,454 monster entries, including every one that has no
// token file. tools/make-token-index.js precomputes the real exceptions into
// js/generated/token-index.js instead.
//
// Accepts either form — a full-art path OR an already-tokenized path from
// saved state — and returns the prefix-less path that actually exists. Safe
// if token-index.js hasn't loaded: it degrades to the old derive-and-fallback
// behavior rather than throwing.
function bestiaryPortraitPath(p) {
  if (!p) return p;
  const rel = String(p).replace(/^\/+/, '').replace(/^img\//i, '');
  const m = /^bestiary\/(?:tokens\/)?(.+)$/.exec(rel);
  if (!m) return p;                       // not bestiary art — hand back as-is
  const key = m[1];                       // "<SOURCE>/<file>"
  const misses = window.TOKEN_MISSES;
  const cropped = !(misses && misses.has(key));
  return 'bestiary/' + (cropped ? 'tokens/' : '') + key;
}

// A monster's own token, by its name and book: bestiary/tokens/<SRC>/<Name>.webp,
// or null when it has none (TOKEN_NAME_MISSES) or the index hasn't loaded.
// Preferred over the token derived from its art, which is often a group's
// picture shared by several monsters (tools/make-token-index.js).
// A monster's round picture: its own token (a Berserker Commander's, not
// the Berserkers' group art), else the head-shot crop of its art — the full
// art for the ~10% with no crop, so a stored path never 404s. Relative
// 'img/…' on purpose: it's stored and synced, and renderIcon() runs it
// through assetUrl(). One rule for the tracker and the map's markers.
function sktMonsterPortrait(m){
  if (!m) return null;
  const own = typeof bestiaryOwnToken === 'function' ? bestiaryOwnToken(m.name, m._source) : null;
  if (own) return 'img/' + own;
  if (!m._img) return null;
  // A picture that is already whole — an NPC Library avatar (a data: URL), a
  // link — is the picture. Prefixed with img/ it became "img/data:image/…",
  // a file on the CDN that doesn't exist: Add to combat from the NPC Library
  // gave a broken picture in the tracker.
  if (/^(data:|blob:|https?:)/i.test(String(m._img))) return String(m._img);
  return 'img/' + bestiaryPortraitPath(m._img);
}
function bestiaryOwnToken(name, source) {
  const misses = window.TOKEN_NAME_MISSES;
  if (!misses || !name || !source) return null;
  const key = source + '/' + name + '.webp';
  return misses.has(key) ? null : 'bestiary/tokens/' + key;
}

// Render an "icon" value (used by party / combatant portraits). Accepts:
//   - data:image/...      → <img>
//   - paths starting with img/ or http(s)/ → <img>
//   - raw <svg…           → inlined SVG
//   - everything else     → plain text (emoji, single char)
// A character's face: their own picture; else their species' portrait (the
// art pack's, js/generated/species-portraits.js) in place of a class's
// default emoji; else the icon they have (one they picked keeps).
const SKT_DEFAULT_ICONS = new Set(['', '⚔', '🪓', '🎵', '✨', '🌿', '👊', '🛡', '🏹', '🗡', '🔥', '👁', '📘']);
// (Each entry is [path, x%, y%] — where the face is, tools/make-species-portraits.py.)
function sktSpeciesPortrait(race) {
  const m = window.SKT_SPECIES_PORTRAITS || {}, r = String(race || '').trim();
  const path = e => Array.isArray(e) ? e[0] : (e || '');
  if (!r) return '';
  if (m[r]) return path(m[r]);
  const bare = r.replace(/\s*\(.*\)\s*$/, '').replace(/^(variant|custom)\s+/i, '');
  if (m[bare]) return path(m[bare]);
  // "Hill Dwarf", "Wood Elf", "Elf; Drow": the species' own name in it.
  const key = Object.keys(m).filter(k => !/[()]/.test(k) && new RegExp('(^|[\\s;])' + k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '($|[\\s;])', 'i').test(bare)).sort((a, b) => b.length - a.length)[0];
  return key ? path(m[key]) : '';
}
// Where a species portrait's face is: { x, y } in percent, or null.
function sktPortraitFocus(imgPath) {
  const p = String(imgPath || '').replace(/^img\//, '');
  if (!window._sktFocus) { window._sktFocus = {}; Object.values(window.SKT_SPECIES_PORTRAITS || {}).forEach(e => { if (Array.isArray(e)) window._sktFocus[e[0]] = { x: e[1], y: e[2] }; }); }
  return window._sktFocus[p] || null;
}
function sktPcIcon(pc) {
  const ic = pc && pc.icon ? String(pc.icon) : '';
  if (/^(data:image\/|img\/|https?:\/\/)/.test(ic) || (ic && !SKT_DEFAULT_ICONS.has(ic))) return ic;
  // The build's own picture when the record has none: Zoey's uploaded
  // portrait was in her build, her record's icon was empty, and everywhere
  // but the builder showed the species face instead.
  const bi = pc && pc.build && pc.build.icon ? String(pc.build.icon) : '';
  if (/^(data:image\/|img\/|https?:\/\/)/.test(bi)) return bi;
  const face = sktSpeciesPortrait((pc && pc.build && pc.build.species) || (pc && pc.race));
  return face ? 'img/' + face : (ic || '⚔');
}

function renderIcon(icon, alt) {
  if (!icon) return '⚔';
  const s = String(icon);
  // A species portrait: the thumbnail, the full picture if there's none, the face framed.
  if (/^img\/races\//.test(s)) {
    const full = assetUrl(s), small = assetThumbUrl(s), f = sktPortraitFocus(s);
    const pos = f ? ` style="object-position:${f.x}% ${f.y}%;transform-origin:${f.x}% ${f.y}%"` : '';
    // Loaded at once, not lazily: panels redraw on every synced change, and a
    // lazy picture blanks for a frame each time it's rebuilt — a flicker.
    return `<img class="icon-img icon-face" src="${esc(small)}" data-fb="${esc(full)}"${pos} alt="${esc(alt||'')}" onerror=""if(this.dataset.fb){this.src=this.dataset.fb;this.removeAttribute('data-fb');}else{this.style.display='none';}">`;
  }
  if (s.startsWith('data:image/') || s.startsWith('img/') || /^https?:\/\//.test(s)) {
    // Repair the path on the way out. combat.js and battlemap.js PERSIST the
    // portrait on the combatant/token and sync it, so state saved before the
    // token index existed still holds 'bestiary/tokens/…' paths that 404.
    // Rewriting here fixes those renders without migrating stored data.
    // assetUrl passes data:/http(s) through untouched and re-bases img/ paths.
    const src = assetUrl(bestiaryPortraitPath(s));
    // Belt and braces: the index only covers paths it was generated from, so
    // art added later — or an absolute URL saved by an older build, which
    // bestiaryPortraitPath deliberately leaves alone — can still miss. Retry
    // the un-cropped art once before giving up, or the portrait ring renders
    // empty.
    const fb = src.indexOf('/bestiary/tokens/') !== -1
      ? src.replace('/bestiary/tokens/', '/bestiary/') : '';
    const onerr = fb
      ? "if(this.dataset.fb){this.src=this.dataset.fb;this.removeAttribute('data-fb');}else{this.style.display='none';}"
      : "this.style.display='none'";
    return `<img class="icon-img" crossorigin="anonymous" src="${esc(src)}"${fb ? ` data-fb="${esc(fb)}"` : ''} alt="${esc(alt||'')}" onerror="${onerr}">`;
  }
  if (s.startsWith('<svg')) return s;          // already an SVG (CLASS_ICONS)
  return esc(s);                                // emoji / character
}

// Resize an image File to a square thumbnail and return a base64 data URL.
// We compress to keep localStorage usage reasonable (~10-30KB per icon).
function fileToIconDataUrl(file, size) {
  size = size || 96;
  return new Promise((resolve, reject) => {
    if (!file || !file.type || !file.type.startsWith('image/')) return reject(new Error('Not an image'));
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error);
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Image decode failed'));
      img.onload = () => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d');
        // cover-fit: crop the longer dimension so the icon stays square
        const scale = Math.max(size / img.width, size / img.height);
        const w = img.width * scale, h = img.height * scale;
        ctx.drawImage(img, (size - w)/2, (size - h)/2, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// Interactive crop modal. Loads the file, lets the user pan + zoom inside a
// square viewport, then exports a `size`-pixel JPEG of the visible area.
// opts: { size: 96, shape: 'circle'|'square', title: '...' }
// Resolves with the data URL on Save, or null on Cancel.
function showCropModal(file, opts) {
  opts = opts || {};
  const size = opts.size || 96;
  const shape = opts.shape || 'circle';
  const title = opts.title || 'Crop image';
  return new Promise((resolve) => {
    if (!file || !file.type || !file.type.startsWith('image/')) { resolve(null); return; }
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => _runCrop(img, size, shape, title, resolve, opts);
      img.onerror = () => resolve(null);
      img.src = reader.result;
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function _runCrop(img, outSize, shape, title, resolve, opts) {
  opts = opts || {};
  // Viewport is a fixed on-screen square; the image is positioned inside via
  // CSS transform. We track translate (tx, ty) in viewport pixels and a uniform
  // scale (s) where s=1 means "cover-fit". The user can zoom up to 5×.
  const VP = 320; // viewport size in screen pixels

  // Cover-fit: scale the image so the smaller dimension fills the viewport
  const coverScale = Math.max(VP / img.naturalWidth, VP / img.naturalHeight);

  let s = 1;             // 1 = cover-fit, ranges [1, 5]
  let tx = 0, ty = 0;    // translation, 0 = centered

  const overlay = document.createElement('div');
  overlay.className = 'crop-overlay';
  overlay.innerHTML = `
    <div class="crop-modal">
      <div class="crop-title">${esc(title)}</div>
      <div class="crop-viewport ${shape==='circle'?'shape-circle':'shape-square'}">
        <img class="crop-img" alt="">
        <div class="crop-mask"></div>
      </div>
      <div class="crop-zoom">
        <span class="crop-z-icon">−</span>
        <input type="range" class="crop-z-slider" min="1" max="5" step="0.01" value="1">
        <span class="crop-z-icon">+</span>
      </div>
      <div class="crop-actions">
        <button class="btn" data-act="cancel">Cancel</button>
        <button class="btn primary" data-act="save">Save</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  const imgEl = overlay.querySelector('.crop-img');
  imgEl.src = img.src;
  imgEl.style.width  = (img.naturalWidth  * coverScale) + 'px';
  imgEl.style.height = (img.naturalHeight * coverScale) + 'px';

  function applyTransform() {
    imgEl.style.transform = `translate(-50%,-50%) translate(${tx}px,${ty}px) scale(${s})`;
  }
  applyTransform();

  // Pan
  let drag = null;
  imgEl.addEventListener('mousedown', e => {
    e.preventDefault();
    drag = { sx: e.clientX, sy: e.clientY, ox: tx, oy: ty };
  });
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
  function onMove(e) {
    if (!drag) return;
    tx = drag.ox + (e.clientX - drag.sx);
    ty = drag.oy + (e.clientY - drag.sy);
    applyTransform();
  }
  function onUp() { drag = null; }

  // Zoom — wheel + slider
  const slider = overlay.querySelector('.crop-z-slider');
  function setZoom(newS, pivotClientX, pivotClientY) {
    newS = Math.max(1, Math.min(5, newS));
    if (Math.abs(newS - s) < 0.001) return;
    // Keep the point under the pivot stationary while zooming
    if (pivotClientX != null) {
      const r = imgEl.parentElement.getBoundingClientRect();
      const cx = pivotClientX - (r.left + r.width / 2);
      const cy = pivotClientY - (r.top  + r.height / 2);
      tx = cx - (cx - tx) * (newS / s);
      ty = cy - (cy - ty) * (newS / s);
    }
    s = newS;
    slider.value = String(s);
    applyTransform();
  }
  slider.addEventListener('input', e => setZoom(parseFloat(e.target.value)));
  overlay.querySelector('.crop-viewport').addEventListener('wheel', e => {
    e.preventDefault();
    setZoom(s + (e.deltaY < 0 ? 0.1 : -0.1), e.clientX, e.clientY);
  }, { passive: false });

  function escHandler(e) {
    if (e.key === 'Escape') { cleanup(); resolve(null); }
  }
  function cleanup() {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    // Always release the document keydown listener here — the old code only
    // removed it on the Escape path, so closing via Save/Cancel/backdrop left
    // a dangling handler (one leaked per crop, each pinning the overlay
    // closure in memory).
    document.removeEventListener('keydown', escHandler);
    overlay.remove();
  }

  overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => { cleanup(); resolve(null); });
  overlay.addEventListener('click', e => { if (e.target === overlay) { cleanup(); resolve(null); } });
  document.addEventListener('keydown', escHandler);

  overlay.querySelector('[data-act="save"]').addEventListener('click', () => {
    // The viewport shows the rectangle of the displayed image around its center,
    // shifted by (tx, ty) and scaled by s relative to the cover-fit baseline.
    // Convert back to source-image pixel coordinates:
    const totalScale = coverScale * s;          // src px → screen px
    const halfVP = VP / 2;
    // viewport center in source coords:
    const cxSrc = (img.naturalWidth  / 2) - (tx / totalScale);
    const cySrc = (img.naturalHeight / 2) - (ty / totalScale);
    const srcW = VP / totalScale;
    const srcH = VP / totalScale;
    const srcX = cxSrc - srcW / 2;
    const srcY = cySrc - srcH / 2;

    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = outSize;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, outSize, outSize);
    // opts.type: 'image/webp' keeps clear parts clear (token art); PNG where
    // WebP can't be written. JPEG otherwise, as it always was.
    let url = opts.type ? canvas.toDataURL(opts.type, 0.85) : canvas.toDataURL('image/jpeg', 0.85);
    if (opts.type && url.indexOf('data:' + opts.type) !== 0) url = canvas.toDataURL('image/png');
    cleanup();
    resolve(url);
  });
}

function d20(){ return sktD(20); }
function mod(s){return Math.floor((s-10)/2)}

// ─── Qualified damage resistance ─────────────────────────────────────────────
// A resist/immune/vulnerable entry is a plain string, and may carry a
// qualifier: "bludgeoning, piercing, slashing from nonmagical attacks that
// aren't silvered". Matching those by substring alone made every such entry
// unconditional, so a Werewolf was immune to ALL slashing — a silvered or
// magical weapon did nothing. Every classic "needs a magic weapon" monster was
// invulnerable to weapons.
//
// SKT_ATTACK_PROPS is the set of properties an attack can have that a qualifier
// can refer to. A qualifier naming a property means the entry applies ONLY when
// the attack lacks it: "from nonmagical attacks that aren't silvered" applies
// unless the attack is magical OR silvered.
//
// Qualifiers with no attack property in them — "while in dim light or darkness"
// — can't be judged from the damage alone and stay unconditional, which is the
// long-standing behaviour.
const SKT_ATTACK_PROPS = ['magical', 'silvered', 'adamantine'];

function sktResistQualifiers(entry){
  const s = String(entry || '').toLowerCase();
  const need = [];
  // "(from stoneskin)" is written on 27 stat blocks and means exactly the
  // spell's own wording: resistance to NONMAGICAL bludgeoning, piercing and
  // slashing. Unrecognised, it read as unconditional and halved magic weapons
  // too.
  if (/non-?magical|stoneskin/.test(s)) need.push('magical');
  if (/silver/.test(s))                 need.push('silvered');
  if (/adamantine/.test(s))             need.push('adamantine');
  return need;
}

// Conditions this matcher cannot evaluate — lighting, the attacker's alignment,
// a specific weapon. An entry carrying one is applied in full, because that is
// what it said before anything understood qualifiers at all and quietly
// dropping a monster's defence would be worse. But the DM is told, so a call
// that is actually theirs to make does not pass as arithmetic.
//
// Only fires when conditional language is present AND no qualifier was
// recognised, so the ordinary "from nonmagical attacks" entries stay silent.
const SKT_RESIST_COND_RE = /\b(?:from|while|wielded|except|unless|made with|that aren't|that are)\b/;
function sktResistCaveat(entry){
  const s = String(entry || '').toLowerCase().trim();
  if (!s || !SKT_RESIST_COND_RE.test(s)) return '';
  if (sktResistQualifiers(s).length) return '';
  return s;
}

// Does `entry` apply to `dmgType` delivered by an attack with `attack`
// ({magical, silvered, adamantine})? `attack` may be omitted for an unqualified
// check — in which case a qualified entry is treated as NOT applying, because
// the caller has told us nothing that would satisfy it.
function sktResistApplies(entry, dmgType, attack){
  const s = String(entry || '').toLowerCase();
  const t = String(dmgType || '').toLowerCase();
  if (!t || !s.includes(t)) return false;
  const need = sktResistQualifiers(s);
  if (!need.length) return true;                       // unconditional
  return !need.some(p => attack && attack[p]);          // any named property blocks it
}

// Convenience: does any entry in the list apply?
// The entry that actually matched, so a caller can explain itself. Same walk
// as sktAnyResistApplies; that one is kept because most callers only want the
// boolean.
function sktFirstResistApplying(arr, dmgType, attack){
  if (!Array.isArray(arr)) return null;
  for (const x of arr){
    const e = (typeof x === 'string' ? x : (x && (x.resist || x.immune || x.vulnerable || x.name)) || '');
    if (sktResistApplies(e, dmgType, attack)) return e;
  }
  return null;
}

function sktAnyResistApplies(arr, dmgType, attack){
  return Array.isArray(arr) && arr.some(x => sktResistApplies(
    (typeof x === 'string' ? x : (x && (x.resist || x.immune || x.vulnerable || x.name)) || ''),
    dmgType, attack));
}
// Toasts. Four kinds, and only the ones that matter get the full frame:
//
//   note    — the default. "Saved", "Link copied", "Cast Bless". A small, flat
//             line in the corner (above the tab bar on a phone), gone in a
//             second or two. A new note REPLACES the one on screen instead of
//             stacking: when anything at all raised one, three of them piled
//             up at the bottom of the screen during an ordinary turn.
//   action  — opts.action = { label, run }: a note with a button (Undo). Lasts
//             long enough to reach for it; replaces an earlier one too.
//   alert   — opts.alert, or a message that reads like a failure: something
//             went wrong, or a moment at the table (a death, a concentration
//             save, the lair acting) that nothing else on screen shows. These
//             keep the framed plaque and stack, up to three.
//   sticky  — opts.sticky: stays until its button is tapped (a new version).
//
// The same message twice in a row restarts the one showing instead of
// adding a copy.
const SKT_TOAST_ALERT = /fail|could ?n.t|can.t |cannot|not found|too large|denied|blocked|rejected|error|went wrong|unavailable|not enough|no .+ left|requires/i;
function showToast(msg, opts){
  opts = opts || {};
  let host = document.getElementById('toast-host');
  if (!host){
    host = document.createElement('div');
    host.id = 'toast-host';
    document.body.appendChild(host);
  }
  // A toast never stands between a finger and what's under it. The CSS lets
  // the tap through (only an action button catches one), and a tap where a
  // toast is also clears it out of the way — it sat over the phone's map
  // tools and the bottom of the screen until it timed out.
  if (!showToast._tapThrough){
    showToast._tapThrough = true;
    document.addEventListener('pointerdown', e => {
      if (e.target && e.target.closest && e.target.closest('.toast-action')) return;
      const h = document.getElementById('toast-host'); if (!h) return;
      [...h.children].forEach(c => {
        if (c.classList.contains('sticky')) return;     // waiting for an answer
        const r = c.getBoundingClientRect();
        if (e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom){
          c.classList.remove('show'); setTimeout(() => c.remove(), 200);
        }
      });
    }, true);
  }
  // Words only: a leading emoji (💀 🌀 💤 🎲 📜) came out a different size and
  // colour on every system, as the menus' did. The alert's frame says it matters.
  const safeMsg = (typeof msg === 'string' ? msg : String(msg ?? '')).replace(/^[^\p{L}\p{N}"'“(\[+−-]+\s+/u, '');
  const hasAction = !!(opts.action && typeof opts.action.run === 'function');
  const kind = opts.sticky ? 'sticky' : (opts.alert || SKT_TOAST_ALERT.test(safeMsg)) ? 'alert' : hasAction ? 'action' : 'note';
  const leave = (t, ms) => { clearTimeout(t._exit); t._exit = setTimeout(() => { t.classList.remove('show'); setTimeout(() => t.remove(), 200); }, ms); };
  // opts.aside: an offer beside the routine line, not in its place — an
  // upload's "Keep it" and its grid's "Undo" arrive a moment apart, and
  // whichever came second took the other's place. Only another aside
  // replaces one; it stays a little longer, as nothing asked for it.
  const aside = hasAction && !!opts.aside && kind === 'action';
  const timeoutMs = kind === 'note' ? 1500 + Math.min(1500, Math.max(0, safeMsg.length - 40) * 30)
                  : aside ? 8000 : kind === 'action' ? 4000 : 4500;
  // Already showing: keep that one up a little longer rather than add a twin.
  if (kind !== 'sticky' && !hasAction){
    const twin = [...host.children].find(c => !c.classList.contains('sticky') && c._msg === safeMsg && c.classList.contains('show'));
    if (twin){ leave(twin, timeoutMs); return; }
  }
  // One routine line at a time: a note takes the place of the last note, an
  // action of the last note or action.
  if (aside){
    [...host.children].forEach(c => { if (c.dataset.kind === 'aside') c.remove(); });
  } else if (kind === 'note' || kind === 'action'){
    [...host.children].forEach(c => {
      if (c.dataset.kind === 'note' || (kind === 'action' && c.dataset.kind === 'action')) c.remove();
    });
  }
  // Cap to 3 — pop the oldest if needed before adding the new one. A sticky
  // toast is never the one popped: it is waiting for a tap, and three
  // "Combat ended" toasts in a row must not quietly bump it off the screen.
  while (host.children.length >= 3){
    const victim = [...host.children].find(c => !c.classList.contains('sticky'));
    if (!victim) break;
    victim.remove();
  }
  const t = document.createElement('div');
  t.className = 'toast-item ' + kind + (hasAction ? ' has-action' : '');
  t.dataset.kind = aside ? 'aside' : kind;
  t._msg = safeMsg;
  t.setAttribute('role', kind === 'alert' || kind === 'sticky' ? 'alert' : 'status');
  if (hasAction){
    const span = document.createElement('span');
    span.textContent = safeMsg;
    const btn = document.createElement('button');
    btn.className = 'toast-action';
    btn.textContent = opts.action.label || 'Action';
    btn.addEventListener('click', () => {
      try { opts.action.run(); } catch(e){ console.warn('[toast action]', e); }
      t.classList.remove('show');
      setTimeout(() => t.remove(), 200);
    });
    t.appendChild(span);
    t.appendChild(btn);
  } else {
    t.textContent = safeMsg;
  }
  host.appendChild(t);
  // Force reflow so the .show transition fires for the newly inserted node.
  void t.offsetWidth;
  t.classList.add('show');
  // opts.sticky: stays until its action is tapped (which removes it above).
  if (kind === 'sticky') return;
  leave(t, timeoutMs);
}

// Keyboard-shortcut cheatsheet overlay. Triggered by pressing `?` (no
// modifier). Renders a single modal listing every documented shortcut so the
// user doesn't have to dig through the tutorial. Idempotent — calling twice
// just closes the existing one.
function showHelpOverlay(){
  const existing = document.getElementById('help-overlay');
  if (existing){ existing.remove(); return; }
  const SHORTCUTS = [
    { group: 'Search', items: [
      ['Ctrl + K  or  /',  'Search — panels, commands, rules ("See all" for the full search)'],
      ['↑ ↓',              'Browse results'],
      ['Enter',            'Open selected result'],
      ['Escape',           'Close detail / search'],
    ]},
    { group: 'Undo', items: [
      ['Ctrl + Z',         'Undo the last change to the tracker or the party'],
      ['Ctrl + Shift + Z', 'Redo it'],
      ['Ctrl + Z on the map', 'Undo the last thing drawn or moved there — the same history'],
    ]},
    { group: 'Battle map', items: [
      ['Shift + click',    'Put a token in a group (drag one and they all move)'],
      ['Shift + drag',     'Box tokens into the group'],
      ['↑ ↓ ← →',          'Move the selected token, or the group, a square'],
      ['Ctrl + C',         'Copy the selected token, or the group'],
      ['Ctrl + V',         'Paste a copy where the pointer is (again for more)'],
      ['Delete',           'Remove the selected token, or the group'],
      ['Alt + drop',       'Stack a token on another'],
      ['Shift + drop',     'Snap the other way for this drop (on the grid, or off it)'],
      ['Esc',              'Put the tool down, let go of the token or group'],
      ['Hold on the map',  'Ping a spot for everyone'],
    ]},
    // The menus a right-click (or a held finger) opens — each has a ⋯ or a
    // button too now, but a DM who knows the click is faster.
    { group: 'Right-click (or hold) for more', items: [
      ['A combat card',    'Conditions, surprised, exhaustion, legendary and lair actions, max HP'],
      ['A token on the map', 'Its hit points, conditions, hide, copy, delete'],
      ['A door’s handle',  'Open or close, lock or unlock it, make it a wall'],
      ['A sound',          'Play it on a loop'],
      ['A loot row',       'Sell it, split one off, move it'],
      ['A bestiary card',  'Edit its HP, AC or CR, move it to a folder'],
      ['Inspiration’s Grant', 'Award it with a reason'],
    ]},
    { group: 'Workspace zoom', items: [
      ['Ctrl + Wheel',     'Zoom centered on cursor'],
      // (one key a row: "Ctrl + + / − / 0" was drawn as one chain, Ctrl + + + − + 0)
      ['Ctrl + +',         'Zoom in'],
      ['Ctrl + −',         'Zoom out'],
      ['Ctrl + 0',         'Reset zoom'],
      ['Space + drag',     'Pan workspace'],
      ['Middle-mouse drag','Pan workspace'],
      ['Right-click drag', 'Pan workspace'],
    ]},
    { group: 'Workspaces', items: [
      ['1 … 9',            'Switch to that workspace (by dock position)'],
      ['Click the active one', 'Rename, relabel or delete it'],
    ]},
    { group: 'Windows', items: [
      ['Ctrl + Shift + A', 'Smart arrange — auto-tile all open panels'],
      ['Right-click empty workspace', 'Toggle panels / restore focuses'],
    ]},
    { group: 'Player view (DM)', items: [
      ['Shift-click player-view button', 'Copy player link without opening tab'],
      ['Right-click player-view button', 'Copy player link'],
      ['👁 in window menu',  'Share / unshare panel with players'],
    ]},
    { group: 'Help', items: [
      ['?',                'Show this overlay'],
      ['Esc',              'Close this overlay'],
    ]},
  ];
  const back = document.createElement('div');
  back.className = 'modal-backdrop';
  back.id = 'help-overlay';
  const groupHtml = SHORTCUTS.map(g => `
    <div class="help-group">
      <div class="help-group-title">${esc(g.group)}</div>
      ${g.items.map(([k, desc]) => `
        <div class="help-row">
          <span class="help-keys">${k.split(/\s+\+\s+|\s+\/\s+/).map(x => '<kbd>'+esc(x)+'</kbd>').join(k.includes('+') ? ' + ' : k.includes('/') ? ' / ' : ' ')}</span>
          <span class="help-desc">${esc(desc)}</span>
        </div>`).join('')}
    </div>`).join('');
  back.innerHTML = `<div class="modal help-modal" role="dialog" aria-modal="true">
    <h3 style="margin:0 0 4px">Keyboard shortcuts</h3>
    <p style="margin:0 0 14px;font-size:var(--fs-sm);color:var(--text-muted)">Press <kbd>?</kbd> any time to toggle this overlay.</p>
    <div class="help-grid">${groupHtml}</div>
    <div class="modal-actions" style="margin-top:14px"><button class="btn primary" id="help-close">Close (Esc)</button></div>
  </div>`;
  document.body.appendChild(back);
  // (closed by its button or a click outside, its keys went on listening —
  // the next ? typed in a note was swallowed)
  const close = () => { back.remove(); document.removeEventListener('keydown', onKey); };
  back.querySelector('#help-close').addEventListener('click', close);
  back.addEventListener('mousedown', e => { if (e.target === back) close(); });
  const onKey = (e) => {
    if (e.key === 'Escape' || e.key === '?'){
      e.preventDefault();
      close();
    }
  };
  document.addEventListener('keydown', onKey);
}
window.showHelpOverlay = showHelpOverlay;

// Themed modal — replaces browser prompt/confirm
// fields: [{id, label, type='text', value='', placeholder='', min, max}]
//   type 'textarea' (rows): several lines — Enter makes a new line there;
//   type 'checkbox': answers true/false.
// returns Promise<object|null> — null if cancelled
function showModal(title, fields, confirmLabel) {
  if(!confirmLabel) confirmLabel = 'OK';
  title = String(title == null ? '' : title).replace(/^[^\p{L}\p{N}"'“(\[]+\s+/u, '');
  return new Promise(function(resolve) {
    var backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';

    var fieldHtml = '';
    fields.forEach(function(f) {
      var control;
      if (f.type === 'select') {
        // f.options can be ['pool','toggle'] or [{value:'pool',label:'Pool'}, ...]
        var optsHtml = (f.options || []).map(function(o) {
          var v = (typeof o === 'string') ? o : o.value;
          var l = (typeof o === 'string') ? o : (o.label || o.value);
          var sel = (f.value !== undefined && String(f.value) === String(v)) ? ' selected' : '';
          return '<option value="' + esc(v) + '"' + sel + '>' + esc(l) + '</option>';
        }).join('');
        control = '<select id="mf-' + f.id + '">' + optsHtml + '</select>';
      } else if (f.type === 'textarea') {
        control = '<textarea id="mf-' + f.id + '" rows="' + (f.rows || 4) + '" placeholder="' + esc(f.placeholder || '') + '">' + esc(f.value != null ? String(f.value) : '') + '</textarea>';
      } else if (f.type === 'checkbox') {
        control = '<input id="mf-' + f.id + '" type="checkbox"' + (f.value ? ' checked' : '') + '>';
      } else {
        var minAttr = f.min !== undefined ? ' min="' + f.min + '"' : '';
        var maxAttr = f.max !== undefined ? ' max="' + f.max + '"' : '';
        // (escaped: a name with a quote in it cut the box's value short)
        control = '<input id="mf-' + f.id + '" type="' + (f.type||'text') + '"'
          + ' value="' + esc(f.value !== undefined ? String(f.value) : '') + '"'
          + ' placeholder="' + esc(f.placeholder||'') + '"'
          + (Array.isArray(f.list) && f.list.length ? ' list="mf-' + f.id + '-list"' : '')
          + minAttr + maxAttr + ' autocomplete="off">'
          // f.list: names to offer as it's typed (the browser's own list)
          + (Array.isArray(f.list) && f.list.length ? '<datalist id="mf-' + f.id + '-list">' + f.list.map(function(v){ return '<option value="' + esc(String(v)) + '">'; }).join('') + '</datalist>' : '');
      }
      fieldHtml += f.type === 'checkbox'
        ? '<div class="modal-field modal-check"><label>' + control + ' ' + (f.label||'') + '</label></div>'
        : '<div class="modal-field">'
          + '<label>' + (f.label||'') + '</label>'
          + control
          + '</div>';
    });

    var bodyHtml = fields.length
      ? '<div class="modal-fields">' + fieldHtml + '</div>'
      : '<p style="color:var(--text-muted);font-size:var(--fs-md);margin:0 0 20px;line-height:1.5">'
        + 'Click confirm to proceed, or Cancel to go back.</p>';

    backdrop.innerHTML = '<div class="modal" role="dialog" aria-modal="true">'
      + '<h3>' + title + '</h3>'
      + bodyHtml
      + '<div class="modal-actions">'
      + '<button class="btn" id="modal-cancel">Cancel</button>'
      + '<button class="btn primary" id="modal-confirm">' + confirmLabel + '</button>'
      + '</div>'
      + '</div>';

    document.body.appendChild(backdrop);
    setTimeout(function(){ var inp = backdrop.querySelector('input,select,textarea'); if(inp) inp.focus(); }, 30);

    // Keys on document, not the backdrop: the backdrop div isn't focusable,
    // so its keydown only fired while focus happened to sit inside the modal
    // (e.g. after the auto-focus). Document-level always works; close()
    // removes it so stacked/repeated modals don't accumulate handlers.
    var onKey = function(e) {
      if(e.key === 'Enter' && !(e.target && e.target.tagName === 'TEXTAREA'))  { e.preventDefault(); backdrop.querySelector('#modal-confirm').click(); }
      if(e.key === 'Escape') { close(null); }
    };
    var close = function(result) { document.removeEventListener('keydown', onKey); backdrop.remove(); resolve(result); };
    document.addEventListener('keydown', onKey);

    backdrop.querySelector('#modal-cancel').addEventListener('click', function(){ close(null); });
    backdrop.querySelector('#modal-confirm').addEventListener('click', function() {
      var result = {};
      fields.forEach(function(f) {
        var el = backdrop.querySelector('#mf-' + f.id);
        if(!el) return;
        if (f.type === 'checkbox') { result[f.id] = !!el.checked; return; }
        if (f.type === 'number') {
          // Parse, but keep a genuine 0 — `parseInt(v) || f.value` dropped any
          // "0" the user typed (0 is falsy) and silently restored the original
          // value, so e.g. setting an AC/HP/count to 0 was impossible. Only
          // fall back to the default when the field is blank / non-numeric.
          var n = parseInt(el.value, 10);
          result[f.id] = isNaN(n) ? (f.value != null ? f.value : 0) : n;
        } else {
          result[f.id] = el.value.trim();
        }
      });
      close(result);
    });
    backdrop.addEventListener('mousedown', function(e) { if(e.target === backdrop) close(null); });
  });
}

// Themed replacement for the browser's native confirm() dialog. Resolves
// to true (OK / Enter) or false (Cancel / Esc / backdrop click).
//   showConfirm('Remove all tokens?')           — basic
//   showConfirm('Delete X?', {danger:true})     — red confirm button
//   showConfirm('…', {title:'Heads up', confirmLabel:'Delete'})
//   showConfirm('…', {input:{label:'The d8 rolled', min:1, max:8}}) — with a
//     number box for a die rolled at the table: resolves to that number, or
//     true when it's left empty (roll it here), false on Cancel.
// Escape closes a pop-up window, as its Cancel does. Most handle it
// themselves; the Ask the players to roll window (and Send a handout) didn't,
// and stayed up through Escape. Any one still open after its own handlers
// have run gets its own Cancel or Close pressed: the window's way out, so a
// caller waiting on its answer hears it. One with neither is left alone.
function sktModalCancelBtn(back){
  if (!back) return null;
  const named = back.querySelector('#conf-cancel, [data-rr-go="cancel"], [data-cancel], [data-act="cancel"]');
  if (named) return named;
  return [...back.querySelectorAll('button')].find(b => /^(cancel|close|not now|[×✕])$/i.test((b.textContent || '').trim()) || /^close$/i.test(b.getAttribute('aria-label') || '')) || null;
}
if (typeof document !== 'undefined') document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const top = () => [...document.querySelectorAll('.modal-backdrop')].filter(b => b.isConnected && b.getClientRects().length > 0).pop();
  const was = top(); if (!was) return;
  setTimeout(() => { if (!was.isConnected || top() !== was) return; const b = sktModalCancelBtn(was); if (b && !b.disabled) b.click(); }, 0);
});

function showConfirm(message, opts){
  opts = opts || {};
  var title = opts.title || 'Confirm';
  var confirmLabel = opts.confirmLabel || 'OK';
  var danger = !!opts.danger;
  return new Promise(function(resolve){
    var backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.innerHTML = '<div class="modal" role="dialog" aria-modal="true">'
      + '<h3>' + esc(title) + '</h3>'
      + '<p style="color:var(--text-muted);font-size:var(--fs-lg);margin:0 0 20px;line-height:1.5">' + esc(message) + '</p>'
      + (opts.input ? '<label class="conf-input" style="display:flex;align-items:center;gap:10px;margin:-8px 0 20px;color:var(--text-muted)">' + esc(opts.input.label || 'Rolled at the table')
        + ' <input type="number" inputmode="numeric" id="conf-val"' + (opts.input.min != null ? ' min="' + opts.input.min + '"' : '') + (opts.input.max != null ? ' max="' + opts.input.max + '"' : '') + ' style="width:80px" placeholder="—"></label>' : '')
      + '<div class="modal-actions">'
      + '<button class="btn" id="conf-cancel">Cancel</button>'
      + '<button class="btn ' + (danger ? 'danger' : 'primary') + '" id="conf-ok">' + esc(confirmLabel) + '</button>'
      + '</div>'
      + '</div>';
    document.body.appendChild(backdrop);
    var ok = backdrop.querySelector('#conf-ok');
    setTimeout(function(){ if(ok) ok.focus(); }, 30);
    // Document-level keys for the same reason as showModal above.
    var onKey = function(e){
      if (e.key === 'Enter')  { e.preventDefault(); close(true); }
      if (e.key === 'Escape') { close(false); }
    };
    var close = function(result){
      document.removeEventListener('keydown', onKey);
      var v = opts.input && result ? parseInt((backdrop.querySelector('#conf-val') || {}).value, 10) : NaN;
      backdrop.remove(); resolve(result && !isNaN(v) ? v : result);
    };
    document.addEventListener('keydown', onKey);
    backdrop.querySelector('#conf-cancel').addEventListener('click', function(){ close(false); });
    ok.addEventListener('click', function(){ close(true); });
    backdrop.addEventListener('mousedown', function(e){ if (e.target === backdrop) close(false); });
  });
}

// Wire `el` so a long-press (touch held still for `holdMs` ms) fires
// `handler(x, y)` where x/y are the touch's clientX/Y. Movement >6px cancels.
// Mobile substitute for right-click. Returns a cleanup function.
function addLongPress(el, handler, holdMs) {
  if (!el) return function(){};
  holdMs = holdMs || 500;
  var timer = null, sx = 0, sy = 0;
  function clear(){ if (timer){ clearTimeout(timer); timer = null; } }
  function onStart(e){
    if (!e.touches || e.touches.length !== 1) return;
    var t = e.touches[0]; sx = t.clientX; sy = t.clientY;
    clear();
    timer = setTimeout(function(){ timer = null; handler(sx, sy, e); }, holdMs);
  }
  function onMove(e){
    if (!timer || !e.touches || !e.touches[0]) return;
    var t = e.touches[0];
    if (Math.abs(t.clientX - sx) + Math.abs(t.clientY - sy) > 6) clear();
  }
  function onEnd(){ clear(); }
  el.addEventListener('touchstart', onStart, { passive: true });
  el.addEventListener('touchmove',  onMove,  { passive: true });
  el.addEventListener('touchend',   onEnd);
  el.addEventListener('touchcancel',onEnd);
  return function cleanup(){
    el.removeEventListener('touchstart', onStart);
    el.removeEventListener('touchmove',  onMove);
    el.removeEventListener('touchend',   onEnd);
    el.removeEventListener('touchcancel',onEnd);
    clear();
  };
}

// Lightweight context menu — shown at (x, y) with a list of {label, onClick, checked?} items.
// Closes on item click, outside mousedown, Esc, or scroll. Auto-clamps to viewport.
function showContextMenu(x, y, items) {
  document.querySelectorAll('.ctx-menu').forEach(function(el){ el.remove(); });

  var menu = document.createElement('div');
  menu.className = 'ctx-menu';
  var anyChecked = items.some(function(it){ return it.checked; });
  items.forEach(function(it) {
    var lab = String(it.label == null ? '' : it.label);
    // The emoji and odd glyphs that led most labels (🎲 ⚡ 💀 ✎ ⇪ 🗑 ＋) came
    // out a different size and colour on every system; the words alone read
    // as one menu. A label of dashes is a rule, and "Heading ─────" a small
    // heading over the rows after it — they were buttons that did nothing.
    var text = lab.replace(/^[^\p{L}\p{N}"'“(\[]+\s+/u, '');
    if (/^[─—-]{3,}$/.test(lab.trim())){
      var sep = document.createElement('div'); sep.className = 'ctx-menu-sep'; sep.setAttribute('role', 'separator');
      menu.appendChild(sep); return;
    }
    var head = /^(.*?)\s*─{3,}$/.exec(text);
    if (head && it.disabled){
      var h = document.createElement('div'); h.className = 'ctx-menu-head'; h.textContent = head[1];
      menu.appendChild(h); return;
    }
    var btn = document.createElement('button');
    btn.className = 'ctx-menu-item' + (it.checked ? ' checked' : '') + (it.danger || /^🗑/u.test(lab) ? ' danger' : '');
    // The tick column only where the menu has ticks.
    btn.textContent = (it.checked ? '✓ ' : anyChecked ? '   ' : '') + text;
    if (it.disabled) btn.disabled = true;
    btn.addEventListener('click', function(e) {
      e.stopPropagation();
      close();
      if (it.onClick) it.onClick();
    });
    menu.appendChild(btn);
  });

  document.body.appendChild(menu);
  var r = menu.getBoundingClientRect();
  var vw = window.innerWidth, vh = window.innerHeight;
  menu.style.left = Math.max(2, Math.min(x, vw - r.width  - 4)) + 'px';
  menu.style.top  = Math.max(2, Math.min(y, vh - r.height - 4)) + 'px';

  function close() {
    menu.remove();
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('keydown',   onKey,  true);
    window.removeEventListener('scroll',      close,  true);
    window.removeEventListener('resize',      close);
  }
  function onDown(e) { if (!menu.contains(e.target)) close(); }
  function onKey(e)  { if (e.key === 'Escape') close(); }

  // Defer listener install so the originating contextmenu event doesn't immediately close us.
  setTimeout(function() {
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown',   onKey,  true);
    window.addEventListener('scroll',      close,  true);
    window.addEventListener('resize',      close);
  }, 0);
}

// Transient draggable/resizable floating window. Not registered with the panel
// system, so position is not persisted and it disappears on refresh.
// opts: { title, icon, html, w, h, x, y }  → returns { el, body, close }
function createFloatingWindow(opts) {
  opts = opts || {};
  // Append into the same canvas as the registered windows so they share one
  // stacking context. Otherwise the canvas's `transform: scale()` (used for
  // zoom) creates a separate stacking layer and the popout can never sink
  // behind a docked panel no matter what z-index a click sets.
  var canvas = document.getElementById('workspace-canvas') || document.getElementById('workspace');
  // The player view has no workspace canvas — it is a tab strip, not a
  // desktop — so this was null and appendChild threw. Every popout raised from
  // a panel mounted there died the same way: the Loot tab's item-detail button
  // was just the first one anybody clicked.
  var onCanvas = !!canvas;
  if (!canvas) canvas = document.body;
  var w = opts.w || 360, h = opts.h || 460;
  // On the body there is no canvas to scroll, so the window has to fit the
  // screen — and body.player-mode carries zoom:2 on a phone, which halves the
  // CSS viewport a fixed element lives in. Divide it out rather than assume a
  // factor, so this stays right if the zoom changes.
  var availW = window.innerWidth, availH = window.innerHeight;
  if (!onCanvas){
    var bz = parseFloat(getComputedStyle(document.body).zoom) || 1;
    availW = Math.round(availW / bz); availH = Math.round(availH / bz);
    w = Math.min(w, Math.max(180, availW - 12));
    h = Math.min(h, Math.max(200, availH - 76));   // clear of the tab bar
  }
  // Cascade successive popouts a bit so they don't perfectly stack
  createFloatingWindow._n = (createFloatingWindow._n || 0) + 1;
  var off = (createFloatingWindow._n - 1) * 24;
  // Default position: viewport center, but converted into canvas-space so it
  // lands where the user is currently looking even if they've zoomed/scrolled.
  var defaultX, defaultY;
  // Only convert into canvas space when there IS a canvas. clientToCanvas
  // describes a transform that does not exist in the player view, so using it
  // there would place the window by coordinates from another geometry.
  if (onCanvas && typeof clientToCanvas === 'function') {
    var cx = window.innerWidth / 2, cy = window.innerHeight / 2;
    var p = clientToCanvas(cx, cy);
    var z = (typeof getZoom === 'function') ? getZoom() : 1;
    defaultX = Math.max(20, Math.round(p.x - (w/2)/z)) + (off % 200);
    defaultY = Math.max(20, Math.round(p.y - (h/2)/z)) + ((off/2) % 120);
  } else {
    // availW/availH, not innerWidth/innerHeight: under zoom they differ, and
    // centring by the device viewport puts the window off the bottom.
    defaultX = Math.max(6, Math.round(availW/2 - w/2)) + (onCanvas ? (off % 200) : 0);
    defaultY = Math.max(6, Math.round(availH/2 - h/2)) + (onCanvas ? ((off/2) % 120) : 0);
  }
  var x = opts.x != null ? opts.x : defaultX;
  var y = opts.y != null ? opts.y : defaultY;

  var z = _nextZ();
  var el = document.createElement('div');
  el.className = 'window focused';
  el.dataset.ephemeral = '1';
  // Absolute inside the canvas, which scrolls and scales with it. Fixed on the
  // body, so a popout in the player view stays put instead of scrolling away
  // with the panel underneath it.
  Object.assign(el.style, {position: onCanvas ? 'absolute' : 'fixed',
    left:x+'px', top:y+'px', width:w+'px', height:h+'px', zIndex:z});
  el.innerHTML =
    '<div class="window-head">'
      +'<div class="window-title">'
        +'<span class="window-title-icon">'+(opts.icon||'◇')+'</span>'
        +'<span>'+esc(opts.title||'')+'</span>'
      +'</div>'
      +'<div class="window-actions"><button class="btn" data-wact="close">'+ICO('i-close')+'</button></div>'
    +'</div>'
    +'<div class="window-body"></div>'
    +'<div class="rh rh-n"  data-rh="n"></div>'
    +'<div class="rh rh-s"  data-rh="s"></div>'
    +'<div class="rh rh-e"  data-rh="e"></div>'
    +'<div class="rh rh-w"  data-rh="w"></div>'
    +'<div class="rh rh-ne" data-rh="ne"></div>'
    +'<div class="rh rh-nw" data-rh="nw"></div>'
    +'<div class="rh rh-se" data-rh="se"></div>'
    +'<div class="rh rh-sw" data-rh="sw"></div>';

  var body = el.querySelector('.window-body');
  if (typeof opts.html === 'string') body.innerHTML = opts.html;

  canvas.appendChild(el);

  // Bring to front on any mousedown inside the window
  el.addEventListener('mousedown', function() {
    el.style.zIndex = _nextZ();
    document.querySelectorAll('.window').forEach(function(w){ w.classList.remove('focused'); });
    el.classList.add('focused');
  });

  // Drag (header) — listeners are attached only during the drag and removed on mouseup
  var head = el.querySelector('.window-head');
  head.addEventListener('mousedown', function(e) {
    if (e.target.closest('button')) return;
    var ox = parseInt(el.style.left), oy = parseInt(el.style.top);
    var sx = e.clientX, sy = e.clientY;
    function move(ev) {
      var z = ((typeof getZoom === 'function') ? getZoom() : 1) * sktPageZoom();
      el.style.left = Math.max(0, ox + (ev.clientX - sx) / z) + 'px';
      el.style.top  = Math.max(0, oy + (ev.clientY - sy) / z) + 'px';
    }
    function up() {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
    }
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    e.preventDefault();
  });

  // Resize from any edge or corner
  el.querySelectorAll('.rh').forEach(function(handle) {
    handle.addEventListener('mousedown', function(e) {
      e.stopPropagation();
      var dir = handle.dataset.rh;
      var ox = parseInt(el.style.left), oy = parseInt(el.style.top);
      var ow = parseInt(el.style.width), oh = parseInt(el.style.height);
      var sx = e.clientX, sy = e.clientY;
      function move(ev) {
        var z = ((typeof getZoom === 'function') ? getZoom() : 1) * sktPageZoom();
        var dx = (ev.clientX - sx) / z, dy = (ev.clientY - sy) / z;
        var nx = ox, ny = oy, nw = ow, nh = oh;
        if (dir.indexOf('e') >= 0) nw = Math.max(240, ow + dx);
        if (dir.indexOf('s') >= 0) nh = Math.max(120, oh + dy);
        if (dir.indexOf('w') >= 0) {
          var w2 = Math.max(240, ow - dx);
          nx = ox + (ow - w2);
          nw = w2;
        }
        if (dir.indexOf('n') >= 0) {
          var h2 = Math.max(120, oh - dy);
          ny = oy + (oh - h2);
          nh = h2;
        }
        el.style.left = nx + 'px'; el.style.top = ny + 'px';
        el.style.width = nw + 'px'; el.style.height = nh + 'px';
      }
      function up() {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
      }
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
      e.preventDefault();
    });
  });

  function close() { el.remove(); }
  el.querySelector('[data-wact="close"]').addEventListener('click', function(e) {
    e.stopPropagation();
    close();
  });

  return { el: el, body: body, close: close };
}

// Resolve a monster row out of the 5etools index by slug.
//
// Slugs are NOT unique. 685 of the 4454 monster rows share one with another
// source, and 273 of those pairs have genuinely different stat blocks — Space
// Hamster is BAM 10 HP/15 AC and WDMM 1 HP/10 AC; tressym appears in both
// BGDIA and SKT. A bare `find` by slug returns whichever book happens to sort
// first, so half of every colliding pair was unreachable.
//
// Callers that stored a source alongside the slug (the bestiary saves one on
// every monster) get an exact match. `source` is optional so older saved rows,
// which predate that field, still resolve to something sensible instead of
// nothing.
// The creatures a summoning spell calls, read off the spell's own text: Summon
// Beast's Bestial Spirit, Animate Dead's Skeleton and Zombie, Find Familiar's
// forms, Giant Insect's. → [{ name, source }] — empty for any other spell, and
// for one that names none (2014 Conjure Animals: the DM picks the beasts).
const SKT_SUMMON_SPELL_RE = /^(?:Summon |Conjure |Find Familiar$|Find Steed$|Find Greater Steed$|Giant Insect$|Animate Dead$|Create Undead$|Animate Objects$|Tiny Servant$|Infernal Calling$|Phantom Steed$|Homunculus Servant$|Create Homunculus$|Spirit of Death$|Danse Macabre$)/i;
function sktSummonCreatures(spell){
  if (!spell || !SKT_SUMMON_SPELL_RE.test(String(spell.name || ''))) return [];
  const txt = JSON.stringify([spell.entries || [], spell.entriesHigherLevel || spell.higher || []]);
  const out = [], seen = new Set();
  for (const m of txt.matchAll(/\{@creature ([^}|]+)(?:\|([^}|]*))?/gi)){
    const name = m[1].trim(), k = name.toLowerCase();
    if (seen.has(k)) continue; seen.add(k);
    out.push({ name: name.replace(/(^|[\s-])([a-z])/g, (x, a, b) => a + b.toUpperCase()), source: (m[2] || '').trim().toUpperCase() || null });
  }
  return out;
}
// A 2014 Conjure spell names no creature, only a kind and a challenge rating:
// "One beast of challenge rating 2 or lower", "Two … 1", "Four … 1/2", "Eight
// … 1/4" — twice as many with a 5th-level slot — or "a celestial of challenge
// rating 4 or lower", 1 higher for each slot level above. At a slot level
// → { types: ['beast'], options: [{ n, cr }] } or null.
function sktConjureOptions(spell, level){
  if (!spell || !/^Conjure /i.test(String(spell.name || ''))) return null;
  const plain = s => JSON.stringify(s || []).replace(/\{@\w+ ([^}|]*)[^}]*\}/g, '$1');
  const txt = plain(spell.entries), hi = plain(spell.higher || spell.entriesHigherLevel);
  const KIND = { beast: 'beast', fey: 'fey', elemental: 'elemental', celestial: 'celestial' };
  const NUM = { one: 1, two: 2, four: 4, eight: 8, a: 1, an: 1 };
  const crN = s => s.includes('/') ? +s.split('/')[0] / +s.split('/')[1] : +s;
  const opts = [], types = [];
  for (const m of txt.matchAll(/\b(One|Two|Four|Eight|a|an) (beast|fey|elemental|celestial)s?(?: creatures?)? of challenge rating (\d+(?:\/\d+)?) or lower/gi)){
    const o = { n: NUM[m[1].toLowerCase()], cr: crN(m[3]) }, t = KIND[m[2].toLowerCase()];
    if (!opts.some(x => x.n === o.n && x.cr === o.cr)) opts.push(o);
    if (!types.includes(t)) types.push(t);
  }
  if (!opts.length) return null;
  const lv = +level || +spell.level || 0;
  let mult = 1, up = 0;
  for (const m of hi.matchAll(/\b(twice|three times|four times) as many with an? (\d)/gi))
    if (lv >= +m[2]) mult = Math.max(mult, { twice: 2, 'three times': 3, 'four times': 4 }[m[1].toLowerCase()]);
  const inc = /challenge rating increases by 1 for each slot level above (\d)/i.exec(hi);
  if (inc && lv > +inc[1]) up = lv - +inc[1];
  const at9 = /9th-level spell slot, you summon an? \w+ of challenge rating (\d+)/i.exec(hi);
  return { types, options: opts.map(o => ({ n: o.n * mult, cr: (at9 && lv >= 9 && opts.length === 1) ? +at9[1] : o.cr + up })) };
}
// The creatures a Conjure spell can call, from the bestiary: its kinds, up to
// its challenge rating, one printing each (the edition's own first), with how
// many come — the most the options allow at its CR. → [{ name, source, cr, n }]
function sktConjureCreatures(conj, edition){
  if (!conj || typeof _5eData === 'undefined' || !Array.isArray(_5eData)) return [];
  const max = Math.max(...conj.options.map(o => o.cr));
  const crN = v => { const s = String(v == null ? '' : v).split(' ')[0]; return s.includes('/') ? +s.split('/')[0] / +s.split('/')[1] : parseFloat(s); };
  const new24 = d => typeof SKT_2024_ERA !== 'undefined' && SKT_2024_ERA.has(d._source);
  const by = new Map();
  _5eData.forEach(d => {
    if (d.cat !== 'monster' || !d._raw) return;
    const ty = String((d._raw.type && d._raw.type.type) || d._raw.type || '').toLowerCase();
    const cr = crN(d._raw.challenge_rating);
    if (!conj.types.includes(ty) || isNaN(cr) || cr > max) return;
    const k = String(d.name).toLowerCase(), had = by.get(k);
    if (!had || (new24(had) !== (edition === '2024') && new24(d) === (edition === '2024'))) by.set(k, d);
  });
  return [...by.values()].map(d => {
    const cr = crN(d._raw.challenge_rating);
    return { name: d.name, source: d._source, cr, crText: String(d._raw.challenge_rating), n: Math.max(...conj.options.filter(o => cr <= o.cr).map(o => o.n)) };
  }).sort((a, b) => b.cr - a.cr || a.name.localeCompare(b.name));
}
// A bestiary entry by its name (any case), its own book's printing first.
// With no book named, the edition's own printing (a 2014 Skeleton for a 2014
// caster's Animate Dead, the 2024 one for a 2024 caster's).
function sktMonsterByName(name, source, edition){
  if (typeof _5eData === 'undefined' || !Array.isArray(_5eData) || !name) return null;
  const n = String(name).toLowerCase();
  const era = d => typeof SKT_2024_ERA !== 'undefined' && SKT_2024_ERA.has(d._source) ? '2024' : '2014';
  let first = null, mine = null;
  for (const d of _5eData){
    if (d.cat !== 'monster' || String(d.name).toLowerCase() !== n) continue;
    if (source && d._source === source) return d;
    if (!first) first = d;
    if (!mine && edition && era(d) === edition) mine = d;
  }
  return mine || first;
}
function sktFindMonster(slug, source){
  if (typeof _5eData === 'undefined' || !Array.isArray(_5eData) || !slug) return null;
  const s = String(slug);
  let first = null;
  for (const d of _5eData){
    if (d.cat !== 'monster' || d._slug !== s) continue;
    if (source && d._source === source) return d;
    if (!first) first = d;
  }
  return first;
}

// Wild Shape (both editions): the beast's Strength, Dexterity and
// Constitution in place of the character's — their own Intelligence, Wisdom
// and Charisma, and their own save and skill proficiencies, kept; where the
// stat block's bonus is higher (a wolf's Stealth +4), that one is used.
// → null out of Wild Shape, else { name, ab, size, speeds, senses, save(k, own), skill(k, own),
// init(own) }: own is the value the sheet would use, on the character's scores.
// The AC an attack on `c` (a combatant, or a party member) is rolled against:
// in a beast's form the beast's — every roll used the character's own while
// the card showed the form's — with what is on them: Shield, a tracker buff,
// Barkskin's floor.
function sktAcOf(c){
  if (!c) return undefined;
  const p = typeof state !== 'undefined' && state ? (state.party || []).find(x => x && x.id === c.id) : null, ws = p && p.wildshape;
  if (!ws || !ws.name || ws.ac == null){
    const co = typeof state !== 'undefined' && state ? (state.combatants || []).find(x => x && x.id === c.id) : null;   // (Slow: −2)
    return typeof c.ac === 'number' ? c.ac - sktTagsOf((co || c).conditions).ac - (sktInState(co || c, 'Slowed') ? 2 : 0) + (sktInState(co || c, 'Hasted') ? 2 : 0) : c.ac;
  }
  const k = (state.combatants || []).find(x => x && x.isPC && x.id === c.id) || {}, sl = sktTagsOf(k.conditions).ac + (sktInState(k, 'Slowed') ? 2 : 0) - (sktInState(k, 'Hasted') ? 2 : 0);
  const e = ((p.build && p.build.edition) || p.rules) === '2014' ? 16 : 17;
  return Math.max(+ws.ac || 0, (p.active || {}).Barkskin ? e : 0) + (+k.shieldAc || 0) + sktBuffSum(p.id).ac - sl;
}
// Where that isn't the number on the record: what it is now and why, for the
// boxes that are typed in (the tracker's, the party card's). Else null.
function sktAcNow(c){
  const n = sktAcOf(c); if (!c || typeof n !== 'number' || n === +c.ac) return null;
  const p = typeof state !== 'undefined' && state ? (state.party || []).find(x => x && x.id === c.id) : null, k = (state.combatants || []).find(x => x && x.id === c.id) || c;
  const why = [p && p.wildshape && p.wildshape.ac != null ? p.wildshape.name + ' form' : '', sktInState(k, 'Hasted') ? 'hasted +2' : '', sktInState(k, 'Slowed') ? 'slowed −2' : ''].filter(Boolean).join(', ');
  return { n, title: 'AC ' + n + (why ? ': ' + why : '') + ' (' + c.ac + ' without)' };
}
function sktFormWord(ws){ return ws && ws.poly ? 'Polymorph' : 'Wild Shape'; }
function sktWildStats(pc){
  const ws = pc && pc.wildshape; if (!ws || !ws.name) return null;
  const m = sktFindMonster(ws.slug, ws.source) || (typeof csMonster === 'function' ? csMonster(ws.name, ws.source) : null);
  const raw = m && (m._raw || m); if (!raw) return null;
  // Polymorph replaces every statistic: the beast's Intelligence, Wisdom and
  // Charisma too, and its saves and skills, none of the character's own.
  const poly = !!ws.poly;
  const F = Object.assign({ str: 'strength', dex: 'dexterity', con: 'constitution' }, poly ? { int: 'intelligence', wis: 'wisdom', cha: 'charisma' } : {}), own = pc.abilities || {};
  const md = v => Math.floor(((+v || 10) - 10) / 2), ab = Object.assign({}, own), shift = {};
  for (const k in F){ const v = +raw[F[k]]; if (v){ ab[k] = v; shift[k] = md(v) - md(own[k]); } }
  const SK = { acrobatics: 'Acrobatics', animal_handling: 'Animal Handling', arcana: 'Arcana', athletics: 'Athletics', deception: 'Deception',
    history: 'History', insight: 'Insight', intimidation: 'Intimidation', investigation: 'Investigation', medicine: 'Medicine', nature: 'Nature',
    perception: 'Perception', performance: 'Performance', persuasion: 'Persuasion', religion: 'Religion', sleight_of_hand: 'Sleight of Hand',
    stealth: 'Stealth', survival: 'Survival' };
  const SKAB = { acrobatics: 'dex', athletics: 'str', sleight_of_hand: 'dex', stealth: 'dex' };
  const SKPOLY = Object.assign({ animal_handling: 'wis', arcana: 'int', deception: 'cha', history: 'int', insight: 'wis', intimidation: 'cha', investigation: 'int', medicine: 'wis',
    nature: 'int', perception: 'wis', performance: 'cha', persuasion: 'cha', religion: 'int', survival: 'wis' }, SKAB);
  const block = n => { const x = (raw.proficiencies || []).find(q => q && q.proficiency && q.proficiency.name === n); return x ? +x.value || 0 : null; };
  const best = (v, n) => { const b = block(n); return b != null && b > v ? b : v; };
  const key = k => String(k).replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
  // (its size too: a dire wolf is Large — its token, a grapple, a shove)
  const size = Array.isArray(raw.size) ? raw.size[0] : raw.size;
  // and its speeds: a dire wolf runs 50 ft, a giant eagle flies 80 — only those
  // ({ walk: 50 }; a wolf has no fly)
  const speeds = {}, sp = raw.speed;
  if (sp && typeof sp === 'object') Object.keys(sp).forEach(k => { const v = parseInt(typeof sp[k] === 'object' && sp[k] ? sp[k].number : sp[k], 10); if (v >= 0 && /^(walk|fly|swim|climb|burrow)$/.test(k)) speeds[k] = v; });
  else if (sp != null){ const t = String(sp), w = /^\s*(\d+)/.exec(t); if (w) speeds.walk = +w[1]; t.replace(/\b(fly|swim|climb|burrow)\s+(\d+)/gi, (m, k, v) => { speeds[k.toLowerCase()] = +v; return m; }); }
  if (speeds.walk == null) speeds.walk = 0;
  return { name: ws.name, ab, size: size ? String(size) : '', speeds,
    senses: typeof sktParseSenses === 'function' ? sktParseSenses(raw.senses) : {},
    save: (k, v) => poly ? (block('Saving Throw: ' + String(k).toUpperCase()) ?? md(ab[k])) : best((+v || 0) + (shift[k] || 0), 'Saving Throw: ' + String(k).toUpperCase()),
    skill: (k, v) => { k = key(k); if (poly && SK[k]) return block('Skill: ' + SK[k]) ?? md(ab[SKPOLY[k]]); return SK[k] ? best((+v || 0) + (shift[SKAB[k]] || 0), 'Skill: ' + SK[k]) : (+v || 0); },
    init: v => poly ? md(ab.dex) : (+v || 0) + (shift.dex || 0) };
}

// ─── Monster attack parsing ─────────────────────────────────────────────────
// 5etools monster actions are free text, not structured damage. Everything the
// DM needs is in there — to-hit, average, dice, damage type — it just has to be
// read out of an English sentence. This turns one action into:
//
//   { name, toHit, save:{dc,ability,half}|null, parts:[{avg,dice,type}], alt:[…], altLabel }
//
// `parts` are ADDITIVE (a red dragon's bite is piercing *plus* fire, and the two
// must be applied separately or a fire-resistant target halves the wrong half).
// `alt` is an ALTERNATIVE — versatile weapons read "5 (1d8+1) slashing damage,
// or 6 (1d10+1) slashing damage if used with two hands", and taking both would
// double the hit. That exact mistake was made once already in the PDF importer.
//
// Returns [] for anything with no damage in it (Multiattack, Frightful
// Presence, and so on) so callers can just concat.

// The thirteen 5e damage types, in the alphabetical order every stat block
// and every resistance list uses. This was the same list written out four
// times — here as a regex, in party.js twice and in pdf-import.js — so the
// array is the source and the regex is built from it. A type that parses out
// of a stat block but is missing from a picker is exactly the drift that
// makes resistances silently not apply.
const SKT_DAMAGE_TYPES = ['acid','bludgeoning','cold','fire','force','lightning',
  'necrotic','piercing','poison','psychic','radiant','slashing','thunder'];

const SKT_DMG_TYPE_RE = new RegExp(SKT_DAMAGE_TYPES.join('|'));

// "19 (2d10 + 8) piercing damage" → {avg:19, dice:'2d10+8', type:'piercing'}
//
// Assembled from regex-literal .source rather than a quoted string: in a string
// every backslash has to be doubled, and a single missed pair turns \d into a
// literal "d" that still compiles and silently matches nothing.
//
// Built fresh per call, not hoisted — a shared /g/ regex carries lastIndex
// between calls, so one parse would resume midway through the next.
function _sktDamageRe(){
  return new RegExp(
    /(\d+)\s*\(([^)]*?)\)\s*/.source + '(' + SKT_DMG_TYPE_RE.source + ')' + /\s+damage/.source,
    'gi');
}

// When an extra damage on a hit comes only sometimes — the words right after
// it: "plus 7 (2d6) Necrotic damage if the commander is Bloodied", "…if the
// champion has more than half of its total hit points remaining", "…if the
// target is prone", "…if the grippli had advantage on the attack roll".
// About 60 attacks rolled it every hit. → { kind, label, cond? } or null:
// adv | selfAbove | selfHalf | tgtHalf | tgtHurt | tgtCond | other (the DM's).
function _sktPlusWhen(after){
  const m = /^\s*((?:if|while|when)\b[^.;—]*)/i.exec(String(after || ''));
  if (!m) return null;
  const label = m[1].replace(/,\s*$/, '').trim();
  const tc = /\bthe target (?:is|has the) (prone|frightened|grappled|restrained|poisoned|blinded|charmed|stunned|paralyzed|incapacitated|deafened)\b/i.exec(label);
  const kind = /\b(?:had|made with|has) advantage\b|\battack roll had advantage\b|\bwas made with advantage\b/i.test(label) ? 'adv'
    : /\bthe target is Bloodied\b|\bthe target (?:has|is at) half\b/i.test(label) ? 'tgtHalf'
    : /\bthe target (?:doesn't|does not) have all (?:of )?its hit points\b|\bthe target is missing any hit points\b/i.test(label) ? 'tgtHurt'
    : tc ? 'tgtCond'
    : /\bmore than half (?:of )?(?:its|his|her|their) (?:total )?hit points\b/i.test(label) ? 'selfAbove'
    : /\bis Bloodied\b|\bhalf (?:of )?its hit points or fewer\b/i.test(label) ? 'selfHalf'
    : 'other';
  return Object.assign({ kind, label }, tc ? { cond: tc[1].toLowerCase() } : {});
}
function _sktDamageClauses(segment){
  const out = [];
  const T = SKT_DMG_TYPE_RE.source;
  const push = (m, avg, dice, type) => {
    // A 2024 goblin's extra 1d4 "if the attack roll had Advantage", a Scout
    // Captain's 3d6: only on such a roll.
    const after = segment.slice(m.index + m[0].length, m.index + m[0].length + 60);
    out.push({
      avg,
      // "2d10 + 8" → "2d10+8"; "1d12 + 4 plus 1d8" (an Orc War Chief) → "1d12+4+1d8".
      dice: String(dice).replace(/\s*plus\s*/gi, '+').replace(/\s+/g, ''),
      type: String(type || '').toLowerCase(),
      at: m.index, end: m.index + m[0].length,
      ifAdv: /^\s*if the attack (?:roll )?(?:had|was made with) advantage/i.test(after) || undefined,
    });
  };
  const free = (a, b) => !out.some(o => a < o.end && b > o.at);
  let m;
  // "19 (2d10 + 8) piercing damage", and "14 (4d6) Cold, Necrotic, Poison, or
  // Psychic damage (horror's choice)" — the first type named.
  const re = new RegExp('(\\d+)\\s*\\(([^)]*?)\\)\\s*((?:' + T + ')(?:\\s*,?\\s*(?:or\\s+)?(?:' + T + '))*)\\s+damage', 'gi');
  while ((m = re.exec(segment))) push(m, parseInt(m[1]), m[2], (new RegExp(T, 'i').exec(m[3]) || [''])[0]);
  // Dice with no average in front: a summoned spirit's "1d8 + 4 +
  // summonSpellLevel Piercing damage" (worked out for the casting by
  // sktSummonDice), and the "+ 1d6 force damage" after it.
  const reSum = new RegExp('(\\d+d\\d+(?:\\s*[+-]\\s*(?:\\d+|summon(?:Spell|Class)Level)(?![d\\w]))*)\\s+(' + T + ')\\s+damage', 'gi');
  while ((m = reSum.exec(segment))) if (free(m.index, m.index + m[0].length)) push(m, _sktDiceAvg(String(m[1]).replace(/summon(?:Spell|Class)Level/gi, '0')), m[1], m[2]);
  // Dice and no type: a draconic spirit's "2d6 damage of a type this spirit
  // has Resistance to".
  const reBare = /(\d+d\d+(?:\s*[+-]\s*(?:\d+|summon(?:Spell|Class)Level)(?![d\w]))*)\s+damage\b/gi;
  while ((m = reBare.exec(segment))) if (free(m.index, m.index + m[0].length) && !/\)\s*$/.test(segment.slice(0, m.index))) push(m, _sktDiceAvg(String(m[1]).replace(/summon(?:Spell|Class)Level/gi, '0')), m[1], '');
  // A flat number: a marut's "Hit: 60 force damage", a tiny griffon's "1 piercing damage".
  const reFlat = new RegExp('(?:^|[^\\w)(+])(\\d+)\\s+(' + T + ')\\s+damage', 'gi');
  while ((m = reFlat.exec(segment))) if (free(m.index, m.index + m[0].length)) push(m, parseInt(m[1]), m[1], m[2]);
  // Not damage that comes later, each turn: "and takes 5 (1d4 + 3)
  // bludgeoning damage at the start of each of Miros's turns" (the grapple's,
  // _sktGrappleDot), an ice spider's web's "1 cold damage at the start of
  // each of its turns". It was added to the hit, or was the whole of it.
  return out.filter(o => !/^\s*at the (?:start|end) of each of\b/i.test(segment.slice(o.end, o.end + 40))).sort((a, b) => a.at - b.at);
}

// Cut a description down to just the clause that carries the damage. Riders
// live in later sentences — the Fire Elemental's touch sets the target alight
// for "5 (1d10) fire damage" a sentence later, and a global scan would add that
// to the hit. Stop at the first sentence break.
function _sktDamageSegment(text, fromIdx){
  const rest = text.slice(fromIdx);
  const stop = rest.search(/\.\s|\.$/);
  return stop === -1 ? rest : rest.slice(0, stop);
}

// Walk sentences forward from `fromIdx` and return the first one that actually
// carries damage. Save wording varies far more than attack wording — the
// damage may sit in the same sentence ("saving throw, taking 63 (18d6) fire
// damage") or the next one ("saving throw. On a failed save, it takes 22
// (4d10) psychic damage") — and requiring one phrasing missed 678 actions.
// Bounded to a few sentences so a long paragraph can't donate unrelated
// damage numbers to an attack.
// What a failed save does, in the stat block's words, short: "On a failed
// save, a target can't use reactions, its speed is halved…", "…saving throw
// or be possessed by the ghost", 2024's "wis DC 13, one creature. The target
// has Disadvantage…" (the sentence after the save's). Null for none.
function _sktFailText(desc, saveAt){
  const s = String(desc || '').slice(Math.max(0, saveAt)).replace(/\s+/g, ' ');
  let m = /\bOn a fail(?:ed save|ure),?\s+([^.]+)\./i.exec(s) || /\bFailure:\s*([^.]+)\./i.exec(s)
       || /saving throw(?: against this magic)?,? or ([^.;]+)[.;]/i.exec(s);
  if (!m && /^(?:str|dex|con|int|wis|cha)\s+DC\s+\d+,[^.]*\.\s+([^.]+)\./i.test(s)) m = /^(?:str|dex|con|int|wis|cha)\s+DC\s+\d+,[^.]*\.\s+([^.]+)\./i.exec(s);
  // (not "…saving throw, or half as much damage on a successful one": a
  // damage save whose damage didn't read)
  if (!m || /^(?:or\s+)?half\b/i.test(m[1].trim())) return null;
  let t = m[1].trim();
  if (t.length > 140) t = t.slice(0, 137).replace(/\s\S*$/, '') + '…';
  return t.charAt(0).toUpperCase() + t.slice(1);
}
function _sktFirstDamageSentence(text, fromIdx){
  const rest = text.slice(fromIdx);
  const sentences = rest.split(/(?<=\.)\s+/);
  for (let i = 0; i < Math.min(sentences.length, 3); i++){
    // Not damage that comes later, each turn ("takes 21 (6d6) Acid damage at
    // the start of each of the behir's turns" — a swallowed creature's).
    if (/\bswallowed\b/i.test(sentences[i]) && /\bat the (?:start|end) of each of\b/i.test(sentences[i])) continue;
    if (_sktDamageClauses(sentences[i]).length) return sentences[i];
  }
  return '';
}

// Who a monster's heal is for is whoever its clause's first words name:
// "The target magically regains", "The war priest or one creature of its
// choice…" — but "If the aboleth has at least one creature Charmed or
// Grappled, it uses Consume Memories and regains" is the aboleth (the clause
// after the last comma starts "it"), and "In response to another creature
// dealing damage to the nilbog, the nilbog … regains" the nilbog.
function _sktHealsOther(desc, at){
  const lead = desc.slice(desc.lastIndexOf('.', at) + 1, at);
  const clause = lead.split(/[,;]/).map(x => x.trim()).filter(Boolean).pop() || '';
  return /\b(?:target|another|creature|ally|allies|one|each|any|that)\b/i.test(clause.split(/\s+/).slice(0, 4).join(' '))
    || /^[^,]{0,40}?\bor (?:one|another|an?) (?:other )?(?:creature|ally|target)\b/i.test(clause);
}
function sktParseMonsterAttack(action){
  // Recharge lives in the action NAME. The data loader renders it to
  // "(Recharge 5–6)" now; older cached indexes may still hold the raw
  // "{@recharge 5}". Pull it off the name either way and hand it back as its
  // own field so the runner can show it as a chip instead of a long title.
  const rawName = String((action && action.name) || '');
  // Only a d6 recharge: "(Recharges after a Short or Long Rest)" read as
  // one too, and came back on a 6 every round.
  const rechM = rawName.match(/\(Recharge\s+(\d[^)]*)\)/i) || rawName.match(/\{@recharge\s*([^}]*)\}/i);
  let recharge = null;
  if (rechM){
    const v = (rechM[1] || '').trim();
    recharge = v ? (/–|-/.test(v) ? v : v + '–6') : '6';
  }
  // Uses that don't come back in a fight: "(3/Day)", "(1/Day, or 2/Day in
  // Lair)", "(Recharges after a Short or Long Rest)" — once.
  const dayM = rawName.match(/\((\d+)\/Day\b[^)]*\)/i);
  const uses = dayM ? +dayM[1] : /\(Recharges\b[^)]*\)/i.test(rawName) ? 1 : 0;
  const name = rawName
    .replace(/\s*\(Recharges?\b[^)]*\)/gi, '')
    .replace(/\s*\{@recharge[^}]*\}/gi, '')
    .replace(/\s*\(\d+\/Day\b[^)]*\)/gi, '')
    .trim();
  // Without the entry parser's bold/italic markers (sktPlainEntries): "•
  // \x041: Paralyzing Ray\x04" hid every ray of a beholder zombie's table.
  const desc = String((action && action.desc) || '').replace(/[\x01-\x07]/g, '');
  if (!desc) return null;

  // Save-based, in either of the two house styles the dataset mixes:
  //   2014 — "…must make a DC 21 Dexterity saving throw, taking 63 (18d6)
  //          fire damage on a failed save, or half as much on a success."
  //   2024 — "dex DC 11, each creature in a 5-foot Emanation.  7 (2d6) Fire
  //          damage.  Half damage." (abbreviated ability, no "saving throw")
  // Anchoring on the save and then taking the first sentence that carries
  // damage covers both; requiring the literal word "taking" covered neither
  // reliably and missed 880 actions between them.
  const ABIL = {str:'Strength', dex:'Dexterity', con:'Constitution',
                int:'Intelligence', wis:'Wisdom', cha:'Charisma'};
  let saveDc = null, saveAbility = null, saveAt = -1;
  // "…or Dexterity" covers "a DC 16 Strength or Dexterity saving throw
  // (target's choice)" — the Bulette's Deadly Leap, which failed to parse at
  // all because the ability was followed by another ability instead of by
  // "saving throw".
  const save2014 = desc.match(/DC\s*(\d+)\s+(\w+)(?:\s+or\s+\w+)?\s+saving throw/i);
  const save2024 = desc.match(/(?:^|[\s(])(str|dex|con|int|wis|cha)\s+DC\s*(\d+)/i);
  // Whichever comes first: a behir's Swallow is "dex DC 18, …" and only later
  // mentions the behir's own "DC 14 Constitution saving throw" to regurgitate.
  const first24 = save2024 && (!save2014 || save2024.index < save2014.index);
  if (save2014 && !first24){
    saveDc = parseInt(save2014[1]); saveAbility = save2014[2]; saveAt = save2014.index;
  } else if (save2024){
    saveDc = parseInt(save2024[2]);
    saveAbility = ABIL[save2024[1].toLowerCase()] || save2024[1];
    saveAt = save2024.index;
  }
  // An attack whose hit then calls for a save — the Assassin's shortsword,
  // a giant spider's bite: "+6 to hit … Hit: 6 (1d6 + 3) piercing damage, and
  // the target must make a DC 15 Constitution saving throw, taking 24 (7d6)
  // poison damage". It read as the save alone: no attack roll, no piercing.
  // It's an attack, and the save is a rider on it.
  // A summoned spirit's save at the caster's DC: "dex DC equals your spell
  // save DC" (2024), "a Dexterity saving throw against your spell save DC"
  // ('@spell', set from the casting when it's rolled).
  if (saveDc == null){
    const s24 = /\b(str|dex|con|int|wis|cha)\s+DC\s+equals\s+your\s+spell\s+save\s+DC/i.exec(desc);
    const s14 = /\b(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)\s+saving throw against your spell save DC/i.exec(desc);
    if (s24){ saveDc = '@spell'; saveAbility = ABIL[s24[1].toLowerCase()]; saveAt = s24.index; }
    else if (s14){ saveDc = '@spell'; saveAbility = s14[1]; saveAt = s14.index; }
  }
  const hitAt = desc.search(/\bHit:/i);
  const attackFirst = hitAt >= 0 && (saveAt < 0 || hitAt < saveAt)
    && /([+-]\s*\d+)\s+to hit|\bAttack(?: Roll)?:\s*[+-]\s*\d+|\bautomatic hit\b|your spell attack modifier/i.test(desc.slice(0, hitAt));
  // A beholder's Eye Rays: a d10 table of rays, each its own save and damage.
  // (2014's: "shoots three of the following magical eye rays at random", "1."
  // not "1:" — it had its first ray only, whichever was meant)
  const shots = /\bshoots (?:up to )?(one|two|three|four) of the following magical (?:eye )?rays\b/i.exec(desc);
  const rays = (shots || /roll\s+1d(\d+)/i.test(desc)) && /•[\s\x04]*\d+\s*[:.]/.test(desc) ? _sktRayTable(desc) : null;
  if (rays && rays.length){
    const first = rays.find(r => r.parts.length) || rays[0];
    return { name, recharge, uses, toHit: null, save: first.dc ? { dc: first.dc, ability: first.ability, half: first.half } : null,
             parts: first.parts, alt: null, altLabel: '', rays, shots: shots ? { one: 1, two: 2, three: 3, four: 4 }[shots[1].toLowerCase()] : 1, rayDie: shots ? rays.length : +(/roll\s+1d(\d+)/i.exec(desc)[1]) };
  }
  if (saveDc != null && !attackFirst){
    const seg = _sktFirstDamageSentence(desc, saveAt);
    const parts = _sktDamageClauses(seg);
    // What a failed save inflicts besides damage: a dragon's Frightful
    // Presence (frightened, and nothing else), a mind flayer's Mind Blast
    // (stunned), a Wing Attack (prone).
    const cond = typeof sktSaveCondition === 'function' ? sktSaveCondition(desc, saveAt) : null;
    // (a condition alone makes it a save action only when nothing rolls to hit
    // first: a green dragon's Lashing Root attacks, +7, and THEN calls for the save)
    // "…or drop to 0 hit points" (a sea hag's Death Glare, a demilich's Howl,
    // a banshee's Wail): a failure is the creature's hit points, all of them —
    // and any damage named is then the success's ("On a successful save, a
    // creature takes 10 (3d6) psychic damage"). It read as the damage on a
    // failure, or as no save at all.
    const drop0 = /\b(?:or|On a fail(?:ed save|ure),?[^.]*?)\s+(?:the target |it |a creature |the creature )?drops? to 0 hit points/i.test(desc.slice(saveAt));
    if (parts.length || drop0 || (cond && !/\bto hit\b|\battack roll\b/i.test(desc.slice(0, saveAt)))){
      return {
        name, recharge, uses, toHit: null,
        save: { dc: saveDc, ability: saveAbility, ...(drop0 ? { drop0: true, onSuccess: parts.length > 0 } : {}),
                // "half as much damage" (2014), "Half damage." (2024), and
        // "takes only half the damage" (the Bulette, among others). Missing a
        // phrasing here silently drops the Saved ½ button, so the DM applies
        // the full amount to a creature that made its save.
        half: parts.length > 0 && /half as much|half damage|half the (?:[a-z]+ )?damage/i.test(desc) },
        parts: parts.map(p => ({avg:p.avg, dice:p.dice, type:p.type, ifAdv:p.ifAdv})),
        ..._sktThrown(desc, parts),
        alt: null, altLabel: '',
        ...(cond ? { cond, effect: parts.length ? '' : sktCondText(cond) } : {}),
      };
    }
    // A save with no damage and no condition to put on — a stone golem's
    // Slow, a ghost's Possession, a babau's Weakening Gaze: still a save to
    // run, what a failure does said for the DM to apply. They had no row.
    const fail = _sktFailText(desc, saveAt);
    if (fail && !/\bto hit\b|\battack roll\b/i.test(desc.slice(0, saveAt)))
      return { name, recharge, uses, toHit: null, save: { dc: saveDc, ability: saveAbility, half: false }, parts: [], alt: null, altLabel: '', effect: fail };
  }

  // Area damage with no save and no attack roll — "Maegera exhales a
  // billowing cloud… Each creature in the area takes 11 (2d10) fire damage."
  // Nothing to anchor on, so this needs a trigger phrase rather than "any
  // damage in the text": that looser rule would also scoop up per-turn
  // ongoing damage (a Rug of Smothering's "at the start of each of the
  // target's turns, the target takes 10 (2d6+3)") and bill it as a hit.
  // Requiring "each creature in/within … takes" separates the two — the
  // ongoing cases say "the target takes" or "it takes".
  const areaM = desc.match(/each creature (?:in|within)[^.]{0,80}?\btakes\b/i);
  if (areaM && !attackFirst){
    const parts = _sktDamageClauses(_sktDamageSegment(desc, areaM.index));
    if (parts.length){
      // No roll at all: it lands (it rolled a d20 against AC).
      return {
        name, recharge, uses, toHit: 'auto', save: null,
        parts: parts.map(p => ({avg:p.avg, dice:p.dice, type:p.type, ifAdv:p.ifAdv})),
        alt: null, altLabel: '',
      };
    }
  }
  // Damage that just lands on a creature, no roll and no save: "One creature
  // Charmed by the aboleth takes 10 (3d6) psychic damage", "Each creature
  // Restrained by Arasta's Web of Hair takes 18 (4d8)", "The target takes 35
  // (4d12 + 9)", "slams a Grappled target …, dealing 13 (3d8) bludgeoning
  // damage to it". Not damage over time ("a creature that starts its turn
  // there takes…") — that is the trigger's, not the action's.
  // An attack told in prose: "can make a melee spell attack (+4 to hit) …
  // On a hit, the target takes 6 (1d8 + 2) force damage" (a choldrith's
  // Spectral Dagger) — an attack roll, not damage that just lands.
  // ("It has a +7 bonus to hit and deals 10 (3d6) bludgeoning damage on a
  // hit" — a green dragon's lair root.)
  const proseHit = desc.search(/\bHit:/i) === -1 && /([+-]\d+)\s+(?:bonus\s+)?to hit\b/i.exec(desc);
  if (proseHit){
    // …or the same sentence as the bonus goes on to say what it deals.
    const after = desc.slice(proseHit.index), dealM = /^[^.]*?\b(?:deals?|dealing)\s+\d+\s*\(\d*d\d+/i.exec(after);
    const onHit = /\bon a hit\b[^.]*?\b(?:takes|deals?|dealing)\s+\d+\s*\(\d*d\d+/i.exec(desc)
      || (dealM ? { index: proseHit.index + after.search(/\b(?:deals?|dealing)\s+\d+\s*\(\d*d\d+/i) } : null);
    const parts = onHit ? _sktDamageClauses(_sktDamageSegment(desc, onHit.index)) : [];
    if (parts.length) return {
      name, recharge, uses, toHit: proseHit[1].replace(/\s+/g, ''), save: null,
      parts: parts.map(p => ({avg:p.avg, dice:p.dice, type:p.type, ifAdv:p.ifAdv})),
      alt: null, altLabel: '', ranged: /\branged\b/i.test(desc.slice(0, proseHit.index)),
    };
  }
  if (saveDc == null && desc.search(/\bHit:/i) === -1 && !proseHit){
    const re = /\b(?:one creature|each creature|each target|the target)\b[^.]{0,100}?\btakes\s+\d+\s*\(\d*d\d+|\b(?:dealing|deals)\s+\d+\s*\(\d*d\d+/ig;
    let am;
    while ((am = re.exec(desc))){
      const from = desc.lastIndexOf('.', am.index) + 1, to = desc.indexOf('.', am.index + am[0].length);
      const sentence = desc.slice(from, to < 0 ? undefined : to);
      // (nor what a trigger deals — "each time the target is struck…, the
      // attacker takes", "when she hits" — nor damage to a ship)
      if (/\bstarts?\b|\b(?:start|end)\s+of\b|\beach of\b|\bturns?\b|\benters?\b|\bfor the first time\b|\bif\b|\beach time\b|\bwhen(?:ever)?\b|\bship\b/i.test(sentence)) continue;
      const parts = _sktDamageClauses(_sktDamageSegment(desc, am.index));
      if (parts.length) return {
        name, recharge, uses, toHit: 'auto', save: null, autoDmg: true,
        parts: parts.map(p => ({avg:p.avg, dice:p.dice, type:p.type, ifAdv:p.ifAdv})),
        alt: null, altLabel: '',
      };
    }
  }

  // Healing: "The target magically regains 20 (4d8 + 2) hit points" (a
  // deva's Healing Touch), "The unicorn magically regains 11 (2d8 + 2) hit
  // points" (its own). A row to heal with — it had none.
  if (saveDc == null && desc.search(/\bHit:/i) === -1){
    const hm = /\b(?:regains?|restores?)\s+(\d+)\s*\((\d*d\d+(?:\s*[+-]\s*\d+)?)\)\s+hit points/i.exec(desc);
    if (hm){
      const other = _sktHealsOther(desc, hm.index);
      return { name, recharge, uses, toHit: null, save: null, parts: [], alt: null, altLabel: '',
               heal: { dice: hm[2].replace(/\s+/g, ''), avg: +hm[1], self: !other },
               effect: 'regains ' + hm[1] + ' (' + hm[2].replace(/\s+/g, ' ') + ') hit points' + (other ? '' : ' — itself') };
    }
    // A roper's Reel: "pulls each creature grappled by it up to 25 feet
    // straight toward it" (an ettercap's, one that's Restrained by its web; a
    // clockwork's harpoon). Nothing to roll: a row that does it.
    const rl = /\bpulls? (each|one|the) (?:creature|target)[^.]*?\b(grappled|restrained) by\b[^.]*?\bup to (\d+) (?:feet|ft\.?) (?:straight )?(?:toward|closer)/i.exec(desc);
    if (rl) return { name, recharge, uses, toHit: null, save: null, parts: [], alt: null, altLabel: '',
                     heal: { self: true, reel: { ft: +rl[3], cond: rl[2].toLowerCase(), one: !/^each$/i.test(rl[1]) } },
                     effect: 'pulls ' + (/^each$/i.test(rl[1]) ? 'everyone' : 'one') + ' ' + rl[2].toLowerCase() + ' by it up to ' + rl[3] + ' ft closer' };
    // Temporary hit points: a 2024 frost giant's War Cry ("The giant or one
    // creature of its choice that can see or hear it gains 16 (2d10 + 5)
    // Temporary Hit Points and has Advantage on attack rolls…"). Its rest
    // (the advantage) said in its effect, for the DM.
    const tm = /\bgains?\s+(\d+)\s*\((\d*d\d+(?:\s*[+-]\s*\d+)?)\)\s+temporary hit points/i.exec(desc);
    if (tm){
      const other = _sktHealsOther(desc, tm.index);
      const rest = (/^\s*(?:and|,)\s+([^.]+)/i.exec(desc.slice(tm.index + tm[0].length)) || [])[1];
      return { name, recharge, uses, toHit: null, save: null, parts: [], alt: null, altLabel: '',
               heal: { dice: tm[2].replace(/\s+/g, ''), avg: +tm[1], self: !other, temp: true },
               effect: tm[1] + ' (' + tm[2].replace(/\s+/g, ' ') + ') temporary hit points' + (other ? '' : ' — itself') + (rest ? '; ' + rest.trim() : '') };
    }
  }
  // Attack: "…: +14 to hit, … Hit: 19 (2d10 + 8) piercing damage plus 7 (2d6)
  // fire damage."
  const hitIdx = desc.search(/\bHit:/i);
  if (hitIdx === -1) return null;
  // The hit's damage stops where a save begins; what the save deals is the rider.
  const riderAt = saveDc != null && saveAt > hitIdx ? saveAt : -1;
  const seg = _sktDamageSegment(desc, hitIdx).slice(0, riderAt > 0 ? riderAt - hitIdx : undefined);
  const clauses = _sktDamageClauses(seg);
  // Damage with no type: "Hit: 10 (1d8 + 6)." (a dread doppelganger), "Hit:
  // 7 (2d6) damage. Roll 1d4 to determine the damage type".
  if (!clauses.length){
    const tl = /\bHit:\s*(\d+)\s*\(([^)]*?\d+d\d+[^)]*?)\)/i.exec(seg);
    // (not "Hit: 2 (1d4) fire damage at the start of each of the target's
    // turns" — a duergar alchemist's fire, which deals nothing on the hit)
    if (tl && !/^\s*[a-z]*\s*damage at the (?:start|end) of each of\b/i.test(seg.slice(tl.index + tl[0].length))) clauses.push({ avg: parseInt(tl[1], 10), dice: tl[2].replace(/\s+/g, ''), type: '', at: tl.index });
  }
  // "+14 to hit" (2014), "Melee Attack Roll: +7," (2024), a marut's "automatic
  // hit", a summoned spirit's "Bonus equals your spell attack modifier" (the
  // caster's, given when it was summoned: '@spell').
  const toHitM = desc.match(/([+-]\s*\d+)\s+to hit/i)
              || desc.match(/\bAttack(?: Roll)?:\s*([+-]\s*\d+)/i);
  const toHit = toHitM ? toHitM[1].replace(/\s+/g, '')
    : /\bautomatic hit\b/i.test(desc.slice(0, hitIdx)) ? 'auto'
    : /your spell attack modifier/i.test(desc.slice(0, hitIdx)) ? '@spell' : null;
  // A hit that deals nothing itself ("Hit: the target must make a DC 13
  // Constitution saving throw, taking 9 (2d8) poison damage"): the save is it.
  if (!clauses.length && riderAt > 0) return sktParseMonsterAttack(Object.assign({}, action, { desc: desc.slice(riderAt) }));
  // A hit that does something but no damage — a roper's tendril grapples, a
  // web strand restrains. Still an attack to roll; what it does is the text.
  if (!clauses.length){
    if (!toHit) return null;
    return { name, recharge, uses, toHit, save: null, parts: [], alt: null, altLabel: '', rider: null,
             ranged: /^\s*Ranged\b/i.test(desc), effect: desc.slice(hitIdx + 4).trim().split(/(?<=\.)\s/)[0].slice(0, 160) };
  }
  const riderParts = riderAt > 0 ? _sktDamageClauses(_sktDamageSegment(desc, riderAt)) : [];
  const rider = riderParts.length ? { dc: saveDc, ability: saveAbility,
    half: /half as much|half damage|half the (?:[a-z]+ )?damage/i.test(desc.slice(riderAt)),
    parts: riderParts.map(p => ({ avg: p.avg, dice: p.dice, type: p.type })) } : null;

  // Split additive from alternative by the connector in front of each clause.
  // Anything introduced by "or" is a different way to make the SAME attack.
  const parts = [], alt = [];
  let altLabel = '';
  clauses.forEach((c, i) => {
    if (i === 0){ parts.push(c); return; }
    const between = seg.slice(clauses[i-1].at, c.at);
    // (a druid's quarterstaff: "3 (1d6) bludgeoning damage, 4 (1d8) bludgeoning
    // damage if wielded with two hands, or 6 (1d8 + 2) … with Shillelagh" —
    // the comma was a "plus", and the staff hit for 1d6 + 1d8)
    const listed = !/\b(?:plus|and)\b/i.test(between) && /,\s*$/.test(between) && c.type === parts[0].type;
    if (/\bor\b/i.test(between) || listed){
      alt.push(c);
      const tail = seg.slice(c.at).match(/damage\s+(if [^,.]*)/i);
      if (tail && !altLabel) altLabel = tail[1].trim();
    } else if (alt.length && parts.some(p => p.type === c.type)
               && !/^\s*(?:if|while|when|with|in)\b/i.test(seg.slice(alt[alt.length - 1].end, alt[alt.length - 1].end + 12))){
      // The other way's own "plus": "9 (1d10 + 4) bludgeoning damage plus 5
      // (1d10) psychic damage, or 15 (2d10 + 4) bludgeoning damage plus 5
      // (1d10) psychic damage while enlarged" rolled the psychic twice (13
      // attacks; Zariel's 8d8 fire), and a blistercoil weird's "…plus 14
      // (4d6) fire damage if the weird is Large or bigger" on every hit. (Not
      // when the other way named its own: Gunvald's "or 10 (1d10 + 5) slashing
      // damage when used with two hands, plus 6 (1d12) slashing damage if
      // Gunvald uses Menacing Blows" is an extra either way.)
      alt.push(c);
    } else {
      // "plus", "and" — and only sometimes: "plus 7 (2d6) Necrotic damage if
      // the commander is Bloodied", "…if the target is prone" (_sktPlusWhen)
      const w = _sktPlusWhen(seg.slice(c.end, c.end + 160));
      if (w && w.kind === 'adv') c.ifAdv = true; else if (w) c.when = w;
      parts.push(c);
    }
  });

  return {
    name, recharge, uses,
    toHit,
    ranged: /^\s*Ranged\b/i.test(desc),
    save: null,
    parts: parts.map(p => Object.assign({avg:p.avg, dice:p.dice, type:p.type, ifAdv:p.ifAdv}, p.when ? { when: p.when } : {})),
    alt: alt.length ? alt.map(p => ({avg:p.avg, dice:p.dice, type:p.type, ifAdv:p.ifAdv})) : null,
    altLabel: altLabel || (alt.length ? 'alternate' : ''),
    rider,
  };
}

// A condition the HIT inflicts: "must succeed on a DC 11 Strength saving
// throw or be knocked prone" (a wolf), "the target is grappled (escape DC
// 16)" (a constrictor), 2024's "it has the Prone condition". 704 attacks in
// the bestiary do this, and a hit applied the damage and nothing else.
//   → { cond, dc?, ability?, escape?, also?, when? } or null
// `when` is the sentence's condition ("the target is a Medium or smaller
// creature"); `also` what lasts while the grapple does ("Until this grapple
// ends, the target is restrained"). A condition the sentence only TESTS for
// ("If the target is prone, …") is not one it inflicts.
const SKT_HIT_CONDS = 'blinded|charmed|deafened|frightened|grappled|incapacitated|paralyzed|petrified|poisoned|prone|restrained|stunned|unconscious';
// Damage a grapple deals each turn, while it lasts: "takes 10 (2d6 + 3)
// slashing damage at the start of each of the gaj's turns" (`whose`:
// 'source', on the grappler's turns) or "…of its turns" ('target'). Only
// what ends with the grapple ("until the grapple ends", "Until this grapple
// ends", or a rug of smothering's "In addition, at the start of each of the
// target's turns, the target takes 10 (2d6 + 3) bludgeoning damage" after
// its grapple). Two at once: a trapper's "17 (4d6 + 3) bludgeoning damage
// plus 3 (1d6) acid damage". → { parts: [{ avg, dice, type }], whose } or null.
function _sktGrappleDot(text){
  const s = String(text || '');
  const T = '(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)';
  // (or flat: a needle lord's "takes 11 piercing damage")
  const D = '(\\d+)(?: \\((\\d*d\\d+(?:\\s*[+−-]\\s*\\d+)?)\\))? ' + T + ' damage';
  const W = '(its|the target[\'’]s|[^.,]+?[\'’]s) turns?\\b';
  let m = new RegExp('\\btakes ' + D + '(?: plus ' + D + ')? at the start of each of ' + W, 'i').exec(s), whose, at;
  if (m){ whose = m[7]; at = 1; }
  else if ((m = new RegExp('\\bat the start of each of ' + W + ',? (?:the target|it|the creature|each (?:target|creature) grappled by it) takes ' + D + '(?: plus ' + D + ')?', 'i').exec(s))){ whose = m[1]; at = 2; }
  else return null;
  // (ends with the grapple: said so, or said of a grapple's target)
  if (!/\buntil (?:this|the) grapple ends\b|\bgrappled\b|\bgrapple\b/i.test(s)) return null;
  const parts = [];
  for (let k = at; k + 2 < m.length && k <= at + 3; k += 3) if (m[k] != null) parts.push({ avg: +m[k], dice: String(m[k + 1] || m[k]).replace(/\s+/g, '').replace(/−/g, '-'), type: m[k + 2].toLowerCase() });
  if (!parts.length) return null;
  return { parts, whose: /^(its|the target)/i.test(whose) ? 'target' : 'source' };
}
// Damage a condition deals each turn, while it lasts: a vrock's spores
// ("become Poisoned. While Poisoned in this way, a target takes 5 (1d10)
// poison damage at the start of each of its turns"), an ice spider's web
// ("The target is Restrained by webbing, and takes 1 cold damage at the start
// of each of its turns"), a star spawn larva mage's worms ("…be Blinded and
// Restrained by masses of swarming worms. The affected creature takes 22
// (5d8) necrotic damage at the start of each of the mage's turns"). The
// sentence names the condition, or is the one right after it and speaks of
// its target. Not a swallow's or an engulf's (that's being inside it).
// `sentences` start at the condition's. → { parts, whose, cond } or null.
// A save-disadvantage tag a hit left ("Disadvantage on INT saves", "…on all
// saves"): whether it applies to a save of `ab` ('int'), and its name.
function sktSaveDisOf(conds, ab){
  const a = String(ab || '').slice(0, 3).toLowerCase();
  return (conds || []).map(String).find(x => { const m = /^Disadvantage on (STR|DEX|CON|INT|WIS|CHA|all) saves$/i.exec(x); return !!m && (/^all$/i.test(m[1]) || m[1].toLowerCase() === a); }) || '';
}
function _sktCondDot(sentences, cond){
  if (!cond || /^grappled$/i.test(cond)) return null;
  const T = '(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)';
  const D = '(\\d+)(?: \\((\\d*d\\d+(?:\\s*[+−-]\\s*\\d+)?)\\))? ' + T + ' damage';
  const re = new RegExp('\\btakes? ' + D + '(?: (?:plus|and) ' + D + ')? at the start of each of (its|the target[\'’]s|[^.,]+?[\'’]s) turns?\\b', 'i');
  for (let k = 0; k < Math.min(sentences.length, 4); k++){
    const sen = String(sentences[k] || '');
    if (/\b(?:swallow|engulf)/i.test(sen)) return null;
    const m = re.exec(sen); if (!m) continue;
    if (!(new RegExp('\\b' + cond + '\\b', 'i').test(sen) || (k === 1 && /^(?:The affected creature|The target|It)\b/i.test(sen)))) return null;
    const parts = [];
    for (let j = 1; j <= 4; j += 3) if (m[j] != null) parts.push({ avg: +m[j], dice: String(m[j + 1] || m[j]).replace(/\s+/g, '').replace(/−/g, '-'), type: m[j + 2].toLowerCase() });
    return { parts, whose: /^(its|the target)/i.test(m[7]) ? 'target' : 'source', cond };
  }
  return null;
}
// A score lowered for a while: "the target's Strength score is reduced by 1d4"
// (a shadow), "its Charisma score is reduced by 1d6" on a failed save (a
// breath drinker). → { ab:'str', dice, type: needs that damage dealt }, null
const SKT_SCORE_NAME = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
function sktScoreLossOf(text){
  const t = String(text || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1');
  const m = /\b(?:the target['’]s|its) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)(?: score)? (?:is reduced|decreases) by (?:\d+ \()?(\d+(?:d\d+)?)\)?/i.exec(t);
  if (!m || /\bafter each hour\b/i.test(t)) return null;
  const im = /\bunless the target (?:is immune|has immunity) to (\w+) damage\b/i.exec(t);
  return { ab: m[1].slice(0, 3).toLowerCase(), dice: m[2], ...(im ? { type: im[1].toLowerCase() } : {}) };
}
// What's lowered now: [{ ab, n, text }]
function sktScoreLosses(r){
  const l = (r && r.scoreLoss) || {};
  return Object.keys(SKT_SCORE_NAME).filter(k => +l[k] > 0).map(k => ({ ab: k, n: +l[k], text: SKT_SCORE_NAME[k] + ' −' + l[k] }));
}
function sktOnHitCondition(desc){
  const s = String(desc || '');
  const at = s.search(/\bHit:/i); if (at < 0) return null;
  const sentences = s.slice(at + 4).split(/(?<=\.)\s+/);
  const cap = w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  const AB = { strength: 'STR', dexterity: 'DEX', constitution: 'CON', intelligence: 'INT', wisdom: 'WIS', charisma: 'CHA' };
  // (an otyugh's, a death dog's bite: "saving throw against disease or become poisoned")
  const saveRe = new RegExp('\\bDC (\\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw(?: against [^,.]{1,30}?)? or (?:be |become |fall |is |have the |have )?(?:knocked )?(' + SKT_HIT_CONDS + ')\\b', 'i');
  // A wight's Life Drain: "DC 13 Constitution saving throw or its hit point
  // maximum is reduced by an amount equal to the damage taken"; a vampire's
  // bite, with no save: "the target's hit point maximum is reduced by an
  // amount equal to the necrotic damage taken".
  const drainRe = /\b(?:DC (\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw,? or (?:have )?|(?:the target['’]s|its) )(?:its )?hit point maximum (?:is )?(?:reduced|decreases?) by an amount equal to the (?:(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder) )?damage (?:taken|dealt)/i;
  const flatRe = new RegExp('\\b(?:the target|it|the creature) (?:is|has the) (?:also )?(?:knocked )?(' + SKT_HIT_CONDS + ')\\b(?: condition)?(?:[^.(]*?\\(escape DC (\\d+)\\))?', 'i');
  const alsoRe = new RegExp('\\buntil (?:this|the) grapple ends, the (?:target|creature) (?:is|has the) (' + SKT_HIT_CONDS + ')\\b', 'i');
  const alsoAfterRe = new RegExp('\\bthe (?:target|creature) (?:is|has the) (' + SKT_HIT_CONDS + ')\\b(?: condition)? until (?:this|the) grapple ends', 'i');
  // (an otyugh's tentacle: "it is grappled (escape DC 13) and restrained until
  // the grapple ends" — a greatwyrm's claw, a canoloth's tongue: 23 of them)
  const alsoAndRe = new RegExp('\\band (?:is |has the )?(' + SKT_HIT_CONDS + ')\\b(?: condition)? until (?:this|the) grapple ends', 'i');
  for (let k = 0; k < sentences.length; k++){
    const sen = sentences[k];
    const ifM = /^(?:If|While|Unless)\s+([^,]*),\s*/i.exec(sen);
    const body = ifM ? sen.slice(ifM[0].length) : sen;
    let out = null, m = drainRe.exec(body);
    const sl = m ? null : sktScoreLossOf(sen);
    if (sl){ const o = { cond: null, score: sl }; if (ifM && !sl.type) o.when = ifM[1].trim(); return o; }
    if (m){ out = { cond: null, drain: { type: (m[3] || '').toLowerCase() } }; if (m[1]){ out.dc = +m[1]; out.ability = AB[m[2].toLowerCase()]; } }
    else if ((m = saveRe.exec(body))) out = { cond: cap(m[3]), dc: +m[1], ability: AB[m[2].toLowerCase()] };
    else if ((m = flatRe.exec(body))){ out = { cond: cap(m[1]) }; if (m[2]) out.escape = +m[2]; }
    // (no verb: "and the target Grappled (escape DC 13)" — Miros Xelbrin's Bear Hug)
    else if ((m = /\bthe target (grappled) \(escape DC (\d+)\)/i.exec(body))) out = { cond: 'Grappled', escape: +m[2] };
    // (a psychic gray ooze's Pseudopod: "the target has Disadvantage on
    // Intelligence saving throws until the end of the ooze's next turn" — its
    // Psychic Crush is an Intelligence save; a skum's, a soul monger's: "on
    // saving throws"): a timed tag the save rolls read, sktSaveDisOf. (Not
    // Szass Tam's "on attack rolls and saving throws": the attacks aren't kept.)
    else if ((m = /\b(?:the target|it) (?:has|makes|is at) disadvantage on (?:(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma|all) )?saving throws\b/i.exec(body)))
      out = { cond: 'Disadvantage on ' + (m[1] && !/^all$/i.test(m[1]) ? AB[m[1].toLowerCase()] : 'all') + ' saves' };
    if (!out) continue;
    const when = ifM ? ifM[1].trim() : '';
    if (when && !/^the target is a creature$/i.test(when)) out.when = when;
    // (2024: "…has the Grappled condition (escape DC 14), and the target has
    // the Stunned condition until the grapple ends" — a mind flayer's)
    const also = alsoRe.exec(sentences.slice(k).join(' ')) || alsoAfterRe.exec(sentences.slice(k).join(' ')) || (out.cond === 'Grappled' ? alsoAndRe.exec(sen) : null);
    if (also && cap(also[1]) !== out.cond) out.also = cap(also[1]);
    if (!out.also && out.cond){ const w = _sktWhileCond(sentences.slice(k, k + 3).join(' '), out.cond); if (w) out.also = w; }
    // …and what the grapple does each turn: "Until the grapple ends, the
    // target takes 10 (2d6 + 3) slashing damage at the start of each of the
    // gaj's turns" (a tree blight's root, an aboleth spawn's tentacle).
    if (out.cond === 'Grappled'){ const d = _sktGrappleDot(sentences.slice(k, k + 4).join(' ')); if (d) out.dot = d; }
    // …or what the condition does (an ice spider's web: "Restrained by
    // webbing, and takes 1 cold damage at the start of each of its turns")
    else { const d = _sktCondDot(sentences.slice(k, k + 4), out.cond); if (d) out.dot = d; }
    // …and what failing it by 5 or more adds (a drow's hand crossbow: unconscious while poisoned)
    if (out.dc && out.cond){ const b5 = _sktFailBy5(sentences.slice(k, k + 4).join(' ')); if (b5 && b5.cond !== out.cond && b5.cond !== out.also) out.by5 = b5; }
    // Two at once, for as long: a 2024 storm giant's Thunderbolt — "the
    // target has the Blinded and Deafened conditions until the start of the
    // giant's next turn". Only the first was read.
    if (!out.also && out.cond && m){
      const two = new RegExp('^\\s+and (?:the )?(' + SKT_HIT_CONDS + ')\\s+conditions\\b', 'i').exec(body.slice(m.index + m[0].length));
      if (two && cap(two[1]) !== out.cond){ out.also = cap(two[1]); out.alsoTimed = true; }
    }
    // How long, and whether it can be shaken off: "paralyzed for 1 minute.
    // The target can repeat the saving throw at the end of each of its turns".
    // (two on: a carrion crawler's "Until this poison ends, the target is
    // paralyzed" sits between the poison and its repeat save)
    Object.assign(out, _sktCondDuration(sen, sentences.slice(k, k + 3).join(' '), !!out.dc));
    if (out.cond === 'Restrained'){ const f = sktFreeOf(sentences.slice(k).join(' ')); if (f) out.free = f; }
    return out;
  }
  return null;
}
// How long a condition lasts, read off its sentence (`sen`) and the one after
// (`near`): "for 1 minute", "for 3 rounds", "until the end of its next turn"
// (the target's), "until the end of the otyugh's next turn" (`src`: timed on
// the attacker's turns), and whether the save is repeated each turn.
// What lasts while the first does: "Until this poison ends, the target is
// paralyzed" (a carrion crawler, a 2014 chuul), "While poisoned in this way,
// the target is also paralyzed" (a hellwasp), 2024's "While Poisoned, the
// target has the Paralyzed condition" (a chuul) and "While Grappled, the
// target has the Restrained condition" (a crocodile) — 50 of them. Only the
// first was read: a chuul's poison paralyzed no one.
function _sktWhileCond(text, cond){
  if (!cond) return '';
  const st = String(cond).toLowerCase(), noun = { poisoned: 'poison', grappled: 'grapple' }[st] || 'effect';
  const m = new RegExp('\\b(?:While ' + st + '(?: (?:in )?this way)?|Until (?:this|the) (?:effect|' + noun + ') ends),? (?:the target|the creature|it) (?:is|has the) (?:also )?(' + SKT_HIT_CONDS + ')\\b', 'i').exec(String(text || ''));
  const w = m ? m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() : '';
  return w && w !== cond ? w : '';
}
// What failing by 5 or more adds: "If the saving throw fails by 5 or more,
// the target is also unconscious while poisoned in this way" (a drow's hand
// crossbow), "If the target fails the saving throw by 5 or more, it is also
// paralyzed for the same duration" (a mummy's Dreadful Glare), "the creature
// is instantly petrified" (a medusa's gaze), 2024's "it also has the
// Unconscious condition while Poisoned in this way", a homunculus's "is
// instead poisoned for 5 (1d10) minutes and unconscious while poisoned in
// this way", a pseudodragon's "falls unconscious for the same duration".
// Not ageing, dropping to 0 or other damage — said, not done.
//   → { cond, with: bool } — `with`: it lasts while the first condition does. Null for none.
function _sktFailBy5(text){
  const C = SKT_HIT_CONDS;
  const m = new RegExp('\\bfails? (?:the saving throw |the save |it )?(?:against [^,.]+? )?by 5 or more,? (?:the (?:target|creature) |it )?(?:is |has the |also has the |falls |becomes )?(?:also |instead )?(?:instantly |knocked )?(?:(?:' + C + ')[^.]*? and (?:is )?)?(' + C + ')\\b([^.]*)', 'i').exec(String(text || ''));
  if (!m) return null;
  const cond = m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase();
  // (knocked prone: no duration; an elder tempest's "also stunned until the end of its next turn": its own)
  if (cond === 'Prone') return { cond, with: false };
  const own = /\buntil the (end|start) of its next turn\b/i.exec(m[2]);
  if (own) return { cond, with: false, dur: { kind: own[1].toLowerCase() + '-next' } };
  // (a drow's: "The target wakes up if it takes damage"; a pseudodragon's "or until it takes damage")
  const wake = cond === 'Unconscious' && /\bwakes? up if it takes damage\b|\buntil it takes damage\b/i.test(String(text).slice(m.index));
  return { cond, ...(wake ? { wake: true } : {}), with: /\bwhile (?:poisoned|grappled|restrained|frightened|charmed)(?: in this way)?\b|\bfor the same duration\b/i.test(m[2]) || /\balso\b/i.test(m[0].slice(0, m[0].length - m[1].length - m[2].length)) };
}
function _sktCondDuration(sen, near, hasDc){
  const out = {};
  // ("After 1 minute, it succeeds automatically": a 2024 chuul's poison)
  const mins = /\bfor (\d+) minutes?\b/i.exec(near) || /\bAfter (\d+) minutes?, (?:it|the target|the creature) succeeds automatically\b/i.exec(near), rds = /\bfor (\d+) rounds?\b/i.exec(near);
  const own = /\buntil the (end|start) of (?:its|the target['’]s|the creature['’]s|that creature['’]s) next turn\b/i.exec(sen);
  // (and a plural's: "until the end of the master of souls' next turn")
  const src = own ? null : /\buntil the (end|start) of the [a-z][a-z ,'’-]*?(?:['’]s|s['’]) next turn\b/i.exec(sen);
  if (own) out.dur = { kind: own[1].toLowerCase() + '-next' };
  else if (src) out.dur = { kind: src[1].toLowerCase() + '-next', src: true };
  else if (rds) out.dur = { kind: 'rounds', left: +rds[1] };
  else if (mins && +mins[1] <= 10) out.dur = { kind: 'rounds', left: 10 * +mins[1] };
  // (Hold Person: "At the end of each of its turns, the target can make another Wisdom saving throw")
  // ("repeats the save at the end of each of its turns": a 2024 chuul's)
  if (hasDc && /\b(?:repeats?|repeating) the sav(?:ing throw|e) at the end of each of its turns|\bat the end of each of its turns,? (?:repeating|(?:it|the target|the creature) (?:can )?repeats?) the sav|\bat the end of each of its turns,? (?:the target|it|the creature) can make another (?:[a-z]+ )?saving throw/i.test(near)) out.repeat = true;
  return out;
}
// "The target can't regain hit points until the start of the brain's next turn"
// (Chill Touch's "your"), "while poisoned in this way, the target can't…" (a
// bearded devil), "the cursed target can't…" (a mummy). Nothing stopped it
// being healed. -> { dur } | { with } | { curse, dc? } or null
function sktNoHealOf(text){
  const t = String(text || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1'), sens = t.split(/(?<=\.)\s+/);
  const k = sens.findIndex(x => /\b(?:target|creature|it)\b[^.]*\b(?:can['’]t|cannot) regain (?:any )?hit points\b/i.test(x)); if (k < 0) return null;
  const s = sens[k];
  if (/\bswarm\b|\bcreatures? (?:with)?in\b|\bdisease|\binfected\b|\bunderwater\b|\bexcept\b|\bburning\b/i.test(s)) return null;
  if (/\bwhile (?:it is |it['’]s )?poisoned\b|\buntil this poison ends\b|\bpoisoned (?:target|creature)\b/i.test(s)) return { with: 'Poisoned' };
  const m = /\buntil the (start|end) of (its|the (?:target|creature)['’]s|your|[A-Za-z][A-Za-z ,'’-]*?(?:['’]s|s['’])) next turn\b/i.exec(s);
  if (m) return { dur: Object.assign({ kind: m[1].toLowerCase() + '-next' }, /^(?:its$|the (?:target|creature)['’]s$)/i.test(m[2]) ? {} : { src: true }) };
  if (/\bfor 1 minute\b/i.test(s)) return { dur: { kind: 'rounds', left: 10 } };
  if (/\bcursed\b/i.test(s)){ const d = /\bDC (\d+) Constitution saving throw or be cursed\b/i.exec(t) || /\b(\d+) Constitution saving throw or be cursed\b/i.exec(t); return Object.assign({ curse: true }, d ? { dc: +d[1] } : {}); }
  return null;
}
// What a failed save or a hit takes away for a while, where no condition has
// the name: "its speed is halved for 1 minute", "can't take reactions until
// the end of its next turn", "has disadvantage on attack rolls until…", "a −2
// penalty to AC". Kept as timed tags beside the conditions, like
// "Disadvantage on INT saves", and read where each of those is worked out.
function sktTagsOf(conds){
  const o = { zero: false, half: false, less: 0, noRx: false, dis: '', ac: 0 };
  (conds || []).forEach(c => { let m; c = String(c);
    if (c === 'Speed 0' || c === 'Trapped') o.zero = true; else if (c === 'Speed halved') o.half = true;
    else if ((m = /^Speed −(\d+) ft$/.exec(c))) o.less = Math.max(o.less, +m[1]);
    else if (c === 'No reactions') o.noRx = true; else if (c === 'Disadvantage on attacks') o.dis = c;
    else if ((m = /^AC −(\d+)$/.exec(c))) o.ac = Math.max(o.ac, +m[1]); });
  return o;
}
const SKT_TAG_RE = /^(?:Speed (?:0|halved|−\d+ ft)|No reactions|No opportunity attacks|Disadvantage on .*|AC −\d+)$/;
// ("has speed halved", "is frightened")
function sktCondVerb(n){ return SKT_TAG_RE.test(n) ? 'has ' + (/^AC/.test(n) ? n : /^Disadv/.test(n) ? n.replace(/^D/, 'd') : n.toLowerCase()) : 'is ' + String(n).toLowerCase(); }
function sktTagCond(desc, hit){
  const all = String(desc || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1').split(/(?<=\.)\s+/), AB = { strength: 'STR', dexterity: 'DEX', constitution: 'CON', intelligence: 'INT', wisdom: 'WIS', charisma: 'CHA' };
  let on = !hit;
  for (let k = 0; k < all.length; k++){
    let s = all[k];
    if (!on){ const h = s.search(/\bHit:/i); if (h < 0) continue; on = true; s = s.slice(h + 4); }
    // (the save made; only while something else holds; the creature's own)
    if (/\bOn a success|^Success\b|\bsuccessful sav|^(?:While|As long as|If it (?:tries|attempts))\b|\bgrappled\b|\bswarm\b|\bwhenever\b|\b(?:within|in) (?:the|that|this) (?:area|aura|emanation)\b|\bcursed\b/i.test(s) || !/\b(?:target|creature|it)\b/i.test(s)) continue;
    const who = "(?:its|the (?:target|creature)['’]s|their)", tags = []; let m;
    if (new RegExp('\\b' + who + ' (?:walking )?speed (?:is reduced to|becomes|is) 0\\b', 'i').test(s)) tags.push('Speed 0');
    else if (new RegExp('\\b' + who + ' (?:walking )?speed is (?:halved|reduced by half)\\b', 'i').test(s)) tags.push('Speed halved');
    else if ((m = new RegExp('\\b' + who + ' (?:walking )?speed (?:is reduced|decreases) by (\\d+) (?:feet|ft)\\b', 'i').exec(s))) tags.push('Speed −' + m[1] + ' ft');
    if (/\bcan['’]t (?:take|use|make) (?:any )?reactions\b/i.test(s) || (tags.length && /\bcan['’]t (?:take|use) (?:any )?reactions\b/i.test(all[k + 1] || ''))) tags.push('No reactions');
    if (/\b(?:has|have|suffers|with) disadvantage on (?:all )?(?:attack rolls|ability checks,? (?:and )?attack rolls)(?! (?:against|made))\b/i.test(s)) tags.push('Disadvantage on attacks');
    if (tags[0] === 'Disadvantage on attacks' && /\battack rolls,? (?:ability checks,? )?and saving throws\b/i.test(s)) tags.push('Disadvantage on all saves');
    if ((m = /(?:^|\s)[−-](\d) penalty to (?:its )?AC\b/i.exec(s))) tags.push('AC −' + m[1]);
    if (!tags.length) continue;
    const dur = _sktCondDuration(s, all.slice(k, k + 5).join(' '), true); if (!dur.dur) continue;
    const S = '(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw\\b', dc = !hit ? null : new RegExp('\\bDC (\\d+) ' + S + '[^.]*?,? or\\b', 'i').exec(s) || (/^On a fail/i.test(s) && k ? new RegExp('\\bDC (\\d+) ' + S, 'i').exec(all[k - 1]) : null);
    if (!dc && hit) delete dur.repeat;
    return Object.assign({ cond: tags[0] }, tags[1] ? { also: tags[1], alsoTimed: true } : {}, dc ? { dc: +dc[1], ability: AB[dc[2].toLowerCase()] } : {}, dur);
  }
  return null;
}
// Forced movement a stat block tells of: "the target is pulled up to 25 feet
// toward the balor", "the squid can pull the target up to 10 feet straight
// toward itself", "is pushed up to 60 feet straight away from the dragon".
// -> { ft (less than 0: toward; -999: beside it), max: size or null,
//      dc, ability (a hit's own save), prone } or null
function sktMoveOf(text, save){
  const t = String(text || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1'); let was = '';
  for (const s of t.split(/(?<=\.)\s+/)){
    const before = was; was = s;
    // (the save made: a bulette's leap; a contest; a sphere's middle)
    if (/^Half damage\b|\b(?:success\b|successful|contest|vortex|center|centre|its space|['’]s space)/i.test(s.replace(/\bFailure or Success\b/i, ''))) continue;
    const away = /\b(?:is |be |are )?pushe[sd] (?:the (?:target|creature) |it )?(?:up to )?(\d+) (?:feet|ft\.?)(?: straight)?(?: directly)? away\b/i.exec(s);
    const near = away ? null : /\bpull(?:s|ed)? (?:(?:the|that) (?:target|creature) |it )?(?:up to )?(\d+) (?:feet|ft\.?) (?:closer\b|(?:straight |directly |in a straight line )?towards? )/i.exec(s);
    const beside = away || near ? null : /\bpull(?:s|ed)? (?:(?:the|that) (?:target|creature) |it )?(?:in)?to an? (?:unoccupied )?space within 5 feet of\b/i.exec(s);
    const m = away || near || beside; if (!m) continue;
    // (who: not "each creature grappled by it" — a roper's Reel)
    if (/\beach (?:creature|target) grappled\b|\bgrappled by its\b/i.test(s)) continue;
    const big = /\b(Tiny|Small|Medium|Large|Huge) or smaller\b/i.exec(s), dc = save ? null : /\bDC (\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw,? or be (?:pull|push)/i.exec(s)
      // (a banderhobb's tongue: its save is the sentence before)
      || (/^On a fail/i.test(s) ? /\bDC (\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw\b/i.exec(before) : null);
    return Object.assign({ ft: away ? +m[1] : near ? -m[1] : -999, max: big ? big[1].toLowerCase() : null }, dc ? { dc: +dc[1], ability: dc[2] } : {}, dc && /\b(?:and|be) (?:is )?(?:knocked )?prone\b/i.test(s) ? { prone: true } : {});
  }
  return null;
}
// A giant's Fling: "hurled up to 60 feet … taking 3 (1d6) bludgeoning damage
// for every 10 feet it was thrown". It dealt the one die. All the way, and
// the card says what less is. -> { parts, thrown: { ft, dice } } or {}
function _sktThrown(desc, parts){
  const ft = /\b(?:hurled|thrown|flung) up to (\d+) feet\b/i.exec(desc), m = parts.length === 1 && /^(\d*)d(\d+)$/.exec(parts[0].dice);
  // (those dice, not others beside them: an elder tempest's 4d10 thunder is once)
  if (!ft || !m || !new RegExp('\\b' + parts[0].dice + '\\)? ' + parts[0].type + ' damage for every 10 feet it was (?:thrown|flung)\\b', 'i').test(desc)) return {};
  const n = Math.floor(+ft[1] / 10), q = (+m[1] || 1) * n; if (n < 2) return {};
  return { thrown: { ft: +ft[1], dice: parts[0].dice }, parts: [{ avg: Math.floor(q * (+m[2] + 1) / 2), dice: q + 'd' + m[2], type: parts[0].type }] };
}
// What a FAILED save inflicts, for a save action: "or become Frightened for 1
// minute" (Frightful Presence), "or take 22 (4d8 + 4) psychic damage and be
// Stunned for 1 minute" (Mind Blast), "and be knocked Prone" (a Wing
// Attack), 2024's "Failure: … has the Frightened condition". Not the success
// clause ("isn't stunned"), and not a choice of breath weapons, where the
// condition belongs to the other one.
//   → { cond, dur?, repeat? } or null
function sktSaveCondition(desc, saveAt){
  const s = String(desc || '').replace(/\.(?= and (?:land|fall)\b)/gi, ' ');   // (a full stop too many: Thane Kayalithica's Fling)
  if (/\bone of the following\b/i.test(s)) return null;
  const all = s.slice(Math.max(0, saveAt || 0)).split(/(?<=\.)\s+/), sentences = all.slice(0, 4);
  const C = SKT_HIT_CONDS;
  const res = [
    new RegExp('saving throw[^.]*?\\b(?:or|and)\\s+(?:take[^.]*?\\s+and\\s+)?(?:then )?(?:be |become |is |fall |land |be knocked |have the )?(?:magically |\\w+ly )?(?:knocked )?(' + C + ')\\b', 'i'),
    new RegExp('\\bOn a fail(?:ed save|ure),?[^.]*?\\b(?:is|be|becomes?|has the|falls?|falling)\\s+(?:magically\\s+)?(?:knocked\\s+)?(' + C + ')\\b', 'i'),
    // (a giant's Rolling Rock: "taking 22 damage and falling prone on a failed save")
    new RegExp('saving throw, taking [^.]*? damage,? and (?:falling|being knocked|becoming) (' + C + ') on a failed save', 'i'),
    new RegExp('\\bFailure:[^.]*?\\b(' + C + ')\\b', 'i'),
    // (a sentence after the failure's: "If it is Large or smaller, it is also
    // grappled (escape DC 14)" — a 2014 water elemental's Whelm)
    new RegExp('^(?:If [^,.]*, )?(?:it|the target) is also (' + C + ')\\b', 'i'),
  ];
  // The 2024 stat blocks as converted here: "dex DC 13, one creature… The
  // target has the Restrained condition until…" — the "Failure:" is gone, so
  // its condition was never read (a giant spider's Web, a mind flayer's Mind
  // Blast stun).
  // Not a condition the target must already have ("one creature… that has the
  // Prone condition", an elephant's Trample; "if it has the Poisoned
  // condition"), and the first of two ("the Blinded and Restrained conditions").
  if (/\b(?:str|dex|con|int|wis|cha)\s+DC\s+\d+,/i.test(s)) res.push(new RegExp('(?<!\\b(?:that|which|who|if it|if the target|if they|unless it)\\s)\\b(?:has|have) the (' + C + ')(?: and (?:the )?(?:' + C + '))? conditions?\\b', 'i'));
  for (let k = 0; k < sentences.length; k++){
    const sen = sentences[k];
    for (const re of res){
      const m = re.exec(sen); if (!m) continue;
      // "the Blinded or Deafened condition (your choice)": not one to pick for them.
      if (new RegExp('^\\s*(?:condition\\s+)?or (?:the )?(?:' + C + ')\\b', 'i').test(sen.slice(m.index + m[0].length))
        || new RegExp('\\b(?:' + C + ')\\s+or\\s+$', 'i').test(sen.slice(0, m.index + m[0].length - m[1].length))) return null;
      const out = { cond: m[1].charAt(0).toUpperCase() + m[1].slice(1).toLowerCase() };
      // (a yeti's Chilling Gaze: "unless it is immune to cold damage")
      const nu = /\bunless (?:it|the target|the creature) is immune to ([a-z]+) damage\b/i.exec(sen); if (nu) out.unlessImmune = nu[1].toLowerCase();
      const w = _sktWhileCond(sentences.slice(k, k + 4).join(' '), out.cond); if (w) out.also = w;
      // (a grapple that hurts each turn: a 2024 tree blight's root, a trapper)
      if (out.cond === 'Grappled'){
        // (a paragraph on, in a 2014 water elemental's: "At the start of each
        // of the elemental's turns, each target grappled by it takes 13")
        const d = _sktGrappleDot(all.slice(k, k + 7).join(' ')); if (d) out.dot = d;
        const e = /\(escape DC (\d+)\)/i.exec(sen); if (e) out.escape = +e[1];
      }
      // (a condition that hurts each turn: a vrock's spores, a pit fiend's bite)
      else { const d = _sktCondDot(all.slice(k, k + 4), out.cond); if (d) out.dot = d; }
      // (a mummy's Dreadful Glare: "fails the saving throw by 5 or more, it is also paralyzed for the same duration")
      const b5 = _sktFailBy5(sentences.slice(k, k + 4).join(' ')); if (b5 && b5.cond !== out.cond && b5.cond !== out.also) out.by5 = b5;
      // (a save again when it's hurt: an aboleth's Dominate Mind, "The target
      // repeats the save whenever it takes damage"; a 2014 aboleth's, a
      // neogi's Enslave, a morkoth's Hypnosis — 14 of them; Tasha's Hideous
      // Laughter's own flag, asked on the tracker when the damage lands)
      // (an ogre chain brute's Chain Smash: "repeats the saving throw if it
      // takes damage" — not a drow's bolt, "wakes up if it takes damage")
      if (/\bwhenever (?:it|the (?:charmed |affected )?(?:target|creature)) takes damage\b|\brepeats? the sav(?:ing throw|e) (?:if|when|whenever|each time) (?:it|the target|the creature) takes damage\b/i.test(all.slice(k).join(' '))) out.saveOnDamage = true;
      if (out.cond === 'Restrained'){ const f = sktFreeOf(all.slice(k).join(' ')); if (f) out.free = f; }
      // (the repeat save can come a sentence later: a ghost's ageing sits between)
      return Object.assign(out, _sktCondDuration(sen, sentences.slice(k, k + 3).join(' '), true));
    }
  }
  return null;
}
// "Frightened for 1 minute, saving again each turn".
function sktCondText(c){
  if (!c || !c.cond) return '';
  // (Sleep's: a second save decides)
  if (c.then) return c.cond + ', then ' + c.then + ' if it fails again at the end of its next turn';
  const d = c.dur;
  const how = !d ? '' : d.kind === 'rounds'
    ? (d.left % 10 === 0 ? ' for ' + (d.left / 10) + ' minute' + (d.left === 10 ? '' : 's') : ' for ' + d.left + ' round' + (d.left === 1 ? '' : 's'))
    : d.kind === 'end-this' ? ' until the end of the current turn'
    : ' until the ' + (d.kind === 'end-next' ? 'end' : 'start') + ' of ' + (d.src ? 'its' : 'the target’s') + ' next turn';
  return c.cond + how + (c.repeat ? ', saving again each turn' : '');
}

// Every damaging action on a monster, across the action groups worth having in
// a fight. Legendary actions are included because they are exactly the thing a
// DM is juggling when a stat block gets busy.
// A summoned spirit's damage for the spell's level: "1d8+4+summonSpellLevel"
// at level 4 is "1d8+8".
function sktSummonDice(dice, level){
  const s = String(dice || '');
  if (!/summon(?:Spell|Class)Level/i.test(s)) return s;
  const withLv = s.replace(/summon(?:Spell|Class)Level/gi, String(+level || 0));
  // Fold the numbers together: "1d8+4+4" → "1d8+8".
  const dice2 = (withLv.match(/[+-]?\d*d\d+/gi) || []).join('');
  const flat = (withLv.replace(/[+-]?\d*d\d+/gi, '').match(/[+-]?\d+/g) || []).reduce((t, n) => t + parseInt(n, 10), 0);
  return dice2 + (flat ? (flat > 0 ? '+' : '') + flat : '');
}
function _sktDiceAvg(d){
  let t = 0;
  String(d || '').replace(/\s+/g, '').replace(/([+-]?)(\d*d\d+|\d+)/gi, (_, sg, term) => {
    const k = sg === '-' ? -1 : 1, m = /^(\d*)d(\d+)$/i.exec(term);
    t += k * (m ? (parseInt(m[1] || '1', 10) * (parseInt(m[2], 10) + 1) / 2) : parseInt(term, 10));
    return '';
  });
  return Math.floor(t);
}
// What a spirit's HP or AC is at a spell level: "11 + the spell's level",
// "30 (Land and Water only) + 5 for each spell level above 2" (the first form
// given), "40 + 10 for each spell level above 4th". null if it isn't that.
function sktSummonNumber(text, level){
  const s = String(text || '');
  if (!/spell'?s level|level of the spell|spell level above/i.test(s)) return null;
  const L = +level || 0;
  const base = parseInt((/\d+/.exec(s) || ['0'])[0], 10);
  let v = base;
  const per = /\+\s*(\d+)\s+for each spell level above\s+(\d+)/i.exec(s);
  if (per) v += +per[1] * Math.max(0, L - +per[2]);
  if (/\+\s*(?:the\s+)?(?:spell'?s\s+level|level of the spell)/i.test(s)) v += L;
  return v;
}
// The lowest level the summoning spell is cast at, read off the same text.
function sktSummonBaseLevel(raw){
  const t = String((raw && raw.hp_special) || '') + ' ' + String((raw && raw.ac_special) || '');
  const m = /spell level above\s+(\d+)/i.exec(t);
  return m ? +m[1] : null;
}
// A monster's Spellcasting block: its save DC and spell attack bonus, and
// each spell with how often it can cast it.
//   2014: "…spell save DC 14, +6 to hit with spell attacks… \x041st level (4
//         slots)\x04 Detect magic, Magic missile"   → per 'slot', level 1, n 4
//   2024: "\x042/day each\x04 Fireball (level 4 version), Invisibility"
//                                                    → per 'day', n 2, cast at 4
// → { dc, atk, casterLevel, spells: [{ name, per, n, each, level, at }] } | null
function sktMonsterSpellcasting(raw){
  const blocks = [].concat((raw && raw.special_abilities) || [], (raw && raw.actions) || [], (raw && raw.bonus_actions) || [])
    .filter(a => a && /spellcasting/i.test(String(a.name || '')));
  if (!blocks.length) return null;
  const out = { dc: null, atk: null, casterLevel: null, spells: [] };
  blocks.forEach(b => {
    const t = String(b.desc || '');
    const dc = /spell save DC\s*(\d+)/i.exec(t), atk = /([+-]\d+)\s+to hit with spell attacks/i.exec(t), lv = /(\d+)(?:st|nd|rd|th)-level spellcaster/i.exec(t);
    if (dc && out.dc == null) out.dc = +dc[1];
    if (atk && out.atk == null) out.atk = +atk[1];
    if (lv && out.casterLevel == null) out.casterLevel = +lv[1];
    // A block that names only the ability ("using Wisdom as the spellcasting
    // ability", a 2024 priest): DC 8 + proficiency + its modifier.
    const ab = /\b(Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma)\b(?: as the spellcasting ability|\)?\s*\(spell save)/i.exec(t) || /spellcasting ability is (\w+)/i.exec(t);
    if (ab && out.dc == null){
      const score = +(raw[ab[1].toLowerCase()] || 10), pb = typeof sktPbForCR === 'function' ? sktPbForCR(raw.challenge_rating) : 2;
      out.dc = 8 + pb + Math.floor((score - 10) / 2);
    }
    t.split(/\n+/).forEach(line => {
      const m = /^\s*\x04([^\x04]+)\x04[:\s]*(.+)$/.exec(line) || /^\s*((?:Cantrips|At will|\d+\/day(?: each)?|\d+(?:st|nd|rd|th) level)[^:]*):\s*(.+)$/i.exec(line);
      if (!m) return;
      const label = m[1].trim();
      let per = '', n = 0, each = false, level = 0;
      const slot = /(\d+)(?:st|nd|rd|th) level\s*\((\d+) slots?\)/i.exec(label), day = /(\d+)\s*\/\s*day/i.exec(label);
      if (/cantrips|at will/i.test(label)) per = 'will';
      else if (slot){ per = 'slot'; level = +slot[1]; n = +slot[2]; }
      else if (day){ per = 'day'; n = +day[1]; each = /each/i.test(label); }
      else return;
      m[2].split(/\s*,\s*(?![^(]*\))/).forEach(s => {
        const name = s.replace(/\s*\([^)]*\)/g, '').replace(/[*†]+/g, '').trim();
        if (!name) return;
        const at = /\(level\s+(\d+)\s+version\)/i.exec(s);
        out.spells.push({ name, per, n, each, level, at: at ? +at[1] : 0 });
      });
    });
  });
  return out.spells.length ? out : null;
}
// The damaging spells of a monster's Spellcasting as attack rows the turn
// view rolls like its other actions: a spell attack at its bonus (2024
// blocks give only the DC — the bonus is DC − 8), a save at its DC, the
// damage at the level it is cast (a cantrip by the caster's level, else its
// CR). `R` is the rules data of the monster's edition.
// A spell's higher-level dice for its damage roll i (of type `type`), or
// null when that roll doesn't grow. "The damage increases" is the first roll;
// "The Radiant and Thunder damage increase" (Jallarzi's Storm of Radiance) is
// every roll of those types, "The Cold damage" (Ice Knife — its first roll is
// the piercing shard) only that one, "both types", "all the damage" and "each
// of its effects" every roll, "the Fire damage or the Radiant damage (your
// choice)" the first named, and two steps (Bigby's Hand, Wall of Ice) one per
// roll in order. Every roll used to get the first one's step, on the first.
function sktSpellStep(s, i, type){
  const hi = JSON.stringify((s && (s.higher || s.entriesHigherLevel)) || []);
  const steps = [...hi.matchAll(/\{@scaledamage [^|]+\|[^|]+\|([^}|]+)/g)].map(m => m[1].trim());
  if (!steps.length) return null;
  if (steps.length > 1) return steps[i] || null;
  const plain = hi.replace(/\{@\w+ ([^}|]*)[^}]*\}/g, '$1');
  if (/\b(both|all the damage|each of its effects)\b/i.test(plain)) return steps[0];
  const named = [...plain.matchAll(new RegExp('\\b(' + SKT_DMG_TYPE_RE.source + ')\\b', 'gi'))].map(m => m[1].toLowerCase());
  if (!named.length) return i === 0 ? steps[0] : null;
  const pick = /\bor\b/i.test(plain) ? named.slice(0, 1) : named;
  return pick.includes(String(type || '').toLowerCase()) ? steps[0] : null;
}
// How many times a spell's roll grows from its own level to `slot`: one a
// slot level, or only at the levels its text lists — 2014 Spiritual Weapon
// and Flame Blade "for every two slot levels" (2,4,6,8), Spirit Shroud's
// (3,5,7,9). Every level was counted: Spiritual Weapon from a 3rd-level slot
// read 2d8, which is a 4th-level one's.
function sktSpellUp(s, i, slot){
  const base = +((s && s.level) || 0), up = Math.max(0, (+slot || base) - base);
  if (!up) return 0;
  const hi = JSON.stringify((s && (s.higher || s.entriesHigherLevel)) || []);
  const ms = [...hi.matchAll(/\{@scale(?:damage|dice) [^|]+\|([^|]+)\|[^}|]+/g)];
  const lv = ms.length ? String((ms[i] || ms[0])[1]).trim() : '';
  if (/^\d+(\s*,\s*\d+)+$/.test(lv)) return lv.split(',').map(Number).filter(n => n > base && n <= +slot).length;
  return up;
}
// Whether a carried item's change to an ability score is in force. Not a
// potion's (Hill Giant Strength is for the hour after it's drunk), nor a
// manual's or tome's (+2 once, when read — and the book is spent): carried,
// they set Strength 21 or added 2 for as long as they sat in the pack. Their
// effect, once had, goes on the sheet's own bonus. The Hammer of
// Thunderbolts' +4 Strength is for one attuned to it while wearing a belt of
// giant strength and gauntlets of ogre power — not for the hammer alone.
// Something used up, not worn: a potion, an oil, an elixir, a philter, an
// ointment, a manual or tome, a spell scroll. What it does lasts while it
// works — drunk, rubbed on, read — not while it's carried: a Potion of Fire
// Resistance in the pack gave fire resistance for good, a Potion of
// Invulnerability resistance to everything, a Potion of Flying a flying speed.
function sktItemConsumable(m){
  return /^(Potions?|Oil|Elixir|Philter|Ointment|Manual|Tome) of\b|^Spell Scroll\b|\bOintment$/i.test(String((m && m.name) || ''));
}
function sktItemAbilityOn(m, active){
  const n = String((m && m.name) || '');
  if (sktItemConsumable(m) && !m.drunk) return false;
  if (/^Hammer of Thunderbolts/i.test(n)){
    const on = active || [];
    return !!m.attuned && on.some(x => /^Belt of .*Giant Strength/i.test(String(x && x.name))) && on.some(x => /^Gauntlets of Ogre Power/i.test(String(x && x.name)));
  }
  return true;
}
// "4d10" grown by `up` steps of "1d10" → "6d10"; a different die is added on.
function sktSpellStepped(dice, step, up){
  if (!step || !up) return dice;
  const st = /^(\d+)d(\d+)$/.exec(step), bm = /^(\d+)d(\d+)(.*)$/.exec(dice);
  return st && bm && st[2] === bm[2] ? (+bm[1] + up * +st[1]) + 'd' + bm[2] + bm[3] : dice + (st ? '+' + (up * +st[1]) + 'd' + st[2] : '');
}
function sktMonsterSpellRows(raw, R){
  const sc = sktMonsterSpellcasting(raw);
  if (!sc || !R || typeof sktRulesSpell !== 'function') return [];
  const ord = n => n + ([, 'st', 'nd', 'rd'][n % 10 > 3 || ~~(n % 100 / 10) === 1 ? 0 : n % 10] || 'th');
  const cl = sc.casterLevel || Math.max(1, Math.round(parseFloat(String(raw.challenge_rating || '1').replace(/^(\d+)\/(\d+)$/, (_, a, b) => +a / +b)) || 1));
  const atk = sc.atk != null ? sc.atk : sc.dc != null ? sc.dc - 8 : null;
  const out = [];
  sc.spells.forEach(sp => {
    const s = sktRulesSpell(R, sp.name);
    if (!s) return;
    const lvl = +s.level || 0, castAt = sp.at || (sp.per === 'slot' ? sp.level : lvl);
    const txt = JSON.stringify(s.entries || []);
    // One roll per damage type the spell deals (Ice Storm: 2d8 bludgeoning and 4d6 cold).
    const types = ((s.damageInflict || []).length ? s.damageInflict : ['']).slice();
    // …but "3d8 Radiant damage (if you're good) or 3d8 Necrotic damage (if
    // you're evil)" is one or the other: the first.
    const tags = [], reD = /\{@damage ([^}|]+)[^}]*\}/g;
    let dmm;
    while ((dmm = reD.exec(txt))){
      if (sktIncidentalDmg(txt, dmm.index)) continue;
      if (tags.length && /\bor\b/i.test(txt.slice(tags[tags.length - 1].end, dmm.index)) && !/\band\b|\bplus\b/i.test(txt.slice(tags[tags.length - 1].end, dmm.index))) break;
      const end = dmm.index + dmm[0].length;
      const ty = new RegExp('^\\W*(' + SKT_DMG_TYPE_RE.source + ')\\b', 'i').exec(txt.slice(end, end + 30));
      tags.push({ d: dmm[1].replace(/\s+/g, ''), end, type: ty ? ty[1].toLowerCase() : '' });
    }
    const dms = tags.map(x => x.d).slice(0, types.length);
    tags.forEach((x, i) => { if (x.type) types[i] = x.type; });
    const cond = sktSpellSaveCond(s);
    if (cond && cond.failDmg) cond.failDmg = { name: s.name, parts: dms.map((d, i) => ({ dice: d, type: types[i] || 'psychic' })) };
    // A Bonus Action spell (Healing Word, Spiritual Weapon) spends the Bonus
    // Action, not the Action.
    const bonusAction = (((s.time || [])[0]) || {}).unit === 'bonus';
    // A healing spell (Cure Wounds, Healing Word): a row to heal with — an
    // acolyte or a priest had none. Its dice and the caster's spellcasting
    // modifier; one creature (not "up to six creatures").
    if (!dms.length && typeof csSpellHeal === 'function' && !/\bup to (?:two|three|four|five|six|\d+) creatures\b/i.test(txt)){
      const cr = parseFloat(String(raw.challenge_rating || '1').replace(/^(\d+)\/(\d+)$/, (_, a, b) => +a / +b)) || 0;
      const pb = 2 + Math.max(0, Math.floor((Math.max(1, cr) - 1) / 4));
      const mod = sc.atk != null ? sc.atk - pb : sc.dc != null ? sc.dc - 8 - pb : 0;
      const hd = csSpellHeal(s, castAt, mod);
      if (hd && /d\d/.test(String(hd))){
        const dice = String(hd).replace(/\s+/g, '');
        out.push({ name: s.name + (castAt > lvl ? ' (' + ord(castAt) + ' level)' : ''), spellName: s.name, monsterSpell: true, spellLevel: lvl,
          toHit: null, save: null, parts: [], alt: null, altLabel: '', recharge: null,
          heal: { dice, avg: _sktDiceAvg(dice), self: false }, effect: 'regains ' + dice + ' hit points',
          uses: sp.per === 'day' ? sp.n : 0, slotLevel: sp.per === 'slot' ? sp.level : 0, slotMax: sp.per === 'slot' ? sp.n : 0,
          group: 'spell', spell: true, magical: true, bonusAction });
        return;
      }
    }
    // A save with no damage and no condition to give (Command, Suggestion,
    // Polymorph, Slow): a row whose failure says what it does, in the
    // spell's words, so its use is spent and the save logged. Cast as an
    // action or Bonus Action at creatures, not a ritual or a reaction.
    if (!dms.length && !cond && s.name !== 'Magic Missile'){
      const fail = sktSpellFailText(s), sv = (s.savingThrow || [])[0];
      if (!fail || !sv || sc.dc == null || (s.spellAttack || []).length) return;
      out.push({ name: s.name + (castAt > lvl ? ' (' + ord(castAt) + ' level)' : ''), spellName: s.name, monsterSpell: true, spellLevel: lvl,
        toHit: null, save: { dc: sc.dc, ability: sv.charAt(0).toUpperCase() + sv.slice(1), half: false }, parts: [], alt: null, altLabel: '', recharge: null,
        effect: fail, conc: !!(((s.duration || [])[0] || {}).concentration),
        uses: sp.per === 'day' ? sp.n : 0, slotLevel: sp.per === 'slot' ? sp.level : 0, slotMax: sp.per === 'slot' ? sp.n : 0,
        ranged: false, group: 'spell', spell: true, magical: true, bonusAction });
      return;
    }
    const up = Math.max(0, castAt - lvl);
    const parts = dms.map((d0, i) => {
      let dice = d0;
      if (!lvl && !i && typeof _sktCantripDice === 'function') dice = _sktCantripDice(s, cl) || dice;
      // The higher-level step, on the rolls the spell's text grows.
      if (lvl && up) dice = sktSpellStepped(dice, sktSpellStep(s, i, types[i] || types[0] || ''), sktSpellUp(s, i, castAt));
      // "1d8 plus your spellcasting ability modifier" (Spiritual Weapon):
      // the caster's, from its attack bonus or DC less its proficiency.
      if (tags[i] && /^[^.{]{0,30}?(?:\+|\bplus)\s+your spellcasting ability modifier/i.test(txt.slice(tags[i].end, tags[i].end + 70))){
        const cr = parseFloat(String(raw.challenge_rating || '1').replace(/^(\d+)\/(\d+)$/, (_, a, b) => +a / +b)) || 0;
        const pb = 2 + Math.max(0, Math.floor((Math.max(1, cr) - 1) / 4));
        const mod = sc.atk != null ? sc.atk - pb : sc.dc != null ? sc.dc - 8 - pb : 0;
        if (mod) dice += (mod > 0 ? '+' : '') + mod;
      }
      return { avg: _sktDiceAvg(dice), dice, type: types[i] || types[0] || '' };
    });
    const isAtk = (s.spellAttack || []).length > 0, save = (s.savingThrow || [])[0];
    // Magic Missile: no roll at all — three darts of 1d4 + 1 force, one more
    // for each slot level above 1st, every one a hit.
    if (s.name === 'Magic Missile'){
      const n = 3 + up;
      out.push({ name: s.name + (castAt > lvl ? ' (' + ord(castAt) + ' level)' : ''), spellName: s.name, monsterSpell: true, spellLevel: lvl,
        toHit: 'auto', save: null, parts: [{ avg: _sktDiceAvg(n + 'd4+' + n), dice: n + 'd4+' + n, type: 'force' }], alt: null, altLabel: '', recharge: null,
        uses: sp.per === 'day' ? sp.n : 0, slotLevel: sp.per === 'slot' ? sp.level : 0, slotMax: sp.per === 'slot' ? sp.n : 0,
        ranged: true, group: 'spell', spell: true, magical: true, effect: n + ' darts, all to one target here' });
      return;
    }
    if (!isAtk && !save) return;
    const ab = save ? save.charAt(0).toUpperCase() + save.slice(1) : '';
    // Its effect again on later turns while it concentrates, for an action
    // and no use (Call Lightning's next bolt, Heat Metal's Bonus Action):
    // the Turn View offers the row again then. Not one whose repeat rolls
    // dice of its own (Witch Bolt's 1d12).
    const rep = typeof csRepeatOf === 'function' ? csRepeatOf(s) : null;
    out.push({
      name: s.name + (castAt > lvl ? ' (' + ord(castAt) + ' level)' : ''), spellName: s.name, monsterSpell: true, spellLevel: lvl,
      toHit: isAtk && atk != null ? (atk >= 0 ? '+' : '') + atk : null,
      save: !isAtk && save && sc.dc != null ? { dc: sc.dc, ability: ab, half: /half as much|half damage/i.test(txt) } : null,
      parts, alt: null, altLabel: '', recharge: null,
      ...(cond && !isAtk ? { cond, effect: parts.length ? '' : sktCondText(cond) } : {}),
      conc: !!(((s.duration || [])[0] || {}).concentration), ...(rep && !rep.dice ? { again: rep.act } : {}),
      uses: sp.per === 'day' ? sp.n : 0, slotLevel: sp.per === 'slot' ? sp.level : 0, slotMax: sp.per === 'slot' ? sp.n : 0,
      // A spell: Magic Resistance applies to its save, and its damage is magical.
      ranged: /\bR\b/.test((s.spellAttack || []).join(' ')), group: 'spell', spell: true, magical: true, bonusAction,
    });
  });
  return out;
}
// What a failed save against a spell does, when the spell neither damages
// nor gives a condition: "must succeed on a Wisdom saving throw or follow
// the command on its next turn" → "follow the command on its next turn";
// "must make a Wisdom saving throw. On a failed save, it pursues…" → "it
// pursues…". Null for one whose save isn't the casting's (Light's held
// object, Detect Thoughts' deeper probe, Power Word Stun's later saves), a
// ritual, a reaction, or one that takes longer than a Bonus Action.
function sktSpellFailText(s){
  if (!s || !(s.savingThrow || []).length) return null;
  const unit = (((s.time || [])[0]) || {}).unit;
  if (unit !== 'action' && unit !== 'bonus') return null;
  if ((s.meta && s.meta.ritual) || s.ritual) return null;
  const plain = (s.entries || []).filter(e => typeof e === 'string').join(' ').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1').replace(/\s+/g, ' ');
  const sents = plain.split(/(?<=[.!?])\s+/);
  const i = sents.findIndex(z => /saving throw/i.test(z));
  if (i < 0) return null;
  const x = sents[i];
  if (/^(if|until|when|at the (?:start|end))\b/i.test(x) || /\bat the end of each of\b/i.test(x) || !/\b(?:must (?:succeed on|make)|makes)\b/i.test(x)) return null;
  const cut = t => { t = t.replace(/[.:\s]+$/, ''); if (t.length <= 140) return t; const k = t.lastIndexOf(' ', 138); return t.slice(0, k > 60 ? k : 138) + '…'; };
  const or = /saving throws?\b[^.;]*?,?\s+or\s+(.+)$/i.exec(x);
  const on = sents.slice(i + 1, i + 3).map(z => /^On a failed save,?\s*(.+)$/i.exec(z)).find(Boolean);
  if (on) return cut(on[1]);
  // ("or be affected by this spell": what that is, if anything, comes after)
  return or ? cut(or[1]) : 'its effect (see the spell)';
}
// "• 1: Charm Ray wis DC 16.  13 (3d8) Psychic damage, and the target has the
// Charmed condition…  Half damage only." → one entry per numbered ray.
function _sktRayTable(desc){
  const ABIL = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
  const out = [];
  const re = /•[\s\x04]*(\d+)\s*[:.][\s\x04]*([^•]+)/g;
  let m;
  while ((m = re.exec(desc))){
    const body = m[2].trim();
    const nm = (/^([A-Z][\w'’\- ]*?(?:Ray|Gaze|Beam|Bolt))\b/.exec(body) || /^([^.]+?)\s+(?:str|dex|con|int|wis|cha)\s+DC/i.exec(body) || /^([^.:]+)/.exec(body))[1].trim();
    const s24 = /\b(str|dex|con|int|wis|cha)\s+DC\s*(\d+)/i.exec(body), s14 = /DC\s*(\d+)\s+(\w+)\s+saving throw/i.exec(body);
    const parts = _sktDamageClauses(body).map(p => ({ avg: p.avg, dice: p.dice, type: p.type }));
    // (as the readers want it: "wis DC 16, one creature."; "fall asleep and remain unconscious")
    const plain = body.replace(/\x04/g, '').replace(/\b((?:str|dex|con|int|wis|cha) DC \d+)(?: \([^)]*\))?\./i, '$1, one creature.').replace(/\bfall asleep and remain unconscious\b/i, 'fall unconscious');
    const rc = sktSaveCondition(plain, 0) || sktTagCond(plain), mv = sktMoveOf(plain, true);
    if (rc && /\b(?:condition|effect) ends if (?:the target|the creature|it) takes damage\b|\bawakens if it takes damage\b|\bor until it takes damage\b/i.test(body)) rc.endsOnDamage = true;
    if (rc && rc.cond === 'Poisoned' && sktNoHealOf(body)) rc.noHeal = true;
    out.push({ n: +m[1], name: nm, cond: rc || null, ...(mv ? { pushSave: { ft: mv.ft, max: mv.max } } : {}), dc: s24 ? +s24[2] : s14 ? +s14[1] : null, ability: s24 ? ABIL[s24[1].toLowerCase()] : s14 ? s14[2] : '',
               parts, half: /half damage|half as much/i.test(body),
               effect: body.replace(/^[^.]*?DC\s*\d+[^.]*\.\s*/i, '').replace(/\s+/g, ' ').slice(0, 220) });
  }
  return out;
}
// Damage that goes on, each turn, until something ends it — none of it a
// condition: 2024's Burning ("If the target is a creature or a flammable
// object, it starts Burning": 1d4 fire at the start of each of its turns,
// until it drops prone and rolls as an action, or is doused; a salamander's
// "starts Burning, taking 5 (1d10) Fire damage"), a 2014 fire elemental's
// touch ("it ignites. Until a creature takes an action to douse the fire,
// the target takes 5 (1d10) fire damage at the start of each of its turns"),
// alchemist's fire ("A creature can end this damage by using its action to
// make a successful DC 10 Dexterity check"), acid or sap ("be covered in
// acid for 1 minute … A creature covered in the acid takes 26 (4d12) acid
// damage at the start of each of its turns. A creature can use its action to
// scrape…"). Not what burns only an unattended object, nor what a grapple, a
// swallow, a condition or an attached creature does (each has its own).
// → { key, label, parts, whose, at: 'start', check?: { dc, ab }, left? } or null.
function sktOngoingOf(desc){
  const s = String(desc || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1').replace(/\s+/g, ' ');
  const T = '(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)';
  const D = '\\b(\\d+)(?: \\((\\d*d\\d+(?:\\s*[+−-]\\s*\\d+)?)\\))? ' + T + ' damage';
  const part = (m, j) => ({ avg: +m[j], dice: String(m[j + 1] || m[j]).replace(/\s+/g, '').replace(/−/g, '-'), type: m[j + 2].toLowerCase() });
  // (nor one of a table's: a kobold inventor's inventions, rolled for)
  if (/\bswallow|\bengulf|\battache[sd]\b|\bgrappl/i.test(s) || /•/.test(s)) return null;
  // 2024's Burning (a magmin's "a creature or a flammable object that isn't
  // being worn or carried"; not a devil's "If the target is a flammable object
  // that isn't being worn or carried": only an object)
  const b = /\b(?:the target|it|each creature[^.]*?|creatures[^.]*?) starts? Burning\b(?:, taking (\d+) \((\d*d\d+)\) Fire damage at the start of each of its turns)?/i.exec(s);
  if (b && !/\bIf the target is a flammable object that isn['’]t being worn or carried, it starts Burning\b/i.test(s))
    return { key: 'Burning', label: 'burning', parts: [b[1] ? { avg: +b[1], dice: b[2], type: 'fire' } : { avg: 2, dice: '1d4', type: 'fire' }], whose: 'target', at: 'start', burning: true };
  const m = new RegExp('\\btak(?:es|ing|e) ' + D + ' at the start of each of (its|the target[\'’]s) turns?\\b', 'i').exec(s)
         || new RegExp('^(?:Hit: )?' + D + ' at the start of each of (its|the target[\'’]s) turns?\\b', 'i').exec(s.replace(/^.*?\bHit:\s*/i, ''));
  if (!m) return null;
  // (a bebilith's: only once a creature "drops to zero hit points because of this attack")
  if (/\bdrops to (?:zero|0) hit points because of this attack\b/i.test(s)) return null;
  const fire = /\bignites?\b|\bdouse\b|\bextinguish|\bflames? cling|\bcatches fire\b|\bput out the fire\b/i.test(s);
  const cov = /\bcovered (?:in|with) ([a-z ]*?(?:acid|sap|slime))\b/i.exec(s);
  if (!fire && !cov) return null;
  const out = { key: fire ? 'fire' : 'covered', label: fire ? 'on fire' : 'covered in ' + cov[1].replace(/^(?:a patch of |corrosive |acidic )/i, '').toLowerCase(), parts: [part(m, 1)], whose: 'target', at: 'start' };
  const ck = /\bDC (\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) check\b/i.exec(s);
  if (ck) out.check = { dc: +ck[1], ab: ck[2].slice(0, 3).toLowerCase() };
  if (/\bfor 1 minute\b/i.test(s)) out.left = 10;
  return out;
}
// A hit that attaches the attacker to its target: a stirge's ("the stirge
// attaches to the target. While attached, the stirge doesn't attack.
// Instead, at the start of each of the stirge's turns, the target loses 5
// (1d4 + 3) hit points due to blood loss … It does so after it drains 10 hit
// points of blood from the target or the target dies. A creature, including
// the target, can use its action to detach the stirge"), a 2024 stirge's 5
// (2d4) necrotic, a wretched's, a space eel's; a giant tick's or a
// darkmantle's, which hurt nothing more but take "a successful DC 13
// Strength check" to pull off (the darkmantle "has advantage on its attack
// rolls" against it meanwhile).
// → { parts, lose?, cap?, check?: { dc, ab }, adv?, noAtk } or null.
function sktAttachOf(desc){
  const s = String(desc || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1').replace(/\s+/g, ' ');
  if (!/\battaches to the target\b/i.test(s)) return null;
  const T = '(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)';
  const D = '\\b(\\d+)(?: \\((\\d*d\\d+(?:\\s*[+−-]\\s*\\d+)?)\\))? ' + T + ' damage';
  const part = (avg, dice, type) => ({ avg: +avg, dice: String(dice || avg).replace(/\s+/g, '').replace(/−/g, '-'), type: String(type || '').toLowerCase() });
  const out = { parts: [] };
  let m = new RegExp('\\btakes ' + D + ' at the start of each of (?:the [^.,]+?[\'’]s|its) turns\\b', 'i').exec(s)
       || new RegExp('\\bat the start of each of the [^.,]+?[\'’]s turns, the target takes ' + D, 'i').exec(s);
  if (m) out.parts = [part(m[1], m[2], m[3])];
  // (a 2014 stirge's: hit points lost, not damage — nothing resists it)
  else if ((m = /\bat the start of each of the [^.,]+?[’']s turns, the target loses (\d+) \((\d*d\d+(?:\s*[+−-]\s*\d+)?)\) hit points\b/i.exec(s))){ out.parts = [part(m[1], m[2], '')]; out.lose = true; }
  const cap = /\bafter it drains (\d+) hit points\b/i.exec(s); if (cap) out.cap = +cap[1];
  const ck = /\bsuccessful (?:DC )?(\d+) (Strength|Dexterity)(?: \((?:Athletics|Acrobatics)\))? check\b/i.exec(s);
  if (ck) out.check = { dc: +ck[1], ab: ck[2].slice(0, 3).toLowerCase() };
  if (/\bWhile attached to (?:the|a) target, the [^.,]+? can attack (?:no other creature except|only) the target but has advantage on its attack rolls\b/i.test(s)) out.adv = true;
  out.noAtk = /\bWhile attached, the [^.,]+? (?:doesn['’]t attack|can['’]t attack)\b/i.test(s) ? 'all'
    : /\bWhile attached, the [^.,]+? can['’]t make ([A-Z][\w ]*?) attacks\b/.test(s) ? /\bWhile attached, the [^.,]+? can['’]t make ([A-Z][\w ]*?) attacks\b/.exec(s)[1] : '';
  return out;
}
// What a swallow does, off its text: a behir's ("the target is also swallowed,
// and the grapple ends. While swallowed, the target is blinded and
// restrained, it has Cover against attacks and other effects outside the
// behir, and it takes 21 (6d6) acid damage at the start of each of the
// behir's turns … If the behir takes 30 damage or more on a single turn from
// the swallowed creature, the behir must succeed on a DC 14 Constitution
// saving throw at the end of that turn or regurgitate the creature … If the
// behir dies, a swallowed creature is no longer restrained by it and can
// escape from the corpse by using 15 feet of movement, exiting prone"). A
// bakunawa's "At the start of each of the bakunawa's turns, each swallowed
// creature takes 10 (3d6) lightning damage"; a 2024 toad's acid "at the end
// of each of the toad's turns"; a 2024 frog's once, "At the end of the frog's
// next turn", after which it disgorges what it swallowed. A kraken's, a
// beanstalk wurm's: restrained, not blinded.
// → { parts, at: 'start'|'end', whose: 'source'|'target', once?, blinded,
//     regurg: { dmg, dc } | null, escapeFt } or null.
function sktSwallowOf(desc){
  const s = String(desc || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1').replace(/\s+/g, ' ');
  if (!/\bswallow(?:s|ed)?\b/i.test(s) || !/\brestrained\b/i.test(s)) return null;
  const T = '(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)';
  const D = '(\\d+)(?: \\((\\d*d\\d+(?:\\s*[+−-]\\s*\\d+)?)\\))? ' + T + ' damage';
  const part = (m, j) => m[j] == null ? null : { avg: +m[j], dice: String(m[j + 1] || m[j]).replace(/\s+/g, '').replace(/−/g, '-'), type: m[j + 2].toLowerCase() };
  let m = new RegExp('\\btakes? ' + D + '(?:,? (?:and|plus) ' + D + ')? at the (start|end) of each of (its|the target[\'’]s|[^.,]+?[\'’]s) turns?\\b', 'i').exec(s), out;
  if (m) out = { parts: [part(m, 1), part(m, 4)].filter(Boolean), at: m[7].toLowerCase(), whose: /^(its|the target)/i.test(m[8]) ? 'target' : 'source' };
  else if ((m = new RegExp('\\bAt the (start|end) of each of (its|the [^.,]+?[\'’]s) turns, (?:each|a|the) swallowed (?:target|creature) takes ' + D + '(?:,? (?:and|plus) ' + D + ')?', 'i').exec(s)))
    out = { parts: [part(m, 3), part(m, 6)].filter(Boolean), at: m[1].toLowerCase(), whose: 'source' };
  else if ((m = new RegExp('\\bAt the (start|end) of (?:the [^.,]+?[\'’]s|its) next turn, the swallowed (?:target|creature) takes ' + D, 'i').exec(s)))
    out = { parts: [part(m, 2)], at: m[1].toLowerCase(), whose: 'source', once: true };
  else out = { parts: [], at: 'start', whose: 'source' };
  out.blinded = /\bswallowed[^.]*\bblinded\b|\bblinded and restrained\b/i.test(s);
  const r = /\btakes (\d+) damage or more on a single turn from (?:the swallowed creature|a swallowed creature|a creature inside it)[^.]*?\b(?:DC )?(\d+) Constitution saving throw/i.exec(s);
  out.regurg = r ? { dmg: +r[1], dc: +r[2] } : null;
  const e = /\busing (\d+) feet of movement\b/i.exec(s);
  out.escapeFt = e ? +e[1] : null;
  return out;
}
// What an engulf does, off its text — a swallow by another name: a gelatinous
// cube's ("the creature takes 10 (3d6) acid damage and is engulfed. The
// engulfed creature can't breathe, is restrained, and takes 21 (6d6) acid
// damage at the start of each of the cube's turns … An engulfed creature can
// try to escape by taking an action to make a DC 12 Strength check"), a
// shambling mound's ("The engulfed target is blinded, restrained, and unable
// to breathe, and it must succeed on a DC 14 Constitution saving throw at the
// start of each of the mound's turns or take 13 (2d8 + 4) bludgeoning
// damage"), a mud hulk's or a groff's (escaped by repeating the save at the
// end of each of its turns), a dream eater's, a mantrap's ("trapped inside the
// mantrap's leafy jaws"). → sktSwallowOf's, with { verb, escape?: { how:
// 'check'|'save', dc, ab, at? }, first?: parts at once, saveEach?: { dc, ab } }.
function sktEngulfOf(desc){
  const s = String(desc || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1').replace(/\s+/g, ' ');
  if (!/\bengulf(?:s|ed)?\b|\btrapped inside\b/i.test(s) || !/\brestrained\b/i.test(s) || /\battaches to the target\b/i.test(s)) return null;
  const verb = /\bengulf(?:s|ed)\b/i.test(s) && !/\btrapped inside\b/i.test(s) ? 'engulfed' : 'trapped';
  const T = '(acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder)';
  const D = '(\\d+)(?: \\((\\d*d\\d+(?:\\s*[+−-]\\s*\\d+)?)\\))? ' + T + ' damage';
  const part = (m, j) => ({ avg: +m[j], dice: String(m[j + 1] || m[j]).replace(/\s+/g, '').replace(/−/g, '-'), type: m[j + 2].toLowerCase() });
  const AB = { strength: 'str', dexterity: 'dex', constitution: 'con', intelligence: 'int', wisdom: 'wis', charisma: 'cha' };
  const out = { verb, parts: [], at: 'start', whose: 'source' };
  let m = new RegExp('\\btakes? (?:an additional )?' + D + ' at the (start|end) of each of (its|the target[\'’]s|[^.,]+?[\'’]s?) turns?\\b', 'i').exec(s);
  if (m){ out.parts = [part(m, 1)]; out.at = m[4].toLowerCase(); out.whose = /^(its|the target)/i.test(m[5]) ? 'target' : 'source'; }
  // (a shambling mound's: a save each turn, failed, the damage)
  else if ((m = new RegExp('\\bmust succeed on a DC (\\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw at the (start|end) of each of (the [^.,]+?[\'’]s?|its) turns or take ' + D, 'i').exec(s))){
    out.parts = [part(m, 5)]; out.at = m[3].toLowerCase(); out.whose = /^its/i.test(m[4]) ? 'target' : 'source'; out.saveEach = { dc: +m[1], ab: AB[m[2].toLowerCase()] };
  }
  out.blinded = s.split(/(?<=\.)\s+/).some(x => /\b(?:engulfed|trapped)\b/i.test(x) && /\bblinded\b/i.test(x));
  // and what it takes at once: "the creature takes 10 (3d6) acid damage and is engulfed"
  const f = new RegExp('\\b(?:takes|immediately takes) ' + D + '(?:,)? (?:and )?is engulfed\\b|\\bthe target immediately takes ' + D, 'i').exec(s);
  if (f) out.first = [f[1] ? part(f, 1) : part(f, 4)];
  let e = /\bescape by (?:taking an action to make|making) a DC (\d+) (Strength|Dexterity)(?: \((?:Athletics|Acrobatics)\))? check\b/i.exec(s);
  if (e) out.escape = { how: 'check', dc: +e[1], ab: AB[e[2].toLowerCase()] };
  else if ((e = /\bescapes at the (start|end) of its turn by making a DC (\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw\b/i.exec(s)))
    out.escape = { how: 'save', dc: +e[2], ab: AB[e[3].toLowerCase()], at: e[1].toLowerCase() };
  else if (/\b(?:can )?repeats? the sav(?:ing throw|e) at the end of (?:each of )?its turns\b/i.test(s)){
    const sv = /\bDC (\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw\b/i.exec(s) || /\b(str|dex|con|int|wis|cha) DC (\d+)\b/i.exec(s);
    if (sv) out.escape = /^\d/.test(sv[1]) ? { how: 'save', dc: +sv[1], ab: AB[sv[2].toLowerCase()], at: 'end' } : { how: 'save', dc: +sv[2], ab: sv[1].toLowerCase(), at: 'end' };
  }
  out.regurg = null; out.escapeFt = null;
  return out;
}
// A swallow, as the Turn View rolls it: a 2024 behir's or purple worm's save
// (failed, it swallows), a 2014 purple worm's bite ("must succeed on a DC 19
// Dexterity saving throw or be swallowed"), a 2014 behir's or toad's Swallow
// ("makes one bite attack against a Medium or smaller target it is
// grappling. If the attack hits, the target is swallowed": its bite, rolled),
// a 2024 toad's ("The toad swallows a Medium or smaller target it is
// grappling": no roll). The condition carries `swallow` (sktSwallowOf), which
// the tracker's _swallow reads. None of it was read: a 2024 behir's only
// blinded, the rest nothing.
function _sktSwallowParsed(parsed, a, siblings){
  const d = String((a && a.desc) || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1');
  const sw = sktSwallowOf(d) || sktEngulfOf(d); if (!sw) return parsed;
  const cond = () => ({ cond: 'Restrained', swallow: sw });
  // (a shambling mound's: "engulfs a Medium or smaller creature Grappled by
  // it" — no roll; the DC 14 save in it is each turn's, not this)
  if (sw.verb && /\bengulfs an? [^.]*?creature grappled by (?:it|her|him|them)\b/i.test(d))
    return { name: a.name, recharge: null, uses: 0, toHit: 'auto', save: null, parts: [], alt: null, altLabel: '', ranged: false, effect: 'Engulfs a creature it is grappling', swallowHit: cond() };
  if (parsed && parsed.save && !parsed.toHit){
    // (what it takes at once — a cube's 10 (3d6) acid — was the text's, not rolled)
    if (sw.first && !(parsed.parts || []).length) parsed.parts = sw.first.map(p => Object.assign({}, p));
    return Object.assign(parsed, { cond: cond(), effect: sw.verb || 'swallowed' });
  }
  if (parsed && parsed.toHit){
    const sv = /\bDC (\d+) (Strength|Dexterity|Constitution|Wisdom) saving throw or (?:be |become )?(?:swallowed|[^.]*?\bengulfed)\b/i.exec(d);
    const AB = { strength: 'STR', dexterity: 'DEX', constitution: 'CON', wisdom: 'WIS' };
    if (sv) parsed.swallowHit = Object.assign(cond(), { dc: +sv[1], ability: AB[sv[2].toLowerCase()] });
    // (a kraken's, Slarkrethel's: "that creature is swallowed"; a bloodfin's
    // "Hit: The bloodfin swallows the target"; a mantrap's "Hit: The target is
    // trapped inside the mantrap's leafy jaws")
    else if (/\b(?:the target|the creature|that creature|it) is (?:also )?(?:swallowed|trapped inside)\b|\bswallows the target\b/i.test(d)) parsed.swallowHit = cond();
    return parsed;
  }
  // (a blob of annihilation's: "str DC 23, each creature or object whose space
  // the blob enters … The target is engulfed" — a save with no damage, unread)
  const xs = !parsed && sw.verb && /\b(str|dex|con|int|wis|cha) DC (\d+)\b/i.exec(d);
  if (xs){
    const FULL = { str: 'Strength', dex: 'Dexterity', con: 'Constitution', int: 'Intelligence', wis: 'Wisdom', cha: 'Charisma' };
    return { name: a.name, recharge: null, uses: 0, toHit: null, save: { dc: +xs[2], ability: FULL[xs[1].toLowerCase()], half: false }, parts: (sw.first || []).map(p => Object.assign({}, p)), alt: null, altLabel: '', effect: sw.verb, cond: cond() };
  }
  // (a bloodfin's: "+9 to hit … Hit: The bloodfin swallows the target" — the
  // regurgitating save a paragraph on read as the attack's own, and nothing parsed)
  const th = /([+-]\s*\d+)\s+to hit\b/i.exec(d);
  if (!parsed && th && /\bHit:\s*[^.]*\bswallow/i.test(d))
    return { name: a.name, recharge: null, uses: 0, toHit: th[1].replace(/\s+/g, ''), save: null, parts: [], alt: null, altLabel: '', ranged: false, effect: 'Swallows the target', swallowHit: cond() };
  if (!parsed && /\bmakes (?:one|a) bite attack\b/i.test(d) && /\bIf the attack hits\b/i.test(d)){
    const b = (siblings || []).find(x => /^bite\b/i.test(String((x && x.name) || '')));
    const bp = b && sktParseMonsterAttack(b);
    if (bp && bp.toHit) return Object.assign(bp, { name: a.name, swallowHit: cond() });
  }
  if (!parsed && /^\s*[^.]*? swallows an? [^.]*?(?:target|creature) (?:it|she|he|they) (?:is|are) grappling\b/i.test(d))
    return { name: a.name, recharge: null, uses: 0, toHit: 'auto', save: null, parts: [], alt: null, altLabel: '', effect: 'Swallows a creature it is grappling', swallowHit: cond() };
  return parsed;
}
// When an attack's other damage is the one dealt ("or 2 (1d4) piercing damage
// if the swarm has half of its hit points or fewer", "…if the quaggoth is
// Bloodied", "…if the target is Bloodied", "…when used with two hands",
// "…at range", "…while enlarged", "…with shillelagh"): the parser kept it
// (alt) and nothing read it — a swarm at half its hit points bit for its
// full damage. → { kind: 'self'|'target'|'hands'|'range'|'other', label }.
function _sktAltWhen(parsed, desc){
  if (!parsed || !parsed.alt || !parsed.alt.length || parsed.alt.some(p => p.ifAdv)) return null;
  const d = String(desc || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1').replace(/\s+/g, ' ');
  let lab = String(parsed.altLabel || '');
  if (!lab || lab === 'alternate'){
    const q = parsed.alt[0], i = d.search(new RegExp('\\b' + q.avg + ' \\(' + String(q.dice).replace(/\+/g, ' ?\\+ ?').replace(/-/g, ' ?[−-] ?') + '\\)'));
    const after = i >= 0 ? d.slice(i).replace(/^\d+ \([^)]*\) [a-z]+ damage,? ?/i, '') : '';
    // (a bugbear chief's javelin: "9 (2d6 + 3) piercing damage in melee or 5 (1d6 + 3) piercing damage at range")
    lab = (/^((?:if|when|while|with|in|at|for)\b[^,.;—]*)/i.exec(after) || [])[1] || '';
  }
  lab = lab.trim();
  if (!lab) return null;
  const kind = /\bthe target is Bloodied\b|\bif the target (?:has|is at) half\b/i.test(lab) ? 'target'
    : /\bhalf (?:of )?its hit points\b|\bis Bloodied\b/i.test(lab) ? 'self'
    : /\b(?:two|both) (?:hands|claws)\b|\bwielded with two\b/i.test(lab) ? 'hands'
    : /^at range\b|\bto make a ranged attack\b|\bused to make a ranged\b/i.test(lab) ? 'range'
    : 'other';
  return { kind, label: lab.replace(/^(if|when|while) used\b/i, '$1 used') };
}
// "The dragon uses one of the following breath weapons: Lightning Breath …
// Repulsion Breath …": one action, two rows. Only the first breath's save was
// read, so a metallic dragon never had its sleep, slowing or repulsion. They
// share the recharge (`rechargeAs`).
function _sktBreathsOf(a){
  const d = String((a && a.desc) || '');
  if (!/^Breath Weapons?\b/.test(String((a && a.name) || '')) || !/\bone of the following\b/i.test(d)) return [a];
  // (\x04: the mark round an entry's name)
  const re = /(?:^|[\n.:•])[\s•*\x04]*((?:[A-Z][\w'’-]+ ){1,2}Breath)[.\x04]*\s+(?=[A-Z])/g, at = []; let m;
  while ((m = re.exec(d))) at.push([m.index, m.index + m[0].length, m[1]]);
  if (at.length < 2) return [a];
  const rech = (/\s*\([^)]*\)\s*$/.exec(a.name) || [''])[0];
  return at.map((x, k) => Object.assign({}, a, { name: x[2] + rech, desc: d.slice(x[1], k + 1 < at.length ? at[k + 1][0] + 1 : undefined).trim(), _of: a.name.replace(/\s*\([^)]*\)\s*$/, '') }));
}
function sktParseMonsterAttacks(raw){
  if (!raw) return [];
  const groups = [
    ['actions',           ''],
    ['bonus_actions',     'bonus'],
    ['legendary_actions', 'legendary'],
    ['reactions',         'reaction'],
  ];
  const out = [];
  groups.forEach(([key, tag]) => {
    [].concat(...(raw[key] || []).map(_sktBreathsOf)).forEach(a => {
      // (a swallow: what lands it, and what it does — _sktSwallowParsed)
      const parsed = _sktSwallowParsed(sktParseMonsterAttack(a), a, raw[key] || []);
      // (a reaction's "the attacker takes 13 (3d8) fire damage" is its
      // trigger's answer, not something to roll on its turn)
      if (parsed && !(tag === 'reaction' && parsed.autoDmg)){
        parsed.group = tag;
        if (a._of) parsed.rechargeAs = a._of;
        // (a brass dragon's sleep: "ends for a creature if the creature takes damage")
        if (parsed.cond && /\beffect ends (?:for (?:a|the) creature )?if (?:the creature|it) takes (?:any )?damage\b/i.test(a.desc)) parsed.cond.endsOnDamage = true;
        // what the hit does besides damage (prone, grappled…)
        if (parsed.toHit && !parsed.save){ const oh = sktOnHitCondition(a.desc); if (oh) parsed.onHit = oh; }
        // (a giant spider's venom: "If the poison damage reduces the target to
        // 0 hit points, the target is stable but poisoned for 1 hour … and is
        // paralyzed while poisoned in this way")
        if (/\bto 0 hit points\b[^.]*\bstable\b[^.]*\bpoisoned\b/i.test(a.desc) && /\bparalyzed\b/i.test(a.desc)) parsed.venom = true;
        if (parsed.swallowHit){ parsed.onHit = parsed.swallowHit; delete parsed.swallowHit; }
        // (a save failed: a bronze dragon's repulsion, a tree blight's root)
        if (parsed.save && !/^Eye Ray/i.test(a.name)){ const mv = sktMoveOf(a.desc, true); if (mv) parsed.pushSave = { ft: mv.ft, max: mv.max }; }
        if (parsed.save && !parsed.rays && !/^Eye Ray/i.test(a.name)){
          if (!parsed.cond){ const tg = sktTagCond(a.desc); if (tg) parsed.cond = tg; }
          if (!parsed.score){ const sl = sktScoreLossOf(a.desc); if (sl) parsed.score = sl; }
          // ("the target gains 1 Exhaustion level": a fomorian's hex, a sphinx's years)
          if (/(?:^|\.\s+|, and |failed save, )(?:On a failed save, )?(?:the target|the creature|it) (?:gains|suffers) (?:1|one) (?:Exhaustion level|level of exhaustion)(?! whenever)\b/i.test(String(a.desc).replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1'))) parsed.exh = 1;
        }
        const nh = sktNoHealOf(a.desc), nc = parsed.cond || parsed.onHit;
        if (nh && nc && nc.cond === 'Poisoned') nc.noHeal = true;
        else if (nh && nh.curse && parsed.toHit && !parsed.save && !nc) parsed.onHit = Object.assign({ cond: 'Unhealing' }, nh.dc ? { dc: nh.dc, ability: 'Constitution' } : {});
        else if (nh && nh.dur && parsed.toHit && !parsed.save) parsed.noHeal = nh.dur;
        else if (nh && nh.dur && parsed.save && !parsed.cond) parsed.cond = { cond: 'Unhealing', dur: nh.dur };
        // when its other damage is dealt (_sktAltWhen)
        { const aw = _sktAltWhen(parsed, a.desc); if (aw) parsed.altWhen = aw; }
        // …and damage that goes on each turn (sktOngoingOf: on fire, burning,
        // covered in acid): the hit's, or a failed save's
        // …or it latches on (sktAttachOf: a stirge, a tick, a darkmantle)
        const at = parsed.toHit && !parsed.save ? sktAttachOf(a.desc) : null;
        if (at) parsed.onHit = Object.assign({}, parsed.onHit || {}, { attach: at });
        const og = sktOngoingOf(a.desc);
        if (og && !(parsed.cond && (parsed.cond.dot || parsed.cond.swallow)) && !(parsed.onHit && (parsed.onHit.dot || parsed.onHit.swallow))){
          if (parsed.toHit && !parsed.save) parsed.onHit = Object.assign({}, parsed.onHit || {}, { ongoing: og });
          else if (parsed.save) parsed.ongoing = og;
        }
        // A hit that slows: "the target's Speed decreases by 10 feet until the
        // end of its next turn" (a frost giant's Great Bow), "…by 5 feet until
        // the start of the berserker's next turn". → { ft, at, whose }.
        if (parsed.toHit && !parsed.save){
          const sm = /\bSpeed decreases by (\d+) (?:feet|ft\.?) until the (start|end) of (its|the target['’]s|the [a-z][a-z ,'’-]*?['’]s) next turn\b/i.exec(String(a.desc || ''));
          if (sm) parsed.slowHit = { ft: +sm[1], at: sm[2].toLowerCase(), whose: /^(its|the target)/i.test(sm[3]) ? 'target' : 'src' };
          // "the target is pushed up to 15 feet straight away from the giant"
          // (a fire giant's Hammer Throw; a goristro's, Huge or smaller), and
          // "has Disadvantage on the next attack roll it makes before the end
          // of its next turn" (the same throw, an ettin's morningstar).
          const d1 = String(a.desc || '');
          const mv = sktMoveOf(d1);
          if (mv && !mv.dc) parsed.pushHit = { ft: mv.ft, max: mv.max };
          // (a balor's whip: "must succeed on a DC 20 Strength saving throw or be pulled")
          else if (mv && !parsed.onHit) parsed.onHit = Object.assign({ cond: mv.prone ? 'Prone' : null, push: mv.ft, dc: mv.dc, ability: mv.ability.slice(0, 3).toUpperCase() }, mv.max ? { pushMax: mv.max } : {});
          if (/\bhas Disadvantage on the next attack roll it makes before the end of its next turn\b/i.test(d1)) parsed.disNext = true;
          // A worg's bite: "the next attack roll made against the target before
          // the start of the worg's next turn has Advantage"
          const nx = /\bnext attack roll made against (?:the|this|that) target before the (start|end) of [^.]*? next turn has advantage\b/i.exec(d1);
          if (nx) parsed.advHit = nx[1].toLowerCase();
          // (what it takes away for a while: reactions, attacks at disadvantage…)
          if (!parsed.onHit && !parsed.slowHit){ const tg = sktTagCond(d1, true); if (tg) parsed.onHit = tg; }
          // "…and the pirate has Advantage on the next attack roll it makes
          // before the end of this turn" (a 2024 pirate captain's Rapier)
          if (/\bhas Advantage on the next attack roll it makes before the end of this turn\b/i.test(d1)) parsed.advNext = true;
          // A 2024 charge, in the attack: "If the ox moved at least 20 feet
          // straight toward the target immediately before the hit, the target
          // takes an extra 7 (2d6) piercing damage, and …" (what else it does
          // is the hit's condition, `when` that it moved).
          const cs = d1.split(/(?<=\.)\s+/).find(x => /\bstraight towards? (?:it|the target|this target|that target) immediately before\b/i.test(x));
          const cm = cs && /\bmoved (?:at least )?(\d+)\+? (?:feet|ft\.?) straight towards?\b/i.exec(cs);
          if (cm){
            parsed.charge = { ft: +cm[1] };
            const ex = _SKT_EXTRA_RE.exec(cs); if (ex){ parsed.charge.dice = ex[1].replace(/\s+/g, ''); if (ex[2]) parsed.charge.type = ex[2].toLowerCase(); }
          }
        }
        // How far it reaches, and how far it throws or shoots: "reach 5 ft.
        // or range 30/120 ft." — the turn view's long range and out of reach.
        if (parsed.toHit){
          // (The books' own slips too: "ranged 150/600 ft.", "reach 60/240 ft."
          // on a thrown rock, a line break after "range".)
          const d0 = String(a.desc || ''), rm = /\breach\s+(\d+)(?:\s*\/\s*(\d+))?\s*(?:ft|feet)/i.exec(d0), gm = /\branged?\s+(\d+)(?:\s*\/\s*(\d+))?\s*(?:ft|feet)/i.exec(d0);
          if (rm && rm[2]) parsed.range = [+rm[1], +rm[2]];
          else if (rm) parsed.reach = +rm[1];
          if (gm) parsed.range = [+gm[1], +(gm[2] || gm[1])];
        }
        out.push(parsed);
      }
    });
  });
  // A 2014 charge, a pounce, a trampling charge — a trait: "If the boar moves
  // at least 20 feet straight toward a target and then hits it with a tusk
  // attack on the same turn, the target takes an extra 3 (1d6) slashing
  // damage. If the target is a creature, it must succeed on a DC 11 Strength
  // saving throw or be knocked prone." Put on the attack it names (any melee
  // one for "a melee weapon attack"). 104 stat blocks, and none of it was done.
  //   → attack.charge = { ft, dice?, type?, dc?, ability?, cond?, follow?, trait }
  const norm = s => String(s || '').toLowerCase().replace(/\s*\(.*$/, '').replace(/\s+attack$/, '').replace(/s$/, '').trim();
  (raw.special_abilities || []).forEach(tr => {
    const d = String((tr && tr.desc) || '');
    let m = /\bmoves at least (\d+) (?:feet|ft\.?) straight toward (?:a|an|the) (?:target|creature|enemy|foe),? (?:and )?(?:then )?hits (?:it |that (?:target|creature) )?(?:with )?(?:an? |its |his |her |their )?(.+?) on the same turn\b/i.exec(d);
    // (an aarakocra's or a peryton's Dive Attack: "is flying and dives at least
    // 30 feet straight toward a target and then hits it with a melee weapon attack")
    const dv = m ? null : /\bdives at least (\d+) feet (?:straight )?toward a target,? and then hits (?:(?:it|that target) )?with an? ([a-z ]+?) attack,? the attack deals an extra\b/i.exec(d);
    if (dv) m = dv;
    if (!m) return;
    const w = norm(m[2]), any = /^melee(?: weapon)?$/.test(w);
    const ch = { ft: +m[1], trait: String(tr.name || 'Charge').replace(/\s*\(.*$/, ''), ...(dv ? { dive: true } : {}) };
    const ex = _SKT_EXTRA_RE.exec(d); if (ex){ ch.dice = ex[1].replace(/\s+/g, ''); if (ex[2]) ch.type = ex[2].toLowerCase(); }
    const sv = /\bDC (\d+) (Strength|Dexterity|Constitution) saving throw or be (?:[^.]*? and )?knocked prone\b/i.exec(d);
    if (sv){ ch.dc = +sv[1]; ch.ability = sv[2].slice(0, 3).toUpperCase(); ch.cond = 'Prone'; }
    const fo = /\bIf the target is prone, ([^.]*)\./i.exec(d); if (fo) ch.follow = fo[1];
    out.forEach(a => {
      if (!a.toHit || a.save || a.charge || a.ranged) return;
      if (!any && norm(a.name) !== w) return;
      a.charge = ch;
    });
  });
  // An action that is one of its attacks with more on the hit: "The myrmidon
  // makes one Flail attack. On a hit, the target takes an extra 18 (4d8)
  // lightning damage, and the target must succeed on a DC 13 Constitution
  // saving throw or be Stunned…", Barachiel's Purifying Flames (+45 fire, +45
  // radiant), Sarevok's Assassin's Strike. Read as a bare save, the flail and
  // its lightning lost, or not read at all (12 actions). → the weapon's row
  // with the extra added, under the action's own name, recharge and uses.
  groups.slice(0, 2).forEach(([key, tag]) => (raw[key] || []).forEach(a => {
    const d = String((a && a.desc) || '').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1').replace(/\s+/g, ' ');
    if (/^Multiattack/i.test(String(a.name || '')) || /\bHit:/.test(d)) return;
    const m = /\bmakes? (?:one|a|an) ([A-Za-z][\w' -]*?)(?: or [A-Za-z][\w' -]*?)? attack\b/i.exec(d);
    const xs = m && /\b(?:extra|additional) (\d+ \(\d+d\d+[^)]*\) [A-Za-z]+ damage(?:,? (?:plus|and) \d+ \(\d+d\d+[^)]*\) [A-Za-z]+ damage)?)/i.exec(d);
    if (!xs) return;
    const base = out.find(o => o.toHit && !o.save && o.group !== 'legendary' && o.group !== 'reaction' && norm(o.name) === norm(m[1]));
    if (!base) return;
    // (the name, its recharge and uses, read as any action's are)
    const head = sktParseMonsterAttack({ name: a.name, desc: 'Melee Weapon Attack: +0 to hit, reach 5 ft., one target. Hit: 1 (1d4) piercing damage.' });
    if (!head) return;
    // ("If he hits the target and has advantage on the attack roll, then he deals an additional 21 (6d6) poison damage")
    const sen = d.slice(d.lastIndexOf('.', xs.index) + 1, xs.index), adv = /\badvantage on the attack roll\b/i.test(sen) || undefined;
    const extra = _sktDamageClauses(xs[1]).map(p => ({ avg: p.avg, dice: p.dice, type: p.type, ifAdv: adv }));
    if (!extra.length) return;
    // (what the hit does besides: the text from its extra damage on, read as a hit's)
    const oh = sktOnHitCondition('Hit: ' + d.slice(xs.index));
    const row = Object.assign({}, base, {
      name: head.name, recharge: head.recharge, uses: head.uses, group: tag, via: base.name,
      parts: (base.parts || []).map(p => Object.assign({}, p)).concat(extra),
    });
    if (oh) row.onHit = Object.assign({}, base.onHit || {}, oh);
    const i = out.findIndex(o => o.group === tag && o.name === head.name);
    if (i >= 0) out[i] = row; else out.push(row);
  }));
  return out;
}
const _SKT_EXTRA_RE = /\b(?:takes?|the attack deals) an extra (?:\d+ \()?(\d+d\d+(?:\s*[+\-]\s*\d+)?)\)?(?: (acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder))? damage/i;

// Feet across a square grid, `dx`/`dy` in squares, by the map's diagonal rule:
//   'five'   — every square 5 ft, diagonals included (the Player's Handbook;
//              the default, and what every other VTT defaults to as well);
//   'alt'    — diagonals alternate 5 ft and 10 ft (the DMG's optional rule,
//              p. 252), for movement and for measuring range alike;
//   'euclid' — the straight line, to the nearest square.
// Whole squares for the first two: a move is so many squares entered.
const SKT_DIAG_RULES = [
  ['five',   '5 ft each',  'Every square is 5 ft, diagonals included (Player\'s Handbook)'],
  ['alt',    '5-10-5',     'Diagonals alternate 5 ft and 10 ft (DMG optional rule)'],
  ['euclid', 'True distance', 'The straight-line distance, to the nearest square'],
];
// The hex a point is in, on the battle map's hex grid: flat-topped hexes
// cs wide, odd columns half a hex lower, shifted by the Align offset (offX,
// offY, already in stage pixels). → {q, r}.
function sktHexAt(px, py, cs, offX, offY){
  const s = cs / 2, h = s * Math.sqrt(3), colStep = s * 1.5;
  const x = px - (offX || 0), y = py - (offY || 0);
  const approxQ = Math.round(x / colStep);
  let best = null, bestD = Infinity;
  for (let dq = -1; dq <= 1; dq++){
    const q = approxQ + dq, yShift = (q & 1) ? h / 2 : 0;
    const approxR = Math.round((y - yShift - h / 2) / h);
    for (let dr = -1; dr <= 1; dr++){
      const r = approxR + dr, cx = q * colStep, cy = yShift + r * h + h / 2;
      const d = (cx - x) * (cx - x) + (cy - y) * (cy - y);
      if (d < bestD){ bestD = d; best = { q, r }; }
    }
  }
  return best;
}
// Hexes walked from the hex one point is in to the other's. A move on a hex
// grid is so many hexes entered; the straight-line distance over a hex's
// width, which the map and the Turn View used, came up short on any line
// off the grid's axes — eight hexes out along a zig-zag row measured 35 ft.
function sktHexSteps(x0, y0, x1, y1, cs, offX, offY){
  const cube = c => { const x = c.q, z = c.r - (c.q - (c.q & 1)) / 2; return [x, -x - z, z]; };
  const a = cube(sktHexAt(x0, y0, cs, offX, offY)), b = cube(sktHexAt(x1, y1, cs, offX, offY));
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}
// prevDiag: diagonal squares already moved this turn. Under 5-10-5 every
// second diagonal of the whole move costs 10 ft, not of each drag — a token
// walked one diagonal square at a time paid 5 ft for every one of them.
function sktGridFeet(dx, dy, rule, ftPerCell, prevDiag){
  const ft = +ftPerCell > 0 ? +ftPerCell : 5;
  const a = Math.abs(+dx || 0), b = Math.abs(+dy || 0);
  if (rule === 'euclid') return Math.round(Math.hypot(a, b)) * ft;
  const x = Math.round(a), y = Math.round(b);
  if (rule === 'alt'){ const d = Math.min(x, y), p = Math.max(0, Math.round(+prevDiag || 0)); return (Math.max(x, y) + Math.floor((p + d) / 2) - Math.floor(p / 2)) * ft; }
  return Math.max(x, y) * ft;
}
// The diagonal squares in a move of (dx, dy) squares.
function sktGridDiag(dx, dy){ return Math.min(Math.round(Math.abs(+dx || 0)), Math.round(Math.abs(+dy || 0))); }

// A stat block's Regeneration, read: "The troll regains 10 hit points at the
// start of its turn. If the troll takes acid or fire damage, this trait
// doesn't function at the start of the troll's next turn. The troll dies only
// if it starts its turn with 0 hit points and doesn't regenerate."
//   hp      — what it regains;
//   reduced — what it regains instead after the damage that hampers it (a
//             dire troll's "regains only 5"), else 0;
//   types   — the damage types that hamper it; magic/crit/spell/silver: the
//             blows that do (a cloud giant ghost's magic weapon, a beast of
//             Malar's critical hit, a wereraven's silvered weapon or spell);
//   needHp  — "if it has at least 1 hit point" (a vampire, a slaad);
//   atZero  — it comes back from 0 ("dies only if it starts its turn with 0
//             hit points and doesn't regenerate");
//   bloodied— only while Bloodied (a cultist of Bane);
//   ifText  — a condition only the table can judge ("if it isn't in
//             sunlight"), for the log.
const _SKT_DMG_TYPES = ['acid', 'bludgeoning', 'cold', 'fire', 'force', 'lightning', 'necrotic', 'piercing', 'poison', 'psychic', 'radiant', 'slashing', 'thunder'];
// An aura that hurts at a turn's edge: "At the start of each of the balor's
// turns, each creature within 5 feet of it takes 10 (3d6) fire damage" (a
// balor, a sunbird, Imix), "At the end of each of the troll's turns, each
// creature within 5 feet of it takes 11 (2d10) necrotic damage, unless the
// troll has taken acid or fire damage…" (a rot troll), "…each creature of
// its choice within 10 feet of it must succeed on a DC 15 Wisdom saving
// throw or take 10 (3d6) psychic damage" (a warlock of the Great Old One),
// 2024's "each creature in a 10-foot Emanation originating from the
// elemental takes 5 (1d10) Fire damage". It was only read.
//   → [{ name, at: 'start'|'end', ft, dice, type, dc?, ability?, half?, choice?, note? }]
function sktAurasOf(raw){
  const out = [];
  ((raw && raw.special_abilities) || []).forEach(t => {
    const d = String((t && t.desc) || '');
    const m = /\bAt the (start|end) of each of [^.]*?turns, (?:each|every|any) creature( of [^.]*?choice)?[^.]*?(?:within (\d+) (?:feet|ft\.?)|in an? (\d+)-foot Emanation)[^.]*?\btakes? (?:\d+ \()?(\d+d\d+(?:\s*[+\-]\s*\d+)?)\)? (acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder) damage([^.]*)\./i.exec(d);
    if (!m) return;
    const a = { name: String(t.name || '').replace(/\s*\(.*$/, ''), at: m[1].toLowerCase(), ft: +(m[3] || m[4]), dice: m[5].replace(/\s+/g, ''), type: m[6].toLowerCase() };
    if (m[2]) a.choice = true;
    const sv = /\bDC (\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw\b/i.exec(m[0]);
    if (sv){ a.dc = +sv[1]; a.ability = sv[2].slice(0, 3).toUpperCase(); a.half = /half as much/i.test(d.slice(m.index, m.index + m[0].length + 60)); }
    const un = /\b(unless [^.]*|provided that [^.]*)$/i.exec(m[7].replace(/^,\s*/, ''));
    if (un) a.note = un[1];
    out.push(a);
  });
  return out;
}
// A burst as it dies: "When the mephit dies, it explodes in a burst of lava.
// Each creature within 5 feet of it must make a DC 11 Dexterity saving
// throw, taking 7 (2d6) fire damage on a failed save, or half as much damage
// on a successful one" (a magma mephit; 2024: "dex DC 11, each creature in a
// 5-foot Emanation originating from the mephit. 7 (2d6) Fire damage. Half
// damage."), a mud mephit's Restrained, a bozak draconian's Death Throes, a
// gas spore. Only the burst itself — the save's sentence and the one that
// says what failing it does — not a lingering cloud or acid that burns later.
//   → [{ name, at: 'death', ft, dice?, type?, dc?, ability?, half?, cond?, dur? }]
// A creature that starts its turn near it: "Any creature other than the
// troglodyte that starts its turn within 5 feet of the troglodyte must
// succeed on a DC 12 Constitution saving throw or be poisoned until the start
// of the creature's next turn. On a successful saving throw, the creature is
// immune to the stench of all troglodytes for 1 hour" (2024: "con DC 12, any
// creature … that starts its turn in a 5-foot Emanation originating from the
// troglodyte"); a Fear Aura's frightened, a fury's cold. Not a gaze — the
// one it stares at can avert its eyes, and what failing does depends on by
// how much.
//   → [{ name, at: 'near', ft, dc?, ability?, dice?, type?, half?, cond?, dur?, hostile?, ifAble?, safe?, note? }]
// A move of the creature's own that draws no opportunity attacks: "Strahd
// moves up to his speed without provoking opportunity attacks" (a vampire's
// legendary Move), "the roc flies up to half its Fly Speed", "the goon
// balloon moves up to 20 feet", "the cyclops can move up to twice its speed",
// "the slayer disengages". Not one it lets another make ("Each target that
// can hear her can take a Reaction to move", "One ally … can take a Reaction
// to move", "the target can use a reaction to float upward").
//   → { ft?, mult?, kind?: 'fly'|'swim'|'any' } — ft null with no mult: no limit given. Null for none.
function sktFreeMoveOf(text){
  const t = String(text || '').replace(/ /g, ' ').replace(/\s+/g, ' ');
  const sents = t.split(/(?<=[.!?])\s+/);
  for (const s of sents){
    const k = s.search(/\bwithout provoking (?:an? )?opportunity attacks?\b/i);
    if (k < 0) continue;
    // the clause the move is in: after the last comma before it (unless that
    // comma is a list of speeds — "its Speed, Fly Speed, or Swim Speed")
    // ("…moves up to half its speed toward an enemy it can see, without provoking")
    const head = s.slice(0, k).replace(/,\s*$/, '');
    const cl = head.replace(/\b(Speed|speed),\s+(?=(?:Fly|Swim|Burrow|Climb|flying|swimming)\s+speed|or\b)/gi, '$1 ').split(/,\s+(?!then\b|and\b)/).pop();
    const v = /\b(moves?|can (?:then )?(?:move|fly)|flies|disengages)\b/i.exec(cl);
    if (!v) continue;
    const who = cl.slice(0, v.index);
    if (/\b(?:targets?|ally|allies|creatures?|each|reaction to|it can take)\b/i.test(who) || /\bReaction to$/i.test(who.trim())) continue;
    if (/\bmove it\b/i.test(cl) && !/\bmove with it\b/i.test(cl)) continue;
    const rest = cl.slice(v.index);
    const ftM = /\bup to (\d+) (?:feet|ft)\b/i.exec(rest);
    if (ftM) return { ft: +ftM[1] };
    const sp = /\b(?:up to )?(half|twice) (?:its|his|her|their) ([A-Za-z ,]*?)speed\b|\bup to (?:its|his|her|their) ([A-Za-z ,]*?)speed\b/i.exec(rest);
    if (sp){
      const kinds = String(sp[2] != null ? sp[2] : sp[3] || '');
      const kind = /,|\bor\b/i.test(kinds + rest.slice(sp.index + sp[0].length, sp.index + sp[0].length + 30)) && /swim|fly/i.test(rest) ? 'any' : /swim/i.test(kinds) ? 'swim' : /fl(?:y|ying)/i.test(kinds) ? 'fly' : null;
      return Object.assign({ ft: null, mult: sp[1] ? (/half/i.test(sp[1]) ? 0.5 : 2) : 1 }, kind ? { kind } : {});
    }
    // "The molydeus moves without provoking": its Speed. "Disengages": no limit given.
    return /^disengages$/i.test(v[1]) ? { ft: null } : { ft: null, mult: 1 };
  }
  return null;
}
function sktNearAurasOf(raw){
  const out = [], AB = { str: 'STR', dex: 'DEX', con: 'CON', int: 'INT', wis: 'WIS', cha: 'CHA' };
  ((raw && raw.special_abilities) || []).forEach(t => {
    const d = String((t && t.desc) || '').replace(/\s+/g, ' ').replace(/\btheir next turn\b/gi, 'its next turn');
    const fm = /\bstarts (?:its|their) turn (?:within (\d+) (?:feet|ft\.?) of\b|in an? (\d+)-foot Emanation\b)/i.exec(d);
    if (!fm || /\bgaze\b|\bavert\b|\beyes\b/i.test(String(t.name || '') + ' ' + d)) return;
    const ft = +(fm[1] || fm[2]);
    const lead = d.slice(Math.max(0, d.lastIndexOf('.', fm.index) + 1), fm.index);
    const s14 = /\bDC (\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw/i.exec(d), s24 = /\b(str|dex|con|int|wis|cha) DC (\d+)\b/i.exec(d);
    const sv = s14 ? { dc: +s14[1], ab: s14[2].slice(0, 3).toUpperCase(), at: s14.index } : s24 ? { dc: +s24[2], ab: AB[s24[1].toLowerCase()], at: s24.index } : null;
    const from = Math.min(sv ? sv.at : fm.index, fm.index);
    const sents = d.slice(from).split(/(?<=\.)\s+/);
    let seg = sents[0], k = 1;
    while (sents[k] && k < 3 && /^(?:On a failed save|If (?:the|its|a creature's) sav(?:e|ing throw) fails|Unless the save succeeds|\d+ \(|The (?:target|creature) (?:takes|has|is)|A creature takes)/i.test(sents[k]) && !/^On a success/i.test(sents[k])) seg += ' ' + sents[k++];
    // (not "unless the pit fiend is incapacitated" — that is its own state)
    seg = seg.replace(/,?\s*unless [^.]*?\bincapacitated\b/gi, '');
    const dm = /(?:\d+ \()?(\d+d\d+(?:\s*[+\-]\s*\d+)?)\)? (acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder) damage/i.exec(seg);
    // ("becomes Charmed by the eladrin", "have Frightened condition")
    const cm = new RegExp('\\b(?:has the|have the|has|have|be|becomes?|is) (?:knocked )?(' + SKT_HIT_CONDS + ')\\b', 'i').exec(seg);
    if (!dm && !(cm && sv)) return;
    const a = { name: String(t.name || '').replace(/\s*\(.*$/, ''), at: 'near', ft };
    if (dm){ a.dice = dm[1].replace(/\s+/g, ''); a.type = dm[2].toLowerCase(); }
    if (sv){ a.dc = sv.dc; a.ability = sv.ab; a.half = !!dm && /\bhalf as much\b|\bHalf damage\b|\btakes half\b/i.test(seg); }
    // (its "for 1 minute", its "repeat the saving throw at the end of each of
    // its turns" can be a sentence or two on)
    if (cm){ a.cond = cm[1].charAt(0).toUpperCase() + cm[1].slice(1).toLowerCase(); const du = _sktCondDuration(seg, d.slice(from), !!sv); if (du.dur) a.dur = du.dur; if (du.repeat) a.repeat = true; }
    if (/\bhostile to\b|\bhostile creature\b|\bof (?:its|his|her|their) choice\b|\benem(?:y|ies) of\b|\bany enemy\b/i.test(lead)) a.hostile = true;
    if (/\bunless (?:the [^.,]*?|it|he|she|[A-Z][a-z]+) is incapacitated\b/i.test(d)) a.ifAble = true;
    const sf = /\bimmune to [^.]*? for (?:the next )?(\d+) (hours?|minutes?)\b/i.exec(d);
    if (sf) a.safe = +sf[1] * (/^h/i.test(sf[2]) ? 600 : 10);
    out.push(a);
  });
  return out;
}
function sktDeathBurstsOf(raw){
  const out = [], AB = { str: 'STR', dex: 'DEX', con: 'CON', int: 'INT', wis: 'WIS', cha: 'CHA' };
  ((raw && raw.special_abilities) || []).forEach(t => {
    const d = String((t && t.desc) || '').replace(/\s+/g, ' ');
    if (!/\b(?:when|if) (?:it|the [^.,]*?|[A-Z][^.,]*?) (?:dies|is reduced to 0 hit points|drops to 0 hit points)\b|\b(?:explodes|bursts) when it (?:dies|drops to 0 hit points)\b/i.test(d)) return;
    const fm = /\b(?:each|every|any) (?:(Tiny|Small|Medium|Large|Huge) or smaller )?creature\b[^.]*?(?:within (\d+) (?:feet|ft\.?)|in an? (\d+)-foot(?:[- ]radius)? (?:sphere|Emanation))/i.exec(d)
      || /\b(\d+)-foot(?:[- ]radius)? (?:sphere|Emanation)\b[^.]*\.\s*(?:Each|Every|Any) creature in (?:the|that) (?:sphere|area)/i.exec(d);
    if (!fm) return;
    const ft = +(fm[2] || fm[3] || fm[1]), sz = fm[1] && isNaN(+fm[1]) ? fm[1] : '';
    const s14 = /\bDC (\d+) (Strength|Dexterity|Constitution|Intelligence|Wisdom|Charisma) saving throw/i.exec(d), s24 = /\b(str|dex|con|int|wis|cha) DC (\d+)\b/i.exec(d);
    const sv = s14 ? { dc: +s14[1], ab: s14[2].slice(0, 3).toUpperCase(), at: s14.index } : s24 ? { dc: +s24[2], ab: AB[s24[1].toLowerCase()], at: s24.index } : null;
    const from = sv ? sv.at : fm.index;
    const sents = d.slice(from).split(/(?<=\.)\s+/);
    let seg = sents[0];
    if (sents[1] && /^(?:On a failed save|\d+ \(|The target (?:takes|has)|A creature takes)/i.test(sents[1])) seg += ' ' + sents[1];
    const dm = /(?:\d+ \()?(\d+d\d+(?:\s*[+\-]\s*\d+)?)\)? (acid|bludgeoning|cold|fire|force|lightning|necrotic|piercing|poison|psychic|radiant|slashing|thunder) damage/i.exec(seg);
    const cm = new RegExp('\\b(?:has the|have the|be|become|is) (?:knocked )?(' + SKT_HIT_CONDS + ')\\b', 'i').exec(seg);
    if (!dm && !(cm && sv)) return;
    const a = { name: String(t.name || '').replace(/\s*\(.*$/, ''), at: 'death', ft };
    if (sz) a.note = sz + ' or smaller only';
    if (dm){ a.dice = dm[1].replace(/\s+/g, ''); a.type = dm[2].toLowerCase(); }
    if (sv){ a.dc = sv.dc; a.ability = sv.ab; a.half = !!dm && /\bhalf as much\b|(?:^|\.\s+)Half damage\b|\btakes half\b/i.test(d.slice(from)); }
    if (cm){ a.cond = cm[1].charAt(0).toUpperCase() + cm[1].slice(1).toLowerCase(); const du = _sktCondDuration(seg, seg, !!sv); if (du.dur) a.dur = du.dur; }
    out.push(a);
  });
  return out;
}
// Sunlight Hypersensitivity (a vampire's, a bodak's, a nosferatu's): "The
// vampire takes 20 radiant damage when it starts its turn in sunlight. While
// in sunlight, it has disadvantage on attack rolls and ability checks."
// → { name, dmg, dis } or null.
function sktSunHyperOf(raw){
  const list = (raw && raw.special_abilities) || [];
  for (const t of list){
    const txt = (typeof sktPlainEntries === 'function' ? sktPlainEntries(String(t.desc || '')) : String(t.desc || '')).replace(/[\x01-\x07]/g, '');
    const a = /\btakes (\d+) radiant damage (?:when|whenever|if) (?:it|he|she|the [\w ]+?) starts? (?:its|his|her) turn in sunlight/i.exec(txt)
      || /\bWhile in sunlight, [^.]*?\btakes (\d+) radiant damage at the start of (?:its|his|her) turn/i.exec(txt);
    const d = /\bWhile in sunlight, [^.]*?\bhas disadvantage on attack rolls and ability checks/i.test(txt);
    if (a || d) return { name: /sunlight hypersensitivity/i.test(String(t.name || '')) ? 'Sunlight Hypersensitivity' : 'sunlight', dmg: a ? +a[1] : 0, dis: d };
  }
  return null;
}
function sktRegenOf(raw){
  const list = (raw && raw.special_abilities) || [];
  for (const t of list){
    const txt = (typeof sktPlainEntries === 'function' ? sktPlainEntries(String(t.desc || '')) : String(t.desc || '')).replace(/[\x01-\x07]/g, '');
    const m = /\bregains?\s+(\d+)\s+hit points at the start of (?:its|each of its|their) turns?\b([^.]*)/i.exec(txt);
    if (!m) continue;
    const tail = m[2] || '';
    const out = { name: sktPlainEntries ? sktPlainEntries(String(t.name || '')) : String(t.name || ''), hp: +m[1], reduced: 0, types: [], magic: false, crit: false, spell: false, silver: false,
                  needHp: /at least 1 hit point/i.test(tail) || /reduced to 0 hit points, this trait doesn'?t function/i.test(txt), atZero: /\b0 hit points and doesn'?t regenerate/i.test(txt), bloodied: /\bbloodied\b/i.test(tail), ifText: '' };
    // Before the number ("If the temperature … is 100 degrees or higher, Aurnozci regains…").
    const pre = txt.slice(0, m.index).split('.').pop();
    const cond = [];
    if (/^\s*if\b/i.test(pre)) cond.push(pre.trim().replace(/,\s*[^,]*$/, ''));
    const env = /\b(?:and\s+)?(isn'?t in [^.]*|is in [^.]*)/i.exec(tail);
    if (env) cond.push('if it ' + env[1].replace(/\s+$/, ''));
    out.ifText = cond.join('; ');
    const hamper = /\bif [^.]*?\btakes\s+([^.]*?)(?:,\s*(?:this trait doesn'?t function|it regains only\s+(\d+))|\s*,?\s*this trait)/i.exec(txt);
    if (hamper){
      const what = hamper[1].toLowerCase();
      out.types = _SKT_DMG_TYPES.filter(k => new RegExp('\\b' + k + '\\b').test(what));
      out.magic = /magic(?:al)? weapon/.test(what);
      out.crit = /critical hit/.test(what) || /critical hit/i.test(hamper[0]);
      out.spell = /\bspell\b/.test(what);
      out.silver = /\bsilver(?:ed)?\b/.test(what);
      if (hamper[2]) out.reduced = +hamper[2];
    }
    return out;
  }
  return null;
}

// Monsters whose stat block says their strikes count as magical — "Its weapon
// attacks are magical". Matters because a target resistant to nonmagical
// bludgeoning/piercing/slashing should NOT halve these, and sktResistApplies
// already knows how to honour that once it's told.
// Proficiency bonus from a challenge rating. CR arrives as a STRING and can be
// fractional ("1/8", "1/2") or "None"/"—" for unrated creatures, so parse
// rather than coerce. PB tops out at +9 (CR 30) and floors at +2.
function sktPbForCR(cr){
  if (cr == null) return 2;
  const s = String(cr).trim();
  let n;
  if (s.includes('/')){ const [a,b] = s.split('/'); n = parseFloat(a) / parseFloat(b); }
  else n = parseFloat(s);
  if (!isFinite(n)) return 2;                       // "None", "—", "Unknown"
  return Math.max(2, Math.min(9, Math.ceil(n / 4) + 1));
}

// A monster's initiative, from a converted _raw entry.
// Returns {bonus, passive, mode} or null when there's nothing to go on.
//
// Most creatures simply use their DEX modifier. 2024-era stat blocks add an
// explicit `initiative` field in one of three shapes — {proficiency:N} meaning
// N x PB ON TOP of the DEX mod, {advantageMode:'adv'|'dis'}, or a flat number.
// `passive` is 10 + bonus, which is what the 2024 books print in parentheses
// and what a DM uses when they don't want to roll for a creature.
function sktMonsterInitiative(raw){
  if (!raw) return null;
  const dexMod = Math.floor(((raw.dexterity != null ? raw.dexterity : 10) - 10) / 2);
  const init = raw.initiative;
  let bonus = dexMod, mode = '';
  if (typeof init === 'number'){
    bonus = init;
  } else if (init && typeof init === 'object'){
    if (init.advantageMode === 'adv' || init.advantageMode === 'dis') mode = init.advantageMode;
    if (typeof init.proficiency === 'number'){
      bonus = dexMod + init.proficiency * sktPbForCR(raw.challenge_rating);
    }
  }
  return { bonus, passive: 10 + bonus, mode };
}

// Multiattack, from a converted _raw entry. Returns {text, counts} or null.
//
// `text` is the stat block's own wording and is ALWAYS the authority — it gets
// shown verbatim. `counts` maps a lowercased attack name to how many times the
// creature makes it, and is a best-effort convenience only: measured across
// the 2,138 multiattacks in the bestiary, every parsed name resolves to a real
// action 61% of the time and at least one does 68%. The rest are generic
// wording ("makes two melee attacks", "uses Spellcasting") that names nothing
// to link to. So callers must treat counts as "annotate if present", never as
// a substitute for reading the text — which is why both come back together.
const _SKT_NUMWORD = { one:1, two:2, three:3, four:4, five:5, six:6, seven:7, eight:8, nine:9, ten:10 };
function _sktCount(w){
  const s = String(w||'').toLowerCase();
  if (_SKT_NUMWORD[s] != null) return _SKT_NUMWORD[s];
  const n = parseInt(s, 10);
  return (isFinite(n) && n > 0 && n <= 20) ? n : null;
}
function sktParseMultiattack(raw){
  if (!raw) return null;
  const act = (raw.actions || []).find(a => /^multiattack/i.test(String(a && a.name || '').trim()));
  if (!act) return null;
  // (and without the italic markers round "\x05Afterthought\x05")
  const text = _stripTagsIfAvailable(act.desc || '').replace(/[\x01-\x07]/g, '');
  if (!text) return null;
  const counts = {}, soft = new Set();
  const TIMES_W = { once: 'one', twice: 'two', thrice: 'three' };
  // A name as the prose gives it, as an action would be called: no "its",
  // no "melee"/"weapon" ("two Trident melee attacks"); an unarmed strike.
  const clean = (s, strike) => {
    let t = String(s || '').trim().toLowerCase().replace(/^(?:either\s+)?(?:its|his|her|their|the)\s+/, '').replace(/^either\s+/, '').replace(/^[+-]\d+\s+/, '').replace(/\s+(?:melee|ranged|only)$/, '').replace(/(?<!breath)\s+weapon$/, '').trim();
    if (strike && !/strike$/.test(t)) t = t + ' strike';
    return t;
  };
  // Junk a lazy match can swallow: "attacks with his shortsword and two".
  // (and a spell: the Glabrezu's "…two attacks with its pincers and casts one spell")
  const junk = t => !t || /\b(?:attacks?|with|and|or|using|uses?|times?|makes?|casts?|spells?)\b/.test(t) || /^(?:a|an|one|other|melee|ranged|weapon|natural weapon|melee weapon|ranged weapon|different weapon|different|natural|other weapon)$/.test(t) || /^(?:a|an)\s/.test(t);
  // "a Lightning Antlers attack and a Thunder Hooves attack": one each.
  const num = w => /^an?$/i.test(String(w || '')) ? 1 : _sktCount(w);
  // "one with its weapon" (a molydeus's): the one action named a weapon
  // (Demonic Weapon), when there is exactly one.
  const weaponActs = (raw.actions || []).map(a => String(a && a.name || '').replace(/\s*\(.*\)$/, '').trim()).filter(n => /\bweapon\b/i.test(n) && !/^multiattack/i.test(n));
  const add = (w, s, strike) => { const n = num(w); let t = clean(s, strike); if (t === 'weapon' && weaponActs.length === 1) t = weaponActs[0].toLowerCase(); if (!n || junk(t)) return false; counts[t] = Math.max(counts[t] || 0, n); return true; };
  let m;
  // "Makes two handaxe attacks OR uses his Hurl Flame twice", "attacks three
  // times with his scimitar, OR twice with his darts": alternatives, not a
  // sum. Count the first, unless it names nothing.
  // ("…or she makes three attacks with her longbow", "…, or it makes two Eldritch Bolt attacks")
  // ("…two Talon attacks or a Talon attack and a Beak attack", "…. Alternatively, it makes two…")
  const alts = text.split(/,?\s+or\s+(?=(?:(?:it|he|she|they)\s+(?:can\s+)?)?(?:makes?|uses?|attacks?|throws?|casts?|twice|once|thrice|one|two|three|four|five)\b|an?\s+[\w'’\- ]+?\s+attack\b)|\.\s+(?:Alternatively,?|Or)\s+/i);
  const countIn = text => {
  // "makes two Slam attacks", "makes up to three Bite attacks", "makes one
  // bite attack and two unarmed strikes", "uses his staff to make three Arcane Blast attacks"
  // (and the middle of a list: "one Claw attack, one Tentacles attack, and one Trident attack")
  // (or the start of an alternative: "…or | two fist attacks")
  // (after a colon too: "makes two attacks: one Beak attack and…", "three attacks: two unarmed strikes and…")
  const reNamed = /(?:^|\bmakes?|,\s+and|\band|,|:)\s*(?:up\s+to\s+)?(\w+)\s+([A-Za-z][\w'’\- ]*?)\s+(attacks?|strikes?)\b/gi;
  // A rejected match (", the werebear makes two claw attacks" read from the
  // comma) is searched again from just past where it began, or it hides the
  // real "makes two claw attacks" inside it.
  while ((m = reNamed.exec(text))){ if (!add(m[1], m[2], /^strike/i.test(m[3]))) reNamed.lastIndex = m.index + 1; }
  // "three attacks: one with its mandibles and two with its claws", "two
  // attacks with his shortsword and two attacks with his rapier", "one
  // attack with its spear", "two melee attacks with its staff"
  // (an em dash ends a name too: "three attacks—one with its slam and two with its eldritch turrets—")
  // (a bonus in the name: "two with her +1 rapier")
  // (and "one with a dagger" — a Swashbuckler's)
  // (a form in brackets after the name: a werewolf's "two with its spear
  // (humanoid form) or one with its bite and one with its claws (hybrid
  // form)" — the bracket stopped the name, and only the bite was counted)
  const reWith = /(\w+)\s+(?:(?:melee|ranged|weapon)\s+)?(?:attacks?\s+)?with\s+(?:(?:its|his|her|their|the|an?)\s+)?((?:[+-]\d+\s+)?[A-Za-z][\w'’\- ]*?)(?=\s*(?:\([^)]*\)\s*)?(?:,|\.|;|—|\band\b|\bor\b|$))/gi;
  // ("one with his gore attack": the gore)
  while ((m = reWith.exec(text))) add(m[1], m[2].replace(/\s+attack$/i, ''));
  // "one with its bite and one to constrict" (a behir): the verb is the attack.
  const reTo = /\b(one|two|three|four)\s+to\s+([a-z][\w'’-]*)(?=\s*(?:,|\.|;|\band\b|$))/gi;
  while ((m = reTo.exec(text))) add(m[1], m[2]);
  // "attacks twice with her flail and once with Matalotok", "three times with its daggers"
  const reTimes = /\b(once|twice|thrice|\w+\s+times)\s+with\s+(?:its|his|her|their|the)?\s*((?:[+-]\d+\s+)?[A-Za-z][\w'’\- ]*?)(?=\s*(?:,|\.|;|\band\b|\bor\b|$))/gi;
  const TIMES = { once: 'one', twice: 'two', thrice: 'three' };
  while ((m = reTimes.exec(text))) add(TIMES[m[1].toLowerCase()] || m[1].split(/\s+/)[0], m[2]);
  // "uses Polar Ray twice", "uses its Mind Thrust twice", "uses eldritch blast twice"
  const reUses = /\buses?\s+(?:its|his|her|their)?\s*([A-Za-z][\w'’\- ]*?)\s+(once|twice|thrice|\w+\s+times)\b/gi;
  // A used ability may be no attack at all (Fear Gaze): `soft`, so a plan
  // isn't refused for leaving it out.
  while ((m = reUses.exec(text))){ if (add(TIMES[m[2].toLowerCase()] || m[2].split(/\s+/)[0], m[1])) soft.add(clean(m[1])); }
  // "attacks with its bite and uses Eradication Gaze": one bite.
  const reOnce = /\battacks\s+with\s+(?:its|his|her|their)\s+((?:[+-]\d+\s+)?[A-Za-z][\w'’\- ]*?)(?=\s*(?:,|\.|;|\band\b|\bor\b|$))/gi;
  while ((m = reOnce.exec(text))) add('one', m[1]);
  // "uses Constrict and Touch of Order", "uses its orange blossom, then its
  // yellow blossom, and then its red blossom", "and uses Eradication Gaze":
  // one each (soft — some are no attack).
  const reUse1 = /\buses\s+((?:(?:its|his|her|their)\s+)?[A-Za-z][\w'’\- ]*?(?:(?:\s*,\s*(?:and\s+)?(?:then\s+)?|\s+and\s+(?:then\s+)?)(?:(?:its|his|her|their)\s+)?[A-Za-z][\w'’\- ]*?)*)(?=\s*(?:[.;]|$|\s+if\b|\s+once\b|\s+twice\b|,\s+(?:or|and)\s+(?:makes?|casts?)|,\s*(?:or|and)\s+(?:it|he|she)\b|\s+and\s+(?:makes?|casts?)\b|\s+to\s+make\b))/gi;
  while ((m = reUse1.exec(text))){
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 24);
    // A count follows (reUses has it), or it's only "if available" — a
    // recharge the DM decides on, not a step to run.
    if (/^\s*(?:once|twice|thrice|\w+\s+times)\b|^\s*\(?if\s+(?:it'?s\s+|it\s+is\s+)?available/i.test(after)) continue;
    m[1].split(/\s*,\s*(?:and\s+)?(?:then\s+)?|\s+and\s+(?:then\s+)?/i).forEach(x => { if (add('one', x)) soft.add(clean(x)); });
  }
  };
  // "makes three attacks using its chain, bite, or both", "attacks three
  // times using his unarmed strike, darts, or both": a choice each swing.
  // (and Mammon's "makes four attacks using Tail Swipe, Constrict, or a combination of the two")
  const both = /(?:makes\s+(\w+)\s+attacks?|attacks\s+(once|twice|thrice|\w+\s+times))\s+using\s+(?:(?:its|his|her|their)\s+)?(.+?),?\s+or\s+(?:both|a\s+combination(?:\s+of\s+(?:the\s+)?(?:two|them))?)/i.exec(text);
  // "It can replace one attack with Deadly Shaping if it is ready": not a count.
  // (nor "It can make one tail attack in place of its two claw attacks" — a dragon turtle's)
  alts[0] = alts[0].replace(/(?:^|\.\s+|,\s*and\s+)(?:it|he|she|they|the\s+\w+)\s+can\s+(?:replace|substitute|make\s+[^.]*?\bin\s+place\s+of)\b[^.]*(?:\.|$)/gi, '. ');
  // "makes two melee attacks", "three melee weapon attacks": any of its attacks.
  const ANY_RE = /makes\s+(\w+)\s+(?:(?:melee|ranged|weapon)\s+){0,2}attacks?\b(?!\s*:\s*\S)/i;
  // "…three melee attacks, but can use Constrict only once": a limit, not a count.
  const onlyOnce = /,?\s*but\s+(?:it\s+|he\s+|she\s+)?can\s+(?:use|make)\s+(?:its\s+|his\s+|her\s+)?([A-Za-z][\w'’\- ]*?)\s+(?:attacks?\s+)?only\s+once(?:\s+each)?/i.exec(alts[0]);
  if (onlyOnce) alts[0] = alts[0].slice(0, onlyOnce.index) + alts[0].slice(onlyOnce.index + onlyOnce[0].length);
  countIn(alts[0]);
  // The first alternative naming nothing ("three melee weapon attacks.
  // Alternatively, two ranged attacks with its javelins") is still the default.
  if (!Object.keys(counts).length && alts.length > 1 && !ANY_RE.test(alts[0])) countIn(text);
  // Each later alternative's own counts, for when the first names nothing
  // the stat block can roll ("two longsword attacks or two fist attacks" on
  // a knight whose longsword didn't parse).
  const altCounts = alts.slice(1).map(a => {
    const keep = Object.assign({}, counts);
    Object.keys(counts).forEach(k => delete counts[k]);
    countIn(a);
    const got = Object.assign({}, counts);
    Object.keys(counts).forEach(k => delete counts[k]);
    Object.assign(counts, keep);
    return got;
  }).filter(c => Object.keys(c).length);
  // A choice of attacks, each swing any of them: "makes three attacks, using
  // Greataxe or Javelin in any combination" (2024), "two Greatsword or Heavy
  // Crossbow attacks", "two attacks with its greataxe or its spear". The
  // first-named is the default; the others are offered at each swing.
  let combo = null;
  const names = s => s.split(/\s*,\s*(?:or\s+|and\s+)?|\s+or\s+|\s+and\s+/i).map(x => clean(x.replace(/^(?:either|a|an)\s+/i, ''))).filter(Boolean);
  const cm = /makes\s+(\w+)\s+attacks?,?\s+using\s+(.+?)\s+in any combination/i.exec(text)
    // "makes any combination of two Bite, Claw, or Magic Longsword attacks"
    || /makes\s+any\s+combination\s+of\s+(\w+)\s+(.+?)\s+attacks?\b/i.exec(text)
    // "makes either two Hooves attacks, two Moon Bolt attacks, or one of each"
    || (() => { const x = /makes\s+either\s+(\w+)\s+(.+?)\s+attacks?,?\s+(?:or\s+)?\1\s+(.+?)\s+attacks?/i.exec(text); return x ? [x[0], x[1], x[2] + ' or ' + x[3]] : null; })()
    // "two Greatsword or Heavy Crossbow attacks", "two Longsword, Musket, or Pistol attacks", "two Dagger or +1 Longsword attacks"
    || /makes\s+(\w+)\s+([A-Za-z+][\w'’,+\- ]*?\s+or\s+[A-Za-z+][\w'’+\- ]*?)\s+attacks?\b/i.exec(text)
    // ("two attacks, either with its glaive or its longbow")
    || /makes\s+(\w+)\s+attacks?,?\s+(?:either\s+)?with\s+((?:(?:its|his|her|their)\s+)?[\w'’+\- ]+?(?:(?:\s*,\s*|\s+or\s+)(?:its|his|her|their)?\s*[\w'’+\- ]+?)?)(?=\s*[.,;]|$)/i.exec(text)
    // "attacks twice, either with his longsword or dagger"
    || (() => { const x = /attacks\s+(once|twice|thrice|\w+\s+times),?\s+(?:either\s+)?with\s+(?:its|his|her|their)\s+([\w'’+\- ]+?\s+or\s+(?:(?:its|his|her|their)\s+)?[\w'’+\- ]+?)(?=\s*[.,;]|$)/i.exec(text); return x ? [x[0], TIMES_W[x[1].toLowerCase()] || x[1].split(/\s+/)[0], x[2]] : null; })();
  // A choice whose "names" are junk ("melee attacks or two ranged") is no choice.
  if (cm && _sktCount(cm[1]) && names(cm[2]).length && !names(cm[2]).some(junk)) combo = { n: _sktCount(cm[1]), names: names(cm[2]) };
  if (!combo && both){
    const nb = _sktCount(both[1] || TIMES_W[String(both[2]).toLowerCase()] || String(both[2]).split(/\s+/)[0]);
    const nn = names(both[3].replace(/\s*,?\s*(?:its|his|her|their)\s+/gi, ', '));
    if (nb && nn.length && !nn.some(junk)) combo = { n: nb, names: nn };
  }
  // "one Bite attack and three other attacks, using Claw or Tail in any
  // combination" (the Tarrasque): the bite, then three swings of a choice.
  const other = !combo && /(\w+)\s+other\s+attacks?,?\s+using\s+(.+?)\s+in any combination/i.exec(text);
  if (other && _sktCount(other[1]) && names(other[2]).length && !names(other[2]).some(junk)) combo = { n: _sktCount(other[1]), names: names(other[2]), plus: true };
  // "attacks twice with a weapon", "three times with a melee weapon": any of them.
  // (and a bare "attacks twice." that names nothing)
  const anyW = !combo && !Object.keys(counts).length && (/attacks\s+(once|twice|thrice|\w+\s+times)\s+with\s+(?:a|any)\s+(?:melee\s+|ranged\s+)?weapon/i.exec(text) || /\battacks\s+(twice|thrice|\w+\s+times)\s*(?:[.;]|$)/i.exec(text));
  if (anyW) combo = { n: _sktCount(TIMES_W[anyW[1].toLowerCase()] || anyW[1].split(/\s+/)[0]), names: [], any: true };
  // A werebear's "In bear form, two claw attacks. In humanoid form, two
  // greataxe attacks": one form's or the other's, not all four.
  if (!combo && (text.match(/\bIn\s+[\w-]+\s+form\b/gi) || []).length >= 2 && Object.keys(counts).length > 1)
    combo = { n: Math.max(...Object.values(counts)), names: Object.keys(counts), forms: true };
  // Or none named at all — "makes two attacks", "two melee attacks": any of its attacks.
  // A bare "makes three attacks:" whose list the data lost counts as that too.
  const hard = () => Object.keys(counts).filter(k => !soft.has(k));
  const any = !combo && !hard().length && ANY_RE.exec(alts[0]);
  if (any && _sktCount(any[1]) && !/\bwith\b/i.test(text.slice(any.index, any.index + any[0].length + 6))) combo = { n: _sktCount(any[1]), names: [], any: true, melee: /melee/i.test(any[0]) };
  // Counts the sentence doesn't fix. A summoned spirit's "a number of Rend
  // attacks equal to half this spell's level" (worked out from the casting,
  // `perSpell`); a deck defender's "half its proficiency bonus" (from its CR);
  // a hydra's "as many bite attacks as it has heads" (asked, `ask`, with the
  // number its traits start it at).
  const dyn = /makes\s+a\s+number\s+of\s+(?:([A-Za-z][\w'’\- ]*?)\s+)?attacks?\s+equal\s+to\s+half\s+(?:(?:this|the)\s+spell'?s\s+level|the\s+level\s+of\s+the\s+spell|(its\s+proficiency\s+bonus))/i.exec(text);
  const many = /makes\s+as\s+many\s+([A-Za-z][\w'’\- ]*?)\s+attacks?\s+as\s+it\s+has\s+([A-Za-z][\w ]*?)(?=\s*[,.;]|\s+and\b|$)/i.exec(text);
  Object.keys(counts).forEach(k => { if (/^number of\b/.test(k)) delete counts[k]; });
  // "…equal to half the summoner's Proficiency Bonus (rounded up)" (an Avatar of Death): asked.
  const byPb = !dyn && /makes\s+a\s+number\s+of\s+(?:([A-Za-z][\w'’\- ]*?)\s+)?attacks?\s+equal\s+to\s+half\s+the\s+summoner'?s\s+proficiency\s+bonus/i.exec(text);
  if (byPb){
    combo = { n: 0, ask: 'attacks (half the summoner’s Proficiency Bonus, rounded up)', dflt: 2, names: byPb[1] ? [clean(byPb[1])] : [], any: !byPb[1] };
  } else if (dyn){
    const nm = dyn[1] ? [clean(dyn[1])] : [];
    combo = dyn[2] ? { n: Math.max(1, Math.floor(sktPbForCR(raw.challenge_rating) / 2)), names: nm, any: !nm.length }
                   : { n: 0, perSpell: true, names: nm, any: !nm.length };
    if (Object.keys(counts).length) combo.plus = true;
  } else if (many){
    const what = many[2].trim().toLowerCase();
    const traits = JSON.stringify([].concat(raw.special_abilities || [], raw.trait || []).map(t => t && (t.name + ': ' + t.desc)));
    const has = new RegExp('has\\s+(\\w+)\\s+' + what.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i').exec(traits);
    combo = { n: 0, ask: what, dflt: has ? (_sktCount(has[1]) || 0) : 0, names: [clean(many[1])] };
    if (Object.keys(counts).length) combo.plus = true;
  }
  // "It can replace one attack with a Bite attack": one more choice.
  const rep = /replace\s+(?:one|any)\s+(?:of\s+(?:the|those)\s+)?attacks?\s+with\s+(?:a|an|one)\s+([A-Za-z][\w'’\- ]*?)\s+attack/i.exec(text);
  if (combo && rep) combo.extra = [rep[1].trim().toLowerCase()];
  // "…two attacks, only one of which can be a bite attack": not the default.
  // (and "…only one of which can be a bite." — a wererat's, no "attack" —
  // or "…can be with its tusks", a wereboar's: Bite, Bite was the plan)
  const only = /only one of which can be (?:(?:a|an|its)\s+|with\s+(?:its|his|her|their)\s+)([A-Za-z][\w'’\- ]*?)(?:\s+attacks?)?(?=\s*(?:[.,;]|$))/i.exec(text);
  if (combo && only) combo.notDefault = only[1].trim().toLowerCase();
  else if (combo && onlyOnce) combo.notDefault = clean(onlyOnce[1]);
  return { text, counts, combo, soft: [...soft], altCounts };
}
// _stripTags lives in data-loader.js, which is not guaranteed to have parsed
// yet in every context that loads utils.js. Descriptions are already stripped
// by the converter, so this is belt-and-braces for hand-fed data.
function _stripTagsIfAvailable(s){
  if (typeof _stripTags === 'function'){ try { return _stripTags(s); } catch(e){} }
  return String(s || '');
}

// Look up how many times `name` appears in a multiattack's counts, tolerating
// the plural the prose uses against the singular the action is named with
// ("two with its claws" → the action is "Claw"). Returns 0 when there is no
// confident match — the caller then shows nothing rather than a wrong number.
function sktMultiattackCountFor(counts, name){
  if (!counts || !name) return 0;
  // "Grave Strike (Vampire Form Only)" is the Grave Strike the prose counts.
  const n = String(name).replace(/\s*\([^)]*\)/g, '').replace(/^[+-]\d+\s+/, '').trim().toLowerCase();
  if (counts[n]) return counts[n];
  if (counts[n + 's']) return counts[n + 's'];
  const dep = n.replace(/s$/, '');
  if (dep !== n && counts[dep]) return counts[dep];
  // Spacing and a trailing bonus aside: "Short bow" is the Shortbow, "Rapier +1" the +1 rapier.
  const sq = s => s.replace(/\s+[+-]\d+$/, '').replace(/\s+/g, '');
  for (const k of Object.keys(counts)){ const a = sq(k), b = sq(n); if (a === b || a === b + 's' || a.replace(/s$/, '') === b) return counts[k]; }
  // The prose's word inside a longer action name: "harpoon" for "Ruidium
  // Harpoon", "flail" for "Silvered Skull Flail", "scimitar" for
  // "Foremother (+1 Scimitar)". Whole words only.
  const full = String(name).toLowerCase();
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const k of Object.keys(counts)){
    const kk = k.replace(/s$/, '');
    if (kk.length >= 3 && new RegExp('\\b' + esc(kk) + 's?\\b').test(full)) return counts[k];
  }
  // …and the other way: "two adamantine greatclub attacks" for a "Greatclub".
  const bare = n.replace(/s$/, '');
  if (bare.length >= 4) for (const k of Object.keys(counts)){
    if (k.length > n.length && new RegExp('\\b' + esc(bare) + 's?$').test(k)) return counts[k];
  }
  return 0;
}

// The 5e entry parser emits private control characters: \x04 wraps a bold
// label, \x05 italic, \x06 bold, \x01 starts a section header, \x02 and \x03
// fence an inset or a quote, \x07 fences an embedded table. search.js renders
// them to HTML. Every OTHER surface — the Turn View stat block, the party
// sheet's monster summary — prints the string as plain text, where the markers
// are invisible junk that also eats the punctuation they stood in for.
//
// 90 monsters already leaked this way via `type:'item'` nodes; restoring
// itemSub text and monster spellcasting would have taken it past a thousand.
function sktPlainEntries(s){
  if (s == null) return '';
  return String(s)
    // An embedded table has no sensible one-line form — drop it rather than
    // spill its JSON into a trait line.
    .replace(/\x07[\s\S]*?\x07/g, '')
    // A bold label carries its own full stop in the HTML renderer, so put one
    // back here — unless the label already ends in punctuation ("Mage:").
    .replace(/\x04([^\x04]+)\x04/g, (_, t) => /[.:!?]$/.test(t.trim()) ? t : t + '.')
    .replace(/\x01([^\n]*)\n*/g, '$1 ')
    .replace(/[\x02\x03\x05\x06]/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function sktMonsterAttacksAreMagical(raw){
  const blocks = [].concat(raw && raw.special_abilities || [], raw && raw.actions || []);
  return blocks.some(b => /attacks?\s+(?:are|count as)\s+magical/i.test(String(b && b.desc || '')));
}

// ─── Combatant ⇄ token name matching ─────────────────────────────────────────
// Tokens are matched to combatants BY NAME — there is no shared id — so this
// is the single place that decides whether "Hill Giant 1 1" on the map is the
// same creature as "hill giant 1 1" in the tracker. It lived in three copies
// before; the strict `===` one silently matched two of eight creatures and the
// Turn View drew a map with most of the fight missing.
// Resource pools that are the SAME pool under two names, so they merge instead
// of stacking up. The monk's Ki Points became Focus Points in the 2024 rules;
// the PDF importer derived one name while this app's own class template used
// the other, and nothing compared them — so importing a monk sheet onto a monk
// who already had the pool produced two of it, side by side, each spendable.
//
// Canonical side is the app's existing template name, so nothing that already
// works has to be renamed.
const SKT_RESOURCE_ALIASES = {
  'ki points': 'Focus Points',
  'ki':        'Focus Points',
  'focus':     'Focus Points',
};
// What a long rest gives back in hit dice, in words: every die (the 2024
// rules: "all spent Hit Point Dice") or half of them (2014). For a party,
// both when its characters use different handbooks.
function sktHdRestWords(chars){
  const eds = new Set((chars || []).filter(Boolean).map(c => ((c.build && c.build.edition) || c.rules || '2024') === '2014' ? '2014' : '2024'));
  return eds.size > 1 ? 'hit dice back (all of them in 2024, half in 2014)' : eds.has('2014') ? 'half the hit dice back' : 'every hit die back';
}
// What a pool is called for this character. The pool is Focus Points
// everywhere inside (the merge above keeps it so), but a 2014 monk's handbook,
// and D&D Beyond's 2014 monk, call it Ki Points.
// A character's speed as it stands: exhaustion (5 ft a level in 2024; halved
// at 2 and gone at 5 in 2014), and the conditions that hold it at 0 —
// grappled, restrained, paralyzed, petrified, unconscious, and a 2014 stun
// ("can't move"; the 2024 Stunned doesn't stop movement). { ft, base, why }.
// The sheet showed a grappled character's full 30 ft, and the map measured
// moves against it.
const SKT_SPEED_ZERO = ['lethargic', 'grappled', 'restrained', 'paralyzed', 'petrified', 'unconscious'];
function sktSpeedNow(pc, mode){
  if (!pc) return { ft: 0, base: 0, why: '' };
  // In Wild Shape, the beast's: a dire wolf's 50 ft, and no flying unless it flies.
  const W = typeof sktWildStats === 'function' ? sktWildStats(pc) : null;
  const own = W ? (mode && mode !== 'walk' ? +W.speeds[mode] || 0 : W.speeds.walk)
    : mode && mode !== 'walk' && pc.speeds && pc.speeds[mode] != null ? +pc.speeds[mode] : (pc.spd ?? 30);
  const ed = (pc.build && pc.build.edition) || pc.rules || '2024', exh0 = +pc.exhaustion || 0;
  const co = (typeof state !== 'undefined' && state.combatants || []).find(x => x && x.id === pc.id);
  const conds = [...new Set([...(pc.conditions || []), ...((co && co.conditions) || [])])].map(c => String(c).toLowerCase());
  // (the Fly spell's 60 feet, over a slower one of their own)
  const base = mode === 'fly' && conds.includes('flying') ? Math.max(60, own) : own;
  // (Table rules: conditions and Slow, exhaustion — each can be off.)
  const cOn = sktRuleOn('speedConds'), exh = sktRuleOn('exhaustion') ? exh0 : 0;
  const tg = sktTagsOf((co && co.conditions) || pc.conditions);
  if (cOn && tg.zero) return { ft: 0, base, why: 'Speed 0' };
  const held = cOn && SKT_SPEED_ZERO.concat(ed === '2014' ? ['stunned'] : []).find(c => conds.some(x => x === c || x.startsWith(c + ' ')));
  if (held) return { ft: 0, base, why: held[0].toUpperCase() + held.slice(1) };
  // Slow (a weapon mastery): 10 ft less until the start of the attacker's next turn.
  // (a monster's hit can take 5 or 10: a berserker's javelin, a frost giant's bow)
  const slow = cOn ? Math.max(co && co.slowed ? (+co.slowed.ft || 10) : 0, tg.less) : 0;
  // (the spell: "Speed is halved", after everything else)
  const half = cOn && (conds.includes('slowed') || tg.half) && !conds.includes('unhindered') ? 2 : 1, fast = conds.includes('hasted') ? 2 : 1;
  if (!exh) return { ft: Math.floor(Math.max(0, base - slow) * fast / half), base, why: slow || half > 1 ? 'Slowed' : '' };
  const ft = Math.floor(Math.max(0, (ed === '2024' ? Math.max(0, base - 5 * exh) : exh >= 5 ? 0 : exh >= 2 ? Math.floor(base / 2) : base) - slow) * fast / half);
  return { ft, base, why: ft !== base ? (slow || half > 1 ? 'Exhaustion, slowed' : 'Exhaustion') : '' };
}
function sktResLabel(pc, name){
  const n = String(name == null ? '' : name);
  const e = pc && ((pc.build && pc.build.edition) || pc.rules);
  return n === 'Focus Points' && e === '2014' ? 'Ki Points' : n;
}
// Canonical display name for a resource, or the name unchanged. Comparison is
// case- and space-insensitive on its own, which also folds "Ki points" and
// "Focus  Points" into their canonical spelling.
function sktCanonResource(name){
  const k = sktNormName(name);
  return SKT_RESOURCE_ALIASES[k] || String(name == null ? '' : name).trim();
}
// Fold a resource list so no two entries name the same pool. Keeps the larger
// maximum and the SMALLER current — a fresh import must not hand back points
// the character has already spent.
function sktMergeResources(list){
  if (!Array.isArray(list)) return list;
  const out = [], byKey = new Map();
  list.forEach(r => {
    if (!r || typeof r !== 'object'){ return; }
    const name = sktCanonResource(r.name);
    const key = sktNormName(name);
    const ex = byKey.get(key);
    if (!ex){ const c = { ...r, name }; byKey.set(key, c); out.push(c); return; }
    const max = Math.max(+ex.max || 0, +r.max || 0);
    const cur = Math.min(
      ex.current != null ? +ex.current : max,
      r.current  != null ? +r.current  : max);
    ex.max = max;
    ex.current = Math.max(0, Math.min(max, cur));
  });
  return out;
}


// How many uses of a limited feature the sheet says this character has, as
// {name: max}. Two forms, both of which appear on one sheet:
//
//    | Focus Points: 6 / Short Rest • Special     <- named outright
//    | 3 / Long Rest • 1 Action                   <- named by the bullet above
//
// This exists because a derived table is a guess about a character and the
// sheet is a fact about them. _deriveResources gave a level 6 druid 2 uses of
// Wild Shape; the 2024 rules and the sheet both say 3. Rather than carry a
// table that has to be right for every class in two rule sets, the number the
// sheet states wins wherever it states one.
// Which rules a D&D Beyond PDF was made from. Its feature list names the
// book of each feature — "Rage • PHB-2024 51" against "Rage • PHB 48" — and
// that is the only place the export says. null when it doesn't say.
function sktPdfEdition(featuresText){
  const t = String(featuresText || '');
  if (/•\s*(PHB-2024|XPHB|DMG-2024|XDMG)\b/.test(t)) return '2024';
  if (/•\s*PHB\s+\d/.test(t)) return '2014';
  return null;
}
function sktDeclaredPools(featuresText){
  const text = String(featuresText || '');
  const out = {};
  if (!text.trim()) return out;
  let bullet = '';
  text.split('\n').forEach(raw => {
    const line = raw.trim();
    if (/^\*/.test(line)){ bullet = line.replace(/^\*\s*/, '').split('•')[0].trim(); return; }
    if (!/^\|/.test(line)) return;
    const seg = line.replace(/^\|\s*/, '').replace(/[\s•]+$/, '')
                    .split(/[•:]/).map(s => s.trim()).filter(Boolean);
    // The uses segment is not always last — "6 / Short Rest • Special" puts
    // the activation cost after it.
    const i = seg.findIndex(x => SKT_ACT_USES.test(x));
    if (i < 0) return;
    const n = parseInt(SKT_ACT_USES.exec(seg[i])[1], 10);
    const name = seg.slice(0, i).join(': ') || bullet;
    // Highest wins: a feature can be listed more than once and the larger
    // figure is the one that includes the level bumps.
    if (name && n > 0 && !(out[name] > n)) out[name] = n;
  });
  return out;
}

// "Bonus Action" does not fit a party card, and the Turn View had already
// grown its own copy of this mapping. One function, so the two rows cannot
// drift into abbreviating the same thing differently.
// ── Weapon masteries (2024) ─────────────────────────────────────────────────
// A built character keeps its picks on each attack row (a.mastery). An
// imported one has them only in the PDF's feature text, in two forms:
// "| Greatsword (Graze) •" under Weapon Mastery, and "| Slow (Javelin): 1
// Action" in the actions list. Either gives weapon → mastery.
const SKT_MASTERY_TEXT = {
  Cleave: 'On a hit, one more attack against a creature within 5 ft of the first, once per turn; no ability modifier on its damage unless negative.',
  Graze:  'On a miss, the target still takes damage equal to the ability modifier you attacked with.',
  Nick:   'The Light weapon\u2019s extra attack is part of the Attack action instead of a Bonus Action, once per turn.',
  Push:   'On a hit, push a Large or smaller creature up to 10 ft straight away from you.',
  Sap:    'On a hit, the target has Disadvantage on its next attack roll before your next turn.',
  Slow:   'On a hit that deals damage, the target\u2019s Speed drops by 10 ft until your next turn.',
  Topple: 'On a hit, the target makes a CON save (DC 8 + the attack\u2019s ability modifier + proficiency) or falls Prone.',
  Vex:    'On a hit that deals damage, Advantage on your next attack against it before the end of your next turn.',
};
// A mastery with this character's numbers in it, as D&D Beyond shows them:
// Graze's damage on a miss, Topple's save DC. The ability is the one the
// attack uses (Strength, or Dexterity for a ranged or finesse weapon that
// isn't marked as using Strength).
// The ability modifier a weapon attack uses (Graze's damage, the +3 Cleave's
// damage goes without).
function sktMasteryMod(pc, a){
  const ab = (pc && pc.abilities) || {}, m = k => Math.floor(((+ab[k] || 10) - 10) / 2);
  return a.str ? m('str') : (a.range && !(a.props || []).includes('T')) || (a.props || []).includes('F') ? Math.max(m('dex'), (a.props || []).includes('F') ? m('str') : -99) : m('str');
}
function sktMasteryText(pc, a, ms){
  const base = SKT_MASTERY_TEXT[ms] || '';
  if (!pc || !a) return base;
  const ab = pc.abilities || {}, m = k => Math.floor(((+ab[k] || 10) - 10) / 2);
  const mod = sktMasteryMod(pc, a);
  const pb = +((pc.sheet || {}).profBonus) || (2 + Math.floor(((+pc.level || 1) - 1) / 4));
  if (ms === 'Graze') return 'On a miss, the target still takes ' + Math.max(0, mod) + ' damage (your ' + (a.str ? 'Strength' : 'ability') + ' modifier), of the weapon’s type.';
  if (ms === 'Topple') return 'On a hit, the target makes a DC ' + (8 + mod + pb) + ' Constitution save or falls Prone.';
  if (ms === 'Cleave') return 'On a hit, attack a second creature within 5 ft of the first, once per turn: the weapon’s damage dice' + (mod > 0 ? ', without your +' + mod : '') + '.';
  return base;
}
const _sktMasteryCache = new Map();
function sktImportedMasteries(pc){
  const t = String((pc && pc.sheet && pc.sheet.bio && pc.sheet.bio.features) || '');
  if (_sktMasteryCache.has(t)) return _sktMasteryCache.get(t);
  const P = Object.keys(SKT_MASTERY_TEXT).join('|'), out = {};
  for (const m of t.matchAll(new RegExp('\\|\\s*([^|\\n(\u2022]+?)\\s*\\((' + P + ')\\)\\s*\u2022', 'g'))) out[m[1].trim().toLowerCase()] = m[2];
  for (const m of t.matchAll(new RegExp('\\|\\s*(' + P + ')\\s*\\(([^)\\n]+)\\)\\s*:', 'g'))){ const w = m[2].trim().toLowerCase(); if (!out[w]) out[w] = m[1]; }
  _sktMasteryCache.set(t, out);
  return out;
}
// The mastery an attack row uses ("Graze"), or ''.
function sktMasteryOf(pc, a){
  if (!a) return '';
  if (a.mastery) return a.mastery;
  if (!pc || pc.build) return '';
  const m = sktImportedMasteries(pc);
  const n = String(a.name || '').toLowerCase().replace(/^\+\d\s+/, '').replace(/\s*\+\d$/, '').replace(/\s*\(.*\)$/, '').trim();
  return m[n] || (a.base && m[String(a.base).toLowerCase()]) || '';
}

function sktActionShort(action){
  const s = String(action || '').toLowerCase();
  return s === 'bonus action' ? 'BONUS' : s === 'reaction'      ? 'REACT'
       : s === 'action'       ? 'ACT'   : s === 'magic action'  ? 'MAGIC'
       : s === 'special'      ? 'SPEC'  : s === 'free action'   ? 'FREE'
       : s === 'legendary action' ? 'LEG' : String(action || '—').toUpperCase();
}
// ── Which side a combatant fights for ───────────────────────────────────────
//
// This used to be read straight off isPC, which conflated two unrelated
// facts: "has a character sheet in the party roster" and "is on the party’s
// side". A rival adventuring party, a boss built on class levels, an evil
// duplicate of a player — all of them want the first without the second,
// and there was no way to say so.
//
// isPC keeps its old meaning: this combatant is backed by a record in
// state.party. The record itself now says whose side it is on.
function sktPartyRecord(c){
  if (!c || !c.isPC || typeof state === 'undefined') return null;
  return (state.party || []).find(p => p.id === c.id) || null;
}
function sktIsFoeRecord(p){ return !!(p && p.foe); }
// With the party: one of the players' characters (not a rival) who isn't away.
// Away (the party card's menu): imprisoned by the Deck of Many Things' Donjon,
// a player missing the session. Left out of the party's rests, the roll
// requests, XP shared out, an encounter's difficulty and "the whole party"
// into a fight, until the DM brings them back.
function sktWithParty(p){ return !!p && !p.foe && !p.away; }
// 'party' or 'foe'. Monsters are always foes; a sheet-backed character is
// whichever its record says.
function sktSideOf(c){
  if (!c) return 'foe';
  // A character's own creature (a griffon from their Extras), a spirit their
  // spell summoned, an NPC fighting beside them (the DM's switch): their side.
  if (!c.isPC) return c.ally != null ? (c.ally ? 'party' : 'foe') : c.summon ? 'party' : 'foe';
  return sktIsFoeRecord(sktPartyRecord(c)) ? 'foe' : 'party';
}
// The characters that belong to the players. Everything player-facing reads
// this rather than state.party directly, or a rival’s hit points end up on
// every phone at the table.
function sktPlayerParty(){
  if (typeof state === 'undefined') return [];
  return (state.party || []).filter(p => !sktIsFoeRecord(p));
}
// ── Activatable features, read off an imported sheet ────────────────────────
//
// A D&D Beyond sheet already says everything needed to offer a character's
// options in combat, in two places that are consistently formatted:
//
//   * Monk's Focus • PHB-2024 101
//     ... Flurry of Blows. You can expend 1 Focus Point to make two Unarmed
//     Strikes as a Bonus Action. ...
//        | Flurry of Blows: 1 Bonus Action
//
// The pipe line carries the name and the action-economy cost; the prose
// carries the resource cost. Both are needed: "1 Bonus Action" alone doesn't
// tell you Flurry spends a Focus Point, and "expend 1 Focus Point" alone
// doesn't tell you it's a Bonus Action.
//
// Derived on read rather than stored at import, so it needs no new field, no
// migration, and it updates when the DM edits the features text by hand.
// Results are cached on the text itself, which is the only input.

const SKT_ACT_COST = /^(?:1\s+)?(Action|Bonus Action|Reaction|Magic Action|Free Action|Special|Legendary Action)$/i;
const SKT_ACT_USES = /^(\d+)\s*\/\s*(Short Rest|Long Rest|Rest|Day|Turn|Round|Encounter)$/i;

const _sktActCache = new Map();

// What a party member can activate. A character from the builder carries
// its actions worked out, with the pool each one spends; an imported one
// has them read back out of its sheet's features text. Every screen that
// lists or spends actions asks here, so the two kinds behave the same in the
// party sheet, the Turn View and on the phone.
// ── Bardic Inspiration, end to end ──────────────────────────────────────────
// There were two that never met: the bard's pool of uses, and a "Bardic"
// toggle on every party card. Granting from a card didn't spend a use, and
// spending a use gave nobody a die. Now a grant is one thing — a use comes
// off the bard's pool and the recipient holds that bard's die — from the
// party card, the bard's own phone, or the Turn View.
function sktBardicPool(pc){
  return (pc && Array.isArray(pc.resources)) ? pc.resources.find(r => r.name === 'Bardic Inspiration') || null : null;
}
function sktBards(){ return (state.party || []).filter(p => p && sktBardicPool(p)); }
function sktBardicDie(bard){
  const p = sktBardicPool(bard);
  if (p && p.die) return String(p.die).replace(/^1d/, 'd');
  const lvl = parseInt((bard && bard.level) || 0, 10);
  return lvl >= 15 ? 'd12' : lvl >= 10 ? 'd10' : lvl >= 5 ? 'd8' : 'd6';
}
// Spend one of the bard's uses on the target. '' on success, else why not.
function sktGrantBardic(bardId, targetId){
  const bi = state.party.findIndex(p => p.id === bardId), ti = state.party.findIndex(p => p.id === targetId);
  if (bi < 0 || ti < 0) return 'Character not found';
  if (bi === ti) return 'A bard can\u2019t inspire themself';
  const bard = state.party[bi], tgt = state.party[ti], pool = sktBardicPool(bard);
  if (!pool || pool.current <= 0) return bard.name + ' has no Bardic Inspiration left';
  if (tgt.bardicInspiration) return tgt.name + ' already has a Bardic Inspiration die';
  const die = sktBardicDie(bard);
  const go = () => {
    state.party[bi] = { ...bard, resources: bard.resources.map(r => r === pool ? { ...r, current: r.current - 1 } : r) };
    state.party[ti] = { ...state.party[ti], bardicInspiration: die, bardicFrom: bard.name };
    save();
  };
  if (typeof sktUndoable === 'function') sktUndoable(bard.name + ' inspires ' + tgt.name + ' (' + die + ')', go, { quiet: true }); else go();
  return '';
}
// Ask who should get it, then grant. `from` is the bard; `to` is optional
// (a party card already knows the recipient, and then it asks which bard).
// A halfling's Luck (2014: Lucky): a 1 on the d20 of an attack, an ability
// check or a save is rolled again, the new roll kept. The sheet's own roller
// did it; the Turn View's attacks, checks and death saves and the combat
// panel's saves rolled a bare d20. `roll` is the die to use (n => 1..n);
// `notes`, if given, is told when it happened.
function sktHalflingLucky(c){
  const p = c && c.isPC && (state.party || []).find(x => x.id === c.id);
  return !!p && (((p.sheet || {}).featureList) || []).some(f => f && (f.name === 'Lucky' || f.name === 'Luck') && f.from === 'species');
}
function sktD20Lucky(c, roll, notes){
  const x = roll(20);
  if (x !== 1 || !sktHalflingLucky(c)) return x;
  const y = roll(20);
  if (notes) notes.push('Luck: a 1 rolled again (' + y + ')');
  return y;
}
function sktAskBardic(opts){
  opts = opts || {};
  const say = m => { if (typeof showToast === 'function') showToast(m); };
  const done = (bardId, targetId) => {
    const why = sktGrantBardic(bardId, targetId);
    if (why) say(why);
    else {
      const b = state.party.find(p => p.id === bardId), t = state.party.find(p => p.id === targetId);
      if (typeof showToast === 'function') showToast('🎵 ' + b.name + ' inspires ' + t.name + ' — ' + t.bardicInspiration,
        typeof sktUndo === 'function' ? { action: { label: 'Undo', run: sktUndo } } : undefined);
    }
    try { panelDefs.party && panelDefs.party._render && panelDefs.party._render(); } catch(e){}
    if (typeof opts.after === 'function') opts.after();
  };
  if (opts.from){
    const mates = (state.party || []).filter(p => p.id !== opts.from && sktWithParty(p)), others = mates.filter(p => !p.bardicInspiration);
    // (a party of one has no one to give it to — "everyone already has one" said otherwise)
    if (!others.length){ say(mates.length ? 'Everyone already has a Bardic Inspiration die' : 'There’s no one else in the party to inspire'); return; }
    if (typeof showModal !== 'function') return done(opts.from, others[0].id);
    showModal('🎵 Bardic Inspiration', [{ id: 'to', label: 'Who gets it?', type: 'select',
      options: others.map(p => ({ value: p.id, label: p.name })) }], 'Inspire').then(r => { if (r && r.to) done(opts.from, r.to); });
    return;
  }
  if (opts.to){
    const bards = sktBards().filter(b => b.id !== opts.to);
    const ready = bards.filter(b => (sktBardicPool(b).current || 0) > 0);
    if (!bards.length){ say('No one in the party has Bardic Inspiration to give'); return; }
    if (!ready.length){ say(bards.map(b => b.name).join(' and ') + ' ' + (bards.length === 1 ? 'has' : 'have') + ' no Bardic Inspiration left'); return; }
    if (ready.length === 1 || typeof showModal !== 'function') return done(ready[0].id, opts.to);
    showModal('🎵 Bardic Inspiration', [{ id: 'from', label: 'From which bard?', type: 'select',
      options: ready.map(b => ({ value: b.id, label: b.name + ' (' + sktBardicPool(b).current + ' left)' })) }], 'Inspire')
      .then(r => { if (r && r.from) done(r.from, opts.to); });
  }
}

// Settings → Text size zooms the whole page (body zoom, settings.js). The
// pointer and every box on screen are then in zoomed pixels, the layout in
// unzoomed ones: a drag's movement divided by the workspace zoom alone went
// half as far again at 150% — windows, dividers and the battle map's tokens,
// ruler and pencil. How a browser reports a zoomed page differs, so this is
// measured (the body on screen against its layout width), once per size.
function sktPageZoom(){
  var b = typeof document !== 'undefined' && document.body, bz = b ? b.style.zoom : '';
  if (!bz || Math.abs((parseFloat(bz) || 1) - 1) < 0.001) return 1;
  if (sktPageZoom._key === bz && sktPageZoom._k) return sktPageZoom._k;
  var w = b.offsetWidth, k = w ? b.getBoundingClientRect().width / w : 0;
  if (!(k > 0) || !isFinite(k)) return 1;
  sktPageZoom._key = bz; sktPageZoom._k = Math.abs(k - 1) < 0.02 ? 1 : k;
  return sktPageZoom._k;
}

// Heroes of Faerûn's Circle Magic is a table rule: spellcasters casting one
// spell together. The rules work it out for every 2024 caster when that book
// is on, but it shows only when the DM has switched it on for the campaign
// (party ⋯ menu), so a table that doesn't use it isn't handed seven actions
// per caster. Filtered where shown, so switching it is instant both ways.
// Whether a ranged attack takes a piece of ammunition from the inventory: one
// setting for the whole table (the Party menu), on unless the DM turns it off.
// ─── Typing through a redraw ─────────────────────────────────────────────────
// A window drawn again while someone types in it (a phone's change arriving,
// a timer) lost what was typed and the cursor: a monster's name half-renamed
// in the Combat Tracker went back the moment a player's hit points changed.
// sktKeepTyping(fn): fn redraws; the field being typed in — found again by
// what it is (its id, its data- and name attributes, its place among those
// alike) — gets its text, focus and cursor back. Its change hasn't fired, so
// it still saves when the person is done, as before.
function _sktFieldKey(el){
  let sel = el.tagName.toLowerCase();
  if (el.id) sel += '#' + CSS.escape(el.id);
  else {
    const attrs = [...el.attributes].filter(a => /^data-|^name$|^aria-label$/.test(a.name));
    attrs.forEach(a => { sel += '[' + a.name + '="' + CSS.escape(a.value) + '"]'; });
    if (!attrs.length && el.classList.length) sel += '.' + [...el.classList].map(c => CSS.escape(c)).join('.');
  }
  return { sel, i: Math.max(0, [...document.querySelectorAll(sel)].indexOf(el)) };
}
function _sktTyping(a){
  return !!a && a !== document.body && (a.tagName === 'TEXTAREA' || a.tagName === 'SELECT' || a.isContentEditable
    || (a.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|reset|range|color|file|image)$/i.test(a.type || '')));
}
function sktKeepTyping(fn){
  const a = document.activeElement;
  if (!_sktTyping(a)) return fn();
  let key = null; try { key = _sktFieldKey(a); } catch(e){}
  const ce = a.isContentEditable, val = ce ? a.innerHTML : a.value;
  let ss = null, se = null; try { ss = a.selectionStart; se = a.selectionEnd; } catch(e){}
  const out = fn();
  if (!key || document.activeElement === a && a.isConnected) return out;
  let b = null; try { b = document.querySelectorAll(key.sel)[key.i] || null; } catch(e){}
  if (!b || b === a || !_sktTyping(b)) return out;
  if (ce){ if (b.innerHTML !== val) b.innerHTML = val; } else if (b.value !== val) b.value = val;
  try { b.focus({ preventScroll: true }); } catch(e){ try { b.focus(); } catch(e2){} }
  try { if (ss != null) b.setSelectionRange(ss, se); } catch(e){}
  return out;
}
function sktAmmoOn(){ return sktRuleOn('ammo'); }
function sktCircleMagicOn(){ return sktRuleOn('circleMagic'); }
// ─── Table rules ─────────────────────────────────────────────────────────────
// Every rule the app plays by itself that a table might play otherwise, each
// one switchable for the whole campaign (Settings → Table rules). Stored in
// state.settings.rules {key: true/false}, which syncs, so the players'
// phones follow the DM's choice. Unset is the default — on, as the app has
// always played, except Circle Magic (a book's optional rule). Ammunition and
// Circle Magic kept their own settings before this; those still count until
// a choice is made here.
// [group, key, name, what it does, default, kind ('house' | 'optional')]
const SKT_TABLE_RULES = [
  ['move', 'anyoneMoves', 'Anyone can move any token', 'Players’ phones and the TV can drag every creature they can see — monsters and other characters too, not only their own.'],
  ['move', 'walls', 'Walls and closed doors stop players', 'A player can’t drag their token through a wall or a shut door. The DM always can.'],
  ['move', 'wallsDM', 'Walls stop the DM’s drags too', 'The DM’s token drags stop at walls and shut doors as the players’ do (hold Alt to go through anyway).', false, 'optional'],
  ['move', 'fear', 'Frightened creatures can’t move closer', 'A player can’t move a frightened creature nearer to what frightens it.'],
  ['move', 'spaces', 'One creature to a space', 'A token dropped on another creature slides to the nearest free square.'],
  ['move', 'speedLimit', 'Movement counted against Speed', 'Feet moved each turn are counted against Speed (and Dash), red when over.'],
  ['move', 'speedConds', 'Conditions change Speed', 'Grappled, restrained, paralyzed and the like make Speed 0; Slow takes 10 ft.'],
  ['move', 'terrain', 'Difficult terrain', 'Each foot in difficult terrain costs an extra foot (not when flying).'],
  ['move', 'crawl', 'Crawling and dragging cost double', 'Moving while prone, or dragging a grappled creature, costs twice the feet.'],
  ['move', 'grapple', 'Grapples carried along', 'A grappled creature moves with its grappler, and the grapple ends by itself when the grappler drops, can’t act, or is out of reach.'],
  ['move', 'standUp', 'Standing up costs half your Speed', 'Standing from prone uses half your Speed, and can’t be done with less left.'],
  ['combat', 'oa', 'Opportunity attacks', 'Leaving an enemy’s reach asks whether it takes its opportunity attack.'],
  ['combat', 'sight', 'Players see only what their characters see', 'On players’ screens, darkness, walls and magical darkness hide the map and the monsters in them.'],
  ['combat', 'unseen', 'Unseen attackers and targets', 'Attacking what you can’t see has disadvantage; attacking what can’t see you has advantage.'],
  ['combat', 'cover', 'Cover from the map', 'Creatures and walls in the way give half, three-quarters or total cover by themselves. The DM can still set it.'],
  ['combat', 'condRolls', 'Conditions change rolls', 'Poisoned, prone, restrained, blinded, invisible and the rest give advantage, disadvantage or failed saves.'],
  ['combat', 'range', 'Long range and close quarters', 'A ranged attack at long range, or with an enemy within 5 ft, has disadvantage.'],
  ['combat', 'charm', 'Charmed can’t attack the charmer', 'An attack on the creature that charmed the attacker is refused.'],
  ['combat', 'economy', 'One action, bonus action and reaction a turn', 'A feature is refused once its action, bonus action or reaction is used this turn.'],
  ['combat', 'surprise', 'Surprise', '2014: a surprised creature can’t move or act on its first turn. 2024: it rolls initiative with disadvantage.'],
  ['combat', 'recharge', 'Monsters roll to recharge', 'A spent “Recharge 5–6” ability rolls its d6 at the start of the monster’s turn.'],
  ['combat', 'legendary', 'Legendary action limit', 'A legendary action that costs more than the monster has left is refused.'],
  ['combat', 'lair', 'Lair action reminder', 'A reminder at initiative 20 for a monster with lair actions.'],
  ['combat', 'zones', 'Spell areas ask for their saves', 'A creature that starts or ends its turn in a Moonbeam or a Web on the map, or moves into one, brings up that spell’s save.'],
  ['combat', 'condSaves', 'Saves to end conditions', 'A condition that ends on a save asks for the save at the end of each of the creature’s turns.'],
  ['combat', 'skipDead', 'Defeated monsters’ turns are skipped', 'A monster at 0 hit points (without regeneration to bring it back) loses its turn.'],
  ['combat', 'massive', 'Massive damage', 'Damage that leaves a creature at 0 with as much again as its maximum kills it outright.'],
  ['spells', 'spellLimits', 'Prepared and known spell limits', 'A character prepares or knows only as many spells and cantrips as their class allows.'],
  ['spells', 'slots', 'Casting uses a spell slot', 'A spell cast from the sheet uses a slot, and can’t be cast with none left.'],
  ['spells', 'concOne', 'One concentration spell at a time', 'Starting a concentration spell ends the one already going.'],
  ['spells', 'concSave', 'Concentration saves', 'Damage while concentrating asks for a Constitution save (DC 10 or half the damage).'],
  ['spells', 'circleMagic', 'Circle Magic', 'Heroes of Faerûn: spellcasters’ sheets show the actions for casting a spell together.', false, 'optional'],
  ['chars', 'ammo', 'Ammunition', 'Each ranged attack takes a piece of ammunition from the inventory.'],
  ['chars', 'exhaustion', 'Exhaustion’s penalties', 'Exhaustion lowers d20 rolls and Speed, and level 6 kills.'],
  ['chars', 'attune', 'Three attuned items', 'No more than three magic items attuned at once (more for an artificer).'],
  ['chars', 'multiclass', 'Multiclassing needs 13s', 'Taking a new class needs 13 in the main abilities of both classes.'],
  ['chars', 'hdMin1', 'Hit dice heal at least 1', 'A hit die spent on a short rest heals at least 1, even with a low Constitution.', true, 'house'],
  ['chars', 'shopCoins', 'Buying takes the party’s coins', 'A purchase in the shop takes the price from the party’s coins, and is refused when they can’t pay.', true, 'house'],
].map(r => ({ group: r[0], key: r[1], name: r[2], what: r[3], def: r[4] !== false, kind: r[5] || '' }));
const SKT_TABLE_RULE_GROUPS = { move: 'Movement', combat: 'Combat', spells: 'Spells and concentration', chars: 'Characters and items' };
// Whether a table rule is in play. (An unknown key: on — a typo never
// switches a rule off.)
function sktRuleOn(key){
  const s = (typeof state !== 'undefined' && state && state.settings) || {};
  const r = s.rules;
  if (r && typeof r[key] === 'boolean') return r[key];
  if (key === 'ammo') return s.useAmmunition !== false;
  if (key === 'circleMagic') return !!s.circleMagic;
  const d = SKT_TABLE_RULES.find(x => x.key === key);
  return d ? d.def : true;
}
// Switch one, for everyone (saved, so it syncs).
function sktSetRule(key, on){
  if (typeof state === 'undefined' || !state) return;
  if (!state.settings) state.settings = {};
  state.settings.rules = Object.assign({}, state.settings.rules || {}, { [key]: !!on });
  // (the settings these two had before, kept in step)
  if (key === 'ammo'){ if (on) delete state.settings.useAmmunition; else state.settings.useAmmunition = false; }
  if (key === 'circleMagic') state.settings.circleMagic = !!on;
  if (typeof save === 'function') save();
}
function sktShownActivations(list){
  const a = Array.isArray(list) ? list : [];
  // The same list back when there's nothing to hide (the Turn View and the
  // phone share it).
  if (sktCircleMagicOn() || !a.some(x => x && x.feature === 'Circle Magic')) return a;
  return a.filter(x => !x || x.feature !== 'Circle Magic');
}
// What a use costs now. A feature once a rest whose use is spent, that
// another resource restores ("unless you expend a Psionic Energy Die (no
// action required) to restore your use of it"; a Soulknife's Psychic
// Whispers, free once a long rest and a die after that): that resource pays,
// and `restored` names the use it stands in for. Otherwise the action as it is.
function sktActCost(resources, a){
  const list = Array.isArray(resources) ? resources : [];
  const own = a && a.resource && a.restore ? list.find(r => r && r.name === a.resource) : null;
  if (!own || (+own.current || 0) >= (+a.amount || 1)) return a;
  const alt = list.find(r => r && r.name === a.restore.resource);
  if (!alt || (+alt.current || 0) < (+a.restore.amount || 1)) return a;
  return Object.assign({}, a, { resource: alt.name, amount: +a.restore.amount || 1, restored: a.resource });
}
function sktActivationsOf(pc){
  if (!pc) return [];
  if (pc.build && pc.sheet && Array.isArray(pc.sheet.activations)) return sktShownActivations(pc.sheet.activations);
  return sktDeriveActivations((pc.sheet && pc.sheet.bio && pc.sheet.bio.features) || '');
}

function sktDeriveActivations(featuresText){
  const text = String(featuresText || '');
  if (!text.trim()) return [];
  if (_sktActCache.has(text)) return _sktActCache.get(text);

  const lines = text.split('\n');
  const out = [];
  let bullet = '';

  lines.forEach(raw => {
    const line = raw.trim();
    if (/^\*/.test(line)){
      // "* Hand of Harm • PHB-2024 104" — the source reference is not a name.
      bullet = line.replace(/^\*\s*/, '').split('•')[0].trim();
      return;
    }
    if (!/^\|/.test(line)) return;

    // Peel the cost off the end. Both • and : act as separators, and which one
    // appears varies within a single sheet.
    const body = line.replace(/^\|\s*/, '').replace(/[\s•]+$/, '');
    const seg = body.split(/[•:]/).map(s => s.trim()).filter(Boolean);
    if (!seg.length) return;

    let action = '', uses = '';
    if (SKT_ACT_COST.test(seg[seg.length - 1])) action = seg.pop();
    if (seg.length && SKT_ACT_USES.test(seg[seg.length - 1])) uses = seg.pop();

    // No activation cost at all means this is not something you do — it is a
    // choice the sheet is recording ("| Warrior of Mercy", "| Bronze Dragon").
    if (!action) return;

    const name = seg.join(': ') || bullet;
    if (!name) return;

    out.push({ name, action: action.replace(/^1\s+/, ''), uses, feature: bullet });
  });

  // A pool is not an action. "| Focus Points: 6 / Short Rest • Special" is the
  // sheet declaring the resource that the entries below it spend.
  const pools = new Set(out.filter(a => a.uses && /^special$/i.test(a.action))
                           .map(a => sktCanonResource(a.name).toLowerCase()));
  const acts = out.filter(a => !pools.has(sktCanonResource(a.name).toLowerCase()));

  // Now the resource cost, from the prose. Search forward from where the
  // option is named, stopping at the next bullet or the next sub-option's
  // heading — otherwise Flurry of Blows reads Patient Defense's sentence and
  // every monk option costs the same thing by accident.
  //
  // A sub-option heading is "<Name>. ", with the period. Stopping at a bare
  // mention instead was too eager: Stunning Strike's own text says "when you
  // hit with a Monk weapon or Unarmed Strike, you can expend 1 Focus Point",
  // and cutting at "Unarmed Strike" put the cost outside the window.
  const names = acts.map(a => a.name.split(': ').pop());
  // The slice of prose that belongs to one option, used for both its resource
  // cost and its description. Same window for both, because they are the same
  // question: which sentences are about this feature and not the next one.
  const windowAt = (from, stopAt) => {
    if (from < 0) return null;
    let end = text.length;
    const nb = text.indexOf('\n*', from);
    if (nb > from) end = nb;
    stopAt.forEach(other => {
      if (!other) return;
      const x = text.indexOf(other + '. ', from + 1);
      if (x > from && x < end) end = x;
    });
    return text.slice(from, end);
  };
  const costOf = slice => {
    const m = /expend(?:ing)?\s+(\d+)\s+([A-Z][A-Za-z'’]*(?:\s+[A-Z][A-Za-z'’]*)*)/.exec(slice || '');
    if (!m) return null;
    // "expend 1 Focus Point" — the pool is tracked in the plural, and this is
    // the same alias table the party tracker uses, so a 2014 sheet's Ki Points
    // and a 2024 sheet's Focus Points land on one pool.
    return { amount: parseInt(m[1], 10) || 1,
             resource: sktCanonResource(/s$/i.test(m[2]) ? m[2] : m[2] + 's') };
  };
  // Readable prose out of a raw slice: drop the pipe lines (they are the
  // activation data, already parsed and shown as the chip's own label), drop
  // the "• PHB-2024 101" source reference, and drop the option's own name
  // where it opens the sentence — the panel puts it in the heading.
  const proseOf = (slice, key) => {
    let t = String(slice || '')
      .split('\n')
      .filter(l => !/^\s*\|/.test(l))
      .join(' ')
      .replace(/^\s*\*\s*/, '')
      // Source references only — "• PHB-2024 101", "• WGtE 52" — which is
      // why the page number is required. Without it this also matched the
      // bullets D&D Beyond uses inside prose and ate the word after them,
      // turning "• You can make an Unarmed Strike" into "can make an
      // Unarmed Strike".
      .replace(/•\s*[A-Z][A-Za-z]*(?:-\d{4})?\s+\d{1,4}\b/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (key && t.toLowerCase().indexOf(key.toLowerCase()) === 0){
      t = t.slice(key.length).replace(/^[\s.:—-]+/, '');
    }
    return t;
  };
  // Where the sheet DECLARES an option, as opposed to merely mentioning it.
  // Two forms, and nothing else counts:
  //
  //    * Hand of Harm • PHB-2024 104      a feature bullet
  //    Flurry of Blows. You can expend…   a sub-option heading
  //
  // Taking the first mention anywhere instead started Unarmed Strike's
  // description halfway through Martial Arts' sentence ("as a Bonus Action.
  // can roll 1d8…"), and gave Redirect Attack a description of "1 Reaction"
  // because the only place that string appears is its own pipe line.
  const declPos = n => {
    if (!n) return -1;
    const esc = String(n).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let m = new RegExp('^[^\\S\\n]*\\*[^\\S\\n]*' + esc + '\\b', 'm').exec(text);
    if (m) return m.index;
    m = new RegExp('(^|[.\\n])[^\\S\\n]*' + esc + '\\.\\s', 'm').exec(text);
    return m ? m.index + m[1].length : -1;
  };
  acts.forEach((a, i) => {
    const key = names[i];
    const others = names.filter((o, j) => j !== i && o && o !== key);
    // An option with no declaration of its own belongs to its bullet — that
    // is where both its cost and its description live.
    let from = declPos(key), label = key;
    if (from < 0){ from = declPos(a.feature); label = a.feature; }
    const slice = windowAt(from, others);
    const hit = costOf(slice);
    if (hit){ a.amount = hit.amount; a.resource = hit.resource; }
    a.desc = proseOf(slice, label);
  });

  _sktActCache.set(text, acts);
  return acts;
}

// How a creature rolls initiative: its own advantage or disadvantage ('adv',
// 'dis' or ''), and in the 2024 rules advantage while Invisible and
// disadvantage while Incapacitated (or a condition that includes it).
// Both cancel to a straight roll.
function sktInitCondMode(own, conditions, edition){
  let up = own === 'adv', down = own === 'dis';
  if (edition !== '2014'){
    const cs = (conditions || []).map(x => String(x).toLowerCase());
    if (cs.some(x => /^invisible\b/.test(x))) up = true;
    if (cs.some(x => /^(incapacitated|paralyzed|petrified|stunned|unconscious)\b/.test(x))) down = true;
    if (sktRuleOn('surprise') && cs.some(x => /^surprised\b/.test(x))) down = true;
  }
  return up && !down ? 'adv' : down && !up ? 'dis' : '';
}

// A concentration save's DC after damage: 10 or half the damage, whichever
// is higher — and in the 2024 rules no more than 30. `who` is the party
// member (its rules), or nothing for a monster (the campaign's rules).
function sktConcDc(dmg, who){
  const dc = Math.max(10, Math.floor((+dmg || 0) / 2));
  const ed = (who && (who.rules || (who.build && who.build.edition))) || (typeof state !== 'undefined' && state.settings && state.settings.builderEdition) || '2024';
  return ed === '2024' ? Math.min(30, dc) : dc;
}

function sktNormName(s){
  return String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
}

// Find the token for a combatant: the explicit link first, then exact label,
// then case/space-insensitive, then via the group base name a numbered
// duplicate carries on either side.
//
// `cid` is the strong match and only auto-placed tokens carry it. Without it,
// renaming a combatant orphaned its token: the reconciler culled the old one
// and placed a new one at the view centre, so a rename mid-fight silently
// teleported the creature across the map.
function sktTokenForCombatant(tokens, c){
  if (!c || !Array.isArray(tokens)) return null;
  if (c.id != null){
    const linked = tokens.find(t => t.cid != null && t.cid === c.id);
    if (linked) return linked;
  }
  const exact = tokens.find(t => t.label === c.name);
  if (exact) return exact;
  const n = sktNormName(c.name);
  return tokens.find(t => sktNormName(t.label) === n)
      || (c.baseName ? tokens.find(t => sktNormName(t.label) === sktNormName(c.baseName)) : null)
      || tokens.find(t => t.baseName && sktNormName(t.baseName) === n)
      || null;
}

// ─── Movement this turn ──────────────────────────────────────────────────────
// "You can move a distance up to your Speed" on your turn, and the Dash action
// adds that much again. What the creature has moved so far is kept on its map
// token, keyed by round and turn, so a move from any surface counts — the DM's
// map, the Turn View's, a player's phone — and a new turn starts at nothing
// without anyone resetting it.
function sktMoveKey(){
  return (typeof state !== 'undefined' && state && state.activeCombatantId) ? (state.combatRound || 1) + ':' + state.activeCombatantId : null;
}
// A fight nobody ended. The gray ooze's of 2026-12-27 was still up three days
// on — round 1, the ooze at 2 HP, its turn across the top of every player's
// phone. When this device last saw the fight change (the round, the turn, a
// monster's HP or conditions — not a character's, who rests and levels up
// between sessions), kept here and not synced; the first time, from the
// table's last roll, if the fight is older than this. Eight hours without a
// change is another day's fight: that time, else 0.
const SKT_FIGHT_SEEN = 'skt-fight-seen-v1', SKT_FIGHT_STALE = 8 * 3600 * 1000;
function sktFightSig(){
  if (typeof state === 'undefined' || !state || !state.activeCombatantId || !(state.combatants || []).length) return '';
  return (state.combatRound || 1) + ':' + state.activeCombatantId + '|' + state.combatants.filter(c => c && !c.isPC).map(c => [c.id, c.hp, c.tempHp || 0, (c.conditions || []).length].join(':')).join(',');
}
function sktFightStale(now){
  now = now || Date.now();
  const sig = sktFightSig();
  let rec = null; try { rec = JSON.parse(localStorage.getItem(SKT_FIGHT_SEEN) || 'null'); } catch(e){}
  if (!rec || rec.sig !== sig){
    let at = now;
    if (!rec && sig){
      const last = typeof sktLogEntries === 'function' ? sktLogEntries().reduce((m, e) => Math.max(m, +e.at || 0), 0) : 0;
      if (last && last < now) at = last;
    }
    rec = { sig, at };
    try { localStorage.setItem(SKT_FIGHT_SEEN, JSON.stringify(rec)); } catch(e){}
  }
  return sig && now - rec.at >= SKT_FIGHT_STALE ? rec.at : 0;
}
// What the tracker's buffs add to a character now: their AC and hit points
// are on the sheet's numbers while they last (combat.js _applyBuffDelta).
// A spell's switch turned on for a character: Aid's with what its slot gives,
// Protection from Poison with the poison gone.
// (`by`: whose concentration keeps it up — it comes off when that ends, _endConcConditions)
function sktStateOn(p, key, lvl, opt, by){
  if (by) p.activeBy = Object.assign({}, p.activeBy, { [key]: by });
  p.active = Object.assign({}, p.active, { [key]: true }, opt ? { [key + ':opt']: opt } : {}, key === 'Aid' ? { 'Aid:opt': '+' + 5 * Math.max(1, (+lvl || 2) - 1) } : {});
  // (its temporary hit points with it, unless they have more)
  if (key === 'Armor of Agathys'){ const n = 5 * Math.max(1, +lvl || 1); p.active[key + ':opt'] = String(n); p.tempHp = Math.max(+p.tempHp || 0, n); }
  if (key === 'Protection from Poison' && Array.isArray(p.conditions)) p.conditions = p.conditions.filter(x => String(x).toLowerCase() !== 'poisoned');
}
// Death Ward on them (the sheet's switch, or the tracker's chip on a monster
// or a character from a PDF), used up: "the first time the target would drop
// to 0 Hit Points … drops to 1 instead, and the spell ends". True when it was.
function sktDeathWard(p, c){
  const on = !!(p && (p.active || {})['Death Ward']), chip = x => !!x && x.label === 'Death Ward';
  if (on){ const a = Object.assign({}, p.active); delete a['Death Ward']; p.active = Object.keys(a).length ? a : null; }
  const b = !!c && (c.buffs || []).some(chip);
  if (b) c.buffs = c.buffs.filter(x => !chip(x));
  return on || b;
}
// Aid's switch on a character's sheet: how many hit points it is giving.
function sktAidNow(p){ const a = (p || {}).active || {}; return a.Aid ? Math.max(5, parseInt(a['Aid:opt'], 10) || 5) : 0; }
function sktBuffSum(id){
  const c = id && typeof state !== 'undefined' && state ? (state.combatants || []).find(x => x && x.isPC && x.id === id) : null;
  const b = c && Array.isArray(c.buffs) ? c.buffs.filter(Boolean) : [];
  // (and the Aid already in their hit points, by their sheet's switch)
  const p = id && typeof state !== 'undefined' && state ? (state.party || []).find(x => x && x.id === id) : null, aid = +(((p || {}).sheet || {}).aidHp) || 0;
  return { aid, ac: b.reduce((t, x) => t + (+x.ac || 0), 0), hp: aid + b.reduce((t, x) => t + (+x.hp || 0), 0), names: b.filter(x => +x.ac).map(x => (x.label || 'buff') + ' ' + (+x.ac > 0 ? '+' : '') + +x.ac) };
}
// A built character's AC, initiative or speed typed in: the build's custom
// bonus, or the next working-out undoes it. `was` is the character before.
function sktTypedStat(p, was, f, v){
  if (!p || !was || !was.build) return p;
  const key = f === 'spd' ? 'speed' : f, ov = Object.assign({}, was.build.overrides);
  // Against what the rules make it, not the number saved: one that had come
  // apart from them (Namroc's 14, where the rules say 17) typed as 15 was kept
  // as +1 and came back as 18, and typed as 14 wasn't kept at all.
  const R = typeof _sktRulesReady !== 'undefined' && _sktRulesReady[(was.build.edition || was.rules) === '2014' ? '2014' : '2024'];
  if (R && typeof sktComputeCharacter === 'function'){
    const set = { ac: 'acSet', init: 'initSet' }[f], had = set && ov[set] != null && ov[set] !== '';
    const work = o => sktComputeCharacter(Object.assign(JSON.parse(JSON.stringify(was.build)), { overrides: o }), R, was);
    delete ov[key]; if (set) delete ov[set];
    let rec = work(ov);
    if (+rec[f] !== v){
      if (!had){ ov[key] = v - (+rec[f] || 0); rec = work(ov); }
      // (a number set outright stays one; and so does one a bonus can't reach,
      // Barkskin keeping it at 17)
      if (set && +rec[f] !== v){ delete ov[key]; ov[set] = v; rec = work(ov); if (+rec[f] !== v){ ov[set] = 2 * v - rec[f]; rec = work(ov); } }
    }
    const out = Object.assign({}, p, { build: Object.assign({}, p.build, { overrides: ov }) });
    if (f === 'ac' && p.sheet && rec.sheet) out.sheet = Object.assign({}, p.sheet, { acDetail: rec.sheet.acDetail });
    return out;
  }
  const base = (+was[f] || 0) - (+ov[key] || 0), delta = v - base;
  if (delta) ov[key] = delta; else delete ov[key];
  return Object.assign({}, p, { build: Object.assign({}, p.build, { overrides: ov }) });
}
function sktFightDay(at){ return new Date(at).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }); }
// What a spell's failed save inflicts (Hold Person's paralysis), for the
// spell's duration when its text says "for the duration", held by the
// caster's concentration when the spell is. Null for none. A monster's spell
// and a character's cast read it the same way.
// Spells whose failed save does more than one sentence says: Hypnotic
// Pattern's charmed creature is incapacitated too and wakes when hurt;
// Tasha's Hideous Laughter's prone one is incapacitated and saves again when
// hurt; Sleep's ends on damage. Read from the text, the pattern's creatures
// went on acting and the laughter only knocked them down. (Blindness/
// Deafness stays the caster's choice, not one to guess at.)
const SKT_SPELL_CONDS = {
  'Hypnotic Pattern': { cond: 'Charmed', also: 'Incapacitated', endsOnDamage: true },
  "Tasha's Hideous Laughter": { cond: 'Prone', also: 'Incapacitated', repeat: true, saveOnDamage: true },
  'Hideous Laughter': { cond: 'Prone', also: 'Incapacitated', repeat: true, saveOnDamage: true },
  // charmed until the spell ends, or until the caster or its allies harm it
  'Charm Person': { cond: 'Charmed', endsOnDamage: true },
  'Charm Monster': { cond: 'Charmed', endsOnDamage: true },
  // away in a demiplane, incapacitated, for the spell's minute
  'Banishment': { cond: 'Incapacitated' },
  // (2014) "poisoned until the end of your next turn"
  'Ray of Sickness': { cond: 'Poisoned', dur: { kind: 'end-next', src: true } },
  'Snare': { cond: 'Restrained' },
  // (2024) incapacitated until the end of its next turn, then a second save:
  // failed, it's asleep for the spell's minute
  'Sleep': { cond: 'Incapacitated', repeat: true, then: 'Unconscious', endsOnDamage: true },
  // What a spell does that is no condition in the book, kept as one (its
  // chip, its save each turn, its end with the concentration): SKT_SPELL_STATES.
  'Slow': { cond: 'Slowed', repeat: true },
  'Confusion': { cond: 'Confused', repeat: true },
  'Ray of Enfeeblement': { cond: 'Enfeebled', repeat: true },
  'Phantasmal Killer': { cond: 'Haunted', repeat: true, failDmg: true },
  'Faerie Fire': { cond: 'Outlined' },
  'Bane': { cond: 'Baned' },
  'Bestow Curse': { cond: 'Cursed' },
  // "If it doesn't drop the object, it has Disadvantage on attack rolls and
  // ability checks until the start of your next turn."
  'Heat Metal': { cond: 'Scalded', dur: { kind: 'start-next', src: true } },
};
// Those: what each means, said on the creature's turn; `noRx`, no reactions.
const SKT_SPELL_STATES = {
  Slowed: { noRx: true, line: 'half Speed, −2 to AC and Dexterity saves, no reactions · an action or a Bonus Action, not both · one attack with the Attack action · a spell with gestures can fail (1 in 4)' },
  Confused: { noRx: true, line: 'no reactions or Bonus Actions · a d10 at the start of each turn says what it does' },
  Enfeebled: { line: 'disadvantage on Strength attacks, checks and saves · 1d8 off each of its damage rolls' },
  Haunted: { line: 'disadvantage on attacks and ability checks · the psychic damage again on each failed save' },
  Outlined: { line: 'attack rolls against it have advantage · being Invisible does nothing for it' },
  Baned: { line: '1d4 off its attack rolls and saving throws' },
  Cursed: { line: 'what the caster chose: disadvantage on one ability’s checks and saves · or on attacks against the caster · or a Wisdom save each turn, or only Dodge · or 1d8 more necrotic damage from the caster' },
  Sanctuary: { good: true, line: 'whoever targets it with an attack or a harmful spell makes a Wisdom save first, or picks another target · over when it attacks, casts a spell or deals damage' },
  Scalded: { line: 'holding or wearing the red-hot metal: disadvantage on attacks and ability checks · take this off if it dropped it' },
  Hasted: { good: true, line: 'double Speed, +2 AC, advantage on Dexterity saves · one more action each turn: one attack, Dash, Disengage, Hide or Utilize' },
  Lethargic: { noRx: true, line: 'the Haste is over: it can’t move or act until the end of its next turn' },
  Stoneskin: { good: true, line: 'resistance to bludgeoning, piercing and slashing damage' },
  Heroic: { good: true, line: 'can’t be Frightened · temporary hit points at the start of each of its turns' },
  Mirrored: { good: true, line: 'illusory duplicates: a hit on it can strike one of them instead' },
  Unhindered: { good: true, line: 'difficult terrain costs nothing extra · magic can’t slow, paralyze or restrain it · 5 feet of movement escapes a grapple or bonds' },
  Enlarged: { good: true, line: 'one size larger · advantage on Strength checks and saves · 1d4 more damage with weapons and Unarmed Strikes' },
  Reduced: { line: 'one size smaller · disadvantage on Strength checks and saves · 1d4 less damage with weapons and Unarmed Strikes (never below 1)' },
  Leaping: { good: true, line: 'once on each of its turns, a jump of up to 30 feet for 10 feet of its movement (2014 rules: its jumps go three times as far)' },
  Unhealing: { line: 'can’t regain hit points' },
  Trapped: { line: 'its leg is in a trap’s jaws: it can go no further than the chain (about 3 ft) until it breaks free' },
  Oiled: { line: 'covered in oil: the next Fire damage it takes is 5 more, and the oil is gone · dry after a minute' },
  Flying: { good: true, line: 'a Fly Speed of 60 feet, and it can hover · it falls if this ends in the air' },
};
// Bestow Curse: what its caster chose, by the card's words. → 'str'… (an
// ability), 'atk' (attacks on the caster), 'turn' (a save each turn), 'hurt'.
const SKT_CURSES = { 'Strength': 'str', 'Dexterity': 'dex', 'Constitution': 'con', 'Intelligence': 'int', 'Wisdom': 'wis', 'Charisma': 'cha', 'Attacks on the caster': 'atk', 'Lost turns': 'turn', 'Extra damage': 'hurt' };
function sktCurseOf(c){ const t = c && (c.conditions || []).includes('Cursed') && (c.condTimers || {}).Cursed; return t && t.curse ? t : null; }
function sktCurseLine(t, by){
  const n = Object.keys(SKT_CURSES).find(k => SKT_CURSES[k] === t.curse);
  return t.curse === 'atk' ? 'disadvantage on attack rolls against ' + by : t.curse === 'turn' ? 'a Wisdom save at the start of each of its turns, or its action is lost' : t.curse === 'hurt' ? '1d8 more necrotic damage from ' + by + '’s attacks and spells' : 'disadvantage on ' + n + ' checks and saves';
}
// The area a spell covers, for the map: { shape, ft (radius or length), w, h,
// self (it starts from the caster) }, read from its range and its text. Null
// for none, or for one nobody lays on a battle map (an Alarm, a Glyph).
const SKT_NO_AREA = new Set(['Alarm', 'Elementalism', 'Glyph of Warding', 'Guards and Wards', 'Purify Food and Drink', 'Symbol', "Dragon's Breath", 'Hallucinatory Terrain', 'Move Earth', "Heroes' Feast", 'Mass Cure Wounds',
  'Detect Evil and Good', 'Detect Magic', 'Detect Poison and Disease', 'Speak with Plants', 'Antipathy/Sympathy', 'Druid Grove', 'Mold Earth', 'Shape Water', 'Control Flames', 'Booming Blade', 'Green-Flame Blade', 'Lightning Lure',
  'Investiture of Flame', 'Investiture of Ice', 'Investiture of Stone', 'Investiture of Wind']);
const SKT_AREA_COLOR = { fire: '#ff7a3d', cold: '#7cc7ff', lightning: '#6aa9ff', thunder: '#b9a6ff', acid: '#a6e04a', poison: '#6fbf4a', necrotic: '#8f6bb3', radiant: '#ffe08a', psychic: '#ff7ad1', force: '#c9b3ff' };
function sktSpellArea(s){
  if (!s || SKT_NO_AREA.has(s.name)) return null;
  if (s.name === 'Acid Splash' && /radius/i.test(JSON.stringify(s.entries || []))) s = Object.assign({}, s, { areaTags: ['S'] });   // (2024's bubble: its tag left out)
  const r = s.range || {}, self = (r.distance || {}).type === 'feet' ? +r.distance.amount || 0 : 0, num = '(\\d+)[- ]f(?:oo|ee)t';
  const t = JSON.stringify(s.entries || []).replace(/\{@\w+ ([^|}]+)[^}]*\}/g, '$1').replace(/\s*\[Area of Effect\]/gi, '');
  const out = (shape, ft, x) => Object.assign({ spell: s.name, shape, ft: +ft, conc: !!s.concentration, round: /spreads around corners/i.test(t) || undefined,
    // ("Its area is Heavily Obscured": fog, and the like; Hunger of Hadar is a blackness no light gets into)
    fog: (/^(circle|cyl)$/.test(shape) && (/heavily obscured/i.test(JSON.stringify(s.entries || [])) || s.name === 'Hunger of Hadar')) || undefined,
    // (its ground costs double: everyone's, or "for your enemies" — Spirit
    // Guardians halves their Speed in it, which comes to the same)
    rough: !/^(circle|cyl|cube|aura)$/.test(shape) || /^(Distorted Distance|Nathair's Mischief)$/.test(s.name) ? undefined
      : s.name === 'Spirit Guardians' || /difficult terrain[^.]{0,12}for (?:your enemies|creatures other than you)/i.test(t) ? 'foes' : /difficult terrain/i.test(t) ? 'all' : undefined,
    next: /difficult terrain until the end of your next turn/i.test(t) || undefined,
    instant: ((s.duration || [])[0] || {}).type === 'instant', color: (s.name !== 'Web' && SKT_AREA_COLOR[(s.damageInflict || [])[0]]) || '#b9c2cc' }, x || {});
  if (/^(emanation|radius|sphere|hemisphere)$/.test(r.type) && self) return out('aura', self, { self: true });
  if (r.type === 'cone' && self) return out('cone', self, { self: true });
  if (r.type === 'cube' && self) return out('cube', self, { self: true });
  if (r.type === 'line' && self){ const w = new RegExp(num + '[- ]wide', 'i').exec(t); return out('line', self, { self: true, w: w ? +w[1] : 5 }); }
  // (2024's Conjure Animals: a Large pack, and the 10 feet around it)
  if (/\bLarge pack of spectral\b/i.test(t)) return out('circle', 15, { pack: true });
  // (Flaming Sphere: its square, and the 5 feet round it)
  if (s.name === 'Flaming Sphere') return out('cube', 15, { pack: true });
  if (!(s.areaTags || []).some(a => /^[SCNYQRHL]$/.test(a))) return null;
  let m;
  if (/^(Maddening )?Darkness$/.test(s.name)) return out('darkness', s.name === 'Darkness' ? 15 : 60);
  if ((m = new RegExp(num + '[- ]radius,? ' + num + '[- ](?:high|tall) cylinder', 'i').exec(t))) return out('cyl', m[1], { h: +m[2] });
  if ((m = new RegExp(num + '[- ](?:high|tall),? ' + num + '[- ]radius cylinder', 'i').exec(t)) || (m = new RegExp('cylinder[^.]*?' + num + ' (?:high|tall)[^.]*?' + num + '[- ]radius', 'i').exec(t))) return out('cyl', m[2], { h: +m[1] });
  if ((m = new RegExp(num + '[- ]radius', 'i').exec(t))) return out('circle', m[1]);
  if ((m = new RegExp(num + ' (?:cube|square)', 'i').exec(t)) || (m = new RegExp('cube ' + num + ' on each side', 'i').exec(t))) return out('cube', m[1]);
  return null;
}
// When a spell's area acts on whoever is in it again: { start, end: of that
// creature's turn; enter: it walks in; moves: the area comes to it; foes: the
// other side only }, read from its text. Null for one that acts once.
function sktSpellZone(s){
  if (!s || !sktSpellArea(s) || /^(Aura of Life|Healing Spirit|Conjure Celestial|Fear|Control Water|Control Winds)$/.test(s.name)) return null;
  const t = JSON.stringify(s.entries || []).replace(/\{@\w+ ([^|}]+)[^}]*\}/g, '$1').replace(/\s*\[Area of Effect\]/gi, '');
  if (s.name === 'Flaming Sphere') return { start: false, end: true, enter: true, moves: true, ram: true, later: true, foes: false };
  const z = { start: /starts its turn (?:there|in)\b|within the cloud at the start of its turn/i.test(t), end: /ends its turn (?:there|in)\b/i.test(t) };
  // (Spike Growth: "2d4 Piercing damage for every 5 feet it travels")
  if (/\bdamage for every 5 feet it travels\b/i.test(t)) return { walk: true };
  if (!z.start && !z.end) return null;
  z.enter = /\b(?:enters|moves into)\b/i.test(t);
  z.moves = /\b(?:enters|moves into) (?:its|a creature's|the) space|\bmoves within \d+ feet of a creature\b/i.test(t);
  // Nothing when it's cast (Web: whoever walks in, or starts a turn there), or
  // at once too ("When the Cylinder appears, each creature in it …").
  z.later = !/\bappears,? [^.]*\b(?:each|any)\b|when (?:it|the [a-z ]+) appears?\b|(?:space|on the ground) when you cast|each creature (?:standing |you can see )?in (?:that area|the (?:sphere|line))\b/i.test(t);
  z.foes = s.name === 'Spirit Guardians' || /you can force (?:that|the) creature/i.test(t);
  return z;
}
// Spell areas whose time is up: the caster stopped concentrating, or the
// turn an instant one (a Fireball) was laid in has passed. The DM's screen
// takes them off for everyone. One that came before the news of the
// concentration did is given 20 seconds, or the phone that had just cast it
// saw it go.
const _sktAreaSeen = {};
// Concentrating on this spell? With "One concentration spell at a time" off,
// two are kept as "Bless + Web": read whole, neither was being kept up, and
// both ended. …and what's left of it without that one (null for nothing).
function sktConcOn(conc, spell){ return !!spell && String(conc || '').split(' + ').includes(spell); }
function sktConcLess(conc, spell){ return String(conc || '').split(' + ').filter(x => x && x !== spell).join(' + ') || null; }
function sktAreaOver(t, now){
  if (!t || t.k !== 'tpl' || !t.cast) return false;
  const seen = _sktAreaSeen[t.id] || (_sktAreaSeen[t.id] = { at: now, on: false });
  // (Ice Storm's hail: "until the end of your next turn")
  if (t.turn && t.next){
    const r = (+state.combatRound || 1) - parseInt(t.turn, 10), on = state.activeCombatantId; if (!on) return false;
    if (r === 1 && on === t.cast) seen.on = true;
    return r > 1 || (r === 1 && seen.on && on !== t.cast);
  }
  if (t.turn) return !!state.activeCombatantId && t.turn !== (+state.combatRound || 1) + '|' + state.activeCombatantId;
  if (!t.conc) return false;
  const p = (state.party || []).find(x => x && x.id === t.cast), on = !!p && sktConcOn(p.concentration, t.spell);
  if (on){ seen.on = true; return false; }
  if (p && !seen.on && now - seen.at <= 20000) sktSweepSoon(20500);   // (looked at again once its time is up)
  return !!p && (seen.on || now - seen.at > 20000);
}
let _sktSweepT = null, _sktSweepAt = 0;
function sktSweepSoon(ms){
  if (document.body.classList.contains('player-mode')) return;
  const at = Date.now() + ms; if (_sktSweepT && _sktSweepAt <= at) return;
  clearTimeout(_sktSweepT); _sktSweepAt = at;
  _sktSweepT = setTimeout(() => { _sktSweepT = null; try { sktSweepSpellAreas(); } catch(e){} }, ms);
}
function sktSweepSpellAreas(){
  if (document.body.classList.contains('player-mode') || typeof state === 'undefined' || !state) return;
  const B = typeof panelDefs !== 'undefined' && panelDefs.battlemap, now = Date.now();
  if (B && B._body){
    if (B._areaDragging){ sktSweepSoon(1000); return; }
    try { panelDefs.combat._zoneWatch(); } catch(e){}
    const gone = (B._drawings || []).filter(t => sktAreaOver(t, now)); if (!gone.length) return;
    B._drawings = B._drawings.filter(t => !gone.includes(t)); B._saveMap(true); B._renderAreas(); return;
  }
  const raw = localStorage.getItem('skt-battlemap-v1'); if (!raw || raw.indexOf('"cast":') < 0) return;
  try { const d = JSON.parse(raw), n = (d.drawings || []).filter(t => !sktAreaOver(t, now)); if (n.length !== (d.drawings || []).length){ d.drawings = n; localStorage.setItem('skt-battlemap-v1', JSON.stringify(d)); } } catch(e){}
}
// Enlarge/Reduce on it: 1, −1 or 0 sizes.
function sktGrown(c){ return sktInState(c, 'Enlarged') ? 1 : sktInState(c, 'Reduced') ? -1 : 0; }
// A character's extra damage to roll after a hit: the sheet's, and Enlarge's
// while it's on them in the fight (not twice, with the sheet's own switch on).
function sktExtraDmg(p){
  const list = ((p || {}).sheet || {}).extraDamage || [], c = p && typeof state !== 'undefined' && state ? (state.combatants || []).find(x => x && x.isPC && x.id === p.id) : null;
  return sktGrown(c) > 0 && !list.some(x => x && x.label === 'Enlarge') ? list.concat([{ label: 'Enlarge', dice: '1d4', weapon: true, note: 'every hit with a weapon or an Unarmed Strike, enlarged' }]) : list;
}
// Stoneskin on it, against this damage (2014: not from a magical attack).
function sktStoneskin(c, type, magical){
  return /^(bludgeoning|piercing|slashing)$/i.test(type || '') && sktInState(c, 'Stoneskin') && !(magical && ((typeof state !== 'undefined' && state.settings && state.settings.builderEdition) || '2024') === '2014');
}
function sktInState(c, n){ n = String(n).toLowerCase(); return !!c && (c.conditions || []).some(x => String(x).toLowerCase() === n); }
// Confusion's d10 (2024's direction is a d4; 2014's a d8, any way at all).
function sktConfusionRow(n){
  return n === 1 ? 'no action: it uses all its movement to go one way' : n <= 6 ? 'it doesn’t move or take an action' : n <= 8 ? 'it doesn’t move, and makes one melee attack against a random creature in reach (none there: nothing)' : 'it does as it likes';
}
// A damage roll in a spell's text that isn't the spell's: Web's "Any 5-foot
// cube of webs exposed to fire burns away … dealing 2d4 Fire damage to any
// creature that starts its turn in the fire". It was Web's only roll, so the
// sheet listed Web as "DC 14 DEX · 2d4 fire" — as if the save were against
// fire damage (it's against being Restrained) — and a failed save dealt it.
// `txt` is the spell's entries as JSON, `at` where the {@damage} starts.
function sktIncidentalDmg(txt, at){
  const t = String(txt || ''), a = Math.max(t.lastIndexOf('.', at), t.lastIndexOf('"', at)), z = t.indexOf('.', at);
  return /\bexposed to fire\b[^.]*\bburns? away\b/i.test(t.slice(a + 1, z < 0 ? undefined : z));
}
// The way out of what holds someone: "As an action, the restrained target can
// make a DC 12 Strength check, bursting the webbing" (a giant spider), "can
// take an action to make a Strength (Athletics) check against your spell save
// DC" (Web, Entangle). Nobody could: the DM took it off by hand.
//   -> { ab: ['str'], skill: 'athletics' | '', dc: 12 | null (the caster's) }
function sktFreeOf(text){
  const t = String(text || '').replace(/\{@dc (\d+)[^}]*\}/g, 'DC $1').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1');
  for (const sen of t.split(/(?<=\.)\s+/)){
    if (!/\baction\b/i.test(sen) || /\bweapon\b|\bescape the grapple\b/i.test(sen) || !/\b(?:restrained|free|freed|freeing|bursting|escape|escaping|break|trapped|engulfed|spell save DC)\b/i.test(sen)) continue;
    const m = /\b(?:DC )?(\d+)? ?\b(Strength|Dexterity)(?: \((Athletics|Acrobatics)\))?(?: check)?(?: or (?:a )?(?:DC \d+ )?(Strength|Dexterity)(?: \((?:Athletics|Acrobatics)\))?)? check\b/i.exec(sen)
      || /\b(?:DC )?(\d+)? ?\b(Strength|Dexterity)(?: \((Athletics|Acrobatics)\))? check\b/i.exec(sen);
    if (!m) continue;
    if (!m[1] && !/\bspell(?:['’]s)? save DC\b/i.test(sen)) continue;
    const ab = [m[2], m[4]].filter(Boolean).map(x => x.slice(0, 3).toLowerCase());
    return { ab: [...new Set(ab)], skill: m[3] ? m[3].toLowerCase() : '', dc: m[1] ? +m[1] : null };
  }
  return null;
}
function sktSpellSaveCond(s){
  if (!s || !(s.savingThrow || []).length || typeof sktSaveCondition !== 'function') return null;
  const plain = (s.entries || []).map(e => typeof e === 'string' ? e : JSON.stringify(e)).join(' ').replace(/\{@\w+ ([^}|]+)[^}]*\}/g, '$1');
  // (from the sentence with the save: Web's comes after four about the webs)
  const at = plain.search(/saving throw/i);
  const fixed = SKT_SPELL_CONDS[s.name];
  // (2014's leaves its target Frightened, and hurts only from the first failed repeat)
  if (fixed && s.name === 'Phantasmal Killer' && /\bbecomes frightened\b/i.test(plain)) return { cond: 'Frightened', repeat: true, failDmg: true, later: true, dur: { kind: 'rounds', left: 10 }, concSpell: s.name };
  const cond = fixed ? Object.assign({}, fixed) : sktSaveCondition(plain, at < 0 ? 0 : plain.lastIndexOf('.', at) + 1);
  // Sleep (2024): "The spell ends on a target if it takes damage".
  if (cond && !fixed && /\bends (?:on|for) (?:a|an affected|the) (?:target|creature) if it takes (?:any )?damage\b/i.test(plain)) cond.endsOnDamage = true;
  // The condition's own length, where its sentence gives one, not the
  // spell's minute: Sunbeam's Blinded "until the start of your next turn"
  // (the caster's), Color Spray's "until the end of your next turn",
  // Stinking Cloud's Poisoned "until the end of the current turn".
  const sen = cond ? (plain.split(/(?<=\.)\s+/).find(z => new RegExp('\\b' + cond.cond + '\\b', 'i').test(z)) || '') : '';
  if (cond && !fixed){
    const yours = /\buntil the (end|start) of your next turn\b/i.exec(sen) || (/\buntil your next turn\b/i.test(sen) ? [0, 'start'] : null);
    if (yours) cond.dur = { kind: yours[1].toLowerCase() + '-next', src: true };
    else if (/\buntil the end of the current turn\b/i.test(sen)) cond.dur = { kind: 'end-this' };
  }
  // Prone has no length: it lasts until the creature stands up. Sleet
  // Storm's ended when the druid's concentration did (or a minute on), and
  // every creature it had knocked down was up for nothing.
  const prone = !!cond && !fixed && cond.cond === 'Prone' && !/\bfor the duration\b|\buntil the spell ends\b/i.test(sen);
  // (and 2024's Sleet Storm: "have the Prone condition and lose Concentration")
  if (cond && /\band loses? concentration\b/i.test(sen)) cond.breaksConc = true;
  if (prone){ delete cond.dur; return cond; }
  const d = (s.duration || [])[0];
  if (cond && !cond.dur && d && d.type === 'timed' && d.duration){
    const amt = +d.duration.amount || 1, u = d.duration.type;
    const rounds = u === 'round' ? amt : u === 'minute' ? amt * 10 : 0;
    if (rounds && rounds <= 100) cond.dur = { kind: 'rounds', left: rounds };
  }
  // Held by the caster's concentration: it ends when that does.
  if (cond && d && d.concentration) cond.concSpell = s.name;
  return cond;
}
// A monster's exhaustion (a character's is on its sheet, csRollEffects):
// 2024, −2 a level on every d20 test; 2014, disadvantage on ability checks
// from level 1 and on attacks and saves from level 3. → { lvl, bonus, dis }
function sktMonsterExh(c, kind){
  const lvl = c && !c.isPC && sktRuleOn('exhaustion') ? Math.max(0, Math.min(6, +c.exhaustion || 0)) : 0;
  if (!lvl) return { lvl: 0, bonus: 0, dis: false };
  const ed = (typeof state !== 'undefined' && state.settings && state.settings.builderEdition) || '2024';
  if (ed === '2014') return { lvl, bonus: 0, dis: kind === 'check' ? lvl >= 1 : lvl >= 3 };
  return { lvl, bonus: -2 * lvl, dis: false };
}
// The creature whose turn it is, when `tok` is its token; else null.
function sktMoverOf(tokens, tok){
  if (!sktMoveKey() || !tok) return null;
  const c = (state.combatants || []).find(x => x && x.id === state.activeCombatantId);
  const mine = c && sktTokenForCombatant(tokens, c);
  // (by id too: a sync mid-drag can swap the array for a copy)
  return mine && (mine === tok || (mine.id != null && mine.id === tok.id)) ? c : null;
}
function sktTurnMoved(tok){
  const k = sktMoveKey();
  return k && tok && tok.mv && tok.mv.k === k ? (+tok.mv.ft || 0) : 0;
}
// Diagonal squares it has moved this turn (for 5-10-5, see sktGridFeet).
function sktTurnDiag(tok){
  const k = sktMoveKey();
  return k && tok && tok.mv && tok.mv.k === k ? (+tok.mv.dg || 0) : 0;
}
// A move of `ft` feet by token `tok`: counted when it is the turn of the
// creature it stands for. → the creature, or null when it wasn't counted.
// Prone, it crawls: "each foot of movement costs 1 extra foot".
// `extra`: feet on top that crawling doesn't multiply — difficult terrain's
// extra foot a foot (crawling through rubble is 3 ft a foot, not 4).
// TAKING A MOVE BACK. A drag that went wrong (a finger slipped on a phone)
// used the feet up for good: nothing put the token back or gave them back.
// Each move a creature makes on its own turn is kept now, the last eight:
// where it stood (and how high), what it had walked by then, and where the
// creatures it holds stood. Mark before the move changes anything.
// sktMoveBack puts the last one back. Only on that turn.
function sktMoveBackMark(tokens, tok, fromX, fromY){
  if (!tok) return;
  const c = sktMoverOf(tokens, tok);
  if (!c){ delete tok.mvBack; return; }
  const k = sktMoveKey();
  const st = tok.mvBack && tok.mvBack.k === k && Array.isArray(tok.mvBack.s) ? tok.mvBack : { k, s: [] };
  const step = { x: fromX, y: fromY, e: +tok.elev || 0 };
  if (tok.mv && tok.mv.k === k) step.mv = Object.assign({}, tok.mv);
  const held = sktHeldBy(c).map(o => sktTokenForCombatant(tokens, o)).filter(o => o && o !== tok && o.id != null)
    .map(o => [o.id, o.x, o.y, +o.elev || 0]);
  if (held.length) step.h = held;
  st.s.push(step);
  if (st.s.length > 8) st.s.shift();
  tok.mvBack = st;
}
function sktMoveBackable(tokens, tok){
  const st = tok && tok.mvBack;
  return !!(st && st.k === sktMoveKey() && Array.isArray(st.s) && st.s.length && sktMoverOf(tokens, tok));
}
// → the step taken back, or null when there is none to take.
function sktMoveBack(tokens, tok){
  if (!sktMoveBackable(tokens, tok)) return null;
  const st = tok.mvBack, s = st.s.pop();
  const put = (t, x, y, e) => { t.x = x; t.y = y; if (+e) t.elev = +e; else delete t.elev; };
  put(tok, s.x, s.y, s.e);
  if (s.mv) tok.mv = s.mv; else delete tok.mv;
  (s.h || []).forEach(h => { const o = (tokens || []).find(t => t && t.id === h[0]); if (o) put(o, h[1], h[2], h[3]); });
  if (!st.s.length) delete tok.mvBack;
  return s;
}
function sktNoteMove(tokens, tok, ft, diag, extra, thorns){
  const c = sktMoverOf(tokens, tok);
  if (!c || !(ft > 0)) return null;
  // (feet walked through each area that hurts by the foot, this turn: { area's id: feet })
  const was = tok.mv && tok.mv.k === sktMoveKey() && tok.mv.sp, sp = was || thorns ? Object.assign({}, was) : null;
  Object.keys(thorns || {}).forEach(k => { sp[k] = (+sp[k] || 0) + thorns[k]; });
  tok.mv = { k: sktMoveKey(), ft: sktTurnMoved(tok) + Math.round(ft) * sktMoveCost(c).mult + Math.max(0, Math.round(+extra || 0)), dg: sktTurnDiag(tok) + Math.max(0, Math.round(+diag || 0)), ...(sp ? { sp } : {}) };
  return c;
}
function sktProne(c){ return !!(c && (c.conditions || []).some(x => /^prone\b/i.test(String(x)))); }
// The creatures `c` holds grappled (the grapple came from its hit, so the
// panel knows who holds whom) and still grappled.
function sktHeldBy(c){
  if (!c) return [];
  return (state.combatants || []).filter(o => o && o.id !== c.id && !o.dead && o.grappledBy && o.grappledBy.id === c.id
    && (o.conditions || []).some(x => /^grappled\b/i.test(String(x))));
}
// Size, 0 (Tiny) … 5 (Gargantuan). A character's from its sheet, else Medium.
function sktSizeRank(c){
  let s = c && c.size;
  if (c && c.isPC){
    const p = (state.party || []).find(x => x && x.id === c.id), W = p && typeof sktWildStats === 'function' ? sktWildStats(p) : null;
    s = (W && W.size) || (p && p.sheet && p.sheet.size) || s || 'medium';
  }
  else if (!s && typeof _sktCombatantSize === 'function') s = _sktCombatantSize(c);
  const k = String(s || 'medium').trim().toLowerCase().split(/[\s,/]+/)[0];
  const r = { tiny: 0, t: 0, small: 1, s: 1, medium: 2, m: 2, large: 3, l: 3, huge: 4, h: 4, gargantuan: 5, g: 5 }[k];
  const on = c && (state.combatants || []).find(x => x && x.id === c.id) || c;
  return Math.max(0, Math.min(5, (r == null ? 2 : r) + sktGrown(on)));
}
// What a foot of movement costs it now: crawling (prone) costs 1 extra foot,
// and dragging a creature it grapples costs 1 extra foot — "unless the
// creature is Tiny or two or more sizes smaller" (2024; 2014: "your speed is
// halved, unless the creature is two or more sizes smaller"). → { mult, why }
function sktMoveCost(c){
  const why = [];
  let mult = 1;
  if (!sktRuleOn('crawl')) return { mult, why: '' };
  if (sktProne(c)){ mult++; why.push('crawling'); }
  const held = sktHeldBy(c);
  if (held.length){
    const p = c && c.isPC ? (state.party || []).find(x => x && x.id === c.id) : null;
    const ed = (p && ((p.build && p.build.edition) || p.rules)) || (state.settings && state.settings.builderEdition) || '2024';
    const me = sktSizeRank(c);
    // Grappler (2024), Fast Wrestler: no extra cost for one its size or smaller.
    const wrestler = ed !== '2014' && !!p && (((p.sheet || {}).featureList) || []).some(f => f && f.name === 'Grappler' && !f.info);
    const heavy = held.filter(o => { const r = sktSizeRank(o); return !(me - r >= 2 || (ed !== '2014' && r === 0) || (wrestler && r <= me)); });
    why.push('dragging ' + held.map(o => o.name).join(', '));
    if (heavy.length) mult++;
  }
  return { mult, why: why.join(', ') };
}
// The grappler moved (dx, dy) on the map: the creatures it holds come with it.
// → the tokens moved.
function sktDragHeld(tokens, tok, dx, dy, dz){
  if (!tok || !(dx || dy || dz) || !Array.isArray(tokens) || !sktRuleOn('grapple')) return [];
  const c = (state.combatants || []).find(x => { const m = x && sktTokenForCombatant(tokens, x); return m && (m === tok || (m.id != null && m.id === tok.id)); });
  const out = [];
  sktHeldBy(c).forEach(o => { const ot = sktTokenForCombatant(tokens, o); if (ot && ot !== tok){ ot.x += dx || 0; ot.y += dy || 0;
    if (dz){ const e = (+ot.elev || 0) + dz; if (e) ot.elev = e; else delete ot.elev; } out.push(ot); } });
  return out;
}
// ─── Light and sight ─────────────────────────────────────────────────────────
// One rule for who can see what, used by the battle map (the players' dark,
// which monsters a phone shows) and the Turn View (attacking what you can't
// see). It works on a map as the Turn View reads it — {tokens, drawings, cs,
// ftPerCell, gridType, light} — so both get the same answer.
//
//   light:    the map's own light — 'bright' (day, a lit hall), 'dim'
//             (twilight, moonlight) or 'dark' (a cave, a night with no moon).
//   tok.lt:   {b, d} a light carried — bright for b feet, dim for d more.
//   drawings: {shape:'lamp', x, y, ft: bright, w: dim}  a light on the map
//             {shape:'wall', pts:[x,y,x,y…]}           blocks light and sight
//             {…wall, door:true, open:true}             a door, which doesn't once opened
//             {shape:'darkness', x, y, ft}              magical darkness
//             {shape:'circle'|'cyl', fog:true, x, y, ft, h}  fog: nobody sees in, out or through
//
// Bright light, no walls and no magical darkness (every map until a DM says
// otherwise) and nothing changes: everyone sees everything.
const SKT_LIGHTS = [
  ['none', 'No light', 0, 0], ['candle', 'Candle', 5, 5], ['torch', 'Torch', 20, 20], ['lamp', 'Lamp', 15, 30],
  ['lantern', 'Lantern', 30, 30], ['light', 'Light (cantrip)', 20, 20], ['daylight', 'Daylight (spell)', 60, 60],
];
// "Darkvision 60 ft., Blindsight 10 ft." or {darkvision:'60 ft.'} or a list
// → {darkvision: 60, blindsight: 10}.
function sktParseSenses(s){
  const out = {};
  const put = (k, v) => { const n = parseInt((String(v).match(/\d+/) || [''])[0], 10); if (n > 0) out[k] = Math.max(out[k] || 0, n); };
  if (!s) return out;
  if (typeof s === 'object' && !Array.isArray(s)){
    Object.keys(s).forEach(k => { const key = k.toLowerCase().replace(/[^a-z]/g, ''); if (/^(darkvision|blindsight|truesight|tremorsense)$/.test(key)) put(key, s[k]); });
    return out;
  }
  String(Array.isArray(s) ? s.join(', ') : s).replace(/(darkvision|blindsight|truesight|tremorsense)\D{0,3}(\d+)/gi, (m, k, n) => { put(k.toLowerCase(), n); return m; });
  return out;
}
// A fighter's senses: a character's sheet (and Devil's Sight, which sees
// through magical darkness), a monster's stat block.
function sktSenses(c){
  if (!c) return {};
  const pc = c.isPC || (state.party || []).some(p => p && p.id === c.id) ? (state.party || []).find(p => p && (p.id === c.id || p.name === c.name)) : null;
  if (pc){
    let o = sktParseSenses((pc.sheet || {}).senses);
    // In Wild Shape, the beast's senses (a giant spider's darkvision and
    // blindsight). 2014 keeps racial traits the form can use, so the better
    // of the two; 2024 keeps only type, HP, mental scores, class features,
    // languages and feats — a half-elf as a dire wolf has no darkvision.
    const W = typeof sktWildStats === 'function' ? sktWildStats(pc) : null;
    if (W){
      const ed = (pc.build && pc.build.edition) || pc.rules || '2024';
      const b = Object.assign({}, W.senses);
      if (ed === '2014') Object.keys(o).forEach(k => { b[k] = Math.max(b[k] || 0, o[k]); });
      o = b;
    }
    // (Devil's Sight is a class feature: kept)
    if ((((pc.sheet || {}).featureList) || []).some(f => f && /devil.?s sight/i.test(f.name || ''))) o.devilsight = 120;
    return o;
  }
  const C = typeof panelDefs !== 'undefined' && panelDefs.combat;
  const m = C && typeof C.statBlockFor === 'function' ? C.statBlockFor(c) : null;
  const o = Object.assign({}, sktParseSenses(m && m._raw && m._raw.senses));
  const more = sktParseSenses((m && m.senses) || c.senses);
  Object.keys(more).forEach(k => { o[k] = Math.max(o[k] || 0, more[k]); });
  return o;
}
// A token's: the fighter it stands for, or the party member; a DM's number
// on the token (tok.dv, darkvision) over either.
function sktTokenSenses(tok){
  if (!tok) return {};
  const c = (state.combatants || []).find(x => x && tok.cid != null && x.id === tok.cid)
    || (state.party || []).find(p => p && (p.id === tok.cid || (tok.isPC && p.name === tok.label)))
    || (state.combatants || []).find(x => x && typeof sktNormName === 'function' && sktNormName(x.name) === sktNormName(tok.label));
  const o = c ? sktSenses(c.isPC || (state.party || []).some(p => p.id === c.id) ? Object.assign({ isPC: true }, c) : c) : {};
  if (tok.dv != null && +tok.dv >= 0) o.darkvision = +tok.dv;
  return o;
}
// The map, read for light and sight once: {on, amb, unit, ppf, walls, lights, darks}.
function sktSightSrc(src){
  src = src || {};
  const unit = src.gridType === 'hex' ? (src.cs || 50) * Math.sqrt(3) / 2 : (src.cs || 50);
  const ppf = unit / (+src.ftPerCell > 0 ? +src.ftPerCell : 5);
  const amb = { bright: 2, dim: 1, dark: 0 }[src.light] ?? 2;
  const dr = Array.isArray(src.drawings) ? src.drawings : [];
  const walls = [], lights = [], darks = [], fogs = [];
  dr.forEach(s => {
    if (!s || s.k !== 'tpl') return;
    // (A door is a wall, until it's opened.)
    if (s.shape === 'wall' && Array.isArray(s.pts) && !(s.door && s.open)) for (let i = 0; i + 3 < s.pts.length; i += 2) walls.push([+s.pts[i], +s.pts[i + 1], +s.pts[i + 2], +s.pts[i + 3]]);
    else if (s.shape === 'lamp') lights.push({ x: +s.x, y: +s.y, z: +s.z || 0, b: +s.ft || 0, d: +s.w || 0 });
    else if (s.shape === 'darkness') darks.push({ x: +s.x, y: +s.y, z: +s.z || 0, r: +s.ft || 15 });
    else if (s.fog && (s.shape === 'circle' || s.shape === 'cyl')) fogs.push({ x: +s.x, y: +s.y, z: +s.z || 0, r: +s.ft || 20, h: s.shape === 'cyl' ? +s.h || 40 : 0, nm: s.spell || 'fog' });
  });
  (src.tokens || []).forEach(t => {
    if (t && t.lt && t.x != null && (+t.lt.b > 0 || +t.lt.d > 0)) lights.push({ x: t.x, y: t.y, z: +t.elev || 0, b: +t.lt.b || 0, d: +t.lt.d || 0 });
  });
  return { on: (amb < 2 || walls.length > 0 || darks.length > 0 || fogs.length > 0) && sktRuleOn('sight'), amb, unit, ppf, walls, lights, darks, fogs };
}
// Does the line from (ax,ay) to (bx,by) pass through a wall? (Touching a
// wall's end doesn't count: a line along a corner isn't stopped by it.)
//
// With many walls (found on a map picture: a dungeon came to 1,700) testing
// every wall for every line was 86 ms a shade on a computer — a token
// dragged in the dark stuttered. So walls are filed by the squares (two
// grid squares a side) their extent touches, and a line tests only those
// filed in the squares it passes through (walked square by square,
// Amanatides–Woo). Same answer: a wall the line crosses crosses it at a
// point in a square the line passes through, and is filed there.
function _sktCrosses(w, ax, ay, bx, by){
  const cr = (ox, oy, px, py, qx, qy) => (px - ox) * (qy - oy) - (py - oy) * (qx - ox);
  const d1 = cr(w[0], w[1], w[2], w[3], ax, ay), d2 = cr(w[0], w[1], w[2], w[3], bx, by);
  const d3 = cr(ax, ay, bx, by, w[0], w[1]), d4 = cr(ax, ay, bx, by, w[2], w[3]);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}
function _sktWallGrid(S){
  const c = Math.max(20, (S.unit || 50) * 2), cells = new Map(), K = 1 << 20;
  S.walls.forEach((w, i) => {
    const x0 = Math.floor((Math.min(w[0], w[2]) - 1) / c), x1 = Math.floor((Math.max(w[0], w[2]) + 1) / c);
    const y0 = Math.floor((Math.min(w[1], w[3]) - 1) / c), y1 = Math.floor((Math.max(w[1], w[3]) + 1) / c);
    for (let gx = x0; gx <= x1; gx++) for (let gy = y0; gy <= y1; gy++){ const key = gx * K + gy; let a = cells.get(key); if (!a) cells.set(key, a = []); a.push(i); }
  });
  return { c, cells, K, stamp: new Int32Array(S.walls.length), tick: 0 };
}
function sktWallBetween(S, ax, ay, bx, by){
  const ws = S.walls;
  if (ws.length < 48){ for (const w of ws) if (_sktCrosses(w, ax, ay, bx, by)) return true; return false; }
  const G = S._wg || (S._wg = _sktWallGrid(S)), c = G.c, tick = ++G.tick;
  let gx = Math.floor(ax / c), gy = Math.floor(ay / c);
  const ex = Math.floor(bx / c), ey = Math.floor(by / c), dx = bx - ax, dy = by - ay;
  const sx = dx > 0 ? 1 : -1, sy = dy > 0 ? 1 : -1;
  let tx = dx !== 0 ? (sx > 0 ? (gx + 1) * c - ax : ax - gx * c) / Math.abs(dx) : Infinity;
  let ty = dy !== 0 ? (sy > 0 ? (gy + 1) * c - ay : ay - gy * c) / Math.abs(dy) : Infinity;
  const tdx = dx !== 0 ? c / Math.abs(dx) : Infinity, tdy = dy !== 0 ? c / Math.abs(dy) : Infinity;
  for (let n = 0; n < 100000; n++){
    const a = G.cells.get(gx * G.K + gy);
    if (a) for (const i of a){ if (G.stamp[i] === tick) continue; G.stamp[i] = tick; if (_sktCrosses(ws[i], ax, ay, bx, by)) return true; }
    if (gx === ex && gy === ey) break;
    if (tx < ty){ tx += tdx; gx += sx; } else { ty += tdy; gy += sy; }
  }
  return false;
}
// The light at a point (z: its height in feet): 2 bright, 1 dim, 0 darkness,
// -1 magical darkness (no light reaches into it; darkvision doesn't see it).
function sktLightAt(S, x, y, z){
  z = +z || 0;
  for (const d of S.darks) if (Math.hypot(x - d.x, y - d.y, (z - d.z) * S.ppf) <= d.r * S.ppf) return -1;
  let L = S.amb;
  for (const l of S.lights){
    if (L >= 2) break;
    const ft = Math.hypot(x - l.x, y - l.y, (z - l.z) * S.ppf) / S.ppf;
    if (ft > l.b + l.d || sktWallBetween(S, l.x, l.y, x, y)) continue;
    L = Math.max(L, ft <= l.b ? 2 : 1);
  }
  return L;
}
// The fog on the line from a to b (heights in feet), or null: fog hides what's
// in it, what's behind it, and everything from whoever stands in it. The line
// has to pass into it, not just touch its edge.
function sktFogBetween(S, ax, ay, az, bx, by, bz){
  for (const f of S.fogs || []){
    const R = f.r * S.ppf - 0.5, k = f.h ? 0 : S.ppf;   // (a cylinder: its circle, then its height)
    const px = ax - f.x, py = ay - f.y, pz = ((+az || 0) - f.z) * k, dx = bx - ax, dy = by - ay, dz = ((+bz || 0) - (+az || 0)) * k;
    const a = dx * dx + dy * dy + dz * dz, c = px * px + py * py + pz * pz - R * R;
    let lo = 0, hi = 1;
    if (a < 1e-9){ if (c >= 0) continue; }
    else {
      const b = px * dx + py * dy + pz * dz, q = b * b - a * c; if (q <= 0) continue;
      lo = Math.max(0, (-b - Math.sqrt(q)) / a); hi = Math.min(1, (-b + Math.sqrt(q)) / a); if (lo >= hi) continue;
    }
    if (f.h){
      const z0 = (+az || 0) + ((+bz || 0) - (+az || 0)) * lo, z1 = (+az || 0) + ((+bz || 0) - (+az || 0)) * hi;
      if (Math.max(z0, z1) < f.z || Math.min(z0, z1) > f.z + f.h) continue;
    }
    return f;
  }
  return null;
}
// How a viewer {x, y, z, senses} sees a point: 3 in bright light, 2 in dim, 1
// only by darkvision or blindsight/truesight, 0 not at all (a wall between,
// or darkness beyond what its eyes reach).
// (L: the light there, when the caller has it already.)
function sktSeePoint(S, v, x, y, z, L){
  if (S.walls.length && sktWallBetween(S, v.x, v.y, x, y)) return 0;
  const sn = v.senses || {}, ft = Math.hypot(x - v.x, y - v.y, ((+z || 0) - (+v.z || 0)) * S.ppf) / S.ppf;
  // (fog stops every eye, a dragon's or a devil's too; blindsight needs none)
  if (S.fogs && S.fogs.length && (sn.blindsight || 0) < ft && sktFogBetween(S, v.x, v.y, v.z, x, y, z)) return 0;
  if (L == null) L = sktLightAt(S, x, y, z);
  if (L >= 1) return L + 1;
  if ((sn.blindsight || 0) >= ft || (sn.truesight || 0) >= ft || (sn.devilsight || 0) >= ft) return 1;
  if (L === 0 && (sn.darkvision || 0) >= ft) return 1;
  return 0;
}
// Can viewer token `v` see token `t` (any square of its space)? Always yes
// while the map has no dark, walls or magical darkness.
// A Gloom Stalker's Umbral Sight: "While entirely in Darkness, you have the
// Invisible condition to any creature that relies on Darkvision to see you
// in that Darkness." Token `t`'s character has it.
function sktTokenUmbral(tok){
  if (!tok || !(tok.isPC || tok.cid != null)) return false;
  const p = (state.party || []).find(x => x && (x.id === tok.cid || (tok.isPC && x.name === tok.label)));
  return !!p && (((p.sheet || {}).featureList) || []).some(f => f && f.name === 'Umbral Sight' && !f.info);
}
function sktCanSee(S, v, t, vSenses){
  if (!S || !S.on || !v || !t || v.x == null || t.x == null) return true;
  let eye = { x: v.x, y: v.y, z: +v.elev || 0, senses: vSenses || sktTokenSenses(v) };
  const s = Math.max(1, Math.round(+t.size || 1));
  // (Umbral Sight: the viewer's darkvision finds nothing of them in the
  // dark — blindsight, truesight and a devil's sight still do, and any
  // square of them in light is seen by plain sight, as "entirely" asks.)
  if (eye.senses && eye.senses.darkvision && sktTokenUmbral(t)) eye = Object.assign({}, eye, { senses: Object.assign({}, eye.senses, { darkvision: 0 }) });
  for (let i = 0; i < s; i++) for (let j = 0; j < s; j++)
    if (sktSeePoint(S, eye, t.x + (i - (s - 1) / 2) * S.unit, t.y + (j - (s - 1) / 2) * S.unit, +t.elev || 0) > 0) return true;
  return false;
}

// How far it may go this turn: its Speed, once more for each Dash.
function sktMoveBudget(speed, c){
  // (Table rules: movement not counted — no budget at all.)
  if (!sktRuleOn('speedLimit')) return null;
  // Steady Aim: Speed 0 until the end of the turn it was used in.
  if (speed != null && c && c.aimed && c.aimed.k && c.aimed.k === sktMoveKey()) return 0;
  // Sentinel's Halt: an opportunity attack hit it — Speed 0 for the rest of the turn.
  if (speed != null && c && c.halted && c.halted === sktMoveKey()) return 0;
  // Instinctive Pounce: half its Speed more, the turn it entered its Rage.
  const pounce = speed != null && c && c.pounce && c.pounce === sktMoveKey() ? Math.floor(speed / 2) : 0;
  // Tactical Shift: half its Speed more, the turn it used Second Wind.
  const tshift = speed != null && c && c.tshift && c.tshift.k === sktMoveKey() ? (c.tshift.ft != null ? +c.tshift.ft : Math.floor(speed / 2)) : 0;
  // A monster's action that moves it (a gelatinous cube's Engulf, a sewer
  // king's Skitter: "moves up to its speed without provoking"): that much more.
  const free = speed != null && c && c.freeMove && c.freeMove.k === sktMoveKey() && c.freeMove.from != null && c.freeMove.ft != null ? +c.freeMove.ft : 0;
  return speed == null ? null : speed * (1 + Math.max(0, +(c && c.dashes) || 0)) + pounce + tshift + free;
}

// ─── Dice ────────────────────────────────────────────────────────────────────
// One home for rolling. There were two byte-identical copies of the
// expression parser (turnview._roll and attacks._roll) and thirty hand-written
// `1 + Math.floor(Math.random() * n)` across nine files. Duplicated RULES code
// is the class that has already produced real bugs here twice — the token name
// matcher existed in three copies and one matched two of eight creatures, and
// the damage-type list existed in four.
//
// sktRandom is a seam, not a feature: it defaults to Math.random and exists so
// a test can make a run deterministic. Nothing in the app sets it.
let sktRandom = Math.random;
function sktSetRandom(fn){ sktRandom = (typeof fn === 'function') ? fn : Math.random; }

// One die. 1..sides, or 0 for a nonsense number of sides rather than NaN.
function sktD(sides){
  const s = Math.floor(+sides);
  if (!(s > 0)) return 0;
  return 1 + Math.floor(sktRandom() * s);
}

// "2d6+3" → {total, detail:"4+5+3"}. Unparseable input gives {total:0,
// detail:'—'} rather than throwing, because callers render the detail straight
// into the log. Total is floored at 0: a modifier must not heal the target.
function sktRollDice(expr){
  const s = String(expr || '').replace(/\s+/g, '');
  const m = s.match(/^(\d*)d(\d+)([+-]\d+)?$/i);
  if (m){
    const n = parseInt(m[1] || '1'), sides = parseInt(m[2]), mod = parseInt(m[3] || '0');
    const rolls = [];
    for (let i = 0; i < n; i++) rolls.push(sktD(sides));
    const sum = rolls.reduce((a, b) => a + b, 0);
    return {
      total: Math.max(0, sum + mod),
      detail: rolls.join('+') + (mod ? (mod > 0 ? '+' + mod : String(mod)) : ''),
    };
  }
  // Any sum of dice and numbers: an Orc War Chief's "1d12+4+1d8", a marut's
  // flat "60". Both came out as 0 — the one shape read was "XdY+N".
  if (!/^[+-]?(?:\d*d\d+|\d+)(?:[+-](?:\d*d\d+|\d+))*$/i.test(s)) return { total: 0, detail: '—' };
  let total = 0; const bits = [];
  s.replace(/([+-]?)(\d*d\d+|\d+)/gi, (_, sign, term) => {
    const k = sign === '-' ? -1 : 1;
    const d = /^(\d*)d(\d+)$/i.exec(term);
    if (d){ const r = []; for (let i = 0; i < parseInt(d[1] || '1', 10); i++) r.push(sktD(parseInt(d[2], 10))); total += k * r.reduce((a, b) => a + b, 0); bits.push((bits.length || k < 0 ? (k < 0 ? '-' : '+') : '') + '(' + r.join('+') + ')'); }
    else { total += k * parseInt(term, 10); bits.push((bits.length || k < 0 ? (k < 0 ? '-' : '+') : '') + term); }
    return '';
  });
  return { total: Math.max(0, total), detail: bits.join('') };
}

// ─── Reduced maximum HP ──────────────────────────────────────────────────────
// Some effects lower a creature's hit point MAXIMUM until it finishes a long
// rest — a wraith's Life Drain, Harm, a mummy's rot. `hpMax` holds the
// maximum IN FORCE, so every existing heal cap, HP bar, mirror and sync merge
// already respects it without being touched. `hpMaxNormal` remembers the
// real one while it is lowered (absent = not reduced), and `hpMaxNote` the
// cause, if the DM gave one. A long rest puts it back.
function sktMaxHpLoss(r){
  return (r && typeof r.hpMaxNormal === 'number') ? Math.max(0, r.hpMaxNormal - (r.hpMax || 0)) : 0;
}
// Returns a NEW record (the panels replace records rather than mutate them).
function sktReduceMaxHp(r, n, note){
  n = Math.max(0, Math.floor(+n || 0));
  if (!r || !n) return r;
  const normal = typeof r.hpMaxNormal === 'number' ? r.hpMaxNormal : (r.hpMax || 0);
  const max = Math.max(0, (r.hpMax || 0) - n);
  // Current HP only comes down if it is above the new maximum: the drain's
  // damage is its own thing, applied separately.
  const out = { ...r, hpMax: max, hpMaxNormal: normal, hp: Math.min(r.hp || 0, max) };
  if (note) out.hpMaxNote = String(note).slice(0, 60);
  return out;
}
function sktRestoreMaxHp(r){
  if (!r || typeof r.hpMaxNormal !== 'number') return r;
  const out = { ...r, hpMax: r.hpMaxNormal };
  delete out.hpMaxNormal; delete out.hpMaxNote;
  return out;
}
// Bars are measured against the NORMAL maximum while it is lowered, so the
// part the reduction took away shows as its own striped segment at the end.
function sktHpBarParts(r){
  const loss = sktMaxHpLoss(r);
  const full = ((r && r.hpMax) || 0) + loss || 1;
  return { pct: Math.max(0, Math.min(100, ((r && r.hp) || 0) / full * 100)),
           lostPct: loss ? Math.min(100, loss / full * 100) : 0, loss };
}
function sktMaxHpTitle(r){
  const loss = sktMaxHpLoss(r);
  if (!loss) return '';
  return 'Max HP reduced by ' + loss + ' (normally ' + r.hpMaxNormal + ')'
    + (r.hpMaxNote ? ' — ' + r.hpMaxNote : '') + '. Restored on a long rest.';
}
